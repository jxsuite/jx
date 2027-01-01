/** A footnote survives a save. */

import { describe, expect, test } from "bun:test";
import { serializeJxMarkdown } from "../src/serialize";
import { transpileJxMarkdown } from "../src/transpile";

const roundtrip = (source: string): string => serializeJxMarkdown(transpileJxMarkdown(source));

describe("a footnote nothing cites", () => {
  test("keeps its text", () => {
    const source = "Text.\n\n[^draft]: A note written before its mark.\n";
    expect(roundtrip(source)).toBe(source);
  });
});
