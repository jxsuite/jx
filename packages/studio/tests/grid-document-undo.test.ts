import { installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import { createGridController } from "../src/grid/grid-controller";
import {
  canRedo,
  canUndo,
  getHistoryDelegate,
  mutateAddDef,
  redo,
  setHistoryDelegate,
  transactDoc,
  undo,
} from "../src/tabs/transact";
import { activeTab, closeAllTabs, openTab } from "../src/workspace/workspace";
import type { GridController } from "../src/grid/grid-controller";
import type { GridSource } from "../src/grid/grid-source";
import type { Tab } from "../src/tabs/tab";

function stubSource(): GridSource {
  return {
    capabilities: { delete: true, insert: true, remotePaging: false, remoteSort: false },
    columns: async () => [{ editable: true, field: "title", kind: "string", title: "Title" }],
    commit: async () => ({ cells: [], deletes: [], inserts: [] }),
    id: "data/people.csv",
    label: "people.csv",
    rows: async () => ({ rows: [{ cells: { title: "One" }, key: "a" }], total: 1 }),
  };
}

/** A loaded grid tab, held by its reactive face as the toolbar and the keyboard hold it. */
async function openGrid(): Promise<{ controller: GridController; tab: Tab }> {
  installMockPlatform();
  const opened = openTab({
    capabilities: { modes: ["grid", "source"] },
    document: { children: [], tagName: "div" },
    documentPath: "data/people.csv",
    id: "data/people.csv",
  });
  const controller = createGridController(opened, stubSource());
  await controller.load();
  const tab = activeTab.value!;
  expect(tab.session.ui.canvasMode).toBe("grid");
  return { controller, tab };
}

function hasStateEntry(tab: Tab): boolean {
  return tab.doc.document.state?.$newSignal !== undefined;
}

/** The Data panel stays live beside a grid, and this is the write its Add makes. */
function addStateEntry(tab: Tab): void {
  transactDoc(tab, (t) => mutateAddDef(t, "$newSignal", { default: "", type: "string" }));
  expect(hasStateEntry(tab)).toBeTrue();
}

beforeEach(() => {
  resetStudioState();
  closeAllTabs();
});

describe("undo on a tab showing its grid", () => {
  test("takes back the pending cells first, then the document's own steps", async () => {
    const { controller, tab } = await openGrid();
    const title = () => controller.buffer.effectiveValue("a", "title");
    addStateEntry(tab);
    controller.buffer.setCell("a", "title", "Edited");

    undo(tab);
    expect(title()).toBe("One");
    expect(hasStateEntry(tab)).toBeTrue();

    expect(canUndo(tab)).toBeTrue();
    undo(tab);
    expect(hasStateEntry(tab)).toBeFalse();
    expect(canUndo(tab)).toBeFalse();
  });

  test("redo brings back the cells first, then the document's own steps", async () => {
    const { controller, tab } = await openGrid();
    const title = () => controller.buffer.effectiveValue("a", "title");
    addStateEntry(tab);
    controller.buffer.setCell("a", "title", "Edited");
    undo(tab);
    undo(tab);

    expect(canRedo(tab)).toBeTrue();
    redo(tab);
    expect(title()).toBe("Edited");
    expect(hasStateEntry(tab)).toBeFalse();

    expect(canRedo(tab)).toBeTrue();
    redo(tab);
    expect(title()).toBe("Edited");
    expect(hasStateEntry(tab)).toBeTrue();
    expect(canRedo(tab)).toBeFalse();
  });

  test("neither history moves while a save holds the cells", async () => {
    const { controller, tab } = await openGrid();
    const { buffer } = controller;
    const title = () => buffer.effectiveValue("a", "title");
    addStateEntry(tab);
    buffer.setCell("a", "title", "Edited");

    buffer.setLocked(true);
    expect(canUndo(tab)).toBeFalse();
    undo(tab);
    expect(title()).toBe("Edited");
    expect(hasStateEntry(tab)).toBeTrue();

    buffer.setLocked(false);
    undo(tab);
    undo(tab);
    expect(title()).toBe("One");
    expect(hasStateEntry(tab)).toBeFalse();

    buffer.setLocked(true);
    expect(canRedo(tab)).toBeFalse();
    redo(tab);
    expect(title()).toBe("One");
    expect(hasStateEntry(tab)).toBeFalse();

    buffer.setLocked(false);
    redo(tab);
    redo(tab);
    expect(title()).toBe("Edited");
    expect(hasStateEntry(tab)).toBeTrue();
  });

  test("the document's delegate takes the step the cells do not have", async () => {
    const { controller, tab } = await openGrid();
    const { buffer } = controller;
    const calls: string[] = [];
    const documentDelegate = {
      canRedo: () => true,
      canUndo: () => true,
      redo: () => {
        calls.push("redo");
      },
      undo: () => {
        calls.push("undo");
      },
    };
    setHistoryDelegate(tab, documentDelegate);

    expect(canUndo(tab)).toBeTrue();
    undo(tab);
    expect(canRedo(tab)).toBeTrue();
    redo(tab);
    expect(calls).toEqual(["undo", "redo"]);

    buffer.setCell("a", "title", "Edited");
    undo(tab);
    expect(buffer.effectiveValue("a", "title")).toBe("One");
    redo(tab);
    expect(buffer.effectiveValue("a", "title")).toBe("Edited");
    expect(calls).toEqual(["undo", "redo"]);

    // Whoever asks for the tab's delegate is still told a grid answers first.
    const grid = getHistoryDelegate(tab);
    expect(grid).not.toBeNull();
    expect(grid).not.toBe(documentDelegate);
    tab.session.ui.canvasMode = "source";
    expect(getHistoryDelegate(tab)).toBe(documentDelegate);
  });
});
