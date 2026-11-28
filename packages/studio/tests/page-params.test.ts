/**
 * Page-params tests: dynamic route-param parsing, $paths value enumeration (all four shapes from
 * the compiler's resolvePathEntries), and preview substitution ($ref → literal + state.$page).
 */
import { installMockPlatform } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import { refreshFormats, setExtensions } from "../src/format/format-host";
import {
  documentUrlPattern,
  dynamicRouteParams,
  invalidateParamValues,
  loadParamLabels,
  loadParamValues,
  pagePathsDef,
  paramBoundStateKeys,
  resolveParamBoundState,
  substitutePreviewParams,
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

  test("the collection's class path comes from the extensions payload when present", async () => {
    const bodies: JsonObject[] = [];
    installMockPlatform({
      resolveClass: async (body) => {
        bodies.push(body);
        return [];
      },
      resolvePaths: async () => ({ entries: [] }),
    });
    setExtensions([
      {
        classes: [
          { name: "Markdown", path: "/ext/markdown.class.json" },
          { name: "ContentCollection", path: "/ext/cc.class.json" },
        ],
        contributions: [],
        name: "p",
        specifier: "@jxsuite/parser",
      },
    ]);
    try {
      await loadParamLabels("l8", { contentType: "posts" });
      expect(bodies[0]?.$src).toBe("/ext/cc.class.json");
    } finally {
      refreshFormats();
    }
    await loadParamLabels("l9", { contentType: "posts" });
    expect(bodies[1]?.$src).toBe("@jxsuite/parser/ContentCollection.class.json");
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

    const out = substitutePreviewParams(doc, { sku: "mini-trencher" }, "pages/products/[sku].json");

    expect(stateEntry(out, "product").id).toBe("mini-trencher");
    const [child] = childArray(out);
    expect(child).toMatchObject({ attributes: { "data-sku": "mini-trencher" } });
    // Pure: the input doc (which shares nodes with the tab's source document) keeps its $refs.
    expect(stateEntry(doc, "product").id).toEqual(paramRef("sku"));
  });

  test("injects state.$page mirroring the compiler's context injection", () => {
    const doc: JxMutableNode = { tagName: "main", title: "Product" };
    const out = substitutePreviewParams(doc, { sku: "b-2" }, "pages/products/[sku].json");
    expect(out.state?.$page).toEqual({
      params: { sku: "b-2" },
      title: "Product",
      url: "/products/:sku",
    });
  });

  test("leaves refs for params without a chosen value and other $refs untouched", () => {
    const doc: JxMutableNode = {
      state: {
        other: { id: { $ref: "#/$defs/thing" } },
        pricing: { id: paramRef("missing") },
      },
      tagName: "main",
    };
    const out = substitutePreviewParams(doc, { sku: "a" }, "pages/[sku].json");
    expect(stateEntry(out, "pricing").id).toEqual(paramRef("missing"));
    expect(stateEntry(out, "other").id).toEqual({ $ref: "#/$defs/thing" });
  });

  test("returns the doc unchanged for an empty params map", () => {
    const doc: JxMutableNode = { state: { x: { id: paramRef("sku") } }, tagName: "main" };
    const out = substitutePreviewParams(doc, {}, "pages/[sku].json");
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
    const out = substitutePreviewParams(doc, { sku: "a-1" }, "pages/[sku].json");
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
    const out = substitutePreviewParams(doc, { sku: "a-1" }, "pages/[sku].json");
    await resolveParamBoundState(out, keys);
    const product = stateEntry(out, "product");
    expect(product.$prototype).toBe("ContentEntry");
    expect(product.id).toBe("a-1");
  });

  test("no-ops without keys or a resolveClass-capable platform", async () => {
    installMockPlatform(); // No resolveClass
    const doc: JxMutableNode = { state: sourceState(), tagName: "main" };
    const out = substitutePreviewParams(doc, { sku: "a-1" }, "pages/[sku].json");
    await resolveParamBoundState(out, ["product"]);
    expect(stateEntry(out, "product").id).toBe("a-1");
  });
});
