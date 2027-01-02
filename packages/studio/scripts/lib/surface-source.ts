/**
 * A surface document as the gates read it: its JSON spelling as text, and where each line of that
 * text is in the `.jxn` file.
 *
 * The gates look for declarations by the shape JSON gives them (`"fontSize": "12px"`, `"class":
 * "…"`), and that shape is exact: one member to a line, one spelling to a value. Jx Notation has
 * several for each (a property, a child node, a quoted or a bare string), so a pattern over the
 * file's own text would miss some of them, and a gate that misses says nothing. So the document is
 * read, written as JSON, and searched there, and a finding's line is put back to the line a person
 * opens the file at.
 */
import { parseJxnWithSpans } from "@jxsuite/schema/jxn";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";

/** What a surface's gates read. */
export interface SurfaceSource {
  /** The document as `JSON.stringify(document, null, 2)` writes it. */
  text: string;
  /** The line of the `.jxn` file a line of {@link text} was written on. Both are one-based. */
  lineOf: (line: number) => number;
}

/** One step of a JSON Pointer, escaped. */
function segment(key: number | string): string {
  return String(key).replaceAll("~", "~0").replaceAll("/", "~1");
}

/**
 * The pointer of what each line of a value's JSON text opens or closes, in order, as
 * `JSON.stringify` with an indent lays it out: an empty container is one line, and any other is its
 * opening line, its members and its closing line.
 */
function pointersByLine(value: JsonValue, pointer: string, into: string[]): void {
  into.push(pointer);
  const members: (readonly [number | string, JsonValue])[] = Array.isArray(value)
    ? [...value.entries()]
    : isJsonObject(value)
      ? Object.entries(value)
      : [];
  if (members.length === 0) {
    return;
  }
  for (const [key, member] of members) {
    pointersByLine(member, `${pointer}/${segment(key)}`, into);
  }
  into.push(pointer);
}

/**
 * Read a surface document for a gate.
 *
 * @param text - The `.jxn` file.
 * @throws {JxnError} When it does not read.
 */
export function surfaceSource(text: string): SurfaceSource {
  const { document, spans } = parseJxnWithSpans(text);
  /* A parsed file is JSON by construction, so the round trip changes nothing and gives the one type
     the walk reads. */
  const json = JSON.stringify(document, null, 2);
  const pointers: string[] = [];
  pointersByLine(JSON.parse(json), "", pointers);
  const lineOf = (line: number): number => {
    // What has no place of its own (a list the notation writes as children) is where its parent is.
    for (let at = pointers[line - 1] ?? ""; at !== ""; at = at.slice(0, at.lastIndexOf("/"))) {
      const span = spans.get(at);
      if (span !== undefined) {
        return text.slice(0, span.start).split("\n").length;
      }
    }
    return 1;
  };
  return { lineOf, text: json };
}
