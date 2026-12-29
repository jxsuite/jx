/**
 * Where media can live: the project, or an external store it declares (specs/storage.md §9).
 *
 * The project's media is one listing, walked once (`ui/media-picker.ts`). A store can hold more
 * files than anyone would wait for, so it is read a folder and a page at a time, and only what the
 * reader has opened is held here. The media library and both pickers read this module, so a folder
 * shown in two places is one listing.
 *
 * A store's file is keyed `storage/<store>/<path>`, its site URL without the leading slash
 * (`storeFileRef`). Usage counts and previews take that key as they take a project path. Its bytes
 * are read and changed through `files/store-files.ts`, whose changes are put into the folders held
 * here: reading a folder again would lose the pages already read. An action on a file asks
 * {@link storeWriteRefused} first.
 *
 * @docs studio/projects/media
 */

import { STORAGE_SECTION_KEY, STORE_THUMB_PARAM, storeUrl } from "@jxsuite/schema/asset-store";
import type { StoreCapabilities, StoreEntry } from "@jxsuite/schema/asset-store";
import { isJsonObject } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import {
  forgetStoreFileMeta,
  peekMediaMeta,
  resetStoreFileMeta,
  seedMediaMeta,
} from "../files/media-meta";
import { baseName, dirName, previewFileSrc, storeDirRef, storeFileRef } from "../files/media-paths";
import type { StoreDir } from "../files/media-paths";
import {
  loadStoreInfo,
  onStoreFileChanged,
  onStoreInfo,
  resetStoreInfo,
  storeForbids,
} from "../files/store-files";
import type { StoreFileChange } from "../files/store-files";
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

/** A folder in a listing. */
export interface MediaFolder {
  /** The folder's key among files: its path under `storage/<store>/`, ending in a slash. */
  file: string;
  name: string;
  location: StoreDir;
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
let lastPick: StoreDir | null = null;

const keyOf = ({ store, dir }: StoreDir): string => `${store}/${dir}`;

function announce(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Hear about every page that lands, every change to a listed file, and what a store allows. */
export function onStoresChanged(listener: () => void): () => void {
  listeners.add(listener);
  const stopInfo = onStoreInfo(listener);
  return () => {
    stopInfo();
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
export function locationOfFile(file: string): StoreDir | null {
  return storeFileRef(file) === null ? null : storeDirRef(dirName(file));
}

/** Where a picker opens: the last folder picked from, while its store is still declared. */
export function pickLocation(): StoreDir | null {
  return lastPick !== null && mediaStores().includes(lastPick.store) ? lastPick : null;
}

/** Remember where a picker is looking. */
export function rememberPickLocation(location: StoreDir | null): void {
  lastPick = location;
}

/** Put a file into a folder's listing, in place of any it has under that key. */
function putFile(folder: HeldFolder, store: string, path: string): void {
  const file = `storage/${store}/${path}`;
  const listed: ProjectMediaFile = {
    file,
    isImage: IMAGE_EXTENSIONS.has(extensionOf(file)),
    kind: mediaFileKind(file),
    name: baseName(file),
    ref: storeUrl(store, path),
  };
  const at = folder.files.findIndex((each) => each.file === file);
  if (at === -1) {
    folder.files.push(listed);
  } else {
    folder.files[at] = listed;
  }
}

/** Put a folder into its parent's listing, unless it is there. */
function putFolder(folder: HeldFolder, store: string, dir: string): void {
  const file = `storage/${store}/${dir}/`;
  if (!folder.folders.some((each) => each.file === file)) {
    folder.folders.push({ file, location: { dir, store }, name: baseName(dir) });
  }
}

/** Keep what a store said about its files. */
function noteEntries(store: string, entries: readonly StoreEntry[]): void {
  seedMediaMeta(
    entries.map(({ modified, path, size }) => ({
      modified,
      name: baseName(path),
      path: `storage/${store}/${path}`,
      size,
      type: "file",
    })),
  );
  for (const { path, revision } of entries) {
    revisions.set(`storage/${store}/${path}`, revision);
  }
}

/** Add one page of entries to a folder. */
function take(folder: HeldFolder, store: string, entries: readonly StoreEntry[]): void {
  const media = entries.filter(
    ({ path, type }) => type === "file" && MEDIA_EXTENSIONS.has(extensionOf(path)),
  );
  noteEntries(store, media);
  // A file added while the folder was open is in it already, and comes again with its page.
  for (const { path } of media) {
    putFile(folder, store, path);
  }
  for (const { path, type } of entries) {
    if (type === "directory") {
      putFolder(folder, store, path);
    }
  }
}

/** List a file in its folder, and that folder in its own, wherever they have been read. */
function listFile(store: string, path: string): void {
  let dir = parentOf(path);
  const holder = folders.get(keyOf({ dir, store }));
  if (holder && MEDIA_EXTENSIONS.has(extensionOf(path))) {
    putFile(holder, store, path);
  }
  while (dir !== "") {
    const child = dir;
    dir = parentOf(child);
    const parent = folders.get(keyOf({ dir, store }));
    if (parent) {
      putFolder(parent, store, child);
    }
  }
}

/** The folder holding a path of a store, `""` at its root. */
function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/** Take a file out of its folder's listing. */
function dropFile(store: string, path: string): void {
  const file = `storage/${store}/${path}`;
  const folder = folders.get(keyOf({ dir: parentOf(path), store }));
  if (folder) {
    folder.files = folder.files.filter((each) => each.file !== file);
  }
  forgetStoreFileMeta(file);
  revisions.delete(file);
}

/** Put a change Studio made to a store into the folders held here. */
function applyChange(change: StoreFileChange): void {
  const { store } = change;
  if (change.kind === "removed") {
    dropFile(store, change.path);
  } else if (change.kind === "written") {
    // Its size was measured from the bytes it had.
    forgetStoreFileMeta(`storage/${store}/${change.entry.path}`);
    noteEntries(store, [change.entry]);
    listFile(store, change.entry.path);
  } else {
    const from = `storage/${store}/${change.from}`;
    const meta = peekMediaMeta(from);
    const entry: StoreEntry = {
      modified: meta?.modified ?? "",
      path: change.to,
      revision: revisions.get(from) ?? "",
      size: meta?.bytes ?? 0,
      type: "file",
    };
    dropFile(store, change.from);
    noteEntries(store, [entry]);
    listFile(store, change.to);
  }
  announce();
}

onStoreFileChanged(applyChange);

/** The names in a file's folder, as far as it has been read. The store refuses one it has not shown. */
export function namesBeside(file: string): Set<string> {
  const location = locationOfFile(file);
  const folder = location === null ? undefined : folders.get(keyOf(location));
  return new Set((folder?.files ?? []).map(({ name }) => name));
}

/** Read a folder's next page: its first when nothing has been read. */
async function readPage(location: StoreDir, folder: HeldFolder): Promise<void> {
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
export function openStoreFolder(location: StoreDir): StoreFolder {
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
  // Asked again with the folder: a key or a permission may have changed since.
  void loadStoreInfo(location.store);
  return folder;
}

/** What has been read of a folder. Asking for one nobody has opened opens it. */
export function storeFolder(location: StoreDir): StoreFolder {
  return folders.get(keyOf(location)) ?? openStoreFolder(location);
}

/** Read a folder's next page. The listeners hear at once that it has started. */
export function readMoreOf(location: StoreDir): void {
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
 * Refuse a change its store does not allow, saying so, and answer whether it was refused. A store
 * that has not said yet is not refused for: it answers the change itself.
 *
 * @param file - The file's key.
 * @param done - How the sentence ends: "renamed", "deleted".
 * @param need - What the change asks of the store.
 */
export function storeWriteRefused(
  file: string,
  done: string,
  need: keyof StoreCapabilities = "write",
): boolean {
  const ref = storeFileRef(file);
  if (!ref || !storeForbids(ref.store, need)) {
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
  resetStoreInfo();
  resetStoreFileMeta();
  lastPick = null;
}
