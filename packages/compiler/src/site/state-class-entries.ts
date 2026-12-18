/**
 * State-class-entries.ts — the state entries a mount serves (extensions.md §11.2).
 *
 * A `server` block may name `stateClasses`: the classes whose state entries its mount acts on, such
 * as an email connection and the messages sent through it. This collects every entry, in the
 * project file's `state` and in every page, layout and component, whose `$prototype` names one of
 * them, keyed `<document path>#/state/<name>`, so the worker and the dev server hand the mount the
 * same set. An entry is configuration, holding environment variable names, never a value.
 *
 * Every document is read as written, before layout merging, as the server entries are
 * (`server-entries.ts`), because a merged page no longer says which file an entry came from.
 *
 * @docs extending/extensions/server
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { isJsonObject, isNonNullObject, isString } from "@jxsuite/schema/guards";
import { isNativeDocumentPath } from "@jxsuite/schema/jxn";
import type { FormatEntry } from "@jxsuite/schema/format-registry";
import type { JsonObject, JxElement, JxMutableNode, ProjectConfig } from "@jxsuite/schema/types";
import { sectionOwnerActive } from "./project-sections.ts";
import { dedupeServerEntries, documentServerEntries } from "./server-entries.ts";
import type { SiteServerEntry } from "./server-request.ts";

/** Entries by key (`pages/contact.json#/state/sendLead`), each as its document writes it. */
export type StateClassEntries = Record<string, JsonObject>;

/** Reads one native document; the build's own reader, so `.jxn` and `.json` both read. */
export type StateDocumentReader = (path: string) => Promise<JxElement>;

/** The directories a project's documents live in, as the build reads them. */
const DOCUMENT_DIRS = ["pages", "layouts", "components"] as const;

/** Every native document under `dir`, depth first, in name order. */
function documentsUnder(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && isNativeDocumentPath(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !basename(path).endsWith(".schema.json"))
    .toSorted();
}

/** Each matching entry of one document tree, depth first, keyed under `docName`. */
function entriesOf(
  node: JxElement | JxMutableNode | string,
  docName: string,
  classes: ReadonlySet<string>,
  into: StateClassEntries,
): void {
  if (!isNonNullObject(node)) {
    return;
  }
  for (const [name, value] of Object.entries(node.state ?? {})) {
    if (isJsonObject(value) && isString(value.$prototype) && classes.has(value.$prototype)) {
      into[`${docName}#/state/${name}`] ??= value;
    }
  }
  for (const child of Array.isArray(node.children) ? node.children : []) {
    entriesOf(child, docName, classes, into);
  }
}

/**
 * Every state entry whose `$prototype` is one of `classes`: the project file's first, then each
 * document under `pages/`, `layouts/` and `components/` in path order. A document that cannot be
 * read is skipped here; the build reports it where it compiles it.
 *
 * @param {string} projectRoot
 * @param {ProjectConfig} config - The project file, already read
 * @param {string} projectFileName - Its name, which keys its entries (`project.json`)
 * @param {ReadonlySet<string>} classes - The class names every active `stateClasses` lists
 * @param {StateDocumentReader} read - How a document is read
 * @returns {Promise<StateClassEntries>}
 */
export async function collectStateClassEntries(
  projectRoot: string,
  config: ProjectConfig,
  projectFileName: string,
  classes: ReadonlySet<string>,
  read: StateDocumentReader,
): Promise<StateClassEntries> {
  const entries: StateClassEntries = {};
  if (classes.size === 0) {
    return entries;
  }
  entriesOf({ state: config.state ?? {}, tagName: "div" }, projectFileName, classes, entries);
  for (const dir of DOCUMENT_DIRS) {
    for (const path of documentsUnder(resolve(projectRoot, dir))) {
      const name = relative(projectRoot, path).split(sep).join("/");
      try {
        entriesOf(await read(path), name, classes, entries);
      } catch {
        // Unreadable here is unreadable to the build too, which names the file and the cause.
      }
    }
  }
  return entries;
}

/**
 * Every `timing: "server"` entry the project declares, one per export name as the site worker
 * serves them, each naming the state entries it serves: what a dev host publishes as actions, as
 * the worker does (extensions.md §11). A document that cannot be read is skipped, as above.
 *
 * @param {string} projectRoot
 * @param {ProjectConfig} config
 * @param {string} projectFileName - `project.json` or `project.jxn`
 * @param {StateDocumentReader} read
 * @returns {Promise<SiteServerEntry[]>}
 */
export async function collectProjectServerEntries(
  projectRoot: string,
  config: ProjectConfig,
  projectFileName: string,
  read: StateDocumentReader,
): Promise<SiteServerEntry[]> {
  const project: JxElement = { state: config.state ?? {}, tagName: "div" };
  const records = documentServerEntries(
    project,
    resolve(projectRoot, projectFileName),
    projectRoot,
  );
  for (const dir of DOCUMENT_DIRS) {
    for (const path of documentsUnder(resolve(projectRoot, dir))) {
      try {
        records.push(...documentServerEntries(await read(path), path, projectRoot));
      } catch {
        // Unreadable here is unreadable to the build too, which names the file and the cause.
      }
    }
  }
  return dedupeServerEntries(records).entries;
}

/**
 * The entries one mount serves: those whose `$prototype` its `stateClasses` lists.
 *
 * @param {StateClassEntries} entries - Every collected entry
 * @param {readonly string[]} stateClasses - The mount's own list
 * @returns {StateClassEntries}
 */
export function entriesFor(
  entries: StateClassEntries,
  stateClasses: readonly string[],
): StateClassEntries {
  return Object.fromEntries(
    Object.entries(entries).filter(
      ([, value]) => isString(value.$prototype) && stateClasses.includes(value.$prototype),
    ),
  );
}

/**
 * Every class name an active candidate mount lists in `stateClasses`: what the collector looks for.
 *
 * @param {readonly Pick<FormatEntry, "server">[]} mounts - The registry's server mounts
 * @returns {Set<string>}
 */
export function stateClassNames(mounts: readonly Pick<FormatEntry, "server">[]): Set<string> {
  return new Set(mounts.flatMap((entry) => entry.server?.stateClasses ?? []));
}

/**
 * Whether a server mount is active (extensions.md §8.4, §11.2). A mount listing `stateClasses` is
 * active when an entry of one of them exists, or when it owns a project section that is not empty;
 * any other mount is active as {@link sectionOwnerActive} says.
 *
 * @param {Pick<FormatEntry, "project" | "server">} entry - The mount's class
 * @param {ProjectConfig} config
 * @param {StateClassEntries} entries - Every collected entry
 * @returns {boolean}
 */
export function mountActive(
  entry: Pick<FormatEntry, "project" | "server">,
  config: ProjectConfig,
  entries: StateClassEntries,
): boolean {
  const classes = entry.server?.stateClasses ?? [];
  if (classes.length === 0) {
    return sectionOwnerActive(entry, config);
  }
  if (Object.keys(entriesFor(entries, classes)).length > 0) {
    return true;
  }
  return entry.project !== null && sectionOwnerActive(entry, config);
}

/**
 * A stamp of every document the collector reads: each path with its size and modification time. A
 * host that keeps collected entries compares it to know when to collect again.
 *
 * @param {string} projectRoot
 * @returns {string}
 */
export function documentsStamp(projectRoot: string): string {
  return DOCUMENT_DIRS.flatMap((dir) => documentsUnder(resolve(projectRoot, dir)))
    .map((path) => {
      const { mtimeMs, size } = statSync(path);
      return `${path}:${size}:${mtimeMs}`;
    })
    .join("\n");
}
