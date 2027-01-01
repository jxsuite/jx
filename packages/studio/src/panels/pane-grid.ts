/// <reference lib="dom" />
/**
 * The pane grid — `workspace.panes`, given a visual counterpart.
 *
 * `workspace.panes` has been a real data model since the shell redesign's chrome phase: an ordered
 * list, a focused id, a split, an unsplit. Nothing drew it. `index.html` declared ONE each of
 * `#tab-strip`, `#jump-bar`, `#pane-chrome` and `#canvas-wrap` as flat siblings in `#app`'s grid —
 * surfaces that belong to a PANE, laid out as rows and columns of the APPLICATION — so the shell
 * could model two panes and had somewhere to put exactly one. §18.3's stage handover was the
 * workaround: one stage, taken by whichever pane had focus, releasing the loser's artboards on the
 * way past. This module is what that scaffolding was standing in for, and the handover is deleted
 * with it.
 *
 * **The document owns the frame; this module owns the decisions.** `surfaces/pane-grid.json` is the
 * cells, the four boxes inside each one, the splitter between two of them and every rule that lays
 * them out; `surfaces/pane-grid.ts` is the mount. What is left here is the flow: which panes there
 * are, what a cell's stage is furnished with, in what ORDER a departing cell is taken apart, and
 * what the grid's own tracks are. Everything a cell CONTAINS still arrives through the module that
 * owns it — `canvas/canvas-render.ts` is the render root of the stage and this document puts
 * nothing inside it, `panels/pane-context.ts` is handed the chrome box, `panels/tab-strip.ts` is
 * handed the strip, and this module makes the fourth — the right-edge drop zone — a pragmatic
 * target itself. (The jump bar had a box here too, until it moved to the status bar: a pane's
 * address is now the focused pane's breadcrumb trail along the foot of the window.)
 *
 * **Three properties survived the conversion, and each is structural rather than remembered:**
 *
 * 1. _A pane is complete before it is published._ The runtime builds a `$map` row inside its own
 *    effect scope and inserts it afterwards, so the `cellPart` calls below — the surface record,
 *    the gestures, the context bar's mount, the pane-focus listener, the drop zone's own
 *    registration — all happen while the cell is still detached. There is no frame in which a cell
 *    exists with no stage inside it.
 * 2. _A pane's node is never re-parented._ The repeater is keyed on the pane id and the runtime's
 *    forward-cursor pass only moves rows that are out of place. `workspace.panes[0]` is always the
 *    primary and `MAX_PANES` is 2, so no row ever moves — which matters because re-parenting is not
 *    a move for an `<iframe>`: it reloads, dropping its `iframe-channel` connection, its shadow
 *    document and every `ready` panel with it.
 * 3. _A drag moves a track edge and never a node._ {@link layout} writes ONE inline property on the
 *    HOST, which is outside the document, and the projection is skipped entirely when the pane set
 *    has not changed — so the five `shell.paneSplit` writes a drag makes reach no markup at all.
 *    The predecessor re-ran `cells[1].root.before(splitter)` from here, and `.before()` on an
 *    already-positioned node is a REMOVE plus an insert: Chrome fires `lostpointercapture` on move
 *    #1, the rest of the gesture goes to whatever is under the cursor, and a drag asking for +0.20
 *    lands +0.03.
 *
 * **The splitter is `jx-split` (ui.md §5.5), and the drag left this module with it.** It used to be
 * a bare div carrying `role="separator"` and a `setupHandle` call from here — which meant the one
 * dock-sized thing in Studio that no keyboard could move: no tab stop, no `aria-valuenow`, no
 * arrows, and a double click that reset the split as the only gesture a pointer could reach without
 * dragging. What is left here is the two lines a host actually owns: {@link setPaneSplit} on every
 * move and {@link persistDocks} on every commit. The element measures the grid itself, so the 320px
 * floor is handed over in pixels and converted against the box it is actually dividing — and the
 * `scale`, `min` and `max` closures that read `clientWidth` on every `pointermove` are gone, along
 * with the window-resize staleness they were paying for.
 *
 * The third rule of §18.1 — _a pane with nothing in it is a hole in the grid_ — is enforced in
 * `workspace/workspace.ts`, where the tabs are. This module never repairs: repairing inside a
 * reactive effect that writes `workspace.panes` is an effect that triggers itself.
 */

import { effect, effectScope } from "../reactivity";
import {
  dropTargetForElements,
  monitorForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { isString } from "@jxsuite/schema/guards";
import { isTabDropSource } from "./tab-drop";
import { rectOf } from "../utils/geometry";
import {
  DEFAULT_PANE_SPLIT,
  PANE_SPLIT_MAX,
  PANE_SPLIT_MIN,
  persistDocks,
  registerShellSurface,
  setPaneSplit,
  shell,
} from "../shell";
import {
  createPaneSurface,
  disposePaneSurface,
  registerCanvasSurface,
} from "../canvas/canvas-surface";
import { releaseCanvasHosts } from "../canvas/iframe-host";
import { installStageGestures } from "../editor/shortcuts";
import { scheduleCanvasRender } from "../canvas/canvas-render";
import { paneRegion, paneStripRegion } from "../ui/regions";
import { attachPaneChromeHost } from "./pane-context";
import { repaint } from "./tab-strip";
import { MAX_PANES, focusPane, workspace } from "../workspace/workspace";
import { mountPaneGridSurface } from "../surfaces/pane-grid";
import type { EffectScope } from "@vue/reactivity";
import type { CanvasSurface } from "../canvas/canvas-surface";
import type { PaneCellPart, PaneGridRow, PaneGridSurface } from "../surfaces/pane-grid";
import { shownWhen } from "../ui/surface-states";

/** One drawn pane: its root and the four surfaces inside it. */
export interface PaneCell {
  paneId: string;
  root: HTMLElement;
  strip: HTMLElement;
  chrome: HTMLElement;
  stage: HTMLElement;
  dropZone: HTMLElement;
  surface: CanvasSurface;
}

/**
 * A cell's record while the runtime fills it in, plus the disposers its stage gestures and its drop
 * zone live behind.
 *
 * Every element field starts null and is written once, when the runtime creates that box (see
 * {@link cellPart}). The runtime creates a row's nodes depth-first inside one synchronous render
 * pass, so by the time anything outside that pass asks, {@link isDrawnCell} holds.
 */
interface CellState {
  paneId: string;
  root: HTMLElement | null;
  strip: HTMLElement | null;
  chrome: HTMLElement | null;
  stage: HTMLElement | null;
  dropZone: HTMLElement | null;
  surface: CanvasSurface | null;
  /** Stage-gesture disposer, live between the stage's creation and the cell's disposal. */
  releaseGestures: (() => void) | null;
  /** The drop zone's pragmatic registration, live between its creation and the cell's disposal. */
  releaseDropZone: (() => void) | null;
}

const _cells = new Map<string, CellState>();

let _grid: HTMLElement | null = null;

let _surface: PaneGridSurface | null = null;

let _ready: Promise<void> | null = null;

/** The pane ids the document has been asked to draw. The projection's dirty check. */
let _drawn: string[] = [];

let _scope: EffectScope | null = null;

/**
 * The monitor that ARMS the right-edge zones — `_surface.drag`'s one writer. It never resolves a
 * drop; `panels/tab-strip.ts`'s own monitor does that, from the same drop targets this one only
 * watches.
 */
let _dragMonitor: (() => void) | null = null;

/** Whether every box of a cell has been created, which is what makes it a {@link PaneCell}. */
function isDrawnCell(cell: CellState): cell is CellState & PaneCell {
  return (
    cell.root !== null &&
    cell.strip !== null &&
    cell.chrome !== null &&
    cell.stage !== null &&
    cell.dropZone !== null &&
    cell.surface !== null
  );
}

/** The cell a pane is drawn in, or null. Test-visible, and the bootstrap's handle on the primary. */
export function cellForPane(paneId: string): PaneCell | null {
  const cell = _cells.get(paneId);
  return cell !== undefined && isDrawnCell(cell) ? cell : null;
}

/**
 * Settles once the first projection is in the document.
 *
 * The mount is asynchronous — the runtime waits for the kit to be defined and renders one microtask
 * after that — so `mountShell()` starting the grid is not the same event as the grid existing. The
 * bootstrap reads the primary cell's five boxes on the line after it, exactly as `mountShellTree()`
 * made every caller await the frame for the same reason.
 */
export function paneGridReady(): Promise<void> {
  return _ready ?? Promise.resolve();
}

/**
 * The record for a pane, created when its cell's outermost box is, and reused for the life of the
 * cell.
 *
 * Every element field starts null: the runtime creates a row's nodes depth-first inside one
 * synchronous render pass, so the record is complete before anything outside that pass can hold it
 * through {@link cellForPane}.
 */
function cellState(paneId: string): CellState {
  const existing = _cells.get(paneId);
  if (existing) {
    return existing;
  }
  const cell: CellState = {
    chrome: null,
    dropZone: null,
    paneId,
    releaseDropZone: null,
    releaseGestures: null,
    root: null,
    stage: null,
    strip: null,
    surface: null,
  };
  _cells.set(paneId, cell);
  return cell;
}

/**
 * **A pointer landing anywhere in this cell puts the keyboard in this pane.**
 *
 * Before this, `panels/tab-strip.ts`'s strip row was the ONLY thing in the app that moved
 * `workspace.activePaneId` by pointer, so a click on the side pane's canvas, its context bar, its
 * Library, its Code editor or its entry form selected and edited that pane's document while every
 * keyboard command, the Inspector, the block action bar and the overlay effect went on answering
 * for the other one.
 *
 * ONE listener, on the cell, because the cell is the only thing that knows which pane a click is
 * IN. The alternative — a `focusPane` call in each of the seven surfaces a pane can contain — is a
 * list that a new surface joins by being remembered.
 *
 * Three properties it needs, and where each comes from:
 *
 * 1. _It must not disturb a control mid-interaction._ It moves the pane focus, never the DOM focus,
 *    so a text field in the context bar keeps its caret and its selection; and it fires on
 *    `pointerdown`, before any gesture has begun. The pane SPLITTER is a sibling of the cells
 *    rather than a child of one, so a splitter drag never reaches this at all.
 * 2. _It must reach clicks inside the canvas._ It cannot: those land in a cross-origin iframe and
 *    never surface as a parent-realm pointer event. `canvas/iframe-host.ts`'s `hit` / `layoutHit`
 *    handlers are that seam and call {@link focusPane} themselves, from the pane that mounted the
 *    artboard.
 * 3. _It must cost nothing when the pane is already focused._ {@link focusPane} returns early in
 *    that case — the guard is in the module that owns focus, because a function handed a `paneId`
 *    may not read the focus (`scripts/check-pane-singletons.ts` rule 4).
 *
 * CAPTURE phase, so a surface inside the cell that stops propagation cannot silently take the
 * pane's focus with it. `studio.ts`'s commit-on-parent-click listener is on `document`, so it still
 * runs first and the outgoing inline-edit session is committed before focus moves.
 *
 * **It is attached here rather than declared in the document** because a document's `on*` key binds
 * through `addEventListener` with no options, so capture cannot be expressed in a Jx document at
 * all. The node's lifetime is the row's, so there is nothing to remove: the listener goes when the
 * repeater drops the node.
 */
function watchPaneFocus(paneId: string, root: HTMLElement): void {
  root.addEventListener(
    "pointerdown",
    () => {
      focusPane(paneId);
    },
    { capture: true },
  );
}

/**
 * Furnish a pane's stage: its surface record, its host registration and its gestures.
 *
 * Runs while the cell is still inside the runtime's render pass (§18.1 rule 1). The render is
 * SCHEDULED here rather than by the caller because nothing else is keyed on a pane appearing — both
 * canvas effects key on the active TAB, which a split does not change — and by the time the frame
 * runs, the cell is in the document.
 */
function attachStage(cell: CellState, stage: HTMLElement): void {
  cell.stage = stage;
  const surface = createPaneSurface(cell.paneId);
  cell.surface = surface;
  registerCanvasSurface(cell.paneId, stage);
  cell.releaseGestures = installStageGestures(surface);
  scheduleCanvasRender(cell.paneId);
}

/** What a cell's drop zone reports to a drag: refused, or the pane a drop would split beside. */
type PaneEdgeData = { type: "pane-edge-refused" } | { paneId: string; type: "pane-edge" };

/**
 * The RIGHT BAND of `paneId`'s cell, and only while it is legal to drop there: the grid is still
 * under {@link MAX_PANES}, and `paneId` names the LAST pane — the one a second pane would sit
 * beside. A grid of two panes has no legal edge at all, so the band answers refused everywhere on
 * it.
 *
 * The band itself is `min(120px, half the cell's own width)`: wide enough to aim at, narrow enough
 * that the rest of the stage keeps ordinary canvas gestures — a drag never reaches this at all
 * unless `canDrop` already accepted it, so the band only ever competes with itself.
 */
function edgeData(paneId: string, input: { clientX: number }, element: HTMLElement): PaneEdgeData {
  if (workspace.panes.length >= MAX_PANES || workspace.panes.at(-1)?.id !== paneId) {
    return { type: "pane-edge-refused" };
  }
  const rect = rectOf(element);
  const band = Math.min(120, rect.width / 2);
  if (input.clientX < rect.right - band) {
    return { type: "pane-edge-refused" };
  }
  return { paneId, type: "pane-edge" };
}

/**
 * Make a cell's drop zone a pragmatic target. `canDrop` alone is not enough to keep the zone out of
 * a two-pane grid's way — {@link edgeData} refuses in the DATA, the same "never fall through" rule
 * `files.ts`'s row targets use, because the zone sits ABOVE the stage (`z-index: 4`) and a refusal
 * that let the drop bubble past it would still have kept the pointer from ever reaching the iframe
 * underneath.
 */
function attachDropZone(paneId: string, element: HTMLElement): () => void {
  return dropTargetForElements({
    canDrop({ source }) {
      return isTabDropSource(source.data);
    },
    element,
    getData({ input }) {
      return edgeData(paneId, input, element);
    },
  });
}

/**
 * One of a cell's five boxes has been created. Fill the record in, and wire what belongs to it.
 *
 * The context bar is HANDED its host rather than resolving a region, the same way
 * `content/writing-banner.ts` is handed its host on the stage. It cannot resolve one the way the
 * tab strip does: the strip's host carries `pane.<id>/tabs` and nothing inside it re-stamps that
 * id, while the context bar stamps `pane.<id>/context` on markup it renders INSIDE its box — so a
 * region on the wrapper as well would put the same id on two nested elements, and `resolveRegion`
 * takes the LAST match. Sixty shots crop `pane.primary/context`; a second, larger element carrying
 * it is a silently widened crop.
 */
function cellPart(paneId: string, part: PaneCellPart, element: HTMLElement): void {
  const cell = cellState(paneId);
  if (part === "pane") {
    cell.root = element;
    watchPaneFocus(paneId, element);
    return;
  }
  if (part === "strip") {
    cell.strip = element;
    // After the row is in the document with its region stamp, so the strip can resolve this host.
    queueMicrotask(repaint);
    return;
  }
  if (part === "chrome") {
    cell.chrome = element;
    attachPaneChromeHost(paneId, element);
    return;
  }
  if (part === "dropZone") {
    cell.dropZone = element;
    cell.releaseDropZone = attachDropZone(paneId, element);
    return;
  }
  attachStage(cell, element);
}

/**
 * Take a pane's cell apart, in the one order that works, BEFORE the repeater removes it.
 *
 * The lit predecessor got this ordering from a framework: a part is notified of its disconnection
 * and only then are its nodes removed, so a `ref` detach ran while the stage still had its children
 * in it. A document has no detach counterpart to `onNodeCreated`, so the order is stated here
 * instead — which is the stronger arrangement, because it no longer depends on when a renderer
 * chooses to tell anybody.
 *
 * The order is the document's own, and each step needs the one before it:
 *
 * - The context bar goes first, disposing a mount whose DOM is inside this cell — the runtime that
 *   owns it is about to be unreachable.
 * - `releaseCanvasHosts` goes before `disposePaneSurface` and while `stage` still CONTAINS its
 *   frames, which is the whole reason it can find them. A frame released later is noticed only by
 *   whichever lazy `liveHosts` walk runs next, so its channel's `window` "message" listener and its
 *   overlay would outlive the pane.
 * - `disposePaneSurface` comes last, because it is what stops the artboards' render scopes and
 *   clears the record the hosts resolve through.
 */
function disposeCell(cell: CellState): void {
  cell.releaseDropZone?.();
  cell.releaseDropZone = null;
  attachPaneChromeHost(cell.paneId, null);
  cell.releaseGestures?.();
  cell.releaseGestures = null;
  if (cell.stage) {
    releaseCanvasHosts(cell.stage);
  }
  disposePaneSurface(cell.paneId);
  /* Every element field is left alone. A caller holding the record when its pane goes away —
     `studio.ts`'s primary cell, three tests — asks it what the cell WAS, and `root.isConnected ===
     false` is the honest answer to that where `root === null` is a `TypeError`. `_cells` forgetting
     the pane is what makes the cell gone. */
  _cells.delete(cell.paneId);
}

/** `workspace.panes`, as the rows the document draws. */
function rows(): PaneGridRow[] {
  return workspace.panes.map((pane, index) => ({
    id: pane.id,
    region: paneRegion(pane.id),
    split: shownWhen(index > 0),
    stripRegion: paneStripRegion(pane.id),
  }));
}

/** Whether two id lists name the same panes in the same order. */
function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * The floor: a pane, not a sliver.
 *
 * 320px is the narrowest an Inspector-less editor is usable at, and the same number on both sides
 * is what makes a drag symmetrical. It is handed to `jx-split` in PIXELS and converted there
 * against the track the element measures for itself, which is the whole reason nothing in this
 * module has to notice a window resize: a fractional floor computed from a width here would be
 * wrong the moment the width changed, and wrong in the direction that lets a pane go below it.
 */
const MIN_PANE_PX = 320;

/**
 * Bring the drawn cells into line with `workspace.panes`. Idempotent by construction.
 *
 * The pane set is compared before anything is written, and that dirty check is load-bearing rather
 * than thrifty: the effect below re-runs on every `shell.paneSplit` write — which is every
 * `pointermove` of a splitter drag — and a projection that reached the document on each of them
 * would re-commit every binding in every row mid-gesture.
 *
 * Exported for the tests, which need to drive it without a reactive tick.
 */
export function reconcile(): void {
  const grid = _grid;
  if (!grid || !_surface) {
    return;
  }
  const next = rows();
  const ids = next.map((row) => row.id);
  if (!sameOrder(ids, _drawn)) {
    /* BEFORE the projection, so the teardown runs while the cell is still standing. See
       {@link disposeCell}: the repeater removes a departed row's node without telling anybody, so
       the order the frames come down in is this module's to state. */
    for (const paneId of _drawn) {
      if (!ids.includes(paneId)) {
        const cell = _cells.get(paneId);
        if (cell) {
          disposeCell(cell);
        }
      }
    }
    _drawn = ids;
    _surface.update(next, shell.paneSplit);
  }
  layout(grid);
}

/**
 * Write the grid's own tracks.
 *
 * The TRACK COUNT lives here rather than in `shell.ts`'s layout effect because it depends on
 * `workspace.panes.length`, and the shell effect must not read the workspace — a dock resize would
 * then re-run on every tab change. The shell owns `--pane-split`; the grid owns what it means.
 *
 * It writes ONE style property, on the HOST rather than on anything the document drew, and touches
 * no child: a `pointermove` that lands here can move a track edge but can never move a node. It
 * counts PANES rather than drawn cells, because the document's rows land one microtask after the
 * model does and a track count that lagged them would flash a full-width primary on every split.
 *
 * The host is a PARAMETER rather than a module read, because {@link reconcile} has already answered
 * "is there a grid" and a second null check here is a branch nothing can reach.
 */
function layout(grid: HTMLElement): void {
  if (workspace.panes.length < 2) {
    grid.style.gridTemplateColumns = "minmax(0, 1fr)";
    return;
  }
  const split = shell.paneSplit;
  grid.style.gridTemplateColumns = `minmax(0, ${split}fr) 5px minmax(0, ${1 - split}fr)`;
}

/** Mount the grid. Called by `shell.ts`'s `mountShell()`, like every other shell surface. */
export function mount(): void {
  if (_scope) {
    return;
  }
  _grid = document.querySelector<HTMLElement>("#pane-grid");
  if (!_grid) {
    return;
  }
  const first = rows();
  _drawn = first.map((row) => row.id);
  _surface = mountPaneGridSurface(
    _grid,
    first,
    {
      collapse: DEFAULT_PANE_SPLIT,
      gap: MIN_PANE_PX,
      max: PANE_SPLIT_MAX,
      min: PANE_SPLIT_MIN,
      value: shell.paneSplit,
    },
    { cellPart, move: setPaneSplit, settle: persistDocks },
  );
  _ready = _surface.ready;
  _dragMonitor = monitorForElements({
    canMonitor({ source }) {
      return isTabDropSource(source.data);
    },
    onDrag({ location }) {
      const [target] = location.current.dropTargets;
      const paneId = target?.data.paneId;
      const edgePane = target?.data.type === "pane-edge" && isString(paneId) ? paneId : "";
      _surface?.drag({ armed: true, edgePane });
    },
    onDragStart() {
      _surface?.drag({ armed: true, edgePane: "" });
    },
    onDrop() {
      _surface?.drag({ armed: false, edgePane: "" });
    },
  });
  _scope = effectScope();
  _scope.run(() => {
    effect(() => {
      // The one dependency: the pane list itself, by identity and by member id.
      for (const pane of workspace.panes) {
        void pane.id;
      }
      void shell.paneSplit;
      reconcile();
    });
  });
}

export function unmount(): void {
  _scope?.stop();
  _scope = null;
  _dragMonitor?.();
  _dragMonitor = null;
  /* Every cell is taken apart by the same ordered teardown a departing one gets, and BEFORE the
     document goes: doing it afterwards would hand `releaseCanvasHosts` a stage whose frames the
     runtime had already dropped. */
  const standing = [..._cells.values()];
  for (const cell of standing) {
    disposeCell(cell);
  }
  _surface?.dispose();
  _surface = null;
  _ready = null;
  _drawn = [];
  _cells.clear();
  _grid = null;
}

registerShellSurface({ mount, unmount });
