import { installMockPlatform } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  invalidateLayoutCache,
  invalidateLayoutCacheFor,
  isLayoutFile,
  resolveLayoutDoc,
} from "../src/site-context";

beforeEach(() => {
  invalidateLayoutCache();
});

describe("resolveLayoutDoc", () => {
  test("reads a .jxn layout as the same document", async () => {
    const { state } = installMockPlatform();
    state.files.set("layouts/base.jxn", "// The shell.\ndiv {\n    slot\n}\n");
    expect(await resolveLayoutDoc("./layouts/base.jxn")).toEqual({
      children: [{ tagName: "slot" }],
      tagName: "div",
    });
  });

  test("returns a clone from the cache on repeated resolution", async () => {
    const { state } = installMockPlatform();
    state.files.set(
      "layouts/base.json",
      JSON.stringify({ children: [{ tagName: "slot" }], tagName: "div" }),
    );

    const first = await resolveLayoutDoc("./layouts/base.json");
    expect(first).not.toBeNull();
    // Second resolution hits the in-memory cache (and returns a distinct clone).
    const second = await resolveLayoutDoc("layouts/base.json");
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });

  test("returns null when the layout file cannot be read", async () => {
    installMockPlatform();
    const result = await resolveLayoutDoc("./layouts/missing.json");
    expect(result).toBeNull();
  });
});

describe("invalidateLayoutCacheFor", () => {
  /** Cache `path` as a layout, then change its file on disk behind the cache. */
  async function cacheThenEdit(path: string, files: Map<string, string>) {
    files.set(path, JSON.stringify({ tagName: "div" }));
    expect(await resolveLayoutDoc(path)).toEqual({ tagName: "div" });
    files.set(path, JSON.stringify({ tagName: "main" }));
  }

  test("a change to a layout drops the copy read before it", async () => {
    const { state } = installMockPlatform();
    await cacheThenEdit("layouts/base.json", state.files);
    expect(invalidateLayoutCacheFor(["./layouts/base.json"])).toBe(true);
    expect(await resolveLayoutDoc("layouts/base.json")).toEqual({ tagName: "main" });
  });

  test("a change under components/ drops it, and so does a batch that cannot say", async () => {
    const { state } = installMockPlatform();
    await cacheThenEdit("layouts/base.json", state.files);
    expect(invalidateLayoutCacheFor(["components/card.json"])).toBe(true);
    expect(await resolveLayoutDoc("layouts/base.json")).toEqual({ tagName: "main" });

    state.files.set("layouts/base.json", JSON.stringify({ tagName: "aside" }));
    expect(invalidateLayoutCacheFor()).toBe(true);
    expect(await resolveLayoutDoc("layouts/base.json")).toEqual({ tagName: "aside" });
  });

  test("a layout kept outside layouts/ is dropped when its own file changes", async () => {
    const { state } = installMockPlatform();
    await cacheThenEdit("frames/shell.json", state.files);
    expect(invalidateLayoutCacheFor(["frames/shell.json"])).toBe(true);
    expect(await resolveLayoutDoc("frames/shell.json")).toEqual({ tagName: "main" });
  });

  test("a change elsewhere keeps the cache", async () => {
    const { state } = installMockPlatform();
    await cacheThenEdit("layouts/base.json", state.files);
    expect(invalidateLayoutCacheFor(["pages/index.json", "public/logo.png"])).toBe(false);
    expect(await resolveLayoutDoc("layouts/base.json")).toEqual({ tagName: "div" });
  });
});

describe("isLayoutFile", () => {
  test("names files under layouts/, however the path is spelled", () => {
    expect(isLayoutFile("layouts/frame.json")).toBe(true);
    expect(isLayoutFile("./layouts/partials/bare.json")).toBe(true);
    expect(isLayoutFile("pages/layouts/about.json")).toBe(false);
    expect(isLayoutFile("components/card.json")).toBe(false);
  });
});
