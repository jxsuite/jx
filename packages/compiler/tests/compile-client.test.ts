import { describe, expect, test } from "bun:test";
import { unguarded } from "./unguarded";
import { compileClient } from "../src/targets/compile-client";
import { cookieHelperSource, styleVariable } from "../src/shared";
import type {
  JsonObject,
  JsonValue,
  JxAttributeValue,
  JxDocument,
  JxFunctionDef,
} from "@jxsuite/schema/types";

/** A stand-in for `fetch` that answers each call with a canned response. */
type StubFetch = (url: string, init: RequestInit) => Promise<Response>;

/** A document whose children include primitives the schema rejects but the compiler must render. */
interface PrimitiveChildrenFixture {
  children: (string | number | boolean | null | undefined)[];
  tagName: string;
}

function primitiveChildrenDoc(fixture: PrimitiveChildrenFixture): JxDocument {
  /*
   * SAFETY: The schema allows only elements and strings as children, so this fixture is
   * deliberately outside JxDocument; compileClient walks children with runtime checks (skipping
   * null/undefined, stringifying other primitives), which is exactly what these tests exercise.
   */
  return fixture as JxDocument;
}

describe("compileClient", () => {
  test("a literal node emits its templates as text and binds nothing", () => {
    const doc: JxDocument = {
      children: [
        {
          $literal: true,
          attributes: { title: "${state.a}" },
          children: [{ $literal: true, tagName: "code", textContent: "x ${state.a} y" }],
          style: { color: "${state.a}" },
          tagName: "p",
        },
      ],
      state: { a: { default: "hi" } },
    };
    const { files, html } = compileClient(doc, { title: "T" });
    expect(html).toContain("<code>x ${state.a} y</code>");
    expect(html).toContain('title="${state.a}"');
    expect(files[0]!.content).not.toContain("state.a} y");
    expect(html).not.toContain("data-bind");
  });

  test("children inside <pre> are concatenated without the readability indent", () => {
    const doc: JxDocument = {
      children: [
        {
          tagName: "pre",
          children: [
            {
              tagName: "code",
              children: [
                { tagName: "span", textContent: "const" },
                { tagName: "span", textContent: " x = 1;" },
                "\n",
                { tagName: "span", textContent: "return x;" },
              ],
            },
          ],
        },
        { tagName: "p", children: [{ tagName: "b", textContent: "a" }, "b"] },
      ],
      state: { unused: 0 },
    };
    const { html } = compileClient(doc, { title: "T" });
    expect(html).toContain(
      "<pre><code><span>const</span><span> x = 1;</span>\n<span>return x;</span></code></pre>",
    );
    // Block siblings still get the indent; inline siblings and text sit flush (compiler.md §8.1).
    expect(html).toContain("</pre>\n  <p><b>a</b>b</p>");
  });

  test("compiles counter example to pre-rendered HTML with bindings", () => {
    const counter = {
      children: [
        {
          style: { color: "#333", fontSize: "1.5rem" },
          tagName: "h1",
          textContent: { $ref: "#/state/label" },
        },
        {
          style: { fontSize: "3rem", fontWeight: "bold" },
          tagName: "p",
          textContent: "${state.count}",
        },
        {
          children: [
            {
              onclick: { $ref: "#/state/decrement" },
              tagName: "button",
              textContent: "\u2212",
            },
            {
              onclick: { $ref: "#/state/increment" },
              tagName: "button",
              textContent: "+",
            },
            {
              onclick: { $ref: "#/state/reset" },
              tagName: "button",
              textContent: "Reset",
            },
          ],
          style: { display: "flex", gap: "0.5rem" },
          tagName: "div",
        },
      ],
      state: {
        count: {
          default: 0,
          description: "Current counter value",
          type: "integer",
        },
        decrement: {
          $prototype: "Function",
          body: "state.count = Math.max(0, state.count - 1)",
        },
        increment: { $prototype: "Function", body: "state.count++" },
        label: {
          $prototype: "Function",
          body: "const c = state.count; return c > 0 ? 'Clicked ' + c + ' time' + (c === 1 ? '' : 's') : 'Click me!';",
        },
        reset: { $prototype: "Function", body: "state.count = 0" },
      },
      style: { display: "block", fontFamily: "system-ui, sans-serif" },
      tagName: "div",
    };

    const result = compileClient(counter, {
      reactivitySrc: "https://esm.sh/@vue/reactivity@3.5.32",
      title: "Counter",
    });

    // Should produce HTML and one JS file
    expect(result.files).toHaveLength(1);
    expect(result.files[0]!.path).toBe("app.js");

    // HTML should contain data-bind markers
    expect(result.html).toContain("data-bind");
    expect(result.html).toContain(":text-content=");
    expect(result.html).toContain("@click=");

    // HTML should contain pre-rendered static content
    expect(result.html).toContain("<h1");
    expect(result.html).toContain("<button");

    // HTML should NOT contain custom element registration
    expect(result.html).not.toContain("customElements.define");

    // JS module should have reactive state, bind, on
    const js = result.files[0]!.content;
    expect(js).toContain("const state = reactive({");
    expect(js).toContain("count: 0,");
    expect(js).toContain("const bind = {");
    expect(js).toContain("const on = {");
    expect(js).toContain("hydrate(document)");

    // Should NOT contain the whole expanded signal object
    expect(js).not.toContain('"type":"integer"');
  });

  test("extracts default from expanded signals", () => {
    const doc = {
      children: [{ tagName: "span", textContent: "${state.name}" }],
      state: {
        name: {
          default: "World",
          description: "Name to greet",
          type: "string",
        },
      },
      tagName: "div",
    };

    const result = compileClient(doc, { title: "Test" });
    const js = result.files[0]!.content;

    // Should use "World" as the default, not the full object
    expect(js).toContain('name: "World"');
    expect(js).not.toContain('"type":"string"');
  });

  test("handles $ref textContent correctly", () => {
    const doc = {
      children: [{ tagName: "h1", textContent: { $ref: "#/state/label" } }],
      state: {
        label: {
          $prototype: "Function",
          body: "return 'Hello';",
        },
      },
      tagName: "div",
    };

    const result = compileClient(doc, { title: "Test" });

    // H1 should have data-bind and :textContent binding
    expect(result.html).toContain("data-bind");
    expect(result.html).toContain(':text-content="label"');
    // Should NOT contain [object Object]
    expect(result.html).not.toContain("[object Object]");
  });

  test("handles event handlers with $ref", () => {
    const doc = {
      children: [
        {
          onclick: { $ref: "#/state/doSomething" },
          tagName: "button",
          textContent: "Click",
        },
      ],
      state: {
        doSomething: { $prototype: "Function", body: "console.log('clicked')" },
      },
      tagName: "div",
    };

    const result = compileClient(doc, { title: "Test" });

    expect(result.html).toContain('@click="doSomething"');
    expect(result.html).toContain("data-bind");
  });

  test("handles inline event handlers", () => {
    const doc = {
      children: [
        {
          onclick: { $prototype: "Function", body: "state.count++" },
          tagName: "button",
          textContent: "+",
        },
      ],
      state: { count: 0 },
      tagName: "div",
    };

    const result = compileClient(doc, { title: "Test" });

    // Should create an anonymous handler in the `on` object
    expect(result.html).toContain("data-bind");
    expect(result.html).toContain("@click=");
    const js = result.files[0]!.content;
    expect(js).toContain("state.count++");
  });

  test("a reactive declaration binds its variable, and the static one is a rule", () => {
    const style = { color: "${state.color}", fontSize: "1rem" };
    const doc = {
      children: [{ style, tagName: "span", textContent: "Hello" }],
      state: { color: "red" },
      tagName: "div",
    };

    const { files, html } = compileClient(doc, { title: "Test" });

    const name = styleVariable("jx-0", "${state.color}");
    expect(html).toContain(`.jx-0 { color: var(${name}); font-size: 1rem }`);
    // The prerender sets the value, and the binding keeps setting it.
    expect(html).toContain(`style="${name}: red"`);
    expect(html).toContain(':style="_s0"');
    expect(files[0]!.content).toContain(`_s0: () => [["${name}", (state.color)]]`);
  });

  test("two reactive values on one element share one :style binding", () => {
    const { files, html } = compileClient(
      {
        children: [
          {
            style: { color: "${state.a}", ":hover": { color: "${state.b}" } },
            tagName: "span",
          },
        ],
        state: { a: "red", b: "blue" },
        tagName: "div",
      },
      {},
    );
    expect(html.match(/:style=/g)).toHaveLength(1);
    expect(files[0]!.content).toContain(
      `[["${styleVariable("jx-0", "${state.a}")}", (state.a)], ` +
        `["${styleVariable("jx-0", "${state.b}")}", (state.b)]]`,
    );
    expect(html).toContain(`.jx-0:hover { color: var(${styleVariable("jx-0", "${state.b}")}) }`);
  });

  test("a custom property keeps its case", () => {
    const { files, html } = compileClient(
      {
        children: [{ style: { "--rowFace": "${state.face}" }, tagName: "span" }],
        state: { face: "serif" },
        tagName: "div",
      },
      {},
    );
    expect(files[0]!.content).toContain('[["--rowFace", (state.face)]]');
    expect(html).toContain('style="--rowFace: serif"');
    // It is the author's own property, set under its own name: no rule declares it.
    expect(html).not.toContain("--jx-s");
  });

  test("a $ref style value binds through state", () => {
    const { files } = compileClient(
      {
        children: [
          {
            style: {
              color: { $ref: "#/state/theme/ink" },
              fontFamily: { $ref: "#/state/face" },
            },
            tagName: "span",
          },
        ],
        state: { face: "serif", theme: { default: { ink: "red" } } },
        tagName: "div",
      },
      {},
    );
    const js = files[0]!.content;
    expect(js).toContain(
      `["${styleVariable("jx-0", { $ref: "#/state/theme/ink" })}", state.theme?.ink]`,
    );
    expect(js).toContain(`["${styleVariable("jx-0", { $ref: "#/state/face" })}", state.face]`);
  });

  test("a nested block's template binds, with no declaration inline", () => {
    const { files, html } = compileClient(
      {
        children: [{ style: { ":hover": { color: "${state.c}" } }, tagName: "span" }],
        state: { c: "red" },
        tagName: "div",
      },
      {},
    );
    const name = styleVariable("jx-0", "${state.c}");
    expect(html).toContain(`.jx-0:hover { color: var(${name}) }`);
    expect(html).toContain(`style="${name}: red"`);
    expect(files[0]!.content).toContain(`[["${name}", (state.c)]]`);
  });

  test("a $switch case writes no declaration inline", () => {
    const { html } = compileClient(
      {
        children: [
          {
            $switch: { $ref: "#/state/tab" },
            cases: { a: { style: { color: "${state.c}" }, tagName: "em", textContent: "A" } },
            tagName: "div",
          },
        ],
        state: { c: "red", tab: "a" },
        tagName: "div",
      },
      {},
    );
    for (const [, declarations] of html.matchAll(/style="([^"]*)"/g)) {
      expect(declarations).toStartWith("--jx-s");
    }
  });

  test("hydration sets a style binding with setProperty", () => {
    const { files } = compileClient(
      {
        children: [{ style: { color: "${state.c}" }, tagName: "span" }],
        state: { c: "red" },
        tagName: "div",
      },
      {},
    );
    const js = files[0]!.content;
    expect(js).toContain(
      "for (const [n, x] of v) el.style.setProperty(n, x == null ? '' : String(x));",
    );
    expect(js).not.toContain("el.style[parts[1]]");
  });

  test("skips schema-only type defs", () => {
    const doc = {
      children: [{ tagName: "span", textContent: "${state.count}" }],
      state: {
        count: 0,
        nameType: { maxLength: 100, minLength: 1, type: "string" },
      },
      tagName: "div",
    };

    const result = compileClient(doc, { title: "Test" });
    const js = result.files[0]!.content;

    // Should skip nameType (schema-only), include count
    expect(js).toContain("count: 0");
    expect(js).not.toContain("nameType");
  });

  test("static node without dynamic values has no data-bind", () => {
    const doc = {
      children: [
        { tagName: "p", textContent: "Static text" },
        { tagName: "span", textContent: "${state.count}" },
      ],
      state: { count: 0 },
      tagName: "div",
    };

    const result = compileClient(doc, { title: "Test" });

    // The <p> should NOT have data-bind (it's fully static)
    expect(result.html).toContain("<p>Static text</p>");
    // The <span> should have data-bind
    expect(result.html).toMatch(/<span[^>]*data-bind/);
  });
});

// ─── Additional coverage: prototypes and bindings ──────────────────────────────

describe("compileClient — prototypes", () => {
  test("LocalStorage generates localStorage init with key and default", () => {
    const doc = {
      children: [],
      state: {
        prefs: {
          $prototype: "LocalStorage",
          default: { theme: "dark" },
          key: "user-prefs",
        },
      },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("localStorage");
    expect(js).toContain("user-prefs");
    expect(js).toContain("JSON.parse");
    expect(js).toContain("effect(");
  });

  test("SessionStorage generates sessionStorage init", () => {
    const doc = {
      children: [],
      state: { token: { $prototype: "SessionStorage", key: "auth-token" } },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("sessionStorage");
    expect(js).toContain("auth-token");
  });

  test("Request with headers and body generates fetch options", () => {
    const doc = {
      children: [],
      state: {
        data: {
          $prototype: "Request",
          body: { action: "save" },
          headers: { "Content-Type": "application/json" },
          method: "POST",
          url: "/api/submit",
        },
      },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("method:");
    expect(js).toContain("POST");
    expect(js).toContain("headers:");
    expect(js).toContain("body:");
  });

  test("Request with template URL checks for undefined", () => {
    const doc = {
      children: [],
      state: {
        id: 1,
        user: { $prototype: "Request", url: "/api/${state.id}" },
      },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("undefined");
    expect(js).toContain("const url = `");
  });

  test("a Request with urlParams carries the url helper once", () => {
    const doc = {
      children: [],
      state: {
        a: { $prototype: "Request", url: "/a", urlParams: { q: "x" } },
        b: { $prototype: "Request", url: { $ref: "#/state/endpoint" } },
        endpoint: "/b",
      },
      tagName: "div",
    };
    const js = compileClient(doc, { title: "Test" }).files[0]!.content;
    expect(js.split("function __jxRequestUrl(").length - 1).toBe(1);
    expect(js).toContain('__jxRequestUrl("/a", { q: "x" })');
  });

  test("a page whose Requests need no helper carries none", () => {
    const doc = {
      children: [],
      state: { d: { $prototype: "Request", url: "/api/${state.n}" }, n: 1 },
      tagName: "div",
    };
    expect(compileClient(doc, { title: "Test" }).files[0]!.content).not.toContain("__jxRequestUrl");
  });

  test("imports onEffectCleanup when a Request auto-fetches", () => {
    const doc = {
      children: [],
      state: { d: { $prototype: "Request", url: "/api/d" } },
      tagName: "div",
    };
    const js = compileClient(doc, { title: "Test" }).files[0]!.content;
    expect(js).toContain("import { reactive, effect, onEffectCleanup } from '@vue/reactivity';");
  });

  test("a page without an auto-fetching Request keeps its import line", () => {
    const none = compileClient({ children: [], state: { n: 0 }, tagName: "div" }, { title: "T" });
    const manual = compileClient(
      {
        children: [],
        state: { d: { $prototype: "Request", manual: true, url: "/api/d" } },
        tagName: "div",
      },
      { title: "T" },
    );
    for (const out of [none, manual]) {
      expect(out.files[0]!.content).toContain(
        "import { reactive, effect } from '@vue/reactivity';",
      );
      expect(out.files[0]!.content).not.toContain("onEffectCleanup");
    }
  });

  test("Cookie reads through the inlined helper and persists through an effect", () => {
    const doc = {
      children: [],
      state: {
        session: { $prototype: "Cookie", default: "anon", name: "sid", sameSite: "lax" },
      },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    const helper = cookieHelperSource();
    expect(js.split(helper)).toHaveLength(2);
    expect(js).toContain("__jxCookieRead(document.cookie, _n)");
    expect(js).toContain("const _t = __jxCookieText(");
    expect(js).toContain("document.cookie = _t;");
    expect(js).toContain('"sameSite":"lax"');
    expect(js).not.toContain("new RegExp");
  });

  test("two Cookie entries compile to a module that parses", () => {
    const doc = {
      children: [],
      state: {
        a: { $prototype: "Cookie", name: "a" },
        b: { $prototype: "Cookie", name: "__Host-b", default: 1 },
      },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    expect(() =>
      new Bun.Transpiler({ loader: "js" }).transformSync(files[0]!.content),
    ).not.toThrow();
  });

  test("a page without a Cookie entry carries no cookie helper", () => {
    const doc = { children: [], state: { n: 1 }, tagName: "div" };
    const { files } = compileClient(doc, { title: "Test" });
    expect(files[0]!.content).not.toContain("__jxCookieRead");
  });

  test("manual Request emits only a comment", () => {
    const doc = {
      children: [],
      state: { data: { $prototype: "Request", manual: true, url: "/api" } },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("manual Request");
    expect(js).not.toContain("fetch(url");
  });
});

describe("compileClient — mapped arrays", () => {
  test("generates lit-html imports for mapped arrays", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: { tagName: "li", textContent: "${$map.item.name}" },
          },
          tagName: "ul",
        },
      ],
      state: { items: [{ name: "A" }] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("import { html, noChange, nothing, render } from 'lit-html'");
    expect(js).toContain(".map((item, index)");
  });

  test("mapped array as a member among sibling children (wrapper-less)", () => {
    const doc = {
      children: [
        {
          children: [
            { tagName: "li", textContent: "header" },
            {
              $prototype: "Array",
              items: { $ref: "#/state/items" },
              map: { tagName: "li", textContent: "${$map.item.name}" },
            },
            { tagName: "li", textContent: "footer" },
          ],
          tagName: "ul",
        },
      ],
      state: { items: [{ name: "A" }] },
      tagName: "div",
    };
    const { files, html } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    // Whole children region rendered via one lit binding on the <ul>, no extra wrapper element.
    expect(js).toContain("import { html, noChange, nothing, render } from 'lit-html'");
    expect(js).toContain(".map((item, index)");
    expect(js).toContain("header");
    expect(js).toContain("footer");
    // The <ul> itself carries the render binding — no extra wrapper element is introduced.
    expect(html).toContain('<ul data-bind :render="_children0"></ul>');
  });

  test("two mapped arrays as siblings under one parent", () => {
    const doc = {
      children: [
        {
          children: [
            { $prototype: "Array", items: { $ref: "#/state/a" }, map: { tagName: "i" } },
            { $prototype: "Array", items: { $ref: "#/state/b" }, map: { tagName: "b" } },
          ],
          tagName: "div",
        },
      ],
      state: { a: [], b: [] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    // Both arrays live in a single lit children binding (one part per parent — no collision).
    expect(js.match(/\.map\(\(item, index\)/g)?.length).toBe(2);
  });

  test("mapped array with static items array", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: ["one", "two"],
            map: { tagName: "li", textContent: "${$map.item}" },
          },
          tagName: "ul",
        },
      ],
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain('["one","two"]');
  });

  test("mapped array with nested children in map template", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/todos" },
            map: {
              children: [
                { tagName: "span", textContent: "${$map.item.text}" },
                { tagName: "button", textContent: "X" },
              ],
              tagName: "div",
            },
          },
          tagName: "div",
        },
      ],
      state: { todos: [] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("<span>");
    expect(js).toContain("<button>");
  });

  test("mapped array with style in map template", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              style: { color: "red", fontWeight: "bold" },
              tagName: "div",
              textContent: "${$map.item}",
            },
          },
          tagName: "div",
        },
      ],
      state: { items: [] },
      tagName: "div",
    };
    const { html, files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    // A row's literal declarations are a rule on the template's handle, not an inline copy.
    expect(html).toContain(".jx-0 { color: red; font-weight: bold }");
    expect(js).toContain('class="jx-0"');
    expect(js).not.toContain("color: red");
    expect(js).not.toContain("font-weight: bold");
  });
});

describe("compileClient — $ref bindings and attributes", () => {
  test("$ref attribute creates :attr binding", () => {
    const doc = {
      children: [
        {
          attributes: { href: { $ref: "#/state/link" } },
          tagName: "a",
          textContent: "Home",
        },
      ],
      state: { link: "/home" },
      tagName: "div",
    };
    const { html, files } = compileClient(doc, { title: "Test" });
    expect(html).toContain(':attr.href="link"');
    expect(files[0]!.content).toContain("() => state.link");
  });

  test("one whole expression on a reflected property binds the attribute, which can be removed", () => {
    const doc = {
      children: [
        { tagName: "p", title: "${state.note}" },
        { tagName: "p", title: "Note: ${state.note}" },
      ],
      state: { note: "" },
      tagName: "div",
    };
    const { html } = compileClient(doc, { title: "Test" });
    expect(html).toContain(':attr.title="_t0"');
    expect(html).toContain(':title="_t1"');
  });

  test("template attribute creates :attr binding", () => {
    const doc = {
      children: [
        {
          attributes: { href: "/item/${state.id}" },
          tagName: "a",
          textContent: "View",
        },
      ],
      state: { id: 5 },
      tagName: "div",
    };
    const { html } = compileClient(doc, { title: "Test" });
    expect(html).toContain(":attr.href=");
    expect(html).toContain("data-bind");
  });

  test("$ref on non-reserved prop creates property binding", () => {
    const doc = {
      children: [{ tagName: "input", value: { $ref: "#/state/val" } }],
      state: { val: "hello" },
      tagName: "div",
    };
    const { files, html } = compileClient(doc, { title: "Test" });
    expect(html).toContain(':value="_t0"');
    expect(files[0]!.content).toContain('_t0: () => state.val ?? ""');
  });

  test("template on non-reserved prop creates property binding", () => {
    const doc = {
      children: [{ tagName: "div", title: "Position: ${state.x}" }],
      state: { x: 10 },
      tagName: "div",
    };
    const { html } = compileClient(doc, { title: "Test" });
    expect(html).toContain(":title=");
  });

  test("nested $ref path uses underscore-delimited key", () => {
    const doc = {
      children: [{ tagName: "span", textContent: { $ref: "#/state/user/name" } }],
      state: { user: { name: "Alice" } },
      tagName: "div",
    };
    const { html, files } = compileClient(doc, { title: "Test" });
    expect(html).toContain(':text-content="user_name"');
    expect(files[0]!.content).toContain("state.user?.name");
  });
});

describe("compileClient — module structure", () => {
  test("Function with $src generates import statement", () => {
    const doc = {
      children: [],
      state: {
        compute: { $prototype: "Function", $src: "./helpers.js" },
        transform: { $prototype: "Function", $src: "./helpers.js" },
      },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("import { compute, transform } from './helpers.js'");
  });

  test("a value-returning body bound to an event compiles to a handler", () => {
    const doc: JxDocument = {
      children: [{ onclick: { $ref: "#/state/toggle" }, tagName: "button" }],
      state: {
        open: false,
        toggle: { $prototype: "Function", body: "state.open = !state.open; return state.open" },
      },
      tagName: "div",
    };
    const js = compileClient(doc, { title: "Test" }).files[0]!.content;
    expect(js).not.toContain("state.toggle = computed(");
    expect(js).toContain("state.toggle = (state) =>");
    expect(js).toContain("toggle: (e) => state.toggle(state, e)");
  });

  test("a string-body handler is reachable as state.key(…)", () => {
    const doc: JxDocument = {
      children: [{ onclick: { $ref: "#/state/go" }, tagName: "button" }],
      state: {
        feed: { $prototype: "Request", url: "/api/feed" },
        bump: { $prototype: "Function", body: "state.n = state.n + 1" },
        go: { $prototype: "Function", body: "state.bump(state)" },
        n: 0,
      },
      tagName: "div",
    };
    const js = compileClient(doc, { title: "Test" }).files[0]!.content;
    expect(js).toContain("state.bump = (state) => { state.n = state.n + 1");
    expect(js.indexOf("state.bump =")).toBeLessThan(js.indexOf("effect("));
    expect(js).toContain("state.bump(state)");
  });

  test("an inline on* handler is not put on state", () => {
    const doc: JxDocument = {
      children: [{ onclick: { $prototype: "Function", body: "state.n = 1" }, tagName: "button" }],
      state: { n: 0 },
      tagName: "div",
    };
    const js = compileClient(doc, { title: "Test" }).files[0]!.content;
    expect(js).not.toContain("state._h0");
  });

  test("includes computed import when computed entries present", () => {
    const doc = {
      children: [],
      state: {
        count: 0,
        doubled: { $prototype: "Function", body: "return state.count * 2;" },
      },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("import { reactive, effect, computed }");
  });

  test("hydrate includes render branch when lit-html is used", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: { tagName: "li", textContent: "${$map.item}" },
          },
          tagName: "ul",
        },
      ],
      state: { items: [] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("'render'");
    expect(js).toContain("render(v, el)");
  });

  test("custom modulePath reflected in output", () => {
    const doc = { children: [], tagName: "div" };
    const { html, files } = compileClient(doc, {
      modulePath: "scripts/main.js",
      title: "Test",
    });
    expect(html).toContain('src="./scripts/main.js"');
    expect(files[0]!.path).toBe("scripts/main.js");
  });

  test("null/undefined children are handled gracefully", () => {
    const doc = primitiveChildrenDoc({ children: [null, undefined, "text"], tagName: "div" });
    const { html } = compileClient(doc, { title: "Test" });
    expect(html).toContain("text");
  });

  test("self-closing tags in mapped array", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/images" },
            map: { tagName: "img" },
          },
          tagName: "div",
        },
      ],
      state: { images: [] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("<img>");
  });

  test("primitive number child node renders as text", () => {
    const doc = primitiveChildrenDoc({ children: [42], tagName: "div" });
    const { html } = compileClient(doc, { title: "Test" });
    expect(html).toContain("42");
  });

  test("primitive boolean child node renders as text", () => {
    const doc = primitiveChildrenDoc({ children: [true], tagName: "div" });
    const { html } = compileClient(doc, { title: "Test" });
    expect(html).toContain("true");
  });
});

describe("compileClient — template string state entries", () => {
  test("naked template string in state becomes computed", () => {
    const doc = {
      children: [{ tagName: "span", textContent: "${state.$label}" }],
      state: { $count: 5, $label: "${$count} items" },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    // Should be a computed, not a plain state entry
    expect(js).toContain("computed(");
    expect(js).toContain("$label");
  });

  /* Per spec.md §5.3, a single expression keeps its own type; a template with text around it is a
     string. The same line the runtime and the build-time scope draw. */
  test("a single expression keeps its type; a mixed template is a string", () => {
    const doc = {
      children: [{ tagName: "span", textContent: "${state.label}" }],
      state: { empty: "${state.count === 0}", count: 0, label: "Items: ${state.count}" },
      tagName: "div",
    };
    const js = compileClient(doc, { title: "Test" }).files[0]!.content;
    expect(js).toContain("() => (state.count === 0)");
    expect(js).toContain("() => `Items: ${state.count}`");
  });
});

describe("compileClient — innerHTML and textContent edge cases", () => {
  test("innerHTML property in pre-rendered node", () => {
    const doc = {
      children: [{ innerHTML: "<b>bold</b>", tagName: "div" }],
      state: {},
      tagName: "div",
    };
    const { html } = compileClient(doc, { title: "Test" });
    expect(html).toContain("<b>bold</b>");
  });

  test("textContent resolution fallback on dynamic content with binding", () => {
    // A node that has textContent as a template AND a $ref handler → needsBind=true
    // And textContent resolution may throw for unresolvable refs
    const doc = {
      children: [
        {
          onclick: { $ref: "#/state/handler" },
          tagName: "span",
          textContent: "${state.nonexistent.deep.path}",
        },
      ],
      state: {
        handler: { $prototype: "Function", body: "console.log('hi')" },
      },
      tagName: "div",
    };
    const { html } = compileClient(doc, { title: "Test" });
    // Should still render the span (with empty inner content on throw)
    expect(html).toContain("<span");
  });
});

describe("compileClient — mapped array advanced features", () => {
  test("self-closing input tag in mapped array", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/fields" },
            map: { tagName: "input" },
          },
          tagName: "div",
        },
      ],
      state: { fields: [] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("<input");
    // Self-closing should NOT have </input>
    expect(js).not.toContain("</input>");
  });

  test("attributes in map template (static and dynamic)", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              attributes: { "data-x": "static", "data-y": "${$map.item.id}" },
              tagName: "li",
              textContent: "${$map.item.name}",
            },
          },
          tagName: "ul",
        },
      ],
      state: { items: [] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain('data-x="static"');
    expect(js).toContain("data-y=");
    expect(js).toContain("item.id");
  });

  test("dynamic style value (template string) in map template", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              style: { color: "${$map.item.color}", fontSize: "14px" },
              tagName: "span",
              textContent: "${$map.item.text}",
            },
          },
          tagName: "div",
        },
      ],
      state: { items: [] },
      tagName: "div",
    };
    const { html, files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    // The row sets the variable its rule reads, and writes no declaration of its own.
    const name = styleVariable("jx-0", "${$map.item.color}");
    expect(unguarded(js)).toContain(`style="${name}: \${item.color}"`);
    expect(js).not.toContain("font-size: 14px");
    expect(html).toContain(`.jx-0 { color: var(${name}); font-size: 14px }`);
  });

  test("a $ref style value in a row template reads the row", () => {
    const { files } = compileClient(
      {
        children: [
          {
            children: {
              $prototype: "Array",
              items: { $ref: "#/state/items" },
              map: { style: { color: { $ref: "$map/item/ink" } }, tagName: "span" },
            },
            tagName: "div",
          },
        ],
        state: { items: [] },
        tagName: "div",
      },
      {},
    );
    const name = styleVariable("jx-0", { $ref: "$map/item/ink" });
    expect(unguarded(files[0]!.content)).toContain(`style="${name}: \${item?.ink}"`);
  });

  test("event handler with $ref in map template", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              onclick: { $ref: "#/state/$handler" },
              tagName: "button",
              textContent: "${$map.item.label}",
            },
          },
          tagName: "div",
        },
      ],
      state: {
        $handler: { $prototype: "Function", body: "console.log('clicked')" },
        items: [],
      },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("@click=");
    expect(js).toContain("on.$handler");
  });

  test("event handler with Function $prototype in map template", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              onclick: {
                $prototype: "Function",
                body: "items.splice($map.index, 1)",
              },
              tagName: "button",
              textContent: "Delete",
            },
          },
          tagName: "div",
        },
      ],
      state: { items: [] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("@click=");
    expect(js).toContain("items.splice(index, 1)");
  });

  test("contentEditable on mapped array item", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              contentEditable: "true",
              tagName: "div",
              textContent: "${$map.item.text}",
            },
          },
          tagName: "div",
        },
      ],
      state: { items: [] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    // Bound as the property, as every other row property is (spec.md §8.1).
    expect(unguarded(js)).toContain('.contentEditable="${"true"}"');
    expect(js).not.toContain("contenteditable=");
  });

  test("a repeater row binds its properties", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              label: { $ref: "$map/item/l" },
              tagName: "option",
              textContent: "${$map.item.l}",
              title: "t",
              value: "${$map.item.v}",
            },
          },
          tagName: "select",
        },
      ],
      state: { items: [{ l: "A", v: "a" }] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    const plain = unguarded(js);
    expect(plain).toContain('.value="${item.v}"');
    expect(plain).toContain('.title="${"t"}"');
    expect(plain).toContain('label="${item?.l ?? nothing}"');
  });

  test("a literal row property is bound", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: { disabled: true, tagName: "button", textContent: "${$map.item}" },
          },
          tagName: "div",
        },
      ],
      state: { items: ["a"] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    expect(unguarded(files[0]!.content)).toContain('.disabled="${true}"');
  });

  test("a static element keeps its href in the prerendered HTML", () => {
    const doc: JxDocument = {
      children: [
        { href: "/x", tagName: "a", textContent: "${state.label}" },
        { tagName: "textarea", value: "${state.label}" },
        { innerText: "a\nb", tagName: "p" },
      ],
      state: { label: "Go" },
      tagName: "div",
    };
    const { html } = compileClient(doc, { title: "Test" });
    expect(html).toMatch(/<a href="\/x" data-bind[^>]*>Go<\/a>/u);
    // A bound content property is prerendered as text and keeps its property binding.
    expect(html).toMatch(/<textarea data-bind :value="[^"]+">Go<\/textarea>/u);
    expect(html).toContain("<p>a<br>b</p>");
  });

  test("textContent as $ref object in map template", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              tagName: "span",
              textContent: { $ref: "#/state/label" },
            },
          },
          tagName: "div",
        },
      ],
      state: { items: [], label: "hello" },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("state.label");
  });

  test("innerHTML in map template", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: {
              innerHTML: "<b>${$map.item.html}</b>",
              tagName: "div",
            },
          },
          tagName: "div",
        },
      ],
      state: { items: [] },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("<b>");
    expect(js).toContain("item.html");
  });
});

describe("compileClient — $src function handlers", () => {
  const withButton = (entry: JsonObject) => ({
    children: [{ onclick: { $ref: "#/state/doSomething" }, tagName: "button", textContent: "Go" }],
    state: { doSomething: { $prototype: "Function", $src: "./actions.js", ...entry } },
    tagName: "div",
  });

  test("a $src handler bound to on* is bound as state and on", () => {
    const { files } = compileClient(withButton({}), { title: "Test" });
    const js = files[0]!.content;
    expect(js).toContain("import { doSomething } from './actions.js'");
    expect(js).toContain('state["doSomething"] = doSomething;');
    expect(js).toContain("return doSomething(state, event);");
    expect(js).not.toContain("computed(() => { return doSomething(state); })");
  });

  test("a $src entry the page only reads stays computed", () => {
    const doc = {
      children: [{ tagName: "p", textContent: "${state.doSomething}" }],
      state: { doSomething: { $prototype: "Function", $src: "./actions.js" } },
      tagName: "div",
    };
    const js = compileClient(doc, { title: "Test" }).files[0]!.content;
    expect(js).toContain("return doSomething(state);");
    expect(js).not.toContain('state["doSomething"] = doSomething;');
  });

  test("a $src handler is called with (state, event) whatever it declares", () => {
    const { files } = compileClient(withButton({ parameters: ["event"] }), { title: "Test" });
    expect(files[0]!.content).toContain("return doSomething(state, event);");
    expect(files[0]!.content).not.toContain("return doSomething(event);");
  });

  test("a handler declaring [event, state] binds both", () => {
    const doc = {
      children: [{ onclick: { $ref: "#/state/go" }, tagName: "button" }],
      state: {
        go: {
          $prototype: "Function",
          body: "state.n = event.detail",
          parameters: ["event", "state"],
        },
        n: 0,
      },
      tagName: "div",
    };
    const js = compileClient(doc, { title: "Test" }).files[0]!.content;
    expect(js).toContain("state.go = (state, event) => { state.n = event.detail");
    expect(js).toContain("go: (e) => state.go(state, e)");
  });

  test("a parameterised string body that returns a value is a handler", () => {
    const doc = {
      children: [{ onclick: { $ref: "#/state/double" }, tagName: "button" }],
      state: { double: { $prototype: "Function", body: "return x * 2", parameters: ["x"] } },
      tagName: "div",
    };
    const js = compileClient(doc, { title: "Test" }).files[0]!.content;
    expect(js).not.toContain("double: computed(");
    expect(js).toContain("return x * 2");
  });
});

describe("compileClient — refToBindingKey edge cases", () => {
  test("non-#/state/ prefix ref uses full path with underscores", () => {
    const doc = {
      children: [
        {
          tagName: "span",
          textContent: { $ref: "custom/path/value" },
        },
      ],
      state: { val: "x" },
      tagName: "div",
    };
    const { html } = compileClient(doc, { title: "Test" });
    // Should convert slashes to underscores for the non-standard ref
    expect(html).toContain(':text-content="custom_path_value"');
  });
});

describe("compileClient — self-closing element with mapped array", () => {
  test("self-closing tag with mapped array returns void element markup", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/items" },
            map: { tagName: "span", textContent: "${$map.item.name}" },
          },
          tagName: "input",
        },
      ],
      state: {
        items: { default: [{ name: "a" }], type: "array" },
      },
      tagName: "div",
    };
    const { html } = compileClient(doc, { title: "Test" });
    expect(html).toContain("<input");
    expect(html).not.toContain("</input>");
  });
});

// ─── $props on a mapped component tag ───────────────────────────────────────

describe("compileClient — $props in a map template", () => {
  test("emits lit property bindings for a template-valued $prop", () => {
    const result = compileClient(
      {
        children: {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { $props: { label: "${$map.item.name}" }, tagName: "ls-row" },
        },
        state: { rows: { default: [{ name: "A" }] } },
        tagName: "div",
        title: "T",
      },
      {},
    );

    const js = result.files[0]!.content;
    // $props was not handled at all here, so a component in a list received none of its per-item
    // Props — it upgraded and rendered its defaults forever.
    expect(unguarded(js)).toContain('.label="${item.name}"');
  });

  test("a binding among an instance's children in a repeater row is followed by a guard", () => {
    const result = compileClient(
      {
        children: {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: {
            children: ["${$map.item.name}", { tagName: "p", textContent: "static" }],
            tagName: "ls-row",
          },
        },
        state: { rows: { default: [{ name: "A" }] } },
        tagName: "div",
        title: "T",
      },
      {},
    );
    // The row's children are distributed into its slots, so the text part must not end at a sibling.
    expect(unguarded(result.files[0]!.content)).toContain("${item.name}<!---->");
  });

  test("lowers every $ref form to a real expression", () => {
    /** @param {string} ref */
    const propFor = (ref: string) => {
      const result = compileClient(
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/rows" },
            map: { $props: { p: { $ref: ref } }, tagName: "ls-row" },
          },
          state: { a: { b: 2 }, n: 1, rows: { default: [{}] } },
          tagName: "div",
          title: "T",
        },
        {},
      );
      return result.files[0]!.content.match(/\.p="[^"]*"/)?.[0];
    };

    // The bind-KEY generator flattens `/` to `_`, which is meaningless as an expression
    // (`state.$map_item`). These need the map callback's own parameters and real member paths.
    expect(unguarded(propFor("$map/item") ?? "")).toBe('.p="${item}"');
    expect(unguarded(propFor("$map/item/name") ?? "")).toBe('.p="${item?.name}"');
    expect(unguarded(propFor("$map/index") ?? "")).toBe('.p="${index}"');
    expect(unguarded(propFor("#/state/n") ?? "")).toBe('.p="${state.n}"');
    expect(unguarded(propFor("#/state/a/b") ?? "")).toBe('.p="${state.a?.b}"');
    expect(unguarded(propFor("loose") ?? "")).toBe('.p="${state.loose}"');
    expect(unguarded(propFor("parent#/a") ?? "")).toBe('.p="${state.a}"');
    expect(unguarded(propFor("window#/x/y") ?? "")).toBe('.p="${window.x?.y}"');
    expect(unguarded(propFor("document#/title") ?? "")).toBe('.p="${document.title}"');
  });

  test("emits a static $prop as a literal", () => {
    const result = compileClient(
      {
        children: {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { $props: { k: "static" }, tagName: "ls-row" },
        },
        state: { rows: { default: [{}] } },
        tagName: "div",
        title: "T",
      },
      {},
    );

    expect(unguarded(result.files[0]!.content)).toContain('.k="${"static"}"');
  });

  test("a map body without $props is unchanged", () => {
    const result = compileClient(
      {
        children: {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { tagName: "ls-row" },
        },
        state: { rows: { default: [{}] } },
        tagName: "div",
        title: "T",
      },
      {},
    );

    expect(result.files[0]!.content).toContain("html`<ls-row></ls-row>`");
  });
});

describe("compileClient — boolean attributes (spec.md §8.3)", () => {
  /** The prerendered markup for one element carrying `attributes`. */
  function markup(attributes: Record<string, JxAttributeValue>) {
    return compileClient(
      { children: [{ attributes, tagName: "details" }], state: { unused: 0 } },
      { title: "T" },
    ).html;
  }

  test("a presence attribute is bare when true and absent when false", () => {
    expect(markup({ open: true })).toContain("<details open>");
    const closed = markup({ open: false });
    expect(closed).toContain("<details>");
    expect(closed).not.toContain("open");
  });

  test('open: false emitted open="false" — an OPEN <details> the author had closed', () => {
    expect(markup({ open: false })).not.toContain('open="false"');
  });

  test("an enumerated attribute carries its value in its text, both ways", () => {
    expect(markup({ "aria-hidden": true })).toContain('aria-hidden="true"');
    expect(markup({ "aria-hidden": false })).toContain('aria-hidden="false"');
    expect(markup({ contenteditable: false })).toContain('contenteditable="false"');
  });

  test("a string is never reinterpreted, in either family", () => {
    expect(markup({ "aria-current": "false" })).toContain('aria-current="false"');
    expect(markup({ open: "yes" })).toContain('open="yes"');
  });

  test("popover stays in the presence family, so true means the auto default", () => {
    // Emitting `popover="true"` would be an INVALID value, whose default is `manual` — no light
    // Dismiss and no Escape. See the essay above `ENUMERATED_ATTRS` in the runtime.
    const out = markup({ popover: true });
    expect(out).toContain("popover>");
    expect(out).not.toContain('popover="true"');
  });

  test("the hydration script removes an attribute a binding flips false", () => {
    const { files } = compileClient(
      {
        children: [{ attributes: { open: "${state.isOpen}" }, tagName: "details" }],
        state: { isOpen: true },
      },
      { title: "T" },
    );
    const js = files[0]!.content;
    expect(js).toContain("function __jxAttrText(n, v)");
    expect(js).toContain("el.removeAttribute(parts[1])");
  });
});

describe("compileClient — boolean attributes inside a repeater template", () => {
  /**
   * The item template is a SECOND attribute emitter (`emitLitMapTemplate`), and it had the same
   * defect as the page-level one. A repeater is where a bound `open`/`checked`/`selected` is most
   * likely to appear, so this is not the marginal case it looks like.
   */
  test("presence and enumerated attributes are emitted by their own families", () => {
    const { files } = compileClient(
      {
        children: [
          {
            $prototype: "Array",
            items: { $ref: "#/state/rows" },
            map: {
              attributes: { "aria-expanded": false, open: true, title: "row" },
              tagName: "details",
            },
          },
        ],
        state: { rows: [1, 2] },
      },
      { title: "T" },
    );
    const js = files[0]!.content;
    expect(js).toContain('aria-expanded="false"');
    expect(js).toContain('title="row"');
    expect(js).not.toContain('open="true"');
  });

  test("a false presence attribute leaves nothing behind", () => {
    const { files } = compileClient(
      {
        children: [
          {
            $prototype: "Array",
            items: { $ref: "#/state/rows" },
            map: { attributes: { open: false }, tagName: "details" },
          },
        ],
        state: { rows: [1] },
      },
      { title: "T" },
    );
    expect(files[0]!.content).not.toContain("open");
  });
});

describe("compileClient — timing server entries", () => {
  const entry = (exportName: string, args?: Record<string, JsonValue>) => {
    const def: JsonObject = { $export: exportName, $src: "./api.server.js", timing: "server" };
    if (args) {
      def.arguments = args;
    }
    return def;
  };

  test("posts literal arguments once, outside any effect, and holds null until it answers", () => {
    const { files } = compileClient(
      {
        children: [{ tagName: "p", textContent: "${state.metrics?.n}" }],
        state: { metrics: entry("fetchMetrics", { filter: "active" }) },
        tagName: "div",
      },
      { title: "T" },
    );
    const js = files[0]!.content;
    expect(js).toContain('__jxServerCall("/_jx/server/fetchMetrics", { filter: "active" })');
    expect(js).toContain("metrics: null,");
    expect(js).toContain("state.metrics = d;");
    // No `$ref` argument, so nothing re-runs: the call is not inside an effect.
    const callAt = js.indexOf('__jxServerCall("/_jx/server/fetchMetrics"');
    expect(js.slice(js.lastIndexOf("\n// metrics", callAt), callAt)).not.toContain("effect(");
    // The definition object is never serialised into state.
    expect(js).not.toContain("api.server.js");
  });

  test("a $ref argument calls from an effect emitted after the computed block", () => {
    const { files } = compileClient(
      {
        children: [],
        state: {
          id: 3,
          label: "item ${state.id}",
          loadItem: entry("loadItem", { id: { $ref: "#/state/id" }, kind: "full" }),
        },
        tagName: "div",
      },
      { title: "T" },
    );
    const js = files[0]!.content;
    expect(js).toContain('__jxServerCall("/_jx/server/loadItem", { id: state.id, kind: "full" })');
    const computedAt = js.indexOf("state.label = computed(");
    const callAt = js.indexOf("let _jxSeq = 0;");
    expect(computedAt).toBeGreaterThan(-1);
    expect(callAt).toBeGreaterThan(computedAt);
    // Only the latest call may write: a superseded answer is dropped by its sequence number.
    expect(js).toContain("const _seq = ++_jxSeq;");
    expect(js).toContain("if (_seq === _jxSeq) state.loadItem = d;");
    expect(js).toContain('if (_seq === _jxSeq) console.error("Jx server function loadItem:", e);');
  });

  test("a server Request calls its state key's route, and ships none of its definition", () => {
    const { files } = compileClient(
      {
        children: [{ tagName: "p", textContent: "${state.quote}" }],
        state: {
          quote: {
            $prototype: "Request",
            arguments: { zip: { $ref: "#/state/zip" } },
            headers: { Authorization: "Bearer ${env.QUOTE_KEY}" },
            timing: "server",
            url: "https://api.example.com/quote?zip=${args.zip}",
          },
          zip: "17601",
        },
        tagName: "div",
      },
      { title: "T" },
    );
    const js = files[0]!.content;
    expect(js).toContain('__jxServerCall("/_jx/server/quote", { zip: state.zip })');
    expect(js).toContain("quote: null,");
    expect(js).toContain('console.error("Jx server request quote:", e)');
    // Neither the upstream, its headers nor the variable's name reaches the page.
    expect(js).not.toContain("api.example.com");
    expect(js).not.toContain("QUOTE_KEY");
  });

  test("serverBaseUrl prefixes the route", () => {
    const { files } = compileClient(
      { children: [], state: { stats: entry("siteStats") }, tagName: "div" },
      { serverBaseUrl: "/m/site/_jx/server", title: "T" },
    );
    expect(files[0]!.content).toContain('__jxServerCall("/m/site/_jx/server/siteStats", {})');
  });

  test("a $map ref in arguments fails naming the entry", () => {
    const doc = {
      children: [],
      state: { row: entry("loadRow", { id: { $ref: "$map/item/id" } }) },
      tagName: "div",
    };
    expect(() => compileClient(doc, { title: "T" })).toThrow(/"row".*"id".*\$map\/item\/id/s);
  });

  test("event, $args and $reduce refs fail the same way", () => {
    for (const ref of ["event#/target/value", "$args/n", "$reduce/acc"]) {
      const doc = {
        children: [],
        state: { row: entry("loadRow", { v: { $ref: ref } }) },
        tagName: "div",
      };
      expect(() => compileClient(doc, { title: "T" })).toThrow(ref);
    }
  });

  test("a non-identifier argument key is quoted", () => {
    const { files } = compileClient(
      {
        children: [],
        state: { q: entry("search", { "page-size": 10 }) },
        tagName: "div",
      },
      { title: "T" },
    );
    expect(files[0]!.content).toContain('{ "page-size": 10 }');
  });

  test("window#/ and document#/ arguments read the global, and parent#/ reads state", () => {
    const { files } = compileClient(
      {
        children: [],
        state: {
          theme: "dark",
          q: entry("search", {
            lang: { $ref: "document#/documentElement/lang" },
            theme: { $ref: "parent#/theme" },
            width: { $ref: "window#/innerWidth" },
          }),
        },
        tagName: "div",
      },
      { title: "T" },
    );
    const js = files[0]!.content;
    expect(js).toContain("lang: document.documentElement?.lang");
    expect(js).toContain("theme: state.theme");
    expect(js).toContain("width: window.innerWidth");
  });

  test("the helper is emitted once for two entries, and not at all without one", () => {
    const two = compileClient(
      {
        children: [],
        state: { a: entry("fnA"), b: entry("fnB") },
        tagName: "div",
      },
      { title: "T" },
    ).files[0]!.content;
    expect(two.match(/async function __jxServerCall\(/g)).toHaveLength(1);
    expect(two.match(/__jxServerCall\("/g)).toHaveLength(2);

    const none = compileClient({ children: [], state: { n: 1 }, tagName: "div" }, { title: "T" })
      .files[0]!.content;
    expect(none).not.toContain("__jxServerCall");
  });

  test("the helper answers null for an empty body and rejects with the error a failure carries", async () => {
    const { files } = compileClient(
      { children: [], state: { a: entry("fnA") }, tagName: "div" },
      { title: "T" },
    );
    const source = files[0]!.content;
    const start = source.indexOf("async function __jxServerCall");
    const end = source.indexOf("\n}\n", start) + 3;
    /* The helper is a self-contained declaration; evaluate it against a stubbed `fetch`.
       SAFETY: the source is the helper's one declaration followed by `return __jxServerCall`, so the
       function built takes a `fetch` and returns the helper, which posts and answers parsed JSON. */
    const call = new Function("fetch", `${source.slice(start, end)}\nreturn __jxServerCall;`) as (
      fetch: StubFetch,
    ) => (url: string, args: JsonObject) => Promise<JsonValue>;
    const answer =
      (body: string, status = 200) =>
      async () =>
        new Response(body, { status });

    expect(await call(answer(""))("/x", {})).toBeNull();
    expect(await call(answer('{"n":1}'))("/x", {})).toEqual({ n: 1 });
    // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
    await expect(call(answer('{"ok":false,"error":"boom"}', 500))("/x", {})).rejects.toThrow(
      "boom",
    );
    // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
    await expect(call(answer("plain text", 500))("/x", {})).rejects.toThrow("plain text");
    // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
    await expect(call(answer("", 404))("/x", {})).rejects.toThrow();
  });
});

describe("compileClient — nested state refs in $switch and repeaters", () => {
  test("a $switch over a nested ref reads the path, not a flattened key", () => {
    const { files } = compileClient(
      {
        children: [
          {
            $switch: { $ref: "#/state/contact/status" },
            cases: { sent: { tagName: "p", textContent: "Thanks" } },
            tagName: "div",
          },
        ],
        state: { contact: null },
        tagName: "div",
      },
      { title: "T" },
    );
    const js = files[0]!.content;
    /* `contact` is null until a server call or a fetch answers, so the read must not throw: an
       exception on the first run would end the hydration loop before later handlers attach. */
    expect(js).toContain("[String(state.contact?.status)]");
    expect(js).not.toContain("contact_status");
  });

  test("a $switch over a top-level ref reads it as before", () => {
    const { files } = compileClient(
      {
        children: [
          {
            $switch: { $ref: "#/state/mode" },
            cases: { a: { tagName: "p", textContent: "A" } },
            tagName: "div",
          },
        ],
        state: { mode: "a" },
        tagName: "div",
      },
      { title: "T" },
    );
    expect(files[0]!.content).toContain("[String(state.mode)]");
  });

  test("a repeater over a nested ref reads the path, in the bound list and the inline hole", () => {
    const { files } = compileClient(
      {
        children: [
          {
            children: {
              $prototype: "Array",
              items: { $ref: "#/state/page/rows" },
              map: { tagName: "li", textContent: "${$map.item.name}" },
            },
            tagName: "ul",
          },
        ],
        state: { page: null },
        tagName: "div",
      },
      { title: "T" },
    );
    const js = files[0]!.content;
    expect(js).toContain("(state.page?.rows ?? []).map(");
    expect(js).not.toContain("page_rows");
  });
});

describe("compileClient: body and $src are mutually exclusive (spec.md §5.3 4d)", () => {
  const both = { $prototype: "Function", $src: "./a.js", body: "state.n++" };

  test("a state entry declaring both is a build error", () => {
    const doc: JxDocument = { children: [], state: { go: both }, tagName: "div" };
    expect(() => compileClient(doc, { title: "T" })).toThrow(
      'state entry "go" declares both "body" and "$src"',
    );
  });

  test("an inline on* Function declaring both is a build error", () => {
    const doc: JxDocument = { children: [{ onclick: both, tagName: "button" }], tagName: "div" };
    expect(() => compileClient(doc, { title: "T" })).toThrow(
      'inline "onclick" handler declares both',
    );
  });

  test("so is one on a list item", () => {
    const doc: JxDocument = {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/rows" },
            map: { onclick: both, tagName: "li" },
          },
          tagName: "ul",
        },
      ],
      state: { rows: [1] },
      tagName: "div",
    };
    expect(() => compileClient(doc, { title: "T" })).toThrow(
      'inline "onclick" handler declares both',
    );
  });
});

describe("compileClient: an inline handler on a list item", () => {
  const doc = (parameters?: string[]): JxDocument => {
    const handler: JxFunctionDef = {
      $prototype: "Function",
      body: "state.picked = state.$map.index",
    };
    if (parameters) {
      handler.parameters = parameters;
    }
    return {
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/rows" },
            map: { onclick: handler, tagName: "li" },
          },
          tagName: "ul",
        },
      ],
      state: { picked: -1, rows: [1, 2] },
      tagName: "div",
    };
  };

  test("binds its declared names and publishes $map", () => {
    const js = compileClient(doc(["event"]), { title: "T" }).files[0]!.content;
    expect(js).toContain("state.$map = { item, index };");
    expect(js).toContain("((state, event) => { state.picked = state.$map.index\n})(state, e);");
  });

  test("a bare $map read in the body still becomes the callback's own", () => {
    const bare = doc(["event"]);
    const js = compileClient(
      JSON.parse(JSON.stringify(bare).replace("state.$map.index", "$map.index")),
      { title: "T" },
    ).files[0]!.content;
    expect(js).toContain("state.picked = index");
  });

  test("publishes $map and keeps an undeclared body as written", () => {
    const js = compileClient(doc(), { title: "T" }).files[0]!.content;
    expect(js).toContain(
      "(e) => { state.$map = { item, index }; state.picked = state.$map.index\n}",
    );
  });
});

describe("compileClient: $lazy $src (spec.md §5.3 4d)", () => {
  // SAFETY: a document literal whose state entries are Function declarations.
  const page = (state: Record<string, JsonObject>) =>
    ({
      children: [{ onclick: { $ref: "#/state/search" }, tagName: "button" }],
      state,
      tagName: "div",
    }) as JxDocument;
  const lazy = (extra: JsonObject = {}): JsonObject => ({
    $lazy: true,
    $prototype: "Function",
    $src: "./search.js",
    ...extra,
  });
  const js = (state: Record<string, JsonObject>, rewriteSrc?: (s: string) => string) => {
    const options: Parameters<typeof compileClient>[1] = { title: "T" };
    if (rewriteSrc) {
      options.rewriteSrc = rewriteSrc;
    }
    return compileClient(page(state), options).files[0]!.content;
  };

  test("emits a memoized dynamic import instead of a static one", () => {
    const out = js({ search: lazy() });
    expect(out).not.toContain("import { search }");
    expect(out).toMatch(/\?\?=\s*import\('\.\/search\.js'\)/);
  });

  test("the binding keeps its name, so state and the on adapter are unchanged", () => {
    const out = js({ search: lazy() });
    expect(out).toContain("const search = (...args) =>");
    expect(out).toContain('state["search"] = search;');
    expect(out).toContain("return search(state, event);");
  });

  test("$export selects the export off the namespace", () => {
    expect(js({ search: lazy({ $export: "boot" }) })).toContain("m.boot(...args)");
  });

  test("two entries from one module share one import", () => {
    const out = js({ other: lazy({ parameters: ["x"] }), search: lazy() });
    expect(out.match(/import\('\.\/search\.js'\)/g)).toHaveLength(1);
  });

  test("rewriteSrc applies to the dynamic import", () => {
    const out = js({ search: lazy() }, (spec) => `/assets/${spec.slice(2)}`);
    expect(out).toContain("import('/assets/search.js')");
  });

  test("a static $src is still a static import", () => {
    expect(js({ search: { $prototype: "Function", $src: "./search.js" } })).toContain(
      "import { search } from './search.js';",
    );
  });

  test("a lazy entry the page reads as a value is a build error", () => {
    const doc: JxDocument = {
      ...page({ total: lazy() }),
      children: [{ tagName: "p", textContent: "${state.total}" }],
    };
    expect(() => compileClient(doc, { title: "T" })).toThrow('"total" declares "$lazy": true');
  });
});

describe("compileClient — template text children (compiler.md §2.2)", () => {
  const rename: JxFunctionDef = { $prototype: "Function", body: "state.name = 'Ada'" };
  const button = { onclick: { $ref: "#/state/rename" }, tagName: "button", textContent: "Go" };

  test("binds a text child over handler-written state between markers, holding its initial value", () => {
    const { html, files } = compileClient(
      {
        children: ["Hello ${state.name}", button],
        state: { name: "World", rename },
        tagName: "div",
      },
      {},
    );
    // The module binds what it prerenders, so the initial value is the first paint (§9.1).
    expect(html).toContain("<!--jx-text:_t0-->Hello World<!--/jx-text-->");
    expect(html).toContain('<button data-bind @click="rename">Go</button>');
    expect(files[0]!.content).toContain("_t0: () => `Hello ${state.name}`");
    expect(files[0]!.content).toContain("createTreeWalker");
  });

  test("leaves a text child with no build-time value empty between its markers", () => {
    const { html } = compileClient(
      {
        children: ["Feed ${state.feed}"],
        state: { feed: { $prototype: "Request", url: "/api/feed" } },
        tagName: "div",
      },
      {},
    );
    expect(html).toContain("<!--jx-text:_t0--><!--/jx-text-->");
  });

  test("prerenders the initial value of a bound textContent a handler writes", () => {
    const { html } = compileClient(
      {
        children: [{ tagName: "p", textContent: "num: ${state.n}" }, button],
        state: { n: 5, rename: { $prototype: "Function", body: "state.n++" } },
        tagName: "div",
      },
      {},
    );
    expect(html).toMatch(/<p data-bind :text-content="_t\d+">num: 5<\/p>/);
  });

  test("prerenders a bakeable text child, escaped", () => {
    const { html } = compileClient(
      { children: ["Hello ${state.name}"], state: { name: "<World>" }, tagName: "div" },
      {},
    );
    expect(html).toContain("<!--jx-text:_t0-->Hello &lt;World&gt;<!--/jx-text-->");
  });

  test("shares the _t counter with textContent bindings", () => {
    const { html, files } = compileClient(
      {
        children: [{ tagName: "h1", textContent: "${state.name}" }, "Hi ${state.name}"],
        state: { name: "World" },
        tagName: "div",
      },
      {},
    );
    expect(html).toContain(':text-content="_t0"');
    expect(html).toContain("<!--jx-text:_t1-->");
    expect(files[0]!.content).toContain("_t1: () => `Hi ${state.name}`");
  });

  test("refuses a runtime-only text child of a raw-text element", () => {
    const state = {
      draft: "x",
      edit: { $prototype: "Function", body: "state.draft = 'y'" } satisfies JxFunctionDef,
    };
    const page = (textarea: JsonObject): JxDocument => ({
      children: [textarea, { onclick: { $ref: "#/state/edit" }, tagName: "button" }],
      state,
      tagName: "div",
    });
    expect(() =>
      compileClient(page({ children: ["${state.draft}"], tagName: "textarea" }), {}),
    ).toThrow(/<textarea> cannot be bound.*textContent/su);
    expect(
      compileClient(page({ tagName: "textarea", textContent: "${state.draft}" }), {}).html,
    ).toContain(':text-content="_t0"');
  });

  test("a plain text child emits no marker and no walker", () => {
    const { html, files } = compileClient(
      { children: ["plain"], state: { name: "World" }, tagName: "div" },
      {},
    );
    expect(html).not.toContain("jx-text");
    expect(files[0]!.content).not.toContain("createTreeWalker");
  });
});

describe("compileClient — style handles (spec.md §9.2)", () => {
  const list = (map: JsonObject): JxDocument => ({
    children: [
      {
        children: { $prototype: "Array", items: { $ref: "#/state/items" }, map },
        tagName: "ul",
      },
    ],
    state: { cls: "hot", items: [] },
    tagName: "div",
  });

  test("a row's literal declarations are rules, not inline", () => {
    const { html, files } = compileClient(
      list({
        style: { ":hover": { color: "blue" }, color: "red", width: "${$map.item.w}" },
        tagName: "li",
      }),
      {},
    );
    const name = styleVariable("jx-0", "${$map.item.w}");
    expect(html).toContain(`.jx-0 { color: red; width: var(${name}) }`);
    expect(html).toContain(".jx-0:hover { color: blue }");
    const js = files[0]!.content;
    expect(unguarded(js)).toContain(`<li class="jx-0" style="${name}: \${item.w}">`);
    expect(js).not.toContain("color: red");
  });

  test("a $ref className in a row template binds", () => {
    const { files } = compileClient(
      list({ className: { $ref: "$map/item/cls" }, style: { color: "red" }, tagName: "li" }),
      {},
    );
    expect(unguarded(files[0]!.content)).toContain('class="${item?.cls ?? ""} jx-0"');
  });

  test("a row writes one class attribute: attributes.class, then the handle", () => {
    const { files } = compileClient(
      list({
        attributes: { class: "b", title: "t" },
        className: "a",
        style: { color: "red" },
        tagName: "li",
      }),
      {},
    );
    const js = files[0]!.content;
    expect(js).toContain('<li class="b jx-0" title="t">');
    expect(js.match(/class="/gu)).toHaveLength(1);
  });

  test("a numeric class and an unstyled row keep their own class", () => {
    const numbered = compileClient(
      list({ attributes: { class: 7 }, className: "a", tagName: "li" }),
      {},
    );
    expect(numbered.files[0]!.content).toContain('<li class="7">');
    const plain = compileClient(list({ attributes: { class: "b" }, tagName: "li" }), {});
    expect(plain.files[0]!.content).toContain('<li class="b">');
  });

  test("a bound attributes.class keeps the handle", () => {
    const { html, files } = compileClient(
      {
        children: [
          { attributes: { class: { $ref: "#/state/cls" } }, style: { color: "red" }, tagName: "p" },
          { attributes: { class: "is-${state.cls}" }, style: { color: "blue" }, tagName: "p" },
          // No handle: the binding is the shared ref binding, as it always was.
          { attributes: { class: { $ref: "#/state/cls" } }, tagName: "p" },
        ],
        state: { cls: "hot" },
        tagName: "div",
      },
      {},
    );
    const js = files[0]!.content;
    expect(html).toContain('<p class="hot jx-0" data-bind :attr.class="_t0">');
    expect(js).toContain('_t0: () => [state.cls, "jx-0"].filter(');
    expect(js).toContain('_t1: () => [`is-${state.cls}`, "jx-1"].filter(');
    expect(html).toContain(':attr.class="cls"');
  });
});

// ─── `timing: "client"` external classes (compiler.md §3) ────────────────────

describe("compileClient — client-timed external classes", () => {
  const doc: JxDocument = {
    children: [{ tagName: "p", textContent: "${state.forecast.days}" }],
    state: {
      again: { $prototype: "Weather", timing: "client" },
      forecast: {
        $export: "Weather",
        $prototype: "Weather",
        $src: "./Weather.class.json",
        city: "Lancaster",
        default: 1,
        description: "The forecast",
        timing: "client",
        units: { temp: "F" },
      },
      "user.session": { $prototype: "Session", timing: "client" },
    },
    tagName: "main",
  };
  const resolveClass = (def: { $prototype: string }) => `/assets/class-${def.$prototype}.js`;

  test("a client-timed external class imports its module and starts null", () => {
    const { html, files } = compileClient(doc, { resolveClass });
    const js = files[0]!.content;
    // One default import per distinct module, however many entries name the class.
    expect(js).toContain("import _JxClass0 from '/assets/class-Weather.js';");
    expect(js).toContain("import _JxClass1 from '/assets/class-Session.js';");
    expect(js.split("import _JxClass").length).toBe(3);
    expect(js).toContain('  again: null,\n  forecast: null,\n  "user.session": null,');
    expect(js).toContain("async function __jxInstantiate(C, name, config) {");
    expect(js).toContain("const _jxInstances = new Map();");
    // The classes resolve before the page hydrates, and a failure is logged per entry.
    const wait = js.indexOf("await Promise.all([");
    expect(wait).toBeGreaterThan(-1);
    expect(js.indexOf("hydrate(document);")).toBeGreaterThan(wait);
    expect(js).toContain('__jxInstantiate(_JxClass0, "Weather", {}).then(([v, i]) => {');
    expect(js).toContain("    state.again = v;");
    expect(js).toContain('    _jxInstances.set("forecast", i);');
    expect(js).toContain(
      "    if (typeof i.subscribe === 'function') i.subscribe((n) => { state.forecast = n; });",
    );
    // A key that is not an identifier is written as a member access, not pasted.
    expect(js).toContain('    state["user.session"] = v;');
    expect(js).toContain(
      String.raw`}).catch((e) => { console.error("Jx: external class \"again\" failed", e); }),`,
    );
    // Prerender leaves the binding for hydration instead of baking the definition object.
    expect(html).not.toContain("[object Object]");
    expect(html).toContain('data-bind :text-content="_t0"');
  });

  test("the config literal omits the reserved keys", () => {
    const js = compileClient(doc, { resolveClass }).files[0]!.content;
    expect(js).toContain(
      '__jxInstantiate(_JxClass0, "Weather", {"city":"Lancaster","units":{"temp":"F"}})',
    );
  });

  test("without a resolver a client-timed class is a compile error", () => {
    expect(() => compileClient(doc, {})).toThrow(
      '"again": external class "Weather" with timing "client" compiles only in a site build',
    );
  });

  test("a document with no external class emits no instantiate helper", () => {
    const plain: JxDocument = {
      children: [{ tagName: "p", textContent: "${state.n}" }],
      state: { feed: { $prototype: "Request", url: "/api" }, n: 1 },
      tagName: "main",
    };
    const js = compileClient(plain, { resolveClass }).files[0]!.content;
    expect(js).not.toContain("__jxInstantiate");
    expect(js).not.toContain("_jxInstances");
    expect(js).not.toContain("await ");
    expect(js).toBe(compileClient(plain, {}).files[0]!.content);
  });

  test("server-timed and unset-timing unmapped classes keep their current output", () => {
    const other: JxDocument = {
      children: [{ tagName: "p", textContent: "${state.n}" }],
      state: {
        n: 1,
        onServer: { $prototype: "Ledger", timing: "server" },
        unset: { $prototype: "Ledger", limit: 2 },
      },
      tagName: "main",
    };
    const js = compileClient(other, {}).files[0]!.content;
    expect(js).toContain('  onServer: {"$prototype":"Ledger","timing":"server"},');
    expect(js).toContain('  unset: {"$prototype":"Ledger","limit":2},');
    expect(js).not.toContain("__jxInstantiate");
  });
});

describe("compileClient — a page-level instance's $props (spec.md §13.3)", () => {
  /** The module and the markup of a page holding `children`, over `state`. */
  const page = (children: NonNullable<JxDocument["children"]>, state?: JxDocument["state"]) => {
    const result = compileClient(
      { children, state: state ?? { n: 1 }, tagName: "div", title: "T" },
      {},
    );
    return { html: result.html, module: result.files[0]!.content };
  };

  test("a $ref prop becomes a property directive", () => {
    const { html, module } = page([
      { $props: { count: { $ref: "#/state/n" } }, tagName: "my-card" },
    ]);
    expect(html).toContain("data-bind");
    expect(html).toContain(':prop._p0="count"');
    expect(module).toContain("_p0: () => state.n");
  });

  test("a template prop binds its string, a literal a constant", () => {
    const { html, module } = page([
      { $props: { label: "${state.n} items", size: 3 }, tagName: "my-card" },
    ]);
    expect(html).toContain(':prop._p0="label"');
    expect(html).toContain(':prop._p1="size"');
    expect(module).toContain("_p0: () => `${state.n} items`");
    expect(module).toContain("_p1: () => (3)");
  });

  test("the prop name keeps its case and its punctuation", () => {
    const { html } = page([
      { $props: { "data-x": 1, ariaNote: { $ref: "#/state/n" } }, tagName: "my-card" },
    ]);
    expect(html).toContain('="ariaNote"');
    expect(html).toContain('="data-x"');
  });

  test("a private prop is not bound", () => {
    const { html } = page([{ $props: { "#cache": { $ref: "#/state/n" } }, tagName: "my-card" }]);
    expect(html).not.toContain(":prop.");
  });

  test("a non-hyphenated tag's $props emits no directive", () => {
    const { html } = page([{ $props: { a: { $ref: "#/state/n" } }, tagName: "section" }]);
    expect(html).not.toContain(":prop.");
  });

  test("hydrate writes a prop directive as a property", () => {
    const { module } = page([{ $props: { a: { $ref: "#/state/n" } }, tagName: "my-card" }]);
    expect(module).toContain("parts[0] === 'prop'");
    expect(module).toContain("el[name] = v");
  });

  test("every ref scheme lowers in a prop", () => {
    const { module } = page([
      {
        $props: {
          a: { $ref: "parent#/a" },
          t: { $ref: "document#/title" },
          x: { $ref: "window#/x/y" },
        },
        tagName: "my-card",
      },
    ]);
    expect(module).toContain("() => state.a");
    expect(module).toContain("() => window.x?.y");
    expect(module).toContain("() => document.title");
  });

  test("a handler named by a prop is on state as a (state, event) function", () => {
    const children: NonNullable<JxDocument["children"]> = [
      { $props: { onPick: { $ref: "#/state/pick" } }, tagName: "my-card" },
    ];
    const state: JxDocument["state"] = {
      n: 1,
      pick: {
        $prototype: "Function",
        body: [{ operator: "+=", target: { $ref: "#/state/n" }, value: 1 }],
      },
    };
    expect(page(children, state).module).toContain('state["pick"] = (state, e) =>');
    expect(page([{ tagName: "my-card" }], state).module).not.toContain('state["pick"] =');
  });

  test("each handler a prop names is assigned once, and a pointer naming no state entry is skipped", () => {
    const fn: JxFunctionDef = {
      $prototype: "Function",
      body: [{ operator: "+=", target: { $ref: "#/state/n" }, value: 1 }],
    };
    const { module } = page(
      [
        {
          $props: {
            a: { $ref: "#/state/first" },
            b: { $ref: "parent#/second" },
            c: { $ref: "window#/third" },
            d: "plain",
          },
          tagName: "my-card",
        },
      ],
      { first: fn, n: 1, second: fn, third: fn },
    );
    expect(module.split('state["first"] =').length).toBe(2);
    expect(module.split('state["second"] =').length).toBe(2);
    expect(module).not.toContain('state["third"] =');
  });

  test("a prop named handler is not assigned twice, and a $map row reaches it", () => {
    const { module } = page(
      [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/rows" },
            map: { $props: { onAct: { $ref: "#/state/act" } }, tagName: "my-card" },
          },
          tagName: "div",
        },
      ],
      {
        act: {
          $prototype: "Function",
          body: [{ operator: "+=", target: { $ref: "#/state/n" }, value: 1 }],
        },
        n: 1,
        rows: { default: [{}] },
      },
    );
    expect(module.split('state["act"] =').length).toBe(2);
  });

  test("a compiler-timed Request outside a site build is a compile error", () => {
    const doc = {
      children: [],
      state: { data: { $prototype: "Request", timing: "compiler", url: "https://x.test/d" } },
      tagName: "div",
    };
    expect(() => compileClient(doc, { title: "Test" })).toThrow(
      'state entry "data": a timing "compiler" Request resolves only in a site build',
    );
  });

  test("a compiler-timed LocalStorage is a compile error", () => {
    const doc = {
      children: [],
      state: { store: { $prototype: "LocalStorage", key: "k", timing: "compiler" } },
      tagName: "div",
    };
    expect(() => compileClient(doc, { title: "Test" })).toThrow(
      'state entry "store" ($prototype "LocalStorage"): has no build-time value; ' +
        'remove "timing" or use "client"',
    );
  });

  test("a client-timed Request compiles as before", () => {
    const doc = {
      children: [],
      state: { data: { $prototype: "Request", timing: "client", url: "/api/d" } },
      tagName: "div",
    };
    const { files } = compileClient(doc, { title: "Test" });
    expect(files[0]!.content).toContain("fetch(");
  });
});

describe("compileClient: a lit template writes one style attribute", () => {
  test("a row and an element under it keep the author's style beside their variables", () => {
    const { files } = compileClient(
      {
        children: {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: {
            attributes: { style: "margin-top: 2px" },
            children: [
              {
                attributes: { style: "margin-left: ${$map.item}" },
                style: { color: "${$map.item}" },
                tagName: "b",
              },
            ],
            style: { color: "${$map.item}" },
            tagName: "li",
          },
        },
        state: { rows: ["red"] },
        tagName: "ul",
      },
      { title: "T" },
    );
    const { content } = files[0]!;
    expect(content.match(/ style="/g)).toHaveLength(2);
    expect(content.match(/ style="--jx-s[^"]*; margin-(top|left): /g)).toHaveLength(2);
  });

  test("a bound author style shares the attribute with the variables", () => {
    const row = (style: string | { $ref: string }) => ({
      attributes: { style },
      style: { color: "${$map.item}" },
      tagName: "li",
    });
    for (const bound of [{ $ref: "$map/item" }, "${$map.item}"]) {
      const { files } = compileClient(
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/rows" },
            map: row(bound),
          },
          state: { rows: ["red"] },
          tagName: "ul",
        },
        { title: "T" },
      );
      // One attribute, and the author's part is not routed through the helper that can remove it.
      const { content } = files[0]!;
      expect(content.match(/ style="/g)).toHaveLength(1);
      expect(content).toMatch(/ style="--jx-s[^\n]*\}; \$\{__jxRow\(/);
      expect(content).not.toContain("__jxAttrText('style'");
    }
  });
});

describe("a finished instance drawn into a lit region (compiler.md §4.4)", () => {
  test("keeps its static stamp, except a shadow one, whose module has to draw it", () => {
    const { files } = compileClient({
      children: [
        { $static: true, innerHTML: "<b>Apple</b>", tagName: "x-card" },
        {
          $static: true,
          innerHTML: '<template shadowrootmode="open"><b>Pear</b></template>',
          tagName: "x-shade",
        },
        {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { tagName: "p", textContent: "row" },
        },
      ],
      state: { rows: [1] },
      tagName: "div",
    });
    const code = files.map((file) => file.content).join("\n");

    expect(code).toContain("<x-card data-jx-static>");
    expect(code).not.toContain("<x-shade data-jx-static>");
  });
});

describe("a date made from a field that is not there", () => {
  test("is not prerendered as the words Invalid Date", () => {
    const { html } = compileClient(
      {
        children: [{ tagName: "time", textContent: "${new Date(state.entry.date)}" }],
        state: { entry: { default: {} } },
        tagName: "div",
      },
      { title: "T" },
    );
    expect(html).toContain("<time");
    expect(html).not.toContain("Invalid Date<");
  });
});
