/**
 * Tests for src/ui/formula-catalog.ts — the metadata registry merging blessed operators, blessed
 * globals, and named formulas into the uniform catalog entry shape.
 */
import "./with-dom.js";
import { describe, expect, test } from "bun:test";
import { BLESSED_GLOBALS, BLESSED_OPERATORS } from "@jxsuite/runtime/expression";
import { catalog, formulaEntries } from "@jxsuite/formulas";
import { isNamedFormulaDef } from "@jxsuite/schema/guards";
import {
  applyCatalogPick,
  calleeEntry,
  formulaCatalog,
  globalEntries,
  namedFormulaEntries,
  operatorEntries,
  packagedFormulaEntries,
} from "../src/ui/formula-catalog";
import type { JxExpressionNode, JxStateDefinition } from "@jxsuite/schema/types";

// ─── Operator entries ─────────────────────────────────────────────────────────

describe("operatorEntries", () => {
  test("covers every blessed operator", () => {
    const names = new Set(operatorEntries().map((e) => e.name));
    for (const op of BLESSED_OPERATORS) {
      expect(names.has(op)).toBe(true);
    }
    expect(names.size).toBe(BLESSED_OPERATORS.size);
  });

  test("conditional, coalescing, switch, and call entries carry metadata", () => {
    const byName = new Map(operatorEntries().map((e) => [e.name, e]));
    const conditional = byName.get("?:")!;
    expect(conditional.kind).toBe("operator");
    expect(conditional.group).toBe("Conditional");
    expect(conditional.description).toContain("ECMA");
    expect(conditional.parameters.map((p) => p.name)).toEqual(["target", "value", "initial"]);

    const coalesce = byName.get("??")!;
    expect(coalesce.group).toBe("Logical");
    expect(coalesce.description).toContain("Nullish coalescing");

    const switchEntry = byName.get("switch")!;
    expect(switchEntry.group).toBe("Conditional");
    expect(switchEntry.description).toContain("switch");

    const call = byName.get("call")!;
    expect(call.group).toBe("Function");
    expect(call.description).toContain("Function.prototype.call");
  });

  test("insert factories produce the operator's default node shape", () => {
    const byName = new Map(operatorEntries().map((e) => [e.name, e]));
    expect(byName.get("?:")!.insert()).toEqual({
      initial: null,
      operator: "?:",
      target: null,
      value: null,
    });
    expect(byName.get("switch")!.insert()).toEqual({
      cases: {},
      default: null,
      operator: "switch",
      target: null,
    });
    expect(byName.get("call")!.insert()).toEqual({
      operator: "call",
      target: { $ref: "" },
      value: [],
    });
    expect(byName.get("splice")!.insert()).toEqual({
      operator: "splice",
      target: { $ref: "" },
      value: [null],
    });
    expect(byName.get("reduce")!.insert()).toEqual({
      initial: 0,
      operator: "reduce",
      target: { $ref: "" },
      value: { operator: "!", target: null },
    });
    expect(byName.get("=")!.insert()).toEqual({ operator: "=", target: { $ref: "" }, value: null });
    expect(byName.get("!")!.insert()).toEqual({ operator: "!", target: null });
    expect(byName.get("+")!.insert()).toEqual({ operator: "+", target: null, value: null });
    // `arrayMeta`'s two shapes: `pop`/`shift` take no value, `push`/`unshift` do.
    expect(byName.get("pop")!.insert()).toEqual({ operator: "pop", target: { $ref: "" } });
    expect(byName.get("push")!.insert()).toEqual({
      operator: "push",
      target: { $ref: "" },
      value: null,
    });
  });

  test("pure-method entries seed a value only for the methods that take an argument", () => {
    const byName = new Map(operatorEntries().map((e) => [e.name, e]));
    // `trim` is in ZERO_ARG_METHODS — no `value` in its seed.
    expect(byName.get("trim")!.insert()).toEqual({ operator: "trim", target: { $ref: "" } });
    // `at` is not — its seed carries a `value` for the index argument.
    expect(byName.get("at")!.insert()).toEqual({
      operator: "at",
      target: { $ref: "" },
      value: null,
    });
  });
});

// ─── Global entries ───────────────────────────────────────────────────────────

describe("globalEntries", () => {
  test("derives one entry per blessed global with dotted labels and namespace groups", () => {
    const entries = globalEntries();
    expect(entries.length).toBe(BLESSED_GLOBALS.size);

    const max = entries.find((e) => e.name === "Math/max")!;
    expect(max.label).toBe("Math.max");
    expect(max.group).toBe("Math");
    expect(max.kind).toBe("global");
    expect(max.description).toContain("window#/Math/max");

    const bare = entries.find((e) => e.name === "isNaN")!;
    expect(bare.label).toBe("isNaN");
    expect(bare.group).toBe("globalThis");
  });

  test("insert produces a call node targeting the window#/ scheme", () => {
    const parse = globalEntries().find((e) => e.name === "JSON/parse")!;
    expect(parse.insert()).toEqual({
      operator: "call",
      target: { $ref: "window#/JSON/parse" },
      value: [],
    });
  });
});

// ─── Named formula entries ────────────────────────────────────────────────────

const STATE = {
  count: { default: 0 },
  handler: { $prototype: "Function", body: "x()" },
  lineTotal: {
    $expression: {
      operator: "*",
      target: { $ref: "$args/price" },
      value: { $ref: "$args/qty" },
    },
    $title: "Line total",
    parameters: [
      { description: "Unit price", name: "price", type: { text: "number" } },
      { default: 1, name: "qty", type: { text: "number" } },
    ],
  },
  plainExpr: { $expression: { operator: "!", target: { $ref: "#/state/count" } } },
} satisfies Record<string, JxStateDefinition>;

describe("namedFormulaEntries", () => {
  test("picks up parameterized expression entries only", () => {
    const entries = namedFormulaEntries(STATE);
    expect(entries.map((e) => e.name)).toEqual(["lineTotal"]);
    expect(entries[0]!.kind).toBe("formula");
    expect(entries[0]!.group).toBe("Formulas");
  });

  test("derives label, parameters, and description from the def", () => {
    const [entry] = namedFormulaEntries(STATE);
    expect(entry!.label).toBe("lineTotal");
    // Description falls back to $title when the def carries no $description
    expect(entry!.description).toBe("Line total");
    expect(entry!.parameters).toEqual([
      { description: "Unit price", name: "price", type: "number" },
      { default: 1, name: "qty", type: "number" },
    ]);
  });

  test("$description wins over $title; bare-string parameters are accepted", () => {
    const entries = namedFormulaEntries({
      greet: {
        $expression: { operator: "+", target: "Hello ", value: { $ref: "$args/name" } },
        $title: "ignored",
        $description: "Greets a person.",
        parameters: ["name", ""],
      },
    });
    expect(entries[0]!.description).toBe("Greets a person.");
    expect(entries[0]!.parameters).toEqual([{ name: "name" }]);
  });

  test("a hand-written `description` is read behind $description, and ahead of $title", () => {
    const $expression = { operator: "!", target: { $ref: "$args/x" } };
    const entries = namedFormulaEntries({
      both: {
        $description: "Schema key.",
        $expression,
        description: "Borrowed key.",
        parameters: ["x"],
      },
      borrowed: { $expression, $title: "ignored", description: "Borrowed key.", parameters: ["x"] },
      neither: { $description: "", $expression, parameters: ["x"] },
    });
    expect(entries.map((e) => e.description)).toEqual([
      "Schema key.",
      "Borrowed key.",
      'Named formula "neither" from document state.',
    ]);
  });

  test("a parameter's type normalizes from a bare string or a JSON-Schema-shaped `.type`", () => {
    const entries = namedFormulaEntries({
      convert: {
        $expression: { operator: "!", target: { $ref: "$args/x" } },
        parameters: [
          // A bare string type, distinct from the CEM `{ text }` shape STATE's lineTotal uses.
          { name: "x", type: "number" },
          // A JSON-Schema fragment — `.type`, not `.text`.
          { name: "y", type: { type: "string" } },
        ],
      },
    });
    expect(entries[0]!.parameters).toEqual([
      { name: "x", type: "number" },
      { name: "y", schema: { type: "string" }, type: "string" },
    ]);
  });

  test("a packaged formula copied into the document keeps its description", () => {
    // The copy is what `formulaEntries()` writes, and it carries `$description`.
    const { formatDate } = formulaEntries();
    const [entry] = namedFormulaEntries({ formatDate: formatDate! });
    expect(entry!.description).toBe(catalog.find((f) => f.name === "formatDate")!.description);
  });

  test("a parameter's JSON Schema is kept beside its display text, for a field to be built from", () => {
    const entry = packagedFormulaEntries().find((e) => e.name === "formatDate");
    const [value, options] = entry!.parameters;
    expect(value).toMatchObject({ name: "value", type: "string | number | null" });
    expect(value!.optional).toBeUndefined();
    expect(options).toMatchObject({
      name: "options",
      optional: true,
      schema: {
        properties: { dateStyle: { enum: ["full", "long", "medium", "short"] } },
        type: "object",
      },
      type: "Intl.DateTimeFormatOptions",
    });
    // The display text is not a schema keyword, so it is not carried into the schema.
    expect(options!.schema).not.toHaveProperty("text");
    const [unit] = packagedFormulaEntries()
      .filter((e) => e.name === "relativeTime")
      .flatMap((e) => e.parameters.slice(1));
    expect(unit).toMatchObject({ default: "day", schema: { type: "string" } });
    // A type that is display text alone has no schema.
    const [clampValue] = packagedFormulaEntries()
      .filter((e) => e.name === "clamp")
      .flatMap((e) => e.parameters);
    expect(clampValue!.schema).toBeUndefined();
  });

  test("invalid parameter entries (malformed document JSON) are dropped, not thrown on", () => {
    const onDisk = {
      messy: {
        $expression: { operator: "!", target: { $ref: "$args/a" } },
        // A document on disk is not type-checked: an object with no name, and a bare number, are
        // Both things a hand-edited state entry could hold.
        parameters: [{ name: "a" }, { foo: "bar" }, 42, "b"],
      },
    };
    /* SAFETY: deliberately untrue. `onDisk` models a hand-edited state block whose `parameters`
       break the schema, which is exactly the input namedFormulaEntries re-checks entry by entry at
       runtime; the assertion below is what this test exists to pin. */
    const entries = namedFormulaEntries(onDisk as Parameters<typeof namedFormulaEntries>[0]);
    expect(entries[0]!.parameters).toEqual([{ name: "a" }, { name: "b" }]);
  });

  test("insert produces a call node with defaults as seeded positional args", () => {
    const [entry] = namedFormulaEntries(STATE);
    expect(entry!.insert()).toEqual({
      operator: "call",
      target: { $ref: "#/state/lineTotal" },
      value: [null, 1],
    });
  });

  test("empty or absent state yields no entries", () => {
    expect(namedFormulaEntries({})).toEqual([]);
    expect(namedFormulaEntries(null)).toEqual([]);
    expect(namedFormulaEntries()).toEqual([]);
  });
});

// ─── Merged registry + callee resolution ──────────────────────────────────────

describe("formulaCatalog", () => {
  test("merges named formulas, packaged formulas, operators, and globals", () => {
    const entries = formulaCatalog(STATE);
    const kinds = new Set(entries.map((e) => e.kind));
    expect(kinds).toEqual(new Set(["formula", "operator", "global"]));
    // STATE's `count` key shadows the packaged `count` formula — existing names never vendor.
    const shadowed = catalog.filter((f) => f.name in STATE).length;
    expect(shadowed).toBe(1);
    expect(entries.length).toBe(
      1 + (catalog.length - shadowed) + BLESSED_OPERATORS.size + BLESSED_GLOBALS.size,
    );
    // Named formulas lead the list (most specific first)
    expect(entries[0]!.name).toBe("lineTotal");
  });

  test("works without a state map", () => {
    const entries = formulaCatalog();
    expect(entries.length).toBe(catalog.length + BLESSED_OPERATORS.size + BLESSED_GLOBALS.size);
  });
});

describe("calleeEntry", () => {
  test("resolves state formula refs and window#/ global refs", () => {
    expect(calleeEntry("#/state/lineTotal", STATE)?.label).toBe("lineTotal");
    expect(calleeEntry("window#/Math/max")?.label).toBe("Math.max");
  });

  test("returns undefined for unknown or unsupported refs", () => {
    expect(calleeEntry("#/state/count", STATE)).toBeUndefined();
    expect(calleeEntry("window#/Math/random")).toBeUndefined();
    expect(calleeEntry("$args/x", STATE)).toBeUndefined();
    expect(calleeEntry("", STATE)).toBeUndefined();
  });
});

describe("packagedFormulaEntries (@jxsuite/formulas copy-in)", () => {
  test("every packaged formula appears with an ensure payload and a call insert", () => {
    const entries = packagedFormulaEntries();
    expect(entries.length).toBe(catalog.length);
    const clamp = entries.find((e) => e.name === "clamp")!;
    expect(clamp.kind).toBe("formula");
    expect(clamp.group).toBe("Formulas library");
    expect(clamp.ensure!.name).toBe("clamp");
    expect(clamp.ensure!.def).toMatchObject({ parameters: expect.any(Array) });
    expect(clamp.insert()).toMatchObject({
      operator: "call",
      target: { $ref: "#/state/clamp" },
    });
  });

  test("formulas already vendored into state are skipped", () => {
    const entries = packagedFormulaEntries({
      clamp: { $expression: { operator: "??", target: null, value: 0 }, parameters: ["value"] },
    });
    expect(entries.some((e) => e.name === "clamp")).toBe(false);
    expect(entries.length).toBe(catalog.length - 1);
  });

  test("applyCatalogPick vendors the def before inserting the call node", () => {
    const entry = packagedFormulaEntries().find((e) => e.name === "sum");
    const inserted: [string, JxStateDefinition][] = [];
    let node: JxExpressionNode | null = null;
    applyCatalogPick(entry!, (n) => (node = n), {
      onInsertDef: (name, def) => inserted.push([name, def]),
      stateEntries: {},
    });
    expect(inserted).toEqual([["sum", entry!.ensure!.def]]);
    expect(node).toMatchObject({ operator: "call", target: { $ref: "#/state/sum" } });
  });

  test("applyCatalogPick skips vendoring when the def already exists", () => {
    const entry = packagedFormulaEntries().find((e) => e.name === "sum");
    const inserted: string[] = [];
    applyCatalogPick(entry!, () => {}, {
      onInsertDef: (name) => inserted.push(name),
      stateEntries: { sum: entry!.ensure!.def },
    });
    expect(inserted).toEqual([]);
  });

  test("plain operator picks never vendor", () => {
    const op = operatorEntries().find((e) => e.name === "??")!;
    const inserted: string[] = [];
    applyCatalogPick(op, () => {}, { onInsertDef: (name) => inserted.push(name) });
    expect(inserted).toEqual([]);
  });
});

describe("formulaEntries (@jxsuite/formulas state entries)", () => {
  test("returns one ready-to-merge state entry per catalog formula, keyed by name", () => {
    const entries = formulaEntries();
    expect(Object.keys(entries).toSorted()).toEqual(catalog.map((f) => f.name).toSorted());
    for (const formula of catalog) {
      expect(entries[formula.name]).toEqual({
        $description: formula.description,
        $expression: formula.expression,
        parameters: formula.parameters,
      });
    }
  });

  test("every entry passes the named-formula guard, so it is callable once merged", () => {
    for (const def of Object.values(formulaEntries())) {
      expect(isNamedFormulaDef(def)).toBe(true);
    }
  });
});

describe("calleeEntry reads an escaped pointer (§6.8)", () => {
  const SLASHED = {
    "a/b": {
      $expression: { operator: "!", target: { $ref: "$args/x" } },
      parameters: [{ name: "x", type: { text: "number" } }],
    },
  } satisfies Record<string, JxStateDefinition>;

  test("finds the formula named a/b, and its insert writes the escaped target", () => {
    expect(calleeEntry("#/state/a~1b", SLASHED)?.name).toBe("a/b");
    const entry = formulaCatalog(SLASHED).find((e) => e.name === "a/b");
    expect(entry?.insert()).toMatchObject({ target: { $ref: "#/state/a~1b" } });
  });

  test("a deep pointer is not a callee", () => {
    expect(calleeEntry("#/state/lineTotal/x", STATE)).toBeUndefined();
  });
});
