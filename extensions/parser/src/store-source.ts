/**
 * Store-source — a content type whose documents are in an external store (specs/storage.md §8).
 *
 * The documents are copied to a directory under `.cache/content/`, at the paths they have in the
 * store, and the collection loads from there as it would from any directory: one loader, one set of
 * rules. Media is not copied. A reference to it becomes the store's own URL, once the store has
 * said the file is there.
 *
 * Node-only, like the loader it serves.
 */

import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, rename, rm } from "node:fs/promises";
import { dirname, extname, join, posix, relative, resolve } from "node:path";
import { LOCALE_PLACEHOLDER, splitRefSuffix } from "@jxsuite/schema/asset-paths";
import {
  cleanStorePath,
  eachStoreRequest,
  isReservedStorePath,
  listStoreFolder,
  storeUrl,
} from "@jxsuite/schema/asset-store";
import type { AssetStore, StoreEntry } from "@jxsuite/schema/asset-store";
import { isRef } from "@jxsuite/schema/guards";
import type { ContentTypeSchema } from "@jxsuite/schema/types";
import { isNonRelativeRef, rewriteEntryRefs } from "./asset-refs.ts";
import type { AssetRewriter } from "./asset-refs.ts";
import type { ExcludeMatcher } from "./content-rules.ts";
import type { ContentLoaderEntry, ContentTypeDef } from "./types.ts";

/** How a content type names its store. */
const STORE_POINTER = /^#\/storage\/([^/]+)$/;

/** The store a content type reads from, or null for one that reads the project's own files. */
export function storeNameOf(type: string, def: ContentTypeDef): string | null {
  const { store } = def;
  if (store === undefined) {
    return null;
  }
  const name = isRef(store) ? STORE_POINTER.exec(store.$ref)?.[1] : undefined;
  if (name === undefined) {
    throw new Error(
      `Content type "${type}": "store" must name an entry of "storage", as ` +
        `{ "$ref": "#/storage/<name>" }, got ${JSON.stringify(store)}`,
    );
  }
  return name;
}

/**
 * A content type's `source` as a path in its store: `""` for the whole store, which is also what a
 * type that gives no source reads.
 */
export function storeSourceOf(type: string, source: string | undefined): string {
  const written = (source ?? "").replace(/^(?:\.?\/)+/, "").replace(/\/+$/, "");
  if (written === "" || written === ".") {
    return "";
  }
  const clean = cleanStorePath(written);
  if (clean === null || isReservedStorePath(clean)) {
    throw new Error(`Content type "${type}": "${source}" is not a path in a store`);
  }
  return clean;
}

/**
 * The source with `{locale}` replaced by the folder the store has for that locale, matched without
 * regard to case as a local one is, or by the locale's own spelling when it has none.
 */
export async function storeLocaleSource(
  store: AssetStore,
  source: string,
  locale: string,
): Promise<string> {
  const before = source.slice(0, source.indexOf(LOCALE_PLACEHOLDER));
  const parent = before.slice(0, Math.max(0, before.lastIndexOf("/")));
  const spelled = (spelling: string) => source.replaceAll(LOCALE_PLACEHOLDER, spelling);
  const wanted = `${before}${locale}`;
  const siblings = await listStoreFolder(store, parent);
  const matches = siblings
    .map(({ path }) => path)
    .filter((path) => path.toLowerCase() === wanted.toLowerCase());
  const found = matches.includes(wanted) ? wanted : matches[0];
  return spelled(found === undefined ? locale : found.slice(before.length));
}

/** What a source holds in its store. */
export interface StoreTree {
  files: ReadonlyMap<string, StoreEntry>;
  folders: ReadonlySet<string>;
}

/** Everything under a source, less the folders `exclude` hides whole. */
async function treeOf(
  store: AssetStore,
  source: string,
  exclude: ExcludeMatcher,
): Promise<StoreTree> {
  const files = new Map<string, StoreEntry>();
  const folders = new Set<string>([source]);
  let level = [source];
  while (level.length > 0) {
    const listed = await eachStoreRequest(level, (dir) => listStoreFolder(store, dir));
    level = [];
    for (const entry of listed.flat()) {
      if (entry.type === "file") {
        files.set(entry.path, entry);
      } else if (!folders.has(entry.path)) {
        folders.add(entry.path);
        if (!exclude.excludesDir(withinSource(source, entry.path) ?? "")) {
          level.push(entry.path);
        }
      }
    }
  }
  return { files, folders };
}

/** A store path relative to a source, or null when it is outside it. */
export function withinSource(source: string, path: string): string | null {
  if (source === "") {
    return path;
  }
  return path.startsWith(`${source}/`) ? path.slice(source.length + 1) : null;
}

/** A source's documents, on disk where the loader can read them. */
export interface StoreDocuments {
  /** The directory that stands for the store's root. */
  dir: string;
  /** The source, relative to `dir`. */
  source: string;
  tree: StoreTree;
}

/** What {@link mirrorDocuments} copies. */
export interface MirrorRequest {
  store: AssetStore;
  /** From {@link storeSourceOf}, with any `{locale}` settled. */
  source: string;
  /** Absolute project root. */
  root: string;
  /** What tells this copy from every other one in the project: the content type and locale. */
  key: readonly (string | undefined)[];
  /** The extensions of the files that are documents. */
  extensions: readonly string[];
  exclude: ExcludeMatcher;
}

/**
 * Copy a source's documents under `.cache/content/`, and take away the ones the store no longer
 * has.
 *
 * Every document is fetched before the directory is touched, so a store that fails half way leaves
 * the last copy whole.
 */
export async function mirrorDocuments(request: MirrorRequest): Promise<StoreDocuments> {
  const { exclude, key, root, source, store } = request;
  const single = extname(source) !== "";
  let tree: StoreTree;
  if (single) {
    const entry = await store.stat(source);
    if (entry?.type !== "file") {
      throw new Error(`store "${store.name}" has no file "${source}"`);
    }
    tree = { files: new Map([[source, entry]]), folders: new Set() };
  } else {
    tree = await treeOf(store, source, exclude);
  }
  const documents = [...tree.files.values()].filter(
    ({ path }) =>
      single ||
      (request.extensions.includes(extname(path).toLowerCase()) &&
        exclude.excludedBy(withinSource(source, path) ?? path) === undefined),
  );
  refuseFoldedNames(store.name, documents);

  const name = createHash("sha256")
    .update(JSON.stringify([store.name, ...key]))
    .digest("hex");
  const dir = resolve(root, ".cache", "content", name.slice(0, 16));
  const copies = await eachStoreRequest(documents, async (entry) => ({
    from: await store.materialize(entry),
    to: insideOf(dir, entry.path),
  }));
  await mkdir(dir, { recursive: true });
  const wanted = new Set(copies.map(({ to }) => to));
  for (const old of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const path = join(old.parentPath, old.name);
    if (old.isFile() && !wanted.has(path)) {
      await rm(path, { force: true });
    }
  }
  for (const { from, to } of copies) {
    await mkdir(dirname(to), { recursive: true });
    // Renamed into place, so another process reading the collection never sees half a document.
    const partial = `${to}.${randomUUID()}.partial`;
    await copyFile(from, partial);
    await rename(partial, to);
  }
  return { dir, source: source === "" ? "." : source, tree };
}

/** Two documents one disk would write to one file, as macOS and Windows do by default. */
function refuseFoldedNames(store: string, documents: readonly StoreEntry[]): void {
  const seen = new Map<string, string>();
  for (const { path } of documents) {
    const folded = path.toLowerCase();
    const prior = seen.get(folded);
    if (prior !== undefined) {
      throw new Error(
        `store "${store}" has "${prior}" and "${path}", which differ only in letter case. ` +
          `Rename one of them.`,
      );
    }
    seen.set(folded, path);
  }
}

/** Where a store path is under a directory. A name only Windows reads as a drive is refused. */
function insideOf(dir: string, path: string): string {
  const target = resolve(dir, path);
  if (relative(dir, target).replaceAll("\\", "/") !== path) {
    throw new Error(`"${path}" cannot be copied to this computer's disk`);
  }
  return target;
}

/** A document's entries, and the folder of the store it is in. */
export interface StoreDocument {
  folder: string;
  entries: ContentLoaderEntry[];
}

/** The files a source's documents refer to, as the store has them. */
export class StoreReferences {
  readonly #store: AssetStore;
  readonly #source: string;
  readonly #exclude: ExcludeMatcher;
  /** Whether each path that was asked about is a file. */
  readonly #known = new Map<string, boolean>();
  /** The store cannot be asked: a file it was never seen to lack is taken to be there. */
  readonly #offline: boolean;

  constructor(
    store: AssetStore,
    source: string,
    exclude: ExcludeMatcher,
    { offline = false, tree }: { offline?: boolean; tree?: StoreTree } = {},
  ) {
    this.#store = store;
    this.#source = source;
    this.#exclude = exclude;
    this.#offline = offline;
    for (const path of tree?.files.keys() ?? []) {
      this.#known.set(path, true);
    }
  }

  /**
   * Ask the store about every file the documents refer to that a listing did not already name.
   * Rewriting is synchronous, so this comes first.
   */
  async learn(documents: readonly StoreDocument[], schema?: ContentTypeSchema): Promise<void> {
    const asked = new Set<string>();
    for (const { entries, folder } of documents) {
      const note: AssetRewriter = (value) => {
        const path = referencedPath(value, folder);
        if (path !== null && !this.#known.has(path)) {
          asked.add(path);
        }
        return null;
      };
      rewriteEntryRefs(entries, note, "", schema);
    }
    if (this.#offline) {
      return;
    }
    await eachStoreRequest([...asked], async (path) => {
      const entry = await this.#store.stat(path);
      this.#known.set(path, entry?.type === "file");
    });
  }

  /** What the references of a document in `folder` become. */
  rewriter(folder: string): AssetRewriter {
    return (value, onProblem) => {
      const path = referencedPath(value, folder);
      if (path === null) {
        return null;
      }
      const within = withinSource(this.#source, path);
      if (within !== null && this.#exclude.excludedBy(within) !== undefined) {
        onProblem(value, "refused");
        return null;
      }
      if (!(this.#known.get(path) ?? this.#offline)) {
        onProblem(value, "missing");
        return null;
      }
      return storeUrl(this.#store.name, path) + splitRefSuffix(value).suffix;
    };
  }
}

/** The store path a relative reference in `folder` names, or null when it names none. */
function referencedPath(value: string, folder: string): string | null {
  if (isNonRelativeRef(value)) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(splitRefSuffix(value).path);
  } catch {
    return null;
  }
  const path = cleanStorePath(posix.join(folder, decoded));
  return path === null || isReservedStorePath(path) ? null : path;
}
