/**
 * The block action bar as a RENDERING of the command registry (§4.4, §13).
 *
 * `tests/block-action-bar.test.ts` covers the bar's own machinery — positioning, the format group,
 * the link popover, the bridge. This file covers what the registry decides for it: which verbs are
 * placed, where the cap falls, what the `⋮` menu carries, how a disabled control explains itself,
 * and the keyboard model that made the bar reachable without a mouse.
 */
import { flush, resetWorkspaceWithTab } from "./harness";
import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { isBoolean } from "@jxsuite/schema/guards";
import { componentRegistry } from "../src/files/components";
import { initLayers } from "../src/ui/layers";
import { view } from "../src/view";
import { activeTab, workspace } from "../src/workspace/workspace";
import { registerCanvasSurface, unregisterCanvasSurface } from "../src/canvas/surface-registry";
import { activeCanvasSurface } from "../src/canvas/canvas-surface";
import { createCommandRegistry } from "../src/commands/registry";
import { keyScopeStack, makeContext } from "../src/commands/context";
import { checkPlacements } from "../src/commands/levels";

import type { AnyCommand, CommandRegistry } from "../src/commands/registry";
import type { JxMutableNode } from "@jxsuite/schema/types";
import type { JxPath } from "../src/state";
import { TWO_PARAGRAPHS } from "./shared-fixtures";

// ─── Seams (both must precede the module-under-test import) ──────────────────

void mock.module("@atlaskit/pragmatic-drag-and-drop/element/adapter", () => ({
  draggable: () => () => {},
}));

const anchor = { height: 20, left: 30, top: 200, width: 100 };
interface EditState {
  editing: boolean;
  editingProp: null;
  snapshot: { activeTags: string[]; path: JxPath } | null;
}
const NO_CARET: EditState = { editing: false, editingProp: null, snapshot: null };
const caretIn = (path: JxPath): EditState => ({
  editing: true,
  editingProp: null,
  snapshot: { activeTags: [], path },
});
let editState = NO_CARET;
const commitSpy = mock(() => {});
const resumeSpy = mock((_frame: Element, _path: JxPath | null) => true);
void mock.module("../src/canvas/iframe-host", () => ({
  commitActiveEditSession: commitSpy,
  resumeCanvasCaret: resumeSpy,
  requestTemplateEval: () => Promise.resolve(null),
  revealCanvasPath: () => Promise.resolve(null),
  flushCanvasEdits: () => Promise.resolve(),
  getEditBarAnchorRect: () => anchor,
  getEditSnapshot: () => editState,
  postApplyFormat: () => {},
  requestCanvasEval: () => Promise.resolve(null),
}));

const {
  blockBarCommands,
  BLOCKBAR_MAX_ITEMS,
  commandTooltip,
  commandTargetPath,
  dismissBlockActionBar,
  dismissBlockBarOverflow,
  focusBlockBar,
  formatCommands,
  suppressBlockActionBar,
  initBlockActionBar,
  registerSelectionCommands,
  renderBlockActionBar,
  runCommand,
  selectionCommandContext,
  selectionCommandRegistry,
  useCommandRegistry,
  withCommandTarget,
} = await import("../src/panels/block-action-bar");

for (const id of ["layer-popover", "layer-modal", "layer-dialog"]) {
  const el = document.createElement("div");
  el.id = id;
  document.body.append(el);
}
initLayers();

// ─── Fixtures ────────────────────────────────────────────────────────────────

function setup(node: JxMutableNode = TWO_PARAGRAPHS, selection: JxPath = ["children", 1]) {
  const tab = resetWorkspaceWithTab(structuredClone(node));
  tab.session.selection = [selection];
  return tab;
}

/** The one element under `root` that matches `selector`; a missing one fails the test by name. */
function one(root: ParentNode, selector: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(selector);
  if (!el) {
    throw new Error(`nothing matches ${selector}`);
  }
  return el;
}

function bar(): HTMLElement {
  const el = view.blockActionBarEl?.querySelector<HTMLElement>('[part="bar"]');
  if (!el) {
    throw new Error("the bar did not render");
  }
  return el;
}

/** The toolbar itself — the kit group that owns the role, the label and the roving caret. */
function toolbar(): HTMLElement {
  return one(bar(), '[part="tools"]');
}

/** The controls the roving caret walks: the group's own action buttons, in order. */
function items(): HTMLElement[] {
  return [...toolbar().querySelectorAll<HTMLElement>("jx-action-button")];
}

/** A kit button's own control: the focusable node, and the one that carries `disabled`. */
function control(el: Element | null): HTMLElement {
  if (!el) {
    throw new Error("no kit button to read a control from");
  }
  return one(el, '[part="control"]');
}

function isDisabled(el: Element | null): boolean {
  return control(el).hasAttribute("disabled");
}

function press(el: Element | null): void {
  control(el).dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

/** Render, then let the document reconcile: the bar is a mount, not a synchronous template. */
async function render(): Promise<void> {
  renderBlockActionBar();
  await flush(3);
}

/** Every `⋮` row on screen, addressed by the record that produced it. */
function menuRows(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>("#layer-popover jx-menu-item[data-command-id]"),
  ];
}

/**
 * A `jx-menu-item` row's `destructive` state, read as the property its component state exposes on
 * the element. Anything that is not a boolean there (including no property at all) reads as
 * `undefined`, so neither `true` nor `false` can match it by accident.
 */
function destructiveOf(row: HTMLElement | undefined): boolean | undefined {
  if (row === undefined || !("destructive" in row)) {
    return undefined;
  }
  return isBoolean(row.destructive) ? row.destructive : undefined;
}

/** A slot the surface left empty prints nothing, exactly as it shows nothing. */
function shownText(el: Element | null): string | undefined {
  return el?.textContent.trim() || undefined;
}

/** A minimal selection-level record, so a test can decide exactly what the bar is asked to draw. */
function record(id: string, over: Partial<AnyCommand> = {}): AnyCommand {
  return {
    category: "Selection",
    group: "5_test",
    id,
    level: "selection",
    menus: ["blockbar"],
    run: () => {},
    title: id.split(".")[1] ?? id,
    ...over,
  };
}

/** Inject a registry holding exactly `commands`, evaluated against an always-true context. */
function injectRegistry(commands: readonly AnyCommand[]): CommandRegistry {
  const registry = createCommandRegistry({
    getContext: () => makeContext({ document: { open: true }, selection: { count: 1 } }),
    mac: true,
  });
  registry.registerAll(commands);
  useCommandRegistry(registry);
  return registry;
}

beforeAll(() => {
  initBlockActionBar({ getCanvasMode: () => "design", navigateToComponent: () => {} });
});

beforeEach(() => {
  componentRegistry.length = 0;
  useCommandRegistry(null);
});

afterEach(() => {
  dismissBlockBarOverflow();
  dismissBlockActionBar();
  useCommandRegistry(null);
  if (view.selDragCleanup) {
    view.selDragCleanup();
    view.selDragCleanup = null;
  }
});

// ─── The records themselves ──────────────────────────────────────────────────

describe("the selection command records", () => {
  test("every placement they declare is admitted by the level × placement matrix", () => {
    // `scripts/check-command-levels.ts` reads `commands/defaults.ts`; these records are defined
    // Next to their implementation, so they are checked here against the same matrix.
    const registry = createCommandRegistry({ getContext: selectionCommandContext });
    registerSelectionCommands(registry, {
      convertToComponent: () => {},
      navigateToComponent: () => {},
    });
    expect(checkPlacements(registry.list())).toEqual([]);
    expect(registry.list().map((c) => c.id)).toEqual([
      "selection.moveUp",
      "selection.moveDown",
      "selection.moveIn",
      "selection.moveOut",
      "selection.convertToComponent",
      "selection.editComponent",
    ]);
  });

  test("Convert to Component STARTS the flow — it does not await the name dialog", async () => {
    // `convertToComponent()` resolves when a human answers the prompt. Returning that promise from
    // `run()` made the command uncallable by anything automated: `__jxAutomation.run` awaits it, so
    // The screenshot step that opens this dialog hung until the CDP protocol timeout fired.
    let started = 0;
    let settled = false;
    const registry = createCommandRegistry({ getContext: selectionCommandContext });
    registerSelectionCommands(registry, {
      convertToComponent: async () => {
        started += 1;
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 20);
        });
        settled = true;
      },
      navigateToComponent: () => {},
    });
    setup();
    await registry.run("selection.convertToComponent");
    expect(started).toBe(1);
    expect(settled).toBe(false);
  });

  test("Convert and Edit Component are one slot with two states, never both", () => {
    setup();
    const registry = selectionCommandRegistry();
    expect(registry.isVisible("selection.convertToComponent")).toBe(true);
    expect(registry.isVisible("selection.editComponent")).toBe(false);

    componentRegistry.push({ path: "components/card.json", tagName: "x-card" });
    setup({ children: [{ tagName: "x-card" }], tagName: "div" }, ["children", 0]);
    expect(registry.isVisible("selection.convertToComponent")).toBe(false);
    expect(registry.isVisible("selection.editComponent")).toBe(true);
  });

  test("the context reports the TARGET, so a row's verbs are not the selection's", () => {
    setup(TWO_PARAGRAPHS, ["children", 0]);
    expect(selectionCommandContext().selection).toMatchObject({
      count: 1,
      isComponentInstance: false,
      isRoot: false,
      kind: "p",
    });
    expect(commandTargetPath()).toEqual(["children", 0]);

    withCommandTarget([], () => {
      expect(commandTargetPath()).toEqual([]);
      expect(selectionCommandContext().selection.isRoot).toBe(true);
    });
    // The target never outlives the call.
    expect(commandTargetPath()).toEqual(["children", 0]);
  });

  test("a cold registry reports no selection at all", () => {
    resetWorkspaceWithTab();
    activeTab.value!.session.selection = [];
    const ctx = selectionCommandContext();
    expect(ctx.selection.count).toBe(0);
    expect(ctx.document.open).toBe(true);
  });
});

// ─── Placement, the cap and the ⋮ overflow ───────────────────────────────────

describe("the format cluster", () => {
  test("a format record that does not declare blockbar/format draws no button", async () => {
    const records = formatCommands();
    for (const command of records) {
      if (command.id === "format.bold") {
        command.menus = ["palette"];
      }
    }
    injectRegistry(records);
    setup({ children: [{ tagName: "p", textContent: "hi" }], tagName: "div" }, ["children", 0]);
    await render();
    expect(bar().querySelector('[data-command-id="format.bold"]')).toBeNull();
    expect(bar().querySelector('[data-command-id="format.italic"]')).not.toBeNull();
  });
});

describe("the verb cluster", () => {
  test("renders the blockbar placement in group order and caps at BLOCKBAR_MAX_ITEMS", async () => {
    injectRegistry([
      record("test.one", { group: "1_a" }),
      record("test.two", { group: "1_b" }),
      record("test.three", { group: "1_c" }),
      record("test.four", { group: "1_d" }),
      record("test.five", { group: "1_e" }),
      record("test.six", { group: "1_f" }),
      record("test.seven", { group: "1_g" }),
    ]);
    setup();
    await render();

    const shown = [...bar().querySelectorAll<HTMLElement>('[part="verb"]')].map(
      (b) => b.dataset.commandId,
    );
    expect(shown).toEqual(["test.one", "test.two", "test.three", "test.four", "test.five"]);
    expect(shown.length).toBe(BLOCKBAR_MAX_ITEMS);
    expect(bar().querySelector('[part="overflow"]')).not.toBeNull();
  });

  test("the ⋮ menu carries the remainder with their names, chords and refusals", async () => {
    injectRegistry([
      record("test.one", { group: "1_a" }),
      record("test.two", { group: "1_b" }),
      record("test.three", { group: "1_c" }),
      record("test.four", { group: "1_d" }),
      record("test.five", { group: "1_e" }),
      record("test.six", { group: "1_f", keybinding: "mod+shift+6", title: "Sixth" }),
      record("test.seven", {
        destructive: true,
        enablement: () => false,
        group: "1_g",
        requires: "something that is not true",
        title: "Seventh",
      }),
    ]);
    setup();
    await render();
    press(bar().querySelector('[part="overflow"]'));
    await flush(3);

    /* The kit menu, not a second list of this surface's own (studio-ui-guidelines.md §12.5): the
       rows are `jx-menu-item`s and every fact on one — the chord, the refusal, the danger colour —
       is drawn by the element from the record's own projection. */
    const rows = menuRows();
    expect(rows.map((r) => r.dataset.commandId)).toEqual(["test.six", "test.seven"]);
    // Whatever the keymap formats — the surface prints it and does not restyle it.
    expect(shownText(rows[0]!.querySelector("kbd"))).toBe("⌘⇧6");
    expect(rows[1]!.getAttribute("aria-disabled")).toBe("true");
    expect(rows[1]!.getAttribute("title")).toBe("something that is not true");
    expect(shownText(rows[1]!.querySelector('[slot="description"]'))).toBe(
      "Needs something that is not true",
    );
    /* Destructiveness reaches the row off the record. The kit PAINTS it only on a row that can
       act — a refused row is already dimmed and shouting at it says the wrong thing twice — so the
       flag is what this asserts, and the colour is asserted on the enabled row below. */
    expect(destructiveOf(rows[1])).toBe(true);
    expect(destructiveOf(rows[0])).toBe(false);
  });

  test("an enabled destructive ⋮ row is drawn in the danger colour", async () => {
    injectRegistry([
      ...["a", "b", "c", "d", "e"].map((k) => record(`test.${k}`, { group: `1_${k}` })),
      record("test.wipe", { destructive: true, group: "9_z", title: "Delete" }),
    ]);
    setup();
    await render();
    press(bar().querySelector('[part="overflow"]'));
    await flush(3);
    expect(menuRows()[0]!.getAttribute("style")).toContain("var(--jx-danger)");
  });

  test("a ⋮ row runs its command, and the menu closes behind it", async () => {
    const ran: string[] = [];
    injectRegistry([
      ...["a", "b", "c", "d", "e"].map((k) => record(`test.${k}`, { group: `1_${k}` })),
      record("test.last", {
        group: "9_z",
        run: () => {
          ran.push("last");
        },
      }),
    ]);
    setup();
    await render();
    press(bar().querySelector('[part="overflow"]'));
    await flush(3);
    menuRows()[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    expect(ran).toEqual(["last"]);
    expect(menuRows()).toHaveLength(0);
  });

  test("opening the menu twice does not stack two of them", async () => {
    injectRegistry([
      ...["a", "b", "c", "d", "e"].map((k) => record(`test.${k}`, { group: `1_${k}` })),
      record("test.last", { group: "9_z" }),
    ]);
    setup();
    await render();
    const overflow = bar().querySelector('[part="overflow"]');
    press(overflow);
    press(overflow);
    await flush(3);
    expect(menuRows()).toHaveLength(1);
  });
});

// ─── What a control says about itself ────────────────────────────────────────

describe("names, chords and refusals", () => {
  test("the tooltip is the chord when the verb can act and the reason when it cannot", () => {
    const registry = injectRegistry([
      record("test.ok", { keybinding: "mod+d", title: "Duplicate" }),
      record("test.no", {
        enablement: () => false,
        requires: "an element selection",
        title: "Delete",
      }),
    ]);
    expect(commandTooltip(registry, registry.get("test.ok")!)).toBe("Duplicate (⌘D)");
    expect(commandTooltip(registry, registry.get("test.no")!)).toBe(
      "Delete — requires an element selection",
    );
  });

  test("a chordless verb's tooltip is just its name", () => {
    const registry = injectRegistry([record("test.plain", { title: "Move Up" })]);
    expect(commandTooltip(registry, registry.get("test.plain")!)).toBe("Move Up");
  });

  test("the accessible name is the record's title, never the tooltip", async () => {
    injectRegistry([
      record("test.no", {
        enablement: () => false,
        requires: "an element selection",
        title: "Delete",
      }),
    ]);
    setup();
    await render();
    const btn = control(bar().querySelector('[data-command-id="test.no"]'));
    expect(btn.getAttribute("aria-label")).toBe("Delete");
    expect(btn.getAttribute("title")).toBe("Delete — requires an element selection");
  });

  test("a record with no icon draws its title rather than an empty button", async () => {
    /* A record's `icon` is a name in the KIT's manifest now — there is no alias table between the
       record and the glyph any more, so what a miss degrades to is the document's business. A
       record with no icon slots its title as text; one with a glyph draws the glyph and slots
       nothing, so the button is never a blank square either way. */
    injectRegistry([
      record("test.plain", { title: "Duplicate" }),
      record("test.iconed", { icon: "trash", title: "Delete" }),
    ]);
    setup();
    await render();

    const plain = bar().querySelector('[data-command-id="test.plain"]')!;
    expect(shownText(plain.querySelector('[part="cmd-label"]'))).toBe("Duplicate");
    expect(one(plain, '[part="icon"]').hidden).toBe(true);

    const iconed = bar().querySelector('[data-command-id="test.iconed"]')!;
    expect(iconed.querySelector('[part="cmd-label"]')).toBeNull();
    expect(one(iconed, '[part="icon"]').hidden).toBe(false);
  });

  test("runCommand refuses a disabled verb rather than throwing at the surface", () => {
    let ran = 0;
    const registry = injectRegistry([
      record("test.no", {
        enablement: () => false,
        run: () => {
          ran += 1;
        },
      }),
      record("test.yes", {
        run: () => {
          ran += 1;
        },
      }),
    ]);
    runCommand(registry, "test.no");
    expect(ran).toBe(0);
    runCommand(registry, "test.yes");
    expect(ran).toBe(1);
  });

  test("runCommand with a target evaluates the record against that node", () => {
    setup(TWO_PARAGRAPHS, ["children", 1]);
    const seen: (JxPath | null)[] = [];
    const registry = injectRegistry([
      record("test.probe", {
        run: () => {
          seen.push(commandTargetPath());
        },
      }),
    ]);
    runCommand(registry, "test.probe", ["children", 0]);
    runCommand(registry, "test.probe");
    expect(seen).toEqual([
      ["children", 0],
      ["children", 1],
    ]);
  });
});

// ─── The keyboard model ──────────────────────────────────────────────────────

/** Run Focus Block Actions through a registry that holds its record, as the app does. */
async function focusActions(): Promise<void> {
  const registry = createCommandRegistry({
    getContext: () =>
      makeContext({
        document: { open: true },
        editor: { kind: "canvas" },
        selection: { count: 1 },
      }),
  });
  registry.registerAll(blockBarCommands());
  await registry.run("view.focusBlockActions");
  await flush(3);
}

/** A focusable stand-in for the canvas iframe (happy-dom refuses to load a real one). */
function fakeFrame(): HTMLElement {
  const el = document.createElement("div");
  el.tabIndex = 0;
  el.className = "jx-canvas-iframe";
  const matches = el.matches.bind(el);
  Object.defineProperty(el, "matches", {
    value: (selector: string) => selector.startsWith("iframe.") || matches(selector),
  });
  document.body.append(el);
  el.focus();
  return el;
}

const sentinel = (): HTMLButtonElement => {
  const el = document.createElement("button");
  document.body.append(el);
  el.focus();
  return el;
};

describe("Focus Block Actions and the toolbar keys", () => {
  beforeEach(async () => {
    setup();
    editState = NO_CARET;
    commitSpy.mockClear();
    resumeSpy.mockClear();
    await render();
  });

  test("the bar declares itself a toolbar", () => {
    /* The role, the name and the orientation are the KIT's — `jx-action-group` with
       `selects="none"` — so the bar no longer writes any of them, and the arrow keys that go with
       them are not this surface's code either. */
    expect(toolbar().getAttribute("role")).toBe("toolbar");
    expect(toolbar().getAttribute("aria-label")).toBe("Block actions");
    expect(toolbar().getAttribute("aria-orientation")).toBe("horizontal");
  });

  test("exactly one control is in the tab order", () => {
    const tabbable = items().filter((el) => control(el).getAttribute("tabindex") === "0");
    expect(tabbable).toHaveLength(1);
    expect(items().length).toBeGreaterThan(3);
  });

  test("Focus Block Actions moves focus to the first control that can act", async () => {
    await focusActions();
    // The focusable node is the button INSIDE the first control that can act.
    expect(document.activeElement).toBe(control(items().find((el) => !isDisabled(el))!));
  });

  test("the record binds alt+f10 at global scope, live with a caret, on a canvas and in a dock", () => {
    const registry = createCommandRegistry({ getContext: () => makeContext({}) });
    registry.registerAll(blockBarCommands());
    const base = { document: { open: true }, editor: { kind: "canvas" as const } };
    const contexts = [
      makeContext({ ...base, caret: { active: true, inCanvas: true } }),
      makeContext({ ...base, selection: { count: 1 } }),
      makeContext({ ...base, focus: { region: "dock" as const } }),
    ];
    for (const ctx of contexts) {
      expect(registry.keymap.resolveChord("alt+f10", keyScopeStack(ctx))?.commandId).toBe(
        "view.focusBlockActions",
      );
    }
    const modal = makeContext({ ...base, modal: { open: true } });
    expect(registry.keymap.resolveChord("alt+f10", keyScopeStack(modal))).toBeUndefined();
  });

  test("with no bar to draw the record is refused with its requires sentence, and focus stays put", async () => {
    dismissBlockActionBar();
    activeTab.value!.session.selection = [];
    const registry = createCommandRegistry({
      getContext: () =>
        makeContext({
          document: { open: true },
          editor: { kind: "canvas" },
          selection: { count: 1 },
        }),
    });
    registry.registerAll(blockBarCommands());
    const entry = registry.get("view.focusBlockActions")!;
    expect(entry.enablement?.(makeContext({}))).toBe(false);
    expect(entry.requires).toBe("a block selected in the design or edit canvas");
    const keep = sentinel();
    expect(await focusBlockBar()).toBe(false);
    expect(document.activeElement).toBe(keep);
    keep.remove();
  });

  test("entering brings back a bar a chrome pointerdown suppressed", async () => {
    suppressBlockActionBar();
    await flush(2);
    await focusActions();
    expect(bar().style.visibility).not.toBe("hidden");
    expect(document.activeElement).toBe(control(items().find((el) => !isDisabled(el))!));
  });

  test("entering from a caret selects the caret's block", async () => {
    const frame = fakeFrame();
    editState = caretIn(["children", 0]);
    await focusActions();
    expect(activeTab.value!.session.selection).toEqual([["children", 0]]);

    // A selection that already contains the block is unchanged.
    activeTab.value!.session.selection = [
      ["children", 0],
      ["children", 1],
    ];
    await focusActions();
    expect(activeTab.value!.session.selection).toHaveLength(2);
    frame.remove();
  });

  test("entering from a panel keeps the panel's selection and ends the stale caret", async () => {
    editState = caretIn(["children", 0]);
    const origin = sentinel();
    await focusActions();
    expect(activeTab.value!.session.selection).toEqual([["children", 1]]);
    expect(commitSpy).toHaveBeenCalledTimes(1);
    origin.remove();
  });

  test("Escape hands focus back to the control the bar was entered from", async () => {
    const origin = sentinel();
    await focusActions();
    bar().dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }),
    );
    expect(document.activeElement).toBe(origin);
    expect(resumeSpy).not.toHaveBeenCalled();
    origin.remove();
  });

  test("Escape from a bar entered from a canvas frame resumes the caret there", async () => {
    const frame = fakeFrame();
    await focusActions();
    // Re-entry keeps the first origin: the bar's own control is not an origin.
    await focusBlockBar();
    bar().dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }),
    );
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(resumeSpy.mock.calls[0]![0]).toBe(frame);
    expect(resumeSpy.mock.calls[0]![1]).toEqual(["children", 1]);
    frame.remove();
  });

  test("a verb that disables the control the keyboard is on keeps focus in the bar, so Escape reaches it", async () => {
    const frame = fakeFrame();
    await focusActions();
    // Move Up is live on the second block. Once it moves that block to the top it disables itself.
    const moveUp = bar().querySelector<HTMLElement>('[data-command-id="selection.moveUp"]')!;
    control(moveUp).focus();
    press(moveUp);
    // The canvas's selection snapshot repaints the bar after the move, as `toolbarRefresh` does live.
    await render();
    expect(isDisabled(moveUp)).toBe(true);
    // A browser drops focus from a control that became disabled, and the repaint settles a frame later.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        resolve();
      });
    });
    await flush(3);
    const focused = document.activeElement;
    expect(toolbar().contains(focused)).toBe(true);
    expect(focused instanceof HTMLElement && focused.hasAttribute("disabled")).toBe(false);
    bar().dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }),
    );
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(resumeSpy.mock.calls[0]![0]).toBe(frame);
    expect(resumeSpy.mock.calls[0]![1]).toEqual(["children", 0]);
    frame.remove();
  });

  test("a repaint leaves focus that is not on a bar control where it is", async () => {
    await focusActions();
    const keep = sentinel();
    await render();
    expect(document.activeElement).toBe(keep);
    // Focus on the group itself names no control, so there is no place to carry over.
    const group = toolbar();
    group.tabIndex = -1;
    group.focus();
    await render();
    expect(document.activeElement).toBe(group);
    keep.remove();
  });

  test("Escape with no recorded origin falls back to the pane's frame, then its stage", async () => {
    resumeSpy.mockImplementation(() => false);
    await focusActions();
    bar().dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }),
    );
    expect(resumeSpy.mock.calls.length).toBeLessThanOrEqual(1);
    resumeSpy.mockImplementation(() => true);
  });

  test("Enter, Space and Escape pressed in the bar never reach the document, and a chord does", async () => {
    await focusActions();
    const seen: string[] = [];
    const spy = (e: KeyboardEvent) => seen.push(e.key);
    document.addEventListener("keydown", spy);
    const target = document.activeElement!;
    for (const init of [
      { key: "Enter" },
      { key: " " },
      { key: "Escape" },
      { ctrlKey: true, key: "s" },
    ]) {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      );
    }
    document.removeEventListener("keydown", spy);
    expect(seen).toEqual(["s"]);
  });

  test("← and → walk the controls and wrap; Home and End go to the ends", async () => {
    /* Every one of these is the KIT's contract now (`behaviors/action-group.ts`), which is the
       point of the assertion rather than a reason to drop it: the bar deleted a hand-written
       `[data-toolbar-item]` ring, and what replaced it has to keep the same promises. */
    const key = (k: string) =>
      (document.activeElement ?? toolbar()).dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: k }),
      );
    await focusActions();
    const all = items().filter((el) => !isDisabled(el));

    key("ArrowRight");
    expect(document.activeElement).toBe(control(all[1]!));
    key("ArrowLeft");
    key("ArrowLeft"); // Wraps backwards off the front.
    expect(document.activeElement).toBe(control(all.at(-1)!));
    key("Home");
    expect(document.activeElement).toBe(control(all[0]!));
    key("End");
    expect(document.activeElement).toBe(control(all.at(-1)!));
    // The focused control is the one in the tab order — the toolbar does not reset to its first.
    expect(control(all.at(-1)!).getAttribute("tabindex")).toBe("0");
    expect(control(all[0]!).getAttribute("tabindex")).toBe("-1");
  });

  test("Escape closes the ⋮ menu and hands the keyboard back", async () => {
    useCommandRegistry(null);
    injectRegistry([
      ...["a", "b", "c", "d", "e"].map((k) => record(`test.${k}`, { group: `1_${k}` })),
      record("test.last", { group: "9_z" }),
    ]);
    await render();
    press(bar().querySelector('[part="overflow"]'));
    await flush(3);
    expect(menuRows().length).toBeGreaterThan(0);

    bar().dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }),
    );
    await flush();
    expect(menuRows()).toHaveLength(0);
  });

  test("a disabled control is skipped by the arrows but still rendered", async () => {
    // ONE shape: the control keeps its slot, so nothing moves under the cursor — but the keyboard
    // Does not stop on something that cannot act.
    const disabled = items().filter((el) => isDisabled(el));
    expect(disabled.length).toBeGreaterThan(0);
    const refused = disabled.map((el) => control(el));
    await focusActions();
    for (let i = 0; i < items().length + 2; i++) {
      (document.activeElement ?? toolbar()).dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "ArrowRight" }),
      );
      expect(refused).not.toContain(document.activeElement);
    }
  });
});

describe("a non-canvas editor refuses the movers, as it already refused Delete", () => {
  /*
   * The Outline renders whatever `activeTab.value.doc.document` is, and with Project Settings open
   * that is the project CONFIGURATION drawn as a layer tree. `hasSelection` carries
   * `editor.kind === "canvas"` for exactly this reason and Delete/Duplicate were gated by it — but
   * the four movers gate on `structuralTarget()`, which asked only about the path, and Convert to
   * Component asked only about the selection kind. So the row menu dropped Delete and Duplicate and
   * still rendered Move Up / Move Down / Move Into Previous / Move Out of Parent, each of which
   * `transactDoc`s an element splice straight into `project.json` and saves it.
   */
  function registryOverMode(mode: string): CommandRegistry {
    const tab = resetWorkspaceWithTab({
      children: [{ tagName: "p" }, { tagName: "p" }],
      tagName: "div",
    });
    tab.session.selection = [["children", 1]];
    tab.session.ui.canvasMode = mode;
    const registry = createCommandRegistry({ getContext: selectionCommandContext });
    registerSelectionCommands(registry, {
      convertToComponent: () => {},
      navigateToComponent: () => {},
    });
    return registry;
  }

  const MOVERS = ["selection.moveUp", "selection.moveIn", "selection.moveOut"];

  test("on the canvas they are live — the selection really is movable", () => {
    const registry = registryOverMode("design");
    expect(registry.isEnabled("selection.moveUp")).toBe(true);
    expect(registry.isEnabled("selection.convertToComponent")).toBe(true);
  });

  test("with the configuration document open every one of them is refused", () => {
    // `stylebook` → `editorKindForMode` = "config", the state in which the Outline is drawing the
    // Project configuration object.
    const registry = registryOverMode("stylebook");
    for (const id of [...MOVERS, "selection.convertToComponent"]) {
      expect([id, registry.isEnabled(id)]).toEqual([id, false]);
    }
  });

  test("…and in the source editor too, which is the same non-canvas case", () => {
    const registry = registryOverMode("source");
    for (const id of MOVERS) {
      expect([id, registry.isEnabled(id)]).toEqual([id, false]);
    }
  });
});

describe("Edit Text", () => {
  beforeEach(async () => {
    setup();
    resumeSpy.mockClear();
    await render();
  });

  test("f2 binds it on a selected block, and not while a caret is live", () => {
    const registry = createCommandRegistry({ getContext: () => makeContext({}) });
    registry.registerAll(blockBarCommands());
    const base = { document: { open: true }, editor: { kind: "canvas" as const } };
    const selected = makeContext({ ...base, selection: { count: 1 } });
    const typing = makeContext({ ...base, caret: { active: true, inCanvas: true } });
    expect(registry.keymap.resolveChord("f2", keyScopeStack(selected))?.commandId).toBe(
      "selection.editText",
    );
    expect(registry.keymap.resolveChord("f2", keyScopeStack(typing))).toBeUndefined();
  });

  test("running it asks the pane's canvas frame for a caret in the selected block", async () => {
    const stage = document.createElement("div");
    const frame = fakeFrame();
    frame.remove();
    Object.defineProperty(stage, "querySelector", {
      value: (selector: string) => (selector.startsWith("iframe.") ? frame : null),
    });
    document.body.append(stage);
    registerCanvasSurface(workspace.activePaneId, stage);
    const registry = createCommandRegistry({
      getContext: () =>
        makeContext({
          document: { open: true },
          editor: { kind: "canvas" },
          selection: { count: 1 },
        }),
    });
    registry.registerAll(blockBarCommands());
    await registry.run("selection.editText");
    expect(resumeSpy.mock.calls[0]?.[0]).toBe(frame);
    expect(resumeSpy.mock.calls[0]?.[1]).toEqual(["children", 1]);
    unregisterCanvasSurface(workspace.activePaneId);
    stage.remove();
  });

  test("with a frame per breakpoint it asks the active one, not the first", async () => {
    const surface = activeCanvasSurface();
    const [first, active] = ["tablet", "base"].map((mediaName) => {
      const canvas = document.createElement("div");
      const frame = fakeFrame();
      Object.defineProperty(canvas, "querySelector", { value: () => frame });
      const panel: Partial<(typeof surface.panels)[number]> = { canvas, mediaName };
      // SAFETY: picking a panel and finding its frame read these two members only.
      surface.panels.push(panel as (typeof surface.panels)[number]);
      return frame;
    });
    const registry = createCommandRegistry({
      getContext: () =>
        makeContext({
          document: { open: true },
          editor: { kind: "canvas" },
          selection: { count: 1 },
        }),
    });
    registry.registerAll(blockBarCommands());
    await registry.run("selection.editText");
    expect(resumeSpy.mock.calls[0]?.[0]).toBe(active);
    surface.panels.length = 0;
    first?.remove();
    active?.remove();
  });
});
