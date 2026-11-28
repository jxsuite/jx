import { describe, expect, test } from "bun:test";
import Ajv2020 from "ajv/dist/2020";
import { staticStyleObjectSchema } from "../defs";
import type { JsonObject } from "../types";
import { generateProjectCoreSchema, generateProjectSchema } from "../src/schema";

/* A project's `style` block becomes the site stylesheet before any state exists (spec.md §9.3),
   so the project schema refuses a `${…}` template and a `{ $ref }` anywhere inside it. */
const validate = new Ajv2020({ strict: false }).compile(generateProjectSchema());
const accepts = (style: JsonObject) => validate({ style }) === true;

describe("the project style block is static", () => {
  test.each([
    ["a string", { color: "red" }],
    ["a number", { "--n": 1 }],
    ["a nested block", { ".card": { color: "red", ":hover": { color: "blue" } } }],
    ["a description", { $description: "why", color: "red" }],
    ["a top-level @font-face block", { "@font-face": { fontFamily: "X", src: "url(x.woff2)" } }],
    ["a @font-face array inside a block", { ".card": { "@font-face": [{ fontFamily: "X" }] } }],
    ["a dollar sign that opens no template", { content: "'$'" }],
  ])("accepts %s", (_name, style) => {
    expect(accepts(style)).toBe(true);
  });

  test.each([
    ["a top-level template", { color: "${state.c}" }],
    ["a custom property template", { "--tint": "${state.t}" }],
    ["a template in a selector block", { ".card": { color: "${state.c}" } }],
    ["a template in a scheme block", { "@--dark": { color: "${state.c}" } }],
    ["a template in a top-level @font-face block", { "@font-face": { fontFamily: "${a}" } }],
    ["a template in an @font-face array entry", { ".card": { "@font-face": [{ src: "${a}" }] } }],
    ["a top-level $ref", { color: { $ref: "#/state/c" } }],
    ["a $ref in a selector block", { ".card": { color: { $ref: "#/state/c" } } }],
    ["a $ref in a breakpoint", { "@--md": { color: { $ref: "#/state/c" } } }],
  ])("refuses %s", (_name, style) => {
    expect(accepts(style)).toBe(false);
  });

  test("both project generators use the static def", () => {
    expect(generateProjectCoreSchema().$defs.StyleObject).toBe(staticStyleObjectSchema);
    expect(generateProjectSchema().$defs.StyleObject).toBe(staticStyleObjectSchema);
  });
});
