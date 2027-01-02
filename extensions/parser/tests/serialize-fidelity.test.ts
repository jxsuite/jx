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

describe("an empty paragraph", () => {
  const source = "a\n\n<p></p>\n\nb\n";

  test("written as HTML survives a save", () => {
    expect(serializeJxMarkdown(transpileJxMarkdown(source), { source })).toBe(source);
  });

  test.each(["<p></p>\n<p></p>", "<p></p><p></p>", "<p></p>\n<!-- c -->"])(
    "is kept when written as %j",
    (block) => {
      const written = `a\n\n${block}\n\nb\n`;
      const saved = serializeJxMarkdown(transpileJxMarkdown(written), { source: written });
      expect(saved).toContain("<p></p>");
      expect(transpileJxMarkdown(saved).children).toEqual(transpileJxMarkdown(written).children);
    },
  );

  test("is not taken from a file that only quotes the tag", () => {
    const quoting = "Use `<p></p>` here.\n";
    const doc = { children: [{ tagName: "p", textContent: "a" }, { tagName: "p" }] };
    expect(serializeJxMarkdown(doc, { source: quoting })).toBe("a\n");
  });

  test("adds no markup to a file that writes none", () => {
    const doc = { children: [{ tagName: "p", textContent: "a" }, { tagName: "p" }] };
    expect(serializeJxMarkdown(doc, { source: "a\n" })).toBe("a\n");
  });
});

describe("a colon in prose", () => {
  test.each([
    "note:this",
    "Meet at 10:30am, ratio a:b",
    "Open 9:30am-5pm",
    "*Total*:12",
    "Ok :D and :🙂",
    "see a:b[x](/y)",
  ])("%s saves as written", (line) => {
    const source = `${line}\n`;
    const saved = roundtrip(source);
    expect(transpileJxMarkdown(saved)).toEqual(transpileJxMarkdown(source));
    if (!line.includes("[")) {
      expect(saved).toBe(source);
    }
  });

  test("is text on the page, not an element", () => {
    expect(transpileJxMarkdown("Meet at 10:30am\n").children).toEqual([
      { tagName: "p", textContent: "Meet at 10:30am" },
    ]);
  });

  test("a bare void or custom element is still an element", () => {
    expect(transpileJxMarkdown("a :br b :my-mark c\n").children).toEqual([
      {
        children: ["a ", { tagName: "br" }, " b ", { tagName: "my-mark" }, " c"],
        tagName: "p",
      },
    ]);
  });
});

describe("a colon after an underscore emphasis", () => {
  test("is written as itself", () => {
    const source = "a _b_:c and _Total_:12\n";
    expect(serializeJxMarkdown(transpileJxMarkdown(source), { source })).toBe(source);
  });
});

describe("a colon-name at the end of an underscore emphasis", () => {
  const save = (source: string) =>
    serializeJxMarkdown(transpileJxMarkdown(source), { source: `${source}\n` });

  test.each([
    String.raw`_Note\:this_`,
    String.raw`__Note\:this__`,
    String.raw`_Note\:this_-foo`,
    String.raw`__Note\:this__-foo`,
    String.raw`_Note\:this_--foo bar`,
    // The outer mark closes right after the inner one, and the name would run over both.
    String.raw`_a __b\:c___-foo`,
  ])("%s keeps its emphasis", (source) => {
    const { children } = transpileJxMarkdown(source);
    expect(JSON.stringify(children)).toMatch(/"tagName":"(em|strong)"/);
    expect(transpileJxMarkdown(save(source)).children).toEqual(children);
  });

  // No name ends in `_`, so these need no escape; nor does one that stops at a `*`.
  test.each(["_Note:this_", "_Note:this_ and more", "_Note:this_.", "*Note:this*-foo"])(
    "%s saves as written",
    (source) => {
      expect(save(source)).toBe(`${source}\n`);
    },
  );

  test("stays escaped where the name would go on after the mark", () => {
    const source = String.raw`_Note\:this_-foo`;
    expect(save(source)).toBe(`${source}\n`);
  });

  test("keeps a name whose last letter is written as a character reference", () => {
    // Between two letters an `_` needs both encoded, which would leave a bare `:hr`.
    const children: JxElement[] = [
      { tagName: "p", children: [{ tagName: "em", textContent: "a:hrs" }, "foo"] },
    ];
    const saved = serializeJxMarkdown({ children }, { source: "_x_\n" });
    expect(transpileJxMarkdown(saved).children).toEqual(children);
  });
});

describe("colons the writer must leave to remark", () => {
  test.each([
    "<http://localhost:3000>",
    "See https://example.com:8080/x now",
    "<mailto:a@example.com>",
    "https://en.wikipedia.org/wiki/Special:Search",
    String.raw`Path C:\\:data`,
    "config:base_url and photo:img_01",
    "see br\u00E9:br\u00E9cole",
    "**Time:**:30",
    // A letter outside the basic plane, and a combining mark: both are part of the name.
    "a\\:x\u{20BB7}\\{.c}",
    "a\\:xe\u0301\\{.c}",
    // A trailing `_` is written escaped, so the name stops short of it.
    String.raw`see \:br_ here`,
    // The parser counts an emoji as part of a name, or as the start of one.
    "x \\:abc\u{1F600}-d y",
    "\\:\u{1F600}\\{a}",
    String.raw`w \~\:é{.z}`,
    String.raw`w \_\:é{.z}`,
    String.raw`w \*\:1{.z}`,
    String.raw`w \*\:é{.z}`,
  ])("%s keeps its meaning", (line) => {
    const source = `${line}\n`;
    const saved = serializeJxMarkdown(transpileJxMarkdown(source), { source });
    expect(transpileJxMarkdown(saved)).toEqual(transpileJxMarkdown(source));
    expect(saved).not.toContain("&#");
  });

  test("an address with a port stays an autolink", () => {
    const source = "<http://localhost:3000>\n";
    expect(serializeJxMarkdown(transpileJxMarkdown(source), { source })).toBe(source);
  });
});

describe("a typed address with a colon past its host", () => {
  test.each([
    ["http://x.com:8080/a", "http://x.com:8080/a"],
    [
      "https://en.wikipedia.org/wiki/Special:Search",
      "https://en.wikipedia.org/wiki/Special:Search",
    ],
    ["www.x.com:8080/a", "http://www.x.com:8080/a"],
    ["https://x.com/?q=a:b", "https://x.com/?q=a:b"],
  ])("%s stays one link", (textContent, href) => {
    const saved = serializeJxMarkdown({ children: [{ tagName: "p", textContent }] }, {});
    expect(transpileJxMarkdown(saved).children).toEqual([
      { tagName: "p", children: [{ tagName: "a", attributes: { href }, textContent }] },
    ]);
  });
});

describe("colons beside something the writer escapes or encodes", () => {
  test.each([
    String.raw`*a\:hr_a*`,
    String.raw`**a\:input_a**`,
    String.raw`<\:hr_a`,
    String.raw`:span[www.x.com/a\:b]`,
  ])("%s reads the same after a save", (source) => {
    const first = transpileJxMarkdown(source);
    expect(transpileJxMarkdown(serializeJxMarkdown(first, {})).children).toEqual(first.children);
  });

  test("an address in a label stays one link", () => {
    const textContent = "https://x.com/Help:Contents";
    const saved = serializeJxMarkdown(
      { children: [{ tagName: "p", children: [{ tagName: "span", textContent }] }] },
      {},
    );
    expect(saved).toContain(String.raw`Help\:Contents`);
  });
});

describe("an element with an empty text child", () => {
  test("keeps its brackets, so it stays an element", () => {
    const saved = serializeJxMarkdown(
      { children: [{ tagName: "p", children: ["a ", { tagName: "span", children: [""] }, " b"] }] },
      {},
    );
    expect(saved).toBe("a :span[] b\n");
  });
});

describe("a colon before something no element name can start with", () => {
  test.each(["10:30am[^1]\n\n[^1]: note\n", "![at 10:30am](a.png)\n", "C\\:😀{b}\n"])(
    "%j reads and saves as text",
    (source) => {
      const doc = transpileJxMarkdown(source);
      const saved = serializeJxMarkdown(doc, { source });
      expect(transpileJxMarkdown(saved)).toEqual(doc);
      expect(JSON.stringify(doc)).not.toMatch(/"tagName":"(30am|😀)"/u);
    },
  );

  test("keeps the time in an image's alt text", () => {
    const doc = transpileJxMarkdown("![at 10:30am](a.png)\n");
    expect(JSON.stringify(doc)).toContain('"alt":"at 10:30am"');
  });
});

describe("a doubled colon", () => {
  test.each(["std::br\n", "a ::br\n", "::1 is local, see ::br\n"])("%j stays text", (source) => {
    const { children } = transpileJxMarkdown(source);
    expect(JSON.stringify(children)).not.toContain('"tagName":"br"');
    const saved = serializeJxMarkdown(transpileJxMarkdown(source), { source });
    expect(transpileJxMarkdown(saved).children).toEqual(children);
  });
});
