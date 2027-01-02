import { describe, expect, test } from "bun:test";
import { serializeJxMarkdown } from "../src/serialize.ts";
import { keepSourceBlocks } from "../src/source-blocks.ts";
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

  test("reads the same after a save that keeps a comment beside adjacent lists", () => {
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

interface Blocks {
  children: unknown[];
}

describe("a block that was removed or moved", () => {
  const edited = (source: string, change: (children: unknown[]) => void) => {
    const doc = transpileJxMarkdown(source);
    // SAFETY: a transpiled Markdown body always has a child list.
    change((doc as Blocks).children);
    return serializeJxMarkdown(doc, { source });
  };

  test("does not bring its text back onto a block that reads the same", () => {
    const source = "a <!-- gone --> b\n\nMid\n\na  b\n";
    expect(edited(source, (children) => children.shift())).toBe("Mid\n\na  b\n");
  });

  test("never leaves a rule opening the file as frontmatter", () => {
    const source = "A\n\n--- <!-- r -->\n\nB\n\n---\n\nC <!-- c -->\n";
    const saved = edited(source, (children) => children.shift());
    expect(saved.startsWith("---")).toBe(false);
    expect(resave(saved)).toBe(saved);
  });

  test("keeps each block's comment when the order changes", () => {
    const source = "A <!-- 1 --> a\n\nB <!-- 2 --> b\n";
    expect(edited(source, (children) => children.splice(0, 2, children[1], children[0]))).toBe(
      "B <!-- 2 --> b\n\nA <!-- 1 --> a\n",
    );
  });

  test("is not joined to the rest of the file by a stray $$", () => {
    const source = "Costs $$\n\nOld\n\nHello <!-- n --> w.\n";
    const saved = edited(source, (children) => {
      children[1] = { tagName: "p", textContent: "New" };
    });
    expect(saved).toBe(source.replace("Old", "New"));
  });

  test("is not joined to the rest of the file by an unclosed element", () => {
    const source = "<div>\n\nSee `</div>` below.\n\nHello <!-- c --> world.\n";
    // The parser nests what follows inside the element, so the edited document is built by hand.
    const doc = transpileJxMarkdown("Hello <!-- c --> world.\n");
    // SAFETY: a transpiled Markdown body always has a child list.
    (doc as Blocks).children.unshift({ tagName: "p", textContent: "New" });
    expect(serializeJxMarkdown(doc, { source })).toBe("New\n\nHello <!-- c --> world.\n");
  });

  test("ends a stray $$ at the last $$ line", () => {
    const source = "Costs\n$$\n\nOld\n\n$$\nx\n$$\n\nHello <!-- n --> w.\n";
    const saved = edited(source, (children) => {
      children[1] = { tagName: "p", textContent: "New" };
    });
    expect(saved).toContain("New");
    expect(saved).toContain("Hello <!-- n --> w.\n");
  });

  test("leaves indented code as code", () => {
    const source = "    cost $5\n\nx\n";
    expect(transpileJxMarkdown(resave(source))).toEqual(transpileJxMarkdown(source));
  });
});

describe("indented code further down", () => {
  test("keeps its indentation", () => {
    const source = "x\n\n    cost $5\n";
    expect(resave(source)).toBe(source);
  });
});

describe("what opens without closing", () => {
  const editSecond = (source: string) => {
    const doc = transpileJxMarkdown(source);
    // SAFETY: a transpiled Markdown body always has a child list.
    (doc.children as unknown[])[1] = { tagName: "p", textContent: "New" };
    return serializeJxMarkdown(doc, { source });
  };

  test("is not closed by the opening line of a later math block", () => {
    const source = "Cost\n$$\n\nOld\n\nHello <!-- c --> w.\n\n$$\nx_i * y\n$$\n";
    const saved = editSecond(source);
    expect(saved).toContain("Hello <!-- c --> w.");
    expect(saved).toContain("$$\nx_i * y\n$$");
  });
});

describe("text that would join the block above", () => {
  test("is left as written by the document, and the rest is still kept", () => {
    const source = "- a\n\nm\n\n  b <!-- c -->\n\nK <!-- k --> k.\n";
    const doc = transpileJxMarkdown(source);
    // SAFETY: a transpiled Markdown body always has a child list.
    (doc.children as unknown[]).splice(1, 1);
    expect(serializeJxMarkdown(doc, { source })).toBe("- a\n\nb <!-- c -->\n\nK <!-- k --> k.\n");
  });
});

describe("blocks that belong together", () => {
  test.each([
    ["HTML closed inside a paragraph", "<div>\n\nBody <!-- c -->\n\ntext</div>\n"],
    ["HTML closed inside a quote", "<details>\n\nBody <!-- c -->\n\n> </details>\n"],
  ])("%s", (_name, source) => {
    expect(resave(source)).toBe(source);
  });

  test("keeps a math block whole beside a later stray $$", () => {
    const source = "$$\na_1 * b\n\nc_2 * d\n$$\n\nCost\n$$\n\nEnd\n";
    const doc = transpileJxMarkdown(source);
    // SAFETY: a transpiled Markdown body always has a child list.
    const children = doc.children as unknown[];
    children.pop();
    expect(serializeJxMarkdown(doc, { source })).toContain("$$\na_1 * b\n\nc_2 * d\n$$");
  });
});

describe("one block that reads differently beside its neighbours", () => {
  test("is found without writing the whole page once per block", () => {
    const blocks = Array.from({ length: 256 }, (_, index) => `p${index} <!-- c -->`);
    const source = blocks.join("\n\n");
    const strip = (markdown: string) => markdown.replaceAll(" <!-- c -->", "");
    const body = strip(source);
    let pages = 0;
    const saved = keepSourceBlocks(body, source, {
      parse: (markdown) => ({
        children: Array.from(markdown.matchAll(/[^\n]+/g), ({ index }) => ({
          position: { start: { offset: index } },
          type: "paragraph",
        })),
        type: "root",
      }),
      rewrite: (markdown) => {
        if (!markdown.includes("\n")) {
          return strip(markdown);
        }
        pages += 1;
        // The comment of block 100 changes what the page says once it has a neighbour.
        return markdown.includes("p100 <!--") ? "changed" : strip(markdown);
      },
    });
    expect(saved).toBe(source.replace("p100 <!-- c -->", "p100"));
    expect(pages).toBeLessThan(20);
  });
});
