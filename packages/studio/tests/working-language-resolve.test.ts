/**
 * The working language on every class resolve Studio posts (studio.md §20.6).
 *
 * What the cases defend: each door that posts a class entry (the canvas's repeater bake, its
 * route-bound bake, and the `$paths` picker through the platform and through the plain fetch) sends
 * the working language as `$locale` while one is chosen, and sends none under All languages or on a
 * project in one language, since a backend refuses a `$locale` the project does not declare. And a
 * changed language asks again: the bake and the picker are cached, and a cache that did not know
 * the language would go on answering with the last one's lists.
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
import { invalidateParamValues, loadParamValues, resolveParamBoundState } from "../src/page-params";
import { documentBase } from "../src/canvas/canvas-origin";
import type { JsonObject, JsonValue, JxMutableNode } from "@jxsuite/schema/types";

/** The bodies the backend was asked to resolve, oldest first. */
let asked: JsonObject[] = [];

/** Where the canvas is served: a real origin, so a page's URL can be formed under it. */
const CANVAS_URL = "http://localhost:5173/canvas.html";

function installResolver(): void {
  installMockPlatform({
    canvasUrl: CANVAS_URL,
    resolveClass: (body: JsonObject): Promise<JsonValue> => {
      asked.push(body);
      return Promise.resolve([{ data: {}, id: `${String(body.$locale ?? "every")}-entry` }]);
    },
  });
}

beforeEach(() => {
  resetStudioState({ projectConfig: { i18n: FOUR_LANGUAGES } });
  setWorkingLanguage("");
  invalidateRepeaterSources();
  invalidateParamValues();
  asked = [];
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
  /* Posted as the page posts its own entry, with its URL as `$base`: the backend reads the
     language from the page's path first, so the candidates are the entries the page can find. */
  test("posts the working language with the page's URL as $base", async () => {
    setWorkingLanguage("es");
    const values = await loadParamValues("pages/videos/[slug].json", { contentType: "videos" });
    expect(values).toEqual({ slug: ["es-entry"] });
    expect(asked[0]).toEqual({
      $base: new URL("pages/videos/[slug].json", documentBase()).href,
      $locale: "es",
      $prototype: "ContentCollection",
      $src: CONTENT_COLLECTION_CLASS,
      contentType: "videos",
    });
  });

  /* The review's case: an unprefixed page under `prefix-except-default` is served in English, so
     it is the page's URL, not the working language alone, that decides which slugs it is offered. */
  test("names the page under prefix-except-default, so its own language wins", async () => {
    resetStudioState({
      projectConfig: { i18n: { ...FOUR_LANGUAGES, routing: "prefix-except-default" } },
      projectRoot: "site",
    });
    installResolver();
    setWorkingLanguage("es");
    await loadParamValues("pages/videos/[slug].json", { contentType: "videos" });
    expect(asked[0]?.$locale).toBe("es");
    expect(String(asked[0]?.$base)).toBe(
      new URL("pages/videos/[slug].json", documentBase("site")).href,
    );
  });

  test("posts no $base for a block that names no page", async () => {
    setWorkingLanguage("es");
    await loadParamValues(null, { contentType: "videos" });
    expect(asked[0]).not.toHaveProperty("$base");
  });

  test("posts no $base when the document base cannot be formed", async () => {
    // A canvas on a custom scheme has an opaque origin, so no URL can be formed under it.
    installMockPlatform({
      canvasUrl: "jx-studio://app/canvas.html",
      resolveClass: (body: JsonObject): Promise<JsonValue> => {
        asked.push(body);
        return Promise.resolve([]);
      },
    });
    setWorkingLanguage("es");
    await loadParamValues("pages/videos/[slug].json", { contentType: "videos" });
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
    expect(asked.map((body) => body.$locale ?? null)).toEqual(["es", null]);
    expect(every).toEqual({ slug: ["every-entry"] });
  });

  test("posts it through the plain fetch on a platform with no resolveClass", async () => {
    // The harness platform has no `resolveClass` of its own.
    installMockPlatform({ canvasUrl: CANVAS_URL });
    setWorkingLanguage("bn");
    const posted: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (_resource: RequestInfo | URL, init?: RequestInit) => {
        posted.push(String(init?.body));
        return Response.json([{ data: {}, id: "bn-entry" }]);
      },
      { preconnect: realFetch.preconnect },
    );
    try {
      const values = await loadParamValues("pages/videos/[slug].json", { contentType: "videos" });
      expect(values).toEqual({ slug: ["bn-entry"] });
      expect(posted).toHaveLength(1);
      expect(posted[0]).toContain('"$locale":"bn"');
      expect(posted[0]).toContain('"$base":');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
