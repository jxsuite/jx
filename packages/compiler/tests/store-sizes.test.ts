/** An added image's sizes, made for its store at once (specs/storage.md §6.2). */

import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoreError } from "@jxsuite/schema/asset-store";
import type { StoreEntry } from "@jxsuite/schema/asset-store";
import type { JsonObject } from "@jxsuite/schema/types";
import { installFakeBinding, processImage, resetFakeSource } from "./_fake-binding";
import { FakeStore } from "./_fake-store.ts";

installFakeBinding();

const { makeStoreSizes } = await import("../src/site/store-sizes.ts");
const { _testResetNpmCacheBase, _testSetNpmCacheBase, loadCache } =
  await import("../src/site/image-cache.ts");

const TMP = mkdtempSync(join(tmpdir(), "jx-store-sizes-"));
let count = 0;
let root = "";
let store: FakeStore;

function configure(images: JsonObject = {}) {
  const config = { images: { formats: ["webp"], widths: [320, 640], ...images }, name: "Sizes" };
  writeFileSync(join(root, "project.json"), JSON.stringify(config));
}

/** Put a file in the store, and answer its entry. */
async function add(path: string): Promise<StoreEntry> {
  store.files.set(path, `bytes of ${path}`);
  const entry = await store.stat(path);
  store.asked();
  return entry!;
}

beforeEach(() => {
  count += 1;
  root = join(TMP, `site-${count}`);
  mkdirSync(root);
  _testSetNpmCacheBase(join(TMP, `cache-${count}`));
  resetFakeSource();
  processImage.mockClear();
  store = new FakeStore(join(root, ".cache"));
  configure();
});

afterAll(() => {
  _testResetNpmCacheBase();
  rmSync(TMP, { force: true, recursive: true });
});

test("an added image has the build's sizes, recorded for the build to find", async () => {
  const entry = await add("deck.jpg");
  expect(await makeStoreSizes(store, entry, root)).toBe(true);
  const { variants } = store.sizes.get(entry.revision)!;
  expect(variants.map(({ format, width }) => `${width}.${format}`)).toContain("320.webp");
  expect(Object.keys(loadCache(root).entries).length).toBeGreaterThan(0);

  // Asked for again, there is nothing left to make.
  processImage.mockClear();
  await makeStoreSizes(store, entry, root);
  expect(processImage).not.toHaveBeenCalled();
});

test("nothing is made where nothing would be used", async () => {
  expect(await makeStoreSizes(store, await add("tour.mp4"), root)).toBe(false);
  const deck = await add("deck.jpg");
  configure({ optimize: false });
  expect(await makeStoreSizes(store, deck, root)).toBe(false);
  configure({ service: "cloudflare" });
  expect(await makeStoreSizes(store, deck, root)).toBe(false);
  configure();
  store.variants = "build";
  expect(await makeStoreSizes(store, deck, root)).toBe(false);
  expect(store.asked()).toEqual([]);
});

test("a file replaced or removed meanwhile is left to its newer self", async () => {
  const entry = await add("deck.jpg");
  store.files.set("deck.jpg", "other bytes");
  expect(await makeStoreSizes(store, entry, root)).toBe(false);
  store.files.delete("deck.jpg");
  expect(await makeStoreSizes(store, entry, root)).toBe(false);
  expect(processImage).not.toHaveBeenCalled();
});

test("a store that refuses the sizes is reported", async () => {
  store.refuses = new StoreError("denied", "The key may not write.");
  await expect(makeStoreSizes(store, await add("deck.jpg"), root)).rejects.toThrow(
    "does not let this build add files",
  );
});
