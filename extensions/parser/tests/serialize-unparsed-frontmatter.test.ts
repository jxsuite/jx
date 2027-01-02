/**
 * A save keeps a frontmatter block it cannot parse.
 *
 * The document holds no key from such a block, so the source text is the only copy of it. Dropping
 * it deletes what the author wrote.
 */

import { describe, expect, test } from "bun:test";
import { serializeJxMarkdown } from "../src/serialize";
import { transpileJxMarkdown } from "../src/transpile";

const body = [{ tagName: "p", textContent: "a" }];

describe("a frontmatter block that does not parse", () => {
  test.each([
    "---\nb: [\n---\n\na\n",
    "---\ntitle: My post: a story\ndate: 2024-07-26\n---\n\na\n",
    "---\n- %x\n---\n\na\n",
    "---\r\nb: [\r\n---\r\n\r\na\r\n",
  ])("%j survives a save of a document with no keys", (source) => {
    expect(serializeJxMarkdown({ children: body }, { source })).toBe(source);
  });

  test("survives opening and saving a file the reader accepts", () => {
    const source = "---\n- %x\n---\n\na\n";
    expect(serializeJxMarkdown(transpileJxMarkdown(source), { source })).toBe(source);
  });

  test("stays as comments above a key added beside it when it is no mapping", () => {
    const doc = { children: body, title: "T" };
    const saved = serializeJxMarkdown(doc, { source: "---\n- %x\n---\n\na\n" });
    expect(saved).toBe("---\n# - %x\ntitle: T\n---\n\na\n");
    // The same tab saving again, with what it last wrote as the source.
    expect(serializeJxMarkdown(doc, { source: saved })).toBe(saved);
  });

  test("is not repeated as comments above keys the document already holds", () => {
    const source = "---\ntitle: 100%\nrate: %5\n---\n\na\n";
    const saved = serializeJxMarkdown({ children: body, rate: "%5", title: "100%" }, { source });
    expect(saved).toBe('---\nrate: "%5"\ntitle: 100%\n---\n\na\n');
  });
});
