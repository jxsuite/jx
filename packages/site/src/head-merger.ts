/**
 * $head merge pipeline — the three levels a page's `<head>` is assembled from.
 *
 * Merges <head> element arrays from three levels:
 *
 * 1. Site.json.$head — global (e.g., favicon, global stylesheet)
 * 2. Layout.$head — layout-level (e.g., shared nav scripts)
 * 3. Page.$head — page-specific (e.g., per-page meta tags)
 *
 * Per site-architecture spec §8:
 *
 * - Later levels override earlier levels for the same element
 * - Deduplication by tagName + key attribute (name, property, rel+href)
 * - Charset and viewport are auto-injected if missing
 *
 * Pure tree and string work with no platform imports, and it lives here rather than in
 * `@jxsuite/compiler` so that hosts which cannot import that package — a browser bundle, a
 * Cloudflare Worker serving a live preview — assemble the same `<head>` the build does.
 */

import { siteAbsoluteUrl } from "@jxsuite/schema/asset-paths";
import { DEFAULT_CHARSET } from "@jxsuite/schema/defs";
import { isJsonObject, isNonNullObject, isString } from "@jxsuite/schema/guards";
import type { JxDocumentValue, JxHeadEntry } from "@jxsuite/schema/types";

/**
 * A `$head` entry as authored JSON can actually hold it, which is wider than {@link JxHeadEntry}: a
 * document may carry a raw HTML string, a hand-written element may leave out `tagName`, and a
 * malformed entry may be `null`. The merge keys and the render tolerate all three, so one bad entry
 * never takes the whole page down with it.
 */
export type AuthoredHeadEntry = Partial<JxHeadEntry> | string | null;

/** What a page knows about itself while its `<head>` is being merged. */
export interface HeadMergeContext {
  title?: string;
  siteName?: string;
  lang?: string;
  /**
   * The `<meta charset>` value; the HTML Standard's `utf-8` when absent (site-architecture.md
   * §3.1).
   */
  charset?: string;
  url?: string;
  siteUrl?: string;
  pageUrl?: string;
  /** `rel="alternate"` links for this page's translations (site-architecture.md §13.5). */
  alternates?: readonly { hreflang: string; href: string }[];
}

/**
 * A page's `$head` with its own `description` property stated as the description meta.
 *
 * A page names its description the way it names its title: as a property of the document, which for
 * a Markdown page is a frontmatter key (`description: …` beside `title: …`). It is the PAGE's
 * description, so it beats the site's and the layout's, and it is written ahead of the page's own
 * `$head` so an explicit `<meta name="description">` there still wins, like every entry stated
 * twice at one level. A value that is not a non-empty string states nothing. The entry goes through
 * the same template resolution as the rest of the page's head, so a dynamic page's
 * `"${state.entry.data.summary}"` is filled per route.
 *
 * Before this, the build read no such property, so the museum starter's three pages and every
 * migrated Markdown page carrying `description:` shipped no description at all (site-architecture
 * §8.4), while Studio showed the value in a field of its own beside the head's empty one.
 *
 * @param {AuthoredHeadEntry[]} pageHead - The page's own `$head`
 * @param {JxDocumentValue | undefined} description - The page document's `description` property, as
 *   authored JSON holds it
 * @returns {AuthoredHeadEntry[]} The head the page level merges
 */
export function withPageDescription<T extends AuthoredHeadEntry>(
  pageHead: readonly T[],
  description: JxDocumentValue | undefined,
): (T | JxHeadEntry)[] {
  if (!isString(description) || description.trim() === "") {
    return [...pageHead];
  }
  const entry: JxHeadEntry = {
    attributes: { content: description, name: "description" },
    tagName: "meta",
  };
  return [entry, ...pageHead];
}

/**
 * Merge $head arrays from site, layout, and page levels.
 *
 * @param {JxHeadEntry[]} [siteHead] - Site.json $head entries
 * @param {JxHeadEntry[]} [layoutHead] - Layout $head entries (may be empty)
 * @param {JxHeadEntry[]} [pageHead] - Page $head entries (may be empty)
 * @param {HeadMergeContext} [context] - { title, lang, charset, url, pageUrl }
 * @returns {JxHeadEntry[]} Merged, deduplicated $head array
 */
export function mergeHead(
  siteHead: JxHeadEntry[] = [],
  layoutHead: JxHeadEntry[] = [],
  pageHead: JxHeadEntry[] = [],
  context: HeadMergeContext = {},
) {
  // Start with auto-injected defaults
  const defaults: JxHeadEntry[] = [
    { attributes: { charset: context.charset ?? DEFAULT_CHARSET }, tagName: "meta" },
    {
      attributes: {
        content: "width=device-width, initial-scale=1",
        name: "viewport",
      },
      tagName: "meta",
    },
  ];

  // Merge layers: site → layout → page (later wins)
  const merged = new Map<string, JxHeadEntry>();

  for (const entry of [...defaults, ...siteHead, ...layoutHead, ...pageHead]) {
    const key = headEntryKey(entry);
    merged.set(key, entry);
  }

  // Insert <title> if present
  const title = context.title ?? context.siteName ?? "Jx Site";
  merged.set("title", { children: [title], tagName: "title" });

  // Add canonical URL if provided
  if (context.pageUrl && context.siteUrl) {
    /* Resolved as a RELATIVE-path reference so a `siteUrl` with a path keeps it: RFC 3986 §5.2
       replaces the whole path for an absolute-path reference, which would point every canonical
       link and `og:url` on a subpath deployment at a page the origin root does not serve. */
    const canonical = siteAbsoluteUrl(context.pageUrl, context.siteUrl);
    /*
     * An author-supplied canonical wins, like every other auto-injected entry (§8.4). This used a
     * hand-written `link:canonical` key that `headEntryKey` never produces, so the author's entry
     * and this one landed under different keys and the page got BOTH — which is the one thing a
     * canonical link must not be.
     */
    const hasAuthored = [...merged.values()].some(
      (e: AuthoredHeadEntry) =>
        isNonNullObject(e) && e.tagName === "link" && e.attributes?.rel === "canonical",
    );
    if (!hasAuthored) {
      const entry: JxHeadEntry = {
        attributes: { href: canonical, rel: "canonical" },
        tagName: "link",
      };
      merged.set(headEntryKey(entry), entry);
    }
    // Auto OpenGraph identity (site-architecture §8.4) — author-supplied values win.
    if (!merged.has("meta:og:url")) {
      merged.set("meta:og:url", {
        attributes: { content: canonical, property: "og:url" },
        tagName: "meta",
      });
    }
  }
  if (context.siteName && !merged.has("meta:og:site_name")) {
    merged.set("meta:og:site_name", {
      attributes: { content: context.siteName, property: "og:site_name" },
      tagName: "meta",
    });
  }

  /*
   * Locale alternates (site-architecture.md §13.5). Keyed through `headEntryKey` like everything
   * else, which is what keeps a set of them from collapsing: they share `rel="alternate"` and
   * differ only in `hreflang`, and `x-default` conventionally shares its `href` with the default
   * locale's entry. Before the key accounted for the qualifying attribute this whole feature was
   * impossible — the set became one link.
   *
   * An author-supplied alternate for the same `hreflang` wins, like every other auto entry.
   */
  for (const alternate of context.alternates ?? []) {
    const entry: JxHeadEntry = {
      attributes: { href: alternate.href, hreflang: alternate.hreflang, rel: "alternate" },
      tagName: "link",
    };
    const key = headEntryKey(entry);
    if (!merged.has(key)) {
      merged.set(key, entry);
    }
  }

  return [...merged.values()];
}

/**
 * Generate a deduplication key for a <head> element. Elements with the same key are considered
 * duplicates; the last one wins.
 *
 * @param {AuthoredHeadEntry} entry
 * @returns {string}
 */
function headEntryKey(entry: AuthoredHeadEntry) {
  if (!isNonNullObject(entry)) {
    return String(entry);
  }

  const tag = entry.tagName ?? "unknown";
  const attrs = entry.attributes ?? {};

  // <title> — singleton
  if (tag === "title") {
    return "title";
  }

  // <meta charset> — singleton
  if (attrs.charset) {
    return "meta:charset";
  }

  // <meta name="...""> — keyed by name
  if (tag === "meta" && attrs.name) {
    return `meta:${attrs.name}`;
  }

  // <meta property="..."> — keyed by property (Open Graph)
  if (tag === "meta" && attrs.property) {
    return `meta:${attrs.property}`;
  }

  /*
   * <link> — keyed by rel + href + the attribute that distinguishes two links sharing both.
   *
   * `rel` + `href` alone is not identity, and the cases where it fails are the ones a site actually
   * needs: `hreflang="x-default"` conventionally points at the SAME href as the default locale's
   * alternate, and an RSS and an Atom feed are both `rel="alternate"` differing only in `type`.
   * `icon` differs by `sizes` and `stylesheet` by `media` for the same reason.
   */
  if (tag === "link" && attrs.rel) {
    const qualifier = attrs.hreflang ?? attrs.type ?? attrs.media ?? attrs.sizes ?? "";
    return `link:${attrs.rel}:${attrs.href ?? ""}:${String(qualifier)}`;
  }

  // <script src="..."> — keyed by src
  if (tag === "script" && attrs.src) {
    return `script:${attrs.src}`;
  }

  // <style> — unique per content hash
  if (tag === "style") {
    const raw = Array.isArray(entry.children) ? entry.children.join("") : entry.textContent;
    const content = isNonNullObject(raw) ? JSON.stringify(raw) : (raw ?? "");
    return `style:${simpleHash(content)}`;
  }

  // Fallback — use full JSON serialization
  return `${tag}:${JSON.stringify(entry)}`;
}

/**
 * Simple string hash for deduplication (not cryptographic).
 *
 * @param {string} str
 * @returns {string}
 */
function simpleHash(str: string) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    // oxlint-disable-next-line no-bitwise -- classic 31x string hash; the shift is the algorithm
    hash = Math.trunc((hash << 5) - hash + (str.codePointAt(i) ?? 0));
  }
  return hash.toString(36);
}

/**
 * Render a merged $head array to HTML string for insertion into <head>.
 *
 * @param {readonly AuthoredHeadEntry[]} headEntries - Merged head entries
 * @returns {string} HTML string
 */
export function renderHead(headEntries: readonly AuthoredHeadEntry[]) {
  return headEntries.map((e) => renderHeadEntry(e)).join("\n  ");
}

/** The keys of a `$head` entry that {@link renderHeadEntry} reads; every other key goes unrendered. */
const RENDERED_HEAD_KEYS: ReadonlySet<string> = new Set([
  "tagName",
  "attributes",
  "textContent",
  "children",
]);

/**
 * What an authored `$head` holds that the build does not render, as sentences for a warning.
 *
 * An entry is an element with attributes (site-architecture.md §8.1), and its HTML attributes live
 * under `attributes`. The flat shape (`{ "tagName": "meta", "name": "description" }`) was the
 * spec's own example for months, and it renders as a bare `<meta>` with nothing reported anywhere.
 * A `<title>` entry is discarded for the document's `title` property (§8.3), so its other keys are
 * not examined. A `$`-prefixed key is an annotation. An entry that is not a non-null object (a raw
 * HTML string, `null`) states no key and is skipped.
 *
 * @param {readonly unknown[]} entries - The authored, unresolved `$head` entries of one or more
 *   levels
 * @returns {string[]} Distinct sentences, so a caller can say each once across a build
 */
export function unrenderedHeadWarnings(entries: readonly unknown[]): string[] {
  const warnings = new Set<string>();
  for (const entry of entries) {
    if (!isJsonObject(entry)) {
      continue;
    }
    const tag = entry.tagName;
    if (tag === "title") {
      warnings.add(
        '$head: a <title> entry is discarded. The page title is the document\'s "title" property (site-architecture.md §8.1).',
      );
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!RENDERED_HEAD_KEYS.has(key) && !key.startsWith("$")) {
        warnings.add(
          `$head: <${String(tag)}> has a top-level "${key}", which is not rendered. A head element's HTML attributes go under "attributes" (site-architecture.md §8.1).`,
        );
      }
    }
  }
  return [...warnings];
}

/**
 * Render a single $head entry to an HTML string.
 *
 * @param {AuthoredHeadEntry} entry
 * @returns {string}
 */
function renderHeadEntry(entry: AuthoredHeadEntry) {
  if (isString(entry)) {
    return entry;
  }
  if (!isNonNullObject(entry)) {
    return "";
  }

  const tag = entry.tagName;
  const attrs = entry.attributes ?? {};
  const attrStr = Object.entries(attrs)
    .map(([k, v]) => (v === true ? k : `${k}="${escapeAttr(v)}"`))
    .join(" ");

  const open = attrStr ? `<${tag} ${attrStr}>` : `<${tag}>`;

  // Void elements (no closing tag)
  const VOID = new Set(["meta", "link", "base", "br", "hr", "img", "input"]);
  if (tag !== undefined && VOID.has(tag)) {
    return open;
  }

  /*
   * Elements with content. `textContent` may be an OBJECT: that is how a JSON-LD block is authored
   * (§8.5), and serializing it here is what the spec has always promised. Left as-is it reached the
   * page as the string "[object Object]".
   */
  const raw = Array.isArray(entry.children) ? entry.children.join("") : entry.textContent;
  const content = isNonNullObject(raw) ? JSON.stringify(raw, null, 2) : (raw ?? "");
  return `${open}${headText(tag, content)}</${tag}>`;
}

/**
 * The text of a head element as the HTML between its tags. A title is ordinary text, and it may be
 * data a page read from its content. A script and a style are raw text, in which no character
 * reference is read, so only a sequence that would end the element early is defused, by a backslash
 * that changes no string, regular expression or JSON. Anything else is markup its author wrote.
 *
 * @param {string | undefined} tag
 * @param {string} text
 * @returns {string}
 */
function headText(tag: string | undefined, text: string): string {
  if (tag === "title") {
    return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  }
  if (tag === "script") {
    const closed = text.replaceAll(/<\/(?=script)/giu, String.raw`<\/`);
    // `<!--` before `<script` makes the parser read past the element's own end tag.
    return /<script/iu.test(closed) ? closed.replaceAll("<!--", String.raw`<\!--`) : closed;
  }
  return tag === "style" ? text.replaceAll(/<\/(?=style)/giu, String.raw`<\/`) : text;
}

/**
 * @param {string | boolean} val - An attribute value; `true` never reaches here (it renders bare)
 * @returns {string}
 */
function escapeAttr(val: string | boolean) {
  return String(val).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}
