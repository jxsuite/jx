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

const { makeStoreSizes, optimizeStore, pruneStore } = await import("../src/site/store-sizes.ts");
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

test("a pass makes the sizes of every image that lacks them, in every folder", async () => {
  await add("deck.jpg");
  await add("spring/pier.jpg");
  await add("spring/tour.mp4");
  await add("spring/may/dock.jpg");
  const said: string[] = [];
  const first = await optimizeStore(store, root, {
    onProgress: ({ done, made, total }) => said.push(`${done}/${total} ${made}`),
  });
  expect(first).toEqual({ done: 3, failures: [], made: 3, total: 3 });
  expect(said).toEqual(["0/3 0", "1/3 1", "2/3 2", "3/3 3"]);
  expect(Object.keys(loadCache(root).entries)).toHaveLength(3);

  // Everything is there, so nothing is downloaded, asked about or encoded again.
  processImage.mockClear();
  store.asked();
  expect(await optimizeStore(store, root)).toMatchObject({ made: 0, total: 3 });
  expect(processImage).not.toHaveBeenCalled();
  expect(store.asked().filter((call) => /^(?:get|put|stat)/.test(call))).toEqual([]);
});

test("a pass serves a store whose builds make its sizes", async () => {
  store.variants = "build";
  await add("deck.jpg");
  expect(await optimizeStore(store, root)).toMatchObject({ made: 1 });
});

test("an image replaced during a pass does not get the sizes of its new bytes", async () => {
  await add("deck.jpg");
  const pass = optimizeStore(store, root, {
    turn: (work) => {
      store.files.set("deck.jpg", "other bytes");
      return work();
    },
  });
  expect(await pass).toMatchObject({ done: 1, failures: [], made: 0 });
  expect(store.sizes.size).toBe(0);
});

test("an image that cannot be read is passed over, and a store that refuses ends the pass", async () => {
  await add("broken.jpg");
  await add("deck.jpg");
  processImage.mockImplementationOnce(() =>
    Promise.reject(new Error(`${root}/.cache/1f.jpg: not an image`)),
  );
  expect(await optimizeStore(store, root)).toEqual({
    done: 2,
    failures: [{ error: "not an image", path: "broken.jpg" }],
    made: 1,
    total: 2,
  });
  await add("other.jpg");
  await add("more.jpg");
  processImage.mockClear();
  store.refuses = new StoreError("denied", "The key may not write.");
  await expect(optimizeStore(store, root)).rejects.toThrow("does not let this build add files");
  expect(processImage).toHaveBeenCalledTimes(1);
});

test("a pass that could keep nothing says why before it reads the store", async () => {
  store.writes = false;
  await expect(optimizeStore(store, root)).rejects.toThrow("does not allow this connection");
  configure({ optimize: false });
  await expect(optimizeStore(store, root)).rejects.toThrow('"images" settings make no sizes');
  store.variants = "site";
  await expect(optimizeStore(store, root)).rejects.toThrow('"variants": "site"');
  expect(store.asked()).toEqual([]);
});

test("unused sizes are kept for thirty days", async () => {
  store.unused = ["_jx/variants/a"];
  expect(await pruneStore(store, true)).toEqual(store.unused);
  await pruneStore(store, false);
  expect(store.asked()).toEqual(["list sizes older than 30", "remove sizes older than 30"]);
});
