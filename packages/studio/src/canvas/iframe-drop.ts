/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * In-iframe drop math (Phase 4c). Runs INSIDE the canvas iframe, in the iframe's own realm/coords.
 *
 * Split for testability: - {@link resolveDropTarget} is the thin DOM adapter (point hit-test →
 * nearest `data-jx-path`); it is CDP-ONLY because happy-dom's `elementFromPoint` returns null (no
 * layout), so it carries no branching logic worth unit-proving against a fake. -
 * {@link computeDropInstruction} is PURE: it reads element rects through {@link rectOf} (stubbable)
 * and the iframe's shadow doc, and resolves the structural placement. It ports the legacy
 * `getCanvasDropResult`/`nearestChildEdge` math (canvas-dnd.ts) against IFRAME-realm geometry, and
 * reproduces the EXACT `[...parentPath, "children", index]` targetPath shape so the parent's
 * realm-agnostic `applyDropInstruction` resolves the same parent/index.
 *
 * The drop is computed FRESH in the iframe's `drop` handler from the live DOM — a `dragOver`
 * preview is display-only and never the source of truth (patch-mid-drag safety).
 */

import { STAMPED_SELECTOR, parseJxPath, serializeJxPath, stampedPathOf } from "./path-mapping";
import { nearestStampedEl, repeaterRect } from "./iframe-rows";
import { displayTagName, isNonNullObject, isNumber } from "@jxsuite/schema/guards";
import { rectOf, elementAtPoint } from "../utils/geometry";
import { getNodeAtPath, isAncestor, pathsEqual } from "../state";
import type { DragSrcKind, DropPreview } from "./iframe-protocol";
import type { JxMutableNode } from "@jxsuite/schema/types";
import type { JxPath } from "../state";

/**
 * Void (self-closing) HTML tags that cannot accept children — a leaf for drop purposes. COPIED from
 * the store's `VOID_ELEMENTS` literal so this module stays dependency-light (the iframe bundle must
 * not pull in the store). Keep in sync with store.ts:VOID_ELEMENTS.
 */
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/**
 * Phrasing content (HTML's content model) that is NOT also an embedded or interactive block an
 * author drops as its own block: text-level elements. Only these may land inside a paragraph. An
 * image, a video and a component are phrasing by the letter of HTML, but a card dragged from the
 * Site panel onto a paragraph means "put it here", not "glue it into this sentence": in Markdown
 * the latter serialises as an inline directive or image stuck to the text.
 */
const TEXT_LEVEL_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "cite",
  "code",
  "data",
  "del",
  "dfn",
  "em",
  "i",
  "ins",
  "kbd",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
  "wbr",
]);

/** Elements whose content model is phrasing only: a block dropped inside one breaks it. */
const PHRASING_HOSTS = new Set([
  ...TEXT_LEVEL_TAGS,
  "button",
  "dt",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "label",
  "legend",
  "p",
  "pre",
  "summary",
]);

/**
 * Whether an element of this tag can hold no block: text and text-level elements take only
 * text-level content, and a void element takes nothing.
 */
export function takesNoBlock(tag: string): boolean {
  const lower = tag.toLowerCase();
  return PHRASING_HOSTS.has(lower) || VOID_TAGS.has(lower);
}

/** A node's tag, lower-cased, `div` when it names none. */
function tagOf(node: JxMutableNode | null | undefined): string {
  return (displayTagName(node?.tagName) || "div").toLowerCase();
}

/** Whether the dragged thing is text-level content, which may be placed inside a paragraph. */
function isTextLevelSource(src: DragSrcKind, shadowDoc: JxMutableNode): boolean {
  const tag = src.type === "block" ? (src.tag ?? "") : tagOf(getNodeAtPath(shadowDoc, src.path));
  return TEXT_LEVEL_TAGS.has(tag.toLowerCase());
}

/**
 * The outermost phrasing host at or above `el` (the paragraph around a `<strong>`), or null when
 * `el` is in none. A block is placed beside that host, never inside it.
 */
function phrasingHostOf(el: HTMLElement, shadowDoc: JxMutableNode): HTMLElement | null {
  let host: HTMLElement | null = null;
  let current: HTMLElement | null = el;
  while (current) {
    const path = parseJxPath(stampedPathOf(current) ?? "[]");
    if (path.length === 0) {
      break;
    }
    if (PHRASING_HOSTS.has(tagOf(getNodeAtPath(shadowDoc, path)))) {
      host = current;
    }
    current = nearestStampedEl(current.parentElement);
  }
  return host;
}

/**
 * The sibling slot a new `tag` element goes after when it cannot go inside the node at `path`: the
 * outermost phrasing host at or above it (a paragraph takes only text-level content), or a void
 * element, which takes nothing. Null when it can go inside. The rule a drop applies, for insertion
 * that has no pointer to aim with.
 *
 * A repeater's template and a `$switch` case have no siblings, so the slot is that of the nearest
 * ancestor in a child list: the list or the switch itself. An empty path means there is none, and
 * the element cannot be placed.
 */
export function insertBesidePath(
  doc: JxMutableNode,
  path: JxPath,
  tag: string,
  holdsNothing?: (node: JxMutableNode | null | undefined) => boolean,
): JxPath | null {
  let blocked: JxPath | null = null;
  if (!TEXT_LEVEL_TAGS.has(tag.toLowerCase())) {
    /* Every prefix, not every second one: a template adds a single "map" segment to a path. */
    for (let end = 1; end <= path.length && !blocked; end += 1) {
      const prefix = path.slice(0, end);
      if (PHRASING_HOSTS.has(tagOf(getNodeAtPath(doc, prefix)))) {
        blocked = prefix;
      }
    }
  }
  /* The outermost one, since nothing at or under it is drawn. It wins over a phrasing host only
     when it is the outer of the two. */
  for (let end = 1; end <= path.length; end += 1) {
    if (holdsNothing?.(getNodeAtPath(doc, path.slice(0, end)))) {
      blocked = !blocked || end < blocked.length ? path.slice(0, end) : blocked;
      break;
    }
  }
  if (!blocked && path.length > 0 && VOID_TAGS.has(tagOf(getNodeAtPath(doc, path)))) {
    blocked = path;
  }
  while (blocked && blocked.length > 0 && !isNumber(blocked.at(-1))) {
    blocked = blocked.slice(0, -1);
  }
  return blocked;
}

/**
 * Point hit-test in iframe-viewport coords (`x`,`y`): the topmost element, then walk to the nearest
 * ancestor drawn for a document node, in the active row of a repeater or an echo row alike: a drop
 * is aimed at a document node, and every row draws the same ones. CDP-ONLY — happy-dom's
 * `elementFromPoint` returns null (no layout), so this thin adapter is exercised under a real
 * browser, not a unit test.
 */
export function resolveDropTarget(x: number, y: number, doc: Document): HTMLElement | null {
  const hit = elementAtPoint(x, y, doc);
  return nearestStampedEl(hit);
}

/**
 * The drop for a cursor over blank canvas: a point under no addressable node and outside a layout's
 * chrome.
 *
 * **The canvas around the content is part of the page** (§5.3). A short page fills the top of a
 * frame whose remainder is the body, or the unstamped layout node its blocks are drawn into, and
 * that blank space is exactly where an author drags a new block. The drop goes to the nearest edge
 * of the page's own top-level blocks, so below the content it lands after the last one. Layout
 * chrome (`data-jx-layout-region`, the site header and footer a page is drawn inside) is not the
 * page, so a drop over it resolves to nothing, as a click there edits nothing.
 *
 * Two shapes reach here. Without a layout the root is an element (`data-jx-path="[]"`) and the root
 * branch of {@link computeDropInstruction} already answers. Inside a layout the page root has no
 * element of its own (its children are drawn into the layout's slot), so its blocks are found by
 * their stamped paths, and each keeps its own path as the target, which a text child of the root
 * would otherwise shift.
 */
export function resolveBlankCanvasDrop(
  x: number,
  y: number,
  doc: Document,
  shadowDoc: JxMutableNode,
  src: DragSrcKind,
): DropPreview | null {
  const hit = elementAtPoint(x, y, doc);
  if (!hit || nearestStampedEl(hit) || hit.closest("[data-jx-layout-region]")) {
    return null;
  }
  const root = doc.querySelector<HTMLElement>(`[data-jx-path="${serializeJxPath([])}"]`);
  if (root) {
    return computeDropInstruction(root, y, shadowDoc, src);
  }
  const blocks = [...doc.querySelectorAll<HTMLElement>(STAMPED_SELECTOR)].filter(
    (el) => parseJxPath(stampedPathOf(el) ?? "[]").length === 2,
  );
  const [first, ...rest] = blocks;
  if (!first) {
    return canDrop(src, [])
      ? { edge: "inside", instruction: "make-child", referenceRect: rectFor(hit), targetPath: [] }
      : null;
  }
  return nearestBlockEdge(first, rest, y, src);
}

/** How far `cursorY` is from `block`, and whether its bottom edge is the nearer one. */
function blockEdge(block: HTMLElement, cursorY: number) {
  const rect = rectFor(block);
  const above = Math.abs(cursorY - rect.y);
  const below = Math.abs(cursorY - (rect.y + rect.height));
  return { below: below <= above, block, distance: Math.min(above, below) };
}

/**
 * {@link nearestChildEdge} over blocks that carry their own paths, for a root with no element. The
 * first block is passed apart from the rest because an empty page is the caller's to answer.
 */
function nearestBlockEdge(
  first: HTMLElement,
  rest: readonly HTMLElement[],
  cursorY: number,
  src: DragSrcKind,
): DropPreview | null {
  let best = blockEdge(first, cursorY);
  for (const block of rest) {
    const edge = blockEdge(block, cursorY);
    if (edge.distance < best.distance) {
      best = edge;
    }
  }
  const targetPath = parseJxPath(stampedPathOf(best.block) ?? "[]");
  if (!canDrop(src, targetPath)) {
    return null;
  }
  return best.below
    ? {
        edge: "bottom",
        instruction: "reorder-below",
        referenceRect: rectFor(best.block),
        targetPath,
      }
    : { edge: "top", instruction: "reorder-above", referenceRect: rectFor(best.block), targetPath };
}

/**
 * Compute the structural drop placement for a cursor over `targetEl`, PURE against iframe-realm
 * rects.
 *
 * `cursorY` is in iframe-viewport coords (same space as {@link rectOf}); `shadowDoc` is the
 * iframe's non-reactive shadow doc (path coordinate space); `src` is the realm-agnostic drag
 * source.
 *
 * Branching (ported from canvas-dnd.ts getCanvasDropResult/nearestChildEdge):
 *
 * - Root (path.length===0) with element children → nearest child edge (reorder-above/below that
 *   child).
 * - Leaf (void tag, or no element children) → relY<0.5 above (edge top) else below (edge bottom).
 * - Container → relY<0.25 above, >0.75 below, else make-child (edge inside). Returns null when the
 *   drop is disallowed (a tree-node onto its own ancestor or itself).
 * - A repeater row's ROOT: above and below mean beside the REPEATER, in its parent, since a
 *   template has one root and nothing can be its sibling (studio.md §4.5). The reference is the box
 *   of the whole list. Inside is still inside the template.
 */
export function computeDropInstruction(
  targetEl: HTMLElement,
  cursorY: number,
  shadowDoc: JxMutableNode,
  src: DragSrcKind,
): DropPreview | null {
  const serialized = stampedPathOf(targetEl);
  if (serialized == null) {
    return null;
  }
  const targetPath = parseJxPath(serialized);

  // Root: pick the nearest child edge among the element's element children.
  if (targetPath.length === 0) {
    const children = [...targetEl.children];
    if (children.length === 0) {
      return canDrop(src, targetPath)
        ? {
            edge: "inside",
            instruction: "make-child",
            referenceRect: rectFor(targetEl),
            targetPath,
          }
        : null;
    }
    return nearestChildEdge(children, cursorY, targetPath, src);
  }

  if (!canDrop(src, targetPath)) {
    return null;
  }

  /* A block over a paragraph (or anything inside one) lands above or below the paragraph: a
     component or an image nested in a `<p>` is serialised glued to its text. */
  const host = isTextLevelSource(src, shadowDoc) ? null : phrasingHostOf(targetEl, shadowDoc);
  if (host) {
    const hostPath = parseJxPath(stampedPathOf(host) ?? "[]");
    if (!canDrop(src, hostPath)) {
      return null;
    }
    const hostRect = rectFor(host);
    const hostRelY = hostRect.height === 0 ? 0 : (cursorY - hostRect.y) / hostRect.height;
    return hostRelY < 0.5
      ? { edge: "top", instruction: "reorder-above", referenceRect: hostRect, targetPath: hostPath }
      : {
          edge: "bottom",
          instruction: "reorder-below",
          referenceRect: hostRect,
          targetPath: hostPath,
        };
  }

  const node = getNodeAtPath(shadowDoc, targetPath);
  const tag = (displayTagName(node?.tagName) || "div").toLowerCase();
  const hasElementChildren =
    Array.isArray(node?.children) && node.children.some((c) => isNonNullObject(c));
  const isLeaf = VOID_TAGS.has(tag) || !hasElementChildren;

  const rect = rectFor(targetEl);
  const relY = rect.height === 0 ? 0 : (cursorY - rect.y) / rect.height;

  if (targetPath.at(-1) === "map" && targetEl.dataset.jxRow !== undefined) {
    const upper = relY < (isLeaf ? 0.5 : 0.25);
    const lower = relY > 0.75 || (isLeaf && !upper);
    return rowRootDrop(targetEl, targetPath, upper ? "top" : lower ? "bottom" : "inside", src);
  }

  if (isLeaf) {
    return relY < 0.5
      ? { edge: "top", instruction: "reorder-above", referenceRect: rect, targetPath }
      : { edge: "bottom", instruction: "reorder-below", referenceRect: rect, targetPath };
  }
  if (relY < 0.25) {
    return { edge: "top", instruction: "reorder-above", referenceRect: rect, targetPath };
  }
  if (relY > 0.75) {
    return { edge: "bottom", instruction: "reorder-below", referenceRect: rect, targetPath };
  }
  return { edge: "inside", instruction: "make-child", referenceRect: rect, targetPath };
}

/**
 * The drop for a cursor over a repeater row's root, given the band of the row the cursor is in.
 *
 * The upper and lower bands place the dragged node before or after the repeater itself, whichever
 * row was aimed at, and the indicator is drawn on the whole list. A repeater that is the whole of
 * its parent's `children` has no sibling slot, so there only the middle band answers.
 */
function rowRootDrop(
  rowEl: HTMLElement,
  rowPath: JxPath,
  edge: DropPreview["edge"],
  src: DragSrcKind,
): DropPreview | null {
  const repeater = rowPath.slice(0, -1);
  const rect = rectFor(rowEl);
  if (edge === "inside") {
    return { edge, instruction: "make-child", referenceRect: rect, targetPath: rowPath };
  }
  // `[…, "children", i]` is a slot among siblings; a bare `[…, "children"]` is the whole list.
  if (!isNumber(repeater.at(-1)) || !canDrop(src, repeater)) {
    return null;
  }
  const list = repeaterRect(rowEl.parentElement ?? rowEl, repeater, () => true).rect ?? rect;
  return edge === "top"
    ? { edge, instruction: "reorder-above", referenceRect: list, targetPath: repeater }
    : { edge: "bottom", instruction: "reorder-below", referenceRect: list, targetPath: repeater };
}

/**
 * Resolve the nearest child-edge drop among `children` (ports nearestChildEdge, canvas-dnd.ts). The
 * resulting `targetPath` is `[...parentPath, "children", closestIdx]` so the parent's
 * parentElementPath(slice(0,-2)) / childIndex(at(-1)) read the same parent + index.
 */
function nearestChildEdge(
  children: Element[],
  cursorY: number,
  parentPath: JxPath,
  src: DragSrcKind,
): DropPreview | null {
  let closestDist = Infinity;
  let instruction: "reorder-above" | "reorder-below" = "reorder-below";
  let closestIdx = children.length - 1;

  for (let i = 0; i < children.length; i++) {
    const rect = rectFor(children[i]!);
    const topDist = Math.abs(cursorY - rect.y);
    const bottomDist = Math.abs(cursorY - (rect.y + rect.height));
    if (topDist < closestDist) {
      closestDist = topDist;
      instruction = "reorder-above";
      closestIdx = i;
    }
    if (bottomDist < closestDist) {
      closestDist = bottomDist;
      instruction = "reorder-below";
      closestIdx = i;
    }
  }

  const childPath: JxPath = [...parentPath, "children", closestIdx];
  if (!canDrop(src, childPath)) {
    return null;
  }
  return {
    edge: instruction === "reorder-above" ? "top" : "bottom",
    instruction,
    referenceRect: rectFor(children[closestIdx]!),
    targetPath: childPath,
  };
}

/** A tree-node may not drop onto its own subtree (ancestor-or-self); a block may always drop. */
function canDrop(src: DragSrcKind, targetPath: JxPath): boolean {
  if (src.type !== "tree-node") {
    return true;
  }
  const srcPath = src.path;
  if (pathsEqual(srcPath, targetPath)) {
    return false;
  }
  return !isAncestor(srcPath, targetPath);
}

/** Read an element's iframe-viewport rect as a {@link DropPreview} `referenceRect`. */
export function rectFor(el: Element): DropPreview["referenceRect"] {
  const r = rectOf(el);
  return { height: r.height, width: r.width, x: r.x, y: r.y };
}

// ─── Auto-scroll (Phase 4c, commit 6) ──────────────────────────────────────────

/** Edge band height (px from the top/bottom of the viewport) that triggers auto-scroll. */
export const AUTO_SCROLL_BAND = 40;

/** Pixels scrolled per auto-scroll frame. */
export const AUTO_SCROLL_STEP = 12;

/**
 * The auto-scroll direction for a cursor `y` within a viewport of height `viewportH` (PURE).
 * Returns `-1` (scroll up) when the cursor is in the top `band`, `+1` (scroll down) in the bottom
 * `band`, or `0` outside both bands. The iframe's rAF loop multiplies this by
 * {@link AUTO_SCROLL_STEP} and keeps scrolling while it stays non-zero (a stationary edge-hold
 * self-sustains).
 */
export function scrollDirection(y: number, viewportH: number, band = AUTO_SCROLL_BAND): -1 | 0 | 1 {
  if (y < band) {
    return -1;
  }
  if (y > viewportH - band) {
    return 1;
  }
  return 0;
}
