/**
 * Saved views over any surface that shows a set of rows: the View panel, its flow and the four
 * `grid.*View` commands (site-architecture.md §7.2), beside which `grid.fillDown` is registered for
 * the one surface that can fill.
 *
 * A surface takes part by registering a {@link ViewHost} for its pane. The grid panel and the
 * Content home both do, over the record `grid-layout.ts` keeps for a collection, so a view named in
 * one applies in the other and there is one set of verbs over one panel.
 *
 * Like the grid panel, this never value-imports `grid-view.ts` (`grid-lazy.ts`'s rule), because the
 * command set is read in a bare Bun process.
 *
 * @docs studio/editing/grid
 */
import { showConfirmDialog, showPromptDialog } from "../ui/layers";
import { notify } from "../services/notify";
import { rectOf } from "../utils/geometry";
import { workspace } from "../workspace/workspace";
import { tabOfPane } from "../canvas/canvas-surface";
import { openGridViewsSurface } from "../surfaces/grid-views";
import {
  activeViewModified,
  activeViewName,
  applySavedView,
  deleteSavedView,
  listSavedViews,
  loadGridLayout,
  moveInOrder,
  orderedFields,
  resetGridLayout,
  saveGridLayout,
  saveViewAs,
  withVisibleOrder,
} from "./grid-layout";
import { argsSchema, derivedEnumProperty, stringArg } from "../commands/command-args";
import type { CommandArgValues } from "../commands/command-args";
import type { AnyCommand, CommandRegistry } from "../commands/registry";
import type { GridColumn } from "./grid-source";
import type { GridLayout, GridSortSpec } from "./grid-layout";
import type { GridViewsSurfaceHandle, GridViewsView } from "../surfaces/grid-views";
import { ariaBoolean, listedWhen } from "../ui/surface-states";

/** A surface whose rows a saved view arranges. */
export interface ViewHost {
  /** The pane it is drawn in, and the tab it is drawn for. */
  paneId: string;
  tabId: string;
  /** The record its views are stored under. A getter where the surface can change what it shows. */
  gridId: string;
  /** What the rows are, as the Save dialog names them. */
  label: string;
  columns: () => GridColumn[];
  /** The field the rows are grouped by right now, or null. */
  grouping: () => string | null;
  setSort: (sort: GridSortSpec | null) => void;
  setGrouping: (field: string | null) => void;
  /** Redraw the columns: their order, width or visibility changed. */
  remount: () => void;
  /** Apply a whole layout in one order of operations, or null to go back to how it comes. */
  applyLayout: (layout: GridLayout | null) => void;
  /** Re-project. `localStorage` is not reactive, so a view edit has to say so. */
  bump: () => void;
  /** What a saved view of this surface holds, beyond columns, sort, grouping and filter. */
  alsoSaves?: string;
  /** Whether rows can be sorted and grouped by a column; absent, by every one. */
  arrangesBy?: (field: string) => boolean;
  /** Write into the record what the surface draws but has never had to store. */
  beforeSave?: () => void;
  /** Copy the selected range's first row down it. Absent where cells cannot be range-selected. */
  fillDown?: () => void;
}

/** The open View panel of a pane, and where it was opened. */
interface OpenPanel {
  handle: GridViewsSurfaceHandle;
  at: { x: number; y: number };
}

const hosts = new Map<string, ViewHost>();
const panels = new Map<string, OpenPanel>();

function closePanel(paneId: string): void {
  const open = panels.get(paneId);
  panels.delete(paneId);
  open?.handle.close();
}

/** Register (or, with null, forget) the surface drawn in a pane. Forgetting closes its panel. */
export function setViewHost(paneId: string, host: ViewHost | null): void {
  if (host) {
    hosts.set(paneId, host);
  } else {
    closePanel(paneId);
    hosts.delete(paneId);
  }
}

/** The surface on screen in a pane: registered, and still drawn for the pane's tab. */
export function viewHostIn(paneId: string): ViewHost | null {
  const host = hosts.get(paneId);
  return host && tabOfPane(paneId)?.id === host.tabId ? host : null;
}

/** Whether a pane has its View panel up: the View button states it. */
export function viewPanelOpen(paneId: string): boolean {
  return panels.has(paneId);
}

/** Re-project a pane's open View panel. */
export function refreshViewPanel(paneId: string): void {
  const open = panels.get(paneId);
  const host = hosts.get(paneId);
  if (open && host) {
    open.handle.update(projectViews(host, open.at));
  }
}

/**
 * The View button's label: the applied view's name, with a dot when the layout has since drifted.
 *
 * "View" alone when nothing is applied — the surface still remembers its layout, and claiming a
 * name for a layout the author never named would make Save-as look like a no-op.
 */
export function viewButtonLabel(gridId: string): string {
  const name = activeViewName(gridId);
  if (!name) {
    return "View";
  }
  return activeViewModified(gridId) ? `${name} •` : name;
}

/**
 * Put a change on the other panes showing the same record: a collection's home beside its grid has
 * one saved view between them, and storage is not reactive.
 */
function shareWithPeers(host: ViewHost): void {
  for (const other of hosts.values()) {
    if (other !== host && other.gridId === host.gridId && viewHostIn(other.paneId) === other) {
      other.applyLayout(loadGridLayout(host.gridId));
      other.bump();
      refreshViewPanel(other.paneId);
    }
  }
}

/** What the View panel shows: the saved views, and the four facets one of them is made of. */
export function projectViews(host: ViewHost, at: { x: number; y: number }): GridViewsView {
  const { gridId } = host;
  const layout = loadGridLayout(gridId) ?? {};
  const saved = listSavedViews(gridId);
  const activeName = activeViewName(gridId);
  const hidden = new Set(layout.hidden);
  const sort = layout.sort ?? null;
  const columns = host.columns();
  const fields = columns
    .filter((column) => host.arrangesBy?.(column.field) ?? true)
    .map((column) => ({ label: column.title, value: column.field }));
  /* In the table's own order, so top to bottom is left to right and the list never disagrees with
     the grid it controls. */
  const byField = new Map(columns.map((column) => [column.field, column]));
  const drawn = orderedFields(
    columns.map((column) => column.field),
    layout.order,
  ).flatMap((field) => byField.get(field) ?? []);
  return {
    columns: drawn.map((column, place) => {
      const first = place === 0;
      const last = place === drawn.length - 1;
      return {
        downDisabled: last,
        downHint: last
          ? `${column.title} is already the last column`
          : `Move ${column.title} right`,
        downLabel: `Move ${column.title} right`,
        field: column.field,
        title: column.title,
        upDisabled: first,
        upHint: first ? `${column.title} is already the first column` : `Move ${column.title} left`,
        upLabel: `Move ${column.title} left`,
        visible: !hidden.has(column.field),
      };
    }),
    dirOptions: [
      { label: "Ascending", value: "asc" },
      { label: "Descending", value: "desc" },
    ],
    fieldOptions: [{ label: "Source order", value: "" }, ...fields],
    groupField: host.grouping() ?? "",
    groupOptions: [{ label: "Ungrouped", value: "" }, ...fields],
    saveLabel: activeName ? "Save as…" : "Save view…",
    sortDir: sort?.dir ?? "asc",
    sortDirDisabled: sort === null,
    sortField: sort?.field ?? "",
    views: saved.map((view) => ({
      active: ariaBoolean(view.name === activeName),
      current: ariaBoolean(view.name === activeName),
      deleteLabel: `Delete the saved view ${view.name}`,
      key: view.name,
      name: view.name,
    })),
    viewsState: listedWhen(saved.length > 0),
    x: at.x,
    y: at.y,
  };
}

/**
 * The View panel: saved views, then the facets one of them is made of.
 *
 * One control rather than four, because the chrome budget is a cap on named things in the toolbar
 * (studio-ui-guidelines.md §12.2) and these are only ever adjusted together. Each edit writes the
 * working layout and applies immediately: there is no Apply button, so there is no state in which
 * the panel shows something the surface is not already doing.
 */
export function openViewPanel(host: ViewHost, anchor: HTMLElement): void {
  const { paneId } = host;
  /* A second press on the button TOGGLES. The platform does not light-dismiss a popover from its
     own invoker — that is what passing the anchor as the popover's source buys — so without this
     the button stacks a second panel into the same layer slot, and the first one's `toggle` tears
     down the slot the second was just mounted into. */
  if (panels.get(paneId)?.handle.isOpen()) {
    closePanel(paneId);
    host.bump();
    return;
  }
  const rect = rectOf(anchor);
  const at = { x: Math.max(4, rect.left), y: rect.bottom + 4 };
  const close = () => {
    closePanel(paneId);
    host.bump();
  };
  /* Read on each press, never captured: a surface may move to other rows while the panel is up. */
  const fieldsNow = () => host.columns().map((column) => column.field);

  /** Persist one facet, put it on screen, and refresh both the panel and the toolbar. */
  const change = (patch: GridLayout, apply: () => void) => {
    saveGridLayout(host.gridId, patch);
    apply();
    host.bump();
    shareWithPeers(host);
  };

  const setSort = (spec: GridSortSpec | null) => change({ sort: spec }, () => host.setSort(spec));

  const handle = openGridViewsSurface(
    projectViews(host, at),
    {
      applyView: (name) => {
        host.applyLayout(applySavedView(host.gridId, name));
        shareWithPeers(host);
        close();
      },
      deleteView: (name) => {
        void confirmDeleteView(host, name);
      },
      dismissed: () => {
        panels.delete(paneId);
        host.bump();
      },
      reset: () => {
        resetGridLayout(host.gridId);
        host.applyLayout(null);
        shareWithPeers(host);
        close();
      },
      saveView: () => {
        void promptSaveView(host);
      },
      setGroup: (field) => {
        change({ groupBy: field || null }, () => host.setGrouping(field || null));
      },
      setSortDir: (dir) => {
        const sort = loadGridLayout(host.gridId)?.sort ?? null;
        if (sort) {
          setSort({ dir: dir === "desc" ? "desc" : "asc", field: sort.field });
        }
      },
      setSortField: (field) => {
        const sort = loadGridLayout(host.gridId)?.sort ?? null;
        setSort(field === "" ? null : { dir: sort?.dir ?? "asc", field });
      },
      moveColumn: (field, step) => {
        const stored = loadGridLayout(host.gridId)?.order;
        const next = moveInOrder(orderedFields(fieldsNow(), stored), field, step);
        // Null at either end, where the button is drawn disabled: this guards a scripted call.
        if (next !== null) {
          const title = host.columns().find((column) => column.field === field)?.title ?? field;
          /* A field this surface does not list (one only the grid shows) keeps its slot. */
          change({ order: withVisibleOrder(stored ?? [], next) }, () => host.remount());
          notify.success(`Moved ${title} ${step < 0 ? "left" : "right"}`, {
            key: "grid-column-move",
            source: "Grid",
          });
        }
      },
      toggleColumn: (field, visible) => {
        const hidden = new Set(loadGridLayout(host.gridId)?.hidden);
        if (visible) {
          hidden.delete(field);
        } else {
          hidden.add(field);
        }
        change({ hidden: [...hidden] }, () => host.remount());
      },
    },
    anchor,
  );
  panels.set(paneId, { at, handle });

  /* The button's label is derived from storage, and storage is ALSO written by the engine — a
     column drag or resize goes straight to `saveGridLayout` from `grid-view.ts`. Refreshing the
     toolbar as the control opens is what stops the drift dot lagging a resize by one interaction,
     and it is what puts the freshly-read projection into the panel that just opened. */
  host.bump();
}

/** Ask before forgetting a named view, and re-project when one is actually gone. */
async function confirmDeleteView(host: ViewHost, name: string): Promise<void> {
  const { gridId } = host;
  const confirmed = await showConfirmDialog(
    "Delete View",
    `Delete the saved view "${name}"? The current layout is kept.`,
    { confirmLabel: "Delete", destructive: true },
  );
  if (confirmed && deleteSavedView(gridId, name)) {
    host.bump();
    shareWithPeers(host);
  }
}

/**
 * Name the current layout.
 *
 * An existing name overwrites that view — the author who types it means "update this one", and a
 * confirmation for replacing something they can re-save in two clicks is chrome for its own sake. A
 * blank name is refused in the field, so the dialog never returns one.
 */
export async function promptSaveView(host: ViewHost): Promise<string | null> {
  const { alsoSaves, gridId, label } = host;
  const facets = `Columns, sort, grouping${alsoSaves ? `, filter and ${alsoSaves}` : " and filter"}`;
  const name = await showPromptDialog("Save Grid View", {
    confirmLabel: "Save View",
    message: `${facets}, saved for ${label}.`,
    placeholder: "Recent drafts",
    validate: (candidate) => (candidate.trim() === "" ? "Name the view." : ""),
    value: activeViewName(gridId) ?? "",
  });
  if (name === null) {
    return null;
  }
  host.beforeSave?.();
  const saved = saveViewAs(gridId, name);
  if (!saved) {
    // Storage is off (privacy mode): the layout still works, it just cannot be remembered.
    notify.warn("Views cannot be saved — this browser has local storage disabled.", {
      key: "grid.saveView",
      source: "Data",
    });
    return null;
  }
  host.bump();
  return saved.name;
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/** The saved-view verbs. Every one of them is also a control in the View panel. */
function requireHost(commandId: string): ViewHost {
  const host = viewHostIn(workspace.activePaneId);
  if (!host) {
    throw new Error(`command "${commandId}" needs a grid or the Content home on screen`);
  }
  return host;
}

/** The views saved for what is on screen: a list, so the palette can ask which. */
function savedViewProperty() {
  return derivedEnumProperty(savedViewNames, "The saved view's name.");
}

function savedViewNames(): string[] {
  const host = viewHostIn(workspace.activePaneId);
  return host ? listSavedViews(host.gridId).map((view) => view.name) : [];
}

/** A saved view, addressed by the grid it was saved for. */
interface SavedViewRef {
  gridId: string;
  name: string;
}

/**
 * The grid's commands: its saved views, and filling down.
 *
 * A view is named, so it is addressable, so it belongs in the palette, on the `__jxAutomation`
 * surface and in front of the assistant — not only behind a panel the author has to find. The
 * refusals name what the record actually holds, in the idiom of `collection.editInGrid`: an unknown
 * view lists the views that exist rather than doing nothing.
 *
 * @returns {AnyCommand[]}
 */
export function gridViewCommands(): AnyCommand[] {
  const viewNameArg = (commandId: string, args: CommandArgValues): SavedViewRef => {
    const { gridId, label } = requireHost(commandId);
    const name = stringArg(commandId, args, "name");
    const known = listSavedViews(gridId).map((view) => view.name);
    if (!known.includes(name)) {
      throw new RangeError(
        `command "${commandId}" argument "name": "${name}" is not a saved view of ` +
          `${label} — it has: ${known.length > 0 ? known.join(", ") : "none"}`,
      );
    }
    return { gridId, name };
  };

  return [
    {
      category: "View",
      id: "grid.saveView",
      level: "document",
      menus: ["palette"],
      group: "5_data",
      requires: "a grid or the Content home on screen",
      when: (ctx) => ctx.project.open,
      enablement: () => viewHostIn(workspace.activePaneId) !== null,
      /* No `aiTool`, by studio-ui-guidelines.md §12.4's second deletion rule: it prompts for a
         name. */
      run: async () => {
        await promptSaveView(requireHost("grid.saveView"));
      },
      title: "Save Grid View…",
    },
    {
      args: argsSchema({ name: savedViewProperty() }),
      category: "View",
      id: "grid.applyView",
      level: "document",
      menus: ["palette"],
      group: "5_data",
      requires: "a saved view of the grid or the Content home on screen",
      when: (ctx) => ctx.project.open,
      enablement: () => savedViewNames().length > 0,
      /* No `aiTool`, by studio-ui-guidelines.md §12.4's first deletion rule: chrome. */
      run: (_ctx, args) => {
        const { gridId, name } = viewNameArg("grid.applyView", args);
        const host = requireHost("grid.applyView");
        host.applyLayout(applySavedView(gridId, name));
        shareWithPeers(host);
      },
      title: "Apply Grid View",
    },
    {
      args: argsSchema({ name: savedViewProperty() }),
      category: "View",
      id: "grid.deleteView",
      level: "document",
      menus: ["palette"],
      group: "5_data",
      requires: "a saved view of the grid or the Content home on screen",
      destructive: true,
      when: (ctx) => ctx.project.open,
      enablement: () => savedViewNames().length > 0,
      run: (_ctx, args) => {
        const { gridId, name } = viewNameArg("grid.deleteView", args);
        deleteSavedView(gridId, name);
        const host = requireHost("grid.deleteView");
        host.bump();
        shareWithPeers(host);
      },
      title: "Delete Grid View",
    },
    {
      category: "View",
      id: "grid.resetView",
      level: "document",
      menus: ["palette"],
      group: "5_data",
      requires: "a grid or the Content home on screen",
      when: (ctx) => ctx.project.open,
      enablement: () => viewHostIn(workspace.activePaneId) !== null,
      run: () => {
        const host = requireHost("grid.resetView");
        resetGridLayout(host.gridId);
        host.applyLayout(null);
        shareWithPeers(host);
      },
      title: "Reset Grid View",
    },
    {
      category: "View",
      id: "grid.fillDown",
      level: "document",
      keyScope: "grid",
      keybinding: "mod+d",
      menus: ["palette"],
      group: "5_data",
      requires: "a grid on screen",
      when: (ctx) => ctx.project.open,
      enablement: () => viewHostIn(workspace.activePaneId)?.fillDown !== undefined,
      /* No `aiTool`, by studio-ui-guidelines.md §12.4's first deletion rule: it acts on the range
         the author has dragged out. */
      run: () => {
        const fillDown = viewHostIn(workspace.activePaneId)?.fillDown;
        if (!fillDown) {
          throw new Error('command "grid.fillDown" needs a grid on screen');
        }
        fillDown();
      },
      title: "Fill Down",
    },
  ];
}

/**
 * Register the saved-view commands.
 *
 * @param {CommandRegistry} registry
 */
export function registerGridViewCommands(registry: CommandRegistry): void {
  registry.registerAll(gridViewCommands());
}
