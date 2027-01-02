/**
 * Which entries name another entry in a reference field. A reference holds the entry's id, not a
 * path, so the project's usage query (files naming files) does not see it; a delete or a rename
 * would otherwise be told that nothing refers to the entry.
 *
 * @docs studio/projects/content-types
 */

import { isJsonObject, isString } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import {
  collectionInfo,
  readCollectionEntries,
  rewriteEntryFields,
} from "../grid/sources/content-source";
import { notify } from "../services/notify";
import { showConfirmDialog } from "../ui/layers";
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
  field: ContentTypeSchemaField,
  value: EntryFields[string],
  target: string,
  ids: Set<string>,
): boolean {
  if (referenceTarget(field) === target) {
    return isString(value) && ids.has(value);
  }
  const each = field.items;
  if (each) {
    // A CSV cell holds a list as one line of text.
    const items = isString(value) ? parseListLine(value) : value;
    return Array.isArray(items) && items.some((item) => holds(each, item, target, ids));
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

/** An entry that names another one, and the fields of its collection that can. */
export interface Referrer {
  /** The file, or a record's key in a file-backed collection. */
  path: string;
  name: string;
  /** Whether it is a record of a file-backed collection, which is not a file of its own. */
  record: boolean;
  fields: [string, ContentTypeSchemaField][];
}

/** The other entries whose reference fields name the entry at `path`, and the collection it is in. */
export async function findReferrers(
  path: string,
  { fileNameOnly = false } = {},
): Promise<{ target: string; referrers: Referrer[] }> {
  const none = { referrers: [], target: "" };
  const target = collectionKeyOfPath(path);
  if (target === null || target === PAGES_COLLECTION) {
    return none;
  }
  const sources = collectionNames()
    .map((name) => ({ fields: referenceFields(name, target), name }))
    .filter((source) => source.fields.length > 0);
  if (sources.length === 0) {
    return none;
  }
  // The build's id is the `idField` value when there is one; the picker writes the file's name.
  // A rename changes the file's name and not an `idField` value, so it asks for the name alone.
  const idField = fileNameOnly ? undefined : collectionInfo(target)?.def.idField;
  const ids = new Set([entryStem(path), await heldId(target, path, idField)]);
  ids.delete("");
  const referrers: Referrer[] = [];
  for (const { fields, name } of sources) {
    for (const entry of await readCollectionEntries(name)) {
      const refers = fields.some(([field, schema]) =>
        holds(schema, entry.fields[field], target, ids),
      );
      if (refers && entry.path !== path) {
        referrers.push({
          fields,
          name: entry.label ?? entryStem(entry.path),
          path: entry.path,
          record: entry.label !== undefined,
        });
      }
    }
  }
  return { referrers, target };
}

/** The ids of the other entries whose reference fields name the entry at `path`. */
export async function entryReferrers(path: string): Promise<string[]> {
  const { referrers } = await findReferrers(path);
  return [...new Set(referrers.map((entry) => entry.name))].toSorted();
}

/** `value` with every reference to `target` that said `from` saying `to`. */
function repoint(
  field: ContentTypeSchemaField,
  value: EntryFields[string],
  target: string,
  from: string,
  to: string,
): EntryFields[string] {
  if (referenceTarget(field) === target) {
    return value === from ? to : value;
  }
  const each = field.items;
  if (each) {
    // A list written as one line of text is read the same way it was found.
    const items = isString(value) ? parseListLine(value) : value;
    if (!Array.isArray(items)) {
      return value;
    }
    // SAFETY: each item is the old one or a copy holding a string where a string was.
    const next = items.map((item) => repoint(each, item, target, from, to));
    // A list that names nothing renamed keeps its own spelling.
    // SAFETY: each item is the old one or a copy holding a string where a string was.
    return next.every((item, at) => item === items[at]) ? value : (next as EntryFields[string]);
  }
  if (!field.properties || !isJsonObject(value)) {
    return value;
  }
  // SAFETY: a JSON object read out of an entry holds only the values an entry field can.
  const next: EntryFields = { ...(value as EntryFields) };
  for (const [name, member] of Object.entries(field.properties)) {
    if (Object.hasOwn(next, name)) {
      next[name] = repoint(member, next[name], target, from, to);
    }
  }
  // SAFETY: the copy holds what the object did, with strings where strings were.
  return next as EntryFields[string];
}

/**
 * Point every reference at the entry's new name. Answers the entries that could not be rewritten: a
 * record of a file-backed collection, or an entry open with unsaved changes.
 */
export async function repointReferrers(
  { referrers, target }: { referrers: Referrer[]; target: string },
  from: string,
  to: string,
): Promise<string[]> {
  const failed: string[] = [];
  for (const referrer of referrers) {
    if (referrer.record) {
      failed.push(`${referrer.name}: a record of a one-file collection`);
      continue;
    }
    try {
      await rewriteEntryFields(referrer.path, (fields) => {
        const next = { ...fields };
        for (const [field, schema] of referrer.fields) {
          if (Object.hasOwn(next, field)) {
            next[field] = repoint(schema, next[field], target, from, to);
          }
        }
        return next;
      });
    } catch (error) {
      failed.push(`${referrer.name}: ${errorMessage(error)}`);
    }
  }
  return failed;
}

/**
 * Read who names the entry at `from` before it is renamed, and answer what to do once it is: ask
 * whether they should follow, and rewrite them when the person says so. `null` when nobody does.
 */
export async function planRepoint(from: string): Promise<((to: string) => Promise<void>) | null> {
  const found = await findReferrers(from, { fileNameOnly: true });
  const oldId = entryStem(from);
  if (found.referrers.length === 0) {
    return null;
  }
  return async (to) => {
    const newId = entryStem(to);
    // A move that keeps the name, or out of the collection, is not a new id to point at.
    if (newId === oldId || collectionKeyOfPath(to) !== found.target) {
      return;
    }
    // Another language, or a subfolder, may hold an entry of the same name that keeps the id.
    const left = await readCollectionEntries(found.target);
    if (left.some((entry) => entryStem(entry.path) === oldId)) {
      notify.warn(
        `References to “${oldId}” were left: another entry in the collection still has that name.`,
        { source: "Content" },
      );
      return;
    }
    const names = [...new Set(found.referrers.map((entry) => entry.name))].toSorted();
    const shown = names.slice(0, 5).join(", ") + (names.length > 5 ? ", …" : "");
    const who = names.length === 1 ? "1 entry names" : `${names.length} entries name`;
    const agreed = await showConfirmDialog(
      `Update references to “${oldId}”?`,
      `${who} “${oldId}” (${shown}). Update them to “${newId}”, or they will point at nothing.`,
      { cancelLabel: "Leave them", confirmLabel: "Update references" },
    );
    if (!agreed) {
      return;
    }
    const failed = await repointReferrers(found, oldId, newId);
    if (failed.length === 0) {
      notify.success(`Updated the references to “${newId}”.`);
    } else {
      notify.error(`Could not update ${failed.length} of ${found.referrers.length} references.`, {
        detail: failed.join("\n"),
        source: "Content",
      });
    }
  };
}
