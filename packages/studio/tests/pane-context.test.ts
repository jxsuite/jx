/**
 * The pane's chrome — the context bar. (Zoom is the status bar's, `statusbar-zoom.test.ts`.)
 *
 * These cases are the old `tab-bar` suite re-aimed at what replaced it, and then re-aimed again at
 * the DOCUMENT that replaced the lit template. The claims that changed:
 *
 * - **Three labelled axes, not five unlabelled controls.** Every axis renders under its own name,
 *   and the tests assert the names, because the label is the whole point of the restructure.
 * - **The view is a two-value radio.** Edit and Design; there is no Preview to toggle beside it.
 * - **The rendering context only selects.** Its popover ends in "Manage contexts…", which runs
 *   `settings.open` — the definition site — rather than defining anything itself.
 * - **Zoom is not here.** It left the band for a pod and the pod for the status bar's ZOOM field.
 * - **The band is where a standing statement goes.** The read-only banner (collab.md §4) is drawn
 *   here, inside the band the stage is offset by, because this is the per-document chrome directly
 *   above the editing surface.
 *
 * **Nothing below names a class**, and that is the conversion's own gate: a surface document styles
 * through `part` and states itself through roles, so a test that still found a control by
 * `.pc-view` would be asserting a stylesheet. Every query here is a `part`, a region, a role or an
 * accessible name — which is also why the assertions got sharper rather than weaker: `aria-checked`
 * on a radio and `aria-pressed` on a toggle are the contract `?selected` only implied.
 */
import {
  flush,
  installMockPlatform,
  pointer,
  resetStudioState,
  resetWorkspaceWithTab,
  stubRect,
} from "./harness";
import { hintOf } from "./kit-readers";
import { REFUSAL, publishRefusing } from "./refusing-registry";
import { problems, resetNotifications } from "../src/services/notify";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { identities } from "@jxsuite/test-support/inspect-dom";
import type { Tab } from "../src/tabs/tab";
import type { JxMutableNode } from "@jxsuite/schema/types";
import type { CommandArgValues } from "../src/commands/command-args";

const paneContext = await import("../src/panels/pane-context");
const {
  PRIMARY_PANE,
  SECONDARY_PANE,
  closeAllTabs,
  closeTab: closeWorkspaceTab,
  focusPane,
  openTab,
  splitRight,
  workspace,
} = await import("../src/workspace/workspace");
const { resetFits } = await import("../src/canvas/canvas-utils");
const { createCommandRegistry } = await import("../src/commands/registry");
const { makeContext } = await import("../src/commands/context");
const { activeRegistry, setActiveRegistry } = await import("../src/commands/active-registry");
const { canvasViewCommands } = await import("../src/canvas/canvas-utils");
const { STUDIO_PROJECT_URL } = await import("../src/surfaces/specimens");
const { collabState } = await import("../src/collab/collab-state");
const { getEffectiveLocales } = await import("../src/site-context");
const { tabOfPane } = await import("../src/canvas/canvas-surface");
const { localeLabel } = await import("@jxsuite/schema/locale");
const { shell } = await import("../src/shell");

// ─── Fixtures ─────────────────────────────────────────────────────────────────

type Ctx = Parameters<typeof paneContext.mount>[1];

/**
 * The ctx, with a `setCanvasMode` double that RECORDS ITS TARGET and writes through it.
 *
 * Both halves matter, and both were missing. The double used to be `(_mode: string) => {}`, holding
 * no tab and changing nothing — so `toHaveBeenCalledWith("source")` could not distinguish "the
 * bar's own tab moved" from "some other pane's tab moved", which is exactly the defect the Editor
 * picker had. It writes through now, so a second pane's bar drawn from the same fixture disagrees
 * visibly when the wrong tab is written.
 *
 * There is no `getCanvasMode` double either, because there is no `getCanvasMode` in the ctx: it
 * answered for the FOCUSED pane and this bar is drawn per pane. Every mode question the bar asks is
 * now asked of a real tab, so a fixture can no longer describe a state the app cannot be in.
 */
function makeCtx(overrides: Partial<Ctx> = {}): Ctx {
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
    ...overrides,
  };
}

/**
 * A ctx for a pane whose tab is in `mode`. The MODE is a fact about the tab, and only about the
 * tab.
 *
 * This used to set the tab's mode AND hand back a `getCanvasMode` double returning the same string,
 * with a docstring defending the pair as "both, because both are now read". They cannot disagree in
 * a fixture, which is the whole reason they disagreed in the app: the Export control asked the ctx
 * and got the focused pane's answer, so a Code document in either pane put an Export button in both
 * bars. One source of truth, so the fixture can no longer hide the difference.
 */
function ctxInMode(mode: string, overrides: Partial<Ctx> = {}): Ctx {
  const tab = tabOfPane(PRIMARY_PANE);
  if (tab) {
    tab.session.ui.canvasMode = mode;
  }
  return makeCtx(overrides);
}

function openTestTab(media?: Record<string, string>): Tab {
  const doc: JxMutableNode = {
    children: [{ tagName: "p", textContent: "Hi" }],
    tagName: "div",
  };
  if (media) {
    doc.$media = media;
  }
  const tab = resetWorkspaceWithTab(doc, {
    documentPath: "/project/index.json",
    id: "pane-context-tab",
  });
  tab.capabilities.modes = ["edit", "design", "source"];
  return tab;
}

/** The document behind {@link withScheme}: `parseMediaEntries` is a stub, `$media` is the truth. */
const SCHEME_MEDIA = {
  "--dark-mode": "(prefers-color-scheme: dark)",
  "--reduced-motion": "(prefers-reduced-motion: reduce)",
  md: "(min-width: 768px)",
};

/**
 * Mount and let the document settle.
 *
 * A mounted surface needs more turns than a lit render: `mountSurface` awaits the kit, the runtime
 * renders a microtask after insertion, and each kit element settles its own template one
 * `connectedCallback` later.
 */
async function mountBar(ctx: Ctx = makeCtx()): Promise<void> {
  paneContext.mount(root, ctx);
  await flush(6);
}

// ─── Reading the surface: parts, roles and names — never classes ─────────────

function part(name: string, host: HTMLElement = root): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[part="${name}"]`);
}

function partAll(name: string, host: HTMLElement = root): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>(`[part="${name}"]`)];
}

/** A kit button's accessible name: the words it prints, or the label it carries when it prints none. */
function nameOf(el: Element): string {
  const printed = el.querySelector('[part="label"]')?.textContent.trim() ?? "";
  return printed || (el.querySelector('[part="control"]')?.getAttribute("aria-label") ?? "");
}

/** Every kit button in the chrome, by accessible name. */
function buttons(host: HTMLElement = root): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>("jx-action-button")];
}

function labels(host: HTMLElement = root): string[] {
  return buttons(host).map((b) => nameOf(b));
}

function btn(label: string, host: HTMLElement = root): HTMLElement {
  const match = buttons(host).find((b) => nameOf(b) === label);
  if (!match) {
    throw new Error(`no button named "${label}" — have: ${labels(host).join(", ")}`);
  }
  return match;
}

function hasBtn(label: string, host: HTMLElement = root): boolean {
  return buttons(host).some((b) => nameOf(b) === label);
}

/** The inner control a kit element states itself on: role, aria-checked, aria-pressed, title. */
function control(el: Element): HTMLElement {
  return el.querySelector<HTMLElement>('[part="control"]')!;
}

/** The axis labels the bar prints, in order — the assertion the restructure exists for. */
function axes(host: HTMLElement = root): string[] {
  return partAll("axis-label", host).map((el) => el.textContent.trim());
}

/** The segments of a named radio/toggle group, by printed word. */
function segments(groupPart: string, host: HTMLElement = root): HTMLElement[] {
  const strip = part(groupPart, host);
  return strip ? [...strip.querySelectorAll<HTMLElement>("jx-action-button")] : [];
}

/** A `jx-select`'s native control — what a reader picks from, and what a test writes. */
function select(partName: string, host: HTMLElement = root): HTMLSelectElement | null {
  return part(partName, host)?.querySelector<HTMLSelectElement>("select") ?? null;
}

function choose(el: HTMLSelectElement | HTMLInputElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/** The popover group under `label` — the groups are keyed by their own heading. */
function group(label: string, host: HTMLElement = root): HTMLElement | null {
  return (
    partAll("ctx-group", host).find(
      (g) => g.querySelector('[part="ctx-group-label"]')?.textContent.trim() === label,
    ) ?? null
  );
}

/**
 * A registry holding what the chrome reaches for, so a click is observable.
 *
 * The three rendering-context axes are REAL records — `canvasViewCommands` — because the popover's
 * controls run them now rather than writing `session.ui` directly. Stubbing them would leave the
 * assertions below testing that a click calls a spy, when what they need to prove is that it
 * changes the tab.
 */
function installRegistry(ran: string[]) {
  const registry = createCommandRegistry({
    /* `isMultilingual` is DERIVED here, exactly as `commands/live-context.ts` derives it, rather
       than asserted true: `i18n.switchLocale` is gated on it, and a fixture that claimed it while
       `projectState` declared no locales would describe a state the app cannot be in — the same
       defect the `getCanvasMode` double had. */
    getContext: () =>
      makeContext({
        document: { open: true },
        project: { isMultilingual: (getEffectiveLocales()?.locales.length ?? 0) > 1, open: true },
      }),
    mac: true,
  });
  registry.registerAll(
    canvasViewCommands({
      getCanvasMode: () => "design",
      renderPane: () => {},
      setCanvasMode: () => {},
      setOpenPopover: () => {},
      setOpenDialog: () => {},

      setResolvingOpen: paneContext.setResolvingOpen,
    }).filter((c) =>
      [
        "canvas.setBindingDisplay",
        "canvas.setBreakpoint",
        "canvas.setColorScheme",
        "canvas.setLayoutVisible",
        "canvas.setResolvingOpen",
        "canvas.setRouteParam",
        "canvas.setStateValue",
        "canvas.setSpecimenVariant",
        // Axis 3's fourth segment. Its id is in the `i18n.` namespace and its definition site is
        // `canvas-utils.ts`, for the reason that record's comment gives.
        "i18n.switchLocale",
      ].includes(c.id),
    ),
  );
  registry.register({
    category: "Project",
    group: "7_settings",
    id: "settings.open",
    level: "project",
    menus: ["palette"],
    run: (_ctx, args: CommandArgValues) => {
      ran.push(`settings.open:${String(args.section)}`);
    },
    title: "Open Settings",
  });
  setActiveRegistry(registry);
}

let root: HTMLElement;

beforeEach(() => {
  paneContext.resetResolvingOpen();
  closeAllTabs();
  resetStudioState();
  installMockPlatform();
  resetFits();
  // The bar's controls RUN COMMANDS now, so every test needs the registry — not only the two that
  // Were watching `settings.open`. Without one, a click is a silent no-op and an assertion about
  // `session.ui` reads the value the test set up.
  installRegistry([]);
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  paneContext.unmount();
  setActiveRegistry(null);
  root.remove();
});

// ─── The band itself ──────────────────────────────────────────────────────────

describe("the bar", () => {
  test("renders the three labelled axes for an ordinary editor tab", async () => {
    openTestTab();
    await mountBar();
    expect(part("bar")).not.toBeNull();
    expect(axes()).toEqual(["Editor", "View", "Context"]);
  });

  test("carries this pane's region on the BAR, never on the host it was handed", async () => {
    // `resolveRegion` takes the LAST match, so an id on the wrapper as well would be a silently
    // Widened crop — `panels/pane-grid.ts` says so at the ref that hands this module its host.
    openTestTab();
    await mountBar();
    expect(part("bar")!.dataset.jxRegion).toBe("pane.primary/context");
    expect(root.dataset.jxRegion).toBeUndefined();
  });

  test("renders nothing — and no stage offset — when there is no active tab", async () => {
    await mountBar();
    expect(part("bar")).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--pane-context-h")).toBe("0px");
  });

  test("offsets the stage by the bar's height while a bar is on screen", async () => {
    openTestTab();
    await mountBar();
    expect(document.documentElement.style.getPropertyValue("--pane-context-h")).toBe("28px");
    paneContext.unmount();
    expect(document.documentElement.style.getPropertyValue("--pane-context-h")).toBe("0px");
  });

  /* A projection runs inside whatever changed the pane, with the rest of that change unwritten, so
     a height read there paid a style recalculation of the whole half-written document (the perf
     trace's `topBandHeight`). The band's ResizeObserver writes the offset once layout is done. */
  test("a re-projection reads no layout; the band's observer moves the offset", async () => {
    const observed: { callback: ResizeObserverCallback; targets: Element[] }[] = [];
    const Original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      targets: Element[] = [];
      constructor(callback: ResizeObserverCallback) {
        observed.push({ callback, targets: this.targets });
      }
      observe(target: Element) {
        this.targets.push(target);
      }
      unobserve(target: Element) {
        this.targets.splice(this.targets.indexOf(target), 1);
      }
      disconnect() {
        this.targets.length = 0;
      }
    };
    try {
      openTestTab();
      await mountBar();
      const band = part("band")!;
      expect(identities(observed.at(-1)?.targets ?? [])).toEqual(identities([band]));
      let reads = 0;
      let height = 28;
      Object.defineProperty(band, "offsetHeight", {
        configurable: true,
        get: () => {
          reads += 1;
          return height;
        },
      });
      paneContext.render();
      paneContext.render();
      expect(reads).toBe(0);
      // A banner wrapped the band to 64px: the observer, not the projection, reports it.
      height = 64;
      const watch = observed.at(-1)!;
      /* SAFETY: the flow's callback reads neither argument; it re-measures the band it closed
         over, which is the behaviour under test. */
      watch.callback([], {} as ResizeObserver);
      expect(reads).toBe(1);
      expect(document.documentElement.style.getPropertyValue("--pane-context-h")).toBe("64px");
      paneContext.unmount();
      expect(watch.targets).toHaveLength(0);
    } finally {
      globalThis.ResizeObserver = Original;
    }
  });

  test("render() is inert before mount and after unmount", async () => {
    openTestTab();
    paneContext.render();
    expect(root.childElementCount).toBe(0);
    await mountBar();
    paneContext.unmount();
    expect(part("bar")).toBeNull();
    paneContext.render();
    await flush(6);
    expect(part("bar")).toBeNull();
  });

  test("no read-only banner while the document has no collaboration to report", async () => {
    openTestTab();
    await mountBar();
    expect(part("banner")).toBeNull();
  });

  test("a collaborator who cannot write is not offered the Image editor", async () => {
    const tab = openTestTab();
    tab.capabilities.modes = ["media", "image"];
    tab.session.ui.canvasMode = "media";
    await mountBar();
    expect(segments("editor-kind").map((s) => nameOf(s))).toEqual(["Media", "Image"]);
    const state = collabState(tab);
    state.active = true;
    state.readOnly = true;
    await flush(4);
    // One kind is not a choice, so the control becomes the viewer's name.
    expect(part("static")?.textContent.trim()).toBe("Media");
    // A tab already in the editor when access changed still has the way back to the viewer.
    tab.session.ui.canvasMode = "image";
    await flush(4);
    expect(segments("editor-kind").map((s) => nameOf(s))).toEqual(["Media", "Image"]);
  });

  test("a read-only collaborator gets the banner, above the stage, before the first keystroke", async () => {
    const tab = openTestTab();
    await mountBar();
    const state = collabState(tab);
    state.active = true;
    state.readOnly = true;
    await flush(4);
    const banner = part("banner");
    expect(banner).not.toBeNull();
    expect(banner!.dataset.kind).toBe("read-only");
    expect(banner!.textContent).toContain("not published to the other people");
    expect(banner!.getAttribute("role")).toBe("status");
    // Inside the band the stage is offset by, so it pushes the document down rather than over it.
    expect(part("band")!.contains(banner)).toBe(true);
  });

  test("the banner appears and disappears with the permission, without another edit", async () => {
    const tab = openTestTab();
    await mountBar();
    const state = collabState(tab);
    state.active = true;
    await flush(4);
    expect(part("banner")).toBeNull();

    state.readOnly = true;
    await flush(4);
    expect(part("banner")).not.toBeNull();

    state.readOnly = false;
    await flush(4);
    expect(part("banner")).toBeNull();
  });

  test("an inactive session with the read-only flag says nothing — there is nobody to be read-only to", async () => {
    const tab = openTestTab();
    await mountBar();
    const state = collabState(tab);
    state.readOnly = true;
    state.active = false;
    await flush(4);
    expect(part("banner")).toBeNull();
  });

  test("a logic editor keeps the banner — a frozen guest is still a guest", async () => {
    const tab = openTestTab();
    await mountBar();
    const state = collabState(tab);
    state.active = true;
    state.readOnly = true;
    tab.session.ui.editingFunction = { defName: "greet", type: "def" };
    await flush(4);
    expect(part("banner")).not.toBeNull();
  });
});

// ─── There is no takeover ─────────────────────────────────────────────────────

describe("a logic editor open in the dock", () => {
  // The bar used to blank itself the moment `editingFunction` or `editingFormula` was set, on the
  // Grounds that a full-screen sub-editor owned the stage. Both moved into the Bottom dock's Logic
  // Tab and left the page rendering underneath, so the axes describe the document that is still on
  // Screen. Suppressing them removed the controls for the
  // Document the reader could see.
  test("leaves all three axes exactly where they were", async () => {
    const tab = openTestTab();
    await mountBar();
    const before = axes();
    expect(before).toEqual(["Editor", "View", "Context"]);

    tab.session.ui.editingFunction = { defName: "greet", type: "def" };
    await flush(4);
    expect(axes()).toEqual(before);

    tab.session.ui.editingFunction = null;
    tab.session.ui.editingFormula = { defName: "total", type: "def" };
    await flush(4);
    expect(axes()).toEqual(before);
  });

  test("draws no Back and no breadcrumb — the dock header and the jump bar own both", async () => {
    // Two exits and two trails, side by side, for one sub-document. The Logic tab's header carries
    // The real Close and the jump bar carries the address; this bar drew a second of each.
    const tab = openTestTab();
    await mountBar();
    tab.session.ui.editingFunction = { defName: "greet", type: "def" };
    await flush(4);
    expect(root.querySelector('[part="breadcrumb"]')).toBeNull();
    expect(hasBtn("Back")).toBe(false);
  });

  test("the Download control survives too, in the view that owns it", async () => {
    const tab = openTestTab();
    await mountBar(ctxInMode("source"));
    tab.session.ui.editingFormula = { eventKey: "onclick", type: "event" };
    await flush(4);
    expect(hasBtn("Download")).toBe(true);
  });
});

// ─── Axis 1 · Editor kind ─────────────────────────────────────────────────────

describe("editor kind", () => {
  test("a document with several kinds gets a segmented group listing only those kinds", async () => {
    openTestTab();
    await mountBar();
    const strip = part("editor-kind")!;
    expect(strip.tagName).toBe("JX-ACTION-GROUP");
    expect(strip.getAttribute("role")).toBe("radiogroup");
    expect(strip.getAttribute("aria-label")).toBe("Editor");
    const segs = segments("editor-kind");
    // Edit and design both name the Canvas; source names Code. No dead entry for grid or diff.
    expect(segs.map((s) => nameOf(s))).toEqual(["Canvas", "Code"]);
    expect(segs.map((s) => control(s).getAttribute("aria-checked"))).toEqual(["true", "false"]);
  });

  test("leads the bar, ahead of the spacer that pushes the other axes right", async () => {
    openTestTab();
    await mountBar();
    expect(part("spacer")!.contains(part("editor-kind"))).toBe(true);
    expect(axes()).toEqual(["Editor", "View", "Context"]);
  });

  test("a document with one kind prints its name instead of an immovable group", async () => {
    const tab = openTestTab();
    tab.capabilities.modes = ["edit", "design"];
    await mountBar();
    expect(part("editor-kind")).toBeNull();
    expect(part("static")?.textContent.trim()).toBe("Canvas");
  });

  test("never offers Diff, even over a document that declares the mode", async () => {
    const tab = openTestTab();
    tab.capabilities.modes = ["edit", "design", "source", "git-diff"];
    await mountBar();
    expect(segments("editor-kind").map((s) => nameOf(s))).toEqual(["Canvas", "Code"]);
  });

  test("a tab IN a comparison names it and offers nothing else", async () => {
    // Diff is entered from Publish and left by Back; the axis is not a second way out.
    const tab = openTestTab();
    tab.capabilities.modes = ["edit", "design", "source", "git-diff"];
    tab.session.ui.canvasMode = "git-diff";
    await mountBar(ctxInMode("git-diff"));
    expect(part("editor-kind")).toBeNull();
    expect(part("static")?.textContent.trim()).toBe("Diff");
  });

  test("choosing a kind lands on that kind's first mode", async () => {
    const tab = openTestTab();
    const ctx = makeCtx();
    await mountBar(ctx);

    pointer(btn("Code"), "click");
    await flush(4);
    expect(ctx.setCanvasMode).toHaveBeenCalledWith(tab, "source");
  });

  test("a kind this document no longer supports is refused rather than half-applied", async () => {
    const tab = openTestTab();
    const ctx = makeCtx();
    await mountBar(ctx);

    /* A segment pressed after its kind stopped being declared: the shape a stale segment takes. The
       refusal has to hold for it, because `modeForEditorKind` answering nothing is the only thing
       standing between it and a half-applied mode. */
    const code = btn("Code");
    tab.capabilities.modes = ["edit", "design"];
    pointer(code, "click");
    await flush(4);
    expect(ctx.setCanvasMode).not.toHaveBeenCalled();
    expect(tab.session.ui.canvasMode).toBe("edit");
  });
});

describe("a workspace home", () => {
  test("names its editor and draws no rendering context over the workspace surface", async () => {
    const tab = resetWorkspaceWithTab(
      { children: [], tagName: "div" },
      { documentPath: "", id: "workspace://publish" },
    );
    tab.documentPath = null;
    tab.capabilities.modes = ["publish-home"];
    tab.session.ui.canvasMode = "publish-home";
    await mountBar();
    expect(part("static")?.textContent.trim()).toBe("Home");
    expect(root.querySelector('[data-axis="context"]')).toBeNull();
    expect(part("preset")).toBeNull();
  });

  test("a document still draws its Context axis", async () => {
    openTestTab();
    await mountBar();
    expect(root.querySelector('[data-axis="context"]')).not.toBeNull();
    expect(part("preset")).not.toBeNull();
  });
});

// ─── Back to the workspace home ───────────────────────────────────────────────

describe("back to the workspace home", () => {
  afterEach(() => {
    shell.workspace = "design";
  });

  /** The media home with a viewer beside it, the viewer on screen, in Media. */
  function mediaViewer(): Tab {
    const home = resetWorkspaceWithTab(
      { children: [], tagName: "div" },
      { documentPath: "", id: "workspace://media" },
    );
    home.documentPath = null;
    home.capabilities.modes = ["media-home"];
    home.session.ui.canvasMode = "media-home";
    const viewer = openTab({
      capabilities: { modes: ["media"] },
      document: { children: [], tagName: "div" },
      documentPath: "public/logo.png",
      id: "public/logo.png",
    });
    viewer.session.ui.canvasMode = "media";
    shell.workspace = "media";
    return viewer;
  }

  test("a media viewer draws a Back control naming Media, and pressing it closes the viewer", async () => {
    const viewer = mediaViewer();
    const closeTab = mock((_id: string) => {});
    await mountBar(makeCtx({ closeTab }));
    expect(part("back")).not.toBeNull();
    expect(nameOf(part("back")!)).toBe("Back to Media");
    expect(hintOf(part("back")!)).toBe("Close this view and return to Media");
    pointer(part("back")!, "click");
    await flush();
    expect(closeTab).toHaveBeenCalledWith(viewer.id);
  });

  test("Back hands the keyboard to the home it lands on, as Escape does", async () => {
    const viewer = mediaViewer();
    const closeTab = mock((id: string) => {
      closeWorkspaceTab(id);
    });
    const focusHome = mock((_pane: string, _id: string) => {});
    await mountBar(makeCtx({ closeTab, focusHome }));
    pointer(part("back")!, "click");
    await flush();
    expect(closeTab).toHaveBeenCalledWith(viewer.id);
    expect(focusHome).toHaveBeenCalledWith(PRIMARY_PANE, "media");
  });

  test("Styles' Code view goes back to the home view without closing anything", async () => {
    const config = resetWorkspaceWithTab(
      { children: [], tagName: "div" },
      { documentPath: "project.json", id: "project.json" },
    );
    config.capabilities.modes = ["stylebook", "tokens", "source"];
    config.session.ui.canvasMode = "source";
    shell.workspace = "styles";
    const ctx = makeCtx({ closeTab: mock(() => {}) });
    await mountBar(ctx);
    expect(nameOf(part("back")!)).toBe("Back to Variables");
    pointer(part("back")!, "click");
    await flush(4);
    expect(ctx.setCanvasMode).toHaveBeenCalledWith(config, "tokens");
    expect(ctx.closeTab).not.toHaveBeenCalled();
    expect(part("back")).toBeNull();
  });

  test("without a close to hand the control runs pane.backToHome for its pane", async () => {
    mediaViewer();
    const ran: CommandArgValues[] = [];
    activeRegistry()!.register({
      args: { additionalProperties: true, properties: {}, required: [], type: "object" },
      category: "View",
      id: "pane.backToHome",
      level: "document",
      run: (_ctx, args: CommandArgValues) => {
        ran.push(args);
      },
      title: "Back",
    });
    await mountBar();
    pointer(part("back")!, "click");
    await flush();
    expect(ran).toEqual([{ pane: PRIMARY_PANE }]);
  });

  test("a workspace with a strip draws no Back: its strip is the way between documents", async () => {
    mediaViewer();
    shell.workspace = "design";
    await mountBar();
    expect(part("back")).toBeNull();
  });
});

// ─── Axis 2 · Canvas view ─────────────────────────────────────────────────────

describe("canvas view", () => {
  test("is a two-value radiogroup, and nothing beside it is a Preview toggle", async () => {
    /* Preview was a toggle beside this radio, a flag over an edit/design base. It is gone: both
       views draw the page with its data resolved (studio.md §4.5), and a real browser is where a
       page's handlers and links run (studio.md §10.1). */
    openTestTab();
    await mountBar();

    const strip = part("views")!;
    expect(strip.getAttribute("role")).toBe("radiogroup");
    expect(strip.getAttribute("aria-label")).toBe("Canvas view");
    const segs = segments("views");
    expect(segs.map((s) => nameOf(s))).toEqual(["Edit", "Design"]);
    expect(segs.map((s) => control(s).getAttribute("role"))).toEqual(["radio", "radio"]);
    expect(segs.map((s) => control(s).getAttribute("aria-checked"))).toEqual(["true", "false"]);

    expect(part("preview-toggle")).toBeNull();
    expect(labels().some((name) => /preview/i.test(name))).toBe(false);
  });

  test("the switch is segmented", async () => {
    openTestTab();
    await mountBar();
    expect(part("views")!.dataset["compact"]).toBe("");
  });

  test("offers only the views the document declares", async () => {
    const tab = openTestTab();
    tab.capabilities.modes = ["edit", "source"];
    await mountBar();
    expect(segments("views").map((s) => nameOf(s))).toEqual(["Edit"]);
  });

  test("choosing a view writes the tab's mode, and choosing the current one writes nothing", async () => {
    const tab = openTestTab();
    const ctx = makeCtx();
    await mountBar(ctx);
    pointer(btn("Design"), "click");
    await flush(4);
    expect(ctx.setCanvasMode).toHaveBeenCalledTimes(1);
    expect(ctx.setCanvasMode).toHaveBeenCalledWith(tab, "design");
    tab.session.ui.canvasMode = "design";
    pointer(btn("Design"), "click");
    await flush(4);
    expect(ctx.setCanvasMode).toHaveBeenCalledTimes(1);
  });

  test("is absent entirely when the editor is not the Canvas", async () => {
    const tab = openTestTab();
    tab.session.ui.canvasMode = "source";
    await mountBar(ctxInMode("source"));
    expect(part("views")).toBeNull();
    expect(axes()).toEqual(["Editor", "Context"]);
  });

  test("a document whose modes name no Canvas view renders no view axis", async () => {
    const tab = openTestTab();
    tab.capabilities.modes = ["source"];
    tab.session.ui.canvasMode = "edit";
    await mountBar();
    expect(part("views")).toBeNull();
  });
});

// ─── Axis 3 · Rendering context ───────────────────────────────────────────────

describe("rendering context", () => {
  const withScheme = () =>
    makeCtx({
      parseMediaEntries: mock(() => ({
        baseWidth: 1200,
        featureQueries: [
          { name: "--dark-mode", query: "(prefers-color-scheme: dark)" },
          { name: "--reduced-motion", query: "(prefers-reduced-motion: reduce)" },
        ],
        sizeBreakpoints: [{ name: "md", query: "(min-width: 768px)", type: "min", width: 768 }],
      })),
    });

  /** What the More rendering context trigger reads beside its glyph; empty when it says nothing. */
  function summary(): string {
    return part("context-trigger")!.querySelector('[part="label"] span')?.textContent.trim() ?? "";
  }

  test("size and scheme are groups on the bar, not in the popover", async () => {
    openTestTab();
    await mountBar(withScheme());
    const bar = part("bar")!;
    expect(bar.contains(part("sizes"))).toBe(true);
    expect(bar.contains(part("schemes"))).toBe(true);
    expect(part("sizes")!.dataset["compact"]).toBe("");
    expect(part("schemes")!.dataset["compact"]).toBe("");
    expect(segments("schemes").map((s) => nameOf(s))).toEqual(["Auto", "Light", "Dark"]);
    // The popover keeps only the rarer choices.
    const popover = root.querySelector('[data-popover="context"]')!;
    expect(popover.querySelector('[part="sizes"], [part="schemes"]')).toBeNull();
  });

  test("the trigger is a glyph at rest and does not repeat size or scheme", async () => {
    const tab = openTestTab();
    await mountBar(withScheme());
    expect(control(part("context-trigger")!).getAttribute("aria-label")).toBe(
      "More rendering context",
    );
    expect(summary()).toBe("");

    tab.session.ui.activeMedia = "md";
    tab.session.ui.previewColorScheme = "dark";
    await flush(4);
    expect(summary()).toBe("");

    tab.session.ui.featureToggles = { "--reduced-motion": true };
    await flush(4);
    expect(summary()).toBe("1 query");
  });

  test("Bound data offers values or names, and writes the tab's binding display", async () => {
    const tab = openTestTab();
    await mountBar();
    const choices = segments("bindings");
    expect(choices.map((s) => nameOf(s))).toEqual(["Values", "Names"]);
    expect(part("bindings")!.getAttribute("role")).toBe("radiogroup");
    expect(choices.map((s) => control(s).getAttribute("aria-checked"))).toEqual(["true", "false"]);
    pointer(choices[1]!, "click");
    await flush(4);
    expect(tab.session.ui.bindingDisplay).toBe("names");
    expect(segments("bindings").map((s) => control(s).getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
    ]);
    // Names is a rendering context an author can forget is on, so the trigger says so at rest.
    expect(summary()).toBe("Names");
    pointer(segments("bindings")[0]!, "click");
    await flush(4);
    expect(tab.session.ui.bindingDisplay).toBe("values");
    expect(summary()).toBe("");
  });

  test("Bound data is offered where the canvas is edited, and not over a diff", async () => {
    const tab = openTestTab();
    tab.session.ui.canvasMode = "git-diff";
    await mountBar();
    expect(part("bindings")).toBeNull();
    tab.session.ui.canvasMode = "design";
    await flush(4);
    expect(part("bindings")).not.toBeNull();
  });

  test("no size group without a breakpoint, and no scheme group without a scheme query", async () => {
    openTestTab();
    await mountBar();
    // Base alone is not a choice.
    expect(part("sizes")).toBeNull();
    expect(part("schemes")).toBeNull();
    expect(part("context-trigger")).not.toBeNull();
  });

  test("the size segment writes activeMedia — the field a panel header writes", async () => {
    // The document declares `md` as well as the ctx stub offering it: `canvas.setBreakpoint`
    // Refuses a key the document cannot render under, and a fixture where the control offers one
    // The app would refuse is a fixture testing a shape the app does not have.
    const tab = openTestTab(SCHEME_MEDIA);
    await mountBar(withScheme());

    const sizes = segments("sizes");
    expect(sizes.map((s) => nameOf(s))).toEqual(["Base", "Md"]);
    expect(part("sizes")!.getAttribute("role")).toBe("radiogroup");
    pointer(sizes[1]!, "click");
    await flush(4);
    expect(tab.session.ui.activeMedia).toBe("md");
    expect(segments("sizes").map((s) => control(s).getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
    ]);

    pointer(segments("sizes")[0]!, "click");
    await flush(4);
    // The base row carries the empty string on the wire; the command reads it back as "no
    // Breakpoint applied", which is `null` and not `""`.
    expect(tab.session.ui.activeMedia).toBeNull();
  });

  test("a breakpoint the document does not declare is refused into Problems under Context Bar", async () => {
    resetNotifications();
    // No `$media`, while the bar offers Md: `canvas.setBreakpoint` refuses the key itself.
    const tab = openTestTab();
    await mountBar(withScheme());
    expect(() => pointer(segments("sizes")[1]!, "click")).not.toThrow();
    await flush(4);
    expect(problems.map((r) => r.source)).toEqual(["Context Bar"]);
    expect(tab.session.ui.activeMedia).toBeNull();
    resetNotifications();
  });

  test("the scheme segment replaces the old bar-level Auto/Light/Dark control", async () => {
    const tab = openTestTab();
    await mountBar(withScheme());

    pointer(btn("Dark"), "click");
    await flush(4);
    expect(tab.session.ui.previewColorScheme).toBe("dark");
    expect(control(btn("Dark")).getAttribute("aria-checked")).toBe("true");

    pointer(btn("Auto"), "click");
    await flush(4);
    expect(tab.session.ui.previewColorScheme).toBe("auto");
    expect(control(btn("Dark")).getAttribute("aria-checked")).toBe("false");
  });

  test("non-scheme feature queries keep their toggles, inside the popover", async () => {
    const tab = openTestTab();
    await mountBar(withScheme());

    const toggle = segments("features").find(
      (b) => hintOf(b) === "(prefers-reduced-motion: reduce)",
    )!;
    expect(nameOf(toggle)).toBe("Reduced Motion");
    // A feature is INDEPENDENTLY on or off, so the group is a plain group of pressed toggles —
    // Never a radiogroup, which would say the two queries were mutually exclusive.
    expect(part("features")!.getAttribute("role")).toBe("group");
    expect(control(toggle).getAttribute("aria-pressed")).toBe("false");
    pointer(toggle, "click");
    await flush(4);
    expect(tab.session.ui.featureToggles["--reduced-motion"]).toBe(true);
    expect(
      control(
        segments("features").find((b) => hintOf(b) === "(prefers-reduced-motion: reduce)")!,
      ).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  test("groups a document declares nothing for are absent", async () => {
    openTestTab();
    await mountBar();
    // Bound data is the canvas's own choice, offered wherever a document is edited (§6.9).
    expect(partAll("ctx-group-label").map((el) => el.textContent.trim())).toEqual(["Bound data"]);
  });

  // ─── The language segment ───────────────────────────────────────────────────
  /*
   * A rendering context, not a translation. Jx has no message catalogue, so what these buttons
   * change is `lang`, `dir` and `$locale` — and the group's own sentence says exactly that, which
   * is why the tests assert it: a control that let an author believe the page had been translated
   * would be worse than no control.
   */

  /** A project that declares `locales`, with `path` open. */
  function multilingual(locales: string[], path = "pages/about.json"): Tab {
    resetStudioState({ isSiteProject: true, projectConfig: { i18n: { locales } } });
    const tab = resetWorkspaceWithTab(
      { children: [], tagName: "div" },
      {
        documentPath: path,
        id: "locale-tab",
      },
    );
    tab.capabilities.modes = ["edit", "design", "source"];
    return tab;
  }

  test("there is no language group in a project that declares one language", async () => {
    multilingual(["en"]);
    await mountBar();
    // One declared locale is the same as none for this axis: there is nothing to switch TO.
    expect(group("Language")).toBeNull();
  });

  test("one button per declared locale, each labelled in its own language", async () => {
    multilingual(["en", "fr", "ar"]);
    await mountBar();

    const offered = segments("locales");
    expect(offered.map((b) => nameOf(b))).toEqual(["en", "fr", "ar"].map((t) => localeLabel(t)));
    // The autonym, not the name in the site's language: a reader looking for their own language
    // Scans for their own word for it.
    expect(nameOf(offered[2]!)).not.toBe("Arabic");
  });

  test("the group says what it does and does not do", async () => {
    multilingual(["en", "ar"]);
    await mountBar();
    expect(part("locales")!.getAttribute("title")).toBe(
      "The language this pane renders as — its lang and direction only. The text is whatever file is open.",
    );
  });

  test("a button writes through the command, onto THIS pane's tab", async () => {
    const tab = multilingual(["en", "ar"]);
    await mountBar();

    const arabic = segments("locales").find((b) => nameOf(b) === localeLabel("ar"))!;
    pointer(arabic, "click");
    await flush(4);

    // Through `i18n.switchLocale` — the popover is not the capability, the registry is.
    expect(tab.session.ui.previewLocale).toBe("ar");
    expect(
      nameOf(segments("locales").find((b) => control(b).getAttribute("aria-checked") === "true")!),
    ).toBe(localeLabel("ar"));
  });

  test("the document's own language is the selected one until an author says otherwise", async () => {
    multilingual(["en", "fr"], "pages/fr/a-propos.json");
    await mountBar();

    const offered = segments("locales");
    const french = offered.find((b) => nameOf(b) === localeLabel("fr"))!;
    expect(control(french).getAttribute("aria-checked")).toBe("true");
    // …and it says which one it is, because "no override" is not otherwise visible.
    expect(hintOf(french)).toContain("the language of the file this pane has open");
    expect(hintOf(offered[0]!)).not.toContain("the file this pane has open");
  });

  test("the trigger names the language only when it is not the document's own", async () => {
    const tab = multilingual(["en", "fr"], "pages/fr/a-propos.json");
    await mountBar();
    // A French page in a French pane is not a rendering context worth reporting.
    expect(summary()).toBe("");

    tab.session.ui.previewLocale = "en";
    await flush(4);
    expect(summary()).toBe(localeLabel("en"));
  });

  // The artboard does not draw a tag the project dropped, so the bar must not report it either.
  test("a restored tag the project no longer declares is not reported as the pane's language", async () => {
    const tab = multilingual(["en", "fr"], "pages/fr/a-propos.json");
    tab.session.ui.previewLocale = "ar";
    await mountBar();
    expect(summary()).toBe("");
    const french = segments("locales").find((b) => nameOf(b) === localeLabel("fr"))!;
    expect(control(french).getAttribute("aria-checked")).toBe("true");
  });

  test("the layout switch shows for a site page with a layout and flips showLayout", async () => {
    resetStudioState({ isSiteProject: true });
    const tab = resetWorkspaceWithTab(
      { $layout: "./layouts/base.json", children: [], tagName: "div" },
      { documentPath: "pages/about.json", id: "layout-tab" },
    );
    await mountBar();

    const input = () => part("layout-switch")!.querySelector<HTMLInputElement>("input")!;
    expect(input().getAttribute("role")).toBe("switch");
    expect(input().checked).toBe(true);
    input().dispatchEvent(new Event("change", { bubbles: true }));
    await flush(4);
    expect(tab.session.ui.showLayout).toBe(false);
    // Hidden is not the rest state, so the trigger says so without being opened.
    expect(summary()).toBe("No layout");
    expect(input().checked).toBe(false);

    input().dispatchEvent(new Event("change", { bubbles: true }));
    await flush(4);
    expect(tab.session.ui.showLayout).toBe(true);
  });

  test("no layout switch for a page without one", async () => {
    resetStudioState({ isSiteProject: true });
    resetWorkspaceWithTab({ children: [], tagName: "div" }, { documentPath: "pages/plain.json" });
    await mountBar();
    expect(part("layout-switch")).toBeNull();
  });

  test("Manage contexts… routes to the definition site instead of defining anything", async () => {
    const ran: string[] = [];
    installRegistry(ran);
    openTestTab();
    await mountBar();

    pointer(part("manage")!, "click");
    await flush(4);
    expect(ran).toEqual(["settings.open:contexts"]);
  });

  test("Manage contexts… files a refusal under Context Bar", async () => {
    resetNotifications();
    publishRefusing("settings.open");
    openTestTab();
    await mountBar();
    expect(() => pointer(part("manage")!, "click")).not.toThrow();
    expect(problems.map((r) => [r.source, r.message])).toEqual([["Context Bar", REFUSAL]]);
    resetNotifications();
  });

  test("Manage contexts… is inert, not fatal, before a registry is published", async () => {
    openTestTab();
    await mountBar();
    setActiveRegistry(null);
    expect(() => pointer(part("manage")!, "click")).not.toThrow();
  });

  /**
   * The two panels the axis opens, and the one thing about them this module still owns.
   *
   * Light dismissal, Escape and focus restoration are the PLATFORM's (`popover="auto"`); what the
   * mount owns is that a trigger opens its own panel, that a second press closes it rather than
   * being light-dismissed and reopened by the same gesture, and that a close the platform decided
   * on reaches the flag `canvas.setResolvingOpen` reads.
   */
  describe("the two panels", () => {
    /** Whether the panel behind a trigger is showing, as the trigger itself announces it. */
    function expanded(trigger: string): string | null {
      return control(part(trigger)!).getAttribute("aria-expanded");
    }

    /** A panel, as the kit element states itself: `open`, and the point it was placed at. */
    function panel(kind: string): HTMLElement & { open?: boolean; x?: number; y?: number } {
      return partAll("popover").find((p) => p.dataset.popover === kind)!;
    }

    test("the rendering-context trigger opens its own panel, and a second press closes it", async () => {
      openTestTab();
      await mountBar(withScheme());
      expect(expanded("context-trigger")).toBe("false");

      pointer(part("context-trigger")!, "click");
      await flush(4);
      expect(expanded("context-trigger")).toBe("true");
      expect(panel("context").open).toBe(true);
      // Its own panel, never the one beside it.
      expect(panel("resolving").open).not.toBe(true);

      pointer(part("context-trigger")!, "click");
      await flush(4);
      expect(expanded("context-trigger")).toBe("false");
      expect(panel("context").open).toBe(false);
    });

    test("a panel opens under the control that opened it, at its trailing edge", async () => {
      openTestTab();
      await mountBar(withScheme());
      const trigger = part("context-trigger")!;
      stubRect(trigger, { bottom: 40, height: 20, left: 300, right: 360, top: 20, width: 60 });
      pointer(trigger, "click");
      await flush(4);
      /* Below it, and RIGHT-aligned to it: the three axes sit at the trailing edge of a pane that
         may be half the window wide, so a panel hanging off the left of a trigger 40px from the
         window edge would run off the screen. (A panel with no laid-out width in this DOM is zero
         wide, so its trailing edge and the trigger's are the same number.) */
      expect(panel("context").y).toBe(40);
      expect(panel("context").x).toBe(360);
    });

    test("a close the platform decided on reaches the flag the command reads", async () => {
      resetStudioState({ isSiteProject: true });
      resetWorkspaceWithTab(
        { $paths: { param: "sku", values: ["alpha"] }, children: [], tagName: "div" },
        { documentPath: "pages/products/[sku].json", id: "toggle-param" },
      );
      await mountBar();
      await flush(4);

      pointer(part("resolving-trigger")!, "click");
      await flush(4);
      expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(true);
      expect(expanded("resolving-trigger")).toBe("true");

      /* A light dismiss, an Escape, or a second panel taking the top layer: the platform hides it
         and says so with one `toggle`. Without the mirror the flag would still read "open", and
         the next press would try to close a panel that is already shut. */
      panel("resolving").dispatchEvent(
        Object.assign(new Event("toggle", { bubbles: false }), { newState: "closed" }),
      );
      await flush(4);
      expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(false);
      expect(expanded("resolving-trigger")).toBe("false");

      // …so the press after it OPENS, rather than closing something already closed.
      pointer(part("resolving-trigger")!, "click");
      await flush(4);
      expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(true);
    });

    test("taking the chrome down closes whatever it had open", async () => {
      resetStudioState({ isSiteProject: true });
      resetWorkspaceWithTab(
        { $paths: { param: "sku", values: ["alpha"] }, children: [], tagName: "div" },
        { documentPath: "pages/products/[sku].json", id: "dispose-param" },
      );
      await mountBar();
      await flush(4);
      pointer(part("resolving-trigger")!, "click");
      await flush(4);
      expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(true);

      // A pane that stops having chrome cannot go on having a panel over the stage.
      paneContext.unmount();
      expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(false);
      expect(document.querySelector('[part="popover"][data-popover="resolving"]')).toBeNull();
    });
  });

  test("the popovers are panels the pointer can reach, inside a chrome layer that takes none", async () => {
    // `.pane-chrome` is `pointer-events: none` and handed it to its DIRECT children; a document
    // Root is `display: contents`, so the three surfaces that take the pointer say so themselves.
    openTestTab();
    await mountBar();
    for (const panel of partAll("popover")) {
      expect(panel.getAttribute("popover")).toBe("auto");
      expect(panel.id).toContain("primary");
    }
    expect(partAll("popover")).toHaveLength(2);
  });
});

// ─── "Resolving with…" ────────────────────────────────────────────────────────

describe("resolving with", () => {
  /** What the "resolving with" trigger reads, without the caret glyph beside it. */
  function resolvingLabel(): string {
    return part("resolving-trigger")!.querySelector('[part="label"] span')!.textContent!.trim();
  }

  test("a page renders one picker per route param and auto-selects the first value", async () => {
    resetStudioState({ isSiteProject: true });
    const tab = resetWorkspaceWithTab(
      {
        $paths: { param: "sku", values: ["alpha", "beta"] },
        children: [],
        tagName: "div",
      },
      { documentPath: "pages/products/[sku].json", id: "param-tab" },
    );
    await mountBar();
    await flush(4);

    const picker = select("param")!;
    expect(picker).not.toBeNull();
    expect([...picker.querySelectorAll("option")].map((o) => o.textContent.trim())).toEqual([
      "alpha",
      "beta",
    ]);
    expect(tab.session.ui.previewParams).toEqual({ sku: "alpha" });

    choose(picker, "beta");
    await flush(4);
    expect(tab.session.ui.previewParams).toEqual({ sku: "beta" });
  });

  test("the values live in a popover headed 'resolving with', in a vertical stack", async () => {
    /*
     * They were a row of fields OPEN on the bar, and the argument for that was the screenshot
     * contract: behind a click, typing a test prop costs a second gesture and the manifest's input
     * budget may only ratchet down. The answer is not n text fields on a 28px band that also
     * carries the editor, the view and the rendering context — it is that a transient surface opens
     * by COMMAND, so the shot spends a `cmd` step and the input budget is untouched.
     */
    resetStudioState({ isSiteProject: true });
    resetWorkspaceWithTab(
      { $paths: { param: "sku", values: ["alpha"] }, children: [], tagName: "div" },
      { documentPath: "pages/products/[sku].json", id: "inline-param" },
    );
    await mountBar();
    await flush(4);

    const picker = part("param")!;
    const popover = picker.closest('[part="popover"]');
    expect(popover instanceof HTMLElement ? popover.dataset.popover : undefined).toBe("resolving");
    // The phrase is the popover's group heading, and the fields stack under it.
    expect(
      picker.closest('[part="ctx-group"]')!.querySelector('[part="ctx-group-label"]')!.textContent,
    ).toBe("resolving with");
    // …and the bar itself carries only the trigger.
    expect(part("bar")!.contains(part("resolving-trigger"))).toBe(true);
    expect(part("bar")!.querySelector('[part="param"]')).toBeNull();
  });

  test("the trigger says how many values are set, so the chevron reads before it opens", async () => {
    resetStudioState({ isSiteProject: true });
    const tab = resetWorkspaceWithTab(
      {
        $paths: { param: "sku", values: ["alpha", "beta"] },
        children: [],
        tagName: "div",
      },
      { documentPath: "pages/products/[sku].json", id: "count-param" },
    );
    await mountBar();
    await flush(4);
    expect(resolvingLabel()).toBe("Defaults");

    tab.session.ui.previewParams = { sku: "beta" };
    paneContext.render();
    await flush(4);
    expect(resolvingLabel()).toBe("1 set");
  });

  test("one of Studio's own surfaces resolves with its specimen, and the popover lists its variants", async () => {
    resetStudioState({ projectConfig: { name: "Jx Studio", url: STUDIO_PROJECT_URL } });
    const tab = resetWorkspaceWithTab(
      { children: [], tagName: "div" },
      { documentPath: "src/surfaces/statusbar.json", id: "surface-tab" },
    );
    await mountBar();
    await flush(4);
    expect(resolvingLabel()).toBe("Specimen");
    const variants = partAll("specimen-variant");
    expect(variants.map((el) => el.dataset.value)).toEqual(["default", "no-document"]);
    expect(
      variants.map((el) => el.querySelector('[part="label"] span')?.textContent.trim()),
    ).toEqual(["Default", "no-document"]);
    expect(variants.map((el) => control(el).getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
    ]);
    expect(
      variants[0]!.closest('[part="ctx-group"]')!.querySelector('[part="ctx-group-label"]')!
        .textContent,
    ).toBe("resolving with");

    // A row runs the verb, and the trigger then reads the variant it names.
    variants[1]!.querySelector("button")!.click();
    await flush(4);
    expect(tab.session.ui.specimenVariant).toBe("no-document");
    expect(resolvingLabel()).toBe("no-document");
    expect(
      partAll("specimen-variant").map((el) => control(el).getAttribute("aria-checked")),
    ).toEqual(["false", "true"]);

    // A variant the specimen no longer declares draws the default, so the default reads chosen.
    tab.session.ui.specimenVariant = "retired";
    paneContext.render();
    await flush(4);
    expect(
      partAll("specimen-variant").map((el) => control(el).getAttribute("aria-checked")),
    ).toEqual(["true", "false"]);
  });

  test("the same file in any other project has no specimen group", async () => {
    resetStudioState({ projectConfig: { name: "Site", url: "https://example.com" } });
    resetWorkspaceWithTab(
      { children: [], tagName: "div" },
      { documentPath: "src/surfaces/statusbar.json", id: "not-a-surface" },
    );
    await mountBar();
    await flush(4);
    expect(part("resolving-trigger")).toBeNull();
    expect(partAll("specimen-variant")).toEqual([]);
  });

  test("canvas.setResolvingOpen is the door the camera and the keyboard use", async () => {
    // A transient surface opens by command, not by clicking — otherwise the one shot that types a
    // Test value would need a CSS selector, which the shot contract forbids outright.
    resetStudioState({ isSiteProject: true });
    resetWorkspaceWithTab(
      { $paths: { param: "sku", values: ["alpha"] }, children: [], tagName: "div" },
      { documentPath: "pages/products/[sku].json", id: "cmd-param" },
    );
    await mountBar();
    await flush(4);
    expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(false);

    void activeRegistry()!.run("canvas.setResolvingOpen", {});
    await flush(4);
    expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(true);
    // Idempotent, and `{ open: false }` closes through the same record rather than a second id.
    void activeRegistry()!.run("canvas.setResolvingOpen", {});
    expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(true);
    void activeRegistry()!.run("canvas.setResolvingOpen", { open: false });
    expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(false);
  });

  test("a pane with no chrome at all is closed, rather than answering for another pane's panel", async () => {
    // The mount owns the answer; a pane that has no mount has no panel to be open.
    await mountBar();
    expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(false);
    expect(() => paneContext.setResolvingOpen(PRIMARY_PANE, true)).not.toThrow();
    expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(false);
  });

  test("no pickers for a page without params", async () => {
    resetStudioState({ isSiteProject: true });
    resetWorkspaceWithTab({ children: [], tagName: "div" }, { documentPath: "pages/simple.json" });
    await mountBar();
    expect(part("param")).toBeNull();
    expect(part("resolving-trigger")).toBeNull();
  });

  test("a component renders one test-value field per prop, writing its state value", async () => {
    const tab = resetWorkspaceWithTab(
      {
        children: [{ tagName: "h3", textContent: "${state.title}" }],
        state: {
          count: { default: 3, type: "number" },
          greet: { $prototype: "Function", body: "" },
          title: "Hello",
        },
        tagName: "x-card",
      },
      { documentPath: "components/x-card.json", id: "comp-tab" },
    );
    await mountBar();

    const fields = partAll("prop");
    expect(fields.map((f) => f.dataset.propName)).toEqual(["count", "title"]);
    // The screenshot manifest addresses this field by region; the id survives the move.
    expect(fields[0]!.dataset.jxRegion).toBe("pane.primary/prop:count");
    const inputOf = (f: HTMLElement) => f.querySelector<HTMLInputElement>("input")!;
    expect(inputOf(fields[0]!).getAttribute("placeholder")).toBe("count");

    choose(inputOf(fields[1]!), "Test drive");
    await flush(4);
    // A test value IS the state value set for the canvas: one store, which the Data panel shows.
    expect(tab.session.ui.stateValues).toEqual({ title: "Test drive" });

    choose(inputOf(fields[0]!), "7");
    await flush(4);
    expect(tab.session.ui.stateValues).toEqual({ count: 7, title: "Test drive" });
    // The trigger counts the props that hold one.
    expect(part("resolving-trigger")?.textContent).toContain("2 set");
  });

  test("clearing the last prop field clears its state value", async () => {
    const tab = resetWorkspaceWithTab(
      { children: [], state: { title: "Hello" }, tagName: "x-card" },
      { documentPath: "components/x-card.json", id: "comp-clear" },
    );
    tab.session.ui.stateValues = { title: "Test drive" };
    await mountBar();

    const field = part("prop")!.querySelector<HTMLInputElement>("input")!;
    expect(field.value).toBe("Test drive");
    choose(field, "");
    await flush(4);
    expect(tab.session.ui.stateValues).toEqual({});
  });

  test("an entry that fetches its value offers no test value", async () => {
    resetWorkspaceWithTab(
      {
        children: [],
        state: { feed: { $src: "./feed.js", default: [] }, title: "Hello" },
        tagName: "x-card",
      },
      { documentPath: "components/x-card.json", id: "comp-src" },
    );
    await mountBar();
    expect(partAll("prop").map((f) => f.dataset.propName)).toEqual(["title"]);
  });

  test("no prop fields for a component whose state holds no plain data", async () => {
    resetWorkspaceWithTab(
      { children: [], state: { fn: { $prototype: "Function", body: "" } }, tagName: "x-bare" },
      { documentPath: "components/x-bare.json" },
    );
    await mountBar();
    expect(part("prop")).toBeNull();
  });
});

// ─── Zoom is not this bar's ───────────────────────────────────────────────────

/* Zoom and Fit used to float over the canvas as a pod this surface drew. They are the status bar's
   ZOOM field now (`statusbar-zoom.test.ts`), which follows the focused pane, so the pane context bar
   draws nothing for them in ANY mode: a second copy over the stage is the chrome duplication the
   budget exists to prevent. */
describe("zoom", () => {
  test("is drawn by no mode of the bar: no pod, no stepper, no percentage, no Fit", async () => {
    const tab = openTestTab();
    for (const mode of ["edit", "design", "stylebook", "git-diff", "source"]) {
      tab.session.ui.canvasMode = mode;
      paneContext.unmount();
      await mountBar(ctxInMode(mode));
      expect(part("pod"), mode).toBeNull();
      expect(part("zoom-label"), mode).toBeNull();
      expect(part("zoom-in"), mode).toBeNull();
      expect(part("fit"), mode).toBeNull();
    }
  });

  test("the bar's controls are the three axes, the leading slot and Export, and no zoom control", async () => {
    openTestTab();
    await mountBar(ctxInMode("design"));
    expect(labels().some((name) => /zoom/i.test(name))).toBe(false);
  });

  test("a zoom write repaints nothing here: the bar does not track either scale", async () => {
    const tab = openTestTab();
    await mountBar(ctxInMode("design"));
    const before = root.innerHTML;
    tab.session.ui.zoom = 3;
    tab.session.ui.editZoom = 2;
    await flush(4);
    expect(root.innerHTML).toBe(before);
  });
});

// ─── The mode action ──────────────────────────────────────────────────────────

describe("download and upload", () => {
  test("show in the Grid view too, where the beside menu is gone", async () => {
    const tab = openTestTab();
    tab.capabilities.modes = ["grid", "source"];
    await mountBar(ctxInMode("grid"));
    expect(hasBtn("Download")).toBe(true);
    expect(hasBtn("Upload")).toBe(true);
    expect(hasBtn("Show code, diff or layout beside")).toBe(false);
  });

  test("keep their names where a narrow pane drops their words", async () => {
    const tab = openTestTab();
    tab.capabilities.modes = ["grid", "source"];
    await mountBar(ctxInMode("source"));
    for (const name of ["download", "upload"]) {
      const inner = part(name)!.querySelector('[part="control"]')!;
      expect(inner.getAttribute("aria-label")!.toLowerCase()).toBe(name);
    }
  });

  test("are absent when the tab is not a file", async () => {
    const tab = openTestTab();
    tab.documentPath = null;
    await mountBar(ctxInMode("source"));
    expect(hasBtn("Download")).toBe(false);
  });

  test("show in the Code view of a file, and invoke ctx.downloadFile / ctx.uploadFile", async () => {
    const tab = openTestTab();
    const ctx = ctxInMode("source");
    await mountBar(ctx);
    pointer(btn("Download"), "click");
    expect(ctx.downloadFile).toHaveBeenCalledTimes(1);
    pointer(btn("Upload"), "click");
    expect(ctx.uploadFile).toHaveBeenCalledTimes(1);
    expect(ctx.downloadFile).toHaveBeenCalledWith(tab);

    paneContext.unmount();
    await mountBar(ctxInMode("design"));
    expect(hasBtn("Download")).toBe(false);
    expect(hasBtn("Upload")).toBe(false);
  });
});

// ─── Two bars, two panes ──────────────────────────────────────────────────────

/**
 * The bar is drawn ONCE PER PANE, and every control in it must write the pane it was drawn for.
 *
 * Every case above mounts one host, and one host is precisely the configuration in which "this
 * pane's tab" and "the focused tab" cannot disagree. Nine controls resolved their target through
 * `updateUi`/`ctx.setCanvasMode`, both of which opened with `activeTab.value`, so the unfocused bar
 * was a fully live remote control for the OTHER pane's document — and nothing in the suite, the
 * type checker or the pane-singleton guard could see it.
 */
describe("two bars, two panes", () => {
  let sideHost: HTMLElement;

  const WITH_MD: ReturnType<Ctx["parseMediaEntries"]> = {
    baseWidth: 1200,
    featureQueries: [],
    sizeBreakpoints: [{ name: "md", query: "(min-width: 768px)", type: "min", width: 768 }],
  };

  /** One tab per pane, both bars attached. `[primaryTab, sideTab]`; focus lands on the side. */
  async function twoBars(ctx: Ctx): Promise<[Tab, Tab]> {
    const home = openTestTab(SCHEME_MEDIA);
    const away = openTab({
      capabilities: { modes: ["edit", "design", "source"] },
      // `$media` on BOTH: `canvas.setBreakpoint` reads the document it is addressing, which for the
      // Side bar is the side pane's — and that is exactly the fact this describe block exists for.
      document: {
        $media: SCHEME_MEDIA,
        children: [{ tagName: "p", textContent: "Away" }],
        tagName: "div",
      },
      documentPath: "/project/away.json",
      id: "pane-context-away",
    });
    expect(splitRight()?.id).toBe(SECONDARY_PANE);
    paneContext.mount(root, ctx);
    paneContext.attachPaneChromeHost(SECONDARY_PANE, sideHost);
    await flush(8);
    return [home, away];
  }

  beforeEach(() => {
    sideHost = document.createElement("div");
    document.body.append(sideHost);
  });

  afterEach(() => {
    sideHost.remove();
  });

  test("each bar carries its own region, so a shot of one never crops the other", async () => {
    await twoBars(makeCtx());
    expect(part("bar")!.dataset.jxRegion).toBe("pane.primary/context");
    expect(part("bar", sideHost)!.dataset.jxRegion).toBe(`pane.${SECONDARY_PANE}/context`);
    expect(part("pod", sideHost)).toBeNull();
  });

  test("each bar's popovers carry their own ids — one pane's trigger cannot open the other's panel", async () => {
    await twoBars(makeCtx());
    const ids = (host: HTMLElement) => partAll("popover", host).map((p) => p.id);
    expect(ids(root)).toEqual(["pane-context-primary-context", "pane-context-primary-resolving"]);
    expect(ids(sideHost)).toEqual([
      `pane-context-${SECONDARY_PANE}-context`,
      `pane-context-${SECONDARY_PANE}-resolving`,
    ]);
  });

  test("the SIDE bar's size control writes the side pane's tab, not the focused one", async () => {
    const [home, away] = await twoBars(makeCtx({ parseMediaEntries: mock(() => WITH_MD) }));
    // Focus is the side pane after the split, so this is the case that used to look right. Move
    // It to the primary: the bar being clicked is then the one the keyboard is NOT in.
    focusPane(PRIMARY_PANE);
    await flush(4);

    pointer(btn("Md", sideHost), "click");
    await flush(4);

    expect(away.session.ui.activeMedia).toBe("md");
    expect(home.session.ui.activeMedia ?? null).toBeNull();
    console.log(
      `[pane-context] clicked "Md" in the SIDE bar: primary.activeMedia=` +
        `${JSON.stringify(home.session.ui.activeMedia ?? null)} ` +
        `side.activeMedia=${JSON.stringify(away.session.ui.activeMedia)} ` +
        `(focus=${workspace.activePaneId})`,
    );
  });

  test("the SIDE bar's Editor picker moves the side pane's tab", async () => {
    const [home, away] = await twoBars(makeCtx());
    focusPane(PRIMARY_PANE);
    await flush(4);

    pointer(btn("Code", sideHost), "click");
    await flush(4);

    expect(away.session.ui.canvasMode).toBe("source");
    expect(home.session.ui.canvasMode).not.toBe("source");
    console.log(
      `[pane-context] chose Code in the SIDE Editor picker: primary.canvasMode=` +
        `${home.session.ui.canvasMode} side.canvasMode=${away.session.ui.canvasMode}`,
    );
  });

  test("Download appears in the bar of the pane that is in Code — and in no other", async () => {
    const [home, away] = await twoBars(makeCtx());
    home.session.ui.canvasMode = "source";
    away.session.ui.canvasMode = "design";
    paneContext.render();
    await flush(4);

    expect(part("download")).not.toBeNull();
    expect(part("download", sideHost)).toBeNull();
    console.log(
      `[pane-context] primary=source side=design → Download in primary bar: ` +
        `${part("download") !== null}, in side bar: ${part("download", sideHost) !== null}`,
    );

    // And the other way round, with focus left where it is: the answer follows the DOCUMENT.
    home.session.ui.canvasMode = "design";
    away.session.ui.canvasMode = "source";
    paneContext.render();
    await flush(4);
    expect(part("download")).toBeNull();
    expect(part("download", sideHost)).not.toBeNull();
  });

  test("the SIDE bar's Design segment leaves the primary's mode alone", async () => {
    const [home, away] = await twoBars(makeCtx());
    home.session.ui.canvasMode = "edit";
    away.session.ui.canvasMode = "edit";
    paneContext.render();
    await flush(4);

    pointer(btn("Design", sideHost), "click");
    await flush(4);

    expect(away.session.ui.canvasMode).toBe("design");
    expect(home.session.ui.canvasMode).toBe("edit");
  });

  test("the SIDE bar's resolving panel is the side pane's, and the primary's stays shut", async () => {
    resetStudioState({ isSiteProject: true });
    await twoBars(makeCtx());
    paneContext.setResolvingOpen(SECONDARY_PANE, true);
    expect(paneContext.isResolvingOpen(SECONDARY_PANE)).toBe(false);
    // Neither document declares route params or props, so neither bar draws a trigger to open —
    // Which is the honest answer, and the one a per-pane handle can give.
    expect(paneContext.isResolvingOpen(PRIMARY_PANE)).toBe(false);
  });
});
