/**
 * The nodes a paste inserts for what the clipboard holds.
 *
 * The clipboard carries text in several shapes, and a paste has to choose one: HTML source copied
 * out of an editor or a code block, a fragment copied out of a rendered page, or plain words. This
 * module makes that choice and returns Jx nodes ready to insert. It is DOM-free, so the choice is
 * tested without a browser. Reading the clipboard stays with the caller, which knows which MIME
 * types the browser offered.
 *
 * @module @jxsuite/markup/clipboard-to-jx
 * @license MIT
 * @docs studio/editing/writing
 */

import { isModuleScript, isRunnableScript } from "@jxsuite/schema/document-scripts";
import { isString, isTemplateString } from "@jxsuite/schema/guards";
import { htmlToJx, isBlockTag } from "./html-to-jx";
import { DROPPED_TAGS, keepAttribute, neutralizeCopied, startsMarkup } from "./paste-policy";

import type { JxAttributeValue, JxElement, JxMutableNode, JxStyle } from "@jxsuite/schema/types";

/**
 * What the clipboard carries, as the browser reports it. A payload the clipboard does not hold is
 * `null` or absent.
 */
export interface ClipboardContent {
  /** The `text/html` payload. */
  html?: string | null;
  /** The `text/plain` payload. */
  text?: string | null;
}

/**
 * The nodes a paste inserts for the clipboard's content. The first reading that yields a node wins:
 *
 * 1. The plain text is HTML source, because it begins with a tag. That is a copy of code, and the code
 *    is the markup the author meant to paste, so its `<script>` elements are kept: a form or widget
 *    embed is a container and the script that fills it. No other reading keeps one.
 * 2. The `text/html` payload has elements in it. That is a copy of rendered content, which carries its
 *    own structure.
 * 3. The `text/html` payload is text alone. Escaped source (`&lt;div&gt;`) is markup and is parsed as
 *    such; anything else is words.
 * 4. The plain text, as one paragraph.
 *
 * An empty clipboard returns no nodes. Every reading is cleaned for a paste (see
 * {@link cleanNode}), and the top level is elements only, because a canvas inserts elements, never
 * strings.
 *
 * @param {ClipboardContent} content
 * @returns {JxMutableNode[]}
 */
export function clipboardToJx({ html, text }: ClipboardContent): JxMutableNode[] {
  const plain = text?.trim() ?? "";

  if (startsMarkup(plain)) {
    const nodes = markupToJx(plain, { scripts: true });
    if (hasElement(nodes)) {
      return groupInline(nodes);
    }
  }

  const rendered = html ? markupToJx(html) : [];
  if (hasElement(rendered)) {
    return groupInline(rendered);
  }

  const words = rendered
    .filter((node) => isString(node))
    .join("")
    .trim();
  if (startsMarkup(words)) {
    const nodes = markupToJx(words);
    if (hasElement(nodes)) {
      return groupInline(nodes);
    }
  }

  return plainTextToJx(plain || words);
}

/**
 * What a plain paste inserts for a clipboard's `text/plain`: the words as one paragraph, with no
 * markup read. It is the paste `Ctrl+Shift+V` (`⌘⇧V`) makes, so `<b>x</b>` pastes as those seven
 * characters, and a paste that wants the copy's formatting takes {@link clipboardToJx}.
 *
 * The words are copied text, so a `${` in them is split by a zero-width space
 * ({@link neutralizeCopied}): a page's copied `${…}` never opens a binding, and typing one is the
 * way to write one.
 *
 * @param {string | null | undefined} text
 * @returns {JxMutableNode[]}
 */
export function plainTextToJx(text: string | null | undefined): JxMutableNode[] {
  const line = text?.trim() ?? "";
  return line ? [{ tagName: "p", textContent: neutralizeCopied(line) }] : [];
}

/**
 * @param {(JxElement | string)[]} nodes
 * @returns {boolean}
 */
function hasElement(nodes: (JxElement | string)[]) {
  return nodes.some((node) => !isString(node));
}

/**
 * @param {string} markup
 * @param {CleanOptions} [options]
 * @returns {(JxElement | string)[]}
 */
function markupToJx(markup: string, options: CleanOptions = {}) {
  return cleanNodes(htmlToJx(markup, { preserveInlineSpace: true }), options);
}

/** What the cleaning of a paste lets through beyond the default. */
interface CleanOptions {
  /** Keep `<script>` elements: the markup is source the author copied, not a rendered page. */
  scripts?: boolean;
}

/**
 * Elements that are phrasing content, as the HTML standard defines the category: a run of them and
 * the text around them is one line of a paragraph. A block, a custom element and an element of
 * unknown kind stand alone. A phrasing element that holds a block is not phrasing (see
 * {@link isInlineElement}). Media and embeds (`audio`, `canvas`, `embed`, `iframe`, `object`,
 * `video`) are phrasing too, but a copied embed is a page element of its own, and a paragraph
 * around it would be a wrapper the source did not have, so they stand alone.
 */
const PHRASING_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "button",
  "cite",
  "code",
  "data",
  "datalist",
  "del",
  "dfn",
  "em",
  "i",
  "img",
  "input",
  "ins",
  "kbd",
  "label",
  "map",
  "mark",
  "math",
  "meter",
  "noscript",
  "output",
  "picture",
  "progress",
  "q",
  "ruby",
  "s",
  "samp",
  "select",
  "slot",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "svg",
  "textarea",
  "time",
  "u",
  "var",
  "wbr",
]);

/**
 * @param {(JxElement | string)[]} nodes
 * @param {CleanOptions} options
 * @returns {(JxElement | string)[]}
 */
function cleanNodes(nodes: (JxElement | string)[], options: CleanOptions): (JxElement | string)[] {
  return nodes.flatMap((node) => cleanNode(node, options));
}

/**
 * A node as a paste may insert it. The elements of another namespace, such as Word's `o:p`, are not
 * elements a page has, so the element is unwrapped and its content kept. A dropped element takes
 * its content with it. Attributes that run script are removed: an `on…` event handler, `srcdoc`,
 * and a URL that starts with a script scheme. Everything else is kept as written.
 *
 * @param {JxElement | string} node
 * @param {CleanOptions} options
 * @returns {(JxElement | string)[]}
 */
function cleanNode(node: JxElement | string, options: CleanOptions): (JxElement | string)[] {
  if (isString(node)) {
    return [neutralizeCopied(node)];
  }
  const tagName = tagOf(node);
  if (tagName === "script" && options.scripts) {
    return cleanScript(node);
  }
  if (DROPPED_TAGS.has(tagName)) {
    return [];
  }
  const kept: JxElement = { ...node };
  if (isString(node.textContent)) {
    kept.textContent = neutralizeCopied(node.textContent);
  }
  if (node.style) {
    kept.style = neutralizeStyle(node.style);
  }
  cleanAttributes(kept);
  // The converter only builds plain arrays; a mapped array is a binding, never a clipboard node.
  const children = Array.isArray(node.children) ? cleanNodes(node.children, options) : [];
  if (children.length > 0) {
    kept.children = children;
  } else {
    delete kept.children;
  }
  if (tagName.includes(":")) {
    // An element the converter gave one text child holds it as `textContent`, not as `children`.
    return isString(node.textContent) ? [neutralizeCopied(node.textContent)] : children;
  }
  return [kept];
}

/**
 * Replace an element's attributes with the ones a paste keeps ({@link keepAttribute}), their string
 * values neutralised. The element is the paste's own copy.
 *
 * @param {JxElement} element
 */
function cleanAttributes(element: JxElement) {
  if (!element.attributes) {
    return;
  }
  const attributes: Record<string, JxAttributeValue> = {};
  for (const [name, value] of Object.entries(element.attributes)) {
    if (keepAttribute(name, value)) {
      attributes[name] = isString(value) ? neutralizeCopied(value) : value;
    }
  }
  if (Object.keys(attributes).length > 0) {
    element.attributes = attributes;
  } else {
    delete element.attributes;
  }
}

/**
 * A script copied as source. Its attributes are cleaned like any element's, and its code is kept
 * byte for byte, since a zero-width space inside code changes what it does. The code of a script
 * that runs is never a template (`spec.md` §23.2), so a `${` in it is JavaScript's and stays. Three
 * are left out: a data block holding a `${`, whose text would be read as a binding and has no way
 * to be neutralised; an inline module script, which a document reads as one of its own modules
 * rather than as an element of the page; and one whose `src` the cleaning removed, which would be
 * an empty element.
 *
 * @param {JxElement} node
 * @returns {JxElement[]}
 */
function cleanScript(node: JxElement): JxElement[] {
  // Read through a widened copy: a guard's narrowing of `node` itself would leave nothing below.
  const script: unknown = node;
  if (isModuleScript(script) || (!isRunnableScript(script) && isTemplateString(node.textContent))) {
    return [];
  }
  const kept: JxElement = { ...node };
  cleanAttributes(kept);
  return node.attributes?.src !== undefined && kept.attributes?.src === undefined ? [] : [kept];
}

/**
 * A pasted style with every string value neutralised ({@link neutralizeCopied}), so a `${` in a
 * copied declaration opens no binding.
 *
 * @param {JxStyle} style
 * @returns {JxStyle}
 */
function neutralizeStyle(style: JxStyle): JxStyle {
  const out: JxStyle = {};
  for (const [property, value] of Object.entries(style)) {
    out[property] = isString(value) ? neutralizeCopied(value) : value;
  }
  return out;
}

/**
 * A canvas inserts elements, so the top level of a paste is elements too. A run of inline content
 * (text and the phrasing elements a paragraph holds) becomes one paragraph, and a block stands on
 * its own. `Hello <b>world</b> and more` is one paragraph, not three nodes.
 *
 * @param {(JxElement | string)[]} nodes
 * @returns {JxMutableNode[]}
 */
function groupInline(nodes: (JxElement | string)[]): JxMutableNode[] {
  const out: JxMutableNode[] = [];
  let run: (JxElement | string)[] = [];
  const flush = () => {
    const line = trimRun(run);
    run = [];
    if (line.length === 0) {
      return;
    }
    const [only] = line;
    out.push(
      line.length === 1 && isString(only)
        ? { tagName: "p", textContent: only }
        : { tagName: "p", children: line },
    );
  };
  for (const node of nodes) {
    if (isString(node) || isInlineElement(node)) {
      run.push(node);
    } else {
      flush();
      out.push(node);
    }
  }
  flush();
  return out;
}

/**
 * Whether an element belongs in a paragraph's run. A phrasing element that holds no block does, and
 * one that holds a block does not: a paragraph cannot hold a block, so `<b><p>…</p></b>` stands on
 * its own, with the paragraph inside it, rather than being wrapped in a `p` of its own. Text is
 * always in a run, and the caller checks for it.
 *
 * @param {JxElement} node
 * @returns {boolean}
 */
function isInlineElement(node: JxElement): boolean {
  return PHRASING_TAGS.has(tagOf(node)) && !hasBlockDescendant(node);
}

/**
 * @param {JxElement} node
 * @returns {boolean}
 */
function hasBlockDescendant(node: JxElement): boolean {
  const children = Array.isArray(node.children) ? node.children : [];
  return children.some(
    (child) => !isString(child) && (isBlockTag(tagOf(child)) || hasBlockDescendant(child)),
  );
}

/**
 * A paragraph does not start or end in a space, so the run's ends are trimmed, and a run that is
 * only whitespace is empty. Spaces inside the run are the author's, and stay.
 *
 * @param {(JxElement | string)[]} run
 * @returns {(JxElement | string)[]}
 */
function trimRun(run: (JxElement | string)[]) {
  const first = run.findIndex((node) => !isBlankText(node));
  if (first === -1) {
    return [];
  }
  let last = run.length - 1;
  while (isBlankText(run[last])) {
    last -= 1;
  }
  const line = run.slice(first, last + 1);
  return line.map((node, index) => {
    if (!isString(node)) {
      return node;
    }
    let text = node;
    if (index === 0) {
      text = text.trimStart();
    }
    if (index === line.length - 1) {
      text = text.trimEnd();
    }
    return text;
  });
}

/**
 * @param {JxElement | string | undefined} node
 * @returns {boolean}
 */
function isBlankText(node: JxElement | string | undefined) {
  return isString(node) && node.trim() === "";
}

/**
 * The name of an element that the converter built. Its tag is always a name; the object form of a
 * tag is a binding, which a clipboard never carries.
 *
 * @param {JxElement} node
 * @returns {string}
 */
function tagOf(node: JxElement) {
  return isString(node.tagName) ? node.tagName : "";
}
