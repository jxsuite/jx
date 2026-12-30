import { describe, expect, test } from "bun:test";
import {
  CALL_DEPTH_EXCEEDED,
  MAX_CALL_DEPTH,
  compileExpression,
  evaluateExpression,
} from "@jxsuite/runtime/expression";
import { compileClient } from "../src/targets/compile-client";
import { compile, compileElement } from "../src/compiler";
import {
  FORMULA_GUARD,
  assertExpressionRules,
  assertNoCallCycles,
  buildInitialScope,
  callCycleMessage,
  emitFormulaFn,
  formulaGuardSource,
  hasCallableEntries,
} from "../src/shared";
import { isFunction } from "@jxsuite/schema/guards";
import type { JsonValue, JxExpressionNode } from "@jxsuite/schema/types";
import type { JxScope } from "@jxsuite/runtime/types";

/** A lowered state handler, invoked as `(state, event)`; the bodies under test never read the event. */
type StateHandler = (state: JxScope, event: Event | null) => void;
/** A lowered named formula, invoked with positional JSON arguments. */
type NamedFormula = (...args: JsonValue[]) => JsonValue;

/** Fail the test unless the scope entry was lowered to a callable handler. */
function assertStateHandler(value: unknown): asserts value is StateHandler {
  expect(typeof value).toBe("function");
}

/** Fail the test unless the scope entry was lowered to a callable formula. */
function assertNamedFormula(value: unknown): asserts value is NamedFormula {
  expect(typeof value).toBe("function");
}

// ─── compileExpression unit tests ────────────────────────────────────────────

describe("compileExpression — unary operators", () => {
  test("! negation", () => {
    const node = { operator: "!", target: { $ref: "#/state/flag" } };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("!(s.flag)");
  });

  test("- negation", () => {
    const node = { operator: "-", target: { $ref: "#/state/count" } };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("-(s.count)");
  });
});

describe("compileExpression — binary operators", () => {
  test("addition", () => {
    const node = {
      operator: "+",
      target: { $ref: "#/state/a" },
      value: { $ref: "#/state/b" },
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("(s.a + s.b)");
  });

  test("comparison ===", () => {
    const node = {
      operator: "===",
      target: { $ref: "#/state/count" },
      value: 0,
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("(s.count === 0)");
  });

  test("nested binary", () => {
    const node = {
      operator: "+",
      target: { $ref: "#/state/a" },
      value: { operator: "*", target: { $ref: "#/state/b" }, value: 2 },
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("(s.a + (s.b * 2))");
  });

  test("logical &&", () => {
    const node = {
      operator: "&&",
      target: { $ref: "#/state/a" },
      value: { $ref: "#/state/b" },
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("(s.a && s.b)");
  });
});

describe("compileExpression — assignment operators", () => {
  test("simple =", () => {
    const node = { operator: "=", target: { $ref: "#/state/count" }, value: 0 };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("s.count = 0");
  });

  test("+= compound", () => {
    const node = {
      operator: "+=",
      target: { $ref: "#/state/count" },
      value: 1,
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("s.count += 1");
  });

  test("= with event# ref", () => {
    const node = {
      operator: "=",
      target: { $ref: "#/state/name" },
      value: { $ref: "event#/target/value" },
    };
    expect(compileExpression(node, { eventParam: "e", statePrefix: "s" })).toBe(
      "s.name = e.target?.value",
    );
  });

  test("= toggle with nested !", () => {
    const node = {
      operator: "=",
      target: { $ref: "#/state/dark" },
      value: { operator: "!", target: { $ref: "#/state/dark" } },
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("s.dark = !(s.dark)");
  });
});

describe("compileExpression — array methods", () => {
  test("push", () => {
    const node = {
      operator: "push",
      target: { $ref: "#/state/items" },
      value: { $ref: "$map/item" },
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("s.items.push(_item)");
  });

  test("pop", () => {
    const node = { operator: "pop", target: { $ref: "#/state/items" } };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("s.items.pop()");
  });

  test("splice with array args", () => {
    const node = {
      operator: "splice",
      target: { $ref: "#/state/items" },
      value: [{ $ref: "$map/index" }, 1],
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("s.items.splice(_index, 1)");
  });

  test("unshift", () => {
    const node = {
      operator: "unshift",
      target: { $ref: "#/state/items" },
      value: "new",
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe('s.items.unshift("new")');
  });
});

describe("compileExpression — aggregates", () => {
  test("reduce: sum", () => {
    const node = {
      initial: 0,
      operator: "reduce",
      target: { $ref: "#/state/nums" },
      value: {
        operator: "+",
        target: { $ref: "$reduce/acc" },
        value: { $ref: "$map/item" },
      },
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe(
      "s.nums.reduce((_acc, _item, _index) => (_acc + _item), 0)",
    );
  });

  test("map: double", () => {
    const node = {
      operator: "map",
      target: { $ref: "#/state/nums" },
      value: { operator: "*", target: { $ref: "$map/item" }, value: 2 },
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe(
      "s.nums.map((_item, _index) => (_item * 2))",
    );
  });

  test("filter: keep > 0", () => {
    const node = {
      operator: "filter",
      target: { $ref: "#/state/items" },
      value: { operator: ">", target: { $ref: "$map/item" }, value: 0 },
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe(
      "s.items.filter((_item, _index) => (_item > 0))",
    );
  });

  test("reduce: cart total (nested multiply)", () => {
    const node = {
      initial: 0,
      operator: "reduce",
      target: { $ref: "#/state/cart" },
      value: {
        operator: "+",
        target: { $ref: "$reduce/acc" },
        value: {
          operator: "*",
          target: { $ref: "$map/item/price" },
          value: { $ref: "$map/item/qty" },
        },
      },
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe(
      "s.cart.reduce((_acc, _item, _index) => (_acc + (_item?.price * _item?.qty)), 0)",
    );
  });
});

describe("compileExpression — $ref schemes", () => {
  test("$map/item nested path", () => {
    const node = {
      operator: "+",
      target: { $ref: "$map/item/price" },
      value: 0,
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("(_item?.price + 0)");
  });

  test("$map/index", () => {
    const node = { operator: "+", target: { $ref: "$map/index" }, value: 1 };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("(_index + 1)");
  });

  test("event# nested path", () => {
    const node = {
      operator: "=",
      target: { $ref: "#/state/x" },
      value: { $ref: "event#/detail/id" },
    };
    expect(compileExpression(node, { eventParam: "ev", statePrefix: "s" })).toBe(
      "s.x = ev.detail?.id",
    );
  });

  test("window#", () => {
    const node = {
      operator: "+",
      target: { $ref: "window#/innerWidth" },
      value: 0,
    };
    expect(compileExpression(node, { statePrefix: "s" })).toBe("(window.innerWidth + 0)");
  });
});

// ─── compileElement integration ──────────────────────────────────────────────

describe("compileElement — $expression state entries", () => {
  test("mutating expression emits handler function", async () => {
    const result = await compileElement({
      children: [],
      state: {
        count: 0,
        increment: {
          $expression: {
            operator: "+=",
            target: { $ref: "#/state/count" },
            value: 1,
          },
        },
      },
      tagName: "test-expr-handler",
    });
    const { content } = result.files[0]!;
    expect(content).toContain("this.state.increment = (s, e) => { s.count += 1; };");
  });

  test("pure expression emits computed", async () => {
    const result = await compileElement({
      children: [],
      state: {
        a: 3,
        b: 4,
        sum: {
          $expression: {
            operator: "+",
            target: { $ref: "#/state/a" },
            value: { $ref: "#/state/b" },
          },
        },
      },
      tagName: "test-expr-computed",
    });
    const { content } = result.files[0]!;
    expect(content).toContain("this.state.sum = computed(() => (this.state.a + this.state.b));");
  });

  test("inline $expression on event emits @event handler", async () => {
    const result = await compileElement({
      children: [
        {
          onclick: {
            $expression: {
              operator: "+=",
              target: { $ref: "#/state/count" },
              value: 1,
            },
          },
          tagName: "button",
          textContent: "Click",
        },
      ],
      state: { count: 0 },
      tagName: "test-expr-inline",
    });
    const { content } = result.files[0]!;
    expect(content).toContain('@click="${(e) => { s.count += 1; }}"');
  });

  test("toggle expression compiles correctly", async () => {
    const result = await compileElement({
      children: [],
      state: {
        dark: false,
        toggleDark: {
          $expression: {
            operator: "=",
            target: { $ref: "#/state/dark" },
            value: { operator: "!", target: { $ref: "#/state/dark" } },
          },
        },
      },
      tagName: "test-expr-toggle",
    });
    const { content } = result.files[0]!;
    expect(content).toContain("this.state.toggleDark = (s, e) => { s.dark = !(s.dark); };");
  });

  test("reduce aggregate emits computed", async () => {
    const result = await compileElement({
      children: [],
      state: {
        nums: [1, 2, 3],
        total: {
          $expression: {
            initial: 0,
            operator: "reduce",
            target: { $ref: "#/state/nums" },
            value: {
              operator: "+",
              target: { $ref: "$reduce/acc" },
              value: { $ref: "$map/item" },
            },
          },
        },
      },
      tagName: "test-expr-reduce",
    });
    const { content } = result.files[0]!;
    expect(content).toContain(
      "this.state.total = computed(() => this.state.nums.reduce((_acc, _item, _index) => (_acc + _item), 0));",
    );
  });
});

// ─── buildInitialScope (static) ──────────────────────────────────────────────

describe("buildInitialScope — $expression", () => {
  test("pure expression evaluates at build time", () => {
    const scope = buildInitialScope({
      a: 3,
      b: 4,
      sum: {
        $expression: {
          operator: "+",
          target: { $ref: "#/state/a" },
          value: { $ref: "#/state/b" },
        },
      },
    });
    expect(scope.sum).toBe(7);
  });

  test("mutating expression becomes a function", () => {
    const scope = buildInitialScope({
      count: 0,
      increment: {
        $expression: {
          operator: "+=",
          target: { $ref: "#/state/count" },
          value: 1,
        },
      },
    });
    const { increment } = scope;
    assertStateHandler(increment);
    increment(scope, null);
    expect(scope.count).toBe(1);
  });

  test("$expression not treated as plain object", () => {
    const scope = buildInitialScope({
      on: false,
      toggle: {
        $expression: {
          operator: "=",
          target: { $ref: "#/state/on" },
          value: { operator: "!", target: { $ref: "#/state/on" } },
        },
      },
    });
    expect(isFunction(scope.toggle)).toBe(true);
  });
});

// ─── Named formulas (call operator, spec §19.4c) ─────────────────────────────

describe("named formulas — compiler integration", () => {
  const lineTotal = {
    $expression: {
      operator: "*",
      target: { $ref: "$args/price" },
      value: { $ref: "$args/qty" },
    },
    parameters: [{ name: "price" }, { name: "qty", default: 1 }],
  };

  test("compileElement emits a scope callable for a named formula", async () => {
    const result = await compileElement({
      children: [],
      state: {
        lineTotal,
        total: {
          $expression: {
            operator: "call",
            target: { $ref: "#/state/lineTotal" },
            value: [3, 4],
          },
        },
      },
      tagName: "test-named-formula",
    });
    const { content } = result.files[0]!;
    expect(content).toContain("this.state.lineTotal = (..._a) => __jxFormula(() => {");
    expect(content).toContain('"price": _a[0]');
    expect(content).toContain('"qty": _a[1] === undefined ? 1 : _a[1]');
    expect(content).toContain("this.state.total = computed(() => this.state.lineTotal(3, 4));");
  });

  const cycle = {
    a: {
      $expression: { operator: "call", target: { $ref: "#/state/b" }, value: [] },
      parameters: ["x"],
    },
    b: {
      $expression: { operator: "call", target: { $ref: "#/state/a" }, value: [] },
      parameters: ["x"],
    },
  };
  const cycleMessage = "$expression: call cycle a → b → a: a named formula may not reach itself";

  test("buildInitialScope rejects a call cycle with its path", () => {
    expect(() => buildInitialScope(cycle)).toThrow(cycleMessage);
    expect(callCycleMessage(["a", "b", "a"])).toBe(`${cycleMessage} (spec.md §19.4c)`);
    expect(() => assertNoCallCycles({ lineTotal })).not.toThrow();
  });

  test("compileElement rejects a call cycle", async () => {
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(
      compileElement({ children: [], state: cycle, tagName: "test-cycle" }),
    ).rejects.toThrow(cycleMessage);
  });

  test("compile() of a client-target document rejects a call cycle", () => {
    expect(() =>
      compileClient({ children: [], state: cycle, tagName: "div" }, { title: "T" }),
    ).toThrow(cycleMessage);
  });

  test("a module with a callable entry carries the guard once, and one without carries none", async () => {
    const withFormula = await compileElement({
      children: [],
      state: { lineTotal },
      tagName: "test-guarded",
    });
    const without = await compileElement({
      children: [],
      state: { n: 1 },
      tagName: "test-unguarded",
    });
    const guard = (js: string) => js.split("function __jxFormula(").length - 1;
    expect(guard(withFormula.files[0]!.content)).toBe(1);
    expect(guard(without.files[0]!.content)).toBe(0);
    const client = compileClient(
      { children: [], state: { lineTotal }, tagName: "div" },
      {
        title: "T",
      },
    ).files[0]!.content;
    expect(guard(client)).toBe(1);
    const bare = compileClient({ children: [], state: { n: 1 }, tagName: "div" }, { title: "T" })
      .files[0]!.content;
    expect(guard(bare)).toBe(0);
    expect(hasCallableEntries({ lineTotal })).toBe(true);
    expect(hasCallableEntries({ n: 1 })).toBe(false);
  });

  test("the inlined guard agrees with the interpreter", () => {
    // SAFETY: the source declares `__jxFormula(run)` and returns it, a function of one callback.
    const guard = new Function(`${formulaGuardSource()}\nreturn ${FORMULA_GUARD};`)() as <T>(
      run: () => T,
    ) => T;
    const nest = (n: number): number => (n === 0 ? 0 : guard(() => nest(n - 1)) + 1);
    expect(nest(MAX_CALL_DEPTH)).toBe(MAX_CALL_DEPTH);
    expect(() => nest(MAX_CALL_DEPTH + 1)).toThrow(CALL_DEPTH_EXCEEDED);
    expect(nest(2)).toBe(2);
  });

  test("emitFormulaFn's callable round-trips to the interpreted result", () => {
    const body = compileExpression(lineTotal.$expression);
    // SAFETY: the source evaluates to the positional callable `emitFormulaFn` wrote.
    const build = new Function(
      `${formulaGuardSource()}\nreturn ${emitFormulaFn(lineTotal, body)};`,
    ) as () => (...args: number[]) => number;
    const fn = build();
    for (const args of [[3], [3, 4]]) {
      const call: JxExpressionNode = {
        operator: "call",
        target: { $ref: "#/state/lineTotal" },
        value: args,
      };
      const expected = evaluateExpression(call, { lineTotal }, null);
      expect(Object.is(fn(...args), expected)).toBe(true);
    }
  });

  test("buildInitialScope lowers a named formula to a callable; call sites evaluate", () => {
    const scope = buildInitialScope({
      lineTotal,
      total: {
        $expression: {
          operator: "call",
          target: { $ref: "#/state/lineTotal" },
          value: [3, 4],
        },
      },
    });
    expect(isFunction(scope.lineTotal)).toBe(true);
    expect(scope.total).toBe(12);
  });

  test("buildInitialScope named formula honors parameter defaults", () => {
    const scope = buildInitialScope({ lineTotal });
    const { lineTotal: formula } = scope;
    assertNamedFormula(formula);
    expect(formula(5)).toBe(5);
  });
});

// ─── Structured function bodies (spec §20) — compiler integration ────────────

describe("structured bodies — compileElement", () => {
  test("statement-array body compiles to a handler with dispatchEvent on the instance", async () => {
    const result = await compileElement({
      children: [],
      state: {
        cart: { default: [] },
        addToCart: {
          $prototype: "Function",
          body: [
            { operator: "push", target: { $ref: "#/state/cart" }, value: 1 },
            {
              if: { operator: ">", target: { $ref: "#/state/cart/length" }, value: 2 },
              // oxlint-disable-next-line unicorn/no-thenable -- `then` is the JSON Schema conditional keyword (spec §20), not a promise
              then: [{ dispatchEvent: "cart-full" }],
            },
            { dispatchEvent: "cart-changed", detail: { $ref: "#/state/cart" }, bubbles: true },
          ],
        },
      },
      tagName: "test-structured-body",
    });
    const { content } = result.files[0]!;
    expect(content).toContain("this.state.addToCart = async (s, e) => {");
    expect(content).toContain("this.state.cart.push(1);");
    expect(content).toContain("if ((this.state.cart?.length > 2)) {");
    expect(content).toContain('this?.dispatchEvent(new CustomEvent("cart-full"));');
    expect(content).toContain(
      'this?.dispatchEvent(new CustomEvent("cart-changed", { detail: this.state.cart, bubbles: true }));',
    );
  });
});

describe("structured bodies — lifecycle hooks", () => {
  test("a lifecycle hook's structured body takes no event", async () => {
    const result = await compileElement({
      children: [],
      state: {
        n: 0,
        onMount: {
          $prototype: "Function",
          body: [
            { stopPropagation: true },
            { operator: "+=", target: { $ref: "#/state/n" }, value: 1 },
          ],
        },
      },
      tagName: "test-lifecycle-body",
    });
    const { content } = result.files[0]!;
    expect(content).toContain("this.state.onMount = async (s) => {");
    expect(content).toContain("const e = null;");
  });
});

describe("structured bodies — parameterised compileElement", () => {
  const addToCart = (extra: { parameters?: string[]; arguments?: string[] }) => ({
    children: [],
    state: {
      cart: { default: [] },
      addToCart: {
        $prototype: "Function",
        body: [
          { operator: "push", target: { $ref: "#/state/cart" }, value: { $ref: "$args/item" } },
          { dispatchEvent: "cart-changed" },
        ],
        ...extra,
      },
    },
    tagName: "test-param-body",
  });

  test("a parameterised statement body compiles to a positional callable", async () => {
    const result = await compileElement(addToCart({ parameters: ["item"] }));
    const { content } = result.files[0]!;
    expect(content).toContain("this.state.addToCart = async (..._a) => __jxFormula(async () => {");
    expect(content).toContain('const _args = { "item": _a[0] };');
    expect(content).toContain("const e = null;");
    expect(content).toContain("this.state.cart.push(_args.item);");
    expect(content).toContain("this?.dispatchEvent(");
    expect(content).not.toContain("this.state.addToCart = (s, e) =>");
  });

  test("an empty parameters list or arguments alone leaves a handler", async () => {
    for (const extra of [{ parameters: [] }, { arguments: ["item"] }]) {
      const result = await compileElement(addToCart(extra));
      const { content } = result.files[0]!;
      expect(content).toContain("this.state.addToCart = async (s, e) => {");
    }
  });
});

describe("structured bodies — buildInitialScope", () => {
  test("a parameterised statement body lowers to a positional callable", () => {
    const scope = buildInitialScope({
      cart: [],
      addToCart: {
        $prototype: "Function",
        body: [
          { operator: "push", target: { $ref: "#/state/cart" }, value: { $ref: "$args/item" } },
          { operator: "push", target: { $ref: "#/state/cart" }, value: { $ref: "$args/qty" } },
        ],
        parameters: ["item", { name: "qty", default: 2 }],
      },
    });
    const { addToCart } = scope;
    assertNamedFormula(addToCart);
    addToCart("apple");
    expect(scope.cart).toEqual(["apple", 2]);
  });

  test("statement-array body lowers to a handler that mutates the scope", () => {
    const scope = buildInitialScope({
      count: 0,
      bump: {
        $prototype: "Function",
        body: [{ operator: "+=", target: { $ref: "#/state/count" }, value: 5 }],
      },
    });
    const { bump } = scope;
    assertStateHandler(bump);
    bump(scope, null);
    expect(scope.count).toBe(5);
  });
});

describe("expression rules at build time (spec §19.3 to §19.5)", () => {
  const push = { operator: "push", target: { $ref: "#/state/list" }, value: 1 };

  test("compile() refuses an unknown operator, a mutating operand and a computed reading event#/, naming each pointer", async () => {
    const documents = [
      {
        state: { bad: { $expression: { operator: "typeof", target: 1 } } },
        tagName: "div",
        pointer: "/state/bad/$expression",
        text: 'unknown operator "typeof"',
      },
      {
        state: { list: [], bad: { $expression: { operator: "+", target: push, value: 0 } } },
        tagName: "div",
        pointer: "/state/bad/$expression/target",
        text: '"push" writes to its target',
      },
      {
        state: {
          bad: { $expression: { operator: "!", target: { $ref: "event#/target/checked" } } },
        },
        tagName: "div",
        pointer: "/state/bad/$expression/target",
        text: "a computed entry runs with no event",
      },
    ];
    for (const { pointer, text, ...doc } of documents) {
      const failure = await compile(doc).then(
        () => "",
        (error: Error) => error.message,
      );
      expect(failure).toContain("expression rules (spec.md §19):");
      expect(failure).toContain(pointer);
      expect(failure).toContain(text);
    }
  });

  test("compileElement refuses a component that breaks a rule", async () => {
    const failure = await compileElement({
      state: { list: [], bad: { $expression: { operator: "!", target: push } } },
      tagName: "x-bad",
    }).then(
      () => "",
      (error: Error) => error.message,
    );
    expect(failure).toContain("/state/bad/$expression/target");
  });

  test("assertExpressionRules is silent on a clean document", () => {
    expect(() =>
      assertExpressionRules({
        state: { list: [], add: { $expression: push } },
        tagName: "div",
      }),
    ).not.toThrow();
  });
});
