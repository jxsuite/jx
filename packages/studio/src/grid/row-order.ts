/**
 * Row order, grouping and the text filter, as pure functions over row keys.
 *
 * One rule for every surface that shows a collection's rows. The grid controller and engine apply
 * it to the buffer's values and the Content home to what its entries say, so a sorted or grouped
 * view reads the same in both.
 *
 * @docs studio/editing/grid
 */

import { isNumber } from "@jxsuite/schema/guards";
import { cellToText } from "./schema-columns";
import type { GridCellValue, GridColumn } from "./grid-source";
import type { GridSortSpec } from "./grid-layout";

/** A row's value for a field. */
export type RowValueOf = (key: string, field: string) => GridCellValue;

/** Whether a cell has nothing in it. Blanks sort LAST in both directions: a hole is not a value. */
function isBlank(value: GridCellValue): boolean {
  return value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

function compareCells(a: GridCellValue, b: GridCellValue, kind: GridColumn["kind"] | undefined) {
  if (kind === "number") {
    return (isNumber(a) ? a : 0) - (isNumber(b) ? b : 0);
  }
  if (kind === "boolean") {
    return (a === true ? 1 : 0) - (b === true ? 1 : 0);
  }
  return cellToText(a).localeCompare(cellToText(b));
}

/**
 * Group key → row keys, in first-appearance order. A value of `""` gathers the blank rows.
 *
 * `valuesOf` may answer several groups for one row (a list of tags shown under each); by default a
 * row is in the one group its cell's text names.
 */
export function groupRowKeys(
  keys: readonly string[],
  valueOf: RowValueOf,
  field: string,
): Map<string, string[]> {
  return groupBy(keys, (key) => [cellToText(valueOf(key, field))]);
}

/** Row keys gathered under each of the values a row has, groups in first appearance. */
export function groupBy(
  keys: readonly string[],
  valuesOf: (key: string) => readonly string[],
): Map<string, string[]> {
  const buckets = new Map<string, string[]>();
  for (const key of keys) {
    for (const value of valuesOf(key)) {
      const bucket = buckets.get(value);
      if (bucket) {
        bucket.push(key);
      } else {
        buckets.set(value, [key]);
      }
    }
  }
  return buckets;
}

/**
 * Row keys in display order: sorted by `sort`, then gathered so each group of `grouping` is
 * contiguous, groups in first appearance after the sort.
 */
export function orderRowKeys(
  keys: readonly string[],
  valueOf: RowValueOf,
  columns: readonly Pick<GridColumn, "field" | "kind">[],
  sort: GridSortSpec | null,
  grouping: string | null,
): string[] {
  let ordered = [...keys];
  if (sort) {
    const kind = columns.find((column) => column.field === sort.field)?.kind;
    const sign = sort.dir === "desc" ? -1 : 1;
    ordered = ordered.toSorted((ka, kb) => {
      const a = valueOf(ka, sort.field);
      const b = valueOf(kb, sort.field);
      if (isBlank(a) !== isBlank(b)) {
        return isBlank(a) ? 1 : -1;
      }
      return sign * compareCells(a, b, kind);
    });
  }
  return grouping ? [...groupRowKeys(ordered, valueOf, grouping).values()].flat() : ordered;
}

/** Whether any of the fields' text holds `term`, whatever its case. A blank term matches all. */
export function rowMatchesText(
  valueOf: (field: string) => GridCellValue,
  fields: readonly string[],
  term: string,
): boolean {
  const query = term.trim().toLowerCase();
  return (
    query === "" || fields.some((field) => cellToText(valueOf(field)).toLowerCase().includes(query))
  );
}
