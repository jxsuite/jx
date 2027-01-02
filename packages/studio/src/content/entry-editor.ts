/// <reference lib="dom" />
/**
 * The **Entry editor** (site-architecture.md §7.4): a content entry's fields, as a form, in a pane.
 *
 * Until now a markdown entry could be edited two ways and neither was its schema: the canvas edited
 * its BODY, and the Document Header card (since removed) drew a field list from
 * `panels/frontmatter-fields.ts`'s own type→widget ladder, which is a second implementation of
 * `ui/schema-form.ts` with no reference branch, no validation and no value-source ladder. A JSON
 * entry (`authors/ada.json`) had no field editor at all — it opened as a component tree, so `bio`
 * was a node's property and `links` was a child array.
 *
 * This is one editor over the schema form, so every improvement to the engine reaches content
 * entries, settings and the inspector at once — and the `reference` control in particular arrives
 * here for free, which is what makes `author: { "$ref": "#/content/authors" }` a picker instead of
 * a text field you have to type an id into.
 *
 * **This module is the FLOW; `surfaces/entry-editor.json` is the markup.** Everything below decides
 * something — which pane holds which tab, which collection a path belongs to, which record the
 * fields live in, which required keys are absent, what a hold switch commits into — and hands the
 * surface a projection with no decisions left in it. The form itself is an island the surface
 * renders empty: `ui/schema-form.ts` hands back a host ELEMENT, and {@link renderEntryMode} places
 * it in the node the document announces.
 *
 * **It is an editor of the same tab, not a second document.** Like `settings/settings-document.ts`,
 * it unshifts its mode onto the tab the file already has, so ⌘S, the dirty flag, the transaction
 * log and undo are the ordinary document verbs. Every field commits through
 * {@link mutateEntryField}, so an edit made here is undone by ⌘Z and replayed by a collaborator
 * exactly as one made in the Inspector's Page tab.
 *
 * **One editor, two storage shapes.** A markdown entry keeps its fields in frontmatter; a JSON
 * entry IS its fields. `content/entry-fields.ts` owns that single question, and this file never
 * touches `content.frontmatter` directly — reading it unconditionally is what made a JSON entry's
 * form blank, its valid required fields look absent, and every edit vanish at save time.
 *
 * **The mode is registered in all three tables.** `commands/context.ts` holds the one map from mode
 * to editor kind; a mode missing from it does not fail, it silently answers `"canvas"`, and that is
 * how ⌘V once inserted an element node into `project.json`. `entry` → `entry` → "Entry" is added to
 * `EDITOR_KIND_BY_MODE`, `EditorKind` and `EDITOR_KIND_LABELS` in the same change as this file.
 *
 * @docs studio/projects/content-types
 */

import { runActiveReported } from "../commands/run-reported";
import { effect, effectScope } from "../reactivity";
import { projectState } from "../store";
import { resolveContextPointer } from "../services/context-resolver";
import { transactDoc } from "../tabs/transact";
import { mountSchemaForm } from "../ui/schema-form";
import { mountEntryEditorSurface } from "../surfaces/entry-editor";
import { paneRegion } from "../ui/regions";
import { activateTab, workspace } from "../workspace/workspace";
import { commitEntryFields, entryFields, mutateEntryField } from "./entry-fields";
import type { JsonValue } from "../types";
import type { EntryFields } from "./entry-fields";
import { hasHold, holdMeaning, holdOf, holdStatus, holdSwitch } from "./hold-state";
import { collectionOfPath, missingRequired, recordCollectionOfPath } from "./entry-model";
import {
  ENTRY_MODE,
  isRecordTab,
  recordColumns,
  recordOf,
  recordPlace,
  showRecord,
} from "./record-entry";
import { requestGridReveal } from "../grid/grid-reveal";
import { titleFieldOf } from "./entry-title";
import type { EntryCollection } from "./entry-model";
import type { EntryEditorSurfaceHandle, EntryEditorView } from "../surfaces/entry-editor";
import type { JsonSchema, SchemaFormContext } from "../ui/schema-form";
import type { Tab } from "../tabs/tab";
import type { CanvasSurface } from "../canvas/canvas-surface";
import type { ContentTypeSchema, JsonObject } from "@jxsuite/schema/types";
import { isBoolean, isNonNullObject, isNumber, isString } from "@jxsuite/schema/guards";
import { fieldTitle } from "../browse/library-source";
import { shownWhen } from "../ui/surface-states";

/** The `canvasMode` the entry form draws under (defined with the record a form may be over). */
export { ENTRY_MODE } from "./record-entry";

/** What an entry tab's mode list becomes when the Entry editor opens it: the form leads. */
const ENTRY_TAB_MODES = [ENTRY_MODE];

// ─── Mounting ────────────────────────────────────────────────────────────────

interface ActiveEntryPane {
  /** The pane whose stage this form is drawn on. */
  paneId: string;
  tabId: string;
  wrap: HTMLElement;
  surface: EntryEditorSurfaceHandle;
  scope: { stop: () => void; run: <T>(fn: () => T) => T | undefined };
}

/**
 * The entry form mounted in each pane, keyed by pane id.
 *
 * `entry` is one of the kinds the side pane may host, so this singleton was reachable from two
 * panes at once the day the grid drew a second cell: pane B's mount stopped pane A's effect scope,
 * leaving a form on screen that no longer tracked its own frontmatter.
 */
const _active = new Map<string, ActiveEntryPane>();

/** The form mounted in a pane, or null. */
function activeIn(paneId: string): ActiveEntryPane | null {
  return _active.get(paneId) ?? null;
}

/** Whether this tab's entry form is already mounted in this pane and still in the document. */
export function entryPaneMounted(paneId: string, tab: Tab): boolean {
  const panel = activeIn(paneId);
  return (
    panel !== null && panel.tabId === tab.id && panel.wrap.isConnected && panel.surface.attached()
  );
}

/** Tear one pane's entry form down (mode change, tab switch, project close). Idempotent. */
export function detachEntryPane(paneId: string): void {
  const panel = _active.get(paneId);
  if (!panel) {
    return;
  }
  panel.scope.stop();
  panel.surface.dispose();
  _active.delete(paneId);
}

// ─── Holds ───────────────────────────────────────────────────────────────────

/**
 * Flip the switch this entry's collection offers (`holdSwitch`). A setter, never a toggle: the
 * pill, the command and the assistant all reach the same state whatever it was before. Does nothing
 * on a collection whose rules offer no switch.
 *
 * `false` is written rather than removed. The absence of the key and the value `false` mean the
 * same thing to a reader, but only one of them survives a glance at the file, and an author who has
 * explicitly released something should be able to see that they did.
 */
export function setEntryHold(tab: Tab, on: boolean): void {
  const toggle = holdSwitch(entryCollectionOf(tab)?.def);
  if (toggle) {
    transactDoc(tab, (t) => mutateEntryField(t, toggle.field, on));
  }
}

/** What the tab chip's pill says. A value, drawn by `surfaces/tab-strip.json`. */
export interface HoldPill {
  /** The word on the pill: the rule's label, or "Published". */
  text: string;
  /** Its tooltip: what being held actually does, or that it is not. */
  title: string;
  held: boolean;
}

/**
 * The pill for a tab, or `null` when its collection states no rules.
 *
 * Drawn on the pane's tab chip (`panels/tab-strip.ts`) rather than only inside the editor, because
 * the failure this exists to prevent is publishing something you thought was private, and that
 * mistake is made while looking at a tab, not while looking at a form. It states its state for any
 * entry whose collection has rules, so "Published" is as visible as "Draft"; a collection with none
 * states neither, which is what `null` means.
 *
 * **It was the ONE piece of markup left in this file, and it was not this surface's.** It was a
 * fragment of the tab CHIP, a `<span>` lit interpolated into a `repeat()` that rebuilt on every
 * strip repaint. The strip is a Jx document now, so this is a projection: two strings and a flag,
 * drawn by the chip's `status` slot.
 */
export function entryHoldPill(tab: Tab): HoldPill | null {
  const def = entryCollectionOf(tab)?.def;
  if (!hasHold(def)) {
    return null;
  }
  const fields = entryFields(tab);
  const label = holdOf(def, fields);
  return { held: label !== null, text: holdStatus(def, fields), title: holdMeaning(label) };
}

// ─── The form ────────────────────────────────────────────────────────────────

/**
 * The words each field's row is titled with: the schema's own `title` where it states one, else the
 * key in words (`publishedAt` → "Published at"), the spelling the Content home's columns use. A raw
 * key is a storage name, and an author reads "Cover", not `cover`.
 */
export function fieldLabels(
  schema: ContentTypeSchema | null | undefined,
): Record<string, { label: string }> {
  return Object.fromEntries(
    Object.entries(schema?.properties ?? {}).map(([name, field]) => [
      name,
      { label: isString(field.title) && field.title !== "" ? field.title : fieldTitle(name) },
    ]),
  );
}

/** The form's host context: enum pointers resolve against this project's configuration. */
export function formContext(tab: Tab): SchemaFormContext {
  return {
    fieldKeyPrefix: `entry:${tab.id}`,
    recordKey: `${tab.documentPath}:${recordOf(tab) ?? ""}`,
    resolvePointer: (pointer, scope) =>
      resolveContextPointer(pointer, {
        projectConfig: projectState?.projectConfig ?? {},
        scope,
      }),
  };
}

/**
 * Required fields this entry does not have.
 *
 * Deliberately keyed on ABSENCE, not emptiness. A seeded entry's `title: ""` is present and the
 * author has not done anything wrong yet, so §16.5 says not to paint it red; a required key that is
 * missing from the file is a fact about the document, and saying so is the whole reason the form
 * knows the schema.
 */
export function absentRequiredErrors(
  collection: EntryCollection,
  fields: EntryFields,
): Record<string, string> {
  return Object.fromEntries(
    missingRequired(collection.schema, fields).map((field) => [
      field,
      "Required — this entry does not have one.",
    ]),
  );
}

/** The collection an entry tab's form is typed by: its file's, or for a record its file's records'. */
function entryCollectionOf(tab: Tab): EntryCollection | null {
  return isRecordTab(tab)
    ? recordCollectionOfPath(tab.documentPath)
    : collectionOfPath(tab.documentPath);
}

/**
 * The schema with the entry's title field moved to the top: what an entry is called is the first
 * thing an author looks for, and a schema imported from a CMS lists its properties alphabetically,
 * which put `title` after forty other fields.
 */
export function titleFirst(
  form: JsonSchema,
  schema: ContentTypeSchema | null,
  fields: EntryFields,
): JsonSchema {
  const title = titleFieldOf(schema, fields);
  const properties = form.properties ?? {};
  const held = title === null ? undefined : properties[title];
  if (title === null || held === undefined) {
    return form;
  }
  return { ...form, properties: { [title]: held, ...properties } };
}

const ITEM_TYPES = [
  ["string", isString],
  ["number", isNumber],
  ["boolean", isBoolean],
] as const;

/** The schema of a value no schema declares, read from the value itself. */
function heldSchema(value: JsonValue): JsonSchema {
  if (Array.isArray(value)) {
    // An empty list is one of strings, the commonest kind, and gets rows rather than raw JSON.
    const single = ITEM_TYPES.find(([, is]) => value.every((item) => is(item)));
    return single ? { items: { type: single[0] }, type: "array" } : { type: "array" };
  }
  if (isNonNullObject(value)) {
    return { type: "object" };
  }
  if (isString(value) && value.includes("\n")) {
    // A one-line box drops the line breaks of what is typed over, so this is edited as JSON.
    return { type: ["string", "object"] };
  }
  return isNumber(value) ? { type: "number" } : { type: isBoolean(value) ? "boolean" : "string" };
}

/* What each undeclared key was first drawn as, for as long as its tab lives. Read from the value
   alone, a field would vanish the moment it was cleared and change its control as it was typed. */
const heldKinds = new WeakMap<Tab, Map<string, JsonSchema>>();

/**
 * The schema with a field for every key the entry holds and the schema does not declare, after the
 * declared ones. Without it the form showed no sign of that part of the file. `$` keys are the
 * document's own, as on the Page tab.
 */
export function withUndeclared(form: JsonSchema, tab: Tab, fields: EntryFields): JsonSchema {
  const properties = form.properties ?? {};
  const kinds = heldKinds.get(tab) ?? new Map<string, JsonSchema>();
  heldKinds.set(tab, kinds);
  // A record's empty cells are absent from its fields, but its columns are still there.
  for (const name of isRecordTab(tab) ? recordColumns(tab) : []) {
    if (!kinds.has(name) && fields[name] === undefined) {
      kinds.set(name, { type: "string" });
    }
  }
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined && !kinds.has(name)) {
      /* SAFETY: an entry's fields are frontmatter or a JSON root, both parsed from YAML or JSON
         text. */
      kinds.set(name, heldSchema(value as JsonValue));
    }
  }
  const extra = [...kinds].filter(
    ([name]) => !name.startsWith("$") && !Object.hasOwn(properties, name),
  );
  if (extra.length === 0) {
    return form;
  }
  return { ...form, properties: { ...properties, ...Object.fromEntries(extra) } };
}

/** What the document says when the file belongs to no collection: the reason, then the fix. */
function emptyLine(tab: Tab): string {
  return `${tab.documentPath ?? "This document"} is not an entry of any content collection, so there is no schema to draw a form from.`;
}

/** Everything the document draws, computed from the tab and the project's content map. */
function entryView(paneId: string, tab: Tab, collection: EntryCollection | null): EntryEditorView {
  const region = paneRegion(paneId, "entry");
  const fieldsRegion = paneRegion(paneId, "entry/fields");
  if (!collection) {
    return {
      collection: "",
      emptyLine: emptyLine(tab),
      fieldsRegion,
      holdHint: holdMeaning(null),
      holdLabel: "",
      holdOn: false,
      holdSwitch: "hidden",
      name: "",
      nextDisabled: true,
      nextHint: "Next record",
      note: "",
      noteState: "hidden",
      place: "",
      previousDisabled: true,
      previousHint: "Previous record",
      recordNav: "hidden",
      region,
      stage: "empty",
    };
  }
  const fields = entryFields(tab);
  const label = holdOf(collection.def, fields);
  const toggle = holdSwitch(collection.def);
  const record = isRecordTab(tab);
  const place = recordPlace(tab);
  const lost = place.index === -1 ? "This record is not among the file's rows" : "";
  return {
    collection: collection.name,
    emptyLine: "",
    fieldsRegion,
    holdHint: holdMeaning(label),
    holdLabel: toggle?.label ?? "",
    holdOn: toggle !== null && fields[toggle.field] === true,
    holdSwitch: shownWhen(toggle !== null),
    // A record is called what the Content home calls it: its title field, else its row.
    name: record
      ? recordName(collection, fields, place.index)
      : (tab.documentPath?.split("/").pop() ?? "Untitled"),
    nextDisabled: place.next === null,
    nextHint: place.next === null ? lost || "This is the last record" : "Next record",
    note: holdMeaning(label),
    noteState: shownWhen(label !== null),
    place: place.index === -1 ? "" : `${place.index + 1} of ${place.total}`,
    previousDisabled: place.previous === null,
    previousHint: place.previous === null ? lost || "This is the first record" : "Previous record",
    recordNav: shownWhen(record),
    region,
    stage: "entry",
  };
}

/** A record's heading: its title field's text, else its first text, else "Row n". */
function recordName(collection: EntryCollection, fields: EntryFields, index: number): string {
  const field = titleFieldOf(collection.schema, fields);
  const named = field === null ? undefined : fields[field];
  if (isString(named) && named.trim() !== "") {
    return named.trim();
  }
  return index === -1 ? "Record" : `Row ${index + 1}`;
}

/**
 * Mount the entry form into the pane.
 *
 * The same non-iframe-editor pattern as the grid, the Library and Project Settings: this owns its
 * own effect scope from here, so a field commit repaints the form and nothing else — repainting
 * through the canvas pipeline would remount the document's iframe on every keystroke.
 *
 * @param {CanvasSurface} surface
 * @param {Tab} tab
 */
export function renderEntryMode(surface: CanvasSurface, tab: Tab): void {
  const { paneId, wrap: canvasWrap } = surface;
  if (entryPaneMounted(paneId, tab)) {
    return;
  }
  detachEntryPane(paneId);

  let panel: ActiveEntryPane | null = null;
  /**
   * The node the document renders for the schema form, as the document announced it.
   *
   * Held rather than queried: it lives inside a `$switch` case, so the reconciler builds a NEW one
   * whenever the file stops or starts belonging to a collection, and a handle found once by
   * selector would be detached DOM from that moment on.
   */
  let formHost: HTMLElement | null = null;

  const redraw = () => {
    if (panel !== null && activeIn(paneId) === panel) {
      draw();
    }
  };

  /**
   * Put the schema form into the node the document made for it.
   *
   * `ui/schema-form.ts` hands back a host ELEMENT rather than a template, so this places it.
   * Calling `mountSchemaForm` again with the same key updates the standing form in place, which is
   * what keeps the caret in a field across the repaint a commit provokes.
   */
  const paintForm = (collection: EntryCollection | null) => {
    if (!formHost || !collection) {
      return;
    }
    const fields = entryFields(tab);
    /* SAFETY: `collection` comes from `collectionOfPath`, which matches only a content type that
       declares a `schema` (`findContentTypeSchema` refuses one without), and that schema is the
       collection's JSON Schema — the shape `JsonSchema` names for the form. `fields` is a
       frontmatter block or a JSON entry's own root (entry-fields.ts), both parsed from YAML or
       JSON text, so every value is JSON; a key an editor cleared reads as absent either way. */
    const form = mountSchemaForm(
      `entry:${paneId}`,
      titleFirst(
        withUndeclared(collection.schema as JsonSchema, tab, fields),
        collection.schema,
        fields,
      ),
      fields as JsonObject,
      {
        context: formContext(tab),
        errors: absentRequiredErrors(collection, fields),
        onChange: (patch) => commitEntryFields(tab, patch),
        rerender: redraw,
        ui: fieldLabels(collection.schema),
      },
    );
    if (form.parentNode !== formHost) {
      formHost.replaceChildren(form);
    }
  };

  const draw = () => {
    const collection = entryCollectionOf(tab);
    if (!collection) {
      /* The `fields` node goes with the case that held it, so the handle is dropped here rather
         than left pointing at a node the reconciler is about to remove. */
      formHost = null;
    }
    panel?.surface.update(entryView(paneId, tab, collection));
    paintForm(collection);
  };

  const scope = effectScope();
  const mounted = mountEntryEditorSurface(
    canvasWrap,
    entryView(paneId, tab, entryCollectionOf(tab)),
    {
      openContentTypes: () => {
        void runActiveReported("settings.open", { section: "content" }, "Entry Editor");
      },
      openGrid: () => {
        // The grid lands on the row this form was showing (`grid/grid-reveal.ts`).
        const { index } = recordPlace(tab);
        if (index !== -1 && tab.documentPath) {
          requestGridReveal(tab.documentPath, index);
        }
        tab.session.ui.canvasMode = "grid";
      },
      setHold: (on) => setEntryHold(tab, on),
      showNext: () => {
        const { next } = recordPlace(tab);
        if (next !== null) {
          showRecord(tab, next);
        }
      },
      showPrevious: () => {
        const { previous } = recordPlace(tab);
        if (previous !== null) {
          showRecord(tab, previous);
        }
      },
    },
    {
      fieldsSlot: (host) => {
        formHost = host;
        paintForm(entryCollectionOf(tab));
      },
    },
  );
  panel = { paneId, scope, surface: mounted, tabId: tab.id, wrap: canvasWrap };
  _active.set(paneId, panel);

  scope.run(() => {
    effect(() => {
      if (activeIn(paneId) !== panel) {
        return;
      }
      // Everything the form draws from: the entry's own fields, and the schema that types them.
      // BOTH stores are read, because which one holds the fields is `entry-fields.ts`'s answer,
      // Never this effect's guess. `tab.doc.document` is also the reference every transaction
      // Replaces, so it is how an undo reaches the form whichever store the edit was in.
      void tab.doc.document;
      void tab.doc.content.frontmatter;
      void projectState?.projectConfig?.content;
      // A record's fields are its grid's rows and pending cells, read through `entryFields`, which
      // Tracks them. Which record is shown is tracked by `recordOf` the same way.
      draw();
    });
  });
}

// ─── Opening ─────────────────────────────────────────────────────────────────

/**
 * Open a content entry in its form editor.
 *
 * Reveals the tab the file already has rather than building a second one — same id, same history,
 * same dirty flag — and only then switches the editor, so an author who was editing the body keeps
 * their undo stack. Returns null when the file could not be opened at all.
 */
export async function openEntryEditor(path: string): Promise<Tab | null> {
  /* Dynamic: `files/files.ts` reaches the platform, the format registry and the packages layer, and
     a static edge from here would drag all of it into every importer of the content model. */
  const { openFileInTab } = await import("../files/files");
  await openFileInTab(path);
  for (const [id, tab] of workspace.tabs.entries()) {
    if (tab.documentPath !== path) {
      continue;
    }
    for (const mode of ENTRY_TAB_MODES) {
      if (!tab.capabilities.modes.includes(mode)) {
        tab.capabilities.modes.unshift(mode);
      }
    }
    tab.session.ui.canvasMode = ENTRY_MODE;
    activateTab(id);
    return tab;
  }
  return null;
}
