/**
 * A field an entry leaves out reads as an empty tag on the canvas, never as the word "undefined" or
 * "null" (studio.md §4.5).
 */
import "./with-dom.js";
import { describe, expect, test } from "bun:test";
import { renderNode } from "@jxsuite/runtime";
import { prepareForEditMode } from "../src/utils/edit-display";

type Data = Partial<Record<"author", number | null>>;

/** The text the canvas draws for one element's `textContent` against `data`. */
function drawn(textContent: string, data: Data): string | null {
  const doc = prepareForEditMode({ tagName: "p", textContent });
  return renderNode(doc, { data }).textContent;
}

describe("a field with no value on the canvas", () => {
  const cases: [Data][] = [[{}], [{ author: null }]];

  test.each(cases)("is empty, alone and inside a sentence (%j)", (data) => {
    expect(drawn("${state.data.author}", data)).toBe("");
    expect(drawn("By ${state.data.author}.", data)).toBe("By .");
  });

  test("keeps a zero", () => {
    expect(drawn("${state.data.author}", { author: 0 })).toBe("0");
  });
});
