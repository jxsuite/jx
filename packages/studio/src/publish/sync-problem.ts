/**
 * The Problem a failed sync on open leaves ("The project could not be synced with its remote"), and
 * what takes it down: a plain push or a pull that leaves the branch that failed level with its
 * remote. Its own module because both the open path and source control need it.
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
function clearSyncProblem(key: string): void {
  clearProblems((record) => record.key === key);
}

/** The checked-out branch of the open project, and how far behind its remote the status has it. */
async function readCheckedOut(): Promise<{ behind: number; key: string } | null> {
  const root = projectState?.projectRoot ?? "";
  try {
    const { behind, branch } = await getPlatform().gitStatus();
    return { behind, key: syncProblemKey(root, branch) };
  } catch {
    // With no status read nothing is cleared, and the next push or pull asks again.
    return null;
  }
}

/**
 * After a sync on open: the Problem is over only if the branch it names is still the one checked
 * out, and level with its remote. A branch switched to meanwhile may be the one the pull ran on.
 */
export async function clearSyncProblemIfLevel(key: string): Promise<void> {
  const now = await readCheckedOut();
  if (now?.key === key && now.behind === 0) {
    clearSyncProblem(key);
  }
}

/**
 * Note which project and branch are checked out, before a push or a pull: the author can open
 * another project or switch branches while it runs, and neither of those is what got through.
 *
 * @returns What to call once it has got through. A push with nothing to send can succeed and leave
 *   the branch behind, so this reads the status again and keeps the Problem unless it is level.
 */
export async function noteSyncBranch(): Promise<() => Promise<void>> {
  const noted = await readCheckedOut();
  return async () => {
    const now = noted && (await readCheckedOut());
    if (!noted || !now) {
      return;
    }
    // Elsewhere by now, the status says nothing about the noted branch: go by what it said before.
    const behind = now.key === noted.key ? now.behind : noted.behind;
    if (behind === 0) {
      clearSyncProblem(noted.key);
    }
  };
}
