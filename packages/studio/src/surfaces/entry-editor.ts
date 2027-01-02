/// <reference lib="dom" />
/**
 * The Entry editor surface: one content entry's fields, in a pane, as a Jx document over the kit.
 *
 * This is the adapter. `content/entry-editor.ts` keeps the editor — which pane holds which tab,
 * which collection a path belongs to, which record the fields live in, which required keys the
 * entry does not HAVE, and what the hold switch commits into — and hands this module one projection
 * whose every field is already a string or a flag. The document draws it and decides nothing.
 *
 * **The form is an ISLAND, and that is the whole shape of this conversion.** A form built from a
 * JSON Schema is `ui/schema-form.ts`'s surface rather than this one's, and that engine hands back a
 * host ELEMENT rather than a template. So the document renders an empty `fields` node, announces it
 * through `onNodeCreated` — the one seam for an island (specs/studio-ui-guidelines.md §9.4) — and
 * the flow puts the engine's element in it. Nothing here knows what a schema is.
 *
 * **Announced, never queried.** The `fields` node lives inside a `$switch` case, so a document that
 * moves from "this file is in no collection" to "this file is an entry" builds a NEW one; a handle
 * found once by selector would be detached DOM the moment the discriminant moved. `onNodeCreated`
 * fires on every creation, including the reconciler's, which is what makes the handle keep up.
 *
 * **The card is mounted once per PANE.** `entry` is one of the kinds the side pane may host, so two
 * stages can each be drawing one: this module hands back a handle and the flow holds one per pane.
 * A repaint only ASSIGNS to the standing scope — rebuilding the mount would take a field out from
 * under a reader mid-edit.
 *
 * @docs studio/projects/content-types
 */

import { isString } from "@jxsuite/schema/guards";
import { reactive } from "../reactivity";
import { mountSurface, registerSurface } from "../ui/surface";
import entryEditorDoc from "./entry-editor.jxn?document";
import type { JxElement } from "@jxsuite/schema/types";
import type { SurfaceHandle } from "../ui/surface";
import type { Shown } from "../ui/surface-states";

registerSurface("entry-editor", entryEditorDoc);

/** Everything the document draws, as one value. */
export interface EntryEditorView {
  /** The region id stamped on the root — `pane.<id>/entry`. */
  region: string;
  /** The region id on the field list — `pane.<id>/entry/fields`. */
  fieldsRegion: string;
  /**
   * Which of the two stages to draw.
   *
   * `empty` is not an error state: the mode is reachable from the palette and from `__jxAutomation`
   * on any tab, so a document that belongs to no collection has to say the reason and the fix.
   */
  stage: "entry" | "empty";
  /** The entry's file name — the heading. */
  name: string;
  /** The collection's name, in the chip beside it. */
  collection: string;
  /** Whether the collection's rules offer a switch: one boolean field. */
  holdSwitch: Shown;
  /** Whether the switch is on. */
  holdOn: boolean;
  /** The word beside the switch: its rule's label. */
  holdLabel: string;
  /** The switch's tooltip: what being held does, in `content/hold-state.ts`'s one sentence. */
  holdHint: string;
  /** Whether the sentence under the header is drawn — only while a rule holds the entry. */
  noteState: Shown;
  note: string;
  /** The `empty` stage's first sentence, naming the document it is about. */
  emptyLine: string;
  /** Whether the entry is a record of a file (a CSV row), which draws its place and its neighbours. */
  recordNav: Shown;
  /** Its place among the file's records: "3 of 11". */
  place: string;
  previousDisabled: boolean;
  nextDisabled: boolean;
  /** Each arrow's tooltip: its name, or why it cannot step. */
  previousHint: string;
  nextHint: string;
}

/** What the reader can do here. Both are decisions the editor owns. */
export interface EntryEditorActions {
  /** The hold switch moved. A setter, never a toggle. */
  setHold: (on: boolean) => void;
  /** Open Project Settings › Content types — the door out of the `empty` stage. */
  openContentTypes: () => void;
  /** A record: show the file's previous record, its next one, or the whole file in its grid. */
  showPrevious: () => void;
  showNext: () => void;
  openGrid: () => void;
}

/** The node the document renders empty for somebody else to fill. */
export interface EntryEditorIslands {
  /** The schema form's host, whenever the document has just created one. */
  fieldsSlot: (host: HTMLElement) => void;
}

export interface EntryEditorSurfaceHandle {
  /** Resolves with the document's root once it has rendered. */
  ready: Promise<HTMLElement>;
  /** Whether what was mounted is still inside the host. */
  attached: () => boolean;
  update: (view: EntryEditorView) => void;
  dispose: () => void;
}

/** The scope the document reads: the view plus the actions, flat. */
interface EntryEditorScope extends EntryEditorView, EntryEditorActions {}

/** Write a whole view into the scope. Assignment only — the mount is never rebuilt for a repaint. */
function project(scope: EntryEditorScope, view: EntryEditorView): void {
  scope.region = view.region;
  scope.fieldsRegion = view.fieldsRegion;
  scope.stage = view.stage;
  scope.name = view.name;
  scope.collection = view.collection;
  scope.holdSwitch = view.holdSwitch;
  scope.holdOn = view.holdOn;
  scope.holdLabel = view.holdLabel;
  scope.holdHint = view.holdHint;
  scope.noteState = view.noteState;
  scope.note = view.note;
  scope.emptyLine = view.emptyLine;
  scope.recordNav = view.recordNav;
  scope.place = view.place;
  scope.previousDisabled = view.previousDisabled;
  scope.nextDisabled = view.nextDisabled;
  scope.previousHint = view.previousHint;
  scope.nextHint = view.nextHint;
}

/** The `part` a node was authored with, or `""` — the only thing this adapter asks about a node. */
function partOf(def: JxElement | string): string {
  const part = isString(def) ? undefined : def.attributes?.["part"];
  return isString(part) ? part : "";
}

/**
 * Mount the Entry editor document into `host` — the pane's canvas stage.
 *
 * The host is CLEARED first, for the reason `surfaces/media-pane.ts` gives: the stage is handed to
 * whichever mode owns it whole, and emptying it is what stops two editors stacking when a second
 * file opens into the same pane before the first mount has settled.
 *
 * @param {HTMLElement} host - The pane's canvas stage
 * @param {EntryEditorView} view - What to draw right now
 * @param {EntryEditorActions} actions - What each control does
 * @param {EntryEditorIslands} islands - Where the schema form lands
 * @returns {EntryEditorSurfaceHandle}
 */
export function mountEntryEditorSurface(
  host: HTMLElement,
  view: EntryEditorView,
  actions: EntryEditorActions,
  islands: EntryEditorIslands,
): EntryEditorSurfaceHandle {
  host.replaceChildren();
  const scope: EntryEditorScope = reactive<EntryEditorScope>({
    collection: "",
    holdHint: "",
    holdLabel: "",
    holdOn: false,
    holdSwitch: "hidden",
    emptyLine: "",
    fieldsRegion: "",
    name: "",
    nextDisabled: true,
    nextHint: "Next record",
    note: "",
    noteState: "hidden",
    openContentTypes: actions.openContentTypes,
    openGrid: actions.openGrid,
    place: "",
    previousDisabled: true,
    previousHint: "Previous record",
    recordNav: "hidden",
    region: "",
    setHold: actions.setHold,
    showNext: actions.showNext,
    showPrevious: actions.showPrevious,
    stage: "empty",
  });
  project(scope, view);

  let mounted: SurfaceHandle | null = null;
  let disposed = false;
  /* Nothing is called on an element here, so the mount is all there is to wait for: the island
     announces itself through `onNodeCreated` as it is created, which is one `connectedCallback`
     earlier than awaiting the element would be (studio-ui-guidelines.md §1.1, "await the
     element"). */
  const ready = mountSurface("entry-editor", scope, host, {
    onNodeCreated: (element, _path, def) => {
      if (element instanceof HTMLElement && partOf(def) === "fields") {
        islands.fieldsSlot(element);
      }
    },
  }).then((surface) => {
    /* SAFETY: `entry-editor.json`'s root definition is a `div` element, so the runtime mounts an
       HTMLElement; a `Text` root only comes from a document whose root is a bare string. */
    const root = surface.root as HTMLElement;
    if (disposed) {
      surface.dispose();
      return root;
    }
    mounted = surface;
    return root;
  });

  return {
    attached: () => {
      if (disposed) {
        return false;
      }
      const root = mounted?.root;
      /* A mount still in flight has nothing in the host yet, and answering "no" to that would make
         the next canvas repaint tear down the mount it is waiting for and start another. */
      return root === undefined ? true : root instanceof HTMLElement && host.contains(root);
    },
    dispose() {
      disposed = true;
      mounted?.dispose();
      mounted = null;
    },
    ready,
    update: (next) => project(scope, next),
  };
}
