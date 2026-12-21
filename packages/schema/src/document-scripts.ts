/**
 * A document's own modules (spec.md §23.2): which `script` elements they are, how a `$src` names
 * them, and how that name is given the document it belongs to.
 *
 * A document carries its client and server modules as **module scripts**: `script` elements with
 * `type="module"`, no `src`, and the module's TypeScript as their `textContent`, written as
 * children of the document's root element. `timing: "server"` on one makes it the server module.
 * The build and every host consume a module script; none is ever drawn as an element. Every other
 * `script` element is a literal element, emitted as written.
 *
 * An entry names a module with `$src: "#client"`, `$src: "#server"`, or `$src: "#<id>"` for a
 * module script carrying that `id`. Those strings say nothing about WHICH document, and everything
 * downstream keys a module on the specifier it was spelled with: the interpreter's module cache,
 * the build's bundle table, the site worker's one-route-per-export rule. A page and its layout each
 * naming `#client` would be one module to all of them.
 *
 * So a document is **qualified** once, as it is read and before anything merges it with another:
 * `#client` becomes `jx-script:<path>#client`, where `<path>` is the document's own address. After
 * that a page's module and its layout's are different strings, and nothing downstream needs to know
 * that document scripts exist.
 *
 * Pure string and tree work, with no node imports, so every host can use it.
 *
 * @docs framework/concepts/functions
 */

import { isJsonObject, isString } from "./guards";
import type {
  JsonValue,
  JxDocument,
  JxDocumentScripts,
  JxDocumentValue,
  JxElement,
} from "../types";

export type { JxDocumentScripts } from "../types";

/** The two modules a document may carry: one the browser runs, one the server runs. */
export type ScriptSide = "client" | "server";

// ─── Script elements ────────────────────────────────────────────────────────────

/**
 * The MIME type essences HTML reads as a JavaScript MIME type: a `script` with one of these as its
 * `type` is a classic script (HTML §4.12.1, "JavaScript MIME type essence match").
 */
const JAVASCRIPT_MIME_TYPES: ReadonlySet<string> = new Set([
  "application/ecmascript",
  "application/javascript",
  "application/x-ecmascript",
  "application/x-javascript",
  "text/ecmascript",
  "text/javascript",
  "text/javascript1.0",
  "text/javascript1.1",
  "text/javascript1.2",
  "text/javascript1.3",
  "text/javascript1.4",
  "text/javascript1.5",
  "text/jscript",
  "text/livescript",
  "text/x-ecmascript",
  "text/x-javascript",
]);

/** A node's `type` attribute, trimmed and lowercased, or `""` when it has none. */
function scriptType(node: JxElement): string {
  const type = node.attributes?.type;
  return isString(type) ? type.trim().toLowerCase() : "";
}

/** True for an element whose tag is `script`. */
function isScriptTag(node: unknown): node is JxElement {
  return isJsonObject(node) && node.tagName === "script";
}

/**
 * True for a `script` element whose text runs: a classic script (no `type`, an empty one, or a
 * JavaScript MIME type) or a module script (`type="module"`), as HTML classifies them. Its
 * `textContent` is code, and code is never a template (spec.md §23.2): a `${` in it is
 * JavaScript's, not a binding. Any other `type` (`application/ld+json`, `importmap`) is a data
 * block, whose text is data and may be a template like any other.
 *
 * @param node - Any node.
 */
export function isRunnableScript(node: unknown): node is JxElement {
  if (!isScriptTag(node)) {
    return false;
  }
  const type = scriptType(node);
  return type === "" || type === "module" || JAVASCRIPT_MIME_TYPES.has(type);
}

/**
 * True for a module script a document carries as one of its own modules: a `script` with
 * `type="module"`, no `src` attribute, and its module text as its `textContent`, a string, or none
 * for an empty module (as HTML runs an empty inline module script). Where it may stand (a child of
 * the root element) is {@link moduleScriptProblems}'s to say.
 *
 * @param node - Any node.
 */
export function isModuleScript(node: unknown): node is JxElement {
  return (
    isScriptTag(node) &&
    scriptType(node) === "module" &&
    node.attributes?.src === undefined &&
    (node.textContent === undefined || isString(node.textContent))
  );
}

/** The side a module script is: `timing: "server"` makes it the server module. */
export function moduleScriptSide(node: JxElement): ScriptSide {
  return node.timing === "server" ? "server" : "client";
}

/** The root element's children, when they are a plain list: the only place a module script stands. */
function rootChildren(doc: JxDocument | JxElement): readonly unknown[] {
  return Array.isArray(doc.children) ? doc.children : [];
}

/**
 * The index in the root's `children` of the module script for one side, or -1. The first one wins
 * when a document has two, which {@link moduleScriptProblems} reports.
 *
 * @param doc - The document.
 * @param side - Which module.
 */
export function moduleScriptIndex(doc: JxDocument | JxElement, side: ScriptSide): number {
  return rootChildren(doc).findIndex(
    (child) => isModuleScript(child) && moduleScriptSide(child) === side,
  );
}

/**
 * A document's own modules, read from its module scripts: the text of each side it carries.
 *
 * @param doc - The document as read.
 */
export function moduleScripts(doc: JxDocument | JxElement): JxDocumentScripts {
  const scripts: JxDocumentScripts = {};
  for (const child of rootChildren(doc)) {
    if (isModuleScript(child)) {
      const side = moduleScriptSide(child);
      // SAFETY: `isModuleScript` checked that `textContent` is a string or absent.
      scripts[side] ??= (child.textContent as string | undefined) ?? "";
    }
  }
  return scripts;
}

/** True when a document carries a module of its own, on either side. */
export function hasModuleScripts(doc: JxDocument | JxElement): boolean {
  return rootChildren(doc).some((child) => isModuleScript(child));
}

/**
 * The element a document carries one side's module as: `script type=module`, with `timing:
 * "server"` for the server module.
 *
 * @param side - Which module.
 * @param text - The module's TypeScript.
 */
export function moduleScriptElement(side: ScriptSide, text: string): JxElement {
  const element: JxElement = {
    attributes: { type: "module" },
    tagName: "script",
    textContent: text,
  };
  if (side === "server") {
    element.timing = "server";
  }
  return element;
}

/**
 * A document without the module scripts `drop` selects. The document given is not changed, and one
 * with nothing to drop is returned as it is.
 */
function withoutScripts<T extends JxDocument | JxElement>(
  doc: T,
  drop: (script: JxElement) => boolean,
): T {
  const children = rootChildren(doc);
  const kept = children.filter((child) => !(isModuleScript(child) && drop(child)));
  if (kept.length === children.length) {
    return doc;
  }
  /* SAFETY: `kept` is the root's own list with some elements removed, so the document keeps its
     kind. */
  return { ...doc, children: kept } as T;
}

/**
 * A document as a browser may have it: without its server module. The module is called over the
 * network and never imported by a page, so its text is nothing a reader should be sent. The client
 * module script stays: it is what says the document has a module of its own.
 *
 * @param doc - The document as read.
 */
export function withoutServerScript<T extends JxDocument | JxElement>(doc: T): T {
  return withoutScripts(doc, (script) => moduleScriptSide(script) === "server");
}

/**
 * A document without any of its module scripts: the tree a renderer draws and a compiler emits,
 * since a module script is consumed and never an element of the page.
 *
 * @param doc - The document, qualified first when its entries name its modules.
 */
export function withoutModuleScripts<T extends JxDocument | JxElement>(doc: T): T {
  return withoutScripts(doc, () => true);
}

/** One thing wrong with where or how often a document carries a module script. */
export interface ModuleScriptProblem {
  /** Where the module script is, in the segment vocabulary a document path uses. */
  path: (string | number)[];
  /** One sentence, in the author's language. */
  message: string;
}

/**
 * What is wrong with a document's module scripts (spec.md §23.2): a second module script for one
 * side, and a module script anywhere but among the root element's children. `jx validate` and the
 * build both refuse a document with one; Studio files each in Problems.
 *
 * @param doc - The document as read.
 */
export function moduleScriptProblems(doc: JxDocument | JxElement): ModuleScriptProblem[] {
  const problems: ModuleScriptProblem[] = [];
  const seen = new Set<ScriptSide>();
  for (const [index, child] of rootChildren(doc).entries()) {
    if (isModuleScript(child)) {
      const side = moduleScriptSide(child);
      if (seen.has(side)) {
        problems.push({
          message: `A document has one ${side} module script, and this is a second one`,
          path: ["children", index],
        });
      }
      seen.add(side);
    }
  }
  const misplaced = (path: (string | number)[]): void => {
    problems.push({
      message:
        "A module script is one of its document's own modules, and stands among the root " +
        "element's children. Move it there, or give it a src to load a module from a file",
      path,
    });
  };
  const visit = (value: JxDocumentValue | undefined, path: (string | number)[]): void => {
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        if (isModuleScript(item)) {
          misplaced([...path, index]);
        }
        visit(item, [...path, index]);
      }
      return;
    }
    if (!isJsonObject(value)) {
      return;
    }
    for (const [key, member] of Object.entries(value)) {
      // `$head` rows are literal head elements, and a `$defs` entry is a schema, not a node.
      if (key === "$head" || key === "$defs" || key === "state") {
        continue;
      }
      // The root's own children are its module scripts' place, so they are not misplaced there.
      if (path.length === 0 && key === "children" && Array.isArray(member)) {
        for (const [index, item] of member.entries()) {
          visit(item, ["children", index]);
        }
        continue;
      }
      if (isModuleScript(member)) {
        misplaced([...path, key]);
      }
      visit(member, [...path, key]);
    }
  };
  visit(doc, []);
  return problems;
}

/**
 * Refuse a document whose module scripts the build cannot read (spec.md §23.2), naming the first
 * problem and where it is.
 *
 * @param doc - The document as read.
 * @param where - What to call it in the message.
 * @throws {Error} For the first problem {@link moduleScriptProblems} finds.
 */
export function assertModuleScripts(doc: JxDocument | JxElement, where: string): void {
  const [problem] = moduleScriptProblems(doc);
  if (problem !== undefined) {
    throw new Error(`${where} at /${problem.path.join("/")}: ${problem.message}`);
  }
}

// ─── Naming a module ────────────────────────────────────────────────────────────

/** What a qualified script specifier starts with. */
export const SCRIPT_SPECIFIER_PREFIX = "jx-script:";

/** The authored `$src` of an entry naming its own document's client module. */
export const CLIENT_SCRIPT_REF = "#client";

/** The authored `$src` of an entry naming its own document's server module. */
export const SERVER_SCRIPT_REF = "#server";

/** A URL path naming a TypeScript module. */
const TYPESCRIPT_PATH = /\.[cm]?ts$/iu;

/**
 * True when a URL path names a TypeScript module: text a browser cannot import as written, which a
 * page's module loader erases first.
 *
 * @param pathname - A URL's path, without its query or fragment.
 */
export function isTypeScriptPath(pathname: string): boolean {
  return TYPESCRIPT_PATH.test(pathname);
}

/** A qualified specifier, read back: the document it names, and which of its modules. */
export interface ScriptSpecifier {
  /** The document's address, as it was qualified: `/`-separated and without a leading `./`. */
  path: string;
  side: ScriptSide;
}

/** The `id` of each of a document's module scripts that carries one, and the side it is. */
export type ModuleScriptIds = ReadonlyMap<string, ScriptSide>;

/**
 * The ids a document's module scripts carry, each with its side: what a `$src: "#<id>"` in that
 * document may name.
 *
 * @param doc - The document.
 */
export function moduleScriptIds(doc: JxDocument | JxElement): ModuleScriptIds {
  const ids = new Map<string, ScriptSide>();
  for (const child of rootChildren(doc)) {
    const id = isModuleScript(child) ? (child.attributes?.id ?? child.id) : undefined;
    if (isModuleScript(child) && isString(id) && id !== "" && !ids.has(id)) {
      ids.set(id, moduleScriptSide(child));
    }
  }
  return ids;
}

/**
 * The side an authored `$src` names when it names its own document's module, else `null`:
 * `#client`, `#server`, or `#<id>` for a module script in `ids` carrying that `id`.
 *
 * @param src - An entry's `$src`.
 * @param ids - The document's module script ids ({@link moduleScriptIds}); without them only the
 *   two fixed names are read.
 */
export function scriptRefSide(src: string, ids?: ModuleScriptIds): ScriptSide | null {
  if (src === CLIENT_SCRIPT_REF) {
    return "client";
  }
  if (src === SERVER_SCRIPT_REF) {
    return "server";
  }
  return (src.startsWith("#") && ids?.get(src.slice(1))) || null;
}

/** A document address in the one spelling a specifier uses: `/` separators, no leading `./`. */
function normalizedPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
}

/**
 * The specifier naming one of a document's modules: `jx-script:components/counter.jxn#client`.
 *
 * @param path - The document's address, project-relative in a project.
 * @param side - Which module.
 */
export function scriptSpecifier(path: string, side: ScriptSide): string {
  return `${SCRIPT_SPECIFIER_PREFIX}${normalizedPath(path)}#${side}`;
}

/** True when a `$src` is a qualified script specifier. */
export function isScriptSpecifier(src: string): boolean {
  return src.startsWith(SCRIPT_SPECIFIER_PREFIX);
}

/**
 * Read a qualified specifier back into the document it names and the side. `null` for anything
 * else, including a `jx-script:` specifier that names no document or neither side.
 */
export function parseScriptSpecifier(src: string): ScriptSpecifier | null {
  if (!isScriptSpecifier(src)) {
    return null;
  }
  const rest = src.slice(SCRIPT_SPECIFIER_PREFIX.length);
  const hash = rest.lastIndexOf("#");
  if (hash <= 0) {
    return null;
  }
  const side = rest.slice(hash + 1);
  if (side !== "client" && side !== "server") {
    return null;
  }
  return { path: rest.slice(0, hash), side };
}

/**
 * One value of a document with every `$src` naming its own document's module qualified. A value
 * with nothing to qualify is returned as it was given, so an untouched subtree is shared rather
 * than copied.
 */
function qualifiedValue(
  value: JxDocumentValue,
  path: string,
  ids: ModuleScriptIds,
): JxDocumentValue {
  if (Array.isArray(value)) {
    const items = value.map((item) => qualifiedValue(item, path, ids));
    /* SAFETY: `items` holds what `value` held, each member either itself or its qualified copy, so
       it is the same kind of array `value` was. */
    return items.some((item, index) => item !== value[index]) ? (items as JsonValue[]) : value;
  }
  if (!isJsonObject(value)) {
    return value;
  }
  let copy: Record<string, JxDocumentValue> | null = null;
  for (const [key, member] of Object.entries(value)) {
    let next: JxDocumentValue = member;
    if (key === "$src" && isString(member)) {
      const side = scriptRefSide(member, ids);
      next = side === null ? member : scriptSpecifier(path, side);
    } else {
      next = qualifiedValue(member, path, ids);
    }
    if (next !== member) {
      copy ??= { ...value };
      copy[key] = next;
    }
  }
  /* SAFETY: `copy` is `value` with some members replaced by their qualified copies, which are the
     same kinds of value, so it is the kind of object `value` was. */
  return copy === null ? value : (copy as JxDocumentValue);
}

/**
 * A document with every `$src` naming its own module (`#client`, `#server`, or `#<id>` of one of
 * its module scripts) naming THIS document: `jx-script:<path>#client`. Run once as a document is
 * read, before a layout merge or a project state merge, because after either nothing records which
 * file an entry was written in.
 *
 * The document given is not changed, and one with no such entry is returned as it is. The module
 * scripts themselves are left alone: they are the text the specifier names. Qualifying twice
 * changes nothing.
 *
 * @param doc - The document as read.
 * @param path - The document's address: project-relative in a project, with either separator.
 */
export function qualifyScripts<T extends JxDocument>(doc: T, path: string): T {
  /* SAFETY: `qualifiedValue` returns its argument or a copy of it with `$src` strings replaced, so
     a document goes in and the same kind of document comes out. */
  return qualifiedValue(doc, path, moduleScriptIds(doc)) as T;
}

// ─── A class's own module ────────────────────────────────────────────────────────

/**
 * The side of a class's own module (spec.md §22.7), or `null` when it carries none: `server` when
 * the script says `timing: "server"`, which keeps a server-only implementation (a mount, a provider
 * holding a secret) out of every browser, and `client` otherwise. A class keeps its own module in
 * `children`, exactly as a document does, so this is {@link moduleScriptSide} read off the one
 * module script there.
 *
 * @param def - The class descriptor, as either spelling reads.
 */
export function classModuleSide(def: ClassLike): ScriptSide | null {
  const { children } = def;
  const script = (Array.isArray(children) ? children : []).find((child) => isModuleScript(child));
  return isModuleScript(script) ? moduleScriptSide(script) : null;
}

/**
 * Whether a path names a class file in Jx Notation (spec.md §22.7).
 *
 * @param path - A file path or URL, in either separator.
 */
export function isClassJxnPath(path: string): boolean {
  return /\.class\.jxn(?:[?#]|$)/iu.test(path);
}

/**
 * Whether a path names a class file in either spelling: `.class.json` or `.class.jxn`.
 *
 * @param path - A file path or URL, in either separator.
 */
export function isClassFilePath(path: string): boolean {
  return /\.class\.(?:json|jxn)(?:[?#]|$)/iu.test(path);
}

/**
 * A class descriptor, as far as finding its implementation reads it: each member is checked before
 * it is used, so a `JxClassDef` and a `.class.json` file's `JsonObject` both qualify.
 */
export interface ClassLike {
  readonly $implementation?: unknown;
  readonly children?: unknown;
}

/** What implements a class: a module file beside it, or its own module. */
export type ClassImplementation =
  /** `$implementation`, as written: relative to the class file, or a bare specifier. */
  | { kind: "file"; ref: string }
  /** The class's own module, by the specifier every module loader reads it through. */
  | { kind: "own"; side: ScriptSide; specifier: string };

/**
 * What implements a class, or `null` for a self-contained one (its members' bodies are all it is).
 * `$implementation` wins when both are written, because it is the explicit one; otherwise a class
 * carrying its own module is implemented by it, named `jx-script:<classPath>#<side>`.
 *
 * @param def - The class descriptor.
 * @param classPath - The class file's address: a project path, an absolute path or a URL, which the
 *   module's own relative imports resolve beside.
 */
export function classImplementation(def: ClassLike, classPath: string): ClassImplementation | null {
  const { $implementation } = def;
  if (isString($implementation) && $implementation !== "") {
    return { kind: "file", ref: $implementation };
  }
  const side = classModuleSide(def);
  return side === null ? null : { kind: "own", side, specifier: scriptSpecifier(classPath, side) };
}

// ─── Advice ─────────────────────────────────────────────────────────────────────

/** The two things worth saying about how a document names its modules. */
export type ScriptAdviceRule = "relative-src" | "lazy-shares-script";

/**
 * One piece of advice about a `$src`. Advice, not a defect: the document is correct and runs as
 * written everywhere, so nothing that reports one may fail on it.
 */
export interface ScriptAdvice {
  rule: ScriptAdviceRule;
  /** The entry the `$src` is written on, in the segment vocabulary a document path uses. */
  path: (string | number)[];
  /** One sentence naming what was found, in the author's language. */
  message: string;
  /** What to do instead, and what happens when nothing is done. */
  detail: string;
}

/** Matches a `$src` naming a file beside its document: `./counter.js`, `../lib/format.ts`. */
const RELATIVE_SRC = /^\.{1,2}\//u;

/** Matches a `$src` naming a JSON document, which is a class schema and never a script (§12.2). */
const JSON_SRC = /\.json$/iu;

/**
 * True when a `$src` names a script file by a relative path: the one spelling a document's own
 * script can stand in for. An `npm:` package, a kit behaviour (`jx-ui:/…`), an absolute URL and a
 * `.class.json` schema have no other spelling, and `#client` is already the script.
 *
 * @param src - An entry's `$src`.
 */
export function isRelativeScriptSrc(src: string): boolean {
  return RELATIVE_SRC.test(src) && !JSON_SRC.test(src);
}

/** True when a `$src` names its document's client module, as authored or once qualified. */
function namesClientScript(src: string, ids: ModuleScriptIds): boolean {
  return scriptRefSide(src, ids) === "client" || parseScriptSpecifier(src)?.side === "client";
}

/** An entry carrying a `$src`, as the walk found it. */
interface SrcEntry {
  path: (string | number)[];
  src: string;
  lazy: boolean;
}

/** Every object in a document that carries a string `$src`, in document order. */
function srcEntries(
  value: JxDocumentValue,
  path: (string | number)[],
  found: SrcEntry[],
): SrcEntry[] {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      srcEntries(item, [...path, index], found);
    }
    return found;
  }
  if (!isJsonObject(value)) {
    return found;
  }
  if (isString(value.$src)) {
    found.push({ lazy: value.$lazy === true, path, src: value.$src });
  }
  for (const [key, member] of Object.entries(value)) {
    srcEntries(member, [...path, key], found);
  }
  return found;
}

/** What an entry is called in a sentence: its key, or `this entry` for one in a list. */
function entryName(path: (string | number)[]): string {
  const last = path.at(-1);
  return isString(last) ? `"${last}"` : "this entry";
}

/**
 * What there is to say about how a document names its modules (spec.md §23.2).
 *
 * - **`relative-src`**: an entry imports a file beside the document. A module only that document uses
 *   can be the document's own script, which makes the document one file. A `$lazy` entry is left
 *   alone: a module of its own is exactly what it needs.
 * - **`lazy-shares-script`**: a `$lazy` entry names the client script that another entry loads up
 *   front. A document has one client script, so the deferral defers nothing.
 *
 * `jx validate` and Studio's Problems both report from here, so the two say the same thing about
 * the same document.
 *
 * @param doc - The document as written, or as qualified: both spellings of `#client` are read.
 */
export function findScriptAdvice(doc: JxDocument | JxElement): ScriptAdvice[] {
  const entries = srcEntries(doc, [], []);
  const ids = moduleScriptIds(doc);
  const eagerClient = entries.some((entry) => !entry.lazy && namesClientScript(entry.src, ids));
  const advice: ScriptAdvice[] = [];
  for (const entry of entries) {
    const name = entryName(entry.path);
    if (!entry.lazy && isRelativeScriptSrc(entry.src)) {
      advice.push({
        detail:
          "A module only this document uses can be the document's own module script: move the " +
          'code into a `script type="module"` child of the root element (with `timing: "server"` ' +
          'for a `timing: "server"` entry) and name ' +
          'it with `$src: "#client"` or `$src: "#server"`. A module several documents import ' +
          "stays a file, and this one keeps working as it is.",
        message: `${name} imports ${entry.src}, which the document could carry as its own script`,
        path: entry.path,
        rule: "relative-src",
      });
    } else if (entry.lazy && eagerClient && namesClientScript(entry.src, ids)) {
      advice.push({
        detail:
          "A document has one client script, and another entry imports it as the page loads, " +
          "so `$lazy` defers nothing here. Move this export to a `$src` module of its own to " +
          "load it on its first call.",
        message: `${name} is $lazy, but the script it is in loads with the page`,
        path: entry.path,
        rule: "lazy-shares-script",
      });
    }
  }
  return advice;
}
