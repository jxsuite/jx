import { describe, expect, test } from "bun:test";
import { formatListLine, parseListLine } from "../src/utils/list-line";

describe("a list on one line", () => {
  test("quotes only the items that need it", () => {
    expect(formatListLine(["news", "Smith, John", 'The "best"'])).toBe(
      'news, "Smith, John", The "best"',
    );
  });

  test("reads back the items it wrote", () => {
    const items = ["Smith, John", '"quoted"', " padded ", "plain", 'a ", b', ""];

    expect(parseListLine(formatListLine(items))).toEqual(items);
  });

  test("reads a typed line, dropping blanks", () => {
    expect(parseListLine(" a ,, b,")).toEqual(["a", "b"]);
    expect(parseListLine("")).toEqual([]);
  });

  test("leaves a quote that does not wrap a whole item as typed", () => {
    expect(parseListLine('"Hello" world, 12" rule, "open')).toEqual([
      '"Hello" world',
      '12" rule',
      '"open',
    ]);
  });
});
