/**
 * The Site panel's derivations — pure, no DOM, no platform (`specs/studio.md` §5.7).
 *
 * The panel lists the project as an author thinks of it: pages by address, then the templates,
 * components and media pages are made of. Everything here turns facts the flow has already gathered
 * (paths, `$paths.contentType`, entry counts) into the rows the surface draws, so the ordering, the
 * nesting, the labels and the filter are testable without a project.
 *
 * **Routes come from the router.** Rows are ordered and labelled with `fileToRoute` and
 * `compareRoutes` from `@jxsuite/site/routes` — the functions the build's page discovery sorts with
 * — so the panel's order is the order the site resolves routes in, and a label is the URL a visitor
 * types. `isRoutedPageFile` drops the `_`-prefixed files and directories the router ignores, and,
 * given the extensions the build routes, the files it would not read as a page.
 *
 * **A page waiting on its format is listed, not hidden.** A `.md` page in a project whose Markdown
 * format has not loaded (its package is not installed yet, or the install failed) is still the
 * author's page. It is listed where its route would sort, as an `unresolved` row that says it needs
 * its extension, rather than vanishing from the panel with no word about why.
 *
 * **A language folder is not a page's name.** Under a project's `i18n`, `pages/ar/index.json` is
 * the Arabic Home, so it is labelled "Home (ar)", not "Ar": the name comes from the route with the
 * locale segment taken out, and the locale is marked after it.
 *
 * **The working language narrows the Pages section** (`specs/studio.md` §20.6): another language's
 * page is left out, and a collection's count is of its entries in that language
 * ({@link pagesInLanguage}, {@link entryCountsIn}).
 *
 * @docs studio/interface
 */

import { isNativeDocumentPath } from "@jxsuite/schema/jxn";
import { compareRoutes, fileToRoute, isRoutedPageFile } from "@jxsuite/site/routes";
import { localeOfPath, servedLocaleOfPath, translationKeyOfPath } from "@jxsuite/schema/locale";
import { inWorkingLanguage } from "../i18n/working-language";
import type { FileRoute } from "@jxsuite/site/routes";
import type { ResolvedI18n } from "@jxsuite/schema/locale";

/** One file under `pages/`, with the collection its `$paths.contentType` names, if any. */
export interface SitePageFact {
  /** Project-relative, `pages/…`. */
  path: string;
  /** The collection a dynamic page expands over, or `null` for every other page. */
  contentType: string | null;
}

/**
 * Whether a row is the focused document's, as the `data-selected` string the style block keys on: a
 * boolean renders as a bare attribute, which `[data-selected="true"]` cannot match.
 */
export type SiteSelected = "true" | "false";

/** The {@link SiteSelected} string for a comparison. */
export function selectedFlag(selected: boolean): SiteSelected {
  return selected ? "true" : "false";
}

/** One row of the Pages section. Every field is a value the document draws. */
export interface SitePageRow {
  /** The row's identity: the page's path, or `collection:<name>` for a collection heading row. */
  key: string;
  /** What a click opens; empty for a collection heading, which opens nothing yet (§22.5). */
  path: string;
  /** The name: "Home", "About", "Post page", "Posts". */
  label: string;
  /** The URL pattern, or the entry count for a collection heading. */
  detail: string;
  /**
   * `collection` heads a nested group; `page` is a page; `entry-page` is a page nested under one;
   * `unresolved` is a page file whose format is not loaded, so the build cannot route it yet.
   */
  kind: "page" | "collection" | "entry-page" | "unresolved";
  /** Whether the row is the document showing in the focused pane. */
  selected: SiteSelected;
}

/** One row of the Templates section. */
export interface SiteTemplateRow {
  key: string;
  path: string;
  label: string;
  /** "default layout" for the project's `defaults.layout`, else empty. */
  detail: string;
  selected: SiteSelected;
}

/** One component card. */
export interface SiteComponentRow {
  /** The tag — unique in a project's registry, so it is the card's key and its drag identity. */
  key: string;
  tagName: string;
  /** The definition file, or empty for a package component with none. */
  path: string;
  label: string;
  /** The card's tooltip: what a click does for this card, and that it drags. */
  hint: string;
  selected: SiteSelected;
}

/** One media thumbnail. */
export interface SiteMediaRow {
  /** The project file — what a thumbnail drags and what Open shows. */
  key: string;
  path: string;
  name: string;
  /** `image` draws a thumbnail; anything else draws the file's name on a plain tile. */
  thumb: "image" | "file";
  /** The URL the parent realm can load — empty for a non-image. */
  src: string;
  selected: SiteSelected;
}

/** The words a filter is matched against: lower-case, trimmed. Empty matches everything. */
export function filterNeedle(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Whether any of a row's words contains the needle. */
export function matchesFilter(needle: string, ...words: readonly string[]): boolean {
  return needle === "" || words.some((word) => word.toLowerCase().includes(needle));
}

/** "about-us" → "About us". The first letter is raised; the rest is left as written. */
export function humanize(name: string): string {
  const words = name.replaceAll(/[-_]+/g, " ").trim();
  return words === "" ? name : words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The singular an author would say for one entry of a collection: "posts" → "Post", "stories" →
 * "Story". A label, not a grammar engine: a collection whose name does not end in a plain plural is
 * used as written.
 */
export function singularLabel(collection: string): string {
  const name = humanize(collection);
  if (/ies$/i.test(name)) {
    return `${name.slice(0, -3)}y`;
  }
  if (/[^s]s$/i.test(name)) {
    return name.slice(0, -1);
  }
  return name;
}

/** The last path segment without its extension: `pages/blog/index.json` → `index`. */
function stem(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * A label with the page's language marked after it, "Home (ar)", when the page sits in a locale
 * folder of the project's `i18n`. A page in no locale folder is left as it is: under
 * `prefix-except-default` that is the default language's copy, which needs no mark.
 */
export function localeMarked(label: string, path: string, i18n: ResolvedI18n | null): string {
  const locale = localeOfPath(path, i18n);
  return locale === null ? label : `${label} (${locale})`;
}

/**
 * A page's name, from its route rather than its file: `/` is Home, `/about` is About, an index file
 * is named for its directory, and a dynamic page for the last static segment of its URL
 * (`/project_tag/:slug` is Project tag), because that is the name the URL gives it.
 *
 * A page in a locale folder is named for the rest of its route and marked with its locale
 * ({@link localeMarked}): `pages/ar/index.json` is "Home (ar)" and `pages/fr-ca/a-propos.json` is
 * "A propos (fr-CA)", where the route alone named them "Ar" and "Fr ca"'s page.
 *
 * @param route - The page's route, `fileToRoute(path)`.
 * @param path - The page file.
 * @param i18n - The project's resolved `i18n`, or null for a project with one language.
 */
export function pageLabel(
  route: FileRoute,
  path: string,
  i18n: ResolvedI18n | null = null,
): string {
  if (localeOfPath(path, i18n) !== null) {
    const key = translationKeyOfPath(path, i18n);
    return localeMarked(pageLabel(fileToRoute(key), key), path, i18n);
  }
  if (route.urlPattern === "/") {
    return "Home";
  }
  const segments = route.urlPattern.split("/").filter((segment) => segment !== "");
  const isParam = (segment: string): boolean => segment === "*" || segment.startsWith(":");
  const last = segments.at(-1) ?? stem(path);
  if (!isParam(last)) {
    return humanize(last);
  }
  /* A dynamic page is named for the directory its URL names (`/author/:slug` is Author), and only
     a route with no static segment at all falls back to its file's parameter name. */
  const named = segments.findLast((segment) => !isParam(segment));
  return humanize(named ?? stem(path).replaceAll(/[[\].]/g, ""));
}

/**
 * The extensions a first-party page format claims (`@jxsuite/parser`'s Markdown, and the variants
 * its content loader reads). A file under `pages/` with one of these is a page that is waiting on
 * its format when no loaded format claims it, not a stray file: it is listed as `unresolved`.
 */
export const FORMAT_PAGE_EXTENSIONS: readonly string[] = [".md", ".markdown", ".mdx"];

/** The detail an unresolved page row shows where a page shows its URL. */
export const UNRESOLVED_PAGE_DETAIL = "needs extension";

/** The lower-cased extension of a path's last segment, or `""`. */
function extensionOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

/**
 * Whether a file under `pages/` is a page the router WOULD route if its format were loaded: its
 * path is routable, its extension is a {@link FORMAT_PAGE_EXTENSIONS} one, and no extension the
 * build routes now claims it. Without `extensions` nothing is judged, so nothing is unresolved.
 */
export function isUnresolvedPageFile(path: string, extensions?: readonly string[]): boolean {
  if (extensions === undefined || !isRoutedPageFile(path)) {
    return false;
  }
  const ext = extensionOf(path);
  return FORMAT_PAGE_EXTENSIONS.includes(ext) && !extensions.includes(ext);
}

/** What {@link pageRows} needs from the router besides the page files themselves. */
export interface PageRouting {
  /** The extensions the build routes (`routedPageExtensions`). */
  extensions?: readonly string[];
  /** The project's resolved `i18n`, or null for a project in one language. */
  i18n?: ResolvedI18n | null;
}

interface RoutedPage {
  fact: SitePageFact;
  route: FileRoute;
  /** Listed only to say its format is missing: never nested, never opened as a page. */
  unresolved: boolean;
}

/**
 * The Pages section's rows, in route order, with every page whose `$paths.contentType` names a
 * declared collection nested under that collection's heading row.
 *
 * The heading sits where its FIRST page would have sat, so a collection's group keeps the router's
 * order rather than being hoisted above the static pages. A `contentType` that names no declared
 * collection is listed as an ordinary page: nesting it under a heading for a collection the project
 * does not have would be inventing one.
 *
 * A file whose format is not loaded ({@link isUnresolvedPageFile}) is listed in route order as an
 * `unresolved` row, never nested: its `$paths` could not be read without the format.
 *
 * @param pages - Every file under `pages/`, routed or not.
 * @param collections - Declared collection names, mapped to their entry counts (`null` while
 *   unknown).
 * @param activePath - The focused document's path, which marks its row selected.
 * @param routing - What the router knows besides the paths: the extensions the build routes (a file
 *   without one, `index.json.bak`, is not a page; omitted, the extension is not judged) and the
 *   project's `i18n`, which marks a page in a locale folder with its language.
 */
export function pageRows(
  pages: readonly SitePageFact[],
  collections: ReadonlyMap<string, number | null>,
  activePath: string | null,
  routing: PageRouting = {},
): SitePageRow[] {
  const i18n = routing.i18n ?? null;
  const routed: RoutedPage[] = pages
    .flatMap((fact): RoutedPage[] => {
      if (isRoutedPageFile(fact.path, routing.extensions)) {
        return [{ fact, route: fileToRoute(fact.path), unresolved: false }];
      }
      return isUnresolvedPageFile(fact.path, routing.extensions)
        ? [{ fact, route: fileToRoute(fact.path), unresolved: true }]
        : [];
    })
    .toSorted((a, b) => compareRoutes(a.route, b.route) || a.fact.path.localeCompare(b.fact.path));
  const rows: SitePageRow[] = [];
  const pageRow = (
    fact: SitePageFact,
    route: FileRoute,
    kind: "page" | "entry-page",
    label: string,
  ): SitePageRow => ({
    detail: route.urlPattern,
    key: fact.path,
    kind,
    label,
    path: fact.path,
    selected: selectedFlag(fact.path === activePath),
  });
  /* A collection's pages, in route order. Its whole group is emitted at its heading, because the
     surface nests by position: a page left where it sorted would read as the previous group's. */
  const groups = new Map<string, RoutedPage[]>();
  for (const page of routed) {
    const collection = page.unresolved ? null : page.fact.contentType;
    if (collection !== null && collections.has(collection)) {
      groups.set(collection, [...(groups.get(collection) ?? []), page]);
    }
  }
  const headed = new Set<string>();
  for (const { fact, route, unresolved } of routed) {
    if (unresolved) {
      rows.push({
        ...pageRow(fact, route, "page", pageLabel(route, fact.path, i18n)),
        detail: UNRESOLVED_PAGE_DETAIL,
        kind: "unresolved",
      });
      continue;
    }
    const collection = fact.contentType;
    const group = collection === null ? undefined : groups.get(collection);
    if (collection === null || group === undefined) {
      rows.push(pageRow(fact, route, "page", pageLabel(route, fact.path, i18n)));
      continue;
    }
    if (headed.has(collection)) {
      continue;
    }
    headed.add(collection);
    rows.push({
      detail: entryCountLabel(collections.get(collection) ?? null),
      key: `collection:${collection}`,
      kind: "collection",
      label: humanize(collection),
      path: "",
      selected: "false",
    });
    const entryPage = `${singularLabel(collection)} page`;
    for (const member of group) {
      const label = localeMarked(entryPage, member.fact.path, i18n);
      rows.push(pageRow(member.fact, member.route, "entry-page", label));
    }
  }
  return rows;
}

/**
 * The pages the working language lists: each page served in it, and each page served in none.
 *
 * Judged by the locale a page is SERVED as (`servedLocaleOfPath`), the rule the Content home's
 * Pages use and the one that marks "Home (ar)", widened by `routing`: under `prefix-except-default`
 * an unprefixed page is the default language's, so working in English keeps `pages/index.json` and
 * working in Arabic leaves it out. A page served in no language (one outside the locale tree under
 * `prefix-always`) serves every language, and stays.
 *
 * @param working - The working language, `""` for every one, which keeps every page.
 */
export function pagesInLanguage(
  pages: readonly SitePageFact[],
  i18n: ResolvedI18n | null,
  working: string,
): SitePageFact[] {
  return pages.filter((page) => inWorkingLanguage(servedLocaleOfPath(page.path, i18n), working));
}

/**
 * Each collection's entry count under the working language, from the language of each entry: an
 * entry in no language counts in every one, as it is listed in every one. A collection whose
 * listing has not landed stays `null`, which reads as "still counting".
 */
export function entryCountsIn(
  collections: ReadonlyMap<string, readonly (string | null)[] | null>,
  working: string,
): Map<string, number | null> {
  return new Map(
    [...collections].map(([name, locales]) => [
      name,
      locales === null
        ? null
        : locales.filter((locale) => inWorkingLanguage(locale, working)).length,
    ]),
  );
}

/** "12 entries", "1 entry", or "" while the count is still being read. */
export function entryCountLabel(count: number | null): string {
  if (count === null) {
    return "";
  }
  return `${count} ${count === 1 ? "entry" : "entries"}`;
}

/**
 * Keep the page rows a filter matches. A collection heading stays when it matches or when any page
 * under it does, so a match is never shown without the group it belongs to.
 */
export function filterPageRows(rows: readonly SitePageRow[], needle: string): SitePageRow[] {
  if (needle === "") {
    return [...rows];
  }
  const kept: SitePageRow[] = [];
  let heading: SitePageRow | null = null;
  let headingKept = false;
  for (const row of rows) {
    if (row.kind === "collection") {
      heading = row;
      headingKept = matchesFilter(needle, row.label);
      if (headingKept) {
        kept.push(row);
      }
      continue;
    }
    if (row.kind === "page" || row.kind === "unresolved") {
      heading = null;
    }
    const groupMatched = row.kind === "entry-page" && headingKept;
    if (groupMatched || matchesFilter(needle, row.label, row.detail, row.path)) {
      if (heading && !headingKept) {
        kept.push(heading);
        headingKept = true;
      }
      kept.push(row);
    }
  }
  return kept;
}

/**
 * The Templates section's rows: every JSON layout under `layouts/`, by path. Layouts are JSON only
 * (the layout resolver parses nothing else), so a non-JSON file there is not a template.
 *
 * The project's default layout (`defaults.layout`) says so. No row says how many pages use it:
 * counting would ask the reference index once per template on every paint, which is a project-wide
 * sweep per row (`specs/studio.md` §5.7).
 */
export function templateRows(
  paths: readonly string[],
  activePath: string | null,
  needle: string,
  defaultPath: string | null = null,
): SiteTemplateRow[] {
  return paths
    .filter((path) => isNativeDocumentPath(path))
    .toSorted((a, b) => a.localeCompare(b))
    .flatMap((path) => {
      const label = humanize(stem(path));
      if (!matchesFilter(needle, label, path)) {
        return [];
      }
      return [
        {
          detail: path === defaultPath ? "default layout" : "",
          key: path,
          label,
          path,
          selected: selectedFlag(path === activePath),
        },
      ];
    });
}
