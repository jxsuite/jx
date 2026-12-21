/**
 * Coverage-gap tests for src/panels/block-action-bar.ts:
 *
 * - OnCanvasScroll guards (no ctx / open link popover / no selection)
 * - The reposition fast path resurrecting a missing bar
 * - Anchor-out-of-canvas hiding via barPosition + canvasWrap bounds
 * - Window-edge clamping
 * - Bar mousedown skipping the link panel
 * - IsLinkPopoverOpen()
 * - Stale Move up/down clicks after the selection is gone
 * - The drag handle's onGenerateDragPreview suppressor
 */
import { flush, registerPrimaryStage, resetWorkspaceWithTab, stubRect } from "./harness";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { JsonObject, JxMutableNode } from "@jxsuite/schema/types";
import type { ApplyFormatIntent } from "../src/canvas/iframe-protocol";
import type { JxPath } from "../src/state";
import type { CanvasPanel } from "../src/types";
import {
  registerCanvasSurface,
  surfaceForPane,
  unregisterCanvasSurface,
} from "../src/canvas/surface-registry";

/** The members of a `draggable()` config the drag-handle case calls. */
interface DraggableConfig {
  getInitialData: () => JsonObject;
  onGenerateDragPreview: (args: { nativeSetDragImage: null }) => void;
}

/** What the mocked iframe host reports, and what it was asked to apply. */
interface EditHostStub {
  anchor: { left: number; top: number; width: number; height: number } | null;
  editing: boolean;
  posted: ApplyFormatIntent[];
}

const draggables: DraggableConfig[] = [];
let previewsDisabled = 0;

void mock.module("@atlaskit/pragmatic-drag-and-drop/element/adapter", () => ({
  draggable: (cfg: DraggableConfig) => {
    draggables.push(cfg);
    return () => {};
  },
}));
void mock.module("@atlaskit/pragmatic-drag-and-drop/element/disable-native-drag-preview", () => ({
  disableNativeDragPreview: () => {
    previewsDisabled += 1;
  },
}));

const host: EditHostStub = { anchor: null, editing: false, posted: [] };

void mock.module("../src/canvas/iframe-host", () => ({
  commitActiveEditSession: () => {},
  resumeCanvasCaret: () => false,
  requestTemplateEval: () => Promise.resolve(null),
  revealCanvasPath: () => Promise.resolve(null),
  flushCanvasEdits: () => Promise.resolve(),
  getEditBarAnchorRect: () => host.anchor,
  getEditSnapshot: () => ({ editing: host.editing, editingProp: null, snapshot: null }),
  postApplyFormat: (intent: ApplyFormatIntent) => host.posted.push(intent),
  requestCanvasEval: () => Promise.resolve(null),
}));

const {
  dismissBlockActionBar,
  dismissLinkPopover,
  initBlockActionBar,
  isLinkPopoverOpen,
  onCanvasScroll,
  openLinkPopoverFromShortcut,
  renderBlockActionBar,
} = await import("../src/panels/block-action-bar");
const { initLayers } = await import("../src/ui/layers");
// Namespace import: `canvasWrap` is a mutable binding populated by initShellRefs below.
const store = await import("../src/store");
const { view } = await import("../src/view");
const { PRIMARY_PANE, SECONDARY_PANE, closeAllTabs, focusPane, openTab, splitRight } =
  await import("../src/workspace/workspace");
const { applyDerivation, noopDerivationDeps, setPaneDerivation } =
  await import("../src/workspace/pane-derive");
const { surfacesShowingTab } = await import("../src/canvas/canvas-surface");

document.body.innerHTML = `<div id="app">
  <div id="toolbar"></div><div id="activity-bar"></div><div id="left-panel"></div>
  <div class="pane-stage" data-jx-region="pane.primary"></div><div id="right-panel"></div><div id="chat-panel"></div>
  <div id="statusbar"></div>
  <div id="layer-popover"></div><div id="layer-modal"></div><div id="layer-dialog"></div>
</div>`;
initLayers();
store.initShellRefs();
registerPrimaryStage();

let canvasMode = "design";

function setup(docNode: JxMutableNode, selection: JxPath | null) {
  const tab = resetWorkspaceWithTab(docNode);
  tab.session.selection = selection ? [selection] : [];
  host.anchor = { height: 20, left: 30, top: 200, width: 100 };
  return tab;
}

function bar(): HTMLElement | null {
  const el = view.blockActionBarEl?.querySelector('[part="bar"]');
  return el instanceof HTMLElement ? el : null;
}

/** A base-media panel whose page scrolls in `scroller`, the one member the bar's clipping reads. */
function scrollerPanel(scroller: HTMLElement): CanvasPanel {
  return {
    _width: null,
    canvas: document.createElement("div"),
    element: document.createElement("div"),
    mediaName: "base",
    ready: false,
    renderScope: null,
    scrollContainer: scroller,
    viewport: document.createElement("div"),
  };
}

/** Render, then let the document reconcile: the bar is a mount, not a synchronous template. */
async function render(): Promise<void> {
  renderBlockActionBar();
  await flush(3);
}

/** Whether the bar is hidden because its anchor left the stage. */
function isOffscreen(): boolean {
  return bar()!.dataset.offscreen !== undefined;
}

/**
 * The bar's placed edges, RESOLVED.
 *
 * The document declares the position in its own style object, so the value is a custom property set
 * on the mount's root and read here through the cascade; the clamp writes the same property on the
 * bar itself. Computed style is the one question that holds for both.
 */
function barAt(): [string, string] {
  const el = bar()!;
  const computed = globalThis.getComputedStyle(el);
  return [computed.left.trim(), computed.top.trim()];
}

const raf = () =>
  new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });

const scrollDoc = () => {
  const e = new Event("scroll");
  Object.defineProperty(e, "target", { configurable: true, value: document });
  onCanvasScroll(e);
};

describe("onCanvasScroll guards (pre-init)", () => {
  test("scrolls before initBlockActionBar are ignored", () => {
    expect(() => {
      scrollDoc();
    }).not.toThrow();
    expect(bar()).toBeNull();
  });
});

describe("block action bar gaps", () => {
  beforeEach(async () => {
    initBlockActionBar({
      getCanvasMode: () => canvasMode,
      navigateToComponent: () => {},
    });
    canvasMode = "design";
    host.editing = false;
    host.posted = [];
    draggables.length = 0;
    previewsDisabled = 0;
    dismissLinkPopover();
    dismissBlockActionBar();
    await flush();
    // Reset canvas-wrap geometry to a tall area so barPosition's bounds check stays inert
    // Unless a test narrows it deliberately.
    stubRect(surfaceForPane("primary").wrap, { height: 2000, left: 0, top: 0, width: 1600 });
  });

  test("scrolls without a selection are ignored", async () => {
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, null);
    expect(() => {
      scrollDoc();
    }).not.toThrow();
    expect(bar()).toBeNull();
  });

  test("scrolls while the link popover is open never reposition (typed URL survives)", async () => {
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    host.editing = true;
    await render();
    expect(bar()).toBeTruthy();
    openLinkPopoverFromShortcut();
    await flush(2);
    expect(isLinkPopoverOpen()).toBe(true);
    const before = barAt();
    host.anchor = { height: 20, left: 90, top: 900, width: 100 };
    scrollDoc();
    await raf();
    await flush();
    expect(barAt()).toEqual(before);
    dismissLinkPopover();
    expect(isLinkPopoverOpen()).toBe(false);
  });

  test("a scroll with no live bar falls back to a full render", async () => {
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    expect(bar()).toBeNull();
    scrollDoc();
    await raf();
    await flush(3);
    expect(bar()).toBeTruthy();
  });

  /* THE STAGE THE CARET IS ON, which with a derived pane is not the same as "the stage showing
     the active tab". A lens displays the document its source pane owns, so `surfacesShowingTab`
     answers with BOTH — and taking the first clips the bar against whichever pane comes earlier in
     the grid. The author typing in the side pane then loses the bar whenever their caret sits
     outside the primary's viewport, which is most of the time once the two stages have scrolled
     apart. Two rects, one per stage, and the anchor is inside exactly one of them. */
  test("the bar is clipped against the FOCUSED pane's stage, not the first one showing the tab", async () => {
    const tab = setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, [
      "children",
      0,
    ]);
    openTab({ document: { tagName: "div" }, documentPath: "scratch.json", id: "scratch.json" });
    expect(splitRight()?.id).toBe(SECONDARY_PANE);
    setPaneDerivation(SECONDARY_PANE, {
      diff: null,
      kind: "lens",
      media: null,
      mode: "design",
      preset: "breakpoint",
      reason: "",
      sourcePaneId: PRIMARY_PANE,
      status: "ready",
      zoom: 1,
    });
    applyDerivation(SECONDARY_PANE, noopDerivationDeps());
    focusPane(SECONDARY_PANE);
    expect(surfacesShowingTab(tab).map((s) => s.paneId)).toEqual([PRIMARY_PANE, SECONDARY_PANE]);

    // A stage of its own for the lens — two live hosts is the configuration under test.
    const sideStage = document.createElement("div");
    document.body.append(sideStage);
    registerCanvasSurface(SECONDARY_PANE, sideStage);
    // The primary is scrolled somewhere else entirely; the lens is where the caret is.
    stubRect(surfaceForPane(PRIMARY_PANE).wrap, { height: 100, left: 0, top: 0, width: 1600 });
    stubRect(sideStage, { height: 800, left: 0, top: 100, width: 1600 });
    host.anchor = { height: 20, left: 30, top: 400, width: 100 };

    await render();

    expect(bar()).toBeTruthy();
    expect(isOffscreen()).toBe(false);
    unregisterCanvasSurface(SECONDARY_PANE);
    sideStage.remove();
  });

  test("an anchor scrolled out of the canvas area hides the bar", async () => {
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    stubRect(surfaceForPane("primary").wrap, { height: 400, left: 0, top: 100, width: 1600 });
    await render();
    expect(bar()).toBeTruthy();

    // Below the canvas area → reposition hides it without tearing the bar down.
    host.anchor = { height: 20, left: 30, top: 900, width: 100 };
    scrollDoc();
    await raf();
    await flush();
    expect(isOffscreen()).toBe(true);

    // Above the canvas area → same.
    host.anchor = { height: 20, left: 30, top: 10, width: 100 };
    scrollDoc();
    await raf();
    await flush();
    expect(isOffscreen()).toBe(true);

    // Back inside → visible again.
    host.anchor = { height: 20, left: 30, top: 250, width: 100 };
    scrollDoc();
    await raf();
    await flush();
    expect(isOffscreen()).toBe(false);
  });

  /* Inside the STAGE is not on screen while Edit stands the writing banner above its scroller over a
     collection entry: the band and the page share one stage cell, so a node scrolled up under the
     band is inside the one and covered by the other. Clipping against the stage left the bar over the band,
     pointing at a node nobody could see. Wherever the pane has a scroller, that is the viewport. */
  test("an anchor above the Edit scroller's top is offscreen even while it is inside the stage", async () => {
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    const { panels } = surfaceForPane("primary");
    const scroller = document.createElement("div");
    panels.push(scrollerPanel(scroller));
    try {
      // A 800px stage whose top 300px is the band; the page scrolls in the 500px below it.
      stubRect(surfaceForPane("primary").wrap, { height: 800, left: 0, top: 0, width: 1600 });
      stubRect(scroller, { height: 500, left: 0, top: 300, width: 1600 });
      host.anchor = { height: 20, left: 30, top: 400, width: 100 };
      await render();
      expect(bar()).toBeTruthy();
      expect(isOffscreen()).toBe(false);

      // Scrolled up under the band: inside the stage, above the scroller.
      host.anchor = { height: 20, left: 30, top: 100, width: 100 };
      scrollDoc();
      await raf();
      await flush();
      expect(isOffscreen()).toBe(true);
    } finally {
      panels.length = 0;
    }
  });

  /* PARTLY under the band is the state you pass through on the way, and hiding a bar whose element
     is still visible would be wrong. So the bar flips BELOW its element instead: the flip is decided
     against the scroller's top edge rather than the flat 80px of window chrome it used to use, which
     knew nothing about a band standing above the scroller and put the bar on the card. */
  test("an anchor with no room above it INSIDE the scroller flips below instead of onto the band", async () => {
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    const { panels } = surfaceForPane("primary");
    const scroller = document.createElement("div");
    panels.push(scrollerPanel(scroller));
    try {
      // The same 800px stage: a 300px band, then the page's scroller.
      stubRect(surfaceForPane("primary").wrap, { height: 800, left: 0, top: 0, width: 1600 });
      stubRect(scroller, { height: 500, left: 0, top: 300, width: 1600 });

      // Room above, inside the scroller: the bar stands there, as it always has.
      host.anchor = { height: 200, left: 30, top: 400, width: 100 };
      await render();
      expect(isOffscreen()).toBe(false);
      expect(barAt()[1]).toBe("362px"); // 400 − 38

      /* Scrolled up until its top is under the band while its bottom is still on screen. 322 − 38 is
         284, which is 16px into the card; below the element it is 322 + 200 + 4. */
      host.anchor = { height: 200, left: 30, top: 322, width: 100 };
      scrollDoc();
      await raf();
      await flush();
      expect(isOffscreen()).toBe(false);
      expect(barAt()[1]).toBe("526px");

      /* An element TALLER than what is left of the scroller has its bottom edge off screen too, so
         the flip is clamped into the viewport: 800 − 38 rather than 322 + 900 + 4. */
      host.anchor = { height: 900, left: 30, top: 322, width: 100 };
      scrollDoc();
      await raf();
      await flush();
      expect(barAt()[1]).toBe("762px");
    } finally {
      panels.length = 0;
    }
  });

  test("a bar wider than the window is clamped back inside the right edge", async () => {
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    await render();
    const el = bar()!;
    stubRect(el, { height: 30, left: window.innerWidth - 10, top: 200, width: 300 });
    host.anchor = { height: 20, left: window.innerWidth - 10, top: 300, width: 100 };
    scrollDoc();
    await raf();
    await flush();
    await raf();
    // The clamp writes the same custom property the document's `left` reads, on the bar itself —
    // Where it beats the value inherited from the root the document set it on.
    expect(el.style.getPropertyValue("--jx-bar-x").trim()).toBe(
      `${Math.max(0, window.innerWidth - 300)}px`,
    );
    expect(globalThis.getComputedStyle(el).left.trim()).toBe(
      `${Math.max(0, window.innerWidth - 300)}px`,
    );
  });

  test("the clamp releases itself, so a bar that no longer overflows goes back where it is put", async () => {
    /*
     * The projected position is a custom property set on the document's ROOT and inherited by the
     * bar; the clamp's correction is the same property set on the BAR. An element's own value beats
     * one it inherits at every specificity, so a clamp that never let go would pin the bar at the
     * right edge for the rest of the session and every later projection would be written into a
     * variable nothing reads. The clamp therefore removes its previous write before it measures.
     */
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    await render();
    const el = bar()!;

    // Overflowing: the clamp fires and pulls the bar inside the right edge.
    stubRect(el, { height: 30, left: window.innerWidth - 10, top: 200, width: 300 });
    host.anchor = { height: 20, left: window.innerWidth - 10, top: 300, width: 100 };
    scrollDoc();
    await raf();
    await flush();
    await raf();
    expect(barAt()[0]).toBe(`${Math.max(0, window.innerWidth - 300)}px`);

    // Well inside: nothing to clamp, and the bar must land on the projected number.
    stubRect(el, { height: 30, left: 40, top: 200, width: 300 });
    host.anchor = { height: 20, left: 40, top: 300, width: 100 };
    scrollDoc();
    await raf();
    await flush();
    await raf();
    expect(el.style.getPropertyValue("--jx-bar-x")).toBe("");
    expect(barAt()[0]).toBe("40px");
  });

  test("mousedown inside the link panel is not focus-guarded", async () => {
    /* The exemption the `sp-textfield` one stood for: a URL field a press cannot reach is a field
       nobody can type in. It is addressed by PART now, because the panel is the bar's own
       `jx-popover` rather than a foreign control someone appended to the bar. */
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    host.editing = true;
    await render();
    openLinkPopoverFromShortcut();
    await flush(2);
    const field = bar()!.querySelector('[part="link-field"]')!;
    const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    field.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);

    // A plain bar press IS prevented (keeps the iframe selection).
    const e2 = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    bar()!.dispatchEvent(e2);
    expect(e2.defaultPrevented).toBe(true);
    dismissLinkPopover();
  });

  test("stale Move up/down clicks after the selection clears are no-ops", async () => {
    const tab = setup(
      {
        children: [
          { tagName: "p", textContent: "a" },
          { tagName: "p", textContent: "b" },
          { tagName: "p", textContent: "c" },
        ],
        tagName: "div",
      },
      ["children", 1],
    );
    await render();
    const press = (id: string) =>
      bar()!
        .querySelector(`[data-command-id="${id}"] [part="control"]`)!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const before = JSON.stringify(tab.doc.document);
    tab.session.selection = [];
    press("selection.moveUp");
    press("selection.moveDown");
    expect(JSON.stringify(tab.doc.document)).toBe(before);
  });

  test("the drag handle registers a draggable that suppresses the native preview", async () => {
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    await render();
    expect(draggables.length).toBeGreaterThan(0);
    const handle = draggables.at(-1)!;
    expect(handle.getInitialData()).toEqual({ path: ["children", 0], type: "tree-node" });
    handle.onGenerateDragPreview({ nativeSetDragImage: null });
    expect(previewsDisabled).toBe(1);
  });

  test("hiding and drawing again replaces the registration through the cleanup seam", async () => {
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    await render();
    const first = draggables.length;
    expect(view.selDragCleanup).not.toBeNull();

    // A repaint keeps the node and the one registration on it; only a teardown replaces them.
    await render();
    expect(draggables.length).toBe(first);

    dismissBlockActionBar();
    await flush();
    expect(view.selDragCleanup).toBeNull();
    await render();
    expect(draggables.length).toBe(first + 1);
    expect(view.selDragCleanup).not.toBeNull();
    closeAllTabs();
  });
});
