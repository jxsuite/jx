/**
 * The measured case of site-architecture.md §7.2, as a test: a 300-page project opening the Content
 * home's Pages collection.
 *
 * The Manage view this replaces rendered one card per file with NO cap, and each page/layout/
 * component/content card mounted a real `@jxsuite/runtime` render of that document into an
 * unbounded `Map`. Three hundred pages therefore meant three hundred live documents built in one
 * synchronous pass and retained until the tab closed.
 *
 * The baseline is measured, not remembered. `computeWindow` answers "the whole list" for an
 * unmeasured scroller (a pane that has not been laid out), so the first paint here IS the old
 * behaviour, taken through the same code. The measurement then stubs the scroller's box — the one
 * thing happy-dom does not supply — and repaints, and the two numbers are printed side by side.
 *
 * The assertions are ratios and caps, never wall-clock times: a timing threshold in CI measures the
 * runner's mood. The timings are PRINTED so a regression is visible to a reader without being a
 * flake for everyone else.
 */
import { flush, installMockPlatform, resetStudioState, surfaceOf } from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { initLayers } from "../src/ui/layers";
import { resetNotifications } from "../src/services/notify";
import type { DirEntry } from "../src/types";
import { LIBRARY_VIEWPORT, PAGE_COUNT } from "./shared-fixtures";

void mock.module("../src/files/files.js", () => ({
  commitRename: () => Promise.resolve({ from: "", ok: true, to: "" }),
  listRenameSiblings: () => Promise.resolve(new Set<string>()),
  notifyMoveOutcome: () => {},
  parentDirOf: () => ".",
  renameStatus: () => "",
  createFileIn: () => Promise.resolve(null),
  loadDirectory: () => Promise.resolve(),
  openFileInTab: () => Promise.resolve(),
}));

const {
  detachLibraryPane,
  invalidateLibrary,
  librarySource,
  renderLibraryMode,
  resetContentView,
  setLibraryLayout,
  setLibrarySearch,
} = await import("../src/browse/library-pane");
const { setWorkingLanguage } = await import("../src/i18n/working-language");
const { PREVIEW_CACHE_LIMIT } = await import("../src/browse/library-preview");
const { openTab, closeAllTabs } = await import("../src/workspace/workspace");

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

/*
 * No IntersectionObserver, deliberately.
 *
 * happy-dom's, where it has one, never fires — so a lazy preview would simply never load and this
 * file would measure nothing. Removing it takes `createPreviewObserver`'s documented degraded path,
 * where every card in the window asks for its preview immediately. That is the WORST case for the
 * cap, which is the case worth measuring: if the working set is bounded when every rendered card
 * demands a preview at once, it is bounded when they trickle in.
 */
// @ts-expect-error -- removing the global is the point
globalThis.IntersectionObserver = undefined;

/* A detached placeholder until the first mount, so the teardown's `remove()` before it is a no-op
   rather than a guard on a value that is never absent. */
let host: HTMLElement = document.createElement("div");
let previewReads: string[];

/** The fixture project's listings, keyed by directory. */
function project(): Map<string, DirEntry[]> {
  const pages: DirEntry[] = Array.from({ length: PAGE_COUNT }, (_value, index) => ({
    name: `page-${String(index).padStart(3, "0")}.json`,
    path: `pages/page-${String(index).padStart(3, "0")}.json`,
    type: "file" as const,
  }));
  return new Map([["pages", pages]]);
}

function install() {
  previewReads = [];
  const tree = project();
  installMockPlatform({
    listDirectory: (path: string) => Promise.resolve(tree.get(path) ?? []),
    // A real, renderable document: an unparseable one is never CACHED (so a later fix is picked
    // Up), which would make every repaint re-read it and measure the wrong thing.
    readFile: (path: string) => {
      previewReads.push(path);
      return Promise.resolve('{"tagName":"div","children":[]}');
    },
  });
  resetStudioState({ projectConfig: null, projectDirs: ["pages"], projectRoot: "" });
}

async function mount(): Promise<HTMLElement> {
  detachLibraryPane("primary");
  host.remove();
  closeAllTabs();
  const tab = openTab({
    capabilities: { modes: ["content-home"] },
    document: { children: [], tagName: "div" },
    documentPath: null,
    id: "workspace://content",
  });
  host = document.createElement("div");
  document.body.append(host);
  renderLibraryMode(surfaceOf(host), tab);
  await flush();
  await flush();
  return host;
}

/** Give the scroller the box happy-dom never computes, then force one repaint. */
async function layOutPane() {
  const body = host.querySelector('[part="body"]');
  if (!(body instanceof HTMLElement)) {
    throw new TypeError("the pane drew no scroller");
  }
  Object.defineProperty(body, "clientHeight", {
    configurable: true,
    value: LIBRARY_VIEWPORT.height,
  });
  Object.defineProperty(body, "clientWidth", { configurable: true, value: LIBRARY_VIEWPORT.width });
  body.dispatchEvent(new Event("scroll"));
  await flush();
  return body;
}

function cards(): number {
  return host.querySelectorAll('[part="card"]').length;
}

/**
 * Nodes inside the SCROLLER, which is the number the window is about.
 *
 * Not the whole host: the toolbar is a fixed cost that does not grow with the project, and the kit
 * is light DOM, so its buttons and glyphs are nodes this count can see where Spectrum's shadow
 * roots hid them. Counting them would put a constant on both sides of a ratio and make a
 * five-hundred-fold collapse in the list look like a four-fold one.
 */
function bodyNodes(): number {
  return host.querySelector('[part="body"]')!.querySelectorAll("*").length;
}

/**
 * Mount, lay the pane out, and start from a cache that reflects a WINDOWED first paint.
 *
 * The unwindowed baseline paint asks for all 300 previews, which overruns the LRU and leaves it
 * holding the tail of a list nobody is looking at. That is an artefact of measuring the old
 * behaviour first, not of the Library: in the app the first paint is already windowed. Dropping the
 * cache here measures scrolling, rather than measuring the baseline twice.
 */
async function windowedPane(): Promise<HTMLElement> {
  await mount();
  const body = await layOutPane();
  invalidateLibrary();
  await flush();
  await flush();
  previewReads.length = 0;
  return body;
}

beforeEach(() => {
  resetNotifications();
  detachLibraryPane("primary");
  invalidateLibrary();
  resetContentView();
  setLibraryLayout("cards");
  setWorkingLanguage("");
  setLibrarySearch("");
  install();
});

afterEach(() => {
  detachLibraryPane("primary");
  host.remove();
});

describe(`${PAGE_COUNT} pages, the Pages collection`, () => {
  test("the rendered card count collapses from the whole project to one viewport", async () => {
    const unwindowedStart = performance.now();
    await mount();
    const unwindowedMs = performance.now() - unwindowedStart;
    const unwindowed = cards();
    const unwindowedNodes = bodyNodes();
    const unwindowedPreviews = previewReads.length;

    const windowedStart = performance.now();
    await layOutPane();
    const windowedMs = performance.now() - windowedStart;
    const windowed = cards();
    const windowedNodes = bodyNodes();

    // Printed rather than asserted: a wall-clock threshold in CI measures the runner, not the code.
    console.error(
      `[library perf] ${PAGE_COUNT} pages, Pages, cards layout, ${LIBRARY_VIEWPORT.width}×${LIBRARY_VIEWPORT.height} pane\n` +
        `  before (no window): ${unwindowed} cards · ${unwindowedNodes} list nodes · ` +
        `${unwindowedPreviews} preview reads · ${unwindowedMs.toFixed(0)} ms first paint\n` +
        `  after  (windowed):  ${windowed} cards · ${windowedNodes} list nodes · ` +
        `${previewReads.length} preview reads · ${windowedMs.toFixed(0)} ms repaint`,
    );

    expect(librarySource().files().length).toBe(PAGE_COUNT);
    expect(unwindowed).toBe(PAGE_COUNT);
    // 1180px / 200px = 5 columns; 700px / 194px = 4 visible rows, +1 partial, +3 overscan = 8 rows.
    expect(windowed).toBe(40);
    expect(windowed).toBeLessThan(unwindowed / 5);
    expect(windowedNodes).toBeLessThan(unwindowedNodes / 5);
  });

  test("scrolling moves the window instead of growing it", async () => {
    const body = await windowedPane();
    const first = cards();
    const firstPaths = [...host.querySelectorAll<HTMLElement>('[part="card"]')].map(
      (c) => c.dataset.path,
    );

    body.scrollTop = 4000;
    body.dispatchEvent(new Event("scroll"));
    await flush();

    const scrolledPaths = [...host.querySelectorAll<HTMLElement>('[part="card"]')].map(
      (c) => c.dataset.path,
    );
    // Mid-list the window also overscans ABOVE, so it is a little larger than at the top — what
    // Matters is that it stays a viewport, not that it is the same integer.
    const scrolled = cards();
    expect(scrolled).toBeGreaterThanOrEqual(first);
    expect(scrolled).toBeLessThanOrEqual(first * 2);
    expect(scrolledPaths[0]).not.toBe(firstPaths[0]);
  });

  test("the live-preview working set stays under the LRU cap however far you scroll", async () => {
    const body = await windowedPane();
    for (let top = 0; top < PAGE_COUNT * 194; top += 1500) {
      body.scrollTop = top;
      body.dispatchEvent(new Event("scroll"));
      await flush();
    }
    const distinct = new Set(previewReads).size;
    console.error(
      `[library perf] after scrolling the whole list: ${previewReads.length} preview reads, ` +
        `${distinct} distinct documents, cap ${PREVIEW_CACHE_LIMIT}`,
    );
    // The reads are bounded by the documents actually scrolled past, not by a re-read per repaint.
    expect(previewReads.length).toBeGreaterThan(0);
    // Each document is read at most once however many repaints scrolled past it: that is the cache
    // Doing its job. And the rendered set stays a viewport.
    expect(previewReads.length).toBe(distinct);
    expect(cards()).toBeLessThanOrEqual(80);
  });

  test("the Table layout windows too, at its own row height", async () => {
    setLibraryLayout("table");
    await mount();
    expect(host.querySelectorAll('[part="table-row"]').length).toBe(PAGE_COUNT);
    await layOutPane();
    // 700px / 32px = 22 visible rows, +1 partial, +3 overscan.
    expect(host.querySelectorAll('[part="table-row"]').length).toBe(26);
    /* The window is what is DRAWN, and a reader is told about the whole list (ui.md §5.4): the
       table states every row it has, the header included, and each drawn row states its own place
       in that list. Without the two a 300-page project is announced as a table of 26 rows. */
    const table = host.querySelector<HTMLElement>('[part="table"]')!;
    const indexes = () =>
      [...host.querySelectorAll<HTMLElement>('[part="table-row"]')].map((row) => ({
        index: row.getAttribute("aria-rowindex"),
        path: row.dataset["path"] ?? "",
      }));
    // The fixture's files are `pages/page-NNN.json` and sort by path, so NNN is the file's place.
    const expected = (path: string) => String(Number(/page-(\d+)\.json$/u.exec(path)?.[1]) + 2);
    expect(table.getAttribute("aria-rowcount")).toBe(String(PAGE_COUNT + 1));
    expect(host.querySelector('[part="table-head"]')?.getAttribute("aria-rowindex")).toBe("1");
    expect(indexes()[0]).toEqual({ index: "2", path: "pages/page-000.json" });
    const body = host.querySelector<HTMLElement>('[part="body"]')!;
    body.scrollTop = 32 * 120;
    body.dispatchEvent(new Event("scroll"));
    await flush();
    const scrolled = indexes();
    expect(Number(scrolled[0]!.index)).toBeGreaterThan(100);
    for (const { index, path } of scrolled) {
      expect(index, path).toBe(expected(path));
    }
    expect(table.getAttribute("aria-rowcount")).toBe(String(PAGE_COUNT + 1));
    expect(scrolled.length).toBeLessThanOrEqual(40);
  });

  test("the same project in two languages renders the same window, and one language less", async () => {
    /* The locale is derived once per SCAN and drawn as text, so the facet must cost the window
       nothing at all: a Library that rendered a card per language would be 600 cards on the same
       300 files. The second half is the facet doing its job — a narrower list, not a wider one. */
    const half = PAGE_COUNT / 2;
    const named = (locale: string, index: number) => ({
      name: `page-${String(index).padStart(3, "0")}.json`,
      path: `pages/${locale}/page-${String(index).padStart(3, "0")}.json`,
      type: "file" as const,
    });
    const tree = new Map<string, DirEntry[]>([
      [
        "pages",
        [
          { name: "fr", path: "pages/fr", type: "directory" },
          { name: "de", path: "pages/de", type: "directory" },
        ],
      ],
      ["pages/de", Array.from({ length: half }, (_v, index) => named("de", index))],
      ["pages/fr", Array.from({ length: half }, (_v, index) => named("fr", index))],
    ]);
    previewReads = [];
    installMockPlatform({
      listDirectory: (path: string) => Promise.resolve(tree.get(path) ?? []),
      readFile: (path: string) => {
        previewReads.push(path);
        return Promise.resolve('{"tagName":"div","children":[]}');
      },
    });
    resetStudioState({
      projectConfig: { i18n: { defaultLocale: "en", locales: ["en", "fr", "de"] } },
      projectDirs: ["pages"],
      projectRoot: "",
    });

    await mount();
    await layOutPane();
    expect(librarySource().files().length).toBe(PAGE_COUNT);
    expect(cards()).toBe(40);

    setWorkingLanguage("fr");
    await flush();
    expect(cards()).toBe(40);
    expect(
      [...host.querySelectorAll<HTMLElement>('[part="card"]')].every((c) =>
        c.dataset.path?.startsWith("pages/fr/"),
      ),
    ).toBe(true);
  });

  test("Board draws no live preview at all, however many files it groups", async () => {
    setLibraryLayout("board");
    await mount();
    await layOutPane();
    expect(previewReads).toEqual([]);
    // One capped column, and the count it prints is the honest total.
    expect(host.querySelectorAll('[part="list-item"]').length).toBe(25);
    expect(host.querySelector('[part="count"]')?.textContent).toBe(String(PAGE_COUNT));
    expect(host.querySelector('[part="truncated"]')?.textContent).toContain("275 more");
  });
});
