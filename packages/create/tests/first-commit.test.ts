/** The first commit of a newly created project (`specs/desktop.md` §4.5). */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitLockfile, createFirstCommit } from "../first-commit";

const saved = { ...process.env };
let base: string;
let project: string;

/** Point git's global hooks at one shell script. */
function hook(name: string, script: string) {
  const hooks = join(base, "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  git(base, "config", "--global", "core.hooksPath", hooks);
}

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
    writeFileSync(process.env.GIT_CONFIG_GLOBAL!, "");
    // Enough for git to guess an identity from, which is not the author's to sign with.
    process.env.EMAIL = "guessed@example.com";
    process.env.GIT_AUTHOR_NAME = "Tester";
    process.env.GIT_COMMITTER_NAME = "Tester";

    expect(await createFirstCommit(project)).toBe(false);

    expect(existsSync(join(project, ".git"))).toBe(false);
  });

  test("answers false rather than throwing when the cleanup fails", async () => {
    // A hook that refuses the commit and leaves part of .git undeletable.
    const hooks = join(base, "hooks");
    mkdirSync(hooks);
    writeFileSync(
      join(hooks, "pre-commit"),
      "#!/bin/sh\nmkdir .git/held && touch .git/held/file && chmod 500 .git/held\nexit 1\n",
      { mode: 0o755 },
    );
    git(base, "config", "--global", "core.hooksPath", hooks);

    try {
      expect(await createFirstCommit(project)).toBe(false);
    } finally {
      const held = join(project, ".git", "held");
      if (existsSync(held)) {
        chmodSync(held, 0o700);
      }
    }
  });

  test("keeps the commit when it cannot be recorded as Studio's", async () => {
    hook("post-commit", "touch .git/config.lock");

    expect(await createFirstCommit(project)).toBe(true);

    expect(git(project, "rev-list", "--count", "HEAD")).toBe("1");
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

describe("commitLockfile", () => {
  /** What the first install leaves behind. */
  function install() {
    writeFileSync(join(project, "package-lock.json"), "{}\n");
  }

  beforeEach(() => {
    writeFileSync(join(project, "package.json"), '{ "name": "site" }\n');
  });

  test("commits the lockfile alone, leaving other changes where they are", async () => {
    await createFirstCommit(project);
    install();
    writeFileSync(join(project, "staged.txt"), "mine\n");
    git(project, "add", "staged.txt");
    writeFileSync(join(project, "project.jxn"), "name Changed\n");
    writeFileSync(join(project, ".env"), "TOKEN=secret\n");

    expect(await commitLockfile(project)).toBe(true);

    expect(git(project, "show", "--format=%s", "--name-only", "HEAD").split("\n")).toEqual([
      "Add package-lock.json",
      "",
      "package-lock.json",
    ]);
    expect(git(project, "status", "--porcelain").split("\n").toSorted()).toEqual([
      "A  staged.txt",
      "M project.jxn",
    ]);
  });

  test("leaves a project with history of its own alone", async () => {
    await createFirstCommit(project);
    git(project, "commit", "--allow-empty", "--message", "mine");
    install();

    expect(await commitLockfile(project)).toBe(false);

    expect(git(project, "rev-list", "--count", "HEAD")).toBe("2");
  });

  test("leaves a repository Studio did not make alone, whatever its commit is called", async () => {
    git(project, "init");
    git(project, "add", "--all");
    git(project, "commit", "--message", "Initial commit");
    install();

    expect(await commitLockfile(project)).toBe(false);

    expect(git(project, "rev-list", "--count", "HEAD")).toBe("1");
  });

  test("never commits inside a repository that has come to enclose the folder", async () => {
    await createFirstCommit(project);
    git(base, "init");
    install();

    expect(await commitLockfile(project)).toBe(false);
  });

  test("leaves a lockfile whose manifest has changed since the first commit", async () => {
    await createFirstCommit(project);
    writeFileSync(join(project, "package.json"), '{ "name": "mine" }\n');
    install();

    expect(await commitLockfile(project)).toBe(false);
  });

  test("leaves an ignored lockfile out", async () => {
    writeFileSync(join(project, ".gitignore"), "package-lock.json\n");
    await createFirstCommit(project);
    install();

    expect(await commitLockfile(project)).toBe(false);

    expect(git(project, "ls-files", "package-lock.json")).toBe("");
  });

  test("leaves the lockfile unstaged when no identity is configured", async () => {
    await createFirstCommit(project);
    install();
    writeFileSync(process.env.GIT_CONFIG_GLOBAL!, "");
    process.env.EMAIL = "guessed@example.com";
    process.env.GIT_AUTHOR_NAME = "Tester";
    process.env.GIT_COMMITTER_NAME = "Tester";

    expect(await commitLockfile(project)).toBe(false);

    expect(git(project, "status", "--porcelain")).toBe("?? package-lock.json");
  });

  test("answers false rather than throwing when the lockfile cannot be unstaged", async () => {
    await createFirstCommit(project);
    install();
    hook("pre-commit", "chmod 500 .git\nexit 1");

    try {
      expect(await commitLockfile(project)).toBe(false);
    } finally {
      chmodSync(join(project, ".git"), 0o700);
    }
  });

  test("answers false rather than throwing for a folder with no repository", async () => {
    install();
    expect(await commitLockfile(project)).toBe(false);
    expect(await commitLockfile(join(base, "missing"))).toBe(false);
  });
});
