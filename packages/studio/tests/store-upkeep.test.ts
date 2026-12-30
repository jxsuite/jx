/** Optimizing a store's images and removing its unused sizes, as Settings asks for them. */

import {
  flush,
  installMockPlatform,
  mountOverlayLayers,
  pressDialog,
  resetStudioState,
  topDialog,
} from "./harness";
import { afterEach, beforeAll, expect, test } from "bun:test";
import type { MediaStoreOptimizeProgress, MediaStorePruneRequest } from "@jxsuite/protocol";
import { optimizeStoreImages, removeUnusedSizes, upkeepAvailable } from "../src/media/store-upkeep";
import { initLayers } from "../src/ui/layers";

beforeAll(() => {
  mountOverlayLayers();
  initLayers();
});
afterEach(() => {
  resetStudioState();
});

const idle: MediaStoreOptimizeProgress = {
  done: 0,
  failures: [],
  made: 0,
  running: false,
  total: 0,
};

/** A host whose pass goes through these states, one for each time it is asked. */
function installPass(...states: Partial<MediaStoreOptimizeProgress>[]) {
  const next = () => Promise.resolve({ ...idle, ...states.shift() });
  installMockPlatform({
    mediaStoreUpkeep: {
      optimize: next,
      progress: next,
      prune: () => Promise.resolve({ paths: [] }),
    },
  });
}

/** Run a pass to its end, and answer its labels and its outcome. */
async function pass(looking = true) {
  const labels: string[] = [];
  const outcome = await optimizeStoreImages(
    "media",
    (label) => {
      labels.push(label);
      return looking;
    },
    0,
  );
  return { labels, outcome };
}

test("only a store's section has upkeep, and only on a host that does it", () => {
  installPass();
  expect(upkeepAvailable("storage")).toBe(true);
  expect(upkeepAvailable("connections")).toBe(false);
  installMockPlatform();
  expect(upkeepAvailable("storage")).toBe(false);
});

test("a pass says how far it is, then what it made", async () => {
  installPass({ running: true }, { done: 3, running: true, total: 9 }, { made: 4 });
  expect(await pass()).toEqual({
    labels: ["Reading the store…", "Optimizing 3 of 9…"],
    outcome: { detail: "Made the optimized sizes of 4 images.", ok: true },
  });
  installPass(idle);
  const { outcome } = await pass();
  expect(outcome?.detail).toBe("Every image already has its optimized sizes.");
});

test("a pass that failed says why, and one nobody watches is left to the host", async () => {
  installPass({ failures: [{ error: "not an image", path: "a.jpg" }], made: 2 });
  const some = await pass();
  expect(some.outcome).toEqual({
    error: "Made the sizes of 2 images. 1 image failed, starting with a.jpg: not an image",
    ok: false,
  });
  installPass({ error: "The key was refused." });
  const none = await pass();
  expect(none.outcome).toEqual({ error: "The key was refused.", ok: false });
  installPass({ running: true });
  const unwatched = await pass(false);
  expect(unwatched.outcome).toBeNull();
});

const FOLDER = "_jx/variants/0123456789abcdef01234567-4000x3000";
const PATHS = [`${FOLDER}/red-deck-640-a1b2.webp`, `${FOLDER}/red-deck-1280-a1b2.webp`, "_jx/odd"];

function installPrune(paths: string[]) {
  const asked: MediaStorePruneRequest[] = [];
  installMockPlatform({
    mediaStoreUpkeep: {
      optimize: () => Promise.reject(new Error("The server is gone.")),
      progress: () => Promise.reject(new Error("The server is gone.")),
      prune: (request) => {
        asked.push(request);
        return Promise.resolve({ paths });
      },
    },
  });
  return asked;
}

test("unused sizes are listed by the image they were made from, and removed on agreement", async () => {
  const asked = installPrune(PATHS);
  const removing = removeUnusedSizes("media");
  await flush(4);
  const dialog = topDialog();
  expect(dialog?.getAttribute("headline")).toBe("Remove 3 optimized sizes from media?");
  const rows = [...(dialog?.querySelectorAll('[part="step"]') ?? [])];
  expect(rows.map((row) => row.textContent)).toEqual([
    "red-deck, 4000 × 3000: 2 optimized sizes",
    "odd, ? × ?: 1 optimized size",
  ]);
  pressDialog("confirm");
  expect(await removing).toEqual({ detail: "Removed 3 optimized sizes.", ok: true });
  expect(asked.map(({ dryRun }) => dryRun)).toEqual([true, false]);
});

test("declining removes nothing, and nothing to remove asks nothing", async () => {
  const asked = installPrune(PATHS);
  const removing = removeUnusedSizes("media");
  await flush(4);
  pressDialog("cancel");
  expect(await removing).toBeNull();
  expect(asked).toEqual([{ dryRun: true, store: "media" }]);
  installPrune([]);
  expect(await removeUnusedSizes("media")).toMatchObject({ ok: true });
});

test("a host that fails, or does no upkeep, is an answer and not a crash", async () => {
  installPrune([]);
  const failed = await pass();
  expect(failed.outcome).toEqual({ error: "The server is gone.", ok: false });
  installMockPlatform({
    mediaStoreUpkeep: {
      optimize: () => Promise.resolve(idle),
      progress: () => Promise.resolve(idle),
      prune: () => Promise.reject(new Error("The key was refused.")),
    },
  });
  expect(await removeUnusedSizes("media")).toEqual({ error: "The key was refused.", ok: false });
  installMockPlatform();
  const none = await pass();
  expect(none.outcome).toMatchObject({ ok: false });
  expect(await removeUnusedSizes("media")).toMatchObject({ ok: false });
});
