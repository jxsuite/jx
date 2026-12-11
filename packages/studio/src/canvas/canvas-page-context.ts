/**
 * The `$site` and `$page` a page or a collection entry is drawn with on the canvas.
 *
 * A built page reads `${$page.locale}`, `${$page.url}` and `${$site.name}` from the state the build
 * injects (site-architecture.md §10, §13.4). The canvas injected none of it, so every one of those
 * bindings was undefined there: a component handed `$page.locale` as its locale threw a
 * `RangeError` and was not rendered, and a multilingual page drew no list at all. The injection is
 * `@jxsuite/site/context`'s, the one the build calls, because a host that improvised its own subset
 * would differ from the build in whichever field it forgot.
 *
 * The route is the document's own: a page's route is the build's route for it with the parameters
 * chosen for the preview (`canvasPageRoute`); an entry's URL is from its collection's template page
 * in the entry's own language (studio.md §22.5), with the entry filling the page's parameter. An
 * entry with no page to draw it in has no route, so it has no `$page` (§4.1).
 *
 * @docs studio/interface/canvas
 */

import { injectContext } from "@jxsuite/site/context";
import { isRoutedPageFile } from "@jxsuite/site/routes";
import { translationsFor } from "@jxsuite/site/page-index";
import { isString } from "@jxsuite/schema/guards";
import { resolveI18n, singleOriginI18n } from "@jxsuite/schema/locale";
import type { ResolvedI18n, TranslationMember } from "@jxsuite/schema/locale";
import { collectionForFile } from "../content/collection-match";
import { collectionPage, entryLocale, entryUrl } from "../content/collection-pages";
import { canvasPageRoute } from "../page-params";
import { projectPageIndex } from "./page-index";
import type { SiteRoute } from "@jxsuite/site/context";
import type {
  JxDocument,
  JxDocumentValue,
  JxStateDefinition,
  ProjectConfig,
} from "@jxsuite/schema/types";

/** The two injected state entries. */
export interface PageContext {
  $site: JxStateDefinition;
  $page: JxStateDefinition;
}

/** What {@link pageContextFor} reads off the document being drawn. */
export interface PageContextSource {
  /** The project-relative path of the page or entry. */
  documentPath: string;
  /** Whether it is a collection entry rather than a page. */
  isEntry: boolean;
  /** The document's own `title` and `$lang`, which win over the route's. */
  title?: JxDocumentValue | undefined;
  lang?: JxDocumentValue | undefined;
  /** An entry's fields (Markdown frontmatter), which may fill its URL and title. */
  fields?: Readonly<Record<string, JxDocumentValue | undefined>> | null;
  /** The route parameters chosen for a dynamic page's preview. */
  params?: Readonly<Record<string, string>>;
}

/**
 * Whether a project-relative path is one of a site's pages: a routed file under `pages/`, the files
 * the build routes and wraps and injects (`isRoutedPageFile`). An `_` file there is a component.
 */
export function isPagePath(documentPath: string): boolean {
  return (
    (documentPath.startsWith("pages/") || documentPath.startsWith("./pages/")) &&
    isRoutedPageFile(documentPath)
  );
}

/** The parameters `url` fills in `pattern`, by position: `/blog/:slug` and `/blog/a` → `{slug: a}`. */
export function routeParams(pattern: string, url: string): NonNullable<SiteRoute["_pathParams"]> {
  const values = url.split("/");
  const out: NonNullable<SiteRoute["_pathParams"]> = {};
  for (const [i, name] of pattern.split("/").entries()) {
    const value = values[i];
    if (name.startsWith(":") && value !== undefined) {
      out[name.slice(1)] = value;
    }
  }
  return out;
}

/**
 * The route a document is drawn at, as the build would serve it, or null when it has none: an entry
 * no collection page draws has no route. A page's route is {@link canvasPageRoute}'s.
 */
export async function routeOf(source: PageContextSource): Promise<SiteRoute | null> {
  const { documentPath, fields, isEntry, params } = source;
  if (!isEntry) {
    return canvasPageRoute(documentPath, params);
  }
  const match = collectionForFile(documentPath);
  const page = match ? await collectionPage(match.name, entryLocale(documentPath)) : null;
  if (!page) {
    return null;
  }
  const url = entryUrl(page, documentPath, fields);
  if (url === null) {
    return { _pathParams: {}, sourcePath: page.path, urlPattern: page.pattern };
  }
  return { _pathParams: routeParams(page.pattern, url), sourcePath: page.path, urlPattern: url };
}

/**
 * The translation set of a page's route, as `$page.alternates` lists it: the project's page index
 * (`canvas/page-index.ts`) answers for the route's parameters. Empty without locale config.
 *
 * @param {SiteRoute} route - A page's route
 * @param {ResolvedI18n | null} i18n
 * @returns {Promise<TranslationMember[]>}
 */
export async function translationsForRoute(
  route: SiteRoute,
  i18n: ResolvedI18n | null,
): Promise<TranslationMember[]> {
  if (i18n === null || route.sourcePath === undefined) {
    return [];
  }
  return translationsFor(
    await projectPageIndex(),
    { sourcePath: route.sourcePath, urlPattern: route.urlPattern },
    route._pathParams ?? {},
    i18n,
  );
}

/**
 * The `$site` and `$page` for one document, injected exactly as the build injects them, or `null`
 * when the document has no route (no project configuration, or an entry no page draws).
 */
export async function pageContextFor(
  source: PageContextSource,
  projectConfig: ProjectConfig | null | undefined,
): Promise<PageContext | null> {
  if (!projectConfig) {
    return null;
  }
  const route = await routeOf(source);
  if (route === null) {
    return null;
  }
  const fieldTitle = source.fields?.title;
  const title = isString(source.title) ? source.title : isString(fieldTitle) ? fieldTitle : null;
  // A scratch document: the injection writes project state, `$media`, imports and `$elements` onto
  // The document it is handed, and the canvas composes those its own way. Only the two context
  // Entries are taken from it.
  const doc: JxDocument = { state: {} };
  if (title !== null) {
    doc.title = title;
  }
  if (isString(source.lang)) {
    doc.$lang = source.lang;
  }
  /* The canvas shows every locale from one origin, so `origin` routing is read as its prefixed tree
     (site-architecture.md §13.8) and `$page.url` is the URL the canvas is browsing. The translation
     set is read off the same tree, so `$page.alternates` and `$page.url` agree. */
  const i18n = singleOriginI18n(resolveI18n(projectConfig).i18n);
  const translations = source.isEntry ? [] : await translationsForRoute(route, i18n);
  const scratch = injectContext(doc, projectConfig, route, null, i18n, translations);
  const { $page, $site } = scratch.state ?? {};
  return $page === undefined || $site === undefined ? null : { $page, $site };
}
