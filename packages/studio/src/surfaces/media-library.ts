/// <reference lib="dom" />
/**
 * The Media workspace's library, as a mounted document.
 *
 * This is the adapter. `media/media-library.ts` is the flow: which files a filter keeps, in what
 * order, what each count may claim, which tile is selected, where an arrow lands and what Replace,
 * Rename, Duplicate, Delete and an upload write. It hands this module one projection, and this
 * module hands the document a scope and reports the nodes the flow needs to hold.
 *
 * **Four islands, all through `onNodeCreated`.** The flow needs four nodes the document creates:
 * each tile (watched for viewport entry, so a thumbnail is requested only when it is looked at, and
 * focused when the keyboard moves the selection onto it), the grid (measured, so ArrowDown lands on
 * the tile drawn under the current one), and the two file inputs (opened by `media.upload` and
 * `media.replace`). Each is announced as it is created, which is the one seam for a node a document
 * made (`studio-ui-guidelines.md` §9.4); a node found by selector once would be detached DOM the
 * moment a `$switch` moved.
 *
 * **The host is cleared in the pane and not in the dialog.** The pane's stage is handed to the mode
 * that owns it whole, and emptying it is what stops two libraries stacking when a re-render lands
 * before the first mount settled. The dialog's slot is this document's alone already.
 *
 * @docs studio/projects/media
 */

import { isNonNullObject, isString } from "@jxsuite/schema/guards";
import { reactive } from "../reactivity";
import { mountSurface, registerSurface } from "../ui/surface";
import mediaLibraryDoc from "./media-library.jxn?document";
import type { JxElement } from "@jxsuite/schema/types";
import type { JxScope } from "@jxsuite/runtime/types";
import type { SurfaceHandle } from "../ui/surface";
import type { MediaUsageRow } from "./media-pane";
import type { AriaBoolean, Shown } from "../ui/surface-states";
import type { Axis } from "@jxsuite/ui/behaviors/color-area";

registerSurface("media-library", mediaLibraryDoc);

/** One filter in the left column. */
export interface MediaFilterRow {
  key: string;
  label: string;
  /** The count, already a string; `""` while it is not known (Unused before its sweep). */
  count: string;
  pressed: AriaBoolean;
}

/** One tile in the grid. */
export interface MediaTileRow {
  /** The row's identity across a filter or a sort: the file's path on disk. */
  key: string;
  file: string;
  name: string;
  /** "1200 × 800 · 84 KB", or the file's kind when nothing about it is measured yet. */
  caption: string;
  selected: AriaBoolean;
  /** The roving tab stop: `"0"` on exactly one tile, `"-1"` on every other. */
  tabindex: "0" | "-1";
  /** `pending` until the tile has scrolled into view, then `image`; a file with no picture: `glyph`. */
  thumbState: "image" | "pending" | "font" | "glyph";
  thumbSrc: string;
  /** The tooltip: the file's name, after its title where `name` is one. */
  hint: string;
  /** A font tile's face, the property naming its family, and the letters set in it. */
  fontFace: string;
  fontFamily: string;
  fontSample: string;
  glyph: string;
}

/** One tag on the selected file. */
export interface MediaTagChip {
  tag: string;
  /** The remove button's accessible name: "Remove tag Garden". */
  removeLabel: string;
}

/** What a library mount is for: `manage` the project's media, or `pick` one file for a field. */
export type MediaLibraryMode = "manage" | "pick";

/** What a hidden file input does: `upload` new files, or `replace` the selected one's bytes. */
export type FileInputRole = "upload" | "replace";

/** A yes/no flag the document matches on as a string. */
export type MediaFlag = "yes" | "no";

/** One step of the path to the store folder shown. */
export interface MediaCrumb {
  label: string;
  /** The folder it opens; `""` is the store's root. */
  dir: string;
  /** `aria-current`: `page` on the folder shown. */
  current: "page" | "false";
}

/** Everything the document draws, as one value. */
export interface MediaLibraryView {
  /** The Location section: drawn when the project declares a store to look in. */
  locationsState: Shown;
  locations: MediaFilterRow[];
  crumbsState: Shown;
  crumbs: MediaCrumb[];
  /** Upload is drawn where an upload can land: in the project, not in a store. */
  uploadState: Shown;
  /** The row under the grid that reads a store folder's next page. */
  moreState: Shown;
  moreLabel: string;
  moreBusy: boolean;
  moreNote: string;
  region: string;
  mode: MediaLibraryMode;
  dropActive: AriaBoolean;
  filters: MediaFilterRow[];
  /** The Tags section of the filter column: `hidden` until the files have been read and carry one. */
  tagsState: Shown;
  tagFilters: MediaFilterRow[];
  title: string;
  titleId: string;
  query: string;
  /** What the search matches, said in its field: a name, and alt text and tags where they are read. */
  searchPlaceholder: string;
  sort: string;
  sortOptions: { label: string; value: string }[];
  uploadAccept: string;
  /** Where an upload lands, said before the files are chosen: "Upload into public/media/". */
  uploadHint: string;
  /** `note` is an empty store folder, which offers no Upload; `failed` one that was not read. */
  gridState: "loading" | "counting" | "empty" | "note" | "failed" | "nomatch" | "listed";
  countingLabel: string;
  emptyTitle: string;
  emptyDetail: string;
  tiles: MediaTileRow[];
  detailState: "none" | "shown";
  detailHint: string;
  selectedFile: string;
  detailName: string;
  detailFacts: string;
  detailRef: string;
  /**
   * The viewer's stage for the file (`media/media-pane.ts`), minus the ones a side pane cannot
   * hold.
   */
  previewKind: "image" | "video" | "audio" | "font" | "glyph";
  /** The selected font's name on disk, when `detailName` is its title; else `""`. */
  detailFile: string;
  previewSrc: string;
  previewGlyph: string;
  /** A font's scoped `@font-face`, the declaration naming its family, and the pangram; else `""`. */
  previewFontFace: string;
  previewSpecimenFamily: string;
  previewSpecimen: string;
  /** The couple of letters the preview sets large. */
  previewSample: string;
  /** The Replace input's `accept`: the selected file's own format only. */
  replaceAccept: string;
  /**
   * Whether the selected file opens in the Image editor (studio.md §9.5): withheld on exactly the
   * conditions `media.edit` gates on, so the palette and this pane cannot give two answers.
   */
  editable: MediaFlag;
  /** Whether the host can copy the selected file: `media.duplicate` gates on the same capability. */
  duplicable: MediaFlag;
  /** Whether the file can take another name: always, unless its store does not move files. */
  renamable: MediaFlag;
  /** Whether Studio can change the file: always, unless its store does not allow writes. */
  writable: MediaFlag;
  usageState: Shown;
  usageHeadline: string;
  usageFiles: MediaUsageRow[];
  /**
   * The selected file's own record (studio.md §22.6): `ready` draws its fields; `reading`,
   * `unsupported` and `failed` draw {@link recordNote} instead; `hidden` draws nothing (not a
   * picture).
   */
  recordState: "hidden" | "reading" | "unsupported" | "failed" | "ready";
  recordNote: string;
  altText: string;
  tags: MediaTagChip[];
  /** Tags other files carry that this one does not: the add field's suggestions. */
  tagOptions: { label: string; value: string }[];
  /** While a save is writing the file: the fields wait for it. */
  recordBusy: boolean;
  /** The focal point's coordinates as percentages ("37.5"), `""` when the file has none. */
  focusX: string;
  focusY: string;
  /** The marker's position over the picture ("37.5%"), and whether it is drawn. */
  focusLeft: string;
  focusTop: string;
  focusSet: MediaFlag;
}

/** What a control asks the flow to do. */
export interface MediaLibraryActions {
  /** Look in the project (`""`) or at the root of a store. */
  openLocation: (store: string) => void;
  /** Open a folder of the store shown. */
  openCrumb: (dir: string) => void;
  /** Read a store folder that could not be read again. */
  retryFolder: () => void;
  /** Read the store folder's next page. */
  showMore: () => void;
  setFilter: (key: string) => void;
  setQuery: (value: string) => void;
  setSort: (value: string) => void;
  upload: (input: HTMLInputElement) => void;
  dragOver: () => void;
  dragOut: () => void;
  drop: (files: FileList | null) => void;
  select: (file: string) => void;
  /** A tile received focus: selection follows it, so the first Enter acts on the tile in the ring. */
  focusTile: (file: string) => void;
  /** A double-click: open the file in its viewer, or in pick mode, use it. */
  activate: (file: string) => void;
  /** Enter on the grid: the same, for the selected file. */
  activateSelected: () => void;
  /** A right-click on a tile in manage mode: select it and open its actions at the pointer. */
  contextMenu: (file: string, x: number, y: number) => void;
  key: (key: string, ctrl: boolean) => void;
  /** A tile's thumbnail loaded, which for a store's file may be a smaller copy. */
  measure: (file: string, width: number, height: number) => void;
  /** The detail pane's preview loaded: the file itself. */
  measurePreview: (file: string, width: number, height: number) => void;
  copyRef: () => void;
  openDocument: (path: string) => void;
  replace: (input: HTMLInputElement) => void;
  remove: () => void;
  /** Rename the selected file, through the Rename dialog. */
  rename: () => void;
  /** Copy the selected file to a new name beside it, and select the copy. */
  duplicate: () => void;
  openViewer: () => void;
  /** Open the selected image in its Image editor. */
  editImage: () => void;
  /** Commit the selected file's alt text. */
  setAlt: (value: string) => void;
  /** Add a tag to the selected file. */
  addTag: (value: string) => void;
  /** Remove a tag from the selected file. */
  removeTag: (tag: string) => void;
  /** A press on the focal-point picture, at `x` of `width` across and `y` of `height` down. */
  setFocusAt: (x: number, width: number, y: number, height: number) => void;
  /** One coordinate typed as a percentage. */
  setFocusAxis: (axis: Axis, value: string) => void;
  /** Remove the selected file's focal point. */
  clearFocus: () => void;
  reset: () => void;
  /** A tile node was created for `file`. */
  tileHost: (element: HTMLElement, file: string) => void;
  /** The grid node was created. */
  gridHost: (element: HTMLElement) => void;
  /** A file input was created: the toolbar's Upload (`upload`) or the detail's Replace. */
  inputHost: (element: HTMLInputElement, role: FileInputRole) => void;
}

export interface MediaLibrarySurfaceHandle {
  ready: Promise<HTMLElement>;
  /** Whether what was mounted is still inside the host (a mount still in flight counts). */
  attached: () => boolean;
  update: (view: MediaLibraryView) => void;
  dispose: () => void;
}

/** The scope the document reads. */
interface MediaLibraryScope
  extends
    MediaLibraryView,
    Omit<MediaLibraryActions, "tileHost" | "gridHost" | "inputHost" | "addTag"> {
  hasUsageFiles: boolean;
  hasTags: boolean;
  /** Whether Clear has nothing to remove, or must wait for a write. */
  focusCleared: boolean;
  /** Why Clear is off, the help line of the fields a write holds, and each remove button's tooltip. */
  focusClearHint: string;
  recordHint: string;
  tags: (MediaTagChip & { removeHint: string })[];
  /** The add field's commit: the tag is added, and the field emptied for the next. */
  addTag: (field: { value: string }) => void;
}

/** An empty view: what a scope holds before the first projection. */
export function emptyMediaLibraryView(): MediaLibraryView {
  return {
    countingLabel: "",
    crumbs: [],
    crumbsState: "hidden",
    locations: [],
    locationsState: "hidden",
    moreBusy: false,
    moreLabel: "",
    moreNote: "",
    moreState: "hidden",
    uploadState: "shown",
    writable: "no",
    detailFacts: "",
    detailHint: "",
    detailName: "",
    detailRef: "",
    detailState: "none",
    dropActive: "false",
    emptyDetail: "",
    emptyTitle: "",
    filters: [],
    gridState: "loading",
    mode: "manage",
    previewFontFace: "",
    previewGlyph: "",
    detailFile: "",
    previewKind: "glyph",
    previewSample: "",
    previewSpecimen: "",
    previewSpecimenFamily: "",
    previewSrc: "",
    query: "",
    region: "",
    replaceAccept: "",
    searchPlaceholder: "",
    editable: "no",
    duplicable: "no",
    renamable: "no",
    altText: "",
    focusLeft: "50%",
    focusSet: "no",
    focusTop: "50%",
    focusX: "",
    focusY: "",
    recordBusy: false,
    recordNote: "",
    recordState: "hidden",
    selectedFile: "",
    sort: "",
    sortOptions: [],
    tagFilters: [],
    tagOptions: [],
    tags: [],
    tagsState: "hidden",
    tiles: [],
    title: "",
    titleId: "",
    uploadAccept: "",
    uploadHint: "",
    usageFiles: [],
    usageHeadline: "",
    usageState: "hidden",
  };
}

function project(scope: MediaLibraryScope, view: MediaLibraryView): void {
  Object.assign(scope, view);
  scope.hasUsageFiles = view.usageFiles.length > 0;
  scope.hasTags = view.tags.length > 0;
  scope.focusCleared = view.focusSet !== "yes" || view.recordBusy;
  const wait = view.recordBusy ? "Wait for the save to finish" : "";
  scope.focusClearHint = wait || (view.focusSet === "yes" ? "" : "No focal point is set");
  scope.recordHint = wait;
  scope.tags = view.tags.map((chip) => ({ ...chip, removeHint: wait || chip.removeLabel }));
}

/** The `part` a definition declares, or `""`. */
function partOf(def: JxElement | string): string {
  const part = isString(def) ? undefined : def.attributes?.["part"];
  return isString(part) ? part : "";
}

/** The file a mapped tile stands for, read off its `$map` item. */
function mappedFile(state: JxScope | undefined): string | null {
  const map = state?.["$map"];
  const item = isNonNullObject(map) && "item" in map ? map.item : undefined;
  return isNonNullObject(item) && "file" in item && isString(item.file) ? item.file : null;
}

/**
 * Mount the library into `host`.
 *
 * @param {HTMLElement} host - The pane's stage, or the pick dialog's slot
 * @param {MediaLibraryView} view - What to draw right now
 * @param {MediaLibraryActions} actions - What each control does
 * @param {{ clear: boolean }} options - Whether the host is a stage to be emptied first
 * @returns {MediaLibrarySurfaceHandle}
 */
export function mountMediaLibrarySurface(
  host: HTMLElement,
  view: MediaLibraryView,
  actions: MediaLibraryActions,
  options: { clear: boolean },
): MediaLibrarySurfaceHandle {
  if (options.clear) {
    host.replaceChildren();
  }
  const { tileHost, gridHost, inputHost, addTag, ...controls } = actions;
  const scope = reactive<MediaLibraryScope>({
    ...emptyMediaLibraryView(),
    ...controls,
    addTag: (field) => {
      const { value } = field;
      /* Emptied here, not by a projection: the field's bound value is "" before and after, so a
         projected "" would never reach an element whose own value the reader just typed. */
      field.value = "";
      addTag(value);
    },
    focusClearHint: "",
    focusCleared: true,
    hasTags: false,
    hasUsageFiles: false,
    recordHint: "",
    tags: [],
  });
  project(scope, view);

  let mounted: SurfaceHandle | null = null;
  let disposed = false;
  const ready = mountSurface("media-library", scope, host, {
    onNodeCreated: (element, _path, def, state) => {
      // `disposed` first: nodes are still created while a mount that was taken down runs out.
      if (disposed || !(element instanceof HTMLElement)) {
        return;
      }
      const part = partOf(def);
      if (part === "tile") {
        const file = mappedFile(state);
        if (file !== null) {
          tileHost(element, file);
        }
      } else if (part === "grid") {
        gridHost(element);
      } else if (element instanceof HTMLInputElement && part === "upload-input") {
        inputHost(element, "upload");
      } else if (element instanceof HTMLInputElement && part === "replace-input") {
        inputHost(element, "replace");
      }
    },
  }).then((surface) => {
    if (disposed) {
      surface.dispose();
    } else {
      mounted = surface;
    }
    /* SAFETY: `media-library.json`'s root definition is a `div` element, so the runtime mounts an
       HTMLElement; a `Text` root only comes from a document whose root is a bare string. */
    return surface.root as HTMLElement;
  });

  return {
    attached: () => {
      if (disposed) {
        return false;
      }
      const root = mounted?.root;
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
