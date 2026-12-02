/**
 * The project's page index: every routed page with the `$translationKey` it declares, and the
 * translation set a page belongs to for the route parameters chosen for it.
 *
 * `$page.alternates` (site-architecture.md §13.5) is a property of the whole route table: the build
 * has every page's route and every dynamic route's expansion, and a live host has only the files.
 * The index is the part that needs no data. A static page's translation is its pattern; a dynamic
 * page's is its pattern filled with the route parameters chosen for it, and a dynamic sibling
 * without chosen values is left out, because its concrete URLs are the ones its data names.
 *
 * The index is read through {@link PageIO}, so the live preview ({@link composePage}) and Studio's
 * canvas both answer from one derivation. It has no platform imports.
 *
 * @docs framework/site/i18n
 */

import { isNonNullObject, isString } from "@jxsuite/schema/guards";
import { isNativeDocumentPath, parseNativeDocument } from "@jxsuite/schema/jxn";
import { translationSets } from "@jxsuite/schema/locale";
import type { ResolvedI18n, TranslationMember, TranslationRoute } from "@jxsuite/schema/locale";
import type { JxDocument } from "@jxsuite/schema/types";
import type { SiteRoute } from "./context.ts";
import { fileToRoute, fillRoutePattern, isRoutedPageFile } from "./routes.ts";

/** Reading the working tree, as {@link pageIndex} needs it. A `SiteIO` is one. */
export interface PageIO {
  /** A project file's text, or null when the tree has no such file. */
  read: (path: string) => Promise<string | null>;
  /** Every non-deleted path in the tree. */
  paths: () => readonly string[];
  /** Parse a non-JSON document through its format. Absent where the host has no format registry. */
  parse?: (path: string, text: string) => Promise<JxDocument | null> | JxDocument | null;
}

/** One routed page in the index. */
export interface IndexedPage {
  /** Project path of the page source, e.g. `pages/blog/[slug].json`. */
  sourcePath: string;
  /** The route pattern, e.g. `/blog/:slug`. */
  urlPattern: string;
  /** The dynamic parameter names the pattern takes, in declaration order. */
  params: string[];
  /** The `$translationKey` the page declares, when it declares one. */
  translationKey?: string;
}

/**
 * The `$translationKey` a page declares. A page that cannot be read or parsed declares none, which
 * is the answer a broken file gives everywhere else too (`pages-discovery.ts`).
 */
async function declaredKey(io: PageIO, path: string): Promise<string | undefined> {
  const text = await io.read(path);
  if (text === null || !text.includes("$translationKey")) {
    return undefined;
  }
  let doc: JxDocument | null;
  try {
    doc = isNativeDocumentPath(path)
      ? parseNativeDocument(text, path)
      : io.parse
        ? await io.parse(path, text)
        : null;
  } catch {
    return undefined;
  }
  const key: unknown = isNonNullObject(doc) ? doc.$translationKey : undefined;
  return isString(key) && key !== "" ? key : undefined;
}

/**
 * Every routed page in the project, in path order, with the key it declares.
 *
 * @param {PageIO} io
 * @returns {Promise<IndexedPage[]>}
 */
export async function pageIndex(io: PageIO): Promise<IndexedPage[]> {
  const pages = io
    .paths()
    .map((path) => path.replace(/^\.\//, ""))
    .filter((path) => path.startsWith("pages/") && isRoutedPageFile(path))
    .toSorted((a, b) => a.localeCompare(b));
  return Promise.all(
    pages.map(async (sourcePath) => {
      const route = fileToRoute(sourcePath);
      const entry: IndexedPage = {
        params: route.params,
        sourcePath,
        urlPattern: route.urlPattern,
      };
      const translationKey = await declaredKey(io, sourcePath);
      if (translationKey !== undefined) {
        entry.translationKey = translationKey;
      }
      return entry;
    }),
  );
}

/**
 * The route a page is served at with the route parameters chosen for it: the pattern with those
 * values filled in, and `_pathParams` the values themselves. This is the route the build gives the
 * matching built page (`expandDynamicRoutes`), so a host that calls it gets the build's URL.
 *
 * A catch-all's `*` takes the value chosen under its bracket name, else the one chosen value no
 * `:name` segment consumes, because the picker keys values by `$paths.param`, which need not be the
 * bracket name. With no value chosen the pattern is the URL, the honest placeholder.
 *
 * @param {string} sourcePath - Project path of the page, with or without a leading `./`
 * @param {Readonly<Record<string, string>>} [params] - The chosen route parameters
 * @returns {SiteRoute}
 */
export function routeForPage(
  sourcePath: string,
  params: Readonly<Record<string, string>> = {},
): SiteRoute {
  const path = sourcePath.replace(/^\.\//, "");
  const file = fileToRoute(path);
  let filled = { ...params };
  if (file.isCatchAll) {
    const last = file.params.at(-1);
    const named = new Set(file.params.slice(0, -1));
    const rest =
      (last === undefined ? undefined : params[last]) ??
      Object.entries(params).find(([key]) => !named.has(key))?.[1];
    if (rest !== undefined) {
      filled = { ...params, "*": rest };
    }
  }
  return {
    _pathParams: { ...params },
    sourcePath: path,
    urlPattern: fillRoutePattern(file.urlPattern, filled),
  };
}

/**
 * The translation set of one page, as the members its `$page.alternates` lists: each member's URL
 * is concrete for `params`, the page itself is its own `current.urlPattern`, and a dynamic sibling
 * without its values is left out. Empty when there is no locale config or the page is not indexed.
 *
 * @param {readonly IndexedPage[]} index - {@link pageIndex}'s answer
 * @param {{ sourcePath: string; urlPattern: string }} current - The page being drawn and its URL
 * @param {Readonly<Record<string, string>>} params - The route parameters chosen for it
 * @param {ResolvedI18n | null} i18n
 * @returns {TranslationMember[]}
 */
export function translationsFor(
  index: readonly IndexedPage[],
  current: { sourcePath: string; urlPattern: string },
  params: Readonly<Record<string, string>>,
  i18n: ResolvedI18n | null,
): TranslationMember[] {
  const sourcePath = current.sourcePath.replace(/^\.\//, "");
  const self = index.find((page) => page.sourcePath === sourcePath);
  if (i18n === null || self === undefined) {
    return [];
  }
  const routes: TranslationRoute[] = index.map((page) =>
    page.translationKey === undefined
      ? { urlPattern: page.urlPattern }
      : { translationKey: page.translationKey, urlPattern: page.urlPattern },
  );
  const members = translationSets(routes, i18n).sets.get(self.urlPattern) ?? [];
  const pageOf = new Map(index.map((page) => [page.urlPattern, page]));
  const out: TranslationMember[] = [];
  for (const member of members) {
    /* Every member's pattern is one the index lists, so the lookup always answers; `self` is the
       answer a member could only get from a pattern the index does not list, which it never does. */
    const page = pageOf.get(member.urlPattern) ?? self;
    if (page.sourcePath === self.sourcePath) {
      out.push({ locale: member.locale, urlPattern: current.urlPattern });
      continue;
    }
    const url = routeForPage(page.sourcePath, params).urlPattern;
    if (!/[:*]/.test(url)) {
      out.push({ locale: member.locale, urlPattern: url });
    }
  }
  return out;
}
