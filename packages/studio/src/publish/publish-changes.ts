/// <reference lib="dom" />
/**
 * Publishing a change set: the destination, the checks, and the one operation both Review changes
 * and the quick publish dialog run (studio.md §22.8).
 *
 * **Two destinations, decided by the host rather than assumed.** **Publish live** commits what is
 * included to the current branch and ships it: through `runDeploy` when a deploy provider is
 * connected (which pushes and asks Cloudflare what it built), otherwise by pushing to the remote,
 * otherwise by committing alone and saying that nothing left the machine. **Send for review** needs
 * a host that opens pull requests (`createPullRequest`); on one that does not (the dev server and
 * the desktop app today) it is drawn disabled with that sentence rather than falling back to a
 * branch push that opens nothing. On a host whose branches are sessions (`gitHosted`, the cloud) a
 * branch cannot be checked out mid-flow, so review there commits to the session's own branch and
 * opens the pull request from it; on the default branch, where every commit is live, the change set
 * is committed as a branch of its own instead (`gitCommitBranch`), and the destination's note says
 * which.
 *
 * **A remote that moved is not a dead end.** On such a host a commit the remote's newer changes
 * overlap is refused with the files they share ({@link remoteConflictsOf}). The author is then
 * offered the same branch of its own: {@link publishAsBranch} commits the change set onto the base
 * it was edited against, which cannot conflict, and opens a pull request into the branch that
 * moved, where GitHub reconciles the two.
 *
 * **Every word a control shows is decided here**, so the workspace and the dialog cannot disagree
 * about what a button does: {@link destinationChoices}, {@link publishLabel} and
 * {@link publishBlocker} are read by both, and {@link publishChanges} is the verb behind both
 * primary buttons.
 *
 * @docs studio/publish
 */

import { BUILD_PROBLEM, buildErrorDetail, buildErrorHeadline } from "./build-report";
import { environmentGaps } from "../settings/environment-section";
import { errorMessage } from "@jxsuite/schema/parse";
import { isString } from "@jxsuite/schema/guards";
import { flushAllCollab } from "../collab/collab-session";
import { getPlatform, hasPlatform } from "../platform";
import { remoteConflictsOf } from "../platform-errors";
import { showPromptDialog } from "../ui/layers";
import { clearProblems, notify } from "../services/notify";
import { shell } from "../shell";
import { projectState } from "../store";
import { currentDeploy, nextDeployStep } from "./deploy-checklist";
import { platformSupportsPublish } from "./pages-service";
import {
  clearRefusedPush,
  offerBranchForRefusedPush,
  reportRefusedPush,
  reviewBranchName,
  typedBranchName,
} from "./protected-branch";
import { runDeploy } from "./publish-commands";
import {
  platformHostsGit,
  platformOpensPullRequests,
  noteCommitted,
  refreshGitStatus,
  whileNotBusy,
  withGitVerb,
} from "./source-control";
import { noteSyncBranch } from "./sync-problem";
import type { FsEvent, GitFileStatus, StudioPlatform } from "../types";
import type { PublishDestination } from "./publish-ids";
import type { AriaBoolean } from "../ui/surface-states";
import { ariaBoolean } from "../ui/surface-states";

export { reviewBranchName } from "./protected-branch";

// ─── Where a change set can go ───────────────────────────────────────────────

/** The remote the status names first, or `""` (a host may omit the array). */
function firstRemote(): string {
  const remotes = shell.git.status?.remotes;
  return Array.isArray(remotes) && remotes.length > 0 ? (remotes[0] ?? "") : "";
}

/** The branch a commit lands on now. */
export function currentBranch(): string {
  return shell.git.branches?.current || shell.git.status?.branch || "";
}

/**
 * Whether Publish live deploys: a provider is connected, the host can reach it, and there is a
 * remote for it to build from.
 */
export function deployReady(): boolean {
  return currentDeploy() !== undefined && platformSupportsPublish() && firstRemote() !== "";
}

/** Where a live publish ends up, in words: the site's address, else the Pages project's name. */
function liveTarget(): string {
  const deploy = currentDeploy();
  return deploy?.productionUrl ?? deploy?.projectName ?? "";
}

/**
 * Whether this host can commit a change set as a branch of its own without checking it out
 * (`StudioPlatform.gitCommitBranch`): what lets the cloud send a review from the default branch and
 * publish a change set the remote has conflicted with.
 */
export function platformCommitsBranches(): boolean {
  return hasPlatform() && getPlatform().gitCommitBranch !== undefined;
}

/** Whether review on this host commits a branch of its own rather than the session's branch. */
function reviewBranchesOff(): boolean {
  const base = defaultBranch();
  return platformHostsGit() && platformCommitsBranches() && base !== "" && currentBranch() === base;
}

/** One destination, as a radio card draws it. */
export interface DestinationChoice {
  value: PublishDestination;
  label: string;
  /** What choosing it does, in one sentence: where the commit lands and what happens next. */
  note: string;
  /**
   * `"true"` for the chosen one. A string, because `jx-action-button`'s `checked` is the radio
   * segment's `"true"`/`"false"`: a boolean draws neither the selection nor the radio role.
   */
  checked: AriaBoolean;
  disabled: boolean;
  /** Why it is disabled, or `""`. Drawn as the card's hint. */
  reason: string;
}

/** The repository's default branch, when the host reported it, or `""`. */
export function defaultBranch(): string {
  return shell.git.branches?.defaultBranch ?? "";
}

/** Why Send for review cannot run on this host, or `""` when it can. */
export function reviewRefusal(): string {
  if (!platformOpensPullRequests()) {
    return (
      "This host cannot open a pull request yet. Publish live, or create a branch under " +
      "Branches and push it."
    );
  }
  if (platformHostsGit()) {
    /* A commit here lands on GitHub as it is made, and the pull request is opened from the session's
       own branch. On the default branch that is a live publish followed by a pull request into
       itself, so review is refused until the session is on a branch of its own. A host that has
       not said which branch is the default is refused too: the safe answer is the one that cannot
       publish by accident. */
    const base = defaultBranch();
    const branch = currentBranch();
    if (reviewBranchesOff()) {
      return "";
    }
    if (!base || !branch || branch === base) {
      return (
        `Every commit to ${base || "the default branch"} on this host is live. Create a branch ` +
        "under Branches and send it for review from there."
      );
    }
    return "";
  }
  if (firstRemote() === "") {
    return "A pull request needs a remote. Create the GitHub repository under Hosting first.";
  }
  return "";
}

/** What Publish live does, said before it runs. */
function liveNote(): string {
  const branch = currentBranch() || "the current branch";
  if (deployReady()) {
    return `Commits to ${branch} and deploys to ${liveTarget()}.`;
  }
  if (platformHostsGit()) {
    return `Commits to ${branch} on GitHub.`;
  }
  const remote = firstRemote();
  return remote
    ? `Commits to ${branch} and pushes it to ${remote}.`
    : `Commits to ${branch}. This repository has no remote, so nothing leaves this machine.`;
}

/** What Send for review does, said before it runs. */
function reviewNote(): string {
  const branch = currentBranch() || "the current branch";
  const summary = shell.git.commitMessage.trim();
  const head = summary ? reviewBranchName(summary) : "a new studio/ branch";
  if (reviewBranchesOff()) {
    return `Saves to ${head} on GitHub and opens a pull request into ${branch}.`;
  }
  if (platformHostsGit()) {
    return (
      `Commits to ${branch} and opens a pull request from it into ` +
      `${defaultBranch() || "the default branch"}.`
    );
  }
  return `Saves to ${head}, pushes it and opens a pull request into ${branch}.`;
}

/** The two destinations, with the chosen one checked and a refused one disabled. */
export function destinationChoices(chosen: PublishDestination): DestinationChoice[] {
  const refusal = reviewRefusal();
  return [
    {
      checked: ariaBoolean(chosen === "live"),
      disabled: false,
      label: "Publish live",
      note: liveNote(),
      reason: "",
      value: "live",
    },
    {
      checked: ariaBoolean(chosen === "review"),
      disabled: refusal !== "",
      label: "Send for review",
      note: reviewNote(),
      reason: refusal,
      value: "review",
    },
  ];
}

/**
 * The destination actually in effect: the chosen one, unless it is refused here, in which case the
 * one that is not. A host that cannot open a pull request never leaves the primary button naming
 * one.
 */
export function effectiveDestination(chosen: PublishDestination): PublishDestination {
  return chosen === "review" && reviewRefusal() !== "" ? "live" : chosen;
}

/** The primary button's words for a destination. */
export function publishLabel(destination: PublishDestination): string {
  if (destination === "review") {
    return "Send for review";
  }
  if (deployReady()) {
    return "Publish live";
  }
  return platformHostsGit() || firstRemote() !== "" ? "Commit and push" : "Commit";
}

const NOTHING_INCLUDED = "Include at least one change.";

/** The files a publish would take: the included ones, or every change when `includeAll`. */
function filesToPublish(includeAll: boolean): GitFileStatus[] {
  const files = shell.git.status?.files ?? [];
  return includeAll ? files : files.filter((file) => Boolean(file.staged));
}

/**
 * Why the primary button is disabled, or `""` when it may run. One sentence, drawn beside it.
 *
 * @param destination - Where the change set would go.
 * @param includeAll - Whether the caller publishes every change (the quick dialog) or only the
 *   included ones (Review changes).
 */
export function publishBlocker(destination: PublishDestination, includeAll = false): string {
  const { status } = shell.git;
  if (!projectState || !status?.isRepo) {
    return "Track this project with git first.";
  }
  if (shell.git.loading) {
    return "Source control is busy.";
  }
  if (status.files.length === 0) {
    return "There is nothing to publish.";
  }
  if (filesToPublish(includeAll).length === 0) {
    return NOTHING_INCLUDED;
  }
  if (!shell.git.commitMessage.trim()) {
    return "Write a summary of the change first.";
  }
  return destination === "review" ? reviewRefusal() : "";
}

// ─── Checks ──────────────────────────────────────────────────────────────────

/** One check, as a row draws it. */
export interface PublishCheck {
  key: "deploy" | "build" | "environment";
  /** `done`, `todo`, `unknown` (not asked), `running` or `failed`. */
  state: "done" | "todo" | "unknown" | "running" | "failed";
  text: string;
  /** The command that resolves a deploy step, or `""`. */
  command: string;
}

/** No change set signs as this, not even an empty one. */
const STALE_CHECK = "stale";

/** The change set a build check is about: the changed paths and their letters. */
function changeSignature(): string {
  return (shell.git.status?.files ?? []).map((file) => `${file.status}:${file.path}`).join("|");
}

/**
 * A file was written, so no build check speaks for the tree any more: the status reads the same
 * after a second save of a changed file. A check still running is forgotten too.
 *
 * @param events - What the watcher saw. A batch that is all the build's own output, or its cache,
 *   keeps the check; without one, the check is forgotten.
 */
export function forgetBuildCheck(events?: readonly FsEvent[]): void {
  const declared = projectState?.projectConfig?.build?.outDir;
  const outDir = (isString(declared) ? declared : "").replace(/^\.\//, "").replace(/\/$/, "");
  // A folder's own event carries its bare path.
  const built = [outDir || "dist", ".cache"];
  const isOutput = ({ isDir, path }: FsEvent) =>
    built.some(
      (dir) => path === dir || path.startsWith(`${dir}/`) || (isDir && dir.startsWith(`${path}/`)),
    );
  if (events?.every((event) => isOutput(event))) {
    return;
  }
  shell.publish.build.for = STALE_CHECK;
}

/** Whether this host can build the site at all (`StudioPlatform.buildSite`). */
export function canCheckBuild(): boolean {
  return hasPlatform() && getPlatform().buildSite !== undefined;
}

/** The one Problem a failed build check files, replaced by the next and cleared by a pass. */

/**
 * Build the site and record what it said, for the change set as it stands.
 *
 * A live preview is not a build and the check says so: a host that renders the working tree in the
 * browser (the cloud) has prerendered nothing, so "the site builds" would be a claim it cannot
 * make.
 */
export async function runBuildCheck(): Promise<void> {
  if (!canCheckBuild() || shell.publish.build.state === "running") {
    return;
  }
  const build = getPlatform().buildSite;
  if (!build) {
    return;
  }
  shell.publish.build.state = "running";
  shell.publish.build.text = "Building the site…";
  shell.publish.build.for = changeSignature();
  try {
    const result = await build();
    if (result.errors.length > 0) {
      shell.publish.build.state = "failed";
      shell.publish.build.text = buildErrorHeadline(result.errors);
      notify.error(shell.publish.build.text, {
        detail: buildErrorDetail(result.errors),
        key: BUILD_PROBLEM,
        source: "Build",
      });
    } else {
      clearProblems((record) => record.key === BUILD_PROBLEM);
      shell.publish.build.state = "passed";
      shell.publish.build.text =
        result.mode === "live"
          ? `${result.routes} page(s) render. This host previews the working tree; it does not build.`
          : `Site builds: ${result.routes} page(s).`;
    }
  } catch (error) {
    shell.publish.build.state = "failed";
    shell.publish.build.text = `The site could not be built: ${errorMessage(error)}`;
    notify.error(shell.publish.build.text, { key: BUILD_PROBLEM, source: "Build" });
  }
}

/**
 * The checks a change set is published under: the deploy checklist's next step, and a build check
 * where the host can build. A build check about a different set of changes is not shown as passed.
 */
export function publishChecks(): PublishCheck[] {
  const checks: PublishCheck[] = [];
  const next = nextDeployStep();
  checks.push(
    next
      ? {
          command: next.command,
          key: "deploy",
          state: next.state === "unknown" ? "unknown" : "todo",
          text: `${next.label}: ${next.detail}`,
        }
      : {
          command: "",
          key: "deploy",
          state: "done",
          text: "Everything this project needs to ship is in place.",
        },
  );
  // Read by Hosting's Environment section (extensions.md §13.2); unknown until it has been read.
  const { missing } = environmentGaps;
  if (missing !== null && missing.length > 0) {
    checks.push({
      command: "",
      key: "environment",
      state: "todo",
      text: `Cloudflare is missing ${missing.length === 1 ? "a secret" : "secrets"} the site reads: ${missing.join(", ")}.`,
    });
  }
  if (canCheckBuild()) {
    const current =
      shell.publish.build.for === changeSignature() || shell.publish.build.state === "running";
    checks.push(
      current && shell.publish.build.state !== "idle"
        ? {
            command: "",
            key: "build",
            state:
              shell.publish.build.state === "passed"
                ? "done"
                : shell.publish.build.state === "failed"
                  ? "failed"
                  : "running",
            text: shell.publish.build.text,
          }
        : {
            command: "",
            key: "build",
            state: "unknown",
            text: "The site has not been built with these changes.",
          },
    );
  }
  return checks;
}

/** The checks as one line, for the quick publish dialog: what is not done, or that all is. */
export function checksLine(checks: readonly PublishCheck[]): string {
  const open = checks.filter((check) => check.state !== "done");
  if (open.length === 0) {
    return "Checks passed: ready to publish.";
  }
  return open.map((check) => check.text).join(" · ");
}

// ─── The operation ───────────────────────────────────────────────────────────

/** The last pull request this session opened, or null. */
export function lastPullRequest(): { number: number; url: string } | null {
  return shell.publish.review.number > 0
    ? { number: shell.publish.review.number, url: shell.publish.review.url }
    : null;
}

/**
 * Put the summary back after a publish that failed before its commit landed, unless the author has
 * already typed another.
 */
function restoreSummary(message: string): void {
  if (!shell.git.commitMessage) {
    shell.git.commitMessage = message;
  }
}

/**
 * Stage again what was saved after it was included. Including a file stages the version of that
 * moment, and the commit takes the stage.
 *
 * @returns The included paths, which the commit takes. A commit of an empty index takes every
 *   change, so with none the caller must not make one.
 */
async function restageIncluded(plat: StudioPlatform): Promise<string[]> {
  let { files } = await plat.gitStatus();
  const included = new Set(files.filter((file) => file.staged).map((file) => file.path));
  const later = files.filter((file) => !file.staged && included.has(file.path));
  if (later.length > 0) {
    await plat.gitStage(later.map((file) => file.path));
    ({ files } = await plat.gitStatus());
  }
  return files.filter((file) => file.staged).map((file) => file.path);
}

/**
 * Publish the change set to a destination.
 *
 * @param destination - `live` or `review`; a refused review is never run.
 * @param options - `includeAll` stages every change first (the quick dialog); otherwise only the
 *   included files are committed.
 * @returns Whether the change set reached its destination. A failure is already on screen.
 */
export async function publishChanges(
  destination: PublishDestination,
  options: { includeAll?: boolean } = {},
): Promise<boolean> {
  const includeAll = options.includeAll ?? false;
  const blocker = publishBlocker(destination, includeAll);
  if (blocker) {
    shell.git.error = blocker;
    return false;
  }
  return withGitVerb(async () => {
    const message = shell.git.commitMessage.trim();
    const plat = getPlatform();
    shell.git.commitMessage = "";
    let committed = false;
    // The paths the commit takes.
    let taken: string[] = [];
    // Whether the commit left for its destination. Only a deploy can say no without throwing.
    let shipped = true;
    try {
      /* Fold co-editing sessions into the backend's tree first so the commit never misses trailing
         keystrokes (the mirror is debounced). A file that cannot be saved stops the commit: it
         would leave the commit without the session's latest text (collab.md §1.2). */
      await flushAllCollab();
      if (includeAll) {
        const files = filesToPublish(true);
        const unstaged = files.filter((file) => !file.staged).map((file) => file.path);
        if (unstaged.length > 0) {
          await plat.gitStage(unstaged);
        }
        taken = files.map((file) => file.path);
      } else {
        taken = await restageIncluded(plat);
        if (taken.length === 0) {
          await refreshGitStatus();
          shell.git.error = NOTHING_INCLUDED;
          shell.git.loading = false;
          restoreSummary(message);
          return false;
        }
      }
      if (destination === "review") {
        await sendForReview(plat, message, async () => {
          committed = true;
          await noteCommitted(taken);
        });
      } else {
        await plat.gitCommit(message);
        committed = true;
        /* Now, not when the push or deploy is done: a file saved again while either runs is a new
           change, and Review changes includes it only if the committed one is already forgotten. */
        await noteCommitted(taken);
        if (deployReady()) {
          /* The deploy is an Activity with its own steps, log and failure report (§16.4), and it
             pushes with an upstream itself, so it runs with the loading flag down: a running deploy
             is not source control being busy. */
          /* `false` is a push that failed, a Cloudflare that did not answer, or a cancel; the
             Activity has already said which. The commit landed either way, so the summary stays
             cleared, but the change set did not reach the live site and the caller must not say it
             did. */
          shipped = await whileNotBusy(() => runDeploy({ summary: message }));
        } else if (!platformHostsGit() && firstRemote() !== "") {
          const synced = await noteSyncBranch();
          await plat.gitPush();
          clearRefusedPush();
          await synced();
        }
      }
      await refreshGitStatus();
      return shipped;
    } catch (error) {
      if (committed && destination === "live") {
        /* The commit landed and its push was refused. When the refusal is the branch's rules, the
           way on is a branch of its own and a pull request, which is offered rather than relayed. */
        shell.git.loading = false;
        // What stopped the commit last: the new branch's push error, where one was tried.
        let stopped = errorMessage(error);
        const moved = await offerBranchForRefusedPush(errorMessage(error), {
          failed: (reason) => {
            stopped = reason;
          },
          refresh: refreshGitStatus,
          summary: message,
        });
        if (moved !== null) {
          if (!moved) {
            // No Push button: the branch's rules would refuse it again, or the new one has no upstream.
            reportRefusedPush(stopped);
          }
          return moved;
        }
      }
      const conflicts = committed ? null : remoteConflictsOf(error);
      if (conflicts && platformCommitsBranches()) {
        shell.git.loading = false;
        if (await publishAsBranch(message, conflicts, taken)) {
          return true;
        }
        // Declined: the refusal still stands, and it is what the author must read.
        shell.git.error ??= errorMessage(error);
        return false;
      }
      if (committed && destination === "live") {
        reportRefusedPush(errorMessage(error), "git.push");
      }
      shell.git.error = errorMessage(error);
      shell.git.loading = false;
      // A push that failed after the commit landed must not offer the same summary again.
      if (!committed) {
        restoreSummary(message);
      }
      return false;
    }
  });
}

/** Up to three paths, then how many more: what a sentence can name of a list of files. */
function namePaths(paths: readonly string[]): string {
  const shown = paths.slice(0, 3).join(", ");
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
}

/**
 * Offer to publish a change set the remote has conflicted with as a branch of its own, and do it.
 *
 * Asked, never assumed: the author named a destination, and this is a different one. The dialog
 * says which files collided and what will happen, and the branch name it proposes is the one Send
 * for review would use, editable. Confirming commits the change set onto the base it was edited
 * against (`gitCommitBranch`, which cannot conflict), opens a pull request from it into the branch
 * that moved, and pulls that branch up to date now that the colliding changes have left it.
 * Cancelling puts the summary back, as any publish that never committed does.
 *
 * @param message - The summary the refused commit was made with.
 * @param conflicts - The files the remote changed that this change set changes too.
 * @param taken - The paths the commit takes.
 * @returns Whether the change set reached the new branch.
 */
export async function publishAsBranch(
  message: string,
  conflicts: readonly string[],
  taken: readonly string[] = [],
): Promise<boolean> {
  const plat = getPlatform();
  const commitBranch = plat.gitCommitBranch;
  if (!commitBranch) {
    return false;
  }
  const current = currentBranch() || "this branch";
  const count = conflicts.length === 1 ? "1 file" : `${conflicts.length} files`;
  const name = await showPromptDialog("Publish to a New Branch", {
    confirmLabel: "Publish to branch",
    message:
      `${current} changed on GitHub after these edits began, and ${count} changed on both sides ` +
      `(${namePaths(conflicts)}). Publish your changes to a branch of their own instead, and a ` +
      `pull request will bring them into ${current}.`,
    value: reviewBranchName(message),
    validate: (value) => (value.trim() ? "" : "Enter a branch name."),
  });
  if (!name) {
    restoreSummary(message);
    return false;
  }
  return withGitVerb(async () => {
    let committed = false;
    try {
      const result = await commitBranch({ branch: typedBranchName(name), message });
      committed = true;
      await noteCommitted(taken);
      const open = plat.createPullRequest;
      const base = currentBranch();
      const pr = open && base ? await open({ base, head: result.branch, title: message }) : null;
      if (pr) {
        shell.publish.review.number = pr.number;
        shell.publish.review.url = pr.url;
      }
      notify.success(
        pr
          ? `Published to ${result.branch}. Pull request #${pr.number} brings it into ${base}.`
          : `Published to ${result.branch}.`,
        { detail: pr?.url ?? "", key: "publish.branch", source: "Publish" },
      );
      /* The colliding edits have left this session, so it can fast-forward to the remote now. A
         pull that still cannot (another collaborator's edit overlaps too) is not this publish's
         failure: the status says the branch is behind, and Pull says why. */
      try {
        const synced = await noteSyncBranch();
        await plat.gitPull();
        await synced();
      } catch {
        // Reported by the next Pull, where it can be acted on.
      }
      await refreshGitStatus();
      return true;
    } catch (error) {
      shell.git.error = errorMessage(error);
      shell.git.loading = false;
      if (!committed) {
        restoreSummary(message);
      }
      return false;
    }
  });
}

/** What a pull request is opened with: its title, and the branches when the flow chose them. */
interface PullRequestRequest {
  title: string;
  head?: string;
  base?: string;
}

/**
 * Commit for review and say what the pull request is opened from.
 *
 * On a host whose branches are sessions, the commit lands on the session's branch, which already is
 * the branch the pull request is opened from. Elsewhere the change set gets a `studio/` branch of
 * its own, pushed with an upstream, and the pull request goes from it into the branch the author
 * was on.
 */
async function commitForReview(
  plat: ReturnType<typeof getPlatform>,
  message: string,
  onCommitted: () => Promise<void>,
): Promise<PullRequestRequest> {
  if (reviewBranchesOff() && plat.gitCommitBranch) {
    /* Every commit to the default branch here is live, so the change set goes to a branch of its
       own, parented on the session's base, and leaves the session: it is the pull request's now. */
    const base = currentBranch();
    const { branch } = await plat.gitCommitBranch({ branch: reviewBranchName(message), message });
    await onCommitted();
    return { base, head: branch, title: message };
  }
  if (platformHostsGit()) {
    // `reviewRefusal` has already refused the default branch, so this commit is not a live one.
    const base = defaultBranch();
    await plat.gitCommit(message);
    await onCommitted();
    return base ? { base, title: message } : { title: message };
  }
  const base = currentBranch();
  const head = reviewBranchName(message);
  await plat.gitCreateBranch(head);
  await plat.gitCommit(message);
  await onCommitted();
  try {
    await plat.gitPush({ setUpstream: true });
  } catch (error) {
    // No Push button: the new branch tracks nothing yet.
    reportRefusedPush(errorMessage(error));
    throw error;
  }
  clearRefusedPush();
  return base ? { base, head, title: message } : { head, title: message };
}

/** Send a change set for review: the commit, then the pull request, then where it went. */
async function sendForReview(
  plat: ReturnType<typeof getPlatform>,
  message: string,
  onCommitted: () => Promise<void>,
): Promise<void> {
  const open = plat.createPullRequest;
  if (!open) {
    throw new Error(reviewRefusal());
  }
  const pr = await open(await commitForReview(plat, message, onCommitted));
  shell.publish.review.number = pr.number;
  shell.publish.review.url = pr.url;
  notify.success(`Pull request #${pr.number} opened for review.`, {
    detail: pr.url,
    key: "publish.review",
    source: "Publish",
  });
}
