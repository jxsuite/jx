import { describe, expect, test } from "bun:test";
import {
  canonicalizeLocale,
  isWellFormedLocale,
  LANGUAGE_TAG_PATTERN,
  localeDirection,
  localeLabel,
  localeOfPath,
  localeOfRoute,
  localeUrlPrefix,
  malformedLocaleError,
  servedLocaleOfPath,
  primaryLanguage,
  publishedRoute,
  publishedUrl,
  resolveI18n,
  serializedOrigin,
  singleOriginI18n,
  translationKey,
  translationKeyOfPath,
  translationSets,
  translationPathFor,
} from "../src/locale.ts";
import type { ProjectConfig } from "../types.ts";

function project(i18n?: ProjectConfig["i18n"]): ProjectConfig {
  const config: ProjectConfig = { name: "Test" };
  if (i18n !== undefined) {
    config.i18n = i18n;
  }
  return config;
}

describe("malformedLocaleError", () => {
  test("names the whitespace when that is the only defect", () => {
    const message = malformedLocaleError("i18n.locales", "en ");
    expect(message).toContain("has whitespace around it");
    expect(message).toContain('Write "en"');
  });

  test("keeps the grammar sentence for anything else", () => {
    const grammar = (tag: string) =>
      `i18n.locales: "${tag}" is not a well-formed BCP 47 language tag.`;
    expect(malformedLocaleError("i18n.locales", "en_US")).toBe(grammar("en_US"));
    expect(malformedLocaleError("i18n.locales", " en_US")).toBe(grammar(" en_US"));
    expect(malformedLocaleError("i18n.locales", 42)).toBe(grammar("42"));
  });
});

describe("resolveI18n", () => {
  test("a padded tag is a build error, not a silent trim", () => {
    const { errors, i18n } = resolveI18n(
      project({ defaultLocale: "en ", locales: ["en ", " fr"] }),
    );
    expect(i18n).toBeNull();
    expect(errors.filter((e) => e.includes("whitespace"))).toHaveLength(3);
    expect(errors.some((e) => e.startsWith("i18n.defaultLocale"))).toBe(true);
    const partial = resolveI18n(project({ defaultLocale: "en", locales: ["en", " fr"] }));
    expect(partial.i18n?.locales).toEqual(["en"]);
    expect(partial.errors).toHaveLength(1);
  });

  test("a project without i18n resolves to null, not to a default", () => {
    expect(resolveI18n(project())).toEqual({ errors: [], i18n: null });
  });

  test("canonicalizes every tag", () => {
    const { i18n } = resolveI18n(project({ defaultLocale: "EN", locales: ["en", "fr-ca", "AR"] }));
    expect(i18n?.defaultLocale).toBe("en");
    expect(i18n?.locales).toEqual(["en", "fr-CA", "ar"]);
  });

  /*
   * A malformed tag is an error rather than a warning because a locale is a URL prefix, an
   * `hreflang` value and an `<html lang>` at once. It does not degrade — it produces a site whose
   * pages claim a language that does not exist, and nothing downstream can tell.
   */
  test("a malformed tag is a build error", () => {
    const { errors, i18n } = resolveI18n(project({ locales: ["en", "not_a_tag"] }));
    expect(errors[0]).toContain("not_a_tag");
    expect(i18n?.locales).toEqual(["en"]);
  });

  test("a malformed defaultLocale is reported and falls back to the first locale", () => {
    const { errors, i18n } = resolveI18n(project({ defaultLocale: "en_US", locales: ["fr"] }));
    expect(errors[0]).toContain("en_US");
    expect(i18n?.defaultLocale).toBe("fr");
  });

  // A default outside the list is a config that cannot have been meant either way, and the pages
  // Under it exist regardless — so it joins the list rather than being rejected.
  test("a default missing from locales joins the front of the list", () => {
    const { i18n } = resolveI18n(project({ defaultLocale: "de", locales: ["en", "fr"] }));
    expect(i18n?.locales).toEqual(["de", "en", "fr"]);
  });

  // `*` negotiation, `$site.locales` and every locale menu read `locales[0]` as the default.
  test("a default declared later moves to the front", () => {
    const { i18n } = resolveI18n(project({ defaultLocale: "en", locales: ["fr", "en", "de"] }));
    expect(i18n?.locales).toEqual(["en", "fr", "de"]);
  });

  test("the default is matched canonically when it moves", () => {
    const { i18n } = resolveI18n(project({ defaultLocale: "EN-us", locales: ["fr", "en-US"] }));
    expect(i18n?.locales).toEqual(["en-US", "fr"]);
  });

  test("duplicates collapse after canonicalization", () => {
    const { i18n } = resolveI18n(project({ defaultLocale: "en", locales: ["en", "EN", "en-us"] }));
    expect(i18n?.locales).toEqual(["en", "en-US"]);
  });

  test("i18n with no usable locale is an error", () => {
    const { errors, i18n } = resolveI18n(project({ locales: [] }));
    expect(errors[0]).toContain("no usable locale");
    expect(i18n).toBeNull();
  });

  test("routing defaults to prefix-except-default", () => {
    expect(resolveI18n(project({ defaultLocale: "en" })).i18n?.routing).toBe(
      "prefix-except-default",
    );
    expect(
      resolveI18n(project({ defaultLocale: "en", routing: "prefix-always" })).i18n?.routing,
    ).toBe("prefix-always");
  });
});

describe("the path-shaped locale primitives", () => {
  const { i18n } = resolveI18n(project({ defaultLocale: "en", locales: ["en", "fr-CA", "ar"] }));
  const always = resolveI18n(
    project({ defaultLocale: "en", locales: ["en", "fr-CA"], routing: "prefix-always" }),
  ).i18n;

  /*
   * Studio holds files where the compiler holds routes, and the locale is a directory in both of
   * the layouts §13 defines — but not at the same depth. One rule reads both.
   */
  test("a file's locale is the segment that names a declared one", () => {
    expect(localeOfPath("pages/fr-ca/about.json", i18n)).toBe("fr-CA");
    expect(localeOfPath("content/blog/ar/hello.md", i18n)).toBe("ar");
    expect(localeOfPath("./pages/AR/index.json", i18n)).toBe("ar");
  });

  /*
   * `null` rather than the default locale, deliberately: whether an unprefixed page IS the default
   * locale's copy depends on `routing`, which is the caller's question.
   */
  test("a file under no locale segment answers null, not the default", () => {
    expect(localeOfPath("pages/about.json", i18n)).toBeNull();
    expect(localeOfPath("layouts/main.json", i18n)).toBeNull();
    expect(localeOfPath("pages/docs/guide.json", i18n)).toBeNull();
    expect(localeOfPath("pages/fr-ca/about.json", null)).toBeNull();
  });

  /*
   * Every URL-shaped consumer needs this rule and none of them may spell it themselves: a search
   * result or a feed entry that skips the prefix links a French post at the English URL.
   */
  test("a locale's URL prefix follows routing, and nothing else", () => {
    expect(localeUrlPrefix("fr-CA", i18n)).toBe("/fr-ca");
    expect(localeUrlPrefix("en", i18n)).toBe("");
    expect(localeUrlPrefix("en", always)).toBe("/en");
    expect(localeUrlPrefix("fr-CA", always)).toBe("/fr-ca");
  });

  test("an undeclared, malformed or absent locale has no prefix", () => {
    expect(localeUrlPrefix("de", i18n)).toBe("");
    expect(localeUrlPrefix("not_a_tag", i18n)).toBe("");
    expect(localeUrlPrefix(null, i18n)).toBe("");
    expect(localeUrlPrefix("fr-CA", null)).toBe("");
  });

  /*
   * The one thing the path cannot answer, answered by the caller that has `routing`: under
   * `prefix-except-default` an unprefixed page IS the default locale's copy. A surface that could
   * filter to French and Arabic but never to English is a language filter that cannot answer the
   * question it is most often asked.
   */
  test("a page with no locale segment is served as the default — where routing says so", () => {
    expect(servedLocaleOfPath("pages/about.json", i18n)).toBe("en");
    expect(servedLocaleOfPath("pages/fr-ca/about.json", i18n)).toBe("fr-CA");
    // Under prefix-always that page is outside the locale tree, which §13.2 calls a mistake rather
    // Than a language, so this says nothing about it either.
    expect(servedLocaleOfPath("pages/about.json", always)).toBeNull();
    expect(servedLocaleOfPath("pages/fr-ca/about.json", always)).toBe("fr-CA");
  });

  /*
   * Stops at `pages/`. An unlocalized collection expands under every locale's route, so calling its
   * entries the default language would be a claim about content that is in none — and a layout is
   * shared by every locale rather than belonging to one.
   */
  test("nothing outside pages/ is claimed for a language it did not name", () => {
    expect(servedLocaleOfPath("content/blog/hello.md", i18n)).toBeNull();
    expect(servedLocaleOfPath("layouts/main.json", i18n)).toBeNull();
    expect(servedLocaleOfPath("pages/about.json", null)).toBeNull();
    // A localized entry still answers with its own directory's language.
    expect(servedLocaleOfPath("content/blog/ar/hello.md", i18n)).toBe("ar");
  });

  test("two copies of one page share a key", () => {
    expect(translationKeyOfPath("pages/fr-ca/about.json", i18n)).toBe("pages/about.json");
    expect(translationKeyOfPath("pages/about.json", i18n)).toBe("pages/about.json");
    expect(translationKeyOfPath("content/blog/ar/hello.md", i18n)).toBe("content/blog/hello.md");
    expect(translationKeyOfPath("layouts/main.json", null)).toBe("layouts/main.json");
  });

  /*
   * The asymmetry `routing` exists to express: under `prefix-except-default` the default locale's
   * copy is the unprefixed path, under `prefix-always` it is prefixed like every other. Getting it
   * wrong creates the file somewhere no router looks.
   */
  test("the default locale's copy is prefixed only under prefix-always", () => {
    expect(translationPathFor("pages/fr-ca/about.json", "en", i18n)).toBe("pages/about.json");
    expect(translationPathFor("pages/fr-ca/about.json", "en", always)).toBe("pages/en/about.json");
  });

  test("a locale segment goes below the routing root, wherever that is", () => {
    expect(translationPathFor("pages/about.json", "fr-CA", i18n)).toBe("pages/fr-ca/about.json");
    expect(translationPathFor("content/blog/hello.md", "ar", i18n)).toBe(
      "content/blog/ar/hello.md",
    );
    expect(translationPathFor("pages/docs/guide.json", "ar", i18n)).toBe(
      "pages/ar/docs/guide.json",
    );
  });

  /*
   * The directory is lowercase whatever case the tag was declared in: the build matches
   * case-insensitively, but the URL carries whatever the directory says, and lowercase is what the
   * build already tells an author with a mismatched directory to write.
   */
  test("the directory is lowercase, and the tag it reads back is canonical", () => {
    expect(translationPathFor("pages/about.json", "FR-ca", i18n)).toBe("pages/fr-ca/about.json");
    expect(localeOfPath("pages/fr-ca/about.json", i18n)).toBe("fr-CA");
  });

  // Round trip: every declared locale's path reduces to the one key, for both layouts.
  test("a path and its key are inverses for every declared locale", () => {
    for (const source of ["pages/about.json", "content/blog/hello.md"]) {
      for (const locale of i18n?.locales ?? []) {
        const path = translationPathFor(source, locale, i18n)!;
        expect(translationKeyOfPath(path, i18n)).toBe(source);
        expect(localeOfPath(path, i18n) ?? i18n?.defaultLocale).toBe(locale);
      }
    }
  });

  /*
   * A layout is shared by every locale and a component has no URL to be a translation of, so
   * inventing a location for either would put a file where nothing serves it.
   */
  test("a file that cannot carry a locale gets no path, and neither does an undeclared tag", () => {
    expect(translationPathFor("layouts/main.json", "ar", i18n)).toBeNull();
    expect(translationPathFor("project.json", "ar", i18n)).toBeNull();
    expect(translationPathFor("content/blog", "ar", i18n)).toBeNull();
    expect(translationPathFor("pages/about.json", "de", i18n)).toBeNull();
    expect(translationPathFor("pages/about.json", "not_a_tag", i18n)).toBeNull();
    expect(translationPathFor("pages/about.json", "ar", null)).toBeNull();
  });
});

/*
 * The route sibling of `localeOfPath`, and it answers differently on purpose. A path outside the
 * locale tree is `null` because whether it IS the default locale's copy depends on `routing`; a
 * ROUTE is already served, so the question is settled and the default locale is the answer.
 */
describe("localeOfRoute", () => {
  const { i18n } = resolveI18n(project({ defaultLocale: "en", locales: ["en", "fr-CA", "ar"] }));

  // Matching is on the first segment, compared canonically, so `/fr-CA/` resolves for `fr-ca`.
  test("the first segment names the locale, whatever its spelling", () => {
    expect(localeOfRoute("/fr-ca/about/", i18n)).toBe("fr-CA");
    expect(localeOfRoute("/FR-CA/about/", i18n)).toBe("fr-CA");
    expect(localeOfRoute("/ar/", i18n)).toBe("ar");
  });

  /*
   * Under `prefix-except-default` an unprefixed route is the point; under `prefix-always` it is a
   * page the author put outside the locale tree, which is theirs to place. Both are the default.
   */
  test("a segment that names no declared locale is the default locale", () => {
    expect(localeOfRoute("/about/", i18n)).toBe("en");
    expect(localeOfRoute("/de/about/", i18n)).toBe("en");
    expect(localeOfRoute("/not_a_tag/about/", i18n)).toBe("en");
  });

  // The root has no first segment at all, which is the default locale's home page.
  test("a route with no segment is the default locale", () => {
    expect(localeOfRoute("/", i18n)).toBe("en");
    expect(localeOfRoute("", i18n)).toBe("en");
  });

  // A project with no i18n has no locales to belong to, so there is nothing to name.
  test("a project without i18n has no locale, not the default one", () => {
    expect(localeOfRoute("/fr/about/", null)).toBeNull();
    expect(localeOfRoute("/", null)).toBeNull();
  });
});

describe("canonicalizeLocale", () => {
  test("applies BCP 47 case conventions", () => {
    expect(canonicalizeLocale("EN-us")).toBe("en-US");
    expect(canonicalizeLocale("zh-hant-tw")).toBe("zh-Hant-TW");
  });

  test("refuses surrounding whitespace rather than trimming it", () => {
    for (const tag of ["en ", " en", "\tde", "fr-CA\n", " ar", "\uFEFFes-419"]) {
      expect(canonicalizeLocale(tag)).toBeNull();
    }
  });

  test("rejects tags that break the grammar", () => {
    for (const tag of ["en_US", "en--US", "e", "en-US-", "", "   ", 42, null]) {
      expect(canonicalizeLocale(tag)).toBeNull();
    }
    // An optional `lang` the author left out.
    expect(canonicalizeLocale(project().defaults?.lang)).toBeNull();
  });

  /*
   * Well-formedness is not registry membership, and this is deliberate. `zz` and `xx-YY` parse as
   * language tags for languages that do not exist; catching a typo'd region is the author's job,
   * and pretending otherwise would mean shipping and maintaining a copy of the IANA registry.
   */
  test("accepts well-formed tags for languages that do not exist", () => {
    expect(canonicalizeLocale("zz")).toBe("zz");
    expect(canonicalizeLocale("xx-YY")).toBe("xx-YY");
  });

  test("keeps extension subtags", () => {
    expect(canonicalizeLocale("en-Latn-US-u-ca-gregory")).toBe("en-Latn-US-u-ca-gregory");
  });
});

describe("isWellFormedLocale", () => {
  test("agrees with canonicalizeLocale", () => {
    expect(isWellFormedLocale("pt-BR")).toBe(true);
    expect(isWellFormedLocale("pt_BR")).toBe(false);
  });
});

describe("localeDirection", () => {
  test("left to right for Latin, Cyrillic and Han", () => {
    for (const tag of ["en", "de-DE", "sr-Cyrl", "zh-Hant-TW", "ja"]) {
      expect(localeDirection(tag)).toBe("ltr");
    }
  });

  test("right to left for Arabic and Hebrew languages", () => {
    for (const tag of ["ar", "he", "fa-IR", "ur", "ckb", "yi"]) {
      expect(localeDirection(tag)).toBe("rtl");
    }
  });

  /*
   * The two cases that make this script-based rather than language-based. `Intl.Locale`'s own
   * `getTextInfo()` answers from the language's CLDR entry and calls both of these `ltr`:
   * Dhivehi where the ICU build lacks its data, and Azerbaijani-in-Arabic because the language's
   * default script is Latin. Both are written right to left.
   */
  test("follows the script, not the language's default", () => {
    expect(localeDirection("dv")).toBe("rtl");
    expect(localeDirection("az-Arab")).toBe("rtl");
    expect(localeDirection("az")).toBe("ltr");
  });

  // Called while rendering, after validation has already run. Guessing ltr is what a browser does.
  test("a malformed tag is left to right rather than an error", () => {
    expect(localeDirection("not_a_tag")).toBe("ltr");
    // An optional `lang` the author left out.
    expect(localeDirection(project().defaults?.lang)).toBe("ltr");
  });
});

describe("localeLabel", () => {
  /*
   * The autonym is the point. A language switcher exists for the reader who does not read the
   * site's current language, and a menu that says "French" is unreadable to precisely that person.
   */
  test("names a language in its own language", () => {
    expect(localeLabel("en")).toBe("English");
    expect(localeLabel("fr")).toBe("français");
    expect(localeLabel("ar")).toBe("العربية");
    expect(localeLabel("ja")).toBe("日本語");
  });

  test("canonicalizes first, so the spelling of the tag does not change the answer", () => {
    expect(localeLabel("EN-us")).toBe(localeLabel("en-US"));
  });

  /*
   * A tag CLDR has no name for answers with itself, which is a usable menu entry. A malformed one
   * answers with what it was given — this is called while rendering, where validation has already
   * happened, and an empty entry would be worse than an odd one.
   */
  test("falls back to the tag rather than to nothing", () => {
    expect(localeLabel("zz")).toBe("zz");
    expect(localeLabel("en_US")).toBe("en_US");
    expect(localeLabel(null)).toBe("");
    expect(localeLabel(42)).toBe("");
  });
});

describe("primaryLanguage", () => {
  test("is the first subtag of a canonical tag", () => {
    expect(primaryLanguage("zh-Hant-TW")).toBe("zh");
    expect(primaryLanguage("EN-us")).toBe("en");
    expect(primaryLanguage("nope_")).toBeNull();
  });
});

describe("LANGUAGE_TAG_PATTERN", () => {
  const pattern = new RegExp(LANGUAGE_TAG_PATTERN);

  test("rejects the shape errors an author actually makes", () => {
    for (const tag of [
      "en_US",
      "en--US",
      "en-US-",
      "-en",
      "e",
      "en-verylongsubtag",
      "",
      "en ",
      " en",
    ]) {
      expect(pattern.test(tag)).toBe(false);
    }
  });

  test("accepts ordinary tags, including extensions and private use", () => {
    for (const tag of [
      "en",
      "en-US",
      "zh-Hant-TW",
      "es-419",
      "de-DE-u-co-phonebk",
      "en-GB-oxendict",
      "qaa-Qaaa-QM-x-southern",
    ]) {
      expect(pattern.test(tag)).toBe(true);
    }
  });

  /*
   * The contract that makes the pattern safe to put in the schema, stated as an assertion rather
   * than as prose: author-time must never reject what build-time accepts. The reverse is allowed —
   * `zh-min-nan` matches the pattern and throws in `Intl.Locale` — because the build stays the
   * authority. Deleting this test is how the two would silently drift back apart.
   */
  test("accepts every tag canonicalizeLocale accepts", () => {
    const corpus = [
      "en",
      "EN-us",
      "fr-CA",
      "zh-hant-tw",
      "ar",
      "he-IL",
      "sr-Latn-RS",
      "es-419",
      "und",
      "tlh",
      "cmn-Hans-CN",
      "art-lojban",
      "hy-arevela",
      "ja-JP-u-ca-japanese",
      "de-DE-u-co-phonebk",
      "en-a-bbb-x-a-ccc",
      "qaa-Qaaa-QM-x-southern",
      "en_US",
      "en--US",
      "x-private",
      "i-klingon",
      "e",
      "en ",
      " fr-CA",
      "\tde",
      "es-419\n",
      " ar",
    ];
    for (const tag of corpus) {
      if (canonicalizeLocale(tag) !== null) {
        expect({ matches: pattern.test(tag), tag }).toEqual({ matches: true, tag });
      }
    }
  });
});

describe("translationKey", () => {
  const { i18n } = resolveI18n(project({ defaultLocale: "en", locales: ["en", "fr-ca"] }));

  test("drops the locale prefix, and keeps a route with none", () => {
    expect(translationKey("/fr-ca/about/", i18n)).toBe("about");
    expect(translationKey("/about/", i18n)).toBe("about");
    expect(translationKey("/docs/guide/", i18n)).toBe("docs/guide");
    expect(translationKey("/", i18n)).toBe("");
  });

  test("without locale config the route is its own key", () => {
    expect(translationKey("/fr-ca/about/", null)).toBe("fr-ca/about");
  });
});

describe("translationSets", () => {
  const { i18n } = resolveI18n(project({ defaultLocale: "en", locales: ["en", "fr-ca", "ar"] }));

  test("groups routes by key, ordered by tag, and every member points at the set", () => {
    const { sets, conflicts } = translationSets(
      [{ urlPattern: "/fr-ca/about/" }, { urlPattern: "/about/" }, { urlPattern: "/docs/" }],
      i18n,
    );
    expect(conflicts).toEqual([]);
    const about = sets.get("/about/") ?? [];
    expect(about.map((member) => member.locale)).toEqual(["en", "fr-CA"]);
    expect(sets.get("/fr-ca/about/")).toBe(about);
    expect(sets.has("/docs/")).toBe(true);
  });

  test("a declared key joins routes whose paths differ, with slashes trimmed", () => {
    const { sets } = translationSets(
      [
        { translationKey: "/about/", urlPattern: "/about/" },
        { translationKey: "about", urlPattern: "/fr-ca/a-propos/" },
      ],
      i18n,
    );
    expect((sets.get("/about/") ?? []).map((member) => member.urlPattern)).toEqual([
      "/about/",
      "/fr-ca/a-propos/",
    ]);
  });

  test("a second route in one language is a conflict, and the first keeps the set", () => {
    const { sets, conflicts } = translationSets(
      [{ urlPattern: "/about/" }, { urlPattern: "/en/about/" }],
      i18n,
    );
    expect(conflicts).toEqual([
      {
        declared: false,
        key: "about",
        locale: "en",
        urlPatterns: ["/about/", "/en/about/"],
      },
    ]);
    expect(sets.has("/en/about/")).toBe(false);
  });

  test("a conflict is declared when either route said so with a key", () => {
    const { conflicts } = translationSets(
      [{ translationKey: "about", urlPattern: "/about/" }, { urlPattern: "/en/about/" }],
      i18n,
    );
    expect(conflicts[0]?.declared).toBe(true);
  });

  test("without locale config there are no sets", () => {
    expect(translationSets([{ urlPattern: "/about/" }], null).sets.size).toBe(0);
  });

  test("a route outside the locale tree under no key is left out", () => {
    const { sets } = translationSets([{ urlPattern: "/xx/" }], i18n);
    expect(sets.has("/xx/")).toBe(true);
    expect(sets.get("/xx/")?.length).toBe(1);
  });
});

describe("i18n.origins (site-architecture.md §13.8)", () => {
  const ORIGINS = { en: "https://example.com", es: "https://es.example.com" };
  const originProject = (origins: Record<string, string> | null, url?: string): ProjectConfig => {
    const config = project({ defaultLocale: "en", locales: ["en", "es"], routing: "origin" });
    if (origins !== null) {
      config.i18n!.origins = origins;
    }
    if (url !== undefined) {
      config.url = url;
    }
    return config;
  };

  test("resolves each locale's origin, serialized and keyed by its canonical tag", () => {
    const { errors, i18n } = resolveI18n(
      originProject({ EN: "https://example.com/", es: "https://es.example.com" }),
    );
    expect(errors).toEqual([]);
    expect(i18n?.routing).toBe("origin");
    expect(i18n?.origins).toEqual(ORIGINS);
  });

  test("requires the map under origin routing", () => {
    const { errors, i18n } = resolveI18n(originProject(null));
    expect(errors).toEqual([
      'i18n.routing is "origin", but i18n.origins is missing. Give every locale an origin, ' +
        'such as { "en": "https://example.com" }.',
    ]);
    expect(i18n?.origins).toBeUndefined();
  });

  test("refuses a key that is not a declared locale", () => {
    const { errors } = resolveI18n(originProject({ ...ORIGINS, fr: "https://fr.example.com" }));
    expect(errors).toEqual(['i18n.origins.fr: "fr" is not one of i18n.locales.']);
  });

  test("refuses a declared locale with no origin", () => {
    const { errors, i18n } = resolveI18n(originProject({ en: ORIGINS.en }));
    expect(errors).toEqual(['i18n.origins.es: the locale "es" has no origin to be published on.']);
    expect(i18n?.origins).toBeUndefined();
  });

  test.each([
    "https://es.example.com/es",
    "https://es.example.com/?q=1",
    "https://es.example.com/#top",
    "https://user:pw@es.example.com",
    "es.example.com",
    "mailto:es@example.com",
    "https://es.example.com//",
    // Not the origin as serialized: the value would never match the URL a request carries.
    "https://ES.example.com",
    "https://es.example.com:443",
  ])("refuses %p, which is not an origin, naming the key", (value) => {
    const { errors } = resolveI18n(originProject({ en: ORIGINS.en, es: value }));
    expect(errors).toEqual([
      `i18n.origins.es: ${JSON.stringify(value)} is not an origin. Write a scheme and host, with ` +
        'a port if it needs one, and no path, query or fragment: "https://example.com".',
    ]);
  });

  test("refuses two locales on one origin", () => {
    const { errors } = resolveI18n(originProject({ en: ORIGINS.en, es: "https://example.com/" }));
    expect(errors).toEqual([
      'i18n.origins.es: https://example.com is already the origin of "en". Two locales on one ' +
        "origin would both claim its /.",
    ]);
  });

  test("refuses a second key for a locale already given one, rather than letting it win", () => {
    const { errors, i18n } = resolveI18n(
      originProject({ ...ORIGINS, EN: "https://other.example.com" }),
    );
    expect(errors).toEqual(['i18n.origins.EN: "EN" names the same locale as "en".']);
    expect(i18n?.origins).toBeUndefined();
  });

  test("refuses origins under any other routing mode", () => {
    const config = project({ locales: ["en", "es"], origins: ORIGINS, routing: "prefix-always" });
    const { errors, i18n } = resolveI18n(config);
    expect(errors).toEqual([
      'i18n.origins is read only when i18n.routing is "origin", and routing is "prefix-always". ' +
        'Set routing to "origin" or remove origins.',
    ]);
    expect(i18n?.origins).toBeUndefined();
  });

  test("accepts a url that is the default locale's origin, and refuses any other", () => {
    expect(resolveI18n(originProject(ORIGINS, "https://example.com/")).errors).toEqual([]);
    expect(resolveI18n(originProject(ORIGINS, "")).errors).toEqual([]);
    expect(resolveI18n(originProject(ORIGINS, "https://example.com/site/")).errors).toEqual([
      'url: "https://example.com/site/" must be the default locale\'s origin, ' +
        'https://example.com, when i18n.routing is "origin". Remove url, or set it to that origin.',
    ]);
  });

  test("serializedOrigin answers an origin, or null for anything that is more or less", () => {
    expect(serializedOrigin("http://localhost:8080")).toBe("http://localhost:8080");
    expect(serializedOrigin("https://example.com/")).toBe("https://example.com");
    expect(serializedOrigin("https://example.com/a")).toBeNull();
    expect(serializedOrigin("not a url")).toBeNull();
    expect(serializedOrigin(42)).toBeNull();
  });

  describe("publishing a route onto its origin", () => {
    const { i18n } = resolveI18n(originProject(ORIGINS));

    test("publishedRoute takes the prefix off and names the origin", () => {
      expect(publishedRoute("/es/about/", i18n)).toEqual({
        locale: "es",
        origin: "https://es.example.com",
        path: "/about/",
      });
      expect(publishedRoute("/es", i18n)?.path).toBe("/");
      expect(publishedRoute("/ES/?q=1#x", i18n)?.path).toBe("/?q=1#x");
      expect(publishedRoute("/es#top", i18n)?.path).toBe("/#top");
    });

    test("publishedRoute is null off the locale tree, off a site path, and under other modes", () => {
      expect(publishedRoute("/components/x.js", i18n)).toBeNull();
      expect(publishedRoute("https://example.com/es/", i18n)).toBeNull();
      expect(publishedRoute("//cdn.example/es/", i18n)).toBeNull();
      const prefixed = resolveI18n(project({ locales: ["en", "es"], routing: "prefix-always" }));
      expect(publishedRoute("/es/about/", prefixed.i18n)).toBeNull();
      expect(publishedRoute("/es/about/", null)).toBeNull();
    });

    test("publishedUrl keeps a page's own locale on its origin and sends the rest absolute", () => {
      expect(publishedUrl("/es/about/", "es", i18n)).toBe("/about/");
      expect(publishedUrl("/en/about/", "es", i18n)).toBe("https://example.com/about/");
      expect(publishedUrl("/assets/app.js", "es", i18n)).toBe("/assets/app.js");
    });

    test("the route table is prefix-always's, so the default locale is prefixed too", () => {
      expect(localeUrlPrefix("en", i18n)).toBe("/en");
      expect(servedLocaleOfPath("pages/about.json", i18n)).toBeNull();
    });

    test("singleOriginI18n reads the mode as the prefixed tree one origin serves", () => {
      expect(singleOriginI18n(i18n)).toEqual({
        defaultLocale: "en",
        locales: ["en", "es"],
        routing: "prefix-always",
      });
      const plain = resolveI18n(project({ locales: ["en"] })).i18n;
      expect(singleOriginI18n(plain)).toBe(plain);
      expect(singleOriginI18n(null)).toBeNull();
    });
  });
});
