/// <reference lib="dom" />
/**
 * Shortcuts.ts — the pointer surface of the canvas, and the keyboard's one dispatcher.
 *
 * Two unrelated jobs share this file because they share the canvas element:
 *
 * 1. **Wheel, the middle-button and Space pans, and resize.** Unchanged: these are gestures over
 *    `canvasWrap`, not commands, and there is no chord to register them under.
 * 2. **Keyboard.** Formerly a 403-line `keydown` switch — twelve modifier chords and seven bare
 *    keys hand-matched against the canvas mode, with three blanket guards in front. It is now a
 *    dispatcher of about thirty lines: build the scope stack from the command context, hand the
 *    event to the registry, and `preventDefault()` iff a command claimed it.
 *
 * The three guards did not move, they were replaced by mechanisms that generalise:
 *
 * | Old guard                                              | Now                                     |
 * | ------------------------------------------------------ | --------------------------------------- |
 * | `if (isModalOpen()) return`                            | `modal.open` → the `palette`-only stack |
 * | `canvasMode === "grid" && !["o","p","s","w","z","Z"]…` | the `grid` stack (see `keyScopeStack`)  |
 * | the caret / text-input early return                    | the `caret` stack, which drops `canvas` |
 *
 * A chord whose command's `when` is false is deliberately NOT swallowed: `handleKeyEvent` returns
 * `undefined`, nothing calls `preventDefault`, and the key falls through to the browser. That is
 * how ↑/↓ still scroll a surface with no selection, and how ⌘Z reaches a text field's native undo
 * when no document is open.
 *
 * This file is also the definition site for the commands it implements — the clipboard trio, the
 * three zoom verbs and the four selection-navigation verbs — plus the implementations behind the
 * document- and selection-level records declared in `commands/defaults.ts`. Registration lives next
 * to the code that runs, so a chord and its behaviour cannot drift apart again.
 */

import { flushPendingEdits } from "../ui/pending-edits";
import { openInBrowserBlocked } from "../preview/browser-target";
import { isFunction, isNonNullObject } from "@jxsuite/schema/guards";
import { childIndex, childList, getNodeAtPath, parentElementPath, projectState } from "../store";
import { activeTab, workspace } from "../workspace/workspace";
import {
  allCanvasSurfaces,
  canvasModeOfPane,
  surfaceForPane,
  tabOfPane,
} from "../canvas/canvas-surface";
import type { CanvasSurface } from "../canvas/canvas-surface";
import { installCompositionGuard } from "./composition-guard";
import { STAGE_SELECTOR } from "../surfaces/pane-grid";
import { primarySelection } from "../tabs/selection";
import {
  mutateDuplicateNodes,
  mutateInsertNode,
  mutateRemoveNodes,
  redo,
  undo,
  transactDoc,
} from "../tabs/transact";
import {
  applyEditZoom,
  resetZoom,
  requestEditZoom,
  setEditZoom,
  setUserZoom,
  stageZoom,
} from "../canvas/canvas-utils";
import { openQuickSearch } from "../panels/quick-search";
import { inspectorTab } from "../panels/right-panel";
import { requestClose } from "../panels/tab-strip";
import { focusToastStack, inToastLayer, isPopoverOpen, layerHost } from "../ui/layers";
import { openDialogSurface } from "../surfaces/dialog";
import {
  DOCK_IDS,
  isDockOpen,
  persistDocks,
  requireNavigatorPanelId,
  setActivityTab,
  setDockCollapsed,
  shell,
} from "../shell";
import { focusRegionOf, REGION_FOR_FOCUS, resolveRegion } from "../ui/regions";
import { openedDocumentTab } from "../ui/keyboard-home";
import { getPlatform, hasPlatform } from "../platform";
import { notify, toasts } from "../services/notify";
import { panelFocusRoster } from "../panels/navigator-panels";
import { clipboardCommands, pasteNode } from "./context-menu";
import {
  isPanHeld,
  panStageBy,
  publishStageContext,
  setPanHeld,
  setPanning,
  spaceArmsPan,
  stageContextOf,
} from "../canvas/stage-pan";
import type { ShortcutPointerContext, StageContext } from "../canvas/stage-pan";

import { hasElementSelection, hasSelection, inCanvas, keyScopeStack } from "../commands/context";
import { defaultCommands } from "../commands/defaults";
import { setActiveRegistry } from "../commands/active-registry";
import { runReported } from "../commands/run-reported";
import { flushCanvasEdits, isCaretActive, pointerAnchor } from "../canvas/iframe-host";
import type { PointerAnchor } from "../canvas/iframe-host";
import type { Tab } from "../tabs/tab";
import type { CommandContext } from "../commands/context";
import type { CommandArgValues } from "../commands/command-args";
import type { PanelDock } from "../commands/levels";
import type { AnyCommand, CommandRegistry } from "../commands/registry";
import type { DockId, FocusRegion } from "../shell";
import type { JxPath } from "../state";

export type { ShortcutPointerContext, StageContext } from "../canvas/stage-pan";

/** Where a project the user is about to pick should open. */
export type ProjectOpenTarget = "thisWindow" | "newWindow";

/**
 * What Open Project actually did — which is not always what was asked for. The picker can be
 * cancelled, and a project chosen for a new window may already be open in one, in which case that
 * window is raised rather than a second one made. The flow reports THIS, never the target.
 */
export type ProjectOpenOutcome = "opened" | "newWindow" | "focused" | "cancelled";

/** The verbs the default command set needs that are not implemented in this file. */
export interface StudioCommandHooks {
  saveDocument: () => void | Promise<void>;
  /**
   * Open a project, in the window the user chose, and answer with what happened.
   *
   * The TARGET is the new half. `project.open` with a project already open used to route silently
   * to `platform.openProjectInNewWindow` and return, so the click looked like it did nothing when
   * the new window opened behind this one. The choice is now asked for ({@link openProjectFlow})
   * and reported; honouring it is the bootstrap's side of the contract.
   *
   * The OUTCOME is what makes the report honest. A hook that returned nothing left this file
   * announcing the target it had asked for, so a dismissed file dialog still said the project was
   * opening — see {@link ProjectOpenOutcome}.
   */
  openProject: (target: ProjectOpenTarget) => Promise<ProjectOpenOutcome>;
  openInBrowser: () => void | Promise<void>;
  buildSite: () => void | Promise<void>;
}

// ─── Shared predicates ────────────────────────────────────────────────────────

/**
 * The artboard is the editor on screen — the precondition every predicate below shares.
 *
 * `keyScope: "canvas"` gates the KEYBOARD and nothing else: the palette, `__jxAutomation` and the
 * assistant all reach a command through `when` / `enablement`, so a scope is not an availability
 * rule. `edit.paste` declared only `ctx.document.open`, which is true of a Code pane, a Grid pane
 * and Project Settings alike — and running it over Project Settings inserted an element node at the
 * root of `project.json`. Every verb below addresses a NODE IN A DOCUMENT TREE, and the editor
 * showing one is the Canvas.
 */
/* `inCanvas`, `hasSelection` and `hasElementSelection` are `commands/context.ts`'s now — the
   element menu gates on the same three, and one of the two modules had to stop declaring them. */

/** A document is open, on the canvas. */
const inDocument = (ctx: CommandContext) => ctx.document.open && inCanvas(ctx);

// ─── Selection verbs ──────────────────────────────────────────────────────────

/**
 * Move the selection to the previous (`-1`) or next (`+1`) sibling.
 *
 * With nothing selected, either direction selects the document element: the first arrow press from
 * a cold canvas has to put the cursor somewhere, and the root is the only node guaranteed to
 * exist.
 */
function navigateSelection(direction: -1 | 1): void {
  const tab = activeTab.value;
  if (!tab) {
    return;
  }
  const selected = primarySelection(tab.session.selection);
  if (!selected) {
    tab.session.selection = [[]];
    return;
  }
  // `parentElementPath` is null exactly when the path is the document element (length < 2).
  const parentPath = parentElementPath(selected);
  if (!parentPath) {
    return;
  }
  const parent = getNodeAtPath(tab.doc.document, parentPath);
  // SAFETY: a selection path of length >= 2 addresses a child as `[..., "children", n]`, so its
  // Last segment is the numeric index `n` (the same invariant `insertSiblingParagraph` relies on).
  const newIndex = (childIndex(selected) as number) + direction;
  if (newIndex >= 0 && newIndex < childList(parent).length) {
    tab.session.selection = [[...parentPath, "children", newIndex]];
  }
}

/**
 * Select every sibling of the selection — or the root's children when nothing is selected.
 *
 * Reads the same three helpers `navigateSelection` does, so "sibling" means one thing in this file.
 * A parent whose children are strings (a text-only block) yields the element children alone: a raw
 * string is not a node a verb can act on, and selecting one would put a path in `session.selection`
 * that `getNodeAtPath` answers with a string.
 */
function selectSiblings(): void {
  const tab = activeTab.value;
  if (!tab) {
    return;
  }
  const selected = primarySelection(tab.session.selection);
  const parentPath: JxPath = (selected ? parentElementPath(selected) : null) ?? [];
  const parent = getNodeAtPath(tab.doc.document, parentPath);
  const paths = childList(parent).flatMap((child, index) =>
    isNonNullObject(child) ? [[...parentPath, "children", index]] : [],
  );
  if (paths.length > 0) {
    tab.session.selection = paths;
  }
}

/** Descend into the first child of the selected node. */
function selectFirstChild(): void {
  const tab = activeTab.value;
  const selected = primarySelection(tab?.session.selection);
  if (!tab || !selected) {
    return;
  }
  const node = getNodeAtPath(tab.doc.document, selected);
  if (childList(node).length > 0) {
    tab.session.selection = [[...selected, "children", 0]];
  }
}

/**
 * Walk out of the selection by one rung.
 *
 * This is the Escape ladder (leave the block action bar, select the parent, clear), and it is one
 * rung short of complete: the block action bar is not on the registry yet, so "Escape returns to
 * the bar's selection" has nowhere to read focus from. What ships is the rest of it — a nested
 * selection selects its parent, the document element clears — which replaces an Escape that always
 * cleared regardless of depth and so threw away the whole path to get out of one node.
 */
function selectParent(): void {
  const tab = activeTab.value;
  const selected = primarySelection(tab?.session.selection);
  if (!tab || !selected) {
    return;
  }
  // Escape collapses a multi-selection to the primary's parent, exactly as it collapses one — the
  // Ladder is about depth, and walking out of a batch of siblings lands on the one thing above it.
  const parent = parentElementPath(selected);
  tab.session.selection = selected.length >= 2 && parent ? [parent] : [];
}

/** Insert an empty paragraph after the selection and select it. */
function insertSiblingParagraph(): void {
  const tab = activeTab.value;
  const selected = primarySelection(tab?.session.selection);
  if (!tab || !selected) {
    return;
  }
  // Null exactly when the selection is the document element, which has no sibling slot.
  const parentPath = parentElementPath(selected);
  if (!parentPath) {
    return;
  }
  // SAFETY: a selection path of length >= 2 addresses a child as `[..., "children", n]`, so its
  // Last segment is the numeric child index `n`.
  const index = childIndex(selected) as number;
  const newPath = [...parentPath, "children", index + 1];
  transactDoc(tab, (t) => {
    mutateInsertNode(t, parentPath, index + 1, { tagName: "p", textContent: "" });
    t.session.selection = [newPath];
  });
  // The iframe canvas re-enters inline edit for the freshly-selected node via its own posted
  // EnterEdit flow, so no parent-side enterEditOnPath is needed here.
}

/**
 * Duplicate the whole selection in ONE transaction, so a batch is one undo step (§6.7).
 *
 * With one path selected this is `mutateDuplicateNode` on that path and nothing else — the batch
 * form calls the single form, it does not reimplement it.
 */
function duplicateSelection(): void {
  const tab = activeTab.value;
  const selection = tab?.session.selection ?? [];
  if (tab && selection.length > 0) {
    transactDoc(tab, (t) => mutateDuplicateNodes(t, selection));
  }
}

/** Delete the whole selection in ONE transaction. The document element is never deletable. */
function deleteSelection(): void {
  const tab = activeTab.value;
  const deletable = (tab?.session.selection ?? []).filter((path) => path.length >= 2);
  if (tab && deletable.length > 0) {
    transactDoc(tab, (t) => mutateRemoveNodes(t, deletable));
  }
}

// ─── Document verbs ───────────────────────────────────────────────────────────

/**
 * Close the focused document — the ⌘W half of the bug this registry exists to prevent.
 *
 * The old chord refused to close the last tab (`shortcuts.ts:192`) while the tab strip's × closed
 * it happily (`tab-strip.ts:182`): two implementations of one action, disagreeing for a release
 * cycle. It was then rewritten to MATCH the ×, by copying the ×'s wording into this file — which is
 * the same defect wearing a shirt, and it duly went stale the moment the × grew a Save button. It
 * calls the × now. One implementation, so there is nothing left to disagree.
 *
 * The tab id is read once, before anything can await: `requestClose` captures it as an argument, so
 * confirming after switching tabs still closes the document the chord was pressed on.
 */
function closeDocument(): void {
  const id = workspace.activeTabId;
  if (id) {
    void requestClose(id);
  }
}

/**
 * Take one history step on the active tab, after the canvas has committed what its caret holds.
 *
 * Typed text reaches the document on the idle tick, so a ⌘Z pressed inside that half second found a
 * history that did not have it yet. The step it took was the one BEFORE the typing; its patch
 * redrew the caret's block, the session ended by committing what the block still showed, and that
 * commit put back everything the undo had just removed and cleared redo. Flushed first, the typing
 * is the step that is undone. With no caret on the canvas there is nothing to flush and the step is
 * taken at once.
 */
function stepHistory(step: (tab: Tab) => void): void {
  const tab = activeTab.value;
  if (!tab) {
    return;
  }
  if (!isCaretActive()) {
    step(tab);
    return;
  }
  void flushCanvasEdits(tab.id).then(() => {
    step(tab);
  });
}

function undoDocument(): void {
  stepHistory(undo);
}

function redoDocument(): void {
  stepHistory(redo);
}

// ─── Canvas zoom ──────────────────────────────────────────────────────────────

/** One chord step. Both zooms clamp inside `canvas-utils`. */
const ZOOM_STEP = 1.2;

/** How long after an Edit zoom step its anchor is measured again: the zoom's frame, then a reflow. */
const EDIT_ZOOM_SETTLE_MS = 34;

/** How long an Edit zoom burst must be idle before its anchor is let go. */
const EDIT_ZOOM_RELEASE_MS = 300;

/** Whether the zoom verbs address the reflowing content zoom rather than the artboard transform. */
function isContentZoom(ctx: CommandContext): boolean {
  return ctx.canvas.view === "edit";
}

/**
 * Back to 100%. In Edit that is the content zoom; on the artboard it is {@link resetZoom}, which
 * recentres and declares 100% as this document's fit, so the Fit select reads "Actual size" and the
 * next arrival at the document keeps it. The focused pane's stage, like every other zoom verb
 * here.
 */
function zoomReset(ctx: CommandContext): void {
  if (isContentZoom(ctx)) {
    setEditZoom(1);
    return;
  }
  if (!activeTab.value) {
    return;
  }
  resetZoom();
}

function zoomBy(ctx: CommandContext, factor: number, redraw: () => void): void {
  const tab = activeTab.value;
  if (!tab) {
    return;
  }
  if (isContentZoom(ctx)) {
    setEditZoom(tab.session.ui.editZoom * factor);
    return;
  }
  // Around the stage's middle, like the status bar's zoom buttons.
  setUserZoom(stageZoom() * factor);
  redraw();
}

// ─── Shell verbs ──────────────────────────────────────────────────────────────

/**
 * The Command Bar's dock toggles, mapped onto the two side docks.
 *
 * `"bottom"` is absent: the Bottom dock (§16.3) is toggled by `shell.ts`'s own
 * `view.toggleBottomDock` (⌘J), and no default record passes `"bottom"` to `toggleDock`. The
 * `bottom` branch of {@link toggleShellDock}, which selects the Assistant (the Inspector's fourth
 * tab), predates that dock.
 */
const DOCK_FOR_COMMAND: Readonly<Record<Exclude<PanelDock, "bottom">, DockId>> = {
  inspector: "right",
  navigator: "left",
};

/**
 * Flip one of the Command Bar's three toggles.
 *
 * ⌘J is the odd one: the assistant it addresses is a TAB, so "toggle" means select it or step off
 * it, and it runs through `view.setAssistant` rather than through a dock flag so the registry stays
 * the one place that behaviour is written down.
 */
function toggleShellDock(registry: CommandRegistry, dock: PanelDock): void {
  if (dock === "bottom") {
    const showing = isDockOpen("right") && inspectorTab() === "assistant";
    runIfPresent(registry, "view.setAssistant", { open: !showing });
    return;
  }
  const target = DOCK_FOR_COMMAND[dock];
  setDockCollapsed(target, isDockOpen(target));
}

/**
 * Run a record from ANOTHER module's registration, if this registry has it.
 *
 * `view.setAssistant` and `view.setRightTab` are `shell.ts`'s, composed into the app's registry by
 * the bootstrap — a reduced registry (a test, a future second window kind) may not carry them, and
 * a missing id must be inert rather than an exception thrown out of a keydown handler. A present
 * one that refuses its arguments is not inert: `commands/run-reported.ts` files it in Problems.
 */
function runIfPresent(registry: CommandRegistry, id: string, args: CommandArgValues): void {
  if (registry.get(id) && registry.isEnabled(id)) {
    void runReported(registry, id, args, "Keyboard");
  }
}

/** The dock state Zen collapsed, or null when Zen is off. */
let zenRestore: Partial<Record<DockId, boolean>> | null = null;

/**
 * Collapse every dock; the same chord puts them back exactly as they were.
 *
 * Being reversible by the same key is the whole requirement, and it is why the previous state is
 * snapshotted rather than assumed: an author who had the assistant closed does not want leaving Zen
 * to open it.
 */
function toggleZen(): void {
  if (zenRestore) {
    const restore = zenRestore;
    zenRestore = null;
    for (const id of DOCK_IDS) {
      // The record, not the dock's visibility: leaving Zen must not reveal a dock the workspace
      // Hides, so it puts back what the author had and leaves the frame's choice alone.
      shell.docks[id].collapsed = restore[id] ?? false;
    }
    persistDocks();
    return;
  }
  const snapshot: Partial<Record<DockId, boolean>> = {};
  for (const id of DOCK_IDS) {
    snapshot[id] = shell.docks[id].collapsed;
    setDockCollapsed(id, true);
  }
  zenRestore = snapshot;
}

// ─── Region focus (F6) ────────────────────────────────────────────────────────

/**
 * The F6 ring, in reading order: rail → navigator → pane → inspector → dock → status.
 *
 * `shell.focusRegion` has enumerated these six values since the shell record landed and nothing
 * could act on it, because there was no map from the enum to the DOM. `ui/regions.ts` is that map;
 * this is its consumer, and the reason `REGION_FOR_FOCUS` exists.
 */
export const REGION_CYCLE: readonly FocusRegion[] = [
  "rail",
  "navigator",
  "pane",
  "inspector",
  "dock",
  "status",
];

/**
 * The next region in the ring that is actually on screen, or `null` when none is.
 *
 * Absent regions are SKIPPED rather than focused-and-lost: a closed Bottom dock has no region
 * (§16.3) and a closed side dock keeps its host but is not drawn, so a ring that did not skip would
 * spend a press on nothing. Pure, and injectable, so the walk is testable without a shell.
 */
export function nextRegion(
  current: FocusRegion,
  direction: 1 | -1,
  isPresent: (region: FocusRegion) => boolean,
): FocusRegion | null {
  const start = REGION_CYCLE.indexOf(current);
  const size = REGION_CYCLE.length;
  for (let step = 1; step <= size; step++) {
    const candidate = REGION_CYCLE[(start + direction * step + size * size) % size]!;
    if (isPresent(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * The first element inside a region that can take the caret.
 *
 * It also listed `sp-action-button`, `sp-tab`, `sp-textfield` and `sp-picker`, and those four were
 * load-bearing while Spectrum drew the chrome: a Spectrum control keeps its real control in a
 * SHADOW ROOT, so `querySelector` inside a region host reached the custom element and nothing else.
 * The kit has no shadow root anywhere (`ui.md` §3.2 — no element declares `$shadow`), so each of
 * its controls puts a native `<button>`, `<input>` or `<select>` in the region's own tree, and the
 * native entries already in this list find them. Naming the kit tags beside them would match the
 * WRAPPER, one node earlier in document order than the thing that takes focus.
 */
const REGION_FOCUSABLE =
  'a[href], button, input, textarea, select, [tabindex]:not([tabindex="-1"])';

/**
 * Move focus into a region and record that it moved.
 *
 * The record and the DOM are written together, deliberately: `focus.region` is a command-context
 * key that the keyboard's own scope stack reads (`keyScopeStack` returns the dock stack for
 * anything but the pane), so a focus move the record did not hear about would silently change which
 * chords are live.
 */
export function focusShellRegion(region: FocusRegion): boolean {
  // "The pane" is the one with the keyboard, which in a split grid need not be the primary.
  const host =
    (region === "pane" ? resolveRegion(`pane.${workspace.activePaneId}`) : null) ??
    resolveRegion(REGION_FOR_FOCUS[region]);
  if (!host) {
    return false;
  }
  shell.focusRegion = region;
  shell.lastUsedRegion = region;
  const inner = host.querySelector<HTMLElement>(REGION_FOCUSABLE);
  if (inner) {
    inner.focus();
    return true;
  }
  // A bare `<div id>` shell host is not focusable on its own. Making it programmatically focusable
  // Is the standard fix and costs nothing: -1 keeps it out of the Tab order, which is the point —
  // F6 is the way in, Tab is the way around inside.
  host.tabIndex = -1;
  host.focus();
  return true;
}

/** Run `then` once the redraw a command asked for has happened. */
function afterRedraw(then: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(then));
}

/** How long a surface that loads what it draws (the media library) is given before a second look. */
/** Bumped by every command or press that places the keyboard, so a pending settle stands down. */
let keyboardMoves = 0;

const SLOW_REDRAW_MS = 300;

/**
 * The focused pane's open document tab first, which is where an opened document leaves the
 * keyboard.
 */
function focusRegionHome(region: FocusRegion): void {
  const tab = region === "pane" ? openedDocumentTab() : null;
  tab?.focus();
  // A workspace with no strip keeps the tab in the page but undrawn, and it takes no focus.
  if (tab && document.activeElement === tab) {
    shell.focusRegion = region;
    shell.lastUsedRegion = region;
    return;
  }
  focusShellRegion(region);
}

/**
 * Give the keyboard a home after a command redraws or replaces what was holding it.
 *
 * A workspace switch or a panel reveal removes the focused element, and the platform then parks
 * focus on the page body, where Tab starts again from the top of the window. Focus that survived is
 * left alone, and the record follows it.
 *
 * @param region - Where the keyboard goes when nothing holds it.
 */
export function settleKeyboard(region: FocusRegion): void {
  keyboardMoves += 1;
  const mine = keyboardMoves;
  const settle = () => {
    // A newer command or a press has moved the keyboard since; this one has nothing left to say.
    if (mine !== keyboardMoves) {
      return;
    }
    const held = document.activeElement;
    if (!held || held === document.body) {
      focusRegionHome(region);
      return;
    }
    const at = focusRegionOf(held);
    if (at) {
      shell.focusRegion = at;
    }
  };
  afterRedraw(() => {
    setTimeout(settle, 0);
    setTimeout(settle, SLOW_REDRAW_MS);
  });
}

/** Take the keyboard to the focused pane: the pane commands move it, not just the pane's record. */
export function focusActivePane(): void {
  keyboardMoves += 1;
  const mine = keyboardMoves;
  afterRedraw(() => {
    if (mine !== keyboardMoves) {
      return;
    }
    focusRegionHome("pane");
  });
}

/**
 * A pointer press gives the keyboard back to the pane, wherever in the shell it lands. F6 and the
 * `panel.focus.*` commands (a chord or a palette row) can park the record on a region other than
 * the pane, and a pointer user has no other way back. A canvas press is a frame's, so `studio.ts`
 * does the same for those. A press outside every region is an overlay's and changes nothing.
 */
function followPointer(event: PointerEvent): void {
  keyboardMoves += 1;
  if (followUse(event)) {
    shell.focusRegion = "pane";
  }
}

/**
 * Note the region an event happened in as the one F6 steps from. A press is not the only way into
 * one: Tab moves focus there (`focusin`), and typing can carry on in a field a press elsewhere left
 * focused (`input`). False outside every region, which leaves the note alone.
 */
function followUse(event: Event): boolean {
  const region = event.target instanceof Element ? focusRegionOf(event.target) : null;
  if (region === null) {
    return false;
  }
  shell.lastUsedRegion = region;
  return true;
}

/** A region the frame draws. An engine that cannot say gets the benefit of the doubt. */
function isDrawn(region: Element | null | undefined): boolean {
  if (!region) {
    return false;
  }
  // Absent on engines that predate it, whatever lib.dom says.
  const check: Element["checkVisibility"] | undefined = region.checkVisibility;
  return !isFunction(check) || check.call(region);
}

function cycleRegion(direction: 1 | -1): void {
  const target = nextRegion(shell.lastUsedRegion, direction, (region) =>
    // A collapsed dock, and a rail its workspace does not draw, are `display: none` in the frame.
    isDrawn(resolveRegion(REGION_FOR_FOCUS[region])),
  );
  if (target) {
    focusShellRegion(target);
  }
}

// ─── Panel and inspector focus (`panel.focus.*`, ⌘⇧1–4) ──────────────────────

/**
 * Toggle-FOCUS, not toggle-visible.
 *
 * `Show Files` from the canvas reveals Files and puts the caret in it; running it again — with
 * Files already focused — collapses the dock and hands the caret back to the pane. The distinction
 * matters because the common case is "take me there", and a toggle-visible binding makes that a
 * coin flip on whichever panel happened to be showing.
 *
 * Every panel this can be handed lives in the Navigator. The roster is the rail plus the rail-less
 * NAVIGATOR panels (`panels/navigator-panels.ts`), so a Bottom-dock record cannot reach here — the
 * branch that used to open the Bottom dock existed for Problems alone, and Problems is off the rail
 * and addressed by `view.setBottomTab` now. Keeping a dead branch would leave a second, silent door
 * into a dock nothing here can name.
 */
function focusPanel(panelId: string): void {
  /* THE DOOR. `shell.ts`'s `NAVIGATOR_PANEL_IDS` docstring says the command is what refuses an
     undeclared id, "at the one door a caller comes through" — this is that door for `panel.focus.*`, and it
     was the only one of three doors that had no lock. `setActivityTab` now takes a
     `NavigatorPanelId`, so the roster's `string` has to be narrowed somewhere; narrowing HERE keeps
     `commands/defaults.ts` free of shell types, which is the property that lets three CI checks
     load the command set in a bare Bun process.

     A throw rather than a silent return: `tests/navigator-panels.test.ts` asserts the enum and the
     registry agree, so this is unreachable while that passes, and a command that quietly does nothing
     is precisely the defect this change is closing. */
  const id = requireNavigatorPanelId(panelId, "panel.focus");
  const alreadyThere =
    shell.leftTab === id && isDockOpen("left") && shell.focusRegion === "navigator";
  if (alreadyThere) {
    setDockCollapsed("left", true);
    keyboardMoves += 1;
    focusRegionHome("pane");
    return;
  }
  setActivityTab(id);
  focusShellRegion("navigator");
  // The panel draws after this, and can replace what the line above focused.
  settleKeyboard("navigator");
}

/**
 * ⌘⇧1–4 — show an Inspector tab and focus the dock.
 *
 * All four are tabs of the same dock now. `"assistant"` still routes to its own record because that
 * record is application-level and works with no document open — `view.setRightTab` is
 * document-level and correctly refuses when there is nothing to inspect.
 */
function focusInspectorTab(registry: CommandRegistry, tabId: string): void {
  setDockCollapsed("right", false);
  if (tabId === "assistant") {
    runIfPresent(registry, "view.setAssistant", { open: true });
  } else {
    runIfPresent(registry, "view.setRightTab", { tab: tabId });
  }
  focusShellRegion("inspector");
  settleKeyboard("inspector");
}

// ─── Project: Open… ───────────────────────────────────────────────────────────

/** What the flow says once the answer is in — one line per outcome that isn't a cancel. */
const OPEN_PROJECT_REPORT: Record<Exclude<ProjectOpenOutcome, "cancelled">, string> = {
  focused: "That project was already open — bringing its window to the front.",
  newWindow: "Opened the project in a new window.",
  opened: "Opened the project in this window.",
};

/**
 * The three-way question itself: New Window, This Window, or neither.
 *
 * It was a hand-written `sp-dialog-wrapper` passed to `showDialog`, and it was never bespoke — a
 * headline, a sentence and confirm / secondary / cancel is exactly what `surfaces/dialog.json`
 * draws for Save-or-Discard, so the wrapper was a second answer to a settled question
 * (studio-ui-guidelines.md §12.5). What is genuinely this flow's is only WHAT the three answers
 * mean, which is the mapping below; the modality, the focus restoration, Escape and the backdrop
 * are the platform's `<dialog>`, through the kit.
 *
 * `onClosed` resolves `cancel` the way the wrapper's `@close` did, and the settle guard is what
 * makes the pair safe: pressing Cancel fires both the answer and, as the dialog closes,
 * `onClosed`.
 *
 * @param {string} openName - The project already open in this window, named in the sentence.
 * @returns {Promise<ProjectOpenTarget | "cancel">}
 */
function askWhereToOpen(openName: string): Promise<ProjectOpenTarget | "cancel"> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: ProjectOpenTarget | "cancel") => {
      if (settled) {
        return;
      }
      settled = true;
      handle.close();
      resolve(value);
    };
    const handle = openDialogSurface({
      cancelLabel: "Cancel",
      confirmLabel: "New Window",
      headline: "Open Project",
      layer: layerHost("dialog"),
      message: `${openName} is open in this window. Where should the project you pick open?`,
      onCancel: () => done("cancel"),
      onClosed: () => done("cancel"),
      onConfirm: () => done("newWindow"),
      onSecondary: () => done("thisWindow"),
      region: "project/open-target",
      secondaryLabel: "This Window",
      size: "sm",
    });
  });
}

/**
 * Ask where the project should open, then say what happened.
 *
 * With no project open, or on a platform with one window, there is no choice to make and none is
 * offered. With one open there IS a choice, and it was previously being made silently in the user's
 * name: `openRecentProject` saw a live `projectState`, called `openProjectInNewWindow` and
 * returned, so a window opened behind this one and the click read as a no-op.
 *
 * A window to open into is not enough to make the choice real — the platform must also be able to
 * ASK WHICH PROJECT without binding this window to the answer ({@link StudioPlatform.pickProject}).
 * Where the only picker is `openProject()`, which re-roots the asking window as it picks, "New
 * Window" cannot be honoured however the dialog is answered, so the dialog is not shown.
 */
export async function openProjectFlow(hooks: StudioCommandHooks): Promise<void> {
  const platform = hasPlatform() ? getPlatform() : null;
  const canOpenElsewhere =
    platform !== null &&
    isFunction(platform.openProjectInNewWindow) &&
    isFunction(platform.pickProject);
  if (!projectState || !canOpenElsewhere) {
    await hooks.openProject("thisWindow");
    return;
  }
  const openName = projectState.name;
  const choice = await askWhereToOpen(openName);
  if (choice === "cancel") {
    return;
  }
  const outcome = await hooks.openProject(choice);
  if (outcome === "cancelled") {
    return;
  }
  notify.info(OPEN_PROJECT_REPORT[outcome], { key: "project.open", source: "Project" });
}

// ─── Command records owned by this file ───────────────────────────────────────

/**
 * The nine verbs the old switch implemented inline and no other surface had a name for.
 *
 * All nine are `keyScope: "canvas"`: they act on a node in the artboard, so they must not fire
 * while a caret owns the keyboard or while the grid engine does. That is one field per record
 * instead of two ad-hoc refusal sets.
 *
 * Each is ALSO gated on {@link inCanvas}, through the three shared predicates. The `keyScope`
 * answers "may this chord fire here"; the `when` answers "does this verb exist here at all", which
 * is the question the palette, `__jxAutomation` and the assistant ask instead.
 */
export function canvasCommands(pointer: () => ShortcutPointerContext): AnyCommand[] {
  const redraw = () => pointer().applyTransform();
  return [
    // Copy and Cut are `editor/context-menu.ts`'s, beside the `copyNode`/`cutNode` this file
    // Already imports from there — one import direction, and no cycle.
    ...clipboardCommands(),
    {
      category: "Edit",
      group: "1_clipboard",
      id: "edit.paste",
      keybinding: "mod+v",
      keyScope: "canvas",
      level: "document",
      requires: "an open document",
      run: () => {
        void pasteNode();
      },
      title: "Paste",
      undo: "document",
      when: inDocument,
    },
    {
      category: "Edit",
      group: "1_clipboard",
      id: "edit.pastePlain",
      keybinding: "mod+shift+v",
      keyScope: "canvas",
      level: "document",
      requires: "an open document",
      run: () => {
        void pasteNode("plain");
      },
      title: "Paste as Plain Text",
      undo: "document",
      when: inDocument,
    },
    {
      category: "Selection",
      group: "3_structure",
      id: "selection.insertSibling",
      keybinding: "enter",
      keyScope: "canvas",
      level: "selection",
      requires: "an element selection that is not the document root",
      run: () => insertSiblingParagraph(),
      title: "Insert Paragraph After",
      undo: "document",
      when: hasElementSelection,
    },
    {
      category: "Selection",
      group: "2_navigate",
      id: "selection.selectPrevious",
      keybinding: "arrowup",
      keyScope: "canvas",
      level: "selection",
      requires: "an open document",
      run: () => navigateSelection(-1),
      title: "Select Previous Sibling",
      undo: "none",
      when: inDocument,
    },
    {
      category: "Selection",
      group: "2_navigate",
      id: "selection.selectNext",
      keybinding: "arrowdown",
      keyScope: "canvas",
      level: "selection",
      requires: "an open document",
      run: () => navigateSelection(1),
      title: "Select Next Sibling",
      undo: "none",
      when: inDocument,
    },
    {
      category: "Selection",
      group: "2_navigate",
      /**
       * ⌘A — every sibling of the selection, in one decision.
       *
       * The chord did nothing for two phases, and did it twice over: no record bound it, while
       * `canvas/iframe-keys.ts` forwarded it anyway and called `preventDefault()` first, so the
       * browser's own select-all was suppressed on the way to a host that had nothing to run. The
       * keymap sync fixed the second half by construction — the frame forwards what the registry
       * binds — and this record is the first half.
       *
       * `canvas` scope, so with a caret in text the stack is `["caret", "global"]`, nothing claims
       * ⌘A, the frame does not forward it, and select-all means the SENTENCE. Structural select-all
       * is what you get when no caret owns the keyboard, which is the same rule that decides the
       * clipboard trio.
       *
       * Siblings rather than "every node in the document": the verbs a multi-selection feeds —
       * delete, duplicate, a style paste — take a batch of peers, and a selection spanning depths
       * makes half of them meaningless. From the root (which has no siblings) it selects the root's
       * children, because that is the set a reader means by "all of it".
       */
      id: "selection.selectAll",
      keybinding: "mod+a",
      keyScope: "canvas",
      level: "selection",
      requires: "an open document",
      run: () => selectSiblings(),
      title: "Select All",
      undo: "none",
      when: inDocument,
    },
    {
      category: "Selection",
      group: "2_navigate",
      id: "selection.selectFirstChild",
      keybinding: "arrowright",
      keyScope: "canvas",
      level: "selection",
      requires: "an element selection with children",
      run: () => selectFirstChild(),
      title: "Select First Child",
      undo: "none",
      when: hasSelection,
    },
    {
      category: "View",
      group: "6_zoom",
      id: "canvas.zoomReset",
      /* No chord. `⌘0` is `pane.focusPrimary`, pairing with `pane.focusSecondary`'s `⌘⌥0` —
         the re-bind `workspace/workspace.ts` deferred to this workstream by name. Resetting the
         zoom keeps its controls in the status bar's zoom field (`surfaces/statusbar.ts`, the 100%
         button and a double-click on the slider), which is where the whole zoom cluster lives;
         focusing a pane has no control at all and needs the key. */
      keyScope: "canvas",
      level: "document",
      menus: ["palette"],
      requires: "an open document",
      run: (ctx) => zoomReset(ctx),
      title: "Reset Zoom",
      undo: "none",
      when: inDocument,
    },
    {
      category: "View",
      group: "6_zoom",
      id: "canvas.zoomIn",
      // ⌘+ needs Shift on most layouts, and `KeyboardEvent.key` is then "+" with `shiftKey` set —
      // Three spellings of one gesture, which is why the old switch had `case "=": case "+":`.
      keybinding: ["mod+=", "mod++", "mod+shift++"],
      keyScope: "canvas",
      level: "document",
      menus: ["palette"],
      requires: "an open document",
      run: (ctx) => zoomBy(ctx, ZOOM_STEP, redraw),
      title: "Zoom In",
      undo: "none",
      when: inDocument,
    },
    {
      category: "View",
      group: "6_zoom",
      id: "canvas.zoomOut",
      keybinding: "mod+-",
      keyScope: "canvas",
      level: "document",
      menus: ["palette"],
      requires: "an open document",
      run: (ctx) => zoomBy(ctx, 1 / ZOOM_STEP, redraw),
      title: "Zoom Out",
      undo: "none",
      when: inDocument,
    },
  ];
}

/**
 * Register every command the keyboard dispatches, with its real implementation.
 *
 * The default set's `CommandDeps` are wired here rather than in the bootstrap because nine of the
 * twelve verbs are implemented in this file; the three that reach outside it arrive as
 * {@link StudioCommandHooks}.
 *
 * **This is the KEYBOARD's registry, not yet the app's.** Three other contribution points landed in
 * the same wave and each built its own registry over its own context — `editor/context-menu.ts`
 * (the element menu, over the node the open MENU addresses), `panels/block-action-bar.ts` and
 * `workspace/workspace.ts`. Composing all four into one app-wide registry is the follow-up PR, and
 * these four records are what it has to reconcile:
 *
 * | Here                      | There                                       | Keep                                                                                                                                             |
 * | ------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
 * | `edit.copy` / `edit.cut`  | same ids in `context-menu.ts`               | THEIRS — the implementation lives there; it needs a selection-derived `target()`                                                                 |
 * | `edit.paste`              | `edit.pasteAfter` / `edit.pasteInside`      | theirs, once one of them covers "paste into the root with nothing selected", which ⌘V does today                                                 |
 * | `selection.insertSibling` | `selection.insertAfter` (unbound, no chord) | theirs, once it SELECTS the inserted node — the canvas re-enters inline edit off that selection, and Enter-to-add-a-paragraph is dead without it |
 *
 * PAID, for the four that were literal duplicates. `edit.copy` and `edit.cut` are defined here and
 * nowhere else (the menu inherits them by `menus`), and `selection.editComponent` /
 * `selection.convertToComponent` are defined once in `panels/block-action-bar.ts`. The remaining
 * rows above are DIFFERENT verbs that happen to be spelled alike, and each names its own
 * resolution.
 */
export function registerStudioCommands(
  registry: CommandRegistry,
  hooks: StudioCommandHooks,
  stageContext: StageContext,
): void {
  /* A COMMAND runs in the focused pane, and that is the one place resolving through focus is the
     right answer: the person just pressed a key or picked a palette row, so "the canvas" means the
     one they are in. Every other reader — the wheel, the drag, the render — is answering for a
     stage the pointer or the pass names, and takes its surface explicitly. */
  const pointer = () => stageContext(surfaceForPane(workspace.activePaneId));
  registry.registerAll(
    defaultCommands({
      closeDocument,
      cycleRegion,
      focusNotifications: focusToastStack,
      hasNotifications: () => toasts.length > 0,
      deleteSelection,
      duplicateSelection,
      focusInspectorTab: (tabId) => focusInspectorTab(registry, tabId),
      focusPanel,
      buildSite: () => hooks.buildSite(),
      openInBrowser: () => hooks.openInBrowser(),
      openInBrowserBlocked,
      openPalette: (mode) => {
        openQuickSearch(mode);
      },
      newWindow: () => {
        const platform = hasPlatform() ? getPlatform() : null;
        void platform?.newWindow?.();
      },
      panelRoster: panelFocusRoster(),
      openProject: () => openProjectFlow(hooks),
      redo: redoDocument,
      saveDocument: () => hooks.saveDocument(),
      selectParent,
      toggleDock: (dock) => {
        toggleShellDock(registry, dock);
      },
      toggleZen,
      undo: undoDocument,
    }),
  );
  registry.registerAll(canvasCommands(pointer));
}

// ─── The dispatcher ───────────────────────────────────────────────────────────

/** The element verbs an Outline row answers to from the keyboard. */
const OUTLINE_ROW_VERBS = new Set(["selection.delete", "selection.duplicate"]);

/** Whether this is one of those verbs' chords, as bound now, pressed in the Outline's tree. */
function isOutlineRowChord(registry: CommandRegistry, event: KeyboardEvent): boolean {
  if (!(event.target instanceof Element && event.target.closest(OUTLINE_TREE))) {
    return false;
  }
  const match = registry.keymap.resolveEvent(event, ["canvas"]);
  return match !== undefined && OUTLINE_ROW_VERBS.has(match.commandId);
}

/** `surfaces/panel-outline.json`'s tree. */
const OUTLINE_TREE = '[part="outline"] [part="tree"]';

/** Controls that Enter presses, opens or picks by itself. */
const ENTER_CONTROLS = [
  "button",
  "summary",
  "a[href]",
  '[role="button"]',
  '[role="tab"]',
  '[role="radio"]',
  '[role="option"]',
  '[role^="menuitem"]',
  '[role="checkbox"]',
  '[role="switch"]',
  // A `jx-split` handle: Enter collapses or resets it.
  '[role="separator"]',
].join(",");

/** Whether this is a bare Enter on a focused control that answers it. */
function isControlEnter(event: KeyboardEvent): boolean {
  return (
    event.key === "Enter" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.target instanceof Element &&
    event.target.closest(ENTER_CONTROLS) !== null
  );
}

/**
 * Resolve one keydown through the registry.
 *
 * `preventDefault()` iff a command claimed the chord. A command that is VISIBLE but disabled — ⌘Z
 * with nothing to undo, Delete on the document element — still counts as claiming it: the registry
 * consults `isEnabled` itself and returns the id without running, and swallowing the key is the
 * honest outcome, because the chord is spoken for and letting the browser act on it instead would
 * be a surprise. Nothing is caught here, because nothing leaves: `handleKeyEvent` runs the hit
 * through `commands/run-reported.ts`, so a record that refuses its arguments, a gate that closed
 * between the check and the run, or a `run` body that throws is a Problems row under "Keyboard"
 * rather than an exception out of the keydown listener.
 *
 * A key pressed inside the toast layer resolves against `global` alone, unless a modal is open (the
 * modal stack still wins). `shell.focusRegion` stays `"pane"` after a focus move it did not make,
 * so a press on a toast's button would otherwise resolve against the canvas stack: Enter would run
 * `selection.insertSibling` and its `preventDefault` would cancel the button's own activation.
 *
 * A bare Enter on a focused control is that control's press, for the same reason wherever the
 * control stands: Tab moves focus without moving `shell.focusRegion`, so a keyboard reader's Enter
 * on any button or section header would otherwise insert a paragraph and press nothing.
 *
 * In the Outline's tree, the chords bound to Delete and Duplicate resolve against the canvas stack
 * too: its rows ARE the selection. Only those two, since the arrows, Enter and the rest are the
 * tree's own, and never while a text field or a modal has the keys.
 */
function dispatchKey(registry: CommandRegistry, event: KeyboardEvent): string | undefined {
  /* Bare Escape with a popover up is the platform's, which closes the popover as the key's default
     action: a chord that ran too would move the selection under a panel that stays open, and
     claiming the key would cancel the close. */
  if (
    event.key === "Escape" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    isPopoverOpen()
  ) {
    return undefined;
  }
  /* An Enter something already answered is spent: a prompt dialog confirms on it and closes before
     it bubbles here, and the chord would then insert a paragraph behind the dialog. */
  if (event.key === "Enter" && event.defaultPrevented) {
    return undefined;
  }
  const ctx = registry.context();
  const targetOwnsKey = inToastLayer(event.target) || isControlEnter(event);
  let scopes = targetOwnsKey && !ctx.modal.open ? (["global"] as const) : keyScopeStack(ctx);
  if (!ctx.modal.open && !ctx.caret.active && isOutlineRowChord(registry, event)) {
    scopes = ["canvas", "global"];
  }
  const commandId = registry.handleKeyEvent(event, scopes);
  if (commandId) {
    event.preventDefault();
  }
  return commandId;
}

/**
 * App chords the code editor would otherwise keep: its ⌘K starts a two-key chord of its own, and it
 * binds ⌘⇧A and ⌘⇧, too, cancelling each before the dispatcher hears it.
 */
const OVER_CODE_EDITOR = new Set(["palette.open", "assistant.focus", "settings.open"]);

/** Run those from inside a code editor, ahead of the editor. */
function dispatchOverCodeEditor(registry: CommandRegistry, event: KeyboardEvent): void {
  if (!(event.target instanceof Element && event.target.closest(".monaco-editor"))) {
    return;
  }
  const match = registry.keymap.resolveEvent(event, ["global"]);
  if (!match || !OVER_CODE_EDITOR.has(match.commandId) || registry.context().modal.open) {
    return;
  }
  if (dispatchKey(registry, event)) {
    event.stopPropagation();
  }
}

// ─── Pointer and wheel gestures ───────────────────────────────────────────────

/**
 * Install the canvas gestures and the keyboard dispatcher.
 *
 * @param registry - The app's command registry, already populated.
 * @param getContext - Live pointer/pan state, read fresh on every gesture.
 */
export function initShortcuts(registry: CommandRegistry, stageContext: StageContext): void {
  // Publish the composed registry to the chrome. `studio.ts` mounts the Command Bar and the Palette
  // At the top of its body and builds the registry at the bottom, so this — the last bootstrap call
  // Before the automation hook — is the point at which "the registry" exists to be rendered.
  setActiveRegistry(registry);
  publishStageContext(stageContext);

  // Re-fit the edit-mode content zoom on resize: its layout width derives from the LIVE column
  // Width, which tracks the studio window.
  window.addEventListener("resize", () => {
    for (const surface of allCanvasSurfaces()) {
      if (canvasModeOfPane(surface.paneId) === "edit") {
        applyEditZoom(surface);
      }
    }
  });

  // Before the dispatcher and every surface handler: a key an input method is using is not ours.
  installCompositionGuard();
  document.addEventListener("pointerdown", followPointer, true);
  document.addEventListener("focusin", followUse, true);
  document.addEventListener("input", followUse, true);
  document.addEventListener(
    "keydown",
    (e) => {
      dispatchOverCodeEditor(registry, e);
    },
    true,
  );
  document.addEventListener("keydown", (e) => {
    // A chord moves no focus, so a field still waiting out its typing pause is written first.
    if ((e.ctrlKey || e.metaKey) && !["Control", "Meta", "Alt", "Shift"].includes(e.key)) {
      flushPendingEdits();
    }
    // A field that saves when left (a setting, a picture's alt text) has not been left: ⌘S says now.
    const field = document.activeElement;
    if (
      (e.ctrlKey || e.metaKey) &&
      e.key.toLowerCase() === "s" &&
      (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
    ) {
      field.dispatchEvent(new Event("change", { bubbles: true }));
    }
    dispatchKey(registry, e);
    // Space is not a chord: it arms the stage pan only when nothing else has the key (§4.3).
    if (spaceArmsPan(e, registry.context())) {
      e.preventDefault();
      setPanHeld(true);
    }
  });
  document.addEventListener("keyup", (e) => {
    if (e.key === " ") {
      setPanHeld(false);
    }
  });
  window.addEventListener("blur", () => {
    setPanHeld(false);
  });

  /* Block ctrl+scroll (browser zoom) everywhere that is not A STAGE.
     `!canvasWrap.contains(target)` was the single-stage spelling of this, and with a grid it would
     have blocked the browser-zoom guard's own exemption for every pane but one. `closest()` asks
     the question the rule actually means. */
  document.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      const { target } = e;
      if (
        (e.ctrlKey || e.metaKey) &&
        !(target instanceof Element && target.closest(STAGE_SELECTOR))
      ) {
        e.preventDefault();
      }
    },
    { passive: false },
  );
}

/**
 * Canvas modes whose stage scrolls ITSELF, so the wheel is never a pan.
 *
 * None of these mounts a panzoom wrap — `canvas/canvas-render.ts` nulls `surface.panzoomWrap` on
 * the way into every one of them — so the pan branch below could only ever have preventDefaulted a
 * wheel on behalf of a transform that does not exist: `applyTransform` returns at its own
 * `!panzoomWrap` guard, while `setPan` still wrote offsets (and cleared `needsCenter`) that the
 * next Design render would inherit. The visible cost is the whole of it: the surface could not be
 * scrolled with the wheel at all.
 *
 * - `grid` — a Tabulator viewport with its own virtual scroller.
 * - `settings` — the Project Settings document (`panels/settings-pane.ts`): an `overflow-y: auto`
 *   section column, plus the Raw JSON `<pre>`'s own box inside it.
 * - `entry` — the Entry editor's `overflow-y: auto` form (`content/entry-editor.ts`).
 */
const SELF_SCROLLING_MODES: ReadonlySet<string> = new Set([
  /* The Content home — `browse/library-pane.ts`. Its own scrolling list, nothing to zoom. */
  "content-home",
  "entry",
  "grid",
  /* `media` — the Media viewer's own scrolling column (`media/media-pane.ts`). There is no artboard
     here either: a wheel over an image is a scroll down the page it sits on, not a zoom. */
  "media",
  /* `image` — the Image editor (`media/image-editor.ts`). Its picture fits the stage and its
     controls scroll in their own column, so a wheel has no artboard to pan or zoom. */
  "image",
  /* A workspace's home — `workspace/workspace-home.ts`. A centred column with nothing to zoom. */
  "media-home",
  "publish-home",
  /* Project Settings' home — `settings/settings-workspace.ts`. Two columns, each scrolling its own
     list, with nothing to zoom. */
  "settings-home",
  /* The Styles workspace's Variables view — `style/variables-view.ts`. An `overflow-y: auto`
     column over the stage; without it here the wheel panned an artboard that does not exist. */
  "tokens",
]);

/**
 * Can a box between `target` and the stage still answer this wheel itself?
 *
 * Edit forwards every wheel to the page's scroller (see the branch below). A `preventDefault` from
 * an ANCESTOR listener cancels the native scroll of whatever the pointer is over, so any box in the
 * stage cell that scrolls itself (a sideways strip, a capped list) would otherwise be unwheelable
 * while the page scrolled underneath it instead. So the stage takes the wheel only when nothing
 * inside it wants one: the walk stops at the stage cell, and it steps over the page's scroller
 * because that box is what the forwarding is FOR — a wheel forwarded out of the cross-origin frame
 * is dispatched on the cell itself and reaches no scrollable element on the way, and letting the
 * browser scroll the page natively would chain out of it into the shell.
 *
 * @param {WheelEvent} e
 * @param {HTMLElement} stage - The cell the listener is on — the walk's upper bound, exclusive.
 * @param {HTMLElement | null} pageScroller - The box the Edit branch scrolls itself.
 */
function wheelBelongsInside(
  e: WheelEvent,
  stage: HTMLElement,
  pageScroller: HTMLElement | null,
): boolean {
  const { target } = e;
  let el: Element | null =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  while (el && el !== stage) {
    if (el instanceof HTMLElement && el !== pageScroller && canScrollBy(el, e.deltaX, e.deltaY)) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

/**
 * Is `el` a scroll container with room left in the direction this wheel asks for?
 *
 * Both halves are load-bearing: a box already at the end of its range answers nothing, and left the
 * wheel it would chain the scroll out to its ancestors — which is the shell, and exactly what the
 * Edit branch's `preventDefault` is there to stop. The 1px slack is the subpixel one a fractional
 * layout leaves at the end of a range. Overflow is read the way `ui/virtual-window.ts`'s scroller
 * walk reads it, cheap test first: happy-dom performs no layout, so the sizes are 0 for every
 * element and no test pays for a `getComputedStyle` it could not answer anyway.
 *
 * @param {HTMLElement} el
 * @param {number} dx
 * @param {number} dy
 */
function canScrollBy(el: HTMLElement, dx: number, dy: number): boolean {
  const downRoom = dy > 0 && el.scrollTop < el.scrollHeight - el.clientHeight - 1;
  const upRoom = dy < 0 && el.scrollTop > 0;
  const acrossRoom =
    (dx > 0 && el.scrollLeft < el.scrollWidth - el.clientWidth - 1) ||
    (dx < 0 && el.scrollLeft > 0);
  if (!downRoom && !upRoom && !acrossRoom) {
    return false;
  }
  const style = getComputedStyle(el);
  const scrolls = (overflow: string) =>
    overflow === "auto" || overflow === "scroll" || overflow === "overlay";
  return (
    (downRoom || upRoom ? scrolls(style.overflowY) : false) ||
    (acrossRoom ? scrolls(style.overflowX) : false)
  );
}

/** The mark a column the stage draws beside its boards carries (`surfaces/canvas-stage.json`). */
export const STAGE_ASIDE_SELECTOR = "[data-stage-aside]";

/** Whether an event's target is inside a column beside the boards rather than over them. */
export function overStageAside(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(STAGE_ASIDE_SELECTOR) !== null;
}

/**
 * Install one pane's stage gestures: wheel zoom/pan, the middle-button and Space drag pans
 * (studio.md §4.3), background deselect.
 *
 * Per CELL, with the surface in a closure, because every one of these gestures reads or writes
 * state that belongs to the stage the pointer is over — its pan offsets, its tab's zoom, its tab's
 * selection. Resolved through focus instead (which is what `getContext()` did) a wheel over the
 * side pane panned the primary and set the primary tab's zoom.
 *
 * @param {CanvasSurface} surface
 * @returns {() => void} Disposer — called by the grid when the cell is removed.
 */
export function installStageGestures(surface: CanvasSurface): () => void {
  const canvasWrap = surface.wrap;
  /* An Edit zoom burst's anchor: the element under the cursor when the burst began. The frame
     reflows at every step, so after each one the element is measured again and the scroller takes
     back whatever it moved; the anchor is let go once the burst has been idle a while. */
  let zoomAnchor: PointerAnchor | null = null;
  let zoomRelease: ReturnType<typeof setTimeout> | undefined;
  let zoomCorrecting = false;
  const correctEditZoom = () => {
    const anchor = zoomAnchor;
    if (!anchor || zoomCorrecting) {
      return;
    }
    zoomCorrecting = true;
    void anchor.settle().then((top) => {
      zoomCorrecting = false;
      const sc = canvasWrap.querySelector<HTMLElement>('[part="edit-canvas"]');
      if (top !== null && sc) {
        sc.scrollTop += top - anchor.top;
      }
    });
  };
  const getContext = () => stageContextOf(surface);
  /* Whether the press that began the current drag was a primary-button Space pan, so the click that
     ends it is not a background click and never reaches the insertion "+" (studio.md §4.3). */
  let panClick = false;
  const controller = new AbortController();
  const { signal } = controller;

  // Wheel handler: Ctrl+Scroll = zoom (cursor-centered), plain scroll = pan
  canvasWrap.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      /* A column the stage draws BESIDE its boards (Review changes' list and publish column,
         studio.md §22.8) scrolls itself, and is not the canvas: its wheel is its own. Ctrl/⌘ is
         still kept from zooming Studio itself, as everywhere outside a stage. */
      if (overStageAside(e.target)) {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
        }
        return;
      }
      const { canvasMode, panX, panY, setPan, applyTransform } = getContext();
      // Edit (content) mode: ctrl/cmd+wheel drives the content zoom (browser-page-zoom semantics —
      // The footprint stays fixed, content reflows); plain wheel scrolls the edit-mode container
      // Ourselves. The canvas iframe is sized to its content (no internal scroll) and a cross-origin
      // OOPIF doesn't bubble wheel to the parent, so the wheel reaches us forwarded (or over the
      // Canvas chrome) but never triggers native scroll.
      const paneTab = tabOfPane(surface.paneId);
      if (canvasMode === "edit") {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          const editZoom = paneTab?.session.ui.editZoom ?? 1;
          const canvasEl = surface.panels[0]?.canvas;
          zoomAnchor ??= canvasEl ? pointerAnchor(canvasEl) : null;
          requestEditZoom(editZoom * (1 + -e.deltaY * 0.005), surface, e.clientY);
          // Measured after the zoom's own frame has applied, and the frame has had one to reflow.
          setTimeout(correctEditZoom, EDIT_ZOOM_SETTLE_MS);
          clearTimeout(zoomRelease);
          zoomRelease = setTimeout(() => {
            correctEditZoom();
            zoomAnchor = null;
          }, EDIT_ZOOM_RELEASE_MS);
          return;
        }
        /* The stage's own scroller, by the `part` the stage document draws it with — the same
           attribute every other consumer of the canvas's chrome now addresses it by. */
        const sc = canvasWrap.querySelector<HTMLElement>('[part="edit-canvas"]');
        /* …unless the pointer is over a box in this cell that scrolls itself. See
           {@link wheelBelongsInside}. */
        if (sc && !wheelBelongsInside(e, canvasWrap, sc)) {
          e.preventDefault();
          sc.scrollTop += e.deltaY;
          sc.scrollLeft += e.deltaX;
        }
        return;
      }
      /* Surfaces that scroll themselves — see {@link SELF_SCROLLING_MODES}. The plain wheel is the
         scroll container's under the pointer, and nothing here takes it.

         Ctrl/⌘ is the other half, and it is not the same question: the browser reads it as PAGE
         ZOOM (so does a trackpad pinch, which arrives as exactly this event), and the guard in
         {@link initShortcuts} declines to block it inside a stage because a stage is expected to
         answer the gesture with a zoom of its own. These five have none to give — no artboard, no
         transform — so the gesture would scale the whole of Studio around a table or a form. Block
         it here, which is what every other surface in the app already does. */
      if (SELF_SCROLLING_MODES.has(canvasMode)) {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
        }
        return;
      }
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        /* Zoom toward the cursor, on THIS stage (a lens pane carries its own scale). The author
           chose this zoom, so it is declared as the document's fit and re-entering Design keeps
           it instead of auto-fitting. */
        setUserZoom(stageZoom(surface) * (1 + -e.deltaY * 0.005), surface, {
          clientX: e.clientX,
          clientY: e.clientY,
        });
        return;
      } else if (e.shiftKey) {
        // Shift+scroll = horizontal pan
        setPan(panX - e.deltaY, panY);
      } else {
        // Pan
        setPan(panX - e.deltaX, panY - e.deltaY);
      }
      applyTransform();
    },
    { passive: false, signal },
  );

  // Middle-button drag, or a primary-button drag while Space is held: one pan (studio.md §4.3).
  canvasWrap.addEventListener(
    "pointerdown",
    (e: PointerEvent) => {
      panClick = false;
      if (surface.panzoomWrap === null || overStageAside(e.target)) {
        return;
      }
      if (!(e.button === 1 || (e.button === 0 && isPanHeld()))) {
        return;
      }
      panClick = e.button === 0;
      e.preventDefault();
      canvasWrap.setPointerCapture(e.pointerId);
      setPanning(surface, true);
      let lastX = e.clientX;
      let lastY = e.clientY;
      const onMove = (ev: PointerEvent) => {
        panStageBy(surface, ev.clientX - lastX, ev.clientY - lastY);
        lastX = ev.clientX;
        lastY = ev.clientY;
      };
      const onUp = () => {
        canvasWrap.releasePointerCapture(e.pointerId);
        canvasWrap.removeEventListener("pointermove", onMove);
        canvasWrap.removeEventListener("pointerup", onUp);
        canvasWrap.removeEventListener("pointercancel", onUp);
        setPanning(surface, false);
      };
      canvasWrap.addEventListener("pointermove", onMove);
      canvasWrap.addEventListener("pointerup", onUp);
      canvasWrap.addEventListener("pointercancel", onUp);
    },
    { signal },
  );

  /* The click that ends a Space pan must not reach the insertion "+" button under the pointer, nor
     the background handler below when the stage itself is the target. Immediate, so both are
     covered whether or not the platform runs at-target capture and bubble listeners as one stop. */
  canvasWrap.addEventListener(
    "click",
    (e: MouseEvent) => {
      if (panClick) {
        panClick = false;
        e.stopImmediatePropagation();
      }
    },
    { capture: true, signal },
  );

  /* Clicking the stage background (outside any artboard) deselects — and clears THIS pane's tab.
     It was a bare listener in the bootstrap over `canvasWrap` and `view.panzoomWrap`, comparing
     against the app's one stage and writing `activeTab`'s selection. Both halves are per-pane. */
  canvasWrap.addEventListener(
    "click",
    (e: MouseEvent) => {
      if (!isStageBackground(e.target, canvasWrap, surface.panzoomWrap)) {
        return;
      }
      const tab = tabOfPane(surface.paneId);
      if (!tab?.session.selection.length) {
        return;
      }
      tab.session.selection = [];
    },
    { signal },
  );

  return () => {
    clearTimeout(zoomRelease);
    controller.abort();
  };
}

/**
 * Whether a click landed on a stage's BACKGROUND rather than on anything drawn in it: the stage
 * itself, the pan/zoom surface, or the frame box every view draws its artboards in.
 *
 * The frame box is the one that matters in Edit. Edit has no pan/zoom surface; its frame is the
 * scrolling `[part="edit-canvas"]` that fills the stage around the page column, so the grey margin
 * beside the page IS that box, and a test that knew only the stage and the pan/zoom surface never
 * saw a click there. The frame is recognised by its static `data-slot`, which the stage document
 * stamps on it in every view.
 */
export function isStageBackground(
  target: EventTarget | null,
  stage: Element,
  panzoom: Element | null,
): boolean {
  if (target === stage || (panzoom !== null && target === panzoom)) {
    return true;
  }
  return target instanceof HTMLElement && target.dataset.slot === "frame" && stage.contains(target);
}
