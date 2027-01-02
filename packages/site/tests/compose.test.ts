// oxlint-disable typescript/await-thenable -- bun test .rejects matchers are typed `void` but return real Promises at runtime; the await is required.
/**
 * Composing a page from a working tree.
 *
 * The `$elements` union is the case worth naming: `resolveLayout` merges neither side, so without
 * the union a page that declares its own custom element renders it as an inert unknown tag with no
 * error anywhere — the browser reports nothing at all. That regression is what this suite pins.
 */
import { describe, expect, test } from "bun:test";
import {
  ComposeError,
  composePage,
  composeRoute,
  readProjectConfig,
  routeTable,
  unionElements,
} from "../src/compose.ts";
import type { PageRoute, SiteIO } from "../src/compose.ts";
import { DEFAULT_CHARSET } from "@jxsuite/schema/defs";
import { isString } from "@jxsuite/schema/guards";
import type { JxDocument, JxElement, ProjectConfig } from "@jxsuite/schema/types";

/** A module script (spec.md §23.2): the client module, or with `server` the server module. */
function moduleScript(text: string, server = false): JxElement {
  const element: JxElement = {
    attributes: { type: "module" },
    tagName: "script",
    textContent: text,
  };
  if (server) {
    element.timing = "server";
  }
  return element;
}

/** A working tree held in memory — the same shape a disk, a DO or a fetch would present. */
function treeIO(files: Record<string, string>, parse?: SiteIO["parse"]): SiteIO {
  const io: SiteIO = {
    paths: () => Object.keys(files),
    read: (path) => Promise.resolve(files[path] ?? null),
  };
  if (parse) {
    io.parse = parse;
  }
  return io;
}

const PAGE = JSON.stringify({ tagName: "main", children: ["Hello"] });

describe("routeTable", () => {
  test("only pages/ files with a route are in the table", () => {
    const routes = routeTable([
      "pages/index.json",
      "pages/about.json",
      "components/card.json",
      "project.json",
    ]);
    expect(routes.map((r) => r.urlPattern).toSorted()).toEqual(["/", "/about"]);
  });

  test("a partial (underscore-prefixed) page is not routed", () => {
    expect(routeTable(["pages/_draft.json"])).toEqual([]);
  });

  test("the table is in match order", () => {
    const routes = routeTable([
      "pages/blog/[...rest].json",
      "pages/blog/[slug].json",
      "pages/blog/index.json",
    ]);
    expect(routes.map((r) => r.urlPattern)).toEqual(["/blog", "/blog/:slug", "/blog/*"]);
  });

  test("two files for one route keep the same order whatever the tree lists first", () => {
    const forward = routeTable(["pages/about/index.json", "pages/about.json"]);
    const backward = routeTable(["pages/about.json", "pages/about/index.json"]);
    expect(forward[0]?.sourcePath).toBe(backward[0]?.sourcePath);
  });

  test("each entry remembers the file it came from", () => {
    expect(routeTable(["pages/blog/[slug].json"])[0]?.sourcePath).toBe("pages/blog/[slug].json");
  });
});

describe("readProjectConfig", () => {
  test("reads project.json", async () => {
    const config = await readProjectConfig(treeIO({ "project.json": '{"name":"Acme"}' }));
    expect(config.name).toBe("Acme");
  });

  test("a tree with no project.json composes against an empty config", async () => {
    expect(await readProjectConfig(treeIO({}))).toEqual({});
  });

  test("reads project.jxn", async () => {
    const config = await readProjectConfig(treeIO({ "project.jxn": 'project "Acme"\n' }));
    expect(config.name).toBe("Acme");
  });

  test("a tree holding both composes against an empty config, as no host chooses", async () => {
    const io = treeIO({ "project.json": '{"name":"A"}', "project.jxn": 'project "B"\n' });
    expect(await readProjectConfig(io)).toEqual({});
  });

  test("a project.json with a repeated key reads as an empty configuration, as unparseable text does", async () => {
    expect(await readProjectConfig(treeIO({ "project.json": '{"name":"A","name":"B"}' }))).toEqual(
      {},
    );
  });

  test("a decomposed project.json reads composed", async () => {
    const config = await readProjectConfig(
      treeIO({ "project.json": String.raw`{"name":"Cafe\u0301"}` }),
    );
    expect(config.name).toBe("Caf\u00E9");
  });

  test("a project.json that does not parse still leaves the pages renderable", async () => {
    // Refusing every page would hide the one error the author can act on behind a blank origin.
    expect(await readProjectConfig(treeIO({ "project.json": "{ oops" }))).toEqual({});
  });
});

describe("unionElements", () => {
  test("keeps declaration order and drops repeats", () => {
    expect(unionElements(["a", "b"], ["b", "c"])).toEqual(["a", "b", "c"]);
  });

  test("a $ref entry is keyed by what it names", () => {
    expect(unionElements([{ $ref: "./x.json" }], [{ $ref: "./x.json" }])).toEqual([
      { $ref: "./x.json" },
    ]);
  });

  test("an entry that is neither is keyed by its own shape rather than collapsing", () => {
    expect(unionElements([{ tagName: "a" }], [{ tagName: "b" }])).toHaveLength(2);
  });

  test("nothing declared anywhere is undefined, not an empty array", () => {
    expect(unionElements(undefined, [])).toBeUndefined();
  });
});

describe("composeRoute", () => {
  test("a URL no route claims composes to null", async () => {
    const io = treeIO({ "pages/index.json": PAGE });
    const routes = routeTable(io.paths());
    expect(await composeRoute(io, routes, {}, "/nope")).toBeNull();
  });

  test("a dynamic route matches on demand and takes its parameters from the URL", async () => {
    // $paths is deliberately not expanded, so /blog/anything renders.
    const io = treeIO({ "pages/blog/[slug].json": PAGE });
    const routes = routeTable(io.paths());
    const page = await composeRoute(io, routes, {}, "/blog/anything");
    expect(page?.doc.state?.$page).toMatchObject({ params: { slug: "anything" } });
  });

  test("a trailing slash is not significant", async () => {
    const io = treeIO({ "pages/about.json": PAGE });
    const routes = routeTable(io.paths());
    expect(await composeRoute(io, routes, {}, "/about/")).not.toBeNull();
  });

  test("a project url that is not a string still composes the page, with no site url", async () => {
    const io = treeIO({
      "pages/index.json": PAGE,
      "project.json": '{ "name": "Site", "url": 5 }',
    });
    const config = await readProjectConfig(io);
    const page = await composeRoute(io, routeTable(io.paths()), config, "/");
    expect(page?.doc.tagName).toBe("main");
    expect(page?.doc.state?.$site).toEqual({ name: "Site", url: "" });
  });
});

describe("composePage", () => {
  const route: PageRoute = {
    isCatchAll: false,
    isDynamic: false,
    params: [],
    sourcePath: "pages/index.json",
    urlPattern: "/",
  };

  async function compose(files: Record<string, string>, config: ProjectConfig = {}) {
    const io = treeIO(files);
    return composePage(io, routeTable(io.paths())[0]!, config, {});
  }

  test("a page with no layout composes to itself", async () => {
    const page = await compose({ "pages/index.json": PAGE });
    expect(page.doc.tagName).toBe("main");
  });

  test("defaults.charset reaches the merged head, and utf-8 when it is unset", async () => {
    const charsets = (head: Awaited<ReturnType<typeof compose>>["head"]) =>
      head.filter((e) => e.attributes?.charset !== undefined).map((e) => e.attributes?.charset);
    const declared = await compose(
      { "pages/index.json": PAGE },
      { defaults: { charset: "iso-8859-1" } },
    );
    expect(charsets(declared.head)).toEqual(["iso-8859-1"]);
    const unset = await compose({ "pages/index.json": PAGE });
    expect(charsets(unset.head)).toEqual([DEFAULT_CHARSET]);
  });

  test("a page with no layout keeps its title off the root, and $page.title keeps it", async () => {
    const page = await compose({
      "pages/index.json": JSON.stringify({ tagName: "main", title: "Hello" }),
    });
    expect(page.doc.title).toBeUndefined();
    expect(page.doc.state?.$page).toMatchObject({ title: "Hello" });
    const title = page.head.find((entry) => entry.tagName === "title");
    expect(title?.children).toEqual(["Hello"]);
  });

  test("a layout's own title never reaches the composed root", async () => {
    const page = await compose({
      "layouts/base.json": JSON.stringify({
        children: [{ tagName: "slot" }],
        tagName: "div",
        title: "Layout T",
      }),
      "pages/index.json": JSON.stringify({
        $layout: "./layouts/base.json",
        children: ["Hi"],
        title: "Home",
      }),
    });
    expect(page.doc.title).toBeUndefined();
    const title = page.head.find((entry) => entry.tagName === "title");
    expect(title?.children).toEqual(["Home"]);
  });

  test("a page-declared $element survives layout resolution", async () => {
    /* The regression: `resolveLayout` merges neither side, so the composed document would carry
       only the LAYOUT's $elements, and <site-card> would render as an inert unknown tag — with no
       error anywhere, because the browser reports nothing at all for one. */
    const page = await compose({
      "layouts/base.json": JSON.stringify({
        $elements: [{ $ref: "./components/nav.json" }],
        children: [{ tagName: "slot" }],
        tagName: "body",
      }),
      "pages/index.json": JSON.stringify({
        $elements: [{ $ref: "./components/card.json" }],
        $layout: "./layouts/base.json",
        children: ["Hi"],
        tagName: "main",
      }),
    });
    expect(page.doc.$elements).toEqual([
      { $ref: "./components/nav.json" },
      { $ref: "./components/card.json" },
    ]);
  });

  test("a page's script entries and its layout's each name their own document", async () => {
    /* The regression this pins: a page is merged onto its layout, and `#client` says nothing
       about which of the two it was written in, so both entries would have named one module. */
    const page = await compose({
      "layouts/base.json": JSON.stringify({
        children: [
          moduleScript("export function toggle() {}"),
          moduleScript("export const secret = 1;", true),
          { tagName: "slot" },
        ],
        state: { toggle: { $prototype: "Function", $src: "#client" } },
        tagName: "body",
      }),
      "pages/index.json": JSON.stringify({
        $layout: "./layouts/base.json",
        children: [
          moduleScript("export function bump() {}"),
          moduleScript("export const secret = 2;", true),
          "Hi",
        ],
        state: {
          bump: { $prototype: "Function", $src: "#client" },
          history: { $export: "history", $src: "#server", timing: "server" },
        },
        tagName: "main",
      }),
    });
    expect(page.doc.state).toMatchObject({
      bump: { $prototype: "Function", $src: "jx-script:pages/index.json#client" },
      history: {
        $export: "history",
        $src: "jx-script:pages/index.json#server",
        timing: "server",
      },
      toggle: { $prototype: "Function", $src: "jx-script:layouts/base.json#client" },
    });
    // Neither document's modules travel in the page: the client one is fetched from its document.
    const written = JSON.stringify(page.doc);
    expect(written).not.toContain("secret");
    expect(written).not.toContain("export function");
  });

  test("a page a host's parser reads is qualified like any other", async () => {
    const io = treeIO({ "pages/index.md": "# Hi" }, () => ({
      children: [moduleScript("export function bump() {}")],
      state: { bump: { $prototype: "Function", $src: "#client" } },
      tagName: "main",
    }));
    const page = await composeRoute(io, routeTable(io.paths()), {}, "/");
    expect(page?.doc.state?.bump).toEqual({
      $prototype: "Function",
      $src: "jx-script:pages/index.md#client",
    });
  });

  test("project state fills only the keys neither the page nor its layout declares", async () => {
    const page = await compose(
      {
        "layouts/base.json": JSON.stringify({
          children: [{ tagName: "slot" }],
          state: { accent: "red", theme: "sepia" },
          tagName: "body",
        }),
        "pages/index.json": JSON.stringify({
          $layout: "./layouts/base.json",
          state: { accent: "blue" },
          tagName: "main",
        }),
      },
      { state: { accent: "green", siteName: "Acme", theme: "dark" } },
    );
    expect(page.doc.state).toMatchObject({
      $site: { accent: "green", siteName: "Acme", theme: "dark" },
      accent: "blue",
      siteName: "Acme",
      theme: "sepia",
    });
  });

  test("the project's pure formulas are set aside for components, and its data is not", async () => {
    const double = {
      $expression: { operator: "*", target: { $ref: "$args/n" }, value: 2 },
      parameters: ["n"],
    };
    const page = await compose(
      { "pages/index.json": JSON.stringify({ tagName: "main" }) },
      { state: { double, siteName: "Acme" } },
    );
    expect(page.formulas).toEqual({ double });

    const bare = await compose(
      { "pages/index.json": JSON.stringify({ tagName: "main" }) },
      { state: { siteName: "Acme" } },
    );
    expect("formulas" in bare).toBe(false);
  });

  test("carries defaults.shadow, and nothing when it is absent or not a mode", async () => {
    const files = { "pages/index.json": JSON.stringify({ tagName: "main" }) };
    const open = await compose(files, { defaults: { shadow: "open" } });
    expect(open.shadow).toBe("open");

    const none = await compose(files, {});
    expect("shadow" in none).toBe(false);
    const off = await compose(files, { defaults: { shadow: false } });
    expect("shadow" in off).toBe(false);
    /* A parsed project.json may hold anything; a value that is not a mode is light DOM, as it is
       in a build. */
    const lying: ProjectConfig = JSON.parse('{ "defaults": { "shadow": "yes" } }');
    const invalid = await compose(files, lying);
    expect("shadow" in invalid).toBe(false);
  });

  test("$head is merged into the shell's head and REMOVED from the document", async () => {
    // Left on the document, the runtime would inject every entry a second time on mount.
    const page = await compose({
      "pages/index.json": JSON.stringify({
        $head: [{ attributes: { content: "x", name: "description" }, tagName: "meta" }],
        tagName: "main",
      }),
    });
    expect(page.doc.$head).toBeUndefined();
    expect(page.head.some((e) => e.attributes?.name === "description")).toBe(true);
  });

  test("the site's, the layout's and the page's $head all reach the merged head", async () => {
    const page = await compose(
      {
        "layouts/base.json": JSON.stringify({
          $head: [{ attributes: { href: "/l.css", rel: "stylesheet" }, tagName: "link" }],
          children: [{ tagName: "slot" }],
          tagName: "body",
        }),
        "pages/index.json": JSON.stringify({
          $head: [{ attributes: { content: "p", name: "description" }, tagName: "meta" }],
          $layout: "./layouts/base.json",
          tagName: "main",
        }),
      },
      {
        $head: [{ attributes: { href: "/favicon.svg", rel: "icon" }, tagName: "link" }],
      },
    );
    const rels = page.head.map((e) => e.attributes?.rel ?? e.attributes?.name);
    expect(rels).toContain("icon");
    expect(rels).toContain("stylesheet");
    expect(rels).toContain("description");
  });

  test("language comes from the document, and direction follows it", async () => {
    const page = await compose({
      "pages/index.json": JSON.stringify({ $lang: "ar", tagName: "main" }),
    });
    expect(page.lang).toBe("ar");
    expect(page.dir).toBe("rtl");
  });

  test("with nothing declared anywhere, the language defaults to en/ltr", async () => {
    const page = await compose({ "pages/index.json": PAGE });
    expect(page.lang).toBe("en");
    expect(page.dir).toBe("ltr");
  });

  test("project defaults.lang is used when the document declares none", async () => {
    const page = await compose({ "pages/index.json": PAGE }, { defaults: { lang: "he" } });
    expect(page.lang).toBe("he");
    expect(page.dir).toBe("rtl");
  });

  test("the page's description property is its description meta, below the page's own $head", async () => {
    const described = await compose(
      {
        "layouts/base.json": JSON.stringify({
          $head: [{ attributes: { content: "layout", name: "description" }, tagName: "meta" }],
          children: [{ tagName: "slot" }],
          tagName: "body",
        }),
        "pages/index.json": JSON.stringify({
          $layout: "./layouts/base.json",
          description: "The page's own summary",
          tagName: "main",
        }),
      },
      { $head: [{ attributes: { content: "site", name: "description" }, tagName: "meta" }] },
    );
    const descriptions = (head: typeof described.head) =>
      head.filter((e) => e.attributes?.name === "description").map((e) => e.attributes?.content);
    // The page's beats the layout's and the site's.
    expect(descriptions(described.head)).toEqual(["The page's own summary"]);

    const explicit = await compose({
      "pages/index.json": JSON.stringify({
        $head: [{ attributes: { content: "from $head", name: "description" }, tagName: "meta" }],
        description: "property",
        tagName: "main",
      }),
    });
    // An explicit meta in the page's own head is stated later at the same level, and wins.
    expect(descriptions(explicit.head)).toEqual(["from $head"]);
  });

  test("the page's title reaches the merged head", async () => {
    const page = await compose({
      "pages/index.json": JSON.stringify({ tagName: "main", title: "Hello" }),
    });
    expect(page.head.some((e) => e.tagName === "title")).toBe(true);
  });

  const NESTED = {
    "layouts/base.json": JSON.stringify({
      $elements: ["@acme/base-kit"],
      $head: [{ attributes: { content: "base", name: "base" }, tagName: "meta" }],
      children: [{ tagName: "slot" }],
      tagName: "body",
      title: "Base T",
    }),
    "layouts/blog.json": JSON.stringify({
      $elements: ["@acme/blog-kit"],
      $head: [{ attributes: { href: "/blog.css", rel: "stylesheet" }, tagName: "link" }],
      $layout: "./layouts/base.json",
      children: [{ tagName: "slot" }],
      tagName: "div",
      title: "Blog T",
    }),
  };

  test("a nested layout's $head reaches the merged head beside the page's", async () => {
    const page = await compose(
      {
        ...NESTED,
        "pages/index.json": JSON.stringify({
          $head: [{ attributes: { content: "page", name: "description" }, tagName: "meta" }],
          $layout: "./layouts/blog.json",
          children: ["Hi"],
          tagName: "main",
        }),
      },
      { name: "Nested" },
    );
    const at = (match: (entry: (typeof page.head)[number]) => boolean) =>
      page.head.findIndex(match);
    const base = at((e) => e.attributes?.name === "base");
    const stylesheet = at((e) => e.attributes?.href === "/blog.css");
    const description = at((e) => e.attributes?.name === "description");
    expect(base).toBeGreaterThanOrEqual(0);
    expect(stylesheet).toBeGreaterThan(base);
    expect(description).toBeGreaterThan(stylesheet);
    const title = page.head.find((e) => e.tagName === "title");
    expect(title?.children?.[0]).toBe("Nested");
  });

  test("every layout's $elements reach the composed document, outermost first", async () => {
    const page = await compose({
      ...NESTED,
      "pages/index.json": JSON.stringify({
        $elements: ["@acme/page-kit"],
        $layout: "./layouts/blog.json",
        children: ["Hi"],
        tagName: "main",
      }),
    });
    expect(page.doc.$elements).toEqual(["@acme/base-kit", "@acme/blog-kit", "@acme/page-kit"]);
  });

  test("a layout cycle is a ComposeError naming the chain", async () => {
    const promise = compose({
      "layouts/a.json": JSON.stringify({ $layout: "./layouts/b.json", tagName: "div" }),
      "layouts/b.json": JSON.stringify({ $layout: "./layouts/a.json", tagName: "div" }),
      "pages/index.json": JSON.stringify({ $layout: "./layouts/a.json", tagName: "main" }),
    });
    await expect(promise).rejects.toThrow(ComposeError);
    await expect(promise).rejects.toThrow(
      "Layout cycle: ./layouts/a.json → ./layouts/b.json → ./layouts/a.json",
    );
  });

  test("a missing layout names the reference it could not find", async () => {
    const promise = compose({
      "pages/index.json": JSON.stringify({ $layout: "./layouts/gone.json", tagName: "main" }),
    });
    await expect(promise).rejects.toThrow(ComposeError);
    await expect(promise).rejects.toThrow("Layout not found: ./layouts/gone.json");
  });

  test("a page file the tree does not have names the file", async () => {
    const io = treeIO({});
    await expect(composePage(io, route, {}, {})).rejects.toThrow(
      "pages/index.json could not be read as a page",
    );
  });

  test("without a parser, a non-JSON page is a named error rather than a blank page", async () => {
    const io = treeIO({ "pages/index.md": "# Hi" });
    const mdRoute = routeTable(io.paths())[0]!;
    await expect(composePage(io, mdRoute, {}, {})).rejects.toThrow(
      "other formats need their extension's parser",
    );
  });

  test("with a parser injected, a non-JSON page renders", async () => {
    const io = treeIO({ "pages/index.md": "# Hi" }, (_path, text) => ({
      children: [text.replace("# ", "")],
      tagName: "h1",
    }));
    const page = await composePage(io, routeTable(io.paths())[0]!, {}, {});
    expect(page.doc.tagName).toBe("h1");
    expect(page.doc.children).toEqual(["Hi"]);
  });

  test("a parser that declines still produces the named error, not a blank page", async () => {
    const io = treeIO({ "pages/index.md": "# Hi" }, () => null);
    const mdRoute = routeTable(io.paths())[0]!;
    await expect(composePage(io, mdRoute, {}, {})).rejects.toThrow("could not be read as a page");
  });

  test("a layout may be parsed through an injected parser too", async () => {
    const io = treeIO(
      {
        "layouts/base.md": "wrapper",
        "pages/index.json": JSON.stringify({ $layout: "./layouts/base.md", tagName: "main" }),
      },
      () => ({ children: [{ tagName: "slot" }], tagName: "body" }),
    );
    const page = await composePage(io, routeTable(io.paths())[0]!, {}, {});
    expect(page.doc.tagName).toBe("body");
  });

  test("a page's own $head still reaches the merged head under a layout", async () => {
    /* The wrapped document is a clone of the layout, so the composer reads the page's own `$head`
       from the page — otherwise wrapping a page in a layout silently drops every meta tag the page
       declared for itself. */
    const page = await compose({
      "layouts/base.json": JSON.stringify({
        children: [{ tagName: "slot" }],
        tagName: "body",
      }),
      "pages/index.json": JSON.stringify({
        $head: [{ attributes: { content: "lifted", name: "description" }, tagName: "meta" }],
        $layout: "./layouts/base.json",
        tagName: "main",
        title: "Lifted",
      }),
    });
    expect(page.head.some((e) => e.attributes?.content === "lifted")).toBe(true);
    expect(page.head.some((e) => e.tagName === "title" && e.children?.[0] === "Lifted")).toBe(true);
  });

  test("with no title anywhere, the site's name is the title", async () => {
    const page = await compose({ "pages/index.json": PAGE }, { name: "Acme" });
    expect(page.head.some((e) => e.tagName === "title")).toBe(true);
  });

  test("$page.title is the page's even when the layout declares its own", async () => {
    const page = await compose({
      "layouts/base.json": JSON.stringify({
        children: [{ tagName: "slot" }],
        tagName: "body",
        title: "Shell",
      }),
      "pages/index.json": JSON.stringify({
        $layout: "./layouts/base.json",
        children: ["Hi"],
        title: "About",
      }),
    });
    expect(page.doc.state?.$page).toMatchObject({ title: "About" });
    const title = page.head.find((entry) => entry.tagName === "title");
    expect(title?.children).toEqual(["About"]);
  });

  test("the page's description reaches $page under a layout", async () => {
    const page = await compose({
      "layouts/base.json": JSON.stringify({ children: [{ tagName: "slot" }], tagName: "body" }),
      "pages/index.json": JSON.stringify({
        $head: [{ attributes: { content: "Explicit", name: "description" }, tagName: "meta" }],
        $layout: "./layouts/base.json",
        description: "From the property",
      }),
    });
    expect(page.doc.state?.$page).toMatchObject({ description: "Explicit" });
  });

  test("a wrapped page's $lang sets $page.locale and the shell's lang alike", async () => {
    const page = await compose({
      "layouts/base.json": JSON.stringify({
        $lang: "de",
        children: [{ tagName: "slot" }],
        tagName: "body",
      }),
      "pages/index.json": JSON.stringify({ $lang: "fr", $layout: "./layouts/base.json" }),
    });
    expect(page.lang).toBe("fr");
    expect(page.doc.state?.$page).toMatchObject({ locale: "fr" });
  });

  test("a dynamic page's $page.url is the concrete path, as the build's is", async () => {
    const io = treeIO({ "pages/blog/[slug].json": PAGE });
    const page = await composeRoute(io, routeTable(io.paths()), {}, "/blog/hello/");
    expect(page?.doc.state?.$page).toMatchObject({ params: { slug: "hello" }, url: "/blog/hello" });
  });

  test("a catch-all's parameter is named as the build names it", async () => {
    const declared = treeIO({
      "pages/docs/[...path].json": JSON.stringify({
        $paths: { param: "rest", values: [] },
        tagName: "main",
      }),
    });
    const named = await composeRoute(declared, routeTable(declared.paths()), {}, "/docs/a/b");
    expect(named?.doc.state?.$page).toMatchObject({ params: { rest: "a/b" }, url: "/docs/a/b" });

    const bare = treeIO({ "pages/docs/[...path].json": PAGE });
    const fallback = await composeRoute(bare, routeTable(bare.paths()), {}, "/docs/a/b");
    expect(fallback?.doc.state?.$page).toMatchObject({ params: { path: "a/b" } });

    /* The legacy array form of `$paths` names no parameter. */
    const legacy = treeIO({
      "pages/docs/[...path].json": JSON.stringify({ $paths: [{ path: "a/b" }], tagName: "main" }),
    });
    const array = await composeRoute(legacy, routeTable(legacy.paths()), {}, "/docs/a/b");
    expect(array?.doc.state?.$page).toMatchObject({ params: { path: "a/b" } });
  });

  test("a [lang] route takes its locale from the filled URL", async () => {
    const io = treeIO({ "pages/[lang]/index.json": PAGE });
    const config: ProjectConfig = { i18n: { defaultLocale: "en", locales: ["en", "fr"] } };
    const page = await composeRoute(io, routeTable(io.paths()), config, "/fr");
    expect(page?.lang).toBe("fr");
    expect(page?.doc.state?.$page).toMatchObject({ locale: "fr" });
  });

  test("with no title and no project name the head's title is the site default", async () => {
    const page = await compose({ "pages/index.json": PAGE });
    const title = page.head.find((entry) => entry.tagName === "title");
    expect(title?.children).toEqual(["Jx Site"]);
    expect(page.doc.state?.$page).toMatchObject({ title: "Jx Site" });
  });

  test("a localized route takes its language from the route, not from a default", async () => {
    const io = treeIO({ "pages/fr/index.json": PAGE });
    const config: ProjectConfig = {
      defaults: { lang: "en" },
      i18n: { defaultLocale: "en", locales: ["en", "fr"] },
    };
    const page = await composePage(io, routeTable(io.paths())[0]!, config, {});
    expect(page.lang).toBe("fr");
  });

  /* The locale the shell hands the resolve proxy is the route's, as a build's `route.locale` is:
     a page's `$lang` changes what `<html lang>` says, not which translations a collection lists. */
  test("a localized route carries the locale it serves, whatever the page's $lang says", async () => {
    const io = treeIO({
      "pages/fr/index.json": JSON.stringify({ $lang: "de", tagName: "main" }),
    });
    const config: ProjectConfig = { i18n: { defaultLocale: "en", locales: ["en", "fr"] } };
    const page = await composePage(io, routeTable(io.paths())[0]!, config, {});
    expect(page.lang).toBe("de");
    expect(page.locale).toBe("fr");
  });

  test("a project with no i18n composes a page with no locale", async () => {
    const page = await compose({ "pages/index.json": PAGE }, { defaults: { lang: "en" } });
    expect(page.lang).toBe("en");
    expect(Object.hasOwn(page, "locale")).toBe(false);
  });

  test("$site and $page context is injected before anything renders", async () => {
    const page = await compose({ "pages/index.json": PAGE }, { name: "Acme" });
    expect(page.doc.state).toMatchObject({ $page: { title: "Acme" }, $site: { name: "Acme" } });
  });
});

/*
 * Discovery, which is what makes a component render at all. `$elements` is a declaration and almost
 * nothing declares one: the shipped starters put the chrome on the layout and nothing on any page,
 * because a build does not need it — the compiler scans rendered HTML for the tags it compiled. A
 * composer that took the declaration literally rendered every undeclared component as an inert
 * unknown tag, silently, while the studio canvas beside it rendered the same page correctly.
 */
describe("component auto-discovery", () => {
  const CARD = JSON.stringify({ children: ["A card"], tagName: "site-card" });

  async function compose(files: Record<string, string>, config: ProjectConfig = {}) {
    const io = treeIO(files);
    return composePage(io, routeTable(io.paths())[0]!, config, {});
  }

  const refsOf = (page: { doc: JxDocument }) =>
    (page.doc.$elements ?? []).map((entry) => (isString(entry) ? undefined : entry.$ref));

  test("a component the page uses but declares nowhere is registered anyway", async () => {
    const page = await compose({
      "components/site-card.json": CARD,
      "pages/index.json": JSON.stringify({
        children: [{ tagName: "site-card" }],
        tagName: "main",
      }),
    });

    expect(refsOf(page)).toEqual(["./components/site-card.json"]);
  });

  /* A repeater renders from `map` and a `$switch` from `cases`, neither of which is a child: a card
     named only there drew as an empty element in the preview while the build drew it whole. */
  test("a component named only by a repeater's row or a switch case is registered", async () => {
    const page = await compose({
      "components/site-card.json": CARD,
      "components/site-note.json": JSON.stringify({ tagName: "site-note" }),
      "components/site-tile.json": JSON.stringify({ tagName: "site-tile" }),
      "pages/index.json": JSON.stringify({
        children: [
          {
            children: { $prototype: "Array", items: [], map: { tagName: "site-card" } },
            tagName: "div",
          },
          { $prototype: "Array", items: [], map: { tagName: "site-tile" } },
          { $switch: "a", cases: { a: { tagName: "site-note" } }, tagName: "div" },
        ],
        tagName: "main",
      }),
    });

    expect(refsOf(page)).toEqual([
      "./components/site-card.json",
      "./components/site-tile.json",
      "./components/site-note.json",
    ]);
  });

  test("a component named by a tag expression, markup, state or a case in its own file is registered", async () => {
    const page = await compose({
      "components/x-chosen.json": JSON.stringify({ tagName: "x-chosen" }),
      "components/x-filed.json": JSON.stringify({ tagName: "x-filed" }),
      "components/x-marked.json": JSON.stringify({ tagName: "x-marked" }),
      "components/x-stored.json": JSON.stringify({ tagName: "x-stored" }),
      "pages/index.json": JSON.stringify({
        children: [
          {
            tagName: {
              $expression: {
                initial: "div",
                operator: "?:",
                target: { $ref: "#/state/on" },
                value: "x-chosen",
              },
            },
          },
          { innerHTML: "<x-marked></x-marked>", tagName: "div" },
          { $switch: "a", cases: { a: { $ref: "../views/a.json" } }, tagName: "div" },
        ],
        state: { body: [{ tagName: "x-stored" }], on: true },
        tagName: "main",
      }),
      "views/a.json": JSON.stringify({ children: [{ tagName: "x-filed" }], tagName: "div" }),
    });

    expect(refsOf(page).toSorted()).toEqual([
      "./components/x-chosen.json",
      "./components/x-filed.json",
      "./components/x-marked.json",
      "./components/x-stored.json",
    ]);
  });

  test("a component a $ref opened first is still registered, and a broken one fails nothing", async () => {
    const page = await compose({
      "components/x-card.json": JSON.stringify({ tagName: "x-card" }),
      "pages/index.json": JSON.stringify({
        children: [
          {
            $switch: "a",
            cases: { a: { $ref: "../components/x-card.json" }, b: { $ref: "../views/bad.json" } },
            tagName: "div",
          },
        ],
        tagName: "main",
      }),
      "views/bad.json": "{ not json",
    });

    expect(refsOf(page)).toEqual(["./components/x-card.json"]);
  });

  /*
   * The build gets this free by scanning HTML it has already rendered, and the canvas does not do it
   * at all. Here the definition has to be opened, so a component bringing a component is the case
   * that decides whether opening it was worth doing.
   */
  test("the walk is transitive: a component's own components are found by reading it", async () => {
    const page = await compose({
      "components/site-check.json": JSON.stringify({ tagName: "site-check" }),
      "components/site-pricing.json": JSON.stringify({
        children: [{ tagName: "site-check" }],
        tagName: "site-pricing",
      }),
      "pages/index.json": JSON.stringify({
        children: [{ tagName: "site-pricing" }],
        tagName: "main",
      }),
    });

    expect(refsOf(page)).toEqual([
      "./components/site-pricing.json",
      "./components/site-check.json",
    ]);
  });

  /*
   * A layout writes `../components/nav.json` and discovery would write `./components/nav.json` for
   * the same file. Comparing the strings registers it twice; comparing what they RESOLVE to is what
   * makes them one entry — and the declared one is still walked, so what it brings is still found.
   */
  test("a component already declared is walked, not declared a second time", async () => {
    const page = await compose({
      "components/site-check.json": JSON.stringify({ tagName: "site-check" }),
      "components/site-nav.json": JSON.stringify({
        children: [{ tagName: "site-check" }],
        tagName: "site-nav",
      }),
      "layouts/base.json": JSON.stringify({
        $elements: [{ $ref: "../components/site-nav.json" }],
        children: [{ tagName: "site-nav" }, { tagName: "slot" }],
        tagName: "body",
      }),
      "pages/index.json": JSON.stringify({ $layout: "./layouts/base.json", tagName: "main" }),
    });

    expect(refsOf(page)).toEqual(["../components/site-nav.json", "./components/site-check.json"]);
  });

  // The project's own, merged by `injectContext` before discovery runs for exactly this reason.
  test("a component the PROJECT declares is not re-declared per page", async () => {
    const page = await compose(
      {
        "components/site-card.json": CARD,
        "pages/index.json": JSON.stringify({
          children: [{ tagName: "site-card" }],
          tagName: "main",
        }),
      },
      { $elements: [{ $ref: "./components/site-card.json" }] },
    );

    expect(refsOf(page)).toEqual(["./components/site-card.json"]);
  });

  /*
   * A hyphenated tag is not necessarily this project's: it may come from an npm package the author
   * declared, or be a typo. Either way the tree has no file to point at, so inventing a `$ref` would
   * turn a silent unknown element into a failed fetch.
   */
  test("a hyphenated tag the project has no component for is left alone", async () => {
    const page = await compose({
      "pages/index.json": JSON.stringify({
        children: [{ tagName: "sl-button" }],
        tagName: "main",
      }),
    });

    expect(page.doc.$elements).toBeUndefined();
  });

  test("a project with no component library adds nothing at all", async () => {
    const page = await compose({ "pages/index.json": PAGE });

    expect(page.doc.$elements).toBeUndefined();
  });

  // Only `.json`: a `$ref` is fetched and parsed by the BROWSER, which has no extension parser.
  test("a .jxn component is found, because this origin answers it as JSON", async () => {
    const page = await compose({
      "components/x-card.jxn": "x-card",
      "pages/index.jxn": "main { x-card }",
    });
    expect(refsOf(page)).toEqual(["./components/x-card.jxn"]);
  });

  test("a component in a format the browser cannot parse is not pointed at", async () => {
    const page = await compose({
      "components/site-card.md": "# card",
      "pages/index.json": JSON.stringify({
        children: [{ tagName: "site-card" }],
        tagName: "main",
      }),
    });

    expect(page.doc.$elements).toBeUndefined();
  });
});
