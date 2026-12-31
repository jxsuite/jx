/**
 * The first commit of a newly created project, so there is something to go back to
 * (`specs/desktop.md` §4.5). Studio's two create paths call it after `generateProject`, and the
 * installer commits the lockfile it writes for such a project the first time.
 *
 * @docs studio/projects/create
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Where secrets live in a Jx project. `.env.example` is the one file of the family meant to ship. */
const SECRET_PATTERNS = [".env", ".env.*", "!.env.example", ".dev.vars", ".dev.vars.*"];

/**
 * The variables that point git at a repository other than the one in its working directory. A hook
 * or a wrapper exports them, and inheriting one would commit into somebody else's repository.
 */
const REPOSITORY_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_NAMESPACE",
];

/**
 * The key in the repository's own config that records which commit {@link createFirstCommit} made. A
 * clone does not carry it, so a stranger's "Initial commit" is never mistaken for ours.
 */
const FIRST_COMMIT_KEY = "jx.firstCommit";

/**
 * Signing can stop to ask for a passphrase, and there is nobody here to answer it. An identity Git
 * would guess from the machine is refused: nobody chose it to sign a commit.
 */
const COMMIT_SETTINGS = ["-c", "commit.gpgsign=false", "-c", "user.useConfigOnly=true"];

/** Run git in one folder, whatever repository the caller's environment points at. */
function gitIn(cwd: string) {
  const env = { ...process.env };
  for (const name of REPOSITORY_VARIABLES) {
    delete env[name];
  }
  return async (...args: string[]) => run("git", args, { cwd, env, timeout: 30_000 });
}

/** Whether the folder or any folder above it holds a `.git`, readable by this user's git or not. */
function insideRepository(dir: string): boolean {
  if (existsSync(join(dir, ".git"))) {
    return true;
  }
  const parent = dirname(dir);
  return parent !== dir && insideRepository(parent);
}

/** Append the secret patterns after whatever the project already ignores, so they win. */
async function ignoreSecrets(projectDir: string): Promise<void> {
  const path = join(projectDir, ".gitignore");
  const current = existsSync(path) ? await readFile(path, "utf8") : "";
  const separator = current === "" || current.endsWith("\n") ? "" : "\n";
  await writeFile(path, `${current}${separator}${SECRET_PATTERNS.join("\n")}\n`);
}

/**
 * Make a repository of a freshly generated project and commit what `.gitignore` does not exclude.
 *
 * Best effort, and never throws: the project is already written, so a machine with no git or no
 * configured identity gets it without a commit. Nothing is committed when the folder is already
 * inside a repository.
 *
 * @param projectDir - The project's root.
 * @returns Whether the commit was made.
 */
export async function createFirstCommit(projectDir: string): Promise<boolean> {
  const cwd = resolve(projectDir);
  const git = gitIn(cwd);

  let initialized = false;
  try {
    await ignoreSecrets(cwd);
    if (insideRepository(cwd)) {
      return false;
    }
    await git("init");
    initialized = true;
    await git("add", "--all");
    await git(...COMMIT_SETTINGS, "commit", "--message", "Initial commit");
  } catch {
    // A repository with no commit is not what was asked for: put the folder back as it was.
    if (initialized) {
      try {
        await rm(join(cwd, ".git"), { force: true, recursive: true });
      } catch {
        // A locked file leaves the folder as it is. The project is written either way.
      }
    }
    return false;
  }
  try {
    const { stdout } = await git("rev-parse", "HEAD");
    await git("config", FIRST_COMMIT_KEY, stdout.trim());
  } catch {
    // The commit stands. Only the lockfile's later commit is lost.
  }
  return true;
}

/**
 * Commit `package-lock.json` after the first install of a project whose only commit is the one
 * {@link createFirstCommit} made, so a new project is not left with a change nobody made.
 *
 * Best effort, and never throws. Nothing else is committed or unstaged, and nothing happens once
 * the project has history of its own, the lockfile is ignored or `package.json` has changed.
 *
 * @param projectDir - The project's root.
 * @returns Whether the commit was made.
 */
export async function commitLockfile(projectDir: string): Promise<boolean> {
  const cwd = resolve(projectDir);
  if (!existsSync(join(cwd, ".git")) || insideRepository(dirname(cwd))) {
    return false;
  }
  const git = gitIn(cwd);
  const file = "package-lock.json";
  let staged = false;
  try {
    const [head, first, count, status] = await Promise.all([
      git("rev-parse", "HEAD"),
      git("config", "--local", "--get", FIRST_COMMIT_KEY),
      git("rev-list", "--count", "--all"),
      git("status", "--porcelain", "--", file),
    ]);
    const untouched = head.stdout === first.stdout && count.stdout.trim() === "1";
    // `??` is untracked and not ignored: an ignored file is not listed at all.
    if (!untouched || status.stdout.trim() !== `?? ${file}`) {
      return false;
    }
    // Fails when the manifest differs, which makes the lockfile part of a change still being made.
    await git("diff", "--quiet", "HEAD", "--", "package.json");
    await git("add", "--", file);
    staged = true;
    await git(...COMMIT_SETTINGS, "commit", "--message", `Add ${file}`, "--", file);
    return true;
  } catch {
    if (staged) {
      try {
        await git("reset", "--quiet", "--", file);
      } catch {
        // Left staged, which the next commit takes in. The install still succeeded.
      }
    }
    return false;
  }
}
