/**
 * A comment inside a block that was edited has no Jx node and no unchanged source block to come
 * back with. The words it stood between are looked for in what is about to be saved, and it goes
 * back beside them.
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

/** The share of a block's words that must survive for it to still be that block. */
const SAME_BLOCK = 0.4;
/** Past this many token pairs a stretch is not compared, and its comments are left out. */
const LIMIT = 4_000_000;

interface Token {
  text: string;
  start: number;
  end: number;
}

function tokens(source: string, from: number, to: number): Token[] {
  const text = source.slice(from, to).replaceAll(MARKERS, (marks) => " ".repeat(marks.length));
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

/** The blocks between two that did not change, in the source and in the body. */
interface Stretch {
  sources: Chunk[];
  blocks: Chunk[];
}

/** `keys` is what each source block would read as in the body, had nobody edited it. */
function stretches(sources: Chunk[], keys: string[], blocks: Chunk[]): Stretch[] {
  const pairs = align(
    keys,
    blocks.map(({ text }) => text),
  );
  const out: Stretch[] = [];
  let from = 0;
  let next = 0;
  for (let i = 0; i <= sources.length; i++) {
    const pair = i === sources.length ? blocks.length : pairs[i];
    if (pair === undefined || (i < sources.length && keys[i] !== blocks[pair]?.text)) {
      continue;
    }
    out.push({ blocks: blocks.slice(next, pair), sources: sources.slice(from, i) });
    if (i < sources.length) {
      out.push({ blocks: [blocks[pair]!], sources: [sources[i]!] });
    }
    from = i + 1;
    next = pair + 1;
  }
  return out;
}

/** A stretch's words, and which of the body's each of the source's still is. */
function compare(source: string, body: string, { sources, blocks }: Stretch) {
  const before: Token[] = [];
  const chunkOf: number[] = [];
  for (const [index, { from, to }] of sources.entries()) {
    const found = commentsIn(source, from, to);
    const kept = tokens(source, from, to).filter(
      (token) => !found.some((c) => token.start >= c.from && token.end <= c.to),
    );
    before.push(...kept);
    chunkOf.push(...kept.map(() => index));
  }
  const after = blocks.flatMap(({ from, to }) => tokens(body, from, to));
  return { after, before, chunkOf, pairs: matches(before, after) };
}

/** Whether only indentation and quote marks stand before a comment on its line, and nothing after. */
function ownLine(source: string, { from, to }: Chunk): string | null {
  const prefix = source.slice(source.lastIndexOf("\n", from - 1) + 1, from);
  const end = source.indexOf("\n", to);
  const rest = source.slice(to, end === -1 ? source.length : end);
  return /^[ \t>]*$/.test(prefix) && rest.trim() === "" ? prefix : null;
}

/** The spaces, as the writer spells them, that start at `from` or end at `to`. */
const spacesFrom = (body: string, from: number) => /^(?:&#x20;| )*/.exec(body.slice(from))![0];
const spacesTo = (body: string, to: number) => /(?:&#x20;| )*$/.exec(body.slice(0, to))![0];

/**
 * The comment written in place of the spaces at `at`, which are shared out to its two sides as the
 * source had them. The text then holds as many spaces as before, so it reads as it did.
 */
function among(source: string, { text, from, to }: Chunk, at: number, spaces: string): Swap {
  const n = spaces.match(/&#x20;| /g)?.length ?? 0;
  const before = /\s/.test(source[from - 1] ?? "");
  const after = /\s/.test(source[to] ?? "");
  const lead = before === after ? Math.ceil(n / 2) : before ? n : 0;
  return { at, length: spaces.length, text: `${" ".repeat(lead)}${text}${" ".repeat(n - lead)}` };
}

/** Where a comment goes: beside the token before it, else the token after it. */
function beside(
  source: string,
  comment: Chunk,
  body: string,
  previous: Token | undefined,
  next: Token | undefined,
): Swap {
  const prefix = ownLine(source, comment);
  if (prefix !== null) {
    if (previous) {
      const end = body.indexOf("\n", previous.end);
      return { at: end === -1 ? body.length : end, length: 0, text: `\n${prefix}${comment.text}` };
    }
    const at = body.lastIndexOf("\n", next!.start - 1) + 1;
    return { at, length: 0, text: `${prefix}${comment.text}\n` };
  }
  if (previous) {
    return among(source, comment, previous.end, spacesFrom(body, previous.end));
  }
  const spaces = spacesTo(body, next!.start);
  return among(source, comment, next!.start - spaces.length, spaces);
}

function atEnd(source: string, comment: Chunk, body: string, { to }: Chunk): Swap {
  const prefix = ownLine(source, comment);
  if (prefix !== null) {
    return { at: to, length: 0, text: `\n${prefix}${comment.text}` };
  }
  const spaces = spacesTo(body, to);
  return among(source, comment, to - spaces.length, spaces);
}

/** The place a comment most likely belongs, and the end of its block to fall back on. */
function places(
  source: string,
  body: string,
  comment: Chunk,
  { sources, blocks }: Stretch,
  { after, before, chunkOf, pairs }: ReturnType<typeof compare>,
): Swap[] {
  const own = sources.findIndex(({ from, to }) => comment.from >= from && comment.to <= to);
  const words = before.flatMap((token, i) =>
    chunkOf[i] === own && WORD.test(token.text) ? [i] : [],
  );
  const survived = words.filter((i) => pairs[i] !== undefined).length;
  let target = blocks[own];
  if (words.length > 0 && survived >= words.length * SAME_BLOCK) {
    const cut = before.findIndex((token) => token.start >= comment.to);
    const split = cut === -1 ? before.length : cut;
    const kept = (i: number) => chunkOf[i] === own && pairs[i] !== undefined;
    const previous = before.findLastIndex((_, i) => i < split && kept(i));
    const next = before.findIndex((_, i) => i >= split && kept(i));
    const left = previous === -1 ? undefined : after[pairs[previous]!];
    const right = next === -1 ? undefined : after[pairs[next]!];
    // A comment that opened its block stays ahead of the words it led.
    const leads = chunkOf[split - 1] !== own;
    const anchor = (leads ? right : left) ?? right ?? left;
    if (anchor) {
      target = blocks.find(({ from, to }) => anchor.start >= from && anchor.end <= to);
      const first = beside(source, comment, body, anchor === left ? left : undefined, right);
      return target ? [first, atEnd(source, comment, body, target)] : [first];
    }
  }
  // A block rewritten whole keeps its comment, as long as none was added or removed around it.
  return target && blocks.length === sources.length ? [atEnd(source, comment, body, target)] : [];
}

const commentsIn = (source: string, from: number, to: number) =>
  Array.from(source.slice(from, to).matchAll(COMMENT), ({ 0: text, index }) => ({
    from: from + index,
    text,
    to: from + index + text.length,
  }));

const count = (list: readonly string[], one: (item: string) => boolean) =>
  list.filter((item) => one(item)).length;

/** The comments of a stretch's source that its body no longer holds. */
function lostFrom(comments: Chunk[], body: string, { sources, blocks }: Stretch): Chunk[] {
  const there = blocks.flatMap(({ from, to }) => commentsIn(body, from, to).map((c) => c.text));
  return comments
    .filter((comment) => sources.some(({ from, to }) => comment.from >= from && comment.to <= to))
    .filter((comment) => {
      const at = there.indexOf(comment.text);
      if (at !== -1) {
        there.splice(at, 1);
      }
      return at === -1;
    });
}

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
  const comments = commentsOf(source, root);
  const there: string[] = body.match(COMMENT) ?? [];
  if (
    comments.every(
      ({ text }) =>
        count(there, (one) => one === text) >=
        count(
          comments.map((c) => c.text),
          (one) => one === text,
        ),
    )
  ) {
    return body;
  }
  const sources = chunks(source, root.children ?? []);
  const written = sources.map(({ text }) => rewrite(text));
  const blocks = chunks(body, parse(body).children ?? []);
  const texts = blocks.map(({ text }) => text);
  const present = new Set(texts);
  const keys = sources.map(({ text }, i) => (present.has(text) ? text : written[i]!));
  const found: Swap[][] = [];
  for (const stretch of stretches(sources, keys, blocks)) {
    const lost = lostFrom(comments, body, stretch);
    if (lost.length === 0 || stretch.blocks.length === 0) {
      continue;
    }
    const words = compare(source, body, stretch);
    for (const comment of lost) {
      const own = sources.findIndex(({ from, to }) => comment.from >= from && comment.to <= to);
      const alike = sources.filter((_, i) => written[i] === written[own]).map(({ text }) => text);
      // One of several blocks that write alike was added or removed, and which is unknown.
      if (
        new Set(alike).size > 1 &&
        alike.length !== count(texts, (text) => text === written[own] || alike.includes(text))
      ) {
        continue;
      }
      const swaps = places(source, body, comment, stretch, words);
      if (swaps.length > 0) {
        found.push(swaps);
      }
    }
  }
  const safe = readingSame(
    body,
    found.map(([first]) => first!),
    rewrite,
  );
  const others = found.flatMap(([first, second]) =>
    second && !safe.includes(first!) ? [second] : [],
  );
  return applySwaps(body, [...safe, ...readingSame(body, others, rewrite, safe)]);
}
