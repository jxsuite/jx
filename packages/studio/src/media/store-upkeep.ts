/// <reference lib="dom" />
/**
 * Upkeep of the optimized sizes an external store keeps (specs/storage.md §6.2, §6.3), as its
 * Settings entry offers it: make the ones its images lack, and remove the ones whose image is
 * gone.
 *
 * Neither writes to the project. The host does the work, and a pass over a store's images goes on
 * there when Settings is closed.
 */

import { STORAGE_SECTION_KEY } from "@jxsuite/schema/asset-store";
import { errorMessage } from "@jxsuite/schema/parse";
import { getPlatform } from "../platform";
import { showConfirmDialog } from "../ui/layers";
import { mountPushPlanSurface } from "../surfaces/push-plan";
import type { PushPlanSurfaceHandle, PushStepRow } from "../surfaces/push-plan";
import type { DataConnectionTestResult, MediaStoreUpkeep } from "../types";
import type { MediaStoreOptimizeProgress } from "@jxsuite/protocol";

/** How often a running pass is asked how far it is. */
const ASK_AGAIN_MS = 1000;

/** The host's upkeep of stores, or null where it has none. */
function storeUpkeep(): MediaStoreUpkeep | null {
  return getPlatform().mediaStoreUpkeep ?? null;
}

/** Whether a settings section's entries are stores this host can look after. */
export function upkeepAvailable(sectionKey: string): boolean {
  return sectionKey === STORAGE_SECTION_KEY && storeUpkeep() !== null;
}

const images = (count: number) => (count === 1 ? "1 image" : `${count} images`);

const sizes = (count: number) => (count === 1 ? "1 optimized size" : `${count} optimized sizes`);

/** What a finished pass did, in one sentence. */
function outcomeOf(pass: MediaStoreOptimizeProgress): DataConnectionTestResult {
  const { error, failures, made } = pass;
  if (error !== undefined) {
    return { error, ok: false };
  }
  const [first] = failures;
  if (first) {
    return {
      error: `Made the sizes of ${images(made)}. ${images(failures.length)} failed, starting with ${first.path}: ${first.error}`,
      ok: false,
    };
  }
  return {
    detail:
      made === 0
        ? "Every image already has its optimized sizes."
        : `Made the optimized sizes of ${images(made)}.`,
    ok: true,
  };
}

/** What the button says while a pass runs. */
function progressLabel({ done, total }: MediaStoreOptimizeProgress): string {
  return total === 0 ? "Reading the store…" : `Optimizing ${done} of ${total}…`;
}

/**
 * Make the sizes a store's images lack, saying how far it is until it ends.
 *
 * @param {string} store
 * @param {(label: string) => boolean} onProgress - Shows a label; false once nobody is looking
 * @param {number} [askAgainMs] - Injectable for tests
 * @returns {Promise<DataConnectionTestResult | null>} The outcome; null when nobody is looking
 */
export async function optimizeStoreImages(
  store: string,
  onProgress: (label: string) => boolean,
  askAgainMs = ASK_AGAIN_MS,
): Promise<DataConnectionTestResult | null> {
  const upkeep = storeUpkeep();
  if (upkeep === null) {
    return { error: "This backend makes no optimized sizes.", ok: false };
  }
  try {
    let pass = await upkeep.optimize(store);
    while (pass.running) {
      if (!onProgress(progressLabel(pass))) {
        return null;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, askAgainMs);
      });
      pass = await upkeep.progress(store);
    }
    return outcomeOf(pass);
  } catch (error) {
    return { error: errorMessage(error), ok: false };
  }
}

/** One row for each image that is gone: its name, how big it was, and how many sizes it left. */
function goneImages(paths: readonly string[]): PushStepRow[] {
  const folders = new Map<string, string[]>();
  for (const path of paths) {
    const slash = path.lastIndexOf("/");
    const folder = path.slice(0, slash);
    folders.set(folder, [...(folders.get(folder) ?? []), path.slice(slash + 1)]);
  }
  return [...folders].map(([folder, files]) => {
    // `<name>-<width>-<recipe>.<format>` in `<key>-<W>x<H>` (specs/storage.md §6.1).
    const name = (files[0] ?? "").replace(/-\d+-[0-9a-z]+\.[0-9a-z]+$/, "");
    const [, width = "?", height = "?"] = /-(\d+)x(\d+)$/.exec(folder) ?? [];
    const summary = `${name}, ${width} × ${height}: ${sizes(files.length)}`;
    return { key: folder, kind: "drop", summary };
  });
}

/**
 * List the sizes whose image is gone, and remove them once the author agrees.
 *
 * @param {string} store
 * @returns {Promise<DataConnectionTestResult | null>} The outcome; null when the author declined
 */
export async function removeUnusedSizes(store: string): Promise<DataConnectionTestResult | null> {
  const upkeep = storeUpkeep();
  if (upkeep === null) {
    return { error: "This backend keeps no optimized sizes.", ok: false };
  }
  try {
    const { paths } = await upkeep.prune({ dryRun: true, store });
    if (paths.length === 0) {
      return { detail: "No unused size is more than 30 days old.", ok: true };
    }
    const lists: PushPlanSurfaceHandle[] = [];
    const agreed = await showConfirmDialog(
      `Remove ${sizes(paths.length)} from ${store}?`,
      "The images they were made from are gone or were replaced. A site you published before then may still use them, so publish it first. This can't be undone.",
      {
        confirmLabel: "Remove",
        destructive: true,
        island: (host) => {
          const view = { errors: [], steps: goneImages(paths), warnings: [] };
          lists.push(mountPushPlanSurface(host, view));
        },
      },
    );
    for (const list of lists) {
      list.dispose();
    }
    if (!agreed) {
      return null;
    }
    const removed = await upkeep.prune({ dryRun: false, store });
    return { detail: `Removed ${sizes(removed.paths.length)}.`, ok: true };
  } catch (error) {
    return { error: errorMessage(error), ok: false };
  }
}
