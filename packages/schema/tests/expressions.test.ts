// oxlint-disable unicorn/no-thenable -- `then` is the statement schema's branch keyword, not a promise
import type { JsonObject } from "../types";
import { describe, expect, test } from "bun:test";

import type { ExpressionSource } from "../src/expressions";
import {
  EXPRESSION_OPERATORS,
  MUTATING_OPERATORS,
  PURE_OPERATORS,
  findExpressionDefects,
  walkExpressions,
} from "../src/expressions";
import {
  assignmentOperatorSchema,
  binaryOperatorSchema,
  noArgMethodSchema,
  oneArgMethodSchema,
  pureMethodSchema,
  unaryOperatorSchema,
} from "../defs/expression-node.schema";

const list = { $ref: "#/state/list" };
const push = { operator: "push", target: list, value: 1 };
const event = (path: string) => ({ $ref: `event#/${path}` });
const rules = (doc: ExpressionSource) =>
  findExpressionDefects(doc).map((d) => `${d.rule} ${d.pointer}`);

describe("the operator sets are the schema's", () => {
  test("the sets partition the closed vocabulary", () => {
    expect([...MUTATING_OPERATORS].toSorted()).toEqual(
      [
        ...assignmentOperatorSchema.enum,
        ...noArgMethodSchema.enum,
        ...oneArgMethodSchema.enum,
        "splice",
      ].toSorted(),
    );
    expect(MUTATING_OPERATORS.size).toBe(10);
    for (const op of PURE_OPERATORS) {
      expect(MUTATING_OPERATORS.has(op)).toBe(false);
    }
    for (const op of [
      ...unaryOperatorSchema.enum,
      ...binaryOperatorSchema.enum,
      ...pureMethodSchema.enum,
      "?:",
      "switch",
      "call",
      "reduce",
      "map",
      "filter",
    ]) {
      expect(EXPRESSION_OPERATORS.has(op)).toBe(true);
    }
    expect(EXPRESSION_OPERATORS.size).toBe(MUTATING_OPERATORS.size + PURE_OPERATORS.size);
  });
});

describe("findExpressionDefects", () => {
  test("a document using every position correctly reports nothing", () => {
    const doc = {
      children: [
        {
          onclick: { $expression: { operator: "call", target: { $ref: "#/state/f" }, value: [1] } },
          tagName: "button",
        },
        {
          tagName: {
            $expression: {
              operator: "?:",
              target: { $ref: "#/state/big" },
              value: "h1",
              initial: "p",
            },
          },
        },
      ],
      state: {
        big: {
          $expression: {
            operator: "reduce",
            target: list,
            value: { operator: "+", target: 1, value: 2 },
            initial: 0,
          },
        },
        f: {
          $expression: { operator: "+", target: { $ref: "$args/n" }, value: 1 },
          parameters: ["n"],
        },
        key: { $prototype: "Function", body: [{ if: event("key"), then: [push] }] },
        list: [],
        set: {
          $expression: {
            operator: "=",
            target: { $ref: "#/state/v" },
            value: event("target/value"),
          },
        },
        v: "",
      },
      tagName: "div",
    };
    expect(findExpressionDefects(doc)).toEqual([]);
  });

  test("an unknown operator is reported wherever it sits", () => {
    const bad = { operator: "typeof", target: 1 };
    const doc = {
      state: {
        a: { $expression: bad },
        b: { $expression: { operator: "!", target: bad } },
        c: { $expression: { operator: "switch", target: 1, cases: { x: bad } } },
        d: { $prototype: "Function", body: [{ if: bad, then: [] }] },
      },
      tagName: { $expression: { operator: "?:", target: bad, value: "a", initial: "b" } },
    };
    expect(rules(doc)).toEqual([
      "unknown-operator /state/a/$expression",
      "unknown-operator /state/b/$expression/target",
      "unknown-operator /state/c/$expression/cases/x",
      "unknown-operator /state/d/body/0/if",
      "unknown-operator /tagName/$expression/target",
    ]);
    expect(findExpressionDefects(doc)[0]?.message).toContain('unknown operator "typeof"');
  });

  test("a mutating node is refused in every operand slot", () => {
    const wrap = (node: JsonObject) => ({
      state: { x: { $expression: node }, list: [] },
      tagName: "div",
    });
    const slots = [
      { operator: "!", target: push },
      { operator: "+", target: 1, value: push },
      {
        operator: "reduce",
        target: list,
        value: { operator: "+", target: 1, value: 1 },
        initial: push,
      },
      { operator: "switch", target: 1, cases: { a: push } },
      { operator: "switch", target: 1, cases: {}, default: push },
      { operator: "call", target: { $ref: "#/state/f" }, value: [push] },
      { operator: "map", target: list, value: push },
    ];
    for (const node of slots) {
      const found = findExpressionDefects(wrap(node));
      expect(found.map((d) => d.rule)).toEqual(["mutating-outside-handler"]);
      expect(found[0]?.message).toContain("an operand");
    }
    const body = {
      state: {
        h: {
          $prototype: "Function",
          body: [
            { if: push, then: [] },
            { $switch: push, cases: {} },
            { dispatchEvent: "x", detail: push },
          ],
        },
      },
      tagName: "div",
    };
    expect(rules(body)).toEqual([
      "mutating-outside-handler /state/h/body/0/if",
      "mutating-outside-handler /state/h/body/1/$switch",
      "mutating-outside-handler /state/h/body/2/detail",
    ]);
    const tag = {
      tagName: { $expression: { operator: "?:", target: push, value: "a", initial: "b" } },
    };
    expect(findExpressionDefects(tag)[0]?.message).toContain("part of a tagName expression");
    expect(rules({ tagName: { $expression: push } })).toEqual([
      "mutating-outside-handler /tagName/$expression",
    ]);
  });

  test("a mutating node is admitted at every handler boundary", () => {
    const doc = {
      onclick: { $expression: push },
      state: {
        list: [],
        a: { $expression: push },
        b: {
          $prototype: "Function",
          body: [
            push,
            {
              if: true,
              then: [push, { $switch: 1, cases: { x: [push] }, default: [push] }],
              else: [push],
            },
          ],
        },
        c: { $prototype: "Function", parameters: ["n"], body: [push] },
      },
      tagName: "div",
    };
    expect(findExpressionDefects(doc)).toEqual([]);
  });

  test("a named formula's mutating root is refused", () => {
    const doc = { state: { f: { $expression: push, parameters: ["n"] } }, tagName: "div" };
    const [defect] = findExpressionDefects(doc);
    expect(defect?.message).toContain("the root of a named formula");
    expect(defect?.pointer).toBe("/state/f/$expression");
  });

  test("event#/ is refused outside handler position and admitted inside it", () => {
    const doc = {
      children: [
        {
          onclick: {
            $expression: { operator: "=", target: { $ref: "#/state/v" }, value: event("x") },
          },
          tagName: "button",
        },
        {
          onkeydown: {
            $prototype: "Function",
            parameters: ["a"],
            body: [{ if: event("key"), then: [] }],
          },
          tagName: "input",
        },
      ],
      state: {
        c: { $expression: { operator: "!", target: event("target/checked") } },
        f: { $expression: { operator: "!", target: event("x") }, parameters: ["n"] },
        p: { $prototype: "Function", parameters: ["n"], body: [{ if: event("x"), then: [] }] },
        q: { $prototype: "Function", body: [{ if: event("x"), then: [] }] },
        v: "",
      },
      tagName: { $expression: { operator: "!", target: event("x") } },
    };
    const found = findExpressionDefects(doc);
    expect(found.map((d) => d.pointer)).toEqual([
      "/state/c/$expression/target",
      "/state/f/$expression/target",
      "/state/p/body/0/if",
      "/tagName/$expression/target",
    ]);
    expect(found.map((d) => d.message.match(/but (.*) runs/)?.[1])).toEqual([
      "a computed entry",
      "a named formula",
      "a structured body with parameters",
      "a tagName expression",
    ]);
  });

  test("an on* structured body with parameters is still a handler", () => {
    const doc = {
      onclick: { $prototype: "Function", parameters: ["a"], body: [{ if: event("x"), then: [] }] },
      tagName: "div",
    };
    expect(findExpressionDefects(doc)).toEqual([]);
  });

  test("a lifecycle hook may mutate but never reads event#/", () => {
    const clean = {
      state: {
        list: [],
        onMount: { $expression: push },
        onUnmount: { $prototype: "Function", body: [push] },
      },
      tagName: "x-a",
    };
    expect(findExpressionDefects(clean)).toEqual([]);
    const reading = {
      state: {
        onMount: {
          $expression: { operator: "=", target: { $ref: "#/state/v" }, value: event("x") },
        },
        onUnmount: { $prototype: "Function", body: [{ if: event("x"), then: [] }] },
      },
      tagName: "x-a",
    };
    expect(rules(reading)).toEqual([
      "event-outside-handler /state/onMount/$expression/value",
      "event-outside-handler /state/onUnmount/body/0/if",
    ]);
    expect(findExpressionDefects(reading)[0]?.message).toContain("a lifecycle hook");
  });

  test("a plain-object literal is not descended", () => {
    const doc = {
      state: {
        s: {
          $expression: {
            operator: "toLocaleString",
            target: 1,
            value: { a: event("x"), operator2: push },
          },
        },
      },
      tagName: "div",
    };
    expect(findExpressionDefects(doc)).toEqual([]);
  });

  test("nested elements, repeater templates and $switch cases are walked", () => {
    const bad = { $expression: { operator: "!", target: event("x") } };
    const doc = {
      children: [
        { children: [{ state: { a: bad }, tagName: "p" }], tagName: "div" },
        {
          children: { $prototype: "Array", items: [], map: { state: { b: bad }, tagName: "li" } },
          tagName: "ul",
        },
      ],
      cases: { one: { state: { c: bad }, tagName: "i" } },
      tagName: "div",
    };
    expect(rules(doc)).toEqual([
      "event-outside-handler /children/0/children/0/state/a/$expression/target",
      "event-outside-handler /children/1/children/map/state/b/$expression/target",
      "event-outside-handler /cases/one/state/c/$expression/target",
    ]);
  });

  test("project.json's state is judged like a document's", () => {
    const project = {
      state: {
        f: { $expression: push, parameters: ["n"] },
        c: { $expression: { operator: "!", target: event("x") } },
      },
    };
    expect(rules(project)).toEqual([
      "mutating-outside-handler /state/f/$expression",
      "event-outside-handler /state/c/$expression/target",
    ]);
  });

  test("pointers escape ~ and /", () => {
    const doc = {
      state: { "a/b~c": { $expression: { operator: "!", target: push } } },
      tagName: "div",
    };
    expect(findExpressionDefects(doc)[0]?.pointer).toBe("/state/a~1b~0c/$expression/target");
  });

  test("malformed input is skipped, never thrown on", () => {
    for (const doc of [
      null,
      3,
      [],
      { state: 3 },
      {
        state: {
          a: null,
          b: { $expression: { operator: 3, target: push } },
          c: { $prototype: "Function", body: "x" },
        },
      },
      {
        state: {
          d: {
            $prototype: "Function",
            body: [null, 4, { operator: "!", target: [null, { operator: 9 }, 5] }],
          },
        },
      },
      { onclick: { $expression: { operator: "=", cases: 3 } }, tagName: { $expression: 3 } },
    ]) {
      expect(() => findExpressionDefects(doc)).not.toThrow();
    }
    expect(findExpressionDefects(null)).toEqual([]);
  });
});

describe("walkExpressions", () => {
  test("yields positions and handler boundaries in document order", () => {
    const doc = {
      state: {
        a: { $expression: { operator: "+", target: event("x"), value: 1 } },
        h: { $expression: { operator: "=", target: { $ref: "#/state/a" }, value: 1 } },
      },
      tagName: "div",
    };
    expect(
      [...walkExpressions(doc)].map((v) => [
        v.kind,
        v.position,
        v.handlerBoundary,
        v.path.join("/"),
      ]),
    ).toEqual([
      ["node", "computed", false, "state/a/$expression"],
      ["ref", "computed", false, "state/a/$expression/target"],
      ["node", "handler", true, "state/h/$expression"],
      ["ref", "handler", false, "state/h/$expression/target"],
    ]);
  });
});
