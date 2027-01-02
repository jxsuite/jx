/**
 * Which entries name another entry in a reference field. A reference holds the entry's id, not a
 * path, so the project's usage query (files naming files) does not see it; a delete or a rename
 * would otherwise be told that nothing refers to the entry.
 *
 * @docs studio/projects/content-types
 */

import { isJsonObject, isString } from "@jxsuite/schema/guards";
import { collectionInfo, readCollectionEntries } from "../grid/sources/content-source";
import { collectionKeyOfPath, PAGES_COLLECTION } from "./content-collections";
import { collectionNames } from "./entry-model";
import type { ContentTypeSchemaField } from "@jxsuite/schema/types";
import type { EntryFields } from "./entry-fields";
import { parseListLine } from "@jxsuite/schema/list-line";
import { entryStem } from "./entry-summaries";
import { referenceTarget } from "../ui/schema-form";

/** Whether `field`, or anything nested in it, points at `target`. */
function pointsAt(field: ContentTypeSchemaField | undefined, target: string): boolean {
  if (!field) {
    return false;
  }
  return (
    referenceTarget(field) === target ||
    pointsAt(field.items, target) ||
    Object.values(field.properties ?? {}).some((member) => pointsAt(member, target))
  );
}

/** Whether `value`, read as `field` declares it, holds one of `ids` in a reference to `target`. */
function holds(
  field: ContentTypeSchemaField | undefined,
  value: EntryFields[string],
  target: string,
  ids: Set<string>,
): boolean {
  if (!field) {
    return false;
  }
  if (referenceTarget(field) === target) {
    return isString(value) && ids.has(value);
  }
  if (field.items) {
    // A CSV cell holds a list as one line of text.
    const items = isString(value) ? parseListLine(value) : value;
    return Array.isArray(items) && items.some((item) => holds(field.items, item, target, ids));
  }
  const members = field.properties;
  return (
    members !== undefined &&
    isJsonObject(value) &&
    Object.entries(members).some(([name, member]) => holds(member, value[name], target, ids))
  );
}

/** The fields of a collection that point at `target`, however deeply. */
function referenceFields(collection: string, target: string): [string, ContentTypeSchemaField][] {
  return Object.entries(collectionInfo(collection)?.def.schema?.properties ?? {}).filter(
    ([, field]) => pointsAt(field, target),
  );
}

/** The id an entry states in the collection's `idField`, or "" when it states none. */
async function heldId(collection: string, path: string, idField?: string): Promise<string> {
  if (!idField) {
    return "";
  }
  const entries = await readCollectionEntries(collection);
  const held = entries.find((entry) => entry.path === path)?.fields[idField];
  return isString(held) ? held : "";
}

/** The ids of the other entries whose reference fields name the entry at `path`. */
export async function entryReferrers(path: string): Promise<string[]> {
  const target = collectionKeyOfPath(path);
  if (target === null || target === PAGES_COLLECTION) {
    return [];
  }
  const info = collectionInfo(target);
  const ext = info?.exts.find((candidate) => path.endsWith(candidate));
  if (!info || !ext) {
    return [];
  }
  const sources = collectionNames()
    .map((name) => ({ fields: referenceFields(name, target), name }))
    .filter((source) => source.fields.length > 0);
  if (sources.length === 0) {
    return [];
  }
  // The build's id is the `idField` value when there is one; the picker writes the file's name.
  const ids = new Set([entryStem(path), await heldId(target, path, info.def.idField)]);
  ids.delete("");
  const found = new Set<string>();
  for (const { fields, name } of sources) {
    for (const entry of await readCollectionEntries(name)) {
      const refers = fields.some(([field, schema]) =>
        holds(schema, entry.fields[field], target, ids),
      );
      if (refers && entry.path !== path) {
        found.add(entry.label ?? entryStem(entry.path));
      }
    }
  }
  return [...found].toSorted();
}
