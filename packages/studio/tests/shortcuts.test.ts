/**
 * Tests for src/editor/shortcuts.ts — the canvas gestures and the keyboard dispatcher.
 *
 * The keyboard half is a port: a 403-line hand-authored `keydown` switch became a ~30-line
 * dispatcher over the command registry. The deliverable that makes that safe is
 * {@link file://./shortcuts.test.ts "the old dispatch, chord by chord"} below — every chord the
 * pre-port file handled (transcribed from `editor/shortcuts.ts` at commit 9872ba5c: twelve modifier
 * chords, seven bare keys, three blanket guards, two canvas-mode refusal sets) asserted against the
 * new path, plus an explicit, named list of the places the two deliberately disagree.
 *
 * The whole real chain is under test — `createLiveContext` → `createCommandRegistry` →
 * `registerStudioCommands` → `initShortcuts` — because the bug class this port exists to kill is a
 * gate that disagrees with itself between two layers.
 */
import {
  flush,
  installMockPlatform,
  registerPrimaryStage,
  resetStudioState,
  resetWorkspaceWithTab,
  stubRect,
  topDialog,
} from "./harness";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { setPanHeld } from "../src/canvas/stage-pan";
import { mountShellTree } from "../src/shell/tree";
import { notifyModule } from "./notify-mock";
import type { CommandContext } from "../src/commands/context";
import type { InspectorTabId } from "../src/shell";
import type { ProjectOpenOutcome, ProjectOpenTarget } from "../src/editor/shortcuts";
import type { PointerAnchor } from "../src/canvas/iframe-host";
import type { CanvasPanel } from "../src/types";
import type { JxMutableNode } from "@jxsuite/schema/types";
import { surfaceForPane } from "../src/canvas/surface-registry";
import { paneCommands } from "../src/workspace/workspace";

// ─── Module mocks (must precede the shortcuts import) ─────────────────────────

const openQuickSearch = mock(() => {});
void mock.module("../src/panels/quick-search.js", () => ({ openQuickSearch }));

/* The Edit zoom's anchor is the frame's to measure, and this fixture has no frame. Everything else
   in the module is the real one. */
let anchorUnderPointer: PointerAnchor | null = null;
/* Whether a caret is live on the canvas, and what a flush of it does before it resolves: this
   fixture has no frame to hold one, and a history step waits on exactly that pair. */
let caretOnCanvas = false;
let onCanvasFlush: (tabId: string | null) => void = () => {};
const realIframeHost = await import("../src/canvas/iframe-host");
void mock.module("../src/canvas/iframe-host.js", () => ({
  ...realIframeHost,
  flushCanvasEdits: (tabId: string | null) => {
    onCanvasFlush(tabId);
    return Promise.resolve();
  },
  isCaretActive: () => caretOnCanvas,
  pointerAnchor: () => anchorUnderPointer,
}));

const copyNode = mock(async () => {});
const cutNode = mock(async () => {});
const pasteNode = mock(async () => {});
// `showContextMenu` / `dismissContextMenu` are not this file's business, but the panel registry it
// Now reaches (through `navigatorPanelSet()`, the roster the ⌘1–8 records are generated from) pulls
// In the Outline panel, which imports them. Replacing a module means answering for all its exports.
const showContextMenu = mock(() => {});
const dismissContextMenu = mock(() => {});
/* Copy and Cut are DEFINED in `context-menu.ts` now, beside the `copyNode`/`cutNode` they call —
   they were defined there and in the chord table both, with the same ids and chords, until the two
   registries met. Replacing a module means answering for all its exports, so the family is stubbed
   with records that call the stubs above: same ids, same chords, same scope, so the chord-table
   assertions below still describe the shipped table, and `tests/context-menu.test.ts` owns the
   assertions about the real records' predicates. */
const clipboardCommands = () => [
  {
    category: "Edit",
    group: "1_clipboard",
    id: "edit.copy",
    keybinding: "mod+c",
    keyScope: "canvas",
    level: "selection",
    menus: ["context/element", "palette"],
    requires: "an element selection",
    run: () => {
      void copyNode();
    },
    title: "Copy",
    undo: "none",
    when: (ctx: CommandContext) => ctx.editor.kind === "canvas" && ctx.selection.count > 0,
  },
  {
    category: "Edit",
    destructive: true,
    enablement: (ctx: CommandContext) =>
      ctx.editor.kind === "canvas" && ctx.selection.count > 0 && !ctx.selection.isRoot,
    group: "1_clipboard",
    id: "edit.cut",
    keybinding: "mod+x",
    keyScope: "canvas",
    level: "selection",
    menus: ["context/element", "palette"],
    requires: "an element selection that is not the document root",
    run: () => {
      void cutNode();
    },
    title: "Cut",
    undo: "document",
    when: (ctx: CommandContext) => ctx.editor.kind === "canvas" && ctx.selection.count > 0,
  },
];
void mock.module("../src/editor/context-menu.js", () => ({
  clipboardCommands,
  copyNode,
  cutNode,
  dismissContextMenu,
  pasteNode,
  showContextMenu,
}));

const notified = mock((_message: string) => {});
void mock.module("../src/services/notify.js", () => notifyModule((call) => notified(call.message)));

const {
  focusActivePane,
  focusShellRegion,
  settleKeyboard,
  initShortcuts,
  installStageGestures,
  nextRegion,
  openProjectFlow,
  REGION_CYCLE,
  isStageBackground,
  registerStudioCommands,
} = await import("../src/editor/shortcuts");
const { createCommandRegistry } = await import("../src/commands/registry");
const { canRedo, mutateUpdateProperty, transactDoc } = await import("../src/tabs/transact");
const { getNodeAtPath } = await import("@jxsuite/schema/doc-ops");
const { createLiveContext } = await import("../src/commands/live-context");
const store = await import("../src/store");
const { activeCanvasSurface } = await import("../src/canvas/canvas-surface");
/* Panels belong to a pane's stage now (`src/canvas/canvas-surface.ts`), not to the app. */
const surface = activeCanvasSurface();
const { initShellRefs } = store;
const { activeTab, closeAllTabs, openTab, workspace } = await import("../src/workspace/workspace");
const { initLayers, isModalOpen, layerHost } = await import("../src/ui/layers");
const { toasts } = await import("../src/services/notify");
const {
  isInspectorTabId,
  registerShellViewCommands,
  shell,
  resetProjectShell,
  setDockCollapsed,
  setFrameHidden,
  applyDockLayout,
} = await import("../src/shell");

/**
 * The Inspector tab, read and written where `right-panel.ts` reads and writes it.
 *
 * The fixture mirrors the real deps rather than holding its own copy: `shortcuts.ts` asks
 * `right-panel.ts` whether the assistant is showing, so a second store here would let ⌘J read one
 * value and write another and the test would still pass.
 */
function inspectorTab(): InspectorTabId {
  const stored = activeTab.value?.session.ui.rightTab;
  return isInspectorTabId(stored) ? stored : "properties";
}

function setInspectorTab(tab: InspectorTabId): void {
  if (activeTab.value) {
    activeTab.value.session.ui.rightTab = tab;
  }
}

// ─── Environment setup ────────────────────────────────────────────────────────

globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
  setTimeout(() => cb(0), 0);
  return 0;
};

/** Live accessor — surfaceForPane("primary").wrap is assigned by initShellRefs() in beforeAll. */
function wrapEl(): HTMLElement {
  return surfaceForPane("primary").wrap;
}

// ─── Shortcut context (mutable; read by getContext on every event) ────────────

let canvasMode = "design";
let caretActive = false;
let panX = 0;
let panY = 0;
const setPan = mock((x: number, y: number) => {
  panX = x;
  panY = y;
});
const applyTransform = mock(() => {});
const saveFile = mock(() => {});
/** The hook answers with what it DID; the flow's report is built from that, not from the target. */
let openProjectOutcome: ProjectOpenOutcome = "opened";
const openProject = mock(async (_target: ProjectOpenTarget) => openProjectOutcome);
const openInBrowser = mock(() => {});

function freshDoc() {
  return {
    children: [
      { tagName: "p", textContent: "one" },
      { children: [{ tagName: "span", textContent: "inner" }], tagName: "div" },
      { tagName: "p", textContent: "three" },
    ],
    tagName: "div",
  };
}

const stageContext = () => ({ applyTransform, canvasMode, panX, panY, setPan });

/** Disposer for the stage gestures the fixture installs, so a re-setup does not double-bind. */
let releaseStageGestures: (() => void) | null = null;

/** The composed registry, so a test can ask what a verb's chord IS rather than only pressing it. */
let registry: ReturnType<typeof createCommandRegistry>;

beforeAll(async () => {
  document.body.innerHTML = "";
  /* The real frame. This used to be eight hand-listed divs — no bottom dock, no pane grid, no toast
     host — plus stampShellRegions() to add the region ids the divs could not carry. The template
     stamps its own, so both halves are gone. */
  await mountShellTree();
  initShellRefs();
  registerPrimaryStage();
  initLayers();
  const { platform: mockPlatform } = installMockPlatform();
  // A project is open, so `view.openInBrowser`'s `when` holds — ⌘⇧O is one of the chords the port adds.
  resetStudioState({ isSiteProject: true });
  // Happy-dom's pointer capture needs an active pointer; stub it out.
  wrapEl().setPointerCapture = () => {};
  wrapEl().releasePointerCapture = () => {};

  /*
   * `mac: false` pins `mod` to Ctrl. On a real mac the same registry resolves ⌘ instead — that is
   * `chordFromEvent`'s job and `commands-keymap.test.ts` owns it. Pinning it here is also the one
   * DIVERGENCE that has to be stated up front: the old switch tested `e.ctrlKey || e.metaKey`, so
   * ⌘S fired on Linux and Ctrl+S fired on a mac. `mod` is now one modifier per platform.
   */
  registry = createCommandRegistry({
    getContext: createLiveContext({
      aiConfigured: () => false,
      canvasMode: () => canvasMode,
      isCaretActive: () => caretActive,
      isModalOpen,
      // The installed mock, so capability-gated chords (⌘O needs a host that can open a project)
      // Are live as they are in a desktop window.
      platform: () => mockPlatform,
    }),
    mac: false,
  });
  registerStudioCommands(
    registry,
    { buildSite: mock(() => {}), openInBrowser, openProject, saveDocument: saveFile },
    stageContext,
  );
  // ⌘J and ⌘⇧4 both address the Assistant, which is an Inspector TAB and therefore
  // `shell.ts`'s record rather than a dock flag. The app's bootstrap composes it in; so does this
  // Fixture, because a registry without it makes those two chords silently inert.
  registerShellViewCommands(registry, { inspectorTab, setInspectorTab });
  initShortcuts(registry, stageContext);
  /* Stage gestures install per CELL now, with the surface in a closure — `initShortcuts` keeps only
     the two genuinely document-level guards. The fixture installs them on the stage it built. */
  releaseStageGestures?.();
  releaseStageGestures = installStageGestures(surfaceForPane("primary"));

  // The edit-zoom path (ctrl+wheel / Ctrl+0/+/- / resize in edit mode) runs the REAL canvas-utils
  // ApplyEditZoom, which needs the module context initialized.
});

beforeEach(() => {
  canvasMode = "design";
  caretActive = false;
  openProjectOutcome = "opened";
  panX = 0;
  panY = 0;
  for (const m of [
    setPan,
    applyTransform,
    saveFile,
    openProject,
    openInBrowser,
    openQuickSearch,
    copyNode,
    cutNode,
    pasteNode,
    notified,
  ]) {
    m.mockClear();
  }
  surface.panels.length = 0;
  document.body.focus();
  resetProjectShell();
  shell.focusRegion = "pane";
  shell.lastUsedRegion = "pane";
  resetWorkspaceWithTab(freshDoc());
});

function pressDoc(key: string, init: KeyboardEventInit = {}) {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init });
  document.dispatchEvent(e);
  return e;
}

function wheel(target: EventTarget, init: WheelEventInit = {}) {
  const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  // Happy-dom's WheelEvent constructor drops modifier-key and pointer init fields; force them.
  for (const k of ["ctrlKey", "metaKey", "shiftKey"] as const) {
    if (init[k]) {
      Object.defineProperty(e, k, { value: true });
    }
  }
  for (const k of ["clientX", "clientY"] as const) {
    if (init[k] !== undefined) {
      Object.defineProperty(e, k, { value: init[k] });
    }
  }
  target.dispatchEvent(e);
  return e;
}

/**
 * A scroll container as the DOM reports one. Happy-dom performs no layout, so `scrollHeight` and
 * `clientHeight` are stubs — which is exactly what the wheel guard reads before it asks for a
 * computed `overflow`.
 */
function scrollBox(
  size: { scrollHeight: number; clientHeight: number; scrollTop: number },
  part?: string,
): HTMLElement {
  const el = document.createElement("div");
  if (part) {
    el.setAttribute("part", part);
  }
  el.style.overflowY = "auto";
  Object.defineProperty(el, "scrollHeight", { value: size.scrollHeight });
  Object.defineProperty(el, "clientHeight", { value: size.clientHeight });
  el.scrollTop = size.scrollTop;
  return el;
}

/** The stage's page scroller, by the `part` the stage document draws it with. */
function editScroller(size?: { scrollHeight: number; clientHeight: number }): HTMLElement {
  return scrollBox(
    { clientHeight: size?.clientHeight ?? 0, scrollHeight: size?.scrollHeight ?? 0, scrollTop: 0 },
    "edit-canvas",
  );
}

/** Focus a text control so the context reports a live caret, as the old target test did. */
function focusTextField(tag = "input"): HTMLElement {
  const el = document.createElement(tag);
  el.setAttribute("tabindex", "0");
  document.body.append(el);
  el.focus();
  return el;
}

/**
 * A kit field as the DOM actually holds one: a host with the native control inside it.
 *
 * The Spectrum spelling was `focusTextField("sp-textfield")` — one element, because the `<input>`
 * was in a shadow root and focus retargeted onto the host. No kit element declares `$shadow`
 * (`ui.md` §3.2), so this is two nodes and the inner one is what takes focus; `TEXT_ENTRY` in
 * `commands/live-context.ts` reads the control, not the wrapper.
 */
function focusKitField(): HTMLElement {
  const field = document.createElement("jx-textfield");
  const input = document.createElement("input");
  field.append(input);
  document.body.append(field);
  input.focus();
  return input;
}

/** The open document's children, which `freshDoc` seeds as a plain array. */
function documentChildren(): (JxMutableNode | string)[] {
  const { children } = activeTab.value!.doc.document;
  if (!Array.isArray(children)) {
    throw new TypeError("the document's children are not a plain array");
  }
  return children;
}

function childCount(): number {
  return documentChildren().length;
}

/** A canvas panel as the Edit zoom reads one: its `canvas`, its `viewport` and its `_width`. */
function editZoomPanel(canvas: HTMLElement, viewport: HTMLElement): CanvasPanel {
  /* SAFETY: `applyEditZoom`, which the resize listener and the ctrl+wheel path both reach, reads a
     panel's `canvas`, `viewport` and `_width` and nothing else, so the members this stand-in omits
     are never touched. */
  return { _width: null, canvas, viewport } as CanvasPanel;
}

// ─── Wheel handler ────────────────────────────────────────────────────────────

describe("wheel handler", () => {
  test("ctrl+wheel zooms toward the cursor, measured from the wrap's drawn box", () => {
    const stage = surfaceForPane("primary");
    const wrap = stage.panzoomWrap ?? document.createElement("div");
    stage.panzoomWrap = wrap;
    stage.panX = 40;
    stage.panY = 10;
    /* The wrap's LAYOUT origin is (100, 50) inside the stage (it centres itself with
       `margin-block: auto`), so its drawn box starts at layout + pan. The old arithmetic measured
       the cursor from the stage and drifted by exactly that offset. */
    stubRect(wrap, { height: 400, left: 140, top: 60, width: 600 });
    const e = wheel(wrapEl(), { clientX: 240, clientY: 160, ctrlKey: true, deltaY: -100 });
    expect(e.defaultPrevented).toBe(true);
    // OldZoom 1, delta = 0.5 → newZoom 1.5
    expect(activeTab.value!.session.ui.zoom).toBeCloseTo(1.5);
    // The content point 100 px into the box is 150 px in after the zoom; the pan takes the 50 back.
    expect(stage.panX).toBeCloseTo(-10);
    expect(stage.panY).toBeCloseTo(-40);
    expect(wrap.style.transform).toContain("scale(1.5)");
  });

  test("ctrl+wheel clamps zoom to max 5", () => {
    activeTab.value!.session.ui.zoom = 4.9;
    wheel(wrapEl(), { ctrlKey: true, deltaY: -10_000 });
    expect(activeTab.value!.session.ui.zoom).toBe(5);
  });

  test("ctrl+wheel clamps zoom to min 0.05", () => {
    activeTab.value!.session.ui.zoom = 0.06;
    wheel(wrapEl(), { ctrlKey: true, deltaY: 10_000 });
    expect(activeTab.value!.session.ui.zoom).toBe(0.05);
  });

  test("plain wheel pans both axes", () => {
    wheel(wrapEl(), { deltaX: 10, deltaY: 20 });
    expect(setPan).toHaveBeenCalledWith(-10, -20);
  });

  test("shift+wheel pans horizontally", () => {
    wheel(wrapEl(), { deltaY: 30, shiftKey: true });
    expect(setPan).toHaveBeenCalledWith(-30, 0);
  });

  test("edit mode without an edit-canvas scroller lets native scrolling happen", () => {
    canvasMode = "edit";
    const e = wheel(wrapEl(), { deltaY: 20 });
    expect(e.defaultPrevented).toBe(false);
    expect(setPan).not.toHaveBeenCalled();
  });

  test("edit mode scrolls the stage's edit-canvas and prevents default", () => {
    canvasMode = "edit";
    const sc = document.createElement("div");
    sc.setAttribute("part", "edit-canvas");
    sc.scrollTop = 0;
    sc.scrollLeft = 0;
    wrapEl().append(sc);
    const e = wheel(wrapEl(), { deltaX: 0, deltaY: 50 });
    expect(sc.scrollTop).toBe(50);
    expect(e.defaultPrevented).toBe(true);
    expect(setPan).not.toHaveBeenCalled();
    sc.remove();
  });

  test("edit mode with no content-edit-canvas does not throw", () => {
    canvasMode = "edit";
    expect(() => wheel(wrapEl(), { deltaY: 50 })).not.toThrow();
  });

  /* A box standing in the same stage cell as the page's scroller that scrolls ITSELF keeps its own
     wheel: forwarding it to the page would cancel the box's native scroll, and the page would move
     underneath it instead. The guard reads whether the box can scroll, not which part it is. */
  test("a wheel over a self-scrolling box beside the page's scroller is left to the box", () => {
    canvasMode = "edit";
    const sc = editScroller();
    const band = scrollBox({ clientHeight: 400, scrollHeight: 900, scrollTop: 0 });
    const field = document.createElement("input");
    band.append(field);
    wrapEl().append(band, sc);
    const e = wheel(field, { deltaY: 120 });
    expect(e.defaultPrevented).toBe(false);
    expect(sc.scrollTop).toBe(0);
    band.remove();
    sc.remove();
  });

  /* …and only while it has room. At the end of its range the box answers nothing, so the page takes
     the wheel — which is the chaining the browser would do, and the reason the stage keeps claiming
     the event at all (native chaining out of the scroller reaches the shell). */
  test("a box at the end of its range hands the wheel back to the page", () => {
    canvasMode = "edit";
    const sc = editScroller();
    const band = scrollBox({ clientHeight: 400, scrollHeight: 900, scrollTop: 500 });
    const field = document.createElement("input");
    band.append(field);
    wrapEl().append(band, sc);
    const e = wheel(field, { deltaY: 120 });
    expect(e.defaultPrevented).toBe(true);
    expect(sc.scrollTop).toBe(120);
    // Back UP is still the box's, from the same position.
    sc.scrollTop = 0;
    const up = wheel(field, { deltaY: -120 });
    expect(up.defaultPrevented).toBe(false);
    expect(sc.scrollTop).toBe(0);
    band.remove();
    sc.remove();
  });

  /* Both axes, because a trackpad sends either: a sideways swipe over a box that scrolls sideways is
     that box's, and the page's own scroller clips horizontally anyway. */
  test("a sideways swipe over a horizontally scrolling box inside the stage is left alone", () => {
    canvasMode = "edit";
    const sc = editScroller();
    const strip = document.createElement("div");
    strip.style.overflowX = "auto";
    Object.defineProperty(strip, "scrollWidth", { value: 900 });
    Object.defineProperty(strip, "clientWidth", { value: 400 });
    strip.scrollLeft = 0;
    wrapEl().append(strip, sc);
    const e = wheel(strip, { deltaX: 60, deltaY: 0 });
    expect(e.defaultPrevented).toBe(false);
    expect(sc.scrollLeft).toBe(0);
    strip.remove();
    sc.remove();
  });

  /* The page's own scroller is NOT a box that claims the wheel: it is the box the stage scrolls, so
     a wheel over the page content stays forwarded. Left to the browser it would scroll natively and
     then chain out of the cell into the shell at the end of the page. */
  test("a wheel over the page's own scroller is still forwarded to it", () => {
    canvasMode = "edit";
    const sc = editScroller({ clientHeight: 600, scrollHeight: 2000 });
    const page = document.createElement("div");
    sc.append(page);
    wrapEl().append(sc);
    const e = wheel(page, { deltaY: 80 });
    expect(e.defaultPrevented).toBe(true);
    expect(sc.scrollTop).toBe(80);
    sc.remove();
  });

  /* The grid could not be wheel-scrolled at all: the pan branch preventDefaulted over a Tabulator
     viewport that owns its own virtual scroller. Only the Library's mode string was exempt (the
     scope is `grid`, §13.3); the Content home is its successor, and a scrolling list like it.

     `entry` is the same defect over the PANE FORM: the Entry editor scrolls its fields, so a wheel
     over it was preventDefaulted for a panzoom wrap the mode never mounts — the scrollbar could be
     dragged, and the wheel did nothing. `tokens`, the Styles workspace's Variables view, is the
     same defect a third time: a scrollbar the wheel never moved. */
  test.each(["grid", "content-home", "entry", "tokens"])(
    "%s mode lets the surface scroll itself",
    (mode) => {
      canvasMode = mode;
      const e = wheel(wrapEl(), { deltaY: 20 });
      expect(e.defaultPrevented).toBe(false);
      expect(setPan).not.toHaveBeenCalled();
    },
  );

  /* The OTHER half of the same gesture. Ctrl/⌘+wheel is page zoom to the browser — and a trackpad
     pinch arrives as exactly this event — so a stage with no zoom of its own must block it like the
     rest of the app's chrome, or a pinch over a form scales the whole of Studio. Blocked is not
     panned: neither the stage offsets nor the tab's zoom may move. */
  test.each(["grid", "content-home", "entry", "tokens"])(
    "%s mode blocks ctrl+wheel browser zoom without panning or zooming",
    (mode) => {
      canvasMode = mode;
      const before = activeTab.value!.session.ui.zoom;
      const e = wheel(wrapEl(), { ctrlKey: true, deltaY: -100 });
      expect(e.defaultPrevented).toBe(true);
      expect(setPan).not.toHaveBeenCalled();
      expect(applyTransform).not.toHaveBeenCalled();
      expect(activeTab.value!.session.ui.zoom).toBe(before);
    },
  );

  /* The wheel reaches the stage from a DESCENDANT — a field nested inside the entry form — so the
     exemption has to survive the bubble, not just a dispatch on the wrap itself. */
  test("a wheel over a scroller inside a self-scrolling pane is left alone", () => {
    canvasMode = "entry";
    const form = document.createElement("div");
    const field = document.createElement("textarea");
    form.append(field);
    wrapEl().append(form);
    const e = wheel(field, { deltaY: 20 });
    expect(e.defaultPrevented).toBe(false);
    expect(setPan).not.toHaveBeenCalled();
    form.remove();
  });

  test("ctrl+wheel outside canvas is blocked (browser zoom prevention)", () => {
    const e = wheel(document.body, { ctrlKey: true, deltaY: 10 });
    expect(e.defaultPrevented).toBe(true);
  });

  test("plain wheel outside canvas is not blocked", () => {
    const e = wheel(document.body, { deltaY: 10 });
    expect(e.defaultPrevented).toBe(false);
  });

  /* The document-level guard exempts anything inside a stage, and that exemption is now invisible
     from the outside: a stage either answers ctrl+wheel with a zoom of its own or blocks it, so the
     event is prevented either way. What the exemption still decides is WHICH answer — this asserts
     the self-scrolling one, over a DESCENDANT, since that is where the gesture actually lands.
     (It used to assert `defaultPrevented === false` here, which was the browser-zoom hole.) */
  test("ctrl+wheel over a descendant of a self-scrolling stage is blocked, not zoomed", () => {
    canvasMode = "content-home";
    const child = document.createElement("div");
    wrapEl().append(child);
    const e = wheel(child, { ctrlKey: true, deltaY: 10 });
    expect(e.defaultPrevented).toBe(true);
    expect(activeTab.value!.session.ui.zoom).toBe(1);
    child.remove();
  });

  test("ctrl+wheel in edit mode drives the content zoom, not pan or scroll", () => {
    canvasMode = "edit";
    const e = wheel(wrapEl(), { ctrlKey: true, deltaY: -100 });
    expect(e.defaultPrevented).toBe(true);
    // Delta = 0.5 → editZoom 1 * 1.5
    expect(activeTab.value!.session.ui.editZoom).toBeCloseTo(1.5);
    expect(activeTab.value!.session.ui.zoom).toBe(1);
    expect(setPan).not.toHaveBeenCalled();
  });

  test("ctrl+wheel clamps editZoom to its range", () => {
    canvasMode = "edit";
    wheel(wrapEl(), { ctrlKey: true, deltaY: -10_000 });
    expect(activeTab.value!.session.ui.editZoom).toBe(3);
    wheel(wrapEl(), { ctrlKey: true, deltaY: 10_000 });
    expect(activeTab.value!.session.ui.editZoom).toBe(0.25);
  });
});

// ─── Middle-mouse panning ─────────────────────────────────────────────────────

describe("a column beside the boards", () => {
  /** Review changes' list column: a box the stage draws beside its boards, which scrolls itself. */
  function aside(): HTMLElement {
    const column = document.createElement("div");
    column.dataset.stageAside = "";
    const row = document.createElement("span");
    column.append(row);
    wrapEl().append(column);
    return row;
  }

  test("its wheel is its own: no pan, and its native scroll is left alone", () => {
    const e = wheel(aside(), { deltaY: 40 });
    expect(e.defaultPrevented).toBe(false);
    expect(setPan).not.toHaveBeenCalled();
  });

  test("ctrl+wheel over it zooms neither the boards nor Studio", () => {
    const e = wheel(aside(), { ctrlKey: true, deltaY: -100 });
    expect(e.defaultPrevented).toBe(true);
    expect(activeTab.value!.session.ui.zoom).toBe(1);
  });

  test("a middle-button drag from it is not a pan", () => {
    const e = new PointerEvent("pointerdown", { bubbles: true, button: 1, cancelable: true });
    aside().dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("middle-mouse panning", () => {
  let panzoom: HTMLElement;
  beforeEach(() => {
    panzoom = document.createElement("div");
    wrapEl().append(panzoom);
    surfaceForPane("primary").panzoomWrap = panzoom;
  });
  afterEach(() => {
    setPanHeld(false);
    // The click that follows a drag consumes the pan's mark; a test that never sent one does.
    wrapEl().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    activeTab.value!.session.selection = [];
    surfaceForPane("primary").panzoomWrap = null;
    panzoom.remove();
  });

  function pointer(type: string, init: PointerEventInit = {}, target: EventTarget = wrapEl()) {
    const e = new PointerEvent(type, { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  }

  test("middle button drag pans the canvas", () => {
    const down = pointer("pointerdown", { button: 1, clientX: 10, clientY: 10, pointerId: 1 });
    expect(down.defaultPrevented).toBe(true);

    pointer("pointermove", { clientX: 15, clientY: 30, pointerId: 1 });
    expect(setPan).toHaveBeenCalledWith(5, 20);
    expect(applyTransform).toHaveBeenCalled();

    pointer("pointerup", { pointerId: 1 });
    setPan.mockClear();
    pointer("pointermove", { clientX: 99, clientY: 99, pointerId: 1 });
    expect(setPan).not.toHaveBeenCalled();
  });

  test("left button does not pan", () => {
    const down = pointer("pointerdown", { button: 0, pointerId: 2 });
    expect(down.defaultPrevented).toBe(false);
    pointer("pointermove", { clientX: 5, clientY: 5, pointerId: 2 });
    expect(setPan).not.toHaveBeenCalled();
  });

  test("edit mode disables panning", () => {
    canvasMode = "edit";
    surfaceForPane("primary").panzoomWrap = null;
    const down = pointer("pointerdown", { button: 1, pointerId: 3 });
    expect(down.defaultPrevented).toBe(false);
  });

  test("preview scrolls its own frame rather than panning", () => {
    canvasMode = "preview";
    surfaceForPane("primary").panzoomWrap = null;
    const down = pointer("pointerdown", { button: 1, pointerId: 4 });
    expect(down.defaultPrevented).toBe(false);
  });

  test("neither button pans a stage with no pan/zoom surface", () => {
    surfaceForPane("primary").panzoomWrap = null;
    pressDoc(" ");
    for (const button of [0, 1]) {
      const down = pointer("pointerdown", { button, pointerId: 5 });
      expect(down.defaultPrevented).toBe(false);
      pointer("pointermove", { clientX: 5, clientY: 5, pointerId: 5 });
    }
    expect(setPan).not.toHaveBeenCalled();
  });

  test("a press in a column beside the boards does not pan", () => {
    const aside = document.createElement("div");
    aside.dataset.stageAside = "";
    wrapEl().append(aside);
    const down = pointer("pointerdown", { button: 1, pointerId: 6 }, aside);
    expect(down.defaultPrevented).toBe(false);
    aside.remove();
  });

  test("Space with nothing focused arms every pan/zoom stage, and its release disarms", () => {
    const down = pressDoc(" ");
    expect(down.defaultPrevented).toBe(true);
    expect(wrapEl().dataset.jxPanArmed).toBe("");
    document.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: " " }));
    expect(wrapEl().dataset.jxPanArmed).toBeUndefined();
    // Another key's release leaves the arm alone.
    pressDoc(" ");
    document.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "a" }));
    expect(wrapEl().dataset.jxPanArmed).toBe("");
  });

  test("a left-button drag pans while Space is held, as the middle button does", () => {
    pressDoc(" ");
    const down = pointer("pointerdown", { button: 0, clientX: 10, clientY: 10, pointerId: 7 });
    expect(down.defaultPrevented).toBe(true);
    pointer("pointermove", { clientX: 15, clientY: 30, pointerId: 7 });
    expect(setPan).toHaveBeenCalledWith(5, 20);
  });

  test("a pan drag marks the stage as panning until pointerup, and pointercancel ends it too", () => {
    for (const end of ["pointerup", "pointercancel"]) {
      pointer("pointerdown", { button: 1, pointerId: 8 });
      expect(wrapEl().dataset.jxPanning).toBe("");
      pointer(end, { pointerId: 8 });
      expect(wrapEl().dataset.jxPanning).toBeUndefined();
    }
  });

  test("the click that ends a Space pan does not deselect, and does not reach an insertion button", () => {
    const tab = activeTab.value!;
    tab.session.selection = [["children", 0]];
    const button = document.createElement("button");
    button.style.pointerEvents = "auto";
    panzoom.append(button);
    const clicked = mock(() => {});
    button.addEventListener("click", clicked);
    pressDoc(" ");
    pointer("pointerdown", { button: 0, clientX: 1, clientY: 1, pointerId: 9 }, button);
    pointer("pointerup", { pointerId: 9 });
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(clicked).not.toHaveBeenCalled();
    // A click on the stage itself, which both click listeners see, deselects nothing either.
    pointer("pointerdown", { button: 0, clientX: 1, clientY: 1, pointerId: 10 });
    pointer("pointerup", { pointerId: 10 });
    wrapEl().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(tab.session.selection).toEqual([["children", 0]]);
    // The next ordinary click deselects again.
    wrapEl().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(tab.session.selection).toEqual([]);
  });

  test("a live caret keeps Space for typing", () => {
    caretActive = true;
    const down = pressDoc(" ");
    expect(down.defaultPrevented).toBe(false);
    expect(wrapEl().dataset.jxPanArmed).toBeUndefined();
  });

  test("a focused button keeps Space", () => {
    const btn = document.createElement("button");
    document.body.append(btn);
    const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: " " });
    btn.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(wrapEl().dataset.jxPanArmed).toBeUndefined();
    btn.remove();
  });

  test("window blur disarms", () => {
    pressDoc(" ");
    window.dispatchEvent(new Event("blur"));
    expect(wrapEl().dataset.jxPanArmed).toBeUndefined();
  });
});

// ─── Resize listener ──────────────────────────────────────────────────────────

test("window resize re-applies the edit zoom from the live column width", () => {
  canvasMode = "edit";
  activeTab.value!.session.ui.editZoom = 2;
  const sc = document.createElement("div");
  sc.setAttribute("part", "edit-canvas");
  const column = document.createElement("div");
  column.setAttribute("part", "edit-column");
  const viewport = document.createElement("div");
  const canvas = document.createElement("div");
  const iframe = document.createElement("iframe");
  canvas.append(iframe);
  viewport.append(canvas);
  column.append(viewport);
  sc.append(column);
  wrapEl().append(sc);
  stubRect(column, { width: 600 });
  surface.panels.push(editZoomPanel(canvas, viewport));

  window.dispatchEvent(new Event("resize"));

  // LayoutWidth = 600 / 2; the counter-scale restores the 600px footprint.
  expect(canvas.style.transform).toBe("scale(2)");
  expect(iframe.style.width).toBe("300px");
  sc.remove();
});

test("ctrl+wheel in edit mode keeps the content line under the cursor", async () => {
  canvasMode = "edit";
  activeTab.value!.session.ui.editZoom = 1;
  const sc = document.createElement("div");
  sc.setAttribute("part", "edit-canvas");
  const column = document.createElement("div");
  column.setAttribute("part", "edit-column");
  const viewport = document.createElement("div");
  const canvas = document.createElement("div");
  const iframe = document.createElement("iframe");
  canvas.append(iframe);
  viewport.append(canvas);
  column.append(viewport);
  sc.append(column);
  wrapEl().append(sc);
  stubRect(column, { width: 600 });
  stubRect(canvas, { height: 2000, top: 100 });
  surface.panels.push(editZoomPanel(canvas, viewport));

  // The cursor is 200 layout px into the canvas; at 1.5× that line draws 300 px in, so the
  // Scroller takes the 100 px back.
  wheel(wrapEl(), { clientY: 300, ctrlKey: true, deltaY: -100 });
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
  expect(activeTab.value!.session.ui.editZoom).toBeCloseTo(1.5);
  expect(sc.scrollTop).toBeCloseTo(100);
  sc.remove();
});

test("an Edit zoom re-measures the hovered element after the reflow and scrolls it back", async () => {
  canvasMode = "edit";
  activeTab.value!.session.ui.editZoom = 1;
  const sc = document.createElement("div");
  sc.setAttribute("part", "edit-canvas");
  const column = document.createElement("div");
  column.setAttribute("part", "edit-column");
  const viewport = document.createElement("div");
  const canvas = document.createElement("div");
  canvas.append(document.createElement("iframe"));
  viewport.append(canvas);
  column.append(viewport);
  sc.append(column);
  wrapEl().append(sc);
  stubRect(column, { width: 600 });
  stubRect(canvas, { height: 2000, top: 100 });
  surface.panels.push(editZoomPanel(canvas, viewport));
  /* The reflow put the hovered heading 40 px lower than the arithmetic did, and scrolling moves it
     back up one for one — so a second measurement finds it home and moves nothing. */
  anchorUnderPointer = { settle: async () => 340 - (sc.scrollTop - 100), top: 300 };

  wheel(wrapEl(), { clientY: 300, ctrlKey: true, deltaY: -100 });
  await new Promise((resolve) => {
    setTimeout(resolve, 400);
  });
  // 100 from the arithmetic, then the 40 the measurement found.
  expect(sc.scrollTop).toBeCloseTo(140);
  anchorUnderPointer = null;
  sc.remove();
});

test("window resize outside edit mode leaves the canvas untouched", () => {
  canvasMode = "design";
  expect(() => window.dispatchEvent(new Event("resize"))).not.toThrow();
});

// ═════════════════════════════════════════════════════════════════════════════
// The old dispatch, chord by chord
// ═════════════════════════════════════════════════════════════════════════════
//
// Transcribed from `editor/shortcuts.ts` at 9872ba5c — the last commit before the port. Each case
// Names the branch it came from. Everything here must behave identically after the rewrite; the
// Deliberate exceptions live in their own block at the bottom of this file and nowhere else.

describe("the old dispatch — twelve modifier chords", () => {
  test('⌘S saves (`case "s"`)', () => {
    activeTab.value!.doc.dirty = true;
    const e = pressDoc("s", { ctrlKey: true });
    expect(saveFile).toHaveBeenCalledTimes(1);
    // The chord is claimed, so the browser's own Save Page dialog never opens over the save.
    expect(e.defaultPrevented).toBe(true);
  });

  test("⌘S on a clean document saves nothing, and is still claimed from the browser", () => {
    activeTab.value!.doc.dirty = false;
    const e = pressDoc("s", { ctrlKey: true });
    expect(saveFile).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(true);
  });

  test("⌘S saves the field still being typed in, which would otherwise wait until it is left", () => {
    const field = document.createElement("input");
    document.body.append(field);
    const written: string[] = [];
    field.addEventListener("change", () => written.push(field.value));
    field.focus();
    field.value = "half typed";
    pressDoc("p", { ctrlKey: true });
    expect(written).toEqual([]);
    pressDoc("s", { ctrlKey: true });
    expect(written).toEqual(["half typed"]);
    field.remove();
  });

  test('⌘O opens a project (`case "o"`)', () => {
    pressDoc("o", { ctrlKey: true });
    expect(openProject).toHaveBeenCalledTimes(1);
    // One window and no picker that leaves it alone, so there is no choice to offer.
    expect(openProject).toHaveBeenCalledWith("thisWindow");
  });

  test('⌘P opens the palette (`case "p"`)', () => {
    pressDoc("p", { ctrlKey: true });
    expect(openQuickSearch).toHaveBeenCalledTimes(1);
    // ⌘P is the FILES palette; ⌘K and ⌘⇧P open the other two modes.
    expect(openQuickSearch).toHaveBeenCalledWith("files");
  });

  /* AWAITED, and every ⌘W below it too. `requestClose` flushes the tab's Monaco buffers before it
     reads `dirty`, and `commitTabBuffers` is now unconditionally async — the union it used to
     return existed to spare a clean tab one microtask, which no author can perceive and which cost
     every caller a three-line `if (committing) await committing;` dance. `flush()` is one turn of
     the same pump these tests already use for the dialog. */
  test('⌘W closes a clean tab when several are open (`case "w"`)', async () => {
    openTab({ document: { tagName: "div" }, id: "second-tab" });
    expect(workspace.activeTabId).toBe("second-tab");
    pressDoc("w", { ctrlKey: true });
    await flush();
    expect(workspace.tabOrder).toEqual(["test-tab"]);
  });

  test("⌘W on a dirty tab prompts the tab strip's own three-way dialog, then closes", async () => {
    const tab = openTab({
      document: { tagName: "div" },
      documentPath: "/project/dirty.json",
      id: "dirty-tab",
    });
    tab.doc.dirty = true;
    pressDoc("w", { ctrlKey: true });
    await flush();
    const dialog = topDialog()!;
    expect(dialog.getAttribute("headline")).toBe("Unsaved Changes");
    // ⌘W calls `requestClose` rather than re-implementing it, so it is the SAME dialog the × opens
    // — Save included. Copying the ×'s wording into this file is how the two drifted last time.
    expect(dialog.getAttribute("confirm-label")).toBe("Save");
    expect(dialog.getAttribute("secondary-label")).toBe("Close Without Saving");
    dialog.dispatchEvent(new Event("secondary"));
    await flush();
    expect(workspace.tabOrder).toEqual(["test-tab"]);
  });

  test("⌘W on a dirty tab keeps it open on cancel", async () => {
    const tab = openTab({ document: { tagName: "div" }, id: "dirty-tab" });
    tab.doc.dirty = true;
    pressDoc("w", { ctrlKey: true });
    await flush();
    topDialog()!.dispatchEvent(new Event("cancel"));
    await flush();
    expect(workspace.tabOrder).toEqual(["test-tab", "dirty-tab"]);
  });

  test('⌘Z undoes and ⌘⇧Z redoes, uppercase key included (`case "z"` / `case "Z"`)', () => {
    activeTab.value!.session.selection = [["children", 0]];
    pressDoc("d", { ctrlKey: true });
    expect(childCount()).toBe(4);
    pressDoc("z", { ctrlKey: true });
    expect(childCount()).toBe(3);
    // Real browsers report key "Z" (uppercase) while Shift is held.
    pressDoc("Z", { ctrlKey: true, shiftKey: true });
    expect(childCount()).toBe(4);
  });

  test("⌘Z with a caret on the canvas undoes what the caret had typed, not the step before it", async () => {
    const tab = activeTab.value!;
    tab.session.selection = [["children", 0]];
    pressDoc("d", { ctrlKey: true });
    expect(childCount()).toBe(4);
    /* Typing the idle tick has not committed yet: it reaches the document when the canvas is
       flushed, as its own history step. */
    caretOnCanvas = true;
    const flushed: (string | null)[] = [];
    onCanvasFlush = (tabId) => {
      flushed.push(tabId);
      transactDoc(tab, (t) => {
        mutateUpdateProperty(t, ["children", 0], "textContent", "typed");
      });
    };
    try {
      pressDoc("z", { ctrlKey: true });
      // Nothing is undone until the canvas has answered.
      expect(childCount()).toBe(4);
      await flush();
      expect(flushed).toEqual([tab.id]);
      // The typing is the step that was taken back; the duplicate before it still stands.
      expect(childCount()).toBe(4);
      expect(getNodeAtPath(tab.doc.document, ["children", 0])?.textContent).not.toBe("typed");
      expect(canRedo(tab)).toBe(true);
      // Redo waits on the canvas the same way.
      onCanvasFlush = (tabId) => {
        flushed.push(tabId);
      };
      pressDoc("Z", { ctrlKey: true, shiftKey: true });
      await flush();
      expect(flushed).toEqual([tab.id, tab.id]);
      expect(getNodeAtPath(tab.doc.document, ["children", 0])?.textContent).toBe("typed");
    } finally {
      caretOnCanvas = false;
      onCanvasFlush = () => {};
    }
  });

  test('⌘D duplicates the selection (`case "d"`)', () => {
    activeTab.value!.session.selection = [["children", 0]];
    pressDoc("d", { ctrlKey: true });
    expect(childCount()).toBe(4);
  });

  test("⌘D without a selection does nothing and is not swallowed", () => {
    const e = pressDoc("d", { ctrlKey: true });
    expect(childCount()).toBe(3);
    expect(e.defaultPrevented).toBe(false);
  });

  test.each([
    ["c", () => copyNode],
    ["x", () => cutNode],
    ["v", () => pasteNode],
  ])('⌘%s reaches the clipboard action (`case "c"/"x"/"v"`)', (key, handler) => {
    activeTab.value!.session.selection = [["children", 0]];
    const e = pressDoc(key, { ctrlKey: true });
    expect(handler()).toHaveBeenCalledTimes(1);
    // Claimed, so the browser does not also copy, cut or paste the page's own text selection.
    expect(e.defaultPrevented).toBe(true);
  });

  /* ⌘0 is `pane.focusPrimary` now, pairing with `pane.focusSecondary`'s ⌘⌥0 — the re-bind
     `workspace/workspace.ts` deferred to the pane work by name. `canvas.zoomReset` keeps the verb
     and its controls in the status bar's zoom field; what it gives up is a chord that was the second
     way to reach a control already on screen, while focusing a pane had no way at all. */
  test("⌘0 no longer resets the zoom — the chord belongs to the pane", () => {
    activeTab.value!.session.ui.zoom = 2.5;
    pressDoc("0", { ctrlKey: true });
    expect(activeTab.value!.session.ui.zoom).toBe(2.5);
    expect(registry.get("canvas.zoomReset")?.keybinding).toBeUndefined();
    // The pane verbs live beside the pane model, in a registry this fixture does not compose —
    // Their records are the source of truth for the chord either way.
    expect(
      paneCommands({ openFile: () => {}, openFileInPane: () => {} }).find(
        (c) => c.id === "pane.focusPrimary",
      )?.keybinding,
    ).toBe("mod+0");
  });

  test("Reset Zoom still works as a verb, from the status bar's zoom field and the palette", async () => {
    const { getFit, hasDeclaredFit, resetFits } = await import("../src/canvas/canvas-utils");
    resetFits();
    activeTab.value!.session.ui.zoom = 2.5;
    expect(hasDeclaredFit()).toBe(false);
    void registry.run("canvas.zoomReset");
    /* The stage's own reset (`resetZoom`), which the zoom field's 100% button used to call directly:
       it declares 100% as the document's fit so the Fit select reads "Actual size", and it recentres
       (the old verb pinned the pan at 16,16 and left the declared fit behind). With no panzoom
       wrapper mounted in this fixture only the declaration is observable. */
    expect(getFit()).toBe(1);
    expect(setPan).not.toHaveBeenCalled();
  });

  test("the zoom verbs declare the palette alone: the status bar's zoom field is not a placement", () => {
    for (const id of ["canvas.zoomIn", "canvas.zoomOut", "canvas.zoomReset"]) {
      expect(registry.get(id)?.menus, id).toEqual(["palette"]);
    }
  });

  test('⌘= zooms in and ⌘- zooms out (`case "="` / `case "-"`)', () => {
    pressDoc("=", { ctrlKey: true });
    expect(activeTab.value!.session.ui.zoom).toBeCloseTo(1.2);
    pressDoc("-", { ctrlKey: true });
    expect(activeTab.value!.session.ui.zoom).toBeCloseTo(1);
  });

  test('⌘+ is the same verb as ⌘=, with or without Shift (`case "+"`)', () => {
    pressDoc("+", { ctrlKey: true });
    expect(activeTab.value!.session.ui.zoom).toBeCloseTo(1.2);
    pressDoc("+", { ctrlKey: true, shiftKey: true });
    expect(activeTab.value!.session.ui.zoom).toBeCloseTo(1.44);
  });

  test("the zoom chords drive the CONTENT zoom in edit mode", () => {
    canvasMode = "edit";
    const tab = activeTab.value!;
    tab.session.ui.zoom = 2;
    pressDoc("=", { ctrlKey: true });
    expect(tab.session.ui.editZoom).toBeCloseTo(1.2);
    pressDoc("-", { ctrlKey: true });
    expect(tab.session.ui.editZoom).toBeCloseTo(1);
    tab.session.ui.editZoom = 2.4;
    // ⌘0 is the pane's now; Reset Zoom keeps the verb, and in Edit it is the CONTENT zoom it resets.
    void registry.run("canvas.zoomReset");
    expect(tab.session.ui.editZoom).toBe(1);
    // The design-mode zoom and pan are untouched by edit-mode zoom shortcuts.
    expect(tab.session.ui.zoom).toBe(2);
    expect(setPan).not.toHaveBeenCalled();
  });

  test("an unclaimed modifier chord falls through to the browser (`default: break`)", () => {
    const e = pressDoc("q", { ctrlKey: true });
    expect(saveFile).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("the old dispatch — seven bare keys", () => {
  test.each(["Delete", "Backspace"])("%s removes the selected node", (key) => {
    activeTab.value!.session.selection = [["children", 0]];
    pressDoc(key);
    const children = documentChildren();
    expect(children.length).toBe(2);
    // The first paragraph is gone, so the `<div>` that followed it is first now.
    expect(children[0]).toEqual({
      children: [{ tagName: "span", textContent: "inner" }],
      tagName: "div",
    });
  });

  test("Delete on a multi-selection removes every selected node in ONE undo step", () => {
    const tab = activeTab.value!;
    const before = tab.history.index;
    tab.session.selection = [
      ["children", 0],
      ["children", 2],
    ];
    pressDoc("Delete");
    expect(childCount()).toBe(1);
    expect(tab.history.index).toBe(before + 1);
  });

  test("a batch containing the document element is refused whole, not partly performed", () => {
    // `ctx.selection.isRoot` is the BATCH's gate — "any selected path is the document element" —
    // Because silently deleting a subset of what the author selected is worse than refusing.
    const tab = activeTab.value!;
    tab.session.selection = [[], ["children", 0]];
    pressDoc("Delete");
    expect(childCount()).toBe(3);
  });

  test("⌘D on a multi-selection duplicates every selected node in ONE undo step", () => {
    const tab = activeTab.value!;
    const before = tab.history.index;
    tab.session.selection = [
      ["children", 0],
      ["children", 2],
    ];
    pressDoc("d", { ctrlKey: true });
    expect(childCount()).toBe(5);
    expect(tab.history.index).toBe(before + 1);
  });

  test("Backspace on the document element does nothing (`selection.length >= 2`)", () => {
    activeTab.value!.session.selection = [[]];
    pressDoc("Backspace");
    expect(childCount()).toBe(3);
  });

  test("an Enter something already answered, like a dialog's confirm, inserts nothing", () => {
    const tab = activeTab.value!;
    tab.session.selection = [["children", 0]];
    const field = document.createElement("div");
    field.addEventListener("keydown", (e) => e.preventDefault());
    document.body.append(field);
    field.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }),
    );
    field.remove();
    expect(documentChildren().length).toBe(3);
  });

  test("Enter inserts a paragraph after the selection and selects it", () => {
    const tab = activeTab.value!;
    tab.session.selection = [["children", 0]];
    pressDoc("Enter");
    const children = documentChildren();
    expect(children.length).toBe(4);
    expect(children[1]).toEqual({ tagName: "p", textContent: "" });
    // The new node is selected; the iframe canvas re-enters inline edit for it via its own posted
    // EnterEdit flow (no parent-side enterEditOnPath callback anymore).
    expect(tab.session.selection).toEqual([["children", 1]]);
  });

  test("ArrowDown moves to the next sibling and ArrowUp back", () => {
    activeTab.value!.session.selection = [["children", 0]];
    pressDoc("ArrowDown");
    expect(activeTab.value!.session.selection).toEqual([["children", 1]]);
    pressDoc("ArrowUp");
    expect(activeTab.value!.session.selection).toEqual([["children", 0]]);
  });

  test("ArrowUp at the first sibling stays put", () => {
    activeTab.value!.session.selection = [["children", 0]];
    pressDoc("ArrowUp");
    expect(activeTab.value!.session.selection).toEqual([["children", 0]]);
  });

  test("ArrowDown without a selection selects the document element", () => {
    activeTab.value!.session.selection = [];
    pressDoc("ArrowDown");
    expect(activeTab.value!.session.selection).toEqual([[]]);
  });

  test("ArrowDown with the document element selected is a no-op", () => {
    activeTab.value!.session.selection = [[]];
    pressDoc("ArrowDown");
    expect(activeTab.value!.session.selection).toEqual([[]]);
  });

  test("ArrowLeft selects the parent element", () => {
    activeTab.value!.session.selection = [["children", 1, "children", 0]];
    pressDoc("ArrowLeft");
    expect(activeTab.value!.session.selection).toEqual([["children", 1]]);
  });

  test("ArrowRight descends into the first child", () => {
    activeTab.value!.session.selection = [["children", 1]];
    pressDoc("ArrowRight");
    expect(activeTab.value!.session.selection).toEqual([["children", 1, "children", 0]]);
  });

  test("ArrowRight on a childless node stays put", () => {
    activeTab.value!.session.selection = [["children", 0]];
    pressDoc("ArrowRight");
    expect(activeTab.value!.session.selection).toEqual([["children", 0]]);
  });

  test("an unhandled plain key falls through", () => {
    activeTab.value!.session.selection = [["children", 0]];
    const e = pressDoc("a");
    expect(activeTab.value!.session.selection).toEqual([["children", 0]]);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("the old dispatch — the three blanket guards", () => {
  /* Guard 1: `if (isModalOpen()) return`. Now the `palette`-only scope stack. */
  /**
   * The fixture is the DOM a dialog surface actually leaves in the layer.
   *
   * It was `<sp-dialog-wrapper open>`, which `ui/layers.ts`'s `UNDERLAID` still named after the
   * last Spectrum dialog went, on the argument that answering for a tag nobody renders costs
   * nothing. With the registry unregistered that tag is an `HTMLUnknownElement`: it paints no
   * scrim, so matching it would stand every chord down under a surface that blocks nothing. The
   * shape here is `surfaces/dialog.json`'s — a `jx-dialog` mirroring `open` onto `data-open`, with
   * the native `<dialog>` it opens modally inside it.
   */
  test("every chord stands down while a modal surface is up", () => {
    const slot = document.createElement("div");
    slot.innerHTML = "<jx-dialog data-open><dialog open></dialog></jx-dialog>";
    document.querySelector("#layer-dialog")!.append(slot);
    activeTab.value!.session.selection = [["children", 0]];

    pressDoc("p", { ctrlKey: true });
    activeTab.value!.doc.dirty = true;
    pressDoc("s", { ctrlKey: true });
    const del = pressDoc("Delete");
    expect(openQuickSearch).not.toHaveBeenCalled();
    expect(saveFile).not.toHaveBeenCalled();
    expect(childCount()).toBe(3);
    // Not swallowed either: the dialog's own layer handles what it wants.
    expect(del.defaultPrevented).toBe(false);

    slot.remove();
    pressDoc("p", { ctrlKey: true });
    expect(openQuickSearch).toHaveBeenCalledTimes(1);
  });

  /**
   * The other half of `UNDERLAID`, on its own — the native element is what actually blocks.
   *
   * `jx-dialog[data-open]` is the host this package mounts; `dialog[open]` is the substrate, and it
   * is what makes the rule "whatever blocks the mouse blocks the keyboard" true rather than a
   * convention about one wrapper. A surface that opens a bare `<dialog>` in a layer — no kit host
   * around it — must stand the chords down too, and nothing else in this file would notice if it
   * stopped.
   */
  test("a bare modal dialog in the layer stands them down as well", () => {
    const bare = document.createElement("dialog");
    bare.setAttribute("open", "");
    document.querySelector("#layer-modal")!.append(bare);
    activeTab.value!.session.selection = [["children", 0]];

    pressDoc("p", { ctrlKey: true });
    expect(openQuickSearch).not.toHaveBeenCalled();

    bare.remove();
    pressDoc("p", { ctrlKey: true });
    expect(openQuickSearch).toHaveBeenCalledTimes(1);
    expect(openQuickSearch).toHaveBeenCalledWith("files");
  });

  /* Guard 2: the grid allow-list `["o","p","s","w","z","Z"]`. Now the `grid` scope stack, whose
     survivors are exactly the `global`-scoped commands — same six chords, derived not listed. */
  describe("the grid engine owns the canvas chords", () => {
    beforeEach(() => {
      canvasMode = "grid";
    });

    test.each([
      ["o", () => expect(openProject).toHaveBeenCalledTimes(1)],
      ["p", () => expect(openQuickSearch).toHaveBeenCalledTimes(1)],
      ["s", () => expect(saveFile).toHaveBeenCalledTimes(1)],
    ])("⌘%s still passes through", (key, assert) => {
      // Unsaved work, so the Save case has something to save.
      activeTab.value!.doc.dirty = true;
      const e = pressDoc(key, { ctrlKey: true });
      assert();
      // Passing through to the APP means claiming it from the browser, grid or not.
      expect(e.defaultPrevented).toBe(true);
    });

    test("⌘W still closes the document", async () => {
      openTab({ document: { tagName: "div" }, id: "second-tab" });
      pressDoc("w", { ctrlKey: true });
      await flush();
      expect(workspace.tabOrder).toEqual(["test-tab"]);
    });

    test.each(["c", "x", "v", "d", "0", "=", "-"])("⌘%s belongs to the grid", (key) => {
      activeTab.value!.session.selection = [["children", 0]];
      const e = pressDoc(key, { ctrlKey: true });
      expect(e.defaultPrevented).toBe(false);
      expect(copyNode).not.toHaveBeenCalled();
      expect(cutNode).not.toHaveBeenCalled();
      expect(pasteNode).not.toHaveBeenCalled();
      expect(childCount()).toBe(3);
      expect(activeTab.value!.session.ui.zoom).toBe(1);
    });

    test.each(["Delete", "Backspace", "Enter", "Escape", "ArrowUp", "ArrowDown"])(
      "%s drives the grid's own cell navigation, never the document",
      (key) => {
        activeTab.value!.session.selection = [["children", 0]];
        const e = pressDoc(key);
        expect(e.defaultPrevented).toBe(false);
        expect(childCount()).toBe(3);
        expect(activeTab.value!.session.selection).toEqual([["children", 0]]);
      },
    );
  });

  /* Guard 3: the caret / text-input early return. Now the `caret` scope stack, which drops
     `canvas` — the element-level verbs stay away from a sentence being typed, and ⌘S still saves
     because it flushes the canvas frames itself. */
  describe("a live caret owns the element chords", () => {
    test.each([
      ["a canvas caret", () => (caretActive = true)],
      ["a focused text field", () => focusTextField()],
      ["a focused jx-textfield", () => focusKitField()],
    ])("%s: ⌘S still saves", (_label, arrange) => {
      arrange();
      activeTab.value!.doc.dirty = true;
      const e = pressDoc("s", { ctrlKey: true });
      expect(saveFile).toHaveBeenCalledTimes(1);
      expect(e.defaultPrevented).toBe(true);
    });

    test.each([
      ["c", () => copyNode],
      ["x", () => cutNode],
      ["v", () => pasteNode],
    ])("⌘%s is left to the caret", (key, handler) => {
      caretActive = true;
      activeTab.value!.session.selection = [["children", 0]];
      const e = pressDoc(key, { ctrlKey: true });
      expect(handler()).not.toHaveBeenCalled();
      // Not preventDefaulted either — the chord belongs to the frame the caret is in.
      expect(e.defaultPrevented).toBe(false);
    });

    test("⌘X mid-sentence leaves the paragraph in the document", () => {
      caretActive = true;
      activeTab.value!.session.selection = [["children", 0]];
      pressDoc("x", { ctrlKey: true });
      expect(cutNode).not.toHaveBeenCalled();
      expect(childCount()).toBe(3);
    });

    test("Delete does not remove the selected node while the caret is live", () => {
      caretActive = true;
      activeTab.value!.session.selection = [["children", 0]];
      pressDoc("Delete");
      expect(childCount()).toBe(3);
    });

    test("Escape in a text field leaves the canvas selection alone", () => {
      focusTextField();
      activeTab.value!.session.selection = [["children", 0]];
      pressDoc("Escape");
      expect(activeTab.value!.session.selection).toEqual([["children", 0]]);
    });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Where the port deliberately disagrees with the old dispatch
// ═════════════════════════════════════════════════════════════════════════════
//
// Nothing below is an accident. Each case is a bug the old switch had, or the direct consequence of
// One of the three guards becoming a scope stack. Anything NOT listed here is asserted identical
// Above.

describe("deliberate divergences", () => {
  /* 1. THE NAMED FIX. `shortcuts.ts:192` refused to close the last tab; `tab-strip.ts:182`'s ×
        closed it happily. One record now, and it is the ×'s behaviour. */
  test("⌘W closes the last remaining document, as the tab's × always did", async () => {
    expect(workspace.tabOrder).toEqual(["test-tab"]);
    pressDoc("w", { ctrlKey: true });
    await flush();
    expect(workspace.tabOrder).toEqual([]);
  });

  /* 2. THE NAMED FIX. Escape used to clear the selection outright, whatever its depth — so leaving
        one node meant losing the whole path back to it. It now walks the ladder. */
  test("Escape selects the parent, and clears only at the document element", () => {
    const tab = activeTab.value!;
    tab.session.selection = [["children", 1, "children", 0]];
    pressDoc("Escape");
    expect(tab.session.selection).toEqual([["children", 1]]);
    pressDoc("Escape");
    expect(tab.session.selection).toEqual([[]]);
    pressDoc("Escape");
    expect(tab.session.selection).toEqual([]);
  });

  test("Escape with a popover up is the platform's to answer: it closes the popover and moves nothing", () => {
    const tab = activeTab.value!;
    tab.session.selection = [["children", 1, "children", 0]];
    const open = document.createElement("div");
    open.setAttribute("popover", "manual");
    document.body.append(open);
    // The test DOM has no `:popover-open`: a popover is "up" when the document is asked for one.
    const asked = spyOn(document, "querySelector").mockImplementation((selector: string) =>
      selector === ":popover-open" ? open : (document.querySelectorAll(selector)[0] ?? null),
    );
    try {
      const e = pressDoc("Escape");
      expect(e.defaultPrevented).toBe(false);
      expect(tab.session.selection).toEqual([["children", 1, "children", 0]]);
    } finally {
      asked.mockRestore();
      open.remove();
    }
    // With none up, the same key still walks the ladder.
    pressDoc("Escape");
    expect(tab.session.selection).toEqual([["children", 1]]);
  });

  test("Escape with nothing selected is not swallowed", () => {
    activeTab.value!.session.selection = [];
    expect(pressDoc("Escape").defaultPrevented).toBe(false);
  });

  /* 3. `mod` is ONE modifier per platform. The old switch tested `e.ctrlKey || e.metaKey`, so ⌘S
        fired on Linux and Ctrl+S on a mac. This registry is pinned to `mac: false`. */
  test("Meta is not a modifier on a non-mac platform", () => {
    activeTab.value!.doc.dirty = true;
    const e = pressDoc("s", { metaKey: true });
    expect(saveFile).not.toHaveBeenCalled();
    // Unbound, so it is the browser's to act on.
    expect(e.defaultPrevented).toBe(false);
  });

  /* 4. Consequence of caret shadowing: `global`-scoped chords are live while typing, because the
        caret stack is ["caret", "global"]. The old code returned early and ate ⌘W without acting.
        ⌘P/⌘O/⌘Z reaching the app from a text field is the VS Code behaviour and the intended one;
        it is called out here because a reader of the old file would not expect it. */
  test("app-level chords reach the app from a text field", () => {
    focusTextField();
    pressDoc("p", { ctrlKey: true });
    expect(openQuickSearch).toHaveBeenCalledTimes(1);
    expect(openQuickSearch).toHaveBeenCalledWith("files");
    pressDoc("o", { ctrlKey: true });
    expect(openProject).toHaveBeenCalledTimes(1);
    expect(openProject).toHaveBeenCalledWith("thisWindow");
  });

  test("⌘W from a text field closes the document instead of being eaten", async () => {
    openTab({ document: { tagName: "div" }, id: "second-tab" });
    focusTextField();
    pressDoc("w", { ctrlKey: true });
    await flush();
    expect(workspace.tabOrder).toEqual(["test-tab"]);
  });

  /* 6. A chord bound to a VISIBLE but DISABLED command is swallowed rather than falling through:
        the registry refuses it, and the key is spoken for. The old switch's `if` bodies simply did
        nothing, without preventDefault. */
  test("Delete on the document element is refused, not passed to the browser", () => {
    activeTab.value!.session.selection = [[]];
    const e = pressDoc("Delete");
    expect(childCount()).toBe(3);
    expect(e.defaultPrevented).toBe(true);
  });

  /* 7. Chords that had no branch at all in the old switch and are now real commands. */
  test("⌘⇧Z is redo even without the uppercase-key spelling", () => {
    activeTab.value!.session.selection = [["children", 0]];
    pressDoc("d", { ctrlKey: true });
    pressDoc("z", { ctrlKey: true });
    expect(childCount()).toBe(3);
    pressDoc("z", { ctrlKey: true, shiftKey: true });
    expect(childCount()).toBe(4);
  });

  test("⌘K and ⌘⇧P open the palette; ⌘⇧O opens the page in a browser", () => {
    pressDoc("k", { ctrlKey: true });
    pressDoc("P", { ctrlKey: true, shiftKey: true });
    expect(openQuickSearch).toHaveBeenCalledTimes(2);
    // ⌘K is the picker and ⌘⇧P the command list: two modes, not one palette opened twice.
    expect(openQuickSearch).toHaveBeenNthCalledWith(1, "picker");
    expect(openQuickSearch).toHaveBeenNthCalledWith(2, "commands");
    /* The gate is the real resolution now, so the chord needs a page on a backend that previews. */
    const tab = activeTab.value!;
    const path = tab.documentPath;
    tab.documentPath = "pages/index.json";
    installMockPlatform({ previewSite: () => Promise.reject(new Error("unused")) });
    try {
      pressDoc("O", { ctrlKey: true, shiftKey: true });
      expect(openInBrowser).toHaveBeenCalledTimes(1);
    } finally {
      tab.documentPath = path;
      installMockPlatform();
    }
  });

  test("⌘⇧O while Open in Browser is blocked is claimed and runs nothing", () => {
    openInBrowser.mockClear();
    notified.mockClear();
    installMockPlatform({ previewSite: () => Promise.reject(new Error("unused")) });
    try {
      // The fixture's tab is not under pages/, so the resolution refuses it.
      const e = pressDoc("O", { ctrlKey: true, shiftKey: true });
      expect(e.defaultPrevented).toBe(true);
      expect(openInBrowser).not.toHaveBeenCalled();
      expect(notified).not.toHaveBeenCalled();
    } finally {
      installMockPlatform();
    }
  });

  test("⌘B / ⌥⌘B / ⌘J toggle the three docks", () => {
    setDockCollapsed("left", false);
    pressDoc("b", { ctrlKey: true });
    expect(shell.docks.left.collapsed).toBe(true);

    setDockCollapsed("right", false);
    pressDoc("b", { altKey: true, ctrlKey: true });
    expect(shell.docks.right.collapsed).toBe(true);

    // ⌘J flips the third dock — there IS one now. It used to route to the Assistant, which was the
    // Third thing that chord could mean while the Bottom dock was missing from the shell record;
    // The Assistant keeps ⌘⇧4 and `view.setAssistant`, and this chord means what it says.
    setDockCollapsed("bottom", true);
    setInspectorTab("properties");
    pressDoc("j", { ctrlKey: true });
    expect(shell.docks.bottom.collapsed).toBe(false);
    expect(inspectorTab()).toBe("properties");
    pressDoc("j", { ctrlKey: true });
    expect(shell.docks.bottom.collapsed).toBe(true);
  });

  test("⌘. collapses every dock and the same chord puts them back", () => {
    setDockCollapsed("left", false);
    setDockCollapsed("right", true);

    pressDoc(".", { ctrlKey: true });
    expect([shell.docks.left, shell.docks.right].map((d) => d.collapsed)).toEqual([true, true]);

    pressDoc(".", { ctrlKey: true });
    expect([shell.docks.left, shell.docks.right].map((d) => d.collapsed)).toEqual([false, true]);
  });

  test("a dock the workspace's frame hides: its toggle reveals it, and Zen leaves it hidden", () => {
    setDockCollapsed("left", false);
    shell.frameHidden.left = true;
    pressDoc("b", { ctrlKey: true });
    expect(shell.frameHidden.left).toBe(false);
    expect(shell.docks.left.collapsed).toBe(false);

    shell.frameHidden.right = true;
    setDockCollapsed("right", false);
    shell.frameHidden.right = true;
    pressDoc(".", { ctrlKey: true });
    pressDoc(".", { ctrlKey: true });
    // Leaving Zen puts the author's record back and does not reveal what the frame hides.
    expect(shell.docks.right.collapsed).toBe(false);
    expect(shell.frameHidden.right).toBe(true);
  });

  /* 8. Focus outside the pane grid takes the canvas scope off the stack entirely (§13.3's
        `caret > engine > focused dock > global`). Nothing sets `focusRegion` away from "pane" yet,
        so this is inert in the running app — it is the rung being put in place. */
  test("with focus in a dock the canvas chords are not live", () => {
    shell.focusRegion = "navigator";
    activeTab.value!.session.selection = [["children", 0]];
    const e = pressDoc("Delete");
    expect(childCount()).toBe(3);
    expect(e.defaultPrevented).toBe(false);
    // App-level chords still are.
    activeTab.value!.doc.dirty = true;
    pressDoc("s", { ctrlKey: true });
    expect(saveFile).toHaveBeenCalledTimes(1);
  });
});

describe("with the keyboard in the Outline", () => {
  /* The Outline's own two elements, as `surfaces/panel-outline.json` names them. */
  let outline: HTMLElement;
  let row: HTMLElement;
  beforeEach(() => {
    outline = document.createElement("div");
    outline.setAttribute("part", "outline");
    outline.innerHTML = '<div part="tree"><div tabindex="0"></div></div>';
    document.body.append(outline);
    row = outline.querySelector<HTMLElement>("[tabindex]")!;
    row.focus();
    shell.focusRegion = "navigator";
    activeTab.value!.session.selection = [["children", 0]];
  });
  afterEach(() => {
    outline.remove();
  });

  function pressOn(target: Element, key: string, init: KeyboardEventInit = {}) {
    const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init });
    target.dispatchEvent(e);
    return e;
  }

  test.each([["Delete"], ["Backspace"]])("%s deletes the selected row's element", (key) => {
    expect(pressOn(row, key).defaultPrevented).toBe(true);
    expect(childCount()).toBe(2);
  });

  test("the duplicate chord duplicates the selected row's element", () => {
    expect(pressOn(row, "d", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(childCount()).toBe(4);
  });

  test("the arrows stay the tree's", () => {
    expect(pressOn(row, "ArrowLeft").defaultPrevented).toBe(false);
    expect(activeTab.value!.session.selection).toEqual([["children", 0]]);
  });

  test("a text field in the Outline keeps Delete", () => {
    const input = document.createElement("input");
    row.append(input);
    input.focus();
    expect(pressOn(input, "Delete").defaultPrevented).toBe(false);
    expect(childCount()).toBe(3);
  });
});

// ─── The dispatcher itself ────────────────────────────────────────────────────

describe("dispatcher", () => {
  test("a key pressed inside the toast stack reaches only global chords", () => {
    activeTab.value!.session.selection = [["children", 0]];
    const before = documentChildren().length;
    const button = document.createElement("button");
    layerHost("toast").append(button);
    try {
      button.focus();
      const inside = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
      });
      button.dispatchEvent(inside);
      expect(inside.defaultPrevented).toBe(false);
      expect(documentChildren()).toHaveLength(before);
      // The same key on the stage still runs the canvas chord.
      pressDoc("Enter");
      expect(documentChildren()).toHaveLength(before + 1);
    } finally {
      button.remove();
    }
  });

  test.each([
    ["button", ""],
    ["summary", ""],
    ["div", "separator"],
  ])("Enter on a focused %s %s is that control's own", (tag, role) => {
    activeTab.value!.session.selection = [["children", 0]];
    const before = documentChildren().length;
    const control = document.createElement(tag);
    control.tabIndex = 0;
    if (role) {
      control.setAttribute("role", role);
    }
    document.body.append(control);
    try {
      control.focus();
      const press = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" });
      control.dispatchEvent(press);
      // Not claimed, so the browser goes on to press the control.
      expect(press.defaultPrevented).toBe(false);
      expect(documentChildren()).toHaveLength(before);
    } finally {
      control.remove();
    }
  });

  test("F8 runs view.focusNotifications from the canvas stack", async () => {
    activeTab.value!.session.selection = [["children", 0]];
    // The real store, which the notify mock re-exports; the mock's own recorder stores nothing.
    toasts.push({ at: 0, id: "t1", message: "Copied", severity: "info", tier: "toast" });
    await flush();
    try {
      const e = pressDoc("F8");
      expect(e.defaultPrevented).toBe(true);
      expect(layerHost("toast").contains(document.activeElement)).toBe(true);
    } finally {
      toasts.length = 0;
      await flush();
    }
  });

  test("a chord with no command anywhere is left to the browser", () => {
    const e = pressDoc("F5");
    expect(e.defaultPrevented).toBe(false);
  });

  test("an error from a command's run is not swallowed as a refusal", () => {
    // Undo with no history is the registry's own refusal path; anything else must propagate.
    // Closing every tab makes `document.open` false, so ⌘Z is not even visible.
    closeAllTabs();
    const e = pressDoc("z", { ctrlKey: true });
    expect(e.defaultPrevented).toBe(false);
  });
});

// ─── The direct keys (§5.1, §6) ───────────────────────────────────────────────

describe("direct keys", () => {
  beforeEach(() => {
    shell.focusRegion = "pane";
    setDockCollapsed("left", false);
    setDockCollapsed("right", true);
    setInspectorTab("properties");
  });

  test("Show Files reveals and focuses Files; running it again collapses and returns to the pane", async () => {
    shell.leftTab = "layers";
    await registry.run("panel.focus.files");
    expect(shell.leftTab).toBe("files");
    expect(shell.docks.left.collapsed).toBe(false);
    expect(shell.focusRegion).toBe("navigator");

    // Toggle-FOCUS, not toggle-visible: the second run only closes because focus is already here.
    await registry.run("panel.focus.files");
    expect(shell.docks.left.collapsed).toBe(true);
    expect(shell.focusRegion).toBe("pane");
  });

  test("Show Files from another panel switches rather than closing", async () => {
    shell.leftTab = "layers";
    shell.focusRegion = "navigator";
    await registry.run("panel.focus.files");
    expect(shell.leftTab).toBe("files");
    expect(shell.docks.left.collapsed).toBe(false);
  });

  test("no digit chord reaches a panel any more, and none reaches the Bottom dock", () => {
    /* The digit row switches workspaces now (⌘1–5, `view.setWorkspace`); the panel records keep
       their palette rows and lose their chords. Pressing every digit must leave the Navigator and
       the Bottom dock exactly as they were. */
    shell.leftTab = "files";
    shell.bottomTab = "activity";
    setDockCollapsed("bottom", true);
    for (const key of ["6", "7", "8"]) {
      pressDoc(key, { ctrlKey: true });
    }
    expect(shell.leftTab).toBe("files");
    expect(shell.docks.bottom.collapsed).toBe(true);
    expect(shell.bottomTab).toBe("activity");
  });

  test("⌘⇧3 opens the Inspector dock on Element › Style, ⌘⇧5 selects its Assistant tab", () => {
    // `key` is the SHIFTED glyph on every layout, so the digit row resolves by `code`.
    pressDoc("#", { code: "Digit3", ctrlKey: true, shiftKey: true });
    expect(shell.docks.right.collapsed).toBe(false);
    expect(shell.focusRegion).toBe("inspector");
    expect(inspectorTab()).toBe("style");

    pressDoc("%", { code: "Digit5", ctrlKey: true, shiftKey: true });
    expect(shell.docks.right.collapsed).toBe(false);
    expect(inspectorTab()).toBe("assistant");

    pressDoc("!", { code: "Digit1", ctrlKey: true, shiftKey: true });
    expect(inspectorTab()).toBe("page");
  });

  test("F6 walks the ring and ⇧F6 walks it back, skipping regions with no host", () => {
    // Read through a helper: a literal assignment narrows `shell.focusRegion` for the rest of the
    // Block, and the point of the test is that the record MOVES.
    const focused = (): string => shell.focusRegion;
    focusShellRegion("rail");
    pressDoc("F6");
    expect(focused()).toBe("navigator");
    pressDoc("F6");
    expect(focused()).toBe("pane");
    pressDoc("F6");
    expect(focused()).toBe("inspector");
    // `dock.bottom` resolves only while the dock is open (§16.3), so the ring steps over it here
    // Rather than stranding focus.
    pressDoc("F6");
    expect(focused()).toBe("status");
    pressDoc("F6");
    expect(focused()).toBe("rail");
    pressDoc("F6", { shiftKey: true });
    expect(focused()).toBe("status");
  });
});

describe("F6 continues from the region last used", () => {
  const focused = (): string => shell.focusRegion;

  function host(selector: string): HTMLElement {
    const el = document.querySelector(selector);
    if (!(el instanceof HTMLElement)) {
      throw new TypeError(`the shell tree drew no ${selector} host`);
    }
    return el;
  }

  function press(el: Element): void {
    el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  }

  test("a press in a region is where the next F6 steps from, in both directions", () => {
    press(host("#left-panel"));
    // The press still hands the element chords back to the pane.
    expect(focused()).toBe("pane");
    pressDoc("F6");
    expect(focused()).toBe("pane");

    press(host("#left-panel"));
    pressDoc("F6", { shiftKey: true });
    expect(focused()).toBe("rail");

    press(host("#statusbar"));
    pressDoc("F6");
    expect(focused()).toBe("rail");
  });

  test("a press outside every region, such as in a menu, leaves the starting point", () => {
    press(host("#statusbar"));
    press(document.body);
    pressDoc("F6");
    expect(focused()).toBe("rail");
  });

  test("Tab into a region moves the starting point there", () => {
    const button = document.createElement("button");
    host("#left-panel").append(button);
    try {
      press(host("#statusbar"));
      // What Tab does to the page: focus arrives with no press.
      button.focus();
      pressDoc("F6");
      expect(focused()).toBe("pane");
    } finally {
      button.remove();
    }
  });

  test("typing in a field a press elsewhere left focused counts as the later use", () => {
    const field = document.createElement("input");
    host("#left-panel").append(field);
    try {
      field.focus();
      press(host("#statusbar"));
      field.dispatchEvent(new Event("input", { bubbles: true }));
      pressDoc("F6");
      expect(focused()).toBe("pane");
    } finally {
      field.remove();
    }
  });
});

describe("F6 skips a region that is not drawn", () => {
  const focused = (): string => shell.focusRegion;
  const frame = document.createElement("style");

  // The real frame rules: a closed side dock keeps its host and its region, and only CSS hides it.
  beforeAll(async () => {
    frame.textContent = await Bun.file(
      new URL("../styles/shell-frame.css", import.meta.url),
    ).text();
    document.head.append(frame);
  });
  afterAll(() => {
    frame.remove();
  });
  afterEach(() => {
    setDockCollapsed("left", false);
    setDockCollapsed("right", false);
    setFrameHidden("right", false);
    shell.workspace = "design";
    applyDockLayout();
  });

  test("a closed Inspector is stepped over in one press", () => {
    setDockCollapsed("right", true);
    applyDockLayout();
    focusShellRegion("pane");
    pressDoc("F6");
    expect(focused()).toBe("status");
    pressDoc("F6", { shiftKey: true });
    expect(focused()).toBe("pane");
  });

  test("an Inspector the workspace's frame hides is stepped over too", () => {
    setFrameHidden("right", true);
    applyDockLayout();
    focusShellRegion("pane");
    pressDoc("F6");
    expect(focused()).toBe("status");
  });

  test("a closed Navigator, and a rail the workspace does not draw, are stepped over", () => {
    setDockCollapsed("left", true);
    applyDockLayout();
    focusShellRegion("rail");
    pressDoc("F6");
    expect(focused()).toBe("pane");

    shell.workspace = "media";
    applyDockLayout();
    pressDoc("F6", { shiftKey: true });
    expect(focused()).toBe("status");
  });
});

describe("nextRegion", () => {
  const all = () => true;

  test("the ring is the shell's reading order", () => {
    expect([...REGION_CYCLE]).toEqual(["rail", "navigator", "pane", "inspector", "dock", "status"]);
  });

  test("wraps in both directions", () => {
    expect(nextRegion("status", 1, all)).toBe("rail");
    expect(nextRegion("rail", -1, all)).toBe("status");
  });

  test("skips regions that are not on screen", () => {
    const present = (region: string) => region !== "navigator" && region !== "pane";
    expect(nextRegion("rail", 1, present)).toBe("inspector");
  });

  test("returns null when nothing is on screen", () => {
    expect(nextRegion("pane", 1, () => false)).toBeNull();
  });
});

describe("focusShellRegion", () => {
  test("focuses the first focusable inside the region", () => {
    const button = document.createElement("button");
    document.querySelector("#left-panel")!.append(button);
    try {
      expect(focusShellRegion("navigator")).toBe(true);
      expect(document.activeElement).toBe(button);
      expect(shell.focusRegion).toBe("navigator");
    } finally {
      button.remove();
    }
  });

  /**
   * The region's focusable is the native control a kit element renders, not the kit element.
   *
   * `REGION_FOCUSABLE` used to name `sp-action-button`, `sp-tab`, `sp-textfield` and `sp-picker`
   * beside the native tags, because a Spectrum control kept its `<button>` in a shadow root and
   * `querySelector` could not reach it. The kit declares no shadow root (`ui.md` §3.2), so the
   * button is right here — and adding the kit tags back "for symmetry" would MATCH THE WRAPPER,
   * which comes first in document order, and focus a node that is not the control. That is what
   * this pins: the host is skipped, the button is focused.
   */
  test("a kit control is entered at its native button, not at its host", () => {
    const host = document.createElement("jx-action-button");
    const button = document.createElement("button");
    host.append(button);
    document.querySelector("#left-panel")!.append(host);
    try {
      expect(focusShellRegion("navigator")).toBe(true);
      expect(document.activeElement).toBe(button);
    } finally {
      host.remove();
    }
  });

  test("a bare host is made programmatically focusable rather than skipped", () => {
    const host = document.querySelector("#statusbar");
    if (!(host instanceof HTMLElement)) {
      throw new TypeError("the shell tree drew no #statusbar host");
    }
    expect(focusShellRegion("status")).toBe(true);
    expect(host.tabIndex).toBe(-1);
  });

  test("a press in any region gives the canvas keys back", () => {
    for (const id of ["#left-panel", "#statusbar"]) {
      shell.focusRegion = "navigator";
      document.querySelector(id)!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      // SAFETY: widens the value narrowed by the assignment above; the listener has since set it.
      expect(shell.focusRegion as string).toBe("pane");
    }
  });

  test("a press outside every region, such as in a menu, keeps the record", () => {
    shell.focusRegion = "navigator";
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(shell.focusRegion).toBe("navigator");
  });

  test("an absent region is refused, and the record is left alone", () => {
    shell.focusRegion = "pane";
    expect(focusShellRegion("dock")).toBe(false);
    expect(shell.focusRegion).toBe("pane");
  });
});

describe("a command that redraws what held the keyboard", () => {
  const redrawn = () => Bun.sleep(350);

  function dropFocus() {
    const held = document.activeElement;
    if (held instanceof HTMLElement) {
      held.blur();
    }
  }

  function navigatorButton(): HTMLButtonElement {
    const button = document.createElement("button");
    document.querySelector("#left-panel")!.append(button);
    return button;
  }

  test("focus left on the page body goes to the region", async () => {
    const button = navigatorButton();
    dropFocus();
    settleKeyboard("navigator");
    await redrawn();
    expect(document.activeElement).toBe(button);
    expect(shell.focusRegion).toBe("navigator");
    button.remove();
  });

  test("focus lost to a late redraw is taken back", async () => {
    const first = navigatorButton();
    first.focus();
    settleKeyboard("navigator");
    await Bun.sleep(20);
    first.remove();
    const second = navigatorButton();
    await redrawn();
    expect(document.activeElement).toBe(second);
    second.remove();
  });

  test("focus that survived stays, and the record follows it", async () => {
    const button = navigatorButton();
    button.focus();
    shell.focusRegion = "inspector";
    settleKeyboard("pane");
    await redrawn();
    expect(document.activeElement).toBe(button);
    // SAFETY: widens the value narrowed by the assignment above.
    expect(shell.focusRegion as string).toBe("navigator");
    button.remove();
  });

  /** A strip whose selected tab either takes focus or, undrawn, refuses it. */
  async function strip(draw: boolean) {
    const host = document.createElement("div");
    host.dataset.jxRegion = `pane.${workspace.activePaneId}/tabs`;
    const tab = document.createElement("jx-tab");
    host.append(tab);
    document.body.append(host);
    // The kit element settles its own attributes on upgrade, so the selection is stated after.
    await flush();
    tab.setAttribute("aria-selected", "true");
    tab.tabIndex = 0;
    if (!draw) {
      tab.focus = () => {};
    }
    return { host, tab };
  }

  test("the pane is entered at its open document's tab", async () => {
    const { host, tab } = await strip(true);
    dropFocus();
    focusActivePane();
    await redrawn();
    expect(document.activeElement).toBe(tab);
    host.remove();
  });

  test("a tab that takes no focus does not leave it on the page body", async () => {
    const { host, tab } = await strip(false);
    dropFocus();
    focusActivePane();
    await redrawn();
    expect(document.activeElement).not.toBe(tab);
    expect(document.activeElement).not.toBe(document.body);
    host.remove();
  });

  test("a press after the command keeps the keyboard where the press left it", async () => {
    dropFocus();
    settleKeyboard("navigator");
    const button = navigatorButton();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await redrawn();
    expect(document.activeElement).not.toBe(button);
    button.remove();
  });

  test("a press before the pane is redrawn calls off a pane command's move", async () => {
    const button = navigatorButton();
    button.focus();
    focusActivePane();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await redrawn();
    expect(document.activeElement).toBe(button);
    button.remove();
  });

  test("the pane commands take the keyboard out of another region", async () => {
    const button = navigatorButton();
    button.focus();
    shell.focusRegion = "navigator";
    focusActivePane();
    await redrawn();
    expect(document.activeElement).not.toBe(button);
    // SAFETY: widens the value narrowed by the assignment above.
    expect(shell.focusRegion as string).toBe("pane");
    button.remove();
  });
});

describe("app chords pressed in a code editor", () => {
  /** A Monaco-shaped host whose own key handler would swallow whatever reached it. */
  function editor() {
    const host = document.createElement("div");
    host.className = "monaco-editor";
    const field = document.createElement("textarea");
    host.append(field);
    const seen: string[] = [];
    field.addEventListener("keydown", (event) => {
      seen.push(event.key);
      event.stopPropagation();
    });
    document.body.append(host);
    field.focus();
    return { field, host, seen };
  }

  const chord = (key: string) =>
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ctrlKey: true, key });

  test("Ctrl+K opens the Command Center ahead of the editor", () => {
    const { field, host, seen } = editor();
    const event = chord("k");
    field.dispatchEvent(event);
    expect(openQuickSearch).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(seen).toEqual([]);
    host.remove();
  });

  test("the editor's own chords still reach it", () => {
    const { field, host, seen } = editor();
    field.dispatchEvent(chord("d"));
    expect(seen).toEqual(["d"]);
    host.remove();
  });
});

// ─── Project: Open… ───────────────────────────────────────────────────────────

describe("openProjectFlow", () => {
  /*
   * The dialog is `surfaces/dialog.json` — the same `jx-dialog` Save-or-Discard opens — because
   * this question was never bespoke: a headline, a sentence and confirm / secondary / cancel is
   * that document, and the hand-written `sp-dialog-wrapper` this flow passed to `showDialog` was a
   * second answer to it. The three answers are still dispatched by name, which is what makes the
   * substitution visible here as a tag change and nothing else.
   */
  function dialogWrapper(): HTMLElement | null {
    return document.querySelector("jx-dialog");
  }

  /** A platform that can BOTH open a window elsewhere and pick a project without binding to it. */
  function multiWindowPlatform() {
    installMockPlatform({
      openProjectInNewWindow: async () => ({ focused: false }),
      pickProject: async () => ({ name: "Other", root: "/other" }),
    });
  }

  test("with one window there is no choice to make, and none is offered", async () => {
    installMockPlatform();
    const hooks = { buildSite: mock(() => {}), openInBrowser, openProject, saveDocument: saveFile };
    await openProjectFlow(hooks);
    expect(openProject).toHaveBeenCalledWith("thisWindow");
    expect(dialogWrapper()).toBeNull();
  });

  test("with a project open on a multi-window platform it asks, and reports the outcome", async () => {
    multiWindowPlatform();
    openProjectOutcome = "newWindow";
    const hooks = { buildSite: mock(() => {}), openInBrowser, openProject, saveDocument: saveFile };
    const pending = openProjectFlow(hooks);
    await flush();
    const wrapper = dialogWrapper()!;
    expect(wrapper.getAttribute("headline")).toBe("Open Project");
    expect(wrapper.getAttribute("confirm-label")).toBe("New Window");
    expect(wrapper.getAttribute("secondary-label")).toBe("This Window");
    // The sentence names the project being left behind, so "this window" is not a riddle.
    expect(wrapper.textContent).toContain("is open in this window");
    wrapper.dispatchEvent(new Event("confirm", { bubbles: true }));
    await pending;
    expect(openProject).toHaveBeenCalledWith("newWindow");
    expect(notified).toHaveBeenCalledTimes(1);
    expect(notified.mock.calls[0]![0]).toContain("new window");
  });

  test("This Window is a real answer, not a dismissal", async () => {
    multiWindowPlatform();
    const hooks = { buildSite: mock(() => {}), openInBrowser, openProject, saveDocument: saveFile };
    const pending = openProjectFlow(hooks);
    await flush();
    dialogWrapper()!.dispatchEvent(new Event("secondary", { bubbles: true }));
    await pending;
    expect(openProject).toHaveBeenCalledWith("thisWindow");
  });

  test("cancelling opens nothing and says nothing", async () => {
    multiWindowPlatform();
    const hooks = { buildSite: mock(() => {}), openInBrowser, openProject, saveDocument: saveFile };
    const pending = openProjectFlow(hooks);
    await flush();
    dialogWrapper()!.dispatchEvent(new Event("cancel", { bubbles: true }));
    await pending;
    expect(openProject).not.toHaveBeenCalled();
    expect(notified).not.toHaveBeenCalled();
    // And the question it asked is gone with the answer.
    expect(dialogWrapper()).toBeNull();
  });

  /* The report describes what HAPPENED. Announcing the target instead is how "Opening the project
     in a new window…" got printed over a file dialog the user had just dismissed, and over an
     existing window that had merely been raised. */
  test("a cancelled picker is reported as nothing, because nothing happened", async () => {
    multiWindowPlatform();
    openProjectOutcome = "cancelled";
    const hooks = { buildSite: mock(() => {}), openInBrowser, openProject, saveDocument: saveFile };
    const pending = openProjectFlow(hooks);
    await flush();
    dialogWrapper()!.dispatchEvent(new Event("confirm", { bubbles: true }));
    await pending;
    expect(openProject).toHaveBeenCalledWith("newWindow");
    expect(notified).not.toHaveBeenCalled();
  });

  test("a project already open elsewhere is reported as a focus, not as a new window", async () => {
    multiWindowPlatform();
    openProjectOutcome = "focused";
    const hooks = { buildSite: mock(() => {}), openInBrowser, openProject, saveDocument: saveFile };
    const pending = openProjectFlow(hooks);
    await flush();
    dialogWrapper()!.dispatchEvent(new Event("confirm", { bubbles: true }));
    await pending;
    expect(notified.mock.calls[0]![0]).toContain("already open");
    expect(notified.mock.calls[0]![0]).not.toContain("new window");
  });

  /* A WINDOW TO OPEN INTO IS NOT ENOUGH. The choice also needs a picker that does not bind this
     window to the answer, and without one "New Window" cannot be honoured however it is answered —
     which is exactly the state this dialog shipped in: asked, collected, and then routed into the
     path that replaces the asking window's project. Nothing to honour it with, nothing asked. */
  test("no picker that leaves this window alone means no choice is offered", async () => {
    installMockPlatform({ openProjectInNewWindow: async () => ({ focused: false }) });
    const hooks = { buildSite: mock(() => {}), openInBrowser, openProject, saveDocument: saveFile };
    await openProjectFlow(hooks);
    expect(dialogWrapper()).toBeNull();
    expect(openProject).toHaveBeenCalledWith("thisWindow");
  });
});

// ─── Stage background click ───────────────────────────────────────────────────

/*
 * Clicking the stage background deselects — and it is a STAGE gesture, installed per cell with the
 * surface in a closure.
 *
 * It was a bare listener in `studio.ts`'s body over `canvasWrap` and `view.panzoomWrap`, clearing
 * `activeTab`'s selection. All three reads name the focused pane: with a grid, clicking the
 * unfocused pane's background would have cleared the OTHER document's selection, and clicking the
 * focused pane's `panzoomWrap` would not have matched at all once each stage had its own.
 */
describe("stage background click", () => {
  test("clears THIS pane's selection when the stage itself is clicked", () => {
    const tab = activeTab.value!;
    tab.session.selection = [["children", 0]];
    wrapEl().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(tab.session.selection).toEqual([]);
  });

  test("clears it when the pan/zoom wrap is clicked — the surface's, not the app's", () => {
    const tab = activeTab.value!;
    const panzoom = document.createElement("div");
    wrapEl().append(panzoom);
    surfaceForPane("primary").panzoomWrap = panzoom;
    tab.session.selection = [["children", 0]];
    panzoom.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(tab.session.selection).toEqual([]);
    surfaceForPane("primary").panzoomWrap = null;
    panzoom.remove();
  });

  test("clears it when Edit's frame (the margin around the page column) is clicked", () => {
    // Edit has no pan/zoom surface: the grey margin beside the page is the scrolling frame box the
    // Stage document draws with `data-slot="frame"`, and a click there is a click on nothing.
    const tab = activeTab.value!;
    const frame = document.createElement("div");
    frame.dataset.slot = "frame";
    const column = document.createElement("div");
    frame.append(column);
    wrapEl().append(frame);
    tab.session.selection = [["children", 0]];
    column.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(tab.session.selection).toEqual([["children", 0]]);
    frame.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(tab.session.selection).toEqual([]);
    frame.remove();
  });

  test("a frame box outside this stage is not this stage's background", () => {
    const outside = document.createElement("div");
    outside.dataset.slot = "frame";
    expect(isStageBackground(outside, wrapEl(), null)).toBe(false);
    expect(isStageBackground(null, wrapEl(), null)).toBe(false);
  });

  test("ignores a click on an artboard, and is a no-op with nothing selected", () => {
    const tab = activeTab.value!;
    tab.session.selection = [["children", 0]];
    const child = document.createElement("div");
    wrapEl().append(child);
    child.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(tab.session.selection).toEqual([["children", 0]]);
    child.remove();

    tab.session.selection = [];
    expect(() => {
      wrapEl().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }).not.toThrow();
    expect(tab.session.selection).toEqual([]);
  });
});
