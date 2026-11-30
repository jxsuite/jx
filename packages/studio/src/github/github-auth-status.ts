/**
 * The GitHub credential's state — whether one exists, where it lives, and how to forget it.
 *
 * Split out of `github-auth.ts` because a launcher's PAL-init bundle needs exactly one thing from
 * that module before Studio itself has loaded: {@link hydrateGithubToken}, so the accounts pane can
 * say "signed in" on the first frame (`desktop/src/boot.ts`). `github-auth.ts` also pulls in
 * `notify`, `../ui/layers` and the device-flow dialog surface for the actual sign-in UI — none of
 * which a bundler drops just because only this module's exports are imported, so a launcher that
 * imported the combined file got a second, independent copy of Lit's runtime alongside the one the
 * studio bundle it shares a window with already loads (`packages/desktop/src/init.ts`, the
 * "Multiple versions of Lit loaded" warning). This file has no UI dependency at all, so a launcher
 * that imports only this gets none of that.
 *
 * `github-auth.ts` re-exports everything here, so every other caller in Studio is unaffected.
 */

/// <reference lib="dom" />

/**
 * What the dialog collects, and what the launcher is asked to create with it.
 *
 * It lives here, in the module with no UI dependency, because the launcher imports this file and
 * the dialog in `surfaces/github-publish.ts` imports the type back. A type declared in the dialog
 * would pull the whole surface graph into every typecheck that reaches this file.
 */
export interface RepoOptions {
  name: string;
  description: string;
  isPrivate: boolean;
}

/** What the launcher is asked to create is the dialog's own answer. */
export type { RepoOptions as GithubRepositoryRequest };

/** The launcher's answer: the new repository's URLs, or a refusal that is a value, not a throw. */
export type GithubRepositoryResult =
  | { ok: true; cloneUrl: string; htmlUrl: string }
  | { ok: false; reason: "signed-out" | "unreachable" | "refused"; detail: string };

const STORAGE_KEY = "jx_github_token";

/**
 * The GitHub OAuth app every Jx sign-in authorizes against: the browser's device flow in
 * `github-auth.ts`, and the desktop launcher's RFC 8252 loopback redirect
 * (`packages/desktop/src/backend/github-signin.ts`). Here, in the module with no UI dependency,
 * because the launcher's main process imports it too.
 */
export const GITHUB_OAUTH_CLIENT_ID = "Ov23liYVlMFpgjOEPXJH";

/**
 * The desktop launcher's RFC 8252 sign-in, when this build is running inside one.
 *
 * Launcher-only, like `updater` and `windowControls`, and reached the same way — a loopback
 * redirect needs a loopback server, which a page in a browser does not have.
 */
export interface NativeGithubAuth {
  /** Create a repository from the launcher, which holds the token. */
  createRepository: (opts: RepoOptions) => Promise<GithubRepositoryResult>;
  signIn: (force?: boolean) => Promise<{ stored: boolean }>;
  signOut: () => Promise<{ ok: boolean }>;
  status: () => Promise<{ stored: boolean }>;
}

/**
 * Whether the registered platform object carries a launcher's `githubAuth` member.
 *
 * Presence is the whole test, as it always was: the member is written only by a launcher's adapter
 * (`packages/desktop/src/platform.ts`), which installs a {@link NativeGithubAuth}, and a browser
 * build has no member at all.
 */
function carriesNativeAuth(platform: unknown): platform is { githubAuth: NativeGithubAuth } {
  return (
    typeof platform === "object" &&
    platform !== null &&
    "githubAuth" in platform &&
    platform.githubAuth != null
  );
}

export function nativeGithubAuth(): NativeGithubAuth | null {
  // `globalThis` as a plain object: its declared type knows nothing of the launcher's slot.
  const host: object = globalThis;
  const platform = "__jxPlatform" in host ? host.__jxPlatform : undefined;
  return carriesNativeAuth(platform) ? platform.githubAuth : null;
}

/** Whether the desktop store holds a token, as of the last time it was asked. */
let nativeStored = false;

/** Record that the launcher holds a token: {@link authenticateGithub}'s own setter. */
export function markGithubTokenStored(): void {
  nativeStored = true;
}

/**
 * Record that the desktop's credential store does (or does not) hold a token.
 *
 * The launcher calls this once at startup. It carries a **boolean, not the token**: on the desktop
 * the token never reaches this module, and the accounts pane only needs to know whether one
 * exists.
 *
 * @param {boolean} stored
 */
export function hydrateGithubToken(stored: boolean): void {
  nativeStored = stored;
}

/**
 * Whether a GitHub credential exists, wherever it lives.
 *
 * Separate from {@link getGithubToken} because the two questions genuinely differ on the desktop: a
 * token can be stored on disk and not yet in this session's memory, and the accounts pane asks
 * "signed in?" while rendering — synchronously — where an API caller asks for the credential itself
 * and can await it.
 *
 * @returns {boolean}
 */
export function githubTokenStored(): boolean {
  return nativeStored || getGithubToken() !== null;
}

/** Where the credential this build would use actually lives, for text that says so. */
export function githubTokenLocation(): "desktop" | "browser" {
  return nativeGithubAuth() ? "desktop" : "browser";
}

/** The browser's device-flow token, or `null` whenever a launcher is present (it holds its own). */
export function getGithubToken(): string | null {
  return nativeGithubAuth() ? null : localStorage.getItem(STORAGE_KEY);
}

export function clearGithubToken(): void {
  nativeStored = false;
  localStorage.removeItem(STORAGE_KEY);
  // Fire-and-forget: the accounts pane's revoke is synchronous, and a store that failed to forget
  // The token is not something the user can act on from there.
  void nativeGithubAuth()
    ?.signOut()
    .catch(() => {});
}

/** The key {@link authenticateGithub}'s device flow writes the browser-stored token under. */
export { STORAGE_KEY };
