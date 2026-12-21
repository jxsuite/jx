/**
 * Editing a wrangler.jsonc without losing what its author wrote in it (extensions.md §13.2).
 *
 * Wrangler's config is JSONC: comments and trailing commas are legal, and an author uses them. The
 * build owns a few top-level keys (`vars` and the binding arrays its classes declare), and writing
 * one must not reformat or strip the rest. So this reads the file as tokens, finds the text of each
 * top-level member, and replaces only the members it is asked to write; every other byte, comments
 * included, stays as it was. Inside a member it rewrites, the value is written afresh.
 *
 * Zero node imports, like `scaffold.ts`, so Studio can run it in the browser.
 */

/** A JSON primitive. */
export type JsonPrimitive = string | number | boolean | null;
/** Any value `JSON.parse` can produce, and `JSON.stringify` can write back unchanged. */
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;
/** A JSON object: wrangler.jsonc, project.json and binding fragments are all one. */
export interface JsonObject {
  [key: string]: JsonValue;
}

/** One lexical token of JSONC: punctuation, a string, or a bare literal (number, true, null). */
interface Token {
  kind: "punct" | "string" | "literal";
  /** The punctuation character, or the token's text. */
  text: string;
  start: number;
  end: number;
}

/** Where one top-level member sits in the text. */
interface Member {
  key: string;
  /** Where the line holding the key starts, for its indentation. */
  lineStart: number;
  valueStart: number;
  valueEnd: number;
}

/** The top-level object as text positions: its members, and its closing brace. */
interface Outline {
  members: Member[];
  close: number;
}

const PUNCTUATION = new Set(["{", "}", "[", "]", ":", ","]);

/** Whether a character ends a bare literal. */
function endsLiteral(char: string): boolean {
  return PUNCTUATION.has(char) || char === '"' || char === "/" || /\s/u.test(char);
}

/** The end of a string token that opens at `start`. */
function stringEnd(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
    } else if (char === '"') {
      return index + 1;
    } else {
      index += 1;
    }
  }
  throw new SyntaxError("wrangler.jsonc has a string that never closes");
}

/** The end of a comment that opens at `start`, or `start` when none does. */
function commentEnd(text: string, start: number): number {
  if (text.startsWith("//", start)) {
    const end = text.indexOf("\n", start);
    return end === -1 ? text.length : end;
  }
  if (text.startsWith("/*", start)) {
    const end = text.indexOf("*/", start + 2);
    if (end === -1) {
      throw new SyntaxError("wrangler.jsonc has a comment that never closes");
    }
    return end + 2;
  }
  return start;
}

/** The text as tokens, with white space and comments left out. */
function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    const skipped = commentEnd(text, index);
    if (skipped !== index) {
      index = skipped;
    } else if (/\s/u.test(char)) {
      index += 1;
    } else if (PUNCTUATION.has(char)) {
      tokens.push({ end: index + 1, kind: "punct", start: index, text: char });
      index += 1;
    } else if (char === '"') {
      const end = stringEnd(text, index);
      tokens.push({ end, kind: "string", start: index, text: text.slice(index, end) });
      index = end;
    } else {
      let end = index + 1;
      while (end < text.length && !endsLiteral(text.charAt(end))) {
        end += 1;
      }
      tokens.push({ end, kind: "literal", start: index, text: text.slice(index, end) });
      index = end;
    }
  }
  return tokens;
}

/** The token at `index`, which the outline's caller has made sure exists. */
function at(tokens: readonly Token[], index: number): Token {
  const token = tokens[index];
  if (token === undefined) {
    throw new SyntaxError("wrangler.jsonc ends before its top-level object does");
  }
  return token;
}

/** The index of the last token of the value that starts at `index`. */
function valueLast(tokens: readonly Token[], index: number): number {
  const first = at(tokens, index);
  if (first.text !== "{" && first.text !== "[") {
    return index;
  }
  let depth = 0;
  for (let cursor = index; cursor < tokens.length; cursor += 1) {
    const { kind, text } = at(tokens, cursor);
    if (kind === "punct" && (text === "{" || text === "[")) {
      depth += 1;
    } else if (kind === "punct" && (text === "}" || text === "]")) {
      depth -= 1;
      if (depth === 0) {
        return cursor;
      }
    }
  }
  throw new SyntaxError("wrangler.jsonc has a value that never closes");
}

/** Find each top-level member and the closing brace. */
function outline(text: string): Outline {
  const tokens = tokenize(text);
  if (at(tokens, 0).text !== "{") {
    throw new SyntaxError("wrangler.jsonc is not an object");
  }
  const members: Member[] = [];
  let index = 1;
  for (;;) {
    const token = at(tokens, index);
    if (token.text === "}" && token.kind === "punct") {
      return { close: token.start, members };
    }
    if (token.text === "," && token.kind === "punct") {
      index += 1;
      continue;
    }
    if (token.kind !== "string" || at(tokens, index + 1).text !== ":") {
      throw new SyntaxError("wrangler.jsonc has a member with no name");
    }
    const key: unknown = JSON.parse(token.text);
    const last = valueLast(tokens, index + 2);
    members.push({
      key: String(key),
      lineStart: text.lastIndexOf("\n", token.start) + 1,
      valueEnd: at(tokens, last).end,
      valueStart: at(tokens, index + 2).start,
    });
    index = last + 1;
  }
}

/**
 * Read JSONC as the JSON it holds: comments and trailing commas dropped.
 *
 * @param text - The file.
 * @throws {SyntaxError} When it is not JSONC.
 */
export function readJsonc(text: string): JsonValue {
  const tokens = tokenize(text);
  const kept = tokens.filter((token, index) => {
    const next = tokens[index + 1];
    return !(token.text === "," && (next?.text === "}" || next?.text === "]"));
  });
  // SAFETY: JSON.parse without a reviver can only build objects, arrays, strings, finite numbers,
  // Booleans and null, which is exactly JsonValue.
  return JSON.parse(kept.map((token) => token.text).join("")) as JsonValue;
}

/** The indentation a line opens with. */
function indentAt(text: string, lineStart: number): string {
  return /^[\t ]*/u.exec(text.slice(lineStart))?.[0] ?? "";
}

/** A value written at an indentation, its nested lines indented one more `unit` each. */
function written(value: JsonValue, indent: string, unit: string): string {
  return JSON.stringify(value, null, unit).replaceAll("\n", `\n${indent}`);
}

/**
 * Write top-level members into a JSONC object, keeping every other byte of the text.
 *
 * A member that is there has its value replaced; one that is not is added after the last member.
 *
 * @param text - The file.
 * @param members - The members to write, by name.
 * @throws {SyntaxError} When the text is not a JSONC object.
 */
export function setTopLevelMembers(text: string, members: JsonObject): string {
  const { members: present, close } = outline(text);
  const [first] = present;
  const unit = first === undefined ? "\t" : indentAt(text, first.lineStart) || "\t";
  let result = text;
  // Replaced from the end, so each earlier position still holds.
  const replacements = present
    .filter((member) => Object.hasOwn(members, member.key))
    .toSorted((a, b) => b.valueStart - a.valueStart);
  const added = Object.keys(members).filter((key) => !present.some((member) => member.key === key));
  if (added.length > 0) {
    const last = present.at(-1);
    const after = last === undefined ? text.lastIndexOf("{", close) + 1 : last.valueEnd;
    const between = text.slice(after, close);
    const hasComma = /^\s*,/u.test(between);
    const lines = added.map(
      (key) => `\n${unit}${JSON.stringify(key)}: ${written(members[key] ?? null, unit, unit)}`,
    );
    const insertion =
      last === undefined
        ? `${lines.join(",")}\n`
        : `${hasComma ? "" : ","}${lines.join(",")}${hasComma ? "," : ""}`;
    const insertAt = hasComma ? after + between.indexOf(",") + 1 : after;
    result = `${result.slice(0, insertAt)}${insertion}${result.slice(insertAt)}`;
  }
  for (const member of replacements) {
    const indent = indentAt(text, member.lineStart);
    const value = written(members[member.key] ?? null, indent, unit);
    result = `${result.slice(0, member.valueStart)}${value}${result.slice(member.valueEnd)}`;
  }
  return result;
}
