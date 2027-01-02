/** Tests for src/editor/component-inputs.ts — what a selection reads from its page. */
import { describe, expect, test } from "bun:test";
import { componentInputs } from "../src/editor/component-inputs";
import type { JsonValue } from "@jxsuite/schema/types";

const STATE = {
  "#secret": "x",
  add: { $prototype: "Function", body: "state.count++" },
  count: 1,
  derived: "${state.count + 1}",
  heading: "Brunch",
  items: [{ name: "Soup" }],
  typed: { default: 2, type: "integer" },
};

function inputs(node: JsonValue, inRepeater = false) {
  return componentInputs(node, { inherited: new Set(["money"]), inRepeater, state: STATE });
}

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
    expect(inputs(node)).toEqual({
      blocked: [],
      carried: ["heading", "count", "typed", "items"],
    });
  });

  test("needs nothing for prose, a project formula or the selection's own names", () => {
    const node = {
      children: [
        { tagName: "p", textContent: "state.heading costs ${state.money(2)}" },
        { state: { open: false }, tagName: "p", textContent: "${state.open}" },
        { $label: "a", tagName: "p", textContent: { $ref: "$label" } },
        { tagName: "p", textContent: { $ref: "window#/location/href" } },
      ],
      tagName: "div",
    };
    expect(inputs(node)).toEqual({ blocked: [], carried: [] });
  });

  test("reads every spelling of a state read", () => {
    const node = {
      children: [
        { tagName: "p", textContent: { $ref: "heading" } },
        { tagName: "p", textContent: { $ref: "parent#/count" } },
        { tagName: "p", textContent: "${state?.typed}" },
        { tagName: "p", textContent: "${[{ a: 1 }].length + state['items'].length}" },
      ],
      tagName: "div",
    };
    expect(inputs(node)).toEqual({ blocked: [], carried: ["heading", "count", "typed", "items"] });
  });

  test("refuses project, site and page values, and an ancestor's local", () => {
    const node = {
      children: [
        { tagName: "p", textContent: { $ref: "#/state/siteName" } },
        { tagName: "p", textContent: "${$page.title}" },
        { tagName: "p", textContent: { $ref: "$label" } },
      ],
      tagName: "div",
    };
    expect(inputs(node).blocked).toEqual(["siteName", "$page", "$label"]);
  });

  test("refuses a handler that reads the page in code or from a file", () => {
    const node = {
      children: [
        { onclick: { $prototype: "Function", body: "state.count++" }, tagName: "button" },
        { onclick: { $prototype: "Function", $src: "./go.js" }, tagName: "button" },
      ],
      tagName: "div",
    };
    expect(inputs(node).blocked).toEqual(["count", "a handler kept in another file"]);
  });

  test("reads a body written as a list of lines", () => {
    const node = {
      onclick: { $prototype: "Function", body: ["const n = 1;", "state.count += n;"] },
      tagName: "button",
    };
    expect(inputs(node).blocked).toEqual(["count"]);
  });

  test("treats a setting named like a handler as a setting, and quoted words as words", () => {
    const node = {
      $props: { online: { $ref: "#/state/count" } },
      tagName: "x-flag",
      textContent: "${state.count === 1 ? 'item' : 'items'}",
    };
    expect(inputs(node, true)).toEqual({ blocked: [], carried: ["count"] });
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
    expect(inputs(node).blocked).toEqual(["add", "derived", "#secret", "heading"]);
  });

  test("refuses a read of the repeating list's item, by pointer or by template", () => {
    for (const textContent of [{ $ref: "$map/item/name" }, "${item.name}", "#${index}"]) {
      expect(inputs({ tagName: "p", textContent }, true).blocked).toEqual(["the list item"]);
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
    expect(inputs(node, true)).toEqual({ blocked: [], carried: ["items"] });
  });
});
