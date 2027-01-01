/**
 * An element property written from one whole `${…}` expression keeps the expression's type in the
 * interpreter, as it does in a compiled page: `hidden` given "false" would hide the element.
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

describe("a templated element property", () => {
  test("hidden follows the boolean, not the text of it", () => {
    const items: string[] = [];
    const state = reactive({ items });
    // The document type refuses this spelling for `hidden`, and documents still carry it.
    // SAFETY: a document as it arrives from a file, which the type does not constrain.
    const doc = JSON.parse(
      `{"hidden":"\${state.items.length === 0}","tagName":"div"}`,
    ) as JxDocument;
    const el = render(doc, state);
    expect(el.hidden).toBe(true);
    state.items.push("a");
    expect(el.hidden).toBe(false);
  });

  test("text around an expression is still a string, and a number is written as text", () => {
    const state = reactive({ n: 0 });
    const el = render(
      { tagName: "div", textContent: "${state.n}", title: "${state.n} left" },
      state,
    );
    expect(el.textContent).toBe("0");
    expect(el.title).toBe("0 left");
  });
});
