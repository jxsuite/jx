/** The first commit of a newly created project (`specs/desktop.md` §4.5). */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFirstCommit } from "../first-commit";

const saved = { ...process.env };
let base: string;
let project: string;

/** Run git in a directory and answer its trimmed output. */
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env } }).trim();
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "jx-first-commit-"));
  project = join(base, "site");
  mkdirSync(project);
  writeFileSync(join(project, "project.jxn"), "name Site\n");
  writeFileSync(join(project, ".gitignore"), "node_modules");
  // Only the repository under test, and only the identity a test states.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("GIT_")) {
      delete process.env[key];
    }
  }
  const config = join(base, "gitconfig");
  writeFileSync(config, "[user]\n\tname = Tester\n\temail = tester@example.com\n");
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in saved)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, saved);
  rmSync(base, { force: true, recursive: true });
});

describe("createFirstCommit", () => {
  test("commits the project, leaving env files and ignored files out", async () => {
    for (const name of [".env", ".env.local", ".dev.vars", ".dev.vars.production"]) {
      writeFileSync(join(project, name), "TOKEN=secret\n");
    }
    writeFileSync(join(project, ".env.example"), "TOKEN=\n");
    mkdirSync(join(project, "node_modules"));
    writeFileSync(join(project, "node_modules", "dep.js"), "");

    expect(await createFirstCommit(project)).toBe(true);

    expect(git(project, "rev-list", "--count", "HEAD")).toBe("1");
    expect(git(project, "ls-files").split("\n").toSorted()).toEqual([
      ".env.example",
      ".gitignore",
      "project.jxn",
    ]);
    expect(git(project, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(project, ".gitignore"), "utf8")).toStartWith("node_modules\n");
  });

  test("never commits inside a repository that already encloses the folder", async () => {
    git(base, "init");

    expect(await createFirstCommit(project)).toBe(false);

    expect(existsSync(join(project, ".git"))).toBe(false);
    expect(() => git(base, "rev-parse", "HEAD")).toThrow();
    expect(git(base, "diff", "--cached", "--name-only")).toBe("");
  });

  test("leaves a repository the folder already is alone", async () => {
    git(project, "init");

    expect(await createFirstCommit(project)).toBe(false);

    expect(git(project, "diff", "--cached", "--name-only")).toBe("");
  });

  test("ignores a GIT_DIR inherited from the caller's environment", async () => {
    const other = join(base, "other");
    mkdirSync(other);
    git(other, "init");
    process.env.GIT_DIR = join(other, ".git");

    expect(await createFirstCommit(project)).toBe(true);

    delete process.env.GIT_DIR;
    expect(() => git(other, "rev-parse", "HEAD")).toThrow();
    expect(git(project, "rev-list", "--count", "HEAD")).toBe("1");
  });

  test("answers false, and leaves no repository, when no identity is configured", async () => {
    writeFileSync(process.env.GIT_CONFIG_GLOBAL!, "[user]\n\tuseConfigOnly = true\n");

    expect(await createFirstCommit(project)).toBe(false);

    expect(existsSync(join(project, ".git"))).toBe(false);
  });

  test("answers false when git is not installed", async () => {
    process.env.PATH = join(base, "nothing");

    expect(await createFirstCommit(project)).toBe(false);

    expect(existsSync(join(project, ".git"))).toBe(false);
  });

  test("answers false rather than throwing when the folder cannot be written", async () => {
    expect(await createFirstCommit(join(base, "missing"))).toBe(false);
  });
});
