/**
 * Git-restore.ts — the guard both git backends run before restoring files from the last commit
 *
 * @license MIT
 */

import { lstatSync } from "node:fs";
import { join } from "node:path";

/**
 * Refuse a restore that would delete something else: a file that now stands where one of the path's
 * folders was, or a folder that now stands where the file was.
 *
 * @param root - The project folder the paths are relative to.
 * @param files - The paths about to be restored.
 */
export function assertRestoreKeepsOtherFiles(root: string, files: readonly string[]): void {
  for (const file of files) {
    const parts = file.split("/");
    for (let depth = 1; depth <= parts.length; depth += 1) {
      const entry = lstatSync(join(root, ...parts.slice(0, depth)), { throwIfNoEntry: false });
      if (!entry) {
        break;
      }
      if (entry.isDirectory() === (depth === parts.length)) {
        throw new Error(
          `Cannot discard ${file}: something new has taken its place, which restoring would delete.`,
        );
      }
    }
  }
}
