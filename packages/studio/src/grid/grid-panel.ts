/**
 * Grid canvas panel — the FLOW behind the grid surface, drawn on a pane's stage when a tab's
 * canvasMode is "grid".
 *
 * `canvas-render` calls renderGridMode() on entry and detachGridPanel() in its mode-change
 * teardown. The frame is `surfaces/grid-panel.json`, mounted once per entry; a panel-local effect
 * tracks the controller's reactive state and re-PROJECTS it, so the Save badge, row count and
 * loading/error surfaces stay live without renderCanvas involvement. The Tabulator view is created
 * once per tab entry, after the controller has loaded columns and the document has made the host
 * node, and destroyed on detach — all grid data survives in the controller/buffer, so a rebuild on
 * re-entry is cheap.
 *
 * **The markup left.** Everything this module used to render — the toolbar, the saved-view panel,
 * find-and-replace, the "no grid source" sentence — is a document now (`surfaces/grid-panel.json`,
 * `surfaces/grid-views.json`, `surfaces/grid-replace.json`), and what is here decides rather than
 * draws. Two things that used to need saying out loud stopped needing it:
 *
 * - **The engine's host node cannot be destroyed by a toolbar tick.** The lit shell wrapped that
 *   div in `guard([source.id])` because a re-render of the surrounding template would otherwise
 *   re-commit it and silently take Tabulator with it. A document reconciles in place, so the
 *   guarantee is the rendering model's rather than a directive somebody has to remember.
 * - **The panel state that is not reactive still needs a bump.** `localStorage` is not reactive and
 *   neither is the engine, so a column drag saved from `grid-view.ts`, a view saved from the
 *   palette, and the host node arriving all reach the surface through
 *   {@link ActiveGridPanel.bump}.
 *
 * **The panel owns the view state** (saved views, site-architecture.md §7.2). Saved views persist
 * through `grid-layout.ts` — one store, the grid id as its key, so "per collection" needs no code —
 * and this module is what drives them onto the four surfaces they touch: the engine (column order,
 * width and visibility, applied by a REBUILD, which is cheap because the data never leaves the
 * controller), the controller (sort and grouping, which are row order and belong to the data), and
 * the surface's own filter box. Applying a view is therefore one function with one order of
 * operations, not five controls that each half-remember what the others did.
 */
import { effect, effectScope, reactive } from "../reactivity";
import { notify } from "../services/notify";
import { rectOf } from "../utils/geometry";
import { createGridController, getGridController } from "./grid-controller";
import { createCsvFileSource } from "./sources/csv-file-source";
import { collectionInfo } from "./sources/content-source";
import { loadedGridEngine, loadGridEngine } from "./grid-lazy";
import { parseGridTabId } from "./grid-source";
import { clearGridReveal, pendingGridReveal } from "./grid-reveal";
import { mountGridPanelSurface } from "../surfaces/grid-panel";
import { openGridReplaceSurface } from "../surfaces/grid-replace";
import { loadGridLayout, saveGridLayout } from "./grid-layout";
import {
  openViewPanel,
  refreshViewPanel,
  setViewHost,
  viewButtonLabel,
  viewPanelOpen,
} from "./saved-views";
import type { ViewHost } from "./saved-views";
import type { EffectScope } from "@vue/reactivity";
import type { GridController } from "./grid-controller";
import type { GridLayout } from "./grid-layout";
import type { GridView } from "./grid-view";
import type { Tab } from "../tabs/tab";
import type { CanvasSurface } from "../canvas/canvas-surface";
import type {
  GridPanelActions,
  GridPanelSurfaceHandle,
  GridPanelView,
} from "../surfaces/grid-panel";
import type { PopoverSurfaceHandle } from "../ui/popover-surface";
import { shownWhen } from "../ui/surface-states";

interface ActiveGridPanel {
  /** The pane whose stage this grid is drawn on. */
  paneId: string;
  tabId: string;
  scope: EffectScope;
  view: GridView | null;
  wrap: HTMLElement;
  /** The mounted frame, or null while the mount is still in flight. */
  surface: GridPanelSurfaceHandle | null;
  /** Find & replace while it is open. */
  replace: PopoverSurfaceHandle | null;
  /**
   * Rebuild the engine over the same controller.
   *
   * Column order, width and visibility are read by `createGridView` from the saved layout, so this
   * is how a view change reaches them. Nothing is re-fetched: rows, edits, undo history and the
   * dirty flag all live in the controller, and the engine is a rendering of them.
   */
  remount: () => void;
  /** Re-project. `localStorage` is not reactive, so a view edit has to say so. */
  bump: () => void;
}

/**
 * The grid mounted in each pane, keyed by pane id.
 *
 * A module-level `let active` described a shell with one stage. With two, pane B mounting a grid
 * destroyed pane A's Tabulator view and effect scope out from under it — and `resetCanvasView`
 * calls `detachGridPanel` on every pane that empties, so a second grid was never required.
 */
const _active = new Map<string, ActiveGridPanel>();

/**
 * The "no grid source" frame in each pane, which has no panel record to hang off.
 *
 * It is still a mounted document, so something has to be able to dispose it — `mountSurface`
 * registers every mount so a saved kit edit can find it again, and a frame nobody disposes stays in
 * that registry after its stage has been emptied.
 */
const _missing = new Map<string, GridPanelSurfaceHandle>();

/** The grid mounted in a pane, or null. */
function activeIn(paneId: string): ActiveGridPanel | null {
  return _active.get(paneId) ?? null;
}

/** Destroy one pane's grid view/effects (canvas-render teardown + tab switches). */
export function detachGridPanel(paneId: string) {
  _missing.get(paneId)?.dispose();
  _missing.delete(paneId);
  const panel = _active.get(paneId);
  if (!panel) {
    return;
  }
  setViewHost(paneId, null);
  panel.replace?.close();
  panel.view?.destroy();
  panel.scope.stop();
  panel.surface?.dispose();
  _active.delete(paneId);
}

/** Whether the grid panel is live in this pane for this tab (canvas-render fast-path guard). */
export function gridPanelMounted(paneId: string, tab: Tab): boolean {
  const panel = activeIn(paneId);
  return panel !== null && panel.tabId === tab.id && panel.wrap.isConnected;
}

// ─── Projection ───────────────────────────────────────────────────────────────

/**
 * Whether saving this grid re-serializes frontmatter, so the toolbar says so. A JSON collection's
 * save writes its document back in the layout it was read in, and has no frontmatter to rewrite.
 */
function rewritesFrontmatter(ref: ReturnType<typeof parseGridTabId>): boolean {
  if (ref?.kind === "collection") {
    return collectionInfo(ref.name)?.def.format !== "json";
  }
  return ref?.kind === "pages";
}

/** "Grouped by Status · 3 groups" — the grouping is invisible in the rows, so the toolbar says it. */
function groupNote(controller: GridController): string {
  const field = controller.state.grouping;
  if (!field) {
    return "";
  }
  const title = controller.state.columns.find((column) => column.field === field)?.title ?? field;
  const count = controller.groups().length;
  return `Grouped by ${title} · ${count} group${count === 1 ? "" : "s"}`;
}

/** The page the reader is on, as "51–100". Only remote-paged sources have one. */
function pageRange(controller: GridController): string {
  const { state } = controller;
  const limit = state.query.limit ?? 50;
  const offset = state.query.offset ?? 0;
  const from = state.total === 0 ? 0 : offset + 1;
  return `${from}–${Math.min(offset + limit, state.total)}`;
}

/** "4 rows", or "1 of 4 rows" while a filter box is holding some back. */
function countLabel(controller: GridController): string {
  const { shown } = controller.state;
  // Unsaved new rows are on screen and can be filtered, so they count. A server page is not the table.
  const total = controller.source.capabilities.remotePaging
    ? controller.state.total
    : controller.effectiveRows().length;
  const rows = `row${total === 1 ? "" : "s"}`;
  return shown !== null && shown < total ? `${shown} of ${total} ${rows}` : `${total} ${rows}`;
}

/** Everything the frame draws right now, read from the controller, the buffer and the layout. */
function projectPanel(controller: GridController): GridPanelView {
  const { state } = controller;
  const gridId = controller.source.id;
  const dirty = controller.buffer.dirtyCount();
  const sourceRef = parseGridTabId(gridId);
  const limit = state.query.limit ?? 50;
  const offset = state.query.offset ?? 0;
  const note = groupNote(controller);
  return {
    canDelete: controller.source.capabilities.delete === true,
    canInsert: controller.source.capabilities.insert === true,
    countLabel: countLabel(controller),
    countState: state.loading ? "loading" : state.error ? "error" : "total",
    editDisabled: state.saving,
    error: state.error ?? "",
    filter: loadGridLayout(gridId)?.filter ?? "",
    groupNote: note,
    groupState: shownWhen(note !== ""),
    lossyState: shownWhen(rewritesFrontmatter(sourceRef)),
    nextDisabled: offset + limit >= state.total || state.loading,
    pageRange: pageRange(controller),
    pagerState: shownWhen(controller.source.capabilities.remotePaging),
    prevDisabled: offset === 0 || state.loading,
    refreshDisabled: state.loading || state.saving,
    saveDisabled: dirty === 0 || state.saving,
    saveLabel: dirty > 0 ? `Save (${dirty})` : "Save",
    view: "grid",
    viewLabel: viewButtonLabel(gridId),
  };
}

/** Find & replace panel — buffers all replacements as one undo group. */
function openReplacePopover(
  controller: GridController,
  panel: ActiveGridPanel,
  anchor: HTMLElement,
): void {
  if (panel.replace?.isOpen()) {
    panel.replace.close();
    panel.replace = null;
    return;
  }
  const rect = rectOf(anchor);
  panel.replace = openGridReplaceSurface(
    { x: Math.max(4, rect.left), y: rect.bottom + 4 },
    {
      dismissed: () => {
        panel.replace = null;
      },
      replaceAll: (find, replace) => {
        const changed = controller.replaceAll(find, replace);
        if (changed === 0) {
          notify.info("No matches.", { key: "grid.replaceAll" });
          return;
        }
        notify.success(`Replaced in ${changed} cell${changed === 1 ? "" : "s"} — save to apply.`, {
          action: "file.save",
          key: "grid.replaceAll",
        });
        panel.replace?.close();
        panel.replace = null;
      },
    },
    anchor,
  );
}

/**
 * Render the grid surface for a tab onto a pane's stage. Re-entrant: same-tab calls while the panel
 * is live are no-ops (the panel's own effect keeps it fresh).
 *
 * @param {CanvasSurface} surface
 * @param {Tab} tab
 */
export function renderGridMode(surface: CanvasSurface, tab: Tab) {
  const { paneId, wrap: canvasWrap } = surface;
  if (gridPanelMounted(paneId, tab)) {
    return;
  }
  detachGridPanel(paneId);

  let controller = getGridController(tab);
  // CSV file tabs can reach grid mode through any open path (deep link, quick search, recents) —
  // Provision their controller lazily so every path works, not just openCsvGridTab.
  if (!controller && tab.documentPath?.toLowerCase().endsWith(".csv")) {
    controller = createGridController(tab, createCsvFileSource(tab.documentPath));
    void controller.load();
  }
  if (!controller) {
    _missing.set(paneId, mountGridPanelSurface(canvasWrap, missingView(), missingActions()));
    return;
  }

  const scope = effectScope();
  /* `localStorage` is not reactive and neither is the engine, so the surface needs something that
     is: a saved-view edit, or the host node arriving, bumps this and the panel's one effect
     re-projects like any other change. */
  const local = reactive({ views: 0 });
  const engine = controller;
  let hostEl: HTMLElement | null = null;

  /**
   * (Re)build the Tabulator engine over `host`, destroying whatever view is live first.
   *
   * Synchronous when `tabulator-tables` is already loaded — true for every mount after the
   * session's first, so every existing caller keeps seeing `panel.view` set before this returns. On
   * a cold first load it goes through `loadGridEngine()` instead (see `grid-lazy.ts`) and `onReady`
   * — and, symmetrically with the `ready` handling below, `panel.bump()` — run once the import
   * resolves, guarded against the pane having moved on in the meantime.
   */
  function rebuildView(onReady?: (view: GridView) => void) {
    panel.view?.destroy();
    panel.view = null;
    if (!hostEl) {
      return;
    }
    const requestedHost = hostEl;
    const loaded = loadedGridEngine();
    if (loaded) {
      const view = loaded.createGridView(requestedHost, engine);
      panel.view = view;
      onReady?.(view);
      return;
    }
    void loadGridEngine().then(({ createGridView }) => {
      if (activeIn(paneId) !== panel || hostEl !== requestedHost || panel.view) {
        return;
      }
      const view = createGridView(requestedHost, engine);
      panel.view = view;
      onReady?.(view);
      panel.bump();
    });
  }

  const panel: ActiveGridPanel = {
    bump() {
      local.views += 1;
    },
    paneId,
    remount() {
      rebuildView();
    },
    replace: null,
    scope,
    surface: null,
    tabId: tab.id,
    view: null,
    wrap: canvasWrap,
  };
  _active.set(paneId, panel);

  const viewHost: ViewHost = {
    applyLayout(layout) {
      void engine.setSort(layout?.sort ?? null);
      engine.setGrouping(layout?.groupBy ?? null);
      rebuildView((view) => view.setSearch(layout?.filter ?? ""));
      panel.bump();
    },
    bump: () => panel.bump(),
    columns: () => engine.state.columns,
    fillDown: () => panel.view?.fillDown(),
    gridId: engine.source.id,
    grouping: () => engine.state.grouping,
    label: engine.source.label,
    paneId,
    remount: () => panel.remount(),
    setGrouping: (field) => engine.setGrouping(field),
    setSort: (sort) => {
      void engine.setSort(sort);
    },
    tabId: tab.id,
  };
  setViewHost(paneId, viewHost);

  panel.surface = mountGridPanelSurface(canvasWrap, projectPanel(engine), {
    addRow: () => engine.addRow(),
    deleteRows: () => engine.deleteRows(panel.view?.getSelectedRowKeys() ?? []),
    fillDown: () => panel.view?.fillDown(),
    gridHost: (element) => {
      hostEl = element;
    },
    nextPage: () => {
      const limit = engine.state.query.limit ?? 50;
      void engine.setQuery({
        ...engine.state.query,
        limit,
        offset: (engine.state.query.offset ?? 0) + limit,
      });
    },
    openReplace: (element) => {
      openReplacePopover(engine, panel, element);
    },
    openViews: (element) => {
      openViewPanel(viewHost, element);
    },
    prevPage: () => {
      const limit = engine.state.query.limit ?? 50;
      void engine.setQuery({
        ...engine.state.query,
        limit,
        offset: Math.max(0, (engine.state.query.offset ?? 0) - limit),
      });
    },
    refresh: () => {
      void engine.refresh();
    },
    save: () => {
      void engine.save();
    },
    setFilter: (term) => {
      // The filter is part of the view, so it persists with the rest of it rather than
      // Evaporating on a tab switch and taking a saved view's meaning with it.
      saveGridLayout(engine.source.id, { filter: term });
      panel.view?.setSearch(term);
      // The box has to know what it holds, or a later reset to "" looks like no change.
      panel.bump();
    },
  });
  /* The host node is announced during the mount, one reconcile step before it is in the page. The
     engine is built from the EFFECT rather than from there, so it is never handed a detached node —
     `ready` is the document saying the frame has landed. */
  void panel.surface.ready.then(() => {
    if (activeIn(paneId) === panel) {
      panel.bump();
    }
  });

  // The stored sort, grouping and filter are applied ONCE, when the engine first exists. Re-running
  // Them on every render would fight the author: every ad-hoc header sort would be undone by the
  // Next repaint, which is the behaviour a saved view is supposed to replace, not impose.
  let restored = false;

  scope.run(() => {
    effect(() => {
      if (activeIn(paneId) !== panel) {
        return;
      }
      // Track everything the toolbar shows.
      void engine.state.loading;
      void engine.state.saving;
      void engine.state.error;
      void engine.state.total;
      void engine.state.query.offset;
      void engine.state.grouping;
      void engine.buffer.dirtyCount();
      void local.views;

      panel.surface?.update({ ...projectPanel(engine), viewsOpen: viewPanelOpen(paneId) });
      refreshViewPanel(paneId);

      // Create the engine once the columns exist and the host div is in the DOM.
      if (!panel.view && !engine.state.loading && engine.state.columns.length > 0 && hostEl) {
        rebuildView((view) => {
          if (restored) {
            return;
          }
          restored = true;
          const layout = loadGridLayout(engine.source.id);
          restoreStoredOrder(engine, layout);
          view.setSearch(layout?.filter ?? "");
        });
      }
      revealRequested(engine, panel, tab.documentPath);
    });
  });
}

/**
 * Put the stored sort and grouping back on a freshly built engine, asking the controller only for
 * what differs from the order it already holds.
 *
 * The controller outlives the panel: leaving the grid's workspace and coming back rebuilds the
 * table but keeps the controller, so on every return after the first the stored order IS the
 * controller's order. Asking for it anyway was not free. Each of `setSort` and `setGrouping`
 * re-projects the rows into the view, and a view still building parks that as a refresh it runs the
 * moment it is built, so every open rendered its rows twice (the second time measuring every row's
 * height again); a remote-sorting source re-queried its backend for the same rows on top. An
 * explicit change (a saved view applied, a header in the Views popover) still goes straight to the
 * controller, so re-asking for the order you are looking at keeps its meaning there.
 */
export function restoreStoredOrder(engine: GridController, layout: GridLayout | null): void {
  const sort = layout?.sort ?? null;
  const { query, grouping } = engine.state;
  const sortHeld =
    sort === null
      ? query.orderBy === undefined
      : query.orderBy === sort.field && query.dir === sort.dir;
  if (!sortHeld) {
    void engine.setSort(sort);
  }
  const groupBy = layout?.groupBy ?? null;
  if (grouping !== groupBy) {
    engine.setGrouping(groupBy);
  }
}

/**
 * Land on the row a record's opener asked for (`grid-reveal.ts`), once the engine and the rows
 * exist. The position counts the file's data rows as loaded, so it names a row whatever order a
 * saved view sorts them into. The request is taken either way: a row that is gone is not revealed
 * later by surprise.
 */
function revealRequested(
  engine: GridController,
  panel: ActiveGridPanel,
  path: string | null | undefined,
): void {
  const position = pendingGridReveal(path);
  if (position === undefined || !path || !panel.view || engine.state.loading) {
    return;
  }
  clearGridReveal(path);
  const row = engine.state.rows[position];
  if (row) {
    void panel.view.revealRow(row.key);
  }
}

/** The frame a tab with no grid source draws: one sentence, and no controls to press. */
function missingView(): GridPanelView {
  return {
    canDelete: false,
    canInsert: false,
    countLabel: "",
    countState: "total",
    editDisabled: true,
    error: "",
    filter: "",
    groupNote: "",
    groupState: "hidden",
    lossyState: "hidden",
    nextDisabled: true,
    pageRange: "",
    pagerState: "hidden",
    prevDisabled: true,
    refreshDisabled: true,
    saveDisabled: true,
    saveLabel: "Save",
    view: "missing",
    viewLabel: "View",
  };
}

/** No control is drawn in the missing state, so none of these can be reached. */
function missingActions(): GridPanelActions {
  const nothing = () => {};
  return {
    addRow: nothing,
    deleteRows: nothing,
    fillDown: nothing,
    gridHost: nothing,
    nextPage: nothing,
    openReplace: nothing,
    openViews: nothing,
    prevPage: nothing,
    refresh: nothing,
    save: nothing,
    setFilter: nothing,
  };
}
