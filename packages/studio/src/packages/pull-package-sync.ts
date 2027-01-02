/// <reference lib="dom" />
/**
 * Pull orchestration that keeps project sync from being blocked by Studio's own automated package
 * updates. The on-open @jxsuite update rewrites package.json and bun.lock without committing, so a
 * teammate pushing the same update makes a later `git pull` refuse to merge. Since those local
 * changes are machine-generated and reproducible, we discard them, pull, and re-run the package
 * sync (re-apply the update if the pulled project is still behind, or an install if the pull
 * brought it). Detection is state-based (git status + content comparison against `@{u}`), never git
 * stderr parsing, so it works identically across backends and locales.
 */

import { errorMessage } from "@jxsuite/schema/parse";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import { getPlatform } from "../platform";
import { showConfirmDialog } from "../ui/layers";
import { installDependencies } from "./ensure-deps";
import { notify } from "../services/notify";
import { clearSyncProblemIfLevel, syncProblemKey } from "../publish/sync-problem";
import { projectState } from "../store";
import { JXSUITE_PREFIX, applyJxsuiteUpdate, checkJxsuiteUpdate } from "./jxsuite-update";
import type { GitStatusResult } from "../types";

/* `package-lock.json` too: a project installed with npm commits that lockfile, and the cloud host
   rewrites it on every install. Missing it left a superseded automated update blocking every pull:
   package.json was discarded, the lockfile beside it was not, and the pull still conflicted. */
const PKG_PATHS = ["package.json", "bun.lock", "bun.lockb", "package-lock.json"];

/**
 * Untracked markers across backends. Every backend says `U` now — the desktop used to pass
 * porcelain v1's raw `??` through, and this set is what kept package sync working while it did.
 * `??` stays accepted so a Studio bundle ahead of its desktop host keeps working.
 */
const UNTRACKED_STATUSES = new Set(["??", "U"]);

/** Above this many dirty files, skip the per-file upstream comparison and leave the error as-is. */
const MAX_CONFLICT_SCAN = 25;

/** A copy of a JSON value with every object's keys in sorted order, so equal data prints equal. */
function sortKeys(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map((entry) => sortKeys(entry));
  }
  if (isJsonObject(value)) {
    const out: JsonObject = {};
    // Keys are unique, so the comparator never sees a tie; `<` is the default sort's code-unit order.
    for (const [key, entry] of Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1))) {
      out[key] = sortKeys(entry);
    }
    return out;
  }
  return value;
}

/** Replace every @jxsuite/* version in dependencies/devDependencies so they compare equal. */
function maskJxsuiteVersions(pkg: JsonObject): JsonObject {
  const out = { ...pkg };
  for (const section of ["dependencies", "devDependencies"]) {
    const deps = out[section];
    if (!isJsonObject(deps)) {
      continue;
    }
    const masked = { ...deps };
    for (const name of Object.keys(masked)) {
      if (name.startsWith(JXSUITE_PREFIX)) {
        masked[name] = "*";
      }
    }
    out[section] = masked;
  }
  return out;
}

/**
 * True when the working package.json differs from the HEAD copy only in the version strings of
 * jxsuite-scoped entries — i.e. exactly what Studio's automated update writes. Added/removed deps
 * or any other edit means a human touched the file.
 */
export function isAutomatedPackageDiff(
  headText: string | null,
  workingText: string | null,
): boolean {
  if (headText === null || workingText === null) {
    return false;
  }
  let head: unknown;
  let working: unknown;
  try {
    head = JSON.parse(headText);
    working = JSON.parse(workingText);
  } catch {
    return false;
  }
  if (!isJsonObject(head) || !isJsonObject(working)) {
    return false;
  }
  return (
    JSON.stringify(sortKeys(maskJxsuiteVersions(head))) ===
    JSON.stringify(sortKeys(maskJxsuiteVersions(working)))
  );
}

async function tryShow(path: string, ref: string): Promise<string | null> {
  try {
    return await getPlatform().gitShow({ path, ref });
  } catch {
    return null;
  }
}

async function tryRead(path: string): Promise<string | null> {
  try {
    return await getPlatform().readFile(path);
  } catch {
    return null;
  }
}

export interface PackagePullPlan {
  /** Tracked dirty package files whose upstream (@{u}) content differs from HEAD. */
  discard: string[];
  /** Untracked package files that exist at @{u} ("untracked would be overwritten" case). */
  removeUntracked: string[];
  /** Whether the package.json working copy diverges from HEAD only by automated @jxsuite bumps. */
  automated: boolean;
}

/**
 * Decide which local package files stand in the way of a merge. Only files the upstream actually
 * changed can block the pull, so files whose @{u} content matches HEAD are left alone.
 */
export async function planPackageDiscard(status: GitStatusResult): Promise<PackagePullPlan> {
  const discard: string[] = [];
  const removeUntracked: string[] = [];
  let automated = true;
  for (const path of PKG_PATHS) {
    const entries = status.files.filter((f) => f.path === path);
    if (entries.length === 0) {
      continue;
    }
    const upstream = await tryShow(path, "@{u}");
    if (entries.every((f) => UNTRACKED_STATUSES.has(f.status))) {
      if (upstream !== null) {
        removeUntracked.push(path);
      }
      continue;
    }
    const head = await tryShow(path, "HEAD");
    if (upstream === null || upstream === head) {
      continue;
    }
    discard.push(path);
    if (path === "package.json") {
      automated &&= isAutomatedPackageDiff(head, await tryRead(path));
    }
  }
  return { automated, discard, removeUntracked };
}

function planIsEmpty(plan: PackagePullPlan): boolean {
  return plan.discard.length === 0 && plan.removeUntracked.length === 0;
}

/** True when a dirty non-package file also differs upstream — recovery can't unblock that pull. */
async function otherFilesConflict(status: GitStatusResult): Promise<boolean> {
  const paths = [
    ...new Set(status.files.filter((f) => !PKG_PATHS.includes(f.path)).map((f) => f.path)),
  ];
  if (paths.length > MAX_CONFLICT_SCAN) {
    return true;
  }
  for (const path of paths) {
    const upstream = await tryShow(path, "@{u}");
    if (upstream !== null && upstream !== (await tryShow(path, "HEAD"))) {
      return true;
    }
  }
  return false;
}

async function applyDiscard(plan: PackagePullPlan): Promise<void> {
  const platform = getPlatform();
  if (plan.discard.length > 0) {
    // Unstage unconditionally: desktop porcelain v1 doesn't report a staged flag.
    // Restoring an unstaged tracked file is a no-op.
    await platform.gitUnstage(plan.discard);
    await platform.gitDiscard(plan.discard);
  }
  for (const path of plan.removeUntracked) {
    await platform.deleteFile(path);
  }
}

/**
 * Bring packages back in line after a pull that touched (or followed a discard of) package files:
 * re-apply the @jxsuite update if the pulled project is still behind, otherwise an install so
 * node_modules matches the pulled lockfile. Never throws — a successful pull must not turn into an
 * error banner; failures surface through the progress modal.
 */
async function syncPackagesAfterPull(): Promise<void> {
  const platform = getPlatform();
  let outdated: Awaited<ReturnType<typeof checkJxsuiteUpdate>> = [];
  try {
    outdated = await checkJxsuiteUpdate();
  } catch {
    outdated = [];
  }
  if (outdated.length > 0 && platform.setPackageVersions) {
    // No re-prompt: the discarded local changes came from an update the user already accepted.
    await applyJxsuiteUpdate(outdated);
    return;
  }
  await installDependencies("Syncing dependencies");
}

/**
 * Discard per plan, pull, and re-sync. A discard is always followed by a package re-sync — even
 * when the pull fails — so the project is never stranded without the update it had before.
 */
async function discardPullAndSync(plan: PackagePullPlan): Promise<void> {
  const platform = getPlatform();
  try {
    await applyDiscard(plan);
  } catch (error) {
    throw new Error(`Could not reset local package files: ${errorMessage(error)}`, {
      cause: error,
    });
  }
  try {
    await platform.gitPull();
  } catch (error) {
    await syncPackagesAfterPull();
    throw error;
  }
  notify.warn("Local package updates were superseded by pulled changes.", {
    source: "Source Control",
  });
  await syncPackagesAfterPull();
}

async function recoverAfterFailedPull(cause: unknown): Promise<void> {
  const platform = getPlatform();
  let status: GitStatusResult;
  try {
    status = await platform.gitStatus();
  } catch {
    throw cause;
  }
  if (!(status.behind > 0)) {
    throw cause;
  }
  const plan = await planPackageDiscard(status);
  if (planIsEmpty(plan) || (await otherFilesConflict(status))) {
    throw cause;
  }
  if (!plan.automated) {
    const confirmed = await showConfirmDialog(
      "Discard local package changes?",
      "package.json / bun.lock have local edits that conflict with incoming changes. Discard them, pull, and re-sync packages?",
      { confirmLabel: "Discard and pull", destructive: true },
    );
    if (!confirmed) {
      throw cause;
    }
  }
  await discardPullAndSync(plan);
}

/**
 * Snapshot the package files (aligned to PKG_PATHS). Lists the root once and reads only the files
 * that exist, so absent lockfiles (cloud projects don't commit one) never trigger a console 404
 * from a blind read. Listing failure falls back to probing all paths.
 */
async function snapshotPackageFiles(): Promise<(string | null)[]> {
  let present: Set<string>;
  try {
    const entries = await getPlatform().listDirectory("");
    present = new Set(entries.filter((e) => e.type === "file").map((e) => e.name));
  } catch {
    present = new Set(PKG_PATHS);
  }
  return Promise.all(
    PKG_PATHS.map((path) => (present.has(path) ? tryRead(path) : Promise.resolve(null))),
  );
}

/**
 * Pull with automatic recovery from conflicts caused by Studio's own package updates. Throws only
 * when the pull genuinely fails for reasons recovery can't (or shouldn't) fix. Answers with the
 * status read after its fetch, which says what there was to pull, or null when that read failed.
 */
export async function pullWithPackageSync(): Promise<GitStatusResult | null> {
  const platform = getPlatform();
  const before = await snapshotPackageFiles();

  // Preemptive: fetch so `behind` is current, then reset automated package edits that would
  // Block the merge — manual package.json edits fall through to the plain pull + confirm path.
  let status: GitStatusResult | null = null;
  try {
    await platform.gitFetch();
    status = await platform.gitStatus();
  } catch {
    status = null; // Offline or status failure — the plain pull will report the real error
  }
  if (status && status.behind > 0) {
    const plan = await planPackageDiscard(status);
    if (!planIsEmpty(plan) && plan.automated) {
      await discardPullAndSync(plan);
      return status;
    }
  }

  try {
    await platform.gitPull();
  } catch (error) {
    await recoverAfterFailedPull(error);
    return status;
  }
  const after = await snapshotPackageFiles();
  if (before.some((content, i) => content !== after[i])) {
    await syncPackagesAfterPull();
  }
  return status;
}

/**
 * Say what a pull nobody asked for brought in: it changed the branch's files and, where the branch
 * had commits of its own, its history. Nothing is said when the pull left the branch behind, or
 * brought nothing.
 */
async function announceOpenPull(waiting: GitStatusResult | null): Promise<void> {
  if (!waiting || waiting.behind === 0) {
    return;
  }
  let now: GitStatusResult;
  try {
    now = await getPlatform().gitStatus();
  } catch {
    return;
  }
  if (now.behind > 0) {
    return;
  }
  // No count: the pull fetches again itself, so the status read before it can name too few.
  const brought = `Brought new commits from the remote into ${waiting.branch}.`;
  // One sentence pair: a toast draws its message and no detail.
  notify.success(now.ahead > 0 ? `${brought} Push to send your own commits up.` : brought, {
    key: "project.sync",
    source: "Source Control",
  });
}

/**
 * Pull remote changes as soon as a project opens, ahead of the install check and update prompt, so
 * a session starts from the current remote state. Never throws and never blocks the open — failures
 * (offline, no upstream, unrelated conflicts) surface as a status message only.
 */
export async function autoSyncProjectOnOpen(): Promise<void> {
  const platform = getPlatform();
  /* Both named before anything is awaited on them: another project can be opened while this one
     syncs, and the Problem is about this one. */
  const root = projectState?.projectRoot ?? "";
  let key: string;
  try {
    /* The status is host wire data. A host may leave `remotes` out (as `deploy-checklist.ts` and
       `publish-changes.ts` also allow), which reads as "nothing to sync"; a host that sends no status at
       all throws on the first read and is caught below the same way, so a malformed status never
       aborts the project open that awaits this. */
    const status = await platform.gitStatus();
    if (!status.isRepo || !Array.isArray(status.remotes) || status.remotes.length === 0) {
      return;
    }
    key = syncProblemKey(root, status.branch);
  } catch {
    return;
  }
  notify.info("Syncing project…", { key: "project.sync", source: "Source Control" });
  try {
    const waiting = await pullWithPackageSync();
    await announceOpenPull(waiting);
    await clearSyncProblemIfLevel(key);
  } catch (error) {
    // A skipped sync leaves the project behind its remote, which is a state to FIX rather than
    // A moment to read about — it stays listed until a pull or a push of this branch gets through.
    notify.warn("The project could not be synced with its remote.", {
      detail: errorMessage(error),
      key,
      source: "Source Control",
      tier: "problem",
    });
  }
}
