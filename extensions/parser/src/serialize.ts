/**
 * Jx Markdown Serializer — Browser-safe module
 *
 * The single Jx → markdown serializer, replacing the studio's md-convert and the compiler's
 * compile-markdown. Two modes over a shared tag map:
 *
 * - `roundtrip` (default) — the inverse of `transpileJxMarkdown()` up to the normalizations
 *   jx-markdown.md §12.8 names: YAML frontmatter from non-children doc keys, and elements markdown
 *   cannot spell emitted as remark directives with dot-path attributes. What no directive can carry
 *   throws an error naming the element and the key, and nothing is written.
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

import { remarkJxDirective } from "./prose-colon.ts";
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
import remarkGfm from "remark-gfm";
import { stringify } from "yaml";
import {
  applyStyleKeyMapping,
  jxKey,
  mdastNodeToJx,
  mdastRootToJx,
  mdKey,
  PHRASING_ELEMENTS,
  PROTOTYPE_DIRECTIVE_NAMES,
  styleAttributeName,
  isBareDirectiveElement,
  transpileJxMarkdown,
} from "./transpile.ts";
import { keepInertBlocks } from "./inert-blocks.ts";
import { keepInlineComments } from "./inline-comments.ts";
import { keepSourceBlocks } from "./source-blocks.ts";
import {
  bodyText,
  frontmatterText,
  markdownMarkers,
  spliceFrontmatter,
  sameValue,
  unreadFrontmatter,
  usesCrlf,
} from "./source-style.ts";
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
   * written with the emphasis, strong and bullet markers the source used (`source-style.ts`). An
   * HTML comment or declaration standing on its own lines is put back (`inert-blocks.ts`).
   */
  source?: string;
}

// ═════════════════════════════════════════════════════════════════════════════
// Roundtrip mode — mdast ↔ Jx (lossless, directive fallback)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * An mdast root: the tree {@link jxToMdast} builds and {@link mdastToJx} always converts to an
 * element.
 */
export interface MdastRoot extends MdastNode {
  type: "root";
  children: MdastNode[];
}

/**
 * Convert an mdast tree to Jx with the transpiler's own tree walk (jx-markdown.md §4). A root
 * converts to an element; any other node converts to whatever `mdastNodeToJx` gives it.
 */
export function mdastToJx(mdast: MdastRoot): JxElement;
export function mdastToJx(mdast: MdastNode): ReturnType<typeof mdastNodeToJx>;
export function mdastToJx(mdast: MdastNode) {
  // `mdastRootToJx` rewrites references in place, so it is given a copy.
  return mdast.type === "root"
    ? { children: mdastRootToJx(structuredClone(mdast)) }
    : mdastNodeToJx(mdast);
}

// ─── Roundtrip: Jx → mdast ───────────────────────────────────────────────────

/**
 * Convert a Jx element tree to an mdast tree (non-markdown elements become directives). The inverse
 * of the transpiler up to the normalizations jx-markdown.md §12.8 names; what no directive can
 * carry throws.
 */
export function jxToMdast(
  jx: JxElement,
  opts: Pick<SerializeOptions, "allowlist" | "source"> = {},
): MdastRoot {
  /* An empty paragraph has no Markdown spelling and would be deleted. A file that writes `<p></p>`
     itself keeps them that way; elsewhere a blank line typed in an editor adds no markup. */
  const keepEmpty = opts.source !== undefined && writesEmptyParagraph(bodyText(opts.source));
  const allowlist = normalizeAllowlist(opts.allowlist);
  const out: MdastNode[] = [];
  let run: ChildSlot[] = [];
  const flush = () => {
    out.push(...flowChildren(run, "", allowlist));
    run = [];
  };
  for (const child of childList(jx)) {
    const section = asElement(child);
    if (section && isFootnoteSection(section)) {
      flush();
      out.push(...footnoteDefinitions(section, (kids) => convertJxChildren(kids, true, allowlist)));
    } else if (keepEmpty && section && isEmptyParagraph(section)) {
      flush();
      out.push({ type: "html", value: "<p></p>" });
    } else {
      run.push(child);
    }
  }
  flush();
  return { children: guardTextDirectives(out), type: "root" };
}

/** A `p` holding nothing at all: no text, children or attribute. */
function isEmptyParagraph(el: JxElement): boolean {
  return Object.entries(el).every(
    ([key, value]) =>
      (key === "tagName" && value === "p") ||
      (key === "textContent" && value === "") ||
      (key === "children" && Array.isArray(value) && value.length === 0),
  );
}

const EMPTY_PARAGRAPHS =
  /^(?:\s*<!--(?:(?!-->)[\s\S])*-->)*(?:\s*<p\s*>\s*<\/p>(?:\s*<!--(?:(?!-->)[\s\S])*-->)*)+\s*$/i;

/** Whether a body holds `<p></p>` as HTML of its own, not merely quoted in code or a comment. */
function writesEmptyParagraph(body: string): boolean {
  const tree = createProcessor()
    .use(remarkParsePlugin)
    .use(remarkGfm)
    .use(remarkJxDirective)
    .parse(body);
  return (tree.children ?? []).some(
    // Adjacent ones, and comments among them, arrive as one block.
    (node) => node.type === "html" && EMPTY_PARAGRAPHS.test(node.value ?? ""),
  );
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

/** Tags whose markdown form holds inline content only. */
const INLINE_ONLY_FORMS = new Set([
  "a",
  "del",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "strong",
  "td",
  "th",
]);

/** Tags whose empty markdown form vanishes or turns into literal text. */
const NEEDS_CONTENT = new Set(["del", "em", "ol", "strong", "table", "ul"]);

/**
 * Whether every attribute has a markdown spelling for its tag that reads back unchanged: a link's
 * `href` and `title`, an image's `src`, `alt` and `title`, an ordered list's `start`.
 */
function hasOnlyMarkdownAttributes(el: JxElement, tag: string): boolean {
  const attributes: Record<string, JxAttributeValue> = el.attributes ?? {};
  const required = tag === "a" ? ["href"] : tag === "img" ? ["alt", "src"] : [];
  if (required.some((name) => !isString(attributes[name]))) {
    return false;
  }
  return Object.entries(attributes).every(([name, value]) => {
    if (required.includes(name)) {
      return true;
    }
    if (name === "title" && (tag === "a" || tag === "img")) {
      return isString(value) && value !== "";
    }
    return (
      tag === "ol" &&
      name === "start" &&
      isString(value) &&
      /^(?:0|[2-9]|[1-9]\d{1,8})$/.test(value)
    );
  });
}

/** A `pre` a fence can write: static text, or one `code` child naming at most a language. */
function isFence(el: JxElement): boolean {
  const children = childList(el);
  if (isString(el.textContent)) {
    return children.length === 0;
  }
  const code = children.length === 1 ? elementOf(children[0]) : undefined;
  return (
    code?.tagName === "code" &&
    isString(code.textContent) &&
    Object.entries(code).every(
      ([key, value]) =>
        key === "tagName" ||
        key === "textContent" ||
        (key === "className" && isString(value) && /^language-\S+$/.test(value)),
    )
  );
}

/** Whether a heading or paragraph's inline content survives its one-line markdown spelling. */
function fitsInline(el: JxElement, tag: string, allowlist: ReadonlySet<string>): boolean {
  const children = childList(el);
  if (!children.every((c) => isPhrasing(c, allowlist))) {
    return false;
  }
  // A hard break ending a block is read as a literal backslash.
  if (elementOf(children.at(-1))?.tagName === "br") {
    return false;
  }
  // Only `h1` and `h2` have a form (setext) that spans lines, and `<br>` cannot open one.
  if ((tag === "h1" || tag === "h2") && elementOf(children[0])?.tagName === "br") {
    return false;
  }
  // Below `h2` a heading is one line, so a line ending anywhere inside it (text, title, attribute),
  // Or a hard break needs the directive.
  return !/^h[3-6]$/.test(tag) || !/\\n|"tagName":"br"/.test(JSON.stringify(el));
}

function holdsTag(children: readonly ChildSlot[], tag: string): boolean {
  return children.some((child) => {
    const el = elementOf(child);
    return el !== undefined && (el.tagName === tag || holdsTag(childList(el), tag));
  });
}

/** Whether an element carries anything its tag's markdown form would not write back. */
function needsDirective(el: JxElement, tag: string, allowlist: ReadonlySet<string>): boolean {
  // A computed-children template and a legacy repeater object have no markdown spelling.
  if (boundText(el) || (el.children !== undefined && !Array.isArray(el.children))) {
    return true;
  }
  if (
    Object.keys(el).some(
      (key) => !["attributes", "children", "tagName", "textContent"].includes(key),
    )
  ) {
    return true;
  }
  if (!hasOnlyMarkdownAttributes(el, tag)) {
    return true;
  }
  const hasText = staticText(el) !== undefined && staticText(el) !== "";
  if (hasText && childList(el).length > 0) {
    return true;
  }
  if (INLINE_ONLY_FORMS.has(tag) && !fitsInline(el, tag, allowlist)) {
    return true;
  }
  if (tag === "code") {
    const text = el.textContent;
    return !isString(text) || text === "" || /[\r\n]/.test(text) || childList(el).length > 0;
  }
  if (NEEDS_CONTENT.has(tag) && !hasText && childList(el).length === 0) {
    return true;
  }
  // A mark inside itself spells `~~~~` or `****`, and a link inside a link is only brackets.
  if (
    (tag === "a" || tag === "del" || tag === "em" || tag === "strong") &&
    holdsTag(childList(el), tag)
  ) {
    return true;
  }
  return tag === "pre" && !isFence(el);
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
  return attributes.length === 0 && !needsDirective(slot, tag, MD_ALL) ? slot : null;
}

/** Whether a table cell holds only what a GFM cell can: one trimmed line of inline content. */
function isGfmCell(cell: JxElement): boolean {
  const slots = cell.textContent == null ? childList(cell) : [String(cell.textContent)];
  const [first] = slots;
  const last = slots.at(-1);
  if ((isString(first) && /^\s/.test(first)) || (isString(last) && /\s$/.test(last))) {
    return false;
  }
  return slots.every((child) =>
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
      !needsDirective(part, partTag, allowlist) &&
      holdsNatively(part, allowlist)
    );
  });
}

/** The inline marks that run together when two of one kind touch. */
const MARK_TAGS: ReadonlyMap<string, string> = new Map([
  ["delete", "del"],
  ["emphasis", "em"],
  ["inlineCode", "code"],
  ["strong", "strong"],
]);

/**
 * Keep a text directive apart from the text around it, which no escape of remark's does: a colon
 * before it would spell a leaf directive (`::name`), an empty one runs into whatever follows unless
 * it carries `[]`, and a `{` after one without attributes would be read as them. Those nodes are
 * written verbatim (`html` ones would turn a line ending before them into a space).
 */
function guardTextDirectives(nodes: MdastNode[]): MdastNode[] {
  const out: MdastNode[] = [];
  let bareBefore = false;
  for (const [index, node] of nodes.entries()) {
    const follows = bareBefore;
    bareBefore = node.type === "textDirective" && Object.keys(node.attributes ?? {}).length === 0;
    const value = node.type === "text" ? (node.value ?? "") : "";
    const colon = nodes[index + 1]?.type === "textDirective" && value.endsWith(":");
    const brace = follows && value.startsWith("{");
    const twin = node.type === nodes[index - 1]?.type ? MARK_TAGS.get(node.type) : undefined;
    if (twin) {
      // Two of one mark side by side spell `~~~~` or a longer code span: the second is a directive.
      const children = node.children ?? [{ type: "text", value: node.value ?? "" }];
      out.push({
        attributes: {},
        children: labelSafe(children),
        name: twin,
        type: "textDirective",
      });
      continue;
    }
    if (colon || brace) {
      const inner = value.slice(brace ? 1 : 0, colon ? -1 : undefined);
      if (brace) {
        out.push({ type: "jxRaw", value: String.raw`\{` });
      }
      out.push({ type: "text", value: inner });
      if (colon) {
        out.push({ type: "jxRaw", value: String.raw`\:` });
      }
    } else if (node.type === "textDirective") {
      // A line ending inside the braces would break the block the directive sits in.
      const attributes = Object.fromEntries(
        Object.entries(node.attributes ?? {}).map(([key, held]) => [
          key,
          /[\r\n]/.test(held) ? labelText(held) : held,
        ]),
      );
      const children = guardTextDirectives(node.children ?? []);
      if (bareBefore && children.length === 0) {
        out.push({ type: "jxRaw", value: `:${node.name}[]` });
      } else {
        out.push({ ...node, attributes, children });
      }
    } else {
      out.push(node.children ? { ...node, children: guardTextDirectives(node.children) } : node);
    }
  }
  return out;
}

/** A footnote reference, which only reads back as one from inside a paragraph. */
function isFootnoteRef(slot: ChildSlot): boolean {
  const el = elementOf(slot);
  return el !== undefined && footnoteRefId(el) !== null;
}

/** An element that carries nothing: the empty paragraph Studio seeds a document with (§3.1). */
function isBareEmptyParagraph(el: JxElement): boolean {
  return (
    el.tagName === "p" &&
    Object.keys(el).every(
      (key) =>
        key === "tagName" ||
        (key === "textContent" && el.textContent === "") ||
        (key === "children" && Array.isArray(el.children) && el.children.length === 0),
    )
  );
}

/** Whether `slot` is phrasing content: text, or an inline element holding only phrasing content. */
function isPhrasing(slot: ChildSlot, allowlist: ReadonlySet<string>): boolean {
  // A hole a hand-edited document left writes nothing, so it breaks no run.
  if (slot === null || slot === undefined || isString(slot) || isNumber(slot)) {
    return true;
  }
  const el = elementOf(slot);
  if (!el || !isString(el.tagName)) {
    return false;
  }
  const tag = el.tagName;
  if (!MD_INLINE.has(tag) && MD_BLOCK.has(tag) && allowlist.has(tag)) {
    return false;
  }
  if (el.children === undefined) {
    return true;
  }
  return Array.isArray(el.children) && el.children.every((c) => isPhrasing(c, allowlist));
}

/**
 * Whether children are one run of inline content with at least one text or markdown inline anchor,
 * so an element holding only components stays a container.
 */
function isInlineOnly(children: readonly ChildSlot[], allowlist: ReadonlySet<string>): boolean {
  return (
    children.every((c) => isPhrasing(c, allowlist)) &&
    children.some((c) => isString(c) || isNumber(c) || MD_INLINE.has(String(elementOf(c)?.tagName)))
  );
}

/* A label ends at an unbalanced bracket or a line ending wherever it is, a nested directive's
   attribute or a link's destination included, and remark does not escape them there. They are held
   as private-use characters and written as character references once the markdown exists. */
const LABEL_HELD: readonly (readonly [string, string, string])[] = [
  ["[", "\uFDD0", "&#x5B;"],
  ["]", "\uFDD1", "&#x5D;"],
  ["\n", "\uFDD2", "&#xA;"],
  ["\r", "\uFDD3", "&#xD;"],
  ["\\", "\uFDD4", "&#x5C;"],
];

function labelText(value: string): string {
  let text = value;
  for (const [char, held] of LABEL_HELD) {
    text = text.replaceAll(char, held);
  }
  return text;
}

/* A bare address in a label swallows what follows it: `\]`, `&#xA;` or `>` becomes part of the link.
   A character reference in the address stops the tokenizer there, and GFM still links the decoded
   text, trimmed where it should be. */
const ADDRESS_HELD: readonly (readonly [RegExp, string, string])[] = [
  [/(?<=https?):(?=\/\/)/gi, "\uFDD5", "&#x3A;"],
  [/(?<=\bwww)\./gi, "\uFDD6", "&#x2E;"],
];

/** Holds every bare address inside a directive label. */
function holdAddresses(node: MdastNode, inLabel = false) {
  const label = inLabel || node.type === "leafDirective" || node.type === "textDirective";
  if (inLabel && node.type === "text") {
    for (const [pattern, held] of ADDRESS_HELD) {
      node.value = String(node.value ?? "").replace(pattern, held);
    }
  }
  for (const child of node.children ?? []) {
    holdAddresses(child, label);
  }
}

/* Remark escapes every colon that a letter or digit follows, because it could open a directive. The
   author's `note:this` and `9:30am-5pm` read back as prose (see `isBareDirectiveElement`), so they are
   written as typed. Only in a plain word: beside anything else remark writes (an escape, an address,
   a held character) a bare colon can read as something new, and remark's own spelling is safe. A
   placeholder character would not do: the writer takes one for a letter and encodes it beside an
   `_`. */
const PROSE_COLON = /(?<![:\\]):/g;

const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9-]*/;

/* No element name starts with a digit or a non-ASCII character, so the reader takes such a colon as
   text (`prose-colon.ts`) and it needs no escape. */
const NEVER_A_NAME = /^(?:[0-9]|[\u{80}-\u{10FFFF}])/u;

/** A word with nothing in it that is escaped, encoded or linked when written. */
const PLAIN_WORD = /^[A-Za-z0-9:.,;!?'"()-]*$/;

/** `value` cut at every colon that is written here rather than by remark. */
function splitProseColons(value: string, followed: boolean): MdastNode[] {
  const out: MdastNode[] = [];
  let done = 0;
  for (const { index } of value.matchAll(PROSE_COLON)) {
    const rest = value.slice(index + 1);
    const name = PLAIN_NAME.exec(rest)?.[0];
    const word = value.slice(0, index).split(/\s/).at(-1)! + value.slice(index).split(/\s/)[0]!;
    let written: string | undefined;
    if (NEVER_A_NAME.test(rest)) {
      written = ":";
    } else if (
      name !== undefined &&
      // At the end of the run, whatever follows is read with the name (`_`: see `carriesName`).
      (name.length === rest.length ? !followed : rest[name.length] !== ":") &&
      PLAIN_WORD.test(word) &&
      !/www\./i.test(word) &&
      !isBareDirectiveElement(name.replace(/-+$/, ""))
    ) {
      written = ":";
    }
    if (written !== undefined) {
      out.push(
        { type: "text", value: value.slice(done, index) },
        { type: "jxRaw", value: written },
      );
      done = index + 1;
    }
  }
  // Untouched text stays, empty or not: an empty label is what writes `:span[]`.
  if (done === 0) {
    return [{ type: "text", value }];
  }
  out.push({ type: "text", value: value.slice(done) });
  return out.filter((node) => node.value !== "");
}

/** Whether `node` is an emphasis or strong emphasis this document writes with `_`. */
function isUnderscored(node: MdastNode, markers: MarkdownMarkers): boolean {
  return (node.type === "emphasis" || node.type === "strong") && markers[node.type] === "_";
}

/**
 * Whether a directive name that has run over a closing `_` could go on into `next`, the node
 * written after the mark. A name holds `_` and `-` but ends in neither, so `_Note:this_` closes its
 * emphasis while `_Note:this_-foo` opens `:this_-foo`. With nothing after the mark, the answer is
 * the enclosing mark's (`continued`).
 */
function carriesName(
  next: MdastNode | undefined,
  markers: MarkdownMarkers,
  continued: boolean,
): boolean {
  if (!next) {
    return continued;
  }
  if (next.type === "text") {
    // One UTF-16 unit, as the parser reads it: half an emoji is not a symbol, so a name takes it.
    return !/^(?![-_])[\s\p{P}\p{S}]/u.test((next.value ?? "").charAt(0));
  }
  return isUnderscored(next, markers);
}

/**
 * Writes bare the colons of plain words, and those no name can follow. `continued` says that `node`
 * closes with a `_` a directive name could run over and go on from, so its last text is followed.
 */
function holdProseColons(node: MdastNode, markers: MarkdownMarkers, continued = false) {
  if (!node.children) {
    return;
  }
  node.children = node.children.flatMap((child, index, all) => {
    if (child.type === "text") {
      return splitProseColons(child.value ?? "", index < all.length - 1 || continued);
    }
    // An address that is its own text is written `<…>`, which splitting its colons would undo.
    const [only, ...rest] = child.children ?? [];
    const autolink =
      child.type === "link" &&
      rest.length === 0 &&
      only?.type === "text" &&
      (child.url === only.value || child.url === `mailto:${only.value}`);
    if (!autolink) {
      holdProseColons(
        child,
        markers,
        isUnderscored(child, markers) && carriesName(all[index + 1], markers, continued),
      );
    }
    return [child];
  });
}

/** The held characters written back as the character references markdown reads. */
function releaseHeld(markdown: string): string {
  let text = markdown;
  for (const [, held, entity] of [...LABEL_HELD, ...ADDRESS_HELD]) {
    text = text.replaceAll(held, entity);
  }
  return text;
}

/**
 * The inline spellings a directive label (and a GFM cell) cannot hold, rewritten to ones it can: a
 * hard break to `<br>`, and a code span holding a bracket or a line ending to `:code[…]`.
 */
function labelSafe(nodes: MdastNode[]): MdastNode[] {
  return nodes.map((node) => {
    if (node.type === "break") {
      return { type: "html", value: "<br>" };
    }
    if (node.type === "inlineCode" && /[[\]\r\n]/.test(node.value ?? "")) {
      return {
        attributes: {},
        children: [{ type: "text", value: node.value ?? "" }],
        name: "code",
        type: "textDirective",
      };
    }
    const safe: MdastNode = { ...node };
    if (safe.attributes) {
      safe.attributes = Object.fromEntries(
        Object.entries(safe.attributes).map(([key, value]) => [key, labelText(value)]),
      );
    }
    for (const key of ["alt", "title", "url"] as const) {
      const value = safe[key];
      if (isString(value)) {
        safe[key] = labelText(value);
      }
    }
    if (safe.children) {
      safe.children = labelSafe(safe.children);
    }
    return safe;
  });
}

/** One paragraph of inline content. A hard break ending it would read as a backslash. */
function paragraphOf(children: readonly ChildSlot[], allowlist: ReadonlySet<string>): MdastNode {
  const nodes = convertJxChildren(children, false, allowlist);
  if (nodes.at(-1)?.type === "break") {
    nodes[nodes.length - 1] = { attributes: {}, children: [], name: "br", type: "textDirective" };
  }
  return { children: nodes, type: "paragraph" };
}

/**
 * The children of the document root, of a directive body or of a block quote. A run of inline
 * siblings holding text is one paragraph; an inline element with no text beside it is a block
 * directive that reads back as itself; whitespace between blocks is dropped. Inside a phrasing
 * directive the transpiler unwraps paragraphs, so a real `p` is written as a directive there.
 */
function flowChildren(
  children: readonly ChildSlot[],
  parentTag: string,
  allowlist: ReadonlySet<string>,
): MdastNode[] {
  const out: MdastNode[] = [];
  let run: ChildSlot[] = [];
  const flush = () => {
    const anchored = run.some(
      (c) => isNumber(c) || (isString(c) && c.trim() !== "") || isFootnoteRef(c),
    );
    if (anchored) {
      out.push(paragraphOf(run, allowlist));
    } else {
      for (const child of run) {
        const el = elementOf(child);
        if (el) {
          out.push(partToDirective(el, allowlist));
        }
      }
    }
    run = [];
  };
  for (const child of children) {
    if (isPhrasing(child, allowlist)) {
      run.push(child);
      continue;
    }
    flush();
    const el = elementOf(child);
    if (!el || isBareEmptyParagraph(el)) {
      continue;
    }
    if (el.tagName === "p" && PHRASING_ELEMENTS.has(parentTag)) {
      out.push(partToDirective(el, allowlist));
      continue;
    }
    const converted = blockChild(el, allowlist);
    if (converted) {
      out.push(converted);
    }
  }
  flush();
  return out;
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
    // A note nothing cites has no backlinks, and its paragraph may hold `textContent` only.
    if (last?.tagName === "p" && Array.isArray(last.children)) {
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
  const tag = isString(el.tagName) ? el.tagName : "div";
  const attributes = collectDirectiveAttrs(el, tag);
  const name = directiveName(tag);
  const text = contentText(el);
  if (text !== undefined) {
    return {
      attributes,
      children: [{ type: "text", value: text }],
      name,
      type: "leafDirective",
    };
  }
  const children = childList(el);
  if (children.length === 0) {
    return { attributes, children: [], name, type: "leafDirective" };
  }
  /* A label only where there is text to protect from a paragraph: an element holding nothing but
     inline elements reads back from a container of block directives, which is how hand-written
     files spell it. A list or table part keeps its label either way. */
  if (
    isInlineOnly(children, allowlist) &&
    (PART_TAGS.has(tag) || children.some((c) => isString(c) || isNumber(c)))
  ) {
    return {
      attributes,
      children: labelSafe(convertJxChildren(children, false, allowlist)),
      name,
      type: "leafDirective",
    };
  }
  return {
    attributes,
    children: flowChildren(children, tag, allowlist),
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
    needsDirective(el, tag, allowlist) ||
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
    return flowChildren(childList(e), "", allowlist);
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
        out.push(paragraphOf(run, allowlist));
        run = [];
      }
    };
    for (const child of childList(e)) {
      if (isPhrasing(child, allowlist)) {
        run.push(child);
      } else {
        flush();
        const part = elementOf(child);
        // An empty paragraph would open the item on a blank line, which ends it.
        if (part && isBareEmptyParagraph(part)) {
          continue;
        }
        const converted = blockChild(child, allowlist);
        if (converted) {
          out.push(converted);
        }
      }
    }
    flush();
    return out;
  };

  switch (mdastType) {
    case "heading": {
      return {
        // A heading is one line, like a label.
        children: labelSafe(inline(el)),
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
          children: labelSafe(inline(cell)),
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

/** Refuse what no directive can carry, before anything is written. */
function refuse(tag: string, what: string, why: string): never {
  throw new Error(
    `Markdown cannot express ${what} on ${tag} (${why}). Keep this element in a JSON component.`,
  );
}

/* The directive syntax's two name grammars, mirroring micromark-extension-directive's
   `factory-attributes.js` and `factory-name.js`. Anything else ends the directive, and the whole
   line reads back as text. */
const ATTRIBUTE_NAME =
  /^(?:[-_]|[^\s\p{P}\p{S}])(?:[-_:]|[^\s\p{P}\p{S}])*(?:\.(?:[-_:]|[^\s\p{P}\p{S}])+)*$/u;
const DIRECTIVE_NAME = /^[^\s\p{P}\p{S}](?:[-_]|[^\s\p{P}\p{S}])*(?<![-_])$/u;

function directiveName(name: string): string {
  return DIRECTIVE_NAME.test(name)
    ? name
    : refuse(name, "the tag name", "a directive cannot be spelled that way");
}

/**
 * Escapes for text inside a leaf or container directive's label. mdast-util-directive enters no
 * `phrasing` construct when it writes a label, so remark-stringify's phrasing escapes do not apply
 * there and `*b*` or `<b>` would re-parse as markup; these are those escapes, scoped to the label.
 */
const LABEL_RULES = [
  { character: "*" },
  { character: "_" },
  { character: "`" },
  { character: "<" },
  { character: "~" },
  { character: "[" },
  { after: String.raw`\[`, character: "!" },
  { after: "[#A-Za-z]", character: "&" },
  { after: "[A-Za-z]", character: ":" },
];

const LABEL_UNSAFE = [
  ...LABEL_RULES.map((rule) =>
    Object.assign(rule, { inConstruct: ["leafDirectiveLabel", "containerDirectiveLabel"] }),
  ),
  // The colon rule of remark-directive is skipped after an escaped character (`\*:em`), so it is
  // Repeated here for phrasing, without the `before` that lets that happen.
  { after: "[A-Za-z]", character: ":", inConstruct: ["phrasing"] },
];

/** Element props (and attributes) bound for directive attributes, keyed as the element keys them. */
type DirectiveProps = Record<string, JxDocumentValue | undefined>;

/** Elements whose element-level `value`, `checked` or `selected` is live state (§6.6). */
const CONTROL_STATE_KEYS: ReadonlySet<string> = new Set(["checked", "selected", "value"]);

/** `style[".title"]`, `$props.ref`: how a refusal names the key it means. */
function keyLabel(path: readonly string[]): string {
  return path
    .map((key, i) =>
      i === 0 ? key : /^[\w$-]+$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`,
    )
    .join("");
}

/**
 * The directive attributes for an element's keys and then its `attributes`: dot paths for nested
 * values, one string per leaf, and a throw for anything that would not read back.
 */
function directiveAttributes(tag: string, props: DirectiveProps, attributes: DirectiveProps = {}) {
  const result: Record<string, string> = {};

  const write = (name: string, value: string, path: readonly string[]) => {
    if (!ATTRIBUTE_NAME.test(name)) {
      refuse(tag, keyLabel(path), "a directive attribute cannot be spelled that way");
    }
    if (Object.hasOwn(result, name) && result[name] !== value) {
      refuse(tag, keyLabel(path), "two keys write the same attribute with different values");
    }
    result[name] = value;
  };

  /** The attribute segment for `key`, refused unless the transpiler reads it back as `key`. */
  const segment = (spelled: string, path: readonly string[]) => {
    const written = mdKey(spelled);
    if (written === "" || written.includes(".") || jxKey(written) !== spelled) {
      refuse(tag, keyLabel(path), "the key would read back as a different one");
    }
    return written;
  };

  const walk = (
    value: JxDocumentValue | undefined,
    name: string,
    path: readonly string[],
    inStyle: boolean,
  ) => {
    if (value === null || value === undefined) {
      return;
    }
    if (Array.isArray(value)) {
      refuse(tag, keyLabel(path), "a list has no attribute spelling");
    }
    if (value === false && !path.at(-1)!.startsWith("aria-")) {
      refuse(tag, keyLabel(path), 'it would read back as the string "false", which is true');
    }
    if (!isJsonObject(value)) {
      write(name, String(value), path);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      const childPath = [...path, key];
      let spelled = key;
      // A style key holding a block is written without its `:`, `::` or `@` prefix (§7.3).
      if (inStyle && isJsonObject(child) && !isRef(child)) {
        spelled = styleAttributeName(key);
        const [read] = Object.keys(applyStyleKeyMapping({ [spelled]: {} }));
        if (read !== key) {
          refuse(tag, keyLabel(childPath), "the style key would read back as a different one");
        }
      }
      walk(child, `${name}.${segment(spelled, childPath)}`, childPath, inStyle);
    }
  };

  const entry = (key: string, value: JxDocumentValue | undefined, elementLevel: boolean) => {
    if (key === "hidden" && (value === true || value === false || value === "")) {
      if (value === true) {
        write("hidden", "", [key]);
      }
      return;
    }
    if (
      elementLevel &&
      CONTROL_STATE_KEYS.has(key) &&
      (isRef(value) || (isString(value) && value.includes("${")))
    ) {
      refuse(tag, key, "a bound value would read back as the control's default");
    }
    walk(value, segment(key, [key]), [key], key === "style");
  };

  for (const [key, value] of Object.entries(props)) {
    entry(key, value, true);
  }
  for (const [key, value] of Object.entries(attributes)) {
    entry(key, value, false);
  }
  return result;
}

function collectDirectiveAttrs(el: JxElement, tag: string) {
  const props: DirectiveProps = {};

  for (const [key, value] of Object.entries(el)) {
    if (key === "tagName" || key === "attributes") {
      continue;
    }
    if (key === "textContent") {
      // Static text is the directive's content; a binding or raw text has nowhere else to go.
      if (isRawText(el) || (value !== null && !isString(value) && !isNumber(value))) {
        props.textContent = value;
      } else if (value !== null && value !== "" && childList(el).length > 0) {
        refuse(tag, "textContent", "it sits beside children, and only one can be the content");
      }
      continue;
    }
    if (key === "children") {
      /* An array is the directive's body. A legacy repeater object and a computed-children template
         (spec.md §8.4) have no body to be, so the attribute is the only place they can survive a
         save. */
      if (isJsonObject(value) || isTemplateString(value)) {
        props.children = value;
      }
      continue;
    }
    props[key] = value;
  }

  return directiveAttributes(tag, props, el.attributes);
}

/** An element's text as directive content, or `undefined` when it has none to write there. */
function contentText(el: JxElement): string | undefined {
  const text = isRawText(el) ? undefined : staticText(el);
  return text === "" ? undefined : text;
}

/** An element written inline, as a text directive. */
function textDirective(el: JxElement, tag: string, allowlist: ReadonlySet<string>): MdastNode {
  const text = contentText(el);
  return {
    attributes: collectDirectiveAttrs(el, tag),
    children: labelSafe(
      text === undefined
        ? convertJxChildren(childList(el), false, allowlist)
        : [{ type: "text", value: text }],
    ),
    name: directiveName(tag),
    type: "textDirective",
  };
}

/**
 * An element as a leaf or container directive. A phrasing tag keeps its inline content in one
 * paragraph, which the transpiler unwraps; every other tag writes inline content as a leaf label
 * (§4.2), where no paragraph is invented for it.
 */
function blockDirective(el: JxElement, tag: string, allowlist: ReadonlySet<string>): MdastNode {
  if (!PHRASING_ELEMENTS.has(tag)) {
    return partToDirective(el, allowlist);
  }
  const attributes = collectDirectiveAttrs(el, tag);
  const name = directiveName(tag);
  const text = contentText(el);
  const children = childList(el);
  if (text === undefined && children.length === 0) {
    return { attributes, children: [], name, type: "leafDirective" };
  }
  let body: MdastNode[];
  if (text !== undefined) {
    body = [{ children: [{ type: "text", value: text }], type: "paragraph" }];
  } else if (children.every((c) => isPhrasing(c, allowlist))) {
    body = [paragraphOf(children, allowlist)];
  } else {
    body = flowChildren(children, tag, allowlist);
  }
  return { attributes, children: body, name, type: "containerDirective" };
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
  if (!isBlock) {
    return textDirective(el, tag, allowlist);
  }
  return PART_TAGS.has(tag) ? partToDirective(el, allowlist) : blockDirective(el, tag, allowlist);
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
  const props: DirectiveProps = {};
  for (const [key, value] of Object.entries(el)) {
    if (key === "$prototype" || key === "map" || key === "tagName") {
      continue;
    }
    props[key] = value;
  }
  const attributes = directiveAttributes(prototype, props);
  const map = elementOf(el.map);
  let mapNode: MdastNode | null = null;
  if (map) {
    if (!isBlock) {
      mapNode = convertJxNode(map, false, allowlist);
    } else if (MD_INLINE.has(String(map.tagName)) || isBareEmptyParagraph(map)) {
      // Written natively, either would read back as a paragraph or as nothing.
      mapNode = partToDirective(map, allowlist);
    } else {
      mapNode = blockChild(map, allowlist);
    }
  }
  return {
    attributes,
    children: mapNode ? [mapNode] : [],
    name: prototype,
    type: isBlock ? "containerDirective" : "textDirective",
  };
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
 * - `mode: "export"` — clean GFM: Jx decoration stripped, wrappers unwrapped, custom elements
 *   inlined via `componentDefs`, templates evaluated via injected hooks.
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
  const unread = opts.source === undefined ? null : unreadFrontmatter(opts.source);
  const ownsChildren = unread?.children !== undefined && sameValue(unread.children, doc.children);
  const hasChildren = Array.isArray(doc.children) && doc.children.length > 0;

  if (opts.frontmatter !== false) {
    const frontmatter: DirectiveProps = {};
    for (const [key, value] of Object.entries(doc)) {
      if (key === "children") {
        continue;
      }
      frontmatter[key] = value;
    }

    /* A `children` entry stays while a body takes its place, or while it IS what the document holds
       (an empty body). A body the author emptied takes the entry with it, or it would come back. */
    if (
      unread?.children !== undefined &&
      (ownsChildren || (hasChildren && hasContent(opts.source)))
    ) {
      frontmatter.children = unread.children;
    }
    if (Object.keys(frontmatter).length > 0) {
      const sourceYaml = opts.source === undefined ? null : frontmatterText(opts.source);
      const spliced =
        sourceYaml === null
          ? null
          : spliceFrontmatter(frontmatter, sourceYaml, (values) => stringifyFrontmatter(values));
      const written = spliced ?? stringifyFrontmatter(frontmatter);
      lines.push("---", ...commentedOut(unread?.block), written, "---", "");
    } else if (unread?.block) {
      lines.push(unread.block, "");
    } else if (unread && unread.comments.length > 0) {
      lines.push("---", ...unread.comments, "---", "");
    }
  }

  let body = "";
  if (hasChildren && !(ownsChildren && opts.frontmatter !== false)) {
    const markers =
      opts.source === undefined
        ? ({ bullet: "-", emphasis: "*", strong: "*" } satisfies MarkdownMarkers)
        : sourceMarkers(opts.source);
    body = writeBody(doc, opts, markers);
    /* A block on its own is written as this file writes it. The one thing the writer reads from the
       source is handed over short, or every block would parse the whole file again. */
    const chunkOpts: Pick<SerializeOptions, "allowlist" | "source"> = {};
    if (opts.allowlist) {
      chunkOpts.allowlist = opts.allowlist;
    }
    if (opts.source && writesEmptyParagraph(bodyText(opts.source))) {
      chunkOpts.source = "<p></p>";
    }
    if (opts.source !== undefined) {
      const source = bodyText(opts.source);
      const tools = {
        parse: parseMarkdown,
        rewrite: (markdown: string) => writeBody(readBody(markdown), chunkOpts, markers).trim(),
      };
      body = keepSourceBlocks(keepInertBlocks(body, source, parseMarkdown), source, tools);
      body = keepInlineComments(body, source, tools);
    }
  } else if (opts.source !== undefined) {
    body = keepInertBlocks(body, bodyText(opts.source), parseMarkdown);
  }
  lines.push(body);

  const text = `${lines.join("\n").trim()}\n`;
  // A file written with CRLF stays one: the writer emits LF, and soft breaks carry the source's CR.
  return opts.source !== undefined && usesCrlf(opts.source)
    ? text.replaceAll(/\r?\n/g, "\r\n")
    : text;
}

/** A body read on its own: the leading line keeps a `---` from reading as frontmatter. */
function readBody(markdown: string): JxDocument {
  return transpileJxMarkdown(`\n${markdown}`);
}

/** The Markdown of a document's children. */
function writeBody(
  doc: JxElement,
  opts: Pick<SerializeOptions, "allowlist" | "source">,
  markers: MarkdownMarkers,
): string {
  if (!Array.isArray(doc.children) || doc.children.length === 0) {
    return "";
  }
  const mdast = jxToMdast(doc, opts);
  const processor = createProcessor()
    .use(remarkGfm)
    .use(remarkJxDirective)
    .use(remarkStringifyPlugin, {
      ...markers,
      handlers: { jxRaw: (node: MdastNode) => node.value ?? "" },
      unsafe: LABEL_UNSAFE,
    });
  // Never squeeze blank lines here: inside a fence or a block scalar they are the author's text.
  holdAddresses(mdast);
  holdProseColons(mdast, markers);
  return releaseHeld(processor.stringify(mdast));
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
/**
 * A block that is no mapping, as comment lines above the keys an author has since added. A comment
 * stays through every later save; the same lines moved into the body would not.
 */
function commentedOut(block: string | null | undefined): string[] {
  return (block?.split("\n").slice(1, -1) ?? []).map((line) =>
    line.startsWith("#") ? line : `# ${line}`.trimEnd(),
  );
}

const ONLY_COMMENTS = /^(?:\s*<!--(?:(?!-->)[\s\S])*-->)+\s*$/;

/** Whether the body of `source` holds more than comments and link definitions. */
function hasContent(source: string | undefined): boolean {
  const tree = createProcessor()
    .use(remarkParsePlugin)
    .use(remarkGfm)
    .use(remarkJxDirective)
    .parse(bodyText(source ?? ""));
  // Comments and definitions convert to nothing; any other HTML becomes part of the document.
  return (tree.children ?? []).some(
    (node) =>
      node.type !== "definition" && !(node.type === "html" && ONLY_COMMENTS.test(node.value ?? "")),
  );
}

/** The markers the body of `source` was written with (`source-style.ts`). */
function sourceMarkers(source: string): MarkdownMarkers {
  const body = bodyText(source);
  return markdownMarkers(parseMarkdown(body), body);
}

/** The mdast tree of a Markdown body, with the syntax this module writes. */
function parseMarkdown(body: string): MdastNode {
  return createProcessor().use(remarkParsePlugin).use(remarkGfm).use(remarkJxDirective).parse(body);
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
