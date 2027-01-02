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
    ["in a heading", "## A longer title <!-- c -->", "longer", "better"],
    ["in a list item", "- one <!-- c -->\n- two", "two", "three"],
    ["on its own line in a list", "- the only one\n  <!-- c -->\n- two", "only", "first"],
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
    const saved = changed("First <!-- T --> is here.\n\nSecond <!-- T --> there.\n", (blocks) => {
      blocks[0] = p("First  is edited.");
    });
    expect(saved).toBe("First <!-- T --> is edited.\n\nSecond <!-- T --> there.\n");
  });

  test("stays when a block is added above and its own is edited", () => {
    const saved = changed("One <!-- c --> two words.\n", (blocks) => {
      blocks.splice(0, 1, p("New"), p("One  three words."));
    });
    expect(saved).toBe("New\n\nOne <!-- c --> three words.\n");
  });

  test("stays with one half of a block split in two", () => {
    const saved = changed("One two <!-- c --> three four.\n", (blocks) => {
      blocks.splice(0, 1, p("One two"), p("three four."));
    });
    expect(saved).toBe("One two<!-- c -->\n\nthree four.\n");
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

describe("a comment whose place is in doubt", () => {
  test.each([
    ["replaced", "The price is ten dollars <!-- c -->.", "The sale is over, see you."],
    ["mostly rewritten", "Old words <!-- c -->", "Entirely different"],
  ])("is left out of a block %s", (_name, source, put) => {
    const saved = changed(`${source}\n`, (blocks) => {
      blocks[0] = p(put);
    });
    expect(saved).toBe(`${put}\n`);
  });

  test("is not given to a block like the deleted one", () => {
    const source = "Intro.\n\nThe price is ten <!-- c --> dollars.\n\nThe cost is five dollars.\n";
    const saved = changed(source, (blocks) => {
      blocks.splice(1, 2, p("The price is five dollars."));
    });
    expect(saved).toBe("Intro.\n\nThe price is five dollars.\n");
  });

  test("does not move to another item when its own goes", () => {
    const source = "- red apple <!-- r -->\n- green pear\n- blue plum\n";
    const saved = changed(source, (blocks) => {
      // SAFETY: the one block of this source is a list of three items.
      const list = blocks[0] as Node;
      const [first = {}, second = {}] = list.children ?? [];
      list.children = [second, { textContent: "ripe plum" }, first];
    });
    expect(saved).not.toContain("<!-- r -->green");
  });

  test("is not doubled when the block it was in moved", () => {
    const source = "## is fox <!-- c -->\n\nfox runs the\n";
    const saved = changed(source, (blocks) => {
      blocks.splice(1, 1);
      blocks.unshift(p("fox runs red"));
    });
    expect(saved.split("<!-- c -->")).toHaveLength(2);
  });

  test("of the same text as one in code is still the one lost", () => {
    const source = "Use `<!-- x -->` like <!-- x --> this is how we go now.\n";
    expect(typed(source, "now.", "soon.")).toBe(source.replace("now.", "soon."));
  });

  test("does not stall a save when it cannot go back", () => {
    const source = `${Array.from({ length: 300 }, (_, i) => `Word${i} alpha <!-- a${i}\nb --> beta gamma.`).join("\n\n")}\n`;
    const started = performance.now();
    changed(source, (blocks) => {
      for (const [index, block] of blocks.entries()) {
        // SAFETY: every block of this source is a paragraph node.
        const heading = { ...(block as Node), tagName: "h2" };
        blocks[index] = heading;
      }
    });
    expect(performance.now() - started).toBeLessThan(15_000);
  });
});

/** The children of a list or quote that is the document's one block. */
function inside(blocks: (Node | string)[]) {
  // SAFETY: each source below is a single list or quote, which has a child list.
  const [block] = blocks as Required<Pick<Node, "children">>[];
  return block?.children ?? [];
}

describe("a comment on one line of several that read alike", () => {
  const list =
    "- Install the package on Linux <!-- c -->\n- Install the package on macOS\n- Run it\n";

  test("is dropped with its item", () => {
    const saved = changed(list, (blocks) => {
      inside(blocks).shift();
    });
    expect(saved).toBe("- Install the package on macOS\n- Run it\n");
  });

  test("follows its line when the items are reversed", () => {
    const saved = changed(list, (blocks) => {
      inside(blocks).reverse();
    });
    expect(saved).toBe(
      "- Run it\n- Install the package on macOS\n- Install the package on Linux <!-- c -->\n",
    );
  });

  test("is dropped with its item when it stands on its own line", () => {
    const source = "- Run it\n- Install it on Linux\n  <!-- c -->\n- Install it on macOS\n";
    const saved = changed(source, (blocks) => {
      inside(blocks).splice(1, 1);
    });
    expect(saved).not.toContain("<!-- c -->");
  });

  test("is dropped with its paragraph of a quote", () => {
    const source =
      "> Refunds take five days for cards. <!-- c -->\n>\n> Refunds take five days for checks.\n";
    const saved = changed(source, (blocks) => {
      inside(blocks).shift();
    });
    expect(saved).not.toContain("<!-- c -->");
  });

  test("is put back without writing a long list once for each", () => {
    const source = `${Array.from({ length: 200 }, (_, i) => `- item ${i} of the list <!-- c${i} -->`).join("\n")}\n`;
    const started = performance.now();
    const saved = typed(source, "item 7 of", "entry 7 of");
    expect(performance.now() - started).toBeLessThan(3000);
    expect(saved).toBe(source.replace("item 7 of", "entry 7 of"));
  });
});
