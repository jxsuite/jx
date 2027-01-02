/**
 * Studio shell (C7): import-time bootstrap and private callbacks of src/studio.ts.
 *
 * Studio.ts is a side-effect module: it wires panel modules together and never exports anything.
 * Heavy leaf modules (monaco, canvas renderer/patcher, toolbar, shortcuts, welcome screen, block
 * action bar, statusbar) are mocked so their init/mount calls capture the private studio callbacks
 * (navigateToComponent, openRecentProject, closeFunctionEditor, ...), which the tests then drive
 * directly.
 */
import { flush, installMockPlatform, resetStudioState, topDialog } from "./harness";
import { nothing } from "lit-html";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { notifyModule } from "./notify-mock";
import type { NotifyCall } from "./notify-mock";
import { projectState } from "../src/state";
import { beginProjectOpening, isOpeningProject } from "../src/project-opening";
import {
  activateTab,
  activeTab,
  closeAllTabs,
  closePane,
  focusPane,
  openTab,
  paneById,
  PRIMARY_PANE,
  SECONDARY_PANE,
  splitRight,
  workspace,
} from "../src/workspace/workspace";
import { setPaneDerivation } from "../src/workspace/pane-derive";
import { surfaceForPane } from "../src/canvas/canvas-surface";
import { view } from "../src/view";
import { bufferWrites } from "../src/services/monaco-buffer";
import { shell } from "../src/shell";
import { resetZoom } from "../src/canvas/canvas-utils";
import { getCssInitialMap } from "../src/panels/style-utils";
import type { Tab } from "../src/tabs/tab";
import type { PaneDerivation } from "../src/workspace/workspace";
import type { JxMutableNode, JxPath } from "@jxsuite/schema/types";
import type { FsEvent } from "../src/types";
import type { ToolbarCtx } from "../src/surfaces/commandbar";
import type { PaneContextCtx } from "../src/panels/pane-context";
import type { initWelcome } from "../src/surfaces/welcome";
import type { initBlockActionBar } from "../src/panels/block-action-bar";
import type { initCanvasRender } from "../src/canvas/canvas-render";
import type { initCanvasPatcher } from "../src/canvas/canvas-patcher";
import type { NavigatorPanelDeps } from "../src/panels/panel-registry";
import type { SourceControlDeps } from "../src/publish/source-control";
import type { ProjectOpenTarget, StageContext, StudioCommandHooks } from "../src/editor/shortcuts";
import type { CommandRegistry } from "../src/commands/registry";
import type { CommandArgValues } from "../src/commands/command-args";
import type { CommandContext } from "../src/commands/context";
import type { CollabParser } from "../src/collab/collab-session";
import type { MonacoBuffer } from "../src/services/monaco-buffer";

// ─── Global stubs (must exist before studio.ts is imported) ──────────────────

globalThis.requestIdleCallback = (cb: IdleRequestCallback) =>
  Number(setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 0));
globalThis.cancelIdleCallback = (id: number) => clearTimeout(id);

const noop = () => {
  /* Stub */
};
/** A stub stream has no listeners, so no event it is handed is ever dispatched. */
const dispatchNothing = () => false;
/** An inert `EventSource`: whole enough to stand in for the global, and never opening a stream. */
class StubEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = 0;
  withCredentials = false;
  url: string;
  onopen: EventSource["onopen"] = null;
  onmessage: EventSource["onmessage"] = null;
  onerror: EventSource["onerror"] = null;
  addEventListener = noop;
  removeEventListener = noop;
  dispatchEvent = dispatchNothing;
  close = noop;
  constructor(url: string | URL) {
    this.url = String(url);
  }
}
globalThis.EventSource = StubEventSource;

// Keeping Bun's `preconnect` makes the stub a whole `fetch`.
globalThis.fetch = Object.assign(async () => new Response("{}", { status: 404 }), {
  preconnect: globalThis.fetch.preconnect,
});

// ─── Shell DOM scaffold (initShellRefs queries these at import time) ──────────

document.body.innerHTML = `
  <div id="app">
    <div id="toolbar"></div>
    <div id="pane-grid"></div>
    <div id="activity-bar"></div>
    <div id="left-panel"></div>
    <div id="resize-left" part="dock-handle"></div>
    <div id="resize-right" part="dock-handle"></div>
    <div id="right-panel"></div>
    <div id="statusbar"></div>
  </div>
  <div id="layer-popover"></div>
  <div id="layer-modal"></div>
  <div id="layer-dialog"></div>
`;

// ─── Captured wiring contexts ─────────────────────────────────────────────────

let toolbarCtx: any = null;
let paneCtx: any = null;
let welcomeCtx: any = null;
interface AddRepositoryDeps {
  onAdded?: (root: string) => void;
}
let addRepositoryDeps: AddRepositoryDeps | null = null;
let blockBarCtx: any = null;
let canvasRenderCtx: any = null;
let canvasPatcherCtx: any = null;
let shortcutsGet: StageContext | null = null;
let shortcutHooks: StudioCommandHooks | null = null;

const statusMessages: string[] = [];
/** Records WHICH pane each render was scheduled for — the effects are per-pane now. */
const scheduleCanvasRenderMock = mock((_paneId?: string) => {});
const renderCanvasMock = mock(() => {});
let consumePatchedReturn = false;
const consumePatchedMock = mock((_doc: JxMutableNode, _paneId?: string) => consumePatchedReturn);
const newProjectResult: { root: string } | null = null;
const addRepoResult: { root: string } | null = null;
let pickerEnabled = false;
let pickerResult: { root: string } | null = null;

void mock.module("../src/services/monaco-setup.js", () => ({}));

void mock.module("monaco-editor/editor", () => ({
  KeyCode: {},
  KeyMod: {},
  MarkerSeverity: { Error: 8, Warning: 4 },
  Uri: { parse: (u: string) => ({ toString: () => u }) },
  editor: { setModelMarkers: mock(() => {}) },
  languages: {
    register: () => {},
    setLanguageConfiguration: () => ({ dispose: () => {} }),
    setMonarchTokensProvider: () => ({ dispose: () => {} }),
    CompletionItemKind: { Function: 1, Property: 9, Variable: 4 },
    registerCompletionItemProvider: mock(() => ({ dispose: noop })),
  },
}));

const renderStatusbarMock = mock(() => {});

/* The bottom dock, mocked for the same reason as the statusbar and the toolbar below: this file
   tests the SHELL BOOTSTRAP, and the dock is a leaf panel with a Monaco instance behind it.
   It became necessary when the frame moved into src/shell/tree.ts — the fixture this file used to
   paste had no `#bottom-dock` in it, so the dock silently never rendered here, and its afterRender
   hook now finds the stub editors these tests hand to `view.functionEditor` and disposes it. The
   dock's own behaviour is tests/bottom-dock.test.ts's subject, not this file's. */
void mock.module("../src/panels/bottom-dock.ts", () => ({
  BOTTOM_DOCK_SELECTOR: "#bottom-dock",
  activeBottomPanel: mock(() => null),
  bottomDockValues: mock(() => ({ bodyRegion: "", tab: "", tabId: "", tabs: [] })),
  bottomPanelSet: mock(() => []),
  bottomTabLabel: mock(() => ""),
  mountBottomDock: mock(() => {}),
  registerBottomPanels: mock(() => {}),
  renderBottomDock: mock(() => {}),
  unmountBottomDock: mock(() => {}),
  visibleBottomPanels: mock(() => []),
}));

void mock.module("../src/surfaces/statusbar.ts", () => ({
  mountStatusbar: mock(() => {}),
  renderStatusbar: renderStatusbarMock,
  unmountStatusbar: mock(() => {}),
}));

/** Every notification, with its severity and options — the keyed ones need more than a string. */
const notifyCalls: NotifyCall[] = [];
void mock.module("../src/services/notify.ts", () =>
  notifyModule((call) => {
    notifyCalls.push(call);
    statusMessages.push(call.message);
  }),
);

/** Calls the `view.openInBrowser` hook forwards to the toolbar's own implementation. */
const openInBrowserRuns = mock(() => {});

void mock.module("../src/surfaces/commandbar.ts", () => ({
  mount: (_el: HTMLElement, ctx: ToolbarCtx) => {
    toolbarCtx = ctx;
  },
  render: mock(() => {}),
  runOpenInBrowser: openInBrowserRuns,
  unmount: mock(() => {}),
}));

/** The pane chrome's repaint, which the diff's Visual/Code switch is wired to. */
const paneChromeRenderMock = mock(() => {});

void mock.module("../src/panels/pane-context.ts", () => ({
  // The grid hands every cell its chrome host, so this is on the boot's import graph.
  attachPaneChromeHost: mock(() => {}),
  mount: (_el: HTMLElement, ctx: PaneContextCtx) => {
    paneCtx = ctx;
  },
  render: paneChromeRenderMock,
  // The bar's memo of a `$paths` enumeration is keyed on the project's file listing, so the boot
  // Drops it beside the other three derived caches when a watcher event lands.
  resetParamValues: mock(() => {}),
  unmount: mock(() => {}),
}));

void mock.module("../src/surfaces/welcome.ts", () => ({
  initWelcome: (ctx: Parameters<typeof initWelcome>[0]) => {
    welcomeCtx = ctx;
  },
  renderWelcome: mock(() => {}),
}));

void mock.module("../src/editor/shortcuts.ts", () => ({
  focusActivePane: () => {},
  settleKeyboard: () => {},
  // The registry is the first argument; the STAGE-context reader is the second — it takes a
  // Surface now, because a wheel belongs to the stage the pointer is over rather than to the
  // Focused pane.
  initShortcuts: (_registry: CommandRegistry, get: StageContext) => {
    shortcutsGet = get;
  },
  // The grid installs one disposer per cell; the fixture only has to hand one back.
  installStageGestures: () => () => {},
  registerStudioCommands: (_registry: CommandRegistry, hooks: StudioCommandHooks) => {
    shortcutHooks = hooks;
  },
}));

/* The bar's two suppression doors, as the shell sees them: the chrome pointerdown that hides it and
   the canvas-pointerdown release the bootstrap injects into the host. What each one DOES is the
   bar's own test file's business; this file owns the wiring. */
const suppressBarMock = mock(() => {});
const releaseBarMock = mock(() => {});
/** The exemption question the guard asks of every pointerdown's target. */
const isEditChromeTargetMock = mock((_target: EventTarget | null) => editChromeTarget);
/** Whether the next pointerdown lands on edit-session chrome (the bar, its menus, the slash menu). */
let editChromeTarget = false;

void mock.module("../src/panels/block-action-bar.ts", () => ({
  // The Outline's row actions render through `commandIcon`, and the Navigator now reaches
  // Layers through the panel registry, so the mock has to carry it.
  // The Outline's row actions render through these, and the Navigator now reaches Layers
  // Through the panel registry, so the mock has to carry them.
  commandIcon: mock(() => nothing),
  commandTooltip: mock(() => ""),
  runCommand: mock(() => {}),
  selectionCommandRegistry: mock(() => ({ forPlacement: () => [] })),
  showCommandOverflow: mock(() => {}),
  withCommandTarget: mock((_path: JxPath, fn: () => void) => fn()),
  dismissBlockActionBar: mock(() => {}),
  dismissLinkPopover: mock(() => {}),
  initBlockActionBar: (ctx: Parameters<typeof initBlockActionBar>[0]) => {
    blockBarCtx = ctx;
  },
  // The inline-format family, composed into the app-wide registry by the bootstrap. A mock that
  // Stops at the exports one caller uses fails the boot at IMPORT time.
  blockBarCommands: mock(() => []),
  formatCommands: mock(() => []),
  isEditChromeTarget: isEditChromeTargetMock,
  registerSelectionCommands: mock(() => {}),
  releaseBlockActionBar: releaseBarMock,
  renderBlockActionBar: mock(() => {}),
  returnFocusToCanvas: mock(() => {}),
  suppressBlockActionBar: suppressBarMock,
}));

void mock.module("../src/canvas/canvas-render.ts", () => ({
  initCanvasRender: (ctx: Parameters<typeof initCanvasRender>[0]) => {
    canvasRenderCtx = ctx;
  },
  redefineElementOnCanvases: mock(() => 0),
  replaceCanvasRealms: mock(() => Promise.resolve()),
  registerSelectionSetCommand: mock(() => {}),
  renderCanvas: renderCanvasMock,
  renderOverlays: mock(() => {}),
  scheduleCanvasRender: scheduleCanvasRenderMock,
}));

void mock.module("../src/canvas/canvas-patcher.ts", () => ({
  applyPatchBatch: mock(() => {}),
  classifyOps: mock(() => ({ patchable: false, reason: "mock" })),
  consumePatchedDocument: consumePatchedMock,
  escalateToFullRender: mock(() => {}),
  initCanvasPatcher: (ctx: Parameters<typeof initCanvasPatcher>[0]) => {
    canvasPatcherCtx = ctx;
  },
}));

void mock.module("../src/new-project/new-project-modal.ts", () => ({
  closeNewProjectModal: mock(() => {}),
  openNewProjectModal: mock(async () => newProjectResult),
  registerNewProjectCommands: mock(() => {}),
}));

void mock.module("../src/new-project/add-repo-modal.ts", () => ({
  openAddRepoModal: mock(async () => addRepoResult),
  openProjectPickerModal: mock(async () => pickerResult),
  platformSupportsAddRepo: mock(() => true),
  platformUsesRepoPicker: mock(() => pickerEnabled),
  registerAddRepositoryCommands: mock((_registry: CommandRegistry, deps?: AddRepositoryDeps) => {
    addRepositoryDeps = deps ?? null;
  }),
}));

// Capture the left-panel mount ctx (setGitDiffState / renderCanvas / cloneRepository arrows).
let leftPanelCtx: any = null;
void mock.module("../src/panels/left-panel.ts", () => ({
  mount: (ctx: NavigatorPanelDeps) => {
    leftPanelCtx = ctx;
  },
  render: mock(() => {}),
  unmount: mock(() => {}),
}));

// Wrap source-control: capture what the bootstrap injects (`setSourceControlDeps`) while the real
// Flow still receives it. NB: mock.module rebinds the live namespace too, so snapshot FIRST.
const sourceControlSnapshot = { ...(await import("../src/publish/source-control")) };
let sourceControlDeps: SourceControlDeps | null = null;
void mock.module("../src/publish/source-control.ts", () => ({
  ...sourceControlSnapshot,
  setSourceControlDeps: (deps: SourceControlDeps) => {
    sourceControlDeps = deps;
    sourceControlSnapshot.setSourceControlDeps(deps);
  },
}));

// Wrap iframe-host: capture the stylebook hit handler and make the edit snapshot controllable
// (the pointerdown commit guard needs an "editing" session without a real iframe host).
// NB: mock.module rebinds the live namespace too, so snapshot the actual exports FIRST.
const iframeHostSnapshot = { ...(await import("../src/canvas/iframe-host")) };
let stylebookHit: ((tag: string | null, media: string | null) => void) | null = null;
let editingOverride = false;
/** What the bootstrap injected as the canvas-pointerdown signal (the bar's suppression release). */
let canvasPointerDown: (() => void) | null = null;
const commitEditMock = mock(() => {});
void mock.module("../src/canvas/iframe-host.ts", () => ({
  ...iframeHostSnapshot,
  commitActiveEditSession: commitEditMock,
  setCanvasPointerDownHandler: (fn: (() => void) | null) => {
    canvasPointerDown = fn;
    iframeHostSnapshot.setCanvasPointerDownHandler(fn);
  },
  getEditSnapshot: () =>
    editingOverride ? { editing: true, snapshot: null } : iframeHostSnapshot.getEditSnapshot(),
  setStylebookHitHandler: (fn: (tag: string | null, media: string | null) => void) => {
    stylebookHit = fn;
    iframeHostSnapshot.setStylebookHitHandler(fn);
  },
}));

// Wrap collab-session: capture the source parser studio injects at init.
const collabSnapshot = { ...(await import("../src/collab/collab-session")) };
let collabParser: CollabParser | null = null;
/** The freeze notifier studio injects — the other half of the same injection. */
let collabNotifier: ((message: string) => void) | null = null;
void mock.module("../src/collab/collab-session.ts", () => ({
  ...collabSnapshot,
  configureCollabNotifier: (fn: ((message: string) => void) | null) => {
    collabNotifier = fn;
    collabSnapshot.configureCollabNotifier(fn);
  },
  configureCollabParser: (fn: CollabParser | null) => {
    collabParser = fn;
    collabSnapshot.configureCollabParser(fn);
  },
}));

// ─── Platform (must be registered before import so devserver PAL is skipped) ──

const CARD_DOC = JSON.stringify({ children: [], tagName: "my-card" });

/**
 * The backend watcher the bootstrap's `ensureFsSync()` subscribes to.
 *
 * Held here so a test can fire an event at the real subscription the boot installed, rather than
 * building a second one — `startFsSync` returns an inert no-op when the platform has no watcher,
 * and an inert subscription proves nothing about what the boot wired into it.
 */
let fsWatcher: ((events: FsEvent[]) => void) | null = null;

const { platform, state } = installMockPlatform(
  {
    subscribeFileEvents: (handler) => {
      fsWatcher = handler;
      return () => {
        fsWatcher = null;
      };
    },
  },
  {
    "components/card.json": CARD_DOC,
    "components/empty.json": "",
    "pages/a.json": JSON.stringify({ children: [], tagName: "main" }),
    "project.json": JSON.stringify({ name: "Recent Project" }),
  },
);

await import("../src/studio");
const { layoutPickerEntries } = await import("../src/panels/head-panel");

await flush();

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Whether `openRecentProject` has run to completion.
 *
 * It used to be `statusMessages.includes("Opened project: …")` — the project's NAME is permanent
 * state in the status bar's PROJECT field now, so the completion signal is the state itself.
 */
function recentProjectOpened(): boolean {
  return projectState?.name === "Recent Project";
}

/** Poll until cond() is true (bounded), flushing microtasks between checks. */
async function waitFor(cond: () => boolean, tries = 40): Promise<void> {
  for (let i = 0; i < tries && !cond(); i++) {
    await flush(1);
  }
}

function openShellTab(doc?: JxMutableNode, opts: Partial<Parameters<typeof openTab>[0]> = {}): Tab {
  closeAllTabs();
  return openTab({
    document: doc ?? { children: [{ tagName: "p", textContent: "Hi" }], tagName: "div" },
    documentPath: "pages/current.json",
    id: "shell-tab",
    ...opts,
  });
}

/** Two multi-mode tabs, so a `splitRight()` puts one in each pane. `[primary, secondary]`. */
function openTwoShellTabs(): [Tab, Tab] {
  const modes = ["edit", "design", "source", "git-diff"];
  const home = openShellTab(undefined, { capabilities: { modes } });
  const away = openTab({
    capabilities: { modes },
    document: { children: [{ tagName: "p", textContent: "Away" }], tagName: "div" },
    documentPath: "pages/away.json",
    id: "shell-tab-away",
  });
  return [home, away];
}

/** The lens a pane is deriving, or null when it holds a companion or nothing at all. */
function lensOf(paneId: string): Extract<PaneDerivation, { kind: "lens" }> | null {
  const derived = paneById(paneId)?.derived;
  return derived?.kind === "lens" ? derived : null;
}

/** The members of a Monaco function editor these tests hand the shell. */
interface FunctionEditorStub {
  dispose?: () => void;
  getValue: () => string;
  getModel?: () => object | null;
  hasTextFocus?: () => boolean;
  _editingTab?: Tab | null;
}

/** Hand a stub to the shell as the dock's function editor, returning the handle it now holds. */
function installFunctionEditor(stub: FunctionEditorStub): NonNullable<typeof view.functionEditor> {
  /* SAFETY: every path these tests drive reads only the stub's members off the editor:
     `closeFunctionEditor` (getValue, the optional `_commitBody` and `_writes`, then `dispose`
     through `disposeFunctionEditor`) and the quit gate's `tabBufferUnsaved` (getModel,
     `_editingTab`, `_writes`). No test here mounts, lays out or decorates the editor, which is
     everything else the Monaco type declares. */
  const editor = stub as NonNullable<typeof view.functionEditor>;
  view.functionEditor = editor;
  return editor;
}

beforeEach(() => {
  closeAllTabs();
  resetStudioState();
  statusMessages.length = 0;
  scheduleCanvasRenderMock.mockClear();
  consumePatchedMock.mockClear();
  consumePatchedReturn = false;
  view.functionEditor = null;
  surfaceForPane("primary").panX = 0;
  surfaceForPane("primary").panY = 0;
  surfaceForPane("primary").needsCenter = true;
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("bootstrap", () => {
  test("captures wiring contexts for every mocked panel module", () => {
    expect(toolbarCtx).not.toBeNull();
    expect(paneCtx).not.toBeNull();
    expect(welcomeCtx).not.toBeNull();
    expect(blockBarCtx).not.toBeNull();
    expect(canvasRenderCtx).not.toBeNull();
    expect(canvasPatcherCtx).not.toBeNull();
    expect(shortcutsGet).not.toBeNull();
  });

  /*
   * This used to read "renders tag-name datalist and populates css-props via
   * requestIdleCallback", and it was the only reader either datalist ever had. A `<datalist>` is
   * reached through a `list="<id>"` on a control, and nothing in the package has carried one since
   * the Inspector's inputs became documents — so the boot was appending a hidden host to the body,
   * painting six hundred `<option>`s into it a frame later, and querying them back for nobody. Both
   * are gone, and what is asserted instead is the half of "the boot wires webdata" that has a
   * reader: the CSS initial-value map the Style tab consults to tell a set property from a
   * defaulted one.
   */
  test("hands webdata to the CSS initial-value map, and paints no autocomplete source for it", () => {
    expect(getCssInitialMap().size).toBeGreaterThan(0);
    expect(getCssInitialMap().get("color")).toBeDefined();
    expect(document.querySelector("datalist")).toBeNull();
  });

  test("probed the platform for a root project at import time", () => {
    expect(state.calls.some((c) => c[0] === "probeRootProject")).toBe(true);
  });
});

describe("canvas mode", () => {
  test("getCanvasMode defaults to design when no tab is open", () => {
    expect(toolbarCtx.getCanvasMode()).toBe("design");
  });

  test("setCanvasMode writes through to the tab it is GIVEN", () => {
    const tab = openShellTab();
    toolbarCtx.setCanvasMode(tab, "code");
    expect(tab.session.ui.canvasMode).toBe("code");
    expect(toolbarCtx.getCanvasMode()).toBe("code");
  });

  test("setCanvasMode writes the UNFOCUSED pane's tab when that is the tab it is handed", () => {
    /* The signature IS the fix. It used to take only a mode and open with `activeTab.value`, so
       every caller wrote whichever pane had focus — and the pane context bar, drawn once per pane
       from `tabOfPane(paneId)`, is a caller. Clicking "Code" in the SIDE pane's Editor picker moved
       the PRIMARY's document into the Code editor and left the side pane drawing Design. */
    const [home, away] = openTwoShellTabs();
    splitRight();
    expect(workspace.activePaneId).toBe(SECONDARY_PANE);
    expect(paneById(SECONDARY_PANE)!.activeTabId).toBe(away.id);

    // The tab in the pane the keyboard is NOT in.
    toolbarCtx.setCanvasMode(home, "source");

    expect(home.session.ui.canvasMode).toBe("source");
    expect(away.session.ui.canvasMode).not.toBe("source");
    // And the focused pane's own read is untouched — the two answers are allowed to differ now.
    expect(toolbarCtx.getCanvasMode()).toBe(away.session.ui.canvasMode);
  });

  test("setCanvasMode is a no-op without a tab", () => {
    expect(() => toolbarCtx.setCanvasMode(null, "code")).not.toThrow();
  });

  test("leaving git-diff mode clears gitDiffState", () => {
    const tab = openShellTab();
    toolbarCtx.setCanvasMode(tab, "git-diff");
    canvasRenderCtx.setGitDiffState({ path: "a.json" });
    expect(canvasRenderCtx.gitDiffState).toEqual({ path: "a.json" });
    toolbarCtx.setCanvasMode(tab, "design");
    expect(canvasRenderCtx.gitDiffState).toBeNull();
  });

  test("the git-diff check reads the TAB being moved, not the focused pane", () => {
    /* `if (getCanvasMode() === "git-diff")` asked the focused pane. So moving the PRIMARY's tab out
       of some other mode, while the side pane sat in git-diff, threw away the diff the side pane
       was still drawing — and moving the side pane's tab out of git-diff while the primary was in
       Design left `shell.git.diffState` alive with nothing showing it. */
    const [home, away] = openTwoShellTabs();
    splitRight();
    toolbarCtx.setCanvasMode(away, "git-diff");
    canvasRenderCtx.setGitDiffState({ path: "side.json" });

    // The PRIMARY's tab moves. It was never in git-diff, so the side pane's diff must survive.
    toolbarCtx.setCanvasMode(home, "design");
    expect(canvasRenderCtx.gitDiffState).toEqual({ path: "side.json" });

    // The tab that IS in git-diff moving out of it is what clears it.
    toolbarCtx.setCanvasMode(away, "design");
    expect(canvasRenderCtx.gitDiffState).toBeNull();
  });

  /*
   * The cap on the side pane is a fact about a PANE, so the writer asks it too. Enforced only at
   * the split, it was one context-bar click from being undone: a tab moved into the side pane could
   * be switched straight back to Design, putting a second live Canvas host in the pane the cap
   * exists to keep cheap.
   */
  test("setCanvasMode does not care WHICH pane the tab is in — the kind cap is lifted", () => {
    /* This used to be a refusal. `splitRight` capped the tab to Code on its way across and
       `setCanvasMode` refused Design back, because the side pane hosted only the cheap editor
       kinds. Both halves are deleted: `panels/pane-grid.ts` draws a live stage per pane, so the
       mode a document declares is the whole answer wherever the document is. */
    const tab = openShellTab(undefined, { capabilities: { modes: ["edit", "design", "source"] } });
    const before = tab.session.ui.canvasMode;
    splitRight();
    expect(workspace.activePaneId).toBe(SECONDARY_PANE);
    // The split moved it AS IT WAS — no rewrite of the mode on the way over.
    expect(tab.session.ui.canvasMode).toBe(before);
    toolbarCtx.setCanvasMode(tab, "design");
    expect(tab.session.ui.canvasMode).toBe("design");
    // And the same call still goes through back in the primary.
    closePane(SECONDARY_PANE);
    toolbarCtx.setCanvasMode(tab, "source");
    expect(tab.session.ui.canvasMode).toBe("source");
  });

  test("entering git-diff mode preserves gitDiffState", () => {
    const tab = openShellTab();
    canvasRenderCtx.setGitDiffState({ path: "b.json" });
    toolbarCtx.setCanvasMode(tab, "git-diff");
    expect(canvasRenderCtx.gitDiffState).toEqual({ path: "b.json" });
    canvasRenderCtx.setGitDiffState(null);
  });
});

/* The background-click deselect is no longer the bootstrap's, so it is no longer tested here.
   It compared against the app's one `#canvas-wrap` and one `view.panzoomWrap` and cleared
   `activeTab`'s selection — three reads that all name the FOCUSED pane rather than the pane that
   was clicked. It is a stage gesture, installed per cell by `editor/shortcuts.ts`'s
   `installStageGestures`, and `tests/shortcuts.test.ts` owns it. */

/* There is no "the single stage follows the focused pane" block, because the stage no longer
   follows anything. It proved that `studio.ts` re-answered "which pane owns `#canvas-wrap`" on
   every focus move — the workaround for a shell with one stage and a model with two panes.
   `panels/pane-grid.ts` builds a cell per pane and registers its stage as part of building it, so
   the question has a static answer and `tests/pane-grid.test.ts` is where it is asked. */

describe("navigateToComponent", () => {
  test("opens the component BESIDE the page, as a preview tab, without taking the keyboard", async () => {
    const parent = openShellTab();
    parent.session.selection = [["children", 0]];
    await blockBarCtx.navigateToComponent("components/card.json");

    // The parent is still open, still on its own document, still holding its selection.
    expect(parent.documentPath).toBe("pages/current.json");
    expect(parent.session.selection).toEqual([["children", 0]]);

    /* TO THE SIDE. §14.2 says drilling in opens to the side, and the chain `openFileInTab →
       openTab → activePane()` opened it in place instead — over the page it is teaching about. */
    expect(workspace.panes.map((pane) => pane.tabOrder)).toEqual([
      ["shell-tab"],
      ["components/card.json"],
    ]);
    const side = workspace.panes[1]!;
    expect(side.activeTabId).toBe("components/card.json");

    /* AND THE FOCUS FOLLOWS. "Edit component" is a gesture, not a read: the author asked to edit
       the component, so the pane it lands in takes the keyboard — the opposite of the earlier rule,
       which protected a FOLLOWING pane (`pane.derive { preset: "component" }`, `focus: false`). */
    expect(workspace.activePaneId).toBe(SECONDARY_PANE);
    expect(workspace.activeTabId).toBe("components/card.json");

    const child = workspace.tabs.get("components/card.json")!;
    expect(child.documentPath).toBe("components/card.json");
    // A PREVIEW tab: drilling in is browsing, so the second drill-in takes the same slot.
    expect(child.preview).toBe(true);
    expect(child.doc.document.tagName).toBe("my-card");
    expect(shell.leftTab).toBe("layers");
  });

  test("records the document it was drilled in from", async () => {
    openShellTab();
    await blockBarCtx.navigateToComponent("components/card.json");
    const child = workspace.tabs.get("components/card.json")!;
    expect(child.session.openedFrom).toEqual({
      documentPath: "pages/current.json",
      tabId: "shell-tab",
    });
  });

  test("drilling into an already-open component leaves it exactly where it is", async () => {
    openShellTab();
    await blockBarCtx.navigateToComponent("components/card.json");
    const child = workspace.tabs.get("components/card.json")!;
    activateTab("shell-tab");
    await blockBarCtx.navigateToComponent("components/card.json");
    // Still one tab, still one copy of the id, still in the side pane. The tab is already its
    // Pane's active tab, so nothing MOVES — but the open is a gesture, so `activateTab` still
    // Follows the keyboard there.
    expect(workspace.tabs.get("components/card.json")).toBe(child);
    expect(workspace.panes[1]!.tabOrder).toEqual(["components/card.json"]);
    expect(workspace.activePaneId).toBe(SECONDARY_PANE);
  });

  /* {@link receivingPane}, not `paneBeside`. "Edit definition" is an ordinary tab, and the pane
     beside this one may be a LENS — which owns no tab by invariant D2, so the open landed in a
     `tabOrder` that `tabOfPane` hops straight past. The read-back below then got the SOURCE tab,
     `opened.documentPath !== componentPath`, and the one relationship this function exists to
     record (§14.2) was skipped without a sound; `applyDerivation` handed the tab back on its next
     frame, so the definition ended up behind the page in the primary's strip. Both halves are
     asserted, because the tab moving is what makes the missing `openedFrom` invisible. */
  test("drilling in RELEASES a lens beside the page, so the definition lands in a real pane", async () => {
    const parent = openShellTab();
    openTab({ document: { tagName: "div" }, documentPath: "pages/side.json", id: "side-tab" });
    splitRight();
    focusPane(PRIMARY_PANE);
    setPaneDerivation(SECONDARY_PANE, {
      diff: null,
      kind: "lens",
      media: null,
      mode: "source",
      preset: "code",
      reason: "",
      sourcePaneId: PRIMARY_PANE,
      status: "ready",
      zoom: 1,
    });

    await blockBarCtx.navigateToComponent("components/card.json");

    // The projection is over, and the pane it was borrowing owns the definition.
    expect(paneById(SECONDARY_PANE)!.derived).toBeNull();
    expect(paneById(SECONDARY_PANE)!.tabOrder).toContain("components/card.json");
    // …and §14.2's relationship was recorded, which is the half a lens made unobservable.
    expect(workspace.tabs.get("components/card.json")!.session.openedFrom).toEqual({
      documentPath: parent.documentPath,
      tabId: "shell-tab",
    });
  });

  test("returns silently when the file is empty", async () => {
    const tab = openShellTab();
    await blockBarCtx.navigateToComponent("components/empty.json");
    expect(tab.documentPath).toBe("pages/current.json");
    expect(workspace.tabs.has("components/empty.json")).toBe(false);
  });

  test("reports read errors via the statusbar", async () => {
    openShellTab();
    await blockBarCtx.navigateToComponent("components/missing.json");
    expect(statusMessages.at(-1)).toStartWith("Could not open");
  });

  test("still opens the component when no tab was open to drill from", async () => {
    closeAllTabs();
    await blockBarCtx.navigateToComponent("components/card.json");
    const child = workspace.tabs.get("components/card.json")!;
    expect(child).toBeDefined();
    expect(child.session.openedFrom).toBeNull();
  });
});

/* There is no `navigateBack` / `navigateToLevel` suite here any more.
   Both callbacks, and the Save/Discard/Cancel prompt they shared, existed to pop
   `session.documentStack` — a stack nothing in `src/` could push onto, so every case below drove
   a frame the app itself could never have produced. Leaving a drilled-in document is closing a
   tab now, and `tab-strip` owns that prompt. See `tabs/tab.ts`. */

describe("closeFunctionEditor", () => {
  test("no-op when nothing is being edited", async () => {
    openShellTab();
    const editor = { dispose: mock(() => {}), getValue: () => "x" };
    const installed = installFunctionEditor(editor);
    toolbarCtx.closeFunctionEditor();
    expect(editor.dispose).not.toHaveBeenCalled();
    expect(view.functionEditor).toBe(installed);
    view.functionEditor = null;
  });

  test("stores the edited def body", async () => {
    const tab = openShellTab({
      children: [],
      state: { fn: { $prototype: "Function", body: "old" } },
      tagName: "div",
    });
    tab.session.ui.editingFunction = { defName: "fn", type: "def" };
    const editor = { dispose: mock(() => {}), getValue: () => "return 42;" };
    installFunctionEditor(editor);
    toolbarCtx.closeFunctionEditor();
    expect(tab.doc.document.state?.fn).toMatchObject({ body: "return 42;" });
    expect(editor.dispose).toHaveBeenCalled();
    expect(view.functionEditor).toBeNull();
    expect(tab.session.ui.editingFunction).toBeNull();
  });

  test("stores a TypeScript body as written, whatever the code service would answer", async () => {
    const tab = openShellTab({
      children: [],
      state: { fn: { $prototype: "Function", body: "old" } },
      tagName: "div",
    });
    tab.session.ui.editingFunction = { defName: "fn", type: "def" };
    const typed = "const n: number = 42;\nreturn n;";
    installFunctionEditor({ dispose: mock(() => {}), getValue: () => typed });
    const codeService = mock(async () => ({ code: "return 42;" }));
    const originalCodeService = platform.codeService;
    platform.codeService = codeService;
    try {
      toolbarCtx.closeFunctionEditor();
    } finally {
      platform.codeService = originalCodeService;
    }
    // The Close asks no service anything: minifying would delete the types (spec.md §23.1).
    expect(codeService).not.toHaveBeenCalled();
    expect(tab.doc.document.state?.fn).toMatchObject({ body: typed });
  });

  test("merges an event handler body onto the existing binding", async () => {
    const tab = openShellTab({
      children: [{ onclick: { $prototype: "Function", arguments: ["e"] }, tagName: "button" }],
      tagName: "div",
    });
    tab.session.ui.editingFunction = { eventKey: "onclick", path: ["children", 0], type: "event" };
    installFunctionEditor({ dispose: mock(() => {}), getValue: () => "go(e)" });
    toolbarCtx.closeFunctionEditor();
    // The body lands on the binding that was there, which keeps its own arguments and prototype.
    expect(tab.doc.document.children).toEqual([
      { onclick: { $prototype: "Function", arguments: ["e"], body: "go(e)" }, tagName: "button" },
    ]);
  });

  test("clears the editing flag even when no editor instance exists", async () => {
    const tab = openShellTab();
    tab.session.ui.editingFunction = { defName: "fn", type: "def" };
    view.functionEditor = null;
    toolbarCtx.closeFunctionEditor();
    expect(tab.session.ui.editingFunction).toBeNull();
  });
});

describe("canvas render effects", () => {
  test("replacing the document schedules a canvas render", async () => {
    const tab = openShellTab();
    await flush();
    scheduleCanvasRenderMock.mockClear();
    tab.doc.document = { children: [], tagName: "span" };
    expect(scheduleCanvasRenderMock).toHaveBeenCalledWith(PRIMARY_PANE);
  });

  test("a surgically patched document skips the full render", async () => {
    const tab = openShellTab();
    await flush();
    consumePatchedReturn = true;
    scheduleCanvasRenderMock.mockClear();
    consumePatchedMock.mockClear();
    tab.doc.document = { children: [], tagName: "em" };
    expect(consumePatchedMock).toHaveBeenCalled();
    const fromDocEffect = scheduleCanvasRenderMock.mock.calls.length;
    expect(fromDocEffect).toBe(0);
  });

  /* EACH PANE ASKS ABOUT ITSELF. The mark a surgical patch leaves is a `Set` of pane ids, and this
     effect is installed once per pane — so a hard-coded id makes the side pane's doc-effect consume
     the primary's mark: one pane skips a full render it owed, the other repeats one it did not, and
     `skippedFullRenders` reports the same number either way. The argument IS the behaviour, and
     `canvas-patcher.ts` is mocked here, so the argument is exactly what this can see. */
  test("each pane's doc-effect consumes ITS OWN patch mark", async () => {
    openShellTab();
    openTab({ document: { tagName: "div" }, documentPath: "pages/side.json", id: "side-tab" });
    await flush();
    splitRight();
    await flush();
    consumePatchedReturn = false;
    consumePatchedMock.mockClear();

    // One document root replaced in each pane, so both doc-effects run.
    paneById(PRIMARY_PANE)!.activeTabId = "shell-tab";
    workspace.tabs.get("shell-tab")!.doc.document = { children: [], tagName: "b" };
    workspace.tabs.get("side-tab")!.doc.document = { children: [], tagName: "i" };
    await flush();

    const asked = consumePatchedMock.mock.calls.map(([, paneId]) => paneId);
    expect(new Set(asked)).toEqual(new Set([PRIMARY_PANE, SECONDARY_PANE]));
  });

  /* A LENS'S MODE AND MEDIA live on the derivation rather than on the tab, so the fifteen
     `tab.session.ui.*` reads beside them see neither. Re-deriving a pane at another breakpoint
     writes exactly these two fields and nothing else reactive that this pane draws — untracked, the
     stage goes on drawing the artboard the lens was created with under a chip naming another. */
  test("changing only a lens's mode and media repaints that pane", async () => {
    openShellTab();
    openTab({ document: { tagName: "div" }, documentPath: "pages/side.json", id: "side-tab" });
    await flush();
    splitRight();
    await flush();
    paneById(SECONDARY_PANE)!.derived = {
      diff: null,
      kind: "lens",
      media: null,
      mode: "design",
      preset: "breakpoint",
      reason: "",
      sourcePaneId: PRIMARY_PANE,
      status: "ready",
      zoom: 1,
    };
    await flush();
    scheduleCanvasRenderMock.mockClear();

    const lens = lensOf(SECONDARY_PANE);
    expect(lens).not.toBeNull();
    lens!.media = "tablet";
    await flush();

    expect(scheduleCanvasRenderMock.mock.calls.map(([paneId]) => paneId)).toContain(SECONDARY_PANE);
    paneById(SECONDARY_PANE)!.derived = null;
  });

  test("UI flag changes always schedule a render", async () => {
    openShellTab();
    await flush();
    scheduleCanvasRenderMock.mockClear();
    shell.stylebook.customizedOnly = !shell.stylebook.customizedOnly;
    expect(scheduleCanvasRenderMock).toHaveBeenCalledWith(PRIMARY_PANE);
  });

  /* Every class the canvas resolves carries the working language (studio.md §20.6), so a change of
     it is a render, or the artboard goes on drawing the last language's lists. It is the language
     in force that is tracked, not the stored choice: on a project in one language nothing is
     posted, so a stored change is no render, and declaring the stored language is one. */
  describe("the working language", () => {
    const multilingual = { i18n: { defaultLocale: "en", locales: ["en", "es", "bn"] } };

    test("a changed working language schedules a render", async () => {
      const { setWorkingLanguage, workingLanguageState } =
        await import("../src/i18n/working-language");
      workspace.projectConfig = multilingual;
      openShellTab();
      await flush();
      scheduleCanvasRenderMock.mockClear();
      setWorkingLanguage(workingLanguageState.stored === "es" ? "bn" : "es");
      expect(scheduleCanvasRenderMock).toHaveBeenCalledWith(PRIMARY_PANE);
      setWorkingLanguage("");
      workspace.projectConfig = null;
    });

    test("a stored change that moves nothing posted is no render", async () => {
      const { setWorkingLanguage, workingLanguageIn } =
        await import("../src/i18n/working-language");
      workspace.projectConfig = { i18n: { defaultLocale: "en", locales: ["en"] } };
      openShellTab();
      await flush();
      scheduleCanvasRenderMock.mockClear();
      setWorkingLanguage("es");
      // Nothing is posted on a project in one language, so there is nothing to draw again for.
      expect(workingLanguageIn(workspace.projectConfig)).toBe("");
      expect(scheduleCanvasRenderMock.mock.calls).toEqual([]);
      setWorkingLanguage("");
      workspace.projectConfig = null;
    });

    test("declaring the stored language schedules a render", async () => {
      const { setWorkingLanguage } = await import("../src/i18n/working-language");
      workspace.projectConfig = { i18n: { defaultLocale: "en", locales: ["en", "bn"] } };
      setWorkingLanguage("es");
      openShellTab();
      await flush();
      scheduleCanvasRenderMock.mockClear();
      workspace.projectConfig = multilingual;
      expect(scheduleCanvasRenderMock).toHaveBeenCalledWith(PRIMARY_PANE);
      setWorkingLanguage("");
      workspace.projectConfig = null;
    });
  });

  /*
   * The effects are keyed on the PANE, and this is the bug that proves why.
   *
   * Both used to read `activeTab` and schedule "the" canvas. A split moves a tab between panes
   * without changing which tab is active, so neither effect re-ran: the pane the tab LEFT went on
   * displaying it, and the pane it arrived in — which had no stage at all until the grid drew one —
   * was never asked to paint. Unsplit was the same shape from the other side: `closePane` changes
   * the survivor's `activeTabId` and leaves `activeTab` identical, so split → open B in the side
   * pane → unsplit left the primary showing A while the strip, the jump bar and the Inspector all
   * said B.
   */
  test("a split schedules BOTH panes — the one that lost the tab and the one that gained it", async () => {
    openShellTab();
    openTab({ document: { tagName: "div" }, documentPath: "pages/side.json", id: "side-tab" });
    await flush();
    scheduleCanvasRenderMock.mockClear();

    splitRight();
    await flush();

    const panes = scheduleCanvasRenderMock.mock.calls.map(([paneId]) => paneId);
    expect(panes).toContain(PRIMARY_PANE);
    expect(panes).toContain(SECONDARY_PANE);
  });

  /* A derived pane's SENTENCE is a render input, because the stage prints it.
     `canvas/canvas-render.ts` draws `derived.reason` for an unavailable derivation, and `status`
     alone does not move when the reason does: a diff lens whose comparison could not be read, whose
     file the author then saves back to HEAD, stays `unavailable` while the sentence becomes
     "Nothing to compare". The pane context bar tracked `reason` from the start; the CANVAS effect
     did not, because until this phase nothing on a stage read it. */
  test("changing only a derivation's reason repaints that pane", async () => {
    openShellTab();
    openTab({ document: { tagName: "div" }, documentPath: "pages/side.json", id: "side-tab" });
    await flush();
    splitRight();
    await flush();
    paneById(SECONDARY_PANE)!.derived = {
      diff: null,
      kind: "lens",
      media: null,
      mode: "design",
      preset: "breakpoint",
      reason: "Nothing to compare — this file matches HEAD.",
      sourcePaneId: PRIMARY_PANE,
      status: "unavailable",
      zoom: 1,
    };
    await flush();
    scheduleCanvasRenderMock.mockClear();

    paneById(SECONDARY_PANE)!.derived!.reason =
      "Could not read this file's comparison against HEAD.";
    await flush();

    expect(scheduleCanvasRenderMock.mock.calls.map(([paneId]) => paneId)).toContain(SECONDARY_PANE);
    paneById(SECONDARY_PANE)!.derived = null;
  });

  /* …AND ITS STATUS, which is the sibling one line up and the one that decides WHICH branch of
     `renderCanvasImpl` runs at all. `reason` picks the words; `status` picks between the notice and
     the stage. A diff lens whose comparison lands goes `loading` → `ready` with no other reactive
     write anywhere near this pane — the comparison lives on `derived.diff`, the tab did not move,
     the mode did not move — so untracked, the pane goes on drawing "Loading this file's changes…"
     over a comparison it is already holding until something unrelated repaints it. */
  test("changing only a derivation's status repaints that pane", async () => {
    openShellTab();
    openTab({ document: { tagName: "div" }, documentPath: "pages/side.json", id: "side-tab" });
    await flush();
    splitRight();
    await flush();
    paneById(SECONDARY_PANE)!.derived = {
      diff: null,
      kind: "lens",
      media: null,
      mode: "git-diff",
      preset: "diff",
      reason: "",
      sourcePaneId: PRIMARY_PANE,
      status: "loading",
      zoom: 1,
    };
    await flush();
    scheduleCanvasRenderMock.mockClear();

    paneById(SECONDARY_PANE)!.derived!.status = "ready";
    await flush();

    expect(scheduleCanvasRenderMock.mock.calls.map(([paneId]) => paneId)).toContain(SECONDARY_PANE);
    paneById(SECONDARY_PANE)!.derived = null;
  });

  /* THE FOLLOW IS ACTUALLY INSTALLED, AND ITS READER IS ACTUALLY THE GIT ONE. Two lines of this
     file's own wiring — `installDerivationEffects(paneId, derivationDeps)` inside
     `installPaneRenderEffects`, and `loadDiff: loadDiffForLens` in the dependency set — and until
     this test only `reachability.test.ts` could see either: delete the first and the whole §18.4
     follow stops running, delete the second and a Diff lens asks a stub that always answers `null`.
     `pane-derive.test.ts` proves the follow WORKS when something installs it and hands it a reader;
     nothing proved the shell does. Both halves die here, and the assertion is the one an author
     would make — a Diff lens on a changed file ends up holding that file's comparison.

     Everything below the derivation is real: no mock of `panels/git-panel.ts`, so `loadDiffForLens`
     runs `gitShow(HEAD)` and `readFile` against the mock platform, and `pages/a.json` is a file it
     actually has. */
  test("the shell installs the follow, and a Diff lens loads its own comparison through it", async () => {
    closeAllTabs();
    const modes = ["edit", "design", "source", "git-diff"];
    openTab({
      capabilities: { modes },
      document: { children: [], tagName: "main" },
      documentPath: "pages/a.json",
      id: "pages/a.json",
    });
    openTab({
      capabilities: { modes },
      document: { tagName: "div" },
      documentPath: "pages/side.json",
      id: "side-tab",
    });
    await flush();
    splitRight();
    await flush();
    focusPane(PRIMARY_PANE);
    shell.git.status = {
      ahead: 0,
      behind: 0,
      branch: "main",
      files: [{ path: "pages/a.json", status: "M" }],
      isRepo: true,
      remotes: [],
    };
    try {
      setPaneDerivation(SECONDARY_PANE, {
        diff: null,
        kind: "lens",
        media: null,
        mode: "git-diff",
        preset: "diff",
        reason: "",
        sourcePaneId: PRIMARY_PANE,
        status: "loading",
        zoom: 1,
      });

      const lens = () => lensOf(SECONDARY_PANE);
      // Nothing was driven by hand: the rAF the follow schedules is the only thing that runs.
      await waitFor(() => lens()?.diff != null);

      expect(lens()?.diff?.filePath).toBe("pages/a.json");
      expect(lens()?.status).toBe("ready");
    } finally {
      const side = paneById(SECONDARY_PANE);
      if (side) {
        side.derived = null;
      }
      shell.git.status = null;
    }
  });

  test("unsplit repaints the survivor, whose active tab changed under an unchanged `activeTab`", async () => {
    openShellTab();
    openTab({ document: { tagName: "div" }, documentPath: "pages/side.json", id: "side-tab" });
    await flush();
    splitRight();
    await flush();
    // The keyboard is in the side pane, showing "side-tab"; the primary still holds "shell-tab".
    expect(workspace.activePaneId).toBe(SECONDARY_PANE);
    expect(paneById(PRIMARY_PANE)!.activeTabId).toBe("shell-tab");
    const before = activeTab.value;
    scheduleCanvasRenderMock.mockClear();

    closePane(SECONDARY_PANE);
    await flush();

    // `activeTab` did NOT move — which is exactly why the old effects stayed silent.
    expect(activeTab.value).toBe(before);
    expect(paneById(PRIMARY_PANE)!.activeTabId).toBe("side-tab");
    expect(scheduleCanvasRenderMock.mock.calls.map(([paneId]) => paneId)).toContain(PRIMARY_PANE);
  });
});

describe("openRecentProject", () => {
  test("loads project.json, rebuilds project state, and opens the project", async () => {
    await toolbarCtx.openRecentProject("/recent/site");
    expect(platform.projectRoot).toBe("/recent/site");
    // The Design frame's Navigator panel, not the developer Files panel the open used to force.
    expect(shell.leftTab).toBe("site");
    expect(statusMessages).toHaveLength(0);
  });

  test("switching projects keeps the session of the project being left", async () => {
    /* Closing the tabs is a session shape change, and the shell writes the session of the project
       it restored on every one. Left before they close, the record is carried forward; closed
       first, `{panes: []}` was written over it and reopening the project restored nothing. */
    const key = "jx-studio-project::/recent/site";
    await toolbarCtx.openRecentProject("/recent/site");
    await flush(4);
    // The stored record, as text: what reopening the project would read.
    const record = () => localStorage.getItem(key) ?? "";
    const listsThePage = '"files":["pages/side.json"]';
    // The author opens a page; the project's session now lists it.
    openTab({ document: { tagName: "div" }, documentPath: "pages/side.json", id: "side-tab" });
    await flush(2);
    expect(record()).toContain(listsThePage);
    await toolbarCtx.openRecentProject("/second/site");
    await flush(4);
    expect(platform.projectRoot).toBe("/second/site");
    expect(record()).toContain(listsThePage);
  });

  test("the whole open is ONE Activity entry with steps, not three surfaces", async () => {
    // Opening a project used to chain a blocking spinner (dependencies), a transient status line
    // (git sync) and a confirm-plus-spinner (@jxsuite update): three surfaces for three phases of
    // One operation, none of them cancellable, none surviving the frame they were drawn in. Spec
    // Studio.md §16.4.
    const { activities, resetActivities } = await import("../src/panels/activity-panel");
    resetActivities();
    await toolbarCtx.openRecentProject("/recent/site");

    expect(activities).toHaveLength(1);
    const entry = activities[0]!;
    expect(entry.title).toBe("Opening site");
    expect(entry.source).toBe("Open Project");
    expect(entry.state).toBe("done");
    expect(entry.steps.map((step) => step.label)).toEqual([
      "Sync with the remote",
      "Install dependencies",
      "Read the project",
      "Open the home page",
    ]);
    // Every step ran, so none is left claiming to be in flight after the entry finished.
    expect(entry.steps.every((step) => step.state === "done")).toBe(true);
  });

  test("a failed open raises ONE Problem — the entry reports, the catch does not also notify", async () => {
    const { activities, resetActivities } = await import("../src/panels/activity-panel");
    resetActivities();
    const originalRead = platform.readFile;
    platform.readFile = async () => {
      throw new Error("project.json is not there");
    };
    try {
      await toolbarCtx.openRecentProject("/gone/site");
    } finally {
      platform.readFile = originalRead;
    }

    expect(activities[0]?.state).toBe("failed");
    // ONE notification, not two: `fail()` raises the Problem, so the catch does not also call
    // `notify.error` — studio-ui-guidelines.md §13.3 rule 3. The success cases above assert the
    // Other half, zero.
    expect(statusMessages).toEqual(["Could not open the project at /gone/site."]);
    // The reason is on the entry's log, which `fail()` hands to the Problem as its detail.
    expect(activities[0]?.log.join("\n")).toContain("project.json is not there");
    // And it is said where the user is looking, not only in the Problems list.
    await flush(4);
    const alert = topDialog();
    expect(alert?.getAttribute("headline")).toBe("Could not open site");
    expect(alert?.textContent).toContain("project.json is not there");
    alert?.dispatchEvent(new Event("close"));
  });

  test("a picker open that throws says so in a dialog, and the pane is released", async () => {
    const original = platform.openProject;
    platform.openProject = async () => {
      throw new Error("the folder could not be read");
    };
    try {
      await toolbarCtx.openProject();
    } finally {
      if (original) {
        platform.openProject = original;
      } else {
        Reflect.deleteProperty(platform, "openProject");
      }
    }
    await flush(4);
    const alert = topDialog();
    expect(alert?.getAttribute("headline")).toBe("Could not open the project");
    expect(alert?.textContent).toContain("the folder could not be read");
    alert?.dispatchEvent(new Event("close"));
    expect(isOpeningProject()).toBe(false);
  });

  test("files.openProject refuses to start while another open is running", async () => {
    const { openProject } = await import("../src/files/files");
    const handle = beginProjectOpening("busy");
    try {
      const before = state.calls.filter((c) => c[0] === "openProject").length;
      expect(await openProject({ renderLeftPanel: () => {} })).toBe(false);
      expect(state.calls.filter((c) => c[0] === "openProject")).toHaveLength(before);
    } finally {
      handle?.end();
    }
  });

  test("a second open is ignored while one is running", async () => {
    const handle = beginProjectOpening("busy");
    try {
      const before = state.calls.filter((c) => c[0] === "openProject").length;
      await toolbarCtx.openProject();
      await toolbarCtx.openRecentProject("/recent/site");
      expect(state.calls.filter((c) => c[0] === "openProject")).toHaveLength(before);
      expect(platform.projectRoot).not.toBe("/recent/site");
    } finally {
      handle?.end();
    }
  });

  test("expands and loads conventional directories found at the project root", async () => {
    const originalList = platform.listDirectory;
    const listed: string[] = [];
    platform.listDirectory = async (dir: string) => {
      listed.push(dir);
      if (dir === ".") {
        /* The project file is listed because a real root lists it: it is how Studio learns which of
           the two names to read, and without it a project falls back to a new one's. */
        return [
          { name: "pages", path: "pages", type: "directory" },
          { name: "project.json", path: "project.json", type: "file" },
          { name: "vendor", path: "vendor", type: "directory" },
          { name: "readme.md", path: "readme.md", type: "file" },
        ];
      }
      return [];
    };
    try {
      await toolbarCtx.openRecentProject("/recent/site");
    } finally {
      platform.listDirectory = originalList;
    }
    expect(listed).toContain("pages");
    expect(listed).not.toContain("vendor");
    expect(statusMessages).toHaveLength(0);
  });

  test("switching projects refreshes the format registry (stale-cache regression)", async () => {
    const { formatForPath, loadFormats, setFormats } = await import("../src/format/format-host");
    // A fresh desktop launch caches a registry with no Markdown (no project open / previous root)…
    setFormats([]);
    expect(formatForPath("pages/contact.md")).toBeUndefined();
    // …and the newly-opened project's backend registry claims .md.
    platform.listFormats = async () => [
      {
        capabilities: { parse: { identifier: "parse", timing: ["client"] } },
        documentKinds: ["page"],
        exportTarget: false,
        extensions: [".md"],
        mediaType: "text/markdown",
        name: "Markdown",
        remote: false,
        studio: null,
      },
    ];
    try {
      await toolbarCtx.openRecentProject("/recent/site");
      await loadFormats();
      // Without the refreshFormats() in openRecentProject the stale empty cache answers and
      // Opening any .md fails with "No format class registered".
      expect(formatForPath("pages/contact.md")?.name).toBe("Markdown");
    } finally {
      delete platform.listFormats;
      setFormats([]);
    }
  });

  test("a project file that does not read opens the project, and shows the file as text", async () => {
    const saved = state.files.get("project.json")!;
    state.files.set("project.json", '{ "name": "Recent", }');
    try {
      await toolbarCtx.openRecentProject("/recent/site");
    } finally {
      state.files.set("project.json", saved);
    }
    expect(platform.projectRoot).toBe("/recent/site");
    expect(activeTab.value?.documentPath).toBe("project.json");
    expect(activeTab.value?.doc.source).toBe('{ "name": "Recent", }');
    expect(statusMessages.some((message) => message.includes("project.json does not read"))).toBe(
      true,
    );
    // A typo is not a project that moved, so it keeps its place in Recent.
    expect(statusMessages.some((message) => message.startsWith("Could not open"))).toBe(false);
  });

  test("reports a missing project.json as an error", async () => {
    const saved = state.files.get("project.json")!;
    state.files.delete("project.json");
    try {
      await toolbarCtx.openRecentProject("/recent/site");
    } finally {
      state.files.set("project.json", saved);
    }
    expect(statusMessages.at(-1)).toStartWith("Could not open");
  });

  /**
   * THE PROJECT SWITCH WAS THE LAST EXIT WITH NO GATE, and it is the one that takes everything.
   *
   * `closeAllTabs()` disposes every open document with no prompt anywhere on the path — ⌘W, the tab
   * ×, quitting and the preview slot's replacement each acquired one over eight rounds, and the
   * gesture that throws away the whole workspace at once never had one.
   *
   * The prompt is asked BEFORE the switch begins, because everything the switch does is one-way:
   * `setWindowProject` binds this window's backend to the new root and `platform.projectRoot` moves
   * the base every relative path resolves against. A prompt after either of those can be answered
   * "keep editing" and leave the app pointing at a project it is not showing.
   */
  describe("unsaved documents", () => {
    // The tests above deliberately fail an open, and a failed open now says so in a dialog that
    // Nothing here answers; it would otherwise sit over every test below.
    beforeEach(() => {
      for (const leaked of document.querySelectorAll("#layer-dialog jx-dialog")) {
        leaked.dispatchEvent(new Event("close"));
      }
    });

    function dialog(): HTMLElement | null {
      return topDialog();
    }

    test("Cancel abandons the switch with the workspace untouched", async () => {
      const root = platform.projectRoot;
      const readsBefore = state.calls.filter((c) => c[0] === "readFile").length;
      const tab = openShellTab();
      tab.doc.dirty = true;
      const opening = toolbarCtx.openRecentProject("/recent/site");
      await flush(4);

      const el = dialog()!;
      expect(el).not.toBeNull();
      expect(el.textContent).toContain("Opening another project closes every open document");
      el.dispatchEvent(new Event("cancel"));
      await opening;

      // Nothing moved: not the root, not the tab, not the document.
      expect(platform.projectRoot).toBe(root);
      expect(workspace.tabs.has("shell-tab")).toBe(true);
      expect(tab.doc.dirty).toBe(true);
      expect(state.calls.filter((c) => c[0] === "readFile")).toHaveLength(readsBefore);
    });

    test("Close Without Saving lets the switch proceed", async () => {
      const tab = openShellTab();
      tab.doc.dirty = true;
      const opening = toolbarCtx.openRecentProject("/recent/site");
      await flush(4);
      dialog()!.dispatchEvent(new Event("secondary"));
      await opening;

      expect(platform.projectRoot).toBe("/recent/site");
      expect(workspace.tabs.has("shell-tab")).toBe(false);
    });

    test("a clean workspace is switched with no prompt at all", async () => {
      openShellTab();
      await toolbarCtx.openRecentProject("/recent/site");
      expect(dialog()).toBeNull();
      expect(platform.projectRoot).toBe("/recent/site");
    });

    /*
     * The directory picker is a SECOND destroyer, and it was ungated for as long as the first was.
     * `openRecentProject` asks and then calls `closeAllTabs`; this branch reaches `files.ts`'s
     * `closeAllTabs`, which throws the same documents away under a different name — so an
     * enumeration of "who calls closeAllTabs" reported the matrix complete while ⌘O, the toolbar
     * button and the welcome screen all discarded unsaved work in silence. `platformUsesRepoPicker`
     * is true only for the cloud platform, so desktop and browser both arrived here.
     */
    test("Open Project… asks too, and Cancel never reaches the platform", async () => {
      const before = state.calls.filter((c) => c[0] === "openProject").length;
      const tab = openShellTab();
      tab.doc.dirty = true;
      const opening = toolbarCtx.openProject();
      await flush(4);

      const el = dialog()!;
      expect(el).not.toBeNull();
      expect(el.textContent).toContain("Opening another project closes every open document");
      el.dispatchEvent(new Event("cancel"));
      await opening;

      // The picker is never even shown: the question comes before the gesture that destroys.
      expect(state.calls.filter((c) => c[0] === "openProject")).toHaveLength(before);
      expect(workspace.tabs.has("shell-tab")).toBe(true);
      expect(tab.doc.dirty).toBe(true);
    });

    test("Open Project… proceeds to the picker once the answer allows it", async () => {
      const before = state.calls.filter((c) => c[0] === "openProject").length;
      const tab = openShellTab();
      tab.doc.dirty = true;
      const opening = toolbarCtx.openProject();
      await flush(4);
      dialog()!.dispatchEvent(new Event("secondary"));
      await opening;

      expect(state.calls.filter((c) => c[0] === "openProject")).toHaveLength(before + 1);
    });
  });
});

describe("project open delegates", () => {
  test("toolbar openProject delegates to the platform (user cancel path)", async () => {
    const before = state.calls.filter((c) => c[0] === "openProject").length;
    await toolbarCtx.openProject();
    const after = state.calls.filter((c) => c[0] === "openProject").length;
    expect(after).toBe(before + 1);
  });

  test("repo-list platforms route openProject through the picker, bypassing the backend dialog", async () => {
    pickerEnabled = true;
    pickerResult = { root: "/picked/repo" };
    const before = state.calls.filter((c) => c[0] === "openProject").length;
    try {
      await toolbarCtx.openProject();
      await waitFor(() => recentProjectOpened());
    } finally {
      pickerEnabled = false;
      pickerResult = null;
    }
    expect(state.calls.filter((c) => c[0] === "openProject")).toHaveLength(before);
    expect(platform.projectRoot).toBe("/picked/repo");
    expect(statusMessages).toHaveLength(0);
  });

  test("a cancelled repo picker is a no-op", async () => {
    pickerEnabled = true;
    pickerResult = null;
    const before = state.calls.filter((c) => c[0] === "openProject").length;
    try {
      await toolbarCtx.openProject();
    } finally {
      pickerEnabled = false;
    }
    expect(state.calls.filter((c) => c[0] === "openProject")).toHaveLength(before);
    expect(statusMessages).toHaveLength(0);
  });

  test("onAdded refreshes the catalogue and opens the added repository", async () => {
    expect(addRepositoryDeps?.onAdded).toBeTypeOf("function");
    // The record fires `onAdded` without awaiting the open; poll for completion.
    addRepositoryDeps!.onAdded!("/added/repo");
    await waitFor(() => recentProjectOpened());
    expect(platform.projectRoot).toBe("/added/repo");
    expect(statusMessages).toHaveLength(0);
  });
});

describe("openFileFromTree", () => {
  test("opens a JSON file from the platform in a new tab", async () => {
    closeAllTabs();
    resetStudioState({ selectedPath: null });
    await canvasRenderCtx.openFileFromTree("pages/a.json");
    expect(activeTab.value?.id).toBe("pages/a.json");
    expect(activeTab.value!.doc.document.tagName).toBe("main");
    expect(workspace.tabs.has("pages/a.json")).toBe(true);
  });
});

describe("right panel", () => {
  test("safeRenderRightPanel renders without throwing", () => {
    openShellTab();
    expect(() => toolbarCtx.safeRenderRightPanel()).not.toThrow();
  });
});

describe("wiring arrows", () => {
  test("toolbar renderCanvas delegates to the canvas renderer", () => {
    renderCanvasMock.mockClear();
    toolbarCtx.renderCanvas();
    // Once, and with no pane named: the arrow defers to the renderer's own default.
    expect(renderCanvasMock.mock.calls).toEqual([[]]);
  });

  test("tab bar exposes parseMediaEntries from canvas-media utils", () => {
    expect(paneCtx.parseMediaEntries).toBeTypeOf("function");
    expect(paneCtx.parseMediaEntries(null)).toEqual({
      baseWidth: 320,
      featureQueries: [],
      sizeBreakpoints: [],
    });
  });

  test("tab bar exposes downloadFile and uploadFile; canvas render ctx exposes the git-diff hooks", () => {
    expect(paneCtx.downloadFile).toBeTypeOf("function");
    expect(paneCtx.uploadFile).toBeTypeOf("function");
    expect(canvasRenderCtx.setCanvasMode).toBeTypeOf("function");
    canvasRenderCtx.setGitDiffState({ path: "x" });
    expect(canvasRenderCtx.gitDiffState).toEqual({ path: "x" });
    canvasRenderCtx.setGitDiffState(null);
    expect(canvasRenderCtx.gitDiffState).toBeNull();
  });

  test("block action bar ctx shares the same canvas mode source", () => {
    const tab = openShellTab();
    toolbarCtx.setCanvasMode(tab, "content");
    expect(blockBarCtx.getCanvasMode()).toBe("content");
  });

  test("the diff's Visual/Code switch repaints the status bar, where the zoom field is decided", async () => {
    /* The half lives in `diff-view.ts`, which is not reactive, and the status bar's zoom field is
       not drawn over the Code half — so without this arrow the field would offer a zoom for a
       Monaco that has none until something unrelated repainted the bar. */
    const { diffCommands } = await import("../src/canvas/diff-toolbar");
    const { resetDiffViews } = await import("../src/canvas/diff-view");
    const { emptyContext } = await import("../src/commands/context");
    const setView = diffCommands().find((command) => command.id === "diff.setView")!;
    /* SAFETY: `AnyCommand` erases each record's own args type to `never`. diff.setView reads its
       args only through `enumArg(…, "view", ["visual", "code"])` and `paneOfArgs`, so a
       CommandArgValues record naming a pane and one of those two views is exactly its contract. */
    const run = setView.run as (
      ctx: CommandContext,
      args: CommandArgValues,
    ) => Promise<void> | void;
    renderStatusbarMock.mockClear();
    paneChromeRenderMock.mockClear();
    try {
      await run(emptyContext(), { pane: "primary", view: "code" });
      // Once, with no arguments: the status bar repaints whole.
      // The pane chrome has no pod to repaint any more, so it is not asked.
      expect(renderStatusbarMock.mock.calls).toEqual([[]]);
      expect(paneChromeRenderMock.mock.calls).toEqual([]);
    } finally {
      resetDiffViews();
    }
  });
});

describe("shortcuts context", () => {
  test("exposes live canvas state and pan setter, for the STAGE it was asked about", () => {
    const tab = openShellTab();
    toolbarCtx.setCanvasMode(tab, "design");
    // The reader takes a surface: the pan offsets and the mode it reports are that pane's, not
    // Whichever pane the keyboard happens to be in.
    const ctx = shortcutsGet!(surfaceForPane("primary"));
    expect(ctx.canvasMode).toBe("design");
    expect(ctx.applyTransform).toBeTypeOf("function");
    ctx.setPan(12, 34);
    expect(surfaceForPane("primary").panX).toBe(12);
    expect(surfaceForPane("primary").panY).toBe(34);
    expect(surfaceForPane("primary").needsCenter).toBe(false);
  });

  /* Save / Open Project / Open in Browser are no longer read off the gesture context: they are the
     three command implementations the bootstrap has to reach outside `editor/shortcuts.ts` for, so
     they arrive once at registration instead of on every wheel event. */
  test("hands the command set the three verbs the bootstrap owns", () => {
    expect(shortcutHooks).not.toBeNull();
    expect(shortcutHooks!.saveDocument).toBeTypeOf("function");
    expect(shortcutHooks!.openProject).toBeTypeOf("function");
    expect(shortcutHooks!.openInBrowser).toBeTypeOf("function");
  });

  test("Open in Browser runs the toolbar's implementation, not a second copy of it", () => {
    // The bootstrap must DELEGATE. An inline `window.open(target.url)` here would look identical
    // In this suite and be wrong on the desktop, where `runOpenInBrowser` routes through the
    // Launcher's preview-navigate seam to the OS browser instead of a webview with no address bar.
    // Resolving the target and reporting the blocking reason are the toolbar's, and are tested in
    // `toolbar.test.ts` against the real module.
    openInBrowserRuns.mockClear();

    void shortcutHooks!.openInBrowser();

    // Once, handed nothing: the toolbar resolves the target itself.
    expect(openInBrowserRuns.mock.calls).toEqual([[]]);
  });
});

describe("filesystem events drop the derived caches", () => {
  test("a watcher event makes the layout picker re-read layouts/ from disk", async () => {
    // Three caches are keyed on WHICH FILES EXIST — the page-route list behind the Link-target
    // Picker, the layout picker plus the effective layout's `$head`, and the `$paths` value
    // Enumerations. Each had an invalidator and no caller, so a layout deleted outside Studio kept
    // Being offered and its `$head` kept being attributed to the open page.
    //
    // Asserted through the platform call log rather than the module-private cache: what matters is
    // That the next paint goes back to DISK, which is the thing the stale answer prevented.
    expect(fsWatcher, "the boot must subscribe to the backend watcher").not.toBeNull();
    state.files.set("layouts/base.json", JSON.stringify({ tagName: "html" }));

    // First ask populates the cache; the second is served from it.
    layoutPickerEntries();
    await waitFor(() => state.calls.some((c) => c[0] === "listDirectory" && c[1] === "layouts"));
    const afterFirst = state.calls.filter(
      (c) => c[0] === "listDirectory" && c[1] === "layouts",
    ).length;
    layoutPickerEntries();
    await flush();
    expect(state.calls.filter((c) => c[0] === "listDirectory" && c[1] === "layouts")).toHaveLength(
      afterFirst,
    );

    // A file appears on disk. The next paint must go back and look.
    fsWatcher!([{ isDir: false, path: "layouts/marketing.json", type: "add" }]);
    layoutPickerEntries();
    await waitFor(
      () =>
        state.calls.filter((c) => c[0] === "listDirectory" && c[1] === "layouts").length >
        afterFirst,
    );
    expect(
      state.calls.filter((c) => c[0] === "listDirectory" && c[1] === "layouts").length,
    ).toBeGreaterThan(afterFirst);
  });
});

describe("a template changed on disk", () => {
  test("redraws the pages it frames; a component does not ask for it", async () => {
    openShellTab();
    await flush();
    expect(fsWatcher, "the boot must subscribe to the backend watcher").not.toBeNull();
    scheduleCanvasRenderMock.mockClear();
    fsWatcher!([{ isDir: false, path: "components/card.json", type: "change" }]);
    expect(scheduleCanvasRenderMock).not.toHaveBeenCalled();
    fsWatcher!([{ isDir: false, path: "layouts/frame.json", type: "unlink" }]);
    expect(scheduleCanvasRenderMock).toHaveBeenCalledWith(PRIMARY_PANE);
  });
});

describe("a template in the batch while a component is open", () => {
  test("leaves the component's pane, so its caret stays", async () => {
    openShellTab(undefined, { documentPath: "components/card.json", id: "card-tab" });
    await flush();
    scheduleCanvasRenderMock.mockClear();
    fsWatcher!([{ isDir: false, path: "layouts/frame.json", type: "change" }]);
    expect(scheduleCanvasRenderMock.mock.calls).toEqual([]);
    closeAllTabs();
  });
});

describe("a file written after a build check", () => {
  test("forgets the check", async () => {
    expect(fsWatcher, "the boot must subscribe to the backend watcher").not.toBeNull();
    const { publishChecks, runBuildCheck } = await import("../src/publish/publish-changes");
    const built = () => publishChecks().find((check) => check.key === "build");
    platform.buildSite = async () => ({ errors: [], files: 1, routes: 1 });
    try {
      await runBuildCheck();
      expect(built()).toMatchObject({ state: "done" });
      fsWatcher!([{ isDir: false, path: "pages/a.json", type: "change" }]);
      await waitFor(() => built()?.state === "unknown");
      expect(built()).toMatchObject({ state: "unknown" });
    } finally {
      delete platform.buildSite;
    }
  });
});

describe("a component rewritten on disk", () => {
  test("a watcher change alone redefines nothing without a served subscription", async () => {
    /* The live component lane (`services/live-components.ts`) follows the project state
       subscription's `docChanged`, which says whether a change is Studio's own. The watcher's bare
       `change` cannot say so, and this shell's platform serves no subscription, so the registry is
       left as it was (`studio.md` §9.2). */
    expect(fsWatcher, "the boot must subscribe to the backend watcher").not.toBeNull();
    const { componentRegistry } = await import("../src/files/components");
    closeAllTabs();
    state.files.set(
      "components/disk-card.json",
      JSON.stringify({ state: { headline: { default: "" } }, tagName: "disk-card" }),
    );
    const reads = state.calls.filter((c) => c[0] === "readFile").length;
    fsWatcher!([{ isDir: false, path: "components/disk-card.json", type: "change" }]);
    // The watcher batches for 50 ms before it flushes.
    await new Promise((resolve) => {
      setTimeout(resolve, 80);
    });
    expect(componentRegistry.some((c) => c.tagName === "disk-card")).toBe(false);
    expect(
      state.calls
        .slice(reads)
        .some((c) => c[0] === "readFile" && c[1] === "components/disk-card.json"),
    ).toBe(false);
  });
});

describe("zoom wiring", () => {
  test("setZoomDirect writes the zoom to the active tab session", () => {
    const tab = openShellTab();
    tab.session.ui.zoom = 2.5;
    const wrap = document.createElement("div");
    surfaceForPane("primary").wrap.append(wrap);
    surfaceForPane("primary").panzoomWrap = wrap;
    try {
      resetZoom();
      expect(tab.session.ui.zoom).toBe(1);
    } finally {
      surfaceForPane("primary").panzoomWrap = null;
      wrap.remove();
    }
  });

  test("setZoomDirect is a no-op without an active tab", () => {
    closeAllTabs();
    const wrap = document.createElement("div");
    surfaceForPane("primary").panzoomWrap = wrap;
    try {
      expect(() => resetZoom()).not.toThrow();
    } finally {
      surfaceForPane("primary").panzoomWrap = null;
    }
  });
});

describe("unsaved-changes guard", () => {
  test("beforeunload is cancelled only while a tab has unsaved changes", () => {
    const tab = openShellTab();
    tab.doc.dirty = false;
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    tab.doc.dirty = true;
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  /**
   * Quitting is the one exit no disposer follows, and `dirty` could not see a Monaco buffer.
   *
   * The last 500ms (dock) / 600ms (source) of typing lives in an armed commit the document has not
   * received, so ⌘Q left with no prompt at all. There is nothing to flush here — `beforeunload`
   * cannot await, and the source commit parses through the format host before it assigns — so the
   * gate asks the buffer instead.
   */
  test("and while a buffer holds typing the document has not been given", () => {
    const tab = openShellTab();
    tab.doc.dirty = false;
    const buffer: MonacoBuffer & FunctionEditorStub = {
      _editingTab: tab,
      getModel: () => ({}),
      getValue: () => "typed();",
      hasTextFocus: () => false,
    };
    const writes = bufferWrites(buffer);
    writes.markTyped();
    installFunctionEditor(buffer);
    try {
      const typed = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(typed);
      expect(typed.defaultPrevented).toBe(true);

      // The commit lands: the document has the text, and the buffer says so. Nothing to warn about
      // Beyond the ordinary dirty flag, which this tab does not have.
      writes.markSettled();
      const settled = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(settled);
      expect(settled.defaultPrevented).toBe(false);

      // And format-on-open — ahead, never committed, nothing an author loses — is not a prompt.
      writes.markAhead();
      const formatted = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(formatted);
      expect(formatted.defaultPrevented).toBe(false);
    } finally {
      view.functionEditor = null;
    }
  });
});

describe("parent-chrome commit guard", () => {
  beforeEach(() => {
    editChromeTarget = false;
    suppressBarMock.mockClear();
    releaseBarMock.mockClear();
    isEditChromeTargetMock.mockClear();
  });

  /** Dispatch a capture-phase pointerdown at `target` (the document when none is given). */
  function pointerDownAt(target?: EventTarget): void {
    const e = new PointerEvent("pointerdown", { bubbles: true });
    if (target) {
      target.dispatchEvent(e);
    } else {
      document.dispatchEvent(e);
    }
  }

  test("a chrome pointerdown with no live edit session is a harmless no-op", () => {
    // The capture-phase guard registered at init runs on every parent pointerdown; without an
    // Active edit host (getEditSnapshot().editing false) it must short-circuit silently.
    expect(() => pointerDownAt()).not.toThrow();
    expect(commitEditMock).not.toHaveBeenCalled();
  });

  test("a chrome pointerdown during a live edit session commits it", () => {
    editingOverride = true;
    try {
      pointerDownAt();
      expect(commitEditMock).toHaveBeenCalledWith();
    } finally {
      editingOverride = false;
      commitEditMock.mockClear();
    }
  });

  /*
   * The second duty of the same listener. The bar is `position: fixed` and clamped into the window,
   * so a bar left up while the author works in the Inspector sits over the panel they reached for.
   * What suppression DOES is `tests/block-action-bar.test.ts`'s business; what this file owns is
   * which pointerdowns are "somewhere else in the shell" and which are not.
   */
  test("a chrome pointerdown suppresses the block action bar", () => {
    pointerDownAt();
    // The exemption was asked of the pointerdown's own target, and it did not apply.
    expect(isEditChromeTargetMock.mock.calls.map(([target]) => target)).toContain(document);
    expect(suppressBarMock).toHaveBeenCalledTimes(1);
  });

  test("edit-session chrome is exempt from both duties — it acts ON the bar, not away from it", () => {
    editingOverride = true;
    editChromeTarget = true;
    try {
      pointerDownAt();
      // The exemption is decided on the target the pointer landed on.
      expect(isEditChromeTargetMock.mock.calls.map(([target]) => target)).toContain(document);
      expect(suppressBarMock).not.toHaveBeenCalled();
      expect(commitEditMock).not.toHaveBeenCalled();
    } finally {
      editingOverride = false;
      commitEditMock.mockClear();
    }
  });

  test("a pointerdown inside a canvas stage is the canvas, not somewhere else in the shell", () => {
    // The stage's margins, artboard headers and insertion "+" are parent-realm elements AROUND the
    // Frame (a pointerdown on the frame itself is delivered in the iframe's own realm and never
    // Reaches this listener). Hiding the bar to pan or to nudge the zoom would be the app losing
    // The author's place for them — but the edit session still commits, as it always has.
    editingOverride = true;
    const inStage = document.createElement("div");
    surfaceForPane("primary").wrap.append(inStage);
    try {
      pointerDownAt(inStage);
      // The guard saw the stage element itself, not a retargeted ancestor.
      expect(isEditChromeTargetMock.mock.calls.map(([target]) => target)).toContain(inStage);
      expect(suppressBarMock).not.toHaveBeenCalled();
      expect(commitEditMock).toHaveBeenCalledWith();
    } finally {
      editingOverride = false;
      commitEditMock.mockClear();
      inStage.remove();
    }
  });

  test("the bootstrap injects the release as the canvas-pointerdown signal", () => {
    // The other door out of suppression, and the only one that can answer a click on the element
    // That is already selected: the parent never sees that pointer, the frame reports it.
    const before = releaseBarMock.mock.calls.length;
    canvasPointerDown?.();
    expect(releaseBarMock.mock.calls.length).toBe(before + 1);
  });

  test("a press in the canvas gives the keys back to the pane", () => {
    shell.focusRegion = "navigator";
    shell.lastUsedRegion = "navigator";
    canvasPointerDown?.();
    // SAFETY: widens the value narrowed by the assignment above; the handler has since set it.
    expect(shell.focusRegion as string).toBe("pane");
    // SAFETY: the same widening, for the second record the handler sets.
    expect(shell.lastUsedRegion as string).toBe("pane");
  });
});

describe("stylebook hit routing", () => {
  test("a tag hit selects the stylebook tag; a null hit clears the selection", () => {
    const tab = openShellTab();
    expect(stylebookHit).not.toBeNull();
    stylebookHit!("button", "sm");
    expect(shell.stylebook.selection).toBe("button");
    expect(tab.session.ui.activeSelector).toBe("button");
    expect(tab.session.ui.activeMedia).toBe("sm");
    stylebookHit!(null, null);
    expect(shell.stylebook.selection).toBeNull();
    expect(tab.session.ui.activeSelector).toBeNull();
  });
});

describe("left panel wiring", () => {
  test("mount ctx renders the canvas", () => {
    expect(leftPanelCtx).not.toBeNull();
    renderCanvasMock.mockClear();
    leftPanelCtx.renderCanvas();
    expect(renderCanvasMock).toHaveBeenCalledTimes(1);
  });
});

/* Source control is the Publish workspace's flow now, not a Navigator panel's, so the bootstrap
   hands IT the clone flow (`setSourceControlDeps`), and the canvas reads the comparison Review
   changes loaded from `shell.git.diffState`. */
describe("source control wiring", () => {
  test("the canvas's diff-state setter propagates git-diff state to the canvas", () => {
    expect(sourceControlDeps).not.toBeNull();
    canvasRenderCtx.setGitDiffState({
      currentContent: "new",
      filePath: "z.json",
      fileStatus: "M",
      originalContent: "old",
    });
    expect(canvasRenderCtx.gitDiffState).toEqual({
      currentContent: "new",
      filePath: "z.json",
      fileStatus: "M",
      originalContent: "old",
    });
    canvasRenderCtx.setGitDiffState(null);
    expect(canvasRenderCtx.gitDiffState).toBeNull();
  });

  test("clone-repository delegates report unsupported platforms", async () => {
    const { runCloneRepository } = await import("../src/publish/source-control");
    // The in-memory platform has no gitClone, so the delegate hits the unsupported guard.
    runCloneRepository();
    await flush();
    expect(statusMessages.at(-1)).toBe("Cloning is not supported on this platform.");
  });
});

describe("collab parser wiring", () => {
  test("parses JSON documents directly when no format claims the path", async () => {
    const tab = openShellTab();
    const result = await collabParser!(tab, '{"tagName":"div"}');
    expect(result.document).toEqual({ tagName: "div" });
  });

  test("routes format-claimed paths through the format host", async () => {
    const { setFormats } = await import("../src/format/format-host");
    setFormats([
      {
        capabilities: { parse: { identifier: "parse", timing: ["client"] } },
        documentKinds: ["page"],
        exportTarget: false,
        extensions: [".md"],
        mediaType: "text/markdown",
        name: "Markdown",
        remote: false,
        studio: null,
      },
    ]);
    try {
      const tab = openShellTab(undefined, { documentPath: "pages/x.md", id: "md-tab" });
      // The stub format has no client parser class, so parseSourceForPath rejects — the
      // Format-dispatch branch of the parser still ran.
      let threw = false;
      try {
        await collabParser!(tab, "# hi");
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
    } finally {
      setFormats([]);
    }
  });

  test("the freeze notifier is a KEYED warning, not a stack of identical toasts", () => {
    /* A source-canonical freeze is a STATE the author is being held in, not an error, and a run of
       them is one message. The bootstrap is the only place that decides that — `collab-session.ts`
       hands it a string and knows nothing about toasts — so the injection is what has to be
       checked, not the sentence. */
    expect(collabNotifier).not.toBeNull();
    statusMessages.length = 0;
    collabNotifier!("Source is canonical while the file is open in Code view.");
    expect(statusMessages.at(-1)).toBe("Source is canonical while the file is open in Code view.");
    expect(notifyCalls.at(-1)).toMatchObject({
      options: { key: "collab.freeze", source: "Collaboration" },
      severity: "warn",
    });
  });
});

describe("multi-window project routing", () => {
  test("openRecentProject routes to a new window when this window holds a project", async () => {
    const openInNew = mock(async (_root: string) => ({ focused: false }));
    platform.openProjectInNewWindow = openInNew;
    try {
      const before = state.calls.filter((c) => c[0] === "readFile").length;
      await toolbarCtx.openRecentProject("/other/site");
      expect(openInNew).toHaveBeenCalledWith("/other/site");
      // Early return: this window's project stays put, no project.json read.
      expect(state.calls.filter((c) => c[0] === "readFile").length).toBe(before);
      expect(statusMessages).toHaveLength(0);
    } finally {
      delete platform.openProjectInNewWindow;
    }
  });

  test("setWindowProject dedupe bails; a fresh bind proceeds to open", async () => {
    let deduped = true;
    platform.setWindowProject = mock(async (_root: string) => ({ config: null, deduped }));
    try {
      await toolbarCtx.openRecentProject("/recent/site");
      expect(statusMessages).toHaveLength(0); // Focused the other window and bailed.

      deduped = false;
      await toolbarCtx.openRecentProject("/recent/site");
      expect(statusMessages).toHaveLength(0);
    } finally {
      delete platform.setWindowProject;
    }
  });

  test("a recent project whose folder is gone says so in a dialog, and leaves Recent", async () => {
    const { addRecentProject, getRecentProjects } = await import("../src/recent-projects");
    const { activities, resetActivities } = await import("../src/panels/activity-panel");
    resetActivities();
    addRecentProject("gone", "/gone/site");
    platform.setWindowProject = mock(async (_root: string) => ({
      config: null,
      deduped: false,
      missing: true as const,
    }));
    try {
      await toolbarCtx.openRecentProject("/gone/site");
      await flush(4);
      expect(getRecentProjects().some((entry) => entry.root === "/gone/site")).toBe(false);
      expect(activities[0]?.state).toBe("failed");
      const alert = topDialog();
      expect(alert?.getAttribute("headline")).toBe("Could not open site");
      expect(alert?.textContent).toContain("no longer exists");
      alert?.dispatchEvent(new Event("close"));
    } finally {
      delete platform.setWindowProject;
    }
  });

  test("a recent project whose folder is gone is reported when another window would have opened it", async () => {
    const { activities, resetActivities } = await import("../src/panels/activity-panel");
    resetActivities();
    platform.openProjectInNewWindow = mock(async (_root: string) => ({
      focused: false,
      missing: true as const,
    }));
    try {
      await toolbarCtx.openRecentProject("/gone/site");
      await flush(4);
      // Not "Opened in another window": nothing opened.
      expect(activities[0]?.state).toBe("failed");
      const alert = topDialog();
      expect(alert?.textContent).toContain("no longer exists");
      alert?.dispatchEvent(new Event("close"));
    } finally {
      delete platform.openProjectInNewWindow;
    }
  });

  test("a project whose code the user declined to run leaves this window as it was", async () => {
    platform.setWindowProject = mock(async (_root: string) => ({
      config: null,
      declined: true as const,
      deduped: false,
    }));
    try {
      const before = state.calls.filter((c) => c[0] === "readFile").length;
      await toolbarCtx.openRecentProject("/recent/site");
      expect(state.calls.filter((c) => c[0] === "readFile").length).toBe(before);
    } finally {
      delete platform.setWindowProject;
    }
  });

  /* THE TARGET, HONOURED — the half `editor/shortcuts.ts` asks for and this file has to deliver.
     `openProjectFlow` puts the choice to the user and hands the answer to this hook, which was
     wired as `openProject: () => openProject()` against a function that declared no parameter: the
     answer was collected and dropped, and "New Window" fell through to the branch that re-roots
     THIS window. Every assertion below is about the window that asked being left alone. */
  describe("the openProject hook", () => {
    /** The desktop pair: a window to open into, and a picker that binds nothing. */
    function installNewWindowPlatform(focused = false) {
      const openInNew = mock(async (_root: string) => ({ focused }));
      const pick = mock(async () => ({ name: "Other", root: "/other/site" }));
      platform.openProjectInNewWindow = openInNew;
      platform.pickProject = pick;
      return { openInNew, pick };
    }

    const runHook = (target: ProjectOpenTarget) => shortcutHooks!.openProject(target);

    test('"newWindow" picks a project and opens it elsewhere, leaving this window on its own', async () => {
      const { openInNew, pick } = installNewWindowPlatform();
      try {
        const rootBefore = platform.projectRoot;
        const bindingPicks = state.calls.filter((c) => c[0] === "openProject").length;

        const outcome = await runHook("newWindow");

        expect(pick).toHaveBeenCalledTimes(1);
        expect(openInNew).toHaveBeenCalledWith("/other/site");
        expect(outcome).toBe("newWindow");
        // `platform.openProject()` is the picker that RE-ROOTS this window as it picks. Reaching
        // It here is the bug: the file browser opened, and the project it chose replaced this one.
        expect(state.calls.filter((c) => c[0] === "openProject")).toHaveLength(bindingPicks);
        expect(platform.projectRoot).toBe(rootBefore);
      } finally {
        delete platform.openProjectInNewWindow;
        delete platform.pickProject;
      }
    });

    test('"newWindow" reports a focus when the backend raised a window that already had it', async () => {
      const { openInNew } = installNewWindowPlatform(true);
      try {
        expect(await runHook("newWindow")).toBe("focused");
        expect(openInNew).toHaveBeenCalledWith("/other/site");
      } finally {
        delete platform.openProjectInNewWindow;
        delete platform.pickProject;
      }
    });

    test('"newWindow" declined at the trust prompt reports a cancel', async () => {
      const openInNew = mock(async (_root: string) => ({
        declined: true as const,
        focused: false,
      }));
      platform.openProjectInNewWindow = openInNew;
      platform.pickProject = mock(async () => ({ name: "Other", root: "/other/site" }));
      try {
        expect(await runHook("newWindow")).toBe("cancelled");
        expect(openInNew).toHaveBeenCalledWith("/other/site");
      } finally {
        delete platform.openProjectInNewWindow;
        delete platform.pickProject;
      }
    });

    test("a cancelled picker opens no window and changes nothing", async () => {
      const openInNew = mock(async (_root: string) => ({ focused: false }));
      platform.openProjectInNewWindow = openInNew;
      platform.pickProject = mock(async () => null);
      try {
        expect(await runHook("newWindow")).toBe("cancelled");
        expect(openInNew).not.toHaveBeenCalled();
      } finally {
        delete platform.openProjectInNewWindow;
        delete platform.pickProject;
      }
    });

    test('"thisWindow" still goes through the platform picker that binds this window', async () => {
      const bindingPicks = state.calls.filter((c) => c[0] === "openProject").length;
      // The mock's `openProject` resolves null (a cancelled native dialog), so the outcome reports
      // The nothing that happened rather than the open it was asked for.
      expect(await runHook("thisWindow")).toBe("cancelled");
      expect(state.calls.filter((c) => c[0] === "openProject")).toHaveLength(bindingPicks + 1);
    });

    test("a target is not needed to open into this window — the default is where you are", async () => {
      // The toolbar button and the welcome screen call the same private function with no argument.
      const bindingPicks = state.calls.filter((c) => c[0] === "openProject").length;
      await toolbarCtx.openProject();
      expect(state.calls.filter((c) => c[0] === "openProject")).toHaveLength(bindingPicks + 1);
    });
  });
});

describe("remaining wiring arrows", () => {
  test("toolbar saveFile writes the active document through the platform", async () => {
    const tab = openShellTab();
    tab.doc.dirty = true;
    const before = state.calls.filter((c) => c[0] === "writeFile").length;
    await toolbarCtx.saveFile();
    expect(state.calls.filter((c) => c[0] === "writeFile").length).toBe(before + 1);
  });

  test("saving a component definition rewrites its registry entry for the instances", async () => {
    /* The registry is a snapshot the scan took at open, and the Content tab's Component Settings
       for an INSTANCE read a prop's `format` from it: `format: "image"` added to the definition
       drew a text box on every instance until the project was reopened. A save rewrites the entry
       through the extractor the scan uses, and tells the two non-reactive readers. */
    const { componentRegistry } = await import("../src/files/components");
    const tab = openShellTab(
      { state: { imageSrc: { default: "", format: "image" } }, tagName: "mas-service-card" },
      { documentPath: "components/mas-service-card.json" },
    );
    tab.doc.dirty = true;
    await toolbarCtx.saveFile();
    const entry = componentRegistry.find((c) => c.tagName === "mas-service-card");
    expect(entry?.path).toBe("components/mas-service-card.json");
    expect(entry?.props).toEqual([{ default: "", format: "image", name: "imageSrc" }]);
  });

  test("saving a document's script draws every pane again, and a save that leaves it alone does not", async () => {
    /* A script reaches the canvas when its document is saved (`spec.md` §23.2), and a save changes
       nothing in the document, so no pane would draw again without being told. */
    const tab = openShellTab(
      {
        children: [
          {
            attributes: { type: "module" },
            tagName: "script",
            textContent: "export const greet = () => 'one';",
          },
        ],
        tagName: "x-greeter",
      },
      { documentPath: "components/x-greeter.json" },
    );
    // A document is addressed by the URL a frame reads it from, and this page is at about:blank.
    platform.canvasUrl = "http://localhost:3000/packages/studio/canvas.html";
    try {
      tab.doc.dirty = true;
      renderCanvasMock.mockClear();
      await toolbarCtx.saveFile();
      expect(renderCanvasMock).toHaveBeenCalled();

      // Saved again with the script as it was: nothing a canvas shows has moved.
      tab.doc.dirty = true;
      renderCanvasMock.mockClear();
      await toolbarCtx.saveFile();
      expect(renderCanvasMock).not.toHaveBeenCalled();

      tab.doc.document.children = [
        {
          attributes: { type: "module" },
          tagName: "script",
          textContent: "export const greet = () => 'two';",
        },
      ];
      tab.doc.dirty = true;
      await toolbarCtx.saveFile();
      expect(renderCanvasMock).toHaveBeenCalled();
      // And what was drawn is what was written.
      expect(state.files.get("components/x-greeter.json")).toContain("'two'");
    } finally {
      delete platform.canvasUrl;
    }
  });

  test("a grid save tells source control, as a document save does", async () => {
    /* A grid commits through its source, not through the document save path, so the bootstrap
       wires the grid's own saved listener to source control: without it the Publish count stayed
       stale until someone pressed Refresh. */
    const { createGridController } = await import("../src/grid/grid-controller");
    const tab = openShellTab();
    const source: Parameters<typeof createGridController>[1] = {
      capabilities: { delete: false, insert: false, remotePaging: false, remoteSort: false },
      columns: async () => [{ editable: true, field: "title", kind: "string", title: "Title" }],
      commit: async (batch) => ({
        cells: batch.cells.map((c) => ({ field: c.field, ok: true, rowKey: c.rowKey })),
        deletes: [],
        inserts: [],
      }),
      id: "test://grid",
      label: "Test grid",
      rows: async () => ({ rows: [{ cells: { title: "One" }, key: "a" }], total: 1 }),
    };
    const controller = createGridController(tab, source);
    await controller.load();
    controller.buffer.setCell("a", "title", "Renamed");
    const { rev } = shell.git;
    await controller.save();
    expect(shell.git.rev).toBe(rev + 1);
  });

  test("welcome openRecentProject opens the project directly", async () => {
    await welcomeCtx.openRecentProject("/recent/site");
    expect(statusMessages).toHaveLength(0);
  });

  test("the bootstrap paints the statusbar once, directly", () => {
    // `setStatusbarRenderer` is gone with `statusMessage`: it existed only so a transient message
    // Could ask the bar to repaint. The bar's own effect owns that now.
    expect(renderStatusbarMock).toHaveBeenCalledWith();
  });

  test("an upload refreshes all three caches that list project files", async () => {
    // Every upload surface funnels through uploadAssets, and the three caches it has to invalidate
    // Live in modules that all import media-upload — so the bootstrap injects the refresher rather
    // Than media-upload importing them back. This is the only place that closure is exercised.
    const { uploadAssets } = await import("../src/files/media-upload");
    // The refresher re-reads a directory into `projectState.dirs`, so a project has to be open —
    // Which is the real precondition too: there is nowhere to upload to without one.
    await welcomeCtx.openRecentProject("/recent/site");
    await waitFor(recentProjectOpened);
    const before = state.calls.filter((c) => c[0] === "listDirectory").length;

    const uploaded = await uploadAssets([
      new File([new Uint8Array([1, 2, 3])], "hero.png", { type: "image/png" }),
    ]);

    expect(uploaded).toHaveLength(1);
    expect(state.calls.some((c) => c[0] === "uploadFile")).toBe(true);
    // The handler re-reads the upload directory after the write — one more listDirectory than the
    // Pre-flight name check alone would make.
    expect(state.calls.filter((c) => c[0] === "listDirectory").length).toBeGreaterThan(before + 1);
  });

  test("bytes replaced in place have every pane draw again, which an upload does not need", async () => {
    // A re-list cannot show this change, because the listing is the same (studio.md §3.4).
    const { announceMediaChanged } = await import("../src/files/media-upload");
    await welcomeCtx.openRecentProject("/recent/site");
    await waitFor(recentProjectOpened);
    renderCanvasMock.mockClear();
    await announceMediaChanged("public/media");
    expect(renderCanvasMock).not.toHaveBeenCalled();
    await announceMediaChanged("public/media", "public/media/hero.png");
    // One draw per pane, each named: the shell has no one pane that owns the picture.
    expect(renderCanvasMock.mock.calls.length).toBeGreaterThan(0);
    expect(String(renderCanvasMock.mock.calls[0])).toBe(workspace.panes[0]!.id);
  });
});
