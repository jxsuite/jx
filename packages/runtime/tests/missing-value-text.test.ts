/**
 * A value that is not there writes nothing in the interpreter, as on a built page (compiler.md
 * §8.1), so the canvas and Open in Browser never show "undefined" or "null" for a field an entry
 * leaves out.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { describe, expect, test } from "bun:test";
import { reactive } from "@vue/reactivity";
import type { JxDocument } from "@jxsuite/schema/types";
import { renderNode } from "../src/runtime";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register();
}

/** The one element `doc` renders against `state`. */
function render(doc: JxDocument, state: Parameters<typeof renderNode>[1]): HTMLElement {
  const node = renderNode(doc, state);
  if (!(node instanceof HTMLElement)) {
    throw new TypeError("expected an element");
  }
  return node;
}

interface Data {
  author?: string | null | undefined;
}

describe("a text child with no value", () => {
  test.each([[undefined], [null]])("writes nothing for %p, then its value", (value) => {
    const data: Data = { author: value };
    const state = reactive({ data });
    const el = render({ children: ["${state.data.author}"], tagName: "p" }, state);
    expect(el.textContent).toBe("");
    state.data.author = "Ada";
    expect(el.textContent).toBe("Ada");
  });

  test("keeps zero and false, and reads as written with text around it", () => {
    const state = reactive({ n: 0, on: false });
    const children = ["${state.n}", " ", "${state.on}", " ${state.gone} left"];
    const el = render({ children, tagName: "p" }, state);
    expect(el.textContent).toBe("0 false undefined left");
  });
});

describe("an element property with no value", () => {
  test.each([
    ["img", "src"],
    ["a", "href"],
  ])("leaves %s without %s", (tagName, key) => {
    const data: Data = {};
    const el = render({ [key]: "${state.data.author}", tagName }, reactive({ data }));
    expect(el.hasAttribute(key)).toBe(false);
  });
});
