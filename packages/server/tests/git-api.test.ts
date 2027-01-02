import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { handleStudioApi, parseGitStatus, projectHasRepository } from "../src/studio-api";
import { join, resolve } from "node:path";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import type { GitStatusResult } from "@jxsuite/protocol";
import type { JsonObject } from "@jxsuite/schema/types";

// ── parseGitStatus unit tests ───────────────────────────────────────────────

describe("parseGitStatus", () => {
  test("parses branch name", () => {
    const out = "# branch.head main\n# branch.oid abc123\n";
    const result = parseGitStatus(out);
    expect(result.branch).toBe("main");
    expect(result.files).toEqual([]);
  });

  test("parses ahead/behind counts", () => {
    const out = ["# branch.oid abc123", "# branch.head feature", "# branch.ab +3 -1"].join("\n");
    const result = parseGitStatus(out);
    expect(result.branch).toBe("feature");
    expect(result.ahead).toBe(3);
    expect(result.behind).toBe(1);
  });

  test("defaults ahead/behind to 0", () => {
    const out = "# branch.head main\n";
    const result = parseGitStatus(out);
    expect(result.ahead).toBe(0);
    expect(result.behind).toBe(0);
  });

  test("parses staged modified file (type 1)", () => {
    const out = "1 M. N... 100644 100644 100644 abc123 def456 src/app.js\n";
    const result = parseGitStatus(out);
    expect(result.files).toEqual([{ path: "src/app.js", staged: true, status: "M" }]);
  });

  test("parses unstaged modified file (type 1)", () => {
    const out = "1 .M N... 100644 100644 100644 abc123 def456 src/app.js\n";
    const result = parseGitStatus(out);
    expect(result.files).toEqual([{ path: "src/app.js", staged: false, status: "M" }]);
  });

  test("parses file modified in both index and worktree", () => {
    const out = "1 MM N... 100644 100644 100644 abc123 def456 src/app.js\n";
    const result = parseGitStatus(out);
    expect(result.files).toHaveLength(2);
    expect(result.files[0]).toEqual({
      path: "src/app.js",
      staged: true,
      status: "M",
    });
    expect(result.files[1]).toEqual({
      path: "src/app.js",
      staged: false,
      status: "M",
    });
  });

  test("parses staged added file", () => {
    const out = "1 A. N... 000000 100644 100644 0000000 abc123 newfile.js\n";
    const result = parseGitStatus(out);
    expect(result.files).toEqual([{ path: "newfile.js", staged: true, status: "A" }]);
  });

  test("parses staged deleted file", () => {
    const out = "1 D. N... 100644 000000 000000 abc123 0000000 old.js\n";
    const result = parseGitStatus(out);
    expect(result.files).toEqual([{ path: "old.js", staged: true, status: "D" }]);
  });

  test("parses untracked file", () => {
    const out = "? todo.txt\n";
    const result = parseGitStatus(out);
    expect(result.files).toEqual([{ path: "todo.txt", staged: false, status: "U" }]);
  });

  test("parses rename entry (type 2)", () => {
    const out = "2 R. N... 100644 100644 100644 abc123 def456 R100\told.js\tnew.js\n";
    const result = parseGitStatus(out);
    expect(result.files).toEqual([{ path: "new.js", staged: true, status: "R" }]);
  });

  test("reads NUL-terminated records: verbatim non-ASCII paths, rename origin carried", () => {
    const out = [
      "# branch.head main",
      "1 .M N... 100644 100644 100644 abc123 def456 content/products/72” Grapple.md",
      "2 R. N... 100644 100644 100644 abc123 def456 R100 pages/new name.md",
      "pages/old.md",
      "? content/products/Extra Augers 12”,16”.md",
      "",
    ].join("\0");
    const result = parseGitStatus(out);
    expect(result.branch).toBe("main");
    expect(result.files).toEqual([
      { path: "content/products/72” Grapple.md", staged: false, status: "M" },
      { from: "pages/old.md", path: "pages/new name.md", staged: true, status: "R" },
      { path: "content/products/Extra Augers 12”,16”.md", staged: false, status: "U" },
    ]);
  });

  test("parses file paths with spaces", () => {
    const out = "1 M. N... 100644 100644 100644 abc123 def456 path with spaces/file name.js\n";
    const result = parseGitStatus(out);
    expect(result.files[0]!.path).toBe("path with spaces/file name.js");
  });

  test("handles empty output", () => {
    const result = parseGitStatus("");
    expect(result).toEqual({ ahead: 0, behind: 0, branch: "", files: [] });
  });

  test("parses full realistic output", () => {
    const out = [
      "# branch.oid 38d753e",
      "# branch.head main",
      "# branch.upstream origin/main",
      "# branch.ab +2 -0",
      "1 M. N... 100644 100644 100644 abc123 def456 src/index.js",
      "1 .M N... 100644 100644 100644 abc123 def456 src/utils.js",
      "1 A. N... 000000 100644 100644 0000000 abc123 src/new.js",
      "? untracked.txt",
      "",
    ].join("\n");
    const result = parseGitStatus(out);
    expect(result.branch).toBe("main");
    expect(result.ahead).toBe(2);
    expect(result.behind).toBe(0);
    expect(result.files).toHaveLength(4);
    expect(result.files[0]).toEqual({
      path: "src/index.js",
      staged: true,
      status: "M",
    });
    expect(result.files[1]).toEqual({
      path: "src/utils.js",
      staged: false,
      status: "M",
    });
    expect(result.files[2]).toEqual({
      path: "src/new.js",
      staged: true,
      status: "A",
    });
    expect(result.files[3]).toEqual({
      path: "untracked.txt",
      staged: false,
      status: "U",
    });
  });
});

// ── Git endpoint integration tests ──────────────────────────────────────────

/**
 * @param {string} path
 * @param {string} [method]
 * @param {JsonObject} [body]
 * @returns {Promise<Response>}
 */
async function studioGitReq(path: string, method = "GET", body?: JsonObject) {
  const urlStr = `http://localhost${path}`;
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  const res = await handleStudioApi(new Request(urlStr, init), new URL(urlStr), GIT_FIXTURE);
  if (!res) {
    throw new Error(`No response from handleStudioApi for ${method} ${path}`);
  }
  return res;
}

const GIT_FIXTURE = resolve(import.meta.dir, "_git_fixture");

/**
 * @param {string} cmd
 * @returns {string}
 */
function git(cmd: string) {
  return execSync(`git ${cmd}`, {
    cwd: GIT_FIXTURE,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: "test@test.com",
      GIT_AUTHOR_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@test.com",
      GIT_COMMITTER_NAME: "Test",
    },
  });
}

describe("git endpoints", () => {
  beforeAll(() => {
    rmSync(GIT_FIXTURE, { force: true, recursive: true });
    mkdirSync(GIT_FIXTURE, { recursive: true });
    git("init -b main");
    git("config user.email test@test.com");
    git("config user.name Test");
    writeFileSync(join(GIT_FIXTURE, "hello.txt"), "hello");
    git("add hello.txt");
    git("commit -m initial");
  });

  afterAll(() => {
    rmSync(GIT_FIXTURE, { force: true, recursive: true });
  });

  test("GET status returns branch and empty files on clean repo", async () => {
    const res = await studioGitReq("/__studio/git/status");
    const data = /** @type {{ branch: string; files: unknown[] }} */ await res.json();
    expect(data.branch).toBeTruthy();
    expect(data.files).toEqual([]);
  });

  test("GET status shows untracked file", async () => {
    writeFileSync(join(GIT_FIXTURE, "new.txt"), "new");
    const res = await studioGitReq("/__studio/git/status");
    const data: GitStatusResult = await res.json();
    const untracked = data.files.find((f) => f.path === "new.txt");
    expect(untracked).toBeTruthy();
    expect(untracked?.status).toBe("U");
    expect(untracked?.staged).toBe(false);
  });

  test("GET status names a non-ASCII path as it is on disk", async () => {
    const name = "72” Grapple.md";
    writeFileSync(join(GIT_FIXTURE, name), "# Grapple");
    const res = await studioGitReq("/__studio/git/status");
    const data: GitStatusResult = await res.json();
    expect(data.files.map((f) => f.path)).toContain(name);
    rmSync(join(GIT_FIXTURE, name));
  });

  test("POST stage adds file to index", async () => {
    const stageRes = await studioGitReq("/__studio/git/stage", "POST", {
      files: ["new.txt"],
    });
    const stageData = /** @type {{ ok: boolean }} */ await stageRes.json();
    expect(stageData.ok).toBe(true);

    const statusRes = await studioGitReq("/__studio/git/status");
    const data: GitStatusResult = await statusRes.json();
    const staged = data.files.find((f) => f.path === "new.txt" && f.staged);
    expect(staged).toBeTruthy();
    expect(staged?.status).toBe("A");
  });

  test("POST unstage removes file from index", async () => {
    await studioGitReq("/__studio/git/unstage", "POST", { files: ["new.txt"] });
    const res = await studioGitReq("/__studio/git/status");
    const data: GitStatusResult = await res.json();
    const file = data.files.find((f) => f.path === "new.txt");
    expect(file?.staged).toBe(false);
  });

  test("POST commit creates a commit", async () => {
    git("add new.txt");
    const res = await studioGitReq("/__studio/git/commit", "POST", {
      message: "add new file",
    });
    const data = /** @type {{ ok: boolean; hash: string }} */ await res.json();
    expect(data.ok).toBe(true);
    expect(data.hash).toBeTruthy();

    const statusRes = await studioGitReq("/__studio/git/status");
    const statusData = /** @type {{ files: unknown[] }} */ await statusRes.json();
    expect(statusData.files).toEqual([]);
  });

  test("POST commit rejects empty message", async () => {
    const res = await studioGitReq("/__studio/git/commit", "POST", {
      message: "",
    });
    expect(res.status).toBe(400);
  });

  test("POST stage rejects path traversal", async () => {
    const res = await studioGitReq("/__studio/git/stage", "POST", {
      files: ["../etc/passwd"],
    });
    expect(res.status).toBe(400);
  });

  test("POST stage rejects empty files", async () => {
    const res = await studioGitReq("/__studio/git/stage", "POST", {
      files: [],
    });
    expect(res.status).toBe(400);
  });

  test("GET branches returns current branch", async () => {
    const res = await studioGitReq("/__studio/git/branches");
    const data = /** @type {{ current: string; branches: string[] }} */ await res.json();
    expect(data.current).toBeTruthy();
    expect(data.branches).toContain(data.current);
  });

  test("POST create-branch creates and switches", async () => {
    const res = await studioGitReq("/__studio/git/create-branch", "POST", {
      name: "test-branch",
    });
    const data = /** @type {{ ok: boolean }} */ await res.json();
    expect(data.ok).toBe(true);

    const branchRes = await studioGitReq("/__studio/git/branches");
    const branchData =
      /** @type {{ current: string; branches: string[] }} */ await branchRes.json();
    expect(branchData.current).toBe("test-branch");
    expect(branchData.branches).toContain("test-branch");
  });

  test("POST checkout switches branch", async () => {
    const res = await studioGitReq("/__studio/git/checkout", "POST", {
      branch: "main",
    });
    const data = /** @type {{ ok: boolean }} */ await res.json();
    expect(data.ok).toBe(true);

    const branchRes = await studioGitReq("/__studio/git/branches");
    const branchData = /** @type {{ current: string }} */ await branchRes.json();
    expect(branchData.current).toBe("main");
  });

  test("a branch that is only on the remote is listed, and checkout tracks it", async () => {
    git("remote add elsewhere-remote ./no-such-remote");
    git("update-ref refs/remotes/elsewhere-remote/only-remote HEAD");
    const listed = await studioGitReq("/__studio/git/branches");
    const data = /** @type {{ branches: string[] }} */ await listed.json();
    expect(data.branches).toContain("only-remote");

    await studioGitReq("/__studio/git/checkout", "POST", { branch: "only-remote" });
    const after = await studioGitReq("/__studio/git/branches");
    const afterData = /** @type {{ current: string }} */ await after.json();
    expect(afterData.current).toBe("only-remote");

    git("checkout main");
    git("branch -D only-remote");
    git("remote remove elsewhere-remote");
  });

  test("fetch stops offering a branch the remote has deleted", async () => {
    git("init -q --bare .git/pruned.git");
    git("remote add pruned .git/pruned.git");
    git("push -q pruned HEAD:refs/heads/short-lived");
    git("--git-dir=.git/pruned.git branch -D short-lived");

    await studioGitReq("/__studio/git/fetch", "POST");
    const res = await studioGitReq("/__studio/git/branches");
    const data = /** @type {{ branches: string[] }} */ await res.json();
    git("remote remove pruned");
    expect(data.branches).not.toContain("short-lived");
  });

  test("a tag with a branch's name does not rename it in current or unmerged", async () => {
    git("checkout -b tagged-side");
    git("commit --allow-empty -m side");
    git("checkout main");
    git("tag main");
    git("tag tagged-side");
    const res = await studioGitReq("/__studio/git/branches");
    const data = /** @type {{ current: string; unmerged: string[] }} */ await res.json();
    git("tag -d main tagged-side");
    git("branch -D tagged-side");
    expect(data.current).toBe("main");
    expect(data.unmerged).toContain("tagged-side");
  });

  test("GET branches lists a branch holding commits the current one lacks as unmerged", async () => {
    git("checkout -b unmerged-x");
    git("commit --allow-empty -m side");
    git("checkout main");
    const res = await studioGitReq("/__studio/git/branches");
    const data = /** @type {{ unmerged?: string[] }} */ await res.json();
    expect(data.unmerged).toContain("unmerged-x");
    expect(data.unmerged).not.toContain("test-branch");
  });

  test("GET log answers an unborn HEAD with an empty history, not a 500", async () => {
    const fresh = resolve(import.meta.dir, "_git_fixture_unborn");
    rmSync(fresh, { force: true, recursive: true });
    mkdirSync(fresh, { recursive: true });
    execSync("git init -b main", { cwd: fresh });
    try {
      const urlStr = "http://localhost/__studio/git/log?limit=5";
      const res = await handleStudioApi(new Request(urlStr), new URL(urlStr), fresh);
      expect(res?.status).toBe(200);
      expect(await res?.json()).toEqual([]);
    } finally {
      rmSync(fresh, { force: true, recursive: true });
    }
  });

  test("GET log returns commit history", async () => {
    const res = await studioGitReq("/__studio/git/log?limit=5");
    const data =
      /** @type {{ hash: string; message: string; author: string; date: string }[]} */ await res.json();
    expect(data.length).toBeGreaterThanOrEqual(2);
    expect(data[0].hash).toBeTruthy();
    expect(data[0].message).toBeTruthy();
    expect(data[0].author).toBe("Test");
  });

  test("GET diff returns diff for modified file", async () => {
    writeFileSync(join(GIT_FIXTURE, "hello.txt"), "hello world");
    const res = await studioGitReq("/__studio/git/diff?path=hello.txt");
    const data = /** @type {{ diff: string }} */ await res.json();
    expect(data.diff).toContain("hello world");
  });

  test("POST discard restores file", async () => {
    await studioGitReq("/__studio/git/discard", "POST", {
      files: ["hello.txt"],
    });
    const res = await studioGitReq("/__studio/git/status");
    const data: GitStatusResult = await res.json();
    const modified = data.files.find((f) => f.path === "hello.txt");
    expect(modified).toBeUndefined();
  });

  test("POST stage takes a bracketed file name as a name, not a pattern", async () => {
    writeFileSync(join(GIT_FIXTURE, "[g].txt"), "route");
    writeFileSync(join(GIT_FIXTURE, "g.txt"), "sibling");
    await studioGitReq("/__studio/git/stage", "POST", { files: ["[g].txt"] });
    const res = await studioGitReq("/__studio/git/status");
    const data: GitStatusResult = await res.json();
    expect(data.files.find((f) => f.path === "g.txt")?.staged).toBe(false);
  });

  test("POST discard throws a staged change away, back to the last commit", async () => {
    writeFileSync(join(GIT_FIXTURE, "kept.txt"), "committed");
    git("add kept.txt");
    git("commit -m kept");
    writeFileSync(join(GIT_FIXTURE, "kept.txt"), "edited");
    git("add kept.txt");
    await studioGitReq("/__studio/git/discard", "POST", { files: ["kept.txt"] });
    expect(await Bun.file(join(GIT_FIXTURE, "kept.txt")).text()).toBe("committed");
    const res = await studioGitReq("/__studio/git/status");
    const data: GitStatusResult = await res.json();
    expect(data.files.find((f) => f.path === "kept.txt")).toBeUndefined();
  });

  test("POST discard reads a bracketed file name as a name, not a pattern", async () => {
    writeFileSync(join(GIT_FIXTURE, "[slug].txt"), "route");
    writeFileSync(join(GIT_FIXTURE, "s.txt"), "sibling");
    git("add -A");
    git("commit -m routes");
    writeFileSync(join(GIT_FIXTURE, "[slug].txt"), "route edited");
    writeFileSync(join(GIT_FIXTURE, "s.txt"), "sibling edited");
    git("add -A");
    await studioGitReq("/__studio/git/discard", "POST", { files: ["[slug].txt"] });
    expect(await Bun.file(join(GIT_FIXTURE, "[slug].txt")).text()).toBe("route");
    expect(await Bun.file(join(GIT_FIXTURE, "s.txt")).text()).toBe("sibling edited");
  });

  test("POST discard refuses where a new folder has taken a deleted file's place", async () => {
    writeFileSync(join(GIT_FIXTURE, "swapped"), "old");
    git("add -A");
    git("commit -m swapped");
    rmSync(join(GIT_FIXTURE, "swapped"));
    mkdirSync(join(GIT_FIXTURE, "swapped"));
    writeFileSync(join(GIT_FIXTURE, "swapped/new.txt"), "new work");
    git("add -A");
    const res = await studioGitReq("/__studio/git/discard", "POST", { files: ["swapped"] });
    expect(res.status).not.toBe(200);
    expect(await Bun.file(join(GIT_FIXTURE, "swapped/new.txt")).text()).toBe("new work");
  });

  test("POST discard refuses an absolute path, and a swap that is only staged", async () => {
    mkdirSync(join(GIT_FIXTURE, "swap2"));
    writeFileSync(join(GIT_FIXTURE, "swap2/old.txt"), "old");
    git("add -A");
    git("commit -m swap2");
    rmSync(join(GIT_FIXTURE, "swap2"), { recursive: true });
    writeFileSync(join(GIT_FIXTURE, "swap2"), "new work");
    git("add -A");
    const absolute = join(GIT_FIXTURE, "swap2/old.txt");
    const first = await studioGitReq("/__studio/git/discard", "POST", { files: [absolute] });
    expect(first.status).not.toBe(200);
    rmSync(join(GIT_FIXTURE, "swap2"));
    const res = await studioGitReq("/__studio/git/discard", "POST", { files: ["swap2/old.txt"] });
    expect(res.status).not.toBe(200);
    expect(git("show :swap2")).toBe("new work");
  });

  /** Commit `old`, then move it to `next` as a rename in the stage. */
  const renamed = (old: string, next: string) => {
    writeFileSync(join(GIT_FIXTURE, old), `${old} line one\nline two\nline three\nline four\n`);
    git("add -A");
    git(`commit -m ${old}`);
    git(`mv ${old} ${next}`);
  };
  const textOf = (path: string) => Bun.file(join(GIT_FIXTURE, path)).text();
  const rowsFor = async (path: string) => {
    const res = await studioGitReq("/__studio/git/status");
    const data: GitStatusResult = await res.json();
    return data.files.filter((f) => f.path === path);
  };
  const discard = (path: string) =>
    studioGitReq("/__studio/git/discard", "POST", { files: [path] });

  test("status carries a renamed file's old name, and discard restores it", async () => {
    renamed("before.md", "after.md");
    expect(await rowsFor("after.md")).toEqual([
      { from: "before.md", path: "after.md", staged: true, status: "R" },
    ]);
    const res = await discard("after.md");
    expect(res.status).toBe(200);
    expect(await textOf("before.md")).toStartWith("before.md line one");
    expect(await Bun.file(join(GIT_FIXTURE, "after.md")).exists()).toBe(false);
    expect(await rowsFor("after.md")).toEqual([]);
    expect(await rowsFor("before.md")).toEqual([]);
  });

  test("discard of an edited rename restores the old name and keeps the new file", async () => {
    renamed("draft.md", "final.md");
    const edited = `${await textOf("final.md")}a new paragraph\n`;
    writeFileSync(join(GIT_FIXTURE, "final.md"), edited);
    const res = await discard("final.md");
    expect(res.status).toBe(200);
    expect(await textOf("draft.md")).toStartWith("draft.md line one");
    expect(await textOf("final.md")).toBe(edited);
  });

  test("discard keeps a renamed file whose lines were reordered", async () => {
    // Git scores a reorder R100: similarity ignores the order of lines
    renamed("sorted.md", "resorted.md");
    const text = await textOf("resorted.md");
    const lines = text.split("\n").filter(Boolean);
    const reordered = `${lines.toReversed().join("\n")}\n`;
    writeFileSync(join(GIT_FIXTURE, "resorted.md"), reordered);
    git("add -A");
    const res = await discard("resorted.md");
    expect(res.status).toBe(200);
    expect(await textOf("sorted.md")).toStartWith("sorted.md line one");
    expect(await textOf("resorted.md")).toBe(reordered);
  });

  test("discard keeps a similar new page git paired with a delete", async () => {
    writeFileSync(join(GIT_FIXTURE, "gone.md"), "shared heading\nshared paragraph\nold end\n");
    git("add -A");
    git("commit -m gone");
    rmSync(join(GIT_FIXTURE, "gone.md"));
    writeFileSync(join(GIT_FIXTURE, "other.md"), "shared heading\nshared paragraph\nnew work\n");
    git("add -A");
    const [row] = await rowsFor("other.md");
    expect(row?.from).toBe("gone.md");
    const res = await discard("other.md");
    expect(res.status).toBe(200);
    expect(await textOf("gone.md")).toBe("shared heading\nshared paragraph\nold end\n");
    expect(await textOf("other.md")).toBe("shared heading\nshared paragraph\nnew work\n");
  });

  test("discard of a rename refuses to overwrite a file now at the old name", async () => {
    renamed("taken.md", "moved.md");
    writeFileSync(join(GIT_FIXTURE, "taken.md"), "unrelated");
    const res = await discard("moved.md");
    expect(res.status).not.toBe(200);
    expect(await textOf("taken.md")).toBe("unrelated");
    expect(await textOf("moved.md")).toStartWith("taken.md line one");
  });

  test("POST push fails without remote (500)", async () => {
    const res = await studioGitReq("/__studio/git/push", "POST");
    expect(res.status).toBe(500);
    const data = await res.json();
    expect(data.error).toBeTruthy();
  });

  test("POST pull fails without remote (500)", async () => {
    const res = await studioGitReq("/__studio/git/pull", "POST");
    expect(res.status).toBe(500);
    const data = await res.json();
    expect(data.error).toBeTruthy();
  });

  test("POST fetch succeeds with no remotes (no-op)", async () => {
    // Git fetch exits 0 when there are no remotes configured — it is a silent no-op
    const res = await studioGitReq("/__studio/git/fetch", "POST");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });

  test("GET show returns file content at HEAD", async () => {
    const res = await studioGitReq("/__studio/git/show?path=hello.txt&ref=HEAD");
    expect(res.status).toBe(200);
    const data = /** @type {{ content: string }} */ await res.json();
    expect(data.content).toBe("hello");
  });

  test("GET show returns content for .json files", async () => {
    writeFileSync(join(GIT_FIXTURE, "doc.json"), '{"tagName":"div"}');
    git("add doc.json");
    git('commit -m "add json"');
    const res = await studioGitReq("/__studio/git/show?path=doc.json&ref=HEAD");
    expect(res.status).toBe(200);
    const data = /** @type {{ content: string }} */ await res.json();
    expect(data.content).toBe('{"tagName":"div"}');
  });

  test("GET show returns content for .md files", async () => {
    writeFileSync(join(GIT_FIXTURE, "page.md"), "# Hello");
    git("add page.md");
    git('commit -m "add md"');
    const res = await studioGitReq("/__studio/git/show?path=page.md&ref=HEAD");
    expect(res.status).toBe(200);
    const data = /** @type {{ content: string }} */ await res.json();
    expect(data.content).toBe("# Hello");
  });

  test("GET show rejects missing path parameter", async () => {
    const res = await studioGitReq("/__studio/git/show?ref=HEAD");
    expect(res.status).toBe(400);
  });

  test("GET show rejects path traversal", async () => {
    const res = await studioGitReq("/__studio/git/show?path=../etc/passwd&ref=HEAD");
    expect(res.status).toBe(400);
  });

  test("GET show fails for non-existent file", async () => {
    const res = await studioGitReq("/__studio/git/show?path=no-such-file.txt&ref=HEAD");
    expect(res.status).toBe(500);
  });

  test("GET show defaults ref to HEAD when omitted", async () => {
    const res = await studioGitReq("/__studio/git/show?path=hello.txt");
    expect(res.status).toBe(200);
    const data = /** @type {{ content: string }} */ await res.json();
    expect(data.content).toBe("hello");
  });
});

// ── A project inside a folder another repository ignores ────────────────────

describe("a project inside a folder another repository ignores", () => {
  const OUTER = resolve(import.meta.dir, "_git_outer_fixture");
  const NESTED = join(OUTER, "scratch", "site");

  /** One request against the nested project, as the server sees it when that project is open. */
  async function nestedReq(path: string, method = "GET") {
    const urlStr = `http://localhost${path}`;
    const res = await handleStudioApi(new Request(urlStr, { method }), new URL(urlStr), NESTED);
    if (!res) {
      throw new Error(`No response from handleStudioApi for ${method} ${path}`);
    }
    return res;
  }

  beforeAll(() => {
    rmSync(OUTER, { force: true, recursive: true });
    mkdirSync(NESTED, { recursive: true });
    execSync("git init -q -b main", { cwd: OUTER });
    writeFileSync(join(OUTER, ".gitignore"), "scratch/\n");
    writeFileSync(join(NESTED, "project.json"), "{}");
  });

  afterAll(() => {
    rmSync(OUTER, { force: true, recursive: true });
  });

  test("projectHasRepository tells an ignored folder from a tracked subfolder", async () => {
    expect(await projectHasRepository(NESTED)).toBe(false);
    mkdirSync(join(OUTER, "tracked"), { recursive: true });
    expect(await projectHasRepository(join(OUTER, "tracked"))).toBe(true);
  });

  test("status says it is not a repository, rather than describing the enclosing one", async () => {
    const res = await nestedReq("/__studio/git/status");
    const data: GitStatusResult = await res.json();
    expect(data.isRepo).toBe(false);
    expect(data.branch).toBe("");
  });

  test("every other command is refused instead of reaching the enclosing repository", async () => {
    for (const [path, method] of [
      ["/__studio/git/branches", "GET"],
      ["/__studio/git/fetch", "POST"],
      ["/__studio/git/pull", "POST"],
    ] as const) {
      const res = await nestedReq(path, method);
      expect(res.status).toBe(409);
      expect(await res.text()).toContain("not a git repository of its own");
    }
  });

  test("init gives the project a repository of its own", async () => {
    const init = await nestedReq("/__studio/git/init", "POST");
    expect(init.status).toBe(200);
    const res = await nestedReq("/__studio/git/status");
    const data: GitStatusResult = await res.json();
    expect(data.isRepo).toBe(true);
    expect(data.files.map((file) => file.path)).toContain("project.json");
  });
});

describe("push from a branch with no upstream", () => {
  const work = resolve(import.meta.dir, "_git_push_fixture");
  const remote = resolve(import.meta.dir, "_git_push_remote");
  const run = (cmd: string) => execSync(`git ${cmd}`, { cwd: work, encoding: "utf8" });

  beforeAll(() => {
    rmSync(work, { force: true, recursive: true });
    rmSync(remote, { force: true, recursive: true });
    mkdirSync(work, { recursive: true });
    execSync(`git init --bare -b main ${remote}`);
    run("init -b main");
    run("config user.email t@t");
    run("config user.name t");
    run("commit --allow-empty -m one");
    run(`remote add origin ${remote}`);
    run("checkout -b studio/new");
  });

  afterAll(() => {
    rmSync(work, { force: true, recursive: true });
    rmSync(remote, { force: true, recursive: true });
  });

  test("a plain push sends the branch and tracks it", async () => {
    const url = "http://localhost/__studio/git/push";
    const request = new Request(url, { body: "{}", method: "POST" });
    const res = (await handleStudioApi(request, new URL(url), work))!;
    expect(res.status).toBe(200);
    expect(run("rev-parse --abbrev-ref studio/new@{upstream}").trim()).toBe("origin/studio/new");
  });

  test("goes to the remote the branch already names, not origin", async () => {
    run(`remote add fork ${remote}`);
    run("checkout -b studio/forked");
    run("config branch.studio/forked.remote fork");
    const url = "http://localhost/__studio/git/push";
    const request = new Request(url, { body: "{}", method: "POST" });
    const res = (await handleStudioApi(request, new URL(url), work))!;
    expect(res.status).toBe(200);
    expect(run("rev-parse --abbrev-ref studio/forked@{upstream}").trim()).toBe(
      "fork/studio/forked",
    );
  });

  test("goes to `remote.pushDefault` when the branch names no remote", async () => {
    // With one remote, git refuses the plain push although a push remote is set.
    run("remote remove origin");
    run("config remote.pushDefault fork");
    run("checkout -b studio/default");
    const url = "http://localhost/__studio/git/push";
    const request = new Request(url, { body: "{}", method: "POST" });
    const res = (await handleStudioApi(request, new URL(url), work))!;
    expect(res.status).toBe(200);
    expect(run("rev-parse --abbrev-ref studio/default@{upstream}").trim()).toBe(
      "fork/studio/default",
    );
  });

  test("goes through where git speaks another language", () => {
    run("checkout -b studio/german");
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
    // A process of its own: `Bun.spawn` finds git on the `PATH` its process started with.
    const script = `
      const { handleStudioApi } = await import(${JSON.stringify(resolve(import.meta.dir, "../src/studio-api"))});
      const url = "http://localhost/__studio/git/push";
      const request = new Request(url, { body: "{}", method: "POST" });
      const res = await handleStudioApi(request, new URL(url), ${JSON.stringify(work)});
      console.log(res.status);`;
    const child = Bun.spawnSync([process.execPath, "-e", script], {
      env: { ...process.env, LC_ALL: "de_DE.UTF-8", PATH: `${bin}:${process.env.PATH}` },
    });
    expect(child.stdout.toString().trim()).toBe("200");
    expect(run("rev-parse --abbrev-ref studio/german@{upstream}").trim()).toBe(
      "fork/studio/german",
    );
  });

  test("goes to the only remote, whatever its name, when no setting names one", async () => {
    run("config --unset remote.pushDefault");
    expect(run("remote").trim()).toBe("fork");
    run("checkout -b studio/sole");
    const url = "http://localhost/__studio/git/push";
    const request = new Request(url, { body: "{}", method: "POST" });
    const res = (await handleStudioApi(request, new URL(url), work))!;
    expect(res.status).toBe(200);
    expect(run("rev-parse --abbrev-ref studio/sole@{upstream}").trim()).toBe("fork/studio/sole");
  });

  test("a push asked to set the upstream goes to the only remote too", async () => {
    run("checkout -b studio/published");
    const url = "http://localhost/__studio/git/push";
    const body = JSON.stringify({ setUpstream: true });
    const request = new Request(url, { body, method: "POST" });
    const res = (await handleStudioApi(request, new URL(url), work))!;
    expect(res.status).toBe(200);
    expect(run("rev-parse --abbrev-ref studio/published@{upstream}").trim()).toBe(
      "fork/studio/published",
    );
  });
});

// ── A rename from elsewhere in the repository into the project ──────────────

describe("a rename from outside the project into it", () => {
  const OUTER = resolve(import.meta.dir, "_git_moved_in_fixture");
  const SITE = join(OUTER, "site");
  const run = (cmd: string) => execSync(`git ${cmd}`, { cwd: OUTER });

  beforeAll(() => {
    rmSync(OUTER, { force: true, recursive: true });
    mkdirSync(SITE, { recursive: true });
    run("init -q -b main");
    run("config user.email test@test.com");
    run("config user.name Test");
    writeFileSync(join(OUTER, "outside.md"), "one\ntwo\nthree\n");
    writeFileSync(join(SITE, "project.json"), "{}");
    run("add -A");
    run("commit -q -m first");
    run("mv outside.md site/inside.md");
  });

  afterAll(() => {
    rmSync(OUTER, { force: true, recursive: true });
  });

  test("carries no old name, which the project has no path for", async () => {
    const url = new URL("http://localhost/__studio/git/status");
    const res = await handleStudioApi(new Request(url), url, SITE);
    const data: GitStatusResult = await res!.json();
    expect(data.files.map((file) => file.path)).toEqual(["inside.md"]);
    expect(data.files[0]).not.toHaveProperty("from");
  });
});

describe("unstage before the first commit", () => {
  const unborn = resolve(import.meta.dir, "_git_unborn_fixture");
  const call = async (path: string, body?: JsonObject) => {
    const url = `http://localhost${path}`;
    const init = body ? { body: JSON.stringify(body), method: "POST" } : {};
    return (await handleStudioApi(new Request(url, init), new URL(url), unborn))!;
  };

  beforeAll(() => {
    rmSync(unborn, { force: true, recursive: true });
    mkdirSync(unborn, { recursive: true });
    execSync("git init -b main && git config user.email t@t && git config user.name t", {
      cwd: unborn,
    });
    writeFileSync(join(unborn, "page.json"), "{}");
  });

  afterAll(() => {
    rmSync(unborn, { force: true, recursive: true });
  });

  test("a file can be left out again", async () => {
    await call("/__studio/git/stage", { files: ["page.json"] });
    const res = await call("/__studio/git/unstage", { files: ["page.json"] });
    expect(res.status).toBe(200);
    const after = await call("/__studio/git/status");
    const status: GitStatusResult = await after.json();
    expect(status.files).toEqual([{ path: "page.json", staged: false, status: "U" }]);
  });

  test("a bracketed file name is left out as a name, not a pattern", async () => {
    writeFileSync(join(unborn, "[g].json"), "{}");
    writeFileSync(join(unborn, "g.json"), "{}");
    await call("/__studio/git/stage", { files: ["[g].json", "g.json"] });
    await call("/__studio/git/unstage", { files: ["[g].json"] });
    const after = await call("/__studio/git/status");
    const status: GitStatusResult = await after.json();
    expect(status.files.find((file) => file.path === "g.json")?.staged).toBe(true);
    expect(status.files.find((file) => file.path === "[g].json")?.staged).toBe(false);
  });
});
