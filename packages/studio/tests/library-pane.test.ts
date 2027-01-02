/**
 * Tests for src/browse/library-pane.ts — the Content home: one collection, browsed (studio.md
 * §9.1.2, §22.5).
 *
 * The claims this file holds to account:
 *
 * 1. **A file is in one collection or in none.** Pages are the routed files under `pages/`; an
 *    entry is in the collection `collection-match.ts` names; a template, a component or a media
 *    file is in none, and the home never lists one.
 * 2. **"No files found" is never printed for two different reasons.** A scan that could not read a
 *    directory raises a Problem carrying a Retry command and says the list is INCOMPLETE; a filter
 *    that matched nothing says which filter; an empty collection says that; and none of them is the
 *    sentence shown while the scan is still running.
 * 3. **Each collection keeps its own view**, and where its entries are published is read from the
 *    page whose `$paths.contentType` names it.
 *
 * Everything is addressed by `part`, because the pane is a document (`surfaces/library-pane.jxn`).
 * A reader's choice on the language facet is made on the NATIVE `<select>` inside `jx-select` and
 * their typing on the `<input>` inside `jx-textfield`. The per-file menu is the `menu` surface, so
 * it is read out of `#layer-popover` and its rows are addressed by id rather than by label.
 */
import {
  answerPromptDialog,
  flush,
  installMockPlatform,
  resetStudioState,
  surfaceOf,
  topDialog,
} from "./harness";
import { hintOf } from "./kit-readers";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { initLayers } from "../src/ui/layers";
import { getPlatform } from "../src/platform";
import { notify, problems, resetNotifications } from "../src/services/notify";
import libraryDoc from "../src/surfaces/library-pane.jxn?document";
import { LIBRARY_LAYOUTS } from "../src/browse/library-model";
import { activities, resetActivities } from "../src/panels/activity-panel";
import type { DirEntry } from "../src/types";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";
import type { LibraryViewKind } from "../src/surfaces/library-pane";

// ─── Seams ───────────────────────────────────────────────────────────────────

const opened: string[] = [];
const pagesAdded: string[] = [];
let deleteAnswer = true;

const committed: [string, string][] = [];
/* The real one is `files-tree.test.ts`'s to cover. This file asserts the home goes through it, which
   is what brings an open tab along, and that it does so only for a name that passed. */
void mock.module("../src/files/files.js", () => ({
  commitRename: async (from: string, to: string) => {
    committed.push([from, to]);
    return getPlatform().renameFile(from, to);
  },
  listRenameSiblings: async (path: string, source: string) => {
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
    try {
      const listed = await getPlatform().listDirectory(dir);
      return new Set(listed.map((entry) => entry.name));
    } catch (error) {
      notify.error(`Could not rename ${path}.`, { detail: String(error), path, source });
      return null;
    }
  },
  loadDirectory: () => Promise.resolve(),
  notifyMoveOutcome: (headline: string) => {
    notify.success(headline);
  },
  openFileInTab: (path: string) => {
    opened.push(path);
    return Promise.resolve();
  },
  parentDirOf: (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "."),
  renameStatus: (name: string) => `Renamed to ${name}`,
}));
void mock.module("../src/files/media-upload.js", () => ({
  DEFAULT_MEDIA_DIR: "public/media",
  MEDIA_EXTENSIONS: new Set([".png", ".jpg", ".svg"]),
  extensionOf: (name: string) => {
    const dot = name.lastIndexOf(".");
    return dot === -1 ? "" : name.slice(dot).toLowerCase();
  },
  isImage: (ext: string) => ext === ".png",
  uploadAccept: () => "image/*",
}));
void mock.module("../src/files/file-ops.js", () => ({
  confirmFileDelete: () => Promise.resolve(deleteAnswer),
  parseSourceForPath: () => Promise.resolve({ document: { children: [], tagName: "div" } }),
  renamePromptMessage: () => Promise.resolve("Used on 2 pages."),
}));
void mock.module("../src/services/references.js", () => ({
  invalidateUsages: () => {},
}));
/* The witness for **Add one**: the real flow writes the page through Add new's derivation, which
   `add-new.test.ts` covers; this file asserts the home asks for it, for the collection shown. */
void mock.module("../src/create/add-new-flow.js", () => ({
  addCollectionPage: (name: string, locale?: string) => {
    pagesAdded.push(locale === undefined ? name : `${name} (${locale})`);
    return Promise.resolve(`pages/${name}/[slug].json`);
  },
}));

const {
  collectionCounts,
  collectionView,
  contentView,
  detachLibraryPane,
  invalidateLibrary,
  libraryPaneMounted,
  librarySource,
  openLibraryFile,
  pageLineFor,
  refreshLibrary,
  renderLibraryMode,
  resetContentView,
  SCAN_ACTIVITY_DELAY_MS,
  setContentCollection,
  filterFieldOf,
  setLibraryFilter,
  setLibraryLayout,
  setLibrarySearch,
  shownCollection,
} = await import("../src/browse/library-pane");
const { invalidatePreviews } = await import("../src/browse/library-preview");
const { listSavedViews, loadGridLayout, resetGridLayout, saveGridLayout, saveViewAs } =
  await import("../src/grid/grid-layout");
const { gridViewCommands } = await import("../src/grid/saved-views");
const { setWorkingLanguage, workingLanguageState } = await import("../src/i18n/working-language");
const { invalidateCollectionPages } = await import("../src/content/collection-pages");
const { templateDisplayName } = await import("../src/content/content-collections");
const { invalidateEntrySummaries } = await import("../src/content/entry-summaries");
const { invalidatePageSummaries } = await import("../src/content/page-summaries");
const store = await import("../src/store");
const { openTab, closeAllTabs } = await import("../src/workspace/workspace");
const { createCommandRegistry } = await import("../src/commands/registry");
const { i18nCommands } = await import("../src/i18n/i18n-commands");
const { makeContext } = await import("../src/commands/context");
const { setActiveRegistry } = await import("../src/commands/active-registry");
const { argsSchema, stringProperty } = await import("../src/commands/command-args");
const { previewRootOf } = await import("../src/browse/preview-root");

/**
 * What the home's buttons ran. **New** runs `file.new` and **Fields** runs `settings.open`, rather
 * than flows of their own, so the witnesses are stand-in records in the active registry.
 */
const runs: { id: string; args: unknown }[] = [];
/* A multilingual project's context, because `i18n.setWorkingLanguage` is gated on it; the stand-in
   records carry no gate. */
const registry = createCommandRegistry({
  getContext: () => makeContext({ project: { isMultilingual: true, open: true } }),
});
registry.register({
  args: argsSchema(
    {
      collection: stringProperty("collection"),
      kind: stringProperty("kind"),
      locale: stringProperty("locale"),
    },
    [],
  ),
  category: "File",
  id: "file.new",
  level: "project",
  run: (_ctx, args) => {
    runs.push({ args, id: "file.new" });
  },
  title: "Add New…",
});
registry.register({
  args: argsSchema({ entry: stringProperty("entry"), section: stringProperty("section") }, []),
  category: "Project",
  id: "settings.open",
  level: "project",
  run: (_ctx, args) => {
    runs.push({ args, id: "settings.open" });
  },
  title: "Project Settings",
});
/* The real record, so the home's language picker is witnessed reaching the window's one writer. */
registry.registerAll(i18nCommands().filter((command) => command.id === "i18n.setWorkingLanguage"));
registry.register({
  args: argsSchema({ name: stringProperty("name") }),
  category: "Project",
  id: "collection.editInGrid",
  level: "project",
  run: (_ctx, args) => {
    runs.push({ args, id: "collection.editInGrid" });
  },
  title: "Edit Collection in Grid",
});
setActiveRegistry(registry);

// ─── Environment ─────────────────────────────────────────────────────────────

for (const id of ["layer-popover", "layer-modal", "layer-dialog"]) {
  if (!document.querySelector(`#${id}`)) {
    const el = document.createElement("div");
    el.id = id;
    document.body.append(el);
  }
}
initLayers();

globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
  setTimeout(() => cb(0), 0);
  return 0;
};

/** A stand-in clock, typed as the global it replaces. */
function stubSetTimeout(
  stand: (callback: () => void, ms?: number) => ReturnType<typeof setTimeout>,
): typeof setTimeout {
  /* SAFETY: the stand-in implements the one call shape the pane uses, a callback and a delay. */
  return stand as typeof setTimeout;
}

/* No IntersectionObserver: happy-dom's never fires, so a lazily-mounted preview would simply never
   load. Its absence takes `createPreviewObserver`'s degraded path, where every card in the window
   asks for its preview at once. */
// @ts-expect-error -- removing the global is the point
globalThis.IntersectionObserver = undefined;

// ─── Fixtures ────────────────────────────────────────────────────────────────

function file(name: string, path: string): DirEntry {
  return { name, path, type: "file" };
}

/** The one content collection the fixture project declares. */
const POSTS = {
  format: "Markdown",
  hold: [{ label: "Draft", when: { draft: true } }],
  schema: {
    properties: {
      draft: { default: false, type: "boolean" },
      title: { type: "string" },
    },
    required: ["title"],
    type: "object",
  },
  source: "./content/",
};

/**
 * Two pages, one entry, a template and an image: Pages lists the two, Posts lists the one, and the
 * template and the image are in no collection at all.
 */
const TREE = {
  content: [file("2024-01-02-hello.md", "content/2024-01-02-hello.md")],
  layouts: [file("main.json", "layouts/main.json")],
  pages: [file("index.json", "pages/index.json"), file("about.json", "pages/about.json")],
  public: [file("logo.png", "public/logo.png")],
} satisfies Record<string, DirEntry[]>;

/* A detached placeholder until the first mount, so the teardown's `remove()` before it is a no-op. */
let host: HTMLElement = document.createElement("div");

/** The listing a fixture tree holds for a directory, or `undefined` for one it does not hold. */
function listingIn(tree: Record<string, DirEntry[]>, path: string): DirEntry[] | undefined {
  return tree[path];
}

/**
 * A real, empty directory list whose `map` is replaced. `map` is the one member `scanLibrary` reads
 * off `projectDirs`, so this is how a suite makes the scan itself fail rather than one listing.
 */
function dirsMappedBy(map: () => Promise<never>[]): string[] {
  const dirs: string[] = [];
  return Object.assign(dirs, { map });
}

/** The one file the default platform has bytes for. */
const INDEX_ONLY = {
  "pages/index.json": '{"tagName":"div","children":[]}',
} satisfies Record<string, string>;

function setup(
  tree: Record<string, DirEntry[]> = TREE,
  dirs = Object.keys(TREE),
  files: Record<string, string> = INDEX_ONLY,
) {
  installMockPlatform(
    {
      listDirectory: (path: string) => {
        const entries = listingIn(tree, path);
        return entries ? Promise.resolve(entries) : Promise.reject(new Error(`HTTP 500: ${path}`));
      },
    },
    files,
  );
  resetStudioState({
    projectConfig: { content: { posts: POSTS } },
    projectDirs: dirs,
    projectRoot: "",
  });
}

/** The Content home's tab: the workspace home id, in the home's canvas mode. */
function homeTab() {
  return openTab({
    capabilities: { modes: ["content-home"] },
    document: { children: [], tagName: "div" },
    documentPath: null,
    id: "workspace://content",
  });
}

async function mount(): Promise<HTMLElement> {
  // A live pane holds the tab id, so a second mount in the same test would be answered by the
  // Re-entrancy guard and leave the new host empty.
  detachLibraryPane("primary");
  host.remove();
  closeAllTabs();
  const tab = homeTab();
  host = document.createElement("div");
  document.body.append(host);
  renderLibraryMode(surfaceOf(host), tab);
  await flush();
  await flush();
  return host;
}

function text(): string {
  return host.textContent;
}

/** Everything drawn under a part, in DOM order. */
function parts(name: string): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>(`[part="${name}"]`)];
}

/** The one element under a part, or null. */
function part(name: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[part="${name}"]`);
}

/** The pane's scroller. */
function body(): HTMLElement {
  return part("body")!;
}

/** The rows of whichever menu the home has up, addressed by id. */
function menuIds(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>("#layer-popover jx-menu-item[data-command-id]"),
  ].map((el) => el.dataset.commandId!);
}

/** One menu row, by the id it runs. */
function menuRow(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    `#layer-popover jx-menu-item[data-command-id="${id}"]`,
  );
  if (!found) {
    throw new Error(`no menu row: ${id} (have: ${menuIds().join(", ")})`);
  }
  return found;
}

/** The native control inside a kit element — what a reader actually drives. */
function control<T extends HTMLElement>(name: string, tag: string): T {
  return part(name)!.querySelector<T>(tag)!;
}

beforeEach(() => {
  runs.length = 0;
  opened.length = 0;
  pagesAdded.length = 0;
  deleteAnswer = true;
  resetNotifications();
  resetActivities();
  detachLibraryPane("primary");
  // A collection's view is stored with its grid's (`grid-layout.ts`), which outlives a test.
  localStorage.clear();
  resetContentView();
  setWorkingLanguage("");
  invalidateCollectionPages();
  invalidateEntrySummaries();
  // Cards, because most of what is asserted here is a card per file.
  setLibraryLayout("cards", "pages");
  setLibraryLayout("cards", "posts");
  setup();
});

afterEach(() => {
  detachLibraryPane("primary");
  host.remove();
});

const HELD = {
  content: [file("alpha.json", "content/alpha.json"), file("beta.json", "content/beta.json")],
} satisfies Record<string, DirEntry[]>;

// ─── The document and the projection ─────────────────────────────────────────

describe("the one discriminant", () => {
  /** Every `part` and `$switch` in the document, walked once. */
  function slotCases(slot: string): string[] {
    const seen: string[] = [];
    const walk = (node: JsonValue): void => {
      if (Array.isArray(node)) {
        for (const child of node) {
          walk(child);
        }
        return;
      }
      if (!isJsonObject(node)) {
        return;
      }
      const { attributes, cases } = node;
      if (isJsonObject(attributes) && attributes.part === slot && isJsonObject(cases)) {
        seen.push(...Object.keys(cases));
      }
      for (const value of Object.values(node)) {
        walk(value);
      }
    };
    /* SAFETY: a document imported from its file is JSON by construction. */
    walk(libraryDoc as JsonValue);
    return seen;
  }

  /**
   * The eight states, in one place, twice — and this is what holds the two spellings together. A
   * `$switch` renders NOTHING for a key it has no case for, silently.
   */
  const KINDS: LibraryViewKind[] = [
    "loading",
    "incomplete",
    "empty",
    "nomatch",
    "cards",
    "table",
    "calendar",
    "board",
  ];

  test("the document draws a case for every view the projection can name", () => {
    expect(slotCases("view-slot").toSorted()).toEqual([...KINDS].toSorted());
  });

  test("every layout the model declares is one of them, and Media is no longer one", () => {
    for (const layout of LIBRARY_LAYOUTS) {
      expect(KINDS).toContain(layout);
    }
    expect(LIBRARY_LAYOUTS).not.toContain("media");
  });

  test("the header line has a case for each state but hidden, which draws nothing", () => {
    expect(slotCases("page-slot").toSorted()).toEqual(["loading", "none", "page"]);
  });
});

// ─── Mounting ────────────────────────────────────────────────────────────────

describe("mounting", () => {
  test("draws the home and reports itself mounted for that tab", async () => {
    await mount();
    expect(host.querySelector('[data-jx-region="pane.primary/content"]')).not.toBeNull();
    expect(libraryPaneMounted("primary", homeTab())).toBe(true);
  });

  test("a second mount for the same tab is a no-op — the pane owns its own reactivity", async () => {
    const tab = homeTab();
    host = document.createElement("div");
    document.body.append(host);
    renderLibraryMode(surfaceOf(host), tab);
    await flush();
    const first = part("library");
    renderLibraryMode(surfaceOf(host), tab);
    await flush();
    expect(part("library")).toBe(first!);
  });

  test("detaching is idempotent", async () => {
    await mount();
    detachLibraryPane("primary");
    detachLibraryPane("primary");
    expect(libraryPaneMounted("primary", homeTab())).toBe(false);
  });

  test("a pane torn down before its mount settles leaves no document behind", async () => {
    const tab = homeTab();
    host = document.createElement("div");
    document.body.append(host);
    renderLibraryMode(surfaceOf(host), tab);
    detachLibraryPane("primary");
    await flush();
    await flush();
    expect(part("library")).toBeNull();
    expect(libraryPaneMounted("primary", tab)).toBe(false);
  });

  test("a settle pass that outlives its pane runs against nothing, least of all its successor", async () => {
    const reads: string[] = [];
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
      readFile: (path: string) => {
        reads.push(path);
        return Promise.resolve('{"tagName":"div","children":[]}');
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await mount();
    await flush();
    const held: (() => void)[] = [];
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = stubSetTimeout((fn, ms) => {
      held.push(fn);
      return realSetTimeout(() => {}, ms);
    });
    try {
      setLibrarySearch("index");
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    expect(held.length).toBe(1);
    const stale = host;
    const successor = openTab({
      capabilities: { modes: ["content-home"] },
      document: { children: [], tagName: "div" },
      documentPath: null,
      id: "workspace://content-successor",
    });
    host = document.createElement("div");
    document.body.append(host);
    renderLibraryMode(surfaceOf(host), successor);
    await flush();
    await flush();
    const before = reads.length;
    const { revision } = contentView;
    expect(() => held[0]!()).not.toThrow();
    await flush();
    expect(reads.length).toBe(before);
    expect(contentView.revision).toBe(revision);
    expect(libraryPaneMounted("primary", successor)).toBe(true);
    const slot = host.querySelector<HTMLElement>(
      '[part="doc-preview"][data-path="pages/index.json"]',
    );
    expect((slot ? previewRootOf(slot) : null)?.childElementCount).toBe(1);
    stale.remove();
  });

  test("a repaint while previews are still loading does not ask for them twice", async () => {
    const reads: string[] = [];
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
      readFile: (path: string) => {
        reads.push(path);
        return Promise.resolve('{"tagName":"div","children":[]}');
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await mount();
    const first = reads.length;
    expect(first).toBeGreaterThan(0);
    setLibrarySearch("");
    await flush();
    expect(reads.length).toBe(first);
  });

  test("a document that cannot be rendered leaves its card without a preview, not broken", async () => {
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
      readFile: () => Promise.reject(new Error("EIO")),
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await mount();
    await flush();
    expect(parts("card").length).toBe(2);
    expect(part("doc-preview")?.shadowRoot ?? null).toBeNull();
  });

  test("a preview that failed is not re-read on every repaint, and is retried once its inputs move", async () => {
    const reads: string[] = [];
    let failing = true;
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
      readFile: (path: string) => {
        reads.push(path);
        return failing
          ? Promise.reject(new Error("not written yet"))
          : Promise.resolve('{"tagName":"div","children":[]}');
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await mount();
    await flush();
    const slot = () =>
      host.querySelector<HTMLElement>('[part="doc-preview"][data-path="pages/index.json"]');
    expect(previewRootOf(slot() ?? document.createElement("div"))?.childElementCount ?? 0).toBe(0);
    const afterFailure = reads.filter((path) => path === "pages/index.json").length;
    // A repaint under the same inputs asks nothing: it would only fail again.
    setLibrarySearch("");
    await flush();
    expect(reads.filter((path) => path === "pages/index.json").length).toBe(afterFailure);
    // The inputs move (a scan finished, the registry loaded): the box is asked again, and filled.
    failing = false;
    invalidatePreviews();
    await flush();
    await flush();
    expect(previewRootOf(slot() ?? document.createElement("div"))?.childElementCount).toBe(1);
  });

  test("a preview that failed while its inputs moved is asked again at once", async () => {
    let rejectFirst: (error: Error) => void = () => {};
    let first = true;
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
      readFile: (path: string) => {
        if (path === "pages/index.json" && first) {
          first = false;
          return new Promise<string>((_resolve, reject) => {
            rejectFirst = reject;
          });
        }
        return Promise.resolve('{"tagName":"div","children":[]}');
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await mount();
    await flush();
    const slot = () =>
      host.querySelector<HTMLElement>('[part="doc-preview"][data-path="pages/index.json"]');
    // The render is in flight when the inputs move: the settle pass finds the path busy and skips.
    invalidatePreviews();
    await flush();
    // Then it fails, under inputs that are no longer current. Nothing else will ask again, so this
    // Failure must, rather than wait for the card to leave view and come back.
    rejectFirst(new Error("not written yet"));
    await flush();
    await flush();
    expect(previewRootOf(slot() ?? document.createElement("div"))?.childElementCount).toBe(1);
  });

  test("a preview that failed after its card left view is remembered, not re-read when it returns", async () => {
    let rejectFirst: (error: Error) => void = () => {};
    const reads: string[] = [];
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
      readFile: (path: string) => {
        reads.push(path);
        if (path === "pages/index.json" && reads.filter((read) => read === path).length === 1) {
          return new Promise<string>((_resolve, reject) => {
            rejectFirst = reject;
          });
        }
        return path === "pages/index.json"
          ? Promise.reject(new Error("not written yet"))
          : Promise.resolve('{"tagName":"div","children":[]}');
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await mount();
    await flush();
    const slot = () =>
      host.querySelector<HTMLElement>('[part="doc-preview"][data-path="pages/index.json"]');
    // The card leaves the list while its render is out, then the render fails.
    setLibrarySearch("about");
    await flush();
    expect(slot()).toBeNull();
    rejectFirst(new Error("not written yet"));
    await flush();
    await flush();
    // Back in view under the same inputs: the failure is remembered, so nothing reads it again.
    setLibrarySearch("");
    await flush();
    await flush();
    expect(slot()).not.toBeNull();
    expect(reads.filter((path) => path === "pages/index.json")).toHaveLength(1);
  });

  test("scans the project once and lists only the shown collection's files", async () => {
    await mount();
    expect(librarySource().files().length).toBe(5);
    // Pages are in the order the router matches them, the Site panel's order: Home first.
    expect(parts("card").map((card) => card.dataset.path)).toEqual([
      "pages/index.json",
      "pages/about.json",
    ]);
  });

  test("a card's preview is an island the document renders empty and the host fills", async () => {
    await mount();
    await flush();
    const slot = host.querySelector<HTMLElement>(
      '[part="doc-preview"][data-path="pages/index.json"]',
    );
    expect(slot).not.toBeNull();
    expect(previewRootOf(slot!)?.childElementCount).toBe(1);
    expect(slot!.childElementCount).toBe(0);
  });
});

// ─── The Table's selection and Cover column (§22.5) ──────────────────────────

describe("what each page is, under its title (§22.5)", () => {
  test("a collection's template page says how many pages it makes, once its index is read", async () => {
    const tree = {
      ...TREE,
      pages: [...TREE.pages, file("[slug].json", "pages/blog/[slug].json")],
      "pages/blog": [file("[slug].json", "pages/blog/[slug].json")],
    };
    installMockPlatform(
      { listDirectory: (path: string) => Promise.resolve(listingIn(tree, path) ?? []) },
      {
        ...INDEX_ONLY,
        "pages/blog/[slug].json": JSON.stringify({
          $paths: { contentType: "posts", param: "slug" },
          tagName: "article",
        }),
      },
    );
    resetStudioState({
      projectConfig: { content: { posts: POSTS } },
      projectDirs: Object.keys(tree),
      projectRoot: "",
    });
    await mount();
    setLibraryLayout("table");
    const subOf = (path: string) =>
      host.querySelector(`[part="table-row"][data-path="${path}"] [part="cell-sub"]`)?.textContent;
    for (
      let turn = 0;
      turn < 40 && subOf("pages/blog/[slug].json") !== "One page per post · 1 post";
      turn++
    ) {
      await flush();
    }
    expect(subOf("pages/blog/[slug].json")).toBe("One page per post · 1 post");
    expect(subOf("pages/index.json")).toBe("Home page");
    expect(subOf("pages/about.json")).toBe("");
  });
});

describe("the Table's selection and Cover column", () => {
  const TWO = {
    ...TREE,
    content: [
      file("2024-01-02-hello.md", "content/2024-01-02-hello.md"),
      file("2024-02-03-again.md", "content/2024-02-03-again.md"),
    ],
  };

  /** Show Posts as a Table over a fixture with two entries. */
  async function postsTable(
    overrides: Parameters<typeof installMockPlatform>[0] = {},
    posts: JsonValue = POSTS,
  ): Promise<void> {
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TWO, path) ?? []),
      ...overrides,
    });
    resetStudioState({
      projectConfig: { content: { posts } },
      projectDirs: Object.keys(TWO),
      projectRoot: "",
    });
    await mount();
    setContentCollection("posts");
    setLibraryLayout("table");
    await flush();
  }

  /** Press **Select** in the toolbar. */
  async function toggleSelecting(): Promise<void> {
    part("select-toggle")!.querySelector<HTMLElement>('[part="control"]')!.click();
    await flush();
  }

  /** A kit checkbox under a part, ticked or cleared as a reader would. */
  function tick(box: HTMLElement, checked: boolean): void {
    Object.assign(box, { checked });
    box.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const checkedOf = (box: Element) => ("checked" in box ? box.checked : null);

  test("a Table nobody is selecting in draws no checkboxes until Select is pressed", async () => {
    await postsTable();
    expect(part("select-cell")).toBeNull();
    expect(part("bulk")).toBeNull();
    await toggleSelecting();
    expect(parts("select-row")).toHaveLength(2);
    expect(part("bulk-text")!.textContent).toBe("Tick the posts to delete");
    const del = part("bulk-delete")!;
    expect("disabled" in del ? del.disabled : null).toBe(true);
    expect(hintOf(del)).toBe("Tick the posts to delete");
    // Done turns selecting off and forgets what was ticked.
    tick(parts("select-row")[0]!, true);
    await flush();
    part("bulk-done")!.querySelector<HTMLElement>('[part="control"]')!.click();
    await flush();
    expect(part("select-cell")).toBeNull();
    await toggleSelecting();
    expect(parts("select-row").map((box) => checkedOf(box))).toEqual([false, false]);
  });

  test("a row's checkbox ticks it without opening it, and the bar counts what is ticked", async () => {
    await postsTable();
    await toggleSelecting();
    const boxes = parts("select-row");
    expect(boxes).toHaveLength(2);
    const first = boxes[0]!;
    expect("label" in first ? first.label : null).toBe("Select 2024-01-02-hello");
    tick(boxes[0]!, true);
    boxes[0]!
      .closest('[part="select-cell"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    expect(opened).toEqual([]);
    expect(part("bulk-text")!.textContent).toBe("1 post selected");
    expect(parts("select-row").map((box) => checkedOf(box))).toEqual([true, false]);
    // The header box is half-ticked while some are.
    const all = part("select-all")!;
    expect("indeterminate" in all ? all.indeterminate : null).toBe(true);

    tick(part("select-all")!, true);
    await flush();
    expect(part("bulk-text")!.textContent).toBe("2 posts selected");
    expect(checkedOf(part("select-all")!)).toBe(true);

    tick(part("select-all")!, false);
    await flush();
    expect(part("bulk-text")!.textContent).toBe("Tick the posts to delete");
    tick(parts("select-row")[1]!, true);
    tick(parts("select-row")[1]!, false);
    await flush();
    expect(part("bulk-text")!.textContent).toBe("Tick the posts to delete");
  });

  test("Delete removes every ticked entry after one confirmation, and says so", async () => {
    const removed: string[] = [];
    await postsTable({
      deleteFile: (path: string) => {
        removed.push(path);
        return Promise.resolve();
      },
    });
    await toggleSelecting();
    tick(part("select-all")!, true);
    await flush();
    part("bulk-delete")!.querySelector<HTMLElement>('[part="control"]')!.click();
    await flush();
    // Refused first: nothing goes.
    topDialog()!.dispatchEvent(new Event("cancel"));
    await flush();
    expect(removed).toEqual([]);
    part("bulk-delete")!.querySelector<HTMLElement>('[part="control"]')!.click();
    await flush();
    expect(topDialog()!.getAttribute("headline") ?? topDialog()!.textContent).toContain(
      "Delete 2 posts?",
    );
    topDialog()!.dispatchEvent(new Event("confirm"));
    for (
      let turn = 0;
      turn < 20 && part("bulk-text")?.textContent !== "Tick the posts to delete";
      turn++
    ) {
      await flush();
    }
    expect(removed.toSorted()).toEqual([
      "content/2024-01-02-hello.md",
      "content/2024-02-03-again.md",
    ]);
    // Selecting stays on with nothing ticked, ready for the next.
    expect(part("bulk-text")!.textContent).toBe("Tick the posts to delete");
  });

  test("an entry that cannot be deleted is reported, and the rest are still deleted", async () => {
    await postsTable({
      deleteFile: (path: string) =>
        path.includes("again") ? Promise.reject(new Error("EACCES")) : Promise.resolve(),
    });
    await toggleSelecting();
    tick(part("select-all")!, true);
    await flush();
    part("bulk-delete")!.querySelector<HTMLElement>('[part="control"]')!.click();
    await flush();
    topDialog()!.dispatchEvent(new Event("confirm"));
    for (let turn = 0; turn < 20 && problems.length === 0; turn++) {
      await flush();
    }
    const problem = problems.at(-1)!;
    expect(problem.message).toBe("Could not delete 1 of 2 posts.");
    expect(problem.detail).toBe("content/2024-02-03-again.md");
  });

  test("a collection with a picture field draws a Cover column; Pages draws neither", async () => {
    await postsTable(
      {},
      {
        ...POSTS,
        schema: {
          ...POSTS.schema,
          properties: { ...POSTS.schema.properties, cover: { format: "image", type: "string" } },
        },
      },
    );
    expect(parts("cover-cell").map((cell) => cell.textContent)).toEqual(["Cover", "", ""]);
    expect(parts("cover-empty")).toHaveLength(2);
    setContentCollection("pages");
    await flush();
    expect(part("select-cell")).toBeNull();
    expect(part("cover-cell")).toBeNull();
  });
});

// ─── Collections ─────────────────────────────────────────────────────────────

describe("collections", () => {
  test("Pages is the built-in collection the home opens on, titled for what it lists", async () => {
    await mount();
    expect(shownCollection().key).toBe("pages");
    expect(part("title")!.textContent).toBe("Pages");
    expect(part("subtitle")!.textContent).toBe("Every URL on your site.");
    expect(part("new")!.textContent).toContain("New page");
  });

  test("showing a collection lists its entries, and never a template, a component or an image", async () => {
    await mount();
    setContentCollection("posts");
    await flush();
    expect(part("title")!.textContent).toBe("Posts");
    expect(parts("card").map((card) => card.dataset.path)).toEqual(["content/2024-01-02-hello.md"]);
    const shown = text();
    expect(shown).not.toContain("main.json");
    expect(shown).not.toContain("logo.png");
  });

  test("the counts are per collection, from the one scan", async () => {
    await mount();
    expect(collectionCounts()).toEqual(
      new Map([
        ["pages", 2],
        ["posts", 1],
      ]),
    );
  });

  test("counts before any scan start one and answer null until it lands", async () => {
    expect(collectionCounts()).toBeNull();
    await flush();
    await flush();
    expect(collectionCounts()?.get("pages")).toBe(2);
  });

  /* A window restored into Content asks for its rows before the project's directories have loaded.
     The walk of none was cached as "this project has no pages" until a reload; the next ask that
     finds the list grown drops it instead. */
  test("a scan of a list the project has since outgrown is dropped on the next ask", async () => {
    setup(TREE, []);
    await mount();
    expect(collectionCounts()?.get("pages")).toBeUndefined();
    store.projectState!.projectDirs = Object.keys(TREE);
    expect(collectionCounts()).toBeNull();
    await flush();
    await flush();
    expect(collectionCounts()?.get("pages")).toBe(2);
  });

  test("each collection keeps its own view and search", async () => {
    await mount();
    setLibraryLayout("board");
    setLibrarySearch("about");
    setContentCollection("posts");
    await flush();
    expect(collectionView().layout).toBe("cards");
    expect(collectionView().query).toBe("");
    expect(part("board")).toBeNull();
    setContentCollection("pages");
    await flush();
    expect(collectionView("pages")).toEqual({
      filter: "",
      layout: "board",
      query: "about",
      selected: [],
      selecting: false,
    });
    expect(part("board")).not.toBeNull();
  });

  test("a collection the project no longer declares falls back to Pages", async () => {
    contentView.collection = "gone";
    expect(shownCollection().key).toBe("pages");
  });

  test("a stale collection key never receives the view or search writes", async () => {
    await mount();
    contentView.collection = "gone";
    setLibraryLayout("board");
    setLibrarySearch("about");
    await flush();
    expect(part("board")).not.toBeNull();
    setLibraryFilter("draft");
    expect(contentView.views["gone"]).toBeUndefined();
    expect(collectionView("pages")).toEqual({
      filter: "draft",
      layout: "board",
      query: "about",
      selected: [],
      selecting: false,
    });
    expect(collectionView()).toBe(collectionView("pages"));
  });

  test("a collection shows no subtitle, and Fields; Pages has no Fields", async () => {
    await mount();
    expect(part("fields")).toBeNull();
    setContentCollection("posts");
    await flush();
    expect(part("subtitle")!.textContent).toBe("");
    part("fields")!.click();
    await flush();
    expect(runs).toEqual([{ args: { entry: "posts", section: "content" }, id: "settings.open" }]);
  });

  test("a collection's Table names each entry by its title and status, the file after", async () => {
    setup(
      { content: [file("hello.json", "content/hello.json"), file("b.json", "content/b.json")] },
      ["content"],
      {
        "content/b.json": JSON.stringify({ title: "Winter prep" }),
        "content/hello.json": JSON.stringify({ draft: true, title: "Hello world" }),
      },
    );
    await mount();
    setContentCollection("posts");
    setLibraryLayout("table");
    await flush();
    await flush();
    await flush();
    const head = parts("cell").filter((cell) => cell.getAttribute("role") === "columnheader");
    expect(head.map((cell) => cell.textContent.trim())).toEqual([
      "Title",
      "Status",
      "Modified",
      "Path",
    ]);
    const rows = parts("table-row").map((row) => row.textContent);
    expect(rows.some((row) => row.includes("Hello world") && row.includes("Draft"))).toBe(true);
    expect(rows.some((row) => row.includes("Winter prep") && row.includes("Published"))).toBe(true);
  });

  test("the Table writes the table roles itself, and states the whole list it draws a window of", async () => {
    /* The Table writes `role="table"`, `row`, `columnheader` and `cell` on its own divs, with the
       counts `jx-table` and `jx-tr` would write (ui.md §5.4). It is not built from the kit's four
       elements: a custom element per cell of every drawn row cost the Content home a quarter more
       main-thread time in the Studio trace. */
    await mount();
    setLibraryLayout("table");
    await flush();
    await flush();
    const table = part("table")!;
    expect(table.localName).toBe("div");
    expect(table.getAttribute("role")).toBe("table");
    expect(table.getAttribute("aria-label")).toBe("Pages");
    const rows = parts("table-row");
    expect(rows.length).toBeGreaterThan(0);
    // Every file plus the header row; and the first file is row 2, because the header is row 1.
    expect(table.getAttribute("aria-rowcount")).toBe(String(rows.length + 1));
    const head = part("table-head")!;
    expect(head.localName).toBe("div");
    expect(head.getAttribute("role")).toBe("row");
    expect(head.getAttribute("aria-rowindex")).toBe("1");
    expect(rows.map((row) => row.getAttribute("aria-rowindex"))).toEqual(
      rows.map((_row, at) => String(at + 2)),
    );
    expect(rows.every((row) => row.localName === "div" && row.getAttribute("role") === "row")).toBe(
      true,
    );
    const cells = parts("cell");
    expect(
      cells.every(
        (cell) =>
          cell.localName === "div" &&
          (cell.getAttribute("role") === "columnheader" || cell.getAttribute("role") === "cell"),
      ),
    ).toBe(true);
    // The two spacers that hold the window open are no part of the table a reader hears.
    expect(parts("pad").map((pad) => pad.getAttribute("role"))).toEqual(["none", "none"]);
    // And a layout that is not the Table states no counts at all.
    setLibraryLayout("cards");
    await flush();
    await flush();
    expect(part("table")).toBeNull();
  });

  test("a collection offers Edit in grid, which opens its grid; Pages does not", async () => {
    await mount();
    expect(part("edit-grid")).toBeNull();
    setContentCollection("posts");
    await flush();
    part("edit-grid")!.click();
    await flush();
    expect(runs).toEqual([{ args: { name: "posts" }, id: "collection.editInGrid" }]);
  });

  test("New is named for the collection's item and asks Add new for its kind", async () => {
    await mount();
    expect(part("new")!.textContent).toContain("New page");
    part("new")!.click();
    await flush();
    setContentCollection("posts");
    await flush();
    expect(part("new")!.textContent).toContain("New post");
    part("new")!.click();
    await flush();
    // The working language is the one the new entry is written in.
    store.projectState!.projectConfig = {
      ...store.projectState!.projectConfig,
      i18n: { defaultLocale: "en", locales: ["en", "fr"] },
    };
    setWorkingLanguage("fr");
    await flush();
    part("new")!.click();
    await flush();
    expect(runs.map((run) => run.args)).toEqual([
      { kind: "page" },
      { collection: "posts", kind: "entry" },
      { collection: "posts", kind: "entry", locale: "fr" },
    ]);
  });

  test("a click on a page opens it; a click on an entry opens it where it is written", async () => {
    await mount();
    host.querySelector<HTMLElement>('[part="card"][data-path="pages/about.json"]')!.click();
    setContentCollection("posts");
    await flush();
    parts("card")[0]!.click();
    await flush();
    await flush();
    expect(opened).toEqual(["pages/about.json", "content/2024-01-02-hello.md"]);
  });

  test("a card or a row opens on Enter and Space, so the keyboard reaches every entry", async () => {
    await mount();
    const card = host.querySelector<HTMLElement>('[part="card"][data-path="pages/about.json"]')!;
    expect(card.getAttribute("tabindex")).toBe("0");
    expect(card.getAttribute("role")).toBe("button");
    card.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    await flush();
    // Any other key is the reader's, and opens nothing.
    card.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" }));
    setLibraryLayout("table");
    await flush();
    const row = host.querySelector<HTMLElement>('[part="table-row"]')!;
    expect(row.getAttribute("tabindex")).toBe("0");
    row.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: " " }));
    await flush();
    await flush();
    expect(opened).toHaveLength(2);
    expect(opened[0]).toBe("pages/about.json");
  });

  test("a table row is named by its file, and a list item holds a button that opens it", async () => {
    await mount();
    setLibraryLayout("table");
    await flush();
    await flush();
    const row = parts("table-row")[0]!;
    expect(row.getAttribute("aria-label")).toBeTruthy();

    setLibraryLayout("board");
    await flush();
    await flush();
    const button = part("list-open")!;
    expect(button.getAttribute("role")).toBe("button");
    expect(button.getAttribute("tabindex")).toBe("0");
    expect(button.textContent).toBeTruthy();
  });

  test("the keyboard goes to the opened document's tab, not the page", async () => {
    await mount();
    setLibraryLayout("table");
    await flush();
    await flush();
    const row = parts("table-row")[0]!;
    /* The strip is not mounted here and the opener is a double, so no tab follows the open: a chip
       stands for the one the strip would draw for the pane's current tab. */
    const chip = document.createElement("jx-tab");
    chip.setAttribute("part", "tab");
    chip.dataset["tab"] = homeTab().id;
    chip.tabIndex = 0;
    document.body.append(chip);
    // Still on the row when the open settles, as it is until the next frame takes the home down.
    row.focus();
    row.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    await flush(12);
    await new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 10));
    });
    expect(document.activeElement).toBe(chip);
    chip.remove();
  });

  test("a reader who has moved on keeps the keyboard where it is", async () => {
    await mount();
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    openLibraryFile({ collection: null, path: "pages/about.json" });
    elsewhere.focus();
    await flush(12);
    await new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 10));
    });
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  test("the view switch is named View, not Layout, which in Jx means a template", async () => {
    await mount();
    // The group names itself to assistive technology from its `label`.
    const group = part("layouts")!;
    /* SAFETY: `$props` writes `label` as a property of the kit element; that is the one member read. */
    expect((group as HTMLElement & { label?: string }).label).toBe("View");
  });

  test("a CSV collection is its records: counted, tabled with their fields, opened in the file", async () => {
    const csv = "content/pricing/prices.csv";
    installMockPlatform(
      {
        listDirectory: (path: string) =>
          path === "content"
            ? Promise.resolve([{ name: "pricing", path: "content/pricing", type: "directory" }])
            : path === "content/pricing"
              ? Promise.resolve([file("prices.csv", csv)])
              : Promise.resolve([]),
      },
      { [csv]: "Title,sku\nTilt Trailer,tilt\nMini Trencher,trencher\n" },
    );
    resetStudioState({
      projectConfig: {
        content: {
          pricing: {
            format: "Csv",
            schema: { properties: { Title: { type: "string" }, sku: { type: "string" } } },
            source: "./content/pricing/prices.csv",
          },
        },
      },
      projectDirs: ["content"],
      projectRoot: "",
    });
    invalidateLibrary();
    setLibraryLayout("table", "pricing");
    setContentCollection("pricing");
    await mount();
    expect(collectionCounts()?.get("pricing")).toBe(2);
    const rows = parts("table-row");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Tilt Trailer"),
      expect.stringContaining("Mini Trencher"),
    ]);
    expect(rows[0]!.textContent).toContain("tilt");
    expect(rows[0]!.textContent).toContain(csv);
    // Entries are rows of the file: no New, and the header line is drawn as for any collection.
    expect(part("new")).toBeNull();
    expect(text()).toContain("Entries have no page of their own");
    rows[1]!.click();
    await flush();
    // A record opens in its entry form over its file (`content/record-entry.ts`), so its file opens.
    expect(opened).toEqual([csv]);
    // A record opens its file, and right-clicking one offers no file verbs that would hit the file.
    rows[1]!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    await flush();
    expect(menuIds()).toEqual([]);
    // Edit in grid opens the file's own grid: `collection.editInGrid` grids folders.
    part("edit-grid")!.click();
    await flush();
    expect(opened).toEqual([csv, csv]);
    expect(runs).toEqual([]);
  });

  test("a CSV collection's Calendar dates each record by its own date field, not the file's mtime", async () => {
    const csv = "content/projects.csv";
    installMockPlatform(
      {
        listDirectory: (path: string) =>
          path === "content"
            ? Promise.resolve([
                { modified: "2026-10-06T12:00:00Z", name: "projects.csv", path: csv, type: "file" },
              ])
            : Promise.resolve([]),
      },
      { [csv]: "Title,Date\nKitchen,6/3/2026\nPatio,5/20/2026\nWall,\n" },
    );
    resetStudioState({
      projectConfig: {
        content: {
          projects: {
            format: "Csv",
            schema: { properties: { Date: { format: "date", type: "string" } } },
            source: "./content/projects.csv",
          },
        },
      },
      projectDirs: ["content"],
      projectRoot: "",
    });
    invalidateLibrary();
    setLibraryLayout("calendar", "projects");
    setContentCollection("projects");
    await mount();
    const shown = text();
    expect(shown).toContain("2026-06-03");
    expect(shown).toContain("2026-05-20");
    // A record with no date is listed as undated, naming the field: the file's mtime is its last
    // Save, and a collection that declares a date never dates an entry by it.
    expect(shown).not.toContain("2026-10-06");
    expect(shown).toContain("No date");
    expect(shown).toContain("1 entry with no Date and no dated name.");
    expect(shown.indexOf("Kitchen")).toBeLessThan(shown.indexOf("Patio"));
  });

  test("a CSV list field is a Board column per value, and the Filter narrows to one value", async () => {
    const csv = "content/projects.csv";
    installMockPlatform(
      {
        listDirectory: (path: string) =>
          path === "content"
            ? Promise.resolve([{ name: "projects.csv", path: csv, type: "file" }])
            : Promise.resolve([]),
      },
      {
        [csv]:
          'Title,Categories,Date\nKitchen,"Patios, Stone",6/3/2026\nPatio,Patios,\nWall,Stone,\n',
      },
    );
    resetStudioState({
      projectConfig: {
        content: {
          projects: {
            format: "Csv",
            schema: {
              properties: {
                Categories: { items: { type: "string" }, type: "array" },
                Date: { format: "date", type: "string" },
                Title: { type: "string" },
              },
            },
            source: "./content/projects.csv",
          },
        },
      },
      projectDirs: ["content"],
      projectRoot: "",
    });
    invalidateLibrary();
    setLibraryLayout("board", "projects");
    setContentCollection("projects");
    await mount();
    const columns = () =>
      parts("column").map((column) => [
        column.querySelector('[part="column-title"] span')?.textContent,
        parts("list-item")
          .filter((item) => column.contains(item))
          .map((item) => item.textContent.trim()),
      ]);
    expect(columns()).toEqual([
      ["Patios", ["Kitchen", "Patio"]],
      ["Stone", ["Kitchen", "Wall"]],
    ]);
    // The Filter offers exactly the Board's columns, and narrows every view to one of them.
    const filter = part("filter")!;
    /* SAFETY: `$props` writes `options` onto the kit select as a property; it is the one member read. */
    const options = (filter as HTMLElement & { options?: { value: string }[] }).options ?? [];
    expect(options.map((option) => option.value)).toEqual(["all", "Patios", "Stone"]);
    setLibraryFilter("Stone");
    await flush();
    expect(columns()).toEqual([
      ["Patios", ["Kitchen"]],
      ["Stone", ["Kitchen", "Wall"]],
    ]);
    setLibraryLayout("table", "projects");
    await flush();
    expect(parts("table-row").map((row) => row.dataset["path"])).toEqual([`${csv}#1`, `${csv}#3`]);
    // The declared date is one Date column, and with one language there is no Locale column.
    const heads = parts("cell")
      .filter((cell) => cell.getAttribute("role") === "columnheader")
      .map((cell) => cell.textContent.trim());
    expect(heads.filter((head) => head === "Date")).toEqual(["Date"]);
    expect(heads).not.toContain("Locale");
    // A filter matching nothing names itself; a value the field no longer has filters nothing.
    setLibrarySearch("zzz");
    await flush();
    expect(text()).toContain("filtered to Stone");
    setLibrarySearch("");
    setLibraryFilter("Gone");
    await flush();
    expect(parts("table-row")).toHaveLength(3);
  });

  test("filterFieldOf filters by status where entries have one, else by the Board's field", () => {
    expect(
      filterFieldOf(
        [
          { date: "", status: "Published", title: "a" },
          { date: "", status: "Draft", title: "b" },
          undefined,
        ],
        null,
      )?.values,
    ).toEqual(["Draft", "Published"]);
    expect(filterFieldOf([{ date: "", status: "", title: "a" }], null)).toBeNull();
    const course = { name: "course", order: ["Mains", "Desserts"], title: "Course" };
    const field = filterFieldOf(
      [
        { date: "", fields: { course: "Sides" }, status: "", title: "a" },
        { date: "", fields: { course: "Mains" }, status: "", title: "b" },
      ],
      course,
    );
    // A declared enum leads, in its order; a value it does not name follows.
    expect(field?.values).toEqual(["Mains", "Desserts", "Sides"]);
    expect(
      field?.matches({ date: "", fields: { course: "Mains" }, status: "", title: "b" }, "Mains"),
    ).toBe(true);
    expect(field?.matches(undefined, "Mains")).toBe(false);
  });

  test("openLibraryFile routes a file in no collection to the ordinary opener", async () => {
    openLibraryFile({ collection: null, path: "layouts/main.json" });
    await flush();
    expect(opened).toEqual(["layouts/main.json"]);
  });
});

// ─── Where a collection is published ─────────────────────────────────────────

describe("the header line", () => {
  test("Pages has none", async () => {
    await mount();
    expect(part("page-line")).toBeNull();
  });

  test("a collection with no page says so, and Add one writes it", async () => {
    await mount();
    setContentCollection("posts");
    await flush();
    await flush();
    await flush();
    expect(part("page-line")!.dataset.state).toBe("none");
    expect(text()).toContain("Entries have no page of their own");
    part("add-page")!.click();
    await flush();
    await flush();
    expect(pagesAdded).toEqual(["posts"]);
  });

  test("a collection with a page names its URL and template, and opens it in Design", async () => {
    const tree = {
      ...TREE,
      pages: [
        ...TREE.pages,
        { name: "blog", path: "pages/blog", type: "directory" },
      ] satisfies DirEntry[],
      "pages/blog": [file("[slug].json", "pages/blog/[slug].json")],
    };
    setup(tree, Object.keys(TREE), {
      "pages/blog/[slug].json": JSON.stringify({
        $layout: "./layouts/post.json",
        $paths: { contentType: "posts", param: "slug" },
        tagName: "article",
      }),
      "pages/index.json": '{"tagName":"div","children":[]}',
    });
    await mount();
    setContentCollection("posts");
    await flush();
    await flush();
    await flush();
    const line = part("page-line")!;
    expect(line.dataset.state).toBe("page");
    expect(line.textContent).toContain("Each post has a page at");
    expect(part("page-pattern")!.textContent).toBe("/blog/:slug");
    expect(part("page-template")!.textContent).toBe("using Post");
    expect(part("design-page")!.textContent).toContain("Design the post page");
    part("design-page")!.click();
    await flush();
    expect(opened).toEqual(["pages/blog/[slug].json"]);
  });

  test("pageLineFor states each case in words", () => {
    const pages = {
      fileBacked: false,
      item: "page",
      key: "pages",
      kind: "pages" as const,
      title: "Pages",
    };
    const posts = {
      fileBacked: false,
      item: "post",
      key: "posts",
      kind: "collection" as const,
      title: "Posts",
    };
    const csv = { ...posts, fileBacked: true };
    expect(pageLineFor(pages, null, null).state).toBe("hidden");
    // A CSV collection's records can have pages too (`$paths` expands over them), so it has the line.
    expect(pageLineFor(csv, null, null).state).toBe("none");
    expect(pageLineFor(posts, undefined, null).state).toBe("loading");
    const page = {
      field: null,
      layout: undefined,
      param: "slug",
      path: "pages/[slug].json",
      pattern: "/:slug",
      locale: null,
    };
    expect(pageLineFor(posts, page, "./layouts/base.json").template).toBe("using Base");
    expect(pageLineFor(posts, page, null).template).toBe("with no template");
    expect(pageLineFor(posts, { ...page, layout: false }, "./layouts/base.json").template).toBe(
      "with no template",
    );
    expect(templateDisplayName("./layouts/post.json")).toBe("Post");
    // Under every language, a collection with a page in each names each, in declared order.
    resetStudioState({
      projectConfig: { i18n: { defaultLocale: "en", locales: ["en", "fr-CA", "ar"] } },
    });
    const ar = { ...page, layout: "./layouts/ar.json", locale: "ar", pattern: "/ar/:slug" };
    const en = { ...page, locale: "en" };
    const fr = { ...page, locale: "fr-CA", pattern: "/fr-ca/:slug" };
    const every = pageLineFor(posts, en, "./layouts/base.json", [ar, en, fr]);
    expect(every).toMatchObject({
      pattern: "/:slug (en), /fr-ca/:slug (fr-CA), /ar/:slug (ar)",
      template: "using a template per language",
      text: "Each post has a page in each language at",
    });
    expect(pageLineFor(posts, en, "./layouts/base.json", [en, fr]).template).toBe("using Base");
    // One page, or pages outside every locale tree, is the single line.
    expect(pageLineFor(posts, page, null, [page]).pattern).toBe("/:slug");
    expect(pageLineFor(posts, en, null, [{ ...en, locale: "xx" }, en]).pattern).toContain("(xx)");
    // Under a working language with no page of its own, the line says whose entries have none.
    expect(pageLineFor(posts, null, null, [], "fr-CA").text).toBe(
      "Entries in français canadien have no page of their own",
    );
  });
});

/* One localized collection, its entries in a folder per language, and a template page in English
   (unprefixed, `prefix-except-default`) and French. What the reader sees under a working language is
   that language's entries, its Filter, its page and its counts (§20.6). */
describe("the working language over a localized collection", () => {
  const LOCALIZED = { ...POSTS, format: "json", source: "./content/{locale}" };
  const BLOG_PAGE = JSON.stringify({
    $paths: { contentType: "posts", param: "slug" },
    tagName: "a",
  });

  function setupLocalized(pages: string[], locales: string[] = ["en", "fr", "de"]) {
    const tree = {
      content: [
        { name: "en", path: "content/en", type: "directory" },
        { name: "fr", path: "content/fr", type: "directory" },
      ],
      "content/en": [file("a.json", "content/en/a.json"), file("b.json", "content/en/b.json")],
      "content/fr": [file("c.json", "content/fr/c.json")],
      pages: [
        file("index.json", "pages/index.json"),
        { name: "blog", path: "pages/blog", type: "directory" },
        { name: "fr", path: "pages/fr", type: "directory" },
      ],
      "pages/blog": pages.includes("en") ? [file("[slug].json", "pages/blog/[slug].json")] : [],
      "pages/fr": [{ name: "blog", path: "pages/fr/blog", type: "directory" }],
      "pages/fr/blog": pages.includes("fr")
        ? [file("[slug].json", "pages/fr/blog/[slug].json")]
        : [],
    } satisfies Record<string, DirEntry[]>;
    installMockPlatform(
      { listDirectory: (path: string) => Promise.resolve(listingIn(tree, path) ?? []) },
      {
        ...INDEX_ONLY,
        "content/en/a.json": JSON.stringify({ draft: true, title: "Alpha" }),
        "content/en/b.json": JSON.stringify({ title: "Beta" }),
        "content/fr/c.json": JSON.stringify({ title: "Gamma" }),
        "pages/blog/[slug].json": BLOG_PAGE,
        "pages/fr/blog/[slug].json": BLOG_PAGE,
      },
    );
    resetStudioState({
      projectConfig: {
        content: { posts: LOCALIZED },
        i18n: { defaultLocale: "en", locales, routing: "prefix-except-default" },
      },
      projectDirs: ["content", "pages"],
      projectRoot: "",
    });
    invalidateLibrary();
  }

  async function settle(done: () => boolean): Promise<void> {
    for (let turn = 0; turn < 40 && !done(); turn++) {
      await flush();
    }
  }

  test("the Filter and the Status column come from the working language's entries", async () => {
    setupLocalized(["en", "fr"]);
    setLibraryLayout("table", "posts");
    setContentCollection("posts");
    await mount();
    const filterShown = () => part("filter") !== null;
    await settle(filterShown);
    // Every language: Alpha is a draft, the others are published, so there is a choice.
    expect(filterShown()).toBe(true);
    setWorkingLanguage("fr");
    await settle(() => !filterShown());
    // French holds one published entry: one value is no choice, so no Filter is drawn.
    expect(filterShown()).toBe(false);
    expect(parts("table-row").map((row) => row.dataset.path)).toEqual(["content/fr/c.json"]);
  });

  test("a search that matched nothing counts in the working language", async () => {
    setupLocalized(["en", "fr"]);
    setContentCollection("posts");
    await mount();
    setWorkingLanguage("fr");
    setLibrarySearch("zzz");
    await flush();
    expect(text()).toContain("1 post in français.");
    setWorkingLanguage("");
    await flush();
    expect(text()).toContain("3 posts in all.");
  });

  test("the line names the working language's page, never another's, and Add one writes its own", async () => {
    setupLocalized(["en"]);
    setContentCollection("posts");
    await mount();
    setWorkingLanguage("fr");
    await settle(() => part("page-line")?.dataset.state === "none");
    expect(part("page-line")!.dataset.state).toBe("none");
    expect(text()).toContain("Entries in français have no page of their own");
    part("add-page")!.click();
    await flush();
    await flush();
    expect(pagesAdded).toEqual(["posts (fr)"]);
    // In English the unprefixed page is the language's own, and Design opens it.
    setWorkingLanguage("en");
    await settle(() => part("page-line")?.dataset.state === "page");
    expect(part("page-pattern")!.textContent).toBe("/blog/:slug");
    part("design-page")!.click();
    await flush();
    expect(opened).toEqual(["pages/blog/[slug].json"]);
  });

  test("under every language Add one writes the unprefixed page", async () => {
    setupLocalized([]);
    setContentCollection("posts");
    await mount();
    await settle(() => part("page-line")?.dataset.state === "none");
    expect(text()).toContain("Entries have no page of their own");
    part("add-page")!.click();
    await flush();
    await flush();
    expect(pagesAdded).toEqual(["posts"]);
  });

  test("each template page counts its own language's entries", async () => {
    setupLocalized(["en", "fr"]);
    setLibraryLayout("table", "pages");
    await mount();
    const subOf = (path: string) =>
      host.querySelector(`[part="table-row"][data-path="${path}"] [part="cell-sub"]`)?.textContent;
    await settle(() => subOf("pages/fr/blog/[slug].json") === "One page per post · 1 post");
    expect(subOf("pages/blog/[slug].json")).toBe("One page per post · 2 posts");
    expect(subOf("pages/fr/blog/[slug].json")).toBe("One page per post · 1 post");
    // Working in French lists French pages alone, still counted in French.
    setWorkingLanguage("fr");
    await flush();
    expect(subOf("pages/blog/[slug].json")).toBeUndefined();
    expect(subOf("pages/fr/blog/[slug].json")).toBe("One page per post · 1 post");
  });
});

// ─── Honest states ───────────────────────────────────────────────────────────

describe("the four states the old view called “No files found”", () => {
  test("an empty collection says exactly that, and how to add the first one", async () => {
    setup({ pages: [] }, ["pages"]);
    await mount();
    const shown = text();
    expect(shown).toContain("Every page in this collection is listed here.");
    expect(shown).toContain("Use New to create the first page.");
  });

  test("a filter that matched nothing names the filter, and offers to clear it", async () => {
    await mount();
    setLibrarySearch("zzz");
    await flush();
    const shown = text();
    expect(shown).toContain("No pages match");
    expect(shown).toContain("zzz");
    expect(shown).toContain("2 pages in all.");
    part("reset")!.click();
    await flush();
    expect(collectionView().query).toBe("");
  });

  test("a scan that could not read a directory says INCOMPLETE, not empty", async () => {
    setup(TREE, [...Object.keys(TREE), "broken"]);
    await mount();
    const shown = text();
    expect(shown).toContain("This list is incomplete");
    expect(shown).toContain("broken");
  });

  test("the banner's Retry re-scans without the reader leaving the pane", async () => {
    let attempt = 0;
    installMockPlatform({
      listDirectory: (path: string) => {
        attempt += 1;
        return attempt <= 4
          ? Promise.reject(new Error("HTTP 500"))
          : Promise.resolve(listingIn(TREE, path) ?? []);
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await mount();
    parts("retry")[0]!.click();
    await flush();
    await flush();
    expect(parts("card").length).toBe(2);
  });

  test("a partly-failed scan offers Retry in the banner above the list it did get", async () => {
    let broken = true;
    installMockPlatform({
      listDirectory: (path: string) => {
        if (path === "broken") {
          return broken ? Promise.reject(new Error("HTTP 500")) : Promise.resolve([]);
        }
        return Promise.resolve(listingIn(TREE, path) ?? []);
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: [...Object.keys(TREE), "broken"] });
    await mount();
    const banner = part("banner")!;
    broken = false;
    banner.querySelector<HTMLElement>('[part="retry"]')!.click();
    await flush();
    await flush();
    expect(part("banner")).toBeNull();
  });

  test("and raises a Problem carrying the retry command and the directory", async () => {
    setup(TREE, [...Object.keys(TREE), "broken"]);
    await mount();
    const problem = problems.at(-1)!;
    expect(problem.severity).toBe("error");
    expect(problem.action).toBe("content.refresh");
    expect(problem.path).toBe("broken");
    expect(problem.detail).toContain("HTTP 500");
    expect(problem.source).toBe("Content");
  });

  test("a scan that failed entirely does not claim the collection is empty", async () => {
    setup({}, ["pages", "public"]);
    await mount();
    const shown = text();
    expect(shown).toContain("the scan did not finish");
    expect(shown).not.toContain("No pages yet");
  });

  test("the failure's Retry re-scans", async () => {
    let attempt = 0;
    installMockPlatform({
      listDirectory: (path: string) => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error("HTTP 500"));
        }
        return Promise.resolve(listingIn(TREE, path) ?? []);
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: ["pages"] });
    await mount();
    expect(text()).toContain("did not finish");
    await refreshLibrary();
    await flush();
    expect(parts("card").length).toBe(2);
  });
});

// ─── The language facet ──────────────────────────────────────────────────────

describe("the language facet", () => {
  const I18N_TREE = {
    layouts: [file("main.json", "layouts/main.json")],
    pages: [
      { name: "fr", path: "pages/fr", type: "directory" },
      { name: "de", path: "pages/de", type: "directory" },
      file("index.json", "pages/index.json"),
    ],
    "pages/de": [file("index.json", "pages/de/index.json")],
    "pages/fr": [file("about.json", "pages/fr/about.json")],
  } satisfies Record<string, DirEntry[]>;

  function setupI18n(locales: string[] = ["en", "fr", "de"]) {
    installMockPlatform({
      listDirectory: (path: string) => {
        const entries = listingIn(I18N_TREE, path);
        return entries ? Promise.resolve(entries) : Promise.reject(new Error(`HTTP 500: ${path}`));
      },
    });
    resetStudioState({
      projectConfig: { i18n: { defaultLocale: "en", locales } },
      projectDirs: ["pages", "layouts"],
      projectRoot: "",
    });
  }

  function picker(): HTMLSelectElement | null {
    return part("locale")?.querySelector("select") ?? null;
  }

  test("draws the working language's picker: every declared language by its own words", async () => {
    setupI18n();
    await mount();
    const options = [...picker()!.options].map((el) => [el.value, el.textContent.trim()]);
    expect(options).toEqual([
      ["all", "All languages"],
      ["en", "English"],
      ["fr", "français"],
      ["de", "Deutsch"],
    ]);
  });

  test("draws no picker where the project or the collection has no languages to scope", async () => {
    setupI18n(["en"]);
    await mount();
    expect(picker()).toBeNull();
    setup();
    await mount();
    expect(picker()).toBeNull();
  });

  test("lists every declared language even where the collection holds one of them", async () => {
    setupI18n(["en", "fr", "de", "ar"]);
    await mount();
    setWorkingLanguage("ar");
    await flush();
    expect([...picker()!.options].map((el) => el.value)).toEqual(["all", "en", "fr", "de", "ar"]);
    expect(picker()!.value).toBe("ar");
  });

  test("choosing a language runs the working language's command, and All puts every file back", async () => {
    setupI18n();
    await mount();
    const select = picker()!;
    select.value = "fr";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(workingLanguageState.stored).toBe("fr");
    expect(parts("card").map((card) => card.dataset.path)).toEqual(["pages/fr/about.json"]);
    picker()!.value = "all";
    picker()!.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(workingLanguageState.stored).toBe("");
    expect(parts("card")).toHaveLength(3);
  });

  test("the working language is in the render effect's dependency list", async () => {
    setupI18n();
    await mount();
    workingLanguageState.stored = "de";
    await flush();
    expect(parts("card").map((card) => card.dataset.path)).toEqual(["pages/de/index.json"]);
  });

  test("the default locale's unprefixed page is listed under it", async () => {
    setupI18n();
    await mount();
    setWorkingLanguage("en");
    await flush();
    expect(parts("card").map((card) => card.dataset.path)).toEqual(["pages/index.json"]);
  });

  test("a stored language the project no longer declares lists every language", async () => {
    setupI18n();
    await mount();
    setWorkingLanguage("ar");
    await flush();
    expect(parts("card")).toHaveLength(3);
    expect(picker()!.value).toBe("all");
  });

  test("a language with nothing in it says so, naming it and what the others hold", async () => {
    setupI18n(["en", "fr", "de", "ar"]);
    await mount();
    setWorkingLanguage("ar");
    await flush();
    const said = text();
    expect(said).toContain("Every page in this collection written in العربية is listed here.");
    expect(said).toContain("3 in other languages.");
  });

  test("the counts follow the working language; a file in no language counts in every one", async () => {
    setupI18n();
    await mount();
    expect(collectionCounts()?.get("pages")).toBe(3);
    setWorkingLanguage("fr");
    expect(collectionCounts()?.get("pages")).toBe(1);
  });

  test("the Locale column is left out while one language is worked in", async () => {
    setupI18n();
    await mount();
    setLibraryLayout("table");
    await flush();
    expect(text()).toContain("Language");
    setWorkingLanguage("fr");
    await flush();
    expect(text()).not.toContain("Language");
  });

  test("a filter that matched nothing names the LANGUAGE; Clear filters keeps the language", async () => {
    setupI18n();
    await mount();
    setLibrarySearch("zzz");
    setWorkingLanguage("fr");
    await flush();
    expect(text()).toContain("in français");
    part("reset")!.click();
    await flush();
    expect(collectionView().query).toBe("");
    expect(workingLanguageState.stored).toBe("fr");
  });
});

// ─── Views ───────────────────────────────────────────────────────────────────

describe("views", () => {
  test("switching view repaints from the SAME scan — no second read", async () => {
    let reads = 0;
    installMockPlatform({
      listDirectory: (path: string) => {
        reads += 1;
        return Promise.resolve(listingIn(TREE, path) ?? []);
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await mount();
    const after = reads;
    for (const layout of ["table", "calendar", "board"] as const) {
      setLibraryLayout(layout);
      await flush();
    }
    expect(reads).toBe(after);
    expect(part("board")).not.toBeNull();
  });

  test("each view draws its own structure; Table carries a page's URL", async () => {
    await mount();
    setLibraryLayout("table");
    await flush();
    expect(part("table-head")!.textContent).toContain("URL");
    expect(
      host.querySelector('[part="table-row"] [part="cell"][data-field="url"]')?.textContent,
    ).toBe("/");
    setLibraryLayout("calendar");
    await flush();
    expect(part("calendar")).not.toBeNull();
  });

  /* The Content-Pages board: Title, URL, Template, Status, Edited, in route order. Two pages are
     both `index.json` in a real site, so a file name is not a title. */
  test("the Pages Table names each page as the Site panel does, with its template", async () => {
    invalidatePageSummaries();
    setup(TREE, Object.keys(TREE), {
      "pages/about.json": '{"$layout":"./layouts/main.json","draft":true,"tagName":"div"}',
      "pages/index.json": '{"tagName":"div"}',
    });
    await mount();
    setLibraryLayout("table");
    await flush();
    await flush();
    await flush();
    const rows = parts("table-row").map((row) =>
      [...row.querySelectorAll('[part="cell-text"]')].map((cell) => cell.textContent),
    );
    // What a page is reads under its title: the home page says so, any other page is itself.
    expect(
      parts("table-row").map((row) => row.querySelector('[part="cell-sub"]')?.textContent),
    ).toEqual(["Home page", ""]);
    expect(part("table-head")!.textContent).toBe("TitleURLTemplateEdited");
    expect(part("table")!.getAttribute("aria-label")).toBe("Pages");
    expect(rows.map((cells) => cells.slice(0, 3))).toEqual([
      ["Home", "/", "None"],
      ["About", "/about", "Main"],
    ]);
  });

  test("Calendar and Board name pages by route and read no page", async () => {
    invalidatePageSummaries();
    const reads: string[] = [];
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
      readFile: (path: string) => {
        reads.push(path);
        return Promise.resolve('{"tagName":"div"}');
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    setLibraryLayout("board");
    await mount();
    await flush();
    setLibraryLayout("calendar");
    await flush();
    expect(text()).toContain("Home");
    expect(reads).toEqual([]);
  });

  test("an entry's Table has no URL column of its own", async () => {
    await mount();
    setContentCollection("posts");
    setLibraryLayout("table");
    await flush();
    expect(part("table-head")!.textContent).not.toContain("URL");
  });

  test("Board groups a collection by folder", async () => {
    setup(
      {
        ...TREE,
        pages: [...TREE.pages, { name: "blog", path: "pages/blog", type: "directory" }],
        "pages/blog": [file("a.json", "pages/blog/a.json")],
      },
      Object.keys(TREE),
    );
    await mount();
    setLibraryLayout("board");
    await flush();
    expect(parts("column-title").map((title) => title.firstElementChild?.textContent)).toEqual([
      "pages",
      "pages/blog",
    ]);
  });

  test("the view switcher runs the same state change the command does", async () => {
    await mount();
    host.querySelector<HTMLElement>('[part="layout"][data-layout="board"]')!.click();
    await flush();
    expect(collectionView().layout).toBe("board");
    expect(part("board")).not.toBeNull();
  });

  test("scrolling the body repaints — the window is recomputed, not the scan", async () => {
    await mount();
    const before = contentView.revision;
    body().dispatchEvent(new Event("scroll"));
    expect(contentView.revision).toBeGreaterThan(before);
  });

  test("the search field filters", async () => {
    await mount();
    const input = control<HTMLInputElement>("search", "input");
    input.value = "about";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    expect(parts("card").length).toBe(1);
  });
});

// ─── The scan, as an operation ───────────────────────────────────────────────

describe("a slow scan", () => {
  test("earns an Activity row rather than a silent wait, and closes it when it lands", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    installMockPlatform({
      listDirectory: async (path: string) => {
        await gate;
        return listingIn(TREE, path) ?? [];
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: ["pages"] });
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = stubSetTimeout((fn, ms) =>
      realSetTimeout(fn, ms === SCAN_ACTIVITY_DELAY_MS ? 0 : ms),
    );
    try {
      await mount();
      await flush();
      const row = activities.at(-1)!;
      expect(row.title).toBe("Scan project files");
      expect(row.state).toBe("running");
      expect(row.cancellable).toBe(false);
      release!();
      await flush();
      await flush();
      expect(activities.at(-1)!.state).toBe("done");
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test("a slow scan that then fails FAILS its row rather than leaving it running", async () => {
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = stubSetTimeout((fn, ms) =>
      realSetTimeout(fn, ms === SCAN_ACTIVITY_DELAY_MS ? 0 : ms),
    );
    resetStudioState({
      projectConfig: null,
      projectDirs: dirsMappedBy(() => [
        new Promise<never>((_resolve, reject) => {
          realSetTimeout(() => reject(new Error("the dev server went away")), 5);
        }),
      ]),
    });
    try {
      await mount();
      await flush();
      await flush();
      expect(activities.at(-1)!.state).toBe("failed");
      expect(problems.at(-1)!.message).toContain("Could not scan");
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test("a scan that blows up in a way the scanner did not model is still a Problem", async () => {
    resetStudioState({
      projectConfig: null,
      projectDirs: dirsMappedBy(() => {
        throw new TypeError("projectDirs.map is not a function");
      }),
    });
    await mount();
    const problem = problems.at(-1)!;
    expect(problem.message).toBe("Could not scan the project's files.");
    expect(problem.action).toBe("content.refresh");
    expect(problem.tier).toBe("problem");
  });
});

// ─── Context menu ────────────────────────────────────────────────────────────

describe("the per-file context menu", () => {
  async function openContextMenu(index = 0): Promise<void> {
    await mount();
    parts("card")[index]!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await flush();
  }

  test("offers the file's verbs, with Delete set apart", async () => {
    await openContextMenu();
    expect(menuIds()).toEqual(["open", "rename", "duplicate", "delete"]);
  });

  test("opens the file", async () => {
    await openContextMenu();
    menuRow("open").click();
    await flush();
    expect(opened.length).toBe(1);
  });

  test("renames through the shared dialog, which states what moves with the file", async () => {
    await openContextMenu();
    menuRow("rename").click();
    await flush();
    const dialog = document.querySelector("#layer-dialog")!;
    expect(dialog.textContent).toContain("Used on 2 pages.");
    await answerPromptDialog("renamed.json");
    await flush();
    expect(librarySource().files().length).toBeGreaterThan(0);
  });

  test("a rename goes through the one commit, which takes an open tab along", async () => {
    committed.length = 0;
    await openContextMenu();
    menuRow("rename").click();
    await flush();
    await answerPromptDialog("renamed.json");
    await flush();
    expect(committed).toEqual([["pages/index.json", "pages/renamed.json"]]);
  });

  test("a name already in the folder is refused in place, and nothing is renamed", async () => {
    committed.length = 0;
    await openContextMenu();
    menuRow("rename").click();
    await flush();
    const dialog = document.querySelector("#layer-dialog")!;
    await answerPromptDialog("ABOUT.json");
    await flush();
    expect(dialog.textContent).toContain("ABOUT.json already exists in this folder.");
    expect(committed).toEqual([]);
    await answerPromptDialog(null);
    await flush();
  });

  test("a folder that cannot be read opens no dialog, since a collision would go unseen", async () => {
    committed.length = 0;
    await openContextMenu();
    getPlatform().listDirectory = () => Promise.reject(new Error("offline"));
    menuRow("rename").click();
    await flush();
    expect(document.querySelector("#layer-dialog jx-dialog, #layer-dialog dialog")).toBeNull();
    expect(committed).toEqual([]);
    expect(problems.at(-1)!.detail).toContain("offline");
  });

  test("a cancelled rename changes nothing", async () => {
    await openContextMenu();
    menuRow("rename").click();
    await flush();
    await answerPromptDialog(null);
    await flush();
    expect(problems.length).toBe(0);
  });

  /** A platform whose files are bytes, recording what reached the disk and how. */
  function bytesPlatform(seed: Record<string, Uint8Array>) {
    const files = new Map(Object.entries(seed));
    const written: string[] = [];
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
      readFile: () => Promise.reject(new Error("a copy must not read its source as text")),
      readFileBytes: (path: string) => Promise.resolve(new Uint8Array(files.get(path)!).buffer),
      uploadFile: async (path: string, data: string | File | Blob | ArrayBuffer) => {
        written.push(path);
        files.set(path, new Uint8Array(await new Response(data).arrayBuffer()));
        return { path };
      },
      writeFile: (path: string, content: string) => {
        written.push(path);
        files.set(path, new TextEncoder().encode(content));
        return Promise.resolve();
      },
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    return { files, written };
  }

  test("duplicates beside the original, with a -copy suffix", async () => {
    const { written } = bytesPlatform({ "pages/index.json": new TextEncoder().encode("{}") });
    await openContextMenu();
    menuRow("duplicate").click();
    await flush();
    await flush();
    expect(written).toEqual(["pages/index-copy.json"]);
    expect(problems.length).toBe(0);
  });

  test("a copy keeps bytes that are not UTF-8, which a read as text would replace", async () => {
    const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0xff, 0x00, 0x80]);
    const { files } = bytesPlatform({ "pages/index.json": latin1 });
    await openContextMenu();
    menuRow("duplicate").click();
    await flush();
    await flush();
    expect([...files.get("pages/index-copy.json")!]).toEqual([...latin1]);
  });

  test("a copy never lands on a name the folder already has", async () => {
    const taken = {
      modified: "",
      name: "index-copy.json",
      path: "pages/index-copy.json",
      size: 5,
      type: "file" as const,
    };
    const { files, written } = bytesPlatform({
      "pages/index-copy.json": new TextEncoder().encode("KEEP!"),
      "pages/index.json": new TextEncoder().encode("{}"),
    });
    const listed = getPlatform().listDirectory;
    getPlatform().listDirectory = async (path: string) => [
      ...(await listed(path)),
      ...(path === "pages" ? [taken] : []),
    ];
    await openContextMenu();
    menuRow("duplicate").click();
    await flush();
    await flush();
    expect(written).toEqual(["pages/index-copy-1.json"]);
    expect(new TextDecoder().decode(files.get("pages/index-copy.json"))).toBe("KEEP!");
  });

  test("a folder that cannot be read makes no copy, since the name could not be checked", async () => {
    const { written } = bytesPlatform({ "pages/index.json": new TextEncoder().encode("{}") });
    await openContextMenu();
    getPlatform().listDirectory = () => Promise.reject(new Error("offline"));
    menuRow("duplicate").click();
    await flush();
    await flush();
    expect(written).toEqual([]);
    expect(problems.at(-1)!.detail).toContain("offline");
    expect(problems.at(-1)!.source).toBe("Content");
  });

  test("a backend without raw bytes is not offered Duplicate", async () => {
    const { platform } = installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
    });
    delete platform.readFileBytes;
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await openContextMenu();
    expect(menuIds()).toEqual(["open", "rename", "delete"]);
  });

  test("a refused delete deletes nothing", async () => {
    deleteAnswer = false;
    await openContextMenu();
    menuRow("delete").click();
    await flush();
    expect(librarySource().files().length).toBe(5);
  });

  test("a confirmed delete removes the file and re-scans", async () => {
    const removed: string[] = [];
    installMockPlatform({
      deleteFile: (path: string) => {
        removed.push(path);
        return Promise.resolve();
      },
      listDirectory: (path: string) =>
        Promise.resolve(
          (listingIn(TREE, path) ?? []).filter((entry) => !removed.includes(entry.path)),
        ),
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await openContextMenu();
    menuRow("delete").click();
    await flush();
    await flush();
    expect(removed.length).toBe(1);
    expect(librarySource().files().length).toBe(4);
  });

  test("a failing delete is reported against the path, not swallowed", async () => {
    installMockPlatform({
      deleteFile: () => Promise.reject(new Error("EACCES")),
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await openContextMenu();
    menuRow("delete").click();
    await flush();
    await flush();
    const problem = problems.at(-1)!;
    expect(problem.message).toContain("Could not delete");
    expect(problem.source).toBe("Content");
  });

  test("a second right-click replaces the menu rather than stacking one on it", async () => {
    await openContextMenu();
    expect(document.querySelectorAll("#layer-popover jx-menu").length).toBe(1);
    parts("card")[1]!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await flush();
    expect(document.querySelectorAll("#layer-popover jx-menu").length).toBe(1);
    menuRow("open").click();
    await flush();
    expect(opened).toEqual([parts("card")[1]!.dataset.path!]);
  });

  test("a row whose file the scan has since dropped opens no menu at all", async () => {
    await mount();
    const card = parts("card")[0]!;
    const gone = card.dataset.path!;
    installMockPlatform({
      listDirectory: (dir: string) =>
        Promise.resolve((listingIn(TREE, dir) ?? []).filter((entry) => entry.path !== gone)),
    });
    await refreshLibrary();
    card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await flush();
    expect(menuIds()).toEqual([]);
  });

  test("a failing rename and a failing duplicate report the same way", async () => {
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(listingIn(TREE, path) ?? []),
      readFileBytes: () => Promise.reject(new Error("EIO")),
      renameFile: () => Promise.reject(new Error("EPERM")),
    });
    resetStudioState({ projectConfig: null, projectDirs: Object.keys(TREE) });
    await openContextMenu();
    menuRow("rename").click();
    await flush();
    await answerPromptDialog("other.json");
    await flush();
    expect(problems.at(-1)!.message).toContain("Could not rename");

    await openContextMenu();
    menuRow("duplicate").click();
    await flush();
    await flush();
    expect(problems.at(-1)!.message).toContain("Could not duplicate");
  });

  test("invalidating drops the scan; the next paint scans again", async () => {
    await mount();
    invalidateLibrary();
    await flush();
    await flush();
    expect(librarySource().scanned()).toBe(true);
  });
});

// ─── The view is the collection's saved view ─────────────────────────────────

describe("a collection's view is its grid's saved record", () => {
  /** A CSV collection with a summary, a kind, a list of tags and a declared date. */
  function projectsSetup() {
    const csv = "content/projects.csv";
    installMockPlatform(
      {
        listDirectory: (path: string) =>
          path === "content"
            ? Promise.resolve([
                { modified: "2026-10-06T12:00:00Z", name: "projects.csv", path: csv, type: "file" },
              ])
            : Promise.resolve([]),
      },
      {
        [csv]:
          "Title,Description,Kind,Tags,Date\n" +
          'Kitchen,A bright room,Indoor,"Stone, Oak",6/3/2026\n' +
          "Patio,,Outdoor,Stone,\n",
      },
    );
    resetStudioState({
      projectConfig: {
        content: {
          projects: {
            format: "Csv",
            schema: {
              properties: {
                Date: { format: "date", type: "string" },
                Description: { type: "string" },
                Kind: { enum: ["Indoor", "Outdoor"], type: "string" },
                Tags: { items: { type: "string" }, type: "array" },
                Title: { type: "string" },
              },
            },
            source: "./content/projects.csv",
          },
        },
      },
      projectDirs: ["content"],
      projectRoot: "",
    });
    invalidateLibrary();
    setContentCollection("projects");
  }

  const columnTitles = () =>
    parts("column").map(
      (column) => column.querySelector('[part="column-title"] span')?.textContent,
    );

  test("the layout and the search are written to the grid's record, and read back", () => {
    setLibraryLayout("calendar", "posts");
    setLibrarySearch("slow", "posts");
    expect(loadGridLayout("grid://collection/posts")).toEqual({
      filter: "slow",
      layout: "calendar",
      widths: {},
    });
    setLibraryLayout("board", "pages");
    expect(loadGridLayout("grid://pages")?.layout).toBe("board");
    // A new session reads them back.
    resetContentView();
    expect(collectionView("posts").layout).toBe("calendar");
    expect(collectionView("posts").query).toBe("slow");
    expect(collectionView("pages").layout).toBe("board");
  });

  test("a stored layout this version does not draw reads as the default", () => {
    saveGridLayout("grid://collection/posts", { layout: "gallery" });
    resetContentView();
    expect(collectionView("posts").layout).toBe("table");
  });

  test("a view applied or reset in the grid reaches the home on screen", async () => {
    await mount();
    setContentCollection("posts");
    await flush();
    saveGridLayout("grid://collection/posts", { filter: "hello", layout: "table" });
    contentView.revision += 1;
    await flush();
    expect(collectionView("posts").layout).toBe("table");
    expect(collectionView("posts").query).toBe("hello");
    expect(parts("table-row").length + parts("cell").length).toBeGreaterThan(0);
    // A record with neither facet (a reset) leaves the view as the reader has it.
    localStorage.clear();
    contentView.revision += 1;
    await flush();
    expect(collectionView("posts").query).toBe("hello");
  });

  test("a card says the entry's summary under its title", async () => {
    projectsSetup();
    setLibraryLayout("cards", "projects");
    await mount();
    const metas = parts("card-meta").map((meta) => meta.textContent);
    expect(metas).toContain("A bright room");
  });

  test("the Board groups by the field the saved view groups by, else by the schema's own", async () => {
    projectsSetup();
    setLibraryLayout("board", "projects");
    await mount();
    expect(columnTitles()).toEqual(["Indoor", "Outdoor"]);
    saveGridLayout("content/projects.csv", { groupBy: "Tags" });
    contentView.revision += 1;
    await flush();
    expect(columnTitles()).toEqual(["Stone", "Oak"]);
    // A field that is not a listed field of the collection chooses nothing.
    saveGridLayout("content/projects.csv", { groupBy: "Nope" });
    contentView.revision += 1;
    await flush();
    expect(columnTitles()).toEqual(["Indoor", "Outdoor"]);
  });

  test("a Calendar names the date field a record is missing, and never uses the mtime", async () => {
    projectsSetup();
    setLibraryLayout("calendar", "projects");
    await mount();
    const shown = text();
    expect(shown).toContain("2026-06-03");
    expect(shown).toContain("1 entry with no Date and no dated name.");
    expect(shown).not.toContain("2026-10-06");
  });

  test("a Calendar says its entries are dated by the collection's Date field", async () => {
    projectsSetup();
    setLibraryLayout("calendar", "projects");
    await mount();
    expect(part("calendar")!.textContent).toContain("Entries are dated by Date.");
  });

  const headers = () =>
    [...host.querySelectorAll<HTMLElement>('[part="table-head"] [part="cell"]')].map(
      (cell) => cell.dataset.field,
    );
  const titles = () =>
    [...host.querySelectorAll('[part="table-row"] [part="cell"][data-field="title"]')].map(
      (cell) => cell.querySelector('[part="cell-text"]')!.textContent,
    );
  const RECORD = "content/projects.csv";
  const viewsPanel = () =>
    document.querySelector<HTMLElement>('#layer-popover [part="views-panel"]');
  const repaint = async () => {
    contentView.revision += 1;
    await flush();
  };
  const runView = (id: string, args: Record<string, string> = {}) =>
    /* SAFETY: the verbs that read an argument read only `name`. */
    gridViewCommands()
      .find((command) => command.id === id)!
      .run(makeContext(), args as never);

  async function table() {
    projectsSetup();
    setLibraryLayout("table", "projects");
    await mount();
  }

  test("the Table draws the saved view's columns: its order and widths, without hidden ones", async () => {
    await table();
    expect(headers()).toContain("field:Description");
    saveGridLayout(RECORD, {
      hidden: ["Description"],
      order: ["Kind", "Title"],
      widths: { Kind: 200 },
    });
    await repaint();
    expect(headers().slice(0, 2)).toEqual(["field:Kind", "title"]);
    expect(headers()).not.toContain("field:Description");
    const kind = host.querySelector<HTMLElement>('[part="table-head"] [data-field="field:Kind"]')!;
    expect(kind.getAttribute("style")).toContain("200px");
  });

  test("a saved sort orders the Table, and a grouping gathers it", async () => {
    await table();
    saveGridLayout(RECORD, { sort: { dir: "desc", field: "Title" } });
    await repaint();
    expect(titles()).toEqual(["Patio", "Kitchen"]);
    saveGridLayout(RECORD, { groupBy: "Kind", sort: null });
    await repaint();
    expect(titles()).toEqual(["Kitchen", "Patio"]);
  });

  test("the search matches any field's text, as the grid's filter does", async () => {
    await table();
    setLibrarySearch("outdoor", "projects");
    await flush();
    expect(titles()).toEqual(["Patio"]);
    setLibrarySearch("bright room", "projects");
    await flush();
    expect(titles()).toEqual(["Kitchen"]);
  });

  test("a number field sorts by its value", async () => {
    const csv = "content/jobs.csv";
    installMockPlatform(
      {
        listDirectory: (path: string) =>
          path === "content"
            ? Promise.resolve([{ name: "jobs.csv", path: csv, type: "file" }])
            : Promise.resolve([]),
      },
      { [csv]: "Title,Hours\nLong,100\nShort,9\n" },
    );
    resetStudioState({
      projectConfig: {
        content: {
          jobs: {
            format: "Csv",
            schema: { properties: { Hours: { type: "number" }, Title: { type: "string" } } },
            source: "./content/jobs.csv",
          },
        },
      },
      projectDirs: ["content"],
      projectRoot: "",
    });
    invalidateLibrary();
    setContentCollection("jobs");
    /* The file's own grid, which is what Edit in grid opens for it. */
    saveGridLayout("content/jobs.csv", { sort: { dir: "asc", field: "Hours" } });
    setLibraryLayout("table", "jobs");
    await mount();
    expect(titles()).toEqual(["Short", "Long"]);
  });

  test("the View button opens the panel, and a view saved there carries the layout", async () => {
    projectsSetup();
    setLibraryLayout("board", "projects");
    await mount();
    part("view-menu")!.querySelector<HTMLElement>('[part="control"]')!.click();
    await flush(3);
    viewsPanel()!.querySelector<HTMLElement>('[part="save-view"] [part="control"]')!.click();
    await flush(3);
    await answerPromptDialog("By kind");
    await flush(3);
    expect(listSavedViews(RECORD)).toMatchObject([{ layout: "board", name: "By kind" }]);
    expect(part("view-menu")!.textContent).toContain("By kind");
  });

  test("the View button says whether its panel is up", async () => {
    await table();
    const button = () => part("view-menu")!.querySelector<HTMLElement>('[part="control"]')!;
    expect(button().getAttribute("aria-expanded")).toBe("false");
    button().click();
    await flush(3);
    expect(button().getAttribute("aria-expanded")).toBe("true");
    button().click();
    await flush(3);
    expect(button().getAttribute("aria-expanded")).toBe("false");
  });

  test("a column unticked in the panel leaves the Table", async () => {
    await table();
    part("view-menu")!.querySelector<HTMLElement>('[part="control"]')!.click();
    await flush(3);
    const box = viewsPanel()!.querySelector<HTMLInputElement>(
      '[part="column"][data-field="Description"] input',
    )!;
    box.checked = false;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    await flush(3);
    expect(headers()).not.toContain("field:Description");
    expect(loadGridLayout(RECORD)?.hidden).toEqual(["Description"]);
  });

  test("a view saved on a Table nobody switched to brings the Table back", async () => {
    projectsSetup();
    localStorage.clear();
    resetContentView();
    setContentCollection("projects");
    await mount();
    part("view-menu")!.querySelector<HTMLElement>('[part="control"]')!.click();
    await flush(3);
    viewsPanel()!.querySelector<HTMLElement>('[part="save-view"] [part="control"]')!.click();
    await flush(3);
    await answerPromptDialog("As drawn");
    await flush(3);
    setLibraryLayout("board", "projects");
    await flush();
    await runView("grid.applyView", { name: "As drawn" });
    await flush();
    expect(collectionView("projects").layout).toBe("table");
  });

  /** Two posts, one held back by the collection's draft rule. */
  async function held(layout: "table" | "board") {
    installMockPlatform(
      { listDirectory: (path: string) => Promise.resolve(listingIn(HELD, path) ?? []) },
      {
        "content/alpha.json": JSON.stringify({ draft: true, title: "Alpha" }),
        "content/beta.json": JSON.stringify({ draft: false, title: "Beta" }),
      },
    );
    resetStudioState({
      projectConfig: { content: { posts: { ...POSTS, format: "Json" } } },
      projectDirs: ["content"],
      projectRoot: "",
    });
    invalidateLibrary();
    invalidateEntrySummaries();
    setContentCollection("posts");
    setLibraryLayout(layout, "posts");
    await mount();
    await flush();
  }

  test("a sort by Status orders the entries as the grid's hold field does", async () => {
    saveGridLayout("grid://collection/posts", { sort: { dir: "asc", field: "draft" } });
    await held("table");
    expect(titles()).toEqual(["Beta", "Alpha"]);
  });

  test("the search matches the status a reader sees, not the value behind it", async () => {
    await held("table");
    setLibrarySearch("published", "posts");
    await flush();
    expect(titles()).toEqual(["Beta"]);
    setLibrarySearch("false", "posts");
    await flush();
    expect(titles()).toEqual([]);
  });

  test("a Board grouped by the hold field names its columns by status", async () => {
    saveGridLayout("grid://collection/posts", { groupBy: "draft" });
    await held("board");
    expect(
      parts("column").map(
        (column) => column.querySelector('[part="column-title"] span')?.textContent,
      ),
    ).toEqual(["Draft", "Published"]);
  });

  test("the panel does not offer to sort or group by a column the grid lacks", async () => {
    await table();
    part("view-menu")!.querySelector<HTMLElement>('[part="control"]')!.click();
    await flush(3);
    for (const name of ["sort-field", "group-field"]) {
      const offered = [
        ...viewsPanel()!.querySelectorAll<HTMLOptionElement>(`[part="${name}"] option`),
      ].map((option) => option.value);
      expect(offered).toContain("Title");
      expect(offered).not.toContain("modified");
      expect(offered).not.toContain("locale");
    }
  });

  test("a Reset in the grid clears the home's search and layout", async () => {
    await table();
    setLibrarySearch("patio", "projects");
    setLibraryLayout("cards", "projects");
    await flush();
    resetGridLayout(RECORD);
    await repaint();
    expect(collectionView("projects")).toMatchObject({ layout: "table", query: "" });
  });

  test("a Calendar sorted by another date column is dated by it", async () => {
    installMockPlatform(
      { listDirectory: (path: string) => Promise.resolve(listingIn(HELD, path) ?? []) },
      {
        "content/alpha.json": JSON.stringify({
          date: "2024-01-05",
          title: "Alpha",
          updated: "2024-03-09",
        }),
        "content/beta.json": JSON.stringify({
          date: "2024-01-06",
          title: "Beta",
          updated: "2024-04-10",
        }),
      },
    );
    resetStudioState({
      projectConfig: {
        content: {
          posts: {
            format: "Json",
            schema: {
              properties: {
                date: { format: "date", type: "string" },
                title: { type: "string" },
                updated: { format: "date", type: "string" },
              },
            },
            source: "./content/",
          },
        },
      },
      projectDirs: ["content"],
      projectRoot: "",
    });
    invalidateLibrary();
    invalidateEntrySummaries();
    setContentCollection("posts");
    saveGridLayout("grid://collection/posts", { sort: { dir: "asc", field: "updated" } });
    setLibraryLayout("calendar", "posts");
    await mount();
    await flush();
    const drawn = text();
    expect(drawn).toContain("Entries are dated by Updated.");
    expect(drawn).toContain("2024-03-09");
    expect(drawn).not.toContain("2024-01-05");
  });

  test("the saved-view commands apply and reset a view on the home", async () => {
    await table();
    saveGridLayout(RECORD, { filter: "patio", layout: "cards" });
    saveViewAs(RECORD, "Patios");
    saveGridLayout(RECORD, { filter: "", layout: "table" });
    await repaint();
    await runView("grid.applyView", { name: "Patios" });
    await flush();
    expect(collectionView("projects")).toMatchObject({ layout: "cards", query: "patio" });
    await runView("grid.resetView");
    await flush();
    expect(collectionView("projects")).toMatchObject({ layout: "table", query: "" });
  });
});
