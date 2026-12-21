/**
 * The working language on every class resolve Studio posts (studio.md §20.6).
 *
 * What the cases defend: each door that posts a class entry (the canvas's repeater bake, its
 * route-bound bake, and the `$paths` picker's titles and its expansion request) sends the working
 * language as `$locale` while one is chosen, and sends none under All languages or on a project in
 * one language, since a backend refuses a `$locale` the project does not declare. And a changed
 * language asks again: the bake and the picker are cached, and a cache that did not know the
 * language would go on answering with the last one's lists.
 */
import {
  CONTENT_COLLECTION_CLASS,
  enableContentExtension,
  installMockPlatform,
  resetStudioState,
} from "./harness";
import { refreshFormats } from "../src/format/format-host";
import { FOUR_LANGUAGES } from "./shared-fixtures";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setWorkingLanguage, withWorkingLanguage } from "../src/i18n/working-language";
import { bakeRepeaterSources, invalidateRepeaterSources } from "../src/canvas/repeater-sources";
import {
  invalidateParamValues,
  loadParamLabels,
  loadParamValues,
  resolveParamBoundState,
} from "../src/page-params";
import { documentBase } from "../src/canvas/canvas-origin";
import type { JsonObject, JsonValue, JxMutableNode } from "@jxsuite/schema/types";
import type { ResolvePathsRequest, ResolvePathsResult } from "@jxsuite/protocol/types";

/** The bodies the backend was asked to resolve, oldest first. */
let asked: JsonObject[] = [];

/** The `$paths` expansions the backend was asked for, oldest first. */
let expanded: ResolvePathsRequest[] = [];

/** The backend's `$paths` expansion: one entry named for the language it was asked in. */
function expandPaths(request: ResolvePathsRequest): Promise<ResolvePathsResult> {
  expanded.push(request);
  return Promise.resolve({ entries: [{ slug: `${request.locale ?? "every"}-entry` }] });
}

/** Where the canvas is served: a real origin, so a page's URL can be formed under it. */
const CANVAS_URL = "http://localhost:5173/canvas.html";

function installResolver(): void {
  installMockPlatform({
    canvasUrl: CANVAS_URL,
    resolveClass: (body: JsonObject): Promise<JsonValue> => {
      asked.push(body);
      return Promise.resolve([{ data: {}, id: `${String(body.$locale ?? "every")}-entry` }]);
    },
    resolvePaths: expandPaths,
  });
}

beforeEach(() => {
  resetStudioState({ projectConfig: { i18n: FOUR_LANGUAGES } });
  setWorkingLanguage("");
  invalidateRepeaterSources();
  invalidateParamValues();
  asked = [];
  expanded = [];
  installResolver();
  enableContentExtension();
});

afterEach(() => {
  setWorkingLanguage("");
  refreshFormats();
});

describe("withWorkingLanguage", () => {
  test("adds the working language as $locale, canonical", () => {
    setWorkingLanguage("BN");
    expect(withWorkingLanguage<JsonObject>({ $src: "x" })).toEqual({ $locale: "bn", $src: "x" });
  });

  test("leaves the body alone under All languages", () => {
    const body = { $src: "x" };
    expect(withWorkingLanguage(body)).toBe(body);
  });

  test("sends none on a project in one language, whatever is stored", () => {
    resetStudioState({ projectConfig: { i18n: { defaultLocale: "en", locales: ["en"] } } });
    setWorkingLanguage("en");
    expect(withWorkingLanguage({ $src: "x" })).toEqual({ $src: "x" });
  });

  test("sends none for a stored tag the project no longer declares", () => {
    setWorkingLanguage("fr");
    expect(withWorkingLanguage({ $src: "x" })).toEqual({ $src: "x" });
  });
});

/** A layout that lists a collection: no language of its own, so the working one decides. */
const LAYOUT: JxMutableNode = {
  children: [{ $prototype: "Array", items: { $ref: "#/state/videos" }, map: { tagName: "li" } }],
  state: {
    videos: {
      $prototype: "ContentCollection",
      $src: "@jxsuite/parser/ContentCollection.class.json",
      contentType: "videos",
    },
  },
  tagName: "main",
};

describe("the canvas's repeater bake", () => {
  test("posts the working language with the entry", async () => {
    setWorkingLanguage("es");
    const baked = await bakeRepeaterSources(LAYOUT, ["videos"], "/layouts/base.json");
    expect(asked).toEqual([
      {
        $base: "/layouts/base.json",
        $locale: "es",
        $prototype: "ContentCollection",
        $src: "@jxsuite/parser/ContentCollection.class.json",
        contentType: "videos",
      },
    ]);
    expect(baked.renderDoc.state?.videos).toEqual([{ data: {}, id: "es-entry" }]);
  });

  test("posts none under All languages", async () => {
    await bakeRepeaterSources(LAYOUT, ["videos"]);
    expect(asked[0]).not.toHaveProperty("$locale");
  });

  test("asks again when the working language changes, without dropping the cache", async () => {
    setWorkingLanguage("es");
    await bakeRepeaterSources(LAYOUT, ["videos"]);
    await bakeRepeaterSources(LAYOUT, ["videos"]);
    expect(asked).toHaveLength(1);

    setWorkingLanguage("bn");
    const baked = await bakeRepeaterSources(LAYOUT, ["videos"]);
    expect(asked.map((body) => body.$locale)).toEqual(["es", "bn"]);
    expect(baked.renderDoc.state?.videos).toEqual([{ data: {}, id: "bn-entry" }]);
  });
});

describe("the route-bound bake", () => {
  test("posts the working language with the substituted entry", async () => {
    setWorkingLanguage("ar");
    const doc: JxMutableNode = {
      state: { video: { $prototype: "ContentEntry", $src: "@x/E.class.json", id: "intro" } },
      tagName: "main",
    };
    await resolveParamBoundState(doc, ["video"], "/pages/videos/[slug].json");
    expect(asked).toEqual([
      {
        $base: "/pages/videos/[slug].json",
        $locale: "ar",
        $prototype: "ContentEntry",
        $src: "@x/E.class.json",
        id: "intro",
      },
    ]);
  });
});

describe("the $paths picker", () => {
  /* The values are the backend's expansion, asked with the page and the working language: the
     backend reads the language from the page's path first, as the resolve proxy reads `$base`. */
  test("asks for the values with the page and the working language", async () => {
    setWorkingLanguage("es");
    const values = await loadParamValues("pages/videos/[slug].json", { contentType: "videos" });
    expect(values).toEqual({ slug: ["es-entry"] });
    expect(expanded).toEqual([
      { locale: "es", page: "pages/videos/[slug].json", paths: { contentType: "videos" } },
    ]);
  });

  test("names no language under All languages", async () => {
    await loadParamValues("pages/videos/[slug].json", { contentType: "videos" });
    expect(expanded[0]).not.toHaveProperty("locale");
  });

  /* The titles are read as the page reads its own entry (studio.md §20.6): with its URL as
     `$base` and the working language as `$locale`. */
  test("reads the titles with the working language and the page's URL as $base", async () => {
    setWorkingLanguage("es");
    await loadParamLabels("pages/videos/[slug].json", { contentType: "videos" });
    expect(asked[0]).toEqual({
      $base: new URL("pages/videos/[slug].json", documentBase()).href,
      $locale: "es",
      $prototype: "ContentCollection",
      $src: CONTENT_COLLECTION_CLASS,
      contentType: "videos",
    });
  });

  test("names the page under prefix-except-default, so its own language can win", async () => {
    resetStudioState({
      projectConfig: { i18n: { ...FOUR_LANGUAGES, routing: "prefix-except-default" } },
      projectRoot: "site",
    });
    installResolver();
    setWorkingLanguage("es");
    await loadParamLabels("pages/videos/[slug].json", { contentType: "videos" });
    expect(asked[0]?.$locale).toBe("es");
    expect(String(asked[0]?.$base)).toBe(
      new URL("pages/videos/[slug].json", documentBase("site")).href,
    );
    expect(expanded[0]?.page).toBe("pages/videos/[slug].json");
  });

  test("posts no $base for a block that names no page", async () => {
    setWorkingLanguage("es");
    await loadParamLabels(null, { contentType: "videos" });
    expect(asked[0]).not.toHaveProperty("$base");
    expect(expanded[0]).not.toHaveProperty("page");
  });

  test("posts no $base when the document base cannot be formed", async () => {
    // A canvas on a custom scheme has an opaque origin, so no URL can be formed under it.
    installMockPlatform({
      canvasUrl: "jx-studio://app/canvas.html",
      resolveClass: (body: JsonObject): Promise<JsonValue> => {
        asked.push(body);
        return Promise.resolve([]);
      },
      resolvePaths: expandPaths,
    });
    setWorkingLanguage("es");
    await loadParamLabels("pages/videos/[slug].json", { contentType: "videos" });
    expect(asked[0]).not.toHaveProperty("$base");
    expect(asked[0]?.$locale).toBe("es");
  });

  test("reads the candidates again for another working language", async () => {
    const paths = { contentType: "videos" };
    setWorkingLanguage("es");
    await loadParamValues("pages/videos/[slug].json", paths);
    await loadParamValues("pages/videos/[slug].json", paths);
    setWorkingLanguage("");
    const every = await loadParamValues("pages/videos/[slug].json", paths);
    expect(expanded.map((request) => request.locale ?? null)).toEqual(["es", null]);
    expect(every).toEqual({ slug: ["every-entry"] });
  });

  test("reads no titles on a platform with no resolveClass", async () => {
    // The harness platform has no `resolveClass` of its own.
    installMockPlatform({ canvasUrl: CANVAS_URL, resolvePaths: expandPaths });
    setWorkingLanguage("bn");
    const paths = { contentType: "videos" };
    expect(await loadParamLabels("pages/videos/[slug].json", paths)).toEqual({});
    expect(await loadParamValues("pages/videos/[slug].json", paths)).toEqual({
      slug: ["bn-entry"],
    });
  });
});
