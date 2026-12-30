/**
 * A DOM property bound to a `$ref` that reads nothing (spec.md §8.1): the element is left as if the
 * property had never been set, and not holding the word "undefined" the platform's setter writes.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { describe, expect, test } from "bun:test";
import { reactive } from "@vue/reactivity";
import { renderNode } from "../src/runtime";
import type { JsonObject, JxElement } from "@jxsuite/schema/types";
import type { JxScope } from "../src/types";

try {
  GlobalRegistrator.register();
} catch {
  /* Already registered */
}

/* SAFETY: the element type spells a property by what its setter takes; any of them may be written as
   a `$ref` instead (spec.md §7.1), which is what these definitions do. */
const bound = (def: JsonObject) => def as JxElement;

const V = { $ref: "#/state/v" };

/** Render a definition over one entry, which starts missing. */
function render(def: JsonObject, v: JxScope[string] = null) {
  const scope: JxScope = { v };
  const state: JxScope = reactive(scope);
  const el = renderNode(bound(def), state);
  if (!(el instanceof HTMLElement)) {
    throw new TypeError("expected an element");
  }
  return { el, state };
}

/** A property the element's own type does not name. */
function read(el: HTMLElement, key: string): string | undefined {
  /* SAFETY: every element is an extensible object, and each case reads a key it bound to text. */
  return (el as HTMLElement & Record<string, string | undefined>)[key];
}

describe("a property bound to a missing value", () => {
  for (const missing of [null, undefined]) {
    test(`${missing} writes no attribute, and takes away the one a value wrote`, () => {
      const { el, state } = render({ href: V, tabIndex: V, tagName: "a", title: V }, missing);
      expect(el.getAttributeNames()).toEqual([]);
      state.v = "3";
      expect(el.getAttributeNames().toSorted()).toEqual(["href", "tabindex", "title"]);
      state.v = missing;
      expect(el.getAttributeNames()).toEqual([]);
    });
  }

  test("empties a text field and keeps the starting value the author wrote", () => {
    const { el, state } = render({ attributes: { value: "start" }, tagName: "input", value: V });
    state.v = "typed";
    expect(read(el, "value")).toBe("typed");
    state.v = null;
    expect(read(el, "value")).toBe("");
    expect(el.getAttribute("value")).toBe("start");
  });

  test("takes a checkbox's value attribute away, which its value is", () => {
    const { el, state } = render({ tagName: "input", type: "checkbox", value: V }, "yes");
    expect(el.getAttribute("value")).toBe("yes");
    state.v = null;
    expect(el.hasAttribute("value")).toBe(false);
  });

  test("an empty string is a value, and is written", () => {
    const { el } = render({ tagName: "p", title: V }, "");
    expect(el.getAttribute("title")).toBe("");
  });

  test("an empty string that follows a missing value is written too", () => {
    const { el, state } = render({ href: V, tagName: "a", title: V }, "x");
    state.v = null;
    state.v = "";
    expect([el.getAttribute("href"), el.getAttribute("title")]).toEqual(["", ""]);
  });

  test("empties the text of an element whose `text` is its text", () => {
    for (const tagName of ["a", "option"]) {
      const { el, state } = render({ tagName, text: V }, "old");
      expect(el.textContent).toBe("old");
      state.v = null;
      expect(el.textContent).toBe("");
    }
  });

  test("a boolean property is false", () => {
    const { el, state } = render({ disabled: V, tagName: "button" }, true);
    expect(el.hasAttribute("disabled")).toBe(true);
    state.v = undefined;
    expect(el.hasAttribute("disabled")).toBe(false);
  });

  test("an expando and a custom element's property receive the missing value", () => {
    const plain = render({ note: V, tagName: "div" }, "n");
    const custom = render({ label: V, tagName: "x-missing" }, "n");
    for (const [{ el, state }, key] of [
      [plain, "note"],
      [custom, "label"],
    ] as const) {
      expect(read(el, key)).toBe("n");
      state.v = undefined;
      expect(read(el, key)).toBeUndefined();
    }
  });
});
