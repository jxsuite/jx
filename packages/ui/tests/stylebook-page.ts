/** The committed stylebook pages, as the tests read them. */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseJxn } from "@jxsuite/schema/jxn";
import type { JxDocument } from "@jxsuite/schema/types";

const dir = resolve(import.meta.dir, "..", "stylebook");

/** Every page's file name. */
export const STYLEBOOK_PAGES = readdirSync(dir)
  .filter((name) => name.endsWith(".jxn"))
  .toSorted();

/** One page, read off disk: `jx-field` or `jx-field.jxn`. */
export function stylebookPage(name: string): JxDocument {
  const file = name.endsWith(".jxn") ? name : `${name}.jxn`;
  return parseJxn(readFileSync(resolve(dir, file), "utf8"), file);
}

/**
 * One page as JSON text. An assertion that a page does NOT write something has to look for the one
 * spelling JSON gives it: over the file's own notation the same search finds nothing either way.
 */
export function stylebookText(name: string): string {
  return JSON.stringify(stylebookPage(name), null, 2);
}
