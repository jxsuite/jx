/**
 * Server-entries.ts — where the site worker's `timing: "server"` entries come from.
 *
 * Every document that can declare a server entry is read as written: the page, each layout in its
 * chain, `project.json`'s `state` (which every page inherits) and every compiled component
 * (compiler.md §6.3, site-architecture.md §14.1.1). The merged page cannot stand in for them,
 * because layout resolution merges state and splices children, and after that nothing records which
 * file a relative `$src` was written against.
 *
 * A relative `$src` (`./`, `../`) resolves against the directory of the document that declares it,
 * and the worker receives it as a `./` path from the project root, because the worker bundle
 * resolves every import from there (compiler.md §12). Any other specifier, a package export most
 * often, is kept as written and resolves from the root unchanged.
 *
 * A server `Request` (spec.md §11.3) is collected too, served at `/_jx/server/<state key>` and
 * carrying its definition, which the worker inlines: it has no module to import.
 *
 * Each entry is served at `/_jx/server/<export>`, so an export name is one function across the
 * whole site. One module that several documents declare is one route; two different modules
 * exporting one name cannot both be served, and a page calling the one left out would silently
 * receive the other's answer, so that is an error rather than a choice made for the author.
 *
 * @docs framework/site/deployment
 */

import { dirname, relative, resolve, sep } from "node:path";
import { collectServerEntries } from "../shared.ts";
import { isJsonObject } from "@jxsuite/schema/guards";
import { isRunnableServerRequest, serverRequestProblems } from "./server-request.ts";
import type { SiteServerEntry } from "./server-request.ts";
import type { JxElement, JxServerRequestDef } from "@jxsuite/schema/types";

/** One `timing: "server"` entry as one document declares it, before deduplication. */
export interface ServerEntryRecord {
  /** The `$export`: the name the worker imports and the route it registers it under. */
  exportName: string;
  /** The specifier the worker imports, resolvable from the project root. */
  src: string;
  /** The declaring document, project-relative with `/` separators (`layouts/base.json`). */
  declaredIn: string;
  /** The entry's key, `<declaredIn>#/state/<name>`, which the worker publishes it under. */
  stateKey: string;
  /** A server `Request`'s definition; its `src` is empty, and its export name is its state key. */
  request?: JxServerRequestDef;
}

/** What {@link dedupeServerEntries} hands the site worker: its routes, and a message for each clash. */
export interface DedupedServerEntries {
  /** One entry per export name, the routes `compileSiteServer` serves. */
  entries: SiteServerEntry[];
  /** One message per export name that two or more different modules claim. */
  errors: string[];
}

/** `path` relative to the project root, with `/` separators whatever the platform's own. */
function projectRelative(path: string, projectRoot: string): string {
  return relative(projectRoot, path).split(sep).join("/");
}

/**
 * The specifier the worker imports for a `$src` written in a document under `docDir`.
 *
 * A `./` or `../` path is resolved against `docDir` and returned as a `./` path from the project
 * root, in POSIX form so the generated import is valid on every platform. Anything else is returned
 * as written.
 */
export function resolveServerSrc(src: string, docDir: string, projectRoot: string): string {
  if (!src.startsWith("./") && !src.startsWith("../")) {
    return src;
  }
  return `./${projectRelative(resolve(docDir, src), projectRoot)}`;
}

/**
 * Every server entry one document declares, in document order, each `src` resolved against the
 * document's own directory and each record naming the document.
 */
export function documentServerEntries(
  doc: JxElement,
  docPath: string,
  projectRoot: string,
): ServerEntryRecord[] {
  const docDir = dirname(docPath);
  const declaredIn = projectRelative(docPath, projectRoot);
  return collectServerEntries(doc).map((entry) => {
    const stateKey = `${declaredIn}#/state/${entry.key}`;
    return entry.request
      ? { declaredIn, exportName: entry.exportName, request: entry.request, src: "", stateKey }
      : {
          declaredIn,
          exportName: entry.exportName,
          src: resolveServerSrc(entry.src, docDir, projectRoot),
          stateKey,
        };
  });
}

/**
 * One entry per export name, the list the site worker serves, plus one error per export name that
 * two or more different modules claim.
 *
 * Export names keep the order they were first seen in. A name declared by several documents for the
 * same module is one entry and no message. A name two modules claim keeps the first module, so the
 * worker can still be written, and its error names every module with the first document that
 * declared it.
 */
export function dedupeServerEntries(records: readonly ServerEntryRecord[]): DedupedServerEntries {
  /* Export name → each distinct claim → the first record making it. A module claims by its
     specifier; a server `Request` by its definition, so one copied into two documents unchanged is
     one route, and two that differ are the clash two modules are. */
  const claims = new Map<
    string,
    { first: ServerEntryRecord; by: Map<string, ServerEntryRecord>; stateKeys: Set<string> }
  >();
  const claimOf = (record: ServerEntryRecord) =>
    record.request ? `request:${JSON.stringify(record.request)}` : record.src;
  for (const record of records) {
    const claim = claimOf(record);
    const held = claims.get(record.exportName);
    if (held === undefined) {
      claims.set(record.exportName, {
        by: new Map([[claim, record]]),
        first: record,
        stateKeys: new Set([record.stateKey]),
      });
    } else {
      if (!held.by.has(claim)) {
        held.by.set(claim, record);
      }
      // Every entry the served module answers for is published under its own key.
      if (claim === claimOf(held.first)) {
        held.stateKeys.add(record.stateKey);
      }
    }
  }

  const entries: SiteServerEntry[] = [];
  const errors: string[] = [];
  for (const [exportName, { first, by, stateKeys: keys }] of claims) {
    const stateKeys = [...keys];
    const claimed = [...by.values()];
    if (first.request) {
      const { request } = first;
      if (
        isJsonObject(request) &&
        isRunnableServerRequest(request) &&
        ROUTE_NAME.test(exportName)
      ) {
        entries.push({ exportName, request, src: "", stateKeys });
      } else {
        errors.push(...requestErrors(exportName, request, first.declaredIn));
      }
    } else {
      entries.push({ exportName, src: first.src, stateKeys });
    }
    if (claimed.length > 1) {
      const named = claimed.map(
        ({ src, declaredIn, request }) =>
          `${request ? "a server Request" : src} (declared in ${declaredIn})`,
      );
      errors.push(
        `Server function "${exportName}" is claimed by ${claimed.length} different entries: ` +
          `${named.join(", ")}. The site worker serves one function per export name, at ` +
          `/_jx/server/${exportName}, so a call meant for any but the first would get the first's ` +
          `answer. Rename all but one: the export and the $export that names it, or the state key ` +
          `of a server Request.`,
      );
    }
  }
  return { entries, errors };
}

/** A state key the worker can route and name: a JavaScript identifier. */
const ROUTE_NAME = /^[A-Za-z_$][\w$]*$/;

/** Why a server `Request` cannot be served, each naming the entry and where it is declared. */
function requestErrors(name: string, request: JxServerRequestDef, declaredIn: string): string[] {
  const where = `Server Request "${name}" (declared in ${declaredIn})`;
  const problems = isJsonObject(request) ? serverRequestProblems(request) : [];
  if (!ROUTE_NAME.test(name)) {
    problems.unshift("its state key must be an identifier, because it names the route");
  }
  return problems.map((problem) => `${where}: ${problem}.`);
}
