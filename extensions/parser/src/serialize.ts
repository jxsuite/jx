/**
 * Jx Markdown Serializer — Browser-safe module
 *
 * The single Jx → markdown serializer, replacing the studio's md-convert and the compiler's
 * compile-markdown. Two modes over a shared tag map:
 *
 * - `roundtrip` (default) — lossless for everything it can express (a `tagName` chosen at render time
 *   cannot be, and throws): YAML frontmatter from non-children doc keys, non-markdown elements
 *   emitted as remark directives with collapsed dot-path attributes. A list or table that holds
 *   what markdown cannot (a repeater, a part with Jx props) is written as directives throughout.
 *   Inverse of `transpileJxMarkdown()`.
 * - `export` — lossy: strips all Jx decoration, unwraps wrapper tags, inlines custom elements via
 *   injected component definitions, evaluates template strings via injected hooks. Produces clean
 *   GFM with no directives or frontmatter.
 *
 * Template evaluation is injected (the compiler passes its static-template evaluator) so this
 * module stays free of compiler dependencies and browser-safe.
 *
 * @module @jxsuite/parser/serialize
 * @license MIT
 */

import { unified } from "unified";
import {
  isJsonObject,
  isNodeObject,
  isNonNullObject,
  isNumber,
  isRef,
  isString,
  isTemplateString,
  tagNameCandidates,
} from "@jxsuite/schema/guards";
import type { TagNameSlot } from "@jxsuite/schema/guards";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import { stringify } from "yaml";
import { htmlToJx } from "@jxsuite/markup/html-to-jx";
import { expandDotPaths } from "./transpile.ts";
import { bodyText, frontmatterText, markdownMarkers, spliceFrontmatter } from "./source-style.ts";
import type { MarkdownMarkers } from "./source-style.ts";
import type {
  JsonObject,
  JsonValue,
  JxAttributeValue,
  JxDocument,
  JxDocumentValue,
  JxElement,
  JxStateDefinition,
} from "@jxsuite/schema/types";
import type { MdastNode, UnifiedPlugin, UnifiedProcessor } from "./types.ts";

/**
 * Static text content of a node. Bound (`$ref`) text has no markdown spelling; the roundtrip writer
 * keeps it as a `textContent.ref` directive attribute instead (see {@link boundText}).
 */
function textOf(el: JxElement | undefined): string | undefined {
  return el && isString(el.textContent) ? el.textContent : undefined;
}

/**
 * A child slot as a document actually holds it. The schema says element or string, but a
 * hand-edited document can leave a number or a null there, and every reader below tolerates both.
 */
type ChildSlot = JxElement | string | number | null | undefined;

/** The child list of a node; the legacy whole-slot repeater (an object) has no list form here. */
function childList(el: JxElement): readonly (JxElement | string)[] {
  return Array.isArray(el.children) ? el.children : [];
}

// ─── Markdown element sets ──────────────────────────────────────────────────
// Source of truth for the `$studio.elements` block in Markdown.class.json — a parser
// Test asserts the two stay in sync.

/**
 * One tag's rule in `$studio.elements.nesting`: the content kinds it admits, or exactly which
 * children.
 */
interface MdNestingRule {
  readonly block?: boolean;
  readonly inline?: boolean;
  readonly directive?: boolean;
  readonly only?: readonly string[];
}

export const MD_ELEMENTS = {
  block: [
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "p",
    "blockquote",
    "ul",
    "ol",
    "li",
    "pre",
    "hr",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
  ],
  inline: ["em", "strong", "del", "code", "a", "img", "br"],
  nesting: {
    _root: { block: true, directive: true, inline: false },
    a: { block: false, directive: false, inline: true },
    blockquote: { block: true, directive: true, inline: false },
    del: { block: false, directive: false, inline: true },
    em: { block: false, directive: false, inline: true },
    h1: { block: false, directive: false, inline: true },
    h2: { block: false, directive: false, inline: true },
    h3: { block: false, directive: false, inline: true },
    h4: { block: false, directive: false, inline: true },
    h5: { block: false, directive: false, inline: true },
    h6: { block: false, directive: false, inline: true },
    li: { block: true, directive: true, inline: true },
    ol: { only: ["li"] },
    p: { block: false, directive: true, inline: true },
    pre: { only: ["code"] },
    strong: { block: false, directive: false, inline: true },
    table: { only: ["thead", "tbody"] },
    tbody: { only: ["tr"] },
    td: { block: false, directive: false, inline: true },
    th: { block: false, directive: false, inline: true },
    thead: { only: ["tr"] },
    tr: { only: ["th", "td"] },
    ul: { only: ["li"] },
  } satisfies Readonly<Record<string, MdNestingRule>>,
  textOnly: ["code"],
  void: ["hr", "br", "img"],
} as const;

/** Markdown-native block tags. */
export const MD_BLOCK: ReadonlySet<string> = new Set(MD_ELEMENTS.block);
/** Markdown-native inline tags. */
export const MD_INLINE: ReadonlySet<string> = new Set(MD_ELEMENTS.inline);
/** All markdown-native tags — everything else serializes as a directive. */
export const MD_ALL: ReadonlySet<string> = new Set([...MD_ELEMENTS.block, ...MD_ELEMENTS.inline]);
/** Tags that cannot contain children. */
export const MD_VOID: ReadonlySet<string> = new Set(MD_ELEMENTS.void);
/** Tags that contain only text. */
export const MD_TEXT_ONLY: ReadonlySet<string> = new Set(MD_ELEMENTS.textOnly);

// ─── Shared tag maps ────────────────────────────────────────────────────────

/** Jx tagName → mdast node-type. */
const TAG_MDAST_MAP = {
  a: "link",
  blockquote: "blockquote",
  br: "break",
  code: "inlineCode",
  del: "delete",
  em: "emphasis",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  hr: "thematicBreak",
  img: "image",
  li: "listItem",
  ol: "list",
  p: "paragraph",
  pre: "code",
  span: "text",
  strong: "strong",
  table: "table",
  tbody: "tbody",
  td: "tableCell",
  th: "tableCell",
  thead: "thead",
  tr: "tableRow",
  ul: "list",
} as const;

/**
 * Whether `tag` reads an entry of {@link TAG_MDAST_MAP}. This is the `in` operator, so an inherited
 * name (`constructor`, `toString`) reads through too, exactly as the plain property lookup it
 * replaces did; such a value matches no mdast case and exports nothing.
 */
function hasMdastType(tag: string): tag is keyof typeof TAG_MDAST_MAP {
  return tag in TAG_MDAST_MAP;
}

/** Wrapper tags unwrapped in export mode — their children are promoted. */
const WRAPPER_TAGS = new Set([
  "div",
  "section",
  "span",
  "nav",
  "header",
  "footer",
  "main",
  "article",
  "aside",
  "figure",
  "figcaption",
  "slot",
]);

/** Tags whose content model is inline (phrasing content). */
const INLINE_CONTENT_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "em",
  "strong",
  "del",
  "a",
  "td",
  "th",
]);

function isInlineType(type: string) {
  return [
    "text",
    "emphasis",
    "strong",
    "delete",
    "inlineCode",
    "link",
    "image",
    "break",
    "footnoteReference",
  ].includes(type);
}

/** Read a fenced-code child's language. Canonical: `className`; legacy: `attributes.class`. */
function codeLang(codeChild: JxElement | undefined): string | null {
  const cls = codeChild?.className ?? codeChild?.attributes?.class ?? "";
  const lang = String(cls).replace("language-", "");
  return lang || null;
}

// ─── Options ────────────────────────────────────────────────────────────────

/** What a host's template evaluator substitutes: a scalar, or `undefined` to keep the original. */
export type TemplateSubstitution = string | number | boolean | undefined;

/** How markdown is written: losslessly for a round trip, or as clean, lossy markdown for export. */
export type SerializeMode = "roundtrip" | "export";

/**
 * Serializer options. `ScopeValue` is whatever the host's `buildScope` puts in a scope (document
 * values unless the host says otherwise): the serializer relays that scope to the same host's
 * `evaluateTemplate` untouched, and otherwise only reads a repeater's `items` out of it.
 */
export interface SerializeOptions<ScopeValue = JxDocumentValue> {
  /** `roundtrip` (default; lossless where expressible) or `export` (lossy clean markdown). */
  mode?: SerializeMode;
  /** Export mode: component definitions for inlining custom elements. */
  componentDefs?: Map<string, JxElement>;
  /**
   * Export mode: evaluate a template string against a scope. Return `undefined` to keep the
   * original string. Hosts inject their own evaluator (the compiler passes its static-template
   * machinery); default keeps templates verbatim.
   */
  evaluateTemplate?: (value: string, scope: Record<string, ScopeValue>) => TemplateSubstitution;
  /** Export mode: build an evaluation scope from state definitions. */
  buildScope?: (state: Record<string, JxStateDefinition>) => Record<string, ScopeValue> | null;
  /** Roundtrip mode: markdown-native tag set; anything else becomes a directive. */
  allowlist?: ReadonlySet<string> | string[];
  /** Roundtrip mode: emit YAML frontmatter from non-children doc keys (default true). */
  frontmatter?: boolean;
  /**
   * Roundtrip mode: the text the document was read from. Every frontmatter key whose value is
   * unchanged keeps its own spelling (quotes, wrapping, block style, comments), and the body is
   * written with the emphasis, strong and bullet markers the source used (`source-style.ts`).
   */
  source?: string;
}

// ═════════════════════════════════════════════════════════════════════════════
// Roundtrip mode — mdast ↔ Jx (lossless, directive fallback)
// ═════════════════════════════════════════════════════════════════════════════

/** Mdast node-type → Jx tagName mapping (canvas-targeted; text → span). */
const MDAST_TAG_MAP = {
  blockquote: () => "blockquote",
  break: () => "br",
  code: () => "pre",
  delete: () => "del",
  emphasis: () => "em",
  heading: (n) => `h${n.depth}`,
  image: () => "img",
  inlineCode: () => "code",
  link: () => "a",
  list: (n) => (n.ordered ? "ol" : "ul"),
  listItem: () => "li",
  paragraph: () => "p",
  strong: () => "strong",
  table: () => "table",
  tableCell: (n) => (n.isHeader ? "th" : "td"),
  tableRow: () => "tr",
  text: () => "span",
  thematicBreak: () => "hr",
} satisfies Readonly<Record<string, (n: MdastNode) => string>>;

/**
 * Whether `type` reads an entry of {@link MDAST_TAG_MAP}. Like {@link hasMdastType} this is the
 * `in` operator, which sees inherited names as the property lookup it replaces did.
 */
function hasJxTagName(type: string): type is keyof typeof MDAST_TAG_MAP {
  return type in MDAST_TAG_MAP;
}

/**
 * An mdast root: the tree {@link jxToMdast} builds and {@link mdastToJx} always converts to an
 * element.
 */
export interface MdastRoot extends MdastNode {
  type: "root";
  children: MdastNode[];
}

/**
 * Convert an mdast tree to a Jx element tree (canvas-targeted: text nodes become spans). Inverse of
 * {@link jxToMdast}. A root always converts to an element; any other node converts to what it maps
 * to, which is `null` for a node type with no Jx form and a string for raw HTML that is only text.
 */
export function mdastToJx(mdast: MdastRoot): JxElement;
export function mdastToJx(mdast: MdastNode): JxElement | string | null;
export function mdastToJx(mdast: MdastNode): JxElement | string | null {
  if (mdast.type === "root") {
    return {
      children: convertMdastChildren(
        (mdast.children ?? []).filter((n) => n.type !== "yaml" && n.type !== "toml"),
      ),
    };
  }
  return convertMdastNode(mdast);
}

/**
 * Convert mdast children, dropping the ones with no Jx form. A hand-built tree can carry holes
 * (`null`) among them, and those are dropped too.
 */
function convertMdastChildren(nodes: readonly (MdastNode | null)[]): (JxElement | string)[] {
  return nodes.flatMap((n) => {
    const converted = convertMdastNode(n);
    return converted ? [converted] : [];
  });
}

function convertMdastNode(node: MdastNode | null): JxElement | string | null {
  if (!node) {
    return null;
  }

  if (
    node.type === "containerDirective" ||
    node.type === "leafDirective" ||
    node.type === "textDirective"
  ) {
    return convertDirective(node);
  }

  if (node.type === "html") {
    if (!node.value) {
      return null;
    }
    const nodes = htmlToJx(node.value);
    const [only] = nodes;
    return nodes.length === 1 && only !== undefined ? only : { children: nodes, tagName: "div" };
  }

  const tagFn = hasJxTagName(node.type) ? MDAST_TAG_MAP[node.type] : undefined;
  if (!tagFn) {
    return null;
  }

  const tag = tagFn(node);
  const el: JxElement = { tagName: tag };

  const childNodes = () => convertMdastChildren(node.children ?? []);
  const flattenOrChildren = () => {
    if (node.children?.length === 1 && node.children[0]!.type === "text") {
      el.textContent = node.children[0]!.value ?? null;
    } else if (node.children?.length) {
      el.children = childNodes();
    }
  };

  switch (node.type) {
    case "heading":
    case "paragraph":
    case "emphasis":
    case "strong":
    case "delete":
    case "tableCell": {
      flattenOrChildren();
      break;
    }

    case "text":
    case "inlineCode": {
      el.textContent = node.value ?? null;
      break;
    }

    case "link": {
      el.attributes = { href: node.url ?? "" };
      if (node.title) {
        el.attributes.title = node.title;
      }
      flattenOrChildren();
      break;
    }

    case "image": {
      el.attributes = { alt: node.alt ?? "", src: node.url ?? "" };
      if (node.title) {
        el.attributes.title = node.title;
      }
      break;
    }

    case "blockquote":
    case "listItem":
    case "tableRow": {
      if (node.children?.length) {
        el.children = childNodes();
      }
      break;
    }

    case "list": {
      if (node.children?.length) {
        el.children = childNodes();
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
      const [headRow, ...bodyRows] = childNodes();
      const sections: JxElement[] = [];
      if (headRow !== undefined) {
        sections.push({ children: [headRow], tagName: "thead" });
      }
      if (bodyRows.length > 0) {
        sections.push({ children: bodyRows, tagName: "tbody" });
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

function convertDirective(node: MdastNode): JxElement {
  // Prototype directive (e.g. `:::Array`) → `{ $prototype: name, ... }`, tagName dropped.
  if (node.name && PROTOTYPE_DIRECTIVE_NAMES.has(node.name)) {
    return prototypeDirectiveToJx(node, node.name);
  }

  const el: JxElement = { tagName: node.name ?? "div" };
  if (node.attributes && Object.keys(node.attributes).length > 0) {
    el.attributes = { ...node.attributes };
  }
  if (node.type === "textDirective") {
    if (node.children?.length === 1 && node.children[0]!.type === "text") {
      el.textContent = node.children[0]!.value ?? null;
    } else if (node.children?.length) {
      el.children = convertMdastChildren(node.children);
    }
  } else if (node.type === "containerDirective" && node.children?.length) {
    el.children = convertMdastChildren(node.children);
  }
  return el;
}

/**
 * Roundtrip md → Jx for a prototype directive (e.g. `:::Array`): name → `$prototype` (tagName
 * dropped), dot-path attributes expanded (items/filter/sort), single nested child → `map`.
 */
function prototypeDirectiveToJx(node: MdastNode, name: string): JxElement {
  const el: JxElement = { $prototype: name };
  if (node.attributes && Object.keys(node.attributes).length > 0) {
    const expanded = expandDotPaths(node.attributes);
    for (const [key, value] of Object.entries(expanded)) {
      if (key === "$prototype") {
        continue;
      }
      /* SAFETY: expandDotPaths nests the directive's attribute strings under their dot-path
         segments, so every value it returns is a string or an object of those: JSON. */
      el[key] = value as JsonValue;
    }
  }
  if (node.children?.length) {
    const template = convertMdastChildren(node.children).find((child) => isNodeObject(child));
    if (template) {
      el.map = template;
    }
  }
  return el;
}

// ─── Roundtrip: Jx → mdast ───────────────────────────────────────────────────

/**
 * Convert a Jx element tree to an mdast tree (lossless: non-markdown elements become directives).
 * Inverse of {@link mdastToJx}.
 */
export function jxToMdast(
  jx: JxElement,
  opts: Pick<SerializeOptions, "allowlist"> = {},
): MdastRoot {
  const allowlist = normalizeAllowlist(opts.allowlist);
  const children = childList(jx).flatMap((child) => {
    const section = asElement(child);
    if (section && isFootnoteSection(section)) {
      return footnoteDefinitions(section, (kids) => convertJxChildren(kids, true, allowlist));
    }
    return convertJxChildren([child], true, allowlist);
  });
  return { children, type: "root" };
}

/** Convert Jx children to mdast, dropping the ones with no mdast form. */
function convertJxChildren(
  children: readonly ChildSlot[],
  isBlock: boolean,
  allowlist: ReadonlySet<string>,
): MdastNode[] {
  return children.flatMap((child) => {
    const converted = convertJxNode(child, isBlock, allowlist);
    return converted ? [converted] : [];
  });
}

/**
 * An attribute as mdast text: a string as written, any other truthy value stringified (which is how
 * remark-stringify prints it), and nothing else as empty.
 */
function attributeText(value: JxAttributeValue | undefined): string {
  return isString(value) ? value : value ? String(value) : "";
}

/** An attribute as an mdast `title`: like {@link attributeText}, but absent rather than empty. */
function attributeTitle(value: JxAttributeValue | undefined): string | null {
  return isString(value) ? value : value ? String(value) : null;
}

function normalizeAllowlist(allowlist?: ReadonlySet<string> | string[]): ReadonlySet<string> {
  if (!allowlist) {
    return MD_ALL;
  }
  return allowlist instanceof Set ? allowlist : new Set(allowlist);
}

/** Whether an element's `textContent` is a binding (an object) rather than static text. */
function boundText(el: JxElement): boolean {
  return isNonNullObject(el.textContent);
}

/**
 * Elements whose content HTML reads as raw text. Their code is not Markdown, so a directive body
 * would escape it and read it back as a paragraph: it stays a `textContent` attribute instead.
 */
const RAW_TEXT_ELEMENTS = new Set(["script", "style"]);

function isRawText(el: JxElement): boolean {
  return isString(el.tagName) && RAW_TEXT_ELEMENTS.has(el.tagName);
}

/** An element's static text (a string or number `textContent`), or `undefined`. */
function staticText(el: JxElement): string | undefined {
  return isString(el.textContent) || isNumber(el.textContent) ? String(el.textContent) : undefined;
}

/** Check if a Jx element has properties beyond the mdast-compatible ones. */
function hasJxProps(el: JxElement) {
  if (boundText(el)) {
    return true;
  }
  // A computed-children template has no Markdown spelling, so even a `p` needs a directive to hold it.
  if (isTemplateString(el.children)) {
    return true;
  }
  for (const key of Object.keys(el)) {
    if (
      key === "tagName" ||
      key === "children" ||
      key === "textContent" ||
      key === "innerHTML" ||
      key === "attributes"
    ) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * The attributes each markdown-native tag can state in markdown syntax: a link's `href` and
 * `title`, an image's `src`, `alt` and `title`, an ordered list's `start`. Any other attribute (an
 * image's `width` and `height`, a heading's `id`) has no markdown spelling, so an element that
 * carries one is written as a directive, which keeps every attribute, rather than as markdown that
 * would drop it.
 */
const MD_ATTRIBUTES = new Map([
  ["a", new Set(["href", "title"])],
  ["img", new Set(["alt", "src", "title"])],
  ["ol", new Set(["start"])],
]);

/** Whether every attribute an element carries has a markdown spelling for its tag. */
function hasOnlyMarkdownAttributes(el: JxElement, tag: string): boolean {
  const allowed = MD_ATTRIBUTES.get(tag);
  return Object.keys(el.attributes ?? {}).every((name) => allowed?.has(name) ?? false);
}

/**
 * The parts of a table. They are markdown only inside a table GFM can write ({@link isGfmTable}),
 * which converts them itself; met anywhere else (a directive table's `tbody`, a stray `tr`) they
 * are directives, since they have no markdown form of their own.
 */
const TABLE_PARTS: ReadonlySet<string> = new Set(["tbody", "td", "th", "thead", "tr"]);

/** A table part's children, without the whitespace an HTML source left between its tags. */
function partChildren(el: JxElement): (JxElement | string)[] {
  return childList(el).filter((child) => !isString(child) || child.trim() !== "");
}

/** `slot` as a plain element of `tag`: no attributes and no Jx props, or `null`. */
function plainPart(slot: JxElement | string | undefined, tag: string): JxElement | null {
  if (slot === undefined || isString(slot) || slot.tagName !== tag) {
    return null;
  }
  const attributes = Object.keys(slot.attributes ?? {});
  return attributes.length === 0 && !hasJxProps(slot) ? slot : null;
}

/** Whether a table cell holds only what a GFM cell can: one line of inline content. */
function isGfmCell(cell: JxElement): boolean {
  if (cell.textContent != null) {
    return !String(cell.textContent).includes("\n");
  }
  return childList(cell).every((child) =>
    isString(child)
      ? !child.includes("\n")
      : isString(child.tagName) && (MD_INLINE.has(child.tagName) || child.tagName === "span"),
  );
}

/** A row's cells when every one is a plain `cellTag` holding GFM cell content, else `null`. */
function gfmRowCells(row: JxElement | string | undefined, cellTag: string): JxElement[] | null {
  const tr = plainPart(row, "tr");
  if (!tr || tr.textContent != null) {
    return null;
  }
  const cells: JxElement[] = [];
  for (const slot of partChildren(tr)) {
    const cell = plainPart(slot, cellTag);
    if (!cell || !isGfmCell(cell)) {
      return null;
    }
    cells.push(cell);
  }
  return cells.length > 0 ? cells : null;
}

/**
 * The rows of a table GFM can write and read back as the same element tree, or `null`: a `thead`
 * holding one row of `th` cells, then optionally a `tbody` whose every row has as many `td` cells,
 * none of them carrying an attribute or anything but one line of inline content. That is exactly
 * the shape the parser makes of a pipe table. Any other table (no header row, `td` cells in the
 * head, a caption, a class) would come back as a different tree, so it stays a directive.
 */
function gfmTableRows(el: JxElement): { head: JxElement[]; body: JxElement[][] } | null {
  if (el.textContent != null) {
    return null;
  }
  const [headSlot, bodySlot, ...rest] = partChildren(el);
  const thead = plainPart(headSlot, "thead");
  if (!thead || rest.length > 0) {
    return null;
  }
  const headRows = partChildren(thead);
  const head = headRows.length === 1 ? gfmRowCells(headRows[0], "th") : null;
  if (!head) {
    return null;
  }
  if (bodySlot === undefined) {
    return { body: [], head };
  }
  const tbody = plainPart(bodySlot, "tbody");
  const rows = tbody ? partChildren(tbody) : [];
  const body: JxElement[][] = [];
  for (const row of rows) {
    const cells = gfmRowCells(row, "td");
    if (!cells || cells.length !== head.length) {
      return null;
    }
    body.push(cells);
  }
  return body.length > 0 ? { body, head } : null;
}

/**
 * The children each list and table tag holds in markdown, read from the nesting rules Studio shares
 * so the serializer and the editor name the same parts.
 */
const NATIVE_PARTS: Readonly<Record<string, ReadonlySet<string>>> = Object.fromEntries(
  (["ul", "ol", "table", "thead", "tbody", "tr"] as const).map((tag) => [
    tag,
    new Set<string>(MD_ELEMENTS.nesting[tag].only),
  ]),
);

/** The list and table parts: written as markdown only inside a native list or table. */
const PART_TAGS: ReadonlySet<string> = new Set([
  ...MD_ELEMENTS.nesting.ul.only,
  ...MD_ELEMENTS.nesting.ol.only,
  ...MD_ELEMENTS.nesting.table.only,
  ...MD_ELEMENTS.nesting.thead.only,
  ...MD_ELEMENTS.nesting.tbody.only,
  ...MD_ELEMENTS.nesting.tr.only,
]);

/** A child slot as an element, or `undefined` for a string, number, null or other non-object. */
function elementOf(slot: ChildSlot | JxDocumentValue): JxElement | undefined {
  if (!isNonNullObject(slot)) {
    return undefined;
  }
  /* SAFETY: a non-null object in a child slot is an element by contract; every reader of it
     tolerates the odd object a hand-edited document leaves there. */
  return slot as JxElement;
}

/**
 * Whether a list or table can be written as markdown without losing a child. Anything its markdown
 * form cannot hold (a repeater, a part with Jx props, a bound `textContent`, a `children` object)
 * sends the whole element to a directive, because markdown has no way to place a directive between
 * list items or table rows. Whitespace-only strings do not count: both native writers drop them.
 */
function holdsNatively(el: JxElement, allowlist: ReadonlySet<string>): boolean {
  const parts = isString(el.tagName) ? NATIVE_PARTS[el.tagName] : undefined;
  if (!parts || el.children === undefined) {
    return true;
  }
  if (!Array.isArray(el.children)) {
    return false;
  }
  return el.children.every((child) => {
    if (isString(child)) {
      return child.trim() === "";
    }
    const raw = elementOf(child);
    // A GFM task item or aligned cell carries the transpiler's decoration, not a Jx prop.
    const part = raw && plainGfm(raw);
    const partTag = part?.tagName;
    return (
      part !== undefined &&
      isString(partTag) &&
      parts.has(partTag) &&
      allowlist.has(partTag) &&
      !hasJxProps(part) &&
      holdsNatively(part, allowlist)
    );
  });
}

/**
 * Whether children are one run of inline content: each a string, a number, or an element that is
 * not an allowlisted markdown block and holds only such content, with at least one text or markdown
 * inline anchor so an item holding only components stays a container.
 */
function isInlineOnly(children: readonly ChildSlot[], allowlist: ReadonlySet<string>): boolean {
  const phrasing = (child: ChildSlot): boolean => {
    if (isString(child) || isNumber(child)) {
      return true;
    }
    const el = elementOf(child);
    if (!el) {
      return false;
    }
    const tag = isString(el.tagName) ? el.tagName : "";
    if (MD_INLINE.has(tag)) {
      return true;
    }
    if (MD_BLOCK.has(tag) && allowlist.has(tag)) {
      return false;
    }
    return !Array.isArray(el.children) || el.children.every((c) => phrasing(c));
  };
  const anchored = (child: ChildSlot): boolean =>
    isString(child) || isNumber(child) || MD_INLINE.has(String(elementOf(child)?.tagName));
  return children.every((c) => phrasing(c)) && children.some((c) => anchored(c));
}

/** Block children of a directive: parts are directives, the rest as usual, blanks dropped. */
function blockChildren(
  children: readonly ChildSlot[],
  allowlist: ReadonlySet<string>,
): MdastNode[] {
  return children.flatMap((child) => {
    if (isString(child) && child.trim() === "") {
      return [];
    }
    const converted = blockChild(child, allowlist);
    return converted ? [converted] : [];
  });
}

/** One block child of a directive: a list or table part is always a directive here. */
function blockChild(child: ChildSlot | JxDocumentValue, allowlist: ReadonlySet<string>) {
  const el = elementOf(child);
  if (el && PART_TAGS.has(String(el.tagName))) {
    return partToDirective(el, allowlist);
  }
  return convertJxNode(
    el ?? (isString(child) || isNumber(child) ? child : undefined),
    true,
    allowlist,
  );
}

// ─── GFM decoration: footnotes, task items, column alignment, looseness ─────

/** An element child slot as an element, or `undefined` for a string or number. */
function asElement(slot: JxDocumentValue | undefined): JxElement | undefined {
  return isNodeObject(slot) ? slot : undefined;
}

/** Whether `el` is `a` carrying the attribute `name`. */
function isAnchorWith(el: JxElement | undefined, name: string): el is JxElement {
  return el !== undefined && el.tagName === "a" && el.attributes?.[name] !== undefined;
}

/**
 * The decoded footnote identifier when `el` is the `sup > a[data-footnote-ref]` the transpiler
 * writes for a footnote reference, else `null`.
 */
function footnoteRefId(el: JxElement): string | null {
  if (el.tagName !== "sup") {
    return null;
  }
  const kids = childList(el);
  const anchor = kids.length === 1 ? asElement(kids[0]) : undefined;
  const href = attributeText(anchor?.attributes?.href);
  if (!isAnchorWith(anchor, "data-footnote-ref") || !href.startsWith("#fn-")) {
    return null;
  }
  return decodeURIComponent(href.slice(4));
}

/** Whether `el` is the trailing `section[data-footnotes]` the transpiler appends. */
function isFootnoteSection(el: JxElement): boolean {
  return el.tagName === "section" && el.attributes?.["data-footnotes"] !== undefined;
}

/** `kids` with the backlinks, the spaces between them and the one space before them removed. */
function withoutBacklinks(kids: readonly (JxElement | string)[]): (JxElement | string)[] {
  const first = kids.findIndex((kid) => isAnchorWith(asElement(kid), "data-footnote-backref"));
  if (first === -1) {
    return [...kids];
  }
  const kept = kids.slice(0, first);
  const last = kept.at(-1);
  if (isString(last)) {
    if (last === " ") {
      kept.pop();
    } else if (last.endsWith(" ")) {
      kept[kept.length - 1] = last.slice(0, -1);
    }
  }
  return kept;
}

/** An element copy holding `kids`, as a single string collapses to `textContent`. */
function withContent(el: JxElement, kids: (JxElement | string)[]): JxElement {
  const copy: JxElement = { ...el };
  delete copy.children;
  delete copy.textContent;
  const [only] = kids;
  if (kids.length === 1 && isString(only)) {
    copy.textContent = only;
  } else if (kids.length > 0) {
    copy.children = kids;
  }
  return copy;
}

/**
 * A `footnoteDefinition` for each `li#fn-…` of the footnote section, with the backlinks the
 * transpiler added taken back out. The identifier is the decoded id, so a label comes back
 * lowercased, as the parser normalizes it.
 */
function footnoteDefinitions(
  section: JxElement,
  convert: (kids: (JxElement | string)[]) => MdastNode[],
): MdastNode[] {
  const items = childList(section)
    .flatMap((slot) => {
      const ol = asElement(slot);
      return ol?.tagName === "ol" ? childList(ol) : [];
    })
    .filter((slot): slot is JxElement => asElement(slot)?.tagName === "li");
  return items.map((li) => {
    const id = decodeURIComponent(attributeText(li.id).replace(/^fn-/, ""));
    const kids = withoutBacklinks(childList(li));
    const lastIndex = kids.length - 1;
    const last = asElement(kids[lastIndex]);
    if (last?.tagName === "p") {
      kids[lastIndex] = withContent(last, withoutBacklinks(childList(last)));
    }
    return { children: convert(kids), identifier: id, label: id, type: "footnoteDefinition" };
  });
}

/** Whether `slot` is the disabled checkbox a task item starts with. */
function isCheckbox(slot: JxDocumentValue | undefined): slot is JxElement {
  const el = asElement(slot);
  return el !== undefined && el.tagName === "input" && el.attributes?.type === "checkbox";
}

/** An element's first child that is not whitespace. */
function leadingChild(el: JxElement) {
  return partChildren(el)[0];
}

/** `true`, `false` or `null`: a list item's checkbox state, `null` when it has no checkbox. */
function taskState(li: JxElement): boolean | null {
  if (li.tagName !== "li" || li.className !== "task-list-item") {
    return null;
  }
  const first = leadingChild(li);
  const paragraph = asElement(first);
  const lead = paragraph?.tagName === "p" ? leadingChild(paragraph) : first;
  return isCheckbox(lead) ? lead.attributes?.checked !== undefined : null;
}

/** `li` without its leading checkbox and task class. */
function withoutCheckbox(li: JxElement): JxElement {
  const [first, ...rest] = childList(li);
  const p = asElement(first);
  const copy =
    isCheckbox(first) || !p
      ? withContent(li, rest)
      : withContent(li, [withContent(p, childList(p).slice(1)), ...rest]);
  delete copy.className;
  return copy;
}

/** `left`, `center` or `right` from a cell's `style.textAlign`, else `null`. */
function cellAlign(cell: JxElement): "left" | "center" | "right" | null {
  const value = isNonNullObject(cell.style) ? cell.style.textAlign : undefined;
  return value === "left" || value === "center" || value === "right" ? value : null;
}

/** The row elements of a table's parts, whitespace between tags skipped. */
function tableRowsOf(table: JxElement): JxElement[] {
  return partChildren(table).flatMap((part) =>
    isString(part) ? [] : partChildren(part).filter((row): row is JxElement => !isString(row)),
  );
}

/** A table's column alignments from its header cells, or `null` when none is aligned. */
function tableAlign(table: JxElement): ("left" | "center" | "right" | null)[] | null {
  const [header] = tableRowsOf(table);
  const cells = header ? partChildren(header).filter((c): c is JxElement => !isString(c)) : [];
  const align = cells.map((cell) => cellAlign(cell));
  return align.some((a) => a !== null) ? align : null;
}

/** `table` with `text-align` removed from every cell that merely states its column's alignment. */
function withoutAlign(table: JxElement, align: (string | null)[]): JxElement {
  const mapKids = (el: JxElement, fn: (kid: JxElement, index: number) => JxElement) => {
    const kids: (JxElement | string)[] = [];
    let index = 0;
    for (const kid of childList(el)) {
      if (isString(kid)) {
        kids.push(kid);
      } else {
        kids.push(fn(kid, index));
        index += 1;
      }
    }
    return withContent(el, kids);
  };
  return mapKids(table, (part) =>
    mapKids(part, (row) =>
      mapKids(row, (cell, column) => {
        if (!isNonNullObject(cell.style) || cell.style.textAlign !== align[column]) {
          return cell;
        }
        const copy: JxElement = { ...cell };
        const { textAlign: _dropped, ...rest } = cell.style;
        if (Object.keys(rest).length > 0) {
          copy.style = rest;
        } else {
          delete copy.style;
        }
        return copy;
      }),
    ),
  );
}

/**
 * A list item or table part as a directive: a leaf whose label holds its inline content, a bare
 * leaf when empty, or a container when it holds blocks (jx-markdown.md §4.2, §6.5).
 */
function partToDirective(el: JxElement, allowlist: ReadonlySet<string>): MdastNode {
  const name = String(el.tagName);
  const attributes = collectDirectiveAttrs(el);
  const text = staticText(el);
  if (text !== undefined && text !== "") {
    return {
      attributes,
      children: [{ type: "text", value: text }],
      name,
      type: "leafDirective",
    };
  }
  const children = Array.isArray(el.children) ? el.children : [];
  if (children.length === 0) {
    return { attributes, children: [], name, type: "leafDirective" };
  }
  if (isInlineOnly(children, allowlist)) {
    return {
      attributes,
      children: convertJxChildren(children, false, allowlist),
      name,
      type: "leafDirective",
    };
  }
  return {
    attributes,
    children: blockChildren(children, allowlist),
    name,
    type: "containerDirective",
  };
}

/**
 * `el` without the decoration the transpiler adds to a GFM list, task item or table, so the result
 * meets the native-element tests as the plain construct. The caller's element is never touched: a
 * changed element is a shallow copy. A class or style that is not exactly the transpiler's stays
 * and is written as a directive attribute.
 */
function plainGfm(el: JxElement): JxElement {
  if ((el.tagName === "ul" || el.tagName === "ol") && el.className === "contains-task-list") {
    const copy: JxElement = { ...el };
    delete copy.className;
    return copy;
  }
  if (taskState(el) !== null) {
    return withoutCheckbox(el);
  }
  if (el.tagName === "table") {
    const align = tableAlign(el);
    return align ? withoutAlign(el, align) : el;
  }
  return el;
}

/** Whether any item of a list holds a `p`, which is how a loose list reads back (`§9`). */
function listIsLoose(list: JxElement): boolean {
  return childList(list).some(
    (li) =>
      !isString(li) &&
      Array.isArray(li.children) &&
      li.children.some((kid) => !isString(kid) && kid.tagName === "p"),
  );
}

/** Whether `slot` is phrasing content: text, or an inline element holding only phrasing content. */
function isPhrasing(slot: JxDocumentValue | undefined): boolean {
  if (isString(slot) || isNumber(slot)) {
    return true;
  }
  if (!isNodeObject(slot)) {
    return false;
  }
  const { children, tagName } = slot;
  if (!isString(tagName) || MD_BLOCK.has(tagName)) {
    return false;
  }
  if (children === undefined) {
    return true;
  }
  if (!Array.isArray(children)) {
    return false;
  }
  for (const child of children) {
    if (!isPhrasing(child)) {
      return false;
    }
  }
  return true;
}

function convertJxNode(
  slot: JxDocumentValue | undefined,
  isBlock: boolean,
  allowlist: ReadonlySet<string>,
): MdastNode | null {
  if (isString(slot) || isNumber(slot)) {
    return { type: "text", value: String(slot) };
  }
  if (!isNonNullObject(slot)) {
    return null;
  }
  /* SAFETY: `slot` is a non-null object. A child slot holds an element by contract; any other
     object a hand-edited document left there (an array, a binding) is read below only through
     JxElement's optional members and Object.entries, which every object answers, so it converts
     the way it always has. */
  const original = slot as JxElement;

  const footnoteRef = footnoteRefId(original);
  if (footnoteRef !== null) {
    return { identifier: footnoteRef, label: footnoteRef, type: "footnoteReference" };
  }
  const el = plainGfm(original);

  const tag = serializableTag(el.tagName) || "div";

  /* Not markdown-native, carries Jx-specific props or an attribute markdown cannot spell, or is a
     table part outside a GFM table → directive. So is an image standing at block level: markdown
     has only the inline `![alt](src)`, which would run into the paragraph beside it, and the
     `::img{…}` leaf it was read from is its exact form. */
  const tableRows = tag === "table" ? gfmTableRows(el) : null;
  if (
    !allowlist.has(tag) ||
    hasJxProps(el) ||
    !hasOnlyMarkdownAttributes(el, tag) ||
    TABLE_PARTS.has(tag) ||
    (tag === "table" && tableRows === null) ||
    (isBlock && tag === "img") ||
    !holdsNatively(el, allowlist)
  ) {
    return convertToDirective(el, isBlock, allowlist);
  }

  const mdastType = hasMdastType(tag) ? TAG_MDAST_MAP[tag] : undefined;
  if (!mdastType) {
    return null;
  }

  const inline = (e: JxElement): MdastNode[] => {
    if (e.textContent != null) {
      return [{ type: "text", value: String(e.textContent) }];
    }
    return convertJxChildren(childList(e), false, allowlist);
  };
  const block = (e: JxElement): MdastNode[] => {
    if (e.textContent != null) {
      return [
        {
          children: [{ type: "text", value: String(e.textContent) }],
          type: "paragraph",
        },
      ];
    }
    return convertJxChildren(childList(e), true, allowlist);
  };
  // A list item's text may be written straight into it: each run of phrasing content is one
  // Paragraph, and everything else converts as a block.
  const itemBlocks = (e: JxElement): MdastNode[] => {
    if (e.textContent != null) {
      return block(e);
    }
    const out: MdastNode[] = [];
    let run: ChildSlot[] = [];
    const flush = () => {
      if (run.length > 0) {
        out.push({ children: convertJxChildren(run, false, allowlist), type: "paragraph" });
        run = [];
      }
    };
    for (const child of childList(e)) {
      if (isPhrasing(child)) {
        run.push(child);
      } else {
        flush();
        out.push(...convertJxChildren([child], true, allowlist));
      }
    }
    flush();
    return out;
  };

  switch (mdastType) {
    case "heading": {
      return {
        children: inline(el),
        depth: Math.trunc(Number(tag.slice(1))),
        type: "heading",
      };
    }

    case "paragraph": {
      return { children: inline(el), type: "paragraph" };
    }

    case "text": {
      return { type: "text", value: textOf(el) ?? "" };
    }

    case "emphasis":
    case "strong":
    case "delete": {
      return { children: inline(el), type: mdastType };
    }

    case "inlineCode": {
      return { type: "inlineCode", value: textOf(el) ?? "" };
    }

    case "link": {
      return {
        children: inline(el),
        title: attributeTitle(el.attributes?.title),
        type: "link",
        url: attributeText(el.attributes?.href),
      };
    }

    case "image": {
      return {
        alt: attributeText(el.attributes?.alt),
        title: attributeTitle(el.attributes?.title),
        type: "image",
        url: attributeText(el.attributes?.src),
      };
    }

    case "blockquote": {
      return { children: block(el), type: "blockquote" };
    }

    case "list": {
      return {
        children: convertJxChildren(childList(el), true, allowlist),
        ordered: tag === "ol",
        spread: listIsLoose(el),
        start: tag === "ol" ? Math.trunc(Number(el.attributes?.start)) || 1 : null,
        type: "list",
      };
    }

    case "listItem": {
      const checked = taskState(original);
      return {
        children: itemBlocks(el),
        ...(checked !== null && { checked }),
        spread: false,
        type: "listItem",
      };
    }

    case "code": {
      const [first] = childList(el);
      const codeChild = isString(first) ? undefined : first;
      return {
        lang: codeLang(codeChild),
        type: "code",
        value: textOf(codeChild) ?? textOf(el) ?? "",
      };
    }

    case "thematicBreak": {
      return { type: "thematicBreak" };
    }

    case "break": {
      return { type: "break" };
    }

    case "table": {
      // Flatten thead/tbody back to rows: the header row first, as GFM writes it.
      const { body, head } = tableRows ?? { body: [], head: [] };
      const row = (cells: readonly JxElement[], isHeader: boolean): MdastNode => ({
        children: cells.map((cell) => ({
          children: inline(cell),
          type: "tableCell",
          ...(isHeader && { isHeader: true }),
        })),
        type: "tableRow",
      });
      const align = tableAlign(original);
      return {
        ...(align && { align }),
        children: [row(head, true), ...body.map((cells) => row(cells, false))],
        type: "table",
      };
    }
    default: {
      break;
    }
  }

  return null;
}

// ─── Roundtrip: directive emission ───────────────────────────────────────────

/** CSS pseudo-class names that need `:` stripped for markdown attributes. */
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
  "placeholder",
  "selection",
  "before",
  "after",
]);

/** Jx `$`-prefixed keys that become unprefixed in directive attributes. */
const JX_DOLLAR_KEYS = new Set([
  "$prototype",
  "$ref",
  "$component",
  "$props",
  "$switch",
  "$elements",
]);

/**
 * The tag, for a serializer that must write ONE name.
 *
 * A markdown directive is named by a literal, so a tag chosen at creation cannot round-trip through
 * this format: picking a candidate would silently rewrite the author's document into one branch of
 * it, which is the failure the tag-name pattern was added to stop. Content documents do not carry
 * chosen tags today — the construct is an element-document (component) feature — so this refuses
 * rather than guesses, and says which candidates it saw.
 *
 * @param {TagNameSlot} tagName
 * @returns {string} The literal tag, or "" when none is declared
 */
function serializableTag(tagName: TagNameSlot): string {
  if (isString(tagName)) {
    return tagName;
  }
  if (tagName == null) {
    return "";
  }
  throw new Error(
    `Markdown cannot express a tag chosen at creation (candidates: ` +
      `${tagNameCandidates(tagName).join(", ")}). Keep this element in a JSON component.`,
  );
}

/**
 * `$prototype` element types that serialize as a directive named after the prototype (no tagName),
 * e.g. `:::Array`. Mirrors the set in transpile.ts.
 */
const PROTOTYPE_DIRECTIVE_NAMES = new Set(["Array"]);

/**
 * Escapes for text inside a leaf or container directive's label. mdast-util-directive enters no
 * `phrasing` construct when it writes a label, so remark-stringify's phrasing escapes do not apply
 * there and `*b*` or `<b>` would re-parse as markup; these are those escapes, scoped to the label.
 */
const LABEL_UNSAFE = [
  { character: "*" },
  { character: "_" },
  { character: "`" },
  { character: "<" },
  { character: "~" },
  { character: "[" },
  { after: String.raw`\[`, character: "!" },
  { after: "[#A-Za-z]", character: "&" },
  { after: "[A-Za-z]", character: ":" },
].map((rule) =>
  Object.assign(rule, { inConstruct: ["leafDirectiveLabel", "containerDirectiveLabel"] }),
);

const JX_ANNOTATION_KEYS = new Set(["$title", "$description"]);

/** Element props (and attributes) bound for directive attributes, keyed as the element keys them. */
type DirectiveProps = Record<string, JxDocumentValue | undefined>;

function collectDirectiveAttrs(el: JxElement) {
  const propsObj: DirectiveProps = {};

  for (const [key, value] of Object.entries(el)) {
    if (key === "textContent" && (boundText(el) || isRawText(el))) {
      propsObj.textContent = value;
      continue;
    }
    if (key === "tagName" || key === "textContent" || key === "innerHTML" || key === "attributes") {
      continue;
    }
    if (key === "children") {
      /* An array is the directive's body. A legacy repeater object and a computed-children template
         (spec.md §8.4) have no body to be, so the attribute is the only place they can survive a
         save. Dropping the template wrote `::div` for `::div{children="${item.$children ?? []}"}`,
         and the element lost what it draws with no error anywhere. */
      if (isJsonObject(value) || isTemplateString(value)) {
        propsObj.children = value;
      }
      continue;
    }
    propsObj[key] = value;
  }

  if (el.attributes) {
    for (const [key, value] of Object.entries(el.attributes)) {
      propsObj[key] = value;
    }
  }

  return collapsePropsToAttrMap(propsObj);
}

function convertToDirective(
  el: JxElement,
  isBlock: boolean,
  allowlist: ReadonlySet<string>,
): MdastNode {
  // Prototype pseudo-element (e.g. Array repeater) with no tagName → directive named after the
  // Prototype; the `map` template is the directive body, items/filter/sort are attributes.
  if (!el.tagName && isString(el.$prototype) && PROTOTYPE_DIRECTIVE_NAMES.has(el.$prototype)) {
    return prototypeToDirective(el, el.$prototype, isBlock, allowlist);
  }

  // The caller has already refused a chosen tag (serializableTag), so a tag here is a literal.
  const tag = isString(el.tagName) ? el.tagName : "div";
  if (isBlock && PART_TAGS.has(tag)) {
    return partToDirective(el, allowlist);
  }
  const attrs = collectDirectiveAttrs(el);
  const text = isRawText(el) ? undefined : staticText(el);

  if (!isBlock) {
    return {
      attributes: attrs,
      children:
        text !== undefined
          ? [{ type: "text", value: text }]
          : convertJxChildren(childList(el), false, allowlist),
      name: tag,
      type: "textDirective",
    };
  }

  // A legacy whole-slot repeater (an object) has no child list to emit.
  const childArray = Array.isArray(el.children) ? el.children : undefined;
  if (!childArray?.length && text === undefined) {
    return {
      attributes: attrs,
      children: [],
      name: tag,
      type: "leafDirective",
    };
  }

  let directiveChildren: MdastNode[];
  if (text !== undefined) {
    directiveChildren = [
      {
        children: [{ type: "text", value: text }],
        type: "paragraph",
      },
    ];
  } else if (INLINE_CONTENT_TAGS.has(tag)) {
    // Inline content model: wrap children in one paragraph for continuous flow
    const inlineNodes = convertJxChildren(childList(el), false, allowlist);
    directiveChildren =
      inlineNodes.length > 0 ? [{ children: inlineNodes, type: "paragraph" }] : [];
  } else {
    directiveChildren = blockChildren(childList(el), allowlist);
  }

  return {
    attributes: attrs,
    children: directiveChildren,
    name: tag,
    type: "containerDirective",
  };
}

/**
 * Serialize a tagName-less `$prototype` node (e.g. an Array repeater) to a directive named after
 * its prototype. items/filter/sort (and any other scalar props) become attributes; the `map`
 * template is the single nested child, written as a block child so a list item or table part stays
 * a directive (jx-markdown.md §6.5). `$prototype` (carried by the name) and `map` (the body) are
 * omitted from the attributes.
 */
function prototypeToDirective(
  el: JxElement,
  prototype: string,
  isBlock: boolean,
  allowlist: ReadonlySet<string>,
): MdastNode {
  const propsObj: DirectiveProps = {};
  for (const [key, value] of Object.entries(el)) {
    if (key === "$prototype" || key === "map" || key === "tagName") {
      continue;
    }
    propsObj[key] = value;
  }
  const attrs = collapsePropsToAttrMap(propsObj);
  const mapNode = el.map
    ? isBlock
      ? blockChild(el.map, allowlist)
      : convertJxNode(el.map, false, allowlist)
    : null;
  const children = mapNode ? [mapNode] : [];
  return {
    attributes: attrs,
    children,
    name: prototype,
    type: isBlock ? "containerDirective" : "textDirective",
  };
}

function collapsePropsToAttrMap(propsObj: DirectiveProps) {
  const result: Record<string, string> = {};

  function walk(obj: DirectiveProps, prefix: string) {
    for (const [key, value] of Object.entries(obj)) {
      let mdAttrKey = key;
      if (JX_DOLLAR_KEYS.has(key)) {
        mdAttrKey = key.slice(1);
      }
      if (JX_ANNOTATION_KEYS.has(key)) {
        mdAttrKey = `--${key.slice(1)}`;
      }
      if (key.startsWith(":") && CSS_PSEUDO_NAMES.has(key.slice(1))) {
        mdAttrKey = key.slice(1);
      }
      if (key === "@") {
        // Bare "@" (no media name) — treat contents as base-level style props
        if (isJsonObject(value)) {
          walk(value, prefix);
        }
        continue;
      }
      if (key.startsWith("@--")) {
        mdAttrKey = key.slice(1);
      }

      const fullKey = prefix ? `${prefix}.${mdAttrKey}` : mdAttrKey;

      if (isJsonObject(value)) {
        walk(value, fullKey);
      } else {
        result[fullKey] = String(value);
      }
    }
  }

  walk(propsObj, "");
  return result;
}

// ═════════════════════════════════════════════════════════════════════════════
// Export mode — clean markdown (lossy, no directives)
// ═════════════════════════════════════════════════════════════════════════════

interface ExportContext<ScopeValue> {
  componentDefs: Map<string, JxElement>;
  evaluateTemplate?: SerializeOptions<ScopeValue>["evaluateTemplate"];
  buildScope?: SerializeOptions<ScopeValue>["buildScope"];
}

/**
 * Export one child slot: a string or number as text, an element object as markdown. Anything else a
 * hand-edited document or a repeater row left in the slot (null, a boolean, an array) exports
 * nothing; an array would have reached the empty wrapper branch anyway.
 */
function nodeToMdast<ScopeValue>(
  node: JxDocumentValue | undefined,
  ctx: ExportContext<ScopeValue>,
  scope?: Record<string, ScopeValue> | null,
): MdastNode[] {
  if (isString(node)) {
    return node.trim() ? [{ type: "text", value: node }] : [];
  }
  if (isNumber(node)) {
    return [{ type: "text", value: String(node) }];
  }
  if (!isNodeObject(node)) {
    return [];
  }

  // Array descriptor — expand mapped arrays
  if (node.$prototype === "Array") {
    return expandArray(node, ctx, scope);
  }

  const footnoteRef = footnoteRefId(node);
  if (footnoteRef !== null) {
    return [{ identifier: footnoteRef, label: footnoteRef, type: "footnoteReference" }];
  }
  if (isFootnoteSection(node)) {
    return footnoteDefinitions(node, (kids) => kids.flatMap((kid) => nodeToMdast(kid, ctx, scope)));
  }

  const tag = serializableTag(node.tagName) || "div";
  const text = resolveText(node.textContent, ctx, scope);

  // InnerHTML — convert HTML content to mdast
  if (isString(node.innerHTML) && node.innerHTML.trim()) {
    const htmlNodes = htmlToMdast(node.innerHTML);
    if (htmlNodes.length > 0) {
      return htmlNodes;
    }
  }

  // Custom elements — inline component content
  if (tag.includes("-")) {
    return inlineComponent(node, tag, ctx);
  }

  // Wrapper tags — unwrap, promote children
  if (WRAPPER_TAGS.has(tag)) {
    if (text != null) {
      return text.trim() ? [{ children: [{ type: "text", value: text }], type: "paragraph" }] : [];
    }
    return exportChildren(node, ctx, scope);
  }

  const mdastType = hasMdastType(tag) ? TAG_MDAST_MAP[tag] : undefined;
  if (!mdastType) {
    if (text != null) {
      return text.trim() ? [{ children: [{ type: "text", value: text }], type: "paragraph" }] : [];
    }
    return exportChildren(node, ctx, scope);
  }

  switch (mdastType) {
    case "heading": {
      const depth = Math.trunc(Number(tag.slice(1)));
      const children =
        text != null ? [{ type: "text", value: text }] : exportChildren(node, ctx, scope);
      return [{ children, depth, type: "heading" }];
    }

    case "paragraph": {
      const children =
        text != null ? [{ type: "text", value: text }] : exportChildren(node, ctx, scope);
      if (children.length === 0) {
        return [];
      }
      return [{ children, type: "paragraph" }];
    }

    case "emphasis":
    case "strong":
    case "delete": {
      const children =
        text != null ? [{ type: "text", value: text }] : exportChildren(node, ctx, scope);
      return [{ children, type: mdastType }];
    }

    case "inlineCode": {
      return [{ type: "inlineCode", value: text ?? "" }];
    }

    case "link": {
      const href = String(node.attributes?.href ?? "");
      const title = attributeTitle(node.attributes?.title);
      const children =
        text != null ? [{ type: "text", value: text }] : exportChildren(node, ctx, scope);
      return [{ children, title, type: "link", url: href }];
    }

    case "image": {
      const src = String(node.attributes?.src ?? "");
      const alt = String(node.attributes?.alt ?? "");
      const title = attributeTitle(node.attributes?.title);
      return [{ alt, title, type: "image", url: src }];
    }

    case "blockquote": {
      const children = exportChildren(node, ctx, scope);
      const wrapped = children.map((c) =>
        c.type === "text" ? { children: [c], type: "paragraph" } : c,
      );
      return [{ children: wrapped, type: "blockquote" }];
    }

    case "list": {
      const ordered = tag === "ol";
      const children = exportChildren(node, ctx, scope);
      const items = children.filter((c) => c.type === "listItem");
      if (items.length === 0) {
        return [];
      }
      return [{ children: items, ordered, spread: listIsLoose(node), type: "list" }];
    }

    case "listItem": {
      const checked = taskState(node);
      return [
        {
          children: groupInline(exportChildren(node, ctx, scope)),
          ...(checked !== null && { checked }),
          spread: false,
          type: "listItem",
        },
      ];
    }

    case "code": {
      const codeChild = childList(node).find(
        (c): c is JxElement => isNodeObject(c) && c.tagName === "code",
      );
      const value = textOf(codeChild) ?? text ?? "";
      return [
        {
          lang: codeLang(codeChild),
          type: "code",
          value,
        },
      ];
    }

    case "thematicBreak": {
      return [{ type: "thematicBreak" }];
    }

    case "break": {
      return [{ type: "break" }];
    }

    case "table": {
      const rows = exportChildren(node, ctx, scope).filter((c) => c.type === "tableRow");
      if (rows.length === 0) {
        return [];
      }
      const align = tableAlign(node);
      return [{ ...(align && { align }), children: rows, type: "table" }];
    }

    case "thead":
    case "tbody": {
      // Unwrap — promote rows
      return exportChildren(node, ctx, scope);
    }

    case "tableRow": {
      const cells = exportChildren(node, ctx, scope);
      return [
        {
          children: cells.filter((c) => c.type === "tableCell"),
          type: "tableRow",
        },
      ];
    }

    case "tableCell": {
      const children =
        text != null ? [{ type: "text", value: text }] : exportChildren(node, ctx, scope);
      return [{ children, type: "tableCell" }];
    }
    default: {
      break;
    }
  }

  return [];
}

/** Each maximal run of inline mdast nodes as one paragraph; every other node as it is. */
function groupInline(nodes: MdastNode[]): MdastNode[] {
  const out: MdastNode[] = [];
  let run: MdastNode[] = [];
  const flush = () => {
    if (run.length > 0) {
      out.push({ children: run, type: "paragraph" });
      run = [];
    }
  };
  for (const node of nodes) {
    if (isInlineType(node.type)) {
      run.push(node);
    } else {
      flush();
      out.push(node);
    }
  }
  flush();
  return out;
}

function exportChildren<ScopeValue>(
  node: JxElement,
  ctx: ExportContext<ScopeValue>,
  scope?: Record<string, ScopeValue> | null,
): MdastNode[] {
  if (node.textContent != null) {
    const text = resolveText(node.textContent, ctx, scope);
    if (text) {
      return [{ type: "text", value: text }];
    }
    return [];
  }
  if (!Array.isArray(node.children)) {
    return [];
  }
  return node.children.flatMap((c: JxElement | string) => nodeToMdast(c, ctx, scope));
}

// ─── Export: component inlining ──────────────────────────────────────────────

function inlineComponent<ScopeValue>(
  node: JxElement,
  tag: string,
  ctx: ExportContext<ScopeValue>,
): MdastNode[] {
  const def = ctx.componentDefs.get(tag);
  if (!def) {
    return exportChildren(node, ctx);
  }

  // Merge instance $props into component state
  const props = node.$props ?? {};
  const stateDefs = { ...def.state };
  for (const [key, value] of Object.entries(props)) {
    if (key in stateDefs) {
      const existing = stateDefs[key];
      stateDefs[key] =
        isJsonObject(existing) && "default" in existing ? { ...existing, default: value } : value;
    } else {
      stateDefs[key] = value;
    }
  }

  const scope = ctx.buildScope?.(stateDefs) ?? null;

  if (!Array.isArray(def.children)) {
    return [];
  }

  const resolved = deepResolve(def.children, scope ?? {}, ctx);

  const instanceChildren = node.children;
  return resolved.flatMap((child: JxElement | string): MdastNode[] => {
    // Replace slot elements with instance children
    if (isNodeObject(child) && child.tagName === "slot" && Array.isArray(instanceChildren)) {
      return instanceChildren.flatMap((c: JxElement | string): MdastNode[] => nodeToMdast(c, ctx));
    }
    return nodeToMdast(child, ctx, scope);
  });
}

function deepResolve<ScopeValue>(
  nodes: readonly (JxElement | string)[],
  scope: Record<string, ScopeValue>,
  ctx: ExportContext<ScopeValue>,
) {
  return nodes.map((node) => resolveNode(node, scope, ctx));
}

/**
 * Evaluate the templates in one child slot. An element comes back as an evaluated copy and a string
 * as its evaluation; anything else a hand-edited document left in the slot comes back as it was.
 */
function resolveNode<ScopeValue>(
  node: JxElement | string,
  scope: Record<string, ScopeValue>,
  ctx: ExportContext<ScopeValue>,
): JxElement | string;
function resolveNode<ScopeValue>(
  node: ChildSlot,
  scope: Record<string, ScopeValue>,
  ctx: ExportContext<ScopeValue>,
): ChildSlot {
  if (isString(node)) {
    const evaluated = ctx.evaluateTemplate?.(node, scope);
    return evaluated !== undefined ? String(evaluated) : node;
  }
  if (!isNonNullObject(node)) {
    return node;
  }

  const result = { ...node };

  if (isString(result.textContent)) {
    const evaluated = ctx.evaluateTemplate?.(result.textContent, scope);
    if (evaluated !== undefined) {
      result.textContent = String(evaluated);
    }
  }
  if (isString(result.innerHTML)) {
    const evaluated = ctx.evaluateTemplate?.(result.innerHTML, scope);
    if (evaluated !== undefined) {
      result.innerHTML = String(evaluated);
    }
  }
  if (result.attributes) {
    result.attributes = { ...result.attributes };
    for (const [k, v] of Object.entries(result.attributes)) {
      if (isString(v)) {
        // Template evaluation yields a substituted scalar for attribute values.
        const evaluated = ctx.evaluateTemplate?.(v, scope);
        if (evaluated !== undefined) {
          result.attributes[k] = evaluated;
        }
      }
    }
  }
  if (Array.isArray(result.children)) {
    result.children = deepResolve(result.children, scope, ctx);
  }

  return result;
}

// ─── Export: array expansion ─────────────────────────────────────────────────

function expandArray<ScopeValue>(
  arrayDef: JxElement,
  ctx: ExportContext<ScopeValue>,
  scope?: Record<string, ScopeValue> | null,
): MdastNode[] {
  const itemsValue = arrayDef.items;
  const itemsRef = isRef(itemsValue) ? itemsValue.$ref : undefined;
  if (!itemsRef || !scope) {
    return [];
  }

  const items = resolveRef(itemsRef, scope);
  if (!Array.isArray(items)) {
    return [];
  }

  const mapTemplate = arrayDef.map;
  if (!mapTemplate) {
    return [];
  }

  return items.flatMap((row): MdastNode[] => {
    const resolved = isNodeObject(mapTemplate) ? resolveMapNode(mapTemplate, row) : mapTemplate;
    return nodeToMdast(resolved, ctx, scope);
  });
}

/**
 * A copy of a repeater template element with its `$map/` references replaced by what they name in
 * `row`. A child that is not an element object (a string, a number, an array, which exports nothing
 * either way) is kept as it is.
 */
function resolveMapNode(node: JxElement, row: JsonValue): JxElement {
  const result: JxElement = { ...node };

  for (const [key, value] of Object.entries(result)) {
    if (isRef(value) && value.$ref.startsWith("$map/")) {
      const path = value.$ref.slice("$map/".length);
      result[key] = resolvePath(row, path.startsWith("item/") ? path.slice("item/".length) : path);
    }
  }

  if (isNodeObject(result.$props)) {
    /* SAFETY: `$props` holds JSON, and resolveMapNode returns a copy that differs from it only where
       it substituted row data (JsonValue) or a nested value it resolved the same way, so the copy
       is still a JSON props object. */
    result.$props = resolveMapNode(result.$props, row) as Record<string, JsonValue>;
  }

  if (isString(result.textContent) && result.textContent.startsWith("$map/")) {
    /* SAFETY: the row value can be any JSON (or undefined when the path misses), not just text.
       Every reader of a resolved template's textContent accepts that: resolveText treats null and
       undefined as no text and stringifies the rest, and textOf ignores non-strings. */
    result.textContent = resolvePath(row, result.textContent.slice("$map/".length)) as
      | string
      | null;
  }

  if (Array.isArray(result.children)) {
    result.children = result.children.map((c) => (isNodeObject(c) ? resolveMapNode(c, row) : c));
  }

  return result;
}

/** Walk `path` (steps split on `/` or `.`) from `root`; `undefined` once a step meets nothing. */
function resolvePath(root: JsonValue | undefined, path: string): JsonValue | undefined {
  const parts = path.split(/[/.]/);
  let current = root;
  for (const part of parts) {
    if (current == null) {
      return;
    }
    /* SAFETY: `current` is neither null nor undefined, and every other value answers a member read
       by name (a string's `length`, an array's index). A member of JSON data is JSON, which is all a
       state or `$map/` path is written to reach; a step naming a method reads the function, as it
       always has. */
    current = (current as Readonly<Partial<Record<string, JsonValue>>>)[part];
  }
  return current;
}

function resolveRef<ScopeValue>(ref: string, scope: Record<string, ScopeValue>) {
  const path = ref.startsWith("#/state/") ? ref.slice("#/state/".length) : ref;
  /* SAFETY: a repeater's `items` reference names a state entry, and the host's buildScope keeps
     each entry under its name. State is declared in the JSON document, so the entry a repeater
     names holds JSON; a host value that is not (a callable) is only read by name, like any object,
     and then fails the Array.isArray check before anything uses it. */
  return resolvePath(scope as JsonObject, path);
}

function resolveText<ScopeValue>(
  value: JxDocumentValue | undefined,
  ctx: ExportContext<ScopeValue>,
  scope?: Record<string, ScopeValue> | null,
): string | null {
  if (value == null) {
    return null;
  }
  if (isString(value)) {
    if (scope) {
      const evaluated = ctx.evaluateTemplate?.(value, scope);
      if (evaluated !== undefined) {
        return String(evaluated);
      }
    }
    return value;
  }
  return String(value);
}

// ─── Export: HTML → mdast (innerHTML handling) ──────────────────────────────

function htmlToMdast(html: string) {
  const nodes: MdastNode[] = [];

  const parts = splitHtmlBlocks(html);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const parsed = parseHtmlElement(trimmed);
    if (parsed) {
      nodes.push(...parsed);
    }
  }

  return nodes;
}

function splitHtmlBlocks(html: string) {
  const blocks: string[] = [];
  const trimmed = html.trim();

  const pattern =
    /(<(?:h[1-6]|p|blockquote|pre|ul|ol|hr|table|div|section|article|aside|figure|nav|header|footer|main)[\s>][\s\S]*?<\/(?:h[1-6]|p|blockquote|pre|ul|ol|table|div|section|article|aside|figure|nav|header|footer|main)>|<hr\s*\/?>)/gi;
  let lastIdx = 0;
  let m;
  while ((m = pattern.exec(trimmed)) !== null) {
    if (m.index > lastIdx) {
      const between = trimmed.slice(lastIdx, m.index).trim();
      if (between) {
        blocks.push(between);
      }
    }
    blocks.push(m[0]);
    lastIdx = pattern.lastIndex;
  }
  if (lastIdx < trimmed.length) {
    const tail = trimmed.slice(lastIdx).trim();
    if (tail) {
      blocks.push(tail);
    }
  }

  return blocks;
}

function parseHtmlElement(html: string) {
  const hMatch = html.match(/^<(h[1-6])(?:\s[^>]*)?>(.+?)<\/\1>$/is);
  if (hMatch) {
    const depth = Math.trunc(Number(hMatch[1]!.slice(1)));
    const children = parseInlineHtml(hMatch[2]!);
    return [{ children, depth, type: "heading" }];
  }

  const pMatch = html.match(/^<p(?:\s[^>]*)?>(.+?)<\/p>$/is);
  if (pMatch) {
    const children = parseInlineHtml(pMatch[1]!);
    if (children.length === 0) {
      return null;
    }
    return [{ children, type: "paragraph" }];
  }

  if (/^<hr\s*\/?>$/i.test(html)) {
    return [{ type: "thematicBreak" }];
  }

  const preMatch = html.match(
    /^<pre(?:\s[^>]*)?>\s*<code(?:\s+class="language-(\w+)")?(?:\s[^>]*)?>([^]*?)<\/code>\s*<\/pre>$/is,
  );
  if (preMatch) {
    const lang = preMatch[1] ?? null;
    const value = decodeHtmlEntities(preMatch[2]!);
    return [{ lang, type: "code", value }];
  }

  const bqMatch = html.match(/^<blockquote(?:\s[^>]*)?>([^]*?)<\/blockquote>$/is);
  if (bqMatch) {
    const inner = htmlToMdast(bqMatch[1]!);
    const children = inner.map((c) =>
      c.type === "text" ? { children: [c], type: "paragraph" } : c,
    );
    return [{ children, type: "blockquote" }];
  }

  const ulMatch = html.match(/^<ul(?:\s[^>]*)?>([^]*?)<\/ul>$/is);
  if (ulMatch) {
    const items = parseListItems(ulMatch[1]!);
    if (items.length === 0) {
      return null;
    }
    return [{ children: items, ordered: false, spread: false, type: "list" }];
  }

  const olMatch = html.match(/^<ol(?:\s[^>]*)?>([^]*?)<\/ol>$/is);
  if (olMatch) {
    const items = parseListItems(olMatch[1]!);
    if (items.length === 0) {
      return null;
    }
    return [{ children: items, ordered: true, spread: false, type: "list" }];
  }

  const tableMatch = html.match(/^<table(?:\s[^>]*)?>([^]*?)<\/table>$/is);
  if (tableMatch) {
    return parseHtmlTable(tableMatch[1]!);
  }

  const wrapperMatch = html.match(
    /^<(?:div|section|article|aside|figure|nav|header|footer|main)(?:\s[^>]*)?>([^]*?)<\/(?:div|section|article|aside|figure|nav|header|footer|main)>$/is,
  );
  if (wrapperMatch) {
    return htmlToMdast(wrapperMatch[1]!);
  }

  const text = stripHtmlTags(html).trim();
  if (text) {
    return [{ children: parseInlineHtml(html), type: "paragraph" }];
  }

  return null;
}

function parseInlineHtml(html: string) {
  const nodes: MdastNode[] = [];
  let pos = 0;

  while (pos < html.length) {
    const tagStart = html.indexOf("<", pos);
    if (tagStart === -1) {
      const text = decodeHtmlEntities(html.slice(pos));
      if (text.trim()) {
        nodes.push({ type: "text", value: text });
      }
      break;
    }

    if (tagStart > pos) {
      const text = decodeHtmlEntities(html.slice(pos, tagStart));
      if (text.trim()) {
        nodes.push({ type: "text", value: text });
      }
    }

    const brMatch = html.slice(tagStart).match(/^<br\s*\/?>/i);
    if (brMatch) {
      nodes.push({ type: "break" });
      pos = tagStart + brMatch[0].length;
      continue;
    }

    const imgMatch = html.slice(tagStart).match(/^<img(\s[^>]*?)\/?>/i);
    if (imgMatch) {
      const attrs = imgMatch[1] ?? "";
      const src = attrs.match(/src="([^"]*)"/)?.[1] ?? "";
      const alt = attrs.match(/alt="([^"]*)"/)?.[1] ?? "";
      nodes.push({
        alt: decodeHtmlEntities(alt),
        type: "image",
        url: decodeHtmlEntities(src),
      });
      pos = tagStart + imgMatch[0].length;
      continue;
    }

    const openMatch = html.slice(tagStart).match(/^<(a|em|strong|del|code|b|i|s)(\s[^>]*)?>/);
    if (openMatch) {
      const tag = openMatch[1]!.toLowerCase();
      const attrs = openMatch[2] ?? "";
      const innerStart = tagStart + openMatch[0].length;
      const closeTag = `</${tag}>`;
      const closeIdx = findMatchingClose(html, innerStart, tag);
      if (closeIdx === -1) {
        pos = tagStart + 1;
        continue;
      }
      const inner = html.slice(innerStart, closeIdx);
      pos = closeIdx + closeTag.length;

      switch (tag) {
        case "a": {
          const href = attrs.match(/href="([^"]*)"/)?.[1] ?? "";
          const title = attrs.match(/title="([^"]*)"/)?.[1] ?? null;
          const children = parseInlineHtml(inner);
          if (children.length === 0) {
            children.push({ type: "text", value: decodeHtmlEntities(inner) });
          }
          nodes.push({
            children,
            title,
            type: "link",
            url: decodeHtmlEntities(href),
          });
          break;
        }
        case "em":
        case "i": {
          nodes.push({ children: parseInlineHtml(inner), type: "emphasis" });
          break;
        }
        case "strong":
        case "b": {
          nodes.push({ children: parseInlineHtml(inner), type: "strong" });
          break;
        }
        case "del":
        case "s": {
          nodes.push({ children: parseInlineHtml(inner), type: "delete" });
          break;
        }
        case "code": {
          nodes.push({ type: "inlineCode", value: decodeHtmlEntities(inner) });
          break;
        }
        default: {
          break;
        }
      }
      continue;
    }

    const skipMatch = html.slice(tagStart).match(/^<[^>]*>/);
    pos = skipMatch ? tagStart + skipMatch[0].length : tagStart + 1;
  }

  return nodes;
}

function findMatchingClose(html: string, start: number, tag: string) {
  let depth = 1;
  const openRe = new RegExp(`<${tag}[\\s>]`, "gi");
  const closeRe = new RegExp(`</${tag}>`, "gi");
  openRe.lastIndex = start;
  closeRe.lastIndex = start;

  while (depth > 0) {
    const openMatch = openRe.exec(html);
    const closeMatch = closeRe.exec(html);

    if (!closeMatch) {
      return -1;
    }

    if (openMatch && openMatch.index < closeMatch.index) {
      depth += 1;
      openRe.lastIndex = openMatch.index + openMatch[0].length;
      closeRe.lastIndex = closeMatch.index; // Re-check this close
    } else {
      depth -= 1;
      if (depth === 0) {
        return closeMatch.index;
      }
    }
  }
  return -1;
}

function parseListItems(html: string) {
  const items: MdastNode[] = [];
  const liPattern = /<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = liPattern.exec(html)) !== null) {
    const inner = m[1]!.trim();
    const innerNodes = /<(?:p|ul|ol|blockquote|pre)[\s>]/i.test(inner)
      ? htmlToMdast(inner)
      : [{ children: parseInlineHtml(inner), type: "paragraph" }];
    items.push({ children: innerNodes, spread: false, type: "listItem" });
  }
  return items;
}

function parseHtmlTable(html: string) {
  const rows: MdastNode[] = [];
  const trPattern = /<tr(?:\s[^>]*)?>([\s\S]*?)<\/tr>/gi;
  let m;
  while ((m = trPattern.exec(html)) !== null) {
    const cellPattern = /<(?:th|td)(?:\s[^>]*)?>([\s\S]*?)<\/(?:th|td)>/gi;
    const cells: MdastNode[] = [];
    let c;
    while ((c = cellPattern.exec(m[1]!)) !== null) {
      cells.push({ children: parseInlineHtml(c[1]!), type: "tableCell" });
    }
    if (cells.length > 0) {
      rows.push({ children: cells, type: "tableRow" });
    }
  }
  if (rows.length === 0) {
    return [];
  }
  return [{ children: rows, type: "table" }];
}

function stripHtmlTags(html: string) {
  return html.replaceAll(/<[^>]+>/g, "");
}

function decodeHtmlEntities(str: string) {
  return str
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#36;", "$")
    .replaceAll("&nbsp;", " ");
}

// ═════════════════════════════════════════════════════════════════════════════
// Public entry point
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Serialize a Jx document to markdown source.
 *
 * - `mode: "roundtrip"` (default) — frontmatter + directives; inverse of `transpileJxMarkdown()`.
 * - `mode: "export"` — clean GFM: Jx decoration stripped, wrappers unwrapped, custom elements inlined
 *   via `componentDefs`, templates evaluated via injected hooks.
 */
export function serializeJxMarkdown<ScopeValue>(
  doc: JxDocument,
  opts: SerializeOptions<ScopeValue> = {},
): string {
  const mode = opts.mode ?? "roundtrip";

  if (mode === "export") {
    return serializeExport(doc, opts);
  }
  return serializeRoundtrip(doc, opts);
}

/* SAFETY: remark-stringify default-exports a unified attacher taking optional JSON settings (the
   bullet/emphasis/strong/setext options passed below), which is the UnifiedPlugin shape. Its
   declared type is unified's `Plugin`, and the root types.d.ts shadows "unified" with a shorthand
   `declare module`, so the type-aware linter sees this import as an error type, not that Plugin. */
const remarkStringifyPlugin = remarkStringify as UnifiedPlugin;

/* SAFETY: remark-parse is a shorthand `declare module` in the root types.d.ts (its default import is
   `any`); it default-exports a unified attacher taking no settings, the UnifiedPlugin shape. */
const remarkParsePlugin = remarkParse as UnifiedPlugin;

/** A fresh unified processor, seen through the surface this module drives. */
function createProcessor(): UnifiedProcessor {
  /* SAFETY: unified() returns a Processor, which has the use/parse/runSync/stringify members
     UnifiedProcessor declares; that interface exists only because oxlint cannot resolve unified's
     own ESM types (see types.ts). */
  return (unified as () => UnifiedProcessor)();
}

function serializeRoundtrip<ScopeValue>(
  doc: JxDocument,
  opts: SerializeOptions<ScopeValue>,
): string {
  const lines: string[] = [];

  if (opts.frontmatter !== false) {
    const frontmatter: DirectiveProps = {};
    for (const [key, value] of Object.entries(doc)) {
      if (key === "children") {
        continue;
      }
      frontmatter[key] = value;
    }

    if (Object.keys(frontmatter).length > 0) {
      const sourceYaml = opts.source === undefined ? null : frontmatterText(opts.source);
      const spliced =
        sourceYaml === null
          ? null
          : spliceFrontmatter(frontmatter, sourceYaml, (values) => stringifyFrontmatter(values));
      lines.push("---", spliced ?? stringifyFrontmatter(frontmatter), "---", "");
    }
  }

  if (Array.isArray(doc.children) && doc.children.length > 0) {
    const mdast = jxToMdast(doc, opts);
    const markers =
      opts.source === undefined
        ? { bullet: "-", emphasis: "*", strong: "*" }
        : sourceMarkers(opts.source);
    const processor = createProcessor()
      .use(remarkGfm)
      .use(remarkDirective)
      .use(remarkStringifyPlugin, { ...markers, unsafe: LABEL_UNSAFE });
    // Runs of blank lines are squeezed in the body only: inside the frontmatter they are a block
    // Scalar's own text (a `|-` excerpt's paragraph breaks), and squeezing them edits a value.
    lines.push(processor.stringify(mdast).replaceAll(/\n{3,}/g, "\n\n"));
  }

  return `${lines.join("\n").trim()}\n`;
}

/**
 * The frontmatter block's YAML, written so that every reader gets back the values it was given.
 *
 * - `lineWidth: 0`: a long string stays on its line. Folding it (`>`) is a style the author did not
 *   choose, and a one-word edit that refolds every paragraph of an excerpt is a diff nobody can
 *   review.
 * - YAML 1.1 quoting: a string that a YAML 1.1 reader would type (`"2024-07-26T17:39:36Z"`, a
 *   timestamp; `"yes"`, a boolean) stays quoted. The 1.2 core schema this package reads with calls
 *   them strings unquoted, but the loaders a site's other tools use (js-yaml, gray-matter) do not,
 *   and a date that was a string must not become a `Date` because Studio saved the file.
 */
/** The markers the body of `source` was written with (`source-style.ts`). */
function sourceMarkers(source: string): MarkdownMarkers {
  const body = bodyText(source);
  const tree = createProcessor()
    .use(remarkParsePlugin)
    .use(remarkGfm)
    .use(remarkDirective)
    .parse(body);
  return markdownMarkers(tree, body);
}

function stringifyFrontmatter(frontmatter: DirectiveProps): string {
  return stringify(frontmatter, { lineWidth: 0, version: "1.1" }).trim();
}

function serializeExport<ScopeValue>(doc: JxDocument, opts: SerializeOptions<ScopeValue>): string {
  if (!Array.isArray(doc.children) || doc.children.length === 0) {
    return "";
  }

  const ctx: ExportContext<ScopeValue> = {
    buildScope: opts.buildScope,
    componentDefs: opts.componentDefs ?? new Map<string, JxElement>(),
    evaluateTemplate: opts.evaluateTemplate,
  };

  // Build scope from resolved state for any remaining template expressions
  const scope = doc.state ? (opts.buildScope?.(doc.state) ?? null) : null;

  const mdastChildren = doc.children.flatMap((child: JxElement | string) =>
    nodeToMdast(child, ctx, scope),
  );

  // Ensure block-level structure at root (no bare inline nodes)
  const cleaned: MdastNode[] = [];
  let inlineBuf: MdastNode[] = [];

  const flushInline = () => {
    if (inlineBuf.length > 0) {
      cleaned.push({ children: inlineBuf, type: "paragraph" });
      inlineBuf = [];
    }
  };

  for (const node of mdastChildren) {
    if (isInlineType(node.type)) {
      inlineBuf.push(node);
    } else {
      flushInline();
      cleaned.push(node);
    }
  }
  flushInline();

  const mdast: MdastNode = {
    children: cleaned,
    type: "root",
  };

  const processor = createProcessor().use(remarkGfm).use(remarkStringifyPlugin, {
    bullet: "-",
    emphasis: "*",
    setext: false,
    strong: "*",
  });
  const md = processor.stringify(mdast);

  return `${md.replaceAll(/\n{3,}/g, "\n\n").trim()}\n`;
}
