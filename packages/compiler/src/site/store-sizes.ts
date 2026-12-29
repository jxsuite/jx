/**
 * Store-sizes — an image's optimized sizes, made when it is added rather than by the next build
 * (specs/storage.md §6.2).
 *
 * The sizes are the ones the build would make from the same settings, by the same code, so a build
 * finds them all and downloads nothing.
 */

import type { AssetStore, StoreEntry } from "@jxsuite/schema/asset-store";
import { loadCache, saveCache } from "./image-cache.ts";
import type { ImageConfig } from "./image-optimizer.ts";
import { hasImageSizes } from "./image-transform.ts";
import { loadProjectConfig } from "./site-loader.ts";
import { StoreMedia } from "./store-media.ts";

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
  /* SAFETY: `loadProjectConfig` spreads its `images` defaults under the author's block, so every
     required member is there. */
  const config = loadProjectConfig(projectRoot).config.images as ImageConfig;
  if (!config.optimize || config.service === "cloudflare") {
    return false;
  }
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
    throw new Error(warnings.join(" "));
  }
  return true;
}
