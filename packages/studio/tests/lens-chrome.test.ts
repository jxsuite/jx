/**
 * What a LENS pane's chrome says, and what it deliberately does not offer.
 *
 * Presence and identity only. Every geometric claim about this surface — that the `⟲` trigger fits
 * the bar's leading slot at the splitter's 320px floor without pushing the three axes into a second
 * row, that the one-chip strip does not collapse to zero height, that the preset popover's
 * `bottom-end` placement does not open off the left edge in the primary pane, that the breakpoint
 * lens's artboard is fitted to its own pane — is a LAYOUT claim, and happy-dom does no layout:
 * every rect here is zero. Those belong to `packages/studio:verify` plus a screenshot, and are
 * named here rather than asserted, because an assertion that cannot fail is worse than no test at
 * all. Two CSS grid bugs shipped green through 8000 tests last round and were found by opening a
 * picture.
 *
 * What CAN fail here is the set of controls: a lens must not offer the two axes that WRITE
 * (`ctx.setCanvasMode(tab, …)` on a tab the pane beside it owns), must not draw the writing banner
 * (its door belongs to the pane that owns the entry), and must draw a derivation chip where an
 * ordinary pane draws tab chips. (Zoom, the one view fact a lens owns, is the status bar's field
 * now, `statusbar-zoom.test.ts`.)
 */
import { flush, installMockPlatform, resetStudioState, resetWorkspaceWithTab } from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { documents } from "@jxsuite/ui/documents";
import { REFUSAL, publishRefusing } from "./refusing-registry";
import { problems, resetNotifications } from "../src/services/notify";
import type { Tab } from "../src/tabs/tab";

const paneContext = await import("../src/panels/pane-context");
const tabStrip = await import("../src/panels/tab-strip");
const { jumpSegments } = await import("../src/panels/jump-bar");
const {
  PRIMARY_PANE,
  SECONDARY_PANE,
  closeAllTabs,
  focusPane,
  openTab,
  paneById,
  splitRight,
  workspace,
} = await import("../src/workspace/workspace");
const { setPaneDerivation, applyDerivation, derivationOfPane, noopDerivationDeps } =
  await import("../src/workspace/pane-derive");
const { createCommandRegistry } = await import("../src/commands/registry");
const { makeContext } = await import("../src/commands/context");
const { activeRegistry, setActiveRegistry } = await import("../src/commands/active-registry");
const { derivationCommands } = await import("../src/workspace/pane-derive");
const { paneCommands } = await import("../src/workspace/workspace");
const { collabState } = await import("../src/collab/collab-state");
const { activateTab, moveTabToPane } = await import("../src/workspace/workspace");
const { shell } = await import("../src/shell");

type Ctx = Parameters<typeof paneContext.mount>[1];

/** The bar's dependencies, each a mock so a test can count what the bar asked of it. */
function makeCtx() {
  return {
    downloadFile: mock(() => {}),
    uploadFile: mock(() => {}),
    parseMediaEntries: mock((): ReturnType<Ctx["parseMediaEntries"]> => ({
      baseWidth: 1200,
      featureQueries: [],
      sizeBreakpoints: [],
    })),
    setCanvasMode: mock((tab: Tab | null, mode: string) => {
      if (tab) {
        tab.session.ui.canvasMode = mode;
      }
    }),
  } satisfies Ctx;
}

/** The first HTML element under `scope` matching `selector`, or a failure naming the selector. */
function required(scope: ParentNode, selector: string): HTMLElement {
  const found = scope.querySelector(selector);
  if (!(found instanceof HTMLElement)) {
    throw new TypeError(`nothing matches ${selector}`);
  }
  return found;
}

let primaryHost: HTMLElement;
let sideHost: HTMLElement;
let stripHost: HTMLElement;

/**
 * A dependency set whose `openFileInPane` really moves a tab, for the tests that drive the command.
 *
 * `noopDerivationDeps()` is the right default here — most of this file asks what the chrome DRAWS —
 * but the strip's bookkeeping is about a pane losing a tab and getting it back, so the opener has
 * to be the shape `files/files.ts` has: reveal an already-open document rather than re-read it.
 */
function openingDeps() {
  return {
    fileExists: () => Promise.resolve(true),
    loadDiff: () => Promise.resolve(null),
    openFileInPane: (paneId: string, path: string) => {
      const existing = [...workspace.tabs.values()].find((tab) => tab.documentPath === path);
      if (existing) {
        moveTabToPane(existing.id, paneId);
        activateTab(existing.id, { focus: false });
      }
    },
  };
}

/** The primary holding a page, the secondary a Code lens on it. */
function lensGrid(): Tab {
  const page = resetWorkspaceWithTab(
    { children: [{ tagName: "p", textContent: "Hi" }], tagName: "div", title: "Home" },
    { documentPath: "pages/index.json", id: "pages/index.json" },
  );
  page.capabilities.modes = ["edit", "design", "source"];
  openTab({ document: { tagName: "div" }, documentPath: "scratch.json", id: "scratch.json" });
  expect(splitRight()?.id).toBe(SECONDARY_PANE);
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
  applyDerivation(SECONDARY_PANE, noopDerivationDeps());
  return page;
}

/**
 * Two ORDINARY panes: the primary on a page, the secondary on a scratch document.
 *
 * The grid the preset menu is normally opened in, and the one {@link lensGrid} cannot stand in for —
 * a lens draws no ⟲ trigger, so a question about what the menu DOES has to be asked of a pane that
 * has one.
 */
function twoPaneGrid(): Tab {
  const page = resetWorkspaceWithTab(
    { children: [{ tagName: "p", textContent: "Hi" }], tagName: "div", title: "Home" },
    { documentPath: "pages/index.json", id: "pages/index.json" },
  );
  page.capabilities.modes = ["edit", "design", "source"];
  openTab({ document: { tagName: "div" }, documentPath: "scratch.json", id: "scratch.json" });
  expect(splitRight()?.id).toBe(SECONDARY_PANE);
  focusPane(PRIMARY_PANE);
  return page;
}

function axesOf(host: HTMLElement): string[] {
  return [...host.querySelectorAll('[part="axis-label"]')].map((el) => el.textContent.trim());
}

/**
 * The pane chrome is a Jx DOCUMENT now, so everything below reads it by `part`.
 *
 * The classes these helpers used to name (`.pc-axis-label`, `.pane-zoom`, `.pc-derive-trigger`) are
 * gone with the lit template: a surface document styles through `part` and carries no class at all,
 * so a query naming one would be asserting a stylesheet that no longer applies to it.
 */
function chromePart(host: HTMLElement, name: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[part="${name}"]`);
}

beforeEach(() => {
  closeAllTabs();
  resetStudioState();
  installMockPlatform();
  const registry = createCommandRegistry({
    getContext: () => makeContext({ document: { open: workspace.tabs.size > 0 } }),
  });
  registry.registerAll([
    ...paneCommands({ openFile: () => {}, openFileInPane: () => {} }),
    ...derivationCommands(noopDerivationDeps()),
  ]);
  setActiveRegistry(registry);
  primaryHost = document.createElement("div");
  sideHost = document.createElement("div");
  stripHost = document.createElement("div");
  document.body.append(primaryHost, sideHost, stripHost);
});

afterEach(() => {
  paneContext.dismissPresetMenu();
  paneContext.unmount();
  tabStrip.unmount();
  setActiveRegistry(null);
  primaryHost.remove();
  sideHost.remove();
  stripHost.remove();
  for (const host of document.querySelectorAll('[data-jx-region$="/tabs"]')) {
    host.remove();
  }
  closeAllTabs();
});

describe("the context bar in a lens pane", () => {
  test("offers Context only — the two axes that WRITE the source tab are gone", async () => {
    lensGrid();
    paneContext.mount(primaryHost, makeCtx());
    paneContext.attachPaneChromeHost(SECONDARY_PANE, sideHost);
    paneContext.render();
    await flush(8);

    // The pane that owns the document keeps all three.
    expect(axesOf(primaryHost)).toEqual(["Editor", "View", "Context"]);
    /* The lens keeps only the read-only summary. Editor kind and Canvas view both land in
       `ctx.setCanvasMode(tab, …)`, and that tab belongs to the pane beside this one — a control
       here would flip the document the author is editing. */
    expect(axesOf(sideHost)).toEqual(["Context"]);
    expect(chromePart(sideHost, "bar")).not.toBeNull();
  });

  test("draws no zoom pod: zoom is the status bar's field, which reads the lens's own scale", async () => {
    lensGrid();
    const derived = derivationOfPane(SECONDARY_PANE)!;
    Object.assign(derived, { media: null, mode: "design", preset: "breakpoint", zoom: 0.4 });
    paneContext.attachPaneChromeHost(SECONDARY_PANE, sideHost);
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    expect(chromePart(sideHost, "pod")).toBeNull();
    expect(chromePart(sideHost, "zoom-label")).toBeNull();
  });

  /* FINDING 10b. The trigger WAS drawn in a lens, and a test locked it in. From there every
     projection row is permanently disabled — a derived pane cannot derive again — the breakpoint
     rows are suppressed outright, and Pin is refused for a projection; the one live row is
     Unsplit, which the derivation chip's ✕ in this pane's own strip already runs. A control that
     can do nothing from where it is drawn is the class this phase has deleted three times.
     Both halves of this test fail against the old template: the lens grew a trigger, and the
     spacer that positions the axes was where the trigger used to live. */
  test("the ⟲ trigger is drawn where it can do something — and a lens is not that place", async () => {
    lensGrid();
    paneContext.attachPaneChromeHost(SECONDARY_PANE, sideHost);
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    expect(primaryHost.querySelectorAll('[part="preset"]')).toHaveLength(1);
    // Counted rather than compared to `null`, for the same reason as the chip assertion in
    // `properties-panel.test.ts`: a happy-dom element in a failure message drags its whole `window`
    // Into the output.
    expect(sideHost.querySelectorAll('[part="preset"]')).toHaveLength(0);
    // The SPACER stays — it is what pushes the axes right, and dropping it with the trigger would
    // Move the one control a lens does draw.
    expect(chromePart(sideHost, "spacer")).not.toBeNull();
  });

  /* FINDING 10a. `renderingSummaryTpl` called `ctx.parseMediaEntries(getEffectiveMedia(...))` and
     threw the result away through `void sizeBreakpoints` — a parse of the document's whole `$media`
     map on every lens-bar render, for a value nothing read. */
  test("the lens's Context summary parses no media map to print one name", async () => {
    lensGrid();
    const ctx = makeCtx();
    const parses = ctx.parseMediaEntries;
    paneContext.attachPaneChromeHost(SECONDARY_PANE, sideHost);
    paneContext.mount(primaryHost, ctx);
    await flush(8);

    /* Only the LENS draws for this pass. The pane that owns the tab parses legitimately — its
       rendering-context control offers every breakpoint — so the count has to be attributed, not
       totalled. */
    paneContext.attachPaneChromeHost(PRIMARY_PANE, null);
    parses.mockClear();
    paneContext.render();

    expect(chromePart(sideHost, "static")?.textContent.trim()).toBe("Base");
    expect(parses.mock.calls).toEqual([]);
  });

  /* FINDING 6. The summary read `tab.session.ui.activeMedia` — the SOURCE tab's field, because a
     lens shares its tab — so the one axis a breakpoint lens is named after named the breakpoint of
     the pane beside it: the stage drew the Tablet artboard and the line under it said "Base".
     `activeMediaOfPane(paneId)` exists for exactly this question and was called nowhere here.

     The docstring above this template says a lens drawn under different params "would be lying
     about what it is a lens of". This was the lie. */
  test("the Context summary names the LENS's breakpoint, not the shared tab's", async () => {
    const page = lensGrid();
    // The pane that owns the tab is looking at the wide artboard.
    page.session.ui.activeMedia = "wide";
    Object.assign(derivationOfPane(SECONDARY_PANE)!, {
      media: "tablet",
      mode: "design",
      preset: "breakpoint",
    });
    paneContext.attachPaneChromeHost(SECONDARY_PANE, sideHost);
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);

    expect(chromePart(sideHost, "static")?.textContent.trim()).toBe("Tablet");

    // …and a BASE lens says Base, though the tab it shares is still on `wide`. `null` is the
    // Lens's answer, not a missing one.
    Object.assign(derivationOfPane(SECONDARY_PANE)!, { media: null });
    paneContext.render();
    await flush();
    expect(chromePart(sideHost, "static")?.textContent.trim()).toBe("Base");
  });
});

describe("the preset menu's rows", () => {
  test("every row is a COMMAND with its arguments — there is no `pane.showDerivePresets`", () => {
    lensGrid();
    const rows = paneContext.paneMenuRows(PRIMARY_PANE);
    expect(rows.map((row) => row.command)).toEqual([
      "pane.derive",
      "pane.derive",
      "pane.derive",
      "pane.derive",
      "pane.derive", // "Same page at Base" — one row per declared breakpoint
      "pane.unsplit",
      "pane.pin",
      "pane.splitRight",
    ]);
    expect(rows[0]).toMatchObject({ args: { preset: "code" }, label: "Code" });
    expect(rows[1]).toMatchObject({ args: { preset: "layout" } });
    /* The BASE breakpoint row omits `media` entirely rather than passing `""`. `optionalStringArg`
       refuses an empty string on purpose, so a row that said `media: ""` threw
       `expected a non-empty string, got ""` the moment anyone clicked it — which is exactly what it
       did, in a browser, after 8000 green unit tests. */
    const base = rows.find((row) => row.label === "Same page at Base")!;
    expect(base.args).toEqual({ preset: "breakpoint" });
  });

  test("the first exit row carries a divider and no derive row does", () => {
    lensGrid();
    const rows = paneContext.paneMenuRows(PRIMARY_PANE);
    const exits = rows.filter((row) => row.command !== "pane.derive");
    expect(
      rows.filter((row) => row.command === "pane.derive").some((row) => row.dividerAbove),
    ).toBe(false);
    expect(exits.map((row) => row.dividerAbove)).toEqual([true, false, false]);
  });

  test("Split Right is offered in the primary pane only, with its chord", () => {
    twoPaneGrid();
    const registry = createCommandRegistry({
      getContext: () => makeContext({ document: { open: true } }),
      mac: true,
    });
    registry.registerAll([
      ...paneCommands({ openFile: () => {}, openFileInPane: () => {} }),
      ...derivationCommands(noopDerivationDeps()),
    ]);
    setActiveRegistry(registry);
    const split = (paneId: string) =>
      paneContext.paneMenuRows(paneId).filter((row) => row.command === "pane.splitRight");
    expect(split(PRIMARY_PANE)).toMatchObject([{ chord: "⌘\\", disabled: null }]);
    expect(split(SECONDARY_PANE)).toEqual([]);
    lensGrid();
    expect(split(SECONDARY_PANE)).toEqual([]);
  });

  test("Split Right says why when the primary pane holds no document", () => {
    resetWorkspaceWithTab({ tagName: "div" }, { documentPath: "a.json", id: "a.json" });
    workspace.tabs.clear();
    const pane = paneById(PRIMARY_PANE)!;
    pane.activeTabId = null;
    const split = paneContext
      .paneMenuRows(PRIMARY_PANE)
      .find((row) => row.command === "pane.splitRight");
    expect(split?.disabled).toBe("an open document");
  });

  test("with no registry the menu has no rows", () => {
    twoPaneGrid();
    setActiveRegistry(null);
    expect(paneContext.paneMenuRows(PRIMARY_PANE)).toEqual([]);
  });

  test("a context/pane record with no paneRows draws nothing", () => {
    twoPaneGrid();
    activeRegistry()!.register({
      id: "pane.fixture",
      title: "Fixture",
      category: "View",
      level: "document",
      menus: ["context/pane"],
      run: () => {},
    });
    expect(paneContext.paneMenuRows(PRIMARY_PANE).map((row) => row.command)).not.toContain(
      "pane.fixture",
    );
  });

  test("a row that cannot run carries the sentence saying why, not a hidden row", () => {
    const page = lensGrid();
    page.session.ui.canvasMode = "source";
    const code = paneContext.paneMenuRows(PRIMARY_PANE).find((row) => row.label === "Code")!;
    expect(code.disabled).toBe("a source pane that is not already showing Code");
    // …and Pin is refused for a lens with the sentence §18.4 is wrong about.
    const pin = paneContext.paneMenuRows(PRIMARY_PANE).find((row) => row.command === "pane.pin")!;
    expect(pin.disabled).toContain("project the document already open beside them");
  });

  /* FINDING 5. `paneMenuRows(paneId)` asked `registry.disabledReason("pane.derive")`, and a registry
     resolves its context from the FOCUS — so the same pane's rows changed answer depending on where
     the author had last clicked. The audit's probe:

       rows(SECONDARY) with SECONDARY focused: null (enabled)
       rows(SECONDARY) with the LENS focused:  "an open document in a pane that is not itself
                                               derived"

     Same pane, same question, two answers. The pair below fails against that spelling: the first
     because the PRIMARY's rows were disabled while the lens held the keyboard, the second because
     the SECONDARY's were enabled while the primary did. */
  test("a pane's rows are the same wherever the keyboard is — the menu is not a focus read", () => {
    lensGrid();
    const reasonsFor = (paneId: string) =>
      paneContext
        .paneMenuRows(paneId)
        .filter((row) => row.command === "pane.derive")
        .map((row) => row.disabled);

    focusPane(PRIMARY_PANE);
    const primaryFocused = { lens: reasonsFor(SECONDARY_PANE), page: reasonsFor(PRIMARY_PANE) };
    focusPane(SECONDARY_PANE);
    const lensFocused = { lens: reasonsFor(SECONDARY_PANE), page: reasonsFor(PRIMARY_PANE) };

    expect(lensFocused).toEqual(primaryFocused);
    /* …and the answers are the right ones. The page's Code row can run; every one of the lens's
       rows carries the derived sentence, whichever preset it is, because a derived pane cannot
       derive again. (The page's Layout and Diff rows carry their OWN per-preset refusals — that is
       `presetRefusal`, and it was never the focus-dependent half.) */
    expect(primaryFocused.page[0]).toBeNull();
    expect(
      primaryFocused.lens.every(
        (reason) => reason === "an open document in a pane that is not itself derived",
      ),
    ).toBe(true);
  });

  /* A derived pane's menu lists NO breakpoint rows. Every projection row it does list is disabled
     — a derived pane cannot derive again — and the breakpoint rows are suppressed outright rather
     than repeated once per declared size, because "one disabled row per breakpoint" is a menu that
     grows with the document and can never run a single entry.
     The focus test below cannot see this: it compares the two focus states with each other, and a
     menu that grew rows would grow the same rows in both. */
  test("a derived pane is offered no breakpoint rows at all", () => {
    const page = lensGrid();
    page.doc.document.$media = { "--": "400px", tablet: "(min-width: 768px)" };
    const labels = (paneId: string) => paneContext.paneMenuRows(paneId).map((row) => row.label);

    // The pane that owns the document gets one row per declared size, plus base.
    expect(labels(PRIMARY_PANE).filter((l) => l.startsWith("Same page at"))).toEqual([
      "Same page at Base",
      "Same page at Tablet",
    ]);
    expect(labels(SECONDARY_PANE).filter((l) => l.startsWith("Same page at"))).toEqual([]);
  });

  /* FINDING 7, the refusal half. "Layout" was offered on a page with no layout and produced a pane
     with a derivation, no tabs and nothing drawn anywhere. */
  /* THE BREAKPOINT ROWS HAVE THEIR OWN REFUSAL, and they are built in a second loop that could
     drop it while every projection row above kept theirs. {@link MODE_FOR_PRESET} exists for
     exactly this row — over the configuration document the menu offered "Same page at Base",
     whose stage can only draw an empty artboard — and `presetRefusal`'s half of that is covered by
     `pane-derive.test.ts`. What was not covered is the WIRING: `deriveReason ?? presetRefusal(…)`
     in the breakpoint loop, whose left side is `null` for an ordinary pane, so dropping the right
     side puts a live row over a document that cannot draw it. */
  test("a breakpoint row carries the refusal for the size it names", () => {
    const page = twoPaneGrid();
    page.capabilities.modes = ["stylebook", "source"];
    const breakpoints = paneContext
      .paneMenuRows(PRIMARY_PANE)
      .filter((row) => row.args["preset"] === "breakpoint");

    expect(breakpoints.length).toBeGreaterThan(0);
    for (const row of breakpoints) {
      expect(row.disabled).toBe("a document with a Design view — this one declares none");
    }

    // …and a document that declares Design gets them live, so the row is not simply always dead.
    page.capabilities.modes = ["edit", "design", "source"];
    expect(
      paneContext
        .paneMenuRows(PRIMARY_PANE)
        .filter((row) => row.args["preset"] === "breakpoint")
        .every((row) => row.disabled === null),
    ).toBe(true);
  });

  /* "Same page in ⟨language⟩" — one row per locale the PROJECT declares, which is the axis that
     makes these rows different from every other one in this menu: the breakpoints come from the
     document and the locales come from `project.json`, so a monolingual project has no rows here
     at all rather than a disabled one. The label is the AUTONYM, because a menu that says "French"
     is unreadable to precisely the person it exists for. */
  test("a locale row per declared locale, labelled in that language, carrying its tag", () => {
    twoPaneGrid();
    const localeRows = () =>
      paneContext.paneMenuRows(PRIMARY_PANE).filter((row) => row.args["preset"] === "locale");

    // A project with no `i18n` block: the menu is the menu it has always been.
    expect(localeRows()).toEqual([]);

    resetStudioState({
      projectConfig: { i18n: { defaultLocale: "en", locales: ["en", "fr", "ar"] } },
    });
    expect(localeRows().map((row) => row.label)).toEqual([
      "Same page in English",
      "Same page in français",
      "Same page in العربية",
    ]);
    /* Every row names a real tag. Unlike the base BREAKPOINT row there is no omit-the-argument
       case — the default locale is a tag like any other, and `translationPathFor` is what knows
       its file is the unprefixed one. */
    expect(localeRows().map((row) => row.args)).toEqual([
      { locale: "en", preset: "locale" },
      { locale: "fr", preset: "locale" },
      { locale: "ar", preset: "locale" },
    ]);
    expect(localeRows().every((row) => row.disabled === null)).toBe(true);
  });

  /* THE LOCALE ROW CARRIES ITS OWN REFUSAL, in the second loop that could drop it while every
     projection row above kept theirs. Its left side (`deriveReason`) is null for an ordinary pane,
     so dropping the right side puts a live row over a project that has one language and over a
     document that has never been saved — and choosing either throws a `RangeError` out of a click
     handler. */
  test("a locale row states why it cannot run", () => {
    const page = twoPaneGrid();
    resetStudioState({ projectConfig: { i18n: { defaultLocale: "en", locales: ["en"] } } });
    const localeRows = () =>
      paneContext.paneMenuRows(PRIMARY_PANE).filter((row) => row.args["preset"] === "locale");

    expect(localeRows()).toHaveLength(1);
    expect(localeRows()[0]?.disabled).toBe(
      "a project that declares more than one locale — see Project Settings › Locales",
    );

    // …and a second language makes the rows live, so the refusal is not simply always there.
    resetStudioState({ projectConfig: { i18n: { defaultLocale: "en", locales: ["en", "fr"] } } });
    expect(localeRows().every((row) => row.disabled === null)).toBe(true);

    // An unsaved document has nowhere for a sibling to be, and the row says that instead.
    page.documentPath = null;
    expect(localeRows().every((row) => row.disabled === "a document that has been saved")).toBe(
      true,
    );
  });

  /* A derived pane lists NO locale rows, for the breakpoint rows' reason: every one of them would
     be disabled with the same sentence, and a menu that grows one dead row per language the
     project speaks is a menu that grows to say nothing. */
  test("a derived pane is offered no locale rows at all", () => {
    lensGrid();
    resetStudioState({ projectConfig: { i18n: { defaultLocale: "en", locales: ["en", "fr"] } } });
    const localeLabels = (paneId: string) =>
      paneContext
        .paneMenuRows(paneId)
        .map((row) => row.label)
        .filter((label) => label.startsWith("Same page in"));

    expect(localeLabels(PRIMARY_PANE)).toEqual(["Same page in English", "Same page in français"]);
    expect(localeLabels(SECONDARY_PANE)).toEqual([]);
  });

  /* THE OTHER EXIT'S REASON. `pane.unsplit`'s enablement is a fact about the GRID rather than about
     a pane, so the menu computes it here instead of asking the registry — and a row that computes
     its own answer can compute `null` unconditionally, which is a live "Close Side Pane" on a grid
     with no side pane. The sentence is the command record's own `requires`, so the tooltip and the
     palette agree. */
  test("Close Side Pane states why it cannot run on a one-pane grid", () => {
    resetWorkspaceWithTab(
      { children: [{ tagName: "p" }], tagName: "div" },
      { documentPath: "pages/index.json", id: "pages/index.json" },
    );
    const unsplit = () =>
      paneContext.paneMenuRows(PRIMARY_PANE).find((row) => row.command === "pane.unsplit")!;
    expect(workspace.panes).toHaveLength(1);
    expect(unsplit().disabled).toBe("a second pane");

    openTab({ document: { tagName: "div" }, documentPath: "scratch.json", id: "scratch.json" });
    expect(splitRight()?.id).toBe(SECONDARY_PANE);
    expect(unsplit().disabled).toBeNull();
  });

  test("Layout is refused up front on a page that declares none, with the sentence saying so", () => {
    const page = lensGrid();
    const layoutRow = () =>
      paneContext.paneMenuRows(PRIMARY_PANE).find((r) => r.label === "Layout")!;
    expect(layoutRow().disabled).toBe("a page with a layout — this one declares none");
    page.doc.document.$layout = "layouts/base.json";
    expect(layoutRow().disabled).toBeNull();
  });
});

describe("the preset menu, opened", () => {
  /**
   * The rows of the KIT menu the trigger opened, scoped to its own named slot.
   *
   * `surfaces/menu.ts` draws it now, so a row is a `jx-menu-item` carrying the command id it runs
   * and announcing its refusal as `aria-disabled` — which is what a menu row is required to say,
   * and what a bare `disabled` attribute on the old `sp-menu-item` never did.
   */
  function menuItems(): HTMLElement[] {
    const menu = document.querySelector('[aria-label="Show beside this pane"]');
    return menu
      ? [...menu.querySelectorAll("jx-menu-item")].filter((item) => item instanceof HTMLElement)
      : [];
  }

  /** A row's own words, without the "Needs …" sentence a refused row carries beside them. */
  function rowTitle(row: HTMLElement): string {
    return row.querySelector('[part="label"]')?.textContent.trim() ?? "";
  }

  function rowNamed(title: string): HTMLElement {
    return menuItems().find((row) => rowTitle(row) === title)!;
  }

  function refused(row: HTMLElement): boolean {
    return row.getAttribute("aria-disabled") === "true";
  }

  /** Activate a row the way a pointer or the keyboard does: the kit item raises its own `select`. */
  function selectRow(row: HTMLElement): void {
    row.click();
  }

  test("the trigger opens it, a row runs its command with its arguments, and it dismisses", async () => {
    lensGrid();
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    const trigger = chromePart(primaryHost, "preset")!;

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush(8);
    const rows = menuItems();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((row) => rowTitle(row))).toContain("Layout");
    /* The row IS the command — a projection of the record, never a second list of actions. The id
       carries the arguments too, because `pane.derive` appears once per projection, once per
       declared breakpoint and once per declared locale, and a keyed row needs an identity of its
       own. */
    expect(rowNamed("Layout").dataset["commandId"]).toBe("pane.derive:layout");
    expect(rowNamed("Code").dataset["commandId"]).toBe("pane.derive:code");

    // A row that CAN run does, and the menu goes with it.
    selectRow(rowNamed("Code"));
    await flush(4);
    expect(menuItems()).toHaveLength(0);
    expect(derivationOfPane(SECONDARY_PANE)).toMatchObject({
      preset: "code",
      sourcePaneId: PRIMARY_PANE,
    });
  });

  test("a row's refusal is filed under Pane", async () => {
    resetNotifications();
    lensGrid();
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    chromePart(primaryHost, "preset")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush(8);
    // The row runs through whichever registry is published when it is pressed.
    publishRefusing("pane.derive");
    expect(() => selectRow(rowNamed("Code"))).not.toThrow();
    await flush(4);
    expect(problems.map((r) => [r.source, r.message])).toEqual([["Pane", REFUSAL]]);
    resetNotifications();
  });

  test("a disabled row runs nothing — the reason is on the row, not a missing row", async () => {
    const page = lensGrid();
    page.session.ui.canvasMode = "source";
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    chromePart(primaryHost, "preset")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush(8);
    const code = rowNamed("Code");
    expect(refused(code)).toBe(true);
    selectRow(code);
    await flush(4);
    // Still one lens — the one the fixture made — and no second derivation was published.
    expect(derivationOfPane(SECONDARY_PANE)?.preset).toBe("code");
    /* …and the menu is STILL STANDING, which is the kit's contract and a deliberate change: the
       old handler called `dismissPresetMenu()` before it looked at the row, so pressing a refused
       row shut the menu and left the author to reopen it to read the sentence explaining why. A
       refusal is not a choice, so it closes nothing. */
    expect(menuItems().length).toBeGreaterThan(0);
  });

  /* …AND IT DOES NOT TAKE THE KEYBOARD ON THE WAY. The assertion above cannot see the guard at
     all: `pane.derive` refuses the same row twice more on its own — `enablement` reads the focused
     pane and `run` re-asks {@link presetRefusal} — so a disabled row that DID run still published
     nothing, and the state was identical either way. What the guard alone buys is everything the
     handler does BEFORE the command: `focusPane(row.pane)`, which moves the author's keyboard into
     a pane on the strength of a row that cannot act, and a `CommandUnavailableError` thrown out of
     a click listener. The focus is the observable half, and it is the user-visible one. */
  test("a disabled row does not even take the focus — the whole click is inert", async () => {
    twoPaneGrid();
    paneContext.attachPaneChromeHost(SECONDARY_PANE, sideHost);
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    expect(workspace.activePaneId).toBe(PRIMARY_PANE);

    // The SIDE pane's own menu, opened without a pointerdown — the keyboard path (see FINDING 3).
    chromePart(sideHost, "preset")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush(8);
    // `scratch.json` declares no layout, so this row is refused before the command is reached.
    const layout = rowNamed("Layout");
    expect(refused(layout)).toBe(true);

    selectRow(layout);
    await flush(4);

    expect(workspace.activePaneId).toBe(PRIMARY_PANE);
    expect(derivationOfPane(SECONDARY_PANE)).toBeNull();
  });

  /* FINDING 3. The previous round made the row's ANSWER a pure function of the pane and left its
     ACTION resolving the focus: `pane.derive`'s `run` is `activePane()` / `sidePane()`, and
     `pane.unsplit`'s is `workspace.activePaneId`. So a row read off the SECONDARY pane's menu, and
     correctly reported as enabled for the secondary, derived from the PRIMARY when pressed — and
     `PresetRow` carried no pane, so a row could not even say what it was about.

     Reachable by keyboard and only by keyboard, which is why a browser pass missed it:
     `panels/pane-grid.ts` focuses a pane on POINTERDOWN, and a keyboard activation of a menu item
     fires `click` alone. The probe:

       keyboard: the SECONDARY's Code row says disabled = null; focus before = primary; ran
       after: secondary derived from "primary" — the author's own document moved away

     `click` with no `pointerdown` first is exactly that keyboard activation. */
  test("a row runs against the pane whose menu it is in, not the pane holding the keyboard", async () => {
    twoPaneGrid();
    paneContext.attachPaneChromeHost(SECONDARY_PANE, sideHost);
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    expect(workspace.activePaneId).toBe(PRIMARY_PANE);

    const trigger = chromePart(sideHost, "preset")!;
    expect(trigger).not.toBeNull();
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush(8);
    const code = rowNamed("Code");
    expect(refused(code)).toBe(false);

    selectRow(code);
    await flush(4);

    // The SECONDARY is the source of the projection, and the primary is the pane holding it.
    expect(derivationOfPane(PRIMARY_PANE)).toMatchObject({
      preset: "code",
      sourcePaneId: SECONDARY_PANE,
    });
    expect(derivationOfPane(SECONDARY_PANE)).toBeNull();
    // …and the row said so before it ran, which is the half `PresetRow` could not express.
    expect(
      paneContext.paneMenuRows(SECONDARY_PANE).every((row) => row.pane === SECONDARY_PANE),
    ).toBe(true);
  });

  test("a row's refusal is filed under Pane", async () => {
    twoPaneGrid();
    activeRegistry()!.register({
      id: "pane.fixture",
      title: "Fixture Row",
      category: "View",
      level: "document",
      menus: ["context/pane"],
      paneRows: () => [{ disabled: null }],
      run: () => {
        throw new RangeError("fixture refused");
      },
    });
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    chromePart(primaryHost, "preset")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush(8);
    selectRow(rowNamed("Fixture Row"));
    await flush(8);
    const { problems } = await import("../src/services/notify");
    expect(problems.some((p) => p.source === "Pane" && p.message.includes("fixture refused"))).toBe(
      true,
    );
  });

  test("with no registry there is nothing to run, so nothing opens", async () => {
    lensGrid();
    setActiveRegistry(null);
    paneContext.mount(primaryHost, makeCtx());
    await flush(8);
    chromePart(primaryHost, "preset")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush(8);
    expect(menuItems()).toHaveLength(0);
  });
});

describe("the tab strip in a derived pane", () => {
  /* FINDING 7, the strip half. A COMPANION whose rule has not resolved owns no tab either — its
     document is not open YET, or the selection has nothing under it — and the strip's second
     branch drew `nothing`: no chip, no ✕, no way out, and `paneIsEmpty` will not collapse the pane
     because the derivation counts as a subject. Both assertions fail against the `kind === "lens"`
     branch alone. */
  test("an unresolved COMPANION draws its chip too, naming what it is a projection OF", async () => {
    lensGrid();
    setPaneDerivation(SECONDARY_PANE, {
      kind: "companion",
      preset: "component",
      reason: "Select an element inside a component to see its definition.",
      resolved: null,
      sourcePaneId: PRIMARY_PANE,
      status: "unavailable",
    });
    focusPane(SECONDARY_PANE);
    tabStrip.mount(stripHost);
    await flush();

    expect(stripHost.querySelector('[part="preset"]')?.textContent.trim()).toBe(
      "Component definition",
    );
    // The pane owns no tab, so "what it is a projection of" is the SOURCE pane's document.
    expect(stripHost.querySelector('[part="subject"]')?.textContent.trim()).toBe("/");
    // …and the ✕ is there, which is the only way out of a pane that draws nothing.
    expect(stripHost.querySelector('[part="overflow"]:not([hidden])')).not.toBeNull();
  });

  /* A RESOLVED companion owns a real tab, so the branch above never fired for it; after a switch to
     a workspace that tab is not in, the workspace filter left nothing to draw, and the pane showed
     its document under a blank row with no ✕. */
  test("a resolved COMPANION whose tab is another workspace's still draws its chip", async () => {
    lensGrid();
    setPaneDerivation(SECONDARY_PANE, {
      kind: "companion",
      preset: "layout",
      reason: "",
      resolved: "scratch.json",
      sourcePaneId: PRIMARY_PANE,
      status: "ready",
    });
    const side = paneById(SECONDARY_PANE)!;
    if (!side.tabOrder.includes("scratch.json")) {
      moveTabToPane("scratch.json", SECONDARY_PANE);
    }
    side.activeTabId = "scratch.json";
    focusPane(SECONDARY_PANE);
    tabStrip.mount(stripHost);
    await flush();
    expect(stripHost.querySelectorAll('[part="tab"]')).toHaveLength(1);

    shell.workspace = "media";
    await flush();
    expect(stripHost.querySelectorAll('[part="tab"]')).toHaveLength(0);
    expect(stripHost.querySelector('[part="preset"]')?.textContent.trim()).toBe("Layout");
    expect(stripHost.querySelector('[part="overflow"]:not([hidden])')).not.toBeNull();
    shell.workspace = "design";
  });

  /* Media draws no tab strip, and the frame's rule hiding strips must not take this row with it:
     the chip names the side pane and its ✕ is a lens's only visible exit. happy-dom applies no
     stylesheet, so the rule is read from the frame sheet's source. */
  test("a workspace with no tab strip still draws a derived pane's chip row", async () => {
    const source = await Bun.file(new URL("../styles/shell-frame.json", import.meta.url)).text();
    const frame: { style: object } = JSON.parse(source);
    const hiding = Object.keys(frame.style).filter((selector) =>
      selector.startsWith("#app.tabs-hidden"),
    );
    expect(hiding).toEqual([
      '#app.tabs-hidden #pane-grid [data-pane-id] > [part="strip"]:not(:has([part="derivation"]))',
    ]);
  });

  test("draws ONE derivation chip and no tab chips", async () => {
    lensGrid();
    /* `hostFor` falls back to the primary's host for a pane with no stamped region, and `render`
       gives a shared host to the FOCUSED pane — so focusing the lens is how a test with one host
       makes the lens the pane that draws. */
    focusPane(SECONDARY_PANE);
    tabStrip.mount(stripHost);
    await flush();

    expect(stripHost.querySelector('[part="derivation"]')).not.toBeNull();
    expect(stripHost.querySelectorAll('[part="tab"]')).toHaveLength(0);
    // The chip names the projection AND the document it is a projection of.
    expect(stripHost.querySelector('[part="preset"]')?.textContent.trim()).toBe("Code");
    // `tabLabel` prints a page's ROUTE, and `pages/index.json` is the home route.
    expect(stripHost.querySelector('[part="subject"]')?.textContent.trim()).toBe("/");
  });

  /* "no document" IS A NAME, and it is the one state the chip has no other way to say. A
     derivation whose source pane is showing nothing is a state `derivedTarget` composes an answer
     for ("The pane this one follows has no document open."), so the strip has to render it too —
     and the fallback is the only thing standing between that and a chip that reads
     "Diff vs HEAD ·" with nothing after it, or throws on `tabLabel(null)`. */
  test("a chip whose source pane shows nothing says so, rather than trailing off", async () => {
    lensGrid();
    focusPane(SECONDARY_PANE);
    tabStrip.mount(stripHost);
    await flush();
    expect(stripHost.querySelector('[part="subject"]')?.textContent.trim()).toBe("/");

    // The pane this one follows loses its document — the welcome-screen state, beside a projection.
    paneById(PRIMARY_PANE)!.activeTabId = null;
    await flush();

    expect(stripHost.querySelector('[part="subject"]')?.textContent.trim()).toBe("no document");
    // The chip's tooltip says the same thing, so hover and label cannot disagree.
    expect(stripHost.querySelector('[part="derivation"]')?.getAttribute("title")).toBe(
      "Code · no document",
    );
  });

  /* A DERIVED PANE FORGETS WHICH TAB IT LAST SHOWED, and that is one line in the chip branch.
     `_lastActive` decides whether the strip scrolls its active chip into view, and a pane drawing
     a chip is showing no tab at all — so without the reset a pane that derives and comes straight
     back to the SAME document is never scrolled to it: the field still names that document and the
     comparison below the render finds nothing to do. The gesture is the ordinary one and it is why
     "comes straight back" is not contrived — `pane.derive` hands the side pane's tabs back to the
     pane the author is in (§18.4's "nothing is closed"), and a layout companion whose rule resolves
     to the file that was just handed over brings it right back. Driven through the command, with a
     real opener, because the sequence IS the test. */
  test("a derived pane forgets its last active tab, so coming back scrolls to it", async () => {
    const page = resetWorkspaceWithTab(
      { children: [{ tagName: "p" }], tagName: "div" },
      { documentPath: "pages/index.json", id: "pages/index.json" },
    );
    page.capabilities.modes = ["edit", "design", "source"];
    page.doc.document.$layout = "layouts/base.json";
    openTab({
      document: { tagName: "div" },
      documentPath: "layouts/base.json",
      id: "layouts/base.json",
    });
    expect(splitRight()?.id).toBe(SECONDARY_PANE);
    focusPane(PRIMARY_PANE);

    /* Scoped to the SIDE pane's host: the primary's strip scrolls too — it gains and loses the
       handed-back tab in the same gesture — so an unscoped counter answers "somebody scrolled",
       which is true either way. */
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this);
    };
    const registry = createCommandRegistry({
      getContext: () => makeContext({ document: { open: true } }),
    });
    registry.registerAll(derivationCommands(openingDeps()));
    setActiveRegistry(registry);
    /* Its OWN host, stamped with the pane's strip region, so the side pane keeps drawing while the
       keyboard stays in the primary — `pane.derive`'s source is the FOCUSED pane, and one shared
       host draws the focused one. */
    const sideStripHost = document.createElement("div");
    sideStripHost.dataset.jxRegion = tabStrip.paneStripRegion(SECONDARY_PANE);
    document.body.append(sideStripHost);
    try {
      tabStrip.mount(stripHost);
      await flush();
      expect(sideStripHost.querySelectorAll('[part="tab"]')).toHaveLength(1);
      scrolled.length = 0;

      await registry.run("pane.derive", { preset: "layout" });
      await flush();

      // Back where it started, under a derivation — and the strip scrolled to it.
      expect(paneById(SECONDARY_PANE)!.activeTabId).toBe("layouts/base.json");
      expect(sideStripHost.querySelectorAll('[part="tab"]')).toHaveLength(1);
      /* IN THE SAME PAINT, and that is what `scrolled` is really measuring. A pane that stops
         being a projection changes SHAPE and CONTENT at once, so the projection assigns `mode`
         last: written first it would build the tablist against the tabs the derivation chip was
         showing — none — and the chip would arrive one assignment later, into a `jx-tabs` that had
         already connected and distributed its slot around nothing. Measured before that ordering:
         one live tablist with no children, the chip drawn elsewhere in the host, and nothing for
         the reveal below to find. */
      const strip = sideStripHost.querySelector('[part="tabs"]')!;
      expect(sideStripHost.querySelectorAll('[part="tabs"]')).toHaveLength(1);
      // A child that is not an HTML element has no tab to name, and stays in the list as `null`.
      const chipTabs = [...strip.children].map((chip) =>
        chip instanceof HTMLElement ? chip.dataset.tab : null,
      );
      expect(chipTabs).toEqual(["layouts/base.json"]);
      expect(scrolled.filter((el) => sideStripHost.contains(el))).not.toHaveLength(0);
    } finally {
      Element.prototype.scrollIntoView = original;
      sideStripHost.remove();
    }
  });

  /* The chip is a BREAKPOINT lens's only name. `PRESET_LABELS.breakpoint` is the sentence fragment
     "Same page at", finished by the media — so a chip that dropped the media said "Same page at"
     and stopped, in the one pane whose entire purpose is being at a named size. Nothing asserted
     the finished label: the strip tests all use a Code lens, whose label is a whole word. */
  test("a breakpoint lens's chip finishes its sentence with the breakpoint", async () => {
    lensGrid();
    Object.assign(derivationOfPane(SECONDARY_PANE)!, {
      media: "tablet",
      mode: "design",
      preset: "breakpoint",
    });
    focusPane(SECONDARY_PANE);
    tabStrip.mount(stripHost);
    await flush();
    expect(stripHost.querySelector('[part="preset"]')?.textContent.trim()).toBe(
      "Same page at Tablet",
    );

    // The base lens says Base, which is a name and not an absence.
    Object.assign(derivationOfPane(SECONDARY_PANE)!, { media: null });
    await flush();
    expect(stripHost.querySelector('[part="preset"]')?.textContent.trim()).toBe(
      "Same page at Base",
    );
  });

  /* The same finding as the breakpoint chip, one preset along. `PRESET_LABELS.locale` is the
     fragment "Same page in", finished by the locale's autonym — and a companion is the family whose
     chip is NOT interchangeable with a tab chip, because the pane may be holding no tab yet. A chip
     that dropped the tag read "Same page in" over a document in a language it never named, which is
     the one thing the author opened the pane to be told. */
  test("a locale companion's chip finishes its sentence with the language", async () => {
    lensGrid();
    setPaneDerivation(SECONDARY_PANE, {
      kind: "companion",
      locale: "fr",
      preset: "locale",
      reason: "",
      resolved: null,
      sourcePaneId: PRIMARY_PANE,
      status: "loading",
    });
    focusPane(SECONDARY_PANE);
    tabStrip.mount(stripHost);
    await flush();

    expect(stripHost.querySelector('[part="preset"]')?.textContent.trim()).toBe(
      "Same page in français",
    );

    /* A record with no tag draws the em dash rather than trailing off — the same promise the "no
       document" fallback makes one test up. `pane.derive` refuses to build one, so this is the
       hand-built state a stale session or a bad argument could still produce. */
    Object.assign(derivationOfPane(SECONDARY_PANE)!, { locale: null });
    await flush();
    expect(stripHost.querySelector('[part="preset"]')?.textContent.trim()).toBe("Same page in —");
  });

  /* THE CHIP'S LABEL IS A RENDER INPUT, and re-deriving a pane rewrites it in place. `pane.derive`
     over a pane that is already derived is refused, but `applyDerivation` and the preset menu both
     mutate the record, and the strip's effect reads fifteen tab facts and two derivation ones —
     drop the `preset` read and the chip keeps the words it was painted with while the stage draws
     something else. The sibling `media` read has this test one function down; `kind` deliberately
     has none, because it cannot move without `preset` moving (see the read itself). */
  test("re-pointing a lens at another preset relabels its chip", async () => {
    lensGrid();
    focusPane(SECONDARY_PANE);
    tabStrip.mount(stripHost);
    await flush();
    expect(stripHost.querySelector('[part="preset"]')?.textContent.trim()).toBe("Code");

    Object.assign(derivationOfPane(SECONDARY_PANE)!, { mode: "git-diff", preset: "diff" });
    await flush();

    expect(stripHost.querySelector('[part="preset"]')?.textContent.trim()).toBe("Diff vs HEAD");
  });

  /* THE CHIP ROW'S OWN mousedown, and it is the only thing that can focus a derived pane from its
     strip. `panels/pane-grid.ts` focuses a pane on pointerdown over its CELL; a strip host lives
     inside that cell in the shipped shell, but the handler is what makes the gesture work in the
     one-stage shell §18.3 still hands between panes, and it is what the ✕ below depends on — drop
     it and every gesture in this row runs against whichever pane happens to hold the keyboard.
     Asked with a host per pane, because the assertion is about the UNFOCUSED pane's row and a
     shared host is given to the focused one by design. */
  test("mousedown on the chip row focuses ITS pane, not the one holding the keyboard", async () => {
    lensGrid();
    const sideStrip = document.createElement("div");
    sideStrip.dataset.jxRegion = tabStrip.paneStripRegion(SECONDARY_PANE);
    document.body.append(sideStrip);
    try {
      focusPane(PRIMARY_PANE);
      tabStrip.mount(stripHost);
      await flush();
      expect(sideStrip.querySelector('[part="derivation"]')).not.toBeNull();

      required(sideStrip, '[part="strip-row"]').dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true }),
      );
      await flush();

      expect(workspace.activePaneId).toBe(SECONDARY_PANE);
    } finally {
      sideStrip.remove();
    }
  });

  test("its ✕ runs Unsplit — the lens's only exit — and clicking the row focuses the pane", async () => {
    lensGrid();
    focusPane(PRIMARY_PANE);
    tabStrip.mount(stripHost);
    await flush();
    // The primary draws into the shared host while it has focus; the row's mousedown is what moves
    // Focus to the pane a click lands in.
    required(stripHost, '[part="strip-row"]').dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true }),
    );
    await flush();
    focusPane(SECONDARY_PANE);
    await flush();

    const close = required(stripHost, '[part="overflow"]:not([hidden])');
    close.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    // Unsplit collapsed the grid and left the document standing.
    expect(workspace.panes.map((pane) => pane.id)).toEqual([PRIMARY_PANE]);
  });

  /* THE PROJECTION CLOSES, NOT THE PANE HOLDING THE AUTHOR'S WORK. A derivation is mintable in
     either direction — the test above in this file derives the PRIMARY from the secondary through
     the documented gesture — and `pane.unsplit`'s subject was "the pane beside me, unless I am in
     it". The chip's ✕ focuses its own pane first, so with a derived primary the command read the
     focus, saw `PRIMARY`, and closed the secondary:

       before: primary[pages/index.json]*companion  secondary[scratch.json]  focus=secondary
       after : primary[pages/index.json, scratch.json]                       focus=primary

     The author pressed the projection's exit and lost the pane they were working in. `closePane`
     will not remove the primary — it redirects to "collapse the other pane instead", which IS that
     outcome — so for the one pane that cannot leave the grid the exit is ending the derivation. */
  test("a derived PRIMARY exits by dropping its projection, and the other pane survives", async () => {
    twoPaneGrid();
    const layout = openTab({
      document: { tagName: "div" },
      documentPath: "layouts/base.json",
      focus: false,
      id: "layouts/base.json",
      paneId: PRIMARY_PANE,
    });
    setPaneDerivation(PRIMARY_PANE, {
      kind: "companion",
      preset: "layout",
      reason: "",
      resolved: "layouts/base.json",
      sourcePaneId: SECONDARY_PANE,
      status: "ready",
    });
    paneById(PRIMARY_PANE)!.activeTabId = layout.id;
    focusPane(SECONDARY_PANE);

    // `beforeEach` published the registry, so there is always one to run against.
    void activeRegistry()!.run("pane.unsplit");

    // Both panes are still here, and the secondary still holds the document the author was in.
    expect(workspace.panes.map((pane) => pane.id)).toEqual([PRIMARY_PANE, SECONDARY_PANE]);
    expect(paneById(SECONDARY_PANE)!.tabOrder).toEqual(["scratch.json"]);
    // …and the projection is over: an ordinary pane holding an ordinary tab.
    expect(derivationOfPane(PRIMARY_PANE)).toBeNull();
    expect(paneById(PRIMARY_PANE)!.tabOrder).toContain("layouts/base.json");
  });

  /* A LENS owns no tab, so ending its derivation would leave the primary with no subject at all —
     §18.1 rule 3 — and the repair for an empty primary is the redirect above. That case therefore
     still collapses, which is what unsplitting a Code lens should give you: the document. */
  test("a derived PRIMARY that owns nothing collapses instead, leaving the document", async () => {
    twoPaneGrid();
    setPaneDerivation(PRIMARY_PANE, {
      diff: null,
      kind: "lens",
      media: null,
      mode: "source",
      preset: "code",
      reason: "",
      sourcePaneId: SECONDARY_PANE,
      status: "ready",
      zoom: 1,
    });
    paneById(PRIMARY_PANE)!.tabOrder = [];
    paneById(PRIMARY_PANE)!.activeTabId = null;
    focusPane(SECONDARY_PANE);

    // `beforeEach` published the registry, so there is always one to run against.
    void activeRegistry()!.run("pane.unsplit");

    expect(workspace.panes.map((pane) => pane.id)).toEqual([PRIMARY_PANE]);
    expect(derivationOfPane(PRIMARY_PANE)).toBeNull();
    expect(paneById(PRIMARY_PANE)!.tabOrder).toContain("scratch.json");
  });
});

/* The chip is not a tab and must not look like one, but it stands in the same row as one and has
   to sit on the same baseline grid. The two boxes are compared against EACH OTHER rather than
   against numbers copied out of a stylesheet, so letting them drift apart is a failure.

   It used to read `styles/shell.css` off disk. There is no rule for either box there now: the
   chip's is `surfaces/tab-strip.json`'s and the tab's is `jx-tab`'s, and the runtime's own sheet is
   what `getComputedStyle` resolves. The underline is the one declaration that cannot be read back
   that way — the kit writes `border-block-end`, a LOGICAL property happy-dom does not map onto
   `borderBottomWidth` — so the 2px the chip reserves is checked against the 2px the kit's own
   document declares, which is where a tab chip's underline is now defined. */
describe("the derivation chip's box", () => {
  test("a derivation chip's row keeps the tab row's vertical box", async () => {
    const page = twoPaneGrid();
    page.doc.document.$layout = "layouts/base.json";
    const sideStripHost = document.createElement("div");
    sideStripHost.dataset.jxRegion = tabStrip.paneStripRegion(SECONDARY_PANE);
    document.body.append(sideStripHost);
    try {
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
      applyDerivation(SECONDARY_PANE, noopDerivationDeps());
      tabStrip.mount(stripHost);
      await flush();

      const chip = sideStripHost.querySelector('[part="derivation"]');
      const tab = stripHost.querySelector('[part="tab"]');
      expect(chip).not.toBeNull();
      expect(tab).not.toBeNull();
      if (!chip || !tab) {
        throw new Error("the strips drew no chip or no tab to compare");
      }
      const chipBox = getComputedStyle(chip);
      const tabBox = getComputedStyle(tab);

      /* The chip's row is a `4px` inset plus the `2px` underline a tab chip reserves, so the two
         rows sit on one baseline grid. Asserted as an equality — the numbers are the tab chip's,
         whatever they become — plus one absolute check, so a stylesheet that failed to load (every
         box empty, every equality trivially true) cannot pass. */
      expect([chipBox.paddingTop, chipBox.paddingBottom]).toEqual([
        tabBox.paddingTop,
        tabBox.paddingBottom,
      ]);
      expect(tabBox.paddingTop).toBe("4px");
      expect(chipBox.borderBottomWidth).toBe("2px");
      // The tab's own underline, read where it is declared. `jx-tab` is the single owner of a tab
      // Chip's selected mark, so this is the value the chip above is holding a place for.
      const kitTab = documents["jx-tab"]!;
      expect(kitTab.style?.["borderBlockEnd"]).toBe("2px solid transparent");
    } finally {
      sideStripHost.remove();
    }
  });
});

describe("what a lens does NOT draw", () => {
  test("the jump bar's leading verb becomes Keep, and a lens refuses it", () => {
    const page = lensGrid();
    const derived = derivationOfPane(SECONDARY_PANE);
    const [file] = jumpSegments(page, derived);
    expect(file).toMatchObject({ command: "pane.pin", kind: "file" });
    // An ordinary pane still offers Open.
    const [ordinary] = jumpSegments(page, null);
    expect(ordinary).toMatchObject({ command: "palette.openFiles" });
  });

  test("a lens pane owns no tab, so nothing in the strip can close a document", () => {
    lensGrid();
    expect(paneById(SECONDARY_PANE)!.tabOrder).toEqual([]);
    expect(workspace.panes.flatMap((pane) => pane.tabOrder)).toEqual([
      "pages/index.json",
      "scratch.json",
    ]);
  });

  /* NOR THE READ-ONLY BANNER, which is a statement about a COLLAB SESSION the source tab is in.
     `readOnlyBannerTemplate(tab)` takes the tab the pane is DISPLAYING, and a lens displays the
     pane's document beside it — so the banner appeared twice, once in the pane whose session it
     describes and once under a projection that publishes nothing to anybody. The suppression is
     one ternary in `paneChromeTemplate` and both halves have to be asserted: the banner is drawn
     where it belongs, and only there. */
  test("no read-only banner — the collab session belongs to the pane beside it", async () => {
    const page = lensGrid();
    const state = collabState(page);
    state.active = true;
    state.readOnly = true;
    try {
      paneContext.attachPaneChromeHost(SECONDARY_PANE, sideHost);
      paneContext.mount(primaryHost, makeCtx());
      await flush();

      expect(primaryHost.querySelectorAll('[data-kind="read-only"]')).toHaveLength(1);
      expect(sideHost.querySelectorAll('[data-kind="read-only"]')).toHaveLength(0);
    } finally {
      state.active = false;
      state.readOnly = false;
    }
  });
});
