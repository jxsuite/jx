/**
 * $page and $site context injection
 *
 * Injects project-level and page-level context variables into a page's state before compilation.
 * These are available as $site.* and $page.* in template expressions.
 *
 * Per site-architecture spec §10:
 *
 * - `$site.name`, `$site.url`: from the project file's `name` and `url`.
 * - `$site.<key>`: each project `state` entry as written, read-only, never replacing the four names
 *   in {@link SITE_CONTEXT_KEYS} (§10.4).
 * - `$page.url`, `$page.params`: the current page's URL path and dynamic route parameters.
 * - `$page.title`, `$page.description`: the page's own title (else `$site.name`) and the content of
 *   its own description meta, absent when it declares none (§5.5).
 * - `$page.locale`, `$page.dir`: the page's own `$lang`, else the route's, and its writing
 *   direction (§13.4).
 * - `$page.alternates`: this page in every language it exists in (§13.5).
 * - Under `origin` routing, `$site.url` is the page's own locale's origin and every URL above is
 *   the published one rather than the route table's (§13.8).
 * - `$page.pagination`: where a paged route's page sits in its list (§4.3).
 *
 * The page's own facts come from the caller ({@link PageFacts}), read from the page before a layout
 * wrapped it, because the document injected into is the layout's clone and its `title` and `$lang`
 * are the layout's (§5.5). Called with none, the document is read as the page, which is right for a
 * page no layout wrapped.
 *
 * Each project `state` entry is also copied into the page's own `state` unless the page or its
 * layout declares the key.
 *
 * A document that is not a page (a layout, a component definition, a content entry drawn with no
 * page) gets the page-less variant, {@link injectSiteContext}: the same `$site`, state, `$media`,
 * `imports` and `$elements`, and no `$page`, because there is no page for it to describe.
 *
 * The site build is not the only thing that has to produce this state. A page rendered live — on
 * the studio's canvas, or by the cloud's preview origin — binds `${$site.name}` and `${$page.url}`
 * exactly as a built page does, and a host that improvised its own subset would differ from the
 * build in whichever field it forgot. So the injection lives here, with no platform imports; the
 * one thing that genuinely needed a filesystem, rebasing relative `imports` onto the page's own
 * directory, is injected as {@link ImportRebaser} and simply absent where there are no
 * directories.
 *
 * @docs framework/site/i18n
 */

import { isNonNullObject, isString } from "@jxsuite/schema/guards";
import { escapePathSyntax } from "@jxsuite/schema/asset-paths";
import type {
  JxDocument,
  JxElement,
  JxHeadEntry,
  JxStateObject,
  ProjectConfig,
} from "@jxsuite/schema/types";
import {
  localeDirection,
  localeLabel,
  localeOfRoute,
  publishedRoute,
  publishedUrl,
} from "@jxsuite/schema/locale";
import type { ResolvedI18n, TranslationMember } from "@jxsuite/schema/locale";
import { readPageFacts } from "./layout.ts";
import type { PageFacts } from "./layout.ts";
import type { PagePagination } from "./pagination.ts";

/* A translation set's member is the shape `@jxsuite/schema/locale` derives; re-exported so the
   names every consumer of `@jxsuite/site/context` imports keep resolving. */
export type { TranslationMember } from "@jxsuite/schema/locale";

/** The route a page is being injected for. */
export interface SiteRoute {
  urlPattern: string;
  sourcePath?: string;
  _pathParams?: Record<string, string>;
  /** Set on a page of a paged list (§4.3); becomes `$page.pagination`. */
  pagination?: PagePagination;
}

/**
 * Rewrite one project-level relative `imports` entry so it resolves from the PAGE's directory.
 *
 * Only a host with real directories can answer this — and only one needs to. A live renderer serves
 * the project at a root where the authored path already means what it says, so it passes nothing
 * and the entry is used as written.
 */
export type ImportRebaser = (src: string, route: SiteRoute) => string;

/**
 * The names `$site` defines itself (site-architecture.md §5.5). A project `state` entry with one of
 * these names reaches the page as bare state only (§10.4).
 */
export const SITE_CONTEXT_KEYS: ReadonlySet<string> = new Set([
  "defaultLocale",
  "locales",
  "name",
  "url",
]);

/**
 * The `content` of the last `<meta name="description">` in a page's head: the entry `mergeHead`
 * keeps when a head states the description twice.
 *
 * @param {readonly JxHeadEntry[]} head - The page's own head
 * @returns {string | undefined} The description, or undefined when the head states none
 */
export function pageDescription(head: readonly JxHeadEntry[]): string | undefined {
  let description: string | undefined;
  for (const entry of head) {
    if (
      isNonNullObject(entry) &&
      entry.tagName === "meta" &&
      entry.attributes?.name === "description" &&
      isString(entry.attributes.content)
    ) {
      description = entry.attributes.content;
    }
  }
  return description;
}

/**
 * Inject the site context a document gets when it is not a page: `$site`, the project's `state`,
 * and the project's `$media`, `imports` and `$elements` (site-architecture.md §10). This is the
 * page-less variant of {@link injectContext}: it writes no `$page`, because a layout, a component
 * definition or an unplaced entry has no page to describe (§3.6).
 *
 * @param {JxDocument} doc - The document (mutated)
 * @param {ProjectConfig} projectConfig - Loaded project configuration
 * @param {ResolvedI18n | null} [i18n] - Validated locale config, when the project declares one
 * @param {((src: string) => string) | null} [rebaseImport] - Rebases relative `imports` entries; a
 *   host with no directories passes none and the entries are used as written
 * @returns {JxDocument} The mutated document
 */
export function injectSiteContext(
  doc: JxDocument,
  projectConfig: ProjectConfig,
  i18n: ResolvedI18n | null = null,
  rebaseImport: ((src: string) => string) | null = null,
): JxDocument {
  if (!doc.state) {
    doc.state = {};
  }

  // $site context — read-only project-level data
  const localeFields: JxStateObject = {};
  if (i18n !== null) {
    localeFields.defaultLocale = i18n.defaultLocale;
    localeFields.locales = i18n.locales;
  }
  /* Project state goes first and the context's own names last, so a state entry called `name` can
     never stand in for the project's name; it is left out altogether so that a project without
     `i18n` does not grow a `$site.locales` from its state. `Object.fromEntries` and a spread, not
     `Object.assign`: an authored `__proto__` key stays an own data property. */
  doc.state.$site = {
    ...Object.fromEntries(
      Object.entries(projectConfig.state ?? {}).filter(([key]) => !SITE_CONTEXT_KEYS.has(key)),
    ),
    name: projectConfig.name ?? "Jx Site",
    /* A template appends a root-relative path to it (site-architecture.md §3.1). The live preview
       and Studio pass a parsed project file nobody validated, so a `url` that is not a string
       reads as none. */
    url: isString(projectConfig.url) ? projectConfig.url.replace(/\/+$/u, "") : "",
    ...localeFields,
  };

  // Merge project-level state into the document's state: the document, then its layout, wins
  // (site-architecture.md §10.4)
  if (projectConfig.state) {
    for (const [key, value] of Object.entries(projectConfig.state)) {
      if (key !== "$site" && key !== "$page" && !(key in doc.state)) {
        doc.state[key] = value;
      }
    }
  }

  // Merge project-level $media into the document's $media
  if (projectConfig.$media) {
    doc.$media = { ...projectConfig.$media, ...doc.$media };
  }

  // Merge project-level imports into the document's imports (the document wins on collision)
  if (projectConfig.imports && Object.keys(projectConfig.imports).length > 0) {
    if (!doc.imports) {
      doc.imports = {};
    }
    for (const [name, srcPath] of Object.entries(projectConfig.imports)) {
      if (!(name in doc.imports)) {
        // Only rebase relative paths — bare/npm specifiers pass through unmodified
        doc.imports[name] =
          rebaseImport && (srcPath.startsWith("./") || srcPath.startsWith("../"))
            ? rebaseImport(srcPath)
            : srcPath;
      }
    }
  }

  // Merge project-level $elements into the document's $elements (union, dedup)
  if (projectConfig.$elements?.length) {
    if (!doc.$elements?.length) {
      doc.$elements = [...projectConfig.$elements];
    } else {
      const seen = new Set<string>();
      const merged: (string | JxElement)[] = [];
      for (const entry of [...projectConfig.$elements, ...doc.$elements]) {
        /* `$elements` is authored JSON, so an entry typed as an element can still be `null`; the
           object check keeps such an entry keyless (and dropped) instead of throwing. */
        const key = isString(entry) ? entry : isNonNullObject(entry) ? entry.$ref : undefined;
        if (key && !seen.has(key)) {
          seen.add(key);
          merged.push(entry);
        }
      }
      doc.$elements = merged;
    }
  }

  return doc;
}

/**
 * Inject $site and $page context into a page document's state.
 *
 * The site part is {@link injectSiteContext}; this adds the page part (`$page`) to it.
 *
 * @param {JxDocument} doc - The page document (mutated)
 * @param {ProjectConfig} projectConfig - Loaded project configuration
 * @param {SiteRoute} route - The resolved route for this page
 * @param {ImportRebaser | null} [rebaseImport] - Rebases relative `imports` onto the page directory
 * @param {ResolvedI18n | null} [i18n] - Validated locale config, when the project declares one
 * @param {readonly TranslationMember[]} [translations] - This route's translation set, itself
 *   included
 * @param {PageFacts} [page] - What the page says about itself; read from `doc` when absent
 * @returns {JxDocument} The mutated document
 */
export function injectContext(
  doc: JxDocument,
  projectConfig: ProjectConfig,
  route: SiteRoute,
  rebaseImport: ImportRebaser | null = null,
  i18n: ResolvedI18n | null = null,
  translations: readonly TranslationMember[] = [],
  page: PageFacts = readPageFacts(doc),
) {
  /*
   * Under `origin` routing the route table is prefixed and what ships is not (§13.8), so every URL
   * this state holds is the published one: `$site.url` is the origin this page is served from —
   * what a template building an absolute URL from it means — and the page's own URLs are paths on
   * it. Under every other mode `published` is null and everything below is the route as written.
   */
  const published = publishedRoute(route.urlPattern, i18n);
  injectSiteContext(
    doc,
    published === null ? projectConfig : { ...projectConfig, url: published.origin },
    i18n,
    rebaseImport === null ? null : (src) => rebaseImport(src, route),
  );

  /*
   * $page context — read-only page-level data.
   *
   * The locale lives here rather than as a top-level `$locale` because that is what it is: a
   * property of the route, not a third ambient namespace beside $site and $page. A document's own
   * `$lang` still wins over the route's locale, so this is the resolved answer, not the prefix.
   */
  const pageLang =
    page.lang ?? localeOfRoute(route.urlPattern, i18n) ?? projectConfig.defaults?.lang;
  /*
   * The same translation set `<head>` advertises, in the shape a template can render: a language
   * switcher is the one part of a multilingual site the framework cannot write for the author, and
   * without this it could only be hand-maintained — a hardcoded list of URLs that goes stale the
   * moment a page gains or loses a translation, silently, in the one place a reader would use it.
   *
   * Site-absolute URLs, not the absolute hrefs `<head>` needs: a switcher is an internal link, and
   * it has to work before `url` is configured. `current` marks the member this route *is*, taken
   * from the route rather than from `$page.locale`, because a document whose `$lang` disagrees with
   * its directory is still served from that directory.
   */
  /* Each other member is absolute on its own origin: a site-absolute link would resolve on the wrong
     host. */
  const routeLocale = published?.locale ?? null;
  const alternates = translations.map((member) => {
    const target = publishedRoute(member.urlPattern, i18n);
    return {
      code: member.locale,
      current: member.urlPattern === route.urlPattern,
      dir: localeDirection(member.locale),
      label: localeLabel(member.locale),
      url:
        target === null
          ? escapePathSyntax(member.urlPattern)
          : target.origin + escapePathSyntax(target.path),
    };
  });
  const pageState: JxStateObject = {
    params: route._pathParams ?? {},
    title: page.title ?? projectConfig.name ?? "Jx Site",
    url: published?.path ?? route.urlPattern,
  };
  const description = pageDescription(page.head ?? []);
  if (description !== undefined) {
    pageState.description = description;
  }
  if (alternates.length > 0) {
    pageState.alternates = alternates;
  }
  if (route.pagination) {
    const { first, itemCount, last, next, number, pageCount, pageSize, pages, prev } =
      route.pagination;
    /* Links, so a `#` or `?` from a file name is written as path text. */
    const publish = (url: string) => escapePathSyntax(publishedUrl(url, routeLocale, i18n));
    pageState.pagination = {
      first: publish(first),
      itemCount,
      last: publish(last),
      next: next === null ? null : publish(next),
      number,
      pageCount,
      pageSize,
      pages: pages.map(({ current, number: n, url }) => ({
        current,
        number: n,
        url: publish(url),
      })),
      prev: prev === null ? null : publish(prev),
    };
  }
  if (pageLang !== undefined) {
    pageState.dir = localeDirection(pageLang);
    pageState.locale = pageLang;
  }
  doc.state ??= {};
  doc.state.$page = pageState;

  return doc;
}
