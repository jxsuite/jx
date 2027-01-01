import { describe, expect, test } from "bun:test";

import { serializeJxMarkdown } from "../src/serialize.ts";
import { transpileJxMarkdown } from "../src/transpile.ts";

const resave = (source: string, edit: (children: unknown[]) => void = () => {}) => {
  const doc = transpileJxMarkdown(source);
  // SAFETY: every source these tests transpile has a list of children, or none.
  edit((doc.children ?? []) as unknown[]);
  return serializeJxMarkdown(doc, { source });
};

describe("comments and declarations survive a save", () => {
  test.each([
    "Intro.\n\n<!-- more -->\n\nThe rest.\n",
    "<!-- top -->\n\n# Title\n\n<!-- end -->\n",
    "<!-- only -->\n",
    "<!DOCTYPE html>\n\na\n",
    "<![CDATA[a b]]>\n\na\n",
    "<?php echo 1 ?>\n\na\n",
    "<!-- one\n\ntwo -->\n\n<!-- three -->\n\na\n",
    "---\ntitle: t\n---\n\n<!-- more -->\n\na\n",
  ])("%j is unchanged", (source) => {
    expect(resave(source)).toBe(source);
  });

  test("between two lists keeps them apart", () => {
    // The second list takes the other bullet, which is how Markdown keeps two lists two.
    expect(resave("- a\n\n<!-- between -->\n\n- b\n")).toBe("- a\n\n<!-- between -->\n\n* b\n");
  });

  test("that was indented is not drawn into a list above it", () => {
    // Indented, it would become part of the item and be lost by the next save.
    const saved = resave("- a\n\n<div>d</div>\n\n   <!-- j -->\n");
    expect(resave(saved)).toContain("<!-- j -->");
    expect(saved).toContain("\n<!-- j -->");
  });

  test("does not repeat text that a comment line also holds", () => {
    const saved = resave("<!-- a --> text <!-- b -->\n");
    expect(saved.match(/text/g)).toHaveLength(1);
  });

  test("stays beside its neighbour when the text around it is edited", () => {
    const source = "Intro.\n\n<!-- more -->\n\nThe rest.\n";
    const edited = resave(source, (children) => {
      children.unshift({ tagName: "h1", textContent: "New" });
      children[2] = { tagName: "p", textContent: "Changed." };
    });
    expect(edited).toBe("# New\n\nIntro.\n\n<!-- more -->\n\nChanged.\n");
  });

  test("follows the block below when the one above is rewritten", () => {
    const source = "Intro.\n\n<!-- more -->\n\nThe rest.\n";
    const edited = resave(source, (children) => {
      children[0] = { tagName: "p", textContent: "Other." };
    });
    expect(edited).toBe("Other.\n\n<!-- more -->\n\nThe rest.\n");
  });

  test("is kept when every block around it changes", () => {
    const edited = resave("a\n\n<!-- x -->\n\nb\n", (children) => {
      children.splice(0, 2, { tagName: "p", textContent: "c" });
    });
    expect(edited).toBe("c\n\n<!-- x -->\n");
  });

  test("is kept when the neighbour above is deleted", () => {
    const edited = resave("a\n\nb\n\n<!-- x -->\n\nc\n", (children) => {
      children.splice(1, 2);
    });
    expect(edited).toBe("a\n\n<!-- x -->\n");
  });
});

describe("a comment whose neighbours are all rewritten", () => {
  test("follows the nearest block that survived below", () => {
    const edited = resave("a\n\nb\n\n<!-- x -->\n\nc\n\nd\n", (children) => {
      children.splice(0, 3, { tagName: "p", textContent: "e" });
    });
    expect(edited).toBe("e\n\n<!-- x -->\n\nd\n");
  });
});

describe("a comment whose neighbours are both written differently", () => {
  test("stays between them", () => {
    expect(resave("see \\:this\n\n<!-- x -->\n\nand \\:that\n\nz\n")).toBe(
      "see \\:this\n\n<!-- x -->\n\nand \\:that\n\nz\n",
    );
  });
});

describe("a comment in a file with footnotes", () => {
  test("stays put when a footnote definition above it is saved at the end", () => {
    expect(resave("[^1]: n\n\nsee\n\n<!-- x -->\n\nt[^1]\n")).toBe(
      "see\n\n<!-- x -->\n\nt[^1]\n\n[^1]: n\n",
    );
  });

  test.each(["a[^1]\n\n<!-- x -->\n\n[^1]: n\n", "a[^1]\n\n[^1]: n\n\n<!-- x -->\n"])(
    "keeps its side of a trailing definition in %j",
    (source) => {
      expect(resave(source)).toBe(source);
    },
  );
});

describe("a comment under a footnote definition, between rewritten blocks", () => {
  test.each(["[^1]: n", String.raw`[^1]: n \:a`])("stays between them after %j", (definition) => {
    const saved = resave(`${definition}\n\nsee \\:this\n\n<!-- x -->\n\nt[^1] \\:z\n`);
    expect(saved).toStartWith("see :this\n\n<!-- x -->\n\nt[^1] :z\n");
  });
});
