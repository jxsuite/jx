/**
 * External `$switch` cases in a site build (spec.md §14.1).
 *
 * An interpreter fetches an external `{ "$ref" }` case when its key first becomes active. A built
 * page ships no runtime to fetch a document, so the site build compiles each referenced file to an
 * element module of its own and rewrites the case, in memory and before any merge or compile, to an
 * instance of that element (`lowerExternalCases`). Both targets then render it like any other case,
 * and load its module through the one helper `caseLoaderSource()` (`shared.ts`).
 *
 * Everything here is pure: the build supplies the files it accepted, and this module only names
 * them, finds the references and rewrites a copy.
 *
 * @docs framework/concepts/switching
 */

import { createHash } from "node:crypto";
import { relative, resolve } from "node:path";
import { isJsonObject, isRef } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue, JxDocument } from "@jxsuite/schema/types";

/**
 * The custom-element name an external case compiles to: `jx-case-<slug>-<hash>`. The slug is the
 * file's basename, lowercased, with each run outside `[a-z0-9]` collapsed to `-` (`doc` when
 * nothing is left), and the hash is the first 8 hex digits of the SHA-256 of the file's
 * `/`-separated project-relative path. A valid custom-element name, stable across builds, distinct
 * for two `home.json` in different directories, and readable in a diagnostic.
 *
 * @param {string} projectRoot - The project root the path is made relative to
 * @param {string} casePath - Absolute path of the case document
 * @returns {string}
 */
export function caseTagName(projectRoot: string, casePath: string): string {
  const rel = relative(projectRoot, casePath).replaceAll("\\", "/");
  const base = rel.slice(rel.lastIndexOf("/") + 1).replace(/\.[^.]*$/u, "");
  const slug =
    base
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-+|-+$/gu, "") || "doc";
  const hash = createHash("sha256").update(rel, "utf8").digest("hex").slice(0, 8);
  return `jx-case-${slug}-${hash}`;
}

/** Visit one node of a document tree and everything a `$switch` case can reach below it. */
function walkNode(node: JsonValue | JxDocument | undefined, visit: (cases: JsonObject) => void) {
  if (Array.isArray(node)) {
    for (const child of node) {
      walkNode(child, visit);
    }
    return;
  }
  if (!isJsonObject(node)) {
    return;
  }
  const { cases } = node;
  if (isJsonObject(cases) && node.$switch !== undefined) {
    visit(cases);
  }
  walkNode(node.children, visit);
  // A repeater's row template.
  walkNode(node.map, visit);
}

/**
 * Call `visit(key, ref)` for each external `{ "$ref" }` case a document reaches: through `children`
 * (array items, and a mapped array's `map`) and through every `$switch` node's `cases`, recursing
 * into an inline case. It does not enter `state`, `$defs` or `$props`.
 *
 * @param {JxDocument} doc
 * @param {(key: string, ref: string) => void} visit
 */
export function forEachExternalCase(
  doc: JxDocument,
  visit: (key: string, ref: string) => void,
): void {
  const walkCases = (cases: JsonObject): void => {
    for (const [key, caseDef] of Object.entries(cases)) {
      if (isRef(caseDef)) {
        visit(key, caseDef.$ref);
      } else {
        walkNode(caseDef, walkCases);
      }
    }
  };
  walkNode(doc, walkCases);
}

/**
 * A copy of `doc` in which each external case whose resolved path has a tag becomes `{ "tagName":
 * <tag> }` and each other external case is deleted. The input is never mutated: one parsed document
 * feeds the component set, the CSS and the compile. A document with no external case is returned as
 * it is.
 *
 * @param {JxDocument} doc
 * @param {string} docDir - Directory the document's references are relative to
 * @param {(absPath: string) => string | undefined} tagFor - The tag the build compiled a path to
 * @returns {JxDocument}
 */
export function lowerExternalCases(
  doc: JxDocument,
  docDir: string,
  tagFor: (absPath: string) => string | undefined,
): JxDocument {
  const refs: string[] = [];
  forEachExternalCase(doc, (_key, ref) => {
    refs.push(ref);
  });
  if (refs.length === 0) {
    return doc;
  }
  const copy = structuredClone(doc);
  const lowerCases = (cases: JsonObject): void => {
    for (const [key, caseDef] of Object.entries(cases)) {
      if (isRef(caseDef)) {
        const tag = tagFor(resolve(docDir, caseDef.$ref));
        if (tag === undefined) {
          delete cases[key];
        } else {
          cases[key] = { tagName: tag };
        }
      } else {
        walkNode(caseDef, lowerCases);
      }
    }
  };
  walkNode(copy, lowerCases);
  return copy;
}

/**
 * The element document a case compiles as: a host `{ tagName, $shadow: false, display: contents }`
 * holding the case document's root as its one child. The document-level keys (`state`, `$defs`,
 * `imports`, `$elements`, `$media`, `$id`) move to the host; the root is the document minus those
 * keys and `$schema`, `$head` and `$layout`.
 *
 * @param {JxDocument} doc
 * @param {string} tagName
 * @returns {JxDocument}
 */
export function wrapCaseDocument(doc: JxDocument, tagName: string): JxDocument {
  const root = { ...doc };
  delete root.state;
  delete root.$defs;
  delete root.imports;
  delete root.$elements;
  delete root.$media;
  delete root.$id;
  delete root.$schema;
  delete root.$head;
  delete root.$layout;
  const host: JxDocument = {
    $shadow: false,
    children: [root],
    style: { display: "contents" },
    tagName,
  };
  if (doc.state !== undefined) {
    host.state = doc.state;
  }
  if (doc.$defs !== undefined) {
    host.$defs = doc.$defs;
  }
  if (doc.imports !== undefined) {
    host.imports = doc.imports;
  }
  if (doc.$elements !== undefined) {
    host.$elements = doc.$elements;
  }
  if (doc.$media !== undefined) {
    host.$media = doc.$media;
  }
  if (doc.$id !== undefined) {
    host.$id = doc.$id;
  }
  return host;
}
