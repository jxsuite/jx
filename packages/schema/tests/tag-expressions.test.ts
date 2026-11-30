/** The chosen-tag lint: what it reads, what it counts as a write, and what it leaves alone. */
import { describe, expect, test } from "bun:test";

import { findTagExpressionDefects } from "../src/tag-expressions";
import type { JsonObject, JxElement } from "../types";

/** A `?:` tag expression reading `ref`. */
function tagOn(ref: string): JsonObject {
  return {
    $expression: { initial: "div", operator: "?:", target: { $ref: ref }, value: "a" },
  };
}

/** A document over `children` and `state`, as the JSON it is. */
function docOf(children: JsonObject[], state: JsonObject): JxElement {
  // SAFETY: a fixture assembled from JSON values, in the document shape.
  return { children, state, tagName: "div" } as JxElement;
}

/** A page with one chosen-tag child reading `ref`, over `state`, and `extra` siblings. */
function page(ref: string, state: JsonObject, extra: JsonObject[] = []): JxElement {
  return docOf([{ tagName: tagOn(ref) }, ...extra], state);
}

/** An assignment node over `ref`. */
function assign(ref: string, operator = "="): JsonObject {
  return { $expression: { operator, target: { $ref: ref }, value: "x" } };
}

/** The rules and pointers reported. */
function summary(doc: JxElement): string[] {
  return findTagExpressionDefects(doc).map((defect) => `${defect.rule} ${defect.pointer}`);
}

/** The summary of a page reading `ref` over `state`. */
function lines(ref: string, state: JsonObject, extra: JsonObject[] = []): string[] {
  return summary(page(ref, state, extra));
}

/** The summary of a document over `children` and `state`. */
function rows(children: JsonObject[], state: JsonObject): string[] {
  return summary(docOf(children, state));
}

const HREF_WRITE = assign("#/state/href");
const WRITTEN_HREF = "tag-discriminant-written #/state/href";

describe("findTagExpressionDefects", () => {
  test("nothing is reported when nothing writes the discriminant", () => {
    expect(findTagExpressionDefects(page("#/state/href", { href: "" }))).toEqual([]);
  });

  test("an assignment in a state handler writing the pointer is one warning on the element", () => {
    const doc = page("#/state/href", { go: HREF_WRITE, href: "" });
    const defects = findTagExpressionDefects(doc);
    expect(defects).toHaveLength(1);
    expect(defects[0]).toMatchObject({
      path: ["children", 0],
      pointer: "#/state/href",
      rule: "tag-discriminant-written",
      severity: "warn",
      writtenAt: ["state", "go", "$expression"],
    });
    expect(defects[0]?.message).toContain("#/state/href");
  });

  test("a write to an ancestor and a write below the read both overlap", () => {
    const push = { $expression: { operator: "push", target: { $ref: "#/state/items" }, value: 1 } };
    expect(lines("#/state/items/length", { add: push, items: [] })).toEqual([
      "tag-discriminant-written #/state/items/length",
    ]);
    const below = { set: assign("#/state/user/role"), user: {} };
    expect(lines("#/state/user", below)).toEqual(["tag-discriminant-written #/state/user"]);
  });

  test("a sibling whose name shares a prefix does not overlap", () => {
    expect(lines("#/state/href", { go: assign("#/state/hrefs") })).toEqual([]);
  });

  test("string bodies: assignment, compound assignment, prefix and postfix updates, delete, bracket keys and mutating methods", () => {
    const bodies: [string, boolean][] = [
      ["state.href = '/x'", true],
      ["state.href += 'x'", true],
      ["state.href ||= 'x'", true],
      ["++state.href", true],
      ["state.href--", true],
      ["delete state.href", true],
      ["state['href'] = 1", true],
      ['state["href"].push(1)', true],
      ["state.href.splice(0, 1)", true],
      ["state.href == 1", false],
      ["state.href >= 1", false],
      ["state.href <= 1", false],
      ["const s = 'state.href = 1'", false],
      ["// state.href = 1\nreturn 1", false],
      ["state.other = state.href", false],
      ["state.href.map(String)", false],
      ["state.push(1)", false],
    ];
    for (const [body, writes] of bodies) {
      const go = { $prototype: "Function", body };
      expect([body, lines("#/state/href", { go, href: "" }).length]).toEqual([
        body,
        writes ? 1 : 0,
      ]);
    }
  });

  test("a statement nested in a branch list and in $switch cases, and an inline handler on another element, are writes", () => {
    const nested = Object.fromEntries([
      ["branch", [HREF_WRITE]],
      ["else", []],
    ]);
    expect(lines("#/state/href", { run: nested })).toHaveLength(1);
    const cases = { cases: { a: HREF_WRITE } };
    expect(lines("#/state/href", { run: cases })).toHaveLength(1);
    const handler = { onclick: HREF_WRITE, tagName: "button" };
    expect(lines("#/state/href", {}, [handler])).toHaveLength(1);
  });

  test("a read through a computed is followed to a fixpoint", () => {
    const write = { go: HREF_WRITE };
    const template = { ...write, href: "", key: "${state.href ? 'a' : ''}" };
    expect(lines("#/state/key", template)).toContain(WRITTEN_HREF);
    const pure = { $expression: { operator: "!", target: { $ref: "#/state/href" } } };
    expect(lines("#/state/key", { ...write, key: pure })).toContain(WRITTEN_HREF);
    const fn = { $prototype: "Function", body: "return state.href ? 1 : 2" };
    expect(lines("#/state/key", { ...write, key: fn })).toContain(WRITTEN_HREF);
    // Two levels deep, and cyclic: a reads b, b reads a and href.
    const deep = { ...write, a: "${state.b}", b: "${state.a + state.href}" };
    expect(lines("#/state/a", deep)).toContain(WRITTEN_HREF);
  });

  test("a handler, a plain string, a literal and a Function that returns nothing are not computed", () => {
    const inert = {
      fn: { $prototype: "Function", body: "state.href = 1" },
      lit: 3,
      mut: HREF_WRITE,
      txt: "plain",
    };
    for (const key of Object.keys(inert)) {
      expect([key, lines(`#/state/${key}`, inert)]).toEqual([key, []]);
    }
  });

  test("every pointer in a nested-node discriminant is a read", () => {
    const tag = {
      $expression: {
        initial: "div",
        operator: "?:",
        target: { operator: "&&", target: { $ref: "#/state/a" }, value: { $ref: "#/state/b" } },
        value: "a",
      },
    };
    const state = { x: assign("#/state/a"), y: assign("#/state/b") };
    expect(rows([{ tagName: tag }], state)).toEqual([
      "tag-discriminant-written #/state/a",
      "tag-discriminant-written #/state/b",
    ]);
  });

  test("every ref in an array operand of a nested-node discriminant is a read", () => {
    const tag = {
      $expression: {
        initial: "div",
        operator: "?:",
        target: {
          operator: "&&",
          target: { $ref: "#/state/a" },
          value: [{ $ref: "#/state/b" }, "literal"],
        },
        value: "a",
      },
    };
    const state = { x: assign("#/state/a"), y: assign("#/state/b") };
    expect(rows([{ tagName: tag }], state)).toEqual([
      "tag-discriminant-written #/state/a",
      "tag-discriminant-written #/state/b",
    ]);
  });

  test("a $map/ read is judged against writes in its own repeater and writes to its list's items, and not against another repeater's", () => {
    const row = (write: JsonObject | null): JsonObject => ({
      $prototype: "Array",
      items: { $ref: "#/state/links" },
      map: { children: write === null ? [] : [write], tagName: tagOn("$map/item/href") },
    });
    const rowWrite = assign("$map/item/href");
    const written = ["tag-discriminant-written $map/item/href"];
    const links = { links: [] };
    const listWrite = { links: [], set: assign("#/state/links") };
    expect(rows([row(null)], listWrite)).toEqual(written);
    expect(rows([row(rowWrite)], links)).toEqual(written);
    const unrelated = { links: [], set: assign("#/state/other") };
    expect(rows([row(null)], unrelated)).toEqual([]);
    // A write in a different repeater, a nested one, or outside any, is not this row's.
    expect(rows([row(null), row(rowWrite)], links)).toHaveLength(1);
    const nested = { $prototype: "Array", items: { $ref: "$map/item/kids" }, map: row(null) };
    expect(rows([nested], links)).toEqual([]);
    const outside = { onclick: rowWrite };
    expect(rows([row(null), outside], links)).toEqual([]);
    const top = { $prototype: "Array", items: ["a"], map: { tagName: tagOn("$map/item") } };
    expect(rows([top], { set: assign("#/state/x") })).toEqual([]);
    // Other schemes are not compared.
    expect(lines("window#/x", { go: assign("#/state/x") })).toEqual([]);
  });

  test("escaped pointer segments name their entry", () => {
    const slash = { "a/b": "", go: assign("#/state/a~1b") };
    expect(lines("#/state/a~1b", slash)).toEqual(["tag-discriminant-written #/state/a~1b"]);
    expect(lines("#/state/a~0b", { go: assign("#/state/a~0b") })).toHaveLength(1);
  });

  test("findings are one per element and pointer, in document order", () => {
    const state = { go: HREF_WRITE, more: assign("#/state/href") };
    const tag = { tagName: tagOn("#/state/href") };
    const defects = findTagExpressionDefects(docOf([tag, tag], state));
    expect(defects.map((d) => d.path)).toEqual([
      ["children", 0],
      ["children", 1],
    ]);
    expect(defects[0]?.writtenAt).toEqual(["state", "go", "$expression"]);
  });

  test("the mutating set equals the closed set of assignment and array-mutation operators", () => {
    const operators = ["=", "+=", "-=", "*=", "/=", "pop", "shift", "push", "unshift", "splice"];
    for (const operator of operators) {
      const go = { $expression: { operator, target: { $ref: "#/state/x" } } };
      expect([operator, lines("#/state/x", { go }).length]).toEqual([operator, 1]);
    }
    const read = { $expression: { operator: "map", target: { $ref: "#/state/x" } } };
    expect(lines("#/state/x", { go: read })).toEqual([]);
  });

  test("a Request read is tag-discriminant-late, and a compiler-timing Request is not", () => {
    const request = (extra: JsonObject = {}): JsonObject => ({
      res: { $prototype: "Request", url: "/x", ...extra },
    });
    const late = findTagExpressionDefects(page("#/state/res", request()));
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ rule: "tag-discriminant-late", writtenAt: null });
    expect(lines("#/state/res", request({ timing: "client" }))).toHaveLength(1);
    expect(lines("#/state/res", request({ timing: "compiler" }))).toEqual([]);
    expect(lines("$map/item", request())).toEqual([]);
  });
});
