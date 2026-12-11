/**
 * The one place Studio spells and reads a `#/state/` pointer (studio.md §6.8).
 *
 * Every pointer the From data… picker writes is built by {@link stateRef} and every one it reads
 * back is parsed by {@link parseStateRef}, both over the runtime's tokenizer, so a name carrying a
 * `/` or a `~` is escaped when written and decoded when read. Pure and DOM-free: the Edit canvas
 * runs in a different realm and imports this file too.
 *
 * @docs studio/design/properties
 */

import type { ScopeRecord, ScopeValue } from "../editor/merge-tags";
import { escapeToken, refAccessor, refSegments } from "@jxsuite/runtime/pointer";

/** The prefix of a pointer into the document's state. */
export const STATE_POINTER = "#/state/";

/** The separator Studio's breadcrumbs use; collides with neither `/` nor `~`. */
const PATH_JOINER = " › ";

/**
 * A pointer into state: the prefix, then each segment escaped and joined with `/`.
 *
 * @param {string} name - The state entry
 * @param {...string} path - Members below it, as decoded names
 * @returns {string}
 */
export function stateRef(name: string, ...path: string[]): string {
  return STATE_POINTER + [name, ...path].map((segment) => escapeToken(segment)).join("/");
}

/**
 * A `#/state/` pointer as its entry and the decoded members below it, or null for any other ref.
 *
 * @param {string} ref
 * @returns {{ name: string; path: string[] } | null}
 */
export function parseStateRef(ref: string): { name: string; path: string[] } | null {
  if (!ref.startsWith(STATE_POINTER)) {
    return null;
  }
  const [name, ...path] = refSegments(ref.slice(STATE_POINTER.length));
  return name ? { name, path } : null;
}

/**
 * What a pointer reads as: a state pointer's decoded segments joined by `›`, any other ref as it
 * is.
 *
 * @param {string} ref
 * @returns {string}
 */
export function stateRefLabel(ref: string): string {
  const parsed = parseStateRef(ref);
  return parsed ? [parsed.name, ...parsed.path].join(PATH_JOINER) : ref;
}

/**
 * The JavaScript expression reading a state entry inside a template: `state.count`, or
 * `state["a/b"]` for a name that is not an identifier.
 *
 * @param {string} name
 * @returns {string}
 */
export function stateAccessor(name: string): string {
  return refAccessor("state", escapeToken(name));
}

/**
 * Walk a value along decoded segments, or `undefined` where the path leaves the object.
 *
 * @param {ScopeValue} root
 * @param {readonly string[]} path
 * @returns {ScopeValue}
 */
export function readSegments(root: ScopeValue, path: readonly string[]): ScopeValue {
  let current = root;
  for (const key of path) {
    /* SAFETY: `?.` stops at null and undefined; every other value answers a member read by name
       (an object's key, an array's `length`), which is how a scope is read everywhere. */
    current = (current as ScopeRecord | null | undefined)?.[key];
  }
  return current;
}
