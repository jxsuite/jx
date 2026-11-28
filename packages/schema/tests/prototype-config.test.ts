/**
 * A built-in prototype's own configuration, validated through the generated `schema.json`: a name
 * only one prototype reads is bound to it by an `if`/`then`, so it constrains no other class.
 */
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { isJsonObject } from "../src/guards";
import type { JsonValue } from "../types";

const parsed: JsonValue = JSON.parse(readFileSync(join(import.meta.dir, "../schema.json"), "utf8"));
if (!isJsonObject(parsed)) {
  throw new Error("schema.json must hold a JSON Schema object");
}
const compiled = new Ajv2020({ allErrors: true, strict: false, validateFormats: false }).compile(
  parsed,
);

/** Validate one state entry, returning the instance paths of its errors. */
function errorsFor(entry: JsonValue): string[] {
  compiled({ state: { r: entry }, tagName: "div" });
  return (compiled.errors ?? []).map((e) => e.instancePath);
}

const valid = (entry: JsonValue) => compiled({ state: { r: entry }, tagName: "div" }) === true;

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
    expect(errorsFor({ $prototype: "Request", urlParams: { id: { a: 1 } } })).toContain(
      "/state/r/urlParams/id",
    );
    expect(errorsFor({ $prototype: "Request", urlParams: { t: [{}] } })).toContain(
      "/state/r/urlParams/t/0",
    );
    expect(errorsFor({ $prototype: "Request", urlParams: "id=1" })).toContain("/state/r/urlParams");
  });

  test("urlParams binds only Request", () => {
    expect(valid({ $prototype: "URLSearchParams", urlParams: "x" })).toBe(true);
    expect(valid({ $prototype: "MyClass", $src: "./m.js", urlParams: 3 })).toBe(true);
  });
});
