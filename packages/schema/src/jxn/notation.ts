/**
 * The Jx Notation reader and writer every host calls: a `.jxn` file is a document, or a class file
 * when it opens with a `class` node (spec.md §22.7), and each is read and written by its own
 * grammar. Kept apart from both grammars so that neither imports the other's.
 *
 * @docs framework/concepts/jxn-files
 */
import type { JxClassDef, JxDocument } from "../../types.ts";
import { isClassDef } from "../guards.ts";
import { parseClassObject, serializeClass } from "./class.ts";
import { classifyJxn } from "./classify.ts";
import { parseJxn as parseDocument } from "./parse.ts";
import { serializeJxn as serializeDocument } from "./serialize.ts";

/**
 * Read a `.jxn` file: a document, or a class file as its descriptor.
 *
 * A class reads to the object its `.class.json` spelling holds. It is answered as a document
 * because every host that reads a file's own module reads the root's `children` (the build's
 * bundler plugin, the server-script importer, the browser's module loader), and a class keeps its
 * module there exactly as a document does. Nothing renders a class as a page.
 *
 * @param text - The file.
 * @param path - Its path, when an error should name it.
 * @throws {JxnError} When it is not one, naming the line and column where it can.
 */
export function parseJxn(text: string, path?: string): JxDocument {
  if (classifyJxn(text) !== "class") {
    return parseDocument(text, path);
  }
  /* SAFETY: every member of a JxDocument is optional, and the one a host reads of a class read
     this way, `children`, holds the class's module script as a document's does. */
  return parseClassObject(text, path) as JxDocument;
}

/**
 * Write a document, or a class descriptor as a class file (spec.md §22.7).
 *
 * @param document - What to write.
 * @param previous - The file it replaces, whose comments and layout are kept where nothing changed.
 * @throws {JxnError} When it holds what Jx Notation cannot spell, naming the JSON Pointer.
 */
export function serializeJxn(document: JxDocument | JxClassDef, previous?: string): string {
  return isClassDef(document)
    ? serializeClass(document, previous)
    : serializeDocument(document, previous);
}
