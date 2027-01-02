// oxlint-disable typescript/await-thenable -- bun test .resolves/.rejects matchers are typed `void` but return real Promises at runtime; the await is required.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  gitBranches,
  gitCheckout,
  gitCommit,
  gitCreateBranch,
  gitDiff,
  gitDiscard,
  gitFetch,
  gitLog,
  gitPull,
  gitPush,
  gitShow,
  gitStage,
  gitStatus,
  gitUnstage,
  setProjectRoot,
} from "./_session";

const FIXTURES = join(import.meta.dir, "_fixtures_git");

let defaultBranch: string;

function run(args: string[]) {
  const proc = Bun.spawnSync(args, {
    cwd: FIXTURES,
    stderr: "pipe",
    stdout: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`${args.join(" ")} failed: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

beforeAll(() => {
  mkdirSync(FIXTURES, { recursive: true });
  run(["git", "init"]);
  run(["git", "config", "user.email", "test@test.com"]);
  run(["git", "config", "user.name", "Test"]);
  writeFileSync(join(FIXTURES, "initial.txt"), "hello");
  run(["git", "add", "."]);
  run(["git", "commit", "-m", "initial commit"]);
  defaultBranch = run(["git", "branch", "--show-current"]);
  setProjectRoot(FIXTURES);
});

afterAll(() => {
  setProjectRoot(null);
  rmSync(FIXTURES, { force: true, recursive: true });
});

// ─── gitStatus ──────────────────────────────────────────────────────────────

describe("gitStatus", () => {
  test("reports clean state", async () => {
    const result = await gitStatus();
    expect(result.branch).toBe(defaultBranch);
    expect(result.files).toHaveLength(0);
    expect(result.ahead).toBe(0);
    expect(result.behind).toBe(0);
  });

  test("reports modified files", async () => {
    writeFileSync(join(FIXTURES, "initial.txt"), "modified");
    const result = await gitStatus();
    expect(result.files.length).toBeGreaterThan(0);
    // The status and path are parsed from porcelain output
    const [file] = result.files;
    expect(file.status).toBeTruthy();
    expect(file.path.length).toBeGreaterThan(0);
    run(["git", "checkout", "--", "initial.txt"]);
  });

  test("reports untracked files", async () => {
    writeFileSync(join(FIXTURES, "untracked.txt"), "new");
    const result = await gitStatus();
    const untracked = result.files.find((f) => f.path === "untracked.txt");
    expect(untracked).toBeDefined();
    // `U`, the letter the git panel opens — not the raw `??` column pair, which it could not.
    expect(untracked!.status).toBe("U");
    expect(untracked!.staged).toBe(false);
    rmSync(join(FIXTURES, "untracked.txt"));
  });

  test("an untracked folder is listed file by file, not as the folder", async () => {
    mkdirSync(join(FIXTURES, "fresh", "deep"), { recursive: true });
    writeFileSync(join(FIXTURES, "fresh", "a.txt"), "a");
    writeFileSync(join(FIXTURES, "fresh", "deep", "b.txt"), "b");
    const result = await gitStatus();
    const paths = result.files.map((f) => f.path).toSorted();
    expect(paths).toEqual(["fresh/a.txt", "fresh/deep/b.txt"]);
    rmSync(join(FIXTURES, "fresh"), { force: true, recursive: true });
  });
});

// ─── gitBranches ────────────────────────────────────────────────────────────

describe("gitBranches", () => {
  test("lists branches including current", async () => {
    const result = await gitBranches();
    expect(result.current).toBe(defaultBranch);
    expect(result.branches).toContain(defaultBranch);
  });

  test("lists a branch that is only on the remote by its own name, and Switch tracks it", async () => {
    run(["git", "remote", "add", "origin", join(FIXTURES, "no-such-remote")]);
    run(["git", "update-ref", "refs/remotes/origin/elsewhere", "HEAD"]);
    run(["git", "update-ref", `refs/remotes/origin/${defaultBranch}`, "HEAD"]);
    run(["git", "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/elsewhere"]);
    const { branches } = await gitBranches();
    expect(branches.toSorted()).toEqual([defaultBranch, "elsewhere"].toSorted());

    await gitCheckout({ branch: "elsewhere" });
    expect(run(["git", "symbolic-ref", "--short", "HEAD"])).toBe("elsewhere");
    expect(run(["git", "rev-parse", "--abbrev-ref", "elsewhere@{upstream}"])).toBe(
      "origin/elsewhere",
    );
    run(["git", "checkout", defaultBranch]);
    run(["git", "branch", "-D", "elsewhere"]);
    run(["git", "remote", "remove", "origin"]);
  });
});

describe("gitBranches beside a tag of the same name", () => {
  test("names an unmerged branch as the list does", async () => {
    run(["git", "checkout", "-b", "tagged-side"]);
    run(["git", "commit", "--allow-empty", "-m", "side"]);
    run(["git", "checkout", defaultBranch]);
    run(["git", "tag", "tagged-side"]);
    const result = await gitBranches();
    run(["git", "tag", "-d", "tagged-side"]);
    run(["git", "branch", "-D", "tagged-side"]);
    expect(result.unmerged).toEqual(["tagged-side"]);
  });
});

// ─── gitLog ─────────────────────────────────────────────────────────────────

describe("gitLog", () => {
  test("returns commit entries", async () => {
    const entries = await gitLog({});
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries[0].message).toBe("initial commit");
    expect(entries[0].author).toBe("Test");
    expect(entries[0].hash).toHaveLength(40);
    expect(entries[0].date).toMatch(/^\d{4}-\d{2}-\d{2}/);
  });

  test("respects limit parameter", async () => {
    writeFileSync(join(FIXTURES, "second.txt"), "s");
    run(["git", "add", "."]);
    run(["git", "commit", "-m", "second commit"]);

    const all = await gitLog({});
    expect(all.length).toBe(2);

    const limited = await gitLog({ limit: 1 });
    expect(limited.length).toBe(1);
    expect(limited[0].message).toBe("second commit");
  });

  test("a repository with no commits yet has an empty history", async () => {
    const fresh = join(FIXTURES, "..", "_fixtures_git_unborn");
    rmSync(fresh, { force: true, recursive: true });
    mkdirSync(fresh, { recursive: true });
    Bun.spawnSync(["git", "init"], { cwd: fresh });
    setProjectRoot(fresh);
    try {
      expect(await gitLog({})).toEqual([]);
    } finally {
      setProjectRoot(FIXTURES);
      rmSync(fresh, { force: true, recursive: true });
    }
  });
});

// ─── gitStage / gitUnstage ──────────────────────────────────────────────────

describe("gitStage / gitUnstage", () => {
  test("stages a file", async () => {
    writeFileSync(join(FIXTURES, "staged.txt"), "to stage");
    await gitStage({ files: ["staged.txt"] });
    const status = await gitStatus();
    const file = status.files.find((f) => f.path === "staged.txt");
    expect(file).toBeDefined();
    expect(file!.status).toBe("A");
    expect(file!.staged).toBe(true);
  });

  test("unstages a file", async () => {
    await gitUnstage({ files: ["staged.txt"] });
    const status = await gitStatus();
    const file = status.files.find((f) => f.path === "staged.txt");
    expect(file).toBeDefined();
    expect(file!.status).toBe("U");
    expect(file!.staged).toBe(false);
    rmSync(join(FIXTURES, "staged.txt"));
  });
});

// ─── gitCommit ──────────────────────────────────────────────────────────────

describe("gitCommit", () => {
  test("commits staged changes", async () => {
    writeFileSync(join(FIXTURES, "committed.txt"), "data");
    await gitStage({ files: ["committed.txt"] });
    await gitCommit({ message: "test commit" });

    const log = await gitLog({ limit: 1 });
    expect(log[0].message).toBe("test commit");

    const status = await gitStatus();
    expect(status.files.find((f) => f.path === "committed.txt")).toBeUndefined();
  });
});

// ─── gitDiff ────────────────────────────────────────────────────────────────

describe("gitDiff", () => {
  test("shows diff for modified file", async () => {
    writeFileSync(join(FIXTURES, "committed.txt"), "changed data");
    const diff = await gitDiff({ path: "committed.txt" });
    expect(diff).toContain("-data");
    expect(diff).toContain("+changed data");
  });

  test("shows full diff without path", async () => {
    const diff = await gitDiff({});
    expect(diff).toContain("committed.txt");
  });
});

// ─── gitDiscard ─────────────────────────────────────────────────────────────

describe("gitDiscard", () => {
  test("discards changes to a file", async () => {
    writeFileSync(join(FIXTURES, "committed.txt"), "discarded");
    await gitDiscard({ files: ["committed.txt"] });
    const content = await Bun.file(join(FIXTURES, "committed.txt")).text();
    expect(content).toBe("data");
  });

  test("reads a bracketed file name as a name, not a pattern", async () => {
    writeFileSync(join(FIXTURES, "[slug].txt"), "route");
    writeFileSync(join(FIXTURES, "s.txt"), "sibling");
    run(["git", "add", "-A"]);
    run(["git", "commit", "-m", "routes"]);
    writeFileSync(join(FIXTURES, "[slug].txt"), "route edited");
    writeFileSync(join(FIXTURES, "s.txt"), "sibling edited");
    await gitDiscard({ files: ["[slug].txt"] });
    expect(await Bun.file(join(FIXTURES, "[slug].txt")).text()).toBe("route");
    expect(await Bun.file(join(FIXTURES, "s.txt")).text()).toBe("sibling edited");
  });

  test("does nothing for an empty list, and keeps the branch checked out", async () => {
    await gitDiscard({ files: [] });
    const status = await gitStatus();
    expect(status.branch).toBe(defaultBranch);
  });

  test("refuses where a new file has taken a deleted folder's place", async () => {
    mkdirSync(join(FIXTURES, "swap"), { recursive: true });
    writeFileSync(join(FIXTURES, "swap/old.txt"), "old");
    run(["git", "add", "-A"]);
    run(["git", "commit", "-m", "swap"]);
    rmSync(join(FIXTURES, "swap"), { recursive: true });
    writeFileSync(join(FIXTURES, "swap"), "new work");
    run(["git", "add", "-A"]);
    await expect(gitDiscard({ files: ["swap/old.txt"] })).rejects.toThrow("taken its place");
    expect(await Bun.file(join(FIXTURES, "swap")).text()).toBe("new work");
  });

  test("refuses an absolute path, and a swap that is only staged", async () => {
    mkdirSync(join(FIXTURES, "swap2"), { recursive: true });
    writeFileSync(join(FIXTURES, "swap2/old.txt"), "old");
    run(["git", "add", "-A"]);
    run(["git", "commit", "-m", "swap2"]);
    rmSync(join(FIXTURES, "swap2"), { recursive: true });
    writeFileSync(join(FIXTURES, "swap2"), "new work");
    run(["git", "add", "-A"]);
    await expect(gitDiscard({ files: [join(FIXTURES, "swap2/old.txt")] })).rejects.toThrow();
    rmSync(join(FIXTURES, "swap2"));
    await expect(gitDiscard({ files: ["swap2/old.txt"] })).rejects.toThrow("taken its place");
    expect(run(["git", "show", ":swap2"])).toBe("new work");
  });

  test("restores a renamed file under its old name, which status carries", async () => {
    writeFileSync(join(FIXTURES, "before.txt"), "one\ntwo\nthree\n");
    run(["git", "add", "-A"]);
    run(["git", "commit", "-m", "before"]);
    run(["git", "mv", "before.txt", "after.txt"]);
    const status = await gitStatus();
    expect(status.files.find((f) => f.path === "after.txt")?.from).toBe("before.txt");
    await gitDiscard({ files: ["after.txt"] });
    expect(await Bun.file(join(FIXTURES, "before.txt")).text()).toBe("one\ntwo\nthree\n");
    expect(await Bun.file(join(FIXTURES, "after.txt")).exists()).toBe(false);
  });

  test("keeps a renamed file whose lines were reordered", async () => {
    writeFileSync(join(FIXTURES, "order.txt"), "alpha\nbravo\ncharlie\n");
    run(["git", "add", "-A"]);
    run(["git", "commit", "-m", "order"]);
    run(["git", "mv", "order.txt", "reorder.txt"]);
    writeFileSync(join(FIXTURES, "reorder.txt"), "charlie\nbravo\nalpha\n");
    run(["git", "add", "-A"]);
    await gitDiscard({ files: ["reorder.txt"] });
    expect(await Bun.file(join(FIXTURES, "order.txt")).text()).toBe("alpha\nbravo\ncharlie\n");
    expect(await Bun.file(join(FIXTURES, "reorder.txt")).text()).toBe("charlie\nbravo\nalpha\n");
  });

  test("keeps a renamed file that was only made executable", async () => {
    writeFileSync(join(FIXTURES, "tool.txt"), "run me\n");
    run(["git", "add", "-A"]);
    run(["git", "commit", "-m", "tool"]);
    run(["git", "mv", "tool.txt", "script.txt"]);
    chmodSync(join(FIXTURES, "script.txt"), 0o755);
    await gitDiscard({ files: ["script.txt"] });
    const { mode } = statSync(join(FIXTURES, "script.txt"));
    expect((mode % 0o1000).toString(8)).toBe("755");
    expect(await Bun.file(join(FIXTURES, "tool.txt")).text()).toBe("run me\n");
  });

  test("keeps the new file of an edited rename", async () => {
    writeFileSync(join(FIXTURES, "draft.txt"), "one\ntwo\nthree\nfour\n");
    run(["git", "add", "-A"]);
    run(["git", "commit", "-m", "draft"]);
    run(["git", "mv", "draft.txt", "final.txt"]);
    writeFileSync(join(FIXTURES, "final.txt"), "one\ntwo\nthree\nfour\nfive\n");
    await gitDiscard({ files: ["final.txt"] });
    expect(await Bun.file(join(FIXTURES, "draft.txt")).text()).toBe("one\ntwo\nthree\nfour\n");
    expect(await Bun.file(join(FIXTURES, "final.txt")).text()).toContain("five");
  });

  test("throws a staged change away, back to the last commit", async () => {
    writeFileSync(join(FIXTURES, "committed.txt"), "staged edit");
    await gitStage({ files: ["committed.txt"] });
    await gitDiscard({ files: ["committed.txt"] });
    const content = await Bun.file(join(FIXTURES, "committed.txt")).text();
    expect(content).toBe("data");
  });
});

// ─── gitCreateBranch / gitCheckout ──────────────────────────────────────────

describe("gitCreateBranch / gitCheckout", () => {
  test("creates and switches to a new branch", async () => {
    await gitCreateBranch({ name: "feature-test" });
    const status = await gitStatus();
    expect(status.branch).toBe("feature-test");

    const branches = await gitBranches();
    expect(branches.branches).toContain("feature-test");
  });

  test("checks out an existing branch", async () => {
    await gitCheckout({ branch: defaultBranch });
    const status = await gitStatus();
    expect(status.branch).toBe(defaultBranch);
  });
});

// ─── gitShow ───────────────────────────────────────────────────────────────

describe("gitShow", () => {
  test("shows file content at HEAD", async () => {
    const content = await gitShow({ path: "initial.txt" });
    expect(content.trim()).toBe("hello");
  });

  test("shows file at a specific ref", async () => {
    const log = await gitLog({ limit: 1 });
    const content = await gitShow({ path: "initial.txt", ref: log[0].hash });
    expect(content.trim()).toBe("hello");
  });

  test("throws for non-existent path", async () => {
    await expect(gitShow({ path: "nonexistent.txt" })).rejects.toThrow();
  });
});

// ─── gitPush / gitPull / gitFetch ──────────────────────────────────────────

describe("gitPush / gitPull / gitFetch", () => {
  test("gitPush throws when no remote configured", async () => {
    await expect(gitPush()).rejects.toThrow();
  });

  test("gitPull throws when no remote configured", async () => {
    await expect(gitPull()).rejects.toThrow();
  });

  test("gitFetch succeeds even without remote", async () => {
    await gitFetch();
  });
});

// ─── Error cases ────────────────────────────────────────────────────────────

describe("error handling", () => {
  test("throws when no project root set", async () => {
    setProjectRoot(null);
    await expect(gitStatus()).rejects.toThrow("No project open");
    setProjectRoot(FIXTURES);
  });

  /**
   * `gitStatus` checks `session.projectRoot` itself before ever calling the internal `git()`
   * helper, so the guard above never reaches `git()`'s own check. `gitBranches` has no such
   * pre-check, so it is what actually exercises `git()`'s "No project open" throw.
   */
  test("git() itself throws when no project root set, via a function with no pre-check", async () => {
    setProjectRoot(null);
    await expect(gitBranches()).rejects.toThrow("No project open");
    setProjectRoot(FIXTURES);
  });

  test("throws on invalid git operations", async () => {
    await expect(gitCheckout({ branch: "nonexistent-branch-xyz" })).rejects.toThrow();
  });
});

describe("gitPush from a branch with no upstream", () => {
  const work = join(import.meta.dir, "_fixtures_git_push");
  const remote = join(import.meta.dir, "_fixtures_git_push_remote");
  const sh = (args: string[], cwd = work) => Bun.spawnSync(["git", ...args], { cwd });

  afterAll(() => {
    rmSync(work, { force: true, recursive: true });
    rmSync(remote, { force: true, recursive: true });
  });

  test("a plain push sends the branch and tracks it", async () => {
    mkdirSync(work, { recursive: true });
    mkdirSync(remote, { recursive: true });
    sh(["init", "--bare"], remote);
    sh(["init", "-b", "studio/new"]);
    sh(["config", "user.email", "t@t"]);
    sh(["config", "user.name", "t"]);
    sh(["commit", "--allow-empty", "-m", "one"]);
    sh(["remote", "add", "origin", remote]);
    setProjectRoot(work);
    await gitPush();
    setProjectRoot(FIXTURES);
    const upstream = sh(["rev-parse", "--abbrev-ref", "studio/new@{upstream}"]);
    expect(upstream.stdout.toString().trim()).toBe("origin/studio/new");
  });

  test("goes to the remote the branch already names, not origin", async () => {
    sh(["remote", "add", "fork", remote]);
    sh(["checkout", "-b", "studio/forked"]);
    sh(["config", "branch.studio/forked.remote", "fork"]);
    setProjectRoot(work);
    await gitPush();
    setProjectRoot(FIXTURES);
    const upstream = sh(["rev-parse", "--abbrev-ref", "studio/forked@{upstream}"]);
    expect(upstream.stdout.toString().trim()).toBe("fork/studio/forked");
  });

  test("goes to `remote.pushDefault` when the branch names no remote", async () => {
    // With one remote, git refuses the plain push although a push remote is set.
    sh(["remote", "remove", "origin"]);
    sh(["config", "remote.pushDefault", "fork"]);
    sh(["checkout", "-b", "studio/default"]);
    setProjectRoot(work);
    await gitPush();
    setProjectRoot(FIXTURES);
    const upstream = sh(["rev-parse", "--abbrev-ref", "studio/default@{upstream}"]);
    expect(upstream.stdout.toString().trim()).toBe("fork/studio/default");
  });

  test("goes through where git speaks another language", async () => {
    sh(["checkout", "-b", "studio/german"]);
    const bin = join(work, ".git", "german-bin");
    mkdirSync(bin);
    // Stands for a git with a German catalogue: like gettext, it translates unless messages are "C".
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh
real='${Bun.which("git")}'
[ "$1" = push ] && [ "\${LC_ALL:-\${LC_MESSAGES:-$LANG}}" != C ] || exec "$real" "$@"
said=$("$real" "$@" 2>&1); code=$?
printf '%s\\n' "$said" | sed 's/has no upstream branch/hat keinen Upstream-Branch/' >&2
exit $code
`,
      { mode: 0o755 },
    );
    const { LC_ALL, PATH } = process.env;
    Object.assign(process.env, { LC_ALL: "de_DE.UTF-8", PATH: `${bin}:${PATH}` });
    try {
      setProjectRoot(work);
      await gitPush();
    } finally {
      setProjectRoot(FIXTURES);
      Object.assign(process.env, { LC_ALL: LC_ALL ?? "", PATH });
    }
    const upstream = sh(["rev-parse", "--abbrev-ref", "studio/german@{upstream}"]);
    expect(upstream.stdout.toString().trim()).toBe("fork/studio/german");
  });

  test("goes to the only remote, whatever its name, when no setting names one", async () => {
    sh(["config", "--unset", "remote.pushDefault"]);
    expect(sh(["remote"]).stdout.toString().trim()).toBe("fork");
    sh(["checkout", "-b", "studio/sole"]);
    setProjectRoot(work);
    await gitPush();
    setProjectRoot(FIXTURES);
    const upstream = sh(["rev-parse", "--abbrev-ref", "studio/sole@{upstream}"]);
    expect(upstream.stdout.toString().trim()).toBe("fork/studio/sole");
  });

  test("a push asked to set the upstream goes to the only remote too", async () => {
    sh(["checkout", "-b", "studio/published"]);
    setProjectRoot(work);
    await gitPush({ setUpstream: true });
    setProjectRoot(FIXTURES);
    const upstream = sh(["rev-parse", "--abbrev-ref", "studio/published@{upstream}"]);
    expect(upstream.stdout.toString().trim()).toBe("fork/studio/published");
  });
});

describe("gitUnstage before the first commit", () => {
  const unborn = join(import.meta.dir, "_fixtures_git_unborn");

  afterAll(() => {
    rmSync(unborn, { force: true, recursive: true });
  });

  test("a file can be left out again", async () => {
    mkdirSync(unborn, { recursive: true });
    Bun.spawnSync(["git", "init"], { cwd: unborn });
    writeFileSync(join(unborn, "page.json"), "{}");
    setProjectRoot(unborn);
    await gitStage({ files: ["page.json"] });
    await gitUnstage({ files: [] });
    const staged = await gitStatus();
    expect(staged.files[0]?.staged).toBe(true);
    await gitUnstage({ files: ["page.json"] });
    const { files } = await gitStatus();
    setProjectRoot(FIXTURES);
    expect(files).toEqual([{ path: "page.json", staged: false, status: "U" }]);
  });

  test("a bracketed file name is left out as a name, not a pattern", async () => {
    writeFileSync(join(unborn, "[g].json"), "{}");
    writeFileSync(join(unborn, "g.json"), "{}");
    setProjectRoot(unborn);
    await gitStage({ files: ["[g].json", "g.json"] });
    await gitUnstage({ files: ["[g].json"] });
    const { files } = await gitStatus();
    setProjectRoot(FIXTURES);
    expect(files.find((file) => file.path === "g.json")?.staged).toBe(true);
    expect(files.find((file) => file.path === "[g].json")?.staged).toBe(false);
  });
});
