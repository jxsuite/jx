/**
 * Project catalogue — a synchronous render cache over the optional `platform.listProjects` PAL
 * member (dev server sites, cloud platforms). Hydrated once at boot (studio.ts) like the
 * recent-projects cache; the welcome screen reads it synchronously.
 */
import { isFunction } from "@jxsuite/schema/guards";
import { getPlatform, hasPlatform } from "./platform";
import { shallowRef } from "./reactivity";
import type { ProjectListEntry } from "./types";

/** Reactive, so the welcome screen's effect repaints when hydration lands. */
const cache = shallowRef<ProjectListEntry[]>([]);

/** True when the active platform exposes a project catalogue. */
export function platformListsProjects(): boolean {
  return hasPlatform() && isFunction(getPlatform().listProjects);
}

/** Refresh the cache from the platform; resolves to [] when unsupported or failing. */
export async function hydrateProjectList(): Promise<void> {
  if (!platformListsProjects()) {
    cache.value = [];
    return;
  }
  try {
    cache.value = (await getPlatform().listProjects?.()) ?? [];
  } catch {
    // Catalogue is progressive enhancement; a failed fetch leaves the section hidden.
    cache.value = [];
  }
}

/** Synchronous snapshot for render paths (never awaits). */
export function getProjectList(): ProjectListEntry[] {
  return cache.value;
}

/** Reset seam for tests. */
export function resetProjectList(): void {
  cache.value = [];
}

/** Seed seam for tests and the screenshot automation hook (staged catalogues). */
export function seedProjectList(entries: ProjectListEntry[]): void {
  cache.value = entries;
}
