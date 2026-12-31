/**
 * Git-restore.ts — the guard both git backends run before restoring files from the last commit
 *
 * @license MIT
 */

import { lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/**
 * Refuse a restore that would delete something else: a file that now stands where one of the path's
 * folders was, or a folder that now stands where the file was, on disk or only in the stage.
 *
 * @param root - The project folder the paths are relative to.
 * @param files - The paths about to be restored.
 * @param staged - `git ls-files -z` run in that folder.
 */
export function assertRestoreKeepsOtherFiles(
  root: string,
  files: readonly string[],
  staged: string,
): void {
  const index = staged.split("\0").filter(Boolean);
  for (const file of files) {
    if (isAbsolute(file)) {
      throw new Error(`Cannot discard ${file}: name it relative to the project folder.`);
    }
    const parts = file.split("/");
    const listed = index.includes(file);
    let taken = index.some((entry) => entry.startsWith(`${file}/`) || file.startsWith(`${entry}/`));
    for (let depth = 1; !taken && depth <= parts.length; depth += 1) {
      const entry = lstatSync(join(root, ...parts.slice(0, depth)), { throwIfNoEntry: false });
      if (!entry) {
        break;
      }
      // A submodule is a directory the stage lists under its own name; that one is not a swap.
      taken = depth === parts.length ? entry.isDirectory() && !listed : !entry.isDirectory();
    }
    if (taken) {
      throw new Error(
        `Cannot discard ${file}: something new has taken its place, which restoring would delete.`,
      );
    }
  }
}

/** Run git in the project folder and answer what it printed. */
type Git = (args: string[]) => Promise<string>;

/** A staged rename: the old name, and the content the new one was staged with. */
interface Rename {
  from: string;
  /** The staged blob's id. */
  blob: string;
  /** The same blob and mode as the commit's: git's own score ignores the order of lines. */
  exact: boolean;
}

/** The renames in the stage, by new name. */
async function stagedRenames(git: Git): Promise<Map<string, Rename>> {
  const out = await git([
    "diff",
    "--cached",
    "--raw",
    "--no-abbrev",
    "-z",
    "--find-renames",
    "--relative",
    "--diff-filter=R",
  ]);
  const records = out.split("\0");
  const renames = new Map<string, Rename>();
  for (let index = 0; index + 2 < records.length; index += 3) {
    // SAFETY: the loop condition leaves a whole `meta, old, new` record at `index`.
    const [meta, from, to] = records.slice(index, index + 3) as [string, string, string];
    // `:<old mode> <new mode> <old blob> <new blob> R<score>`
    const [oldMode, newMode, oldBlob, blob = ""] = meta.slice(1).split(" ");
    renames.set(to, { blob, exact: oldBlob === blob && oldMode === newMode, from });
  }
  return renames;
}

/**
 * Put files back as the last commit has them. A renamed file comes back under its old name. Its new
 * file is removed only when it holds exactly what the commit held: git pairs a delete with any
 * similar new file, and a rename can be edited afterwards, so a file that differs is kept.
 *
 * @param root - The project folder the paths are relative to.
 * @param files - The paths to restore; a renamed file is named by its new path.
 * @param git - Runs git in that folder.
 */
export async function restoreFromHead(
  root: string,
  files: readonly string[],
  git: Git,
): Promise<void> {
  const renames = await stagedRenames(git);
  const restore: string[] = [];
  const remove: string[] = [];
  for (const file of files) {
    const rename = renames.get(file);
    if (!rename) {
      restore.push(file);
      continue;
    }
    const now = lstatSync(join(root, file), { throwIfNoEntry: false });
    // What is on disk is compared by blob id too, after the filters that staging would apply. The id
    // Says nothing of the mode, so git must also see no unstaged change, such as a new `+x`
    const held = now ? await git(["hash-object", "--", file]) : rename.blob;
    const unchanged =
      rename.exact &&
      held.trim() === rename.blob &&
      (!now || (await git(["--literal-pathspecs", "diff", "--name-only", "--", file])) === "");
    const old = lstatSync(join(root, rename.from), { throwIfNoEntry: false });
    // Where names ignore case, a change of case finds the new file itself under the old name.
    const itself = old && now && old.dev === now.dev && old.ino === now.ino;
    if (old && !(unchanged && itself)) {
      throw new Error(
        `Cannot discard ${file}: something is at ${rename.from}, which restoring would replace.`,
      );
    }
    restore.push(rename.from);
    if (unchanged) {
      remove.push(file);
    }
  }
  assertRestoreKeepsOtherFiles(root, restore, await git(["ls-files", "-z"]));
  if (remove.length > 0) {
    await git(["--literal-pathspecs", "rm", "-q", "-f", "--", ...remove]);
  }
  // From the last commit, not the index: Review changes stages every change it shows.
  // Literal: a route file such as `[slug].json` is a name, not a pattern.
  await git(["--literal-pathspecs", "checkout", "HEAD", "--", ...restore]);
}
