/// <reference lib="dom" />
/**
 * The Media workspace's library: the project's media, filtered, searched, sorted and acted on.
 *
 * One flow, two modes (studio.md §22.6). In **manage** mode it is the Media home tab: filters on
 * the left, a grid of tiles in the middle, and the selected file's detail on the right, with
 * **Replace**, **Open in viewer**, **Rename**, **Duplicate** and **Delete**. In **pick** mode it is
 * the full-size media picker (§9.3), the same surface inside a `jx-dialog` whose footer answers
 * Cancel or Use <file>; the compact popover's **Browse all media…** opens it
 * (`ui/media-picker.ts`).
 *
 * **What it lists is `ui/media-picker.ts`'s listing**, `public/**` and every collection's
 * `images/**`, so the workspace, the pickers and the Site panel cannot disagree about what exists.
 * Metadata comes from the listing (`files/media-meta.ts`), and usage from the reference index
 * (`files/media-usage.ts`), asked about the selected file when it is selected and about every file
 * only when the reader asks for **Unused**.
 *
 * **A file's alt text and tags are the file's own** (`files/media-record.ts`): read out of its
 * bytes, and written back into them when the detail pane's fields commit. Missing alt text, the
 * Tags section and a search's alt-text and tag matches are answered from those records, read in the
 * background once while a library is mounted (two files at a time) and kept until a file's bytes
 * change; their counts stay blank until every file that can hold a record has been read.
 *
 * **A library looks at one location**: the project, or a folder of an external store it declares
 * (`media/media-backend.ts`, specs/storage.md §9). A store's folder is read a page at a time, so
 * its counts wait for the last page, and the two sweeps, Unused and the records, are the project's
 * alone: over a store each would be a request per file. Studio reads a store and does not write to
 * one. Upload and the verbs that change a file are drawn there while the store allows them.
 *
 * **Unused is asked for, never assumed.** The sweep starts the first time the filter is chosen,
 * runs one query at a time, stops when no library shows the filter any more, and the count stays
 * blank until the last answer is in. A file whose query failed is never counted as unused, and a
 * host with no reference index draws no Unused filter at all: a confident zero is the one answer a
 * delete must never be prompted by.
 *
 * **An upload goes where the library looks**: into the folder of a store it shows, and otherwise
 * into the project. There an upload with no context lands in `public/media/` (`DEFAULT_MEDIA_DIR`):
 * the Media home has no document, so its uploads do. The pick dialog answers a field of the active
 * document, so it uploads where that document's own uploads go (`uploadDirFor`: a collection entry
 * keeps its media in `content/<c>/images/`). Either way the destination is named on the Upload
 * label before the drop, only files the listing will show are uploaded, and the first upload is
 * selected at once, so the detail pane describes it, and its tile scrolls into view, the moment the
 * re-read listing has it. **Replace** is the one overwrite (`replaceAsset`), offered only files of
 * the replaced one's own type; **Rename** keeps the file's folder and format and refuses a name
 * already taken, and **Duplicate** copies the bytes on disk to a new name beside it (both studio.md
 * §9.3); **Delete** goes through the same confirmation as every delete, which states the usage line
 * (`files/file-ops.ts`), and a delete that empties an upload destination (`public/media/`, a
 * collection's `images/`) takes the folder the upload created with it.
 *
 * **This module is the flow; `surfaces/media-library.json` is the markup.** Every decision is made
 * here and handed to the document as strings and discriminants.
 *
 * @docs studio/projects/media
 */

import { errorMessage } from "@jxsuite/schema/parse";
import { getPlatform } from "../platform";
import { notify } from "../services/notify";
import { invalidateUsages, onUsagesInvalidated, usagesSupported } from "../services/references";
import { overlayRegion, paneRegion } from "../ui/regions";
import { layerHost, showPromptDialog } from "../ui/layers";
import { rectOf } from "../utils/geometry";
import { activeTab, closeTab, workspace } from "../workspace/workspace";
import { createPreviewObserver } from "../browse/library-preview";
import {
  DEFAULT_MEDIA_DIR,
  announceMediaChanged,
  duplicateAsset,
  isUploadDestination,
  joinDir,
  mediaRenameRefusal,
  replaceAccept,
  replaceAsset,
  uploadAccept,
  uploadAssets,
  uploadDirFor,
  uploadPlace,
} from "../files/media-upload";
import { canChangeMedia, removeStoreFile, storeAllows } from "../files/store-files";
import {
  loadMediaMeta,
  mediaMetaSettled,
  mediaMetaSummary,
  peekMediaMeta,
  recordImageSize,
} from "../files/media-meta";
import { baseName, dirName, previewFileSrc, storeFileRef } from "../files/media-paths";
import {
  locationOfFile,
  mediaStores,
  namesBeside,
  onStoresChanged,
  openStoreFolder,
  pickLocation,
  readMoreOf,
  rememberPickLocation,
  resetMediaStores,
  storeFolder,
  storeWriteRefused,
  thumbFileSrc,
} from "./media-backend";
import type { StoreDir } from "../files/media-paths";
import type { MediaFolder, StoreFolder } from "./media-backend";
import { forgetVersions } from "../files/asset-versions";
import { loadMediaUsages, peekMediaUsages } from "../files/media-usage";
import {
  canHoldMediaRecord,
  forgetMediaRecord,
  loadMediaRecord,
  mediaRecordsSupported,
  onMediaRecordsChanged,
  peekMediaRecord,
  resetMediaRecords,
  sameMediaRecord,
  saveMediaRecord,
} from "../files/media-record";
import { xmpFormatOf } from "@jxsuite/site/xmp-containers";
import { onProjectMediaChange, projectMediaFiles } from "../ui/media-picker";
import { loadFontInfo, peekFontInfo } from "../files/font-meta";
import { openMenu } from "../surfaces/menu";
import {
  canDuplicateMedia,
  canEditImage,
  canRenameMedia,
  mediaWriteRefused,
  openImageEditor,
  openMediaTab,
} from "./media-open";
import { imageEditorAllowsReplace, imageFileChanged } from "./image-editor";
import { factsLine, mediaStageFor, specimenOf, usageOf } from "./media-pane";
import {
  MEDIA_FILTERS,
  MEDIA_SORTS,
  filterCounts,
  focusAt,
  focusPercent,
  focusWithAxis,
  gridColumns,
  gridStep,
  isMediaFilterKey,
  isMediaSortKey,
  isRecordFilter,
  matchesQuery,
  mediaFilterLabel,
  passesFilter,
  tagCounts,
  tagFilterKey,
  tagOfFilter,
  visibleMedia,
} from "./media-library-model";
import { mountMediaLibrarySurface } from "../surfaces/media-library";
import { MEDIA_PICK_SLOT, openMediaPickDialogSurface } from "../surfaces/media-pick-dialog";
import type {
  FilterAnswers,
  LibraryMediaFile,
  MediaFilterKey,
  MediaSortKey,
} from "./media-library-model";
import type { MediaRecord } from "../files/media-record";
import type { MediaFileKind } from "../files/media-upload";
import type { ProjectMediaFile } from "../ui/media-picker";
import type {
  FileInputRole,
  MediaFilterRow,
  MediaLibraryMode,
  MediaLibrarySurfaceHandle,
  MediaLibraryView,
  MediaTileRow,
} from "../surfaces/media-library";
import type { MediaPickDialogHandle } from "../surfaces/media-pick-dialog";
import type { MenuHandle, MenuRowProjection } from "../surfaces/menu";
import type { PreviewObserver } from "../browse/library-preview";
import type { Tab } from "../tabs/tab";
import type { CanvasSurface } from "../canvas/canvas-surface";
import type * as FileOpsModule from "../files/file-ops";
import type * as FilesModule from "../files/files";
import { ariaBoolean, shownWhen } from "../ui/surface-states";
import type { Axis } from "@jxsuite/ui/behaviors/color-area";

/** The canvas mode the Media home tab draws under (`workspace/workspace-ids.ts`). */
export const MEDIA_HOME_MODE = "media-home";

/** The kit glyph a file with no picture of its own is drawn with. */
const KIND_GLYPH: Readonly<Record<MediaFileKind, string>> = {
  audio: "play",
  document: "file-text",
  font: "text-aa",
  image: "image",
  video: "play",
};

/** The word a tile says about a file nothing has been measured about yet. */
const KIND_WORD: Readonly<Record<MediaFileKind, string>> = {
  audio: "Audio",
  document: "Document",
  font: "Font",
  image: "Image",
  video: "Video",
};

// ─── What the reader chose ───────────────────────────────────────────────────

/** A library's own choices: where it looks, the filter, the search, the sort and the selection. */
interface LibraryChoice {
  /** The store folder it shows, or `null` for the project's own media. */
  location: StoreDir | null;
  filter: MediaFilterKey;
  query: string;
  sort: MediaSortKey;
  selected: string | null;
}

/**
 * The Media home's choices, shared by every pane that shows it and written by `media.browse`, so a
 * command can say "show me the unused images" without knowing which pane will draw the answer.
 */
const homeChoice: LibraryChoice = {
  filter: "all",
  location: null,
  query: "",
  selected: null,
  sort: "newest",
};

/** A file the commands asked to open the picker for, once the input that opens it exists. */
interface PendingPicker {
  role: FileInputRole;
  /** For a replace: the file it replaces, which must be the selection when the input appears. */
  file: string | null;
}

let _pendingPicker: PendingPicker | null = null;

// ─── Unused ──────────────────────────────────────────────────────────────────

/** The files nobody references, once every file's question has settled; `null` before. */
let _unused: Set<string> | null = null;
/** How far the sweep has got, for the line the grid shows while it runs. */
let _sweepDone = 0;
let _sweepTotal = 0;
let _sweepRunning = false;
/** Bumped when the listing moves, so a sweep over the old listing cannot land. */
let _sweepEpoch = 0;

/** Forget the sweep: the listing it was over has changed. */
function resetUnused(): void {
  _unused = null;
  _sweepRunning = false;
  _sweepDone = 0;
  _sweepTotal = 0;
  _sweepEpoch += 1;
}

/** Whether a live library still shows Unused: the one reader the sweep is running for. */
function unusedWanted(): boolean {
  return [..._mounts].some((mount) => !mount.disposed && mount.choice.filter === "unused");
}

/**
 * Ask the usage index about every file, one at a time, and settle {@link _unused}.
 *
 * One query in flight at a time. The backend reads the project's references once and answers each
 * question from that index (`@jxsuite/server/refactor`), so the first question pays for the sweep
 * and the rest are filters over it; a burst of concurrent first questions would only queue behind
 * it. The sweep stops the moment no library shows Unused any more: a reader who left the filter is
 * not owed the rest of the answer, and every question already answered stays cached for the next
 * time the filter is chosen.
 */
async function sweepUnused(files: readonly ProjectMediaFile[]): Promise<void> {
  if (_sweepRunning || _unused !== null || !usagesSupported()) {
    return;
  }
  const epoch = _sweepEpoch;
  _sweepRunning = true;
  _sweepDone = 0;
  _sweepTotal = files.length;
  const unused = new Set<string>();
  for (const file of files) {
    const state = await loadMediaUsages(file.file);
    if (epoch !== _sweepEpoch) {
      return;
    }
    if (!unusedWanted()) {
      resetUnused();
      return;
    }
    if (state.status === "ready" && state.result.files.length === 0) {
      unused.add(file.file);
    }
    _sweepDone += 1;
    redrawAll();
  }
  _unused = unused;
  _sweepRunning = false;
  redrawAll();
}

// ─── Records ─────────────────────────────────────────────────────────────────

/** Whether every file that can hold a record has been read since the listing last moved. */
let _recordsSettled = false;
let _recordSweepRunning = false;
let _recordsDone = 0;
let _recordsTotal = 0;
/** Bumped when the listing moves, so a sweep over the old listing cannot settle the new one. */
let _recordEpoch = 0;
/** Files whose record is being written: their fields wait for the write. */
const _saving = new Map<string, MediaRecord>();

/** How many files the record sweep reads at once: enough to overlap the round trips, no more. */
const RECORD_READS = 2;

function resetRecordSweep(): void {
  _recordsSettled = false;
  _recordSweepRunning = false;
  _recordsDone = 0;
  _recordsTotal = 0;
  _recordEpoch += 1;
}

/** Whether any library is still mounted: the only reader the record sweep runs for. */
function recordsWanted(): boolean {
  return [..._mounts].some((mount) => !mount.disposed);
}

/**
 * Read every listed file's record, {@link RECORD_READS} at a time, and settle the record filters.
 *
 * Each read is cached by `files/media-record.ts` against the file's stamp, so a sweep after the
 * listing moves re-reads only the files that changed. It stops when the last library goes, keeping
 * what it read.
 */
async function sweepRecords(files: readonly ProjectMediaFile[]): Promise<void> {
  if (_recordSweepRunning || _recordsSettled || !mediaRecordsSupported()) {
    return;
  }
  const epoch = _recordEpoch;
  _recordSweepRunning = true;
  const queue = files.filter((file) => canHoldMediaRecord(file.file));
  _recordsDone = 0;
  _recordsTotal = queue.length;
  const reader = async (): Promise<void> => {
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      await loadMediaRecord(file.file);
      if (epoch !== _recordEpoch || !recordsWanted()) {
        return;
      }
      _recordsDone += 1;
    }
  };
  await Promise.all(Array.from({ length: RECORD_READS }, reader));
  if (epoch !== _recordEpoch) {
    return;
  }
  _recordSweepRunning = false;
  if (recordsWanted()) {
    _recordsSettled = true;
    redrawAll();
  }
}

/** What the filters can answer right now: the usage sweep's set and every record read so far. */
function filterAnswers(): FilterAnswers {
  const records = new Map<string, MediaRecord>();
  for (const file of projectMediaFiles() ?? []) {
    const state = peekMediaRecord(file.file);
    if (state.status === "ready") {
      records.set(file.file, state.record);
    }
  }
  return { records, recordsSettled: _recordsSettled, unused: _unused };
}

// ─── Mounts ──────────────────────────────────────────────────────────────────

interface LibraryMount {
  mode: MediaLibraryMode;
  /** Pick mode for a field that holds a picture: only images are offered. */
  images: boolean;
  choice: LibraryChoice;
  /** The pane id, or `null` for the pick dialog. */
  paneId: string | null;
  region: string;
  handle: MediaLibrarySurfaceHandle | null;
  dropActive: boolean;
  /** Tiles that have scrolled into view, whose thumbnails may load. */
  visible: Set<string>;
  tiles: Map<string, HTMLElement>;
  grid: HTMLElement | null;
  /**
   * Every file input the document has created for each role, pruned of the ones it has dropped.
   * Upload has two placements (the toolbar's and the empty state's), and the empty state's is gone
   * the moment the first file lands: a single slot would keep pointing at it.
   */
  inputs: { upload: Set<HTMLInputElement>; replace: Set<HTMLInputElement> };
  /** Where this mount's uploads land: `public/media/` at home, the field's document's in a pick. */
  uploadDir: string;
  /** A pending sweep of nodes the document dropped (detached tiles, old inputs). */
  sweepTimer: ReturnType<typeof setTimeout> | null;
  observer: PreviewObserver;
  /** Pick mode: what a use commits. */
  onPick: ((file: ProjectMediaFile) => void) | null;
  /** Pick mode: tell the dialog the selection moved, so its footer can say what Use will use. */
  onSelect: (() => void) | null;
  /**
   * A file to scroll into view once its tile is drawn: an upload, which the re-read listing may not
   * hold yet when it is selected, and which a sort can place anywhere in the grid.
   */
  reveal: string | null;
  /**
   * Whether {@link reveal}'s tile also takes the keyboard. A rename and a duplicate draw a NEW tile
   * for the file the reader was on, and the focus they left on the old one is gone with it.
   */
  revealFocus: boolean;
  /**
   * Whether the keyboard is owed to this library's tab stop ({@link focusMediaHome}) and no tile
   * has been drawn to take it yet: a home mounted before its listing has arrived has no tiles.
   */
  focusOwed: boolean;
  disposed: boolean;
}

/** Every live library, so a listing, a sweep or a measurement can repaint them all. */
const _mounts = new Set<LibraryMount>();

/** The library mounted in each pane, keyed by pane id, as `media/media-pane.ts` keys its viewers. */
const _panes = new Map<string, { tabId: string; wrap: HTMLElement; mount: LibraryMount }>();

/** Panes whose next library takes the keyboard on its tab stop ({@link focusMediaHome}). */
const _focusOnMount = new Set<string>();

let _unsubscribe: (() => void) | null = null;

/**
 * Listen while any library is mounted, and stop when the last one goes: to the listing, and to the
 * usage index. Either moving invalidates the Unused set. A document saved with a new `<img src>`
 * moves only the second, so listening to the listing alone left a referenced file under Unused, the
 * one list a reader deletes from.
 */
function listen(): void {
  if (_unsubscribe !== null) {
    return;
  }
  const forget = (): void => {
    resetUnused();
    redrawAll();
  };
  const stopListing = onProjectMediaChange(() => {
    // A file added, removed or rewritten: the sweep re-reads what changed, from its cache.
    resetRecordSweep();
    forget();
  });
  const stopUsages = onUsagesInvalidated(forget);
  // A record landing repaints once per burst, not once per file of a sweep.
  const stopRecords = onMediaRecordsChanged(() => {
    for (const mount of _mounts) {
      scheduleRedraw(mount);
    }
  });
  const stopStores = onStoresChanged(redrawAll);
  _unsubscribe = () => {
    stopStores();
    stopListing();
    stopUsages();
    stopRecords();
  };
}

function unlistenIfIdle(): void {
  if (_mounts.size === 0 && _unsubscribe) {
    _unsubscribe();
    _unsubscribe = null;
  }
}

function redraw(mount: LibraryMount): void {
  if (!mount.disposed) {
    mount.handle?.update(libraryView(mount));
    // A pick dialog's footer names what Use will use, which a search or a filter can take away.
    mount.onSelect?.();
    revealPending(mount);
    // On the frame's next turn: the projection just assigned is what draws the tiles.
    if (mount.focusOwed) {
      queueMicrotask(() => serveOwedFocus(mount));
    }
    scheduleSweep(mount);
  }
}

/**
 * Scroll the pending {@link LibraryMount.reveal} file's tile into view, once it is in the document.
 * Like the focus move, it reaches only for the tile the surface announced.
 */
function revealPending(mount: LibraryMount): void {
  const file = mount.reveal;
  const tile = file === null ? undefined : mount.tiles.get(file);
  if (tile?.isConnected) {
    mount.reveal = null;
    tile.scrollIntoView({ block: "nearest" });
    if (mount.revealFocus) {
      mount.revealFocus = false;
      tile.focus();
    }
  }
}

/**
 * Once a repaint has settled, give back what the document dropped: tiles a filter, a search or a
 * sort removed (the preview observer still watches every one that never scrolled into view, the
 * leak `browse/library-preview.ts` documents), and inputs a `$switch` took away.
 */
function scheduleSweep(mount: LibraryMount): void {
  // A disposed mount has nothing left to give back, and `disposeMount` clears a pending sweep.
  if (mount.sweepTimer !== null || mount.disposed) {
    return;
  }
  mount.sweepTimer = setTimeout(() => {
    mount.sweepTimer = null;
    mount.observer.releaseDetached();
    for (const [file, tile] of mount.tiles) {
      if (!tile.isConnected) {
        mount.tiles.delete(file);
      }
    }
    for (const inputs of [mount.inputs.upload, mount.inputs.replace]) {
      for (const input of inputs) {
        if (!input.isConnected) {
          inputs.delete(input);
        }
      }
    }
  }, 0);
}

/** The first of a role's inputs still in the document, or `null`. */
function connectedInput(inputs: ReadonlySet<HTMLInputElement>): HTMLInputElement | null {
  return [...inputs].find((input) => input.isConnected) ?? null;
}

function redrawAll(): void {
  for (const mount of _mounts) {
    redraw(mount);
  }
}

function disposeMount(mount: LibraryMount): void {
  mount.disposed = true;
  if (mount.sweepTimer !== null) {
    clearTimeout(mount.sweepTimer);
    mount.sweepTimer = null;
  }
  mount.inputs.upload.clear();
  mount.inputs.replace.clear();
  mount.observer.destroy();
  mount.handle?.dispose();
  mount.handle = null;
  mount.tiles.clear();
  _mounts.delete(mount);
  unlistenIfIdle();
}

// ─── The projection ──────────────────────────────────────────────────────────

/** The store folder a choice looks at, or `null` for the project (or a store since removed). */
function folderOf(choice: LibraryChoice): StoreFolder | null {
  return choice.location !== null && mediaStores().includes(choice.location.store)
    ? storeFolder(choice.location)
    : null;
}

/** The files a choice's location holds, or `null` while they are still being read. */
function filesAt(choice: LibraryChoice): readonly ProjectMediaFile[] | null {
  const folder = folderOf(choice);
  if (folder === null) {
    return projectMediaFiles();
  }
  return folder.status === "loading" ? null : folder.files;
}

/** The folder a mount shows, which is where its uploads go: a folder of a store, or its own. */
function uploadDirOf(mount: LibraryMount): string {
  const { location } = mount.choice;
  if (location === null || folderOf(mount.choice) === null) {
    return mount.uploadDir;
  }
  return joinDir(`storage/${location.store}`, location.dir).replace(/\/$/, "");
}

/** Whether files can be added where a choice looks. */
function canAddTo(choice: LibraryChoice): boolean {
  return (
    folderOf(choice) === null ||
    (choice.location !== null && storeAllows(choice.location.store, "write"))
  );
}

/** The folders a mount lists above its files, in name order, narrowed by the search. */
function foldersOf(mount: LibraryMount): MediaFolder[] {
  const listed = folderOf(mount.choice)?.folders ?? [];
  return listed
    .filter((folder) => matchesQuery(folder, mount.choice.query))
    .toSorted((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** The listing a mount offers, as read, and as the model reads it. */
interface LibraryListing {
  /** `null` while the listing is still being read. */
  listed: readonly ProjectMediaFile[] | null;
  files: LibraryMediaFile[];
}

/** The listing as the model reads it, narrowed to images for an image picker. */
function libraryFiles(mount: LibraryMount): LibraryListing {
  const listing = filesAt(mount.choice);
  const listed =
    listing === null ? null : mount.images ? listing.filter((f) => f.isImage) : listing;
  const files = (listed ?? []).map((file) => {
    const meta = peekMediaMeta(file.file);
    const model: LibraryMediaFile = {
      bytes: meta?.bytes ?? null,
      file: file.file,
      kind: file.kind,
      modified: meta?.modified ?? null,
      name: file.name,
    };
    return Object.assign(model, fontTitle(file.file));
  });
  return { files, listed };
}

/** The title a font file has been read to carry, as the model's optional member. */
function fontTitle(file: string): { title?: string } {
  const info = peekFontInfo(file);
  return info ? { title: info.title } : {};
}

/** The filters a mount offers: an image picker has only images to filter. */
function offeredFilters(mount: LibraryMount): typeof MEDIA_FILTERS {
  // Both are answered by asking about every file, which a store's folder is not read for.
  const swept = folderOf(mount.choice) === null;
  return MEDIA_FILTERS.filter(
    (filter) =>
      (filter.key !== "unused" || (swept && usagesSupported())) &&
      (filter.key !== "missing-alt" || (swept && mediaRecordsSupported())) &&
      (!mount.images ||
        filter.key === "image" ||
        filter.key === "missing-alt" ||
        filter.key === "unused"),
  );
}

/** The entry each selection last resolved to, to stand in while its listing is read again. */
const _lastSelected = new WeakMap<LibraryChoice, ProjectMediaFile>();

/**
 * The selected file, when the grid shows it: the listing still has it, the mount offers it, and the
 * filter and the search keep it.
 *
 * The selection itself is kept (clearing the search brings the file back, still selected), but the
 * detail pane and a pick's **Use** follow the grid: describing, or committing, a file the reader's
 * own search has just hidden is acting on something no longer on screen.
 */
export function selectedEntry(mount: {
  choice: LibraryChoice;
  images: boolean;
}): ProjectMediaFile | null {
  const { filter, query, selected } = mount.choice;
  if (selected === null) {
    return null;
  }
  const files = filesAt(mount.choice);
  /* A write drops the listing and reads it again. Without the stand-in the details would come down
     for that read, and take the focused field with them. */
  const last = _lastSelected.get(mount.choice);
  const entry =
    files === null
      ? last?.file === selected
        ? last
        : null
      : (files.find((file) => file.file === selected) ?? null);
  if (entry !== null) {
    _lastSelected.set(mount.choice, entry);
  }
  if (entry === null || (mount.images && !entry.isImage)) {
    return null;
  }
  const modelled: LibraryMediaFile = {
    bytes: null,
    file: entry.file,
    kind: entry.kind,
    modified: null,
    name: entry.name,
    ...fontTitle(entry.file),
  };
  const answers = filterAnswers();
  /* While a file is being written its answers are being read again, and a filter that has none yet
     would take the details, and the focused field, down for the length of the write. */
  return _saving.has(entry.file) ||
    (passesFilter(modelled, filter, answers) &&
      matchesQuery(modelled, query, answers.records.get(entry.file)))
    ? entry
    : null;
}

/** What the grid says in place of tiles. */
interface EmptyTexts {
  emptyTitle: string;
  emptyDetail: string;
}

function emptyTexts(mount: LibraryMount, total: number): EmptyTexts {
  const folder = folderOf(mount.choice);
  if (folder?.status === "failed") {
    return {
      emptyDetail: folder.error,
      emptyTitle: `“${mount.choice.location?.store}” could not be read`,
    };
  }
  if (folder?.more) {
    return {
      emptyDetail: "Only part of this folder has been read. Show more to look further.",
      emptyTitle: "Nothing to show yet",
    };
  }
  if (folder && total === 0) {
    return {
      emptyDetail: canAddTo(mount.choice)
        ? `Upload files or drop them anywhere here. They are saved in ${uploadPlace(uploadDirOf(mount))}.`
        : "Files added to the store are listed here the next time the folder is opened.",
      emptyTitle: mount.images ? "No images in this folder" : "No media in this folder",
    };
  }
  if (total === 0) {
    return {
      emptyDetail: `Upload files or drop them anywhere here. They are saved under ${uploadPlace(mount.uploadDir)}, and anything already under public/ or a collection's images/ folder is listed here too.`,
      emptyTitle: mount.images ? "No images yet" : "No media yet",
    };
  }
  const { filter, query } = mount.choice;
  if (query.trim() !== "") {
    return {
      emptyDetail: `Nothing in ${mediaFilterLabel(filter)} matches it.`,
      emptyTitle: `No matches for “${query.trim()}”`,
    };
  }
  if (filter === "unused") {
    return {
      emptyDetail: "Every file is referenced by at least one document.",
      emptyTitle: "No unused media",
    };
  }
  if (filter === "missing-alt") {
    return {
      emptyDetail: "Every picture that can carry alt text has some.",
      emptyTitle: "No pictures missing alt text",
    };
  }
  const tag = tagOfFilter(filter);
  if (tag !== null) {
    return {
      emptyDetail: "Add the tag to a file in its details to list it here.",
      emptyTitle: `No files tagged “${tag}”`,
    };
  }
  return {
    emptyDetail: `${total} ${total === 1 ? "file" : "files"} ${folder ? "here" : "in the project"}, none of them ${mediaFilterLabel(filter).toLowerCase()}.`,
    emptyTitle: `No ${mediaFilterLabel(filter).toLowerCase()}`,
  };
}

/** Everything the document draws for one mount. */
function libraryView(mount: LibraryMount): MediaLibraryView {
  const { choice } = mount;
  const folder = folderOf(choice);
  const folders = foldersOf(mount);
  const { files, listed } = libraryFiles(mount);
  const answers = filterAnswers();
  const counts = filterCounts(files, answers);
  const filters = offeredFilters(mount);
  const taggable = folder === null && mediaRecordsSupported();
  const tags = taggable ? tagCounts(files, answers) : [];
  /* A filter the mount does not offer (a stored "video" in an image picker) reads as its first. A
     tag filter is offered while its tag is carried, and while the sweep that would say so runs. */
  const chosenTag = tagOfFilter(choice.filter);
  const offered =
    chosenTag === null
      ? filters.some((f) => f.key === choice.filter)
      : taggable &&
        (!answers.recordsSettled ||
          tags.some(({ tag }) => tag.toLowerCase() === chosenTag.toLowerCase()));
  if (!offered) {
    choice.filter = filters[0]?.key ?? "all";
  }
  const visible = visibleMedia(files, {
    answers,
    filter: choice.filter,
    query: choice.query,
    sort: choice.sort,
  });
  /* The sweeps are over the WHOLE listing, never this mount's: their answers are shared by every
     mount, and an image picker's narrowed list would leave the Media home's Unused without its
     videos. */
  const listing = folder === null ? projectMediaFiles() : null;
  if (choice.filter === "unused" && listing !== null) {
    void sweepUnused(listing);
  }
  if (listing !== null) {
    void sweepRecords(listing);
  }

  let gridState: MediaLibraryView["gridState"] = "listed";
  if (listed === null) {
    gridState = "loading";
  } else if (
    (choice.filter === "unused" && _unused === null) ||
    (isRecordFilter(choice.filter) && !answers.recordsSettled)
  ) {
    gridState = "counting";
  } else if (folder?.status === "failed") {
    gridState = "failed";
  } else if (visible.length === 0 && folders.length === 0) {
    gridState = folder && files.length === 0 ? "note" : files.length === 0 ? "empty" : "nomatch";
  }

  /* Titles are what the grid shows, sorts and searches fonts by, so every font is read as soon as
     it is listed rather than as its tile scrolls into view. */
  for (const file of files) {
    if (folder === null && file.kind === "font" && peekFontInfo(file.file) === undefined) {
      void loadFontInfo(file.file).then(() => scheduleRedraw(mount));
    }
  }

  const entry = selectedEntry(mount);
  const keys = [...folders, ...visible].map(({ file }) => file);
  const stop = keys.find((key) => key === choice.selected) ?? keys[0] ?? null;
  const folderTiles: MediaTileRow[] = folders.map(({ file, name }) => ({
    caption: "Folder",
    file,
    fontFace: "",
    fontFamily: "",
    fontSample: "",
    glyph: "folder",
    hint: name,
    key: file,
    name,
    selected: ariaBoolean(file === choice.selected),
    tabindex: file === stop ? "0" : "-1",
    thumbSrc: "",
    thumbState: "glyph",
  }));
  const fileTiles: MediaTileRow[] = visible.map((file) => {
    const isImage = file.kind === "image";
    const visibleNow = mount.visible.has(file.file);
    // Drawn once the file has been read: until then there are no letters known to be in it.
    const font = visibleNow ? peekFontInfo(file.file) : null;
    const specimen = font ? specimenOf(file.file) : null;
    let thumbState: MediaTileRow["thumbState"] = "glyph";
    if (isImage) {
      thumbState = visibleNow ? "image" : "pending";
    } else if (specimen) {
      thumbState = "font";
    }
    return {
      caption: mediaMetaSummary(peekMediaMeta(file.file)) || KIND_WORD[file.kind],
      file: file.file,
      glyph: KIND_GLYPH[file.kind],
      key: file.file,
      // The whole of a title the tile cuts short, and the name on disk it stands in for.
      hint: file.title ? `${file.title} (${file.name})` : file.name,
      fontFace: specimen?.fontFace ?? "",
      fontFamily: specimen?.specimenFamily ?? "",
      fontSample: specimen?.sample ?? "",
      name: file.title ?? file.name,
      selected: ariaBoolean(file.file === choice.selected),
      tabindex: file.file === stop ? "0" : "-1",
      thumbSrc: isImage && visibleNow ? thumbFileSrc(file.file) : "",
      thumbState,
    };
  });

  const title =
    mount.images && choice.filter === "image" ? "Images" : mediaFilterLabel(choice.filter);
  const tagFilters: MediaFilterRow[] =
    answers.recordsSettled && taggable
      ? tags.map(({ tag, count }) => ({
          count: String(count),
          key: tagFilterKey(tag),
          label: tag,
          pressed: ariaBoolean(tagFilterKey(tag).toLowerCase() === choice.filter.toLowerCase()),
        }))
      : [];
  let countingLabel: string;
  if (isRecordFilter(choice.filter)) {
    countingLabel =
      _recordsTotal > 0
        ? `Reading alt text and tags… ${_recordsDone} of ${_recordsTotal}`
        : "Reading alt text and tags…";
  } else {
    countingLabel =
      _sweepTotal > 0
        ? `Counting references… ${_sweepDone} of ${_sweepTotal}`
        : "Counting references…";
  }
  return {
    countingLabel,
    dropActive: ariaBoolean(mount.dropActive),
    filters: filters.map((filter) => {
      const count = counts[filter.key];
      return {
        // Part of a folder is not a count of it.
        count: count === null || folder?.more ? "" : String(count),
        key: filter.key,
        label: mount.images && filter.key === "image" ? "All images" : filter.label,
        pressed: ariaBoolean(filter.key === choice.filter),
      };
    }),
    gridState,
    mode: mount.mode,
    query: choice.query,
    region: mount.region,
    // A store's files are found by name alone: nothing has read what is inside them.
    searchPlaceholder:
      folder === null && mediaRecordsSupported()
        ? "Search by name, alt text or tag"
        : "Search by name…",
    sort: choice.sort,
    sortOptions: MEDIA_SORTS.map((sort) => ({ label: sort.label, value: sort.key })),
    tagFilters,
    tagsState: shownWhen(tagFilters.length > 0),
    tiles: [...folderTiles, ...fileTiles],
    title,
    titleId: `media-library-title-${mount.region.replaceAll(/[^\w-]/g, "-")}`,
    uploadAccept: mount.images ? "image/*" : uploadAccept(),
    uploadHint: `Upload into ${uploadPlace(uploadDirOf(mount))}`,
    ...locationView(choice, folder),
    ...emptyTexts(mount, files.length),
    ...detailView(mount, entry),
    ...recordView(entry, tags),
  };
}

/** The key of the project's own row among the locations; no store can have it for a name. */
const PROJECT_LOCATION = "";

/** The locations offered, the folders above the one shown, and whether it has another page. */
function locationView(
  choice: LibraryChoice,
  folder: StoreFolder | null,
): Pick<
  MediaLibraryView,
  | "locationsState"
  | "locations"
  | "crumbsState"
  | "crumbs"
  | "uploadState"
  | "moreState"
  | "moreLabel"
  | "moreBusy"
  | "moreNote"
> {
  const { location } = choice;
  const stores = mediaStores();
  const shown = folder === null ? null : location;
  const steps = shown === null || shown.dir === "" ? [] : shown.dir.split("/");
  const row = (key: string, label: string): MediaFilterRow => ({
    count: "",
    key,
    label,
    pressed: ariaBoolean(key === (shown?.store ?? PROJECT_LOCATION)),
  });
  return {
    crumbs:
      shown === null
        ? []
        : [shown.store, ...steps].map((label, index) => ({
            current: index === steps.length ? "page" : "false",
            dir: steps.slice(0, index).join("/"),
            label,
          })),
    crumbsState: shownWhen(shown !== null),
    locations: [row(PROJECT_LOCATION, "Project"), ...stores.map((store) => row(store, store))],
    locationsState: shownWhen(stores.length > 0),
    moreBusy: folder?.reading ?? false,
    moreLabel: folder?.reading ? "Reading…" : "Show more",
    moreNote: folder?.error
      ? `The next page could not be read: ${folder.error}`
      : `${folder?.files.length ?? 0} files read so far`,
    moreState: shownWhen(folder?.status === "ready" && folder.more),
    uploadState: shownWhen(canAddTo(choice)),
  };
}

/** The format word a note names, from the extension: "GIF", "AVIF". */
function formatWord(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1);
  return ext === path ? "This" : ext.toUpperCase();
}

/** The selected file's alt text and tags, or the sentence that stands in for them. */
function recordView(
  entry: ProjectMediaFile | null,
  known: readonly { tag: string }[],
): Pick<
  MediaLibraryView,
  | "recordState"
  | "recordNote"
  | "altText"
  | "tags"
  | "tagOptions"
  | "recordBusy"
  | "focusX"
  | "focusY"
  | "focusLeft"
  | "focusTop"
  | "focusSet"
> {
  const none = {
    altText: "",
    focusLeft: "50%",
    focusSet: "no" as const,
    focusTop: "50%",
    focusX: "",
    focusY: "",
    recordBusy: false,
    recordNote: "",
    tagOptions: [],
    tags: [],
  };
  if (entry === null || entry.kind !== "image") {
    return { ...none, recordState: "hidden" };
  }
  if (!canChangeMedia(entry.file)) {
    return {
      ...none,
      recordNote: "Alt text and tags can be edited only in a store that Studio may write to.",
      recordState: "unsupported",
    };
  }
  if (storeFileRef(entry.file) === null && !mediaRecordsSupported()) {
    return {
      ...none,
      recordNote: "This backend cannot read a file's bytes, so alt text and tags cannot be edited.",
      recordState: "unsupported",
    };
  }
  if (xmpFormatOf(entry.file) === null) {
    return {
      ...none,
      recordNote: `${formatWord(entry.file)} files cannot carry alt text or tags. Use JPEG, PNG, WebP or SVG to describe a picture here.`,
      recordState: "unsupported",
    };
  }
  const peeked = peekMediaRecord(entry.file);
  /* A file just written is read again. Its fields stand on what was written until then: taking them
     down for the read would take the focused one with them. */
  const writing = _saving.get(entry.file);
  const state =
    peeked.status === "pending" && writing
      ? ({ record: writing, status: "ready" } as const)
      : peeked;
  if (state.status === "pending") {
    // Asked on the first paint that finds it missing; the store repaints when it lands.
    void loadMediaRecord(entry.file);
    return { ...none, recordNote: "Reading alt text and tags…", recordState: "reading" };
  }
  if (state.status !== "ready") {
    return {
      ...none,
      recordNote: `Alt text and tags could not be read, so they are not changed: ${state.status === "failed" ? state.error : "this file cannot hold them."}`,
      recordState: "failed",
    };
  }
  const own = new Set(state.record.tags.map((tag) => tag.toLowerCase()));
  const { focus } = state.record;
  return {
    altText: state.record.alt,
    focusLeft: `${focusPercent(focus?.x ?? 0.5)}%`,
    focusSet: focus === null ? "no" : "yes",
    focusTop: `${focusPercent(focus?.y ?? 0.5)}%`,
    focusX: focus === null ? "" : focusPercent(focus.x),
    focusY: focus === null ? "" : focusPercent(focus.y),
    recordBusy: _saving.has(entry.file),
    recordNote: "",
    recordState: "ready",
    tagOptions: known.flatMap(({ tag }) =>
      own.has(tag.toLowerCase()) ? [] : [{ label: tag, value: tag }],
    ),
    tags: state.record.tags.map((tag) => ({ removeLabel: `Remove tag ${tag}`, tag })),
  };
}

/**
 * Write the selected file's record with `change` applied, and say so when it fails. One write per
 * file at a time: a second edit while the first is writing waits for the field to come back.
 */
function editRecord(mount: LibraryMount, change: (record: MediaRecord) => MediaRecord): void {
  const entry = selectedEntry(mount);
  const state = entry === null ? null : peekMediaRecord(entry.file);
  if (entry === null || state?.status !== "ready" || _saving.has(entry.file)) {
    return;
  }
  const next = change(state.record);
  if (sameMediaRecord(next, state.record)) {
    return;
  }
  const { file, name } = entry;
  _saving.set(file, next);
  /* The fields are disabled for the length of the write, and a disabled control loses focus. The
     disabling waits a task, so the Tab or Enter that committed the field has moved focus first, and
     whatever held it then gets it back. */
  // A button pressed (a tag's ×) holds it now; a field left by Tab holds nothing until the task ends.
  let held = document.activeElement;
  let tags = held?.closest('[part="tags-group"]') ?? null;
  setTimeout(() => {
    if (!keyboardLost()) {
      held = document.activeElement;
      tags = held?.closest('[part="tags-group"]') ?? null;
    }
    if (_saving.has(file)) {
      redrawAll();
    }
  }, 0);
  void saveMediaRecord(file, next).then(async (failure) => {
    if (failure === null) {
      // The bytes at the path changed in place: whatever drew them draws them again (§3.4).
      await announceMediaChanged(dirName(file), file);
      await loadMediaRecord(file);
    } else {
      notify.error(`Could not save the alt text and tags of ${name}.`, {
        detail: failure,
        path: file,
        source: "Media",
      });
    }
    _saving.delete(file);
    redrawAll();
    setTimeout(() => giveBackFocus(mount, held, tags), 0);
  });
}

/** Whether nothing on screen holds the keyboard: on the page body, or on a node since removed. */
function keyboardLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
}

/**
 * Focus `held` again if disabling it (or removing it, as a tag's own × does) left nothing focused.
 * A tag that is gone hands the keyboard to the field that adds the next one; details that are gone,
 * because the write took the file out of the filter on screen, hand it to the grid.
 */
function giveBackFocus(mount: LibraryMount, held: Element | null, tags: Element | null): void {
  if (!held || held === document.body || !keyboardLost()) {
    return;
  }
  const target = held.isConnected ? held : tags?.querySelector("input");
  if (target?.isConnected) {
    // SAFETY: both come from this surface's own document, whose elements are all HTMLElements.
    (target as HTMLElement).focus();
    return;
  }
  void keepKeyboard(mount);
}

/** Put a keyboard that has fallen to the page on the grid, or on the search when it lists nothing. */
async function keepKeyboard(mount: LibraryMount): Promise<void> {
  await focusTabStop(mount);
  // A listing still being read keeps the debt, and the repaint that draws its tiles pays it.
  const { gridState } = libraryView(mount);
  if (mount.focusOwed && (gridState === "empty" || gridState === "nomatch") && keyboardLost()) {
    const search = _panes.get(mount.paneId ?? "")?.wrap.querySelector("input");
    if (search) {
      mount.focusOwed = false;
      search.focus();
    }
  }
}

/** The detail pane for the selected file, or the hint that stands in for one. */
function detailView(
  mount: LibraryMount,
  entry: ProjectMediaFile | null,
): Pick<
  MediaLibraryView,
  | "detailState"
  | "detailHint"
  | "selectedFile"
  | "detailName"
  | "detailFile"
  | "detailFacts"
  | "detailRef"
  | "previewKind"
  | "previewSrc"
  | "previewGlyph"
  | "previewFontFace"
  | "previewSample"
  | "previewSpecimen"
  | "previewSpecimenFamily"
  | "replaceAccept"
  | "editable"
  | "duplicable"
  | "renamable"
  | "writable"
  | "usageState"
  | "usageHeadline"
  | "usageFiles"
> {
  if (entry === null) {
    return {
      detailFacts: "",
      detailFile: "",
      detailHint: mount.choice.selected?.endsWith("/")
        ? "Double-click the folder, or press Enter, to open it."
        : mount.mode === "pick"
          ? "Choose a file to use it."
          : "Select a file to see its details.",
      detailName: "",
      detailRef: "",
      detailState: "none",
      previewFontFace: "",
      previewGlyph: "",
      previewKind: "glyph",
      previewSample: "",
      previewSpecimen: "",
      previewSpecimenFamily: "",
      previewSrc: "",
      replaceAccept: "",
      editable: "no",
      duplicable: "no",
      renamable: "no",
      writable: "no",
      selectedFile: "",
      usageFiles: [],
      usageHeadline: "",
      usageState: "hidden",
    };
  }
  const meta = peekMediaMeta(entry.file);
  const usage = peekMediaUsages(entry.file);
  /* Asked on the first paint that finds them missing: both loaders cache and de-duplicate in
     flight, and both repaint when they land. */
  if (!mediaMetaSettled(entry.file)) {
    void loadMediaMeta(entry.file).then(redrawAll);
  }
  if (usage === null || usage.status === "pending") {
    void loadMediaUsages(entry.file).then(redrawAll);
  }
  /* The viewer's own decision about which element shows a file (`media/media-pane.ts`), so the two
     cannot drift: a font is set as a specimen in both. A PDF's embed wants the viewer's full pane,
     so the detail pane draws its glyph and Open in viewer shows it. */
  const stage = mediaStageFor(entry.file);
  const previewKind =
    stage === "image" || stage === "video" || stage === "audio" || stage === "font"
      ? stage
      : "glyph";
  const specimen =
    previewKind === "font"
      ? specimenOf(entry.file)
      : { fontFace: "", sample: "", specimen: "", specimenFamily: "" };
  const font = previewKind === "font" ? peekFontInfo(entry.file) : null;
  return {
    detailFacts: factsLine(entry.file, meta),
    // The file's own name, which Rename edits, when the heading above says something else.
    detailFile: font ? entry.name : "",
    detailHint: "",
    detailName: font?.title ?? entry.name,
    detailRef: entry.ref,
    detailState: "shown",
    previewFontFace: specimen.fontFace,
    previewGlyph: KIND_GLYPH[entry.kind],
    previewKind,
    previewSample: specimen.sample,
    previewSpecimen: specimen.specimen,
    previewSpecimenFamily: specimen.specimenFamily,
    previewSrc: previewKind === "glyph" ? "" : previewFileSrc(entry.file),
    replaceAccept: replaceAccept(entry.file),
    editable: canEditImage(entry.file) ? "yes" : "no",
    duplicable: canDuplicateMedia(entry.file) ? "yes" : "no",
    renamable: canRenameMedia(entry.file) ? "yes" : "no",
    writable: canChangeMedia(entry.file) ? "yes" : "no",
    selectedFile: entry.file,
    ...usageOf(usage),
  };
}

// ─── Actions ─────────────────────────────────────────────────────────────────

/** `files/files.ts`, for a usage link. Dynamic, for the reason `media/media-pane.ts` gives. */
let _files: Promise<typeof FilesModule> | null = null;
/** `files/file-ops.ts`, for the delete confirmation: it reaches the canvas and the collab layer. */
let _fileOps: Promise<typeof FileOpsModule> | null = null;

function filesModule(): Promise<typeof FilesModule> {
  _files ??= import("../files/files");
  return _files;
}

function fileOpsModule(): Promise<typeof FileOpsModule> {
  _fileOps ??= import("../files/file-ops");
  return _fileOps;
}

/**
 * Open the picker an input stands for, with HTML's `showPicker()`.
 *
 * It throws without transient user activation (a command run from a script rather than a key or a
 * click) and where a host has not implemented it; either way the control is focused instead, so
 * Enter opens it.
 */
function openPicker(input: HTMLInputElement): void {
  try {
    input.showPicker();
  } catch {
    input.focus();
  }
}

/**
 * Look somewhere else: the project (`null`), or a folder of a store, which is read afresh. The
 * search goes, since it was about the place being left.
 */
function lookAt(mount: LibraryMount, location: StoreDir | null): void {
  if (location !== null) {
    openStoreFolder(location);
  }
  mount.choice.location = location;
  mount.choice.query = "";
  mount.choice.selected = null;
  if (mount.mode === "pick") {
    rememberPickLocation(location);
  }
  redrawAll();
}

/** Select `file` in a mount; the repaint says so to a pick dialog's footer. */
function select(mount: LibraryMount, file: string | null): void {
  mount.choice.selected = file;
  redraw(mount);
}

async function uploadInto(mount: LibraryMount, files: FileList | File[]): Promise<void> {
  /* Only files this library will list (a drop ignores `accept`): an image picker takes pictures, and
     the home takes what `MEDIA_EXTENSIONS` names, so what is selected next is always on screen. */
  const uploaded = await uploadAssets([...files], {
    dir: uploadDirOf(mount),
    only: mount.images ? "image" : "media",
  });
  const [first] = uploaded;
  if (!first) {
    return;
  }
  /* The listing is being re-read (the upload core announced the change), so the new file may not be
     in it yet: select it now, and the detail pane describes it the moment the listing lands. */
  if (mount.choice.filter !== "all" && mount.choice.filter !== first.kind) {
    mount.choice.filter = mount.images ? "image" : "all";
  }
  mount.choice.query = "";
  mount.reveal = first.path;
  select(mount, first.path);
}

/**
 * Delete a media file, after the confirmation every delete goes through (studio.md §9.1.1): its
 * usage line is stated before the button can be pressed.
 *
 * @returns Whether it was deleted.
 */
export async function deleteMediaFile(path: string): Promise<boolean> {
  if (storeWriteRefused(path, "deleted")) {
    return false;
  }
  const name = path.split("/").pop() ?? path;
  // Where the delete was asked from, before the dialog takes the keyboard.
  const from = document.activeElement;
  const { confirmFileDelete } = await fileOpsModule();
  if (!(await confirmFileDelete({ name, path }))) {
    return false;
  }
  const inStore = storeFileRef(path) !== null;
  const { markLocalMutation } = await import("../files/fs-events");
  try {
    if (inStore) {
      await removeStoreFile(path);
    } else {
      markLocalMutation(path);
      const { deletePath } = await import("../files/based-writes");
      await deletePath(path);
    }
  } catch (error) {
    notify.error(`Could not delete ${name}.`, {
      detail: errorMessage(error),
      path,
      source: "Media",
    });
    return false;
  }
  forgetVersions([path]);
  forgetMediaRecord(path);
  invalidateUsages();
  // A viewer tab over a file that is gone would show a broken image; it holds no edits to lose.
  if (workspace.tabs.has(path)) {
    closeTab(path);
  }
  for (const mount of _mounts) {
    if (mount.choice.selected === path) {
      mount.choice.selected = null;
    }
  }
  if (homeChoice.selected === path) {
    homeChoice.selected = null;
  }
  const dir = dirName(path);
  const pruned = !inStore && (await pruneEmptiedDestination(dir, markLocalMutation));
  // A pruned folder is gone, so the Files tree re-reads the folder that held it.
  await announceMediaChanged(pruned ? dirName(dir) : dir);
  notify.success(`Deleted ${name}`);
  // The tile, and the button that asked, are gone: the keyboard goes back to the grid.
  setTimeout(() => {
    const managing = [..._mounts].filter((mount) => mount.mode === "manage");
    const asked =
      managing.find((mount) => _panes.get(mount.paneId ?? "")?.wrap.contains(from)) ?? managing[0];
    if (asked && keyboardLost()) {
      void keepKeyboard(asked);
    }
  }, 0);
  return true;
}

/**
 * Take away a folder an upload created once a delete has emptied it, and say whether it went.
 *
 * Only an upload destination (`public/media`, a collection's `images`): those exist because a
 * Studio upload made them, and an author who uploads one file and deletes it again should not be
 * left a folder nobody asked for. A folder the author made is theirs, emptied or not. A backend
 * that refuses (a dotfile the listing does not show, a host with no folder delete) leaves it, which
 * costs nothing a reader can see: an empty folder lists no media.
 */
async function pruneEmptiedDestination(
  dir: string,
  markLocalMutation: (path: string) => void,
): Promise<boolean> {
  if (!isUploadDestination(dir)) {
    return false;
  }
  const platform = getPlatform();
  try {
    const left = await platform.listDirectory(dir);
    if (left.length > 0) {
      return false;
    }
    markLocalMutation(dir);
    await platform.deleteFile(dir);
    return true;
  } catch {
    return false;
  }
}

/**
 * Rename a media file, in the dialog every rename goes through (studio.md §9.3): the references the
 * refactor pass will rewrite are counted before the field opens, and the field refuses a name the
 * file cannot take, a taken name above all, because the backend would overwrite it in silence.
 *
 * Whatever showed the file goes on showing it: the selection follows it, and an open tab keeps its
 * state under the new path.
 *
 * @returns The new path, or `null` when nothing was renamed.
 */
export async function renameMediaFile(path: string): Promise<string | null> {
  if (mediaWriteRefused(path, "renamed", "move")) {
    return null;
  }
  const name = baseName(path);
  const dir = dirName(path);
  const { commitRename, listRenameSiblings, notifyMoveOutcome, renameStatus } = await filesModule();
  const taken =
    storeFileRef(path) === null ? await listRenameSiblings(path, "Media") : namesBeside(path);
  if (taken === null) {
    return null;
  }
  const { renamePromptMessage } = await fileOpsModule();
  const message = await renamePromptMessage(path);
  const entered = await showPromptDialog("Rename", {
    confirmLabel: "Rename",
    select: "stem",
    validate: (value) => mediaRenameRefusal(path, value, taken),
    value: name,
    ...(message !== undefined && { message }),
  });
  if (!entered || entered === name) {
    return null;
  }
  const to = joinDir(dir, entered);
  const size = peekMediaMeta(path);
  try {
    const report = await commitRename(path, to);
    if (homeChoice.selected === path) {
      landOnNewFile(to);
    }
    await announceMediaChanged(dir);
    /* The announcement drops every measurement, and a viewer already showing the picture will not
       load it again to measure it. A rename changes no bytes, so what was true of them still is. */
    if (size?.width != null && size.height != null) {
      recordImageSize(to, size.width, size.height);
    }
    notifyMoveOutcome(renameStatus(entered, report), report, to);
    return to;
  } catch (error) {
    notify.error(`Could not rename ${name}.`, {
      detail: errorMessage(error),
      path,
      source: "Media",
    });
    return null;
  }
}

/**
 * Duplicate a media file (studio.md §9.3), and select the copy in the Media home, as an upload is.
 *
 * @returns The copy's path, or `null` when none was made.
 */
export async function duplicateMediaFile(path: string): Promise<string | null> {
  if (mediaWriteRefused(path, "duplicated")) {
    return null;
  }
  const copy = await duplicateAsset(path);
  if (copy === null) {
    return null;
  }
  landOnNewFile(copy.path);
  redrawAll();
  return copy.path;
}

/**
 * Put the Media home's selection on a file a rename or a duplicate has just made: on screen, and
 * holding the keyboard once its tile is drawn. Neither verb changes a file's kind, and a file just
 * renamed or copied is as unused as it was, so the filter still keeps it; only a search the new
 * name does not match has to go.
 */
function landOnNewFile(file: string): void {
  homeChoice.location = locationOfFile(file);
  homeChoice.selected = file;
  if (!matchesQuery({ name: baseName(file) }, homeChoice.query)) {
    homeChoice.query = "";
  }
  for (const { mount } of _panes.values()) {
    mount.reveal = file;
    mount.revealFocus = true;
  }
}

/** Fold a loaded picture's own size into what is known about its file. */
function measured(file: string, width: number, height: number): void {
  if (recordImageSize(file, width, height)) {
    redrawAll();
  } else if (!mediaMetaSettled(file)) {
    // An SVG's decode is not its size: the file says what it is, read once.
    void loadMediaMeta(file).then(redrawAll);
  }
}

function actionsFor(mount: LibraryMount) {
  return {
    activate: (file: string) => {
      select(mount, file);
      activate(mount, file);
    },
    activateSelected: () => {
      const { selected } = mount.choice;
      if (selected !== null) {
        activate(mount, selected);
      }
    },
    contextMenu: (file: string, x: number, y: number) => showTileMenu(mount, file, x, y),
    copyRef: () => {
      const entry = selectedEntry(mount);
      if (entry) {
        copySiteUrl(entry);
      }
    },
    dragOut: () => {
      if (mount.dropActive) {
        mount.dropActive = false;
        redraw(mount);
      }
    },
    dragOver: () => {
      if (!mount.dropActive && canAddTo(mount.choice)) {
        mount.dropActive = true;
        redraw(mount);
      }
    },
    drop: (files: FileList | null) => {
      mount.dropActive = false;
      redraw(mount);
      if (files?.length && !canAddTo(mount.choice)) {
        notify.warn("Files cannot be added to this store.", {
          detail:
            "Studio may not write to it. Choose Project under Location to upload into the project.",
          key: "media.store.drop",
          source: "Media",
        });
      } else if (files?.length) {
        void uploadInto(mount, files);
      }
    },
    focusTile: (file: string) => {
      /* Selection follows focus (the listbox pattern): a Tab onto the grid lands on the roving stop
         AND selects it, so the first Enter opens (or, in a pick, uses) the tile the ring is on. */
      if (mount.choice.selected !== file) {
        select(mount, file);
      }
    },
    gridHost: (element: HTMLElement) => {
      mount.grid = element;
    },
    inputHost: (element: HTMLInputElement, role: FileInputRole) => {
      mount.inputs[role].add(element);
      scheduleSweep(mount);
      const pending = _pendingPicker;
      if (
        mount.mode === "manage" &&
        pending?.role === role &&
        (role === "upload" || pending.file === mount.choice.selected)
      ) {
        _pendingPicker = null;
        openPicker(element);
      }
    },
    key: (key: string, ctrl: boolean) => moveSelection(mount, key, ctrl),
    measure: (file: string, width: number, height: number) => {
      // A store's thumbnail is a smaller copy, whose size is not the file's.
      if (!storeFileRef(file)) {
        measured(file, width, height);
      }
    },
    measurePreview: measured,
    openLocation: (store: string) =>
      lookAt(mount, store === PROJECT_LOCATION ? null : { dir: "", store }),
    openCrumb: (dir: string) => {
      const { location } = mount.choice;
      if (location !== null) {
        lookAt(mount, { dir, store: location.store });
      }
    },
    retryFolder: () => lookAt(mount, mount.choice.location),
    showMore: () => {
      const { location } = mount.choice;
      if (location !== null) {
        readMoreOf(location);
      }
    },
    openDocument: (path: string) => {
      void filesModule().then(({ openFileInTab }) => openFileInTab(path));
    },
    openViewer: () => {
      const { selected } = mount.choice;
      if (selected !== null) {
        openMediaTab(selected);
      }
    },
    editImage: () => {
      const { selected } = mount.choice;
      if (selected !== null) {
        openImageEditor(selected);
      }
    },
    setAlt: (value: string) => {
      editRecord(mount, (record) => ({ ...record, alt: value.trim() }));
    },
    addTag: (value: string) => {
      const tag = value.trim();
      editRecord(mount, (record) =>
        tag === "" || record.tags.some((each) => each.toLowerCase() === tag.toLowerCase())
          ? record
          : { ...record, tags: [...record.tags, tag] },
      );
    },
    removeTag: (tag: string) => {
      editRecord(mount, (record) => ({
        ...record,
        tags: record.tags.filter((each) => each !== tag),
      }));
    },
    setFocusAt: (x: number, width: number, y: number, height: number) => {
      const focus = focusAt(x, width, y, height);
      if (focus !== null) {
        editRecord(mount, (record) => ({ ...record, focus }));
      }
    },
    setFocusAxis: (axis: Axis, value: string) => {
      editRecord(mount, (record) => ({
        ...record,
        focus: focusWithAxis(record.focus, axis, value) ?? record.focus,
      }));
    },
    clearFocus: () => {
      editRecord(mount, (record) => ({ ...record, focus: null }));
    },
    remove: () => {
      const { selected } = mount.choice;
      if (selected !== null) {
        void deleteMediaFile(selected);
      }
    },
    rename: () => {
      const { selected } = mount.choice;
      if (selected !== null) {
        void renameMediaFile(selected);
      }
    },
    duplicate: () => {
      const { selected } = mount.choice;
      if (selected !== null) {
        void duplicateMediaFile(selected);
      }
    },
    replace: (input: HTMLInputElement) => {
      const [chosen] = input.files ?? [];
      // Cleared first: a file input that keeps its value refuses the same file twice.
      input.value = "";
      const { selected } = mount.choice;
      if (chosen && selected !== null && imageEditorAllowsReplace(selected)) {
        /* No metadata invalidation here: `replaceAsset` announces the change, whose handler drops
           the listing AND its metadata and re-reads them in that order. A second drop after it
           lands would wipe the fresh facts of every other tile, and nothing would re-seed them. */
        void replaceAsset(selected, chosen).then((replaced) => {
          if (replaced) {
            imageFileChanged(selected);
          }
          redrawAll();
        });
      }
    },
    reset: () => {
      mount.choice.filter = mount.images ? "image" : "all";
      mount.choice.query = "";
      redraw(mount);
    },
    select: (file: string) => select(mount, file),
    setFilter: (key: string) => {
      if (isMediaFilterKey(key)) {
        mount.choice.filter = key;
        redraw(mount);
      }
    },
    setQuery: (value: string) => {
      mount.choice.query = value;
      redraw(mount);
    },
    setSort: (value: string) => {
      if (isMediaSortKey(value)) {
        mount.choice.sort = value;
        redraw(mount);
      }
    },
    tileHost: (element: HTMLElement, file: string) => {
      mount.tiles.set(file, element);
      tileFiles.set(element, file);
      mount.observer.observe(element);
    },
    upload: (input: HTMLInputElement) => {
      // Copied before the reset: `input.files` is LIVE, so clearing the value (which lets the same
      // File be chosen twice) would empty the list this reads.
      const chosen = [...(input.files ?? [])];
      input.value = "";
      if (chosen.length > 0) {
        void uploadInto(mount, chosen);
      }
    },
  };
}

/** Enter or a double-click: open the viewer, or in pick mode, use the file. */
/** Put a file's site URL on the clipboard. */
function copySiteUrl(entry: ProjectMediaFile): void {
  // `navigator.clipboard` is [SecureContext]: a plain-http host has none, whatever lib.dom says.
  if ("clipboard" in navigator) {
    void navigator.clipboard.writeText(entry.ref);
  }
}

/**
 * The tile menu that is up, if any. One handle, because only one can be open: a second kit menu
 * opened over the first is how two of them light-dismiss each other.
 */
let _tileMenu: MenuHandle | null = null;

/** `rows` with a line above the first. */
function dividedAbove([first, ...rest]: MenuRowProjection[]): MenuRowProjection[] {
  return first === undefined ? [] : [{ ...first, dividerAbove: true }, ...rest];
}

/**
 * A right-click on a tile: select it, then offer the detail pane's actions at the pointer.
 *
 * The same verbs as the detail pane's (studio.md §22.6), and each calls what the pane's control
 * calls, so the menu cannot drift from the pane. Selecting first is what makes the pane describe
 * the file the menu acts on, as a right-click on a row does in the Content workspace.
 */
function showTileMenu(mount: LibraryMount, file: string, x: number, y: number): void {
  select(mount, file);
  const entry = selectedEntry(mount);
  if (!entry) {
    return;
  }
  _tileMenu?.close();
  const row = (
    id: string,
    title: string,
    run: () => void,
    extra: Partial<MenuRowProjection> = {},
  ): MenuRowProjection => ({
    destructive: false,
    disabled: false,
    dividerAbove: false,
    id,
    run,
    title,
    ...extra,
  });
  /** The verbs that change the file, each while the place that holds it allows it. */
  const changeRows = (): MenuRowProjection[] => [
    ...(canRenameMedia(file)
      ? [
          row("rename", "Rename…", () => {
            void renameMediaFile(file);
          }),
        ]
      : []),
    ...(canDuplicateMedia(file)
      ? [
          row("duplicate", "Duplicate", () => {
            void duplicateMediaFile(file);
          }),
        ]
      : []),
    row("replace", "Replace…", () => requestMediaReplace(file)),
    row(
      "delete",
      "Delete",
      () => {
        void deleteMediaFile(file);
      },
      { destructive: true, dividerAbove: true },
    ),
  ];
  _tileMenu = openMenu({
    label: `${entry.name} actions`,
    onClosed: (handle) => {
      if (_tileMenu === handle) {
        _tileMenu = null;
      }
    },
    origin: { x, y },
    region: "media-tile",
    rows: [
      row("open", "Open in Viewer", () => openMediaTab(file)),
      ...(canEditImage(file) ? [row("edit", "Edit Image", () => openImageEditor(file))] : []),
      row("copy-url", "Copy Site URL", () => copySiteUrl(entry)),
      ...(canChangeMedia(file) ? dividedAbove(changeRows()) : []),
    ],
  });
}

function activate(mount: LibraryMount, file: string): void {
  const folder = foldersOf(mount).find((each) => each.file === file);
  if (folder) {
    lookAt(mount, folder.location);
    return;
  }
  if (mount.mode === "pick") {
    const entry = selectedEntry(mount);
    if (entry) {
      mount.onPick?.(entry);
    }
    return;
  }
  openMediaTab(file);
}

/** An arrow, Home or End on the grid: move the selection and the focus with it. */
function moveSelection(mount: LibraryMount, key: string, ctrl: boolean): void {
  const { files } = libraryFiles(mount);
  const visible = visibleMedia(files, {
    answers: filterAnswers(),
    filter: mount.choice.filter,
    query: mount.choice.query,
    sort: mount.choice.sort,
  });
  const keys = [...foldersOf(mount), ...visible].map((each) => each.file);
  const { selected } = mount.choice;
  const index = selected === null ? -1 : keys.indexOf(selected);
  const columns = mount.grid ? gridColumns(rectOf(mount.grid).width) : 1;
  const next =
    index === -1 ? (keys.length > 0 ? 0 : null) : gridStep(index, key, columns, keys.length, ctrl);
  const target = next === null ? undefined : keys[next];
  if (target === undefined) {
    return;
  }
  select(mount, target);
  /* A focus move is the one thing a flow may reach into its document for; the tile is the one the
     surface announced, not a node found by selector. */
  mount.tiles.get(target)?.focus();
}

/** The file each tile node stands for, as the surface announced it. */
const tileFiles = new WeakMap<Element, string>();

/** Build a mount and wire its observer. */
function createMount(
  mode: MediaLibraryMode,
  choice: LibraryChoice,
  region: string,
  paneId: string | null,
  images: boolean,
  uploadDir: string,
): LibraryMount {
  const mount: LibraryMount = {
    choice,
    disposed: false,
    dropActive: false,
    grid: null,
    handle: null,
    images,
    inputs: { replace: new Set(), upload: new Set() },
    mode,
    observer: createPreviewObserver((element) => {
      /* The file the surface announced with the node, not an attribute read back off it: the
         observer may report a node before the runtime has written its attributes. */
      const file = tileFiles.get(element);
      if (file !== undefined && !mount.visible.has(file)) {
        mount.visible.add(file);
        scheduleRedraw(mount);
      }
    }),
    onPick: null,
    onSelect: null,
    paneId,
    reveal: null,
    revealFocus: false,
    focusOwed: false,
    region,
    sweepTimer: null,
    tiles: new Map(),
    uploadDir,
    visible: new Set(),
  };
  return mount;
}

/** Tiles enter view in bursts (a scroll, the first paint); one repaint per burst is enough. */
const _scheduled = new Set<LibraryMount>();

function scheduleRedraw(mount: LibraryMount): void {
  if (_scheduled.has(mount)) {
    return;
  }
  _scheduled.add(mount);
  queueMicrotask(() => {
    _scheduled.delete(mount);
    redraw(mount);
  });
}

// ─── The Media home ──────────────────────────────────────────────────────────

/** Whether this tab's library is already mounted in this pane and still in the document. */
export function mediaLibraryMounted(paneId: string, tab: Tab): boolean {
  const pane = _panes.get(paneId);
  return (
    pane !== undefined &&
    pane.tabId === tab.id &&
    pane.wrap.isConnected &&
    pane.mount.handle !== null &&
    pane.mount.handle.attached()
  );
}

/** Tear one pane's library down (mode change, tab switch, project close). Idempotent. */
export function detachMediaLibrary(paneId: string): void {
  const pane = _panes.get(paneId);
  if (!pane) {
    return;
  }
  disposeMount(pane.mount);
  _panes.delete(paneId);
}

/**
 * Draw the Media home into a pane's stage.
 *
 * @param {CanvasSurface} surface
 * @param {Tab} tab
 */
export function renderMediaLibrary(surface: CanvasSurface, tab: Tab): void {
  const { paneId, wrap } = surface;
  if (mediaLibraryMounted(paneId, tab)) {
    return;
  }
  detachMediaLibrary(paneId);
  const mount = createMount(
    "manage",
    homeChoice,
    paneRegion(paneId, "media-library"),
    paneId,
    false,
    // The home has no document, so its uploads take the default.
    DEFAULT_MEDIA_DIR,
  );
  _mounts.add(mount);
  listen();
  mount.handle = mountMediaLibrarySurface(wrap, libraryView(mount), actionsFor(mount), {
    clear: true,
  });
  _panes.set(paneId, { mount, tabId: tab.id, wrap });
  if (_focusOnMount.delete(paneId)) {
    void focusTabStop(mount);
  }
}

/**
 * Put the keyboard on a library's tab stop once it is drawn: the selected tile, or the tile the
 * roving tabindex leaves reachable when nothing is selected. Like the arrow keys' focus move, it
 * reaches only for a tile the surface announced. With no such tile in the document yet (the listing
 * is still being read), the focus stays owed and the next repaint serves it.
 */
async function focusTabStop(mount: LibraryMount): Promise<void> {
  await mount.handle?.ready;
  serveOwedFocus(mount, true);
}

/** Serve an owed focus, when {@link focusTabStop} is owed one and a tab-stop tile is drawn. */
function serveOwedFocus(mount: LibraryMount, owe?: boolean): void {
  if (!(owe ?? mount.focusOwed) || mount.disposed) {
    return;
  }
  // A debt collected on a later repaint is void once the reader has gone somewhere else.
  if (owe === undefined && !keyboardLost()) {
    mount.focusOwed = false;
    return;
  }
  const { selected } = mount.choice;
  const target =
    (selected === null ? undefined : mount.tiles.get(selected)) ??
    [...mount.tiles.values()].find(
      (tile) => tile.isConnected && tile.getAttribute("tabindex") === "0",
    );
  if (target?.isConnected) {
    mount.focusOwed = false;
    target.focus();
    return;
  }
  mount.focusOwed = true;
}

/**
 * Give the keyboard back to the Media home in `paneId`: what leaving a viewer with Back does
 * (`workspace/workspace-back.ts`), so a keyboard user lands on the tile they opened rather than on
 * the page body. Served now when the home is standing in the pane, or by its next mount there.
 *
 * @param {string} paneId
 */
export function focusMediaHome(paneId: string): void {
  const pane = _panes.get(paneId);
  if (pane?.wrap.isConnected && pane.mount.handle?.attached() === true) {
    void focusTabStop(pane.mount);
    return;
  }
  _focusOnMount.add(paneId);
}

/** A request for the Media home: what `media.browse` passes. */
export interface MediaBrowseRequest {
  filter?: MediaFilterKey;
  query?: string;
  /** A file to select: its project path. */
  select?: string;
}

/**
 * Apply a request to the Media home's choices and repaint every pane showing it. The caller opens
 * the home tab (`media/media-commands.ts`); this module does not know where homes come from.
 */
export function applyMediaBrowse(request: MediaBrowseRequest): void {
  if (request.filter !== undefined) {
    homeChoice.filter = request.filter;
  }
  if (request.query !== undefined) {
    homeChoice.query = request.query;
  }
  if (request.select !== undefined) {
    homeChoice.selected = request.select;
    homeChoice.location = locationOfFile(request.select);
    // Shown whatever filter was in force: a file asked for by name must be on screen.
    if (homeChoice.filter !== "all") {
      homeChoice.filter = "all";
    }
    homeChoice.query = "";
  }
  redrawAll();
}

/**
 * Open the Upload picker of the Media home: now, when a home is mounted, or as soon as its input is
 * created. The caller has opened the home.
 */
export function requestMediaUpload(): void {
  if (!canAddTo(homeChoice)) {
    // The project always takes one, and the home then shows it there.
    homeChoice.location = null;
    redrawAll();
  }
  /* The first input still in the document, across panes: the empty state's own Upload is dropped
     when the first file lands, and the toolbar's is the one that stays. */
  const input =
    [..._panes.values()]
      .map((pane) => connectedInput(pane.mount.inputs.upload))
      .find((found) => found !== null) ?? null;
  if (input) {
    openPicker(input);
    return;
  }
  _pendingPicker = { file: null, role: "upload" };
}

/**
 * Select `path` in the Media home and open its Replace picker, now or once the detail pane draws
 * it. The caller has opened the home.
 */
export function requestMediaReplace(path: string): void {
  if (storeWriteRefused(path, "replaced")) {
    return;
  }
  applyMediaBrowse({ select: path });
  let input: HTMLInputElement | null = null;
  for (const pane of _panes.values()) {
    if (pane.mount.choice.selected === path) {
      input ??= connectedInput(pane.mount.inputs.replace);
    }
  }
  if (input) {
    openPicker(input);
    return;
  }
  _pendingPicker = { file: path, role: "replace" };
}

// ─── Pick mode ───────────────────────────────────────────────────────────────

export interface MediaPickRequest {
  /** Only images, for a field that holds a picture. */
  images: boolean;
  /** What a use commits: the file's site URL. */
  onPick: (ref: string) => void;
}

/** The open pick dialog, or `null`. One at a time: it answers one field. */
let _pick: { dialog: MediaPickDialogHandle; mount: LibraryMount } | null = null;

/** What the dialog's footer says for the selection standing now. */
function pickDialogView(mount: LibraryMount) {
  const entry = selectedEntry(mount);
  return {
    blocked: entry === null,
    confirmLabel: entry ? `Use ${entry.name}` : mount.images ? "Use image" : "Use file",
    headline: mount.images ? "Choose an image" : "Choose media",
  };
}

/** Close the pick dialog, if one is open. Idempotent. */
export function closeMediaPickDialog(): void {
  const open = _pick;
  _pick = null;
  if (open) {
    disposeMount(open.mount);
    open.dialog.close();
  }
}

/**
 * Open the full-size picker: the library in pick mode, in a `jx-dialog` in the dialog layer. A
 * double-click on a tile, Enter on the grid, or **Use <file>** commits the selection.
 */
export function openMediaPickDialog(request: MediaPickRequest): void {
  closeMediaPickDialog();
  const location = pickLocation();
  const choice: LibraryChoice = {
    filter: request.images ? "image" : "all",
    location,
    query: "",
    selected: null,
    sort: "newest",
  };
  /* A region under the dialog slot's own (`overlay.dialog:media-picker`), so a node inside the
     library still resolves to a grammar-valid id rather than shadowing the slot's with a bare one. */
  const mount = createMount(
    "pick",
    choice,
    `${overlayRegion("dialog", MEDIA_PICK_SLOT)}/library`,
    null,
    request.images,
    /* A pick answers a field of the active document (the dialog belongs to no pane), so it lands
       where that document's other uploads do, exactly as the field's own Upload does. */
    uploadDirFor(activeTab.value?.documentPath ?? null),
  );
  const use = (entry: ProjectMediaFile): void => {
    closeMediaPickDialog();
    request.onPick(entry.ref);
  };
  mount.onPick = use;
  _mounts.add(mount);
  listen();
  const dialog = openMediaPickDialogSurface({
    body: (host) => {
      mount.handle = mountMediaLibrarySurface(host, libraryView(mount), actionsFor(mount), {
        clear: false,
      });
    },
    /* Escape, the backdrop or Cancel: the platform closed the dialog, so take its slot and the
       library down with it. `close()` is idempotent, so the flow's own close running first is fine. */
    closed: () => {
      if (_pick?.mount === mount) {
        closeMediaPickDialog();
      } else {
        disposeMount(mount);
      }
    },
    confirm: () => {
      const entry = selectedEntry(mount);
      if (entry) {
        use(entry);
      }
    },
    layer: layerHost("dialog"),
    view: pickDialogView(mount),
  });
  mount.onSelect = () => dialog.update(pickDialogView(mount));
  _pick = { dialog, mount };
}

/** Forget every choice and mount: a project switch, or a test. */
export function resetMediaLibrary(): void {
  closeMediaPickDialog();
  for (const paneId of _panes.keys()) {
    detachMediaLibrary(paneId);
  }
  homeChoice.filter = "all";
  homeChoice.location = null;
  homeChoice.query = "";
  homeChoice.selected = null;
  homeChoice.sort = "newest";
  _pendingPicker = null;
  _focusOnMount.clear();
  resetUnused();
  resetRecordSweep();
  resetMediaRecords();
  resetMediaStores();
  _saving.clear();
}
