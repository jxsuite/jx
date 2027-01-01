/**
 * The Problem a failed sync on open leaves ("The project could not be synced with its remote"), and
 * what takes it down: a plain push or a pull of the branch that failed. Its own module because both
 * the open path and source control need it.
 *
 * @docs studio/publish/source-control
 */

import { getPlatform } from "../platform";
import { clearProblems } from "../services/notify";
import { projectState } from "../store";

/** One per project and branch: publishing some other branch says nothing about this one. */
export function syncProblemKey(root: string, branch: string): string {
  return `project.sync:${root}:${branch}`;
}

/** The sync this key names got through, so its Problem is over. */
export function clearSyncProblem(key: string): void {
  clearProblems((record) => record.key === key);
}

/**
 * Note which project and branch are checked out, before a push or a pull: the author can open
 * another project or switch branches while it runs, and neither of those is what got through.
 *
 * @returns What to call once it has got through.
 */
export async function noteSyncBranch(): Promise<() => void> {
  const root = projectState?.projectRoot ?? "";
  let key = "";
  try {
    const { branch } = await getPlatform().gitStatus();
    key = syncProblemKey(root, branch);
  } catch {
    // Intentionally ignored: with no branch read nothing is cleared, and the next one asks again.
  }
  return () => clearSyncProblem(key);
}
