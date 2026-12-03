/**
 * Diff gaps across the four Files modules — the branches the rest of the Files suite never enters.
 *
 * Each case here is a fall-through nobody was standing on: the session restore that actually
 * restores something (and the second pane it has to build first), a `.csv` whose grid editor
 * refuses to open, the "Loading…" placeholder sitting in the keyboard's path, a grid tab's save
 * verdict, and a component that can be named neither by package nor by path being un-imported.
 */
import { flush, installMockPlatform } from "./harness";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { requireProjectState, setProjectState } from "../src/store";
import {
  PRIMARY_PANE,
  SECONDARY_PANE,
  closeAllTabs,
  closePane,
  focusPane,
  openTab,
  paneBeside,
  paneById,
  setWorkspaceProject,
  workspace,
} from "../src/workspace/workspace";
import { problems, resetNotifications } from "../src/services/notify";
import { MARKDOWN_FORMAT, mockFormatAction, seedMarkdownFormat } from "./format-fixture";
import { disableElement } from "../src/files/elements";
import type { ElementsEntry } from "../src/files/elements";
import type { ComponentEntry } from "../src/files/components";
import type { DirEntry, ProjectState } from "../src/types";
import type { JsonObject } from "@jxsuite/schema/types";
import type { Tab } from "../src/tabs/tab";

void mock.module("@atlaskit/pragmatic-drag-and-drop/element/adapter", () => ({
  draggable: () => () => {},
  dropTargetForElements: () => () => {},
  monitorForElements: () => () => {},
}));

/** What the (mocked) CSV grid editor does when `openFileInTab` hands it a path. */
let csvOpenFails: Error | null = null;
void mock.module("../src/grid/grid-open", () => ({
  openCsvGridTab: async (
    path: string,
    opts: { paneId?: string; focus?: boolean; preview?: boolean } = {},
  ) => {
    if (csvOpenFails) {
      throw csvOpenFails;
    }
    return openTab({
      document: { children: [], tagName: "div" },
      documentPath: path,
      id: path,
      ...(opts.paneId !== undefined && { paneId: opts.paneId }),
      ...(opts.preview === true && { preview: true }),
      ...(opts.focus === false && { focus: false }),
    });
  },
  openPagesGrid: async () => {},
}));

/** Tabs this file has declared to be grid tabs, keyed by the raw tab `openTab` handed back. */
const gridTabs = new Map<
  Tab,
  { save: () => Promise<void>; serializeForSource: () => string | null }
>();
void mock.module("../src/grid/grid-controller", () => ({
  ROW_KEY_FIELD: "__key",
  getGridController: (tab: Tab | null) => (tab === null ? null : (gridTabs.get(tab) ?? null)),
}));

const {
  mountFilesPanel,
  openFileInTab,
  openLastSessionOrHome,
  setSessionWorkspaceShow,
  unmountFilesPanel,
} = await import("../src/files/files");
const { saveFile } = await import("../src/files/file-ops");
const { serializeDocument } = await import("../src/files/serialize-document");

// ─── Local helpers ────────────────────────────────────────────────────────────

/** Derive DirEntry[] (with `type`, as files.ts expects) from the mock platform's file map. */
function dirEntries(files: Map<string, string>, dir: string): DirEntry[] {
  const prefix = dir === "." || dir === "" ? "" : dir.endsWith("/") ? dir : `${dir}/`;
  const seen = new Map<string, DirEntry>();
  for (const path of files.keys()) {
    if (prefix && !path.startsWith(prefix)) {
      continue;
    }
    const rest = path.slice(prefix.length);
    const [head] = rest.split("/");
    if (!head || seen.has(head)) {
      continue;
    }
    seen.set(head, {
      name: head,
      path: prefix + head,
      type: rest.includes("/") ? "directory" : "file",
    });
  }
  return [...seen.values()];
}

/** Mock platform whose listDirectory speaks files.ts' `type`-based DirEntry shape. */
function installFsPlatform(seed: Record<string, string> = {}) {
  const handle = installMockPlatform(
    {
      formatAction: mockFormatAction,
      listFormats: async () => [MARKDOWN_FORMAT],
    },
    seed,
  );
  handle.platform.listDirectory = async (dir: string) => {
    handle.state.calls.push(["listDirectory", dir]);
    return dirEntries(handle.state.files, dir);
  };
  return handle;
}

function siteState(overrides: Partial<ProjectState> = {}) {
  setProjectState({
    dirs: new Map(),
    expanded: new Set(),
    isSiteProject: true,
    name: "Demo",
    projectConfig: { name: "Demo" },
    projectDirs: [],
    projectRoot: ".",
    searchQuery: "",
    selectedPath: null,
    ...overrides,
  });
}

/** Write the per-project record `persistedSession` reads, for `root`. */
function storeSession(root: string, session: JsonObject): void {
  localStorage.setItem(
    `jx-studio-project::${root}`,
    JSON.stringify({ activeLayout: null, layouts: [], session }),
  );
}

/** The documents a pane is holding, in strip order. */
function documentsIn(paneId: string): (string | null | undefined)[] {
  return (paneById(paneId)?.tabOrder ?? []).map((id) => workspace.tabs.get(id)?.documentPath);
}

beforeEach(() => {
  closeAllTabs();
  closePane(SECONDARY_PANE);
  focusPane(PRIMARY_PANE);
  setProjectState(null);
  setWorkspaceProject(null);
  gridTabs.clear();
  csvOpenFails = null;
  localStorage.clear();
  resetNotifications();
  seedMarkdownFormat();
});

// ─── openLastSessionOrHome ────────────────────────────────────────────────────

describe("openLastSessionOrHome", () => {
  test("a two-pane session builds the second pane before filling it", async () => {
    // `receivingPane()` is the whole point of `ensureSecondPane`: `openTab` falls back to the ACTIVE
    // Pane for a `paneId` the grid does not have, so without it both documents land in the primary
    // And the split the author left the project in is silently gone.
    installFsPlatform({
      "pages/a.json": JSON.stringify({ children: [], tagName: "article" }),
      "pages/b.json": JSON.stringify({ children: [], tagName: "aside" }),
      "pages/index.json": JSON.stringify({ children: [], tagName: "main" }),
    });
    siteState({ projectRoot: "/abs/two-pane" });
    setWorkspaceProject("/abs/two-pane");
    storeSession("/abs/two-pane", {
      focusedPane: SECONDARY_PANE,
      panes: [
        { activeFile: "pages/a.json", files: ["pages/a.json"], id: PRIMARY_PANE },
        { activeFile: "pages/b.json", files: ["pages/b.json"], id: SECONDARY_PANE },
      ],
      ui: {},
    });

    expect(await openLastSessionOrHome()).toBe(true);

    expect(documentsIn(PRIMARY_PANE)).toEqual(["pages/a.json"]);
    expect(documentsIn(SECONDARY_PANE)).toEqual(["pages/b.json"]);
    expect(workspace.activePaneId).toBe(SECONDARY_PANE);
    // A restored session is an answer to "what should be open", so the home page must not also be.
    expect([...workspace.tabs.values()].map((tab) => tab.documentPath)).not.toContain(
      "pages/index.json",
    );
  });

  test("a session whose every file has moved falls through to the home page, and says so", async () => {
    installFsPlatform({ "pages/index.json": JSON.stringify({ children: [], tagName: "main" }) });
    siteState({ projectRoot: "/abs/stale" });
    setWorkspaceProject("/abs/stale");
    storeSession("/abs/stale", {
      focusedPane: PRIMARY_PANE,
      panes: [{ activeFile: null, files: ["pages/gone.json"], id: PRIMARY_PANE }],
      ui: {},
    });

    // `false` is "no SESSION was restored" — the `?project=` boot still has its own open to run.
    expect(await openLastSessionOrHome()).toBe(false);

    expect(documentsIn(PRIMARY_PANE)).toEqual(["pages/index.json"]);
    expect(paneById(SECONDARY_PANE)).toBeUndefined();
  });

  /* §22.1: the workspace persists per project root. Restoring activates tabs, and activating a tab
     enters ITS workspace, which is persisted over the stored one; so the stored id is read before
     anything opens and handed to the switch once everything has. A project left in Media, whose
     home is no document a session records, otherwise reopened in Design every time. */
  test("the workspace the project was left in is shown once its documents are open", async () => {
    installFsPlatform({ "pages/index.json": JSON.stringify({ children: [], tagName: "main" }) });
    siteState({ projectRoot: "/abs/media" });
    setWorkspaceProject("/abs/media");
    localStorage.setItem(
      "jx-studio-project::/abs/media",
      JSON.stringify({
        session: {
          focusedPane: PRIMARY_PANE,
          panes: [
            { activeFile: "pages/index.json", files: ["pages/index.json"], id: PRIMARY_PANE },
          ],
          ui: {},
        },
        workspace: "media",
      }),
    );
    const shown: string[] = [];
    setSessionWorkspaceShow((id) => {
      // What the open had already done when the switch was asked: the session is on screen.
      expect(documentsIn(PRIMARY_PANE)).toEqual(["pages/index.json"]);
      shown.push(id);
    });
    try {
      expect(await openLastSessionOrHome()).toBe(true);
    } finally {
      setSessionWorkspaceShow(null);
    }
    expect(shown).toEqual(["media"]);
  });
});

// ─── openFileInTab · the CSV grid editor ──────────────────────────────────────

describe("a .csv the grid editor cannot open", () => {
  test("is one Problem naming the file, and no tab", async () => {
    installFsPlatform({ "data/rows.csv": "a,b\n1,2\n" });
    siteState();
    csvOpenFails = new Error("unterminated quote on line 4");

    await openFileInTab("data/rows.csv");

    const problem = problems.at(-1)!;
    expect(problem.message).toBe("Could not open data/rows.csv.");
    expect(problem.detail).toContain("unterminated quote on line 4");
    expect(problem.path).toBe("data/rows.csv");
    expect(problem.source).toBe("Open File");
    // The failure is terminal: a `.csv` never falls through to the document reader behind it.
    expect(workspace.tabs.size).toBe(0);
  });

  test("a .csv that DOES open raises nothing and is the tab", async () => {
    installFsPlatform({ "data/rows.csv": "a,b\n1,2\n" });
    siteState();

    await openFileInTab("data/rows.csv");

    expect(problems).toHaveLength(0);
    expect(documentsIn(PRIMARY_PANE)).toEqual(["data/rows.csv"]);
    expect(requireProjectState().selectedPath).toBe("data/rows.csv");
  });

  test("opts.paneId reaches the grid editor, and the tree's cursor follows only when focus does", async () => {
    installFsPlatform({ "data/rows.csv": "a,b\n1,2\n" });
    siteState();
    const side = paneBeside(PRIMARY_PANE);

    await openFileInTab("data/rows.csv", { focus: false, paneId: side.id });

    expect(documentsIn(side.id)).toEqual(["data/rows.csv"]);
    expect(documentsIn(PRIMARY_PANE)).toEqual([]);
    // A side-open with the focus left behind must not move the tree's cursor either.
    expect(requireProjectState().selectedPath).toBeNull();
  });
});

/**
 * An empty file still has to answer for itself.
 *
 * Returning silently was defensible while every file the tree could create was a seeded document.
 * The format picker's `Other…` row makes an empty `main.css` or `.gitignore` an ordinary thing to
 * create, and clicking one and having NOTHING happen — no tab, no error, no toast — reads as a
 * broken tree rather than as a file Studio has no editor for.
 */
describe("an empty file", () => {
  test("that no format claims reports the same named error a non-empty one would", async () => {
    installFsPlatform({ "styles/main.css": "" });
    siteState();

    await openFileInTab("styles/main.css");

    expect(problems.at(-1)!.detail).toContain("No format class registered");
    expect(workspace.tabs.size).toBe(0);
  });

  test("that IS a document is nothing to report — there is simply nothing to show yet", async () => {
    installFsPlatform({ "pages/blank.json": "" });
    siteState();

    await openFileInTab("pages/blank.json");

    expect(problems).toHaveLength(0);
    expect(workspace.tabs.size).toBe(0);
  });
});

// ─── The tree keyboard walks the MODEL, placeholders included ─────────────────

describe("the ↓ walk and the Loading… placeholder", () => {
  test("steps over a directory still being listed onto the next real row", async () => {
    // An expanded directory nobody has listed yet contributes a placeholder row, and a placeholder
    // Is not a destination: it is not a `jx-tree-item` at all, so the element's own walk cannot see
    // It and the model step past it lands on the next real row.
    const { platform } = installFsPlatform();
    platform.listDirectory = async (dir: string) => {
      if (dir === "assets") {
        // Still in flight: the placeholder stays in the model for the whole test.
        return new Promise<DirEntry[]>(() => {});
      }
      return [
        { name: "assets", path: "assets", type: "directory" },
        { name: "one.json", path: "one.json", type: "file" },
        { name: "two.json", path: "two.json", type: "file" },
      ];
    };
    siteState({
      dirs: new Map<string, DirEntry[]>([
        [
          ".",
          [
            { name: "assets", path: "assets", type: "directory" },
            { name: "one.json", path: "one.json", type: "file" },
            { name: "two.json", path: "two.json", type: "file" },
          ],
        ],
      ]),
      expanded: new Set(["assets"]),
    });

    const host = document.createElement("div");
    document.body.append(host);
    // A mounted document needs more than one turn: the surface waits for the kit, then renders.
    mountFilesPanel(host, () => {});
    await flush(3);

    const tree = host.querySelector('[part="tree"]');
    if (!(tree instanceof HTMLElement)) {
      throw new TypeError("the Files panel drew no tree");
    }
    // Model: assets · Loading… · one.json · two.json
    expect(
      [...tree.querySelectorAll('[part="row"], [part="loading-row"]')].map((el) =>
        el.textContent.trim(),
      ),
    ).toContain("Loading…");
    // The placeholder is not a `treeitem`, so the keyboard cannot land on it at all.
    expect(tree.querySelector('[part="loading-row"]')?.getAttribute("role")).toBe("none");
    const assets = tree.querySelector('[part="row"][data-value="assets"]');
    if (!(assets instanceof HTMLElement)) {
      throw new TypeError("the tree drew no assets row");
    }
    assets.focus();

    assets.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "ArrowDown" }),
    );
    await flush();

    const focused = document.activeElement;
    expect(focused instanceof HTMLElement ? focused.dataset.value : null).toBe("one.json");
    unmountFilesPanel();
    host.remove();
  });
});

// ─── saveFile · a grid tab's own verdict ─────────────────────────────────────

describe("saving a grid tab", () => {
  /** Open a `.csv` tab and declare a grid controller for it whose save behaves as `after` says. */
  function gridTab(id: string, after: (tab: Tab) => void) {
    const tab = openTab({
      document: { children: [], tagName: "div" },
      documentPath: id,
      id,
    });
    tab.doc.dirty = true;
    gridTabs.set(tab, {
      save: async () => {
        after(tab);
      },
      serializeForSource: () => null,
    });
    return tab;
  }

  test("a commit that cleared the buffer is a save", async () => {
    const { state } = installMockPlatform({ formatAction: mockFormatAction });
    const tab = gridTab("data/clean.csv", (t) => {
      t.doc.dirty = false;
    });

    expect(await saveFile(tab)).toBe(true);
    // Per-source commit semantics, not a document write — the file is never serialized here.
    expect(state.calls.filter(([name]) => name === "writeFile")).toHaveLength(0);
  });

  test("rows the commit could not take keep the tab dirty, and that is the answer", async () => {
    const { state } = installMockPlatform({ formatAction: mockFormatAction });
    const tab = gridTab("data/partial.csv", () => {
      // A batch commit keeps failed rows dirty and mirrors that onto the tab.
    });

    expect(await saveFile(tab)).toBe(false);
    expect(tab.doc.dirty).toBe(true);
    expect(state.calls.filter(([name]) => name === "writeFile")).toHaveLength(0);
  });
});

// ─── serializeDocument · a grid tab serializes through its source ─────────────

describe("serializing a grid tab", () => {
  /*
   * The SOURCE, not the document. A grid tab's document is the grid's own shape, so serializing it
   * would show the Monaco source View something no save would ever write — and the pending edits,
   * which live in the buffer rather than the document, would be missing from it.
   */
  test("the source's pending text is what serializes, document untouched", async () => {
    installMockPlatform({ formatAction: mockFormatAction });
    const tab = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "data/live.csv",
      id: "data/live.csv",
    });
    gridTabs.set(tab, {
      save: async () => {},
      serializeForSource: () => "name,role\nAda,author\n",
    });

    expect(await serializeDocument(tab)).toBe("name,role\nAda,author\n");
  });

  // A source with nothing to say is not an answer — the document is still the fallback.
  test("a source that answers with nothing falls through to the document", async () => {
    installMockPlatform({ formatAction: mockFormatAction });
    const tab = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "data/empty.csv",
      id: "data/empty.csv",
    });
    gridTabs.set(tab, { save: async () => {}, serializeForSource: () => null });

    expect(JSON.parse(await serializeDocument(tab))).toEqual({ children: [], tagName: "div" });
  });
});

// ─── disableElement · a component nameable neither way ───────────────────────

describe("disableElement", () => {
  test("a component with no package and no path leaves the list exactly as it was", () => {
    // The registry entry is unusable, and there is nothing to look for: `computeRelativePath` would
    // Be handed `undefined` as the component's path and throw on a real importing document.
    const before: ElementsEntry[] = ["@acme/ui", { $ref: "./components/card.json" }];
    const ghost: ComponentEntry = { tagName: "x-ghost" };

    const after = disableElement(before, ghost, "pages/index.md");

    expect(after).toEqual(["@acme/ui", { $ref: "./components/card.json" }]);
    // A new list, never the caller's own array: the two levels persist it differently.
    expect(after).not.toBe(before);
  });
});
