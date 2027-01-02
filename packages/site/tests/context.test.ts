/**
 * $site / $page injection — the state a page binds against, wherever it is rendered.
 *
 * Ported here with the module: a live renderer produces this same state, and a test that only ran
 * in the compiler's workspace would not notice a host that lost a field.
 */
import { describe, expect, test } from "bun:test";
import { localeLabel, resolveI18n } from "@jxsuite/schema/locale";
import { injectContext, injectSiteContext, pageDescription } from "../src/context.ts";
import { pagination } from "../src/pagination.ts";
import type { SiteRoute } from "../src/context.ts";
import type { JxDocument, JxHeadEntry, ProjectConfig } from "@jxsuite/schema/types";

/** A `<meta name=… content=…>` head entry. */
function meta(name: string, content: string): JxHeadEntry {
  return { attributes: { content, name }, tagName: "meta" };
}

describe("pageDescription", () => {
  test("ignores a link, a meta with property=description and a non-string content", () => {
    const head: JxHeadEntry[] = [
      { attributes: { href: "/x", name: "description" }, tagName: "link" },
      { attributes: { content: "P", property: "description" }, tagName: "meta" },
      { attributes: { content: true, name: "description" }, tagName: "meta" },
    ];
    expect(pageDescription(head)).toBeUndefined();
  });

  test("reads the last description meta", () => {
    expect(pageDescription([meta("description", "A"), meta("description", "B")])).toBe("B");
  });
});

describe("injectContext", () => {
  const baseProject = {
    name: "Test Site",
    url: "https://example.com",
  };

  const baseRoute: SiteRoute = {
    urlPattern: "/about",
  };

  test("injects $site context into state", () => {
    const doc: JxDocument = {};
    injectContext(doc, baseProject, baseRoute);
    expect(doc.state?.$site).toEqual({ name: "Test Site", url: "https://example.com" });
    const slashed: typeof doc = { tagName: "div" };
    injectContext(slashed, { ...baseProject, url: "https://example.com/" }, { urlPattern: "/" });
    expect(slashed.state?.$site).toMatchObject({ url: "https://example.com" });
  });

  test("injects $page context into state", () => {
    const doc: JxDocument = { title: "About Us" };
    injectContext(doc, baseProject, baseRoute);
    expect(doc.state?.$page).toEqual({ params: {}, title: "About Us", url: "/about" });
  });

  test("a paged route's pagination becomes $page.pagination", () => {
    const doc: JxDocument = {};
    const paging = pagination("/blog/*", 2, 10, 25);
    injectContext(doc, baseProject, { pagination: paging, urlPattern: "/blog/2" });
    expect(doc.state?.$page).toMatchObject({ pagination: paging, url: "/blog/2" });
  });

  test("a switcher link keeps a # from a file name part of the path", () => {
    const doc: JxDocument = {};
    const i18n = { defaultLocale: "en", locales: ["en", "fr"], routing: "prefix-always" as const };
    injectContext(doc, baseProject, { urlPattern: "/en/a#b/" }, null, i18n, [
      { locale: "en", urlPattern: "/en/a#b/" },
      { locale: "fr", urlPattern: "/fr/a#b/" },
    ]);
    expect(doc.state?.$page).toMatchObject({
      alternates: [{ url: "/en/a%23b/" }, { url: "/fr/a%23b/" }],
    });
  });

  test("an unpaged route has no pagination key", () => {
    const doc: JxDocument = {};
    injectContext(doc, baseProject, baseRoute);
    expect(doc.state?.$page).not.toHaveProperty("pagination");
  });

  test("uses project name as fallback page title", () => {
    const doc: JxDocument = {};
    injectContext(doc, baseProject, baseRoute);
    expect(doc.state?.$page).toMatchObject({ title: "Test Site" });
  });

  test("the page's facts decide the title, not the wrapped document", () => {
    const doc: JxDocument = { title: "Shell" };
    injectContext(doc, baseProject, baseRoute, null, null, [], { title: "About" });
    expect(doc.state?.$page).toMatchObject({ title: "About" });
  });

  test("a page with no title reads as the site name inside a titled layout", () => {
    const doc: JxDocument = { title: "Shell" };
    injectContext(doc, baseProject, baseRoute, null, null, [], {});
    expect(doc.state?.$page).toMatchObject({ title: "Test Site" });
  });

  test("with no project name the title matches $site.name", () => {
    const doc: JxDocument = {};
    injectContext(doc, {}, baseRoute);
    expect(doc.state?.$page).toMatchObject({ title: "Jx Site" });
    expect(doc.state?.$site).toMatchObject({ name: "Jx Site" });
  });

  test("the page's $lang decides $page.locale, not the wrapped document's", () => {
    const doc: JxDocument = { $lang: "de" };
    injectContext(doc, baseProject, baseRoute, null, null, [], { lang: "fr" });
    expect(doc.state?.$page).toMatchObject({ locale: "fr" });
  });

  test("$page.description is the page's own description meta", () => {
    const doc: JxDocument = {};
    injectContext(doc, baseProject, baseRoute, null, null, [], {
      head: [meta("description", "A")],
    });
    expect(doc.state?.$page).toMatchObject({ description: "A" });
  });

  test("the last description entry wins, as in the merged head", () => {
    const doc: JxDocument = {};
    const head = [meta("description", "A"), meta("description", "B")];
    injectContext(doc, baseProject, baseRoute, null, null, [], { head });
    expect(doc.state?.$page).toMatchObject({ description: "B" });
  });

  test("a page with no description carries no description key", () => {
    const doc: JxDocument = {};
    injectContext(doc, baseProject, baseRoute, null, null, [], { head: [meta("robots", "all")] });
    expect(doc.state?.$page).not.toHaveProperty("description");
  });

  test("without facts the document is read as the page", () => {
    const doc: JxDocument = {
      $head: [meta("description", "D")],
      $lang: "fr",
      title: "T",
    };
    injectContext(doc, baseProject, baseRoute);
    expect(doc.state?.$page).toMatchObject({ description: "D", locale: "fr", title: "T" });
  });

  test("includes route path params", () => {
    const doc: JxDocument = {};
    const route = {
      _pathParams: { slug: "hello-world" },
      urlPattern: "/blog/:slug",
    };
    injectContext(doc, baseProject, route);
    expect(doc.state?.$page).toMatchObject({ params: { slug: "hello-world" } });
  });

  test("merges project state into page state (page wins)", () => {
    const doc: JxDocument = { state: { count: 42 } };
    const project = { ...baseProject, state: { count: 0, theme: "dark" } };
    injectContext(doc, project, baseRoute);
    expect(doc.state).toMatchObject({ count: 42, theme: "dark" });
  });

  test("does not overwrite $site/$page with project state", () => {
    const doc: JxDocument = {};
    const project = { ...baseProject, state: { $page: "bad", $site: "bad" } };
    injectContext(doc, project, baseRoute);
    expect(doc.state?.$site).not.toBe("bad");
    expect(doc.state?.$page).not.toBe("bad");
  });

  test("merges project $media into page $media", () => {
    const doc: JxDocument = {
      $media: { "--sm": "(min-width: 640px)" },
    };
    const project = {
      ...baseProject,
      $media: { "--lg": "(min-width: 1024px)" },
    };
    injectContext(doc, project, baseRoute);
    expect(doc.$media).toEqual({ "--lg": "(min-width: 1024px)", "--sm": "(min-width: 640px)" });
  });

  test("page $media overrides project $media on conflict", () => {
    const doc: JxDocument = {
      $media: { "--md": "(min-width: 800px)" },
    };
    const project = {
      ...baseProject,
      $media: { "--md": "(min-width: 768px)" },
    };
    injectContext(doc, project, baseRoute);
    expect(doc.$media).toEqual({ "--md": "(min-width: 800px)" });
  });

  test("merges project imports into page imports", () => {
    const doc: JxDocument = {
      imports: { MyClass: "./local.class.json" },
    };
    const project = {
      ...baseProject,
      imports: { Parser: "@jxsuite/parser/Parser.class.json" },
    };
    injectContext(doc, project, baseRoute);
    expect(doc.imports).toEqual({
      MyClass: "./local.class.json",
      Parser: "@jxsuite/parser/Parser.class.json",
    });
  });

  test("page imports win on collision", () => {
    const doc: JxDocument = { imports: { Parser: "./my-parser.class.json" } };
    const project = {
      ...baseProject,
      imports: { Parser: "@jxsuite/parser/Parser.class.json" },
    };
    injectContext(doc, project, baseRoute);
    expect(doc.imports).toEqual({ Parser: "./my-parser.class.json" });
  });

  test("merges project $elements into page $elements (union, dedup)", () => {
    const doc = {
      $elements: [{ $ref: "./comp-a.json" }],
    };
    const project = {
      ...baseProject,
      $elements: [{ $ref: "./comp-b.json" }],
    };
    injectContext(doc, project, baseRoute);
    expect(doc.$elements).toHaveLength(2);
  });

  test("deduplicates $elements by $ref", () => {
    const doc = {
      $elements: [{ $ref: "./comp-a.json" }],
    };
    const project = {
      ...baseProject,
      $elements: [{ $ref: "./comp-a.json" }],
    };
    injectContext(doc, project, baseRoute);
    expect(doc.$elements).toHaveLength(1);
  });

  test("creates state if not present on doc", () => {
    const doc: JxDocument = {};
    injectContext(doc, baseProject, baseRoute);
    expect(Object.keys(doc.state ?? {})).toEqual(["$site", "$page"]);
  });

  test("spreads project state into $site", () => {
    const project = { ...baseProject, state: { analytics: "GA-123" } };
    const doc: JxDocument = {};
    injectContext(doc, project, baseRoute);
    expect(doc.state?.$site).toMatchObject({ analytics: "GA-123" });
  });

  test("a name $site defines itself is never replaced by project state", () => {
    const project = {
      ...baseProject,
      state: { defaultLocale: "zz", locales: ["zz"], name: "Shadow", theme: "dark", url: "/x" },
    };
    const i18n = {
      defaultLocale: "en",
      locales: ["en", "fr"],
      routing: "prefix-always" as const,
    };
    const doc: JxDocument = {};
    injectContext(doc, project, baseRoute, null, i18n);
    expect(doc.state?.$site).toEqual({
      defaultLocale: "en",
      locales: ["en", "fr"],
      name: "Test Site",
      theme: "dark",
      url: "https://example.com",
    });
    // The entry is not lost: it still arrives as the page's own state.
    expect(doc.state?.name).toBe("Shadow");
  });

  test("without i18n, a state entry named locales is bare state only", () => {
    const project = { ...baseProject, state: { locales: ["zz"] } };
    const doc: JxDocument = {};
    injectContext(doc, project, baseRoute);
    expect(doc.state?.$site).toEqual({ name: "Test Site", url: "https://example.com" });
    expect(doc.state?.locales).toEqual(["zz"]);
  });

  test("defaults $site.name to 'Jx Site' when project name missing", () => {
    const doc: JxDocument = {};
    injectContext(doc, {}, baseRoute);
    expect(doc.state?.$site).toMatchObject({ name: "Jx Site" });
  });

  test("injects project $elements when page has none", () => {
    const doc: JxDocument = {};
    const project = {
      ...baseProject,
      $elements: [{ $ref: "./components/card.json" }],
    };
    injectContext(doc, project, baseRoute);
    expect(doc.$elements).toEqual([{ $ref: "./components/card.json" }]);
  });

  /*
   * A language switcher is the one part of a multilingual site the framework cannot write for the
   * author, and the data behind it is the same translation set `<head>` advertises. Without it the
   * only way to build one is a hardcoded list of URLs, which goes stale silently.
   */
  test("exposes the page's translation set to the template", () => {
    const doc: JxDocument = {};
    const i18n = {
      defaultLocale: "en",
      locales: ["en", "fr-CA", "ar"],
      routing: "prefix-always" as const,
    };
    injectContext(doc, baseProject, { urlPattern: "/fr-ca/about/" }, null, i18n, [
      { locale: "ar", urlPattern: "/ar/about/" },
      { locale: "en", urlPattern: "/about/" },
      { locale: "fr-CA", urlPattern: "/fr-ca/about/" },
    ]);
    /* The autonym, not the name in the site's language: a menu reading "French" is unreadable to
       exactly the person looking for it. So the English entry says "English" in full. */
    expect(doc.state?.$page).toMatchObject({
      alternates: [
        { code: "ar", current: false, dir: "rtl", label: localeLabel("ar"), url: "/ar/about/" },
        { code: "en", current: false, dir: "ltr", label: "English", url: "/about/" },
        {
          code: "fr-CA",
          current: true,
          dir: "ltr",
          label: localeLabel("fr-CA"),
          url: "/fr-ca/about/",
        },
      ],
    });
  });

  test("no translation set, no key — a monolingual page carries nothing extra", () => {
    const doc: JxDocument = {};
    injectContext(doc, baseProject, baseRoute);
    expect(doc.state?.$page).not.toHaveProperty("alternates");
  });

  /*
   * `$lang` overrides the locale the route implies (§13.4), but not which directory the page is
   * served from — so `current` follows the route. A switcher that marked the wrong entry would
   * offer the reader a link to the page they are already on.
   */
  test("current follows the route, not an overriding $lang", () => {
    const doc: JxDocument = { $lang: "de" };
    const i18n = {
      defaultLocale: "en",
      locales: ["en", "fr-CA"],
      routing: "prefix-except-default" as const,
    };
    injectContext(doc, baseProject, { urlPattern: "/about/" }, null, i18n, [
      { locale: "en", urlPattern: "/about/" },
      { locale: "fr-CA", urlPattern: "/fr-ca/about/" },
    ]);
    expect(doc.state?.$page).toMatchObject({
      alternates: [
        { code: "en", current: true },
        { code: "fr-CA", current: false },
      ],
      locale: "de",
    });
  });
});

/*
 * Under `origin` routing the route table is prefixed and what ships is not (§13.8): every URL the
 * page's state holds is the one a reader reaches, on the origin the page is served from.
 */
describe("injectContext under origin routing", () => {
  const i18n = {
    defaultLocale: "en",
    locales: ["en", "es"],
    origins: { en: "https://example.com", es: "https://es.example.com" },
    routing: "origin" as const,
  };
  const project = { name: "Stories", url: "https://example.com" };

  test("$site.url is the page's own origin and $page.url its path there", () => {
    const doc: JxDocument = {};
    injectContext(doc, project, { urlPattern: "/es/about/" }, null, i18n);
    expect(doc.state?.$site).toMatchObject({ url: "https://es.example.com" });
    expect(doc.state?.$page).toMatchObject({ locale: "es", url: "/about/" });
  });

  test("every alternate is absolute on its own origin", () => {
    const doc: JxDocument = {};
    injectContext(doc, project, { urlPattern: "/es/about/" }, null, i18n, [
      { locale: "en", urlPattern: "/en/about/" },
      { locale: "es", urlPattern: "/es/about/" },
    ]);
    expect(doc.state?.$page).toMatchObject({
      alternates: [
        { code: "en", current: false, url: "https://example.com/about/" },
        { code: "es", current: true, url: "https://es.example.com/about/" },
      ],
    });
  });

  test("a paged route's links are paths on the page's origin", () => {
    const doc: JxDocument = {};
    const paging = pagination("/es/blog/*", 2, 10, 25);
    injectContext(doc, project, { pagination: paging, urlPattern: "/es/blog/2" }, null, i18n);
    const published = doc.state?.$page;
    expect(published).toMatchObject({
      pagination: { first: "/blog", last: "/blog/3", next: "/blog/3", prev: "/blog" },
      url: "/blog/2",
    });
  });

  test("the first and last pages have no neighbour to publish", () => {
    const doc: JxDocument = {};
    const paging = pagination("/es/blog/*", 1, 10, 5);
    injectContext(doc, project, { pagination: paging, urlPattern: "/es/blog/" }, null, i18n);
    expect(doc.state?.$page).toMatchObject({ pagination: { next: null, prev: null } });
  });
});

describe("injectContext import rebasing", () => {
  const route: SiteRoute = { sourcePath: "/site/pages/blog/hello.json", urlPattern: "/blog/hello" };

  test("a relative project import is handed to the rebaser", () => {
    const doc: JxDocument = {};
    injectContext(doc, { imports: { helpers: "./lib/helpers.ts" } }, route, (src, r) => {
      expect(src).toBe("./lib/helpers.ts");
      expect(r.sourcePath).toBe("/site/pages/blog/hello.json");
      return "./../../lib/helpers.ts";
    });
    expect(doc.imports).toEqual({ helpers: "./../../lib/helpers.ts" });
  });

  test("bare and npm specifiers pass through unrebased", () => {
    const doc: JxDocument = {};
    const rebase = () => "SHOULD NOT HAPPEN";
    injectContext(doc, { imports: { lit: "lit", pkg: "npm:thing" } }, route, rebase);
    expect(doc.imports).toEqual({ lit: "lit", pkg: "npm:thing" });
  });

  test("without a rebaser the authored path is used as written", () => {
    /* A live renderer serves the project at a root where `./lib/helpers.ts` already means what it
       says, so there is nothing to rebase and nothing to inject. */
    const doc: JxDocument = {};
    injectContext(doc, { imports: { helpers: "./lib/helpers.ts" } }, route);
    expect(doc.imports).toEqual({ helpers: "./lib/helpers.ts" });
  });

  test("a page import wins over the project's", () => {
    const doc: JxDocument = { imports: { helpers: "./own.ts" } };
    injectContext(doc, { imports: { helpers: "./lib/helpers.ts" } }, route, () => "rebased");
    expect(doc.imports).toEqual({ helpers: "./own.ts" });
  });
});

describe("injectSiteContext (the page-less variant)", () => {
  const { i18n: resolvedLocales } = resolveI18n({
    i18n: { defaultLocale: "en", locales: ["en", "fr-ca"] },
  });
  const project = {
    $elements: ["x-project"],
    $media: { wide: "(min-width: 80rem)" },
    imports: { helpers: "./lib/helpers.ts", lit: "lit" },
    name: "Site",
    state: { theme: "dark", $page: "stale", name: "shadowed", url: "shadowed" },
    url: "https://ex.com",
  };

  test("gives the document $site and the project state, and writes no $page", () => {
    const doc: JxDocument = { children: [] };
    injectSiteContext(doc, project);
    /* `$site` carries each project state entry as written (§10), except the four names it defines
       itself; a project state `$page` stays in `$site` and never becomes the page's `$page`. */
    expect(doc.state?.$site).toEqual({
      $page: "stale",
      name: "Site",
      theme: "dark",
      url: "https://ex.com",
    });
    expect(doc.state?.theme).toBe("dark");
    expect(doc.state).not.toHaveProperty("$page");
  });

  test("keeps the document's own state entry over the project's", () => {
    const doc: JxDocument = { children: [], state: { theme: "light" } };
    injectSiteContext(doc, project);
    expect(doc.state?.theme).toBe("light");
  });

  test("merges $media, imports and $elements by the build's rule, the document winning", () => {
    const doc: JxDocument = {
      $elements: ["x-own"],
      $media: { narrow: "(max-width: 40rem)" },
      imports: { lit: "npm:mine" },
    };
    injectSiteContext(doc, project);
    expect(doc.$media).toEqual({ narrow: "(max-width: 40rem)", wide: "(min-width: 80rem)" });
    expect(doc.imports).toEqual({ helpers: "./lib/helpers.ts", lit: "npm:mine" });
    expect(doc.$elements).toEqual(["x-project", "x-own"]);
  });

  test("creates $media, imports and $elements the document lacks", () => {
    const doc: JxDocument = { children: [] };
    injectSiteContext(doc, project);
    expect(doc.$media).toEqual({ wide: "(min-width: 80rem)" });
    expect(doc.imports).toEqual({ helpers: "./lib/helpers.ts", lit: "lit" });
    expect(doc.$elements).toEqual(["x-project"]);
  });

  test("rebases a relative import when a rebaser is given, and uses it as written otherwise", () => {
    const rebased: JxDocument = { children: [] };
    injectSiteContext(rebased, project, null, (src) => `/root/${src}`);
    expect(rebased.imports?.helpers).toBe("/root/./lib/helpers.ts");
    expect(rebased.imports?.lit).toBe("lit");
    const plain: JxDocument = { children: [] };
    injectSiteContext(plain, project);
    expect(plain.imports?.helpers).toBe("./lib/helpers.ts");
  });

  test("a project without a name is the default name, and a locale adds $site.locales", () => {
    const doc: JxDocument = { children: [] };
    injectSiteContext(doc, {}, resolvedLocales);
    expect(doc.state?.$site).toEqual({
      defaultLocale: "en",
      locales: ["en", "fr-CA"],
      name: "Jx Site",
      url: "",
    });
  });

  test("leaves a document with no project imports, $media or $elements alone", () => {
    const doc: JxDocument = { children: [] };
    injectSiteContext(doc, {});
    expect(doc).not.toHaveProperty("imports");
    expect(doc).not.toHaveProperty("$media");
    expect(doc).not.toHaveProperty("$elements");
  });

  test("injectContext keeps the site context and adds $page on top of it", () => {
    const doc: JxDocument = { children: [] };
    injectContext(doc, project, { urlPattern: "/about" });
    expect(doc.state?.$site).toMatchObject({ name: "Site", theme: "dark", url: "https://ex.com" });
    expect(doc.state?.theme).toBe("dark");
    expect(doc.state?.$page).toEqual({ params: {}, title: "Site", url: "/about" });
  });
});

describe("$site.url from a project url that is not a string", () => {
  /** The configuration as the live preview and Studio get it: parsed JSON, typed but not checked. */
  function projectWithUrl(url: string): ProjectConfig {
    /* SAFETY: wrong about `url` on purpose. The hosts type a parsed project file this way without
       checking its shape, and a `url` that breaks the type is the case under test. */
    return JSON.parse(`{ "name": "Site", "url": ${url} }`) as ProjectConfig;
  }

  for (const url of ["5", "true", "{}", '["https://example.com/"]', "null"]) {
    test(`${url} reads as no url on a page and on a page-less document`, () => {
      const page: JxDocument = {};
      injectContext(page, projectWithUrl(url), { urlPattern: "/about" });
      expect(page.state?.$site).toEqual({ name: "Site", url: "" });

      const component: JxDocument = {};
      injectSiteContext(component, projectWithUrl(url));
      expect(component.state?.$site).toEqual({ name: "Site", url: "" });
    });
  }
});
