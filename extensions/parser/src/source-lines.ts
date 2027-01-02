/**
 * Where in a content file a problem is. The parsers underneath report a reason and not always a
 * line, and a message about a file is only actionable when it names one.
 *
 * @module @jxsuite/parser/source-lines
 * @license MIT
 */

import { parseDocument } from "yaml";

/** The 1-based line that holds `offset`. */
export function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = source.indexOf("\n"); i !== -1 && i < offset; i = source.indexOf("\n", i + 1)) {
    line += 1;
  }
  return line;
}

const FENCE = /^---[ \t]*\r?$/;

/** The YAML between the opening `---` and the closing one, or null when the file has no pair. */
function frontmatterOf(source: string): string | null {
  const lines = source.replace(/^\u{FEFF}/u, "").split("\n");
  if (!FENCE.test(lines[0] ?? "")) {
    return null;
  }
  const close = lines.findIndex((line, i) => i > 0 && FENCE.test(line));
  return close === -1 ? null : lines.slice(1, close).join("\n");
}

/** The line of the file a YAML error in its front matter is on, or null when none is found. */
export function frontmatterErrorLine(source: string): number | null {
  const block = frontmatterOf(source);
  if (block === null) {
    return null;
  }
  const [error] = parseDocument(block).errors;
  return error ? lineAt(block, error.pos[0]) + 1 : null;
}

/**
 * Whether a file opens front matter it never closes. A lone `---` is also a Markdown thematic
 * break, so this asks for a `key:` line under it before calling it front matter.
 */
export function unclosedFrontmatter(source: string): boolean {
  const lines = source.replace(/^\u{FEFF}/u, "").split("\n");
  return (
    FENCE.test(lines[0] ?? "") &&
    /^[A-Za-z_][\w-]*:(\s|$)/.test(lines[1] ?? "") &&
    frontmatterOf(source) === null
  );
}

/** The line a field is written on, in front matter or in a JSON object, or null. */
export function fieldLine(source: string, field: string): number | null {
  const name = field.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`);
  const found = new RegExp(String.raw`^(?:${name}[ \t]*:|[ \t]*"${name}"[ \t]*:)`, "m").exec(
    source,
  );
  return found ? lineAt(source, found.index) : null;
}

const JSON_TOKEN =
  /\s*(?:([{}[\]:,])|("(?:[^"\\\t\r\n]|\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4}))*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null))/y;

/**
 * The offset of the first thing in `text` that is not JSON, or null when all of it is. `JSON.parse`
 * under Bun names no position, so this walks the tokens to find one.
 */
export function jsonErrorOffset(text: string): number | null {
  /** The closers still owed, innermost last. */
  const open: string[] = [];
  let expect: "value" | "first" | "key" | "firstKey" | "colon" | "after" = "value";
  let at = 0;
  for (;;) {
    JSON_TOKEN.lastIndex = at;
    const token = JSON_TOKEN.exec(text);
    if (!token) {
      const rest = text.slice(at);
      const skipped = rest.length - rest.trimStart().length;
      const done = expect === "after" && open.length === 0 && rest.trim() === "";
      return done ? null : at + skipped;
    }
    const [whole, mark, string] = token;
    const start = at + whole.length - whole.trimStart().length;
    at = JSON_TOKEN.lastIndex;
    const closes = mark !== undefined && mark === open.at(-1);
    if (closes && (expect === "after" || expect === "first" || expect === "firstKey")) {
      open.pop();
      expect = "after";
    } else if (expect === "after" && mark === "," && open.length > 0) {
      expect = open.at(-1) === "}" ? "key" : "value";
    } else if ((expect === "key" || expect === "firstKey") && string !== undefined) {
      expect = "colon";
    } else if (expect === "colon" && mark === ":") {
      expect = "value";
    } else if (expect === "value" || expect === "first") {
      if (mark === "{") {
        open.push("}");
        expect = "firstKey";
      } else if (mark === "[") {
        open.push("]");
        expect = "first";
      } else if (mark === undefined) {
        expect = "after";
      } else {
        return start;
      }
    } else {
      return start;
    }
  }
}
