/**
 * Compile-element-render.test.ts — executes a compiled element module in a DOM.
 *
 * Every other element test asserts on emitted source text. This one loads the module for real and
 * drives it, because the four defects it covers were all of the kind that string assertions can
 * miss: an import that fails to link, a computed emitted as a raw function, a dead `$map`
 * reference, and a handler argument bound to the wrong value. Each one throws (or silently renders
 * nothing) at runtime while the emitted text still looks plausible.
 *
 * Happy-dom globals are installed before the module is imported — lit-html captures `document` at
 * import time.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isBoolean, isFunction, isNonNullObject } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue, JxDocument } from "@jxsuite/schema/types";
import { Window } from "happy-dom";
import type { Element, HTMLElement } from "happy-dom";
import { compileElement, compileElementPage } from "../src/targets/compile-element";
import { buildSite } from "../src/site/site-build";
import { styleVariable } from "../src/shared";

const TMP = resolve(import.meta.dir, "__test-element-render__");

/** The default export of a bundled site worker: a Hono app, so `fetch` takes a request and env. */
interface PortableWorkerModule {
  default: { fetch: (req: Request, env: Record<string, string>) => Promise<Response> };
}

/** The element under test exercises issues #106, #107, #108 and #113 at once. */
const DOC: JxDocument = {
  children: [
    { oninput: { $ref: "#/state/onSearch" }, tagName: "input" },
    { id: "term", tagName: "p", textContent: "q=${state.term}" },
    {
      $prototype: "Array",
      items: { $ref: "#/state/rows" },
      map: {
        children: [
          { tagName: "span", textContent: '${$map?.item?.name}#${$map["index"]}' },
          { onclick: { $ref: "#/state/pick" }, tagName: "button", textContent: "pick" },
        ],
        className: "row ${$map.item.kind}",
        tagName: "li",
      },
    },
    { id: "picked", tagName: "p", textContent: "picked=${state.picked}" },
    // A positional helper a template calls, and a handler that takes (state, event) undeclared.
    { id: "pair", tagName: "p", textContent: "${state.pair(state.x, state.y)}" },
    { id: "ping", onclick: { $ref: "#/state/onPing" }, tagName: "button" },
    { id: "pinged", tagName: "p", textContent: "pinged=${state.pinged}" },
  ],
  state: {
    // #106: $export differs from the key. #107: read in `items`, so it must be a computed.
    onSearch: {
      $prototype: "Function",
      body: "state.term = event.target.value;",
      parameters: ["event"],
    },
    raw: [
      { kind: "x", name: "A", on: true },
      { kind: "y", name: "B", on: false },
    ],
    // Reads the iteration context the way examples/components/todo-app.json does.
    pick: {
      $prototype: "Function",
      body: "state.picked = state.$map.item.name + ':' + state.$map.index",
    },
    onPing: { $prototype: "Function", $src: "./lib.js" },
    pair: { $prototype: "Function", $src: "./lib.js", parameters: ["a", "b"] },
    picked: "",
    pinged: "",
    rows: { $export: "getRows", $prototype: "Function", $src: "./lib.js" },
    term: "",
    x: 1,
    y: 2,
  },
  tagName: "ls-board",
};

let host: Element;
let win: Window;

/** The element a query found, failing the suite when the compiled module rendered none. */
function rendered<E extends Element>(element: E | null, selector: string): E {
  if (!element) {
    throw new Error(`Expected the compiled element to render ${selector}`);
  }
  return element;
}

/** The compiled todo-app's reactive state, as its `state` property exposes it. */
interface TodoAppElement extends Element {
  state: { items: { done: boolean }[] };
}

function isTodoApp(element: Element): element is TodoAppElement {
  if (!("state" in element) || !isNonNullObject(element.state) || !("items" in element.state)) {
    return false;
  }
  const { items } = element.state;
  return (
    Array.isArray(items) &&
    items.every((item) => isNonNullObject(item) && "done" in item && isBoolean(item.done))
  );
}

beforeAll(async () => {
  rmSync(TMP, { force: true, recursive: true });
  mkdirSync(TMP, { recursive: true });

  writeFileSync(
    resolve(TMP, "lib.js"),
    "export function getRows(state) { return (state.raw || []).filter((r) => r.on); }\n" +
      "export function pair(a, b) { return a + ':' + b; }\n" +
      "export function onPing(state, event) { state.pinged = event.type; }\n",
    "utf8",
  );

  const { files } = await compileElement(DOC);
  writeFileSync(resolve(TMP, "el.js"), files[0]!.content, "utf8");

  win = new Window({ url: "https://example.test" });
  Object.assign(globalThis, {
    CustomEvent: win.CustomEvent,
    Element: win.Element,
    Event: win.Event,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    customElements: win.customElements,
    document: win.document,
    window: win.window,
  });

  // Links the aliased import and registers the element — this is where #106 used to die with
  // `SyntaxError: Export named 'rows' not found`, taking the whole page down with it.
  await import(resolve(TMP, "el.js"));

  win.document.body.innerHTML = "<ls-board></ls-board>";
  host = rendered(win.document.querySelector("ls-board"), "ls-board");
  await new Promise((r) => {
    setTimeout(r, 20);
  });
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("compiled element — runtime behaviour", () => {
  test("the module links its aliased $src import and defines the element", () => {
    expect(host).toBeTruthy();
    expect(host.innerHTML).not.toBe("");
  });

  test("a $src entry read as a value renders its returned array", () => {
    // A raw function here would throw `s.rows.map is not a function` and render nothing.
    const rows = [...host.querySelectorAll("li")];
    expect(rows).toHaveLength(1);
  });

  test("$map reads resolve in class and in a nested child", () => {
    const row = host.querySelector("li");
    expect(row?.getAttribute("class")).toBe("row x");
    expect(row?.querySelector("span")?.textContent).toBe("A#0");
  });

  test("a handler inside a map can read its iteration from state", () => {
    const button = rendered(host.querySelector("li button"), "li button");
    button.dispatchEvent(new win.Event("click", { bubbles: true }));

    // `state.$map` was never published by the element target, so this read was undefined and
    // Handlers like todo-app's `toggleItem` silently did nothing.
    expect(host.querySelector("#picked")?.textContent).toBe("picked=A:0");
  });

  test('a handler declaring only ["event"] receives the event and can reach state', () => {
    const input = rendered(host.querySelector("input"), "input");
    input.value = "hello";
    input.dispatchEvent(new win.Event("input", { bubbles: true }));

    // Proves both halves of #113: `event` was the event (not the state object), and the body's bare
    // `state` resolved instead of throwing ReferenceError.
    expect(host.querySelector("#term")?.textContent).toBe("q=hello");
  });
});

describe("compiled element — one calling convention (spec.md §5.3 4d)", () => {
  test("a $src helper declaring parameters gets the template's arguments", () => {
    // The element target used to rewrite a declared helper to `pair(e, e)`, so this read 2:2.
    expect(host.querySelector("#pair")?.textContent).toBe("1:2");
  });

  test("an undeclared $src handler receives the event as its second argument", () => {
    rendered(host.querySelector("#ping"), "#ping").dispatchEvent(
      new win.Event("click", { bubbles: true }),
    );

    expect(host.querySelector("#pinged")?.textContent).toBe("pinged=click");
  });
});

describe("compiled element — a value-returning handler", () => {
  test("a bound body that returns a value handles its event", async () => {
    const { files } = await compileElement({
      children: [
        { onclick: { $ref: "#/state/toggle" }, tagName: "button" },
        { id: "open", tagName: "p", textContent: "${state.open}" },
      ],
      state: {
        open: false,
        toggle: { $prototype: "Function", body: "state.open = !state.open; return state.open" },
      },
      tagName: "ls-toggler",
    });
    writeFileSync(resolve(TMP, "toggler.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "toggler.js"));
    win.document.body.innerHTML = "<ls-toggler></ls-toggler>";
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    const el = rendered(win.document.querySelector("ls-toggler"), "ls-toggler");
    expect(el.querySelector("#open")?.textContent).toBe("false");
    rendered(el.querySelector("button"), "button").dispatchEvent(
      new win.Event("click", { bubbles: true }),
    );
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    expect(el.querySelector("#open")?.textContent).toBe("true");
  });
});

describe("compiled element — reactive styles are variables", () => {
  test("the host and a child hold their values as custom properties and follow state", async () => {
    const { files } = await compileElement({
      children: [
        { onclick: { $ref: "#/state/recolor" }, style: { color: "${state.c}" }, tagName: "button" },
      ],
      state: {
        c: "red",
        recolor: { $prototype: "Function", body: "state.c = 'blue';" },
      },
      style: { ":hover": { height: "${state.c === 'red' ? '1px' : '2px'}" } },
      tagName: "ls-tinted",
    });
    writeFileSync(resolve(TMP, "tinted.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "tinted.js"));
    win.document.body.innerHTML = "<ls-tinted></ls-tinted>";
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    // SAFETY: happy-dom builds both tags as HTML elements, which is what carries `style`.
    const el = rendered(win.document.querySelector("ls-tinted"), "ls-tinted") as HTMLElement;
    // SAFETY: as above.
    const child = rendered(el.querySelector("button"), "button") as HTMLElement;
    const hostName = styleVariable("ls-tinted", "${state.c === 'red' ? '1px' : '2px'}");
    const childName = styleVariable("ls-tinted-0", "${state.c}");
    expect(el.style.getPropertyValue(hostName)).toBe("1px");
    expect(child.style.getPropertyValue(childName)).toBe("red");

    child.dispatchEvent(new win.Event("click", { bubbles: true }));
    await new Promise((r) => {
      setTimeout(r, 20);
    });

    expect(el.style.getPropertyValue(hostName)).toBe("2px");
    expect(child.style.getPropertyValue(childName)).toBe("blue");
    // No declaration is written inline, on either element.
    for (const node of [el, child]) {
      expect(node.style.getPropertyValue("color")).toBe("");
      expect(node.style.getPropertyValue("height")).toBe("");
    }
  });
});

/** Compile one definition, load its module into the page and mount `markup`. */
async function mountDefinition(name: string, doc: JxDocument, markup: string) {
  const { files } = await compileElement(doc);
  writeFileSync(resolve(TMP, `${name}.js`), files.at(-1)!.content, "utf8");
  await import(resolve(TMP, `${name}.js`));
  win.document.body.innerHTML = markup;
  await new Promise((r) => {
    setTimeout(r, 20);
  });
  return files;
}

describe("compiled element: one style attribute", () => {
  test("an element and a row keep both the author's style and their variables", async () => {
    await mountDefinition(
      "merged",
      {
        children: [
          {
            attributes: { style: "margin-left: ${state.m}" },
            style: { color: "${state.c}" },
            tagName: "b",
          },
          {
            children: {
              $prototype: "Array",
              items: { $ref: "#/state/rows" },
              map: {
                attributes: { style: "margin-top: 2px" },
                style: { color: "${$map.item}" },
                tagName: "i",
              },
            },
            tagName: "p",
          },
          {
            attributes: { style: { $ref: "#/state/bound" } },
            style: { color: "${state.c}" },
            tagName: "u",
          },
          { attributes: { style: "${state.bound}" }, style: { color: "${state.c}" }, tagName: "s" },
        ],
        state: { bound: "padding-left: 3px", c: "red", m: "4px", rows: ["blue"] },
        tagName: "ls-merged",
      },
      "<ls-merged></ls-merged>",
    );
    const el = rendered(win.document.querySelector("ls-merged"), "ls-merged");
    // SAFETY: happy-dom builds both tags as HTML elements, which is what carries `style`.
    const own = rendered(el.querySelector("b"), "b") as HTMLElement;
    // SAFETY: as above.
    const row = rendered(el.querySelector("i"), "i") as HTMLElement;
    expect(own.style.getPropertyValue("margin-left")).toBe("4px");
    expect(own.style.getPropertyValue(styleVariable("ls-merged-0", "${state.c}"))).toBe("red");
    expect(row.style.getPropertyValue("margin-top")).toBe("2px");
    expect(row.getAttribute("style")).toContain(": blue");
    for (const tag of ["u", "s"]) {
      const style = rendered(el.querySelector(tag), tag).getAttribute("style");
      expect(style).toMatch(/^--jx-s\w+: red; padding-left: 3px$/);
    }
  });
});

describe("compiled element: an instance's own custom property", () => {
  test("falls back to the inherited value when the definition's resolves to nothing", async () => {
    const files = await mountDefinition(
      "inherits",
      { state: { accent: null }, style: { "--accent": "${state.accent}" }, tagName: "ls-inherits" },
      "",
    );
    expect(files[0]!.sheet()).toMatch(/--accent: var\(--jx-s[0-9a-z]+, inherit\)/);
  });

  test("outranks the definition's reactive one after the module runs", async () => {
    const files = await mountDefinition(
      "sized",
      { state: { size: "16px" }, style: { "--x": "${state.size}" }, tagName: "ls-sized" },
      "",
    );
    win.document.head.innerHTML = `<style>${files[0]!.sheet()}.mine { --x: 3px }</style>`;
    win.document.body.innerHTML = '<ls-sized class="mine"></ls-sized><ls-sized></ls-sized>';
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    const [mine, plain] = win.document.querySelectorAll("ls-sized");
    expect(win.getComputedStyle(mine!).getPropertyValue("--x")).toBe("3px");
    expect(win.getComputedStyle(plain!).getPropertyValue("--x")).toBe("16px");
    win.document.head.innerHTML = "";
  });
});

describe("compileElementPage: the page carries the sheets", () => {
  const styled = (tagName: string): JxDocument => ({
    children: [{ style: { color: "${state.c}" }, tagName: "b" }],
    state: { c: "red", w: "7px" },
    style: { width: "${state.w}" },
    tagName,
  });

  test("the reactive declarations of a host and its child take effect", async () => {
    const { files, html } = await compileElementPage(styled("ls-paged"));
    writeFileSync(resolve(TMP, "paged.js"), files.at(-1)!.content, "utf8");
    await import(resolve(TMP, "paged.js"));
    win.document.head.innerHTML = html.slice(html.indexOf("<style>"), html.indexOf("</head>"));
    win.document.body.innerHTML = "<ls-paged></ls-paged>";
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    const el = rendered(win.document.querySelector("ls-paged"), "ls-paged");
    const child = rendered(el.querySelector("b"), "b");
    expect(win.getComputedStyle(el).getPropertyValue("width")).toBe("7px");
    expect(win.getComputedStyle(child).getPropertyValue("color")).toBe("red");
    win.document.head.innerHTML = "";
  });

  test("a shadow root links a sheet holding them", async () => {
    const { files } = await compileElementPage({ ...styled("ls-shaded"), $shadow: "open" });
    writeFileSync(resolve(TMP, "shaded.js"), files.at(-1)!.content, "utf8");
    await import(resolve(TMP, "shaded.js"));
    win.document.body.innerHTML = "<ls-shaded></ls-shaded>";
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    const el = rendered(win.document.querySelector("ls-shaded"), "ls-shaded");
    const link = rendered(el.shadowRoot!.querySelector("link"), "link");
    const sheet = decodeURIComponent(link.getAttribute("href")!.slice("data:text/css,".length));
    expect(sheet).toContain(`width: var(${styleVariable("ls-shaded", "${state.w}")})`);
    expect(sheet).toContain(`color: var(${styleVariable("ls-shaded-0", "${state.c}")})`);
  });
});

describe("compiled element — named-formula depth bound", () => {
  test("a callee handed to itself throws the interpreter's message, not a RangeError", async () => {
    const { files } = await compileElement({
      children: [{ id: "go", onclick: { $ref: "#/state/probe" }, tagName: "button" }],
      state: {
        err: "",
        lineTotal: {
          $expression: {
            operator: "*",
            target: { $ref: "$args/price" },
            value: { $ref: "$args/qty" },
          },
          parameters: ["price", "qty"],
        },
        omega: {
          $expression: {
            operator: "call",
            target: { $ref: "$args/f" },
            value: [{ $ref: "$args/f" }],
          },
          parameters: ["f"],
        },
        probe: {
          $prototype: "Function",
          body: "try { state.omega(state.omega); } catch (e) { state.err = e.message; } state.total = state.lineTotal(3, 4);",
        },
        total: 0,
      },
      tagName: "ls-depth",
    });
    writeFileSync(resolve(TMP, "depth.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "depth.js"));
    win.document.body.innerHTML = "<ls-depth></ls-depth>";
    const el = rendered(win.document.querySelector("ls-depth"), "ls-depth");
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    rendered(el.querySelector("#go"), "#go").dispatchEvent(
      new win.Event("click", { bubbles: true }),
    );
    const state = stateOf(el);
    expect(state.err).toBe("$expression: call depth exceeded (64)");
    expect(state.total).toBe(12);
  });
});

describe("compiled element — $props delivery", () => {
  let propsHost: Element;

  beforeAll(async () => {
    const { files } = await compileElement({
      children: [{ tagName: "h3", textContent: "${state.label}" }],
      state: { label: { default: "DEFAULT" } },
      tagName: "ls-prop-row",
    });
    writeFileSync(resolve(TMP, "prop-row.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "prop-row.js"));
  });

  test("a literal props.* attribute reaches state and is cleaned up", async () => {
    win.document.body.innerHTML = `<ls-prop-row props.label="FROM-ITEM"></ls-prop-row>`;
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    propsHost = rendered(win.document.querySelector("ls-prop-row"), "ls-prop-row");

    // This is the shape an island map template and a JSON-authored instance both emit. The compiled
    // Element read only `data-jx-props`, so the prop was ignored and the attribute left behind.
    expect(propsHost.textContent.trim()).toBe("FROM-ITEM");
    expect(propsHost.hasAttribute("props.label")).toBe(false);
  });

  test("a property set before upgrade still wins", async () => {
    win.document.body.innerHTML = "";
    const el = win.document.createElement("ls-prop-row");
    Object.assign(el, { label: "VIA-PROPERTY" });
    win.document.body.append(el);
    await new Promise((r) => {
      setTimeout(r, 20);
    });

    // The path a lit `.label=${…}` binding takes when the definition arrives after the render.
    expect(el.textContent.trim()).toBe("VIA-PROPERTY");
  });

  test("an unknown props.* attribute is left alone", async () => {
    win.document.body.innerHTML = `<ls-prop-row props.nope="x"></ls-prop-row>`;
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    const el = rendered(win.document.querySelector("ls-prop-row"), "ls-prop-row");

    expect(el.hasAttribute("props.nope")).toBe(true);
    expect(el.textContent.trim()).toBe("DEFAULT");
  });
});

// ── The property bridge (spec.md §13.2, §16.2) ───────────────────────────────

/** A compiled element's reactive state, as its `state` property exposes it. */
interface StatefulElement extends Element {
  state: Record<string, JsonValue>;
}

function hasState(element: Element): element is StatefulElement {
  return "state" in element && isNonNullObject(element.state);
}

/** An `ls-bridge` instance, read through the accessors the bridge installs. */
interface BridgedElement extends Element {
  count: JsonValue;
  title: JsonValue;
}

function isBridged(element: Element): element is BridgedElement {
  return Object.hasOwn(element, "count") && Object.hasOwn(element, "title");
}

function bridged(element: Element): BridgedElement {
  if (!isBridged(element)) {
    throw new Error(`Expected <${element.localName}> to carry the bridge's accessors`);
  }
  return element;
}

function stateOf(element: Element): Record<string, JsonValue> {
  if (!hasState(element)) {
    throw new Error(`Expected <${element.localName}> to be a compiled element with state`);
  }
  return element.state;
}

describe("compiled element — parameterised structured body", () => {
  let cart: Element;

  beforeAll(async () => {
    const { files } = await compileElement({
      children: [
        {
          onclick: {
            $expression: {
              operator: "call",
              target: { $ref: "#/state/addToCart" },
              value: [{ $ref: "#/state/next" }],
            },
          },
          tagName: "button",
          textContent: "add",
        },
      ],
      state: {
        addToCart: {
          $prototype: "Function",
          body: [
            { operator: "push", target: { $ref: "#/state/cart" }, value: { $ref: "$args/item" } },
            { stopPropagation: true },
            { dispatchEvent: "cart-changed", detail: { $ref: "$args/qty" } },
          ],
          parameters: [{ name: "item" }, { name: "qty", default: 1 }],
        },
        cart: { default: [] },
        next: { default: "pear" },
      },
      tagName: "ls-cart",
    });
    writeFileSync(resolve(TMP, "cart.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "cart.js"));
    win.document.body.innerHTML = "<ls-cart></ls-cart>";
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    cart = rendered(win.document.querySelector("ls-cart"), "ls-cart");
  });

  interface CartState {
    addToCart: (item: string) => void;
    cart: string[];
  }
  const hasCartState = (el: Element): el is Element & { state: CartState } =>
    "state" in el && typeof el.state === "object";
  const addToCart = (item: string): void => {
    if (!hasCartState(cart)) {
      throw new TypeError("Expected a compiled <ls-cart>");
    }
    cart.state.addToCart(item);
  };
  const cartItems = () => stateOf(cart).cart;

  test("state.key(...) binds positional arguments to parameter names", () => {
    addToCart("apple");
    expect(cartItems()).toContain("apple");
  });

  test("a call node invokes it positionally", () => {
    const button = cart.querySelector("button");
    button?.dispatchEvent(new win.Event("click", { bubbles: true }));
    expect(cartItems()).toContain("pear");
  });

  test("run without an event it dispatches from the instance, and its event verbs are no-ops", () => {
    const details: unknown[] = [];
    cart.addEventListener("cart-changed", (ev) =>
      details.push(ev instanceof win.CustomEvent ? ev.detail : undefined),
    );
    expect(() => addToCart("fig")).not.toThrow();
    expect(details).toEqual([1]);
  });
});

describe("compiled element — a suspending structured body", () => {
  test("holds later statements until a thenable call settles, and keeps the dispatch target", async () => {
    writeFileSync(
      resolve(TMP, "later.js"),
      "export function later() { return new Promise((r) => setTimeout(r, 15)); }\n",
      "utf8",
    );
    const { files } = await compileElement({
      children: [
        {
          id: "go",
          onclick: {
            $prototype: "Function",
            body: [
              { preventDefault: true },
              { operator: "call", target: { $ref: "#/state/later" }, value: [] },
              { operator: "=", target: { $ref: "#/state/status" }, value: "done" },
              { dispatchEvent: "loaded", bubbles: true },
            ],
          },
          tagName: "button",
        },
        { id: "status", tagName: "p", textContent: "${state.status}" },
      ],
      state: {
        later: { $prototype: "Function", $src: "./later.js" },
        status: "idle",
      },
      tagName: "ls-suspend",
    });
    writeFileSync(resolve(TMP, "suspend.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "suspend.js"));
    win.document.body.innerHTML = "<ls-suspend></ls-suspend>";
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    const el = rendered(win.document.querySelector("ls-suspend"), "ls-suspend");
    const loaded: string[] = [];
    el.addEventListener("loaded", () => loaded.push("loaded"));
    const button = rendered(el.querySelector("button"), "button");
    const click = new win.MouseEvent("click", { bubbles: true, cancelable: true });
    button.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(el.querySelector("#status")?.textContent).toBe("idle");
    await new Promise((r) => {
      setTimeout(r, 60);
    });
    expect(el.querySelector("#status")?.textContent).toBe("done");
    expect(loaded).toEqual(["loaded"]);
  });
});

describe("compiled element — the property bridge", () => {
  const CHILD: JxDocument = {
    children: [
      { className: "count", tagName: "p", textContent: "${state.count}" },
      { className: "title", tagName: "p", textContent: "${state.title}" },
      { className: "label", tagName: "p", textContent: "${state.label}" },
    ],
    state: { "#secret": "s", count: 0, label: { type: "string" }, title: "DEFAULT TITLE" },
    tagName: "ls-bridge",
  };

  const text = (el: Element, name: string) => el.querySelector(`p.${name}`)?.textContent;

  function connect(setup?: (el: HTMLElement) => void): HTMLElement {
    const el = win.document.createElement("ls-bridge");
    setup?.(el);
    win.document.body.append(el);
    return el;
  }

  beforeAll(async () => {
    const child = await compileElement(CHILD);
    writeFileSync(resolve(TMP, "bridge.js"), child.files[0]!.content, "utf8");
    await import(resolve(TMP, "bridge.js"));

    const parent = await compileElement({
      children: [
        {
          $props: { count: { $ref: "#/state/n" }, title: { $ref: "#/state/heading" } },
          id: "bound",
          tagName: "ls-bridge",
        },
        {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { $props: { count: "${$map.item.n}" }, className: "row", tagName: "ls-bridge" },
        },
      ],
      state: { heading: "H1", n: 1, rows: [{ n: 1 }, { n: 2 }] },
      tagName: "ls-bridge-host",
    });
    writeFileSync(resolve(TMP, "bridge-host.js"), parent.files[0]!.content, "utf8");
    await import(resolve(TMP, "bridge-host.js"));
  });

  beforeEach(() => {
    win.document.body.innerHTML = "";
  });

  test("a property written after connection re-renders", () => {
    const el = connect();
    expect(text(el, "count")).toBe("0");
    Object.assign(el, { count: 3 });

    expect(text(el, "count")).toBe("3");
    expect(bridged(el).count).toBe(3);
  });

  test("a pure type definition accepts a prop from a property, data-jx-props and props.*", () => {
    const byProperty = connect((el) => {
      Object.assign(el, { label: "P" });
    });
    const byPayload = connect((el) => {
      el.dataset.jxProps = JSON.stringify({ label: "D" });
    });
    const byAttribute = connect((el) => {
      el.setAttribute("props.label", "A");
    });

    expect(text(byProperty, "label")).toBe("P");
    expect(text(byPayload, "label")).toBe("D");
    expect(text(byAttribute, "label")).toBe("A");
    // And it is part of the property interface afterwards, though state held nothing for it.
    Object.assign(byAttribute, { label: "LATER" });
    expect(text(byAttribute, "label")).toBe("LATER");
  });

  test("a reflected name set before connection renders", () => {
    // `title` goes through the platform's accessor and creates no own property.
    const el = connect((instance) => {
      Object.assign(instance, { title: "T" });
    });
    expect(Object.hasOwn(el, "title")).toBe(true);
    expect(text(el, "title")).toBe("T");
  });

  test("a reflected name nobody set keeps the declared default", () => {
    expect(text(connect(), "title")).toBe("DEFAULT TITLE");
  });

  test("an empty reflected value is honoured", () => {
    const el = connect((instance) => {
      Object.assign(instance, { title: "" });
    });
    expect(text(el, "title")).toBe("");
  });

  test("a reflected name written after connection reaches state and still reflects", () => {
    const el = connect();
    Object.assign(el, { title: "LATER" });

    expect(text(el, "title")).toBe("LATER");
    expect(el.getAttribute("title")).toBe("LATER");
    expect(bridged(el).title).toBe("LATER");
  });

  test("a private key gets no accessor and takes no prop", () => {
    const el = connect((instance) => {
      Object.assign(instance, { "#secret": "early" });
      instance.dataset.jxProps = JSON.stringify({ "#secret": "payload" });
      instance.setAttribute("props.#secret", "attribute");
    });
    expect(Object.getOwnPropertyDescriptor(el, "#secret")?.get).toBeUndefined();
    Object.assign(el, { "#secret": "late" });

    expect(stateOf(el)["#secret"]).toBe("s");
  });

  test("a compiled parent's bindings reach the child, at connection and after", () => {
    const parent = win.document.createElement("ls-bridge-host");
    win.document.body.append(parent);
    const child = rendered(parent.querySelector("#bound"), "#bound");

    // The title is the reflected-name case: `.title=` creates no own property.
    expect(text(child, "count")).toBe("1");
    expect(text(child, "title")).toBe("H1");

    stateOf(parent).n = 2;
    stateOf(parent).heading = "H2";
    expect(text(child, "count")).toBe("2");
    expect(text(child, "title")).toBe("H2");
    expect(child.getAttribute("title")).toBe("H2");
  });

  test("a compiled child's write to a bound prop stays in the child", () => {
    const parent = win.document.createElement("ls-bridge-host");
    win.document.body.append(parent);
    const child = rendered(parent.querySelector("#bound"), "#bound");

    Object.assign(child, { count: 9 });
    expect(text(child, "count")).toBe("9");
    expect(stateOf(parent).n).toBe(1);
  });

  test("a reused $map row re-renders with its new item's props", () => {
    const parent = win.document.createElement("ls-bridge-host");
    win.document.body.append(parent);
    const counts = () => [...parent.querySelectorAll(".row")].map((row) => text(row, "count"));
    expect(counts()).toEqual(["1", "2"]);

    stateOf(parent).rows = [{ n: 2 }, { n: 1 }];
    expect(counts()).toEqual(["2", "1"]);
  });

  test("re-insertion neither re-merges nor loses the accessors", () => {
    const el = connect();
    el.remove();
    Object.assign(el, { count: 9 });
    win.document.body.append(el);
    expect(text(el, "count")).toBe("9");

    Object.assign(el, { count: 10 });
    expect(text(el, "count")).toBe("10");
  });

  test("a property set before the definition loads is absorbed, then forwards", async () => {
    const el = win.document.createElement("ls-bridge-late");
    Object.assign(el, { count: 7 });
    win.document.body.append(el);

    const late = await compileElement({ ...CHILD, tagName: "ls-bridge-late" });
    writeFileSync(resolve(TMP, "bridge-late.js"), late.files[0]!.content, "utf8");
    await import(resolve(TMP, "bridge-late.js"));

    expect(text(el, "count")).toBe("7");
    Object.assign(el, { count: 8 });
    expect(text(el, "count")).toBe("8");
  });

  test("a key naming a member of the element class is a prop by attribute only", async () => {
    const result = await compileElement({
      children: [{ tagName: "p", textContent: "${state.template}" }],
      state: { template: "t" },
      tagName: "ls-bridge-member",
    });
    writeFileSync(resolve(TMP, "bridge-member.js"), result.files[0]!.content, "utf8");
    await import(resolve(TMP, "bridge-member.js"));

    const el = win.document.createElement("ls-bridge-member");
    el.setAttribute("props.template", "from attribute");
    win.document.body.append(el);
    expect(el.textContent.trim()).toBe("from attribute");
    // The member the element renders with is still the class's own.
    expect(Object.hasOwn(el, "template")).toBe(false);
  });
});

/** An element exposing the derived keys of the read-only fixture as properties. */
interface DerivedProbe {
  readonly doubled: number;
  readonly full: string;
  readonly shout: string;
}

function isDerivedProbe(el: HTMLElement): el is HTMLElement & DerivedProbe {
  return "doubled" in el && "full" in el && "shout" in el;
}

/** The fixture's derived properties, failing the test when the accessors were never installed. */
function derivedOf(el: HTMLElement): DerivedProbe {
  if (!isDerivedProbe(el)) {
    throw new TypeError("the element exposes no derived keys");
  }
  return el;
}

describe("compiled element — a derived key is read-only (spec.md §16.2)", () => {
  const DERIVED: JxDocument = {
    children: [{ className: "full", tagName: "p", textContent: "${state.full}" }],
    state: {
      doubled: { $expression: { operator: "*", target: { $ref: "#/state/n" }, value: 2 } },
      first: "Ada",
      full: "${state.first} ${state.last}",
      last: "Lovelace",
      n: 2,
      shout: { $prototype: "Function", body: "return state.first.toUpperCase()" },
      title: "${state.first}",
    },
    tagName: "ls-derived",
  };

  let el: HTMLElement;

  beforeAll(async () => {
    const { files } = await compileElement(DERIVED);
    writeFileSync(resolve(TMP, "derived.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "derived.js"));
    el = win.document.createElement("ls-derived");
    // Supplied before connection, as a parent's property binding would: read, then discarded.
    Object.assign(el, { full: "given", n: 5 });
    win.document.body.append(el);
  });

  const descriptor = (key: string) => Object.getOwnPropertyDescriptor(el, key);

  test("a template, a derived expression and a computed function get a getter and no setter", () => {
    for (const key of ["full", "doubled", "shout", "title"]) {
      const own = descriptor(key);
      expect([key, isFunction(own?.get), own?.set]).toEqual([key, true, undefined]);
    }
    expect(derivedOf(el).full).toBe("Ada Lovelace");
    expect(derivedOf(el).doubled).toBe(10);
    expect(derivedOf(el).shout).toBe("ADA");
  });

  test("a write from outside is refused as a read-only property's is, and changes nothing", () => {
    expect(() => {
      Object.assign(el, { full: "x" });
    }).toThrow(TypeError);
    expect(Reflect.set(el, "full", "x")).toBe(false);
    expect(el.querySelector("p.full")?.textContent).toBe("Ada Lovelace");
    // A derived key named for a platform property does not reach the platform's setter either.
    expect(Reflect.set(el, "title", "x")).toBe(false);
    expect(el.getAttribute("title")).toBeNull();
  });

  test("an authored key keeps its setter, and the derived key follows it", () => {
    expect(isFunction(descriptor("first")?.set)).toBe(true);
    Object.assign(el, { first: "Grace" });
    expect(derivedOf(el).full).toBe("Grace Lovelace");
    expect(el.querySelector("p.full")?.textContent).toBe("Grace Lovelace");
  });
});

// ── Lifecycle hooks and observed attributes (spec.md §16.4, §16.5) ───────────

describe("compiled element — lifecycle and observed attributes", () => {
  const CARD: JxDocument = {
    children: [
      { className: "username", tagName: "p", textContent: "${state.username}" },
      { className: "count", tagName: "p", textContent: "${JSON.stringify(state.count)}" },
      { className: "active", tagName: "p", textContent: "${JSON.stringify(state.active)}" },
      { className: "meta", tagName: "p", textContent: "${JSON.stringify(state.meta)}" },
      { className: "amount", tagName: "p", textContent: "${JSON.stringify(state.amount)}" },
      { className: "shout", tagName: "p", textContent: "${state.shout}" },
    ],
    observedAttributes: ["username", "count", "active", "meta", "amount", "shout"],
    state: {
      active: false,
      adopted: 0,
      amount: { type: "number" },
      count: { default: 1, type: "number" },
      meta: { kind: "none" },
      mounts: 0,
      onAdopted: { $prototype: "Function", body: "state.adopted += 1" },
      onMount: {
        $prototype: "Function",
        body: "state.mounts += 1; host.dataset.mounted = String(host === this);",
        parameters: ["state", "host"],
      },
      onUnmount: { $prototype: "Function", body: "state.unmounts += 1" },
      shout: "${state.username}!",
      unmounts: 0,
      username: "Guest",
    },
    tagName: "ls-observed",
  };

  const text = (el: Element, name: string) => el.querySelector(`p.${name}`)?.textContent;
  const microtask = () => Promise.resolve();

  function connect(attributes: Record<string, string> = {}): HTMLElement {
    const el = win.document.createElement("ls-observed");
    for (const [name, value] of Object.entries(attributes)) {
      el.setAttribute(name, value);
    }
    win.document.body.append(el);
    return el;
  }

  beforeAll(async () => {
    const { files } = await compileElement(CARD);
    writeFileSync(resolve(TMP, "observed.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "observed.js"));
  });

  beforeEach(() => {
    win.document.body.innerHTML = "";
  });

  test("onMount receives the element as its second argument and as its receiver", async () => {
    const el = connect();
    await microtask();
    expect(stateOf(el).mounts).toBe(1);
    expect(el.dataset.mounted).toBe("true");
  });

  test("onMount runs on the first connection only, and onUnmount on every removal", async () => {
    const el = connect();
    await microtask();
    el.remove();
    win.document.body.append(el);
    await microtask();
    el.remove();

    expect(stateOf(el).mounts).toBe(1);
    expect(stateOf(el).unmounts).toBe(2);
  });

  test("onAdopted runs from adoptedCallback", () => {
    const el = connect();
    // Happy-dom implements no adoption reaction, so the callback is called as the platform would.
    if (!("adoptedCallback" in el) || !isFunction(el.adoptedCallback)) {
      throw new Error("Expected the compiled element to define adoptedCallback");
    }
    el.adoptedCallback();
    expect(stateOf(el).adopted).toBe(1);
  });

  test("an observed attribute present at insertion renders, coerced", () => {
    const el = connect({ active: "", count: "3", username: "Ada" });
    expect(text(el, "username")).toBe("Ada");
    expect(text(el, "count")).toBe("3");
    expect(text(el, "active")).toBe("true");
  });

  test("an element upgraded after insertion reads its attributes", async () => {
    win.document.body.innerHTML = '<ls-observed-late username="Ada" count="4"></ls-observed-late>';
    const { files } = await compileElement({ ...CARD, tagName: "ls-observed-late" });
    writeFileSync(resolve(TMP, "observed-late.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "observed-late.js"));

    const el = rendered(win.document.querySelector("ls-observed-late"), "ls-observed-late");
    expect(text(el, "username")).toBe("Ada");
    expect(text(el, "count")).toBe("4");
  });

  test("a later change coerces", () => {
    const el = connect({ active: "" });
    el.setAttribute("count", "4");
    el.setAttribute("active", "false");
    el.setAttribute("username", "Grace");

    expect(stateOf(el).count).toBe(4);
    expect(stateOf(el).active).toBe(false);
    expect(text(el, "username")).toBe("Grace");
  });

  test("a change made before connection is heard too", () => {
    const el = win.document.createElement("ls-observed");
    el.setAttribute("username", "Early");
    expect(stateOf(el).username).toBe("Early");
  });

  test("a removal restores the declared default", () => {
    const el = connect({ count: "7", username: "Ada" });
    el.removeAttribute("count");
    el.removeAttribute("username");

    expect(stateOf(el).count).toBe(1);
    expect(text(el, "username")).toBe("Guest");
  });

  test("a pure type definition takes the text as written, and a removal clears it", () => {
    const el = connect({ amount: "3" });
    expect(text(el, "amount")).toBe('"3"');
    el.removeAttribute("amount");
    expect(text(el, "amount")).toBe('""');
  });

  test("an object default comes back as a fresh copy", () => {
    const first = connect({ meta: "custom" });
    first.removeAttribute("meta");
    expect(text(first, "meta")).toBe('{"kind":"none"}');
    const restored = stateOf(first).meta;
    if (!isNonNullObject(restored) || Array.isArray(restored)) {
      throw new Error("Expected the restored default to be an object");
    }
    restored.kind = "mutated";

    const second = connect({ meta: "custom" });
    second.removeAttribute("meta");
    expect(text(second, "meta")).toBe('{"kind":"none"}');
  });

  test("an observed attribute never writes a computed entry", () => {
    const el = connect({ shout: "text", username: "Ada" });
    expect(text(el, "shout")).toBe("Ada!");
    el.setAttribute("shout", "other");
    el.removeAttribute("shout");
    expect(text(el, "shout")).toBe("Ada!");
  });

  test("a property set before connection beats the attribute", () => {
    const el = win.document.createElement("ls-observed");
    el.setAttribute("username", "from attribute");
    Object.assign(el, { username: "from property" });
    win.document.body.append(el);
    expect(text(el, "username")).toBe("from property");
  });

  test("data-jx-props beats the attribute", () => {
    const el = win.document.createElement("ls-observed");
    el.setAttribute("username", "from attribute");
    el.dataset.jxProps = JSON.stringify({ username: "from props" });
    win.document.body.append(el);
    expect(text(el, "username")).toBe("from props");
  });

  test("re-insertion does not re-read an attribute over a state change", () => {
    const el = connect({ username: "Ada" });
    stateOf(el).username = "Changed";
    el.remove();
    win.document.body.append(el);
    expect(text(el, "username")).toBe("Changed");
  });
});

// ── The shipped todo-app example, end to end ─────────────────────────────────

describe("compiled element — a shadow root, executed (spec.md §16.6)", () => {
  const SHADOW: JxDocument = {
    $shadow: "open",
    children: [
      { className: "inner", tagName: "p", textContent: "n=${state.n}" },
      { tagName: "slot" },
    ],
    state: { n: 1 },
    tagName: "ls-shadow",
  };

  beforeAll(async () => {
    const { files } = await compileElement(SHADOW, {
      stylesheetHref: (tag) => `/components/${tag}.css`,
    });
    writeFileSync(resolve(TMP, "shadow.js"), files[0]!.content, "utf8");
    // Upgraded when the module defines the element: the root the "parser" made is already there.
    const parsed = win.document.createElement("ls-shadow");
    parsed.id = "declared";
    const declared = parsed.attachShadow({ mode: "open" });
    declared.innerHTML = '<link rel="stylesheet" href="/components/ls-shadow.css"><p>stale</p>';
    win.document.body.append(parsed);
    await import(resolve(TMP, "shadow.js"));
  });

  test("a root the module attaches links the component sheet", () => {
    const fresh = win.document.createElement("ls-shadow");
    fresh.append(win.document.createElement("b"));
    win.document.body.append(fresh);
    const root = rendered(fresh, "ls-shadow").shadowRoot;
    expect(root?.querySelector("link[rel=stylesheet]")?.getAttribute("href")).toBe(
      "/components/ls-shadow.css",
    );
    expect(root?.querySelector("p.inner")?.textContent).toBe("n=1");
    // The light child stays where it was written, for the real slot to project.
    expect(fresh.children).toHaveLength(1);
    expect(root?.querySelector("slot")).not.toBeNull();
  });

  test("a declarative root is adopted: the link is kept once and the markup replaced", () => {
    const declaredHost = rendered(win.document.querySelector("#declared"), "#declared");
    const root = declaredHost.shadowRoot;
    expect(root?.querySelectorAll("link")).toHaveLength(1);
    expect([...(root?.querySelectorAll("p") ?? [])].map((p) => p.textContent)).toEqual(["n=1"]);
  });
});

describe("compiled element — examples/components/todo-app.json", () => {
  let app: Element;

  beforeAll(async () => {
    const { files } = await compileElement(
      resolve(import.meta.dir, "../../../examples/components/todo-app.json"),
    );
    writeFileSync(resolve(TMP, "todo-app.js"), files.at(-1)!.content, "utf8");
    await import(resolve(TMP, "todo-app.js"));

    win.document.body.innerHTML = "<todo-app></todo-app>";
    await new Promise((r) => {
      setTimeout(r, 30);
    });
    app = rendered(win.document.querySelector("todo-app"), "todo-app");
  });

  test("renders its seeded items", () => {
    expect(app.querySelectorAll("li")).toHaveLength(2);
  });

  test("its checkbox toggles the row that was clicked", () => {
    if (!isTodoApp(app)) {
      throw new Error("Expected <todo-app> to expose its state.items");
    }
    const { state } = app;
    expect(state.items.map((i) => i.done)).toEqual([false, false]);

    const boxes = [...app.querySelectorAll("li input[type=checkbox]")];
    boxes[1]!.dispatchEvent(new win.Event("click", { bubbles: true }));

    // Two defects met on this one handler: `toggleItem` was classified a computed because its guard
    // Clause contains a bare `return`, and `state.$map` was never published for map handlers. Either
    // One alone left the checkbox doing nothing at all, with nothing thrown.
    expect(state.items.map((i) => i.done)).toEqual([false, true]);
  });
});

// ── timing: "server" entries, called through a stubbed fetch ─────────────────

describe("compiled element — timing server entries", () => {
  /** One request the element made, held open until the test answers it. */
  interface ServerCall {
    url: string;
    body: JsonObject;
    respond: (status: number, json: JsonValue) => void;
  }

  /** The compiled element's reactive state, as its `state` property exposes it. */
  interface ServerCardElement extends Element {
    state: { who: string; hit: JsonValue };
  }

  function isServerCard(element: Element): element is ServerCardElement {
    return (
      "state" in element &&
      isNonNullObject(element.state) &&
      "who" in element.state &&
      "hit" in element.state
    );
  }

  const realFetch = globalThis.fetch;
  const realConsoleError = console.error;
  let calls: ServerCall[] = [];
  let logged: string[] = [];

  /** Mount a fresh `<ls-server-card>` and wait for its first render. */
  async function mount(attributes = ""): Promise<ServerCardElement> {
    win.document.body.innerHTML = `<ls-server-card ${attributes}></ls-server-card>`;
    await tick();
    const card = rendered(win.document.querySelector("ls-server-card"), "ls-server-card");
    if (!isServerCard(card)) {
      throw new Error("Expected <ls-server-card> to expose its state");
    }
    return card;
  }

  const tick = () =>
    new Promise((r) => {
      setTimeout(r, 15);
    });

  /** What the card currently shows. */
  const shown = () => win.document.querySelector("#out")?.textContent;

  beforeAll(async () => {
    const { files } = await compileElement({
      children: [{ id: "out", tagName: "span", textContent: "${state.hit?.n ?? 'none'}" }],
      state: {
        hit: {
          $export: "hit",
          $src: "./card.server.js",
          arguments: { who: { $ref: "#/state/who" } },
          timing: "server",
        },
        who: "ann",
      },
      tagName: "ls-server-card",
    });
    writeFileSync(resolve(TMP, "server-card.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "server-card.js"));
  });

  beforeEach(() => {
    calls = [];
    logged = [];
    // A request is parsed back out of its own body, then held open until the test answers it.
    const stub = async (input: string | URL | Request, init?: RequestInit) => {
      const body: JsonObject = await new Response(init?.body).json();
      return await new Promise<Response>((resolveResponse) => {
        calls.push({
          body,
          respond: (status, json) => {
            resolveResponse(Response.json(json, { status }));
          },
          url: String(input),
        });
      });
    };
    globalThis.fetch = Object.assign(stub, { preconnect: realFetch.preconnect });
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    console.error = realConsoleError;
  });

  test("posts the arguments and renders the answer", async () => {
    await mount('props.who="bea"');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/_jx/server/hit");
    // A prop the parent delivered is merged before the call, so it is the one sent.
    expect(calls[0]!.body).toEqual({ who: "bea" });
    expect(shown()).toBe("none");

    calls[0]!.respond(200, { n: 7 });
    await tick();
    expect(shown()).toBe("7");
  });

  test("a 500 with { ok: false, error } keeps the rendered value and calls console.error", async () => {
    const card = await mount();
    calls[0]!.respond(200, { n: 7 });
    await tick();
    expect(shown()).toBe("7");

    card.state.who = "cy";
    await tick();
    expect(calls).toHaveLength(2);
    calls[1]!.respond(500, { error: "boom", ok: false });
    await tick();

    // A failed answer is never stored, so the last good value stays on the page.
    expect(shown()).toBe("7");
    const output = logged.join("\n");
    expect(output).toContain("Jx server function hit:");
    expect(output).toContain("boom");
  });

  test("a changed $ref prop re-posts, and a late answer to the first call is dropped", async () => {
    const card = await mount();
    card.state.who = "dee";
    await tick();
    expect(calls.map((c) => c.body)).toEqual([{ who: "ann" }, { who: "dee" }]);

    // The second call answers first. The first, answering late, must not overwrite it.
    calls[1]!.respond(200, { n: 2 });
    await tick();
    expect(shown()).toBe("2");
    calls[0]!.respond(200, { n: 1 });
    await tick();
    expect(shown()).toBe("2");
  });

  test("disconnect stops the effect", async () => {
    const card = await mount();
    expect(calls).toHaveLength(1);

    card.remove();
    card.state.who = "eli";
    await tick();
    expect(calls).toHaveLength(1);
  });
});

// ── A built site: the component's call reaches the site's own worker ─────────

describe("compiled element — a built site's server call", () => {
  const SITE = resolve(TMP, "site");
  const realFetch = globalThis.fetch;
  let portableDir = "";
  let worker: PortableWorkerModule;

  beforeAll(async () => {
    const writeP = (p: string, c: string) => {
      mkdirSync(resolve(SITE, ...p.split("/").slice(0, -1)), { recursive: true });
      writeFileSync(resolve(SITE, p), c, "utf8");
    };
    const writeJ = (p: string, obj: JsonValue) => {
      writeP(p, JSON.stringify(obj, null, 2));
    };

    writeJ("project.json", {
      build: { adapter: "bun", outDir: "./dist" },
      name: "Built Call Site",
      url: "https://x.dev/m/site/",
    });
    writeJ("pages/index.json", { children: [{ tagName: "h1", textContent: "Hi" }], title: "Home" });
    writeJ("components/ls-site-card.json", {
      children: [{ id: "out", tagName: "span", textContent: "${state.hit?.n ?? 'none'}" }],
      state: { hit: { $export: "hit", $src: "./card.server.js", timing: "server" } },
      tagName: "ls-site-card",
    });
    writeP("components/card.server.js", "export function hit() { return { n: 42 }; }\n");

    const { errors } = await buildSite(SITE, { verbose: false });
    expect(errors).toEqual([]);

    // The worker is copied out of the workspace, as the portability case does, so Bun does not
    // Instrument the bundled hono it carries.
    portableDir = mkdtempSync(join(tmpdir(), "jx-worker-portability-"));
    const portable = join(portableDir, "worker.mjs");
    copyFileSync(resolve(SITE, "dist/worker.js"), portable);
    worker = await import(portable);
    await import(resolve(SITE, "dist/components/ls-site-card.js"));
  });

  afterAll(() => {
    globalThis.fetch = realFetch;
    rmSync(portableDir, { force: true, recursive: true });
  });

  test("renders the value the worker answers at the based route", async () => {
    // The page's own `fetch` is routed straight into the built worker, whose routes sit under the
    // Deployment base the component was compiled with.
    const seen: string[] = [];
    const routed = (input: string | URL | Request, init?: RequestInit) => {
      seen.push(String(input));
      const url = new URL(String(input), "http://localhost");
      return worker.default.fetch(new Request(url, init), {});
    };
    globalThis.fetch = Object.assign(routed, { preconnect: realFetch.preconnect });

    win.document.body.innerHTML = "<ls-site-card></ls-site-card>";
    await new Promise((r) => {
      setTimeout(r, 50);
    });

    expect(seen).toEqual(["/m/site/_jx/server/hit"]);
    expect(win.document.querySelector("#out")?.textContent).toBe("42");
  });
});

describe("compiled element: Request fetch", () => {
  /** One fetch the page made, held open until the stub aborts it. */
  interface Seen {
    url: string;
    signal: AbortSignal;
  }

  /** The element's reactive state, as its `state` property exposes it. */
  interface ReqElement extends Element {
    state: { q: string; d: JsonValue };
  }

  function isReqElement(element: Element): element is ReqElement {
    return (
      "state" in element &&
      isNonNullObject(element.state) &&
      "q" in element.state &&
      "d" in element.state
    );
  }

  const realFetch = globalThis.fetch;
  let seen: Seen[] = [];

  const tick = () =>
    new Promise((r) => {
      setTimeout(r, 15);
    });

  async function mount(): Promise<ReqElement> {
    win.document.body.innerHTML = "<ls-req></ls-req>";
    await tick();
    const el = rendered(win.document.querySelector("ls-req"), "ls-req");
    if (!isReqElement(el)) {
      throw new Error("Expected <ls-req> to expose its state");
    }
    return el;
  }

  beforeAll(async () => {
    const { files } = await compileElement({
      children: [],
      state: { d: { $prototype: "Request", url: "/api/${state.q}" }, q: "a" },
      tagName: "ls-req",
    });
    writeFileSync(resolve(TMP, "req.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "req.js"));
  });

  beforeEach(() => {
    seen = [];
    // A fetch that stays open until it is aborted, and then rejects with the signal's reason.
    const stub = (input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          throw new Error("fetch was called without a signal");
        }
        seen.push({ signal, url: String(input) });
        signal.addEventListener("abort", () => {
          reject(signal.reason);
        });
      });
    globalThis.fetch = Object.assign(stub, { preconnect: realFetch.preconnect });
  });

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  test("the module links its onEffectCleanup import and fetches on connect", async () => {
    await mount();

    expect(seen.map((s) => s.url)).toEqual(["/api/a"]);
  });

  test("a state change aborts the fetch it replaces", async () => {
    const el = await mount();
    el.state.q = "b";
    await tick();

    expect(seen.map((s) => [s.url, s.signal.aborted])).toEqual([
      ["/api/a", true],
      ["/api/b", false],
    ]);
    expect(el.state.d).toBeNull();
  });

  test("a urlParams change re-fetches through the inlined helper", async () => {
    const { files } = await compileElement({
      children: [],
      state: {
        d: {
          $prototype: "Request",
          url: "/api/s",
          urlParams: { q: "${state.q}", tag: ["x", "y"] },
        },
        q: "a",
      },
      tagName: "ls-req-params",
    });
    writeFileSync(resolve(TMP, "req-params.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "req-params.js"));
    win.document.body.innerHTML = "<ls-req-params></ls-req-params>";
    await tick();
    const el = rendered(win.document.querySelector("ls-req-params"), "ls-req-params");
    if (!isReqElement(el)) {
      throw new Error("Expected <ls-req-params> to expose its state");
    }
    el.state.q = "b";
    await tick();

    expect(seen.map((s) => s.url)).toEqual(["/api/s?q=a&tag=x&tag=y", "/api/s?q=b&tag=x&tag=y"]);
  });

  test("disconnect aborts a fetch still in flight and writes no error", async () => {
    const el = await mount();
    el.remove();
    await tick();

    expect(seen[0]!.signal.aborted).toBe(true);
    expect(el.state.d).toBeNull();
  });
});

describe("compiled element — an instance the build finished (compiler.md §4.4)", () => {
  // A fully static definition loads its module where another instance of it is drawn client-side.
  const load = async (tag: string, slot: boolean, shadow = false) => {
    const { files } = await compileElement({
      ...(shadow && { $shadow: "open" as const }),
      // Named after a prop, so the attribute the build wrote must not read as a supplied one.
      attributes: { name: "${state.name}" },
      children: [
        { tagName: "b", textContent: "${state.name}" },
        { tagName: "i", textContent: "${state.price}" },
        ...(slot ? [{ tagName: "slot" }] : []),
      ],
      state: { name: "none", price: 0 },
      tagName: tag,
    });
    writeFileSync(resolve(TMP, `${tag}.js`), files[0]!.content, "utf8");
    await import(resolve(TMP, `${tag}.js`));
  };
  const finished = (tag: string) => {
    win.document.body.innerHTML = `<div><${tag} name="Apple" data-jx-static><b>Apple</b><i>3</i></${tag}></div>`;
    // SAFETY: happy-dom builds the tag as an HTML element, and the module bridges `price` onto it.
    return rendered(win.document.querySelector(tag), tag) as HTMLElement & { price: number };
  };

  test("keeps its markup and attributes on upgrade and on re-insertion", async () => {
    await load("ls-kept", false);
    const el = finished("ls-kept");
    expect(el.textContent).toBe("Apple3");
    expect(el.getAttribute("name")).toBe("Apple");

    const parent = el.parentElement!;
    el.remove();
    parent.append(el);
    expect(el.textContent).toBe("Apple3");
  });

  test("draws from state once a property is written", async () => {
    await load("ls-written", false);
    const el = finished("ls-written");
    el.price = 9;

    expect(el.querySelector("i")?.textContent).toBe("9");
    expect(el.querySelectorAll("b")).toHaveLength(1);
    expect(Object.hasOwn(el.dataset, "jxStatic")).toBe(false);
  });

  test("draws a slotted instance again with the children it was given", async () => {
    await load("ls-slotted", true);
    win.document.body.innerHTML =
      '<ls-slotted data-jx-static data-jx-slots="1"><b>Apple</b><i>3</i><!--jx-slot 1 --><em>given</em><!--/jx-slot 1--></ls-slotted>';
    // SAFETY: happy-dom builds the tag as an HTML element, and the module bridges `price` onto it.
    const el = rendered(win.document.querySelector("ls-slotted"), "ls-slotted") as HTMLElement & {
      price: number;
    };
    el.price = 9;

    expect(el.querySelector("i")?.textContent).toBe("9");
    expect(el.querySelectorAll("em")).toHaveLength(1);
  });

  test("a shadow definition with a slot draws a property write", async () => {
    await load("ls-shadowed", true, true);
    const el = finished("ls-shadowed");
    el.price = 9;

    expect(el.shadowRoot?.querySelector("i")?.textContent).toBe("9");
  });

  test("an instance that arrives without the stamp draws its defaults", async () => {
    await load("ls-bare", false);
    win.document.body.innerHTML = "<ls-bare></ls-bare>";
    const el = rendered(win.document.querySelector("ls-bare"), "ls-bare");

    expect(el.querySelector("b")?.textContent).toBe("none");
  });
});
