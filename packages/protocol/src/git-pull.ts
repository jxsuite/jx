/**
 * The pull behind Studio's Pull Updates, shared by both backends (`studio.md` §5.5).
 *
 * The author pulling is often not a git user, so two things a terminal leaves to them are decided
 * here. A branch with commits on both sides is merged when they have stated no preference, where
 * plain `git pull` refuses with "Need to specify how to reconcile divergent branches". And a pull
 * that stops on a conflict is backed out, because conflict markers in a document are a file Studio
 * cannot open: the working tree is left as it was and the error names the files.
 *
 * @module
 * @docs studio/publish/source-control
 */

import { projectRelativePath, readGitPrefix } from "./git-scope.ts";
import type { GitRunner } from "./git-scope.ts";

/** A pull that was backed out because both sides changed the same lines. */
export class PullConflictError extends Error {
  /** The files both sides changed, project-relative. */
  readonly conflicts: string[];

  constructor(conflicts: string[]) {
    super(
      `Pull stopped: ${conflicts.length} file(s) changed both here and on the remote ` +
        `(${conflicts.join(", ")}). Your files are as they were.`,
    );
    this.name = "PullConflictError";
    this.conflicts = conflicts;
  }
}

/** A command's output, or `null` where it exits non-zero: how git answers "no". */
async function ask(run: GitRunner, args: string[]): Promise<string | null> {
  try {
    return await run(args);
  } catch {
    return null;
  }
}

/** Paths from a `-z` listing. */
const nulPaths = (out: string | null): string[] => (out ?? "").split("\0").filter(Boolean);

const unmergedPaths = async (run: GitRunner): Promise<string[]> =>
  nulPaths(await ask(run, ["diff", "--name-only", "--diff-filter=U", "-z"]));

const mergeInProgress = async (run: GitRunner): Promise<boolean> =>
  (await ask(run, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])) !== null;

/** Whether `pull.rebase` or this branch's `rebase` says how to reconcile. */
async function statesPreference(run: GitRunner): Promise<boolean> {
  if ((await ask(run, ["config", "--get", "pull.rebase"])) !== null) {
    return true;
  }
  const current = await ask(run, ["branch", "--show-current"]);
  const branch = current?.trim();
  if (!branch) {
    return false;
  }
  return (await ask(run, ["config", "--get", `branch.${branch}.rebase`])) !== null;
}

/**
 * Take the staged paths out of the index when the branch has commits of its own, since git will not
 * merge over a staged change even to an unrelated file, and Review changes stages every change it
 * shows. Only the index moves. Answers how to put them back.
 */
async function setStagingAside(run: GitRunner): Promise<() => Promise<void>> {
  const counted = await ask(run, ["rev-list", "--count", "@{u}..HEAD"]);
  const ahead = Number(counted) || 0;
  const staged =
    ahead > 0
      ? nulPaths(await ask(run, ["diff", "--cached", "--name-only", "--no-renames", "-z"]))
      : [];
  if (staged.length === 0) {
    return async () => {};
  }
  await run(["reset", "-q"]);
  return async () => {
    /* Added one at a time: a path the merge removed from both sides matches nothing, and must not
       cost the others their place. */
    for (const path of staged) {
      await ask(run, ["add", "-A", "--", `:(top,literal)${path}`]);
    }
  };
}

/**
 * Pull the current branch.
 *
 * @param run - Runs git in the project root.
 * @throws {PullConflictError} When the same lines changed on both sides.
 * @throws {Error} Whatever git said, for any other failure.
 */
export async function pullBranch(run: GitRunner): Promise<void> {
  // A merge or conflict already underway is the author's, and nothing here may abort it.
  const before = await unmergedPaths(run);
  if (before.length > 0 || (await mergeInProgress(run))) {
    await run(["pull"]);
    return;
  }
  const args = (await statesPreference(run)) ? ["pull"] : ["pull", "--no-rebase", "--no-edit"];
  const restage = await setStagingAside(run);
  try {
    await run(args);
  } catch (error) {
    const unmerged = await unmergedPaths(run);
    const merging = await mergeInProgress(run);
    if (merging) {
      await run(["merge", "--abort"]);
    } else if (unmerged.length > 0) {
      await run(["rebase", "--abort"]);
    }
    if (unmerged.length === 0) {
      throw error;
    }
    const prefix = await readGitPrefix(run);
    throw new PullConflictError(unmerged.map((path) => projectRelativePath(prefix, path)));
  } finally {
    await restage();
  }
}
