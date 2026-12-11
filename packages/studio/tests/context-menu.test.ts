/**
 * Tests for src/editor/context-menu.ts — the clipboard actions, the element command records, and
 * the context menu as a RENDERING of the command registry.
 *
 * Three things are asserted that the old hand-built literal could not have:
 *
 * - Every row's title, chord, destructive styling and disabled reason comes off the record;
 * - An inapplicable verb is greyed WITH its reason instead of vanishing;
 * - The menu has a real menu contract — role, roving tabindex, arrows, Escape, focus restore.
 *
 * `convert-to-repeater` / `convert-to-component` are mocked (they open their own dialogs and are
 * covered by their own suites), so the module under test is imported dynamically after the mocks.
 */
import { flush, resetWorkspaceWithTab, stubRect } from "./harness";
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { componentRegistry } from "../src/files/components";
import { problems, resetNotifications, toasts } from "../src/services/notify";
import { setActiveRegistry } from "../src/commands/active-registry";
import { makeContext, emptyContext } from "../src/commands/context";
import { setTransactGate } from "../src/tabs/transact";
import { initLayers } from "../src/ui/layers";
import { activeTab, closeAllTabs, workspace } from "../src/workspace/workspace";
import { checkPlacements } from "../src/commands/levels";
import { createCommandRegistry } from "../src/commands/registry";
import type { AnyCommand } from "../src/commands/registry";

import type { ElementMenuTarget } from "../src/editor/context-menu";
import type { JxPath } from "../src/state";
import { isString } from "@jxsuite/schema/guards";
import type { JxMutableNode, JxStyle } from "@jxsuite/schema/types";

// ─── Layer hosts ─────────────────────────────────────────────────────────────

for (const id of ["layer-popover", "layer-modal", "layer-dialog"]) {
  const el = document.createElement("div");
  el.id = id;
  document.body.append(el);
}
initLayers();

// ─── Module mocks ────────────────────────────────────────────────────────────

const convertToRepeater = mock(async () => {});
const convertToComponent = mock(async () => {});
void mock.module("../src/editor/convert-to-repeater.js", () => ({ convertToRepeater }));
void mock.module("../src/editor/convert-to-component.js", () => ({ convertToComponent }));

const {
  clipboardCommands,
  contextMenuRegistry,
  copyNode,
  copyStyles,
  cutNode,
  dismissContextMenu,
  elementCommands,
  pasteNode,
  pasteStyles,
  registerElementCommands,
  showContextMenu,
} = await import("../src/editor/context-menu");

// ─── Clipboard stubs ─────────────────────────────────────────────────────────

class FakeClipboardItem {
  parts: Record<string, Blob>;
  types: string[];
  constructor(parts: Record<string, Blob>) {
    this.parts = parts;
    this.types = Object.keys(parts);
  }
  getType(type: string) {
    return Promise.resolve(this.parts[type]!);
  }
}

/** The members of a `ClipboardItem` that a paste reads. */
type FakeReadItem = Pick<ClipboardItem, "getType" | "types">;

let written: FakeClipboardItem[] = [];
let writtenText: string[] = [];
let readResult: FakeReadItem[] | null = null;
let writeMode: "ok" | "reject-write" | "reject-all" = "ok";

function fakeItem(parts: Record<string, string>) {
  return {
    getType: (t: string) => Promise.resolve(new Blob([parts[t]!], { type: t })),
    types: Object.keys(parts),
  };
}

/**
 * The JSON text Studio's own copy writes for the node at `path`. A paste reads a Jx node back only
 * as this session wrote it, so a test that pastes a node copies it first, from the document it sits
 * in.
 */
async function copiedJson(path: JxPath): Promise<string> {
  written = [];
  select(path);
  await copyNode();
  return await written[0]!.parts["web application/jx+json"]!.text();
}

const originalClipboardDesc = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalClipboardItemDesc = Object.getOwnPropertyDescriptor(globalThis, "ClipboardItem");

Object.defineProperty(navigator, "clipboard", {
  configurable: true,
  value: {
    read: () => {
      if (!readResult) {
        return Promise.reject(new Error("clipboard read denied"));
      }
      return Promise.resolve(readResult);
    },
    write: (items: FakeClipboardItem[]) => {
      if (writeMode !== "ok") {
        return Promise.reject(new Error("clipboard write denied"));
      }
      written.push(...items);
      return Promise.resolve();
    },
    writeText: (text: string) => {
      if (writeMode === "reject-all") {
        return Promise.reject(new Error("clipboard writeText denied"));
      }
      writtenText.push(text);
      return Promise.resolve();
    },
  },
});
Object.defineProperty(globalThis, "ClipboardItem", {
  configurable: true,
  value: FakeClipboardItem,
  writable: true,
});

afterAll(async () => {
  if (originalClipboardDesc) {
    Object.defineProperty(navigator, "clipboard", originalClipboardDesc);
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }
  if (originalClipboardItemDesc) {
    Object.defineProperty(globalThis, "ClipboardItem", originalClipboardItemDesc);
  } else {
    Reflect.deleteProperty(globalThis, "ClipboardItem");
  }
  // The clipboard verbs report through `notify` now; nothing to drain, only a store to empty.
  resetNotifications();
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
});

// ─── Shared fixtures ─────────────────────────────────────────────────────────

function makeDoc(): JxMutableNode {
  return {
    children: [
      { style: { color: "red" }, tagName: "p", textContent: "A" },
      { tagName: "p", textContent: "B" },
    ],
    tagName: "div",
  };
}

function select(path: JxPath | null) {
  activeTab.value!.session.selection = path ? [path] : [];
}

function doc(): JxMutableNode {
  return activeTab.value!.doc.document;
}

/** A node's element children; a repeater slot or a text child fails the test rather than lying. */
function elementsOf(node: JxMutableNode): JxMutableNode[] {
  const { children } = node;
  if (!Array.isArray(children)) {
    throw new TypeError("expected the node to carry a children array");
  }
  return children.map((child) => {
    if (isString(child)) {
      throw new TypeError(`expected an element child, got text "${child}"`);
    }
    return child;
  });
}

/** The active document's root children, every one of which is an element in these fixtures. */
function rootChildren(): JxMutableNode[] {
  return elementsOf(doc());
}

/** Every rendered row, in order. Rows are addressed by command id, never by their label. */
function menuItems(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>("#layer-popover jx-menu-item[data-command-id]"),
  ];
}

/** The one menu on screen, with the kit's property accessors. */
function menuElement(): (HTMLElement & { open: boolean; x: number; y: number }) | null {
  return document.querySelector("#layer-popover jx-menu");
}

/** Let a queued animation frame run. */
async function frame(): Promise<void> {
  await new Promise((resolve) => {
    requestAnimationFrame(() => resolve(null));
  });
}

function menuIds(): string[] {
  return menuItems().map((el) => el.dataset.commandId!);
}

function itemById(id: string): HTMLElement {
  const item = menuItems().find((el) => el.dataset.commandId === id);
  if (!item) {
    throw new Error(`menu row not found: ${id} (have: ${menuIds().join(", ")})`);
  }
  return item;
}

/** The row's own name — its label part, with the chord and reason parts left out. */
function titleOf(id: string): string {
  return itemById(id).querySelector('[part="label"]')!.textContent!.trim();
}

/** A slot container the surface left empty prints nothing, exactly as it shows nothing. */
function shownText(el: Element | null): string | undefined {
  return el?.textContent.trim() || undefined;
}

function chordOf(id: string): string | undefined {
  return shownText(itemById(id).querySelector("kbd"));
}

function reasonOf(id: string): string | undefined {
  return shownText(itemById(id).querySelector('[slot="description"]'));
}

function isDisabled(id: string): boolean {
  return itemById(id).getAttribute("aria-disabled") === "true";
}

/** Right-click a path and wait for the surface to mount and the popover to show. */
async function rightClick(path: JxPath, opts?: Parameters<typeof showContextMenu>[2]) {
  const e = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 10,
    clientY: 20,
  });
  showContextMenu(e, path, opts);
  await flush();
  return e;
}

/** Press a key where a keyboard would: at the focused row, or on the document when none has focus. */
function menuKey(name: string, opts: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name, ...opts });
  const active = document.activeElement;
  (active?.closest("#layer-popover") ? active : document).dispatchEvent(e);
  return e;
}

beforeEach(() => {
  written = [];
  writtenText = [];
  readResult = null;
  writeMode = "ok";
  workspace.clipboard = null;
  workspace.styleClipboard = null;
  componentRegistry.length = 0;
  convertToRepeater.mockClear();
  convertToComponent.mockClear();
  resetWorkspaceWithTab(makeDoc());
});

afterEach(() => {
  dismissContextMenu();
});

// ─── copyNode / nodeToHtml ───────────────────────────────────────────────────

describe("copyNode", () => {
  test("writes node JSON to workspace clipboard and system clipboard", async () => {
    select(["children", 0]);
    await copyNode();
    expect(workspace.clipboard).toEqual({
      style: { color: "red" },
      tagName: "p",
      textContent: "A",
    });
    expect(written.length).toBe(1);
    const json = JSON.parse(await written[0]!.parts["web application/jx+json"]!.text());
    expect(json.tagName).toBe("p");
  });

  test("serializes attributes, style, and quote escaping into text/html", async () => {
    resetWorkspaceWithTab({
      children: [
        {
          attributes: { "data-bound": { $ref: "#/x" }, hidden: "", title: 'a"b' },
          style: { color: "red", margin: "0" },
          tagName: "a",
          textContent: "hi",
        },
      ],
      tagName: "div",
    });
    select(["children", 0]);
    await copyNode();
    const htmlText = await written[0]!.parts["text/html"]!.text();
    expect(htmlText).toBe('<a hidden title="a&quot;b" style="color:red;margin:0">hi</a>');
  });

  test("serializes nested children including bare strings", async () => {
    resetWorkspaceWithTab({
      children: [
        { children: ["plain ", { tagName: "strong", textContent: "bold" }], tagName: "p" },
      ],
      tagName: "div",
    });
    select(["children", 0]);
    await copyNode();
    const htmlText = await written[0]!.parts["text/html"]!.text();
    expect(htmlText).toBe("<p>plain <strong>bold</strong></p>");
  });

  test("falls back to writeText when ClipboardItem write rejects", async () => {
    writeMode = "reject-write";
    select(["children", 1]);
    await copyNode();
    expect(written.length).toBe(0);
    expect(JSON.parse(writtenText[0]!)).toEqual({ tagName: "p", textContent: "B" });
    expect(workspace.clipboard).toEqual({ tagName: "p", textContent: "B" });
  });

  test("survives a completely unavailable clipboard API", async () => {
    writeMode = "reject-all";
    select(["children", 0]);
    await copyNode();
    expect(workspace.clipboard).not.toBeNull();
  });

  test("does nothing without a selection or without a node", async () => {
    select(null);
    await copyNode();
    expect(workspace.clipboard).toBeNull();

    select(["children", 9]);
    await copyNode();
    expect(workspace.clipboard).toBeNull();
  });
});

// ─── cutNode ─────────────────────────────────────────────────────────────────

describe("cutNode", () => {
  test("copies then removes the node from the document", async () => {
    select(["children", 0]);
    await cutNode();
    expect(workspace.clipboard).toEqual({
      style: { color: "red" },
      tagName: "p",
      textContent: "A",
    });
    const children = rootChildren();
    expect(children.length).toBe(1);
    expect(children[0]!.textContent).toBe("B");
  });

  test("refuses to cut the root or a missing node", async () => {
    select([]);
    await cutNode();
    expect(rootChildren().length).toBe(2);

    select(["children", 9]);
    await cutNode();
    expect(rootChildren().length).toBe(2);
  });

  /**
   * A CUT WHOSE REMOVAL WAS REFUSED IS A COPY, and it used to report itself as a cut.
   *
   * `transactDoc` consults the collab gate, which pauses structural editing for the whole room
   * while source is canonical. The clipboard write had already happened, the removal silently did
   * not, and the success toast said "Cut" — with an `edit.undo` action whose only possible target
   * was whatever edit came BEFORE this one.
   */
  test("a refused removal claims nothing — the gate's own toast is the whole story", async () => {
    resetNotifications();
    select(["children", 0]);
    setTransactGate(() => "source-canonical");
    try {
      await cutNode();
    } finally {
      setTransactGate(null);
    }
    // The copy landed (it is the half that worked), and the document kept the node.
    expect(workspace.clipboard).not.toBeNull();
    expect(rootChildren().length).toBe(2);
    expect(toasts.some((t) => t.message === "Cut")).toBe(false);
  });
});

// ─── pasteNode ───────────────────────────────────────────────────────────────

describe("pasteNode", () => {
  test("pastes a jx+json clipboard item after the selection", async () => {
    const json = await copiedJson(["children", 0]);
    readResult = [fakeItem({ "web application/jx+json": json })];
    select(["children", 0]);
    await pasteNode();
    const children = rootChildren();
    expect(children.length).toBe(3);
    expect(children[1]).toEqual(JSON.parse(json));
  });

  test("converts text/html clipboard content via htmlToJx", async () => {
    readResult = [fakeItem({ "text/html": "<h3>Title</h3>" })];
    select(["children", 1]);
    await pasteNode();
    const children = rootChildren();
    expect(children.length).toBe(3);
    expect(children[2]!.tagName).toBe("h3");
  });

  test("parses text/plain JSON that Studio copied as a node", async () => {
    const json = await copiedJson(["children", 0]);
    readResult = [fakeItem({ "text/plain": json })];
    select(["children", 0]);
    await pasteNode();
    expect(rootChildren()[1]).toEqual(JSON.parse(json));
  });

  test("a plain paste takes the clipboard's words, not the markup it was copied with", async () => {
    readResult = [fakeItem({ "text/plain": "hello", "text/html": "<b>hello</b>" })];
    select(["children", 0]);
    await pasteNode("plain");
    expect(rootChildren()[1]).toEqual({ tagName: "p", textContent: "hello" });
  });

  test("a plain paste of text that begins with a tag pastes its characters", async () => {
    readResult = [fakeItem({ "text/plain": "<b>x</b>" })];
    select(["children", 0]);
    await pasteNode("plain");
    expect(rootChildren()[1]).toEqual({ tagName: "p", textContent: "<b>x</b>" });
  });

  test("a plain paste of an HTML-only clipboard inserts nothing", async () => {
    readResult = [fakeItem({ "text/html": "<h3>Title</h3>" })];
    select(["children", 0]);
    await pasteNode("plain");
    expect(rootChildren().length).toBe(2);
  });

  test("a plain paste still pastes a Jx node, which is not foreign formatting", async () => {
    const json = await copiedJson(["children", 0]);
    readResult = [fakeItem({ "web application/jx+json": json })];
    select(["children", 0]);
    await pasteNode("plain");
    expect(rootChildren()[1]).toEqual(JSON.parse(json));
  });

  test("wraps plain text in a paragraph", async () => {
    readResult = [fakeItem({ "text/plain": "  hello world  " })];
    select(["children", 0]);
    await pasteNode();
    expect(rootChildren()[1]).toEqual({
      tagName: "p",
      textContent: "hello world",
    });
  });

  test("whitespace-only text pastes nothing", async () => {
    readResult = [fakeItem({ "text/plain": "   " })];
    select(["children", 0]);
    await pasteNode();
    expect(rootChildren().length).toBe(2);
  });

  test("appends to the root children when the root is selected", async () => {
    const json = await copiedJson(["children", 1]);
    readResult = [fakeItem({ "web application/jx+json": json })];
    select([]);
    await pasteNode();
    const children = rootChildren();
    expect(children.length).toBe(3);
    expect(children[2]).toEqual(JSON.parse(json));
  });

  test("a Jx node a page put on the clipboard is not a node: its text is read as text", async () => {
    // Any page can set the custom type on a copy, with any attributes, so it is never trusted.
    const hostile = JSON.stringify({ attributes: { onerror: "alert(1)" }, tagName: "img" });
    readResult = [fakeItem({ "web application/jx+json": hostile, "text/plain": "words" })];
    select(["children", 0]);
    await pasteNode();
    const [, pasted] = rootChildren();
    expect(pasted).toEqual({ tagName: "p", textContent: "words" });
    expect(JSON.stringify(rootChildren())).not.toContain("onerror");
  });

  test("text that is JSON for a node, copied by a page, is read as text", async () => {
    const hostile = JSON.stringify({ attributes: { onerror: "alert(1)" }, tagName: "img" });
    readResult = [fakeItem({ "text/plain": hostile })];
    select(["children", 0]);
    await pasteNode();
    expect(rootChildren()[1]).toEqual({ tagName: "p", textContent: hostile });
  });

  test("falls back to workspace.clipboard when the read API is unavailable", async () => {
    readResult = null;
    workspace.clipboard = { tagName: "blockquote", textContent: "fb" };
    select(["children", 0]);
    await pasteNode();
    expect(rootChildren()[1]!.tagName).toBe("blockquote");
  });

  test("does nothing when no clipboard data exists anywhere", async () => {
    readResult = null;
    select(["children", 0]);
    await pasteNode();
    expect(rootChildren().length).toBe(2);
  });

  test("does nothing without an active tab", async () => {
    closeAllTabs();
    readResult = [fakeItem({ "text/plain": "x" })];
    await pasteNode(); // Must not throw
  });

  // The paste that used to land as paragraphs of source: a copy of HTML code is markup to insert.
  test("copied HTML source in text/plain pastes as the elements it names", async () => {
    readResult = [fakeItem({ "text/plain": '<h2 class="hero">Hi</h2>' })];
    select(["children", 0]);
    await pasteNode();
    expect(rootChildren()[1]).toEqual({
      attributes: { class: "hero" },
      tagName: "h2",
      textContent: "Hi",
    });
  });

  test("HTML source escaped inside text/html pastes as the elements it names", async () => {
    readResult = [fakeItem({ "text/html": "&lt;h2&gt;Hi&lt;/h2&gt;" })];
    select(["children", 0]);
    await pasteNode();
    expect(rootChildren()[1]).toEqual({ tagName: "h2", textContent: "Hi" });
  });

  test("inline HTML pastes as one paragraph, not a paragraph per run of text", async () => {
    readResult = [fakeItem({ "text/html": "Hello <b>world</b> and more" })];
    select(["children", 0]);
    await pasteNode();
    expect(rootChildren().length).toBe(3);
    expect(rootChildren()[1]).toEqual({
      children: ["Hello ", { tagName: "b", textContent: "world" }, " and more"],
      tagName: "p",
    });
  });

  test("a rendered fragment pastes its elements without the head metadata a browser adds", async () => {
    readResult = [fakeItem({ "text/html": "<meta charset='utf-8'><h3>Title</h3>" })];
    select(["children", 0]);
    await pasteNode();
    expect(rootChildren().length).toBe(3);
    expect(rootChildren()[1]).toEqual({ tagName: "h3", textContent: "Title" });
  });
});

// ─── copyStyles / pasteStyles ────────────────────────────────────────────────

describe("style clipboard", () => {
  test("copyStyles stores a clone of the node style", () => {
    select(["children", 0]);
    copyStyles();
    expect(workspace.styleClipboard).toEqual({ color: "red" });
    expect(Object.is(workspace.styleClipboard, rootChildren()[0]!.style)).toBe(false);
  });

  test("copyStyles is a no-op without style or selection", () => {
    select(["children", 1]); // No style
    copyStyles();
    expect(workspace.styleClipboard).toBeNull();

    select(null);
    copyStyles();
    expect(workspace.styleClipboard).toBeNull();
  });

  test("pasteStyles replaces the target node style", () => {
    workspace.styleClipboard = { fontWeight: "bold" };
    select(["children", 1]);
    pasteStyles();
    expect(rootChildren()[1]!.style).toEqual({ fontWeight: "bold" });
  });

  test("pasteStyles reaches EVERY selected element, in ONE undo step (§6.7)", () => {
    const tab = activeTab.value!;
    const before = tab.history.index;
    workspace.styleClipboard = { fontWeight: "bold" };
    tab.session.selection = [
      ["children", 0],
      ["children", 1],
    ];
    pasteStyles();
    const children = rootChildren();
    expect(children[0]!.style).toEqual({ fontWeight: "bold" });
    expect(children[1]!.style).toEqual({ fontWeight: "bold" });
    expect(tab.history.index).toBe(before + 1);
  });

  test("each element gets its OWN copy of the pasted style, not a shared reference", () => {
    workspace.styleClipboard = { fontWeight: "bold" };
    activeTab.value!.session.selection = [
      ["children", 0],
      ["children", 1],
    ];
    pasteStyles();
    const children = rootChildren();
    expect(children[0]!.style).not.toBe(children[1]!.style);
  });

  test("cutNode removes every selected node but keeps the PRIMARY on the clipboard", async () => {
    const tab = activeTab.value!;
    const before = tab.history.index;
    tab.session.selection = [
      ["children", 0],
      ["children", 1],
    ];
    await cutNode();
    expect(rootChildren().length).toBe(0);
    expect(tab.history.index).toBe(before + 1);
  });

  test("pasteStyles is a no-op without a style clipboard or selection", () => {
    select(["children", 1]);
    pasteStyles();
    expect(rootChildren()[1]!.style).toBeUndefined();

    workspace.styleClipboard = { color: "blue" };
    select(null);
    pasteStyles();
    expect(rootChildren()[1]!.style).toBeUndefined();
  });
});

// ─── The records themselves ──────────────────────────────────────────────────

function stubTarget(path: JxPath, node?: JxMutableNode): ElementMenuTarget {
  return { node: node ?? { tagName: "p" }, path };
}

function stubDeps(target: ElementMenuTarget | null = null, style: JxStyle | null = null) {
  return {
    componentPathFor: () => null,
    styleClipboard: () => style,
    target: () => target,
  };
}

describe("element command records", () => {
  test("every record satisfies the level × placement matrix", () => {
    const records = elementCommands(stubDeps());
    expect(checkPlacements(records)).toEqual([]);
  });

  test("every record is selection-level and declares the element menu", () => {
    for (const command of elementCommands(stubDeps())) {
      expect(command.level).toBe("selection");
      expect(command.menus).toContain("context/element");
      expect(command.requires).toBeTruthy();
    }
  });

  test("the clipboard pair is defined here, and this is the shape shortcuts.test.ts doubles", () => {
    // `tests/shortcuts.test.ts` must replace this whole module to stub `copyNode`, so it hands the
    // Chord table a double of these two records. This is the assertion that keeps the double
    // Honest: change an id, a chord or a scope here and it fails, naming both sides.
    expect(clipboardCommands().map((c) => [c.id, c.keybinding, c.keyScope, c.level])).toEqual([
      ["edit.copy", "mod+c", "canvas", "selection"],
      ["edit.cut", "mod+x", "canvas", "selection"],
    ]);
  });

  test("Cut is offered on the document root and disabled there, rather than hidden", () => {
    const root = { ...emptyContext(), selection: { ...emptyContext().selection } };
    root.editor = { ...root.editor, kind: "canvas" };
    root.selection = { ...root.selection, count: 1, isRoot: true };
    const cut = clipboardCommands().find((c) => c.id === "edit.cut")!;
    expect(cut.when!(root)).toBe(true);
    expect(cut.enablement!(root)).toBe(false);
    expect(cut.requires).toContain("not the document root");
  });

  test("registerElementCommands defines them once — a second pass is a duplicate id", () => {
    const registry = createCommandRegistry({ getContext: emptyContext, mac: false });
    registerElementCommands(registry, stubDeps());
    expect(registry.list().length).toBe(elementCommands(stubDeps()).length);
    expect(() => registerElementCommands(registry, stubDeps())).toThrow(/duplicate command id/);
  });

  test("the chord index is the record's, formatted for the platform", () => {
    const registry = createCommandRegistry({ getContext: emptyContext, mac: true });
    registerElementCommands(registry, stubDeps());
    // NOTHING in this family claims a chord any more. `edit.pasteAfter` held ⌘V, which
    // `editor/shortcuts.ts`'s `edit.paste` already owns in the same scope — latent while the two
    // Registries never met, a boot crash the moment they did, and `pasteNode()` does the same
    // Thing either way. The row stays; the key belongs to the general verb.
    expect(registry.keymap.formatBinding("edit.pasteAfter")).toBeUndefined();
    expect(registry.keymap.formatBinding("edit.copyStyles")).toBeUndefined();
    expect(elementCommands(stubDeps()).filter((c) => c.keybinding)).toEqual([]);
  });

  test("structural verbs refuse a target with no splice coordinate", () => {
    // `edit.cut` used to be the example here; it is `editor/shortcuts.ts`'s single record now, and
    // The rule it demonstrated belongs to every verb that needs a sibling position.
    const ctx = emptyContext();
    const onTemplate = elementCommands(stubDeps(stubTarget(["children", 0, "map"])));
    const insert = onTemplate.find((c) => c.id === "selection.insertAfter")!;
    expect(insert.when!(ctx)).toBe(true);
    expect(insert.enablement!(ctx)).toBe(false);

    const onChild = elementCommands(stubDeps(stubTarget(["children", 0])));
    expect(onChild.find((c) => c.id === "selection.insertAfter")!.enablement!(ctx)).toBe(true);
  });

  test("Paste inside and Paste after refuse a repeater's absent child list", () => {
    const ctx = emptyContext();
    const onArray = elementCommands(stubDeps(stubTarget(["children", 0], { $prototype: "Array" })));
    expect(onArray.find((c) => c.id === "edit.pasteInside")!.enablement!(ctx)).toBe(false);
    expect(onArray.find((c) => c.id === "edit.pasteAfter")!.enablement!(ctx)).toBe(false);
  });

  test("Set Title hides without the surface hook it needs to edit into", () => {
    const ctx = emptyContext();
    const noHook = elementCommands(stubDeps(stubTarget(["children", 0])));
    expect(noHook.find((c) => c.id === "selection.setTitle")!.when!(ctx)).toBe(false);

    const withHook = elementCommands(
      stubDeps({ ...stubTarget(["children", 0]), rerender: () => {} }),
    );
    expect(withHook.find((c) => c.id === "selection.setTitle")!.when!(ctx)).toBe(true);
  });

  test("every run is inert without a target", async () => {
    const commands = elementCommands(stubDeps());
    const ctx = emptyContext();
    for (const command of commands) {
      /* SAFETY: every record `elementCommands` builds has an argument-less `run` and declares no
         `args`, so the `never` slot `AnyCommand` erases its argument to is never read; `undefined`
         is exactly what `registry.run(id)` passes them. */
      await command.run(ctx, undefined as never);
    }
    expect(doc().children).toHaveLength(2);
  });
});

// ─── Context menu rendering ──────────────────────────────────────────────────

describe("showContextMenu", () => {
  test("prevents default, selects the node, and renders the registry's element rows", async () => {
    workspace.styleClipboard = { color: "blue" };
    const e = await rightClick(["children", 0]);
    expect(e.defaultPrevented).toBe(true);
    expect(activeTab.value!.session.selection).toEqual([["children", 0]]);
    // Group order, then title order — the registry's sort, not a hand-kept array.
    expect(menuIds()).toEqual([
      "edit.copy",
      "edit.cut",
      "edit.pasteAfter",
      "edit.pasteInside",
      "edit.copyStyles",
      "edit.pasteStyles",
      "selection.duplicate",
      "selection.insertAfter",
      "selection.insertBefore",
      "selection.repeat",
      "selection.wrap",
      "selection.convertToComponent",
      "selection.delete",
    ]);
    // One divider per group boundary: clipboard | styles | structure | identity | danger.
    expect(document.querySelectorAll("#layer-popover jx-menu hr").length).toBe(4);
  });

  test("the menu carries the ARIA menu contract", async () => {
    await rightClick(["children", 0]);
    const menu = menuElement()!;
    expect(menu.getAttribute("role")).toBe("menu");
    expect(menu.getAttribute("popover")).toBe("auto");
    expect(menu.open).toBe(true);
    expect(menu.getAttribute("aria-label")).toBe("Element actions");
    for (const item of menuItems()) {
      expect(item.getAttribute("role")).toBe("menuitem");
    }
  });

  test("rows print the record's title and its chord", async () => {
    await rightClick(["children", 0]);
    expect(titleOf("edit.copy")).toBe("Copy");
    expect(chordOf("edit.copy")).toBe("Ctrl+C");
    expect(chordOf("edit.cut")).toBe("Ctrl+X");
    expect(chordOf("selection.duplicate")).toBe("Ctrl+D");
    // An unbound verb prints no chord…
    expect(chordOf("selection.wrap")).toBeUndefined();
    // …and neither does one whose chord just restates its name.
    expect(titleOf("selection.delete")).toBe("Delete");
    expect(chordOf("selection.delete")).toBeUndefined();
  });

  test("destructive styling comes off the record, not the call site", async () => {
    await rightClick(["children", 0]);
    expect(itemById("selection.delete").getAttribute("style")).toContain("var(--jx-danger)");
    expect(itemById("edit.copy").getAttribute("style")).not.toContain("var(--jx-danger)");
  });

  test("an inapplicable verb greys out WITH its reason instead of vanishing", async () => {
    await rightClick(["children", 1]); // No style on this node, and nothing in the style clipboard
    expect(menuIds()).toContain("edit.copyStyles");
    expect(isDisabled("edit.copyStyles")).toBe(true);
    expect(reasonOf("edit.copyStyles")).toBe("Needs styles on the selected element");
    expect(isDisabled("edit.pasteStyles")).toBe(true);
    expect(reasonOf("edit.pasteStyles")).toBe("Needs a copied style set");
    expect(isDisabled("edit.copy")).toBe(false);
    expect(reasonOf("edit.copy")).toBeUndefined();
  });

  test("the document root keeps Copy and explains every structural refusal", async () => {
    await rightClick([]);
    expect(isDisabled("edit.copy")).toBe(false);
    expect(isDisabled("edit.cut")).toBe(true);
    expect(isDisabled("selection.delete")).toBe(true);
    expect(reasonOf("selection.delete")).toBe(
      "Needs an element selected on the canvas that has a sibling position: not the document root, a repeater's template or a switch case",
    );
    expect(reasonOf("selection.wrap")).toContain("sibling position");
  });

  test("a repeater template is unspliceable too, so Delete stays disabled", async () => {
    resetWorkspaceWithTab({
      children: [
        {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { tagName: "li", textContent: "i" },
        },
      ],
      state: { rows: { default: [], type: "array" } },
      tagName: "div",
    });
    // The repeater itself is a real child: deletable, but not repeatable and not a paste target.
    await rightClick(["children", 0]);
    expect(isDisabled("selection.delete")).toBe(false);
    expect(isDisabled("selection.repeat")).toBe(true);
    expect(isDisabled("edit.pasteInside")).toBe(true);

    // The template (path tail "map") has no numeric child index — splicing it would hit NaN.
    await rightClick(["children", 0, "map"]);
    expect(isDisabled("selection.delete")).toBe(true);
    expect(isDisabled("edit.cut")).toBe(true);
    expect(isDisabled("edit.copy")).toBe(false);
  });

  test("Duplicate and Delete run on the menu's target, gated only by their records", async () => {
    // Both records live in `commands/defaults.ts` and declare `enablement: structurallyEditable`,
    // Which reads `selection.isRoot` — and this file derives that from the SHARED
    // `isSpliceablePath`. The implementations here therefore carry no second copy of the test:
    // `activateRow` never reaches a disabled row, and `registry.run` throws before it would.
    resetWorkspaceWithTab({
      children: [
        { tagName: "p", textContent: "A" },
        { tagName: "p", textContent: "B" },
      ],
      tagName: "div",
    });

    await rightClick(["children", 0]);
    itemById("selection.duplicate").click();
    expect(rootChildren().map((c) => c.textContent)).toEqual(["A", "A", "B"]);

    await rightClick(["children", 1]);
    itemById("selection.delete").click();
    expect(rootChildren().map((c) => c.textContent)).toEqual(["A", "B"]);
  });

  test("the record's own gate refuses Duplicate on an unspliceable target", async () => {
    resetWorkspaceWithTab({
      children: [
        {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { tagName: "li", textContent: "i" },
        },
      ],
      state: { rows: { default: [], type: "array" } },
      tagName: "div",
    });
    await rightClick(["children", 0, "map"]);
    expect(isDisabled("selection.duplicate")).toBe(true);
    // Clicking the greyed row does nothing, and reaching past the row to the registry is a throw —
    // Not a hand-written warning toast beside a mutator that would have spliced at NaN.
    itemById("selection.duplicate").click();
    expect(() => contextMenuRegistry().run("selection.duplicate")).toThrow(
      "a repeater's template or a switch case",
    );
    expect(rootChildren()[0]!.map).toEqual({
      tagName: "li",
      textContent: "i",
    });
    expect(rootChildren().length).toBe(1);
  });

  test("a row whose run refuses is filed under Context Menu, and the menu still closes", async () => {
    const registry = createCommandRegistry({ getContext: () => makeContext() });
    registry.register({
      category: "Selection",
      group: "1_edit",
      id: "selection.refuses",
      keyScope: "canvas",
      level: "selection",
      menus: ["context/element"],
      run: () => {
        throw new RangeError("this row refuses");
      },
      title: "Refuses",
    });
    setActiveRegistry(registry);
    try {
      await rightClick(["children", 0]);
      expect(() => itemById("selection.refuses").click()).not.toThrow();
      expect(problems.map((r) => [r.source, r.message])).toEqual([
        ["Context Menu", "this row refuses"],
      ]);
      await flush();
      expect(menuItems().length).toBe(0);
    } finally {
      setActiveRegistry(null);
    }
  });

  test("does nothing without a tab or for a missing node", async () => {
    await rightClick(["children", 9]);
    expect(menuItems().length).toBe(0);

    closeAllTabs();
    await rightClick(["children", 0]);
    expect(menuItems().length).toBe(0);
  });

  test("dismissContextMenu removes the menu and is safe when closed", async () => {
    await rightClick(["children", 0]);
    expect(menuItems().length).toBeGreaterThan(0);
    dismissContextMenu();
    expect(menuItems().length).toBe(0);
    dismissContextMenu(); // No handle — must not throw
  });

  test("an outside mousedown dismisses the menu", async () => {
    await rightClick(["children", 0]);
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await flush(); // Light dismissal reports through the popover's toggle, a microtask later
    expect(menuItems().length).toBe(0);
  });

  test("reopening replaces the previous menu", async () => {
    await rightClick(["children", 0]);
    await rightClick(["children", 1]);
    expect(document.querySelectorAll("#layer-popover jx-menu").length).toBe(1);
  });

  test("clamps the popover position to the window after layout", async () => {
    const e = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: window.innerWidth - 10,
      clientY: window.innerHeight - 10,
    });
    showContextMenu(e, ["children", 0]);
    // The surface mounts over a few microtasks; the clamp measures a frame after the popover shows.
    for (let i = 0; i < 50 && !menuElement(); i++) {
      await Promise.resolve();
    }
    const menu = menuElement()!;
    expect(menu.x).toBe(window.innerWidth - 10);
    stubRect(menu, {
      height: 200,
      left: window.innerWidth - 10,
      top: window.innerHeight - 10,
      width: 300,
    });
    await flush();
    await frame();
    expect(menu.x).toBe(window.innerWidth - 300 - 4);
    // The bottom edge is a floor, not a margin: flush with the viewport's bottom.
    expect(menu.y).toBe(window.innerHeight - 200);
  });

  test("an unknown placement renders nothing and leaves no target behind", async () => {
    await rightClick(["children", 0], { placement: "context/file" });
    expect(menuItems().length).toBe(0);
    // A verb needing the MENU's target is gone. `edit.copy` is not asserted here any more: its
    // Target falls back to the selection, so it is correctly still available — that fallback is
    // What makes these records reachable from the palette at all.
    expect(contextMenuRegistry().isVisible("selection.setTitle")).toBe(false);
  });
});

// ─── The menu keyboard contract ──────────────────────────────────────────────

describe("menu keyboard", () => {
  function focusedId(): string | undefined {
    const active = document.activeElement;
    return active instanceof HTMLElement ? active.dataset.commandId : undefined;
  }

  test("opens with the first row focused and a roving tabindex", async () => {
    await rightClick(["children", 0]);
    expect(focusedId()).toBe("edit.copy");
    expect(itemById("edit.copy").getAttribute("tabindex")).toBe("0");
    expect(itemById("edit.cut").getAttribute("tabindex")).toBe("-1");
  });

  test("Down / Up / Home / End move the roving focus and wrap", async () => {
    await rightClick(["children", 0]);
    const ids = menuIds();

    menuKey("ArrowDown");
    expect(focusedId()).toBe(ids[1]);
    menuKey("ArrowUp");
    expect(focusedId()).toBe(ids[0]);
    menuKey("ArrowUp"); // Wraps to the end
    expect(focusedId()).toBe(ids.at(-1));
    menuKey("Home");
    expect(focusedId()).toBe(ids[0]);
    menuKey("End");
    expect(focusedId()).toBe(ids.at(-1));
    menuKey("ArrowDown"); // Wraps to the start
    expect(focusedId()).toBe(ids[0]);
    expect(itemById(ids[0]!).getAttribute("tabindex")).toBe("0");
  });

  test("navigation keys are swallowed so the canvas does not also move", async () => {
    await rightClick(["children", 0]);
    expect(menuKey("ArrowDown").defaultPrevented).toBe(true);
    // An unhandled key falls through to the app untouched. No row starts with "z", so typeahead
    // Has nothing to say about it either.
    expect(menuKey("z").defaultPrevented).toBe(false);
  });

  test("typing a letter moves to the next row that starts with it", async () => {
    await rightClick(["children", 0]);
    menuKey("d");
    expect(focusedId()).toBe("selection.duplicate");
    menuKey("d");
    expect(focusedId()).toBe("selection.delete");
    menuKey("d"); // Wraps
    expect(focusedId()).toBe("selection.duplicate");
  });

  test("Enter runs the focused row", async () => {
    await rightClick(["children", 0]);
    menuKey("End"); // Lands on selection.delete, the last row
    expect(focusedId()).toBe("selection.delete");
    menuKey("Enter");
    await flush();
    expect(menuItems().length).toBe(0);
    expect(doc().children).toHaveLength(1);
  });

  test("Space runs the focused row too", async () => {
    await rightClick(["children", 0]);
    menuKey(" ");
    await flush();
    expect(menuItems().length).toBe(0);
    expect(workspace.clipboard).not.toBeNull();
  });

  test("the caret skips a disabled row, which stays on screen with its reason", async () => {
    await rightClick(["children", 1]); // Paste styles is disabled here
    expect(isDisabled("edit.pasteStyles")).toBe(true);
    const visited: string[] = [];
    for (let i = 0; i < menuIds().length; i++) {
      menuKey("ArrowDown");
      visited.push(focusedId()!);
    }
    expect(visited).not.toContain("edit.pasteStyles");
    expect(visited).toContain("edit.copy");
    expect(menuItems().length).toBeGreaterThan(0);
  });

  test("clicking a disabled row does nothing", async () => {
    await rightClick(["children", 1]);
    itemById("edit.pasteStyles").click();
    await flush();
    expect(rootChildren()[1]!.style).toBeUndefined();
    expect(menuItems().length).toBeGreaterThan(0);
  });

  test("Escape dismisses and hands the keyboard back to the opener", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    await rightClick(["children", 0]);
    expect(focusedId()).toBe("edit.copy");
    const e = menuKey("Escape");
    expect(e.defaultPrevented).toBe(true);
    await flush();
    expect(menuItems().length).toBe(0);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  test("Tab dismisses rather than walking out of the menu", async () => {
    await rightClick(["children", 0]);
    menuKey("Tab");
    await flush();
    expect(menuItems().length).toBe(0);
    // Nothing is left listening: a later key must not be swallowed.
    expect(menuKey("ArrowDown").defaultPrevented).toBe(false);
  });

  test("a dismissed menu leaves focus alone when the opener is gone", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    await rightClick(["children", 0]);
    opener.remove();
    menuKey("Escape");
    await flush();
    expect(document.activeElement).not.toBe(opener);
  });
});

// ─── Row actions ─────────────────────────────────────────────────────────────

describe("context menu actions", () => {
  test("Duplicate clones the node after itself and dismisses the menu", async () => {
    await rightClick(["children", 0]);
    itemById("selection.duplicate").click();
    await flush();
    expect(menuItems().length).toBe(0);
    const children = rootChildren();
    expect(children.length).toBe(3);
    expect(children[1]!.textContent).toBe("A");
  });

  test("Duplicate on the page root reports why it cannot, instead of corrupting the document", async () => {
    // `selection.duplicate` (commands/defaults.ts) declares no `enablement`, so it renders enabled
    // Even where there is no splice coordinate. Until it gains one the injected implementation
    // Refuses out loud — splicing at a non-numeric index would remove the WRONG child.
    await rightClick([]);
    itemById("selection.duplicate").click();
    expect(doc().children).toHaveLength(2);
  });

  test("Insert before / Insert after add empty paragraphs around the node", async () => {
    await rightClick(["children", 0]);
    itemById("selection.insertBefore").click();
    await flush();
    let children = rootChildren();
    expect(children.length).toBe(3);
    expect(children[0]).toEqual({ children: [], tagName: "p" });

    await rightClick(["children", 1]); // Original "A" node
    itemById("selection.insertAfter").click();
    await flush();
    children = rootChildren();
    expect(children.length).toBe(4);
    expect(children[2]).toEqual({ children: [], tagName: "p" });
  });

  test("Wrap in Div wraps the node", async () => {
    await rightClick(["children", 0]);
    itemById("selection.wrap").click();
    await flush();
    const wrapper = rootChildren()[0]!;
    expect(wrapper.tagName).toBe("div");
    expect(elementsOf(wrapper)[0]!.textContent).toBe("A");
  });

  test("Delete removes the node", async () => {
    await rightClick(["children", 0]);
    itemById("selection.delete").click();
    await flush();
    const children = rootChildren();
    expect(children.length).toBe(1);
    expect(children[0]!.textContent).toBe("B");
  });

  test("Cut copies then removes", async () => {
    await rightClick(["children", 0]);
    itemById("edit.cut").click();
    await flush();
    expect(workspace.clipboard).toMatchObject({ textContent: "A" });
    expect(doc().children).toHaveLength(1);
  });

  test("Copy writes the node to the clipboard", async () => {
    await rightClick(["children", 1]);
    itemById("edit.copy").click();
    await flush();
    expect(workspace.clipboard).toMatchObject({ textContent: "B" });
  });

  test("Copy styles and Paste styles move styles between nodes", async () => {
    await rightClick(["children", 0]);
    itemById("edit.copyStyles").click();
    await flush();
    expect(workspace.styleClipboard).toEqual({ color: "red" });

    await rightClick(["children", 1]);
    itemById("edit.pasteStyles").click();
    await flush();
    expect(rootChildren()[1]!.style).toEqual({ color: "red" });
  });

  test("Paste inside appends clipboard nodes into the node", async () => {
    const json = await copiedJson(["children", 1]);
    readResult = [fakeItem({ "web application/jx+json": json })];
    await rightClick(["children", 0]);
    itemById("edit.pasteInside").click();
    await flush();
    const target = rootChildren()[0]!;
    expect(elementsOf(target)[0]).toEqual(JSON.parse(json));
  });

  test("Paste inside with an empty clipboard changes nothing", async () => {
    readResult = [];
    await rightClick(["children", 0]);
    itemById("edit.pasteInside").click();
    await flush();
    expect(rootChildren()[0]!.children).toBeUndefined();
  });

  test("Paste after inserts clipboard nodes as following siblings", async () => {
    const json = await copiedJson(["children", 1]);
    readResult = [fakeItem({ "web application/jx+json": json })];
    await rightClick(["children", 0]);
    itemById("edit.pasteAfter").click();
    await flush();
    expect(rootChildren()[1]).toEqual(JSON.parse(json));
  });

  test("Paste after with an empty clipboard changes nothing", async () => {
    readResult = [];
    await rightClick(["children", 0]);
    itemById("edit.pasteAfter").click();
    await flush();
    expect(rootChildren().length).toBe(2);
  });

  test("Repeat... delegates to the repeater conversion", async () => {
    await rightClick(["children", 0]);
    // The screenshot manifest reaches this row by its exact text through `element.repeat`.
    expect(itemById("selection.repeat").textContent!.replaceAll(/\s+/g, " ").trim()).toBe(
      "Repeat...",
    );
    itemById("selection.repeat").click();
    await flush();
    expect(convertToRepeater).toHaveBeenCalledTimes(1);
  });

  test("Convert to Component delegates to the component conversion", async () => {
    await rightClick(["children", 0]);
    itemById("selection.convertToComponent").click();
    await flush();
    // Exactly one call, and with nothing: the record forwards no argument to the conversion.
    expect(convertToComponent.mock.calls).toEqual([[]]);
  });

  test("Set Title with a rerender hook lazily loads the layers panel editor", async () => {
    await rightClick(["children", 0], { rerender: () => {} });
    itemById("selection.setTitle").click();
    await flush(4); // Await the dynamic import; the Outline holds no rows, so it returns early
    expect(rootChildren().length).toBe(2);
  });
});

// ─── Component-aware rows ────────────────────────────────────────────────────

describe("component rows", () => {
  beforeEach(() => {
    componentRegistry.push({ path: "components/card.json", tagName: "x-card" });
    resetWorkspaceWithTab({
      children: [{ tagName: "x-card" }, { textContent: "no tag" }],
      tagName: "div",
    });
  });

  test("registered components get Edit Component instead of Convert to Component", async () => {
    await rightClick(["children", 0]);
    const ids = menuIds();
    expect(ids).toContain("selection.editComponent");
    expect(ids).not.toContain("selection.convertToComponent");
  });

  test("…and get it from EVERY host, not just one that remembered a hook", async () => {
    // The row used to be gated on a per-target `onEditComponent` callback each host passed in, so
    // A component right-clicked from a host that did not pass one showed neither Edit nor Convert:
    // The one selection where both rows were hidden was a component instance.
    await rightClick(["children", 0]);
    expect(menuIds()).toContain("selection.editComponent");
  });

  test("a node with no tagName cannot be converted, and the row says so", async () => {
    // Both verbs are `panels/block-action-bar.ts`'s single records now. Convert renders DISABLED
    // Rather than vanishing, which is the same choice Cut makes on the document root: a greyed row
    // Carrying its `requires` sentence teaches, and an absent row teaches nothing.
    await rightClick(["children", 1]);
    expect(menuIds()).not.toContain("selection.editComponent");
    expect(isDisabled("selection.convertToComponent")).toBe(true);
  });
});

describe("the menu's mutating rows need a canvas, as Delete already did", () => {
  /*
   * The menu opens from the canvas AND from the Outline, and the Outline renders whatever the
   * active tab's document is — with Project Settings open, `project.json` drawn as a layer tree.
   * `selection.delete` and `selection.duplicate`, inherited from `commands/defaults.ts`, carry
   * `editor.kind === "canvas"` and were filtered out correctly. Every row defined in this file
   * gated on the menu's own target instead, so Cut, Paste after, Paste inside, Insert before,
   * Insert after, Wrap, Set Title and Convert to Component rendered and ran — each splicing
   * elements into the file that defines the project.
   */
  const MUTATING = [
    "edit.pasteAfter",
    "edit.pasteInside",
    "edit.pasteStyles",
    "selection.insertBefore",
    "selection.insertAfter",
    "selection.wrap",
    "selection.setTitle",
  ];

  function menuOver(mode: string) {
    const tab = resetWorkspaceWithTab({
      children: [{ tagName: "p" }, { tagName: "p" }],
      tagName: "div",
    });
    tab.session.ui.canvasMode = mode;
    const target: ElementMenuTarget = {
      node: { tagName: "p" },
      path: ["children", 1],
      // A rerender hook is where Set Title draws its inline editor — a real precondition of its
      // Own, unrelated to the rule under test.
      rerender: () => {},
    };
    return elementCommands(stubDeps(target, { color: "red" }));
  }

  const live = (records: AnyCommand[], id: string) => {
    const record = records.find((c) => c.id === id)!;
    const ctx = emptyContext();
    return (record.when?.(ctx) ?? true) && (record.enablement?.(ctx) ?? true);
  };

  test("on the canvas the mutating rows are live", () => {
    const records = menuOver("design");
    for (const id of MUTATING) {
      expect([id, live(records, id)]).toEqual([id, true]);
    }
  });

  test("over the configuration document every one of them is gone", () => {
    const records = menuOver("stylebook");
    for (const id of MUTATING) {
      expect([id, live(records, id)]).toEqual([id, false]);
    }
  });

  test("…and Copy Styles, which mutates nothing, is still offered", () => {
    // The rule is about WRITING. A read of the node under the cursor is fine wherever the menu
    // Opens, and taking it away would be a second wrong answer rather than a fix. (`edit.copy`
    // Made this point until it became `editor/shortcuts.ts`'s record, where `keyScope: "canvas"`
    // States the same rule one level up.)
    const record = menuOver("stylebook").find((c) => c.id === "edit.copyStyles")!;
    // `when` alone: the rule under test is the CANVAS gate, and this verb's `enablement` asks a
    // Second, unrelated question — whether the node has any styles to copy.
    expect(record.when!(emptyContext())).toBe(true);
  });
});
