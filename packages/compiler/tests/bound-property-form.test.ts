/** Which part of a lit template a `$ref`-bound property becomes (spec.md §8.1, compiler.md §4.3). */
import { describe, expect, test } from "bun:test";
import type { JxElement } from "@jxsuite/schema/types";
import { litBoundProperty } from "../src/shared";

const CASES: [label: string, def: JxElement, key: string, expected: string][] = [
  ["a reflected property", { tagName: "a" }, "href", 'href="${v ?? nothing}"'],
  ["one with another name", { tagName: "label" }, "htmlFor", 'for="${v ?? nothing}"'],
  ["an element with no tag", {}, "title", 'title="${v ?? nothing}"'],
  ["a text field's value", { tagName: "input" }, "value", '.value="${v ?? ""}"'],
  ["a textarea's value", { tagName: "textarea" }, "value", '.value="${v ?? ""}"'],
  ["a radio's", { tagName: "input", type: "radio" }, "value", 'value="${v ?? nothing}"'],
  [
    "a type written as an attribute",
    { attributes: { type: "hidden" }, tagName: "input" },
    "value",
    'value="${v ?? nothing}"',
  ],
  ["one `attributes` also names", { attributes: { title: "t" } }, "title", '.title="${v ?? ""}"'],
  ["a boolean", { tagName: "button" }, "disabled", '.disabled="${v}"'],
  ["a property with no row", { tagName: "video" }, "srcObject", '.srcObject="${v}"'],
  ["a custom element's prop", { tagName: "x-a" }, "title", '.title="${v}"'],
];

describe("litBoundProperty", () => {
  for (const [label, def, key, expected] of CASES) {
    test(label, () => {
      expect(litBoundProperty(def, key, "v")).toBe(expected);
    });
  }
});
