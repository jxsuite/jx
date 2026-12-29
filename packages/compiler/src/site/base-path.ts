/**
 * Base-path.ts — re-rooting a build's output onto the path the site is deployed under.
 *
 * A site at `https://example.pages.dev/m/my-site/` is served from `/m/my-site/`, and every
 * absolute-path reference the build emits — `/assets/vue-reactivity.js`,
 * `/components/site-counter.js`, `/images/hero.jpg` — resolves against `example.pages.dev/`
 * instead, where nothing is. The page renders blank rather than merely wrong, because the runtime
 * assets 404 first (issue 235).
 *
 * **The base is not a new option.** `project.json`'s `url` is the base URI every emitted reference
 * is resolved against (RFC 3986 §5), and the compiler was resolving against its ORIGIN and
 * discarding its path. `siteBasePath` in `@jxsuite/schema/asset-paths` reads the path back; a
 * second `build.base` key would be a second writer on the one fact the canonical links and the
 * sitemap are already built from, free to disagree with them.
 *
 * **The rewrite happens on finished HTML, and that is the point.** The alternative is to thread a
 * prefix through the twelve emitters that can put a URL on a page — the import map and its
 * modulepreloads, three page-template tiers that each write their own map, component scripts,
 * island modules, sidecar and npm bundles, image `srcset`, `$head` entries, and whatever a page
 * author wrote by hand. That list is exactly the kind that is complete until the next emitter is
 * added, and #227 was already one emitter's map disagreeing with another's. One pass over the bytes
 * that ship cannot drift from them.
 *
 * Outputs that are not HTML keep their own handling, because each has a syntax and none of them can
 * be found by looking at a tag: `_headers`, `_redirects`, the service worker's precache list and
 * scope, `manifest.webmanifest`, and the absolute URLs in `sitemap.xml` and `robots.txt`.
 *
 * Everything here is idempotent (see `withBase`), so a value an emitter already prefixed survives
 * this pass unchanged.
 *
 * @docs framework/site/deployment
 */

import { formatSrcset, parseSrcset, withBase } from "@jxsuite/schema/asset-paths";
import { isMappedArray, isNonNullObject, isString } from "@jxsuite/schema/guards";
import type { JxDocument, JxElement, JxMutableNode } from "@jxsuite/schema/types";

/**
 * Attributes whose value is a single URL.
 *
 * `href` and `src` are most of the traffic; the rest are the ones a Jx page can actually emit —
 * `<form action>`, `<button formaction>`, `<video poster>`, `<object data>`. Anything not listed is
 * left alone, which is the safe direction: a missed URL 404s visibly on a subpath deployment, while
 * a rewritten non-URL corrupts a page that was working.
 */
const URL_ATTRS = new Set(["href", "src", "poster", "action", "formaction", "data"]);

/** Attributes whose value is a `srcset` candidate list rather than one URL. */
const SRCSET_ATTRS = new Set(["srcset", "imagesrcset"]);

/**
 * One HTML tag: the name, then attributes with quoted values consumed whole.
 *
 * Consuming quotes matters — a `>` inside an attribute value would otherwise end the tag early and
 * leave the rest of its attributes as text this pass never looks at.
 */
const TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;

/** One attribute inside a tag's attribute blob. */
const ATTR_RE = /([a-zA-Z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;

/** `url(...)` inside a CSS value, capturing the optional quote so it can be put back. */
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;

/** A JSON string literal holding an absolute-path reference — an import map's keys and values. */
const JSON_ABS_PATH_RE = /"(\/[^"/][^"]*)"/g;

/** `<script type="importmap">…</script>`, whose body is JSON rather than markup. */
const IMPORTMAP_RE = /(<script\b[^>]*\btype\s*=\s*["']importmap["'][^>]*>)([\s\S]*?)(<\/script>)/gi;

/** `<style>…</style>`, whose body is CSS rather than markup. */
const STYLE_BLOCK_RE = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi;

/**
 * `<meta>` names whose `content` is a URL.
 *
 * `content` is the one attribute here that usually holds prose, so it is rewritten only when the
 * same tag says the value is a URL. OpenGraph and Twitter image/player metas are the cases a page
 * actually produces from an author-written `/hero.jpg`.
 */
const URL_META_RE =
  /\b(?:property|name)\s*=\s*["'](?:og:|twitter:)[\w:.-]*(?:image|url|video|audio|player)[\w:.-]*["']/i;

/**
 * A quote around a `url()` target that survived attribute escaping.
 *
 * In a `style` ATTRIBUTE the quotes inside `url("…")` are escaped, so the target arrives wrapped in
 * `&quot;` rather than in a character {@link CSS_URL_RE} would have treated as a delimiter. Left
 * alone the value no longer starts with `/` and is silently skipped — a background image that 404s
 * on a subpath deployment with nothing to show for it.
 */
const ENTITY_QUOTE_RE = /^(&quot;|&#34;|&apos;|&#39;)([\s\S]*)\1$/;

/**
 * Rewrite every `url(...)` in a CSS fragment: a `<style>` block, a `style` attribute, or a
 * stylesheet the build writes as a file of its own.
 *
 * @param {string} css
 * @param {string} base - From `siteBasePath`; `""` returns the text untouched
 * @returns {string}
 */
export function rewriteCssUrls(css: string, base: string): string {
  return mapCssUrls(css, (url) => withBase(base, url));
}

/** One URL in, the URL to ship out: the shape both rewrites in this module are written against. */
export type UrlMap = (url: string) => string;

/** {@link rewriteCssUrls} under any {@link UrlMap}. */
export function mapCssUrls(css: string, map: UrlMap): string {
  return css.replaceAll(CSS_URL_RE, (match, quote: string, inner: string) => {
    const raw = inner.trim();
    const escaped = ENTITY_QUOTE_RE.exec(raw);
    const target = escaped ? escaped[2]! : raw;
    const out = map(target);
    if (out === target) {
      return match;
    }
    return `url(${quote}${escaped ? `${escaped[1]}${out}${escaped[1]}` : out}${quote})`;
  });
}

/** Rewrite one attribute value, or return it unchanged when the attribute carries no URL. */
function rewriteAttrValue(tag: string, attrs: string, name: string, value: string, map: UrlMap) {
  const lower = name.toLowerCase();
  if (URL_ATTRS.has(lower)) {
    return map(value);
  }
  if (SRCSET_ATTRS.has(lower)) {
    const candidates = parseSrcset(value);
    return candidates.length === 0
      ? value
      : formatSrcset(candidates.map((c) => ({ descriptor: c.descriptor, url: map(c.url) })));
  }
  if (lower === "style") {
    return mapCssUrls(value, map);
  }
  if (lower === "content" && tag === "meta" && URL_META_RE.test(attrs)) {
    return map(value);
  }
  return value;
}

/**
 * Re-root every site-absolute URL in a page's HTML onto `base`.
 *
 * `base` of `""` is a site at an origin root, and the HTML is returned untouched — no allocation
 * and no risk for the deployment Jx documents.
 *
 * @param {string} html - A finished page
 * @param {string} base - From `siteBasePath`
 * @returns {string} The page as it should ship
 */
export function rewriteHtmlBase(html: string, base: string): string {
  if (base === "") {
    return html;
  }
  return rewriteHtmlUrls(html, (url) => withBase(base, url));
}

/**
 * Pass every URL a page's HTML carries through `map`: the attributes, `srcset` candidates, `url()`
 * targets and import-map entries {@link rewriteHtmlBase} re-roots.
 *
 * The base-path rewrite is one map; publishing a locale's pages onto its own origin
 * (site-architecture.md §13.8) is another, over the same places for the same reason — one pass over
 * the bytes that ship cannot drift from the list of emitters that wrote them.
 *
 * @param {string} html - A finished page
 * @param {UrlMap} map - Answers each URL with the one to ship; returns its input to leave it alone
 * @returns {string}
 */
export function rewriteHtmlUrls(html: string, map: UrlMap): string {
  let out = html.replaceAll(IMPORTMAP_RE, (_match, open: string, body: string, close: string) => {
    /* The import map's KEYS are addressable too: a map may name a module by URL rather than by bare
       specifier, and a key left at the old root would resolve to a file the build did not write. */
    const rewritten = body.replaceAll(
      JSON_ABS_PATH_RE,
      (_literal, path: string) => `"${map(path)}"`,
    );
    return open + rewritten + close;
  });

  out = out.replaceAll(
    STYLE_BLOCK_RE,
    (_m, open: string, css: string, close: string) => open + mapCssUrls(css, map) + close,
  );

  return out.replaceAll(TAG_RE, (match, tagName: string, attrs: string) => {
    if (attrs === "") {
      return match;
    }
    const tag = tagName.toLowerCase();
    const rewrittenAttrs = attrs.replaceAll(
      ATTR_RE,
      (whole, name: string, _quoted: string, dq: string | undefined, sq: string | undefined) => {
        const quote = dq === undefined ? "'" : '"';
        const value = dq ?? sq ?? "";
        const next = rewriteAttrValue(tag, attrs, name, value, map);
        return next === value ? whole : `${name}=${quote}${next}${quote}`;
      },
    );
    return rewrittenAttrs === attrs ? match : `<${tagName}${rewrittenAttrs}>`;
  });
}

/** One element node: its `attributes`, then the element properties written beside `tagName`. */
function mapNode(node: JxElement | JxMutableNode, map: UrlMap): void {
  const tag = isString(node.tagName) ? node.tagName.toLowerCase() : "";
  const { attributes } = node;
  if (isNonNullObject(attributes)) {
    for (const [name, value] of Object.entries(attributes)) {
      if (isString(value)) {
        attributes[name] = rewriteAttrValue(tag, "", name, value, map);
      }
    }
  }
  /* An element property is written under its IDL name (`src`, `formAction`), which lowercases to
     the content attribute it reflects. `style` here is a style object, never CSS text, and its
     rules ship in the component's stylesheet, which is re-rooted as a file. */
  for (const name of Object.keys(node)) {
    const lower = name.toLowerCase();
    const value = node[name];
    if (isString(value) && (URL_ATTRS.has(lower) || SRCSET_ATTRS.has(lower))) {
      node[name] = rewriteAttrValue(tag, "", lower, value, map);
    }
  }
  // Markup a node carries as text is HTML like any other, optimized pictures included.
  if (isString(node.innerHTML)) {
    node.innerHTML = rewriteHtmlUrls(node.innerHTML, map);
  }
}

/** A node, then everything it can render: children, a repeater's template, `$switch` cases. */
function mapTree(def: JxMutableNode[string], map: UrlMap): void {
  if (!isNonNullObject(def) || Array.isArray(def)) {
    return;
  }
  if (isMappedArray(def)) {
    mapTree(def.map, map);
    return;
  }
  /* SAFETY: a non-array object in a document's element tree that is not a repeater is an element
     node, which is all the tree holds besides strings. */
  const node = def as JxMutableNode;
  mapNode(node, map);
  const { cases, children } = node;
  if (Array.isArray(children)) {
    for (const child of children) {
      mapTree(child, map);
    }
  } else {
    mapTree(children, map);
  }
  if (isNonNullObject(cases)) {
    for (const caseNode of Object.values(cases)) {
      mapTree(caseNode, map);
    }
  }
}

/**
 * Re-root every site-absolute URL a document's own markup writes, in place: the document-side
 * counterpart of {@link rewriteHtmlBase}, for a definition compiled into a module.
 *
 * A component's module is JavaScript, which the HTML pass never reads, and it replaces the markup
 * the page prerendered. Left alone it drew `/hero.jpg` over the prerender's `/m/site/hero.jpg`: the
 * picture a visitor had already been shown 404ed the moment the element upgraded. The same
 * attributes are rewritten by the same rule (`href`, `src`, `poster`, `action`, `formaction`,
 * `data`, `srcset`, `imagesrcset` and `url()` in a `style` attribute), on every node the definition
 * can render, so the optimizer's candidate lists are covered with the rest. A `${…}` template that
 * does not open with `/`, and a value that arrives through state, are data and are left as
 * written.
 *
 * @param {JxDocument | JxElement} doc - Mutated
 * @param {string} base - From `siteBasePath`; `""` leaves the document untouched
 */
export function rebaseDocument(doc: JxDocument | JxElement, base: string): void {
  if (base !== "") {
    mapDocumentUrls(doc, (url) => withBase(base, url));
  }
}

/**
 * {@link rebaseDocument} under any {@link UrlMap}, over the same places.
 *
 * @param {JxDocument | JxElement} doc - Mutated
 * @param {UrlMap} map - Answers each URL with the one to ship; returns its input to leave it alone
 */
export function mapDocumentUrls(doc: JxDocument | JxElement, map: UrlMap): void {
  mapTree(doc, map);
}

/** A fenced code block: its text is code, not links, and is shipped as written. */
const MD_FENCE_RE = /^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\2[`~]*[ \t]*$/gm;

/** An inline link or image destination: `](dest)`, `](<dest>)`, `](dest "title")`. */
const MD_INLINE_RE = /\]\(([ \t]*)(<[^<>\n]*>|[^\s()<>]+)/g;

/** A link reference definition: `[id]: dest`. */
const MD_REFDEF_RE = /^( {0,3}\[[^\]\n]+\]:[ \t]*)(<[^<>\n]*>|\S+)/gm;

/** One destination through `map`, its angle brackets kept. */
function mapMarkdownDestination(dest: string, map: UrlMap): string {
  if (dest.startsWith("<") && dest.endsWith(">")) {
    const inner = dest.slice(1, -1);
    const out = map(inner);
    return out === inner ? dest : `<${out}>`;
  }
  return map(dest);
}

/**
 * Pass every URL a Markdown document carries through `map`: inline link and image destinations,
 * link reference definitions, and the URLs of any raw HTML it holds ({@link rewriteHtmlUrls}).
 *
 * An export sidecar (`index.md` beside `index.html`) is a page of its own that a reader follows
 * links in, so it needs the same publishing as the HTML: under `origin` routing a route-table link
 * `/es/about/` would otherwise 404 on the origin that serves it as `/about/` (site-architecture.md
 * §13.8), and under a base path every site-absolute link would miss the subpath. Fenced code is
 * left as written.
 *
 * @param {string} markdown - A finished Markdown document
 * @param {UrlMap} map - Answers each URL with the one to ship; returns its input to leave it alone
 * @returns {string}
 */
export function rewriteMarkdownUrls(markdown: string, map: UrlMap): string {
  let out = "";
  let last = 0;
  for (const fence of markdown.matchAll(MD_FENCE_RE)) {
    out += rewriteMarkdownProse(markdown.slice(last, fence.index), map) + fence[0];
    last = fence.index + fence[0].length;
  }
  return out + rewriteMarkdownProse(markdown.slice(last), map);
}

function rewriteMarkdownProse(text: string, map: UrlMap): string {
  const links = text
    .replaceAll(
      MD_INLINE_RE,
      (_m, space: string, dest: string) => `](${space}${mapMarkdownDestination(dest, map)}`,
    )
    .replaceAll(
      MD_REFDEF_RE,
      (_m, head: string, dest: string) => head + mapMarkdownDestination(dest, map),
    );
  return rewriteHtmlUrls(links, map);
}
