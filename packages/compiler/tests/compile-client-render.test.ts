/**
 * Compile-client-render.test.ts — executes a compiled client island in a DOM.
 *
 * The source-text tests in compile-client-coverage.test.ts pin the `async` wrappers; this one
 * drives the hydrated page to prove a structured handler really waits (spec.md §20.2): the next
 * statement runs only once a thenable `call` settles, while the verbs before it still act.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { compileClient } from "../src/targets/compile-client";

import type { JxDocument } from "@jxsuite/schema/types";

// Under tests/ so `@vue/reactivity` resolves from the workspace's node_modules.
const TMP = resolve(import.meta.dir, "__test-client-render__");

const DOC: JxDocument = {
  children: [
    {
      id: "go",
      onclick: {
        $prototype: "Function",
        body: [
          { preventDefault: true },
          { operator: "call", target: { $ref: "#/state/later" }, value: [3] },
          { operator: "=", target: { $ref: "#/state/status" }, value: "done" },
          { dispatchEvent: "loaded", bubbles: true },
        ],
      },
      tagName: "button",
    },
    { id: "status", tagName: "p", textContent: "${state.status}" },
  ],
  state: {
    later: {
      $prototype: "Function",
      body: [
        { stopPropagation: true },
        { operator: "=", target: { $ref: "#/state/tick" }, value: { $ref: "$args/n" } },
      ],
      parameters: ["n"],
    },
    status: "idle",
    tick: 0,
  },
  tagName: "div",
};

let win: Window;
const errors: unknown[] = [];

beforeAll(async () => {
  rmSync(TMP, { force: true, recursive: true });
  mkdirSync(TMP, { recursive: true });
  const { files, html } = compileClient(DOC, { title: "Island" });
  writeFileSync(resolve(TMP, "app.js"), files[0]!.content, "utf8");

  win = new Window({ url: "https://example.test" });
  Object.assign(globalThis, {
    CustomEvent: win.CustomEvent,
    Element: win.Element,
    Event: win.Event,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    document: win.document,
    window: win.window,
  });
  const body = /<body>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "";
  win.document.body.innerHTML = body;
  process.on("unhandledRejection", (reason) => errors.push(reason));
  await import(resolve(TMP, "app.js"));
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("compiled client island — a suspending structured body", () => {
  test("the verb acts at once, the statements after the call wait, and the dispatch still lands", async () => {
    const heard: string[] = [];
    win.document.addEventListener("loaded", () => heard.push("loaded"));
    const button = win.document.querySelector("#go");
    const click = new win.MouseEvent("click", { bubbles: true, cancelable: true });
    button?.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(win.document.querySelector("#status")?.textContent).toBe("idle");
    expect(heard).toEqual([]);
    await new Promise((r) => {
      setTimeout(r, 20);
    });
    expect(win.document.querySelector("#status")?.textContent).toBe("done");
    expect(heard).toEqual(["loaded"]);
    expect(errors).toEqual([]);
  });
});
