/**
 * Studio's own documents (`src/surfaces/*.jxn`, `styles/*.jxn`), as the suites that sweep them read
 * them.
 *
 * A sweep that finds no file and a search for a spelling the file's notation never uses both pass
 * having checked nothing. So the names come from one list that refuses to be empty, and a document
 * is searched as the JSON text it is equal to, where a member has one spelling.
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJxn, serializeJxn } from "@jxsuite/schema/jxn";
import type { JxDocument } from "@jxsuite/schema/types";

/** Where the surfaces are. */
export const SURFACES_DIR = resolve(import.meta.dir, "../src/surfaces");

/** The file names of the documents directly inside a directory, sorted. Throws when it has none. */
export function documentsIn(dir: string): string[] {
  const names = readdirSync(dir)
    .filter((name) => name.endsWith(".jxn"))
    .toSorted();
  if (names.length === 0) {
    throw new Error(`${dir} holds no .jxn document`);
  }
  return names;
}

/** The file name of every surface, sorted. */
export function surfaceFiles(): string[] {
  return documentsIn(SURFACES_DIR);
}

/** A document, read off disk. A bare name (`statusbar`, `statusbar.jxn`) is a surface's. */
export function readDocument(path: string | URL): JxDocument {
  const given = path instanceof URL ? fileURLToPath(path) : path;
  const named = basename(given) === given ? resolve(SURFACES_DIR, given) : given;
  const file = named.endsWith(".jxn") ? named : `${named}.jxn`;
  return parseJxn(readFileSync(file, "utf8"), file);
}

/** A document as the JSON text it is equal to, indented, so a member has one spelling to look for. */
export function documentText(path: string | URL): string {
  return JSON.stringify(readDocument(path), null, 2);
}

/** A document written as JSON, as the `.jxn` file a gate would read: for a fixture tree. */
export function jxnText(document: JxDocument): string {
  return serializeJxn(document);
}
