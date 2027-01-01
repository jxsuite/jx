/**
 * Saving a Markdown entry writes back what was read.
 *
 * Studio saves an entry by parsing the file into a Jx tree and serializing the tree. Anything the
 * serializer cannot say in markdown has to come back as the directive it was read from, or a
 * one-word edit rewrites the file: an image's `width` and `height`, a table GFM cannot write, a
 * frontmatter date a YAML 1.1 reader would turn into a `Date`. Each test reads a source, writes it
 * back unedited, and checks the bytes or the tree survive.
 */

import { describe, expect, test } from "bun:test";
import { serializeJxMarkdown } from "../src/serialize";
import { transpileJxMarkdown } from "../src/transpile";
import type { JxElement } from "@jxsuite/schema/types";

/** Read `source` and write it straight back. */
const roundtrip = (source: string): string => serializeJxMarkdown(transpileJxMarkdown(source));

describe("attributes markdown cannot spell", () => {
  test("an image with a width and height stays a directive, at block level and inline", () => {
    const source = [
      ':::figure{className="wp-block-image"}',
      '::img{src="/media/a.jpg" alt="a house" width="1600" height="1067"}',
      ":::",
      "",
      'Before :img{src="/b.png" alt="b" width="10"} after.',
      "",
    ].join("\n");
    expect(roundtrip(source)).toBe(source);
  });

  test("an image with only what markdown says is written as markdown", () => {
    const source = 'Text ![alt](/c.png "Title") more.\n';
    expect(roundtrip(source)).toBe(source);
  });

  test("an image standing alone at block level is its leaf directive, not glued to a paragraph", () => {
    const source = 'First paragraph.\n\n::img{src="/d.png" alt="d"}\n\nLast paragraph.\n';
    expect(roundtrip(source)).toBe(source);
  });

  test("a link with a target and a heading with an id keep them", () => {
    const tree = transpileJxMarkdown("x\n");
    tree.children = [
      { attributes: { id: "intro" }, tagName: "h2", textContent: "Intro" },
      {
        children: [
          { attributes: { href: "/x", target: "_blank" }, tagName: "a", textContent: "go" },
        ],
        tagName: "p",
      },
      {
        attributes: { start: "3" },
        children: [{ tagName: "li", textContent: "c" }],
        tagName: "ol",
      },
    ];
    const out = serializeJxMarkdown(tree);
    expect(out).toBe(':::h2{#intro}\nIntro\n:::\n\n:a[go]{href="/x" target="_blank"}\n\n3. c\n');
  });
});

describe("tables", () => {
  const directiveTable = [
    ':::::::figure{className="wp-block-table"}',
    "::::::table",
    ":::::tbody",
    "::::tr",
    ":::td",
    "House Size",
    ":::",
    "",
    ":::td",
    "Budget",
    ":::",
    "::::",
    "",
    "::::tr",
    ":::td",
    "1 Bedroom",
    ":::",
    "",
    ":::td",
    "$2,100",
    ":::",
    "::::",
    ":::::",
    "::::::",
    ":::::::",
    "",
  ].join("\n");

  test("a table with no header row stays the directive table it was, every row kept", () => {
    expect(roundtrip(directiveTable)).toBe(directiveTable);
  });

  test("a pipe table is written as a pipe table", () => {
    const source = "| a | b |\n| - | - |\n| 1 | 2 |\n";
    expect(roundtrip(source)).toBe(source);
  });

  test("a header-only pipe table round-trips", () => {
    const source = "| a | b |\n| - | - |\n";
    expect(roundtrip(source)).toBe(source);
  });

  test("tables GFM cannot write are directives", () => {
    const cell = (tagName: string, text: string) => ({ tagName, textContent: text });
    const row = (...cells: object[]) => ({ children: cells, tagName: "tr" });
    const tables = [
      // A class on a cell.
      {
        children: [
          { children: [row({ ...cell("th", "a"), attributes: { class: "x" } })], tagName: "thead" },
        ],
        tagName: "table",
      },
      // A body row with fewer cells than the header.
      {
        children: [
          { children: [row(cell("th", "a"), cell("th", "b"))], tagName: "thead" },
          { children: [row(cell("td", "1"))], tagName: "tbody" },
        ],
        tagName: "table",
      },
      // Two header rows.
      {
        children: [{ children: [row(cell("th", "a")), row(cell("th", "b"))], tagName: "thead" }],
        tagName: "table",
      },
      // A block inside a cell, and a cell spanning two lines.
      {
        children: [
          {
            children: [
              row(
                { children: [{ tagName: "p", textContent: "p" }], tagName: "th" },
                cell("th", "two\nlines"),
              ),
            ],
            tagName: "thead",
          },
        ],
        tagName: "table",
      },
      // An empty body, a caption after the body, and text standing in for the table's rows.
      {
        children: [
          { children: [row(cell("th", "a"))], tagName: "thead" },
          { children: [], tagName: "tbody" },
        ],
        tagName: "table",
      },
      {
        children: [
          { children: [row(cell("th", "a"))], tagName: "thead" },
          { children: [row(cell("td", "1"))], tagName: "tbody" },
          { tagName: "caption", textContent: "c" },
        ],
        tagName: "table",
      },
      { tagName: "table", textContent: "t" },
      { children: [{ children: [], tagName: "thead" }], tagName: "table" },
      {
        children: [{ children: [{ tagName: "tr", textContent: "r" }], tagName: "thead" }],
        tagName: "table",
      },
      {
        children: [
          {
            children: [
              row({ children: ["one\ntwo"], tagName: "th" }, { children: ["ok"], tagName: "th" }),
            ],
            tagName: "thead",
          },
        ],
        tagName: "table",
      },
    ];
    for (const table of tables) {
      const tree = transpileJxMarkdown("x\n");
      // SAFETY: each fixture is a Jx element tree written out by hand above.
      tree.children = [table as JxElement];
      const out = serializeJxMarkdown(tree);
      expect(out).toStartWith("::");
      expect(serializeJxMarkdown(transpileJxMarkdown(out))).toBe(out);
      expect(out).not.toContain("| -");
    }
  });
});

describe("frontmatter", () => {
  test("a quoted timestamp stays quoted, long text stays on its line, and blank lines in a block stay", () => {
    const long = "word ".repeat(40).trim();
    const source = [
      "---",
      'date: "2024-07-26T17:39:36Z"',
      `excerpt: |-`,
      `  ${long}`,
      "",
      "",
      "",
      "  After three blank lines.",
      `title: ${long}`,
      "---",
      "",
      "Body.",
      "",
    ].join("\n");
    const out = roundtrip(source);
    expect(out).toBe(source);
    const reread = transpileJxMarkdown(out);
    expect(reread.date).toBe("2024-07-26T17:39:36Z");
    expect(reread.excerpt).toBe(`${long}\n\n\n\nAfter three blank lines.`);
  });
});

describe("frontmatter a document has no key for", () => {
  const resave = (source: string) => serializeJxMarkdown(transpileJxMarkdown(source), { source });

  test.each([
    "---\n# only a comment\n---\n\na\n",
    "---\n- one\n- two\n---\n\na\n",
    "---\njust a line\n---\n\na\n",
    "---\n\na\n\n---\n",
    "---\nchildren: x\ntitle: t\n---\n\na\n",
    "---\nchildren:\n  - one\n---\n\na\n",
  ])("%j survives a save", (source) => {
    expect(resave(source)).toBe(source);
  });

  test("a list sets no document key", () => {
    expect(Object.keys(transpileJxMarkdown("---\n- one\n---\n\na\n"))).toEqual(["children"]);
  });

  test("a block that is no mapping outlives a key added beside it", () => {
    const source = "---\n\nText one.\n\n---\n\nmore\n";
    const doc = transpileJxMarkdown(source);
    doc.title = "T";
    const saved = serializeJxMarkdown(doc, { source });
    expect(saved).toBe("---\n#\n# Text one.\n#\ntitle: T\n---\n\nmore\n");
    // The same tab saving again, with what it last wrote as the source.
    expect(serializeJxMarkdown(doc, { source: saved })).toBe(saved);
  });

  test("a body the author emptied does not come back from a children entry", () => {
    const source = "---\nchildren:\n  - Isaiah\ntitle: t\n---\n\nbody\n";
    const doc = transpileJxMarkdown(source);
    doc.children = [];
    const saved = serializeJxMarkdown(doc, { source });
    expect(saved).toBe("---\ntitle: t\n---\n");
  });

  test.each([
    "---\nchildren: Isaiah and Asher\n---\n",
    "---\nchildren:\n  - Isaiah\n---\n\n<!-- c -->\n",
  ])("%j keeps its children entry once", (source) => {
    const saved = resave(source);
    expect(saved.match(/Isaiah/g)).toHaveLength(1);
    expect(resave(saved)).toBe(saved);
  });

  test("an edited children entry with no body is not written twice", () => {
    const source = "---\nchildren:\n  - Isaiah\n---\n";
    const doc = transpileJxMarkdown(source);
    doc.children = ["Asher"];
    expect(serializeJxMarkdown(doc, { source })).toBe("Asher\n");
  });

  test("a commented block outlives the removal of every key added beside it", () => {
    const original = "---\n- a\n---\n\nbody\n";
    const doc = transpileJxMarkdown(original);
    doc.title = "T";
    const titled = serializeJxMarkdown(doc, { source: original });
    delete doc.title;
    expect(serializeJxMarkdown(doc, { source: titled })).toBe("---\n# - a\n---\n\nbody\n");
  });

  test("a bracketed paragraph is a body, not a link definition", () => {
    const original = "---\nchildren: Isaiah\n---\n\n[TODO]: call the school\n";
    expect(resave(original)).toContain("children: Isaiah");
  });

  test("a children entry beside a body of raw HTML stays", () => {
    expect(resave("---\nchildren: Isaiah\n---\n\n<div>hi</div>\n")).toContain("children: Isaiah");
  });

  test("keys the author deleted stay deleted", () => {
    const source = "---\ntitle: t\n---\n\na\n";
    const doc = transpileJxMarkdown(source);
    delete doc.title;
    expect(serializeJxMarkdown(doc, { source })).toBe("a\n");
  });
});

describe("a source whose frontmatter does not parse", () => {
  test("is not copied into the saved file", () => {
    const doc = { children: [{ tagName: "p", textContent: "a" }] };
    expect(serializeJxMarkdown(doc, { source: "---\nb: [\n---\n\na\n" })).toBe("a\n");
  });
});
