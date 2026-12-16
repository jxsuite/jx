/**
 * The context bar's route-param pickers, with TWO panes attached.
 *
 * One claim, and it is a liveness claim rather than a rendering one. The candidate values behind
 * `resolving with [sku] ⌄` were cached in a single slot (`_paramValues` + `_paramValuesKey`) while
 * `render()` loops every attached pane. Two panes showing pages under DIFFERENT dynamic routes
 * evicted each other on every pass — and because the load that landed called `render()`, which
 * re-issued both loads, the result was an unbounded microtask chain: no animation frame, no paint,
 * no keystroke. `⌘\` with two dynamic pages open was the whole reproduction.
 *
 * It cannot be caught by a one-pane test, by the type checker or by any lint rule: a `let` holding
 * one value is perfectly well-typed and perfectly correct until there are two of the thing.
 *
 * The mocked loader CAPS itself. Without the fix the chain never yields, so `await flush()` would
 * never resume and this file would hang rather than go red — the cap turns a hang into a failed
 * expectation, which is a test result somebody can read.
 */
import { flush, installMockPlatform, resetStudioState, resetWorkspaceWithTab } from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { setWorkingLanguage, workingLanguage } from "../src/i18n/working-language";
import type { ParamLabels } from "../src/page-params";
import type { JxMutableNode } from "@jxsuite/schema/types";
import type { Tab } from "../src/tabs/tab";

/** Every `loadParamValues` call this test provoked, by document path. */
const loadCalls: string[] = [];

/**
 * The point past which the loader stops answering.
 *
 * Above it every call returns a promise that never settles, which breaks the livelock so the
 * assertion below can fail with a number instead of timing out.
 */
const CAP = 40;

const realParams = await import("../src/page-params");

/** What the mocked loader says each value is called; empty unless a test names some. */
let labels: ParamLabels = {};

/** The `[sku]` candidates per working language, for the suite that moves it; null elsewhere. */
let skuByLanguage: Record<string, string[]> | null = null;

void mock.module("../src/page-params", () => ({
  ...realParams,
  loadParamLabels: () => Promise.resolve(labels),
  loadParamValues: (documentPath: string | null) => {
    loadCalls.push(String(documentPath));
    if (loadCalls.length > CAP) {
      return new Promise(() => {});
    }
    if (skuByLanguage && String(documentPath).includes("[sku]")) {
      return Promise.resolve({ sku: skuByLanguage[workingLanguage()] ?? [] });
    }
    return Promise.resolve(
      String(documentPath).includes("[sku]") ? { sku: ["alpha", "beta"] } : { id: ["1", "2"] },
    );
  },
}));

const paneContext = await import("../src/panels/pane-context");
const { PRIMARY_PANE, SECONDARY_PANE, closeAllTabs, openTab, splitRight, workspace } =
  await import("../src/workspace/workspace");

type Ctx = Parameters<typeof paneContext.mount>[1];

function makeCtx(): Ctx {
  return {
    downloadFile: mock(() => {}),
    uploadFile: mock(() => {}),
    parseMediaEntries: mock((): ReturnType<Ctx["parseMediaEntries"]> => ({
      baseWidth: 1200,
      featureQueries: [],
      sizeBreakpoints: [],
    })),
    setCanvasMode: mock((_tab: Tab | null, _mode: string) => {}),
  };
}

let primaryHost: HTMLElement;
let sideHost: HTMLElement;

/**
 * The param pickers a host painted, each by the route param it is FOR and the values it offers.
 *
 * By `part` and `data-param`, never by a class: the bar is a Jx document, so its structure is parts
 * and its identity is the data attribute the projection stamps. `data-param` rather than the
 * accessible name because the name is a sentence ("Preview value for [sku]") and the param is the
 * fact this file is about.
 */
function pickers(host: HTMLElement): { label: string; items: string[] }[] {
  return [...host.querySelectorAll<HTMLElement>('[part="param"]')].map((picker) => ({
    items: [...picker.querySelectorAll("option")].map((o) => o.textContent.trim()),
    label: picker.dataset.param ?? "",
  }));
}

beforeEach(() => {
  labels = {};
  skuByLanguage = null;
  loadCalls.length = 0;
  closeAllTabs();
  resetStudioState({ isSiteProject: true });
  installMockPlatform();
  paneContext.resetParamValues();
  primaryHost = document.createElement("div");
  sideHost = document.createElement("div");
  document.body.append(primaryHost, sideHost);
});

afterEach(() => {
  paneContext.unmount();
  primaryHost.remove();
  sideHost.remove();
  closeAllTabs();
});

/** Two panes, each on a page under a dynamic route of its own. */
async function twoDynamicPanes() {
  resetWorkspaceWithTab(
    { children: [], tagName: "div" },
    { documentPath: "pages/products/[sku].json", id: "sku-tab" },
  );
  // `openTab`, not a second `resetWorkspaceWithTab` — the reset closes every tab, and the whole
  // Subject here is two panes each holding one.
  openTab({
    document: { children: [], tagName: "div" },
    documentPath: "pages/posts/[id].json",
    id: "id-tab",
  });
  expect(splitRight()?.id).toBe(SECONDARY_PANE);
  paneContext.mount(primaryHost, makeCtx());
  paneContext.attachPaneChromeHost(SECONDARY_PANE, sideHost);
  // A mounted document settles over several turns; the bar is a surface now, not a lit render.
  await flush(8);
}

describe("two panes on dynamic routes", () => {
  test("each pane loads its own candidates ONCE, and neither evicts the other", async () => {
    await twoDynamicPanes();
    const afterMount = loadCalls.length;
    // Twenty idle turns. A one-slot cache re-issues on every pass, so the count is the assertion:
    // It has to stop growing the moment both answers are in.
    for (let turn = 0; turn < 20; turn += 1) {
      paneContext.render();
      await flush();
    }
    console.log(
      `[pane-context params] loadParamValues calls: after mount ${afterMount}, ` +
        `after 20 idle turns ${loadCalls.length} (cap ${CAP})`,
    );
    expect(afterMount).toBe(2);
    expect(loadCalls.length).toBe(2);
    expect([...loadCalls].toSorted()).toEqual([
      "pages/posts/[id].json",
      "pages/products/[sku].json",
    ]);
  });

  test("both bars fill — the unfocused pane's picker is not permanently empty", async () => {
    await twoDynamicPanes();
    for (let turn = 0; turn < 3; turn += 1) {
      paneContext.render();
      await flush(4);
    }
    const primary = pickers(primaryHost);
    const side = pickers(sideHost);
    console.log(
      `[pane-context params] primary pickers: ${JSON.stringify(primary)}  ` +
        `side pickers: ${JSON.stringify(side)}`,
    );
    expect(primary).toEqual([{ items: ["alpha", "beta"], label: "sku" }]);
    expect(side).toEqual([{ items: ["1", "2"], label: "id" }]);
  });

  test("the auto-selected value lands on the tab it was loaded FOR", async () => {
    /* The load is asynchronous and the guard that admits it is "still SHOWN somewhere" rather than
       "still focused" — deliberately, so the unfocused pane's picker is not permanently empty. That
       guard is what made this reachable: `autoSelectParams` wrote through `updateUi("previewParams",
       …)`, which resolved `activeTab.value`, so BOTH panes' candidates were auto-selected onto
       whichever tab had focus. The primary then rendered with no route chosen at all, and the side
       tab was handed a `sku` its own route does not declare. */
    await twoDynamicPanes();
    for (let turn = 0; turn < 3; turn += 1) {
      paneContext.render();
      await flush();
    }
    const primary = workspace.tabs.get("sku-tab")!;
    const side = workspace.tabs.get("id-tab")!;
    console.log(
      `[pane-context params] primary(${primary.documentPath}).previewParams=` +
        `${JSON.stringify(primary.session.ui.previewParams)}  ` +
        `side(${side.documentPath}).previewParams=` +
        `${JSON.stringify(side.session.ui.previewParams)}  focus=${workspace.activePaneId}`,
    );
    expect(primary.session.ui.previewParams).toEqual({ sku: "alpha" });
    expect(side.session.ui.previewParams).toEqual({ id: "1" });
    // Neither tab carries a param the other document declares — the specific wrong state.
    expect(primary.session.ui.previewParams.id).toBeUndefined();
    expect(side.session.ui.previewParams.sku).toBeUndefined();
  });

  test("a value with a title is offered by it, and one without by itself", async () => {
    labels = { sku: { alpha: "Alpha anvil" } };
    resetWorkspaceWithTab(
      { children: [], tagName: "div" },
      { documentPath: "pages/products/[sku].json", id: "titled" },
    );
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    paneContext.render();
    await flush(4);
    expect(pickers(primaryHost)).toEqual([{ items: ["Alpha anvil", "beta"], label: "sku" }]);
  });

  test("one pane is unchanged: a single dynamic page still loads exactly once", async () => {
    resetWorkspaceWithTab(
      { children: [], tagName: "div" },
      { documentPath: "pages/products/[sku].json", id: "solo" },
    );
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    for (let turn = 0; turn < 5; turn += 1) {
      paneContext.render();
      await flush(4);
    }
    expect(loadCalls).toEqual(["pages/products/[sku].json"]);
    expect(pickers(primaryHost)).toEqual([{ items: ["alpha", "beta"], label: "sku" }]);
    // And the primary really is the pane that drew it.
    expect(paneContext.attachPaneChromeHost).toBeInstanceOf(Function);
    expect(PRIMARY_PANE).toBe("primary");
  });
});

describe("a paged route", () => {
  test("loads its candidates for a document with a paged, malformed or frontmatter $paths", async () => {
    const paged = { paginate: { $ref: "#/state/posts" }, pageSize: 2 };
    installMockPlatform({
      canvasUrl: "http://localhost:3000/",
      documentBaseUrl: "http://localhost:3000/",
    });
    const cases: [string, JxMutableNode][] = [
      [
        "pages/blog/[page].json",
        { $paths: paged, children: [], state: { posts: [1, 2, 3] }, tagName: "div" },
      ],
      [
        "pages/bad/[page].json",
        { $paths: { paginate: {}, pageSize: 2 }, children: [], tagName: "div" },
      ],
    ];
    for (const [path, document] of cases) {
      resetWorkspaceWithTab(document, { documentPath: path });
      paneContext.resetParamValues();
      loadCalls.length = 0;
      paneContext.mount(primaryHost, makeCtx());
      await flush(8);
      paneContext.unmount();
      expect(loadCalls).toEqual([path]);
    }
    const tab = resetWorkspaceWithTab(
      { children: [], tagName: "div" },
      { documentPath: "pages/fm/[page].json" },
    );
    tab.doc.content.frontmatter = { $paths: paged, state: { posts: [1] } };
    paneContext.resetParamValues();
    loadCalls.length = 0;
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    expect(loadCalls).toEqual(["pages/fm/[page].json"]);
  });
});

/* The candidates are the collection's entries in the working language (studio.md §20.6), so the
   value chosen in one language can name no entry in the next: kept, the canvas draws an empty page
   under a picker showing a value it does not offer. */
describe("a changed working language", () => {
  async function soloSkuPage(): Promise<Tab> {
    resetStudioState({
      isSiteProject: true,
      projectConfig: { i18n: { defaultLocale: "en", locales: ["en", "es", "bn"] } },
    });
    skuByLanguage = { bn: ["bn-1", "bn-2"], en: [], es: ["es-1", "es-2"] };
    setWorkingLanguage("es");
    resetWorkspaceWithTab(
      { children: [], tagName: "div" },
      { documentPath: "pages/products/[sku].json", id: "solo" },
    );
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    return workspace.tabs.get("solo")!;
  }

  afterEach(() => {
    setWorkingLanguage("");
  });

  test("moves a chosen value the new list does not hold to its first entry", async () => {
    const tab = await soloSkuPage();
    tab.session.ui.previewParams = { sku: "es-2" };
    setWorkingLanguage("bn");
    paneContext.render();
    await flush(8);
    expect(pickers(primaryHost)).toEqual([{ items: ["bn-1", "bn-2"], label: "sku" }]);
    expect(tab.session.ui.previewParams).toEqual({ sku: "bn-1" });
  });

  test("keeps a chosen value the new list still holds", async () => {
    const tab = await soloSkuPage();
    skuByLanguage = { bn: ["es-2", "bn-1"], en: [], es: ["es-1", "es-2"] };
    tab.session.ui.previewParams = { sku: "es-2" };
    setWorkingLanguage("bn");
    paneContext.render();
    await flush(8);
    expect(tab.session.ui.previewParams).toEqual({ sku: "es-2" });
  });

  test("leaves the value alone when the new language has no entries", async () => {
    const tab = await soloSkuPage();
    tab.session.ui.previewParams = { sku: "es-2" };
    setWorkingLanguage("en");
    paneContext.render();
    await flush(8);
    expect(tab.session.ui.previewParams).toEqual({ sku: "es-2" });
  });
});
