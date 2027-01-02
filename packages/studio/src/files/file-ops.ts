/// <reference lib="dom" />
/**
 * File Operations — open, save, export documents, and confirm the destructive ones.
 *
 * All functions read/write directly from/to `activeTab.value` (the reactive tab). `.json` is the
 * native document format; every other extension dispatches through the project's format registry
 * (parse to open, serialize to save).
 *
 * {@link confirmFileDelete} and {@link renamePromptMessage} live here because a delete and a rename
 * are the same question asked twice — "what does this break?" — and the answer was missing from
 * both. Every surface that removes or moves a file routes its confirmation through them, so no
 * caller can ship a destructive dialog that grades only by reversibility again.
 *
 * Both answer in SENTENCES rather than in markup. The dialog is `surfaces/dialog.json` now, and a
 * `TemplateResult` reaches it only through the island seam — which is the right shape for a body
 * that is genuinely rich, and the wrong shape for one paragraph of prose: it put a `<strong>` and a
 * `<p class="dialog-consequence">` on this module's side of a boundary whose whole point is that
 * the document owns the markup. What the copy loses is the visual set-apart of the consequence
 * line; what it keeps is the consequence itself, in the same words, in the same dialog.
 *
 * @docs studio/projects/pages-layouts-components
 */

import { loadUsages, usageWarning } from "../services/references";
import { isMediaFile } from "./media-upload";
import { IMAGE_MODE, imageEditorDirty, saveImage } from "../media/image-editor";
import { canvasModeOfTab } from "../canvas/canvas-surface";
import { loadMediaUsages } from "./media-usage";
import { liveSiteWarning } from "./store-files";
import { unsavedLostLine } from "./deleted-tabs";
import { showConfirmDialog } from "../ui/layers";
import { locateDocument } from "../services/code-services";
import { errorMessage } from "@jxsuite/schema/parse";
import { clearProblems, notify } from "../services/notify";
import type { NotifyOptions } from "../services/notify";
import { isString } from "@jxsuite/schema/guards";
import { validateComponentSlots } from "../services/component-slots";
import { reportModuleAdvice } from "../services/module-report";
import { reportPopoverProblems } from "../services/popover-report";
import { reportExpressionProblems } from "../services/expression-report";
import { getPlatform } from "../platform";
import { getGridController } from "../grid/grid-controller";
import { activeTab, openTab } from "../workspace/workspace";
import { collabReadOnly } from "../collab/collab-session";
import type { CollabParser } from "../collab/collab-session";
import { flushCanvasEdits } from "../canvas/iframe-host";
import { flushPreviewOverlay } from "../preview/preview-overlay";
import { serializeDocument } from "./serialize-document";
import { parseJsonDocument } from "@jxsuite/schema/json-layout";
import {
  formatForPath,
  formatParse,
  getFormats,
  loadFormats,
  noFormatError,
  splitFormatDocument,
} from "../format/format-host";
import type { StudioFormat } from "../format/format-host";
import type { Tab } from "../tabs/tab.js";
import { isFileTab } from "../tabs/tab";
import { markLocalWrite, noteLocalWrite } from "./fs-events";
import { saveCoEdited, saveWithBase, writesWithBase } from "./based-writes";
import { noteBufferRead } from "../project-state/buffer";
import { mediaTypeEssence } from "@jxsuite/schema/media-type";
import type { JxMutableNode } from "@jxsuite/schema/types";
import type { UsageVerb } from "../services/references";

/**
 * Parse a format-class source string into document + frontmatter + mode per the format's
 * $studio.documentMode hints.
 *
 * @param {StudioFormat} format
 * @param {string} source
 */
export async function parseFormatSource(format: StudioFormat, source: string) {
  const doc = await formatParse(format.name, source);
  return splitFormatDocument(format, doc);
}

/**
 * Parse a source string for a file path, dispatching by extension through the format registry.
 * Returns null for `.json` (native — callers JSON.parse) and throws when no format class claims the
 * extension.
 *
 * @param {string} path
 * @param {string} source
 */
export async function parseSourceForPath(path: string, source: string) {
  await loadFormats();
  const format = formatForPath(path);
  if (!format || !format.capabilities.parse) {
    throw noFormatError(path);
  }
  const result = await parseFormatSource(format, source);
  return { ...result, format };
}

/**
 * A peer's shared source text, back into the structure tree — the collab source reconciler's parser
 * (`collab/collab-session.ts`'s `configureCollabParser`, injected at studio init).
 *
 * A format file goes through its format's parser, as {@link parseSourceForPath} does. A JSON file
 * goes through `parseJsonDocument`, and the layout it read is written onto the tab: the text a peer
 * typed is also the layout this client will save in — the record is keyed by pointer and the
 * document is about to become that text's — so recording it here is what keeps the next
 * structure-to-source mirror from rewriting lines the peer never touched (issue 308). A side effect
 * rather than a return value, because the parser's contract is the document, and the reconciler may
 * still discard the parse when the canonical lock flipped while it ran; a record taken from a
 * discarded text describes the file the next parse will read, and that parse replaces it.
 *
 * @param {Tab} tab
 * @param {string} text
 */
export const parseCollabSource: CollabParser = async (tab, text) => {
  if (tab.documentPath && formatForPath(tab.documentPath)) {
    const parsed = await parseSourceForPath(tab.documentPath, text);
    // The peer's text is what this client saves against now, as `layout` is for a JSON file.
    tab.doc.source = text;
    return { document: parsed.document, frontmatter: parsed.frontmatter };
  }
  const parsed = parseJsonDocument(text, tab.documentPath ?? tab.id);
  tab.doc.layout = parsed.layout;
  /* SAFETY: a co-edited path no format class claims is a `.json` Jx document (every other path
     `ensureCollab` attaches to is a format file, handled above), and that file's schema makes its
     Top-level object a node — the object `parseJsonDocument` already states it returns. */
  return { document: parsed.document as JxMutableNode };
};

/** One `accept` group of a File System Access picker: media type → extensions, with a label. */
interface FilePickerAcceptType {
  accept: Record<string, string[]>;
  description: string;
}

/**
 * The File System Access pickers (WICG), which TypeScript's DOM lib does not declare. Only what
 * this module passes and reads is spelled out.
 */
interface FilePickerWindow {
  showOpenFilePicker: (options: {
    types: FilePickerAcceptType[];
  }) => Promise<FileSystemFileHandle[]>;
}

/** Whether this browser offers `showOpenFilePicker` (Chromium does; Firefox and Safari do not). */
function hasOpenFilePicker(
  win: Window,
): win is Window & Pick<FilePickerWindow, "showOpenFilePicker"> {
  return "showOpenFilePicker" in win;
}

/** Attach the tab's file to a notification's options, when it has one. */
function atTabPath(tab: Tab, options: NotifyOptions): NotifyOptions {
  if (tab.documentPath !== null) {
    options.path = tab.documentPath;
  }
  return options;
}

/** Open a file via the File System Access API (or fallback input). */
export async function openFile() {
  try {
    await loadFormats();
    const formats = getFormats();
    const pickerTypes: FilePickerAcceptType[] = [
      {
        accept: { "application/json": [".json"] },
        description: "Jx Component",
      },
      ...formats
        .filter((f) => f.capabilities.parse)
        .map((f) => ({
          // The essence, not the declared type: a File System Access `accept` key is a bare
          // MIME type, and `text/markdown; variant=GFM` is not one.
          accept: { [mediaTypeEssence(f.mediaType) ?? "text/plain"]: f.extensions },
          description: f.name,
        })),
    ];
    const acceptExts = [".json", ...formats.flatMap((f) => f.extensions)].join(",");

    const handleSource = async (
      name: string,
      text: string,
      handle: FileSystemFileHandle | null = null,
    ) => {
      const documentPath = handle ? await locateDocument(name) : null;
      const format = formatForPath(name);
      if (format) {
        const { document, frontmatter } = await parseFormatSource(format, text);
        const tab = openTab({
          document,
          documentPath,
          fileHandle: handle,
          frontmatter,
          id: name,
          source: text,
          sourceFormat: format.name,
        });
        // A project file's bytes just read are its buffer's base (`project-state.md` §6.1).
        if (documentPath) {
          void noteBufferRead(tab, text, documentPath);
        }
      } else if (name.endsWith(".json")) {
        // The layout travels with the document so a save writes the file back the way it was laid
        // Out (`json-layout.ts`), not the way `JSON.stringify` would lay it.
        const { document, layout } = parseJsonDocument(text, name);
        const tab = openTab({ document, documentPath, fileHandle: handle, id: name, layout });
        if (documentPath) {
          void noteBufferRead(tab, text, documentPath);
        }
      } else {
        throw noFormatError(name);
      }
      // Opening a file is stated permanently by the tab strip and the status bar's breadcrumb
      // Trail; it does not need a message that erases itself.
    };

    if (hasOpenFilePicker(window)) {
      const [handle] = await window.showOpenFilePicker({ types: pickerTypes });
      const file = await handle!.getFile();
      await handleSource(handle!.name, await file.text(), handle!);
    } else {
      // Fallback: file input
      const input = document.createElement("input");
      input.type = "file";
      input.accept = acceptExts;
      input.addEventListener("change", async () => {
        const file = input.files?.[0];
        if (!file) {
          return;
        }
        await handleSource(file.name, await file.text());
      });
      input.click();
    }
  } catch (error) {
    // A cancelled file picker is not a failure — the user withdrew the request.
    if (!(error instanceof Error && error.name === "AbortError")) {
      notify.error("Could not open the file.", {
        detail: errorMessage(error),
        source: "Open File",
      });
    }
  }
}

/**
 * Record a successful write, and raise the slot-validation warning component documents can carry.
 *
 * The success half no longer notifies at ALL. "Saved" is ambient state: the tab strip's dirty
 * marker and the Command Bar's Save state it for as long as it is true, which is strictly more
 * information than a message that said it once and erased itself.
 *
 * The warning half became a PROBLEM. A component whose slots do not line up is a thing to fix, and
 * it was previously shown for six seconds in the same grey as the word "Saved".
 */
/**
 * Who else wants to know that a document reached disk.
 *
 * **By injection**, the idiom `setSurfaceTeardown` and `setDiffRepaint` already use. The one
 * listener today is source control: a comparison is two texts read once, so it does not notice a
 * save on its own, and the file an author is most likely to save is the one they are reviewing. A
 * direct import would put `publish/source-control.ts` and the comparison opener behind it into this
 * module's graph, which is a load error for every suite that mocks the canvas host out from under
 * it.
 *
 * The listener is handed the document as well as the path, for the second listener: the live chrome
 * lane (`services/live-surfaces.ts`) re-mounts a saved surface from the document the tab just wrote
 * rather than reading the file back, which is what keeps the shipped app from ever reading its
 * chrome from disk.
 */
let _onDocumentSaved: (path: string | null, doc: JxMutableNode, tab: Tab) => void = () => {};

/** Register the save listener. Called once, from the bootstrap. */
export function setDocumentSavedListener(
  listener: (path: string | null, doc: JxMutableNode, tab: Tab) => void,
): void {
  _onDocumentSaved = listener;
}

/** What a file's failed save is filed under, so the save that works can take it off. */
const saveProblemKey = (tab: Tab): string => `save:${tab.documentPath ?? tab.id}`;

function reportSaved(tab: Tab) {
  // An earlier save of this file that failed is fixed, so its Problem goes.
  const keys = new Set([saveProblemKey(tab), `component:${tab.documentPath}`]);
  clearProblems((record) => record.key !== undefined && keys.has(record.key));
  const doc = tab.doc.document;
  _onDocumentSaved(tab.documentPath, doc, tab);
  const warning =
    isString(doc.tagName) && doc.tagName.includes("-") ? validateComponentSlots(doc) : null;
  if (warning) {
    notify.warn(
      warning,
      atTabPath(tab, {
        key: `slots:${tab.documentPath ?? tab.id}`,
        source: "Components",
        tier: "problem",
      }),
    );
  }
  /* Popover correctness, beside the slot check and for the same reason it is here: a successful
     save is the one chokepoint every edit passes through, whichever surface made it. A render-time
     lint would be the alternative and is the wrong shape — there is no render-lint pipeline, and a
     record re-filed every frame is exactly the noise `NotifyOptions.key` exists to prevent. */
  reportPopoverProblems(doc, tab.documentPath ?? undefined);
  // A chosen tag is read once, so a write to what it reads is worth a Problem (`spec.md` §19.6).
  reportExpressionProblems(doc, tab.documentPath ?? undefined);
  // And what there is to say about its modules, which is advice rather than a defect (spec.md §23.2).
  reportModuleAdvice(doc, tab.documentPath ?? undefined);
}

/**
 * Whether this tab holds a document {@link serializeDocument} can honestly produce bytes for.
 *
 * A media tab does not. `openMediaTab` gives it a STUB — `{ children: [], tagName: "div" }` —
 * because the tab model wants A DOCUMENT and a PNG is not one, and the viewer never reads it.
 * Nothing downstream knew that: `file.save` is gated on `documentOpen` alone
 * (`commands/defaults.ts`), a media tab satisfies it, and `serializeDocument`'s tail is
 * `JSON.stringify(tab.doc.document)`. So the whole of the ordinary save path ran and wrote
 * `{"children":[],"tagName":"div"}` OVER the image, through `writeFile`, with no dirty flag, no
 * confirmation and nothing to undo. The bytes were simply gone.
 *
 * **Keyed on the FILE, not on the mode**, because the mode is not the hazard. An `.svg` in its
 * `source` alternate has the same stub behind it — `canvas-render.ts`'s `sourceContent` falls
 * through to the same `JSON.stringify` when no format class claims the path — so a guard reading
 * `canvasMode === "media"` would have left the one media type that offers a text editor still able
 * to overwrite itself with a placeholder it never showed anyone. It stays keyed on the file now
 * that an image can be edited (§9.5): the Image editor writes through its own door, `saveImage`,
 * and the stub document is still not something any mode may serialize.
 */
function hasSerializableDocument(tab: Tab): boolean {
  return !isMediaFile(tab.documentPath ?? "");
}

/**
 * Save a document back to its source location. Defaults to the focused tab.
 *
 * Two things here are for the tab strip's Save-on-close, and both are what a caller that must
 * decide something afterwards needs:
 *
 * - `tab` is a PARAMETER. The × on a tab closes that tab, focused or not, and reading
 *   `activeTab.value` would have saved a different document than the one being closed.
 * - The return value says whether the work reached disk. Every failure in here is reported to the
 *   user and swallowed, which is right for ⌘S and useless to a caller that would otherwise close
 *   the tab on top of the failure.
 *
 * **A read-only collaborator has no save target, and that is a refusal rather than a fallback.**
 * Their edits never reached the Y-doc, so there is nothing for the provider to flush; and the local
 * file is the ROOM's file, so writing it here would fork the shared document behind the owner's
 * back. Both "saved" and "written anyway" are wrong answers, so the answer is `false` with the
 * reason said out loud.
 *
 * @returns Whether the document was persisted.
 */
export async function saveFile(tab: Tab | null = activeTab.value): Promise<boolean> {
  if (!tab) {
    return false;
  }
  // Text reaches the document on an idle tick, so the words still sitting in the caret's block have
  // To be committed before anything serializes it. This used to be `if (isEditing()) stopEditing()`,
  // Which was dead: editing lives in the canvas IFRAME, and `isEditing()` here reads the parent
  // Realm's copy of that module, where a session never starts. Saving mid-sentence silently wrote
  // The file without the sentence.
  await flushCanvasEdits(tab.id);
  /* THE REFUSAL COMES FIRST, and it used to come second.
     `ensureCollab` attaches a session to every tab with a `documentPath` except `project.json` —
     `.csv` included, and a `.csv` tab is exactly the kind `grid-panel.ts` provisions a controller
     for. So a read-only collaborator on a co-edited sheet took the grid branch above this line,
     `grid.save()` wrote the ROOM's file to disk behind the owner's back, and `!tab.doc.dirty`
     reported it as a save — the precise outcome the paragraph above says this function prevents.
     A refusal that any earlier branch can step in front of is not a refusal, so nothing may
     precede it except `flushCanvasEdits`, which commits the caret's block and writes nothing. */
  if (collabReadOnly(tab)) {
    notify.warn(
      `You have read access to this session — changes to ${tab.documentPath ?? "this document"} ` +
        `stay in your browser and cannot be saved.`,
      atTabPath(tab, {
        action: "file.save",
        key: `save.readOnly:${tab.documentPath ?? tab.id}`,
        source: "Collaboration",
      }),
    );
    return false;
  }
  /* A media file has no document behind it (see {@link hasSerializableDocument}), and the refusal is
     said out loud rather than returned quietly: a ⌘S that does nothing at all is indistinguishable
     from one that worked. `warn` rather than `error` — nothing is broken and there is nothing to fix;
     the file is simply not the kind of thing Save writes. */
  if (!hasSerializableDocument(tab)) {
    /* An image with an edit has a write of its own (§9.5), and ⌘S is the same key for the same
       intent there. Asked by the edit as well as the mode, so the close prompt's Save writes a
       pending crop even from the read-only viewer it was left behind in. */
    if (canvasModeOfTab(tab) === IMAGE_MODE || imageEditorDirty(tab)) {
      return saveImage(tab);
    }
    notify.warn(
      `${tab.documentPath ?? "This file"} is a media file, so there is no document for Save to write.`,
      atTabPath(tab, {
        key: `save.notADocument:${tab.documentPath ?? tab.id}`,
        source: "Save",
      }),
    );
    return false;
  }
  /* Text that still does not parse is only in the Code view's buffer. Writing the tab would put the
     old bytes back and call that a save. */
  if (tab.doc.unread !== null) {
    notify.warn(
      `${tab.documentPath ?? tab.id} still has an error, so it was not saved. Fix it in Code view.`,
      atTabPath(tab, { key: saveProblemKey(tab), source: "Save", tier: "problem" }),
    );
    return false;
  }
  // Grid tabs batch-save through their controller (per-source commit semantics, not a doc write).
  const grid = getGridController(tab);
  if (grid) {
    await grid.save();
    // A batch commit keeps failed rows dirty and mirrors that onto the tab, so the buffer's own
    // Verdict is the answer — there is nothing more honest to report here.
    return !tab.doc.dirty;
  }
  try {
    /* A co-edited tab persists through its provider (a direct file write would reset the room), and a
       room whose file changed under its unsaved edits asks the author first (§6.1). */
    if (tab.documentPath) {
      const room = await saveCoEdited(tab, tab.documentPath);
      if (room !== null) {
        if (room) {
          reportSaved(tab);
        }
        return room;
      }
    }
    const output = await serializeDocument(tab);

    if (tab.documentPath) {
      const platform = getPlatform();
      if (writesWithBase(platform)) {
        /* Against the tab's base (`project-state.md` §6.1): a file another writer changed is a
           conflict the author resolves before anything is written, and the save's echo is
           recognised by its write id. */
        if (!(await saveWithBase(tab, tab.documentPath, output))) {
          return false;
        }
      } else {
        /* The save's own echo reloads nothing: with a project state subscription it is recognised
           by its bytes (§9.2). Without one the save is unmarked, as it always was. */
        noteLocalWrite(tab.documentPath, output);
        await platform.writeFile(tab.documentPath, output);
        tab.doc.dirty = false;
        // The bytes just written are the buffer's base now.
        void noteBufferRead(tab, output, tab.documentPath);
      }
      if (tab.doc.sourceFormat !== null) {
        tab.doc.source = output;
      }
      /* Retract the unsaved bytes NOW rather than a debounce later. The write also reaches the
         backend's filesystem watcher, and a live preview coalesces both into one reload only if
         they arrive together — otherwise a save costs two. */
      void flushPreviewOverlay();
      reportSaved(tab);
      return true;
    }
    if (tab.fileHandle && "createWritable" in tab.fileHandle) {
      const writable =
        await /**
         * @type {{
         *   createWritable: () => Promise<{
         *     write: (s: string) => Promise<void>;
         *     close: () => Promise<void>;
         *   }>;
         * }}
         */ tab.fileHandle.createWritable();
      await writable.write(output);
      await writable.close();
      tab.doc.dirty = false;
      if (tab.doc.sourceFormat !== null) {
        tab.doc.source = output;
      }
      reportSaved(tab);
      return true;
    }
    notify.warn("This document has no save target — use Export.", { key: "save.noTarget" });
  } catch (error) {
    if (!(error instanceof Error && error.name === "AbortError")) {
      notify.error(
        `Could not save ${tab.documentPath ?? tab.id}.`,
        atTabPath(tab, {
          action: "file.save",
          detail: errorMessage(error),
          key: saveProblemKey(tab),
          source: "Save",
        }),
      );
    }
  }
  return false;
}

/** Media type for a downloaded file, from its extension; plain text for anything unknown. */
function downloadMediaType(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  const known = new Map([
    ["csv", "text/csv"],
    ["json", "application/json"],
    ["md", "text/markdown"],
    ["tsv", "text/tab-separated-values"],
  ]);
  return (ext && known.get(ext)) || "text/plain";
}

/**
 * Download a file tab's current text to the person's disk.
 *
 * A grid answers with the file as it would be saved, pending edits included; every other view
 * serializes the document. Nothing is written to the project and the tab's dirty flag is left
 * alone.
 */
export async function downloadFile(tab: Tab): Promise<void> {
  if (!isFileTab(tab) || !tab.documentPath) {
    return;
  }
  try {
    const text =
      (await getGridController(tab)?.serializeForSource()) ?? (await serializeDocument(tab));
    const name = tab.documentPath.split("/").pop() ?? "download";
    const url = URL.createObjectURL(new Blob([text], { type: downloadMediaType(name) }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    notify.error(`Could not download ${tab.documentPath}.`, {
      detail: errorMessage(error),
      source: "Download",
    });
  }
}

/** Ask the person for one file; resolves `null` when the picker is dismissed. */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}

/**
 * Replace a file tab's file with one the person picks, then show the new contents.
 *
 * The file is written straight to the project, so unsaved edits in the tab are discarded and the
 * person is asked first. An open grid reloads its rows from the new file.
 */
export async function uploadFile(tab: Tab): Promise<void> {
  const path = tab.documentPath;
  if (!isFileTab(tab) || !path) {
    return;
  }
  const name = path.split("/").pop() ?? path;
  const ext = name.includes(".") ? `.${name.split(".").pop()}` : "";
  const file = await pickFile(ext);
  if (!file) {
    return;
  }
  if (tab.doc.dirty) {
    const confirmed = await showConfirmDialog(
      `Replace ${name}`,
      `Unsaved changes in ${name} will be discarded and the file replaced with ${file.name}.`,
      { confirmLabel: "Replace", destructive: true },
    );
    if (!confirmed) {
      return;
    }
  }
  try {
    const text = await file.text();
    markLocalWrite(path, text);
    await getPlatform().writeFile(path, text);
    tab.doc.dirty = false;
    const grid = getGridController(tab);
    if (grid) {
      grid.buffer.reset();
      await grid.refresh();
    }
    // Lazily: `files.ts` imports this module's neighbours, and a static edge would close the cycle.
    const { reloadFileInTab } = await import("./files");
    await reloadFileInTab(path);
    notify.success(`Replaced ${name} with ${file.name}.`);
  } catch (error) {
    notify.error(`Could not replace ${path}.`, {
      detail: errorMessage(error),
      source: "Upload",
    });
  }
}

// ─── Destructive confirmations ───────────────────────────────────────────────

/**
 * The reference sentence a destructive dialog carries, or `""` when there is nothing to say.
 *
 * The query is awaited BEFORE the dialog opens rather than rendered into it and filled in later: a
 * confirm button that becomes truthful two frames after the user has already pressed it is the same
 * defect as not counting at all.
 *
 * **A media file is asked about through the media index, and that is not a refinement.** The
 * generic sweep compares each authored reference's RESOLVED path to the path it was asked about,
 * and a media file's authored ref usually resolves somewhere else: `public/hero.jpg` is written
 * `/hero.jpg` and resolves to `hero.jpg`; an asset inside a collection whose `source` is not
 * already `content/<type>/` is addressed at its asset mount and resolves under that prefix. Asking
 * the generic index about the file on disk returns a confident zero for both, which is the one
 * answer a delete dialog must never invent. `media-usage.ts` asks every authored form and unions
 * the answers — and reports **unknown** when a lane cannot be counted, rather than totalling the
 * lanes that could.
 *
 * @param path - The file about to be deleted or renamed.
 * @param verb - Which way the references go. A rename repairs them; a delete breaks them.
 */
async function usageLine(path: string, verb: UsageVerb): Promise<string> {
  if (isMediaFile(path)) {
    return usageWarning(await loadMediaUsages(path), verb) ?? "";
  }
  const state = await loadUsages({ path });
  // A reference field holds an entry's id, which the file query above cannot see.
  // Lazily, for the same reason `files.ts` is: the collection reader imports this module.
  const { entryReferrers } = await import("../content/referrers");
  const referrers = await entryReferrers(path);
  if (referrers.length === 0) {
    return usageWarning(state, verb) ?? "";
  }
  const noFiles = state.status === "ready" && state.result.files.length === 0;
  return sentences(noFiles ? "" : (usageWarning(state, verb) ?? ""), referrerLine(referrers, verb));
}

/** What happens to the entries that name this one by id. */
function referrerLine(ids: string[], verb: UsageVerb): string {
  const shown = ids.slice(0, 5).join(", ") + (ids.length > 5 ? ", …" : "");
  const who = ids.length === 1 ? "1 entry names" : `${ids.length} entries name`;
  const then =
    verb === "delete"
      ? "The reference will point at nothing."
      : "The reference is not updated, so change it there afterwards.";
  return `${who} it in a reference field (${shown}). ${then}`;
}

/** The sentences there are, as one paragraph. */
function sentences(...parts: string[]): string {
  return parts.filter((part) => part !== "").join(" ");
}

/**
 * Confirm deleting a file, stating what it breaks and what survives.
 *
 * @param file - Its display name and project-relative path.
 * @returns Whether the user confirmed.
 */
export async function confirmFileDelete(file: { name: string; path: string }): Promise<boolean> {
  const consequence = await usageLine(file.path, "delete");
  const question = sentences(
    `Delete ${file.name}? This cannot be undone.`,
    liveSiteWarning(file.path, "delete"),
    unsavedLostLine([file.path]),
  );
  // `showDialog`'s generic widens to unknown through the confirm wrapper; the dialog only ever
  // Resolves true/false, and Boolean() is the narrowing that says so without a cast.
  return Boolean(
    await showConfirmDialog("Delete File", sentences(question, consequence), {
      confirmLabel: "Delete",
      destructive: true,
    }),
  );
}

/**
 * The explanatory copy above a rename field — where the file's references go when it moves.
 *
 * A rename is not a delete and must not read like one: the refactor pass rewrites every reference
 * it finds, so the honest sentence is "N references will be updated automatically", and the count
 * is there to say how much work is silently being done on the user's behalf.
 *
 * @param path - The file about to be renamed.
 * @param verb - `"rename"`, or `"convert"` when the bytes change with the name.
 */
export async function renamePromptMessage(
  path: string,
  verb: "rename" | "convert" = "rename",
): Promise<string | undefined> {
  const message = sentences(await usageLine(path, verb), liveSiteWarning(path, "rename"));
  return message === "" ? undefined : message;
}
