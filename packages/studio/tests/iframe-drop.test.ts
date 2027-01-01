/**
 * Tests for src/canvas/iframe-drop.ts — the PURE drop math (computeDropInstruction), and the drop
 * over blank canvas (resolveBlankCanvasDrop), with `elementFromPoint` doubled because happy-dom
 * does no layout. The bare hit-test walk (resolveDropTarget) is exercised under a real browser.
 *
 * Geometry comes from stubRect; the targetPath parity assertion runs the REAL applyDropInstruction
 * against a live tab so the `[...parentPath, "children", idx]` shape is proven to resolve.
 */
import { resetWorkspaceWithTab, stubRect } from "./harness";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { JxMutableNode } from "@jxsuite/schema/types";

// Stylebook is pulled in transitively via panels/dnd (applyDropInstruction); stub it light.
void mock.module("../src/panels/stylebook-panel", () => ({
  renderComponentPreview: async () => document.createElement("div"),
}));

const {
  AUTO_SCROLL_BAND,
  computeDropInstruction,
  resolveBlankCanvasDrop,
  scrollDirection,
  takesNoBlock,
} = await import("../src/canvas/iframe-drop");
const { applyDropInstruction } = await import("../src/panels/dnd");
const { serializeJxPath } = await import("../src/canvas/path-mapping");
const { getNodeAtPath } = await import("../src/state");
const { activeTab, closeAllTabs } = await import("../src/workspace/workspace");

type Path = (string | number)[];

/** A stub element carrying a data-jx-path and a fixed rect. */
function el(path: Path, rect: { top: number; height: number; left?: number; width?: number }) {
  const node = document.createElement("div");
  node.dataset.jxPath = serializeJxPath(path);
  stubRect(node, {
    height: rect.height,
    left: rect.left ?? 0,
    top: rect.top,
    width: rect.width ?? 100,
  });
  return node;
}

const blockSrc = { type: "block" as const };

/** A node's children as the plain array a drop writes into (never the mapped-array repeater form). */
function childArray(node: JxMutableNode): (JxMutableNode | string)[] {
  const { children } = node;
  if (!Array.isArray(children)) {
    throw new TypeError("expected the node's children to be a plain array");
  }
  return children;
}

function makeDoc(): JxMutableNode {
  return {
    children: [
      { children: [{ tagName: "h2", textContent: "title" }], tagName: "section" },
      { tagName: "p", textContent: "para" },
      { tagName: "img" },
    ],
    tagName: "div",
  };
}

beforeEach(() => {
  resetWorkspaceWithTab(makeDoc());
});

afterEach(() => {
  closeAllTabs();
});

describe("takesNoBlock", () => {
  test("text, text-level and void elements take no block; containers and components do", () => {
    expect(["p", "H1", "button", "strong", "img", "input"].map((tag) => takesNoBlock(tag))).toEqual(
      [true, true, true, true, true, true],
    );
    expect(["div", "section", "ul", "my-card"].map((tag) => takesNoBlock(tag))).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("computeDropInstruction — leaf", () => {
  test("relY < 0.5 → reorder-above (edge top)", () => {
    // P (path [children,1]) is a leaf (only textContent). Cursor in the top half.
    const target = el(["children", 1], { height: 50, top: 200 });
    const out = computeDropInstruction(target, 210, makeDoc(), blockSrc);
    expect(out).toEqual({
      edge: "top",
      instruction: "reorder-above",
      referenceRect: { height: 50, width: 100, x: 0, y: 200 },
      targetPath: ["children", 1],
    });
  });

  test("relY >= 0.5 → reorder-below (edge bottom)", () => {
    const target = el(["children", 1], { height: 50, top: 200 });
    const out = computeDropInstruction(target, 240, makeDoc(), blockSrc);
    expect(out?.instruction).toBe("reorder-below");
    expect(out?.edge).toBe("bottom");
  });

  test("a void tag (img) is a leaf even though it has no textContent rule", () => {
    const target = el(["children", 2], { height: 50, top: 250 });
    const out = computeDropInstruction(target, 255, makeDoc(), blockSrc);
    expect(out?.instruction).toBe("reorder-above");
  });
});

describe("computeDropInstruction — container", () => {
  test("relY < 0.25 → reorder-above", () => {
    // Section (path [children,0]) has element children → container.
    const target = el(["children", 0], { height: 100, top: 100 });
    const out = computeDropInstruction(target, 110, makeDoc(), blockSrc);
    expect(out?.instruction).toBe("reorder-above");
    expect(out?.edge).toBe("top");
  });

  test("relY > 0.75 → reorder-below", () => {
    const target = el(["children", 0], { height: 100, top: 100 });
    const out = computeDropInstruction(target, 190, makeDoc(), blockSrc);
    expect(out?.instruction).toBe("reorder-below");
    expect(out?.edge).toBe("bottom");
  });

  test("0.25 <= relY <= 0.75 → make-child (edge inside)", () => {
    const target = el(["children", 0], { height: 100, top: 100 });
    const out = computeDropInstruction(target, 150, makeDoc(), blockSrc);
    expect(out?.instruction).toBe("make-child");
    expect(out?.edge).toBe("inside");
  });

  test("zero-height target does not divide by zero (relY treated as 0 → above)", () => {
    const target = el(["children", 0], { height: 0, top: 100 });
    const out = computeDropInstruction(target, 100, makeDoc(), blockSrc);
    expect(out?.instruction).toBe("reorder-above");
  });
});

describe("computeDropInstruction — root nearestChildEdge", () => {
  test("nearest child edge among element children, with the [...parent, children, idx] shape", () => {
    const root = el([], { height: 300, top: 100 });
    const section = el(["children", 0], { height: 100, top: 100 });
    const p = el(["children", 1], { height: 50, top: 200 });
    const img = el(["children", 2], { height: 50, top: 250 });
    root.append(section, p, img);
    // Cursor near the bottom edge of `p` (bottom=250, y=248) → reorder-below child index 1.
    const out = computeDropInstruction(root, 248, makeDoc(), blockSrc);
    expect(out?.instruction).toBe("reorder-below");
    expect(out?.targetPath).toEqual(["children", 1]);
  });

  test("empty root → make-child of root", () => {
    const root = el([], { height: 100, top: 0 });
    const out = computeDropInstruction(root, 50, makeDoc(), blockSrc);
    expect(out).toEqual({
      edge: "inside",
      instruction: "make-child",
      referenceRect: { height: 100, width: 100, x: 0, y: 0 },
      targetPath: [],
    });
  });
});

describe("computeDropInstruction — a block never lands inside a paragraph", () => {
  /** `<div><p><strong>Mailing Address:</strong> 138 Church Road</p><p>x</p></div>`. */
  function paragraphDoc(): JxMutableNode {
    return {
      children: [
        {
          children: [{ tagName: "strong", textContent: "Mailing Address:" }, " 138 Church Road"],
          tagName: "p",
        },
        { tagName: "p", textContent: "x" },
      ],
      tagName: "div",
    };
  }

  /** The paragraph with its `<strong>` nested inside, as the canvas draws them. */
  function paragraph() {
    const p = el(["children", 0], { height: 40, top: 100 });
    const strong = el(["children", 0, "children", 0], { height: 20, top: 110 });
    p.append(strong);
    return { p, strong };
  }

  test("a component over the middle of a paragraph with element children goes below it", () => {
    const { p } = paragraph();
    const out = computeDropInstruction(p, 125, paragraphDoc(), { tag: "eer-cta", type: "block" });
    expect(out?.instruction).toBe("reorder-below");
    expect(out?.targetPath).toEqual(["children", 0]);
  });

  test("a block over a <strong> inside a paragraph is placed beside the paragraph", () => {
    const { strong } = paragraph();
    const above = computeDropInstruction(strong, 105, paragraphDoc(), {
      tag: "img",
      type: "block",
    });
    expect(above).toMatchObject({ instruction: "reorder-above", targetPath: ["children", 0] });
    expect(above?.referenceRect).toEqual({ height: 40, width: 100, x: 0, y: 100 });
    // An OS file drag names no tag and is placed as a block too.
    const file = computeDropInstruction(strong, 135, paragraphDoc(), { type: "block" });
    expect(file).toMatchObject({ instruction: "reorder-below", targetPath: ["children", 0] });
  });

  test("text-level content still goes inside the paragraph", () => {
    const { strong } = paragraph();
    const out = computeDropInstruction(strong, 112, paragraphDoc(), { tag: "em", type: "block" });
    expect(out?.targetPath).toEqual(["children", 0, "children", 0]);
    const { p } = paragraph();
    const moved = computeDropInstruction(p, 125, paragraphDoc(), {
      path: ["children", 0, "children", 0],
      type: "tree-node",
    });
    expect(moved?.instruction).toBe("make-child");
  });

  test("a moved block keeps out of a paragraph, and a paragraph never lands by its own text", () => {
    const { strong } = paragraph();
    const src = { path: ["children", 1], type: "tree-node" as const };
    const out = computeDropInstruction(strong, 135, paragraphDoc(), src);
    expect(out).toMatchObject({ instruction: "reorder-below", targetPath: ["children", 0] });
    const self = { path: ["children", 0], type: "tree-node" as const };
    expect(computeDropInstruction(strong, 105, paragraphDoc(), self)).toBeNull();
  });
});

describe("computeDropInstruction — canDrop (tree-node)", () => {
  test("dropping a node onto its own descendant returns null", () => {
    // Source = section [children,0]; target = its child h2 [children,0,children,0].
    const target = el(["children", 0, "children", 0], { height: 30, top: 110 });
    const src = { path: ["children", 0], type: "tree-node" as const };
    expect(computeDropInstruction(target, 115, makeDoc(), src)).toBeNull();
  });

  test("dropping a node onto itself returns null", () => {
    const target = el(["children", 1], { height: 50, top: 200 });
    const src = { path: ["children", 1], type: "tree-node" as const };
    expect(computeDropInstruction(target, 210, makeDoc(), src)).toBeNull();
  });

  test("a block source always passes canDrop", () => {
    const target = el(["children", 0, "children", 0], { height: 30, top: 110 });
    expect(computeDropInstruction(target, 115, makeDoc(), blockSrc)).not.toBeNull();
  });
});

describe("targetPath parity through REAL applyDropInstruction", () => {
  test("root nearestChildEdge targetPath inserts a block at the resolved index", () => {
    const root = el([], { height: 300, top: 100 });
    const section = el(["children", 0], { height: 100, top: 100 });
    const p = el(["children", 1], { height: 50, top: 200 });
    const img = el(["children", 2], { height: 50, top: 250 });
    root.append(section, p, img);

    // Cursor at the bottom of `img` (y=300) → reorder-below child index 2.
    const out = computeDropInstruction(root, 300, makeDoc(), blockSrc);
    if (!out) {
      throw new Error("expected a drop preview");
    }
    expect(out.instruction).toBe("reorder-below");
    expect(out.targetPath).toEqual(["children", 2]);

    const fragment: JxMutableNode = { tagName: "hr" };
    applyDropInstruction(
      activeTab.value,
      { type: out.instruction },
      { fragment, type: "block" },
      out.targetPath,
    );

    // Reorder-below idx 2 → inserted at index 3 (end). Doc had 3 children.
    const children = childArray(activeTab.value!.doc.document);
    expect(children.length).toBe(4);
    expect(children[3]).toMatchObject({ tagName: "hr" });
  });

  test("container make-child targetPath appends the block as the last child", () => {
    const target = el(["children", 0], { height: 100, top: 100 });
    const out = computeDropInstruction(target, 150, makeDoc(), blockSrc);
    if (!out) {
      throw new Error("expected a drop preview");
    }
    expect(out.instruction).toBe("make-child");
    expect(out.targetPath).toEqual(["children", 0]);

    const fragment: JxMutableNode = { tagName: "span" };
    applyDropInstruction(
      activeTab.value,
      { type: out.instruction },
      { fragment, type: "block" },
      out.targetPath,
    );

    const section = getNodeAtPath(activeTab.value!.doc.document, ["children", 0]);
    if (!section) {
      throw new Error("the fixture's section is missing");
    }
    const kids = childArray(section);
    // Section had 1 child (h2) → now 2, the span appended last.
    expect(kids.length).toBe(2);
    expect(kids[1]).toMatchObject({ tagName: "span" });
  });
});

describe("resolveBlankCanvasDrop", () => {
  /** A stamped element at `top` with height 40, the way the frame stamps a rendered node. */
  function block(tag: string, path: Path, top: number) {
    const node = document.createElement(tag);
    node.dataset.jxPath = serializeJxPath(path);
    stubRect(node, { height: 40, left: 0, top, width: 100 });
    return node;
  }

  /** A page without a layout: the root is an element, holding a heading at the top. */
  function mountPage() {
    const root = block("main", [], 0);
    const heading = block("h1", ["children", 0], 0);
    root.append(heading);
    document.body.append(root);
    return { heading, root };
  }

  /** A page inside a layout: an unstamped slot host the page's blocks are drawn into, then chrome. */
  function mountLayoutPage(blockCount: number) {
    const host = document.createElement("main");
    host.dataset.jxLayoutPath = serializeJxPath(["children", 1]);
    stubRect(host, { height: 600, left: 0, top: 60, width: 100 });
    for (let index = 0; index < blockCount; index++) {
      host.append(block("p", ["children", index], 60 + index * 50));
    }
    const chrome = document.createElement("footer");
    chrome.dataset.jxLayoutRegion = "";
    const brand = document.createElement("span");
    chrome.append(brand);
    document.body.append(host, chrome);
    return { brand, host };
  }

  /** Answer every `elementFromPoint` with `hit`, as the browser would over that element. */
  function hitting(hit: Element | null) {
    spyOn(document, "elementFromPoint").mockReturnValue(hit);
  }

  const shadow = (): JxMutableNode => ({
    children: [{ tagName: "h1" }, { tagName: "p" }],
    tagName: "main",
  });

  afterEach(() => {
    mock.restore();
    document.body.replaceChildren();
  });

  test("below a short page, the drop lands after its last block", () => {
    mountPage();
    hitting(document.body);
    expect(resolveBlankCanvasDrop(10, 500, document, shadow(), blockSrc)).toMatchObject({
      instruction: "reorder-below",
      targetPath: ["children", 0],
    });
  });

  test("inside a layout, the page's blocks are found by their own paths", () => {
    const { host } = mountLayoutPage(2);
    hitting(host);
    expect(resolveBlankCanvasDrop(10, 500, document, shadow(), blockSrc)).toMatchObject({
      instruction: "reorder-below",
      targetPath: ["children", 1],
    });
    expect(resolveBlankCanvasDrop(10, 61, document, shadow(), blockSrc)).toMatchObject({
      instruction: "reorder-above",
      targetPath: ["children", 0],
    });
  });

  test("an empty page inside a layout takes the drop as the root's first child", () => {
    const { host } = mountLayoutPage(0);
    hitting(host);
    expect(resolveBlankCanvasDrop(10, 300, document, shadow(), blockSrc)).toMatchObject({
      instruction: "make-child",
      targetPath: [],
    });
  });

  test("the root is never dropped into itself, even on an empty page", () => {
    const { host } = mountLayoutPage(0);
    hitting(host);
    const root = { path: [], type: "tree-node" as const };
    expect(resolveBlankCanvasDrop(10, 300, document, shadow(), root)).toBeNull();
  });

  test("layout chrome is not the page, so a drop over it resolves to nothing", () => {
    const { brand } = mountLayoutPage(1);
    hitting(brand);
    expect(resolveBlankCanvasDrop(10, 700, document, shadow(), blockSrc)).toBeNull();
  });

  test("a point over a stamped node is not blank canvas", () => {
    const { heading } = mountPage();
    hitting(heading);
    expect(resolveBlankCanvasDrop(10, 10, document, shadow(), blockSrc)).toBeNull();
  });

  test("a point outside the frame is not blank canvas", () => {
    mountPage();
    hitting(null);
    expect(resolveBlankCanvasDrop(-5, -5, document, shadow(), blockSrc)).toBeNull();
  });

  test("a moved node is not dropped beside itself", () => {
    mountLayoutPage(1);
    hitting(document.body);
    const moving = { path: ["children", 0], type: "tree-node" as const };
    expect(resolveBlankCanvasDrop(10, 500, document, shadow(), moving)).toBeNull();
  });
});

describe("scrollDirection (pure)", () => {
  test("top band → -1 (scroll up)", () => {
    expect(scrollDirection(10, 800, 40)).toBe(-1);
  });
  test("bottom band → +1 (scroll down)", () => {
    expect(scrollDirection(790, 800, 40)).toBe(1);
  });
  test("middle → 0 (no auto-scroll)", () => {
    expect(scrollDirection(400, 800, 40)).toBe(0);
  });
  test("exactly at the band edges is outside the band (boundary)", () => {
    // At y === band it is NOT < band; at y === viewportH - band it is NOT > that → both 0.
    expect(scrollDirection(40, 800, 40)).toBe(0);
    expect(scrollDirection(760, 800, 40)).toBe(0);
  });
  test("defaults to AUTO_SCROLL_BAND when no band passed", () => {
    expect(scrollDirection(AUTO_SCROLL_BAND - 1, 800)).toBe(-1);
  });
});
