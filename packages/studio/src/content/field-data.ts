/**
 * What happens to existing entries when a collection's field is renamed or removed. An entry keeps
 * its values under the field's old name until something rewrites the file, so the person is told
 * how many entries hold one before the schema changes.
 *
 * @docs studio/projects/content-types
 */

import { isJsonObject } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import { readCollectionEntries, rewriteEntryFields } from "../grid/sources/content-source";
import { collectionSourceFile } from "./content-collections";
import { notify } from "../services/notify";
import { showConfirmDialog } from "../ui/layers";
import type { EntryFields } from "./entry-fields";

type Value = EntryFields[string];

/** A group's own fields, or `null` when the value is not a group. */
function asGroup(value: Value): EntryFields | null {
  // SAFETY: a JSON object read out of an entry holds only the values an entry field can.
  return isJsonObject(value) ? (value as EntryFields) : null;
}

/** Whether anything is written under `path`: one name, or a group field and a name inside it. */
export function holdsField(value: Value, path: string[]): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => holdsField(item, path));
  }
  const group = asGroup(value);
  const [name = "", ...rest] = path;
  if (!group || !Object.hasOwn(group, name)) {
    return false;
  }
  const under = group[name];
  return rest.length > 0
    ? holdsField(under, rest)
    : under !== undefined && under !== null && under !== "";
}

/**
 * `fields` with the key at `path` called `to`, in the same place. Throws when the new name already
 * holds something, which renaming over would destroy.
 */
export function renameFieldKey(fields: EntryFields, path: string[], to: string): EntryFields {
  const [name = "", ...rest] = path;
  const leaf = rest.length === 0;
  const moving = leaf && Object.hasOwn(fields, name);
  if (moving && holdsField(fields, [to])) {
    throw new Error(`It already has a value under “${to}”`);
  }
  const deeper = (value: Value): Value => {
    const group = asGroup(value);
    // SAFETY: a renamed group holds the same values the group did.
    return group ? (renameFieldKey(group, rest, to) as Value) : value;
  };
  const next: EntryFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key !== name) {
      // An empty value left under the new name gives way to the one being moved.
      if (!moving || key !== to) {
        next[key] = value;
      }
    } else if (leaf) {
      next[to] = value;
    } else {
      // SAFETY: each item is the old one or a renamed copy of it.
      next[key] = Array.isArray(value)
        ? (value.map((item) => deeper(item)) as Value)
        : deeper(value);
    }
  }
  return next;
}

/** A frontmatter block's top-level key `from` spelled `to`, the rest of the text as it was. */
export function respellKey(text: string, from: string, to: string): string {
  const block = /^---\r?\n[\s\S]*?\r?\n---/.exec(text)?.[0];
  if (!block) {
    return text;
  }
  const key = new RegExp(`^(["']?)${RegExp.escape(from)}\\1(?=[ \\t]*:)`, "m");
  return block.replace(key, `$1${to}$1`) + text.slice(block.length);
}

/** "1 entry holds" / "3 entries hold". */
function held(count: number): string {
  return count === 1 ? "1 entry holds" : `${count} entries hold`;
}

/** Move every entry's value to the new name, and say which could not be. */
async function moveValues(paths: string[], path: string[], to: string): Promise<void> {
  const failed: string[] = [];
  for (const entry of paths) {
    try {
      const [from = "", ...rest] = path;
      await rewriteEntryFields(
        entry,
        (fields) => renameFieldKey(fields, path, to),
        rest.length === 0 ? (text) => respellKey(text, from, to) : undefined,
      );
    } catch (error) {
      failed.push(`${entry}: ${errorMessage(error)}`);
    }
  }
  const moved = paths.length - failed.length;
  if (failed.length === 0) {
    notify.success(`Moved the values in ${moved} ${moved === 1 ? "entry" : "entries"} to “${to}”.`);
  } else {
    notify.error(`Could not move the value in ${failed.length} of ${paths.length} entries.`, {
      detail: failed.join("\n"),
      source: "Content",
    });
  }
}

/**
 * Ask what a field's rename (`to`) or removal (`to` of `null`) should do to the entries that hold a
 * value under it, and do it.
 *
 * @returns Whether the schema change should go ahead.
 */
export async function confirmFieldChange(
  collection: string,
  path: string[],
  to: string | null,
): Promise<boolean> {
  const unread: string[] = [];
  const entries = await readCollectionEntries(collection, (file) => unread.push(file));
  const holders = entries.filter((entry) => holdsField(entry.fields, path));
  if (unread.length > 0) {
    notify.warn(`${unread.length} entry files could not be read, so they are not counted.`, {
      detail: unread.join("\n"),
      source: "Content",
    });
  }
  if (holders.length === 0) {
    return true;
  }
  const name = path.join(".");
  const count = held(holders.length);
  if (to === null) {
    return showConfirmDialog(
      `Delete the field “${name}”?`,
      `${count} a value under it. The values stay in the files, but the form no longer shows them.`,
      { confirmLabel: "Delete field", destructive: true },
    );
  }
  // A file-backed collection is one file, whose columns this does not rewrite.
  if (collectionSourceFile(collection) !== null) {
    return showConfirmDialog(
      `Rename “${name}” to “${to}”?`,
      `${count} a value under “${name}”. This collection is one file, so rename the column there too, or the values will not show.`,
      { confirmLabel: "Rename field" },
    );
  }
  const answer = await showConfirmDialog(
    `Rename “${name}” to “${to}”?`,
    `${count} a value under “${name}”. Moving them rewrites those files. Pages and templates that show the field are not changed.`,
    { confirmLabel: "Rename and move values", secondaryLabel: "Rename only" },
  );
  if (answer === true) {
    await moveValues(
      holders.map((entry) => entry.path),
      path,
      to,
    );
  }
  return answer !== false;
}
