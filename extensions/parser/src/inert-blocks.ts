/**
 * Raw HTML that builds no element (a comment, declaration, CDATA section or processing instruction)
 * has no Jx node, so a save would delete it. Where it stands on its own lines in the text a
 * document was read from, it is put back beside the same neighbouring block.
 *
 * @docs framework/site/jx-markdown
 */
import type { JsonValue } from "@jxsuite/schema/types";
import { startOffset } from "./source-style.ts";
import type { MdastNode } from "./types.ts";

/** A whole HTML block made only of constructs the HTML parser builds nothing from. */
const INERT =
  /^(?:\s*(?:<!--(?:(?!-->)[\s\S])*-->|<!\[CDATA\[[^>]*\]\]>|<![A-Za-z][^>]*>|<\?[^>]*\?>))+\s*$/;

/** A closing tag with no element open for it builds nothing either. */
const CLOSERS = /^(?:\s*<\/[A-Za-z][A-Za-z0-9-]*\s*>)+\s*$/;

const isInert = (node: MdastNode) => node.type === "html" && INERT.test(node.value ?? "");

/** The writer gathers definitions at the end, so they say nothing about where a block stood. */
const isDefinition = (node: MdastNode) =>
  node.type === "footnoteDefinition" || node.type === "definition";

/** Whether `html` holds a start tag of `name`. */
const opens = (html: string, name: string) => new RegExp(`<${name}[\\s/>]`, "i").test(html);

/** A block's meaning without where it sat, so the same block matches in two texts. */
const blockKey = (node: MdastNode) =>
  JSON.stringify(node, (key, value: JsonValue) => (key === "position" ? undefined : value));

/** For each source block, the written block it is, along the longest run both keep in order. */
export function align(source: string[], written: string[]): (number | undefined)[] {
  const width = written.length + 1;
  const longest = new Uint32Array((source.length + 1) * width);
  const at = (i: number, j: number) => longest[i * width + j] ?? 0;
  for (let i = source.length - 1; i >= 0; i--) {
    for (let j = written.length - 1; j >= 0; j--) {
      longest[i * width + j] =
        source[i] === written[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const pairs: (number | undefined)[] = [];
  let i = 0;
  let j = 0;
  while (i < source.length && j < written.length) {
    if (source[i] === written[j]) {
      pairs[i] = j;
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  pairRewritten(pairs, source.length, written.length);
  return pairs;
}

/**
 * Pairs, in order, the blocks between two matches that the writer only spelled differently. Only a
 * run holding as many blocks on each side is paired: otherwise which became which is unknown.
 */
function pairRewritten(pairs: (number | undefined)[], sources: number, blocks: number) {
  let from = 0;
  let next = 0;
  for (let i = 0; i <= sources; i++) {
    const pair = i === sources ? blocks : pairs[i];
    if (pair === undefined) {
      continue;
    }
    if (i - from === pair - next) {
      for (let k = 0; k < i - from; k++) {
        pairs[from + k] = next + k;
      }
    }
    from = i + 1;
    next = pair + 1;
  }
}

/**
 * The written block a source block's predecessor count points at: the gap before `count` blocks.
 * The block just above is preferred, then the one just below, then any that survived.
 */
function gapFor(count: number, pairs: (number | undefined)[], blocks: number): number {
  const above = pairs[count - 1];
  if (above !== undefined) {
    return above + 1;
  }
  const below = pairs[count];
  if (below !== undefined) {
    return below;
  }
  for (let i = count - 2; i >= 0; i--) {
    const pair = pairs[i];
    if (pair !== undefined) {
      return pair + 1;
    }
  }
  return pairs.slice(count + 1).find((pair) => pair !== undefined) ?? Math.min(count, blocks);
}

/**
 * `body` with the inert blocks of `sourceBody` put back.
 *
 * @param body - The Markdown about to be saved, without frontmatter
 * @param sourceBody - The Markdown the document was read from, without frontmatter
 * @param parse - Parses Markdown to its mdast tree
 */
export function keepInertBlocks(
  body: string,
  sourceBody: string,
  parse: (markdown: string) => MdastNode,
): string {
  const held: { text: string; count: number; beforeDefinition: boolean }[] = [];
  const sourceKeys: string[] = [];
  let opened = "";
  for (const node of parse(sourceBody).children ?? []) {
    const html = node.type === "html" ? (node.value ?? "") : "";
    const before = opened;
    const stray =
      CLOSERS.test(html) &&
      [...html.matchAll(/<\/([A-Za-z][A-Za-z0-9-]*)/g)].every(
        ([, name = ""]) => !opens(before, name),
      );
    opened += html;
    if (isDefinition(node)) {
      for (const comment of held) {
        comment.beforeDefinition = true;
      }
    } else if (isInert(node) || stray) {
      held.push({
        beforeDefinition: false,
        count: sourceKeys.length,
        text: (node.value ?? "").replaceAll("\r\n", "\n").trimStart(),
      });
    } else {
      sourceKeys.push(blockKey(node));
    }
  }
  if (held.length === 0) {
    return body;
  }
  const written = parse(body).children ?? [];
  const blocks = written.filter((node) => !isDefinition(node));
  const writtenKeys = blocks.map((block) => blockKey(block));
  const pairs = align(sourceKeys, writtenKeys);
  const gaps: string[][] = Array.from({ length: blocks.length + 1 }, () => []);
  // Comments that followed the last block but preceded a definition go back above the definitions.
  const [definitionStart] = written
    .slice(written.findLastIndex((node) => !isDefinition(node)) + 1)
    .map((node) => startOffset(node) ?? undefined);
  const aboveDefinitions: string[] = [];
  for (const { count, text, beforeDefinition } of held) {
    const gap = gapFor(count, pairs, blocks.length);
    if (gap === blocks.length && beforeDefinition && definitionStart !== undefined) {
      aboveDefinitions.push(text);
    } else {
      gaps[gap]?.push(text);
    }
  }
  let out = "";
  let done = 0;
  for (const [index, block] of blocks.entries()) {
    const start = startOffset(block) ?? done;
    out += body.slice(done, start);
    out += (gaps[index] ?? []).map((text) => `${text}\n\n`).join("");
    done = start;
  }
  if (definitionStart !== undefined) {
    out += body.slice(done, definitionStart);
    out += aboveDefinitions.map((text) => `${text}\n\n`).join("");
    done = definitionStart;
  }
  out += body.slice(done);
  const tail = gaps[blocks.length] ?? [];
  if (tail.length > 0) {
    out = [out.trimEnd(), ...tail].filter(Boolean).join("\n\n");
  }
  return out;
}
