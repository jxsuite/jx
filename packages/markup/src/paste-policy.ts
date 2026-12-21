/**
 * The paste policy every clipboard reader in Jx shares: which elements a paste may keep, which
 * attributes it drops, which elements are blocks, and when a text is HTML source rather than
 * words.
 *
 * It is DOM-free, so the block paste (`clipboard-to-jx`) and the text-caret paste that runs in the
 * canvas read the same rules. A rule belongs here once, not in each reader.
 *
 * @module @jxsuite/markup/paste-policy
 * @license MIT
 * @docs studio/editing/writing
 */

import { isString } from "@jxsuite/schema/guards";

import type { JxAttributeValue } from "@jxsuite/schema/types";

/** A zero-width space, which a `${` is split by so that no template reads it as the start of one. */
const ZERO_WIDTH_SPACE = "​";

/**
 * A value copied from elsewhere, with every `${` split by a zero-width space. A binding is typed by
 * hand, and the runtime evaluates one wherever it sits, so a copy from a web page that carried a
 * `${…}` would run whatever it held on publish. The split reads the same as the copy did.
 *
 * @param {string} value
 * @returns {string}
 */
export function neutralizeCopied(value: string): string {
  return value.replaceAll("${", () => `$${ZERO_WIDTH_SPACE}{`);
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
export function startsMarkup(text: string) {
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
export const KNOWN_ELEMENTS = new Set([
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
 * Elements a paste never takes from a clipboard. `script` would run in the page (a block paste of
 * copied HTML source is the one reading that keeps it, `clipboard-to-jx`); `style` would inject a
 * global stylesheet (a Word or Google Docs copy carries one); the rest is the head metadata of a
 * whole document, which belongs to the page the paste lands in, not to its body.
 *
 * The SVG animation elements are dropped too. `animate`, `set` and their kin change an attribute at
 * run time, so one can turn an inert `href` into a `javascript:` URL, or set an `on…` handler,
 * after the URL and handler checks have passed the element.
 */
export const DROPPED_TAGS = new Set([
  "animate",
  "animatecolor",
  "animatemotion",
  "animatetransform",
  "base",
  "link",
  "meta",
  "script",
  "set",
  "style",
  "title",
]);

/** Attributes whose value is a URL, which a script scheme would make run as script. */
export const URL_ATTRIBUTES = new Set([
  "action",
  "background",
  "data",
  "formaction",
  "href",
  "poster",
  "src",
  "xlink:href",
]);

/**
 * The URL schemes a browser runs or renders as active content. A `data:` SVG or XHTML document runs
 * script when a frame, object or embed loads it, so it is removed with `data:text/html`; the cost
 * is that an SVG `data:` image is dropped too, which is the conservative side.
 */
// oxlint-disable no-script-url -- detection, not usage: the list of schemes this removes
export const SCRIPT_SCHEMES = [
  "javascript:",
  "vbscript:",
  "data:text/html",
  "data:image/svg+xml",
  "data:application/xhtml+xml",
];
// oxlint-enable no-script-url

/**
 * The elements a browser lays out as blocks, and the head metadata that stands outside the flow, so
 * whitespace beside one is never a space.
 */
export const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "base",
  "blockquote",
  "body",
  "caption",
  "col",
  "colgroup",
  "dd",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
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
  "li",
  "link",
  "main",
  "menu",
  "meta",
  "nav",
  "ol",
  "p",
  "pre",
  "script",
  "section",
  "style",
  "summary",
  "table",
  "tbody",
  "td",
  "template",
  "tfoot",
  "th",
  "thead",
  "title",
  "tr",
  "ul",
]);

/**
 * An attribute name the HTML parser accepts as written: a letter or `_` or `:`, then name
 * characters.
 */
const ATTRIBUTE_NAME = /^[a-z_:][a-z0-9_:.-]*$/;

/**
 * Whether a paste keeps an attribute. Event handlers (`on…`), `srcdoc`, and a URL attribute whose
 * value is a script scheme are dropped, and so is any `data-jx-*` attribute: those are the canvas's
 * own (a kept node, a de-linked link's URL), and the commit reads them back as the document's, so a
 * copy from a web page must not be able to set one. A name that is not a plain attribute name, such
 * as one holding a `${`, is dropped too, since the commit would write it into the document as a
 * key. Every other attribute is kept as written.
 *
 * @param {string} name
 * @param {JxAttributeValue} value
 * @returns {boolean}
 */
export function keepAttribute(name: string, value: JxAttributeValue) {
  const lower = name.toLowerCase();
  if (
    !ATTRIBUTE_NAME.test(lower) ||
    /^on[a-z]/.test(lower) ||
    lower === "srcdoc" ||
    lower.startsWith("data-jx-")
  ) {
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
export function isScriptUrl(url: string) {
  let scheme = "";
  for (const char of url) {
    const code = char.codePointAt(0) ?? 0;
    if (code > 0x20 && code !== 0x7f) {
      scheme += char.toLowerCase();
    }
  }
  return SCRIPT_SCHEMES.some((prefix) => scheme.startsWith(prefix));
}
