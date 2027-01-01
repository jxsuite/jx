/**
 * Jx Markdown Transpiler — Browser-safe module
 *
 * Exports only the transpiler functions that work in browser environments (no node:fs, node:path,
 * or glob dependencies).
 *
 * Use `@jxsuite/parser/transpile` to import in browser contexts (e.g. studio). Use
 * `@jxsuite/parser` for the full parser including MarkdownFile/MarkdownCollection.
 *
 * @module @jxsuite/parser/transpile
 * @license MIT
 */

import { remarkProseColon } from "./prose-colon.ts";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkFrontmatter from "remark-frontmatter";
import remarkParseFrontmatter from "remark-parse-frontmatter";
import remarkGfm from "remark-gfm";
import remarkDirective from "remark-directive";
import { htmlToJx } from "@jxsuite/markup/html-to-jx";
import {
  isBoolean,
  isJsonObject,
  isNonNullObject,
  isNumber,
  isRef,
  isString,
} from "@jxsuite/schema/guards";
import { ALERT_NODE, DEFAULT_ALERT_TITLES, inlineText } from "./alerts.ts";
import type { AlertNode } from "./alerts.ts";
import type { MdastNode, UnifiedFile, UnifiedPlugin, UnifiedProcessor } from "./types.ts";
import type {
  JsonObject,
  JsonValue,
  JxAttributeValue,
  JxDocument,
  JxElement,
  TocEntry,
} from "@jxsuite/schema/types";

export { htmlToJx } from "@jxsuite/markup/html-to-jx";

// ─── Dot-path expansion ─────────────────────────────────────────────────────

/**
 * Jx reserved keywords that need `$` prefix in directive attributes. Only includes keywords with no
 * DOM/HTML property collision.
 */
const JX_DOLLAR_KEYS = new Set(["prototype", "ref", "component", "props", "switch", "elements"]);

/**
 * `$prototype` element types that serialize as a directive named after the prototype (no tagName),
 * e.g. `:::Array`. On parse the synthetic tagName is dropped and `$prototype` is restored.
 */
export const PROTOTYPE_DIRECTIVE_NAMES: ReadonlySet<string> = new Set(["Array"]);

/**
 * Annotation keys written as `--key` in markdown directives, mapped to `$key` in JX JSON. These use
 * `--` prefix to avoid collision with HTML attributes like `title`.
 */
const JX_ANNOTATION_KEYS = new Set(["title", "description", "id"]);

/**
 * Re-add `$` prefix to known Jx reserved keywords and annotation keys.
 *
 * @param {string} key
 * @returns {string}
 */
export function jxKey(key: string) {
  if (JX_DOLLAR_KEYS.has(key)) {
    return `$${key}`;
  }
  if (key.startsWith("--") && JX_ANNOTATION_KEYS.has(key.slice(2))) {
    return `$${key.slice(2)}`;
  }
  return key;
}

/**
 * Strip `$` prefix from Jx reserved keywords for markdown attribute output.
 *
 * @param {string} key
 * @returns {string}
 */
export function mdKey(key: string) {
  if (key.startsWith("$") && JX_DOLLAR_KEYS.has(key.slice(1))) {
    return key.slice(1);
  }
  if (key.startsWith("$") && JX_ANNOTATION_KEYS.has(key.slice(1))) {
    return `--${key.slice(1)}`;
  }
  return key;
}

/**
 * A directive's attribute map after dot-path expansion: every leaf is the attribute string the
 * author wrote, and every dotted segment is a nested object.
 */
export interface ExpandedAttributes {
  [key: string]: string | ExpandedAttributes;
}

/**
 * Expand dot-path attribute keys into nested objects.
 *
 * @param {Record<string, string>} attrs - Flat attribute map from remark-directive
 * @returns {ExpandedAttributes} Nested object
 */
export function expandDotPaths(attrs: Record<string, string>) {
  const result: ExpandedAttributes = {};

  for (const [key, value] of Object.entries(attrs)) {
    const lastDot = key.lastIndexOf(".");
    if (lastDot === -1) {
      result[jxKey(key)] = value;
      continue;
    }

    let target = result;
    for (const segment of key.slice(0, lastDot).split(".")) {
      const seg = jxKey(segment);
      const existing = seg in target ? target[seg] : undefined;
      if (isNonNullObject(existing)) {
        target = existing;
      } else {
        const nested: ExpandedAttributes = {};
        target[seg] = nested;
        target = nested;
      }
    }
    target[jxKey(key.slice(lastDot + 1))] = value;
  }

  return result;
}

/**
 * Collapse a nested object back to dot-path flat attributes (inverse of expandDotPaths).
 *
 * @param {JsonObject} obj - Nested object
 * @returns {Record<string, string>} Flat attribute map
 */
export function collapseDotPaths(obj: JsonObject) {
  const result: Record<string, string> = {};

  function walk(node: JsonObject, prefix: string) {
    for (const [key, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${mdKey(key)}` : mdKey(key);
      if (isJsonObject(value)) {
        walk(value, path);
      } else {
        result[path] = String(value);
      }
    }
  }

  walk(obj, "");
  return result;
}

/** CSS pseudo-CLASS names, restored with one colon (jx-markdown.md §7.3). */
const CSS_PSEUDO_NAMES = new Set([
  "hover",
  "focus",
  "active",
  "visited",
  "disabled",
  "checked",
  "valid",
  "invalid",
  "required",
  "empty",
  "first-child",
  "last-child",
  "focus-within",
  "focus-visible",
  // The overlay states. Without these an author could declare a popover in a `.md` component and
  // Have no way to style it open — `style.popover-open.opacity` fell through unmapped, and
  // `collectStyles` then read the bare key as a DESCENDANT TYPE SELECTOR, emitting
  // `#panel popover-open { … }`: a rule that matches nothing, with nothing to say it does not.
  "popover-open",
  "open",
  "modal",
]);

/**
 * CSS pseudo-ELEMENT names, restored with two colons.
 *
 * `backdrop`, `placeholder` and `selection` have no one-colon form, so a one-colon rule is
 * discarded by the browser. `before` and `after` have a legacy one-colon form CSS still accepts,
 * and take two so a `.md` key matches the one Studio's Style tab and every JSON document write.
 */
const CSS_PSEUDO_ELEMENTS = new Set(["backdrop", "placeholder", "selection", "before", "after"]);

/** A nested rule body, as opposed to a declaration value (a string, a `$ref` binding, or an array). */
function isStyleBlock(value: unknown): value is JsonObject {
  return isJsonObject(value) && !isRef(value);
}

/**
 * Map the keys of a style object that hold a block, at every depth.
 *
 * Transforms keys that cannot use `:` or `@` prefixes in remark-directive attributes: - `hover` →
 * `:hover` (pseudo-class names) - `placeholder` → `::placeholder` (pseudo-element names) - `--md` →
 * `@--md` (breakpoint keys). A key holding a value is a declaration and keeps its name.
 *
 * @param {Record<string, V>} styleObj
 * @returns {Record<string, V>} The same values under their mapped keys
 */
export function applyStyleKeyMapping<V>(styleObj: Record<string, V>): Record<string, V> {
  // SAFETY: Only keys change; each value is the input value or a mapped copy of the block it was.
  return mapStyleKeys(styleObj as JsonObject) as Record<string, V>;
}

function mapStyleKeys(styleObj: JsonObject) {
  const result: JsonObject = {};
  for (const [key, raw] of Object.entries(styleObj)) {
    if (!isStyleBlock(raw)) {
      result[key] = raw;
      continue;
    }
    const value = mapStyleKeys(raw);
    if (CSS_PSEUDO_ELEMENTS.has(key)) {
      result[`::${key}`] = value;
    } else if (CSS_PSEUDO_NAMES.has(key)) {
      result[`:${key}`] = value;
    } else if (key.startsWith("--")) {
      result[`@${key}`] = value;
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Expand dot-path attributes with style-aware key mapping.
 *
 * Maps known CSS pseudo-class names → `:` prefix, pseudo-element names → `::` prefix and `--` keys
 * → `@` prefix at every depth, since `:` and `@` cannot appear at the start of remark-directive
 * attribute keys.
 *
 * @param {Record<string, string>} attrs
 * @returns {Record<string, string | ExpandedAttributes>}
 */
export function expandStylePaths(attrs: Record<string, string>) {
  return applyStyleKeyMapping(expandDotPaths(attrs));
}

/** The attribute spelling of a style key that holds a block: its `:`, `::` or `@` prefix removed. */
export function styleAttributeName(key: string): string {
  /* `::` before `:`, or a pseudo-element would match the pseudo-class arm on its second colon and
     be re-emitted with one colon. */
  if (key.startsWith("::") && CSS_PSEUDO_ELEMENTS.has(key.slice(2))) {
    return key.slice(2);
  }
  if (key.startsWith(":") && CSS_PSEUDO_NAMES.has(key.slice(1))) {
    return key.slice(1);
  }
  return key.startsWith("@--") ? key.slice(1) : key;
}

function unmapStyleKeys(obj: JsonObject): JsonObject {
  const normalized: JsonObject = {};
  for (const [key, raw] of Object.entries(obj)) {
    if (!isStyleBlock(raw)) {
      normalized[key] = raw;
      continue;
    }
    normalized[styleAttributeName(key)] = unmapStyleKeys(raw);
  }
  return normalized;
}

/**
 * Collapse a style object back to flat dot-path attributes (inverse of expandStylePaths).
 *
 * Strips the `:`, `::` and `@` prefixes at every depth before flattening with collapseDotPaths. A
 * key the mapping would not have produced (`:placeholder`, `::marker`) is kept as written.
 *
 * @param {JsonObject} styleObj
 * @returns {Record<string, string>}
 */
export function collapseStylePaths(styleObj: JsonObject) {
  return collapseDotPaths(unmapStyleKeys(styleObj));
}

// ─── Detection ──────────────────────────────────────────────────────────────

/** The component rule: a character on each side of a hyphen (specs/jx-markdown.md §3.1). */
const COMPONENT_TAG = /.+-.+/;

/**
 * Whether a markdown source is a Jx component rather than content markdown: its parsed frontmatter
 * `tagName` is a string matching the rule `Markdown.class.json` declares as
 * `$studio.documentMode.componentWhen` (specs/jx-markdown.md §3.1). A source that does not
 * transpile is not a component.
 *
 * @param {string} source - Raw markdown string
 * @returns {boolean}
 */
export function isJxMarkdown(source: string): boolean {
  let tagName: unknown;
  try {
    ({ tagName } = transpileJxMarkdown(source));
  } catch {
    return false;
  }
  return isString(tagName) && COMPONENT_TAG.test(tagName);
}

// ─── Transpiler ─────────────────────────────────────────────────────────────

/**
 * The directive keys that stay on the element definition. Structural keys, `cases` (the companion
 * of `$switch`) and `innerText` (the element's text, which has no attribute), and the element
 * properties whose attribute is spelt differently or that both renderers already write.
 */
const ELEMENT_LEVEL_KEYS = new Set([
  "style",
  "children",
  "cases",
  "textContent",
  "innerText",
  "innerHTML",
  "id",
  "className",
  "hidden",
  "tabIndex",
  "lang",
  "dir",
]);

/**
 * Whether a directive attribute stays on the element definition (jx-markdown.md §6.6) rather than
 * going into `attributes`. Structural keys and element properties are a fixed set, `$` keys are Jx
 * keywords, and handlers (any key beginning `on`) are tested as the renderers test them (spec.md
 * §4.3). Every other key is an HTML attribute.
 *
 * @param {string} key
 * @returns {boolean}
 */
export function isElementLevelKey(key: string): boolean {
  return ELEMENT_LEVEL_KEYS.has(key) || key.startsWith("$") || key.startsWith("on");
}

/**
 * Elements with phrasing content model — cannot contain <p> elements. When these appear as
 * container directives, paragraph children from the markdown parser are unwrapped (their inline
 * children promoted directly).
 */
export const PHRASING_ELEMENTS: ReadonlySet<string> = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "span",
  "a",
  "em",
  "strong",
  "b",
  "i",
  "u",
  "s",
  "small",
  "sub",
  "sup",
  "mark",
  "abbr",
  "cite",
  "q",
  "dfn",
  "time",
  "var",
  "samp",
  "kbd",
  "data",
  "code",
  "label",
  "button",
  "legend",
  "summary",
  "dt",
]);

/**
 * Route directive attributes to their correct Jx locations. The whole §6.6 rule, identical for
 * every element.
 *
 * @param {Record<string, string>} attrs
 * @returns {{
 *   props: Record<string, string | boolean | ExpandedAttributes>;
 *   attributes: Record<string, JxAttributeValue>;
 * }}
 */
function routeAttributes(attrs: Record<string, string>) {
  const expanded = expandDotPaths(attrs);

  // Apply style-key mapping (pseudo-classes, media queries) to the style sub-object
  const { style } = expanded;
  if (isNonNullObject(style)) {
    expanded.style = applyStyleKeyMapping(style);
  }

  const props: Record<string, string | boolean | ExpandedAttributes> = {};
  const attributes: Record<string, JxAttributeValue> = {};

  for (const [key, value] of Object.entries(expanded)) {
    if (isElementLevelKey(key)) {
      // A bare `hidden` is `true`, as the attribute is in HTML.
      props[key] = key === "hidden" && value === "" ? true : value;
    } else {
      attributes[key] = attributeValue(value);
    }
  }

  return { attributes, props };
}

/**
 * A routed directive attribute as an element's `attributes` map holds it.
 *
 * @param {string | ExpandedAttributes} value
 * @returns {JxAttributeValue}
 */
function attributeValue(value: string | ExpandedAttributes): JxAttributeValue {
  /* SAFETY: a directive attribute is a string unless its key was dotted. The dotted form that
     means something here is `name.ref="#/…"`, which `jxKey` expands to `{ $ref }`, a JxRef
     binding. Any other nested object is carried into the map verbatim, as it always has been, so
     the serializer can write the same dotted key back; the attribute type does not model it. */
  return value as JxAttributeValue;
}

/** Mdast node-type → Jx tagName mapping. */
const JX_TAG_MAP = new Map<string, (n: MdastNode) => string>([
  ["blockquote", () => "blockquote"],
  ["break", () => "br"],
  ["code", () => "pre"],
  ["delete", () => "del"],
  ["emphasis", () => "em"],
  ["heading", (n: MdastNode) => `h${n.depth}`],
  ["image", () => "img"],
  ["inlineCode", () => "code"],
  ["link", () => "a"],
  ["list", (n: MdastNode) => (n.ordered ? "ol" : "ul")],
  ["listItem", () => "li"],
  ["paragraph", () => "p"],
  ["strong", () => "strong"],
  ["table", () => "table"],
  ["tableCell", (n: MdastNode) => (n.isHeader ? "th" : "td")],
  ["tableRow", () => "tr"],
  ["thematicBreak", () => "hr"],
]);

/**
 * Give an element its converted content: a lone string becomes `textContent`, anything else
 * non-empty becomes `children`.
 *
 * @param {JxElement} el - Mutated in place
 * @param {(JxElement | string)[]} children
 */
function setContent(el: JxElement, children: (JxElement | string)[]) {
  const [only] = children;
  if (children.length === 1 && isString(only)) {
    el.textContent = only;
  } else if (children.length > 0) {
    el.children = children;
  }
}

/**
 * Convert a standard mdast node to a Jx element definition.
 *
 * @param {MdastNode | null | undefined} node - A missing node converts to null
 * @returns {JxElement | string | (JxElement | string)[] | null} Jx element or null
 */
export function mdastNodeToJx(node: MdastNode | null | undefined) {
  if (!node) {
    return null;
  }

  if (node.type === "yaml" || node.type === "toml") {
    return null;
  }

  if (
    node.type === "containerDirective" ||
    node.type === "leafDirective" ||
    node.type === "textDirective"
  ) {
    return directiveToJx(node);
  }

  if (node.type === ALERT_NODE) {
    // SAFETY: `transformAlerts` is the only producer of a `jxAlert` node, and it builds each one as
    // A complete AlertNode (`alert`, `element` and `titleNodes` all set).
    return alertToJx(node as AlertNode);
  }

  if (node.type === "text") {
    return node.value ?? null;
  }

  if (node.type === "html") {
    if (node.value) {
      return htmlToJx(node.value);
    }
    return null;
  }

  // A reference `resolveReferences` has not rewritten (a hand-built tree, or a single-node call)
  // Keeps its text rather than vanishing with it.
  if (node.type === "linkReference") {
    return convertChildren(node.children ?? []);
  }
  if (node.type === "imageReference") {
    return node.alt ?? "";
  }

  if (node.type === "footnoteReference") {
    return footnoteReferenceToJx(node);
  }

  const tagFn = JX_TAG_MAP.get(node.type);
  if (!tagFn) {
    return null;
  }

  const tag = tagFn(node);
  const el: JxElement = { tagName: tag };

  switch (node.type) {
    case "heading":
    case "paragraph":
    case "emphasis":
    case "strong":
    case "delete":
    case "blockquote":
    case "tableRow":
    case "tableCell": {
      setContent(el, convertChildren(node.children ?? []));
      break;
    }

    case "listItem": {
      return listItemToJx(node, listItemLoose(node));
    }

    case "inlineCode": {
      el.textContent = node.value ?? null;
      break;
    }

    case "link": {
      el.attributes = { href: node.url ?? "" };
      if (node.title) {
        el.attributes.title = node.title;
      }
      setContent(el, convertChildren(node.children ?? []));
      break;
    }

    case "image": {
      el.attributes = { alt: node.alt ?? "", src: node.url ?? "" };
      if (node.title) {
        el.attributes.title = node.title;
      }
      break;
    }

    case "list": {
      if (node.children && node.children.length > 0) {
        const loose = listLoose(node);
        el.children = node.children.flatMap<JxElement | string>((item) => {
          const converted =
            item.type === "listItem" ? listItemToJx(item, loose) : mdastNodeToJx(item);
          return converted ?? [];
        });
        if (node.children.some((item) => isBoolean(item.checked))) {
          el.className = "contains-task-list";
        }
      }
      if (node.start != null && node.start !== 1) {
        el.attributes = { start: String(node.start) };
      }
      break;
    }

    case "code": {
      const code: JxElement = { tagName: "code", textContent: node.value ?? null };
      if (node.lang) {
        code.className = `language-${node.lang}`;
      }
      el.children = [code];
      break;
    }

    case "thematicBreak":
    case "break": {
      break;
    }

    case "table": {
      const rows = convertChildren(node.children ?? []);
      alignCells(rows, node.align);
      // GFM's first table row is the header row, but mdast does not mark its cells — retag them
      // To <th> so the <thead> carries real column headers (assistive tech relies on this).
      const [headerRow] = rows;
      if (isNonNullObject(headerRow) && Array.isArray(headerRow.children)) {
        for (const cell of headerRow.children) {
          if (isNonNullObject(cell) && cell.tagName === "td") {
            cell.tagName = "th";
          }
        }
      }
      const sections: JxElement[] = [];
      if (headerRow !== undefined) {
        sections.push({ children: [headerRow], tagName: "thead" });
      }
      if (rows.length > 1) {
        sections.push({ children: rows.slice(1), tagName: "tbody" });
      }
      el.children = sections;
      break;
    }
    default: {
      break;
    }
  }

  return el;
}

/**
 * Convert an alert (`> [!NOTE]`, rewritten by `transformAlerts` before conversion) to a Jx element.
 *
 * Two shapes, chosen by the content type's `alerts` option. A type mapped to an element renders as
 * exactly what `:::that-element` would have produced, with the alert type at `data-alert` and any
 * author title at `data-title`, so the component owns its own look and its own title. A type with
 * no mapping gets built-in markup that stands alone: a `div` with `role="note"` whose first child
 * is a visible title paragraph, and class hooks (`jx-alert`, `jx-alert-<type>`, `jx-alert-title`)
 * for the page's stylesheet. The title is a `p`, not a heading, so a callout never lands in the
 * table of contents or in the search index's section list.
 *
 * @param {AlertNode} node
 * @returns {JxElement}
 */
function alertToJx(node: AlertNode): JxElement {
  const body = convertChildren(node.children ?? []);

  if (node.element) {
    const attributes = node.titleNodes
      ? { "data-alert": node.alert, "data-title": inlineText(node.titleNodes).trim() }
      : { "data-alert": node.alert };
    const el: JxElement = { attributes, tagName: node.element };
    if (body.length > 0) {
      el.children = body;
    }
    return el;
  }

  const title: JxElement = { className: "jx-alert-title", tagName: "p" };
  if (node.titleNodes) {
    const inline = convertChildren(node.titleNodes);
    const [only] = inline;
    if (inline.length === 1 && isString(only)) {
      title.textContent = only;
    } else {
      title.children = inline;
    }
  } else {
    title.textContent =
      DEFAULT_ALERT_TITLES[node.alert] ??
      `${node.alert.charAt(0).toUpperCase()}${node.alert.slice(1)}`;
  }
  return {
    attributes: { "data-alert": node.alert, role: "note" },
    children: [title, ...body],
    className: `jx-alert jx-alert-${node.alert}`,
    tagName: "div",
  };
}

/** The void elements: the only ones without a hyphen that a bare `:name` can mean. */
const BARE_VOID_ELEMENTS: ReadonlySet<string> = new Set([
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
  "source",
  "track",
  "wbr",
]);

/**
 * HTML's custom element name: a lowercase letter first, a hyphen, no uppercase (`30am-5pm` is a
 * time).
 */
const CUSTOM_ELEMENT_NAME = /^[a-z][^A-Z]*-/;

/**
 * Whether a text directive written with no label and no attributes names an element: a void element
 * or a custom element. Anything else is a colon in prose (`note:this`, `10:30am`, `:D`), which read
 * as an element would drop the words from the page (jx-markdown.md §4.3).
 */
export function isBareDirectiveElement(name: string): boolean {
  return CUSTOM_ELEMENT_NAME.test(name) || BARE_VOID_ELEMENTS.has(name);
}

/** Whether `node` is a text directive that is really a colon and the word after it. */
function isProseColon(node: MdastNode): boolean {
  if (node.type !== "textDirective") {
    return false;
  }
  const name = node.name ?? "";
  /* SAFETY: remark-parse gives every node a unist position; `MdastNode` types it `unknown`. */
  const position = node.position as
    | { start: { offset?: number }; end: { offset?: number } }
    | undefined;
  const start = position?.start.offset;
  const end = position?.end.offset;
  // Only the source tells `:name` from `:name[]`; a node built in code has no position.
  return (
    start !== undefined &&
    end !== undefined &&
    end - start === name.length + 1 &&
    !isBareDirectiveElement(name)
  );
}

/** Put every prose colon under `node` back into its text, joined to the text around it. */
export function restoreProseColons(node: MdastNode) {
  if (!node.children) {
    return;
  }
  const out: MdastNode[] = [];
  let restored = false;
  for (const child of node.children) {
    restoreProseColons(child);
    const colon = isProseColon(child);
    const next: MdastNode = colon ? { type: "text", value: `:${child.name}` } : child;
    const last = out.at(-1);
    if ((colon || restored) && next.type === "text" && last?.type === "text") {
      out[out.length - 1] = { type: "text", value: `${last.value ?? ""}${next.value ?? ""}` };
    } else {
      out.push(next);
    }
    restored = colon;
  }
  node.children = out;
}

/**
 * Convert a directive mdast node to a Jx element. A text or leaf directive's bracketed label is its
 * inline content (jx-markdown.md §4.2): one text run becomes `textContent`, anything else
 * `children`. A container directive's body is its block content.
 *
 * @param {MdastNode} node
 * @returns {JxElement}
 */
function directiveToJx(node: MdastNode) {
  /* SAFETY: mdastNodeToJx routes only container, leaf and text directive nodes here, and
     remark-directive gives every one of them a `name`: the syntax has no nameless directive. */
  const name = node.name as string;

  // Prototype directive (e.g. `:::Array`) → `{ $prototype: name, ... }` with no tagName.
  if (PROTOTYPE_DIRECTIVE_NAMES.has(name)) {
    return prototypeDirectiveToJx(node, name);
  }

  const el: JxElement = { tagName: name };

  if (node.attributes && Object.keys(node.attributes).length > 0) {
    const { props, attributes } = routeAttributes(node.attributes);
    // A bare or dotted `props` is already `$props` by this point (`expandDotPaths`).
    Object.assign(el, props);
    if (Object.keys(attributes).length > 0) {
      el.attributes = attributes;
    }
  }

  if (node.type === "textDirective" || node.type === "leafDirective") {
    if (node.children && node.children.length > 0) {
      setContent(el, convertChildren(node.children));
    }
    return el;
  }

  if (node.children && node.children.length > 0) {
    const kids = PHRASING_ELEMENTS.has(name) ? unwrapParagraphs(node.children) : node.children;
    const jxChildren = convertChildren(kids);

    // Don't overwrite children if already set as an object by dot-path attributes
    // (e.g. children.prototype="Array" children.items.ref="..."): a descriptor object stays.
    if (!isNonNullObject(el.children) || Array.isArray(el.children)) {
      setContent(el, jxChildren);
    }
  }

  return el;
}

/**
 * Convert a prototype directive (e.g. `:::Array`) to a tagName-less `$prototype` node. Attributes
 * (items/filter/sort, dot-path expanded) become element-level props; the single nested child is the
 * `map` template.
 *
 * @param {MdastNode} node
 * @param {string} name - The directive's name, which is the prototype's
 * @returns {JxElement}
 */
function prototypeDirectiveToJx(node: MdastNode, name: string) {
  const el: JxElement = { $prototype: name };

  if (node.attributes && Object.keys(node.attributes).length > 0) {
    const expanded = expandDotPaths(node.attributes);
    for (const [key, value] of Object.entries(expanded)) {
      // The prototype is carried by the directive name; ignore any redundant attribute form.
      if (key === "$prototype") {
        continue;
      }
      el[key] = value;
    }
  }

  const children = convertChildren(node.children ?? []);
  const template = children.find((c): c is JxElement => !isString(c));
  if (template) {
    el.map = template;
  }
  return el;
}

/**
 * Splice each paragraph among `nodes` into its inline children, as a phrasing element or a tight
 * list item holds its text.
 *
 * @param {MdastNode[]} nodes
 * @returns {MdastNode[]}
 */
function unwrapParagraphs(nodes: MdastNode[]): MdastNode[] {
  return nodes.flatMap((child) => (child.type === "paragraph" ? (child.children ?? []) : [child]));
}

/**
 * Convert an array of mdast children to Jx elements/strings.
 *
 * A run holding raw HTML converts as one document (see {@link convertHtmlRun}), so a start tag and
 * its end tag, which micromark emits as separate `html` nodes, wrap what lies between them.
 *
 * @param {MdastNode[]} [children] - Absent converts to no children
 * @returns {(JxElement | string)[]}
 */
export function convertChildren(children?: MdastNode[]): (JxElement | string)[] {
  if (!children) {
    return [];
  }
  if (children.some((n) => n.type === "html" && n.value)) {
    return convertHtmlRun(children);
  }
  return convertEach(children);
}

/** Convert each node alone, flattening the arrays raw HTML yields and dropping the nulls. */
function convertEach(children: MdastNode[]): (JxElement | string)[] {
  return children.flatMap<JxElement | string>((n) => mdastNodeToJx(n) ?? []);
}

const SLOT_TAG = "jx-md-slot";

/**
 * Convert a sibling run that holds raw HTML. The run is joined into one HTML string, each `html`
 * value verbatim and every other node as a placeholder element, and parsed once, so the HTML parser
 * decides nesting and implicit closing. Each placeholder is then replaced by its node's own
 * conversion. A placeholder the parser did not keep as an element (raw text inside a `textarea`, an
 * unfinished tag) sends the run back to converting each node alone, so no Markdown is lost.
 *
 * @param {MdastNode[]} children
 * @returns {(JxElement | string)[]}
 */
function convertHtmlRun(children: MdastNode[]): (JxElement | string)[] {
  const slots = new Map<number, (JxElement | string)[]>();
  let source = "";
  for (const [index, node] of children.entries()) {
    if (node.type === "html") {
      source += node.value ?? "";
      continue;
    }
    const converted = mdastNodeToJx(node);
    if (converted == null) {
      continue;
    }
    slots.set(index, Array.isArray(converted) ? converted : [converted]);
    source += `<${SLOT_TAG} data-i="${index}"></${SLOT_TAG}>`;
  }
  const found = new Set<number>();
  const filled = fillSlots(htmlToJx(source), slots, found);
  return found.size === slots.size ? filled : convertEach(children);
}

/**
 * Replace the placeholders among `nodes` with the content they stand for, depth first.
 *
 * @param {(JxElement | string)[]} nodes
 * @param {Map<number, (JxElement | string)[]>} slots
 * @param {Set<number>} found - Receives the index of every placeholder met
 * @returns {(JxElement | string)[]}
 */
function fillSlots(
  nodes: (JxElement | string)[],
  slots: Map<number, (JxElement | string)[]>,
  found: Set<number>,
): (JxElement | string)[] {
  const out: (JxElement | string)[] = [];
  for (const node of nodes) {
    if (isString(node)) {
      out.push(node);
    } else if (node.tagName === SLOT_TAG) {
      const index = Number(node.attributes?.["data-i"]);
      found.add(index);
      out.push(...(slots.get(index) ?? []));
    } else {
      if (Array.isArray(node.children)) {
        const kids = fillSlots(node.children, slots, found);
        delete node.children;
        setContent(node, kids);
      }
      out.push(node);
    }
  }
  return out;
}

// ─── References, footnotes, lists ───────────────────────────────────────────

/** What `resolveReferences` records on a footnote reference it numbered. */
interface FootnoteMark {
  id: string;
  ordinal: number;
  refId: string;
}

/** A footnote definition and the reference ids that cite it, in document order. */
interface FootnoteNote {
  id: string;
  definition: MdastNode;
  refIds: string[];
}

/** The numbered mark of a footnote reference, or `undefined` when it was never resolved. */
function footnoteMark(node: MdastNode): FootnoteMark | undefined {
  const { data } = node;
  if (isNonNullObject(data) && "jxFootnote" in data) {
    // SAFETY: `resolveReferences` is the only writer of `jxFootnote`, and it stores a FootnoteMark.
    return data.jxFootnote as FootnoteMark;
  }
  return undefined;
}

/**
 * Resolve the tree's references in place, before conversion (CommonMark's link reference
 * definitions, GFM footnotes).
 *
 * `definition` nodes are collected by `identifier`, which mdast has already case-folded and
 * whitespace-normalized, and the first one wins. Each `linkReference` or `imageReference` is
 * rewritten to the `link` or `image` it denotes. Each `footnoteReference` that has a definition is
 * numbered in document order and marked.
 *
 * @param {MdastNode} tree - Mutated in place
 * @returns {FootnoteNote[]} The notes to render: referenced ones by ordinal, then the unreferenced
 *   ones in source order
 */
export function resolveReferences(tree: MdastNode): FootnoteNote[] {
  const definitions = new Map<string, MdastNode>();
  const notes = new Map<string, FootnoteNote>();

  const collect = (node: MdastNode) => {
    const id = node.identifier ?? "";
    if (node.type === "definition" && !definitions.has(id)) {
      definitions.set(id, node);
    } else if (node.type === "footnoteDefinition" && !notes.has(id)) {
      notes.set(id, { definition: node, id: encodeURIComponent(id), refIds: [] });
    }
    for (const child of node.children ?? []) {
      collect(child);
    }
  };
  collect(tree);

  const ordinals: FootnoteNote[] = [];
  const rewrite = (node: MdastNode) => {
    const id = node.identifier ?? "";
    const target = definitions.get(id);
    if (node.type === "linkReference" && target) {
      node.type = "link";
      node.url = target.url ?? "";
      node.title = target.title ?? null;
    } else if (node.type === "imageReference" && target) {
      node.type = "image";
      node.url = target.url ?? "";
      node.title = target.title ?? null;
    } else if (node.type === "footnoteReference") {
      const note = notes.get(id);
      if (note) {
        if (note.refIds.length === 0) {
          ordinals.push(note);
        }
        const repeat = note.refIds.length;
        const refId = repeat === 0 ? `fnref-${note.id}` : `fnref-${note.id}-${repeat + 1}`;
        note.refIds.push(refId);
        const mark: FootnoteMark = { id: note.id, ordinal: ordinals.indexOf(note) + 1, refId };
        const data = isNonNullObject(node.data) ? { ...node.data } : {};
        node.data = { ...data, jxFootnote: mark };
      }
    }
    for (const child of node.children ?? []) {
      rewrite(child);
    }
  };
  rewrite(tree);

  return [...ordinals, ...[...notes.values()].filter((note) => note.refIds.length === 0)];
}

/**
 * A footnote reference as `sup > a`, or its literal `[^label]` text when no definition numbered it.
 *
 * @param {MdastNode} node
 * @returns {JxElement | string}
 */
function footnoteReferenceToJx(node: MdastNode): JxElement | string {
  const mark = footnoteMark(node);
  if (!mark) {
    return `[^${node.label ?? node.identifier ?? ""}]`;
  }
  return {
    children: [
      {
        attributes: {
          "data-footnote-ref": "",
          href: `#fn-${mark.id}`,
          role: "doc-noteref",
        },
        id: mark.refId,
        tagName: "a",
        textContent: String(mark.ordinal),
      },
    ],
    tagName: "sup",
  };
}

/** Put `nodes` at the end of a paragraph's content, after one space. */
function appendToParagraph(p: JxElement, nodes: (JxElement | string)[]) {
  const kids: (JxElement | string)[] = isString(p.textContent)
    ? [p.textContent]
    : Array.isArray(p.children)
      ? [...p.children]
      : [];
  const last = kids.at(-1);
  if (isString(last)) {
    kids[kids.length - 1] = `${last} `;
  } else {
    kids.push(" ");
  }
  delete p.textContent;
  p.children = [...kids, ...nodes];
}

/**
 * The trailing `section.footnotes` for the notes `resolveReferences` returned.
 *
 * @param {FootnoteNote[]} notes
 * @returns {JxElement}
 */
function footnoteSection(notes: FootnoteNote[]): JxElement {
  const items = notes.map((note): JxElement => {
    const content = convertChildren(note.definition.children ?? []);
    const backlinks: (JxElement | string)[] = [];
    for (const refId of note.refIds) {
      if (backlinks.length > 0) {
        backlinks.push(" ");
      }
      backlinks.push({
        attributes: {
          "data-footnote-backref": "",
          href: `#${refId}`,
          role: "doc-backlink",
        },
        tagName: "a",
        textContent: "↩",
      });
    }
    if (backlinks.length > 0) {
      const last = content.at(-1);
      if (isNonNullObject(last) && last.tagName === "p") {
        appendToParagraph(last, backlinks);
      } else {
        content.push(...backlinks);
      }
    }
    const li: JxElement = { id: `fn-${note.id}`, tagName: "li" };
    setContent(li, content);
    return li;
  });
  return {
    attributes: { "data-footnotes": "", role: "doc-endnotes" },
    children: [{ children: items, tagName: "ol" }],
    className: "footnotes",
    tagName: "section",
  };
}

/** `listItem.spread`, or whether the item holds more than one block when the parser left it unset. */
function listItemLoose(item: MdastNode): boolean {
  return item.spread ?? (item.children ?? []).length > 1;
}

/** Whether a list renders loose: the list or any of its items is spread (`mdast-util-to-hast`). */
function listLoose(list: MdastNode): boolean {
  return list.spread === true || (list.children ?? []).some((item) => listItemLoose(item));
}

/**
 * A list item as `li`. A tight item holds its text directly; a loose one keeps each paragraph. A
 * task item gets its class and a leading disabled checkbox.
 *
 * @param {MdastNode} node
 * @param {boolean} loose
 * @returns {JxElement}
 */
function listItemToJx(node: MdastNode, loose: boolean): JxElement {
  const el: JxElement = { tagName: "li" };
  const kids = node.children ?? [];
  const content = convertChildren(loose ? kids : unwrapParagraphs(kids));
  if (isBoolean(node.checked)) {
    el.className = "task-list-item";
    const checkbox: JxElement = {
      attributes: node.checked
        ? { checked: "", disabled: "", type: "checkbox" }
        : { disabled: "", type: "checkbox" },
      tagName: "input",
    };
    const [first] = content;
    if (loose && isNonNullObject(first) && first.tagName === "p") {
      const inner: (JxElement | string)[] = isString(first.textContent)
        ? [first.textContent]
        : Array.isArray(first.children)
          ? first.children
          : [];
      delete first.textContent;
      first.children = [checkbox, ...inner];
    } else {
      content.unshift(checkbox);
    }
  }
  setContent(el, content);
  return el;
}

/**
 * Set `style.textAlign` on every cell of an aligned column.
 *
 * @param {(JxElement | string)[]} rows - Converted table rows
 * @param {(string | null)[] | null | undefined} align - `table.align`
 */
function alignCells(rows: (JxElement | string)[], align: (string | null)[] | null | undefined) {
  if (!align) {
    return;
  }
  for (const row of rows) {
    if (!isNonNullObject(row) || !Array.isArray(row.children)) {
      continue;
    }
    for (const [column, cell] of row.children.entries()) {
      const value = align[column];
      if (isNonNullObject(cell) && value) {
        const style = isNonNullObject(cell.style) ? { ...cell.style } : {};
        style.textAlign = value;
        cell.style = style;
      }
    }
  }
}

/**
 * Convert a parsed tree's body: the one conversion `transpileJxMarkdown` and `processMarkdown`
 * share. Frontmatter is dropped, references and footnotes are resolved, and the footnote
 * definitions become one trailing `section`.
 *
 * @param {MdastNode} tree - The root; rewritten in place, so give it a fresh parse
 * @returns {(JxElement | string)[]}
 */
export function mdastRootToJx(tree: MdastNode): (JxElement | string)[] {
  restoreProseColons(tree);
  const notes = resolveReferences(tree);
  const body = (tree.children ?? []).filter((n) => n.type !== "yaml" && n.type !== "toml");
  const children = convertChildren(body);
  if (notes.length > 0) {
    children.push(footnoteSection(notes));
  }
  return children;
}

/**
 * Transpile a Jx Markdown source string into a complete Jx JSON document.
 *
 * Uses the standard remark-parse + remark-frontmatter + remark-directive pipeline (no rehype).
 * Walks the mdast tree and emits a Jx document with the same shape as a .json component file.
 *
 * @param {string} source - Raw markdown string
 * @returns {object} Complete Jx JSON document
 */
export function transpileJxMarkdown(source: string) {
  /* SAFETY: UnifiedProcessor declares only the four methods this pipeline calls (use, parse, runSync,
     stringify) with the signatures unified 11 gives them; it is the processor narrowed, not changed.
     `remark-parse`, `remark-frontmatter` and `remark-parse-frontmatter` are shorthand
     `declare module` entries in the root types.d.ts, so their default imports are `any`; each
     default-exports a unified attacher taking optional JSON settings, the UnifiedPlugin shape. */
  const processor = (unified as () => UnifiedProcessor)()
    .use(remarkParse as UnifiedPlugin)
    .use(remarkFrontmatter as UnifiedPlugin, ["yaml"])
    .use(remarkParseFrontmatter as UnifiedPlugin)
    .use(remarkGfm)
    .use(remarkDirective)
    .use(remarkProseColon);

  const tree = processor.parse(source);
  const vfile: UnifiedFile = { data: {} };
  processor.runSync(tree, vfile);

  const frontmatter = vfile.data.frontmatter ?? {};

  const doc: JxDocument = {};

  // A scalar or sequence front matter spreads exactly as `Object.entries` spreads it; numbers and
  // Booleans have no entries.
  if (!isNumber(frontmatter) && !isBoolean(frontmatter)) {
    for (const [key, value] of Object.entries<JsonValue>(frontmatter)) {
      doc[key] = value;
    }
  }

  const children = mdastRootToJx(tree);

  if (children.length > 0) {
    doc.children = children;
  }

  return doc;
}

// ─── Heading anchors ─────────────────────────────────────────────────────────

/**
 * Slugify a heading's text into an anchor id: normalized, lowercased, punctuation stripped, spaces
 * collapsed to single hyphens. The one algorithm behind rendered heading `id`s, `$toc` entries, and
 * search deep links (specs/parser.md).
 *
 * **NFC first, and that is the whole point of the change** (UAX #15). "Café" typed on macOS is `e` +
 * U+0301; the same word typed on Windows, or pasted from a web page, is U+00E9. They look
 * identical, they compare unequal, and they produced two different anchors — so a link written
 * against one heading silently stopped working when someone re-typed the heading. Normalizing puts
 * both spellings in one form before anything else looks at them.
 *
 * **`toLowerCase`, never `toLocaleLowerCase`.** Locale-sensitive casing would make the same heading
 * produce different anchors in different projects — Turkish maps `I` to `ı`, not `i` — and an
 * anchor is a URL, which belongs to the document rather than to the reader's locale. `İ` (U+0130)
 * is folded to `i` first, because its default lowercase form is the one default case mapping that
 * adds a mark (a combining dot U+0307) the author never wrote.
 *
 * **Combining marks are part of the letter.** A Devanagari vowel sign or virama, a Thai vowel, an
 * Arabic or Hebrew point is written on its letter, so it stays in the anchor. NFC folds the marks
 * that have a precomposed form; the rest stay as marks. A mark whose letter was dropped is dropped
 * with it, and a mark with no letter before it never leads the slug.
 *
 * **Presentation is not spelling.** Variation selectors (U+FE0F after an emoji) and enclosing marks
 * (the keycap U+20E3) choose how a character is drawn, not which word it spells, so they never
 * reach the slug: `❤️ Love` is `love`, `1️⃣ Install` is `1-install`.
 *
 * **`_` stays in the character class deliberately.** The old class was `\w`, which is
 * `[A-Za-z0-9_]`; `\p{L}\p{N}` is the Unicode-aware replacement and does **not** include `_`.
 * Keeping it means this function is **byte-identical on every pure-ASCII heading**, so no existing
 * anchor on an English site moves — `tests/transpile.test.ts` asserts exactly that against a
 * corpus. What changes is only headings that were being mangled anyway.
 *
 * @param {string} text
 * @returns {string}
 */
export function slugifyHeading(text: string) {
  return text
    .normalize("NFC")
    .replaceAll("\u0130", "i")
    .toLowerCase()
    .replaceAll(/[\p{Variation_Selector}\p{Me}]/gu, "")
    .replaceAll(/[^\p{L}\p{N}\p{M}_\s-]\p{M}*|(?<![\p{L}\p{N}\p{M}])\p{M}+/gu, "")
    .replaceAll(/\s+/gu, "-")
    .replaceAll(/-+/g, "-")
    .replaceAll(/^-|-$/g, "");
}

const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

/**
 * Concatenated text of a Jx node: own textContent plus string/element children, depth-first.
 *
 * @param {JxElement | string} node
 * @returns {string}
 */
function jxNodeText(node: JxElement | string): string {
  if (isString(node)) {
    return node;
  }
  let out = isString(node.textContent) ? node.textContent : "";
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      out += jxNodeText(child);
    }
  }
  return out;
}

/**
 * Assign deduplicated slug ids to `h1`–`h6` elements (depth-first, document order) and return the
 * matching table-of-contents entries. The first occurrence of a slug is unsuffixed; repeats get
 * `-2`, `-3`, …. Pre-existing ids are respected and still claim their slug. Because ids and entries
 * come from one walk, rendered anchors and `$toc` agree by construction.
 *
 * @param {(JxElement | string)[] | undefined} children - Jx nodes, mutated in place
 * @returns {TocEntry[]}
 */
export function assignHeadingIds(children?: (JxElement | string)[]): TocEntry[] {
  const entries: TocEntry[] = [];
  const seen = new Map<string, number>();

  function walk(nodes: (JxElement | string)[]) {
    for (const node of nodes) {
      if (!isNonNullObject(node)) {
        continue;
      }
      // Heading extraction reads a literal tag; a chosen one is never a heading (every candidate
      // Would have to be, and the construct exists to vary a WRAPPER), so it is simply not one.
      const tag = isString(node.tagName) ? node.tagName : "";
      if (tag && HEADING_TAGS.has(tag)) {
        const text = jxNodeText(node).trim();
        let id = isString(node.id) && node.id.length > 0 ? node.id : "";
        if (id) {
          seen.set(id, (seen.get(id) ?? 0) + 1);
        } else {
          const base = slugifyHeading(text) || "section";
          const count = seen.get(base) ?? 0;
          id = count === 0 ? base : `${base}-${count + 1}`;
          seen.set(base, count + 1);
          node.id = id;
        }
        entries.push({ depth: Number(tag.slice(1)), id, text });
      }
      if (Array.isArray(node.children)) {
        walk(node.children);
      }
    }
  }

  if (children) {
    walk(children);
  }
  return entries;
}
