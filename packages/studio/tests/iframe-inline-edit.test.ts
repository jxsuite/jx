/**
 * In-iframe inline editing — runs the contenteditable session inside the canvas iframe and posts
 * the serializable results to the parent. Verifies the dblclick trigger, editStart/editCommit
 * posting, `enterEdit` re-entry, the non-editable guard, and teardown.
 */
import "./with-dom.js";
import { afterEach, describe, expect, test } from "bun:test";
import { startIframeInlineEdit } from "../src/canvas/iframe-inline-edit";
import { startIframeSlashBridge } from "../src/canvas/iframe-slash";
import {
  commitActiveBlock,
  isEditing,
  openSlashMenu,
  setSlashController,
  stopEditing,
} from "../src/editor/inline-edit";
import { caretInto, selectAcross } from "./harness";
import { stubAriaLabel } from "./aria-reflection";
import type { SlashCommand } from "../src/editor/inline-edit";
import { serializeJxPath } from "../src/canvas/path-mapping";
import type { IframeChannel } from "../src/canvas/iframe-channel";
import type { JsonValue, JxAttributeValue, JxMutableNode } from "@jxsuite/schema/types";
import type {
  ApplyFormatIntent,
  IframeToParent,
  ParentToIframe,
  SelectionSnapshot,
} from "../src/canvas/iframe-protocol";

function fakeChannel() {
  const posts: IframeToParent[] = [];
  let handler: ((m: ParentToIframe) => void) | null = null;
  const channel: IframeChannel<IframeToParent, ParentToIframe> = {
    dispose() {
      // Unused by these tests.
    },
    onMessage(h: (m: ParentToIframe) => void) {
      handler = h;
      return () => {
        handler = null;
      };
    },
    post(m: IframeToParent) {
      posts.push(m);
    },
  };
  return { channel, deliver: (m: ParentToIframe) => handler?.(m), posts };
}

/** The arguments the editing engine passes to `document.execCommand`. */
type ExecCommandArgs = (string | boolean)[];

/**
 * Install a recording `document.execCommand` (happy-dom has none) as an own property of the
 * document, and return the function that removes it again.
 */
function stubExecCommand(calls: ExecCommandArgs[]): () => void {
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    enumerable: true,
    value: (...args: ExecCommandArgs) => {
      calls.push(args);
      return true;
    },
    writable: true,
  });
  return () => {
    Reflect.deleteProperty(document, "execCommand");
  };
}

/** The CSS Custom Highlight stand-ins one test installs, and the function that removes them. */
interface HighlightStub {
  map: Map<string, object>;
  built: Range[];
  restore: () => void;
}

function editableContainer(tag = "p") {
  const container = document.createElement("div");
  const el = document.createElement(tag);
  el.dataset.jxPath = serializeJxPath(["children", 0]);
  el.textContent = "Hello";
  container.append(el);
  document.body.append(container);
  return { container, el };
}

/**
 * Click into `el`: a pointerdown (which is what opens a prop-bound nested host) followed by the
 * caret landing inside it. There is no "enter edit" gesture any more — activation is a consequence
 * of where the caret is, so this is the whole interaction.
 */
function clickInto(el: HTMLElement) {
  el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  caretInto(el);
}

/** Select the full contents of `node` (sets the live Selection used by buildSnapshot). */
function selectContents(node: Node): Range {
  const range = document.createRange();
  range.selectNodeContents(node);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  return range;
}

/** Collapse the live selection to a caret at the end of `node`. */
function caretAtEnd(node: Node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(false);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

/** The last selectionChanged snapshot posted, if any. */
function lastSnapshot(posts: IframeToParent[]): SelectionSnapshot | undefined {
  return posts.findLast((p): p is SelectionSnapshot => p.kind === "selectionChanged");
}

/**
 * Every editing host listens on the DOCUMENT for `selectionchange`, so one left attached would
 * react to a later test's caret and deactivate its block. Booting through here guarantees teardown
 * even for tests that throw before their own `stop()`.
 */
const teardowns: (() => void)[] = [];
function boot(...args: Parameters<typeof startIframeInlineEdit>) {
  const stop = startIframeInlineEdit(...args);
  let stopped = false;
  const once = () => {
    if (!stopped) {
      stopped = true;
      stop();
    }
  };
  teardowns.push(once);
  return once;
}

afterEach(() => {
  while (teardowns.length > 0) {
    teardowns.pop()!();
  }
  if (isEditing()) {
    stopEditing();
  }
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("startIframeInlineEdit", () => {
  test("a click into an editable element activates it and posts editStart", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    // The block is ACTIVE, but it is not itself contenteditable — the canvas container is the
    // Single editing host, which is what lets the caret cross block boundaries.
    expect(el.dataset.jxActiveBlock).toBe("");
    expect(el.hasAttribute("contenteditable")).toBe(false);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 0] });
    stop();
  });

  test("committing the session posts editCommit with the serialized content", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    el.textContent = "Edited";
    stopEditing();

    expect(posts).toContainEqual({
      children: null,
      kind: "editCommit",
      path: ["children", 0],
      textContent: "Edited",
    });
    stop();
  });

  test("the first keystroke of a burst posts editInput once; a commit re-arms it", () => {
    const { channel, deliver, posts } = fakeChannel();
    const { container, el } = editableContainer();
    boot(channel, container);

    clickInto(el);
    const inputs = () => posts.filter((p) => p.kind === "editInput").length;
    el.textContent = "Typ";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.textContent = "Typed";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    expect(inputs()).toBe(1);

    // The burst commits (a flush stands in for the idle tick), so the next keystroke announces.
    deliver({ kind: "flushEdits", reqId: 1 });
    el.textContent = "Typed more";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    expect(inputs()).toBe(2);
  });

  test("an enterEdit message puts the caret in the given path", () => {
    const { channel, deliver, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    deliver({ kind: "enterEdit", path: ["children", 0] });
    expect(el.dataset.jxActiveBlock).toBe("");
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 0] });
    stop();
  });

  test("a click into a non-editable element does nothing", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer("div"); // <div> is not an editable block.
    const stop = boot(channel, container);

    clickInto(el);
    expect(posts).toEqual([]);
    expect(isEditing()).toBe(false);
    stop();
  });

  test("teardown removes the listener and stops an active session", () => {
    const { channel } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    expect(isEditing()).toBe(true);
    stop();
    expect(isEditing()).toBe(false);
  });
});

// ─── Session lifecycle: commit-on-click-away + the parent endEdit message ───────

describe("flushEdits", () => {
  test("commits the caret's pending text, then acknowledges", async () => {
    const { channel, deliver, posts } = fakeChannel();
    const { container, el } = editableContainer();
    boot(channel, container);

    clickInto(el);
    el.textContent = "Half a sentence";
    // The idle tick has not fired yet — the document knows nothing about this text.
    posts.length = 0;

    el.dispatchEvent(new Event("input", { bubbles: true }));
    deliver({ kind: "flushEdits", reqId: 42 });

    const commitIdx = posts.findIndex((p) => p.kind === "editCommit");
    const ackIdx = posts.findIndex((p) => p.kind === "flushComplete");
    expect(commitIdx).toBeGreaterThanOrEqual(0);
    expect(ackIdx).toBeGreaterThanOrEqual(0);
    // Ordering is the contract: a parent that has seen the ack has already applied the text.
    expect(commitIdx).toBeLessThan(ackIdx);
    expect(posts[commitIdx]).toMatchObject({
      inPlace: true,
      path: ["children", 0],
      textContent: "Half a sentence",
    });
    expect(posts[ackIdx]).toEqual({ kind: "flushComplete", reqId: 42 });
  });

  test("acknowledges even with nothing pending, so a save never hangs", () => {
    const { channel, deliver, posts } = fakeChannel();
    const { container } = editableContainer();
    boot(channel, container);
    posts.length = 0;

    deliver({ kind: "flushEdits", reqId: 7 });
    expect(posts).toEqual([{ kind: "flushComplete", reqId: 7 }]);
  });
});

describe("session lifecycle", () => {
  test("moving the caret OUT of a block commits it", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const other = document.createElement("div"); // Not an editable block.
    container.append(other);
    const stop = boot(channel, container);

    clickInto(el);
    el.textContent = "Edited";
    posts.length = 0;
    clickInto(other);

    expect(isEditing()).toBe(false);
    expect(posts).toContainEqual({
      children: null,
      kind: "editCommit",
      path: ["children", 0],
      textContent: "Edited",
    });
    expect(posts).toContainEqual({ kind: "editEnd" });
    stop();
  });

  test("moving the caret to ANOTHER block commits the first and activates the second", () => {
    // The heart of fluid editing: no teardown, no re-entry gesture — just the caret moving.
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const second = document.createElement("p");
    second.dataset.jxPath = serializeJxPath(["children", 1]);
    second.textContent = "Second";
    container.append(second);
    const stop = boot(channel, container);

    clickInto(el);
    el.textContent = "Edited";
    posts.length = 0;
    clickInto(second);

    expect(posts).toContainEqual({
      children: null,
      kind: "editCommit",
      path: ["children", 0],
      textContent: "Edited",
    });
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1] });
    expect(isEditing()).toBe(true);
    expect(second.dataset.jxActiveBlock).toBe("");
    expect(el.dataset.jxActiveBlock).toBeUndefined();
    stop();
  });

  test("the caret moving WITHIN a block does not commit it", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    posts.length = 0;
    caretInto(el, 3);

    expect(isEditing()).toBe(true);
    expect(posts.some((p) => p.kind === "editCommit" || p.kind === "editEnd")).toBe(false);
    stop();
  });

  test("an endEdit message commits and ends a live session (no-op without one)", () => {
    const { channel, deliver, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    // No session yet — nothing happens.
    deliver({ kind: "endEdit" });
    expect(posts).toEqual([]);

    clickInto(el);
    el.textContent = "Committed by parent";
    posts.length = 0;
    deliver({ kind: "endEdit" });

    expect(isEditing()).toBe(false);
    expect(posts).toContainEqual({
      children: null,
      kind: "editCommit",
      path: ["children", 0],
      textContent: "Committed by parent",
    });
    expect(posts).toContainEqual({ kind: "editEnd" });
    stop();
  });
});

// ─── Guard paths + the slash-insert bridge ───────────────────────────────────

describe("guards and inserts", () => {
  test("mouseup/keyup/selectionchange without a session are guarded no-ops", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    document.dispatchEvent(new Event("selectionchange"));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));

    expect(posts).toEqual([]);
    expect(isEditing()).toBe(false);
    stop();
  });

  test("a slash-menu insert posts editInsert with the commit data", async () => {
    const selects: ((cmd: SlashCommand) => void)[] = [];
    setSlashController({
      dismiss: () => {},
      isOpen: () => false,
      show: (_anchor, _filter, cbs) => {
        selects.push(cbs.onSelect);
      },
    });
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    try {
      clickInto(el);
      // Caret at the very start → the "/" trigger sees empty text-before and opens the menu.
      const range = document.createRange();
      range.setStart(el.firstChild!, 0);
      range.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      /* Dispatched at the CONTAINER, which is where a real "/" lands: the container is the editing
         host, so it is the focused element and every keydown's target. This case used to dispatch
         at the block and pass, because the engine's listener was bound there — the one place a
         keystroke never arrives. That is why the shot of this menu spent a release quarantined. */
      container.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "/" }));
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
      expect(selects).toHaveLength(1);

      posts.length = 0;
      selects[0]!({ description: "Horizontal rule", label: "Divider", tag: "hr" });

      const insertPost = posts.find((p) => p.kind === "editInsert")!;
      expect(insertPost).toMatchObject({ cmd: { tag: "hr" }, path: ["children", 0] });
      expect(insertPost.commitData).toBeDefined();
      // The insert ends the session (the parent re-enters after the re-render).
      expect(posts).toContainEqual({ kind: "editEnd" });
      expect(isEditing()).toBe(false);
    } finally {
      setSlashController({ dismiss: () => {}, isOpen: () => false, show: () => {} });
      stop();
    }
  });
});

// ─── Selection snapshot + applyFormat bridge (Phase 4b-2) ────────────────────
//
// Realm isolation is STRUCTURAL, not unit-proven: the session engine + inline-link are bundled into
// The iframe and use ambient window/document, so at runtime `window === iframe.contentWindow`. Under
// Happy-dom there is one shared global; the cross-realm focus behavior (a parent-toolbar click
// Blurring the iframe; CSS Custom Highlight painting) is CDP-verified, not asserted here. Where a
// Test passes ONLY because happy-dom can't model real focus/realm behavior it is flagged inline.

/** Build a container whose editable `<p>` wraps the given inner HTML. */
function richContainer(innerHTML: string) {
  const container = document.createElement("div");
  const el = document.createElement("p");
  el.dataset.jxPath = serializeJxPath(["children", 0]);
  el.innerHTML = innerHTML;
  container.append(el);
  document.body.append(container);
  return { container, el };
}

describe("selection snapshot + applyFormat", () => {
  test("a selectionchange while editing posts a snapshot (path/collapsed/rect-shape)", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    posts.length = 0;
    selectContents(el.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));

    const snap = lastSnapshot(posts)!;
    expect(snap).toBeDefined();
    expect(snap.path).toEqual(["children", 0]);
    expect(snap.collapsed).toBe(false);
    expect(snap.localScope).toBeNull();
    // Rect SHAPE (happy-dom returns a zero rect for ranges — assert keys, not values).
    expect(snap.rect).toHaveProperty("x");
    expect(snap.rect).toHaveProperty("width");
    stop();
  });

  test("a selection outside any editable block posts no snapshot", () => {
    const { channel, posts } = fakeChannel();
    const { container } = editableContainer();
    // A <div> is not an editable block, so a caret in it activates nothing.
    const chrome = document.createElement("div");
    chrome.textContent = "not a block";
    container.append(chrome);
    const stop = boot(channel, container);

    caretInto(chrome);
    expect(lastSnapshot(posts)).toBeUndefined();
    expect(isEditing()).toBe(false);
    stop();
  });

  test("entering an edit posts an initial (collapsed-caret) snapshot", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    const snap = lastSnapshot(posts)!;
    expect(snap).toBeDefined();
    expect(snap.path).toEqual(["children", 0]);
    stop();
  });

  test("teardown removes the selection listeners (no snapshot after stop)", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    stop();
    posts.length = 0;
    selectContents(el.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));
    expect(lastSnapshot(posts)).toBeUndefined();
  });

  // ─── isTagActiveInSelection: two-endpoint coverage ────────────────────────

  test("(a) a selection fully inside <strong> reports 'strong' active", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = richContainer("<strong>bold</strong>");
    const stop = boot(channel, container);

    clickInto(el);
    posts.length = 0;
    selectContents(el.querySelector("strong")!.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));
    expect(lastSnapshot(posts)!.activeTags).toContain("strong");
    stop();
  });

  test("(b) a selection with one endpoint outside <strong> does NOT report 'strong'", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = richContainer("<strong>bold</strong>plain");
    const stop = boot(channel, container);

    clickInto(el);
    posts.length = 0;
    // Anchor inside <strong>, focus in the trailing plain text node.
    const range = document.createRange();
    range.setStart(el.querySelector("strong")!.firstChild!, 0);
    range.setEnd(el.lastChild!, 3);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    expect(lastSnapshot(posts)!.activeTags).not.toContain("strong");
    stop();
  });

  test("(c) a collapsed caret inside <strong> reports 'strong' active + collapsed", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = richContainer("<strong>bold</strong>");
    const stop = boot(channel, container);

    clickInto(el);
    posts.length = 0;
    caretAtEnd(el.querySelector("strong")!.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));
    const snap = lastSnapshot(posts)!;
    expect(snap.activeTags).toContain("strong");
    expect(snap.collapsed).toBe(true);
    stop();
  });

  test("link state surfaces in the snapshot when the caret is inside an <a>", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = richContainer(`<a href="https://x">go</a>`);
    const stop = boot(channel, container);

    clickInto(el);
    posts.length = 0;
    selectContents(el.querySelector("a")!.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));
    const snap = lastSnapshot(posts)!;
    expect(snap.link).toEqual({ active: true, href: "https://x" });
    expect(snap.activeTags).toContain("a");
    stop();
  });

  // ─── REAL blur-event survival (the core cross-realm-survival assertion) ────

  test("a real blur during a live session does not end it; applyFormat bold then applies", () => {
    const { channel, deliver, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    selectContents(el.firstChild!);
    document.dispatchEvent(new Event("selectionchange")); // Caches the non-empty range.

    // Real blur: the parent toolbar took focus across the bridge. suspendBlurClose (set on
    // EditStart) must neutralize the 150ms stopEditing. NOTE: happy-dom shares one realm, so this
    // Proves the suspend flag wiring, not real cross-realm focus loss (CDP-verified).
    el.dispatchEvent(new FocusEvent("blur"));
    expect(isEditing()).toBe(true);

    posts.length = 0;
    const intent: ApplyFormatIntent = { command: "bold" };
    deliver({ intent, kind: "applyFormat" });

    expect(isEditing()).toBe(true);
    expect(el.querySelector("strong")).not.toBeNull();
    // Re-emitted snapshot drives the parent refresh.
    expect(lastSnapshot(posts)).toBeDefined();
    stop();
  });

  // ─── applyFormat variants ─────────────────────────────────────────────────

  test("applyFormat re-emits a snapshot after applying", () => {
    const { channel, deliver, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    selectContents(el.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));
    posts.length = 0;
    deliver({ intent: { command: "italic" }, kind: "applyFormat" });
    expect(el.querySelector("em")).not.toBeNull();
    expect(lastSnapshot(posts)).toBeDefined();
    stop();
  });

  test("a format is written to the document on the idle tick, as typing is", async () => {
    const { channel, deliver, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    selectContents(el.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));
    posts.length = 0;
    deliver({ intent: { command: "bold" }, kind: "applyFormat" });
    await Bun.sleep(700);
    expect(posts.some((p) => p.kind === "editCommit")).toBe(true);
    stop();
  });

  test("applyFormat is a no-op when no session is active", () => {
    const { channel, deliver, posts } = fakeChannel();
    const { container } = editableContainer();
    const stop = boot(channel, container);

    deliver({ intent: { command: "bold" }, kind: "applyFormat" });
    expect(lastSnapshot(posts)).toBeUndefined();
    stop();
  });

  test("link intent creates a link via execCommand stub; href:null unwraps an <a>", () => {
    const { channel, deliver } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    selectContents(el.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));

    const calls: ExecCommandArgs[] = [];
    const unstub = stubExecCommand(calls);
    deliver({ intent: { command: "link", href: "https://made" }, kind: "applyFormat" });
    // Stub-level: createLink wiring (happy-dom has no execCommand, so no real <a> is created).
    expect(calls).toEqual([["createLink", false, "https://made"]]);
    unstub();

    // Now with an existing <a>, href:null unwraps it (real DOM).
    el.innerHTML = `<a href="https://x">link</a>`;
    selectContents(el.querySelector("a")!.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));
    deliver({ intent: { command: "link", href: null }, kind: "applyFormat" });
    expect(el.querySelector("a")).toBeNull();
    expect(el.textContent).toContain("link");
    stop();
  });

  test("insertData intent places a chip at the caret, not the characters of a template", () => {
    const { channel, deliver } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    caretAtEnd(el.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));

    const calls: ExecCommandArgs[] = [];
    const unstub = stubExecCommand(calls);
    const before = el.textContent;
    deliver({ intent: { command: "insertData", token: "state.title" }, kind: "applyFormat" });
    // Nothing is typed: the editing engine is not asked to insert text.
    expect(calls).toEqual([]);
    expect(el.textContent).toBe(before);
    const chip = el.querySelector<HTMLElement>("data[data-jx-tag]");
    expect(chip?.dataset.jxTag).toBe("${state.title}");
    expect(chip?.dataset.jxTagLabel).toBe("Title");
    expect(chip?.getAttribute("contenteditable")).toBe("false");
    expect(el.lastChild).toBe(chip);
    unstub();
    stop();
  });

  // ─── CSS Custom Highlight (D-A), feature-detected ─────────────────────────
  //
  // The real selection-viz is Chromium-only; happy-dom lacks `Highlight`/`CSS.highlights` so the
  // Production path is a silent no-op there. These tests STUB both so the set/clear branches run —
  // The visual correctness itself is CDP-verified, not asserted here.

  /**
   * Install stubs for the CSS Custom Highlight API and return the highlights map plus a restore fn.
   * `globalThis.CSS` is read-only under happy-dom, so override it via defineProperty.
   */
  function installHighlightStub(): HighlightStub {
    const built: Range[] = [];
    const map = new Map<string, object>();
    const prevCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
    Object.defineProperty(globalThis, "Highlight", {
      configurable: true,
      enumerable: true,
      value: class {
        constructor(range: Range) {
          built.push(range);
        }
      },
      writable: true,
    });
    Object.defineProperty(globalThis, "CSS", {
      configurable: true,
      value: { highlights: map },
      writable: true,
    });
    return {
      built,
      map,
      restore: () => {
        Reflect.deleteProperty(globalThis, "Highlight");
        if (prevCss) {
          Object.defineProperty(globalThis, "CSS", prevCss);
        } else {
          Reflect.deleteProperty(globalThis, "CSS");
        }
      },
    };
  }

  test("paints the cached range into CSS.highlights and injects the ::highlight rule", () => {
    const { built, map, restore } = installHighlightStub();
    const { channel } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    selectContents(el.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));

    expect(map.has("jx-pending-format")).toBe(true);
    expect(built.length).toBeGreaterThan(0);
    expect(document.querySelector("#jx-pending-format-style")).not.toBeNull();

    // Teardown clears the highlight.
    stop();
    expect(map.has("jx-pending-format")).toBe(false);
    restore();
  });

  test("clears the highlight when the cached range is empty", () => {
    const { built, map, restore } = installHighlightStub();
    map.set("jx-pending-format", {}); // Pre-seed so we can observe the delete.
    const { channel } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    // Enter editing with only a collapsed caret (no non-empty range cached) → highlight deleted.
    clickInto(el);
    expect(map.has("jx-pending-format")).toBe(false);
    expect(built).toHaveLength(0); // Nothing painted for an empty range.

    stop();
    restore();
  });

  test("applyFormat does not throw when the cached range was detached by a re-render", () => {
    const { channel, deliver } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    selectContents(el.firstChild!);
    document.dispatchEvent(new Event("selectionchange")); // Caches a range into el.

    // Simulate a re-render: replace the editable's content so the cached range is disconnected.
    el.innerHTML = "fresh";
    // The session's activeEl is still `el` (still connected), but the cached range's container is not.
    expect(() => deliver({ intent: { command: "bold" }, kind: "applyFormat" })).not.toThrow();
    stop();
  });
});

// ─── Prop-bound (plain) sessions ─────────────────────────────────────────────

/**
 * A rendered component instance: stamped host (`data-jx-path`) whose UNSTAMPED internals contain a
 * runtime-marked prop-bound h3 (`data-jx-bound-prop`), plus the matching raw shadow doc.
 */
function propBoundContainer(
  rawProps?: Record<string, JsonValue>,
  rawAttrs?: Record<string, JxAttributeValue>,
  // Keys written at the TOP LEVEL of the instance node — the property-first interface addressed
  // Straight at the element, which `applyProperties` turns into the JS properties the bridge reads.
  rawTop?: JxMutableNode,
  prop = "title",
) {
  const container = document.createElement("div");
  const host = document.createElement("x-card");
  host.dataset.jxPath = serializeJxPath(["children", 1]);
  const wrap = document.createElement("div");
  const h3 = document.createElement("h3");
  h3.dataset.jxBoundProp = prop;
  h3.textContent = "Local";
  wrap.append(h3);
  host.append(wrap);
  container.append(host);
  document.body.append(container);
  const instance: JxMutableNode = { tagName: "x-card", ...rawTop };
  if (rawProps) {
    instance.$props = rawProps;
  }
  if (rawAttrs) {
    instance.attributes = rawAttrs;
  }
  const shadowDoc: JxMutableNode = { children: [{ tagName: "p" }, instance], tagName: "main" };
  return { container, h3, host, shadowDoc };
}

describe("Escape at the editing host", () => {
  const escape = () =>
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" });

  test("Escape commits the typed text, ends the session and reports the block", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    container.contentEditable = "true";
    const stop = boot(channel, container);

    clickInto(el);
    el.textContent = "Typed";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    posts.length = 0;
    container.dispatchEvent(escape());

    expect(posts.map((p) => p.kind)).toEqual(["editCommit", "editEnd", "caretDismissed"]);
    expect(posts[0]).toMatchObject({ path: ["children", 0], textContent: "Typed" });
    expect(posts[0]).not.toHaveProperty("inPlace");
    expect(posts[2]).toEqual({ kind: "caretDismissed", path: ["children", 0] });
    expect(isEditing()).toBe(false);
    stop();
  });

  test("the same block can be re-entered after Escape", () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    clickInto(el);
    container.dispatchEvent(escape());
    clickInto(el);

    expect(posts.filter((p) => p.kind === "editStart")).toHaveLength(2);
    stop();
  });

  test("Escape with the slash menu open closes the menu and keeps the caret", async () => {
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    container.contentEditable = "true";
    const stop = boot(channel, container);
    const stopSlash = startIframeSlashBridge(channel, container.ownerDocument);

    try {
      clickInto(el);
      const range = document.createRange();
      range.setStart(el.firstChild!, 0);
      range.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      container.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "/" }));
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
      posts.length = 0;
      container.dispatchEvent(escape());
      expect(posts).toContainEqual({ key: "Escape", kind: "slashNav" });
      expect(posts.some((p) => p.kind === "editEnd" || p.kind === "caretDismissed")).toBe(false);
      expect(isEditing()).toBe(true);
    } finally {
      stopSlash();
      stop();
    }
  });
});

describe("prop-bound inline editing", () => {
  test("a click into marked internals starts a plain session and posts editStart with prop", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(h3.isContentEditable).toBe(true);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "title" });
    stop();
  });

  test("committing posts editCommitProp with the instance path, prop, and value", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    h3.textContent = "Regional";
    stopEditing();

    expect(posts).toContainEqual({
      kind: "editCommitProp",
      path: ["children", 1],
      prop: "title",
      value: "Regional",
    });
    expect(posts.some((p) => p.kind === "editCommit")).toBe(false);
    expect(posts).toContainEqual({ kind: "editEnd" });
    stop();
  });

  test("an unset raw prop is editable (the commit ADDS the instance override)", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer();
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "title" });
    stop();
  });

  test("the same prop text can be re-entered after Enter", () => {
    /* Enter ends the session inside the ENGINE, which knows nothing about the editing host that
       adopted the marker. The host kept pointing at the dead session, so the re-entry guard
       (`el !== activeEl`) swallowed the next click on the same text: no caret, no editStart. You
       had to click something else first and come back. */
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts.filter((p) => p.kind === "editStart")).toHaveLength(1);

    h3.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    clickInto(h3);

    expect(posts.filter((p) => p.kind === "editStart")).toHaveLength(2);
    stop();
  });

  test("and after Escape, which ends the session the same way", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    h3.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    clickInto(h3);

    expect(posts.filter((p) => p.kind === "editStart")).toHaveLength(2);
    expect(posts.some((p) => p.kind === "caretDismissed")).toBe(false);
    stop();
  });

  test("enterEdit with a prop re-opens the marker inside the fresh instance", () => {
    /* The frame end of the re-entry. A prop host cannot be re-entered by placing a caret — the
       marker has no path of its own, and the $props patch that prompted this REPLACED the instance
       element, so the node the old session held is detached. It has to be found again by prop name
       inside the new instance. */
    const { channel, deliver, posts } = fakeChannel();
    const { container, shadowDoc } = propBoundContainer({ title: "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    posts.length = 0;
    deliver({ kind: "enterEdit", path: ["children", 1], prop: "title" });

    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "title" });
    stop();
  });

  test("enterEdit for a prop the instance does not carry is a no-op, not a throw", () => {
    // The instance may have been rebuilt without that marker (the prop was cleared).
    const { channel, deliver, posts } = fakeChannel();
    const { container, shadowDoc } = propBoundContainer({ title: "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    posts.length = 0;
    expect(() => deliver({ kind: "enterEdit", path: ["children", 1], prop: "nope" })).not.toThrow();
    expect(posts.filter((p) => p.kind === "editStart")).toEqual([]);
    stop();
  });

  test("enterEdit WITHOUT a prop still places a caret in a block", () => {
    // The block path must be untouched by the prop branch sitting in front of it.
    const { channel, deliver } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);

    deliver({ kind: "enterEdit", offset: 2, path: ["children", 0] });
    // The caret lands in the block; activation follows from where the caret is.
    expect(el.dataset.jxActiveBlock).toBeDefined();
    stop();
  });

  test("a forwarded format chord is refused in a prop session", () => {
    /* "Formatting is off" is the documented rule here, and inertifying the chord inside the frame
       is only half of it: a caret-scoped ⌘B is ALSO forwarded to the parent, matched by the
       shortcut registry, and posted straight back as an applyFormat intent. That route bypasses the
       keydown entirely and used to run toggleInlineFormat on the plaintext-only host. */
    const { channel, deliver } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    selectContents(h3.firstChild!);
    document.dispatchEvent(new Event("selectionchange"));

    deliver({ intent: { command: "bold" }, kind: "applyFormat" });

    expect(h3.querySelector("strong")).toBeNull();
    expect(h3.textContent).toBe("Local");
    stop();
  });

  /* A prop is editable wherever the instance delivers it (studio.md §8.2.6). These four routes used
     to be refused, because a commit wrote `$props` and left the other value standing; the commit
     now writes the route that holds the value (`mutateUpdateInstanceProp`), so the route decides
     nothing here and only the VALUE is judged. */
  test("a prop delivered as a `props.*` ATTRIBUTE opens a session", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer(undefined, { "props.title": "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "title" });
    stop();
  });

  test("a prop delivered by a REFLECTED attribute opens a session", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer(undefined, { title: "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "title" });
    stop();
  });

  test("a prop delivered as a TOP-LEVEL node key opens a session", () => {
    /* `{ "tagName": "x-card", "heading": "Local" }` — the property-first interface written straight
       onto the node, and the shape a hand-written page uses most. Refusing it left the caption of
       every such instance uneditable on the canvas. */
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer(
      undefined,
      undefined,
      { heading: "Local" },
      "heading",
    );
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(h3.isContentEditable).toBe(true);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "heading" });
    stop();
  });

  test("the value judged is the WINNING source's, not `$props`'", () => {
    /* A top-level key is written after `$props`, so it is what the instance draws. A number or a
       binding there is refused exactly as it is in `$props`, whatever string `$props` holds under
       it; and a string there is editable whatever `$props` holds. */
    for (const [top, editable] of [
      [3, false],
      [true, false],
      ["${state.x}", false],
      ["Local", true],
    ] as const) {
      const { channel, posts } = fakeChannel();
      const { container, h3, shadowDoc } = propBoundContainer(
        { heading: editable ? 3 : "Shadowed" },
        undefined,
        { heading: top },
        "heading",
      );
      const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

      clickInto(h3);
      expect(posts.filter((p) => p.kind === "editStart")).toHaveLength(editable ? 1 : 0);
      stop();
      document.body.innerHTML = "";
    }
  });

  test("a RESERVED top-level key does not block a prop of that name", () => {
    /* The mirror of the rule above, and the reason it is name-matched against RESERVED_KEYS rather
       than "any top-level key". `applyProperties` skips reserved keys, so `description` at the top
       level is NOT a prop delivery: the marker still renders the definition's default. Refusing
       here would make an ordinary `description` prop uneditable. `description` stays reserved;
       `name` is an element property (spec.md §8.1), so a top-level `name` is a second source, as a
       top-level `title` is. */
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer(
      { description: "Local" },
      undefined,
      { description: "Local" },
      "description",
    );
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "description" });
    stop();
  });

  test("an unrelated top-level key does not block an ordinary prop", () => {
    // Name-matched, not "has any top-level keys": a className beside a `title` prop is not a
    // Second source for the title.
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" }, undefined, {
      className: "hero",
    });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "title" });
    stop();
  });

  test("a host path the shadow doc does not resolve blocks nothing", () => {
    // The stamp can outlive the node it names (a doc swapped under a stale render). No node is no
    // Evidence of a second source, so the guard stays out of the way — the same permissive contract
    // An absent getShadowDoc has.
    const { channel, posts } = fakeChannel();
    const { container, h3, host, shadowDoc } = propBoundContainer({ title: "Local" });
    host.dataset.jxPath = serializeJxPath(["children", 9]);
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 9], prop: "title" });
    stop();
  });

  test("a prop delivered through a `data-jx-props` payload opens a session", () => {
    // The bridge's first source (compiler.md §4.4). A string in it is text like any other.
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer(undefined, {
      "data-jx-props": JSON.stringify({ title: "Local" }),
    });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "title" });
    stop();
  });

  test("a NUMBER in a `data-jx-props` payload is refused, as it is in `$props`", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer(undefined, {
      "data-jx-props": JSON.stringify({ title: 3 }),
    });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts.filter((p) => p.kind === "editStart")).toEqual([]);
    stop();
  });

  test("an unparseable `data-jx-props` payload delivers nothing and blocks nothing", () => {
    // The runtime swallows a malformed payload, so no value reaches state and the prop really is
    // Unset. A refusal here would be a guard reading garbage as evidence.
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer(undefined, {
      "data-jx-props": "{not json",
    });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "title" });
    stop();
  });

  test("a reflected attribute is read case-insensitively and in its kebab form", () => {
    /* `instanceSupplies` accepts both, so both are the prop's source: a NUMBER there is what the
       instance draws, and is refused though `$props` holds nothing. (happy-dom implements no ARIA
       reflection, so the runtime half of the kebab case is a browser fact, not one this suite can
       reproduce — the studio half is what is asserted here.) */
    const restore = stubAriaLabel();
    for (const [attr, prop] of [
      ["TITLE", "title"],
      ["aria-label", "ariaLabel"],
    ] as const) {
      const { channel, posts } = fakeChannel();
      const { container, h3, shadowDoc } = propBoundContainer(
        undefined,
        { [attr]: 3 },
        undefined,
        prop,
      );
      const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

      clickInto(h3);
      expect(posts.filter((p) => p.kind === "editStart")).toEqual([]);
      stop();
      document.body.innerHTML = "";
    }
    restore();
  });

  test("an attribute named like a prop that is no DOM property does not block it", () => {
    /* The runtime's merge asks `key in this`, and `heading` is not on an element: the attribute
       writes no property, so `$props` is what the instance draws and editing it is visible. */
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer(
      undefined,
      { HEADING: "x", heading: "x" },
      undefined,
      "heading",
    );
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "heading" });
    stop();
  });

  test("an unrelated attribute does not block an ordinary prop", () => {
    // The guard is name-matched, not "has any attributes" — a class or id alongside a `title` prop
    // Must not make the slot uneditable.
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" }, { class: "hero" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "title" });
    stop();
  });

  test("a NUMERIC prop is refused — the session would retype it as a string", () => {
    /* The commit posts `textContent`, so editing `count: 3` wrote `"3"`, after which
       `${count * 2}` is `"33"`. Objects were already excluded; the scalars a component actually
       declares were not. They stay editable in the properties panel, which knows their type. */
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: 3 });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts.filter((p) => p.kind === "editStart")).toEqual([]);
    stop();
  });

  test("a BOOLEAN prop is refused for the same reason", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: true });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts.filter((p) => p.kind === "editStart")).toEqual([]);
    stop();
  });

  test("a plain string prop is still editable", () => {
    // The guard must not have swallowed the ordinary case it sits in front of.
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(posts).toContainEqual({ kind: "editStart", path: ["children", 1], prop: "title" });
    stop();
  });

  test("a host without data-jx-path is blocked (definition internals have no write-back target)", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, host, shadowDoc } = propBoundContainer({ title: "Local" });
    delete host.dataset.jxPath;
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(h3.isContentEditable).toBe(false);
    expect(posts).toHaveLength(0);
    stop();
  });

  test("template-valued and $ref-valued raw props are blocked", () => {
    for (const raw of ["${$defs.headline}", { $ref: "#/$defs/x" }]) {
      const { channel, posts } = fakeChannel();
      const { container, h3, shadowDoc } = propBoundContainer({ title: raw });
      const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

      clickInto(h3);
      expect(h3.isContentEditable).toBe(false);
      expect(posts).toHaveLength(0);
      stop();
      document.body.innerHTML = "";
    }
  });

  test("a marker owned by a nested path-less custom element is blocked, not misattributed", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" });
    // Interpose an inner (unstamped) custom element between the marker and the stamped host: the
    // Prop belongs to the INNER instance, whose $props live in a definition document — blocked.
    const inner = document.createElement("y-inner");
    h3.replaceWith(inner);
    inner.append(h3);
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    expect(h3.isContentEditable).toBe(false);
    expect(posts).toHaveLength(0);
    stop();
  });

  test("a prop-bound hit never falls through to rich-edit an ancestor page editable", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, host, shadowDoc } = propBoundContainer({ title: "${$defs.x}" });
    // Nest the (blocked) instance inside a page-level editable block.
    const li = document.createElement("li");
    li.dataset.jxPath = serializeJxPath(["children", 0]);
    host.replaceWith(li);
    li.append(host);
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    // Blocked: the prop is template-valued. The ancestor <li> must not be rich-edited as a
    // Consolation prize — that would let typing overwrite the whole component instance.
    expect(posts).toHaveLength(0);
    expect(isEditing()).toBe(false);
    expect(li.dataset.jxActiveBlock).toBeUndefined();
    stop();
  });

  test("the caret leaving a prop editable commits it", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" });
    const outside = document.createElement("div");
    container.append(outside);
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    h3.textContent = "Changed";
    clickInto(outside);

    expect(posts).toContainEqual({
      kind: "editCommitProp",
      path: ["children", 1],
      prop: "title",
      value: "Changed",
    });
    stop();
  });

  test("a parent endEdit message commits a live prop session", () => {
    const { channel, deliver, posts } = fakeChannel();
    const { container, h3, shadowDoc } = propBoundContainer({ title: "Local" });
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });

    clickInto(h3);
    h3.textContent = "Via endEdit";
    deliver({ kind: "endEdit" });

    expect(posts).toContainEqual({
      kind: "editCommitProp",
      path: ["children", 1],
      prop: "title",
      value: "Via endEdit",
    });
    expect(isEditing()).toBe(false);
    stop();
  });
});

// ─── The slash menu's two doors ───────────────────────────────────────────────

/**
 * The gesture and the command, in the realm where the caret is.
 *
 * The "/" trigger was recognised by a `keydown` listener `editor/inline-edit.ts` bound to the
 * BLOCK, and the editing host is the container — so it never fired, for anyone, and typing "/" in
 * the canvas inserted a slash and nothing else. The manifest's `slash-menu-shot` recorded the
 * symptom as "the slash controller does not respond to a synthetic keydown"; the truth was that
 * nothing responded to a real one either.
 */
/** What the recording slash controller was asked to show. */
interface ShownSlash {
  filter: string;
  showFilter?: boolean;
}

describe("the slash menu", () => {
  /** Boot a frame with a live caret and a controller that records what it is shown. */
  function bootWithCaret() {
    const shows: ShownSlash[] = [];
    let open = false;
    setSlashController({
      dismiss: () => {
        open = false;
      },
      isOpen: () => open,
      show: (_el, filter, cbs) => {
        open = true;
        const shown: ShownSlash = { filter };
        if (cbs.showFilter !== undefined) {
          shown.showFilter = cbs.showFilter;
        }
        shows.push(shown);
      },
    });
    const { channel, deliver, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);
    clickInto(el);
    return { container, deliver, el, posts, shows, stop };
  }

  /** Put the caret at `offset` in the block's first text node. */
  function caretAt(el: HTMLElement, offset: number) {
    const range = document.createRange();
    range.setStart(el.firstChild!, offset);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
  }

  const slashAt = (container: HTMLElement) =>
    container.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "/" }));

  const nextFrame = () =>
    new Promise((resolve) => {
      requestAnimationFrame(resolve);
    });

  afterEach(() => {
    setSlashController({ dismiss: () => {}, isOpen: () => false, show: () => {} });
  });

  test('"/" at the start of a block opens it — at the HOST, where the keystroke is', async () => {
    const { container, el, shows } = bootWithCaret();
    caretAt(el, 0);
    slashAt(container);
    await nextFrame();
    expect(shows).toHaveLength(1);
    expect(shows[0]).toEqual({ filter: "" });
  });

  test('"/" after the space a browser types at the end of a run opens it — at the HOST', async () => {
    /* The space typed after "word" is stored as U+00A0 in a contenteditable, so the boundary the
       trigger reads is a no-break space. The keystroke still lands on the editing host. */
    const { container, el, shows } = bootWithCaret();
    el.textContent = "word\u00A0";
    caretAt(el, 5);
    slashAt(container);
    await nextFrame();
    expect(shows).toHaveLength(1);
    expect(shows[0]).toEqual({ filter: "" });
  });

  test('"/" mid-word is punctuation, not a menu', async () => {
    // "and/or" must not ambush the author. The engine still owns what a slash MEANS; only the
    // Listener moved.
    const { container, el, shows } = bootWithCaret();
    caretAt(el, 3);
    slashAt(container);
    await nextFrame();
    expect(shows).toEqual([]);
  });

  test("a keydown at the BLOCK opens nothing — which is the whole defect, pinned", async () => {
    // The block is a descendant of the editing host, and an event dispatched at a descendant never
    // Reaches a listener on it. This case exists so the trigger cannot quietly move back.
    const { el, shows } = bootWithCaret();
    caretAt(el, 0);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "/" }));
    await nextFrame();
    expect(shows).toEqual([]);
  });

  test("the openSlash message opens it by name, with its own filter field", () => {
    const { deliver, shows } = bootWithCaret();
    deliver({ kind: "openSlash" });
    expect(shows).toEqual([{ filter: "", showFilter: true }]);
  });

  test("the frame's controller CARRIES showFilter across the bridge", async () => {
    /* The option is set inside the frame and the menu is drawn by the parent, so a boundary that
       forgets it loses the field silently — the menu still appears, just with no way past fifteen
       blocks but scrolling. Found in a real browser, not here: the unit path stops at the
       controller, and the controller was doing its job. This asserts the POST. */
    const { channel, posts } = fakeChannel();
    const { container, el } = editableContainer();
    const stop = boot(channel, container);
    clickInto(el);
    /* The bridge takes its OWN channel: `fakeChannel` holds a single `onMessage` handler, so
       registering the bridge on the same one would replace the inline-edit handler and the
       `openSlash` message would never arrive. The engine's session is module state, so driving
       `openSlashMenu` directly is the same call the message handler makes. */
    const bridge = fakeChannel();
    const stopBridge = startIframeSlashBridge(bridge.channel, container.ownerDocument);
    openSlashMenu({ anchored: false });
    await Promise.resolve();
    const show = bridge.posts.find(
      (p): p is Extract<IframeToParent, { kind: "slashShow" }> => p.kind === "slashShow",
    );
    expect(show).toBeDefined();
    expect(show?.showFilter).toBe(true);
    stopBridge();
    stop();
    expect(posts.length).toBeGreaterThanOrEqual(0);
  });

  test("an unanchored menu is not re-filtered from the document, so typing cannot dismiss it", () => {
    // The filter would be derived from the text before the caret, where there is no "/" at all —
    // `refreshSlashMenu` would find none and dismiss the menu on the first character typed.
    const { container, deliver, shows } = bootWithCaret();
    deliver({ kind: "openSlash" });
    container.dispatchEvent(new Event("input", { bubbles: true }));
    expect(shows).toHaveLength(1);
  });

  test("teardown takes both listeners with it", async () => {
    const { container, el, shows, stop } = bootWithCaret();
    caretAt(el, 0);
    stop();
    slashAt(container);
    await nextFrame();
    expect(shows).toEqual([]);
  });
});

describe("entry-field inline editing", () => {
  /** A collection page's locked header with the entry's title as one whole field, beside a block. */
  function fieldContainer() {
    const container = document.createElement("div");
    container.innerHTML = `<p data-jx-path='["children",0]'>Body</p><header contenteditable="false"><h1 data-jx-entry-field="title" contenteditable="false">Spring planting</h1></header>`;
    document.body.append(container);
    // SAFETY: the fixture above holds exactly one h1.
    const h1 = container.querySelector("h1")!;
    return { container, h1 };
  }

  test("a press on the field opens a plain session and posts editStart with the field", () => {
    const { channel, posts } = fakeChannel();
    const { container, h1 } = fieldContainer();
    const stop = boot(channel, container);
    clickInto(h1);
    expect(h1.isContentEditable).toBe(true);
    expect(posts).toContainEqual({ field: "title", kind: "editStart", path: [] });
    stop();
  });

  test("the idle tick writes nothing; leaving the field posts its value once, and the session ends", () => {
    const { channel, posts } = fakeChannel();
    const { container, h1 } = fieldContainer();
    const stop = boot(channel, container);
    clickInto(h1);
    h1.textContent = "Spring planting, again";
    commitActiveBlock();
    expect(posts.filter((m) => m.kind === "editCommitField")).toEqual([]);
    stopEditing();
    expect(posts.filter((m) => m.kind === "editCommitField")).toEqual([
      { field: "title", kind: "editCommitField", value: "Spring planting, again" },
    ]);
    expect(posts.at(-1)).toEqual({ kind: "editEnd" });
    // The locked page closes over the field again once the caret has left it.
    expect(h1.getAttribute("contenteditable")).toBe("false");
    expect(isEditing()).toBe(false);
    stop();
  });

  test("a flush writes a field's typing before it answers, so a save or an undo includes it", () => {
    const { channel, posts, deliver } = fakeChannel();
    const { container, h1 } = fieldContainer();
    const stop = boot(channel, container);
    clickInto(h1);
    // Nothing typed: the caret stays where it is.
    deliver({ kind: "flushEdits", reqId: 1 });
    expect(isEditing()).toBe(true);
    h1.textContent = "Spring planting, again";
    deliver({ kind: "flushEdits", reqId: 2 });
    const kinds = posts.map((m) => m.kind);
    expect(posts).toContainEqual({
      field: "title",
      kind: "editCommitField",
      value: "Spring planting, again",
    });
    expect(kinds.indexOf("editCommitField")).toBeLessThan(kinds.lastIndexOf("flushComplete"));
    stop();
  });

  test("a component prop drawn from a field posts the field's part, never the template's words", () => {
    const { channel, posts } = fakeChannel();
    const { container, h3, host, shadowDoc } = propBoundContainer();
    host.dataset.jxEntryProps = "title|title||%20Features";
    h3.textContent = "Mini Features";
    const stop = boot(channel, container, { getShadowDoc: () => shadowDoc });
    clickInto(h3);
    expect(posts).toContainEqual({ field: "title", kind: "editStart", path: [] });
    h3.textContent = "Maxi Features";
    stopEditing();
    expect(posts.filter((m) => m.kind === "editCommitField")).toEqual([
      { field: "title", kind: "editCommitField", value: "Maxi" },
    ]);
    // Typing over the template's words leaves nothing to read back, so the text is put back.
    clickInto(h3);
    const before = h3.textContent;
    h3.textContent = "Something else";
    stopEditing();
    expect(posts.filter((m) => m.kind === "editCommitField")).toHaveLength(1);
    expect(h3.textContent).toBe(before);
    stop();
  });

  test("an element whose field name is empty is not a field to open", () => {
    const { channel, posts } = fakeChannel();
    const { container, h1 } = fieldContainer();
    h1.dataset.jxEntryField = "";
    const stop = boot(channel, container);
    clickInto(h1);
    expect(posts.filter((m) => m.kind === "editStart")).toEqual([]);
    stop();
  });
});

describe("resumeCaret", () => {
  /** A container of two paragraphs, `A` at ["children", 0] and `B` at ["children", 1]. */
  function twoBlocks() {
    const container = document.createElement("div");
    const [a, b] = ["Alpha", "Bravo"].map((text, i) => {
      const el = document.createElement("p");
      el.dataset.jxPath = serializeJxPath(["children", i]);
      el.textContent = text;
      container.append(el);
      return el;
    });
    document.body.append(container);
    return { a: a!, b: b!, container };
  }

  /** Put the caret in `el` at `offset`, then lose focus the way the bar's focus does. */
  function parkCaret(el: HTMLElement, offset: number) {
    caretInto(el, offset);
    document.dispatchEvent(new Event("blur"));
  }

  const caretOffset = () => window.getSelection()!.focusOffset;

  test("restores the caret parked at blur in the block it left", () => {
    const { channel, deliver } = fakeChannel();
    const { a, container } = twoBlocks();
    boot(channel, container);
    parkCaret(a, 3);
    window.getSelection()!.removeAllRanges();
    deliver({ kind: "resumeCaret", path: ["children", 0] });
    expect(window.getSelection()!.focusNode).toBe(a.firstChild);
    expect(caretOffset()).toBe(3);
  });

  test("carries the offsets to the selected block when its text is the text the caret left", () => {
    const { channel, deliver } = fakeChannel();
    const { a, b, container } = twoBlocks();
    boot(channel, container);
    parkCaret(a, 2);
    // Move Down: the same paragraph is now second in the document.
    container.append(a);
    a.dataset.jxPath = serializeJxPath(["children", 1]);
    b.dataset.jxPath = serializeJxPath(["children", 0]);
    window.getSelection()!.removeAllRanges();
    deliver({ kind: "resumeCaret", path: ["children", 1] });
    expect(window.getSelection()!.focusNode).toBe(a.firstChild);
    expect(caretOffset()).toBe(2);
  });

  test("lands at the start of a selected block whose text differs", () => {
    const { channel, deliver } = fakeChannel();
    const { a, b, container } = twoBlocks();
    boot(channel, container);
    parkCaret(a, 3);
    window.getSelection()!.removeAllRanges();
    deliver({ kind: "resumeCaret", path: ["children", 1] });
    expect(window.getSelection()!.focusNode).toBe(b.firstChild);
    expect(caretOffset()).toBe(0);
  });

  test("lands at the start when nothing was parked", () => {
    const { channel, deliver } = fakeChannel();
    const { b, container } = twoBlocks();
    boot(channel, container);
    deliver({ kind: "resumeCaret", path: ["children", 1] });
    expect(window.getSelection()!.focusNode).toBe(b.firstChild);
    expect(caretOffset()).toBe(0);
  });

  test("a range across blocks is restored as it was", () => {
    const { channel, deliver } = fakeChannel();
    const { a, b, container } = twoBlocks();
    boot(channel, container);
    caretInto(a, 1);
    selectAcross(a.firstChild!, 1, b.firstChild!, 2);
    document.dispatchEvent(new Event("blur"));
    window.getSelection()!.removeAllRanges();
    deliver({ kind: "resumeCaret", path: ["children", 0] });
    expect(window.getSelection()!.anchorNode).toBe(a.firstChild);
    expect(window.getSelection()!.focusNode).toBe(b.firstChild);
  });

  test("ends the session and leaves no caret when the selected node cannot hold one", () => {
    const { channel, deliver, posts } = fakeChannel();
    const { a, container } = twoBlocks();
    boot(channel, container);
    clickInto(a);
    expect(isEditing()).toBe(true);
    deliver({ kind: "resumeCaret", path: ["children"] });
    expect(window.getSelection()!.rangeCount).toBe(0);
    expect(isEditing()).toBe(false);
    expect(posts.some((p) => p.kind === "editEnd")).toBe(true);
    // No selection at all is the same state.
    deliver({ kind: "resumeCaret", path: null });
    expect(window.getSelection()!.rangeCount).toBe(0);
  });

  test("does nothing outside design and edit", () => {
    const { channel, deliver } = fakeChannel();
    const { a, container } = twoBlocks();
    boot(channel, container, { getMode: () => "stylebook" });
    caretInto(a, 1);
    deliver({ kind: "resumeCaret", path: null });
    expect(window.getSelection()!.rangeCount).toBe(1);
  });
});
