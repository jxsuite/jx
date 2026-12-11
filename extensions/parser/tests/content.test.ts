import { describe, expect, test } from "bun:test";

import {
  ContentCollection,
  ContentEntry,
  evaluateFilterRule,
  fieldValue,
  findEntry,
  queryContentType,
  resolveRuleValue,
} from "../src/content";
import type { JsonObject } from "@jxsuite/schema/types";
import type { ContentLoaderEntry } from "../src/types";

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeEntry(id: string, data: ContentLoaderEntry["data"] = {}): ContentLoaderEntry {
  return { body: null, data, id };
}

const posts: ContentLoaderEntry[] = [
  makeEntry("alpha", {
    date: "2026-01-01",
    draft: false,
    tags: ["news", "tech"],
    title: "Alpha",
    views: 10,
  }),
  makeEntry("beta", { date: "2026-03-01", draft: true, tags: [], title: "Beta", views: 30 }),
  makeEntry("gamma", {
    date: "2026-02-01",
    slug: "the-gamma",
    tags: ["news"],
    title: "Gamma",
    views: 20,
  }),
];

function makeProject(entries: ContentLoaderEntry[] = posts) {
  return { content: new Map([["posts", entries]]) };
}

// ─── evaluateFilterRule ───────────────────────────────────────────────────────

describe("evaluateFilterRule", () => {
  const entry = makeEntry("post-1", {
    count: 5,
    empties: [],
    nothing: null,
    tags: ["a", "b"],
    title: "Hello World",
  });

  test("== matches data field equality", () => {
    expect(evaluateFilterRule({ field: "title", op: "==", value: "Hello World" }, entry)).toBe(
      true,
    );
    expect(evaluateFilterRule({ field: "title", op: "==", value: "Other" }, entry)).toBe(false);
  });

  test("field 'id' reads entry.id rather than data", () => {
    expect(evaluateFilterRule({ field: "id", op: "==", value: "post-1" }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "id", op: "!=", value: "post-1" }, entry)).toBe(false);
  });

  test("!= matches inequality", () => {
    expect(evaluateFilterRule({ field: "title", op: "!=", value: "Other" }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "title", op: "!=", value: "Hello World" }, entry)).toBe(
      false,
    );
  });

  test("empty matches null, empty string, empty array, and missing fields", () => {
    expect(evaluateFilterRule({ field: "nothing", op: "empty" }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "missing", op: "empty" }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "empties", op: "empty" }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "title", op: "empty" }, entry)).toBe(false);
    expect(evaluateFilterRule({ field: "blank", op: "empty" }, makeEntry("x", { blank: "" }))).toBe(
      true,
    );
  });

  test("not empty is the inverse of empty", () => {
    expect(evaluateFilterRule({ field: "title", op: "not empty" }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "tags", op: "not empty" }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "nothing", op: "not empty" }, entry)).toBe(false);
    expect(evaluateFilterRule({ field: "empties", op: "not empty" }, entry)).toBe(false);
  });

  test("contains checks array membership", () => {
    expect(evaluateFilterRule({ field: "tags", op: "contains", value: "a" }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "tags", op: "contains", value: "z" }, entry)).toBe(false);
  });

  test("contains checks string substring", () => {
    expect(evaluateFilterRule({ field: "title", op: "contains", value: "World" }, entry)).toBe(
      true,
    );
    expect(evaluateFilterRule({ field: "title", op: "contains", value: "world" }, entry)).toBe(
      false,
    );
  });

  test("contains is false for non-string non-array actuals", () => {
    expect(evaluateFilterRule({ field: "count", op: "contains", value: "5" }, entry)).toBe(false);
  });

  test("contains coerces nullish value to empty string for string actuals", () => {
    expect(evaluateFilterRule({ field: "title", op: "contains" }, entry)).toBe(true);
  });

  test("not contains for arrays and strings", () => {
    expect(evaluateFilterRule({ field: "tags", op: "not contains", value: "z" }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "tags", op: "not contains", value: "a" }, entry)).toBe(
      false,
    );
    expect(evaluateFilterRule({ field: "title", op: "not contains", value: "xyz" }, entry)).toBe(
      true,
    );
    expect(evaluateFilterRule({ field: "title", op: "not contains", value: "Hello" }, entry)).toBe(
      false,
    );
  });

  test("not contains keeps an entry whose field has no value", () => {
    expect(evaluateFilterRule({ field: "missing", op: "not contains", value: "a" }, entry)).toBe(
      true,
    );
  });

  test("not contains is false for non-string non-array actuals", () => {
    expect(evaluateFilterRule({ field: "count", op: "not contains", value: "5" }, entry)).toBe(
      false,
    );
  });

  test("numeric comparison operators coerce values", () => {
    expect(evaluateFilterRule({ field: "count", op: ">", value: 4 }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "count", op: ">", value: 5 }, entry)).toBe(false);
    expect(evaluateFilterRule({ field: "count", op: "<", value: 6 }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "count", op: "<", value: 5 }, entry)).toBe(false);
    expect(evaluateFilterRule({ field: "count", op: ">=", value: 5 }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "count", op: ">=", value: 6 }, entry)).toBe(false);
    expect(evaluateFilterRule({ field: "count", op: "<=", value: 5 }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "count", op: "<=", value: 4 }, entry)).toBe(false);
  });

  test("numeric comparisons accept string-typed values", () => {
    expect(evaluateFilterRule({ field: "count", op: ">", value: "3" }, entry)).toBe(true);
  });

  test("unknown operator passes everything through", () => {
    expect(evaluateFilterRule({ field: "title", op: "regex", value: ".*" }, entry)).toBe(true);
    expect(evaluateFilterRule({ field: "missing", op: "???" }, entry)).toBe(true);
  });
});

// ─── queryContentType ─────────────────────────────────────────────────────────

describe("queryContentType", () => {
  test("returns a copy of all entries when no query given", () => {
    const result = queryContentType(posts);
    expect(result).toEqual(posts);
    expect(result).not.toBe(posts);
  });

  test("does not mutate the input array when sorting", () => {
    const original = [...posts];
    queryContentType(posts, { sort: { field: "views", order: "desc" } });
    expect(posts).toEqual(original);
  });

  test("filters with an array of rules (all must match)", () => {
    const result = queryContentType(posts, {
      filter: [
        { field: "tags", op: "contains", value: "news" },
        { field: "views", op: ">", value: 15 },
      ],
    });
    expect(result.map((e) => e.id)).toEqual(["gamma"]);
  });

  test("filters with a shorthand object (implicit ==)", () => {
    const result = queryContentType(posts, { filter: { draft: true } });
    expect(result.map((e) => e.id)).toEqual(["beta"]);
  });

  test("non-array non-object filter yields no rules and keeps everything", () => {
    // A collection's `filter` is read from document JSON, where nothing stops it being a string.
    const authored: JsonObject = { filter: "draft" };
    /* SAFETY: deliberately unsound. ContentQuery types `filter` as rules or a shorthand object, but
       an unvalidated document can carry a string there; queryContentType tests it only with
       Array.isArray and isNonNullObject before reading it, and keeping every entry is what this pins. */
    const result = queryContentType(posts, { filter: authored.filter as JsonObject });
    expect(result).toHaveLength(3);
  });

  test("sorts ascending by default", () => {
    const result = queryContentType(posts, { sort: { field: "views" } });
    expect(result.map((e) => e.id)).toEqual(["alpha", "gamma", "beta"]);
  });

  test("sorts descending when order is desc", () => {
    const result = queryContentType(posts, { sort: { field: "date", order: "desc" } });
    expect(result.map((e) => e.id)).toEqual(["beta", "gamma", "alpha"]);
  });

  test("sorts by id field", () => {
    const result = queryContentType(posts, { sort: { field: "id", order: "desc" } });
    expect(result.map((e) => e.id)).toEqual(["gamma", "beta", "alpha"]);
  });

  test("sorts with multiple rules, falling through ties", () => {
    const entries = [
      makeEntry("b", { group: 1, rank: 2 }),
      makeEntry("a", { group: 1, rank: 1 }),
      makeEntry("c", { group: 0, rank: 9 }),
    ];
    const result = queryContentType(entries, {
      sort: [{ field: "group" }, { field: "rank", order: "desc" }],
    });
    expect(result.map((e) => e.id)).toEqual(["c", "b", "a"]);
  });

  test("missing sort fields fall back to empty string", () => {
    const entries = [makeEntry("with", { weight: 5 }), makeEntry("without", {})];
    const result = queryContentType(entries, { sort: { field: "weight" } });
    expect(result.map((e) => e.id)).toEqual(["without", "with"]);
  });

  test("equal sort keys keep stable order via 0 comparator", () => {
    const entries = [makeEntry("one", { v: 1 }), makeEntry("two", { v: 1 })];
    const result = queryContentType(entries, { sort: { field: "v" } });
    expect(result.map((e) => e.id)).toEqual(["one", "two"]);
  });

  test("applies a positive limit", () => {
    const result = queryContentType(posts, { limit: 2, sort: { field: "id" } });
    expect(result.map((e) => e.id)).toEqual(["alpha", "beta"]);
  });

  test("ignores zero and negative limits", () => {
    expect(queryContentType(posts, { limit: 0 })).toHaveLength(3);
    expect(queryContentType(posts, { limit: -1 })).toHaveLength(3);
  });

  test("combines filter, sort, and limit", () => {
    const result = queryContentType(posts, {
      filter: [{ field: "tags", op: "not empty" }],
      limit: 1,
      sort: { field: "views", order: "desc" },
    });
    expect(result.map((e) => e.id)).toEqual(["gamma"]);
  });
});

// ─── findEntry ────────────────────────────────────────────────────────────────

describe("findEntry", () => {
  test("returns the matching entry by id", () => {
    expect(findEntry(posts, "beta")?.data.title).toBe("Beta");
  });

  test("returns null when no entry matches", () => {
    expect(findEntry(posts, "missing")).toBeNull();
  });

  test("returns null for an empty entry list", () => {
    expect(findEntry([], "anything")).toBeNull();
  });
});

// ─── ContentCollection ────────────────────────────────────────────────────────

describe("ContentCollection", () => {
  test("stores its config", () => {
    const config = { contentType: "posts" };
    expect(new ContentCollection(config).config).toBe(config);
  });

  test("resolves all entries for a known content type", async () => {
    const collection = new ContentCollection({ _project: makeProject(), contentType: "posts" });
    const resolved = await collection.resolve();
    expect(resolved).toHaveLength(3);
  });

  test("returns [] when the content type is unknown", async () => {
    const collection = new ContentCollection({ _project: makeProject(), contentType: "pages" });
    const resolved = await collection.resolve();
    expect(resolved).toEqual([]);
  });

  test("returns [] when contentType is omitted", async () => {
    const collection = new ContentCollection({ _project: makeProject() });
    const resolved = await collection.resolve();
    expect(resolved).toEqual([]);
  });

  test("returns [] when no project context is present", async () => {
    const resolved = await new ContentCollection({ contentType: "posts" }).resolve();
    expect(resolved).toEqual([]);
  });

  test("returns [] when the project has no contentTypes map", async () => {
    const resolved = await new ContentCollection({ _project: {}, contentType: "posts" }).resolve();
    expect(resolved).toEqual([]);
  });

  test("applies filter, sort, and limit from config", async () => {
    const collection = new ContentCollection({
      _project: makeProject(),
      contentType: "posts",
      filter: [{ field: "tags", op: "contains", value: "news" }],
      limit: 1,
      sort: { field: "views", order: "desc" },
    });
    const resolved = await collection.resolve();
    expect(resolved.map((e) => e.id)).toEqual(["gamma"]);
  });

  test("queries several content types as one list", async () => {
    const project = {
      content: new Map([
        ["posts", posts],
        ["episodes", [makeEntry("ep", { date: "2026-02-15", title: "Ep" })]],
      ]),
    };
    const collection = new ContentCollection({
      _project: project,
      contentType: ["posts", "episodes", "none"],
      limit: 3,
      sort: [{ field: "date", order: "desc" }],
    });
    const resolved = await collection.resolve();
    expect(resolved.map((e) => e.id)).toEqual(["beta", "ep", "gamma"]);
  });

  test("filters and sorts by a dotted path", async () => {
    const entries = [
      makeEntry("a", { author: { rank: 2 }, terms: { tag: [{ slug: "x" }, { slug: "y" }] } }),
      makeEntry("b", { author: { rank: 1 }, terms: { tag: [{ slug: "x" }] } }),
      makeEntry("c", { author: { rank: 3 }, terms: { tag: [{ slug: "z" }] } }),
    ];
    const collection = new ContentCollection({
      _project: makeProject(entries),
      contentType: "posts",
      filter: [{ field: "terms.tag.slug", op: "contains", value: "x" }],
      sort: [{ field: "author.rank" }],
    });
    const resolved = await collection.resolve();
    expect(resolved.map((e) => e.id)).toEqual(["b", "a"]);
  });

  test("resolves a filter value that refers to the route or to earlier state", async () => {
    const _document = {
      route: { _pathParams: { tag: "news" } },
      state: { current: { data: { title: "Alpha" }, id: "alpha" } },
    };
    const collection = new ContentCollection({
      _document,
      _project: makeProject(),
      contentType: "posts",
      filter: [
        { field: "tags", op: "contains", value: { $ref: "#/$params/tag" } },
        { field: "title", op: "!=", value: { $ref: "#/state/current/data/title" } },
      ],
    });
    const resolved = await collection.resolve();
    expect(resolved.map((e) => e.id)).toEqual(["gamma"]);
    const unmatched = await new ContentCollection({
      _document,
      _project: makeProject(),
      contentType: "posts",
      filter: { tags: { $ref: "#/$params/missing" } },
    }).resolve();
    expect(unmatched).toHaveLength(0);
  });

  test("applies a shorthand object filter", async () => {
    const collection = new ContentCollection({
      _project: makeProject(),
      contentType: "posts",
      filter: { title: "Alpha" },
    });
    const resolved = await collection.resolve();
    expect(resolved.map((e) => e.id)).toEqual(["alpha"]);
  });

  /*
   * A `{locale}` type holds every language at once (site-architecture.md §13.3), so a listing that
   * does not say which one draws each video once per translation on a page that is in one.
   */
  describe("on a localized collection", () => {
    const localized: ContentLoaderEntry[] = [
      { ...makeEntry("intro", { title: "Intro", views: 5 }), _meta: { locale: "en" } },
      { ...makeEntry("intro", { title: "Introducción", views: 1 }), _meta: { locale: "es" } },
      { ...makeEntry("deep", { title: "A fondo", views: 9 }), _meta: { locale: "es" } },
      { ...makeEntry("solo", { title: "Solo", views: 10 }), _meta: { locale: "en" } },
      { ...makeEntry("short", { title: "Corto", views: 3 }), _meta: { locale: "es" } },
    ];
    const project = { content: new Map([["videos", localized]]) };
    const titles = (entries: ContentLoaderEntry[]) => entries.map((e) => e.data.title);

    test("lists only the route's own language", async () => {
      const es = await new ContentCollection({
        _document: { route: { locale: "es" } },
        _project: project,
        contentType: "videos",
      }).resolve();
      expect(titles(es)).toEqual(["Introducción", "A fondo", "Corto"]);
    });

    test("a route with no locale lists every language", async () => {
      const all = await new ContentCollection({
        _project: project,
        contentType: "videos",
      }).resolve();
      expect(all).toHaveLength(5);
    });

    test("an unlocalized collection is untouched by the route's language", async () => {
      const plain = await new ContentCollection({
        _document: { route: { locale: "es" } },
        _project: makeProject(),
        contentType: "posts",
      }).resolve();
      expect(plain).toHaveLength(3);
    });

    /* Scoping comes first. Every other order answers differently: unscoped is Intro|Corto, scoping
       after the limit leaves Corto alone, and no filter would keep A fondo (9) at the top. */
    test("filters, sorts and limits the scoped entries", async () => {
      const top = await new ContentCollection({
        _document: { route: { locale: "es" } },
        _project: project,
        contentType: "videos",
        filter: [{ field: "views", op: "<=", value: 5 }],
        limit: 2,
        sort: { field: "views", order: "desc" },
      }).resolve();
      expect(titles(top)).toEqual(["Corto", "Introducción"]);
    });

    // Whether a list is localized is a fact about each type: the unlocalized one keeps every entry.
    test("scopes each type of a combined list on its own", async () => {
      const mixed = {
        content: new Map([
          ["videos", localized],
          ["posts", posts],
        ]),
      };
      const listed = await new ContentCollection({
        _document: { route: { locale: "es" } },
        _project: mixed,
        contentType: ["videos", "posts"],
      }).resolve();
      expect(titles(listed)).toEqual([
        "Introducción",
        "A fondo",
        "Corto",
        "Alpha",
        "Beta",
        "Gamma",
      ]);
    });
  });
});

// ─── fieldValue ───────────────────────────────────────────────────────────────

describe("fieldValue", () => {
  const entry = makeEntry("p", {
    "a.b": "literal",
    author: { name: "Ada", roles: [["editor"], ["admin"]] },
    terms: {
      category: [
        { name: "Bible", slug: "bible" },
        { name: "War", slug: "war" },
      ],
      season: [],
    },
    title: "T",
  });

  test("reads the id, a top-level key and a key with a dot in it", () => {
    expect(fieldValue(entry, "id")).toBe("p");
    expect(fieldValue(entry, "title")).toBe("T");
    expect(fieldValue(entry, "a.b")).toBe("literal");
  });

  test("walks a dotted path through objects", () => {
    expect(fieldValue(entry, "author.name")).toBe("Ada");
  });

  test("collects every item's value where the path crosses an array", () => {
    expect(fieldValue(entry, "terms.category.slug")).toEqual(["bible", "war"]);
    expect(fieldValue(entry, "terms.season.slug")).toEqual([]);
  });

  test("flattens a list of lists one level", () => {
    expect(fieldValue(entry, "author.roles")).toEqual([["editor"], ["admin"]]);
    expect(
      fieldValue(
        makeEntry("q", { people: [{ roles: ["a", "b"] }, { roles: ["c"] }] }),
        "people.roles",
      ),
    ).toEqual(["a", "b", "c"]);
  });

  test("is undefined where the path finds nothing", () => {
    expect(fieldValue(entry, "author.age")).toBeUndefined();
    expect(fieldValue(entry, "title.length")).toBeUndefined();
    expect(fieldValue(entry, "missing")).toBeUndefined();
  });
});

// ─── resolveRuleValue ─────────────────────────────────────────────────────────

describe("resolveRuleValue", () => {
  const document = {
    route: { _pathParams: { slug: "bible" } },
    state: {
      entry: { data: { terms: { series: [{ slug: "origins" }] }, "x/y": 1, "z~": 2 }, id: "e" },
    },
  };

  test("returns a plain value as written", () => {
    expect(resolveRuleValue("news", document)).toBe("news");
    expect(resolveRuleValue(undefined, document)).toBeUndefined();
  });

  test("reads a route parameter", () => {
    expect(resolveRuleValue({ $ref: "#/$params/slug" }, document)).toBe("bible");
    expect(resolveRuleValue({ $ref: "#/$params/page" }, document)).toBeUndefined();
    expect(resolveRuleValue({ $ref: "#/$params/slug" }, {})).toBeUndefined();
  });

  test("reads a pointer into the page's resolved state", () => {
    expect(resolveRuleValue({ $ref: "#/state/entry/data/terms/series/0/slug" }, document)).toBe(
      "origins",
    );
    expect(resolveRuleValue({ $ref: "#/state/entry/data/x~1y" }, document)).toBe(1);
    expect(resolveRuleValue({ $ref: "#/state/entry/data/z~0" }, document)).toBe(2);
  });

  test("is undefined where the pointer finds nothing", () => {
    expect(
      resolveRuleValue({ $ref: "#/state/entry/data/terms/series/1/slug" }, document),
    ).toBeUndefined();
    expect(
      resolveRuleValue({ $ref: "#/state/entry/data/terms/series/x" }, document),
    ).toBeUndefined();
    expect(resolveRuleValue({ $ref: "#/state/nothing" }, document)).toBeUndefined();
  });

  test("leaves any other reference as written", () => {
    const ref = { $ref: "./other.json" };
    expect(resolveRuleValue(ref, document)).toBe(ref);
  });
});

// ─── ContentEntry ─────────────────────────────────────────────────────────────

describe("ContentEntry", () => {
  test("stores its config", () => {
    const config = { contentType: "posts", id: "alpha" };
    expect(new ContentEntry(config).config).toBe(config);
  });

  test("resolves an entry by literal id", async () => {
    const entry = new ContentEntry({ _project: makeProject(), contentType: "posts", id: "alpha" });
    const resolved = await entry.resolve();
    expect(resolved?.data.title).toBe("Alpha");
  });

  test("returns null when the content type is unknown", async () => {
    const entry = new ContentEntry({ _project: makeProject(), contentType: "pages", id: "alpha" });
    const resolved = await entry.resolve();
    expect(resolved).toBeNull();
  });

  test("returns null when no project context is present", async () => {
    const resolved = await new ContentEntry({ contentType: "posts", id: "alpha" }).resolve();
    expect(resolved).toBeNull();
  });

  test("returns null when no id is provided", async () => {
    const entry = new ContentEntry({ _project: makeProject(), contentType: "posts" });
    const resolved = await entry.resolve();
    expect(resolved).toBeNull();
  });

  /*
   * Two translations of one entry share an id (site-architecture.md §13.3), so a lookup that does
   * not say which language answers with whichever was loaded first — the English copy under a
   * French route, on a page whose `<html lang>` says otherwise, with nothing to report it.
   */
  describe("on a localized collection", () => {
    const localized: ContentLoaderEntry[] = [
      { ...makeEntry("hello", { title: "Hello" }), _meta: { locale: "en" } },
      { ...makeEntry("hello", { title: "Bonjour" }), _meta: { locale: "fr-CA" } },
    ];
    const project = { content: new Map([["posts", localized]]) };

    test("answers with the route's own language", async () => {
      const fr = new ContentEntry({
        _document: { route: { locale: "fr-CA" } },
        _project: project,
        contentType: "posts",
        id: "hello",
      });
      const resolved = await fr.resolve();
      expect(resolved?.data.title).toBe("Bonjour");
      const en = new ContentEntry({
        _document: { route: { locale: "en" } },
        _project: project,
        contentType: "posts",
        id: "hello",
      });
      const resolved2 = await en.resolve();
      expect(resolved2?.data.title).toBe("Hello");
    });

    test("a language the collection has nothing in answers with nothing", async () => {
      const ar = new ContentEntry({
        _document: { route: { locale: "ar" } },
        _project: project,
        contentType: "posts",
        id: "hello",
      });
      const resolved = await ar.resolve();
      expect(resolved).toBeNull();
    });

    // A route with no locale — a monolingual project, a standalone evaluation — is unscoped.
    test("no route locale reads the whole collection", async () => {
      const any = new ContentEntry({ _project: project, contentType: "posts", id: "hello" });
      const resolved = await any.resolve();
      expect(resolved?.data.title).toBe("Hello");
    });

    // An unlocalized collection is not in one language; filtering it by the route's would empty it.
    test("an unlocalized collection is untouched by the route's language", async () => {
      const plain = new ContentEntry({
        _document: { route: { locale: "fr-CA" } },
        _project: makeProject(),
        contentType: "posts",
        id: "alpha",
      });
      const resolved = await plain.resolve();
      expect(resolved?.data.title).toBe("Alpha");
    });
  });

  test("returns null when the id matches nothing", async () => {
    const entry = new ContentEntry({ _project: makeProject(), contentType: "posts", id: "nope" });
    const resolved = await entry.resolve();
    expect(resolved).toBeNull();
  });

  test("resolves a $params $ref through document path params", async () => {
    const entry = new ContentEntry({
      _document: { route: { _pathParams: { slug: "gamma" } } },
      _project: makeProject(),
      contentType: "posts",
      id: { $ref: "#/$params/slug" },
    });
    const resolved = await entry.resolve();
    expect(resolved?.data.title).toBe("Gamma");
  });

  test("returns null when the $params $ref has no matching path param", async () => {
    const entry = new ContentEntry({
      _document: { route: { _pathParams: {} } },
      _project: makeProject(),
      contentType: "posts",
      id: { $ref: "#/$params/slug" },
    });
    const resolved = await entry.resolve();
    expect(resolved).toBeNull();
  });

  test("returns null for a $params $ref with no document context", async () => {
    const entry = new ContentEntry({
      _project: makeProject(),
      contentType: "posts",
      id: { $ref: "#/$params/slug" },
    });
    const resolved = await entry.resolve();
    expect(resolved).toBeNull();
  });

  test("non-$params object ids are passed through and find nothing", async () => {
    const entry = new ContentEntry({
      _project: makeProject(),
      contentType: "posts",
      id: { $ref: "#/$defs/something" },
    });
    const resolved = await entry.resolve();
    expect(resolved).toBeNull();
  });

  test("matches against a custom data field when field is set", async () => {
    const entry = new ContentEntry({
      _project: makeProject(),
      contentType: "posts",
      field: "slug",
      id: "the-gamma",
    });
    const resolved = await entry.resolve();
    expect(resolved?.id).toBe("gamma");
  });

  test("returns null when the custom field matches nothing", async () => {
    const entry = new ContentEntry({
      _project: makeProject(),
      contentType: "posts",
      field: "slug",
      id: "missing",
    });
    const resolved = await entry.resolve();
    expect(resolved).toBeNull();
  });

  test("field 'id' falls back to the id lookup", async () => {
    const entry = new ContentEntry({
      _project: makeProject(),
      contentType: "posts",
      field: "id",
      id: "beta",
    });
    const resolved = await entry.resolve();
    expect(resolved?.data.title).toBe("Beta");
  });
});
