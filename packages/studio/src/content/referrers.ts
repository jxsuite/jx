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
import { collectionNames, entryCollection } from "./entry-model";

/** The names of the fields of a collection that point at `target`, singly or as a list. */
function referenceFields(collection: string, target: string): string[] {
  const pointer = `#/content/${target}`;
  return Object.entries(entryCollection(collection)?.schema?.properties ?? {})
    .filter(([, field]) => {
      const items = isJsonObject(field.items) ? field.items : undefined;
      return field.$ref === pointer || items?.$ref === pointer;
    })
    .map(([name]) => name);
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
  const stem = (file: string) => file.slice(file.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
  const id = (await heldId(target, path, info.def.idField)) || stem(path);
  const found = new Set<string>();
  for (const { fields, name } of sources) {
    for (const entry of await readCollectionEntries(name)) {
      const names = fields.some((field) => {
        const value = entry.fields[field];
        return Array.isArray(value) ? value.includes(id) : value === id;
      });
      if (names && entry.path !== path) {
        found.add(stem(entry.path));
      }
    }
  }
  return [...found].toSorted();
}
