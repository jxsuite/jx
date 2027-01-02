/**
 * Which branches **Switch** offers, what switching to one does, and the remote a first push goes to
 * when no setting names one — shared by every backend that runs git itself, so the desktop and the
 * dev server say the same thing.
 *
 * @docs studio/publish/source-control
 */

import type { GitRunner } from "./git-scope.ts";

/** A branch a remote holds, under the remote's own name and the branch's own. */
interface RemoteBranch {
  branch: string;
  remote: string;
}

const lines = (out: string) =>
  out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * The only remote, whatever its name, as git itself picks it; `origin` when there are none or
 * several.
 */
export async function defaultRemote(run: GitRunner): Promise<string> {
  const [only, ...others] = lines(await run(["remote"]));
  return only !== undefined && others.length === 0 ? only : "origin";
}

async function localBranches(run: GitRunner): Promise<string[]> {
  // `lstrip=2`, not `short`, which says `heads/x` when a tag is also called `x`.
  return lines(await run(["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]));
}

/** Every remote's branches, split by the real remote names: a remote may hold a slash. */
async function remoteBranches(run: GitRunner): Promise<RemoteBranch[]> {
  const remotes = lines(await run(["remote"]));
  // Longest first, so `team/x` claims its refs before `team` does.
  remotes.sort((a, b) => b.length - a.length);
  const refs = lines(await run(["for-each-ref", "--format=%(refname)", "refs/remotes"]));
  return refs.flatMap((ref) => {
    const remote = remotes.find((name) => ref.startsWith(`refs/remotes/${name}/`));
    const branch = remote === undefined ? "" : ref.slice(`refs/remotes/${remote}/`.length);
    // A remote's own `HEAD` is a pointer, not a branch.
    return remote === undefined || branch === "HEAD" ? [] : [{ branch, remote }];
  });
}

/**
 * The local branches, then each branch that exists only on a remote, by the name a local branch of
 * it would take. `origin/x` itself is never offered: checking it out detaches HEAD.
 */
export async function listBranches(run: GitRunner): Promise<string[]> {
  const local = await localBranches(run);
  const remote = await remoteBranches(run);
  return [...new Set([...local, ...remote.map((entry) => entry.branch)])];
}

/**
 * Switch to `branch`, creating a local branch that tracks the remote one when only a remote has it.
 * `origin` wins when several remotes do, else the first by name.
 */
export async function switchBranch(run: GitRunner, branch: string): Promise<void> {
  // Git would read it as an option, and `checkout -f` discards the working tree's changes.
  if (branch.startsWith("-")) {
    throw new Error(`Not a branch name: "${branch}"`);
  }
  const local = await localBranches(run);
  if (local.includes(branch)) {
    await run(["checkout", branch, "--"]);
    return;
  }
  const all = await remoteBranches(run);
  const holders = all
    .filter((entry) => entry.branch === branch)
    .map((entry) => entry.remote)
    .toSorted();
  const remote = holders.includes("origin") ? "origin" : holders[0];
  if (remote === undefined) {
    throw new Error(`No branch named "${branch}"`);
  }
  await run(["checkout", "-b", branch, "--track", `refs/remotes/${remote}/${branch}`, "--"]);
}
