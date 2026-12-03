/**
 * Locale routing: which language a route is in, and what that means for the page it produces.
 *
 * The `i18n` key has been in the project schema since the beginning and **nothing read it**. A site
 * with `pages/fr/about.json` got a French page only because `fr` happened to be an ordinary path
 * segment; the config beside it was decoration. This module is the reader.
 *
 * Deliberately not a translation system. Jx has no message catalogue, no `t()` and no fallback
 * chain — a locale here is a property of a _route_, and what the route serves is whatever the
 * author put in that directory. That is the whole model, and everything below follows from it.
 *
 * @docs framework/site/i18n
 */

import { siteAbsoluteUrl } from "@jxsuite/schema/asset-paths";
import { canonicalizeLocale, localeDirection, translationSets } from "@jxsuite/schema/locale";
import type { ResolvedI18n, TextDirection, TranslationRoute } from "@jxsuite/schema/locale";
import type { TranslationMember } from "@jxsuite/site/context";

import { servedRoute } from "./static-host.ts";

/*
 * `resolveI18n` and the two types beside it live in `@jxsuite/schema/locale` rather than here.
 * Studio needs the same answer and cannot import this package — there is no `./site/i18n` export,
 * the dependency graph carries a native addon and `esbuild`, and Studio bundles for a browser. One
 * resolution with two hosts is the only shape in which the tag Studio offers is certain to be the
 * tag the build accepts.
 *
 * Everything below is route-shaped and has no Studio consumer, so it stays.
 */
export { resolveI18n } from "@jxsuite/schema/locale";
export type { LocaleRouting, ResolvedI18n } from "@jxsuite/schema/locale";
/* `localeOfRoute` lives beside `resolveI18n` in `@jxsuite/schema/locale` for the reason that one
   does: the studio and the cloud preview both have to answer "what language is this URL" and
   neither can import this package. Re-exported so nothing in the build had to change its import. */
export { localeOfRoute } from "@jxsuite/schema/locale";
/* The translation sets live beside `resolveI18n` in `@jxsuite/schema/locale`: the studio's page index
   and the live preview derive them from the same routes the build does, and cannot import this package. */
export { translationKey, translationSets } from "@jxsuite/schema/locale";
export type {
  TranslationConflict,
  TranslationRoute,
  TranslationSets,
} from "@jxsuite/schema/locale";

/**
 * Routes sitting outside the locale tree under `prefix-always`.
 *
 * `prefix-always` is a promise that **every** URL names its language. A page at `/about/` under it
 * breaks that promise silently: it builds, it serves, and `localeOfRoute` calls it the default
 * locale — so a site that declared "no unprefixed URLs" ships them anyway, and the only reader who
 * finds out is a visitor who lands on one and sees the wrong language with no way to switch.
 *
 * Reported rather than rejected. The author may genuinely mean it — a `/robots-info/` page, a
 * landing page with no translations — and failing their build over a page that works would be the
 * compiler overruling a decision it cannot see the reason for. Naming it is enough.
 *
 * `/` is excluded: under `prefix-always` the site root is the one URL that exists precisely to send
 * a visitor somewhere else, and negotiation (`locale-negotiation.ts`) is what it is for.
 *
 * @param {readonly { urlPattern: string }[]} routes
 * @param {ResolvedI18n | null} i18n
 * @returns {string[]} Offending URL patterns, in route order
 */
export function unprefixedRoutes(
  routes: readonly { urlPattern: string }[],
  i18n: ResolvedI18n | null,
): string[] {
  if (i18n === null || i18n.routing !== "prefix-always") {
    return [];
  }
  const offenders: string[] = [];
  for (const route of routes) {
    if (route.urlPattern === "/") {
      continue;
    }
    const first = route.urlPattern.split("/").find(Boolean);
    const canonical = canonicalizeLocale(first);
    if (canonical === null || !i18n.locales.includes(canonical)) {
      offenders.push(route.urlPattern);
    }
  }
  return offenders;
}

/**
 * A route prefix that looks like one of the declared locales but is not one of them.
 *
 * The precise mistake this catches: `i18n.locales` says `fr-CA` and the pages live in `pages/fr/`.
 * The segment is a well-formed tag, the directory is obviously meant to be French, and nothing
 * matches — so every page under it silently becomes the default locale and claims the wrong
 * language in `<html lang>`. Left alone that is invisible; there is no error and the page looks
 * fine.
 *
 * Scoped to the **primary language** of a declared locale on purpose. Any 2-to-8-letter segment is
 * a well-formed language tag — `/docs/`, `/api/`, `/it/` — so warning on "looks like a tag" would
 * fire on ordinary paths. Warning on "looks like a locale you declared" fires only on the mistake.
 *
 * @param {string} urlPattern
 * @param {ResolvedI18n | null} i18n
 * @returns {{ segment: string; meant: string } | null}
 */
export function undeclaredLocalePrefix(
  urlPattern: string,
  i18n: ResolvedI18n | null,
): { segment: string; meant: string } | null {
  if (i18n === null) {
    return null;
  }
  const first = urlPattern.split("/").find(Boolean);
  const canonical = canonicalizeLocale(first);
  if (first === undefined || canonical === null || i18n.locales.includes(canonical)) {
    return null;
  }
  const meant = i18n.locales.find(
    (locale) => locale !== canonical && locale.split("-")[0] === canonical.split("-")[0],
  );
  return meant === undefined ? null : { meant, segment: first };
}

/** One `<link rel="alternate">` / sitemap `xhtml:link`. */
export interface LocaleAlternate {
  hreflang: string;
  href: string;
}

/** The `lang` a page ships with, and its `dir` when that is worth writing down. */
export interface PageLanguage {
  lang: string;
  dir?: string;
}

/** Everything a page needs to know about its own locale, gathered once per build. */
export interface PageLocaleContext {
  /** Absolute alternates for `<head>` and the sitemap; empty without a site `url`. */
  alternates: readonly LocaleAlternate[];
  i18n: ResolvedI18n | null;
  /** The page's translation set, site-absolute and including itself. */
  translations: readonly TranslationMember[];
}

/**
 * Group routes into translation sets and give each one its alternates.
 *
 * A page with no translations gets **none** — a lone `hreflang` pointing at itself is noise, and
 * the standards it would satisfy expect a set. `x-default` names the default locale's URL, which is
 * the convention search engines act on for "the page to send an unmatched visitor to"; it is
 * omitted when the set has no default-locale member, since inventing one would advertise a URL that
 * does not exist.
 *
 * Reciprocity is automatic: every member of a set lists every member **including itself**, which is
 * what the annotation is specified to do and what validators check for.
 *
 * @param {readonly TranslationRoute[]} routes - Concrete routes only
 * @param {ResolvedI18n | null} i18n
 * @param {string} siteUrl - Absolute site URL; alternates must be absolute
 * @param {string} [trailingSlash] - `build.trailingSlash`: the alternates name the URL the host
 *   serves, so they agree with the canonical link and the sitemap
 * @returns {Map<string, LocaleAlternate[]>} Keyed by `urlPattern`
 */
export function localeAlternates(
  routes: readonly TranslationRoute[],
  i18n: ResolvedI18n | null,
  siteUrl: string,
  trailingSlash?: string,
): Map<string, LocaleAlternate[]> {
  const out = new Map<string, LocaleAlternate[]>();
  if (i18n === null || siteUrl === "") {
    return out;
  }

  /* Built once per set rather than once per member: every member advertises the same list. */
  const built = new Map<readonly TranslationMember[], LocaleAlternate[]>();
  for (const [urlPattern, members] of translationSets(routes, i18n).sets) {
    if (members.length < 2) {
      continue;
    }
    let alternates = built.get(members);
    if (alternates === undefined) {
      alternates = members.map((m) => ({
        href: siteAbsoluteUrl(servedRoute(m.urlPattern, trailingSlash), siteUrl),
        hreflang: m.locale,
      }));
      const fallback = members.find((m) => m.locale === i18n.defaultLocale);
      if (fallback !== undefined) {
        alternates.push({
          href: siteAbsoluteUrl(servedRoute(fallback.urlPattern, trailingSlash), siteUrl),
          hreflang: "x-default",
        });
      }
      built.set(members, alternates);
    }
    out.set(urlPattern, alternates);
  }
  return out;
}

/**
 * The `lang` and `dir` a page ships with.
 *
 * An explicit `$lang` on the document wins over the locale its route implies: a page really can be
 * a French translation living at `/en/a-propos/`, and the author who wrote that down means it.
 *
 * `dir` is emitted only when it is `rtl` or when the author asked for something. `ltr` is the
 * default for every element in HTML, so writing it on every page of a left-to-right site is noise
 * that says nothing.
 *
 * @param {object} args
 * @returns {PageLanguage}
 */
export function pageLanguage({
  pageLang,
  pageDir,
  routeLocale,
  defaults,
}: {
  pageLang?: string | undefined;
  pageDir?: string | undefined;
  routeLocale?: string | null;
  defaults?: { lang?: string | undefined; dir?: string | undefined } | undefined;
}): PageLanguage {
  const lang = pageLang ?? routeLocale ?? defaults?.lang ?? "en";
  const explicit = pageDir ?? defaults?.dir;
  if (explicit !== undefined) {
    return { dir: explicit, lang };
  }
  const derived: TextDirection = localeDirection(lang);
  return derived === "rtl" ? { dir: "rtl", lang } : { lang };
}
