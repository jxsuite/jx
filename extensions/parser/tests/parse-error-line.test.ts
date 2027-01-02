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
