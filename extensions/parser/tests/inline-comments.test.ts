import { describe, expect, test } from "bun:test";
import { serializeJxMarkdown } from "../src/serialize.ts";
import { transpileJxMarkdown } from "../src/transpile.ts";

interface Node {
  textContent?: string;
  children?: (Node | string)[];
}

/** Changes the first run of text holding `find`, which the document has once. */
function retype(doc: Node, find: string, put: string): Node {
  const json = JSON.stringify(doc);
  expect(json).toContain(find);
  // SAFETY: only a string of the serialized document changes, so its shape stays.
  return JSON.parse(json.replace(find, put)) as Node;
}

/** The source saved again after the document was changed. */
function changed(source: string, change: (blocks: (Node | string)[], doc: Node) => void) {
  const doc = transpileJxMarkdown(source);
  // SAFETY: a transpiled Markdown body always has a child list.
  change((doc as Node).children!, doc as Node);
  return serializeJxMarkdown(doc, { source });
}

const typed = (source: string, find: string, put: string) =>
  serializeJxMarkdown(
    // SAFETY: a retyped transpiled body is still a document.
    retype(transpileJxMarkdown(source) as Node, find, put) as Parameters<
      typeof serializeJxMarkdown
    >[0],
    { source },
  );

const p = (textContent: string) => ({ tagName: "p", textContent });

describe("a comment in a block whose words were edited", () => {
  test.each([
    ["ahead of the edit", "Hello <!-- c --> big world.", "big", "small"],
    ["after the edit", "Hello <!-- c --> big world.", "Hello", "Howdy"],
    ["at the end", "Hello big world. <!-- c -->", "Hello", "Howdy"],
    ["at the start", "<!-- c --> Hello big world.", "world", "moon"],
    ["in a heading", "## Title <!-- c -->", "Title", "Heading"],
    ["in a list item", "- one <!-- c -->\n- two", "two", "three"],
    ["on its own line in a list", "- one\n  <!-- c -->\n- two", "one", "first"],
    ["in a quote", "> quoted <!-- c --> words here", "words", "text"],
    ["in a directive", ":::note\nInside <!-- c --> the note.\n:::", "note.", "box."],
    ["in link text", "A [link <!-- c -->](/u) here", "here", "there"],
  ])("stays %s", (_name, source, find, put) => {
    expect(typed(`${source}\n`, find, put)).toBe(`${source.replace(find, put)}\n`);
  });

  test.each([
    ["a quote", "> quoted <!-- c --> words here", "> text <!-- c --> words here"],
    ["a list item", "- quoted <!-- c --> words here", "- text <!-- c --> words here"],
  ])("does not move behind the mark of %s", (_name, source, saved) => {
    expect(typed(`${source}\n`, "quoted", "text")).toBe(`${saved}\n`);
  });

  test("stays on its own line in a quote", () => {
    const saved = typed("> quoted words\n> <!-- c -->\n> more words\n", "more", "extra");
    expect(saved).toBe("> quoted words\n> <!-- c -->\n>\n> extra words\n");
  });

  test("keeps its place among others in the block", () => {
    const saved = changed("A <!-- 1 --> b <!-- 2 --> c.\n", (blocks) => {
      blocks[0] = p("A  b  d.");
    });
    expect(saved).toBe("A <!-- 1 --> b <!-- 2 --> d.\n");
  });

  test("is not taken from a block that holds the same one", () => {
    const saved = changed("First <!-- T --> here.\n\nSecond <!-- T --> there.\n", (blocks) => {
      blocks[0] = p("First  edited.");
    });
    expect(saved).toBe("First <!-- T --> edited.\n\nSecond <!-- T --> there.\n");
  });

  test("stays when a block is added above and its own is edited", () => {
    const saved = changed("One <!-- c --> two.\n", (blocks) => {
      blocks.splice(0, 1, p("New"), p("One  three."));
    });
    expect(saved).toBe("New\n\nOne <!-- c --> three.\n");
  });

  test("stays with one half of a block split in two", () => {
    const saved = changed("One two <!-- c --> three four.\n", (blocks) => {
      blocks.splice(0, 1, p("One two"), p("three four."));
    });
    expect(saved).toBe("One two<!-- c -->\n\nthree four.\n");
  });

  test("goes to the end of a block rewritten whole", () => {
    const saved = changed("Old words <!-- c -->\n", (blocks) => {
      blocks[0] = p("Entirely different");
    });
    expect(saved).toBe("Entirely different<!-- c -->\n");
  });

  test("is found again by the next save", () => {
    const first = typed("Hello <!-- c --> big world.\n", "big", "small");
    expect(serializeJxMarkdown(transpileJxMarkdown(first), { source: first })).toBe(first);
  });
});

describe("a comment whose block is gone", () => {
  test("is dropped with it", () => {
    const saved = changed("Alpha <!-- c --> one.\n\nBeta two.\n", (blocks) => {
      blocks.splice(0, 1);
    });
    expect(saved).toBe("Beta two.\n");
  });

  test("does not move to an edited neighbour", () => {
    const saved = changed("Alpha <!-- c --> one.\n\nBeta two.\n", (blocks) => {
      blocks.splice(0, 2, p("Beta three."));
    });
    expect(saved).toBe("Beta three.\n");
  });
});
