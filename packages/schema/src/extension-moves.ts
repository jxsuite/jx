/**
 * Moved paths — how an extension tells a project where a path it names has gone
 * (specs/extensions.md §4.1).
 *
 * A project points at an extension's classes by package path (`"$src":
 * "@acme/maps/Map.class.json"`). When a release renames that path, every project naming it breaks,
 * and only the extension knows the new name. So its manifest says: `"moved": { "./Map.class.json":
 * "./Map.class.jxn" }`. This module is the pure half, shared by every host: what the manifests add
 * up to, and a document with its references rewritten. Reading the manifests and writing the files
 * is the host's.
 *
 * @docs extending/extensions/anatomy
 */

import { isJsonObject, isString } from "./guards";
import type { ExtensionManifest } from "./extension-registry";
import type { ValueEdit } from "./format-registry";
import type { JsonValue } from "../types";

/** Former specifier → current specifier, both whole (`@acme/maps/Map.class.json`). */
export type ExtensionMoves = ReadonlyMap<string, string>;

/** `./Map.class.json` of `@acme/maps` as a document names it, or null for anything else. */
function specifierOf(name: string, path: string): string | null {
  return path.startsWith("./") && path.length > 2 ? `${name}/${path.slice(2)}` : null;
}

/**
 * Everything a set of manifests says has moved. A path that moved twice ends at its last name, so a
 * project that skipped a release is repaired in one pass. A chain that comes back to itself names
 * no destination and is dropped.
 */
export function extensionMoves(manifests: Iterable<ExtensionManifest>): ExtensionMoves {
  const steps = new Map<string, string>();
  for (const { moved, name } of manifests) {
    for (const [from, to] of Object.entries(moved ?? {})) {
      const source = specifierOf(name, from);
      const target = isString(to) ? specifierOf(name, to) : null;
      if (source !== null && target !== null) {
        steps.set(source, target);
      }
    }
  }
  const moves = new Map<string, string>();
  for (const source of steps.keys()) {
    const seen = new Set<string>();
    let at: string | undefined = source;
    let next = steps.get(at);
    while (next !== undefined && !seen.has(at)) {
      seen.add(at);
      at = next;
      next = steps.get(at);
    }
    if (next === undefined) {
      moves.set(source, at);
    }
  }
  return moves;
}

/** Where a reference now points, its `#fragment` kept, or null when it has not moved. */
export function movedTarget(ref: string, moves: ExtensionMoves): string | null {
  const hash = ref.indexOf("#");
  const path = hash === -1 ? ref : ref.slice(0, hash);
  const target = moves.get(path);
  return target === undefined ? null : target + ref.slice(path.length);
}

/**
 * Rewrite, in place, every reference in a document to a path that has moved.
 *
 * Only where a reference is written: `$src`, `$ref`, and the members of `imports`. The same text in
 * a paragraph or a code sample is prose, and is left as the author wrote it.
 */
export function rewriteMovedRefs(doc: JsonValue, moves: ExtensionMoves): ValueEdit[] {
  const changes: ValueEdit[] = [];
  const visit = (node: JsonValue, inImports: boolean): void => {
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, false);
      }
      return;
    }
    if (!isJsonObject(node)) {
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (!isString(value)) {
        visit(value, key === "imports");
        continue;
      }
      const to = inImports || key === "$src" || key === "$ref" ? movedTarget(value, moves) : null;
      if (to !== null) {
        node[key] = to;
        changes.push({ from: value, to });
      }
    }
  };
  visit(doc, false);
  return changes;
}
