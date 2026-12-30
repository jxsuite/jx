// oxlint-disable unicorn/no-thenable -- `then` is the JSON Schema conditional keyword in branch statements (spec §20), not a promise
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { describe, expect, test } from "bun:test";
import { compileStatements, runStatements } from "../src/statements.ts";

import type { JxDispatchStatement, JxExpressionNode, JxStatement } from "@jxsuite/schema/types";
import type { JxScope } from "../src/types.ts";

try {
  GlobalRegistrator.register();
} catch {
  // Already registered
}

const ref = ($ref: string) => ({ $ref });

describe("runStatements — sequential execution", () => {
  test("statements execute in order against the scope", async () => {
    const state: JxScope = { cart: [1], count: 0 };
    await runStatements(
      [
        { operator: "push", target: ref("#/state/cart"), value: 2 },
        { operator: "=", target: ref("#/state/count"), value: ref("#/state/cart/length") },
      ],
      state,
      null,
    );
    expect(state.cart).toEqual([1, 2]);
    expect(state.count).toBe(2);
  });

  test("synchronous bodies complete before the returned promise settles", () => {
    const state: JxScope = { n: 0 };
    void runStatements([{ operator: "=", target: ref("#/state/n"), value: 1 }], state, null);
    // Async functions run synchronously until the first await.
    expect(state.n).toBe(1);
  });

  test("a thenable statement result is awaited before the next statement", async () => {
    const order: string[] = [];
    const state: JxScope = {
      later: () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            order.push("async");
            resolve();
          }, 5);
        }),
      mark: () => order.push("sync"),
    };
    await runStatements(
      [
        { operator: "call", target: ref("#/state/later"), value: [] },
        { operator: "call", target: ref("#/state/mark"), value: [] },
      ],
      state,
      null,
    );
    expect(order).toEqual(["async", "sync"]);
  });
});

describe("runStatements — if / then / else", () => {
  const body: JxStatement[] = [
    {
      if: { operator: ">", target: ref("#/state/n"), value: 10 },
      then: [{ operator: "=", target: ref("#/state/label"), value: "big" }],
      else: [{ operator: "=", target: ref("#/state/label"), value: "small" }],
    },
  ];

  test("takes then on truthy test, else otherwise", async () => {
    const big: JxScope = { label: "", n: 11 };
    await runStatements(body, big, null);
    expect(big.label).toBe("big");

    const small: JxScope = { label: "", n: 3 };
    await runStatements(body, small, null);
    expect(small.label).toBe("small");
  });

  test("missing else is a no-op", async () => {
    const state: JxScope = { label: "unchanged", n: 3 };
    await runStatements(
      [
        {
          if: { operator: ">", target: ref("#/state/n"), value: 10 },
          then: [{ operator: "=", target: ref("#/state/label"), value: "big" }],
        },
      ],
      state,
      null,
    );
    expect(state.label).toBe("unchanged");
  });
});

describe("runStatements — $switch / cases", () => {
  const body: JxStatement[] = [
    {
      $switch: ref("#/state/status"),
      cases: {
        error: [{ operator: "=", target: ref("#/state/message"), value: "failed" }],
        ok: [{ operator: "=", target: ref("#/state/message"), value: "done" }],
      },
      default: [{ operator: "=", target: ref("#/state/message"), value: "unknown" }],
    },
  ];

  test("runs the matched case by string form, else default", async () => {
    const ok: JxScope = { message: "", status: "ok" };
    await runStatements(body, ok, null);
    expect(ok.message).toBe("done");

    const other: JxScope = { message: "", status: "pending" };
    await runStatements(body, other, null);
    expect(other.message).toBe("unknown");
  });
});

describe("runStatements — dispatchEvent", () => {
  test("dispatches a CustomEvent with CustomEventInit members on the target", async () => {
    const el = document.createElement("div");
    let seen: CustomEvent | null = null;
    el.addEventListener("cart-changed", (e) => {
      if (e instanceof CustomEvent) {
        seen = e;
      }
    });
    await runStatements(
      [
        {
          bubbles: true,
          composed: true,
          detail: ref("#/state/cart"),
          dispatchEvent: "cart-changed",
        },
      ],
      { cart: [1, 2] },
      null,
      { target: el },
    );
    expect(seen).not.toBeNull();
    expect(seen!.detail).toEqual([1, 2]);
    expect(seen!.bubbles).toBe(true);
    expect(seen!.composed).toBe(true);
  });

  test("defaults the target to event.currentTarget; no target is a no-op", async () => {
    const el = document.createElement("button");
    let seen = false;
    el.addEventListener("done", () => {
      seen = true;
    });
    // A real Event whose `currentTarget` reads as `el`, as it does while a listener on `el` runs.
    const event = Object.defineProperty(new Event("click"), "currentTarget", { value: el });
    await runStatements([{ dispatchEvent: "done" }], {}, event);
    expect(seen).toBe(true);
    // Without event or target, nothing throws.
    await runStatements([{ dispatchEvent: "done" }], {}, null);
  });
});

describe("runStatements — $args", () => {
  test("args resolve through $args/ refs in the body", async () => {
    const state: JxScope = { cart: [] };
    await runStatements(
      [{ operator: "push", target: ref("#/state/cart"), value: ref("$args/item") }],
      state,
      null,
      { args: { item: "apple" } },
    );
    expect(state.cart).toEqual(["apple"]);
  });
});

describe("compileStatements — source shapes and equivalence", () => {
  test("expression statements compile with trailing semicolons", () => {
    const source = compileStatements([{ operator: "push", target: ref("#/state/cart"), value: 3 }]);
    expect(source).toBe("state.cart.push(3);");
  });

  test("if/else compiles to an ECMAScript if statement", () => {
    const source = compileStatements([
      {
        if: { operator: ">", target: ref("#/state/n"), value: 10 },
        then: [{ operator: "=", target: ref("#/state/label"), value: "big" }],
        else: [{ operator: "=", target: ref("#/state/label"), value: "small" }],
      },
    ]);
    expect(source).toContain("if ((state.n > 10)) {");
    expect(source).toContain('state.label = "big";');
    expect(source).toContain("} else {");
    expect(source).toContain('state.label = "small";');
  });

  test("$switch compiles to an ECMAScript switch over the string form", () => {
    const source = compileStatements([
      {
        $switch: ref("#/state/status"),
        cases: { ok: [{ operator: "=", target: ref("#/state/message"), value: "done" }] },
        default: [{ operator: "=", target: ref("#/state/message"), value: "unknown" }],
      },
    ]);
    expect(source).toContain("switch (String(state.status)) {");
    expect(source).toContain('case "ok": {');
    expect(source).toContain("break;");
    expect(source).toContain("default: {");
  });

  test("dispatchEvent compiles to a WHATWG dispatchEvent call", () => {
    const source = compileStatements(
      [{ bubbles: true, detail: ref("#/state/cart"), dispatchEvent: "cart-changed" }],
      { eventParam: "e" },
    );
    expect(source).toBe(
      '(e && e.currentTarget)?.dispatchEvent(new CustomEvent("cart-changed", { detail: state.cart, bubbles: true }));',
    );
  });

  test("dispatchTarget override is honored", () => {
    const source = compileStatements([{ dispatchEvent: "done" }], { dispatchTarget: "this" });
    expect(source).toBe('this?.dispatchEvent(new CustomEvent("done"));');
  });

  test("composed lowers as a CustomEventInit member, like bubbles", () => {
    expect(compileStatements([{ composed: true, dispatchEvent: "done" }])).toBe(
      '(event && event.currentTarget)?.dispatchEvent(new CustomEvent("done", { composed: true }));',
    );
  });

  test("compiled === interpreted for a branching, mutating body", async () => {
    const body: JxStatement[] = [
      { operator: "push", target: ref("#/state/cart"), value: ref("$args/item") },
      {
        if: { operator: ">", target: ref("#/state/cart/length"), value: 2 },
        then: [{ operator: "=", target: ref("#/state/full"), value: true }],
        else: [{ operator: "=", target: ref("#/state/full"), value: false }],
      },
      {
        $switch: ref("#/state/cart/length"),
        cases: { "1": [{ operator: "=", target: ref("#/state/label"), value: "one" }] },
        default: [{ operator: "=", target: ref("#/state/label"), value: "many" }],
      },
    ];

    const interpreted: JxScope = { cart: ["a", "b"], full: false, label: "" };
    await runStatements(body, interpreted, null, { args: { item: "c" } });

    const compiled: JxScope = { cart: ["a", "b"], full: false, label: "" };
    const source = compileStatements(body, { eventParam: "e" });
    new Function("state", "e", "_args", source)(compiled, null, { item: "c" });

    expect(compiled).toEqual(interpreted);
    expect(interpreted.full).toBe(true);
    expect(interpreted.label).toBe("many");
  });
});

describe("runStatements — stopPropagation / preventDefault", () => {
  test("stop the handler's event at the current target and cancel its default", async () => {
    const parent = document.createElement("div");
    const child = document.createElement("button");
    parent.append(child);
    let reached = 0;
    parent.addEventListener("click", () => {
      reached += 1;
    });
    child.addEventListener("click", (e) => {
      void runStatements([{ stopPropagation: true }, { preventDefault: true }], {}, e);
    });
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    child.dispatchEvent(event);
    expect(reached).toBe(0);
    expect(event.defaultPrevented).toBe(true);
  });

  test("a body run without an event has nothing to stop, and does not throw", async () => {
    await runStatements([{ stopPropagation: true }, { preventDefault: true }], {}, null);
  });

  test("both compile to the WHATWG calls on the event parameter", () => {
    expect(compileStatements([{ stopPropagation: true }, { preventDefault: true }])).toBe(
      "event?.stopPropagation();\nevent?.preventDefault();",
    );
    expect(compileStatements([{ preventDefault: true }], { eventParam: "e" })).toBe(
      "e?.preventDefault();",
    );
  });
});

describe("statements — an unrecognised shape", () => {
  /*
   * `statementKind` has no "unknown" answer: a statement carrying none of the five discriminating
   * keys is classified as a dispatch, so the `default:` arm of each switch is unreachable and the
   * dispatch path is what a malformed body actually gets. What a caller can observe is that the body
   * neither throws on it nor halts at it, and that the emitter agrees with the interpreter.
   */
  // A dispatch statement missing its required `dispatchEvent`, which is what a keyless one reads as.
  const malformed: Partial<JxDispatchStatement> & { frobnicate: boolean } = { frobnicate: true };
  /* SAFETY: deliberately unsound. A body arrives as unvalidated document JSON, and the only way to
     hand the interpreter and the emitter a statement with no discriminating key is to claim the
     missing `dispatchEvent` is there; both must still classify it without throwing, which is
     exactly what the tests below assert. */
  const unknown: JxStatement = malformed as JxDispatchStatement;
  const body: JxStatement[] = [unknown, { operator: "=", target: ref("#/state/n"), value: 1 }];

  test("the interpreter treats it as a no-op and runs the rest of the body", async () => {
    const state: JxScope = { n: 0 };
    await runStatements(body, state, null);
    expect(state.n).toBe(1);
  });

  test("the emitter lowers it to the guarded dispatch form, so compiled === interpreted", () => {
    const source = compileStatements(body, { eventParam: "e" });
    // One line per statement; the optional chain is what makes it a no-op without an event.
    expect(source.split("\n")).toHaveLength(2);
    expect(source).toContain("?.dispatchEvent(new CustomEvent(");
    const state: JxScope = { n: 0 };
    new Function("state", "e", source)(state, null);
    expect(state.n).toBe(1);
  });
});

const tick = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

describe("runStatements — suspension (spec §20.2)", () => {
  test("a statement after a synchronous branch runs before runStatements returns", () => {
    const state: JxScope = { a: 0, b: 0 };
    void runStatements(
      [
        { if: true, then: [{ operator: "=", target: ref("#/state/a"), value: 1 }] },
        { operator: "=", target: ref("#/state/b"), value: 1 },
      ],
      state,
      null,
    );
    expect(state.b).toBe(1);
  });

  test("a thenable call inside a branch holds the statements after the branch", async () => {
    const order: string[] = [];
    const state: JxScope = {
      later: () => tick(5).then(() => order.push("async")),
      mark: () => order.push("after"),
    };
    await runStatements(
      [
        { if: true, then: [{ operator: "call", target: ref("#/state/later"), value: [] }] },
        { operator: "call", target: ref("#/state/mark"), value: [] },
      ],
      state,
      null,
    );
    expect(order).toEqual(["async", "after"]);
  });

  test("a thenable call inside a $switch case holds the statements after it", async () => {
    const order: string[] = [];
    const state: JxScope = {
      later: () => tick(5).then(() => order.push("async")),
      mark: () => order.push("after"),
    };
    await runStatements(
      [
        {
          $switch: "go",
          cases: { go: [{ operator: "call", target: ref("#/state/later"), value: [] }] },
        },
        { operator: "call", target: ref("#/state/mark"), value: [] },
      ],
      state,
      null,
    );
    expect(order).toEqual(["async", "after"]);
  });

  test("an assignment whose value is a call stores the settled result", async () => {
    const state: JxScope = { load: () => tick(5).then(() => 42), x: 0 };
    const run = runStatements(
      [
        {
          operator: "=",
          target: ref("#/state/x"),
          value: { operator: "call", target: ref("#/state/load"), value: [] },
        },
      ],
      state,
      null,
    );
    expect(state.x).toBe(0);
    await run;
    expect(state.x).toBe(42);
  });

  test("a compound capture applies its operator to the settled value", async () => {
    const state: JxScope = { load: () => tick(1).then(() => 2), x: 40 };
    await runStatements(
      [
        {
          operator: "+=",
          target: ref("#/state/x"),
          value: { operator: "call", target: ref("#/state/load"), value: [] },
        },
      ],
      state,
      null,
    );
    expect(state.x).toBe(42);
  });

  test("a synchronous capture assigns before the call returns, and the call runs once", () => {
    let calls = 0;
    const state: JxScope = {
      load: () => {
        calls += 1;
        return 7;
      },
      x: 0,
    };
    void runStatements(
      [
        {
          operator: "=",
          target: ref("#/state/x"),
          value: { operator: "call", target: ref("#/state/load"), value: [] },
        },
      ],
      state,
      null,
    );
    expect(state.x).toBe(7);
    expect(calls).toBe(1);
  });

  test("a bare thenable that is not a promise is adopted", async () => {
    const state: JxScope = {
      load: () => ({
        // oxlint-disable-next-line unicorn/no-thenable -- the case under test is a non-promise thenable
        then(resolve: (v: number) => void) {
          setTimeout(() => resolve(5), 1);
        },
      }),
      x: 0,
    };
    await runStatements(
      [
        {
          operator: "=",
          target: ref("#/state/x"),
          value: { operator: "call", target: ref("#/state/load"), value: [] },
        },
      ],
      state,
      null,
    );
    expect(state.x).toBe(5);
  });

  test("a rejected call rejects the body and stops it", async () => {
    const state: JxScope = {
      boom: () => Promise.reject(new Error("no")),
      n: 0,
    };
    const run = runStatements(
      [
        { operator: "call", target: ref("#/state/boom"), value: [] },
        { operator: "=", target: ref("#/state/n"), value: 1 },
      ],
      state,
      null,
    );
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime.
    await expect(run).rejects.toThrow("no");
    expect(state.n).toBe(0);
  });

  test("an operand is never awaited", () => {
    const promise = Promise.resolve(1);
    const state: JxScope = { list: [], make: () => promise, n: 0 };
    void runStatements(
      [
        {
          operator: "push",
          target: ref("#/state/list"),
          value: { operator: "call", target: ref("#/state/make"), value: [] },
        },
        { operator: "=", target: ref("#/state/n"), value: 1 },
      ],
      state,
      null,
    );
    expect(state.list).toEqual([promise]);
    expect(state.n).toBe(1);
  });

  test("dispatchEvent after a suspension dispatches from the target the body started on", async () => {
    const el = document.createElement("div");
    const seen: string[] = [];
    el.addEventListener("done", () => seen.push("done"));
    const state: JxScope = { later: () => tick(5) };
    const event = new Event("click");
    // The platform clears currentTarget once dispatch ends; model it with a getter that goes null.
    let live = true;
    Object.defineProperty(event, "currentTarget", { get: () => (live ? el : null) });
    const run = runStatements(
      [{ operator: "call", target: ref("#/state/later"), value: [] }, { dispatchEvent: "done" }],
      state,
      event,
    );
    live = false;
    await run;
    expect(seen).toEqual(["done"]);
  });

  test("a verb before the first suspension acts; after it, the event has already propagated", async () => {
    const state: JxScope = { later: () => tick(1) };
    const before = new Event("x", { cancelable: true });
    await runStatements(
      [{ preventDefault: true }, { operator: "call", target: ref("#/state/later"), value: [] }],
      state,
      before,
    );
    expect(before.defaultPrevented).toBe(true);

    const stopped: string[] = [];
    const parent = document.createElement("div");
    const child = document.createElement("button");
    parent.append(child);
    parent.addEventListener("x", () => stopped.push("parent"));
    child.addEventListener("x", (ev) => {
      void runStatements(
        [{ stopPropagation: true }, { operator: "call", target: ref("#/state/later"), value: [] }],
        state,
        ev,
      );
    });
    child.dispatchEvent(new Event("x", { bubbles: true }));
    expect(stopped).toEqual([]);

    const late: string[] = [];
    const parent2 = document.createElement("div");
    const child2 = document.createElement("button");
    parent2.append(child2);
    parent2.addEventListener("x", () => late.push("parent"));
    child2.addEventListener("x", (ev) => {
      void runStatements(
        [{ operator: "call", target: ref("#/state/later"), value: [] }, { stopPropagation: true }],
        state,
        ev,
      );
    });
    child2.dispatchEvent(new Event("x", { bubbles: true }));
    expect(late).toEqual(["parent"]);
    await tick(5);
  });

  test("a verb ignores a second argument that is not an event", async () => {
    // A lifecycle hook receives its host where the event goes: it has a tagName, no verbs.
    const host = Object.assign(new Event("mount"), {
      preventDefault: undefined,
      stopPropagation: undefined,
      tagName: "SECTION",
    });
    const state: JxScope = { tag: "" };
    await runStatements(
      [
        { stopPropagation: true },
        { preventDefault: true },
        { operator: "=", target: ref("#/state/tag"), value: ref("event#/tagName") },
      ],
      state,
      host,
    );
    expect(state.tag).toBe("SECTION");
  });
});

describe("compileStatements — suspension", () => {
  const call: JxStatement = { operator: "call", target: ref("#/state/load"), value: [] };
  const opts = { eventParam: "e", statePrefix: "state" };

  test("a call statement compiles to a conditional await", () => {
    expect(compileStatements([call], opts)).toBe(
      '{ const $jxr = state.load(); if (typeof $jxr?.then === "function") await $jxr; }',
    );
  });

  test("a capture into a nested path assigns through the plain accessor", async () => {
    const value: JxExpressionNode = { operator: "call", target: ref("#/state/load"), value: [] };
    const source = compileStatements(
      [{ operator: "=", target: ref("#/state/form/name"), value }],
      opts,
    );
    expect(source).toContain("state.form.name = $jxr;");
    const state = { form: { name: "" }, load: () => Promise.resolve("Ada") };
    // SAFETY: the source is an async function expression over `state`, so evaluating it yields one.
    const run = new Function(`return async (state) => { ${source} }`)() as (
      scope: typeof state,
    ) => Promise<void>;
    await run(state);
    expect(state.form.name).toBe("Ada");
  });

  test("a capture compiles to await-then-assign", () => {
    const value: JxExpressionNode = { operator: "call", target: ref("#/state/load"), value: [] };
    expect(compileStatements([{ operator: "=", target: ref("#/state/x"), value }], opts)).toBe(
      '{ let $jxr = state.load(); if (typeof $jxr?.then === "function") $jxr = await $jxr; state.x = $jxr; }',
    );
    expect(
      compileStatements([{ operator: "+=", target: ref("#/state/x"), value }], opts),
    ).toContain("state.x += $jxr; }");
  });

  test("a body without a call compiles with no await and no prologue", () => {
    const out = compileStatements(
      [
        { if: true, then: [{ operator: "=", target: ref("#/state/a"), value: 1 }] },
        { dispatchEvent: "done" },
      ],
      opts,
    );
    expect(out).not.toContain("await");
    expect(out).not.toContain("$jxt");
  });

  test("a body that may suspend and dispatches reads its target once, on entry", () => {
    const out = compileStatements(
      [
        call,
        {
          $switch: ref("#/state/k"),
          cases: { a: [{ dispatchEvent: "done" }] },
          default: [{ if: true, then: [{ dispatchEvent: "other" }], else: [] }],
        },
      ],
      opts,
    );
    expect(out.split("\n")[0]).toBe("const $jxt = (e && e.currentTarget);");
    expect(out).toContain('$jxt?.dispatchEvent(new CustomEvent("done"));');
    expect(out.match(/const \$jxt/g)).toHaveLength(1);
  });

  test("a given dispatchTarget seeds the prologue", () => {
    const out = compileStatements([call, { dispatchEvent: "done" }], {
      ...opts,
      dispatchTarget: "this",
      indent: "  ",
    });
    expect(out.split("\n")[0]).toBe("  const $jxt = this;");
  });

  test("a suspension in a switch default or an else branch is found", () => {
    const body: JxStatement[] = [
      { if: false, then: [], else: [call] },
      { $switch: "k", cases: {}, default: [call] },
      { dispatchEvent: "x" },
    ];
    expect(compileStatements(body, opts).startsWith("const $jxt")).toBe(true);
    expect(
      compileStatements(
        [
          { $switch: "k", cases: { a: [call] }, default: [{ dispatchEvent: "d" }] },
          { if: true, then: [], else: [{ dispatchEvent: "x" }] },
        ],
        opts,
      ).startsWith("const $jxt"),
    ).toBe(true);
  });

  test("compiled === interpreted for a suspending body", async () => {
    const body: JxStatement[] = [
      { operator: "call", target: ref("#/state/later"), value: ["a"] },
      {
        if: ref("#/state/flag"),
        then: [
          {
            operator: "=",
            target: ref("#/state/got"),
            value: { operator: "call", target: ref("#/state/fetch"), value: [] },
          },
        ],
      },
      { operator: "push", target: ref("#/state/log"), value: ref("#/state/got") },
      { dispatchEvent: "done", detail: ref("#/state/got") },
    ];
    const make = () => {
      const log: JxScope[string][] = [];
      const order: string[] = [];
      const state: JxScope = {
        fetch: () => tick(2).then(() => 9),
        flag: true,
        got: 0,
        later: (v: string) => tick(2).then(() => order.push(v)),
        log,
      };
      return { log, order, state };
    };
    const run = async (compiled: boolean) => {
      const { log, order, state } = make();
      const el = document.createElement("div");
      const seen: unknown[] = [];
      el.addEventListener("done", (ev) => seen.push(ev instanceof CustomEvent ? ev.detail : null));
      const event = new Event("click");
      let live = true;
      Object.defineProperty(event, "currentTarget", { get: () => (live ? el : null) });
      let pending: Promise<void>;
      if (compiled) {
        const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
        const fn = new AsyncFunction(
          "state",
          "e",
          compileStatements(body, { eventParam: "e", statePrefix: "state" }),
        );
        pending = fn(state, event);
      } else {
        pending = runStatements(body, state, event);
      }
      live = false;
      await pending;
      return { final: state.got, log, order, seen };
    };
    const interpreted = await run(false);
    const compiled = await run(true);
    expect(compiled).toEqual(interpreted);
    expect(interpreted.seen).toEqual([9]);
    expect(interpreted.log).toEqual([9]);
  });
});
