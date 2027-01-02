/**
 * Gap tests for src/editor/inline-edit.ts — rich-text commit conversion, formatting shortcuts,
 * paste/blur handling, and the slash-menu lifecycle (open/filter/select/dismiss).
 *
 * Inline-format is mocked so the ctrl+b/i/` shortcuts can be asserted directly;
 * normalizeInlineContent becomes a no-op, which leaves elementToJx output unchanged.
 */
import "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { JxMutableNode } from "@jxsuite/schema/types";
import { isString } from "@jxsuite/schema/guards";
import { neutralizeCopied } from "@jxsuite/markup/paste-policy";

const toggleInlineFormat = mock((_tag: string, _el: HTMLElement | null) => {});
void mock.module("../src/editor/inline-format.js", () => ({
  normalizeInlineContent: () => {},
  toggleInlineFormat,
}));

const {
  getActiveElement,
  handleSlashTrigger,
  isEditing,
  setInlineVocabulary,
  setSlashController,
  splitActiveBlock,
  startEditing,
  stopEditing,
} = await import("../src/editor/inline-edit");
const { dismissSlashMenu, isSlashMenuOpen, showSlashMenu } =
  await import("../src/editor/slash-menu");
// Inline-edit no longer hard-imports the slash menu (kept out of the slim iframe bundle) — wire the
// Real one here so the slash-command lifecycle tests drive it.
setSlashController({ dismiss: dismissSlashMenu, isOpen: isSlashMenuOpen, show: showSlashMenu });

// ─── Environment ──────────────────────────────────────────────────────────────

globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
  setTimeout(() => cb(0), 0);
  return 0;
};

const execCommand = mock((_cmd: string, _ui?: boolean, _value?: string) => true);
Object.assign(document, { execCommand });

async function flush(turns = 2) {
  for (let i = 0; i < turns; i++) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

interface CommitArgs {
  path: unknown;
  children: (JxMutableNode | string)[] | null;
  textContent: string | null;
}
interface InsertArgs {
  path: unknown;
  cmd: { tag: string };
  commitData: unknown;
}
interface SplitArgs {
  path: unknown;
  before: unknown;
  after: unknown;
}

let el: HTMLElement;
let commits: CommitArgs[];
let inserts: InsertArgs[];
let splits: SplitArgs[];
let endCount: number;

function edit(target: HTMLElement = el, path: (string | number)[] = ["children", 0]) {
  startEditing(target, path, {
    onCommit: (p, children, textContent) => commits.push({ children, path: p, textContent }),
    onEnd: () => {
      endCount += 1;
    },
    onInsert: (p, cmd, commitData) => inserts.push({ cmd, commitData, path: p }),
    onSplit: (p, before, after) => splits.push({ after, before, path: p }),
  });
}

function caretAt(node: Node, offset: number) {
  const sel = window.getSelection()!;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** A `paste` event whose clipboard holds `parts`, keyed by MIME type. */
function pasteEvent(parts: Record<string, string>): Event {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", {
    value: { getData: (type: string) => parts[type] ?? "" },
  });
  return e;
}

function keydown(target: HTMLElement, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init });
  target.dispatchEvent(event);
  return event;
}

/** The element child at `index`, failing the test when it is missing or a bare string. */
function elementAt(children: (JxMutableNode | string)[] | null, index: number): JxMutableNode {
  const child = children?.[index];
  if (child === undefined || isString(child)) {
    throw new Error(`expected an element child at ${index}`);
  }
  return child;
}

/**
 * The "/" gesture, as the EDITING HOST delivers it.
 *
 * These cases used to dispatch a keydown at the block, which is where the engine's listener was —
 * and where a keystroke never arrives, because for an ordinary block the editing host is the canvas
 * container. Every one of them passed against a trigger no author could reach. `handleSlashTrigger`
 * is the entry point the host calls now (`canvas/iframe-inline-edit.ts` listens on the container),
 * so driving it is driving the real path.
 */
function slashKey(init: KeyboardEventInit = {}) {
  handleSlashTrigger(
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "/", ...init }),
  );
}

beforeEach(() => {
  document.body.innerHTML = "";
  el = document.createElement("p");
  el.textContent = "Hello";
  document.body.append(el);
  commits = [];
  inserts = [];
  splits = [];
  endCount = 0;
  toggleInlineFormat.mockClear();
  execCommand.mockClear();
});

afterEach(() => {
  if (isEditing()) {
    stopEditing();
  }
  dismissSlashMenu();
});

// ─── Commit conversion (elementToJx / domNodeToJx) ────────────────────────────

describe("commit conversion", () => {
  function commitWith(innerHTML: string) {
    edit();
    el.innerHTML = innerHTML;
    stopEditing();
    return commits[0];
  }

  test("empty element commits empty textContent", () => {
    const c = commitWith("");
    expect(c!.textContent).toBe("");
    expect(c!.children).toBeNull();
  });

  test("single text node commits as textContent", () => {
    const c = commitWith("plain words");
    expect(c!.textContent).toBe("plain words");
  });

  test("mixed content commits as children", () => {
    const c = commitWith("a<strong>x</strong>c");
    expect(c!.children).toEqual(["a", { tagName: "strong", textContent: "x" }, "c"]);
  });

  test("legacy formatting tags are mapped to semantic equivalents", () => {
    const c = commitWith("<b>b</b><i>i</i><s>s</s> t");
    expect(c!.children).toEqual([
      { tagName: "strong", textContent: "b" },
      { tagName: "em", textContent: "i" },
      { tagName: "del", textContent: "s" },
      " t",
    ]);
  });

  test("anchor href and title are preserved", () => {
    const c = commitWith('<a href="/docs" title="Docs">link</a> tail');
    const a = elementAt(c!.children, 0);
    expect(a.tagName).toBe("a");
    expect(a.attributes).toEqual({ href: "/docs", title: "Docs" });
    expect(a.textContent).toBe("link");
  });

  test("code elements keep only their text", () => {
    const c = commitWith("<code>let <b>x</b></code> w");
    expect(c!.children![0]).toEqual({ tagName: "code", textContent: "let x" });
  });

  test("nested inline elements recurse into children", () => {
    const c = commitWith("<strong>a<em>b</em></strong>x");
    expect(c!.children![0]).toEqual({
      children: ["a", { tagName: "em", textContent: "b" }],
      tagName: "strong",
    });
  });

  test("empty inline element commits empty textContent", () => {
    const c = commitWith("<span></span>x");
    expect(c!.children![0]).toEqual({ tagName: "span", textContent: "" });
  });

  test("comment nodes are dropped and split text is merged", () => {
    const c = commitWith("x<!--note-->y");
    expect(c!.textContent).toBe("xy");
    expect(c!.children).toBeNull();
  });
});

// ─── Formatting shortcuts, paste, blur ────────────────────────────────────────

describe("editing interactions", () => {
  test("the format chords are NOT this listener's — they are records", () => {
    /* This asserted that ⌘B/⌘I/⌘` reached `toggleInlineFormat` from here, and it passed against a
       listener bound to the block: a keystroke never arrives there, so the branch fired for nobody
       while the toolbar advertised the chord. The verbs are `format.*` records now, forwarded out
       of the frame and applied through `applyFormat` — one definition site — and a revived copy
       here would toggle bold twice per press. */
    edit();
    const chords = ["b", "i", "`", "k"].map((key) => keydown(el, key, { ctrlKey: true }));
    expect(toggleInlineFormat).not.toHaveBeenCalled();
    // Nothing here claimed the chord, and the block's content is exactly as it was.
    expect(chords.map((e) => e.defaultPrevented)).toEqual([false, false, false, false]);
    expect(el.innerHTML).toBe("Hello");
  });

  test("paste inserts plain text via execCommand", () => {
    edit();
    const e = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "clipboardData", {
      value: { getData: (type: string) => (type === "text/plain" ? "pasted!" : "") },
    });
    el.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "pasted!");
  });

  test("a rich paste keeps the copy's formatting, and schedules the commit with an input event", () => {
    edit();
    caretAt(el.firstChild!, 5);
    const inputs: string[] = [];
    el.addEventListener("input", (ev) => inputs.push(ev instanceof InputEvent ? ev.inputType : ""));
    const e = pasteEvent({ "text/html": "<b>bold</b>", "text/plain": "bold" });
    el.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(el.querySelector("strong")?.textContent).toBe("bold");
    expect(execCommand).not.toHaveBeenCalled();
    expect(inputs).toEqual(["insertFromPaste"]);
  });

  test("a plain session takes the paste as plain text, whatever the copy carries", () => {
    startEditing(
      el,
      ["children", 0],
      { onCommit: () => {}, onEnd: () => {}, onInsert: () => {}, onSplit: () => {} },
      { plainText: true },
    );
    caretAt(el.firstChild!, 5);
    el.dispatchEvent(pasteEvent({ "text/html": "<b>bold</b>", "text/plain": "bold" }));
    expect(el.querySelector("strong")).toBeNull();
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "bold");
  });

  /** Open a plain session on `el` and collect what it commits. */
  function startPlain(): (string | null)[] {
    const posted: (string | null)[] = [];
    startEditing(
      el,
      ["children", 0],
      {
        onCommit: (_path, _children, textContent) => posted.push(textContent),
        onEnd: () => {},
        onInsert: () => {},
        onSplit: () => {},
      },
      { plainText: true },
    );
    return posted;
  }

  test("a no-break space between two words does not stop later spaces being stored plain", () => {
    el.textContent = "10\u00A0km";
    const posted = startPlain();
    el.textContent = "10\u00A0km\u00A0 away";
    stopEditing();
    expect(posted).toEqual(["10\u00A0km  away"]);
  });

  test.each([
    // What Firefox and WebKit leave behind for typed spaces, and what is stored for it.
    ["room\u00A0 alpha", "room  alpha"],
    ["roo\u00A0 q\u00A0 m", "roo  q  m"],
    ["\u00A0lead and trail\u00A0", " lead and trail "],
    // A no-break space between two words is not one of those, so it is the author's.
    ["10\u00A0km away", "10\u00A0km away"],
  ])("a plain session stores the spaces an engine typed as plain spaces: %j", (typed, stored) => {
    const posted = startPlain();
    el.textContent = typed;
    stopEditing();
    expect(posted).toEqual([stored]);
  });

  test("a plain session leaves a value that already held a no-break space as it was typed", () => {
    el.textContent = "5\u00A0 kg";
    const posted = startPlain();
    el.textContent = "5\u00A0 kg net";
    stopEditing();
    expect(posted).toEqual(["5\u00A0 kg net"]);
  });

  test("a format's inline vocabulary limits what a rich paste keeps", () => {
    setInlineVocabulary(["em"]);
    try {
      edit();
      caretAt(el.firstChild!, 5);
      el.dispatchEvent(
        pasteEvent({ "text/html": "<b>bold</b> <i>it</i>", "text/plain": "bold it" }),
      );
      expect(el.querySelector("strong")).toBeNull();
      expect(el.querySelector("em")?.textContent).toBe("it");
    } finally {
      setInlineVocabulary(null);
    }
  });

  test("a blur does NOT end the block — the editing host outlives focus changes", async () => {
    // The parent's format toolbar takes focus across the frame boundary on every click; tearing the
    // Block down on blur is what used to make the toolbar unusable.
    edit();
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    el.dispatchEvent(new FocusEvent("blur"));
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    expect(isEditing()).toBe(true);
    expect(endCount).toBe(0);
    other.remove();
  });

  test("paste without clipboard data inserts an empty string", () => {
    edit();
    const e = new Event("paste", { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "");
  });
});

// ─── Enter / split ────────────────────────────────────────────────────────────

// Enter reaches the engine through the editing host's `beforeinput` chokepoint, which calls
// SplitActiveBlock — the keydown path is gone.
describe("splitActiveBlock guards", () => {
  test("returns false with no active block", () => {
    expect(splitActiveBlock()).toBe(false);
    expect(splits).toHaveLength(0);
  });

  test("returns false when there is no live selection to split at", () => {
    edit();
    window.getSelection()?.removeAllRanges();
    expect(splitActiveBlock()).toBe(false);
    expect(splits).toHaveLength(0);
  });

  test("a split releases the block WITHOUT committing it", () => {
    // The split writes both halves itself; a commit racing it would re-apply the pre-split text
    // Over the first half.
    edit();
    caretAt(el.firstChild!, 2);
    expect(splitActiveBlock()).toBe(true);
    expect(commits).toHaveLength(0);
    expect(isEditing()).toBe(false);
    expect(endCount).toBe(1);
  });
});

describe("splitActiveBlock", () => {
  test("split passes before and after content and ends editing", async () => {
    edit();
    caretAt(el.firstChild!, 2);
    splitActiveBlock();
    expect(splits.length).toBe(1);
    expect(splits[0]!.path).toEqual(["children", 0]);
    expect(splits[0]!.before).toEqual({ textContent: "He" });
    expect(splits[0]!.after).toEqual({ textContent: "llo" });
    expect(isEditing()).toBe(false);
    expect(endCount).toBe(1);
    expect(getActiveElement()).toBeNull();
  });

  test("split before an inline element keeps it in the after fragment", () => {
    el.innerHTML = "ab<em>cd</em>";
    edit();
    caretAt(el.firstChild!, 2); // End of "ab"
    splitActiveBlock();
    expect(splits[0]!.before).toEqual({ textContent: "ab" });
    expect(splits[0]!.after).toEqual({
      children: [{ tagName: "em", textContent: "cd" }],
    });
  });

  test("a lone span in the after fragment unwraps to text", () => {
    el.innerHTML = "ab<span>cd</span>";
    edit();
    caretAt(el.firstChild!, 2);
    splitActiveBlock();
    expect(splits[0]!.after).toEqual({ textContent: "cd" });
  });

  test("shift+Enter does not split", () => {
    edit();
    keydown(el, "Enter", { shiftKey: true });
    expect(splits.length).toBe(0);
    expect(isEditing()).toBe(true);
  });
});

// ─── Slash menu lifecycle ─────────────────────────────────────────────────────

describe("slash menu", () => {
  test("/ at the start of an empty block opens the menu", async () => {
    el.textContent = "";
    edit();
    caretAt(el, 0);
    slashKey();
    await flush();
    expect(isSlashMenuOpen()).toBe(true);
  });

  test("/ after a space opens the menu", async () => {
    el.textContent = "word ";
    edit();
    caretAt(el.firstChild!, 5);
    slashKey();
    await flush();
    expect(isSlashMenuOpen()).toBe(true);
  });

  test("/ after the space a browser types at the end of a run opens the menu", async () => {
    /* A contenteditable keeps the space typed at the end of text as U+00A0 until a letter follows,
       so the boundary before the slash is a no-break space, not the ASCII one tested above. */
    el.textContent = "word\u00A0";
    edit();
    caretAt(el.firstChild!, 5);
    slashKey();
    await flush();
    expect(isSlashMenuOpen()).toBe(true);
  });

  test("/ mid-word does not open the menu", async () => {
    edit();
    caretAt(el.firstChild!, 3);
    slashKey();
    await flush();
    expect(isSlashMenuOpen()).toBe(false);
  });

  test("typing after the slash filters the menu", async () => {
    el.textContent = "";
    edit();
    caretAt(el, 0);
    slashKey();
    await flush();

    el.textContent = "/he";
    caretAt(el.firstChild!, 3);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    // The menu is a listbox document now (`surfaces/slash-menu.json`), and it reconciles a couple
    // Of turns after the keystroke that narrowed it.
    await flush(3);
    const items = document.querySelectorAll('[part="option"]');
    expect(items.length).toBe(3); // Heading 1/2/3
  });

  test("deleting back past the slash dismisses the menu", async () => {
    el.textContent = "";
    edit();
    caretAt(el, 0);
    slashKey();
    await flush();
    expect(isSlashMenuOpen()).toBe(true);

    el.textContent = "x";
    caretAt(el.firstChild!, 1);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    expect(isSlashMenuOpen()).toBe(false);
  });

  test("selecting a command strips the /filter text and reports commit data", async () => {
    el.textContent = "intro ";
    edit();
    caretAt(el.firstChild!, 6);
    slashKey();
    await flush();

    el.textContent = "intro /hea";
    caretAt(el.firstChild!, 10);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    expect(isSlashMenuOpen()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));

    expect(inserts.length).toBe(1);
    expect(inserts[0]!.cmd.tag).toBe("h1");
    expect(inserts[0]!.path).toEqual(["children", 0]);
    expect(inserts[0]!.commitData).toEqual({ textContent: "intro " });
    expect(el.textContent).toBe("intro ");
    expect(isEditing()).toBe(false);
    expect(endCount).toBe(1);
    expect(isSlashMenuOpen()).toBe(false);
  });

  test("Escape dismisses the menu but keeps editing active", async () => {
    el.textContent = "";
    edit();
    caretAt(el, 0);
    slashKey();
    await flush();

    document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    expect(isSlashMenuOpen()).toBe(false);
    expect(isEditing()).toBe(true);
  });
});

/**
 * Makes `globalThis.navigator` report `platform`, which is what the chord reads on each keydown,
 * and returns the function that puts the navigator back.
 */
function reportPlatform(platform: string): () => void {
  const before = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { platform, userAgent: platform },
  });
  return () => {
    if (before) {
      Object.defineProperty(globalThis, "navigator", before);
    } else {
      Reflect.deleteProperty(globalThis, "navigator");
    }
  };
}

describe("the plain-paste chord", () => {
  /*
   * The chord is read for the platform `navigator` reports on each keydown, so each test states its
   * platform: Linux by default, and macOS only where a test says so.
   */
  let restorePlatform: () => void = () => {};
  beforeEach(() => {
    restorePlatform = reportPlatform("Linux x86_64");
  });
  afterEach(() => {
    restorePlatform();
  });

  test("Ctrl+Shift+V inserts a paste whose text reads as markup as typed words", () => {
    edit();
    caretAt(el.firstChild!, 5);
    keydown(el, "V", { ctrlKey: true, shiftKey: true });
    el.dispatchEvent(pasteEvent({ "text/html": "<b>bold</b>", "text/plain": "<b>bold</b>" }));
    expect(el.querySelector("strong")).toBeNull();
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "<b>bold</b>");
  });

  test("on macOS, Cmd+Shift+V is the chord and Ctrl+Shift+V is not", () => {
    const restoreMac = reportPlatform("MacIntel");
    try {
      edit();
      caretAt(el.firstChild!, 5);
      keydown(el, "V", { metaKey: true, shiftKey: true });
      el.dispatchEvent(pasteEvent({ "text/html": "<b>bold</b>", "text/plain": "<b>bold</b>" }));
      expect(el.querySelector("strong")).toBeNull();
      expect(execCommand).toHaveBeenCalledWith("insertText", false, "<b>bold</b>");
    } finally {
      restoreMac();
    }
  });

  test("on macOS, Ctrl+Shift+V is a rich paste, not the chord", () => {
    const restoreMac = reportPlatform("MacIntel");
    try {
      edit();
      caretAt(el.firstChild!, 5);
      keydown(el, "V", { ctrlKey: true, shiftKey: true });
      el.dispatchEvent(pasteEvent({ "text/html": "<b>bold</b>", "text/plain": "bold" }));
      expect(el.querySelector("strong")?.textContent).toBe("bold");
    } finally {
      restoreMac();
    }
  });

  test("off macOS, Cmd+Shift+V is a keystroke of its own, so the paste is rich", () => {
    edit();
    caretAt(el.firstChild!, 5);
    keydown(el, "V", { metaKey: true, shiftKey: true });
    el.dispatchEvent(pasteEvent({ "text/html": "<b>bold</b>", "text/plain": "bold" }));
    expect(el.querySelector("strong")?.textContent).toBe("bold");
  });

  test("the chord is read from the document, so a keydown on the host arms it for the block", () => {
    // An ordinary block's editing host is its container: the keydown targets that, not the block.
    const host = document.createElement("div");
    document.body.append(host);
    host.append(el);
    edit();
    caretAt(el.firstChild!, 5);
    keydown(host, "V", { ctrlKey: true, shiftKey: true });
    el.dispatchEvent(pasteEvent({ "text/html": "<b>bold</b>", "text/plain": "<b>bold</b>" }));
    expect(el.querySelector("strong")).toBeNull();
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "<b>bold</b>");
  });

  test("any other keydown on the host disarms the chord", () => {
    const host = document.createElement("div");
    document.body.append(host);
    host.append(el);
    edit();
    caretAt(el.firstChild!, 5);
    keydown(host, "V", { ctrlKey: true, shiftKey: true });
    keydown(host, "x");
    el.dispatchEvent(pasteEvent({ "text/html": "<b>bold</b>", "text/plain": "bold" }));
    expect(el.querySelector("strong")?.textContent).toBe("bold");
  });

  test("the plain paste splits a dollar-brace in the words, so pasted text opens no binding", () => {
    edit();
    caretAt(el.firstChild!, 5);
    keydown(el, "V", { ctrlKey: true, shiftKey: true });
    el.dispatchEvent(pasteEvent({ "text/plain": "${state.count}" }));
    expect(execCommand).toHaveBeenCalledWith(
      "insertText",
      false,
      neutralizeCopied("${state.count}"),
    );
    expect(neutralizeCopied("${state.count}")).not.toContain("${");
  });

  test("a key pressed after the chord disarms it, so a later paste is rich", () => {
    edit();
    caretAt(el.firstChild!, 5);
    keydown(el, "V", { ctrlKey: true, shiftKey: true });
    keydown(el, "Shift", { shiftKey: true });
    el.dispatchEvent(pasteEvent({ "text/html": "<b>bold</b>", "text/plain": "bold" }));
    expect(el.querySelector("strong")?.textContent).toBe("bold");
  });

  test("a plain Ctrl+V is a rich paste", () => {
    edit();
    caretAt(el.firstChild!, 5);
    keydown(el, "v", { ctrlKey: true });
    el.dispatchEvent(pasteEvent({ "text/html": "<b>bold</b>", "text/plain": "bold" }));
    expect(el.querySelector("strong")?.textContent).toBe("bold");
  });
});
