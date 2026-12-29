/**
 * Where media can live: the project, or an external store it declares (specs/storage.md §9).
 *
 * The project's media is one listing, walked once (`ui/media-picker.ts`). A store can hold more
 * files than anyone would wait for, so it is read a folder and a page at a time, and only what the
 * reader has opened is held here. The media library and both pickers read this module, so a folder
 * shown in two places is one listing.
 *
 * A store's file is keyed `storage/<store>/<path>`, its site URL without the leading slash
 * (`storeFileRef`). Usage counts and previews take that key as they take a project path. What
 * writes to a project path has to ask {@link storeWriteRefused} first.
 *
 * @docs studio/projects/media
 */

import { STORAGE_SECTION_KEY, STORE_THUMB_PARAM, storeUrl } from "@jxsuite/schema/asset-store";
import type { StoreEntry } from "@jxsuite/schema/asset-store";
import { isJsonObject } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import { seedMediaMeta } from "../files/media-meta";
import { baseName, previewFileSrc, storeFileRef } from "../files/media-paths";
import {
  IMAGE_EXTENSIONS,
  MEDIA_EXTENSIONS,
  extensionOf,
  mediaFileKind,
} from "../files/media-upload";
import { getPlatform, hasPlatform } from "../platform";
import { notify } from "../services/notify";
import { projectState } from "../store";
import type { ProjectMediaFile } from "../ui/media-picker";

/** A folder of a store; `dir` is `""` at its root. */
export interface MediaLocation {
  store: string;
  dir: string;
}

/** A folder in a listing. */
export interface MediaFolder {
  /** The folder's key among files: its path under `storage/<store>/`, ending in a slash. */
  file: string;
  name: string;
  location: MediaLocation;
}

/** What has been read of one folder. */
export interface StoreFolder {
  status: "loading" | "ready" | "failed";
  folders: MediaFolder[];
  files: ProjectMediaFile[];
  /** Whether the store has another page. */
  more: boolean;
  /** Whether the next page is being read. */
  reading: boolean;
  /** Why the last read failed; `""` when it did not. */
  error: string;
}

/** A folder and the cursor of its next page. */
interface HeldFolder extends StoreFolder {
  cursor: string | undefined;
}

const folders = new Map<string, HeldFolder>();
/** The revision each listed file had, which its thumbnail's URL carries. */
const revisions = new Map<string, string>();
const listeners = new Set<() => void>();

/** Where the last pick in this project looked, so picking several files from one folder is quick. */
let lastPick: MediaLocation | null = null;

const keyOf = ({ store, dir }: MediaLocation): string => `${store}/${dir}`;

function announce(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Hear about every page that lands. */
export function onStoresChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The stores the project declares, by name; none on a host that cannot read one. A definition with
 * something wrong in it is still offered, and opening it says what is wrong.
 */
export function mediaStores(): string[] {
  if (!hasPlatform() || !getPlatform().listMediaStore) {
    return [];
  }
  const section = projectState?.projectConfig?.[STORAGE_SECTION_KEY];
  return isJsonObject(section) ? Object.keys(section) : [];
}

/** The folder a store's file is in, or null for a project file. */
export function locationOfFile(file: string): MediaLocation | null {
  const ref = storeFileRef(file);
  if (!ref) {
    return null;
  }
  const slash = ref.path.lastIndexOf("/");
  return { dir: slash === -1 ? "" : ref.path.slice(0, slash), store: ref.store };
}

/** Where a picker opens: the last folder picked from, while its store is still declared. */
export function pickLocation(): MediaLocation | null {
  return lastPick !== null && mediaStores().includes(lastPick.store) ? lastPick : null;
}

/** Remember where a picker is looking. */
export function rememberPickLocation(location: MediaLocation | null): void {
  lastPick = location;
}

/** Add one page of entries to a folder. */
function take(folder: HeldFolder, store: string, entries: readonly StoreEntry[]): void {
  const media = entries.filter(
    ({ path, type }) => type === "file" && MEDIA_EXTENSIONS.has(extensionOf(path)),
  );
  const keyed = media.map((entry) => ({ entry, file: `storage/${store}/${entry.path}` }));
  seedMediaMeta(
    keyed.map(({ entry, file }) => ({
      modified: entry.modified,
      name: baseName(file),
      path: file,
      size: entry.size,
      type: "file",
    })),
  );
  for (const { entry, file } of keyed) {
    revisions.set(file, entry.revision);
    folder.files.push({
      file,
      isImage: IMAGE_EXTENSIONS.has(extensionOf(file)),
      kind: mediaFileKind(file),
      name: baseName(file),
      ref: storeUrl(store, entry.path),
    });
  }
  for (const { path, type } of entries) {
    if (type === "directory") {
      folder.folders.push({
        file: `storage/${store}/${path}/`,
        location: { dir: path, store },
        name: baseName(path),
      });
    }
  }
}

/** Read a folder's next page: its first when nothing has been read. */
async function readPage(location: MediaLocation, folder: HeldFolder): Promise<void> {
  const list = getPlatform().listMediaStore;
  if (!list || folder.reading) {
    return;
  }
  const key = keyOf(location);
  folder.reading = true;
  let error = "";
  let landed: (() => void) | null = null;
  try {
    const { cursor, entries } = await list({
      ...location,
      ...(folder.cursor !== undefined && { cursor: folder.cursor }),
    });
    landed = () => {
      take(folder, location.store, entries);
      folder.cursor = cursor;
      folder.more = cursor !== undefined;
    };
  } catch (error_) {
    error = errorMessage(error_);
  }
  if (folders.get(key) !== folder) {
    // Opened again while this page was on its way: the newer reading owns the folder.
    return;
  }
  landed?.();
  folder.reading = false;
  folder.error = error;
  // A later page that fails leaves what was already listed on screen.
  if (folder.status !== "ready") {
    folder.status = error === "" ? "ready" : "failed";
  }
  announce();
}

/** Open a folder, reading it afresh: a store changes without telling Studio. */
export function openStoreFolder(location: MediaLocation): StoreFolder {
  const folder: HeldFolder = {
    cursor: undefined,
    error: "",
    files: [],
    folders: [],
    more: false,
    reading: false,
    status: "loading",
  };
  folders.set(keyOf(location), folder);
  void readPage(location, folder);
  return folder;
}

/** What has been read of a folder. Asking for one nobody has opened opens it. */
export function storeFolder(location: MediaLocation): StoreFolder {
  return folders.get(keyOf(location)) ?? openStoreFolder(location);
}

/** Read a folder's next page. The listeners hear at once that it has started. */
export function readMoreOf(location: MediaLocation): void {
  const folder = folders.get(keyOf(location));
  if (folder?.more) {
    void readPage(location, folder);
    announce();
  }
}

/**
 * The src of a small picture of a listed file. For a store's file the host answers with the
 * smallest size the store holds, or the original when it holds none.
 */
export function thumbFileSrc(file: string): string {
  const src = previewFileSrc(file);
  if (!storeFileRef(file)) {
    return src;
  }
  const query = `${STORE_THUMB_PARAM}=${encodeURIComponent(revisions.get(file) ?? "")}`;
  return `${src}${src.includes("?") ? "&" : "?"}${query}`;
}

/**
 * Refuse a write to a store's file, saying so, and answer whether it was refused. Studio reads
 * stores and does not write to them.
 *
 * @param file - The file's key.
 * @param done - How the sentence ends: "renamed", "deleted".
 */
export function storeWriteRefused(file: string, done: string): boolean {
  const ref = storeFileRef(file);
  if (!ref) {
    return false;
  }
  notify.warn(`${baseName(file)} is in the store “${ref.store}”, so it cannot be ${done} here.`, {
    detail: "Change it where the store's files are managed.",
    key: `media.store:${file}`,
    path: file,
    source: "Media",
  });
  return true;
}

/** Forget every folder: a project switch, or a test. */
export function resetMediaStores(): void {
  folders.clear();
  revisions.clear();
  lastPick = null;
}
