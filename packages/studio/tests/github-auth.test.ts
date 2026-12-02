import "./with-dom.js";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { notifyModule } from "./notify-mock";
import type { NotifyCall } from "./notify-mock";
import { STORAGE_KEY } from "../src/github/github-auth-status";
import type { NativeGithubAuth } from "../src/github/github-auth-status";

let mockFetchResponses: { ok?: boolean; json: unknown; status?: number }[] = [];
let mockFetchCalls: {
  url: string;
  opts: { body: string; headers: Record<string, string> };
}[] = [];
const originalFetch = globalThis.fetch;

/** @param {{ ok?: boolean; json: unknown; status?: number }[]} responses */
function setupFetch(responses: { ok?: boolean; json: unknown; status?: number }[]) {
  mockFetchResponses = [...responses];
  mockFetchCalls = [];
  // @ts-expect-error -- minimal fetch mock does not implement the full fetch type
  globalThis.fetch = async (url: any, opts: any) => {
    mockFetchCalls.push({ opts, url: String(url) });
    const next = mockFetchResponses.shift();
    if (!next) {
      throw new Error(`Unexpected fetch to ${url}`);
    }
    return {
      json: async () => next.json,
      ok: next.ok ?? true,
      status: next.status ?? 200,
    };
  };
}

void mock.module("../src/ui/layers.js", () => ({
  showAlertDialog: async () => {},
  /* Converted surfaces mount themselves into a layer, so they import `layerHost` from
     here — a mock without it fails the whole file at import time. */
  layerHost: () => document.body,
  showConfirmDialog: async () => true,
}));

/** What the flow asked the waiting room to say, once per sign-in it started. */
interface AuthDialogOptions {
  userCode: string;
  verificationUri: string;
  onCancel: () => void;
  onClosed: () => void;
}
const authDialogs: AuthDialogOptions[] = [];

/*
 * The waiting room is a document now (`src/surfaces/github-auth.json`), and this file is about the
 * FLOW: the two requests, the poll loop's budget and the three reports its outcomes raise. So the
 * surface is doubled with one that renders nothing and reports its own closure — which is what the
 * real handle does, and what the flow's cancel path settles on.
 * `tests/github-auth-gaps.test.ts` mounts the real one.
 */
void mock.module("../src/surfaces/github-auth.js", () => ({
  openGithubAuthSurface: (options: AuthDialogOptions) => {
    authDialogs.push(options);
    const host = document.createElement("div");
    // Idempotent, exactly as the real handle is: `close()` reports the closure ONCE, and the flow
    // Answers that report by closing again. A double that said it twice would recur forever.
    let closed = false;
    return {
      close: () => {
        if (closed) {
          return;
        }
        closed = true;
        options.onClosed();
      },
      host,
      ready: Promise.resolve(host),
    };
  },
}));

/** Every outcome the module reports, in order — the device flow's whole job is now to report. */
const notifications: NotifyCall[] = [];
void mock.module("../src/services/notify.js", () =>
  notifyModule((call) => notifications.push(call)),
);

const { getGithubToken, clearGithubToken, authenticateGithub } =
  await import("../src/github/github-auth.js");

describe("getGithubToken", () => {
  beforeEach(() => localStorage.removeItem(STORAGE_KEY));

  test("returns null when no token stored", () => {
    expect(getGithubToken()).toBeNull();
  });

  test("returns stored token", () => {
    localStorage.setItem(STORAGE_KEY, "ghp_abc123");
    expect(getGithubToken()).toBe("ghp_abc123");
  });
});

describe("clearGithubToken", () => {
  test("removes the stored token", () => {
    localStorage.setItem(STORAGE_KEY, "ghp_abc123");
    clearGithubToken();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe("authenticateGithub", () => {
  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    notifications.length = 0;
    authDialogs.length = 0;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("returns existing token if already stored", async () => {
    localStorage.setItem(STORAGE_KEY, "ghp_existing");
    const result = await authenticateGithub();
    expect(result).toBe(true);
    expect(getGithubToken()).toBe("ghp_existing");
  });

  test("an HTTP refusal from GitHub rests as a warning naming the status", async () => {
    setupFetch([{ json: { error: "server_error" }, ok: false, status: 500 }]);
    expect(await authenticateGithub()).toBe(false);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.severity).toBe("warn");
    expect(notifications[0]!.message).toBe("GitHub refused to start the sign-in.");
    expect(notifications[0]!.options.detail).toContain("500");
    expect(notifications[0]!.options.action).toBe("git.signInToGithub");
  });

  test("an unreachable endpoint is a Problem naming CORS and offline both", async () => {
    // The failure the browser build ALWAYS has: `github.com/login/device/code` sends no CORS
    // Headers, so `fetch` rejects before any response exists. It used to throw out of an
    // Un-awaited caller and vanish.
    // @ts-expect-error -- a rejecting fetch is the whole point of this stub
    globalThis.fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await authenticateGithub()).toBe(false);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.severity).toBe("error");
    expect(notifications[0]!.message).toBe("Could not reach GitHub to sign in.");
    expect(notifications[0]!.options.detail).toContain("CORS");
    expect(notifications[0]!.options.detail).toContain("offline");
    expect(notifications[0]!.options.detail).toContain("Failed to fetch");
    expect(notifications[0]!.options.source).toBe("Source Control");
  });

  test("sends correct params to device/code endpoint", async () => {
    setupFetch([
      {
        json: {
          device_code: "dc_123",
          interval: 1,
          user_code: "ABCD-1234",
          verification_uri: "https://github.com/login/device",
        },
      },
      { json: { access_token: "ghp_new_token" } },
    ]);

    const promise = authenticateGithub();
    // Wait for initial fetch + poll interval (1s) + token fetch
    await new Promise((r) => {
      setTimeout(r, 1200);
    });
    const result = await promise;

    expect(mockFetchCalls[0]!.url).toBe("https://github.com/login/device/code");
    const body = JSON.parse(mockFetchCalls[0]!.opts.body);
    expect(body.client_id).toBe("Ov23liYVlMFpgjOEPXJH");
    expect(body.scope).toBe("repo");
    expect(result).toBe(true);
    expect(getGithubToken()).toBe("ghp_new_token");
    expect(localStorage.getItem(STORAGE_KEY)).toBe("ghp_new_token");
  });

  test("the waiting room is handed the code and the page, and nothing it could derive", async () => {
    /*
     * The whole projection: two strings GitHub minted. The document composes "Open <uri>" and the
     * arrow-free wording around them, and it never sees the device code, the client id or the poll
     * — a surface that could reach any of those could also outlive the flow that owns them.
     */
    setupFetch([
      {
        json: {
          device_code: "dc_projection",
          interval: 1,
          user_code: "PROJ-0001",
          verification_uri: "https://github.com/login/device",
        },
      },
    ]);
    const promise = authenticateGithub();
    await Bun.sleep(5);
    expect(authDialogs).toHaveLength(1);
    expect(authDialogs[0]!.userCode).toBe("PROJ-0001");
    expect(authDialogs[0]!.verificationUri).toBe("https://github.com/login/device");

    // The reader dismissed it: null, and the pending poll never fires.
    authDialogs[0]!.onCancel();
    expect(await promise).toBe(false);
    await Bun.sleep(1200);
    expect(mockFetchCalls).toHaveLength(1);
  });

  test("polls token endpoint with correct grant_type", async () => {
    setupFetch([
      {
        json: {
          device_code: "dc_456",
          interval: 1,
          user_code: "WXYZ-9999",
          verification_uri: "https://github.com/login/device",
        },
      },
      { json: { error: "authorization_pending" } },
      { json: { access_token: "ghp_polled" } },
    ]);

    const promise = authenticateGithub();
    // 1st poll at 1s (authorization_pending), 2nd poll at 2s (success)
    await new Promise((r) => {
      setTimeout(r, 2200);
    });
    const result = await promise;

    expect(result).toBe(true);
    expect(getGithubToken()).toBe("ghp_polled");
    expect(mockFetchCalls.length).toBe(3);

    const tokenCall = mockFetchCalls[1]!;
    expect(tokenCall.url).toBe("https://github.com/login/oauth/access_token");
    const tokenBody = JSON.parse(tokenCall.opts.body);
    expect(tokenBody.device_code).toBe("dc_456");
    expect(tokenBody.grant_type).toBe("urn:ietf:params:oauth:grant-type:device_code");
    expect(tokenBody.client_id).toBe("Ov23liYVlMFpgjOEPXJH");
  });

  test("handles slow_down by increasing interval", async () => {
    setupFetch([
      {
        json: {
          device_code: "dc_789",
          interval: 1,
          user_code: "SLOW-DOWN",
          verification_uri: "https://github.com/login/device",
        },
      },
      { json: { error: "slow_down" } },
      { json: { access_token: "ghp_slow" } },
    ]);

    const promise = authenticateGithub();
    // 1st poll at 1s (slow_down), 2nd poll at 1+6=7s (interval+5)
    await new Promise((r) => {
      setTimeout(r, 7200);
    });
    const result = await promise;

    expect(result).toBe(true);
    expect(getGithubToken()).toBe("ghp_slow");
    expect(mockFetchCalls.length).toBe(3);
  }, 10_000);

  test("resolves null on expired_token error", async () => {
    setupFetch([
      {
        json: {
          device_code: "dc_exp",
          interval: 1,
          user_code: "EXPIRED",
          verification_uri: "https://github.com/login/device",
        },
      },
      { json: { error: "expired_token" } },
    ]);

    const promise = authenticateGithub();
    await new Promise((r) => {
      setTimeout(r, 1200);
    });
    const result = await promise;
    expect(result).toBe(false);
  });
});

// ─── The desktop's loopback flow (RFC 8252) ──────────────────────────────────

const { hydrateGithubToken, githubTokenStored, githubTokenLocation } =
  await import("../src/github/github-auth.js");

function installNative(stub: Partial<NativeGithubAuth>) {
  const counters = { signOuts: 0 };
  const githubAuth: NativeGithubAuth = {
    createRepository:
      stub.createRepository ??
      (async () => ({ cloneUrl: "https://x/r.git", htmlUrl: "https://x/r", ok: true })),
    signIn: stub.signIn ?? (async () => ({ stored: true })),
    signOut:
      stub.signOut ??
      (async () => {
        counters.signOuts += 1;
        return { ok: true };
      }),
    status: stub.status ?? (async () => ({ stored: false })),
  };
  /* A launcher's adapter is a StudioPlatform plus a `githubAuth` member the declared global type
     does not model, and the sign-in path only ever looks for that member. Define the slot the way
     a plain assignment would (writable, enumerable, configurable) with just that member in it. */
  Object.defineProperty(globalThis, "__jxPlatform", {
    configurable: true,
    enumerable: true,
    value: { githubAuth },
    writable: true,
  });
  return counters;
}

describe("the desktop loopback flow", () => {
  beforeEach(() => {
    // Runs before installNative, so the launcher stub is absent and no sign-out is dispatched.
    clearGithubToken();
    notifications.length = 0;
  });

  afterEach(() => {
    // The launcher slot is tested with `in`, so it is removed rather than set to undefined.
    Reflect.deleteProperty(globalThis, "__jxPlatform");
  });

  test("a desktop build signs in through the launcher, never the device endpoints", async () => {
    installNative({});
    // No fetch stub at all: a single call to GitHub's device endpoint would throw here.
    globalThis.fetch = originalFetch;
    expect(await authenticateGithub()).toBe(true);
    expect(getGithubToken()).toBeNull();
    expect(githubTokenStored()).toBe(true);
    expect(githubTokenLocation()).toBe("desktop");
    // The token stays out of localStorage — the 0600 store is where it lives at rest.
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  test("a refused native sign-in reports rather than falling back to the device flow", async () => {
    /*
     * Falling back would be worse than failing: the device endpoints are the ones a desktop app
     * should not be using, and a silent downgrade hides that the loopback flow broke.
     */
    installNative({ signIn: () => Promise.reject(new Error("The user denied the request")) });
    globalThis.fetch = originalFetch;
    expect(await authenticateGithub()).toBe(false);
    expect(notifications.at(-1)?.options.detail).toContain("The user denied the request");
  });

  test("the desktop never holds a token, even one a launcher offers", async () => {
    const leaky = async () => ({ stored: true, token: "gho_leak" });
    installNative({ signIn: leaky });
    expect(await authenticateGithub()).toBe(true);
    expect(getGithubToken()).toBeNull();
  });

  test("a browser-profile token is not consulted under a launcher", async () => {
    let signIns = 0;
    installNative({
      signIn: async () => {
        signIns += 1;
        return { stored: true };
      },
    });
    localStorage.setItem(STORAGE_KEY, "ghp_browser");
    expect(getGithubToken()).toBeNull();
    expect(await authenticateGithub()).toBe(true);
    expect(signIns).toBe(1);
    localStorage.removeItem(STORAGE_KEY);
  });

  test("hydration reports a stored token without the token crossing over", () => {
    installNative({});
    expect(githubTokenStored()).toBe(false);
    hydrateGithubToken(true);
    expect(githubTokenStored()).toBe(true);
    // Still nothing to hand out: the boolean is all the webview was given.
    expect(getGithubToken()).toBeNull();
  });

  test("revoking clears the local view and tells the launcher to forget it", async () => {
    const counters = installNative({});
    globalThis.fetch = originalFetch;
    await authenticateGithub();
    hydrateGithubToken(true);

    clearGithubToken();
    expect(githubTokenStored()).toBe(false);
    await Bun.sleep(1);
    expect(counters.signOuts).toBe(1);
  });

  test("a launcher that fails to forget the token is swallowed, not an unhandled rejection", async () => {
    let asked = false;
    installNative({
      signOut: () => {
        asked = true;
        return Promise.reject(new Error("keychain locked"));
      },
    });
    hydrateGithubToken(true);

    // A revoke the accounts pane calls synchronously: nothing there could act on the refusal.
    expect(() => clearGithubToken()).not.toThrow();
    expect(githubTokenStored()).toBe(false);
    // An unhandled rejection here would fail the run after the rejection settles.
    await Bun.sleep(1);
    expect(asked).toBe(true);
  });

  test("a browser build says its token lives in the browser", () => {
    expect(githubTokenLocation()).toBe("browser");
  });
});
