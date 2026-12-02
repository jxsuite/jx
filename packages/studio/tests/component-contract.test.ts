import { describe, expect, test } from "bun:test";
import {
  attributeCandidates,
  attributeCoercion,
  observedRows,
  unlinkedEntries,
} from "../src/services/component-contract";

describe("attributeCoercion", () => {
  test("attributeCoercion follows the value the entry holds", () => {
    expect(attributeCoercion("a")).toBe("string");
    expect(attributeCoercion(3)).toBe("number");
    expect(attributeCoercion(false)).toBe("boolean");
    expect(attributeCoercion({ default: 2, type: "integer" })).toBe("number");
    expect(attributeCoercion({ default: "text", type: "number" })).toBe("string");
    expect(attributeCoercion({ type: "number" })).toBeNull();
    expect(attributeCoercion("${state.a}")).toBeNull();
    expect(attributeCoercion({ $expression: { operator: "=" } })).toBeNull();
    expect(attributeCoercion({ $prototype: "Function", body: "" })).toBeNull();
    expect(attributeCoercion([1])).toBeNull();
    expect(attributeCoercion({ default: { a: 1 } })).toBeNull();
    expect(attributeCoercion(null)).toBeNull();
  });
});

describe("observedRows", () => {
  test("observedRows keeps the list's order and reports each problem", () => {
    const doc = {
      observedAttributes: ["user-name", "count", "open", "missing", "label", "userName"],
      state: {
        count: 1,
        label: "${state.count}",
        open: { default: false, reflects: true },
        userName: "x",
        "user-name": 1,
        "#secret": 1,
      },
    };
    expect(observedRows(doc)).toEqual([
      { coercion: "string", key: "userName", name: "user-name", problem: "", reflects: false },
      { coercion: "number", key: "count", name: "count", problem: "", reflects: false },
      { coercion: "boolean", key: "open", name: "open", problem: "", reflects: true },
      { coercion: null, key: "missing", name: "missing", problem: "undeclared", reflects: false },
      { coercion: null, key: "label", name: "label", problem: "unsettable", reflects: false },
      {
        coercion: "string",
        key: "userName",
        name: "userName",
        problem: "not-lowercase",
        reflects: false,
      },
    ]);
    expect(observedRows({ observedAttributes: ["x"] })[0]?.problem).toBe("undeclared");
    expect(observedRows({ observedAttributes: ["#x"], state: { "#x": 1 } })[0]?.problem).toBe(
      "not-lowercase",
    );
    expect(observedRows({})).toEqual([]);
  });
});

describe("unlinkedEntries", () => {
  test("unlinkedEntries finds each attribute no observed name writes, with its fix", () => {
    const doc = {
      observedAttributes: ["linked", "other"],
      state: {
        $odd: { attribute: "odd", default: 1 },
        linked: { attribute: "linked", default: 1 },
        mismatch: { attribute: "other", default: 1 },
        plain: 1,
        unobserved: { attribute: "unobserved", default: 1 },
        untyped: { default: 1 },
      },
    };
    expect(unlinkedEntries(doc)).toEqual([
      { attribute: "odd", fix: null, key: "$odd" },
      { attribute: "other", fix: "mismatch", key: "mismatch" },
      { attribute: "unobserved", fix: "unobserved", key: "unobserved" },
    ]);
  });
});

describe("attributeCandidates", () => {
  test("attributeCandidates offers settable public entries not yet observed", () => {
    const doc = {
      observedAttributes: ["done"],
      state: {
        "#private": 1,
        $open: 1,
        URL: "u",
        arr: [1],
        computed: { $compute: "x" },
        done: true,
        fn: { $prototype: "Function", body: "" },
        firstName: { default: "a", type: "string" },
        pure: { type: "number" },
        score: 2,
      },
    };
    expect(attributeCandidates(doc)).toEqual([
      { coercion: "string", key: "firstName", name: "first-name" },
      { coercion: "number", key: "score", name: "score" },
    ]);
  });
});
