/** A real repository on purpose: everything here is about what git does. */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listBranches, switchBranch } from "../src/git-branches";

const REPO = mkdtempSync(join(tmpdir(), "jx-git-branches-"));

function git(...args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd: REPO,
    // The developer's own git config must not decide what these tests see.
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    stderr: "pipe",
    stdout: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args[0]} failed: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

const run = async (args: string[]) => git(...args);

afterAll(() => {
  rmSync(REPO, { force: true, recursive: true });
});

describe("branches", () => {
  test("a branch on two remotes is offered once, and switching to it tracks origin", async () => {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("commit", "-q", "--allow-empty", "-m", "initial");
    for (const remote of ["origin", "fork"]) {
      git("remote", "add", remote, "./no-such-remote");
      git("update-ref", `refs/remotes/${remote}/shared`, "HEAD");
    }

    expect(await listBranches(run)).toEqual(["main", "shared"]);

    await switchBranch(run, "shared");
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("shared");
    expect(git("rev-parse", "--abbrev-ref", "shared@{upstream}")).toBe("origin/shared");
  });
});
