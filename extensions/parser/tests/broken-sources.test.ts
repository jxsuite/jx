import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Csv, csvProblems } from "../src/csv.ts";
import { Markdown } from "../src/markdown.ts";
import { FormatRegistry } from "@jxsuite/schema/format-registry";
import { loadContentSection } from "../src/content-loader.ts";
import {
  frontmatterErrorLine,
  jsonErrorOffset,
  lineAt,
  unclosedFrontmatter,
} from "../src/source-lines.ts";

const root = mkdtempSync(join(tmpdir(), "jx-broken-"));
afterAll(() => rmSync(root, { force: true, recursive: true }));

function write(name: string, text: string): string {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
}

const lines = (csv: string) => csvProblems(csv).map((problem) => problem.line);

describe("csvProblems", () => {
  test("names the line of a row with too few or too many values", () => {
    expect(lines("a,b\n1,2\n3\n4,5,6\n")).toEqual([3, 4]);
  });

  test("passes a blank line and a quoted value that spans lines", () => {
    expect(csvProblems('a,b\n\n"one\ntwo",2\n')).toEqual([]);
  });

  test("names a column written twice", () => {
    expect(csvProblems("a,a\n1,2\n")[0]?.message).toContain('two columns are named "a"');
  });

  test("finds nothing in an empty file", () => {
    expect(csvProblems("")).toEqual([]);
  });

  test("names a value its column's type changes", () => {
    const problems = csvProblems("n,live\nabc,yes\n$1,true\n", {
      properties: { live: { type: "boolean" }, n: { type: "number" } },
      type: "object",
    });
    expect(problems.map((problem) => [problem.line, problem.message.slice(0, 3)])).toEqual([
      [2, '"n"'],
      [2, '"li'],
    ]);
  });

  test("a quote that never closes stops the load and names its line", async () => {
    const path = write("open.csv", 'a,b\n1,2\n"3,4\n5,6\n');
    await expect(Csv.load(path)).rejects.toThrow("line 3: a quote opens here and never closes");
  });

  test("load warns with the file and line, and keeps the rows", async () => {
    const path = write("short.csv", "a,b\n1\n");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const entries = await Csv.load(path);
    expect(entries.map((entry) => entry.data)).toEqual([{ a: "1", b: "" }]);
    expect(String(warn.mock.calls[0]?.[0])).toStartWith(`${path}:2: this row has 1 value`);
    warn.mockRestore();
  });

  test("stops listing after ten and counts the rest", async () => {
    const path = write("many.csv", `a,b\n${"1\n".repeat(13)}`);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    await Csv.load(path);
    expect(warn.mock.calls).toHaveLength(11);
    expect(String(warn.mock.calls[10]?.[0])).toBe(`${path}: 3 more problems like these.`);
    warn.mockRestore();
  });
});

describe("source lines", () => {
  test("counts lines from one", () => {
    expect([lineAt("a\nb\nc", 0), lineAt("a\nb\nc", 2), lineAt("a\nb\nc", 4)]).toEqual([1, 2, 3]);
  });

  test("finds the first thing that is not JSON", () => {
    const at = (text: string) => {
      const offset = jsonErrorOffset(text);
      return offset === null ? null : lineAt(text, offset);
    };
    expect(at('[\n {"a": 1},\n {"b": 2,}\n]\n')).toBe(3);
    expect(at('{"a": 1\n "b": 2}')).toBe(2);
    expect(at('{"a": 1}\n}')).toBe(2);
    expect(at("[\n,1]")).toBe(2);
    expect(at("{\n1: 2}")).toBe(2);
    expect(at('{"a"\n 2}')).toBe(2);
    expect(at("[1, 2")).toBe(1);
    expect(at('{"a":[{}, [], -1.5e3, true, null, "\\u00e9"]}\n')).toBeNull();
  });

  test("names the line of a YAML error in front matter", () => {
    expect(frontmatterErrorLine("---\ntitle: A\ntitle: B\n---\n")).toBe(3);
    expect(frontmatterErrorLine("---\ntitle: A\n---\n")).toBeNull();
    expect(frontmatterErrorLine("no front matter")).toBeNull();
  });

  test("tells unclosed front matter from a thematic break", () => {
    expect(unclosedFrontmatter("---\ntitle: A\nbody\n")).toBe(true);
    expect(unclosedFrontmatter("---\ntitle: A\n---\n")).toBe(false);
    expect(unclosedFrontmatter("---\n\nSome text\n")).toBe(false);
  });

  test("finds an error after a very long string", () => {
    const text = `{"a":"${"x".repeat(2e6)}",\n"b":1,}`;
    expect(lineAt(text, jsonErrorOffset(text) ?? 0)).toBe(2);
  });

  test("reads a cell of currency signs alone as empty, not zero, and says so", () => {
    const price = { properties: { n: { type: "number" } }, type: "object" } as const;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    expect(Csv.parse("n\n$\n", { schema: price })[0]?.data.n).toBeNull();
    expect(csvProblems("n\n$\n", price).map((problem) => problem.line)).toEqual([2]);
    warn.mockRestore();
  });

  test("passes a spreadsheet's unnamed columns, and names a part number", () => {
    expect(csvProblems("a,b,,\n1,2,,\n")).toEqual([]);
    const integer = { properties: { n: { type: "integer" } }, type: "object" } as const;
    expect(csvProblems("n\n1.5\nabc\n7\n", integer).map((problem) => problem.line)).toEqual([2, 3]);
  });

  test("Markdown.load warns about front matter that never closes", async () => {
    const path = write("open.md", "---\ntitle: A\n\nbody\n");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    await Markdown.load(path);
    expect(String(warn.mock.calls[0]?.[0])).toStartWith(`${path}:1: the front matter opens`);
    warn.mockRestore();
  });
});

describe("a content file that cannot be read", () => {
  const load = async (name: string, text: string) => {
    write(name, text);
    try {
      await loadContentSection({ t: { source: `./${name}` } }, root, new FormatRegistry([]));
    } catch (error) {
      return String(error);
    }
    return "";
  };

  test("names the line of a JSON syntax error", async () => {
    expect(await load("comma.json", '[\n {"a": 1},\n {"b": 2,}\n]\n')).toContain("line 3: ");
  });

  test("names a list item that is not an object", async () => {
    expect(await load("hole.json", '[{"a": 1}, null]')).toContain("item 2 of the list is null");
  });

  test("names a file that holds no object", async () => {
    expect(await load("none.json", "null")).toContain("the file holds null");
  });

  test("a CSV from a URL is checked like a local one", async () => {
    const fetched = spyOn(globalThis, "fetch").mockResolvedValue(new Response("a,b\n1\n"));
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    await Csv.load("https://example.com/t.csv");
    expect(String(warn.mock.calls[0]?.[0])).toStartWith("https://example.com/t.csv:2:");
    warn.mockRestore();
    fetched.mockRestore();
  });
});
