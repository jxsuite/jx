/**
 * The jump bar — one address, every step of it a command, in the status bar's DOCUMENT field.
 *
 * The bar's contract is what it CANNOT do as much as what it can: it has no click handler that
 * names behaviour, it never renders a step it invented, it never leaves a hole in the chain, and it
 * contributes no command of its own. The two half-breadcrumbs it merged are asserted gone in
 * `statusbar.test.ts` (the ancestor trail) and `pane-context.test.ts` (the second Back).
 *
 * The bar is a Jx document now (`surfaces/jump-bar.json`), so every assertion here names a ROLE, a
 * `part` or a region — never a class, of which the surface emits none — and the menu a chevron
 * opens is the kit's, `surfaces/menu.ts`, addressed by `jx-menu-item` rather than by a popover
 * selector of its own.
 */
import { flush, resetStudioState, resetWorkspaceWithTab, stubRect } from "./harness";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mountShellTree } from "../src/shell/tree";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  PRIMARY_PANE,
  SECONDARY_PANE,
  closeAllTabs,
  focusPane,
  openTab,
  splitRight,
} from "../src/workspace/workspace";
import { setPaneDerivation } from "../src/workspace/pane-derive";
import { setProjectState } from "../src/store";
import { initLayers } from "../src/ui/layers";
import {
  JUMP_BAR_REGION,
  aboveOpener,
  attachJumpBarHost,
  crumbSiblings,
  documentLabel,
  dismissJumpMenu,
  jumpSegments,
  mountJumpBar,
  renderJumpBar,
  selectionCrumbs,
  unmountJumpBar,
} from "../src/panels/jump-bar";
import { appCommandSet } from "../src/commands/app-commands";
import { setActiveRegistry } from "../src/commands/active-registry";
import { createCommandRegistry } from "../src/commands/registry";
import { makeContext } from "../src/commands/context";
import type { CommandContext } from "../src/commands/context";
import type { AnyCommand } from "../src/commands/registry";

let host: HTMLElement;

beforeAll(() => {
  for (const id of ["layer-popover", "layer-modal", "layer-dialog", "layer-toast"]) {
    const layer = document.createElement("div");
    layer.id = id;
    document.body.append(layer);
  }
  initLayers();
  host = document.createElement("div");
  host.id = "jump-bar-host";
  document.body.append(host);
});

let ctx: CommandContext = makeContext({ document: { open: true } });
const ran: { id: string; args: unknown }[] = [];

/** One command record, as bare as the registry allows: the bar must not care what it does. */
function stub(id: string, title: string, level: AnyCommand["level"]): AnyCommand {
  return {
    category: "View",
    id,
    level,
    run: (_c, args) => {
      ran.push({ args, id });
    },
    title,
  };
}

/** Every id the bar can name. Pass a subset to prove what an absent record does. */
const BAR_IDS = ["palette.openFiles", "selection.set"] as const;

function buildRegistry(ids: readonly string[] = BAR_IDS) {
  const registry = createCommandRegistry({ getContext: () => ctx });
  registry.registerAll(
    [
      stub("palette.openFiles", "Go to File…", "application"),
      stub("selection.set", "Select Element", "document"),
    ].filter((command) => ids.includes(command.id)),
  );
  return registry;
}

beforeEach(() => {
  closeAllTabs();
  setProjectState(null);
  ran.length = 0;
  ctx = makeContext({ document: { open: true } });
  setActiveRegistry(buildRegistry());
});

afterEach(async () => {
  unmountJumpBar();
  dismissJumpMenu();
  setActiveRegistry(null);
  await flush();
  document.querySelector("#layer-popover")?.replaceChildren();
});

/**
 * Mount the bar and let its document settle.
 *
 * A mounted surface takes more turns than a lit render did: the mount resolves, then the keyed
 * `$map` reconciles, then the `$switch` inside each step does. Three is what that costs.
 */
async function paint(into: HTMLElement = host): Promise<void> {
  attachJumpBarHost(into);
  mountJumpBar();
  await flush(3);
}

/** Every match of `selector` under `root` that is an HTML element, the only kind with `click()`. */
function htmlElements(root: ParentNode, selector: string): HTMLElement[] {
  return [...root.querySelectorAll(selector)].filter((el) => el instanceof HTMLElement);
}

/** The first HTML element matching `selector`, or a failure naming what the surface did not draw. */
function htmlElement(root: ParentNode, selector: string): HTMLElement {
  const el = root.querySelector(selector);
  if (!(el instanceof HTMLElement)) {
    throw new TypeError(`no HTML element matches ${selector}`);
  }
  return el;
}

const bar = (into: HTMLElement = host) => into.querySelector('nav[part="bar"]');
const crumbs = (into: HTMLElement = host) =>
  [...into.querySelectorAll('[part="crumb"]')].map((e) => e.textContent.trim());
const kinds = (into: HTMLElement = host) =>
  [...into.querySelectorAll<HTMLElement>("[data-jump-kind]")].map((e) => e.dataset.jumpKind);
const menuRows = () =>
  [...document.querySelectorAll("#layer-popover jx-menu-item")].map((e) =>
    e.querySelector('[part="label"]')?.textContent.trim(),
  );

// ─── Pure helpers ─────────────────────────────────────────────────────────────

describe("documentLabel", () => {
  test("strips the project root, which the PROJECT field to its left already names", () => {
    resetStudioState({ name: "Site", projectRoot: "/home/k/site" });
    expect(documentLabel("/home/k/site/pages/index.json")).toBe("pages/index.json");
  });

  test("leaves a path outside the root alone, and names an unsaved document", () => {
    resetStudioState({ name: "Site", projectRoot: "/home/k/site" });
    expect(documentLabel("/elsewhere/x.json")).toBe("/elsewhere/x.json");
    expect(documentLabel(null)).toBe("Untitled");
  });
});

describe("selectionCrumbs", () => {
  test("one crumb per NODE, with the path that selects it", () => {
    const doc = {
      children: [{ children: [{ tagName: "li" }], tagName: "ul" }],
      tagName: "div",
    };
    expect(selectionCrumbs(doc, ["children", 0, "children", 0])).toEqual([
      { label: "ul", path: ["children", 0] },
      { label: "li", path: ["children", 0, "children", 0] },
    ]);
  });

  test("a repeater's lone `map` segment does not break the pairing", () => {
    const doc = {
      children: [{ $prototype: "Array", map: { tagName: "article" } }],
      tagName: "div",
    };
    expect(selectionCrumbs(doc, ["children", 0, "map"]).map((crumb) => crumb.label)).toEqual([
      "Repeater",
      "article",
    ]);
  });

  test("falls back to `tag`, then to a bracketed index", () => {
    const doc = { children: [{ tag: "h2" }, {}], tagName: "div" };
    expect(selectionCrumbs(doc, ["children", 0])[0]!.label).toBe("h2");
    expect(selectionCrumbs(doc, ["children", 1])[0]!.label).toBe("[1]");
  });

  test("a `cases` step is named by its case key", () => {
    const doc = { cases: { warm: {} }, tagName: "div" };
    expect(selectionCrumbs(doc, ["cases", "warm"])[0]!.label).toBe("warm");
  });
});

describe("crumbSiblings", () => {
  const doc = {
    children: [
      { $id: "lede", tagName: "p" },
      { children: [{ tagName: "li" }], tagName: "ul" },
      "a bare text child",
    ],
    tagName: "div",
  };

  test("every sibling is a `selection.set`, labelled the way the Outline labels it", () => {
    const trail = selectionCrumbs(doc, ["children", 1]);
    expect(crumbSiblings(doc, trail, 0)).toEqual([
      { args: { path: ["children", 0] }, command: "selection.set", label: "lede" },
      { args: { path: ["children", 1] }, command: "selection.set", current: true, label: "ul" },
    ]);
  });

  test("a text child is not addressable, so it is not offered", () => {
    const trail = selectionCrumbs(doc, ["children", 0]);
    expect(crumbSiblings(doc, trail, 0).map((choice) => choice.label)).toEqual(["lede", "ul"]);
  });

  test("a `cases` step offers its sibling cases", () => {
    const switchDoc = { cases: { cold: { tagName: "b" }, warm: { tagName: "i" } }, tagName: "div" };
    const trail = selectionCrumbs(switchDoc, ["cases", "warm"]);
    expect(crumbSiblings(switchDoc, trail, 0).map((choice) => choice.args!.path)).toEqual([
      ["cases", "cold"],
      ["cases", "warm"],
    ]);
  });

  test("a repeater template has no siblings — there is exactly one of it", () => {
    const repeaterDoc = {
      children: [{ $prototype: "Array", map: { tagName: "article" } }],
      tagName: "div",
    };
    const trail = selectionCrumbs(repeaterDoc, ["children", 0, "map"]);
    expect(crumbSiblings(repeaterDoc, trail, 1)).toEqual([]);
  });

  test("an index past the end of the trail asks about nothing, and answers nothing", () => {
    expect(crumbSiblings(doc, [], 0)).toEqual([]);
  });

  test("a `cases` step whose parent has no cases object answers nothing", () => {
    expect(
      crumbSiblings({ tagName: "div" }, [{ label: "warm", path: ["cases", "warm"] }], 0),
    ).toEqual([]);
  });
});

// ─── The address ──────────────────────────────────────────────────────────────

describe("jumpSegments", () => {
  test("no tab is no address", () => {
    expect(jumpSegments(null)).toEqual([]);
  });

  test("the address starts at the file, and the file segment is the file picker", () => {
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "/p/pages/index.json" });
    // No project segment: the status bar's PROJECT field sits directly to the left and names it.
    expect(
      jumpSegments(tab).map((segment) => [segment.kind, segment.label, segment.command]),
    ).toEqual([["file", "pages/index.json", "palette.openFiles"]]);
  });

  test("a virtual tab is named as its chip names it, never 'Untitled · Not saved to disk yet'", () => {
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    closeAllTabs();
    const doc = { children: [], tagName: "div" };
    const home = openTab({ document: doc, documentPath: null, id: "workspace://content" });
    const [homeSegment] = jumpSegments(home);
    expect(homeSegment?.label).toBe("Content");
    expect(homeSegment?.title).toBe("The Content workspace's home, a view rather than a file");
    const grid = openTab({
      document: structuredClone(doc),
      documentPath: null,
      id: "grid://pages",
    });
    expect(jumpSegments(grid)[0]?.label).toBe("Pages · grid");
    expect(jumpSegments(grid)[0]?.title).not.toContain("Not saved");
    // Only a genuinely new document is untitled.
    const fresh = openTab({ document: structuredClone(doc), documentPath: null, id: "new-1" });
    expect(jumpSegments(fresh)[0]).toMatchObject({
      label: "Untitled",
      title: "Not saved to disk yet",
    });
  });

  test("with no project open the address still starts at the file", () => {
    const tab = resetWorkspaceWithTab();
    expect(jumpSegments(tab)[0]!.kind).toBe("file");
  });

  test("the selection's ancestors follow the file, leaf last, each a `selection.set`", () => {
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    const tab = resetWorkspaceWithTab({
      children: [{ children: [{ $id: "first", tagName: "li" }], tagName: "ul" }],
      tagName: "div",
    });
    tab.session.selection = [["children", 0, "children", 0]];
    const segments = jumpSegments(tab);
    expect(segments.map((segment) => segment.kind)).toEqual(["file", "node", "node"]);
    // An ancestor prints its compact tag; the LEAF prints the Outline's label, which is where an
    // An author's `$id` shows up there — the one fact the status bar used to add beside it.
    expect(segments.at(-2)!.label).toBe("ul");
    expect(segments.at(-1)!.label).toBe("first");
    expect(segments.at(-1)!.args).toEqual({ path: ["children", 0, "children", 0] });
    expect(segments.at(-1)!.command).toBe("selection.set");
  });

  test("only the PRIMARY of a multi-selection is addressed — a path names one node", () => {
    const tab = resetWorkspaceWithTab({
      children: [{ tagName: "h1" }, { tagName: "p" }],
      tagName: "div",
    });
    tab.session.selection = [
      ["children", 0],
      ["children", 1],
    ];
    expect(jumpSegments(tab).at(-1)!.args).toEqual({ path: ["children", 1] });
  });

  test("the address holds ONE document — there is no sub-document chain to walk", () => {
    // The bar used to emit a `subdocument` segment per `session.documentStack` frame, each one a
    // `document.setStackLevel` you could click back to. Nothing in `src/` ever pushed a frame, so
    // The chain was always length one and the whole apparatus drew this. A tab holds a document;
    // Drilling in opens a tab of its own.
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "/p/index.json" });
    const segments = jumpSegments(tab);
    expect(segments.map((segment) => [segment.kind, segment.label, segment.command])).toEqual([
      ["file", "index.json", "palette.openFiles"],
    ]);
    expect(segments.some((segment) => segment.args)).toBe(false);
    // Read as plain strings: "subdocument" is outside JumpSegmentKind, which is the point.
    const segmentKinds: readonly string[] = segments.map((segment) => segment.kind);
    expect(segmentKinds.includes("subdocument")).toBe(false);
  });

  test("a logic editor is the leaf, and it takes no selection under it", () => {
    const tab = resetWorkspaceWithTab({ children: [{ tagName: "p" }], tagName: "div" });
    tab.session.selection = [["children", 0]];
    tab.session.ui.editingFunction = { defName: "greet", type: "def" };
    expect(jumpSegments(tab).at(-1)).toEqual({
      choices: [],
      command: null,
      kind: "editor",
      label: "ƒ greet",
    });
    expect(jumpSegments(tab).some((segment) => segment.kind === "node")).toBe(false);
  });

  test("an event handler and a formula name their key, with their own sigil", () => {
    const tab = resetWorkspaceWithTab();
    tab.session.ui.editingFunction = { eventKey: "onclick", type: "event" };
    expect(jumpSegments(tab).at(-1)!.label).toBe("ƒ onclick");
    // A document's own module has neither an entry nor an event: it is named by its side.
    tab.session.ui.editingFunction = { side: "client", type: "script" };
    expect(jumpSegments(tab).at(-1)!.label).toBe("ƒ script");
    tab.session.ui.editingFunction = { side: "server", type: "script" };
    expect(jumpSegments(tab).at(-1)!.label).toBe("ƒ server script");
    tab.session.ui.editingFunction = { type: "mystery" };
    expect(jumpSegments(tab).at(-1)!.label).toBe("ƒ editor");
    tab.session.ui.editingFunction = null;
    tab.session.ui.editingFormula = { defName: "total", type: "def" };
    expect(jumpSegments(tab).at(-1)!.label).toBe("fx total");
  });

  test("a node with siblings offers them; the only child of its parent offers nothing", () => {
    const tab = resetWorkspaceWithTab({
      children: [{ children: [{ tagName: "li" }, { tagName: "li" }], tagName: "ul" }],
      tagName: "div",
    });
    tab.session.selection = [["children", 0, "children", 0]];
    const segments = jumpSegments(tab);
    expect(segments.at(-1)!.choices).toHaveLength(2);
    // `ul` IS the root's only child, so its segment has one "alternative" — not a choice.
    expect(segments.at(-2)!.choices).toHaveLength(1);
  });
});

// ─── Rendering ────────────────────────────────────────────────────────────────

describe("the rendered bar", () => {
  test("prints nothing at all with no tab open — and no dead band under the welcome screen", async () => {
    await paint();
    // The document stays mounted and states its own emptiness: the next tab open is one
    // Assignment away, and re-mounting would cost a frame of blank chrome.
    expect(bar()!.hasAttribute("hidden")).toBe(true);
    expect(crumbs()).toEqual([]);
  });

  test("prints one crumb per segment, separated, the leaf last", async () => {
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    const tab = resetWorkspaceWithTab(
      { children: [{ children: [{ tagName: "li" }], tagName: "ul" }], tagName: "div" },
      { documentPath: "/p/index.json" },
    );
    tab.session.selection = [["children", 0, "children", 0]];
    await paint();
    expect(bar()!.hasAttribute("hidden")).toBe(false);
    expect(crumbs()).toEqual(["index.json", "ul", "li"]);
    expect(kinds()).toEqual(["file", "node", "node"]);
    expect(host.querySelectorAll('[part="separator"]')).toHaveLength(2);
  });

  test("the address reads at the breadcrumb step of the type scale", () => {
    // The root names its step rather than inheriting it from `#statusbar`. `--jx-text-sm` is the
    // 11px the status bar already sets, so the declaration changes no crumb's size.
    // Every crumb, separator and chevron takes it through `font: inherit`, so none can drift off it.
    const source = readFileSync(
      join(resolve(import.meta.dir, "..", "src"), "surfaces", "jump-bar.json"),
      "utf8",
    );
    const surface = JSON.parse(source);
    expect(surface.style.fontSize).toBe("var(--jx-text-sm)");
    expect(surface.style['& [part="crumb"]'].font).toBe("inherit");
    expect(surface.style['& [part="alternatives"]'].font).toBe("inherit");
  });

  /* THE BAR ASKS ABOUT THE FOCUSED PANE. `jumpSegments` takes the derivation as an argument — the
     tests above prove it turns Open into Keep — and the focused-pane projection is where the
     argument comes from. Passing `null` there compiles, keeps every `jumpSegments` test green, and
     draws a following pane's address as an ordinary one: Open Files where Keep This Document
     belongs, and no way to stop the follow from the one control that is always on screen. */
  test("the bar addresses the FOCUSED pane, with that pane's derivation", async () => {
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    resetWorkspaceWithTab({ children: [], tagName: "div" }, { documentPath: "/p/index.json" });
    openTab({ document: { tagName: "div" }, documentPath: "/p/side.json", id: "side" });
    expect(splitRight()?.id).toBe(SECONDARY_PANE);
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

    const registry = buildRegistry();
    registry.registerAll([stub("pane.pin", "Keep This Document", "document")]);
    setActiveRegistry(registry);

    /* Read off the crumb's TITLE, which is `${command.title} — requires …` or `${command.title}`:
       the verb is the observable, and the bar deliberately carries no `data-command` for a test to
       read instead. */
    const fileCrumbTitle = () =>
      [...host.querySelectorAll('[part="crumb"]')]
        .map((el) => el.getAttribute("title") ?? "")
        .find((title) => title.includes("index.json"));
    focusPane(SECONDARY_PANE);
    await paint();
    expect(fileCrumbTitle()).toContain("Keep This Document");
    // Focus moves, and the one bar follows it: the pane that owns the document still offers Open.
    focusPane(PRIMARY_PANE);
    await flush(3);
    expect(fileCrumbTitle()).not.toContain("Keep This Document");
  });

  test("the bar is one addressable region, not a CSS selector the camera has to know", async () => {
    resetWorkspaceWithTab();
    await paint();
    // The status bar's DOCUMENT field: the trail took the place of the path, view and save word.
    expect(JUMP_BAR_REGION).toBe("statusbar/document");
    expect(host.querySelector('[data-jx-region="statusbar/document"]')).not.toBeNull();
  });

  test("a crumb click RUNS its command with its args — there is no bespoke handler", async () => {
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    const tab = resetWorkspaceWithTab({
      children: [{ children: [{ tagName: "li" }], tagName: "ul" }],
      tagName: "div",
    });
    tab.session.selection = [["children", 0, "children", 0]];
    await paint();
    const buttons = htmlElements(host, 'button[part="crumb"]');
    buttons[0]!.click();
    buttons[1]!.click();
    expect(ran).toEqual([
      { args: {}, id: "palette.openFiles" },
      { args: { path: ["children", 0] }, id: "selection.set" },
    ]);
  });

  test("a crumb's tooltip is the record's own title, never a second wording", async () => {
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    resetWorkspaceWithTab();
    await paint();
    expect(host.querySelector('button[part="crumb"]')!.getAttribute("title")).toContain(
      "Go to File…",
    );
  });

  test("a step whose command is unregistered becomes a READOUT — the chain keeps no hole", async () => {
    setActiveRegistry(buildRegistry(["palette.openFiles"]));
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    const tab = resetWorkspaceWithTab(
      { children: [{ tagName: "p" }], tagName: "div" },
      { documentPath: "/p/index.json" },
    );
    tab.session.selection = [["children", 0]];
    await paint();
    // Both steps are still there; only the node step lost its button. The status bar drops an item
    // With no command — an address may not, because a gap in it is a lie about containment.
    expect(crumbs()).toEqual(["index.json", "p"]);
    expect(host.querySelectorAll('button[part="crumb"]')).toHaveLength(1);
    expect(host.querySelectorAll('span[part="crumb"]')).toHaveLength(1);
  });

  test("no registry at all still prints the address, as readouts", async () => {
    setActiveRegistry(null);
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    resetWorkspaceWithTab(undefined, { documentPath: "/p/index.json" });
    await paint();
    expect(crumbs()).toEqual(["index.json"]);
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  test("a disabled command renders a disabled crumb carrying the record's own `requires`", async () => {
    const registry = createCommandRegistry({ getContext: () => ctx });
    registry.register({
      ...stub("palette.openFiles", "Go to File…", "application"),
      enablement: () => false,
      requires: "an open project",
    });
    setActiveRegistry(registry);
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    resetWorkspaceWithTab();
    await paint();
    const button = htmlElement(host, 'button[part="crumb"]');
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.title).toContain("requires an open project");
  });

  test("the leaf is marked as where you are, and is still a control", async () => {
    const tab = resetWorkspaceWithTab({ children: [{ tagName: "p" }], tagName: "div" });
    tab.session.selection = [["children", 0]];
    await paint();
    expect(host.querySelector('[part="crumb"][aria-current]')?.textContent.trim()).toBe("p");
  });
});

describe("a segment's alternatives", () => {
  async function openFirstMenu() {
    const tab = resetWorkspaceWithTab({
      children: [
        {
          children: [
            { $id: "one", tagName: "li" },
            { $id: "two", tagName: "li" },
          ],
          tagName: "ul",
        },
      ],
      tagName: "div",
    });
    tab.session.selection = [["children", 0, "children", 0]];
    await paint();
    htmlElement(host, '[part="alternatives"]').click();
    await flush(3);
    return tab;
  }

  test("a chevron appears only where there is more than one place to go", async () => {
    await openFirstMenu();
    // The file and `ul` have no alternatives; only the leaf `li` does.
    expect(host.querySelectorAll('[part="alternatives"]')).toHaveLength(1);
  });

  test("the alternatives button is named by its title and hides its glyph", async () => {
    await openFirstMenu();
    const button = htmlElement(host, '[part="alternatives"]');
    expect(button.getAttribute("title")).not.toBe("");
    expect(button.hasAttribute("aria-label")).toBe(false);
    expect(button.querySelector('[aria-hidden="true"]')?.textContent).toBe("⌃");
  });

  test("the menu lists the siblings and marks the one you are on", async () => {
    await openFirstMenu();
    expect(menuRows()).toEqual(["one", "two"]);
    const rows = [...document.querySelectorAll("#layer-popover jx-menu-item")];
    expect(rows.map((row) => row.getAttribute("role"))).toEqual(["menuitemradio", "menuitemradio"]);
    expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    expect(rows.map((row) => row.querySelector("[part='check']")!.hasAttribute("hidden"))).toEqual([
      false,
      true,
    ]);
  });

  test("choosing a sibling is `selection.set` with THAT sibling's path", async () => {
    await openFirstMenu();
    const rows = htmlElements(document, "#layer-popover jx-menu-item");
    rows[1]!.click();
    await flush();
    expect(ran).toEqual([{ args: { path: ["children", 0, "children", 1] }, id: "selection.set" }]);
    // Choosing dismisses: a menu left open over the surface it just moved is a second answer.
    expect(document.querySelector("#layer-popover jx-menu")).toBeNull();
  });

  test("the menu hangs ABOVE its chevron — the bar is the window's floor", async () => {
    await openFirstMenu();
    expect(document.querySelector("#layer-popover jx-menu")).not.toBeNull();
    const anchor = document.createElement("button");
    stubRect(anchor, { left: 120.4, top: 976 });
    expect(aboveOpener(anchor, new DOMRect(0, 0, 0, 200))).toEqual({ x: 120, y: 776 });
    // A menu taller than the room above it is pinned to the top edge rather than cut off there.
    expect(aboveOpener(anchor, new DOMRect(0, 0, 0, 2000))).toEqual({ x: 120, y: 0 });
  });

  test("opening a second menu closes the first", async () => {
    await openFirstMenu();
    htmlElement(host, '[part="alternatives"]').click();
    await flush(3);
    expect(document.querySelectorAll("#layer-popover jx-menu")).toHaveLength(1);
  });

  test("a click away closes it, and the bar forgets it", async () => {
    await openFirstMenu();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await flush();
    expect(document.querySelector("#layer-popover jx-menu")).toBeNull();
    // Forgotten, not merely hidden: re-opening must not leave the first slot in the layer.
    htmlElement(host, '[part="alternatives"]').click();
    await flush(3);
    expect(document.querySelectorAll("#layer-popover jx-menu")).toHaveLength(1);
  });

  test("a repaint closes it — a menu of siblings for a node no longer on the bar is a lie", async () => {
    const tab = await openFirstMenu();
    expect(document.querySelector("#layer-popover jx-menu")).not.toBeNull();
    tab.session.selection = [];
    await flush(3);
    expect(document.querySelector("#layer-popover jx-menu")).toBeNull();
  });

  test("unmounting closes it too", async () => {
    await openFirstMenu();
    unmountJumpBar();
    await flush();
    expect(document.querySelector("#layer-popover jx-menu")).toBeNull();
  });
});

describe("mountJumpBar", () => {
  test("repaints when the address changes", async () => {
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    const tab = resetWorkspaceWithTab(
      { children: [{ tagName: "p" }], tagName: "div" },
      { documentPath: "/p/index.json" },
    );
    await paint();
    expect(crumbs()).toEqual(["index.json"]);
    tab.session.selection = [["children", 0]];
    await flush(3);
    expect(crumbs()).toEqual(["index.json", "p"]);
  });

  test("repaints when a takeover editor opens", async () => {
    const tab = resetWorkspaceWithTab();
    await paint();
    tab.session.ui.editingFormula = { defName: "total", type: "def" };
    await flush(3);
    expect(crumbs()).toContain("fx total");
  });

  test("is idempotent — a second mount replaces the effect rather than stacking one", async () => {
    const tab = resetWorkspaceWithTab({ children: [{ tagName: "p" }], tagName: "div" });
    attachJumpBarHost(host);
    mountJumpBar();
    mountJumpBar();
    await flush(3);
    tab.session.selection = [["children", 0]];
    await flush(3);
    expect(host.querySelectorAll('nav[part="bar"]')).toHaveLength(1);
  });

  test("re-attaching the same host keeps the painted bar", async () => {
    resetWorkspaceWithTab(undefined, { documentPath: "/p/index.json" });
    await paint();
    const painted = bar();
    attachJumpBarHost(host);
    await flush(3);
    expect(bar()).toBe(painted);
  });

  test("a host taken away before its document finished mounting stays empty", async () => {
    // The status bar re-hands its slot when its own document re-mounts, which can land inside the
    // Mount's await. The late mount must take itself down rather than paint into a dead slot.
    resetWorkspaceWithTab(undefined, { documentPath: "/p/index.json" });
    attachJumpBarHost(host);
    attachJumpBarHost(null);
    await flush(3);
    expect(bar()).toBeNull();
    expect(host.childElementCount).toBe(0);
  });

  test("unmount stops the repaint and empties the host", async () => {
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    const tab = resetWorkspaceWithTab(
      { children: [{ tagName: "p" }], tagName: "div" },
      { documentPath: "/p/index.json" },
    );
    await paint();
    unmountJumpBar();
    // The host is empty, so nothing is left to repaint into.
    tab.session.selection = [["children", 0]];
    await flush(3);
    expect(crumbs()).toEqual([]);
  });

  test("renderJumpBar before a mount is a no-op, not a crash", () => {
    unmountJumpBar();
    resetWorkspaceWithTab();
    expect(() => {
      renderJumpBar();
    }).not.toThrow();
  });

  test("the effect may start before the host arrives, and paints the moment it does", async () => {
    resetStudioState({ name: "My Site", projectRoot: "/p" });
    resetWorkspaceWithTab(undefined, { documentPath: "/p/index.json" });
    mountJumpBar();
    await flush();
    expect(crumbs()).toEqual([]);
    attachJumpBarHost(host);
    await flush(3);
    expect(crumbs()).toEqual(["index.json"]);
  });
});

// ─── The wiring ───────────────────────────────────────────────────────────────

describe("the bar is wired to the app, not to a stub", () => {
  test("every id the bar can name is a record the app actually registers", () => {
    // Eleven features once shipped reachable from nothing (tests/reachability.ts). A bar built
    // Entirely out of command ids is only as real as the registry behind it, so this asserts
    // Against the APP's set — not the three stubs the rest of this file uses.
    const ids = new Set(appCommandSet().map((command) => command.id));
    expect([...BAR_IDS].filter((id) => !ids.has(id))).toEqual([]);
  });

  test("the bar contributes no command of its own — every id belongs to another surface", () => {
    // It used to declare `document.setStackLevel`, whose enablement read a `documentStack` nothing
    // Could push onto: a palette entry permanently disabled, for a stack with no way in. Both are
    // Gone, and a bar that only NAMES commands is the shape the header claims.
    expect(appCommandSet().some((command) => command.id === "document.setStackLevel")).toBe(false);
    const source = readFileSync(
      join(resolve(import.meta.dir, "..", "src"), "panels", "jump-bar.ts"),
      "utf8",
    );
    expect(source).not.toContain("jumpBarCommands");
  });

  test("the chevron opens the KIT menu, not a second list of its own", () => {
    // A second list of actions is a defect (studio-ui-guidelines.md §12.5). The flow projects rows
    // And hands them to `surfaces/menu.ts`; the panel, the caret, typeahead and Escape are that
    // Surface's.
    const source = readFileSync(
      join(resolve(import.meta.dir, "..", "src"), "panels", "jump-bar.ts"),
      "utf8",
    );
    expect(source).toContain('import { openMenu } from "../surfaces/menu"');
    expect(source).not.toContain("renderPopover");
    expect(source).not.toContain("lit-html");
  });

  test("the bootstrap mounts the bar, and the status bar hands it a slot", async () => {
    // `app-commands-composition.test.ts` guards the projection; this guards the other half — a
    // Surface nothing mounts is exactly as unreachable as a command nothing registers.
    const src = (...parts: string[]) =>
      readFileSync(join(resolve(import.meta.dir, "..", "src"), ...parts), "utf8");
    // The trail is the status bar's DOCUMENT field, so the status bar owns its lifecycle: the
    // Bootstrap mounts the status bar, and the status bar mounts and unmounts the trail.
    expect(src("studio.ts")).toContain("mountStatusbar();");
    const statusbarFlow = src("surfaces", "statusbar.ts");
    expect(statusbarFlow).toContain("mountJumpBar();");
    expect(statusbarFlow).toContain("unmountJumpBar();");
    // The status bar's document draws the empty slot, and its flow hands that slot over.
    expect(src("surfaces", "statusbar.json")).toContain('"part": "trail"');
    expect(src("surfaces", "statusbar.ts")).toContain(
      "attachJumpBarHost(host.querySelector<HTMLElement>('[part=\"trail\"]'))",
    );
    /* And no pane draws a bar of its own any more: the pane grid's cells have no jump box, and
       the frame has no `#jump-bar` row. */
    expect(src("surfaces", "pane-grid.json")).not.toContain('"part": "jump"');
    const frame = document.createElement("div");
    await mountShellTree(frame);
    expect(frame.querySelector("#pane-grid")).not.toBeNull();
    expect(frame.querySelector("#jump-bar")).toBeNull();
  });
});

describe("a segment's alternatives: open state", () => {
  test("the button's aria-expanded follows its menu", async () => {
    const tab = resetWorkspaceWithTab({
      children: [{ children: [{ tagName: "li" }, { tagName: "li" }], tagName: "ul" }],
      tagName: "div",
    });
    tab.session.selection = [["children", 0, "children", 0]];
    await paint();
    const button = htmlElement(host, '[part="alternatives"]');
    expect(button.getAttribute("aria-expanded")).toBe("false");
    button.click();
    await flush(3);
    expect(htmlElement(host, '[part="alternatives"]').getAttribute("aria-expanded")).toBe("true");
    document.querySelector<HTMLElement>("#layer-popover jx-menu-item[data-command-id]")!.click();
    await flush(3);
    expect(htmlElement(host, '[part="alternatives"]').getAttribute("aria-expanded")).toBe("false");
  });
});
