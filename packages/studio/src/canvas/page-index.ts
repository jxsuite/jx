/**
 * The project's page index, as the canvas reads it: every routed page with the `$translationKey` it
 * declares (`@jxsuite/site/page-index`). A page's `$page.alternates` is its translation set in this
 * index (§4.1), so the canvas and the live preview answer with one derivation.
 *
 * The index reads each page's text, so it is kept between renders and dropped when a page changes
 * on disk, or when the project changes. {@link invalidatePageIndex} and
 * {@link invalidatePageIndexFor} are the ways it is dropped.
 *
 * @docs studio/interface/canvas
 */

import { pageIndex } from "@jxsuite/site/page-index";
import type { IndexedPage, PageIO } from "@jxsuite/site/page-index";
import { scanLibrary } from "../browse/library-model";
import { getPlatform } from "../platform";
import { projectState } from "../store";

/** The index of one project root, read once and kept until it is invalidated. */
let cached: { root: string; index: IndexedPage[] } | null = null;

/** Counts invalidations, so a read that began before one is not kept after it. */
let generation = 0;

/** Drop the kept index: the next {@link projectPageIndex} reads every page again. */
export function invalidatePageIndex(): void {
  cached = null;
  generation += 1;
}

/**
 * Drop the kept index when a batch of changed files can make it wrong: one that touches `pages/`,
 * or a batch that cannot say what changed.
 *
 * @param {readonly string[] | undefined} paths - Project-relative paths that changed
 * @returns {boolean} Whether the index was dropped
 */
export function invalidatePageIndexFor(paths?: readonly string[]): boolean {
  const touches =
    paths === undefined || paths.some((path) => path.replace(/^\.\//, "").startsWith("pages/"));
  if (touches) {
    invalidatePageIndex();
  }
  return touches;
}

/**
 * The project's routed pages with the keys they declare. Empty when no project is open. A read that
 * fails is not kept, so the next render reads the project again.
 *
 * @returns {Promise<IndexedPage[]>}
 */
export async function projectPageIndex(): Promise<IndexedPage[]> {
  const root = projectState?.projectRoot ?? "";
  if (cached?.root === root) {
    return cached.index;
  }
  const started = generation;
  const index = await readPageIndex();
  if (started === generation) {
    cached = { index, root };
  }
  return index;
}

/** Read the project's pages through the platform, and index them. */
async function readPageIndex(): Promise<IndexedPage[]> {
  const platform = getPlatform();
  const scan = await scanLibrary(["pages"], platform);
  const paths = scan.files.filter((file) => !file.media).map((file) => file.path);
  const io: PageIO = {
    paths: () => paths,
    read: async (path) => {
      try {
        return await platform.readFile(path);
      } catch {
        return null;
      }
    },
  };
  return pageIndex(io);
}
