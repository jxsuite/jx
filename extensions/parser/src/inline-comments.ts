/**
 * A comment inside a block that was edited has no Jx node and no unchanged source block to come
 * back with. It goes back into the block that plainly is still that block, beside the words it
 * stood between. Where that is in doubt it is left out: a comment in the wrong place misleads.
 *
 * @docs framework/site/jx-markdown
 */
import { align } from "./inert-blocks.ts";
import { applySwaps, chunks, COMMENT, readingSame } from "./source-blocks.ts";
import type { Chunk, SourceBlockTools, Swap } from "./source-blocks.ts";
import { endOffset, startOffset } from "./source-style.ts";
import type { MdastNode } from "./types.ts";

/** A word, or one other mark. The writer's `&#x20;` is a space. */
const TOKEN = /&#x20;|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu;
const WORD = /^[\p{L}\p{N}]/u;
/** The marks a line opens with to say what block it is in. No comment stands by them. */
const MARKERS = /^[ \t]*(?:(?:>|[-*+](?=\s)|#{1,6}(?=\s)|\d+[.)](?=\s))[ \t]*)+/gm;

/** The share of words two blocks must have in common to be the same block, edited. */
const SAME_BLOCK = 0.5;
/** Past this many comparisons the blocks or words are not matched, and comments are left out. */
const LIMIT = 4_000_000;

interface Token {
  text: string;
  start: number;
  end: number;
}

function tokens(source: string, from: number, to: number): Token[] {
  const text = source
    .slice(from, to)
    .replaceAll(COMMENT, (comment) => comment.replaceAll(/[^\n]/g, " "))
    .replaceAll(MARKERS, (marks) => " ".repeat(marks.length));
  return Array.from(text.matchAll(TOKEN), ({ 0: word, index }) => ({
    end: from + index + word.length,
    start: from + index,
    text: word,
  })).filter((token) => token.text !== "&#x20;");
}

/** The comments of `source`, which code has none of: they are read from its HTML nodes. */
function commentsOf(source: string, node: MdastNode, out: Chunk[] = []): Chunk[] {
  const start = startOffset(node);
  const end = endOffset(node);
  if (node.type === "html" && start !== null && end !== null) {
    for (const { 0: text, index } of source.slice(start, end).matchAll(COMMENT)) {
      out.push({ from: start + index, text, to: start + index + text.length });
    }
  }
  for (const child of node.children ?? []) {
    commentsOf(source, child, out);
  }
  return out;
}

/** Which token of `after` each token of `before` still is, along the longest run both keep. */
function matches(before: Token[], after: Token[]): (number | undefined)[] {
  const width = after.length + 1;
  if ((before.length + 1) * width > LIMIT) {
    return [];
  }
  const longest = new Uint32Array((before.length + 1) * width);
  const at = (i: number, j: number) => longest[i * width + j] ?? 0;
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      longest[i * width + j] =
        before[i]?.text === after[j]?.text
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const pairs: (number | undefined)[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i]?.text === after[j]?.text) {
      pairs[i] = j;
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

const wordsOf = (markdown: string) =>
  tokens(markdown, 0, markdown.length).flatMap(({ text }) => (WORD.test(text) ? [text] : []));

/** The share of two blocks' words that both hold. */
function likeness(one: string[], other: string[]): number {
  const left = new Map<string, number>();
  for (const word of one) {
    left.set(word, (left.get(word) ?? 0) + 1);
  }
  let shared = 0;
  for (const word of other) {
    const count = left.get(word) ?? 0;
    if (count > 0) {
      left.set(word, count - 1);
      shared += 1;
    }
  }
  return (2 * shared) / Math.max(1, one.length + other.length);
}

/** The index of the one best score, or none when two tie or none is good enough. */
function best(scores: number[]): number | undefined {
  let top = SAME_BLOCK;
  for (const score of scores) {
    top = Math.max(top, score);
  }
  const at = scores.indexOf(top);
  return at === -1 || scores.includes(top, at + 1) ? undefined : at;
}

/**
 * Which edited block each block between two unchanged ones became. As many on each side are taken
 * in order; otherwise each must be the other's one closest.
 */
function pairEdited(sources: string[], blocks: string[]): (number | undefined)[] {
  const one = sources.map((text) => wordsOf(text));
  const other = blocks.map((text) => wordsOf(text));
  if (one.length === other.length) {
    return one.map((words, i) => (likeness(words, other[i] ?? []) >= SAME_BLOCK ? i : undefined));
  }
  if (one.length * other.length > LIMIT / 100) {
    return [];
  }
  const scores = one.map((words) => other.map((block) => likeness(words, block)));
  return scores.map((row, i) => {
    const at = best(row);
    return at !== undefined && best(scores.map((each) => each[at] ?? 0)) === i ? at : undefined;
  });
}

/** A block split in several is all of them: they are taken as one run of the body. */
function joined(body: string, source: string, blocks: Chunk[]): Chunk | undefined {
  const [first, last] = [blocks[0], blocks.at(-1)];
  if (!first || !last) {
    return undefined;
  }
  const text = body.slice(first.from, last.to);
  return likeness(wordsOf(source), wordsOf(text)) >= SAME_BLOCK
    ? { from: first.from, text, to: last.to }
    : undefined;
}

/** For each source block, the body block it now is. `keys` is what it would read unedited. */
function pairBlocks(
  body: string,
  sources: Chunk[],
  keys: string[],
  blocks: Chunk[],
): (Chunk | undefined)[] {
  const texts = blocks.map(({ text }) => text);
  const same = align(keys, texts);
  const out: (Chunk | undefined)[] = [];
  let from = 0;
  let next = 0;
  for (let i = 0; i <= sources.length; i++) {
    const pair = i === sources.length ? blocks.length : same[i];
    if (pair === undefined || (i < sources.length && keys[i] !== texts[pair])) {
      continue;
    }
    const old = sources[from];
    if (old && i - from === 1 && pair - next > 1) {
      out[from] = joined(body, old.text, blocks.slice(next, pair));
    } else {
      const edited = pairEdited(
        sources.slice(from, i).map(({ text }) => text),
        texts.slice(next, pair),
      );
      for (const [k, at] of edited.entries()) {
        out[from + k] = at === undefined ? undefined : blocks[next + at];
      }
    }
    out[i] = blocks[pair];
    from = i + 1;
    next = pair + 1;
  }
  return out;
}

const lineOf = (source: string, at: number) => source.lastIndexOf("\n", at - 1) + 1;

/** The lines of a block that hold words. A comment's own text is not among them. */
function wordLines(text: string, { from, to }: Chunk): Chunk[] {
  const byLine = new Map<number, Chunk>();
  for (const token of tokens(text, from, to)) {
    if (WORD.test(token.text)) {
      const start = lineOf(text, token.start);
      const end = text.indexOf("\n", token.start);
      const stop = end === -1 ? text.length : end;
      byLine.set(start, { from: start, text: text.slice(start, stop), to: stop });
    }
  }
  return [...byLine.values()];
}

/**
 * For each line of a source block, the body line it now is: each the other's one closest. A tie is
 * settled by position only when no line was added or removed.
 */
function pairLines(sources: Chunk[], lines: Chunk[]): (Chunk | undefined)[] {
  if (sources.length * lines.length > LIMIT / 16) {
    return [];
  }
  const words = lines.map(({ text }) => wordsOf(text));
  const scores = sources.map(({ text }) => {
    const own = wordsOf(text);
    return words.map((line) => likeness(own, line));
  });
  const column = (j: number) => scores.map((row) => row[j] ?? 0);
  return scores.map((row, i) => {
    if (sources.length === lines.length && leads(row, i) && leads(column(i), i)) {
      return lines[i];
    }
    const at = best(row);
    return at !== undefined && best(column(at)) === i ? lines[at] : undefined;
  });
}

/** Whether the score at `at` is good enough and none is higher. */
const leads = (scores: number[], at: number) =>
  (scores[at] ?? 0) >= SAME_BLOCK && scores.every((score) => score <= (scores[at] ?? 0));

/**
 * Where a comment is looked for. In a block of several lines, a list or a quote among them, that is
 * the one body line its own line became: likeness of the whole block cannot tell its lines apart.
 */
function narrowed(
  source: string,
  comment: Chunk,
  chunk: Chunk,
  block: Chunk,
  lines: { sources: Chunk[]; paired: (Chunk | undefined)[] },
): [Chunk, Chunk] | undefined {
  if (lines.sources.length < 2) {
    return [chunk, block];
  }
  const own = ownLine(source, comment) === null ? lineOf(source, comment.from) : null;
  // A comment alone on its line speaks for the line above, and for the one below only when first.
  const at =
    own === null
      ? Math.max(
          lines.sources.findLastIndex(({ to }) => to <= comment.from),
          0,
        )
      : lines.sources.findIndex(({ from }) => from === own);
  const line = lines.sources[at];
  const now = lines.paired[at];
  return line && now ? [line, now] : undefined;
}

/** Whether only indentation and quote marks stand before a comment on its line, and nothing after. */
function ownLine(source: string, { from, to }: Chunk): string | null {
  const prefix = source.slice(lineOf(source, from), from);
  const end = source.indexOf("\n", to);
  const rest = source.slice(to, end === -1 ? source.length : end);
  return /^[ \t>]*$/.test(prefix) && rest.trim() === "" ? prefix : null;
}

/**
 * Whether most words of the comment's own line are still there. A comment alone on its line speaks
 * for the line above or below.
 */
function lineKept(
  source: string,
  comment: Chunk,
  before: Token[],
  pairs: (number | undefined)[],
): boolean {
  const own = ownLine(source, comment) === null ? lineOf(source, comment.from) : null;
  const above = before.findLast((token) => token.end <= comment.from);
  const below = before.find((token) => token.start >= comment.to);
  const lines =
    own === null
      ? [above, below].flatMap((token) => (token ? [lineOf(source, token.start)] : []))
      : [own];
  return lines.some((line) => {
    const words = before.flatMap((token, i) =>
      WORD.test(token.text) && lineOf(source, token.start) === line ? [i] : [],
    );
    return words.filter((i) => pairs[i] !== undefined).length * 2 > words.length;
  });
}

/** The spaces, as the writer spells them, that start at `from` or end at `to`. */
const spacesFrom = (body: string, from: number) =>
  /^(?:&#x20;| )*/.exec(body.slice(from))?.[0] ?? "";
const spacesTo = (body: string, to: number) => /(?:&#x20;| )*$/.exec(body.slice(0, to))?.[0] ?? "";

/**
 * The comment written in place of the spaces at `at`, which are shared out to its two sides as the
 * source had them. The text then holds as many spaces as before, so it reads as it did.
 */
function among(source: string, { text, from, to }: Chunk, at: number, spaces: string): Swap {
  const n = spaces.match(/&#x20;| /g)?.length ?? 0;
  const before = /\s/.test(source[from - 1] ?? "");
  const after = /\s/.test(source[to] ?? "");
  const even = Math.ceil(n / 2);
  const lead = before === after ? even : before ? n : 0;
  return { at, length: spaces.length, text: `${" ".repeat(lead)}${text}${" ".repeat(n - lead)}` };
}

/** Where a comment may go in its block, likeliest first. */
function places(source: string, body: string, comment: Chunk, chunk: Chunk, block: Chunk): Swap[] {
  const before = tokens(source, chunk.from, chunk.to);
  const after = tokens(body, block.from, block.to);
  const pairs = matches(before, after);
  if (!lineKept(source, comment, before, pairs)) {
    return [];
  }
  const split = before.filter((token) => token.start < comment.from).length;
  const previous = before.findLastIndex((_, i) => i < split && pairs[i] !== undefined);
  const next = before.findIndex((_, i) => i >= split && pairs[i] !== undefined);
  const left = after[pairs[previous] ?? -1];
  const right = after[pairs[next] ?? -1];
  const prefix = ownLine(source, comment);
  const { text } = comment;
  const out: Swap[] = [];
  if (prefix !== null && left) {
    const end = body.indexOf("\n", left.end);
    out.push({ at: end === -1 ? body.length : end, length: 0, text: `\n${prefix}${text}` });
  } else if (prefix !== null && right) {
    out.push({ at: lineOf(body, right.start), length: 0, text: `${prefix}${text}\n` });
  } else if (left) {
    out.push(among(source, comment, left.end, spacesFrom(body, left.end)));
  } else if (right) {
    const spaces = spacesTo(body, right.start);
    out.push(among(source, comment, right.start - spaces.length, spaces));
  }
  const spaces = spacesTo(body, block.to);
  out.push(
    prefix === null
      ? among(source, comment, block.to - spaces.length, spaces)
      : { at: block.to, length: 0, text: `\n${prefix}${text}` },
  );
  return out;
}

const within = (one: Chunk, { from, to }: Chunk) => one.from >= from && one.to <= to;

/** What a save knows of both texts once it has paired their blocks. */
interface Save {
  body: string;
  source: string;
  rewrite: SourceBlockTools["rewrite"];
  comments: Chunk[];
  /** How many of each comment text the body is short of, and the ones it holds. */
  spare: Map<string, number>;
  held: Chunk[];
  sources: Chunk[];
  unedited: string[];
  blocks: Chunk[];
  pairs: (Chunk | undefined)[];
}

/** One of several blocks that write alike was added or removed, and which is unknown. */
function inDoubt({ sources, unedited, blocks }: Save, index: number): boolean {
  const written = unedited[index];
  const alike = sources.filter((_, i) => unedited[i] === written);
  const texts = new Set(alike.map(({ text }) => text));
  const standing = blocks.filter(({ text }) => text === written || texts.has(text)).length;
  return texts.size > 1 && standing > 0 && standing !== alike.length;
}

/** The places each lost comment may go, under the block that is to take it. */
function wanted(save: Save): Map<Chunk, Swap[][]> {
  const { body, source, comments, spare, held, sources, pairs } = save;
  const out = new Map<Chunk, Swap[][]>();
  const lines = new Map<Chunk, { sources: Chunk[]; paired: (Chunk | undefined)[] }>();
  let index = 0;
  for (const comment of comments) {
    while (index < sources.length - 1 && comment.from >= (sources[index]?.to ?? 0)) {
      index += 1;
    }
    const chunk = sources[index];
    const block = pairs[index];
    const left = spare.get(comment.text) ?? 0;
    if (!chunk || !block || left <= 0 || !within(comment, chunk)) {
      continue;
    }
    // A comment its block still holds is not lost, whichever other one is.
    const kept = heldBy(held, block, comment.text);
    if (kept !== -1) {
      held.splice(kept, 1);
      continue;
    }
    if (inDoubt(save, index)) {
      continue;
    }
    let known = lines.get(chunk);
    if (!known) {
      const own = wordLines(source, chunk);
      known = {
        paired: own.length < 2 ? [] : pairLines(own, wordLines(body, block)),
        sources: own,
      };
      lines.set(chunk, known);
    }
    const region = narrowed(source, comment, chunk, block, known);
    const swaps = region ? places(source, body, comment, ...region) : [];
    if (swaps.length > 0) {
      out.set(block, [...(out.get(block) ?? []), swaps]);
      spare.set(comment.text, left - 1);
    }
  }
  return out;
}

/**
 * The insertions that read right in their block. A block is checked with all of its own at once, so
 * a long list with many comments is not written once for each.
 */
function goingBack(save: Save): Swap[] {
  const found: Swap[] = [];
  for (const [block, choices] of wanted(save)) {
    const inBlock = (swap: Swap) => ({ ...swap, at: swap.at - block.from });
    const firsts = choices.flatMap(([first]) => (first ? [inBlock(first)] : []));
    const safe = readingSame(block.text, firsts, save.rewrite);
    const others = choices.flatMap(([, second], i) => {
      const first = firsts[i];
      return second && first && !safe.includes(first) ? [inBlock(second)] : [];
    });
    for (const swap of [...safe, ...readingSame(block.text, others, save.rewrite, safe)]) {
      found.push({ ...swap, at: swap.at + block.from });
    }
  }
  return found;
}

/** Where `block` holds a comment of this text, among those the body holds. */
const heldBy = (held: Chunk[], block: Chunk, text: string) =>
  held.findIndex((one) => one.text === text && within(one, block));

/**
 * `body` with each comment of `sourceBody` it lost put back beside the words it stood by.
 *
 * @param body - The Markdown about to be saved, without frontmatter
 * @param sourceBody - The Markdown the document was read from, without frontmatter
 */
export function keepInlineComments(
  body: string,
  sourceBody: string,
  { parse, rewrite }: SourceBlockTools,
): string {
  const source = sourceBody.replaceAll("\r\n", "\n");
  if (!source.includes("<!--")) {
    return body;
  }
  const root = parse(source);
  const written = parse(body);
  // Each comment the body still holds accounts for one of the source's, wherever it moved to.
  const there = new Map<string, number>();
  const held = commentsOf(body, written);
  for (const { text } of held) {
    there.set(text, (there.get(text) ?? 0) + 1);
  }
  const comments = commentsOf(source, root);
  const spare = new Map<string, number>();
  for (const { text } of comments) {
    spare.set(text, (spare.get(text) ?? 0) + 1);
  }
  for (const [text, count] of spare) {
    spare.set(text, count - (there.get(text) ?? 0));
  }
  if ([...spare.values()].every((count) => count <= 0)) {
    return body;
  }
  const sources = chunks(source, root.children ?? []);
  const blocks = chunks(body, written.children ?? []);
  const unedited = sources.map(({ text }) => rewrite(text));
  const present = new Set(blocks.map(({ text }) => text));
  const keys = sources.map(({ text }, i) => (present.has(text) ? text : (unedited[i] ?? "")));
  const pairs = pairBlocks(body, sources, keys, blocks);
  const found = goingBack({
    body,
    source,
    rewrite,
    comments,
    spare,
    held,
    sources,
    unedited,
    blocks,
    pairs,
  });
  return applySwaps(body, readingSame(body, found, rewrite));
}
