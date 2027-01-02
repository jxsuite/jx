/**
 * Asset stores (specs/storage.md): the contract between a host and a store outside the project (an
 * S3 bucket, a Drive folder, a WebDAV directory).
 *
 * Core packages may not import an extension, so a store reaches them through the `stores`
 * capability (specs/extensions.md §8) as an {@link AssetStore}. It is deliberately not an
 * `AssetMount`: a mount is a local directory a host resolves synchronously, and a store is
 * neither.
 *
 * Pure string math and types only, with no node import, so browser hosts can import this module.
 */

import { splitRefSuffix } from "./asset-paths";
import { isNonNullObject } from "./guards";

/** The URL directory every store is addressed under: `/storage/<store>/<path>`. */
export const STORE_URL_ROOT = "/storage/";

/** The project.json section that declares stores. */
export const STORAGE_SECTION_KEY = "storage";

/** The folder at a store's root that holds everything generated (specs/storage.md §6.1). */
export const RESERVED_STORE_DIR = "_jx";

/** A store name: part of every URL, so it is written the way a URL segment reads. */
export const STORE_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Who serves a store's files to visitors: the store's own public address, or a copy in the site. */
export type StoreDelivery = "store" | "site";

/** When optimized sizes are made and whether the store keeps them (specs/storage.md §6). */
export type StoreVariants = "add" | "build" | "site";

/** What a connection may do beyond reading. A host offers nothing a store lacks. */
export interface StoreCapabilities {
  write: boolean;
  move: boolean;
  copy: boolean;
}

/** What an entry of a folder is. */
export type DirEntryType = "file" | "directory";

/** One file or folder in a store. */
export interface StoreEntry {
  /** Path in the store, `/`-separated, with no leading or trailing slash. */
  path: string;
  type: DirEntryType;
  /** Bytes; `0` for a folder. */
  size: number;
  /** RFC 3339 in UTC, or `""` when the service does not say. */
  modified: string;
  /** Changes whenever the file's bytes do. Opaque; `""` for a folder with none. */
  revision: string;
  /** The service's digest of the file's bytes: equal digests mean equal bytes. */
  digest?: string;
  mediaType?: string;
  description?: string;
  /** The service's own id for the file, where it has ids. */
  sourceId?: string;
}

/** One page of a folder's entries. */
export interface StoreListing {
  entries: StoreEntry[];
  /** Pass to the next `list` call; absent on the last page. */
  cursor?: string;
}

/** A byte range, inclusive at both ends: the first and last positions of RFC 9110 §14.1.2. */
export interface ByteRange {
  first: number;
  last: number;
}

export interface StoreWriteOptions {
  /** Refuse to replace a file that already has this name. */
  ifAbsent?: boolean;
  mediaType?: string;
}

/** One stored optimized size of an image. */
export interface StoredVariant {
  /** Path in the store, inside the reserved area. */
  path: string;
  width: number;
  /** File extension without a dot: `avif`, `webp`, `jpeg`. */
  format: string;
  /** The encoder settings it was made with, as the encoder names them. */
  recipe: string;
}

/** An image's stored sizes, with the dimensions of the original they were made from. */
export interface StoredVariants {
  /** The original's dimensions after orientation. */
  width: number;
  height: number;
  variants: StoredVariant[];
}

/** One encoded size to store. */
export interface VariantFile {
  width: number;
  format: string;
  recipe: string;
  body: Blob;
  mediaType: string;
}

export interface PruneOptions {
  /** Keep a size whose original is gone until it is this old. */
  olderThanDays: number;
  /** Report what would go, and remove nothing. */
  dryRun?: boolean;
}

/** The only way into the reserved area (specs/storage.md §6). */
export interface DerivedStore {
  /** The sizes stored for an original's current bytes, or null when there are none. */
  find: (source: StoreEntry) => Promise<StoredVariants | null>;
  /** Store sizes. One already there is left as it is: the same name is the same bytes. */
  put: (
    source: StoreEntry,
    dimensions: { width: number; height: number },
    files: readonly VariantFile[],
  ) => Promise<StoredVariants>;
  /** The absolute path of a local copy of a stored size. */
  materialize: (variant: StoredVariant) => Promise<string>;
  /** Remove sizes whose original is gone. Answers the paths removed, or that would be. */
  prune: (options: PruneOptions) => Promise<string[]>;
}

/** A store as a host uses it (specs/storage.md §5). */
export interface AssetStore {
  name: string;
  /** `/storage/<name>`, with no trailing slash. */
  urlPrefix: string;
  delivery: StoreDelivery;
  variants: StoreVariants;
  /** Widest original kept when an image is added, in pixels; absent keeps originals as added. */
  maxWidth?: number;
  /** Whether new media is offered to this store first. */
  uploads: boolean;
  /**
   * What the connection allows. Asked of the service, because it can depend on the folder and the
   * account rather than on the definition.
   */
  capabilities: () => Promise<StoreCapabilities>;
  /** One page of a folder (`""` is the root). Never names the reserved area. */
  list: (dir: string, cursor?: string) => Promise<StoreListing>;
  /** One entry, or null when there is no such file. A failure to ask rejects. */
  stat: (path: string) => Promise<StoreEntry | null>;
  read: (path: string, range?: ByteRange) => Promise<ReadableStream<Uint8Array>>;
  /**
   * The absolute path of a local copy of the file's current revision. Given the entry a listing
   * answered, it asks the service nothing it already said.
   */
  materialize: (file: string | StoreEntry) => Promise<string>;
  write: (path: string, body: Blob, options?: StoreWriteOptions) => Promise<StoreEntry>;
  move: (from: string, to: string) => Promise<StoreEntry>;
  remove: (path: string) => Promise<void>;
  /**
   * The address visitors load a file from, or null when the site carries the file. `revision` is
   * absent for a stored size, whose address already changes with its bytes.
   */
  publicUrl: (path: string, revision?: string) => string | null;
  derived: DerivedStore;
}

/** Why a store operation did not happen, for a host to act on. */
export type StoreErrorCode =
  /** The definition is wrong or incomplete; the message says what to change. */
  | "config"
  /** The path cannot name a file: empty, climbing, or not addressable in a URL. */
  | "invalid-path"
  /** The path is inside the reserved area. */
  | "reserved"
  | "not-found"
  /** `ifAbsent` was asked for and the name is in use. */
  | "exists"
  /** The connection's credentials were refused, or do not allow this. */
  | "denied"
  /** The store does not do this at all. */
  | "unsupported"
  /** The service could not be reached, or failed. */
  | "unavailable";

/** Shared by every copy of this module, so one bundle's {@link StoreError} is another's. */
const STORE_ERROR = Symbol.for("@jxsuite/schema/StoreError");

/**
 * A store's refusal, with the reason as a {@link StoreErrorCode}.
 *
 * `instanceof` asks for the brand and not for this very class: a storage provider's class file is
 * bundled on its own (spec.md §22.7), with its own copy of this module, and the host that catches
 * what the provider threw holds another.
 */
export class StoreError extends Error {
  readonly code: StoreErrorCode;
  readonly [STORE_ERROR] = true;

  // oxlint-disable-next-line deslop/no-unknown-parameters -- `instanceof` may be asked of anything a `catch` holds
  static override [Symbol.hasInstance](value: unknown): boolean {
    return isNonNullObject(value) && STORE_ERROR in value;
  }

  constructor(code: StoreErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StoreError";
    this.code = code;
  }
}

/**
 * A path in a store in its one spelling, or null when it names nothing addressable.
 *
 * Refused: an empty, `.` or `..` segment, a backslash, a control character, and a literal `%2e` or
 * `%2f`, which every host reads as a traversal attempt after one decode (asset-paths.ts).
 *
 * @param {string} path - A path as written, with an optional trailing slash
 * @returns {string | null}
 */
export function cleanStorePath(path: string): string | null {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  // oxlint-disable-next-line eslint/no-control-regex -- control characters are what is refused
  if (/[\\\u0000-\u001F\u007F]|%2e|%2f/iu.test(trimmed)) {
    return null;
  }
  const segments = trimmed.split("/");
  return segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ? null
    : segments.join("/");
}

/**
 * Whether a cleaned path is the reserved area or inside it. Case is ignored: some WebDAV servers
 * store `_JX` and `_jx` as one folder.
 */
export function isReservedStorePath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower === RESERVED_STORE_DIR || lower.startsWith(`${RESERVED_STORE_DIR}/`);
}

/**
 * The site URL of a file in a store, each segment percent-encoded ({@link encodeStorePath}).
 *
 * @param {string} store - The store's name
 * @param {string} path - A cleaned path in it
 * @returns {string}
 */
export function storeUrl(store: string, path: string): string {
  return `${STORE_URL_ROOT}${store}/${encodeStorePath(path)}`;
}

/**
 * Percent-encode a store path segment by segment, leaving its separators.
 *
 * Quotes and parentheses are encoded too. `encodeURIComponent` leaves them, and either would end
 * the URL early inside a CSS `url()` or a quoted attribute.
 */
export function encodeStorePath(path: string): string {
  return path
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replaceAll(
        /['()]/g,
        (char) => `%${char.codePointAt(0)?.toString(16).toUpperCase()}`,
      ),
    )
    .join("/");
}

/**
 * The query parameter that asks an editing host for a small picture of a store's file. Its value is
 * the revision the asker last saw, or empty. A built site never carries one.
 */
export const STORE_THUMB_PARAM = "thumb";

/** The store and path a site URL names. */
export interface StoreRef {
  store: string;
  path: string;
}

/**
 * Read a `/storage/<store>/<path>` URL, or null for any other value. The query and hash are dropped
 * and the path is decoded once. Whether the project declares the store is the caller's question.
 *
 * @param {string} url - An authored or requested URL
 * @returns {StoreRef | null}
 */
export function parseStoreUrl(url: string): StoreRef | null {
  if (!url.startsWith(STORE_URL_ROOT)) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(splitRefSuffix(url).path.slice(STORE_URL_ROOT.length));
  } catch {
    return null;
  }
  const slash = decoded.indexOf("/");
  const store = slash === -1 ? decoded : decoded.slice(0, slash);
  // A trailing slash names a folder, and no folder is a file.
  if (slash === -1 || decoded.endsWith("/") || !STORE_NAME.test(store)) {
    return null;
  }
  const path = cleanStorePath(decoded.slice(slash + 1));
  return path === null ? null : { path, store };
}

/** How many requests {@link eachStoreRequest} has in progress: enough to hide a round trip. */
const REQUESTS_AT_ONCE = 8;

/**
 * Ask a store about each item, a few at a time, answering in the order asked. A folder of a
 * thousand documents asked for all at once is refused by some services and slows the rest.
 */
export async function eachStoreRequest<Item, Answer>(
  items: readonly Item[],
  ask: (item: Item) => Promise<Answer>,
): Promise<Answer[]> {
  const answers: Answer[] = [];
  for (let start = 0; start < items.length; start += REQUESTS_AT_ONCE) {
    const some = items.slice(start, start + REQUESTS_AT_ONCE);
    answers.push(...(await Promise.all(some.map((item) => ask(item)))));
  }
  return answers;
}

/** Every entry of one folder (`""` is the root), page by page. */
export async function listStoreFolder(store: AssetStore, dir: string): Promise<StoreEntry[]> {
  const entries: StoreEntry[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.list(dir, cursor);
    entries.push(...page.entries);
    ({ cursor } = page);
  } while (cursor !== undefined);
  return entries;
}

/** Every file of a store, one level of folders at a time. Never names the reserved area. */
export async function listStoreFiles(store: AssetStore): Promise<StoreEntry[]> {
  const files: StoreEntry[] = [];
  let level = [""];
  while (level.length > 0) {
    const listed = await eachStoreRequest(level, (dir) => listStoreFolder(store, dir));
    level = [];
    for (const entry of listed.flat()) {
      if (entry.type === "file") {
        files.push(entry);
      } else {
        level.push(entry.path);
      }
    }
  }
  return files;
}
