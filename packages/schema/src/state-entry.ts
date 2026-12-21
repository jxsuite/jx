/**
 * State entries a mount serves (specs/extensions.md §11.2): how one is keyed, and how a key a page
 * sends finds its entry.
 *
 * An entry is keyed `<document path>#/state/<name>`, the path relative to the project root with
 * forward slashes. A page inherits the project file's state, so a key naming a page's entry that
 * the page does not declare finds the project file's entry of that name. Pure, so a mount running
 * on Workers imports it.
 *
 * @module @jxsuite/schema/state-entry
 * @docs framework/site/email
 */

import { isString } from "./guards.ts";
import { PROJECT_FILE_NAMES } from "./project-file.ts";

/** What a host passes a class's `lower` (extensions.md §8.3) that names the entry being lowered. */
export interface LowerContext {
  key?: string;
  root?: string;
  route?: { sourcePath?: string };
}

/**
 * The key a host gives the entry being lowered.
 *
 * @param {LowerContext} context
 * @returns {string} `<document path>#/state/<name>`
 */
export function stateEntryKey(context: LowerContext): string {
  const { key, root, route } = context;
  const source = route?.sourcePath;
  if (!isString(key) || !isString(root) || !isString(source)) {
    throw new Error("the host did not say which document and key the entry is declared under");
  }
  const path = source.replaceAll("\\", "/");
  const prefix = `${root.replaceAll("\\", "/").replace(/\/$/u, "")}/`;
  if (!path.startsWith(prefix)) {
    throw new Error(`"${source}" is not inside the project`);
  }
  return `${path.slice(prefix.length)}#/state/${key}`;
}

/**
 * The key of the entry a key names: the document's own, else the project file's entry of that name.
 *
 * @param {Readonly<Record<string, unknown>>} entries - The mount's entries, by key
 * @param {string} key
 * @returns {string | undefined}
 */
export function findStateEntry<T>(
  entries: Readonly<Record<string, T>>,
  key: string,
): string | undefined {
  if (entries[key] !== undefined) {
    return key;
  }
  const name = /#\/state\/([^/]+)$/u.exec(key)?.[1];
  return name === undefined ? undefined : findProjectEntry(entries, name);
}

/**
 * The key of an entry a document names by `name`: the document of `from`, else the project file.
 *
 * @param {Readonly<Record<string, unknown>>} entries
 * @param {string} from - The key of the entry that names it
 * @param {string} name
 * @returns {string | undefined}
 */
export function findSiblingEntry<T>(
  entries: Readonly<Record<string, T>>,
  from: string,
  name: string,
): string | undefined {
  return findStateEntry(entries, `${from.slice(0, from.indexOf("#"))}#/state/${name}`);
}

/**
 * The key of the project file's entry of that name.
 *
 * @param {Readonly<Record<string, unknown>>} entries
 * @param {string} name
 * @returns {string | undefined}
 */
export function findProjectEntry<T>(
  entries: Readonly<Record<string, T>>,
  name: string,
): string | undefined {
  return PROJECT_FILE_NAMES.map((file) => `${file}#/state/${name}`).find(
    (key) => entries[key] !== undefined,
  );
}
