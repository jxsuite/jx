/**
 * Gap tests for src/panels/dnd.ts — the registration half of the layers/components/elements
 * drag-and-drop (tests/dnd.test.ts already covers the applyDropInstruction mutations).
 *
 * The pragmatic-drag-and-drop adapter is mocked so registrations are captured and their callbacks
 * invoked directly with synthetic payloads. The tree-item hitbox is mocked so instructions can be
 * injected via a plain `__instr` key.
 */
import { flush, resetWorkspaceWithTab } from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { isNodeObject } from "@jxsuite/schema/guards";
import { undo } from "../src/tabs/transact";
import type { JxMutableNode, JxPath } from "@jxsuite/schema/types";
import type { ComponentEntry } from "../src/files/components";

/** A drag payload's data, as the Outline rows, the palette cards and the mocked hitbox write it. */
interface DragData {
  path?: JxPath;
  type?: string;
  fragment?: JxMutableNode;
  __instr?: { type: string };
  __opts?: HitboxOptions;
}

/** The tree-item hitbox options a row's `getData` hands `attachInstruction`, as far as asserted. */
interface HitboxOptions {
  mode: string;
  block: string[];
  currentLevel: number;
  indentPerLevel: number;
}

/** The synthetic payloads the suite hands the captured callbacks. */
interface DragArgs {
  element?: Element | undefined;
  input?: { clientX?: number; clientY?: number };
  self?: { data: DragData };
  source?: { data: DragData; element?: Element | undefined };
  location?: { current: { dropTargets: { data: DragData }[] } };
}

/** Stamped by the mocked registration's cleanup each time it runs. */
interface Releasable {
  __released?: number;
}

/** A `draggable()` config. Only the Outline's rows supply the drag lifecycle callbacks. */
interface DraggableRegistration extends Releasable {
  element: Element;
  getInitialData: () => DragData;
  canDrag?: (args: DragArgs) => boolean;
  onDragStart?: () => void;
  onDrop?: () => void;
}

/** A `dropTargetForElements()` config, which only the Outline's rows register. */
interface DropTargetRegistration extends Releasable {
  element: Element;
  canDrop: (args: DragArgs) => boolean;
  getData: (args: DragArgs) => DragData;
  getIsSticky?: (args: DragArgs) => boolean;
  onDragEnter: (args: DragArgs) => void;
  onDrag: (args: DragArgs) => void;
  onDrop: () => void;
}

/** The Outline's single `monitorForElements()` config. */
interface MonitorRegistration extends Releasable {
  onDrop: (args: DragArgs) => void;
  onDropTargetChange: (args: DragArgs) => void;
}

/** One row's dataset, as `makeRow` installs it in place of happy-dom's proxy. */
interface RowDataset {
  dndDepth: string;
  dndRow: string;
  value: string;
  dndVoid?: string;
  dndExpanded?: string;
}

const draggables: DraggableRegistration[] = [];
const dropTargets: DropTargetRegistration[] = [];
const monitors: MonitorRegistration[] = [];

/*
 * Each registration's cleanup STAMPS the config it belongs to, so "was this particular registration
 * released?" is a question the suite can ask. The real adapter warns on a second registration
 * against an element it already holds and otherwise carries on, so a test that only counted
 * registrations could not tell a re-registration from a duplicate one.
 */
void mock.module("@atlaskit/pragmatic-drag-and-drop/element/adapter", () => ({
  draggable: (cfg: DraggableRegistration) => {
    draggables.push(cfg);
    return () => {
      cfg.__released = (cfg.__released ?? 0) + 1;
    };
  },
  dropTargetForElements: (cfg: DropTargetRegistration) => {
    dropTargets.push(cfg);
    return () => {
      cfg.__released = (cfg.__released ?? 0) + 1;
    };
  },
  monitorForElements: (cfg: MonitorRegistration) => {
    monitors.push(cfg);
    return () => {
      cfg.__released = (cfg.__released ?? 0) + 1;
    };
  },
}));

void mock.module("@atlaskit/pragmatic-drag-and-drop/combine", () => ({
  combine:
    (...fns: (() => void)[]) =>
    () => {
      for (const fn of fns) {
        fn();
      }
    },
}));

void mock.module("@atlaskit/pragmatic-drag-and-drop-hitbox/tree-item", () => ({
  attachInstruction: (data: DragData, opts: HitboxOptions) => ({ ...data, __opts: opts }),
  extractInstruction: (data: DragData) => data.__instr ?? null,
}));

let previewRenders = 0;
/** Whether the doubled realm answers; null is a realm that went away before it did. */
let realmDraws = true;
/** Each answer's text, so a test can tell which ask an answer belongs to. */
let answerText = "preview";
/** When set, every answer waits for this before it arrives. */
let answerGate: Promise<null> | null = null;
void mock.module("../src/preview-realm/ask", () => ({
  cardSnapshot: async (comp: ComponentEntry) => {
    previewRenders += 1;
    const text = answerText;
    await answerGate;
    return realmDraws ? { html: `<${comp.tagName}>${text}</${comp.tagName}>`, sheet: null } : null;
  },
}));

const { initShellRefs } = await import("../src/store");
const { view } = await import("../src/view");
const { componentRegistry } = await import("../src/files/components");
const { previewRealm } = await import("../src/preview-realm/client");
const { activeTab } = await import("../src/workspace/workspace");
const dnd = await import("../src/panels/dnd");
const { previewRootOf } = await import("../src/browse/preview-root");

// Shell refs: dnd reads store.leftPanel which initShellRefs populates from #left-panel.
const leftPanel = document.createElement("div");
leftPanel.id = "left-panel";
document.body.replaceChildren(leftPanel);
initShellRefs();

const raf = () =>
  new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });

function makeDoc(): JxMutableNode {
  return {
    children: [
      { children: [{ tagName: "h2", textContent: "title" }], tagName: "section" },
      { tagName: "p", textContent: "first" },
      { tagName: "p", textContent: "second" },
    ],
    tagName: "div",
  };
}

/** Build an Outline row whose dataset is a plain object (happy-dom's proxy breaks Object.hasOwn). */
function makeRow(path: string, depth: number, flags: { void?: boolean; expanded?: boolean } = {}) {
  const row = document.createElement("div");
  /* `part`, not a class. The Outline is a Jx document (`src/surfaces/panel-outline.json`) and emits
     no classes at all, so `part` is how this island addresses the rows it registers. */
  row.setAttribute("part", "row");
  row.dataset.dndRow = "";
  /* `data-value`, which is `jx-tree-item`'s own mirror of its `value`. The rows are kit elements
     now, so the island addresses them by the attribute the element writes rather than by a second
     one the document would have had to keep in step. */
  row.dataset.value = path;
  const dataset: RowDataset = { dndDepth: String(depth), dndRow: "", value: path };
  if (flags.void) {
    dataset.dndVoid = "";
  }
  if (flags.expanded) {
    dataset.dndExpanded = "";
  }
  Object.defineProperty(row, "dataset", { configurable: true, value: dataset });
  return row;
}

/** Standard layers DOM: expanded section with a child, a void row, and a plain row. */
async function setupLayers() {
  leftPanel.innerHTML = "";
  const container = document.createElement("div");
  container.setAttribute("part", "outline");
  const tree = document.createElement("div");
  tree.setAttribute("part", "tree");
  const rows = [
    makeRow("children/0", 0, { expanded: true }),
    makeRow("children/0/children/0", 1),
    makeRow("children/1", 0, { void: true }),
    makeRow("children/2", 0),
  ];
  tree.append(...rows);
  container.append(tree);
  leftPanel.append(container);
  dnd.registerLayersDnD();
  await raf();
  await flush();
  return { container, rows };
}

/** The element children of `node`; the fixtures here hold no text or repeater children. */
function elementChildren(node: JxMutableNode | undefined): JxMutableNode[] {
  const children = node?.children;
  if (!Array.isArray(children) || !children.every((child) => isNodeObject(child))) {
    throw new Error("expected an array of element children");
  }
  return children;
}

const dragFor = (el: Element) => draggables.find((d) => d.element === el)!;
const dropFor = (el: Element) => dropTargets.find((d) => d.element === el)!;

beforeEach(() => {
  draggables.length = 0;
  dropTargets.length = 0;
  monitors.length = 0;
  previewRenders = 0;
  componentRegistry.length = 0;
  view.dndCleanups = [];
  view._currentDropTargetRow = null;
  view.layerDragSourceHeight = 0;
});

afterEach(() => {
  leftPanel.innerHTML = "";
});

describe("registerLayersDnD — registration", () => {
  test("no Outline root is a no-op", async () => {
    leftPanel.innerHTML = "";
    dnd.registerLayersDnD();
    await raf();
    await flush();
    expect(draggables).toHaveLength(0);
    expect(monitors).toHaveLength(0);
  });

  test("registers a draggable + drop target per row and one monitor", async () => {
    const { rows } = await setupLayers();
    expect(draggables).toHaveLength(4);
    // One per row, and the tree itself.
    expect(dropTargets).toHaveLength(5);
    expect(monitors).toHaveLength(1);
    expect(view.dndCleanups).toHaveLength(6);
    // Combined cleanups run both halves without throwing
    for (const cleanup of view.dndCleanups) {
      cleanup();
    }
    expect(dragFor(rows[0]!).getInitialData()).toEqual({
      path: ["children", 0],
      type: "tree-node",
    });
    expect(dragFor(rows[1]!).getInitialData()).toEqual({
      path: ["children", 0, "children", 0],
      type: "tree-node",
    });
  });

  test("a row stays the target in the gap it opens, and nowhere else", async () => {
    const { rows } = await setupLayers();
    const tree = document.createElement("jx-tree");
    const toolbar = document.createElement("div");
    const orig = document.elementFromPoint;
    const stickyOver = (under: Element) => {
      document.elementFromPoint = () => under;
      return dropFor(rows[0]!).getIsSticky!({ input: { clientX: 1, clientY: 1 } });
    };
    try {
      // The gap has no element of its own: what is under the cursor there is the tree.
      expect(stickyOver(tree)).toBe(true);
      // Another row (the dragged one included) or anything outside the tree is not this row's.
      expect(stickyOver(rows[1]!)).toBe(false);
      expect(stickyOver(toolbar)).toBe(false);
    } finally {
      document.elementFromPoint = orig;
    }
  });

  /*
   * The two halves of the 369-warning defect, and both of them are about WHO owns
   * `view.dndCleanups`.
   *
   * The Outline's mount used to release the list itself and then call this function, which is only
   * correct if the registrations exist by the time the next caller looks at the list — and they do
   * not, because the registration is deferred a frame. Two repaints inside one frame therefore each
   * released an EMPTY list and each queued a pass, and the two passes ran back to back over the
   * same surviving row elements: "You have already registered a `draggable` on the same element",
   * twice per row, for the life of the session.
   */
  test("a second call releases exactly what the first one registered", async () => {
    const { rows } = await setupLayers();
    const firstDrags = [...draggables];
    const firstDrops = [...dropTargets];
    const firstMonitor = monitors[0]!;

    dnd.registerLayersDnD();
    await raf();
    await flush();

    for (const cfg of [...firstDrags, ...firstDrops, firstMonitor]) {
      expect(cfg.__released).toBe(1);
    }
    // And the rows are registered again, so the release is a re-registration and not a teardown.
    expect(draggables).toHaveLength(rows.length * 2);
    expect(view.dndCleanups).toHaveLength(rows.length + 2);
  });

  test("two calls inside one frame register the rows once, not twice", async () => {
    await setupLayers();
    const drags = draggables.length;
    const drops = dropTargets.length;
    const mons = monitors.length;

    dnd.registerLayersDnD();
    dnd.registerLayersDnD();
    await raf();
    await raf();
    await flush();

    expect(draggables).toHaveLength(drags * 2);
    expect(dropTargets).toHaveLength(drops * 2);
    expect(monitors).toHaveLength(mons * 2);
    expect(view.dndCleanups).toHaveLength(drags + 2);
  });

  test("canDrag rejects drags starting on the row's verb cluster", async () => {
    const { rows } = await setupLayers();
    /* `verbs`, not `actions`. `actions` is the name of `jx-tree-item`'s own slot container, and a
       selector matching both would answer about whichever the query reached first. */
    const actions = document.createElement("div");
    actions.setAttribute("part", "verbs");
    const button = document.createElement("button");
    actions.append(button);
    rows[0]!.append(actions);
    const orig = document.elementFromPoint;
    try {
      document.elementFromPoint = () => button;
      expect(
        dragFor(rows[0]!).canDrag!({ element: rows[0], input: { clientX: 1, clientY: 1 } }),
      ).toBe(false);
      document.elementFromPoint = () => rows[0] ?? null;
      expect(
        dragFor(rows[0]!).canDrag!({ element: rows[0], input: { clientX: 1, clientY: 1 } }),
      ).toBe(true);
    } finally {
      document.elementFromPoint = orig;
    }
  });

  test("canDrag rejects a press on the twisty, so a drifting click still toggles the row", async () => {
    const { rows } = await setupLayers();
    /* The twisty is 14px wide and a human press drifts. Past a few pixels the browser starts a
       native drag on the draggable row and the `click` is never delivered, which is why a row
       that toggled in one try refused in the next. Refusing the drag AT THE PRESS is what lets
       the click through. */
    const twisty = document.createElement("span");
    twisty.setAttribute("part", "twisty");
    const glyph = document.createElement("span");
    twisty.append(glyph);
    rows[0]!.append(twisty);
    const orig = document.elementFromPoint;
    try {
      document.elementFromPoint = () => glyph;
      expect(
        dragFor(rows[0]!).canDrag!({ element: rows[0], input: { clientX: 1, clientY: 1 } }),
      ).toBe(false);
      document.elementFromPoint = () => rows[0] ?? null;
      expect(
        dragFor(rows[0]!).canDrag!({ element: rows[0], input: { clientX: 1, clientY: 1 } }),
      ).toBe(true);
    } finally {
      document.elementFromPoint = orig;
    }
  });

  test("onDragStart marks the row dragging, records its height, and hides descendants when expanded", async () => {
    const { rows } = await setupLayers();
    Object.defineProperty(rows[0], "offsetHeight", { value: 24 });
    dragFor(rows[0]!).onDragStart!();
    expect(rows[0]!.dataset.dragging).toBe("");
    expect(view.layerDragSourceHeight).toBe(24);
    expect(rows[1]!.style.display).toBe("none"); // Descendant of children/0
    expect(rows[2]!.style.display).toBe("");
    dragFor(rows[0]!).onDrop!();
    expect(rows[0]!.dataset.dragging).toBeUndefined();
    // The rows hidden for the drag come back with no repaint of the Navigator.
    expect(rows[1]!.style.display).toBe("");
  });

  test("onDragStart/onDrop on a collapsed row hides no rows", async () => {
    const { rows } = await setupLayers();
    dragFor(rows[3]!).onDragStart!();
    expect(rows[1]!.style.display).toBe("");
    dragFor(rows[3]!).onDrop!();
    expect(rows[1]!.style.display).toBe("");
  });

  test("canDrop blocks dropping a node into its own descendant", async () => {
    const { rows } = await setupLayers();
    const child = dropFor(rows[1]!);
    expect(child.canDrop({ source: { data: { path: ["children", 0] } } })).toBe(false);
    expect(child.canDrop({ source: { data: { path: ["children", 2] } } })).toBe(true);
    expect(child.canDrop({ source: { data: { fragment: { tagName: "hr" } } } })).toBe(true);
  });

  test("getData attaches hitbox options reflecting depth, void, and expanded flags", async () => {
    const { rows } = await setupLayers();
    const expanded = dropFor(rows[0]!).getData({ element: rows[0], input: {} });
    expect(expanded.path).toEqual(["children", 0]);
    expect(expanded.__opts?.mode).toBe("expanded");
    expect(expanded.__opts?.block).toEqual([]);
    expect(expanded.__opts?.currentLevel).toBe(0);
    expect(expanded.__opts?.indentPerLevel).toBe(16);

    const voidRow = dropFor(rows[2]!).getData({ element: rows[2], input: {} });
    expect(voidRow.__opts?.block).toEqual(["make-child"]);
    expect(voidRow.__opts?.mode).toBe("standard");

    const nested = dropFor(rows[1]!).getData({ element: rows[1], input: {} });
    expect(nested.__opts?.currentLevel).toBe(1);
  });
});

describe("showLayerDropGap / clearLayerDropGap", () => {
  test("reorder-above shifts the target row and everything below it", async () => {
    const { rows } = await setupLayers();
    view.layerDragSourceHeight = 24;
    dropFor(rows[2]!).onDragEnter({ self: { data: { __instr: { type: "reorder-above" } } } });
    expect(rows[0]!.style.transform).toBe("");
    expect(rows[1]!.style.transform).toBe("");
    expect(rows[2]!.style.transform).toBe("translateY(24px)");
    expect(rows[3]!.style.transform).toBe("translateY(24px)");
    expect(view._currentDropTargetRow).toBe(rows[2]!);
  });

  test("reorder-below shifts only rows after the target and skips the dragging row", async () => {
    const { rows } = await setupLayers();
    view.layerDragSourceHeight = 10;
    rows[3]!.dataset.dragging = "";
    dropFor(rows[1]!).onDrag({ self: { data: { __instr: { type: "reorder-below" } } } });
    expect(rows[1]!.style.transform).toBe("");
    expect(rows[2]!.style.transform).toBe("translateY(10px)");
    expect(rows[3]!.style.transform).toBe(""); // Dragging row never shifts
  });

  test("make-child highlights the row and clears any gap", async () => {
    const { rows } = await setupLayers();
    view.layerDragSourceHeight = 24;
    dropFor(rows[2]!).onDrag({ self: { data: { __instr: { type: "reorder-above" } } } });
    dropFor(rows[2]!).onDrag({ self: { data: { __instr: { type: "make-child" } } } });
    expect(rows[2]!.dataset.drop).toBe("");
    expect(rows[3]!.style.transform).toBe("");
    expect(view._currentDropTargetRow).toBe(rows[2]!);
  });

  test("moving to a new row clears the previous highlight", async () => {
    const { rows } = await setupLayers();
    dropFor(rows[2]!).onDrag({ self: { data: { __instr: { type: "make-child" } } } });
    dropFor(rows[3]!).onDrag({ self: { data: { __instr: { type: "make-child" } } } });
    expect(rows[2]!.dataset.drop).toBeUndefined();
    expect(rows[3]!.dataset.drop).toBe("");
  });

  test("a blocked or missing instruction clears the gap", async () => {
    const { rows } = await setupLayers();
    view.layerDragSourceHeight = 24;
    dropFor(rows[2]!).onDrag({ self: { data: { __instr: { type: "reorder-above" } } } });
    dropFor(rows[2]!).onDrag({
      self: { data: { __instr: { type: "instruction-blocked" } } },
    });
    expect(rows[3]!.style.transform).toBe("");
    expect(view._currentDropTargetRow).toBeNull();

    dropFor(rows[2]!).onDrag({ self: { data: { __instr: { type: "reorder-above" } } } });
    dropFor(rows[2]!).onDrag({ self: { data: {} } });
    expect(rows[3]!.style.transform).toBe("");
  });

  test("drop-target onDrop clears the gap", async () => {
    const { rows } = await setupLayers();
    view.layerDragSourceHeight = 24;
    dropFor(rows[2]!).onDragEnter({ self: { data: { __instr: { type: "reorder-above" } } } });
    dropFor(rows[2]!).onDrop();
    expect(rows[3]!.style.transform).toBe("");
    expect(view._currentDropTargetRow).toBeNull();
  });

  test("clearLayerDropGap restores display hidden by hideDescendantRows", async () => {
    const { container, rows } = await setupLayers();
    // Simulate hideDescendantRows hiding the dragged subtree during a drag.
    rows[1]!.style.display = "none";
    rows[1]!.style.transform = "translateY(24px)";
    dnd.clearLayerDropGap(container);
    // Without the display reset, the keyed reconcile would hand this node (display:none) to
    // Whatever row lands on that key after the post-drop repaint — silently hiding a sibling.
    expect(rows[1]!.style.display).toBe("");
    expect(rows[1]!.style.transform).toBe("");
  });
});

describe("registerLayersDnD — monitor", () => {
  test("onDrop without a target, instruction, or with a blocked one is a no-op", async () => {
    await setupLayers();
    const tab = resetWorkspaceWithTab(makeDoc());
    const before = JSON.stringify(tab.doc.document);
    const [monitor] = monitors;
    monitor!.onDrop({
      location: { current: { dropTargets: [] } },
      source: { data: {}, element: document.createElement("div") },
    });
    monitor!.onDrop({
      location: { current: { dropTargets: [{ data: { path: ["children", 0] } }] } },
      source: {
        data: { path: ["children", 2], type: "tree-node" },
        element: document.createElement("div"),
      },
    });
    monitor!.onDrop({
      location: {
        current: {
          dropTargets: [
            { data: { __instr: { type: "instruction-blocked" }, path: ["children", 0] } },
          ],
        },
      },
      source: {
        data: { path: ["children", 2], type: "tree-node" },
        element: document.createElement("div"),
      },
    });
    expect(JSON.stringify(tab.doc.document)).toBe(before);
  });

  test("onDrop applies the instruction and lands an expanded source closed", async () => {
    const { rows } = await setupLayers();
    const tab = resetWorkspaceWithTab(makeDoc());
    tab.session.selection = [["children", 2]];
    // The moved node lands at children/0/children/1; whatever was open under that key is closed.
    tab.session.ui.outlineOpen["children/0/children/1"] = true;
    monitors[0]!.onDrop({
      location: {
        current: {
          dropTargets: [{ data: { __instr: { type: "make-child" }, path: ["children", 0] } }],
        },
      },
      // Rows[0] carries dndExpanded in its (overridden) dataset
      source: { data: { path: ["children", 2], type: "tree-node" }, element: rows[0] },
    });
    const [section] = elementChildren(tab.doc.document);
    expect(elementChildren(section).map((c) => c.textContent)).toEqual(["title", "second"]);
    expect(tab.session.ui.outlineOpen["children/0/children/1"]).toBeUndefined();
  });

  test("onDrop from a non-expanded source does not touch the open record", async () => {
    const { rows } = await setupLayers();
    const tab = resetWorkspaceWithTab(makeDoc());
    tab.session.selection = [["children", 2]];
    const opened = { ...tab.session.ui.outlineOpen };
    monitors[0]!.onDrop({
      location: {
        current: {
          dropTargets: [{ data: { __instr: { type: "reorder-above" }, path: ["children", 0] } }],
        },
      },
      source: { data: { path: ["children", 2], type: "tree-node" }, element: rows[3] },
    });
    expect(tab.session.ui.outlineOpen).toEqual(opened);
    expect(elementChildren(tab.doc.document)[0]!.textContent).toBe("second");
  });

  test("onDropTargetChange clears the gap only when over a non-tree target", async () => {
    const { rows } = await setupLayers();
    view.layerDragSourceHeight = 24;
    dropFor(rows[2]!).onDrag({ self: { data: { __instr: { type: "reorder-above" } } } });
    // Still over a tree target — gap persists
    monitors[0]!.onDropTargetChange({
      location: {
        current: { dropTargets: [{ data: { __instr: { type: "reorder-above" } } }] },
      },
    });
    expect(rows[3]!.style.transform).toBe("translateY(24px)");
    // No target at all — gap also persists
    monitors[0]!.onDropTargetChange({ location: { current: { dropTargets: [] } } });
    expect(rows[3]!.style.transform).toBe("translateY(24px)");
    // Over a non-tree target (no instruction) — gap clears
    monitors[0]!.onDropTargetChange({
      location: { current: { dropTargets: [{ data: {} }] } },
    });
    expect(rows[3]!.style.transform).toBe("");
  });
});

describe("registerComponentsDnD", () => {
  function componentsDom(tags: string[]) {
    leftPanel.innerHTML = `<div part="components-section">${tags
      .map((t) => `<div data-component-tag="${t}"><div part="element-card-preview"></div></div>`)
      .join("")}</div>`;
  }

  test("no components-section part is a no-op", async () => {
    leftPanel.innerHTML = "";
    dnd.registerComponentsDnD();
    await raf();
    await flush();
    expect(draggables).toHaveLength(0);
  });

  test("rows in every components-section part become drag sources", async () => {
    leftPanel.innerHTML = ["my-card", "my-hero"]
      .map(
        (t) =>
          `<div part="components-section"><div data-component-tag="${t}"><div part="element-card-preview"></div></div></div>`,
      )
      .join("");
    componentRegistry.push({ tagName: "my-card" }, { tagName: "my-hero" });
    dnd.registerComponentsDnD();
    await raf();
    await flush();
    expect(draggables).toHaveLength(2);
  });

  test("registers known components with live previews and prop defaults", async () => {
    componentsDom(["my-card", "ghost-comp"]);
    componentRegistry.push({
      props: [{ name: "title", default: "Hello" }, { name: "count" }],
      tagName: "my-card",
    });
    dnd.registerComponentsDnD();
    await raf();
    await flush();

    // Ghost-comp is not in the registry — skipped
    expect(draggables).toHaveLength(1);
    expect(previewRenders).toBe(1);
    const preview = leftPanel.querySelector(
      '[data-component-tag="my-card"] [part="element-card-preview"]',
    )!;
    // Drawn by the preview realm and shown in the box's own shadow root, never defined here.
    expect(previewRootOf(preview)?.querySelector("my-card")?.textContent).toBe("preview");
    expect(customElements.get("my-card")).toBeUndefined();

    const data = draggables[0]!.getInitialData();
    expect(data.type).toBe("block");
    expect(data.fragment).toEqual({
      $props: { count: "", title: "Hello" },
      tagName: "my-card",
    });
    // Fragment is cloned per call
    expect(draggables[0]!.getInitialData().fragment).not.toBe(data.fragment);
  });

  test("a card whose realm went away before answering stays empty and is asked again", async () => {
    componentsDom(["my-card"]);
    componentRegistry.push({ tagName: "my-card" });
    realmDraws = false;
    try {
      dnd.registerComponentsDnD();
      await raf();
      await flush();
    } finally {
      realmDraws = true;
    }
    expect(previewRenders).toBe(1);
    const preview = leftPanel.querySelector(
      '[data-component-tag="my-card"] [part="element-card-preview"]',
    );
    expect(preview?.shadowRoot ?? null).toBeNull();
    dnd.registerComponentsDnD();
    await raf();
    await flush();
    expect(previewRenders).toBe(2);
    expect((preview ? previewRootOf(preview) : null)?.textContent).toBe("preview");
  });

  test("a card is asked once per registry entry and realm, and again after a save or a replaced realm", async () => {
    componentsDom(["my-card"]);
    const empty = document.createElement("div");
    empty.dataset.componentTag = "";
    leftPanel.querySelector('[part="components-section"]')!.append(empty);
    componentRegistry.push({ tagName: "my-card" });
    const pass = async () => {
      dnd.registerComponentsDnD();
      await raf();
      await flush();
    };
    const shown = () =>
      previewRootOf(
        leftPanel.querySelector('[data-component-tag="my-card"] [part="element-card-preview"]') ??
          document.createElement("div"),
      )?.textContent;
    // While the answer is pending a pass asks nothing more.
    const { promise: gate, resolve: open } = Promise.withResolvers<null>();
    answerGate = gate;
    await pass();
    await pass();
    expect(previewRenders).toBe(1);
    open(null);
    answerGate = null;
    await flush();
    expect(shown()).toBe("preview");
    // Answered: the same entry and realm ask nothing.
    await pass();
    expect(previewRenders).toBe(1);
    // A save replaces the registry entry, which asks again; the old picture stays until it answers.
    answerText = "saved";
    componentRegistry[0] = { tagName: "my-card" };
    await pass();
    expect(previewRenders).toBe(2);
    expect(shown()).toBe("saved");
    // A replaced realm may have drawn a stale definition, so it asks again.
    await previewRealm().ask({ attributes: {}, kind: "package", tag: "x-made" });
    previewRealm().replace();
    answerText = "replaced";
    await pass();
    expect(previewRenders).toBe(3);
    expect(shown()).toBe("replaced");
    answerText = "preview";
    // No props array → empty $props
    expect(draggables.at(-1)!.getInitialData().fragment).toEqual({
      $props: {},
      tagName: "my-card",
    });
  });

  test("an answer a newer ask overtook is dropped", async () => {
    componentsDom(["my-card"]);
    componentRegistry.push({ tagName: "my-card" });
    const { promise: gate, resolve: open } = Promise.withResolvers<null>();
    answerGate = gate;
    answerText = "old";
    dnd.registerComponentsDnD();
    await raf();
    answerGate = null;
    answerText = "new";
    componentRegistry[0] = { tagName: "my-card" };
    dnd.registerComponentsDnD();
    await raf();
    await flush();
    open(null);
    await flush();
    answerText = "preview";
    const preview = leftPanel.querySelector(
      '[data-component-tag="my-card"] [part="element-card-preview"]',
    );
    expect((preview ? previewRootOf(preview) : null)?.textContent).toBe("new");
  });
});

describe("registerElementsDnD", () => {
  /* The container is the Navigator's `[part="content"]` box — `surfaces/navigator-dock.json`'s
     island, which is where every panel's own markup goes. It was `.panel-body`, which is a class
     the converted dock does not emit; the registration is unchanged, and what it looks for is not. */
  test("no content box is a no-op", async () => {
    leftPanel.innerHTML = "";
    dnd.registerElementsDnD();
    await raf();
    await flush();
    expect(draggables).toHaveLength(0);
  });

  test("fills previews (span for unsafe tags) and serves default definitions", async () => {
    leftPanel.innerHTML = `<div part="content">
      <div data-block-tag="p"><div part="element-card-preview"></div></div>
      <div data-block-tag="script"><div part="element-card-preview"></div></div>
      <div data-block-tag="h1"><div part="element-card-preview"><span>keep</span></div></div>
    </div>`;
    dnd.registerElementsDnD();
    await raf();
    await flush();

    expect(draggables).toHaveLength(3);
    const previews = leftPanel.querySelectorAll('[part="element-card-preview"]');
    expect(previews[0]!.firstElementChild?.tagName.toLowerCase()).toBe("p");
    expect(previews[0]!.textContent).toBe("Paragraph"); // The card's own name, from the locale catalog
    expect(previews[1]!.firstElementChild?.tagName.toLowerCase()).toBe("span"); // Unsafe tag
    expect(previews[1]!.textContent).toBe("script"); // No catalog entry: the palette does not offer it, so the tag stands in
    expect(previews[2]!.textContent).toBe("keep"); // Already filled

    const data = draggables[0]!.getInitialData();
    expect(data).toEqual({
      fragment: { tagName: "p", textContent: "Paragraph text" },
      type: "block",
    });
  });
});

describe("applyDropInstruction — uncovered branches", () => {
  test("block reorder-below inserts after the target", () => {
    const tab = resetWorkspaceWithTab(makeDoc());
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "reorder-below" },
      { fragment: { tagName: "hr" }, type: "block" },
      ["children", 1],
    );
    const children = elementChildren(tab.doc.document);
    expect(children.map((c) => c.tagName)).toEqual(["section", "p", "hr", "p"]);
  });

  test("unknown instruction types are no-ops for both source kinds", () => {
    const tab = resetWorkspaceWithTab(makeDoc());
    const before = JSON.stringify(tab.doc.document);
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "mystery" },
      { path: ["children", 1], type: "tree-node" },
      ["children", 2],
    );
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "mystery" },
      { fragment: { tagName: "hr" }, type: "block" },
      ["children", 2],
    );
    expect(JSON.stringify(tab.doc.document)).toBe(before);
  });

  test("npm component drop auto-imports its specifier once", () => {
    const tab = resetWorkspaceWithTab(makeDoc());
    componentRegistry.push({
      modulePath: "button.js",
      package: "@acme/ui",
      source: "npm",
      tagName: "x-button",
    });
    const src = { fragment: { tagName: "x-button" }, type: "block" };
    dnd.applyDropInstruction(activeTab.value, { type: "make-child" }, src, ["children", 0]);
    expect(tab.doc.document.$elements).toEqual(["@acme/ui/button.js"]);
    dnd.applyDropInstruction(activeTab.value, { type: "make-child" }, src, ["children", 0]);
    expect(tab.doc.document.$elements).toEqual(["@acme/ui/button.js"]);
  });

  test("a component drop and its import are one undo step", () => {
    const tab = resetWorkspaceWithTab(makeDoc(), { documentPath: "pages/index.json" });
    componentRegistry.push({ path: "components/card.json", tagName: "my-card" });
    const before = JSON.stringify(tab.doc.document);
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "make-child" },
      { fragment: { tagName: "my-card" }, type: "block" },
      ["children", 0],
    );
    expect(tab.doc.document.$elements).toEqual([{ $ref: "../components/card.json" }]);
    undo(tab);
    expect(JSON.stringify(tab.doc.document)).toBe(before);
    expect(tab.doc.document.$elements).toBeUndefined();
  });

  test("a drop onto a page whose whole-package entry imports the component writes nothing", () => {
    const doc = makeDoc();
    doc.$elements = ["@acme/ui"];
    const tab = resetWorkspaceWithTab(doc);
    componentRegistry.push({
      modulePath: "button.js",
      package: "@acme/ui",
      source: "npm",
      tagName: "x-button",
    });
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "make-child" },
      { fragment: { tagName: "x-button" }, type: "block" },
      ["children", 0],
    );
    expect(tab.doc.document.$elements).toEqual(["@acme/ui"]);
  });

  test("an unknown instruction places and imports no component", () => {
    const tab = resetWorkspaceWithTab(makeDoc());
    componentRegistry.push({ path: "components/card.json", tagName: "my-card" });
    const before = JSON.stringify(tab.doc.document);
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "mystery" },
      { fragment: { tagName: "my-card" }, type: "block" },
      ["children", 2],
    );
    expect(JSON.stringify(tab.doc.document)).toBe(before);
  });

  test("npm component without modulePath imports the bare package", () => {
    const tab = resetWorkspaceWithTab(makeDoc());
    componentRegistry.push({ package: "@acme/ui", source: "npm", tagName: "x-chip" });
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "reorder-above" },
      { fragment: { tagName: "x-chip" }, type: "block" },
      ["children", 1],
    );
    expect(tab.doc.document.$elements).toEqual(["@acme/ui"]);
  });

  test("npm component without a package is left unimported", () => {
    const tab = resetWorkspaceWithTab(makeDoc());
    componentRegistry.push({ source: "npm", tagName: "x-naked" });
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "make-child" },
      { fragment: { tagName: "x-naked" }, type: "block" },
      ["children", 0],
    );
    expect(tab.doc.document.$elements).toBeUndefined();
  });

  test("local component drop imports a relative $ref", () => {
    const tab = resetWorkspaceWithTab(makeDoc(), { documentPath: "pages/index.json" });
    componentRegistry.push({ path: "components/card.json", tagName: "my-card" });
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "make-child" },
      { fragment: { tagName: "my-card" }, type: "block" },
      ["children", 0],
    );
    expect(tab.doc.document.$elements).toEqual([{ $ref: "../components/card.json" }]);
  });

  test("a local component already imported by the same ref is not duplicated", () => {
    const doc = makeDoc();
    // The ref this document would WRITE for that component — the fixture and the resolver agree,
    // Which is the only way this test says anything about deduplication.
    doc.$elements = [{ $ref: "../components/card.json" }];
    const tab = resetWorkspaceWithTab(doc, { documentPath: "pages/index.json" });
    componentRegistry.push({ path: "components/card.json", tagName: "my-card" });
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "make-child" },
      { fragment: { tagName: "my-card" }, type: "block" },
      ["children", 0],
    );
    expect(tab.doc.document.$elements).toEqual([{ $ref: "../components/card.json" }]);
  });

  test("a local component imported under another spelling is not imported again", () => {
    const doc = makeDoc();
    doc.$elements = [{ $ref: "./parts/../../components/card.json" }];
    const tab = resetWorkspaceWithTab(doc, { documentPath: "pages/index.json" });
    componentRegistry.push({ path: "components/card.json", tagName: "my-card" });
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "make-child" },
      { fragment: { tagName: "my-card" }, type: "block" },
      ["children", 0],
    );
    expect(tab.doc.document.$elements).toEqual([{ $ref: "./parts/../../components/card.json" }]);
  });

  test("…but a DIFFERENT file with the same name is a different component", () => {
    /*
     * This asserted the opposite. The drop matched a local component by `ref.endsWith(basename)`,
     * so a page importing `../shared/card.json` counted `./components/card.json` as already
     * imported, skipped the import, and left `<my-card>` resolving to the other card — or to
     * nothing. `files/elements.ts` compares resolved paths, which is the one rule all four writers
     * of this array now share (§9.1.3).
     */
    const doc = makeDoc();
    doc.$elements = [{ $ref: "../shared/card.json" }];
    const tab = resetWorkspaceWithTab(doc, { documentPath: "pages/index.json" });
    componentRegistry.push({ path: "components/card.json", tagName: "my-card" });
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "make-child" },
      { fragment: { tagName: "my-card" }, type: "block" },
      ["children", 0],
    );
    expect(tab.doc.document.$elements).toEqual([
      { $ref: "../shared/card.json" },
      { $ref: "../components/card.json" },
    ]);
  });

  test("local component without a path is not imported", () => {
    const tab = resetWorkspaceWithTab(makeDoc());
    componentRegistry.push({ tagName: "my-pathless" });
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "make-child" },
      { fragment: { tagName: "my-pathless" }, type: "block" },
      ["children", 0],
    );
    expect(tab.doc.document.$elements).toBeUndefined();
  });

  test("plain tags and unknown custom elements skip auto-import", () => {
    const tab = resetWorkspaceWithTab(makeDoc());
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "make-child" },
      { fragment: { tagName: "div" }, type: "block" },
      ["children", 0],
    );
    dnd.applyDropInstruction(
      activeTab.value,
      { type: "make-child" },
      { fragment: { tagName: "not-registered" }, type: "block" },
      ["children", 0],
    );
    expect(tab.doc.document.$elements).toBeUndefined();
  });
});
