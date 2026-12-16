import {
  registerPrimaryStage,
  resetStudioState,
  resetWorkspaceWithTab,
  standUpPaneGrid,
  stubRect,
} from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { identities } from "@jxsuite/test-support/inspect-dom";
import {
  activateCanvasPanel,
  applyEditZoom,
  applyTransform,
  bindCanvasPanels,
  canvasPanelEntry,
  centerCanvas,
  clampEditZoom,
  clampPanZoom,
  EDIT_ZOOM_MAX,
  EDIT_ZOOM_MIN,
  applyFit,
  DEFAULT_FIT,
  fitOnCanvasEntry,
  fitToScreen,
  getFit,
  hasDeclaredFit,
  observeCenterUntilStable,
  PAN_ZOOM_MAX,
  PAN_ZOOM_MIN,
  panToParentRect,
  revealParentRect,
  boardsInset,
  requestEditZoom,
  resetFits,
  resetZoom,
  revealScroller,
  setFit,
  setEditZoom,
  setUserZoom,
  stageZoom,
  updateActivePanelHeaders,
  canvasViewCommands,
} from "../src/canvas/canvas-utils";
import { createCommandRegistry } from "../src/commands/registry";
import { makeContext } from "../src/commands/context";
import { initShellRefs } from "../src/store";
import { effect } from "../src/reactivity";
import { trackCanvasGeometry } from "../src/canvas/canvas-geometry";
import {
  activeCanvasSurface,
  surfaceForPane,
  tabOfPane,
  unregisterCanvasSurface,
} from "../src/canvas/canvas-surface";
import {
  closeAllTabs,
  openTab,
  PRIMARY_PANE,
  SECONDARY_PANE,
  workspace,
} from "../src/workspace/workspace";
import { mountCanvasStage } from "../src/surfaces/canvas-stage";
import type { CanvasPanelEntry, UnboundCanvasPanel } from "../src/canvas/canvas-utils";
import type { CanvasPanel } from "../src/types";

/* The panels of the FOCUSED pane's stage. Panels belong to a pane's surface now, not to the
   app (`src/canvas/canvas-surface.ts`); the array identity is stable, so a module-level
   binding still sees what the render mutated. */
const canvasPanels = activeCanvasSurface().panels;

/**
 * A panel record carrying only the members a test's geometry reads.
 *
 * @param members - The members the code under test reads; the rest stay absent.
 */
function stubPanel(members: Partial<UnboundCanvasPanel>): CanvasPanel {
  /* SAFETY: a surface's `panels` already holds unbound records in production (`canvasPanelEntry`
     Places them there before `bindCanvasPanels` fills their nodes), and every reader exercised
     Here either reads only `_width` and `mediaName` (`fitToScreen` sums `_width || 800`,
     `panelOfSurface` matches `mediaName`) or checks a node before using it (`isPanelBound`,
     `editZoomAnchor`'s `panels[0]?.canvas`, `updateActivePanelHeaders`' `p.element?.`,
     `revealScroller`'s `scrollContainer ?? null`). So no member a stub omits is ever dereferenced. */
  return members as CanvasPanel;
}

/** The primary pane's surface — every geometry helper takes one explicitly now. */
function primary() {
  return surfaceForPane(PRIMARY_PANE);
}

// ─── Test context plumbing ────────────────────────────────────────────────────

/*
 * There is nothing to inject any more.
 *
 * `initCanvasUtils` handed the module `getCanvasMode`, `getZoom` and `setZoomDirect`, and all three
 * were `activeTab.value` — the FOCUSED pane's tab — while every geometry function already took an
 * explicit `CanvasSurface`. The fixture mirrored that split with a `let zoom` and a
 * `setZoomDirect` mock, which is why a two-pane failure could never surface here: there was only
 * one number to observe. The scale is read and written through the surface's own tab now, so the
 * assertions read it there too.
 */

/** The primary pane's own pan-zoom scale. */
const paneZoom = () => tabOfPane(PRIMARY_PANE)?.session.ui.zoom ?? 1;

/** Put the primary pane's document at `value`. */
function setPaneZoom(value: number) {
  const tab = tabOfPane(PRIMARY_PANE);
  if (tab) {
    tab.session.ui.zoom = value;
  }
}

/** Put the primary pane's document into `mode` — what `canvasModeOfPane` answers with. */
function setPaneMode(mode: string) {
  const tab = tabOfPane(PRIMARY_PANE);
  if (tab) {
    tab.session.ui.canvasMode = mode;
  }
}

/** A fresh primary tab already in `mode`. */
function tabInMode(mode: string) {
  const tab = resetWorkspaceWithTab();
  tab.session.ui.canvasMode = mode;
  return tab;
}

/* The overlays effect reads the canvas geometry (`panels/overlays.ts`); this stands in for it, so a
   pan or a zoom is asserted on the value that effect tracks and not on a named repaint. */
const overlaysRenderer = mock(() => {});
effect(() => {
  trackCanvasGeometry();
  overlaysRenderer();
});

function setupShell() {
  document.body.innerHTML = "";
  for (const id of ["activity-bar", "left-panel", "right-panel", "toolbar", "statusbar"]) {
    const el = document.createElement("div");
    el.id = id;
    document.body.append(el);
  }
  initShellRefs();
  registerPrimaryStage();
}

/** Define a read-only layout metric on an element (happy-dom does no layout). */
function defineMetric(el: Element, prop: string, value: number) {
  Object.defineProperty(el, prop, { configurable: true, value });
}

function makePanzoomWrap() {
  const el = document.createElement("div");
  primary().wrap.append(el);
  surfaceForPane("primary").panzoomWrap = el;
  return el;
}

const originalRaf = globalThis.requestAnimationFrame;
const OriginalResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  setupShell();
  resetStudioState();
  /* One primary pane holding one tab, every time. The geometry reads its scale and its mode off
     that tab, so a suite that left the workspace to whatever the previous test built would be
     measuring another test's document. */
  resetWorkspaceWithTab();
  overlaysRenderer.mockClear();
  canvasPanels.length = 0;
  surfaceForPane("primary").panzoomWrap = null;
  surfaceForPane("primary").centerObserver = null;
  surfaceForPane("primary").needsCenter = true;
  surfaceForPane("primary").panX = 0;
  surfaceForPane("primary").panY = 0;
});

afterEach(() => {
  globalThis.requestAnimationFrame = originalRaf;
  globalThis.ResizeObserver = OriginalResizeObserver;
});

// ─── canvasPanelEntry ─────────────────────────────────────────────────────────

/**
 * Draw artboards the way a render does — through the stage document, which is the only thing that
 * draws one now, and then fill the records from it.
 *
 * The two used to be one call: a `TemplateResult` whose `ref()` directives filled the record while
 * lit committed it. A mapped array reconciles on a microtask, so the mount is awaited and the
 * records are bound after — which is exactly the sequence `canvas-render.ts` performs.
 */
async function drawBoards(entries: CanvasPanelEntry[]) {
  /* Detached on purpose. The stage document is plain elements — every kit element in the canvas's
     chrome is inside a surface of its own — so nothing here needs a connected root to upgrade, and
     a board appended to the live document drags happy-dom's iframe loader in with it. */
  const host = document.createElement("div");
  const stage = mountCanvasStage(
    host,
    {
      frame: "boards",
      framePart: "panzoom",
      frameVars: "",
      handles: "hidden",
      hug: false,
      innerPart: "boards",
      lead: "none",
      panels: entries.map((entry) => entry.item),
    },
    {
      host: () => {},
      pickPanel: (key) => activateCanvasPanel(entries, key),
    },
  );
  await stage.ready;
  bindCanvasPanels(entries, stage);
  return host;
}

/** One board, drawn. */
async function drawBoard(
  media: string | null,
  label: string | null,
  fullWidth = false,
  width: number | null = 768,
): Promise<CanvasPanelEntry> {
  const entry = canvasPanelEntry(media, label, fullWidth, width);
  await drawBoards([entry]);
  return entry;
}

describe("canvasPanelEntry", () => {
  test("binds all panel DOM nodes once the stage has drawn", async () => {
    const { panel } = await drawBoard("md", "Tablet (768px)");
    expect(panel.element.getAttribute("part")).toBe("panel");
    expect(panel.viewport.getAttribute("part")).toBe("panel-viewport");
    expect(panel.canvas.getAttribute("part")).toBe("panel-canvas");
    expect(panel.mediaName).toBe("md");
    expect(panel._width).toBe(768);
    expect(panel.ready).toBe(false);
  });

  test("sets data-media attribute and label header", async () => {
    const { panel } = await drawBoard("md", "Tablet (768px)");
    expect(panel.element.dataset.media).toBe("md");
    const header = panel.element.querySelector('[part="panel-header"]');
    expect(header?.textContent.trim()).toBe("Tablet (768px)");
  });

  test("applies pixel widths to viewport and canvas when not full-width", async () => {
    /* The two widths are custom properties on the BOARD rather than `width:` on the two nodes, and
       that is load-bearing: `applyEditZoom` writes `canvas.style.width` imperatively for the
       content zoom, and an inline write beats a declaration by construction. The lit shell needed a
       comment promising nobody would bind that property; this needs none. */
    const { panel } = await drawBoard("md", "Tablet");
    expect(panel.element.style.getPropertyValue("--panel-viewport-w")).toBe("768px");
    expect(panel.element.style.getPropertyValue("--panel-canvas-w")).toBe("768px");
  });

  test("full-width panel omits viewport width and header", async () => {
    const { panel } = await drawBoard(null, null, true, null);
    expect(panel.element.dataset.fullWidth).toBe("");
    expect(panel.element.querySelector('[part="panel-header"]')).toBeNull();
    expect(panel.element.dataset.media).toBeUndefined();
    expect(panel.element.style.getPropertyValue("--panel-viewport-w")).toBe("");
    expect(panel.mediaName).toBe("");
    expect(panel._width).toBeNull();
  });

  test("a full-width board at a declared width sizes the canvas but not the viewport", async () => {
    // "Full width" means "as wide as the box you are in": the viewport fills it and the DOCUMENT
    // Inside still renders at the declared width, which is what Edit's column is.
    const { panel } = await drawBoard("base", null, true, 640);
    expect(panel.element.style.getPropertyValue("--panel-viewport-w")).toBe("");
    expect(panel.element.style.getPropertyValue("--panel-canvas-w")).toBe("640px");
  });

  /** Mount a panel the way a render does — into a pane's stage, which is what addresses it. */
  async function mountPanel(
    media: string | null,
    label: string,
    paneId: string = PRIMARY_PANE,
  ): Promise<CanvasPanel> {
    const { panel } = await drawBoard(media, label);
    surfaceForPane(paneId).panels.push(panel);
    return panel;
  }

  function clickHeader(panel: CanvasPanel) {
    const header = panel.element.querySelector('[part="panel-header"]');
    if (!(header instanceof HTMLElement)) {
      throw new TypeError("a labelled board draws a panel header");
    }
    header.click();
  }

  test("header click sets activeMedia from panel media", async () => {
    const tab = resetWorkspaceWithTab();
    clickHeader(await mountPanel("md", "Tablet (768px)"));
    expect(tab.session.ui.activeMedia).toBe("md");
  });

  test("base panel header click resets activeMedia to null", async () => {
    const tab = resetWorkspaceWithTab();
    tab.session.ui.activeMedia = "md";
    clickHeader(await mountPanel("base", "Base (320px)"));
    expect(tab.session.ui.activeMedia).toBeNull();
  });

  /*
   * The breakpoint belongs to the tab of the pane that MOUNTED the artboard. This is the
   * parent-side twin of the iframe's `hit` message: `updateUi` writes to `activeTab`, which is the
   * FOCUSED pane's tab, so clicking a header in a pane the keyboard is not in set another
   * document's breakpoint — and the Style panel then edited a compound block nobody had opened.
   */
  test("the header writes the breakpoint of the pane that mounted it, not the focused one", async () => {
    const focused = resetWorkspaceWithTab(undefined, { documentPath: "/project/a.json", id: "a" });
    const other = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "/project/b.json",
      id: "b",
    });
    // Tab "b" lives in the side pane; the keyboard stays in the primary, on "a".
    workspace.panes[0]!.tabOrder = ["a"];
    workspace.panes[0]!.activeTabId = "a";
    workspace.panes = [
      ...workspace.panes,
      { activeTabId: "b", derived: null, id: SECONDARY_PANE, tabOrder: ["b"] },
    ];
    workspace.activePaneId = PRIMARY_PANE;

    clickHeader(await mountPanel("md", "Tablet (768px)", SECONDARY_PANE));

    expect(other.session.ui.activeMedia).toBe("md");
    expect(focused.session.ui.activeMedia).toBeNull();

    surfaceForPane(SECONDARY_PANE).panels.length = 0;
  });
});

// ─── centerCanvas ─────────────────────────────────────────────────────────────

describe("centerCanvas", () => {
  test("no-op when there is no panzoom wrapper", () => {
    surfaceForPane("primary").panX = 123;
    centerCanvas(primary());
    expect(surfaceForPane("primary").panX).toBe(123);
  });

  test("centers content horizontally and resets panY", () => {
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 1000);
    defineMetric(wrap, "scrollWidth", 800);
    surfaceForPane("primary").panY = 99;
    centerCanvas(primary());
    expect(surfaceForPane("primary").panX).toBe(100); // (1000 - 800) / 2
    expect(surfaceForPane("primary").panY).toBe(0);
  });

  test("a framed viewport is what the content is centred in, while it is in the page", () => {
    /* Review changes draws its boards between two columns, so the space they have is the middle
       column's, not the pane's. */
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 1400);
    defineMetric(wrap, "scrollWidth", 800);
    const viewport = document.createElement("div");
    defineMetric(viewport, "clientWidth", 1000);
    primary().wrap.append(viewport);
    primary().viewport = viewport;
    centerCanvas(primary());
    expect(surfaceForPane("primary").panX).toBe(100); // (1000 - 800) / 2, not (1400 - 800) / 2
    // Gone from the page (the stage drew another layout), the pane is the space again.
    viewport.remove();
    centerCanvas(primary());
    expect(surfaceForPane("primary").panX).toBe(300);
    primary().viewport = null;
  });

  test("clamps panX to 16 when content is wider than the viewport", () => {
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 500);
    defineMetric(wrap, "scrollWidth", 800);
    setPaneZoom(2);
    centerCanvas(primary());
    expect(surfaceForPane("primary").panX).toBe(16);
  });
});

// ─── applyTransform ───────────────────────────────────────────────────────────

describe("applyTransform", () => {
  test("no-op without panzoom wrapper", () => {
    applyTransform(primary());
    // Nothing else on the stage is transformed in the wrapper's place.
    expect(primary().wrap.style.transform).toBe("");
    expect(overlaysRenderer).not.toHaveBeenCalled();
  });

  test("applies translate + scale and re-renders overlays", () => {
    const wrap = makePanzoomWrap();
    surfaceForPane("primary").panX = 10;
    surfaceForPane("primary").panY = 20;
    setPaneZoom(2);
    applyTransform(primary());
    expect(wrap.style.transform).toBe("translate(10px, 20px) scale(2)");
    expect(overlaysRenderer).toHaveBeenCalled();
  });

  test("stylebook mode needs no per-mode overlay redraw (iframe overlays live in the wrap)", () => {
    const wrap = makePanzoomWrap();
    setPaneMode("stylebook");
    overlaysRenderer.mockClear();
    applyTransform(primary());
    expect(wrap.style.transform).toBe("translate(0px, 0px) scale(1)");
    expect(overlaysRenderer).toHaveBeenCalled();
  });
});

// ─── fitToScreen / resetZoom ──────────────────────────────────────────────────

describe("fitToScreen", () => {
  test("no-op without panzoom wrapper", () => {
    fitToScreen({ surface: primary() });
    expect(paneZoom()).toBe(1);
  });

  test("fits panels to the viewport and centers", () => {
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 1000);
    defineMetric(primary().wrap, "clientHeight", 600);
    stubRect(wrap, { height: 300, width: 1056 });
    canvasPanels.push(stubPanel({ _width: 400 }), stubPanel({ _width: 600 }));

    fitToScreen({ surface: primary() });

    // Total width = 400 + 600 + 24 gap + 32 padding = 1056; height fit = 600/332
    const expectedZoom = Math.min(1000 / 1056, 600 / 332);
    expect(paneZoom()).toBeCloseTo(expectedZoom, 10);
    expect(surfaceForPane("primary").panX).toBeCloseTo(
      Math.max(0, (1000 - 1056 * expectedZoom) / 2),
    );
    expect(surfaceForPane("primary").panY).toBeCloseTo(Math.max(0, (600 - 332 * expectedZoom) / 2));
    expect(wrap.style.transform).toContain(`scale(${expectedZoom}`);
  });

  test("defaults panel width to 800 and clamps zoom to at least 0.05", () => {
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 1);
    defineMetric(primary().wrap, "clientHeight", 600);
    stubRect(wrap, { height: 300 });
    canvasPanels.push(stubPanel({}));
    fitToScreen({ surface: primary() });
    expect(paneZoom()).toBe(0.05);
  });
});

// ─── Author zoom vs. the automatic fit on entering a panzoom mode ─────────────

describe("pan zoom clamping", () => {
  test("clamps to the supported range", () => {
    expect(clampPanZoom(100)).toBe(PAN_ZOOM_MAX);
    expect(clampPanZoom(0)).toBe(PAN_ZOOM_MIN);
    expect(clampPanZoom(1.5)).toBe(1.5);
  });
});

describe("declared fit", () => {
  beforeEach(() => {
    resetFits();
  });

  test("an undeclared document reports the default fit", () => {
    resetWorkspaceWithTab();
    expect(hasDeclaredFit()).toBe(false);
    expect(getFit()).toBe(DEFAULT_FIT);
  });

  test("setUserZoom clamps, declares the number as the fit, and applies the transform", () => {
    const tab = resetWorkspaceWithTab();
    const wrap = makePanzoomWrap();
    expect(hasDeclaredFit()).toBe(false);

    setUserZoom(99);

    expect(tab.session.ui.zoom).toBe(PAN_ZOOM_MAX);
    expect(getFit()).toBe(PAN_ZOOM_MAX);
    expect(wrap.style.transform).toContain("scale(");
  });

  test("setUserZoom is a no-op with no tab open", () => {
    closeAllTabs();
    setUserZoom(2);
    expect(hasDeclaredFit()).toBe(false);
    expect(getFit()).toBe(DEFAULT_FIT);
  });

  test("the fit is per document, so another document still gets the default", () => {
    const tab = resetWorkspaceWithTab();
    tab.documentPath = "pages/index.md";
    setFit("width");
    expect(getFit()).toBe("width");
    tab.documentPath = "pages/about.md";
    expect(hasDeclaredFit()).toBe(false);
    expect(getFit()).toBe(DEFAULT_FIT);
  });

  test('applyFit("none") frames nothing', () => {
    resetWorkspaceWithTab();
    const wrap = makePanzoomWrap();
    setPaneZoom(0.4);
    applyFit("none");
    expect(paneZoom()).toBe(0.4);
    expect(wrap.style.transform).toContain("scale(0.4)");
  });

  test('a declared "width" fit ignores the height axis', () => {
    resetWorkspaceWithTab();
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 700);
    // A viewport far too short for the artboard: "page" would fit to this, "width" must not.
    defineMetric(primary().wrap, "clientHeight", 100);
    stubRect(wrap, { height: 600, width: 1312 });
    canvasPanels.push(stubPanel({ _width: 1280 }));

    setFit("width");

    expect(paneZoom()).toBeCloseTo(700 / 1312, 10);
  });
});

describe("fitOnCanvasEntry", () => {
  beforeEach(() => {
    resetFits();
    resetWorkspaceWithTab();
  });

  test("fits a wide artboard that would otherwise land clipped", () => {
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 700);
    defineMetric(primary().wrap, "clientHeight", 600);
    stubRect(wrap, { height: 0, width: 1312 });
    canvasPanels.push(stubPanel({ _width: 1280 }));

    fitOnCanvasEntry(primary());

    // 1280 + 32 padding = 1312 → the artboard is scaled down to fit 700px of viewport.
    expect(paneZoom()).toBeCloseTo(700 / 1312, 10);
  });

  test("never magnifies past life size", () => {
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 2000);
    defineMetric(primary().wrap, "clientHeight", 1200);
    stubRect(wrap, { height: 0, width: 432 });
    canvasPanels.push(stubPanel({ _width: 400 }));

    fitOnCanvasEntry(primary());

    expect(paneZoom()).toBe(1);
  });

  test("the Fit control may still magnify", () => {
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 2000);
    defineMetric(primary().wrap, "clientHeight", 1200);
    stubRect(wrap, { height: 0, width: 432 });
    canvasPanels.push(stubPanel({ _width: 400 }));

    fitToScreen({ surface: primary() });

    expect(paneZoom()).toBeCloseTo(2000 / 432, 10);
  });

  test("honours a numeric fit the author declared for this document", () => {
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 700);
    canvasPanels.push(stubPanel({ _width: 1280 }));
    setUserZoom(0.5);

    fitOnCanvasEntry(primary());

    expect(paneZoom()).toBe(0.5);
    expect(wrap.style.transform).toContain("scale(0.5)");
  });

  test("leaves the zoom alone when the viewport has no measurable width", () => {
    // A hidden or not-yet-laid-out pane would otherwise fit to the 5% floor.
    makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 0);
    canvasPanels.push(stubPanel({ _width: 1280 }));

    fitOnCanvasEntry(primary());

    expect(paneZoom()).toBe(1);
  });
});

describe("resetZoom", () => {
  test("no-op without panzoom wrapper", () => {
    resetZoom(primary());
    expect(paneZoom()).toBe(1);
  });

  test("resets zoom to 1, re-centers, and declares 1 as the fit", () => {
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 1000);
    defineMetric(wrap, "scrollWidth", 500);
    resetWorkspaceWithTab();
    setPaneZoom(3);
    resetZoom(primary());
    expect(getFit()).toBe(1);
    expect(paneZoom()).toBe(1);
    expect(surfaceForPane("primary").panX).toBe(250);
    expect(wrap.style.transform).toBe("translate(250px, 0px) scale(1)");
  });
});

describe("the declared fit is a tracked input", () => {
  /* `_fits` is a plain Map, so without a stamp a reader could only repaint when something ELSE it
     read moved. The status bar's Fit select reads `getFit`, and "Fit width" on an artboard already
     that wide moves nothing else. */
  test("an effect reading getFit re-runs when the fit changes, and only then", async () => {
    const { effectScope } = await import("../src/reactivity");
    resetWorkspaceWithTab();
    resetFits();
    const seen: unknown[] = [];
    const scope = effectScope();
    scope.run(() => {
      effect(() => {
        seen.push(getFit(primary()));
      });
    });
    expect(seen).toEqual(["page"]);

    setFit("width", primary());
    expect(seen).toEqual(["page", "width"]);

    // Restating the fit declares nothing new.
    setFit("width", primary());
    expect(seen).toEqual(["page", "width"]);

    resetFits();
    expect(seen).toEqual(["page", "width", "page"]);
    scope.stop();
  });
});

// ─── Edit-mode content zoom ───────────────────────────────────────────────────

/** Build the edit-mode panel DOM applyEditZoom operates on, with stubbed layout metrics. */
function makeEditPanel(columnWidth = 800) {
  const sc = document.createElement("div");
  sc.setAttribute("part", "edit-canvas");
  const column = document.createElement("div");
  column.setAttribute("part", "edit-column");
  const viewport = document.createElement("div");
  viewport.setAttribute("part", "panel-viewport");
  const canvas = document.createElement("div");
  canvas.setAttribute("part", "panel-canvas");
  const iframe = document.createElement("iframe");
  canvas.append(iframe);
  viewport.append(canvas);
  column.append(viewport);
  sc.append(column);
  primary().wrap.append(sc);
  stubRect(column, { width: columnWidth });
  defineMetric(iframe, "offsetHeight", 500);
  const panel = stubPanel({ _width: null, canvas, viewport });
  canvasPanels.push(panel);
  return { canvas, column, iframe, panel, viewport };
}

describe("applyEditZoom", () => {
  test("no-op outside edit mode", () => {
    const tab = tabInMode("design");
    tab.session.ui.editZoom = 2;
    const { canvas } = makeEditPanel();
    applyEditZoom(primary());
    expect(canvas.style.transform).toBe("");
  });

  test("no-op without a mounted panel", () => {
    tabInMode("edit").session.ui.editZoom = 2;
    expect(() => applyEditZoom(primary())).not.toThrow();
  });

  test("shrinks the iframe layout width and counter-scales back to the column footprint", () => {
    const tab = tabInMode("edit");
    tab.session.ui.editZoom = 2;
    const { canvas, iframe, panel, viewport } = makeEditPanel(800);

    applyEditZoom(primary());

    // LayoutWidth = 800 / 2 = 400 → rendered footprint = 400 * scale(2) = 800 again.
    expect(canvas.style.width).toBe("400px");
    expect(canvas.style.transform).toBe("scale(2)");
    expect(canvas.style.transformOrigin).toBe("top left");
    expect(iframe.style.width).toBe("400px");
    // The viewport (white page surface) is pinned to the SCALED content height.
    expect(viewport.style.height).toBe("1000px");
    expect(panel._width).toBe(400);
    expect(overlaysRenderer).toHaveBeenCalled();
  });

  test("zoom-out grows the layout width past the footprint", () => {
    tabInMode("edit").session.ui.editZoom = 0.5;
    const { canvas, iframe } = makeEditPanel(600);
    applyEditZoom(primary());
    expect(canvas.style.width).toBe("1200px");
    expect(canvas.style.transform).toBe("scale(0.5)");
    expect(iframe.style.width).toBe("1200px");
  });

  test("editZoom 1 restores the fluid layout exactly", () => {
    const tab = tabInMode("edit");
    tab.session.ui.editZoom = 2;
    const { canvas, iframe, panel, viewport } = makeEditPanel();
    applyEditZoom(primary());

    tab.session.ui.editZoom = 1;
    applyEditZoom(primary());

    expect(canvas.style.width).toBe("");
    expect(canvas.style.transform).toBe("");
    expect(iframe.style.width).toBe("100%");
    expect(viewport.style.height).toBe("");
    expect(panel._width).toBeNull();
  });

  test("no-op when the column has no measurable width", () => {
    tabInMode("edit").session.ui.editZoom = 2;
    const { canvas } = makeEditPanel(0);
    applyEditZoom(primary());
    expect(canvas.style.transform).toBe("");
  });
});

describe("setEditZoom / requestEditZoom", () => {
  test("clampEditZoom bounds the range", () => {
    expect(clampEditZoom(0.01)).toBe(EDIT_ZOOM_MIN);
    expect(clampEditZoom(99)).toBe(EDIT_ZOOM_MAX);
    expect(clampEditZoom(1.5)).toBe(1.5);
  });

  test("setEditZoom clamps, persists on the tab, and applies synchronously", () => {
    const tab = tabInMode("edit");
    const { canvas } = makeEditPanel(600);
    setEditZoom(99);
    expect(tab.session.ui.editZoom).toBe(EDIT_ZOOM_MAX);
    expect(canvas.style.transform).toBe(`scale(${EDIT_ZOOM_MAX})`);
  });

  test("setEditZoom without a tab is a no-op", () => {
    closeAllTabs();
    expect(() => setEditZoom(2)).not.toThrow();
  });

  test("requestEditZoom writes state immediately but coalesces DOM work to one frame", () => {
    const tab = tabInMode("edit");
    const { canvas } = makeEditPanel(600);
    const frames: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    };

    requestEditZoom(2);
    requestEditZoom(2.5);

    // Both reactive writes landed, but only ONE frame was scheduled and no DOM write happened yet.
    expect(tab.session.ui.editZoom).toBe(2.5);
    expect(frames.length).toBe(1);
    expect(canvas.style.transform).toBe("");

    frames[0]!(0);
    expect(canvas.style.transform).toBe("scale(2.5)");
  });

  test("requestEditZoom without a tab is a no-op", () => {
    closeAllTabs();
    expect(() => requestEditZoom(2)).not.toThrow();
  });
});

// ─── observeCenterUntilStable ─────────────────────────────────────────────────

class FakeResizeObserver implements ResizeObserver {
  static instances: FakeResizeObserver[] = [];
  cb: ResizeObserverCallback;
  observed: Element[] = [];
  disconnected = false;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
    FakeResizeObserver.instances.push(this);
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  unobserve(el: Element) {
    this.observed = this.observed.filter((observed) => observed !== el);
  }
  disconnect() {
    this.disconnected = true;
  }
  /** Deliver a resize, as the platform would after a layout. */
  fire() {
    this.cb([], this);
  }
}

describe("observeCenterUntilStable", () => {
  beforeEach(() => {
    FakeResizeObserver.instances = [];
    globalThis.ResizeObserver = FakeResizeObserver;
  });

  test("no-op without panzoom wrapper", () => {
    observeCenterUntilStable(primary());
    expect(surfaceForPane("primary").centerObserver).toBeNull();
    expect(FakeResizeObserver.instances.length).toBe(0);
  });

  test("observes the wrapper and re-centers on resize while needed", () => {
    const wrap = makePanzoomWrap();
    defineMetric(primary().wrap, "clientWidth", 1000);
    defineMetric(wrap, "scrollWidth", 600);
    observeCenterUntilStable(primary());
    expect(surfaceForPane("primary").needsCenter).toBe(true);
    const ro = FakeResizeObserver.instances[0]!;
    expect(identities(ro.observed)).toEqual(identities([wrap]));
    expect(surfaceForPane("primary").panX).toBe(200);

    surfaceForPane("primary").panX = 0;
    ro.fire();
    expect(surfaceForPane("primary").panX).toBe(200);
    expect(wrap.style.transform).toContain("translate(200px, 0px)");
  });

  test("disconnects once the user pans (needsCenter false)", () => {
    makePanzoomWrap();
    observeCenterUntilStable(primary());
    const ro = FakeResizeObserver.instances[0]!;
    surfaceForPane("primary").needsCenter = false;
    ro.fire();
    expect(ro.disconnected).toBe(true);
    expect(surfaceForPane("primary").centerObserver).toBeNull();
  });

  test("replaces a previous observer", () => {
    makePanzoomWrap();
    observeCenterUntilStable(primary());
    observeCenterUntilStable(primary());
    const first = FakeResizeObserver.instances[0]!;
    const second = FakeResizeObserver.instances[1]!;
    expect(first.disconnected).toBe(true);
    expect(second.disconnected).toBe(false);
  });
});

// ─── panToElement / panToParentRect ───────────────────────────────────────────

function makeRenderedPanel(opts: { scrollContainer?: HTMLElement | null } = {}) {
  const canvas = document.createElement("div");
  const root = document.createElement("div");
  const target = document.createElement("p");
  root.append(target);
  canvas.append(root);
  const panel = stubPanel({
    canvas,
    mediaName: "base",
    scrollContainer: opts.scrollContainer ?? null,
  });
  canvasPanels.push(panel);
  return { canvas, panel, target };
}

describe("revealParentRect (the stylebook's pan-to-card)", () => {
  function instantFrames() {
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(performance.now() + 1000);
      return 0;
    };
  }

  test("a card already in view does not move the boards", () => {
    makePanzoomWrap();
    stubRect(primary().wrap, { height: 600, top: 100 });
    instantFrames();
    surfaceForPane("primary").panY = 0;
    revealParentRect({ height: 40, top: 120 });
    expect(surfaceForPane("primary").panY).toBe(0);
  });

  test("a card below the fold is centred", () => {
    makePanzoomWrap();
    stubRect(primary().wrap, { height: 600, top: 0 });
    instantFrames();
    surfaceForPane("primary").panY = 0;
    revealParentRect({ height: 0, top: 1000 });
    expect(surfaceForPane("primary").panY).toBeCloseTo(-700);
  });

  test("a reveal that pans stands the entry's centring down, and one that does not leaves it", () => {
    makePanzoomWrap();
    stubRect(primary().wrap, { height: 600, top: 0 });
    instantFrames();
    const surface = surfaceForPane("primary");
    surface.panY = 0;
    surface.needsCenter = true;
    revealParentRect({ height: 40, top: 120 });
    expect(surface.needsCenter).toBe(true);
    // A frame still growing would otherwise re-centre the stage under the card just revealed.
    revealParentRect({ height: 0, top: 1000 });
    expect(surface.needsCenter).toBe(false);
  });

  test("a card above the fold comes back, but the boards' top never drops past where it stood", () => {
    makePanzoomWrap();
    stubRect(primary().wrap, { height: 600, top: 0 });
    instantFrames();
    surfaceForPane("primary").panY = -100;
    // Centring would move the boards down by 350; only the 100 above the top is taken back.
    revealParentRect({ height: 0, top: -50 });
    expect(surfaceForPane("primary").panY).toBeCloseTo(0);
    // Already at the top: centring a card cut off above would be an empty band, so nothing moves.
    revealParentRect({ height: 40, top: -10 });
    expect(surfaceForPane("primary").panY).toBeCloseTo(0);
  });

  test("the boards' inset is read from the stage, and is 0 where none is set", () => {
    const wrap = makePanzoomWrap();
    expect(boardsInset(wrap)).toBe(0);
    wrap.style.setProperty("--boards-inset", "40px");
    expect(boardsInset(wrap)).toBe(40);
  });
});

describe("panToParentRect", () => {
  test("pans by the parent-viewport rect (the stylebook pan-to-card entry point)", () => {
    makePanzoomWrap();
    stubRect(primary().wrap, { height: 600, top: 0 });

    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(performance.now() + 1000);
      return 0;
    };

    surfaceForPane("primary").panY = 50;
    panToParentRect({ height: 0, top: 0 });
    // OffsetY = 300 → target = 350
    expect(surfaceForPane("primary").panY).toBeCloseTo(350);
  });

  /*
   * The Edit surface. `revealCanvasPath` composes exactly this with a measure on either side, so
   * these four cases are the geometry the block-action-bar shot's caret step depends on: while this
   * function only wrote `surfaceForPane("primary").panY`, Edit — which renders no `.panzoom-wrap` — did not move at all.
   */
  /* The viewport these measure is the SCROLLER, not the stage (see `centeringOffset`), so the rect
     is stubbed on the scroll container. With no band docked above it the two are the same box,
     which is what each case below states by stubbing them alike. */
  test("scrolls the active panel's container when the pane is a scrolling surface", () => {
    const scrollContainer = document.createElement("div");
    scrollContainer.scrollTop = 0;
    makeRenderedPanel({ scrollContainer });
    stubRect(primary().wrap, { height: 885, top: 0 });
    stubRect(scrollContainer, { height: 885, top: 0 });

    // The measured case: children/1 at y=1139 in an 885px viewport.
    panToParentRect({ height: 40, top: 1139 });

    // ElCenterY = 1159, vpCenterY = 442.5, offsetY = -716.5 → scrollTop = 0 + 716.5
    expect(scrollContainer.scrollTop).toBeCloseTo(716.5);
  });

  test("scrolls back up for a node above the fold, from the container's current position", () => {
    const scrollContainer = document.createElement("div");
    scrollContainer.scrollTop = 800;
    makeRenderedPanel({ scrollContainer });
    stubRect(primary().wrap, { height: 600, top: 100 });
    stubRect(scrollContainer, { height: 600, top: 100 });

    // Rect centre 150 is 50px below the pane's top, i.e. 250px above its centre.
    panToParentRect({ height: 100, top: 100 });

    expect(scrollContainer.scrollTop).toBeCloseTo(800 - 250);
  });

  test("does not ease the scroll — the point it answers with must be true on return", () => {
    const scrollContainer = document.createElement("div");
    const scrollTo = mock((_opts: ScrollToOptions) => {});
    Object.defineProperty(scrollContainer, "scrollTo", { configurable: true, value: scrollTo });
    makeRenderedPanel({ scrollContainer });
    stubRect(primary().wrap, { height: 600, top: 0 });
    stubRect(scrollContainer, { height: 600, top: 0 });

    panToParentRect({ height: 0, top: 1000 });

    expect(scrollTo).not.toHaveBeenCalled();
    expect(scrollContainer.scrollTop).toBeCloseTo(700);
  });

  /*
   * Over a collection entry Edit stands the writing banner ABOVE its scroller, inside the same stage
   * cell. The geometry: a 859px stage, a 176.5px band and the stage's 24px gap, which leaves the scroller
   * 642px tall from y=217. A node centred at y=538 is dead centre in what the author can see — and
   * 108.5px below the centre of the STAGE, which is what this measured before, so a reveal "centred"
   * it by scrolling it up under the band's lower half.
   */
  test("centres in the scroller, not the stage, when a band sits above it", () => {
    const scrollContainer = document.createElement("div");
    scrollContainer.scrollTop = 400;
    makeRenderedPanel({ scrollContainer });
    stubRect(primary().wrap, { height: 859, top: 0 });
    stubRect(scrollContainer, { height: 642, top: 217 });

    panToParentRect({ height: 0, top: 538 });

    expect(scrollContainer.scrollTop).toBeCloseTo(400);
  });

  test("still pans when the active panel is a panzoom stage, scroll container or not", () => {
    makeRenderedPanel();
    makePanzoomWrap();
    stubRect(primary().wrap, { height: 600, top: 0 });
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(performance.now() + 1000);
      return 0;
    };

    surfaceForPane("primary").panY = 0;
    panToParentRect({ height: 0, top: 900 });

    // OffsetY = 300 - 900 = -600
    expect(surfaceForPane("primary").panY).toBeCloseTo(-600);
  });
});

describe("revealScroller", () => {
  test("is null with no panel, and null for a panzoom panel", () => {
    expect(revealScroller(primary())).toBeNull();
    makeRenderedPanel();
    expect(revealScroller(primary())).toBeNull();
  });

  test("is the active panel's scroll container on the Edit surface", () => {
    const scrollContainer = document.createElement("div");
    makeRenderedPanel({ scrollContainer });
    expect(revealScroller(primary())).toBe(scrollContainer);
  });

  /*
   * It answers about the SURFACE it was handed, not about the focused pane. It used to be
   * zero-arity and to call `getActivePanel()`, which resolves through `activeCanvasSurface()` — so
   * `revealBy(surface, …)` was handed one stage and scrolled whichever one had the keyboard. Benign
   * only because both callers happened to pass the focused surface; a reveal in a side pane would
   * have scrolled the primary and then re-measured a node that had not moved.
   */
  test("answers for the surface it is given, not the focused one", () => {
    const sideScroller = document.createElement("div");
    const side = surfaceForPane("secondary");
    side.panels.push(
      stubPanel({
        canvas: document.createElement("div"),
        mediaName: "base",
        scrollContainer: sideScroller,
      }),
    );
    // The FOCUSED pane has a scroller of its own, and a different one.
    const primaryScroller = document.createElement("div");
    makeRenderedPanel({ scrollContainer: primaryScroller });

    expect(revealScroller(side)).toBe(sideScroller);
    expect(revealScroller(primary())).toBe(primaryScroller);
    side.panels.length = 0;
  });
});

// ─── updateActivePanelHeaders ─────────────────────────────────────────────────

describe("updateActivePanelHeaders", () => {
  async function renderPanels() {
    const base = canvasPanelEntry("base", "Base (320px)", false, 320);
    const md = canvasPanelEntry("md", "Tablet (768px)", false, 768);
    await drawBoards([base, md]);
    canvasPanels.push(base.panel, md.panel);
    return { base: base.panel, md: md.panel };
  }

  /* `data-active`, not a class — and read as the ATTRIBUTE it now is. Which board is current is a
     fact about the pane's session that changes without the stage being rebuilt, so it is written
     from outside the document, exactly as the pan transform is. */
  const active = (panel: { element?: Element | null }) => {
    const header = panel.element?.querySelector('[part="panel-header"]');
    return header instanceof HTMLElement && header.dataset.active !== undefined;
  };

  test("marks the base header active when activeMedia is null", async () => {
    resetWorkspaceWithTab();
    const { base, md } = await renderPanels();
    updateActivePanelHeaders();
    expect(active(base)).toBe(true);
    expect(active(md)).toBe(false);
  });

  test("marks the matching breakpoint header active", async () => {
    const tab = resetWorkspaceWithTab();
    tab.session.ui.activeMedia = "md";
    const { base, md } = await renderPanels();
    updateActivePanelHeaders();
    expect(active(base)).toBe(false);
    expect(active(md)).toBe(true);
  });

  test("clears the mark from a board that is no longer current", async () => {
    /* The toggle has to go BOTH ways. A one-way mark leaves every board the breakpoint switcher
       has ever visited looking current, which reads as several breakpoints being edited at once. */
    const tab = resetWorkspaceWithTab();
    tab.session.ui.activeMedia = "md";
    const { base, md } = await renderPanels();
    updateActivePanelHeaders();
    expect(active(md)).toBe(true);
    tab.session.ui.activeMedia = null;
    updateActivePanelHeaders();
    expect(active(md)).toBe(false);
    expect(active(base)).toBe(true);
  });

  test("tolerates panels without headers or elements", async () => {
    resetWorkspaceWithTab();
    const noLabel = canvasPanelEntry(null, null, true);
    await drawBoards([noLabel]);
    canvasPanels.push(noLabel.panel, stubPanel({ element: null, mediaName: "md" }));
    expect(() => updateActivePanelHeaders()).not.toThrow();
  });
});

// ─── A lens's geometry is its own ─────────────────────────────────────────────

/*
 * The pane-per-stage work above assumed two stages meant two TABS, and a lens breaks that: it
 * shares the source pane's tab and every per-tab number on it. Four discriminators carry the
 * difference — `zoomOf`, `setZoomOf`, `fitKey` and `updateActivePanelHeaders` — and only the first
 * was tested. Deleting the other three left the whole suite green while zooming a lens rescaled
 * the document beside it, "Fit page" in either pane re-framed both, and the lens marked the source
 * pane's breakpoint on its own artboard.
 */
describe("a lens shares the tab and none of its geometry", () => {
  /** The primary showing `a`; the secondary a lens over it, with a stage of its own. */
  function lensBeside(preset: "code" | "breakpoint", media: string | null = null) {
    const a = resetWorkspaceWithTab(undefined, { documentPath: "/project/a.json", id: "a" });
    workspace.panes[0]!.tabOrder = ["a"];
    workspace.panes[0]!.activeTabId = "a";
    workspace.panes = [
      ...workspace.panes,
      { activeTabId: null, derived: null, id: SECONDARY_PANE, tabOrder: [] },
    ];
    workspace.panes[1]!.derived = {
      diff: null,
      kind: "lens",
      media,
      mode: preset === "code" ? "source" : "design",
      preset,
      reason: "",
      sourcePaneId: PRIMARY_PANE,
      status: "ready",
      zoom: 1,
    };
    workspace.activePaneId = PRIMARY_PANE;
    const side = standUpPaneGrid(SECONDARY_PANE);
    const sideWrap = document.createElement("div");
    side.wrap.append(sideWrap);
    side.panzoomWrap = sideWrap;
    // Both stages resolve to ONE tab — that is the hop, and the reason none of the numbers below
    // May come from it.
    expect(tabOfPane(SECONDARY_PANE)?.id).toBe("a");
    return { a, side, sideWrap };
  }

  /** The lens {@link lensBeside} installed on the secondary pane. */
  function lensDerivation() {
    const { derived } = workspace.panes[1]!;
    if (derived?.kind !== "lens") {
      throw new Error("lensBeside() installs a lens derivation on the secondary pane");
    }
    return derived;
  }

  afterEach(() => {
    surfaceForPane(SECONDARY_PANE).panels.length = 0;
    unregisterCanvasSurface(SECONDARY_PANE);
  });

  test("the zoom readout in a lens reports the LENS's scale", () => {
    const { a, side } = lensBeside("breakpoint", "md");
    a.session.ui.zoom = 2;
    lensDerivation().zoom = 0.4;

    expect(stageZoom(side)).toBeCloseTo(0.4, 10);
    expect(stageZoom(primary())).toBe(2);
  });

  test("zooming a lens does not rescale the document beside it", () => {
    /* The WRITE, which nothing asserted while the READ was covered — so the pod reported 40% and
       its `-` divided the desktop pane's number and applied the result to the author's own
       document. */
    const { a, side, sideWrap } = lensBeside("breakpoint", "md");
    a.session.ui.zoom = 2;

    setUserZoom(0.5, side);

    expect(lensDerivation().zoom).toBeCloseTo(0.5, 10);
    expect(a.session.ui.zoom).toBe(2);
    // …and it is the number the stage actually draws at.
    applyTransform(side);
    expect(sideWrap.style.transform).toContain("scale(0.5)");
  });

  test("the two stages declare SEPARATE fits, though they share one document", () => {
    /* `_fits` is keyed by tab id + path, and a lens has neither of its own — so one key served
       both stages: "Fit page" chosen in the lens re-framed the pane beside it, and every mode
       transition in either pane re-applied the other's fit. */
    const { side } = lensBeside("breakpoint", "md");
    resetFits();

    setFit("width", side);

    expect(getFit(side)).toBe("width");
    expect(hasDeclaredFit(side)).toBe(true);
    expect(getFit(primary())).toBe(DEFAULT_FIT);
    expect(hasDeclaredFit(primary())).toBe(false);
  });

  test("the lens marks ITS breakpoint's artboard header, not the shared tab's", async () => {
    const { a, side } = lensBeside("breakpoint", "md");
    // The tab the lens shares is on the base artboard. The lens is a lens of `md`.
    a.session.ui.activeMedia = null;
    const base = canvasPanelEntry("base", "Base (320px)", false, 320);
    const md = canvasPanelEntry("md", "Tablet (768px)", false, 768);
    await drawBoards([base, md]);
    side.panels.push(base.panel, md.panel);

    updateActivePanelHeaders(side);

    const active = (panel: { element?: Element | null }) => {
      const header = panel.element?.querySelector('[part="panel-header"]');
      return header instanceof HTMLElement && header.dataset.active !== undefined;
    };
    expect(active(md.panel)).toBe(true);
    expect(active(base.panel)).toBe(false);
  });
});

// ─── Two panes, two scales ────────────────────────────────────────────────────

describe("the pan-zoom axis is per stage", () => {
  /*
   * Defect S3, as four assertions.
   *
   * `panX`, `panY` and `panzoomWrap` moved onto `CanvasSurface`; the SCALE did not. It stayed
   * behind `initCanvasUtils`, whose `getZoom`/`setZoomDirect` were `activeTab.value` — so every
   * function below took an explicit surface and then asked the focused pane what scale to draw it
   * at. `scripts/check-pane-singletons.ts` could not see it: it banned `view.<field>` by name, and
   * the zoom was never on `view`.
   */

  /** Two panes on two documents, each with its own registered stage and panzoom wrap. */
  function twoPanes() {
    const a = resetWorkspaceWithTab(undefined, { documentPath: "/project/a.json", id: "a" });
    const b = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "/project/b.json",
      id: "b",
    });
    workspace.panes[0]!.tabOrder = ["a"];
    workspace.panes[0]!.activeTabId = "a";
    workspace.panes = [
      ...workspace.panes,
      { activeTabId: "b", derived: null, id: SECONDARY_PANE, tabOrder: ["b"] },
    ];
    // The keyboard stays in the PRIMARY throughout — that is what makes the side pane "unfocused".
    workspace.activePaneId = PRIMARY_PANE;

    const side = standUpPaneGrid(SECONDARY_PANE);
    const primaryWrap = makePanzoomWrap();
    const sideWrap = document.createElement("div");
    side.wrap.append(sideWrap);
    side.panzoomWrap = sideWrap;
    return { a, b, primaryWrap, side, sideWrap };
  }

  afterEach(() => {
    surfaceForPane(SECONDARY_PANE).panels.length = 0;
    unregisterCanvasSurface(SECONDARY_PANE);
  });

  test("each stage draws at its OWN document's scale", () => {
    const { a, b, primaryWrap, side, sideWrap } = twoPanes();
    a.session.ui.zoom = 1;
    b.session.ui.zoom = 2;

    applyTransform(primary());
    applyTransform(side);

    // The failure was `scale(1)` here: the unfocused pane drew at the FOCUSED tab's scale.
    expect(sideWrap.style.transform).toContain("scale(2)");
    expect(primaryWrap.style.transform).toContain("scale(1)");
  });

  test("the side pane's zoom-in zooms the side pane", () => {
    const { a, b, side } = twoPanes();
    a.session.ui.zoom = 1;
    b.session.ui.zoom = 2;

    // Exactly what the side pane's `+` runs: its own tab's zoom, times 1.2, on its own surface.
    setUserZoom(b.session.ui.zoom * 1.2, side);

    expect(b.session.ui.zoom).toBeCloseTo(2.4, 10);
    // It used to land HERE — the primary's document, at a factor computed from the side pane's.
    expect(a.session.ui.zoom).toBe(1);
  });

  test("the fit is per document, so the unfocused pod reports its own", () => {
    const { side } = twoPanes();
    resetFits();

    setFit("width", side);

    expect(getFit(side)).toBe("width");
    expect(hasDeclaredFit(side)).toBe(true);
    expect(getFit(primary())).toBe(DEFAULT_FIT);
    expect(hasDeclaredFit(primary())).toBe(false);
  });

  test("one pane entering Design does not re-fit the other", () => {
    const { a, b, side, sideWrap } = twoPanes();
    resetFits();
    a.session.ui.zoom = 1;
    b.session.ui.zoom = 1;
    defineMetric(side.wrap, "clientWidth", 700);
    defineMetric(side.wrap, "clientHeight", 600);
    stubRect(sideWrap, { height: 0, width: 1312 });
    side.panels.push(stubPanel({ _width: 1280 }));

    fitOnCanvasEntry(side);

    expect(b.session.ui.zoom).toBeCloseTo(700 / 1312, 10);
    // The reported failure: the side pane fitting itself snapped the PRIMARY to 16%.
    expect(a.session.ui.zoom).toBe(1);
  });

  test("edit zoom is per stage too, down to the coalescing frame", () => {
    const { a, b, side } = twoPanes();
    a.session.ui.canvasMode = "edit";
    b.session.ui.canvasMode = "edit";
    const frames: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    };

    a.session.ui.editZoom = 1;
    b.session.ui.editZoom = 1;

    setEditZoom(2, side);
    expect(b.session.ui.editZoom).toBe(2);
    // It opened `activeTab.value`, so the side pane's `+` wrote the PRIMARY's content zoom.
    expect(a.session.ui.editZoom).toBe(1);

    // `_editZoomRaf` was ONE global slot: a burst in one pane swallowed the other pane's frame.
    requestEditZoom(1.5, primary());
    requestEditZoom(2.5, side);
    expect(frames.length).toBe(2);
    expect(a.session.ui.editZoom).toBe(1.5);
    expect(b.session.ui.editZoom).toBe(2.5);
  });
});

// ─── i18n.switchLocale ────────────────────────────────────────────────────────

/*
 * The language axis is a rendering context, and this is the file it is defined in: it needs the
 * same three closures its neighbours do (the addressed tab, the pane argument, the repaint of the
 * pane it WROTE), and those are local to `canvasViewCommands`.
 */
describe("i18n.switchLocale", () => {
  const rendered: string[] = [];

  /** A registry holding the real records, in a project that declares `locales`. */
  function installed(locales: string[] | null) {
    rendered.length = 0;
    resetStudioState(locales === null ? {} : { projectConfig: { i18n: { locales } } });
    const registry = createCommandRegistry({
      getContext: () =>
        makeContext({
          document: { open: true },
          project: { isMultilingual: (locales?.length ?? 0) > 1, open: true },
        }),
      mac: true,
    });
    registry.registerAll(
      canvasViewCommands({
        getCanvasMode: () => "design",
        renderPane: (paneId: string) => rendered.push(paneId),
        setCanvasMode: () => {},
        setOpenPopover: () => {},
        setOpenDialog: () => {},

        setResolvingOpen: () => {},
      }),
    );
    return registry;
  }

  test("writes the pane's own tab and repaints the stage it wrote", () => {
    const registry = installed(["en", "fr-CA"]);
    const primaryTab = resetWorkspaceWithTab(undefined, { documentPath: "pages/a.json", id: "a" });
    const sideTab = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/b.json",
      id: "b",
    });
    workspace.panes[0]!.tabOrder = ["a"];
    workspace.panes[0]!.activeTabId = "a";
    workspace.panes = [
      ...workspace.panes,
      { activeTabId: "b", derived: null, id: SECONDARY_PANE, tabOrder: ["b"] },
    ];
    // The keyboard stays in the PRIMARY — that is what makes the side pane the unfocused one.
    workspace.activePaneId = PRIMARY_PANE;

    void registry.run("i18n.switchLocale", { locale: "fr-CA", pane: SECONDARY_PANE });

    expect(sideTab.session.ui.previewLocale).toBe("fr-CA");
    // The side pane's control must not re-language the document the keyboard is in.
    expect(primaryTab.session.ui.previewLocale).toBeNull();
    expect(rendered).toEqual([SECONDARY_PANE]);
    expect(workspace.activePaneId).toBe(PRIMARY_PANE);
  });

  test("defaults to the focused pane, like every rendering-context verb", () => {
    const registry = installed(["en", "fr"]);
    const tab = resetWorkspaceWithTab();

    void registry.run("i18n.switchLocale", { locale: "fr" });

    expect(tab.session.ui.previewLocale).toBe("fr");
    expect(rendered).toEqual([workspace.activePaneId]);
  });

  test("canonicalizes through the project's declaration rather than matching the raw string", () => {
    const registry = installed(["en", "fr-ca"]);
    const tab = resetWorkspaceWithTab();

    // `resolveI18n` canonicalizes `fr-ca` to `fr-CA`, and that is the tag the control offers.
    void registry.run("i18n.switchLocale", { locale: "fr-CA" });
    expect(tab.session.ui.previewLocale).toBe("fr-CA");
  });

  test("REFUSES a locale the project does not declare — never clamps to the default", () => {
    const registry = installed(["en", "fr"]);
    const tab = resetWorkspaceWithTab();

    expect(() => registry.run("i18n.switchLocale", { locale: "de" })).toThrow(
      /"de" is not a locale this project declares — it declares: en, fr/,
    );
    // The refusal is total: nothing is written and nothing is repainted, so the stage and the
    // Control still agree afterwards.
    expect(tab.session.ui.previewLocale).toBeNull();
    expect(rendered).toEqual([]);
  });

  test("refuses in a project that declares no locales at all", () => {
    const registry = installed(null);
    resetWorkspaceWithTab();
    // `when` is false there too, so the registry refuses before the run body — with the sentence
    // The record states rather than the generic one.
    expect(() => registry.run("i18n.switchLocale", { locale: "fr" })).toThrow(
      /more than one locale/,
    );
  });

  test("is unavailable in a project that declares exactly one locale", () => {
    const registry = installed(["en"]);
    resetWorkspaceWithTab();
    expect(registry.isVisible("i18n.switchLocale")).toBe(false);
  });
});
