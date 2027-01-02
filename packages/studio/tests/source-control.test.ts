/**
 * Source control's flow, `src/publish/source-control.ts`: what git is asked and in what order,
 * under one loading and error contract, with a comparison that follows the working tree.
 *
 * The verbs used to be the Source Control panel's buttons; they are the Publish workspace's now
 * (studio.md §5.5, §22.8), and this suite drives them as functions so it fails for the flow's
 * reasons. What the workspace DRAWS is `publish-workspace.test.ts`'s.
 */
import "./with-dom.js";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { notifyModule } from "./notify-mock";
import type { NotifyCall } from "./notify-mock";
import type { PromptDialogOptions } from "../src/ui/layers";
import type { GitStatusResult, StudioPlatform } from "../src/types";

// ─── Boundaries ──────────────────────────────────────────────────────────────

let confirmAnswer = true;
let promptAnswer: string | null = null;
const confirms: string[] = [];
const prompts: { headline: string; opts: PromptDialogOptions }[] = [];
void mock.module("../src/ui/layers.js", () => ({
  showAlertDialog: async () => {},
  getLayerSlot: (_kind: string, id: string) => {
    const el = document.createElement("div");
    el.id = id;
    return el;
  },
  layerHost: () => document.body,
  showConfirmDialog: async (headline: string, message: string) => {
    confirms.push(`${headline}: ${message}`);
    return confirmAnswer;
  },
  showDialog: async () => null,
  showPromptDialog: async (headline: string, opts: PromptDialogOptions) => {
    prompts.push({ headline, opts });
    return promptAnswer;
  },
}));

let pulls = 0;
let pullFailure: Error | null = null;
void mock.module("../src/packages/pull-package-sync.js", () => ({
  autoSyncProjectOnOpen: async () => {},
  isAutomatedPackageDiff: () => false,
  planPackageDiscard: async () => ({ automated: true, discard: [], removeUntracked: [] }),
  pullWithPackageSync: async () => {
    pulls += 1;
    if (pullFailure) {
      throw pullFailure;
    }
  },
}));

let token: string | null = "ghp_token";
void mock.module("../src/github/github-auth.js", () => ({
  authenticateGithub: async () => token,
  clearGithubToken: () => {},
  getGithubToken: () => token,
}));

const repoCalls: { projectName: string }[] = [];
void mock.module("../src/github/github-publish.js", () => ({
  createGithubRepository: async (opts: { projectName: string }) => {
    repoCalls.push(opts);
    return true;
  },
}));

const notes: NotifyCall[] = [];
void mock.module("../src/services/notify.js", () => notifyModule((call) => notes.push(call)));

const harness = await import("./harness");
const { installMockPlatform, resetStudioState } = harness;
const { problems } = await import("../src/services/notify");
const { setProjectState } = await import("../src/state.js");
const { resetProjectShell, shell } = await import("../src/shell.js");
const { pinClock, unpinClock } = await import("../src/services/clock.js");
const sc = await import("../src/publish/source-control.js");
const { GIT_REFRESH_DEBOUNCE, POLL_REMOTE, REMOTE_FOCUS_THROTTLE, REMOTE_RETRY_DELAY } =
  await import("../src/ui/timing.js");

/** A tracked repository on `main`, with these changed files. */
function repo(files: GitStatusResult["files"] = [], extra: Partial<GitStatusResult> = {}) {
  return {
    ahead: 0,
    behind: 0,
    branch: "main",
    files,
    isRepo: true,
    remotes: ["origin"],
    ...extra,
  } satisfies GitStatusResult;
}

let calls: unknown[][] = [];
let platform: StudioPlatform;

/** A platform member that records its calls beside the harness's own, for the defaults below. */
function logged<A extends unknown[], R>(name: string, fn: (...args: A) => R) {
  return (...args: A): R => {
    calls.push([name, ...args]);
    return fn(...args);
  };
}

function install(overrides: Partial<StudioPlatform> = {}) {
  const installed = installMockPlatform({
    gitBranches: logged("gitBranches", async () => ({
      branches: ["main", "feature"],
      current: "main",
    })),
    gitStatus: logged("gitStatus", async () =>
      repo([{ path: "pages/index.json", staged: false, status: "M" }]),
    ),
    ...overrides,
  });
  ({ calls } = installed.state);
  ({ platform } = installed);
  return installed;
}

/** The verbs the platform was asked, by name, in order. */
const asked = () => calls.map(([name]) => name);

beforeEach(() => {
  resetProjectShell();
  resetStudioState({ name: "Demo", projectRoot: "/p" });
  confirmAnswer = true;
  promptAnswer = null;
  confirms.length = 0;
  prompts.length = 0;
  pulls = 0;
  pullFailure = null;
  token = "ghp_token";
  repoCalls.length = 0;
  notes.length = 0;
  install();
  sc.setSourceControlDeps({});
});

afterEach(() => {
  sc.cleanupSourceControl();
});

// ─── Reading ─────────────────────────────────────────────────────────────────

describe("refreshGitStatus", () => {
  test("reads the status and the branches, stamps the time and bumps the revision", async () => {
    pinClock(1000);
    const { rev } = shell.git;
    await sc.refreshGitStatus();
    expect(shell.git.status?.files).toHaveLength(1);
    expect(shell.git.branches?.current).toBe("main");
    expect(shell.git.lastUpdated).toBe(1000);
    expect(shell.git.rev).toBe(rev + 1);
    expect(shell.git.loading).toBe(false);
    unpinClock();
  });

  test("does nothing with no project open", async () => {
    setProjectState(null);
    await sc.refreshGitStatus();
    expect(calls).toEqual([]);
  });

  test("a failed status is the one error line", async () => {
    install({
      gitStatus: async () => {
        throw new Error("no git");
      },
    });
    await sc.refreshGitStatus();
    expect(shell.git.error).toBe("no git");
  });

  test("a read that cannot reach the platform at all is the error line, not an unhandled rejection", async () => {
    const registered = globalThis.__jxPlatform;
    globalThis.__jxPlatform = undefined;
    try {
      await sc.refreshGitStatus();
    } finally {
      globalThis.__jxPlatform = registered;
    }
    expect(shell.git.error).toMatch(/^No platform registered/);
    expect(shell.git.loading).toBe(false);
  });

  test("a project that is not a repository is never asked for its branches", async () => {
    let branchReads = 0;
    install({
      gitBranches: async () => {
        branchReads += 1;
        throw new Error("not a work tree");
      },
      gitStatus: async () => ({ ...repo(), isRepo: false }),
    });
    shell.git.branches = { branches: ["stale"], current: "stale" };
    await sc.refreshGitStatus();
    expect(branchReads).toBe(0);
    expect(shell.git.status?.isRepo).toBe(false);
    expect(shell.git.branches).toBeNull();
    expect(shell.git.error).toBeNull();
  });

  test("a branch failure on a repository is reported", async () => {
    install({
      gitBranches: async () => {
        throw new Error("broken refs");
      },
    });
    await sc.refreshGitStatus();
    expect(shell.git.error).toBe("broken refs");
  });

  test("once the log has been read, every refresh reads it again", async () => {
    shell.git.logEntries = [];
    await sc.refreshGitStatus();
    expect(asked()).toContain("gitLog");
  });

  test("the log is fetched on request, and a failure is the error line", async () => {
    install({
      gitLog: async () => [
        { author: "ada", date: "2026-01-01T00:00:00Z", hash: "abc", message: "m" },
      ],
    });
    await sc.fetchGitLog();
    expect(shell.git.logEntries).toHaveLength(1);
    install({
      gitLog: async () => {
        throw new Error("log broke");
      },
    });
    await sc.fetchGitLog();
    expect(shell.git.error).toBe("log broke");
  });
});

// ─── Ordering: one answer, the newest ────────────────────────────────────────

/** A status read the test answers by hand, in whatever order it likes. */
function deferredStatus() {
  const pending: ((result: GitStatusResult) => void)[] = [];
  install({
    gitStatus: logged(
      "gitStatus",
      () =>
        new Promise<GitStatusResult>((resolve) => {
          pending.push(resolve);
        }),
    ),
  });
  return pending;
}

const wait = (ms: number) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });
const settle = () => wait(0);

describe("refresh ordering", () => {
  test("a read that answers after a newer one is discarded", async () => {
    const pending = deferredStatus();
    const first = sc.refreshGitStatus();
    const second = sc.refreshGitStatus();
    // The newer read answers first, then the older one arrives with what it saw before.
    pending[1]!(repo([{ path: "new.json", staged: false, status: "?" }]));
    await second;
    pending[0]!(repo([]));
    await first;
    expect(shell.git.status?.files.map((file) => file.path)).toEqual(["new.json"]);
    expect(shell.git.loading).toBe(false);
  });

  test("a superseded read leaves the loading flag to the read that superseded it", async () => {
    const pending = deferredStatus();
    const first = sc.refreshGitStatus();
    const second = sc.refreshGitStatus();
    pending[0]!(repo([]));
    await first;
    expect(shell.git.loading).toBe(true);
    pending[1]!(repo([]));
    await second;
    expect(shell.git.loading).toBe(false);
  });

  test("a stale failure is not the error line", async () => {
    const rejects: ((error: Error) => void)[] = [];
    let reads = 0;
    install({
      gitStatus: async () => {
        reads += 1;
        if (reads === 1) {
          return new Promise<GitStatusResult>((_resolve, reject) => {
            rejects.push(reject);
          });
        }
        return repo([]);
      },
    });
    const first = sc.refreshGitStatus();
    await sc.refreshGitStatus();
    rejects[0]!(new Error("stale"));
    await first;
    expect(shell.git.error).toBeNull();
  });

  test("a save during a read arms ONE trailing read rather than being dropped", async () => {
    const pending = deferredStatus();
    const first = sc.refreshGitStatus();
    // Three saves land while the read is out: it may have read the tree before any of them.
    await sc.noteFileSaved(null);
    await sc.noteFileSaved(null);
    sc.requestGitRefresh();
    expect(pending).toHaveLength(1);
    pending[0]!(repo([]));
    await first;
    await settle();
    expect(pending).toHaveLength(2);
    pending[1]!(repo([{ path: "saved.json", staged: false, status: "M" }]));
    await settle();
    await settle();
    expect(shell.git.status?.files.map((file) => file.path)).toEqual(["saved.json"]);
    expect(pending).toHaveLength(2);
  });

  test("a read that overlaps a verb leaves the verb's busy flag up, and reads again after it", async () => {
    const pending = deferredStatus();
    // A save's read is out when the author starts a verb.
    const read = sc.refreshGitStatus();
    let finishVerb: () => void = () => {};
    const verb = sc.withGitVerb(
      () =>
        new Promise<void>((resolve) => {
          finishVerb = resolve;
        }),
    );
    expect(shell.git.loading).toBe(true);
    // The earlier read answers mid-verb: its data lands, but the flag is the verb's.
    pending[0]!(repo([]));
    await read;
    expect(shell.git.loading).toBe(true);
    // The verb's own writes reach the watcher: nothing is read halfway through the verb.
    sc.requestGitRefresh();
    await settle();
    expect(pending).toHaveLength(1);
    expect(shell.git.loading).toBe(true);
    // The verb ends: the flag drops, and the read it deferred runs once.
    finishVerb();
    await verb;
    expect(pending).toHaveLength(2);
    pending[1]!(repo([]));
    await settle();
    expect(shell.git.loading).toBe(false);
  });

  test("a verb's own closing read answers a request made before it began", async () => {
    const pending = deferredStatus();
    const verb = sc.withGitVerb(async () => {
      sc.requestGitRefresh();
      const closing = sc.refreshGitStatus();
      pending[0]!(repo([]));
      await closing;
      expect(shell.git.loading).toBe(true);
    });
    await verb;
    await settle();
    expect(pending).toHaveLength(1);
    expect(shell.git.loading).toBe(false);
  });

  test("a request with nothing in flight reads at once; with no project, never", async () => {
    sc.requestGitRefresh();
    await settle();
    expect(asked()).toContain("gitStatus");
    calls.length = 0;
    setProjectState(null);
    sc.requestGitRefresh();
    await settle();
    expect(calls).toEqual([]);
  });

  test("a scheduled refresh waits for quiet, then reads once", async () => {
    sc.scheduleGitRefresh();
    sc.scheduleGitRefresh();
    sc.scheduleGitRefresh();
    await wait(GIT_REFRESH_DEBOUNCE / 2);
    expect(asked()).not.toContain("gitStatus");
    await wait(GIT_REFRESH_DEBOUNCE);
    expect(asked().filter((name) => name === "gitStatus")).toHaveLength(1);
  });

  test("leaving the project cancels a scheduled read and discards one in flight", async () => {
    const pending = deferredStatus();
    const inFlight = sc.refreshGitStatus();
    sc.scheduleGitRefresh();
    sc.cleanupSourceControl();
    pending[0]!(repo([{ path: "other-project.json", staged: false, status: "M" }]));
    await inFlight;
    expect(shell.git.status).toBeNull();
    expect(shell.git.loading).toBe(false);
    await wait(GIT_REFRESH_DEBOUNCE + 50);
    expect(pending).toHaveLength(1);
  });
});

// ─── Cloning, and what the host can do ───────────────────────────────────────

describe("cloning", () => {
  test("refuses out loud on a host that cannot clone", async () => {
    await sc.cloneRepository({ openRecentProject: async () => {} });
    expect(notes.at(-1)?.message).toBe("Cloning is not supported on this platform.");
  });

  test("asks for the URL, clones, and opens what it cloned", async () => {
    const roots: string[] = [];
    install({ gitClone: async () => ({ ok: true, root: "/cloned" }) });
    promptAnswer = "https://github.com/a/b.git";
    await sc.cloneRepository({
      openRecentProject: async (root) => {
        roots.push(root);
      },
    });
    expect(prompts[0]?.headline).toBe("Clone Git Repository");
    expect(prompts[0]?.opts.validate?.("  ", "")).toBe("Enter a repository URL.");
    expect(prompts[0]?.opts.validate?.("x", "")).toBe("");
    expect(roots).toEqual(["/cloned"]);
  });

  test("a dismissed prompt clones nothing, and a failure is reported", async () => {
    let cloned = 0;
    install({
      gitClone: async () => {
        cloned += 1;
        throw new Error("denied");
      },
    });
    await sc.cloneRepository({ openRecentProject: async () => {} });
    expect(cloned).toBe(0);
    promptAnswer = "https://x";
    await sc.cloneRepository({ openRecentProject: async () => {} });
    expect(notes.at(-1)).toMatchObject({ message: "Could not clone the repository." });
  });

  test("a clone with no root opens nothing", async () => {
    const roots: string[] = [];
    install({ gitClone: async () => ({ ok: true, root: "" }) });
    promptAnswer = "https://x";
    await sc.cloneRepository({
      openRecentProject: async (root) => {
        roots.push(root);
      },
    });
    expect(roots).toEqual([]);
  });

  test("the injected clone flow runs, and is a no-op before injection", () => {
    sc.runCloneRepository();
    let ran = 0;
    sc.setSourceControlDeps({
      cloneRepository: () => {
        ran += 1;
      },
    });
    sc.runCloneRepository();
    expect(ran).toBe(1);
  });

  test("the host's git semantics: sessions and pull requests are declared, not assumed", () => {
    expect(sc.platformHostsGit()).toBe(false);
    expect(sc.platformOpensPullRequests()).toBe(false);
    install({ createPullRequest: async () => ({ number: 1, url: "u" }), gitHosted: true });
    expect(sc.platformHostsGit()).toBe(true);
    expect(sc.platformOpensPullRequests()).toBe(true);
  });
});

// ─── Verbs ───────────────────────────────────────────────────────────────────

describe("the verbs", () => {
  test("including stages and leaving out unstages, then re-reads", async () => {
    await sc.setIncluded("a.json", true);
    await sc.setIncluded("b.json", false);
    expect(calls.filter(([name]) => name === "gitStage" || name === "gitUnstage")).toEqual([
      ["gitStage", ["a.json"]],
      ["gitUnstage", ["b.json"]],
    ]);
    expect(asked()).toContain("gitStatus");
  });

  test("include all stages what is left out, and leave all out unstages what is in", async () => {
    shell.git.status = repo([
      { path: "a.json", staged: true, status: "M" },
      { path: "b.json", staged: false, status: "M" },
    ]);
    await sc.setAllIncluded(true);
    shell.git.status = repo([
      { path: "a.json", staged: true, status: "M" },
      { path: "b.json", staged: false, status: "M" },
    ]);
    await sc.setAllIncluded(false);
    expect(calls.filter(([name]) => name === "gitStage" || name === "gitUnstage")).toEqual([
      ["gitStage", ["b.json"]],
      ["gitUnstage", ["a.json"]],
    ]);
  });

  test("include all with nothing to move asks git nothing", async () => {
    shell.git.status = repo([{ path: "a.json", staged: true, status: "M" }]);
    await sc.setAllIncluded(true);
    expect(calls).toEqual([]);
  });

  test("a failing verb is the error line and drops the busy flag", async () => {
    install({
      gitStage: async () => {
        throw new Error("index.lock");
      },
    });
    expect(await sc.gitAction((plat) => plat.gitStage(["x"]))).toBe(false);
    expect(shell.git.error).toBe("index.lock");
    expect(shell.git.loading).toBe(false);
  });

  test("fetch, push and pull run their verbs; a failed pull is the error line", async () => {
    await sc.fetchRemote();
    await sc.pushCurrentBranch();
    await sc.pullRemote();
    expect(asked()).toEqual(expect.arrayContaining(["gitFetch", "gitPush"]));
    expect(pulls).toBe(1);
    expect(notes.at(-1)?.message).toBe("Pulled the latest changes.");
    pullFailure = new Error("conflict");
    await sc.pullRemote();
    expect(shell.git.error).toBe("conflict");
    expect(notes.at(-1)?.message).toBe("Could not pull the latest changes.");
    expect(shell.git.pulling).toBe(false);
    expect(shell.git.loading).toBe(false);
  });

  test("a Push that gets through takes the refused push down", async () => {
    problems.push({
      at: 0,
      id: "refused",
      key: "publish.push:/p",
      message: "refused",
      severity: "error",
      tier: "problem",
    });
    await sc.pushCurrentBranch();
    expect(problems).toHaveLength(0);
  });

  test("a Push that fails again leaves its own output on the refused push", async () => {
    problems.push({
      action: "git.push",
      at: 0,
      id: "refused",
      key: "publish.push:/p",
      message: "refused",
      severity: "error",
      tier: "problem",
    });
    shell.git.branches = { branches: ["main"], current: "main" };
    install({ gitPush: () => Promise.reject(new Error("could not reach origin")) });
    await sc.pushCurrentBranch();
    expect(notes.at(-1)).toMatchObject({
      message: "Committed, but the push was refused.",
      options: { action: "git.push", detail: "could not reach origin", key: "publish.push:/p" },
    });
    // The branch's rules refuse it now: the offer is declined, and a Push button would be no use.
    install({ gitPush: () => Promise.reject(new Error("(protected branch hook declined)")) });
    await sc.pushCurrentBranch();
    expect(notes.at(-1)?.options.detail).toBe("(protected branch hook declined)");
    expect(notes.at(-1)?.options.action).toBeUndefined();
    // And where the new branch's own push is what failed, that is the output that stands.
    promptAnswer = "studio/fix";
    install({
      gitPush: (opts) =>
        Promise.reject(
          new Error(opts?.setUpstream ? "new branch: denied" : "(protected branch hook declined)"),
        ),
    });
    await sc.pushCurrentBranch();
    expect(notes.at(-1)?.options.detail).toBe("new branch: denied");
    problems.length = 0;
  });

  test("a Push from a branch with no upstream keeps the refused push as it was filed", async () => {
    // A refused Send for review: filed with no button, the new branch tracking nothing.
    problems.length = 0;
    problems.push({
      at: 0,
      detail: "could not reach origin",
      id: "refused",
      key: "publish.push:/p",
      message: "refused",
      severity: "error",
      tier: "problem",
    });
    const noUpstream =
      "git push failed: fatal: The current branch studio/fix has no upstream branch.";
    install({ gitPush: () => Promise.reject(new Error(noUpstream)) });
    await sc.pushCurrentBranch();
    expect(notes).toEqual([]);
    expect(shell.git.error).toBe(noUpstream);
    problems.length = 0;
  });

  test("a failed Push gives a refused push filed without a button none", async () => {
    problems.length = 0;
    problems.push({
      at: 0,
      id: "refused",
      key: "publish.push:/p",
      message: "refused",
      severity: "error",
      tier: "problem",
    });
    install({ gitPush: () => Promise.reject(new Error("offline")) });
    await sc.pushCurrentBranch();
    expect(notes.at(-1)?.options.detail).toBe("offline");
    expect(notes.at(-1)?.options.action).toBeUndefined();
    problems.length = 0;
  });

  test("a Push that fails with no refused push listed files none", async () => {
    problems.length = 0;
    install({ gitPush: () => Promise.reject(new Error("offline")) });
    await sc.pushCurrentBranch();
    expect(notes).toEqual([]);
    expect(shell.git.error).toBe("offline");
  });

  test("a push the branch's rules refuse is offered a branch, and declining says why", async () => {
    install({
      gitPush: () => Promise.reject(new Error("(protected branch hook declined)")),
    });
    shell.git.branches = { branches: ["main"], current: "main" };
    await sc.pushCurrentBranch();
    expect(shell.git.error).toMatch(/^main is protected on GitHub/);
    expect(shell.git.loading).toBe(false);
    install({ gitPush: () => Promise.reject(new Error("offline")) });
    await sc.pushCurrentBranch();
    expect(shell.git.error).toBe("offline");
  });

  test("discard asks first, refuses an untracked file, and discards on yes", async () => {
    shell.git.status = repo([
      { path: "a.json", staged: false, status: "M" },
      { path: "new.json", staged: false, status: "U" },
    ]);
    await sc.discardFile("new.json");
    expect(confirms).toEqual([]);
    confirmAnswer = false;
    await sc.discardFile("a.json");
    expect(asked()).not.toContain("gitDiscard");
    confirmAnswer = true;
    await sc.discardFile("a.json");
    expect(calls.find(([name]) => name === "gitDiscard")).toEqual(["gitDiscard", ["a.json"]]);
  });

  test("initialize tracks the project and re-reads; a failure is reported with its Retry", async () => {
    await sc.initRepository();
    expect(asked()).toEqual(["gitInit", "gitStatus", "gitBranches"]);
    install({
      gitInit: async () => {
        throw new Error("read-only");
      },
    });
    await sc.initRepository();
    expect(notes.at(-1)).toMatchObject({
      message: "Could not initialize the repository.",
      options: { action: "git.init" },
    });
  });

  test("create repository is named after the project, with a default", async () => {
    await sc.createRepository();
    setProjectState(null);
    await sc.createRepository();
    expect(repoCalls).toEqual([{ projectName: "Demo" }, { projectName: "my-project" }]);
  });

  test("signing in says so only when it worked", async () => {
    await sc.signInToGithub();
    token = null;
    await sc.signInToGithub();
    expect(notes.map((note) => note.message)).toEqual(["Signed in to GitHub."]);
  });
});

describe("branches", () => {
  test("checking out the current branch asks git nothing", async () => {
    shell.git.branches = { branches: ["main"], current: "main" };
    await sc.checkoutBranch("main");
    expect(calls).toEqual([]);
  });

  test("another branch is checked out in place on an ordinary working tree", async () => {
    shell.git.branches = { branches: ["main", "feature"], current: "main" };
    await sc.checkoutBranch("feature");
    expect(confirms).toEqual([]);
    expect(calls[0]).toEqual(["gitCheckout", "feature"]);
  });

  test("where a branch is a session, the reload is asked about first", async () => {
    install({ gitHosted: true });
    shell.git.branches = { branches: ["main", "feature"], current: "main" };
    confirmAnswer = false;
    await sc.checkoutBranch("feature");
    expect(confirms[0]).toContain("reloads Studio on that branch");
    expect(asked()).not.toContain("gitCheckout");
    confirmAnswer = true;
    await sc.checkoutBranch("feature");
    expect(asked()).toContain("gitCheckout");
  });

  test("a new branch is named in a prompt and created from the current one", async () => {
    shell.git.branches = { branches: ["main"], current: "main" };
    await sc.createBranch();
    expect(asked()).not.toContain("gitCreateBranch");
    expect(prompts[0]?.opts.message).toBe("Branching from main.");
    expect(prompts[0]?.opts.validate?.("", "")).toBe("Enter a branch name.");
    expect(prompts[0]?.opts.validate?.("x", "")).toBe("");
    promptAnswer = "  studio/pricing ";
    await sc.createBranch();
    expect(calls.find(([name]) => name === "gitCreateBranch")).toEqual([
      "gitCreateBranch",
      "studio/pricing",
    ]);
  });

  test("spaces in a branch name become hyphens, because git refuses them", async () => {
    promptAnswer = " new  hero design ";
    await sc.createBranch();
    expect(calls.find(([name]) => name === "gitCreateBranch")).toEqual([
      "gitCreateBranch",
      "new-hero-design",
    ]);
  });

  test("with no branch read yet, the prompt says where it branches from in words", async () => {
    await sc.createBranch();
    expect(prompts[0]?.opts.message).toBe("Branching from the current branch.");
    shell.git.status = repo([], { branch: "trunk" });
    await sc.createBranch();
    expect(prompts[1]?.opts.message).toBe("Branching from trunk.");
  });
});

// ─── Comparisons ─────────────────────────────────────────────────────────────

describe("comparisons", () => {
  function withFiles(files: Record<string, string>, show = "old") {
    return install({
      gitShow: async () => show,
      readFile: async (path: string) => {
        const content = files[path];
        if (content === undefined) {
          throw new Error(`no such file: ${path}`);
        }
        return content;
      },
    });
  }

  test("each side is read only where it exists", async () => {
    withFiles({ "a.json": "new" });
    expect(await sc.readGitDiff("a.json", "M")).toEqual({
      currentContent: "new",
      filePath: "a.json",
      fileStatus: "M",
      originalContent: "old",
    });
    const added = await sc.readGitDiff("a.json", "A");
    expect(added.originalContent).toBe("");
    const deleted = await sc.readGitDiff("gone.json", "D");
    expect(deleted.currentContent).toBe("");
  });

  test("the lens reader answers null when the read fails", async () => {
    withFiles({});
    const { warn } = console;
    console.warn = () => {};
    expect(await sc.loadDiffForLens("missing.json", "M")).toBeNull();
    console.warn = warn;
  });

  test("a save of the compared file re-reads it; another file's only bumps the revision", async () => {
    withFiles({ "a.json": "v2" });
    shell.git.loading = true;
    shell.git.diffState = {
      currentContent: "v1",
      filePath: "a.json",
      fileStatus: "M",
      originalContent: "old",
    };
    const { rev } = shell.git;
    await sc.noteFileSaved("b.json");
    expect(shell.git.rev).toBe(rev + 1);
    expect(shell.git.diffState.currentContent).toBe("v1");
    // Busy: the save does not start a second status read.
    expect(asked()).not.toContain("gitStatus");
    await sc.noteFileSaved("a.json");
    expect(shell.git.diffState.currentContent).toBe("v2");
    await sc.noteFileSaved(null);
  });

  test("a save that cannot be re-read keeps the last clean comparison", async () => {
    withFiles({});
    shell.git.loading = true;
    shell.git.diffState = {
      currentContent: "v1",
      filePath: "a.json",
      fileStatus: "M",
      originalContent: "old",
    };
    await sc.noteFileSaved("a.json");
    expect(shell.git.diffState.currentContent).toBe("v1");
  });

  test("a refresh re-reads the open comparison, and drops one for a file no longer changed", async () => {
    withFiles({ "pages/index.json": "fresh" });
    shell.git.diffState = {
      currentContent: "stale",
      filePath: "pages/index.json",
      fileStatus: "M",
      originalContent: "old",
    };
    await sc.refreshGitStatus();
    expect(shell.git.diffState.currentContent).toBe("fresh");
    install({ gitStatus: async () => repo([]) });
    await sc.refreshGitStatus();
    expect(shell.git.diffState).toBeNull();
  });

  test("a comparison with the copy on disk outlives a refresh, and a save of its file ends it", async () => {
    withFiles({ "pages/index.json": "fresh" });
    const disk = {
      currentContent: "mine",
      filePath: "pages/index.json",
      fileStatus: "disk",
      originalContent: "theirs",
    };
    shell.git.diffState = { ...disk };
    await sc.refreshGitStatus();
    expect(shell.git.diffState).toEqual(disk);
    shell.git.loading = true;
    await sc.noteFileSaved("pages/index.json");
    expect(shell.git.diffState).toBeNull();
  });

  test("a refresh whose re-read fails keeps the comparison", async () => {
    withFiles({});
    shell.git.diffState = {
      currentContent: "kept",
      filePath: "pages/index.json",
      fileStatus: "M",
      originalContent: "old",
    };
    await sc.refreshGitStatus();
    expect(shell.git.diffState.currentContent).toBe("kept");
  });
});

// ─── Rows ────────────────────────────────────────────────────────────────────

describe("rows", () => {
  test("a change is filed the way the site is organised, never by folder name", () => {
    resetStudioState({
      name: "Demo",
      projectConfig: {
        content: {
          events: { source: "./content/events/{locale}/" },
          exhibitions: { source: "./content/exhibitions/{locale}/" },
        },
        name: "Demo",
      },
      projectRoot: "/p",
    });
    /* Two collections whose folders both end in `en` stay apart, the root files are Other, and a
       page directory's private part is still the pages. */
    expect(
      [
        "pages/index.json",
        "pages/_partials/nav.json",
        "content/events/en/b.md",
        "content/exhibitions/en/a.md",
        "components/card.json",
        "layouts/base.json",
        "styles/site.css",
        "public/hero.jpg",
        "project.json",
        "src/app.ts",
      ].map((path) => sc.changeGroupKey(path)),
    ).toEqual([
      "pages",
      "pages",
      "events",
      "exhibitions",
      "folder:components",
      "folder:layouts",
      "folder:styles",
      "media",
      "other",
      "other",
    ]);
    resetStudioState({ name: "Demo", projectRoot: "/p" });
  });
});

describe("including what has not been shown", () => {
  test("a path is new once: unstaged ones are returned, every listed one is marked shown", () => {
    shell.git.status = repo([
      { path: "a.json", staged: false, status: "M" },
      { path: "b.json", staged: true, status: "M" },
    ]);
    const answers = [sc.unshownUnstagedChanges(), sc.unshownUnstagedChanges()];
    expect(answers).toEqual([["a.json"], []]);
  });

  test("a path that left the status is new again, and so is every path of another project", async () => {
    const changed = [{ path: "a.json", staged: false, status: "M" }];
    let files = changed;
    install({ gitStatus: async () => repo(files) });
    const answers: string[][] = [];
    const show = async (next: typeof changed) => {
      files = next;
      await sc.refreshGitStatus();
      answers.push(sc.unshownUnstagedChanges());
    };
    await show(changed);
    await show([]);
    await show(changed);
    resetStudioState({ name: "Other", projectRoot: "/q" });
    await show(changed);
    expect(answers).toEqual([["a.json"], [], ["a.json"], ["a.json"]]);
  });

  test("a change published while Review changes is off the stage is included when it changes again", async () => {
    const page = { path: "pages/index.json", staged: false, status: "M" };
    const left = { path: "pages/about.json", staged: false, status: "M" };
    let files = [page, left];
    install({
      gitStage: logged("gitStage", async () => {}),
      gitStatus: async () => repo(files),
    });
    await sc.refreshGitStatus();
    await sc.includeNewChanges();
    // The commit takes the page and leaves the other, which the author cleared. Nothing on screen
    // Asks what is new until there is something to show again.
    files = [left];
    await sc.refreshGitStatus();
    files = [page, left];
    await sc.refreshGitStatus();
    await sc.includeNewChanges();
    expect(calls.filter(([name]) => name === "gitStage")).toEqual([
      ["gitStage", ["pages/index.json", "pages/about.json"]],
      ["gitStage", ["pages/index.json"]],
    ]);
  });

  test("cleanup forgets what was shown", () => {
    shell.git.status = repo([{ path: "a.json", staged: false, status: "M" }]);
    const first = sc.unshownUnstagedChanges();
    sc.cleanupSourceControl();
    expect([first, sc.unshownUnstagedChanges()]).toEqual([["a.json"], ["a.json"]]);
  });

  test("stages what is new, and waits out a read in flight or a project git does not track", async () => {
    const changed = [{ path: "a.json", staged: false, status: "M" }];
    install({ gitStage: logged("gitStage", async () => {}), gitStatus: async () => repo(changed) });
    const staged = () => calls.filter(([name]) => name === "gitStage");
    const counts: number[] = [];
    shell.git.status = repo(changed);
    shell.git.loading = true;
    await sc.includeNewChanges();
    counts.push(staged().length);
    shell.git.loading = false;
    shell.git.status = repo(changed, { isRepo: false });
    await sc.includeNewChanges();
    counts.push(staged().length);
    shell.git.status = repo(changed);
    await sc.includeNewChanges();
    counts.push(staged().length);
    // The mock's index does not move, so this is the author having left it out since.
    shell.git.status = repo(changed);
    await sc.includeNewChanges();
    counts.push(staged().length);
    expect(counts).toEqual([0, 0, 1, 1]);
    expect(staged()[0]).toEqual(["gitStage", ["a.json"]]);
  });

  test("a commit row carries the short hash, the author and the age", () => {
    pinClock("2026-01-01T01:00:00Z");
    expect(
      sc.commitRow({
        author: "ada",
        date: "2026-01-01T00:00:00Z",
        hash: "abcdef123",
        message: "m",
      }),
    ).toEqual({ hash: "abcdef1", key: "abcdef123", message: "m", meta: "ada · 1h ago" });
    expect(sc.lastUpdatedLabel(null)).toBe("");
    expect(sc.lastUpdatedLabel(Date.parse("2026-01-01T01:00:00Z"))).toMatch(/^Last updated /);
    unpinClock();
  });
});

// ─── The poll ────────────────────────────────────────────────────────────────

describe("the poll", () => {
  test("refreshes only while Publish is showing and idle, and stops on cleanup", async () => {
    const realSetInterval = globalThis.setInterval;
    const realClear = globalThis.clearInterval;
    let tick: (() => void) | null = null;
    let cleared = 0;
    const fakeSetInterval = (fn: () => void) => {
      tick = fn;
      return 123_456;
    };
    const fakeClearInterval = () => {
      cleared += 1;
    };
    /* SAFETY: the flow arms its poll as `setInterval(() => {…}, POLL_GIT)`, a function handler and
       a delay, and only ever hands the handle back to `clearInterval`, so a fake that records the
       handler and returns an inert numeric id serves every use. Both are restored in `finally`. */
    globalThis.setInterval = fakeSetInterval as typeof setInterval;
    globalThis.clearInterval = fakeClearInterval;
    try {
      sc.armGitPoll();
      sc.armGitPoll();
      shell.workspace = "design";
      tick!();
      expect(asked()).not.toContain("gitStatus");
      shell.workspace = "publish";
      shell.git.loading = true;
      tick!();
      expect(asked()).not.toContain("gitStatus");
      shell.git.loading = false;
      tick!();
      await Promise.resolve();
      expect(asked()).toContain("gitStatus");
      sc.cleanupSourceControl();
      sc.cleanupSourceControl();
      expect(cleared).toBe(1);
    } finally {
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClear;
      shell.workspace = "design";
    }
  });
});

// ─── The commands ────────────────────────────────────────────────────────────

describe("the Source Control family", () => {
  test("keeps the ids the deploy checklist, the notices and the Publish callout name", () => {
    expect(sc.sourceControlCommands().map((command) => command.id)).toEqual(
      expect.arrayContaining([
        "git.init",
        "git.createGithubRepository",
        "git.pull",
        "git.push",
        "git.signInToGithub",
      ]),
    );
    void platform;
  });
});

// ─── The background fetch ────────────────────────────────────────────────────

describe("the background fetch", () => {
  const fetches = () => asked().filter((name) => name === "gitFetch").length;
  /** A remote that gains `behind` commits once it has been fetched. */
  function remoteAhead(behind: number, extra: Partial<GitStatusResult> = {}) {
    let fetched = false;
    install({
      gitFetch: logged("gitFetch", async () => {
        fetched = true;
      }),
      gitStatus: logged("gitStatus", async () =>
        repo([], { behind: fetched ? behind : 0, ...extra }),
      ),
    });
  }

  afterEach(() => {
    unpinClock();
  });

  test("brings in the new behind count without raising busy or clearing the error line", async () => {
    remoteAhead(3);
    shell.git.status = repo();
    shell.git.error = "earlier";
    const checking = sc.checkRemote();
    expect(shell.git.loading).toBe(false);
    expect(shell.git.error).toBe("earlier");
    await checking;
    await harness.flush(4);
    expect(shell.git.status.behind).toBe(3);
  });

  test("re-reads nothing when the answer has not moved", async () => {
    remoteAhead(0);
    shell.git.status = repo();
    const { rev } = shell.git;
    await sc.checkRemote();
    await harness.flush(4);
    expect(shell.git.rev).toBe(rev);
  });

  test("asks nothing of a project with no remote", async () => {
    remoteAhead(1, { remotes: [] });
    await sc.checkRemote();
    expect(fetches()).toBe(0);
  });

  test("a failure is silent and quiets the next checks", async () => {
    pinClock(1_000_000);
    install({
      gitFetch: logged("gitFetch", async () => {
        throw new Error("offline");
      }),
      gitStatus: logged("gitStatus", async () => repo()),
    });
    await sc.checkRemote();
    await sc.checkRemote();
    expect(fetches()).toBe(1);
    expect(shell.git.error).toBeNull();
    expect(notes).toEqual([]);
    pinClock(1_000_000 + REMOTE_RETRY_DELAY);
    await sc.checkRemote();
    expect(fetches()).toBe(2);
  });

  test("arming fetches at once and on return to the window, throttled, until cleanup", async () => {
    pinClock(1_000_000);
    remoteAhead(0);
    sc.armRemoteWatch();
    sc.armRemoteWatch();
    await harness.flush(4);
    expect(fetches()).toBe(1);
    globalThis.dispatchEvent(new Event("focus"));
    await harness.flush(4);
    expect(fetches()).toBe(1);
    pinClock(1_000_000 + REMOTE_FOCUS_THROTTLE);
    globalThis.dispatchEvent(new Event("focus"));
    await harness.flush(4);
    expect(fetches()).toBe(2);
    sc.cleanupSourceControl();
    pinClock(1_000_000 + REMOTE_FOCUS_THROTTLE * 3);
    globalThis.dispatchEvent(new Event("focus"));
    await harness.flush(4);
    expect(fetches()).toBe(2);
  });

  test("a second check while one is in flight joins it", async () => {
    remoteAhead(0);
    shell.git.status = repo();
    const first = sc.checkRemote();
    expect(sc.checkRemote()).toBe(first);
    await first;
    expect(fetches()).toBe(1);
  });

  test("keeps fetching on the interval, but not while the window is hidden", async () => {
    remoteAhead(0);
    shell.git.status = repo();
    const interval = spyOn(globalThis, "setInterval");
    let visibility = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    try {
      sc.armRemoteWatch();
      const [tick] = interval.mock.calls.find(([, delay]) => delay === POLL_REMOTE)!;
      const run = async () => {
        /* SAFETY: the timer was armed with a function taking nothing. */
        (tick as () => void)();
        await harness.flush(4);
      };
      await harness.flush(4);
      await run();
      expect(fetches()).toBe(2);
      visibility = "hidden";
      await run();
      expect(fetches()).toBe(2);
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
      interval.mockRestore();
      sc.cleanupSourceControl();
    }
  });

  test("a pull waits for the fetch in flight, and a second pull is ignored", async () => {
    const release = Promise.withResolvers<null>();
    install({
      gitFetch: logged("gitFetch", async () => {
        await release.promise;
      }),
      gitStatus: logged("gitStatus", async () => repo()),
    });
    shell.git.status = repo();
    pulls = 0;
    const checking = sc.checkRemote();
    const first = sc.pullRemote();
    const second = sc.pullRemote();
    await harness.flush(4);
    expect(pulls).toBe(0);
    release.resolve(null);
    await Promise.all([checking, first, second]);
    expect(pulls).toBe(1);
    expect(shell.git.pulling).toBe(false);
  });
});

describe("a failed verb", () => {
  test("checks the remote, so Pull Updates appears beside the error", async () => {
    let fetched = false;
    install({
      gitFetch: logged("gitFetch", async () => {
        fetched = true;
      }),
      gitPush: () => Promise.reject(new Error("rejected: fetch first")),
      gitStatus: logged("gitStatus", async () => repo([], { behind: fetched ? 2 : 0 })),
    });
    shell.git.status = repo();
    await sc.pushCurrentBranch();
    await harness.flush(6);
    expect(shell.git.status.behind).toBe(2);
    expect(shell.git.error).toBe("rejected: fetch first");
  });
});
