/** Tests for src/editor/component-inputs.ts — what a selection reads from its page. */
import { describe, expect, test } from "bun:test";
import { componentInputs } from "../src/editor/component-inputs";

const STATE = {
  "#secret": "x",
  add: { $prototype: "Function", body: "state.count++" },
  count: 1,
  derived: "${state.count + 1}",
  heading: "Brunch",
  items: [{ name: "Soup" }],
  typed: { default: 2, type: "integer" },
};

describe("componentInputs", () => {
  test("carries plain values read by pointer, by template and by a nested instance", () => {
    const node = {
      children: [
        { tagName: "h2", textContent: { $ref: "#/state/heading" } },
        { tagName: "p", textContent: "${state.count} of ${state.typed}" },
        { $props: { list: { $ref: "#/state/items" } }, tagName: "x-list" },
      ],
      tagName: "section",
    };
    expect(componentInputs(node, STATE, false)).toEqual({
      blocked: [],
      carried: ["heading", "count", "typed", "items"],
    });
  });

  test("ignores a name the page does not declare, and prose that mentions state", () => {
    const node = {
      tagName: "p",
      textContent: "state.heading is ${state.other}",
    };
    expect(componentInputs(node, STATE, false)).toEqual({ blocked: [], carried: [] });
  });

  test("refuses functions, computed and private values, and reads inside a handler", () => {
    const node = {
      children: [
        { onclick: { $ref: "#/state/add" }, tagName: "button" },
        { tagName: "p", textContent: "${state.derived}" },
        { tagName: "p", textContent: { $ref: "#/state/#secret" } },
        {
          onclick: { $prototype: "Function", body: "return `${state.heading}`" },
          tagName: "a",
        },
      ],
      tagName: "div",
    };
    expect(componentInputs(node, STATE, false).blocked).toEqual([
      "add",
      "derived",
      "#secret",
      "heading",
    ]);
  });

  test("refuses a read of the repeating list's item, by pointer or by template", () => {
    for (const textContent of [{ $ref: "$map/item/name" }, "${item.name}", "#${index}"]) {
      expect(componentInputs({ tagName: "p", textContent }, STATE, true).blocked).toEqual([
        "the list item",
      ]);
    }
  });

  test("lets a list inside the selection read its own item", () => {
    const node = {
      children: {
        $prototype: "Array",
        items: { $ref: "#/state/items" },
        map: { tagName: "li", textContent: "${item.name}" },
      },
      tagName: "ul",
    };
    expect(componentInputs(node, STATE, true)).toEqual({ blocked: [], carried: ["items"] });
  });
});
