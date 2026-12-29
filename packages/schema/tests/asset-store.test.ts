import { describe, expect, test } from "bun:test";
import {
  StoreError,
  cleanStorePath,
  isReservedStorePath,
  parseStoreUrl,
  storeUrl,
} from "../src/asset-store";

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
