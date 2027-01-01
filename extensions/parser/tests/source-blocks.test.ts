import { describe, expect, test } from "bun:test";
import { serializeJxMarkdown } from "../src/serialize.ts";
import { transpileJxMarkdown } from "../src/transpile.ts";

const resave = (source: string) => serializeJxMarkdown(transpileJxMarkdown(source), { source });

describe("a block nobody edited keeps its author's text", () => {
  test.each([
    ["a comment inside a line", "Hello <!-- note --> world.\n"],
    ["a comment opening a line", "<!-- note --> Hello.\n"],
    ["a comment in a heading", "## Title <!-- id -->\n"],
    ["a comment in a list item", "- one <!-- a -->\n- two\n"],
    ["a comment between list items", "- one\n\n  <!-- a -->\n\n- two\n"],
    ["a comment in a quote", "> text <!-- q --> more\n>\n> <!-- end -->\n"],
    ["a comment in a directive", ":::div\n<!-- d -->\n\nBody\n:::\n"],
    ["a comment in raw HTML", "<div>\n<!-- r -->\n<p>Hi</p>\n</div>\n"],
    ["a comment in a table cell", "| a |\n| - |\n| x <!-- t --> |\n"],
    ["a stray closing tag in a line", "Hello </span> world.\n"],
    ["a stray closing tag on its own", "Para\n\n</div>\n\nMore\n"],
    ["a stray closing paragraph tag", "Text</p>\n"],
    ["raw HTML split across blank lines", "<div>\n\nBody\n\n</div>\n"],
    ["a math block", "$$\n\\sum_{i=1}^n x_i * y_i\n$$\n"],
    ["a math block with list markers", "$$\n- x\n+ y\n= z\n$$\n"],
    ["a math block with a blank line", "$$\na_1 * b\n\nc_2 * d\n$$\n"],
    ["inline math", "Let $a_1 * b_2$ and $\\{x\\}$ be.\n"],
    ["CRLF line endings", "Hello <!-- note --> world.\r\n\r\nMore.\r\n"],
  ])("%s", (_name, source) => {
    expect(resave(source)).toBe(source);
  });

  test("keeps it beside a block that was edited", () => {
    const source = "Old.\n\nHello <!-- note --> world.\n\n$$\nx_i * y_i\n$$\n";
    const doc = transpileJxMarkdown(source);
    // SAFETY: the source opens with a paragraph, so the first child is an element.
    (doc.children as { textContent?: string }[])[0]!.textContent = "New.";
    expect(serializeJxMarkdown(doc, { source })).toBe(source.replace("Old.", "New."));
  });

  test("writes an edited block from the document, not from the source", () => {
    const source = "Hello <!-- note --> world.\n";
    const doc = { children: [{ tagName: "p", textContent: "Goodbye." }] };
    expect(serializeJxMarkdown(doc, { source })).toBe("Goodbye.\n");
  });

  test("does not write a comment twice", () => {
    const source = "<!-- one -->\n\nText\n\n<!-- one -->\n";
    expect(resave(source)).toBe(source);
  });
});

describe("the checks on what is put back", () => {
  test("keeps a fence inside an open math block", () => {
    const source = "$$\n\n```\nx\n```\n\n$$\n";
    expect(resave(source)).toBe(source);
  });

  test("drops only the block that would read differently beside its neighbours", () => {
    // Two adjacent lists are one list unless their bullets differ, which the writer sees to.
    const source = "- a <!-- x -->\n\n+ b\n\nKeep <!-- y --> this.\n";
    const saved = resave(source);
    expect(saved).toContain("Keep <!-- y --> this.");
    expect(transpileJxMarkdown(saved)).toEqual(transpileJxMarkdown(resave(saved)));
    expect(serializeJxMarkdown(transpileJxMarkdown(saved))).toBe(
      serializeJxMarkdown(transpileJxMarkdown(source)),
    );
  });
});
