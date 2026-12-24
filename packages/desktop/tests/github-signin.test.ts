/**
 * The desktop's RFC 8252 sign-in and the 0600 credential store behind it.
 *
 * `node:os` is mocked to a temp home BEFORE the store (and env-paths, which captures homedir at
 * module load) is imported, matching settings-store.test.ts. `./utils` is mocked because handing a
 * URL to the OS is the one thing this flow does that a test must not actually do.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const HOME = mkdtempSync(join(process.env.TMPDIR || "/tmp", "jx-credentials-"));
process.env.XDG_CONFIG_HOME = join(HOME, ".config");

void mock.module("node:os", () => {
  const homedir = () => HOME;
  const tmpdir = () => "/tmp";
  return { default: { homedir, tmpdir }, homedir, tmpdir };
});

/** URLs the flow tried to hand to the OS, and whether the handoff "worked". */
const opened: string[] = [];
let openSucceeds = true;
void mock.module("../src/backend/open-external", () => ({
  openExternal: (url: string) => {
    opened.push(url);
    return openSucceeds;
  },
}));

const { readCredential, writeCredential } = await import("../src/backend/credential-store");
const { configFile } = await import("../src/backend/user-config");
const {
  GITHUB_CREDENTIAL,
  githubCreateRepository,
  githubSignIn,
  githubSignOut,
  githubTokenStatus,
  setAuthorizationHost,
} = await import("../src/backend/github-signin");
const { createLoopbackAuthorizer } = await import("@jxsuite/server/oauth-loopback");

function storePath(): string {
  return configFile("credentials.json");
}

beforeEach(() => {
  rmSync(dirname(storePath()), { force: true, recursive: true });
  opened.length = 0;
  openSucceeds = true;
  setAuthorizationHost(null);
});

afterAll(() => {
  rmSync(HOME, { force: true, recursive: true });
});

describe("the credential store", () => {
  test("round-trips a value and forgets it on null", async () => {
    expect(await readCredential("x")).toBeNull();
    await writeCredential("x", "secret");
    expect(await readCredential("x")).toBe("secret");
    await writeCredential("x", null);
    expect(await readCredential("x")).toBeNull();
  });

  test("the file is owner-only", async () => {
    await writeCredential("x", "secret");
    if (process.platform !== "win32") {
      // 0600. A token protected only by filesystem permissions must at least have those.
      // oxlint-disable-next-line no-bitwise -- mode bits are a bitfield
      expect(statSync(storePath()).mode & 0o777).toBe(0o600);
    }
  });

  test("a corrupt store reads as empty rather than throwing", async () => {
    await Bun.write(storePath(), "{ not json");
    expect(await readCredential("x")).toBeNull();
    // And it is writable again afterwards.
    await writeCredential("x", "y");
    expect(await readCredential("x")).toBe("y");
  });

  /*
   * Valid JSON that is not an object of entries — an array, a bare string, `null`. The parse
   * succeeds, so the corrupt-file guard never fires, and `Object.entries` on a non-object would
   * silently yield a store with the wrong shape.
   */
  test("a store that parses but is not an object reads as empty", async () => {
    for (const contents of ["[1,2,3]", '"a string"', "null", "42"]) {
      await Bun.write(storePath(), contents);
      expect({ contents, value: await readCredential("x") }).toEqual({ contents, value: null });
    }
    // Still writable afterwards, so a bad file is never a permanent state.
    await writeCredential("x", "y");
    expect(await readCredential("x")).toBe("y");
  });

  test("non-string entries are dropped", async () => {
    await Bun.write(storePath(), JSON.stringify({ n: 5, s: "ok" }));
    expect(await readCredential("n")).toBeNull();
    expect(await readCredential("s")).toBe("ok");
  });
});

describe("githubTokenStatus and githubSignOut", () => {
  test("report and clear whether a token exists — never the token itself", async () => {
    expect(await githubTokenStatus()).toEqual({ stored: false });
    await writeCredential(GITHUB_CREDENTIAL, "gho_stored");
    expect(await githubTokenStatus()).toEqual({ stored: true });
    expect(await githubSignOut()).toEqual({ ok: true });
    expect(await githubTokenStatus()).toEqual({ stored: false });
  });
});

describe("githubSignIn", () => {
  test("a stored token answers signed in, without a browser and without the token", async () => {
    await writeCredential(GITHUB_CREDENTIAL, "gho_stored");
    expect(await githubSignIn()).toEqual({ stored: true });
    expect(opened).toEqual([]);
  });

  test("says so when no loopback server hosts the redirect", async () => {
    // Better than opening a browser at a redirect URI nothing is listening on.
    await expect(githubSignIn()).rejects.toThrow("no loopback server to redirect to");
  });

  test("opens the provider's own page, at a literal 127.0.0.1 redirect", async () => {
    const authorizer = createLoopbackAuthorizer();
    setAuthorizationHost({ authorizer, port: 4321 });

    const signIn = githubSignIn({ force: true });
    // Let begin() reach openExternal.
    await Bun.sleep(1);

    expect(opened).toHaveLength(1);
    const authorizeUrl = new URL(opened[0]!);
    expect(authorizeUrl.origin).toBe("https://github.com");
    expect(authorizeUrl.searchParams.get("redirect_uri")).toBe(
      "http://127.0.0.1:4321/__jx_oauth__/callback",
    );
    expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizeUrl.searchParams.get("scope")).toBe("repo");

    authorizer.stop();
    await expect(signIn).rejects.toThrow("stopped before the sign-in completed");
  });

  test("a completed sign-in exchanges the code, stores the token, and answers only that it is stored", async () => {
    const authorizer = createLoopbackAuthorizer();
    setAuthorizationHost({ authorizer, port: 4321 });
    const requests: { body: string; url: string }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        requests.push({ body: String(init?.body), url: String(input) });
        return Promise.resolve(Response.json({ access_token: "gho_real", token_type: "bearer" }));
      },
      { preconnect: realFetch.preconnect },
    );
    try {
      const signIn = githubSignIn({ force: true });
      await Bun.sleep(1);
      const state = new URL(opened[0]!).searchParams.get("state");
      const callback = new URL(
        `http://127.0.0.1:4321/__jx_oauth__/callback?code=c0de&state=${state}`,
      );
      expect(authorizer.handleCallback(callback)?.status).toBe(200);

      expect(await signIn).toEqual({ stored: true });
      expect(await readCredential(GITHUB_CREDENTIAL)).toBe("gho_real");
      expect(requests).toHaveLength(1);
      expect(requests[0]!.url).toContain("github.com");
      expect(requests[0]!.body).toContain("c0de");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("a browser that will not open abandons the authorization rather than hanging", async () => {
    const authorizer = createLoopbackAuthorizer();
    setAuthorizationHost({ authorizer, port: 4321 });
    openSucceeds = false;

    await expect(githubSignIn({ force: true })).rejects.toThrow("Could not open a browser");
    await Bun.sleep(5);
    // The state is not left behind for a callback that can never arrive.
    expect(authorizer.pending()).toBe(0);
  });
});

describe("githubCreateRepository", () => {
  const realFetch = globalThis.fetch;
  const requests: { init: RequestInit | undefined; url: string }[] = [];

  /** Replace `fetch` with one answering `respond`, recording each request. */
  function stubFetch(respond: () => Promise<Response>): void {
    requests.length = 0;
    globalThis.fetch = Object.assign(
      (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        requests.push({ init, url: String(input) });
        return respond();
      },
      { preconnect: realFetch.preconnect },
    );
  }

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const params = { description: "d", isPrivate: false, name: "repo" };

  test("creates the repository with the stored token and answers only its URLs", async () => {
    await writeCredential(GITHUB_CREDENTIAL, "gho_secret");
    stubFetch(() =>
      Promise.resolve(
        Response.json(
          {
            clone_url: "https://github.com/u/repo.git",
            html_url: "https://github.com/u/repo",
            id: 7,
          },
          { status: 201 },
        ),
      ),
    );
    const result = await githubCreateRepository(params);
    expect(result).toEqual({
      cloneUrl: "https://github.com/u/repo.git",
      htmlUrl: "https://github.com/u/repo",
      ok: true,
    });
    expect(JSON.stringify(result)).not.toContain("gho_secret");
    expect(requests[0]!.url).toBe("https://api.github.com/user/repos");
    expect(requests[0]!.init?.method).toBe("POST");
    expect(requests[0]!.init?.headers).toEqual({
      Accept: "application/vnd.github+json",
      Authorization: "Bearer gho_secret",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(requests[0]!.init?.body))).toEqual({
      auto_init: false,
      description: "d",
      name: "repo",
      private: false,
    });
  });

  test("a request that names no visibility creates a private repository", async () => {
    await writeCredential(GITHUB_CREDENTIAL, "gho_secret");
    stubFetch(() => Promise.resolve(Response.json({ clone_url: "c", html_url: "h" })));
    // The wire is untrusted: the field may simply be absent.
    await githubCreateRepository(JSON.parse('{"description":"d","name":"repo"}'));
    expect(JSON.parse(String(requests[0]!.init?.body)).private).toBe(true);
  });

  test("no stored token answers signed-out without calling GitHub or a browser", async () => {
    stubFetch(() => {
      throw new Error("must not be called");
    });
    expect(await githubCreateRepository(params)).toEqual({
      detail: "No GitHub account is signed in on this machine.",
      ok: false,
      reason: "signed-out",
    });
    expect(requests).toHaveLength(0);
    expect(opened).toEqual([]);
  });

  test("a request that never lands is unreachable", async () => {
    await writeCredential(GITHUB_CREDENTIAL, "gho_secret");
    stubFetch(() => Promise.reject(new TypeError("offline")));
    expect(await githubCreateRepository(params)).toEqual({
      detail: "offline",
      ok: false,
      reason: "unreachable",
    });
  });

  test("GitHub's refusal carries GitHub's message", async () => {
    await writeCredential(GITHUB_CREDENTIAL, "gho_secret");
    stubFetch(() =>
      Promise.resolve(
        Response.json(
          { errors: [{ message: "name already exists" }], message: "Validation" },
          { status: 422 },
        ),
      ),
    );
    expect(await githubCreateRepository(params)).toEqual({
      detail: "name already exists",
      ok: false,
      reason: "refused",
    });
    stubFetch(() =>
      Promise.resolve(Response.json({ message: "Validation Failed" }, { status: 422 })),
    );
    expect(await githubCreateRepository(params)).toMatchObject({
      detail: "Validation Failed",
    });
    stubFetch(() => Promise.resolve(new Response("<html>", { status: 422 })));
    expect(await githubCreateRepository(params)).toMatchObject({
      detail: "GitHub answered 422.",
    });
  });

  test("a 401 is refused and the stored token is kept", async () => {
    await writeCredential(GITHUB_CREDENTIAL, "gho_secret");
    stubFetch(() =>
      Promise.resolve(Response.json({ message: "Bad credentials" }, { status: 401 })),
    );
    expect(await githubCreateRepository(params)).toMatchObject({ ok: false, reason: "refused" });
    expect(await readCredential(GITHUB_CREDENTIAL)).toBe("gho_secret");
  });
});
