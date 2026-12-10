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

import { isString } from "@jxsuite/schema/guards";
import { htmlToJx, isBlockTag } from "./html-to-jx";

import type { JxAttributeValue, JxElement, JxMutableNode } from "@jxsuite/schema/types";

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
 *    is the markup the author meant to paste.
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
    const nodes = markupToJx(plain);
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

  const line = plain || words;
  return line ? [{ tagName: "p", textContent: line }] : [];
}

/**
 * Whether a string is HTML source: it begins with a tag of an element the platform defines (or a
 * custom element, whose name has a hyphen), or with a comment or a declaration. Text that merely
 * mentions a tag, such as `Use <div> for blocks`, is words, and so is a word in angle brackets:
 * `<T> is the type parameter` begins with no tag, though the parser would read one there.
 *
 * @param {string} text
 * @returns {boolean}
 */
function startsMarkup(text: string) {
  if (text.startsWith("<!")) {
    return true;
  }
  const tag = /^<\/?([a-zA-Z][a-zA-Z0-9-]*)/.exec(text);
  if (!tag) {
    return false;
  }
  const name = (tag[1] ?? "").toLowerCase();
  return KNOWN_ELEMENTS.has(name) || name.includes("-");
}

/**
 * Every element the HTML standard defines, and the two foreign roots a copy of a page carries
 * (`svg`, `math`). A tag name outside this set is not markup, unless it is a custom element.
 */
const KNOWN_ELEMENTS = new Set([
  "a",
  "abbr",
  "address",
  "area",
  "article",
  "aside",
  "audio",
  "b",
  "base",
  "bdi",
  "bdo",
  "blockquote",
  "body",
  "br",
  "button",
  "canvas",
  "caption",
  "cite",
  "code",
  "col",
  "colgroup",
  "data",
  "datalist",
  "dd",
  "del",
  "details",
  "dfn",
  "dialog",
  "div",
  "dl",
  "dt",
  "em",
  "embed",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "head",
  "header",
  "hgroup",
  "hr",
  "html",
  "i",
  "iframe",
  "img",
  "input",
  "ins",
  "kbd",
  "label",
  "legend",
  "li",
  "link",
  "main",
  "map",
  "mark",
  "math",
  "menu",
  "meta",
  "meter",
  "nav",
  "noscript",
  "object",
  "ol",
  "optgroup",
  "option",
  "output",
  "p",
  "param",
  "picture",
  "pre",
  "progress",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "script",
  "search",
  "section",
  "select",
  "slot",
  "small",
  "source",
  "span",
  "strong",
  "style",
  "sub",
  "summary",
  "sup",
  "svg",
  "table",
  "tbody",
  "td",
  "template",
  "textarea",
  "tfoot",
  "th",
  "thead",
  "time",
  "title",
  "tr",
  "track",
  "u",
  "ul",
  "var",
  "video",
  "wbr",
]);

/**
 * @param {(JxElement | string)[]} nodes
 * @returns {boolean}
 */
function hasElement(nodes: (JxElement | string)[]) {
  return nodes.some((node) => !isString(node));
}

/**
 * @param {string} markup
 * @returns {(JxElement | string)[]}
 */
function markupToJx(markup: string) {
  return cleanNodes(htmlToJx(markup, { preserveInlineSpace: true }));
}

/**
 * Elements a paste never takes from a clipboard. `script` would run in the page; `style` would
 * inject a global stylesheet (a Word or Google Docs copy carries one); the rest is the head
 * metadata of a whole document, which belongs to the page the paste lands in, not to its body.
 */
const DROPPED_TAGS = new Set(["base", "link", "meta", "script", "style", "title"]);

/** Attributes whose value is a URL, which a script scheme would make run as script. */
const URL_ATTRIBUTES = new Set([
  "action",
  "background",
  "data",
  "formaction",
  "href",
  "poster",
  "src",
  "xlink:href",
]);

/** The URL schemes a browser runs or renders as active content. */
// oxlint-disable-next-line no-script-url -- detection, not usage: the list of schemes this removes
const SCRIPT_SCHEMES = ["javascript:", "vbscript:", "data:text/html"];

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
 * @returns {(JxElement | string)[]}
 */
function cleanNodes(nodes: (JxElement | string)[]): (JxElement | string)[] {
  return nodes.flatMap((node) => cleanNode(node));
}

/**
 * A node as a paste may insert it. The elements of another namespace, such as Word's `o:p`, are not
 * elements a page has, so the element is unwrapped and its content kept. A dropped element takes
 * its content with it. Attributes that run script are removed: an `on…` event handler, `srcdoc`,
 * and a URL that starts with a script scheme. Everything else is kept as written.
 *
 * @param {JxElement | string} node
 * @returns {(JxElement | string)[]}
 */
function cleanNode(node: JxElement | string): (JxElement | string)[] {
  if (isString(node)) {
    return [node];
  }
  const tagName = tagOf(node);
  if (DROPPED_TAGS.has(tagName)) {
    return [];
  }
  const kept: JxElement = { ...node };
  if (node.attributes) {
    const attributes = Object.fromEntries(
      Object.entries(node.attributes).filter(([name, value]) => keepAttribute(name, value)),
    );
    if (Object.keys(attributes).length > 0) {
      kept.attributes = attributes;
    } else {
      delete kept.attributes;
    }
  }
  // The converter only builds plain arrays; a mapped array is a binding, never a clipboard node.
  const children = Array.isArray(node.children) ? cleanNodes(node.children) : [];
  if (children.length > 0) {
    kept.children = children;
  } else {
    delete kept.children;
  }
  if (tagName.includes(":")) {
    // An element the converter gave one text child holds it as `textContent`, not as `children`.
    return isString(node.textContent) ? [node.textContent] : children;
  }
  return [kept];
}

/**
 * @param {string} name
 * @param {JxAttributeValue} value
 * @returns {boolean}
 */
function keepAttribute(name: string, value: JxAttributeValue) {
  const lower = name.toLowerCase();
  if (/^on[a-z]/.test(lower) || lower === "srcdoc") {
    return false;
  }
  return !(URL_ATTRIBUTES.has(lower) && isString(value) && isScriptUrl(value));
}

/**
 * Whether a URL is a script scheme. It is read the way the URL parser reads it, which strips the
 * spaces and control characters a browser ignores, so `java&#x09;script:` is caught too.
 *
 * @param {string} url
 * @returns {boolean}
 */
function isScriptUrl(url: string) {
  let scheme = "";
  for (const char of url) {
    const code = char.codePointAt(0) ?? 0;
    if (code > 0x20 && code !== 0x7f) {
      scheme += char.toLowerCase();
    }
  }
  return SCRIPT_SCHEMES.some((prefix) => scheme.startsWith(prefix));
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
