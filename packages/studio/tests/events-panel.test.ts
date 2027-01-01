/**
 * Tests for the Inspector's **Logic** tab: `src/panels/events-panel.ts`, the flow, and
 * `src/surfaces/logic-panel.json`, the document it mounts.
 *
 * Events were always here. Repeating list, Condition, Observed Attributes, CSS Properties and CSS
 * Parts arrived from the Content tab when the Inspector was re-split by task (§6): wiring a
 * `$switch` and wiring a click handler are the same task, and they were two tabs apart.
 *
 * Everything is addressed by `part`, by `data-prop`, by `data-section` and by role, because the tab
 * is a document: there is no `sp-picker.event-mode`, no `.provenance-chip` and no `.style-row` to
 * find any more. Every mount is awaited — a document settles when it has rendered, and a kit
 * element's own template is one `connectedCallback` after that.
 *
 * Two seams the conversion moved, both asserted below:
 *
 * - **The tab owns its container.** `right-panel.ts` hands it over once and never renders into it
 *   again, so a test binds the host itself rather than rendering a template.
 * - **`isCustomElementDoc` is not injected any more.** It is `document.tagName.includes("-")` and
 *   nothing else, so a test states it by giving the document a hyphenated tag — one source of truth
 *   instead of a helper a caller could disagree with.
 */
import { answerPromptDialog, flush, installMockPlatform, pause, pointer } from "./harness";
import { hintOf } from "./kit-readers";
import { problems, resetNotifications, toasts } from "../src/services/notify";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { CommandArgValues } from "../src/commands/command-args";
import type { OpenMenuOptions } from "../src/surfaces/menu";
import type {
  JsonObject,
  JsonValue,
  JxDocumentValue,
  JxFunctionDef,
  JxMappedArray,
  JxMutableNode,
  JxPath,
  JxRef,
} from "@jxsuite/schema/types";

/**
 * The rung picker, the event-name list and the add-statement list are all the kit's MENU now — one
 * list of actions rather than three private popovers (studio-ui-guidelines.md §12.5). It is a
 * settled surface, so what is asserted here is what it is OFFERED and what a pick commits.
 */
const menus: OpenMenuOptions[] = [];
const ran: [string, CommandArgValues | undefined][] = [];
const reported = await import("../src/commands/run-reported");
void mock.module("../src/commands/run-reported", () => ({
  ...reported,
  runActiveReported: async (id: string, args?: CommandArgValues) => {
    ran.push([id, args]);
  },
}));
void mock.module("../src/surfaces/menu", () => ({
  openMenu: (options: OpenMenuOptions) => {
    menus.push(options);
    return { close: () => {} };
  },
}));

installMockPlatform();

const { activeTab, closeAllTabs } = await import("../src/workspace/workspace");
const { getNodeAtPath } = await import("../src/store");
const { initLayers } = await import("../src/ui/layers");
const { CODE_DEBOUNCE, INPUT_DEBOUNCE } = await import("../src/ui/timing");
const { resetSlotModeMemory } = await import("../src/ui/dynamic-slot");
const { resetWorkspaceWithTab } = await import("./harness");
const { EVENT_NAMES, bindLogicPanelHost } = await import("../src/panels/events-panel");
const { bumpLivePreviews } = await import("../src/services/live-preview-revision");

for (const id of ["layer-popover", "layer-modal", "layer-dialog"]) {
  if (!document.querySelector(`#${id}`)) {
    const el = document.createElement("div");
    el.id = id;
    document.body.append(el);
  }
}
initLayers();

// ─── Fixtures ────────────────────────────────────────────────────────────────

function makeDoc(tagName = "div"): JxMutableNode {
  return {
    children: [
      {
        onchange: { $ref: "#/state/handleClick" },
        onclick: { $prototype: "Function", body: "doIt()", parameters: [] },
        onfocus: "not-a-binding",
        oninput: { $expression: { operator: "=", target: null } },
        tagName: "button",
        textContent: "B",
      },
      { tagName: "p", textContent: "plain" },
    ],
    state: {
      handleClick: {
        $prototype: "Function",
        body: "console.log(1)",
        emits: [
          { description: "Save happened", name: "save", type: { text: "CustomEvent" } },
          { name: "" },
        ],
        parameters: [],
      },
      legacyHandler: { $handler: "x" },
    },
    tagName,
  };
}

// ─── Mounting ────────────────────────────────────────────────────────────────

let host: HTMLElement | null = null;

afterEach(() => {
  bindLogicPanelHost(null);
  host?.remove();
  host = null;
  menus.length = 0;
});

/**
 * Open the tab over a document, into an ATTACHED container of its own.
 *
 * The container is the one `right-panel.ts` builds and hands over once; nothing renders into it
 * again, which is exactly why the tab does not go through the dock's scheduler.
 */
async function logic(
  doc: JxMutableNode,
  selection: JxPath[] = [["children", 0]],
): Promise<HTMLElement> {
  const tab = resetWorkspaceWithTab(doc);
  tab.session.selection = selection;
  host = document.createElement("div");
  document.body.append(host);
  bindLogicPanelHost(host);
  await flush(6);
  return host;
}

/** Let a commit travel back through the watcher and the document's own bindings. */
const settle = () => flush(4);

function selectedNode(): JxMutableNode {
  const tab = activeTab.value!;
  const node = getNodeAtPath(tab.doc.document, tab.session.selection.at(-1)!);
  if (!node) {
    throw new Error("the selection names no node");
  }
  return node;
}

/** The repeater member a whole-children fixture is normalised to: the document's first child. */
function repeaterNow(): JxMutableNode {
  const { children } = activeTab.value!.doc.document;
  const member = Array.isArray(children) ? children[0] : undefined;
  if (member === undefined || isString(member)) {
    throw new Error("The document's first child is not a repeater member");
  }
  return member;
}

/** The repeater's `map` template. */
function mapNow(): JxMutableNode {
  const { map } = repeaterNow();
  if (!map) {
    throw new Error("The repeater has no map template");
  }
  return map;
}

/** An object-valued property as a JSON object, or undefined when it holds anything else. */
function objectAt(value: JxDocumentValue | JsonValue | undefined): JsonObject | undefined {
  return isJsonObject(value) ? value : undefined;
}

/** The last menu `openMenu` was asked to show. */
function lastMenu(): OpenMenuOptions {
  const menu = menus.at(-1);
  if (!menu) {
    throw new Error("No menu was opened");
  }
  return menu;
}

/** Run a row through the menu-wide `run(id)`, as a pick does. */
function runMenuRow(id: string): void {
  const { run } = lastMenu();
  if (!run) {
    throw new Error("The menu has no run handler");
  }
  run(id);
}

/** Run the menu's last row through its own `run`. */
function runLastMenuRow(): void {
  const last = lastMenu().rows.at(-1);
  if (!last?.run) {
    throw new Error("The menu's last row runs nothing of its own");
  }
  last.run();
}

/** The HTML element `selector` finds under `root`, or null. */
function htmlAt(root: ParentNode, selector: string): HTMLElement | null {
  const el = root.querySelector(selector);
  return el instanceof HTMLElement ? el : null;
}

/** A form control a reader can give a value to. */
type ValueControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement;

/** Whether `el` is a control that carries a `value`. */
function isValueControl(el: Element | null | undefined): el is ValueControl {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLButtonElement
  );
}

/** The value control `selector` finds under `root`; a missing one fails the test by name. */
function controlAt(root: ParentNode | null | undefined, selector: string): ValueControl {
  const el = root?.querySelector(selector);
  if (!isValueControl(el)) {
    throw new Error(`No value control matches ${selector}`);
  }
  return el;
}

/** Press a kit control the way a reader does: the click lands on the button inside it. */
function press(el: Element | null): void {
  expect(el).toBeTruthy();
  pointer(el!.querySelector('[part="control"]') ?? el!, "click");
}

/** Commit a control: the value is set and `change` fires, as a blur or a pick does. */
function commit(el: Element | null, value: string): void {
  const input = controlAt(el, '[part="input"], [part="control"]');
  input.value = value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Type into a control: it reports, and the event bubbles to the element that owns the handler. */
function type(el: Element | null, value: string): void {
  const input = controlAt(el, '[part="input"]');
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Which half of the body toggle is chosen.
 *
 * The pair is a RADIO group, not two toggles: the representation of a handler's body is a fact
 * about the document, so the buttons draw it and the flow decides it. `aria-checked` is where that
 * lands, and it is also what a screen reader hears.
 */
function checkedState(root: Element, part: string): string | null {
  return root.querySelector(`[part="${part}"] [part="control"]`)!.getAttribute("aria-checked");
}

const section = (root: Element, id: string) => htmlAt(root, `[data-section="${id}"]`);

const binding = (root: Element, key: string) =>
  htmlAt(root, `[data-event="${key}"][part="binding"]`);

const row = (root: Element, prop: string) => htmlAt(root, `[data-prop="${prop}"]`);

/** A section's `<details>`, the element a reader opens and shuts. */
function detailsIn(item: HTMLElement): HTMLDetailsElement {
  const details = item.querySelector('[part="details"]');
  if (!(details instanceof HTMLDetailsElement)) {
    throw new TypeError("The section renders no details element");
  }
  return details;
}

/** Open a menu from a chip and run one of its rows. */
async function pick(chip: Element | null, id: string): Promise<void> {
  press(chip);
  runMenuRow(id);
  await settle();
}

/** Open a section the way a reader does — through the details element the kit renders. */
async function openSection(item: HTMLElement, open: boolean): Promise<void> {
  const details = detailsIn(item);
  details.open = open;
  details.dispatchEvent(new Event("toggle"));
  await settle();
}

// ─── Empty states ────────────────────────────────────────────────────────────

describe("Logic tab — empty states", () => {
  test("no document open teaches how to get one, and offers it", async () => {
    /* The dock used to draw this itself, into each tab's container. It cannot any more: the
       container belongs to a mounted document. So the tab says its own words, which it should have
       all along, because "open a page" and "click something" are not the same instruction. */
    const c = await logic(makeDoc(), []);
    closeAllTabs();
    await settle();
    expect(c.querySelector('[part="empty-message"]')!.textContent).toContain("Open a page");
    expect(c.querySelector('[part="empty-action"]')!.textContent).toContain("Open a page…");
  });

  test("Open a page… runs the empty action — it opens quick search, not just a label", async () => {
    const c = await logic(makeDoc(), []);
    closeAllTabs();
    await settle();
    const { closeQuickSearch, isQuickSearchOpen } = await import("../src/panels/quick-search");
    expect(isQuickSearchOpen()).toBe(false);
    try {
      press(c.querySelector('[part="empty-action"]'));
      // `openPageAction().run()` dynamically imports quick-search.js and opens it.
      await flush(6);
      expect(isQuickSearchOpen()).toBe(true);
    } finally {
      closeQuickSearch();
    }
  });

  test("no selection shows the prompt", async () => {
    const c = await logic(makeDoc(), []);
    expect(c.querySelector('[part="empty-message"]')!.textContent).toContain(
      "Click anything on the canvas to wire it up.",
    );
  });

  test("a selection pointing at a missing node shows not-found", async () => {
    const c = await logic(makeDoc(), [["children", 9]]);
    expect(c.querySelector('[part="empty-message"]')!.textContent).toContain(
      "no longer on the page",
    );
  });
});

// ─── Bindings ────────────────────────────────────────────────────────────────

describe("Logic tab — rendering bindings", () => {
  test("one binding row per on* key with a valid binding", async () => {
    const c = await logic(makeDoc());
    // `onfocus` is a bare string, not a binding — excluded
    expect(c.querySelectorAll('[part="binding"]')).toHaveLength(3);
    expect(c.textContent).toContain("Event Bindings");
  });

  test("an inline function body renders the code field with its text", async () => {
    const c = await logic(makeDoc());
    const field = binding(c, "onclick")!.querySelector('[part="body-field"]')!;
    expect(controlAt(field, '[part="input"]').value).toBe("doIt()");
  });

  test("a formula body is an ISLAND filled with the expression editor", async () => {
    const c = await logic(makeDoc());
    const island = htmlAt(binding(c, "oninput")!, '[part="expression-host"]');
    expect(island).toBeTruthy();
    // The document renders the host node and NOTHING inside it; the flow MOUNTS its own document
    // Into it — the editor is a surface of its own now, not a lit template rendered beside one.
    expect(island!.querySelector('[part="expression"]')).toBeTruthy();
  });

  test("a ref body renders the handler select with the current ref and every function def", async () => {
    const c = await logic(makeDoc());
    const select = binding(c, "onchange")!.querySelector('[part="event-handler"]')!;
    expect(controlAt(select, '[part="control"]').value).toBe("#/state/handleClick");
    const labels = [...select.querySelectorAll('[part="option"] [part="text"]')].map(
      (o) => o.textContent,
    );
    expect(labels).toContain("— none —");
    expect(labels).toContain("handleClick");
    expect(labels).toContain("legacyHandler");
  });

  test("declared events are hidden for a plain document", async () => {
    const c = await logic(makeDoc());
    expect(c.querySelector('[part="declared-row"]')).toBeNull();
  });

  test("declared events are listed for a custom element document", async () => {
    const c = await logic(makeDoc("my-widget"));
    const rows = c.querySelectorAll('[part="declared-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("save");
    expect(rows[0]!.textContent).toContain("← handleClick");
    expect(rows[0]!.textContent).toContain("CustomEvent");
    // The second emit has no name and no type
    expect(rows[1]!.textContent).toContain("(unnamed)");
    expect(rows[1]!.querySelector('[part="event-type"]')!.hasAttribute("hidden")).toBe(true);
  });
});

// ─── Editing bindings ────────────────────────────────────────────────────────

describe("Logic tab — editing bindings", () => {
  test("renaming an event moves the binding to the new key", async () => {
    const c = await logic(makeDoc());
    await pick(binding(c, "onchange")!.querySelector('[part="event-name"]'), "onkeydown");
    expect(selectedNode().onchange).toBeUndefined();
    expect(selectedNode().onkeydown).toEqual({ $ref: "#/state/handleClick" });
  });

  test("renaming to the same key is a no-op", async () => {
    const c = await logic(makeDoc());
    await pick(binding(c, "onchange")!.querySelector('[part="event-name"]'), "onchange");
    expect(selectedNode().onchange).toEqual({ $ref: "#/state/handleClick" });
  });

  test("the name menu suggests this element's own keys and the ten worth offering", async () => {
    const c = await logic(makeDoc());
    press(binding(c, "onchange")!.querySelector('[part="event-name"]'));
    const { rows } = lastMenu();
    // Already bound first, then the suggestions, then the escape hatch — and no duplicates.
    expect(rows.slice(0, 3).map((r) => r.id)).toEqual(["onchange", "onclick", "oninput"]);
    expect(rows.map((r) => r.id)).toContain("onmouseleave");
    expect(rows.at(-1)!.id).toBe("__custom__");
    expect(rows.at(-1)!.dividerAbove).toBe(true);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    // The current key is the checked row.
    expect(rows.find((r) => r.id === "onchange")!.checked).toBe("true");
    // Every suggestion is a radio row and only the current name is checked; "Other…" is plain.
    const suggestions = rows.slice(0, -1);
    expect(suggestions.every((r) => r.radio === true)).toBe(true);
    expect(suggestions.filter((r) => r.checked === "true").map((r) => r.id)).toEqual(["onchange"]);
    expect(rows.at(-1)!.radio).toBeUndefined();
    expect(rows.at(-1)!.checked).toBeUndefined();
  });

  test("an event NOT in the suggestion list can still be bound — the point of the field", async () => {
    /* Ten names in a closed picker meant `ondragover`, `onpointerdown`, `onwheel` and every custom
       event a component emits were unbindable from the Inspector. §6.1 asks for a free-form field
       instead of a hard-coded list of ten; the list is a list of SUGGESTIONS, and its last row asks
       for any other name. */
    const c = await logic(makeDoc());
    press(binding(c, "onchange")!.querySelector('[part="event-name"]'));
    runLastMenuRow();
    await flush(6);
    await answerPromptDialog("onpointerdown");
    await settle();
    expect(selectedNode().onchange).toBeUndefined();
    expect(selectedNode().onpointerdown).toEqual({ $ref: "#/state/handleClick" });
  });

  test("…and a name that is not an event handler is refused", async () => {
    // Free-form is not unchecked: the field states the shape itself rather than writing `class` or
    // `Hello there` onto the element as a binding.
    const c = await logic(makeDoc());
    press(binding(c, "onchange")!.querySelector('[part="event-name"]'));
    runLastMenuRow();
    await flush(6);
    await answerPromptDialog("class");
    await settle();
    expect(selectedNode().onchange).toEqual({ $ref: "#/state/handleClick" });
    expect(selectedNode().class).toBeUndefined();
  });

  test("the rung picker speaks the one Value Source vocabulary", async () => {
    /* It used to read Inline code / Expression / Existing function — a private dialect for the
       ladder every other row in the inspector names Fixed value / From data… / Formula. */
    const c = await logic(makeDoc());
    press(binding(c, "onchange")!.querySelector('[part="event-source"]'));
    const { rows } = lastMenu();
    expect(rows.map((r) => r.id)).toEqual(["ref", "expression", "function"]);
    expect(rows.map((r) => r.title)).toEqual(["From data…", "Formula", "Inline function"]);
  });

  test("the chip names the rung the handler is on", async () => {
    const c = await logic(makeDoc());
    expect(binding(c, "onchange")!.querySelector('[part="event-source"]')!.textContent).toContain(
      "From data…",
    );
    expect(binding(c, "oninput")!.querySelector('[part="event-source"]')!.textContent).toContain(
      "Formula",
    );
  });

  test("switching to Formula replaces the value with an expression def", async () => {
    const c = await logic(makeDoc());
    await pick(binding(c, "onchange")!.querySelector('[part="event-source"]'), "expression");
    expect(selectedNode().onchange).toEqual({ $expression: { operator: "=", target: null } });
  });

  test("switching to Inline function replaces the value with an empty function def", async () => {
    const c = await logic(makeDoc());
    await pick(binding(c, "oninput")!.querySelector('[part="event-source"]'), "function");
    expect(selectedNode().oninput).toEqual({ $prototype: "Function", body: "", parameters: [] });
  });

  test("switching to From data… uses the first function def", async () => {
    const c = await logic(makeDoc());
    await pick(binding(c, "onclick")!.querySelector('[part="event-source"]'), "ref");
    expect(selectedNode().onclick).toEqual({ $ref: "#/state/handleClick" });
  });

  test("switching a handler away and back restores the body it left", async () => {
    resetSlotModeMemory();
    const c = await logic(makeDoc());
    await pick(binding(c, "onclick")!.querySelector('[part="event-source"]'), "expression");
    expect(selectedNode().onclick).toEqual({ $expression: { operator: "=", target: null } });
    await pick(binding(c, "onclick")!.querySelector('[part="event-source"]'), "function");
    expect(objectAt(selectedNode().onclick)?.body).toBe("doIt()");
  });

  test("switching to From data… with no function defs uses an empty ref", async () => {
    const c = await logic({
      children: [{ onclick: { $prototype: "Function", body: "x()" }, tagName: "button" }],
      tagName: "div",
    });
    await pick(binding(c, "onclick")!.querySelector('[part="event-source"]'), "ref");
    expect(selectedNode().onclick).toEqual({ $ref: "" });
  });

  test("ONE control clears a binding, and it carries the dot", async () => {
    /* The provenance chip cleared the key and the trash button beside it cleared the same key —
       two controls for one act, which studio-ui-guidelines.md §12.5 calls a defect. */
    const c = await logic(makeDoc());
    const clear = binding(c, "onchange")!.querySelector('[part="event-clear"]')!;
    expect(clear.querySelector('[part="dot"]')).toBeTruthy();
    expect(binding(c, "onchange")!.querySelectorAll('[part="event-clear"]')).toHaveLength(1);
    press(clear);
    await settle();
    expect(selectedNode().onchange).toBeUndefined();
  });

  test("a body keystroke writes once typing pauses", async () => {
    const c = await logic(makeDoc());
    type(binding(c, "onclick")!.querySelector('[part="body-field"]'), "save();");
    await settle();
    expect(selectedNode().onclick).toEqual({
      $prototype: "Function",
      body: "doIt()",
      parameters: [],
    });
    await pause(CODE_DEBOUNCE + 60);
    expect(selectedNode().onclick).toEqual({
      $prototype: "Function",
      body: "save();",
      parameters: [],
    });
  });

  test("leaving the body writes it at once", async () => {
    const c = await logic(makeDoc());
    const field = binding(c, "onclick")!.querySelector('[part="body-field"]');
    type(field, "sav");
    commit(field, "save();");
    await settle();
    expect(selectedNode().onclick).toEqual({
      $prototype: "Function",
      body: "save();",
      parameters: [],
    });
    // The keystroke's timer was cancelled: it would otherwise write the shorter text back.
    await pause(CODE_DEBOUNCE + 60);
    expect(selectedNode().onclick).toEqual({
      $prototype: "Function",
      body: "save();",
      parameters: [],
    });
  });

  test("a burst of typing is one undo entry", async () => {
    const c = await logic(makeDoc());
    const field = binding(c, "onclick")!.querySelector('[part="body-field"]');
    const before = activeTab.value!.history.snapshots.length;
    type(field, "s");
    type(field, "sa");
    type(field, "sav");
    await pause(CODE_DEBOUNCE + 60);
    expect(activeTab.value!.history.snapshots.length).toBe(before + 1);
  });

  test("a keystroke pending when the selection changes is dropped", async () => {
    const c = await logic(makeDoc());
    type(binding(c, "onclick")!.querySelector('[part="body-field"]'), "save();");
    activeTab.value!.session.selection = [["children", 1]];
    await settle();
    await pause(CODE_DEBOUNCE + 60);
    const first = getNodeAtPath(activeTab.value!.doc.document, ["children", 0]);
    expect(first?.onclick).toEqual({ $prototype: "Function", body: "doIt()", parameters: [] });
  });

  test("open-in-editor sets editingFunction, and the formula body opens the workspace", async () => {
    const c = await logic(makeDoc());
    press(binding(c, "onclick")!.querySelector('[part="open-editor"]'));
    expect(activeTab.value!.session.ui.editingFunction).toEqual({
      eventKey: "onclick",
      path: ["children", 0],
      type: "event",
    });

    press(binding(c, "oninput")!.querySelector('[part="open-editor"]'));
    expect(activeTab.value!.session.ui.editingFormula).toEqual({
      eventKey: "oninput",
      path: ["children", 0],
      type: "event",
    });
  });

  test("the handler select sets a new ref, and its blank row removes the binding", async () => {
    const c = await logic(makeDoc());
    commit(
      binding(c, "onchange")!.querySelector('[part="event-handler"]'),
      "#/state/legacyHandler",
    );
    await settle();
    expect(selectedNode().onchange).toEqual({ $ref: "#/state/legacyHandler" });

    commit(binding(c, "onchange")!.querySelector('[part="event-handler"]'), "");
    await settle();
    expect(selectedNode().onchange).toBeUndefined();
  });

  test("the expression island writes back through $expression", async () => {
    const c = await logic(makeDoc());
    const control = controlAt(
      binding(c, "oninput"),
      '[part="expression-host"] [part="operator"] [part="control"]',
    );
    control.value = "push";
    control.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    const expression = objectAt(selectedNode().oninput)?.$expression;
    expect(objectAt(expression)?.operator).toBe("push");
  });
});

// ─── Inline body modes (spec.md §20) ─────────────────────────────────────────

describe("Logic tab — inline body modes (spec.md §20)", () => {
  function structuredDoc(
    body: JxFunctionDef["body"],
    extra: Partial<JxFunctionDef> = {},
  ): JxMutableNode {
    return {
      children: [
        { onclick: { $prototype: "Function", body, parameters: [], ...extra }, tagName: "button" },
      ],
      tagName: "div",
    };
  }

  test("a string body is the Code mode: the toggle is there and Code is selected", async () => {
    const c = await logic(makeDoc());
    const b = binding(c, "onclick")!;
    expect(checkedState(b, "body-code")).toBe("true");
    expect(checkedState(b, "body-statements")).toBe("false");
    expect(b.querySelector('[part="body-field"]')).toBeTruthy();
    expect(b.querySelector('[part="statements-host"]')).toBeNull();
  });

  test("switching to Statements replaces the body with an empty array", async () => {
    const c = await logic(makeDoc());
    press(binding(c, "onclick")!.querySelector('[part="body-statements"]'));
    await settle();
    expect(selectedNode().onclick).toEqual({ $prototype: "Function", body: [], parameters: [] });
  });

  test("an array body mounts the statement editor and selects Statements", async () => {
    const c = await logic(structuredDoc([{ dispatchEvent: "ping" }]));
    await flush(4);
    const b = binding(c, "onclick")!;
    expect(checkedState(b, "body-statements")).toBe("true");
    expect(b.querySelector('[part="body-field"]')).toBeNull();
    const island = htmlAt(b, '[part="statements-host"]');
    expect(island).toBeTruthy();
    // The statement editor is a mounted document of its own, named by the handler it edits.
    expect(island!.dataset.jxRegion).toBe("inspector/statements:onclick");
    expect(island!.querySelector('[part="card"]')).toBeTruthy();
  });

  test("switching back to Code replaces the body with an empty string", async () => {
    const c = await logic(structuredDoc([]));
    press(binding(c, "onclick")!.querySelector('[part="body-code"]'));
    await settle();
    expect(selectedNode().onclick).toEqual({ $prototype: "Function", body: "", parameters: [] });
  });

  test("re-pressing the active mode preserves the existing body", async () => {
    const c = await logic(makeDoc());
    press(binding(c, "onclick")!.querySelector('[part="body-code"]'));
    await settle();
    expect(objectAt(selectedNode().onclick)?.body).toBe("doIt()");
  });

  test("statement editor edits write the inline binding through", async () => {
    const c = await logic(structuredDoc([]));
    await flush(4);
    const add = binding(c, "onclick")!.querySelector('[part="add-statement"]')!;
    press(add);
    runMenuRow("dispatch");
    await settle();
    expect(selectedNode().onclick).toEqual({
      $prototype: "Function",
      body: [{ dispatchEvent: "" }],
      parameters: [],
    });
  });

  test("dispatch statements offer the inline def's own declared emits", async () => {
    const c = await logic(structuredDoc([{ dispatchEvent: "" }], { emits: [{ name: "saved" }] }));
    await flush(4);
    const select = binding(c, "onclick")!.querySelector(
      '[data-prop="dispatchEvent"] [part="select"]',
    )!;
    expect(select.tagName.toLowerCase()).toBe("jx-select");
    expect(
      [...select.querySelectorAll('[part="option"]')].map((o) => o.getAttribute("value")),
    ).toEqual(["saved"]);
  });
});

// ─── Add event ───────────────────────────────────────────────────────────────

describe("Logic tab — add event", () => {
  test("picks the first unused event name and refs the first function", async () => {
    const c = await logic(makeDoc());
    press(c.querySelector('[part="add-event"]'));
    await settle();
    // Onclick/oninput/onchange taken; onfocus is a plain string (truthy) — onsubmit is next free
    expect(selectedNode().onsubmit).toEqual({ $ref: "#/state/handleClick" });
  });

  test("falls back to onclick + an inline function with no defs", async () => {
    const c = await logic({
      children: [{ tagName: "p", textContent: "x" }],
      tagName: "div",
    });
    press(c.querySelector('[part="add-event"]'));
    await settle();
    expect(selectedNode().onclick).toEqual({ $prototype: "Function", body: "", parameters: [] });
  });

  test("a click that lands after the tab closed is a no-op, not a crash on a gone document", async () => {
    const c = await logic(makeDoc());
    const addBtn = c.querySelector('[part="add-event"]');
    // The tab closes (activeTab.value → null) before the click on the still-rendered stale button
    // Lands — `addEventBinding` reads `activeTab.value` fresh, so it must refuse rather than read
    // A document that is gone.
    closeAllTabs();
    press(addBtn);
    await settle();
    expect(activeTab.value).toBeNull();
  });

  test("EVENT_NAMES exposes the standard handler list", () => {
    expect(EVENT_NAMES).toContain("onclick");
    expect(EVENT_NAMES).toContain("onmouseleave");
  });
});

// ─── Repeating list (arrived from Content, §6) ───────────────────────────────

function repeaterDoc(extra: Partial<JxMappedArray> = {}): JxMutableNode {
  return {
    children: {
      $prototype: "Array",
      items: { $ref: "#/state/posts" },
      map: { tagName: "li" },
      ...extra,
    },
    state: { posts: { default: ["a"] } },
    tagName: "ul",
  };
}

/**
 * A repeater whose `items` is a formula. The Logic tab renders that state (the formula rung of the
 * Items row), but `JxMappedArray.items` is typed `Bindable<JsonValue[]>`, which has no
 * `$expression` member yet, so this fixture is written as plain JSON.
 */
function formulaItemsDoc(): JxMutableNode {
  const fixture: JsonObject = {
    children: {
      $prototype: "Array",
      items: { $expression: { operator: "!", target: null } },
      map: { tagName: "li" },
    },
    state: { posts: { default: ["a"] } },
    tagName: "ul",
  };
  /* SAFETY: every key here is a JxMutableNode key holding the value that type declares, except
     `children.items`, a `JxExpressionDef` the panel reads through its own `$expression` check
     rather than as an array, which is exactly the branch these tests drive. */
  return fixture as JxMutableNode;
}

describe("Logic tab — repeating list", () => {
  beforeEach(() => {
    resetSlotModeMemory();
  });

  test("a map node shows Repeating list and no Events section", async () => {
    const c = await logic(repeaterDoc());
    expect(section(c, "repeater")).not.toBeNull();
    // A repeater has no `on*` position the renderer would ever mount.
    expect(section(c, "events")).toBeNull();
    expect(row(c, "items")).not.toBeNull();
  });

  test("Items is a real field row — a kit field, a source chip and a set dot", async () => {
    const c = await logic(repeaterDoc());
    const items = row(c, "items")!;
    expect(items.tagName.toLowerCase()).toBe("jx-field");
    expect(items.querySelector('[part="label"]')!.textContent).toBe("Items");
    expect(items.querySelector('[part="source"]')).toBeTruthy();
    expect(items.querySelector('[part="set"] [part="dot"]')).toBeTruthy();
  });

  test("Filter and Sort are always rows — no + Add link seeding a binding to nothing", async () => {
    const c = await logic(repeaterDoc());
    expect(row(c, "filter")).not.toBeNull();
    expect(row(c, "sort")).not.toBeNull();
    expect(c.textContent).not.toContain("Add filter");
    expect(c.textContent).not.toContain("Add sort");
    // Unset, so the dot says so.
    expect(htmlAt(row(c, "filter")!, '[part="dot"]')?.dataset.state).toBe("unset");
  });

  /** A repeater over a document that declares functions a Filter or Sort can name. */
  const named = () => ({
    ...repeaterDoc(),
    state: {
      byName: { $expression: { operator: "-", target: 0, value: 0 }, parameters: ["a", "b"] },
      isLive: { $prototype: "Function", body: "return true;", parameters: ["item"] },
      isNew: { $prototype: "Function", body: "return true;", parameters: ["item"] },
      posts: { default: ["a"] },
    },
  });

  test("typing a function's name binds the filter to it; emptying it removes the key", async () => {
    const c = await logic(named());
    commit(row(c, "filter")!.querySelector('[part="text"]'), " isLive ");
    await settle();
    expect(repeaterNow().filter).toEqual({ $ref: "#/state/isLive" });
    // The row now reads From data…, and its list holds the functions, not the plain values.
    const options = [
      ...row(c, "filter")!.querySelectorAll('[part="select"] [part="option"] [part="text"]'),
    ].map((o) => o.textContent);
    expect(options).toEqual(["byName", "isLive", "isNew"]);
    press(row(c, "filter")!.querySelector('[part="set"]'));
    await settle();
    expect(repeaterNow().filter).toBeUndefined();

    commit(row(c, "sort")!.querySelector('[part="text"]'), "byName");
    await settle();
    expect(repeaterNow().sort).toEqual({ $ref: "#/state/byName" });
  });

  test("text that names no function is not saved, and says so", async () => {
    resetNotifications();
    const c = await logic(named());
    commit(row(c, "filter")!.querySelector('[part="text"]'), "posts");
    await settle();
    expect(repeaterNow().filter).toBeUndefined();
    expect(controlAt(row(c, "filter"), '[part="text"] [part="input"]').value).toBe("");
    expect([...toasts, ...problems].map((n) => n.message)).toEqual([
      "Filter takes the name of a function in this document. “posts” is not one.",
    ]);
  });

  test("a repeater field's keystroke waits out INPUT_DEBOUNCE and its change writes at once", async () => {
    // SAFETY: typed text in Items is a string, which `Bindable<JsonValue[]>` does not model.
    const c = await logic(repeaterDoc({ items: "a" as never }));
    type(row(c, "items")!.querySelector('[part="text"]'), "ab");
    await settle();
    expect<JxDocumentValue | undefined>(repeaterNow().items).toBe("a");
    await pause(INPUT_DEBOUNCE + 60);
    expect<JxDocumentValue | undefined>(repeaterNow().items).toBe("ab");

    type(row(c, "items")!.querySelector('[part="text"]'), "abc");
    commit(row(c, "items")!.querySelector('[part="text"]'), "abcd");
    await settle();
    expect<JxDocumentValue | undefined>(repeaterNow().items).toBe("abcd");
  });

  test("Filter binds when the entry is finished, not on a pause", async () => {
    const doc = named();
    const c = await logic({
      ...doc,
      state: { ...doc.state, isNewest: { $prototype: "Function", body: "", parameters: ["a"] } },
    });
    type(row(c, "filter")!.querySelector('[part="text"]'), "isNew");
    await pause(INPUT_DEBOUNCE + 60);
    expect(repeaterNow().filter).toBeUndefined();

    commit(row(c, "filter")!.querySelector('[part="text"]'), "isNewest");
    await settle();
    expect(repeaterNow().filter).toEqual({ $ref: "#/state/isNewest" });
  });

  test.each([[""], ["   "]])("emptying the text field to %p removes the key", async (text) => {
    resetNotifications();
    const c = await logic(repeaterDoc({ filter: "a > 1" }));
    commit(row(c, "filter")!.querySelector('[part="text"]'), text);
    await settle();
    expect(repeaterNow().filter).toBeUndefined();
    expect([...toasts, ...problems]).toHaveLength(0);
  });

  test.each([
    ["a $src entry without parameters", { $prototype: "Function", $src: "./f.js" }],
    ["a body that returns, without parameters", { $prototype: "Function", body: "return 1;" }],
  ])("%s is callable once a Filter names it", async (_name, entry) => {
    const doc = named();
    const c = await logic({ ...doc, state: { ...doc.state, later: entry } });
    commit(row(c, "filter")!.querySelector('[part="text"]'), "later");
    await settle();
    expect(repeaterNow().filter).toEqual({ $ref: "#/state/later" });
  });

  test("From data… with no function to pick writes nothing, and says so", async () => {
    resetNotifications();
    const c = await logic(repeaterDoc());
    await pick(row(c, "filter")!.querySelector('[part="source"]'), "ref");
    expect(repeaterNow().filter).toBeUndefined();
    expect([...toasts, ...problems].map((n) => n.message)).toEqual([
      "This document has no function for Filter to use.",
    ]);
  });

  test("a Filter bound to something that is not a function still shows it", async () => {
    const c = await logic(repeaterDoc({ filter: { $ref: "#/state/posts" } }));
    const options = [
      ...row(c, "filter")!.querySelectorAll('[part="select"] [part="option"] [part="text"]'),
    ].map((o) => o.textContent);
    expect(options).toEqual(["posts"]);
  });

  test("the Filter row's set dot removes the key outright", async () => {
    const c = await logic(repeaterDoc({ filter: "a > 1" }));
    press(row(c, "filter")!.querySelector('[part="set"]'));
    await settle();
    expect(repeaterNow().filter).toBeUndefined();
  });

  test("Items cannot be cleared: a repeater without a source is not a state to reach", async () => {
    const c = await logic(repeaterDoc());
    const set = controlAt(row(c, "items"), '[part="set"] [part="control"]');
    expect(set.disabled).toBe(true);
    expect(hintOf(row(c, "items")!.querySelector('[part="set"]'))).toBe(
      "Items is required, so it cannot be cleared",
    );
  });

  test("Edit template moves the selection into the map node", async () => {
    const c = await logic(repeaterDoc());
    press(c.querySelector('[part="edit-template"]'));
    expect(activeTab.value!.session.selection).toEqual([["children", 0, "map"]]);
  });

  test("dropping Items to a fixed value restores the signal's declared default", async () => {
    const c = await logic(repeaterDoc());
    await pick(row(c, "items")!.querySelector('[part="source"]'), "literal");
    // The fixed rung writes the default as JSON TEXT, which `Bindable<JsonValue[]>` does not model.
    expect<JxDocumentValue | undefined>(repeaterNow().items).toBe('["a"]');
  });

  test("picking the rung Items is already on is a no-op", async () => {
    const c = await logic(repeaterDoc());
    // Items already reads From data… (`{ $ref: "#/state/posts" }`) — picking "ref" again must not
    // Rewrite it.
    await pick(row(c, "items")!.querySelector('[part="source"]'), "ref");
    expect(repeaterNow().items).toEqual({ $ref: "#/state/posts" });
  });

  test("handler and Function state entries are excluded from the signal options", async () => {
    const c = await logic({
      children: { $prototype: "Array", items: { $ref: "#/state/posts" }, map: { tagName: "li" } },
      state: {
        fn: { $prototype: "Function", arguments: [], body: "" },
        onClick: { $handler: "x" },
        posts: { default: [] },
      },
      tagName: "ul",
    });
    const options = [
      ...row(c, "items")!.querySelectorAll('[part="select"] [part="option"] [part="text"]'),
    ].map((o) => o.textContent);
    expect(options).toEqual(["posts"]);
  });
});

// ─── Repeater fields in Formula mode (the control-host island) ───────────────

describe("Logic tab — a repeater field holding $expression is an island, like a binding", () => {
  beforeEach(() => {
    resetSlotModeMemory();
  });

  test("an Items field holding $expression mounts its own expression editor via control-host", async () => {
    const c = await logic(formulaItemsDoc());
    const island = htmlAt(row(c, "items")!, '[part="control-host"]');
    expect(island).toBeTruthy();
    // Same island contract the event bindings use (studio-ui-guidelines.md §9.4): the document
    // Renders the host and nothing inside it, and the flow mounts its own expression-editor
    // Document into it.
    expect(island!.querySelector('[part="expression"]')).toBeTruthy();
  });

  test("a stale control-host island is dropped on the next repaint once its field disappears", async () => {
    const c = await logic(formulaItemsDoc());
    expect(row(c, "items")!.querySelector('[part="control-host"]')).toBeTruthy();
    // Select the root instead: no longer a repeater, so `items`/`filter`/`sort` drop out of
    // `fields` entirely, and the "items" island this session already painted is now stale — the
    // Next repaint must not throw reaching for a plan that no longer exists.
    activeTab.value!.session.selection = [[]];
    await settle();
    expect(section(c, "repeater")).toBeNull();
  });
});

// ─── Condition ───────────────────────────────────────────────────────────────

function switchDoc(): JxMutableNode {
  return {
    children: {
      $prototype: "Array",
      items: [],
      map: {
        $switch: "${item.type}",
        cases: { alpha: { tagName: "div" }, beta: { tagName: "span" } },
        tagName: "li",
      },
    },
    tagName: "ul",
  };
}

const inMap: JxPath[] = [["children", 0, "map"]];

describe("Logic tab — condition", () => {
  beforeEach(() => {
    resetSlotModeMemory();
  });

  test("renders the expression row and one field row per case", async () => {
    const c = await logic(switchDoc(), inMap);
    const sw = section(c, "condition")!;
    expect(sw).not.toBeNull();
    expect(row(sw, "$switch")).not.toBeNull();
    const names = [...sw.querySelectorAll('[part="case-name"] [part="input"]')].map((i) =>
      isValueControl(i) ? i.value : null,
    );
    expect(names).toEqual(["alpha", "beta"]);
  });

  test("a case row carries the row vocabulary — data-prop and a control that removes it", async () => {
    const c = await logic(switchDoc(), inMap);
    const alpha = row(c, "case:alpha")!;
    expect(alpha.tagName.toLowerCase()).toBe("jx-field");
    const remove = alpha.querySelector('[part="case-remove"]')!;
    expect(remove.querySelector('[part="control"]')!.getAttribute("aria-label")).toBe(
      'Remove case "alpha"',
    );
    press(remove);
    await settle();
    expect(Object.keys(mapNow().cases ?? {})).toEqual(["beta"]);
  });

  test("the edit arrow navigates the selection into the case", async () => {
    const c = await logic(switchDoc(), inMap);
    press(row(c, "case:alpha")!.querySelector('[part="case-open"]'));
    expect(activeTab.value!.session.selection).toEqual([["children", 0, "map", "cases", "alpha"]]);
  });

  test("the edit arrow also draws that case, so what it renders is on screen", async () => {
    const doc: JxMutableNode = {
      children: [{ $switch: { $ref: "#/state/kind" }, cases: { beta: { tagName: "span" } } }],
      tagName: "ul",
    };
    const c = await logic(doc, [["children", 0]]);
    ran.length = 0;
    press(row(c, "case:beta")!.querySelector('[part="case-open"]'));
    expect(ran).toEqual([["canvas.setSwitchCase", { case: "beta", path: ["children", 0] }]]);
  });

  test("Add case appends a numbered one", async () => {
    const c = await logic(switchDoc(), inMap);
    press(c.querySelector('[part="add-case"]'));
    await settle();
    expect(Object.keys(mapNow().cases ?? {})).toEqual(["alpha", "beta", "case3"]);
  });

  test("renaming a case commits on change — the rename rebuilds the branch under it", async () => {
    /* It used to commit on a 500ms debounce off `input`, because a lit repaint mid-typing took the
       caret with it. A document's binding skips a write that resolved to the value the control
       already holds, so the field can commit when the reader is done with it. */
    const c = await logic(switchDoc(), inMap);
    commit(row(c, "case:alpha")!.querySelector('[part="case-name"]'), "gamma");
    await settle();
    expect(Object.keys(mapNow().cases ?? {})).toEqual(["beta", "gamma"]);
  });

  test("inside a map template the expression offers the $map signals", async () => {
    const c = await logic(switchDoc(), inMap);
    await pick(row(c, "$switch")!.querySelector('[part="source"]'), "ref");
    expect(mapNow().$switch).toEqual({ $ref: "$map/item" });

    const options = [...row(c, "$switch")!.querySelectorAll('[part="select"] [part="option"]')].map(
      (o) => o.getAttribute("value"),
    );
    expect(options).toContain("$map/item");
    expect(options).toContain("$map/index");
  });

  test("inside a map template the expression offers the item's fields too", async () => {
    const doc: JxMutableNode = {
      children: [
        {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { $switch: "${item.type}", cases: { a: { tagName: "div" } }, tagName: "li" },
        },
      ],
      state: { rows: [{ type: "a" }] },
      tagName: "ul",
    };
    const c = await logic(doc, inMap);
    await pick(row(c, "$switch")!.querySelector('[part="source"]'), "ref");

    const options = [...row(c, "$switch")!.querySelectorAll('[part="select"] [part="option"]')].map(
      (o) => o.getAttribute("value"),
    );
    expect(options).toEqual(["#/state/rows", "$map/item", "$map/item/type", "$map/index"]);
  });

  test("the Expression row offers no Fixed value rung — a $switch is inherently dynamic", async () => {
    const c = await logic(switchDoc(), inMap);
    press(row(c, "$switch")!.querySelector('[part="source"]'));
    expect(lastMenu().rows.map((r) => r.id)).not.toContain("literal");
  });

  test("committing a new choice on the $switch select writes a fresh $ref", async () => {
    const c = await logic(switchDoc(), inMap);
    await pick(row(c, "$switch")!.querySelector('[part="source"]'), "ref");
    commit(row(c, "$switch")!.querySelector('[part="select"]'), "$map/index");
    await settle();
    expect(mapNow().$switch).toEqual({ $ref: "$map/index" });
  });

  test("once From data… is the ONLY rung, the source chip locks (sourceLocked)", async () => {
    const c = await logic(switchDoc(), inMap);
    // Picking "ref" leaves $switch on the one rung it offers (`switchDiscriminant` is a $ref and
    // Nothing else) — the chip has nowhere left to move to, and disables rather than opening onto
    // A menu with nothing but the current choice checked.
    await pick(row(c, "$switch")!.querySelector('[part="source"]'), "ref");
    const source = row(c, "$switch")!.querySelector('[part="source"]')!;
    expect(source.querySelector('[part="control"]')!.hasAttribute("disabled")).toBe(true);
    expect(hintOf(source)).toBe("Only the From data source can supply this field");
  });
});

// ─── The custom element's outward contract ───────────────────────────────────

/** Fields to change on a fixture; `undefined` removes one. */
type Overrides = { [K in keyof JxMutableNode]?: JxMutableNode[K] | undefined };

function widgetDoc(overrides: Overrides = {}): JxMutableNode {
  const doc: JxMutableNode = {
    $shadow: "open",
    attributes: { part: "root" },
    children: [{ attributes: { part: "icon" }, tagName: "span" }],
    observedAttributes: ["label"],
    state: {
      label: { attribute: "label", default: "x", reflects: true, type: "string" },
      plain: { default: 1 },
    },
    style: { "--accent": "red", color: "blue" },
    tagName: "my-widget",
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      Reflect.deleteProperty(doc, key);
    } else {
      Reflect.set(doc, key, value);
    }
  }
  return doc;
}

describe("Logic tab — the custom element's outward contract", () => {
  test("observed attributes list the root array, each row naming the entry it writes", async () => {
    const c = await logic(widgetDoc(), [[]]);
    const observed = section(c, "observed")!;
    expect(observed).not.toBeNull();
    const kv = htmlAt(observed, '[part="kv"]')!;
    expect(kv.querySelector('[part="kv-name"]')!.textContent).toBe("label");
    expect(kv.querySelector('[part="kv-detail"]')!.textContent).toBe("→ label");
    expect(kv.querySelector('[part="kv-value"]')!.textContent).toBe("string");
    expect(kv.querySelector('[part="kv-tags"]')!.textContent).toBe("reflects");
    expect(kv.dataset.tone).toBe("");
    expect(observed.textContent).not.toContain("plain");
  });

  test("no attribute entries → the empty-state hint", async () => {
    const c = await logic(widgetDoc({ observedAttributes: undefined, state: { plain: 1 } }), [[]]);
    expect(section(c, "observed")!.textContent).toContain(
      "Attributes let a page set this component from markup",
    );
  });

  const userDoc = (overrides: Overrides = {}) =>
    widgetDoc({
      observedAttributes: undefined,
      state: {
        count: 3,
        firstName: { default: "a", type: "string" },
        fullName: { $prototype: "Function", body: "return 1" },
        scoreLabel: { default: "${state.count}", type: "string" },
      },
      ...overrides,
    });

  test("Add attribute offers unobserved entries by attribute name and writes both places", async () => {
    const c = await logic(userDoc(), [[]]);
    press(c.querySelector('[part="add-observed"]'));
    const menu = lastMenu();
    expect(menu.rows.map((r) => r.id)).toEqual(["count", "first-name", "__custom__"]);
    expect(menu.rows[1]!.title).toBe("first-name → firstName");
    await settle();
    const opener = c.querySelector('[part="add-observed"] [part="control"]');
    expect(opener?.getAttribute("aria-expanded")).toBe("true");

    runMenuRow("first-name");
    /* SAFETY: the flow ignores the handle `onClosed` is given. */
    menu.onClosed?.({} as never);
    await settle();
    const doc = activeTab.value!.doc.document;
    expect(doc.observedAttributes).toEqual(["first-name"]);
    expect(objectAt(doc.state?.firstName)?.attribute).toBe("first-name");
    // A Shape 1 value stays a value: only the list is written.
    runMenuRow("count");
    await settle();
    expect(activeTab.value!.doc.document.state?.count).toBe(3);
    expect(activeTab.value!.doc.document.observedAttributes).toEqual(["first-name", "count"]);
    expect(
      c.querySelector('[part="add-observed"] [part="control"]')?.getAttribute("aria-expanded"),
    ).not.toBe("true");
  });

  test("Add attribute is inert without a document", async () => {
    const c = await logic(userDoc(), [[]]);
    const button = c.querySelector('[part="add-observed"]')!;
    closeAllTabs();
    press(button);
    expect(menus).toHaveLength(0);
  });

  test("Open in Style does nothing without a document", async () => {
    const c = await logic(widgetDoc({ style: { color: "blue" } }), [[]]);
    const button = section(c, "cssprops")!.querySelector('[part="open-style"]');
    closeAllTabs();
    press(button);
    expect(activeTab.value ?? null).toBeNull();
  });

  test("Other name… observes a name the prompt accepted and refuses an uppercase or listed one", async () => {
    const c = await logic(userDoc({ observedAttributes: ["taken"] }), [[]]);
    press(c.querySelector('[part="add-observed"]'));
    runLastMenuRow();
    await flush(6);
    await answerPromptDialog("MaxItems");
    await settle();
    await answerPromptDialog("taken");
    await settle();
    expect(activeTab.value!.doc.document.observedAttributes).toEqual(["taken"]);
    await answerPromptDialog("max-items");
    await settle();
    expect(activeTab.value!.doc.document.observedAttributes).toEqual(["taken", "max-items"]);

    press(c.querySelector('[part="add-observed"]'));
    runLastMenuRow();
    await flush(6);
    await answerPromptDialog(null);
    await settle();
    expect(activeTab.value!.doc.document.observedAttributes).toEqual(["taken", "max-items"]);
  });

  test("the trash button stops observing", async () => {
    const c = await logic(widgetDoc(), [[]]);
    press(row(c, "attribute:label")!.querySelector('[part="kv-remove"]'));
    await settle();
    const doc = activeTab.value!.doc.document;
    expect(doc.observedAttributes).toBeUndefined();
    expect(objectAt(doc.state?.label)).toEqual({ default: "x", type: "string" });
  });

  test("a name that sets nothing declared is flagged", async () => {
    const c = await logic(
      widgetDoc({
        observedAttributes: ["Label", "ghost", "fn", "tpl"],
        state: {
          fn: { $prototype: "Function", body: "" },
          tpl: { default: "${state.fn}" },
        },
      }),
      [[]],
    );
    const note = (name: string) =>
      row(c, `attribute:${name}`)!.querySelector('[part="kv-note"]')!.textContent;
    expect(note("Label")).toBe("Attribute names are lowercase in HTML, so this never matches");
    expect(note("ghost")).toBe("Sets ghost, which this component does not declare");
    expect(note("fn")).toBe("Sets fn, which an attribute cannot set");
    expect(note("tpl")).toBe("Sets tpl, which an attribute cannot set");
    expect(row(c, "attribute:ghost")!.dataset.tone).toBe("warning");
  });

  test("an entry whose attribute is not observed is listed with its fix, and the fix observes it", async () => {
    const c = await logic(
      widgetDoc({
        observedAttributes: undefined,
        state: {
          $odd: { attribute: "odd", default: "x", reflects: true },
          userName: { attribute: "user-name", default: "a" },
        },
      }),
      [[]],
    );
    const user = row(c, "unlinked:userName")!;
    expect(user.querySelector('[part="kv-note"]')!.textContent).toBe(
      "Declared on userName, but not observed, so a page cannot set it",
    );
    expect(user.querySelector('[part="kv-fix"]')!.textContent).toContain("Observe as user-name");
    press(user.querySelector('[part="kv-fix"]'));
    await settle();
    expect(activeTab.value!.doc.document.observedAttributes).toEqual(["user-name"]);
    expect(row(c, "unlinked:userName")).toBeNull();

    press(row(c, "unlinked:$odd")!.querySelector('[part="kv-fix"]'));
    await settle();
    expect(objectAt(activeTab.value!.doc.document.state?.$odd)).toEqual({ default: "x" });
  });

  test("CSS Properties lists only custom properties", async () => {
    const c = await logic(widgetDoc(), [[]]);
    const cssProps = section(c, "cssprops")!;
    expect(cssProps.textContent).toContain("--accent");
    expect(cssProps.textContent).toContain("red");
    expect(cssProps.textContent).not.toContain("blue");
  });

  test("CSS Properties is present without custom properties, and a row opens the Style tab's Custom section", async () => {
    const c = await logic(widgetDoc({ style: { color: "blue" } }), [[]]);
    expect(section(c, "cssprops")!.textContent).toContain("Custom properties a page may override.");
    activeTab.value!.session.ui.activeSelector = ":hover";
    press(section(c, "cssprops")!.querySelector('[part="open-style"]'));
    await flush(6);
    const { ui } = activeTab.value!.session;
    expect(ui.activeSelector).toBeNull();
    expect(ui.styleSections.other).toBe(true);

    const d = await logic(widgetDoc(), [[]]);
    activeTab.value!.session.ui.activeSelector = ":hover";
    press(row(d, "cssprop:--accent")!.querySelector('[part="kv-open"]'));
    await flush(6);
    expect(activeTab.value!.session.ui.activeSelector).toBeNull();
    expect(activeTab.value!.session.ui.styleSections.other).toBe(true);
  });

  test("CSS Parts appear for a component's own $shadow or the project default, and not for light or $shadow: false", async () => {
    const shown = async (overrides: Overrides) =>
      section(await logic(widgetDoc(overrides), [[]]), "cssparts") !== null;
    expect(await shown({})).toBe(true);
    expect(await shown({ $shadow: undefined })).toBe(false);
    expect(await shown({ $shadow: false })).toBe(false);
    const { setProjectState } = await import("../src/state");
    /* SAFETY: only `projectConfig.defaults` is read. */
    setProjectState({ projectConfig: { defaults: { shadow: "open" } } } as never);
    try {
      expect(await shown({ $shadow: undefined })).toBe(true);
      expect(await shown({ $shadow: false })).toBe(false);
    } finally {
      setProjectState(null);
    }
  });

  test("CSS Parts lists the tree's parts, not the root's", async () => {
    const c = await logic(widgetDoc(), [[]]);
    const parts = section(c, "cssparts")!;
    expect(parts.textContent).not.toContain("root");
    expect(parts.textContent).toContain("icon");
    expect(parts.textContent).toContain("<span>");
  });

  test("a shadow component with no parts shows the empty message", async () => {
    const c = await logic(widgetDoc({ attributes: {}, children: [{ tagName: "span" }] }), [[]]);
    expect(section(c, "cssparts")!.textContent).toContain("Parts a page may style with ::part().");
  });

  test("a part list is split, the root's own part is not listed, and a row selects its element on the Content tab", async () => {
    const c = await logic(
      widgetDoc({
        children: [
          { tagName: "i", textContent: "x" },
          { children: [{ attributes: { part: "a b" }, tagName: "em" }], tagName: "div" },
        ],
      }),
      [[]],
    );
    const parts = section(c, "cssparts")!;
    expect([...parts.querySelectorAll('[part="kv-name"]')].map((n) => n.textContent)).toEqual([
      "a",
      "b",
    ]);
    press(row(c, "csspart:b")!.querySelector('[part="kv-open"]'));
    await flush(6);
    expect(activeTab.value!.session.selection).toEqual([["children", 1, "children", 0]]);
  });

  test("the contract sections are omitted for a non-root selection", async () => {
    const c = await logic(widgetDoc(), [["children", 0]]);
    expect(section(c, "observed")).toBeNull();
    expect(section(c, "cssprops")).toBeNull();
    expect(section(c, "cssparts")).toBeNull();
  });

  test("a plain document's root grows no contract sections at all", async () => {
    const c = await logic(widgetDoc({ tagName: "div" }), [[]]);
    expect(section(c, "observed")).toBeNull();
    expect(section(c, "cssparts")).toBeNull();
  });

  test.each([
    ["observed", "__observed"],
    ["cssprops", "__cssprops"],
    ["cssparts", "__cssparts"],
  ])("%s remembers being opened, through the inspector's own record", async (id, key) => {
    const c = await logic(widgetDoc(), [[]]);
    await openSection(section(c, id)!, true);
    expect(activeTab.value!.session.ui.inspectorSections[key]).toBe(true);

    await openSection(section(c, id)!, false);
    expect(activeTab.value!.session.ui.inspectorSections[key]).toBe(false);
  });

  test("Repeating list, Condition and Events stay shut when a reader shuts them", async () => {
    /* They were rendered with a hard-coded `open`, so collapsing one lasted until the next repaint
       — which, in a dock that repaints on every selection change, was immediately. */
    const c = await logic(repeaterDoc());
    await openSection(section(c, "repeater")!, false);
    expect(activeTab.value!.session.ui.inspectorSections["__repeater"]).toBe(false);
    expect(detailsIn(section(c, "repeater")!).open).toBe(false);
  });
});

describe("Logic tab — a repeater inside a repeater", () => {
  beforeEach(() => {
    resetSlotModeMemory();
  });

  const nested = (items: JxRef): JxMutableNode => ({
    children: [
      {
        $prototype: "Array",
        items: { $ref: "#/state/trips" },
        map: { children: [{ $prototype: "Array", items, map: { tagName: "li" } }], tagName: "ul" },
      },
    ],
    state: { trips: [{ name: "x", stops: [{ city: "y" }] }] },
    tagName: "div",
  });
  const innerPath: JxPath[] = [["children", 0, "map", "children", 0]];

  test("its Items offers the lists on the outer item and nothing else of it", async () => {
    const c = await logic(nested({ $ref: "#/state/trips" }), innerPath);
    const options = [...row(c, "items")!.querySelectorAll('[part="select"] [part="option"]')].map(
      (o) => o.getAttribute("value"),
    );
    expect(options).toEqual(["#/state/trips", "$map/item/stops"]);
  });

  test("a top-level repeater's Items has no outer item to read", async () => {
    const c = await logic(nested({ $ref: "#/state/trips" }), [["children", 0]]);
    const options = [...row(c, "items")!.querySelectorAll('[part="select"] [part="option"]')].map(
      (o) => o.getAttribute("value"),
    );
    expect(options).toEqual(["#/state/trips"]);
  });
});

// ─── From data… addresses the pointer grammar (studio.md §6.8) ───────────────

describe("Logic tab — Items addresses the pointer grammar (§6.8)", () => {
  const itemOptions = (c: HTMLElement) =>
    [...row(c, "items")!.querySelectorAll('[part="select"] [part="option"]')].map((o) =>
      o.getAttribute("value"),
    );
  const entryDoc = (): JxMutableNode => ({
    children: {
      $prototype: "Array",
      items: { $ref: "#/state/entry" },
      map: { tagName: "li" },
    },
    state: { entry: { default: {} }, "a/b": { default: [] } },
    tagName: "ul",
  });

  test("lists entry › $children from the scope, and writes the pointer picked", async () => {
    const tab = resetWorkspaceWithTab(entryDoc());
    tab.session.canvas.scope = { entry: { $children: [1, 2] }, "a/b": [] };
    tab.session.selection = [["children", 0]];
    host = document.createElement("div");
    document.body.append(host);
    bindLogicPanelHost(host);
    await flush(6);
    const c = host;
    expect(itemOptions(c)).toEqual(
      expect.arrayContaining(["#/state/entry/$children", "#/state/a~1b"]),
    );
    commit(row(c, "items")!.querySelector('[part="select"]'), "#/state/entry/$children");
    await settle();
    expect(repeaterNow().items).toEqual({ $ref: "#/state/entry/$children" });
  });

  test("a scope assigned after the first render adds the path rows", async () => {
    const c = await logic(entryDoc());
    expect(itemOptions(c)).not.toContain("#/state/entry/$children");
    activeTab.value!.session.canvas.scope = { entry: { $children: [1] } };
    await settle();
    expect(itemOptions(c)).toContain("#/state/entry/$children");
  });
});

describe("Logic tab — adding an event to several elements", () => {
  test("binds every selected element, under a name none of them uses yet", async () => {
    const doc: JxMutableNode = {
      children: [
        { onclick: { $prototype: "Function", body: "a()" }, tagName: "button" },
        { tagName: "button" },
      ],
      tagName: "div",
    };
    const c = await logic(doc, [
      ["children", 0],
      ["children", 1],
    ]);
    press(c.querySelector('[part="add-event"]'));
    await settle();
    const [first, second] = [0, 1].map((i) =>
      getNodeAtPath(activeTab.value!.doc.document, ["children", i]),
    );
    expect(first?.onclick).toEqual({ $prototype: "Function", body: "a()" });
    expect(first?.oninput).toEqual({ $prototype: "Function", body: "", parameters: [] });
    expect(second?.oninput).toEqual(first?.oninput);
  });
});

describe("Logic tab — adding an event when every common name is taken", () => {
  test("warns and leaves every handler as it was", async () => {
    const handler = { $prototype: "Function", body: "a()" };
    const full: JxMutableNode = { tagName: "button" };
    for (const name of EVENT_NAMES) {
      full[name] = handler;
    }
    const before = structuredClone(full);
    const c = await logic({ children: [full], tagName: "div" });
    resetNotifications();
    press(c.querySelector('[part="add-event"]'));
    await settle();
    expect([...toasts, ...problems].map((n) => n.message)).toContain(
      "Every common event is already bound here. Pick Other name on a binding instead.",
    );
    expect(getNodeAtPath(activeTab.value!.doc.document, ["children", 0])).toEqual(before);
  });
});

describe("Logic tab — a live formula result", () => {
  test("repaints the open formula when it lands after the paint that asked", async () => {
    const c = await logic(makeDoc());
    expect(binding(c, "oninput")!.textContent).not.toContain("late answer");
    const selection: JxPath = ["children", 0];
    const expression = { operator: "=", target: null };
    (activeTab.value!.session.canvas.livePreviews ??= {})[
      `event:${JSON.stringify(selection)}:oninput`
    ] = { error: "late answer", key: JSON.stringify([expression, selection]), values: [] };
    bumpLivePreviews();
    await flush(6);
    expect(binding(c, "oninput")!.textContent).toContain("late answer");
  });
});
