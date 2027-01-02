import { describe, expect, test } from "bun:test";

import { compileClient } from "../src/targets/compile-client.ts";

describe("a page whose state nothing reads", () => {
  test("ships no module, and no runtime for one", () => {
    const { html, files } = compileClient(
      {
        state: { year: 2027, label: "${state.year} ©" },
        tagName: "div",
        children: [{ tagName: "p", textContent: "Hello" }],
      },
      { dropInertModule: true },
    );
    expect(files).toEqual([]);
    expect(html).not.toContain('<script type="module"');
    expect(html).toContain("<p>Hello</p>");
  });

  test("keeps its module when a binding reads it", () => {
    const { html, files } = compileClient(
      {
        state: { count: 0 },
        tagName: "div",
        children: [{ tagName: "p", textContent: "${state.count}" }],
      },
      { dropInertModule: true },
    );
    expect(files).toHaveLength(1);
    expect(html).toContain('<script type="module"');
  });

  test("keeps its module when a handler runs", () => {
    const { files } = compileClient(
      {
        state: { count: 0, add: { $prototype: "Function", body: "state.count += 1;" } },
        tagName: "div",
        children: [{ tagName: "button", onclick: { $ref: "#/state/add" }, textContent: "Add" }],
      },
      { dropInertModule: true },
    );
    expect(files).toHaveLength(1);
  });
});
