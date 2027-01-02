/**
 * Canvas render orchestrator tests. Heavy collaborators (monaco, the live runtime renderer, DnD,
 * panel events, stylebook, editors, statusbar, overlays) are mocked via mock.module so the tests
 * can drive every renderCanvas dispatch path deterministically and assert the produced DOM.
 */
import {
  flush,
  installMockPlatform,
  resetStudioState,
  resetWorkspaceWithTab,
  standUpPaneGrid,
  stubRect,
} from "./harness";
import { hasTyping } from "../src/tabs/typing";
import { displayTagName, isString } from "@jxsuite/schema/guards";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { identities } from "@jxsuite/test-support/inspect-dom";
import { notifyModule } from "./notify-mock";
import { REFUSAL, publishRefusing } from "./refusing-registry";
import { problems } from "../src/services/notify";
import { initShellRefs, setProjectState } from "../src/store";
import {
  activeCanvasSurface,
  registerCanvasSurface,
  surfaceForPane,
  tabOfPane,
  unregisterCanvasSurface,
} from "../src/canvas/canvas-surface";
import {
  activateTab,
  activeTab,
  closeAllTabs,
  openTab,
  PRIMARY_PANE,
  SECONDARY_PANE,
  workspace,
} from "../src/workspace/workspace";
import { view } from "../src/view";
import { commitTabBuffers, tabBufferUnsaved } from "../src/services/monaco-buffer";
import { toRaw } from "../src/reactivity";
import { redo, setTransactGate, undo } from "../src/tabs/transact";
import { MONACO_FONT_FAMILY, shell } from "../src/shell";
import { setFormats } from "../src/format/format-host";
import { serializeJson } from "@jxsuite/schema/json-layout";
import { canvasPanelEntry, setEditZoom } from "../src/canvas/canvas-utils";
import { resetEditWidths, setEditWidth } from "../src/canvas/edit-width";
import {
  diffChangeMapOf,
  diffRenderableOf,
  diffViewOf,
  resetDiffViews,
  setDiffView,
} from "../src/canvas/diff-view";
import { MARKDOWN_FORMAT } from "./format-fixture";
import { createCommandRegistry } from "../src/commands/registry";
import { hintOf } from "./kit-readers";
import { makeContext } from "../src/commands/context";
import { setActiveRegistry } from "../src/commands/active-registry";
import { derivationCommands, noopDerivationDeps } from "../src/workspace/pane-derive";
import type { CanvasPanel, GitDiffState } from "../src/types";
import type { PaneDerivation } from "../src/workspace/workspace";
import type { JxMutableNode, JxStyle } from "@jxsuite/schema/types";
import type { Mock } from "bun:test";
import type { editor } from "monaco-editor";
import type { CanvasSurface } from "../src/canvas/surface-registry";
import type { WireDiffMarks } from "../src/canvas/iframe-protocol";
import type * as stylebookPanel from "../src/panels/stylebook-panel";
import type { Tab } from "../src/tabs/tab";
import type { SourceTypeCheckInit } from "../src/services/source-type-check";

/* The panels of the FOCUSED pane's stage. Panels belong to a pane's surface now, not to the
   app (`src/canvas/canvas-surface.ts`); the array identity is stable, so a module-level
   binding still sees what the render mutated. */
const surface = activeCanvasSurface();
const canvasPanels = surface.panels;

// ─── Controllable mock behavior ───────────────────────────────────────────────

// The iframe canvas is the only canvas now: renderCanvasIntoPanel calls mountIframeCanvas(gen, doc,
// Canvas, widthPx). The default stub stamps the doc's text into the canvas so DOM assertions still
// Work; a test can swap `iframeImpl` to drive staleness/rejection.
type IframeMount = (
  gen: number,
  doc: JxMutableNode,
  canvas: HTMLElement,
  widthPx?: number | null,
) => Promise<void>;
// The stylebook fast path posts style updates to live stylebook hosts; tests control the count.
let styleUpdateImpl: (style: JxStyle) => number = () => 0;
/**
 * The default DOM double: each child of the document becomes its own tag (a `span` when it names
 * none) carrying its literal text, under one wrapper. A text child has no tag and no text of its
 * own here, so it stamps an empty `span`.
 */
const stampDocText: IframeMount = async (_gen, doc, canvas) => {
  canvas.innerHTML = "";
  const root = document.createElement("div");
  for (const child of Array.isArray(doc.children) ? doc.children : []) {
    const node: JxMutableNode = isString(child) ? {} : child;
    const el = document.createElement(displayTagName(node.tagName) || "span");
    if (node.textContent) {
      el.textContent = String(node.textContent);
    }
    root.append(el);
  }
  canvas.append(root);
};
let iframeImpl: IframeMount = stampDocText;

const renderWelcome = mock((host: HTMLElement) => {
  host.textContent = "welcome";
});
const renderFunctionEditor = mock(() => {});
const notified = mock((_message: string) => {});
/** `[source, message]` per error reported, which `notified` (one argument) cannot say. */
const errorsFiled: [string | undefined, string][] = [];
const overlaysRender = mock(() => {});
/* Async, because the real one is: the stage is a mounted document and the artboards land one
   microtask after the view is written, so `renderCanvasImpl` chains its fit off the promise. */
/** The helpers `canvas-render` hands the Stylebook renderer, as the real module declares them. */
type StylebookHelpers = Parameters<typeof stylebookPanel.renderStylebookMode>[1];
const renderStylebookMode = mock((_surface: CanvasSurface, _helpers: StylebookHelpers) =>
  Promise.resolve(),
);
const parseSourceForPathMock = mock(async (_path: string, _source: string) => ({
  document: { children: [{ tagName: "p", textContent: "parsed-md" }], tagName: "article" },
  format: MARKDOWN_FORMAT,
  frontmatter: { title: "Parsed" },
}));
const serializeDocumentMock = mock(async () => "# markdown source");

/** What the doubled `Uri.parse` returns: only its string form is ever read. */
interface FakeUri {
  toString: () => string;
}
interface FakeModel {
  _value: string;
  lang: string;
  uri: FakeUri;
  /** Fires the adopting editor's change handlers, as a real model's `setValue` does. */
  _fire: () => void;
  dispose: ReturnType<typeof mock>;
  getValue: () => string;
  setValue: (v: string) => void;
}
interface FakeEditor {
  _changeHandlers: (() => void)[];
  _focused: boolean;
  _ignoreNextChange: boolean;
  _model: FakeModel | null;
  /** What the editor was created with, where the test reads it. */
  _fontFamily: string | undefined;
  _wordBasedSuggestions: string | undefined;
  dispose: ReturnType<typeof mock>;
  getModel: () => FakeModel | null;
  getValue: () => string;
  hasTextFocus: () => boolean;
  onDidChangeModelContent: (cb: () => void) => void;
  setValue: (v: string) => void;
}
const createdModels: FakeModel[] = [];
const createdEditors: FakeEditor[] = [];
interface FakeDiffEditor {
  _model: { original: FakeModel; modified: FakeModel } | null;
  _options: editor.IStandaloneDiffEditorConstructionOptions;
  _diffKey?: string;
  container: HTMLElement;
  dispose: ReturnType<typeof mock>;
  getModel: () => { original: FakeModel; modified: FakeModel } | null;
  setModel: (model: { original: FakeModel; modified: FakeModel } | null) => void;
}
const createdDiffEditors: FakeDiffEditor[] = [];
/** What each `mountIframeCanvas` was told beyond the four arguments the DOM double needs. */
const mountCalls: {
  diffMarks: WireDiffMarks | null;
  modeOverride: string | null;
  /** The document path of the tab the artboard is a VIEW of. */
  viewPath?: string | null;
}[] = [];

/**
 * Wait until the source editor's floating mount has actually landed.
 *
 * `mountSourceEditor` is `void mountSourceEditor(…)` around a dynamic import, so how long it takes
 * is a property of the machine, not of the code under test. A bare `await flush()` is two turns and
 * is usually enough — until it is not, and then the assertion reads `createdEditors` while it is
 * still short.
 *
 * That flake is worth removing rather than tolerating, because `scripts/check-lens-mutants.ts`
 * treats a red baseline file as a killed mutant: one flake here reports nineteen false kills, and
 * on a CI runner it did exactly that. Waiting on the condition costs nothing when the mount has
 * already landed.
 *
 * **The bound is a DEADLINE, not a turn count, and the difference is the whole of this fix.** The
 * previous version spun twenty `flush()`es — forty `setTimeout(0)` turns, which a warm machine
 * burns through in about a millisecond. That is not a wait, it is a formality: whatever the mount
 * is actually waiting on, forty immediate turns do not give it time to finish, so the loop only
 * ever helped when the mount was already all but done. A wall-clock deadline waits for the thing
 * the mount waits for and costs nothing when it has already landed.
 *
 * @param {number} count - How many editors must exist before the caller may assert.
 */
async function waitForEditors(count: number): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (createdEditors.length < count) {
    if (performance.now() > deadline) {
      throw new Error(
        `waitForEditors(${String(count)}): only ${String(createdEditors.length)} editor(s) mounted`,
      );
    }
    await flush(1);
  }
  /* And then the ordinary settle, so this is strictly MORE waiting than the `await flush()` it
     replaces at each call site. `create` is the first thing the mount does, not the last — the
     initial `setValue`, the flag it consumes and the `_writes` bookkeeping all land after it — so a
     helper that returned the instant the editor existed could hand back a half-built one and would
     be a downgrade at every site that asserts on what the mount finished doing. */
  await flush();
}

void mock.module("monaco-editor/editor", () => ({
  MarkerSeverity: { Error: 8, Warning: 4 },
  Uri: { parse: (s: string) => ({ toString: () => s }) },
  editor: {
    create: (
      _el: HTMLElement,
      opts?: { fontFamily?: string; model?: FakeModel; wordBasedSuggestions?: string },
    ) => {
      const ed: FakeEditor = {
        _changeHandlers: [],
        _focused: false,
        _ignoreNextChange: false,
        _model: opts?.model ?? null,
        _fontFamily: opts?.fontFamily,
        _wordBasedSuggestions: opts?.wordBasedSuggestions,
        /**
         * Mirrors Monaco, and this is the line that makes the source view's orphan debounce
         * visible: `dispose()` runs `_detachModel()`, so `getModel()` answers null and `getValue()`
         * answers `""` — not the buffer the editor was holding. A double that kept answering with
         * the text is a double in which a timer surviving the teardown writes the same text back
         * and looks harmless.
         */
        dispose: mock(() => {
          ed._model = null;
        }),
        getModel: () => ed._model,
        getValue: () => ed._model?._value ?? "",
        hasTextFocus: () => ed._focused,
        onDidChangeModelContent: (cb: () => void) => {
          ed._changeHandlers.push(cb);
        },
        /**
         * Mirrors Monaco, and mirrors the DOCK's double, which has always done this: a programmatic
         * `setValue` fires `onDidChangeModelContent` exactly as a keystroke does. That is the whole
         * reason `_ignoreNextChange` exists, and a double that stayed silent left the flag set
         * after every programmatic write — so each test had to clear it by hand before a keystroke
         * would be seen, and no test could have caught a write site that forgot to set it.
         */
        setValue: (v: string) => {
          ed._model?.setValue(v);
        },
      };
      // A model belongs to the editor that adopts it, and `model.setValue` reaches that editor's
      // Change handlers — which is how the source view's initial load fires one.
      if (ed._model) {
        ed._model._fire = () => fireModelChange(ed);
      }
      createdEditors.push(ed);
      return ed;
    },
    createModel: (value: string, lang: string, uri: FakeUri) => {
      const m: FakeModel = {
        _value: value,
        _fire: () => {},
        dispose: mock(() => {}),
        getValue: () => m._value,
        lang,
        setValue: (v: string) => {
          m._value = v;
          m._fire();
        },
        uri,
      };
      createdModels.push(m);
      return m;
    },
    /* The comparison's editor. A DIFFERENT Monaco type from `create` above: it owns two models
       rather than one, and disposing it has to dispose both or their URIs stay claimed and the next
       mount throws on a URI nobody can see. */
    createDiffEditor: (
      container: HTMLElement,
      options: editor.IStandaloneDiffEditorConstructionOptions,
    ) => {
      const ed: FakeDiffEditor = {
        _model: null,
        _options: options,
        container,
        dispose: mock(() => {}),
        getModel: () => ed._model,
        setModel: (model: { original: FakeModel; modified: FakeModel } | null) => {
          ed._model = model;
        },
      };
      createdDiffEditors.push(ed);
      return ed;
    },
    setModelMarkers: () => {},
  },
}));

/* Monaco's SETUP module, doubled to nothing — the other half of the mount that this suite never
   wanted. `loadMonaco()` awaits `monaco-editor/editor` (mocked above) and `./monaco-setup.js`
   TOGETHER, and only the first of those was being intercepted: the second statically imports some
   sixty real `monaco-editor` entrypoints, so every run of this file loaded 14 MB of the real editor
   to reach a fake one. That is half a second of module evaluation on a warm machine, and the mount
   the tests then wait on is on the far side of it — which is precisely how a suite that asserts on
   `createdEditors` came to depend on how fast the disk is. The mount is what this file tests; what
   `monaco-setup` registers is `monaco-setup.test.ts`'s subject, doubled there the same way. */
void mock.module("../src/services/monaco-setup.js", () => ({
  applyProjectSchemas: () => {},
}));

void mock.module("../src/canvas/canvas-live-render.js", () => ({
  initCanvasLiveRender: () => {},
  resolveCanvasDocument: () => Promise.resolve(null),
}));

void mock.module("../src/canvas/iframe-host.js", () => ({
  resumeCanvasCaret: () => false,
  requestTemplateEval: () => Promise.resolve(null),
  flushCanvasEdits: () => Promise.resolve(),
  commitActiveEditSession: () => {},
  /* Three exports this file never calls, stubbed because a PARTIAL mock of a module the graph
     reaches is a load error rather than a missing stub at call time. canvas-render now draws the
     Library, whose creation flow is `files/files.ts`, which pulls `packages/ensure-deps` →
     `services/automation` → `services/idle` — and those two modules read `canvasIdleBlockers`,
     `canvasPointAt` and `revealCanvasPath` off the iframe host. */
  canvasIdleBlockers: () => [],
  canvasPointAt: () => Promise.resolve(null),
  revealCanvasPath: () => Promise.resolve(null),
  postRedefineElementToLiveHosts: () => 0,
  postStyleUpdateToStylebookHosts: (style: JxStyle) => styleUpdateImpl(style),
  // The Variables view's editor pushes a token edit to the page canvases (`style/live-preview`).
  postSiteStyleToLiveHosts: () => 0,
  getEditBarAnchorRect: () => null,
  getEditSnapshot: () => ({ editing: false, snapshot: null }),
  mountIframeCanvas: (
    gen: number,
    doc: JxMutableNode,
    canvas: HTMLElement,
    widthPx?: number | null,
    _tabId?: string | null,
    viewTab?: Tab | null,
    modeOverride?: string | null,
    diffMarks?: WireDiffMarks | null,
  ) => {
    // The later arguments are recorded rather than forwarded: `iframeImpl` is the DOM double and
    // Takes four, but the per-artboard facts a git-diff render carries are only observable here.
    mountCalls.push({
      diffMarks: diffMarks ?? null,
      modeOverride: modeOverride ?? null,
      viewPath: viewTab?.documentPath ?? null,
    });
    return iframeImpl(gen, doc, canvas, widthPx);
  },
  // `insert.openSlashMenu`'s poster; a PARTIAL mock of a module the graph reaches is a load
  // Error, not a missing stub at call time.
  postOpenSlash: () => {},
  postApplyFormat: () => {},
  // Live-preview seam (transitively imported via the panels) — no iframe in this suite.
  requestCanvasEval: () => Promise.resolve(null),
  /* The non-lazy way out of `liveHosts`: `panels/pane-grid.ts` calls it as a cell is
     disposed, so it is on the import graph of anything that mounts the shell. */
  releaseAllCanvasHosts: () => {},
  releaseCanvasHosts: () => 0,
  setToolbarRefresh: () => {},
}));

void mock.module("../src/surfaces/welcome.js", () => ({
  initWelcome: () => {},
  renderWelcome,
}));

void mock.module("../src/panels/editors.js", () => ({
  registerFunctionCompletions: () => {},
  renderFunctionEditor,
}));

const renderFormulaWorkspace = mock(() => {});
void mock.module("../src/panels/formula-workspace.js", () => ({
  closeFormulaWorkspace: () => {},
  formulaRoot: () => null,
  /* The Logic openers go through this: it sets the target AND reveals the tab. */
  openLogicTarget: () => {},
  renderFormulaWorkspace,
  /* The State panel's `formula.openWorkspace` reveals the dock tab instead of repainting. */
  revealLogicPanel: () => {},
}));

void mock.module("../src/services/notify.js", () =>
  notifyModule((call) => {
    notified(call.message);
    if (call.severity === "error") {
      errorsFiled.push([call.options.source, call.message]);
    }
  }),
);

/* The Code view's type check, doubled: the real one needs a TypeScript worker, and what this suite
   asserts is that the mount ASKS for a check at the right moments (`source-type-check.test.ts` and
   `source-type-check-worker.test.ts` cover the service). */
const sourceChecks: SourceTypeCheckInit[] = [];
const sourceCheckRun = mock((_text: string) => Promise.resolve());
const sourceCheckDispose = mock(() => {});
void mock.module("../src/services/source-type-check", () => ({
  createSourceTypeCheck: (init: SourceTypeCheckInit) => {
    sourceChecks.push(init);
    return { dispose: sourceCheckDispose, run: sourceCheckRun };
  },
}));

void mock.module("../src/panels/overlays.js", () => ({
  mount: () => {},
  render: overlaysRender,
  unmount: () => {},
}));

void mock.module("../src/panels/stylebook-panel.js", () => ({
  renderStylebookMode,
}));

void mock.module("../src/files/file-ops.js", () => ({
  parseSourceForPath: parseSourceForPathMock,
  /* Two more the Library's context menu reads. canvas-render draws the Library now, so this
     partial mock has to cover what that path imports — see the iframe-host note above. */
  confirmFileDelete: () => Promise.resolve(false),
  renamePromptMessage: () => Promise.resolve(""),
  /* And one the TAB STRIP reads: its close offers to save first (the three-way dialog of
     studio-ui-guidelines.md §8.7). */
  saveFile: () => Promise.resolve(true),
}));

/* Its own module, because four callers need it and one of them is `file-ops` itself — mocking it
   on `file-ops` stubs a re-export nobody imports any more. */
void mock.module("../src/files/serialize-document.js", () => ({
  serializeDocument: serializeDocumentMock,
}));

const {
  initCanvasRender,
  redefineElementOnCanvases,
  renderCanvas,
  renderOverlays,
  scheduleCanvasRender,
} = await import("../src/canvas/canvas-render");

// ─── Test context ─────────────────────────────────────────────────────────────

let canvasMode = "design";

/**
 * The render dispatch composes the effective mode from the PANE's tab itself (`canvasModeOfPane`),
 * and so do the canvas-utils helpers now that nothing is injected into them — `canvasMode` is only
 * this fixture's own record of what it last asked for. Keep both in sync here.
 */
function setMode(m: string) {
  canvasMode = m;
  const tab = activeTab.value;
  if (tab) {
    tab.session.ui.canvasMode = m;
  }
}

/**
 * The primary pane's own pan-zoom scale.
 *
 * Read off the tab rather than off a captured `setZoomDirect`: the fit writes through the SURFACE
 * it was handed now (`tabOfPane(surface.paneId)`), which is the whole of defect S3 — an injected
 * setter spelled `activeTab` made one pane's fit land on the other pane's transform.
 */
const paneZoom = () => activeTab.value?.session.ui.zoom ?? 1;

/** Put the primary pane's document back at life size. */
function setPaneZoom(value: number) {
  const tab = activeTab.value;
  if (tab) {
    tab.session.ui.zoom = value;
  }
}

/** Open a tab and sync its base mode with the test's current canvasMode. */
function openSyncedTab(
  ...args: Parameters<typeof resetWorkspaceWithTab>
): ReturnType<typeof resetWorkspaceWithTab> {
  const tab = resetWorkspaceWithTab(...args);
  tab.session.ui.canvasMode = canvasMode;
  return tab;
}

const { detachMediaPane } = await import("../src/media/media-pane");
const { imageEditorMounted } = await import("../src/media/image-editor");

/** `initCanvasRender`'s context, with the seams the tests read back kept as mocks. */
interface RenderCtxFixture {
  gitDiffState: GitDiffState | null;
  openFileFromTree: Mock<(path: string) => void>;
  setCanvasMode: Mock<(tab: Tab | null, mode: string) => void>;
  setGitDiffState: Mock<(state: GitDiffState | null) => void>;
}

const ctx: RenderCtxFixture = {
  gitDiffState: null,
  openFileFromTree: mock(() => {}),
  /* Takes the tab. `renderCanvas` is per-PANE, so its git-diff fallback names the tab of the pane
     it is drawing rather than whichever one has focus. */
  setCanvasMode: mock((_tab: Tab | null, m: string) => {
    setMode(m);
  }),
  setGitDiffState: mock(() => {}),
};

function setupShell() {
  document.body.innerHTML = "";
  for (const el of document.head.querySelectorAll("style[data-jx-owner]")) {
    el.remove();
  }
  for (const id of ["activity-bar", "left-panel", "right-panel", "toolbar", "statusbar"]) {
    const el = document.createElement("div");
    el.id = id;
    document.body.append(el);
  }
  initShellRefs();
  standUpPaneGrid();
}

/** The primary pane's stage — what `#canvas-wrap` used to be, resolved through its surface. */
function stageEl(): HTMLElement {
  return surfaceForPane("primary").wrap;
}

/**
 * Wait until `part` is mounted in the primary stage, on the same deadline {@link waitForEditors}
 * uses: a surface that mounts behind a dynamic import is drawn when the import lands, not when a
 * fixed number of timer turns has passed.
 *
 * @param {string} part - The `part` attribute of the node the mount draws.
 */
async function waitForStagePart(part: string): Promise<Element> {
  const deadline = performance.now() + 10_000;
  for (;;) {
    const found = stageEl().querySelector(`[part="${part}"]`);
    if (found !== null) {
      return found;
    }
    if (performance.now() > deadline) {
      throw new Error(`waitForStagePart(${part}): nothing mounted in the stage`);
    }
    await flush(1);
  }
}

/** The first match for `selector` under `root` (the primary stage), which must have been drawn. */
function htmlEl(selector: string, root: ParentNode = stageEl()): HTMLElement {
  const found = root.querySelector(selector);
  if (!(found instanceof HTMLElement)) {
    throw new TypeError(`nothing drawn matches ${selector}`);
  }
  return found;
}

/** The primary stage's panel at `index`, which the test requires the render to have mounted. */
function panelAt(index: number): CanvasPanel {
  const panel = canvasPanels[index];
  if (!panel) {
    throw new Error(`the render mounted no panel at index ${String(index)}`);
  }
  return panel;
}

/** A panel record left by an earlier pass, minted as the render mints one, with an observed scope. */
function panelWithScope(stop: () => void): CanvasPanel {
  const { panel } = canvasPanelEntry(null, null, false);
  panel.renderScope = { run: (fn) => fn(), stop };
  return panel;
}

/** An observer whose only effect any teardown here is asked about is `disconnect`. */
function observerStub(disconnect: () => void): ResizeObserver {
  return { disconnect, observe: () => {}, unobserve: () => {} };
}

/** The dock's code editor, as far as a canvas render could reach it: something to dispose. */
function dockEditorStub(dispose: () => void): NonNullable<typeof view.functionEditor> {
  /* SAFETY: these tests assert the canvas never touches the dock's editor, so `dispose` (the one
     member a teardown would call) is the only one that has to exist; calling any other would be
     the regression the test is there to catch, and it would throw. */
  return { dispose } as NonNullable<typeof view.functionEditor>;
}

/**
 * Run fn with long debounce/sweep timers (>=200ms) intercepted so they can be flushed
 * deterministically via the returned runPending callback.
 */
async function withFastTimers(fn: (runPending: () => Promise<number>) => Promise<void>) {
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  /* Keyed by handle, because `clearTimeout` has to actually clear.
     It used to no-op on a fake handle and leave the callback in the queue, so `runPending()` ran
     timers that had been cancelled — which made "does the teardown cancel the armed debounce?"
     an unaskable question in this file, and that is the question the source view's 600ms
     document-replacing timer needed asked. A fake clock that cannot cancel certifies a leak. */
  const pending = new Map<ReturnType<typeof setTimeout>, () => void>();
  /* SAFETY: the double implements `setTimeout`'s call signature — a handler, a delay, and the
     extra arguments it forwards untouched to the real timer — and returns a real handle. What the
     cast adds is the `__promisify__` namespace `@types/node` declares on the global, which nothing
     under test reads. */
  globalThis.setTimeout = ((handler: () => void, ms?: number, ...args: []) => {
    if (ms !== undefined && ms >= 200) {
      /* A genuine handle, cancelled at once: unique per call and exactly the type the code under
         test stores, so `clearTimeout` below can tell an intercepted timer by identity. */
      const handle = origSetTimeout(() => {}, 0);
      origClearTimeout(handle);
      pending.set(handle, handler);
      return handle;
    }
    return origSetTimeout(handler, ms, ...args);
  }) as typeof setTimeout;
  /* SAFETY: while the double is installed, every handle reaching `clearTimeout` came from the
     doubled `setTimeout` above, which only ever returns `ReturnType<typeof setTimeout>`; the cast
     only widens the parameter to the string and number ids the other global overloads accept. */
  globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
    if (handle !== undefined && pending.delete(handle)) {
      return;
    }
    origClearTimeout(handle);
  }) as typeof clearTimeout;
  try {
    await fn(async () => {
      const due = [...pending.values()];
      pending.clear();
      for (const cb of due) {
        cb();
      }
      await flush();
      /* The COUNT, so a test can distinguish "the timer ran and decided to do nothing" from "the
         timer was cancelled". Those are different fixes and only one of them is a teardown. */
      return due.length;
    });
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
}

function fireModelChange(editor: FakeEditor) {
  for (const cb of editor._changeHandlers) {
    cb();
  }
}

const rafTurn = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });

beforeEach(() => {
  setupShell();
  resetStudioState();
  // A dragged width is per pane and outlives a tab close; tests must not inherit one.
  resetEditWidths();
  closeAllTabs();
  setFormats([]);
  setMode("design");
  ctx.gitDiffState = null;
  styleUpdateImpl = () => 0;
  iframeImpl = stampDocText;
  for (const m of [
    renderWelcome,
    renderFunctionEditor,
    notified,
    overlaysRender,
    renderStylebookMode,
    parseSourceForPathMock,
    serializeDocumentMock,
    sourceCheckRun,
    sourceCheckDispose,
    ctx.setCanvasMode,
  ]) {
    m.mockClear();
  }
  sourceChecks.length = 0;
  createdModels.length = 0;
  createdEditors.length = 0;
  createdDiffEditors.length = 0;
  mountCalls.length = 0;
  canvasPanels.length = 0;
  surface.prevCanvasMode = null;
  surfaceForPane("primary").panzoomWrap = null;
  surfaceForPane("primary").monacoEditor = null;
  surfaceForPane("primary").monacoDiffEditor = null;
  resetDiffViews();
  view.functionEditor = null;
  surfaceForPane("primary").centerObserver = null;
  surfaceForPane("primary").renderGeneration = 0;
  initCanvasRender(ctx);
});

afterEach(() => {
  closeAllTabs();
});

// ─── No tab: welcome screen ───────────────────────────────────────────────────

describe("renderCanvas without a tab", () => {
  test("renders the welcome screen when no project is loaded", () => {
    setProjectState(null);
    renderCanvas();
    expect(renderWelcome.mock.calls.map(([target]) => target)).toContain(stageEl());
  });

  /*
   * The canvas half of a kit save (embedding.md §7): the post reaches only live frames, and every
   * pane renders again, because a frame's instances keep the definition they rendered.
   */
  test("redefineElementOnCanvases tells the live frames and renders every pane again", () => {
    resetStudioState({ isSiteProject: true });
    stageEl().textContent = "leftover";
    /* The mocked host has no frame to tell, so nothing is — and the render still runs. */
    expect(redefineElementOnCanvases({ tagName: "jx-probe" }, "http://x/jx-probe.json")).toBe(0);
    expect(stageEl().textContent).toBe("");
  });

  test("clears the canvas when a project is loaded but no tab is open", () => {
    resetStudioState({ isSiteProject: true });
    stageEl().textContent = "leftover";
    renderCanvas();
    expect(renderWelcome).not.toHaveBeenCalled();
    expect(stageEl().textContent).toBe("");
  });

  // The dev server probes its root into projectState even when that root is only a workspace
  // (no project.json). That is not an open project — the welcome screen must stay put instead of
  // Being replaced by a blank canvas a moment after boot.
  test("keeps the welcome screen when the root is not a site project", () => {
    resetStudioState({ isSiteProject: false, projectRoot: ".", root: "/repo" });
    renderCanvas();
    expect(renderWelcome.mock.calls.map(([target]) => target)).toContain(stageEl());
  });
});

// ─── Close-all / reopen lifecycle (toxic-state regression) ────────────────────

describe("tab close/reopen lifecycle", () => {
  /** Whether the stage still carries Lit's private render-part marker (an own property). */
  const hasLitPart = () => "_$litPart$" in stageEl();

  test("reopening after closing all tabs re-renders without a dangling Lit part", async () => {
    // A project is open, so closing every tab leaves a bare canvas (not the welcome screen).
    resetStudioState({ isSiteProject: true });
    openSyncedTab();
    setMode("edit");
    renderCanvas();
    await flush();
    expect(stageEl().querySelector('[part="edit-column"]')).not.toBeNull();
    // CanvasWrap now owns a Lit render part
    expect(hasLitPart()).toBe(true);

    // Closing every tab must eject the part along with the DOM — not just the DOM. Leaving the part
    // Behind is what previously made the next litRender throw "ChildPart has no parentNode".
    closeAllTabs();
    renderCanvas();
    expect(stageEl().textContent).toBe("");
    expect(hasLitPart()).toBe(false);
    expect(surface.prevCanvasMode).toBeNull();

    // Reopening must render cleanly rather than crashing the canvas into an unusable state.
    openSyncedTab();
    setMode("edit");
    expect(() => renderCanvas()).not.toThrow();
    await flush();
    expect(stageEl().querySelector('[part="edit-column"]')).not.toBeNull();
  });

  test("edit-mode column hugs a component definition (data-hug) but fills for a page", async () => {
    // A page root (plain div) → the column fills the viewport (document-like editing surface).
    openSyncedTab({ children: [{ tagName: "p", textContent: "Hi" }], tagName: "div" });
    setMode("edit");
    renderCanvas();
    await flush();
    expect(htmlEl('[part="edit-column"]').dataset.hug).toBeUndefined();

    // A component-definition root (custom-element tag) → the column hugs its content.
    openSyncedTab({ children: [{ tagName: "h2", textContent: "Hi" }], tagName: "eer-cta" });
    setMode("edit");
    renderCanvas();
    await flush();
    expect(htmlEl('[part="edit-column"]').dataset.hug).toBe("");
  });

  test("the edit column is as wide as the breakpoint the size switcher chose", async () => {
    /*
     * It was always `$media["--"]`, so the Context bar's size switcher did nothing in Edit: it
     * wrote `session.ui.activeMedia`, Design used it to highlight one of the artboards it already
     * draws side by side, and Edit — which draws ONE column — ignored it. A control that changes
     * the rendering context has to change the rendering.
     *
     * The width is the artboard width Design gives that breakpoint, so the same page at `md` is the
     * same page in both modes, and the iframe is really that wide — the document's own media
     * queries evaluate against it rather than the content being scaled.
     */
    const tab = openSyncedTab({
      $media: { "--": "900px", md: "(min-width: 768px)", sm: "(max-width: 480px)" },
      children: [{ tagName: "p", textContent: "Hi" }],
      tagName: "div",
    });
    setMode("edit");
    const columnWidth = () => htmlEl('[part="edit-column"]').style.maxWidth;

    renderCanvas();
    await flush();
    expect(columnWidth()).toBe("900px");

    tab.session.ui.activeMedia = "md";
    renderCanvas();
    await flush();
    expect(columnWidth()).toBe("768px");

    // A max-width breakpoint is its own width too — the artboard Design would draw.
    tab.session.ui.activeMedia = "sm";
    renderCanvas();
    await flush();
    expect(columnWidth()).toBe("480px");

    // Base is the document's own width again, not the last breakpoint's.
    tab.session.ui.activeMedia = null;
    renderCanvas();
    await flush();
    expect(columnWidth()).toBe("900px");
  });

  test("the column carries a resize handle on each side, and only in Edit", async () => {
    const handles = () => stageEl().querySelectorAll('[part="edit-handle"]').length;
    openSyncedTab({
      $media: { "--": "900px" },
      children: [{ tagName: "p", textContent: "Hi" }],
      tagName: "div",
    });

    setMode("edit");
    renderCanvas();
    await flush();
    expect(handles()).toBe(2);
    /* BESIDE the column, not inside it: a `jx-split` measures the first boxed ancestor as the track
       it divides, and inside the column that would be the column — the very thing the gesture
       resizes. So the canvas's row reads handle, column, handle, and each handle is the element
       that owes a keyboard user a door (ui.md §5.5), named after the edge it moves. */
    const canvas = stageEl().querySelector('[part="edit-canvas"]')!;
    const column = canvas.querySelector('[part="edit-column"]')!;
    expect(column.querySelector('[part="edit-handle"]')).toBeNull();
    const row = [...canvas.querySelectorAll('[part="edit-handle"], [part="edit-column"]')].map(
      (el) => {
        const side = el instanceof HTMLElement ? el.dataset.side : undefined;
        return `${el.localName}:${el.getAttribute("part")}:${side ?? ""}`;
      },
    );
    expect(row).toEqual([
      "jx-split:edit-handle:start",
      "div:edit-column:",
      "jx-split:edit-handle:end",
    ]);
    const start = canvas.querySelector('[part="edit-handle"][data-side="start"]')!;
    expect(start.getAttribute("title")).toContain("Alt");

    // Design draws every breakpoint side by side, so a width gesture there would be a gesture over
    // Which artboard, not over the page. It has pan and zoom instead.
    setMode("design");
    renderCanvas();
    await flush();
    expect(handles()).toBe(0);
  });

  test("a dragged width outranks the switcher's, and a mode change forgets it", async () => {
    const tab = openSyncedTab({
      $media: { "--": "900px", "--md": "(max-width: 768px)" },
      children: [{ tagName: "p", textContent: "Hi" }],
      tagName: "div",
    });
    const columnWidth = () => htmlEl('[part="edit-column"]').style.maxWidth;

    setMode("edit");
    renderCanvas();
    await flush();
    expect(columnWidth()).toBe("900px");

    setEditWidth(PRIMARY_PANE, tab, 820);
    renderCanvas();
    await flush();
    expect(columnWidth()).toBe("820px");

    /* The width is an INSPECTION and dies with the mode; the breakpoint it landed on is what
       survives, because `activeMedia` persists and the width does not. */
    setMode("design");
    renderCanvas();
    await flush();
    setMode("edit");
    renderCanvas();
    await flush();
    expect(columnWidth()).toBe("900px");
  });

  test("a re-render repaints the column width over a drag's imperative one", async () => {
    /*
     * The template must not BIND the column width, because the drag writes it imperatively on every
     * pointermove. lit dirty-checks its own committed value, so a pass computing the same width it
     * last committed skips the write and the imperative value survives — which is how a page
     * dragged to 330px made the next document 330px wide too. Caught in a browser, pinned here.
     */
    const tab = openSyncedTab({
      $media: { "--": "900px" },
      children: [{ tagName: "p", textContent: "Hi" }],
      tagName: "div",
    });
    const column = () => htmlEl('[part="edit-column"]');
    setMode("edit");
    renderCanvas();
    await flush();
    expect(column().style.maxWidth).toBe("900px");

    /* A drag, which is a bare style write the template never learns about. The store is left
       alone on purpose, so the NEXT pass computes the same 900px this one committed — which is the
       condition a bound attribute cannot survive. */
    column().style.maxWidth = "330px";

    renderCanvas();
    await flush();
    expect(column().style.maxWidth).toBe("900px");
    void tab;
  });

  test("a breakpoint the document no longer declares falls back to the base width", async () => {
    // `activeMedia` outlives the `$media` entry that justified it — a renamed breakpoint, or a
    // Restored session (§14.8). The column must not be sized from a query that does not exist.
    const tab = openSyncedTab({
      $media: { "--": "900px" },
      children: [{ tagName: "p", textContent: "Hi" }],
      tagName: "div",
    });
    tab.session.ui.activeMedia = "ghost";
    setMode("edit");
    renderCanvas();
    await flush();
    expect(htmlEl('[part="edit-column"]').style.maxWidth).toBe("900px");
  });

  test("closing all tabs while in source mode disposes the monaco editor", async () => {
    openSyncedTab();
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    const [editor] = createdEditors;
    const [model] = createdModels;
    expect(surfaceForPane("primary").monacoEditor).toBe<FakeEditor | undefined>(editor);

    closeAllTabs();
    renderCanvas();
    expect(editor!.dispose).toHaveBeenCalled();
    expect(model!.dispose).toHaveBeenCalled();
    expect(surfaceForPane("primary").monacoEditor).toBeNull();

    // Reopening source mode builds a fresh editor instead of writing into the dead, detached one.
    openSyncedTab();
    setMode("source");
    renderCanvas();
    await waitForEditors(2);
    expect(createdEditors.length).toBe(2);
    expect(surfaceForPane("primary").monacoEditor).toBe<FakeEditor | undefined>(createdEditors[1]);
  });

  test("clearing to the no-tab state disposes this module's observers, editors, scopes, and cleanups", () => {
    openSyncedTab();
    const stop = mock(() => {});
    const disconnect = mock(() => {});
    const fnDispose = mock(() => {});
    surfaceForPane("primary").centerObserver = observerStub(disconnect);
    view.functionEditor = dockEditorStub(fnDispose);
    surface.prevCanvasMode = "design";
    canvasPanels.push(panelWithScope(stop));

    closeAllTabs();
    renderCanvas();

    expect(stop).toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalled();
    // Everything above is a surface THIS module created. The dock's Monaco is not: the Logic tab
    // Creates it and `syncFunctionEditor` disposes it, from an `afterRender` the dock runs for
    // Every registered tab whether or not it is showing — losing the last tab included. Reaching
    // In from here was also wrong per PANE: `view.functionEditor` is app-wide while this runs for
    // One stage, so an empty pane disposed an editor another pane's tab was still showing.
    expect(fnDispose).not.toHaveBeenCalled();
    expect(view.functionEditor).not.toBeNull();
    view.functionEditor = null;
    expect(surfaceForPane("primary").centerObserver).toBeNull();
    expect(canvasPanels.length).toBe(0);
    expect(surface.prevCanvasMode).toBeNull();
  });
});

// ─── The logic editors are not this file's business ───────────────────────────

describe("a logic target open in the dock", () => {
  /*
     `renderCanvasContent` used to RETURN on `editingFunction` / `editingFormula`, after calling a
     seam in the panel module. That was the takeover: the stage froze — it kept whatever DOM it was
     last painted with and stopped tracking the document — and the seams existed only to be called
     from here. Both now live in the Bottom dock's Logic tab (§16.3), over a page that is still on
     screen, so the canvas must go on rendering it. `panels/bottom-dock.ts` reveals the tab from its
     own effect and `panels/editors.ts` owns the Monaco instance from the panel's `afterRender`.
  */
  test("does not stop the stage rendering, and does not reach into either panel", () => {
    const tab = openSyncedTab();
    setMode("edit");
    renderCanvas();
    const painted = canvasPanels.length;
    expect(painted).toBeGreaterThan(0);

    tab.session.ui.editingFunction = { eventKey: "onclick", path: ["children", 0], type: "event" };
    renderCanvas();
    expect(canvasPanels.length).toBe(painted);
    expect(renderFunctionEditor).not.toHaveBeenCalled();

    tab.session.ui.editingFunction = null;
    tab.session.ui.editingFormula = { defName: "total", type: "def" };
    renderCanvas();
    expect(canvasPanels.length).toBe(painted);
    expect(renderFormulaWorkspace).not.toHaveBeenCalled();
  });

  test("leaves the dock's Monaco alone — disposing it is the panel's job, not a render's", () => {
    // The old dispose-on-switch-away branch ran on EVERY render that was not the function editor's.
    // With the editor living in the dock, that branch would have thrown away a live instance the
    // Author was typing into each time the canvas repainted underneath it.
    openSyncedTab();
    const dispose = mock(() => {});
    view.functionEditor = dockEditorStub(dispose);
    renderCanvas();
    expect(dispose).not.toHaveBeenCalled();
    expect(view.functionEditor).not.toBeNull();
    view.functionEditor = null;
  });
});

// ─── Source mode ──────────────────────────────────────────────────────────────

describe("the Code view of a .jxn file (§16.7)", () => {
  /** Jx Notation as the format host knows it: no media type, so the path names the language. */
  const NOTATION: typeof MARKDOWN_FORMAT = { ...MARKDOWN_FORMAT, mediaType: null, name: "Jxn" };

  /** A `.jxn` document open in the Code view, not yet rendered. */
  function openNotation(): Tab {
    setFormats([NOTATION]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "pages/page.jxn" });
    tab.doc.sourceFormat = "Jxn";
    setMode("source");
    return tab;
  }

  test("is checked when the buffer first takes text, and 750 ms after each change", async () => {
    const tab = openNotation();
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      expect(createdModels[0]!.lang).toBe("jxn");
      // The schema is the one source of what the list offers (§4.2.1).
      expect(createdEditors[0]!._wordBasedSuggestions).toBe("off");
      // Monaco cannot resolve a var(), so the editor is given the kit's stack as a string.
      expect(createdEditors[0]!._fontFamily).toBe(MONACO_FONT_FAMILY);
      expect(sourceChecks).toHaveLength(1);
      const [init] = sourceChecks;
      expect(init!.id).toMatch(/^src\d+$/u);
      expect(init!.key).toBe(tab.id);
      expect(init!.name).toBe("page.jxn");
      expect(init!.path).toBe("pages/page.jxn");
      expect(surfaceForPane("primary").monacoEditor!._typeCheck).toBeDefined();
      // The file's own text arriving is no keystroke, and is the first thing to check.
      expect(sourceCheckRun.mock.calls).toEqual([["# markdown source"]]);
      expect(tabBufferUnsaved(tab)).toBe(false);

      const [editor] = createdEditors;
      editor!._model!._value = "div";
      fireModelChange(editor!);
      fireModelChange(editor!);
      expect(sourceCheckRun).toHaveBeenCalledTimes(1);
      await runPending();
      expect(sourceCheckRun.mock.calls.at(-1)).toEqual(["div"]);
      // And a programmatic write is a new reading of the file too.
      editor!._ignoreNextChange = true;
      editor!._model!.setValue("p");
      await runPending();
      expect(sourceCheckRun.mock.calls.map(([text]) => text)).toEqual([
        "# markdown source",
        "div",
        "p",
      ]);
    });
  });

  test("an answer is wanted while this editor still holds the text it was asked about", async () => {
    const tab = openNotation();
    renderCanvas();
    await waitForEditors(1);
    const [init] = sourceChecks;
    expect(init!.wanted("# markdown source")).toBe(true);
    expect(init!.wanted("something typed since")).toBe(false);
    // What the project gives the document is read when a check asks, not when the view opened.
    resetStudioState({ projectConfig: { state: { shared: 1 } } });
    expect(init!.outside?.()).toEqual({ layout: false, state: true });
    resetStudioState({ projectConfig: {} });
    expect(init!.outside?.()).toEqual({ layout: false, state: false });
    closeAllTabs();
    expect(init!.wanted("# markdown source")).toBe(false);
    expect(tabOfPane(PRIMARY_PANE)).not.toBe(tab);
  });

  test("is released with its editor, and a change that follows arms nothing", async () => {
    openNotation();
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      closeAllTabs();
      renderCanvas();
      expect(sourceCheckDispose).toHaveBeenCalledTimes(1);
      fireModelChange(editor!);
      expect(await runPending()).toBe(0);
      expect(sourceCheckRun).toHaveBeenCalledTimes(1);
    });
  });

  test("is not asked for when the Code view holds a .json document", async () => {
    openSyncedTab();
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    expect(sourceChecks).toEqual([]);
    expect(surfaceForPane("primary").monacoEditor!._typeCheck).toBeUndefined();
  });
});

describe("source mode", () => {
  test("creates a monaco editor with the document JSON", async () => {
    const tab = openSyncedTab();
    setMode("source");
    renderCanvas();
    /* The stage is a MOUNTED DOCUMENT, so its boxes land one turn later rather than on the next
       line — see `surfaces/canvas-stage.ts` on why a mapped array reconciles on a microtask. The
       editor itself mounts after that again, once Monaco has loaded. */
    await flush();
    expect(stageEl().querySelector('[part="source-wrap"]')).not.toBeNull();
    expect(stageEl().querySelector('[part="source-editor"]')).not.toBeNull();
    await waitForEditors(1);
    expect(surfaceForPane("primary").monacoEditor).toBe<FakeEditor | undefined>(createdEditors[0]);
    // The bytes a save writes — the layout serializer's, not `JSON.stringify`'s (issue 308).
    expect(createdModels[0]!._value).toBe(serializeJson(tab.doc.document, tab.doc.layout));
    expect(createdModels[0]!.lang).toBe("json");
    // The load set `_ignoreNextChange` and its own `setValue` CONSUMED it — that is the whole
    // Mechanism, and the flag being false afterwards is the proof it worked. The document's own
    // Text arriving in the buffer is not a keystroke: nothing armed, and the two agree.
    expect(createdEditors[0]!._ignoreNextChange).toBe(false);
    expect(surfaceForPane("primary").monacoEditor!._writes!.ahead()).toBe(false);
    expect(tabBufferUnsaved(tab)).toBe(false);
    // And the buffer names the tab it was mounted for, in the spelling the dock's editor uses.
    // Compared through `toRaw`: the pane hands the mount its own reactive wrapper of this tab, and
    // Identity across two proxies of one object is exactly what `buffersForTab` normalizes.
    expect(toRaw(surfaceForPane("primary").monacoEditor!._editingTab)).toBe(toRaw(tab));
  });

  test("debounced edits sync valid JSON back into the document", async () => {
    const tab = openSyncedTab();
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = '{ "children": [], "tagName": "main" }';
      fireModelChange(editor!);
      await runPending();
      expect(tab.doc.document.tagName).toBe("main");
      expect(tab.doc.dirty).toBe(true);
      // One commit is one undo step.
      expect(tab.history.snapshots).toHaveLength(2);
      undo(tab);
      expect(tab.doc.document.tagName).toBe("div");
      redo(tab);
      expect(tab.doc.document.tagName).toBe("main");
      // The buffer's layout is the document's now: the root was typed on one line, and the next
      // Save keeps it there (issue 308).
      expect(tab.doc.layout?.inline.get("")).toBe(true);
      expect(serializeJson(tab.doc.document, tab.doc.layout)).toBe(
        '{ "children": [], "tagName": "main" }\n',
      );
    });
  });

  test("a bare repeater typed into the buffer is edited in the member form", async () => {
    const tab = openSyncedTab();
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value =
        '{ "children": { "$prototype": "Array", "items": [] }, "tagName": "ul" }';
      fireModelChange(editor!);
      await runPending();
      expect(Array.isArray(tab.doc.document.children)).toBe(true);
      expect([...(tab.doc.bareRepeaters?.pointers ?? [])]).toEqual([""]);
    });
  });

  test("invalid JSON edits do not touch the document", async () => {
    const tab = openSyncedTab();
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = "{ not json";
      fireModelChange(editor!);
      await runPending();
      expect(tab.doc.document.tagName).toBe("div");
      expect(tab.doc.dirty).toBe(false);
    });
  });

  test("programmatic buffer updates are swallowed via _ignoreNextChange", async () => {
    const tab = openSyncedTab();
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = true;
      editor!._model!._value = JSON.stringify({ tagName: "main" });
      fireModelChange(editor!);
      await runPending();
      expect(editor!._ignoreNextChange).toBe(false);
      expect(tab.doc.document.tagName).toBe("div");
      expect(tab.doc.dirty).toBe(false);
    });
  });

  /* There is no `.js` case any more, and there never was a reachable one. A document tab is a
     format tab or it is JSON — `files.ts`, `file-ops.ts` and the project-URL open all end at
     `noFormatError` for an extension no format class claims. The branch this test covered marked
     such a tab DIRTY for text the document cannot represent (`sourceContent` answered
     `doc.document?.toString?.()`, i.e. `"[object Object]"`, and ⌘S would have written that), so it
     was deleted rather than left with a flush running down it. */
  test("a path no format claims is still opened as JSON, not as a language of its own", async () => {
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/handlers.js" });
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    expect(createdModels[0]!.lang).toBe("json");
    expect(createdModels[0]!._value).toBe(serializeJson(tab.doc.document, tab.doc.layout));
  });

  /* A model carries the file identity Monaco validates against: its URI is what the JSON language
     service resolves a relative `$schema` against, and its language id picks the tokenizer. The
     buffer-swap fast path used to reuse one model across a source→source tab switch, so opening
     project.json after pages/index.json checked it as though it lived in pages/ — its
     "./project.schema.json" resolved to file:///pages/project.schema.json, which is registered
     nowhere, and the "No schema request service available" diagnostic came straight back. */
  test("a source→source tab switch rebuilds the model at the new file's uri", async () => {
    openSyncedTab(undefined, { documentPath: "pages/index.json" });
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    expect(createdModels).toHaveLength(1);
    expect(String(createdModels[0]!.uri)).toBe("file:///pages/index.json");
    const firstEditor = createdEditors[0]!;

    openSyncedTab(undefined, { documentPath: "project.json", id: "tab-project" });
    setMode("source");
    renderCanvas();
    await waitForEditors(2);

    expect(createdModels).toHaveLength(2);
    expect(String(createdModels[1]!.uri)).toBe("file:///project.json");
    expect(createdModels[0]!.dispose).toHaveBeenCalled();
    expect(firstEditor.dispose).toHaveBeenCalled();
    expect(surfaceForPane("primary").monacoEditor).toBe<FakeEditor | undefined>(createdEditors[1]);
  });

  /* The generated entry documents get a reserved URI so they cannot collide with the ids the
     schemas are registered under — Monaco's JSON adapter calls resetSchema(model.uri) on disposal,
     which would wipe the inline registration and break every project.json for the session. */
  test("generated entry documents mount under the reserved uri", async () => {
    openSyncedTab(undefined, { documentPath: "project.schema.json" });
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    expect(String(createdModels[0]!.uri)).toBe("file:///.jx/generated/project.schema.json");
  });

  test("re-rendering the SAME source tab keeps its model", async () => {
    openSyncedTab(undefined, { documentPath: "pages/index.json" });
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    renderCanvas();
    await flush();
    expect(createdModels).toHaveLength(1);
    expect(createdModels[0]!.dispose).not.toHaveBeenCalled();
  });

  test("format documents serialize to source and parse edits back", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      expect(createdModels[0]!.lang).toBe("markdown");
      expect(serializeDocumentMock).toHaveBeenCalled();
      expect(createdModels[0]!._value).toBe("# markdown source");

      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = "# Edited";
      fireModelChange(editor!);
      await runPending();
      expect(parseSourceForPathMock).toHaveBeenCalledWith("/project/post.md", "# Edited");
      expect(tab.doc.document.tagName).toBe("article");
      expect(tab.doc.content.frontmatter).toEqual({ title: "Parsed" });
      expect(tab.doc.dirty).toBe(true);
      undo(tab);
      expect(tab.doc.document.tagName).not.toBe("article");
      expect(tab.doc.content.frontmatter).not.toEqual({ title: "Parsed" });
    });
  });

  test("a commit the gate refuses leaves the buffer typed and the document alone", async () => {
    const tab = openSyncedTab();
    setMode("source");
    setTransactGate(() => "frozen");
    try {
      await withFastTimers(async (runPending) => {
        renderCanvas();
        await waitForEditors(1);
        const [editor] = createdEditors;
        editor!._ignoreNextChange = false;
        editor!._model!._value = '{ "children": [], "tagName": "main" }';
        fireModelChange(editor!);
        await runPending();
        expect(tab.doc.document.tagName).toBe("div");
        expect(tab.history.snapshots).toHaveLength(1);
      });
    } finally {
      setTransactGate(null);
    }
  });

  test("a format commit the gate refuses leaves the document alone", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    setMode("source");
    setTransactGate(() => "frozen");
    try {
      await withFastTimers(async (runPending) => {
        renderCanvas();
        await waitForEditors(1);
        const [editor] = createdEditors;
        editor!._ignoreNextChange = false;
        editor!._model!._value = "# Edited";
        fireModelChange(editor!);
        await runPending();
        expect(tab.doc.document.tagName).not.toBe("article");
        expect(tab.history.snapshots).toHaveLength(1);
      });
    } finally {
      setTransactGate(null);
    }
  });

  test("a format commit that parses to the same document and frontmatter pushes no entry", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    const parsed = await parseSourceForPathMock("/project/post.md", "# Edited");
    tab.doc.document = parsed.document;
    tab.doc.content.frontmatter = parsed.frontmatter;
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = "# Edited";
      fireModelChange(editor!);
      await runPending();
      expect(tab.history.snapshots).toHaveLength(1);
      expect(tab.doc.dirty).toBe(true);
    });
  });

  test("a commit that parses to the same document pushes no entry", async () => {
    const tab = openSyncedTab();
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = JSON.stringify(toRaw(tab.doc.document));
      fireModelChange(editor!);
      await runPending();
      expect(tab.history.snapshots).toHaveLength(1);
      expect(tab.doc.dirty).toBe(true);
    });
  });

  /**
   * S3 — ⌘W one keystroke after the last one, on the source surface.
   *
   * The 600ms commit is the only thing that carries the buffer into the document, and until it
   * fires nothing is dirty. `closeTab` deletes the tab before any teardown reaches this editor, so
   * the flush had to move to the gate — and the gate can only find this buffer because the mount
   * now says whose it is.
   */
  test("typing is visible to the close path, and the close path can land it", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    setMode("source");
    await withFastTimers(async () => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._model!._value = "# Never saved";
      fireModelChange(editor!);

      // Nothing has fired. The document knows nothing, and `dirty` — all either gate used to read
      // — says there is nothing to lose.
      expect(tab.doc.dirty).toBe(false);
      expect(tabBufferUnsaved(tab)).toBe(true);
      // …but Save is told, so it is enabled before the commit lands.
      expect(hasTyping(tab.id)).toBe(true);

      await commitTabBuffers(tab);
      expect(parseSourceForPathMock).toHaveBeenCalledWith("/project/post.md", "# Never saved");
      expect(tab.doc.document.tagName).toBe("article");
      expect(tab.doc.dirty).toBe(true);
      expect(tabBufferUnsaved(tab)).toBe(false);
    });
  });

  /**
   * S3b — the parse is an await, and `tabIsLive` was asked only on the near side of it.
   *
   * S3 is what made this reachable: the commit now runs from `commitTabBuffers`, whose two callers
   * are both DESTROYERS — `requestClose`, and the preview slot's replacement in `openTab`, which is
   * synchronous and cannot wait for a format round trip. So the ordinary case is that the tab is
   * gone by the time the parse resolves. The guard's own comment says why the write must not happen
   * ("a parse written into it is a parse nothing will ever read"), and the guard was one `await`
   * short of meaning it.
   */
  test("a tab closed inside the parse is not written into", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    setMode("source");
    await withFastTimers(async () => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._model!._value = "# Never saved";
      fireModelChange(editor!);

      // The project switch lands mid-parse: `closeAllTabs` takes every tab, unprompted.
      parseSourceForPathMock.mockImplementationOnce(async () => {
        closeAllTabs();
        await Promise.resolve();
        return {
          document: { children: [], tagName: "article" },
          format: MARKDOWN_FORMAT,
          frontmatter: { title: "Parsed" },
        };
      });
      await commitTabBuffers(tab);

      expect(parseSourceForPathMock).toHaveBeenCalledWith("/project/post.md", "# Never saved");
      expect(tab.doc.document.tagName).toBe("div");
      expect(tab.doc.dirty).toBe(false);
    });
  });

  test("a file that did not read shows its own text, and is a document again once it parses", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    tab.doc.source = "# Half-typed [link";
    tab.doc.unread = "line 1: an unclosed link";
    problems.push({
      at: 0,
      id: "unread",
      key: "unread:/project/post.md",
      message: "post.md does not read",
      severity: "error",
      tier: "problem",
    });
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      // Not the serializer's rendering of an empty document: the file, as the author left it.
      expect(createdModels[0]!._value).toBe("# Half-typed [link");
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = "# Fixed";
      fireModelChange(editor!);
      await runPending();
      expect(tab.doc.unread).toBeNull();
      expect(tab.doc.source).toBe("# Fixed");
      // The Problem that said it did not read is withdrawn with it.
      expect(problems.some((record) => record.key === "unread:/project/post.md")).toBe(false);
      expect(tab.doc.dirty).toBe(true);
    });
  });

  test("a JSON file that did not read is a JSON document again once it parses", async () => {
    const tab = openSyncedTab();
    tab.doc.source = "{ oops";
    tab.doc.unread = "Unexpected token";
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      expect(createdModels[0]!._value).toBe("{ oops");
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = '{ "tagName": "main" }';
      fireModelChange(editor!);
      await runPending();
      expect(tab.doc.unread).toBeNull();
      // A JSON document's record is its layout, never its text.
      expect(tab.doc.source).toBeNull();
      expect(tab.doc.document.tagName).toBe("main");
    });
  });

  test("unparseable format source leaves the document untouched", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    setMode("source");
    parseSourceForPathMock.mockImplementationOnce(async () => {
      throw new Error("bad source");
    });
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      fireModelChange(editor!);
      await runPending();
      expect(tab.doc.document.tagName).toBe("div");
      expect(tab.doc.dirty).toBe(false);
    });
  });

  test("re-render in source mode updates the buffer without recreating the editor", async () => {
    const tab = openSyncedTab();
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    expect(createdEditors.length).toBe(1);
    const [editor] = createdEditors;

    tab.doc.document.tagName = "section";
    renderCanvas();
    await flush();
    expect(createdEditors.length).toBe(1);
    expect(editor!.getValue()).toBe(serializeJson(tab.doc.document, tab.doc.layout));
    // The repaint's own `setValue` fired the change listener and the flag it set absorbed it, so
    // The repaint did not read as a keystroke: nothing armed, and the buffer is not ahead.
    expect(editor!._ignoreNextChange).toBe(false);
    expect(surfaceForPane("primary").monacoEditor!._writes!.ahead()).toBe(false);
    expect(tabBufferUnsaved(tab)).toBe(false);
  });

  test("re-render does not clobber the buffer while the editor has focus", async () => {
    const tab = openSyncedTab();
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    const [editor] = createdEditors;
    editor!._focused = true;
    editor!._model!._value = "user-typing";
    tab.doc.document.tagName = "section";
    renderCanvas();
    await flush();
    expect(editor!.getValue()).toBe("user-typing");
  });

  test("stale buffer updates are dropped when the editor was replaced mid-flight", async () => {
    const tab = openSyncedTab();
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    const [editor] = createdEditors;
    editor!._ignoreNextChange = false;
    editor!._model!._value = "stale-buffer";

    tab.doc.document.tagName = "section";
    renderCanvas(); // Fast path kicks off an async buffer refresh…
    surfaceForPane("primary").monacoEditor = null; // …but the editor goes away before it lands
    await flush();
    expect(editor!.getValue()).toBe("stale-buffer");
  });

  test("change events fired after editor teardown are ignored", async () => {
    const tab = openSyncedTab();
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = JSON.stringify({ tagName: "main" });
      surfaceForPane("primary").monacoEditor = null;
      fireModelChange(editor!);
      await runPending();
      expect(tab.doc.document.tagName).toBe("div");
    });
  });

  /**
   * The source view's teardown rate is three sites, and neither of the two things they tried was
   * the contract.
   *
   * `surfaceForPane("primary").monacoEditor` is declared eight lines above `view.functionEditor`
   * and has the same shape, but the teardown fix went to the dock alone. Its 600ms timer closes
   * over the editor, a disposed Monaco answers `getValue()` with `""`, and for a FORMAT-backed
   * document the callback then ran `parseSourceForPath(path, "")` and assigned the result: the
   * page's body replaced with an empty parse, 600ms after the user left Code view, the tab left
   * dirty so the next ⌘S puts it on disk. (A `.json` tab threw inside `JSON.parse("")` and the
   * catch swallowed it — which is luck, and is why only one of the two shapes was ever going to be
   * noticed.)
   *
   * Cancelling instead stops the corruption by throwing the edit away, silently: nothing parses
   * `""`, and nothing parses `"# Edited"` either, so the tab is not dirty and the author has no
   * signal that their last sentence is gone. **The property is that the edit survives the
   * teardown** — the flush reads the buffer while the model is still attached and hands the LIVE
   * text to the parser — and the dead buffer is never read.
   */
  test("leaving code view flushes the source debounce instead of dropping the edit", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = "# Edited";
      fireModelChange(editor!); // Arms the 600ms commit over this buffer
      parseSourceForPathMock.mockClear();

      // Leave Code view. The mode transition disposes the editor synchronously.
      setMode("edit");
      renderCanvas();
      await flush();
      expect(surfaceForPane("primary").monacoEditor).toBeNull();
      expect(editor!.getValue()).toBe(""); // What a surviving timer would have parsed

      // The parse got the LIVE buffer, read before the model was detached — never `""`.
      expect(parseSourceForPathMock).toHaveBeenCalledWith("/project/post.md", "# Edited");
      expect(tab.doc.document.tagName).toBe("article");
      expect(tab.doc.content.frontmatter).toEqual({ title: "Parsed" });
      expect(tab.doc.dirty).toBe(true);

      /* Zero, not "one that bailed": the flush ran the timer and then dropped it, and `cancel`
         dropped the rest. The in-body liveness check is a second line of defence for a disposal
         that does not go through `disposeSourceEditor`. */
      expect(await runPending()).toBe(0);
      expect(parseSourceForPathMock).toHaveBeenCalledTimes(1);
    });
  });

  /**
   * …AND THE FLUSH IS ALLOWED TO FAIL, at which point the teardown is a deletion.
   *
   * Unparseable source deliberately keeps the buffer rather than resyncing over a half-typed
   * heading. That is the right call while the surface is standing and the wrong one the instant it
   * is not: the two lines after the flush detach the model, and with them goes `buffersForTab`'s
   * knowledge that the buffer ever existed — so `tabBufferUnsaved` answers TRUE before the mode
   * transition and FALSE after it, about text that no longer exists anywhere at all.
   *
   * A disposer cannot keep the surface (its callers have already taken the container, the mode or
   * the model URI), so its only other answer is to say the text went. It cannot say it
   * synchronously either: the parse is a round trip through the format host, so the sentence
   * arrives with the promise.
   */
  test("leaving code view over source that will not parse says the text is gone", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = "# Half a headi";
      fireModelChange(editor!);
      // The gates can still see the work while the buffer is standing.
      expect(tabBufferUnsaved(tab)).toBe(true);

      parseSourceForPathMock.mockImplementationOnce(() =>
        Promise.reject(new Error("unterminated heading")),
      );
      notified.mockClear();

      setMode("edit");
      renderCanvas();
      await flush();

      expect(surfaceForPane("primary").monacoEditor).toBeNull();
      expect(tab.doc.dirty).toBe(false);
      // The evidence went with the text: no gate can report this any more.
      expect(tabBufferUnsaved(tab)).toBe(false);
      expect(notified).toHaveBeenCalledWith(
        'The source you were typing was discarded — it was never parsed into "/project/post.md".',
      );
      expect(await runPending()).toBe(0);
    });
  });

  /**
   * The dock's cross-document commit, in its twin — where it survived only by coincidence.
   *
   * The 600ms callback resolved its tab through `activeTab.value`, exactly as the dock's did. It
   * has never been reported because the model-URI swap disposes this editor on a source→source tab
   * change, so in practice the timer was cancelled before it could name the wrong document. That is
   * a property of one caller's ordering, not a rule the callback states — and the dock, whose
   * target string carries no tab identity, is the proof that the same shape does bite.
   */
  test("the source commit names the tab its editor was mounted for", async () => {
    closeAllTabs();
    setMode("source");
    const a = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/a.json",
      id: "tab-a",
    });
    const b = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/b.json",
      id: "tab-b",
    });
    a.session.ui.canvasMode = "source";
    b.session.ui.canvasMode = "source";
    activateTab("tab-a");

    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = JSON.stringify({ tagName: "main" });
      fireModelChange(editor!);

      // Focus B inside the 600ms window, with no render in between.
      activateTab("tab-b");
      expect(await runPending()).toBe(1);

      expect(a.doc.document.tagName).toBe("main");
      expect(a.doc.dirty).toBe(true);
      expect(b.doc.document.tagName).toBe("div");
      expect(b.doc.dirty).toBe(false);
    });
  });

  /**
   * The fourth mount path, and the one with no post-await re-check.
   *
   * `renderCanvasImpl` assigns `surface.prevCanvasMode = canvasMode` BEFORE it reaches the mount,
   * so a second synchronous `renderCanvas()` inside the cold `await loadMonaco()` sees `modeChanged
   * === false` and a still-null `surfaceForPane("primary").monacoEditor`: it skips the source fast
   * path and falls through to mount again. `store.ts`'s `render()`/`renderOnly()` coalesce nothing,
   * so two renders in a turn is an ordinary thing to ask for. The duplicate is not merely a wasted
   * editor — the second `createModel` claims a URI the first already registered, which real Monaco
   * throws on, and the loser's editor stays attached to the stage with nobody holding it.
   */
  test("two renders inside the monaco load mount one editor, not two", async () => {
    openSyncedTab(undefined, { documentPath: "pages/index.json" });
    setMode("source");

    renderCanvas();
    renderCanvas(); // Same turn, still inside the awaited load
    await waitForEditors(1);
    await flush(); // …and a second mount, had there been one, has had its turn to land

    expect(createdEditors).toHaveLength(1);
    expect(createdModels).toHaveLength(1);
    expect(surfaceForPane("primary").monacoEditor).toBe<FakeEditor | undefined>(createdEditors[0]);
    expect(createdModels[0]!.dispose).not.toHaveBeenCalled();
  });

  /**
   * The other half of the same rate change: the repaint, not the teardown.
   *
   * `sourceContent` is a round trip through the format host, and the buffer it is about to fill is
   * the empty one the model was created with. A user who starts typing into that empty box before
   * the serialize returns had their first words replaced by the file they were already looking at.
   * Model identity says "this load is still for this buffer" and passes; only the buffer's own
   * contents say it has moved on.
   */
  test("the initial serialize does not overwrite what the user typed into the empty buffer", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    let resolveSource: ((value: string) => void) | undefined;
    serializeDocumentMock.mockImplementationOnce(
      async () =>
        new Promise<string>((resolve) => {
          resolveSource = resolve;
        }),
    );
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    const [editor] = createdEditors;
    expect(editor!.getValue()).toBe("");

    editor!._focused = true;
    editor!._model!._value = "# mine";

    resolveSource!("# markdown source");
    await flush();

    expect(editor!.getValue()).toBe("# mine");
    expect(editor!._model).toBe(createdModels[0]!); // Identity held the whole time
  });

  test("debounced sync bails when the tab was closed in the meantime", async () => {
    const tab = openSyncedTab();
    setMode("source");
    await withFastTimers(async (runPending) => {
      renderCanvas();
      await waitForEditors(1);
      const [editor] = createdEditors;
      editor!._ignoreNextChange = false;
      editor!._model!._value = JSON.stringify({ tagName: "main" });
      fireModelChange(editor!);
      closeAllTabs();
      await runPending();
      expect(tab.doc.document.tagName).toBe("div");
    });
  });

  test("serialization failure on a fresh render leaves the buffer empty", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    setMode("source");
    serializeDocumentMock.mockImplementationOnce(async () => {
      throw new Error("format service unreachable");
    });
    renderCanvas();
    await waitForEditors(1);
    expect(createdModels[0]!._value).toBe("");
  });

  test("serialization failure on a re-render keeps the current buffer", async () => {
    setFormats([MARKDOWN_FORMAT]);
    closeAllTabs();
    const tab = openSyncedTab(undefined, { documentPath: "/project/post.md" });
    tab.doc.sourceFormat = "Markdown";
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    expect(createdModels[0]!._value).toBe("# markdown source");

    serializeDocumentMock.mockImplementationOnce(async () => {
      throw new Error("format service unreachable");
    });
    renderCanvas();
    await flush();
    expect(createdModels[0]!._value).toBe("# markdown source");
  });

  test("switching modes disposes the monaco editor and its model", async () => {
    openSyncedTab();
    setMode("source");
    renderCanvas();
    await waitForEditors(1);
    const [editor] = createdEditors;
    const [model] = createdModels;

    setMode("design");
    renderCanvas();
    expect(editor!.dispose).toHaveBeenCalled();
    expect(model!.dispose).toHaveBeenCalled();
    expect(surfaceForPane("primary").monacoEditor).toBeNull();
  });
});

// ─── Git diff mode ────────────────────────────────────────────────────────────

describe("media mode", () => {
  test("mounts the viewer, and a repaint of the same tab leaves it alone", async () => {
    /* The viewer owns its own effect scope, so a repaint that reached the canvas pipeline would
       tear it down and rebuild it — losing the dimensions it learned from the loaded image and the
       reference count it had already asked for. The fast path is what stops that. */
    const tab = openSyncedTab({ tagName: "div" }, { documentPath: "public/hero.png" });
    tab.capabilities.modes = ["media"];
    setMode("media");
    renderCanvas();
    /* Four turns, not one: the viewer is a document now (`src/surfaces/media-pane.json`), so
       `mountSurface` has to settle before the stage holds anything at all. */
    await flush(4);

    const viewer = stageEl().querySelector('[part="viewer"]');
    expect(viewer).not.toBeNull();
    expect(stageEl().querySelector('[part="title"]')?.textContent.trim()).toBe("hero.png");
    // No artboard: a media file is shown, not laid out.
    expect(canvasPanels.length).toBe(0);

    renderCanvas();
    await flush(4);
    expect(stageEl().querySelector('[part="viewer"]')).toBe(viewer!);

    detachMediaPane("primary");
  });
});

describe("image mode", () => {
  test("mounts the editor, a repaint of the same tab leaves it alone, and leaving tears it down", async () => {
    /* The recipe is the editor's, and a repaint that reached the canvas pipeline would tear down the
       mount a gesture is running in. `commands/context.ts` must know the mode too, or it resolves
       to the Canvas key scope. */
    const tab = openSyncedTab({ tagName: "div" }, { documentPath: "public/hero.png" });
    tab.capabilities.modes = ["media", "image"];
    setMode("image");
    renderCanvas();
    /* The editor mounts behind a dynamic import, so how many timer turns it takes is a property of
       the machine. Wait for the node itself, as `waitForEditors` does for the source editor. */
    const editor = await waitForStagePart("editor");
    expect(canvasPanels.length).toBe(0);

    renderCanvas();
    await flush(4);
    expect(stageEl().querySelector('[part="editor"]')).toBe(editor);

    setMode("media");
    renderCanvas();
    await flush(4);
    expect(stageEl().querySelector('[part="editor"]')).toBeNull();
    expect(imageEditorMounted("primary", tab)).toBe(false);
    detachMediaPane("primary");
  });
});

describe("tokens mode", () => {
  test("mounts the Variables view, a repaint leaves it alone, and leaving the mode takes it down", async () => {
    /* The Styles workspace's Variables view is a form over `project.json`'s custom properties,
       not a canvas render: no artboard, and the view follows the document through its own effect,
       so the fast path is what keeps a half-typed value from being rebuilt under the reader. */
    const tab = openSyncedTab(
      { style: { "--accent": "#2448c9" }, tagName: "div" },
      { documentPath: "project.json" },
    );
    tab.capabilities.modes = ["stylebook", "tokens", "source"];
    setMode("tokens");
    renderCanvas();
    await flush(6);

    const mounted = stageEl().querySelector('[part="variables-view"]');
    expect(mounted).not.toBeNull();
    expect(canvasPanels.length).toBe(0);

    renderCanvas();
    await flush(4);
    expect(stageEl().querySelector('[part="variables-view"]')).toBe(mounted!);

    setMode("source");
    renderCanvas();
    await flush(4);
    expect(stageEl().querySelector('[part="variables-view"]')).toBeNull();
  });
});

describe("git-diff mode", () => {
  test("falls back to design mode when no diff state is set", () => {
    const tab = openSyncedTab();
    setMode("git-diff");
    renderCanvas();
    /* Positionally, not `toHaveBeenCalledWith`: the first argument is a reactive Tab proxy and
       bun's matcher serializes its arguments, which on a document graph is a cyclic structure. The
       identity check is the stronger assertion anyway — it names WHICH tab. */
    const [target, mode] = ctx.setCanvasMode.mock.calls.at(-1)!;
    expect(mode).toBe("design");
    expect(toRaw(target)).toBe(toRaw(tab));
    expect(canvasPanels.length).toBe(1);
  });

  test("renders Original and Current panels side by side", async () => {
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: JSON.stringify({
        children: [{ tagName: "p", textContent: "new text" }],
        tagName: "div",
      }),
      filePath: "/project/index.json",
      fileStatus: "M",
      originalContent: JSON.stringify({
        children: [{ tagName: "p", textContent: "old text" }],
        tagName: "div",
      }),
    };
    renderCanvas();
    await flush();

    const headers = [...stageEl().querySelectorAll('[part="panel-header"]')].map((h) =>
      h.textContent.trim(),
    );
    expect(headers).toEqual(["Original", "Current"]);
    expect(canvasPanels.length).toBe(2);
    const [orig, curr] = canvasPanels;
    expect(orig!.canvas.textContent).toContain("old text");
    expect(curr!.canvas.textContent).toContain("new text");
    // Diff panels are never live-patchable
    expect(orig!.ready).toBe(false);
    expect(curr!.ready).toBe(false);
  });

  test("the Code view mounts a diff editor over the two texts, and no artboards", async () => {
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: '{"tagName":"div"}',
      filePath: "/project/index.json",
      fileStatus: "M",
      originalContent: '{"tagName":"section"}',
    };
    setDiffView("primary", "code");
    renderCanvas();
    await flush();

    expect(createdDiffEditors).toHaveLength(1);
    const ed = createdDiffEditors[0]!;
    // Read-only on BOTH sides: one of them is a committed version with nowhere on disk to go.
    expect(ed._options.fontFamily).toBe(MONACO_FONT_FAMILY);
    expect(ed._options.readOnly).toBe(true);
    expect(ed._options.originalEditable).toBe(false);
    expect(ed.getModel()?.original.getValue()).toBe('{"tagName":"section"}');
    expect(ed.getModel()?.modified.getValue()).toBe('{"tagName":"div"}');
    // No pan/zoom surface and no artboards: a comparison read as text has neither.
    expect(canvasPanels.length).toBe(0);
    expect(stageEl().querySelector('[part="panzoom"]')).toBeNull();
    expect(stageEl().querySelector('[part="diff-code-editor"]')).not.toBeNull();
  });

  test("the two models take disjoint URIs, and neither is the file's own", async () => {
    /* A source editor, a Code lens and a comparison can all want one path at once, and two models
       on one URI throws. Disjoint URIs make the collision unrepresentable rather than refused. */
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: "{}",
      filePath: "index.json",
      fileStatus: "M",
      originalContent: "{}",
    };
    setDiffView("primary", "code");
    renderCanvas();
    await flush();

    const uris = createdModels.map((m) => String(m.uri));
    expect(new Set(uris).size).toBe(uris.length);
    expect(uris.some((u) => u.includes("/head/"))).toBe(true);
    expect(uris.some((u) => u.includes("/work/"))).toBe(true);
    expect(uris).not.toContain("file:///index.json");
  });

  test("leaving the Code view disposes the editor AND both models", async () => {
    // Monaco never disposes models a caller created, and a leaked model keeps its URI claimed —
    // Which is the same throw one mount later, on a stage that looks merely empty.
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: "{}",
      filePath: "index.json",
      fileStatus: "M",
      originalContent: "{}",
    };
    setDiffView("primary", "code");
    renderCanvas();
    await flush();
    const ed = createdDiffEditors[0]!;
    const models = createdModels.slice(-2);

    setMode("design");
    renderCanvas();
    await flush();

    expect(ed.dispose).toHaveBeenCalled();
    for (const m of models) {
      expect(m.dispose).toHaveBeenCalled();
    }
    expect(surfaceForPane("primary").monacoDiffEditor).toBeNull();
  });

  test("a second synchronous render inside the cold load mounts exactly one diff editor", async () => {
    /* The documented duplicate-mount race, in its diff shape: `renderCanvasImpl` writes
       `prevCanvasMode` BEFORE the mount, so a second render during the cold Monaco load sees
       `modeChanged === false` and a still-null slot and falls through to mount again — and the
       second `createModel` claims a URI the first registered. */
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: "{}",
      filePath: "index.json",
      fileStatus: "M",
      originalContent: "{}",
    };
    setDiffView("primary", "code");
    renderCanvas();
    renderCanvas();
    await flush();
    expect(createdDiffEditors).toHaveLength(1);
  });

  test("retargeting to a different file disposes the old editor before claiming new URIs", async () => {
    /* The second race, and `mountStillWanted` cannot catch it: that guard answers false when the
       slot is already filled, so without this the comparison would switch files and keep the old
       editor, still holding the previous pair of URIs. */
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: '{"tagName":"div"}',
      filePath: "one.json",
      fileStatus: "M",
      originalContent: '{"tagName":"section"}',
    };
    setDiffView("primary", "code");
    renderCanvas();
    await flush();
    const first = createdDiffEditors[0]!;
    expect(first.dispose).not.toHaveBeenCalled();

    ctx.gitDiffState = {
      currentContent: '{"tagName":"main"}',
      filePath: "two.json",
      fileStatus: "M",
      originalContent: '{"tagName":"aside"}',
    };
    renderCanvas();
    await flush();

    expect(first.dispose).toHaveBeenCalled();
    expect(createdDiffEditors).toHaveLength(2);
    const second = createdDiffEditors[1]!;
    expect(second.getModel()?.modified.getValue()).toBe('{"tagName":"main"}');
    // And the new pair of URIs names the new file, not the one the disposed editor held.
    expect(String(second.getModel()?.original.uri)).toContain("two.json");
  });

  test("switching back to Visual disposes the code editor and draws the artboards", async () => {
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: '{"tagName":"div"}',
      filePath: "/project/index.json",
      fileStatus: "M",
      originalContent: '{"tagName":"div"}',
    };
    setDiffView("primary", "code");
    renderCanvas();
    await flush();
    const ed = createdDiffEditors[0]!;

    setDiffView("primary", "visual");
    surface.prevCanvasMode = null;
    renderCanvas();
    await flush();

    expect(ed.dispose).toHaveBeenCalled();
    expect(canvasPanels.length).toBe(2);
  });

  test("unparseable JSON falls back to a parse-failure document", async () => {
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: "also not json",
      filePath: "/project/index.json",
      fileStatus: "M",
      originalContent: "not json {",
    };
    renderCanvas();
    await flush();
    expect(panelAt(0).canvas.textContent).toContain("Failed to parse");
  });

  test("format files parse diff content through the format host", async () => {
    setFormats([MARKDOWN_FORMAT]);
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: "# new",
      filePath: "/project/post.md",
      fileStatus: "M",
      originalContent: "# old",
    };
    renderCanvas();
    await flush();
    expect(parseSourceForPathMock).toHaveBeenCalledWith("/project/post.md", "# old");
    expect(parseSourceForPathMock).toHaveBeenCalledWith("/project/post.md", "# new");
    expect(panelAt(0).canvas.textContent).toContain("parsed-md");
  });
});

// ─── Edit (content) mode ──────────────────────────────────────────────────────

describe("edit mode", () => {
  test("renders a centered column with the iframe-rendered content", async () => {
    openSyncedTab();
    setMode("edit");
    renderCanvas();
    await flush();

    const column = htmlEl('[part="edit-column"]');
    expect(column).not.toBeNull();
    expect(column.style.maxWidth).toBe("320px");
    expect(stageEl().querySelector('[part="edit-canvas"]')).not.toBeNull();
    expect(canvasPanels.length).toBe(1);

    const panel = panelAt(0);
    expect(panel.scrollContainer.getAttribute("part")).toBe("edit-canvas");
    expect(panel.canvas.querySelector("p")?.textContent).toBe("Hello");
    // The real tab document mounted, so the panel is patchable.
    expect(panel.ready).toBe(true);
    // "Iframe render OK" is deleted: a debug string shipped to end users and legible in a published
    // Docs screenshot. A render that worked is the canvas you are looking at.
    expect(notified).not.toHaveBeenCalled();
  });

  test("uses the document base width for the content column", async () => {
    openSyncedTab({
      $media: { "--": "600px" },
      children: [{ tagName: "p", textContent: "Hi" }],
      tagName: "div",
    });
    setMode("edit");
    renderCanvas();
    await flush();
    const column = htmlEl('[part="edit-column"]');
    expect(column.style.maxWidth).toBe("600px");
  });

  test("re-applies the persisted edit zoom after a render", async () => {
    const tab = openSyncedTab();
    setMode("edit");
    renderCanvas();
    await flush();
    // The column now exists — give it a measurable width (happy-dom performs no layout), set the
    // Persisted zoom, and re-render: the edit branch must re-fit from the LIVE column width.
    const column = htmlEl('[part="edit-column"]');
    stubRect(column, { width: 800 });
    tab.session.ui.editZoom = 2;
    renderCanvas();
    await flush();

    const panel = panelAt(0);
    expect(panel.canvas.style.width).toBe("400px");
    expect(panel.canvas.style.transform).toBe("scale(2)");
    expect(panel._width).toBe(400);
  });

  test("a zoom-only change never re-renders the canvas (live edit-session invariant)", async () => {
    const tab = openSyncedTab();
    setMode("edit");
    renderCanvas();
    await flush();
    const gen = surfaceForPane("primary").renderGeneration;
    const mountSpy = mock<IframeMount>(async () => {});
    iframeImpl = mountSpy;

    setEditZoom(1.5);
    await flush();

    // The zoom landed as bare style writes — no render generation bump, no iframe re-mount (which
    // Would rebuild the iframe DOM and destroy a live inline-edit session).
    expect(tab.session.ui.editZoom).toBe(1.5);
    expect(surfaceForPane("primary").renderGeneration).toBe(gen);
    expect(mountSpy).not.toHaveBeenCalled();
  });
});

// ─── Iframe render pipeline (success / staleness / rejection) ──────────────────

describe("iframe render pipeline", () => {
  test("a successful iframe mount marks the panel ready and reports status", async () => {
    const tab = openSyncedTab();
    setMode("edit");
    renderCanvas();
    await flush();

    expect(tab.session.canvas.status).toBe("ready");
    expect(tab.session.canvas.scope).toBeNull();
    expect(tab.session.canvas.error).toBeNull();
    expect(notified).not.toHaveBeenCalled();
    expect(panelAt(0).ready).toBe(true);
  });

  test("a stale iframe mount bails without touching state", async () => {
    const tab = openSyncedTab();
    let resolveMount: () => void = () => {};
    iframeImpl = () =>
      new Promise((resolve) => {
        resolveMount = resolve;
      });
    setMode("edit");
    renderCanvas();
    surfaceForPane("primary").renderGeneration += 1; // A newer render started
    resolveMount();
    await flush();
    expect(tab.session.canvas.status).toBe("idle");
    expect(notified).not.toHaveBeenCalled();
    expect(panelAt(0).ready).toBe(false);
  });

  test("a rejected iframe mount REACHES A SURFACE and leaves the panel un-ready", async () => {
    openSyncedTab();
    iframeImpl = async () => {
      throw new Error("iframe exploded");
    };
    setMode("edit");
    renderCanvas();
    await flush();
    // It used to be a `console.warn` — the author saw a blank canvas and nothing else.
    expect(notified).toHaveBeenCalledWith("The canvas could not be mounted.");
    expect(panelAt(0).ready).toBe(false);
  });
});

// ─── Design mode ──────────────────────────────────────────────────────────────

describe("design mode", () => {
  test("renders a single full-width panel without media", async () => {
    openSyncedTab();
    renderCanvas();
    await flush();
    expect(surfaceForPane("primary").panzoomWrap).not.toBeNull();
    expect(canvasPanels.length).toBe(1);
    const panel = panelAt(0);
    expect(panel.element.dataset.fullWidth).toBe("");
    expect(stageEl().querySelector('[part="panel-header"]')).toBeNull();
    expect(surfaceForPane("primary").panzoomWrap?.style.transform).toContain("scale(1)");
    expect(panel.canvas.querySelector("p")?.textContent).toBe("Hello");
  });

  test("renders a labeled base panel when a custom base width is set", async () => {
    openSyncedTab({
      $media: { "--": "600px" },
      children: [{ tagName: "p", textContent: "Hello" }],
      tagName: "div",
    });
    renderCanvas();
    await flush();
    const panel = panelAt(0);
    expect(panel.mediaName).toBe("base");
    expect(panel.element.querySelector('[part="panel-header"]')?.textContent.trim()).toBe(
      "Base (600px)",
    );
    // The declared width reaches the viewport as a custom property on the board — see
    // `canvasPanelEntry`, which carries it that way so `applyEditZoom` can still write
    // `canvas.style.width` imperatively without a template fighting it back.
    expect(panel.element.style.getPropertyValue("--panel-viewport-w")).toBe("600px");
  });

  test("renders one panel per breakpoint plus base", async () => {
    openSyncedTab({
      $media: { "--": "320px", md: "(min-width: 768px)" },
      children: [{ tagName: "p", textContent: "Hello" }],
      tagName: "div",
    });
    renderCanvas();
    await flush();

    expect(canvasPanels.length).toBe(2);
    const headers = [...stageEl().querySelectorAll('[part="panel-header"]')].map((h) =>
      h.textContent.trim(),
    );
    expect(headers).toEqual(["Base (320px)", "Md (768px)"]);
    // Base panel header is highlighted when activeMedia is null
    expect(htmlEl('[part="panel-header"]', panelAt(0).element).dataset.active).toBe("");
    // Both panels rendered content (second one via deferred setTimeout)
    for (const panel of canvasPanels) {
      expect(panel.canvas.querySelector("p")?.textContent).toBe("Hello");
    }
    // The md(768) panel's viewport is sized to its breakpoint width (observable without a layout
    // Engine; the real @media now evaluates natively inside each panel's iframe viewport).
    expect(panelAt(1).element.style.getPropertyValue("--panel-viewport-w")).toBe("768px");
  });

  test("every artboard of a pass mounts under that pass's generation", async () => {
    const gens: number[] = [];
    iframeImpl = async (gen) => {
      gens.push(gen);
    };
    openSyncedTab({
      $media: { "--": "320px", lg: "(min-width: 1024px)", md: "(min-width: 768px)" },
      children: [{ tagName: "p", textContent: "Hello" }],
      tagName: "div",
    });

    renderCanvas();
    await flush();

    // Three artboards, one generation. The host resolves the document once per generation, so a
    // Pass that numbered its own artboards differently would resolve once per artboard.
    expect(gens).toHaveLength(3);
    expect(new Set(gens).size).toBe(1);
    expect(gens[0]).toBe(surfaceForPane("primary").renderGeneration);
  });

  test("a superseded pass's deferred artboards keep their own (stale) generation", async () => {
    const gens: number[] = [];
    iframeImpl = async (gen) => {
      gens.push(gen);
    };
    openSyncedTab({
      $media: { "--": "320px", md: "(min-width: 768px)" },
      children: [{ tagName: "p", textContent: "Hello" }],
      tagName: "div",
    });

    // Two passes back to back: the first pass's second artboard is still queued behind a timer when
    // The second pass starts. Reading `surfaceForPane("primary").renderGeneration` inside that timer would stamp the
    // First pass's artboard with the SECOND pass's number — a duplicate render the iframe cannot
    // Recognise as superseded, because its stale-gen guard only drops a number it has already seen
    // Passed. Carrying the pass's own generation is what lets the frame drop it.
    renderCanvas();
    const firstGen = surfaceForPane("primary").renderGeneration;
    renderCanvas();
    const secondGen = surfaceForPane("primary").renderGeneration;
    await flush();

    expect(secondGen).toBeGreaterThan(firstGen);
    expect(gens.filter((g) => g === firstGen)).toHaveLength(2);
    expect(gens.filter((g) => g === secondGen)).toHaveLength(2);
  });

  test("mode transitions stop the outgoing panel scopes and the centering observer", () => {
    /* No `canvasDndCleanups` / `canvasEventCleanups` here, and this is the assertion that used to
       be their only producer. Nothing in `src/` ever pushed to either array — the DnD and panel
       handlers they were built for live inside the canvas iframe, whose overlay owns their
       lifetime — so both loops ran over an empty array on every render. `view.test.ts` asserts the
       two keys are gone from the record rather than merely unread. */
    openSyncedTab();
    const stop = mock(() => {});
    const disconnect = mock(() => {});
    const observer = observerStub(disconnect);
    surfaceForPane("primary").centerObserver = observer;
    canvasPanels.push(panelWithScope(stop));

    renderCanvas();
    expect(stop).toHaveBeenCalled();
    // The OUTGOING observer is disconnected. The pass then installs this mode's own, so the field
    // Is repopulated rather than null — `resetCanvasView` is the path that leaves it empty.
    expect(disconnect).toHaveBeenCalled();
    expect(surfaceForPane("primary").centerObserver).not.toBe(observer);
  });
});

// ─── Fit on entering a panzoom mode ───────────────────────────────────────────
// Design used to open at 100%, so a 1280px artboard landed clipped mid-word in a ~700px pane.

describe("fit on entering Design", () => {
  /** Give the (layout-less) canvas wrap a measurable viewport. */
  function sizeViewport(width: number, height = 600) {
    Object.defineProperty(stageEl(), "clientWidth", { configurable: true, value: width });
    Object.defineProperty(stageEl(), "clientHeight", { configurable: true, value: height });
  }

  test("scales a wide artboard down to the pane on the mode transition", async () => {
    sizeViewport(700);
    openSyncedTab({
      $media: { "--": "1280px" },
      children: [{ tagName: "p", textContent: "Hello" }],
      tagName: "div",
    });
    renderCanvas();
    await flush();
    // 1280 + 32 padding = 1312 of artboard in 700px of pane.
    expect(paneZoom()).toBeCloseTo(700 / 1312);
  });

  test("a re-render in the same mode does not re-fit over the author's zoom", async () => {
    sizeViewport(700);
    openSyncedTab({
      $media: { "--": "1280px" },
      children: [{ tagName: "p", textContent: "Hello" }],
      tagName: "div",
    });
    renderCanvas();
    await flush();
    setPaneZoom(1);
    renderCanvas();
    await flush();
    expect(paneZoom()).toBe(1);
  });

  test("stylebook entry fits too — its specimen sheet is the same artboard", async () => {
    sizeViewport(700);
    // The real renderStylebookMode builds the panzoom surface; the mock stands in for it.
    renderStylebookMode.mockImplementation(() => {
      const wrap = document.createElement("div");
      stageEl().append(wrap);
      surfaceForPane("primary").panzoomWrap = wrap;
      canvasPanels.push(canvasPanelEntry(null, null, false, 800).panel);
      return Promise.resolve();
    });
    try {
      openSyncedTab();
      setMode("stylebook");
      renderCanvas();
      await flush();
      // The specimen sheet (800) + 32 padding of artboard in 700px of pane.
      expect(paneZoom()).toBeCloseTo(700 / 832);
    } finally {
      renderStylebookMode.mockImplementation(() => Promise.resolve());
    }
  });
});

// ─── Stylebook mode ───────────────────────────────────────────────────────────

describe("stylebook mode", () => {
  test("first render delegates to renderStylebookMode with canvas helpers", () => {
    openSyncedTab();
    setMode("stylebook");
    renderCanvas();
    expect(renderStylebookMode).toHaveBeenCalledTimes(1);
    // The SURFACE is the first argument now — a stylebook draws into one pane's stage — so the
    // Helper bag is the second.
    const [drawnInto, helpers] = renderStylebookMode.mock.calls[0]!;
    expect(drawnInto.paneId).toBe("primary");
    for (const key of [
      "applyTransform",
      "canvasPanelEntry",
      "drawStage",
      "observeCenterUntilStable",
      "stageHost",
      "updateActivePanelHeaders",
    ] as const) {
      expect(helpers[key]).toBeTypeOf("function");
    }
  });

  test("re-render with unchanged filters posts a styleUpdate to live stylebook hosts", () => {
    openSyncedTab();
    setMode("stylebook");
    const updates: JxStyle[] = [];
    styleUpdateImpl = (style) => {
      updates.push(style);
      return 1; // A live stylebook host received it → no full rebuild.
    };
    renderCanvas();
    renderCanvas();
    expect(updates).toHaveLength(1);
    expect(renderStylebookMode).toHaveBeenCalledTimes(1);
  });

  test("falls through to a full stylebook render when no host is live yet", () => {
    openSyncedTab();
    setMode("stylebook");
    styleUpdateImpl = () => 0; // No stylebook iframe mounted → fast path can't apply.
    renderCanvas();
    renderCanvas();
    // Both passes rebuilt the catalogue, and both into the primary pane's stage.
    expect(renderStylebookMode.mock.calls.map(([drawnInto]) => drawnInto.paneId)).toEqual([
      PRIMARY_PANE,
      PRIMARY_PANE,
    ]);
  });

  test("filter changes force a full stylebook re-render", () => {
    openSyncedTab();
    setMode("stylebook");
    const updates: JxStyle[] = [];
    styleUpdateImpl = (style) => {
      updates.push(style);
      return 1;
    };
    renderCanvas();
    shell.stylebook.filter = "head";
    renderCanvas();
    expect(renderStylebookMode).toHaveBeenCalledTimes(2);
    expect(updates).toHaveLength(0);
  });

  test("customized-only toggle also forces a full re-render", () => {
    openSyncedTab();
    setMode("stylebook");
    renderCanvas();
    shell.stylebook.customizedOnly = true;
    renderCanvas();
    expect(renderStylebookMode.mock.calls.map(([drawnInto]) => drawnInto.paneId)).toEqual([
      PRIMARY_PANE,
      PRIMARY_PANE,
    ]);
  });

  test("two Stylebook panes BOTH rebuild on a filter change — neither evicts the other", () => {
    /* `shell.stylebook.filter` is an application-level render input, so a change to it renders
       every pane in one frame. The "have the filters changed" memory was ONE module slot: the
       first pane to render stored the new filter and rebuilt, and the second compared against a
       slot the first had already advanced, concluded nothing had changed, and returned through the
       cheap `postStyleUpdateToStylebookHosts` path — with a catalogue still listing the PREVIOUS
       filter's specimens. Which pane lost was decided by render order, and it stayed wrong until a
       mode change. The memory is a field of each pane's `CanvasSurface` now. */
    const left = openSyncedTab({ children: [], tagName: "div" });
    const right = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "/project/sb-right.json",
      id: "stylebook-right",
    });
    left.session.ui.canvasMode = "stylebook";
    right.session.ui.canvasMode = "stylebook";
    workspace.panes[0]!.tabOrder = [left.id];
    workspace.panes[0]!.activeTabId = left.id;
    workspace.panes.push({
      activeTabId: right.id,
      derived: null,
      id: SECONDARY_PANE,
      tabOrder: [right.id],
    });
    const secondWrap = document.createElement("div");
    document.body.append(secondWrap);
    registerCanvasSurface(SECONDARY_PANE, secondWrap);
    // A live stylebook host in each pane, so the cheap path is available to both.
    styleUpdateImpl = () => 1;

    const rebuilt = () => renderStylebookMode.mock.calls.map(([drawnInto]) => drawnInto.paneId);

    // Pass one: both panes build their catalogue for the empty filter.
    shell.stylebook.filter = "button";
    renderCanvas(PRIMARY_PANE);
    renderCanvas(SECONDARY_PANE);
    expect(rebuilt()).toEqual([PRIMARY_PANE, SECONDARY_PANE]);
    renderStylebookMode.mockClear();

    // Pass two: ONE filter change, both stages in the same frame.
    shell.stylebook.filter = "card";
    renderCanvas(PRIMARY_PANE);
    renderCanvas(SECONDARY_PANE);
    console.log(
      `[canvas-render] filter "button" → "card" with two Stylebook panes: rebuilt ` +
        `${JSON.stringify(rebuilt())}`,
    );
    expect(rebuilt()).toEqual([PRIMARY_PANE, SECONDARY_PANE]);

    // And with the SECOND pane rendering first, which is the ordering that used to lose.
    renderStylebookMode.mockClear();
    shell.stylebook.filter = "list";
    renderCanvas(SECONDARY_PANE);
    renderCanvas(PRIMARY_PANE);
    expect(rebuilt()).toEqual([SECONDARY_PANE, PRIMARY_PANE]);

    // Nothing changed: BOTH panes take the cheap path, which is the behaviour being protected.
    renderStylebookMode.mockClear();
    renderCanvas(PRIMARY_PANE);
    renderCanvas(SECONDARY_PANE);
    expect(rebuilt()).toEqual([]);

    surfaceForPane(SECONDARY_PANE).panels.length = 0;
    unregisterCanvasSurface(SECONDARY_PANE);
    secondWrap.remove();
  });
});

// ─── scheduleCanvasRender ─────────────────────────────────────────────────────

describe("scheduleCanvasRender", () => {
  test("dedupes concurrent schedule requests into one render", async () => {
    setProjectState(null);
    scheduleCanvasRender();
    scheduleCanvasRender();
    await rafTurn();
    await flush();
    // One render, and it drew the welcome screen into the primary stage.
    expect(renderWelcome.mock.calls.map((call) => identities(call))).toEqual([
      identities([stageEl()]),
    ]);
  });

  test("catches renderCanvas errors inside the frame callback", async () => {
    const tab = openSyncedTab();
    // Poison the tab UI so the dispatch's base-mode read throws inside the frame callback.
    /* SAFETY: a deliberate poison. `session.ui` is never null for a live tab, and that is the
       point: the dispatch's base-mode read dereferences it, so the frame callback throws. */
    (tab.session as { ui: Tab["session"]["ui"] | null }).ui = null;
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      scheduleCanvasRender();
      await rafTurn();
      await flush();
      expect(error.mock.calls.some((c) => String(c[0]).includes("renderCanvas error"))).toBe(true);
    } finally {
      error.mockRestore();
    }
  });
});

// ─── renderOverlays ───────────────────────────────────────────────────────────

describe("renderOverlays", () => {
  test("delegates to the overlays panel renderer", () => {
    renderOverlays();
    // Exactly one paint, and the overlays panel takes no arguments: it reads its own context.
    expect(overlaysRender.mock.calls).toEqual([[]]);
  });
});

// ─── What leads Edit's frame ──────────────────────────────────────────────────

/**
 * Edit draws the page and nothing above it (studio.md §4.2): the Document Header card is gone, and
 * a document's settings are the Inspector's Page tab's. The one band that still leads Edit's frame
 * is the writing-mode banner over a collection entry (§22.5), so what is asserted here is that an
 * ordinary page starts at the top of the pane, and that the banner — and only the banner — stacks
 * the stage.
 */
describe("what leads Edit's frame", () => {
  /** An entry of a Markdown collection, the one document Edit draws a band over. */
  function openEntryTab() {
    resetStudioState({
      isSiteProject: true,
      projectConfig: { content: { posts: { format: "markdown", source: "./content/posts" } } },
    });
    const tab = openSyncedTab(undefined, { documentPath: "content/posts/hello.md" });
    tab.doc.document.title = "Hello";
    return tab;
  }

  test("a page with a title, a layout and head tags opens at the top: no card, no band", async () => {
    /* Every fact the card used to dock above the page is a document with one: title, $head and a
       layout. None of them draws anything over the frame now. */
    const tab = openSyncedTab();
    tab.doc.document.title = "Designing for slowness";
    tab.doc.document.$head = [{ attributes: { content: "x", name: "author" }, tagName: "meta" }];
    setMode("edit");
    renderCanvas();
    await flush();

    expect(stageEl().querySelector('[part="doc-header"]')).toBeNull();
    expect(stageEl().querySelector('[part="writing-banner"]')).toBeNull();
    expect(stageEl().querySelector('[part="lead-slot"]')?.children.length ?? 0).toBe(0);
    // The scroller is the stage's first box, and the cell stays the row it is by default.
    expect(stageEl().querySelector('[part="edit-canvas"]')).not.toBeNull();
    expect(stageEl().style.flexDirection).toBe("");
    expect(stageEl().style.alignItems).toBe("");
    expect(stageEl().style.gap).toBe("");
  });

  test("a collection entry gets the writing banner above the scroller, and the stage stacks", async () => {
    openEntryTab();
    setMode("edit");
    renderCanvas();
    await flush();

    const banner = stageEl().querySelector('[part="writing-banner"]');
    expect(banner).not.toBeNull();
    // Outside the scroller, so the page scrolls UNDER it rather than taking it along…
    expect(banner?.closest('[part="edit-canvas"]')).toBeNull();
    // …and ahead of it in document order, which is "above" once the stage cell is a column.
    const order = [
      ...stageEl().querySelectorAll('[part="writing-banner"], [part="edit-canvas"]'),
    ].map((el) => el.getAttribute("part"));
    expect(order).toEqual(["writing-banner", "edit-canvas"]);
    expect(stageEl().style.flexDirection).toBe("column");
    expect(stageEl().style.alignItems).toBe("stretch");
    // Flush: the cell's own 24px gap would be dead space between the band and the scroller.
    expect(stageEl().style.gap).toBe("0px");
  });

  test("Edit → Design → Edit over an entry takes the banner down and brings it back", async () => {
    openEntryTab();
    setMode("edit");
    renderCanvas();
    await flush();
    expect(stageEl().querySelector('[part="writing-banner"]')).not.toBeNull();

    setMode("design");
    renderCanvas();
    await flush();
    expect(stageEl().querySelector('[part="writing-banner"]')).toBeNull();
    expect(stageEl().style.flexDirection).toBe("");
    expect(stageEl().style.alignItems).toBe("");
    expect(stageEl().style.gap).toBe("");

    setMode("edit");
    renderCanvas();
    await flush();
    expect(stageEl().querySelector('[part="writing-banner"]')).not.toBeNull();
    expect(stageEl().style.flexDirection).toBe("column");
  });

  test("a collection's page gets the entry-preview bar above the scroller, and only in Edit", async () => {
    resetStudioState({
      isSiteProject: true,
      projectConfig: { content: { posts: { format: "markdown", source: "./content/posts" } } },
    });
    const tab = openSyncedTab(
      { $paths: { contentType: "posts", param: "slug" }, children: [], tagName: "article" },
      { documentPath: "pages/[slug].json" },
    );
    tab.session.ui.previewParams = {};
    setMode("edit");
    renderCanvas();
    await flush();

    const order = [
      ...stageEl().querySelectorAll('[part="entry-preview-host"], [part="edit-canvas"]'),
    ].map((el) => el.getAttribute("part"));
    expect(order).toEqual(["entry-preview-host", "edit-canvas"]);
    expect(stageEl().querySelector('[part="writing-banner"]')).toBeNull();
    expect(stageEl().style.flexDirection).toBe("column");
    await flush(8);
    expect(stageEl().querySelector('[part="entry-preview"]')?.textContent).toContain(
      "Previewing entry",
    );

    setMode("design");
    renderCanvas();
    await flush();
    expect(stageEl().querySelector('[part="entry-preview-host"]')).toBeNull();
    expect(stageEl().style.flexDirection).toBe("");
  });

  test("Source and Grid draw no band over an entry — they are not writing views", async () => {
    openEntryTab();
    for (const mode of ["source", "grid"]) {
      setMode(mode);
      renderCanvas();
      await flush();
      expect(stageEl().querySelector('[part="writing-banner"]')).toBeNull();
    }
  });
});

// ─── Per-pane rendering (§18.3) ───────────────────────────────────────────────

describe("renderCanvas is addressed by pane", () => {
  test("renders the NAMED pane's tab into the NAMED pane's stage", async () => {
    // Two documents, two panes, one call each — and neither pass may touch the other's host.
    const left = openSyncedTab({
      children: [{ tagName: "p", textContent: "left" }],
      tagName: "div",
    });
    const right = openTab({
      document: { children: [{ tagName: "p", textContent: "right" }], tagName: "div" },
      documentPath: "/project/right.json",
      id: "pane-render-right",
    });
    right.session.ui.canvasMode = "design";
    // `openTab` lands every tab in the focused pane; hand the second one to the second pane, which
    // Is what `splitRight` will do once the cap is lifted.
    workspace.panes[0]!.tabOrder = [left.id];
    workspace.panes[0]!.activeTabId = left.id;
    workspace.panes.push({
      activeTabId: right.id,
      derived: null,
      id: SECONDARY_PANE,
      tabOrder: [right.id],
    });

    const secondWrap = document.createElement("div");
    document.body.append(secondWrap);
    registerCanvasSurface(SECONDARY_PANE, secondWrap);

    renderCanvas(PRIMARY_PANE);
    renderCanvas(SECONDARY_PANE);
    await flush();

    expect(stageEl().textContent).toContain("left");
    expect(stageEl().textContent).not.toContain("right");
    expect(secondWrap.textContent).toContain("right");
    expect(secondWrap.textContent).not.toContain("left");
    // Each stage kept its own panel list and its own mode memory.
    expect(surface.panels).toHaveLength(1);
    expect(surfaceForPane(SECONDARY_PANE).panels).toHaveLength(1);
    expect(left.id).not.toBe(right.id);

    surfaceForPane(SECONDARY_PANE).panels.length = 0;
    surfaceForPane(SECONDARY_PANE).prevCanvasMode = null;
  });

  test("a scheduled frame is deduped per pane, not across the shell", async () => {
    // A project IS open, so an empty pane clears its stage rather than drawing the Start pane.
    resetStudioState({ isSiteProject: true });
    openSyncedTab();
    const secondWrap = document.createElement("div");
    document.body.append(secondWrap);
    registerCanvasSurface(SECONDARY_PANE, secondWrap);

    // Two schedules for the SAME pane collapse into one frame…
    scheduleCanvasRender(PRIMARY_PANE);
    scheduleCanvasRender(PRIMARY_PANE);
    // …and the other pane's is not swallowed by them.
    scheduleCanvasRender(SECONDARY_PANE);
    await flush();

    expect(stageEl().querySelector('[part="panzoom"]')).not.toBeNull();
    // The second pane shows nothing, so its pass reset its stage rather than borrowing pane one's.
    expect(secondWrap.textContent).toBe("");
    expect(surfaceForPane(SECONDARY_PANE).panels).toHaveLength(0);
  });

  /* The two handover tests that stood here are deleted with the handover.
     They proved that TAKING the shell's single stage repainted it, because both canvas effects key
     on `activeTab` and `⌘\` / `View: Unsplit` move a pane without changing the active tab. A cell
     per pane means nothing is taken; `panels/pane-grid.ts` schedules the new cell's first render as
     part of building it, which `tests/pane-grid.test.ts` proves. */

  test("a pane with no stage paints nothing instead of throwing", async () => {
    // The shell has ONE `#canvas-wrap` and it belongs to whichever pane is focused, so the other
    // Pane has no stage at all. Two schedulers reach that state: a frame queued for the pane that
    // Just lost the stage, and `escalateToFullRender` on a tab in the pane that is not on screen.
    // Both must be nothing-to-paint. Unguarded, this threw on Lit's private render part — which is
    // What `⌘\` did, because `splitRight` focuses the pane it creates.
    const tab = openSyncedTab();
    workspace.panes.push({
      activeTabId: tab.id,
      derived: null,
      id: SECONDARY_PANE,
      tabOrder: [tab.id],
    });
    const stageless = surfaceForPane(SECONDARY_PANE);
    /* SAFETY: a deliberate poison. A registered surface always has a stage, and this test is the
       state where a scheduler reaches a pane that has none, so the render must paint nothing. */
    (stageless as { wrap: HTMLElement | null }).wrap = null;

    expect(() => {
      renderCanvas(SECONDARY_PANE);
    }).not.toThrow();
    await flush();

    // And nothing was recorded against it — a stage-less pass must not leave panels behind for
    // `panelHostingCanvas` to answer with, nor a mode memory its next real pass would trust.
    expect(stageless.panels).toHaveLength(0);
    expect(stageless.prevCanvasMode).toBeNull();
  });
});

// ─── A DERIVED pane's stage (§18.4) ───────────────────────────────────────────

/**
 * The three render behaviours a lens has that no other pane does, each asserted at the DOM it
 * produces rather than at the state that produces it.
 *
 * The previous round shipped all three green and none of them testable: replacing the string
 * `"lens"` with `"MUTANT"` at `canvas-render.ts:677`, `:997` and `:1219` — which deletes every
 * lens-specific render behaviour in the package — left 275, 102 and 117 tests passing across
 * fourteen files. The one test that named the lens gate on the band over Edit's frame asserted a
 * predicate and `derivationOfPane(SECONDARY) === "lens"`, neither of which touches the gate, and
 * its own comment said so.
 *
 * Every test below fails under that mutation, which is how they were written: the mutation was
 * applied first and each assertion was checked red before it was checked green.
 */
describe("a derived pane's stage", () => {
  /** A second pane drawing `derivation`, with a stage of its own. */
  function standUpLens(derivation: PaneDerivation): HTMLElement {
    workspace.panes.push({
      activeTabId: null,
      derived: derivation,
      id: SECONDARY_PANE,
      tabOrder: [],
    });
    const wrap = document.createElement("div");
    document.body.append(wrap);
    registerCanvasSurface(SECONDARY_PANE, wrap);
    return wrap;
  }

  function lensRecord(
    over: Partial<Extract<PaneDerivation, { kind: "lens" }>> = {},
  ): Extract<PaneDerivation, { kind: "lens" }> {
    return {
      diff: null,
      kind: "lens",
      media: null,
      mode: "design",
      preset: "breakpoint",
      reason: "",
      sourcePaneId: PRIMARY_PANE,
      status: "ready",
      zoom: 1,
      ...over,
    };
  }

  afterEach(() => {
    surfaceForPane(SECONDARY_PANE).panels.length = 0;
    unregisterCanvasSurface(SECONDARY_PANE);
  });

  test("draws no writing banner, while the pane that OWNS the entry draws one", async () => {
    /* The banner's door ("Edit the template in Design") belongs to the pane that owns the tab; a
       lens is a view. Both sides in EDIT, the one mode that draws a banner at all: in Design
       neither pane would, and the lens gate would pass without being asked anything. */
    installMockPlatform();
    resetStudioState({
      isSiteProject: true,
      projectConfig: { content: { posts: { format: "markdown", source: "./content/posts" } } },
    });
    const tab = openSyncedTab(undefined, { documentPath: "content/posts/hello.md" });
    tab.doc.document.title = "Hello";
    setMode("edit");
    const lensWrap = standUpLens(lensRecord({ mode: "edit" }));

    renderCanvas(PRIMARY_PANE);
    renderCanvas(SECONDARY_PANE);
    await flush();

    expect(stageEl().querySelector('[part="writing-banner"]')).not.toBeNull();
    expect(lensWrap.querySelector('[part="writing-banner"]')).toBeNull();
    lensWrap.remove();
  });

  test("draws no entry-preview bar, while the pane that OWNS the collection's page draws one", async () => {
    /* The bar writes the tab's route parameter, which belongs to the pane that owns the tab. Both
       sides in EDIT, the one mode that draws the bar, so the lens gate is what is asked. */
    installMockPlatform();
    resetStudioState({
      isSiteProject: true,
      projectConfig: { content: { posts: { format: "markdown", source: "./content/posts" } } },
    });
    openSyncedTab(
      { $paths: { contentType: "posts", param: "slug" }, children: [], tagName: "article" },
      { documentPath: "pages/[slug].json" },
    );
    setMode("edit");
    const lensWrap = standUpLens(lensRecord({ mode: "edit" }));

    renderCanvas(PRIMARY_PANE);
    renderCanvas(SECONDARY_PANE);
    await flush();

    expect(stageEl().querySelector('[part="entry-preview-host"]')).not.toBeNull();
    expect(lensWrap.querySelector('[part="entry-preview-host"]')).toBeNull();
    lensWrap.remove();
  });

  test("a diff lens renders ITS OWN comparison, never the app-level slot", async () => {
    /* `canvas-render.ts:997`. `shell.git.diffState` is one slot for the whole app, so without the
       per-pane read both stages draw whatever the Git panel last opened — and under the mutation
       that is exactly what the lens does, because `paneDiff.kind === "MUTANT"` is never true. */
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: JSON.stringify({ children: [{ tagName: "p", textContent: "SLOT" }] }),
      filePath: "/project/somebody-elses.json",
      fileStatus: "M",
      originalContent: JSON.stringify({ children: [{ tagName: "p", textContent: "SLOT" }] }),
    };
    const lensWrap = standUpLens(
      lensRecord({
        diff: {
          currentContent: JSON.stringify({ children: [{ tagName: "p", textContent: "MINE-NEW" }] }),
          filePath: "/project/index.json",
          fileStatus: "M",
          originalContent: JSON.stringify({
            children: [{ tagName: "p", textContent: "MINE-OLD" }],
          }),
        },
        mode: "git-diff",
        preset: "diff",
      }),
    );

    renderCanvas(SECONDARY_PANE);
    await flush();

    const { panels } = surfaceForPane(SECONDARY_PANE);
    expect(panels).toHaveLength(2);
    expect(panels[0]!.canvas.textContent).toContain("MINE-OLD");
    expect(panels[1]!.canvas.textContent).toContain("MINE-NEW");
    expect(lensWrap.textContent).not.toContain("SLOT");
    lensWrap.remove();
  });

  test("a diff lens with no comparison yet SAYS SO, and never writes the source tab's mode", async () => {
    /* The other half of the same branch. `setCanvasMode(tab, "design")` writes the tab the pane
       BESIDE this one owns, so a lens taking the fallback flipped the document the author was
       editing out of whatever mode they had it in.
       `loading`, not `unavailable`: an unavailable derivation is drawn by the stale-derivation
       branch above the mode dispatch (below), so the only state that reaches HERE is a comparison
       still in flight — which is the state the fallback would have fired in. */
    const tab = openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = null;
    ctx.setCanvasMode.mockClear();
    const lensWrap = standUpLens(
      lensRecord({ mode: "git-diff", preset: "diff", reason: "", status: "loading" }),
    );

    renderCanvas(SECONDARY_PANE);
    await flush();

    expect(lensWrap.textContent).toContain("Loading this file's changes…");
    expect(ctx.setCanvasMode).not.toHaveBeenCalled();
    expect(tab.session.ui.canvasMode).toBe("git-diff");
    lensWrap.remove();
  });

  /* FINDING 5. `renderDerivationNotice` was reachable only from inside `if (!tab)`, and a pane that
     has already resolved a document HAS a tab — so `status: "unavailable"` and the sentence
     explaining it were written by `applyDerivation`, tracked as a render input by
     `panels/pane-context.ts`, and drawn nowhere. A layout companion whose page dropped its
     `$layout` went on showing the layout; a Code lens whose source pane switched to Code beside it
     went on mounting a second Monaco model on one URI. The previous round fixed the UNRESOLVED
     case, which is the one that has no tab. */
  test("a derivation that has a document and has gone stale draws the notice OVER it", async () => {
    openSyncedTab();
    setMode("design");
    const lensWrap = standUpLens(
      lensRecord({
        mode: "source",
        preset: "code",
        reason: "The pane this one follows is showing Code — one document has one editor.",
        status: "unavailable",
      }),
    );

    renderCanvas(SECONDARY_PANE);
    await flush();

    // The pane HAS a document — `tabOfPane` hops to the source pane and finds one — and the notice
    // Is drawn anyway, which is the whole of the finding.
    expect(tabOfPane(SECONDARY_PANE)).not.toBeNull();
    expect(lensWrap.textContent).toContain("one document has one editor");
    // …and no editor was mounted over it.
    expect(lensWrap.querySelector('[part="source-editor"]')).toBeNull();
    lensWrap.remove();
  });

  /* …AND SAYS WHAT THE AUTHOR NEEDS, which the sentence alone does not. A COMPANION that resolved
     once owns a real tab, so `panels/tab-strip.ts` draws a real chip with a real ✕ — and when the
     rule then dies the strip says `base.json` while the stage says "This page has no layout.":

       strip: tabs[base.json ◎ ×]   stage: NOTICE("This page has no layout.")

     Both true, about different things, and nothing on screen explains why the file named in the
     strip is not drawn or how to get it back. The previous round traded "shows a file it is no
     longer about" for "shows nothing while the strip says it does"; naming the held document and
     putting `pane.pin` beside it is what makes the two halves agree. A LENS passes no document —
     it owns none, `tabOfPane` hands back the SOURCE pane's, and Pin is refused for a projection —
     which is the discriminator this pair of tests is about. */
  test("a stale COMPANION names the document it is still holding, and offers the way back", async () => {
    const page = openSyncedTab();
    setMode("design");
    const registry = createCommandRegistry({ getContext: () => makeContext({}) });
    registry.registerAll(derivationCommands(noopDerivationDeps()));
    setActiveRegistry(registry);
    const wrap = document.createElement("div");
    document.body.append(wrap);
    workspace.panes.push({
      activeTabId: page.id,
      derived: {
        kind: "companion",
        preset: "layout",
        reason: "This page has no layout.",
        resolved: page.documentPath,
        sourcePaneId: PRIMARY_PANE,
        status: "unavailable",
      },
      id: SECONDARY_PANE,
      tabOrder: [page.id],
    });
    registerCanvasSurface(SECONDARY_PANE, wrap);
    try {
      renderCanvas(SECONDARY_PANE);
      await flush();

      expect(wrap.textContent).toContain("This page has no layout.");
      // The document the strip is drawing a chip for, named on the stage that will not draw it.
      expect(wrap.querySelector('[part="empty-detail"]')?.textContent).toContain(
        "is still open here",
      );
      // …and the one verb that ends the follow and leaves the tab standing (§18.4).
      expect(wrap.querySelector('[part="empty-action"]')?.textContent.trim()).toBe(
        "Keep This Document",
      );
      expect(wrap.querySelector('[part="empty-action"] button')?.hasAttribute("disabled")).toBe(
        false,
      );
    } finally {
      setActiveRegistry(null);
      wrap.remove();
    }
  });

  test("the notice's action is the pane.pin record: refused, it is drawn disabled with its reason", async () => {
    const page = openSyncedTab();
    setMode("design");
    const registry = createCommandRegistry({ getContext: () => makeContext({}) });
    registry.register({
      category: "View",
      enablement: () => false,
      id: "pane.pin",
      level: "application",
      requires: "a derived pane",
      run: () => {},
      title: "Keep This Document",
    });
    setActiveRegistry(registry);
    const wrap = document.createElement("div");
    document.body.append(wrap);
    workspace.panes.push({
      activeTabId: page.id,
      derived: {
        kind: "companion",
        preset: "layout",
        reason: "This page has no layout.",
        resolved: page.documentPath,
        sourcePaneId: PRIMARY_PANE,
        status: "unavailable",
      },
      id: SECONDARY_PANE,
      tabOrder: [page.id],
    });
    registerCanvasSurface(SECONDARY_PANE, wrap);
    try {
      renderCanvas(SECONDARY_PANE);
      await flush();

      const button = wrap.querySelector<HTMLElement>('[part="empty-action"]');
      expect(button?.querySelector("button")?.disabled).toBe(true);
      expect(hintOf(button)).toBe("Keep This Document — requires a derived pane");
    } finally {
      setActiveRegistry(null);
      wrap.remove();
    }
  });

  test("Keep This Document files a refusal under Canvas", async () => {
    const page = openSyncedTab();
    setMode("design");
    publishRefusing("pane.pin");
    const wrap = document.createElement("div");
    document.body.append(wrap);
    workspace.panes.push({
      activeTabId: page.id,
      derived: {
        kind: "companion",
        preset: "layout",
        reason: "This page has no layout.",
        resolved: page.documentPath,
        sourcePaneId: PRIMARY_PANE,
        status: "unavailable",
      },
      id: SECONDARY_PANE,
      tabOrder: [page.id],
    });
    registerCanvasSurface(SECONDARY_PANE, wrap);
    try {
      renderCanvas(SECONDARY_PANE);
      await flush();
      errorsFiled.length = 0;
      const action = wrap.querySelector<HTMLElement>('[part="empty-action"]');
      expect(() => action?.click()).not.toThrow();
      expect(errorsFiled).toEqual([["Canvas", REFUSAL]]);
    } finally {
      setActiveRegistry(null);
      wrap.remove();
    }
  });

  test("a stale LENS names nothing — it owns no document, and Pin is refused for a projection", async () => {
    openSyncedTab();
    setMode("design");
    const lensWrap = standUpLens(
      lensRecord({
        mode: "source",
        preset: "code",
        reason: "The pane this one follows is showing Code — one document has one editor.",
        status: "unavailable",
      }),
    );

    renderCanvas(SECONDARY_PANE);
    await flush();

    expect(lensWrap.textContent).toContain("one document has one editor");
    expect(lensWrap.querySelector('[part="empty-detail"]')).toBeNull();
    expect(lensWrap.querySelector('[part="empty-action"]')).toBeNull();
    lensWrap.remove();
  });

  test("a derivation that is merely mid-resolve does NOT blank its stage", async () => {
    /* `reason` and not just `status`: a derivation is `unavailable` for one frame before the
       follow's rAF has run, and a stage that blanked on the status alone would flicker on every
       retarget. */
    openSyncedTab();
    setMode("design");
    const lensWrap = standUpLens(lensRecord({ media: null, reason: "", status: "unavailable" }));

    renderCanvas(SECONDARY_PANE);
    await flush();

    expect(lensWrap.querySelectorAll('[part="panel"]').length).toBeGreaterThan(0);
    lensWrap.remove();
  });

  test("a breakpoint lens draws ONE artboard — the one it names", async () => {
    /* `canvas-render.ts:1219`. Design mode draws every declared breakpoint side by side, so a lens
       that did not filter would be a second copy of the board it sits beside — which is precisely
       what the mutation makes it. */
    openSyncedTab({
      $media: { "--": "400px", tablet: "(min-width: 768px)", wide: "(min-width: 1200px)" },
      children: [{ tagName: "p", textContent: "Hi" }],
      tagName: "div",
    });
    setMode("design");
    const lensWrap = standUpLens(lensRecord({ media: "tablet" }));

    renderCanvas(PRIMARY_PANE);
    renderCanvas(SECONDARY_PANE);
    await flush();

    // The pane that owns the tab draws the whole board: base + two breakpoints.
    expect(stageEl().querySelectorAll('[part="panel"]')).toHaveLength(3);
    // The lens draws exactly the artboard it names.
    const lensHeaders = [...lensWrap.querySelectorAll('[part="panel-header"]')].map((h) =>
      h.textContent.trim(),
    );
    expect(lensHeaders).toHaveLength(1);
    expect(lensHeaders[0]).toContain("Tablet");
    lensWrap.remove();
  });

  /* …AND "BASE" IS AN ARTBOARD LIKE ANY OTHER. `media` is `null` for the base row, and the filter
     is keyed on the panel's NAME — which for base is the string `"base"`, not the absence of one.
     Read `lens.media ?? ""` instead of `lens.media ?? "base"` and the filter matches nothing, the
     `chosen.length > 0` fallback below it fires, and a Base lens quietly draws the WHOLE design
     board: three artboards in a pane the author asked for one. The fallback is right for a media
     the document has stopped declaring (the test below) and wrong here, and only the base row can
     tell the two apart. */
  test("a BASE breakpoint lens draws one artboard too — the fallback is not its answer", async () => {
    openSyncedTab({
      $media: { "--": "400px", tablet: "(min-width: 768px)", wide: "(min-width: 1200px)" },
      children: [{ tagName: "p", textContent: "Hi" }],
      tagName: "div",
    });
    setMode("design");
    const lensWrap = standUpLens(lensRecord({ media: null }));

    renderCanvas(PRIMARY_PANE);
    renderCanvas(SECONDARY_PANE);
    await flush();

    expect(stageEl().querySelectorAll('[part="panel"]')).toHaveLength(3);
    const lensHeaders = [...lensWrap.querySelectorAll('[part="panel-header"]')].map((h) =>
      h.textContent.trim(),
    );
    expect(lensHeaders).toHaveLength(1);
    expect(lensHeaders[0]).toContain("Base");
    lensWrap.remove();
  });

  test("a breakpoint the document has stopped declaring falls back to the whole board", async () => {
    openSyncedTab({
      $media: { "--": "400px", tablet: "(min-width: 768px)" },
      children: [{ tagName: "p", textContent: "Hi" }],
      tagName: "div",
    });
    setMode("design");
    const lensWrap = standUpLens(
      lensRecord({ media: "deleted-breakpoint", status: "unavailable" }),
    );

    renderCanvas(SECONDARY_PANE);
    await flush();

    expect(lensWrap.querySelectorAll('[part="panel"]')).toHaveLength(2);
    lensWrap.remove();
  });

  test("an unresolvable COMPANION explains itself instead of drawing a blank stage", async () => {
    /* FINDING 7. `derived.reason` was written by `applyDerivation`, tracked as a render input by
       `pane-context.ts` and read by nothing at all: choosing a preset whose rule does not resolve
       gave a pane with a derivation, no tabs, no strip chip and a blank stage that `paneIsEmpty`
       will not collapse. */
    openSyncedTab();
    const wrap = document.createElement("div");
    document.body.append(wrap);
    workspace.panes.push({
      activeTabId: null,
      derived: {
        kind: "companion",
        preset: "component",
        reason: "Select an element inside a component to see its definition.",
        resolved: null,
        sourcePaneId: PRIMARY_PANE,
        status: "unavailable",
      },
      id: SECONDARY_PANE,
      tabOrder: [],
    });
    registerCanvasSurface(SECONDARY_PANE, wrap);

    renderCanvas(SECONDARY_PANE);
    await flush();

    expect(wrap.textContent).toContain(
      "Select an element inside a component to see its definition.",
    );
    // Not the welcome screen — this pane is not empty, it is waiting.
    expect(renderWelcome.mock.calls.map(([target]) => target)).not.toContain(wrap);
    wrap.remove();
  });

  /* …AND WHEN THE DERIVATION HAS NO SENTENCE OF ITS OWN, the notice still has to say something.
     `derived.reason` is `""` for every non-`unavailable` answer, which is the state a fresh
     companion sits in for the frame between being published and its rule resolving: `loading`,
     no tab, no sentence. The `||` fallback is the only thing between that and an empty state with
     an empty message — a blank card in a pane the author just asked for, which reads as a broken
     stage rather than as one that is thinking. Both halves of the expression have a reader, so
     both need a test; the sentence half is the one above. */
  test("a derivation with no sentence yet still says what the pane is for", async () => {
    openSyncedTab();
    const wrap = document.createElement("div");
    document.body.append(wrap);
    workspace.panes.push({
      activeTabId: null,
      derived: {
        kind: "companion",
        preset: "layout",
        reason: "",
        resolved: null,
        sourcePaneId: PRIMARY_PANE,
        status: "loading",
      },
      id: SECONDARY_PANE,
      tabOrder: [],
    });
    registerCanvasSurface(SECONDARY_PANE, wrap);

    renderCanvas(SECONDARY_PANE);
    await flush();

    expect(wrap.textContent).toContain("Looking for something to show here…");
    expect(renderWelcome.mock.calls.map(([target]) => target)).not.toContain(wrap);
    wrap.remove();
  });
});

describe("git-diff · a comparison with no visual half", () => {
  /* All three of these were found in a browser, not by a test, and two of them could only be found
     there: happy-dom performs no layout, so a container that mounts at zero width looks identical
     to one that does not. */

  test("a non-document .json forces the Code view without storing a choice", async () => {
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: '{"name":"x","version":"2"}',
      filePath: "package.json",
      fileStatus: "M",
      originalContent: '{"name":"x","version":"1"}',
    };
    renderCanvas();
    await flush();
    // Code, though nobody chose it…
    expect(createdDiffEditors).toHaveLength(1);
    expect(canvasPanels.length).toBe(0);
    // …and the choice is not written, so the next document still opens Visual.
    expect(diffViewOf("primary")).toBe("visual");
  });

  test("a document that replaced a record compares as text, with no blank board", async () => {
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: '{"tagName":"div"}',
      filePath: "data/card.json",
      fileStatus: "M",
      originalContent: '{"name":"Lee"}',
    };
    renderCanvas();
    await flush();
    expect(createdDiffEditors).toHaveLength(1);
    expect(canvasPanels.length).toBe(0);
  });

  test("its change map is cleared, so the toolbar offers no dead Visual button", async () => {
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: "{}",
      filePath: "package.json",
      fileStatus: "M",
      originalContent: "{}",
    };
    renderCanvas();
    await flush();
    expect(diffChangeMapOf("primary")).toBeNull();
  });

  test("renderability is stored per pass, so a document after a .txt offers Visual again", async () => {
    /* The toolbar used to read "no change map" as "no visual half". Code entered first, or after a
       non-document file, leaves no map while the document still has a visual half to go back to. */
    openSyncedTab();
    setMode("git-diff");
    setDiffView("primary", "code");
    ctx.gitDiffState = {
      currentContent: "b",
      filePath: "notes.txt",
      fileStatus: "M",
      originalContent: "a",
    };
    renderCanvas();
    await flush();
    expect(diffRenderableOf("primary")).toBe(false);

    ctx.gitDiffState = {
      currentContent: '{"tagName":"div"}',
      filePath: "/project/index.json",
      fileStatus: "M",
      originalContent: '{"tagName":"section"}',
    };
    renderCanvas();
    await flush();
    // Still Code (the author's choice), still no map, and the file DOES have a visual half.
    expect(diffViewOf("primary")).toBe("code");
    expect(diffChangeMapOf("primary")).toBeNull();
    expect(diffRenderableOf("primary")).toBe(true);
  });

  test("the mount guard agrees with the branch that built its container", async () => {
    /* The guard used to ask only "did the author choose Code", while the branch asked "is there a
       visual half OR did they choose Code". For a file with no visual half the branch built the
       container and the guard then refused to mount into it: an empty stage and no error. */
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: "b",
      filePath: "notes.txt",
      fileStatus: "M",
      originalContent: "a",
    };
    renderCanvas();
    await flush();
    expect(createdDiffEditors).toHaveLength(1);
    expect(createdDiffEditors[0]!.getModel()?.original.getValue()).toBe("a");
  });

  test("a modification wears a different face on each artboard", async () => {
    // Marked identically on both, it read as "added" on the left: the green of the added colour
    // Over the very text being replaced.
    openSyncedTab();
    setMode("git-diff");
    ctx.gitDiffState = {
      currentContent: JSON.stringify({
        children: [{ tagName: "p", textContent: "after" }],
        tagName: "div",
      }),
      filePath: "/project/index.json",
      fileStatus: "M",
      originalContent: JSON.stringify({
        children: [{ tagName: "p", textContent: "before" }],
        tagName: "div",
      }),
    };
    renderCanvas();
    await flush();
    const kinds = mountCalls
      .slice(-2)
      .map((c) => (c.diffMarks ?? []).map((m: { kind: string }) => m.kind));
    expect(kinds[0]).toEqual(["modified-before"]);
    expect(kinds[1]).toEqual(["modified-after"]);
  });
});

const { openWorkspaceHome } = await import("../src/workspace/workspace-home");

describe("git-diff · Publish › Review changes", () => {
  /** The Publish home, showing a comparison, as the review controller leaves it. */
  function reviewHome(path: string) {
    resetWorkspaceWithTab();
    const home = openWorkspaceHome("publish");
    setMode("git-diff");
    shell.publish.selected = path;
    return home;
  }

  afterEach(() => {
    shell.publish.selected = null;
  });

  test("frames the comparison between the list and the publish column, as a view of the file", async () => {
    reviewHome("pages/about.json");
    ctx.gitDiffState = {
      currentContent: JSON.stringify({
        children: [{ tagName: "p", textContent: "new" }],
        tagName: "div",
      }),
      filePath: "pages/about.json",
      fileStatus: "M",
      originalContent: JSON.stringify({
        children: [{ tagName: "p", textContent: "old" }],
        tagName: "div",
      }),
    };
    mountCalls.length = 0;
    renderCanvas();
    await flush(6);
    expect(stageEl().querySelector('[part="review-layout"]')).not.toBeNull();
    const headers = [...stageEl().querySelectorAll('[part="panel-header"]')].map((h) =>
      h.textContent.trim(),
    );
    expect(headers).toEqual(["Last published", "After publishing"]);
    // The pane's own tab is the Publish home, which has no path; the boards are views of the file.
    expect(mountCalls.map((call) => call.viewPath)).toEqual([
      "pages/about.json",
      "pages/about.json",
    ]);
    // The boards are measured against the middle column, not the pane.
    expect(surfaceForPane("primary").viewport?.getAttribute("part")).toBe("review-frame");
    // The regions are filled by the Publish workspace.
    expect(stageEl().querySelector('[part="review-changes"] [part="review-list"]')).not.toBeNull();
    // The home never falls back to Design for want of a comparison.
    expect(ctx.setCanvasMode).not.toHaveBeenCalled();
  });

  test("a change still being read, or with no comparison, draws the notice instead", async () => {
    reviewHome("public/hero.jpg");
    ctx.gitDiffState = null;
    renderCanvas();
    await flush(6);
    expect(stageEl().querySelector('[part="review-notice"]')).not.toBeNull();
    expect(canvasPanels.length).toBe(0);
    expect(ctx.setCanvasMode).not.toHaveBeenCalled();

    // A comparison of ANOTHER file in hand is not this change's: still the notice.
    ctx.gitDiffState = {
      currentContent: "{}",
      filePath: "pages/index.json",
      fileStatus: "M",
      originalContent: "{}",
    };
    renderCanvas();
    await flush(6);
    expect(stageEl().querySelector('[part="review-notice"]')).not.toBeNull();
  });

  test("the Code half stands in the same frame", async () => {
    reviewHome("styles/site.css");
    ctx.gitDiffState = {
      currentContent: "a{}",
      filePath: "styles/site.css",
      fileStatus: "M",
      originalContent: "b{}",
    };
    renderCanvas();
    await flush(6);
    expect(
      stageEl().querySelector('[part="review-frame"] [part="diff-code-editor"]'),
    ).not.toBeNull();
  });

  test("a plain comparison in the same pane lets the review regions go", async () => {
    reviewHome("pages/about.json");
    ctx.gitDiffState = {
      currentContent: "{}",
      filePath: "pages/about.json",
      fileStatus: "M",
      originalContent: "{}",
    };
    renderCanvas();
    await flush(6);
    openSyncedTab();
    setMode("git-diff");
    renderCanvas();
    await flush(6);
    expect(stageEl().querySelector('[part="review-layout"]')).toBeNull();
  });
});
