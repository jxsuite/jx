/**
 * Prerender-runtime-state.test.ts — build-time template evaluation vs. values that only exist after
 * hydration, plus the two cross-target emitters that back the element/client parity fixes.
 *
 * The prerender pass used to evaluate a `${state.x}` read against whatever placeholder the
 * build-time scope happened to hold for `x`. For a bodyless `$src` Function that placeholder is a
 * real JS function, so the emitted HTML got text like `() => {}`; for a `Request` there is no value
 * at all, so it got `undefined`. Either way the resolved text _replaced_ the template in the
 * output, which destroyed the client-side binding rather than merely getting it wrong (issue
 * #112).
 */

import { describe, expect, test } from "bun:test";
import {
  buildInitialScope,
  createCompileContext,
  emitRequestFetch,
  requestNeedsUrlHelper,
  evaluateStaticTemplate,
  srcImportBinding,
} from "../src/shared";
import { isFunction } from "@jxsuite/schema/guards";
import type { JxDocument, JxPrototypeDef, JxStateDefinition } from "@jxsuite/schema/types";

/** @param {Record<string, JxStateDefinition>} defs */
const scopeOf = (defs: Record<string, JxStateDefinition>) => buildInitialScope(defs);

// ── Runtime-only reads are refused, not baked (issue #112) ───────────────────

describe("evaluateStaticTemplate — runtime-only state", () => {
  test("refuses a bodyless $src Function interpolated as a value", () => {
    const scope = scopeOf({
      followups: { $export: "followupsDue", $prototype: "Function", $src: "./lib.js" },
    });

    // The scope really does hold a callable placeholder — that is what used to get stringified.
    expect(isFunction(scope.followups)).toBe(true);
    expect(evaluateStaticTemplate("followups due: ${state.followups}", scope)).toBeNull();
  });

  test("refuses an inline-body Function interpolated as a value", () => {
    const scope = scopeOf({ handler: { $prototype: "Function", body: "state.n++" }, n: 0 });

    // This one baked the function's entire source text into the page.
    const result = evaluateStaticTemplate("h: ${state.handler}", scope);
    expect(result).toBeNull();
  });

  test("refuses a Request read, which has no build-time value at all", () => {
    const scope = scopeOf({ leads: { $prototype: "Request", url: "/api/leads" } });

    expect(evaluateStaticTemplate("count: ${state.leads}", scope)).toBeNull();
    expect(evaluateStaticTemplate("${state.leads}", scope)).toBeNull();
  });

  test("refuses a timing: server entry, whose value is an answer from the site worker", () => {
    const scope = scopeOf({
      metrics: { $export: "fetchMetrics", $src: "./api.server.js", timing: "server" },
      summary: "n=${state.metrics?.n}",
    });

    // The definition object is not a build-time value, so a template that reads the entry (or reads
    // Another entry that does) is left for the browser instead of baking `{ $src, $export, … }`.
    expect(evaluateStaticTemplate("n: ${state.metrics?.n}", scope)).toBeNull();
    expect(evaluateStaticTemplate("${state.metrics}", scope)).toBeNull();
    expect(evaluateStaticTemplate("S: ${state.summary}", scope)).toBeNull();
    expect(Object.keys(scope)).not.toContain("metrics");
  });

  test("refuses a member read through a runtime-only value", () => {
    const scope = scopeOf({ biz: { $prototype: "Function", $src: "./lib.js" } });

    // `.name` would otherwise resolve to Function.prototype.name and bake an empty string.
    expect(evaluateStaticTemplate("name: ${state.biz.name}", scope)).toBeNull();
  });

  test("still resolves ordinary values", () => {
    const scope = scopeOf({ nums: [1, 2, 3], who: "Acme" });

    expect(evaluateStaticTemplate("hello ${state.who}", scope)).toBe("hello Acme");
    expect(evaluateStaticTemplate("n: ${state.nums.length}", scope)).toBe("n: 3");
  });

  test("still calls a named formula at build time", () => {
    // The distinction that matters: a *called* value is a build-time callable (spec.md §19.4c) and
    // Must keep evaluating. Only an interpolated-as-a-value read is refused.
    const scope = scopeOf({
      lineTotal: {
        $expression: {
          operator: "*",
          target: { $ref: "$args/price" },
          value: { $ref: "$args/qty" },
        },
        parameters: [{ name: "price" }, { default: 1, name: "qty" }],
      },
    });

    expect(isFunction(scope.lineTotal)).toBe(true);
    expect(evaluateStaticTemplate("total: ${state.lineTotal(3, 4)}", scope)).toBe("total: 12");
    expect(evaluateStaticTemplate("${state.lineTotal(5)}", scope)).toBe(5);
    // …but the same formula read bare is still a function, so it is refused.
    expect(evaluateStaticTemplate("bare: ${state.lineTotal}", scope)).toBeNull();
  });

  test("a template-valued state entry that reads runtime-only state is runtime-only too", () => {
    const scope = scopeOf({
      derived: "derived=${state.followups}",
      followups: { $prototype: "Function", $src: "./lib.js" },
    });

    // Otherwise the failed evaluation (`null`) gets baked one step removed from the original read.
    expect(evaluateStaticTemplate("D: ${state.derived}", scope)).toBeNull();
  });

  test("a template-valued state entry over plain values still resolves through a chain", () => {
    const scope = scopeOf({ greeting: "hi ${state.who}", who: "Ann" });

    expect(evaluateStaticTemplate("G: ${state.greeting}", scope)).toBe("G: hi Ann");
  });

  test("a nested scope inherits its parent's runtime-only marks", () => {
    const parent = scopeOf({ leads: { $prototype: "Request", url: "/api/leads" } });
    const child = buildInitialScope({ own: 1 }, parent);

    expect(evaluateStaticTemplate("c: ${state.leads}", child)).toBeNull();
    expect(evaluateStaticTemplate("o: ${state.own}", child)).toBe("o: 1");
  });

  test("tolerates a missing scope", () => {
    // ResolveStaticValue reaches evaluateStaticTemplate through a non-null assertion, so the guard
    // Has to survive a null scope rather than throwing while probing it for marks.
    expect(evaluateStaticTemplate("${state.x}", null)).toBeNull();
  });

  test("the runtime-only marker stays out of enumeration", () => {
    const scope = scopeOf({ leads: { $prototype: "Request", url: "/api/x" }, n: 1 });

    const keys = Object.keys(scope);
    expect(keys).not.toContain("leads");
    expect(keys).toEqual(["n"]);
  });
});

// ── srcImportBinding (issue #106, shared by both targets) ────────────────────

describe("srcImportBinding", () => {
  test("returns the bare key when $export is absent, empty, or equal", () => {
    expect(srcImportBinding("fn", {})).toBe("fn");
    expect(srcImportBinding("fn", { $export: "" })).toBe("fn");
    expect(srcImportBinding("fn", { $export: "fn" })).toBe("fn");
    expect(srcImportBinding("fn", null)).toBe("fn");
  });

  test("aliases when $export names a different export", () => {
    expect(srcImportBinding("filtered", { $export: "filterLeads" })).toBe(
      "filterLeads as filtered",
    );
  });

  test("makes a default export reachable", () => {
    expect(srcImportBinding("run", { $export: "default" })).toBe("default as run");
  });

  test("ignores a non-string $export", () => {
    expect(srcImportBinding("fn", { $export: 42 })).toBe("fn");
  });
});

// ── emitRequestFetch (issue #109, shared by both targets) ───────────────────

describe("emitRequestFetch", () => {
  const MAP: JxPrototypeDef = {
    $prototype: "Request",
    url: "/api/u",
    urlParams: {
      id: { $ref: "#/state/userId" },
      q: "${state.q}",
      sort: "date",
      tag: ["a", "b"],
    },
  };

  test("lowers each urlParams value inside the url line", () => {
    const out = emitRequestFetch("r", MAP);

    expect(out).toContain(
      'const url = __jxRequestUrl("/api/u", { id: state.userId, q: (state.q), sort: "date", tag: ["a","b"] });',
    );
    expect(out).toContain("if (url === undefined) return;");
    expect(out.indexOf("if (url === undefined)")).toBeLessThan(
      out.indexOf("new AbortController()"),
    );
  });

  test("rebases urlParams reads onto this.state", () => {
    const out = emitRequestFetch("r", MAP, { statePrefix: "this.state" });

    expect(out).toContain("this.state.userId");
    expect(out).toContain("(this.state.q)");
    expect(out).not.toMatch(/(?<!this\.)\bstate\./);
  });

  test("lowers a mixed template, a quoted key and the other ref schemes", () => {
    const out = emitRequestFetch("r", {
      $prototype: "Request",
      url: "/api/${state.x}",
      urlParams: {
        a: "id-${state.x}",
        b: { $ref: "b" },
        d: { $ref: "document#/d" },
        deep: { $ref: "#/state/user/id" },
        odd: { $ref: "#/state/a/x-y" },
        p: { $ref: "parent#/p" },
        "page-size": 10,
        w: { $ref: "window#/w" },
        "x y": { $ref: "#/state/x~1y" },
      },
    });

    expect(out).toContain("a: `id-${state.x}`");
    expect(out).toContain('"page-size": 10');
    expect(out).toContain("p: state.p");
    expect(out).toContain("w: window.w");
    expect(out).toContain("d: document.d");
    expect(out).toContain("b: (state.b ?? null)");
    expect(out).toContain("deep: state.user?.id");
    expect(out).toContain('odd: state.a?.["x-y"]');
    expect(out).toContain('"x y": state["x/y"]');
    expect(out).toContain("__jxRequestUrl(`/api/${state.x}`,");
  });

  test("a whole reference urlParams and a reference url lower to accessors", () => {
    expect(
      emitRequestFetch("r", { $prototype: "Request", url: { $ref: "#/state/endpoint" } }),
    ).toContain("__jxRequestUrl(state.endpoint, null)");
    expect(
      emitRequestFetch("r", {
        $prototype: "Request",
        url: "/api",
        urlParams: { $ref: "#/state/filters" },
      }),
    ).toContain('__jxRequestUrl("/api", state.filters)');
  });

  test("passes a malformed urlParams through as written", () => {
    // A hand-edited document can hold any value here; the schema refuses it.
    const def: JxPrototypeDef = JSON.parse(
      '{"$prototype":"Request","url":"/api","urlParams":"a=1"}',
    );
    expect(emitRequestFetch("r", def)).toContain('__jxRequestUrl("/api", "a=1")');
  });

  test("requestNeedsUrlHelper", () => {
    expect(requestNeedsUrlHelper(MAP)).toBe(true);
    expect(requestNeedsUrlHelper({ $prototype: "Request", url: { $ref: "#/state/e" } })).toBe(true);
    expect(requestNeedsUrlHelper({ ...MAP, manual: true })).toBe(false);
    expect(requestNeedsUrlHelper({ $prototype: "Request", url: "/a" })).toBe(false);
    expect(requestNeedsUrlHelper({ $prototype: "Request", url: "/a/${state.x}" })).toBe(false);
  });

  test("defaults to the client target's module-scope shape", () => {
    const out = emitRequestFetch("leads", { $prototype: "Request", url: "/api/leads" });

    expect(out).toContain("effect(() => {");
    expect(out).toContain('const url = "/api/leads";');
    expect(out).toContain("state.leads = d;");
    expect(out).not.toContain("this.state");
    expect(out).not.toContain(".push(");
  });

  test("rebases template reads onto a custom statePrefix without touching literal text", () => {
    const out = emitRequestFetch(
      "d",
      { $prototype: "Request", url: "/api/state.json?q=${state.q}&r=${substate.z}" },
      { statePrefix: "this.state" },
    );

    expect(out).toContain("const url = `/api/state.json?q=${this.state.q}&r=${substate.z}`;");
    // A blanket replace corrupted the path segment and any identifier ending in `state`.
    expect(out).not.toContain("/api/this.state.json");
    expect(out).not.toContain("subthis.state.z");
  });

  test("leaves an already-prefixed read alone", () => {
    const out = emitRequestFetch(
      "d",
      { $prototype: "Request", url: "/api/${this.state.id}" },
      { statePrefix: "this.state" },
    );

    expect(out).toContain("const url = `/api/${this.state.id}`;");
    expect(out).not.toContain("this.this.state");
  });

  test("collects the runner when asked, so the caller can stop it", () => {
    const out = emitRequestFetch(
      "d",
      { $prototype: "Request", url: "/api/d" },
      {
        collect: "this.#requests",
      },
    );

    expect(out).toContain("this.#requests.push(effect(() => {");
    expect(out.trimEnd().endsWith("}));")).toBe(true);
  });

  test("emits only a note for a manual Request", () => {
    const out = emitRequestFetch("d", { $prototype: "Request", manual: true, url: "/api/d" });

    expect(out).toContain("manual Request");
    expect(out).not.toContain("fetch(");
    expect(out).not.toContain("AbortController");
  });

  test("passes an abort signal the effect's cleanup aborts", () => {
    const out = emitRequestFetch("d", { $prototype: "Request", url: "/api/d" });

    expect(out).toContain("new AbortController()");
    expect(out).toContain("onEffectCleanup(() => _ac.abort());");
    expect(out).toContain("fetch(url, { signal: _ac.signal })");
  });

  test("emits no timer without a positive finite debounce", () => {
    for (const debounce of [undefined, 0, -5, Infinity, "300"]) {
      // SAFETY: a hand-edited document can hold any value here; the emitter must ignore a non-number.
      const def = { $prototype: "Request", debounce, url: "/api/d" } as JxPrototypeDef;
      const out = emitRequestFetch("d", def);

      expect(out).not.toContain("setTimeout");
      expect(out).not.toContain("300");
    }
  });

  test("schedules the fetch when debounce is set", () => {
    const out = emitRequestFetch("d", { $prototype: "Request", debounce: 250, url: "/api/d" });

    expect(out).toContain("const _t = setTimeout(() => {");
    expect(out).toContain("}, 250);");
    expect(out).toContain("onEffectCleanup(() => { _ac.abort(); clearTimeout(_t); });");
  });

  test("skips an AbortError when writing the error", () => {
    const out = emitRequestFetch("d", { $prototype: "Request", url: "/api/d" });

    expect(out).toContain('if (e?.name !== "AbortError") state.d = { error: String(e) };');
  });

  test("indents every emitted line", () => {
    for (const debounce of [undefined, 50]) {
      const out = emitRequestFetch(
        "d",
        { $prototype: "Request", url: "/api/d", ...(debounce && { debounce }) },
        { indent: "    " },
      );

      for (const line of out.split("\n")) {
        expect(line.startsWith("    ")).toBe(true);
      }
    }
  });
});

// ── Mutable state is not bakeable where the template is replaced (issues #124, #125) ─────────

/**
 * The widest tier of the #112 family. A `$prototype: "Function"` whose body returns is stored in
 * the build scope as its already-evaluated _result_, and a plain `{ "type": "string" }` entry holds
 * an ordinary build-time value — so nothing distinguished either from a constant. Baking a template
 * over one replaces it in the emitted output, and the element is dead for the life of the page.
 *
 * That is true of the one pass that REPLACES a template (the site build's page-document scope), so
 * that scope holds (`holdMutable`). Every case here is that scope; the block after it is the same
 * documents in a scope whose binding survives the prerender, where the initial value is baked
 * (compiler.md §8.1).
 */
describe("buildInitialScope — entries a handler writes to, in a holding scope", () => {
  const holding = (defs: Record<string, JxStateDefinition>) =>
    buildInitialScope(defs, null, { holdMutable: true });
  const withHandler = (body: string, extra: Record<string, JxStateDefinition> = {}) =>
    holding({
      count: { default: 0, type: "number" },
      list: { default: [], type: "array" },
      saved: { default: "", type: "string" },
      touch: { $prototype: "Function", body, parameters: ["state"] },
      ...extra,
    });

  test("refuses a plain entry a handler assigns to", () => {
    const scope = withHandler("state.saved = 'saved';");

    // The build-time value is "", so a baked result would be indistinguishable from an empty
    // Element — which is exactly why this shipped unnoticed.
    expect(evaluateStaticTemplate("${state.saved}", scope)).toBeNull();
  });

  test.each([
    ["compound assignment", "state.count += 1;"],
    ["increment", "state.count++;"],
    ["decrement", "state.count--;"],
  ])("refuses an entry written by %s", (_label, body) => {
    expect(evaluateStaticTemplate("${state.count}", withHandler(body))).toBeNull();
  });

  test("refuses an array a handler mutates in place", () => {
    // `push` never assigns to the entry, so an assignment-only scan would miss it.
    expect(
      evaluateStaticTemplate("${state.list.length}", withHandler("state.list.push(1);")),
    ).toBeNull();
  });

  test("still bakes an entry nothing ever writes to", () => {
    // Narrow on purpose: prerendered content has to survive for SEO.
    const scope = holding({
      tagline: { default: "Static marketing copy", type: "string" },
      touch: { $prototype: "Function", body: "state.other = 1;", parameters: ["state"] },
    });

    expect(evaluateStaticTemplate("${state.tagline}", scope)).toBe("Static marketing copy");
  });

  test("does not mistake a comparison for a write", () => {
    const scope = withHandler(
      "if (state.saved === 'x' && state.count >= 2 && state.list != null) return 1;",
    );

    expect(evaluateStaticTemplate("${state.saved}", scope)).toBe("");
  });

  test("refuses an entry a mutating $expression targets", () => {
    const scope = holding({
      hits: { default: 0, type: "number" },
      bump: { $expression: { operator: "+=", target: { $ref: "#/state/hits" }, value: 1 } },
    });

    expect(evaluateStaticTemplate("${state.hits}", scope)).toBeNull();
  });

  test("refuses a computed that reads a written entry, in either declaration order", () => {
    // Issue #124: the computed is stored as its result, so `readsRuntimeOnlyState` saw a plain
    // String. The mark has to propagate transitively, and key order must not decide the answer.
    const label = { $prototype: "Function", body: "return state.saved + '!';" };
    const writer = { $prototype: "Function", body: "state.saved = 'x';", parameters: ["state"] };
    const base = { saved: { default: "", type: "string" } };

    for (const defs of [
      { ...base, label, writer },
      { ...base, writer, label },
    ]) {
      expect(evaluateStaticTemplate("${state.label}", holding(defs))).toBeNull();
    }
  });

  test("still bakes a computed over constants only", () => {
    const scope = holding({
      price: 10,
      total: { $prototype: "Function", body: "return state.price * 2;" },
    });

    expect(evaluateStaticTemplate("${state.total}", scope)).toBe(20);
  });

  test("survives a computed whose getter throws on partial build-time data", () => {
    // Reading a key to classify it can run a computed's getter, which is free to throw before the
    // Data it needs exists. A throw says nothing about whether the entry is runtime-only, so it
    // Must not take the build down with it.
    const scope = holding({
      boom: { $prototype: "Function", body: "return state.missing.deep.value;" },
      label: { $prototype: "Function", body: "return state.boom + '!';" },
    });

    expect(() => evaluateStaticTemplate("${state.label}", scope)).not.toThrow();
  });
});

// ── …and bakes its initial value where the binding survives ─────────────────────────────────

describe("buildInitialScope — entries a handler writes to, in a scope that does not hold", () => {
  const withHandler = (body: string) =>
    scopeOf({
      count: { default: 3, type: "number" },
      list: { default: ["a"], type: "array" },
      saved: { default: "draft", type: "string" },
      touch: { $prototype: "Function", body, parameters: ["state"] },
    });

  test("bakes the initial value of a plain entry a handler assigns to", () => {
    expect(evaluateStaticTemplate("${state.saved}", withHandler("state.saved = 'saved';"))).toBe(
      "draft",
    );
  });

  test.each([
    ["compound assignment", "state.count += 1;"],
    ["increment", "state.count++;"],
    ["decrement", "state.count--;"],
  ])("bakes the initial value of an entry written by %s", (_label, body) => {
    expect(evaluateStaticTemplate("${state.count}", withHandler(body))).toBe(3);
  });

  test("bakes the initial length of an array a handler mutates in place", () => {
    expect(evaluateStaticTemplate("${state.list.length}", withHandler("state.list.push(1);"))).toBe(
      1,
    );
  });

  test("bakes the initial value of an entry a mutating $expression targets", () => {
    const scope = scopeOf({
      hits: { default: 4, type: "number" },
      bump: { $expression: { operator: "+=", target: { $ref: "#/state/hits" }, value: 1 } },
    });

    expect(evaluateStaticTemplate("${state.hits}", scope)).toBe(4);
  });

  test("bakes a computed over a written entry, in either declaration order", () => {
    const label = { $prototype: "Function", body: "return state.saved + '!';" };
    const writer = { $prototype: "Function", body: "state.saved = 'x';", parameters: ["state"] };
    const base = { saved: { default: "draft", type: "string" } };

    for (const defs of [
      { ...base, label, writer },
      { ...base, writer, label },
    ]) {
      expect(evaluateStaticTemplate("${state.label}", scopeOf(defs))).toBe("draft!");
    }
  });

  test("still refuses an entry with no build-time value at all", () => {
    const scope = scopeOf({
      feed: { $prototype: "Request", url: "/api/feed" },
      touch: { $prototype: "Function", body: "state.feed = null;", parameters: ["state"] },
    });

    expect(evaluateStaticTemplate("${state.feed}", scope)).toBeNull();
  });

  test("a nested scope inherits the marks of a holding parent", () => {
    const parent = buildInitialScope(
      {
        n: 1,
        inc: { $prototype: "Function", body: "state.n++", parameters: ["state"] },
      },
      null,
      { holdMutable: true },
    );
    const child = buildInitialScope({ label: "x" }, parent);

    expect(evaluateStaticTemplate("${state.n}", child)).toBeNull();
    expect(evaluateStaticTemplate("${state.label}", child)).toBe("x");
  });
});

// ── A value-returning body the document calls is a function ─────────────────

describe("buildInitialScope — roles from the document", () => {
  const doc = {
    children: [{ tagName: "p", textContent: "${state.fmt(state)}" }],
    state: { fmt: { $prototype: "Function", body: "return 'ok'" } },
    tagName: "div",
  } satisfies JxDocument;

  test("a value-returning body the document calls is a scope function", () => {
    const { scope } = createCompileContext(doc);
    const descriptor = Object.getOwnPropertyDescriptor(scope, "fmt");
    expect(descriptor?.value).toBeDefined();
    expect(descriptor?.get).toBeUndefined();
  });

  test("a template calling it prerenders the result", () => {
    const { scope } = createCompileContext(doc);
    expect(evaluateStaticTemplate("${state.fmt(state)}", scope)).toBe("ok");
  });

  test("without the document, only uses inside state count", () => {
    const alone = buildInitialScope(doc.state);
    expect(Object.getOwnPropertyDescriptor(alone, "fmt")?.get).toBeDefined();
    const called = buildInitialScope({
      fmt: { $prototype: "Function", body: "return 'ok'" },
      use: { $prototype: "Function", body: "state.fmt(state)" },
    });
    expect(Object.getOwnPropertyDescriptor(called, "fmt")?.value).toBeDefined();
  });
});
