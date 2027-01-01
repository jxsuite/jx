/** A save keeps the file's line endings. */

import { describe, expect, test } from "bun:test";
import { serializeJxMarkdown } from "../src/serialize";
import { transpileJxMarkdown } from "../src/transpile";

describe("line endings", () => {
  test("a CRLF file is written back with CRLF", () => {
    const source = "---\r\ntitle: A\r\n---\r\n\r\nOne\r\ntwo\r\n\r\n- x\r\n";
    const saved = serializeJxMarkdown(transpileJxMarkdown(source), { source });
    expect(saved).toBe(source);
  });
});

describe("a stray CRLF", () => {
  test("does not convert an LF file", () => {
    const source = "One\ntwo\n\n```\na\r\nb\n```\n\nThree\n";
    const saved = serializeJxMarkdown(transpileJxMarkdown(source), { source });
    expect(saved.match(/\r\n/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
