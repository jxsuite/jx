/**
 * Per-tab grid orchestration — no DOM, no grid engine.
 *
 * Owns the source, the reactive load state, and the edit buffer for one grid tab. Created inside
 * the tab's effectScope so everything (dirty mirroring, history delegate, fs subscription, the
 * registry entry) tears down when the tab closes. The buffer's dirtiness mirrors onto
 * `tab.doc.dirty`, which makes the existing tab-strip dot and close-confirm flows work unchanged;
 * undo/redo registers as the tab's HistoryDelegate, so Cmd-Z and the toolbar buttons route here
 * without any shortcut edits.
 *
 * Save is explicit and batched: validate required cells → confirm deletes → commit through the
 * source → clear/re-baseline what succeeded, keep failures dirty with errors, mark stale rows. The
 * buffer is locked for the span of the commit and unlocked after (an edit made mid-save would be
 * discarded by the commit result); a save still running after a moment is an Activity entry, never
 * a blocking modal (studio.md §16.4).
 */
import { effect, onScopeDispose, reactive, toRaw } from "../reactivity";
import { clearProblems, notify } from "../services/notify";
import { setGridHistoryDelegate } from "../tabs/transact";
import { onForeignDocumentChange } from "../project-state/foreign";
import { showConfirmDialog } from "../ui/layers";
import { activePane, activeTab } from "../workspace/workspace";
import { beginActivity } from "../panels/activity-panel";
import { errorMessage } from "@jxsuite/schema/parse";
import { isNonNullObject, isString } from "@jxsuite/schema/guards";
import { createEditBuffer } from "./edit-buffer";
import { groupRowKeys, orderRowKeys } from "./row-order";
import type { EditBuffer } from "./edit-buffer";
import type { GridSortSpec } from "./grid-layout";
import type {
  CommitResult,
  GridCellValue,
  GridColumn,
  GridEditBatch,
  GridQuery,
  GridRow,
  GridSource,
} from "./grid-source";
import type { ActivityHandle } from "../panels/activity-panel";
import type { Tab } from "../tabs/tab";

export interface GridControllerState {
  columns: GridColumn[];
  /** Committed rows as last loaded/saved — baselines live here. */
  rows: GridRow[];
  total: number;
  /** Rows left on screen by the filter boxes, or null before the engine has filtered any. */
  shown: number | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  query: GridQuery;
  /**
   * The field whose value gathers rows into contiguous groups, or null.
   *
   * Grouping is a ROW ORDER, not a second data set: {@link GridController.effectiveRows} emits the
   * groups back to back in first-appearance order, so every layer above — the engine, the
   * clipboard, Fill Down — sees one list and needs to know nothing about groups.
   */
  grouping: string | null;
}

/** One group of the current grouping, in the order {@link GridController.effectiveRows} emits them. */
export interface GridGroup {
  /** The group field's text value; `""` for rows where it is empty. */
  value: string;
  count: number;
}

/** What the engine wrapper exposes back to the controller for out-of-band data changes. */
export interface GridViewBinding {
  /** Re-pull effectiveRows() into the table (undo/redo, save, refresh, row add/delete). */
  refreshData: () => void;
}

export interface GridController {
  tab: Tab;
  source: GridSource;
  state: GridControllerState;
  buffer: EditBuffer;
  load: () => Promise<void>;
  /** Reload from the source; asks before discarding pending edits. */
  refresh: () => Promise<void>;
  save: () => Promise<void>;
  /** Query change (connector paging/sorting) — reloads rows. */
  setQuery: (query: GridQuery) => Promise<void>;
  /**
   * Set (or clear) the row order.
   *
   * ONE sort contract for every source. `GridQuery.orderBy`/`dir` has always been the way a source
   * is asked for an order, and a remote-sorting source still answers it by reloading; a source that
   * does not sort remotely is now sorted here instead of the query being silently ignored, which is
   * what let a saved view record a sort nothing applied. A header click in the engine is a
   * separate, ad-hoc re-sort of what is already loaded and is deliberately not captured by a view.
   */
  setSort: (sort: GridSortSpec | null) => Promise<void>;
  /** Group rows contiguously by a field's value, or ungroup with null. */
  setGrouping: (field: string | null) => void;
  /** The groups the current grouping produces, in emitted order. Empty when ungrouped. */
  groups: () => GridGroup[];
  /** Plain row objects (committed + pending overlay + pending inserts) for the grid engine. */
  effectiveRows: () => Record<string, GridCellValue>[];
  /**
   * How many rows {@link GridController.effectiveRows} would emit, without building them. A view
   * that only counts asks this: it is read again on every cell a paste or an undo writes.
   */
  rowCount: () => number;
  /** Current file text including pending edits, for source-mode display (file grids only). */
  serializeForSource: () => Promise<string> | null;
  /** Attach/detach the engine wrapper. Edits flowing FROM the table never round-trip back. */
  bindView: (view: GridViewBinding | null) => void;
  /** Buffer a new row (pending insert) and sync the view. Returns its temp key. */
  addRow: (cells?: Record<string, GridCellValue>) => string;
  /** Buffer row deletions as one undo group and sync the view. */
  deleteRows: (rowKeys: string[]) => void;
  /** Drop one row's pending edits (not undoable) and sync the view. */
  discardRow: (rowKey: string) => void;
  /** Replace text across editable string/text cells (one undo group). Returns cells changed. */
  replaceAll: (find: string, replace: string) => number;
}

/**
 * A save still running after this long is an Activity entry; a faster one leaves none. The Library
 * scan's threshold (studio.md §16.4): "long" is a duration, not a row count.
 */
export const SAVE_ACTIVITY_DELAY_MS = 600;

/** The save's Activity row, filled in only once the save outlasts {@link SAVE_ACTIVITY_DELAY_MS}. */
interface SlowSaveActivity {
  handle: ActivityHandle | null;
}

/** One line per refused change of a partial commit, for the entry's log and the Problem's detail. */
function commitFailureLines(result: CommitResult): string[] {
  const lines: string[] = [];
  for (const cell of result.cells) {
    if (!cell.ok) {
      lines.push(`${cell.rowKey} · ${cell.field}: ${cell.error ?? "Save failed"}`);
    }
  }
  for (const insert of result.inserts) {
    if (!insert.ok) {
      lines.push(`New row: ${insert.error ?? "Save failed"}`);
    }
  }
  for (const del of result.deletes) {
    if (!del.ok) {
      lines.push(`${del.rowKey}: ${del.error ?? "Save failed"}`);
    }
  }
  return lines;
}

/** Row-object key carrying the grid row identity through the engine. */
export const ROW_KEY_FIELD = "__key";

const _controllers = new WeakMap<Tab, GridController>();

/**
 * Who else wants to know that a grid save wrote something.
 *
 * The grid's own counterpart of `setDocumentSavedListener` in `files/file-ops.ts`: a grid commits
 * through its source rather than through the document save path, so without this a grid save moved
 * the working tree and nothing told source control, and the Publish workspace kept its old count
 * until someone pressed Refresh. Injected for the same reason that one is: a direct import would
 * put `publish/source-control.ts` into this module's graph.
 */
let _onGridSaved: (tab: Tab) => void = () => {};

/** Register the grid save listener. Called once, from the bootstrap. */
export function setGridSavedListener(listener: (tab: Tab) => void): void {
  _onGridSaved = listener;
}

/** The grid controller for a tab, if it is a grid tab. */
export function getGridController(tab: Tab | null): GridController | null {
  return tab ? (_controllers.get(toRaw(tab)) ?? null) : null;
}

/**
 * The grid whose save the standing `grid.save` problem reports. One key holds one such problem, so
 * only the grid it is about may take it down.
 */
let failedSaveTabId: string | null = null;

/** Take the grid save problem down, if it is the given tab's. */
function settleFailedSave(tabId: string): void {
  if (failedSaveTabId === tabId) {
    clearProblems((problem) => problem.key === "grid.save");
    failedSaveTabId = null;
  }
}

/** Create and register the controller for a grid tab. One per tab; lives in the tab's scope. */
export function createGridController(tab: Tab, source: GridSource): GridController {
  const initial: GridControllerState = {
    columns: [],
    error: null,
    grouping: null,
    loading: false,
    query: {},
    rows: [],
    saving: false,
    shown: null,
    total: 0,
  };
  const state: GridControllerState = reactive(initial);

  let rowByKey = new Map<string, GridRow>();
  const indexRows = (rows: GridRow[]) => {
    rowByKey = new Map(rows.map((row) => [row.key, row]));
  };

  const buffer = createEditBuffer({
    resolveBaseline: (rowKey, field) => rowByKey.get(rowKey)?.cells[field] ?? null,
  });

  const reloadRows = async () => {
    const result = await source.rows(state.query);
    /* Index BEFORE the rows are published. The index is not reactive, and assigning `state.rows`
       runs the effects that read it at once: a record's entry form (`content/record-entry.ts`)
       resolves its row key from the new rows and reads that row's cells through the baseline,
       which with the index still empty drew every field blank until something else re-ran it. */
    indexRows(result.rows);
    state.rows = result.rows;
    state.total = result.total;
  };

  /** Missing required cells block the save (marked as row/cell errors, like a failed commit). */
  const requiredViolations = (batch: GridEditBatch): CommitResult | null => {
    const required = state.columns.filter((c) => c.required && c.editable);
    if (required.length === 0) {
      return null;
    }
    const cells = batch.cells
      .filter((cell) => cell.value === null && required.some((c) => c.field === cell.field))
      .map((cell) => ({ error: "Required", field: cell.field, ok: false, rowKey: cell.rowKey }));
    // A new row is marked cell by cell too, so the reader sees which values it is missing.
    for (const insert of batch.inserts) {
      for (const { field } of required) {
        if (insert.cells[field] === null || insert.cells[field] === undefined) {
          cells.push({ error: "Required", field, ok: false, rowKey: insert.tempKey });
        }
      }
    }
    return cells.length === 0 ? null : { cells, deletes: [], inserts: [] };
  };

  // ─── Row order: grouping first, then sort ───────────────────────────────────

  /**
   * Committed row keys in display order: grouped, then sorted within each group.
   *
   * Sorting is skipped for a source that sorts remotely — it already answered the query, and
   * re-sorting its answer locally would reorder one PAGE of a result set by a rule the other pages
   * were not subject to. Pending inserts are never in here: a row you just added stays at the
   * bottom where you added it, rather than sorting itself out of sight while you are still typing
   * into it.
   */
  const orderedKeys = (): string[] => {
    const { dir, orderBy } = state.query;
    return orderRowKeys(
      state.rows.map((row) => row.key),
      (key, field) => buffer.effectiveValue(key, field),
      state.columns,
      orderBy && !source.capabilities.remoteSort ? { dir: dir ?? "asc", field: orderBy } : null,
      state.grouping,
    );
  };

  let viewBinding: GridViewBinding | null = null;
  const syncView = () => viewBinding?.refreshData();

  const controller: GridController = {
    addRow(cells = {}) {
      const tempKey = buffer.insertRow(cells);
      syncView();
      return tempKey;
    },

    bindView(view) {
      viewBinding = view;
    },

    buffer,

    deleteRows(rowKeys) {
      if (rowKeys.length === 0) {
        return;
      }
      buffer.group(() => {
        for (const rowKey of rowKeys) {
          buffer.deleteRow(rowKey);
        }
      });
      syncView();
    },

    discardRow(rowKey) {
      buffer.discardRow(rowKey);
      syncView();
    },

    replaceAll(find, replace) {
      if (find === "" || buffer.isLocked()) {
        return 0;
      }
      const textColumns = state.columns.filter(
        (column) => column.editable && (column.kind === "string" || column.kind === "text"),
      );
      const rowKeys = [...state.rows.map((row) => row.key), ...buffer.state.inserts.keys()];
      let changed = 0;
      buffer.group(() => {
        for (const rowKey of rowKeys) {
          if (buffer.rowState(rowKey) === "pending-delete") {
            continue;
          }
          for (const column of textColumns) {
            const value = buffer.effectiveValue(rowKey, column.field);
            if (isString(value) && value.includes(find)) {
              buffer.setCell(rowKey, column.field, value.replaceAll(find, replace));
              changed += 1;
            }
          }
        }
      });
      if (changed > 0) {
        syncView();
      }
      return changed;
    },

    effectiveRows() {
      // Detach values from reactive proxies — the grid engine must never hold live proxies.
      const plain = (value: GridCellValue): GridCellValue =>
        Array.isArray(value) ? [...value] : isNonNullObject(value) ? { $ref: value.$ref } : value;
      const rowObject = (key: string): Record<string, GridCellValue> => {
        const cells: [field: string, value: GridCellValue][] = [[ROW_KEY_FIELD, key]];
        for (const column of state.columns) {
          cells.push([column.field, plain(buffer.effectiveValue(key, column.field))]);
        }
        return Object.fromEntries(cells);
      };
      const rows = orderedKeys().map((key) => rowObject(key));
      for (const [tempKey] of buffer.state.inserts) {
        rows.push(rowObject(tempKey));
      }
      return rows;
    },

    rowCount() {
      return state.rows.length + buffer.state.inserts.size;
    },

    groups() {
      if (!state.grouping) {
        return [];
      }
      return [
        ...groupRowKeys(
          orderedKeys(),
          (key, field) => buffer.effectiveValue(key, field),
          state.grouping,
        ),
      ].map(([value, keys]) => ({
        count: keys.length,
        value,
      }));
    },

    async load() {
      state.loading = true;
      state.error = null;
      try {
        state.columns = await source.columns();
        await reloadRows();
      } catch (error) {
        state.error = errorMessage(error);
      } finally {
        state.loading = false;
      }
      syncView();
    },

    async refresh() {
      if (buffer.isDirty()) {
        const confirmed = await showConfirmDialog(
          "Refresh Grid",
          `Discard ${buffer.dirtyCount()} pending change(s) and reload?`,
          { confirmLabel: "Discard & Reload", destructive: true },
        );
        if (!confirmed) {
          return;
        }
      }
      buffer.reset();
      await source.refresh?.();
      await this.load();
    },

    async save() {
      if (state.saving) {
        return;
      }
      const batch = buffer.buildBatch();
      const changeCount = batch.cells.length + batch.inserts.length + batch.deletes.length;
      if (changeCount === 0) {
        // Undoing or discarding the refused edits settles the problem as much as saving them does.
        settleFailedSave(tab.id);
        notify.info("No grid changes to save.", { key: "grid.save" });
        return;
      }
      const violations = requiredViolations(batch);
      if (violations) {
        buffer.applyCommitResult(violations);
        syncView();
        failedSaveTabId = tab.id;
        const missing = new Set(violations.cells.map((cell) => cell.field));
        const names = state.columns.filter((c) => missing.has(c.field)).map((c) => c.title);
        notify.warn(
          `Required cells are empty (${names.join(", ")}). Fill them in, then save again.`,
          {
            key: "grid.save",
            source: "Data",
            tier: "problem",
          },
        );
        return;
      }
      if (batch.deletes.length > 0) {
        const confirmed = await showConfirmDialog(
          "Delete Rows",
          `Save will permanently delete ${batch.deletes.length} row(s). Continue?`,
          { confirmLabel: "Delete & Save", destructive: true },
        );
        if (!confirmed) {
          return;
        }
      }

      state.saving = true;
      buffer.setLocked(true);
      const write = `Write ${changeCount} change(s)`;
      let phase = write;
      const slow: SlowSaveActivity = { handle: null };
      const timer = setTimeout(() => {
        slow.handle = beginActivity({
          source: "Data",
          status: write,
          steps: [write],
          title: `Save ${source.label}`,
        });
        slow.handle.step(phase);
      }, SAVE_ACTIVITY_DELAY_MS);
      const reportFailure = (message: string, lines: string[]) => {
        failedSaveTabId = tab.id;
        if (slow.handle) {
          for (const line of lines) {
            slow.handle.log(line);
          }
          slow.handle.fail(message, { action: "file.save", key: "grid.save" });
        } else {
          notify.error(message, {
            action: "file.save",
            detail: lines.join("\n"),
            key: "grid.save",
            source: "Data",
          });
        }
      };
      try {
        const result = await source.commit(batch);

        // Move baselines for saved cells before the buffer clears their pending entries.
        const cellKey = (rowKey: string, field: string) => `${rowKey} ${field}`;
        const batchCells = new Map(batch.cells.map((c) => [cellKey(c.rowKey, c.field), c]));
        for (const outcome of result.cells) {
          const cell = batchCells.get(cellKey(outcome.rowKey, outcome.field));
          if (outcome.ok && cell) {
            const row = rowByKey.get(outcome.rowKey);
            if (row) {
              row.cells[outcome.field] = cell.value;
            }
          }
        }
        buffer.applyCommitResult(result);

        const structural = result.inserts.some((r) => r.ok) || result.deletes.some((r) => r.ok);
        if (structural) {
          phase = "Reload rows";
          slow.handle?.step(phase);
          await reloadRows();
        }

        const okCount =
          result.cells.filter((r) => r.ok).length +
          result.inserts.filter((r) => r.ok).length +
          result.deletes.filter((r) => r.ok).length;
        if (okCount > 0) {
          _onGridSaved(tab);
        }
        const failed = changeCount - okCount;
        const staleCount =
          result.cells.filter((r) => r.stale).length + result.deletes.filter((r) => r.stale).length;
        if (failed === 0) {
          // The rows the last attempt held back are saved now, so its problem is over.
          settleFailedSave(tab.id);
          const sentence = `Saved ${okCount} change(s).`;
          if (slow.handle) {
            slow.handle.done(sentence);
          } else {
            notify.success(sentence, { key: "grid.save" });
          }
        } else {
          // A partial commit leaves rows pending on disk: a state to fix, not a line to read.
          reportFailure(
            `Saved ${okCount} · ${failed} failed${staleCount ? ` (${staleCount} stale)` : ""} — kept pending.`,
            commitFailureLines(result),
          );
        }
      } catch (error) {
        reportFailure("Could not save the grid.", [errorMessage(error)]);
      } finally {
        clearTimeout(timer);
        state.saving = false;
        buffer.setLocked(false);
        syncView();
      }
    },

    serializeForSource() {
      if (!source.serializeForSource) {
        return null;
      }
      return source.serializeForSource(buffer.buildBatch());
    },

    async setQuery(query: GridQuery) {
      state.query = query;
      state.loading = true;
      try {
        await reloadRows();
      } catch (error) {
        state.error = errorMessage(error);
      } finally {
        state.loading = false;
      }
      syncView();
    },

    setGrouping(field: string | null) {
      state.grouping = field;
      syncView();
    },

    async setSort(sort: GridSortSpec | null) {
      const query: GridQuery = { ...state.query };
      if (sort) {
        query.orderBy = sort.field;
        query.dir = sort.dir;
      } else {
        delete query.orderBy;
        delete query.dir;
      }
      // A local sort is a reordering of rows already in hand: reloading would re-walk a directory
      // Or re-parse a file to receive the same rows back in the same order.
      if (!source.capabilities.remoteSort) {
        state.query = query;
        syncView();
        return;
      }
      await this.setQuery(query);
    },

    source,
    state,
    tab,
  };

  tab.scope.run(() => {
    // Buffer dirtiness IS the tab's dirty flag — tab-strip dot and close-confirm come for free.
    effect(() => {
      tab.doc.dirty = buffer.isDirty();
    });

    setGridHistoryDelegate(tab, {
      // The grid, or the record form over one of its rows. A Code lens beside it draws the same
      // Tab in another mode without writing it onto the tab, so the focused pane is asked first.
      shown: () => {
        const lens = activePane().derived;
        const active = activeTab.value;
        const mode =
          lens?.kind === "lens" && active && toRaw(active) === toRaw(tab)
            ? lens.mode
            : tab.session.ui.canvasMode;
        return mode === "grid" || mode === "entry";
      },
      canRedo: () => buffer.canRedo(),
      canUndo: () => buffer.canUndo(),
      redo: () => {
        buffer.redo();
        syncView();
      },
      undo: () => {
        buffer.undo();
        syncView();
      },
    });

    /* Rows another writer changed on disk, as the project state subscription attributes them: the
       grid's own commits are recognised by their bytes and never reach it (`studio.md` §9.2). */
    if (source.backingPaths) {
      const unsubscribe = onForeignDocumentChange((changed) => {
        const rowKey = source.backingPaths!().get(changed.replaceAll("\\", "/"));
        if (rowKey === undefined) {
          return;
        }
        if (buffer.isDirty()) {
          const keys = rowKey === "*" ? state.rows.map((row) => row.key) : [rowKey];
          buffer.markStale(keys);
          notify.warn("Grid rows changed on disk — marked stale; refresh to reload.", {
            key: "grid.stale",
            source: "Data",
          });
          syncView();
        } else {
          void controller.refresh();
        }
      });
      onScopeDispose(unsubscribe);
    }

    onScopeDispose(() => {
      setGridHistoryDelegate(tab, null);
      _controllers.delete(toRaw(tab));
      settleFailedSave(tab.id);
      source.dispose?.();
    });
  });

  _controllers.set(toRaw(tab), controller);
  return controller;
}
