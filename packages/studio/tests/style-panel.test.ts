/**
 * The Inspector's Style tab — the CSS editor, as a Jx document over the kit.
 *
 * Nothing here names a class. A row is addressed by `[part="row"]` and the property it edits
 * (`data-prop`, which is also what `ui/regions.ts` resolves `inspector/field:*` through), a control
 * by its `part`, a section by `data-section`, and every list the tab opens is the kit menu in the
 * popover layer. What is asserted is the contract the tab exists for: a row says where its value
 * came from, a commit reaches every selected element in one undo step, a section heading tallies
 * what is set inside it, and a colour row is a `jx-color-field` with the project's own palette
 * slotted into its picker.
 *
 * A mounted document needs more turns than a lit render — the surface mounts, the Target Line
 * mounts inside it, and the keyed repeaters reconcile after that — so `flush(4)` is the normal
 * settling here rather than a smell.
 */
import {
  answerPromptDialog,
  flush,
  installMockPlatform,
  resetStudioState,
  resetWorkspaceWithTab,
  topDialog,
} from "./harness";
import { readFileSync } from "node:fs";
import { hintOf, printedOf } from "./kit-readers";
import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import * as storeActual from "../src/store";
import { activateTab, activeTab, closeAllTabs, openTab } from "../src/workspace/workspace";
import { getNestedStyle, isJsonObject } from "@jxsuite/schema/guards";
import type { JsonObject, JxMutableNode, JxStyle } from "@jxsuite/schema/types";
import { shell } from "../src/shell";
import cssMeta from "../data/css-meta.json";

// Make debounced style commits synchronous so an `input` handler commits without a real timer.
void mock.module("../src/store", () => ({
  ...storeActual,
  debouncedStyleCommit:
    <A extends unknown[]>(_prop: string, _ms: number, fn: (...args: A) => void) =>
    (...args: A) =>
      fn(...args),
}));

// Stub the stylebook panel so nested-rule navigation doesn't drag in canvas panning.
const selectStylebookTagMock = mock((..._args: unknown[]) => {});
void mock.module("../src/panels/stylebook-panel", () => ({
  selectStylebookTag: selectStylebookTagMock,
  stylebookMeta: { $sections: [] },
}));

// The Target Line's segments route to commands rather than growing their own selectors, so the
// Registry is what the tests assert against — the segment's job is to name the right verb.
const runMock = mock((..._args: unknown[]) => {});
void mock.module("../src/commands/active-registry", () => ({
  activeRegistry: () => ({ run: runMock }),
}));

const { VARIABLES_INSPECTOR_MESSAGE, bindStyleHost, resetSelectorMenu } =
  await import("../src/panels/style-panel");
const { mountStylePanelSurface, NO_APPLIES_TO, NO_RESTYLE } =
  await import("../src/surfaces/style-panel");
const { openSelectorMenu } = await import("../src/surfaces/target-line");
const { initCssData } = await import("../src/panels/style-utils");
const { initLayers } = await import("../src/ui/layers");
const { getNodeAtPath } = await import("../src/store");
const { resetProjectConfigDocument } = await import("../src/tabs/project-config");
const { resetSlotModeMemory } = await import("../src/ui/dynamic-slot");

beforeAll(() => {
  for (const id of ["layer-popover", "layer-modal", "layer-dialog", "layer-toast"]) {
    if (!document.querySelector(`#${id}`)) {
      const el = document.createElement("div");
      el.id = id;
      document.body.append(el);
    }
  }
  initLayers();
});

const MEDIA = { md: "(min-width: 768px)", sm: "(min-width: 640px)" };

function setupTab(style: JxStyle | undefined, opts: { media?: boolean } = {}) {
  resetStudioState();
  const child: JxMutableNode = {};
  if (style) {
    child.style = style;
  }
  child.tagName = "section";
  const doc: JxMutableNode = { children: [child], tagName: "div" };
  if (opts.media) {
    doc.$media = MEDIA;
  }
  const tab = resetWorkspaceWithTab(doc);
  tab.session.selection = [["children", 0]];
  return tab;
}

function selectedNode(): JxMutableNode {
  const node = getNodeAtPath(activeTab.value!.doc.document, ["children", 0]);
  if (!node) {
    throw new Error("the fixture's first child is missing");
  }
  return node;
}

/** The nested rule under `key` in the selected element's style; its absence fails the reader. */
function nestedRule(key: string): JxStyle {
  const rule = getNestedStyle(selectedNode().style, key);
  if (!rule) {
    throw new Error(`the selected element's style has no nested rule under "${key}"`);
  }
  return rule;
}

/**
 * A nested rule holding a boolean, which no `JxStyle` declaration admits: a document as a hand edit
 * or a foreign tool might leave it, for the tests that pin how the panel reads one.
 */
function malformedRule(): JxStyle {
  const rule: JsonObject = { unexpected: true };
  /* SAFETY: deliberately malformed. `rule` really is the JSON object annotated above, and it
     differs from a `JxStyle` block only in its one boolean value; the panel under test must read it
     as a nested rule, which is the property the callers assert. */
  return rule as JxStyle;
}

/** Every host a paint has put in the document, so a test never inherits the last one's tab. */
const painted: HTMLElement[] = [];

/**
 * Mount the tab into a CONNECTED host and let both documents settle.
 *
 * Connected because `style.openSelectorMenu` asks the trigger whether it is still in the document,
 * and four turns because two documents land here: the tab's own, and the Target Line's inside it.
 */
async function renderPanel(mode = "edit"): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  painted.push(host);
  bindStyleHost(host, { getCanvasMode: () => mode });
  await flush(4);
  return host;
}

/** Let the tab's own effect re-project after state moved under it. */
const settle = () => flush(2);

function row(container: HTMLElement, prop: string, kind = ""): HTMLElement | null {
  const of = kind ? `[data-kind="${kind}"]` : "";
  return container.querySelector(`[part="row"][data-prop="${prop}"]${of}:not([data-child])`);
}

function childRow(container: HTMLElement, prop: string): HTMLElement | null {
  return container.querySelector(`[part="row"][data-prop="${prop}"][data-child="true"]`);
}

function section(container: HTMLElement, key: string): HTMLElement | null {
  return container.querySelector(`[part="section"][data-section="${key}"]`);
}

/** A row's provenance chip, whatever state it is in. */
function chip(container: HTMLElement, prop: string): HTMLElement | null {
  return row(container, prop)?.querySelector('[part="chip"]') ?? null;
}

/** The control inside a row — a kit field's own native input. */
function input(scope: Element | null, part = "text"): HTMLInputElement | null {
  return scope?.querySelector(`[part="${part}"] [part="input"]`) ?? null;
}

function click(el: Element | null | undefined) {
  expect(el).toBeTruthy();
  el!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

/** Type into a kit field the way a reader does: the control's value, then the event. */
function fire(el: HTMLInputElement | null | undefined, type: string, value?: string) {
  expect(el).toBeTruthy();
  if (value !== undefined) {
    el!.value = value;
  }
  el!.dispatchEvent(new Event(type, { bubbles: true }));
}

/** One segment of the Target Line, addressed by the axis it states. */
function segment(container: HTMLElement, key: string): HTMLElement | null {
  return container.querySelector(`[part="line"] [data-seg="${key}"]`);
}

/** The trailing scope chip — "this element" / "all <h1> in this document". */
function scopeChip(container: HTMLElement): HTMLElement | null {
  return container.querySelector('[part="scope"]');
}

/** Open a row's list and read its rows. Every list on this tab is the kit menu. */
async function openList(trigger: Element | null | undefined): Promise<HTMLElement[]> {
  click(trigger);
  await flush(3);
  return [
    ...document.querySelectorAll<HTMLElement>("#layer-popover jx-menu-item[data-command-id]"),
  ];
}

function listRow(rows: HTMLElement[], value: string): HTMLElement | undefined {
  return rows.find((el) => el.dataset.commandId === value);
}

/** A row's chooser button — the unit list, the keyword list, or the button-group overflow. */
function chooser(scope: HTMLElement | null): HTMLElement | null {
  return scope?.querySelector('[part="group-open"]') ?? null;
}

/** A row's Value Source chip. */
function sourceChip(scope: HTMLElement | null): HTMLElement | null {
  return scope?.querySelector('[part="source"]') ?? null;
}

/** Open a chooser's list and press the entry that stands for `value`. */
async function pickFrom(trigger: Element | null | undefined, value: string): Promise<void> {
  const rows = await openList(trigger);
  click(listRow(rows, value));
  await settle();
}

/** The Target Line's own selector menu, opened through the command that photographs it. */
async function selectorRows(): Promise<HTMLElement[]> {
  openSelectorMenu();
  await flush(3);
  return [
    ...document.querySelectorAll<HTMLElement>("#layer-popover jx-menu-item[data-command-id]"),
  ];
}

/** Open or close a section through the kit's own `toggle`, the way the platform announces one. */
async function toggleSection(item: HTMLElement | null, open: boolean): Promise<void> {
  expect(item).toBeTruthy();
  item!.dispatchEvent(new CustomEvent("toggle", { bubbles: false, detail: open }));
  await settle();
}

beforeEach(() => {
  initCssData({
    cssProps: [
      ["display", "inline"],
      ["zoom", "1"],
    ],
  });
  selectStylebookTagMock.mockClear();
  runMock.mockClear();
  resetSelectorMenu();
  resetSlotModeMemory();
});

afterEach(async () => {
  bindStyleHost(null);
  closeAllTabs();
  resetSelectorMenu();
  await flush();
  for (const host of painted.splice(0)) {
    host.remove();
  }
  document.querySelector("#layer-popover")?.replaceChildren();
});

// ─── Empty states ────────────────────────────────────────────────────────────

describe("the tab's teaching states", () => {
  test("no open tab → the shared open-a-page state, with the button that does it", async () => {
    resetStudioState();
    closeAllTabs();
    const c = await renderPanel();
    expect(c.querySelector('[part="empty-message"]')?.textContent).toBe(
      "Open a page to style what you click.",
    );
    expect(c.querySelector('[part="empty-action"]')?.textContent.trim()).toBe("Open a page…");
  });

  test("tab without selection → the one shared canvas verb, and no button", async () => {
    resetStudioState();
    resetWorkspaceWithTab();
    const c = await renderPanel();
    // The rail must not read as three different requirements: Content, Logic and Style all ask for
    // A selection with the same sentence.
    expect(c.querySelector('[part="empty-message"]')?.textContent).toBe(
      "Click anything on the canvas to style it.",
    );
    expect(c.querySelector('[part="empty-action"]')).toBeNull();
  });

  test("selection pointing at a missing node → names the loss, then the shared verb", async () => {
    const tab = setupTab({});
    tab.session.selection = [["children", 9]];
    const c = await renderPanel();
    expect(c.querySelector('[part="empty-message"]')?.textContent).toBe(
      "That element is no longer on the page. Click anything on the canvas to pick another one.",
    );
  });

  test("stylebook mode with null document → the same open-a-page state", async () => {
    const tab = setupTab({});
    shell.stylebook.selection = "h1";
    /* SAFETY: `Tab.doc.document` is never null in the type, and this write breaks that on purpose:
       the panel guards a document that went away under it, and only a null here reaches that
       branch. The widened view admits exactly the one extra value written, and `afterEach` closes
       the tab before any other test can read it. */
    (tab.doc as { document: JxMutableNode | null }).document = null;
    const c = await renderPanel("stylebook");
    expect(c.querySelector('[part="empty-message"]')?.textContent).toBe(
      "Open a page to style what you click.",
    );
  });

  test("beside the Variables view → says where the work is, never 'click the canvas'", async () => {
    setupTab({});
    // Even with a tag chosen in Elements a moment ago: the Variables view has no element to style.
    shell.stylebook.selection = "h1";
    const c = await renderPanel("tokens");
    const message = c.querySelector('[part="empty-message"]')?.textContent ?? "";
    expect(message).toBe(VARIABLES_INSPECTOR_MESSAGE);
    expect(message).not.toContain("canvas");
  });
});

// ─── Stylebook mode ──────────────────────────────────────────────────────────

describe("Applies to (§6.2)", () => {
  test("a plain element offers itself or every one of its tag, the second in Project Styles", async () => {
    setupTab({});
    const c = await renderPanel("edit");
    const choices = [...c.querySelectorAll<HTMLElement>('[part="applies-choices"] > *')];
    expect(choices.map((choice) => choice.textContent.trim())).toEqual([
      "This <section>",
      "All <section>s",
    ]);
    expect(choices.map((choice) => ("checked" in choice ? choice.checked : null))).toEqual([
      "true",
      "false",
    ]);
    expect(choices[1]!.getAttribute("title")).toBe(
      "Style every <section> on the site in Project Styles",
    );
    choices[1]!.querySelector<HTMLElement>('[part="control"]')!.click();
    for (let turn = 0; turn < 100 && selectStylebookTagMock.mock.calls.length === 0; turn++) {
      await flush(1);
    }
    expect(runMock.mock.calls[0]?.slice(0, 2)).toEqual(["styles.open", { view: "elements" }]);
    expect(selectStylebookTagMock.mock.calls[0]).toEqual([
      "section",
      undefined,
      { panCanvas: true },
    ]);
  });

  test("the root, a component, a set of elements and Project Styles itself offer no choice", async () => {
    const tab = setupTab({});
    tab.session.selection = [[]];
    const root = await renderPanel("edit");
    expect(root.querySelector('[part="applies"]')).toBeNull();
    tab.doc.document.children = [{ tagName: "x-card" }, { tagName: "p" }];
    tab.session.selection = [["children", 0]];
    await settle();
    expect(root.querySelector('[part="applies"]')).toBeNull();
    tab.session.selection = [
      ["children", 1],
      ["children", 0],
    ];
    await settle();
    expect(root.querySelector('[part="applies"]')).toBeNull();
    shell.stylebook.selection = "h1";
    const book = await renderPanel("stylebook");
    expect(book.querySelector('[part="applies"]')).toBeNull();
    shell.stylebook.selection = null;
  });
});

describe("what else styles a Project Styles element (§7.4)", () => {
  /** The components a project defines: one restyles its buttons, one does not. */
  async function withComponents(): Promise<void> {
    installMockPlatform(
      {
        discoverComponents: async () => [
          { path: "components/cta.json", props: [], slots: [], tagName: "x-cta" },
          { path: "components/card.json", props: [], slots: [], tagName: "x-card" },
        ],
      },
      {
        "components/card.json": JSON.stringify({ tagName: "x-card" }),
        "components/cta.json": JSON.stringify({
          style: { "& button": { color: "red" } },
          tagName: "x-cta",
        }),
      },
    );
    const { loadComponentRegistry } = await import("../src/files/components");
    await loadComponentRegistry();
  }

  /** Repaint until the components that restyle the element have been read. */
  async function listed(c: HTMLElement): Promise<HTMLElement[]> {
    for (let turn = 0; turn < 200; turn++) {
      const rows = [...c.querySelectorAll<HTMLElement>('[part="restyle-component"]')];
      if (rows.length > 0) {
        return rows;
      }
      await flush(1);
    }
    return [];
  }

  test("the components that restyle the element are listed, each with Open", async () => {
    await withComponents();
    setupTab({});
    shell.stylebook.selection = "button";
    const c = await renderPanel("stylebook");
    const rows = await listed(c);
    expect(rows.map((listedRow) => listedRow.dataset["path"])).toEqual(["components/cta.json"]);
    expect(c.querySelector('[part="restyle-title"]')?.textContent).toBe(
      "Components that restyle their <button>",
    );
    expect(rows[0]!.querySelector('[part="restyle-open"]')?.getAttribute("aria-label")).toBe(
      "Open x-cta",
    );
    // Pressing Open opens the component's definition in a tab.
    rows[0]!.querySelector<HTMLElement>('[part="restyle-open"] [part="control"]')!.click();
    for (
      let turn = 0;
      turn < 200 && activeTab.value?.documentPath !== "components/cta.json";
      turn++
    ) {
      await flush(1);
    }
    expect(activeTab.value?.documentPath).toBe("components/cta.json");
  });

  test("a second kind of the element is a new component, and none restyling it lists nothing", async () => {
    await withComponents();
    setupTab({});
    shell.stylebook.selection = "table th";
    const c = await renderPanel("stylebook");
    await flush(10);
    expect(c.querySelector('[part="restyle-list"]')).toBeNull();
    expect(c.querySelector('[part="restyle-prompt-title"]')?.textContent).toBe(
      "Need a second kind of <th>?",
    );
    c.querySelector<HTMLElement>('[part="restyle-new"] [part="control"]')!.click();
    await flush(2);
    expect(runMock.mock.calls.at(-1)?.slice(0, 2)).toEqual(["file.new", { kind: "component" }]);
  });

  test("a component's own card, and every other mode, say nothing of it", async () => {
    setupTab({});
    shell.stylebook.selection = "x-cta";
    const c = await renderPanel("stylebook");
    expect(c.querySelector('[part="restyle"]')).toBeNull();
    shell.stylebook.selection = null;
    const edit = await renderPanel("edit");
    expect(edit.querySelector('[part="restyle"]')).toBeNull();
  });
});

describe("stylebook mode", () => {
  test("the scope chip states the blast radius, and site style shows through as a donor", async () => {
    setupTab({});
    resetStudioState({ projectConfig: { style: { textAlign: "center" } } });
    shell.stylebook.selection = "h1";
    const c = await renderPanel("stylebook");
    expect(segment(c, "element")?.textContent).toContain("h1");
    expect(scopeChip(c)?.textContent).toContain("all <h1> in this document");
    // The value comes from the project's site style, not from this document — so it is inherited,
    // With the donor named, rather than an accent dot whose "clear" would do nothing.
    const r = row(c, "textAlign");
    expect(r).not.toBeNull();
    expect(chip(c, "textAlign")?.dataset.state).toBe("inherited");
    expect(chip(c, "textAlign")?.textContent).toContain("from site tokens");
  });

  test("an unset inherited property shows what the tag inherits from body and its ancestor tags", async () => {
    // Font Family on `h1` read "depends on user agent" (the CSS initial value) while the specimen
    // Was drawn in the project's body font.
    const tab = setupTab({});
    tab.doc.document.style = {
      color: "black",
      fontFamily: "var(--font-body)",
      margin: "0",
      table: { color: "navy", th: { fontWeight: "700" } },
    };
    shell.stylebook.selection = "table th";
    tab.session.ui.activeSelector = "table th";
    const c = await renderPanel("stylebook");
    expect(chip(c, "fontFamily")?.dataset.state).toBe("inherited");
    expect(chip(c, "fontFamily")?.textContent).toContain("from body");
    expect(input(row(c, "fontFamily"))?.getAttribute("placeholder")).toBe("var(--font-body)");
    // The nearest donor wins: `table` sets a colour, so `th` inherits that one.
    expect(chip(c, "color")?.textContent).toContain("from table");
    // A property CSS does not inherit is not offered as inherited.
    expect(chip(c, "margin")?.dataset.state ?? "default").not.toBe("inherited");
  });

  test("the selector menu offers the TAG's states, and choosing one writes under the tag", async () => {
    const tab = setupTab({});
    // Project Styles writes into the DOCUMENT's root style.
    tab.doc.document.style = { a: { ":focus": { outline: "none" } } };
    shell.stylebook.selection = "a";
    tab.session.ui.activeSelector = "a";
    await renderPanel("stylebook");
    const rows = await selectorRows();
    const values = rows.map((el) => el.dataset.commandId);
    // `a`'s own states, including the link-only ones, spelled as the paths they write.
    expect(values).toContain("a :hover");
    expect(values).toContain("a :visited");
    expect(listRow(rows, "a :focus")?.getAttribute("aria-checked")).toBe("true");
    expect(values).not.toContain(":hover");

    click(listRow(rows, "a :hover"));
    await settle();
    expect(tab.session.ui.activeSelector).toBe("a :hover");
    // The base entry returns to the tag, never to the document root.
    click(listRow(await selectorRows(), "__base__"));
    await settle();
    expect(tab.session.ui.activeSelector).toBe("a");
  });

  test("a tag chosen before the selection is parked still opens its editor", async () => {
    // The Styles workspace opens project.json with nothing selected; the tag editor edits the
    // Document root, so an unparked selection means the root rather than a thrown rebuild.
    const tab = setupTab({});
    tab.session.selection = [];
    shell.stylebook.selection = "h1";
    const c = await renderPanel("stylebook");
    expect(c.querySelector('[part="empty-message"]')).toBeNull();
    expect(scopeChip(c)?.textContent).toContain("all <h1> in this document");
  });

  test("a Stylebook part's scope chip names the part inside its element", async () => {
    setupTab({});
    shell.stylebook.selection = "ul li";
    activeTab.value!.session.ui.activeSelector = "ul li";
    let c = await renderPanel("stylebook");
    expect(scopeChip(c)?.textContent).toContain("all <li> in <ul> in this document");
    shell.stylebook.selection = "h1 :hover";
    activeTab.value!.session.ui.activeSelector = "h1 :hover";
    c = await renderPanel("stylebook");
    expect(scopeChip(c)?.textContent).toContain("all <h1> in this document");
    resetStudioState();
    activeTab.value!.documentPath = "project.json";
    shell.stylebook.selection = "table td";
    c = await renderPanel("stylebook");
    expect(scopeChip(c)?.textContent).toContain("all <td> in <table> in this project");
  });

  test("a layout's stylebook rule is project-wide, and the band says how wide", async () => {
    setupTab({});
    resetStudioState();
    activeTab.value!.documentPath = "layouts/base.json";
    shell.stylebook.selection = "h1";
    const c = await renderPanel("stylebook");
    expect(scopeChip(c)?.textContent).toContain("all <h1> in this project");
    // The harness platform answers no `findReferences`, so the honest count is "unknown" — never a
    // Confident zero.
    expect(c.querySelector('[part="warning-text"]')?.textContent).toContain("unknown");
  });
});

// ─── Base rows, conditions, commits ──────────────────────────────────────────

describe("base style rows", () => {
  test("renders set props, conditional rows, and auto-opens their sections", async () => {
    const tab = setupTab({ display: "flex", flexDirection: "row" });
    const c = await renderPanel();
    expect(row(c, "display")).not.toBeNull();
    const flexDir = row(c, "flexDirection");
    expect(flexDir).not.toBeNull();
    expect(flexDir!.dataset.warning).toBeUndefined();
    // FlexWrap has no value but its $show condition (display: flex) passes.
    expect(row(c, "flexWrap")).not.toBeNull();
    expect(tab.session.ui.styleSections.layout).toBe(true);
  });

  test("a row's name is its row-label's row-name, and the rows rule reaches every row", async () => {
    setupTab({ display: "flex", flexDirection: "row" });
    const c = await renderPanel();
    const display = row(c, "display")!;
    expect(display.querySelector(':scope > [part="row-label"] > [part="row-name"]')).not.toBeNull();
    expect(display.querySelector('[part="label"][title="display"]')).toBeNull();
    const surface: unknown = JSON.parse(
      readFileSync(new URL("../src/surfaces/style-panel.json", import.meta.url), "utf8"),
    );
    if (!isJsonObject(surface) || !isJsonObject(surface.style)) {
      throw new TypeError("style-panel.json has no style object");
    }
    expect(Object.keys(surface.style)).toContain('& [part="rows"] > [part="row"]');
    const rows = [...c.querySelectorAll('[part="row"]')].filter(
      (r) => r.closest('[part="color-field"]') === null,
    );
    expect(rows.length).toBeGreaterThan(1);
    for (const r of rows) {
      expect(r.matches('[part="rows"] > [part="row"]')).toBe(true);
    }
  });

  test("a set value whose $show condition fails is marked, and an unset one is dropped", async () => {
    setupTab({ flexDirection: "row" });
    const c = await renderPanel();
    expect(row(c, "flexDirection")!.dataset.warning).toBe("true");
    expect(row(c, "flexWrap")).toBeNull();
  });

  test("the set chip clears the property, and is a real button rather than a bare dot", async () => {
    setupTab({ display: "flex", flexDirection: "row" });
    const c = await renderPanel();
    const dot = chip(c, "display")!;
    expect(dot.tagName.toLowerCase()).toBe("button");
    expect(dot.dataset.state).toBe("set");
    expect(dot.getAttribute("title")).toContain("clear display");
    expect(dot.hasAttribute("aria-label")).toBe(false);
    click(dot);
    await settle();
    expect(selectedNode().style?.display).toBeUndefined();
    expect(selectedNode().style?.flexDirection).toBe("row");
    expect(activeTab.value!.doc.dirty).toBe(true);
  });

  test("$span 2 props in grid sections span both columns", async () => {
    setupTab({ boxSizing: "border-box" });
    const c = await renderPanel();
    expect(row(c, "boxSizing")!.dataset.span).toBe("2");
    expect(section(c, "size")!.querySelector('[part="rows"][data-layout="grid"]')).not.toBeNull();
  });
});

// ─── The Value Source ladder (§6.6) ──────────────────────────────────────────

describe("the Value Source ladder", () => {
  test("style rows offer literal and template only — JxStyle admits no $ref", async () => {
    // With a signal declared, which is exactly the state the generic ladder used to leak a
    // `From data…` rung in: a `{ $ref }` in a declaration is a document `JxStyle` refuses.
    resetStudioState();
    const doc: JxMutableNode = {
      children: [{ style: { display: "flex" }, tagName: "section" }],
      state: { mode: { default: "grid" } },
      tagName: "div",
    };
    const tab = resetWorkspaceWithTab(doc);
    tab.session.selection = [["children", 0]];
    const c = await renderPanel();
    const source = sourceChip(row(c, "display"))!;
    // What the chip PRINTS: its label part, since an enabled hint is a tip child of the host.
    expect(printedOf(source)).toBe("Fixed value");
    expect(source.dataset.source).toBe("literal");
    const offered = await openList(source);
    expect(offered.map((el) => el.dataset.commandId)).toEqual(["literal", "template"]);
  });

  test("in the project stylesheet, style rows offer Fixed value only", async () => {
    // The project's style becomes the site stylesheet before any state exists (spec.md §9.3).
    const tab = setupTab({ display: "flex" });
    tab.documentPath = "project.json";
    const c = await renderPanel();
    const source = sourceChip(row(c, "display"))!;
    const offered = await openList(source);
    expect(offered.map((el) => el.dataset.commandId)).toEqual(["literal"]);
  });

  test("switching to Mixed text seeds a state-based template string", async () => {
    resetStudioState();
    const doc: JxMutableNode = {
      children: [{ style: { display: "flex" }, tagName: "section" }],
      state: { mode: { default: "grid" } },
      tagName: "div",
    };
    const tab = resetWorkspaceWithTab(doc);
    tab.session.selection = [["children", 0]];
    const c = await renderPanel();
    await pickFrom(sourceChip(row(c, "display")), "template");
    expect(selectedNode().style?.display).toBe("${state.mode}");
  });

  test("each value-source control is named with the property it belongs to", async () => {
    setupTab({ display: "flex" });
    const c = await renderPanel();
    expect(hintOf(row(c, "display")!.querySelector('[part="source"]')!)).toBe(
      "Value source for Display: Fixed value — click to change",
    );
  });

  test("a template value draws a monospaced field that commits when it is LEFT", async () => {
    setupTab({ display: "${state.mode}" });
    const c = await renderPanel();
    const r = row(c, "display")!;
    expect(printedOf(r.querySelector('[part="source"]'))).toBe("Mixed text");
    const field = input(r)!;
    expect(field.value).toBe("${state.mode}");
    // Typing alone must not write: a half-finished `${state.m` is not a binding.
    fire(field, "input", "${state.oth");
    expect(selectedNode().style?.display).toBe("${state.mode}");
    fire(field, "change", "${state.other}");
    await settle();
    expect(selectedNode().style?.display).toBe("${state.other}");
  });

  test("de-escalating a template value to Fixed value clears the property", async () => {
    setupTab({ display: "${state.mode}" });
    const c = await renderPanel();
    await pickFrom(sourceChip(row(c, "display")), "literal");
    expect(selectedNode().style).toBeUndefined();
  });

  test("cycling back to Fixed value restores the stashed literal", async () => {
    setupTab({ display: "flex" });
    let c = await renderPanel();
    await pickFrom(sourceChip(row(c, "display")), "template");
    expect(selectedNode().style?.display).toBe("${}");

    c = await renderPanel();
    await pickFrom(sourceChip(row(c, "display")), "literal");
    expect(selectedNode().style?.display).toBe("flex");
  });
});

// ─── The Target Line (§6.2) ──────────────────────────────────────────────────

describe("the Target Line", () => {
  test("states the element and the base breakpoint, and scopes to the element", async () => {
    setupTab({});
    const c = await renderPanel();
    expect(segment(c, "element")?.textContent.trim()).toBe("section");
    expect(segment(c, "media")?.textContent.trim()).toBe("Base");
    expect(segment(c, "scheme")).toBeNull();
    expect(scopeChip(c)?.textContent.trim()).toBe("this element");
    expect(c.querySelector('[part="warning"]')).toBeNull();
  });

  test("names the active breakpoint, and every segment routes rather than picking", async () => {
    const tab = setupTab({}, { media: true });
    tab.session.ui.activeMedia = "md";
    const c = await renderPanel();
    expect(segment(c, "media")?.textContent.trim()).toBe("@Md");
    click(segment(c, "media"));
    expect(runMock).toHaveBeenCalledWith("settings.open", { section: "contexts" });
    click(segment(c, "element"));
    expect(runMock).toHaveBeenCalledWith("view.setActivity", { tab: "layers" });
  });

  test("a Target Line refusal is filed under Style", async () => {
    const { problems, resetNotifications } = await import("../src/services/notify");
    resetNotifications();
    const tab = setupTab({}, { media: true });
    tab.session.ui.activeMedia = "md";
    const c = await renderPanel();
    runMock.mockImplementationOnce(() => {
      throw new RangeError("no such section");
    });
    expect(() => click(segment(c, "media"))).not.toThrow();
    expect(problems.map((r) => [r.source, r.message])).toEqual([["Style", "no such section"]]);
    resetNotifications();
  });

  test("the selector segment names the rule and marks what the element declares", async () => {
    const tab = setupTab({ "&.active": { color: "red" } });
    tab.session.ui.activeSelector = "&.custom";
    const c = await renderPanel();
    expect(segment(c, "selector")?.textContent).toContain("&.custom");
    const rows = await selectorRows();
    const values = rows.map((el) => el.dataset.commandId);
    expect(values).toContain("&.active");
    expect(values).toContain("&.custom");
    expect(values).toContain("__base__");
    expect(listRow(rows, "&.active")?.getAttribute("aria-checked")).toBe("true");
  });

  test("choosing a menu entry sets the selector; the base entry clears it", async () => {
    const tab = setupTab({});
    await renderPanel();
    click(listRow(await selectorRows(), ":focus"));
    await settle();
    expect(tab.session.ui.activeSelector).toBe(":focus");
    click(listRow(await selectorRows(), "__base__"));
    await settle();
    expect(tab.session.ui.activeSelector).toBeNull();
  });

  test("choosing a state the canvas simulates puts the canvas in it", async () => {
    setupTab({});
    selectedNode().tagName = "dialog";
    selectedNode().attributes = { popover: "auto" };
    await renderPanel();
    click(listRow(await selectorRows(), ":popover-open"));
    await settle();
    expect(runMock.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      "canvas.setPopoverOpen",
      { open: true },
    ]);
    click(listRow(await selectorRows(), "[open]"));
    await settle();
    expect(runMock.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      "canvas.setDialogOpen",
      { open: true },
    ]);
  });

  test("a menu choice that lands after the tab closed does nothing", async () => {
    setupTab({});
    await renderPanel();
    const rows = await selectorRows();
    closeAllTabs();
    click(listRow(rows, ":focus"));
    expect(activeTab.value).toBeNull();
  });

  test("+ Add custom… opens a validated dialog, not an imperative input", async () => {
    const tab = setupTab({});
    await renderPanel();
    const addCustom = async () => click(listRow(await selectorRows(), "__add_custom__"));

    await addCustom();
    await flush();
    expect(topDialog()).not.toBeNull();
    expect(topDialog()!.getAttribute("headline")).toBe("Add Selector");
    await answerPromptDialog("notASelector");
    expect(topDialog()!.querySelector('jx-textfield [part="error"]')?.textContent).toContain(
      'must start with ":"',
    );
    await answerPromptDialog(".fancy");
    await settle();
    expect(tab.session.ui.activeSelector).toBe(".fancy");

    // Cancelling changes nothing.
    await addCustom();
    await flush();
    await answerPromptDialog(null);
    expect(tab.session.ui.activeSelector).toBe(".fancy");
  });

  test("style.openSelectorMenu opens the line's own menu, and refuses when unrendered", async () => {
    setupTab({});
    await renderPanel();
    expect(listRow(await selectorRows(), "__base__")).toBeDefined();

    resetSelectorMenu();
    expect(() => openSelectorMenu()).toThrow("needs the Inspector's Style tab rendered");
  });
});

// ─── Color-scheme layer routing (spec.md §9.5) ───────────────────────────────

describe("color-scheme layer routing", () => {
  const SCHEME_MEDIA = { "--dark": "(prefers-color-scheme: dark)", ...MEDIA };

  function setupSchemeTab(
    style: JxStyle | undefined,
    media: Record<string, string> = SCHEME_MEDIA,
  ) {
    resetStudioState();
    const child: JxMutableNode = {};
    if (style) {
      child.style = style;
    }
    child.tagName = "section";
    const doc: JxMutableNode = { $media: media, children: [child], tagName: "div" };
    const tab = resetWorkspaceWithTab(doc);
    tab.session.selection = [["children", 0]];
    return tab;
  }

  test("forced Dark shows the variant segment and routes base-context edits into @--dark", async () => {
    const tab = setupSchemeTab({ "@--dark": { textTransform: "uppercase" }, color: "blue" });
    tab.session.ui.previewColorScheme = "dark";
    const c = await renderPanel();
    expect(segment(c, "scheme")?.textContent).toContain("Dark variant");
    click(chip(c, "textTransform"));
    await settle();
    expect(selectedNode().style?.["@--dark"]).toBeUndefined();
    expect(selectedNode().style?.color).toBe("blue");
  });

  test("the base value shows through as an inherited donor, and the chip goes back to it", async () => {
    const tab = setupSchemeTab({ color: "blue" });
    tab.session.ui.previewColorScheme = "dark";
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    expect(chip(c, "color")?.textContent).toContain("from Base");
    click(chip(c, "color"));
    await settle();
    expect(tab.session.ui).toHaveProperty("previewColorScheme", "auto");
  });

  test("Auto keeps base-context editing and shows no variant segment", async () => {
    const tab = setupSchemeTab({ color: "blue" });
    tab.session.ui.previewColorScheme = "auto";
    const c = await renderPanel();
    expect(segment(c, "scheme")).toBeNull();
    click(chip(c, "color"));
    await settle();
    expect(selectedNode().style?.color).toBeUndefined();
  });

  test("a breakpoint tab stays breakpoint-scoped even while a scheme is forced", async () => {
    const tab = setupSchemeTab({ "@sm": { textTransform: "uppercase" }, color: "blue" });
    tab.session.ui.previewColorScheme = "dark";
    tab.session.ui.activeMedia = "sm";
    const c = await renderPanel();
    expect(segment(c, "scheme")).toBeNull();
    click(chip(c, "textTransform"));
    await settle();
    expect(selectedNode().style?.["@sm"]).toBeUndefined();
    expect(selectedNode().style?.color).toBe("blue");
  });

  test("no declared scheme query — forced scheme falls back to base routing", async () => {
    const tab = setupSchemeTab({ color: "blue" }, MEDIA);
    tab.session.ui.previewColorScheme = "dark";
    const c = await renderPanel();
    expect(segment(c, "scheme")).toBeNull();
    click(chip(c, "color"));
    await settle();
    expect(selectedNode().style?.color).toBeUndefined();
  });
});

// ─── Provenance chips (§6.7) ─────────────────────────────────────────────────

describe("provenance chips", () => {
  test("an inherited value names its donor breakpoint and jumps there", async () => {
    const tab = setupTab({ color: "blue" }, { media: true });
    tab.session.ui.activeMedia = "md";
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    const inherited = chip(c, "color")!;
    expect(inherited.dataset.state).toBe("inherited");
    expect(inherited.textContent).toContain("from Base");
    expect(inherited.getAttribute("title")).toContain("click to go there");
    click(inherited);
    await settle();
    expect(tab.session.ui.activeMedia).toBeNull();
  });

  test("a lower breakpoint is named as the donor, not just 'Base'", async () => {
    const tab = setupTab({ "@sm": { color: "red" }, color: "blue" }, { media: true });
    tab.session.ui.activeMedia = "md";
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    expect(chip(c, "color")?.textContent).toContain("from Sm");
    click(chip(c, "color"));
    await settle();
    expect(tab.session.ui.activeMedia).toBe("sm");
  });

  test("a ${} value is bound, names its signal and opens it", async () => {
    resetStudioState();
    const doc: JxMutableNode = {
      children: [{ style: { color: "${state.brand}" }, tagName: "section" }],
      state: { brand: { default: "red" } },
      tagName: "div",
    };
    const tab = resetWorkspaceWithTab(doc);
    tab.session.selection = [["children", 0]];
    const c = await renderPanel();
    const bound = chip(c, "color")!;
    expect(bound.dataset.state).toBe("bound");
    expect(bound.textContent).toContain("brand");
    click(bound);
    // The Data panel, and the row for that entry — both verbs, because the chip's promise is "show
    // Me where this comes from" and the rail tab alone leaves you looking at a collapsed list.
    expect(runMock).toHaveBeenCalledWith("view.setActivity", { tab: "data" });
    expect(runMock).toHaveBeenCalledWith("data.expandRow", { name: "brand" });
  });

  test("an unset property carries no chip at all — absence is the ghost", async () => {
    setupTab({ display: "flex" });
    const c = await renderPanel();
    expect(chip(c, "flexDirection")).toBeNull();
  });
});

// ─── Selector-scoped editing ─────────────────────────────────────────────────

describe("selector style editing", () => {
  test("pseudo selector: rows come from the nested block; clearing removes the block", async () => {
    const tab = setupTab({ ":hover": { textTransform: "uppercase" } });
    tab.session.ui.activeSelector = ":hover";
    const c = await renderPanel();
    expect(segment(c, "selector")?.textContent).toContain(":hover");
    expect(listRow(await selectorRows(), ":hover")?.getAttribute("aria-checked")).toBe("true");
    click(chip(c, "textTransform"));
    await settle();
    expect(selectedNode().style).toBeUndefined();
  });

  test("pseudo selector inside a media tab", async () => {
    const tab = setupTab({ "@sm": { ":hover": { textTransform: "lowercase" } } }, { media: true });
    tab.session.ui.activeMedia = "sm";
    tab.session.ui.activeSelector = ":hover";
    const c = await renderPanel();
    click(chip(c, "textTransform"));
    await settle();
    expect(selectedNode().style).toBeUndefined();
  });

  test("tag path selector resolves nested tag styles", async () => {
    const tab = setupTab({ th: { textTransform: "capitalize" } });
    tab.session.ui.activeSelector = "th";
    const c = await renderPanel();
    click(chip(c, "textTransform"));
    await settle();
    expect(selectedNode().style).toBeUndefined();
  });

  test("multi-segment tag path resolves deeply; missing paths yield empty style", async () => {
    const tab = setupTab({ table: { th: { textTransform: "uppercase" } } });
    tab.session.ui.activeSelector = "table th";
    let c = await renderPanel();
    expect(chip(c, "textTransform")?.dataset.state).toBe("set");

    tab.session.ui.activeSelector = "table td";
    c = await renderPanel();
    // Missing path resolves to an empty style: the row is there and states nothing.
    expect(chip(c, "textTransform")).toBeNull();
  });

  test("tag path within a media tab", async () => {
    const tab = setupTab({ "@sm": { th: { textTransform: "uppercase" } } }, { media: true });
    tab.session.ui.activeMedia = "sm";
    tab.session.ui.activeSelector = "th";
    const c = await renderPanel();
    click(chip(c, "textTransform"));
    await settle();
    expect(selectedNode().style).toBeUndefined();
  });
});

// ─── Filter bar ──────────────────────────────────────────────────────────────

describe("filter bar", () => {
  test("the filter field updates session ui", async () => {
    const tab = setupTab({});
    const c = await renderPanel();
    fire(input(c, "filter-input"), "input", "flex");
    await settle();
    expect(tab.session.ui.styleFilter).toBe("flex");
  });

  test("text filter shows matching rows only and drops empty sections", async () => {
    const tab = setupTab({ display: "flex" });
    tab.session.ui.styleFilter = "flex";
    const c = await renderPanel();
    expect(row(c, "flexDirection")).not.toBeNull();
    expect(row(c, "display")).toBeNull();
    expect(section(c, "size")).toBeNull();
  });

  test("filter matches against the human-readable label", async () => {
    const tab = setupTab({ display: "flex" });
    tab.session.ui.styleFilter = "wrap"; // Matches label "Flex Wrap", not the camelCase prop name
    const c = await renderPanel();
    expect(row(c, "flexWrap")).not.toBeNull();
    expect(row(c, "display")).toBeNull();
  });

  test("a property matches by its name in either spelling, whatever the case", async () => {
    const tab = setupTab({ display: "flex" });
    tab.session.ui.styleFilter = "flexW";
    let c = await renderPanel();
    expect(row(c, "flexWrap")).not.toBeNull();
    expect(row(c, "flexDirection")).toBeNull();
    tab.session.ui.styleFilter = "flex-wrap";
    c = await renderPanel();
    expect(row(c, "flexWrap")).not.toBeNull();
    expect(row(c, "flexDirection")).toBeNull();
  });

  test("a section heading tallies what is set, inherited and bound inside it", async () => {
    const tab = setupTab({ display: "flex", paddingTop: "4px" }, { media: true });
    tab.session.ui.activeMedia = "md";
    const c = await renderPanel();
    const dots = section(c, "layout")!.querySelector('[part="dots"]')!;
    // Nothing is set on @md, so the tally is what shows through from Base — which is exactly the
    // Question the retired "Active" toggle could only answer by hiding everything else.
    expect(dots.getAttribute("title")).toContain("inherited");
    expect(dots.querySelector('[part="dot"][data-state="inherited"]')).not.toBeNull();
    expect(dots.hasAttribute("hidden")).toBe(false);
    // A section with nothing informative in it draws no tally at all, rather than an empty span
    // Carrying the words "nothing set" for a screen reader to read out on every closed heading.
    const quiet = section(c, "effects")!.querySelector('[part="dots"]')!;
    expect(quiet.hasAttribute("hidden")).toBe(true);
  });

  test("the section tally is an image named by its sentence", async () => {
    setupTab({ display: "flex" });
    const c = await renderPanel();
    const dots = section(c, "layout")!.querySelector('[part="dots"]')!;
    expect(dots.getAttribute("role")).toBe("img");
    expect(dots.getAttribute("title")).not.toBe("");
    expect(dots.hasAttribute("aria-label")).toBe(false);
  });
});

// ─── Shorthand rows ──────────────────────────────────────────────────────────

describe("shorthand rows", () => {
  test("a set longhand auto-expands and seeds the shorthand placeholder", async () => {
    setupTab({ paddingTop: "4px" });
    const c = await renderPanel();
    expect(input(row(c, "padding"))!.getAttribute("placeholder")).toBe("4px 0 0 0");
    expect(c.querySelectorAll('[part="row"][data-child="true"]').length).toBe(4);
  });

  test("typing a shorthand value clears longhands and sets the shorthand", async () => {
    setupTab({ paddingTop: "4px" });
    const c = await renderPanel();
    fire(input(row(c, "padding")), "input", "8px");
    await settle();
    expect(selectedNode().style?.padding).toBe("8px");
    expect(selectedNode().style?.paddingTop).toBeUndefined();
  });

  test("shorthand-only value starts collapsed; the expander opens the child rows", async () => {
    const tab = setupTab({ padding: "1px 2px 3px 4px" });
    let c = await renderPanel();
    expect(c.querySelectorAll('[part="row"][data-child="true"]').length).toBe(0);
    click(row(c, "padding")!.querySelector('[part="expand"]'));
    await settle();
    expect(tab.session.ui.styleShorthands.padding).toBe(true);
    c = await renderPanel();
    const childProps = [...c.querySelectorAll<HTMLElement>('[part="row"][data-child="true"]')].map(
      (r) => r.dataset.prop,
    );
    expect(childProps).toEqual(["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"]);
  });

  test("clearing one expanded longhand recompresses the shorthand", async () => {
    const tab = setupTab({ padding: "1px 2px 3px 4px" });
    tab.session.ui.styleShorthands = { padding: true };
    const c = await renderPanel();
    click(childRow(c, "paddingTop")!.querySelector('[part="chip"]'));
    await settle();
    expect(selectedNode().style?.padding).toBe("0 2px 3px 4px");
  });

  test("clearing a longhand also folds other explicit longhands into the shorthand", async () => {
    const tab = setupTab({ padding: "1px 2px 3px 4px", paddingLeft: "5px" });
    tab.session.ui.styleShorthands = { padding: true };
    const c = await renderPanel();
    click(childRow(c, "paddingTop")!.querySelector('[part="chip"]'));
    await settle();
    expect(selectedNode().style?.padding).toBe("0 2px 3px 5px");
    expect(selectedNode().style?.paddingLeft).toBeUndefined();
  });

  test("editing a longhand clears other explicit longhands before recommitting", async () => {
    const tab = setupTab({ border: "1px solid red", borderColor: "blue" });
    tab.session.ui.styleShorthands = { border: true };
    const c = await renderPanel();
    fire(input(childRow(c, "borderStyle")), "input", "dotted");
    await settle();
    expect(selectedNode().style?.border).toBe("1px dotted blue");
    expect(selectedNode().style?.borderColor).toBeUndefined();
  });

  test("the shorthand chip clears the shorthand and all set longhands", async () => {
    setupTab({ padding: "4px", paddingLeft: "2px" });
    const c = await renderPanel();
    click(chip(c, "padding"));
    await settle();
    expect(selectedNode().style).toBeUndefined();
  });

  test("border-side shorthand expands into width/style/color and recommits on child edit", async () => {
    const tab = setupTab({ border: "1px solid red" });
    tab.session.ui.styleShorthands = { border: true };
    const c = await renderPanel();
    expect(childRow(c, "borderStyle")).not.toBeNull();
    fire(input(childRow(c, "borderStyle")), "input", "dashed");
    await settle();
    expect(selectedNode().style?.border).toBe("1px dashed red");
  });

  test("clearing a border-side child drops the empty token", async () => {
    const tab = setupTab({ border: "1px solid red" });
    tab.session.ui.styleShorthands = { border: true };
    const c = await renderPanel();
    click(childRow(c, "borderStyle")!.querySelector('[part="chip"]'));
    await settle();
    expect(selectedNode().style?.border).toBe("1px red");
  });

  test("inherited base values surface as placeholders on higher breakpoints", async () => {
    const tab = setupTab({ padding: "9px" }, { media: true });
    tab.session.ui.activeMedia = "md";
    tab.session.ui.styleSections = { spacing: true };
    let c = await renderPanel();
    expect(input(row(c, "padding"))!.getAttribute("placeholder")).toBe("9px");

    const tab2 = setupTab({ paddingTop: "3px" }, { media: true });
    tab2.session.ui.activeMedia = "md";
    tab2.session.ui.styleSections = { spacing: true };
    c = await renderPanel();
    expect(input(row(c, "padding"))!.getAttribute("placeholder")).toBe("3px 0 0 0");
  });
});

// ─── Section accordion ───────────────────────────────────────────────────────

describe("section accordion", () => {
  test("the sections are css-meta's in declared order, then Relative Styling, then Custom", async () => {
    const tab = setupTab({ table: { th: { color: "blue" } } });
    tab.session.ui.activeSelector = "table";
    const c = await renderPanel();
    const items = [...c.querySelectorAll<HTMLElement>('[part="section"]')];
    const declared = cssMeta.$sections.filter((sec) => sec.key !== "other").map((sec) => sec.key);
    expect(items.map((el) => el.dataset.section)).toEqual([...declared, "nested", "other"]);
    const custom = cssMeta.$sections.find((sec) => sec.key === "other");
    expect(custom?.label).toBe("Custom");
    expect(section(c, "other")?.textContent).toContain("Custom");
  });

  test("an open section's clear dot clears every set prop including shorthand longhands", async () => {
    setupTab({ padding: "4px", paddingTop: "1px" });
    const c = await renderPanel();
    click(section(c, "spacing")!.querySelector('[part="dot"][data-clear="spacing"]'));
    await settle();
    expect(selectedNode().style).toBeUndefined();
  });

  test("toggling an open section persists the open state", async () => {
    const tab = setupTab({ display: "flex" });
    const c = await renderPanel();
    await toggleSection(section(c, "layout"), false);
    expect(tab.session.ui.styleSections.layout).toBe(false);
  });

  test("a closed section draws no rows but still offers its clear-all dot", async () => {
    const tab = setupTab({
      ":hover": {
        display: malformedRule(),
        paddingTop: malformedRule(),
      },
    });
    tab.session.ui.activeSelector = ":hover";
    let c = await renderPanel();
    // A property row, specifically: an object under `:hover` is a nested RULE, and that section
    // Draws a row of its own under the same name.
    expect(row(c, "display", "field")).toBeNull(); // Section is closed → no rows
    click(section(c, "layout")!.querySelector('[part="dot"][data-clear="layout"]'));
    await settle();
    const hover = nestedRule(":hover");
    expect(hover.display).toBeUndefined();
    expect(hover.paddingTop).toBeDefined();

    c = await renderPanel();
    click(section(c, "spacing")!.querySelector('[part="dot"][data-clear="spacing"]'));
    await settle();
    expect(selectedNode().style).toBeUndefined();
  });

  test("toggling a closed section open persists the state", async () => {
    const tab = setupTab({});
    const c = await renderPanel();
    await toggleSection(section(c, "border"), true);
    expect(tab.session.ui.styleSections.border).toBe(true);
  });
});

// ─── The number + unit control ───────────────────────────────────────────────

describe("the number + unit control", () => {
  test("a length shows its number alone, and the chooser wears its unit", async () => {
    const tab = setupTab({ width: "500px" });
    tab.session.ui.styleSections = { size: true };
    const c = await renderPanel();
    const r = row(c, "width")!;
    expect(input(r)!.value).toBe("500");
    expect(printedOf(r.querySelector('[part="group-open"]'))).toBe("px");
  });

  test("a value that only partially parses shows its leading number and is left alone", async () => {
    const tab = setupTab({ width: "10px 20px" });
    tab.session.ui.styleSections = { size: true };
    const c = await renderPanel();
    expect(input(row(c, "width"))!.value).toBe("10");
  });

  test("a keyword shows itself, and the chooser falls back to the first unit", async () => {
    const tab = setupTab({ width: "auto" });
    tab.session.ui.styleSections = { size: true };
    const c = await renderPanel();
    const r = row(c, "width")!;
    expect(input(r)!.value).toBe("auto");
    expect(printedOf(r.querySelector('[part="group-open"]'))).toBe("px");
  });

  test("an inherited length contributes its NUMBER as the placeholder, not its unit", async () => {
    const tab = setupTab({ width: "500px" }, { media: true });
    tab.session.ui.activeMedia = "md";
    tab.session.ui.styleSections = { size: true };
    const c = await renderPanel();
    expect(input(row(c, "width"))!.getAttribute("placeholder")).toBe("500");
  });

  test("typing a bare number re-attaches the current unit; emptying clears the property", async () => {
    const tab = setupTab({ width: "500px" });
    tab.session.ui.styleSections = { size: true };
    const c = await renderPanel();
    fire(input(row(c, "width")), "change", "12");
    await settle();
    expect(selectedNode().style?.width).toBe("12px");
    fire(input(row(c, "width")), "change", "  ");
    await settle();
    expect(selectedNode().style?.width).toBeUndefined();
  });

  test("the unit list re-commits the number under a new unit, and a keyword outright", async () => {
    const tab = setupTab({ width: "500px" });
    tab.session.ui.styleSections = { size: true };
    const c = await renderPanel();
    const units = await openList(chooser(row(c, "width")));
    const ids = units.map((el) => el.dataset.commandId);
    expect(ids).toContain("rem");
    expect(ids).toContain("auto");
    click(listRow(units, "rem"));
    await settle();
    expect(selectedNode().style?.width).toBe("500rem");

    await pickFrom(chooser(row(c, "width")), "auto");
    expect(selectedNode().style?.width).toBe("auto");
  });

  test("the unit list checks the value in force and nothing else", async () => {
    const states = async (value: string | null) => {
      const tab = setupTab(value === null ? {} : { width: value });
      tab.session.ui.styleSections = { size: true };
      const c = await renderPanel();
      const rows = await openList(chooser(row(c, "width")));
      const out = Object.fromEntries(
        rows.map((el) => [el.dataset.commandId, el.getAttribute("aria-checked")]),
      );
      expect(rows.every((el) => el.getAttribute("role") === "menuitemradio")).toBeTrue();
      return out;
    };
    const keyword = await states("auto");
    expect(keyword["px"]).toBe("false");
    expect(keyword["auto"]).toBe("true");
    const em = await states("12em");
    expect(Object.entries(em).filter(([, v]) => v === "true")).toEqual([["em", "true"]]);
    const none = await states(null);
    expect(Object.values(none).every((v) => v === "false")).toBeTrue();
  });

  test("choosing a unit with no number to attach it to commits nothing", async () => {
    const tab = setupTab({ width: "auto" });
    tab.session.ui.styleSections = { size: true };
    const c = await renderPanel();
    await pickFrom(chooser(row(c, "width")), "px");
    expect(selectedNode().style?.width).toBe("auto");
  });
});

// ─── The number control ──────────────────────────────────────────────────────

describe("the number control", () => {
  test("a number field that cannot read its text keeps the held value", async () => {
    setupTab({ opacity: "0.5" });
    const c = await renderPanel();
    const field = input(row(c, "opacity")!, "number")!;
    Object.defineProperty(field, "validity", { configurable: true, value: { badInput: true } });
    fire(field, "change", "");
    await settle();
    expect(selectedNode().style?.opacity).toBe("0.5");
  });

  test("a bounded number draws a number field carrying its own bounds, and commits on change", async () => {
    const tab = setupTab({ opacity: "0.5" });
    tab.session.ui.styleSections = { effects: true };
    const c = await renderPanel();
    const r = row(c, "opacity")!;
    // The bounds come off the property's own schema and reach the native control, so IT refuses
    // Out-of-range input rather than the panel checking it afterwards.
    const field = input(r, "number")!;
    expect(field.getAttribute("min")).toBe("0");
    expect(field.getAttribute("max")).toBe("1");
    expect(field.getAttribute("step")).toBe("0.1");
    fire(input(r, "number"), "change", "0.25");
    await settle();
    expect(selectedNode().style?.opacity).toBe("0.25");
  });
});

// ─── Keyword and font lists ──────────────────────────────────────────────────

/*
 * A keyword row is one `jx-combobox` with `allows-custom-value` (ui.md §5.3): the field is the
 * value and the rows under it are the values worth offering. The unit row and the font row stay
 * the `group` composite — a field beside a kit MENU — because their lists run verbs rather than
 * commit values; the font row is a combobox too, because a menu row cannot draw itself in its own
 * face and a font is chosen by looking, and what its commit WRITES is the adapter's.
 */
describe("keyword and font lists", () => {
  /** The keyword rows a combobox row lists, by value, once its chevron has opened them. */
  async function keywordRows(scope: HTMLElement | null): Promise<string[]> {
    const field = scope?.querySelector<HTMLElement>('jx-combobox[part="text"]');
    expect(field).toBeTruthy();
    click(field!.querySelector('[part="toggle"]'));
    await flush(2);
    return [...field!.querySelectorAll<HTMLElement>("jx-option")].map(
      (el) => el.getAttribute("value") ?? "",
    );
  }

  test("an enum row is a combobox over its values, and taking one commits it", async () => {
    const tab = setupTab({ textTransform: "uppercase" });
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    const scope = row(c, "textTransform");
    /* Not the group composite: there is no chooser button and no menu to open. */
    expect(chooser(scope)).toBeNull();
    const values = await keywordRows(scope);
    expect(values).toContain("lowercase");
    const option = scope!.querySelector<HTMLElement>('jx-option[value="lowercase"]');
    expect(option?.getAttribute("label")).toBe("Lowercase");
    option!.click();
    await settle();
    expect(selectedNode().style?.textTransform).toBe("lowercase");
    expect(input(scope)!.value).toBe("lowercase");
  });

  test("a keyword option is labelled in words, and any other value by itself", async () => {
    const tab = setupTab({ transform: "none", textDecoration: "none" });
    tab.session.ui.styleSections = { effects: true, typography: true };
    const c = await renderPanel();
    const labels = async (prop: string) => {
      const scope = row(c, prop);
      await keywordRows(scope);
      return Object.fromEntries(
        [...scope!.querySelectorAll<HTMLElement>("jx-option")].map((el) => [
          el.getAttribute("value"),
          el.getAttribute("label"),
        ]),
      );
    };
    const transform = await labels("transform");
    expect(transform["translateX(0)"]).toBe("translateX(0)");
    expect(transform["none"]).toBe("None");
    const decoration = await labels("textDecoration");
    expect(decoration["line-through"]).toBe("Line Through");
  });

  test("the field stays free text — an enum is a list of suggestions, not a whitelist", async () => {
    const tab = setupTab({ textTransform: "uppercase" });
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    fire(input(row(c, "textTransform")), "change", "full-width");
    await settle();
    expect(selectedNode().style?.textTransform).toBe("full-width");
  });

  test("a font token shows unwrapped, and the list is every project font as its own specimen", async () => {
    /* The site's fonts and the document's together, because a project declares its fonts once, in
       `project.json`, and a list that read only the document offered a component none of them. */
    resetStudioState({
      projectConfig: { style: { "--font-ui": "Inter, sans-serif" } },
    });
    const doc: JxMutableNode = {
      children: [{ style: { fontFamily: "var(--font-body)" }, tagName: "section" }],
      style: {
        "--font-body": "Georgia, serif",
        "--font-display": "var(--font-ui)",
        "--font-nested": { not: "a font" },
      },
      tagName: "div",
    };
    const tab = resetWorkspaceWithTab(doc);
    tab.session.selection = [["children", 0]];
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    const scope = row(c, "fontFamily");
    expect(input(scope)!.value).toBe("--font-body");
    /* A combobox over jx-option rows, not the group composite with a menu: a menu row is an action
       and cannot draw itself in a typeface, and a font is chosen by looking. */
    expect(chooser(scope)).toBeNull();
    const values = await keywordRows(scope);
    expect(values.slice(0, 3)).toEqual(["--font-ui", "--font-body", "--font-display"]);
    const option = (value: string) =>
      scope!.querySelector<HTMLElement>(`jx-option[value="${value}"]`)!;
    expect(option("--font-body").getAttribute("label")).toBe("Body");
    expect(option("--font-body").getAttribute("description")).toBe("--font-body");
    expect(option("--font-body").getAttribute("face")).toBe("Georgia, serif");
    /* An alias is followed to the stack at the end of the chain, so the row is set in a real face. */
    expect(option("--font-display").getAttribute("face")).toBe("Inter, sans-serif");
    /* The presets follow, each in its own face, named by the token a pick would mint. */
    const preset = option("--font-geometric-humanist");
    expect(preset.getAttribute("label")).toBe("Geometric Humanist");
    expect(preset.getAttribute("face")).toContain("Avenir");
    expect(preset.getAttribute("description")).toBe("");

    option("--font-display").click();
    await settle();
    expect(selectedNode().style?.fontFamily).toBe("var(--font-display)");
    expect(input(row(c, "fontFamily"))!.value).toBe("--font-display");
  });

  test("choosing a preset mints the token first, and never overwrites one that exists", async () => {
    resetStudioState();
    const doc: JxMutableNode = {
      children: [{ style: {}, tagName: "section" }],
      tagName: "div",
    };
    const tab = resetWorkspaceWithTab(doc);
    tab.session.selection = [["children", 0]];
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    const values = await keywordRows(row(c, "fontFamily"));
    const varName = "--font-geometric-humanist";
    expect(values).toContain(varName);
    row(c, "fontFamily")!.querySelector<HTMLElement>(`jx-option[value="${varName}"]`)!.click();
    await settle();
    const minted = activeTab.value!.doc.document.style?.[varName];
    expect(minted).toBeTypeOf("string");
    expect(minted).toContain("Avenir");
    expect(selectedNode().style?.fontFamily).toBe(`var(${varName})`);

    // Committing it again finds the token already there and leaves its value alone.
    fire(input(row(c, "fontFamily")), "change", varName);
    await settle();
    expect(activeTab.value!.doc.document.style?.[varName]).toBe(minted);
    /* And, minted, it is a token row now: named for what it is, with its name beside it. */
    await keywordRows(row(c, "fontFamily"));
    const minted_row = row(c, "fontFamily")!.querySelector(`jx-option[value="${varName}"]`)!;
    expect(minted_row.getAttribute("description")).toBe(varName);
  });

  test("choosing a preset in a project saves the token to the project's style, not the page's", async () => {
    const projectConfig = { name: "Site", style: { "--color-ink": "#111111" } };
    const { state } = installMockPlatform({}, { "project.json": JSON.stringify(projectConfig) });
    resetStudioState({ projectConfig: structuredClone(projectConfig) });
    resetProjectConfigDocument();
    const tab = resetWorkspaceWithTab({
      children: [{ style: {}, tagName: "section" }],
      tagName: "div",
    });
    tab.session.selection = [["children", 0]];
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    await keywordRows(row(c, "fontFamily"));
    row(c, "fontFamily")!
      .querySelector<HTMLElement>('jx-option[value="--font-geometric-humanist"]')!
      .click();
    await flush(6);

    /* SAFETY: the file is the JSON the commit just serialised from a config with a `style` object. */
    const saved = JSON.parse(state.files.get("project.json")!) as { style: JsonObject };
    expect(saved.style["--font-geometric-humanist"]).toContain("Avenir");
    expect(saved.style["--color-ink"]).toBe("#111111");
    expect(selectedNode().style?.fontFamily).toBe("var(--font-geometric-humanist)");
    expect(tab.doc.document.style).toBeUndefined();
    closeAllTabs();
    resetProjectConfigDocument();
  });

  /** A page with one selected section, inside a project whose `project.json` is on disk. */
  async function projectPanel() {
    const projectConfig = { name: "Site", style: { "--color-ink": "#111111" } };
    const { platform, state } = installMockPlatform(
      {},
      { "project.json": JSON.stringify(projectConfig) },
    );
    resetStudioState({ projectConfig: structuredClone(projectConfig) });
    resetProjectConfigDocument();
    const tab = resetWorkspaceWithTab({
      children: [{ style: {}, tagName: "section" }],
      tagName: "div",
    });
    tab.session.selection = [["children", 0]];
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    await keywordRows(row(c, "fontFamily"));
    return { c, platform, state, tab };
  }

  test("a preset picked while project.json has unsaved edits joins that unsaved buffer", async () => {
    const { c, state, tab } = await projectPanel();
    const config = openTab({
      document: { description: "typed in the source editor", name: "Site" },
      documentPath: "project.json",
      id: "project.json",
    });
    config.doc.dirty = true;
    activateTab(tab.id);
    await settle();

    fire(input(row(c, "fontFamily")), "change", "--font-geometric-humanist");
    await flush(6);

    expect(selectedNode().style?.fontFamily).toBe("var(--font-geometric-humanist)");
    expect(config.doc.document.style?.["--font-geometric-humanist"]).toContain("Avenir");
    expect(config.doc.document.description).toBe("typed in the source editor");
    expect(config.doc.dirty).toBe(true);
    expect(JSON.parse(state.files.get("project.json")!)).not.toHaveProperty("description");
    closeAllTabs();
    resetProjectConfigDocument();
  });

  test("two presets picked in quick succession both reach the project", async () => {
    const { c, state } = await projectPanel();
    fire(input(row(c, "fontFamily")), "change", "--font-geometric-humanist");
    fire(input(row(c, "fontFamily")), "change", "--font-classical-humanist");
    await flush(10);

    /* SAFETY: the file is the JSON the commit just serialised from a config with a `style` object. */
    const saved = JSON.parse(state.files.get("project.json")!) as { style: JsonObject };
    const keys = Object.keys(saved.style);
    expect(keys).toContain("--font-geometric-humanist");
    expect(keys).toContain("--font-classical-humanist");
    closeAllTabs();
    resetProjectConfigDocument();
  });

  test("a preset whose save fails does not stop the next pick from reaching the project", async () => {
    const { c, platform, state } = await projectPanel();
    const write = platform.writeFile;
    platform.writeFile = async () => {
      platform.writeFile = write;
      throw new Error("disk full");
    };
    fire(input(row(c, "fontFamily")), "change", "--font-geometric-humanist");
    fire(input(row(c, "fontFamily")), "change", "--font-classical-humanist");
    await flush(10);

    /* SAFETY: the file is the JSON the commit just serialised from a config with a `style` object. */
    const saved = JSON.parse(state.files.get("project.json")!) as { style: JsonObject };
    expect(Object.keys(saved.style)).toContain("--font-classical-humanist");
    closeAllTabs();
    resetProjectConfigDocument();
  });

  test("a typed stack is the value itself, a typed token name is a reference, and typing mints nothing", async () => {
    setupTab({ fontFamily: "var(--font-body)" });
    activeTab.value!.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    fire(input(row(c, "fontFamily")), "change", "Georgia, serif");
    await settle();
    expect(selectedNode().style?.fontFamily).toBe("Georgia, serif");

    /* A token name that is no preset's is pointed at as it is: the reader knows a token the
       editor cannot see, and inventing a value for it would be worse than trusting them. */
    fire(input(row(c, "fontFamily")), "change", "--font-ui");
    await settle();
    expect(selectedNode().style?.fontFamily).toBe("var(--font-ui)");
    expect(activeTab.value!.doc.document.style).toBeUndefined();

    /* The debounced edit that follows a keystroke commits the reference and mints nothing: a
       reader halfway through a preset's name has not asked for a token. */
    fire(input(row(c, "fontFamily")), "input", "--font-geometric-humanist");
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 450);
    });
    await settle();
    expect(selectedNode().style?.fontFamily).toBe("var(--font-geometric-humanist)");
    expect(activeTab.value!.doc.document.style).toBeUndefined();

    fire(input(row(c, "fontFamily")), "change", "");
    await settle();
    expect(selectedNode().style?.fontFamily).toBeUndefined();
  });

  test("a typography row draws each value as itself, in the element's own face", async () => {
    resetStudioState();
    const doc: JxMutableNode = {
      children: [
        {
          style: {
            fontFamily: "var(--font-body)",
            fontStyle: "normal",
            fontVariant: "normal",
            fontWeight: "400",
            textDecoration: "none",
            textTransform: "none",
            whiteSpace: "normal",
          },
          tagName: "section",
        },
      ],
      style: { "--font-body": "Georgia, serif" },
      tagName: "div",
    };
    const tab = resetWorkspaceWithTab(doc);
    tab.session.selection = [["children", 0]];
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    const option = (prop: string, value: string) =>
      row(c, prop)!.querySelector<HTMLElement>(`jx-option[value="${value}"]`)!;
    /* Each axis reaches its row through the jx-option channel that draws it — a weight at that
       weight, an italic leaning, a transform applied to the words without changing them — and
       every one of them in the typeface the element is actually set in, followed through the
       token, so `700` reads as 700 in Georgia rather than in the panel's own face. */
    expect(option("fontWeight", "700").getAttribute("weight")).toBe("700");
    expect(option("fontWeight", "700").getAttribute("face")).toBe("Georgia, serif");
    expect(option("fontWeight", "700").getAttribute("label")).toBe("700");
    expect(option("fontStyle", "italic").getAttribute("slant")).toBe("italic");
    expect(option("fontVariant", "small-caps").getAttribute("variant")).toBe("small-caps");
    expect(option("textTransform", "uppercase").getAttribute("transform")).toBe("uppercase");
    expect(option("textTransform", "uppercase").getAttribute("label")).toBe("Uppercase");
    expect(option("textDecoration", "underline wavy").getAttribute("decoration")).toBe(
      "underline wavy",
    );
    /* A keyword row that is not about type carries no channel at all. */
    expect(option("whiteSpace", "nowrap").getAttribute("weight")).toBe("");
    expect(option("whiteSpace", "nowrap").getAttribute("face")).toBe("");
  });

  test("the preview face is the base context's when the breakpoint sets none, and none when nothing does", async () => {
    /* `inheritedStyle` is the cascade WITHIN the coordinate — the base block under a breakpoint's —
       so a weight edited at `sm` previews in the face the base block set. */
    const tab = setupTab(
      { "@sm": { fontWeight: "400" }, fontFamily: "Georgia, serif" },
      { media: true },
    );
    tab.session.ui.activeMedia = "sm";
    tab.session.ui.styleSections = { typography: true };
    let c = await renderPanel();
    expect(
      row(c, "fontWeight")!.querySelector('jx-option[value="700"]')!.getAttribute("face"),
    ).toBe("Georgia, serif");

    setupTab({ fontWeight: "400" });
    activeTab.value!.session.ui.styleSections = { typography: true };
    c = await renderPanel();
    expect(
      row(c, "fontWeight")!.querySelector('jx-option[value="700"]')!.getAttribute("face"),
    ).toBe("");
  });
});

// ─── The button group ────────────────────────────────────────────────────────

describe("the button group", () => {
  test("one button per offered value, the current one pressed, and a second press clears", async () => {
    setupTab({ display: "flex" });
    const c = await renderPanel();
    const buttons = [...row(c, "display")!.querySelectorAll<HTMLElement>('[part="button"]')];
    expect(buttons.map((b) => b.dataset.value)).toEqual([
      "flex",
      "grid",
      "block",
      "inline",
      "none",
    ]);
    const flex = buttons.find((b) => b.dataset.value === "flex")!;
    expect(flex.dataset.selected).toBe("");
    const control = flex.querySelector('[part="control"]')!;
    expect(control.getAttribute("role")).toBe("radio");
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(control.hasAttribute("aria-pressed")).toBe(false);
    click(buttons.find((b) => b.dataset.value === "grid"));
    await settle();
    expect(selectedNode().style?.display).toBe("grid");
    click(row(c, "display")!.querySelector('[part="button"][data-value="grid"]'));
    await settle();
    expect(selectedNode().style?.display).toBeUndefined();
  });

  test("each Display value draws its kit glyph and no abbreviation", async () => {
    /* The regression: this row drew `flex grid block inl none` as text, because the glyph names
       went through a table that had only the arrows and text-align in it. */
    setupTab({ display: "flex" });
    const c = await renderPanel();
    const buttons = [
      ...row(c, "display")!.querySelectorAll<
        HTMLElement & { hint: string; icon: string; label: string }
      >('[part="button"]'),
    ];
    expect(buttons.map((b) => b.icon)).toEqual([
      "columns",
      "grid-four",
      "rectangle",
      "text-t",
      "eye-slash",
    ]);
    for (const b of buttons) {
      const text = b.querySelector<HTMLElement>('[part="label"] > span')!;
      expect(text.hidden, b.dataset.value).toBe(true);
      expect(text.textContent).toBe("");
      // The glyph is the picture; the value is still the name and the tooltip.
      expect(b.label).toBe(b.dataset.value!);
      expect(b.hint).toBe(b.dataset.value!);
    }
  });

  test("a value with no glyph shows its CSS keyword in full, not an abbreviation", async () => {
    /* `no-wr` and `wr-rev` were undecodable beside a wrap arrow that read perfectly, which taught
       a reader that the row's buttons could not be read at all. Written out, `wrap-reverse` is 76px
       and the three-button row overran a 190px Inspector, drawing a clipped frame and a word cut
       mid-letter, so it is an overflow row now: a word is never abbreviated and never truncated
       either. `nowrap` stays, being short and the row's own default. */
    setupTab({ display: "flex" });
    const c = await renderPanel();
    const wrapRow = row(c, "flexWrap")!;
    const button = (value: string) =>
      wrapRow.querySelector<HTMLElement & { icon: string }>(
        `[part="button"][data-value="${value}"]`,
      );
    const text = (value: string) =>
      button(value)!.querySelector<HTMLElement>('[part="label"] > span')!;
    expect(button("wrap")!.icon).toBe("arrow-u-down-left");
    expect(text("wrap").hidden).toBe(true);
    expect(button("nowrap")!.icon).toBe("");
    expect(text("nowrap").hidden).toBe(false);
    expect(text("nowrap").textContent).toBe("nowrap");
    expect(button("wrap-reverse")).toBeNull();
    const overflow = await openList(chooser(wrapRow));
    expect(overflow.map((el) => el.dataset.commandId)).toEqual(["wrap-reverse"]);
  });

  test("Align content draws the cross axis, the same one Align items draws", async () => {
    /* Both act on the cross axis, so both take the object-alignment family for it. The horizontal
       glyphs they used to carry made the two neighbouring rows describe opposite axes, and made
       four of Align content's buttons pixel-identical to Justify content's two rows up. */
    setupTab({ display: "flex" });
    const c = await renderPanel();
    const glyphs = (prop: string) =>
      [...row(c, prop)!.querySelectorAll<HTMLElement & { icon: string }>('[part="button"]')].map(
        (b) => [b.dataset.value, b.icon],
      );
    expect(glyphs("alignContent")).toEqual([
      ["normal", ""],
      ["flex-start", "align-top"],
      ["flex-end", "align-bottom"],
      ["center", "align-center-vertical"],
      ["space-between", "arrows-vertical"],
      ["stretch", "arrows-out-line-vertical"],
    ]);
    // The row above it, for the axis the two now share.
    expect(glyphs("alignItems")).toEqual([
      ["stretch", "arrows-out-line-vertical"],
      ["flex-start", "align-top"],
      ["flex-end", "align-bottom"],
      ["center", "align-center-vertical"],
      ["baseline", "text-a-underline"],
    ]);
  });

  test("values that do not fit are the overflow list, and it commits like any other", async () => {
    setupTab({ display: "flex" });
    const c = await renderPanel();
    const rows = await openList(chooser(row(c, "display")));
    const ids = rows.map((el) => el.dataset.commandId);
    expect(ids).toContain("inline-block");
    expect(ids).not.toContain("flex");
    click(listRow(rows, "inline-block"));
    await settle();
    expect(selectedNode().style?.display).toBe("inline-block");
  });
});

// ─── The colour row ──────────────────────────────────────────────────────────

/*
 * This block used to assert that a colour row drew an announced `[part="control-host"]` and that
 * `ui/color-selector.ts` filled it with an `sp-swatch` and an `sp-overlay`. `ui.md` §5.6 landed, so
 * the island is gone and what is asserted instead is the contract the kit's field gave the tab: it
 * holds the row's value, its own gestures commit through the tab's two verbs, and a token stays a
 * token on the way through.
 */

/** The colour field of a row, and the palette slotted into its picker. */
/**
 * The colour field of a row, with the two props the tab reads back: its value and what it resolved
 * to.
 */
function colourField(container: HTMLElement, prop = "color") {
  return row(container, prop)?.querySelector<HTMLElement & { value: string; resolved: string }>(
    'jx-color-field[part="color-field"]',
  );
}

function swatches(container: HTMLElement, prop = "color") {
  return [
    ...(row(container, prop)?.querySelectorAll<HTMLElement>('jx-swatch[part="token"]') ?? []),
  ];
}

describe("the colour row", () => {
  test("a colour row is the kit's field, holding the row's own value", async () => {
    const tab = setupTab({ color: "#ff0000" });
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    const field = colourField(c)!;
    expect(field).not.toBeNull();
    expect(field.value).toBe("#ff0000");
    // The row is named by the property it edits, as every other row is.
    expect(input(row(c, "color"), "text")!.value).toBe("#ff0000");
  });

  test("a value the field cannot decompose is kept verbatim rather than refused", async () => {
    const tab = setupTab({ color: "var(--color-accent)" });
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    /* The whole reason the conversion was possible: a token is a perfectly good colour that only
       the browser can resolve, and the field shows it rather than replacing it with black. */
    expect(colourField(c)!.value).toBe("var(--color-accent)");
    expect(input(row(c, "color"), "text")!.value).toBe("var(--color-accent)");
    /* A token the effective style does not define resolves to nothing, and the field is told so. */
    expect(colourField(c)!.resolved).toBe("");
  });

  test("a token value hands the field the literal behind it, so the chip can draw it", async () => {
    /* `var(--color-accent)` resolves in the canvas and nowhere in Studio's own page, so the chip
       drew the no-colour checkerboard the moment a swatch was picked. The row follows the token
       through the effective style — the site's block under the document's — to the colour. */
    resetStudioState({ projectConfig: { style: { "--color-accent": "#0d9488" } } });
    const doc: JxMutableNode = {
      children: [{ style: { color: "var(--color-ink)" }, tagName: "section" }],
      style: { "--color-ink": "var(--color-accent)" },
      tagName: "div",
    };
    const tab = resetWorkspaceWithTab(doc);
    tab.session.selection = [["children", 0]];
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    const field = colourField(c)!;
    expect(field.value).toBe("var(--color-ink)");
    expect(field.resolved).toBe("#0d9488");
    expect(field.dataset["resolved"]).toBe("#0d9488");
    expect(field.style.getPropertyValue("--jx-color-field-preview")).toBe("#0d9488");

    /* Picking the other token re-answers, and a literal draws itself with nothing resolved. */
    click(swatches(c)[0]!.querySelector('[part="control"]'));
    await settle();
    expect(selectedNode().style?.color).toBe("var(--color-accent)");
    expect(colourField(c)!.resolved).toBe("#0d9488");
    fire(input(row(c, "color"), "text"), "change", "#ff0000");
    await settle();
    expect(colourField(c)!.resolved).toBe("");
    expect(colourField(c)!.style.getPropertyValue("--jx-color-field-preview")).toBe("#ff0000");
  });

  test("typing a colour into the field commits it; a word that is not one commits nothing", async () => {
    const tab = setupTab({ color: "#ff0000" });
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    fire(input(row(c, "color"), "text"), "change", "not a colour");
    await settle();
    /* The field refuses it and stops the text box's own event at its root, so the tab never hears
       a commit — which is exactly what a listener bound ON the field instead of above it would
       have got wrong. */
    expect(selectedNode().style?.color).toBe("#ff0000");

    fire(input(row(c, "color"), "text"), "change", "#00ff00");
    await settle();
    expect(selectedNode().style?.color).toBe("#00ff00");
  });

  test("an inherited colour shows dimmed in the field on a smaller breakpoint", async () => {
    const tab = setupTab({ color: "blue" }, { media: true });
    tab.session.ui.activeMedia = "sm";
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    const box = input(row(c, "color"), "text")!;
    expect(box.value).toBe("");
    expect(box.getAttribute("placeholder")).toBe("blue");

    fire(box, "change", "#00ff00");
    await settle();
    expect(nestedRule("@sm").color).toBe("#00ff00");
    expect(input(row(c, "color"), "text")!.value).toBe("#00ff00");
  });

  test("moving the hue track commits the colour the field composed", async () => {
    const tab = setupTab({ color: "#ff0000" });
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    const hue = row(c, "color")!.querySelector<HTMLInputElement>('[part="hue"] [part="input"]')!;
    fire(hue, "input", "200");
    await settle();
    // The commit is the FIELD's value, not the track's number.
    expect(selectedNode().style?.color).toBe("#00aaff");
  });

  test("the project's colour tokens are the palette, and choosing one commits the reference", async () => {
    resetStudioState();
    const doc: JxMutableNode = {
      children: [{ style: { color: "#111111" }, tagName: "section" }],
      style: { "--color-accent": "#ff0000", "--color-ink": "#0000ff", "--space-2": "8px" },
      tagName: "div",
    };
    const tab = resetWorkspaceWithTab(doc);
    tab.session.selection = [["children", 0]];
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();

    const chips = swatches(c);
    // Only the `--color-*` custom properties, and a swatch is named rather than read out as a hex.
    expect(chips.map((el) => el.dataset.token)).toEqual([
      "var(--color-accent)",
      "var(--color-ink)",
    ]);
    expect(
      chips.map((el) => el.querySelector('[part="control"]')?.getAttribute("aria-label")),
    ).toEqual(["Accent", "Ink"]);
    expect(chips.map((el) => el.style.getPropertyValue("--jx-swatch-color"))).toEqual([
      "#ff0000",
      "#0000ff",
    ]);

    click(chips[1]!.querySelector('[part="control"]'));
    await settle();
    /* The REFERENCE, not the literal behind it: the field itself cannot parse a token and declines
       it, which is what leaves the group's own answer standing. */
    expect(selectedNode().style?.color).toBe("var(--color-ink)");
    await settle();
    expect(swatches(c)[1]!.dataset.chosen).toBe("");
  });

  test("a document with no colour tokens draws no palette at all", async () => {
    const tab = setupTab({ color: "#ff0000" });
    tab.session.ui.styleSections = { typography: true };
    const c = await renderPanel();
    // An empty radiogroup is a thing a reader is told about and cannot use.
    expect(row(c, "color")!.querySelectorAll('[part="palette"]').length).toBe(0);
  });
});

// ─── Custom section ──────────────────────────────────────────────────────────

describe("custom section", () => {
  test("unknown props render as key/value pairs; value edits commit", async () => {
    setupTab({ foo: "bar" });
    const c = await renderPanel();
    const pair = row(c, "foo")!;
    expect(input(pair, "kv-key")!.value).toBe("foo");
    fire(input(pair, "kv-value"), "input", "baz");
    await settle();
    expect(selectedNode().style?.foo).toBe("baz");
  });

  test("a custom property's value writes at once on change", async () => {
    setupTab({ foo: "bar" });
    const c = await renderPanel();
    fire(input(row(c, "foo"), "kv-value"), "change", "baz");
    await settle();
    expect(selectedNode().style?.foo).toBe("baz");
  });

  test("renaming the key moves the value; same or empty name is a no-op", async () => {
    const tab = setupTab({ foo: "bar" });
    let c = await renderPanel();
    fire(input(row(c, "foo"), "kv-key"), "change", "qux");
    await settle();
    expect(selectedNode().style?.foo).toBeUndefined();
    expect(selectedNode().style?.qux).toBe("bar");

    c = await renderPanel();
    const before = tab.history.snapshots.length;
    fire(input(row(c, "qux"), "kv-key"), "change", "qux");
    fire(input(row(c, "qux"), "kv-key"), "change", "  ");
    await settle();
    expect(tab.history.snapshots.length).toBe(before);
    expect(selectedNode().style?.qux).toBe("bar");
  });

  test("the remove button drops the custom prop", async () => {
    setupTab({ foo: "bar" });
    const c = await renderPanel();
    click(row(c, "foo")!.querySelector('[part="kv-remove"]'));
    await settle();
    expect(selectedNode().style).toBeUndefined();
  });

  test("Enter in the add field seeds the CSS initial value and empties the field", async () => {
    setupTab({ foo: "bar" });
    const c = await renderPanel();
    const adder = input(row(c, "+add"), "kv-add")!;
    adder.value = "zoom";
    adder.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    await settle();
    expect(selectedNode().style?.zoom).toBe("1");
    expect(adder.value).toBe("");
  });

  test("the add field ignores empty names and non-Enter keys", async () => {
    const tab = setupTab({ foo: "bar" });
    const c = await renderPanel();
    const adder = input(row(c, "+add"), "kv-add")!;
    const before = tab.history.snapshots.length;
    adder.value = "zoom";
    adder.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" }));
    adder.value = "   ";
    adder.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    await settle();
    expect(tab.history.snapshots.length).toBe(before);
  });

  test("toggle persists the Custom section open state", async () => {
    const tab = setupTab({});
    const c = await renderPanel();
    await toggleSection(section(c, "other"), true);
    expect(tab.session.ui.styleSections.other).toBe(true);
  });
});

// ─── Relative styling (nested rules) ─────────────────────────────────────────

describe("relative styling section", () => {
  function nestedTab() {
    const tab = setupTab({ table: { textTransform: "uppercase", th: { color: "blue" } } });
    tab.session.ui.activeSelector = "table";
    return tab;
  }

  test("opening a nested rule points this tab at it, and the element stays selected", async () => {
    const tab = nestedTab();
    const c = await renderPanel();
    click(row(c, "th")!.querySelector('[part="nested-open"]'));
    expect(tab.session.ui.activeSelector).toBe("table th");
    expect(tab.session.selection).toEqual([["children", 0]]);
    expect(selectStylebookTagMock).not.toHaveBeenCalled();
  });

  test("opening a rule nested under a state opens its own block", async () => {
    const tab = setupTab({ ":hover": { color: "red", ".icon": { padding: "1px" } } });
    tab.session.ui.activeSelector = ":hover";
    let c = await renderPanel();
    click(row(c, ".icon")!.querySelector('[part="nested-open"]'));
    await settle();
    expect(tab.session.ui.activeSelector).toBe(":hover .icon");
    c = await renderPanel();
    expect(input(row(c, "padding"))?.value).toBe("1px");
    fire(input(row(c, "padding")), "input", "8px");
    await settle();
    expect(nestedRule(":hover")[".icon"]).toEqual({ padding: "8px" });
    expect(selectedNode().style?.[":hover .icon"]).toBeUndefined();
  });

  test("a rule whose name has a space opens its own block", async () => {
    const tab = setupTab({ table: { "& > tr": { padding: "1px" }, textTransform: "uppercase" } });
    tab.session.ui.activeSelector = "table";
    let c = await renderPanel();
    click(row(c, "& > tr")!.querySelector('[part="nested-open"]'));
    await settle();
    c = await renderPanel();
    expect(input(row(c, "padding"))?.value).toBe("1px");
    fire(input(row(c, "padding")), "input", "8px");
    await settle();
    expect(nestedRule("table")["& > tr"]).toEqual({ padding: "8px" });
  });

  test("a deeper tag path with a declared prefix resolves through it", async () => {
    const tab = setupTab({ table: { th: { span: { color: "blue" } } } });
    tab.session.ui.activeSelector = "table th span";
    const c = await renderPanel();
    expect(input(row(c, "color"))?.value).toBe("blue");
  });

  test("in Project Styles, opening a nested rule selects its tag path", async () => {
    const tab = resetWorkspaceWithTab({
      style: { table: { th: { color: "blue" } } },
      tagName: "div",
    });
    tab.session.selection = [[]];
    shell.stylebook.selection = "table";
    tab.session.ui.activeSelector = "table";
    const c = await renderPanel("stylebook");
    click(row(c, "th")!.querySelector('[part="nested-open"]'));
    expect(selectStylebookTagMock).toHaveBeenCalledWith("table th", undefined, {
      panCanvas: true,
    });
  });

  test("the remove button drops the nested rule and nothing else", async () => {
    nestedTab();
    const c = await renderPanel();
    click(row(c, "th")!.querySelector('[part="nested-remove"]'));
    await settle();
    const table = nestedRule("table");
    expect(table.th).toBeUndefined();
    expect(table.textTransform).toBe("uppercase");
  });

  test("+ Add opens the rule it names without writing it; blank or cancel is ignored", async () => {
    nestedTab();

    /** Press the section's "+ Add" and let the prompt dialog render. */
    async function clickAdd(container: HTMLElement) {
      click(container.querySelector('[part="nested-add"]'));
      await flush();
    }

    let c = await renderPanel();
    await clickAdd(c);

    expect(topDialog()).not.toBeNull();
    expect(topDialog()!.getAttribute("headline")).toBe("Add Nested Selector");
    expect(topDialog()!.getAttribute("confirm-label")).toBe("Add");

    await answerPromptDialog(" td ");
    await settle();
    expect(activeTab.value!.session.ui.activeSelector).toBe("table td");
    expect(nestedRule("table").td).toBeUndefined();
    activeTab.value!.session.ui.activeSelector = "table";

    // Cancelling adds nothing.
    c = await renderPanel();
    await clickAdd(c);
    await answerPromptDialog(null);

    // A blank selector is rejected in place, leaving the dialog open and the style untouched.
    c = await renderPanel();
    await clickAdd(c);
    await answerPromptDialog("   ");
    expect(topDialog()).not.toBeNull();
    expect(topDialog()!.querySelector('jx-textfield [part="error"]')?.textContent).toContain(
      "Enter a selector.",
    );
    await answerPromptDialog(null);

    expect(Object.keys(nestedRule("table")).toSorted()).toEqual(["textTransform", "th"].toSorted());
  });

  test("+ Add under a state writes its first property inside that state", async () => {
    const tab = setupTab({ ":hover": { ".x": { color: "blue" }, color: "red" } });
    tab.session.ui.activeSelector = ":hover";
    let c = await renderPanel();
    click(c.querySelector('[part="nested-add"]'));
    await flush();
    await answerPromptDialog(".icon");
    await settle();
    expect(tab.session.ui.activeSelector).toBe(":hover .icon");
    c = await renderPanel();
    await toggleSection(section(c, "spacing"), true);
    fire(input(row(c, "padding")), "input", "8px");
    await settle();
    expect(nestedRule(":hover")[".icon"]).toEqual({ padding: "8px" });
    expect(selectedNode().style?.[":hover .icon"]).toBeUndefined();
  });

  test("absent in base mode, and its open state persists", async () => {
    const tab = setupTab({ display: "flex" });
    let c = await renderPanel();
    expect(section(c, "nested")).toBeNull();

    tab.session.ui.activeSelector = "table";
    const tab2 = nestedTab();
    c = await renderPanel();
    await toggleSection(section(c, "nested"), false);
    expect(tab2.session.ui.styleSections.nested).toBe(false);
  });
});

// ─── The surface's own seam ──────────────────────────────────────────────────

/**
 * The three answers `mountStylePanelSurface` gives about ITS host, driven directly.
 *
 * They are what stops the tab standing in a container the dock has taken away: the flow asks
 * `connected()` before it decides a standing mount is still standing, and a bind taken down while
 * the mount is in flight has a surface arriving after the decision was made.
 */
describe("the surface's own seam", () => {
  const NOTHING = {
    addCustom: () => {},
    addNested: () => {},
    chipClick: () => {},
    clearSection: () => {},
    commitText: () => {},
    editText: () => {},
    openNested: () => {},
    pickChoice: () => {},
    pickSource: () => {},
    pressButton: () => {},
    renameCustom: () => {},
    newComponent: () => {},
    styleAllOfTag: () => {},
    openComponent: () => {},
    runEmptyAction: () => {},
    setFilter: () => {},
    setSection: () => {},
    toggleShorthand: () => {},
  };
  const VIEW = {
    emptyActionLabel: "",
    emptyMessage: "Open a page to style what you click.",
    filter: "",
    appliesTo: NO_APPLIES_TO,
    hasEmptyAction: false,
    restyle: NO_RESTYLE,
    sections: [],
    view: "empty" as const,
  };

  function mountBare(host: HTMLElement) {
    const targets: (HTMLElement | null)[] = [];
    const handle = mountStylePanelSurface(host, VIEW, NOTHING, {
      target: (el) => targets.push(el),
    });
    return { handle, targets };
  }

  test("a mount taken down before it lands is disposed, and never claims the host", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    painted.push(host);
    const { handle, targets } = mountBare(host);
    handle.dispose();
    // The Target Line is told the host is gone, so its own document comes down with this one.
    expect(targets.at(-1)).toBeNull();
    await flush(4);
    expect(handle.connected()).toBe(false);
    expect(host.childNodes.length).toBe(0);
    handle.dispose(); // Idempotent.
  });

  test("connected() answers no once the host it was given is emptied under it", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    painted.push(host);
    const { handle } = mountBare(host);
    await flush(4);
    expect(handle.connected()).toBe(true);
    // What a dock that redrew does: the root is taken away without telling anyone.
    host.replaceChildren();
    expect(handle.connected()).toBe(false);
    handle.dispose();
  });

  test("while a mount is in flight the tab owns the host only while it is still empty", () => {
    const host = document.createElement("div");
    document.body.append(host);
    painted.push(host);
    const { handle } = mountBare(host);
    expect(handle.connected()).toBe(true);
    host.append(document.createElement("span"));
    expect(handle.connected()).toBe(false);
    handle.dispose();
  });
});

describe("style panel: an open menu is reported by its row", () => {
  test("a row's source button reports its menu open and then closed", async () => {
    setupTab({ display: "block" });
    const c = await renderPanel();
    const state = () =>
      sourceChip(row(c, "display"))!
        .querySelector("[aria-expanded]")
        ?.getAttribute("aria-expanded");
    expect(state()).toBe("false");
    const rows = await openList(sourceChip(row(c, "display")));
    expect(state()).toBe("true");
    click(rows[0]);
    await settle();
    expect(state()).toBe("false");
  });
});

describe("unit rows", () => {
  /** Type into a property's number field and leave it, as a reader does. */
  async function type(c: HTMLElement, prop: string, value: string) {
    const field = input(row(c, prop), "text");
    fire(field, "input", value);
    fire(field, "change");
    await flush(4);
  }

  test("a bare line height stays a multiple of the type size, not pixels", async () => {
    setupTab({ fontSize: "16px" });
    const c = await renderPanel();
    await toggleSection(section(c, "typography"), true);
    await type(c, "lineHeight", "1.5");
    expect(selectedNode().style?.lineHeight).toBe("1.5");
    expect(chooser(row(c, "lineHeight"))?.textContent.trim()).toStartWith("×");
  });

  test("a line height given a unit keeps it, and can go back to none", async () => {
    setupTab({ lineHeight: "24px" });
    const c = await renderPanel();
    await type(c, "lineHeight", "30");
    expect(selectedNode().style?.lineHeight).toBe("30px");
    await pickFrom(chooser(row(c, "lineHeight")), "×");
    expect(selectedNode().style?.lineHeight).toBe("30");
  });

  test("a ratio typed over an inherited pixel line height stays a ratio", async () => {
    setupTab({ lineHeight: "24px", "@--md": {} }, { media: true });
    activeTab.value!.session.ui.activeMedia = "md";
    const c = await renderPanel();
    await toggleSection(section(c, "typography"), true);
    await type(c, "lineHeight", "1.5");
    expect(nestedRule("@md").lineHeight).toBe("1.5");
  });

  test("an unset row takes the unit of the value it inherits", async () => {
    setupTab({ letterSpacing: "0.2em", "@--md": {} }, { media: true });
    activeTab.value!.session.ui.activeMedia = "md";
    const c = await renderPanel();
    await toggleSection(section(c, "typography"), true);
    expect(chooser(row(c, "letterSpacing"))?.textContent.trim()).toStartWith("em");
    await type(c, "letterSpacing", "0.3");
    expect(nestedRule("@md").letterSpacing).toBe("0.3em");
  });
});
