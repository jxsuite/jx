import { describe, expect, test } from "bun:test";
import { keepOpen } from "../src/surfaces/keep-open";

describe("open flags across a repaint", () => {
  test("a row that was open stays open, and the others arrive as they are", () => {
    const next = keepOpen<{ key: string; open: boolean }>(
      [
        { key: "a", open: true },
        { key: "b", open: false },
      ],
      [
        { key: "a", open: false },
        { key: "b", open: false },
      ],
      "open",
    );
    expect(next).toEqual([
      { key: "a", open: true },
      { key: "b", open: false },
    ]);
  });

  test("with nothing open the new rows are taken untouched", () => {
    const rows = [{ key: "a", open: false }];
    expect(keepOpen([{ key: "a", open: false }], rows, "open")).toBe(rows);
  });
});
