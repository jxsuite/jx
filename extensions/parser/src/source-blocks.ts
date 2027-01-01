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

/** What a top-level node leaves open: HTML elements by name, and a `$$` math block. */
function track(node: MdastNode, text: string, open: string[], math: boolean): boolean {
  if (node.type === "html") {
    for (const [, slash, name = "", self] of (node.value ?? "")
      .replaceAll(COMMENT, "")
      .matchAll(TAG)) {
      const tag = name.toLowerCase();
      if (slash) {
        const at = open.lastIndexOf(tag);
        if (at !== -1) {
          open.length = at;
        }
      } else if (!self && !VOID.has(tag) && tag !== "p" && tag !== "li") {
        open.push(tag);
      }
    }
  }
  if (node.type === "code") {
    return math;
  }
  return (text.match(/^[ \t]*\$\$|\$\$[ \t]*$/gm)?.length ?? 0) % 2 === 1 ? !math : math;
}

/**
 * The source cut at its top-level blocks. An element opened in one block and closed in a later one,
 * or math with blank lines in it, is one chunk.
 */
function chunks(source: string, nodes: readonly MdastNode[]): string[] {
  const out: string[] = [];
  const open: string[] = [];
  let math = false;
  let from: number | null = null;
  for (const [index, node] of nodes.entries()) {
    const start = startOffset(node);
    const next = nodes[index + 1];
    const end = (next && startOffset(next)) ?? source.length;
    if (start === null) {
      continue;
    }
    from ??= start;
    math = track(node, source.slice(start, end).trimEnd(), open, math);
    if ((open.length === 0 && !math) || index === nodes.length - 1) {
      out.push(source.slice(from, end).trimEnd());
      from = null;
    }
  }
  return out;
}

/** `text` as whole lines of `body`, at or after `from`. */
function find(body: string, text: string, from: number): number {
  for (let at = body.indexOf(text, from); at !== -1; at = body.indexOf(text, at + 1)) {
    const end = at + text.length;
    const opens = at === 0 || body.slice(at - 2, at) === "\n\n";
    if (opens && (end === body.length || body[end] === "\n")) {
      return at;
    }
  }
  return -1;
}

export interface SourceBlockTools {
  parse: (markdown: string) => MdastNode;
  /** What the writer makes of this Markdown on its own. */
  rewrite: (markdown: string) => string;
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
  { parse, rewrite }: SourceBlockTools,
): string {
  const source = sourceBody.replaceAll("\r\n", "\n");
  const swaps: { at: number; length: number; text: string }[] = [];
  let cursor = 0;
  for (const text of chunks(source, parse(source).children ?? [])) {
    const written = rewrite(text);
    const at = written === "" ? -1 : find(body, written, cursor);
    if (at === -1) {
      continue;
    }
    cursor = at + written.length;
    // Text already in the body (a comment put back just before) is not written twice.
    if (written !== text && find(body, text, 0) === -1) {
      swaps.push({ at, length: written.length, text });
    }
  }
  if (swaps.length === 0) {
    return body;
  }
  const meaning = rewrite(body);
  const same = (markdown: string) => {
    const written = rewrite(markdown);
    return written === meaning || written === body.trim();
  };
  const apply = (chosen: typeof swaps) => {
    let out = body;
    for (const { at, length, text } of chosen.toReversed()) {
      out = out.slice(0, at) + text + out.slice(at + length);
    }
    return out;
  };
  const all = apply(swaps);
  if (same(all)) {
    return all;
  }
  // One of them reads differently beside its neighbours: keep those that do not.
  const safe: typeof swaps = [];
  for (const swap of swaps) {
    if (same(apply([...safe, swap]))) {
      safe.push(swap);
    }
  }
  return apply(safe);
}
