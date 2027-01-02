/** Front matter that does not parse names the line of the file it is on (specs/parser.md). */
import { describe, expect, test } from "bun:test";
import { Markdown } from "../src/markdown.ts";

describe("Markdown.parse on broken front matter", () => {
  test("names the line of the file", () => {
    const source = '---\ntitle: Hello\nsummary: "open\n---\nBody\n';
    expect(() => Markdown.parse(source)).toThrow(/^line 3: /);
  });

  test("leaves a file that parses alone", () => {
    expect(() => Markdown.parse("---\ntitle: Hello\n---\nBody\n")).not.toThrow();
  });
});

describe("Markdown.parse on an error no line can be found for", () => {
  test("passes the parser's own message on", () => {
    const source = "---\ntitle: *nowhere\n---\nBody\n";
    // The YAML parser reports an unknown alias only as it builds the value, so no line is known.
    expect(() => Markdown.parse(source)).toThrow(/alias/i);
    expect(() => Markdown.parse(source)).not.toThrow(/^line /);
  });
});
