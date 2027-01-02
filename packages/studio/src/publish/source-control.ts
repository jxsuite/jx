/// <reference lib="dom" />
/**
 * Source control: what git is asked, in what order, and what each verb does before it runs.
 *
 * This is the flow the Publish workspace owns (studio.md §5.5, §22.8). It used to be the Source
 * Control Navigator panel's own module, and the panel's buttons were the only door to most of it;
 * the panel is gone, and its verbs live here so that Review changes, Branches, the quick publish
 * dialog, the palette and the deploy checklist all run ONE list of them (`studio-ui-guidelines.md`
 * §12.5). Nothing here draws: `publish/publish-workspace.ts` projects `shell.git` into its surface,
 * and every write lands on that one hoisted record.
 *
 * Three rules worth knowing before editing it.
 *
 * **Every verb ends in a refresh.** {@link gitAction} runs the platform call under one loading and
 * error contract and re-reads the status after it, because a commit, a discard or a checkout moves
 * the working tree and the count on the Publish tab is read from the status.
 *
 * **A comparison follows the working tree.** A comparison is two texts read once, so a save or a
 * commit does not reach it on its own; {@link refreshGitStatus} and {@link noteFileSaved} bump
 * `shell.git.rev` (which re-issues a Diff lens's read) and re-read the one comparison
 * {@link openFileComparison} opened (§21.5).
 *
 * **The platform's git semantics decide the copy, not an assumption.** On a host whose commits land
 * on the remote and whose branches are sessions (`StudioPlatform.gitHosted`, the cloud), a checkout
 * reloads the window, so {@link checkoutBranch} asks first.
 *
 * @docs studio/publish/source-control
 */

import { onePerFile } from "./one-per-file";
import { errorMessage } from "@jxsuite/schema/parse";
import { isFunction } from "@jxsuite/schema/guards";
import type { GitDiffState, GitFileStatus, GitStatusResult, StudioPlatform } from "../types";
import { getPlatform, hasPlatform } from "../platform";
import { now } from "../services/clock";
import { PAGES_COLLECTION, collectionKeyOfPath } from "../content/content-collections";
import { MEDIA_EXTENSIONS, extensionOf } from "../files/media-types";
import { projectState } from "../store";
import { shell } from "../shell";
import { DISK_COMPARISON_STATUS } from "../panels/git-diff-open";
import type { GitLogEntry } from "../shell";
import { showConfirmDialog, showPromptDialog } from "../ui/layers";
import {
  GIT_REFRESH_DEBOUNCE,
  POLL_GIT,
  POLL_REMOTE,
  REMOTE_FOCUS_THROTTLE,
  REMOTE_RETRY_DELAY,
} from "../ui/timing";
import { notify } from "../services/notify";
import { authenticateGithub } from "../github/github-auth";
import { createGithubRepository } from "../github/github-publish";
import { pullWithPackageSync } from "../packages/pull-package-sync";
import {
  clearRefusedPush,
  offerBranchForRefusedPush,
  restateRefusedPush,
} from "./protected-branch";
import { noteSyncBranch } from "./sync-problem";
import type { AnyCommand, CommandRegistry } from "../commands/registry";
import {
  argsSchema,
  derivedEnumProperty,
  optionalStringArg,
  stringArg,
  stringProperty,
} from "../commands/command-args";
import type { CommandArgValues } from "../commands/command-args";

// ─── Reading the repository ───────────────────────────────────────────────────

/**
 * Read the status, then the branch list when the status says there is a repository.
 *
 * In that order, not in parallel. Outside a repository of its own the branch route refuses (`409
 * conflict`, studio.md §22.8), and asked alongside the status it did so on every refresh: a failed
 * request in the console each time for a project that cannot have branches. A failure of either
 * read is the workspace's error line; a failed status still leaves the refresh to bump the
 * revision, because nothing about the tree is known to be unchanged.
 */
async function readStatusAndBranches(current: () => boolean): Promise<void> {
  const plat = getPlatform();
  const { git } = shell;
  let status;
  try {
    status = await plat.gitStatus();
  } catch (error) {
    if (current()) {
      git.error = errorMessage(error);
    }
    return;
  }
  if (!current()) {
    return;
  }
  setStatus(status);
  if (!status.isRepo) {
    git.branches = null;
    return;
  }
  try {
    const branches = await plat.gitBranches();
    if (current()) {
      git.branches = branches;
    }
  } catch (error) {
    if (current()) {
      git.error = errorMessage(error);
    }
  }
}

/**
 * Draw a status just read, and forget the shown changes it no longer lists ({@link _shown}).
 *
 * Here, at the write, because a commit empties the change list and Review changes leaves the stage
 * with it: nothing on screen is left to notice that the path went.
 */
function setStatus(status: GitStatusResult): void {
  shell.git.status = status;
  const listed = new Set(status.files.map((file) => file.path));
  for (const path of _shown.paths) {
    if (!listed.has(path)) {
      _shown.paths.delete(path);
    }
  }
}

/**
 * The refresh generation. Every {@link refreshGitStatus} takes the next one, and a read writes to
 * `shell.git` only while its generation is still the latest: two reads in flight can answer in
 * either order, and the status the older one saw is older than the tree the newer one read.
 * {@link cleanupSourceControl} takes one too, so a read of the previous project lands nowhere.
 */
let _generation = 0;
/** How many {@link refreshGitStatus} calls are between their first read and their last write. */
let _inFlight = 0;
/** A refresh was asked for while one was in flight: run one more when the last one settles. */
let _trailing = false;
/** The pending {@link scheduleGitRefresh} timer. */
let _scheduleTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * How many git verbs are running ({@link withGitVerb}). A verb owns `shell.git.loading` from its
 * start to its end, so a status read that overlaps it (the watcher's, a save's, a trailing one)
 * must neither clear the flag under it nor read the tree halfway through it: the flag is what keeps
 * a second Publish or Pull from starting beside the first.
 */
let _verbs = 0;
/** How many of those are in a part that is not source control being busy ({@link whileNotBusy}). */
let _idle = 0;

/**
 * Run one git verb as the owner of `shell.git.loading`.
 *
 * The flag is raised for the whole verb. A status read asked for meanwhile is deferred rather than
 * run, because every verb ends in a refresh of its own; one asked for after that refresh began is
 * run once the verb ends. A verb may lower the flag itself on the way ({@link whileNotBusy}), and
 * it is lowered here when the last verb ends with no read in flight, or when every verb still
 * running is one that had lowered it.
 *
 * @param run - The verb. Nested verbs (a refused push offering a branch) share the one ownership.
 */
export async function withGitVerb<T>(run: () => Promise<T>): Promise<T> {
  _verbs += 1;
  shell.git.loading = true;
  shell.git.error = null;
  try {
    return await run();
  } finally {
    _verbs -= 1;
    if (_verbs === 0 && _inFlight === 0) {
      shell.git.loading = false;
      if (takeTrailing()) {
        void refreshGitStatus();
      }
      /* A verb that failed may have failed because the remote moved (a refused push), and Pull
         Updates should be on screen with the error rather than at the next background fetch. */
      if (verbFailed()) {
        void checkRemote();
      }
    } else if (_verbs > 0 && _verbs === _idle && _inFlight === 0) {
      // A verb run beside a deploy hands the flag back as the deploy left it.
      shell.git.loading = false;
    }
  }
}

/**
 * Run the part of a verb that is not source control being busy, which is a deploy: the flag is down
 * for it, and a verb started meanwhile raises it only for as long as that verb runs.
 */
export async function whileNotBusy<T>(run: () => Promise<T>): Promise<T> {
  _idle += 1;
  shell.git.loading = false;
  try {
    return await run();
  } finally {
    _idle -= 1;
  }
}

/** Whether the error line holds a failure. A call, so the answer is read when asked. */
function verbFailed(): boolean {
  return Boolean(shell.git.error);
}

/** Re-read the status and the branch list, then every comparison that depends on them. */
export async function refreshGitStatus(): Promise<void> {
  if (!projectState) {
    return;
  }
  _generation += 1;
  const generation = _generation;
  const current = () => generation === _generation;
  const { git } = shell;
  git.loading = true;
  git.error = null;
  _inFlight += 1;
  // Every change asked about before this read began is in what it reads.
  _trailing = false;
  try {
    await readStatusAndBranches(current);
    // A newer read started while this one waited: its answer is the one to draw.
    if (!current()) {
      return;
    }
    git.lastUpdated = now();
    /* THE COMPARISON FOLLOWS THE TREE. Every git verb that can move the working tree ends here —
       commit, discard, checkout, pull, fetch — and so do the watcher's batches and the poll that
       notice a change made outside Studio. Bumping the revision is what re-issues a Diff lens's
       read; the comparison this module opened is re-read below, because nothing else owns it. */
    git.rev += 1;
    await rereadOpenComparison(current);
    // The log moves with a commit, a pull or a checkout too; once it has been shown, keep it current.
    if (current() && git.logEntries !== null) {
      await fetchGitLog();
    }
  } catch (error) {
    if (current()) {
      git.error = errorMessage(error);
    }
  } finally {
    _inFlight -= 1;
    /* The latest read clears the flag; a superseded one leaves it to the read that superseded it.
       While a verb runs the flag is the verb's, and the verb lowers it ({@link withGitVerb}). */
    if (_verbs === _idle && (current() || _inFlight === 0)) {
      git.loading = false;
    }
    if (_verbs === 0 && _inFlight === 0 && takeTrailing()) {
      void refreshGitStatus();
    }
  }
}

/** Whether a trailing read was armed, disarming it. A call, so the answer is read when asked. */
function takeTrailing(): boolean {
  const armed = _trailing;
  _trailing = false;
  return armed;
}

/**
 * Ask for a status read now, without stacking reads.
 *
 * A read already in flight may have read the tree before the change that asks for this one, so it
 * is not enough to wait for it: one trailing read is armed and runs when it settles, however many
 * requests arrive meanwhile. While a verb runs ({@link withGitVerb}) nothing is read: the verb ends
 * in its own refresh, which clears the request if it began after it, and a request that came later
 * still is run when the verb ends.
 */
export function requestGitRefresh(): void {
  if (!projectState) {
    return;
  }
  if (_inFlight > 0 || _verbs > 0) {
    _trailing = true;
    return;
  }
  // Held by a flow that ends in its own refresh, which will see the change.
  if (shell.git.loading) {
    return;
  }
  void refreshGitStatus();
}

/**
 * Ask for a status read once the tree has been quiet for {@link GIT_REFRESH_DEBOUNCE}.
 *
 * The file watcher calls this for every batch it delivers, Studio's own writes included (a write
 * Studio made changes the status exactly as much as anyone else's), and for the host's
 * `gitChanged`. A burst (a starter scaffolded, a checkout, a formatter run) is many batches and one
 * read.
 */
export function scheduleGitRefresh(): void {
  if (_scheduleTimer) {
    clearTimeout(_scheduleTimer);
  }
  _scheduleTimer = setTimeout(() => {
    _scheduleTimer = null;
    requestGitRefresh();
  }, GIT_REFRESH_DEBOUNCE);
}

/**
 * Re-read the comparison {@link openFileComparison} has open, against the status just fetched.
 *
 * A file that is no longer changed loses its comparison rather than keeping a stale one: the stage
 * then draws "Nothing to compare", which is the truth and is what the author's own commit just made
 * true. A read that fails leaves the previous comparison up: a momentary git error is not a reason
 * to blank a review someone is in the middle of.
 */
async function rereadOpenComparison(current: () => boolean): Promise<void> {
  const state = shell.git.diffState;
  // A comparison with the copy on disk is not one against `HEAD`, and a status says nothing of it.
  if (!state || state.fileStatus === DISK_COMPARISON_STATUS) {
    return;
  }
  const change = onePerFile(shell.git.status?.files ?? []).find(
    (file) => file.path === state.filePath,
  );
  if (!change || !isDiffableStatus(change.status)) {
    shell.git.diffState = null;
    return;
  }
  try {
    const next = await readGitDiff(state.filePath, change.status);
    if (current()) {
      shell.git.diffState = next;
    }
  } catch {
    // Intentionally ignored: the comparison on screen is still the last one that read cleanly.
  }
}

/**
 * Re-read an open comparison because THIS file was just saved.
 *
 * Separate from the git-status path, and deliberately: the status the comparison was opened with is
 * the right one to re-read against, because the file has not changed its relationship to HEAD by
 * being written, only its contents.
 *
 * @param {string | null} path - The project-relative path just written.
 */
export async function noteFileSaved(path: string | null): Promise<void> {
  shell.git.rev += 1;
  /* The count of unpublished changes is drawn on the Publish workspace tab in every workspace, and
     the poll only runs while Publish is showing, so a save re-reads the status itself. A read in
     flight may predate the write, so it arms one more rather than being trusted. Not awaited: the
     comparison below does not depend on it. */
  requestGitRefresh();
  const state = shell.git.diffState;
  if (!path || state?.filePath !== path) {
    return;
  }
  if (state.fileStatus === DISK_COMPARISON_STATUS) {
    // The save chose between the two, so the comparison is over.
    shell.git.diffState = null;
    return;
  }
  try {
    shell.git.diffState = await readGitDiff(path, state.fileStatus);
  } catch {
    // Intentionally ignored: see rereadOpenComparison.
  }
}

/** Fetch the recent commits. A failure is the workspace's one error line, like any verb's. */
export async function fetchGitLog(): Promise<void> {
  try {
    shell.git.logEntries = await getPlatform().gitLog(30);
  } catch (error) {
    shell.git.error = errorMessage(error);
  }
}

// ─── Cloning ─────────────────────────────────────────────────────────────────

/**
 * Show a dialog to clone a git repository, then open what it cloned.
 *
 * @param {{ openRecentProject: (root: string) => Promise<void> }} ctx
 */
export async function cloneRepository(ctx: {
  openRecentProject: (root: string) => Promise<void>;
}): Promise<void> {
  const platform = getPlatform();
  if (!platform.gitClone) {
    notify.warn("Cloning is not supported on this platform.", { source: "Source Control" });
    return;
  }
  const url = await showPromptDialog("Clone Git Repository", {
    confirmLabel: "Clone",
    message: "Repository URL",
    placeholder: "https://github.com/user/repo.git",
    validate: (v) => (v.trim() ? "" : "Enter a repository URL."),
  });
  if (!url) {
    return;
  }
  try {
    notify.info("Cloning repository…", { key: "git.clone", source: "Source Control" });
    const result = await platform.gitClone(url);
    if (result.root) {
      notify.success("Clone complete.", { key: "git.clone" });
      await ctx.openRecentProject(result.root);
    }
  } catch (error) {
    notify.error("Could not clone the repository.", {
      detail: errorMessage(error),
      key: "git.clone",
      source: "Source Control",
    });
  }
}

/**
 * Whether commits on this host land on the remote and a branch is a session of its own (the cloud).
 * Asked by every verb whose consequence differs: a checkout there reloads the window.
 */
export function platformHostsGit(): boolean {
  return hasPlatform() && getPlatform().gitHosted === true;
}

/** Whether this host can open a pull request (`StudioPlatform.createPullRequest`). */
export function platformOpensPullRequests(): boolean {
  return hasPlatform() && isFunction(getPlatform().createPullRequest);
}

// ─── Comparisons ─────────────────────────────────────────────────────────────

/** The statuses a comparison can be built for. `R` is absent: see {@link isDiffableStatus}. */
export const DIFFABLE_STATUSES = new Set(["M", "A", "U", "D"]);

/**
 * Whether this file's change can be opened as a comparison at all.
 *
 * `R` (renamed) is the one that cannot: `GitFileStatus` carries a single `path`, so the old name is
 * not in hand and there is nothing to compare the new one against. Better refused by name than
 * shown as a whole-file rewrite.
 */
export function isDiffableStatus(fileStatus: string): boolean {
  return DIFFABLE_STATUSES.has(fileStatus);
}

/**
 * One file's comparison against HEAD: the committed text and the working copy.
 *
 * One definition site, because there are two callers: a changed file's **Before / after** in Review
 * changes, and `workspace/pane-derive.ts`'s Diff lens, which must not reach `shell.git.diffState`
 * (that slot holds whatever Review changes last opened, a different file, §18.4).
 *
 * Each side is read only where it exists: `M` reads both; `A` and `U` have no `HEAD` copy, so the
 * original is the empty string; `D` is the mirror, with no working copy.
 *
 * @param {string} path
 * @param {string} fileStatus
 * @returns {Promise<GitDiffState>}
 */
export async function readGitDiff(path: string, fileStatus: string): Promise<GitDiffState> {
  const plat = getPlatform();
  const inHead = fileStatus !== "A" && fileStatus !== "U";
  const onDisk = fileStatus !== "D";
  const [originalContent, currentContent] = await Promise.all([
    inHead ? plat.gitShow({ path, ref: "HEAD" }) : Promise.resolve(""),
    onDisk ? plat.readFile(path) : Promise.resolve(""),
  ]);
  return { currentContent, filePath: path, fileStatus, originalContent };
}

/**
 * The Diff lens's reader: {@link readGitDiff}, with a failure the PANE can state.
 *
 * @param {string} path
 * @param {string} fileStatus
 * @returns {Promise<GitDiffState | null>}
 */
export async function loadDiffForLens(
  path: string,
  fileStatus: string,
): Promise<GitDiffState | null> {
  try {
    return await readGitDiff(path, fileStatus);
  } catch (error) {
    // Reported where it can be acted on (the pane says so) rather than as a toast over a document
    // The author did not ask about.
    console.warn("loadDiffForLens:", errorMessage(error));
    return null;
  }
}

/** What the bootstrap injects: the clone flow, which needs `openRecentProject`. */
export interface SourceControlDeps {
  cloneRepository?: () => void;
}

let _deps: SourceControlDeps = {};

/** Hand the flow what the bootstrap owns. Replaces whatever was injected before. */
export function setSourceControlDeps(deps: SourceControlDeps): void {
  _deps = deps;
}

/** Run the injected clone flow. A no-op before the bootstrap has injected one. */
export function runCloneRepository(): void {
  _deps.cloneRepository?.();
}

/**
 * Why this path cannot be discarded, or `""` where it can. The last commit does not hold an
 * untracked file, a newly staged one or a copy. A rename's new name goes back to the old one where
 * the status carries it. And where a new file has taken a folder's place, or the reverse, restoring
 * the old one would delete the new.
 */
export function discardRefusal(path: string): string {
  const unsaved = (shell.git.status?.files ?? []).filter(
    (file: GitFileStatus) =>
      ["U", "A", "R", "C"].includes(file.status) &&
      !(file.status === "R" && file.from !== undefined && file.path === path),
  );
  const own = unsaved.find((file) => file.path === path);
  if (own) {
    return own.status === "U" || own.status === "A"
      ? "A new file has no saved version to go back to"
      : "A renamed or copied file has no saved version to go back to";
  }
  const inItsPlace = unsaved.some(
    (file) => file.path.startsWith(`${path}/`) || path.startsWith(`${file.path}/`),
  );
  return inItsPlace ? "Restoring this would delete the new file in its place" : "";
}

/** Whether discarding this path has something to go back to and costs nothing else. */
export function canDiscard(path: string): boolean {
  return discardRefusal(path) === "";
}

// ─── Verbs ───────────────────────────────────────────────────────────────────

/**
 * Run one platform git verb under the one loading/error contract, then re-read the status.
 *
 * @param run - Calls the verb on the platform it is handed.
 * @returns Whether the action succeeded; its failure is already on screen.
 */
export async function gitAction(run: (plat: StudioPlatform) => Promise<void>): Promise<boolean> {
  const plat = getPlatform();
  return withGitVerb(async () => {
    try {
      await run(plat);
      await refreshGitStatus();
      return true;
    } catch (error) {
      shell.git.error = errorMessage(error);
      return false;
    }
  });
}

/**
 * Start tracking this project with git.
 *
 * A function rather than an inline click handler because it is a command ({@link
 * sourceControlCommands}), the first step of the deploy checklist and a button in Review changes,
 * and three copies of the same three lines is how they come to disagree about what the verb does.
 */
export async function initRepository(): Promise<void> {
  try {
    notify.info("Initializing repository…", { key: "git.init" });
    await getPlatform().gitInit();
    notify.success("Repository initialized.", { key: "git.init" });
  } catch (error) {
    notify.error("Could not initialize the repository.", {
      action: "git.init",
      detail: errorMessage(error),
      key: "git.init",
      source: "Source Control",
    });
    return;
  }
  await refreshGitStatus();
}

/**
 * Push the current branch. Same loading/error contract as every other verb, except for the one
 * refusal that has a way on: a branch the remote's rules protect, where the commit is offered a
 * branch of its own and a pull request instead (`protected-branch.ts`).
 */
export async function pushCurrentBranch(): Promise<void> {
  const plat = getPlatform();
  await withGitVerb(async () => {
    try {
      const synced = await noteSyncBranch();
      await plat.gitPush();
      clearRefusedPush();
      await synced();
      await refreshGitStatus();
    } catch (error) {
      shell.git.loading = false;
      const message = errorMessage(error);
      // What stopped the commit last: the new branch's push error, where one was tried.
      let stopped = message;
      const moved = await offerBranchForRefusedPush(message, {
        failed: (reason) => {
          stopped = reason;
        },
        refresh: refreshGitStatus,
      });
      if (moved === null) {
        shell.git.error = message;
        restateRefusedPush(message, "git.push");
      } else if (!moved) {
        restateRefusedPush(stopped);
      }
    }
  });
}

/** Fetch from the remote. */
export async function fetchRemote(): Promise<void> {
  await gitAction((plat) => plat.gitFetch());
}

/**
 * Check for updates: fetch from the remote and read the status, or only read the status when there
 * is no remote to fetch from. A check that only re-read the local tree would miss what the remote
 * has.
 */
export async function checkForUpdates(): Promise<void> {
  await (shell.git.status?.remotes.length ? fetchRemote() : refreshGitStatus());
}

/**
 * Pull through the package-aware orchestrator, under the same contract as {@link gitAction}.
 *
 * Reported as a notification as well as on `shell.git.error`, because the Command Bar's button runs
 * this from workspaces that draw no error line.
 */
export async function pullRemote(): Promise<void> {
  if (shell.git.pulling) {
    return;
  }
  shell.git.pulling = true;
  try {
    // Two git processes updating the same remote refs at once is a lock error.
    await _checking;
    await withGitVerb(async () => {
      try {
        const synced = await noteSyncBranch();
        await pullWithPackageSync();
        await synced();
        await refreshGitStatus();
        notify.success("Pulled the latest changes.", { key: "git.pull" });
      } catch (error) {
        shell.git.error = errorMessage(error);
        notify.error("Could not pull the latest changes.", {
          action: "git.pull",
          detail: errorMessage(error),
          key: "git.pull",
          source: "Source Control",
        });
      }
    });
  } finally {
    shell.git.pulling = false;
  }
}

/** Create the GitHub repository for this project, named after it. */
export async function createRepository(): Promise<void> {
  await createGithubRepository({ projectName: projectState?.name || "my-project" });
}

/**
 * Sign in to GitHub, or report why it could not.
 *
 * The report belongs to `github/github-auth.ts`: this only says what a SUCCESS was, which that
 * module cannot, because it is also called mid-flow by "Create GitHub Repository".
 */
export async function signInToGithub(): Promise<void> {
  const signedIn = await authenticateGithub();
  if (signedIn) {
    notify.success("Signed in to GitHub.", { key: "github.auth" });
  }
}

/**
 * Include a file in the next publish, or leave it out: the Review changes checkbox.
 *
 * Including is staging. A file is included exactly when the index holds it, so the checkbox reads
 * the status and never a second record of the choice.
 */
export async function setIncluded(path: string, included: boolean): Promise<void> {
  await gitAction((plat) => (included ? plat.gitStage([path]) : plat.gitUnstage([path])));
}

/** Include every changed file, or leave every one out. */
export async function setAllIncluded(included: boolean): Promise<void> {
  const paths = (shell.git.status?.files ?? [])
    .filter((file: GitFileStatus) => Boolean(file.staged) !== included)
    .map((file: GitFileStatus) => file.path);
  if (paths.length === 0) {
    return;
  }
  await gitAction((plat) => (included ? plat.gitStage(paths) : plat.gitUnstage(paths)));
}

/**
 * The changed paths Review changes has already shown, for the project it showed them in.
 *
 * Module state rather than a field of `shell.git`: it is read and written from inside an effect,
 * and it says nothing anybody draws. A path leaves it when it is committed ({@link noteCommitted})
 * or leaves the status (discarded, or committed outside Studio), so its next change is new again.
 */
interface ShownChanges {
  /** The project the paths belong to (`projectState.projectRoot`). */
  root: string;
  paths: Set<string>;
}

let _shown: ShownChanges = { paths: new Set(), root: "" };

/**
 * A commit landed with `paths` in it. Each is done with, so its next change is new, one saved while
 * the commit ran included. They leave the drawn status before it is read again, so a read that
 * fails cannot leave them there to be marked shown a second time.
 */
export async function noteCommitted(paths: readonly string[]): Promise<void> {
  const { status } = shell.git;
  if (status) {
    setStatus({ ...status, files: status.files.filter((file) => !paths.includes(file.path)) });
  }
  await refreshGitStatus();
}

/**
 * The changes Review changes has not shown before and git does not have staged: what an untouched
 * change set includes by default. Marks every listed path as shown, so a file the author then
 * leaves out stays out.
 */
export function unshownUnstagedChanges(): string[] {
  const root = projectState?.projectRoot ?? "";
  if (_shown.root !== root) {
    _shown = { paths: new Set(), root };
  }
  const files = shell.git.status?.files ?? [];
  const fresh = files.filter((file) => !_shown.paths.has(file.path));
  for (const file of fresh) {
    _shown.paths.add(file.path);
  }
  return fresh.filter((file) => !file.staged).map((file) => file.path);
}

/**
 * Include the changes Review changes is showing for the first time.
 *
 * Included means staged, so a change set nobody has curated opens with every change included, as
 * the quick dialog publishes it, rather than "0 of 5 included" with the primary button refused. A
 * read in flight is waited out (the effect calling this re-runs when it settles), so a path is
 * never marked shown against a status that is about to change.
 */
export async function includeNewChanges(): Promise<void> {
  if (shell.git.loading || !shell.git.status?.isRepo) {
    return;
  }
  const paths = unshownUnstagedChanges();
  if (paths.length > 0) {
    await gitAction((plat) => plat.gitStage(paths));
  }
}

/** Discard one file's changes, once the reader has said so, where {@link canDiscard} allows it. */
export async function discardFile(path: string): Promise<void> {
  if (!canDiscard(path)) {
    return;
  }
  const from = shell.git.status?.files.find((file) => file.path === path && file.from)?.from;
  const question = from
    ? `Restore ${from}? ${path} is removed if nothing in it changed, and kept otherwise.`
    : `Discard changes to ${path}?`;
  const confirmed = await showConfirmDialog("Discard Changes", question, {
    confirmLabel: "Discard",
    destructive: true,
  });
  if (!confirmed) {
    return;
  }
  await gitAction((plat) => plat.gitDiscard([path]));
}

/**
 * Create (and check out) a branch from the current one, named by `given` or, without one, by
 * asking.
 */
export async function createBranch(given?: string): Promise<void> {
  const { branches, status } = shell.git;
  const name =
    given ??
    (await showPromptDialog("New Branch", {
      confirmLabel: "Create",
      message: `Branching from ${branches?.current || status?.branch || "the current branch"}.`,
      placeholder: "feature/my-change",
      validate: (v) => (v.trim() ? "" : "Enter a branch name."),
    }));
  if (name) {
    // Git refuses a space in a branch name, and a person naming a branch types words.
    await gitAction((plat) => plat.gitCreateBranch(name.trim().replaceAll(/\s+/gu, "-")));
  }
}

/**
 * Check a branch out.
 *
 * On a host where a branch is a session (the cloud), a checkout is a page load into that branch's
 * session, so the author is asked first: nothing about the word "Switch" says the window will
 * reload.
 */
export async function checkoutBranch(name: string): Promise<void> {
  if (name === shell.git.branches?.current) {
    return;
  }
  if (platformHostsGit()) {
    const confirmed = await showConfirmDialog(
      "Switch Branch",
      `Each branch opens in its own session, so switching to ${name} reloads Studio on that branch.`,
      { confirmLabel: "Switch and reload" },
    );
    if (!confirmed) {
      return;
    }
  }
  await gitAction((plat) => plat.gitCheckout(name));
}

// ─── Change rows, grouped ────────────────────────────────────────────────────

/** The project folders a change is filed under by name, after the content collections. */
const FOLDER_GROUPS: readonly (readonly [folder: string, name: string])[] = [
  ["components", "Components"],
  ["layouts", "Layouts"],
  ["styles", "Styles"],
];

/** The group key of a change: a collection's key, `folder:<name>`, `media` or `other`. */
export function changeGroupKey(path: string): string {
  const collection = collectionKeyOfPath(path);
  if (collection !== null) {
    return collection;
  }
  const [top] = path.split("/");
  // A page directory's private part (`pages/_partials/…`) is no route, but it is still the pages.
  if (top === "pages") {
    return PAGES_COLLECTION;
  }
  if (FOLDER_GROUPS.some(([folder]) => folder === top)) {
    return `folder:${top}`;
  }
  return MEDIA_EXTENSIONS.has(extensionOf(path)) ? "media" : "other";
}

/** One commit, as the log draws it. */
export interface CommitRow {
  key: string;
  /** The short hash, already sliced. */
  hash: string;
  message: string;
  /** "ada · 5m ago": the author and the age, joined by the flow that knows the clock. */
  meta: string;
}

/** One log entry as a row. The clock is read here, which is why {@link relativeDate} is. */
export function commitRow(entry: GitLogEntry): CommitRow {
  return {
    hash: entry.hash.slice(0, 7),
    key: entry.hash,
    message: entry.message,
    meta: `${entry.author} · ${relativeDate(entry.date)}`,
  };
}

/**
 * An age, relative to {@link now}.
 *
 * Exported so it is testable at all: reading the wall clock inline meant "yesterday" and the
 * locale-date fallback could only be asserted against an offset from the real present.
 *
 * @param {string} iso
 */
export function relativeDate(iso: string): string {
  const d = new Date(iso);
  const diff = now() - d.getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) {
    return "just now";
  }
  if (mins < 60) {
    return `${mins}m ago`;
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  if (days < 30) {
    return `${days}d ago`;
  }
  return d.toLocaleDateString();
}

/** The moment of the last successful refresh, as the workspace prints it. */
export function lastUpdatedLabel(stamp: number | null): string {
  return stamp
    ? `Last updated ${new Date(stamp).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })}`
    : "";
}

// ─── The poll ────────────────────────────────────────────────────────────────

/**
 * The background refresh handle. The interval is infrastructure, not state: what it refreshes is on
 * `shell.git`, so opening a second project inherits nothing from the first.
 */
let _pollTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Arm the background refresh, once. Idempotent.
 *
 * A fallback, not the source of truth: the watcher's batches ({@link scheduleGitRefresh}) and saves
 * ({@link noteFileSaved}) keep the status current, and the poll catches what no event reports (a
 * commit made in a terminal touches only `.git`, which no watcher reports). It refreshes only while
 * the Publish workspace is showing and no read is in flight, because a poll that ran in every
 * workspace would spend a request every 30 seconds on a list nobody is looking at.
 */
export function armGitPoll(): void {
  if (_pollTimer) {
    return;
  }
  _pollTimer = setInterval(() => {
    if (shell.workspace === "publish" && !shell.git.loading && _verbs === 0) {
      void refreshGitStatus();
    }
  }, POLL_GIT);
}

// ─── The background fetch ────────────────────────────────────────────────────

/** The fetch in flight, which {@link pullRemote} waits out. */
let _checking: Promise<void> | null = null;
let _remoteTimer: ReturnType<typeof setInterval> | null = null;
/** Bumped by {@link cleanupSourceControl}, so a fetch for the previous project lands nowhere. */
let _project = 0;
let _lastCheck = 0;
let _retryAfter = 0;

/**
 * Fetch, and re-read the status only if the answer moved how far ahead or behind the branch is.
 *
 * Silent on purpose: nobody asked for it, so it raises no busy state, clears no error line and
 * reports no failure. A failure (offline, credentials refused) quiets it for
 * {@link REMOTE_RETRY_DELAY}.
 */
export function checkRemote(): Promise<void> {
  if (_checking) {
    return _checking;
  }
  if (!projectState || !hasPlatform() || _verbs > 0 || now() < _retryAfter) {
    return Promise.resolve();
  }
  const project = _project;
  const plat = getPlatform();
  _lastCheck = now();
  const check = async () => {
    try {
      const before = await plat.gitStatus();
      // A host may leave `remotes` out, which reads as nothing to fetch from.
      if (!before.isRepo || !Array.isArray(before.remotes) || before.remotes.length === 0) {
        return;
      }
      await plat.gitFetch();
      const after = await plat.gitStatus();
      // A verb that started meanwhile ends in a refresh of its own, which reads all of this.
      if (project !== _project || _verbs > 0) {
        return;
      }
      const drawn = shell.git.status;
      if (!drawn && !shell.git.error) {
        requestGitRefresh();
      } else if (drawn?.behind !== after.behind || drawn.ahead !== after.ahead) {
        // Written directly: a full refresh would clear the error line a refused push just wrote.
        setStatus(after);
      }
    } catch {
      _retryAfter = now() + REMOTE_RETRY_DELAY;
    }
  };
  _checking = check().finally(() => {
    _checking = null;
  });
  return _checking;
}

function windowHidden(): boolean {
  return document.visibilityState === "hidden";
}

/** Coming back to Studio is when the news is most likely and most wanted. */
function onWindowReturn(): void {
  if (!windowHidden() && now() - _lastCheck >= REMOTE_FOCUS_THROTTLE) {
    void checkRemote();
  }
}

/** Fetch now, then periodically and on return to the window. Idempotent. */
export function armRemoteWatch(): void {
  if (_remoteTimer) {
    return;
  }
  _remoteTimer = setInterval(() => {
    if (!windowHidden()) {
      void checkRemote();
    }
  }, POLL_REMOTE);
  globalThis.addEventListener("focus", onWindowReturn);
  void checkRemote();
}

/**
 * Stop the background refresh, and forget which changes Review changes has shown. Called whenever a
 * different project is opened: everything the poll refreshes belongs to ONE repository, and so does
 * every path that has been shown.
 */
export function cleanupSourceControl(): void {
  if (_pollTimer) {
    clearInterval(_pollTimer);
    _pollTimer = null;
  }
  if (_scheduleTimer) {
    clearTimeout(_scheduleTimer);
    _scheduleTimer = null;
  }
  if (_remoteTimer) {
    clearInterval(_remoteTimer);
    _remoteTimer = null;
    globalThis.removeEventListener("focus", onWindowReturn);
  }
  _project += 1;
  _lastCheck = 0;
  _retryAfter = 0;
  // A read still in flight belongs to the repository being left: its answer must land nowhere.
  _generation += 1;
  _trailing = false;
  _shown = { paths: new Set(), root: "" };
}

// ─── Commands ────────────────────────────────────────────────────────────────

/** The sentence Create and Push refuse with, and the check behind it. */
const NO_COMMIT_TO_PUSH =
  "Create GitHub Repository needs a commit to push: commit your changes first.";

/**
 * Refuse a repository with no commit, before anything is created or signed in.
 *
 * `enablement` cannot see it (the status has no field for an unborn branch) and the push that
 * follows the creation fails on one, which would leave an empty repository on the person's account.
 * The refusal is the `run` body's, the shape studio-ui-guidelines.md §12.4's corollary allows.
 */
async function refuseWithoutCommit(): Promise<void> {
  const log = await getPlatform()
    .gitLog(1)
    .catch(() => []);
  if (log.length === 0) {
    throw new RangeError(NO_COMMIT_TO_PUSH);
  }
}

/** The one precondition every record that writes the repository declares. */
const REPO_REQUIRES = "a project tracked by git";

/** The changed paths the last status read holds, filtered by `keep`. */
function changedPaths(keep: (file: GitFileStatus) => boolean): string[] {
  return (shell.git.status?.files ?? []).filter((file) => keep(file)).map((file) => file.path);
}

/** The record shape every repository writer shares: the family precondition, no assistant tool. */
function repoWriter(
  id: string,
  title: string,
  run: (args: CommandArgValues) => Promise<void>,
  extra: Partial<AnyCommand> = {},
): AnyCommand {
  return {
    category: "Source Control",
    group: "7_scm",
    id,
    level: "project",
    menus: ["palette"],
    requires: REPO_REQUIRES,
    when: (ctx) => ctx.project.open,
    enablement: (ctx) => ctx.project.isRepo,
    /* SAFETY: a stored record is `AnyCommand`, whose args are erased to `never`. The registry has
       already coerced the received record against this record's own `args` schema (`coerceArgs`),
       so what arrives is the `CommandArgValues` the schema describes. */
    run: (_ctx, args) => run(args as CommandArgValues),
    title,
    ...extra,
  };
}

/**
 * The `Source Control:` family.
 *
 * Every one of them was once reachable from exactly one place, and the fourth (signing in to
 * GitHub) from nowhere at all. Naming them gives the palette, `__jxAutomation`, the deploy
 * checklist, the Publish workspace and every `notify` Retry the same ids, which is why they are
 * kept as they are (§5.5). Committing is not a record here: Publish's primary button owns it
 * (`publishChanges`), because a commit is the first half of Send for review and Publish live.
 *
 * `git.signInToGithub` and `git.clone` are `application`-level and the rest are `project`-level,
 * and the split is the credential's and the folder's: a GitHub token is one per machine, and a
 * clone needs no project, while a branch, a remote and a push belong to one repository.
 *
 * No record carries an `aiTool`, by studio-ui-guidelines.md §12.4's third deletion rule: outside
 * the tree, irreversible, and the model has no read of the working tree or the remote to judge by.
 */
export function sourceControlCommands(): AnyCommand[] {
  return [
    {
      category: "Source Control",
      id: "git.init",
      level: "project",
      menus: ["commandbar/overflow", "palette"],
      group: "7_scm",
      requires: "an open project that git is not already tracking",
      when: (ctx) => ctx.project.open,
      // `when` already asked about the project; an `enablement` that re-asks is the same rule
      // Written twice, and the two places drift.
      enablement: (ctx) => !ctx.project.isRepo,
      run: async () => {
        await initRepository();
      },
      title: "Initialize Repository",
    },
    {
      category: "Source Control",
      id: "git.createGithubRepository",
      level: "project",
      menus: ["commandbar/overflow", "palette"],
      group: "7_scm",
      /* THE STRICTEST OF THE FAMILY, because it is the one that leaves something behind on a
         server: its flow creates the repository on GitHub BEFORE it touches the local one. Three
         refusals keep that from leaving an empty repository on the author's account: a project git
         does not track (the remote cannot be added), a repository that already has a remote (the
         add fails after the create), and, in `run`, a repository with no commit (the push fails on
         an unborn branch). */
      requires: "a project tracked by git, with no remote yet",
      when: (ctx) => ctx.project.open,
      enablement: (ctx) => ctx.project.isRepo && !ctx.git.hasRemote,
      run: async () => {
        await refuseWithoutCommit();
        await createRepository();
      },
      title: "Create GitHub Repository",
    },
    {
      category: "Source Control",
      icon: "arrow-down",
      id: "git.pull",
      level: "project",
      menus: ["commandbar/primary", "palette"],
      // Save's group, so the button lands beside Save.
      group: "1_file",
      requires: "changes to pull from the remote",
      // Absent rather than disabled: with nothing to pull there is nothing to offer.
      when: (ctx) => ctx.project.isRepo && ctx.git.behind > 0,
      run: async () => {
        await pullRemote();
      },
      title: "Pull Updates",
    },
    repoWriter(
      "git.push",
      "Push",
      async () => {
        await pushCurrentBranch();
      },
      {
        enablement: (ctx) => ctx.project.isRepo && ctx.git.hasRemote,
        menus: ["commandbar/overflow", "palette"],
        requires: "a repository with a remote",
      },
    ),
    {
      category: "Source Control",
      id: "git.signInToGithub",
      level: "application",
      menus: ["palette"],
      group: "7_scm",
      run: async () => {
        await signInToGithub();
      },
      title: "Sign In to GitHub",
    },
    {
      category: "Source Control",
      id: "git.refresh",
      level: "project",
      menus: ["palette"],
      group: "7_scm",
      // Reading the status is how a project learns it is a repository, so no `enablement`.
      requires: "an open project",
      when: (ctx) => ctx.project.open,
      run: async () => {
        await checkForUpdates();
      },
      title: "Check for Updates",
    },
    repoWriter(
      "git.stage",
      "Stage",
      async (args) => {
        await setIncluded(stringArg("git.stage", args, "path"), true);
      },
      {
        args: argsSchema({
          path: derivedEnumProperty(
            () => changedPaths((file) => !file.staged),
            "A changed file that is not staged yet.",
          ),
        }),
      },
    ),
    repoWriter("git.stageAll", "Stage All", async () => {
      await setAllIncluded(true);
    }),
    repoWriter(
      "git.unstage",
      "Unstage",
      async (args) => {
        await setIncluded(stringArg("git.unstage", args, "path"), false);
      },
      {
        args: argsSchema({
          path: derivedEnumProperty(
            () => changedPaths((file) => Boolean(file.staged)),
            "A changed file that is staged.",
          ),
        }),
      },
    ),
    repoWriter("git.unstageAll", "Unstage All", async () => {
      await setAllIncluded(false);
    }),
    repoWriter(
      "git.discard",
      "Discard Changes",
      async (args) => {
        const path = stringArg("git.discard", args, "path");
        if (!canDiscard(path)) {
          throw new RangeError(
            `git.discard: ${path} is not in the last commit, so it has nothing to go back to.`,
          );
        }
        await discardFile(path);
      },
      {
        args: argsSchema({
          path: derivedEnumProperty(
            () => changedPaths((file) => canDiscard(file.path)),
            "A changed file the last commit holds.",
          ),
        }),
        destructive: true,
      },
    ),
    repoWriter(
      "git.checkout",
      "Switch Branch",
      async (args) => {
        await checkoutBranch(stringArg("git.checkout", args, "branch"));
      },
      {
        args: argsSchema({
          branch: derivedEnumProperty(
            () => shell.git.branches?.branches ?? [],
            "A branch of the repository, local or only on a remote.",
          ),
        }),
      },
    ),
    repoWriter(
      "git.createBranch",
      "Create Branch…",
      async (args) => {
        await createBranch(optionalStringArg("git.createBranch", args, "name"));
      },
      { args: argsSchema({ name: stringProperty("The new branch's name.") }, []) },
    ),
    {
      category: "Source Control",
      id: "git.clone",
      level: "application",
      menus: ["palette"],
      group: "7_scm",
      requires: "a host that can clone a repository",
      when: (ctx) => ctx.capability.gitClone,
      run: () => {
        runCloneRepository();
      },
      icon: "download-simple",
      title: "Clone Git Repository…",
    },
  ];
}

/** Register the `Source Control:` family. */
export function registerSourceControlCommands(registry: CommandRegistry): void {
  registry.registerAll(sourceControlCommands());
}
