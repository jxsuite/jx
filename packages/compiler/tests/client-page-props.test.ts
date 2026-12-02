/**
 * Client-page-props.test.ts — executes a compiled page module in a DOM to prove a component
 * instance receives the props it binds, and again when the state changes (spec.md §13.3).
 *
 * Happy-dom globals are installed before the module is imported, as in compile-element-render.test.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isNumber } from "@jxsuite/schema/guards";
import type { JxDocument } from "@jxsuite/schema/types";
import { Window } from "happy-dom";
import type { Element } from "happy-dom";
import { compileClient } from "../src/targets/compile-client";
import { compileElement } from "../src/targets/compile-element";

const TMP = resolve(import.meta.dir, "__test-client-page-props__");

const CHILD: JxDocument = {
  children: [{ className: "out", tagName: "p", textContent: "${state.count}" }],
  state: { count: 0 },
  tagName: "my-count",
};

const DOC: JxDocument = {
  children: [
    { id: "inc", onclick: { $ref: "#/state/inc" }, tagName: "button", textContent: "inc" },
    { id: "shown", tagName: "span", textContent: "${state.n}" },
    {
      $props: { count: { $ref: "#/state/n" } },
      id: "card",
      onpicked: {
        $prototype: "Function",
        body: [
          { operator: "=", target: { $ref: "#/state/n" }, value: { $ref: "event#/detail/value" } },
        ],
      },
      tagName: "my-count",
    },
  ],
  state: { inc: { $prototype: "Function", body: "state.n++" }, n: 1 },
  tagName: "div",
  title: "Page",
};

let win: Window;

/** The element a query found, failing the suite when the page rendered none. */
function found(element: Element | null, selector: string): Element {
  if (!element) {
    throw new Error(`Expected the page to render ${selector}`);
  }
  return element;
}

/** The `count` property the page module wrote onto an element. */
function countOf(element: Element): number | undefined {
  return "count" in element && isNumber(element.count) ? element.count : undefined;
}

beforeAll(async () => {
  rmSync(TMP, { force: true, recursive: true });
  mkdirSync(TMP, { recursive: true });
  const result = compileClient(DOC, {});
  writeFileSync(resolve(TMP, "app.js"), result.files[0]!.content, "utf8");

  win = new Window({ url: "https://example.test" });
  Object.assign(globalThis, {
    Element: win.Element,
    Event: win.Event,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    customElements: win.customElements,
    document: win.document,
    window: win.window,
  });
  const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(result.html)?.[1] ?? "";
  win.document.body.innerHTML = body.replaceAll(/<script[\s\S]*?<\/script>/g, "");
  const child = await compileElement(CHILD);
  writeFileSync(resolve(TMP, "my-count.js"), child.files[0]!.content, "utf8");
  // Document order: the page module first, as injectComponentScripts places them.
  await import(resolve(TMP, "app.js"));
  await import(resolve(TMP, "my-count.js"));
  await new Promise((r) => {
    setTimeout(r, 20);
  });
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

const shown = () => found(win.document.querySelector("#shown"), "#shown").textContent;
const rendered = () => found(win.document.querySelector("#card .out"), "#card .out").textContent;
const click = () =>
  found(win.document.querySelector("#inc"), "#inc").dispatchEvent(
    new win.Event("click", { bubbles: true }),
  );

describe("a page module delivers a bound prop to an instance", () => {
  test("the page module sets the prop before the element upgrades", () => {
    const card = found(win.document.querySelector("#card"), "#card");
    expect(countOf(card)).toBe(1);
  });

  test("and sets it again when the state changes", () => {
    const button = found(win.document.querySelector("#inc"), "#inc");
    button.dispatchEvent(new win.Event("click", { bubbles: true }));
    const card = found(win.document.querySelector("#card"), "#card");
    expect(countOf(card)).toBe(2);
  });
});

describe("a page-level instance and its compiled child", () => {
  test("re-renders when the page state it binds changes", () => {
    expect(rendered()).toBe("2");
    click();
    expect(rendered()).toBe("3");
    expect(shown()).toBe("3");
  });

  test("a write to the instance's prop stays in the instance", () => {
    const card = found(win.document.querySelector("#card"), "#card");
    Object.assign(card, { count: 9 });
    expect(rendered()).toBe("9");
    expect(shown()).toBe("3");
    click();
    expect(rendered()).toBe("4");
  });

  test("an event dispatched at the instance runs the page's handler", () => {
    const card = found(win.document.querySelector("#card"), "#card");
    card.dispatchEvent(new win.CustomEvent("picked", { detail: { value: 40 } }));
    expect(shown()).toBe("40");
    expect(rendered()).toBe("40");
  });
});
