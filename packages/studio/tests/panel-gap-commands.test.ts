/**
 * The Inspector, Data, State, Formula and Style verbs the screenshot manifest names.
 *
 * Every record here replaces an XPath press that matched RENDERED TEXT — a signal row's name, a
 * data row's label, an accordion's `label=` attribute — which the shot contract's R1
 * (scripts/screenshots/README.md) forbids outright: those strings are derived, so improving how a
 * panel labels a row broke a shot. Each one now names the thing the DOCUMENT declares, and refuses
 * a name the document does not.
 *
 * `inspector.setSection` is also the setter that empties the last of `TOGGLE_DEBT`.
 */
import { flush, resetWorkspaceWithTab } from "./harness";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { createCommandRegistry } from "../src/commands/registry";
import { makeContext } from "../src/commands/context";
import { paletteArgs } from "../src/panels/quick-search";
import { checkPlacements } from "../src/commands/levels";
import { activeTab, closeAllTabs, openTab } from "../src/workspace/workspace";
import { setBottomTab, setDockCollapsed, shell } from "../src/shell";
import type { CommandContext } from "../src/commands/context";
import type { AnyCommand, CommandRegistry } from "../src/commands/registry";
import type { JxMutableNode } from "@jxsuite/schema/types";

// ─── Seams ────────────────────────────────────────────────────────────────────

void mock.module("../src/ui/media-picker.js", () => ({
  invalidateMediaCache: () => {},
  mountMediaPicker: () => {},
  unmountMediaPicker: () => {},
  uploadAndAssign: () => Promise.resolve(null),
}));

const {
  INSPECTOR_SECTION_KEYS,
  inspectorCommands,
  inspectorSectionKeys,
  registerInspectorCommands,
  setInspectorSection,
} = await import("../src/panels/properties-panel");
const {
  dataExplorerCommands,
  isDataRowExpanded,
  registerDataExplorerCommands,
  resetDataRowExpansion,
} = await import("../src/panels/data-explorer");
const { registerSignalsCommands, signalsCommands } = await import("../src/panels/signals-panel");
const { formulaEditorCommands, registerFormulaEditorCommands } =
  await import("../src/panels/formula-workspace");
const { bindStyleHost, registerStyleCommands, resetSelectorMenu, styleCommands } =
  await import("../src/panels/style-panel");

// ─── Context ──────────────────────────────────────────────────────────────────

const renderLeftPanel = mock(() => {});

let ctx: CommandContext = makeContext();
let registry: CommandRegistry;

/** A document with one expression def, one plain state entry, and a styled child. */
const DOC: JxMutableNode = {
  children: [{ style: { ":hover": { color: "red" } }, tagName: "p", textContent: "Hi" }],
  state: {
    count: { default: 0, type: "number" },
    toggle0: { $expression: { operator: "=", target: null } },
  },
  tagName: "div",
};

function openDoc(doc: JxMutableNode = structuredClone(DOC)) {
  closeAllTabs();
  return openTab({ document: doc, documentPath: "components/card.json", id: "t1" });
}

function allRecords(): AnyCommand[] {
  return [
    ...inspectorCommands(),
    ...dataExplorerCommands({ renderLeftPanel }),
    ...signalsCommands(),
    ...formulaEditorCommands(),
    ...styleCommands(),
  ];
}

beforeEach(() => {
  renderLeftPanel.mockClear();
  resetDataRowExpansion();
  resetSelectorMenu();
  ctx = makeContext({ document: { open: true }, selection: { count: 1 } });
  registry = createCommandRegistry({ getContext: () => ctx });
  registerInspectorCommands(registry);
  registerDataExplorerCommands(registry, { renderLeftPanel });
  registerSignalsCommands(registry);
  registerFormulaEditorCommands(registry);
  registerStyleCommands(registry);
  openDoc();
});

describe("the records themselves", () => {
  test("satisfy the level × placement matrix", () => {
    expect(checkPlacements(allRecords())).toEqual([]);
  });

  test("register under the ids the manifest names, and none is a toggle", () => {
    expect(registry.list().map((c) => c.id)).toEqual([
      "inspector.setSection",
      "selection.findUsages",
      "data.expandRow",
      "formula.openWorkspace",
      "formula.editDef",
      "formula.editEvent",
      "formula.editScript",
      "style.openSelectorMenu",
      "style.setSelector",
    ]);
    expect(registry.list().some((c) => /\.toggle[A-Z]/.test(c.id))).toBe(false);
  });

  test("every record that takes arguments declares a schema for them", () => {
    // The two that take none act on what is already selected or already open, so there is nothing
    // For a palette prompt or an AI tool call to supply.
    const NO_ARGUMENTS = new Set(["style.openSelectorMenu", "selection.findUsages"]);
    for (const command of registry.list()) {
      if (!NO_ARGUMENTS.has(command.id)) {
        expect(command.args).toBeDefined();
      }
    }
  });
});

describe("inspector.setSection — the setter that replaces inspector.toggleSection", () => {
  test("opens and closes the same section from either starting state", () => {
    void registry.run("inspector.setSection", { open: true, section: "__element" });
    expect(activeTab.value?.session.ui.inspectorSections.__element).toBe(true);
    void registry.run("inspector.setSection", { open: true, section: "__element" });
    expect(activeTab.value?.session.ui.inspectorSections.__element).toBe(true);
    void registry.run("inspector.setSection", { open: false, section: "__element" });
    expect(activeTab.value?.session.ui.inspectorSections.__element).toBe(false);
  });

  test('refuses a LABEL where a key belongs — the old step passed "Element"', () => {
    expect(() => registry.run("inspector.setSection", { open: true, section: "Element" })).toThrow(
      'command "inspector.setSection" argument "section": "Element" is not a section this ' +
        "document declares",
    );
  });

  test("every fixed section the Logic tab and the Layout card draw is addressable untouched", () => {
    const sections = ["__events", "__repeater", "__condition", "__layout"];
    for (const section of sections) {
      void registry.run("inspector.setSection", { open: false, section });
    }
    expect(sections.map((id) => activeTab.value?.session.ui.inspectorSections[id])).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  test("the refusal lists the fixed keys", () => {
    expect(() => registry.run("inspector.setSection", { open: true, section: "nope" })).toThrow(
      INSPECTOR_SECTION_KEYS.join(", "),
    );
  });

  test("a schema-contributed section becomes addressable once it has been recorded", () => {
    setInspectorSection("content", true);
    expect(inspectorSectionKeys()).toContain("content");
    void registry.run("inspector.setSection", { open: false, section: "content" });
    expect(activeTab.value?.session.ui.inspectorSections.content).toBe(false);
  });

  test("writing with no tab open is a no-op, not a crash", () => {
    closeAllTabs();
    expect(() => setInspectorSection("__element", true)).not.toThrow();
    expect(inspectorSectionKeys()).toEqual([...INSPECTOR_SECTION_KEYS]);
  });
});

describe("data.expandRow", () => {
  test("expands a row the document defines, and repaints the Navigator", () => {
    void registry.run("data.expandRow", { name: "count" });
    expect(isDataRowExpanded("count")).toBe(true);
    expect(renderLeftPanel).toHaveBeenCalled();
  });

  test("is idempotent — running it twice leaves the row expanded", () => {
    void registry.run("data.expandRow", { name: "count" });
    void registry.run("data.expandRow", { name: "count" });
    expect(isDataRowExpanded("count")).toBe(true);
  });

  test("`expanded: false` collapses through the same record rather than a second id", () => {
    void registry.run("data.expandRow", { expanded: true, name: "count" });
    void registry.run("data.expandRow", { expanded: false, name: "count" });
    expect(isDataRowExpanded("count")).toBe(false);
  });

  test("refuses a name the document does not define, listing what it does", () => {
    expect(() => registry.run("data.expandRow", { name: "posts" })).toThrow(
      'command "data.expandRow" argument "name": "posts" is not defined by this document — ' +
        "it defines: count, toggle0",
    );
  });

  test("a document with no state says so", () => {
    openDoc({ children: [], tagName: "div" });
    expect(() => registry.run("data.expandRow", { name: "count" })).toThrow("it defines: nothing");
  });
});

/* `state.selectSignal` is gone — `data.expandRow` above IS the row verb.
   Two panels listing the same names had two verbs for opening one of them: one that opened exactly
   one editor and one that opened any number of value trees. Merging the panels merged the verbs,
   and the survivor names the state it ends in. */

describe("formula.openWorkspace", () => {
  test("defaults its target to the one open row — the button it replaces lives in that editor", () => {
    setDockCollapsed("bottom", true);
    setBottomTab("problems");
    void registry.run("data.expandRow", { name: "toggle0" });
    void registry.run("formula.openWorkspace");
    expect(activeTab.value?.session.ui.editingFormula).toEqual({
      defName: "toggle0",
      type: "def",
    });
    // It reveals the Logic dock tab, exactly as `formula.editDef` does. It used to call
    // `renderCanvas` instead: a full repaint of a surgically patched canvas, for a takeover the
    // Canvas no longer performs, fired by a verb that changes nothing the canvas draws. The
    // Dep went with it, and then so did the whole bag: nothing this verb does needs its host.
    expect(shell.docks.bottom.collapsed).toBe(false);
    expect(shell.bottomTab).toBe("logic");
  });

  test("takes an explicit defName", () => {
    void registry.run("formula.openWorkspace", { defName: "toggle0" });
    expect(activeTab.value?.session.ui.editingFormula).toEqual({
      defName: "toggle0",
      type: "def",
    });
  });

  test("refuses with no target at all", () => {
    expect(() => registry.run("formula.openWorkspace")).toThrow(
      'command "formula.openWorkspace" needs a target: pass "defName", or open a state entry\'s ' +
        "row first with data.expandRow",
    );
  });

  test("refuses an AMBIGUOUS target, naming the rows that are open", () => {
    // Several rows open is the normal state of the merged panel, so "the selected one" has to ask
    // Rather than pick whichever key `Object.keys` happens to enumerate first.
    void registry.run("data.expandRow", { name: "toggle0" });
    void registry.run("data.expandRow", { name: "count" });
    expect(() => registry.run("formula.openWorkspace")).toThrow(
      'command "formula.openWorkspace" needs a target: 2 Data rows are open (toggle0, count), ' +
        'so pass "defName"',
    );
  });

  test("refuses an entry that holds no formula — the workspace edits expressions", () => {
    expect(() => registry.run("formula.openWorkspace", { defName: "count" })).toThrow(
      'command "formula.openWorkspace" argument "defName": "count" holds no $expression',
    );
    expect(activeTab.value?.session.ui.editingFormula).toBeNull();
  });

  test("refuses an entry the document does not define", () => {
    expect(() => registry.run("formula.openWorkspace", { defName: "ghost" })).toThrow(
      "is not a state entry this document defines",
    );
  });

  test("with no tab open there is no open row either, so it asks for a name", () => {
    void registry.run("data.expandRow", { name: "toggle0" });
    closeAllTabs();
    // The expansion lived on the tab, so closing it took the default target with it — where a
    // Module-global would have offered `toggle0` against a document that no longer exists.
    expect(() => registry.run("formula.openWorkspace")).toThrow('pass "defName"');
  });

  test("…and an explicit name over no document is refused by the document, not by the row", () => {
    closeAllTabs();
    expect(() => registry.run("formula.openWorkspace", { defName: "toggle0" })).toThrow(
      "is not a state entry this document defines",
    );
  });
});

describe("formula.editDef / formula.editEvent", () => {
  test("editDef opens the code editor over a declared entry, in the Logic dock tab", () => {
    setDockCollapsed("bottom", true);
    setBottomTab("problems");
    void registry.run("formula.editDef", { defName: "count" });
    expect(activeTab.value?.session.ui.editingFunction).toEqual({
      defName: "count",
      type: "def",
    });
    // The verb no longer repaints the canvas — it reveals the dock tab that hosts the editor, and
    // The canvas keeps rendering the page the body belongs to.
    expect(shell.docks.bottom.collapsed).toBe(false);
    expect(shell.bottomTab).toBe("logic");
  });

  test("editDef refuses an undeclared entry", () => {
    expect(() => registry.run("formula.editDef", { defName: "ghost" })).toThrow(
      '"ghost" is not a state entry this document defines — it defines: count, toggle0',
    );
  });

  test("editDef refuses with no document open", () => {
    closeAllTabs();
    expect(() => registry.run("formula.editDef", { defName: "count" })).toThrow(
      'command "formula.editDef" needs an open document',
    );
  });

  test("editEvent opens the code editor over an element's binding", () => {
    void registry.run("formula.editEvent", { eventKey: "onclick", path: ["children", 0] });
    expect(activeTab.value?.session.ui.editingFunction).toEqual({
      eventKey: "onclick",
      path: ["children", 0],
      type: "event",
    });
  });

  test("editEvent refuses a path that addresses nothing", () => {
    expect(() =>
      registry.run("formula.editEvent", { eventKey: "onclick", path: ["children", 9] }),
    ).toThrow("[children, 9] addresses no node in components/card.json");
  });

  test("editEvent refuses with no document open", () => {
    closeAllTabs();
    expect(() => registry.run("formula.editEvent", { eventKey: "onclick", path: [] })).toThrow(
      'command "formula.editEvent" needs an open document',
    );
  });
});

describe("formula.editScript (spec.md §23.2)", () => {
  test("opens a side of the document's script in the Logic dock tab", () => {
    setDockCollapsed("bottom", true);
    setBottomTab("problems");
    void registry.run("formula.editScript", { side: "server" });
    expect(activeTab.value?.session.ui.editingFunction).toEqual({ side: "server", type: "script" });
    expect(activeTab.value?.session.ui.editingFormula).toBeNull();
    expect(shell.docks.bottom.collapsed).toBe(false);
    expect(shell.bottomTab).toBe("logic");
  });

  test("a document with no script yet opens too: typing is what creates one", () => {
    void registry.run("formula.editScript", { side: "client" });
    expect(activeTab.value?.session.ui.editingFunction).toEqual({ side: "client", type: "script" });
  });

  test("the palette can ask which side: the argument is a closed list, not free text", () => {
    const command = registry.get("formula.editScript");
    expect(command && paletteArgs(command)).toEqual({
      choices: [
        { label: "client", value: "client" },
        { label: "server", value: "server" },
      ],
      kind: "choice",
      name: "side",
    });
  });

  test("refuses a side a document has no module for", () => {
    expect(() => registry.run("formula.editScript", { side: "edge" })).toThrow(
      '"edge" is not declared — declared: client, server',
    );
  });

  test("refuses with no document open", () => {
    closeAllTabs();
    expect(() => registry.run("formula.editScript", { side: "client" })).toThrow(
      'command "formula.editScript" needs an open document',
    );
  });
});

describe("style.openSelectorMenu", () => {
  test("opens the menu the Target Line's own template captured", async () => {
    activeTab.value!.session.selection = [["children", 0]];
    const host = document.createElement("div");
    document.body.append(host);
    // Mount the REAL Style tab: the handle comes from the Target Line's own host, announced
    // Through `onNodeCreated`, which is the whole point — no selector crosses the boundary, in the
    // Manifest or in this test.
    bindStyleHost(host, { getCanvasMode: () => "design" });
    /* Four turns: two documents land here — the tab's own and the Target Line's inside it — so its
       button exists after both mounts resolve and the keyed `$map` over the words reconciles. */
    await flush(4);

    /* The trigger the command looks up at the moment of the press. It used to be a Spectrum
       `overlay-trigger` whose `open="click"` attribute this test read back; the Target Line is a
       document now and the menu is the kit's, raised into the popover layer — so what is left to
       assert HERE is the wiring, which is this test's subject: the command finds the handle the
       Style tab's own document announced, and does not refuse. That the menu then paints is
       asserted where the menu lives, in `target-line.test.ts`. */
    expect(host.querySelector('[data-seg="selector"]')).not.toBeNull();
    expect(() => registry.run("style.openSelectorMenu")).not.toThrow();
    bindStyleHost(null);
    host.remove();
  });

  test("refuses when the Style tab is not rendered, rather than pressing nothing", () => {
    resetSelectorMenu();
    expect(() => registry.run("style.openSelectorMenu")).toThrow(
      'command "style.openSelectorMenu" needs the Inspector\'s Style tab rendered; its selector ' +
        "menu is not in the document",
    );
  });

  test("is hidden with no selection", () => {
    ctx = makeContext({ document: { open: true } });
    expect(registry.isVisible("style.openSelectorMenu")).toBe(false);
  });
});

describe("style.setSelector", () => {
  test("writes the active selector", () => {
    void registry.run("style.setSelector", { selector: ":hover" });
    expect(activeTab.value?.session.ui.activeSelector).toBe(":hover");
  });

  test("null returns to the base context", () => {
    void registry.run("style.setSelector", { selector: ":hover" });
    void registry.run("style.setSelector", { selector: null });
    expect(activeTab.value?.session.ui.activeSelector).toBeNull();
  });

  test("refuses something that is not a nested selector", () => {
    expect(() => registry.run("style.setSelector", { selector: "hover" })).toThrow(
      'command "style.setSelector" argument "selector": "hover" is not a nested selector — it ' +
        'must start with ":", ".", "&" or "["',
    );
  });

  test("refuses a missing selector", () => {
    expect(() => registry.run("style.setSelector", {})).toThrow("expected a non-empty string");
  });

  test("clearing with no tab open is a no-op", () => {
    closeAllTabs();
    expect(() => registry.run("style.setSelector", { selector: null })).not.toThrow();
  });

  test("setting with no tab open refuses", () => {
    closeAllTabs();
    expect(() => registry.run("style.setSelector", { selector: ":hover" })).toThrow(
      'command "style.setSelector" needs an open document',
    );
  });
});

describe("the harness document works with these verbs", () => {
  test("a harness tab has no state entries, so data.expandRow refuses", () => {
    resetWorkspaceWithTab();
    expect(() => registry.run("data.expandRow", { name: "count" })).toThrow("it defines: nothing");
  });
});
