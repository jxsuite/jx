/**
 * Row-attributes-render.test.ts — executes the attributes of a list's rows in both compiled
 * targets.
 *
 * Every renderer applies spec.md §8.3 identically: a value that resolves to nothing takes the
 * attribute off, and a boolean is presence or text by its attribute's family. A row's root element
 * is an element like any other, so the rule holds for it and for what is inside it.
 *
 * Happy-dom globals are installed before any module is imported, because lit-html captures
 * `document` at import time.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { JxDocument, JxElement } from "@jxsuite/schema/types";
import { Window } from "happy-dom";
import type { Element } from "happy-dom";
import { compileClient } from "../src/targets/compile-client";
import { compileElement } from "../src/targets/compile-element";

const TMP = resolve(import.meta.dir, "__test-row-attributes__");

let win: Window;

/** One attribute of each family and each spelling, bound to the row. */
const attributes: NonNullable<JxElement["attributes"]> = {
  "aria-current": "${$map.item.current}",
  "aria-hidden": { $ref: "$map/item/off" },
  "data-braces": "${$map.item.id} files {new}",
  "data-mixed": "row ${$map.item.id}",
  "data-note": { $ref: "$map/item/note" },
  draggable: false,
  hidden: { $ref: "$map/item/off" },
  inert: "${$map.item.off}",
  itemscope: true,
  title: { $ref: "$map/item/owner/name" },
};

const ROWS = [
  { current: "page", id: "full", note: "", off: true, owner: { name: "bea" } },
  { id: "bare", off: false, owner: null },
];

const doc = (tagName: string): JxDocument => ({
  children: [
    {
      children: [
        {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { attributes, children: [{ attributes, tagName: "b" }], tagName: "li" },
        },
      ],
      tagName: "ul",
    },
  ],
  state: { rows: ROWS },
  tagName,
});

/** The attributes an element holds, by name. */
const attrsOf = (el: Element): Record<string, string> =>
  Object.fromEntries(
    [...el.attributes].map((a): [string, string] => [a.name, a.value ?? ""]).toSorted(),
  );

const FULL = {
  "aria-current": "page",
  "aria-hidden": "true",
  "data-braces": "full files {new}",
  "data-mixed": "row full",
  "data-note": "",
  draggable: "false",
  hidden: "",
  inert: "",
  itemscope: "",
  title: "bea",
};
const BARE = {
  "aria-hidden": "false",
  "data-braces": "bare files {new}",
  "data-mixed": "row bare",
  draggable: "false",
  itemscope: "",
};

const settle = (): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, 20);
  });

function expectRows(host: Element): void {
  const rows = [...host.querySelectorAll("li")];
  expect(rows.map((li) => attrsOf(li))).toEqual([FULL, BARE]);
  expect(rows.map((li) => attrsOf(li.querySelector("b")!))).toEqual([FULL, BARE]);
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
    window: win.window,
  });
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("a row's attributes follow spec.md §8.3", () => {
  test("in a compiled element", async () => {
    const { files } = await compileElement(doc("ra-rows"));
    const file = resolve(TMP, "ra-rows.js");
    writeFileSync(file, files[0]!.content, "utf8");
    await import(file);
    const host = win.document.createElement("ra-rows");
    win.document.body.append(host);
    await settle();
    expectRows(host);
  });

  test("in a compiled page", async () => {
    const { files, html } = compileClient(doc("main"), { modulePath: "page.js" });
    const root = win.document.createElement("div");
    root.innerHTML = html.slice(html.indexOf("<body>") + "<body>".length, html.indexOf("</body>"));
    win.document.body.append(root);
    writeFileSync(resolve(TMP, "page.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "page.js"));
    await settle();
    expectRows(root);
  });
});
