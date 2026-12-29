/**
 * The files of an external store, read and changed (specs/storage.md §9).
 *
 * A media file is addressed by one key whichever place holds it: a project path, or
 * `storage/<store>/<path>` (`media-paths.ts`). This module is where that key decides which door a
 * read or a write takes, so the upload core, the record of alt text and the image editor each make
 * one call. A write to a store must never go through `uploadFile` or `deleteFile`: a host that
 * serves the project's state would record it as a file of the project.
 *
 * What a store allows is asked once and kept, because the answer needs its connection. Until it is
 * known nothing that writes is offered; a write asked for by name anyway is left to the store to
 * refuse.
 *
 * @docs studio/projects/media
 */

import { STORAGE_SECTION_KEY } from "@jxsuite/schema/asset-store";
import type { StoreCapabilities, StoreEntry } from "@jxsuite/schema/asset-store";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { MediaStoreInfo } from "@jxsuite/protocol";
import { getPlatform, hasPlatform } from "../platform";
import { projectState } from "../store";
import { storeFileRef } from "./media-paths";
import type { StoreDir } from "./media-paths";
import type { MediaStoreFiles, RenameResult } from "../types";

/** What happened to a file of a store, for whatever holds a listing of it. */
export type StoreFileChange =
  | { kind: "written"; store: string; entry: StoreEntry }
  | { kind: "removed"; store: string; path: string }
  | { kind: "moved"; store: string; from: string; to: string };

/** What each store said it allows; null when it could not say. */
const infos = new Map<string, MediaStoreInfo | null>();
const asking = new Map<string, Promise<MediaStoreInfo | null>>();
/** Bumped by a reset, so an ask that began before one cannot land after it. */
let epoch = 0;
const infoListeners = new Set<() => void>();
const changeListeners = new Set<(change: StoreFileChange) => void>();

/** The host's store members, or null on a host that only shows a store's files. */
function storeFiles(): MediaStoreFiles | null {
  return hasPlatform() ? (getPlatform().mediaStoreFiles ?? null) : null;
}

/** The store members a write needs, or the reason there are none. */
function requireStoreFiles(): MediaStoreFiles {
  const files = storeFiles();
  if (files === null) {
    throw new Error("This backend cannot change the files of a store.");
  }
  return files;
}

/** Hear when a store has said what it allows. */
export function onStoreInfo(listener: () => void): () => void {
  infoListeners.add(listener);
  return () => {
    infoListeners.delete(listener);
  };
}

/** Hear of every change Studio makes to a store's files. */
export function onStoreFileChanged(listener: (change: StoreFileChange) => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

function announce(change: StoreFileChange): void {
  for (const listener of changeListeners) {
    listener(change);
  }
}

/**
 * Ask a store what it allows, or join the ask in flight. What it last said stands until the answer,
 * so a folder opened again does not take its buttons away for a moment.
 */
export function loadStoreInfo(store: string): Promise<MediaStoreInfo | null> {
  const files = storeFiles();
  if (files === null) {
    return Promise.resolve(null);
  }
  const running = asking.get(store);
  if (running !== undefined) {
    return running;
  }
  const started = epoch;
  const pending = (async (): Promise<MediaStoreInfo | null> => {
    let info: MediaStoreInfo | null;
    try {
      info = await files.describe(store);
    } catch {
      // Whatever is wrong is said by the listing, which asks the same connection.
      info = null;
    }
    if (started === epoch) {
      asking.delete(store);
      infos.set(store, info);
      for (const listener of infoListeners) {
        listener();
      }
    }
    return info;
  })();
  asking.set(store, pending);
  return pending;
}

/** What a store allows, or null while that is not known. The first ask finds out. */
export function storeInfo(store: string): MediaStoreInfo | null {
  const held = infos.get(store);
  if (held === undefined) {
    void loadStoreInfo(store);
  }
  return held ?? null;
}

/** Whether a store is known to allow something. */
export function storeAllows(store: string, need: keyof StoreCapabilities): boolean {
  return storeInfo(store)?.capabilities[need] ?? false;
}

/** Whether a store's connection has said it does not allow something, or the host cannot do it. */
export function storeForbids(store: string, need: keyof StoreCapabilities): boolean {
  return storeFiles() === null || storeInfo(store)?.capabilities[need] === false;
}

/** Whether the file may be changed: always for a project file, else what its store allows. */
export function canChangeMedia(file: string): boolean {
  const ref = storeFileRef(file);
  return ref === null || storeAllows(ref.store, "write");
}

/** Whether the host can hand Studio a media file's raw bytes. */
export function canReadMediaBytes(file: string): boolean {
  return storeFileRef(file) === null
    ? hasPlatform() && getPlatform().readFileBytes !== undefined
    : storeFiles() !== null;
}

/** A media file's raw bytes, wherever it is kept. */
export async function readMediaBytes(file: string): Promise<ArrayBuffer> {
  const ref = storeFileRef(file);
  if (ref !== null) {
    return await requireStoreFiles().read(ref);
  }
  const platform = getPlatform();
  if (platform.readFileBytes === undefined) {
    throw new Error("This backend cannot read a file's raw bytes.");
  }
  return await platform.readFileBytes(file);
}

/** Write over a media file, wherever it is kept, and answer the key it was written under. */
export async function writeMediaBytes(
  file: string,
  data: File | Blob | ArrayBuffer,
): Promise<{ path: string }> {
  const ref = storeFileRef(file);
  if (ref === null) {
    return await getPlatform().uploadFile(file, data);
  }
  const body = data instanceof ArrayBuffer ? new Blob([data]) : data;
  const entry = await requireStoreFiles().write(ref, body);
  if (entry !== null) {
    announce({ entry, kind: "written", store: ref.store });
  }
  return { path: file };
}

/** How many names an added file tries before giving up. */
const NAMES_TRIED = 100;

/**
 * Add a file to a folder of a store under the first of `names` that is free, and answer where it
 * went. The store decides what is free, in the write itself: a folder is too large to list first,
 * and other people add to it.
 */
export async function addStoreFile(
  { dir, store }: StoreDir,
  names: Iterable<string>,
  data: Blob,
): Promise<StoreEntry> {
  const files = requireStoreFiles();
  let tried = 0;
  for (const name of names) {
    const path = dir === "" ? name : `${dir}/${name}`;
    const entry = await files.write({ ifAbsent: true, path, store }, data);
    if (entry !== null) {
      announce({ entry, kind: "written", store });
      return entry;
    }
    tried += 1;
    if (tried === NAMES_TRIED) {
      break;
    }
  }
  throw new Error(`The store “${store}” already has ${tried} files with this name.`);
}

/** Remove a file of a store. */
export async function removeStoreFile(file: string): Promise<void> {
  const ref = storeFileRef(file);
  if (ref !== null) {
    await requireStoreFiles().remove(ref);
    announce({ kind: "removed", path: ref.path, store: ref.store });
  }
}

/** Rename a file of a store, and answer what it rewrote in the project's documents. */
export async function moveStoreFile(from: string, to: string): Promise<RenameResult> {
  const source = storeFileRef(from);
  const target = storeFileRef(to);
  if (source === null || source.store !== target?.store) {
    throw new Error("A file cannot be moved from one store to another.");
  }
  const move = { from: source.path, store: source.store, to: target.path };
  const report = await requireStoreFiles().move(move);
  announce({ kind: "moved", ...move });
  return report;
}

/** The store new media is offered to first (specs/storage.md §3), or null when none is. */
function uploadStore(): string | null {
  const section = projectState?.projectConfig?.[STORAGE_SECTION_KEY];
  if (storeFiles() === null || !isJsonObject(section)) {
    return null;
  }
  const [name] =
    Object.entries(section).find(([, entry]) => isJsonObject(entry) && entry.uploads === true) ??
    [];
  return name ?? null;
}

/**
 * The store folder an upload goes to when nobody named one, or null when it goes into the project.
 * A document of a content collection gets a folder named after the collection, as it does in the
 * project.
 */
export function storeUploadDir(documentPath: string | null): string | null {
  const store = uploadStore();
  if (store === null) {
    return null;
  }
  const collection = /^content\/([^/]+)\//.exec(documentPath?.replaceAll("\\", "/") ?? "");
  return collection ? `storage/${store}/${collection[1]}` : `storage/${store}`;
}

/**
 * What a rename or a delete does to the site as it stands, or `""` when it does nothing: a store
 * that serves its own files serves them to the published site too.
 */
export function liveSiteWarning(file: string, verb: "delete" | "rename"): string {
  const ref = storeFileRef(file);
  if (ref === null || storeInfo(ref.store)?.delivery !== "store") {
    return "";
  }
  return verb === "delete"
    ? "Your published site loads it straight from the store, so it disappears there now."
    : "Your published site loads it straight from the store, so it is missing there until you publish again.";
}

/** Forget what every store allows: a project switch, or a test. */
export function resetStoreInfo(): void {
  infos.clear();
  asking.clear();
  epoch += 1;
}
