/**
 * The project page index the canvas reads for `$page.alternates` (canvas/page-index.ts): the
 * project's routed pages, read once, kept until a page changes or the project does.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { installMockPlatform, resetStudioState } from "./harness";
import {
  invalidatePageIndex,
  invalidatePageIndexFor,
  projectPageIndex,
} from "../src/canvas/page-index";

const ABOUT = JSON.stringify({ $translationKey: "about", children: [] });

describe("projectPageIndex", () => {
  beforeEach(() => {
    invalidatePageIndex();
  });

  test("indexes the project's routed pages with the keys they declare", async () => {
    resetStudioState({ isSiteProject: true, projectRoot: "/site" });
    installMockPlatform(
      {},
      {
        "layouts/base.json": "{}",
        "pages/about.json": ABOUT,
        "pages/blog/[slug].json": "{}",
        "pages/blog/_card.json": "{}",
      },
    );
    const index = await projectPageIndex();
    expect(index).toEqual([
      { params: [], sourcePath: "pages/about.json", translationKey: "about", urlPattern: "/about" },
      { params: ["slug"], sourcePath: "pages/blog/[slug].json", urlPattern: "/blog/:slug" },
    ]);
  });

  test("keeps the index until it is invalidated, and then reads the pages again", async () => {
    resetStudioState({ isSiteProject: true, projectRoot: "/site" });
    installMockPlatform({}, { "pages/about.json": ABOUT });
    const first = await projectPageIndex();
    expect(await projectPageIndex()).toBe(first);
    invalidatePageIndex();
    expect(await projectPageIndex()).not.toBe(first);
  });

  test("a different project root is a different index", async () => {
    resetStudioState({ isSiteProject: true, projectRoot: "/one" });
    installMockPlatform({}, { "pages/about.json": ABOUT });
    const one = await projectPageIndex();
    resetStudioState({ isSiteProject: true, projectRoot: "/two" });
    expect(await projectPageIndex()).not.toBe(one);
  });

  test("a page that cannot be read declares no key and is still listed", async () => {
    resetStudioState({ isSiteProject: true, projectRoot: "/site" });
    installMockPlatform({}, { "pages/about.json": ABOUT });
    const index = await projectPageIndex();
    expect(index.map((entry) => entry.sourcePath)).toEqual(["pages/about.json"]);
  });

  test("a project with no pages has an empty index", async () => {
    resetStudioState({ isSiteProject: true, projectRoot: "/empty" });
    installMockPlatform({}, {});
    expect(await projectPageIndex()).toEqual([]);
  });
});

describe("invalidatePageIndexFor", () => {
  beforeEach(() => {
    invalidatePageIndex();
  });

  test("drops the kept index for a batch that touches pages/, and keeps it for one that does not", async () => {
    resetStudioState({ isSiteProject: true, projectRoot: "/site" });
    installMockPlatform({}, { "pages/about.json": ABOUT });
    const first = await projectPageIndex();
    expect(invalidatePageIndexFor(["layouts/base.json"])).toBe(false);
    expect(await projectPageIndex()).toBe(first);
    expect(invalidatePageIndexFor(["./pages/about.json"])).toBe(true);
    expect(await projectPageIndex()).not.toBe(first);
  });

  test("a batch that cannot say what changed drops the index", async () => {
    resetStudioState({ isSiteProject: true, projectRoot: "/site" });
    installMockPlatform({}, { "pages/about.json": ABOUT });
    const first = await projectPageIndex();
    expect(invalidatePageIndexFor()).toBe(true);
    expect(await projectPageIndex()).not.toBe(first);
  });
});

describe("a page the platform cannot read", () => {
  beforeEach(() => {
    invalidatePageIndex();
  });

  test("is listed without a key", async () => {
    resetStudioState({ isSiteProject: true, projectRoot: "/unreadable" });
    installMockPlatform(
      { readFile: () => Promise.reject(new Error("gone")) },
      {
        "pages/about.json": ABOUT,
      },
    );
    const index = await projectPageIndex();
    expect(index).toEqual([{ params: [], sourcePath: "pages/about.json", urlPattern: "/about" }]);
  });
});
