/**
 * A list of strings on one line, and back. Commas separate the items, so an item that holds one is
 * written in double quotes, with a quote inside it doubled (the CSV convention).
 */

/** An item that would not survive the trip unquoted. */
const NEEDS_QUOTES = /^$|,|^\s|\s$|^"/;

/* One item and the comma after it: a whole quoted item, or everything up to the next comma. */
const ITEM = /\s*(?:"((?:[^"]|"")*)"\s*(?=,|$)|([^,]*))(,|$)/y;

export function formatListLine(items: readonly string[]): string {
  return items
    .map((item) => (NEEDS_QUOTES.test(item) ? `"${item.replaceAll('"', '""')}"` : item))
    .join(", ");
}

/** Blank items are dropped unless they were quoted. */
export function parseListLine(line: string): string[] {
  const items: string[] = [];
  ITEM.lastIndex = 0;
  let match = ITEM.exec(line);
  while (match) {
    const [, quoted, bare = "", comma] = match;
    if (quoted !== undefined) {
      items.push(quoted.replaceAll('""', '"'));
    } else if (bare.trim()) {
      items.push(bare.trim());
    }
    if (!comma) {
      break;
    }
    match = ITEM.exec(line);
  }
  return items;
}
