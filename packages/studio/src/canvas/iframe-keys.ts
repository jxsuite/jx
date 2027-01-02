/// <reference lib="dom" />
/**
 * In-iframe keyboard forwarding — one authority, synced from the host's keymap.
 *
 * Studio's chords are dispatched against the EDITOR document, so once focus moves into the canvas
 * iframe (a click selects a node there) nothing the parent binds fires. This captures the
 * keystrokes the parent actually wants, prevents their default, and posts a flattened event the
 * host re-dispatches into its own registry.
 *
 * **Which keystrokes those are is no longer written down here.** It used to be, in three
 * hand-maintained lists — eight bare keys, four "the editor owns these" chords, three "the browser
 * owns these" chords — kept beside a registry that already knew the answer, and they disagreed with
 * it in both directions:
 *
 * - **⌘A was forwarded AND prevented.** No record binds it, so the host claimed nothing and select-
 *   all did nothing — while the `preventDefault` had already suppressed the browser's own, so a
 *   writer mid-sentence could not select their paragraph either. Two ways of doing nothing.
 * - **⌘B was withheld**, on the list's stated assumption that "the editing engine implements it
 *   itself". It does not: `editor/inline-edit.ts`'s keydown listener is attached to the BLOCK while
 *   the editing host is the canvas container, so it never fires, and `canvas/editable-actions.ts`
 *   rejects the browser's native `formatBold` because Jx owns its own markup. Bold in the canvas
 *   did nothing at all, under a toolbar advertising ⌘B.
 *
 * So the frame is told the table instead ({@link ParentToIframe} `keymap`), and answers the
 * question by RESOLVING: pick the scope stack the host would pick, and forward iff some scope in it
 * claims the chord. Everything the three lists encoded falls out of that, without being encoded:
 *
 * - The clipboard trio is bound at `canvas` scope only (`editor/context-menu.ts`), so with a caret
 *   session live the stack is `["caret", "global"]`, nothing claims ⌘C/⌘X/⌘V, and the browser's own
 *   copy of the selected TEXT happens — the old `CLIPBOARD_CHORDS` contract, derived rather than
 *   listed.
 * - The bare editing keys (Backspace, Enter, the arrows) are `canvas`-scoped for the same reason
 *   and behave the same way.
 * - `format.*` is `caret`-scoped, so ⌘B forwards exactly while a caret exists and the host posts
 *   `applyFormat` back — the path the toolbar's own buttons have always taken.
 * - Escape is `canvas`-scoped alone (`selection.selectParent`), so with a caret live it is neither
 *   forwarded nor prevented and the editing host dismisses the caret (`studio-ui-guidelines.md`
 *   §8.3), while with no caret it forwards and climbs to the parent. Do not "fix" it by adding a
 *   caret-scoped binding.
 *
 * The remaining local rule is a real one: a genuine `INPUT` / `TEXTAREA` / `SELECT` inside the
 * rendered page (an author's own form) keeps every keystroke, because Backspace and Enter are
 * canvas-bound and a resolved table would happily prevent them mid-field.
 *
 * Space is not a chord, so the table never forwards it. The pan it arms is reported on its own
 * terms ({@link startPanKeyReport}, studio.md §4.3).
 */

import { chordsFromEvent } from "../commands/keymap";

import type { KeyScope } from "../commands/levels";

import type { IframeChannel } from "./iframe-channel";
import { PAN_MODES } from "./iframe-protocol";
import type { IframeToParent, ParentToIframe, SerializedKey, SyncedChord } from "./iframe-protocol";

/**
 * The three scopes a canvas frame can ever be dispatching under.
 *
 * The host projects exactly these out of the keymap ({@link import("../commands/keymap").
 * chordsInScopes}) — narrower than "every scope", because the grid and code engines, the focused
 * dock and the palette are other surfaces entirely and their chords must not make a canvas swallow
 * a keystroke.
 */
export const FRAME_KEY_SCOPES = ["caret", "canvas", "global"] as const;

/**
 * Commands whose chords the frame never forwards, though their scope is on its stack.
 *
 * `pane.backToHome` holds bare Escape in the global scope, and it applies only to a view opened
 * beside a strip-less workspace's home (a media viewer, a comparison, `project.json` as Code), none
 * of which is a canvas frame. Projected into the table, it made every frame cancel Escape
 * mid-sentence too, where nothing else claims it, so an author's own `<dialog>` or popover in the
 * rendered page could no longer be dismissed with it.
 */
export const HOST_ONLY_COMMANDS: ReadonlySet<string> = new Set(["pane.backToHome"]);

/** The scope stack a caret session is in — app chords still fire, element-level ones do not. */
const CARET_STACK = ["caret", "global"] as const;
/** The stack with a selection but no caret: structural verbs are live. */
const CANVAS_STACK = ["canvas", "global"] as const;

/** The synced table, plus the platform the chords were computed for. */
export interface ForwardTable {
  mac: boolean;
  chords: readonly SyncedChord[];
}

/** An empty table — what the frame knows before the host's first `keymap` message arrives. */
export const NO_TABLE: ForwardTable = { chords: [], mac: false };

/** Whether `el` is a text-entry control in the RENDERED PAGE whose keystrokes are its own. */
function isPageTextEntry(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) {
    return false;
  }
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

/**
 * The scope stack this keystroke would be dispatched under, host-side.
 *
 * The same ladder as `commands/context.ts`'s `keyScopeStack`, minus the branches the frame cannot
 * be in: there is no modal and no focused dock inside the canvas, and the grid and code engines are
 * other editors entirely. Keeping the two in step is what makes the forwarding decision and the
 * dispatch decision the same decision.
 */
export function frameScopeStack(sessionLive: boolean): readonly KeyScope[] {
  return sessionLive ? CARET_STACK : CANVAS_STACK;
}

/** Undo and redo, as {@link chordsFromEvent} spells them. */
const HISTORY_CHORDS: ReadonlySet<string> = new Set(["mod+z", "mod+shift+z", "mod+y"]);

/** Whether `target` is an open entry field holding typing. */
function isTypedField(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-jx-field-typed]") !== null;
}

/**
 * Whether the parent's registry claims this keystroke.
 *
 * No chords from {@link chordsFromEvent} means a bare modifier — the start of every chord — and is
 * never forwarded.
 */
export function shouldForwardKey(
  e: KeyboardEvent,
  table: ForwardTable = NO_TABLE,
  sessionLive = false,
): boolean {
  if (isPageTextEntry(e.target)) {
    return false;
  }
  const chords = chordsFromEvent(e, table.mac);
  if (chords.length === 0) {
    return false;
  }
  /* An entry's field reaches the document only when the caret leaves it, so until then the
     browser's own undo is the one that holds the typing (studio.md §22.5). */
  if (sessionLive && chords.some((chord) => HISTORY_CHORDS.has(chord)) && isTypedField(e.target)) {
    return false;
  }
  const stack = frameScopeStack(sessionLive);
  return table.chords.some((entry) => chords.includes(entry.chord) && stack.includes(entry.scope));
}

/** Flatten a KeyboardEvent to the structured-cloneable subset the bridge carries. */
export function serializeKey(e: KeyboardEvent): SerializedKey {
  return {
    altKey: e.altKey,
    code: e.code,
    ctrlKey: e.ctrlKey,
    key: e.key,
    metaKey: e.metaKey,
    shiftKey: e.shiftKey,
  };
}

/**
 * Listen for the parent's chords on the iframe document, prevent their default, and forward them.
 * Returns a teardown function.
 *
 * Both accessors are read PER KEYSTROKE, never captured: the table is replaced whenever the author
 * rebinds a key, and the session comes and goes under the same listener.
 */
export function startKeyForwarding(
  channel: IframeChannel<IframeToParent, ParentToIframe>,
  doc: Document = document,
  isSessionLive: () => boolean = () => false,
  getTable: () => ForwardTable = () => NO_TABLE,
): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (!shouldForwardKey(e, getTable(), isSessionLive())) {
      return;
    }
    e.preventDefault();
    channel.post({ event: serializeKey(e), kind: "forwardKey" });
  };
  doc.addEventListener("keydown", onKey, true);
  return () => doc.removeEventListener("keydown", onKey, true);
}

/**
 * Whether this keydown is a Space the frame reports for the stage pan: bare, unclaimed, and in a
 * pan/zoom render with no caret session and no author's form field under it.
 */
export function shouldReportPanKey(e: KeyboardEvent, sessionLive: boolean, mode: string): boolean {
  if (e.key !== " " || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing) {
    return false;
  }
  return !isPageTextEntry(e.target) && !sessionLive && PAN_MODES.has(mode);
}

/**
 * Report Space holds and releases to the host. Registered after {@link startKeyForwarding}, so a
 * rebinding on Space is forwarded and prevented first. Returns a teardown function.
 */
export function startPanKeyReport(
  channel: IframeChannel<IframeToParent, ParentToIframe>,
  doc: Document = document,
  isSessionLive: () => boolean = () => false,
  getMode: () => string = () => "design",
): () => void {
  let reported = false;
  const release = () => {
    if (reported) {
      reported = false;
      channel.post({ held: false, kind: "panKey" });
    }
  };
  const onDown = (e: KeyboardEvent) => {
    if (!shouldReportPanKey(e, isSessionLive(), getMode())) {
      return;
    }
    e.preventDefault();
    if (!reported) {
      reported = true;
      channel.post({ held: true, kind: "panKey" });
    }
  };
  const onUp = (e: KeyboardEvent) => {
    if (e.key === " ") {
      release();
    }
  };
  const win = doc.defaultView;
  doc.addEventListener("keydown", onDown, true);
  doc.addEventListener("keyup", onUp, true);
  win?.addEventListener("blur", release);
  return () => {
    doc.removeEventListener("keydown", onDown, true);
    doc.removeEventListener("keyup", onUp, true);
    win?.removeEventListener("blur", release);
  };
}
