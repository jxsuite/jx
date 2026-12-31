/**
 * The Problem a failed sync on open leaves behind ("The project could not be synced with its
 * remote"), and what takes it off the list: a push or a pull that gets through.
 */
import { installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import { autoSyncProjectOnOpen } from "../src/packages/pull-package-sync";
import { publishChanges } from "../src/publish/publish-changes";
import { pullRemote, pushCurrentBranch } from "../src/publish/source-control";
import { problems, resetNotifications } from "../src/services/notify";
import { resetProjectShell, shell } from "../src/shell";
import type { GitStatusResult } from "../src/types";

/** A branch nobody has pushed: it has a remote to sync with and no upstream to pull from. */
const STATUS: GitStatusResult = {
  ahead: 0,
  behind: 0,
  branch: "main",
  files: [{ path: "pages/index.json", staged: true, status: "M" }],
  isRepo: true,
  remotes: ["origin"],
};

const UNSYNCED = "The project could not be synced with its remote.";
const listed = () => problems.map((problem) => problem.message);

let pullFailure: Error | null = null;

beforeEach(async () => {
  resetProjectShell();
  resetStudioState({ name: "Demo", projectConfig: { name: "Demo" }, projectRoot: "/p" });
  resetNotifications();
  installMockPlatform({
    gitBranches: async () => ({ branches: ["main"], current: "main" }),
    gitPull: async () => {
      if (pullFailure) {
        throw pullFailure;
      }
    },
    gitStatus: async () => STATUS,
  });
  pullFailure = new Error("There is no tracking information for the current branch.");
  await autoSyncProjectOnOpen();
  shell.git.status = STATUS;
  shell.git.commitMessage = "First publish";
});

describe("a sync that failed on open", () => {
  test.each([
    ["Push", pushCurrentBranch],
    ["Commit and push", () => publishChanges("live")],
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
    expect(listed()).toEqual([]);
  });

  test("stays listed when the push is refused", async () => {
    installMockPlatform({
      gitPush: async () => {
        throw new Error("connection refused");
      },
      gitStatus: async () => STATUS,
    });
    await pushCurrentBranch();
    expect(listed()).toContain(UNSYNCED);
  });
});
