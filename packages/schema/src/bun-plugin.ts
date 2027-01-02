/**
 * Lets Bun import a `.jxn` file, in a process (a test, a script) and in a bundle. There are two
 * things in one to import, and the specifier says which (spec.md §23.2):
 *
 * - `./counter.jxn` is the **module** the document carries: its client script, or a class file's
 *   one module. `./index.jxn?server` is a document's server module, for a test only.
 * - `./counter.jxn?document` is the **document**: its default export is the same object a JSON
 *   module import of the `.json` spelling gives, without its module scripts. A host that ships
 *   documents inside its own bundle imports them this way (embedding.md §6), and the code of one
 *   that has a script by importing the file itself.
 *
 * Importing this file registers the plugin in the process. A project names it in `bunfig.toml`:
 *
 *     [test];
 *     preload = ["@jxsuite/schema/bun-plugin"];
 *
 * A bundle takes {@link documentScriptsPlugin} in its `plugins`. `@jxsuite/compiler/bun-plugin` is
 * this same module under the name a project with the compiler installed already has.
 *
 * It lives here and not in the compiler because the UI kit and Studio import their documents
 * through it, and neither may depend on the compiler.
 *
 * A module's own relative imports resolve from the document's directory, because the module is
 * loaded at the document's path.
 *
 * @docs framework/concepts/functions
 */

import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BunPlugin } from "bun";
import type { JxClassDef, JxDocument, ProjectConfig } from "../types.ts";
import {
  assertModuleScripts,
  classModuleSide,
  isClassJxnPath,
  moduleScripts,
  withoutModuleScripts,
} from "./document-scripts.ts";
import type { ScriptSide } from "./document-scripts.ts";
import { classifyJxn } from "./jxn/classify.ts";
import { parseNativeDocument } from "./jxn/document.ts";
import { parseProject } from "./jxn/project.ts";

/** What an import of a document's server module ends with. */
const SERVER_QUERY = "?server";

/** What an import of the document itself ends with. */
const DOCUMENT_QUERY = "?document";

/** Matches an import of a `.jxn` file's module, with or without the server query. */
const JXN_MODULE = /\.jxn(?:\?server)?$/;

/** Matches an import of a `.jxn` document as a document. */
const JXN_DOCUMENT = /\.jxn\?document$/;

/**
 * The text of one of a document's modules.
 *
 * @param modulePath - The document's absolute path, ending in `?server` for its server module.
 * @throws {Error} When the document carries no module for that side.
 */
export function documentModuleText(modulePath: string): string {
  const query = modulePath.endsWith(SERVER_QUERY);
  const documentPath = query ? modulePath.slice(0, -SERVER_QUERY.length) : modulePath;
  const doc = parseNativeDocument(readFileSync(documentPath, "utf8"), documentPath);
  /* A class file has one module, which is what importing it means whichever side it is written
     for (spec.md §22.7): a server-timed one never reaches a browser, and a test is not one. */
  const side: ScriptSide = isClassJxnPath(documentPath)
    ? (classModuleSide(doc) ?? "client")
    : query
      ? "server"
      : "client";
  const text = moduleScripts(doc)[side];
  if (text === undefined) {
    throw new Error(`${documentPath} has no ${side} script, so there is nothing to import from it`);
  }
  return text;
}

/**
 * The document an import ending in `?document` gives.
 *
 * Its module scripts are left out. Their text is code the host bundles by importing the file, and
 * keeping it here would ship every script twice, the second time as TypeScript nothing runs.
 *
 * A project file (spec.md §22.5) is imported the same way, and gives the project's settings; a
 * class file (§22.7) gives its descriptor.
 *
 * @param importPath - The file's absolute path, ending in `?document`.
 * @throws {Error} When the file does not read, or a module script is misplaced or a second one.
 */
export function importedDocument(importPath: string): JxClassDef | JxDocument | ProjectConfig {
  const documentPath = importPath.slice(0, -DOCUMENT_QUERY.length);
  const text = readFileSync(documentPath, "utf8");
  if (classifyJxn(text) === "project") {
    return parseProject(text, documentPath);
  }
  const doc = parseNativeDocument(text, documentPath);
  assertModuleScripts(doc, documentPath);
  return withoutModuleScripts(doc);
}

/** The plugin itself, for a bundle, or a process that would rather register it than preload this. */
export const documentScriptsPlugin: BunPlugin = {
  name: "jx-document-scripts",
  setup: (build) => {
    /* The bundler looks for a file of the whole name, query and all, so it has to be told which file
       the query is about. The process's own loader strips a query itself. */
    build.onResolve({ filter: JXN_DOCUMENT }, ({ importer, path }) => {
      const file = path.slice(0, -DOCUMENT_QUERY.length);
      return { path: `${Bun.resolveSync(file, dirname(importer))}${DOCUMENT_QUERY}` };
    });
    build.onLoad({ filter: JXN_DOCUMENT }, ({ path }) => ({
      contents: `export default ${JSON.stringify(importedDocument(path))};\n`,
      loader: "js",
    }));
    build.onLoad({ filter: JXN_MODULE }, ({ path }) => ({
      contents: documentModuleText(path),
      loader: "ts",
    }));
  },
};

void Bun.plugin(documentScriptsPlugin);
