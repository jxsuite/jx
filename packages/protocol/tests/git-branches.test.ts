// oxlint-disable typescript/await-thenable -- bun test `.rejects` matchers are typed `void` but return real Promises.
/** A real repository on purpose: everything here is about what git does. */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultRemote, listBranches, switchBranch } from "../src/git-branches";

const REPO = mkdtempSync(join(tmpdir(), "jx-git-branches-"));
const REMOTES_REPO = mkdtempSync(join(tmpdir(), "jx-git-remotes-"));

function gitIn(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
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

const git = (...args: string[]) => gitIn(REPO, ...args);
const run = async (args: string[]) => git(...args);

afterAll(() => {
  rmSync(REPO, { force: true, recursive: true });
  rmSync(REMOTES_REPO, { force: true, recursive: true });
});

test("the default remote is the only one, whatever its name, else origin", async () => {
  const remotes = (...args: string[]) => gitIn(REMOTES_REPO, ...args);
  const pick = () => defaultRemote(async (args) => remotes(...args));
  remotes("init", "-q");
  expect(await pick()).toBe("origin");
  remotes("remote", "add", "fork", "./no-such-remote");
  expect(await pick()).toBe("fork");
  remotes("remote", "add", "origin", "./no-such-remote");
  expect(await pick()).toBe("origin");
  remotes("remote", "rename", "origin", "backup");
  expect(await pick()).toBe("origin");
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

  test("a tag sharing a remote-only branch's name does not detach HEAD", async () => {
    git("update-ref", "refs/remotes/origin/v2", "HEAD");
    git("tag", "v2");
    await switchBranch(run, "v2");
    expect(git("symbolic-ref", "HEAD")).toBe("refs/heads/v2");
  });

  test("a name starting with a dash is refused, so it cannot discard changes", async () => {
    writeFileSync(join(REPO, "kept.txt"), "committed");
    git("add", "kept.txt");
    git("commit", "-q", "-m", "kept");
    writeFileSync(join(REPO, "kept.txt"), "unsaved work");
    await expect(switchBranch(run, "-f")).rejects.toThrow("-f");
    expect(readFileSync(join(REPO, "kept.txt"), "utf8")).toBe("unsaved work");
    git("checkout", "--", "kept.txt");
  });

  test("a branch only on two remotes, neither origin, can still be switched to", async () => {
    for (const remote of ["alpha", "beta"]) {
      git("remote", "add", remote, "./no-such-remote");
      git("update-ref", `refs/remotes/${remote}/twice`, "HEAD");
    }
    await switchBranch(run, "twice");
    expect(git("rev-parse", "--abbrev-ref", "twice@{upstream}")).toBe("alpha/twice");
  });

  test("a remote named with a slash lists and tracks the branch's own name", async () => {
    git("remote", "add", "team/x", "./no-such-remote");
    git("update-ref", "refs/remotes/team/x/feature/deep", "HEAD");
    const branches = await listBranches(run);
    expect(branches).toContain("feature/deep");
    expect(branches).not.toContain("x/feature/deep");
    await switchBranch(run, "feature/deep");
    expect(git("rev-parse", "--abbrev-ref", "feature/deep@{upstream}")).toBe("team/x/feature/deep");
  });

  test("a local branch is checked out, and a name nobody holds is refused", async () => {
    await switchBranch(run, "main");
    expect(git("symbolic-ref", "HEAD")).toBe("refs/heads/main");
    await expect(switchBranch(run, "nowhere")).rejects.toThrow("nowhere");
  });
});
