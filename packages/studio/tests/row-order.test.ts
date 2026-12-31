/** The one sort, grouping and text-filter rule the grid and the Content home share. */
import { describe, expect, test } from "bun:test";
import { groupBy, groupRowKeys, orderRowKeys, rowMatchesText } from "../src/grid/row-order";
import type { GridCellValue, GridColumn } from "../src/grid/grid-source";
import type { GridSortSpec } from "../src/grid/grid-layout";

const ROWS = {
  a: { done: true, kind: "Outdoor", name: "Patio", size: 9 },
  b: { done: false, kind: "Indoor", name: "Kitchen", size: 100 },
  c: { done: false, kind: "", name: "", size: null },
  d: { done: true, kind: "Outdoor", name: "Deck", size: 20 },
} satisfies Record<string, Record<string, GridCellValue>>;
const KEYS = ["a", "b", "c", "d"];
const cells = new Map<string, Record<string, GridCellValue>>(Object.entries(ROWS));
const valueOf = (key: string, field: string): GridCellValue => cells.get(key)?.[field] ?? null;
const COLUMNS: Pick<GridColumn, "field" | "kind">[] = [
  { field: "name", kind: "string" },
  { field: "size", kind: "number" },
  { field: "done", kind: "boolean" },
];

const order = (field: string, dir: GridSortSpec["dir"]) =>
  orderRowKeys(KEYS, valueOf, COLUMNS, { dir, field }, null);

describe("orderRowKeys", () => {
  test("sorts blanks last in both directions", () => {
    expect(order("name", "asc")).toEqual(["d", "b", "a", "c"]);
    expect(order("name", "desc")).toEqual(["a", "b", "d", "c"]);
  });

  test("numbers and booleans compare by value", () => {
    expect(order("size", "asc")).toEqual(["a", "d", "b", "c"]);
    expect(order("done", "asc")).toEqual(["b", "c", "a", "d"]);
  });

  test("groups are contiguous in first appearance after the sort", () => {
    expect(orderRowKeys(KEYS, valueOf, COLUMNS, { dir: "asc", field: "name" }, "kind")).toEqual([
      "d",
      "a",
      "b",
      "c",
    ]);
  });

  test("with neither sort nor grouping the order is the one given", () => {
    expect(orderRowKeys(KEYS, valueOf, COLUMNS, null, null)).toEqual(KEYS);
  });
});

describe("groupRowKeys", () => {
  test("an empty cell groups under the empty key", () => {
    expect([...groupRowKeys(KEYS, valueOf, "kind")]).toEqual([
      ["Outdoor", ["a", "d"]],
      ["Indoor", ["b"]],
      ["", ["c"]],
    ]);
  });

  test("a row may stand in several groups", () => {
    const tags = new Map([
      ["a", ["Stone", "Oak"]],
      ["b", ["Stone"]],
    ]);
    expect([...groupBy(["a", "b"], (key) => tags.get(key)!)]).toEqual([
      ["Stone", ["a", "b"]],
      ["Oak", ["a"]],
    ]);
  });
});

describe("rowMatchesText", () => {
  const row = (field: string) => valueOf("b", field);

  test("matches any field, case-insensitively, and an empty term matches all", () => {
    expect(rowMatchesText(row, ["name", "kind"], "indo")).toBeTrue();
    expect(rowMatchesText(row, ["name", "kind"], "  KITCH ")).toBeTrue();
    expect(rowMatchesText(row, ["name"], "indoor")).toBeFalse();
    expect(rowMatchesText(row, [], "  ")).toBeTrue();
  });
});
