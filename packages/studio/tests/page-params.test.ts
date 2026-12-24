/**
 * Page-params tests: dynamic route-param parsing, $paths value enumeration (all four shapes from
 * the compiler's resolvePathEntries), and preview substitution ($ref → literal + state.$page).
 */
import { CONTENT_COLLECTION_CLASS, enableContentExtension, installMockPlatform } from "./harness";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { refreshFormats, setExtensions } from "../src/format/format-host";
import {
  documentUrlPattern,
  dynamicRouteParams,
  invalidateParamValues,
  loadParamLabels,
  applyPreviewPage,
  loadParamValues,
  pagePathsDef,
  paramBoundStateKeys,
  resolveParamBoundState,
  resolveStateEntry,
  substitutePreviewParams,
  canvasPageRoute,
} from "../src/page-params";
import { childArray } from "@jxsuite/schema/doc-ops";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { PathParams } from "@jxsuite/schema/format-registry";
import type { JsonObject, JsonValue, JxMutableNode } from "@jxsuite/schema/types";

/** One `state` entry of a document, which every entry these tests read is: a JSON object. */
function stateEntry(doc: JxMutableNode, key: string): JsonObject {
  const entry = doc.state?.[key];
  if (!isJsonObject(entry)) {
    throw new Error(`state.${key} is not an object entry`);
  }
  return entry;
}

beforeEach(() => {
  invalidateParamValues();
  installMockPlatform();
  enableContentExtension();
});

// ─── Route parsing ────────────────────────────────────────────────────────────

describe("dynamicRouteParams", () => {
  test("extracts named and catch-all bracket params", () => {
    expect(dynamicRouteParams("pages/products/[sku].json")).toEqual(["sku"]);
    expect(dynamicRouteParams("pages/docs/[...slug].json")).toEqual(["slug"]);
    expect(dynamicRouteParams("pages/[lang]/posts/[id].json")).toEqual(["lang", "id"]);
  });

  test("returns empty for static paths and missing paths", () => {
    expect(dynamicRouteParams("pages/about.json")).toEqual([]);
    expect(dynamicRouteParams(null)).toEqual([]);
  });
});

describe("documentUrlPattern", () => {
  test("mirrors the compiler's fileToRoute conversion", () => {
    expect(documentUrlPattern("pages/products/[sku].json")).toBe("/products/:sku");
    expect(documentUrlPattern("./pages/docs/[...slug].json")).toBe("/docs/*");
    expect(documentUrlPattern("pages/index.json")).toBe("/");
    expect(documentUrlPattern("pages/blog/index.json")).toBe("/blog");
    expect(documentUrlPattern("pages/about.md")).toBe("/about");
    expect(documentUrlPattern(null)).toBe("/");
  });
});

describe("pagePathsDef", () => {
  test("prefers the document root and falls back to frontmatter", () => {
    const fromDoc = pagePathsDef({
      document: { $paths: { contentType: "product" } },
      frontmatter: { $paths: { contentType: "other" } },
    });
    expect(fromDoc).toEqual({ contentType: "product" });

    const fromFrontmatter = pagePathsDef({
      document: { tagName: "div" },
      frontmatter: { $paths: { values: ["a"] } },
    });
    expect(fromFrontmatter).toEqual({ values: ["a"] });

    expect(pagePathsDef({ document: { tagName: "div" } })).toBeNull();
  });
});

// ─── Enumeration ──────────────────────────────────────────────────────────────

describe("loadParamValues", () => {
  test("null $paths resolves to no params", async () => {
    expect(await loadParamValues("pages/x.json", null)).toEqual({});
  });

  test("values shape with default and explicit param names", async () => {
    expect(await loadParamValues("p1", { param: "lang", values: ["en", "fr"] })).toEqual({
      lang: ["en", "fr"],
    });
    expect(await loadParamValues("p2", { values: ["a", "b"] })).toEqual({ value: ["a", "b"] });
  });

  test("legacy array shape groups values per param and dedupes", async () => {
    const values = await loadParamValues("p3", [
      { slug: "hello" },
      { slug: "world" },
      { slug: "hello" },
      { slug: "" },
    ]);
    expect(values).toEqual({ slug: ["hello", "world"] });
  });

  test("an extension source is expanded by the platform's resolvePaths and grouped per param", async () => {
    installMockPlatform({
      resolvePaths: async () => ({
        entries: [
          { _meta: { mtime: "2026-01-01" }, sku: "mini-trencher" },
          { sku: "kubota-u35" },
          { sku: "mini-trencher" },
          { sku: "" },
        ],
      }),
    });
    expect(await loadParamValues("p4", { contentType: "product", param: "sku" })).toEqual({
      sku: ["mini-trencher", "kubota-u35"],
    });
  });

  test("_meta never becomes a param", async () => {
    installMockPlatform({
      resolvePaths: async () => ({ entries: [{ _meta: { mtime: "x" }, id: "a" }] }),
    });
    expect(await loadParamValues("p4m", { table: "products" })).toEqual({ id: ["a"] });
  });

  test("the document path reaches resolvePaths as page", async () => {
    const requests: unknown[] = [];
    installMockPlatform({
      resolvePaths: async (request) => {
        requests.push(request);
        return { entries: [] };
      },
    });
    await loadParamValues("pages/fr/blog/[slug].json", { contentType: "blog" });
    await loadParamValues(null, { table: "products" });
    expect(requests).toEqual([
      { page: "pages/fr/blog/[slug].json", paths: { contentType: "blog" } },
      { paths: { table: "products" } },
    ]);
  });

  test("core shapes never call resolvePaths", async () => {
    let calls = 0;
    installMockPlatform({
      resolvePaths: async () => {
        calls += 1;
        return { entries: [] };
      },
    });
    await loadParamValues("c1", { values: ["a"] });
    await loadParamValues("c2", [{ id: "a" }]);
    expect(calls).toBe(0);
  });

  test("without resolvePaths an extension source offers nothing", async () => {
    installMockPlatform();
    expect(await loadParamValues("p5", { contentType: "docs" })).toEqual({});
  });

  test("a rejected resolvePaths is not cached, so the next call retries", async () => {
    let calls = 0;
    installMockPlatform({
      resolvePaths: async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error("offline");
        }
        return { entries: [{ id: "a" }] };
      },
    });
    const failed = await loadParamValues("p6", { table: "t" });
    const retried = await loadParamValues("p6", { table: "t" });
    expect(failed).toEqual({});
    expect(retried).toEqual({ id: ["a"] });
  });

  test("$ref shape reads a JSON array via the platform readFile", async () => {
    installMockPlatform(
      {},
      {
        "data/products.json": JSON.stringify([
          { sku: "a-1" },
          { id: "fallback-id" },
          { sku: "b-2" },
        ]),
      },
    );
    const values = await loadParamValues("p7", {
      $ref: "./data/products.json",
      field: "sku",
      param: "sku",
    });
    expect(values).toEqual({ sku: ["a-1", "fallback-id", "b-2"] });
  });

  test("$ref shape tolerates a non-array payload and read failures", async () => {
    installMockPlatform({}, { "data/one.json": JSON.stringify({ not: "array" }) });
    expect(await loadParamValues("p8", { $ref: "./data/one.json", param: "id" })).toEqual({
      id: [],
    });
    // Missing file → the promise rejects internally, is caught, and resolves to {}.
    expect(await loadParamValues("p9", { $ref: "./data/missing.json" })).toEqual({});
  });

  test("results are cached per (documentPath, $paths) and invalidated explicitly", async () => {
    let callCount = 0;
    installMockPlatform({
      resolvePaths: async () => {
        callCount += 1;
        return { entries: [{ id: "only" }] };
      },
    });
    const def = { contentType: "product" };
    await loadParamValues("p10", def);
    await loadParamValues("p10", def);
    expect(callCount).toBe(1);

    invalidateParamValues();
    await loadParamValues("p10", def);
    expect(callCount).toBe(2);
  });

  test("unrecognized shapes resolve to no params", async () => {
    expect(await loadParamValues("p11", {})).toEqual({});
  });
});

describe("loadParamLabels", () => {
  /** A platform whose backend expands `entries` and whose collection resolves to `collection`. */
  function platformWith(entries: PathParams[], collection: JsonValue) {
    let reads = 0;
    installMockPlatform({
      resolveClass: async () => {
        reads += 1;
        return collection;
      },
      resolvePaths: async () => ({ entries }),
    });
    return () => reads;
  }

  test("a content type's values are called by their entries' titles", async () => {
    const reads = platformWith(
      [{ slug: "designing" }, { slug: "tiramisu" }],
      [
        { data: { title: "  Designing for Slowness " }, id: "designing" },
        { data: { Name: "Espresso Tiramisu" }, id: "tiramisu" },
        { data: { title: "" }, id: "untitled" },
        { data: { title: "Duplicate" }, id: "designing" },
        { id: "bare" },
        { data: { title: "No id" } },
      ],
    );
    const def = { contentType: "posts" };
    expect(await loadParamLabels("l1", def)).toEqual({
      slug: { designing: "Designing for Slowness", tiramisu: "Espresso Tiramisu" },
    });
    // The values and the labels are one read.
    expect(await loadParamValues("l1", def)).toEqual({ slug: ["designing", "tiramisu"] });
    expect(reads()).toBe(1);
  });

  test("a value read from another field is still called by its entry's title", async () => {
    platformWith([{ sku: "a-1" }], [{ data: { sku: "a-1", title: "Anvil" }, id: "anvil" }]);
    expect(
      await loadParamLabels("l2", { contentType: "product", field: "sku", param: "sku" }),
    ).toEqual({ sku: { "a-1": "Anvil" } });
  });

  test("an unreadable collection, and every other shape, has no labels", async () => {
    platformWith([{ slug: "a" }], { error: "nope" });
    expect(await loadParamLabels("l3", { contentType: "posts" })).toEqual({ slug: {} });
    expect(await loadParamLabels("l4", { param: "lang", values: ["en", "fr"] })).toEqual({});
    expect(await loadParamLabels("l5", [{ id: "x" }])).toEqual({});
    expect(await loadParamLabels("l6", null)).toEqual({});
    // A blank or non-string content type names no collection to read titles from.
    expect(await loadParamLabels("l6b", { contentType: "" })).toEqual({});
    /* SAFETY: a hand-written document can hold any JSON where the type says string; the read must
       refuse it rather than trust the declared shape. */
    expect(await loadParamLabels("l6c", { contentType: 7 } as never)).toEqual({});
  });

  test("a failing collection read leaves the values called by themselves", async () => {
    installMockPlatform({
      resolveClass: async () => {
        throw new Error("down");
      },
      resolvePaths: async () => ({ entries: [{ slug: "a" }] }),
    });
    expect(await loadParamLabels("l7", { contentType: "posts" })).toEqual({});
    expect(await loadParamValues("l7", { contentType: "posts" })).toEqual({ slug: ["a"] });
  });

  test("the collection's class path comes from the enabled extensions, and none means no labels", async () => {
    const bodies: JsonObject[] = [];
    installMockPlatform({
      resolveClass: async (body) => {
        bodies.push(body);
        return [{ data: { title: "A" }, id: "a" }];
      },
      resolvePaths: async () => ({ entries: [{ slug: "a" }] }),
    });
    await loadParamLabels("l8", { contentType: "posts" });
    expect(bodies[0]?.$src).toBe(CONTENT_COLLECTION_CLASS);
    setExtensions([]);
    try {
      expect(await loadParamLabels("l9", { contentType: "posts" })).toEqual({ slug: {} });
      expect(await loadParamValues("l9", { contentType: "posts" })).toEqual({ slug: ["a"] });
      expect(bodies).toHaveLength(1);
    } finally {
      refreshFormats();
    }
  });
});

// ─── Substitution ─────────────────────────────────────────────────────────────

describe("substitutePreviewParams", () => {
  const paramRef = (name: string) => ({ $ref: `#/$params/${name}` });

  test("replaces $params refs anywhere in the tree without mutating the input doc", () => {
    const doc: JxMutableNode = {
      children: [
        { attributes: { "data-sku": paramRef("sku") }, tagName: "span" },
        { children: [{ tagName: "b", textContent: "x" }], tagName: "div" },
      ],
      state: {
        product: { $prototype: "ContentEntry", contentType: "product", id: paramRef("sku") },
      },
      tagName: "main",
    };

    const out = substitutePreviewParams(doc, { sku: "mini-trencher" });

    expect(stateEntry(out, "product").id).toBe("mini-trencher");
    const [child] = childArray(out);
    expect(child).toMatchObject({ attributes: { "data-sku": "mini-trencher" } });
    // Pure: the input doc (which shares nodes with the tab's source document) keeps its $refs.
    expect(stateEntry(doc, "product").id).toEqual(paramRef("sku"));
  });

  test("writes no $page: injectContext writes it from the route, after the substitution", () => {
    const doc: JxMutableNode = { tagName: "main", title: "Product" };
    const out = substitutePreviewParams(doc, { sku: "b-2" });
    expect(out.state?.$page).toBeUndefined();
    expect(out.title).toBe("Product");
  });

  test("canvasPageRoute: the build's route for the page with its chosen values", () => {
    expect(canvasPageRoute("pages/about.json")).toEqual({
      _pathParams: {},
      sourcePath: "pages/about.json",
      urlPattern: "/about",
    });
    expect(canvasPageRoute("pages/products/[sku].json", { sku: "b-2" })).toEqual({
      _pathParams: { sku: "b-2" },
      sourcePath: "pages/products/[sku].json",
      urlPattern: "/products/b-2",
    });
  });

  test("canvasPageRoute: a catch-all takes the value chosen under its bracket name", () => {
    expect(canvasPageRoute("pages/docs/[...slug].json", { slug: "a/b" }).urlPattern).toBe(
      "/docs/a/b",
    );
  });

  test("canvasPageRoute: a catch-all takes the one value no named segment consumes", () => {
    // The picker keys a catch-all by its `$paths.param`, which need not be the bracket name.
    expect(canvasPageRoute("pages/docs/[...path].json", { rest: "a/b" })).toEqual({
      _pathParams: { rest: "a/b" },
      sourcePath: "pages/docs/[...path].json",
      urlPattern: "/docs/a/b",
    });
  });

  test("canvasPageRoute: a missing value leaves the pattern, and a ./ path is the same page", () => {
    expect(canvasPageRoute("pages/products/[sku].json").urlPattern).toBe("/products/:sku");
    expect(canvasPageRoute("./pages/about.json").sourcePath).toBe("pages/about.json");
  });

  test("leaves refs for params without a chosen value and other $refs untouched", () => {
    const doc: JxMutableNode = {
      state: {
        other: { id: { $ref: "#/$defs/thing" } },
        pricing: { id: paramRef("missing") },
      },
      tagName: "main",
    };
    const out = substitutePreviewParams(doc, { sku: "a" });
    expect(stateEntry(out, "pricing").id).toEqual(paramRef("missing"));
    expect(stateEntry(out, "other").id).toEqual({ $ref: "#/$defs/thing" });
  });

  test("returns the doc unchanged for an empty params map", () => {
    const doc: JxMutableNode = { state: { x: { id: paramRef("sku") } }, tagName: "main" };
    const out = substitutePreviewParams(doc, {});
    expect(out).toBe(doc);
    expect(out.state?.$page).toBeUndefined();
  });
});

// ─── Param-bound state baking ─────────────────────────────────────────────────

describe("paramBoundStateKeys / resolveParamBoundState", () => {
  const paramRef = (name: string) => ({ $ref: `#/$params/${name}` });

  const sourceState = () => ({
    plain: { just: "data" },
    pricing: {
      $prototype: "ContentEntry",
      $src: "@jxsuite/parser/ContentEntry.class.json",
      contentType: "pricing",
      field: "sku",
      id: paramRef("sku"),
    },
    product: {
      $prototype: "ContentEntry",
      $src: "@jxsuite/parser/ContentEntry.class.json",
      contentType: "product",
      field: "sku",
      id: paramRef("sku"),
    },
    unbound: {
      $prototype: "ContentCollection",
      $src: "@jxsuite/parser/ContentCollection.class.json",
      contentType: "product",
    },
  });

  test("detects class-prototype entries that reference a route param", () => {
    expect(paramBoundStateKeys(sourceState())).toEqual(["pricing", "product"]);
    expect(paramBoundStateKeys(null)).toEqual([]);
    expect(paramBoundStateKeys({})).toEqual([]);
  });

  test("bakes resolved values into renderDoc.state via platform.resolveClass", async () => {
    const calls: JsonObject[] = [];
    installMockPlatform({
      resolveClass: async (body) => {
        calls.push(body);
        return { data: { sku: String(body.id) }, id: "resolved" };
      },
    });
    const doc: JxMutableNode = { state: sourceState(), tagName: "main" };
    const keys = paramBoundStateKeys(doc.state);
    const out = substitutePreviewParams(doc, { sku: "a-1" });
    await resolveParamBoundState(out, keys, "http://x/pages/[sku].json");

    expect(out.state?.product).toEqual({ data: { sku: "a-1" }, id: "resolved" });
    expect(out.state?.pricing).toEqual({ data: { sku: "a-1" }, id: "resolved" });
    // Entries without a param binding stay untouched (runtime resolves them as usual).
    expect(stateEntry(out, "unbound").$prototype).toBe("ContentCollection");
    expect(out.state?.plain).toEqual({ just: "data" });
    // The substituted literal id and $base reached the resolver.
    expect(calls.every((c) => c.id === "a-1" && c.$base === "http://x/pages/[sku].json")).toBe(
      true,
    );
  });

  test("a resolution failure leaves the entry for the runtime fallback", async () => {
    installMockPlatform({
      resolveClass: async () => {
        throw new Error("backend down");
      },
    });
    const doc: JxMutableNode = { state: sourceState(), tagName: "main" };
    const keys = paramBoundStateKeys(doc.state);
    const out = substitutePreviewParams(doc, { sku: "a-1" });
    await resolveParamBoundState(out, keys);
    const product = stateEntry(out, "product");
    expect(product.$prototype).toBe("ContentEntry");
    expect(product.id).toBe("a-1");
  });

  test("a backend that does not answer holds the render for a bounded time", async () => {
    installMockPlatform({ resolveClass: () => new Promise<JsonValue>(() => {}) });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const doc: JxMutableNode = { state: sourceState(), tagName: "main" };
      const keys = paramBoundStateKeys(doc.state);
      const out = substitutePreviewParams(doc, { sku: "a-1" });
      await resolveParamBoundState(out, keys, undefined, 5);
      // Left as written, for the runtime's own resolution.
      expect(stateEntry(out, "product").$prototype).toBe("ContentEntry");
      expect(String(warn.mock.calls.at(-1)?.[0])).toContain("no answer for state.");
    } finally {
      warn.mockRestore();
    }
  });

  test("no-ops without keys or a resolveClass-capable platform", async () => {
    installMockPlatform(); // No resolveClass
    const doc: JxMutableNode = { state: sourceState(), tagName: "main" };
    const out = substitutePreviewParams(doc, { sku: "a-1" });
    await resolveParamBoundState(out, ["product"]);
    expect(stateEntry(out, "product").id).toBe("a-1");
  });
});

// ─── Paged routes ─────────────────────────────────────────────────────────────

describe("paged $paths", () => {
  const paginate = { paginate: { $ref: "#/state/posts" }, pageSize: 2 };
  const posts = [1, 2, 3, 4, 5];

  test("offers one page number per pageSize items of the page's own list", async () => {
    const values = await loadParamValues("pages/blog/[page].json", paginate, {
      state: { posts },
    });
    expect(values).toEqual({ page: ["1", "2", "3"] });
  });

  test("an empty list still has page 1", async () => {
    const values = await loadParamValues("pages/blog/[...page].json", paginate, {
      state: { posts: [] },
    });
    expect(values).toEqual({ page: ["1"] });
  });

  test("a list is resolved through its class, found as the build finds it", async () => {
    const calls: JsonObject[] = [];
    installMockPlatform({
      resolveClass: async (body) => {
        calls.push(body);
        return posts;
      },
    });
    const values = await loadParamValues("pages/blog/[page].json", paginate, {
      docBase: "http://x/pages/blog/[page].json",
      imports: { Feed: "./Feed.class.json" },
      state: { posts: { $prototype: "Feed", limit: 3 } },
    });
    expect(values).toEqual({ page: ["1", "2", "3"] });
    expect(calls).toEqual([
      {
        $base: "http://x/pages/blog/[page].json",
        $prototype: "Feed",
        $src: "./Feed.class.json",
        limit: 3,
      },
    ]);
  });

  test("a malformed source, a missing entry or a wrong parameter count offers nothing", async () => {
    expect(await loadParamValues("pages/[page].json", { paginate: {}, pageSize: 2 })).toEqual({});
    expect(await loadParamValues("pages/[page].json", paginate, { state: {} })).toEqual({});
    expect(await loadParamValues("pages/[a]/[b].json", paginate, { state: { posts } })).toEqual({});
    expect(await loadParamValues("pages/static.json", paginate, { state: { posts } })).toEqual({});
  });

  test("a different list is a different cache entry", async () => {
    expect(await loadParamValues("pages/[page].json", paginate, { state: { posts } })).toEqual({
      page: ["1", "2", "3"],
    });
    expect(await loadParamValues("pages/[page].json", paginate, { state: { posts: [1] } })).toEqual(
      { page: ["1"] },
    );
  });

  test("each fills the other parameter and the page number starts at 1", async () => {
    const values = await loadParamValues(
      "pages/tags/[tag]/[...page].json",
      { ...paginate, each: { param: "tag", values: ["a", "b"] } },
      { state: { posts } },
    );
    expect(values).toEqual({ page: ["1"], tag: ["a", "b"] });
    // The default names of each shape are read without resolving the source.
    installMockPlatform({ resolvePaths: async () => ({ entries: [] }) });
    expect(
      await loadParamValues(
        "pages/[slug]/[page].json",
        { ...paginate, each: { contentType: "post" } },
        { state: { posts } },
      ),
    ).toEqual({ page: ["1"] });
    const none = await loadParamValues(
      "pages/[x]/[y]/[page].json",
      { ...paginate, each: [{ x: "1", y: "2" }] },
      { state: { posts } },
    );
    expect(none).toEqual({ page: ["1"], x: ["1"], y: ["2"] });
  });

  test("each with a fill that leaves two parameters offers nothing", async () => {
    const values = await loadParamValues(
      "pages/[a]/[b]/[c].json",
      { ...paginate, each: { values: ["a"] } },
      { state: { posts } },
    );
    expect(values).toEqual({});
  });
});

describe("resolveStateEntry", () => {
  test("a literal array is itself; anything else but a class is null", async () => {
    expect(await resolveStateEntry([1])).toEqual([1]);
    expect(await resolveStateEntry("x")).toBeNull();
    expect(await resolveStateEntry({ a: 1 })).toBeNull();
  });

  test("a class no one declares is null and never reaches the backend", async () => {
    let called = false;
    installMockPlatform({
      resolveClass: async () => {
        called = true;
        return [];
      },
    });
    expect(await resolveStateEntry({ $prototype: "Nowhere" })).toBeNull();
    expect(called).toBe(false);
  });

  test("an own $src is kept, and a platform without resolveClass fetches the dev proxy", async () => {
    installMockPlatform();
    const bodies: string[] = [];
    const original = globalThis.fetch;
    let status = 200;
    // Keeping Bun's `preconnect` makes the stub a whole `fetch`.
    globalThis.fetch = Object.assign(
      (_url: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return Promise.resolve(Response.json([1, 2], { status }));
      },
      { preconnect: original.preconnect },
    );
    try {
      expect(await resolveStateEntry({ $prototype: "Feed", $src: "./F.class.json" })).toEqual([
        1, 2,
      ]);
      expect(JSON.parse(bodies[0] ?? "{}").$src).toBe("./F.class.json");
      status = 500;
      await expect(
        resolveStateEntry({ $prototype: "Feed", $src: "./F.class.json" }),
      ).rejects.toThrow("Class resolution failed: 500");
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("applyPreviewPage", () => {
  const paginate = { paginate: { $ref: "#/state/posts" }, pageSize: 2 };
  const doc = (): JxMutableNode => ({
    state: { $page: { url: "/blog/:page" }, posts: [1, 2, 3, 4, 5] },
    tagName: "main",
  });

  test("cuts the list to the chosen page and puts the pager on $page", async () => {
    const out = doc();
    await applyPreviewPage(out, paginate, { page: "2" }, "pages/blog/[page].json");
    expect(out.state?.posts).toEqual([3, 4]);
    const $page = stateEntry(out, "$page");
    expect($page.pagination).toMatchObject({
      first: "/blog/1",
      next: "/blog/3",
      number: 2,
      pageCount: 3,
      prev: "/blog/1",
    });
    expect($page.url).toBe("/blog/:page");
  });

  test("clamps the page, reads a non-number as page 1 and makes $page when absent", async () => {
    const high: JxMutableNode = { state: { posts: [1, 2, 3] }, tagName: "main" };
    await applyPreviewPage(high, paginate, { page: "99" }, "pages/blog/[...page].json");
    expect(high.state?.posts).toEqual([3]);
    expect(stateEntry({ state: { p: stateEntry(high, "$page") } }, "p").pagination).toBeDefined();
    const odd = doc();
    await applyPreviewPage(odd, paginate, { page: "x" }, "pages/blog/[page].json");
    expect(odd.state?.posts).toEqual([1, 2]);
  });

  test("never writes into the state object it was handed", async () => {
    const state = { $page: { url: "/blog/:page" }, posts: [1, 2, 3, 4, 5] };
    const out: JxMutableNode = { state, tagName: "main" };
    await applyPreviewPage(out, paginate, { page: "2" }, "pages/blog/[page].json");
    expect(out.state).not.toBe(state);
    expect(state.posts).toEqual([1, 2, 3, 4, 5]);
    expect(state).not.toHaveProperty("$page.pagination");
  });

  test("with no chosen page, the first page is cut and its pager set", async () => {
    const out = doc();
    await applyPreviewPage(out, paginate, {}, "pages/blog/[page].json");
    expect(out.state?.posts).toEqual([1, 2]);
    expect(stateEntry(out, "$page").pagination).toMatchObject({ number: 1, prev: null });
  });

  test("resolves a class entry through the backend before cutting", async () => {
    installMockPlatform({ resolveClass: async () => [9, 8, 7] });
    const out: JxMutableNode = {
      imports: { Feed: "./Feed.class.json" },
      state: { posts: { $prototype: "Feed" } },
      tagName: "main",
    };
    await applyPreviewPage(out, paginate, { page: "2" }, "pages/blog/[page].json", "http://x/");
    expect(out.state?.posts).toEqual([7]);
  });

  test("a failed or non-array resolution leaves the entry alone", async () => {
    const { warn } = console;
    console.warn = () => {};
    try {
      installMockPlatform({
        resolveClass: async () => {
          throw new Error("down");
        },
      });
      const out: JxMutableNode = {
        state: { posts: { $prototype: "ContentCollection", contentType: "post" } },
        tagName: "main",
      };
      await applyPreviewPage(out, paginate, { page: "1" }, "pages/blog/[page].json");
      expect(stateEntry(out, "posts").contentType).toBe("post");
      installMockPlatform({ resolveClass: async () => ({ not: "array" }) });
      await applyPreviewPage(out, paginate, { page: "1" }, "pages/blog/[page].json");
      expect(stateEntry(out, "posts").contentType).toBe("post");
    } finally {
      console.warn = warn;
    }
  });

  test("is a no-op for other shapes, bad sources, missing entries and wrong parameter counts", async () => {
    const check = async (paths: Parameters<typeof applyPreviewPage>[1], path: string) => {
      const out = doc();
      await applyPreviewPage(out, paths, { page: "2" }, path);
      expect(out.state?.posts).toEqual([1, 2, 3, 4, 5]);
    };
    await check(null, "pages/blog/[page].json");
    await check({ values: ["a"] }, "pages/blog/[page].json");
    await check({ paginate: {}, pageSize: 2 }, "pages/blog/[page].json");
    await check(paginate, "pages/blog/index.json");
    await check({ paginate: { $ref: "#/state/nope" }, pageSize: 2 }, "pages/blog/[page].json");
    const empty: JxMutableNode = { tagName: "main" };
    await applyPreviewPage(empty, paginate, { page: "2" }, "pages/blog/[page].json");
    expect(empty.state).toBeUndefined();
  });

  test("with each, the page parameter is the one each leaves", async () => {
    const out: JxMutableNode = { state: { posts: [1, 2, 3, 4] }, tagName: "main" };
    await applyPreviewPage(
      out,
      { ...paginate, each: { param: "tag", values: ["a"] } },
      { page: "2", tag: "a" },
      "pages/tags/[tag]/[page].json",
    );
    expect(out.state?.posts).toEqual([3, 4]);
  });
});
