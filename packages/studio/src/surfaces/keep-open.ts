/**
 * A repaint hands a surface fresh rows that know nothing of the menu still up over one of them, so
 * the open flags are carried across by key. Without it the opener reads closed while its menu
 * shows.
 */
export function keepOpen<Row extends { key: string }>(
  previous: readonly Row[],
  next: Row[],
  flag: keyof Row,
): Row[] {
  const open = new Set(previous.flatMap((row) => (row[flag] === true ? [row.key] : [])));
  return open.size === 0
    ? next
    : next.map((row) => (open.has(row.key) ? { ...row, [flag]: true } : row));
}
