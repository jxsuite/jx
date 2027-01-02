/**
 * A block nobody edited keeps the text its author wrote. Markdown holds more than a Jx node can: a
 * comment or a stray closing tag inside a line, a list, a quote, a directive or raw HTML, and TeX
 * between `$$` lines that the writer would escape. Where a source block, written on its own, is
 * exactly what is about to be saved, the source text takes its place.
 *
 * @docs framework/site/jx-markdown
 */
import { startOffset } from "./source-style.ts";
import type { MdastNode } from "./types.ts";

export const COMMENT = /<!--(?:(?!-->)[\s\S])*-->/g;
const TAG = /<(\/?)([A-Za-z][A-Za-z0-9-]*)(?:[^<>"']|"[^"]*"|'[^']*')*?(\/?)>/g;

const CLOSING = /<\/([A-Za-z][A-Za-z0-9-]*)/g;
const CODE_SPAN = /(`+)(?:(?!\1)[^\n])+\1/g;

/** Elements HTML never closes. */
const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));

/** Text the writer cannot say back: a comment or tag, or TeX between dollar signs. */
const HELD = /<[!?/A-Za-z]|\$/;

/** A line that opens or closes a math block. */
const MATH_LINE = /^[ \t]*\$\$[ \t]*$/gm;

/** Where the last block that could close something stands, by what it could close. */
interface Closers {
  tags: Map<string, number>;
  math: number;
}

/** A `$$` that ends a block of prose closes what stands above it, and opens nothing. */
const TRAILS_PROSE = /^(?![ \t]*\$\$)[\s\S]*\n[ \t]*\$\$[ \t]*$/;

/**
 * The closing tags and `$$` lines of the source, outside code. A closer counts wherever it stands,
 * in a paragraph or a quote as well as on its own.
 */
function closersOf(texts: readonly { node: MdastNode; text: string }[]): Closers {
  const closers: Closers = { math: -1, tags: new Map() };
  for (const [index, { node, text }] of texts.entries()) {
    if (node.type === "code") {
      continue;
    }
    for (const [, name = ""] of text.replaceAll(CODE_SPAN, "").matchAll(CLOSING)) {
      closers.tags.set(name.toLowerCase(), index);
    }
    if (text.search(MATH_LINE) !== -1) {
      closers.math = index;
    }
  }
  return closers;
}

/**
 * What a top-level node leaves open: HTML elements by name, and a `$$` math block. Only what is
 * closed further down counts, so a stray tag or `$$` does not run the rest of the file together.
 */
function track(
  { node, text, index }: { node: MdastNode; text: string; index: number },
  closers: Closers,
  open: string[],
  math: boolean,
): boolean {
  if (node.type === "html") {
    const markup = (node.value ?? "").replaceAll(COMMENT, "");
    for (const [, slash, name = "", self] of markup.matchAll(TAG)) {
      const tag = name.toLowerCase();
      if (slash) {
        const at = open.lastIndexOf(tag);
        if (at !== -1) {
          open.length = at;
        }
      } else if (!self && !VOID.has(tag) && (closers.tags.get(tag) ?? -1) > index) {
        open.push(tag);
      }
    }
  }
  if (node.type === "code" || (text.match(MATH_LINE)?.length ?? 0) % 2 === 0) {
    return math;
  }
  return !math && closers.math > index && !TRAILS_PROSE.test(text);
}

/** Where the line holding `offset` starts, when only indentation stands before it. */
function lineStart(source: string, offset: number): number {
  const start = source.lastIndexOf("\n", offset - 1) + 1;
  return source.slice(start, offset).trim() === "" ? start : offset;
}

/** The first and last offset of each top-level block of `source`. */
function spans(source: string, nodes: readonly MdastNode[]) {
  const starts = nodes.flatMap((node) => {
    const start = startOffset(node);
    return start === null ? [] : [{ node, from: lineStart(source, start) }];
  });
  return starts.map(({ node, from }, index) => ({
    from,
    node,
    to: from + source.slice(from, starts[index + 1]?.from ?? source.length).trimEnd().length,
  }));
}

/** A run of source that stands or falls together. */
export interface Chunk {
  from: number;
  to: number;
  text: string;
}

/**
 * The source cut at its top-level blocks. An element opened in one block and closed in a later one,
 * or math with blank lines in it, is one chunk.
 */
export function chunks(source: string, nodes: readonly MdastNode[]): Chunk[] {
  const out: Chunk[] = [];
  const open: string[] = [];
  let math = false;
  let begun: number | null = null;
  const all = spans(source, nodes).map(({ node, from, to }) => ({
    from,
    node,
    text: source.slice(from, to),
    to,
  }));
  const closers = closersOf(all);
  for (const [index, { node, text, from, to }] of all.entries()) {
    begun ??= from;
    math = track({ index, node, text }, closers, open, math);
    // A tag closed inside a paragraph or a quote never reaches the HTML blocks that pop it.
    if (node.type !== "html") {
      for (const [, name = ""] of text.replaceAll(CODE_SPAN, "").matchAll(CLOSING)) {
        const at = open.lastIndexOf(name.toLowerCase());
        if (at !== -1 && node.type !== "code") {
          open.length = at;
        }
      }
    }
    if ((open.length === 0 && !math) || index === all.length - 1) {
      out.push({ from: begun, text: source.slice(begun, to), to });
      begun = null;
    }
  }
  return out;
}

export interface SourceBlockTools {
  parse: (markdown: string) => MdastNode;
  /** What the writer makes of this Markdown on its own. */
  rewrite: (markdown: string) => string;
}

export interface Swap {
  at: number;
  length: number;
  text: string;
}

/**
 * Where each source chunk now stands in `body`. Chunks the writer spells alike are told apart only
 * by their order, so when the body holds more or fewer of them than the source did, and their texts
 * differ, none is put back: one of them was deleted or added, and which is unknown.
 */
function placements(body: string, source: string, { parse, rewrite }: SourceBlockTools): Swap[] {
  const alike = new Map<string, string[]>();
  for (const { text } of chunks(source, parse(source).children ?? [])) {
    const written = rewrite(text);
    if (written !== "") {
      alike.set(written, [...(alike.get(written) ?? []), text]);
    }
  }
  const blocks = spans(body, parse(body).children ?? []);
  const ends = new Set(blocks.map(({ to }) => to));
  const swaps: Swap[] = [];
  for (const [written, texts] of alike) {
    if (texts.every((text) => text === written || !HELD.test(text))) {
      continue;
    }
    const at = blocks
      .filter(({ from }) => body.startsWith(written, from) && ends.has(from + written.length))
      .map(({ from }) => from);
    if (at.length !== texts.length && new Set(texts).size > 1) {
      continue;
    }
    for (const [index, start] of at.entries()) {
      const text = texts[index] ?? texts[0]!;
      // A `---` opening the file would be read as frontmatter, and its indentation is trimmed.
      if (text !== written && !(start === 0 && /^(?:---|\s)/.test(text))) {
        swaps.push({ at: start, length: written.length, text });
      }
    }
  }
  return swaps.toSorted((a, b) => a.at - b.at);
}

/**
 * `body` with the author's text back for every block that reads and writes unchanged.
 *
 * @param body - The Markdown about to be saved, without frontmatter
 * @param sourceBody - The Markdown the document was read from, without frontmatter
 */
export function keepSourceBlocks(
  body: string,
  sourceBody: string,
  tools: SourceBlockTools,
): string {
  const source = sourceBody.replaceAll("\r\n", "\n");
  if (!HELD.test(source)) {
    return body;
  }
  const swaps = placements(body, source, tools);
  if (swaps.length === 0) {
    return body;
  }
  return applySwaps(body, readingSame(body, swaps, tools.rewrite));
}

/** `body` with each swap made. Swaps at one offset keep their order. */
export function applySwaps(body: string, swaps: readonly Swap[]): string {
  let out = body;
  for (const { at, length, text } of swaps.toSorted((a, b) => a.at - b.at).toReversed()) {
    out = out.slice(0, at) + text + out.slice(at + length);
  }
  return out;
}

/** Those of `swaps` that, made beside `held`, leave the writer reading `body` the same. */
export function readingSame(
  body: string,
  swaps: readonly Swap[],
  rewrite: SourceBlockTools["rewrite"],
  held: readonly Swap[] = [],
): Swap[] {
  if (swaps.length === 0) {
    return [];
  }
  const meaning = rewrite(body);
  const same = (markdown: string) => {
    const written = rewrite(markdown);
    return written === meaning || written === body.trim();
  };
  // One that reads differently beside its neighbours is found by halving: each pass reads the
  // Whole document, so trying them one by one would cost a pass per swap.
  const safe: Swap[] = [];
  const keep = (some: readonly Swap[]) => {
    if (same(applySwaps(body, [...held, ...safe, ...some]))) {
      safe.push(...some);
    } else if (some.length > 1) {
      const half = Math.ceil(some.length / 2);
      keep(some.slice(0, half));
      keep(some.slice(half));
    }
  };
  keep(swaps);
  return safe;
}
