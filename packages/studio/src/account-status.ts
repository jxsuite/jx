/**
 * Account onboarding status — a synchronous render cache over the optional
 * `platform.getAccountStatus` PAL member (cloud GitHub-App installations). Hydrated once at boot
 * (studio.ts) like the project-list cache; the welcome screen reads it synchronously to prompt
 * "install the GitHub App" when the user has no repository access yet.
 */
import { isFunction } from "@jxsuite/schema/guards";
import { getPlatform, hasPlatform } from "./platform";
import { shallowRef } from "./reactivity";
import type { AccountEntry, AccountNotice, AccountStatus } from "./types";

/** Reactive, so the welcome screen's effect repaints when hydration lands. */
const status = shallowRef<AccountStatus | null>(null);

/** Refresh the cache from the platform; null when unsupported, failing, or unknown. */
export async function hydrateAccountStatus(): Promise<void> {
  if (!hasPlatform() || !isFunction(getPlatform().getAccountStatus)) {
    status.value = null;
    return;
  }
  try {
    status.value = (await getPlatform().getAccountStatus?.()) ?? null;
  } catch {
    // Onboarding prompts are progressive enhancement; unknown status never nags.
    status.value = null;
  }
}

/** Synchronous snapshot for render paths (never awaits); null = unknown. */
export function getAccountStatus(): AccountStatus | null {
  return status.value;
}

/** True when the account verifiably has no repository access yet and we know where to fix it. */
export function needsAppInstall(): boolean {
  return (
    status.value !== null &&
    status.value.installations.length === 0 &&
    Boolean(status.value.appInstallUrl)
  );
}

/** Where the user can widen the App's repository access, for the repo picker's access footer. */
export interface RepoAccessLinks {
  /** One entry per installation that reports its settings page, in the platform's order. */
  manage: { account: string; url: string }[];
  /** Install the App on an account that has none yet (also covers "another organization"). */
  installUrl?: string;
}

/**
 * Links that let the user grant the App access to more repositories: each installation's own
 * settings page plus the install URL for accounts it has not reached yet. Null when the status is
 * unknown (platform without `getAccountStatus`, or a failed hydrate) or when nothing is linkable —
 * callers render no access affordance rather than a dead link.
 */
export function getRepoAccessLinks(): RepoAccessLinks | null {
  if (status.value === null) {
    return null;
  }
  const manage = status.value.installations.flatMap((entry) =>
    entry.manageUrl
      ? [{ account: entry.account ?? `Installation ${entry.id}`, url: entry.manageUrl }]
      : [],
  );
  if (manage.length === 0 && !status.value.appInstallUrl) {
    return null;
  }
  const links: RepoAccessLinks = { manage };
  if (status.value.appInstallUrl) {
    links.installUrl = status.value.appInstallUrl;
  }
  return links;
}

/** The rows the platform adds to Preferences › Accounts (desktop.md §10.4); none when absent. */
export function getAccountEntries(): AccountEntry[] {
  return status.value?.entries ?? [];
}

/** The platform's notices to draw on the Start pane: every one that is not a one-time toast. */
export function getBannerNotices(): AccountNotice[] {
  return (status.value?.notices ?? []).filter((notice) => notice.display !== "toast");
}

/** Toast notices already shown, by id, so a repeated hydrate does not announce one twice. */
const shownToasts = new Set<string>();

/**
 * The platform's one-time notices not yet shown, marked shown as they are taken. A platform that
 * keeps sending one after it was shown — before it hears it was seen — does not repeat itself.
 */
export function takeToastNotices(): AccountNotice[] {
  const fresh = (status.value?.notices ?? []).filter(
    (notice) => notice.display === "toast" && !shownToasts.has(notice.id),
  );
  for (const notice of fresh) {
    shownToasts.add(notice.id);
  }
  return fresh;
}

/** Reset seam for tests. */
export function resetAccountStatus(): void {
  status.value = null;
  shownToasts.clear();
}
