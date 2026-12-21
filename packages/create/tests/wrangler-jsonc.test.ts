/**
 * Wrangler-jsonc.test.ts — reading wrangler's JSONC, and writing top-level members into it while
 * every other byte, comments included, stays as its author left it (extensions.md §13.2).
 */
import { describe, expect, test } from "bun:test";
import { readJsonc, setTopLevelMembers } from "../wrangler-jsonc";

describe("readJsonc", () => {
  test("drops comments and trailing commas, and keeps strings that look like them", () => {
    const text = [
      "// head",
      "{",
      '  "url": "https://x.dev/a//b", /* inline */',
      '  "list": [1, 2,],',
      String.raw`  "escaped": "say \"hi\"",`,
      "}",
    ].join("\n");
    expect(readJsonc(text)).toEqual({
      escaped: 'say "hi"',
      list: [1, 2],
      url: "https://x.dev/a//b",
    });
  });

  test("reads literals of more than one character", () => {
    expect(readJsonc('{ "on": true, "n": 123, "z": null }')).toEqual({ n: 123, on: true, z: null });
  });

  test("refuses a string or a comment that never closes", () => {
    expect(() => readJsonc('{ "a": "open }')).toThrow("string that never closes");
    expect(() => readJsonc('{ "a": 1 /* open }')).toThrow("comment that never closes");
  });
});

describe("setTopLevelMembers", () => {
  test("replaces a member's value at its own indentation, keeping the rest", () => {
    const text = '{\n  "name": "site", // keep\n  "vars": { "A": "1" }\n}\n';
    const out = setTopLevelMembers(text, { vars: { A: "2", B: "3" } });
    expect(out).toBe(
      '{\n  "name": "site", // keep\n  "vars": {\n    "A": "2",\n    "B": "3"\n  }\n}\n',
    );
  });

  test("replaces several members in one pass", () => {
    const out = setTopLevelMembers('{ "a": 1, "b": 2, "c": 3 }', { a: 10, c: 30 });
    expect(out).toBe('{ "a": 10, "b": 2, "c": 30 }');
  });

  test("adds a member after the last one, with the file's indentation", () => {
    const out = setTopLevelMembers('{\n\t"name": "site"\n}\n', { vars: { A: "1" } });
    expect(out).toBe('{\n\t"name": "site",\n\t"vars": {\n\t\t"A": "1"\n\t}\n}\n');
  });

  test("keeps a trailing comma where the file had one", () => {
    const out = setTopLevelMembers('{\n\t"name": "site",\n}\n', { main: "w.js" });
    expect(out).toBe('{\n\t"name": "site",\n\t"main": "w.js",\n}\n');
    expect(readJsonc(out)).toEqual({ main: "w.js", name: "site" });
  });

  test("writes into an empty object, and steps over nested values", () => {
    expect(setTopLevelMembers("{}", { a: 1 })).toBe('{\n\t"a": 1\n}');
    const nested = '{ "a": { "b": [1, { "c": 2 }] }, "d": 3 }';
    expect(readJsonc(setTopLevelMembers(nested, { d: 4 }))).toEqual({
      a: { b: [1, { c: 2 }] },
      d: 4,
    });
  });

  test("refuses text that is not an object of named members", () => {
    expect(() => setTopLevelMembers("[]", {})).toThrow("is not an object");
    expect(() => setTopLevelMembers("{ 1: 2 }", {})).toThrow("member with no name");
    expect(() => setTopLevelMembers('{ "a": [1, 2 }', {})).toThrow();
    expect(() => setTopLevelMembers('{ "a": 1', {})).toThrow("ends before");
    expect(() => setTopLevelMembers('{ "a": [1, 2', {})).toThrow("never closes");
  });
});
