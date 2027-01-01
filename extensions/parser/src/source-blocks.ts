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

const COMMENT = /<!--(?:(?!-->)[\s\S])*-->/g;
const TAG = /<(\/?)([A-Za-z][A-Za-z0-9-]*)(?:[^<>"']|"[^"]*"|'[^']*')*?(\/?)>/g;

/** Elements HTML never closes. */
const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));

/** Text the writer cannot say back: a comment or tag, or TeX between dollar signs. */
const HELD = /<[!?/A-Za-z]|\$/;

/** A line that opens or closes a math block. */
const MATH_LINE = /^[ \t]*\$\$[ \t]*$/gm;

/** The tags of an HTML node, in order. Any other node has none. */
function tags(node: MdastNode) {
  const markup = node.type === "html" ? (node.value ?? "").replaceAll(COMMENT, "") : "";
  return Array.from(markup.matchAll(TAG), ([, slash, name = "", self]) => ({
    closes: Boolean(slash),
    selfClosed: Boolean(self),
    tag: name.toLowerCase(),
  }));
}

/** The `$$` lines of a block, none for code. */
function mathLines(node: MdastNode, text: string): number {
  return node.type === "code" ? 0 : (text.match(MATH_LINE)?.length ?? 0);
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

/**
 * The source cut at its top-level blocks. An element opened in one block and closed in a later one,
 * or math with blank lines in it, is one chunk.
 */
function chunks(source: string, nodes: readonly MdastNode[]): string[] {
  const out: string[] = [];
  const open: string[] = [];
  let math = false;
  let begun: number | null = null;
  const all = spans(source, nodes);
  /* Only what is closed further down opens, so a stray tag or `$$` does not run the rest of the
     file together. These are the last blocks that close each element, and that hold a `$$` line. */
  const lastClose = new Map<string, number>();
  let lastMath = -1;
  for (const [index, { node, from, to }] of all.entries()) {
    for (const { closes, tag } of tags(node)) {
      if (closes) {
        lastClose.set(tag, index);
      }
    }
    if (mathLines(node, source.slice(from, to)) > 0) {
      lastMath = index;
    }
  }
  for (const [index, { node, from, to }] of all.entries()) {
    begun ??= from;
    for (const { closes, selfClosed, tag } of tags(node)) {
      if (closes) {
        const at = open.lastIndexOf(tag);
        if (at !== -1) {
          open.length = at;
        }
      } else if (!selfClosed && !VOID.has(tag) && (lastClose.get(tag) ?? -1) > index) {
        open.push(tag);
      }
    }
    const odd = mathLines(node, source.slice(from, to)) % 2 === 1;
    math = math !== odd && index < lastMath;
    if ((open.length === 0 && !math) || index === all.length - 1) {
      out.push(source.slice(begun, to));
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

interface Swap {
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
  for (const text of chunks(source, parse(source).children ?? [])) {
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
  const { rewrite } = tools;
  const meaning = rewrite(body);
  const apply = (chosen: readonly Swap[]) => {
    let out = body;
    for (const { at, length, text } of chosen.toReversed()) {
      out = out.slice(0, at) + text + out.slice(at + length);
    }
    return out;
  };
  const same = (markdown: string) => {
    const written = rewrite(markdown);
    return written === meaning || written === body.trim();
  };
  const all = apply(swaps);
  if (same(all)) {
    return all;
  }
  /* One of them reads differently beside its neighbours: keep those that do not. Each check writes
     the whole body, so the list is halved, and a few bad swaps cost a logarithmic number of them. */
  const safe: Swap[] = [];
  const keepHalves = (failed: readonly Swap[]) => {
    if (failed.length < 2) {
      return;
    }
    const half = Math.ceil(failed.length / 2);
    for (const part of [failed.slice(0, half), failed.slice(half)]) {
      if (same(apply([...safe, ...part]))) {
        safe.push(...part);
      } else {
        keepHalves(part);
      }
    }
  };
  keepHalves(swaps);
  return apply(safe);
}
