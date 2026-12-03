import { describe, expect, test } from "bun:test";

import type { JsonObject } from "../types";

const { validateDocument } = await import("../src/schema");

const list = { $ref: "#/state/list" };
const push = { operator: "push", target: list, value: 1 };
const doc = (state: JsonObject) => ({ state: { list: [], ...state }, tagName: "div" });

describe("an operand holds only a pure expression node (spec §19.3)", () => {
  test("a nested push in a computed's target is invalid", async () => {
    const result = await validateDocument(
      doc({ total: { $expression: { operator: "+", target: push, value: 0 } } }),
    );
    expect(result.valid).toBe(false);
  });

  test("the same push as a mutating entry's root is valid", async () => {
    const result = await validateDocument(doc({ add: { $expression: push } }));
    expect(result.valid).toBe(true);
  });

  test("the same push as a structured-body statement is valid", async () => {
    const result = await validateDocument(doc({ add: { $prototype: "Function", body: [push] } }));
    expect(result.valid).toBe(true);
  });

  test("a mutating per-item map value is invalid", async () => {
    const result = await validateDocument(
      doc({ shown: { $expression: { operator: "map", target: list, value: push } } }),
    );
    expect(result.valid).toBe(false);
  });

  test("a pure per-item map value is valid", async () => {
    const result = await validateDocument(
      doc({
        shown: {
          $expression: { operator: "map", target: list, value: { operator: "-", target: 1 } },
        },
      }),
    );
    expect(result.valid).toBe(true);
  });

  test("a named formula with an assignment root is invalid, and valid without parameters", async () => {
    const assign = { operator: "=", target: { $ref: "#/state/n" }, value: 1 };
    const formula = await validateDocument(
      doc({ n: 0, set: { $expression: assign, parameters: ["x"] } }),
    );
    expect(formula.valid).toBe(false);
    const handler = await validateDocument(doc({ n: 0, set: { $expression: assign } }));
    expect(handler.valid).toBe(true);
  });
});
