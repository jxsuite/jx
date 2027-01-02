/// <reference lib="dom" />
import { getPlatform, hasPlatform } from "./platform";
import { shallowRef } from "./reactivity";
import { createRevision } from "./revision";
import { now } from "./services/clock";
import type { RecentProjectEntry, StudioPlatform } from "./types";

interface RecentFile {
  path: string;
  name: string;
  /** The project root the file belongs to, so recents can be scoped to the open project. */
  root: string;
  timestamp: number;
}

const STORAGE_KEY = "jx-studio-recent-projects";
const FILES_STORAGE_KEY = "jx-studio-recent-files";
const MAX_RECENT = 8;
const MAX_RECENT_FILES = 10;

/**
 * In-memory mirror of the backend recent-projects store, hydrated once at startup. Render is
 * synchronous, so reads come from here (or directly from localStorage on the dev server) rather
 * than awaiting the backend.
 */
const cacheRef = shallowRef<RecentProjectEntry[]>([]);

/**
 * Says the list moved when it lives in `localStorage`, which no effect can see. The backend-backed
 * list is `cacheRef`, a reactive value of its own; this covers the dev server's store.
 */
const storageRevision = createRevision();

/**
 * The active backend store, or null when none is available (dev server). Desktop and chromium
 * persist a user-level file shared across all projects/windows; the dev server falls back to
 * per-origin localStorage, which already survives reloads.
 */
function backend(): StudioRecentStore | null {
  if (!hasPlatform()) {
    return null;
  }
  const platform = getPlatform();
  return isRecentStore(platform) ? platform : null;
}

interface StudioRecentStore {
  getRecentProjects: () => Promise<RecentProjectEntry[]>;
  saveRecentProjects: (projects: RecentProjectEntry[]) => Promise<void>;
}

/** True when the platform implements both halves of the optional recent-projects store. */
function isRecentStore(platform: StudioPlatform): platform is StudioPlatform & StudioRecentStore {
  return Boolean(platform.getRecentProjects && platform.saveRecentProjects);
}

function loadFromLocalStorage(): RecentProjectEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    /* SAFETY: STORAGE_KEY is written only by this module, as JSON.stringify of a
       RecentProjectEntry[]; the Array.isArray check discards any other value found under it. */
    return Array.isArray(parsed) ? (parsed as RecentProjectEntry[]) : [];
  } catch {
    return [];
  }
}

/** The current list from whichever store is active (cache for backend, localStorage otherwise). */
function currentList(): RecentProjectEntry[] {
  return backend() ? cacheRef.value : loadFromLocalStorage();
}

/** Persist a new list to the active store and keep the in-memory cache in sync. */
function commit(list: RecentProjectEntry[]): void {
  const store = backend();
  if (store) {
    void store.saveRecentProjects(list);
  } else {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch {
      /* Storage unavailable — best effort */
    }
  }
  // Last, so an effect that runs on it reads the list that was just stored.
  adopt(list);
}

/**
 * Make `list` what a reader sees: the backend's mirror and the revision the dev server's store
 * moves.
 */
function adopt(list: RecentProjectEntry[]): void {
  cacheRef.value = list;
  storageRevision.bump();
}

/**
 * Load the recent-projects list into the in-memory cache. Call once after the platform is
 * registered; a no-op (other than priming the cache) on the dev server, where reads hit
 * localStorage directly.
 */
export async function hydrateRecentProjects(): Promise<void> {
  const store = backend();
  if (!store) {
    return;
  }
  try {
    cacheRef.value = await store.getRecentProjects();
  } catch {
    cacheRef.value = [];
  }
}

/** @returns {RecentProjectEntry[]} Newest-first */
export function getRecentProjects(): RecentProjectEntry[] {
  // Read by the welcome screen's effect, which repaints when hydration or a write lands.
  storageRevision.track();
  return currentList().toSorted((a, b) => b.timestamp - a.timestamp);
}

/**
 * @param {string} name
 * @param {string} root
 */
export function addRecentProject(name: string, root: string) {
  const projects = currentList().filter((p) => p.root !== root);
  projects.unshift({ name, root, timestamp: now() });
  if (projects.length > MAX_RECENT) {
    projects.length = MAX_RECENT;
  }
  commit(projects);
}

/** Drop a single project from the recent list (used by the UI remove action + auto-prune). */
export function removeRecentProject(root: string) {
  commit(currentList().filter((p) => p.root !== root));
}

export function clearRecentProjects() {
  const store = backend();
  if (store) {
    void store.saveRecentProjects([]);
  } else {
    localStorage.removeItem(STORAGE_KEY);
  }
  adopt([]);
}

function loadRecentFiles(): RecentFile[] {
  try {
    const raw = localStorage.getItem(FILES_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    /* SAFETY: FILES_STORAGE_KEY is written only by trackRecentFile below, as JSON.stringify of a
       RecentFile[]; the Array.isArray check discards any other value found under it. */
    return Array.isArray(parsed) ? (parsed as RecentFile[]) : [];
  } catch {
    return [];
  }
}

/**
 * Recently-opened files, newest-first. Pass a project `root` to scope the list to that project (the
 * Quick Access modal does this so it only ever shows files from the open project).
 *
 * @param {string} [root]
 * @returns {RecentFile[]}
 */
export function getRecentFiles(root?: string) {
  const all = loadRecentFiles().toSorted((a, b) => b.timestamp - a.timestamp);
  return root == null ? all : all.filter((f) => f.root === root);
}

/** @param {{ path: string; name: string; root: string }} file */
export function trackRecentFile(file: { path: string; name: string; root: string }) {
  const all = loadRecentFiles().filter((f) => !(f.root === file.root && f.path === file.path));
  all.unshift({ name: file.name, path: file.path, root: file.root, timestamp: now() });
  // Cap per project so a busy project can't evict another project's history.
  const perRoot = new Map<string, number>();
  const kept: RecentFile[] = [];
  for (const f of all.toSorted((a, b) => b.timestamp - a.timestamp)) {
    const n = (perRoot.get(f.root) ?? 0) + 1;
    perRoot.set(f.root, n);
    if (n <= MAX_RECENT_FILES) {
      kept.push(f);
    }
  }
  localStorage.setItem(FILES_STORAGE_KEY, JSON.stringify(kept));
}

/**
 * Keep the recent files true to a rename, a move or a delete made in Studio: an entry at `from`, or
 * inside it when it is a folder, follows it to `to`, or is forgotten when `to` is null.
 */
export function moveRecentFiles(root: string, from: string, to: string | null): void {
  const all = loadRecentFiles();
  const hit = (f: RecentFile) =>
    f.root === root && (f.path === from || f.path.startsWith(`${from}/`));
  if (!all.some((f) => hit(f))) {
    return;
  }
  // Whatever was listed at the destination has been replaced by what moved there.
  const replaced = new Set(
    to === null ? [] : all.filter((f) => hit(f)).map((f) => to + f.path.slice(from.length)),
  );
  const moved = all.flatMap((f) => {
    if (!hit(f)) {
      return f.root === root && replaced.has(f.path) ? [] : [f];
    }
    if (to === null) {
      return [];
    }
    const path = to + f.path.slice(from.length);
    return [{ ...f, name: path.slice(path.lastIndexOf("/") + 1), path }];
  });
  localStorage.setItem(FILES_STORAGE_KEY, JSON.stringify(moved));
}
