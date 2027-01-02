/**
 * The canvas frame is sized to `#jx-canvas-root`'s `scrollHeight`. No test DOM lays out, so the one
 * rule that makes that number honest is held here: a child's margin must not collapse out of the
 * root, or a component of one heading gets a frame that cuts the heading off.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("canvas.html", () => {
  test("the canvas root contains its children's margins", () => {
    const html = readFileSync(resolve(import.meta.dir, "../canvas.html"), "utf8");
    const rule = /#jx-canvas-root \{[^}]*\}/.exec(html)?.[0];
    expect(rule).toContain("display: flow-root;");
  });
});
