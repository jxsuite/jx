/**
 * The reserved area: optimized sizes in `_jx/variants/` (specs/storage.md §6.1).
 *
 * There is no manifest. A folder's name says which original its files were made from and how big it
 * is; a file's name says its width, its encoder settings and its format. So a listing is the index,
 * two writers cannot corrupt one, and an interrupted upload only leaves sizes to make later.
 */

import { createHash } from "node:crypto";
import { RESERVED_STORE_DIR, StoreError, eachStoreRequest } from "@jxsuite/schema/asset-store";
import type {
  DerivedStore,
  PruneOptions,
  StoreEntry,
  StoredVariant,
  StoredVariants,
  VariantFile,
} from "@jxsuite/schema/asset-store";
import type { StoreCache } from "./cache.ts";
import type { StoreBackend } from "./provider.ts";

const VARIANTS_DIR = `${RESERVED_STORE_DIR}/variants`;
const FOLDER = /^(?<key>[0-9a-f]{24})-(?<width>\d+)x(?<height>\d+)$/;
const FILE = /-(?<width>\d+)-(?<recipe>[0-9a-z]+)\.(?<format>[a-z0-9]+)$/;
/** A size never changes, so whoever fetches one may keep it for a year. */
const IMMUTABLE = "public, max-age=31536000, immutable";
const DAY_MS = 86_400_000;

/** A stored size, with the date its removal is decided by. */
interface IndexedVariant extends StoredVariant {
  modified: string;
}

interface IndexedOriginal {
  dir: string;
  width: number;
  height: number;
  /** Null until the folder has been listed. */
  variants: IndexedVariant[] | null;
}

/**
 * What an original's sizes are filed under: its bytes where the service gives a digest, so an exact
 * copy or a renamed file finds them, and otherwise this revision at this path.
 */
export function sourceKey(source: StoreEntry): string {
  const identity = source.digest ? ["digest", source.digest] : [source.path, source.revision];
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 24);
}

/** An original's name as a readable part of a URL that needs no escaping. */
function stemOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "");
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug === "" ? "image" : slug;
}

/** Every file under a folder. A folder that is not there holds none. */
export async function walkBackend(
  backend: StoreBackend,
  dir: string,
  skip: (path: string) => boolean,
): Promise<StoreEntry[]> {
  const files: StoreEntry[] = [];
  const pending = [dir];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const entry of await listFolder(backend, next)) {
      if (skip(entry.path)) {
        continue;
      }
      if (entry.type === "directory") {
        pending.push(entry.path);
      } else {
        files.push(entry);
      }
    }
  }
  return files;
}

async function listFolder(backend: StoreBackend, dir: string): Promise<StoreEntry[]> {
  const entries: StoreEntry[] = [];
  let cursor: string | undefined;
  do {
    try {
      const page = await backend.list(dir, cursor);
      entries.push(...page.entries);
      ({ cursor } = page);
    } catch (error) {
      if (error instanceof StoreError && error.code === "not-found") {
        return [];
      }
      throw error;
    }
  } while (cursor !== undefined);
  return entries;
}

function indexedVariant(entry: StoreEntry): IndexedVariant[] {
  const match = FILE.exec(entry.path)?.groups;
  return entry.type === "file" && match?.format && match.recipe
    ? [
        {
          format: match.format,
          modified: entry.modified,
          path: entry.path,
          recipe: match.recipe,
          width: Number(match.width),
        },
      ]
    : [];
}

export class VariantStore implements DerivedStore {
  readonly #open: () => StoreBackend;
  readonly #cache: StoreCache;
  readonly #originals: () => Promise<StoreEntry[]>;
  #index: Promise<Map<string, IndexedOriginal>> | null = null;

  /**
   * @param {() => StoreBackend} open - The connection, opened on first use
   * @param {StoreCache} cache
   * @param {() => Promise<StoreEntry[]>} originals - Every file outside the reserved area
   */
  constructor(open: () => StoreBackend, cache: StoreCache, originals: () => Promise<StoreEntry[]>) {
    this.#open = open;
    this.#cache = cache;
    this.#originals = originals;
  }

  async find(source: StoreEntry): Promise<StoredVariants | null> {
    const index = await this.#load();
    const original = index.get(sourceKey(source));
    if (!original) {
      return null;
    }
    const variants = await this.#variantsOf(original);
    return variants.length === 0 ? null : answer(original, variants);
  }

  async put(
    source: StoreEntry,
    dimensions: { width: number; height: number },
    files: readonly VariantFile[],
  ): Promise<StoredVariants> {
    const index = await this.#load();
    const key = sourceKey(source);
    const { height, width } = dimensions;
    let original = index.get(key);
    if (!original) {
      original = { dir: `${VARIANTS_DIR}/${key}-${width}x${height}`, height, variants: [], width };
      index.set(key, original);
    }
    const variants = await this.#variantsOf(original);
    const stem = stemOf(source.path);
    for (const file of files) {
      const have = variants.some(
        (v) => v.width === file.width && v.recipe === file.recipe && v.format === file.format,
      );
      if (have) {
        continue;
      }
      const path = `${original.dir}/${stem}-${file.width}-${file.recipe}.${file.format}`;
      try {
        await this.#open().write(path, file.body, {
          cacheControl: IMMUTABLE,
          ifAbsent: true,
          mediaType: file.mediaType,
        });
      } catch (error) {
        // Another machine stored the same size first. The name is the same, so the bytes are too.
        if (!(error instanceof StoreError && error.code === "exists")) {
          throw error;
        }
      }
      const { format, recipe } = file;
      const modified = new Date().toISOString();
      variants.push({ format, modified, path, recipe, width: file.width });
    }
    return answer(original, variants);
  }

  materialize(variant: StoredVariant): Promise<string> {
    const { path } = variant;
    return this.#cache.materialize({
      path,
      read: () => this.#open().read(path),
      revision: "immutable",
    });
  }

  async prune({ dryRun = false, olderThanDays }: PruneOptions): Promise<string[]> {
    // Read again rather than trusted: another machine may have added sizes since.
    this.#index = null;
    const index = await this.#load();
    const cutoff = Date.now() - olderThanDays * DAY_MS;
    const stale = new Map<string, IndexedVariant[]>();
    for (const [key, original] of index) {
      const variants = await this.#variantsOf(original);
      /* A size whose age is unknown is kept: removing one the live site uses cannot be undone, and
         keeping one costs its bytes. */
      stale.set(
        key,
        variants.filter((v) => Date.parse(v.modified) < cutoff),
      );
    }
    // Originals are listed last, so one added while the sizes were being read still counts.
    for (const source of await this.#originals()) {
      stale.delete(sourceKey(source));
    }
    const paths = [...stale.values()].flat().map((variant) => variant.path);
    if (!dryRun) {
      this.#index = null;
      await eachStoreRequest(paths, (path) => this.#open().remove(path));
    }
    return paths;
  }

  #load(): Promise<Map<string, IndexedOriginal>> {
    if (!this.#index) {
      const loading = this.#readIndex();
      this.#index = loading;
      // A failed listing is not kept, and the next ask tries again.
      loading.catch(() => {
        this.#index = null;
      });
    }
    return this.#index;
  }

  async #readIndex(): Promise<Map<string, IndexedOriginal>> {
    const backend = this.#open();
    const index = new Map<string, IndexedOriginal>();
    const originalAt = (dir: string, variants: IndexedVariant[] | null) => {
      const match = FOLDER.exec(dir.slice(dir.lastIndexOf("/") + 1))?.groups;
      if (match?.key) {
        const original = {
          dir,
          height: Number(match.height),
          variants,
          width: Number(match.width),
        };
        index.set(match.key, original);
      }
    };
    if (backend.walk) {
      const folders = new Map<string, IndexedVariant[]>();
      for (const file of await backend.walk(VARIANTS_DIR)) {
        const dir = file.path.slice(0, file.path.lastIndexOf("/"));
        folders.set(dir, [...(folders.get(dir) ?? []), ...indexedVariant(file)]);
      }
      for (const [dir, variants] of folders) {
        originalAt(dir, variants);
      }
      return index;
    }
    for (const entry of await listFolder(backend, VARIANTS_DIR)) {
      if (entry.type === "directory") {
        originalAt(entry.path, null);
      }
    }
    return index;
  }

  async #variantsOf(original: IndexedOriginal): Promise<IndexedVariant[]> {
    if (original.variants === null) {
      const listed = await listFolder(this.#open(), original.dir);
      // A second ask may have finished first, and its list may already have gained a size.
      original.variants ??= listed.flatMap((entry) => indexedVariant(entry));
    }
    return original.variants;
  }
}

function answer(original: IndexedOriginal, variants: readonly IndexedVariant[]): StoredVariants {
  return {
    height: original.height,
    variants: variants.map(({ format, path, recipe, width }) => ({ format, path, recipe, width })),
    width: original.width,
  };
}
