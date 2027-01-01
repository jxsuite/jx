/**
 * The Problem a failed sync on open leaves behind ("The project could not be synced with its
 * remote"), and what takes it off the list: a plain push or a pull of the branch that failed.
 */
import { installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { GitStatusResult, StudioPlatform } from "../src/types";

let promptAnswer = "";
// Every other export stays real: modules this one loads draw through the layers too.
const realLayers = await import("../src/ui/layers");
void mock.module("../src/ui/layers.js", () => ({
  ...realLayers,
  showPromptDialog: async () => promptAnswer,
}));

const { autoSyncProjectOnOpen } = await import("../src/packages/pull-package-sync");
const { publishAsBranch, publishChanges } = await import("../src/publish/publish-changes");
const { runDeploy } = await import("../src/publish/publish-commands");
const { pullRemote, pushCurrentBranch } = await import("../src/publish/source-control");
const { problems, resetNotifications } = await import("../src/services/notify");
const { resetProjectShell, shell } = await import("../src/shell");

const UNSYNCED = "The project could not be synced with its remote.";
const listed = () => problems.map((problem) => problem.message);

let branch = "main";
let behind = 0;
let pullFailure: Error | null = null;

/** A branch nobody has pushed: it has a remote to sync with and no upstream to pull from. */
const status = (): GitStatusResult => ({
  ahead: 0,
  behind,
  branch,
  files: [{ path: "pages/index.json", staged: true, status: "M" }],
  isRepo: true,
  remotes: ["origin"],
});

function install(overrides: Partial<StudioPlatform> = {}) {
  installMockPlatform({
    createPullRequest: async () => ({ number: 1, url: "u" }),
    gitBranches: async () => ({ branches: ["main"], current: branch }),
    gitCreateBranch: async (name) => {
      branch = name;
    },
    gitPull: async () => {
      if (pullFailure) {
        throw pullFailure;
      }
    },
    gitStatus: async () => status(),
    ...overrides,
  });
}

beforeEach(async () => {
  branch = "main";
  behind = 0;
  resetProjectShell();
  resetStudioState({ name: "Demo", projectConfig: { name: "Demo" }, projectRoot: "/p" });
  resetNotifications();
  install();
  pullFailure = new Error("There is no tracking information for the current branch.");
  await autoSyncProjectOnOpen();
  shell.git.status = status();
  shell.git.branches = { branches: ["main"], current: "main" };
  shell.git.commitMessage = "First publish";
});

describe("a sync that failed on open", () => {
  test.each([
    ["Push", pushCurrentBranch],
    ["Commit and push", () => publishChanges("live")],
    ["a deploy's push", () => runDeploy()],
    [
      "Pull Updates",
      () => {
        pullFailure = null;
        return pullRemote();
      },
    ],
  ])("is no longer a Problem once %s gets through", async (_verb, run) => {
    expect(listed()).toEqual([UNSYNCED]);
    await run();
    expect(listed()).not.toContain(UNSYNCED);
  });

  /** Switch branches while the push or the pull is running. */
  const checkingOut = (next: string): Partial<StudioPlatform> => ({
    gitPull: async () => {
      branch = next;
    },
    gitPush: async () => {
      branch = next;
    },
  });

  test.each([
    ["Push", pushCurrentBranch],
    ["Commit and push", () => publishChanges("live")],
    ["a deploy's push", () => runDeploy()],
    ["Pull Updates", pullRemote],
  ])("…and %s clears the branch it ran on, whatever is checked out by then", async (_verb, run) => {
    install(checkingOut("elsewhere"));
    await run();
    expect(listed()).not.toContain(UNSYNCED);
  });

  test.each([
    ["Push", pushCurrentBranch],
    ["Pull Updates", pullRemote],
  ])(
    "stays listed when %s runs on another branch and main is checked out meanwhile",
    async (_verb, run) => {
      branch = "studio/other";
      install(checkingOut("main"));
      await run();
      expect(listed()).toContain(UNSYNCED);
    },
  );

  test("is no longer a Problem once a later sync on open gets through", async () => {
    pullFailure = null;
    await autoSyncProjectOnOpen();
    expect(listed()).not.toContain(UNSYNCED);
  });

  test("belongs to the project that was syncing, though another is opened during the pull", async () => {
    resetNotifications();
    const here = { name: "Demo", projectConfig: { name: "Demo" }, projectRoot: "/p" };
    install({
      gitPull: async () => {
        resetStudioState({ ...here, projectRoot: "/q" });
        throw new Error("no tracking information");
      },
    });
    await autoSyncProjectOnOpen();
    resetStudioState(here);
    install();
    expect(listed()).toEqual([UNSYNCED]);
    await pushCurrentBranch();
    expect(listed()).not.toContain(UNSYNCED);
  });

  test("…nor once a publish to a new branch has pulled this one up to date", async () => {
    install({
      gitCommitBranch: async (opts) => ({ branch: opts.branch, kept: [], moved: [], sha: "c9" }),
      gitHosted: true,
    });
    pullFailure = null;
    promptAnswer = "studio/update";
    expect(await publishAsBranch("Update", ["pages/index.json"])).toBe(true);
    expect(listed()).not.toContain(UNSYNCED);
  });

  test.each([
    ["Push", pushCurrentBranch],
    ["Commit and push", () => publishChanges("live")],
    ["a deploy's push", () => runDeploy()],
    ["Pull Updates", pullRemote],
    ["a sync on open", autoSyncProjectOnOpen],
  ])("stays listed when %s succeeds and the branch is still behind", async (_verb, run) => {
    behind = 2;
    pullFailure = null;
    await run();
    expect(listed()).toContain(UNSYNCED);
  });

  test("stays listed when a branch that was behind is switched away from during a push", async () => {
    behind = 2;
    install(checkingOut("elsewhere"));
    await pushCurrentBranch();
    expect(listed()).toContain(UNSYNCED);
  });

  test("stays listed when another branch is checked out by the time a sync on open pulls", async () => {
    install(checkingOut("elsewhere"));
    await autoSyncProjectOnOpen();
    expect(branch).toBe("elsewhere");
    expect(listed()).toContain(UNSYNCED);
  });

  test("stays listed when the push is refused", async () => {
    install({
      gitPush: async () => {
        throw new Error("connection refused");
      },
    });
    await pushCurrentBranch();
    expect(listed()).toContain(UNSYNCED);
  });

  test("stays listed when Send for review pushes a branch of its own, and when that one is pushed or pulled", async () => {
    expect(await publishChanges("review")).toBe(true);
    expect(branch).toBe("studio/first-publish");
    expect(listed()).toContain(UNSYNCED);
    await pushCurrentBranch();
    expect(listed()).toContain(UNSYNCED);
    pullFailure = null;
    await pullRemote();
    expect(listed()).toContain(UNSYNCED);
  });

  test("stays listed when a refused push is moved to a new branch", async () => {
    install({
      gitPush: async (opts) => {
        if (!opts?.setUpstream) {
          throw new Error("push declined due to repository rule violations");
        }
      },
    });
    promptAnswer = "studio/moved";
    await pushCurrentBranch();
    expect(branch).toBe("studio/moved");
    expect(listed()).toContain(UNSYNCED);
  });
});
