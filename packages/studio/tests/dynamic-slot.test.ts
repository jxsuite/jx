import { resetWorkspaceWithTab } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  PATH_KEYS,
  PATH_ROWS,
  effectiveSlotMode,
  resetSlotModeMemory,
  setSlotMode,
  slotCaps,
  slotMode,
  slotModeSeed,
  stateRefOptions,
  switchSlotMode,
} from "../src/ui/dynamic-slot";

describe("slotMode", () => {
  test("detects each rung of the ladder", () => {
    expect(slotMode("plain")).toBe("literal");
    expect(slotMode({ $ref: "#/state/x" })).toBe("ref");
    expect(slotMode("${state.x} items")).toBe("template");
    expect(slotMode({ $expression: { operator: "!", target: null } })).toBe("expression");
  });
});

describe("slotCaps", () => {
  test("a named position is derived from the document schema", () => {
    expect(slotCaps("styleProperty")).toEqual(["literal", "ref", "template"]);
    expect(slotCaps("attribute")).toEqual(["literal", "ref", "template"]);
  });

  test("a schema handed in directly is derived the same way", () => {
    expect(slotCaps({ schema: { type: "string" } })).toEqual(["literal", "template"]);
    expect(slotCaps({ schema: { $ref: "#/$defs/RefObject" } })).toEqual(["ref"]);
  });
});

// ─── The seed each rung lands on ─────────────────────────────────────────────

describe("slotModeSeed", () => {
  test("From data… points at the first signal, and falls back to the first extra pointer", () => {
    expect(slotModeSeed("ref", { stateDefs: ["count", "items"] })).toEqual({
      $ref: "#/state/count",
    });
    expect(
      slotModeSeed("ref", { extraSignals: [{ label: "item", value: "$map/item" }], stateDefs: [] }),
    ).toEqual({ $ref: "$map/item" });
  });

  test("a position with nothing to point at still seeds a well-formed ref", () => {
    // An empty `$ref` is a ref the picker can fill; a missing one is a document that fails its
    // Own validator the moment the rung is chosen.
    expect(slotModeSeed("ref", { stateDefs: [] })).toEqual({ $ref: "" });
  });

  test("Mixed text seeds a placeholder around the first signal, or an empty one", () => {
    expect(slotModeSeed("template", { stateDefs: ["count"] })).toBe("${state.count}");
    expect(slotModeSeed("template", { stateDefs: [] })).toBe("${}");
  });

  test("Formula and Inline function seed the scaffold each rung parses", () => {
    expect(slotModeSeed("expression", { stateDefs: [] })).toEqual({
      $expression: { operator: "??", target: null, value: null },
    });
    expect(slotModeSeed("function", { stateDefs: [] })).toEqual({
      $prototype: "Function",
      body: "",
      parameters: [],
    });
  });

  test("Fixed value restores what the position declares, and clears when it declares nothing", () => {
    expect(slotModeSeed("literal", { literalDefault: "declared default", stateDefs: [] })).toBe(
      "declared default",
    );
    expect(slotModeSeed("literal", { stateDefs: [] })).toBeUndefined();
  });
});

// ─── Typing does not swap the widget ─────────────────────────────────────────

describe("effectiveSlotMode", () => {
  beforeEach(() => {
    resetSlotModeMemory();
  });

  test("an untouched field follows the document value", () => {
    expect(effectiveSlotMode("f|1", "plain")).toBe("literal");
    expect(effectiveSlotMode("f|2", "${state.x}")).toBe("template");
    expect(effectiveSlotMode("f|3", { $ref: "#/state/x" })).toBe("ref");
  });

  test("typing ${ into a fixed-value field does not swap it to mixed text", () => {
    expect(effectiveSlotMode("f|typing", "hello")).toBe("literal");
    expect(effectiveSlotMode("f|typing", "hello ${")).toBe("literal");
    expect(effectiveSlotMode("f|typing", "hello ${state.x}")).toBe("literal");
  });

  test("deleting the placeholder does not swap a mixed-text field back either", () => {
    expect(effectiveSlotMode("f|mixed", "${state.x}")).toBe("template");
    expect(effectiveSlotMode("f|mixed", "")).toBe("template");
    expect(effectiveSlotMode("f|mixed", "plain words")).toBe("template");
  });

  test("a structural change — one a keystroke cannot make — still moves the rung", () => {
    expect(effectiveSlotMode("f|struct", "hello")).toBe("literal");
    expect(effectiveSlotMode("f|struct", { $ref: "#/state/x" })).toBe("ref");
    expect(effectiveSlotMode("f|struct", { $expression: { operator: "!", target: null } })).toBe(
      "expression",
    );
    expect(effectiveSlotMode("f|struct", "back to text")).toBe("literal");
  });

  test("an explicit choice wins over the value's own shape", () => {
    expect(effectiveSlotMode("f|chosen", "hello")).toBe("literal");
    setSlotMode("f|chosen", "template");
    expect(effectiveSlotMode("f|chosen", "hello")).toBe("template");
  });
});

// ─── The shared switch, used by the Logic tab too ────────────────────────────

describe("switchSlotMode", () => {
  beforeEach(() => {
    resetSlotModeMemory();
  });

  test("stashes the outgoing representation and returns the seed the first time", () => {
    const seed = { $expression: { operator: "=", target: null } };
    expect(switchSlotMode("ev|onclick", "function", "expression", { body: "x" }, seed)).toBe(seed);
  });

  test("returns the remembered representation on the way back", () => {
    const body = { $prototype: "Function", body: "state.count++", parameters: [] };
    switchSlotMode("ev|onclick", "function", "expression", body, {
      $expression: { operator: "=", target: null },
    });
    const back = switchSlotMode(
      "ev|onclick",
      "expression",
      "function",
      { $expression: { operator: "=", target: null } },
      { $prototype: "Function", body: "", parameters: [] },
    );
    expect(back).toEqual(body);
  });

  test("the stash is a clone, so later edits cannot reach back into it", () => {
    const body = { $prototype: "Function", body: "one", parameters: [] };
    switchSlotMode("ev|onblur", "function", "ref", body, { $ref: "" });
    body.body = "two";
    const back = switchSlotMode("ev|onblur", "ref", "function", { $ref: "" }, null);
    expect(back).toEqual({ $prototype: "Function", body: "one", parameters: [] });
  });

  test("it records the rung, so the next render honours the switch", () => {
    switchSlotMode("f|rec", "literal", "template", "hello", "${}");
    expect(effectiveSlotMode("f|rec", "hello")).toBe("template");
  });
});

// ─── The From data… list (studio.md §6.8) ────────────────────────────────────

describe("slotModeSeed escapes the name", () => {
  test("a name with a slash seeds an escaped pointer and a quoted accessor", () => {
    expect(slotModeSeed("ref", { stateDefs: ["a/b"] })).toEqual({
      $ref: "#/state/a~1b",
    });
    expect(slotModeSeed("template", { stateDefs: ["a/b"] })).toBe('${state["a/b"]}');
  });
});

describe("stateRefOptions", () => {
  const values = (rows: { value: string }[]) => rows.map((r) => r.value);

  test("names alone with a null scope", () => {
    expect(stateRefOptions(["a", "b/c"], { scope: null })).toEqual([
      { label: "a", value: "#/state/a" },
      { label: "b/c", value: "#/state/b~1c" },
    ]);
  });

  test("reads the active tab's scope when none is passed", () => {
    const tab = resetWorkspaceWithTab({ tagName: "div" });
    const before = tab.session.canvas.scope;
    try {
      tab.session.canvas.scope = { nav: { items: [1, 2] } };
      expect(values(stateRefOptions(["nav"]))).toEqual([
        "#/state/nav",
        "#/state/nav/items",
        "#/state/nav/items/length",
      ]);
      tab.session.canvas.scope = null;
      expect(values(stateRefOptions(["nav"]))).toEqual(["#/state/nav"]);
    } finally {
      tab.session.canvas.scope = before;
    }
  });

  test("walks in tree order with labels and types, listing $-keys", () => {
    const rows = stateRefOptions(["entry", "other"], {
      scope: {
        entry: { $children: [1, 2, 3], data: { title: "x" } },
        other: 1,
      },
    });
    expect(rows.map((r) => [r.label, r.description])).toEqual([
      ["entry", undefined],
      ["entry › $children", "Array(3)"],
      ["entry › $children › length", "number"],
      ["entry › data", "{1}"],
      ["entry › data › title", "string"],
      ["other", undefined],
    ]);
    expect(rows[1]!.value).toBe("#/state/entry/$children");
  });

  test("an array contributes length only, and a primitive or large placeholder is a leaf", () => {
    const rows = stateRefOptions(["a", "big"], {
      scope: { a: [{ x: 1 }], big: { v: "[256k]" } },
    });
    expect(values(rows)).toEqual(["#/state/a", "#/state/a/length", "#/state/big", "#/state/big/v"]);
  });

  test("honours the depth, key and row caps and collects breadth-first", () => {
    const deep = { l1: { l2: { l3: { l4: 1 } } } };
    expect(values(stateRefOptions(["d"], { scope: { d: deep } }))).toEqual([
      "#/state/d",
      "#/state/d/l1",
      "#/state/d/l1/l2",
      "#/state/d/l1/l2/l3",
    ]);
    const wide = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i]));
    expect(stateRefOptions(["w"], { scope: { w: wide } })).toHaveLength(1 + PATH_KEYS);
    const many = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`k${i}`, { a: 1, b: 2, c: 3 }]),
    );
    const rows = stateRefOptions(["m"], { scope: { m: many } });
    expect(rows).toHaveLength(1 + PATH_ROWS);
    // Every first-level key is listed before any second-level one is cut.
    expect(rows.filter((r) => r.label.split(" › ").length === 2)).toHaveLength(30);
  });

  test("a held pointer the walk misses is its own row, with its keys, once", () => {
    const scope = { nav: { a: { b: { c: { d: { e: 1, f: 2 } } } } } };
    const held = "#/state/nav/a/b/c/d";
    const rows = stateRefOptions(["nav"], { scope, held });
    const listed = values(rows);
    expect(listed.filter((v) => v === held)).toHaveLength(1);
    expect(listed).toEqual(
      expect.arrayContaining(["#/state/nav/a/b/c/d/e", "#/state/nav/a/b/c/d/f"]),
    );
    expect(rows.find((r) => r.value === held)!.label).toBe("nav › a › b › c › d");
    const again = stateRefOptions(["nav"], { scope, held: "#/state/nav/a" });
    expect(values(again).filter((v) => v === "#/state/nav/a")).toHaveLength(1);
    // A held name no scope holds adds nothing.
    expect(stateRefOptions(["nav"], { scope, held: "#/state/zzz/q" })).toHaveLength(
      stateRefOptions(["nav"], { scope }).length,
    );
  });
});
