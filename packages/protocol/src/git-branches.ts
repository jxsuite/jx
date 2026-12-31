/**
 * Which branches **Switch** offers, and what switching to one does — shared by every backend that
 * runs git itself, so the desktop and the dev server say the same thing.
 */

import type { GitRunner } from "./git-scope.ts";

/**
 * The local branches, then each branch that exists only on a remote, by the name a local branch of
 * it would take. `origin/x` itself is never offered: checking it out detaches HEAD.
 */
export async function listBranches(run: GitRunner): Promise<string[]> {
  const local = await run(["branch", "--format=%(refname:short)"]);
  // `lstrip=3` drops `refs/remotes/<remote>`; a remote's own `HEAD` is a pointer, not a branch.
  const remote = await run(["for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes"]);
  const names = `${local}\n${remote}`.split("\n").map((name) => name.trim());
  return [...new Set(names)].filter((name) => name !== "" && name !== "HEAD");
}

/**
 * Switch to `branch`, creating a local branch that tracks the remote one when only the remote has
 * it. `origin` wins when several remotes do.
 */
export async function switchBranch(run: GitRunner, branch: string): Promise<void> {
  await run(["-c", "checkout.defaultRemote=origin", "checkout", "--guess", branch, "--"]);
}
