import "./with-dom.js";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { STORAGE_KEY } from "../src/github/github-auth-status";
import { notifyModule } from "./notify-mock";
import { resetActivities } from "../src/panels/activity-panel";
import type { RepoOptions } from "../src/surfaces/github-publish";
import type { NativeGithubAuth } from "../src/github/github-auth-status";
import type { StudioPlatform } from "../src/types";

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

let mockPlatform: Partial<StudioPlatform>;
let statusMessages: string[] = [];
let repoAnswer: RepoOptions | null = null;

void mock.module("../src/ui/layers.js", () => ({
  showAlertDialog: async () => {},
  layerHost: () => document.body,
  showConfirmDialog: async () => true,
}));

/*
 * The dialog is a document now (`src/surfaces/github-publish.json`), and this file is about the
 * FLOW: the token, the three requests and every failure they can raise. So the surface is doubled
 * with one that answers immediately — `repoAnswer` is what the reader would have typed, and `null`
 * is the reader cancelling. `tests/github-publish-gaps.test.ts` mounts the real one.
 *
 * `close()` reports the closure, because that is what the real handle does and it is what the
 * flow's cancel path resolves on: the answer arrives on a microtask, after the flow has the handle
 * its callbacks close over.
 */
void mock.module("../src/surfaces/github-publish.js", () => ({
  openGithubPublishSurface: (options: {
    onCancel: () => void;
    onClosed: () => void;
    onConfirm: (values: RepoOptions) => void;
  }) => {
    const host = document.createElement("div");
    queueMicrotask(() => {
      if (repoAnswer) {
        options.onConfirm(repoAnswer);
      } else {
        options.onCancel();
      }
    });
    return {
      close: () => {
        options.onClosed();
      },
      host,
      ready: Promise.resolve(host),
    };
  },
}));

let native: NativeGithubAuth | null = null;

void mock.module("../src/github/github-auth.js", () => ({
  authenticateGithub: async () => native !== null || localStorage.getItem(STORAGE_KEY) !== null,
  clearGithubToken: () => localStorage.removeItem(STORAGE_KEY),
  getGithubToken: () => (native ? null : localStorage.getItem(STORAGE_KEY)),
  nativeGithubAuth: () => native,
}));

void mock.module("../src/platform.js", () => ({
  getPlatform: () => mockPlatform,
  registerPlatform: () => {},
}));

void mock.module("../src/publish/source-control.js", () => ({
  armRemoteWatch: () => {},
  platformSupportsClone: () => false,
  refreshGitStatus: async () => {},
}));

// `notify` in place of the deleted `statusMessage`: the publish flow's three progress lines and
// Its two failures are the same facts, now with a severity and a tier.
const details: string[] = [];
const record = (message: string, opts?: { detail?: string }) => {
  statusMessages.push(message);
  if (opts?.detail) {
    details.push(opts.detail);
  }
};
void mock.module("../src/services/notify.js", () =>
  notifyModule((call) => record(call.message, call.options)),
);

const { createGithubRepository } = await import("../src/github/github-publish.js");

describe("createGithubRepository", () => {
  beforeEach(() => {
    resetActivities();
    details.length = 0;
    localStorage.removeItem(STORAGE_KEY);
    native = null;
    statusMessages = [];
    repoAnswer = null;
    mockPlatform = {
      gitAddRemote: mock(() => Promise.resolve()),
      gitPush: mock(() => Promise.resolve()),
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("returns false when auth returns no token", async () => {
    const result = await createGithubRepository({ projectName: "test-project" });
    expect(result).toBe(false);
  });

  test("returns false when repo dialog is cancelled", async () => {
    localStorage.setItem(STORAGE_KEY, "ghp_test_token");
    repoAnswer = null;
    const result = await createGithubRepository({ projectName: "test-project" });
    expect(result).toBe(false);
  });

  test("creates repo, adds remote, and pushes on success", async () => {
    localStorage.setItem(STORAGE_KEY, "ghp_test_token");
    repoAnswer = {
      description: "A test",
      isPrivate: true,
      name: "my-repo",
    };

    setupFetch([
      {
        json: {
          clone_url: "https://github.com/user/my-repo.git",
          html_url: "https://github.com/user/my-repo",
        },
        ok: true,
      },
    ]);

    const result = await createGithubRepository({ projectName: "test-project" });
    expect(result).toBe(true);

    expect(mockFetchCalls[0]!.url).toBe("https://api.github.com/user/repos");
    const body = JSON.parse(mockFetchCalls[0]!.opts.body);
    expect(body.name).toBe("my-repo");
    expect(body.private).toBe(true);
    expect(body.auto_init).toBe(false);

    const authHeader = mockFetchCalls[0]!.opts.headers.Authorization;
    expect(authHeader).toBe("Bearer ghp_test_token");

    expect(mockPlatform.gitAddRemote).toHaveBeenCalledWith(
      "origin",
      "https://github.com/user/my-repo.git",
    );
    expect(mockPlatform.gitPush).toHaveBeenCalledWith({ setUpstream: true });
    expect(statusMessages.some((m) => m.includes("Repository created"))).toBe(true);
  });

  test("returns false and reports error when GitHub API fails", async () => {
    localStorage.setItem(STORAGE_KEY, "ghp_test_token");
    repoAnswer = { description: "", isPrivate: false, name: "my-repo" };

    setupFetch([
      {
        json: {
          errors: [{ message: "name already exists" }],
          message: "Validation Failed",
        },
        ok: false,
        status: 422,
      },
    ]);

    const result = await createGithubRepository({ projectName: "test" });
    expect(result).toBe(false);
    expect(statusMessages.some((m) => m.includes("Could not create the GitHub repository"))).toBe(
      true,
    );
    expect(details).toContain("name already exists");
  });

  test("returns false when push fails", async () => {
    localStorage.setItem(STORAGE_KEY, "ghp_test_token");
    repoAnswer = {
      description: "",
      isPrivate: true,
      name: "push-fail-repo",
    };
    mockPlatform.gitPush = mock(() => Promise.reject(new Error("push rejected")));

    setupFetch([
      {
        json: {
          clone_url: "https://github.com/user/push-fail-repo.git",
          html_url: "https://github.com/user/push-fail-repo",
        },
        ok: true,
      },
    ]);

    const result = await createGithubRepository({ projectName: "test" });
    expect(result).toBe(false);
    expect(statusMessages.some((m) => m.includes("the push failed"))).toBe(true);
  });

  test("a fetch that never lands is reported, not swallowed", async () => {
    localStorage.setItem(STORAGE_KEY, "ghp_test_token");
    repoAnswer = { description: "", isPrivate: true, name: "unreachable" };
    // @ts-expect-error -- a rejecting fetch is the whole point of this stub
    globalThis.fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    const result = await createGithubRepository({ projectName: "test" });
    expect(result).toBe(false);
    expect(statusMessages).toContain("Could not reach GitHub to create the repository.");
    expect(details.join("\n")).toContain("Failed to fetch");
  });

  test("a remote that cannot be added says so, instead of failing at the push", async () => {
    // `gitAddRemote` had no error path at all before this: an `origin` that already existed
    // Surfaced as a push failure describing the push.
    localStorage.setItem(STORAGE_KEY, "ghp_test_token");
    repoAnswer = { description: "", isPrivate: true, name: "remote-fail" };
    mockPlatform.gitAddRemote = mock(() => Promise.reject(new Error("remote origin exists")));
    setupFetch([
      {
        json: {
          clone_url: "https://github.com/user/remote-fail.git",
          html_url: "https://github.com/user/remote-fail",
        },
        ok: true,
      },
    ]);
    const result = await createGithubRepository({ projectName: "test" });
    expect(result).toBe(false);
    expect(statusMessages).toContain(
      "The repository was created, but the remote could not be added.",
    );
    expect(details.join("\n")).toContain("remote origin exists");
    expect(mockPlatform.gitPush).not.toHaveBeenCalled();
  });

  test("sends correct Accept header to GitHub API", async () => {
    localStorage.setItem(STORAGE_KEY, "ghp_test_token");
    repoAnswer = {
      description: "desc",
      isPrivate: false,
      name: "header-test",
    };

    setupFetch([
      {
        json: {
          clone_url: "https://github.com/user/header-test.git",
          html_url: "https://github.com/user/header-test",
        },
        ok: true,
      },
    ]);

    await createGithubRepository({ projectName: "test" });
    expect(mockFetchCalls.length).toBeGreaterThan(0);
    expect(mockFetchCalls[0]!.opts.headers.Accept).toBe("application/vnd.github+json");
  });
});

describe("createGithubRepository on the browser, edge cases", () => {
  beforeEach(() => {
    resetActivities();
    details.length = 0;
    statusMessages = [];
    native = null;
    localStorage.removeItem(STORAGE_KEY);
    mockPlatform = {
      gitAddRemote: mock(() => Promise.resolve()),
      gitPush: mock(() => Promise.resolve()),
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("a token forgotten before the confirm answers signed-out without a request", async () => {
    // Authenticated at the start, gone by the time the dialog is confirmed.
    localStorage.setItem(STORAGE_KEY, "ghp_gone");
    repoAnswer = { description: "", isPrivate: true, name: "forgotten" };
    setupFetch([]);
    const original = repoAnswer;
    repoAnswer = {
      get description() {
        localStorage.removeItem(STORAGE_KEY);
        return original.description;
      },
      isPrivate: true,
      name: "forgotten",
    };
    expect(await createGithubRepository({ projectName: "test" })).toBe(false);
    expect(mockFetchCalls).toHaveLength(0);
    expect(statusMessages).toContain("Sign in to GitHub to create the repository.");
    expect(mockPlatform.gitAddRemote).not.toHaveBeenCalled();
  });

  test("a refusal whose body is not JSON still fails the first step", async () => {
    localStorage.setItem(STORAGE_KEY, "ghp_test_token");
    repoAnswer = { description: "", isPrivate: true, name: "proxy" };
    // @ts-expect-error -- a 502 whose body is an HTML page
    globalThis.fetch = async () => ({
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
      ok: false,
      status: 502,
    });
    expect(await createGithubRepository({ projectName: "test" })).toBe(false);
    expect(statusMessages).toContain("Could not create the GitHub repository.");
    expect(details).toContain("GitHub answered 502.");
  });
});

describe("createGithubRepository on the desktop", () => {
  let fetches = 0;
  let created: RepoOptions[] = [];
  let answer: Awaited<ReturnType<NativeGithubAuth["createRepository"]>>;
  let rejection: Error | null = null;

  beforeEach(() => {
    resetActivities();
    details.length = 0;
    statusMessages = [];
    fetches = 0;
    created = [];
    rejection = null;
    answer = {
      cloneUrl: "https://github.com/u/d.git",
      htmlUrl: "https://github.com/u/d",
      ok: true,
    };
    repoAnswer = { description: "desc", isPrivate: true, name: "desk" };
    native = {
      createRepository: async (opts) => {
        created.push(opts);
        if (rejection) {
          throw rejection;
        }
        return answer;
      },
      signIn: async () => ({ stored: true }),
      signOut: async () => ({ ok: true }),
      status: async () => ({ stored: true }),
    };
    mockPlatform = {
      gitAddRemote: mock(() => Promise.resolve()),
      gitPush: mock(() => Promise.resolve()),
    };
    // @ts-expect-error -- the webview must send nothing to GitHub on the desktop
    globalThis.fetch = async () => {
      fetches += 1;
      throw new Error("the webview called GitHub");
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    native = null;
  });

  test("creates the repository through the launcher and sends nothing to GitHub from the webview", async () => {
    expect(await createGithubRepository({ projectName: "test" })).toBe(true);
    expect(created).toEqual([{ description: "desc", isPrivate: true, name: "desk" }]);
    expect(mockPlatform.gitAddRemote).toHaveBeenCalledWith("origin", "https://github.com/u/d.git");
    expect(mockPlatform.gitPush).toHaveBeenCalledWith({ setUpstream: true });
    expect(fetches).toBe(0);
    expect(statusMessages.some((m) => m.includes("https://github.com/u/d"))).toBe(true);
  });

  test("unreachable fails the first step as unreachable", async () => {
    answer = { detail: "offline", ok: false, reason: "unreachable" };
    expect(await createGithubRepository({ projectName: "test" })).toBe(false);
    expect(statusMessages).toContain("Could not reach GitHub to create the repository.");
    expect(details).toContain("offline");
  });

  test("refused is the same failure as in a browser", async () => {
    answer = { detail: "name already exists", ok: false, reason: "refused" };
    expect(await createGithubRepository({ projectName: "test" })).toBe(false);
    expect(statusMessages).toContain("Could not create the GitHub repository.");
    expect(details).toContain("name already exists");
  });

  test("signed-out asks for a sign-in and adds no remote", async () => {
    answer = {
      detail: "No GitHub account is signed in on this machine.",
      ok: false,
      reason: "signed-out",
    };
    expect(await createGithubRepository({ projectName: "test" })).toBe(false);
    expect(statusMessages).toContain("Sign in to GitHub to create the repository.");
    expect(mockPlatform.gitAddRemote).not.toHaveBeenCalled();
  });

  test("a launcher that rejects is reported, not swallowed", async () => {
    rejection = new Error("socket closed");
    expect(await createGithubRepository({ projectName: "test" })).toBe(false);
    expect(statusMessages).toContain("Could not create the GitHub repository.");
    expect(details).toContain("socket closed");
    expect(fetches).toBe(0);
  });
});
