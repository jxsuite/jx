/**
 * One-per-file.ts — the git status as a list of changed files
 *
 * @license MIT
 */

import type { GitFileStatus } from "../types";

/**
 * One row per file. The status lists a file included and then changed again twice, once for what is
 * staged and once for what came after. It stays one change, told as what publishing would do: a
 * delete if the file is now gone, an edit if a deleted one was written again, and nothing if a new
 * one was removed.
 */
export function onePerFile(files: readonly GitFileStatus[]): GitFileStatus[] {
  const byPath = new Map<string, GitFileStatus[]>();
  for (const file of files) {
    byPath.set(file.path, [...(byPath.get(file.path) ?? []), file]);
  }
  return [...byPath.values()].flatMap((rows) => {
    const staged = rows.find((row) => row.staged);
    const later = rows.find((row) => !row.staged);
    if (!staged || !later) {
      return rows.slice(0, 1);
    }
    if (later.status === "D") {
      return staged.status === "A" ? [] : [{ ...staged, status: "D" }];
    }
    return [staged.status === "D" ? { ...staged, status: "M" } : staged];
  });
}
