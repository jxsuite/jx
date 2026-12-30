/**
 * Missing-property-render.test.ts — a DOM property bound to a value that is not there, in the
 * interpreter and in both compiled targets.
 *
 * Spec.md §8.1: `null` and `undefined` write nothing, and every renderer ends at the same
 * attribute. The platform's own setters disagree, turning `undefined` into the word "undefined", so
 * each document is rendered three ways and driven from missing to present and back.
 *
 * Happy-dom globals are installed before any module is imported, because lit-html captures
 * `document` at import time.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { JxDocument, JxElement } from "@jxsuite/schema/types";
import { Window } from "happy-dom";
import type { Element, HTMLInputElement, HTMLTextAreaElement } from "happy-dom";
import { compileClient } from "../src/targets/compile-client";
import { compileElement } from "../src/targets/compile-element";

const TMP = resolve(import.meta.dir, "__test-missing-property__");

let win: Window;

const USER = {
  max: 9,
  name: "bea",
  off: false,
  on: true,
  tab: 2,
  url: "/bea",
};

/** One element per kind of property. A template is text (spec.md §5.3), so each reads a `$ref`. */
const elements = (bind: (path: string) => { $ref: string }): JxElement[] =>
  /* SAFETY: the element type spells a numeric property as a number, and spec.md §7.1 lets any
     property be written as the `$ref` it is here. */
  [
    { href: bind("url"), tagName: "a", title: bind("name") },
    {
      maxLength: bind("max"),
      placeholder: bind("name"),
      tabIndex: bind("tab"),
      tagName: "input",
      value: bind("name"),
    },
    { tagName: "textarea", value: bind("name") },
    { disabled: bind("on"), hidden: bind("off"), tagName: "button", value: bind("name") },
    { htmlFor: bind("name"), tagName: "label" },
    { tagName: "input", type: "checkbox", value: bind("name") },
  ] as JxElement[];

const ref = (path: string) => ({ $ref: `#/state/user/${path}` });
const rowRef = (path: string) => ({ $ref: `$map/item/user/${path}` });

const doc = (tagName: string): JxDocument => ({
  children: [
    { children: elements(ref), className: "refs", tagName: "div" },
    {
      children: [
        {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { children: elements(rowRef), tagName: "div" },
        },
      ],
      className: "rows",
      tagName: "div",
    },
    {
      id: "fill",
      onclick: {
        $prototype: "Function",
        body: `state.user = ${JSON.stringify(USER)}; state.rows = [{ user: state.user }]`,
      },
      tagName: "button",
    },
    {
      id: "clear",
      onclick: { $prototype: "Function", body: "state.user = null; state.rows = [{ user: null }]" },
      tagName: "button",
    },
  ],
  state: { rows: [{ user: null }], user: null },
  tagName,
});

const attrsOf = (el: Element): Record<string, string> =>
  Object.fromEntries(
    [...el.attributes]
      .flatMap((a): [string, string][] =>
        a.name.startsWith(":") || a.name.startsWith("data-") ? [] : [[a.name, a.value ?? ""]],
      )
      .toSorted(),
  );

/** What one group shows: its elements' attributes, then the live text of its two controls. */
interface Shown {
  attributes: Record<string, string>[];
  input: string | undefined;
  textarea: string | undefined;
}

/** The `$ref`s into state, then the ones into a row. */
const shown = (host: Element): Shown[] =>
  [".refs", ".rows"].map((selector) => {
    const group = host.querySelector(selector)!;
    const input: HTMLInputElement | null = group.querySelector("input");
    const textarea: HTMLTextAreaElement | null = group.querySelector("textarea");
    return {
      attributes: [...group.querySelectorAll("a, input, textarea, button, label")].map((el) =>
        attrsOf(el),
      ),
      input: input?.value,
      textarea: textarea?.value,
    };
  });

const both = (group: Shown): Shown[] => [group, group];
const MISSING = both({
  attributes: [{}, {}, {}, {}, {}, { type: "checkbox" }],
  input: "",
  textarea: "",
});
const PRESENT = both({
  attributes: [
    { href: "/bea", title: "bea" },
    { maxlength: "9", placeholder: "bea", tabindex: "2" },
    {},
    { disabled: "", value: "bea" },
    { for: "bea" },
    { type: "checkbox", value: "bea" },
  ],
  input: "bea",
  textarea: "bea",
});

const settle = (): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, 20);
  });

async function drive(host: Element): Promise<void> {
  await settle();
  expect(shown(host)).toEqual(MISSING);
  host.querySelector("#fill")!.dispatchEvent(new win.Event("click", { bubbles: true }));
  await settle();
  expect(shown(host)).toEqual(PRESENT);
  host.querySelector("#clear")!.dispatchEvent(new win.Event("click", { bubbles: true }));
  await settle();
  expect(shown(host)).toEqual(MISSING);
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  mkdirSync(TMP, { recursive: true });
  win = new Window({ url: "https://example.test" });
  Object.assign(globalThis, {
    CustomEvent: win.CustomEvent,
    Element: win.Element,
    Event: win.Event,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    customElements: win.customElements,
    document: win.document,
    location: win.location,
    window: win.window,
  });
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("a property bound to a missing value writes nothing (spec.md §8.1)", () => {
  test("in the interpreter", async () => {
    const { buildScope, renderNode } = await import("@jxsuite/runtime");
    const source = doc("main");
    document.body.append(renderNode(source, await buildScope(source)));
    await drive(win.document.body.lastElementChild!);
  });

  test("in a compiled element", async () => {
    const { files } = await compileElement(doc("mp-host"));
    const file = resolve(TMP, "mp-host.js");
    writeFileSync(file, files[0]!.content, "utf8");
    await import(file);
    const host = win.document.createElement("mp-host");
    win.document.body.append(host);
    await drive(host);
  });

  test("in a compiled page", async () => {
    const { files, html } = compileClient(doc("main"), { modulePath: "page.js" });
    const root = win.document.createElement("div");
    root.innerHTML = html.slice(html.indexOf("<body>") + "<body>".length, html.indexOf("</body>"));
    win.document.body.append(root);
    writeFileSync(resolve(TMP, "page.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "page.js"));
    await drive(root);
  });
});
