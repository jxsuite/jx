/**
 * **Where a content entry's fields live**, and the one mutation that writes them.
 *
 * A collection has two storage shapes and exactly one editor, so the question "what record am I
 * editing?" has to be answered once, here, rather than assumed at every read site.
 *
 * - A **markdown** entry (or any file a format class parsed) is a frontmatter block plus a body.
 *   Its fields are `tab.doc.content.frontmatter`; `tab.doc.document` is the prose.
 * - A **JSON** entry (site-architecture.md §6.2's native collection shape) has no frontmatter block
 *   to split off. `files/files.ts` parses it straight into `tab.doc.document`, and
 *   `files/file-ops.ts` writes that object back as the whole file. Its fields ARE the document.
 *
 * The Entry editor read `content.frontmatter` unconditionally. For a JSON entry that record is `{}`
 * — so the form drew blank rows for an entry full of data, `absentRequiredErrors` accused a valid
 * entry of missing its required fields, and every keystroke was committed to a record that
 * `serializeDocument` never writes: the edit marked the tab dirty, survived undo, and was discarded
 * by ⌘S under a "Saved" toast. Three symptoms, one wrong assumption about storage.
 *
 * **The discriminator is the serializer's own ladder, not a guess about the extension.**
 * `serializeDocument` writes `JSON.stringify(tab.doc.document)` for exactly one kind of tab: no
 * format class claimed it (`sourceFormat === null`) and it is not a content-mode document. Those
 * are the two reads {@link fieldsAreDocument} makes, so "which record does the form edit" and
 * "which record does save write" cannot drift apart — and if a project ever registers a format
 * class for `.json`, both answers move together to frontmatter.
 *
 * Both shapes mutate with the same semantics — `undefined`, `null` and `""` remove the key, every
 * other value is written — so an author cannot tell from the form's behaviour which one they are
 * editing. That is the point.
 */

import { cloneValue } from "@jxsuite/schema/doc-ops";
import { isNonNullObject, isString } from "@jxsuite/schema/guards";
import { notePreviewOverlayEdit } from "../preview/preview-overlay";
import { recordDocOp } from "../tabs/patch-ops";
import { mutateUpdateFrontmatter, transactDoc } from "../tabs/transact";
import { commitRecordFields, isRecordTab, recordFields } from "./record-entry";
import type { JxDocumentValue } from "@jxsuite/schema/types";
import type { Tab } from "../tabs/tab";
import type { JsonValue } from "../types";

/**
 * An entry's fields, whichever record holds them: a frontmatter block's keys, or a JSON entry's own
 * document keys. `undefined` is a key an editor has cleared.
 */
export type EntryFields = Record<string, JxDocumentValue | undefined>;

/**
 * Whether this tab's entry fields are the document itself rather than a frontmatter block.
 *
 * Mirrors `files/file-ops.ts`'s `serializeDocument` fall-through: a tab with no serializing format
 * and no content mode round-trips as raw JSON, so anything not in `tab.doc.document` is not saved.
 *
 * Deliberately NOT exported. The answer is only ever useful as the record it selects, and a second
 * caller branching on it would be the beginning of the fork this module exists to prevent —
 * {@link entryFields} and {@link mutateEntryField} are the whole interface.
 */
function fieldsAreDocument(tab: Tab): boolean {
  return tab.doc.sourceFormat == null && tab.doc.mode !== "content";
}

/**
 * The record this entry's fields live in — the one the form draws, validates and repaints from.
 *
 * Returned live, not copied: the caller reads it during a render that is already tracking the
 * reactive tab, and a copy would break that. It is also the identity a caller can compare against
 * `tab.doc.document` to see which store answered.
 */
export function entryFields(tab: Tab): EntryFields {
  // A record of a file-backed collection keeps its fields in a row of its file's grid.
  if (isRecordTab(tab)) {
    return recordFields(tab);
  }
  return fieldsAreDocument(tab) ? tab.doc.document : tab.doc.content.frontmatter;
}

/**
 * Set one document-root key, recording the forward/inverse pair history and the collab bridge
 * replay from. The same shape `mutateUpdateFrontmatter` records for a frontmatter key, against the
 * other store — a JSON entry's field change is a genuine document op, so unlike a frontmatter op it
 * also reaches a co-editor.
 *
 * No canvas patch op: a JSON entry has no rendered node for the key, and an unrecorded patch batch
 * is already the "not surgically patchable, fall back" signal `transactDoc` reads.
 */
function mutateDocumentField(tab: Tab, field: string, value?: JsonValue): void {
  const doc = tab.doc.document;
  const before = Object.hasOwn(doc, field) ? cloneValue(doc[field]) : undefined;
  const deletes = value === undefined || value === null || value === "";
  if (deletes) {
    delete doc[field];
  } else {
    doc[field] = value;
  }
  const after = deletes ? undefined : cloneValue(value);
  recordDocOp({
    forward: { key: field, op: "set-key", path: [], value: after },
    inverse: { key: field, op: "set-key", path: [], value: before },
  });
  tab.doc.dirty = true;
  /* The document's ROOT REFERENCE is untouched here — the key is written in place — so the preview
     overlay's effect, which reads that reference, sees nothing. `transactDoc` and the Monaco source
     commit both assign a fresh one and need no such call; this path is the exception, and without
     the note an entry field edited twice would stop reaching a live preview after the first. */
  notePreviewOverlayEdit();
}

/**
 * Set one entry field, in whichever record this entry keeps its fields in.
 *
 * A mutation, not a transaction: callers wrap it in `transactDoc` so a multi-key change is one undo
 * step.
 */
export function mutateEntryField(tab: Tab, field: string, value?: JsonValue): void {
  if (isRecordTab(tab)) {
    commitRecordFields(tab, { [field]: value });
  } else if (fieldsAreDocument(tab)) {
    mutateDocumentField(tab, field, value);
  } else {
    mutateUpdateFrontmatter(tab, field, value);
  }
}

/**
 * Commit a form patch onto this entry's fields, in ONE transaction.
 *
 * `renderForm` emits single-key patches today, but committing per key would put a multi-key patch
 * on the undo stack as several steps — and an author who changed one thing expects one ⌘Z.
 */
export function commitEntryFields(tab: Tab, patch: Record<string, JsonValue | undefined>): boolean {
  // A record's edit is the grid buffer's, whose own undo group is the one ⌘Z reverts.
  if (isRecordTab(tab)) {
    commitRecordFields(tab, patch);
    return true;
  }
  return transactDoc(tab, (t) => {
    for (const [field, value] of Object.entries(patch)) {
      mutateEntryField(t, field, value);
    }
  });
}

/** Commit what was typed on the page, telling `onRefused` when the Code view holds the document. */
function writeFromPage(
  tab: Tab,
  patch: Record<string, JsonValue | undefined>,
  onRefused?: () => void,
): boolean {
  const wrote = commitEntryFields(tab, patch);
  if (!wrote) {
    onRefused?.();
  }
  return wrote;
}

/**
 * Write text typed in place on the canvas into one of this entry's fields (studio.md §22.5): an
 * entry written inside its collection's page, whose title the author typed where the page draws it.
 * One undo step, through {@link commitEntryFields}, the Entry tab's own write.
 *
 * `field` names a field, or a path to a value inside one (`specs.0.label`, a row of a list the page
 * draws), whose whole field is then written back with that one value changed.
 *
 * Only text is written. A number, a date object, a list or a group renders as text but is not one,
 * so committing typed text would silently retype it; those stay the Entry tab's, which knows their
 * type. An unchanged value writes nothing. Returns whether the field was written.
 */
export function commitEntryTextField(
  tab: Tab,
  field: string,
  value: string,
  onRefused?: () => void,
): boolean {
  const fields = entryFields(tab);
  const [name = field, ...steps] = Object.hasOwn(fields, field) ? [field] : field.split(".");
  if (steps.length === 0) {
    const current = fields[name];
    if ((current !== undefined && !isString(current)) || current === value) {
      return false;
    }
    return writeFromPage(tab, { [name]: value }, onRefused);
  }
  // A plain copy: the record is the reactive tab's, and a list in it is a Proxy.
  /* SAFETY: an entry's fields are frontmatter or JSON, so a copy of one is a JSON value. */
  const next = cloneValue(fields[name] ?? null) as JsonValue;
  let holder = keyed(next);
  for (const step of steps.slice(0, -1)) {
    holder = keyed(holder?.[step]);
  }
  const last = steps.at(-1)!;
  if (!holder || !Object.hasOwn(holder, last)) {
    return false;
  }
  const current = holder[last];
  if (!isString(current) || current === value) {
    return false;
  }
  holder[last] = value;
  return writeFromPage(tab, { [name]: next }, onRefused);
}

/** A list or a group read by key, or null for a single value. */
function keyed(value: JxDocumentValue | undefined): Record<string, JsonValue> | null {
  /* SAFETY: an array's indices are its keys, so one record type reads both. */
  return isNonNullObject(value) ? (value as Record<string, JsonValue>) : null;
}
