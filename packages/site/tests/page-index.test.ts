import { describe, expect, test } from "bun:test";
import { resolveI18n } from "@jxsuite/schema/locale";
import { composePage, routeTable } from "../src/compose.ts";
import type { SiteIO } from "../src/compose.ts";
import { pageIndex, routeForPage, translationsFor } from "../src/page-index.ts";
import type { IndexedPage, PageIO } from "../src/page-index.ts";

/** A tree of files: the page index reads only what it is given. */
function treeOf(files: Record<string, string>): PageIO & SiteIO {
  return {
    paths: () => Object.keys(files),
    read: async (path) => files[path] ?? null,
  };
}

/* `JSON.stringify` leaves out an undefined key, so an undeclared translation key is simply absent. */
const page = (title: string, translationKey?: string): string =>
  JSON.stringify({
    $translationKey: translationKey,
    children: [{ tagName: "h1", children: [title] }],
    title,
  });

const { i18n } = resolveI18n({
  i18n: { defaultLocale: "en", locales: ["en", "fr-ca"] },
});

describe("pageIndex", () => {
  test("lists every routed page with its pattern, its dynamic names and its declared key", async () => {
    const index = await pageIndex(
      treeOf({
        "layouts/base.json": "{}",
        "pages/about.json": page("About"),
        "pages/blog/[slug].json": page("Post", "post"),
        "pages/blog/_card.json": page("Card"),
        "pages/fr-ca/about.json": page("À propos", "about"),
      }),
    );
    expect(index).toEqual([
      { params: [], sourcePath: "pages/about.json", urlPattern: "/about" },
      {
        params: ["slug"],
        sourcePath: "pages/blog/[slug].json",
        translationKey: "post",
        urlPattern: "/blog/:slug",
      },
      {
        params: [],
        sourcePath: "pages/fr-ca/about.json",
        translationKey: "about",
        urlPattern: "/fr-ca/about",
      },
    ]);
  });

  test("a page that does not parse declares no key, and a bare ./ path is read as its project path", async () => {
    const index = await pageIndex({
      paths: () => ["./pages/broken.json", "pages/notes.jxn"],
      read: async (path) =>
        path === "pages/broken.json" ? '{ "$translationKey": "about", NOT json' : null,
    });
    expect(index.map((entry) => entry.sourcePath)).toEqual([
      "pages/broken.json",
      "pages/notes.jxn",
    ]);
    expect(index.every((entry) => entry.translationKey === undefined)).toBe(true);
  });

  test("a .jxn page reads its key through the host's parser", async () => {
    const index = await pageIndex({
      paths: () => ["pages/docs.md"],
      parse: (path) => (path.endsWith(".md") ? { $translationKey: "docs", children: [] } : null),
      read: async () => "$translationKey: docs",
    });
    expect(index[0]?.translationKey).toBe("docs");
  });

  test("a non-native page reads no key without a parser", async () => {
    const index = await pageIndex({
      paths: () => ["pages/docs.md"],
      read: async () => "$translationKey: docs",
    });
    expect(index[0]?.translationKey).toBeUndefined();
  });

  test("a page whose text does not mention a key is not parsed at all", async () => {
    let parsed = 0;
    await pageIndex({
      paths: () => ["pages/plain.md"],
      parse: () => {
        parsed += 1;
        return null;
      },
      read: async () => "# plain",
    });
    expect(parsed).toBe(0);
  });
});

describe("routeForPage", () => {
  test("a static page is its own pattern, whatever params it is given", () => {
    expect(routeForPage("pages/about.json")).toEqual({
      _pathParams: {},
      sourcePath: "pages/about.json",
      urlPattern: "/about",
    });
    expect(routeForPage("./pages/about.json", { slug: "x" }).urlPattern).toBe("/about");
  });

  test("a dynamic page is concrete once a value is chosen, and the pattern before", () => {
    expect(routeForPage("pages/blog/[slug].json").urlPattern).toBe("/blog/:slug");
    expect(routeForPage("pages/blog/[slug].json", { slug: "hello" })).toEqual({
      _pathParams: { slug: "hello" },
      sourcePath: "pages/blog/[slug].json",
      urlPattern: "/blog/hello",
    });
  });

  test("a catch-all takes the value chosen under its bracket name, or the one no segment consumes", () => {
    expect(routeForPage("pages/docs/[...slug].json", { slug: "a/b" }).urlPattern).toBe("/docs/a/b");
    expect(routeForPage("pages/docs/[...slug].json", { rest: "a/b" }).urlPattern).toBe("/docs/a/b");
    expect(routeForPage("pages/docs/[...slug].json", {}).urlPattern).toBe("/docs/*");
  });

  test("a value a catch-all does not take leaves its named segment as the pattern", () => {
    expect(routeForPage("pages/[lang]/[...rest].json", { lang: "fr" }).urlPattern).toBe("/fr/*");
  });
});

describe("translationsFor", () => {
  const index: IndexedPage[] = [
    { params: [], sourcePath: "pages/about.json", urlPattern: "/about" },
    { params: [], sourcePath: "pages/fr-ca/about.json", urlPattern: "/fr-ca/about" },
    { params: ["slug"], sourcePath: "pages/blog/[slug].json", urlPattern: "/blog/:slug" },
    {
      params: ["slug"],
      sourcePath: "pages/fr-ca/blog/[slug].json",
      urlPattern: "/fr-ca/blog/:slug",
    },
    { params: [], sourcePath: "pages/notes.json", urlPattern: "/notes" },
  ];

  test("a static page's set lists it and its translation, each with its own URL", () => {
    expect(
      translationsFor(index, { sourcePath: "pages/about.json", urlPattern: "/about" }, {}, i18n),
    ).toEqual([
      { locale: "en", urlPattern: "/about" },
      { locale: "fr-CA", urlPattern: "/fr-ca/about" },
    ]);
  });

  test("a dynamic sibling answers for the chosen value, and is left out without one", () => {
    expect(
      translationsFor(
        index,
        { sourcePath: "pages/blog/[slug].json", urlPattern: "/blog/hello" },
        { slug: "hello" },
        i18n,
      ),
    ).toEqual([
      { locale: "en", urlPattern: "/blog/hello" },
      { locale: "fr-CA", urlPattern: "/fr-ca/blog/hello" },
    ]);
    expect(
      translationsFor(
        index,
        { sourcePath: "pages/blog/[slug].json", urlPattern: "/blog/:slug" },
        {},
        i18n,
      ),
    ).toEqual([{ locale: "en", urlPattern: "/blog/:slug" }]);
  });

  test("a page with no translation, or no locale config, has no set", () => {
    expect(
      translationsFor(index, { sourcePath: "pages/notes.json", urlPattern: "/notes" }, {}, i18n),
    ).toEqual([{ locale: "en", urlPattern: "/notes" }]);
    expect(
      translationsFor(index, { sourcePath: "pages/about.json", urlPattern: "/about" }, {}, null),
    ).toEqual([]);
    expect(
      translationsFor(
        index,
        { sourcePath: "pages/missing.json", urlPattern: "/missing" },
        {},
        i18n,
      ),
    ).toEqual([]);
  });

  test("the current page keeps the URL the caller gives it, even when it is not the pattern", () => {
    const [self] = translationsFor(
      index,
      { sourcePath: "pages/about.json", urlPattern: "/about/" },
      {},
      i18n,
    );
    expect(self).toEqual({ locale: "en", urlPattern: "/about/" });
  });
});

describe("composePage's translation set", () => {
  const files = {
    "pages/about.json": page("About", "about"),
    "pages/fr-ca/about.json": page("À propos", "about"),
  };
  const io: SiteIO = treeOf(files);
  const config = {
    i18n: { defaultLocale: "en", locales: ["en", "fr-ca"] },
    name: "Site",
  };

  test("gives $page.alternates the page's set, the same one the canvas derives", async () => {
    const route = routeTable(io.paths()).find((r) => r.sourcePath === "pages/about.json");
    if (!route) {
      throw new Error("the about page is routed");
    }
    const composed = await composePage(io, route, config, {});
    expect(composed.doc.state?.$page).toMatchObject({
      alternates: [{ url: "/about" }, { url: "/fr-ca/about" }],
    });
  });

  test("a project with no locale config composes no alternates", async () => {
    const route = routeTable(io.paths()).find((r) => r.sourcePath === "pages/about.json");
    if (!route) {
      throw new Error("the about page is routed");
    }
    const composed = await composePage(io, route, { name: "Site" }, {});
    expect(composed.doc.state?.$page).not.toHaveProperty("alternates");
  });
});
