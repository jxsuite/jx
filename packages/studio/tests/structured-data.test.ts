/**
 * Structured data — the Schema.org form's pure half (site-architecture.md §8.6).
 *
 * Everything here is over a `$head` array: what counts as a JSON-LD entry, which block the form
 * edits, what it keeps and names, how writes avoid touching their input, and which warnings the
 * edited block earns.
 */
import { describe, expect, test } from "bun:test";
import {
  STRUCTURED_DATA_TYPES,
  inheritedStructuredData,
  isStructuredDataEntry,
  readStructuredData,
  setStructuredType,
  setStructuredValue,
  structuredDataType,
  structuredDataWarnings,
  structuredLabel,
} from "../src/panels/structured-data";
import { isNonNullObject } from "@jxsuite/schema/guards";
import type { JsonValue, JxHeadEntry, JxMutableNode } from "@jxsuite/schema/types";

/* SAFETY: a top-level JSON-LD array is authored in a file even though `JxHeadEntry` types an
   object or text; the form must step over it, so the tests need to build one. */
const ld = (textContent: JsonValue): JxHeadEntry =>
  ({
    attributes: { type: "application/ld+json" },
    tagName: "script",
    textContent,
  }) as JxHeadEntry;

const doc = (head: JxHeadEntry[] = []): JxMutableNode => ({ $head: head, tagName: "div" });

/** Deep-freeze an entry and its `textContent`, as a reactive proxy would refuse structuredClone. */
function freeze<T>(value: T): T {
  if (isNonNullObject(value)) {
    for (const child of Object.values(value)) {
      freeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

describe("the type table", () => {
  test("the type table is well formed", () => {
    expect(STRUCTURED_DATA_TYPES.map((t) => t.type)).toEqual([
      "Article",
      "BlogPosting",
      "NewsArticle",
      "Event",
      "LocalBusiness",
      "Organization",
      "Person",
      "Product",
    ]);
    const kinds = new Set(["text", "multiline", "url", "date", "media", "choice"]);
    for (const type of STRUCTURED_DATA_TYPES) {
      expect(type.label).not.toBe("");
      const paths = new Set(type.properties.map((p) => p.path));
      for (const property of type.properties) {
        expect(kinds.has(property.kind)).toBe(true);
        if (property.kind === "choice") {
          expect(property.options!.length).toBeGreaterThan(1);
        }
        const parts = property.path.split(".");
        for (let i = 1; i < parts.length; i++) {
          expect(type.objects[parts.slice(0, i).join(".")]).toBeDefined();
        }
      }
      for (const required of type.requirements.required) {
        const known = paths.has(required) || [...paths].some((p) => p.startsWith(`${required}.`));
        expect(known).toBe(true);
        expect(type.requirements.source).toStartWith("https://");
        expect(type.requirements.read).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    }
    expect(structuredDataType("BlogPosting")!.properties).toEqual(
      structuredDataType("Article")!.properties,
    );
    expect(structuredDataType("Nope")).toBeUndefined();
  });
});

describe("reading", () => {
  test("only attributes.type makes an entry JSON-LD", () => {
    expect(isStructuredDataEntry(ld({}))).toBe(true);
    expect(
      isStructuredDataEntry({
        attributes: { type: " Application/LD+JSON " },
        tagName: "script",
      }),
    ).toBe(true);
    expect(isStructuredDataEntry({ tagName: "script", type: "application/ld+json" })).toBe(false);
    expect(isStructuredDataEntry({ attributes: { type: "module" }, tagName: "script" })).toBe(
      false,
    );
    expect(isStructuredDataEntry({ attributes: { type: true }, tagName: "script" })).toBe(false);
    expect(isStructuredDataEntry({ tagName: "script" })).toBe(false);
    expect(isStructuredDataEntry(null)).toBe(false);
  });

  test("the first block of an offered type is edited, the rest are named", () => {
    const read = readStructuredData([
      ld({ "@type": "BreadcrumbList" }),
      ld({ "@type": "Article", headline: "Hi" }),
      ld({ "@type": "Event" }),
      { attributes: { content: "x", name: "a" }, tagName: "meta" },
    ]);
    expect(read.index).toBe(1);
    expect(read.type).toBe("Article");
    expect(read.values.headline).toBe("Hi");
    expect(read.values.datePublished).toBe("");
    expect(read.others).toEqual(["BreadcrumbList", "a second Event block"]);
  });

  test("what the form cannot model is kept and listed", () => {
    const read = readStructuredData([
      ld({
        "@context": "https://schema.org",
        "@id": "#a",
        "@type": "Article",
        author: [{ name: "x" }],
        headline: "H",
        publisher: { "@type": "Organization", name: "P", sameAs: "https://x" },
        sameAs: ["a"],
      }),
      ld({ "@graph": [{ "@type": "WebSite" }, { "@type": "Organization" }] }),
      ld([{ "@type": "Thing" }]),
      ld("{ not parsed"),
    ]);
    expect(read.blocked).toEqual(["author.name", "author.url"]);
    expect(read.kept).toEqual(["author", "@id", "publisher.sameAs", "sameAs"]);
    expect(read.values["publisher.name"]).toBe("P");
    expect(read.others).toEqual(["@graph: WebSite, Organization", "Thing", "JSON-LD text"]);
  });

  test("a leaf authored as an object blocks that row and a string parent blocks its children", () => {
    const read = readStructuredData([
      ld({ "@type": "Product", image: { "@type": "ImageObject", url: "/a.png" }, offers: "free" }),
    ]);
    expect(read.blocked).toEqual([
      "image",
      "offers.price",
      "offers.priceCurrency",
      "offers.availability",
      "offers.url",
    ]);
    expect(read.kept).toEqual(["image", "offers"]);
  });

  test("an authored number reads as text, and a null is empty", () => {
    const read = readStructuredData([
      ld({ "@type": "Product", name: null, offers: { price: 10 } }),
    ]);
    expect(read.values["offers.price"]).toBe("10");
    expect(read.values.name).toBe("");
  });

  test("a head with no block reads empty, and null slots are stepped over", () => {
    const read = readStructuredData([null, undefined, ld({ "@type": "Nope" })]);
    expect(read).toEqual({
      blocked: [],
      index: null,
      kept: [],
      others: ["Nope"],
      type: "",
      values: {},
    });
  });

  test("structuredLabel names a type array, a graph, a top-level array and text", () => {
    expect(structuredLabel(ld({ "@type": ["Article", "BlogPosting"] }))).toBe(
      "Article, BlogPosting",
    );
    expect(
      structuredLabel(ld({ "@graph": [{ "@type": "A" }, { name: "x" }, { "@type": "B" }] })),
    ).toBe("A, B");
    expect(structuredLabel(ld([{ "@type": "A" }]))).toBe("A");
    expect(structuredLabel(ld("text"))).toBe("JSON-LD");
    expect(structuredLabel(ld({ name: "no type" }))).toBe("JSON-LD");
    expect(structuredLabel(ld({ "@type": 5 }))).toBe("JSON-LD");
    expect(structuredLabel(ld(["x"]))).toBe("JSON-LD");
    expect(structuredLabel(null)).toBe("JSON-LD");
  });
});

describe("writing", () => {
  test("choosing a type appends one entry in the attributes shape", () => {
    const d = doc();
    setStructuredType(d, "BlogPosting");
    expect(d.$head).toEqual([
      {
        attributes: { type: "application/ld+json" },
        tagName: "script",
        textContent: { "@context": "https://schema.org", "@type": "BlogPosting" },
      },
    ]);
    const bare: JxMutableNode = { tagName: "div" };
    setStructuredType(bare, "Person");
    expect(bare.$head).toHaveLength(1);
  });

  test("a type change keeps every property; None removes only the edited block", () => {
    const other = ld({ "@type": "BreadcrumbList" });
    const d = doc([other, ld({ "@type": "Article", headline: "H", sameAs: "x" })]);
    setStructuredType(d, "NewsArticle");
    expect(d.$head![1]!.textContent).toEqual({
      "@type": "NewsArticle",
      headline: "H",
      sameAs: "x",
    });
    setStructuredType(d, "");
    expect(d.$head).toEqual([other]);
    setStructuredType(d, "");
    expect(d.$head).toEqual([other]);
    const bare: JxMutableNode = { tagName: "div" };
    setStructuredType(bare, "");
    expect(bare.$head).toBeUndefined();
  });

  test("nested objects are created with their type and pruned when emptied", () => {
    const d = doc([ld({ "@context": "https://schema.org", "@type": "Event" })]);
    setStructuredValue(d, "location.address.postalCode", "97201");
    expect(d.$head![0]!.textContent).toEqual({
      "@context": "https://schema.org",
      "@type": "Event",
      location: { "@type": "Place", address: { "@type": "PostalAddress", postalCode: "97201" } },
    });
    setStructuredValue(d, "location.address.postalCode", "");
    expect(d.$head![0]!.textContent).toEqual({
      "@context": "https://schema.org",
      "@type": "Event",
    });
    // Clearing a leaf whose parent was never there creates nothing.
    setStructuredValue(d, "offers.price", "");
    expect(d.$head![0]!.textContent).toEqual({
      "@context": "https://schema.org",
      "@type": "Event",
    });
  });

  test("an authored nested @type is kept", () => {
    const d = doc([ld({ "@type": "Article", author: { "@type": "Organization" } })]);
    setStructuredValue(d, "author.name", "Acme");
    expect(d.$head![0]!.textContent).toEqual({
      "@type": "Article",
      author: { "@type": "Organization", name: "Acme" },
    });
  });

  test("writes never touch the input", () => {
    const entry = freeze(ld({ "@type": "Article", author: { name: "A" }, headline: "H" }));
    const d = doc([entry]);
    setStructuredValue(d, "author.name", "B");
    setStructuredType(d, "BlogPosting");
    expect(d.$head![0]).not.toBe(entry);
    expect(entry.textContent).toEqual({ "@type": "Article", author: { name: "A" }, headline: "H" });
    expect(d.$head![0]!.textContent).toEqual({
      "@type": "BlogPosting",
      author: { name: "B" },
      headline: "H",
    });
  });

  test("template strings are written verbatim", () => {
    const d = doc([ld({ "@type": "Article" })]);
    setStructuredValue(d, "headline", "${state.post.data.title}");
    expect(d.$head![0]!.textContent).toEqual({
      "@type": "Article",
      headline: "${state.post.data.title}",
    });
  });

  test("refusals throw RangeError, and a missing block is a no-op", () => {
    const d = doc([ld({ "@type": "Article", author: ["x"] })]);
    expect(() => setStructuredType(d, "Recipe")).toThrow(RangeError);
    expect(() => setStructuredValue(d, "sku", "1")).toThrow(RangeError);
    expect(() => setStructuredValue(d, "author.name", "1")).toThrow(RangeError);
    const empty = doc();
    setStructuredValue(empty, "headline", "x");
    setStructuredValue(empty, "headline", "");
    expect(empty.$head).toEqual([]);
    const bare: JxMutableNode = { tagName: "div" };
    setStructuredValue(bare, "headline", "x");
    expect(bare.$head).toBeUndefined();
  });
});

describe("warnings and inheritance", () => {
  test("invalid JSON text warns once; text holding a template does not", () => {
    const warnings = structuredDataWarnings([ld("{"), ld("[")]);
    expect(warnings.map((w) => w.id)).toEqual(["structured-data-invalid"]);
    expect(warnings[0]!.field).toBe("ld+json");
    expect(structuredDataWarnings([ld('{"a": "${state.x}"')])).toEqual([]);
    expect(structuredDataWarnings([ld('{"@type":"Thing"}'), ld({ "@type": "Thing" })])).toEqual([]);
    expect(
      structuredDataWarnings([
        { attributes: { type: "module" }, tagName: "script", textContent: "{" },
      ]),
    ).toEqual([]);
  });

  test("each required path warns when empty and not when set or templated", () => {
    const warnings = structuredDataWarnings([
      ld({ "@type": "Event", location: { "@type": "Place" }, name: " " }),
    ]);
    expect(warnings.map((w) => w.id)).toEqual([
      "structured-data-name-missing",
      "structured-data-startDate-missing",
      "structured-data-location-missing",
    ]);
    expect(warnings[1]!.field).toBe("Event.startDate");
    expect(warnings[1]!.message).toBe(
      "Event structured data has no start date, which Google requires.",
    );
    expect(
      structuredDataWarnings([
        ld({
          "@type": "Event",
          location: { name: "Hall" },
          name: "Fair",
          startDate: "${state.when}",
        }),
      ]),
    ).toEqual([]);
    expect(structuredDataWarnings([ld({ "@type": "Article" })])).toEqual([]);
    expect(
      structuredDataWarnings([ld({ "@type": "Product", name: null })]).map((w) => w.id),
    ).toEqual(["structured-data-name-missing"]);
  });

  test("inheritedStructuredData names the donor", () => {
    const inherited = inheritedStructuredData({
      layouts: [
        { entries: [ld({ "@type": "WebSite" })], name: "Blog Post" },
        { entries: [ld("text")], name: null },
      ],
      page: [ld({ "@type": "Article" })],
      site: [
        ld({ "@type": "Organization" }),
        { attributes: { content: "x", name: "a" }, tagName: "meta" },
      ],
    });
    expect(inherited).toEqual([
      { donor: "Site head", label: "Organization" },
      { donor: "Blog Post", label: "WebSite" },
      { donor: "the layout", label: "JSON-LD text" },
    ]);
  });
});
