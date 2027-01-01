/**
 * A class file in Jx Notation: `*.class.jxn` (`spec.md` §22.7).
 *
 * It is the `.class.json` data model spelled in KDL, as `project.jxn` is `project.json`'s. The file
 * declares itself with a `class` node, the first after any `$` metadata, whose one value is the
 * class's `title`: the name a `$prototype` uses and the export its implementation provides. Every
 * other top-level node is a member of the class descriptor, read as a JSON block (`$defs`,
 * `server`, `format`, `$studio`, …), so the `$ref`, duplicate-key, NFC and refusal rules are the
 * document grammar's own.
 *
 * One more node is allowed: a `script type=module` holding the class's implementation as
 * TypeScript. It is the class's **own module**, kept exactly as a document keeps its own modules
 * (`spec.md` §23.2): as a module script element in `children`. So the JSON spelling of a class file
 * that carries one has `"children": [{ "tagName": "script", … }]`, and every host that already
 * reads a document's module (the build's bundler plugin, the dev server's server-script importer,
 * the browser's module loader) reads a class's the same way, through `moduleScripts`. Without
 * `$implementation`, a class with its own module is implemented by it (`classImplementation` in
 * `document-scripts.ts`, which a browser can load without this parser).
 *
 * @docs framework/concepts/jxn-files
 */
import type { Node } from "@bgotink/kdl";
import type { JsonObject, JsonValue, JxClassDef } from "../../types.ts";
import { isClassJxnPath, isModuleScript } from "../document-scripts.ts";
import { isJsonObject, isString } from "../guards.ts";
import { normalizeObject, parseClassDef } from "../parse.ts";
import { classifyJxn } from "./classify.ts";
import { JxnError } from "./errors.ts";
import type { JxnSpan } from "./errors.ts";
import {
  annotationOf,
  childrenOf,
  failure,
  mark,
  parseSource,
  positionals,
  properties,
  readElement,
  readValue,
  setKey,
  token,
} from "./parse.ts";
import type { JxnTokens, Reader } from "./parse.ts";
import { assertReadsBack, reconcileJxn, withoutUndefined } from "./reconcile.ts";
import type { JxnReading } from "./reconcile.ts";
import { down, scalar, writeElement, writeName, writeValue } from "./serialize.ts";

export { isClassFilePath, isClassJxnPath } from "../document-scripts.ts";

/** The node that makes a `.jxn` file a class's. */
const CLASS_NODE = "class";

/** The node a class's own module is written as. */
const SCRIPT_NODE = "script";

/** The member a class's own module is kept in, as a document keeps its own. */
const MODULE_MEMBER = "children";

/** Read the `class` node: the file's kind, and the class's title. */
function readClassNode(reader: Reader, node: Node, def: JsonObject): void {
  if (annotationOf(reader, node) !== null) {
    throw failure(reader, node, `"class" names the file's kind, and takes no annotation`);
  }
  const values = positionals(reader, node);
  if (values.length !== 1 || properties(node).length > 0 || childrenOf(node).length > 0) {
    throw failure(reader, node, `"class" holds one value, the class's title, and nothing else`);
  }
  const [title] = values;
  if (!isString(title) || title === "") {
    throw failure(reader, node, `A class's title is a name, as a $prototype spells it`);
  }
  setKey(def, "title", title, reader, node);
  mark(reader, "/title", node);
}

/** Read the class's own module, a `script type=module`. */
function readScript(reader: Reader, node: Node, scripts: JsonValue[]): void {
  const element = readElement(reader, node, `/${MODULE_MEMBER}/${scripts.length}`);
  if (!isModuleScript(element)) {
    throw failure(
      reader,
      node,
      `A class file's script is its own module: script type=module, with its text and no src`,
    );
  }
  if (scripts.length > 0) {
    throw failure(reader, node, "A class has one module, and this is a second script");
  }
  scripts.push(element);
}

/** Read a whole class file, as the JSON object it is. */
function readClassObject(reader: Reader): JsonObject {
  if (classifyJxn(reader.text) !== "class") {
    throw new JxnError(
      `A class file declares itself: its first node, after any $ metadata, is class "<Title>"`,
    );
  }
  const source = parseSource(reader.text);
  const def: JsonObject = { $prototype: "Class" };
  const scripts: JsonValue[] = [];
  let scriptNode: Node | null = null;
  let declared = false;
  for (const node of source.nodes) {
    const name = node.getName();
    if (name === CLASS_NODE) {
      if (declared) {
        throw failure(reader, node, `"class" is written twice, and a file declares one class`);
      }
      readClassNode(reader, node, def);
      declared = true;
    } else if (name === SCRIPT_NODE && node.getTag() === null) {
      readScript(reader, node, scripts);
      scriptNode = node;
    } else if (name === "$prototype" || name === MODULE_MEMBER) {
      throw failure(
        reader,
        node,
        name === "$prototype"
          ? `A class file is a class by its "class" node, and writes no $prototype`
          : `A class keeps its own module in a script node, not in "children"`,
      );
    } else {
      setKey(def, name, readValue(reader, node, `/${token(name)}`), reader, node);
    }
  }
  if (scriptNode !== null) {
    setKey(def, MODULE_MEMBER, scripts, reader, scriptNode);
  }
  return normalizeObject(def);
}

/** Read a whole class file. */
function readClass(reader: Reader): JxClassDef {
  /* SAFETY: `$prototype` is "Class" and `title` is a string, the two members JxClassDef requires;
     member-level checking is the class schema's job, as it is for a `.class.json` file. */
  return readClassObject(reader) as JxClassDef;
}

/**
 * Read a `.class.jxn` file as the JSON object it is, for a reader that takes any `.jxn` file.
 *
 * @param text - The file.
 * @param path - Its path, when an error should name it.
 * @throws {JxnError} When it is not one, naming the line and column where it can.
 */
export function parseClassObject(text: string, path?: string): JsonObject {
  try {
    return readClassObject({ spans: null, text });
  } catch (error) {
    throw path !== undefined && error instanceof JxnError ? error.inFile(path) : error;
  }
}

/**
 * Read a `.class.jxn` file.
 *
 * @param text - The file.
 * @param path - Its path, when an error should name it.
 * @returns The same class descriptor its `.class.json` spelling reads to.
 * @throws {JxnError} When it is not one, naming the line and column where it can.
 */
export function parseClass(text: string, path?: string): JxClassDef {
  try {
    return readClass({ spans: null, text });
  } catch (error) {
    throw path !== undefined && error instanceof JxnError ? error.inFile(path) : error;
  }
}

/**
 * Read a `.class.jxn` file, and where in the file each part of it came from.
 *
 * @param text - The file.
 * @throws {JxnError} When it is not one.
 */
export function parseClassWithSpans(text: string) {
  const spans = new Map<string, JxnSpan>();
  return { def: readClass({ spans, text }), spans };
}

/**
 * Read a `.class.jxn` file as the JSON object it is, and where the single tokens a type checker
 * reads were written, which is how its module's lines map back to the file (spec.md §23.3).
 *
 * @param text - The file.
 * @throws {JxnError} When it is not one.
 */
export function parseClassWithTokens(text: string) {
  const tokens: JxnTokens = { names: new Map(), values: new Map() };
  return { def: readClassObject({ spans: null, text, tokens }), tokens };
}

/** The module scripts a class keeps in `children`, refusing anything else there. */
function moduleScriptsOf(value: JsonValue | undefined): JsonObject[] {
  if (value === undefined) {
    return [];
  }
  const scripts = (Array.isArray(value) ? value : [value]).filter(
    (child) => isModuleScript(child) && isJsonObject(child),
  );
  if (scripts.length !== (Array.isArray(value) ? value.length : 1) || scripts.length > 1) {
    throw new JxnError(
      `/${MODULE_MEMBER}: a class's children are its one own module, a script type=module`,
    );
  }
  return scripts;
}

/** A class file in its canonical form. */
function writeCanonical(def: JxClassDef): string {
  if (!isJsonObject(def)) {
    throw new JxnError("A class descriptor is an object");
  }
  const source: JsonObject = def;
  const { title } = source;
  if (!isString(title) || title === "") {
    throw new JxnError("/title: a class file declares its class by its title, and this has none");
  }
  const header = ["/- kdl-version 2"];
  const members: string[][] = [];
  for (const [key, value] of Object.entries(source)) {
    if (key === "title" || key === "$prototype" || key === MODULE_MEMBER) {
      continue;
    }
    const where = down("", key);
    const spelled = key.startsWith("$") ? scalar(value, "", where) : null;
    // Short metadata such as `$schema` stays above the declaration, where a document has it.
    if (spelled !== null && !spelled.includes("\n")) {
      header.push(`${writeName(key, where)} ${spelled}`);
    } else {
      members.push(writeValue(key, value, "", where));
    }
  }
  header.push(`${CLASS_NODE} ${scalar(title, "", "/title")}`);
  const scripts = moduleScriptsOf(source[MODULE_MEMBER]).map((script, index) =>
    writeElement(script, "", `/${MODULE_MEMBER}/${index}`),
  );
  // One-line members (a description, a block of named values) sit together; a block stands apart.
  const body: string[][] = [];
  let grouping = false;
  for (const lines of members) {
    const last = body.at(-1);
    if (lines.length === 1 && grouping && last !== undefined) {
      last.push(...lines);
    } else {
      body.push([...lines]);
    }
    grouping = lines.length === 1;
  }
  body.push(...scripts);
  return `${[header, ...body].map((lines) => lines.join("\n")).join("\n\n")}\n`;
}

/**
 * Read a class file in either spelling, by its path: `.class.jxn` as Jx Notation, anything else as
 * JSON.
 *
 * @param text - The file.
 * @param path - Its path, which decides the spelling and names it in any error.
 * @throws {Error} When it does not read: a `JxnError`, with a line and column, for a `.class.jxn`.
 */
export function parseClassFile(text: string, path: string): JxClassDef {
  return isClassJxnPath(path) ? parseClass(text, path) : parseClassDef(text, path);
}

/** Read a file the way {@link reconcileJxn} wants to be told about it. */
function readForReconcile(text: string): JxnReading {
  const { def, spans } = parseClassWithSpans(text);
  return { document: isJsonObject(def) ? def : null, spans };
}

/**
 * Write a class descriptor as a `.class.jxn` file.
 *
 * @param def - The descriptor, as either spelling reads.
 * @param previous - The file it is replacing. Everything that still means the same keeps its exact
 *   text, comments and blank lines included. Without one, the whole file is canonical.
 * @throws {JxnError} When it holds what Jx Notation cannot spell, naming the JSON Pointer.
 */
export function serializeClass(def: JxClassDef, previous?: string): string {
  // SAFETY: only keys JSON would not write are removed, so it is the same descriptor.
  const held = withoutUndefined(def as JsonValue) as JxClassDef;
  const canonical = writeCanonical(held);
  assertReadsBack(canonical, readForReconcile);
  return previous === undefined ? canonical : reconcileJxn(previous, canonical, readForReconcile);
}
