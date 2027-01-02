/**
 * Shell-misc diff gaps — one refusal apiece, in six modules the named-shell change touched.
 *
 * Every case here is a guard: the branch that says "not this one". They are the branches nothing
 * else in the suite reaches, because reaching a refusal takes a caller that asks for the thing the
 * guard exists to withhold — a scope stack for a pane no engine owns, a session for a project that
 * is not open, a second read of a collection already being read, a re-join for a tab that never
 * left. Each test therefore asserts what did NOT happen, and pairs it with the neighbouring call
 * that DOES happen, so "nothing" is the guard talking rather than a dead fixture.
 */
import {
  flush,
  installMockPlatform,
  pointer,
  resetStudioState,
  mountOverlayLayers,
} from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { nothing } from "lit-html";
import { notifyModule } from "./notify-mock";
import { createMockCollabHub, settleCollab, waitForCollab } from "./collab-mock";
import { mockFormatAction, seedMarkdownFormat } from "./format-fixture";
import { keyScopeStack, makeContext } from "../src/commands/context";
import { persistedSession } from "../src/shell";
import { mountSchemaForm, resetSchemaForms } from "../src/ui/schema-form";
import { invalidateReferenceEntries } from "../src/ui/form-controls";
import { seedPublishConnected } from "../src/publish/publish-panel";
import { initLayers } from "../src/ui/layers";
import {
  projectConfigPath,
  projectConfigDocument,
  resetProjectConfigDocument,
} from "../src/tabs/project-config";
import { projectState } from "../src/store";
import { closeAllTabs, openTab } from "../src/workspace/workspace";
import { resetCollabForTests, setCollabEnabled } from "../src/collab/collab-session";
import { collabState } from "../src/collab/collab-state";
import type { MockPlatformState } from "./harness";
import type { EditorKind } from "../src/commands/context";
import type { CommandRegistry } from "../src/commands/registry";
import type { StudioCommandHooks } from "../src/editor/shortcuts";
import type { saveFile } from "../src/files/file-ops";
import type { JxPath } from "../src/state";
import type { JxMutableNode } from "@jxsuite/schema/types";

mountOverlayLayers(document.body);
initLayers();

// ─── commands/context.ts — the pane no engine owns ───────────────────────────

describe("keyScopeStack — surfaces that are not an editing engine", () => {
  test("every non-engine editor kind gets the bare global stack, and the engines do not", () => {
    const bare: EditorKind[] = ["none", "config", "diff", "entry", "home"];
    for (const kind of bare) {
      expect(keyScopeStack(makeContext({ editor: { kind } })), kind).toEqual(["global"]);
    }
    // The switch's other arms, so "global" is a decision this branch makes rather than the only
    // Answer the function can give.
    expect(keyScopeStack(makeContext({ editor: { kind: "grid" } }))).toEqual(["grid", "global"]);
    expect(keyScopeStack(makeContext({ editor: { kind: "code" } }))).toEqual(["code", "global"]);
    expect(keyScopeStack(makeContext({ editor: { kind: "canvas" } }))).toEqual([
      "canvas",
      "global",
    ]);
  });
});

// ─── shell.ts — a session for a project that is not open ─────────────────────

const SESSION = {
  focusedPane: "primary",
  panes: [{ activeFile: "pages/index.json", files: ["pages/index.json"], id: "primary" }],
  ui: {},
};

describe("persistedSession — no project root", () => {
  afterEach(() => {
    localStorage.clear();
  });

  test('a null root reads nothing, not the record stored under the key "…::null"', () => {
    // The key `${PREFIX}${root}` interpolates a null root as the four characters "null", so a
    // Reader without the guard would restore whatever a project literally named that had left.
    localStorage.setItem("jx-studio-project::null", JSON.stringify({ session: SESSION }));
    localStorage.setItem("jx-studio-project::/tmp/site", JSON.stringify({ session: SESSION }));

    expect(persistedSession(null)).toBeNull();
    // The same bytes under a real root ARE a session the reader accepts, so the null answer above
    // Is the guard rather than a session shape `readSession` would have rejected anyway.
    expect(persistedSession("/tmp/site")?.panes[0]?.files).toEqual(["pages/index.json"]);
  });
});

// ─── ui/form-controls.ts — one read per collection ───────────────────────────

const AUTHOR_CONFIG = {
  content: {
    authors: { format: "Markdown", schema: {}, source: "./content/authors/" },
  },
};

/**
 * Draw one reference field into `container`.
 *
 * The schema form is a document now, and so is the control it dispatches to
 * (`surfaces/reference-field.json`), so what the engine hands back is the element the form lives in
 * rather than a template: the container is ATTACHED (a kit element renders on connect) and the host
 * is placed in it. Re-mounting under the same key is what the control's own `rerender` hook does.
 */
function mountReference(container: HTMLElement, key: string): void {
  document.body.append(container);
  const draw = () =>
    mountSchemaForm(
      key,
      { properties: { author: { $ref: "#/content/authors" } } },
      { author: "" },
      {
        onChange: () => {
          /* Not committed here */
        },
        rerender: () => {
          draw();
        },
      },
    );
  container.append(draw());
}

function optionsIn(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll('[part="picker"] option [part="text"]')].map(
    (text) => text.textContent,
  );
}

function directoryReads(state: MockPlatformState): unknown[] {
  return state.calls.filter((call) => call[0] === "listDirectory").map((call) => call[1]);
}

/**
 * Poll until `cond()` holds. The control reaches its collection reader through a DYNAMIC import, so
 * the first paint waits on a real module load rather than on a fixed number of microtasks.
 */
async function waitFor(cond: () => boolean, tries = 60): Promise<void> {
  for (let i = 0; i < tries && !cond(); i += 1) {
    await flush(1);
  }
}

describe("the reference control reads a collection once", () => {
  test("a second field drawn while the first read is still in flight starts no second read", async () => {
    const { state } = installMockPlatform(
      { formatAction: mockFormatAction },
      {
        "content/authors/ada.md": "---\ntitle: Ada\n---\n",
        "content/authors/grace.md": "---\ntitle: Grace\n---\n",
      },
    );
    seedMarkdownFormat();
    resetStudioState({ projectConfig: AUTHOR_CONFIG });
    invalidateReferenceEntries();

    /* Both mounts happen in the same tick: the cache holds an UNSETTLED promise, which is the only
       moment the in-flight branch is reachable (a settled collection renders straight from
       `entryIdResult` and never asks again). Both fields must still END UP with the entries — one
       READ is the guard, not one waiter, and the second control redraws itself when it lands. */
    resetSchemaForms();
    const first = document.createElement("div");
    const second = document.createElement("div");
    mountReference(first, "ref-first");
    mountReference(second, "ref-second");
    /* Waiting for the ENTRIES, not for any option: both pickers draw "Loading…" while the read is
       in flight, and a wait that stopped there could pass before the read had even started. */
    await waitFor(() => optionsIn(first).includes("ada") && optionsIn(second).includes("ada"));

    expect(directoryReads(state)).toEqual(["content/authors"]);
    expect(optionsIn(first)).toEqual(["—", "ada", "grace"]);
    expect(optionsIn(second)).toEqual(["—", "ada", "grace"]);
    resetSchemaForms();
    first.remove();
    second.remove();
  });
});

// ─── publish/publish-panel.ts — Refresh re-asks Cloudflare ───────────────────

function publishBodyText(): string {
  return (
    document
      .querySelector('#layer-modal jx-dialog[part="publish"]')
      ?.textContent.replaceAll(/\s+/g, " ") ?? ""
  );
}

/** A control on the publish surface, by the `part` it carries — the panel is a document now. */
function publishButton(part: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#layer-modal [part="${part}"]`);
}

describe("the publish panel's Refresh button", () => {
  test("re-reads the connection and repaints when Cloudflare no longer knows us", async () => {
    resetStudioState({
      projectConfig: {
        build: {
          adapter: "cloudflare-pages",
          deploy: {
            accountId: "a".repeat(32),
            projectName: "my-site",
            provider: "cloudflare-pages",
          },
        },
        name: "My Site",
      },
    });
    // The credential was revoked since the panel was seeded: the refresh must find that out.
    const cfConnection = mock(() => Promise.resolve(null));
    installMockPlatform({ cfApi: mock(async () => ({})), cfConnection });

    seedPublishConnected({
      deployment: {
        createdOn: "2026-07-06T00:00:00Z",
        environment: "production",
        id: "d1",
        stage: "deploy",
        status: "success",
        url: "https://main.my-site.pages.dev",
      },
    });
    await flush();
    // The seam bypasses loadConnection entirely, so nothing has asked Cloudflare yet.
    expect(publishBodyText()).toContain("Connected to Pages project");
    expect(cfConnection).not.toHaveBeenCalled();

    pointer(publishButton("refresh")!, "click");
    await flush();

    expect(cfConnection).toHaveBeenCalledTimes(1);
    const refreshed = publishBodyText();
    expect(refreshed).not.toContain("Connected to Pages project");
    expect(refreshed).toContain("Cloudflare API token");
  });
});

// ─── tabs/project-config.ts — the unbound document stops syncing ─────────────

describe("the project.json bind effect", () => {
  beforeEach(() => {
    resetProjectConfigDocument();
    closeAllTabs();
    installMockPlatform();
  });

  afterEach(() => {
    resetProjectConfigDocument();
    closeAllTabs();
  });

  test("a document that is no longer the bound one stops writing into projectState", () => {
    const alpha = { name: "Alpha" };
    resetStudioState({ projectConfig: alpha });
    const tab = openTab({
      document: alpha,
      documentPath: projectConfigPath(),
      id: projectConfigPath(),
    });
    projectConfigDocument();

    /* Unbinding leaves the tab — and therefore its effect scope — alive: the tab belongs to the
       workspace, not to this module. So the effect still fires on the next document swap, and the
       guard is the only thing between a stale binding and a project state pointing at a document
       nobody adopted. */
    resetProjectConfigDocument();
    const stateBefore = projectState!.projectConfig;
    tab.doc.document = { name: "Beta" };
    expect(projectState!.projectConfig).toBe(stateBefore);
    expect(projectState!.projectConfig?.name).not.toBe("Beta");

    // Re-bound, the very same swap DOES land — the effect was live all along.
    projectConfigDocument();
    tab.doc.document = { name: "Gamma" };
    expect(projectState!.projectConfig?.name).toBe("Gamma");
  });
});

// ─── collab/collab-session.ts — joining a session already joined ─────────────

const COLLAB_DOC: JxMutableNode = {
  children: [{ tagName: "p", textContent: "Hello" }],
  tagName: "div",
};
const COLLAB_PATH = "pages/shell-misc.json";

describe("setCollabEnabled is idempotent", () => {
  beforeEach(() => {
    closeAllTabs();
    resetCollabForTests();
  });

  afterEach(() => {
    closeAllTabs();
    resetCollabForTests();
  });

  test("sharing a document that was never opted out installs nothing", async () => {
    // Opened while the platform could not collaborate: `ensureCollab` refused, so no watcher.
    installMockPlatform();
    const tab = openTab({
      document: structuredClone(COLLAB_DOC),
      documentPath: COLLAB_PATH,
      id: COLLAB_PATH,
    });

    // The platform gains the capability afterwards — a room is now reachable for this path.
    const hub = createMockCollabHub();
    installMockPlatform({ collab: hub.capability });

    setCollabEnabled(tab, true);
    await settleCollab();
    // Already enabled, so this said nothing and nothing happened.
    expect(collabState(tab).active).toBe(false);
    expect(hub.connectionCount(COLLAB_PATH)).toBe(0);

    /* A real change of value does reach the room, which is what makes the silence above a refusal
       rather than a platform that cannot connect.

       `waitForCollab`, not `settleCollab`, and the difference is why this test flaked in CI and
       nowhere else: a disable-then-enable flip is the longest attach chain in the suite — a
       teardown and then a connect — and `settleCollab`'s six turns covered it on a developer's
       machine and not on a loaded runner. The claim is about the end state, so the wait is too. */
    setCollabEnabled(tab, false);
    setCollabEnabled(tab, true);
    await waitForCollab(() => collabState(tab).active);
    expect(collabState(tab).active).toBe(true);
    expect(hub.connectionCount(COLLAB_PATH)).toBe(1);

    setCollabEnabled(tab, false);
    await settleCollab();
  });
});

// ─── studio.ts — the save hook takes no target ───────────────────────────────

/** The bootstrap's save hook, typed with the stray arguments a command registry may pass it. */
interface CapturedHooks {
  buildSite: () => void | Promise<void>;
  saveDocument: (...args: (string | { id: string })[]) => void | Promise<void>;
}

/**
 * Where the stubbed `registerStudioCommands` leaves the hooks it was handed. A holder rather than a
 * `let`, because control flow cannot see the boot's callback assign a local and would keep it
 * `null`.
 */
interface HookCapture {
  hooks: CapturedHooks | null;
}

/**
 * LAST in the file, deliberately. Booting `src/studio.ts` needs a dozen leaf modules mocked, and
 * `mock.module` is process-wide and permanent — every describe above must have run against the real
 * ones first.
 */
describe("the bootstrap's saveDocument hook", () => {
  test("saves the active document, never the argument the registry happened to pass; buildSite runs the build", async () => {
    const noop = () => {
      /* Stub */
    };
    class StubEventSource {
      addEventListener = noop;
      removeEventListener = noop;
      close = noop;
    }
    /* The boot only constructs an EventSource and adds or removes listeners on it, only ever
       schedules idle work through the pair below, and only calls `fetch` itself, answered here as a
       server with nothing to serve; so these stand-ins cover every member it reads. */
    Object.assign(globalThis, {
      EventSource: StubEventSource,
      cancelIdleCallback: (id: number) => {
        clearTimeout(id);
      },
      fetch: mock(async () => new Response("{}", { status: 404 })),
      requestIdleCallback: (cb: IdleRequestCallback) =>
        setTimeout(() => {
          cb({ didTimeout: false, timeRemaining: () => 50 });
        }, 0),
    });

    document.body.innerHTML = `
      <div id="app">
        <div id="toolbar"></div>
        <div id="tab-strip"></div>
        <div id="activity-bar"></div>
        <div id="left-panel"></div>
        <div id="resize-left" part="dock-handle"></div>
        <div class="pane-stage" data-jx-region="pane.primary"></div>
        <div id="resize-right" part="dock-handle"></div>
        <div id="right-panel"></div>
        <div id="statusbar"></div>
      </div>
      <div id="layer-popover"></div>
      <div id="layer-modal"></div>
      <div id="layer-dialog"></div>
    `;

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
    void mock.module("../src/surfaces/statusbar.ts", () => ({
      mountStatusbar: mock(() => {}),
      renderStatusbar: mock(() => {}),
      unmountStatusbar: mock(() => {}),
    }));
    void mock.module("../src/services/notify.ts", () => notifyModule(() => {}));
    /* The toolbar's Build Site verb; the hooks object below reaches it through this module. */
    const runBuildSiteSpy = mock(async () => {});
    void mock.module("../src/surfaces/commandbar.ts", () => ({
      mount: mock(() => {}),
      render: mock(() => {}),
      runBuildSite: runBuildSiteSpy,
      unmount: mock(() => {}),
    }));
    void mock.module("../src/surfaces/welcome.ts", () => ({
      initWelcome: mock(() => {}),
      renderWelcome: mock(() => {}),
    }));
    void mock.module("../src/panels/block-action-bar.ts", () => ({
      commandIcon: mock(() => nothing),
      commandTooltip: mock(() => ""),
      dismissBlockActionBar: mock(() => {}),
      dismissLinkPopover: mock(() => {}),
      initBlockActionBar: mock(() => {}),
      blockBarCommands: mock(() => []),
      formatCommands: mock(() => []),
      isEditChromeTarget: mock(() => false),
      registerSelectionCommands: mock(() => {}),
      releaseBlockActionBar: mock(() => {}),
      renderBlockActionBar: mock(() => {}),
      returnFocusToCanvas: mock(() => {}),
      runCommand: mock(() => {}),
      selectionCommandRegistry: () => ({
        disabledReason: () => {},
        forPlacement: () => [],
        keymap: { formatBinding: () => {} },
      }),
      showCommandOverflow: mock(() => {}),
      suppressBlockActionBar: mock(() => {}),
      withCommandTarget: <T>(_path: JxPath, fn: () => T) => fn(),
    }));
    void mock.module("../src/canvas/canvas-render.ts", () => ({
      handOverCanvasStage: mock(() => {}),
      initCanvasRender: mock(() => {}),
      redefineElementOnCanvases: mock(() => 0),
      replaceCanvasRealms: mock(() => Promise.resolve()),
      registerSelectionSetCommand: mock(() => {}),
      renderCanvas: mock(() => {}),
      renderOverlays: mock(() => {}),
      scheduleCanvasRender: mock(() => {}),
    }));
    void mock.module("../src/canvas/canvas-patcher.ts", () => ({
      applyPatchBatch: mock(() => {}),
      classifyOps: mock(() => ({ patchable: false, reason: "mock" })),
      consumePatchedDocument: mock(() => false),
      escalateToFullRender: mock(() => {}),
      initCanvasPatcher: mock(() => {}),
    }));

    /* The module under assertion. `saveFile` is the only export the hook touches; the other seven
       exist because a `mock.module` replaces the WHOLE module for every importer in the boot
       graph. */
    const saveFileSpy = mock(async (..._args: Parameters<typeof saveFile>) => true);
    void mock.module("../src/files/file-ops.ts", () => ({
      confirmFileDelete: mock(async () => false),
      downloadFile: mock(async () => {}),
      uploadFile: mock(async () => {}),
      openFile: mock(async () => {}),
      parseFormatSource: mock(async () => ({})),
      parseSourceForPath: mock(async () => ({})),
      renamePromptMessage: mock(async () => ""),
      saveFile: saveFileSpy,
      serializeDocument: mock(async () => ""),
    }));

    /* The registry calls a hook with whatever the command's argument record carried, so the captured
       `saveDocument` is typed with the argument list this test hands it; a zero-parameter hook is
       assignable to it, which is the point under test. */
    const captured: HookCapture = { hooks: null };
    void mock.module("../src/editor/shortcuts.ts", () => ({
      focusActivePane: () => {},
      settleKeyboard: () => {},
      initShortcuts: mock(() => {}),
      installStageGestures: () => () => {},
      registerStudioCommands: (_registry: CommandRegistry, given: StudioCommandHooks) => {
        captured.hooks = given;
      },
    }));

    /* A backend that refuses the boot's warm-up activation still gets its render: the refusal is
       reported, never an unhandled rejection. */
    const consoleError = console.error;
    const logged: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    installMockPlatform({
      activate: async () => {
        throw new Error("refused");
      },
    });
    await import("../src/studio");
    await flush();
    console.error = consoleError;
    expect(logged.some((args) => args[0] === "Boot activation failed:")).toBe(true);

    const hook = captured.hooks;
    expect(hook).not.toBeNull();

    /* The registry calls its hooks with whatever a command's argument record carried. `saveFile`
       takes an OPTIONAL tab and would treat that as the document to write, so the wrapper names the
       ACTIVE tab itself and ignores what it was handed. */
    openTab({ document: { tagName: "div" }, id: "save-hook-tab" });
    const sentinel = { id: "not-a-tab" };
    const answer = await hook!.saveDocument(sentinel, "and-another");

    expect(saveFileSpy).toHaveBeenCalledTimes(1);
    expect(saveFileSpy.mock.calls[0]).toHaveLength(1);
    expect(saveFileSpy.mock.calls[0]![0]?.id).toBe("save-hook-tab");
    // And it does not forward the verdict either — the hook's contract is Promise<void>.
    expect(answer).toBeUndefined();

    /* The same hooks object carries Build Site, which must reach the toolbar's build rather than a
       copy of it. */
    await hook!.buildSite();
    expect(runBuildSiteSpy).toHaveBeenCalledTimes(1);
  });
});
