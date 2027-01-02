/// <reference lib="dom" />
/**
 * The Content home: one collection, browsed, in the Content workspace's home tab (`specs/studio.md`
 * §9.1.2, §22.5).
 *
 * The Library this replaces answered "where is everything" with one tab of every project file in
 * folder categories. That question has better answers now (pages, templates and components in the
 * Site panel, media in the Media workspace), and what was left is the Library's real job: browsing
 * and writing a COLLECTION. The home shows one at a time, the built-in **Pages** or a collection
 * the project declares, chosen in the Collections panel (`panels/collections-panel.ts`) or by
 * `content.showCollection`.
 *
 * The MARKUP is `surfaces/library-pane.json`, a Jx document over the kit; this module is the
 * projection and the decisions. Five things it is careful about:
 *
 * 1. **It never says "No files found" for two different reasons.** A scan that could not read a
 *    directory is INCOMPLETE, not empty; it raises a Problem carrying the directory and a Retry
 *    (`content.refresh`), and the surface says so. A filter that matched nothing says which filter.
 *    The four states are one word on the scope, so no two of them can be true at once.
 * 2. **The rendered item count is proportional to the viewport, not to the project.** See
 *    `../ui/virtual-window.ts` and `library-preview.ts`; the acceptance case is 300 pages.
 * 3. **Every collection keeps its own view.** Its view switch, search and language are its own
 *    ({@link contentView}`.views`), so Pages in Table and Posts in Cards is a state the home can be
 *    in, and coming back to a collection finds it as it was left.
 * 4. **Where a collection is published is read from the pages.** The header line ("Each post has a
 *    page at `/blog/:slug` using Post") is derived from the page whose `$paths.contentType` names
 *    the collection (`content/collection-pages.ts`), never stored beside it.
 * 5. **Creation is somebody else's flow.** **New <item>** runs `file.new` (Add new, §9.1.1) on the
 *    collection's kind, and **Add one** writes the collection's page exactly as Add new's own-page
 *    option does (`create/add-new-flow.ts` `addCollectionPage`).
 *
 * @docs studio/projects/browse
 */

import { effect, effectScope, reactive } from "../reactivity";
import { errorMessage } from "@jxsuite/schema/parse";
import { localeLabel, resolveI18n } from "@jxsuite/schema/locale";
import { notify } from "../services/notify";
import { beginActivity } from "../panels/activity-panel";
import { showConfirmDialog, showPromptDialog } from "../ui/layers";
import type { PromptDialogOptions } from "../ui/layers";
import { openMenu } from "../surfaces/menu";
import { getPlatform } from "../platform";
import { projectState } from "../store";
import { invalidateUsages } from "../services/references";
import { componentTagClash } from "../files/components";
import { confirmFileDelete, renamePromptMessage } from "../files/file-ops";
import { closeDeletedTabs, unsavedLostLine } from "../files/deleted-tabs";
import { duplicateAsset } from "../files/media-upload";
import { deletePath } from "../files/based-writes";
import { renameRefusal } from "../files/new-file-name";
import {
  commitRename,
  listRenameSiblings,
  notifyMoveOutcome,
  openFileInTab,
  parentDirOf,
  renameStatus,
} from "../files/files";
import { runActiveReported } from "../commands/run-reported";
import {
  PAGES_COLLECTION,
  collectionSourceFile,
  declaredCollectionSchema,
  contentCollection,
  contentCollections,
  templateDisplayName,
} from "../content/content-collections";
import {
  onCollectionPagesRead,
  pageInLanguage,
  peekCollectionPage,
  peekCollectionPages,
} from "../content/collection-pages";
import { onPageSummariesRead, peekPageSummaries } from "../content/page-summaries";
import { localeMarked, pageLabel, singularLabel } from "../panels/site-model";
import { workspace } from "../workspace/workspace";
import {
  declaredLocales,
  inWorkingLanguage,
  workingLanguage,
  workingLanguageOptions,
  workingLanguageValue,
} from "../i18n/working-language";
import { compareRoutes, fileToRoute } from "@jxsuite/site/routes";
import {
  dateFieldOf,
  declaredDateField,
  entryDay,
  entryThumb,
  onEntrySummariesRead,
  peekEntrySummaries,
  isPictureField,
} from "../content/entry-summaries";
import { titleFieldOf } from "../content/entry-title";
import { entryCollection } from "../content/entry-model";
import { NOT_HELD, holdSwitch } from "../content/hold-state";
import type { HoldBearer } from "../content/hold-state";
import { isString } from "@jxsuite/schema/guards";
import type { ContentTypeSchema } from "@jxsuite/schema/types";
import { openEntry } from "../content/entry-open";
import { openRecordEntry } from "../content/record-entry";
import {
  LIBRARY_LAYOUTS,
  LIBRARY_LAYOUT_LABELS,
  PREVIEW_LAYOUTS,
  filterLibrary,
  isLibraryLayout,
  libraryLocales,
  projectLocales,
} from "./library-model";
import { applyGridLayout, loadGridLayout, saveGridLayout } from "../grid/grid-layout";
import { orderRowKeys, rowMatchesText } from "../grid/row-order";
import {
  openViewPanel,
  refreshViewPanel,
  setViewHost,
  viewButtonLabel,
  viewPanelOpen,
} from "../grid/saved-views";
import { PATH_FIELD } from "../grid/sources/content-source";
import type { ViewHost } from "../grid/saved-views";
import type { GridColumn, GridCellValue } from "../grid/grid-source";
import { makeGridTabId } from "../grid/grid-source";
import { kindForProp } from "../grid/schema-columns";
import type { GridLayout, GridSortSpec } from "../grid/grid-layout";
import {
  createLibrarySource,
  entryFieldColumns,
  fieldTitle,
  libraryColumns,
  viewFieldOf,
} from "./library-source";
import {
  createPreviewCache,
  createPreviewObserver,
  invalidatePreviews,
  onPreviewsInvalidated,
  previewEpoch,
  previewFor,
} from "./library-preview";
import { mountPreview, shownPreview } from "./preview-root";
import { computeWindow } from "../ui/virtual-window";
import { paneRegion } from "../ui/regions";
import {
  LAYOUT_METRICS,
  boardFieldOf,
  boardView,
  calendarView,
  cellText,
  columnStyle,
  columnsAt,
  entryFactsFrom,
  fieldValues,
  libraryRow,
} from "./library-layouts";
import { mountLibrarySurface } from "../surfaces/library-pane";
import type { ActivityHandle } from "../panels/activity-panel";
import type { ContentCollection } from "../content/content-collections";
import type { CollectionPage } from "../content/collection-pages";
import type { EffectScope } from "@vue/reactivity";
import type { MenuHandle, MenuRowProjection } from "../surfaces/menu";
import type { LibraryFile, LibraryLayout } from "./library-model";
import type { BoardField, EntryFacts, EntryFactsOf } from "./library-layouts";
import type { EntryFieldColumn, EntryFieldNames, LibrarySource } from "./library-source";
import type { CommandArgValues } from "../commands/command-args";
import type {
  LibraryChip,
  LibraryPageLine,
  LibraryRow,
  LibrarySurfaceHandle,
  LibraryView,
  LibraryViewKind,
} from "../surfaces/library-pane";
import type { WindowRange } from "../ui/virtual-window";
import type { Tab } from "../tabs/tab";
import { tabOfPane } from "../canvas/canvas-surface";
import type { CanvasSurface } from "../canvas/canvas-surface";
import { ariaBoolean, shownWhen } from "../ui/surface-states";

// ─── View state ──────────────────────────────────────────────────────────────

/** One collection's own view: how it is arranged, what it is filtered to. */
export interface CollectionViewState {
  layout: LibraryLayout;
  query: string;
  /**
   * The Filter: one value of the collection's filter field ({@link filterFieldOf}: its status, else
   * the field its Board groups by), or "" for every entry. A value the field no longer has filters
   * nothing, rather than hiding every entry behind a choice the picker cannot show.
   */
  filter: string;
  /** The Table's ticked rows, by path (§22.5). Only rows still listed count. */
  selected: string[];
  /** Whether **Select** is on: the Table draws its checkboxes only then. */
  selecting: boolean;
}

export interface ContentViewState {
  /** The collection the home shows: `pages`, or a declared collection's name. */
  collection: string;
  /** Each collection's own view, created the first time it is shown. */
  views: Record<string, CollectionViewState>;
  /** Bumped to force a repaint from a non-reactive source (a scroll, a finished scan). */
  revision: number;
  /** A scan is running. Distinct from "scanned and empty", which is what the old view conflated. */
  loading: boolean;
}

/** The view a collection starts in: Table, the shape both Content mockups open on. */
const DEFAULT_LAYOUT: LibraryLayout = "table";

/**
 * The Content home's state, reactive and module-scoped.
 *
 * Module-scoped rather than per-tab because there is one Content home per window, and because the
 * commands that write it must be able to do so whether or not the home is mounted:
 * `content.setLayout` run from the palette sets the view the home opens into. Per COLLECTION
 * inside, so one collection's view never leaks into another's.
 */
export const contentView: ContentViewState = reactive({
  collection: PAGES_COLLECTION,
  loading: false,
  revision: 0,
  views: {},
});

/** The view state of a collection, created on first read. */
export function collectionView(key: string = shownCollectionKey()): CollectionViewState {
  const existing = contentView.views[key];
  if (existing) {
    return existing;
  }
  const stored = loadGridLayout(savedViewId(key));
  const created: CollectionViewState = {
    filter: "",
    layout: storedLayout(stored),
    query: stored?.filter ?? "",
    selected: [],
    selecting: false,
  };
  contentView.views[key] = created;
  // Read back through the reactive record, so a later write to the returned object is tracked.
  return contentView.views[key] ?? created;
}

/**
 * The saved-view record a collection's view lives in: the one its grid saves (`grid-layout.ts`), so
 * a layout, search, grouping or named view set in either surface is the other's too.
 */
export function savedViewId(key: string): string {
  if (key === PAGES_COLLECTION) {
    return makeGridTabId({ kind: "pages" });
  }
  // A collection stored in one CSV file is edited in that file's grid, whose id is its path.
  const file = collectionSourceFile(key);
  return file?.endsWith(".csv") ? file : makeGridTabId({ kind: "collection", name: key });
}

/** The layout a saved record names, or the default when it names none this version draws. */
function storedLayout(stored: GridLayout | null): LibraryLayout {
  const name = stored?.layout;
  return name !== undefined && isLibraryLayout(name) ? name : DEFAULT_LAYOUT;
}

/**
 * Take the stored layout and search back onto a collection's view.
 *
 * The grid writes the same record: applying a saved view there, or resetting it, changes what the
 * home should show, and the home's own copy is a session cache of it. A record with no facets at
 * all is a reset one, which is the default layout; a record that names no layout leaves it be.
 */
function adoptStoredView(key: string): void {
  const stored = loadGridLayout(savedViewId(key));
  if (stored === null) {
    return;
  }
  const view = collectionView(key);
  const reset = Object.keys(stored).length === 0;
  const layout = stored.layout === undefined && !reset ? view.layout : storedLayout(stored);
  if (layout !== view.layout) {
    view.layout = layout;
  }
  const query = stored.filter ?? "";
  if (query !== view.query) {
    view.query = query;
  }
}

/** The collection the home shows, falling back to Pages when its name has gone from the project. */
export function shownCollection(): ContentCollection {
  return (
    contentCollection(contentView.collection) ?? {
      fileBacked: false,
      item: "page",
      key: PAGES_COLLECTION,
      kind: "pages",
      title: "Pages",
    }
  );
}

/**
 * The key of the collection the home actually shows.
 *
 * `contentView.collection` is what was last ASKED for, and it can outlive its collection (a rename
 * or a removal in Settings › Content types). Every default that means "the shown collection" reads
 * this instead, so the view switch, search, language picker and preview tending all act on the
 * collection on screen rather than on a stale key.
 */
export function shownCollectionKey(): string {
  return shownCollection().key;
}

/** The window's scan source. Built lazily; discarded by {@link invalidateLibrary}. */
let source: LibrarySource | null = null;

/**
 * Whether a scan has been STARTED for the current source.
 *
 * Distinct from `source.scanned()`, which only answers whether one SUCCEEDED. The pane's render
 * effect kicks the first scan off, so without this a scan that failed would be retried on the very
 * repaint its own failure caused — an infinite loop, and the reason a Retry has to be a command the
 * reader presses rather than something the surface does on its own behalf.
 */
let scanAttempted = false;

/** The source, creating it on first use. */
export function librarySource(): LibrarySource {
  /* A scan of a directory list the project has since outgrown is dropped here, on the next ask,
     rather than by every door that can change the list: the project's directories loading after a
     window restored into Content, or a collection being declared. Each of those repaints, and the
     repaint is what asks. Without it the first answer, a walk of no directories, was cached as
     "this project has no pages" until a reload. */
  if (source?.stale() === true) {
    source = null;
    scanAttempted = false;
    for (const panel of _active.values()) {
      panel.cache.clear();
    }
  }
  source ??= createLibrarySource();
  return source;
}

/** Repaint whatever is mounted, the Collections panel's counts included. */
function bump() {
  contentView.revision += 1;
}

/** Show a collection in the home. The home itself is opened by `content.showCollection`. */
export function setContentCollection(key: string): void {
  contentView.collection = key;
  collectionView(key);
  bump();
}

export function setLibraryLayout(layout: LibraryLayout, key: string = shownCollectionKey()): void {
  collectionView(key).layout = layout;
  saveGridLayout(savedViewId(key), { layout });
  bump();
}

export function setLibrarySearch(query: string, key: string = shownCollectionKey()): void {
  collectionView(key).query = query;
  saveGridLayout(savedViewId(key), { filter: query });
  bump();
}

/** Show the entries with one value of the filter field, or `""` for all of them. A setter. */
export function setLibraryFilter(value: string, key: string = shownCollectionKey()): void {
  collectionView(key).filter = value;
  bump();
}

/**
 * Drop the scan and the rendered previews.
 *
 * Called by every surface that changes the project's file set — an upload, a creation, a rename, a
 * delete — so the home is never showing a file that is gone.
 *
 * The SLOT table survives, and that is the difference between this and a teardown: clearing the
 * cache detaches every rendered preview from the box it was in, and those boxes are still on
 * screen. The document reconciles a row whose path survived in place, so nothing re-announces the
 * box; the settle pass below is what fills it again.
 */
export function invalidateLibrary(): void {
  source = null;
  scanAttempted = false;
  invalidatePreviews();
  for (const panel of _active.values()) {
    panel.cache.clear();
  }
  bump();
}

/**
 * How many files each collection holds in the working language (§20.6), from the scan as it stands.
 * Starts the scan when none has been attempted, so the Collections panel can ask before the home
 * has ever been shown; the panel repaints when it lands.
 *
 * Counted under the working language because the count is a promise about what choosing the
 * collection shows: "12 entries" over a home that lists the three in Bengali reads as nine
 * missing.
 *
 * @returns Collection key → count, or `null` while no scan has finished.
 */
export function collectionCounts(): Map<string, number> | null {
  const current = librarySource();
  if (!scanAttempted && !contentView.loading) {
    void loadLibrary();
  }
  if (!current.scanned()) {
    return null;
  }
  const working = workingLanguage();
  const counts = new Map<string, number>();
  for (const file of current.files()) {
    if (file.collection !== null && inWorkingLanguage(file.locale, working)) {
      counts.set(file.collection, (counts.get(file.collection) ?? 0) + 1);
    }
  }
  return counts;
}

// ─── Loading ─────────────────────────────────────────────────────────────────

/** A scan slower than this earns an Activity row; a fast one must not litter the dock. */
export const SCAN_ACTIVITY_DELAY_MS = 600;

/** Deduplication key for the scan Problem, so a failing watcher is one row and not sixty. */
const SCAN_PROBLEM_KEY = "content.scan";

/** The `source` every Problem and toast this module files carries. */
const SOURCE = "Content";

/** The scan's Activity row, filled in only once the scan outlasts {@link SCAN_ACTIVITY_DELAY_MS}. */
interface SlowScanActivity {
  handle: ActivityHandle | null;
}

/**
 * Run the scan and report it honestly.
 *
 * No Cancel: `platform.listDirectory` has no abort, so a Cancel button here could only stop the
 * WAITING, not the work — and a button that does not do what it says is the failure the Activity
 * contract exists to end. The row is informational, and it only appears when the scan is slow
 * enough that its absence would look like a hang.
 */
async function loadLibrary(): Promise<void> {
  const current = librarySource();
  scanAttempted = true;
  contentView.loading = true;
  bump();

  const slow: SlowScanActivity = { handle: null };
  const timer = setTimeout(() => {
    slow.handle = beginActivity({
      source: SOURCE,
      status: "Reading the project's directories…",
      title: "Scan project files",
    });
  }, SCAN_ACTIVITY_DELAY_MS);

  try {
    await current.rows();
    const failures = current.failures();
    if (failures.length > 0) {
      const detail = failures.map((f) => `${f.dir} — ${f.error}`).join("\n");
      const summary = `Could not read ${failures.length} project ${
        failures.length === 1 ? "directory" : "directories"
      } — this list is incomplete.`;
      // A Problem, not a toast: the list on screen is wrong until this is fixed, and the fix is a
      // Command the row can run.
      notify.error(summary, {
        action: "content.refresh",
        detail,
        key: SCAN_PROBLEM_KEY,
        path: failures[0]!.dir,
        source: SOURCE,
        tier: "problem",
      });
      slow.handle?.setStatus(summary);
    }
    slow.handle?.done(`${current.files().length} file(s)`);
  } catch (error) {
    // `scanLibrary` does not reject, so reaching here means the platform itself is gone.
    const message = "Could not scan the project's files.";
    if (slow.handle) {
      slow.handle.fail(message);
    } else {
      notify.error(message, {
        action: "content.refresh",
        detail: errorMessage(error),
        key: SCAN_PROBLEM_KEY,
        source: SOURCE,
        tier: "problem",
      });
    }
  } finally {
    clearTimeout(timer);
    contentView.loading = false;
    // A finished scan is new input: a preview that failed before it is worth asking again.
    invalidatePreviews();
    // The Collections panel draws the counts this scan just produced; it tracks this revision.
    bump();
  }
}

/** Re-scan from scratch — the Retry behind the Problem. */
export async function refreshLibrary(): Promise<void> {
  source = null;
  scanAttempted = false;
  invalidatePreviews();
  for (const panel of _active.values()) {
    panel.cache.clear();
  }
  await loadLibrary();
}

// ─── The mounted pane ────────────────────────────────────────────────────────

interface ActiveLibraryPane {
  /** The pane whose stage this home is drawn on. The map key, held on the record too. */
  paneId: string;
  tabId: string;
  scope: EffectScope;
  wrap: HTMLElement;
  surface: LibrarySurfaceHandle;
  cache: ReturnType<typeof createPreviewCache>;
  observer: ReturnType<typeof createPreviewObserver>;
  /** The scroller, once the document has rendered it. Announced through `onNodeCreated`. */
  scroller: HTMLElement | null;
  /** Slot elements awaiting a preview, keyed by the element itself. */
  pending: WeakMap<Element, string>;
  /** The live preview slot for each path, so a resolved render finds it. */
  slots: Map<string, HTMLElement>;
  /**
   * Paths whose preview is being built right now.
   *
   * Without this a repaint mid-load asks for the same document again: the settle pass runs over
   * every slot on screen, so a slot whose first read has not resolved would be asked a second time,
   * and a scroll through a long list would read each document several times over.
   */
  pendingPaths: Set<string>;
  /**
   * Paths whose last preview attempt came back empty, with the {@link previewEpoch} it failed under.
   * Such a path is not asked again on every repaint; it is asked once the epoch moves, or when its
   * card scrolls out of view and back in.
   */
  failed: Map<string, string>;
  /** The coalesced post-repaint pass; see {@link scheduleSettle}. */
  settleTimer: ReturnType<typeof setTimeout> | null;
  /** Stops listening for the collection-pages index. */
  unlisten: () => void;
}

/**
 * The home mounted in each pane, keyed by pane id.
 *
 * ONE instance per pane, not per window: pane B mounting the home must not destroy pane A's
 * `IntersectionObserver`, preview cache and effect scope while pane A's DOM is still on screen.
 */
const _active = new Map<string, ActiveLibraryPane>();

/** The home mounted in a pane, or null. */
function activeIn(paneId: string): ActiveLibraryPane | null {
  return _active.get(paneId) ?? null;
}

/** Whether the home is live in this pane for this tab — the canvas-render fast-path guard. */
export function libraryPaneMounted(paneId: string, tab: Tab): boolean {
  const panel = activeIn(paneId);
  return (
    panel !== null && panel.tabId === tab.id && panel.wrap.isConnected && panel.surface.attached()
  );
}

/** Tear one pane's home down (mode change, tab switch, project close). Idempotent. */
export function detachLibraryPane(paneId: string): void {
  const panel = _active.get(paneId);
  if (!panel) {
    return;
  }
  if (panel.settleTimer !== null) {
    clearTimeout(panel.settleTimer);
    panel.settleTimer = null;
  }
  panel.unlisten();
  panel.observer.destroy();
  panel.cache.clear();
  panel.slots.clear();
  panel.pendingPaths.clear();
  panel.failed.clear();
  panel.scope.stop();
  panel.surface.dispose();
  _active.delete(paneId);
  setViewHost(paneId, null);
}

// ─── Geometry ────────────────────────────────────────────────────────────────

/** The window for the current layout, or the whole list for a layout that does not window. */
function windowFor(
  panel: ActiveLibraryPane | null,
  layout: LibraryLayout,
  count: number,
): WindowRange {
  const metric = LAYOUT_METRICS[layout];
  const scroller = panel?.scroller ?? null;
  if (!metric.windowed || !scroller) {
    return { end: count, padBottom: 0, padTop: 0, start: 0, totalRows: count };
  }
  return computeWindow({
    columns: columnsAt(layout, scroller.clientWidth),
    count,
    rowHeight: metric.rowHeight,
    scrollTop: scroller.scrollTop,
    viewportHeight: scroller.clientHeight,
  });
}

// ─── Previews ────────────────────────────────────────────────────────────────

/** Build a preview and attach it to whichever slot is currently showing that path. */
async function fillPreview(panel: ActiveLibraryPane, path: string) {
  // Only ever entered once per path at a time: both callers refuse a path already in flight.
  panel.pendingPaths.add(path);
  /** A box to ask again for at once, after this render has let go of the path. */
  let retry: HTMLElement | null = null;
  try {
    const epoch = previewEpoch();
    const rendered = await previewFor(path, panel.cache);
    if (activeIn(panel.paneId) !== panel) {
      return;
    }
    const slot = panel.slots.get(path);
    if (!rendered) {
      /* Remember the failure rather than give up on the box: a preview that failed while the
         project was still settling (the registry not yet scanned, a dependency not yet written)
         is asked again once the inputs move, or when the card comes back into view. */
      if (!slot?.isConnected) {
        panel.failed.set(path, epoch);
      } else if (epoch === previewEpoch()) {
        panel.failed.set(path, epoch);
        panel.pending.set(slot, path);
        panel.observer.observeAgain(slot);
      } else {
        /* The inputs moved while this render ran, so the settle pass that moved them found the
           path in flight and skipped it: ask again under the inputs as they are now. */
        panel.failed.delete(path);
        retry = slot;
      }
      return;
    }
    panel.failed.delete(path);
    if (slot?.isConnected && !shownPreview(slot)) {
      mountPreview(slot, rendered);
    }
  } finally {
    panel.pendingPaths.delete(path);
    // After the release, because an observer with no IntersectionObserver reports synchronously.
    if (retry) {
      panel.pending.set(retry, path);
      panel.observer.observe(retry);
    }
  }
}

/** Fill a slot from the cache, or watch it — whichever the cache and the in-flight set allow. */
function tendSlot(panel: ActiveLibraryPane, slot: HTMLElement, path: string): void {
  // Read the cache BEFORE the "already filled" shortcut, because the read is what marks the entry
  // As recently used. Skipping it let a preview that was on screen — and therefore never touched —
  // Drift to the tail of the LRU, get evicted, get detached, and be re-rendered on the next
  // Repaint: the 300-page measurement showed 560 reads for 300 documents until this line moved.
  const cached = panel.cache.get(path);
  if (shownPreview(slot)) {
    return;
  }
  if (cached) {
    mountPreview(slot, cached);
    return;
  }
  if (panel.pendingPaths.has(path)) {
    return;
  }
  panel.pending.set(slot, path);
  if (panel.failed.get(path) === previewEpoch()) {
    // Failed under these very inputs: asking again now would fail again, so wait for re-entry.
    panel.observer.observeAgain(slot);
    return;
  }
  panel.failed.delete(path);
  panel.observer.observe(slot);
}

/**
 * What the document announced: a preview box, created and still detached.
 *
 * The one seam a live preview can arrive through — the document renders the box and nothing inside
 * it (specs/studio-ui-guidelines.md §9.4, "an island attaches through `onNodeCreated`").
 */
function previewSlot(panel: ActiveLibraryPane, slot: HTMLElement, path: string): void {
  panel.slots.set(path, slot);
  tendSlot(panel, slot, path);
}

/**
 * The pass that runs once the document has reconciled, coalesced onto a task of its own.
 *
 * A document repaint is not a moment this module is present at: writing the projection returns
 * immediately and the runtime's keyed arrays reconcile a microtask later. Two things happen then:
 * observations of cards that left the window are released (an observation of a detached node can
 * never fire again, and it pins the card's subtree), and every visible slot is tended, which keeps
 * it at the head of the LRU and refills a box an eviction emptied.
 */
function scheduleSettle(panel: ActiveLibraryPane): void {
  if (panel.settleTimer !== null) {
    return;
  }
  panel.settleTimer = setTimeout(() => {
    panel.settleTimer = null;
    if (activeIn(panel.paneId) !== panel) {
      return;
    }
    panel.observer.releaseDetached();
    const previews = PREVIEW_LAYOUTS.has(collectionView().layout);
    for (const [path, slot] of panel.slots) {
      if (!slot.isConnected) {
        panel.slots.delete(path);
        continue;
      }
      if (previews) {
        tendSlot(panel, slot, path);
      }
    }
  }, 0);
}

// ─── Opening ─────────────────────────────────────────────────────────────────

/**
 * Open a row: a page in Design, an entry where it is written (`content/entry-open.ts`).
 *
 * The same answer whichever collection drew the row, because the file says what it is: a page is
 * Design's, and activating it enters Design (§22.1).
 */
export function openLibraryFile(file: Pick<LibraryFile, "path" | "collection" | "record">): void {
  const from = document.activeElement;
  void open(file).then(() => {
    // After the render frame, which draws the new tab and takes the home down.
    requestAnimationFrame(() => setTimeout(focusOpenedTab, 0, from));
  });
}

/**
 * Give the tab of the document that just opened a keyboard that is lost, or still on the row or
 * card (`from`) of a home that is going.
 */
function focusOpenedTab(from: Element | null): void {
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected && active !== from) {
    return;
  }
  const id = tabOfPane(workspace.activePaneId)?.id;
  const strip = [...document.querySelectorAll<HTMLElement>('jx-tab[part="tab"]')].find(
    (each) => each.dataset.tab === id,
  );
  strip?.focus();
}

async function open(file: Pick<LibraryFile, "path" | "collection" | "record">): Promise<void> {
  if (file.record) {
    /* A record of a file-backed collection opens in its entry form: that one row's fields, typed
       by the collection's schema, kept in its file's grid (`content/record-entry.ts`). */
    await openRecordEntry(file.record.source, file.record.row);
  } else if (file.collection === null || file.collection === PAGES_COLLECTION) {
    await openFileInTab(file.path);
  } else {
    await openEntry(file.path);
  }
}

// ─── Context menu ────────────────────────────────────────────────────────────

/**
 * The per-file menu the home has up, if any.
 *
 * One handle, because only one can be open: the kit's menu is a popover on the platform's own top
 * layer, and opening a second while the first is up is how two of them end up light-dismissing each
 * other.
 */
let _menu: MenuHandle | null = null;

function closeLibraryMenu(): void {
  _menu?.close();
  _menu = null;
}

/** The scanned file at a path, or null when the scan has moved on since the row was drawn. */
function fileAt(path: string): LibraryFile | null {
  return (
    librarySource()
      .files()
      .find((file) => file.path === path) ?? null
  );
}

/** The per-file menu, opened at the pointer. Region `content`. */
function showLibraryContextMenu(path: string, x: number, y: number): void {
  const file = fileAt(path);
  // A record is a row of a file: renaming, duplicating or deleting "it" would act on the file.
  if (!file || file.record) {
    return;
  }
  closeLibraryMenu();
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
  _menu = openMenu({
    label: "File actions",
    onClosed: (handle) => {
      if (_menu === handle) {
        _menu = null;
      }
    },
    origin: { x, y },
    region: "content",
    rows: [
      row("open", "Open", () => {
        openLibraryFile(file);
      }),
      row(
        "rename",
        "Rename…",
        () => {
          void renameLibraryFile(file);
        },
        { dividerAbove: true },
      ),
      /* Not offered without raw bytes, as in the Media workspace (studio.md §9.3): a copy made as
         text would be a damaged copy of anything that is not UTF-8. */
      ...(getPlatform().readFileBytes !== undefined
        ? [
            row("duplicate", "Duplicate", () => {
              void duplicateLibraryFile(file);
            }),
          ]
        : []),
      row(
        "delete",
        "Delete",
        () => {
          void deleteLibraryFile(file);
        },
        { destructive: true, dividerAbove: true },
      ),
    ],
  });
}

/**
 * The rename dialog: the same copy, the same refusals and the same commit as the Files panel's.
 *
 * A rename here rewrites references exactly as one in the sidebar does and replaces a destination
 * just as silently, and an open tab has to follow the file. Two flows that disagreed about any of
 * that is the divergence the shared helpers exist to prevent.
 */
async function renameLibraryFile(file: LibraryFile) {
  const path = file.path.replaceAll("\\", "/");
  const taken = await listRenameSiblings(path, SOURCE);
  if (taken === null) {
    return;
  }
  const message = await renamePromptMessage(file.path);
  const prompt: PromptDialogOptions = {
    confirmLabel: "Rename",
    select: "stem",
    validate: (value) => renameRefusal(path, value, taken) || componentTagClash(path, value),
    value: file.name,
  };
  if (message !== undefined) {
    prompt.message = message;
  }
  const newName = await showPromptDialog("Rename", prompt);
  if (!newName || newName === file.name) {
    return;
  }
  const parent = parentDirOf(path);
  const newPath = parent === "." ? newName : `${parent}/${newName}`;
  try {
    const report = await commitRename(path, newPath);
    invalidateLibrary();
    await loadLibrary();
    notifyMoveOutcome(renameStatus(newName, report), report, newPath);
  } catch (error) {
    notify.error(`Could not rename ${file.name}.`, {
      detail: errorMessage(error),
      path: file.path,
      source: SOURCE,
    });
  }
}

/**
 * Copy the file beside itself, through the one copy Studio has (`duplicateAsset`): byte for byte,
 * under a name nothing else has. A file listed here is usually text, but not provably so. A
 * collection that declares no format lists whatever its folder holds, and a declared Markdown
 * collection can hold a Latin-1 entry, which a read as UTF-8 would have damaged. `document` is what
 * keeps a copy that IS text openable on a backend that files an upload as a binary.
 */
async function duplicateLibraryFile(file: LibraryFile) {
  const copy = await duplicateAsset(file.path.replaceAll("\\", "/"), {
    document: true,
    source: SOURCE,
  });
  if (copy !== null) {
    invalidateLibrary();
    await loadLibrary();
  }
}

/**
 * What a collection lists under its view: every file, the files in the working language (§20.6),
 * what each says, the Filter that applies, and the files left once the search, the language and the
 * Filter are applied. The home draws from it, and the Table's selection reads it, so "every post"
 * is the posts the reader is looking at.
 */
function listing(collection: ReturnType<typeof shownCollection>, view: CollectionViewState) {
  /* The record the collection's grid saves too: columns, sort and grouping set on either. */
  const saved = loadGridLayout(savedViewId(collection.key));
  const current = librarySource();
  const working = workingLanguage();
  const all = filterLibrary(current.files(), { collection: collection.key, query: "" });
  const scoped = filterLibrary(current.files(), {
    collection: collection.key,
    locale: working,
    query: "",
  });
  const factsOf = entryFactsFor(collection, view.layout);
  /* What the entries say is read from the working language's alone: the Filter's values, whether it
     is drawn, the Board's grouping and the Date and Status columns are about the entries listed, so
     a status only the English videos carry is no choice in the Spanish view (§20.6). */
  const facts = scoped.map((file) => factsOf(file));
  const schema = collection.kind === "collection" ? collectionSchema(collection.key) : null;
  const def = collection.kind === "collection" ? entryCollection(collection.key)?.def : null;
  const fieldColumns = entryFieldColumns(schema, listedElsewhere(schema, def));
  const enums = fieldEnums(schema);
  /* A grouping set in the collection's saved view is the field the Board groups by; with none, the
     schema's own choice. */
  const grouped = chosenField(saved?.groupBy ?? null, fieldColumns, schema);
  const boardField = grouped
    ? { ...grouped, order: enums.get(grouped.name) ?? [] }
    : boardFieldOf(fieldColumns, enums, facts);
  const locales = libraryLocales(all);
  const columns = libraryColumns(collection.key, {
    // A date the schema declares is a column even before an entry fills it in.
    date: declaredDateField(schema) !== null || facts.some((entry) => (entry?.date ?? "") !== ""),
    fields: fieldColumns,
    // Under one working language every row would read the same language.
    locale: working === "" && locales.length > 1,
    status: facts.some((entry) => (entry?.status ?? "") !== ""),
  });
  const names = {
    date: declaredDateField(schema) ?? "date",
    status: holdSwitch(def)?.field ?? "status",
    title: titleFieldOf(schema) ?? "title",
  };
  /* The same columns under the grid's field names, which is what a saved view records. */
  const viewColumns = columns.map((column) => gridNamed(column, names));
  // Pages are listed by route; the Filter is a collection's, over what its entries say.
  const filterField = collection.kind === "collection" ? filterFieldOf(facts, boardField) : null;
  const filterValue =
    filterField !== null && filterField.values.includes(view.filter) ? view.filter : "";
  const statusField = holdSwitch(def) ? names.status : null;
  const valueOf = rowValues(viewColumns, schema, factsOf);
  /* The search box is the view's filter: every column's text and the path, as in the grid. The
     file facts the grid has no column for are left out. */
  /* The hold field is searched by the label a reader sees, not by the value behind it. */
  const searchable = viewColumns
    .filter((column) => !["modified", "locale", "status"].includes(column.homeField))
    .map((column) => column.field);
  const matching = scoped.filter(
    (file) =>
      rowMatchesText(
        (field) => (field === STATUS_LABEL ? (factsOf(file)?.status ?? "") : valueOf(file, field)),
        [
          PATH_FIELD,
          "name",
          STATUS_LABEL,
          ...searchable,
          ...Object.keys(factsOf(file)?.fields ?? {}).filter((field) => field !== statusField),
        ],
        view.query,
      ) &&
      (filterField === null ||
        filterValue === "" ||
        filterField.matches(factsOf(file), filterValue)),
  );
  // Only the Table and Cards are flat lists, which grouping gathers; the others group themselves.
  const gathers = view.layout === "table" || view.layout === "cards";
  const filtered = arranged(
    collection.kind === "pages" ? inRouteOrder(matching) : matching,
    valueOf,
    schema,
    saved?.sort ?? null,
    gathers ? (saved?.groupBy ?? null) : null,
  );
  return {
    all,
    boardField,
    // Grouped by the hold field, the Board names its columns by status, as it does unasked.
    boardChosen: grouped !== null && grouped.name !== statusField,
    factsOf,
    facts,
    filterField,
    filterValue,
    filtered,
    schema,
    saved,
    scoped,
    viewColumns,
    working,
  };
}

/** The field a saved grouping names, when the collection has it. */
function chosenField(
  name: string | null,
  listed: readonly EntryFieldColumn[],
  schema: ContentTypeSchema | null,
): EntryFieldColumn | null {
  if (name === null) {
    return null;
  }
  const column = listed.find((candidate) => candidate.name === name);
  if (column) {
    return column;
  }
  const field = schema?.properties?.[name];
  return field ? { list: field.type === "array", name, title: fieldTitle(name) } : null;
}

/** A column of the home, keyed by the grid's field name, remembering the home's own. */
type HomeColumn = GridColumn & { homeField: string };

/** The search's stand-in field for the status a reader sees. */
const STATUS_LABEL = "__status";

/** A home column under the field name the grid and a saved view know it by. */
function gridNamed<C extends { field: string }>(column: C, names: EntryFieldNames) {
  return { ...column, field: viewFieldOf(column.field, names), homeField: column.field };
}

/** The same column back under the home's own key, which the stylesheet sizes by. */
function homeNamed<C extends { field: string; homeField: string }>(column: C): C {
  return { ...column, field: column.homeField };
}

/** The kind a schema field sorts as. */
function sortKind(schema: ContentTypeSchema | null, field: string): GridColumn["kind"] {
  const prop = schema?.properties?.[field];
  const kind = prop ? kindForProp(prop) : "string";
  return kind === "number" || kind === "boolean" ? kind : "string";
}

/** What a listed file holds in a grid field, typed as the schema types it. */
function rowValues(
  columns: readonly HomeColumn[],
  schema: ContentTypeSchema | null,
  factsOf: EntryFactsOf,
): (file: LibraryFile, field: string) => GridCellValue {
  const homeKeys = new Map(columns.map((column) => [column.field, column.homeField]));
  return (file, field) => {
    if (field === PATH_FIELD || field === "name") {
      return cellText(file, field === "name" ? "name" : "path");
    }
    const entry = factsOf(file);
    const key = homeKeys.get(field);
    // The Status column shows a label; the grid's column holds the field behind it.
    const text =
      key === undefined || key === "status"
        ? String(entry?.fields?.[field] ?? "")
        : cellText(file, key, entry);
    const kind = sortKind(schema, field);
    if (text === "" || kind === "string") {
      return text;
    }
    return kind === "number" ? Number(text) : text === "true";
  };
}

/** The files in a saved view's order: by its sort, then gathered by its grouping. */
function arranged(
  files: readonly LibraryFile[],
  valueOf: (file: LibraryFile, field: string) => GridCellValue,
  schema: ContentTypeSchema | null,
  sort: GridSortSpec | null,
  grouping: string | null,
): readonly LibraryFile[] {
  if (sort === null && grouping === null) {
    return files;
  }
  const byPath = new Map(files.map((file) => [file.path, file]));
  return orderRowKeys(
    [...byPath.keys()],
    (path, field) => valueOf(byPath.get(path)!, field),
    sort ? [{ field: sort.field, kind: sortKind(schema, sort.field) }] : [],
    sort,
    grouping,
  ).flatMap((path) => {
    const file = byPath.get(path);
    return file ? [file] : [];
  });
}

/**
 * What each page is, as the Pages Table says under its title (§22.5): the home page, or a
 * collection's template page with how many pages it makes. Any other page is just itself.
 *
 * Each of a collection's template pages counts the entries in its own language, since those are the
 * pages it makes: `pages/bn/videos/[slug].json` makes one page per Bengali video, not one per video
 * in every language. A page served in no language makes one per entry the working language lists
 * (§20.6), so the count beside it is the one the Collections and Site panels show.
 */
let subtitlesMemo: {
  files: readonly LibraryFile[];
  working: string;
  subtitles: Map<string, string>;
} | null = null;
function pageSubtitles(working: string): Map<string, string> {
  const files = librarySource().files();
  // One answer per scan and language: a repaint (a scroll, a view switch) must not re-count.
  if (subtitlesMemo?.files === files && subtitlesMemo.working === working) {
    return subtitlesMemo.subtitles;
  }
  const subtitles = new Map<string, string>();
  let complete = true;
  // Pages itself is no collection a page expands over: only the declared ones have template pages.
  for (const collection of contentCollections().filter((each) => each.kind === "collection")) {
    const pages = peekCollectionPages(collection.key);
    if (pages === undefined) {
      complete = false;
    }
    for (const page of pages ?? []) {
      const locale = page.locale ?? working;
      const count = filterLibrary(files, { collection: collection.key, locale, query: "" }).length;
      const noun = count === 1 ? collection.item : collection.title.toLowerCase();
      subtitles.set(page.path, `One page per ${collection.item} · ${count} ${noun}`);
    }
  }
  // Remembered only once the template-page index has answered for every collection.
  subtitlesMemo = complete ? { files, subtitles, working } : null;
  return subtitles;
}

/** A Pages row's title cell, with what the page is beneath it. */
function withPageSubtitle(row: LibraryRow, subtitles: ReadonlyMap<string, string>): LibraryRow {
  const sub =
    subtitles.get(row.path) ??
    (row.cells.find((cell) => cell.field === "url")?.text === "/" ? "Home page" : "");
  for (const cell of row.cells) {
    if (cell.field === "title") {
      cell.sub = sub;
    }
  }
  return row;
}

/** The paths the shown collection lists right now. */
function listedPaths(): string[] {
  const collection = shownCollection();
  return listing(collection, collectionView(collection.key)).filtered.map((file) => file.path);
}

/**
 * Delete every ticked entry of the shown collection, after one confirmation that names how many
 * (§22.5). Each file is deleted on its own, so one that cannot be leaves the rest deleted and is
 * reported by name; the selection is cleared either way, because what it named has changed.
 */
async function deleteSelectedEntries(): Promise<void> {
  const collection = shownCollection();
  const view = collectionView(collection.key);
  const listed = new Set(listedPaths());
  // Never empty: the bar that offers Delete is drawn only while something listed is ticked.
  const paths = view.selected.filter((path) => listed.has(path));
  const noun = paths.length === 1 ? collection.item : collection.title.toLowerCase();
  const confirmed = await showConfirmDialog(
    `Delete ${paths.length} ${noun}?`,
    [
      `This deletes ${paths.length === 1 ? "its file" : "their files"} and cannot be undone.`,
      unsavedLostLine(paths),
    ]
      .filter(Boolean)
      .join(" "),
    { confirmLabel: "Delete", destructive: true },
  );
  if (!confirmed) {
    return;
  }
  const failed: string[] = [];
  for (const path of paths) {
    try {
      await deletePath(path);
      closeDeletedTabs(path);
    } catch {
      failed.push(path);
    }
  }
  view.selected = [];
  invalidateUsages();
  invalidateLibrary();
  await loadLibrary();
  if (failed.length === 0) {
    notify.success(`Deleted ${paths.length} ${noun}`);
  } else {
    notify.error(
      `Could not delete ${failed.length} of ${paths.length} ${collection.title.toLowerCase()}.`,
      {
        detail: failed.join(", "),
        source: SOURCE,
      },
    );
  }
}

async function deleteLibraryFile(file: LibraryFile) {
  const confirmed = await confirmFileDelete(file);
  if (!confirmed) {
    return;
  }
  try {
    await deletePath(file.path);
    closeDeletedTabs(file.path);
    invalidateUsages();
    invalidateLibrary();
    await loadLibrary();
    notify.success(`Deleted ${file.name}`);
  } catch (error) {
    notify.error(`Could not delete ${file.name}.`, {
      detail: errorMessage(error),
      path: file.path,
      source: SOURCE,
    });
  }
}

// ─── The collection's page ───────────────────────────────────────────────────

/** The template a collection's page is drawn in, as the header line names it. */
function templateClause(page: CollectionPage, defaultLayout: string | null): string {
  if (page.layout === false) {
    return "with no template";
  }
  const layout = page.layout ?? defaultLayout;
  return layout ? `using ${templateDisplayName(layout)}` : "with no template";
}

/**
 * The header line: where a collection's entries are published (§22.5).
 *
 * Pages have no line (a page is its own page), a collection whose index has not been read says
 * nothing yet, and a collection with no page says so with the way to add one.
 *
 * @param working - The working language (§20.6), `""` for every one: a collection with no page in
 *   it says whose entries have none.
 */
export function pageLineFor(
  collection: ContentCollection,
  page: CollectionPage | null | undefined,
  defaultLayout: string | null,
  every: readonly CollectionPage[] = [],
  working = "",
): LibraryPageLine {
  const hidden: LibraryPageLine = {
    designLabel: "",
    pattern: "",
    state: "hidden",
    template: "",
    text: "",
  };
  if (collection.kind === "pages") {
    return hidden;
  }
  if (page === undefined) {
    return { ...hidden, state: "loading", text: "Finding where these entries are published…" };
  }
  if (page === null) {
    // Under a working language, the language is what has no page: another may well have one.
    const whose = working === "" ? "Entries" : `Entries in ${localeLabel(working)}`;
    return { ...hidden, state: "none", text: `${whose} have no page of their own` };
  }
  /* Every language, when the view shows every language and the collection has a page in more than
     one: naming only the default language's page under "All" says the others have none. Each is
     named by its language, in the order the index holds them; one template clause when they share
     a template, else each its own. */
  // In the order the project declares its languages, the default first, as every language list is.
  const order = projectLocales();
  const rank = (locale: string | null) => {
    const at = locale === null ? -1 : order.indexOf(locale);
    return at === -1 ? order.length : at;
  };
  const localized = every
    .filter((each) => each.locale !== null)
    .toSorted((a, b) => rank(a.locale) - rank(b.locale));
  if (localized.length > 1) {
    const clauses = new Set(localized.map((each) => templateClause(each, defaultLayout)));
    return {
      designLabel: `Design the ${collection.item} page`,
      pattern: localized.map((each) => `${each.pattern} (${each.locale})`).join(", "),
      state: "page",
      template: clauses.size === 1 ? [...clauses][0]! : "using a template per language",
      text: `Each ${collection.item} has a page in each language at`,
    };
  }
  return {
    designLabel: `Design the ${collection.item} page`,
    pattern: page.pattern,
    state: "page",
    template: templateClause(page, defaultLayout),
    text: `Each ${collection.item} has a page at`,
  };
}

/**
 * The collection's template page the header line names (§22.5): under every language, the default
 * language's; under a working language, that language's own or none, never another language's
 * standing in for it ({@link pageInLanguage}, §20.6). `undefined` while the index is being read.
 */
function workingCollectionPage(name: string, working: string): CollectionPage | null | undefined {
  if (working === "") {
    return peekCollectionPage(name, "");
  }
  const pages = peekCollectionPages(name);
  return pages === undefined ? undefined : pageInLanguage(pages, working);
}

/** Open the collection's page in Design: activating it enters Design (§22.1). */
function designCollectionPage(name: string): void {
  // The page in the working language: the one the reader is looking at.
  const page = workingCollectionPage(name, workingLanguage());
  if (page) {
    void openFileInTab(page.path);
  }
}

/**
 * Write the collection's page, as Add new's own-page option does, then show the new line. Under a
 * working language the line said that language has no page, so the page written is that
 * language's.
 */
async function addCollectionPageFor(name: string): Promise<void> {
  const { addCollectionPage } = await import("../create/add-new-flow");
  const working = workingLanguage();
  await addCollectionPage(name, working === "" ? undefined : working);
}

// ─── The projection ──────────────────────────────────────────────────────────

/** A toolbar chip, marked when it is the one in force. */
function chip(key: string, label: string, active: boolean): LibraryChip {
  return { checked: ariaBoolean(active), key, label };
}

/** The sentence a filter that matched nothing prints, naming every facet rather than one. */
function noMatchMessage(
  collection: ContentCollection,
  view: CollectionViewState,
  working: string,
): string {
  const where = `${working === "" ? "" : ` in ${localeLabel(working)}`}${
    view.filter === "" ? "" : ` filtered to ${view.filter}`
  }`;
  const term = view.query.trim();
  return `No ${collection.kind === "pages" ? "pages" : collection.title.toLowerCase()} match${
    term ? ` “${term}”` : ""
  }${where}.`;
}

/**
 * " 12 in other languages." under a collection empty in the working language but not in all of
 * them, so the reader knows the language is what emptied it; `""` when nothing is hidden.
 */
function otherLanguages(all: number): string {
  return all === 0 ? "" : ` ${all} in other languages.`;
}

/** Which of the eight things the body draws right now. */
function viewKind(
  current: LibrarySource,
  layout: LibraryLayout,
  matched: number,
  total: number,
): LibraryViewKind {
  if (matched > 0) {
    return layout;
  }
  if (contentView.loading || !current.scanned()) {
    return "loading";
  }
  if (current.failures().length > 0) {
    return "incomplete";
  }
  return total === 0 ? "empty" : "nomatch";
}

/**
 * A collection's entry files, in scan order. The ONE list both the Content home and the Collections
 * panel read entry summaries for: the summary cache keeps one list per collection, so two
 * differently-ordered lists would each evict the other's read.
 */
export function collectionEntryPaths(key: string): string[] {
  return librarySource()
    .files()
    .filter((file) => file.collection === key)
    .map((file) => file.path);
}

/**
 * What each entry of a declared collection says about itself (title, status, date), read once
 * through the Collections panel's summaries. Pages and a file-backed collection (whose entries are
 * rows of one file) answer nothing, and so does every entry until the read lands.
 */
function entryFactsFor(collection: ContentCollection, layout: LibraryLayout): EntryFactsOf {
  if (collection.kind === "pages") {
    return librarySource().scanned() ? pageFactsFor(layout === "table") : entryFactsFrom(new Map());
  }
  if (collection.fileBacked) {
    /* A record's facts are its fields, read with the file by the scan; it is dated by its own date
       field, as an entry file is, so the Calendar never falls back to the one file's mtime. */
    const schema = collectionSchema(collection.key);
    const records = librarySource()
      .files()
      .filter((file) => file.collection === collection.key && file.record);
    return entryFactsFrom(
      new Map(
        records.map((file) => {
          const { fields } = file.record!;
          const dateField = dateFieldOf(schema, fields);
          const date = dateField === null ? "" : entryDay(fields[dateField] ?? "");
          // A record's picture is its image field, relative to the file that holds it.
          const thumb = entryThumb(file.record!.source, fields, schema);
          return [file.path, { date, fields, status: "", thumb, title: file.name }];
        }),
      ),
    );
  }
  if (!librarySource().scanned()) {
    return entryFactsFrom(new Map());
  }
  const summaries = peekEntrySummaries(collection.key, collectionEntryPaths(collection.key));
  const byPath = new Map<string, EntryFacts>(
    (summaries ?? []).map((entry) => [
      entry.path,
      {
        date: entry.date,
        fields: entry.fields,
        status: entry.status,
        thumb: entry.thumb,
        title: entry.title,
      },
    ]),
  );
  return entryFactsFrom(byPath);
}

/**
 * What each page says about itself in the Pages table: its name, as the Site panel gives it (Home,
 * About, "Post page" for a collection's page) and its template.
 *
 * The name comes from the route, so it is there before any file is read; the template arrives with
 * the page summaries. A page has no status: `hold` rules are written on a content type and a page
 * belongs to none, so nothing in a build could act on one. Only the Table draws a template, so only
 * the Table reads the pages: Cards, Calendar and Board name a page by its route and read nothing.
 */
function pageFactsFor(readPages: boolean): EntryFactsOf {
  const paths = collectionEntryPaths(PAGES_COLLECTION);
  const summaries = readPages ? peekPageSummaries(paths) : null;
  const declared = new Set(Object.keys(projectState?.projectConfig?.content ?? {}));
  const fallback = defaultLayoutPath();
  const { i18n } = resolveI18n(projectState?.projectConfig ?? {});
  const byPath = new Map<string, EntryFacts>(
    paths.map((path) => {
      const summary = summaries?.get(path);
      const collection = summary?.contentType ?? null;
      const layout = summary === undefined ? undefined : (summary.layout ?? fallback ?? false);
      return [
        path,
        {
          date: "",
          status: "",
          template:
            layout === undefined ? "" : layout === false ? "None" : templateDisplayName(layout),
          title:
            collection !== null && declared.has(collection)
              ? localeMarked(`${singularLabel(collection)} page`, path, i18n)
              : pageLabel(fileToRoute(path), path, i18n),
        },
      ];
    }),
  );
  return entryFactsFrom(byPath);
}

/** Pages in the order the router matches them, the order the Site panel lists them in. */
function inRouteOrder(files: readonly LibraryFile[]): readonly LibraryFile[] {
  return files
    .map((file) => ({ file, route: fileToRoute(file.path) }))
    .toSorted((a, b) => compareRoutes(a.route, b.route) || a.file.path.localeCompare(b.file.path))
    .map(({ file }) => file);
}

/** A declared collection's schema, or null for one that declares none. */
function collectionSchema(key: string): ContentTypeSchema | null {
  return entryCollection(key)?.schema ?? declaredCollectionSchema(key);
}

/** The fields the Table names in a column of their own already: what an entry is called, its date. */
function listedElsewhere(
  schema: ContentTypeSchema | null,
  def?: HoldBearer | null,
): ReadonlySet<string> {
  const skip = new Set<string>();
  const title = titleFieldOf(schema);
  const date = declaredDateField(schema);
  // The Status column already says what a hold switch says.
  for (const name of [title, date, holdSwitch(def)?.field ?? null]) {
    if (name !== null) {
      skip.add(name);
    }
  }
  return skip;
}

/** Each field's declared string `enum`, the order a Board grouped by it draws its columns in. */
function fieldEnums(schema: ContentTypeSchema | null): ReadonlyMap<string, readonly string[]> {
  const enums = new Map<string, readonly string[]>();
  for (const [name, field] of Object.entries(schema?.properties ?? {})) {
    if (Array.isArray(field.enum)) {
      enums.set(
        name,
        field.enum.filter((value) => isString(value)),
      );
    }
  }
  return enums;
}

/** The field the Filter narrows a collection by, and the values it offers. */
export interface FilterField {
  /** "Status", or the field's own title. */
  title: string;
  /** The values offered, in the order the Board stands its columns in. */
  values: readonly string[];
  /** Whether an entry with these facts has `value`. */
  matches: (facts: EntryFacts | undefined, value: string) => boolean;
}

/**
 * What the Filter narrows by: an entry's **status** where the collection has `hold` rules, else the
 * field its Board groups by (`boardFieldOf`: the first field with an `enum`, else the first whose
 * values repeat; a list field by each of its items). The same choice the Board makes, so the Filter
 * offers exactly the columns the Board draws. `null` when nothing groups the entries.
 */
export function filterFieldOf(
  facts: readonly (EntryFacts | undefined)[],
  field: BoardField | null,
): FilterField | null {
  const statuses = [...new Set(facts.flatMap((entry) => (entry?.status ? [entry.status] : [])))];
  if (statuses.length > 0) {
    return {
      matches: (entry, value) => (entry?.status ?? "") === value,
      title: "Status",
      // Held work first, which is what someone filtering by status has come to find.
      values: statuses.toSorted((a, b) =>
        a === NOT_HELD ? 1 : b === NOT_HELD ? -1 : a.localeCompare(b),
      ),
    };
  }
  if (!field) {
    return null;
  }
  const held = new Set(
    facts.flatMap((entry) => fieldValues(entry?.fields?.[field.name], field.list)),
  );
  const values =
    field.order.length > 0
      ? [...field.order, ...[...held].filter((value) => !field.order.includes(value)).toSorted()]
      : [...held].toSorted((a, b) => a.localeCompare(b));
  return {
    matches: (entry, value) => fieldValues(entry?.fields?.[field.name], field.list).includes(value),
    title: field.title,
    values,
  };
}

/** The heading of the date field a collection's schema declares, or null when it declares none. */
function dateTitleOf(schema: ContentTypeSchema | null): string | null {
  const field = declaredDateField(schema);
  return field === null ? null : fieldTitle(field);
}

/** The Calendar, dated by the date column the view sorts by when it sorts by one. */
function sortedCalendar(
  files: readonly LibraryFile[],
  factsOf: EntryFactsOf,
  schema: ContentTypeSchema | null,
  sorted: string | undefined,
) {
  const prop = sorted === undefined ? undefined : schema?.properties?.[sorted];
  if (sorted === undefined || !prop || kindForProp(prop) !== "date") {
    return calendarView(files, factsOf, dateTitleOf(schema));
  }
  const dated: EntryFactsOf = (file) => {
    const facts = factsOf(file);
    return facts && { ...facts, date: entryDay(facts.fields?.[sorted]) };
  };
  return calendarView(files, dated, fieldTitle(sorted));
}

/** Everything the home draws in a pane, as one value. */
function homeView(panel: ActiveLibraryPane | null, paneId: string): LibraryView {
  const current = librarySource();
  const collection = shownCollection();
  const view = collectionView(collection.key);
  const { layout } = view;
  const {
    all,
    boardField,
    boardChosen,
    factsOf,
    filterField,
    filterValue,
    filtered: files,
    saved,
    schema,
    scoped,
    viewColumns,
    working,
  } = listing(collection, view);
  // What the working language admits is the whole of the collection here (§20.6).
  const total = scoped.length;
  const kind = viewKind(current, layout, files.length, total);
  const range = windowFor(panel, layout, files.length);
  const slice = files.slice(range.start, range.end);
  const failures = current.failures();
  const locales = libraryLocales(all);
  /* A collection whose files carry a language, in a project with more than one: the toolbar's
     language picker is drawn over it, as a second door to the working language. */
  const localized = locales.length > 0 && declaredLocales().length > 1;
  /* The Table draws the columns as the saved view has them: its order, without the hidden ones,
     at its widths. Cells keep the home's own keys, which the stylesheet sizes by. */
  const columns = applyGridLayout(
    viewColumns.map((column): HomeColumn & { width?: number } => column),
    saved,
  ).map((column) => homeNamed(column));
  const live = kind === "cards";
  const calendar =
    kind === "calendar"
      ? sortedCalendar(files, factsOf, schema, saved?.sort?.field)
      : { dateNote: "", groups: [], truncated: "" };
  const pages = collection.kind === "pages";
  const plural = pages ? "pages" : collection.title.toLowerCase();
  /* The Table's selection and Cover column (§22.5): a collection whose rows are files of their own
     (a file-backed collection's rows are lines of one file) and whose entries carry a picture. */
  const table = kind === "table" && collection.kind === "collection";
  const selectable = table && !collection.fileBacked;
  const selecting = selectable && view.selecting;
  const listed = new Set(files.map((file) => file.path));
  const ticked = selecting ? view.selected.filter((path) => listed.has(path)) : [];
  const tickedSet = new Set(ticked);
  const covered =
    table && Object.values(schema?.properties ?? {}).some((field) => isPictureField(field));
  const noun = ticked.length === 1 ? collection.item : plural;
  const subtitles = pages && kind === "table" ? pageSubtitles(working) : null;

  return {
    allChecked: ticked.length > 0 && ticked.length === listed.size,
    bannerState: shownWhen(failures.length > 0),
    bannerText:
      failures.length === 0
        ? ""
        : `This list is incomplete — ${failures.length} ${
            failures.length === 1 ? "directory" : "directories"
          } could not be read (${failures[0]!.dir}${failures.length > 1 ? ", …" : ""}).`,
    calendarNote: calendar.dateNote,
    calendarNoteState: shownWhen(calendar.dateNote !== ""),
    columns:
      kind === "table"
        ? columns.map((c) => ({ field: c.field, style: columnStyle(c.width), title: c.title }))
        : [],
    emptyDetail:
      kind === "incomplete"
        ? `${failures.length} ${
            failures.length === 1 ? "directory" : "directories"
          } could not be read, so this is not the same as an empty collection.`
        : kind === "nomatch"
          ? `${total} ${total === 1 ? collection.item : plural} ${
              working === "" ? "in all" : `in ${localeLabel(working)}`
            }.`
          : kind === "empty"
            ? `Use New to create the first ${collection.item}.${otherLanguages(all.length)}`
            : "",
    emptyMessage:
      kind === "nomatch"
        ? noMatchMessage(collection, view, working)
        : kind === "empty"
          ? `Every ${collection.item} in this collection${
              working === "" ? "" : ` written in ${localeLabel(working)}`
            } is listed here.`
          : "",
    fieldsState: shownWhen(collection.kind === "collection"),
    groups: kind === "board" ? boardView(files, factsOf, boardField, boardChosen) : calendar.groups,
    layouts: LIBRARY_LAYOUTS.map((name) =>
      chip(name, LIBRARY_LAYOUT_LABELS[name], layout === name),
    ),
    /* The working language's own rows, every declared language and not only the ones this
       collection holds: the picker sets the window's choice, and a language with no entries here
       yet is exactly the one a team starting its translation picks. */
    localeOptions: workingLanguageOptions(),
    filterOptions:
      filterField === null
        ? []
        : [
            { label: `Any ${filterField.title.toLowerCase()}`, value: "all" },
            ...filterField.values.map((value) => ({ label: value, value })),
          ],
    filterState: shownWhen(filterField !== null && filterField.values.length > 1),
    filterValue: filterValue === "" ? "all" : filterValue,
    localeState: shownWhen(localized),
    localeValue: workingLanguageValue(working),
    newLabel: `New ${collection.item}`,
    // A file-backed collection's entries are rows of its file, added in the file's grid.
    newState: shownWhen(!collection.fileBacked),
    /* ADDED to the grid's own padding rather than replacing it: a bare `padding-top:0px` took the
       gap under the header away, and the first row of cards sat with its top border under it. */
    pad: `padding-top:calc(var(--jx-space-4) + ${range.padTop}px);padding-bottom:calc(var(--jx-space-4) + ${range.padBottom}px)`,
    padBottom: `height:${range.padBottom}px`,
    padTop: `height:${range.padTop}px`,
    page: pageLineFor(
      collection,
      pages ? null : workingCollectionPage(collection.key, working),
      defaultLayoutPath(),
      // Under every language, the page of each; under one working language, its page alone.
      pages || working !== "" ? [] : (peekCollectionPages(collection.key) ?? []),
      working,
    ),
    query: view.query,
    region: paneRegion(paneId, "content"),
    rows:
      kind === "cards" || kind === "table"
        ? slice.map((file, at) => {
            const row = libraryRow(file, kind === "table" ? columns : [], live, factsOf(file));
            row.checked = tickedSet.has(file.path);
            /* The header is row 1, and `range.start` indexes the filtered list, so a row keeps its
               place in the whole list while the window scrolls over it. */
            row.rowIndex = kind === "table" ? range.start + at + 2 : 0;
            return subtitles ? withPageSubtitle(row, subtitles) : row;
          })
        : [],
    bulkState: shownWhen(selecting),
    bulkText:
      ticked.length === 0 ? `Tick the ${plural} to delete` : `${ticked.length} ${noun} selected`,
    deleteDisabled: ticked.length === 0,
    rowCount: kind === "table" ? files.length + 1 : 0,
    rowSize: covered || subtitles !== null ? "tall" : "normal",
    coverState: shownWhen(covered),
    searchLabel: `Search ${plural}`,
    selectAllLabel: `Select every ${collection.item}`,
    selectState: shownWhen(selecting),
    selectToggleState: shownWhen(selectable),
    selecting,
    someChecked: ticked.length > 0 && ticked.length < listed.size,
    subtitle: pages ? "Every URL on your site." : "",
    title: collection.title,
    truncated: calendar.truncated,
    truncatedState: shownWhen(calendar.truncated !== ""),
    view: kind,
    viewLabel: viewButtonLabel(savedViewId(collection.key)),
    viewsOpen: viewPanelOpen(paneId),
  };
}

/** The project's default layout, which a page with no `$layout` of its own is drawn in. */
function defaultLayoutPath(): string | null {
  // Read at call time: `projectState` is replaced wholesale on a project switch.
  return projectState?.projectConfig?.defaults?.layout ?? null;
}

// ─── Saved views ──────────────────────────────────────────────────────────────

/**
 * The home as a saved-view host (`grid/saved-views.ts`), over the shown collection. The panel has
 * already written the record the projection reads, so a change only has to repaint; applying a
 * whole view also takes its layout and search.
 */
function contentViewHost(paneId: string, tabId: string): ViewHost {
  const gridId = () => savedViewId(shownCollectionKey());
  return {
    alsoSaves: "layout",
    /* A layout nobody switched is not in the record, and a view saved without one keeps whatever
       the reader is on when it is applied. */
    beforeSave() {
      const key = shownCollectionKey();
      saveGridLayout(savedViewId(key), { layout: collectionView(key).layout });
    },
    applyLayout(layout) {
      const view = collectionView(shownCollectionKey());
      if (layout === null) {
        view.layout = DEFAULT_LAYOUT;
      } else if (layout.layout !== undefined) {
        view.layout = storedLayout(layout);
      }
      view.query = layout?.filter ?? "";
      bump();
    },
    arrangesBy(field) {
      const collection = shownCollection();
      const { viewColumns } = listing(collection, collectionView(collection.key));
      const key = viewColumns.find((column) => column.field === field)?.homeField ?? field;
      // Read off the file or its page rather than stored in a field, so the grid has no column.
      return !["modified", "locale", "url", "template"].includes(key);
    },
    bump,
    columns: () => {
      const collection = shownCollection();
      return listing(collection, collectionView(collection.key)).viewColumns;
    },
    get gridId() {
      return gridId();
    },
    grouping: () => loadGridLayout(gridId())?.groupBy ?? null,
    get label() {
      return shownCollection().title;
    },
    paneId,
    remount: bump,
    setGrouping: bump,
    setSort: bump,
    tabId,
  };
}

// ─── Mount ───────────────────────────────────────────────────────────────────

/**
 * Draw the Content home into the pane. Re-entrant: a same-tab call while it is live is a no-op,
 * because the pane owns its own reactivity from here (the grid/settings/stylebook pattern).
 */
export function renderLibraryMode(surface: CanvasSurface, tab: Tab): void {
  const { paneId, wrap: canvasWrap } = surface;
  if (libraryPaneMounted(paneId, tab)) {
    return;
  }
  detachLibraryPane(paneId);

  let panel: ActiveLibraryPane | null = null;
  const observer = createPreviewObserver((element) => {
    const live = panel;
    if (!live) {
      return;
    }
    const path = live.pending.get(element);
    if (path !== undefined) {
      live.pending.delete(element);
      void fillPreview(live, path);
    }
  });

  const draw = () => {
    if (panel !== null && activeIn(paneId) === panel) {
      panel.surface.update(homeView(panel, paneId));
      refreshViewPanel(paneId);
      scheduleSettle(panel);
    }
  };

  let viewHost: ViewHost | null = null;
  const mounted = mountLibrarySurface(canvasWrap, homeView(null, paneId), {
    addPage: () => {
      void addCollectionPageFor(shownCollection().key);
    },
    clearSelection: () => {
      collectionView(shownCollectionKey()).selected = [];
    },
    toggleSelecting: () => {
      const view = collectionView(shownCollectionKey());
      view.selecting = !view.selecting;
      view.selected = [];
    },
    contextMenu: (path, x, y) => showLibraryContextMenu(path, x, y),
    deleteSelected: () => {
      void deleteSelectedEntries();
    },
    designPage: () => {
      designCollectionPage(shownCollection().key);
    },
    openFields: () => {
      void runActiveReported(
        "settings.open",
        { entry: shownCollection().key, section: "content" },
        SOURCE,
      );
    },
    openGrid: () => {
      const collection = shownCollection();
      // A file-backed collection's grid is its file's own: `collection.editInGrid` grids folders.
      const file = collection.fileBacked ? collectionSourceFile(collection.key) : null;
      if (file) {
        void openFileInTab(file);
        return;
      }
      void runActiveReported("collection.editInGrid", { name: collection.key }, SOURCE);
    },
    openFile: (path) => {
      openLibraryFile(fileAt(path) ?? { collection: shownCollectionKey(), path });
    },
    openViews: (anchor) => {
      if (viewHost) {
        openViewPanel(viewHost, anchor);
      }
    },
    openNew: () => {
      const collection = shownCollection();
      // The working language is the one the reader is writing in (§20.6).
      const locale = workingLanguage();
      const args: CommandArgValues =
        collection.kind === "pages"
          ? { kind: "page" }
          : { collection: collection.key, kind: "entry" };
      if (locale !== "") {
        args.locale = locale;
      }
      void runActiveReported("file.new", args, SOURCE);
    },
    previewSlot: (element, path) => {
      if (panel) {
        previewSlot(panel, element, path);
      }
    },
    /* The collection's own facets, and not the working language: that is the window's scope,
       chosen on purpose and named in the sentence above the button, not a filter typed here. */
    reset: () => {
      setLibrarySearch("");
      setLibraryFilter("");
    },
    retry: () => {
      void refreshLibrary();
    },
    scrolled: () => bump(),
    scroller: (element) => {
      if (panel) {
        panel.scroller = element;
      }
    },
    search: (value) => setLibrarySearch(value),
    selectAll: (checked) => {
      const key = shownCollectionKey();
      collectionView(key).selected = checked ? listedPaths() : [];
    },
    selectRow: (path, checked) => {
      const view = collectionView(shownCollectionKey());
      const rest = view.selected.filter((ticked) => ticked !== path);
      view.selected = checked ? [...rest, path] : rest;
    },
    /* SAFETY: the surface's view buttons pass `$map.item.key`, and the `layouts` state they map is
       built from LIBRARY_LAYOUTS in the projection above, so every key is a LibraryLayout. */
    setLayout: (key) => setLibraryLayout(key as LibraryLayout),
    setFilter: (value) => setLibraryFilter(value === "all" ? "" : value),
    // A second door to the window's working language, through its one writer.
    setLocale: (value) => {
      void runActiveReported("i18n.setWorkingLanguage", { locale: value }, SOURCE);
    },
  });

  const scope = effectScope();
  panel = {
    cache: createPreviewCache(),
    failed: new Map(),
    observer,
    paneId,
    pending: new WeakMap(),
    pendingPaths: new Set(),
    scope,
    scroller: null,
    settleTimer: null,
    slots: new Map(),
    surface: mounted,
    tabId: tab.id,
    unlisten: (() => {
      // The collection's page and its entries' titles are both read after the first paint.
      const stopPages = onCollectionPagesRead(() => bump());
      const stopEntries = onEntrySummariesRead(() => bump());
      const stopPageFacts = onPageSummariesRead(() => bump());
      // A failed preview is asked again once its inputs move, and that takes a settle pass.
      const stopPreviews = onPreviewsInvalidated(() => bump());
      return () => {
        stopPages();
        stopEntries();
        stopPageFacts();
        stopPreviews();
      };
    })(),
    wrap: canvasWrap,
  };
  _active.set(paneId, panel);
  viewHost = contentViewHost(paneId, tab.id);
  setViewHost(paneId, viewHost);

  scope.run(() => {
    effect(() => {
      if (activeIn(paneId) !== panel) {
        return;
      }
      // Everything the pane draws from.
      void contentView.revision;
      void contentView.collection;
      void contentView.loading;
      adoptStoredView(shownCollectionKey());
      const view = collectionView(shownCollectionKey());
      void view.layout;
      void view.query;
      /* The working language, and the declared languages it is read against: `projectState` is
         not reactive, and `workspace.projectConfig` is replaced by every `project.json` commit. */
      void workingLanguage();
      void workspace.projectConfig;
      void view.selected;
      void view.selecting;

      draw();

      if (!scanAttempted && !contentView.loading) {
        void loadLibrary();
      }
    });
  });
}

/** Forget every collection's view and the scan — tests, and a project switch. */
export function resetContentView(): void {
  contentView.collection = PAGES_COLLECTION;
  contentView.views = {};
  contentView.loading = false;
  source = null;
  scanAttempted = false;
  bump();
}
