/// <reference lib="dom" />
/**
 * The rich paste a text caret makes: the formatting a copy carries, kept inside the paragraph.
 *
 * A paste into a paragraph keeps as much rich text as the document allows. Bold, italic,
 * strikethrough, code and links come through as the elements they were copied as, and the
 * attributes a paragraph may hold (a `style`, a `class`, a link's `title`) are kept with them.
 * Plain text pastes as plain text. A `Ctrl+Shift+V` (`⌘⇧V` on macOS) paste is that plain paste: the
 * browser offers the copy as `text/plain` alone, and there is nothing here to keep.
 *
 * What a paragraph may hold depends on the document. A native document holds the phrasing elements
 * the HTML standard defines. A format (Markdown, for one) holds the inline elements its
 * `$studio.elements` declares, and keeps only a link's `href` and `title` because Markdown can say
 * no more. A block in the copy stands as a line break inside the paragraph, because a paragraph
 * cannot hold a block; the block paste (`Cmd+V` with a block selected) keeps block structure.
 *
 * The nodes are built in the canvas and the commit reads them back as Jx (`editor/inline-edit.ts`).
 * A `${` a commit reads from the canvas is a binding, because a binding is typed by hand that way,
 * and the commit writes it back as one. A copy from a web page is not typed, so a `${` in it is
 * split by a zero-width space ({@link neutralizeCopied}): it reads the same and opens no binding,
 * where a run of pasted `${…}` would otherwise run on publish.
 *
 * @docs studio/editing/writing
 */

import {
  BLOCK_TAGS,
  DROPPED_TAGS,
  keepAttribute,
  startsMarkup,
  neutralizeCopied,
} from "@jxsuite/markup/paste-policy";
import { KEEP_ATTR } from "./kept-node";

import type { JxMutableNode } from "@jxsuite/schema/types";

/** What a kept attribute carries: the node keys a paste writes beside the element it draws. */
type Kept = Pick<JxMutableNode, "attributes" | "style">;

/** What a copy carries for a paste: its `text/html` and its `text/plain`, either may be empty. */
export interface PastePayload {
  html: string;
  text: string;
}

/**
 * The inline element names a paragraph of one document may hold, from that document's format. Null
 * is a native document, which holds the phrasing elements the HTML standard defines.
 */
export type InlineVocabulary = readonly string[] | null;

/** The elements a copy names for the element a paragraph holds for the same formatting. */
const CANONICAL = new Map([
  ["b", "strong"],
  ["i", "em"],
  ["s", "del"],
  ["strike", "del"],
]);

/**
 * The phrasing elements a native document's paragraph holds. `img` is not here, and nor is it kept
 * in any format: a pasted image loads a remote resource the moment it is pasted, and an image is
 * not rich text.
 */
const NATIVE_INLINE = new Set([
  "a",
  "abbr",
  "bdi",
  "bdo",
  "br",
  "cite",
  "code",
  "data",
  "del",
  "dfn",
  "em",
  "ins",
  "kbd",
  "mark",
  "q",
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

/**
 * Attributes a canvas adds to its own elements, or that make an element editable or focusable. A
 * copy out of Studio's canvas carries them, and none belongs in a document.
 */
const EDITOR_ATTRIBUTES = new Set(["contenteditable", "draggable", "id", "spellcheck", "tabindex"]);

/** A line break between two blocks: the boundary a paragraph cannot hold, as a `br` once joined. */
const BREAK = Symbol("block break");

/** A newline inside a `pre`: a line break the source drew, which a blank line keeps. */
const NEWLINE = Symbol("pre newline");

type Piece = Node | typeof BREAK | typeof NEWLINE;

/** The state a walk of the copied nodes carries down the tree. */
interface Walk {
  readonly doc: Document;
  readonly inline: InlineVocabulary;
  /** Inside a link the paragraph already holds, where a pasted link would nest inside it. */
  readonly inLink: boolean;
  /** Inside a `pre`, where a newline in the text is a line break, not a space. */
  readonly preserve: boolean;
}

/**
 * The paste as DOM nodes for a paragraph, or null when the copy has no element to keep. A null is
 * never a lost paste: the caller pastes the plain text instead.
 *
 * Plain text that begins with a tag is HTML source and is read as such, the way a block paste reads
 * it. Otherwise the `text/html` payload is what is read.
 *
 * @param {PastePayload} payload
 * @param {Document} doc - The canvas document the nodes are built in
 * @param {InlineVocabulary} inline
 * @returns {DocumentFragment | null}
 */
export function richPasteFragment(
  payload: PastePayload,
  doc: Document,
  inline: InlineVocabulary,
  inLink = false,
): DocumentFragment | null {
  const source = startsMarkup(payload.text.trim()) ? payload.text : payload.html;
  if (source.trim() === "") {
    return null;
  }
  const parsed = new DOMParser().parseFromString(source, "text/html");
  const walk: Walk = { doc, inline, inLink, preserve: false };
  const lines = splitLines(convertChildren([...parsed.body.childNodes], walk, false), doc);
  const frag = doc.createDocumentFragment();
  for (const [index, line] of lines.entries()) {
    if (index > 0) {
      frag.append(doc.createElement("br"));
    }
    frag.append(...line);
  }
  return [...frag.childNodes].some((node) => isElement(node)) ? frag : null;
}

/**
 * Insert a rich paste at the caret, replacing the selection, and move the caret to its end. The
 * selection must lie inside `root`, the paragraph being edited; a selection that reaches outside it
 * is not this module's to change.
 *
 * @param {HTMLElement} root
 * @param {PastePayload} payload
 * @param {InlineVocabulary} inline
 * @returns {boolean} Whether the paste was inserted; false leaves the DOM as it was
 */
export function insertRichPaste(
  root: HTMLElement,
  payload: PastePayload,
  inline: InlineVocabulary,
): boolean {
  const doc = root.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return false;
  }
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return false;
  }
  // A link inside a link is not editable, so a paste into a link unwraps the pasted links.
  // The paste lands where the selection starts, once its contents are gone, so that is the link to test.
  const inLink = anchorAt(range.startContainer, root) !== null;
  const frag = richPasteFragment(payload, doc, inline, inLink);
  if (!frag) {
    return false;
  }
  if (!range.collapsed) {
    // A binding chip in the selection is the native paste's to remove, since only it reports that.
    if (selectsChip(root, range)) {
      return false;
    }
    range.deleteContents();
  }
  const last = frag.lastChild;
  range.insertNode(frag);
  if (last?.parentNode) {
    const index = [...last.parentNode.childNodes].indexOf(last);
    selection.collapse(last.parentNode, index + 1);
  }
  return true;
}

/**
 * The link a node sits in, when that link is inside `root`.
 *
 * @param {Node} node
 * @param {HTMLElement} root
 * @returns {Element | null}
 */
function anchorAt(node: Node, root: HTMLElement): Element | null {
  const element = node instanceof Element ? node : node.parentElement;
  const anchor = element?.closest("a") ?? null;
  return anchor !== null && root.contains(anchor) ? anchor : null;
}

/**
 * Whether a range reaches a binding chip: a non-editable element the paragraph holds.
 *
 * @param {HTMLElement} root
 * @param {Range} range
 * @returns {boolean}
 */
function selectsChip(root: HTMLElement, range: Range): boolean {
  for (const chip of root.querySelectorAll('[contenteditable="false"]')) {
    if (range.intersectsNode(chip)) {
      return true;
    }
  }
  return false;
}

/**
 * The whitespace a browser draws as a space: the four ASCII characters HTML collapses. A no-break
 * space is not one of them, so a copy's `&nbsp;` survives the paste as the glue it was.
 */
const HTML_SPACE = /[ \t\n\r\f]+/g;
const HTML_SPACE_ONLY = /^[ \t\n\r\f]*$/;

/**
 * Convert a run of sibling nodes. A block's content is converted with its breaks, and whitespace
 * between two inline pieces is the one space the source meant; whitespace beside a block is the
 * source's indentation and is dropped.
 *
 * `edgesInline` says whether the run's two ends are inline: true inside an element the paragraph
 * holds, where a space at the very start or end is still between the text on either side of it.
 *
 * @param {ChildNode[]} nodes
 * @param {Walk} walk
 * @param {boolean} edgesInline
 * @returns {Piece[]}
 */
function convertChildren(nodes: ChildNode[], walk: Walk, edgesInline: boolean): Piece[] {
  const out: Piece[] = [];
  for (const [index, node] of nodes.entries()) {
    if (node.nodeType === Node.TEXT_NODE) {
      out.push(
        ...convertText(node.nodeValue ?? "", walk, isInlineSpace(nodes, index, edgesInline)),
      );
    } else if (node instanceof Element) {
      // An element's own neighbours decide whether it is inline here, and so whether its edge space counts.
      // Such as `<b>a</b><font> </font><b>b</b>`, where the space inside the font is kept.
      out.push(...convertElement(node, walk, isInlineSpace(nodes, index, edgesInline)));
    }
  }
  return out;
}

/**
 * A text node as pieces. Its whitespace collapses the way a browser draws it, except in a `pre`,
 * where each newline is a line break.
 *
 * @param {string} value
 * @param {Walk} walk
 * @param {boolean} betweenInline - Whether the node is whitespace between two inline pieces
 * @returns {Piece[]}
 */
function convertText(value: string, walk: Walk, betweenInline: boolean): Piece[] {
  if (walk.preserve) {
    const pieces: Piece[] = [];
    for (const [index, part] of value.split("\n").entries()) {
      if (index > 0) {
        pieces.push(NEWLINE);
      }
      if (part !== "") {
        pieces.push(walk.doc.createTextNode(neutralizeCopied(part)));
      }
    }
    return pieces;
  }
  if (HTML_SPACE_ONLY.test(value)) {
    return betweenInline ? [walk.doc.createTextNode(" ")] : [];
  }
  return [walk.doc.createTextNode(neutralizeCopied(value.replaceAll(HTML_SPACE, " ")))];
}

/**
 * Whether the node at `index` sits between inline pieces: its neighbours are not blocks, and where
 * a run has no neighbour on one side, `edgesInline` answers for that side.
 *
 * @param {ChildNode[]} nodes
 * @param {number} index
 * @param {boolean} edgesInline
 * @returns {boolean}
 */
function isInlineSpace(nodes: ChildNode[], index: number, edgesInline: boolean): boolean {
  const before = nodes[index - 1];
  const after = nodes[index + 1];
  const beforeInline = before === undefined ? edgesInline : !isBlockNode(before);
  const afterInline = after === undefined ? edgesInline : !isBlockNode(after);
  return beforeInline && afterInline;
}

/**
 * @param {Node} node
 * @returns {boolean}
 */
function isBlockNode(node: Node): boolean {
  return node instanceof Element && BLOCK_TAGS.has(node.localName);
}

/**
 * One source element as pieces. A block is its content with a break at each side; a `pre` is the
 * same with its newlines kept; an element the paragraph may hold is built with its attributes; and
 * anything it may not hold is unwrapped, keeping its content.
 *
 * @param {Element} el
 * @param {Walk} walk
 * @param {boolean} inline - Whether the element sits between inline pieces in its run
 * @returns {Piece[]}
 */
function convertElement(el: Element, walk: Walk, inline: boolean): Piece[] {
  const tag = el.localName;
  if (DROPPED_TAGS.has(tag)) {
    return [];
  }
  // A namespaced element (Word's `o:p`) is not a page element: its content is what is kept.
  if (tag.includes(":")) {
    return convertChildren([...el.childNodes], walk, inline);
  }
  if (tag === "pre") {
    return [
      BREAK,
      ...convertChildren([...el.childNodes], { ...walk, preserve: true }, false),
      BREAK,
    ];
  }
  if (BLOCK_TAGS.has(tag)) {
    return [BREAK, ...convertChildren([...el.childNodes], walk, false), BREAK];
  }
  const name = CANONICAL.get(tag) ?? tag;
  const allowed = walk.inline ? walk.inline.includes(name) : NATIVE_INLINE.has(name);
  if (name === "img" || !allowed || (name === "a" && walk.inLink)) {
    return convertChildren([...el.childNodes], walk, inline);
  }
  if (name === "br") {
    return [walk.doc.createElement("br")];
  }
  // A kept element is inline at both its edges: the text on either side of its edge is in the run.
  const pieces = convertChildren([...el.childNodes], walk, true);
  if (!pieces.some((piece) => isContent(piece))) {
    return [];
  }
  // A block inside the element ends one copy of it and starts the next, with a break between them.
  const out: Piece[] = [];
  let run: Node[] = [];
  const close = () => {
    if (run.length > 0) {
      const copy = walk.doc.createElement(name);
      copyAttributes(el, copy, name, walk.inline);
      copy.append(...run);
      out.push(copy);
      run = [];
    }
  };
  for (const piece of pieces) {
    if (isContent(piece)) {
      run.push(piece);
    } else {
      close();
      out.push(piece);
    }
  }
  close();
  return out;
}

/**
 * Whether a piece is content a line holds, rather than a break between lines.
 *
 * @param {Piece} piece
 * @returns {piece is Node}
 */
function isContent(piece: Piece): piece is Node {
  return piece !== BREAK && piece !== NEWLINE;
}

/**
 * Copy the attributes a paste keeps onto `target`. A link's `href` becomes `data-jx-href`, which
 * the canvas reads for a de-linked anchor, so the pasted link cannot navigate the canvas; its
 * `title` is the element's own. A native document's other attributes and its `style` travel in
 * {@link KEEP_ATTR}, which the commit writes back verbatim, because the canvas cannot be read for
 * an attribute it does not draw. A format keeps only a link's `href` and `title`.
 *
 * Every value is {@link neutralizeCopied}d before it is kept, so the runtime reads a pasted `${…}`
 * as text.
 *
 * @param {Element} source
 * @param {Element} target
 * @param {string} name - The canonical name of `target`
 * @param {InlineVocabulary} inline
 */
function copyAttributes(
  source: Element,
  target: HTMLElement,
  name: string,
  inline: InlineVocabulary,
): void {
  const isLink = name === "a";
  const attributes: NonNullable<Kept["attributes"]> = {};
  let style: NonNullable<Kept["style"]> = {};
  for (const { name: rawName, value } of source.attributes) {
    const attr = rawName.toLowerCase();
    if (attr.startsWith("data-") || EDITOR_ATTRIBUTES.has(attr) || !keepAttribute(attr, value)) {
      continue;
    }
    if (isLink && attr === "href") {
      target.dataset.jxHref = neutralizeCopied(value);
    } else if (isLink && attr === "title") {
      target.setAttribute("title", neutralizeCopied(value));
    } else if (inline) {
      continue;
    } else if (attr === "style") {
      style = declarations(value);
    } else {
      attributes[attr] = neutralizeCopied(value);
    }
  }
  if (inline) {
    return;
  }
  const carried: Kept = {};
  if (Object.keys(attributes).length > 0) {
    carried.attributes = attributes;
  }
  if (Object.keys(style).length > 0) {
    carried.style = style;
  }
  if (Object.keys(carried).length > 0) {
    target.setAttribute(KEEP_ATTR, JSON.stringify(carried));
  }
}

/** A CSS property name: letters and hyphens, or a custom property (`--name`). */
const CSS_PROPERTY = /^(?:--)?[a-z][a-z0-9-]*$/;

/**
 * A `style` attribute's declarations as a Jx `style` object: camelCase keys (`fontSize`), escaped
 * values. A declaration is dropped when it is a Word `mso-` property, a script, or an expression,
 * and `!important` is removed, since a Jx style is set property by property.
 *
 * @param {string} css
 * @returns {Record<string, string>}
 */
function declarations(css: string): NonNullable<Kept["style"]> {
  const out: NonNullable<Kept["style"]> = {};
  for (const declaration of css.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon === -1) {
      continue;
    }
    const property = declaration.slice(0, colon).trim().toLowerCase();
    // A property is a CSS name: a `${` or a space in it is not one, and the commit would write it as a key.
    if (!CSS_PROPERTY.test(property)) {
      continue;
    }
    const value = declaration
      .slice(colon + 1)
      .replace(/!important\s*$/i, "")
      .trim();
    if (
      property === "" ||
      value === "" ||
      property.startsWith("mso-") ||
      /expression\(|javascript:/i.test(value)
    ) {
      continue;
    }
    out[jsName(property)] = neutralizeCopied(value);
  }
  return out;
}

/**
 * A CSS property name as a Jx style key: `font-size` is `fontSize`, and a custom property keeps its
 * name.
 *
 * @param {string} property
 * @returns {string}
 */
function jsName(property: string): string {
  return property.startsWith("--")
    ? property
    : property.replaceAll(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

/**
 * The pieces as lines, split at each break. A line loses the whitespace at its own two ends, since
 * a paragraph neither starts nor ends in a space. An empty line between two lines is dropped,
 * unless a pre's newline drew it: a blank line in a pre is a blank line on the page. Whitespace
 * inside a line is kept, so the space between two inline elements survives.
 *
 * A break already ends a line, so a `br` the copy put at the end of a line that a break follows
 * would draw a blank line the copy did not draw: that `br` is dropped. The last line keeps its
 * `br`, since the paragraph's own text follows it.
 *
 * @param {Piece[]} pieces
 * @param {Document} doc - The document the pieces are built in
 * @returns {Node[][]}
 */
function splitLines(pieces: Piece[], doc: Document): Node[][] {
  // Each line records whether a pre's newline started it, since only that line may stay empty.
  const lines: { nodes: Node[]; newline: boolean }[] = [{ nodes: [], newline: false }];
  for (const piece of pieces) {
    if (isContent(piece)) {
      lines.at(-1)?.nodes.push(piece);
    } else {
      lines.push({ nodes: [], newline: piece === NEWLINE });
    }
  }
  const trimmed = lines.map((line) => ({
    newline: line.newline,
    nodes: trimLine(line.nodes, doc),
  }));
  const first = trimmed.findIndex((line) => line.nodes.length > 0);
  const last = trimmed.findLastIndex((line) => line.nodes.length > 0);
  const kept: Node[][] = [];
  for (const [index, line] of trimmed.entries()) {
    // Empty lines at either end are never kept; one between two lines is kept when a newline drew it.
    if (index < first || index > last || (line.nodes.length === 0 && !line.newline)) {
      continue;
    }
    if (index < last && isBr(line.nodes.at(-1))) {
      line.nodes.pop();
    }
    kept.push(line.nodes);
  }
  return kept;
}

/** The ASCII whitespace at either end of a run of text: the characters a browser collapses. */
const LEADING_SPACE = /^[ \t\n\r\f]+/;
const TRAILING_SPACE = /[ \t\n\r\f]+$/;

/**
 * Trim the whitespace at the two ends of a line. The line's nodes are gathered into a fragment, so
 * a space inside an inline element at an end is trimmed where it sits, and the element goes when it
 * empties.
 *
 * @param {Node[]} line
 * @param {Document} doc
 * @returns {Node[]}
 */
function trimLine(line: Node[], doc: Document): Node[] {
  const holder = doc.createDocumentFragment();
  holder.append(...line);
  trimEdge(holder, "start");
  trimEdge(holder, "end");
  return [...holder.childNodes];
}

/**
 * Remove the ASCII whitespace at one end of a parent's content, descending into the elements there.
 * A text node that empties is removed, and so is an element that empties with it. A `br` ends the
 * trim, since it is content.
 *
 * @param {Node} parent
 * @param {"start" | "end"} side
 */
function trimEdge(parent: Node, side: "start" | "end"): void {
  for (;;) {
    const edge = side === "start" ? parent.firstChild : parent.lastChild;
    if (edge === null) {
      return;
    }
    if (edge.nodeType === Node.TEXT_NODE) {
      const text = edge.nodeValue ?? "";
      const trimmed = text.replace(side === "start" ? LEADING_SPACE : TRAILING_SPACE, "");
      if (trimmed === "") {
        edge.remove();
        continue;
      }
      edge.nodeValue = trimmed;
      return;
    }
    if (isElement(edge) && edge.localName !== "br") {
      trimEdge(edge, side);
      if (!edge.hasChildNodes()) {
        edge.remove();
        continue;
      }
    }
    return;
  }
}

/**
 * @param {Node | undefined} node
 * @returns {boolean}
 */
function isBr(node: Node | undefined): boolean {
  return node !== undefined && isElement(node) && node.localName === "br";
}

/**
 * @param {Node} node
 * @returns {node is Element}
 */
function isElement(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE;
}
