import { fromHtml } from "hast-util-from-html";
import { whitespace } from "hast-util-whitespace";
import { find, html } from "property-information";
import { isString } from "@jxsuite/schema/guards";

import type { Properties, RootContent } from "hast";
import type { JxElement } from "@jxsuite/schema/types";

export interface HtmlToJxOptions {
  /**
   * Keep a whitespace-only text node that stands between two inline siblings. A browser draws the
   * space in `<b>a</b> <i>b</i>`, so dropping it joins the words. The default drops every
   * whitespace-only node, which is right for the indentation between block elements, and it is what
   * Markdown's raw HTML takes.
   */
  preserveInlineSpace?: boolean;
}

/**
 * Convert an HTML string into an array of Jx tree nodes.
 *
 * @param {string} htmlString
 * @param {HtmlToJxOptions} options
 * @returns {(JxElement | string)[]}
 */
export function htmlToJx(htmlString: string, options: HtmlToJxOptions = {}) {
  const hast = fromHtml(htmlString, { fragment: true });
  return convertHastChildren(hast.children, options);
}

/**
 * @param {RootContent[]} children
 * @param {HtmlToJxOptions} options
 * @returns {(JxElement | string)[]}
 */
function convertHastChildren(children: RootContent[], options: HtmlToJxOptions) {
  const result: (JxElement | string)[] = [];
  for (const [index, child] of children.entries()) {
    if (child.type === "text" && whitespace(child)) {
      if (options.preserveInlineSpace && isInlineSpace(children, index)) {
        result.push(child.value);
      }
      continue;
    }
    const converted = convertHastNode(child, options);
    if (converted != null) {
      result.push(converted);
    }
  }
  return result;
}

/**
 * A whitespace-only node is a space only between two siblings, and neither of them a block: at the
 * edge of a block, or next to one, it is indentation.
 *
 * @param {RootContent[]} children
 * @param {number} index
 * @returns {boolean}
 */
function isInlineSpace(children: RootContent[], index: number) {
  const before = children[index - 1];
  const after = children[index + 1];
  return before !== undefined && after !== undefined && !isBlock(before) && !isBlock(after);
}

/**
 * The elements a browser lays out as blocks, and the head metadata that stands outside the flow, so
 * whitespace beside one is never a space.
 */
const BLOCK_TAGS = new Set([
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
 * @param {RootContent} node
 * @returns {boolean}
 */
function isBlock(node: RootContent) {
  return node.type === "element" && BLOCK_TAGS.has(node.tagName);
}

/**
 * Whether an element name is one a browser lays out as a block (see {@link BLOCK_TAGS}).
 *
 * @param {string} tagName
 * @returns {boolean}
 */
export function isBlockTag(tagName: string) {
  return BLOCK_TAGS.has(tagName);
}

/**
 * Whitespace-only text is decided by the caller, which sees its siblings; this converts the rest.
 *
 * @param {RootContent} node
 * @param {HtmlToJxOptions} options
 * @returns {JxElement | string | null}
 */
function convertHastNode(node: RootContent, options: HtmlToJxOptions) {
  if (node.type === "text") {
    return node.value;
  }

  if (node.type === "element") {
    const el: JxElement = { tagName: node.tagName };

    if (Object.keys(node.properties).length > 0) {
      const { style, attrs } = hastPropsToJx(node.properties);
      if (Object.keys(attrs).length > 0) {
        el.attributes = attrs;
      }
      if (Object.keys(style).length > 0) {
        el.style = style;
      }
    }

    const kids = convertHastChildren(node.children, options);

    const [onlyKid] = kids;
    if (kids.length === 1 && isString(onlyKid)) {
      el.textContent = onlyKid;
    } else if (kids.length > 0) {
      el.children = kids;
    }

    return el;
  }

  return null;
}

/**
 * @param {Properties} properties
 * @returns {{ style: Record<string, string>; attrs: Record<string, string> }}
 */
function hastPropsToJx(properties: Properties) {
  const attrs: Record<string, string> = {};
  const style: Record<string, string> = {};

  for (const [key, value] of Object.entries(properties)) {
    if (value === false || value === undefined || value === null) {
      continue;
    }

    const info = find(html, key);
    const name = info.attribute;

    if (name === "style" && isString(value)) {
      parseInlineStyle(value, style);
      continue;
    }

    if (value === true) {
      attrs[name] = "";
    } else if (Array.isArray(value)) {
      attrs[name] = value.join(info.commaSeparated ? ", " : " ");
    } else {
      attrs[name] = String(value);
    }
  }
  return { attrs, style };
}

/**
 * @param {string} styleStr
 * @param {Record<string, string>} out
 */
function parseInlineStyle(styleStr: string, out: Record<string, string>) {
  for (const decl of styleStr.split(";")) {
    const colon = decl.indexOf(":");
    if (colon === -1) {
      continue;
    }
    const prop = decl.slice(0, colon).trim();
    const val = decl.slice(colon + 1).trim();
    if (prop && val) {
      out[prop] = val;
    }
  }
}
