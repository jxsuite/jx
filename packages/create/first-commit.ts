/**
 * The first commit of a newly created project, so there is something to go back to
 * (`specs/desktop.md` §4.5). Studio's two create paths call it after `generateProject`.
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
  const env = { ...process.env };
  for (const name of REPOSITORY_VARIABLES) {
    delete env[name];
  }
  const git = async (...args: string[]) => run("git", args, { cwd, env, timeout: 30_000 });

  let initialized = false;
  try {
    await ignoreSecrets(cwd);
    if (insideRepository(cwd)) {
      return false;
    }
    await git("init");
    initialized = true;
    await git("add", "--all");
    // Signing can stop to ask for a passphrase, and there is nobody here to answer it. An identity
    // Git would guess from the machine is refused: nobody chose it to sign a commit.
    const settings = ["-c", "commit.gpgsign=false", "-c", "user.useConfigOnly=true"];
    await git(...settings, "commit", "--message", "Initial commit");
    return true;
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
}
