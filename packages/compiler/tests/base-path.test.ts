/**
 * Base-path.test.ts — a site deployed under a subpath, from the string math up to `dist/`.
 *
 * The defect (issue 235): every URL a build emitted was an absolute-path reference, so a site at
 * `example.pages.dev/m/probe/` resolved all of them against `example.pages.dev/` and the page
 * rendered blank — the runtime assets 404 before anything can draw.
 *
 * The end-to-end block below is the issue's own repro, asserted rather than described: one project
 * whose `url` carries a path, built, with every output the deployment actually reads checked for
 * URLs a host serving from that path can resolve. It is deliberately paired with a second build of
 * the SAME fixture at an origin root, because the failure that would matter most now is the
 * opposite one — a prefix appearing where no base was ever declared.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { JsonValue } from "@jxsuite/schema/types";
import {
  rebaseDocument,
  rewriteCssUrls,
  rewriteHtmlBase,
  rewriteHtmlUrls,
  rewriteMarkdownUrls,
} from "../src/site/base-path";
import { buildSite } from "../src/site/site-build";

// ─── The HTML pass ───────────────────────────────────────────────────────────

const BASE = "/m/probe";

describe("rewriteHtmlBase", () => {
  test("an empty base returns the identical string, not a copy", () => {
    // The deployment Jx documents is a site at its own origin root, so this is the common path:
    // No allocation, no regex, and no chance of a rewrite where none was asked for.
    const html = '<a href="/about">x</a>';
    expect(rewriteHtmlBase(html, "")).toBe(html);
  });

  test("re-roots the import map and its modulepreload hints", () => {
    // The two that motivated the report: the page renders blank when these 404, rather than
    // Merely looking wrong.
    const html =
      '<script type="importmap">{"imports":{"@vue/reactivity":"/assets/vue-reactivity.js"}}</script>' +
      '<link rel="modulepreload" href="/assets/vue-reactivity.js">';
    expect(rewriteHtmlBase(html, BASE)).toBe(
      '<script type="importmap">{"imports":{"@vue/reactivity":"/m/probe/assets/vue-reactivity.js"}}</script>' +
        '<link rel="modulepreload" href="/m/probe/assets/vue-reactivity.js">',
    );
  });

  test("re-roots an import map KEY, which addresses a module by URL", () => {
    const html =
      '<script type="importmap">{"imports":{"/assets/lit-html/":"/assets/lit-html/"}}</script>';
    expect(rewriteHtmlBase(html, BASE)).toContain(
      '{"imports":{"/m/probe/assets/lit-html/":"/m/probe/assets/lit-html/"}}',
    );
  });

  test("re-roots component scripts, images, srcset and the rest of the URL attributes", () => {
    const html =
      '<script type="module" src="/components/site-counter.js"></script>' +
      '<img src="/images/hero.jpg" srcset="/images/hero-400.jpg 400w, /images/hero-800.jpg 800w">' +
      '<form action="/search"><button formaction="/go"></button></form>' +
      '<video poster="/p.jpg"></video><object data="/o.pdf"></object>';
    const out = rewriteHtmlBase(html, BASE);
    expect(out).toContain('src="/m/probe/components/site-counter.js"');
    expect(out).toContain('src="/m/probe/images/hero.jpg"');
    expect(out).toContain(
      'srcset="/m/probe/images/hero-400.jpg 400w, /m/probe/images/hero-800.jpg 800w"',
    );
    expect(out).toContain('action="/m/probe/search"');
    expect(out).toContain('formaction="/m/probe/go"');
    expect(out).toContain('poster="/m/probe/p.jpg"');
    expect(out).toContain('data="/m/probe/o.pdf"');
  });

  test("leaves every reference that does not mean 'from the site root'", () => {
    /* Only an absolute-path reference moves when the site root moves (RFC 3986 §5). An absolute
       URL, a protocol-relative one, a fragment, a query and a relative path each resolve against
       something else, and rewriting any of them would break a page that was working. */
    const html =
      '<a href="https://ext.example/x">a</a><a href="//cdn.example/x">b</a>' +
      '<a href="#top">c</a><a href="?q=1">d</a><a href="./rel">e</a><a href="../up">f</a>' +
      '<img src="data:image/png;base64,AA">';
    expect(rewriteHtmlBase(html, BASE)).toBe(html);
  });

  test("is idempotent, so an emitter that already prefixed does not compound", () => {
    const html = '<a href="/m/probe/about">x</a><a href="/m/probe">home</a>';
    expect(rewriteHtmlBase(html, BASE)).toBe(html);
    expect(rewriteHtmlBase(rewriteHtmlBase('<a href="/about">x</a>', BASE), BASE)).toBe(
      '<a href="/m/probe/about">x</a>',
    );
  });

  test("re-roots url() in a <style> block and in a style attribute, escaped or not", () => {
    const html =
      "<style>.a{background:url(/images/bg.png)}</style>" +
      '<div style="background:url(&quot;/images/b.png&quot;)"></div>' +
      "<p style=\"background:url('/images/c.png')\"></p>";
    const out = rewriteHtmlBase(html, BASE);
    expect(out).toContain("url(/m/probe/images/bg.png)");
    expect(out).toContain("url(&quot;/m/probe/images/b.png&quot;)");
    expect(out).toContain("url('/m/probe/images/c.png')");
  });

  test("leaves a CSS url() unchanged when it does not mean 'from the site root'", () => {
    // An external URL and one already carrying the base both resolve unchanged by `withBase` —
    // RewriteCssUrls must return the original match verbatim rather than re-wrapping it.
    const html =
      "<style>.a{background:url(https://ext.example/bg.png)}</style>" +
      `<div style="background:url(${BASE}/images/already.png)"></div>`;
    const out = rewriteHtmlBase(html, BASE);
    expect(out).toContain("url(https://ext.example/bg.png)");
    expect(out).toContain(`url(${BASE}/images/already.png)`);
  });

  test("re-roots a URL-bearing meta content and leaves prose alone", () => {
    /* `content` is the one attribute here that usually holds prose, so it moves only when the same
       tag says the value is a URL. A description that happens to start with a slash must not. */
    const html =
      '<meta property="og:image" content="/hero.jpg">' +
      '<meta name="twitter:image" content="/card.png">' +
      '<meta name="description" content="/usr/bin is where it lives">';
    const out = rewriteHtmlBase(html, BASE);
    expect(out).toContain('<meta property="og:image" content="/m/probe/hero.jpg">');
    expect(out).toContain('<meta name="twitter:image" content="/m/probe/card.png">');
    expect(out).toContain('content="/usr/bin is where it lives"');
  });

  test("a > inside an attribute value does not end the tag early", () => {
    // Consuming quoted values whole is what keeps the attributes after one from becoming text this
    // Pass never looks at — which would silently skip the href below.
    const html = '<a title="a > b" href="/about">x</a>';
    expect(rewriteHtmlBase(html, BASE)).toBe('<a title="a > b" href="/m/probe/about">x</a>');
  });

  test("single-quoted and unquoted-adjacent attributes keep their quoting", () => {
    expect(rewriteHtmlBase("<a href='/about'>x</a>", BASE)).toBe("<a href='/m/probe/about'>x</a>");
  });
});

// ─── The document pass ───────────────────────────────────────────────────────

/* The same places the base-path rewrite reaches, under any map: how `origin` routing publishes a
   page's links onto its locale's origin (site-architecture.md §13.8). */
describe("rewriteHtmlUrls", () => {
  const map = (url: string) => (url.startsWith("/es/") ? url.slice(3) : url);

  test("passes every URL-bearing place through the map, and leaves the rest", () => {
    const html =
      '<a href="/es/about/">a</a><img srcset="/es/a.png 1x, /b.png 2x" style="background:url(/es/c.png)">' +
      '<style>.x{background:url("/es/d.png")}</style>' +
      '<script type="importmap">{"imports":{"x":"/es/x.js"}}</script>' +
      '<meta property="og:url" content="/es/about/"><meta name="description" content="/es/ prose">';
    const out = rewriteHtmlUrls(html, map);
    expect(out).toContain('href="/about/"');
    expect(out).toContain('srcset="/a.png 1x, /b.png 2x"');
    expect(out).toContain("url(/c.png)");
    expect(out).toContain('url("/d.png")');
    expect(out).toContain('"x":"/x.js"');
    expect(out).toContain('content="/about/">');
    expect(out).toContain('content="/es/ prose"');
  });
});

describe("rewriteMarkdownUrls", () => {
  const map = (url: string) => (url.startsWith("/es/") ? url.slice(3) : url);

  test("maps inline link and image destinations, with or without a title or brackets", () => {
    expect(rewriteMarkdownUrls('[a](/es/x/) ![b](/es/i.png "t") [c](</es/y z/>)', map)).toBe(
      '[a](/x/) ![b](/i.png "t") [c](</y z/>)',
    );
  });

  test("maps reference definitions and raw HTML", () => {
    expect(rewriteMarkdownUrls('[r]: /es/r/\n<a href="/es/h/">h</a>', map)).toBe(
      '[r]: /r/\n<a href="/h/">h</a>',
    );
  });

  test("leaves fenced code, fragments and other URLs as written", () => {
    const md = "```\n[a](/es/x/)\n```\n[f](#main) [o](https://e.example/es/z/)";
    expect(rewriteMarkdownUrls(md, map)).toBe(md);
  });
});

describe("rebaseDocument", () => {
  const definition = () => ({
    attributes: { "data-href": "/kept", href: "/root" },
    cases: {
      a: { attributes: { src: "/a.png" }, tagName: "img" },
    },
    children: [
      "text",
      {
        children: [
          {
            attributes: { srcset: "/o/hero-640.avif 640w, /o/hero-1280.avif 1280w" },
            tagName: "source",
          },
          { attributes: { src: { $ref: "#/state/src" } }, src: "/hero.jpg", tagName: "img" },
        ],
        tagName: "picture",
      },
      {
        $prototype: "Array",
        items: [],
        map: { formAction: "/send", poster: "${state.poster}", tagName: "button" },
      },
      { innerHTML: '<img src="/in.png" srcset="/in.png 1x">', tagName: "div" },
      { attributes: { style: "background: url(/bg.png)" }, tagName: "p" },
    ],
    tagName: "x-card",
  });

  test("re-roots every URL the definition's own markup writes", () => {
    const doc = definition();
    rebaseDocument(doc, BASE);
    expect(doc).toEqual({
      attributes: { "data-href": "/kept", href: "/m/probe/root" },
      cases: {
        a: { attributes: { src: "/m/probe/a.png" }, tagName: "img" },
      },
      children: [
        "text",
        {
          children: [
            {
              attributes: {
                srcset: "/m/probe/o/hero-640.avif 640w, /m/probe/o/hero-1280.avif 1280w",
              },
              tagName: "source",
            },
            {
              attributes: { src: { $ref: "#/state/src" } },
              src: "/m/probe/hero.jpg",
              tagName: "img",
            },
          ],
          tagName: "picture",
        },
        {
          $prototype: "Array",
          items: [],
          map: { formAction: "/m/probe/send", poster: "${state.poster}", tagName: "button" },
        },
        {
          innerHTML: '<img src="/m/probe/in.png" srcset="/m/probe/in.png 1x">',
          tagName: "div",
        },
        { attributes: { style: "background: url(/m/probe/bg.png)" }, tagName: "p" },
      ],
      tagName: "x-card",
    });
  });

  test("is idempotent, and an empty base leaves the document as written", () => {
    const once = definition();
    rebaseDocument(once, BASE);
    const twice = structuredClone(once);
    rebaseDocument(twice, BASE);
    expect(twice).toEqual(once);

    const untouched = definition();
    rebaseDocument(untouched, "");
    expect(untouched).toEqual(definition());
  });

  test("a children value that is one repeater is walked through its template", () => {
    const map = { href: "/row", tagName: "a" };
    rebaseDocument({ children: { $prototype: "Array", items: [], map }, tagName: "x-list" }, BASE);
    expect(map.href).toBe("/m/probe/row");
  });
});

describe("rewriteCssUrls", () => {
  test("re-roots a stylesheet's own url() references", () => {
    expect(rewriteCssUrls("a { background: url(/x.png) } b { src: url(x.woff) }", BASE)).toBe(
      "a { background: url(/m/probe/x.png) } b { src: url(x.woff) }",
    );
    expect(rewriteCssUrls("a { background: url(/x.png) }", "")).toBe(
      "a { background: url(/x.png) }",
    );
  });
});

// ─── The whole build ─────────────────────────────────────────────────────────

const TMP = resolve(import.meta.dir, "__test-base-path__");

function writeJSON(path: string, obj: JsonValue) {
  mkdirSync(resolve(TMP, ...path.split("/").slice(0, -1)), { recursive: true });
  writeFileSync(resolve(TMP, path), JSON.stringify(obj, null, 2), "utf8");
}

const read = (path: string) => readFileSync(resolve(TMP, path), "utf8");

/** Rewrite `project.json`'s `url` and rebuild, so one fixture answers both deployments. */
async function buildAt(url: string) {
  writeJSON("project.json", {
    build: { outDir: "./dist" },
    defaults: { layout: "./layouts/base.json" },
    // Off because the suite runs without a built native addon, and the base pass runs
    // Over the finished HTML either way — an optimized `srcset` reaches it as an attribute.
    images: { optimize: false },
    manifest: { enabled: true, icons: [{ sizes: "192x192", src: "/icon-192.png" }], scope: "/" },
    name: "Probe",
    redirects: { "/old": "/new" },
    serviceWorker: { precache: ["/"] },
    url,
  });
  return buildSite(TMP, { verbose: false });
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  writeJSON("layouts/base.json", {
    children: [{ children: [{ tagName: "slot" }], tagName: "main" }],
    tagName: "div",
  });
  writeJSON("pages/index.json", {
    children: [
      { children: ["Home"], tagName: "h1" },
      { attributes: { href: "/about" }, children: ["About"], tagName: "a" },
      { attributes: { src: "/hero.jpg" }, tagName: "img" },
    ],
    title: "Home",
  });
  writeJSON("pages/about.json", { children: [{ children: ["About"], tagName: "h1" }] });
  /* A live component: its module replaces what the page prerendered, so the URLs it draws have to
     be the ones the page carried. */
  writeJSON("components/probe-card.json", {
    children: [
      { attributes: { href: "/about" }, children: ["About"], tagName: "a" },
      {
        attributes: { srcset: "/hero.jpg 1x, /hero@2x.jpg 2x" },
        src: "/hero.jpg",
        tagName: "img",
      },
      {
        attributes: { poster: "/hero.jpg" },
        style: { backgroundImage: "url(/hero.jpg)" },
        tagName: "video",
      },
      { attributes: { href: "https://example.org/x" }, children: ["Out"], tagName: "a" },
      {
        children: ["${state.count}"],
        onclick: { $ref: "#/state/add" },
        tagName: "button",
      },
    ],
    state: {
      add: { $prototype: "Function", body: "state.count++" },
      count: 0,
    },
    tagName: "probe-card",
  });
  // A shadow component: its module links its own sheet into a root it attaches.
  writeJSON("components/probe-root.json", {
    $shadow: "open",
    children: [
      { children: ["${state.count}"], onclick: { $ref: "#/state/add" }, tagName: "button" },
    ],
    state: { add: { $prototype: "Function", body: "state.count++" }, count: 0 },
    style: { backgroundImage: "url(/hero.jpg)" },
    tagName: "probe-root",
  });
  writeJSON("pages/card.json", {
    children: [{ tagName: "probe-card" }, { tagName: "probe-root" }],
    title: "Card",
  });
  mkdirSync(resolve(TMP, "public"), { recursive: true });
  writeFileSync(resolve(TMP, "public/hero.jpg"), "jpg", "utf8");
  writeFileSync(resolve(TMP, "public/icon-192.png"), "png", "utf8");
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("a site whose url carries a path", () => {
  test("every output a host reads names a URL under that path", async () => {
    const result = await buildAt("https://example.pages.dev/m/probe/");
    expect(result.errors).toEqual([]);

    /* The page. `/about` and `/hero.jpg` are AUTHOR-written, and they break exactly the way the
       runtime assets do — the issue's fix has to reach every absolute URL the build emits, not
       only the two that motivated the report. */
    const html = read("dist/index.html");
    expect(html).toContain('href="/m/probe/about"');
    expect(html).toContain('src="/m/probe/hero.jpg"');
    expect(html).not.toMatch(/(?:href|src)="\/(?!m\/probe)/);

    // The canonical link keeps the base: §5.2 resolution against `/about` would have dropped it.
    expect(html).toContain('href="https://example.pages.dev/m/probe/"');

    // `<loc>` is built like the canonical URL, so the two always agree.
    expect(read("dist/sitemap.xml")).toContain(
      "<loc>https://example.pages.dev/m/probe/about/</loc>",
    );
    expect(read("dist/robots.txt")).toContain(
      "Sitemap: https://example.pages.dev/m/probe/sitemap.xml",
    );

    /* A `_headers` pattern is matched against the REQUEST path, and a request arrives under the
       base — so a rule left at the bare path matches nothing, silently. */
    const headers = read("dist/_headers");
    expect(headers).toContain("/m/probe/*");
    expect(headers).not.toMatch(/^\/\*$/m);

    // Both halves of a redirect are site URLs: the source is matched against the request path and
    // The destination is where the visitor is sent.
    expect(read("dist/_redirects")).toContain("/m/probe/old /m/probe/new 301");

    // The worker runs in the browser; every URL in it is a request path.
    const sw = read("dist/sw.js");
    expect(sw).toContain('const PRECACHE = ["/m/probe/"]');
    expect(sw).toContain('const CACHE_FIRST = "/m/probe/images/_optimized/"');
    /* A scope a worker's own URL is not inside fails to register outright — the one failure in this
       list that is loud. The default scope `/` re-roots to `/m/probe/`, keeping its trailing slash,
       which is the form a scope takes. */
    expect(html).toContain(
      "navigator.serviceWorker.register('/m/probe/sw.js',{scope:\"/m/probe/\"}",
    );

    const manifest: JsonValue = JSON.parse(read("dist/manifest.webmanifest"));
    expect(manifest).toEqual(
      expect.objectContaining({
        icons: [{ sizes: "192x192", src: "/m/probe/icon-192.png" }],
        scope: "/m/probe/",
        start_url: "/m/probe/",
      }),
    );
  }, 120_000);

  test("a component module draws the URLs its prerender carries", async () => {
    const result = await buildAt("https://example.pages.dev/m/probe/");
    expect(result.errors).toEqual([]);
    const module = read("dist/components/probe-card.js");
    expect(module).toContain("/m/probe/about");
    expect(module).toContain("/m/probe/hero.jpg 1x, /m/probe/hero@2x.jpg 2x");
    expect(module).not.toMatch(/["'`=]\/(?:about|hero)/);
    expect(module).toContain("https://example.org/x");
    expect(read("dist/components/probe-card.css")).toContain("url(/m/probe/hero.jpg)");
    // A shadow root's sheet is fetched as written, from the link the prerender or the module adds.
    expect(read("dist/components/probe-root.js")).toContain(
      'href: "/m/probe/components/probe-root.css"',
    );
    expect(read("dist/components/probe-root.css")).toContain("url(/m/probe/hero.jpg)");
    expect(read("dist/card/index.html")).toContain(
      '<link rel="stylesheet" href="/m/probe/components/probe-root.css">',
    );
  }, 120_000);

  test("the same fixture at an origin root emits no prefix anywhere", async () => {
    /* The regression that would matter most now is the opposite one. A site at its own origin root
       is what Jx documents, and a stray prefix there breaks every working deployment. */
    const result = await buildAt("https://example.com");
    expect(result.errors).toEqual([]);

    const html = read("dist/index.html");
    expect(html).toContain('href="/about"');
    expect(html).toContain('src="/hero.jpg"');
    expect(html).not.toContain("/m/probe");
    expect(read("dist/_redirects")).toContain("/old /new 301");
    expect(read("dist/_headers")).toMatch(/^\/\*$/m);
    expect(read("dist/sw.js")).toContain('const PRECACHE = ["/"]');
    expect(read("dist/sitemap.xml")).toContain("<loc>https://example.com/about/</loc>");
  }, 120_000);
});
