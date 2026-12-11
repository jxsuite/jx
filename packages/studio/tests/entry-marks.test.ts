/**
 * Which places of a collection page draw a field of the entry (canvas/entry-marks.ts, studio.md
 * §22.5), and the marks the canvas edits them by.
 */
import "./with-dom.js";
import { describe, expect, test } from "bun:test";
import { markEntryFields, queriedFields } from "../src/canvas/entry-marks";
import type { JxMutableNode } from "@jxsuite/schema/types";

const OPTIONS = {
  fields: { order: 3, sizes: "6x8", title: "Mini" },
  imageFields: new Set(["image"]),
  root: "entry",
};

/** `node` as the walk leaves it, in a page already marked as template. */
function marked(node: JxMutableNode): JxMutableNode {
  const doc: JxMutableNode = {
    $__layout: { file: "pages/x.json", path: [] },
    children: [node],
    tagName: "div",
  };
  markEntryFields(doc, OPTIONS);
  return node;
}

const FIELD = "data-jx-entry-field";
const PROPS = "data-jx-entry-props";
const MEDIA = "data-jx-entry-media";

describe("text", () => {
  test("one whole field is typed in place, and an empty fallback does not change that", () => {
    for (const textContent of ["${state.entry.data.title}", '${state.entry.data.title ?? ""}']) {
      expect(marked({ tagName: "h1", textContent }).attributes?.[FIELD]).toBe("title");
    }
  });

  test("words around fields leave one span per field to type in", () => {
    const node = marked({
      tagName: "p",
      textContent: "Sizes ${state.entry.data.sizes} for ${state.entry.data.title}.",
    });
    expect(node.textContent).toBeUndefined();
    expect(node.children).toEqual([
      "Sizes ",
      expect.objectContaining({ attributes: { [FIELD]: "sizes" }, tagName: "span" }),
      " for ",
      expect.objectContaining({ attributes: { [FIELD]: "title" }, tagName: "span" }),
      ".",
    ]);
  });

  test("computed text, a number and an escape are left as they were", () => {
    for (const textContent of [
      "${state.entry.data.order}",
      "${'$' + state.entry.data.title}",
      "From ${state.other.title}",
      "\\n ${state.entry.data.title}",
      "plain",
    ]) {
      const node = marked({ tagName: "p", textContent });
      expect(node.textContent).toBe(textContent);
      expect(node.attributes?.[FIELD]).toBeUndefined();
    }
  });
});

describe("component props and pictures", () => {
  test("a prop drawn from a field is named with the words around it", () => {
    const node = marked({
      $props: {
        heading: "${state.entry.data.title} Features",
        intro: "static",
        name: { $ref: "#/state/entry/data/title" },
      },
      tagName: "x-heading",
    });
    expect(node.attributes?.[PROPS]).toBe("heading|title||%20Features&name|title||");
  });

  test("a picture field is marked on whatever draws it", () => {
    const instance = marked({ $props: { image: "${state.entry.data.image}" }, tagName: "x-hero" });
    expect(instance.attributes?.[MEDIA]).toBe("image");
    expect(instance.attributes?.[PROPS]).toBeUndefined();
    const img = marked({ attributes: { src: "${state.entry.data.image}" }, tagName: "img" });
    expect(img.attributes?.[MEDIA]).toBe("image");
  });
});

describe("a list the entry holds", () => {
  test("names each row's values by their place, and marks the row as template", () => {
    const map: JxMutableNode = {
      children: [{ tagName: "p", textContent: "${$map.item.value}" }],
      $props: { label: "${$map.item.label}" },
      tagName: "x-row",
    };
    marked({
      children: { $prototype: "Array", items: { $ref: "#/state/entry/data/specs" }, map },
      tagName: "div",
    });
    expect(map.attributes?.[PROPS]).toBe("label|specs.${$map.index}.label||");
    /* SAFETY: the walk replaced this row's text with an array of members. */
    expect((map.children as JxMutableNode[])[0]!.attributes?.[FIELD]).toBe(
      "specs.${$map.index}.value",
    );
    expect(map.$__layout).toEqual({ file: "pages/x.json", path: [] });
  });

  test("reads a list written as a template, with its empty fallback", () => {
    // Parsed, as a converted page is read: the document type does not name a template `items`.
    const page = marked(
      JSON.parse(`{ "tagName": "ul", "children": [{ "$prototype": "Array",
        "items": "\${state.entry.data.specs ?? []}",
        "map": { "tagName": "li", "textContent": "\${$map.item.value}" } }] }`),
    );
    expect(JSON.stringify(page)).toContain('"data-jx-entry-field":"specs.${$map.index}.value"');
  });

  test("a list written out in the page is not the entry's", () => {
    const map: JxMutableNode = { tagName: "li", textContent: "${$map.item.value}" };
    marked({ children: [{ $prototype: "Array", items: [1, 2], map }], tagName: "ul" });
    expect(map.attributes).toBeUndefined();
  });

  test("the rows of a collection are not the entry's fields", () => {
    const map: JxMutableNode = { tagName: "p", textContent: "${$map.item.title}" };
    marked({
      children: [{ $prototype: "Array", items: { $ref: "#/state/related" }, map }],
      tagName: "div",
    });
    expect(map.attributes).toBeUndefined();
  });
});

describe("queriedFields", () => {
  test("names the entry fields the page's queries read", () => {
    const doc: JxMutableNode = {
      state: {
        related: {
          $prototype: "ContentCollection",
          filter: [{ field: "style", value: { $ref: "#/state/entry/data/style" } }],
        },
      },
      tagName: "div",
    };
    expect(queriedFields(doc, "entry")).toEqual(new Set(["style"]));
  });
});
