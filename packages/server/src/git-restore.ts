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
