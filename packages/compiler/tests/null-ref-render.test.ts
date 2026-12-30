/**
 * Null-ref-render.test.ts — executes compiled output whose `$ref`s walk through state that has not
 * arrived (spec.md §7.1): a `Request` or a server entry is `null` until it answers.
 *
 * A pointer that matches nothing is `undefined` in the interpreter, so in a compiled module it must
 * not throw: a render effect that throws on its first run leaves the component blank for good. Each
 * fixture binds every read position to one `null` entry, is compiled, imported and driven.
 *
 * Happy-dom globals are installed before any module is imported, because lit-html captures
 * `document` at import time.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { JxDocument, JxElement } from "@jxsuite/schema/types";
import { Window } from "happy-dom";
import type { Element, HTMLElement, HTMLInputElement } from "happy-dom";
import { compileClient } from "../src/targets/compile-client";
import { compileElement } from "../src/targets/compile-element";

const TMP = resolve(import.meta.dir, "__test-null-ref-render__");
const realFetch = globalThis.fetch;

let win: Window;

/** What the search answers with. */
const RESULTS = {
  empty: false,
  items: [
    { full_name: "jx/b", n: 2, owner: { login: "bea" } },
    { full_name: "jx/a", n: 1, owner: null },
  ],
  status: "done",
  title: "Two found",
};

/** Named formulas a list's `filter` and `sort` can read off the late value. */
const ARRANGE = {
  byN: (a: { n: number }, b: { n: number }) => a.n - b.n,
  isFirst: (item: { n: number }) => item.n === 1,
};

const row: JxElement = {
  children: [
    { className: "name", tagName: "b", textContent: { $ref: "$map/item/full_name" } },
    { className: "login", tagName: "i", textContent: { $ref: "$map/item/owner/login" } },
  ],
  tagName: "li",
};

const list = (id: string, extra: JxElement = {}): JxElement => ({
  children: [{ $prototype: "Array", items: { $ref: "#/state/results/items" }, map: row, ...extra }],
  id,
  tagName: "ul",
});

const ARRANGED: JxElement = {
  filter: { $ref: "#/state/results/isFirst" },
  sort: { $ref: "#/state/results/byN" },
};

/** One element per read position, all of them through the entry that starts `null`. */
const positions: JxElement[] = [
  list("plain"),
  list("arranged", ARRANGED),
  list("keyed", { key: { $ref: "$map/item/full_name" } }),
  { id: "text", tagName: "p", textContent: { $ref: "#/state/results/title" } },
  {
    attributes: { "data-status": { $ref: "#/state/results/status" } },
    id: "attr",
    tagName: "p",
  },
  { attributes: { class: { $ref: "#/state/results/status" } }, id: "class", tagName: "p" },
  { id: "idl", tagName: "input", value: { $ref: "#/state/results/title" } },
  {
    $props: { label: { $ref: "#/state/results/title" } },
    id: "props",
    tagName: "nr-child",
  },
  {
    $switch: { $ref: "#/state/results/status" },
    cases: { done: { tagName: "em", textContent: "finished" } },
    id: "switch",
    tagName: "div",
  },
  { id: "condition", tagName: "p", textContent: "${state.condition}" },
];

const CONDITION = {
  $expression: {
    initial: "waiting",
    operator: "?:",
    target: { operator: "===", target: { $ref: "#/state/results/status" }, value: "done" },
    value: "ready",
  },
} as const;

const textOf = (host: Element, selector: string): string | undefined =>
  host.querySelector(selector)?.textContent.trim();

const namesIn = (host: Element, id: string): string[] =>
  [...host.querySelectorAll(`#${id} .name`)].map((el) => el.textContent);

/** Several macrotasks, so a fetch chain and a keyed list's microtask have both settled. */
const settle = (): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, 20);
  });

async function defineElement(doc: JxDocument): Promise<void> {
  const { files } = await compileElement(doc);
  const file = resolve(TMP, `${doc.tagName}.js`);
  writeFileSync(file, files[0]!.content, "utf8");
  await import(file);
}

/** The state entries the fixtures drive. */
interface FixtureState {
  form: { name: string; pick?: (state: FixtureState) => void };
  label: string;
  results:
    | Partial<typeof RESULTS & typeof ARRANGE>
    | { items: ({ full_name: string } | null)[] }
    | null;
  rows: { id: string }[] | null;
}

/** A compiled element with the state its module builds. */
type FixtureElement = HTMLElement & { state: FixtureState };

function isFixture(element: HTMLElement): element is FixtureElement {
  return "state" in element;
}

/** Mount a compiled element and hand back the host with its state. */
function mount(tagName: string): FixtureElement {
  const host = win.document.createElement(tagName);
  win.document.body.append(host);
  if (!isFixture(host)) {
    throw new Error(`Expected <${tagName}> to carry its state`);
  }
  return host;
}

/** Every position of `host` holds nothing, and none of them stopped another from drawing. */
function expectEmpty(host: Element): void {
  for (const id of ["plain", "arranged", "keyed"]) {
    expect(host.querySelector(`#${id}`)?.tagName).toBe("UL");
    expect(namesIn(host, id)).toEqual([]);
  }
  expect(textOf(host, "#text")).toBe("");
  expect(host.querySelector<HTMLElement>("#attr")?.dataset.status).toBeUndefined();
  expect(textOf(host, "#switch")).toBe("");
  expect(textOf(host, "#condition")).toBe("waiting");
}

/** Every position of `host` shows the arrived value. */
function expectFilled(host: Element): void {
  expect(namesIn(host, "plain")).toEqual(["jx/b", "jx/a"]);
  expect(namesIn(host, "arranged")).toEqual(["jx/a"]);
  expect(namesIn(host, "keyed")).toEqual(["jx/b", "jx/a"]);
  // A row whose own path stops at `null` draws nothing there, and the rows around it still draw.
  expect([...host.querySelectorAll("#plain .login")].map((el) => el.textContent)).toEqual([
    "bea",
    "",
  ]);
  expect(textOf(host, "#text")).toBe("Two found");
  expect(host.querySelector<HTMLElement>("#attr")?.dataset.status).toBe("done");
  expect(host.querySelector<HTMLInputElement>("#idl")?.value).toBe("Two found");
  expect(host.querySelector("#class")?.getAttribute("class")).toContain("done");
  expect(host.querySelector("#props")).toHaveProperty("label", "Two found");
  expect(textOf(host, "#switch em")).toBe("finished");
  expect(textOf(host, "#condition")).toBe("ready");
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
  globalThis.fetch = realFetch;
  rmSync(TMP, { force: true, recursive: true });
});

describe("a compiled element reading through state that starts null", () => {
  test("a repeater over a Request's nested array is empty, then fills when it answers", async () => {
    const answer = Promise.withResolvers<Response>();
    globalThis.fetch = Object.assign(() => answer.promise, { preconnect: realFetch.preconnect });
    await defineElement({
      children: [
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/results/items" },
            map: { tagName: "li", textContent: "${item.full_name}" },
          },
          tagName: "ul",
        },
      ],
      state: { results: { $prototype: "Request", url: "https://api.example.com/search" } },
      tagName: "nr-search",
    });
    const host = mount("nr-search");
    await settle();
    expect(host.querySelector("ul")).not.toBeNull();
    expect(host.querySelectorAll("li")).toHaveLength(0);
    answer.resolve(Response.json({ items: RESULTS.items }));
    await settle();
    expect([...host.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["jx/b", "jx/a"]);
    host.remove();
  });

  test("every read position is empty, then shows the value", async () => {
    await defineElement({
      children: positions,
      state: { condition: CONDITION, results: null },
      tagName: "nr-positions",
    });
    const host = mount("nr-positions");
    await settle();
    expectEmpty(host);
    host.state.results = { ...RESULTS, ...ARRANGE };
    await settle();
    expectFilled(host);
    host.state.results = null;
    await settle();
    expectEmpty(host);
    host.remove();
  });

  test("a keyed list whose items go back to null settles instead of re-rendering forever", async () => {
    await defineElement({
      children: [
        {
          children: [
            {
              $prototype: "Array",
              items: { $ref: "#/state/rows" },
              key: { $ref: "$map/item/id" },
              map: { tagName: "li", textContent: { $ref: "$map/item/id" } },
            },
          ],
          tagName: "ul",
        },
        { tagName: "p", textContent: "${state.label}" },
      ],
      state: { label: "", rows: null },
      tagName: "nr-keyed-null",
    });
    const host = mount("nr-keyed-null");
    // A re-render while the list is still null handed the directive a new empty array each time.
    host.state.label = "again";
    await settle();
    expect(textOf(host, "p")).toBe("again");
    host.state.rows = [{ id: "a" }];
    await settle();
    expect(textOf(host, "li")).toBe("a");
    host.state.rows = null;
    await settle();
    expect(host.querySelectorAll("li")).toHaveLength(0);
    host.remove();
  });

  test("a root attribute bound through null is absent, then written", async () => {
    await defineElement({
      attributes: { "data-status": { $ref: "#/state/results/status" } },
      children: [{ tagName: "p", textContent: "body" }],
      state: { results: null },
      tagName: "nr-host",
    });
    const host = mount("nr-host");
    expect(host.dataset.status).toBeUndefined();
    expect(textOf(host, "p")).toBe("body");
    host.state.results = RESULTS;
    expect(host.dataset.status).toBe("done");
    host.remove();
  });

  test("a null row draws nothing and leaves the rows around it", async () => {
    await defineElement({
      children: [list("rows")],
      state: { results: null },
      tagName: "nr-null-row",
    });
    const host = mount("nr-null-row");
    host.state.results = { items: [null, { full_name: "jx/a" }] };
    expect(namesIn(host, "rows")).toEqual(["", "jx/a"]);
    host.remove();
  });
});

describe("a compiled element's writes and calls keep the plain accessor", () => {
  test("a nested assignment and a nested handler still run", async () => {
    await defineElement({
      children: [
        {
          id: "set",
          onclick: {
            $prototype: "Function",
            body: [
              { operator: "=", target: { $ref: "#/state/form/name" }, value: "Ada" },
              {
                operator: "=",
                target: { $ref: "#/state/form/upper" },
                value: {
                  operator: "call",
                  target: { $ref: "#/state/shout" },
                  value: [{ $ref: "#/state/form/name" }],
                },
              },
            ],
          },
          tagName: "button",
        },
        { id: "nested", onclick: { $ref: "#/state/form/pick" }, tagName: "button" },
        { id: "out", tagName: "p", textContent: "${state.form.name}/${state.form.upper}" },
      ],
      state: {
        form: { name: "", upper: "" },
        shout: {
          $expression: { operator: "+", target: { $ref: "$args/word" }, value: "!" },
          parameters: ["word"],
        },
      },
      tagName: "nr-writes",
    });
    const host = mount("nr-writes");
    host.querySelector("#set")?.dispatchEvent(new win.Event("click"));
    await settle();
    expect(textOf(host, "#out")).toBe("Ada/Ada!");
    host.state.form.pick = (state) => {
      state.form.name = "picked";
    };
    host.querySelector("#nested")?.dispatchEvent(new win.Event("click"));
    await settle();
    expect(textOf(host, "#out")).toBe("picked/Ada!");
    host.remove();
  });
});

describe("a compiled page reading through state that starts null", () => {
  test("every read position is empty, then shows the value", async () => {
    Object.assign(win, { nrResults: { ...RESULTS, ...ARRANGE } });
    const { files, html } = compileClient(
      {
        children: [
          ...positions,
          { id: "global", tagName: "p", textContent: { $ref: "window#/nrResults/title" } },
          { id: "miss", tagName: "p", textContent: { $ref: "window#/nrMissing/title" } },
          {
            id: "fill",
            onclick: { $prototype: "Function", body: "state.results = window.nrResults" },
            tagName: "button",
          },
        ],
        state: { condition: CONDITION, results: null },
        tagName: "main",
      },
      { modulePath: "page.js" },
    );
    const root = win.document.createElement("div");
    root.innerHTML = html.slice(html.indexOf("<body>") + "<body>".length, html.indexOf("</body>"));
    win.document.body.append(root);
    writeFileSync(resolve(TMP, "page.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "page.js"));
    await settle();
    expectEmpty(root);
    expect(textOf(root, "#global")).toBe("Two found");
    expect(textOf(root, "#miss")).toBe("");
    root.querySelector("#fill")?.dispatchEvent(new win.Event("click", { bubbles: true }));
    await settle();
    expectFilled(root);
    root.remove();
  });
});
