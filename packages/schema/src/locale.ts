/**
 * BCP 47 language tags: well-formedness, canonical case, and writing direction.
 *
 * One implementation for the repo — `i18n.locales`, a document's `$lang`, and anything else that
 * accepts a language tag all come through here, so a tag that builds in one place cannot fail in
 * another.
 *
 * The grammar and the case conventions come from `Intl.Locale`, which is ECMA-402's parser for
 * exactly this and is already in every runtime Jx targets. Note what that does and does not buy:
 * `Intl.Locale` enforces the RFC 5646 **grammar**, so `en_US` and `en--US` are rejected, but it
 * does not consult the IANA registry, so `zz` and `xx-YY` are well-formed tags for languages that
 * do not exist. Registry membership is not checked here either; a typo'd region is the author's to
 * catch.
 *
 * Pure string math and `Intl` — no node imports — so browser hosts can import this module.
 *
 * @docs framework/site/i18n
 */

/* The guards module is pure predicates with no node imports, so a browser host can still load this. */
import type { JsonValue, ProjectConfig } from "../types.ts";
import { isNonNullObject, isString } from "./guards";

/**
 * Scripts written right to left (ISO 15924, per UAX #9).
 *
 * Direction is decided by **script**, not by language, and not by `Intl.Locale`'s own
 * `getTextInfo()`. That method answers from the language's CLDR entry, which gets two ordinary
 * cases wrong: `dv` (Dhivehi, written in Thaana) reports `ltr` where an ICU build lacks its data,
 * and `az-Arab` — Azerbaijani deliberately written in the Arabic script — reports `ltr` because the
 * language's default script is Latin. Maximizing the tag and reading the script is right in both.
 */
const RTL_SCRIPTS = new Set([
  "Adlm",
  "Arab",
  "Aran",
  "Armi",
  "Avst",
  "Cprt",
  "Egyd",
  "Egyh",
  "Elym",
  "Gara",
  "Hatr",
  "Hebr",
  "Hluw",
  "Hung",
  "Khar",
  "Lydi",
  "Mand",
  "Mani",
  "Mend",
  "Merc",
  "Mero",
  "Narb",
  "Nbat",
  "Nkoo",
  "Orkh",
  "Palm",
  "Phli",
  "Phlp",
  "Phnx",
  "Prti",
  "Rohg",
  "Samr",
  "Sarb",
  "Sogd",
  "Sogo",
  "Syrc",
  "Thaa",
  "Todr",
  "Yezi",
]);

/** Writing direction of a language tag's text. */
export type TextDirection = "ltr" | "rtl";

/**
 * The shape of a language tag, as a regular expression a JSON Schema `pattern` can hold.
 *
 * Deliberately **looser** than {@link canonicalizeLocale}, and deliberately not RFC 5646's grammar.
 * That grammar distinguishes subtags by length _and_ position, and admits grandfathered and
 * private-use forms (`i-klingon`, `x-whatever`); a regex encoding all of it would be unreadable and
 * still wrong at the edges. What this catches is the class of mistake an author actually makes — an
 * underscore where a hyphen belongs (`en_US`), an empty subtag (`en--US`, `en-US-`), a one-letter
 * primary language, a subtag past eight characters.
 *
 * The direction of the inequality is the contract: this accepts **every** tag `Intl.Locale`
 * accepts, so a value the build canonicalizes can never fail `jx validate`. The reverse is allowed
 * and expected — `zh-min-nan` matches here and throws there — because the build stays the authority
 * on well-formedness. This only closes the case where author-time accepted a value build-time was
 * certain to reject.
 */
export const LANGUAGE_TAG_PATTERN = "^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$";

/**
 * The canonical spelling of a well-formed language tag, or null when the tag is malformed.
 *
 * Canonical case is BCP 47's: language lowercase, script titlecase, region uppercase. `EN-us`
 * becomes `en-US`, which matters because a tag is compared as a string in a route table and in a
 * `hreflang` attribute.
 *
 * No trimming: whitespace is outside the RFC 5646 grammar and `LANGUAGE_TAG_PATTERN`, and a tag
 * trimmed here would build and then fail `jx validate` (schema.md §3.2). An input that takes typed
 * text trims before calling.
 *
 * @param {JsonValue | undefined} tag - Any configured value; non-strings are not tags
 * @returns {string | null}
 */
export function canonicalizeLocale(tag: JsonValue | undefined): string | null {
  if (!isString(tag)) {
    return null;
  }
  try {
    return new Intl.Locale(tag).toString();
  } catch {
    return null;
  }
}

/**
 * The build error for a tag {@link canonicalizeLocale} refused, naming the config key.
 *
 * A tag whose only defect is surrounding whitespace gets its own sentence, because the defect is
 * invisible in a quoted value and "is not a well-formed BCP 47 language tag" reads as wrong about
 * `"en "`.
 *
 * @param {string} key - The config key the tag came from
 * @param {JsonValue | undefined} tag - The refused value
 * @returns {string}
 */
export function malformedLocaleError(key: string, tag: JsonValue | undefined): string {
  if (isString(tag) && tag.trim() !== tag && canonicalizeLocale(tag.trim()) !== null) {
    return `${key}: ${JSON.stringify(tag)} has whitespace around it, which is not part of a language tag. Write ${JSON.stringify(tag.trim())}.`;
  }
  return `${key}: "${String(tag)}" is not a well-formed BCP 47 language tag.`;
}

/** True when the tag is a well-formed BCP 47 language tag. */
export function isWellFormedLocale(tag: JsonValue | undefined): boolean {
  return canonicalizeLocale(tag) !== null;
}

/**
 * The writing direction a tag's text is set in.
 *
 * A malformed tag is `"ltr"` rather than an error: this is called while rendering, where the
 * validation has already happened at config load, and guessing left-to-right is what every browser
 * does with an unusable `lang`.
 *
 * @param {JsonValue | undefined} tag - Any configured value; non-strings are not tags
 * @returns {TextDirection}
 */
export function localeDirection(tag: JsonValue | undefined): TextDirection {
  const canonical = canonicalizeLocale(tag);
  if (canonical === null) {
    return "ltr";
  }
  // No try/catch: `canonicalizeLocale` already constructed this exact tag, so the constructor
  // Cannot throw here and a guard would be an untestable branch pretending otherwise.
  const locale = new Intl.Locale(canonical);
  // An explicit script wins; otherwise CLDR's likely-subtags (UTS #35) supplies one.
  const script = locale.script ?? locale.maximize().script;
  return script !== undefined && RTL_SCRIPTS.has(script) ? "rtl" : "ltr";
}

/**
 * A locale's name **in its own language**: `français` for `fr`, `العربية` for `ar`.
 *
 * The autonym, not the name in the site's language, because that is what a reader looking for their
 * own language scans a switcher for — a menu that says "French" is unreadable to precisely the
 * person it exists for.
 *
 * Resolved here rather than left to `Intl/displayName` in the document, because a switcher is a
 * mapped array and a map template interpolates scope values rather than evaluating expressions:
 * without this the only label available to an author is one they typed themselves, which is the
 * hand-kept table CLDR exists to replace.
 *
 * Falls back to the tag. `Intl.DisplayNames` answers with the code itself for a language it has no
 * name for, which is the same answer and a better one than an empty menu entry.
 *
 * No try/catch, for the reason {@link localeDirection} gives: the tag has already been through
 * `Intl.Locale` here, so neither the constructor nor `of` can reject it, and a guard would be an
 * untestable branch pretending otherwise.
 *
 * @param {JsonValue | undefined} tag - Any configured value; non-strings are not tags
 * @returns {string}
 */
export function localeLabel(tag: JsonValue | undefined): string {
  const canonical = canonicalizeLocale(tag);
  if (canonical === null) {
    return isString(tag) ? tag : "";
  }
  return new Intl.DisplayNames([canonical], { type: "language" }).of(canonical) ?? canonical;
}

/**
 * How locales appear in URLs.
 *
 * `origin` is the one mode that is not a prefix: each locale is published on an origin of its own
 * (site-architecture.md §13.8). Its route table is `prefix-always`'s, so every reader that asks "is
 * the default locale prefixed" answers it the way `prefix-always` does; only what ships differs.
 */
export type LocaleRouting = "prefix-except-default" | "prefix-always" | "origin";

/** A project's `i18n` block after validation, or null when the project declares none. */
export interface ResolvedI18n {
  defaultLocale: string;
  /** Canonical tags: the default first, then the rest in declaration order. */
  locales: string[];
  routing: LocaleRouting;
  /**
   * Under `origin` routing, each declared locale's origin keyed by its canonical tag, serialized as
   * the WHATWG URL Standard serializes an origin (`https://es.example.org`, no trailing slash).
   * Absent under every other mode, and absent from a block that failed validation.
   */
  origins?: Readonly<Record<string, string>>;
}

/** What {@link resolveI18n} answers: the resolved block, and every problem found on the way. */
export interface I18nResolution {
  i18n: ResolvedI18n | null;
  errors: string[];
}

const DEFAULT_ROUTING: LocaleRouting = "prefix-except-default";

/**
 * Validate and canonicalize a project's `i18n` block.
 *
 * A malformed tag is a **build error**, not a warning. A locale is a URL prefix, an `hreflang`
 * value and an `<html lang>` all at once, so a typo does not degrade — it produces a site whose
 * every page claims a language that does not exist, and nothing downstream can tell.
 *
 * @param {ProjectConfig} projectConfig
 * @returns {I18nResolution}
 */
export function resolveI18n(projectConfig: ProjectConfig): I18nResolution {
  const raw = projectConfig.i18n;
  const errors: string[] = [];
  // Checked rather than trusted: the block comes straight from project.json.
  if (!isNonNullObject(raw)) {
    return { errors, i18n: null };
  }

  const declared = Array.isArray(raw.locales) ? raw.locales : [];
  const locales: string[] = [];
  for (const tag of declared) {
    const canonical = canonicalizeLocale(tag);
    if (canonical === null) {
      errors.push(malformedLocaleError("i18n.locales", tag));
      continue;
    }
    if (!locales.includes(canonical)) {
      locales.push(canonical);
    }
  }

  const defaultLocale = canonicalizeLocale(raw.defaultLocale) ?? locales[0] ?? null;
  if (raw.defaultLocale !== undefined && canonicalizeLocale(raw.defaultLocale) === null) {
    errors.push(malformedLocaleError("i18n.defaultLocale", raw.defaultLocale));
  }
  if (defaultLocale === null) {
    errors.push("i18n is declared with no usable locale — set `defaultLocale` or `locales`.");
    return { errors, i18n: null };
  }
  /*
   * A default outside the list is a config the author cannot have meant either way round, so it
   * joins the list rather than being rejected: the pages under it exist regardless. The default
   * leads whether it was declared first, later or not at all, because `*` negotiation, `$site.locales`
   * (site-architecture.md §5.5) and every locale menu read `locales[0]` as the default.
   */
  const ordered = [defaultLocale, ...locales.filter((tag) => tag !== defaultLocale)];

  const routing: LocaleRouting =
    raw.routing === "prefix-always" ||
    raw.routing === "prefix-except-default" ||
    raw.routing === "origin"
      ? raw.routing
      : DEFAULT_ROUTING;

  const resolved: ResolvedI18n = { defaultLocale, locales: ordered, routing };
  const origins = resolveOrigins(raw.origins, resolved, projectConfig.url, errors);
  if (origins !== null) {
    resolved.origins = origins;
  }
  return { errors, i18n: resolved };
}

/**
 * The value `origin` names when it is an origin and nothing else, or null.
 *
 * Parsed with the WHATWG URL parser and compared with the origin it serializes to, after one
 * trailing `/` is removed from the value: `https://example.com/` is an origin written as a URL,
 * which is how an author copies one out of an address bar. Everything else that makes the two
 * differ — a path, a query, a fragment, credentials, a default port written out, a scheme whose
 * origin is opaque and serializes as `"null"` — is a value that is not an origin, and refusing it
 * here is cheaper than shipping a sitemap whose every `<loc>` is on a URL nobody serves.
 *
 * @param {JsonValue | undefined} value
 * @returns {string | null} The serialized origin
 */
export function serializedOrigin(value: JsonValue | undefined): string | null {
  if (!isString(value) || !URL.canParse(value)) {
    return null;
  }
  const { origin } = new URL(value);
  const written = value.endsWith("/") ? value.slice(0, -1) : value;
  return origin !== "null" && origin === written ? origin : null;
}

/**
 * Validate `i18n.origins` against the rest of the block, pushing one sentence per problem.
 *
 * Every rule here exists because its violation builds something that looks right and is not: a
 * locale with no origin has pages with nowhere to be published, two locales on one origin both
 * claim its `/`, and an `origins` map under a prefix mode is a key nothing reads — the defect
 * site-architecture.md §13.2 records the whole `i18n` block having had.
 *
 * `url` is checked here too, because it is the same fact: the base every reference resolves against
 * (§14.7). Under `origin` routing it is the default locale's origin, and a `url` naming anything
 * else is a second writer on that fact that one of the two readers would silently lose.
 *
 * @param {JsonValue | undefined} raw - `i18n.origins` as written
 * @param {ResolvedI18n} i18n - The block resolved so far
 * @param {string | undefined} url - The project's `url`
 * @param {string[]} errors - Appended to
 * @returns {Record<string, string> | null} The origins, keyed by canonical tag, when valid
 */
function resolveOrigins(
  raw: JsonValue | undefined,
  i18n: ResolvedI18n,
  url: string | undefined,
  errors: string[],
): Record<string, string> | null {
  if (i18n.routing !== "origin") {
    if (raw !== undefined) {
      errors.push(
        `i18n.origins is read only when i18n.routing is "origin", and routing is ` +
          `"${i18n.routing}". Set routing to "origin" or remove origins.`,
      );
    }
    return null;
  }
  if (!isNonNullObject(raw) || Array.isArray(raw)) {
    errors.push(
      'i18n.routing is "origin", but i18n.origins is missing. Give every locale an origin, ' +
        'such as { "en": "https://example.com" }.',
    );
    return null;
  }

  const before = errors.length;
  const origins: Record<string, string> = {};
  const owners = new Map<string, string>();
  /* The key each locale was first written under. `"en"` and `"EN"` are one locale, so a second key
     for it is refused rather than left to overwrite the first: which of two writers wins would be
     decided by key order, and Studio's field shows the first while the build published the last. */
  const keys = new Map<string, string>();
  for (const [key, value] of Object.entries(raw)) {
    const tag = canonicalizeLocale(key);
    if (tag === null || !i18n.locales.includes(tag)) {
      errors.push(`i18n.origins.${key}: "${key}" is not one of i18n.locales.`);
      continue;
    }
    const first = keys.get(tag);
    if (first !== undefined) {
      errors.push(`i18n.origins.${key}: "${key}" names the same locale as "${first}".`);
      continue;
    }
    keys.set(tag, key);
    const origin = serializedOrigin(value);
    if (origin === null) {
      errors.push(
        `i18n.origins.${key}: ${JSON.stringify(value)} is not an origin. Write a scheme and ` +
          "host, with a port if it needs one, and no path, query or fragment: " +
          '"https://example.com".',
      );
      continue;
    }
    const owner = owners.get(origin);
    if (owner !== undefined) {
      errors.push(
        `i18n.origins.${key}: ${origin} is already the origin of "${owner}". Two locales on one ` +
          "origin would both claim its /.",
      );
      continue;
    }
    owners.set(origin, tag);
    origins[tag] = origin;
  }
  for (const tag of i18n.locales) {
    if (!keys.has(tag)) {
      errors.push(`i18n.origins.${tag}: the locale "${tag}" has no origin to be published on.`);
    }
  }

  const home = origins[i18n.defaultLocale];
  /* An empty `url` is the build's spelling of "none" (`loadProjectConfig` defaults it to `""`). */
  if (url !== undefined && url !== "" && home !== undefined && !isOriginRoot(url, home)) {
    errors.push(
      `url: ${JSON.stringify(url)} must be the default locale's origin, ${home}, when i18n.routing ` +
        'is "origin". Remove url, or set it to that origin.',
    );
  }
  return errors.length === before ? origins : null;
}

/** Whether `url` names `origin` itself: that origin, with no path past `/`. */
function isOriginRoot(url: string, origin: string): boolean {
  return serializedOrigin(url) === origin;
}

/** Where a route is published under `origin` routing: its locale, that locale's origin, the path. */
export interface PublishedRoute {
  locale: string;
  origin: string;
  /** The route with its locale prefix removed: `/es/about/` is `/about/`, `/es/` is `/`. */
  path: string;
}

/**
 * Where a route-table URL is published, under `origin` routing; null under every other mode, and
 * for a URL whose first segment names no declared locale.
 *
 * The route table keeps `prefix-always`'s form under this mode (site-architecture.md §13.8), so
 * this is the one function that turns `/es/about/` into `https://es.example.org` + `/about/`. A
 * query or fragment stays with the path.
 *
 * @param {string} url - Site-absolute, e.g. `/es/about/`
 * @param {ResolvedI18n | null} i18n
 * @returns {PublishedRoute | null}
 */
export function publishedRoute(url: string, i18n: ResolvedI18n | null): PublishedRoute | null {
  if (i18n?.origins === undefined || !url.startsWith("/") || url.startsWith("//")) {
    return null;
  }
  const end = url.slice(1).search(/[/?#]/);
  const segment = end === -1 ? url.slice(1) : url.slice(1, end + 1);
  const locale = canonicalizeLocale(segment);
  const origin = locale === null ? undefined : i18n.origins[locale];
  if (locale === null || origin === undefined) {
    return null;
  }
  const rest = url.slice(segment.length + 1);
  return { locale, origin, path: rest.startsWith("/") ? rest : `/${rest}` };
}

/**
 * A route-table URL as a page in `pageLocale` links to it, under `origin` routing.
 *
 * Its own locale's URL is the path on the page's own origin; another locale's is absolute on that
 * locale's origin, since no path on this one reaches it. Anything else — an unprefixed path, an
 * asset, an absolute URL — is returned as written, and so is everything under the other modes.
 *
 * @param {string} url
 * @param {string | null} pageLocale - The locale of the page the link is on
 * @param {ResolvedI18n | null} i18n
 * @returns {string}
 */
export function publishedUrl(url: string, pageLocale: string | null, i18n: ResolvedI18n | null) {
  const published = publishedRoute(url, i18n);
  if (published === null) {
    return url;
  }
  return published.locale === pageLocale ? published.path : published.origin + published.path;
}

/**
 * The same block as one origin serves it: `origin` routing read as `prefix-always`.
 *
 * Origins are a build and deploy concern (site-architecture.md §13.8). `jx dev`, the live preview
 * and Studio's canvas show every locale from one origin, and they do it by reading the route table
 * the mode already has — which is `prefix-always`'s — without the map that would publish it
 * elsewhere. Every other block is returned as it is.
 *
 * @param {ResolvedI18n | null} i18n
 * @returns {ResolvedI18n | null}
 */
export function singleOriginI18n(i18n: ResolvedI18n | null): ResolvedI18n | null {
  if (i18n === null || i18n.routing !== "origin") {
    return i18n;
  }
  return { defaultLocale: i18n.defaultLocale, locales: i18n.locales, routing: "prefix-always" };
}

/**
 * The URL prefix a locale's pages carry: `/fr-ca`, or `""` for a locale that is not prefixed.
 *
 * The one rule `routing` expresses, in the one form every URL-shaped consumer needs. Under
 * `prefix-except-default` the default locale owns the unprefixed URL space; under `prefix-always`
 * every locale is named, including the default. An extension that spells this itself is how a
 * search result or a feed entry comes to link at the default locale's URL for a French post.
 *
 * Under `origin` routing this is the **route table's** prefix, as under `prefix-always`: the build
 * removes it from what ships ({@link publishedUrl}), so a URL built with it is right in `jx dev`
 * and is published onto the locale's origin from a page's HTML.
 *
 * Lowercase, matching the directory the build reads (see {@link translationPathFor}).
 *
 * @param {string | null | undefined} locale
 * @param {ResolvedI18n | null} i18n
 * @returns {string} `""` or `/<tag>`
 */
export function localeUrlPrefix(
  locale: string | null | undefined,
  i18n: ResolvedI18n | null,
): string {
  if (i18n === null) {
    return "";
  }
  const canonical = canonicalizeLocale(locale);
  if (canonical === null || !i18n.locales.includes(canonical)) {
    return "";
  }
  if (canonical === i18n.defaultLocale && i18n.routing === "prefix-except-default") {
    return "";
  }
  return `/${canonical.toLowerCase()}`;
}

/**
 * The locale a project **file** belongs to: the first path segment that canonicalizes to a declared
 * locale, or null when no segment does.
 *
 * One rule for both layouts §13 defines — `pages/fr/about.json` and `content/blog/fr/hello.md` —
 * because the locale is a directory in both and its position is not the same in the two.
 *
 * `null` for `pages/about.json` is the honest answer rather than the default locale: under
 * `prefix-except-default` that file is the default locale's copy, and under `prefix-always` it is a
 * page outside the locale tree. Which of those it is depends on `routing`, which is the caller's
 * question, not this function's.
 *
 * @param {string} path - Project-relative, `/`-separated
 * @param {ResolvedI18n | null} i18n
 * @returns {string | null}
 */
export function localeOfPath(path: string, i18n: ResolvedI18n | null): string | null {
  const index = localeSegment(pathSegments(path), i18n);
  if (index === -1 || i18n === null) {
    return null;
  }
  return canonicalizeLocale(pathSegments(path)[index]);
}

/**
 * The locale a **page** is served as, which is {@link localeOfPath} plus the one thing routing
 * says.
 *
 * `localeOfPath` answers null for `pages/about.json` because the path alone cannot tell you whether
 * that file is the default locale's copy or a page outside the locale tree — `routing` decides, and
 * that is the caller's question. This is the caller that has it: under `prefix-except-default` the
 * unprefixed page **is** the default locale's, and a surface that could filter to French and Arabic
 * but never to English is a language filter that cannot answer the question it is most often
 * asked.
 *
 * Scoped to `pages/` deliberately. An unlocalized **collection** expands under every locale's route
 * (§13.3), so calling its entries the default language would be a claim about content that is in
 * none — and a layout is shared by every locale rather than belonging to one.
 *
 * @param {string} path - Project-relative
 * @param {ResolvedI18n | null} i18n
 * @returns {string | null}
 */
export function servedLocaleOfPath(path: string, i18n: ResolvedI18n | null): string | null {
  const own = localeOfPath(path, i18n);
  if (own !== null || i18n === null || i18n.routing !== "prefix-except-default") {
    return own;
  }
  return pathSegments(path)[0] === "pages" ? i18n.defaultLocale : null;
}

/**
 * A file's identity across languages: its path with the locale segment removed.
 *
 * `pages/fr/about.json` and `pages/about.json` share the key `pages/about.json`. The file-shaped
 * sibling of the compiler's route-shaped `translationKey`, and the same idea: what makes two
 * documents the same page is that they agree once the language is taken out.
 *
 * @param {string} path
 * @param {ResolvedI18n | null} i18n
 * @returns {string}
 */
export function translationKeyOfPath(path: string, i18n: ResolvedI18n | null): string {
  const segments = pathSegments(path);
  const index = localeSegment(segments, i18n);
  return index === -1 ? segments.join("/") : segments.filter((_, i) => i !== index).join("/");
}

/**
 * Where this file's copy in `locale` lives — the inverse of {@link translationKeyOfPath}.
 *
 * **`routing` decides whether the default locale is prefixed**, and that asymmetry is its whole
 * meaning: under `prefix-except-default` the default locale's copy is the unprefixed path, under
 * `prefix-always` it is prefixed like every other. A caller that ignores it creates the file in a
 * place nothing serves.
 *
 * Null when the project declares no locales, when the tag is not one of them, or when the path
 * cannot carry a locale at all — a layout, a component, a bare file at the project root. Inventing
 * a location for those would put a translation somewhere no router looks.
 *
 * @param {string} path
 * @param {string} locale
 * @param {ResolvedI18n | null} i18n
 * @returns {string | null}
 */
export function translationPathFor(
  path: string,
  locale: string,
  i18n: ResolvedI18n | null,
): string | null {
  if (i18n === null) {
    return null;
  }
  const canonical = canonicalizeLocale(locale);
  if (canonical === null || !i18n.locales.includes(canonical)) {
    return null;
  }
  const segments = pathSegments(path);
  const existing = localeSegment(segments, i18n);
  const slot = existing === -1 ? localeSlot(segments) : existing;
  if (slot === -1) {
    return null;
  }
  const bare = existing === -1 ? segments : segments.filter((_, i) => i !== existing);
  if (canonical === i18n.defaultLocale && i18n.routing === "prefix-except-default") {
    return bare.join("/");
  }
  /*
   * Lowercase on disk. The build matches a directory to a locale case-insensitively, so `fr-CA/`
   * would work — but the URL it produces would carry the capitals, and the warning the build
   * already gives an author with a mismatched directory tells them to write the lowercase form.
   * One spelling, and it is the one the site's own URLs use.
   */
  return bare.toSpliced(slot, 0, canonical.toLowerCase()).join("/");
}

/** Project-relative segments, tolerating a leading `./`. */
function pathSegments(path: string): string[] {
  return path.replace(/^\.\//, "").split("/").filter(Boolean);
}

/** The index of the segment naming a declared locale, or -1. */
function localeSegment(segments: readonly string[], i18n: ResolvedI18n | null): number {
  if (i18n === null) {
    return -1;
  }
  return segments.findIndex((segment) => {
    const canonical = canonicalizeLocale(segment);
    return canonical !== null && i18n.locales.includes(canonical);
  });
}

/**
 * Where a locale segment would go in a path that has none, or -1 when it could not have one.
 *
 * Immediately below the routing root: `pages/<locale>/…` and `content/<type>/<locale>/…`, which is
 * where §13.1 puts a locale directory and where §13.3's `source: "./blog/{locale}/"` expands to. A
 * file that is neither is not addressable per language — a layout is shared by every locale, and a
 * component has no URL to be a translation of.
 */
function localeSlot(segments: readonly string[]): number {
  if (segments[0] === "pages" && segments.length > 1) {
    return 1;
  }
  if (segments[0] === "content" && segments.length > 2) {
    return 2;
  }
  return -1;
}

/** The primary language subtag of a tag: `en` for `en-GB`, `zh` for `zh-Hant-TW`. */
export function primaryLanguage(tag: JsonValue | undefined): string | null {
  const canonical = canonicalizeLocale(tag);
  return canonical === null ? null : (canonical.split("-")[0] ?? null);
}

/**
 * The locale a URL belongs to.
 *
 * Matching is on the **first path segment**, compared canonically, so `/fr-CA/about/` resolves for
 * a project that declared `fr-ca`. A path under no declared locale is the default locale — under
 * `prefix-except-default` that is the point, and under `prefix-always` it is a page the author put
 * outside the locale tree, which is theirs to place.
 *
 * @param {string} urlPattern - Site-absolute route pattern, e.g. `/fr/about/`
 * @param {ResolvedI18n | null} i18n
 * @returns {string | null} A canonical tag, or null when the project has no i18n
 */
export function localeOfRoute(urlPattern: string, i18n: ResolvedI18n | null): string | null {
  if (i18n === null) {
    return null;
  }
  const first = urlPattern.split("/").find(Boolean);
  if (first === undefined) {
    return i18n.defaultLocale;
  }
  const canonical = canonicalizeLocale(first);
  return canonical !== null && i18n.locales.includes(canonical) ? canonical : i18n.defaultLocale;
}

/**
 * One route in a translation set: the locale it serves, and where it lives. The shape `<head>` and
 * `$page.alternates` share.
 */
export interface TranslationMember {
  /** Canonical BCP 47 tag. */
  locale: string;
  /** Site-absolute route pattern, e.g. `/fr-ca/about/`. */
  urlPattern: string;
}

/**
 * A route's identity across locales: its path with the locale prefix removed.
 *
 * `/fr-ca/about/` and `/about/` share the key `about/`, which is what makes them translations of
 * one another. The directory layout is the default mapping, and it is enough whenever the paths are
 * parallel.
 *
 * A **localized slug** is not parallel, and that is the case this cannot derive: `/fr-ca/a-propos/`
 * shares nothing with `/about/`. A document says so itself with `$translationKey`, which overrides
 * this exactly as `$lang` overrides the locale its route implies (§13.4) — one key, and the whole
 * annotation follows.
 *
 * @param {string} urlPattern
 * @param {ResolvedI18n | null} i18n
 * @returns {string}
 */
export function translationKey(urlPattern: string, i18n: ResolvedI18n | null): string {
  const segments = urlPattern.split("/").filter(Boolean);
  const canonical = canonicalizeLocale(segments[0]);
  if (i18n !== null && canonical !== null && i18n.locales.includes(canonical)) {
    return segments.slice(1).join("/");
  }
  return segments.join("/");
}

/** A route as translation grouping sees it: its URL, and the key its document declared. */
export interface TranslationRoute {
  /** From the document's `$translationKey`; absent when the key is derived from the path. */
  translationKey?: string | undefined;
  urlPattern: string;
}

/** Two routes claiming to be the same page in the same language. */
export interface TranslationConflict {
  /** True when at least one of them said so with `$translationKey`. */
  declared: boolean;
  key: string;
  locale: string;
  /** In route order; the first is the one that keeps the set. */
  urlPatterns: string[];
}

/** Routes grouped into translation sets, and the collisions found while grouping them. */
export interface TranslationSets {
  conflicts: TranslationConflict[];
  /** Keyed by `urlPattern`; members of one set share one array. */
  sets: Map<string, TranslationMember[]>;
}

/**
 * Group routes into translation sets: for each route, every route that is the same page in another
 * language, itself included, ordered by tag.
 *
 * One derivation, two readers. {@link localeAlternates} turns a set into absolute `<link
 * rel="alternate">` hrefs for crawlers; `injectContext` turns it into `$page.alternates` for a
 * language switcher a reader can click. Deriving it twice is how the two would come to disagree
 * about which pages are translations of one another — and the disagreement would be invisible,
 * because one of them is only ever read by a machine.
 *
 * **A set of one is kept here and dropped there.** A lone `hreflang` pointing at itself is noise in
 * `<head>` (§13.5), but a template asking "which languages is this page in" wants the honest
 * answer, and dropping the page itself would leave a switcher unable to mark where the reader is.
 *
 * URLs stay **site-absolute** rather than becoming absolute hrefs, because a switcher is a link
 * within the site and works before `url` is configured — which is every project during
 * development.
 *
 * @param {readonly TranslationRoute[]} routes - Concrete routes only
 * @param {ResolvedI18n | null} i18n
 * @returns {TranslationSets} Sets are keyed by `urlPattern`; members of one set share one array
 */
export function translationSets(
  routes: readonly TranslationRoute[],
  i18n: ResolvedI18n | null,
): TranslationSets {
  const out = new Map<string, TranslationMember[]>();
  const conflicts: TranslationConflict[] = [];
  if (i18n === null) {
    return { conflicts, sets: out };
  }

  const sets = new Map<string, TranslationMember[]>();
  const declared = new Set<string>();
  for (const route of routes) {
    /*
     * Slashes at the ends are trimmed so a declared key can be written the way the URL reads.
     * The derived form has none — `/about/` reduces to `about` — and a `"/about"` that silently
     * matched nothing would look exactly like a key that was ignored.
     */
    const key =
      route.translationKey === undefined
        ? translationKey(route.urlPattern, i18n)
        : route.translationKey.replaceAll(/^\/+|\/+$/g, "");
    if (route.translationKey !== undefined) {
      declared.add(route.urlPattern);
    }
    const locale = localeOfRoute(route.urlPattern, i18n);
    if (locale === null) {
      continue;
    }
    const members = sets.get(key) ?? [];
    /*
     * A duplicate locale in one set means two routes claim to be the same page in one language.
     * The first wins, which keeps the set single-valued rather than advertising a contradiction;
     * the loser is keyed nowhere, so it carries no alternates and no switcher.
     *
     * How loudly to say so is the caller's decision, and it turns on which kind of collision it
     * is: a declared one is a promise the author wrote down and broke, while a derived one may be
     * a deliberate alias the compiler cannot see the reason for.
     */
    const taken = members.find((m) => m.locale === locale);
    if (taken === undefined) {
      members.push({ locale, urlPattern: route.urlPattern });
    } else {
      conflicts.push({
        declared: declared.has(taken.urlPattern) || route.translationKey !== undefined,
        key,
        locale,
        urlPatterns: [taken.urlPattern, route.urlPattern],
      });
    }
    sets.set(key, members);
  }

  for (const members of sets.values()) {
    const ordered = members.toSorted((a, b) =>
      a.locale === b.locale ? 0 : a.locale < b.locale ? -1 : 1,
    );
    for (const member of members) {
      out.set(member.urlPattern, ordered);
    }
  }
  return { conflicts, sets: out };
}
