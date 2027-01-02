/** A component prerendered from a date it does not have writes nothing for it (compiler.md §8.1). */
import { describe, expect, test } from "bun:test";
import { renderStaticNode } from "../src/shared";
import { compileClient } from "../src/targets/compile-client";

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

describe("the words Invalid Date typed by an author", () => {
  test("are written as typed", () => {
    const node = { tagName: "p", textContent: "Invalid Date" };
    expect(renderStaticNode(node, {}, null, null)).toBe("<p>Invalid Date</p>");
    expect(compileClient({ children: [node], tagName: "div" }, { title: "T" }).html).toContain(
      "Invalid Date</p>",
    );
  });
});

describe("a content property bound to a date that cannot be read", () => {
  test("writes nothing", () => {
    const { html } = compileClient(
      { children: [{ tagName: "p", innerText: "${'Invalid Date'}" }], tagName: "div" },
      { title: "T" },
    );
    expect(html).not.toContain("Invalid Date</p>");
  });
});
