/**
 * `ExternalClassDef` declares the properties that one built-in alone reads (`Request` `urlParams`,
 * FormData `fields`, Blob `parts` and `type`) under an `if`/`then` on `$prototype`, so they bind
 * only that prototype. Compiled once at module scope: a per-call compile times the suite out.
 */
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, test } from "bun:test";

import { generateSchema } from "../src/schema";
import type { JsonValue } from "../types";

const compiled = new Ajv2020({ allErrors: true, strict: false, validateFormats: false }).compile(
  await generateSchema(),
);

function check(state: Record<string, JsonValue>) {
  const ok = compiled({ state, tagName: "div" });
  const errors = (compiled.errors ?? []).map((e) => ({
    instancePath: e.instancePath,
    keyword: e.keyword,
  }));
  return { errors, ok };
}

const paths = (state: Record<string, JsonValue>) => check(state).errors.map((e) => e.instancePath);

/** Validate one state entry, returning whether it passes. */
const valid = (entry: JsonValue) => check({ r: entry }).ok;

describe("FormData fields", () => {
  test("FormData fields: text, number and boolean values validate", () => {
    const r = check({
      fd: { $prototype: "FormData", fields: { age: 3, name: "Alice", subscribed: true } },
    });
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
  });

  test("FormData fields: a null, object, reference or list value is refused at its own path", () => {
    for (const value of [null, { first: "A" }, { $ref: "#/state/name" }, ["a", "b"]]) {
      const p = paths({ fd: { $prototype: "FormData", fields: { k: value } } });
      expect(p).toContain("/state/fd/fields/k");
    }
  });

  test("FormData fields must be an object", () => {
    for (const value of [["name"], "name"]) {
      expect(paths({ fd: { $prototype: "FormData", fields: value } })).toContain(
        "/state/fd/fields",
      );
    }
  });
});

describe("Blob parts and type", () => {
  test("Blob: text parts and a string type validate", () => {
    expect(
      check({ b: { $prototype: "Blob", parts: ["hello", " world"], type: "text/markdown" } }).ok,
    ).toBe(true);
    expect(check({ b: { $prototype: "Blob" } }).ok).toBe(true);
  });

  test("Blob: non-text parts or a non-string type is refused", () => {
    expect(paths({ b: { $prototype: "Blob", parts: "hello" } })).toContain("/state/b/parts");
    expect(paths({ b: { $prototype: "Blob", parts: [1] } })).toContain("/state/b/parts/0");
    expect(paths({ b: { $prototype: "Blob", type: 3 } })).toContain("/state/b/type");
  });
});

describe("Request urlParams", () => {
  test("a map of literals, references, templates and scalar arrays validates", () => {
    expect(
      valid({
        $prototype: "Request",
        url: "/a",
        urlParams: {
          id: { $ref: "#/state/userId" },
          n: null,
          q: "${state.q}",
          sort: "date",
          tag: ["a", 1, true],
        },
      }),
    ).toBe(true);
  });

  test("a whole reference validates", () => {
    expect(valid({ $prototype: "Request", url: "/a", urlParams: { $ref: "#/state/f" } })).toBe(
      true,
    );
  });

  test("a nested object value, an array of objects or a non-object is refused at its path", () => {
    expect(paths({ r: { $prototype: "Request", urlParams: { id: { a: 1 } } } })).toContain(
      "/state/r/urlParams/id",
    );
    expect(paths({ r: { $prototype: "Request", urlParams: { t: [{}] } } })).toContain(
      "/state/r/urlParams/t/0",
    );
    expect(paths({ r: { $prototype: "Request", urlParams: "id=1" } })).toContain(
      "/state/r/urlParams",
    );
  });

  test("urlParams binds only Request", () => {
    expect(valid({ $prototype: "URLSearchParams", urlParams: "x" })).toBe(true);
    expect(valid({ $prototype: "MyClass", $src: "./m.js", urlParams: 3 })).toBe(true);
  });
});

describe("scope of the declarations", () => {
  test("the declarations bind only their own prototype", () => {
    expect(
      check({
        u: { $prototype: "URLSearchParams", fields: "title,date", parts: 1, type: 2 },
      }).ok,
    ).toBe(true);
    expect(
      check({
        g: {
          $prototype: "Gallery",
          $src: "./gallery.js",
          fields: ["title"],
          parts: 3,
          type: { kind: "grid" },
        },
      }).ok,
    ).toBe(true);
  });

  test("a typed entry still matches TypedStateDef alone", () => {
    for (const entry of [
      { default: "", type: "string" },
      { default: {}, type: { $ref: "#/$defs/Point" } },
      { $prototype: "Blob", default: "", type: "text/plain" },
    ]) {
      const r = check({ v: entry });
      expect(r.errors.filter((e) => e.keyword === "oneOf")).toEqual([]);
    }
  });

  test("a declaration never fires on an entry with no prototype", () => {
    const r = check({ v: { default: 0, type: 3 } });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.keyword === "if")).toBe(false);
  });
});

describe("a server Request", () => {
  const quote = {
    $prototype: "Request",
    arguments: { zip: { $ref: "#/state/zip" } },
    encoding: "form",
    pick: "/data/0",
    steps: { token: { cache: 300, method: "POST", url: "https://api.example.com/oauth" } },
    timing: "server",
    url: "https://api.example.com/quote",
  };

  test("validates with steps, a pick and form encoding", () => {
    expect(check({ quote })).toEqual({ errors: [], ok: true });
  });

  test("refuses a relative url, a pick that is no pointer, and a step without a url", () => {
    expect(paths({ quote: { ...quote, url: "/api/quote" } })).toContain("/state/quote/url");
    expect(paths({ quote: { ...quote, pick: "data" } })).toContain("/state/quote/pick");
    expect(paths({ quote: { ...quote, steps: { token: { cache: 0 } } } })).toContain(
      "/state/quote/steps/token",
    );
  });

  test("binds only a Request at server timing: a client Request keeps a relative url", () => {
    expect(check({ feed: { $prototype: "Request", url: "/api/feed" } }).ok).toBe(true);
  });
});
