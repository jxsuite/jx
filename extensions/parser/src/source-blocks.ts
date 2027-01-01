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

/** What the blocks after one hold that could close what it opens. */
interface Ahead {
  /** Their raw HTML. Code that only quotes a closing tag closes nothing. */
  html: string;
  /** How many lines of them open or close math. */
  mathLines: number;
}

const mathLines = (node: MdastNode, text: string) =>
  node.type === "code" ? 0 : (text.match(MATH_LINE)?.length ?? 0);

/**
 * What a top-level node leaves open: HTML elements by name, and a `$$` math block. Only what is
 * closed further down counts, so a stray tag or `$$` does not run the rest of the file together.
 */
function track(
  node: MdastNode,
  text: string,
  ahead: Ahead,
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
      } else if (!self && !VOID.has(tag) && ahead.html.includes(`</${tag}`)) {
        open.push(tag);
      }
    }
  }
  if (mathLines(node, text) % 2 === 0) {
    return math;
  }
  // A lone `$$` before a whole math block leaves an even number ahead, and opens nothing.
  return !math && ahead.mathLines % 2 === 1;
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
  const ahead: Ahead[] = [];
  let later: Ahead = { html: "", mathLines: 0 };
  for (const { node, from, to } of all.toReversed()) {
    ahead.unshift(later);
    later = {
      html: node.type === "html" ? `${node.value?.toLowerCase() ?? ""}${later.html}` : later.html,
      mathLines: later.mathLines + mathLines(node, source.slice(from, to)),
    };
  }
  for (const [index, { node, from, to }] of all.entries()) {
    begun ??= from;
    math = track(node, source.slice(from, to), ahead[index]!, open, math);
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
  // One that reads differently beside its neighbours is found by halving: each pass reads the
  // Whole document, so trying them one by one would cost a pass per swap.
  const safe: Swap[] = [];
  const keep = (some: readonly Swap[]) => {
    if (same(apply([...safe, ...some].toSorted((a, b) => a.at - b.at)))) {
      safe.push(...some);
    } else if (some.length > 1) {
      const half = Math.ceil(some.length / 2);
      keep(some.slice(0, half));
      keep(some.slice(half));
    }
  };
  keep(swaps);
  return apply(safe.toSorted((a, b) => a.at - b.at));
}
