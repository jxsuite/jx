/**
 * Prop-forwarding.test.ts — pins the one-way forwarding contract of spec.md §13.3 in the
 * interpreter: a bound prop flows parent to child, a child's write stays in the child, objects are
 * shared, and a child answers its parent with an event.
 */

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { describe, expect, test } from "bun:test";
import { effect, reactive } from "@vue/reactivity";
import { defineElement, renderNode as _renderNode } from "../src/runtime";
import type { JxDocument } from "@jxsuite/schema/types";

try {
  GlobalRegistrator.register();
} catch {
  /* Already registered */
}

function renderNode(...args: Parameters<typeof _renderNode>): HTMLElement {
  const node = _renderNode(...args);
  if (!(node instanceof HTMLElement)) {
    throw new TypeError("renderNode returned a Text node for an element definition");
  }
  return node;
}

const wait = (ms = 0) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

/** The parent scopes these cases render against. */
interface ParentState {
  n?: number;
  items?: number[];
  bump?: (state: { n: number }) => void;
}

/** Render `instance` against `parent`, attached so the child connects. */
async function mount(def: JxDocument, instance: JxDocument, parent: ParentState) {
  await defineElement(def);
  const el = renderNode(instance, parent);
  document.body.append(el);
  await wait();
  return el;
}

describe("one-way prop forwarding (spec.md §13.3)", () => {
  test("a child's write to a primitive prop stays in the child until the parent's value changes", async () => {
    const parent = reactive({ n: 1 });
    const el = await mount(
      { children: ["${state.count}"], state: { count: 0 }, tagName: "pf-prim" },
      { $props: { count: { $ref: "#/state/n" } }, tagName: "pf-prim" },
      parent,
    );
    expect(el.textContent).toBe("1");

    Object.assign(el, { count: 5 });
    await wait();
    expect(el.textContent).toBe("5");
    expect(parent.n).toBe(1);

    parent.n = 2;
    await wait();
    expect(el.textContent).toBe("2");
    el.remove();
  });

  const itemsChild = (handler: string): JxDocument => ({
    children: [
      { id: "len", tagName: "span", textContent: "${state.items.length}" },
      { id: "go", onclick: { $ref: "#/state/go" }, tagName: "button" },
    ],
    state: { go: { $prototype: "Function", body: handler }, items: [] },
    tagName: `pf-obj-${handler.includes("push") ? "push" : "assign"}`,
  });

  test("an object prop is one object in both scopes", async () => {
    const parent = reactive({ items: [1] });
    const seen: number[] = [];
    const stop = effect(() => {
      seen.push(parent.items.length);
    });
    const el = await mount(
      itemsChild("state.items.push(2)"),
      { $props: { items: { $ref: "#/state/items" } }, tagName: "pf-obj-push" },
      parent,
    );
    el.querySelector("button")?.click();
    await wait();
    expect(seen.at(-1)).toBe(2);

    parent.items.push(3);
    await wait();
    expect(el.querySelector("#len")?.textContent).toBe("3");
    stop();
    el.remove();
  });

  test("assigning a new object in the child leaves the parent's in place", async () => {
    const parent = reactive({ items: [1, 2] });
    const el = await mount(
      itemsChild("state.items = []"),
      { $props: { items: { $ref: "#/state/items" } }, tagName: "pf-obj-assign" },
      parent,
    );
    el.querySelector("button")?.click();
    await wait();
    expect(el.querySelector("#len")?.textContent).toBe("0");
    expect(parent.items.length).toBe(2);
    el.remove();
  });

  test("a function prop runs against the scope of the element that calls it", async () => {
    const parent = reactive({
      bump: (state: { n: number }) => {
        state.n += 1;
      },
      n: 1,
    });
    const el = await mount(
      {
        children: [
          { id: "n", tagName: "span", textContent: "${state.n}" },
          { id: "go", onclick: { $ref: "#/state/onBump" }, tagName: "button" },
        ],
        state: { n: 0, onBump: null },
        tagName: "pf-fn",
      },
      { $props: { onBump: { $ref: "#/state/bump" } }, tagName: "pf-fn" },
      parent,
    );
    el.querySelector("button")?.click();
    await wait();
    expect(parent.n).toBe(1);
    expect(el.querySelector("#n")?.textContent).toBe("1");
    el.remove();
  });

  test("an event dispatched at the host runs the parent's instance handler in the parent's scope", async () => {
    const parent = reactive({ n: 0 });
    const el = await mount(
      {
        onclick: {
          $prototype: "Function",
          body: [{ detail: { $ref: "#/state/count" }, dispatchEvent: "picked" }],
        },
        state: { count: 0 },
        tagName: "pf-event",
      },
      {
        $props: { count: 7 },
        onpicked: {
          $prototype: "Function",
          body: [
            {
              operator: "=",
              target: { $ref: "#/state/n" },
              value: { $ref: "event#/detail" },
            },
          ],
        },
        tagName: "pf-event",
      },
      parent,
    );
    Object.assign(el, { count: 7 });
    el.click();
    await wait();
    expect(parent.n).toBe(7);
    el.remove();
  });
});
