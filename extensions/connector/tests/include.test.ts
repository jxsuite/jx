import { describe, expect, test } from "bun:test";
import { includeFields } from "../src/include";

describe("includeFields", () => {
  test("reads a comma-separated string or an array, trimmed, empties dropped", () => {
    expect(includeFields("a, b,,c ")).toEqual(["a", "b", "c"]);
    expect(includeFields(["a", " b ", ""])).toEqual(["a", "b"]);
    expect(includeFields(null)).toEqual([]);
  });
});
