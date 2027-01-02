/** A component prerendered from a date it does not have writes nothing for it (compiler.md §8.1). */
import { describe, expect, test } from "bun:test";
import { renderStaticNode } from "../src/shared";

describe("renderStaticNode on a date that cannot be read", () => {
  test.each([
    [
      "textContent",
      { tagName: "time", textContent: "${new Date(state.date).toLocaleDateString()}" },
    ],
    ["a text child", { children: ["${new Date(state.date)}"], tagName: "time" }],
  ])("%s writes nothing", (_name, node) => {
    expect(renderStaticNode(node, { date: "never" }, null, null)).toBe("<time></time>");
  });
});
