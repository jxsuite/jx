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
export function syncProblemKey(branch: string): string {
  return `project.sync:${projectState?.projectRoot ?? ""}:${branch}`;
}

/** The checked out branch was just pushed or pulled, so a failed sync of it is over. */
export async function clearSyncProblem(): Promise<void> {
  try {
    const { branch } = await getPlatform().gitStatus();
    const key = syncProblemKey(branch);
    clearProblems((record) => record.key === key);
  } catch {
    // Intentionally ignored: the Problem stays listed, and the next push or pull asks again.
  }
}
