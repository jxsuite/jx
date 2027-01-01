import "./with-dom.js";
import { afterEach, describe, expect, test } from "bun:test";
import {
  activeBlockAt,
  adjacentBlock,
  blocksInOrder,
  blockTextLength,
  domPositionAt,
  elementForPath,
  isAtBlockEnd,
  isAtBlockStart,
  offsetOf,
  samePath,
  toDocPos,
  toDomPosition,
} from "../src/canvas/iframe-position";
import type { DomPosition, EditablePredicate } from "../src/canvas/iframe-position";
import { describeNode } from "@jxsuite/test-support/inspect-dom";

// These are pure DOM traversals with no layout reads, so happy-dom exercises them faithfully — in
// Contrast to caret-from-point and line geometry, which are Chromium-only and verified via CDP.

/** The editable set used by most tests: the text blocks a caret may live in. */
const EDITABLE: EditablePredicate = (el) =>
  ["h1", "h2", "li", "p", "td"].includes(el.tagName.toLowerCase());

/** Build a container holding `html`, appended to the body so `contains`/`querySelector` behave. */
function mount(html: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  return container;
}

/** The first `<tag>` in a fixture; a fixture without one fails here rather than downstream. */
function one<K extends keyof HTMLElementTagNameMap>(
  root: ParentNode,
  tag: K,
): HTMLElementTagNameMap[K] {
  const el = root.querySelector(tag);
  if (el === null) {
    throw new Error(`fixture has no <${tag}>`);
  }
  return el;
}

/** A position with its node as its identity, so two compare without deep-comparing DOM nodes. */
function described(position: DomPosition | null): { node: string; offset: number } | null {
  return position === null ? null : { node: describeNode(position.node), offset: position.offset };
}

/** The text node a fixture puts at `node`; markup there instead fails the test. */
function textOf(node: Node | null): Text {
  if (!(node instanceof Text)) {
    throw new TypeError("expected a text node");
  }
  return node;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("activeBlockAt", () => {
  test("finds the block from a text node inside nested inline markup", () => {
    const c = mount(`<p data-jx-path='["children",0]'>a<strong>bc</strong>d</p>`);
    const bold = one(c, "strong");
    const found = activeBlockAt(bold.firstChild, EDITABLE);
    expect(found?.path).toEqual(["children", 0]);
    expect(found?.el.tagName).toBe("P");
  });

  test("returns the element itself when it is already the block", () => {
    const c = mount(`<p data-jx-path='["children",0]'>hi</p>`);
    expect(activeBlockAt(c.querySelector("p"), EDITABLE)?.path).toEqual(["children", 0]);
  });

  test("skips stamped ancestors that are not editable blocks", () => {
    // The <div> carries a path but is not a text block; the walk must continue past it and, finding
    // No editable block, report none.
    const c = mount(`<div data-jx-path='["children",0]'><span>x</span></div>`);
    expect(activeBlockAt(c.querySelector("span"), EDITABLE)).toBeNull();
  });

  test("finds the NEAREST editable block when blocks nest (a loose list item's paragraph)", () => {
    // A loose markdown list renders <li><p>…</p></li>; both are editable, and the caret belongs to
    // The inner one.
    const c = mount(
      `<li data-jx-path='["children",0]'><p data-jx-path='["children",0,"children",0]'>x</p></li>`,
    );
    const para = one(c, "p");
    expect(activeBlockAt(para.firstChild, EDITABLE)?.path).toEqual(["children", 0, "children", 0]);
  });

  test("returns null for null and for detached chrome", () => {
    expect(activeBlockAt(null, EDITABLE)).toBeNull();
    expect(activeBlockAt(document.createElement("aside"), EDITABLE)).toBeNull();
  });

  test("STOPS at a component island instead of activating the page block around it", () => {
    // The load-bearing guard: without it a caret inside a component instance would walk out to the
    // Enclosing <li> and typing would replace the whole instance with the typed text.
    const c = mount(
      `<li data-jx-path='["children",0]'><x-card contenteditable="false"><h3>Inside</h3></x-card></li>`,
    );
    const h3 = one(c, "h3");
    expect(activeBlockAt(h3.firstChild, EDITABLE)).toBeNull();
  });

  test("stops at an unstamped custom element too (belt and braces)", () => {
    const c = mount(`<li data-jx-path='["children",0]'><x-card><h3>Inside</h3></x-card></li>`);
    const h3 = one(c, "h3");
    expect(activeBlockAt(h3.firstChild, EDITABLE)).toBeNull();
  });

  test("a component opened as its own document is NOT a barrier — its subtree is the document", () => {
    const c = mount(
      `<x-card data-jx-definition-root=""><p data-jx-path='["children",0]'>Body</p></x-card>`,
    );
    const para = one(c, "p");
    expect(activeBlockAt(para.firstChild, EDITABLE)?.path).toEqual(["children", 0]);
  });
});

describe("elementForPath", () => {
  test("round-trips a stamped path", () => {
    const c = mount(`<p data-jx-path='["children",2]'>x</p>`);
    expect(elementForPath(c, ["children", 2])?.textContent).toBe("x");
  });

  test("returns null for a path that is not rendered", () => {
    const c = mount(`<p data-jx-path='["children",0]'>x</p>`);
    expect(elementForPath(c, ["children", 99])).toBeNull();
  });

  test("distinguishes string-vs-number segments (map vs children)", () => {
    const c = mount(
      `<p data-jx-path='["children",0,"map",0]'>mapped</p><p data-jx-path='["children",0,"children",0]'>plain</p>`,
    );
    expect(elementForPath(c, ["children", 0, "map", 0])?.textContent).toBe("mapped");
    expect(elementForPath(c, ["children", 0, "children", 0])?.textContent).toBe("plain");
  });
});

describe("offsetOf / domPositionAt round-trip", () => {
  test("offset is measured in rendered characters, ignoring inline nesting", () => {
    const c = mount(`<p data-jx-path='["children",0]'>a<strong>bc</strong>d</p>`);
    const p = one(c, "p");
    expect(blockTextLength(p)).toBe(4);

    const bold = one(p, "strong");
    // Between "b" and "c" inside the bold run = character offset 2.
    expect(offsetOf(p, textOf(bold.firstChild), 1)).toBe(2);
    // End of the trailing text node = 4.
    expect(offsetOf(p, textOf(p.lastChild), 1)).toBe(4);
  });

  test("every offset round-trips back to an equivalent DOM position", () => {
    const c = mount(`<p data-jx-path='["children",0]'>a<strong>bc</strong>d</p>`);
    const p = one(c, "p");
    for (let i = 0; i <= 4; i++) {
      const dom = domPositionAt(p, i);
      expect(offsetOf(p, dom.node, dom.offset)).toBe(i);
    }
  });

  test("element-anchored positions resolve by the same rule as text-anchored ones", () => {
    const c = mount(`<p data-jx-path='["children",0]'>ab<br>cd</p>`);
    const p = one(c, "p");
    // Caret "at child index 2" — immediately after the <br>, which contributes no characters.
    expect(offsetOf(p, p, 2)).toBe(2);
  });

  test("offsets clamp into range instead of throwing", () => {
    const c = mount(`<p data-jx-path='["children",0]'>abc</p>`);
    const p = one(c, "p");
    const text = textOf(p.firstChild);
    expect(described(domPositionAt(p, 99))).toEqual(described({ node: text, offset: 3 }));
    expect(described(domPositionAt(p, -5))).toEqual(described({ node: text, offset: 0 }));
  });

  test("an empty block resolves to the element itself", () => {
    const c = mount(`<p data-jx-path='["children",0]'></p>`);
    const p = one(c, "p");
    expect(blockTextLength(p)).toBe(0);
    expect(described(domPositionAt(p, 0))).toEqual(described({ node: p, offset: 0 }));
  });

  test("offsetOf returns null for a node outside the block", () => {
    const c = mount(`<p data-jx-path='["children",0]'>a</p><p data-jx-path='["children",1]'>b</p>`);
    const [first, second] = [...c.querySelectorAll("p")];
    expect(offsetOf(first!, textOf(second!.firstChild), 0)).toBeNull();
  });

  test("offsetOf returns null for an offset past the node's length", () => {
    const c = mount(`<p data-jx-path='["children",0]'>ab</p>`);
    const p = one(c, "p");
    expect(offsetOf(p, textOf(p.firstChild), 99)).toBeNull();
  });
});

describe("toDocPos / toDomPosition", () => {
  test("a DOM caret converts to document coordinates and back", () => {
    const c = mount(`<p data-jx-path='["children",1]'>hello <em>world</em></p>`);
    const em = one(c, "em");

    const pos = toDocPos(em.firstChild, 2, EDITABLE);
    expect(pos).toEqual({ offset: 8, path: ["children", 1] });

    const back = toDomPosition(c, pos!);
    expect(back!.node.textContent).toBe("world");
    expect(back!.offset).toBe(2);
  });

  test("a position in a non-editable island does not resolve", () => {
    const c = mount(`<div data-jx-path='["children",0]'><span>inside</span></div>`);
    expect(toDocPos(c.querySelector("span")!.firstChild, 1, EDITABLE)).toBeNull();
  });

  test("toDocPos returns null for a null node", () => {
    expect(toDocPos(null, 0, EDITABLE)).toBeNull();
  });

  test("toDomPosition returns null when the path no longer renders", () => {
    const c = mount(`<p data-jx-path='["children",0]'>x</p>`);
    expect(toDomPosition(c, { offset: 0, path: ["children", 7] })).toBeNull();
  });

  test("a stale offset CLAMPS rather than dropping the caret", () => {
    // A remote edit shortened the block while the caret sat past the new end — the caret must land
    // At the new end, not be discarded (that would kick the user out of the block mid-collab).
    const c = mount(`<p data-jx-path='["children",0]'>hi</p>`);
    const back = toDomPosition(c, { offset: 40, path: ["children", 0] });
    expect(described(back)).toEqual(described({ node: one(c, "p").firstChild!, offset: 2 }));
  });
});

describe("boundary predicates", () => {
  test("isAtBlockStart is true only at offset 0", () => {
    expect(isAtBlockStart({ offset: 0, path: [] })).toBe(true);
    expect(isAtBlockStart({ offset: 1, path: [] })).toBe(false);
  });

  test("isAtBlockEnd compares against the block's live text length", () => {
    const c = mount(`<p data-jx-path='["children",0]'>abc</p>`);
    const p = one(c, "p");
    expect(isAtBlockEnd(p, { offset: 3, path: ["children", 0] })).toBe(true);
    expect(isAtBlockEnd(p, { offset: 2, path: ["children", 0] })).toBe(false);
  });

  test("an empty block is simultaneously at its start and its end", () => {
    const c = mount(`<p data-jx-path='["children",0]'></p>`);
    const p = one(c, "p");
    const pos = { offset: 0, path: ["children", 0] };
    expect(isAtBlockStart(pos)).toBe(true);
    expect(isAtBlockEnd(p, pos)).toBe(true);
  });

  test("samePath compares paths structurally, not by reference", () => {
    expect(
      samePath({ offset: 0, path: ["children", 1] }, { offset: 9, path: ["children", 1] }),
    ).toBe(true);
    expect(
      samePath({ offset: 0, path: ["children", 1] }, { offset: 0, path: ["children", 2] }),
    ).toBe(false);
    // "map" and "children" segments must never collide.
    expect(
      samePath(
        { offset: 0, path: ["children", 0, "map", 0] },
        { offset: 0, path: ["children", 0, "children", 0] },
      ),
    ).toBe(false);
  });
});

describe("document-order block navigation", () => {
  test("lists blocks in rendered order, across nesting", () => {
    const c = mount(
      `<p data-jx-path='["children",0]'>one</p>` +
        `<ul data-jx-path='["children",1]'>` +
        `<li data-jx-path='["children",1,"children",0]'>a</li>` +
        `<li data-jx-path='["children",1,"children",1]'>b</li>` +
        `</ul>` +
        `<p data-jx-path='["children",2]'>two</p>`,
    );
    // The <ul> is not an editable block, so it is not a caret stop — its items are.
    expect(blocksInOrder(c, EDITABLE).map((el) => el.textContent)).toEqual([
      "one",
      "a",
      "b",
      "two",
    ]);
  });

  test("excludes blocks sealed inside a component island", () => {
    const c = mount(
      `<p data-jx-path='["children",0]'>page</p>` +
        `<x-card data-jx-path='["children",1]' contenteditable="false">` +
        `<p data-jx-path='["children",0,"children",0]'>internal</p></x-card>`,
    );
    expect(blocksInOrder(c, EDITABLE).map((el) => el.textContent)).toEqual(["page"]);
  });

  test("includes the page's own content held in a component's slot", () => {
    const c = mount(
      `<x-prose data-jx-path='["children",0]' contenteditable="false">` +
        `<x-shell><p data-jx-path='["children",0,"children",0]'>first</p></x-shell>` +
        `<p data-jx-path='["children",0,"children",1]'>second</p></x-prose>`,
    );
    expect(adjacentBlock(c, ["children", 0, "children", 1], -1, EDITABLE)?.path).toEqual([
      "children",
      0,
      "children",
      0,
    ]);
  });

  test("finds the previous and next block", () => {
    const c = mount(
      `<p data-jx-path='["children",0]'>one</p><p data-jx-path='["children",1]'>two</p>`,
    );
    expect(adjacentBlock(c, ["children", 1], -1, EDITABLE)?.path).toEqual(["children", 0]);
    expect(adjacentBlock(c, ["children", 0], 1, EDITABLE)?.path).toEqual(["children", 1]);
  });

  test("crosses a container boundary — a paragraph's neighbour can be a list item", () => {
    // The case a naive index-1 lookup gets wrong: the block before this paragraph is the LAST
    // Item of the list above it, not the list.
    const c = mount(
      `<ul data-jx-path='["children",0]'>` +
        `<li data-jx-path='["children",0,"children",0]'>a</li>` +
        `<li data-jx-path='["children",0,"children",1]'>b</li></ul>` +
        `<p data-jx-path='["children",1]'>after</p>`,
    );
    expect(adjacentBlock(c, ["children", 1], -1, EDITABLE)?.path).toEqual([
      "children",
      0,
      "children",
      1,
    ]);
  });

  test("returns null at the ends of the document", () => {
    const c = mount(
      `<p data-jx-path='["children",0]'>one</p><p data-jx-path='["children",1]'>two</p>`,
    );
    expect(adjacentBlock(c, ["children", 0], -1, EDITABLE)).toBeNull();
    expect(adjacentBlock(c, ["children", 1], 1, EDITABLE)).toBeNull();
  });

  test("returns null for a path that is not a rendered block", () => {
    const c = mount(`<p data-jx-path='["children",0]'>one</p>`);
    expect(adjacentBlock(c, ["children", 7], -1, EDITABLE)).toBeNull();
  });
});

// ─── Chips: one unit, as long as the expression it stands for ──────────────────────────────────

describe("a chip counts as its expression", () => {
  /**
   * `By ` + a chip for `${state.name}` showing "Ada" + ` on ` + a chip for `${d}` showing a long
   * date.
   */
  const BOUND =
    `<p data-jx-path='["children",0]'>By <data data-jx-tag="\${state.name}" contenteditable="false">Ada</data>` +
    ` on <data data-jx-tag="\${d}" contenteditable="false">the first of March</data></p>`;
  const NAME = "${state.name}".length;

  test("the block is as long as its stored text, not as what it shows", () => {
    const p = one(mount(BOUND), "p");
    expect(p.textContent).toBe("By Ada on the first of March");
    expect(blockTextLength(p)).toBe("By ${state.name} on ${d}".length);
  });

  test("an offset counts each chip before it whole", () => {
    const p = one(mount(BOUND), "p");
    const [lead, first, middle, second] = p.childNodes;
    expect(offsetOf(p, lead!, 3)).toBe(3);
    expect(offsetOf(p, middle!, 0)).toBe(3 + NAME);
    expect(offsetOf(p, middle!, 4)).toBe(3 + NAME + 4);
    // Element-anchored: before and after each chip.
    expect(offsetOf(p, p, 1)).toBe(3);
    expect(offsetOf(p, p, 2)).toBe(3 + NAME);
    expect(offsetOf(p, p, 4)).toBe(blockTextLength(p));
    // A position inside a chip is its start at its very beginning, else its end.
    expect(offsetOf(p, first!.firstChild!, 0)).toBe(3);
    expect(offsetOf(p, first!.firstChild!, 2)).toBe(3 + NAME);
    expect(offsetOf(p, first!, 1)).toBe(3 + NAME);
    expect(offsetOf(p, second!, 0)).toBe(3 + NAME + 4);
  });

  test("a stale offset past the end of its node is no position", () => {
    const p = one(mount(BOUND), "p");
    expect(offsetOf(p, p.firstChild!, 99)).toBeNull();
    expect(offsetOf(p, p, 9)).toBeNull();
    expect(offsetOf(p, p, -1)).toBeNull();
  });

  test("a position inside nested markup inside a chip is still the chip's", () => {
    const p = one(
      mount(
        `<p data-jx-path='[]'>a<data data-jx-tag="\${list}" contenteditable="false"><b>one</b><b>two</b></data></p>`,
      ),
      "p",
    );
    const [one_, two] = p.querySelectorAll("b");
    expect(offsetOf(p, one_!.firstChild!, 0)).toBe(1);
    expect(offsetOf(p, two!.firstChild!, 0)).toBe(1 + "${list}".length);
  });

  test("an offset resolves to text beside a chip, never into it", () => {
    const p = one(mount(BOUND), "p");
    const [lead, , middle] = p.childNodes;
    // The end of the text before the chip, and the start of the text after it.
    expect(described(domPositionAt(p, 3))).toEqual({ node: describeNode(lead!), offset: 3 });
    expect(described(domPositionAt(p, 3 + NAME))).toEqual({
      node: describeNode(middle!),
      offset: 0,
    });
    // Inside the chip is just after it.
    expect(described(domPositionAt(p, 5))).toEqual({ node: describeNode(middle!), offset: 0 });
    // The block's end is after its last chip, which no text follows.
    const end = domPositionAt(p, blockTextLength(p));
    expect(end.node).toBe(p);
    expect(end.offset).toBe(4);
  });

  test("a chip that starts or fills its block gives element positions", () => {
    const p = one(
      mount(`<p data-jx-path='[]'><data data-jx-tag="\${a}" contenteditable="false">A</data></p>`),
      "p",
    );
    const start = domPositionAt(p, 0);
    expect([start.node === p, start.offset]).toEqual([true, 0]);
    const end = domPositionAt(p, 4);
    expect([end.node === p, end.offset]).toEqual([true, 1]);
    const inside = domPositionAt(p, 2);
    expect([inside.node === p, inside.offset]).toEqual([true, 1]);
  });

  test("offsets and positions invert each other across chips", () => {
    const p = one(mount(BOUND), "p");
    for (const offset of [0, 1, 3, 3 + NAME, 3 + NAME + 2, 3 + NAME + 4, blockTextLength(p)]) {
      const position = domPositionAt(p, offset);
      expect(offsetOf(p, position.node, position.offset)).toBe(offset);
    }
  });
});
