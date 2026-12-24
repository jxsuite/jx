/** Real repositories on purpose: everything here is about what git does. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pullBranch, PullConflictError } from "../src/git-pull";

const BASE = mkdtempSync(join(tmpdir(), "jx-git-pull-"));
let attempt = 0;
let remote = "";
let local = "";

function git(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    // The developer's own git config must not decide what these tests see.
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    stderr: "pipe",
    stdout: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args[0]} failed: ${proc.stderr.toString()}${proc.stdout.toString()}`);
  }
  return proc.stdout.toString();
}

const run = async (args: string[]) => git(local, ...args);

function identify(dir: string) {
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
}

function commit(dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", `edit ${file}`);
}

const read = (file: string) => readFileSync(join(local, file), "utf8");
const status = () => git(local, "status", "--porcelain").trimEnd().split("\n").filter(Boolean);

beforeEach(() => {
  attempt += 1;
  remote = join(BASE, `remote-${attempt}`);
  local = join(BASE, `local-${attempt}`);
  mkdirSync(remote);
  git(remote, "init", "-q", "-b", "main");
  identify(remote);
  commit(remote, "a.txt", "a\n");
  commit(remote, "b.txt", "b\n");
  git(BASE, "clone", "-q", remote, local);
  identify(local);
});

afterAll(() => {
  rmSync(BASE, { force: true, recursive: true });
});

describe("pullBranch", () => {
  test("fast-forwards, leaving staged work staged", async () => {
    commit(remote, "a.txt", "remote\n");
    writeFileSync(join(local, "b.txt"), "draft\n");
    git(local, "add", "b.txt");
    await pullBranch(run);
    expect(read("a.txt")).toBe("remote\n");
    expect(status()).toEqual(["M  b.txt"]);
  });

  test("merges diverged branches when no preference is stated", async () => {
    commit(remote, "a.txt", "remote\n");
    commit(local, "b.txt", "local\n");
    await pullBranch(run);
    expect([read("a.txt"), read("b.txt")]).toEqual(["remote\n", "local\n"]);
    expect(git(local, "rev-list", "--merges", "--count", "HEAD").trim()).toBe("1");
  });

  test("merges over staged and new files, and stages them again", async () => {
    commit(remote, "a.txt", "remote\n");
    commit(local, "b.txt", "local\n");
    writeFileSync(join(local, "b.txt"), "draft\n");
    writeFileSync(join(local, "new.txt"), "new\n");
    git(local, "add", "-A");
    await pullBranch(run);
    expect(read("a.txt")).toBe("remote\n");
    expect(read("b.txt")).toBe("draft\n");
    expect(status()).toEqual(["M  b.txt", "A  new.txt"]);
  });

  test("backs out of a conflict and names the files", async () => {
    commit(remote, "a.txt", "remote\n");
    commit(local, "a.txt", "local\n");
    writeFileSync(join(local, "b.txt"), "draft\n");
    git(local, "add", "b.txt");
    await expect(pullBranch(run)).rejects.toEqual(new PullConflictError(["a.txt"]));
    expect(read("a.txt")).toBe("local\n");
    expect(status()).toEqual(["M  b.txt"]);
    expect(existsSync(join(local, ".git", "MERGE_HEAD"))).toBe(false);
  });

  test("respects a stated rebase preference, and aborts its conflicts too", async () => {
    git(local, "config", "branch.main.rebase", "true");
    commit(remote, "a.txt", "remote\n");
    commit(local, "a.txt", "local\n");
    await expect(pullBranch(run)).rejects.toBeInstanceOf(PullConflictError);
    expect(read("a.txt")).toBe("local\n");
    expect(git(local, "branch", "--show-current").trim()).toBe("main");
    git(local, "config", "pull.rebase", "false");
    await expect(pullBranch(run)).rejects.toBeInstanceOf(PullConflictError);
    expect(status()).toEqual([]);
  });

  test("uncommitted work the pull would overwrite is git's own refusal, untouched", async () => {
    commit(remote, "a.txt", "remote\n");
    writeFileSync(join(local, "a.txt"), "draft\n");
    await expect(pullBranch(run)).rejects.toThrow(/overwritten/);
    expect(read("a.txt")).toBe("draft\n");
  });

  test("never aborts a merge the author already has underway", async () => {
    commit(remote, "a.txt", "remote\n");
    commit(local, "a.txt", "local\n");
    expect(() => git(local, "pull", "--no-rebase")).toThrow();
    await expect(pullBranch(run)).rejects.toThrow(/git pull failed/);
    expect(existsSync(join(local, ".git", "MERGE_HEAD"))).toBe(true);
  });

  test("a detached checkout gets git's own refusal", async () => {
    git(local, "checkout", "-q", "--detach");
    await expect(pullBranch(run)).rejects.toThrow(/git pull failed/);
  });

  test("with a merge underway, only the plain pull is asked of git", async () => {
    const asked: string[] = [];
    await pullBranch(async (args) => {
      asked.push(args.join(" "));
      return "";
    });
    expect(asked.at(-1)).toBe("pull");
  });
});
