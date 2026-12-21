/**
 * GitHub sign-in for the desktop app: RFC 8252 loopback redirect with RFC 7636 PKCE.
 *
 * The browser Studio keeps the device flow, and must — GitHub's device endpoints send no CORS
 * headers, so a page cannot call them, and a page has no loopback server to redirect to either. The
 * desktop has both a real browser and a loopback `Bun.serve`, which is precisely the client RFC
 * 8252 describes, so it takes the redirect flow: no code to copy between windows, no polling, and
 * an authorization code that is useless to anyone who intercepts it without the verifier.
 *
 * The authorization page opens in the user's **own browser**, not a webview (RFC 8252 §8.12). An
 * embedded webview would let the app read what the user types into the provider's page, which is
 * exactly the property the provider's login form depends on not being true — and it would not carry
 * the user's existing GitHub session, so it costs them a password prompt as well.
 *
 * The token is read and written only here; the webview asks for verbs (`githubCreateRepository`),
 * never for the credential.
 *
 * @docs studio/publish/github
 */

import type { GithubRepositoryRequest, GithubRepositoryResult } from "../shared/rpc-schema";
import { errorMessage } from "@jxsuite/schema/parse";
import { exchangeCode } from "@jxsuite/server/oauth-loopback";
import type { LoopbackAuthorizer } from "@jxsuite/server/oauth-loopback";
import { GITHUB_OAUTH_CLIENT_ID } from "@jxsuite/studio/github-auth-status";
import { readCredential, writeCredential } from "./credential-store";
import { openExternal } from "./open-external";

const AUTHORIZATION_ENDPOINT = "https://github.com/login/oauth/authorize";
const TOKEN_ENDPOINT = "https://github.com/login/oauth/access_token";
const SCOPE = "repo";
const REPOS_ENDPOINT = "https://api.github.com/user/repos";

/** Where the credential lands in the 0600 store. */
export const GITHUB_CREDENTIAL = "github.token";

/** The loopback server hosting the redirect, installed by whichever launcher created it. */
interface AuthorizationHost {
  authorizer: LoopbackAuthorizer;
  port: number;
}

let host: AuthorizationHost | null = null;

/**
 * Tell the sign-in flow which loopback server hosts its redirect.
 *
 * The launcher creates the server after the RPC handler map is built, so the host is installed
 * rather than injected. Without it, sign-in reports that it cannot run instead of opening a browser
 * at a redirect URI nothing is listening on.
 *
 * @param {AuthorizationHost | null} next
 */
export function setAuthorizationHost(next: AuthorizationHost | null): void {
  host = next;
}

/**
 * Whether a token is already stored — the only thing the webview may ask about the store.
 *
 * @returns {Promise<{ stored: boolean }>}
 */
export async function githubTokenStatus(): Promise<{ stored: boolean }> {
  return { stored: (await readCredential(GITHUB_CREDENTIAL)) !== null };
}

/** Forget the stored token. Revoking it on GitHub's side is the user's own account page. */
export async function githubSignOut(): Promise<{ ok: boolean }> {
  await writeCredential(GITHUB_CREDENTIAL, null);
  return { ok: true };
}

/**
 * Sign in, answering only that a token is now stored.
 *
 * A stored token short-circuits: this is the desktop twin of Studio's "already authenticated"
 * check, and re-running the flow for a token we already hold would send the user to a browser for
 * nothing. The token itself never leaves this module.
 *
 * @param {object} [params]
 * @param {boolean} [params.force] - Ignore the stored token and run the flow again.
 * @returns {Promise<{ stored: boolean }>}
 */
export async function githubSignIn(params: { force?: boolean } = {}): Promise<{ stored: boolean }> {
  if (!params.force) {
    const existing = await readCredential(GITHUB_CREDENTIAL);
    if (existing !== null) {
      return { stored: true };
    }
  }
  if (!host) {
    throw new Error("Sign-in is unavailable: this window has no loopback server to redirect to.");
  }

  const pending = await host.authorizer.begin(host.port, {
    authorizationEndpoint: AUTHORIZATION_ENDPOINT,
    clientId: GITHUB_OAUTH_CLIENT_ID,
    scope: SCOPE,
  });

  if (!openExternal(pending.authorizationUrl)) {
    pending.cancel();
    throw new Error("Could not open a browser to sign in to GitHub.");
  }

  const code = await pending.code;
  const result = await exchangeCode({
    clientId: GITHUB_OAUTH_CLIENT_ID,
    code,
    redirectUri: pending.redirectUri,
    tokenEndpoint: TOKEN_ENDPOINT,
    verifier: pending.verifier,
  });

  await writeCredential(GITHUB_CREDENTIAL, result.accessToken);
  return { stored: true };
}

/**
 * Create a repository for the signed-in user, from this process.
 *
 * The stored token is read here and sent to GitHub here; the answer carries only the new
 * repository's URLs. A refusal is a return value, never a rejection. It never starts a sign-in.
 *
 * @param {GithubRepositoryRequest} params
 * @returns {Promise<GithubRepositoryResult>}
 */
export async function githubCreateRepository(
  params: GithubRepositoryRequest,
): Promise<GithubRepositoryResult> {
  const token = await readCredential(GITHUB_CREDENTIAL);
  if (token === null) {
    return {
      detail: "No GitHub account is signed in on this machine.",
      ok: false,
      reason: "signed-out",
    };
  }

  let response: Response;
  try {
    response = await fetch(REPOS_ENDPOINT, {
      body: JSON.stringify({
        auto_init: false,
        description: params.description,
        name: params.name,
        // GitHub creates a repository public when `private` is absent, so a request that names no
        // Visibility must err private, as the dialog's own default does.
        private: params.isPrivate !== false,
      }),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    });
  } catch (error) {
    return {
      detail: errorMessage(error),
      ok: false,
      reason: "unreachable",
    };
  }

  if (!response.ok) {
    let detail = `GitHub answered ${response.status}.`;
    try {
      /* SAFETY: GitHub's REST API answers a failed request with a JSON object carrying `message`
         and, for a validation failure, `errors`; both are optional and read with fallbacks. */
      const body = (await response.json()) as {
        errors?: { message?: string }[];
        message?: string;
      };
      detail = body.errors?.[0]?.message || body.message || detail;
    } catch {
      // A body that is not JSON (a proxy's error page) falls through to the status line.
    }
    return { detail, ok: false, reason: "refused" };
  }

  /* SAFETY: a successful `POST /user/repos` answers with the repository object, of which
     `clone_url` and `html_url` are required members; nothing else of it is passed on. */
  const repo = (await response.json()) as { clone_url: string; html_url: string };
  return { cloneUrl: repo.clone_url, htmlUrl: repo.html_url, ok: true };
}
