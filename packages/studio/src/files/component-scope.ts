/**
 * Component scope — which components a document references, decided once.
 *
 * The Insert palette's Components tab splits the project's components into the ones the focused
 * document uses (Active) and the rest (Global), by the rule desktop.md §6.4 states.
 * `findReferences` in `packages/server` answers the same question across a whole project,
 * asynchronously; the palette needs a synchronous answer per repaint for one document held in
 * memory, so the rule is written again here over the document alone.
 *
 * A document references a component when it names the component's file by a `$ref` anywhere in it
 * (its `$elements` entries included), when a node below its root carries the component's tag (every
 * candidate of a tag expression), or, for an npm component, when its own `$elements` names the
 * component's subpath or package. The root's own `tagName` is not a use: a component's definition
 * does not reference itself.
 *
 * The walk reads `toRaw(doc)`, so an effect that calls it subscribes to nothing below the root.
 *
 * @docs studio/design/elements
 */

import { isNonNullObject, isString, tagNameCandidates } from "@jxsuite/schema/guards";
import { toRaw } from "../reactivity";
import { hasElement } from "./elements";
import type { ComponentEntry } from "./components";
import type { ElementsEntry } from "./elements";
import type { JxMutableNode } from "@jxsuite/schema/types";

/** What a document names: `$elements`-shaped entries for files and packages, and custom tags. */
export interface DocumentReferences {
  entries: ElementsEntry[];
  tags: ReadonlySet<string>;
}

/** Any value a document holds: a node, a list, or a scalar. */
type DocValue = JxMutableNode | DocValue[] | string | number | boolean | null | undefined;

/** The accumulators one walk fills. */
interface Found {
  entries: ElementsEntry[];
  tags: Set<string>;
}

/** Collect every `$ref` and below-root tag under `value`. */
function walk(value: DocValue, isRoot: boolean, found: Found): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      walk(item, false, found);
    }
    return;
  }
  if (!isNonNullObject(value)) {
    return;
  }
  /* SAFETY: `isNonNullObject` narrowed a value that is not an array to a plain object, which in a
     document is a node: its keys are the node's own properties. */
  const node = value as JxMutableNode;
  if (!isRoot && node.tagName !== undefined) {
    for (const tag of tagNameCandidates(node.tagName)) {
      if (tag.includes("-")) {
        found.tags.add(tag);
      }
    }
  }
  /* SAFETY: a node's property values are the document's own values: nodes, lists and scalars. */
  for (const [key, child] of Object.entries<DocValue>(node as Record<string, DocValue>)) {
    if (key === "$ref" && isString(child)) {
      found.entries.push({ $ref: child });
    } else {
      walk(child, false, found);
    }
  }
}

/**
 * Everything `doc` names: its `$elements` members as written, every other string `$ref`, and every
 * custom tag below the root. State pointers and `#/$defs` refs ride along and never resolve to a
 * component path.
 */
export function extractReferences(doc: JxMutableNode): DocumentReferences {
  const raw = toRaw(doc);
  const found: Found = { entries: [], tags: new Set() };
  /* Object entries carry a `$ref`, which the walk below collects. */
  for (const entry of raw.$elements ?? []) {
    if (isString(entry)) {
      found.entries.push(entry);
    }
  }
  walk(raw, true, found);
  return found;
}

/** Whether the document behind `refs` references `comp`. */
export function referencesComponent(
  refs: DocumentReferences,
  comp: ComponentEntry,
  documentPath: string | null,
): boolean {
  return refs.tags.has(comp.tagName) || hasElement(refs.entries, comp, documentPath);
}

/** The components a document references, and the rest, each in input order. */
export interface ComponentPartition {
  active: ComponentEntry[];
  global: ComponentEntry[];
}

/** Split `components` into the ones `doc` references and the rest, each in input order. */
export function partitionComponents(
  components: readonly ComponentEntry[],
  doc: JxMutableNode,
  documentPath: string | null,
): ComponentPartition {
  const refs = extractReferences(doc);
  const partition: ComponentPartition = { active: [], global: [] };
  for (const comp of components) {
    partition[referencesComponent(refs, comp, documentPath) ? "active" : "global"].push(comp);
  }
  return partition;
}
