import { describe, expect, test } from "bun:test";
import {
  StoreError,
  cleanStorePath,
  eachStoreRequest,
  isReservedStorePath,
  listStoreFiles,
  listStoreFolder,
  parseStoreUrl,
  storeUrl,
} from "../src/asset-store";
import type { AssetStore, StoreEntry } from "../src/asset-store";

describe("cleanStorePath", () => {
  test("keeps an addressable path, dropping one trailing slash", () => {
    expect(cleanStorePath("a/b c/é.jpg")).toBe("a/b c/é.jpg");
    expect(cleanStorePath("projects/")).toBe("projects");
  });

  test.each([
    "",
    "/",
    "/a",
    "a//b",
    "a//",
    ".",
    "a/./b",
    "../a",
    "a/..",
    String.raw`a\b`,
    "a%2Fb",
    "%2e%2e/a",
    "a\u0000b",
    "a\nb",
  ])("refuses %j", (path) => {
    expect(cleanStorePath(path)).toBeNull();
  });
});

test("isReservedStorePath matches the folder in any case, and nothing that only starts like it", () => {
  expect(["_jx", "_jx/variants/a", "_JX/a"].map((path) => isReservedStorePath(path))).toEqual([
    true,
    true,
    true,
  ]);
  expect(["_jxs/a", "a/_jx/b", "jx"].map((path) => isReservedStorePath(path))).toEqual([
    false,
    false,
    false,
  ]);
});

describe("store URLs", () => {
  test("round-trip a path that needs escaping", () => {
    const url = storeUrl("media", "Spring 2026/50% off #1?.jpg");
    expect(url).toBe("/storage/media/Spring%202026/50%25%20off%20%231%3F.jpg");
    expect(parseStoreUrl(url)).toEqual({ path: "Spring 2026/50% off #1?.jpg", store: "media" });
  });

  test("survive a CSS url() and a quoted attribute", () => {
    const url = storeUrl("media", "it's (1).jpg");
    expect(url).toBe("/storage/media/it%27s%20%281%29.jpg");
    expect(parseStoreUrl(url)).toEqual({ path: "it's (1).jpg", store: "media" });
  });

  test("ignore a query and a hash", () => {
    expect(parseStoreUrl("/storage/media/a.jpg?v=1#top")).toEqual({
      path: "a.jpg",
      store: "media",
    });
  });

  test.each([
    "/images/a.jpg",
    "https://example.com/storage/media/a.jpg",
    "/storage/media",
    "/storage/media/",
    "/storage/media/folder/",
    "/storage/Media/a.jpg",
    "/storage//a.jpg",
    "/storage/media/../a.jpg",
    "/storage/media/%2e%2e/a.jpg",
    "/storage/media/%252e%252e/a.jpg",
    "/storage/media/%zz.jpg",
  ])("%s names no file in a store", (url) => {
    expect(parseStoreUrl(url)).toBeNull();
  });
});

test("StoreError carries a code and its cause", () => {
  const cause = new Error("socket closed");
  const error = new StoreError("unavailable", "no answer", { cause });
  expect(error).toMatchObject({ cause, code: "unavailable", name: "StoreError" });
});

test("a folder is listed to its last page", async () => {
  const entry = (path: string): StoreEntry => ({
    modified: "",
    path,
    revision: "1",
    size: 1,
    type: "file",
  });
  const asked: (string | undefined)[] = [];
  const list: AssetStore["list"] = async (dir, cursor) => {
    asked.push(cursor);
    return await Promise.resolve(
      cursor === undefined
        ? { cursor: "2", entries: [entry(`${dir}/a`)] }
        : { entries: [entry(`${dir}/b`)] },
    );
  };
  // SAFETY: listing is all this reads of a store.
  const entries = await listStoreFolder({ list } as AssetStore, "in");
  expect(entries.map(({ path }) => path)).toEqual(["in/a", "in/b"]);
  expect(asked).toEqual([undefined, "2"]);
});

test("requests go out a few at a time and are answered in order", async () => {
  let open = 0;
  let most = 0;
  const answers = await eachStoreRequest(
    Array.from({ length: 20 }, (_, i) => i),
    async (item) => {
      open += 1;
      most = Math.max(most, open);
      await Bun.sleep(item % 3);
      open -= 1;
      return item * 2;
    },
  );
  expect(answers).toEqual(Array.from({ length: 20 }, (_, i) => i * 2));
  expect(most).toBe(8);
});

test("a store is read whole, level by level", async () => {
  const entry = (path: string, type: StoreEntry["type"]): StoreEntry => ({
    modified: "",
    path,
    revision: "1",
    size: 1,
    type,
  });
  const folders = new Map([
    ["", [entry("a", "file"), entry("in", "directory")]],
    ["in", [entry("in/deep", "directory"), entry("in/b", "file")]],
    ["in/deep", [entry("in/deep/c", "file")]],
  ]);
  const list: AssetStore["list"] = (dir) => Promise.resolve({ entries: folders.get(dir) ?? [] });
  // SAFETY: listing is all this reads of a store.
  const files = await listStoreFiles({ list } as AssetStore);
  expect(files.map(({ path }) => path)).toEqual(["a", "in/b", "in/deep/c"]);
});

test("a StoreError from another copy of this module is one", () => {
  // What a provider's own bundle throws: the same brand on a class this process did not define.
  const foreign = Object.assign(new Error("no such file"), {
    code: "not-found",
    [Symbol.for("@jxsuite/schema/StoreError")]: true,
  });
  expect(foreign instanceof StoreError).toBe(true);
  expect(new StoreError("denied", "no") instanceof StoreError).toBe(true);
  for (const other of [new Error("no such file"), null, undefined, "not-found"]) {
    expect(other instanceof StoreError).toBe(false);
  }
});
