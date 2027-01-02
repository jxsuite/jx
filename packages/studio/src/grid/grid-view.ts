/**
 * Grid view — the ONLY module that instantiates Tabulator.
 *
 * Everything engine-specific stays behind this wrapper (and cell-editors' factories) so the engine
 * remains swappable: it maps GridColumn[] to Tabulator column definitions, forwards user edits into
 * the edit buffer, renders buffer state (dirty/error/stale/pending-delete classes), and exposes the
 * few actions the panel toolbar needs. Data flows one way per direction: user edits go table →
 * buffer (cellEdited); programmatic changes go buffer → table only through refreshData()
 * (replaceData under a suppress guard).
 */
import {
  AccessorModule,
  ClipboardModule,
  EditModule,
  ExportModule,
  FilterModule,
  FormatModule,
  FrozenColumnsModule,
  InteractionModule,
  KeybindingsModule,
  MoveColumnsModule,
  ResizeColumnsModule,
  SelectRangeModule,
  SortModule,
  Tabulator,
  TooltipModule,
} from "tabulator-tables";
import "tabulator-tables/dist/css/tabulator.min.css";
import { cellValuesEqual } from "./grid-source";
import { notify } from "../services/notify";
import {
  cellToText,
  coerceCellInput,
  isRefusedNumber,
  refusedNumberMessage,
} from "./schema-columns";
import { rowMatchesText } from "./row-order";
import { rectOf } from "../utils/geometry";
import { editorForColumn, formatterForColumn } from "./cell-editors";
import { hasPopoverEditor, openCellValuePopover } from "./cell-popovers";
import { ROW_KEY_FIELD } from "./grid-controller";
import {
  applyGridLayout,
  loadGridLayout,
  orderedFields,
  saveGridLayout,
  withVisibleOrder,
} from "./grid-layout";
import type {
  ActiveFilter,
  CellComponent,
  ColumnComponent,
  ColumnDefinition,
  RowComponent,
  RowData,
} from "tabulator-tables";
import type { GridCellValue, GridColumn } from "./grid-source";
import type { GridController } from "./grid-controller";
import { registerGridProbe } from "./grid-idle";

/**
 * Clipboard text as rows of cells; the newline a spreadsheet appends after the last row is not a
 * row.
 */
function parseClipboardMatrix(text: string): string[][] {
  const body = text.replaceAll(/\r\n?/g, "\n").replace(/\n$/, "");
  return body.split("\n").map((line) => line.split("\t"));
}

export interface GridView {
  /** Re-pull controller.effectiveRows() into the table (buffer → table sync). */
  refreshData: () => void;
  /** Copy the range's first row down through the rest of the range, as one undo group. */
  fillDown: () => void;
  /** Row keys covered by the active selection range. */
  getSelectedRowKeys: () => string[];
  /** Local text filter across all columns (empty clears). */
  setSearch: (term: string) => void;
  /**
   * Select one row's cells and scroll it into view, once the table is built.
   *
   * @returns False when no row the table shows carries the key (filtered out, or gone).
   */
  revealRow: (rowKey: string) => Promise<boolean>;
  destroy: () => void;
}

let modulesRegistered = false;

function ensureModules() {
  if (modulesRegistered) {
    return;
  }
  Tabulator.registerModule([
    AccessorModule,
    ClipboardModule,
    EditModule,
    ExportModule,
    FilterModule,
    FormatModule,
    FrozenColumnsModule,
    InteractionModule,
    KeybindingsModule,
    MoveColumnsModule,
    ResizeColumnsModule,
    SelectRangeModule,
    SortModule,
    TooltipModule,
  ]);
  modulesRegistered = true;
}

/**
 * THE single sanctioned imperative element creation in the grid: Tabulator's editor/formatter
 * contract requires returning a detached element for it to parent into the cell, and lit-html needs
 * a container to render into. Everything rendered INTO these hosts is lit.
 */
function makeHost(className: string): HTMLElement {
  const host = document.createElement("div");
  host.className = className;
  return host;
}

function sorterForColumn(column: GridColumn): ColumnDefinition<GridCellValue>["sorter"] {
  switch (column.kind) {
    case "number": {
      return "number";
    }
    case "boolean": {
      return "boolean";
    }
    case "array": {
      return (a: GridCellValue, b: GridCellValue) => cellToText(a).localeCompare(cellToText(b));
    }
    default: {
      return "string";
    }
  }
}

/** Create the Tabulator instance for a grid tab and bind it to the controller. */
export function createGridView(host: HTMLElement, controller: GridController): GridView {
  ensureModules();
  const { buffer } = controller;
  const { columns } = controller.state;
  const columnByField = new Map(columns.map((column) => [column.field, column]));
  const localFilters = !controller.source.capabilities.remotePaging;

  let suppress = false;
  let built = false;
  let pendingRefresh = false;

  const rowKeyOf = (row: RowComponent<GridCellValue>) => String(row.getData()[ROW_KEY_FIELD] ?? "");

  const paintRow = (row: RowComponent<GridCellValue>) => {
    const rowState = buffer.rowState(rowKeyOf(row));
    const el = row.getElement();
    el.classList.toggle("jx-grid-row--pending-delete", rowState === "pending-delete");
    el.classList.toggle("jx-grid-row--pending-insert", rowState === "pending-insert");
    el.classList.toggle("jx-grid-row--stale", rowState === "stale");
  };

  const paintCell = (cell: CellComponent<GridCellValue>) => {
    const cellState = buffer.cellState(rowKeyOf(cell.getRow()), cell.getField());
    const el = cell.getElement();
    el.classList.toggle("jx-grid-cell--dirty", cellState === "dirty");
    el.classList.toggle("jx-grid-cell--error", cellState === "error");
    el.classList.toggle("jx-grid-cell--stale", cellState === "stale");
    const error = buffer.cellError(rowKeyOf(cell.getRow()), cell.getField());
    if (error) {
      el.title = error;
    } else {
      el.removeAttribute("title");
    }
  };

  const cellEditable = (column: GridColumn, rowKey: string) =>
    (column.editable || (column.insertOnly === true && buffer.isInsertKey(rowKey))) &&
    buffer.rowState(rowKey) !== "pending-delete" &&
    !buffer.isLocked();

  const columnDefs: ColumnDefinition<GridCellValue>[] = columns.map((column) => {
    const baseFormatter = formatterForColumn(column, makeHost);
    return {
      // Tabulator would copy a list as JSON, which pastes back split at every comma.
      accessorClipboard: column.kind === "array" ? cellToText : undefined,
      editable: (cell: CellComponent<GridCellValue>) =>
        cellEditable(column, rowKeyOf(cell.getRow())),
      // Image/reference cells edit through an anchored popover (dblclick), not an editor session.
      editor: hasPopoverEditor(column) ? undefined : editorForColumn(column, makeHost),
      field: column.field,
      formatter: (cell, _params, onRendered) => {
        onRendered(() => paintCell(cell));
        return baseFormatter(cell);
      },
      frozen: column.pk === true ? true : undefined,
      headerFilter: localFilters && column.kind !== "boolean" ? "input" : undefined,
      headerSort: !controller.source.capabilities.remoteSort,
      sorter: sorterForColumn(column),
      title: column.title,
      width: column.widthHint,
    };
  });

  const gridId = controller.source.id;
  const layout = loadGridLayout(gridId);

  /*
   * Paste, owned here rather than by the engine's "range" action for two reasons.
   * - Spreadsheets end a copied range with a newline, and the engine's parser turns that into one
   *   more row holding "" — which then clears the cell just past the pasted values.
   * - The engine's action writes through `row.updateData`, which never raises `cellEdited`, so the
   *   edit buffer never heard about the paste and the grid never went dirty. `cell.setValue`
   *   raises it, exactly as fillDown relies on.
   * A single selected cell receives the whole block starting there; a larger range is filled by
   * cycling the block across it. The `paste` listener below already holds the undo group open.
   */
  const pasteMatrix = (matrix: string[][]) => {
    const range = table.getRanges().at(-1);
    const rangeCells = range?.getCells() ?? [];
    const anchor = rangeCells[0]?.[0];
    if (!anchor || matrix.length === 0) {
      return;
    }
    const single = rangeCells.length === 1 && rangeCells[0]?.length === 1;
    const rows = table.getRows("active");
    const startRow = rows.findIndex((row) => row.getElement() === anchor.getRow().getElement());
    if (startRow === -1) {
      return;
    }
    const startCol = anchor
      .getRow()
      .getCells()
      .findIndex((c) => c.getField() === anchor.getField());
    const height = single ? matrix.length : rangeCells.length;
    const width = single ? Math.max(...matrix.map((r) => r.length)) : (rangeCells[0]?.length ?? 1);
    for (let r = 0; r < height; r++) {
      const row = rows[startRow + r];
      if (!row) {
        break;
      }
      const cells = row.getCells();
      const line = matrix[r % matrix.length] ?? [];
      for (let c = 0; c < width; c++) {
        const cell = cells[startCol + c];
        const text = line[c % Math.max(line.length, 1)];
        const column = cell ? columnByField.get(cell.getField()) : undefined;
        if (cell && column && text !== undefined && cellEditable(column, rowKeyOf(row))) {
          cell.setValue(text, true);
        }
      }
    }
  };

  const table = new Tabulator(host, {
    clipboard: true,
    clipboardCopyConfig: { columnHeaders: false, rowHeaders: false },
    clipboardCopyRowRange: "range",
    clipboardCopyStyled: false,
    clipboardPasteAction: (parsed: { matrix: string[][] }) => {
      pasteMatrix(parsed.matrix);
      return [];
    },
    clipboardPasteParser: (clipboard: string) => ({ matrix: parseClipboardMatrix(clipboard) }),
    columnDefaults: { headerSortTristate: true, resizable: "header" },
    columns: applyGridLayout(columnDefs, layout),
    data: controller.effectiveRows(),
    editTriggerEvent: "dblclick",
    headerSortClickElement: "icon",
    height: "100%",
    history: false,
    index: ROW_KEY_FIELD,
    layout: "fitDataFill",
    movableColumns: true,
    placeholder: "No rows",
    reactiveData: false,
    renderHorizontal: "virtual",
    renderVertical: "virtual",
    rowFormatter: paintRow,
    selectableRange: 1,
    selectableRangeClearCells: true,
    selectableRangeClearCellsValue: null,
    selectableRangeColumns: true,
    selectableRangeRows: true,
  });

  const refreshData = () => {
    if (!built) {
      pendingRefresh = true;
      return;
    }
    suppress = true;
    /* Replacing the data drops the selection back to the first cell, so a second Delete Rows
       would mark row 1. Note where it was and put it back. */
    const keepSelection = rememberSelection();
    void table
      .replaceData(controller.effectiveRows())
      .then(keepSelection)
      .catch(() => {})
      .finally(() => {
        suppress = false;
      });
  };

  /** A function that draws the selected range again; a row that has gone hands over to its place. */
  const rememberSelection = () => {
    const cells = table.getRanges()[0]?.getCells() ?? [];
    const order = table.getRows("active").map((row) => rowKeyOf(row));
    const marks = [cells[0]?.[0], cells.at(-1)?.at(-1)].map((cell) => {
      const key = cell ? rowKeyOf(cell.getRow()) : "";
      return { at: order.indexOf(key), field: cell?.getField() ?? "", key };
    });
    return () => {
      // A row the filter already hid has no place to go back to: the table's default stands.
      if (cells.length === 0 || marks.some(({ at }) => at === -1)) {
        return;
      }
      const rows = table.getRows("active");
      const [start, end] = marks.map(({ at, field, key }) => {
        // `getRow` also finds a row the filter has hidden, which has no place to select.
        const shown = rows.some((candidate) => rowKeyOf(candidate) === key);
        const row: RowComponent<GridCellValue> | undefined = shown
          ? table.getRow(key) || undefined
          : rows[Math.min(at, rows.length - 1)];
        return row?.getCells().find((cell) => cell.getField() === field);
      });
      if (start && end) {
        table.addRange(start, end);
      }
    };
  };

  controller.bindView({ refreshData });

  /* Settles once the table is built: a reveal asked for before then waits for it, because the
     engine has no rows to find, and its default range would replace the one the reveal drew. */
  const whenBuilt = new Promise<void>((resolve) => {
    table.on("tableBuilt", () => {
      built = true;
      if (pendingRefresh) {
        pendingRefresh = false;
        refreshData();
      }
      resolve();
    });
  });

  /*
   * Settled means BUILT AND LAID OUT, not merely constructed. `selectableRange: 1` gives a
   * non-empty table an initial range, and that range's outline is a rendered element — so until it
   * exists the picture is still changing. An empty table is exempt, because it never gets one and
   * waiting for it would be waiting forever.
   *
   * The MODEL is not the picture, and that distinction is the whole bug this second clause fixes.
   * `getRanges()` answers from Tabulator's range model, which is populated when the range is
   * created; the outline is a `.tabulator-range` div the SelectRange module paints into
   * `.tabulator-range-overlay` on a later frame. Between the two, the grid reports itself settled
   * and the capture lands on a table whose selected cell has no outline — so `data-grid.png`
   * alternated between an outlined "Elena M." and a bare one, 16 rewrites in ten days at a steady
   * 0.089 %. Asking the DOM for a laid-out box closes the window that the model check leaves open.
   */
  const probe = (): string | null => {
    if (!built) {
      return `grid[${gridId}]: building`;
    }
    if (controller.effectiveRows().length > 0) {
      if (table.getRanges().length === 0) {
        return `grid[${gridId}]: selection range not laid out`;
      }
      const outline = host.querySelector(".tabulator-range-overlay .tabulator-range");
      if (!outline || rectOf(outline).width === 0) {
        return `grid[${gridId}]: selection range outline not painted`;
      }
    }
    return null;
  };
  const unregisterProbe = registerGridProbe(probe);

  // A server-paged grid filters one page, which says nothing about how many rows the table holds.
  if (!controller.source.capabilities.remotePaging) {
    table.on("dataFiltered", (_filters: ActiveFilter[], rows: RowComponent<GridCellValue>[]) => {
      controller.state.shown = rows.length;
    });
  }

  table.on("cellEdited", (cell: CellComponent<GridCellValue>) => {
    if (suppress) {
      return;
    }
    const field = cell.getField();
    const column = columnByField.get(field);
    if (!column) {
      return;
    }
    const rowKey = rowKeyOf(cell.getRow());
    if (buffer.isLocked()) {
      // A save is in flight: put back what the buffer holds (range-clear fires this without
      // Consulting `editable`).
      suppress = true;
      try {
        cell.setValue(buffer.effectiveValue(rowKey, field), true);
      } finally {
        suppress = false;
      }
      return;
    }
    const raw = cell.getValue();
    const refused = isRefusedNumber(raw, column);
    const value = refused
      ? buffer.effectiveValue(rowKey, field)
      : coerceCellInput(cell.getValue(), column);
    if (refused) {
      notify.warn(refusedNumberMessage(raw), { key: "grid.number" });
    } else {
      buffer.setCell(rowKey, field, value);
    }
    // Normalize what the table shows to the typed value (e.g. pasted "42" in a number column).
    if (!cellValuesEqual(value, cell.getValue())) {
      suppress = true;
      try {
        cell.setValue(value, true);
      } finally {
        suppress = false;
      }
    }
    paintCell(cell);
    paintRow(cell.getRow());
  });

  table.on("columnResized", (column: ColumnComponent) => {
    saveGridLayout(gridId, { widths: { [column.getField()]: column.getWidth() } });
  });

  table.on("columnMoved", (_column: ColumnComponent, ordered: ColumnComponent[]) => {
    /* The order stored at the moment of the drop, not the `layout` read at creation: a column placed
       from the View panel since then has to keep its slot. A drag reports only the drawn columns,
       so the hidden ones' slots are carried through (`withVisibleOrder`). */
    const full = orderedFields(
      columns.map((column) => column.field),
      loadGridLayout(gridId)?.order,
    );
    saveGridLayout(gridId, {
      order: withVisibleOrder(
        full,
        ordered.map((c) => c.getField()),
      ),
    });
  });

  table.on("cellDblClick", (_event: MouseEvent, cell: CellComponent<GridCellValue>) => {
    const column = columnByField.get(cell.getField());
    const rowKey = rowKeyOf(cell.getRow());
    if (!column || !hasPopoverEditor(column) || !cellEditable(column, rowKey)) {
      return;
    }
    const rect = rectOf(cell.getElement());
    void openCellValuePopover({
      anchor: { bottom: rect.bottom, left: rect.left },
      column,
      commit: (value) => {
        if (buffer.isLocked()) {
          return;
        }
        buffer.setCell(rowKey, column.field, value);
        suppress = true;
        try {
          cell.setValue(value, true);
        } finally {
          suppress = false;
        }
        paintCell(cell);
        paintRow(cell.getRow());
      },
      value: buffer.effectiveValue(rowKey, column.field),
    });
  });

  // Group edit bursts (paste, range clear) into single undo entries. The burst's cellEdited
  // Events run synchronously inside the triggering event, and the group closes in the next task. Not
  // In a microtask: for a real key press or paste the browser runs microtasks between one listener
  // And the next, so the group would close before the engine's own listener had edited anything.
  let groupOpen = false;
  const openBurstGroup = () => {
    if (groupOpen) {
      return;
    }
    groupOpen = true;
    buffer.beginGroup();
    setTimeout(() => {
      groupOpen = false;
      buffer.endGroup();
    }, 0);
  };
  host.addEventListener("paste", openBurstGroup, true);
  host.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      if (e.key === "Delete" || e.key === "Backspace") {
        openBurstGroup();
      }
    },
    true,
  );

  return {
    destroy() {
      // Before `table.destroy()`: a probe left registered against a torn-down table would be asking
      // Tabulator questions it can no longer answer.
      unregisterProbe();
      controller.bindView(null);
      table.destroy();
    },

    fillDown() {
      if (buffer.isLocked()) {
        return;
      }
      const [range] = table.getRanges();
      if (!range) {
        return;
      }
      const cellRows = range.getCells();
      if (cellRows.length < 2) {
        return;
      }
      const [sourceRow] = cellRows;
      if (!sourceRow) {
        return;
      }
      buffer.group(() => {
        for (const cellRow of cellRows.slice(1)) {
          for (const [i, cell] of cellRow.entries()) {
            const from = sourceRow[i];
            if (from) {
              cell.setValue(from.getValue(), true);
            }
          }
        }
      });
    },

    getSelectedRowKeys() {
      const keys = new Set<string>();
      for (const range of table.getRanges()) {
        for (const row of range.getRows()) {
          keys.add(rowKeyOf(row));
        }
      }
      return [...keys];
    },

    refreshData,

    async revealRow(rowKey: string) {
      await whenBuilt;
      const row = table.getRow(rowKey);
      const cells = row ? row.getCells() : [];
      const [first] = cells;
      const last = cells.at(-1);
      if (!first || !last) {
        return false;
      }
      table.addRange(first, last);
      await table.scrollToRow(rowKey, "center", false).catch(() => {});
      return true;
    },

    setSearch(term: string) {
      if (term.trim() === "") {
        table.clearFilter(false);
        return;
      }
      const fields = columns.map((column) => column.field);
      table.setFilter((data: RowData<GridCellValue>) =>
        rowMatchesText((field) => data[field] ?? null, fields, term),
      );
    },
  };
}
