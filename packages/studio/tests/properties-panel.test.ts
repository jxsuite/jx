/**
 * The Inspector's **Content** tab — `src/panels/properties-panel.ts`, the flow, and
 * `src/surfaces/properties-panel.json`, the document it mounts.
 *
 * Everything is addressed by `part`, by `data-prop` and by `data-section`, because the tab is a
 * document: there is no `sp-textfield`, no `sp-picker`, no `.style-row` and no `.provenance-chip`
 * to find any more. `data-prop` is the one selector that did NOT move — `ui/regions.ts` resolves
 * `inspector/field:<prop>` through it and the screenshot manifest addresses the `href` row that way
 * — so every row still carries it.
 *
 * The tab is bound to a host ONCE per test and updated in place afterwards, which is the behaviour
 * under test as much as any assertion here: a repaint that rebuilt the rows would take the caret
 * out of the field a reader is typing in, and that is what the lit panel needed the dock's focus
 * guard for.
 *
 * Repeater, Switch and the custom-element contract sections moved to the Logic tab (§6)
 * (`tests/events-panel.test.ts`); the Page section moved to the Inspector's Page tab
 * (`tests/head-panel.test.ts`). What is tested here is what Content still draws.
 */
import {
  answerPromptDialog,
  flush,
  installMockPlatform,
  pointer,
  resetStudioState,
  resetWorkspaceWithTab,
} from "./harness";
import { hintOf } from "./kit-readers";
import { readFileSync } from "node:fs";
import { REFUSAL, publishRefusing } from "./refusing-registry";
import { problems, resetNotifications } from "../src/services/notify";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { initLayers } from "../src/ui/layers";
import { capsForPosition } from "../src/ui/value-source";
import { projectState, setProjectState } from "../src/store";
import { applyExternalDocOps, undo } from "../src/tabs/transact";
import {
  bindContentHost,
  invalidatePageRouteCache,
  renderPropertiesPanel,
  setInspectorSection,
} from "../src/panels/properties-panel";
import { componentRegistry } from "../src/files/components";
import { resetSlotModeMemory } from "../src/ui/dynamic-slot";
import { shell } from "../src/shell";
import { setActiveRegistry } from "../src/commands/active-registry";
import { createCommandRegistry } from "../src/commands/registry";
import { emptyContext } from "../src/commands/context";
import type { CommandArgValues } from "../src/commands/command-args";
import type { CommandRegistry } from "../src/commands/registry";
import type { ComponentEntry } from "../src/files/components";
import type { DirEntry } from "../src/types";
import {
  PRIMARY_PANE,
  SECONDARY_PANE,
  activeTab,
  closeAllTabs,
  focusPane,
  workspace,
} from "../src/workspace/workspace";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonValue, JxAttributeValue, JxMutableNode } from "@jxsuite/schema/types";

installMockPlatform();

for (const id of ["layer-popover", "layer-modal", "layer-dialog"]) {
  if (!document.querySelector(`#${id}`)) {
    const el = document.createElement("div");
    el.id = id;
    document.body.append(el);
  }
}
initLayers();

// ─── Local helpers ────────────────────────────────────────────────────────────

const navCalls: string[] = [];
const ctx = { navigateToComponent: (p: string) => navCalls.push(p) };

let host: HTMLElement | null = null;

/**
 * Mount the tab (the first time) and bring it up to date (every time).
 *
 * The pulse is bumped explicitly because two of the facts the projection reads are NOT reactive
 * stores — the component registry and the usage cache — which is exactly why the flow exports a
 * repaint signal at all.
 */
async function renderPanel(): Promise<HTMLElement> {
  if (!host) {
    host = document.createElement("div");
    document.body.append(host);
    bindContentHost(host, ctx);
  }
  renderPropertiesPanel();
  await flush(6);
  return host;
}

function openDoc(doc: JxMutableNode, selection: (string | number)[] | null = []) {
  const tab = resetWorkspaceWithTab(doc);
  tab.session.selection = selection ? [selection] : [];
  return tab;
}

function docNow(): JxMutableNode {
  return activeTab.value!.doc.document;
}

/** The root's first child, which every test that reads it built as an element node. */
function firstChild(): JxMutableNode {
  const { children } = docNow();
  const first = Array.isArray(children) ? children[0] : undefined;
  if (first === undefined || isString(first)) {
    throw new Error("the document root has no first child element");
  }
  return first;
}

/** One row, by the thing it edits. */
function row(root: Element, prop: string): HTMLElement {
  const el = root.querySelector(`[data-prop="${prop}"]`);
  if (!(el instanceof HTMLElement)) {
    throw new TypeError(`no row for "${prop}"`);
  }
  return el;
}

/** An accordion section as the kit's element holds it: its heading, and its disclosure. */
type SectionEl = HTMLElement & { label: string; open: boolean };

/** A `[data-section]` node, seen through the accordion item's public state. */
function asSection(el: Element): SectionEl {
  /* SAFETY: every `[data-section]` node in surfaces/properties-panel.json is a
     `jx-accordion-item`, which declares `label` (string, default "") and `open` (boolean) as public
     state the kit exposes as properties (ui/components/jx-accordion-item.json); the kit compiles
     components at runtime, so there is no class type to narrow to instead. */
  return el as SectionEl;
}

/** One accordion section, by the key `inspector.setSection` addresses it with. */
function section(root: Element, key: string): SectionEl | null {
  const el = root.querySelector(`[data-section="${key}"]`);
  return el ? asSection(el) : null;
}

/** Every section label the accordion draws, in order. */
function sectionLabels(root: Element): string[] {
  return [...root.querySelectorAll("[data-section]")].map((el) => asSection(el).label);
}

/** The section whose visible heading reads `label`. */
function sectionNamed(root: Element, label: string): SectionEl | null {
  const all = [...root.querySelectorAll("[data-section]")].map((el) => asSection(el));
  return all.find((el) => el.label === label) ?? null;
}

/** The native element a kit field reads and writes through. */
type NativeControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** Narrow a node to the native control it must be, or say where none was found. */
function asControl(el: Element | null, where: string): NativeControl {
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
  ) {
    return el;
  }
  throw new Error(`no native control ${where}`);
}

/**
 * The native control a kit field is made of.
 *
 * `[part="input"]` is asked for FIRST rather than in one selector list: a `jx-checkbox` draws a
 * `<label part="control">` around its own `<input part="input">`, so a combined selector returns
 * the label — the earlier node in document order — and every assertion about the control's type or
 * its checked state reads the wrapper instead.
 */
function control(root: Element, prop: string, part = "widget"): NativeControl {
  const scope = row(root, prop).querySelector(`[part="${part}"]`);
  const el = scope?.querySelector('[part="input"]') ?? scope?.querySelector('[part="control"]');
  return asControl(el ?? null, `in [part="${part}"] of row "${prop}"`);
}

/**
 * The characters of a template row: press the strip's "Edit as text" and answer the field it swaps
 * in. A template is drawn as runs and chips (studio.md §6.9), so the characters are one press
 * away.
 */
async function rawTemplate(root: Element, prop: string): Promise<NativeControl> {
  await flush(6);
  const strip = row(root, prop);
  if (strip.querySelector('[part="raw"]') === null) {
    const toggle = strip.querySelector('[part="raw-toggle"] [part="control"]');
    if (!(toggle instanceof HTMLElement)) {
      throw new TypeError(`row "${prop}" draws no tag strip`);
    }
    toggle.click();
    await flush(6);
  }
  const field = strip.querySelector('[part="raw"]');
  return asControl(
    field?.querySelector('[part="input"]') ?? field?.querySelector('[part="control"]') ?? null,
    `in the raw template field of row "${prop}"`,
  );
}

/** The chips a template row draws, by name. */
function stripChips(root: Element, prop: string): string[] {
  return [...row(root, prop).querySelectorAll('[part="chip-name"]')].map((el) => el.textContent);
}

/** Type into a control the way a reader does: it reports, and the event bubbles. */
function type(el: Element, value: string): void {
  asControl(el, "to type into").value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Commit a control: the value is set and `change` fires, as a blur or a pick does. */
function commit(el: Element, value: string): void {
  asControl(el, "to commit").value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Toggle a checkbox the way a reader does. */
function check(el: Element, next: boolean): void {
  if (!(el instanceof HTMLInputElement)) {
    throw new TypeError("no checkbox input to toggle");
  }
  el.checked = next;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Whether a checkbox's own input is checked. */
function isChecked(el: Element): boolean {
  if (!(el instanceof HTMLInputElement)) {
    throw new TypeError("no checkbox input to read");
  }
  return el.checked;
}

/** The attribute names the Custom section lists, in order. */
function kvKeys(root: Element): string[] {
  return [...root.querySelectorAll('[part="kv-key"] [part="input"]')].map(
    (el) => asControl(el, "in a custom attribute's key cell").value,
  );
}

/** The values a select offers, in order — the stand-in row for an unlisted value included. */
function options(el: Element): (string | null)[] {
  return [...el.querySelectorAll("option")].map((o) => o.getAttribute("value"));
}

/** The provenance chip on a row, or null where §6.7 says a row draws none. */
function chip(root: Element, prop: string): HTMLElement | null {
  return row(root, prop).querySelector('[part="chip"]');
}

/** An `action` row — "+ Add attribute", "→ Edit definition", "Open Layout →", "Retry". */
function action(root: Element, text: string): HTMLElement | undefined {
  for (const el of root.querySelectorAll('[part="action"]')) {
    if (el instanceof HTMLElement && el.textContent.includes(text)) {
      return el;
    }
  }
  return undefined;
}

/** A command the Content tab asked the active registry to run. */
interface RanCommand {
  id: string;
  args: CommandArgValues | undefined;
}

/** A real, empty registry whose `run` only records what the panel asked it to run. */
function recordingRegistry(ran: RanCommand[]): CommandRegistry {
  return {
    ...createCommandRegistry({ getContext: emptyContext }),
    run: (id, args) => {
      ran.push({ args, id });
      return Promise.resolve();
    },
  };
}

/** Open one row's Value Source picker and hand back the kit menu it opened. */
async function openSourceMenu(root: Element, prop: string): Promise<HTMLElement> {
  const el = row(root, prop).querySelector('[part="source"] [part="control"]');
  if (!el) {
    throw new Error(`no value-source chip in row "${prop}"`);
  }
  pointer(el, "click");
  await flush(6);
  const menu = document.querySelector('[data-jx-region="overlay.menu:value-source"] jx-menu');
  if (!(menu instanceof HTMLElement)) {
    throw new TypeError(`the value-source menu did not open for "${prop}"`);
  }
  return menu;
}

/**
 * Pick a rung on a row's Value Source control (§6.6's ladder).
 *
 * The chip opens a picker rather than cycling, so a test names the rung it wants instead of
 * counting clicks — which is the behaviour change that made "$ref → literal must pass through ${}"
 * untrue.
 */
async function chooseValueSource(
  root: Element,
  prop: string,
  mode: "literal" | "ref" | "template" | "expression",
): Promise<void> {
  const menu = await openSourceMenu(root, prop);
  const rung = menu.querySelector<HTMLElement>(`[data-command-id="${mode}"]`);
  if (!rung) {
    throw new Error(`the ladder for "${prop}" does not offer "${mode}"`);
  }
  rung.click();
  await flush(4);
}

/** The rungs a row's picker offers, in ladder order. */
async function offeredRungs(root: Element, prop: string): Promise<string[]> {
  const menu = await openSourceMenu(root, prop);
  return [...menu.querySelectorAll<HTMLElement>("jx-menu-item")].map(
    (el) => el.dataset["commandId"] ?? "",
  );
}

/** The rung a row is currently at, in the ladder's own words. */
/**
 * The rung the Value Source chip PRINTS: its label part. The chip is a kit button whose hint is a
 * `jx-tooltip` child while it is enabled (ui.md §5.1), so the host's text is no longer only the
 * rung.
 */
function sourceLabel(root: Element, prop: string): string {
  return row(root, prop).querySelector('[part="source"] [part="label"]')!.textContent!.trim();
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

beforeEach(() => {
  navCalls.length = 0;
  shell.layoutSelection = null;
  componentRegistry.length = 0;
  invalidatePageRouteCache();
  resetSlotModeMemory();
  resetStudioState();
  installMockPlatform();
});

afterEach(() => {
  bindContentHost(null);
  host?.remove();
  host = null;
  for (const menu of document.querySelectorAll('[data-jx-region^="overlay.menu"]')) {
    menu.replaceChildren();
  }
});

// ─── Drafts ───────────────────────────────────────────────────────────────────

describe("drafts belong to a node, not to a field name", () => {
  /*
   * `ui/field-input.ts`'s draft map is module-global and these three rows keyed it by field name
   * alone (`"prop:className"`), so every element shared one slot per field. Type a class name,
   * click a sibling before blurring, and the sibling's Class row showed your text — and blurring it
   * there committed to the WRONG element. §6.1 says so now: a draft belongs to a node, keyed by
   * node path AND field name.
   */
  test("a draft on one element does not appear on the next", async () => {
    const tab = openDoc(
      {
        children: [
          { className: "first", tagName: "p" },
          { className: "second", tagName: "p" },
        ],
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();

    // Type into the first element's Class row WITHOUT blurring — a live draft.
    type(control(c, "className"), "half-typed");
    await flush();

    tab.session.selection = [["children", 1]];
    await renderPanel();
    expect(control(c, "className").value).toBe("second");
    // …and the first element is untouched on disk.
    expect(firstChild().className).toBe("first");
  });
});

describe("a value that moves under a focused field (§16.5)", () => {
  const start = (): JxMutableNode => ({
    children: [{ className: "first", tagName: "p" }],
    tagName: "div",
  });
  const theirs = (tab: ReturnType<typeof openDoc>) =>
    applyExternalDocOps(tab, [
      { key: "className", op: "set-key", path: ["children", 0], value: "theirs" },
    ]);

  test("a commit updates the tab in place, leaving the control being typed in standing", async () => {
    openDoc(start(), ["children", 0]);
    const c = await renderPanel();
    const held = control(c, "className");
    commit(held, "next");
    await renderPanel();
    expect(control(c, "className")).toBe(held);
    expect(held.value).toBe("next");
    expect(firstChild().className).toBe("next");
  });

  test("a collaborator's edit under a live draft leaves the author's text on screen", async () => {
    const tab = openDoc(start(), ["children", 0]);
    const c = await renderPanel();
    type(control(c, "className"), "mine");
    theirs(tab);
    await renderPanel();
    expect(control(c, "className").value).toBe("mine");
    expect(firstChild().className).toBe("theirs");
  });

  test("leaving the field writes the draft over the moved value, as one undoable step", async () => {
    const tab = openDoc(start(), ["children", 0]);
    const c = await renderPanel();
    type(control(c, "className"), "mine");
    theirs(tab);
    await renderPanel();
    commit(control(c, "className"), "mine");
    expect(firstChild().className).toBe("mine");
    undo(tab);
    await renderPanel();
    expect(firstChild().className).toBe("theirs");
    expect(control(c, "className").value).toBe("theirs");
  });

  test("a field with no live draft shows the moved value", async () => {
    const tab = openDoc(start(), ["children", 0]);
    const c = await renderPanel();
    control(c, "className").focus();
    theirs(tab);
    await renderPanel();
    expect(control(c, "className").value).toBe("theirs");
  });
});

// ─── Empty states ─────────────────────────────────────────────────────────────

describe("empty states", () => {
  test("no tab open → teaches what the inspector needs, with the action that supplies it", async () => {
    closeAllTabs();
    const c = await renderPanel();
    expect(c.textContent).toContain("Open a page to inspect and style what you click.");
    expect(c.querySelector('[part="empty-action"]')!.textContent!.trim()).toBe("Open a page…");
  });

  test("tab open without selection → the one shared canvas verb", async () => {
    openDoc({ children: [], tagName: "div" }, null);
    const c = await renderPanel();
    expect(c.textContent).toContain("Click anything on the canvas to edit its content.");
  });

  test("selection pointing at a missing node → says it is gone, then repeats the verb", async () => {
    openDoc({ children: [{ tagName: "p" }], tagName: "div" }, ["children", 9, "children", 0]);
    const c = await renderPanel();
    expect(c.textContent).toContain("no longer on the page");
    expect(c.textContent).toContain("Click anything on the canvas");
  });
});

// ─── Layout selection panel ───────────────────────────────────────────────────

describe("layout selection panel", () => {
  const headerHit = {
    className: "site-header",
    layoutFile: "layouts/base.json",
    layoutPath: ["children", 0, "children", 0],
    rect: { height: 40, width: 800, x: 0, y: 0 },
    tagName: "header",
  };

  test("shows tag, class, and the layout file the element came from", async () => {
    openDoc({ children: [], tagName: "div" });
    shell.layoutSelection = headerHit;

    const c = await renderPanel();
    expect(section(c, "__layout")!.label).toBe("Layout Element");
    expect(c.textContent).toContain("header");
    expect(c.textContent).toContain("site-header");
    expect(c.textContent).toContain("layouts/base.json");
  });

  test("the Layout Element card's disclosure is an Inspector section like the rest", async () => {
    const tab = openDoc({ children: [], tagName: "div" });
    shell.layoutSelection = headerHit;
    const c = await renderPanel();
    const details = section(c, "__layout")!.querySelector("details")!;
    expect(details.open).toBe(true);

    details.open = false;
    details.dispatchEvent(new Event("toggle"));
    await flush();
    expect(tab.session.ui.inspectorSections.__layout).toBe(false);
    await renderPanel();
    expect(section(c, "__layout")!.open).toBe(false);

    setInspectorSection("__layout", true);
    await renderPanel();
    expect(section(c, "__layout")!.open).toBe(true);
  });

  test("a layout selection wins over the document selection (a layout node is not in this doc)", async () => {
    openDoc({ children: [{ tagName: "p" }], tagName: "div" }, ["children", 0]);
    shell.layoutSelection = headerHit;
    const c = await renderPanel();
    expect(section(c, "__layout")).not.toBeNull();
    expect(section(c, "__element")).toBeNull();
  });

  test("Open Layout → runs ONE command and does not clear the layout selection", async () => {
    /* Four assertions INVERTED, and each inversion is the point of the change.
       `openLayoutAtNode` used to navigate, `setLayoutSelection(null)`, re-select against
       `activeTab` and `renderOnly("rightPanel")`. It opened the layout OVER the page it was
       teaching about, and clearing the selection is precisely what killed the follow on its first
       frame — `shell.layoutSelection` is what the layout companion follows the NODE through. The
       chip is a control now: it runs `pane.derive { preset: "layout" }` and decides nothing. */
    openDoc({ children: [], tagName: "div" });
    shell.layoutSelection = headerHit;
    const ran: RanCommand[] = [];
    setActiveRegistry(recordingRegistry(ran));

    const c = await renderPanel();
    action(c, "Open Layout")!.click();
    await flush();

    expect(ran).toEqual([{ args: { preset: "layout" }, id: "pane.derive" }]);
    // No `navigate` call of its own — the chip does not know what opening a layout means.
    expect(navCalls).toEqual([]);
    // And the layout selection SURVIVES: it is the node the following pane keeps highlighting.
    expect(shell.layoutSelection).toEqual(headerHit);
    setActiveRegistry(null);
  });

  test("Open Layout's refusal is filed under Content", async () => {
    resetNotifications();
    openDoc({ children: [], tagName: "div" });
    shell.layoutSelection = headerHit;
    publishRefusing("pane.derive");
    const c = await renderPanel();
    expect(() => action(c, "Open Layout")!.click()).not.toThrow();
    await flush();
    expect(problems.map((r) => [r.source, r.message])).toEqual([["Content", REFUSAL]]);
    setActiveRegistry(null);
    resetNotifications();
  });

  /* FINDING 8. `canvas/iframe-host.ts`'s `layoutHit` handler calls `focusHostPane(state)`, which
     moves the keyboard into the pane the click landed in — including a LENS, which draws layout
     chrome because it draws the same document. From there `pane.derive` can only refuse: its
     enablement is `deriveRefusal(activePane().id)`, and a derived pane cannot derive again. The
     chip was drawn anyway and its handler is `void activeRegistry()?.run(…)`, so the throw went
     into a `void` and the author pressed a control that did nothing at all. */
  test("Open Layout → is not drawn in a shell whose focused pane is itself derived", async () => {
    openDoc({ children: [], tagName: "div" });
    shell.layoutSelection = headerHit;
    expect(action(await renderPanel(), "Open Layout")).toBeDefined();

    // A lens beside the page, with the keyboard in it — which is where a click on layout chrome
    // Drawn by that lens leaves it.
    workspace.panes.push({ activeTabId: null, derived: null, id: SECONDARY_PANE, tabOrder: [] });
    workspace.panes[1]!.derived = {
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
    focusPane(SECONDARY_PANE);

    const c = await renderPanel();
    /* By LABEL rather than by element: `expect(<happy-dom element>).toBeUndefined()` prints the
       element, and a happy-dom element's inspection reaches its `window` — sixty thousand lines of
       class table for one wrong chip, which is what a reviewer would have to read past. */
    expect(
      [...c.querySelectorAll('[part="action"]')].map((el) => el.textContent.trim()),
    ).not.toContain("Open Layout →");
    // The sentence explaining where the element comes from stays — that is the panel's job, and it
    // Is true wherever the keyboard is.
    expect(c.textContent).toContain("layouts/base.json");
    focusPane(PRIMARY_PANE);
  });

  test("falls back to generic labels when the hit names no tag, class, or file", async () => {
    openDoc({ children: [], tagName: "div" });
    shell.layoutSelection = {
      className: "",
      layoutFile: "",
      layoutPath: [],
      rect: { height: 0, width: 0, x: 0, y: 0 },
      tagName: "",
    };

    const c = await renderPanel();
    expect(c.textContent).toContain("<element>");
    expect(c.textContent).toContain("which wraps every page that uses it");
    // No class row rendered
    expect(c.querySelector('[data-prop="className"]')).toBeNull();
  });
});

// ─── Element section ──────────────────────────────────────────────────────────

describe("element section", () => {
  test("renders tag, id, class, text content, and hidden rows for a leaf node", async () => {
    openDoc({ children: [{ tagName: "p", textContent: "Hello" }], tagName: "div" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    const elem = section(c, "__element")!;
    expect(elem.label).toBe("Element");
    // Not auto-opened: the disclosure is false until the user (or the command) opens it.
    expect(elem.open).toBe(false);
    expect(control(elem, "tagName").value).toBe("p");
    expect(elem.querySelector('[data-prop="$id"]')).not.toBeNull();
    expect(elem.querySelector('[data-prop="className"]')).not.toBeNull();
    expect(elem.querySelector('[data-prop="textContent"] textarea')).not.toBeNull();
    expect(control(elem, "hidden").getAttribute("type")).toBe("checkbox");
  });

  test("nodes with element children get no text content row", async () => {
    openDoc({ children: [{ children: [{ tagName: "p" }], tagName: "section" }], tagName: "div" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    expect(c.querySelector('[data-prop="textContent"]')).toBeNull();
  });

  test("set-dots clear $id, class, text, and hidden", async () => {
    openDoc(
      {
        children: [
          { $id: "hero", className: "big", hidden: true, tagName: "p", textContent: "Hello" },
        ],
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();
    for (const [prop, title] of [
      ["$id", "Clear ID"],
      ["className", "Clear class"],
      ["textContent", "Clear text"],
      ["hidden", "Clear hidden"],
    ] as const) {
      const dot = chip(c, prop)!;
      expect(dot.getAttribute("title")).toBe(title);
      expect(dot.dataset.state).toBe("set");
      dot.click();
      await renderPanel();
    }
    const node = firstChild();
    expect(node.$id).toBeUndefined();
    expect(node.className).toBeUndefined();
    expect(node.textContent).toBeUndefined();
    expect(node.hidden).toBeUndefined();
  });

  test("editing the ID field commits on change", async () => {
    openDoc({ children: [{ tagName: "p" }], tagName: "div" }, ["children", 0]);
    const c = await renderPanel();
    commit(control(c, "$id"), "headline");
    expect(firstChild().$id).toBe("headline");
  });

  test("class and text content fields commit on change", async () => {
    openDoc({ children: [{ tagName: "p" }], tagName: "div" }, ["children", 0]);
    const c = await renderPanel();
    commit(control(c, "className"), "lede");
    expect(firstChild().className).toBe("lede");

    await renderPanel();
    commit(control(c, "textContent"), "Body copy");
    expect(firstChild().textContent).toBe("Body copy");
  });

  test("hidden checkbox toggles the hidden property", async () => {
    openDoc({ children: [{ tagName: "p" }], tagName: "div" }, ["children", 0]);
    const c = await renderPanel();
    check(control(c, "hidden"), true);
    expect(firstChild().hidden).toBe(true);

    await renderPanel();
    check(control(c, "hidden"), false);
    expect(firstChild().hidden).toBeUndefined();
  });

  test("the accordion's own toggle flips the section state in session ui", async () => {
    const tab = openDoc({ children: [{ tagName: "p" }], tagName: "div" }, ["children", 0]);
    const c = await renderPanel();
    const item = section(c, "__element")!;
    const details = item.querySelector("details")!;

    details.open = true;
    details.dispatchEvent(new Event("toggle"));
    await flush();
    expect(tab.session.ui.inspectorSections.__element).toBe(true);

    details.open = false;
    details.dispatchEvent(new Event("toggle"));
    await flush();
    expect(tab.session.ui.inspectorSections.__element).toBe(false);

    await renderPanel();
    expect(section(c, "__element")!.open).toBe(false);
  });
});

// ─── Component props section ──────────────────────────────────────────────────

function registerCard(overrides: Partial<ComponentEntry> = {}) {
  componentRegistry.push({
    path: "components/my-card.json",
    props: [
      { name: "title", type: "string" },
      { description: "Show ribbon", name: "featured", type: "boolean" },
      { name: "count", type: "number" },
      { name: "variant", type: "'plain' | 'fancy'" },
      { format: "image", name: "image", type: "string" },
      { format: "color", name: "tint", type: "string" },
      { format: "date", name: "published", type: "string" },
    ],
    source: "jx",
    tagName: "my-card",
    ...overrides,
  });
}

function cardDoc($props: Record<string, JsonValue> = {}): JxMutableNode {
  return {
    children: [{ $props, tagName: "my-card" }],
    state: { username: { default: "kevin" } },
    tagName: "div",
  };
}

describe("component props section", () => {
  test("unknown component → says the library does not have it", async () => {
    openDoc(cardDoc(), ["children", 0]);
    const c = await renderPanel();
    expect(section(c, "__props")!.textContent).toContain("not in the project's library");
  });

  test("empty props list → says there is nothing to fill in", async () => {
    componentRegistry.push({
      path: "components/empty.json",
      props: [],
      source: "jx",
      tagName: "my-card",
    });
    openDoc(cardDoc(), ["children", 0]);
    const c = await renderPanel();
    expect(section(c, "__props")!.textContent).toContain(
      "This component has no settings to fill in yet.",
    );
  });

  test("renders one widget per prop with the right control types", async () => {
    registerCard();
    openDoc(cardDoc({ title: "Hi" }), ["children", 0]);
    const c = await renderPanel();
    const sec = section(c, "__props")!;
    expect(sec.querySelector('[data-prop="title"] jx-textfield')).not.toBeNull();
    expect(sec.querySelector('[data-prop="featured"] jx-checkbox')).not.toBeNull();
    expect(sec.querySelector('[data-prop="count"] jx-number-field')).not.toBeNull();
    expect(sec.querySelector('[data-prop="variant"] jx-select')).not.toBeNull();
    // The media picker is a document mounted into an announced host; the colour field is the kit's.
    expect(sec.querySelector('[data-prop="image"] [part="media-field"]')).not.toBeNull();
    expect(
      sec.querySelector('[data-prop="tint"] jx-color-field[part="color-field"]'),
    ).not.toBeNull();
    expect(control(sec, "published").getAttribute("placeholder")).toBe("YYYY-MM-DD");
  });

  test("a media picker whose row goes away is taken down with it", async () => {
    registerCard();
    openDoc(cardDoc({ title: "Hi" }), ["children", 0]);
    const c = await renderPanel();
    const box = c.querySelector('[data-prop="image"] [part="control-host"]')!;
    expect(box.querySelector('[part="media-field"]')).not.toBeNull();

    /* Select the root instead: `my-card`'s props are gone, so the plan the picker's host belonged
       to is gone, and `paintControls` drops the host. The picker in it is a MOUNTED document and the
       surface registry holds that host, so nothing would ever collect it if the panel merely forgot
       the box. */
    activeTab.value!.session.selection = [[]];
    await renderPanel();
    expect(box.querySelector('[part="media-field"]')).toBeNull();
  });

  test("a colour prop is the kit's field, and typing a colour commits it", async () => {
    registerCard();
    openDoc(cardDoc({ tint: "#ff0000" }), ["children", 0]);
    const c = await renderPanel();
    const field = row(c, "tint").querySelector<HTMLElement & { value: string }>(
      'jx-color-field[part="color-field"]',
    )!;
    expect(field.value).toBe("#ff0000");

    commit(control(c, "tint", "text"), "#00ff00");
    expect(firstChild().$props!.tint).toBe("#00ff00");

    /* A word that is not a colour is refused by the field and its own event is stopped at the
       field's root, so nothing reaches the row — which is why the row listens ABOVE the field
       rather than on it. Bound on the field, this would have landed in `$props`. */
    commit(control(c, "tint", "text"), "not a colour");
    expect(firstChild().$props!.tint).toBe("#00ff00");
  });

  test("a colour prop's palette is the project's tokens, and a pick commits the reference", async () => {
    registerCard();
    const tab = openDoc(cardDoc({ tint: "#ff0000" }), ["children", 0]);
    tab.doc.document.style = { "--color-brand": "#0000ff" };
    const c = await renderPanel();
    const swatch = row(c, "tint").querySelector<HTMLElement>('jx-swatch[part="token"]')!;
    expect(swatch.dataset.token).toBe("var(--color-brand)");

    swatch
      .querySelector('[part="control"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    /* The reference, not the literal: the field declines a token it cannot parse, which is what
       leaves the group's own answer standing. */
    expect(firstChild().$props!.tint).toBe("var(--color-brand)");
    /* And the field is told what the reference stands for, because `var(--color-brand)` resolves
       in the canvas and nowhere in this page: without it the chip drew the no-colour checkerboard. */
    const field = row(c, "tint").querySelector<HTMLElement & { resolved: string }>(
      'jx-color-field[part="color-field"]',
    )!;
    expect(field.resolved).toBe("#0000ff");
    expect(field.style.getPropertyValue("--jx-color-field-preview")).toBe("#0000ff");
  });

  test("text prop commits into $props on change; clear dot removes it", async () => {
    registerCard();
    openDoc(cardDoc({ title: "Hi" }), ["children", 0]);
    const c = await renderPanel();
    commit(control(c, "title"), "Updated");
    expect(firstChild().$props!.title).toBe("Updated");

    await renderPanel();
    chip(c, "title")!.click();
    expect(firstChild().$props).toBeUndefined();
  });

  test("boolean prop checkbox sets true and clears on uncheck", async () => {
    registerCard();
    openDoc(cardDoc({ featured: true }), ["children", 0]);
    const c = await renderPanel();
    check(control(c, "featured"), false);
    expect(firstChild().$props).toBeUndefined();

    await renderPanel();
    check(control(c, "featured"), true);
    expect(firstChild().$props!.featured).toBe(true);
  });

  /*
   * A CEM union type is a CLOSED list, so it is the kit's select rather than the typeable combobox
   * the lit panel drew: the empty row is what clears it, which a picker with no empty row could
   * never do.
   */
  test("enum prop commits the picked option, and the empty row clears it", async () => {
    registerCard();
    openDoc(cardDoc(), ["children", 0]);
    const c = await renderPanel();
    expect(options(control(c, "variant"))).toEqual(["", "plain", "fancy"]);
    commit(control(c, "variant"), "fancy");
    expect(firstChild().$props!.variant).toBe("fancy");

    await renderPanel();
    commit(control(c, "variant"), "");
    expect(firstChild().$props).toBeUndefined();
  });

  /*
   * A Jx component says the same thing with JSON Schema `enum` on its state entry, which discovery
   * carries as `prop.enum`: a closed set wins over the base type, so a numeric list is picked rather
   * than typed, and the pick goes back as the member itself, number and all.
   */
  test("a declared enum is a select, and the pick commits the member as declared", async () => {
    registerCard({
      props: [
        { enum: ["start", "center", "end"], name: "align", type: "string" },
        { enum: [1, 2, 3], name: "columns", type: "number" },
      ],
    });
    openDoc(cardDoc(), ["children", 0]);
    const c = await renderPanel();
    expect(options(control(c, "align"))).toEqual(["", "start", "center", "end"]);
    expect(options(control(c, "columns"))).toEqual(["", "1", "2", "3"]);
    commit(control(c, "columns"), "2");
    expect(firstChild().$props!.columns).toBe(2);

    await renderPanel();
    commit(control(c, "align"), "end");
    expect(firstChild().$props!.align).toBe("end");
  });

  test("a value the enum no longer offers stays listed under the select", async () => {
    registerCard({ props: [{ enum: ["sm", "md"], name: "space", type: "string" }] });
    openDoc(cardDoc({ space: "xl" }), ["children", 0]);
    const c = await renderPanel();
    expect(options(control(c, "space"))).toEqual(["", "sm", "md", "xl"]);
    commit(control(c, "space"), "md");
    expect(firstChild().$props!.space).toBe("md");
  });

  test("date prop commits via its text field", async () => {
    registerCard();
    openDoc(cardDoc(), ["children", 0]);
    const c = await renderPanel();
    commit(control(c, "published"), "2026-06-12");
    expect(firstChild().$props!.published).toBe("2026-06-12");
  });

  test("the value source picker moves a prop between rungs and remembers the literal", async () => {
    registerCard();
    openDoc(cardDoc({ title: "Hi" }), ["children", 0]);
    const c = await renderPanel();
    await chooseValueSource(c, "title", "ref");
    expect(firstChild().$props!.title).toEqual({
      $ref: "#/state/username",
    });

    await renderPanel();
    expect(sourceLabel(c, "title")).toBe("From data…");
    await chooseValueSource(c, "title", "template");
    expect(firstChild().$props!.title).toBe("${state.username}");

    await renderPanel();
    await chooseValueSource(c, "title", "literal");
    expect(firstChild().$props!.title).toBe("Hi");
  });

  test("the Value source rows are radio rows, the rung in force checked", async () => {
    registerCard();
    openDoc(cardDoc({ title: "Hi" }), ["children", 0]);
    const c = await renderPanel();
    const menu = await openSourceMenu(c, "title");
    const rows = [...menu.querySelectorAll<HTMLElement>("jx-menu-item")];
    expect(rows.every((r) => r.getAttribute("role") === "menuitemradio")).toBe(true);
    expect(rows.filter((r) => r.getAttribute("aria-checked") === "true")).toHaveLength(1);
    expect(rows.find((r) => r.getAttribute("aria-checked") === "true")!.dataset["commandId"]).toBe(
      "literal",
    );
  });

  test("a prop opened already-bound drops to the signal's declared default", async () => {
    registerCard();
    openDoc(cardDoc({ title: { $ref: "#/state/username" } }), ["children", 0]);
    const c = await renderPanel();
    await chooseValueSource(c, "title", "literal");
    expect(firstChild().$props!.title).toBe("kevin");
  });

  test("bound prop renders a signal picker that rebinds or clears", async () => {
    registerCard();
    openDoc(cardDoc({ title: { $ref: "#/state/username" } }), ["children", 0]);
    const c = await renderPanel();
    const picker = () => control(c, "title");
    expect(options(picker())).toEqual(["", "#/state/username"]);
    commit(picker(), "#/state/username");
    expect(firstChild().$props!.title).toEqual({
      $ref: "#/state/username",
    });

    await renderPanel();
    commit(picker(), "");
    expect(firstChild().$props).toBeUndefined();
  });

  test("npm components write props into attributes instead of $props", async () => {
    componentRegistry.push({
      props: [{ name: "label", type: "string" }],
      source: "npm",
      tagName: "sl-button",
    });
    openDoc({ children: [{ attributes: { label: "Hi" }, tagName: "sl-button" }], tagName: "div" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    commit(control(c, "label"), "Click me");
    expect(firstChild().attributes!.label).toBe("Click me");

    // Empty value removes the attribute
    await renderPanel();
    commit(control(c, "label"), "");
    expect(firstChild().attributes?.label).toBeUndefined();

    // Npm comp without a path → no Edit definition link
    await renderPanel();
    expect(action(section(c, "__props")!, "Edit definition")).toBeUndefined();
  });

  test("npm prop cycled to ref stores a real $ref object in attributes", async () => {
    componentRegistry.push({
      props: [{ name: "label", type: "string" }],
      source: "npm",
      tagName: "sl-button",
    });
    openDoc(
      {
        children: [{ attributes: { label: "Hi" }, tagName: "sl-button" }],
        state: { username: { default: "kevin" } },
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();
    await chooseValueSource(c, "label", "ref");
    expect(firstChild().attributes!.label).toEqual({
      $ref: "#/state/username",
    });
  });

  test("an npm component's props are its attributes by exact name, flags included", async () => {
    // A boolean attribute is on when present, whatever it holds, and off when absent; the routes a
    // Jx component reads (the `props.*` shorthand, a reflected name) are not an npm element's.
    componentRegistry.push({
      props: [
        { name: "dense", type: "boolean" },
        { default: true, name: "footline", type: "boolean" },
        { name: "title", type: "string" },
      ],
      source: "npm",
      tagName: "sl-card",
    });
    openDoc(
      {
        children: [
          {
            attributes: {
              "data-k": "1",
              dense: "false",
              "props.title": "Shorthand",
              title: "Mine",
            },
            tagName: "sl-card",
          },
        ],
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();
    expect(isChecked(control(c, "dense"))).toBe(true);
    expect(chip(c, "title")!.getAttribute("title")).toBe("Clear title");
    expect(kvKeys(section(c, "__custom")!)).toEqual(["data-k", "props.title"]);

    check(control(c, "footline"), true);
    expect(firstChild().attributes!.footline).toBe(true);
    await renderPanel();
    check(control(c, "footline"), false);
    expect(firstChild().attributes!.footline).toBeUndefined();
  });

  /*
   * The lit picker drew a divider between the document's own signals and a repeater's two. The kit
   * select has no divider and the contract never was the rule: it is that a position inside a `$map`
   * can bind to `$map/item` and `$map/index` even where the document declares no state at all.
   */
  test("inside a map template, props bind to $map signals when no state defs exist", async () => {
    registerCard();
    openDoc(
      { children: { $prototype: "Array", items: [], map: { tagName: "my-card" } }, tagName: "div" },
      ["children", 0, "map"],
    );
    const c = await renderPanel();
    await chooseValueSource(c, "title", "ref");
    expect(firstChild().map!.$props!.title).toEqual({
      $ref: "$map/item",
    });

    await renderPanel();
    expect(options(control(c, "title"))).toEqual(["", "$map/item", "$map/index"]);
  });

  /*
   * The picker offered only `$map/item` and `$map/index`, so reading one field of the item meant
   * learning the template language. The fields are known whenever the shape is: the collection's
   * schema here, and they read as what Insert data and the canvas already call them.
   */
  test("inside a map template, the item's schema fields are offered as signals", async () => {
    registerCard();
    /* SAFETY: `resetStudioState` seeded the deliberately partial project the harness documents, and
       this adds one member to it. */
    setProjectState({
      ...projectState,
      projectConfig: {
        content: { team: { schema: { properties: { role: { type: "string" } } } } },
      },
    } as NonNullable<typeof projectState>);
    openDoc(
      {
        children: [
          { $prototype: "Array", items: { $ref: "#/state/team" }, map: { tagName: "my-card" } },
        ],
        state: { team: { $prototype: "ContentCollection", contentType: "team" } },
        tagName: "div",
      },
      ["children", 0, "map"],
    );
    const c = await renderPanel();
    await chooseValueSource(c, "title", "ref");

    await renderPanel();
    const picker = control(c, "title");
    expect(options(picker)).toEqual([
      "",
      "#/state/team",
      "$map/item",
      "$map/item/id",
      "$map/item/body",
      "$map/item/data/role",
      "$map/index",
    ]);
    const labels = [...picker.querySelectorAll("option")].map((o) => o.textContent.trim());
    expect(labels).toContain("item.data.role");
    expect(labels).toContain("index");

    commit(picker, "$map/item/data/role");
    await renderPanel();
    expect(firstChild().map!.$props!.title).toEqual({ $ref: "$map/item/data/role" });
    expect(chip(c, "title")?.textContent).toBe("item.data.role");
  });

  test("Edit definition link navigates to the component file", async () => {
    registerCard();
    openDoc(cardDoc(), ["children", 0]);
    const c = await renderPanel();
    action(section(c, "__props")!, "Edit definition")!.click();
    expect(navCalls).toEqual(["components/my-card.json"]);
  });
});

// ─── The tab re-split (§6) ────────────────────────────────────────────────────

describe("what Content no longer draws", () => {
  test("a repeating list says where its wiring lives and offers the tab that has it", async () => {
    openDoc(
      { children: { $prototype: "Array", items: [], map: { tagName: "li" } }, tagName: "ul" },
      ["children", 0],
    );
    const c = await renderPanel();
    expect(c.textContent).toContain("A repeating list has no content of its own.");
    expect(c.textContent).toContain("live in Logic");
    expect(c.querySelector('[part="empty-action"]')!.textContent!.trim()).toBe("Open Logic");
    // And it draws none of the sections it used to.
    expect(section(c, "__element")).toBeNull();
  });

  test("the Open Logic button actually selects the Logic tab", async () => {
    const tab = openDoc(
      { children: { $prototype: "Array", items: [], map: { tagName: "li" } }, tagName: "ul" },
      ["children", 0],
    );
    const c = await renderPanel();
    const openLogic = c.querySelector('[part="empty-action"]');
    if (!(openLogic instanceof HTMLElement)) {
      throw new TypeError("the repeating list offered no Open Logic action");
    }
    /* The dock is reached through a lazy import (Content must not statically depend on its host).
       Loaded first, because a cold load is not a number of turns: on a cold disk it yields to the
       event loop while it reads, so a slow runner spent all 20 below with the import still open and
       failed this test on a commit whose source had just passed. Once loaded, the import settles
       in microtasks and what is left to prove is that the click asks for the Logic tab. */
    await import("../src/panels/right-panel");
    openLogic.click();
    for (let i = 0; i < 20 && tab.session.ui.rightTab !== "events"; i++) {
      await flush(1);
    }
    expect(tab.session.ui.rightTab).toBe("events");
  });

  test("a $switch node keeps its Content rows and grows no Condition section", async () => {
    openDoc({ children: [{ $switch: "${x}", cases: {}, tagName: "li" }], tagName: "ul" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    expect(sectionLabels(c)).not.toContain("Condition");
    expect(section(c, "__element")).not.toBeNull();
  });

  test("a custom-element root keeps Content rows and loses the outward-contract sections", async () => {
    openDoc(
      {
        attributes: { part: "root" },
        state: { label: { attribute: "label", default: "x" } },
        style: { "--accent": "red" },
        tagName: "my-widget",
      },
      [],
    );
    const c = await renderPanel();
    const labels = sectionLabels(c);
    expect(labels).not.toContain("Observed Attributes");
    expect(labels).not.toContain("CSS Properties");
    expect(labels).not.toContain("CSS Parts");
    expect(section(c, "__element")).not.toBeNull();
  });

  test("no Page section survives, on a site page or anywhere else", async () => {
    resetStudioState({
      isSiteProject: true,
      projectConfig: { defaults: { layout: "./layouts/base.json" } },
    });
    installMockPlatform();
    const tab = resetWorkspaceWithTab({ children: [], tagName: "div" });
    tab.documentPath = "pages/index.json";
    tab.session.selection = [[]];
    const c = await renderPanel();
    expect(sectionLabels(c)).not.toContain("Page");
    expect(c.querySelector('[data-prop="$layout"]')).toBeNull();
  });
});

// ─── An item's child nodes, on the content row (§6.8) ──────────────────────────

/*
 * `item.$children` is a tree of nodes, so a text position that read it would draw `[object Object]`.
 * The Text Content row offers it anyway, and stores the pick as the computed-children form the
 * compiler expands: `${item.$children ?? []}`, as `avunu.net`'s team page writes it by hand.
 */
describe("an item's child nodes", () => {
  /* SAFETY: `resetStudioState` seeded the deliberately partial project the harness documents, and
     this adds one member to it. */
  const useMarkdownTeam = () =>
    setProjectState({
      ...projectState,
      projectConfig: { content: { team: { format: "Markdown" } } },
    } as NonNullable<typeof projectState>);

  const inRepeater = (template: JxMutableNode) => {
    useMarkdownTeam();
    openDoc(
      {
        children: [{ $prototype: "Array", items: { $ref: "#/state/team" }, map: template }],
        state: { team: { $prototype: "ContentCollection", contentType: "team" } },
        tagName: "div",
      },
      ["children", 0, "map"],
    );
  };
  const template = () => firstChild().map!;

  test("the content row offers item.$children, stored as computed children", async () => {
    inRepeater({ tagName: "div" });
    const c = await renderPanel();
    await chooseValueSource(c, "textContent", "ref");
    await renderPanel();
    const picker = control(c, "textContent");
    expect(options(picker)).toContain("$map/item/$children");
    expect([...picker.querySelectorAll("option")].map((o) => o.textContent.trim())).toContain(
      "item.$children",
    );

    commit(picker, "$map/item/$children");
    await renderPanel();
    expect(template().children).toBe("${item.$children ?? []}");
    expect(template().textContent).toBeUndefined();
  });

  test("an element already holding the template reads as that field, From data…", async () => {
    inRepeater({ children: "${item.$children ?? []}", tagName: "div" });
    const c = await renderPanel();
    expect(sourceLabel(c, "textContent")).toBe("From data…");
    expect(control(c, "textContent").value).toBe("$map/item/$children");
    expect(row(c, "textContent").textContent).toContain("Content");
    expect(row(c, "textContent").textContent).not.toContain("Text Content");
  });

  test("picking it over text clears the text, in one undo step", async () => {
    inRepeater({ tagName: "div", textContent: "Bio" });
    const c = await renderPanel();
    await chooseValueSource(c, "textContent", "ref");
    await renderPanel();
    expect(template().textContent).toEqual({ $ref: "#/state/team" });
    commit(control(c, "textContent"), "$map/item/$children");
    await renderPanel();
    expect(template().children).toBe("${item.$children ?? []}");
    expect(template().textContent).toBeUndefined();

    undo(activeTab.value!);
    expect(template().children).toBeUndefined();
    expect(template().textContent).toEqual({ $ref: "#/state/team" });
  });

  test("choosing a text field instead moves the binding back to textContent", async () => {
    inRepeater({ children: "${item.$children ?? []}", tagName: "div" });
    const c = await renderPanel();
    commit(control(c, "textContent"), "$map/item/id");
    await renderPanel();
    expect(template().children).toBeUndefined();
    expect(template().textContent).toEqual({ $ref: "$map/item/id" });
    expect(row(c, "textContent").textContent).toContain("Text Content");
  });

  test("unpicking clears the binding", async () => {
    inRepeater({ children: "${item.$children ?? []}", tagName: "div" });
    const c = await renderPanel();
    commit(control(c, "textContent"), "");
    await renderPanel();
    expect(template().children).toBeUndefined();
    expect(template().textContent).toBeUndefined();
  });

  test("the chip clears the children, in the row's own words", async () => {
    inRepeater({ children: "${item.$children ?? []}", tagName: "div" });
    const c = await renderPanel();
    const dot = chip(c, "textContent")!;
    expect(dot.getAttribute("title")).toBe("Clear content");
    dot.click();
    await renderPanel();
    expect(template().children).toBeUndefined();
  });

  test("Mixed text leaves the children for a text template", async () => {
    inRepeater({ children: "${item.$children ?? []}", tagName: "div" });
    const c = await renderPanel();
    await chooseValueSource(c, "textContent", "template");
    await renderPanel();
    expect(template().children).toBeUndefined();
    expect(sourceLabel(c, "textContent")).toBe("Mixed text");
  });

  test("a template typed by hand that reads the field goes where it can be drawn", async () => {
    inRepeater({ tagName: "div" });
    const c = await renderPanel();
    await chooseValueSource(c, "textContent", "template");
    await renderPanel();
    commit(await rawTemplate(c, "textContent"), "${item.$children}");
    await renderPanel();
    expect(template().children).toBe("${item.$children}");
    expect(template().textContent).toBeUndefined();
    expect(sourceLabel(c, "textContent")).toBe("From data…");
  });

  test("a template reading anything else stays text", async () => {
    inRepeater({ tagName: "div" });
    const c = await renderPanel();
    await chooseValueSource(c, "textContent", "template");
    await renderPanel();
    commit(await rawTemplate(c, "textContent"), "${item.id}");
    await renderPanel();
    expect(template().textContent).toBe("${item.id}");
    expect(template().children).toBeUndefined();
  });

  test("any other field of the item stays a text binding", async () => {
    inRepeater({ tagName: "div" });
    const c = await renderPanel();
    await chooseValueSource(c, "textContent", "ref");
    await renderPanel();
    commit(control(c, "textContent"), "$map/index");
    await renderPanel();
    expect(template().textContent).toEqual({ $ref: "$map/index" });
    expect(template().children).toBeUndefined();
  });

  test("attributes and props do not offer it", async () => {
    registerCard();
    inRepeater({ tagName: "my-card" });
    const c = await renderPanel();
    await chooseValueSource(c, "title", "ref");
    await renderPanel();
    const offered = options(control(c, "title"));
    expect(offered).not.toContain("$map/item/$children");
    expect(offered).toContain("$map/item/id");
  });

  /*
   * A computed template the picker cannot name, on a page reading its own entry: it used to draw an
   * empty Fixed value row, so the binding could not be seen and typing there wrote dead text.
   */
  describe("outside a repeater", () => {
    const entryPage = () =>
      openDoc(
        {
          children: [{ children: "${state.entry.$children}", tagName: "article" }],
          tagName: "div",
        },
        ["children", 0],
      );

    test("shows as Mixed text, and an edit stays computed", async () => {
      entryPage();
      const c = await renderPanel();
      expect(sourceLabel(c, "textContent")).toBe("Mixed text");
      const field = await rawTemplate(c, "textContent");
      expect(field.value).toBe("${state.entry.$children}");
      commit(field, "${state.other.$children}");
      await renderPanel();
      expect(firstChild().children).toBe("${state.other.$children}");
      expect(firstChild().textContent).toBeUndefined();
    });

    test("typing plain text replaces it", async () => {
      entryPage();
      const c = await renderPanel();
      commit(await rawTemplate(c, "textContent"), "Words");
      await renderPanel();
      expect(firstChild().children).toBeUndefined();
      expect(firstChild().textContent).toBe("Words");
    });
  });

  test("a stale textContent beside the template is cleared when the field is picked again", async () => {
    inRepeater({ children: "${item.$children}", tagName: "div", textContent: "stale" });
    const c = await renderPanel();
    commit(control(c, "textContent"), "$map/item/$children");
    await renderPanel();
    expect(template().children).toBe("${item.$children ?? []}");
    expect(template().textContent).toBeUndefined();
  });
});

// ─── Props delivered outside $props (§8.2.6) ──────────────────────────────────

describe("component settings read and write a prop where the instance delivers it", () => {
  /** The shape of a deck slide: lowercase string props, a flag defaulted on, a numeric choice. */
  function registerSlide() {
    componentRegistry.push({
      path: "components/deck-slide.json",
      props: [
        { name: "tag", type: "string" },
        { name: "ribbon", type: "string" },
        { default: true, name: "footline", type: "boolean" },
        { name: "dense", type: "boolean" },
        { enum: [1, 2, 3], name: "columns", type: "number" },
        { name: "cardLabel", type: "string" },
        { name: "title", type: "string" },
      ],
      source: "jx",
      tagName: "deck-slide",
    });
  }

  function slideDoc(instance: Omit<JxMutableNode, "tagName">): JxMutableNode {
    return {
      children: [{ ...instance, tagName: "deck-slide" }],
      state: { username: { default: "kevin" } },
      tagName: "div",
    };
  }

  test("the props.* shorthand fills Component Settings and leaves Custom", async () => {
    registerSlide();
    openDoc(
      slideDoc({
        attributes: { "data-x": "1", "props.ribbon": "Why", "props.tag": "Intro", "props.zz": "?" },
      }),
      ["children", 0],
    );
    const c = await renderPanel();
    const settings = section(c, "__props")!;
    expect(control(settings, "tag").value).toBe("Intro");
    expect(control(settings, "ribbon").value).toBe("Why");
    expect(chip(settings, "tag")!.dataset.state).toBe("set");
    // An orphan `props.*` key names no declared prop, so it stays where it can be seen.
    expect(kvKeys(section(c, "__custom")!)).toEqual(["data-x", "props.zz"]);
  });

  test("a literal stays in the attribute it came from, and clearing removes that attribute", async () => {
    registerSlide();
    openDoc(slideDoc({ attributes: { "props.tag": "Intro" } }), ["children", 0]);
    const c = await renderPanel();
    commit(control(c, "tag"), "Overview");
    expect(firstChild().attributes).toEqual({ "props.tag": "Overview" });
    expect(firstChild().$props).toBeUndefined();

    await renderPanel();
    chip(c, "tag")!.click();
    expect(firstChild().attributes).toBeUndefined();
    expect(firstChild().$props).toBeUndefined();
  });

  test("either spelling the runtime reads is the prop's, and is written back as spelled", async () => {
    registerSlide();
    openDoc(slideDoc({ attributes: { "props.Tag": "Intro" } }), ["children", 0]);
    const c = await renderPanel();
    expect(control(c, "tag").value).toBe("Intro");
    expect(kvKeys(section(c, "__custom")!)).toEqual([]);
    commit(control(c, "tag"), "Overview");
    expect(firstChild().attributes).toEqual({ "props.Tag": "Overview" });
  });

  test("a binding moves to $props and leaves the attribute in one undoable step", async () => {
    registerSlide();
    const tab = openDoc(slideDoc({ attributes: { "props.tag": "Intro" } }), ["children", 0]);
    const c = await renderPanel();
    await chooseValueSource(c, "tag", "ref");
    expect(firstChild().$props).toEqual({ tag: { $ref: "#/state/username" } });
    expect(firstChild().attributes).toBeUndefined();

    undo(tab);
    expect(firstChild().attributes).toEqual({ "props.tag": "Intro" });
    expect(firstChild().$props).toBeUndefined();
  });

  test('a flag spelled "false" reads off, and checking it moves a boolean to $props', async () => {
    registerSlide();
    openDoc(slideDoc({ attributes: { "props.dense": "false", "props.footline": "false" } }), [
      "children",
      0,
    ]);
    const c = await renderPanel();
    expect(isChecked(control(c, "dense"))).toBe(false);
    expect(isChecked(control(c, "footline"))).toBe(false);
    check(control(c, "dense"), true);
    expect(firstChild().$props).toEqual({ dense: true });
    expect(firstChild().attributes).toEqual({ "props.footline": "false" });
  });

  test("unchecking a flag the component defaults on writes false rather than clearing", async () => {
    registerSlide();
    openDoc(slideDoc({ $props: { footline: true } }), ["children", 0]);
    const c = await renderPanel();
    check(control(c, "footline"), false);
    expect(firstChild().$props).toEqual({ footline: false });
  });

  test("a number picked from a closed set is not a string, so it moves to $props", async () => {
    registerSlide();
    openDoc(slideDoc({ attributes: { "props.columns": "2" } }), ["children", 0]);
    const c = await renderPanel();
    expect(control(c, "columns").value).toBe("2");
    commit(control(c, "columns"), "3");
    expect(firstChild().$props).toEqual({ columns: 3 });
    expect(firstChild().attributes).toBeUndefined();
  });

  test("a camelCase prop the shorthand names is read, and a write moves it to $props", async () => {
    // The site build lifts `props.cardLabel` as written; the runtime lowercases it and never sees it.
    registerSlide();
    openDoc(slideDoc({ attributes: { "props.cardLabel": "Old" } }), ["children", 0]);
    const c = await renderPanel();
    expect(control(c, "cardLabel").value).toBe("Old");
    commit(control(c, "cardLabel"), "New");
    expect(firstChild().$props).toEqual({ cardLabel: "New" });
    expect(firstChild().attributes).toBeUndefined();
  });

  test("a top-level key is read and written in place", async () => {
    registerSlide();
    openDoc(slideDoc({ tag: "Top" }), ["children", 0]);
    const c = await renderPanel();
    expect(control(c, "tag").value).toBe("Top");
    expect(chip(c, "tag")!.getAttribute("title")).toBe(
      "Set by the instance's tag property — click to clear tag",
    );
    commit(control(c, "tag"), "Moved");
    expect(firstChild().tag).toBe("Moved");
    expect(firstChild().$props).toBeUndefined();

    await renderPanel();
    chip(c, "tag")!.click();
    expect(firstChild().tag).toBeUndefined();
  });

  test("a reflected attribute is read in any case, and a binding leaves it for $props", async () => {
    /* `title` is a DOM property, so the attribute reaches the instance; the runtime reads it once, at
       connection, so a binding written there would freeze at its first value. */
    registerSlide();
    openDoc(slideDoc({ attributes: { TITLE: "Loud" } }), ["children", 0]);
    const c = await renderPanel();
    expect(control(c, "title").value).toBe("Loud");
    expect(kvKeys(section(c, "__custom")!)).toEqual([]);
    commit(control(c, "title"), "Quiet");
    expect(firstChild().attributes).toEqual({ TITLE: "Quiet" });

    await renderPanel();
    await chooseValueSource(c, "title", "ref");
    expect(firstChild().$props).toEqual({ title: { $ref: "#/state/username" } });
    expect(firstChild().attributes).toBeUndefined();
  });

  test("mixed text in a reflected attribute moves to $props too", async () => {
    registerSlide();
    openDoc(slideDoc({ attributes: { title: "Loud" } }), ["children", 0]);
    const c = await renderPanel();
    await chooseValueSource(c, "title", "template");
    expect(firstChild().$props).toEqual({ title: "${state.username}" });
    expect(firstChild().attributes).toBeUndefined();
  });

  test("an attribute named like a prop that is no DOM property is not the prop's", async () => {
    /* The runtime draws `$props` here; the attribute reaches nothing. A differently cased one is an
       ordinary custom attribute and stays in Custom. */
    registerSlide();
    openDoc(slideDoc({ $props: { ribbon: "Props" }, attributes: { Ribbon: "Attr" } }), [
      "children",
      0,
    ]);
    const c = await renderPanel();
    expect(control(c, "ribbon").value).toBe("Props");
    expect(kvKeys(section(c, "__custom")!)).toEqual(["Ribbon"]);
    commit(control(c, "ribbon"), "Edited");
    expect(firstChild().$props).toEqual({ ribbon: "Edited" });
    expect(firstChild().attributes).toEqual({ Ribbon: "Attr" });
  });

  test("an attribute spelled exactly like such a prop is listed in Custom too", async () => {
    registerSlide();
    openDoc(slideDoc({ $props: { ribbon: "Props" }, attributes: { ribbon: "Attr" } }), [
      "children",
      0,
    ]);
    const c = await renderPanel();
    expect(control(c, "ribbon").value).toBe("Props");
    expect(kvKeys(section(c, "__custom")!)).toEqual(["ribbon"]);
  });

  test("clearing a prop held twice removes both, so the shadowed one does not come back", async () => {
    registerSlide();
    openDoc(slideDoc({ $props: { tag: "Props" }, attributes: { "props.tag": "Shorthand" } }), [
      "children",
      0,
    ]);
    let c = await renderPanel();
    expect(control(c, "tag").value).toBe("Props");
    chip(c, "tag")!.click();
    expect(firstChild().$props).toBeUndefined();
    expect(firstChild().attributes).toBeUndefined();
    c = await renderPanel();
    expect(control(c, "tag").value).toBe("");
    expect(chip(c, "tag")?.dataset.state).not.toBe("set");
  });

  test("editing a prop held twice leaves it one source", async () => {
    registerSlide();
    openDoc(slideDoc({ $props: { tag: "Props" }, attributes: { "props.tag": "Shorthand" } }), [
      "children",
      0,
    ]);
    const c = await renderPanel();
    commit(control(c, "tag"), "Edited");
    expect(firstChild().$props).toEqual({ tag: "Edited" });
    expect(firstChild().attributes).toBeUndefined();
  });

  test("both spellings of one shorthand key are cleared together", async () => {
    /* The live page reads whichever spelling the attribute list writes last, so leaving one behind
       would bring a value back. */
    registerSlide();
    openDoc(slideDoc({ attributes: { "props.Tag": "Up", "props.tag": "Low" } }), ["children", 0]);
    const c = await renderPanel();
    expect(control(c, "tag").value).toBe("Low");
    chip(c, "tag")!.click();
    expect(firstChild().attributes).toBeUndefined();
  });

  test("emptying a shorthand field on the way to new text keeps it in the shorthand", async () => {
    /* A live-preview commit fires while the field is empty; it must not drop the prop out of the
       attribute, or the next keystroke would land in $props. */
    registerSlide();
    openDoc(slideDoc({ attributes: { "data-k": "1", "props.tag": "Intro" } }), ["children", 0]);
    const c = await renderPanel();
    commit(control(c, "tag"), "");
    expect(firstChild().attributes).toEqual({ "data-k": "1", "props.tag": "" });
    await renderPanel();
    expect(chip(c, "tag")!.dataset.state).toBe("set");
    commit(control(c, "tag"), "Overview");
    expect(firstChild().attributes).toEqual({ "data-k": "1", "props.tag": "Overview" });
    expect(firstChild().$props).toBeUndefined();

    await renderPanel();
    chip(c, "tag")!.click();
    expect(firstChild().attributes).toEqual({ "data-k": "1" });
  });

  test("an empty top-level key or payload member is kept the same way", async () => {
    registerSlide();
    openDoc(
      slideDoc({
        attributes: { "data-jx-props": JSON.stringify({ ribbon: "Built" }) },
        tag: "Top",
      }),
      ["children", 0],
    );
    const c = await renderPanel();
    commit(control(c, "tag"), "");
    commit(control(c, "ribbon"), "");
    expect(firstChild().tag).toBe("");
    expect(firstChild().attributes).toEqual({ "data-jx-props": '{"ribbon":""}' });
    expect(firstChild().$props).toBeUndefined();
  });

  test("a data-jx-props payload is read, rewritten in place, and a binding leaves it", async () => {
    registerSlide();
    openDoc(slideDoc({ attributes: { "data-jx-props": JSON.stringify({ tag: "Built" }) } }), [
      "children",
      0,
    ]);
    const c = await renderPanel();
    expect(control(c, "tag").value).toBe("Built");
    commit(control(c, "tag"), "Rebuilt");
    expect(firstChild().attributes).toEqual({ "data-jx-props": '{"tag":"Rebuilt"}' });

    await renderPanel();
    await chooseValueSource(c, "tag", "template");
    expect(firstChild().$props).toEqual({ tag: "${state.username}" });
    expect(firstChild().attributes).toBeUndefined();
  });

  test("a prop with no source still writes $props", async () => {
    registerSlide();
    openDoc(slideDoc({ attributes: { "props.tag": "Intro" } }), ["children", 0]);
    const c = await renderPanel();
    commit(control(c, "ribbon"), "Why");
    expect(firstChild().$props).toEqual({ ribbon: "Why" });
    expect(firstChild().attributes).toEqual({ "props.tag": "Intro" });
  });
});

// ─── Provenance chips on component props (§6.7) ───────────────────────────────

describe("component prop provenance", () => {
  function registerDefaulted() {
    componentRegistry.push({
      path: "components/my-card.json",
      props: [
        { default: "Untitled", name: "title", type: "string" },
        { name: "subtitle", type: "string" },
      ],
      source: "jx",
      tagName: "my-card",
    });
  }

  test("a value set on the instance is the accent dot, and clicking it clears", async () => {
    registerDefaulted();
    openDoc(cardDoc({ title: "Mine" }), ["children", 0]);
    const c = await renderPanel();
    const dot = chip(c, "title")!;
    expect(dot.dataset.state).toBe("set");
    expect(dot.tagName.toLowerCase()).toBe("button");
    dot.click();
    expect(firstChild().$props).toBeUndefined();
  });

  test("an unset prop with a component default names the donor and jumps to it", async () => {
    registerDefaulted();
    openDoc(cardDoc(), ["children", 0]);
    const c = await renderPanel();
    const inherited = chip(c, "title")!;
    expect(inherited.dataset.state).toBe("inherited");
    expect(inherited.textContent!.trim()).toBe("from the component default");
    expect(inherited.getAttribute("title")).toContain("Untitled");
    inherited.click();
    expect(navCalls).toEqual(["components/my-card.json"]);
  });

  test("an unset prop with NO component default draws no chip at all", async () => {
    registerDefaulted();
    openDoc(cardDoc(), ["children", 0]);
    const c = await renderPanel();
    expect(chip(c, "subtitle")).toBeNull();
  });

  test("a bound prop is violet and names the signal, not the pointer", async () => {
    registerDefaulted();
    openDoc(cardDoc({ title: { $ref: "#/state/username" } }), ["children", 0]);
    const c = await renderPanel();
    const bound = chip(c, "title")!;
    expect(bound.dataset.state).toBe("bound");
    expect(bound.textContent!.trim()).toBe("username");
  });

  test("…and the chip OPENS it — §6.7 says a bound chip's click opens the source", async () => {
    /*
     * The Style tab's bound chip has long jumped to the Data panel. The Content tab's two bound
     * branches returned a `donor` and a `title` and no `onClick`, so the chip was a handler-less
     * span: the same promise, in the same table, kept on one tab and printed on the other.
     */
    const tab = openDoc(cardDoc({ title: { $ref: "#/state/username" } }), ["children", 0]);
    registerDefaulted();
    tab.doc.document.state = { username: { default: "" } };
    const ran: RanCommand[] = [];
    setActiveRegistry(recordingRegistry(ran));

    chip(await renderPanel(), "title")!.click();
    await flush();
    expect(ran).toEqual([
      { args: { tab: "data" }, id: "view.setActivity" },
      { args: { name: "username" }, id: "data.expandRow" },
    ]);
    setActiveRegistry(null);
  });

  test("a bound chip runs both reveal verbs, and a refused first verb does not stop the second", async () => {
    resetNotifications();
    const tab = openDoc(cardDoc({ title: { $ref: "#/state/username" } }), ["children", 0]);
    registerDefaulted();
    tab.doc.document.state = { username: { default: "" } };
    const ran: RanCommand[] = [];
    setActiveRegistry({
      ...createCommandRegistry({ getContext: emptyContext }),
      run: (id, args) => {
        ran.push({ args, id });
        if (id === "view.setActivity") {
          throw new RangeError(REFUSAL);
        }
        return Promise.resolve();
      },
    });
    const c = await renderPanel();
    expect(() => chip(c, "title")!.click()).not.toThrow();
    await flush();
    expect(ran.map((r) => r.id)).toEqual(["view.setActivity", "data.expandRow"]);
    expect(problems.map((r) => [r.source, r.message])).toEqual([["Content", REFUSAL]]);
    setActiveRegistry(null);
    resetNotifications();
  });

  test("a value delivered outside $props says where it is set", async () => {
    registerDefaulted();
    openDoc(
      { children: [{ attributes: { "props.title": "Mine" }, tagName: "my-card" }], tagName: "div" },
      ["children", 0],
    );
    const dot = chip(await renderPanel(), "title")!;
    expect(dot.dataset.state).toBe("set");
    expect(dot.getAttribute("title")).toBe(
      "Set by the props.title attribute — click to clear title",
    );
  });

  test("a chip whose donor this document does not define does not pretend to jump", async () => {
    // A `$ref` left over from a rename points at nothing. A chip that opened the Data panel and
    // Expanded a row that is not there would be a worse answer than one that only names it.
    registerDefaulted();
    openDoc(cardDoc({ title: { $ref: "#/state/ghost" } }), ["children", 0]);
    const bound = chip(await renderPanel(), "title")!;
    expect(bound.dataset.state).toBe("bound");
    expect(bound.tagName.toLowerCase()).toBe("span");
  });

  test("a $ref that points nowhere says so rather than naming an empty pointer", async () => {
    registerDefaulted();
    openDoc(cardDoc({ title: { $ref: "" } }), ["children", 0]);
    const c = await renderPanel();
    expect(chip(c, "title")!.textContent!.trim()).toBe("nothing yet");
  });

  test("dropping a prop bound to a def with no declared default just clears it", async () => {
    registerDefaulted();
    const tab = openDoc(cardDoc({ subtitle: { $ref: "#/state/username" } }), ["children", 0]);
    tab.doc.document.state = { username: {} };
    const c = await renderPanel();
    await chooseValueSource(c, "subtitle", "literal");
    expect(firstChild().$props?.subtitle).toBeUndefined();
  });

  test("an expression-valued prop reads as bound to a formula", async () => {
    registerDefaulted();
    openDoc(cardDoc({ title: { $expression: { operator: "=", target: null } } }), ["children", 0]);
    const c = await renderPanel();
    expect(chip(c, "title")!.textContent!.trim()).toBe("a formula");
  });

  test("a template-valued prop reads as bound to a template", async () => {
    registerDefaulted();
    openDoc(cardDoc({ title: "${state.username}" }), ["children", 0]);
    const c = await renderPanel();
    expect(chip(c, "title")!.textContent!.trim()).toBe("a template");
  });

  test("a bound HTML attribute names its signal too", async () => {
    openDoc(
      {
        children: [{ attributes: { href: { $ref: "#/state/url" } }, tagName: "link" }],
        state: { url: { default: "/x" } },
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();
    const bound = chip(c, "href")!;
    expect(bound.dataset.state).toBe("bound");
    expect(bound.textContent!.trim()).toBe("url");
  });
});

// ─── HTML attribute sections ──────────────────────────────────────────────────

describe("html attribute sections", () => {
  test("only sections applicable to the tag are rendered", async () => {
    openDoc({ children: [{ tagName: "p" }], tagName: "div" }, ["children", 0]);
    const c = await renderPanel();
    const labels = sectionLabels(c);
    expect(labels).toContain("Identity");
    expect(labels).toContain("Accessibility");
    expect(labels).not.toContain("Link");
    expect(labels).not.toContain("Table");
  });

  test("a set attribute auto-opens its section and marks it with a set dot", async () => {
    openDoc({ children: [{ attributes: { href: "/x" }, tagName: "a" }], tagName: "div" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    const link = sectionNamed(c, "Link")!;
    expect(link).not.toBeNull();
    expect(link.open).toBe(true);
    expect(link.querySelector('[part="dots"] [part="dot"][data-state="set"]')).not.toBeNull();
  });

  test("the section tally names its states and is not a control", async () => {
    openDoc(
      {
        children: [{ attributes: { href: "/x", target: "_blank" }, tagName: "a" }],
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();
    const dots = sectionNamed(c, "Link")!.querySelector('[part="dots"]')!;
    expect(dots.getAttribute("title")).toBe("2 set here");
    const marks = [...dots.querySelectorAll('[part="dot"]')];
    expect(marks.length).toBeGreaterThan(0);
    for (const mark of marks) {
      expect(mark.tagName.toLowerCase()).toBe("span");
    }
  });

  test("a section with nothing set hides its tally and draws no dot", async () => {
    openDoc({ children: [{ tagName: "a" }], tagName: "div" }, ["children", 0]);
    const c = await renderPanel();
    const dots = sectionNamed(c, "Link")!.querySelector('[part="dots"]')!;
    expect(dots.hasAttribute("hidden")).toBe(true);
    expect(dots.querySelector('[part="dot"]')).toBeNull();
  });

  test("a bound attribute tallies as bound, not set", async () => {
    openDoc(
      { children: [{ attributes: { href: "${$state.url}" }, tagName: "a" }], tagName: "div" },
      ["children", 0],
    );
    const c = await renderPanel();
    const dots = sectionNamed(c, "Link")!.querySelector('[part="dots"]')!;
    expect(dots.querySelector('[part="dot"][data-state="bound"]')).not.toBeNull();
    expect(dots.querySelector('[part="dot"][data-state="set"]')).toBeNull();
    expect(dots.getAttribute("title")).toBe("1 bound");
  });

  test("the Element section tallies its own rows", async () => {
    openDoc({ children: [{ $id: "hero", tagName: "p" }], tagName: "div" }, ["children", 0]);
    const c = await renderPanel();
    const dots = section(c, "__element")!.querySelector('[part="dots"]')!;
    expect(dots.querySelector('[part="dot"][data-state="set"]')).not.toBeNull();
  });

  test("every field row is reached by the tab's row rule", async () => {
    openDoc(
      {
        children: [{ attributes: { href: "/x", target: "_blank", title: "t" }, tagName: "a" }],
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();
    const surface: unknown = JSON.parse(
      readFileSync(new URL("../src/surfaces/properties-panel.json", import.meta.url), "utf8"),
    );
    if (!isJsonObject(surface) || !isJsonObject(surface.style)) {
      throw new TypeError("properties-panel.json has no style object");
    }
    const key = Object.keys(surface.style).find((k) =>
      k.includes('[part="row-slot"] > [part="row"]'),
    );
    expect(key).toBeDefined();
    const selectors = key!.split(",").map((part) => part.trim().replace(/^& /, ""));
    const rows = [...c.querySelectorAll('[part="row"]')].filter(
      (r) => r.closest('[part="color-field"]') === null,
    );
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) {
      expect(selectors.some((sel) => r.matches(sel))).toBe(true);
    }
  });

  test("text attribute commits after its debounce and clears via the set-dot", async () => {
    // <link> carries href in html-meta but is NOT an anchor, so it keeps the raw text widget
    // (the Link-target composite is scoped to a/area only).
    openDoc({ children: [{ attributes: { href: "/x" }, tagName: "link" }], tagName: "div" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    type(control(c, "href"), "/about");
    await sleep(460);
    expect(firstChild().attributes!.href).toBe("/about");

    await renderPanel();
    const dot = chip(c, "href")!;
    expect(dot.getAttribute("title")).toBe("Clear href");
    dot.click();
    expect(firstChild().attributes?.href).toBeUndefined();
  });

  test("boolean attribute renders a checkbox and clears via the set-dot", async () => {
    openDoc(
      { children: [{ attributes: { required: "required" }, tagName: "input" }], tagName: "div" },
      ["children", 0],
    );
    const c = await renderPanel();
    expect(control(c, "required").getAttribute("type")).toBe("checkbox");

    // Unchecking removes the attribute
    check(control(c, "required"), false);
    expect(firstChild().attributes?.required).toBeUndefined();

    // Set it again and clear via the dot
    openDoc(
      { children: [{ attributes: { required: "required" }, tagName: "input" }], tagName: "div" },
      ["children", 0],
    );
    await renderPanel();
    chip(c, "required")!.click();
    expect(firstChild().attributes?.required).toBeUndefined();
  });
});

// ─── Attribute dynamic slots (the value ladder) ───────────────────────────────

describe("attribute dynamic slots", () => {
  function linkDoc(href: JxAttributeValue = "/x"): JxMutableNode {
    return {
      children: [{ attributes: { href }, tagName: "link" }],
      state: { alt: { default: "/alt" }, url: { default: "/x" } },
      tagName: "div",
    };
  }

  test("attribute rows carry a mode chip beside the label", async () => {
    openDoc(linkDoc(), ["children", 0]);
    const c = await renderPanel();
    const mode = row(c, "href").querySelector('[part="source"]')!;
    expect(sourceLabel(c, "href")).toBe("Fixed value");
    // The chip is enabled, so its hint is the tip it renders rather than a title (ui.md §5.1).
    expect(hintOf(mode)).toBe("Value source for Href: Fixed value — click to change");
  });

  test("switching to ref mode binds the first signal; the picker rebinds", async () => {
    openDoc(linkDoc(), ["children", 0]);
    const c = await renderPanel();
    await chooseValueSource(c, "href", "ref");
    expect(firstChild().attributes!.href).toEqual({
      $ref: "#/state/alt",
    });

    await renderPanel();
    commit(control(c, "href"), "#/state/url");
    expect(firstChild().attributes!.href).toEqual({
      $ref: "#/state/url",
    });
  });

  test("a bound attribute drops to a fixed value in ONE action", async () => {
    openDoc(linkDoc({ $ref: "#/state/url" }), ["children", 0]);
    const c = await renderPanel();
    await chooseValueSource(c, "href", "template");
    expect(firstChild().attributes!.href).toBe("${state.alt}");
  });

  test("leaving and re-entering Fixed value restores the attribute's former literal", async () => {
    openDoc(linkDoc(), ["children", 0]);
    const c = await renderPanel();
    await chooseValueSource(c, "href", "ref");
    expect(firstChild().attributes!.href).toEqual({
      $ref: "#/state/alt",
    });

    await renderPanel();
    await chooseValueSource(c, "href", "literal");
    expect(firstChild().attributes!.href).toBe("/x");
  });

  test("template-valued attribute renders the template field and commits edits", async () => {
    openDoc(linkDoc("${state.url}/feed"), ["children", 0]);
    const c = await renderPanel();
    expect(sourceLabel(c, "href")).toBe("Mixed text");
    // Runs and chips by default: the literal text, and the tag by its name, never as `${…}`.
    await flush(6);
    expect(stripChips(c, "href")).toEqual(["Url"]);
    expect(row(c, "href").querySelector('[part="strip"]')?.textContent).not.toContain("${");
    const tf = await rawTemplate(c, "href");
    expect(tf.value).toBe("${state.url}/feed");
    commit(tf, "${state.alt}/feed");
    expect(firstChild().attributes!.href).toBe("${state.alt}/feed");
  });

  test("a chip in each kind of row opens the tag at that row's own place", async () => {
    const ran: RanCommand[] = [];
    setActiveRegistry(recordingRegistry(ran));
    registerCard();
    const press = async (c: Element, prop: string): Promise<void> => {
      const pill = row(c, prop).querySelector<HTMLElement>('[part="chip"] [part="control"]');
      if (!pill) {
        throw new TypeError(`no chip in row "${prop}"`);
      }
      pill.click();
      await flush(4);
    };
    const tagArg = (): CommandArgValues | undefined => ran.at(-1)?.args;
    try {
      openDoc({ children: [{ tagName: "p", textContent: "${state.msg}!" }], tagName: "div" }, [
        "children",
        0,
      ]);
      let c = await renderPanel();
      await flush(6);
      await press(c, "textContent");
      expect(ran.at(-1)?.id).toBe("canvas.setTagPopover");
      expect(tagArg()).toEqual({ tag: { index: 0, path: ["children", 0], slot: ["textContent"] } });

      // Computed children are one whole template in `children`, and the row says "Content".
      openDoc({ children: [{ children: "${state.items}", tagName: "ul" }], tagName: "div" }, [
        "children",
        0,
      ]);
      c = await renderPanel();
      await flush(6);
      await press(c, "textContent");
      expect(
        row(c, "textContent").querySelector('[part="strip"]')?.getAttribute("aria-label"),
      ).toBe("Content");
      expect(tagArg()).toEqual({ tag: { index: 0, path: ["children", 0], slot: ["children"] } });

      // A component's prop is a member of `$props`, and an attribute of `attributes`.
      openDoc(cardDoc({ title: "Hi ${state.username}" }), ["children", 0]);
      c = await renderPanel();
      await flush(6);
      await press(c, "title");
      expect(tagArg()).toEqual({
        tag: { index: 0, path: ["children", 0], slot: ["$props", "title"] },
      });
      openDoc(linkDoc("${state.url}/feed"), ["children", 0]);
      c = await renderPanel();
      await flush(6);
      await press(c, "href");
      expect(tagArg()).toEqual({
        tag: { index: 0, path: ["children", 0], slot: ["attributes", "href"] },
      });
    } finally {
      setActiveRegistry(null);
    }
  });

  test("a locked chip says which one source can supply the field", async () => {
    // With no signal to point at, a flag has only the fixed rung.
    openDoc({ children: [{ tagName: "p" }], tagName: "div" }, ["children", 0]);
    const c = await renderPanel();
    const source = row(c, "hidden").querySelector('[part="source"]')!;
    expect(source.querySelector('[part="control"]')!.hasAttribute("disabled")).toBe(true);
    expect(hintOf(source)).toBe("Only the Fixed value source can supply this field");
  });

  test("boolean attribute rows carry the mode chip and bind via ref", async () => {
    openDoc(
      {
        children: [{ attributes: { required: "required" }, tagName: "input" }],
        state: { mandatory: { default: true } },
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();
    expect(row(c, "required").querySelector('[part="source"]')).not.toBeNull();
    await chooseValueSource(c, "required", "ref");
    expect(firstChild().attributes!.required).toEqual({
      $ref: "#/state/mandatory",
    });
  });

  test("textContent row binds via ref mode and renders templates", async () => {
    openDoc(
      {
        children: [{ tagName: "p", textContent: "Hello" }],
        state: { msg: { default: "hi" } },
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();
    expect(row(c, "textContent").querySelector('[part="source"]')).not.toBeNull();
    await chooseValueSource(c, "textContent", "ref");
    expect(firstChild().textContent).toEqual({ $ref: "#/state/msg" });

    // Template-valued text content renders its runs and chips, and the characters one press away.
    openDoc({ children: [{ tagName: "p", textContent: "${state.msg}!" }], tagName: "div" }, [
      "children",
      0,
    ]);
    await renderPanel();
    await flush(6);
    expect(stripChips(c, "textContent")).toEqual(["Msg"]);
    const raw = await rawTemplate(c, "textContent");
    expect(raw.value).toBe("${state.msg}!");
  });
});

// ─── Link-target control (anchor href / target) ───────────────────────────────

function pageRoutesSetup() {
  resetStudioState({ isSiteProject: true, projectConfig: null });
  installMockPlatform({
    listDirectory: async (dir: string): Promise<DirEntry[]> => {
      if (dir === "pages") {
        return [
          { name: "index.json", path: "pages/index.json", type: "file" },
          { name: "about.json", path: "pages/about.json", type: "file" },
          { name: "notes.txt", path: "pages/notes.txt", type: "file" },
          { name: "blog", path: "pages/blog", type: "directory" },
        ];
      }
      if (dir === "pages/blog") {
        return [
          { name: "index.json", path: "pages/blog/index.json", type: "file" },
          { name: "[slug].json", path: "pages/blog/[slug].json", type: "file" },
        ];
      }
      return [];
    },
  });
}

function anchorDoc(attrs: Record<string, JxAttributeValue>): JxMutableNode {
  return { children: [{ attributes: attrs, tagName: "a" }], tagName: "div" };
}

function linkField(root: Element): HTMLElement | null {
  return root.querySelector('[data-prop="href"] [part="link-field"]');
}

describe("link-target control", () => {
  test("selected <a> renders the composite kind selector + value input", async () => {
    openDoc(anchorDoc({ href: "/about/" }), ["children", 0]);
    const c = await renderPanel();
    const field = linkField(c)!;
    expect(field).not.toBeNull();
    const kind = control(c, "href", "link-kind");
    expect(kind.value).toBe("internal");
    expect(options(kind)).toEqual(["internal", "external", "anchor", "mailto", "tel"]);
    // Internal kind → route picker (a select, not a field)
    expect(field.querySelector('[part="link-value"]')!.tagName.toLowerCase()).toBe("jx-select");
  });

  test("changing kind to Email recomposes the href with the mailto scheme", async () => {
    openDoc(anchorDoc({ href: "a@b.com" }), ["children", 0]);
    const c = await renderPanel();
    commit(control(c, "href", "link-kind"), "mailto");
    expect(firstChild().attributes!.href).toBe("mailto:a@b.com");
  });

  test("entering an external URL composes and commits the href", async () => {
    openDoc(anchorDoc({ href: "https://old.com" }), ["children", 0]);
    const c = await renderPanel();
    expect(control(c, "href", "link-kind").value).toBe("external");
    type(control(c, "href", "link-value"), "https://new.com");
    await sleep(460);
    expect(firstChild().attributes!.href).toBe("https://new.com");
  });

  test("an anchor input target composes a #fragment href", async () => {
    openDoc(anchorDoc({ href: "#top" }), ["children", 0]);
    const c = await renderPanel();
    const input = control(c, "href", "link-value");
    expect(input.value).toBe("top");
    type(input, "footer");
    await sleep(460);
    expect(firstChild().attributes!.href).toBe("#footer");
  });

  test("clearing the value via the set-dot removes the href attribute", async () => {
    openDoc(anchorDoc({ href: "https://x.com" }), ["children", 0]);
    const c = await renderPanel();
    chip(c, "href")!.click();
    expect(firstChild().attributes?.href).toBeUndefined();
  });

  test("Internal picker lists routes derived from the pages/ tree", async () => {
    pageRoutesSetup();
    const tab = resetWorkspaceWithTab(anchorDoc({ href: "/about/" }), {
      documentPath: "pages/index.json",
    });
    tab.session.selection = [["children", 0]];

    // First pass kicks off the async recursive walk; the routes land a turn or two later.
    await renderPanel();
    await flush(6);
    const c = await renderPanel();
    const routes = options(control(c, "href", "link-value"));
    expect(routes).toContain("/");
    expect(routes).toContain("/about/");
    expect(routes).toContain("/blog/");
    expect(routes).toContain("/blog/:slug");
    // .txt files are not routes
    expect(routes).not.toContain("/notes/");
  });

  test("choosing a route from the Internal picker commits it as the href", async () => {
    pageRoutesSetup();
    const tab = resetWorkspaceWithTab(anchorDoc({ href: "/about/" }), {
      documentPath: "pages/index.json",
    });
    tab.session.selection = [["children", 0]];
    await renderPanel();
    await flush(6);
    const c = await renderPanel();
    commit(control(c, "href", "link-value"), "/blog/");
    expect(firstChild().attributes!.href).toBe("/blog/");
  });

  test("a bound href ($ref) falls back to the raw widget, not the Link-target control", async () => {
    openDoc(anchorDoc({ href: { $ref: "#/state/url" } }), ["children", 0]);
    const c = await renderPanel();
    expect(linkField(c)).toBeNull();
    // The raw widget path renders inside the href row
    expect(c.querySelector('[data-prop="href"]')).not.toBeNull();
  });

  test("a template-string href (${…}) is drawn as its tag, not as the link control", async () => {
    openDoc(anchorDoc({ href: "${item.url}" }), ["children", 0]);
    const c = await renderPanel();
    expect(linkField(c)).toBeNull();
    await flush(6);
    expect(stripChips(c, "href")).toEqual(["Url"]);
    const raw = await rawTemplate(c, "href");
    expect(raw.value).toBe("${item.url}");
  });

  test("the target attribute is a real enum picker with all four keywords", async () => {
    openDoc(anchorDoc({ href: "/x", target: "_blank" }), ["children", 0]);
    const c = await renderPanel();
    const picker = control(c, "target");
    expect(picker.value).toBe("_blank");
    expect(options(picker)).toEqual(["", "_self", "_blank", "_parent", "_top"]);
  });

  test("target picker change commits; the empty row clears the attribute", async () => {
    openDoc(anchorDoc({ href: "/x", target: "_blank" }), ["children", 0]);
    const c = await renderPanel();
    commit(control(c, "target"), "_self");
    expect(firstChild().attributes!.target).toBe("_self");

    await renderPanel();
    commit(control(c, "target"), "");
    expect(firstChild().attributes?.target).toBeUndefined();
  });

  test("a listing failure degrades the route picker to the value it already holds", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: null });
    installMockPlatform({
      listDirectory: async () => {
        throw new Error("nope");
      },
    });
    const tab = resetWorkspaceWithTab(anchorDoc({ href: "/about/" }), {
      documentPath: "pages/index.json",
    });
    tab.session.selection = [["children", 0]];
    await renderPanel();
    await flush(6);
    const c = await renderPanel();
    // Only the stand-in row for the current href survives; no enumerated routes. The kit's select
    // Synthesises it rather than letting the control lie about what it holds.
    expect(options(control(c, "href", "link-value"))).toEqual(["/about/"]);
  });
});

// ─── Custom attributes section ────────────────────────────────────────────────

describe("custom attributes section", () => {
  test("unknown attributes land in the auto-opened Custom section", async () => {
    openDoc(
      { children: [{ attributes: { "data-x": "1", id: "foo" }, tagName: "div" }], tagName: "div" },
      ["children", 0],
    );
    const c = await renderPanel();
    const custom = section(c, "__custom")!;
    expect(custom).not.toBeNull();
    expect(custom.open).toBe(true);
    expect(custom.querySelector('[part="dot"][data-state="set"]')).not.toBeNull();
    // Only data-x is custom; id is a known html attribute
    expect(kvKeys(custom)).toEqual(["data-x"]);
  });

  test("component prop names are excluded from custom attributes", async () => {
    registerCard();
    openDoc({ children: [{ attributes: { title2: "x" }, tagName: "my-card" }], tagName: "div" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    expect(kvKeys(section(c, "__custom")!)).toEqual(["title2"]);
  });

  test("attribute rows use metadata labels and keep abbreviations uppercase", async () => {
    openDoc(
      {
        children: [{ attributes: { "aria-label": "x", tabindex: "0" }, tagName: "div" }],
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();
    const name = (attr: string) => row(c, attr).querySelector('[part="row-name"]')?.textContent;
    expect(name("aria-label")).toBe("ARIA Label");
    expect(name("tabindex")).toBe("Tab Index");
  });

  test("the remove button takes the attribute away immediately", async () => {
    openDoc({ children: [{ attributes: { "data-x": "1" }, tagName: "div" }], tagName: "div" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    const remove = section(c, "__custom")!.querySelector('[part="kv-remove"] [part="control"]');
    if (!(remove instanceof HTMLElement)) {
      throw new TypeError("the custom attribute row drew no remove control");
    }
    expect(remove.getAttribute("aria-label")).toBe("Remove data-x");
    remove.click();
    expect(firstChild().attributes?.["data-x"]).toBeUndefined();
  });

  test("+ Add attribute asks for a name and writes it, on an element with none yet", async () => {
    openDoc({ children: [{ tagName: "p" }], tagName: "div" }, ["children", 0]);
    const c = await renderPanel();
    action(section(c, "__custom")!, "+ Add attribute")!.click();
    await flush();
    const field = document.querySelector<HTMLInputElement>(
      'jx-dialog input, [role="dialog"] input',
    )!;
    field.value = "data-role";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    await flush();
    expect(firstChild().attributes).toEqual({ "data-role": "true" });
  });

  test("+ Add attribute refuses a name the DOM cannot set, or one the element already has", async () => {
    openDoc({ children: [{ attributes: { "data-x": "1" }, tagName: "p" }], tagName: "div" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    action(section(c, "__custom")!, "+ Add attribute")!.click();
    await flush();
    for (const refused of ["1x", "-x"]) {
      await answerPromptDialog(refused);
      expect(document.body.textContent).toContain("Start with a letter");
    }
    await answerPromptDialog("Data-X");
    expect(document.body.textContent).toContain("This element already has data-x.");
    expect(firstChild().attributes).toEqual({ "data-x": "1" });
    await answerPromptDialog(null);
  });

  /** A div whose `data-level` reads a state entry, as `user-card`'s root does in the examples. */
  function boundCustomDoc(value: JxAttributeValue): JxMutableNode {
    return {
      children: [{ attributes: { "data-level": value, "data-x": "1" }, tagName: "div" }],
      state: { levelClass: { default: "beginner" }, otherClass: { default: "expert" } },
      tagName: "div",
    };
  }

  test("a $ref-bound custom attribute draws the bound chip and pointer, not [object Object]", async () => {
    openDoc(boundCustomDoc({ $ref: "#/state/levelClass" }), ["children", 0]);
    const c = await renderPanel();
    const custom = section(c, "__custom")!;
    expect(custom.textContent).not.toContain("[object Object]");
    // Only the fixed attribute is a key/value pair; the bound one is an attribute row.
    expect(kvKeys(custom)).toEqual(["data-x"]);
    const bound = chip(custom, "data-level")!;
    expect(bound.dataset.state).toBe("bound");
    expect(bound.textContent!.trim()).toBe("levelClass");
    expect(sourceLabel(c, "data-level")).toBe("From data…");
    expect(control(custom, "data-level").value).toBe("#/state/levelClass");
  });

  test("the bound custom attribute's picker rebinds it to another entry", async () => {
    openDoc(boundCustomDoc({ $ref: "#/state/levelClass" }), ["children", 0]);
    const c = await renderPanel();
    commit(control(section(c, "__custom")!, "data-level"), "#/state/otherClass");
    expect(firstChild().attributes?.["data-level"]).toEqual({ $ref: "#/state/otherClass" });
  });

  test("a bound custom attribute tallies as bound, not set", async () => {
    openDoc(boundCustomDoc({ $ref: "#/state/levelClass" }), ["children", 0]);
    const c = await renderPanel();
    const dots = section(c, "__custom")!.querySelector('[part="dots"]')!;
    expect(dots.getAttribute("title")).toBe("1 set here · 1 bound");
    expect(dots.querySelector('[part="dot"][data-state="bound"]')).not.toBeNull();
  });

  test("a template-bound custom attribute tallies as bound too", async () => {
    openDoc(boundCustomDoc("${state.levelClass}"), ["children", 0]);
    const c = await renderPanel();
    const custom = section(c, "__custom")!;
    expect(kvKeys(custom)).toEqual(["data-x"]);
    expect(chip(custom, "data-level")!.dataset.state).toBe("bound");
    expect(custom.querySelector('[part="dots"]')!.getAttribute("title")).toBe(
      "1 set here · 1 bound",
    );
  });
});

// ─── Debounced edits (real timers, consolidated) ──────────────────────────────

describe("debounced edits", () => {
  test("tag rename and custom attr rename commit after their debounce", async () => {
    openDoc(
      { attributes: { "data-keep": "old", "data-x": "1" }, children: [], tagName: "div" },
      [],
    );
    const c = await renderPanel();

    // Tag rename
    type(control(c, "tagName"), "section");

    // Custom attribute rename + value, on the same row: both cells land together.
    const xRow = row(section(c, "__custom")!, "data-x");
    type(xRow.querySelector('[part="kv-key"] [part="input"]')!, "data-y");
    type(xRow.querySelector('[part="kv-val"] [part="input"]')!, "2");

    // Same-key value-only edit on data-keep
    const keepRow = row(section(c, "__custom")!, "data-keep");
    type(keepRow.querySelector('[part="kv-val"] [part="input"]')!, "new");

    await sleep(700);

    const doc = docNow();
    expect(doc.tagName).toBe("section");
    // `data-x` is gone, renamed to `data-y` with its new value, and `data-keep` holds its edit.
    expect(doc.attributes).toEqual({ "data-keep": "new", "data-y": "2" });
  });

  test("number prop commits after the number-field debounce", async () => {
    registerCard();
    openDoc(cardDoc(), ["children", 0]);
    const c = await renderPanel();
    type(control(c, "count"), "5");
    await sleep(460);
    expect(firstChild().$props!.count).toBe("5");
  });
});

// ─── The Tag row ──────────────────────────────────────────────────────────────

describe("the Tag row is a bindable slot like any other", () => {
  /*
   * `tagName` may be a literal name or a `TagExpression` choosing between names. It was one
   * hardcoded textfield, which for a choice rendered `[object Object]` and let the first keystroke
   * replace the whole expression with whatever was typed. It is now the shared Value Source slot —
   * the same chip and the same expression editor as `href`, a style declaration or a handler.
   */
  const chosen = {
    $expression: {
      initial: "div",
      operator: "?:" as const,
      target: { $ref: "#/state/href" },
      value: "a",
    },
  };

  test("a fixed tag shows Fixed value and a typeable field", async () => {
    openDoc({ children: [{ children: [], tagName: "section" }], tagName: "x-card" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    expect(sourceLabel(c, "tagName")).toBe("Fixed value");
    expect(control(c, "tagName").value).toBe("section");
  });

  test("a chosen tag shows Formula, and never renders the object into a field", async () => {
    openDoc({ children: [{ children: [], tagName: chosen }], tagName: "x-card" }, ["children", 0]);
    const c = await renderPanel();
    expect(sourceLabel(c, "tagName")).toBe("Formula");
    expect(row(c, "tagName").textContent).not.toContain("[object Object]");
    expect(row(c, "tagName").querySelector('[part="control-host"]')).not.toBeNull();
  });

  test("the rungs are the two the schema permits — no template rung", async () => {
    // Derived from `SLOT_POSITION_SCHEMAS.elementTag`, not hand-listed. A `${…}` in tag position is
    // What the `TagName` pattern exists to reject, so the rung is correctly absent.
    expect(capsForPosition("elementTag")).toEqual(["literal", "expression"]);
    openDoc({ children: [{ children: [], tagName: "section" }], tagName: "x-card" }, [
      "children",
      0,
    ]);
    const c = await renderPanel();
    expect(await offeredRungs(c, "tagName")).toEqual(["literal", "expression"]);
  });
});

// ─── Definition vs instance ───────────────────────────────────────────────────

describe("editing a component definition is not editing an instance of it", () => {
  /*
   * A component's own root tag has a hyphen, so the old test — "the tag contains a dash" — said
   * yes to both. Open the component itself and the panel drew the INSTANCE form over the
   * definition: fields writing `$props` onto the definition's own root, and a "from the component"
   * badge whose click opened the document already in front of you.
   *
   * The distinguishing fact is whose document this is.
   */
  function openAs(documentPath: string) {
    componentRegistry.length = 0;
    componentRegistry.push({
      path: "components/my-card.json",
      props: [{ default: "Untitled", name: "title", type: "string" }],
      source: "jx",
      tagName: "my-card",
    });
    const tab = resetWorkspaceWithTab({
      children: [],
      state: { title: { default: "Untitled", type: "string" } },
      tagName: "my-card",
    });
    tab.documentPath = documentPath;
    tab.session.selection = [[]];
    return tab;
  }

  test("the definition shows DEFAULTS, and offers no jump to itself", async () => {
    openAs("components/my-card.json");
    const c = await renderPanel();
    expect(section(c, "__props")!.label).toBe("Component Defaults");
    // "→ Edit definition" from inside the definition is a link to here.
    expect(c.textContent).not.toContain("Edit definition");
    // …and the donor badge cannot say "from the component" when it IS the component.
    expect(c.textContent).not.toContain("the component default");
  });

  test("an instance keeps the settings form, the donor and the jump", async () => {
    componentRegistry.length = 0;
    componentRegistry.push({
      path: "components/my-card.json",
      props: [{ default: "Untitled", name: "title", type: "string" }],
      source: "jx",
      tagName: "my-card",
    });
    const tab = resetWorkspaceWithTab({
      children: [{ children: [], tagName: "my-card" }],
      tagName: "div",
    });
    tab.documentPath = "pages/index.json";
    tab.session.selection = [["children", 0]];
    const c = await renderPanel();
    expect(section(c, "__props")!.label).toBe("Component Settings");
    expect(c.textContent).toContain("Edit definition");
  });

  test("a default typed in the definition lands on the state entry, not on $props", async () => {
    const tab = openAs("components/my-card.json");
    const c = await renderPanel();
    type(control(c, "title"), "A card");
    await sleep(450);
    const doc = tab.doc.document;
    expect(doc.state?.["title"]).toMatchObject({ default: "A card" });
    expect(doc.$props).toBeUndefined();
  });
});

// ─── The Value Source switcher on the specialised rows ────────────────────────

describe("every bindable row carries the Value Source switcher", () => {
  function boundRowsDoc(attributes: Record<string, JxAttributeValue>, extra: JxMutableNode = {}) {
    return {
      children: [{ attributes, tagName: "a", ...extra }],
      state: { alt: { default: "/alt" }, hidden: { default: false }, url: { default: "/x" } },
      tagName: "div",
    };
  }

  test("an anchor's Link row offers Fixed value, From data and Mixed text", async () => {
    openDoc(boundRowsDoc({ href: "/about" }), ["children", 0]);
    const c = await renderPanel();
    expect(row(c, "href").querySelector('[part="link-kind"]')).not.toBeNull();
    expect(sourceLabel(c, "href")).toBe("Fixed value");
    expect(await offeredRungs(c, "href")).toEqual(["literal", "ref", "template"]);
  });

  test("an anchor's href binds to state, and back to a fixed link", async () => {
    openDoc(boundRowsDoc({ href: "/about" }), ["children", 0]);
    const c = await renderPanel();
    await chooseValueSource(c, "href", "ref");
    expect(firstChild().attributes!.href).toEqual({ $ref: "#/state/alt" });
    await renderPanel();
    expect(sourceLabel(c, "href")).toBe("From data…");
    expect(row(c, "href").querySelector('[part="link-kind"]')).toBeNull();
    await chooseValueSource(c, "href", "literal");
    expect(firstChild().attributes!.href).toBe("/about");
  });

  test("an anchor's href takes a template string", async () => {
    openDoc(boundRowsDoc({ href: "/about" }), ["children", 0]);
    const c = await renderPanel();
    await chooseValueSource(c, "href", "template");
    expect(firstChild().attributes!.href).toBe("${state.alt}");
  });

  test("an anchor's target is bindable too", async () => {
    openDoc(boundRowsDoc({ href: "/x", target: "_blank" }), ["children", 0]);
    const c = await renderPanel();
    expect(sourceLabel(c, "target")).toBe("Fixed value");
    await chooseValueSource(c, "target", "ref");
    expect(firstChild().attributes!.target).toEqual({ $ref: "#/state/alt" });
  });

  test("a popover target is bindable too", async () => {
    openDoc(
      {
        children: [
          { attributes: { popovertarget: "site-menu" }, tagName: "button" },
          { attributes: { id: "site-menu" }, tagName: "div" },
        ],
        state: { alt: { default: "x" } },
        tagName: "div",
      },
      ["children", 0],
    );
    const c = await renderPanel();
    expect(sourceLabel(c, "popovertarget")).toBe("Fixed value");
    await chooseValueSource(c, "popovertarget", "ref");
    expect(firstChild().attributes!.popovertarget).toEqual({ $ref: "#/state/alt" });
  });

  test("Class takes a template or a state entry", async () => {
    openDoc(boundRowsDoc({}, { className: "card" }), ["children", 0]);
    const c = await renderPanel();
    expect(sourceLabel(c, "className")).toBe("Fixed value");
    expect(await offeredRungs(c, "className")).toEqual(["literal", "ref", "template"]);
    await chooseValueSource(c, "className", "ref");
    expect(firstChild().className).toEqual({ $ref: "#/state/alt" });
    await renderPanel();
    await chooseValueSource(c, "className", "literal");
    expect(firstChild().className).toBe("card");
  });

  test("Hidden is a flag or a state entry, never a template", async () => {
    openDoc(boundRowsDoc({}), ["children", 0]);
    const c = await renderPanel();
    expect(sourceLabel(c, "hidden")).toBe("Fixed value");
    expect(await offeredRungs(c, "hidden")).toEqual(["literal", "ref"]);
    await chooseValueSource(c, "hidden", "ref");
    expect(firstChild().hidden).toEqual({ $ref: "#/state/alt" });
  });

  test("a bound Hidden shows the signal picker, and its flag stays unchecked", async () => {
    openDoc(boundRowsDoc({}, { hidden: { $ref: "#/state/hidden" } }), ["children", 0]);
    const c = await renderPanel();
    expect(sourceLabel(c, "hidden")).toBe("From data…");
    expect(row(c, "hidden").querySelector("select, jx-select")).not.toBeNull();
  });
});

// ─── popovertarget ────────────────────────────────────────────────────────────

describe("popovertarget control", () => {
  /** A trigger and two panels, so the picker has real ids to offer. */
  function popoverDoc(triggerAttrs: Record<string, JxAttributeValue> = {}): JxMutableNode {
    return {
      children: [
        { attributes: { ...triggerAttrs }, tagName: "button" },
        { attributes: { id: "site-menu", popover: "auto" }, tagName: "nav" },
        { attributes: { id: "search", popover: "auto" }, tagName: "div" },
        { attributes: { id: "not-a-popover" }, tagName: "section" },
      ],
      tagName: "div",
    };
  }

  test("a <button> gets a picker over the document's popovers, not a text field", async () => {
    openDoc(popoverDoc({ popovertarget: "site-menu" }), ["children", 0]);
    const c = await renderPanel();
    const picker = control(c, "popovertarget");
    // The ids that carry `popover`, and nothing else — `#not-a-popover` is absent, which is the
    // Whole point: a free-text field is what let six invokers name the wrong panel.
    expect(options(picker)).toEqual(["", "site-menu", "search", "jx:other"]);
    expect(picker.value).toBe("site-menu");
  });

  test("choosing an id commits it", async () => {
    openDoc(popoverDoc({ popovertarget: "site-menu" }), ["children", 0]);
    const c = await renderPanel();
    commit(control(c, "popovertarget"), "search");
    expect(firstChild().attributes!.popovertarget).toBe("search");
  });

  test("an id from another file stays selected and offered — the list cannot be complete", async () => {
    // A popovertarget resolves in the RENDERED DOM, and a page composes components whose internals
    // This document cannot see. So the picker offers what it can prove and refuses nothing.
    openDoc(popoverDoc({ popovertarget: "in-a-component" }), ["children", 0]);
    const c = await renderPanel();
    const picker = control(c, "popovertarget");
    expect(options(picker)).toEqual(["in-a-component", "", "site-menu", "search", "jx:other"]);
    expect(picker.value).toBe("in-a-component");
  });

  test("a bound value is drawn as its tag so it stays an expression", async () => {
    openDoc(popoverDoc({ popovertarget: "${state.which}" }), ["children", 0]);
    const c = await renderPanel();
    expect(row(c, "popovertarget").querySelector("jx-select")).toBeNull();
    await flush(6);
    expect(stripChips(c, "popovertarget")).toEqual(["Which"]);
    const raw = await rawTemplate(c, "popovertarget");
    expect(raw.value).toBe("${state.which}");
  });

  test("a non-invoker element is never offered the attribute at all", async () => {
    // `popovertarget` is declared `$elements: ["button", "input"]`, because the IDL mixin that
    // Defines it is included into exactly those two interfaces.
    openDoc(popoverDoc(), ["children", 3]);
    const c = await renderPanel();
    expect(c.querySelector('[data-prop="popovertarget"]')).toBeNull();
  });
});

// ─── From data… addresses the pointer grammar (studio.md §6.8) ───────────────

describe("From data… addresses the pointer grammar (§6.8)", () => {
  function pointerDoc(title: JsonValue | undefined): JxMutableNode {
    return {
      children: [{ $props: title === undefined ? {} : { title }, tagName: "my-card" }],
      state: {
        "a/b": { default: "slashed" },
        nav: { default: { data: { sections: [1, 2] } } },
      },
      tagName: "div",
    };
  }

  test("a signal named a/b is offered by name and written escaped", async () => {
    registerCard();
    openDoc(pointerDoc({ $ref: "#/state/nav" }), ["children", 0]);
    const c = await renderPanel();
    const picker = control(c, "title");
    expect(options(picker)).toContain("#/state/a~1b");
    expect([...picker.querySelectorAll("option")].map((o) => o.textContent.trim())).toContain(
      "a/b",
    );
    commit(picker, "#/state/a~1b");
    expect(firstChild().$props!.title).toEqual({ $ref: "#/state/a~1b" });
  });

  test("an escaped pointer reads back as its name in the chip", async () => {
    registerCard();
    openDoc(pointerDoc({ $ref: "#/state/a~1b" }), ["children", 0]);
    const c = await renderPanel();
    expect(control(c, "title").value).toBe("#/state/a~1b");
    expect(chip(c, "title")?.textContent).toBe("a/b");
  });

  test("the canvas scope adds the paths below an entry, and picking one writes it", async () => {
    registerCard();
    const tab = openDoc(pointerDoc({ $ref: "#/state/nav" }), ["children", 0]);
    tab.session.canvas.scope = { nav: { data: { sections: [1, 2] } } };
    const c = await renderPanel();
    const picker = control(c, "title");
    expect(options(picker)).toContain("#/state/nav/data/sections");
    expect(
      [...picker.querySelectorAll("option")].some((o) =>
        o.textContent.trim().startsWith("nav › data › sections"),
      ),
    ).toBe(true);
    commit(picker, "#/state/nav/data/sections");
    expect(firstChild().$props!.title).toEqual({
      $ref: "#/state/nav/data/sections",
    });
  });

  test("a deep binding's chip names the path, and a held path past the walk is a row", async () => {
    registerCard();
    const held = "#/state/nav/data/sections/length";
    const tab = openDoc(pointerDoc({ $ref: held }), ["children", 0]);
    tab.session.canvas.scope = { nav: { data: { sections: [1, 2] } } };
    const c = await renderPanel();
    expect(chip(c, "title")?.textContent).toBe("nav › data › sections › length");
    expect(control(c, "title").value).toBe(held);
  });

  test("a scope assigned after the first render adds the path rows", async () => {
    registerCard();
    const tab = openDoc(pointerDoc({ $ref: "#/state/nav" }), ["children", 0]);
    const c = await renderPanel();
    expect(options(control(c, "title"))).not.toContain("#/state/nav/data");
    tab.session.canvas.scope = { nav: { data: { sections: [1, 2] } } };
    await renderPanel();
    expect(options(control(c, "title"))).toContain("#/state/nav/data");
  });

  test("de-escalating a deep binding restores the default at its path", async () => {
    registerCard();
    openDoc(pointerDoc({ $ref: "#/state/nav/data" }), ["children", 0]);
    const c = await renderPanel();
    await chooseValueSource(c, "title", "literal");
    expect(firstChild().$props!.title).toBe(JSON.stringify({ sections: [1, 2] }));
  });
});
