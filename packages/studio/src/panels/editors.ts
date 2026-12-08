/// <reference lib="dom" />
/**
 * The Logic dock's CODE surface — the Monaco function-body editor and its state-scope completions.
 *
 * It used to take over the canvas: `renderFunctionEditor` cleared `canvasWrap`, dropped every
 * canvas panel and mounted Monaco over the stage, so the page whose handler you were writing was
 * the one thing you could not see while writing it. It is a surface of the Bottom dock's **Logic**
 * tab now (§16.3); `panels/formula-workspace.ts` owns that tab's record and calls the two exports
 * below — {@link syncFunctionEditor} from the panel's `afterRender`, and
 * {@link closeFunctionEditor} for its Close. The container is no longer one of them: the Logic tab
 * is a Jx document (`surfaces/logic-workspace.json`) and it draws the empty
 * {@link CODE_HOST_SELECTOR} node itself: an island, as studio-ui-guidelines.md §9.4 defines one.
 * The canvas keeps rendering the page underneath the dock; `canvas/canvas-render.ts` no longer
 * knows this surface exists.
 *
 * **The mount is driven by the DOM, not by a render call.** A dock tab's body is re-rendered
 * whenever anything it reads changes, and a repaint will happily replace the container element out
 * from under a live Monaco instance (switching to the formula surface and back does exactly that).
 * So `syncFunctionEditor` asks the one question that matters — is the editor I hold still inside
 * the container I was just handed? — and rebuilds when the answer is no. Re-checking the target
 * string alone, which is all the takeover ever did, would have left a detached editor holding the
 * user's unsaved body.
 *
 * **The move changed the REPAINT rate, not just the teardown rate, and the repaint is the one that
 * runs with the user's hands on the keyboard.** The dock's `afterRender` effect tracks every badge
 * in the strip — Problems' count, Activity's running list, Source Control's file count, which git
 * polls every 30 seconds — so this module's sync runs on events that have nothing to do with the
 * code surface. Every write below therefore asks `services/monaco-buffer.ts` whether the buffer has
 * moved on first. Identity ("is this still the same editor?") is the OTHER question, still asked
 * where it applies, and it is passed by a repaint into a live editor mid-word.
 */

import type * as monaco from "monaco-editor";
import { loadMonaco, mountStillWanted } from "../services/monaco-lazy";
import { monacoTheme } from "../shell";
import { isJsonObject, isString } from "@jxsuite/schema/guards";

import { getNodeAtPath } from "@jxsuite/schema/doc-ops";
import { renderOnly, updateUi } from "../store";
import { activeTab, tabIsLive } from "../workspace/workspace";
import { mutateUpdateDef, mutateUpdateProperty, transactDoc } from "../tabs/transact";
import { view } from "../view";
import { codeService, getFunctionArgs, setLintMarkers } from "../services/code-services";
import {
  BUFFER_COMMIT,
  bufferIsLive,
  bufferMovedOn,
  bufferWrites,
  cancelBufferWrites,
  commitBufferWrites,
} from "../services/monaco-buffer";
import { globalEntries, namedFormulaEntries } from "../ui/formula-catalog";
import { notify } from "../services/notify";
import type { NotifyOptions } from "../services/notify";
import { createTypeCheck, outsideOfDocument } from "../services/type-check";
import type { TypeCheckInit } from "../services/type-check";

import type { BufferWrites } from "../services/monaco-buffer";
import { noteTyping } from "../tabs/typing";
import type { OxLintDiagnostic } from "../services/code-services";
import type { ScriptSide } from "@jxsuite/schema/document-scripts";
import type {
  JsonValue,
  JxDocumentScripts,
  JxDocumentValue,
  JxElement,
} from "@jxsuite/schema/types";
import { projectState } from "../state";
import type { JxPath } from "../state";
import type { Tab } from "../tabs/tab";

/**
 * What the code surface can hold: a state entry's body, an event binding's body, or one of the
 * document's own modules (`spec.md` §23.2). The first two are function BODIES; the third is a whole
 * module, with imports and exports of its own, and that difference is why it is neither formatted
 * nor linted here: both of those wrap what they are given in a function.
 */
type EditingTarget =
  | { type: "def"; defName: string }
  | { type: "event"; path: JxPath; eventKey: string }
  | { type: "script"; side: ScriptSide };

/**
 * A document's `$script` with one side replaced. An emptied side is removed rather than kept as an
 * empty module, and a document left with neither side has no `$script` at all.
 *
 * @returns The new value, or `undefined` when nothing is left to hold.
 */
export function withScript(
  scripts: JxDocumentValue | undefined,
  side: ScriptSide,
  text: string,
): JxDocumentScripts | undefined {
  const next: JxDocumentScripts = {};
  if (isJsonObject(scripts)) {
    if (isString(scripts.client)) {
      next.client = scripts.client;
    }
    if (isString(scripts.server)) {
      next.server = scripts.server;
    }
  }
  if (text === "") {
    delete next[side];
  } else {
    next[side] = text;
  }
  return next.client === undefined && next.server === undefined ? undefined : next;
}

/** The Monaco instance plus the four fields this module hangs off it (declared in `../view`). */
type FunctionEditor = NonNullable<typeof view.functionEditor>;

/** Numbers the editors mounted this session, so each one's virtual file and Problems are its own. */
let typeCheckSeq = 0;

/**
 * What names a body to the type check: which body it is, where it sits in its document, and what to
 * call it in a Problem. Nothing for a target this module does not know.
 */
function typeCheckTarget(
  tab: Tab,
  editing: EditingTarget,
): Pick<Parameters<typeof createTypeCheck>[0], "key" | "label" | "target"> | null {
  if (editing.type === "def") {
    return {
      key: `${tab.id}:state/${editing.defName}`,
      label: `state.${editing.defName}`,
      target: { key: editing.defName, kind: "state" },
    };
  }
  if ("eventKey" in editing) {
    return {
      key: `${tab.id}:${editing.path.join("/")}.${editing.eventKey}`,
      label: editing.eventKey,
      target: { eventKey: editing.eventKey, kind: "event", path: editing.path },
    };
  }
  return null;
}

/**
 * The body `editing` names, read out of `tab`'s document.
 *
 * The tab is a PARAMETER, not `activeTab.value`. Every read and every write in this module is about
 * one document — the one whose editor is mounted — and the focused tab is only incidentally that
 * document.
 *
 * @param {Tab | null | undefined} tab
 * @param {EditingTarget | null | undefined} editing
 */
function getFunctionBody(tab: Tab | null | undefined, editing: EditingTarget | null | undefined) {
  const document = tab?.doc.document;
  // Read body off any object-shaped def (covers legacy entries without $prototype).
  const bodyOf = (def: JxDocumentValue | undefined) =>
    isJsonObject(def) && isString(def.body) ? def.body : "";
  if (editing?.type === "def") {
    return bodyOf(document?.state?.[editing.defName]);
  } else if (editing?.type === "event") {
    const node = getNodeAtPath(document!, editing.path);
    return node ? bodyOf(node[editing.eventKey]) : "";
  } else if (editing?.type === "script") {
    const scripts = document?.$script;
    const text = isJsonObject(scripts) ? scripts[editing.side] : undefined;
    return isString(text) ? text : "";
  }
  return "";
}

/**
 * Whether one entry of a "lint" answer is an oxlint diagnostic.
 *
 * The code service forwards oxlint's own `--format=json` output (`code-api.ts`), whose every
 * diagnostic carries a string `message` and `severity` and, where it points somewhere, a `labels`
 * array. Those are the members checked here; `setLintMarkers` reads the rest as optional.
 */
function isLintDiagnostic(value: unknown): value is OxLintDiagnostic {
  return (
    isJsonObject(value) &&
    isString(value.message) &&
    isString(value.severity) &&
    (value.labels === undefined || Array.isArray(value.labels))
  );
}

/** The entries of a "lint" answer that are oxlint diagnostics, in the order they came. */
function lintDiagnostics(entries: readonly JsonValue[]): OxLintDiagnostic[] {
  return entries.flatMap((entry) => (isLintDiagnostic(entry) ? [entry] : []));
}

/**
 * The element the Logic tab draws for Monaco to fill.
 *
 * `surfaces/logic-workspace.json` renders it and nothing inside it — the island contract of
 * studio-ui-guidelines.md §9.4 — so the code surface is addressed by `part` rather than by the
 * `.fw-code` class the lit takeover carried. It is a SELECTOR rather than an announced node on
 * purpose: this module mounts by asking the painted DOM what is there (see the header), and a node
 * announced by `onNodeCreated` is one reconcile step short of being in the page, which is exactly
 * the state an editor that measures its container must not be mounted into.
 */
export const CODE_HOST_SELECTOR = '[part="code-host"]';

/**
 * Create, re-target or tear down the Monaco instance for the Logic tab's current body.
 *
 * The panel's `afterRender` hook, so it runs against the DOM lit has just painted.
 *
 * @param {HTMLElement} host - The panel body element the Logic tab was rendered into.
 */
export function syncFunctionEditor(host: HTMLElement): void {
  const tab = activeTab.value;
  /* SAFETY: `editingFunction` is written only by openLogicTarget, and every caller that opens the
     function surface (formula.editDef, formula.editEvent, formula.editScript, the Data panel, the
     Logic tab's Open) passes `{ type: "def", defName }`, `{ type: "event", path, eventKey }` or
     `{ type: "script", side }`, exactly the three EditingTarget members. */
  const editing = tab?.session.ui.editingFunction as EditingTarget | null | undefined;
  const container = editing && tab ? host.querySelector<HTMLElement>(CODE_HOST_SELECTOR) : null;
  if (!container || !tab || !editing) {
    // Either nothing is open in the code surface, or the formula surface is showing: whichever
    // Monaco instance we hold is detached DOM, and holding it leaks a model plus its listeners.
    disposeFunctionEditor();
    return;
  }

  const current = view.functionEditor;
  const attached = Boolean(current && container.contains(current.getDomNode()));
  /* THE TAB IS HALF OF THE IDENTITY, and the half that used to be missing.
     `_editingTarget` is a JSON string built from the target alone, and the ordinary target
     `{"eventKey":"onclick","path":["children",0],"type":"event"}` is the SAME string for the first
     button on any two pages. Two tabs whose strings match would take this branch across a tab
     switch, keeping an editor whose buffer holds the OTHER document's handler — and, once the
     buffer is ahead, keeping it without even re-syncing. Comparing the tab by identity turns that
     into the rebuild it always was. */
  if (
    current &&
    attached &&
    current._editingTab === tab &&
    current._editingTarget === JSON.stringify(editing)
  ) {
    /* THE RE-SYNC, and the one thing it is not allowed to do.
       This branch exists for the edit that arrives from somewhere else — an undo, a collaborator,
       a rename that rewrote the body — and its job is to show it. The comparison it makes is
       "buffer ≠ document", which is ALSO true of every keystroke between a keypress and the 500ms
       commit; resolving that in the document's favour reverts what is being typed. And because the
       dock repaints on Problems counts, Activity and a 30-second git poll, that window is hit by
       events the author never connected to their editor: the word half-finished under the cursor
       jumps back to what it was a moment ago, for no reason they can see.
       `bufferMovedOn` is the difference between the two cases. An edit from elsewhere lands while
       the buffer is settled; a keystroke does not. */
    const body = getFunctionBody(tab, editing);
    if (!bufferMovedOn(current) && current.getValue() !== body) {
      current._ignoreNextChange = true;
      current.setValue(body);
      // The buffer just took the DOCUMENT's text, so the two agree again. Declared rather than
      // Inferred: clause 3 is a fact the writer owns, and this write is the one that clears it.
      current._writes?.markSettled();
    }
    return;
  }

  disposeFunctionEditor();
  container.textContent = "";
  const body = getFunctionBody(tab, editing);
  const args = getFunctionArgs(editing, tab.doc.document);
  void mountFunctionEditor(container, tab, editing, body, args);
}

/**
 * Drop the function editor, its model, and the debounced work armed over it. Safe to call when
 * there is nothing to drop.
 *
 * **What happens to the armed commit is the whole correctness of the teardown.** Monaco's
 * `dispose()` runs `_detachModel()`, and `CodeEditorWidget.getValue()` opens with `if
 * (!this._modelData) return "";`. A disposed editor therefore answers the EMPTY STRING, not the
 * buffer it was holding. The mount arms a 500ms timer that reads `getValue()` and writes it into
 * the document, so every surviving timer was a scheduled deletion of the user's handler:
 *
 * - Type, then click Problems / the dock's × / ⌘\ to another pane — `syncFunctionEditor` disposes
 *   synchronously, and half a second later the body is `""` and the tab is dirty.
 * - Worse, click **Close** — `closeFunctionEditor` writes the correct body, disposes, and the orphan
 *   timer overwrites that correct write with `""`. The action that exists to save the work was the
 *   one that destroyed it.
 *
 * The takeover never saw this because it was torn down by exactly one thing (closing it, which
 * happened to be slower than the debounce). A dock tab is torn down by five, four of them new with
 * the pane grid (§18). Handling it here rather than guarding inside each callback is deliberate: a
 * guard on "is this still the current editor?" is passed by a timer that fires after a REMOUNT.
 *
 * **But cancelling alone is the same loss with the alarm switched off.** The armed commit IS the
 * last half-second of typing; dropping it means the pre-typing body survives instead of an empty
 * one, and `doc.dirty` stays `false`, so nothing anywhere says an edit went missing. Five ways out
 * of the surface measured as silent loss — switching the dock tab, opening another target, opening
 * a formula through `openLogicTarget`, collapsing the dock, and a same-target switch to another
 * TAB. {@link commitBufferWrites} reads the buffer while it is still alive, writes it to the tab it
 * was mounted for, and only then drops what is left. The order is the fix, not the call.
 *
 * **Seven, and the last two are not this function's.** ⌘W / the tab × and quitting destroy the TAB:
 * `closeTab` deletes it from `workspace.tabs` before any repaint reaches this disposer, so the
 * commit flushed here finds `tabIsLive(tab) === false` and correctly writes nothing. Those two are
 * fixed at the gate that decides — `services/monaco-buffer.ts`'s `commitTabBuffers` runs the commit
 * while the tab is still open, and `tabBufferUnsaved` answers for typing no commit could land.
 *
 * **AND THE COMMIT IS ALLOWED TO FAIL, at which point this is a deletion.** The collab freeze
 * refuses the body write outright; a collaborator deleting the element the handler hangs off leaves
 * `editing.path` resolving to nothing. Either way `commitBufferWrites` returns false, and the very
 * next line detaches the model — so `buffersForTab` stops finding the buffer and `tabBufferUnsaved`
 * goes back to answering "nothing to lose" about text that no longer exists anywhere.
 *
 * Refusing the teardown is not on offer here, which is why the answer is a message rather than a
 * bail-out: every caller is a repaint or a mode transition that has ALREADY replaced the container
 * (the dock's `afterRender`, `closeFunctionEditor`'s tail), so keeping the instance would keep a
 * live Monaco bound to detached DOM — the leak `syncFunctionEditor` exists to close, and an editor
 * the author cannot see or reach is not a rescued edit. `closeFunctionEditor` is where a refusal
 * DOES keep the surface, because it is a gesture and the surface is still standing.
 */
export function disposeFunctionEditor(): void {
  const editor = view.functionEditor;
  if (editor) {
    commitBufferWrites(editor, "logic");
    editor._typeCheck?.dispose();
    editor.dispose();
    view.functionEditor = null;
  }
}

/**
 * The one way a body is written into a document, bound to the tab and target it is for.
 *
 * Two callers used to carry their own copy of this def/event branch — the 500ms commit and the
 * Close — and each resolved the tab it wrote to at CALL time, through `activeTab.value`. That is
 * "whatever is focused now", which is the tab the buffer came from only when nothing happened in
 * between. Bound here instead, at mount, so the two cannot answer differently and neither can
 * answer with a document the buffer was never filled from.
 *
 * `tabIsLive` rather than "is it active": the write belongs to its tab whether or not that tab is
 * the one on screen, and a tab that has been CLOSED is the one case where the write must not happen
 * at all — nothing would ever read it, and `transactDoc` would still push history and dirty a
 * document the user has already dismissed.
 *
 * **A WRITE IS ALLOWED TO BE REFUSED, and the buffer has to hear about it.** `transactDoc` consults
 * the collab gate, which under the source-canonical freeze blocks every structural edit including
 * the lock holder's own — so this returns having changed nothing. Settling the buffer anyway told
 * `tabBufferUnsaved` (and therefore `shouldWarnOnClose` and `hasUnsavedTabs`) that the document had
 * been given the author's text when it had not, and every subsequent close discarded it without a
 * word. So the settle is conditional on the write LANDING, and the answer is handed back to the
 * caller: the debounce has nothing useful to do with it (the gate raises its own keyed toast on
 * every refusal), but the Close does — see {@link closeFunctionEditor} — and so does every
 * disposer, through `commitBufferWrites`.
 *
 * **Three ways it does not land, not one.** The tab is gone; the collab gate refuses; or the node
 * `editing.path` names has been deleted out from under the open editor, in which case there is no
 * coordinate to write to at all.
 *
 * @param {Tab} tab - The document this buffer was filled from.
 * @param {EditingTarget} editing - The def or event binding inside it.
 * @param {BufferWrites} [writes] - The buffer's debounce holder, when there is a buffer: a
 *   completed write is precisely what settles clause 3.
 * @returns {(body: string) => boolean} True when the body reached the document.
 */
function bodyWriter(tab: Tab, editing: EditingTarget, writes?: BufferWrites) {
  return (newBody: string): boolean => {
    if (!tabIsLive(tab)) {
      return false;
    }
    let wrote = false;
    if (editing.type === "def") {
      wrote = transactDoc(tab, (t) => mutateUpdateDef(t, editing.defName, { body: newBody }));
    } else if (editing.type === "script") {
      // The whole `$script` is one value of the root, written as one undo step. The canvas does not
      // Draw from it until the document is saved (`canvas/canvas-scripts.ts`).
      wrote = transactDoc(tab, (t) =>
        mutateUpdateProperty(
          t,
          [],
          "$script",
          withScript(t.doc.document.$script, editing.side, newBody),
        ),
      );
    } else {
      const node = getNodeAtPath(tab.doc.document, editing.path);
      /* THE ELEMENT THE HANDLER HANGS OFF CAN GO WHILE THE EDITOR IS OPEN — a collaborator's
         delete arriving over the wire, or the author's own ⌘Z. `editing.path` then resolves to
         nothing, and `mutateUpdateProperty` read `getNodeAtPath(...)[key]` straight through it:
         `undefined is not an object`, thrown out of the 500ms commit and, through
         `commitBufferWrites`, out of the dock panel's `afterRender`.
         There is no coordinate left to write the body to, so the honest answer is that the write
         did not happen. Reporting it as a success would settle the buffer and tell every close
         gate the document had been given text that has nowhere to be. */
      if (!node) {
        return false;
      }
      const current = node[editing.eventKey] || {};
      /* SAFETY: an `on*` key holds an event binding, which the schema makes an object (a `$ref`, a
         function def or an expression def), so the spread copies that binding's fields; `|| {}`
         covers a key with no binding yet. */
      wrote = transactDoc(tab, (t) =>
        mutateUpdateProperty(t, editing.path, editing.eventKey, {
          ...(current as object),
          $prototype: "Function",
          body: newBody,
        }),
      );
    }
    // The document now holds what the buffer holds — clause 3 is cleared by the write that made it
    // True, not by a timer expiring, and never by a write that was refused.
    if (wrote) {
      writes?.markSettled();
    }
    return wrote;
  };
}

/**
 * Close the code surface: write what is in the buffer back as written, and clear the target.
 *
 * The write is the reason the Close is a real one rather than a tab switch. It lived in `studio.ts`
 * beside the pane context bar's crumb, which was its only caller; the Logic tab's Close is the
 * second, and a body-saving routine that two surfaces call belongs beside the editor whose buffer
 * it reads.
 *
 * **The body is stored as written.** A body may be TypeScript (`spec.md` §23.1), and the Close used
 * to minify it first, which deletes the types; compiled output is still minified. With no round
 * trip the Close is synchronous, so nothing can retarget or tear the editor down between reading
 * the buffer and writing it.
 *
 * **The write goes through the editor's own `_commitBody`, not through the focused tab.** That
 * writer was bound at mount to the tab and target this buffer belongs to, so the Close and the
 * debounce cannot land in different places. An editor handle this module did not mount carries no
 * writer, and then the only meaning the gesture has left is its own tab and its own target — the
 * same {@link bodyWriter}, bound to those.
 *
 * **AND THE WRITE CAN BE REFUSED, in which case there is nothing left to close over.** Under the
 * source-canonical freeze the collab gate blocks the body commit. A refusal therefore keeps the
 * surface exactly as it is (the text stays on screen, the target stays open) and says why, once,
 * through the same Problems/toast channel every other failed write uses. Nothing is re-armed: the
 * buffer is still marked typed, so the close and quit gates already know the work exists.
 */
export function closeFunctionEditor(): void {
  const tab = activeTab.value;
  /* SAFETY: `editingFunction` is written only by openLogicTarget, whose callers pass one of the
     three EditingTarget shapes (see syncFunctionEditor). */
  const editing = tab?.session.ui.editingFunction as EditingTarget | null | undefined;
  if (!tab || !editing) {
    return;
  }
  const editor = view.functionEditor;
  if (editor) {
    const currentCode = editor.getValue();
    // The armed commit would only replay this same text; the Close writes it now.
    cancelBufferWrites(editor);
    const write = editor._commitBody ?? bodyWriter(tab, editing);
    if (!write(currentCode)) {
      const options: NotifyOptions = { key: "logic.close-refused", source: "Logic" };
      if (tab.documentPath) {
        options.path = tab.documentPath;
      }
      notify.warn(
        "The handler could not be saved — source editing holds this document. Your code is still in the editor.",
        options,
      );
      return;
    }
    disposeFunctionEditor();
  }
  updateUi(activeTab.value, "editingFunction", null);
}

/**
 * Whether the mount started for `container` / `tab` / `editing` is still the one the app wants.
 *
 * The three clauses `services/monaco-lazy.ts` states, spelled for this surface: the container is
 * still in the document, no other mount has already produced the editor, and the dock still wants
 * exactly this tab and this target. Asked AFTER the Monaco load, because that load is a cold
 * dynamic import of 12.6 MB and the user has hundreds of milliseconds to close the surface,
 * retarget it or switch tabs inside it — each of which used to end with a live editor nobody could
 * reach, assigned to `view.functionEditor` where the next sync would overwrite the handle rather
 * than dispose it.
 *
 * `activeTab.value === tab` covers the tab having been closed as well as merely left: a closed tab
 * is nobody's active tab, and the dock only ever shows the active one's target.
 */
function functionMountWanted(container: HTMLElement, tab: Tab, editing: EditingTarget): boolean {
  return mountStillWanted(container, view.functionEditor, () => {
    const current = activeTab.value;
    return (
      current === tab &&
      JSON.stringify(current.session.ui.editingFunction ?? null) === JSON.stringify(editing)
    );
  });
}

/**
 * Create the function-body editor once Monaco has loaded.
 *
 * The container is in the DOM when this is called and the target is current — but neither is still
 * guaranteed on the far side of the `await`, which is why {@link functionMountWanted} is asked
 * again there. Nothing else covers it: `syncFunctionEditor` runs from the dock's `afterRender`, so
 * it cannot see a mount that has not produced an editor yet.
 *
 * **`tab` is captured here and never re-read.** Everything below — the commit, the format
 * continuation, the lint continuations — names THIS tab, because a buffer belongs to the document
 * it was filled from and to no other. Resolving through `activeTab.value` at callback time meant
 * the 500ms commit addressed whatever tab was focused when the timer fired: open `a.json`, Edit
 * Event Handler on `children[0].onclick`, open `b.json`, same handler, type one character in A and
 * click B's tab inside the window, and B's handler was replaced by A's buffer while A never
 * received the edit at all.
 */
async function mountFunctionEditor(
  editorContainer: HTMLElement,
  tab: Tab,
  editing: EditingTarget,
  body: string,
  args: string[],
): Promise<void> {
  const monacoNs = await loadMonaco();
  if (!functionMountWanted(editorContainer, tab, editing)) {
    return;
  }
  // Completions used to register at studio startup, which would now await the lazy load and undo it.
  // The editor is the only surface they serve, and the registration is idempotent.
  void registerFunctionCompletions();
  const editor: FunctionEditor = monacoNs.editor.create(editorContainer, {
    automaticLayout: true,
    fontFamily: "'JetBrains Mono', 'SF Mono', 'Fira Code', 'Consolas', monospace",
    fontSize: 12,
    language: "typescript",
    lineNumbers: "on",
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    tabSize: 2,
    theme: monacoTheme(),
    value: body,
    wordWrap: "on",
  });
  editor._editingTarget = JSON.stringify(editing);
  editor._editingTab = tab;
  const writes = bufferWrites(editor);

  // The writer this buffer will use for the rest of its life, bound to the tab and target it was
  // Mounted for. The debounce below and `closeFunctionEditor` both go through it.
  editor._commitBody = bodyWriter(tab, editing, writes);
  view.functionEditor = editor;

  /* Type errors (`studio.md` §16.7): the body is checked in a file of its own that declares `state`,
     and the findings are drawn on this buffer beside the syntax errors Monaco reports. The answer
     is wanted only while this editor is the one mounted and still holds the text it was asked
     about, which is the same test the lint's answer is held to. */
  const checked = typeCheckTarget(tab, editing);
  if (checked) {
    typeCheckSeq += 1;
    const init: TypeCheckInit = {
      ...checked,
      /* SAFETY: a tab's document is a Jx element; the mutable view only adds the editing methods. */
      document: () => (tabIsLive(tab) ? (tab.doc.document as JxElement) : null),
      editor,
      id: `fn${typeCheckSeq}`,
      outside: () => outsideOfDocument(tab.documentPath, projectState?.projectConfig),
      wanted: (code) =>
        view.functionEditor === editor &&
        tabIsLive(tab) &&
        bufferIsLive(editor) &&
        editor.getValue() === code,
    };
    if (tab.documentPath) {
      init.path = tab.documentPath;
    }
    const typeCheck = createTypeCheck(init);
    editor._typeCheck = typeCheck;
    void typeCheck.run(body);
  }

  let lintGen = 0;

  /* A MODULE IS NEITHER FORMATTED NOR LINTED HERE. Both services wrap what they are given in a
     function with the body's parameters, which is what a body is and what a module is not: an
     `import` or an `export` inside a function is a syntax error, so the formatter would refuse the
     text and the lint would report its first line. Monaco's own syntax check still reads it as the
     module it is. */
  if (editing.type === "script") {
    editor.onDidChangeModelContent(() => {
      if (editor._ignoreNextChange) {
        editor._ignoreNextChange = false;
        return;
      }
      writes.markTyped();
      noteTyping(tab.id);
      writes.arm(BUFFER_COMMIT, 500, () => {
        editor._commitBody?.(editor.getValue());
        renderOnly("leftPanel");
      });
    });
    return;
  }

  // Format on open — show pretty-printed code, then run initial lint.
  //
  // Both continuations address `editor`, not `view.functionEditor`. That handle is a variable, and
  // A code service round-trip is long enough to retarget twice: it names whatever is mounted NOW,
  // So answering a stale request through it wrote one def's formatted body into another def's
  // Editor. `editor` is the instance the request was made FOR, and the identity check is how a
  // Request that outlived it says nothing at all.
  //
  // Identity is where that reasoning STOPPED, and the common case is the one it misses: no
  // Retarget happened, so the guard passes — and a cold format round trip is long enough to type
  // Into. What lands is the formatting of the body as it was BEFORE those keystrokes, on top of
  // Them. `body` is what the request was computed from, so passing it as `expected` is the whole
  // Difference between "still the same editor" and "still the same text".
  void codeService("format", { args, code: body }).then((result) => {
    if (
      result?.code != null &&
      view.functionEditor === editor &&
      tabIsLive(tab) &&
      !bufferMovedOn(editor, body)
    ) {
      editor._ignoreNextChange = true;
      editor.setValue(result.code);
      /* AND SAY SO, or the next repaint un-formats it in front of the author.
         This text did not come from the document and is deliberately never committed to it, so the
         buffer is now ahead. Inferred from the debounce it would read as "settled" — `setValue`
         sets `_ignoreNextChange`, the change handler returns before it can arm anything — and the
         re-sync branch would resolve the difference in the document's favour. With the dock
         repainting on the Problems badge, on Activity and on a 30-second git poll, "Format on open"
         visibly undid itself within seconds of every open. */
      writes.markAhead();
      // The text moved, and so did every position a finding was drawn at.
      void editor._typeCheck?.run(result.code);
    }
  });
  void codeService("lint", { args, code: body }).then((result) => {
    if (
      result?.diagnostics &&
      view.functionEditor === editor &&
      tabIsLive(tab) &&
      bufferIsLive(editor)
    ) {
      setLintMarkers(editor, lintDiagnostics(result.diagnostics));
    }
  });

  editor.onDidChangeModelContent(() => {
    if (editor._ignoreNextChange) {
      editor._ignoreNextChange = false;
      return;
    }

    // A keystroke. The buffer is ahead of the document from this instant until the commit lands —
    // Stated as a fact rather than left to be read off the timer, because the timer is only ONE of
    // The ways a buffer gets ahead and the other one is invisible to it. `markTyped` rather than
    // `markAhead`: this text is the AUTHOR'S, so it is also the text a close would destroy, and
    // Format-on-open's (below) is not. Noted for Save too, so it is enabled ahead of the commit.
    writes.markTyped();
    noteTyping(tab.id);

    writes.arm(BUFFER_COMMIT, 500, () => {
      editor._commitBody?.(editor.getValue());
      renderOnly("leftPanel");
    });

    writes.arm("types", 750, () => {
      void editor._typeCheck?.run(editor.getValue());
    });

    writes.arm("lint", 750, () => {
      lintGen += 1;
      const gen = lintGen;
      const currentCode = editor.getValue();
      void codeService("lint", { args, code: currentCode }).then((result) => {
        // `lintGen` is per-MOUNT, so it can only order this editor's own requests; a remount
        // Starts a fresh generation that a stale closure's `gen` still matches. The identity check
        // Is the half that spans mounts, and the tab is the half that spans documents.
        if (
          gen !== lintGen ||
          view.functionEditor !== editor ||
          !tabIsLive(tab) ||
          !bufferIsLive(editor)
        ) {
          return;
        }
        if (result?.diagnostics) {
          setLintMarkers(editor, lintDiagnostics(result.diagnostics));
        }
      });
    });
  });
}

// Register the Monaco completion provider for state scope variables (once)
export async function registerFunctionCompletions() {
  if (view._completionRegistered) {
    return;
  }
  view._completionRegistered = true;
  const monacoNs = await loadMonaco();
  monacoNs.languages.registerCompletionItemProvider("typescript", {
    provideCompletionItems(model, position) {
      if (!activeTab.value) {
        return { suggestions: [] };
      }
      const defs = activeTab.value.doc.document.state || {};
      const word = model.getWordUntilPosition(position);
      const range = {
        endColumn: word.endColumn,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        startLineNumber: position.lineNumber,
      };

      // Named-formula catalog metadata enriches their completions with documentation.
      const formulaDocs = new Map(namedFormulaEntries(defs).map((e) => [e.name, e.description]));

      const suggestions: monaco.languages.CompletionItem[] = Object.entries(defs).map(
        ([key, def]) => {
          let kind = monacoNs.languages.CompletionItemKind.Variable;
          // A primitive or array entry carries neither field, which is what reading them off it gave.
          const prototype = isJsonObject(def) ? def.$prototype : undefined;
          const handler = isJsonObject(def) ? def.$handler : undefined;
          if (prototype === "Function" || handler || formulaDocs.has(key)) {
            kind = monacoNs.languages.CompletionItemKind.Function;
          } else if (prototype) {
            kind = monacoNs.languages.CompletionItemKind.Property;
          }
          const item: monaco.languages.CompletionItem = {
            insertText: `state.${key}`,
            kind,
            label: `state.${key}`,
            range,
          };
          const documentation = formulaDocs.get(key);
          if (documentation) {
            item.documentation = documentation;
          }
          return item;
        },
      );

      // Blessed pure globals from the formula catalog (Math.*, JSON.*, Object.*, …).
      for (const entry of globalEntries()) {
        suggestions.push({
          documentation: entry.description,
          insertText: `window.${entry.label}`,
          kind: monacoNs.languages.CompletionItemKind.Function,
          label: entry.label,
          range,
        });
      }
      return { suggestions };
    },
    triggerCharacters: ["."],
  });
}
