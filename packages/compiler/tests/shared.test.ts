import { describe, expect, test } from "bun:test";
import { compileStatements } from "@jxsuite/runtime/statements";
import {
  buildAttrs,
  emitStatementsFn,
  formulaGuardSource,
  buildComponentCSS,
  takeDroppedReactiveStyles,
  collectStyles,
  createDroppedStyleReport,
  droppedReactiveStyleMessage,
  buildInitialScope,
  buildInner,
  cloneValue,
  collectClientClasses,
  EXTERNAL_CONFIG_RESERVED,
  externalClassConfig,
  isClientExternalClass,
  isExternalClassDef,
  isRuntimeOnlyStateKey,
  collectServerEntries,
  collectFunctionImports,
  collectSrcImports,
  emitSrcImports,
  colorSchemePrePaintScript,
  compileStyles,
  createCompileContext,
  createSlotFill,
  fillSlotted,
  keepSlotted,
  slotPlaceholder,
  definitionHasSlot,
  nextSlotId,
  escapeHtml,
  evaluateStaticTemplate,
  getPathValue,
  isClassJsonSrc,
  isComponentFullyStatic,
  isDynamic,
  isLiteralNode,
  markLiteral,
  isRefObject,
  isPureTypeDef,
  isTemplateString,
  preRenderComponentHtml,
  propertyAttrText,
  refReadsRuntimeOnlyState,
  renderStaticNode,
  resolveRefValue,
  resolveStaticValue,
  assignStyleHandles,
  carryStyleHandles,
  styleHandleOf,
  styleVariable,
  inlineStyleSources,
  tagNameToClassName,
  titleToTagName,
} from "../src/shared";
import type { SlottedChild } from "../src/shared";
import { BUILT_IN_PROTOTYPES } from "@jxsuite/schema/defs";
import { isPureTypeDef as guardsIsPureTypeDef } from "@jxsuite/schema/guards";
import type { JsonObject, JxElement, JxMutableNode, JxStyle } from "@jxsuite/schema/types";
import type { JxScope } from "@jxsuite/runtime/types";

// ─── Detection ──────────────────────────────────────────────────────────────

describe("isClassJsonSrc", () => {
  test("returns true for .class.json paths", () => {
    expect(isClassJsonSrc("./MyClass.class.json")).toBe(true);
    expect(isClassJsonSrc("@jxsuite/parser/MarkdownFile.class.json")).toBe(true);
  });

  test("returns false for non-.class.json paths", () => {
    expect(isClassJsonSrc("./MyClass.json")).toBe(false);
    expect(isClassJsonSrc("./MyClass.js")).toBe(false);
    expect(isClassJsonSrc(null)).toBe(false);
    expect(isClassJsonSrc(42)).toBe(false);
  });
});

describe("isPureTypeDef", () => {
  test("is the schema package's predicate, re-exported", () => {
    expect(isPureTypeDef).toBe(guardsIsPureTypeDef);
  });

  test("returns true for schema objects with an assertion", () => {
    expect(isPureTypeDef({ type: "string" })).toBe(true);
    expect(isPureTypeDef({ maximum: 100, minimum: 0, type: "number" })).toBe(true);
    expect(isPureTypeDef({ items: {}, type: "array" })).toBe(true);
  });

  test("returns false when non-schema keys present", () => {
    expect(isPureTypeDef({ default: "", type: "string" })).toBe(false);
    expect(isPureTypeDef({ $prototype: "Function" })).toBe(false);
    expect(isPureTypeDef({ body: "state.count++" })).toBe(false);
  });

  test("returns false for an empty object and for annotations alone", () => {
    expect(isPureTypeDef({})).toBe(false);
    expect(isPureTypeDef({ description: "A field" })).toBe(false);
  });
});

describe("isTemplateString", () => {
  test("returns true for template strings", () => {
    expect(isTemplateString("Hello ${name}")).toBe(true);
    expect(isTemplateString("${state.count}")).toBe(true);
  });

  test("returns false for plain strings", () => {
    expect(isTemplateString("Hello world")).toBe(false);
    expect(isTemplateString("")).toBe(false);
  });

  test("returns false for non-strings", () => {
    expect(isTemplateString(42)).toBe(false);
    expect(isTemplateString(null)).toBe(false);
    expect(isTemplateString()).toBe(false);
  });
});

describe("isDynamic", () => {
  test("returns true for a template string text child", () => {
    expect(isDynamic("Hi ${state.x}")).toBe(true);
    expect(
      isDynamic({
        children: [{ children: ["Hello ${state.name}"], tagName: "p" }],
        tagName: "div",
      }),
    ).toBe(true);
  });

  test("a $ref or template in $props makes a node dynamic, a literal does not", () => {
    expect(isDynamic({ $props: { w: { $ref: "window#/innerWidth" } }, tagName: "my-card" })).toBe(
      true,
    );
    expect(isDynamic({ $props: { label: "${state.n}" }, tagName: "my-card" })).toBe(true);
    expect(isDynamic({ $props: { size: 3 }, tagName: "my-card" })).toBe(false);
    expect(isDynamic({ $props: { "#x": { $ref: "#/state/n" } }, tagName: "my-card" })).toBe(false);
  });

  test("a plain text child and a whole-children template stay static", () => {
    expect(isDynamic({ children: ["plain"] })).toBe(false);
    expect(isDynamic({ children: "${state.items}", tagName: "ul" })).toBe(false);
  });

  test("returns false for null/non-object", () => {
    // Held as members of a JSON object so each reads back as a JsonValue rather than its literal.
    const decoded: JsonObject = { nullNode: null, numberNode: 42 };
    /* SAFETY: deliberately unsound. A node decoded from document JSON can be `null`, which
       JxMutableNode omits; isDynamic must reject it, which is what this test pins. */
    expect(isDynamic(decoded.nullNode as JxMutableNode)).toBe(false);
    expect(isDynamic("string")).toBe(false);
    /* SAFETY: deliberately unsound. A node decoded from document JSON can be a number, which
       JxMutableNode omits; isDynamic must reject it, which is what this test pins. */
    expect(isDynamic(decoded.numberNode as JxMutableNode)).toBe(false);
  });

  test("returns true for state with $prototype", () => {
    expect(
      isDynamic({
        state: { counter: { $prototype: "Function", body: "state.x++" } },
      }),
    ).toBe(true);
  });

  test("returns true for state with default value", () => {
    expect(isDynamic({ state: { count: { default: 0, type: "number" } } })).toBe(true);
  });

  test("returns false for schema-only state entries", () => {
    expect(isDynamic({ state: { MyType: { type: "string" } } })).toBe(false);
  });

  test("returns true for $switch", () => {
    expect(isDynamic({ $switch: { $ref: "#/state/mode" } })).toBe(true);
  });

  test("returns true for Array children", () => {
    expect(
      isDynamic({
        children: { $prototype: "Array", items: { $ref: "#/state/list" } },
      }),
    ).toBe(true);
  });

  test("returns true for an Array pseudo-element among sibling children", () => {
    expect(
      isDynamic({
        children: [
          { tagName: "li", textContent: "static" },
          { $prototype: "Array", items: { $ref: "#/state/list" }, map: { tagName: "li" } },
        ],
        tagName: "ul",
      }),
    ).toBe(true);
  });

  test("returns true for an Array pseudo-element with literal items among siblings", () => {
    expect(
      isDynamic({
        children: [
          { tagName: "li" },
          { $prototype: "Array", items: [1, 2], map: { tagName: "li" } },
        ],
        tagName: "ul",
      }),
    ).toBe(true);
  });

  test("returns true for $ref bindings", () => {
    expect(
      isDynamic({
        tagName: "span",
        textContent: { $ref: "#/state/label" },
      }),
    ).toBe(true);
  });

  test("returns true for template strings in properties", () => {
    expect(isDynamic({ tagName: "span", textContent: "Hello ${state.name}" })).toBe(true);
  });

  test("returns true for template strings in style", () => {
    expect(isDynamic({ style: { color: "${state.color}" }, tagName: "div" })).toBe(true);
  });

  test("returns true for template strings in attributes", () => {
    expect(isDynamic({ attributes: { "data-x": "${state.x}" }, tagName: "div" })).toBe(true);
  });

  test("returns false for purely static node", () => {
    expect(
      isDynamic({
        children: [{ tagName: "span", textContent: "hello" }],
        style: { color: "red" },
        tagName: "div",
      }),
    ).toBe(false);
  });

  test("returns true when child is dynamic", () => {
    expect(
      isDynamic({
        children: [{ tagName: "span", textContent: { $ref: "#/state/label" } }],
        tagName: "div",
      }),
    ).toBe(true);
  });

  test("skips $site and $page state entries", () => {
    expect(isDynamic({ state: { $page: { url: "/" }, $site: { name: "Test" } } })).toBe(false);
  });

  test("skips timing: compiler entries", () => {
    expect(
      isDynamic({
        state: {
          data: { $export: "getData", $src: "./data.js", timing: "compiler" },
        },
      }),
    ).toBe(false);
  });
});

// ─── Scope / value resolution ───────────────────────────────────────────────

describe("refReadsRuntimeOnlyState", () => {
  const state = {
    inc: { $prototype: "Function" as const, body: "state.n++" },
    k: 5,
    n: 1,
  };
  const scope = buildInitialScope(state, null, { document: { state }, holdMutable: true });

  test("a written entry is runtime-only and a constant is not", () => {
    expect(refReadsRuntimeOnlyState("#/state/n", scope)).toBe(true);
    expect(refReadsRuntimeOnlyState("n", scope)).toBe(true);
    expect(refReadsRuntimeOnlyState("parent#/n", scope)).toBe(true);
    expect(refReadsRuntimeOnlyState("#/state/k", scope)).toBe(false);
    expect(refReadsRuntimeOnlyState("#/state/k", null)).toBe(false);
  });

  test("a nested pointer is judged by its head", () => {
    expect(refReadsRuntimeOnlyState("#/state/n/x", scope)).toBe(true);
    expect(refReadsRuntimeOnlyState("#/state/k/x", scope)).toBe(false);
  });

  test("window and document pointers are runtime-only, a row pointer is not", () => {
    expect(refReadsRuntimeOnlyState("window#/innerWidth", scope)).toBe(true);
    expect(refReadsRuntimeOnlyState("document#/title", scope)).toBe(true);
    expect(refReadsRuntimeOnlyState("$map/item/v", scope)).toBe(false);
    expect(refReadsRuntimeOnlyState("other.json#/x", scope)).toBe(false);
  });

  test("a template read of runtime-only state is still left alone", () => {
    expect(evaluateStaticTemplate("${state.n}", scope)).toBeNull();
    expect(evaluateStaticTemplate("${state.k}", scope)).toBe(5);
  });
});

describe("buildInitialScope", () => {
  test("binds a second declared name by position, not by name", () => {
    const scope = buildInitialScope({
      f: { $prototype: "Function", body: "state.sum = a + b", parameters: ["a", "b"] },
      sum: 0,
    });
    /* SAFETY: a string-body Function entry is built with `new Function`, an ordinary function that
       accepts any call; `a` and `b` are positional numbers here. */
    const call = scope.f as (...args: (JxScope | number)[]) => void;
    // The old by-name mapper gave `b` the event too, so this was 2.
    call(scope, 1, 2);
    expect(scope.sum).toBe(3);
  });

  test("an entry declaring both body and $src is refused", () => {
    expect(() =>
      buildInitialScope({ go: { $prototype: "Function", $src: "./a.js", body: "state.n++" } }),
    ).toThrow('state entry "go" declares both "body" and "$src"');
  });

  test("scalar values are set directly", () => {
    const scope = buildInitialScope({ active: true, count: 0, name: "Alice" });
    expect(scope.count).toBe(0);
    expect(scope.name).toBe("Alice");
    expect(scope.active).toBe(true);
  });

  test("objects with default use the default value", () => {
    const scope = buildInitialScope({ count: { default: 42, type: "number" } });
    expect(scope.count).toBe(42);
  });

  test("array values are cloned", () => {
    const items = [1, 2, 3];
    const scope = buildInitialScope({ items });
    expect(scope.items).toEqual([1, 2, 3]);
    expect(scope.items).not.toBe(items);
  });

  test("template strings become lazy computed values", () => {
    const scope = buildInitialScope({
      count: 5,
      doubled: "${state.count * 2}",
    });
    expect(scope.doubled).toBe(10);
  });

  test("Function $prototype with body creates function", () => {
    const scope = buildInitialScope({
      count: 0,
      inc: { $prototype: "Function", body: "state.count++" },
    });
    expect(scope.inc).toBeFunction();
  });

  test("a parameterised string body that returns a value is a callable, not a deferred computed", () => {
    const scope = buildInitialScope({
      double: { $prototype: "Function", body: "return x * 2", parameters: ["x"] },
    });
    expect(scope.double).toBeFunction();
    // SAFETY: the scope member is the compiled body, called as a state function is.
    const double = scope.double as (state: typeof scope, x: number) => number;
    expect(double(scope, 5)).toBe(10);
  });

  test("Function $prototype with returning body creates getter", () => {
    const scope = buildInitialScope({
      count: 5,
      doubled: { $prototype: "Function", body: "return state.count * 2" },
    });
    expect(scope.doubled).toBe(10);
  });

  test("schema-only entries are not set", () => {
    const scope = buildInitialScope({
      MyType: { description: "A type", type: "string" },
    });
    expect(scope.MyType).toBeUndefined();
  });

  test("inherits from parent scope", () => {
    const parent = { shared: "hello" };
    const scope = buildInitialScope({ local: 42 }, parent);
    expect(scope.local).toBe(42);
    expect(scope.shared).toBe("hello");
  });

  test("Storage $prototype uses default value", () => {
    const scope = buildInitialScope({
      prefs: { $prototype: "LocalStorage", default: { theme: "dark" } },
    });
    expect(scope.prefs).toEqual({ theme: "dark" });
  });
});

describe("createCompileContext", () => {
  test("builds context with scope from state", () => {
    const raw = { state: { count: 0 } };
    const ctx = createCompileContext(raw);
    expect(ctx.scope.count).toBe(0);
    expect(ctx.scopeDefs).toEqual({});
    expect(ctx.media).toEqual({});
  });

  test("uses parent scope when no state", () => {
    const parent = { shared: "x" };
    const ctx = createCompileContext({}, parent);
    expect(ctx.scope.shared).toBe("x");
  });
});

describe("resolveStaticValue", () => {
  test("passes through plain values", () => {
    expect(resolveStaticValue("hello", {})).toBe("hello");
    expect(resolveStaticValue(42, {})).toBe(42);
    expect(resolveStaticValue(null, {})).toBe(null);
  });

  test("resolves $ref objects", () => {
    const scope = { count: 42 };
    expect(resolveStaticValue({ $ref: "#/state/count" }, scope)).toBe(42);
  });

  test("evaluates template strings", () => {
    const scope = { name: "World" };
    expect(resolveStaticValue("Hello ${state.name}", scope)).toBe("Hello World");
  });
});

describe("isRefObject", () => {
  test("returns true for ref objects", () => {
    expect(isRefObject({ $ref: "#/state/count" })).toBe(true);
  });

  test("returns false for non-ref objects", () => {
    expect(isRefObject({ type: "string" })).toBe(false);
    expect(isRefObject(null)).toBe(false);
    expect(isRefObject("string")).toBe(false);
  });
});

describe("resolveRefValue", () => {
  test("resolves #/state/ references", () => {
    expect(resolveRefValue("#/state/count", { count: 42 })).toBe(42);
  });

  test("resolves nested #/state/ paths", () => {
    expect(resolveRefValue("#/state/user/name", { user: { name: "Alice" } })).toBe("Alice");
  });

  test("resolves $map/ references", () => {
    const scope = { $map: { item: { text: "hello" } } };
    expect(resolveRefValue("$map/item/text", scope)).toBe("hello");
  });

  test("resolves plain scope keys", () => {
    expect(resolveRefValue("count", { count: 10 })).toBe(10);
  });

  test("returns null for missing keys", () => {
    expect(resolveRefValue("missing", {})).toBe(null);
  });
});

describe("evaluateStaticTemplate", () => {
  test("evaluates single expression preserving type", () => {
    expect(evaluateStaticTemplate("${state.count}", { count: 42 })).toBe(42);
    expect(evaluateStaticTemplate("${state.active}", { active: true })).toBe(true);
  });

  test("evaluates interpolated string", () => {
    expect(evaluateStaticTemplate("Hello ${state.name}!", { name: "World" })).toBe("Hello World!");
  });

  test("returns null on error", () => {
    expect(evaluateStaticTemplate("${invalidSyntax.}", {})).toBe(null);
  });

  /*
   * A greedy single-expression test matched a string that merely STARTED and ENDED with an
   * interpolation, spliced its interior into `return (a} / ${b)`, and turned the SyntaxError into a
   * silent null — so the node rendered empty and a $head entry shipped its own template text.
   * specs/spec.md §351 and site-architecture.md §996 both teach exactly this shape.
   */
  test("interpolates a string that both opens and closes with an expression", () => {
    expect(evaluateStaticTemplate("${state.num} / ${state.total}", { num: 2, total: 24 })).toBe(
      "2 / 24",
    );
    expect(
      evaluateStaticTemplate("${$site.url}/blog/${$page.params.slug}", {
        $page: { params: { slug: "hello" } },
        $site: { url: "https://example.com" },
      }),
    ).toBe("https://example.com/blog/hello");
  });

  test("a lone expression still returns the raw value, nested braces included", () => {
    expect(evaluateStaticTemplate("${state.n}", { n: 5 })).toBe(5);
    expect(evaluateStaticTemplate('${state.a ? "{x}" : "y"}', { a: true })).toBe("{x}");
    expect(evaluateStaticTemplate("${`${state.a}-x`}", { a: 1 })).toBe("1-x");
  });
});

describe("getPathValue", () => {
  test("returns base for empty path", () => {
    expect(getPathValue({ a: 1 }, "")).toEqual({ a: 1 });
  });

  test("navigates nested paths", () => {
    expect(getPathValue({ a: { b: { c: 42 } } }, "a/b/c")).toBe(42);
  });

  test("returns undefined for missing paths", () => {
    expect(getPathValue({ a: 1 }, "x/y")).toBeUndefined();
  });
});

describe("cloneValue", () => {
  test("clones objects deeply", () => {
    const obj = { a: { b: 1 } };
    const clone = cloneValue(obj);
    expect(clone).toEqual(obj);
    expect(clone).not.toBe(obj);
    expect(clone.a).not.toBe(obj.a);
  });

  test("passes through primitives", () => {
    expect(cloneValue(42)).toBe(42);
    expect(cloneValue("hello")).toBe("hello");
    expect(cloneValue(null)).toBe(null);
    expect(cloneValue(true)).toBe(true);
  });
});

// ─── HTML building ──────────────────────────────────────────────────────────

describe("escapeHtml", () => {
  test("escapes all special characters", () => {
    expect(escapeHtml("&<>\"'")).toBe("&amp;&lt;&gt;&quot;&#39;");
  });

  test("passes through safe strings", () => {
    expect(escapeHtml("hello world")).toBe("hello world");
  });
});

// ─── Utilities ──────────────────────────────────────────────────────────────

describe("titleToTagName", () => {
  test("converts title to hyphenated tag name", () => {
    expect(titleToTagName("My Component")).toBe("my-component");
    expect(titleToTagName("Todo App")).toBe("todo-app");
  });

  test("adds jx- prefix when no hyphen", () => {
    expect(titleToTagName("Counter")).toBe("jx-counter");
  });

  test("handles special characters", () => {
    expect(titleToTagName("Hello World!")).toBe("hello-world");
  });

  test("strips leading/trailing hyphens", () => {
    expect(titleToTagName(" Test ")).toBe("jx-test");
  });
});

describe("tagNameToClassName", () => {
  test("converts kebab-case to PascalCase", () => {
    expect(tagNameToClassName("my-component")).toBe("MyComponent");
    expect(tagNameToClassName("todo-app")).toBe("TodoApp");
    expect(tagNameToClassName("jx-counter")).toBe("JxCounter");
  });
});

describe("collectSrcImports", () => {
  test("collects $src from Function $prototype entries", () => {
    const doc = {
      state: {
        count: 0,
        handler: { $prototype: "Function", $src: "./handler.js" },
      },
    };
    expect(collectSrcImports(doc)).toEqual(["./handler.js"]);
  });

  test("deduplicates entries", () => {
    const doc = {
      state: {
        a: { $prototype: "Function", $src: "./utils.js" },
        b: { $prototype: "Function", $src: "./utils.js" },
      },
    };
    expect(collectSrcImports(doc)).toHaveLength(1);
  });

  test("recurses into children", () => {
    const doc = {
      children: [{ state: { fn: { $prototype: "Function", $src: "./child.js" } } }],
    };
    expect(collectSrcImports(doc)).toEqual(["./child.js"]);
  });

  test("returns empty for docs without $src", () => {
    expect(collectSrcImports({ state: { count: 0 } })).toEqual([]);
  });
});

describe("collectServerEntries", () => {
  test("collects timing: server entries", () => {
    const doc = {
      state: {
        data: { $export: "getData", $src: "./api.js", timing: "server" },
      },
    };
    const entries = collectServerEntries(doc);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({
      exportName: "getData",
      key: "data",
      src: "./api.js",
    });
  });

  test("skips entries without $export", () => {
    const doc = {
      state: {
        data: { $src: "./api.js", timing: "server" },
      },
    };
    expect(collectServerEntries(doc)).toHaveLength(0);
  });

  test("skips entries with $prototype", () => {
    const doc = {
      state: {
        data: {
          $export: "getData",
          $prototype: "Function",
          $src: "./api.js",
          timing: "server",
        },
      },
    };
    expect(collectServerEntries(doc)).toHaveLength(0);
  });

  test("returns one record per server entry, in document order", () => {
    const doc = {
      children: [{ state: { c: { $export: "getMore", $src: "./more.js", timing: "server" } } }],
      state: {
        a: { $export: "getData", $src: "./api.js", timing: "server" },
        b: { $export: "getData", $src: "./api2.js", timing: "server" },
      },
    };
    expect(collectServerEntries(doc)).toEqual([
      { exportName: "getData", key: "a", src: "./api.js" },
      { exportName: "getData", key: "b", src: "./api2.js" },
      { exportName: "getMore", key: "c", src: "./more.js" },
    ]);
  });
});

// ─── Component pre-rendering ────────────────────────────────────────────────

describe("isComponentFullyStatic", () => {
  test("returns true for static node", () => {
    expect(isComponentFullyStatic({ children: [{ tagName: "p" }], tagName: "div" })).toBe(true);
  });

  test("a definition declaring observedAttributes is not static", () => {
    // Declaring the list is declaring a runtime interface: only the module hears a later change.
    const card = {
      children: [{ tagName: "p" }],
      state: { username: "Guest" },
      tagName: "user-card",
    };
    expect(isComponentFullyStatic(card)).toBe(true);
    expect(isComponentFullyStatic({ ...card, observedAttributes: ["username"] })).toBe(false);
    expect(isComponentFullyStatic({ ...card, observedAttributes: [] })).toBe(true);
  });

  test("returns false for event handlers", () => {
    expect(
      isComponentFullyStatic({
        onclick: { $ref: "#/state/fn" },
        tagName: "button",
      }),
    ).toBe(false);
  });

  test("returns false for $prototype in state", () => {
    expect(
      isComponentFullyStatic({
        state: { fn: { $prototype: "Function", body: "state.x++" } },
      }),
    ).toBe(false);
  });

  test("returns false for dynamic children", () => {
    expect(
      isComponentFullyStatic({
        children: { $prototype: "Array", items: { $ref: "#/state/items" } },
      }),
    ).toBe(false);
  });
});

describe("buildComponentCSS", () => {
  test("a definition with no display in its base block gets display: block (spec.md §9.6)", () => {
    // The interpreter writes the default into the element's own rule; a build must agree.
    expect(buildComponentCSS("my-comp", { color: "red" })).toContain(
      "my-comp { display: block; color: red }",
    );
    expect(buildComponentCSS("my-comp", null)).toBe("my-comp { display: block }\n");
    expect(buildComponentCSS("my-comp", { color: "red" }, null, {}, "open")).toContain(
      ":host { display: block; color: red }",
    );
  });

  test("the base block's own display is kept, and one in a nested block does not count", () => {
    expect(buildComponentCSS("my-comp", { display: "revert-layer" })).toBe(
      "my-comp { display: revert-layer }\n",
    );
    const css = buildComponentCSS("my-comp", { ":hover": { display: "flex" } });
    expect(css).toContain("my-comp { display: block }");
    expect(css).toContain("my-comp:hover { display: flex }");
  });

  test("generates CSS for flat styles", () => {
    const css = buildComponentCSS("my-comp", {
      color: "red",
      fontSize: "16px",
    });
    expect(css).toContain("my-comp { display: block; color: red; font-size: 16px }");
  });

  test("skips pseudo-selectors from host rules but emits them as CSS rules", () => {
    const css = buildComponentCSS("my-comp", {
      ":hover": { color: "blue" },
      "@--md": { fontSize: "20px" },
      color: "red",
    });
    expect(css).toContain("my-comp { display: block; color: red }");
    expect(css).toContain(":hover");
    expect(css).toContain("@media");
  });

  test("a top-level selector LIST is scoped member by member, with no raw & left in it", () => {
    /*
     * The top level does not go through the shared builder — `:host` has to be translated before
     * the scope is applied — so it had its own splice, and a splice of a whole list replaced only
     * the first `&`. `"& .a, & .b"` was emitted as `my-comp .a, & .b`, and a raw `&` in a built
     * stylesheet is not a nesting selector: the browser discards the list and the component loses
     * those rules with no error anywhere.
     */
    const css = buildComponentCSS("my-comp", {
      "& .a, & .b": { color: "red" },
      "&.x, &.y": { margin: "0" },
      "&:hover + &": { color: "green" },
    });
    expect(css).toContain("my-comp .a, my-comp .b { color: red }");
    expect(css).toContain("my-comp.x, my-comp.y { margin: 0 }");
    // Every `&` in a member, not just the first.
    expect(css).toContain("my-comp:hover + my-comp { color: green }");
    expect(css).not.toContain("&");
  });

  test("a top-level key with a context before its & scopes the &, rather than compounding", () => {
    const css = buildComponentCSS("my-comp", {
      ".dark &": { color: "white" },
      '[title="R&D"] &': { margin: "0" },
    });
    expect(css).toContain(".dark my-comp { color: white }");
    expect(css).toContain('[title="R&D"] my-comp { margin: 0 }');
  });

  test("a :host list keeps its own translation, and a comma inside :host() is not a separator", () => {
    const light = buildComponentCSS("my-comp", { ":host(.a), :host(.b)": { color: "red" } });
    expect(light).toContain("my-comp.a, my-comp.b { color: red }");
    const grouped = buildComponentCSS("my-comp", { ":host(:is(.a, .b))": { color: "blue" } });
    expect(grouped).toContain("my-comp:is(.a, .b) { color: blue }");
  });

  test("reads a template through a variable, and resolves nothing into the sheet", () => {
    const css = buildComponentCSS("my-comp", { color: "${state.color}" });
    expect(css).toBe(
      `my-comp { display: block; color: var(${styleVariable("my-comp", "${state.color}")}) }\n`,
    );
  });

  test("the host reads its values through variables named for its tag, in either mode", () => {
    const style: JxStyle = { color: "${state.c}", ":host(.wide)": { color: "${state.w}" } };
    const name = styleVariable("x-card", "${state.c}");
    const wide = styleVariable("x-card", "${state.w}");
    const light = buildComponentCSS("x-card", style);
    expect(light).toContain(`x-card { display: block; color: var(${name}) }`);
    expect(light).toContain(`x-card.wide { color: var(${wide}) }`);
    const shadow = buildComponentCSS("x-card", style, null, {}, "open");
    expect(shadow).toContain(`:host { display: block; color: var(${name}) }`);
    expect(shadow).toContain(`:host(.wide) { color: var(${wide}) }`);
  });

  test("a host descendant block's custom property keeps the indirection", () => {
    const style: JxStyle = { "& .inner": { "--k": "${state.v}" } };
    const name = styleVariable("x-card", "${state.v}");
    expect(buildComponentCSS("x-card", style)).toContain(`x-card .inner { --k: var(${name}) }`);
    expect(inlineStyleSources(style, "x-card", { host: "light" })).toEqual([
      { name, value: "${state.v}" },
    ]);
  });

  test("a definition with no style carries only the display default", () => {
    expect(buildComponentCSS("my-comp", null)).toBe("my-comp { display: block }\n");
    expect(buildComponentCSS("my-comp")).toBe("my-comp { display: block }\n");
  });

  test("dual-emits scheme blocks scoped to the component tag", () => {
    const css = buildComponentCSS("my-comp", { "@--dark": { color: "#fff" } }, null, {
      "--dark": "(prefers-color-scheme: dark)",
    });
    expect(css).toContain(
      "@media (prefers-color-scheme: dark) { :where(:root:not([data-color-scheme])) my-comp { color: #fff } }",
    );
    expect(css).toContain(':where(:root[data-color-scheme="dark"]) my-comp { color: #fff }');
  });
});

// ─── buildAttrs ────────────────────────────────────────────────────────────

describe("buildAttrs", () => {
  test("returns empty string for no attributes", () => {
    expect(buildAttrs({}, null)).toBe("");
  });

  test("builds id attribute", () => {
    expect(buildAttrs({ id: "main" }, null)).toBe(' id="main"');
  });

  test("builds className as class attribute", () => {
    expect(buildAttrs({ className: "card active" }, null)).toBe(' class="card active"');
  });

  test("builds hidden attribute", () => {
    expect(buildAttrs({ hidden: true }, null)).toContain("hidden");
  });

  test("overlay attributes pass through verbatim: the canvas renames them, a built page never does", () => {
    // `command`/`commandfor` are the platform's invoker; `closedby` is enumerated text; `inert` and
    // `open` are boolean by presence. Every one reaches the page exactly as authored (spec §8.7).
    expect(
      buildAttrs(
        { attributes: { command: "show-modal", commandfor: "d" }, tagName: "button" },
        null,
      ),
    ).toBe(' command="show-modal" commandfor="d"');
    expect(
      buildAttrs(
        { attributes: { closedby: "any", inert: true, open: true }, tagName: "dialog" },
        null,
      ),
    ).toBe(' closedby="any" inert open');
    expect(buildAttrs({ attributes: { inert: false, open: false }, tagName: "dialog" }, null)).toBe(
      "",
    );
  });

  test("builds tabIndex attribute", () => {
    expect(buildAttrs({ tabIndex: 0 }, null)).toBe(' tabindex="0"');
  });

  test("builds title, lang, dir", () => {
    const result = buildAttrs({ dir: "ltr", lang: "en", title: "Tip" }, null);
    expect(result).toContain('title="Tip"');
    expect(result).toContain('lang="en"');
    expect(result).toContain('dir="ltr"');
  });

  test("no longer emits inline style (styles are in CSS rules)", () => {
    const result = buildAttrs({ style: { color: "red", fontSize: "16px" } }, null);
    expect(result).not.toContain("style=");
  });

  test("excludes pseudo-selectors from output", () => {
    const result = buildAttrs({ style: { ":hover": { color: "blue" }, color: "red" } }, null);
    expect(result).not.toContain("style=");
    expect(result).not.toContain(":hover");
  });

  test("excludes media-overridden properties from inline style", () => {
    const result = buildAttrs(
      {
        style: {
          "@(min-width: 768px)": { fontSize: "18px" },
          fontSize: "14px",
        },
      },
      null,
    );
    expect(result).not.toContain("font-size: 14px");
  });

  test("builds custom attributes", () => {
    const result = buildAttrs({ attributes: { "data-id": "123", role: "button" } }, null);
    expect(result).toContain('data-id="123"');
    expect(result).toContain('role="button"');
  });

  test("escapes HTML in attribute values", () => {
    const result = buildAttrs({ id: '<script>"alert"</script>' }, null);
    expect(result).toContain("&lt;script&gt;");
    expect(result).toContain("&quot;alert&quot;");
  });

  test("builds $static marker attribute", () => {
    const result = buildAttrs({ $static: true }, null);
    expect(result).toContain("data-jx-static");
  });

  test("builds $prerendered marker attribute", () => {
    const result = buildAttrs({ $prerendered: true }, null);
    expect(result).toContain("data-jx-prerendered");
  });

  test("resolves scope values in attributes", () => {
    const scope = buildInitialScope({ color: "blue" });
    const result = buildAttrs(
      { attributes: { "data-color": "${state.color}" }, id: "test" },
      scope,
    );
    expect(result).toContain('data-color="blue"');
  });

  test("omits an attribute whose value is boolean false", () => {
    expect(buildAttrs({ attributes: { open: false } }, null)).toBe("");
  });

  test("emits a boolean-true attribute bare", () => {
    expect(buildAttrs({ attributes: { open: true } }, null)).toBe(" open");
  });

  // The two directions of the same rule: presence carries a boolean attribute, text carries an
  // Enumerated one. `aria-current="false"` is the docs sidebar's own not-the-current-page marker.
  test('keeps a string "false" as a value', () => {
    const result = buildAttrs({ attributes: { "aria-current": "false" } }, null);
    expect(result).toBe(' aria-current="false"');
  });

  test("resolves a template to a boolean and omits it when false", () => {
    const scope = buildInitialScope({ url: "/docs/studio/" });
    const open = "${state.url.startsWith('/docs/framework/')}";
    expect(buildAttrs({ attributes: { open } }, scope)).toBe("");
  });

  test("resolves a template to a boolean and emits it bare when true", () => {
    const scope = buildInitialScope({ url: "/docs/studio/design/" });
    const open = "${state.url.startsWith('/docs/studio/')}";
    expect(buildAttrs({ attributes: { open } }, scope)).toBe(" open");
  });

  /*
   * The other family. ARIA has no presence attributes at all — every `aria-*` is enumerated and
   * reads an empty value as unset, so a bare `aria-hidden` is NOT hidden and writing one that way
   * is the `open="false"` defect pointed the other direction.
   */
  test("an aria-* boolean is written as text, both ways", () => {
    expect(buildAttrs({ attributes: { "aria-hidden": true } }, null)).toBe(' aria-hidden="true"');
    expect(buildAttrs({ attributes: { "aria-expanded": false } }, null)).toBe(
      ' aria-expanded="false"',
    );
  });

  test("the enumerated HTML three are text, so false stays explicit", () => {
    // `contenteditable` absent means "inherit"; only the written word means false.
    expect(buildAttrs({ attributes: { contenteditable: false } }, null)).toBe(
      ' contenteditable="false"',
    );
    expect(buildAttrs({ attributes: { draggable: false } }, null)).toBe(' draggable="false"');
    expect(buildAttrs({ attributes: { spellcheck: true } }, null)).toBe(' spellcheck="true"');
  });

  test("an aria-* template resolving to a boolean keeps the word", () => {
    const scope = buildInitialScope({ url: "/docs/studio/" });
    const expanded = "${state.url.startsWith('/docs/studio/')}";
    expect(buildAttrs({ attributes: { "aria-expanded": expanded } }, scope)).toBe(
      ' aria-expanded="true"',
    );
  });

  test("attribute names are matched case-insensitively", () => {
    expect(buildAttrs({ attributes: { "ARIA-HIDDEN": true } }, null)).toBe(' ARIA-HIDDEN="true"');
    expect(buildAttrs({ attributes: { contentEditable: false } }, null)).toBe(
      ' contentEditable="false"',
    );
  });

  // ─── DOM properties as the attributes HTML reflects them to (spec.md §8.1) ───

  test("a reflected property is written as its attribute", () => {
    expect(buildAttrs({ href: "/x", tagName: "a" }, null)).toBe(' href="/x"');
    expect(buildAttrs({ alt: "A <b>", src: "/a.png", tagName: "img" }, null)).toBe(
      ' alt="A &lt;b&gt;" src="/a.png"',
    );
    expect(buildAttrs({ name: "q", tagName: "input", type: "search" }, null)).toBe(
      ' name="q" type="search"',
    );
  });

  test("a reflected property is renamed to its content attribute", () => {
    expect(buildAttrs({ htmlFor: "f", tagName: "label" }, null)).toBe(' for="f"');
    expect(buildAttrs({ colSpan: 2, tagName: "td" }, null)).toBe(' colspan="2"');
    expect(buildAttrs({ ariaLabel: "Close", tagName: "div" }, null)).toBe(' aria-label="Close"');
    expect(buildAttrs({ readOnly: true, tagName: "input" }, null)).toBe(" readonly");
  });

  test("a boolean property is written by presence", () => {
    expect(buildAttrs({ disabled: true, tagName: "button" }, null)).toBe(" disabled");
    expect(buildAttrs({ disabled: false, tagName: "button" }, null)).toBe("");
    // ToBoolean, as the setter applies it: a non-empty string is true.
    expect(buildAttrs({ disabled: "false", tagName: "button" }, null)).toBe(" disabled");
    expect(buildAttrs({ disabled: 0, tagName: "button" }, null)).toBe("");
  });

  test("an enumerated or keyword boolean writes its word", () => {
    expect(buildAttrs({ draggable: false, tagName: "div" }, null)).toBe(' draggable="false"');
    expect(buildAttrs({ spellcheck: true, tagName: "div" }, null)).toBe(' spellcheck="true"');
    expect(buildAttrs({ tagName: "div", translate: false }, null)).toBe(' translate="no"');
    expect(buildAttrs({ tagName: "div", translate: true }, null)).toBe(' translate="yes"');
    expect(buildAttrs({ autocorrect: false, tagName: "input" }, null)).toBe(' autocorrect="off"');
  });

  test("hidden keeps until-found", () => {
    expect(buildAttrs({ hidden: "until-found" }, null)).toBe(' hidden="until-found"');
    expect(buildAttrs({ hidden: "UNTIL-FOUND" }, null)).toBe(' hidden="until-found"');
    expect(buildAttrs({ hidden: "yes" }, null)).toBe(" hidden");
    expect(buildAttrs({ hidden: false }, null)).toBe("");
    expect(buildAttrs({ hidden: "" }, null)).toBe("");
  });

  test("an empty string is written", () => {
    expect(buildAttrs({ alt: "", tagName: "img" }, null)).toBe(' alt=""');
    expect(buildAttrs({ tagName: "option", value: "" }, null)).toBe(' value=""');
    // The one change to what the seven always wrote: the setter writes the empty attribute.
    expect(buildAttrs({ title: "" }, null)).toBe(' title=""');
    expect(buildAttrs({ attributes: { "data-x": "" } }, null)).toBe(' data-x=""');
    // `id` and `className` are skipped when empty, as they always were.
    expect(buildAttrs({ className: "", id: "" }, null)).toBe("");
  });

  test("null, undefined and objects write nothing", () => {
    expect(buildAttrs({ href: null, tagName: "a" }, null)).toBe("");
    expect(buildAttrs({ href: undefined, tagName: "a" }, null)).toBe("");
    expect(buildAttrs({ href: { a: 1 }, tagName: "a" }, null)).toBe("");
    expect(buildAttrs({ tabIndex: null }, null)).toBe("");
  });

  test("a property the element lacks is not written", () => {
    expect(buildAttrs({ href: "/x", tagName: "div" }, null)).toBe("");
    expect(buildAttrs({ disabled: true, tagName: "my-card", title: "t" }, null)).toBe(' title="t"');
    // No tag is a div.
    expect(buildAttrs({ href: "/x" }, null)).toBe("");
  });

  test("a property with no attribute is not written", () => {
    expect(buildAttrs({ indeterminate: true, tagName: "input" }, null)).toBe("");
    expect(buildAttrs({ scrollTop: 10, tagName: "div" }, null)).toBe("");
  });

  test("a content property is not an attribute", () => {
    expect(buildAttrs({ tagName: "textarea", value: "hi" }, null)).toBe("");
    expect(buildAttrs({ innerText: "hi", tagName: "p" }, null)).toBe("");
  });

  test("the seven keep their order and new properties follow in key order", () => {
    expect(
      buildAttrs(
        { alt: "a", className: "c", id: "i", src: "/s.png", tagName: "img", title: "t" },
        null,
      ),
    ).toBe(' id="i" class="c" title="t" alt="a" src="/s.png"');
    const node: JxElement = {
      attributes: { "data-x": "1" },
      dir: "rtl",
      hidden: true,
      lang: "en",
      role: "note",
      style: { color: "${state.c}" },
      tabIndex: 0,
      tagName: "div",
      title: "t",
    };
    assignStyleHandles(node, { n: 0 }, "jx");
    expect(buildAttrs(node, buildInitialScope({ c: "red" }))).toBe(
      ` class="jx-0" hidden tabindex="0" title="t" lang="en" dir="rtl" role="note" ` +
        `style="${styleVariable("jx-0", "${state.c}")}: red" data-x="1"`,
    );
  });

  test("an attributes entry replaces the property's attribute", () => {
    expect(buildAttrs({ attributes: { href: "/b" }, href: "/a", tagName: "a" }, null)).toBe(
      ' href="/b"',
    );
    // In the property's place, not at the end.
    expect(
      buildAttrs(
        { attributes: { href: "/b", rel: "x" }, href: "/a", tagName: "a", target: "_blank" },
        null,
      ),
    ).toBe(' href="/b" target="_blank" rel="x"');
    // An entry that resolves to nothing removes the attribute, as the runtime's later write does.
    const scope = buildInitialScope({ none: null, record: { a: 1 } });
    expect(
      buildAttrs(
        { attributes: { href: { $ref: "#/state/none" } }, href: "/a", tagName: "a" },
        scope,
      ),
    ).toBe("");
    expect(
      buildAttrs({ attributes: { READONLY: false }, readOnly: true, tagName: "input" }, null),
    ).toBe("");
    expect(
      buildAttrs({ attributes: { readonly: true }, readOnly: false, tagName: "input" }, null),
    ).toBe(" readonly");
    // An entry that is not text, a boolean or nothing writes nothing and removes nothing.
    expect(
      buildAttrs(
        { attributes: { href: { $ref: "#/state/record" } }, href: "/a", tagName: "a" },
        scope,
      ),
    ).toBe(' href="/a"');
  });

  test("a control's live state is the property's", () => {
    expect(
      buildAttrs({ attributes: { value: "attr" }, tagName: "input", value: "prop" }, null),
    ).toBe(' value="prop"');
    expect(
      buildAttrs({ attributes: { checked: true }, checked: false, tagName: "input" }, null),
    ).toBe("");
    expect(
      buildAttrs({ attributes: { checked: false }, checked: true, tagName: "input" }, null),
    ).toBe(" checked");
    // A value the build cannot read decides nothing, so the attribute is written.
    expect(
      buildAttrs(
        { attributes: { checked: true }, checked: { $ref: "#/state/later" }, tagName: "input" },
        buildInitialScope({ later: { $prototype: "Request", url: "/api" } }),
      ),
    ).toBe(" checked");
    // An option's value is not live state: the attribute wins.
    expect(
      buildAttrs({ attributes: { value: "attr" }, tagName: "option", value: "prop" }, null),
    ).toBe(' value="attr"');
  });

  // The author's classes and the compiler's style handle are one `class` attribute (spec.md §9.2),
  // And an `id` is never the handle, so it follows the rule every other property does.
  test("className and attributes.class are one class attribute", () => {
    expect(buildAttrs({ attributes: { class: "from-attr" }, className: "from-prop" }, null)).toBe(
      ' class="from-attr"',
    );
    expect(buildAttrs({ attributes: { class: "only" } }, null)).toBe(' class="only"');
  });

  test("an attributes.id replaces the id property", () => {
    expect(buildAttrs({ attributes: { id: "b" }, className: "c", id: "a" }, null)).toBe(
      ' id="b" class="c"',
    );
    expect(
      buildAttrs(
        { attributes: { id: { $ref: "#/state/none" } }, id: "a" },
        buildInitialScope({ none: null }),
      ),
    ).toBe("");
  });

  test("handlers, $-keys and reserved keys are never attributes", () => {
    expect(
      buildAttrs(
        {
          $props: { title: "x" },
          default: true,
          onclick: { $ref: "#/state/go" },
          state: {},
          tagName: "track",
        },
        null,
      ),
    ).toBe("");
  });

  test("a resolved template property is written", () => {
    const scope = buildInitialScope({ on: true, slug: "a b" });
    expect(buildAttrs({ href: "/p/${state.slug}", tagName: "a" }, scope)).toBe(' href="/p/a b"');
    expect(buildAttrs({ disabled: "${state.on}", tagName: "button" }, scope)).toBe(" disabled");
    expect(buildAttrs({ href: { $ref: "#/state/slug" }, tagName: "a" }, scope)).toBe(' href="a b"');
  });

  test("a property the build cannot read writes nothing", () => {
    const scope = buildInitialScope({
      boom: { $prototype: "Function", body: "return state.missing.x" },
      later: { $prototype: "Request", url: "/api" },
    });
    expect(buildAttrs({ href: { $ref: "#/state/later" }, tagName: "a" }, scope)).toBe("");
    expect(buildAttrs({ href: { $ref: "#/state/boom" }, tagName: "a" }, scope)).toBe("");
    // With no scope there is nothing a pointer could name.
    expect(buildAttrs({ href: { $ref: "#/state/slug" }, tagName: "a" }, null)).toBe("");
  });
});

// ─── propertyAttrText ──────────────────────────────────────────────────────

describe("propertyAttrText", () => {
  test("a text row writes the value's string form", () => {
    const row = { attribute: "value", kind: "text" } as const;
    expect(propertyAttrText(row, "a")).toBe("a");
    expect(propertyAttrText(row, 3)).toBe("3");
    expect(propertyAttrText(row, true)).toBe("true");
    expect(propertyAttrText(row, "")).toBe("");
    expect(propertyAttrText(row, null)).toBeNull();
    expect(propertyAttrText(row, [])).toBeNull();
  });

  test("a boolean row writes presence, a word or a keyword", () => {
    expect(propertyAttrText({ attribute: "disabled", kind: "boolean" }, 1)).toBe("");
    expect(propertyAttrText({ attribute: "disabled", kind: "boolean" }, "")).toBeNull();
    expect(propertyAttrText({ attribute: "draggable", kind: "boolean" }, false)).toBe("false");
    const translate = { attribute: "translate", keywords: ["yes", "no"], kind: "boolean" } as const;
    expect(propertyAttrText(translate, true)).toBe("yes");
    expect(propertyAttrText(translate, false)).toBe("no");
  });
});

// ─── buildInner ────────────────────────────────────────────────────────────

describe("buildInner", () => {
  test("returns escaped textContent", () => {
    const def = { textContent: "Hello <world>" };
    const context = { media: {}, scope: null, scopeDefs: {} };
    expect(buildInner(def, null, context, () => "")).toBe("Hello &lt;world&gt;");
  });

  test("returns innerHTML directly", () => {
    const def = { innerHTML: "<b>Bold</b>" };
    const context = { media: {}, scope: null, scopeDefs: {} };
    expect(buildInner(def, null, context, () => "")).toBe("<b>Bold</b>");
  });

  test("compiles children with childCompiler", () => {
    const def = { children: [{ tagName: "p" }, { tagName: "span" }] };
    const context = { media: {}, scope: null, scopeDefs: {} };
    const compiler = (d: any) => `<${d.tagName}>`;
    const result = buildInner(def, null, context, compiler);
    expect(result).toContain("<p>");
    expect(result).toContain("<span>");
  });

  test("indents children by default, but not in a preformatted context", () => {
    const def = { children: [{ tagName: "p" }, { tagName: "span" }] };
    const compiler = (d: any) => `<${d.tagName}>`;
    const base = { media: {}, scope: null, scopeDefs: {} };
    expect(buildInner(def, null, base, compiler)).toBe("<p>\n  <span>");
    expect(buildInner(def, null, { ...base, preformatted: true }, compiler)).toBe("<p><span>");
  });

  test("innerText is the element's text, its line breaks br", () => {
    const context = { media: {}, scope: null, scopeDefs: {} };
    expect(buildInner({ innerText: "a <b>\nc\r\nd", tagName: "p" }, null, context, () => "")).toBe(
      "a &lt;b&gt;<br>c<br>d",
    );
    expect(buildInner({ innerText: null, tagName: "p" }, null, context, () => "x")).toBe("");
  });

  test("a textarea's value is its text", () => {
    const context = { media: {}, scope: buildInitialScope({ v: "hi\nthere" }), scopeDefs: {} };
    expect(buildInner({ tagName: "textarea", value: "a\nb" }, null, context, () => "")).toBe(
      "a\nb",
    );
    expect(buildInner({ tagName: "textarea", value: "${state.v}" }, null, context, () => "")).toBe(
      "hi\nthere",
    );
    expect(buildInner({ defaultValue: 3, tagName: "output" }, null, context, () => "")).toBe("3");
    // An input's value is an attribute, so its children are still its content.
    expect(
      buildInner({ children: ["x"], tagName: "div", value: "v" }, null, context, () => "kid"),
    ).toBe("kid");
  });

  test("an option's text is its text", () => {
    const context = { media: {}, scope: null, scopeDefs: {} };
    expect(buildInner({ tagName: "option", text: "One & two" }, null, context, () => "")).toBe(
      "One &amp; two",
    );
  });

  test("textContent and innerHTML come before a content property, and the first one wins", () => {
    const context = { media: {}, scope: null, scopeDefs: {} };
    expect(
      buildInner({ innerText: "b", tagName: "p", textContent: "a" }, null, context, () => ""),
    ).toBe("a");
    expect(
      buildInner({ innerHTML: "<i>a</i>", innerText: "b", tagName: "p" }, null, context, () => ""),
    ).toBe("<i>a</i>");
    expect(
      buildInner(
        { text: "first", innerText: "second", tagName: "option" },
        null,
        context,
        () => "",
      ),
    ).toBe("first");
  });

  test("an expanded instance has no content property", () => {
    const context = { media: {}, scope: null, scopeDefs: {} };
    expect(
      buildInner(
        { $static: true, innerHTML: "", innerText: "x", tagName: "my-card" },
        null,
        context,
        () => "",
      ),
    ).toBe("");
  });

  test("returns empty for no content", () => {
    const def: JxElement = {};
    const context = { media: {}, scope: null, scopeDefs: {} };
    expect(buildInner(def, null, context, () => "")).toBe("");
  });

  test("uses raw node when provided", () => {
    const def = { textContent: "override" };
    const raw = { textContent: "original" };
    const context = { media: {}, scope: null, scopeDefs: {} };
    expect(buildInner(def, raw, context, () => "")).toBe("original");
  });
});

// ─── compileStyles ─────────────────────────────────────────────────────────

describe("compileStyles", () => {
  test("returns empty for doc with no styles", () => {
    const result = compileStyles({ children: [], tagName: "div" });
    expect(result).toBe("");
  });

  test("generates media query rules", () => {
    const doc = {
      children: [],
      id: "box",
      style: {
        "@(min-width: 768px)": { color: "blue" },
        color: "red",
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain("<style>");
    expect(result).toContain("@media (min-width: 768px)");
    expect(result).toContain("color: blue");
  });

  test("generates pseudo-class rules", () => {
    const doc = {
      children: [],
      id: "btn",
      style: {
        ":hover": { color: "blue" },
        color: "red",
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain(".jx-0:hover");
    expect(result).toContain("color: blue");
  });

  test("auto-generates className for elements needing CSS", () => {
    const doc: JxElement = {
      children: [],
      style: {
        "@media (min-width: 1024px)": { display: "flex" },
      },
      tagName: "div",
    };
    compileStyles(doc);
    expect(styleHandleOf(doc)).toMatch(/^jx-\d+$/);
    // The handle is the compiler's own; the author's `className` is never written.
    expect(doc.className).toBeUndefined();
  });

  test("resolves custom media queries via mediaQueries map", () => {
    const doc = {
      children: [],
      id: "test",
      style: {
        "@--md": { fontSize: "20px" },
      },
      tagName: "div",
    };
    const mediaQueries = { "--md": "(min-width: 768px)" };
    const result = compileStyles(doc, mediaQueries);
    expect(result).toContain("@media (min-width: 768px)");
  });

  test("emits projectStyle custom properties on :root", () => {
    const doc = { children: [], tagName: "div" };
    const projectStyle = { "--bg": "#000", "--fg": "#fff" };
    const result = compileStyles(doc, {}, projectStyle);
    expect(result).toContain(":root {");
    expect(result).toContain("--bg: #000");
    expect(result).toContain("--fg: #fff");
  });

  test("emits projectStyle regular properties on body", () => {
    const doc = { children: [], tagName: "div" };
    const projectStyle = { margin: "0", padding: "0" };
    const result = compileStyles(doc, {}, projectStyle);
    expect(result).toContain("body {");
    expect(result).toContain("margin: 0");
  });

  test("dual-emits projectStyle scheme blocks: guarded media copy + forced copy", () => {
    const doc = { children: [], tagName: "div" };
    const projectStyle = {
      "@(prefers-color-scheme: dark)": { backgroundColor: "#111" },
    };
    const result = compileStyles(doc, {}, projectStyle);
    expect(result).toContain(
      "@media (prefers-color-scheme: dark) { :where(:root:not([data-color-scheme])) body { background-color: #111 } }",
    );
    expect(result).toContain(
      ':where(:root[data-color-scheme="dark"]) body { background-color: #111 }',
    );
  });

  test("scheme-block custom properties land on :root after the base rules", () => {
    const doc = { children: [], tagName: "div" };
    const projectStyle = {
      "--bg": "#fff",
      "@--dark": { "--bg": "#000", ".card": { borderColor: "#333" }, color: "#eee" },
    };
    const result = compileStyles(doc, { "--dark": "(prefers-color-scheme: dark)" }, projectStyle);
    expect(result).toContain(
      "@media (prefers-color-scheme: dark) { :root:where(:not([data-color-scheme])) { --bg: #000 } }",
    );
    expect(result).toContain(':root:where([data-color-scheme="dark"]) { --bg: #000 }');
    expect(result).toContain(':where(:root[data-color-scheme="dark"]) body { color: #eee }');
    expect(result).toContain(
      ':where(:root[data-color-scheme="dark"]) .card { border-color: #333 }',
    );
    // Ordering regression: base :root precedes the conditional overrides
    expect(result.indexOf(":root { --bg: #fff")).toBeLessThan(
      result.indexOf("@media (prefers-color-scheme: dark)"),
    );
  });

  test("non-scheme project media blocks route tokens to :root, unguarded, after base", () => {
    const doc = { children: [], tagName: "div" };
    const projectStyle = { "--pad": "1rem", "@--md": { "--pad": "2rem", margin: "0" } };
    const result = compileStyles(doc, { "--md": "(min-width: 768px)" }, projectStyle);
    expect(result).toContain("@media (min-width: 768px) { :root { --pad: 2rem } }");
    expect(result).toContain("@media (min-width: 768px) { body { margin: 0 } }");
    expect(result).not.toContain("data-color-scheme");
    expect(result.indexOf(":root { --pad: 1rem")).toBeLessThan(
      result.indexOf("@media (min-width: 768px)"),
    );
  });

  test("compound scheme queries keep plain single emission", () => {
    const doc = { children: [], tagName: "div" };
    const projectStyle = {
      "@(prefers-color-scheme: dark) and (min-width: 600px)": { "--x": "1" },
    };
    const result = compileStyles(doc, {}, projectStyle);
    expect(result).toContain(
      "@media (prefers-color-scheme: dark) and (min-width: 600px) { :root { --x: 1 } }",
    );
    expect(result).not.toContain("data-color-scheme");
  });

  test("scoped element scheme blocks dual-emit (including nested selectors)", () => {
    const doc = {
      children: [],
      id: "hero",
      style: { "@--dark": { ":hover": { color: "#ccc" }, color: "#fff" } },
      tagName: "div",
    };
    const result = compileStyles(doc, { "--dark": "(prefers-color-scheme: dark)" });
    expect(result).toContain(
      "@media (prefers-color-scheme: dark) { :where(:root:not([data-color-scheme])) .jx-0 { color: #fff } }",
    );
    expect(result).toContain(':where(:root[data-color-scheme="dark"]) .jx-0 { color: #fff }');
    expect(result).toContain(':where(:root[data-color-scheme="dark"]) .jx-0:hover { color: #ccc }');
  });

  test("emits the color-scheme triplet when a pure scheme query is declared", () => {
    const doc = { children: [], tagName: "div" };
    const result = compileStyles(doc, { "--dark": "(prefers-color-scheme: dark)" }, null);
    expect(result).toContain(":root { color-scheme: light dark }");
    expect(result).toContain(':root:where([data-color-scheme="light"]) { color-scheme: light }');
    expect(result).toContain(':root:where([data-color-scheme="dark"]) { color-scheme: dark }');
  });

  test("author-set colorScheme suppresses the triplet", () => {
    const doc = { children: [], tagName: "div" };
    const result = compileStyles(
      doc,
      { "--dark": "(prefers-color-scheme: dark)" },
      { colorScheme: "dark light" },
    );
    expect(result).not.toContain("color-scheme: light dark");
    expect(result).toContain("color-scheme: dark light");
  });

  test("no scheme query — no color-scheme rules", () => {
    const doc = { children: [], tagName: "div" };
    const result = compileStyles(doc, { "--md": "(min-width: 768px)" }, { "--bg": "#000" });
    expect(result).not.toContain("color-scheme");
  });

  test("emits projectStyle standalone selectors", () => {
    const doc = { children: [], tagName: "div" };
    const projectStyle = { ".dark": { backgroundColor: "#000" } };
    const result = compileStyles(doc, {}, projectStyle);
    expect(result).toContain(".dark {");
    expect(result).toContain("background-color: #000");
  });

  test("emits projectStyle element selectors with object values", () => {
    const doc = { children: [], tagName: "div" };
    const projectStyle = {
      "*": { boxSizing: "border-box" },
      html: { margin: "0" },
    };
    const result = compileStyles(doc, {}, projectStyle);
    expect(result).toContain("html {");
    expect(result).toContain("margin: 0");
    expect(result).toContain("* {");
    expect(result).toContain("box-sizing: border-box");
  });

  test("emits base CSS rule for media-overridden properties", () => {
    const doc = {
      children: [],
      id: "responsive",
      style: {
        "@(min-width: 768px)": { fontSize: "18px" },
        fontSize: "14px",
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain("font-size: 14px");
    expect(result).toContain("@media (min-width: 768px)");
    expect(result).toContain("font-size: 18px");
  });
});

// ─── colorSchemePrePaintScript ─────────────────────────────────────────────

describe("colorSchemePrePaintScript", () => {
  test("reads the storage key and sets the forced attribute before paint", () => {
    const js = colorSchemePrePaintScript();
    expect(js).toContain('localStorage.getItem("jx-color-scheme")');
    expect(js).toContain('"data-color-scheme"');
    expect(js).toContain('s==="light"||s==="dark"');
  });
});

// ─── renderStaticNode ──────────────────────────────────────────────────────

describe("renderStaticNode", () => {
  test("renders text string escaped", () => {
    expect(renderStaticNode("Hello <world>", null)).toBe("Hello &lt;world&gt;");
  });

  test("renders number", () => {
    expect(renderStaticNode(42, null)).toBe("42");
  });

  test("renders boolean", () => {
    expect(renderStaticNode(true, null)).toBe("true");
  });

  test("renders array of nodes", () => {
    const result = renderStaticNode(
      [
        { tagName: "p", textContent: "One" },
        { tagName: "p", textContent: "Two" },
      ],
      null,
    );
    expect(result).toContain("<p>One</p>");
    expect(result).toContain("<p>Two</p>");
  });

  test("returns empty for null/undefined", () => {
    expect(renderStaticNode(null, null)).toBe("");
    expect(renderStaticNode(undefined, null)).toBe("");
  });

  test("renders basic element with textContent", () => {
    const node = { tagName: "p", textContent: "Hello" };
    expect(renderStaticNode(node, null)).toBe("<p>Hello</p>");
  });

  test("renders self-closing tags", () => {
    expect(renderStaticNode({ tagName: "br" }, null)).toBe("<br>");
    // The emitter no longer decides how an image loads — the image pipeline does, from
    // `images.lazyLoad` and whatever the author already said (site/img-loading.ts).
    expect(renderStaticNode({ tagName: "img" }, null)).toBe("<img>");
    expect(renderStaticNode({ tagName: "input" }, null)).toBe("<input>");
    expect(renderStaticNode({ tagName: "hr" }, null)).toBe("<hr>");
  });

  test("renders innerHTML directly", () => {
    const node = { innerHTML: "<b>Bold</b>", tagName: "div" };
    expect(renderStaticNode(node, null)).toBe("<div><b>Bold</b></div>");
  });

  test("renders nested children", () => {
    const node = {
      children: [
        { tagName: "p", textContent: "Child 1" },
        { tagName: "span", textContent: "Child 2" },
      ],
      tagName: "div",
    };
    const result = renderStaticNode(node, null);
    expect(result).toContain("<div>");
    expect(result).toContain("<p>Child 1</p>");
    expect(result).toContain("<span>Child 2</span>");
    expect(result).toContain("</div>");
  });

  /** A fill from definitions, rendered with no scope. */
  const fillOf = (children: JxMutableNode["children"], id: number | null = null) =>
    createSlotFill(children, null, (c) => renderStaticNode(c, null), id);

  test("a fill replaces a slot with its group", () => {
    const fill = fillOf([{ tagName: "p", textContent: "Slotted" }]);
    expect(renderStaticNode({ tagName: "slot" }, null, fill)).toBe("<p>Slotted</p>");
  });

  test("a null fill leaves a slot literal", () => {
    expect(renderStaticNode({ tagName: "slot" }, null, null)).toBe("<slot></slot>");
  });

  test("an empty fill unwraps every slot to its fallback", () => {
    const node = {
      children: [
        { attributes: { name: "a" }, children: ["A fallback"], tagName: "slot" },
        { children: [{ tagName: "i", textContent: "B" }], tagName: "slot" },
      ],
      tagName: "div",
    };
    expect(renderStaticNode(node, null, fillOf([]))).toBe("<div>A fallback<i>B</i></div>");
  });

  test("an id brackets each placed group, named, and not a fallback", () => {
    const node = {
      children: [
        { attributes: { name: "head line" }, tagName: "slot" },
        { children: ["fallback"], tagName: "slot" },
      ],
      tagName: "div",
    };
    const fill = fillOf(
      [{ attributes: { slot: "head line" }, tagName: "h1", textContent: "T" }],
      7,
    );
    expect(renderStaticNode(node, null, fill)).toBe(
      '<div><!--jx-slot 7 head%20line--><h1 slot="head line">T</h1><!--/jx-slot 7-->fallback</div>',
    );
  });

  test("a template child that resolves to whitespace is dropped", () => {
    const scope = buildInitialScope({ gap: "  " });
    const fill = createSlotFill(["${state.gap}", "\n  "], scope, (c) => renderStaticNode(c, scope));
    expect(fill.groups.size).toBe(0);
  });

  test("a repeater among an instance's children is content that renders nothing statically", () => {
    const fill = fillOf([{ $prototype: "Array", items: [], map: { tagName: "li" } }]);
    expect(fill.groups.get("")).toEqual({ content: true, html: "" });
  });

  test("definitionHasSlot finds a slot in a repeater's template, a $switch case, or nowhere", () => {
    expect(definitionHasSlot([{ $prototype: "Array", map: { tagName: "slot" } }])).toBe(true);
    expect(definitionHasSlot({ $prototype: "Array", items: [], map: { tagName: "slot" } })).toBe(
      true,
    );
    expect(definitionHasSlot([{ cases: { a: { tagName: "slot" } }, tagName: "div" }])).toBe(true);
    expect(definitionHasSlot([{ $prototype: "Array", items: [] }, "text"])).toBe(false);
  });

  test("nextSlotId counts per page, and answers null with no counter", () => {
    const context = { componentDefs: new Map(), slotIds: { n: 0 } };
    expect([nextSlotId(context), nextSlotId(context)]).toEqual([1, 2]);
    expect(nextSlotId({ componentDefs: new Map() })).toBeNull();
    expect(nextSlotId(null)).toBeNull();
  });

  test("a node-level slot is written as an attribute on the placed child", () => {
    const fill = fillOf([{ slot: "head", tagName: "h1", textContent: "T" }]);
    expect(fill.groups.get("head")?.html).toBe('<h1 slot="head">T</h1>');
  });

  test("skips $prototype Array nodes", () => {
    const node = { $prototype: "Array", items: {} };
    expect(renderStaticNode(node, null)).toBe("");
  });

  test("renders with id and className attributes", () => {
    const node = { className: "container", id: "app", tagName: "div" };
    const result = renderStaticNode(node, null);
    expect(result).toContain('id="app"');
    expect(result).toContain('class="container"');
  });

  test("resolves state values in textContent", () => {
    const scope = buildInitialScope({ name: "World" });
    const node = { tagName: "span", textContent: "${state.name}" };
    expect(renderStaticNode(node, scope)).toBe("<span>World</span>");
  });

  test("resolves template strings in children array", () => {
    const scope = buildInitialScope({ status: "idle" });
    const node = {
      children: ["${state.status === 'submitting' ? 'Sending...' : 'Submit'}"],
      tagName: "button",
    };
    expect(renderStaticNode(node, scope)).toBe("<button>Submit</button>");
  });
});

// ─── preRenderComponentHtml ────────────────────────────────────────────────

describe("preRenderComponentHtml", () => {
  test("returns empty for doc with no content at all", () => {
    expect(preRenderComponentHtml({})).toBe("");
    expect(preRenderComponentHtml({ state: {} })).toBe("");
  });

  /*
   * Spec.md §17.2 recommends `textContent` over `children` whenever every child would be a bare
   * string, and this dropped exactly that shape — it looked at `children` alone. jxsuite.com ships
   * the result today: five empty section-label elements on /features/, marked static so no module
   * ever loads to fill them.
   */
  test("renders root-level textContent when the definition has no children", () => {
    expect(preRenderComponentHtml({ state: { text: "Label" }, textContent: "${state.text}" })).toBe(
      "Label",
    );
  });

  test("root-level textContent takes the instance prop override", () => {
    expect(
      preRenderComponentHtml(
        { state: { text: "Label" }, textContent: "${state.text}" },
        { text: "Features" },
      ),
    ).toBe("Features");
  });

  test("renders root-level innerHTML when the definition has no children", () => {
    expect(preRenderComponentHtml({ innerHTML: "<b>hi</b>" })).toBe("<b>hi</b>");
  });

  test("renders children with state", () => {
    const doc = {
      children: [{ tagName: "button", textContent: "${state.label}" }],
      state: { label: "Click me" },
    };
    const result = preRenderComponentHtml(doc);
    expect(result).toBe("<button>Click me</button>");
  });

  test("overrides state with propsOverride", () => {
    const doc = {
      children: [{ tagName: "span", textContent: "${state.count}" }],
      state: { count: { default: 0 } },
    };
    const result = preRenderComponentHtml(doc, { count: 42 });
    expect(result).toBe("<span>42</span>");
  });

  test("adds new props from propsOverride", () => {
    const doc = {
      children: [{ tagName: "p", textContent: "${state.extra}" }],
      state: { existing: "hello" },
    };
    const result = preRenderComponentHtml(doc, { extra: "world" });
    expect(result).toBe("<p>world</p>");
  });

  test("a fill reaches a slot inside the definition", () => {
    const doc = {
      children: [{ children: [{ tagName: "slot" }], tagName: "div" }],
    };
    const fill = createSlotFill([{ tagName: "p", textContent: "Inserted" }], null, (c) =>
      renderStaticNode(c, null),
    );
    expect(preRenderComponentHtml(doc, null, fill)).toBe("<div><p>Inserted</p></div>");
  });

  test("renders multiple children joined by newline", () => {
    const doc = {
      children: [
        { tagName: "h1", textContent: "Title" },
        { tagName: "p", textContent: "Body" },
      ],
    };
    const result = preRenderComponentHtml(doc);
    expect(result).toContain("<h1>Title</h1>");
    expect(result).toContain("<p>Body</p>");
  });
});

// ─── @starting-style and non-media at-rules ─────────────────────────────────

describe("compileStyles — non-media at-rules", () => {
  /*
   * A media TYPE is bare — `@media print`. Wrapping it in the parentheses `@(…)` carries would
   * make it read as a boolean media FEATURE named `print`, which does not exist, so the query
   * evaluates false and the rule silently never applies. Feature queries keep their parentheses.
   */
  test("@(print) emits a media type, not a parenthesised feature", () => {
    const doc = {
      children: [],
      id: "sheet",
      style: { "@(print)": { display: "none" } },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain("@media print");
    expect(result).not.toContain("@media (print)");
  });

  test("a project-level @keyframes is ONE block, not one rule per stop", () => {
    /* The project path split an `@` block into per-selector pushes with the stop as the scope. Each
       half was valid CSS on its own, and the last definition of a `@keyframes` name replaces every
       earlier one, so the compiled page animated only the final stop. */
    const result = compileStyles(
      { children: [], id: "sheet", tagName: "div" },
      {},
      {
        "@keyframes toast-in": { from: { opacity: "0" }, to: { opacity: "1" } },
      },
    );
    expect(result).toContain("@keyframes toast-in { from { opacity: 0 } to { opacity: 1 } }");
    // One definition of the name, not one per stop.
    expect(result.split("@keyframes toast-in").length - 1).toBe(1);
  });

  test("an element-level @keyframes is unscoped, and its animation lands beside it", () => {
    const result = compileStyles({
      children: [],
      id: "toast",
      style: {
        animation: "toast-in 180ms ease-out",
        "@keyframes toast-in": { from: { opacity: "0" }, to: { opacity: "1" } },
      },
      tagName: "div",
    });
    expect(result).toContain(".jx-0 { animation: toast-in 180ms ease-out }");
    expect(result).toContain("@keyframes toast-in { from { opacity: 0 } to { opacity: 1 } }");
    expect(result).not.toContain(".jx-0 from");
  });

  test("@(feature: value) keeps its parentheses", () => {
    const doc = {
      children: [],
      id: "sheet",
      style: { "@(prefers-reduced-motion: reduce)": { transition: "none" } },
      tagName: "div",
    };
    expect(compileStyles(doc)).toContain("@media (prefers-reduced-motion: reduce)");
  });

  test("@starting-style emits without @media wrapper", () => {
    const doc = {
      children: [],
      id: "panel",
      style: {
        "@starting-style": {
          ":popover-open": { transform: "translateX(100%)" },
        },
        transform: "translateX(100%)",
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain("@starting-style");
    expect(result).not.toContain("@media starting-style");
    expect(result).toContain(".jx-0:popover-open");
    expect(result).toContain("transform: translateX(100%)");
  });

  test("@starting-style with multiple nested selectors", () => {
    const doc = {
      children: [],
      id: "menu",
      style: {
        "@starting-style": {
          "&:popover-open::backdrop": { opacity: "0" },
          ":popover-open": { opacity: "0" },
        },
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain("@starting-style { .jx-0:popover-open { opacity: 0 } }");
    expect(result).toContain("@starting-style { .jx-0:popover-open::backdrop { opacity: 0 } }");
  });

  test("@starting-style does not emit empty base rule", () => {
    const doc = {
      children: [],
      id: "x",
      style: {
        "@starting-style": {
          ":popover-open": { opacity: "1" },
        },
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).not.toContain("@starting-style { .jx-0 {  } }");
    expect(result).not.toContain("@starting-style { .jx-0 { } }");
  });

  test("@supports emits as-is without @media wrapper", () => {
    const doc = {
      children: [],
      id: "s",
      style: {
        "@supports (display: grid)": { display: "grid" },
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain("@supports (display: grid) { .jx-0 { display: grid } }");
    expect(result).not.toContain("@media");
  });

  test("@(condition) shorthand still emits as @media", () => {
    const doc = {
      children: [],
      id: "m",
      style: {
        "@(max-width: 600px)": { fontSize: "14px" },
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain("@media (max-width: 600px)");
    expect(result).toContain("font-size: 14px");
  });

  test("@--breakpoint still resolves from mediaQueries map", () => {
    const doc = {
      children: [],
      id: "b",
      style: {
        "@--lg": { fontSize: "20px" },
      },
      tagName: "div",
    };
    const result = compileStyles(doc, { "--lg": "(min-width: 1024px)" });
    expect(result).toContain("@media (min-width: 1024px)");
    expect(result).toContain("font-size: 20px");
  });
});

describe("compileStyles — :popover-open and ::backdrop pseudo selectors", () => {
  test(":popover-open emits correct selector", () => {
    const doc = {
      children: [],
      id: "pop",
      style: {
        ":popover-open": { transform: "translateX(0)" },
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain(".jx-0:popover-open { transform: translateX(0) }");
  });

  test("::backdrop emits correct selector", () => {
    const doc = {
      children: [],
      id: "pop",
      style: {
        "::backdrop": { backgroundColor: "rgba(0,0,0,0.5)" },
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain(".jx-0::backdrop { background-color: rgba(0,0,0,0.5) }");
  });

  test("&:popover-open::backdrop emits compound selector", () => {
    const doc = {
      children: [],
      id: "pop",
      style: {
        "&:popover-open::backdrop": { opacity: "1" },
      },
      tagName: "div",
    };
    const result = compileStyles(doc);
    expect(result).toContain(".jx-0:popover-open::backdrop { opacity: 1 }");
  });
});

describe("buildComponentCSS — $media propagation", () => {
  test("resolves @--md breakpoint from provided mediaQueries", () => {
    const doc = {
      children: [
        {
          style: {
            "@--md": { display: "block" },
            display: "none",
          },
          tagName: "button",
        },
      ],
      style: { display: "block" },
      tagName: "my-nav",
    };
    const css = buildComponentCSS("my-nav", doc.style, doc, {
      "--md": "(max-width: 768px)",
    });
    expect(css).toContain("@media (max-width: 768px)");
    expect(css).toContain("display: block");
  });

  test("handles @starting-style in child elements", () => {
    const doc = {
      children: [
        {
          id: "flyout",
          style: {
            "@starting-style": {
              ":popover-open": { transform: "translateX(100%)" },
            },
          },
          tagName: "nav",
        },
      ],
      style: {},
      tagName: "my-menu",
    };
    const css = buildComponentCSS("my-menu", doc.style, doc, {});
    expect(css).toContain(
      "@starting-style { .my-menu-0:popover-open { transform: translateX(100%) } }",
    );
    expect(css).not.toContain("@media");
  });
});

describe("compileStyles — declaration-body at-rules", () => {
  test("@position-try emits its declarations with no selector wrapper", () => {
    const result = compileStyles({
      children: [],
      id: "menu",
      style: {
        "@position-try --flip-up": { insetBlockEnd: "anchor(top)", insetBlockStart: "auto" },
        positionAnchor: "--btn",
      },
      tagName: "nav",
    });
    expect(result).toContain("@position-try --flip-up {");
    expect(result).toContain("inset-block-start: auto");
    // The defect this fixes: a selector inside makes the whole block dead, silently.
    expect(result).not.toContain("@position-try --flip-up { .jx-0");
  });

  test("@property does the same, and @media still wraps a selector", () => {
    const result = compileStyles({
      children: [],
      id: "x",
      style: {
        "@--md": { color: "red" },
        "@property --ratio": { inherits: "false", syntax: "'<number>'" },
      },
      tagName: "div",
    });
    expect(result).toContain("@property --ratio {");
    expect(result).toContain("syntax: '<number>'");
    expect(result).toContain(".jx-0 { color: red }");
  });

  test("@starting-style and @supports keep their selector level", () => {
    const result = compileStyles({
      children: [],
      id: "p",
      style: {
        "@starting-style": { ":popover-open": { opacity: "0" } },
        "@supports not (position-area: block-end)": { top: "5rem" },
      },
      tagName: "div",
    });
    expect(result).toContain("@starting-style { .jx-0:popover-open { opacity: 0 } }");
    expect(result).toContain("@supports not (position-area: block-end) { .jx-0 { top: 5rem } }");
  });

  test("an empty declaration block emits nothing", () => {
    const result = compileStyles({
      children: [],
      id: "e",
      style: { "@position-try --none": {} },
      tagName: "div",
    });
    expect(result).not.toContain("@position-try");
  });
});

describe("a reactive style value is read through a custom property (spec.md §9.1)", () => {
  /** The sheet's rules, and the style of the one element the page holds. */
  const built = (style: JxStyle, media: Record<string, string> = {}) =>
    compileStyles({ children: [], style, tagName: "p" }, media);

  test("a base template is a var() read of a variable named for the handle and the source", () => {
    const name = styleVariable("jx-0", "${state.c}");
    expect(built({ color: "${state.c}" })).toContain(`.jx-0 { color: var(${name}) }`);
  });

  test("a nested block's template and a $ref are read the same way", () => {
    const hover = styleVariable("jx-0", "${state.h}");
    const face = styleVariable("jx-0", { $ref: "#/state/face" });
    const css = built({
      ":hover": { color: "${state.h}" },
      fontFamily: { $ref: "#/state/face" },
    });
    expect(css).toContain(`.jx-0:hover { color: var(${hover}) }`);
    expect(css).toContain(`.jx-0 { font-family: var(${face}) }`);
  });

  test("one source used twice reads one variable, and both scheme-query copies read it", () => {
    const name = styleVariable("jx-0", "${state.c}");
    const style: JxStyle = { "@--dark": { color: "${state.c}" }, color: "${state.c}" };
    const css = built(style, { "--dark": "(prefers-color-scheme: dark)" });
    expect(css.match(new RegExp(`var\\(${name}\\)`, "g"))).toHaveLength(3);
    expect(inlineStyleSources(style, "jx-0")).toEqual([{ name, value: "${state.c}" }]);
  });

  test("a reactive custom property on the element keeps its name and adds no declaration", () => {
    const css = built({ "--rowFace": "${state.f}", color: "red" });
    expect(css).toContain(".jx-0 { color: red }");
    expect(css).not.toContain("--rowFace");
    expect(inlineStyleSources({ "--rowFace": "${state.f}" }, "jx-0")).toEqual([
      { name: "--rowFace", value: "${state.f}" },
    ]);
  });

  test("in a descendant rule a custom property keeps the indirection", () => {
    const name = styleVariable("jx-0", "${state.v}");
    expect(built({ "& .x": { "--k": "${state.v}" } })).toContain(`.jx-0 .x { --k: var(${name}) }`);
  });

  test("a declaration-body at-rule's value is dropped and recorded", () => {
    takeDroppedReactiveStyles();
    const css = built({ "@property --x": { "initial-value": "${state.v}" } });
    expect(css).not.toContain("state.v");
    expect(css).not.toContain("--jx-s");
    expect(takeDroppedReactiveStyles()).toHaveLength(1);
  });

  test("a repeater row's template reads variables named for its one handle", () => {
    const repeater = (): JsonObject => ({
      $prototype: "Array",
      items: { $ref: "#/state/rows" },
      map: { style: { color: "${item.c}" }, tagName: "li" },
    });
    const name = styleVariable("jx-0", "${item.c}");
    // The whole-children form and the member-among-siblings form number the row alike.
    for (const children of [repeater(), [repeater()]]) {
      /* SAFETY: JSON in the shape a document holds a repeater in, whole or as a member. */
      const doc = { children, tagName: "ul" } as JxElement;
      expect(compileStyles(doc)).toContain(`.jx-0 { color: var(${name}) }`);
    }
  });

  describe("styleVariable", () => {
    test("depends on the key and the source only", () => {
      expect(styleVariable("jx-0", "${a}")).toBe(styleVariable("jx-0", "${a}"));
      const names = new Set(["jx-0", "jx-1", "x-card"].map((key) => styleVariable(key, "${a}")));
      expect(names.size).toBe(3);
    });

    test("is a valid custom property name", () => {
      expect(styleVariable("jx-0", { $ref: "#/state/a" })).toMatch(/^--jx-s[0-9a-z]+$/);
    });
  });

  describe("inlineStyleSources", () => {
    test("is the same with or without a sheet's $media", () => {
      const style: JxStyle = { "@--md": { color: "${state.c}" } };
      const name = styleVariable("jx-0", "${state.c}");
      expect(inlineStyleSources(style, "jx-0")).toEqual([{ name, value: "${state.c}" }]);
      expect(built(style, { "--md": "(max-width: 768px)" })).toContain(`var(${name})`);
    });

    test("is empty without a style or a key", () => {
      expect(inlineStyleSources(null, "jx-0")).toEqual([]);
      expect(inlineStyleSources({ color: "${state.c}" }, null)).toEqual([]);
      expect(inlineStyleSources({ color: "red" }, "jx-0")).toEqual([]);
    });
  });
});

describe("a static build says what it drops", () => {
  /* A reactive style value is carried wherever an element can hold it (spec.md §9.1). One in a
     declaration-body at-rule, which belongs to the whole document, and any in the project's style
     block are dropped, and each is recorded (spec.md §9.3). */
  const property = (value: string): JxStyle => ({ "@property --x": { "initial-value": value } });
  const dropped = (
    doc: Parameters<typeof compileStyles>[0],
    project: Parameters<typeof compileStyles>[2] = null,
  ) => {
    takeDroppedReactiveStyles();
    const built = compileStyles(doc, {}, project);
    return { built, entries: takeDroppedReactiveStyles() };
  };

  test("a base template on an element is carried, so nothing is recorded", () => {
    const { entries } = dropped({ children: [], style: { color: "${state.c}" }, tagName: "p" });
    expect(entries).toEqual([]);
  });

  test("a template in a nested block and a $ref are carried, so nothing is recorded", () => {
    const { built, entries } = dropped({
      children: [],
      style: {
        ":hover": { color: "${state.c}" },
        color: { $ref: "#/state/fg" },
        padding: "4px",
      },
      tagName: "p",
    });
    expect(built).toContain("padding: 4px");
    expect(built).not.toContain("state.c");
    expect(entries).toEqual([]);
  });

  test("a declaration at-rule's value is recorded with its path", () => {
    const { built, entries } = dropped({
      children: [],
      style: { ...property("${state.c}"), padding: "4px" },
      tagName: "p",
    });
    expect(built).toContain("padding: 4px");
    expect(built).not.toContain("state.c");
    expect(entries).toEqual([
      {
        origin: "element",
        path: ["@property --x"],
        property: "initial-value",
        selector: ".jx-0",
        source: "${state.c}",
      },
    ]);
  });

  test("content slotted into a component is carried like any element's", () => {
    takeDroppedReactiveStyles();
    const rules: string[] = [];
    collectStyles(
      { children: [], style: { color: "${state.c}" }, tagName: "p" },
      rules,
      {},
      "",
      { n: 0 },
      "jxs",
    );
    expect(rules).toEqual([`.jxs-0 { color: var(${styleVariable("jxs-0", "${state.c}")}) }`]);
    expect(takeDroppedReactiveStyles()).toEqual([]);
  });

  test("compiling the same document twice records each declaration once", () => {
    takeDroppedReactiveStyles();
    const doc = { children: [], style: property("${state.c}"), tagName: "p" };
    compileStyles(doc);
    compileStyles(doc);
    expect(takeDroppedReactiveStyles()).toHaveLength(1);
  });

  test("draining clears, so one build does not inherit another's", () => {
    takeDroppedReactiveStyles();
    buildComponentCSS("x-a", property("${state.c}"));
    const first = takeDroppedReactiveStyles();
    const second = takeDroppedReactiveStyles();
    expect(first).toHaveLength(1);
    expect(second).toEqual([]);
  });

  test("a wholly static style records nothing", () => {
    takeDroppedReactiveStyles();
    buildComponentCSS("x-b", { color: "red", ":hover": { color: "blue" } });
    expect(takeDroppedReactiveStyles()).toEqual([]);
  });
});

describe("createDroppedStyleReport", () => {
  const record = (style: Parameters<typeof buildComponentCSS>[1]) => {
    buildComponentCSS("x-r", style);
  };

  test("one message per declaration, naming every file it was noted under", () => {
    takeDroppedReactiveStyles();
    const report = createDroppedStyleReport();
    record({ "@property --x": { "initial-value": "${state.h}" } });
    report.note("pages/a.json");
    record({ "@property --x": { "initial-value": "${state.h}" } });
    report.note("pages/b.json");
    const [message, ...rest] = report.messages();
    expect(rest).toEqual([]);
    expect(message).toContain("`initial-value: ${state.h}`");
    expect(message).toContain("on `x-r`");
    expect(message).toContain("under `@property --x`");
    expect(message).toContain("(pages/a.json, pages/b.json)");
  });

  test("a fourth file is counted, not listed", () => {
    const entry = {
      origin: "element",
      path: [],
      property: "color",
      selector: null,
      source: "${a}",
    } as const;
    const message = droppedReactiveStyleMessage(entry, ["a", "b", "c", "d", "e"]);
    expect(message).toContain("(a, b, c and 2 more)");
    expect(message).not.toContain(" on `");
    expect(message).not.toContain(" under ");
  });

  test("a project entry is attributed to project.json, whatever page noted it", () => {
    takeDroppedReactiveStyles();
    const report = createDroppedStyleReport();
    compileStyles({ children: [], tagName: "p" }, {}, { "--tint": "${state.t}" });
    report.note("pages/index.json");
    const [message] = report.messages();
    expect(message).toContain("(project.json)");
    expect(message).not.toContain("pages/index.json");
  });

  test("each origin carries its own remedy", () => {
    const base = { path: [], property: "color", selector: ".s", source: "${a}" } as const;
    expect(droppedReactiveStyleMessage({ ...base, origin: "element" }, ["f"])).toContain(
      "it has no element to carry a value that changes. Give it a static value.",
    );
    expect(droppedReactiveStyleMessage({ ...base, origin: "project" }, ["f"])).toContain(
      "`jx validate` refuses this one",
    );
  });
});

describe("collectFunctionImports (spec.md §5.3 4d)", () => {
  const entry = (extra: Record<string, string | boolean> = {}) => ({
    $prototype: "Function" as const,
    $src: "./lib.js",
    ...extra,
  });

  test("splits eager and lazy entries by module", () => {
    const imports = collectFunctionImports(
      {
        a: entry(),
        b: entry({ $export: "beta" }),
        c: entry({ $lazy: true, $src: "./lazy.js" }),
        d: "plain",
      },
      new Map([["c", "callable"]]),
    );
    expect([...imports.eager]).toEqual([["./lib.js", new Set(["a", "beta as b"])]]);
    expect([...imports.lazy]).toEqual([["./lazy.js", [{ binding: "c", exportName: "c" }]]]);
  });

  test("refuses a lazy entry the document uses as a computed", () => {
    expect(() =>
      collectFunctionImports({ total: entry({ $lazy: true }) }, new Map([["total", "computed"]])),
    ).toThrow('"total" declares "$lazy": true but is used as a computed value');
  });

  test("refuses an entry declaring both body and $src", () => {
    expect(() => collectFunctionImports({ go: entry({ body: "state.n++" }) }, new Map())).toThrow(
      'state entry "go" declares both',
    );
  });

  test("emits the static imports and the memoized loaders, rewriting specifiers", () => {
    const imports = collectFunctionImports(
      { a: entry(), c: entry({ $lazy: true, $src: "./lazy.js" }) },
      new Map([["c", "callable"]]),
    );
    const out = emitSrcImports(imports, (spec) => `/assets/${spec.slice(2)}`);
    expect(out.imports).toEqual(["import { a } from '/assets/lib.js';"]);
    expect(out.loaders).toEqual([
      "let _jxLazy0;",
      "const _jxLazy0Load = () => (_jxLazy0 ??= import('/assets/lazy.js'));",
      "const c = (...args) => _jxLazy0Load().then((m) => m.c(...args));",
    ]);
  });
});

// ─── Style handles ────────────────────────────────────────────────────────────

describe("style handles (spec.md §9.2)", () => {
  /** A node with a `className` no document type allows: a `$ref`, which the schema does. */
  const refClassNode = (className: JsonObject): JxElement => {
    const decoded: JsonObject = { className, style: { color: "red" }, tagName: "p" };
    /* SAFETY: deliberately outside JxElement. The document schema lets `className` be a `$ref`
       (`StringOrRef`), which the TypeScript member narrows to a string; the compiler reads it with
       runtime checks, which is what this pins. */
    return decoded as JxElement;
  };

  test("an author's class is never the handle", () => {
    const styled: JxElement = { className: "card", style: { color: "red" }, tagName: "div" };
    const plain: JxElement = { className: "card", tagName: "div" };
    const sheet = compileStyles({ children: [styled, plain], tagName: "main" });
    expect(sheet).toContain(".jx-0 { color: red }");
    expect(sheet).not.toContain(".card");
    expect(renderStaticNode(styled, null)).toBe('<div class="card jx-0"></div>');
    expect(renderStaticNode(plain, null)).toBe('<div class="card"></div>');
  });

  test("two elements sharing a class keep their own rules", () => {
    const sheet = compileStyles({
      children: [
        { className: "card", style: { color: "red" }, tagName: "div" },
        { className: "card", style: { color: "blue" }, tagName: "div" },
      ],
      tagName: "main",
    });
    expect(sheet).toContain(".jx-0 { color: red }");
    expect(sheet).toContain(".jx-1 { color: blue }");
  });

  test("a bound className or id never reaches a selector", () => {
    const byClass: JxElement = {
      className: "${state.cls}",
      style: { color: "red" },
      tagName: "p",
    };
    const byId: JxElement = { id: "${state.pid}", style: { color: "blue" }, tagName: "p" };
    const doc: JxElement = { children: [byClass, byId], tagName: "main" };
    const sheet = compileStyles(doc);
    expect(sheet).not.toContain("${");
    const scope: JxScope = { cls: "hot", pid: "box" };
    expect(renderStaticNode(byClass, scope)).toBe('<p class="hot jx-0"></p>');
    expect(renderStaticNode(byId, scope)).toBe('<p id="box" class="jx-1"></p>');
  });

  test("a $ref className composes instead of aborting the build", () => {
    const node = refClassNode({ $ref: "#/state/cls" });
    expect(compileStyles(node)).toContain(".jx-0 { color: red }");
    expect(renderStaticNode(node, { cls: "hot" })).toBe('<p class="hot jx-0"></p>');
    // An unresolved one leaves the handle alone.
    expect(renderStaticNode(node, null)).toBe('<p class="jx-0"></p>');
  });

  test("an id is not the handle", () => {
    const node: JxElement = { id: "1st", style: { color: "red" }, tagName: "p" };
    const sheet = compileStyles(node);
    expect(sheet).toContain(".jx-0 { color: red }");
    expect(sheet).not.toContain("#1st");
    expect(renderStaticNode(node, null)).toBe('<p id="1st" class="jx-0"></p>');
  });

  test("a rule on an element with an id weighs what its sibling's does", () => {
    const sheet = compileStyles({
      children: [
        { id: "intro", style: { color: "red" }, tagName: "p" },
        { style: { color: "red" }, tagName: "p" },
      ],
      style: { "& p": { color: "blue" } },
      tagName: "section",
    });
    expect(sheet).toContain(".jx-0 p { color: blue }");
    expect(sheet).toContain(".jx-1 { color: red }");
    expect(sheet).toContain(".jx-2 { color: red }");
    expect(sheet).not.toContain("#intro");
  });

  test("attributes.class replaces className and keeps the handle", () => {
    const node: JxElement = {
      attributes: { class: "b", href: "/x" },
      className: "a",
      style: { color: "red" },
      tagName: "a",
    };
    compileStyles(node);
    expect(renderStaticNode(node, null)).toBe('<a class="b jx-0" href="/x"></a>');
  });

  test("a className beside attributes.class writes one class attribute without a handle too", () => {
    const node: JxElement = { attributes: { class: "b" }, className: "a", tagName: "a" };
    expect(renderStaticNode(node, null)).toBe('<a class="b"></a>');
  });

  test("assignment is idempotent", () => {
    const node: JxElement = { style: { color: "red" }, tagName: "p" };
    const doc: JxElement = { children: [node], tagName: "main" };
    compileStyles(doc);
    const first = styleHandleOf(node);
    const again = compileStyles(doc);
    expect(first).toBe("jx-0");
    expect(styleHandleOf(node)).toBe(first);
    expect(again.split(".jx-0 {").length).toBe(2);
    expect(renderStaticNode(node, null)).toBe('<p class="jx-0"></p>');
  });

  test("the handle survives a spread and stays out of JSON", () => {
    const node: JxElement = { style: { color: "red" }, tagName: "p" };
    compileStyles(node);
    expect(styleHandleOf({ ...node })).toBe("jx-0");
    expect(JSON.stringify(node)).toBe('{"style":{"color":"red"},"tagName":"p"}');
    expect(styleHandleOf({ tagName: "p" })).toBeUndefined();
  });

  test("a repeater's item template gets one handle, in walk order", () => {
    const row = (color: string): JxElement => ({
      style: { ":hover": { color: "black" }, color },
      tagName: "li",
    });
    const whole = row("green");
    const member = row("blue");
    const sibling: JxElement = { style: { color: "red" }, tagName: "p" };
    const sheet = compileStyles({
      children: [
        sibling,
        { children: { $prototype: "Array", items: [], map: whole }, tagName: "ul" },
        { children: [{ $prototype: "Array", items: [], map: member }], tagName: "ul" },
        // A repeater with no template has nothing to style.
        { children: [{ $prototype: "Array", items: [] }], tagName: "ul" },
      ],
      tagName: "main",
    });
    expect(styleHandleOf(sibling)).toBe("jx-0");
    expect(styleHandleOf(whole)).toBe("jx-1");
    expect(styleHandleOf(member)).toBe("jx-2");
    expect(sheet).toContain(".jx-1 { color: green }");
    expect(sheet).toContain(".jx-1:hover { color: black }");
    expect(sheet).toContain(".jx-2:hover { color: black }");
  });

  test("an unhandled element keeps its attributes.class bytes", () => {
    expect(buildAttrs({ attributes: { class: "b", href: "/x" }, tagName: "a" }, null)).toBe(
      ' class="b" href="/x"',
    );
  });

  test("a component sheet reaches a definition whose children is one repeater", () => {
    const doc: JxElement = {
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/rows" },
        map: { className: "row", style: { color: "red" }, tagName: "li" },
      },
      state: { rows: [] },
      tagName: "x-list",
    };
    expect(buildComponentCSS("x-list", doc.style, doc, {})).toBe(
      "x-list { display: block }\n.x-list-0 { color: red }\n",
    );
  });
});

// ─── $description comments ────────────────────────────────────────────────────

describe("compileStyles — $description comments (spec.md §9.2)", () => {
  const sheetOf = (built: string) => built.slice("<style>\n".length, -"\n</style>".length);

  test("a described base rule is preceded by its comment", () => {
    const built = compileStyles({
      style: { $description: "why", color: "red" },
      tagName: "div",
    });
    expect(sheetOf(built)).toBe("/* why */\n.jx-0 { color: red }");
  });

  test("a nested block's comment sits above its own rule only", () => {
    const built = compileStyles({
      style: { ":hover": { $description: "the hover", color: "blue" }, color: "red" },
      tagName: "div",
    });
    expect(sheetOf(built)).toBe(
      ".jx-0 { color: red }\n/* the hover */\n.jx-0:hover { color: blue }",
    );
  });

  test("each @font-face block in an array carries its own comment", () => {
    const built = compileStyles({
      style: {
        "@font-face": [
          { $description: "regular", fontFamily: "A", src: "url(/a.woff2)" },
          { $description: "bold", fontFamily: "A", fontWeight: "700", src: "url(/b.woff2)" },
        ],
      },
      tagName: "div",
    });
    expect(sheetOf(built)).toBe(
      "/* regular */\n@font-face { font-family: A; src: url(/a.woff2) }\n" +
        "/* bold */\n@font-face { font-family: A; font-weight: 700; src: url(/b.woff2) }",
    );
  });

  test("a @keyframes block's comment sits above the animation", () => {
    const built = compileStyles({
      style: {
        "@keyframes pulse": { $description: "the pulse", from: { opacity: "0" } },
      },
      tagName: "div",
    });
    expect(sheetOf(built)).toBe("/* the pulse */\n@keyframes pulse { from { opacity: 0 } }");
  });

  test("both copies of a scheme-query block carry the comment", () => {
    const built = compileStyles(
      { style: { "@--dark": { $description: "dark", color: "#fff" } }, tagName: "div" },
      { "--dark": "(prefers-color-scheme: dark)" },
    );
    const lines = sheetOf(built).split("\n");
    const comments = lines.flatMap((line, i) => (line === "/* dark */" ? [i] : []));
    expect(comments).toHaveLength(2);
    expect(lines[comments[0]! + 1]).toContain("@media (prefers-color-scheme: dark)");
    expect(lines[comments[1]! + 1]).toContain('[data-color-scheme="dark"]');
  });

  test("</style in a description is escaped with the block", () => {
    const built = compileStyles({
      style: { $description: "ends </style> early */ twice", color: "red" },
      tagName: "div",
    });
    expect(sheetOf(built).split("\n")).toEqual([
      String.raw`/* ends <\/style> early * / twice */`,
      ".jx-0 { color: red }",
    ]);
    expect(built.split("</style").length).toBe(2);
  });
});

describe("buildComponentCSS — $description comments (spec.md §9.2)", () => {
  test("a component sheet carries its rules' comments", () => {
    const doc: JxElement = {
      children: [{ style: { $description: "the label", color: "red" }, tagName: "span" }],
      style: {
        $description: "the host",
        ":host(.wide)": { $description: "when wide", width: "100%" },
        display: "block",
      },
      tagName: "x-card",
    };
    expect(buildComponentCSS("x-card", doc.style, doc, {})).toBe(
      "/* the host */\nx-card { display: block }\n" +
        "/* when wide */\nx-card.wide { width: 100% }\n" +
        "/* the label */\n.x-card-0 { color: red }\n",
    );
  });
});

// ─── External classes (compiler.md §3) ───────────────────────────────────────

describe("external class predicates and config", () => {
  test("externalClassConfig strips exactly the reserved keys", () => {
    expect([...EXTERNAL_CONFIG_RESERVED].toSorted()).toEqual([
      "$export",
      "$prototype",
      "$src",
      "default",
      "description",
      "timing",
    ]);
    expect(
      externalClassConfig({
        $export: "W",
        $prototype: "Weather",
        $src: "./W.class.json",
        // Reserved by the interpreter's longer list, not by this one: they reach the class.
        body: "kept",
        city: "Lancaster",
        default: 1,
        description: "d",
        name: "kept",
        nested: { a: [1, 2] },
        timing: "client",
      }),
    ).toEqual({ body: "kept", city: "Lancaster", name: "kept", nested: { a: [1, 2] } });
  });

  test("isExternalClassDef excludes every built-in prototype", () => {
    for (const name of BUILT_IN_PROTOTYPES) {
      expect(isExternalClassDef({ $prototype: name })).toBe(false);
      expect(isClientExternalClass({ $prototype: name, timing: "client" })).toBe(false);
    }
    expect(isExternalClassDef({ $prototype: "Weather" })).toBe(true);
    expect(isExternalClassDef({ default: 1 })).toBe(false);
    expect(isExternalClassDef("Weather")).toBe(false);
  });

  test("only an explicit timing client is a client external class", () => {
    expect(isClientExternalClass({ $prototype: "Weather", timing: "client" })).toBe(true);
    expect(isClientExternalClass({ $prototype: "Weather" })).toBe(false);
    expect(isClientExternalClass({ $prototype: "Weather", timing: "compiler" })).toBe(false);
    expect(isClientExternalClass({ $prototype: "Weather", timing: "server" })).toBe(false);
  });

  test("buildInitialScope marks a client-timed external class runtime-only", () => {
    const scope = buildInitialScope({
      built: { $prototype: "Weather" },
      label: "${state.live.city}",
      live: { $prototype: "Weather", timing: "client" },
    });
    expect(isRuntimeOnlyStateKey(scope, "live")).toBe(true);
    // An entry that reads it cannot resolve before hydration either.
    expect(isRuntimeOnlyStateKey(scope, "label")).toBe(true);
    expect(isRuntimeOnlyStateKey(scope, "built")).toBe(false);
    expect(scope.live).toBeUndefined();
  });

  test("collectClientClasses shares one import between entries naming one module", () => {
    const classes = collectClientClasses(
      {
        a: { $prototype: "Weather", timing: "client", zip: 1 },
        b: { $prototype: "Weather", timing: "client" },
        c: { $prototype: "Session", timing: "client" },
        n: 1,
      },
      (def) => `/assets/class-${def.$prototype}.js`,
    );
    expect(classes.imports).toEqual([
      "import _JxClass0 from '/assets/class-Weather.js';",
      "import _JxClass1 from '/assets/class-Session.js';",
    ]);
    expect(classes.entries).toEqual([
      { binding: "_JxClass0", config: { zip: 1 }, key: "a", name: "Weather" },
      { binding: "_JxClass0", config: {}, key: "b", name: "Weather" },
      { binding: "_JxClass1", config: {}, key: "c", name: "Session" },
    ]);
    expect(collectClientClasses({ n: 1 })).toEqual({ entries: [], imports: [] });
  });
});

describe("markLiteral (spec.md §8.4)", () => {
  test("an element is marked and a copy is returned", () => {
    const source: JxElement = { children: [{ tagName: "b", textContent: "x" }], tagName: "p" };
    const marked = markLiteral([source]);
    expect(isLiteralNode(marked[0])).toBe(true);
    expect(JSON.stringify(marked)).toBe(
      '[{"children":[{"tagName":"b","textContent":"x","$literal":true}],"tagName":"p","$literal":true}]',
    );
    expect(marked[0]).not.toBe(source);
    expect(isLiteralNode(source)).toBe(false);
    expect(isLiteralNode("p")).toBe(false);
  });

  test("a string with a template is split so no part holds one", () => {
    const parts = markLiteral(["a ${b} ${c}"]);
    expect(parts).toEqual(["a $", "{b} $", "{c}"]);
    expect(parts.join("")).toBe("a ${b} ${c}");
    expect(parts.some((p) => isTemplateString(p))).toBe(false);
  });

  test("a string without one is unchanged", () => {
    expect(markLiteral(["plain", "$ {"])).toEqual(["plain", "$ {"]);
  });

  test("a literal node is never dynamic", () => {
    expect(isDynamic({ $literal: true, textContent: "${state.x}" })).toBe(false);
  });

  test("renderStaticNode renders a literal node's template text as written", () => {
    const node: JxElement = {
      $literal: true,
      attributes: { title: "${state.x}" },
      style: { color: "${state.x}" },
      tagName: "p",
      textContent: "a ${state.x}",
    };
    assignStyleHandles(node, { n: 0 }, "jx");
    expect(renderStaticNode(node, { x: "v" })).toBe(
      `<p class="jx-0" style="${styleVariable("jx-0", "${state.x}")}: \${state.x}" ` +
        'title="${state.x}">a ${state.x}</p>',
    );
    const inner: JxElement = { $literal: true, innerHTML: "<i>${state.x}</i>", tagName: "p" };
    expect(renderStaticNode(inner, { x: "v" })).toBe("<p><i>${state.x}</i></p>");
  });
});

describe("emitStatementsFn", () => {
  type Body = Parameters<typeof compileStatements>[0];
  type Def = Parameters<typeof emitStatementsFn>[0];
  interface Target {
    cart?: string[];
    qty?: number;
  }
  const build = (def: Def, body: Body) => {
    const compiled = compileStatements(body, {
      dispatchTarget: "target",
      eventParam: "e",
      statePrefix: "state",
    });
    const src = emitStatementsFn(def, compiled);
    // SAFETY: test-only evaluation of the emitted callable source, an arrow function of
    // Positional arguments over the `state` and `target` closed over by the wrapper.
    return new Function("state", "target", `${formulaGuardSource()}\nreturn ${src}`) as (
      state: Target,
      target: EventTarget,
    ) => (...a: number[] | string[]) => Promise<void>;
  };

  test("maps positional arguments onto parameter names and applies defaults", async () => {
    const make = build({ parameters: ["item", { name: "qty", default: 2 }] }, [
      { operator: "push", target: { $ref: "#/state/cart" }, value: { $ref: "$args/item" } },
      { operator: "=", target: { $ref: "#/state/qty" }, value: { $ref: "$args/qty" } },
    ]);
    const state: Target = { cart: [], qty: 0 };
    await make(state, new EventTarget())("apple");
    expect(state.cart).toEqual(["apple"]);
    expect(state.qty).toBe(2);
  });

  test("returns a promise", () => {
    const make = build({ parameters: ["x"] }, [
      { operator: "pop", target: { $ref: "#/state/cart" } },
    ]);
    expect(make({ cart: [] }, new EventTarget())(1)).toBeInstanceOf(Promise);
  });

  test("runs without an event: the event verbs are no-ops and dispatch uses the given target", async () => {
    const make = build({ parameters: ["x"] }, [
      { stopPropagation: true },
      { preventDefault: true },
      { dispatchEvent: "ping", detail: { $ref: "$args/x" } },
    ]);
    const target = new EventTarget();
    const seen: unknown[] = [];
    target.addEventListener("ping", (ev) => {
      seen.push(ev instanceof CustomEvent ? ev.detail : undefined);
    });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.resolves` as void, but it returns a Promise at runtime.
    await expect(make({}, target)(7)).resolves.toBeUndefined();
    expect(seen).toEqual([7]);
  });
});

describe("fillSlotted", () => {
  test("each placeholder takes its child's render", () => {
    const slotted: SlottedChild[] = [];
    const a = slotPlaceholder(slotted, "a");
    const b = slotPlaceholder(slotted, "b");
    expect(fillSlotted(`<i>${a}</i>${b}`, slotted, (c) => `[${String(c)}]`)).toBe("<i>[a]</i>[b]");
  });

  test("a missing entry throws naming the instance", () => {
    expect(() => fillSlotted("<!--jx-slotted 3-->", [], String)).toThrow(/component instance/);
  });

  test("renderStaticNode fills a static render's placeholders in the scope it was given", () => {
    const node: JxElement = { innerHTML: "<!--jx-slotted 0-->", tagName: "my-box" };
    keepSlotted(node, [{ tagName: "b", textContent: "${state.v}" }]);
    expect(renderStaticNode(node, { v: "hi" }, null)).toBe("<my-box><b>hi</b></my-box>");
  });

  test("isDynamic sees a template among an instance's slotted children", () => {
    const bound: JxElement = { tagName: "my-box" };
    keepSlotted(bound, [{ tagName: "span", textContent: "${state.n}" }]);
    const plain: JxElement = { tagName: "my-box" };
    keepSlotted(plain, [{ tagName: "span", textContent: "x" }]);
    expect(isDynamic(bound)).toBe(true);
    expect(isDynamic(plain)).toBe(false);
  });
});

describe("carryStyleHandles", () => {
  test("gives a copy the handle of each styled object in the source, at any depth", () => {
    const div: JxElement = {
      children: ["text", { style: {}, tagName: "b" }],
      style: { color: "red" },
      tagName: "div",
    };
    const em: JxElement = { style: { color: "blue" }, tagName: "em" };
    const parent: JxElement = { children: [div, { tagName: "p" }] };
    keepSlotted(parent, [em]);
    const counter = { n: 0 };
    assignStyleHandles(div, counter, "jxs");
    assignStyleHandles(em, counter, "jxs");
    // A structured clone drops the symbol-keyed handles, as the erased copy does.
    const copy: JxElement = structuredClone(parent);
    expect(styleHandleOf(copy)).toBeUndefined();
    carryStyleHandles(parent, copy);
    /* SAFETY: the clone keeps the parent's children array and its `$slotted` list, in order. */
    const [copiedDiv, copiedP] = copy.children as JxElement[];
    /* SAFETY: as above; the list is the one `keepSlotted` wrote. */
    const [copiedEm] = (copy as { $slotted: JxElement[] }).$slotted;
    expect(styleHandleOf(copiedDiv!)).toBe("jxs-0");
    /* SAFETY: the clone of `div` keeps its child array, whose second member is the styled `b`. */
    const [, copiedB] = copiedDiv!.children as JxElement[];
    expect(styleHandleOf(copiedB!)).toBe("jxs-1");
    expect(styleHandleOf(copiedP!)).toBeUndefined();
    expect(styleHandleOf(copiedEm!)).toBe("jxs-2");
  });

  test("leaves a copy alone where the source has an array the copy does not", () => {
    const source: JxElement = { children: [{ style: { color: "red" }, tagName: "div" }] };
    assignStyleHandles(source, { n: 0 }, "jxs");
    const copy: JxElement = {};
    expect(() => carryStyleHandles(source, copy)).not.toThrow();
    expect(styleHandleOf(copy)).toBeUndefined();
  });

  test("ignores a primitive or a missing counterpart on either side", () => {
    expect(() => carryStyleHandles("text", "text")).not.toThrow();
    expect(() => carryStyleHandles({ a: 1 }, { b: 1 })).not.toThrow();
    expect(() => carryStyleHandles(1, { a: 1 })).not.toThrow();
  });
});
