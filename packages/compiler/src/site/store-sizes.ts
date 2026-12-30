/**
 * Store-sizes — optimized sizes kept in a store without a build: an image's when it is added
 * (specs/storage.md §6.2), those of every image a store already holds, and the removal of the ones
 * no image has any more (§6.3).
 *
 * The sizes are the ones the build would make from the same settings, by the same code, so a build
 * finds them all and downloads nothing.
 */

import { StoreError, listStoreFiles } from "@jxsuite/schema/asset-store";
import type { AssetStore, StoreEntry } from "@jxsuite/schema/asset-store";
import { errorMessage } from "@jxsuite/schema/parse";
import { loadCache, saveCache } from "./image-cache.ts";
import type { ImageConfig } from "./image-optimizer.ts";
import { hasImageSizes } from "./image-transform.ts";
import { loadProjectConfig } from "./site-loader.ts";
import { StoreMedia, hasStoredSizes } from "./store-media.ts";

/**
 * The project's image settings, or null when no build would use a stored size.
 *
 * @param {string} projectRoot
 */
function sizeSettings(projectRoot: string): ImageConfig | null {
  /* SAFETY: `loadProjectConfig` spreads its `images` defaults under the author's block, so every
     required member is there. */
  const config = loadProjectConfig(projectRoot).config.images as ImageConfig;
  return config.optimize && config.service !== "cloudflare" ? config : null;
}

/** Make the sizes a file lacks. False when it was replaced or removed since `entry` was read. */
async function makeSizes(
  store: AssetStore,
  entry: StoreEntry,
  projectRoot: string,
  config: ImageConfig,
): Promise<boolean> {
  const current = await store.stat(entry.path);
  if (current?.revision !== entry.revision) {
    return false;
  }
  const cache = loadCache(projectRoot);
  const media = new StoreMedia([store], { cache, complete: true, projectRoot });
  await media.image({ entry, store }, config);
  /* Read again: a build may have saved the manifest while this encoded. Recording the files lets a
     later build remove them, once no page uses them. */
  const saved = loadCache(projectRoot);
  for (const key of cache.touched ?? []) {
    const made = cache.entries[key];
    if (made) {
      saved.entries[key] = made;
    }
  }
  saveCache(projectRoot, saved);
  const { warnings } = media.problems();
  if (warnings.length > 0) {
    throw new StoreError("denied", warnings.join(" "));
  }
  return true;
}

/**
 * Make and store the sizes a file lacks. Does nothing for a file that has none, for a store that
 * keeps none on add, and for a file replaced or removed since `entry` was read.
 *
 * @param {AssetStore} store
 * @param {StoreEntry} entry - The file, as the write that added it answered
 * @param {string} projectRoot
 * @returns {Promise<boolean>} Whether the store now holds this file's sizes
 */
export async function makeStoreSizes(
  store: AssetStore,
  entry: StoreEntry,
  projectRoot: string,
): Promise<boolean> {
  if (store.variants !== "add" || !hasImageSizes(entry.path)) {
    return false;
  }
  const config = sizeSettings(projectRoot);
  return config !== null && (await makeSizes(store, entry, projectRoot, config));
}

/** How far a pass over a store's images is. */
export interface OptimizeProgress {
  /** The images in the store; 0 until it has been read. */
  total: number;
  /** The images looked at so far. */
  done: number;
  /** The images whose sizes this pass made. */
  made: number;
  /** The images whose sizes could not be made. */
  failures: { path: string; error: string }[];
}

export interface OptimizeOptions {
  /** Called with the pass's own progress object, once the store is read and after each image. */
  onProgress?: (progress: OptimizeProgress) => void;
  /**
   * Runs one image's encoding. A host that also makes sizes for added images puts it in the same
   * queue, so an author's upload waits for one image and not for the whole store.
   */
  turn?: (work: () => Promise<boolean>) => Promise<boolean>;
}

/** Whether a failure is the store's and so would be every other image's too. */
function stopsPass(cause: unknown): boolean {
  return cause instanceof Error && "code" in cause && STOPS.has(String(cause.code));
}

const STOPS: ReadonlySet<string> = new Set(["config", "denied", "unavailable", "unsupported"]);

/** Why an image failed, without the local copy's own name, which the encoder's message opens with. */
function reasonOf(cause: unknown, projectRoot: string): string {
  const message = errorMessage(cause);
  return message.startsWith(projectRoot) ? message.slice(message.indexOf(": ") + 2) : message;
}

/**
 * Make the sizes of every image in a store that lacks them, for files that got there by other means
 * than Studio. An image the encoder cannot read is recorded and passed over. A store that cannot be
 * read, or refuses the sizes, ends the pass.
 *
 * @param {AssetStore} store
 * @param {string} projectRoot
 * @param {OptimizeOptions} [options]
 * @returns {Promise<OptimizeProgress>}
 */
export async function optimizeStore(
  store: AssetStore,
  projectRoot: string,
  { onProgress, turn = (work) => work() }: OptimizeOptions = {},
): Promise<OptimizeProgress> {
  if (store.variants === "site") {
    throw new StoreError(
      "unsupported",
      `Store "${store.name}" has "variants": "site", so builds make its sizes and keep them in ` +
        `the site.`,
    );
  }
  const config = sizeSettings(projectRoot);
  if (config === null) {
    throw new StoreError(
      "unsupported",
      `The project's "images" settings make no sizes, so store "${store.name}" needs none.`,
    );
  }
  const { write } = await store.capabilities();
  if (!write) {
    throw new StoreError(
      "unsupported",
      `Store "${store.name}" does not allow this connection to add files.`,
    );
  }
  const files = await listStoreFiles(store);
  const images = files.filter(({ path }) => hasImageSizes(path));
  const progress: OptimizeProgress = { done: 0, failures: [], made: 0, total: images.length };
  onProgress?.(progress);
  for (const entry of images) {
    try {
      const complete = await hasStoredSizes({ entry, store }, config);
      if (!complete && (await turn(() => makeSizes(store, entry, projectRoot, config)))) {
        progress.made += 1;
      }
    } catch (error) {
      if (stopsPass(error)) {
        throw error;
      }
      progress.failures.push({ error: reasonOf(error, projectRoot), path: entry.path });
    }
    progress.done += 1;
    onProgress?.(progress);
  }
  return progress;
}

/** How long a size whose original is gone is kept (specs/storage.md §6.3). */
export const KEEP_SIZES_DAYS = 30;

/**
 * Remove the sizes no image of a store has any more, once they are old enough. Answers their paths.
 *
 * @param {AssetStore} store
 * @param {boolean} dryRun - Only say what would go
 * @returns {Promise<string[]>}
 */
export async function pruneStore(store: AssetStore, dryRun: boolean): Promise<string[]> {
  return await store.derived.prune({ dryRun, olderThanDays: KEEP_SIZES_DAYS });
}
