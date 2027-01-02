/// <reference lib="dom" />
/**
 * Block action bar — the floating toolbar above the selected element.
 *
 * The bar is a RENDERING of the command registry (§4.4, §13): its verb cluster is
 * `registry.forPlacement("blockbar")`, sliced at {@link BLOCKBAR_MAX_ITEMS} with the remainder
 * behind a `⋮` overflow menu. Every button's accessible name is its record's `title` and its
 * tooltip carries `keymap.formatBinding(id)`, so no action is named twice.
 *
 * `studio-ui-guidelines.md` §8.6 is normative about the shape: **ONE shape.** The bar does not
 * rearrange itself when the author starts typing, and a control that cannot act is DISABLED, not
 * removed — a toolbar whose buttons move under the cursor is worse than one with a greyed button.
 * That is why the parent selector, the badge, the drag handle and every verb render unconditionally
 * and take their disabled state (and its one-sentence reason) from the record's own `enablement`.
 *
 * **The markup left this file.** The bar is `surfaces/block-action-bar.json`, a Jx document over
 * the UI kit (studio-ui-guidelines.md §1, §6, §9.3), mounted once by
 * `surfaces/block-action-bar.ts`; what stays here is every DECISION — which records are placed,
 * whether each can act, where the bar belongs against the selection rect, when it steps aside, and
 * what a press does. The toolbar role, the roving caret and the ←/→/Home/End contract are
 * `jx-action-group`'s, so the hand-written `[data-toolbar-item]` ring is gone with the template
 * that needed it; the `⋮` menu is the kit menu every other Studio surface opens
 * (studio-ui-guidelines.md §12.5), so there is no second list of actions.
 *
 * This module is also the single definition site for the structural selection verbs — move
 * up/down/in/out and the component pair — because their implementations live here.
 * {@link registerSelectionCommands} is what a host bootstrap calls to put them in the app-wide
 * registry; until one exists, {@link selectionCommandRegistry} builds the surface's own.
 *
 * A record's `icon` is a name in the UI KIT's manifest, so `commandIconMap` — the lit-side Spectrum
 * alias every button used to be drawn through — is gone with the template that needed it.
 * `jx-action-button` takes the name; nothing looks a glyph up any more.
 *
 * @docs studio/interface/canvas
 */

import { parseStateRef } from "../ui/state-pointer";
import {
  displayTagName,
  isMappedArray,
  isNonNullObject,
  isNumber,
  isRef,
  isString,
} from "@jxsuite/schema/guards";
import { focusItem, itemsOf } from "@jxsuite/ui/behaviors/action-group";
import { draggable } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { disableNativeDragPreview } from "@atlaskit/pragmatic-drag-and-drop/element/disable-native-drag-preview";

import {
  VOID_ELEMENTS,
  childIndex,
  childList,
  getNodeAtPath,
  nodeLabel,
  parentElementPath,
} from "../store";
import { activeTab } from "../workspace/workspace";
import { activeCanvasSurface, stageContaining } from "../canvas/canvas-surface";
import { stageOf } from "../canvas/surface-registry";
import { getActivePanel, panelOfSurface } from "../canvas/canvas-helpers";
import { isSelected, primarySelection, structuralBatch } from "../tabs/selection";
import {
  mutateDuplicateNodes,
  mutateMoveNode,
  mutateRemoveNodes,
  mutateUpdateProperty,
  transactDoc,
} from "../tabs/transact";
import { view } from "../view";
import { getInlineActions, isInlineElement } from "../editor/inline-edit";
import { boundTagsOf, pillLabel } from "../editor/dynamic-tags";
import { tagTitlesAt } from "../editor/repeater-scope";
import { sourceGroups } from "../editor/tag-sources";
import { MAX_ROW_LIMIT } from "../canvas/iframe-protocol";
import { switchCaseNames } from "../canvas/switch-cases";
import { openTagPopover, TAG_POPOVER_GAP } from "./tag-popover-door";
import { projectState } from "../state";
import { componentRegistry } from "../files/components";
import { convertToComponent } from "../editor/convert-to-component";
import {
  commitActiveEditSession,
  getEditBarAnchorRect,
  getEditSnapshot,
  postApplyFormat,
  requestTemplateEval,
  resumeCanvasCaret,
  revealCanvasPath,
} from "../canvas/iframe-host";
import { getLayerSlot } from "../ui/layers";
import { showSlashMenu } from "../editor/slash-menu";
import { getConvertTargets } from "../editor/convert-targets";
import { rectOf } from "../utils/geometry";
import { outlineCommands } from "./outline-expansion";
import { createCommandRegistry } from "../commands/registry";
import { runActiveReported, runReported } from "../commands/run-reported";
import { editorKindForMode, hasSelection, makeContext } from "../commands/context";
import { defaultCommands, noopCommandDeps } from "../commands/defaults";
import { emptyBlockBarView, mountBlockActionBar } from "../surfaces/block-action-bar";
import { openMenu } from "../surfaces/menu";

import type { AnyCommand, CommandRegistry } from "../commands/registry";
import type { CommandContext } from "../commands/context";
import type { CommandDeps } from "../commands/defaults";
import type { InlineFormatCommand, RowCount } from "../canvas/iframe-protocol";
import type { ScopeRecord } from "../editor/merge-tags";
import type { JxPath } from "../state";
import type { JxMutableNode } from "@jxsuite/schema/types";
import type { SlashCommand } from "../editor/convert-targets.js";
import type {
  BlockBarPill,
  BlockBarSurface,
  BlockBarTool,
  BlockBarView,
} from "../surfaces/block-action-bar";
import { instanceHoldsNothing } from "../editor/slotless";
import type { MenuHandle, MenuRowProjection } from "../surfaces/menu";

/**
 * @type {{
 *   getCanvasMode: () => string;
 *   navigateToComponent: (path: string) => void;
 * } | null}
 */
let _ctx: {
  getCanvasMode: () => string;
  navigateToComponent: (path: string) => void;
} | null = null;

/**
 * Initialize the block action bar module.
 *
 * @param {{
 *   getCanvasMode: () => string;
 *   navigateToComponent: (path: string) => void;
 * }} ctx
 */
export function initBlockActionBar(ctx: {
  getCanvasMode: () => string;
  navigateToComponent: (path: string) => void;
}) {
  _ctx = ctx;
  if (!_formatShortcutBound) {
    /* The format chords are gone from here. They were a `keydown` switch on ⌘B/⌘I/⌘`/⌘K that ran
       BESIDE the registry's dispatcher on the same document, with its own modal check and its own
       early return — a second keyboard authority for four verbs that now hold their chords as
       records ({@link formatCommands}). Leaving it in place would fire ⌘K twice, and the second
       call re-mounts the link popover over the URL field the first one opened. */
    // `scroll` doesn't bubble but IS deliverable capture-phase at the document — one app-lifetime
    // Listener covers .content-edit-canvas (edit mode), window scrolls, and any future scroll
    // Container, keeping the position:fixed bar tracking its (scrolling) anchor.
    document.addEventListener("scroll", onCanvasScroll, { capture: true, passive: true });
    _formatShortcutBound = true;
  }
}

/** Register the parent-document scroll listener exactly once. */
let _formatShortcutBound = false;

/** One reposition per frame, no matter how many scroll events land in it. */
let _scrollRafPending = false;

/**
 * Reposition the bar on a canvas-area scroll — rAF-throttled and via the style fast path ({@link
 * repositionBlockActionBar}), NOT a full lit re-render (which would tear down and re-create the
 * drag-handle's pragmatic-dnd registration every frame). Exported for tests.
 *
 * @param {Event} e
 */
export function onCanvasScroll(e: Event): void {
  if (!_ctx || isLinkPopoverOpen()) {
    return;
  }
  if (activeTab.value?.session.selection.length === 0) {
    return;
  }
  const mode = _ctx.getCanvasMode();
  if (mode !== "design" && mode !== "edit") {
    return;
  }
  // Only canvas-area scrolls (or the window itself) move the anchor; left/right panel scrolling
  // Never does.
  const isCanvasScroll =
    e.target === document || (e.target instanceof Node && stageContaining(e.target) !== null);
  if (!isCanvasScroll || _scrollRafPending) {
    return;
  }
  _scrollRafPending = true;
  requestAnimationFrame(() => {
    _scrollRafPending = false;
    repositionBlockActionBar();
  });
}

/**
 * Position-only fast path: move the standing bar to the anchor's current position (fresh
 * {@link getEditBarAnchorRect} — the iframe's GBCR moves with the scroll). Hides via `visibility`
 * when the anchor left the canvas area so the mounted document — and with it the drag handle's dnd
 * registration and whatever holds the caret — survives; a bar hidden by the `visible` switch is
 * genuinely torn down, which is right for a dismissal and wrong for a scroll that will bring the
 * anchor straight back.
 */
function repositionBlockActionBar(): void {
  const surface = _surface;
  if (!surface || !_view.visible) {
    renderBlockActionBar();
    return;
  }
  const anchor = getEditBarAnchorRect();
  const pos = anchor ? barPosition(anchor) : null;
  if (!pos) {
    applyBarView({ ..._view, offscreen: true });
    return;
  }
  applyBarView({ ..._view, barX: pos.left, barY: pos.top, offscreen: false });
  requestAnimationFrame(() => {
    const bar = surface.bar();
    if (bar) {
      clampBarToWindow(bar);
    }
  });
}

/** The bar's own height plus its 4px stand-off: the room it needs ABOVE an anchor to stand there. */
const BAR_CLEARANCE = 38;

/**
 * The bar's position for `anchor` (flipping below the element when it cannot stand above it), or
 * null when the anchor's vertical extent has left the canvas area — the popover layer has no
 * clipping, so a clamped bar would float detached over the app toolbar / panel headers.
 *
 * @param {{ left: number; top: number; height: number }} anchor
 */
function barPosition(anchor: {
  left: number;
  top: number;
  height: number;
}): { left: number; top: number } | null {
  /* Clipped against the stage the CARET is on. The bar anchors to one selection in one document,
     and the bar is one element, so "is the anchor still on screen" is a question about ONE pane's
     stage — and the pane is the FOCUSED one, because that is where the caret is. This asked
     "the stage showing the active tab", which was the same answer only while a tab could be on
     screen in one place; with a document displayed in two panes it picked whichever came first in
     the grid, and clipped the bar against a stage the author is not typing in.
     …and against the box that SCROLLS, where the stage has one: Edit's page scroller. Over a
     collection entry the writing banner stands above it in the same stage cell, so a node
     scrolled up under the banner is still inside the stage while nobody can see it — and the bar
     would float over the banner, pointing at a node it covers. Everywhere else there is no
     scroller and the stage is the viewport, as it always was. */
  const surface = activeCanvasSurface();
  const viewport = panelOfSurface(surface)?.scrollContainer ?? stageOf(surface);
  const box = viewport ? rectOf(viewport) : null;
  if (box && (anchor.top + anchor.height < box.top || anchor.top > box.bottom)) {
    return null;
  }
  /* ABOVE the anchor where the bar fits above it INSIDE that viewport, and BELOW it where it does
     not. The flip used to be decided against a flat 80 in WINDOW coordinates, the app's own top
     chrome, which is the same answer only while the viewport starts near the top of the window.
     Edit's scroller can start under the writing banner, so an anchor whose top had scrolled under
     it while its bottom was still on screen put the bar ON the banner, taking its clicks. Flipped
     is better than hidden: the element is visible, so its bar should be, and
     past the clip above the anchor's bottom edge is inside the viewport, so the flipped bar is too.
     The fallback is that same 80px of chrome, for a stage no pass has measured yet. */
  const ceiling = box ? box.top : 80 - BAR_CLEARANCE;
  const above = anchor.top - BAR_CLEARANCE;
  if (above >= ceiling) {
    return { left: anchor.left, top: above };
  }
  /* Below it, and kept INSIDE the viewport: an element taller than what is left of the scroller has
     its bottom edge off screen, and the bar would follow it there — over the status bar, or over
     whatever the pane below is showing. Clamped, it stands on that element's last visible strip,
     still pointing at it and still inside the scroller. */
  const below = anchor.top + anchor.height + 4;
  return {
    left: anchor.left,
    top: box ? Math.max(box.top, Math.min(below, box.bottom - BAR_CLEARANCE)) : below,
  };
}

/**
 * Pull the bar back inside the window's right edge.
 *
 * A measurement and a write of the value it measured, which is why it stays imperative and stays
 * here: the bar's own box is the input, and no projection can carry a number that depends on the
 * layout the projection produced. It writes the same custom property the document's `left` reads.
 *
 * **It releases its own previous write before measuring, and that is load-bearing.** The projected
 * position is set on the document's ROOT and reaches the bar by inheritance, while this override is
 * set on the bar itself — and a value an element carries always beats one it inherits, at every
 * specificity. So a clamp that was never released would pin the bar at the right edge for the rest
 * of the session, and every later `barX` would be projected into a variable nothing reads. Removing
 * it first also makes the measurement the right one: the box is read at the position the projection
 * asked for, rather than at the position the last clamp left it in.
 *
 * @param {HTMLElement} bar
 */
function clampBarToWindow(bar: HTMLElement): void {
  bar.style.removeProperty("--jx-bar-x");
  const barRect = rectOf(bar);
  if (barRect.right > window.innerWidth) {
    bar.style.setProperty("--jx-bar-x", `${Math.max(0, window.innerWidth - barRect.width)}px`);
  }
}

/**
 * The inline-format vocabulary, as records.
 *
 * **What this replaces, and what it revives.** Bold, Italic, Code and Link had chords printed in
 * three places — a tooltip, a spec table, a data file's `shortcut: "Cmd+B"` string that is wrong on
 * every Windows machine — and lived in a hand-written `keydown` switch that returned early whenever
 * focus was inside the canvas iframe, which is exactly when a caret exists. Inside the frame
 * `iframe-keys.ts` refused to forward them "because the engine handles them", and the engine did
 * not: the parent's `editor/inline-edit.ts` keydown listener is attached to the BLOCK while the
 * editing host is the canvas container, and `canvas/editable-actions.ts` rejects the browser's own
 * `formatBold` because Jx owns its markup. So ⌘B in the canvas did nothing at all, in an app whose
 * toolbar advertised it.
 *
 * They are the case that justifies the record's two fields (specs/studio.md §13.2–§13.3), so they
 * are written the way it says: `level: "selection"` — a range inside the selected node is still the
 * selection, and a fifth `range` level would demand a fifth region — with `keyScope: "caret"`,
 * which is what makes the chord live only where a caret is. They were, until this change, the only
 * capability in Studio with a chord and no record.
 *
 * **The set is the schema's, the verbs are the registry's.** `data/elements-meta.json` says which
 * of the eight a given tag accepts (`$inlineActions`), so the bar draws four on an `<h1>` and eight
 * on a `<p>`; what each one is CALLED, which chord it holds and what it does are on the record.
 * That is the same division §6.6 makes for value sources — caps derive from the schema, behaviour
 * does not.
 *
 * `when` is {@link CommandContext.caret.inCanvas} and not `caret.active`: the caret stack is live
 * in every parent-realm text field too, and ⌘K firing there would re-mount the link popover over
 * the URL the author is typing into it.
 */
export function formatCommands(): AnyCommand[] {
  const record = (
    command: InlineFormatCommand,
    title: string,
    icon: string,
    keybinding?: string,
  ): AnyCommand => {
    const entry: AnyCommand = {
      category: "Edit",
      group: "6_format",
      icon,
      id: `format.${command}`,
      keyScope: "caret",
      level: "selection",
      menus: ["blockbar/format", "palette"],
      requires: "a text caret in the canvas",
      run: () => {
        postApplyFormat({ command });
      },
      title,
      undo: "document",
      when: (ctx: CommandContext) => ctx.caret.inCanvas,
    };
    if (keybinding !== undefined) {
      entry.keybinding = keybinding;
    }
    return entry;
  };

  return [
    record("bold", "Bold", "text-b", "mod+b"),
    record("italic", "Italic", "text-italic", "mod+i"),
    record("underline", "Underline", "text-underline", "mod+u"),
    record("strikethrough", "Strikethrough", "text-strikethrough"),
    record("superscript", "Superscript", "text-superscript"),
    record("subscript", "Subscript", "text-subscript"),
    record("code", "Code", "code", "mod+`"),
    {
      category: "Edit",
      group: "6_format",
      icon: "link",
      id: "format.link",
      /* ⌘K, at `caret` scope, beside `palette.open`'s global ⌘K. Two scopes may hold one chord —
         that is what a shadowing ladder is — and the caret's wins only while a caret is in the
         page. `commands/registry.ts`'s dispatcher takes the narrowest AVAILABLE claimant, so with
         focus in a panel field (where this record's `when` is false) ⌘K still opens the palette. */
      keybinding: "mod+k",
      keyScope: "caret",
      level: "selection",
      menus: ["blockbar/format", "palette"],
      requires: "a text caret in the canvas",
      run: () => {
        openLinkPopoverFromShortcut();
      },
      title: "Link…",
      undo: "document",
      when: (ctx: CommandContext) => ctx.caret.inCanvas,
    },
  ];
}

// ─── The selection command layer ─────────────────────────────────────────────

/** Enough of a tab for the structural verbs. Mirrors `activeTab.value`'s non-null type. */
type ActiveTab = NonNullable<typeof activeTab.value>;

/**
 * The node the selection verbs act on, when it is not simply the selection.
 *
 * The block action bar's target IS the selection. An Outline row's target is the ROW'S node —
 * `PLACEMENT_MATRIX["outline/row"]` says so ("row actions act on the row's node"), and a hovered
 * row is not the selected one. Rather than teach every record a second argument, the surface
 * declares the target for the duration of one synchronous render or one click
 * ({@link withCommandTarget}); the records keep reading one function.
 */
let _commandTarget: JxPath | null = null;

/** The path the selection verbs currently address: an explicit target, else the selection. */
export function commandTargetPath(): JxPath | null {
  return _commandTarget ?? primarySelection(activeTab.value?.session.selection);
}

/**
 * The paths a BATCH verb addresses — Delete and Duplicate, the two that are meaningful on a set.
 *
 * An explicit target wins outright and is always exactly one path:
 * `PLACEMENT_MATRIX["outline/row"]` says a row action acts on the row's node, and a hovered row is
 * not the selection. With no explicit target this is the whole selection, so `length === 1` hands
 * back the single path the verbs have always received.
 *
 * The move verbs deliberately do NOT use this. "Move six nodes up one slot" has no single answer
 * when they are not siblings, and every one of them is `childIndex` arithmetic against a parent
 * that the previous move just renumbered.
 *
 * @returns {JxPath[]}
 */
export function commandTargetPaths(): JxPath[] {
  if (_commandTarget) {
    return [_commandTarget];
  }
  return activeTab.value?.session.selection ?? [];
}

/** Run `fn` with `path` as the command target. Synchronous — the target never outlives the call. */
export function withCommandTarget<T>(path: JxPath, fn: () => T): T {
  const previous = _commandTarget;
  _commandTarget = path;
  try {
    return fn();
  } finally {
    _commandTarget = previous;
  }
}

/** Whether `node` is an instance of a registered project component. */
function isComponentInstanceNode(node: JxMutableNode | null | undefined): boolean {
  const tag = node?.tagName;
  const literal = displayTagName(tag);
  return Boolean(literal.includes("-") && componentRegistry.some((c) => c.tagName === literal));
}

/**
 * The {@link CommandContext} the selection verbs are evaluated against.
 *
 * Only the groups these records read are populated; everything else keeps `emptyContext`'s honest
 * cold-start value. `isRoot` is `parentElementPath(path) === null`, which is the same test in both
 * document modes: a content root sits at `[]`, an element root at `[]` too, and every movable node
 * has a `[…, "children", i]` tail.
 */
export function selectionCommandContext(): CommandContext {
  const tab = activeTab.value;
  const path = commandTargetPath();
  const node = tab && path ? getNodeAtPath(tab.doc.document, path) : null;
  return makeContext({
    /* The caret, as this surface knows it. `getEditSnapshot().editing` IS "a caret session is live
       in the canvas" — the same fact `commands/live-context.ts` derives from the bridge for the
       app-wide registry — and the format records are gated on it, so without this line the bar
       would draw its own format cluster permanently hidden. `active` and `inCanvas` are the same
       answer here because this surface has no parent-realm text field to confuse it with. */
    caret: { active: getEditSnapshot().editing, inCanvas: getEditSnapshot().editing },
    // The editor kind is part of the answer, not a default: `makeContext` fills it with "none",
    // Which now reads as "not a canvas" and would hide the bar's own verbs from itself.
    editor: { kind: tab ? editorKindForMode(tab.session.ui.canvasMode) : "none" },
    document: { open: Boolean(tab) },
    selection: {
      count: path ? 1 : 0,
      isComponentInstance: isComponentInstanceNode(node),
      isRoot: path ? parentElementPath(path) === null : false,
      kind: displayTagName(node?.tagName),
    },
  });
}

/** The structural facts a move verb needs. `null` when the target cannot be moved at all. */
interface StructuralTarget {
  tab: ActiveTab;
  path: JxPath;
  index: number;
  parentPath: JxPath;
  siblings: (JxMutableNode | string)[];
}

/** Resolve the current command target to its parent/index/siblings, or `null` if it has none. */
function structuralTarget(path: JxPath | null = commandTargetPath()): StructuralTarget | null {
  const tab = activeTab.value;
  if (!tab || !path) {
    return null;
  }
  /* THE SAME CONJUNCT `hasSelection` CARRIES, and for the same reason it gives. Four movers gate on
     this function and none of them asked what editor is open, while their peers Delete and
     Duplicate did — so with Project Settings focused the Outline row menu dropped Delete and
     Duplicate and still rendered Move Up / Move Down / Move Into Previous / Move Out of Parent.
     Those four `transactDoc` element splices straight into `project.json` through the transaction
     log and then rewrite `session.selection`; the write lands and is saved. One surface, two rules,
     and the loose ones were the mutating majority. Asked once, here, because all four share it. */
  if (editorKindForMode(tab.session.ui.canvasMode) !== "canvas") {
    return null;
  }
  const index = childIndex(path);
  const parentPath = parentElementPath(path);
  if (!isNumber(index) || !parentPath) {
    return null;
  }
  const parentNode = getNodeAtPath(tab.doc.document, parentPath);
  if (!parentNode) {
    return null;
  }
  return { index, parentPath, path, siblings: childList(parentNode), tab };
}

/**
 * Whether `node` can accept a dropped-in sibling — the precondition for "move into previous".
 *
 * A void element cannot; an element whose only children are inline (a paragraph's `<em>`) is a text
 * block, not a container, and nesting a block inside it produces invalid markup.
 */
function isContainerNode(node: JxMutableNode | string | null | undefined): boolean {
  if (!isNonNullObject(node)) {
    return false;
  }
  if (VOID_ELEMENTS.has((displayTagName(node.tagName) || "div").toLowerCase())) {
    return false;
  }
  const { children } = node;
  if (!children) {
    return false;
  }
  if (!Array.isArray(children)) {
    return isMappedArray(children);
  }
  return (
    children.length === 0 || children.some((c) => isNonNullObject(c) && !isInlineElement(c, node))
  );
}

function canMoveUp(): boolean {
  const target = structuralTarget();
  return target !== null && target.index > 0;
}

function canMoveDown(): boolean {
  const target = structuralTarget();
  return target !== null && target.index < target.siblings.length - 1;
}

function canMoveIn(): boolean {
  const target = structuralTarget();
  if (target === null || target.index === 0) {
    return false;
  }
  const previous = target.siblings[target.index - 1];
  /* SAFETY: isContainerNode holds only for an element object. */
  return isContainerNode(previous) && !instanceHoldsNothing(previous as JxMutableNode);
}

function canMoveOut(): boolean {
  const target = structuralTarget();
  return (
    target !== null &&
    parentElementPath(target.parentPath) !== null &&
    isNumber(childIndex(target.parentPath))
  );
}

/** Move the target up one slot among its siblings, keeping it selected. */
function moveTargetUp(): void {
  const target = structuralTarget();
  if (!target || target.index === 0) {
    return;
  }
  const { index, parentPath, path, tab } = target;
  transactDoc(tab, (t) => mutateMoveNode(t, path, parentPath, index - 1));
  tab.session.selection = [[...parentPath, "children", index - 1]];
}

/** Move the target down one slot among its siblings, keeping it selected. */
function moveTargetDown(): void {
  const target = structuralTarget();
  if (!target || target.index >= target.siblings.length - 1) {
    return;
  }
  const { index, parentPath, path, tab } = target;
  // `index + 2`: mutateMoveNode removes before it inserts, so a same-parent move down needs the
  // Post-removal index of the slot AFTER the next sibling.
  transactDoc(tab, (t) => mutateMoveNode(t, path, parentPath, index + 2));
  tab.session.selection = [[...parentPath, "children", index + 1]];
}

/** Append the target to its previous sibling, making it that element's last child. */
function moveTargetIn(): void {
  const target = structuralTarget();
  if (!canMoveIn() || !target) {
    return;
  }
  const { index, parentPath, path, tab } = target;
  const prevPath = [...parentPath, "children", index - 1];
  const { length } = childList(getNodeAtPath(tab.doc.document, prevPath));
  transactDoc(tab, (t) => mutateMoveNode(t, path, prevPath, length));
  tab.session.selection = [[...prevPath, "children", length]];
}

/** Lift the target out of its parent, landing it directly after that parent. */
function moveTargetOut(): void {
  const target = structuralTarget();
  if (!target) {
    return;
  }
  const grandparent = parentElementPath(target.parentPath);
  const parentIndex = childIndex(target.parentPath);
  if (!grandparent || !isNumber(parentIndex)) {
    return;
  }
  transactDoc(target.tab, (t) => mutateMoveNode(t, target.path, grandparent, parentIndex + 1));
  target.tab.session.selection = [[...grandparent, "children", parentIndex + 1]];
}

/**
 * Delete every targeted node, leaving the primary's parent selected (never a dangling path).
 *
 * One transaction, therefore one undo step — a six-node delete that produced six history entries
 * would make ⌘Z a rebuild rather than a reversal.
 *
 * **A delete that removes nothing moves nothing.** The selection jump is the visible half of this
 * verb, and running it over an unchanged document is the app telling the author something happened
 * when nothing did. There are two ways to remove nothing, and each is checked on its own side of
 * the transaction:
 *
 * - `mutateRemoveNodes` removes exactly {@link structuralBatch}, which drops every path that names
 *   no splice coordinate — the document element, a repeater's map template, a `$switch` case. A
 *   target made only of those filters out entirely, and calling `transactDoc` anyway would ALSO
 *   mark the tab dirty and push an undo step that reverses nothing. So an empty batch returns
 *   before the transaction rather than after it.
 * - `transactDoc` itself declines while a peer holds source-canonical, and says so by leaving the
 *   document root reference — which it otherwise always replaces — exactly as it found it.
 */
function deleteTarget(): void {
  const tab = activeTab.value;
  const paths = commandTargetPaths();
  const path = commandTargetPath();
  // An empty target and a target of nothing-spliceable are the same answer: `structuralBatch([])`
  // Is `[]`, so one test covers both.
  if (!tab || !path || structuralBatch(paths).length === 0) {
    return;
  }
  const documentBefore = tab.doc.document;
  transactDoc(tab, (t) => mutateRemoveNodes(t, paths));
  if (tab.doc.document === documentBefore) {
    return;
  }
  const parentPath = parentElementPath(path);
  tab.session.selection = parentPath ? [parentPath] : [];
}

/** Duplicate every targeted node in one transaction, selecting the copies. */
function duplicateTarget(): void {
  const tab = activeTab.value;
  const paths = commandTargetPaths();
  if (!tab || paths.length === 0) {
    return;
  }
  transactDoc(tab, (t) => mutateDuplicateNodes(t, paths));
}

/** Select the target's parent element. */
function selectParentOfTarget(): void {
  const tab = activeTab.value;
  const path = commandTargetPath();
  const parentPath = path ? parentElementPath(path) : null;
  if (tab && parentPath) {
    tab.session.selection = [parentPath];
  }
}

/** What the structural selection verbs need that this module does not own. */
export interface SelectionCommandDeps {
  /** Open the component definition behind the selected instance. */
  navigateToComponent: (path: string) => void;
  /** Lift the selection into a new component file. */
  convertToComponent: () => void;
}

/** A target exists at all — the `when` every selection verb shares. */
const hasTarget = (ctx: CommandContext) => ctx.selection.count > 0;

/**
 * The structural selection verbs, defined once.
 *
 * `group` keys are ordering keys, not categories: the four moves sort ahead of `3_structure`
 * (Duplicate, from `commands/defaults.ts`) and `9_danger` (Delete, likewise), which is the order
 * the bar and the Outline rows both render in.
 *
 * No `keybinding` is claimed here on purpose. The chord table belongs to `editor/shortcuts.ts`'s
 * scope-stack dispatcher (§13.3); claiming chords from a panel would decide its contents by
 * accident. The buttons still print the chords of the records that DO carry them.
 */
export function registerSelectionCommands(
  registry: CommandRegistry,
  deps: SelectionCommandDeps,
): void {
  registry.registerAll([
    {
      category: "Selection",
      enablement: canMoveUp,
      group: "1_move_1",
      icon: "arrow-up",
      id: "selection.moveUp",
      keyScope: "canvas",
      level: "selection",
      menus: ["blockbar", "outline/row"],
      requires: "an element with a sibling above it",
      run: () => moveTargetUp(),
      title: "Move Up",
      undo: "document",
      when: hasTarget,
    },
    {
      category: "Selection",
      enablement: canMoveDown,
      group: "1_move_2",
      icon: "arrow-down",
      id: "selection.moveDown",
      keyScope: "canvas",
      level: "selection",
      menus: ["blockbar", "outline/row"],
      requires: "an element with a sibling below it",
      run: () => moveTargetDown(),
      title: "Move Down",
      undo: "document",
      when: hasTarget,
    },
    {
      category: "Selection",
      enablement: canMoveIn,
      group: "1_move_3",
      icon: "arrow-right",
      id: "selection.moveIn",
      keyScope: "canvas",
      level: "selection",
      menus: ["outline/row"],
      requires: "a container directly above the element",
      run: () => moveTargetIn(),
      title: "Move Into Previous",
      undo: "document",
      when: hasTarget,
    },
    {
      category: "Selection",
      enablement: canMoveOut,
      group: "1_move_4",
      icon: "arrow-left",
      id: "selection.moveOut",
      keyScope: "canvas",
      level: "selection",
      menus: ["outline/row"],
      requires: "an element nested inside another",
      run: () => moveTargetOut(),
      title: "Move Out of Parent",
      undo: "document",
      when: hasTarget,
    },
    // Convert / Edit are one slot with two states, not two optional buttons: `when` splits them on
    // "is this a component instance", so exactly one of the pair renders for any selection and the
    // Bar keeps its shape.
    {
      category: "Selection",
      // …and the same conjunct here: Convert to Component starts a project-level flow, so it must
      // Not be reachable from a config node drawn as a layer tree.
      enablement: (ctx) =>
        Boolean(ctx.selection.kind) && !ctx.selection.isRoot && ctx.editor.kind === "canvas",
      group: "4_component",
      icon: "cube",
      id: "selection.convertToComponent",
      level: "selection",
      // Three surfaces, ONE record. `editor/context-menu.ts` carried a second `convertToComponent`
      // With the same title and a different `when`, invisible to every registry but its own popover.
      menus: ["blockbar", "context/element", "palette"],
      requires: "an element that is not the document root",
      // Deliberately NOT awaited: `convertToComponent()` resolves when the human answers the name
      // Dialog, and a command whose promise waits on a person is a command nothing automated can
      // Call. `run()` means "start this flow", the same as `settings.open` and `project.new`.
      run: () => {
        void deps.convertToComponent();
      },
      title: "Convert to Component",
      undo: "project",
      when: (ctx) => ctx.selection.count > 0 && !ctx.selection.isComponentInstance,
    },
    {
      category: "Selection",
      group: "4_component",
      icon: "pencil-simple",
      id: "selection.editComponent",
      level: "selection",
      menus: ["blockbar", "context/element", "palette"],
      requires: "a component instance",
      run: () => {
        const node = componentOfTarget();
        if (node) {
          deps.navigateToComponent(node);
        }
      },
      title: "Edit Component",
      undo: "none",
      when: (ctx) => ctx.selection.isComponentInstance,
    },
  ] satisfies AnyCommand[]);
}

/** The component file behind the current target, when it is an instance. */
function componentOfTarget(): string | null {
  const tab = activeTab.value;
  const path = commandTargetPath();
  const node = tab && path ? getNodeAtPath(tab.doc.document, path) : null;
  const entry = componentRegistry.find((c) => c.tagName === node?.tagName);
  return entry?.path ?? null;
}

/** The registry the two selection surfaces render. Injected by a host, or built on first use. */
let _registry: CommandRegistry | null = null;

/**
 * Hand the surfaces the app-wide registry (or `null` to drop back to the surface's own).
 *
 * A host that injects one is responsible for two things: registering
 * {@link registerSelectionCommands}, and building its `getContext` so it honours
 * {@link commandTargetPath} — otherwise an Outline row's buttons report the SELECTION's enablement
 * rather than the row's.
 */
export function useCommandRegistry(registry: CommandRegistry | null): void {
  _registry = registry;
}

/**
 * The registry the block action bar and the Outline rows render.
 *
 * Until a host bootstrap injects one there is no app-wide registry, so this builds the surface's
 * own: the SELECTION-level slice of `commands/defaults.ts` (which is where Delete, Duplicate and
 * Select Parent are defined, with `blockbar` / `outline/row` already declared) plus the structural
 * verbs above. The other levels are filtered out rather than stubbed — Save is not this surface's
 * to own, and a registry holding a no-op `file.save` would be a lie.
 */
export function selectionCommandRegistry(): CommandRegistry {
  if (_registry) {
    return _registry;
  }
  const registry = createCommandRegistry({ getContext: selectionCommandContext });
  const deps: CommandDeps = {
    ...noopCommandDeps(),
    deleteSelection: deleteTarget,
    duplicateSelection: duplicateTarget,
    selectParent: selectParentOfTarget,
  };
  registry.registerAll(defaultCommands(deps).filter((command) => command.level === "selection"));
  registerSelectionCommands(registry, {
    convertToComponent: () => convertToComponent(),
    navigateToComponent: (path) => _ctx?.navigateToComponent(path),
  });
  // The format cluster renders from records like every other button on this bar, so the surface's
  // Own registry has to hold them — otherwise `keymap.formatBinding("format.bold")` has nothing to
  // Format and the tooltip goes back to the hardcoded `Cmd+B` this change deleted.
  registry.registerAll(formatCommands());
  // The Outline's action bar renders `outline/toolbar` from this same registry.
  registry.registerAll(outlineCommands());
  _registry = registry;
  return registry;
}

/** How many verb buttons render before the rest fold into `⋮` (studio-ui-guidelines.md §12.1). */
export const BLOCKBAR_MAX_ITEMS = 5;

/**
 * The tooltip: the chord when the control can act, the `requires` sentence when it cannot.
 *
 * Both strings come from the record. The accessible name stays the bare `title` either way, so a
 * screen reader announces "Delete", not "Delete, requires an element selection".
 */
export function commandTooltip(registry: CommandRegistry, command: AnyCommand): string {
  const reason = registry.disabledReason(command.id);
  if (reason !== undefined) {
    return `${command.title} — requires ${reason}`;
  }
  const chord = registry.keymap.formatBinding(command.id);
  return chord ? `${command.title} (${chord})` : command.title;
}

/**
 * Run a command, swallowing the refusal a disabled control should never have produced — and
 * reporting, through `commands/run-reported.ts`, the one an enabled control can still meet: a `run`
 * body that throws or rejects.
 */
export function runCommand(registry: CommandRegistry, id: string, target?: JxPath | null): void {
  const invoke = () => {
    if (registry.isEnabled(id)) {
      void runReported(registry, id, undefined, "Editor");
    }
  };
  if (target) {
    withCommandTarget(target, invoke);
  } else {
    invoke();
  }
}

/**
 * One button, projected from its record.
 *
 * The surface is told what a button says, never asked to work it out: the glyph is the record's own
 * kit name, the tooltip is {@link commandTooltip}, and `disabled` is the registry's refusal rather
 * than a second opinion this module could hold about the same record.
 */
function toolOf(
  registry: CommandRegistry,
  command: AnyCommand,
  extra: { disabled?: boolean; selected?: boolean; value?: string } = {},
): BlockBarTool {
  return {
    destructive: command.destructive === true,
    disabled: extra.disabled ?? registry.disabledReason(command.id) !== undefined,
    hasIcon: Boolean(command.icon),
    icon: command.icon ?? "",
    id: command.id,
    selected: extra.selected ?? false,
    title: command.title,
    tooltip: commandTooltip(registry, command),
    value: extra.value ?? "",
  };
}

// ─── The mounted surface ─────────────────────────────────────────────────────

/** The bar's surface, mounted on the first render and kept for the life of the window. */
let _surface: BlockBarSurface | null = null;

/** The last projection handed to the surface, so a fast path can vary one field of it. */
let _view: BlockBarView = emptyBlockBarView();

/** Which of the bar's buttons has its list or popover showing: a slot name, a pill's key, or "". */
let _openSlot = "";

/** The `expanded` callback of the button in `slot`. */
function slotExpanded(slot: string): (open: boolean) => void {
  return (open) => {
    if (open) {
      _openSlot = slot;
    } else if (_openSlot === slot) {
      _openSlot = "";
    }
    applyBarView(_view);
  };
}

/** `showSlashMenu` under one of the bar's buttons, which says while it is open. */
function showBarMenu(
  slot: string,
  anchor: HTMLElement,
  options: Parameters<typeof showSlashMenu>[2],
): void {
  const expanded = slotExpanded(slot);
  const closed = () => expanded(false);
  showSlashMenu(anchor, "", { ...options, onDismiss: closed, onReplaced: closed });
  expanded(true);
}

/** Hand the surface a projection, remembering it. */
function applyBarView(projection: BlockBarView): void {
  const next: BlockBarView = {
    ...projection,
    caseOpen: _openSlot === "case",
    insertOpen: _openSlot === "insert",
    pills: projection.pills.map((pill) => ({ ...pill, open: pill.key === _openSlot })),
    rowsOpen: _openSlot === "rows",
    tagOpen: _openSlot === "tag",
  };
  _view = next;
  const toolbar = _surface?.toolbar() ?? null;
  const slot = toolbar ? keyboardSlot(toolbar) : -1;
  _surface?.update(next);
  if (toolbar && slot >= 0) {
    keepKeyboardInBar(toolbar, slot);
  }
}

/**
 * Where the keyboard is in the bar, as a place among the controls that can act, or -1 when focus is
 * not on the bar. The place is what lets focus go to the control that takes it over after a
 * repaint.
 */
function keyboardSlot(toolbar: HTMLElement): number {
  const active = document.activeElement;
  if (!active || !toolbar.contains(active)) {
    return -1;
  }
  let slot = 0;
  for (const item of itemsOf(toolbar)) {
    if (item === active || item.contains(active)) {
      return slot;
    }
    if (!(item.disabled ?? item.hasAttribute("disabled"))) {
      slot += 1;
    }
  }
  return -1;
}

/**
 * A verb that disables the control the keyboard is on takes the focus with it: Move Up at the top
 * of the document disables itself once the block is there. The bar's Escape never sees a key
 * pressed with nothing focused, so Escape would not return the caret (studio.md §8.2.8). Once the
 * repaint has settled, focus the bar has lost, or left on a control that can no longer act, goes to
 * the control that now holds the same place.
 */
function keepKeyboardInBar(toolbar: HTMLElement, slot: number): void {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    const dropped = active === null || active === document.body || active.hasAttribute("disabled");
    if (dropped && toolbar.isConnected) {
      focusItem(toolbar, slot);
    }
  });
}

/**
 * The layer slot the bar draws into, mounting the document the first time it is asked for.
 *
 * One mount for the life of the window: a document reconciles by assignment, so hiding the bar is a
 * `visible` switch rather than a teardown, and the caret, the drag registration and an open link
 * panel all survive a repaint that would have re-rendered a template.
 */
function ensureSurface(): BlockBarSurface {
  if (!view.blockActionBarEl) {
    view.blockActionBarEl = getLayerSlot("popover", "block-action-bar");
  }
  _surface ??= mountBlockActionBar(view.blockActionBarEl, {
    applyLink: (href) => {
      postApplyFormat({ command: "link", href: href || "" });
    },
    leaveBar: leaveBlockBar,
    onDragHandle: attachDragHandle,
    openCaseMenu,
    openMergeTags: openMergeTagMenu,
    openPill,
    openRowsMenu,
    openOverflow: (anchor) => {
      const registry = selectionCommandRegistry();
      showCommandOverflow(
        anchor,
        registry,
        registry.forPlacement("blockbar").slice(BLOCKBAR_MAX_ITEMS),
        null,
        setBarOverflowOpen,
      );
    },
    openTagMenu: openConvertMenu,
    removeLink: () => {
      postApplyFormat({ command: "link", href: null });
    },
    run: (id) => runCommand(selectionCommandRegistry(), id),
    selectParent: () => runCommand(selectionCommandRegistry(), "selection.selectParent"),
    stepRow,
  });
  return _surface;
}

/**
 * Register the drag handle the document just drew.
 *
 * Released before installed, always. The handle's node is re-created every time the bar is hidden
 * and shown again, and two live pragmatic-dnd registrations on one handle is a drag that fires
 * twice — `view.selDragCleanup` is the single field that guarantees there is never more than one.
 * `canDrag` is asked at the PRESS rather than here, so a selection moving to the document root
 * greys the handle without any re-registration at all.
 *
 * @param {HTMLElement} handle
 */
function attachDragHandle(handle: HTMLElement): void {
  view.selDragCleanup?.();
  view.selDragCleanup = draggable({
    canDrag: () => structuralTarget(primarySelection(activeTab.value?.session.selection)) !== null,
    element: handle,
    getInitialData: () => ({
      // Snapshot the selection: the live array is a Vue reactive proxy, which structured clone
      // Rejects when the src crosses postMessage (DataCloneError killed the whole handle drag),
      // And a live reference would also mutate the retained srcData if the selection changed
      // Mid-drag.
      path: [...(primarySelection(activeTab.value?.session.selection) ?? [])],
      type: "tree-node",
    }),
    onGenerateDragPreview: ({
      nativeSetDragImage,
    }: {
      nativeSetDragImage: ((image: Element, x: number, y: number) => void) | null;
    }) => {
      // Suppress the native drag image; the cross-frame ghost is the drag affordance.
      disableNativeDragPreview({ nativeSetDragImage });
    },
  });
}

// ─── The `⋮` menu ────────────────────────────────────────────────────────────

/** The open overflow menu, so a second press (or a re-render) closes rather than stacks it. */
let _overflowHandle: MenuHandle | null = null;

/** Whether the BAR's own `⋮` menu is open; an Outline row's menu is not the bar's. */
let _barOverflowOpen = false;

/** The bar's `⋮` `expanded` callback. */
function setBarOverflowOpen(open: boolean): void {
  _barOverflowOpen = open;
  if (_view.overflowOpen !== open) {
    applyBarView({ ..._view, overflowOpen: open });
  }
}

/** Close the block action bar's `⋮` menu if it is open. */
export function dismissBlockBarOverflow(): void {
  const handle = _overflowHandle;
  _overflowHandle = null;
  handle?.close();
}

/**
 * Show the `⋮` menu under `anchor`. Rows carry the same names, chords and refusals as the buttons.
 *
 * Shared by the block action bar and the Outline rows, and it is the KIT menu
 * (`surfaces/menu.json`, studio-ui-guidelines.md §12.5) rather than a list of this surface's own:
 * one popover, one roving caret, one typeahead, one Escape. `target` (the Outline row's node) is
 * captured per row and re-applied when a row is chosen, because a row action acts on the row's node
 * and the hovered row is not the selected one.
 */
export function showCommandOverflow(
  anchor: HTMLElement,
  registry: CommandRegistry,
  commands: readonly AnyCommand[],
  target: JxPath | null = null,
  expanded?: (open: boolean) => void,
): void {
  dismissBlockBarOverflow();
  // Resolve every row's name / chord / refusal against the TARGET, not the selection, before the
  // Rows are handed over — the menu prints what it is given.
  const project = (): MenuRowProjection[] =>
    commands.map((command, index) => {
      const chord = registry.keymap.formatBinding(command.id);
      const reason = registry.disabledReason(command.id);
      const row: MenuRowProjection = {
        destructive: command.destructive === true,
        disabled: reason !== undefined,
        dividerAbove: index > 0 && command.destructive === true,
        id: command.id,
        run: () => {
          runCommand(registry, command.id, target);
        },
        title: command.title,
      };
      if (chord) {
        row.chord = chord;
      }
      if (reason !== undefined) {
        row.requires = reason;
      }
      return row;
    });
  const rows = target ? withCommandTarget(target, project) : project();
  _overflowHandle = openMenu({
    label: "More block actions",
    ...(expanded && { expanded }),
    onClosed: (closed) => {
      if (_overflowHandle === closed) {
        _overflowHandle = null;
      }
    },
    opener: anchor,
    region: "block-actions",
    rows,
  });
}

// ─── Keyboard ────────────────────────────────────────────────────────────────

/** Put the keyboard back in the canvas iframe, else its wrapper (the dynamic-tag popover's way out). */
export function returnFocusToCanvas(): void {
  // The FOCUSED pane's stage: the keyboard came from there and is going back there. Resolving it
  // From the active tab answered with whichever pane displays that document first.
  const stage = stageOf(activeCanvasSurface());
  const iframe = stage?.querySelector<HTMLElement>("iframe.jx-canvas-iframe");
  (iframe ?? stage)?.focus();
}

/** Where the keyboard was when Focus Block Actions ran; Escape gives it back (§8.2.8). */
let _entryOrigin: HTMLElement | null = null;

const CANVAS_FRAME = "iframe.jx-canvas-iframe";

/**
 * Focus Block Actions: move focus to the bar's first control that can act.
 *
 * The caret and the selection are made to agree first, keyed on where the key came from. From the
 * canvas frame with a caret live, the caret's block becomes the selection when it is not already in
 * it, because the bar is drawn over the caret and the author means that block. From anywhere else
 * the selection is what the author chose there, so a session still live on a block outside it is
 * ended. Entering also releases a suppressed bar, since asking for the bar is attention returning.
 *
 * @returns Whether a bar control took focus.
 */
export async function focusBlockBar(): Promise<boolean> {
  const active = document.activeElement;
  const inBar = active !== null && view.blockActionBarEl?.contains(active) === true;
  let pending: HTMLElement | null = _entryOrigin;
  if (!inBar) {
    pending = active instanceof HTMLElement && active !== document.body ? active : null;
  }
  const tab = activeTab.value;
  const { editing, snapshot } = getEditSnapshot();
  if (tab && editing && snapshot && !isSelected(tab.session.selection, snapshot.path)) {
    if (pending?.matches(CANVAS_FRAME)) {
      tab.session.selection = [[...snapshot.path]];
    } else {
      commitActiveEditSession();
    }
  }
  const wasDrawn = _surface?.toolbar() != null;
  _suppressedFor = null;
  renderBlockActionBar();
  let toolbar = _surface?.toolbar();
  if (!wasDrawn || !toolbar) {
    // The clamp waits a frame for the reconcile; so does a toolbar the render has just brought back.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        resolve();
      });
    });
    toolbar = _surface?.toolbar();
  }
  if (!toolbar || !focusItem(toolbar, 0)) {
    return false;
  }
  _entryOrigin = pending;
  return true;
}

/**
 * Focus Block Actions as a command record.
 *
 * It is a record, not a listener on the parent document, because the canvas frame forwards exactly
 * the chords the keymap binds (§13.3): a listener would never fire from a caret inside the frame.
 * `global` is the one scope live under the caret, in the canvas and in a dock, and a modal's
 * palette-only stack already refuses it. `when` follows the selection verbs; `enablement` asks
 * whether the bar can draw at all.
 */
/**
 * Give the keyboard to a canvas frame, with a caret in the selected block when it can hold one.
 * `origin` is the frame the keyboard came from; without one it is the focused pane's.
 */
function resumeInCanvas(origin: HTMLElement | null): void {
  const stage = stageOf(activeCanvasSurface());
  // Design mode draws a frame per breakpoint, so the active one comes before the first in the stage.
  const frame = origin?.isConnected
    ? origin
    : (getActivePanel()?.canvas.querySelector<HTMLElement>(CANVAS_FRAME) ??
      stage?.querySelector<HTMLElement>(CANVAS_FRAME));
  if (frame && resumeCanvasCaret(frame, primarySelection(activeTab.value?.session.selection))) {
    return;
  }
  (frame ?? stage)?.focus();
}

export function blockBarCommands(): AnyCommand[] {
  return [
    {
      category: "Selection",
      enablement: () => {
        // Not `projectBar()`: a caret needs no bar on screen, only a canvas that holds the block.
        const mode = _ctx?.getCanvasMode();
        return mode === "design" || mode === "edit";
      },
      group: "2_structure",
      id: "selection.editText",
      keybinding: "f2",
      keyScope: "canvas",
      level: "selection",
      menus: ["palette"],
      requires: "a block selected in the design or edit canvas",
      run: () => {
        // The frame puts the caret back where it was in this block, or at its start (§8.2.8).
        resumeInCanvas(null);
      },
      title: "Edit Text",
      when: hasSelection,
    },
    {
      category: "View",
      enablement: () => projectBar() !== null,
      group: "4_docks",
      id: "view.focusBlockActions",
      keybinding: "alt+f10",
      keyScope: "global",
      level: "application",
      menus: ["palette"],
      requires: "a block selected in the design or edit canvas",
      run: async () => {
        await focusBlockBar();
      },
      title: "Focus Block Actions",
      when: hasSelection,
    },
  ];
}

/**
 * Escape on the bar: hand the keyboard back to where it came from (studio.md §8.2.8). A control in
 * the parent gets its focus back; the canvas gets its caret back, resumed by the frame.
 */
export function leaveBlockBar(): void {
  dismissBlockBarOverflow();
  const origin = _entryOrigin;
  _entryOrigin = null;
  if (origin?.isConnected && !origin.matches(CANVAS_FRAME)) {
    origin.focus();
    return;
  }
  resumeInCanvas(origin);
}

// ─── The badge's convert list and the merge-tag list ─────────────────────────

/**
 * The tags this node may be converted into — empty for a component instance and for a repeater,
 * whose content is a `map` template rather than a tag.
 *
 * @param {JxMutableNode | null | undefined} node
 */
function convertTargetsFor(node: JxMutableNode | null | undefined): SlashCommand[] {
  if (!node) {
    return [];
  }
  const literal = displayTagName(node.tagName);
  const isComponent = literal.includes("-") && componentRegistry.some((c) => c.tagName === literal);
  if (isComponent || node.$prototype === "Array") {
    return [];
  }
  const children = childList(node);
  const [first] = children;
  const isEmpty =
    !node.textContent &&
    (children.length === 0 ||
      (children.length === 1 && isNonNullObject(first) && first.tagName === "br"));
  return getConvertTargets((literal || "div").toLowerCase(), isEmpty);
}

/**
 * Open the badge's convert list under it, and retag the node on a choice.
 *
 * Resolved at the PRESS rather than captured at projection time: the badge is one node for the life
 * of the mount, so a closure taken when it was drawn would retag whatever was selected then.
 *
 * @param {HTMLElement} anchor
 */
function openConvertMenu(anchor: HTMLElement): void {
  const tab = activeTab.value;
  const selection = primarySelection(tab?.session.selection);
  const node = tab && selection ? getNodeAtPath(tab.doc.document, selection) : null;
  const targets = convertTargetsFor(node);
  if (!selection || targets.length === 0) {
    return;
  }
  showBarMenu("tag", anchor, {
    commands: targets,
    onSelect: (cmd) => {
      transactDoc(activeTab.value, (t) => {
        mutateUpdateProperty(t, selection, "tagName", cmd.tag);
      });
    },
    showFilter: targets.length > 6,
  });
}

/**
 * Open the Insert list: every value a tag here can read, under the name a person calls it
 * (studio.md §6.9). Reuses the shared slash-menu surface (filter, keyboard, dismiss). A pick posts
 * an `insertData` intent, and the frame puts a chip at its caret: a tag, not the characters of
 * one.
 *
 * The rows are the tag popover's own Source rows (`sourceGroups`), so a value has one name on both
 * surfaces: inside a repeater the row's fields first, by their schema titles, then the page's data.
 * A whole object or list is left out: a tag in text would print it as `[object Object]`.
 *
 * @param {HTMLElement} anchor
 */
function openMergeTagMenu(anchor: HTMLElement): void {
  const tab = activeTab.value;
  const path = getEditSnapshot().snapshot?.path ?? primarySelection(tab?.session.selection);
  if (!tab || !path) {
    return;
  }
  const groups = sourceGroups(
    tab.doc.document,
    path,
    projectState?.projectConfig ?? null,
    /* SAFETY: the scope snapshot is the frame's resolved state as JSON, which a scope record is. */
    tab.session.canvas.scope as ScopeRecord | null,
  );
  showBarMenu("insert", anchor, {
    commands: groups.flatMap((group) =>
      group.rows
        .filter((row) => !row.composite)
        .map((row) => ({
          description: row.hint ?? "",
          group: group.label,
          label: row.label,
          tag: row.value,
        })),
    ),
    onSelect: (cmd) => postApplyFormat({ command: "insertData", token: cmd.tag }),
    showFilter: true,
  });
}

/**
 * Whether Insert dynamic tag can act on a block, and the words that say why when it cannot. A block
 * whose text is one `{ "$ref" }` holds the value as a whole: there is no text to put a chip in, and
 * the control said nothing when it was pressed.
 */
function insertView(node: JxMutableNode): Pick<BlockBarView, "insertDisabled" | "insertHint"> {
  const whole = isRef(node.textContent) || isRef(node.children);
  return whole
    ? {
        insertDisabled: true,
        insertHint: "This block's text is one bound value. Change its tag, or clear it to mix text",
      }
    : { insertDisabled: false, insertHint: "Insert dynamic tag" };
}

// ─── Bound pills, rows and cases ─────────────────────────────────────────────

/** The most Bound pills the bar draws by name; a block bound in more places lists the rest. */
const MAX_PILLS = 4;

/** The key of the pill that opens the list of the bindings past {@link MAX_PILLS}. */
const MORE_PILLS_KEY = "more";

/** What a pill's key holds: the tag's property and its place among that property's expressions. */
function pillKey(slot: readonly (string | number)[], index: number): string {
  return JSON.stringify([slot, index]);
}

/**
 * One pill per bound property of `node` (studio.md §6.9), named for the property and the value. A
 * block bound in more than {@link MAX_PILLS} places draws that many and one more that says how many
 * are left and opens them as a list, so every binding of a block is reachable from the bar.
 */
function pillsOf(tab: ActiveTab, path: JxPath, node: JxMutableNode): BlockBarPill[] {
  const titles = tagTitlesAt(tab.doc.document, path, projectState?.projectConfig ?? null);
  const tags = boundTagsOf(node, titles);
  const pills: BlockBarPill[] = tags.slice(0, MAX_PILLS).map((tag) => {
    const label = pillLabel(tag);
    return {
      hint: `Edit binding: ${label}`,
      key: pillKey(tag.slot, tag.index),
      label,
      popup: "dialog",
      property: tag.property,
      text: label,
    };
  });
  const left = tags.length - pills.length;
  if (left > 0) {
    pills.push({
      // Its words are on screen and it opens a list, which a tooltip would cover (studio.md §4.4).
      hint: "",
      key: MORE_PILLS_KEY,
      label: left === 1 ? "1 more binding of this block" : `${left} more bindings of this block`,
      popup: "menu",
      property: "",
      text: `+${left} more`,
    });
  }
  return pills;
}

/** Open the tag a pill's key names, under `anchor`, which takes the focus back when it closes. */
function openPillTag(path: JxPath, key: string, anchor: HTMLElement): void {
  let slot: (string | number)[];
  let index: number;
  try {
    // SAFETY: a pill's key is `pillKey`'s own output.
    [slot, index] = JSON.parse(key) as [(string | number)[], number];
  } catch {
    return;
  }
  const box = rectOf(anchor);
  openTagPopover(
    { index, path, slot },
    {
      at: { x: box.left, y: box.bottom + TAG_POPOVER_GAP },
      expanded: slotExpanded(key),
      returnFocus: anchor,
    },
  );
}

/** Open the list of the bindings the bar has no room to name, each of which opens its tag. */
function openMorePills(tab: ActiveTab, path: JxPath, anchor: HTMLElement): void {
  const node = getNodeAtPath(tab.doc.document, path);
  const titles = tagTitlesAt(tab.doc.document, path, projectState?.projectConfig ?? null);
  const rest = boundTagsOf(node, titles).slice(MAX_PILLS);
  showBarMenu(MORE_PILLS_KEY, anchor, {
    commands: rest.map((tag) => ({
      description: "",
      label: pillLabel(tag),
      tag: pillKey(tag.slot, tag.index),
    })),
    onSelect: (cmd) => openPillTag(path, cmd.tag, anchor),
    showFilter: rest.length > 6,
  });
}

/** Open the tag a pill names, under the pill, and give the pill the focus back when it closes. */
function openPill(key: string, anchor: HTMLElement): void {
  const tab = activeTab.value;
  const path = primarySelection(tab?.session.selection);
  if (!tab || !path) {
    return;
  }
  if (key === MORE_PILLS_KEY) {
    openMorePills(tab, path, anchor);
  } else {
    openPillTag(path, key, anchor);
  }
}

/** The repeater a selection is, or the nearest one it stands in; null outside any. */
function repeaterPathOf(doc: JxMutableNode, path: JxPath): JxPath | null {
  if (isMappedArray(getNodeAtPath(doc, path))) {
    return path;
  }
  for (let at = path.lastIndexOf("map"); at > 0; at = path.lastIndexOf("map", at - 1)) {
    const candidate = path.slice(0, at);
    if (isMappedArray(getNodeAtPath(doc, candidate))) {
      return candidate;
    }
  }
  return null;
}

/** What the frame last said about one repeater's rows, and what was true when it was asked. */
interface RowCountEntry {
  stamp: string;
  /** The scope snapshot the canvas had posted then: a new one is a new render. */
  scope: object | null;
  count: RowCount | null;
}

/** The row counts of each tab's repeaters, by the repeater's serialized path. */
const _rowCounts = new WeakMap<ActiveTab, Map<string, RowCountEntry>>();

/** How long after a change the frame is asked again, once its render has had time to land. */
const ROW_RECOUNT_MS = 450;

/**
 * How many rows the canvas draws of the repeater at `path`, as the frame last answered, asking
 * again whenever what decides the answer has moved: the cap, the active row, a new render.
 */
function rowCountFor(tab: ActiveTab, path: JxPath): RowCount | null {
  const key = JSON.stringify(path);
  let held = _rowCounts.get(tab);
  if (!held) {
    held = new Map();
    _rowCounts.set(tab, held);
  }
  const entries = held;
  const stamp = JSON.stringify([
    tab.session.ui.repeaterRows,
    tab.session.ui.activeRows[key] ?? 0,
    tab.session.canvas.status,
  ]);
  const { scope } = tab.session.canvas;
  const entry = entries.get(key);
  if (entry?.stamp !== stamp || entry.scope !== scope) {
    entries.set(key, { count: entry?.count ?? null, scope, stamp });
    const ask = (): void => {
      void requestTemplateEval(tab.id, { path: null, repeater: path, templates: [] }).then(
        (reply) => {
          const current = entries.get(key);
          if (!reply || current?.stamp !== stamp) {
            return;
          }
          if (JSON.stringify(current.count) !== JSON.stringify(reply.rows)) {
            entries.set(key, { ...current, count: reply.rows });
            renderBlockActionBar();
          }
        },
      );
    };
    ask();
    // The change that moved the stamp is as a rule followed by a render: ask what it drew.
    setTimeout(ask, ROW_RECOUNT_MS);
  }
  return entries.get(key)?.count ?? null;
}

/** The row stepper's part of the projection, hidden outside a repeater. */
function rowsView(
  tab: ActiveTab,
  selection: JxPath,
): Pick<
  BlockBarView,
  | "rowState"
  | "rowLabel"
  | "rowsHint"
  | "rowPrevDisabled"
  | "rowNextDisabled"
  | "rowPrevHint"
  | "rowNextHint"
> {
  const path = repeaterPathOf(tab.doc.document, selection);
  if (!path) {
    return {
      rowLabel: "",
      rowNextDisabled: true,
      rowNextHint: "Next row",
      rowPrevDisabled: true,
      rowPrevHint: "Previous row",
      rowState: "hidden",
      rowsHint: "",
    };
  }
  const count = rowCountFor(tab, path);
  const chosen = tab.session.ui.activeRows[JSON.stringify(path)] ?? 0;
  // The tab's choice, held to the rows the frame says it draws (a list that shrank clamps it).
  const active = count && count.drawn > 0 ? Math.min(chosen, count.drawn - 1) : chosen;
  const rowLabel = !count
    ? `Row ${active + 1}`
    : count.drawn === 0
      ? "No rows"
      : `Row ${active + 1} of ${count.drawn}`;
  const cap = tab.session.ui.repeaterRows;
  const nextDisabled = count ? active >= count.drawn - 1 : false;
  const prevDisabled = active <= 0;
  const empty = count?.drawn === 0 ? "This list has no rows" : "";
  return {
    rowLabel,
    rowNextDisabled: nextDisabled,
    rowNextHint: nextDisabled
      ? empty ||
        (count && count.total > count.drawn
          ? "This is the last row the canvas draws"
          : "This is the last row")
      : "Next row",
    rowPrevDisabled: prevDisabled,
    rowPrevHint: prevDisabled ? empty || "This is the first row" : "Previous row",
    rowState: "shown",
    rowsHint:
      count && count.total > count.drawn
        ? `${rowLabel}: ${count.drawn} of ${count.total} rows drawn. Change how many`
        : `${rowLabel}: up to ${cap} rows drawn. Change how many`,
  };
}

/** Make the row before or after the active one the active row (`canvas.setActiveRow`). */
function stepRow(delta: number): void {
  const tab = activeTab.value;
  const selection = primarySelection(tab?.session.selection);
  const path = tab && selection ? repeaterPathOf(tab.doc.document, selection) : null;
  if (!tab || !selection || !path) {
    return;
  }
  const count = rowCountFor(tab, path);
  /* From the row the tab has chosen, clamped to the rows there are: the frame's own count says
     which row it shows, but it is asked for and so can be one step behind a quick second press. */
  const last = (count?.drawn ?? Infinity) - 1;
  const chosen = Math.min(tab.session.ui.activeRows[JSON.stringify(path)] ?? 0, Math.max(last, 0));
  const row = Math.max(0, Math.min(chosen + delta, last));
  /* The selection is the same path in another row, which as a rule is somewhere else on the page:
     it is brought on screen, or the bar the author is stepping with would leave with its anchor. */
  void runActiveReported("canvas.setActiveRow", { path: [...path], row }, "Block action bar").then(
    // A repeater has no element of its own: its box is the union of its rows, which reveals all.
    () => revealCanvasPath(selection),
  );
}

/** The row caps the list offers. The last is the most the command takes. */
const ROW_CAPS = [6, 12, 24, 48, 100, MAX_ROW_LIMIT];

/** Open the list of how many rows of a repeater to draw (`canvas.setRepeaterRows`). */
function openRowsMenu(anchor: HTMLElement): void {
  const cap = activeTab.value?.session.ui.repeaterRows;
  showBarMenu("rows", anchor, {
    commands: ROW_CAPS.map((rows) => ({
      description: rows === cap ? "Drawn now" : "",
      label: `Draw up to ${rows} rows`,
      tag: String(rows),
    })),
    onSelect: (cmd) => {
      void runActiveReported(
        "canvas.setRepeaterRows",
        { rows: Number(cmd.tag) },
        "Block action bar",
      );
    },
  });
}

/** What the case list's first row is stored as: the case the switch itself selects. */
const LIVE_CASE = "";

/**
 * The `$switch` whose case picker a selection belongs to: the selected node when it is one, else
 * the switch the selected node is a case of. A case is what the canvas draws and what an author
 * clicks, so the picker is on it too.
 */
function enclosingSwitch(doc: JxMutableNode, selection: JxPath): JxPath | null {
  if (switchCaseNames(getNodeAtPath(doc, selection)).length > 0) {
    return selection;
  }
  const at = selection.lastIndexOf("cases");
  if (at < 1 || selection.length !== at + 2) {
    return null;
  }
  const path = selection.slice(0, at);
  return switchCaseNames(getNodeAtPath(doc, path)).length > 0 ? path : null;
}

/** The case a switch selects now, when its discriminant is a state value the scope holds. */
function liveCaseOf(node: JxMutableNode, scope: ScopeRecord | null): string | null {
  const ref = node.$switch;
  const target = isRef(ref) ? parseStateRef(ref.$ref) : null;
  if (!target || target.path.length > 0 || scope === null) {
    return null;
  }
  const held = scope[target.name];
  const name = isString(held) ? held : null;
  return name !== null && switchCaseNames(node).includes(name) ? name : null;
}

/** The case picker's part of the projection, hidden on anything but a `$switch` or one of its cases. */
function caseView(
  tab: ActiveTab,
  selection: JxPath,
): Pick<BlockBarView, "caseState" | "caseLabel" | "caseHint"> {
  const path = enclosingSwitch(tab.doc.document, selection);
  const node = path ? getNodeAtPath(tab.doc.document, path) : null;
  if (!path || !node) {
    return { caseHint: "", caseLabel: "", caseState: "hidden" };
  }
  const chosen = tab.session.ui.switchCases[JSON.stringify(path)];
  /* SAFETY: the scope snapshot is the frame's resolved state as JSON, which a scope record is. */
  const live = liveCaseOf(node, tab.session.canvas.scope as ScopeRecord | null);
  const caseLabel =
    chosen !== undefined
      ? `Case: ${chosen}`
      : live !== null
        ? `Case: ${live} (live)`
        : "Case: live";
  return {
    caseHint: `${caseLabel}. Choose the case the canvas draws`,
    caseLabel,
    caseState: "shown",
  };
}

/** Open the list of a `$switch`'s cases (`canvas.setSwitchCase`). */
function openCaseMenu(anchor: HTMLElement): void {
  const tab = activeTab.value;
  const selected = primarySelection(tab?.session.selection);
  const selection = tab && selected ? enclosingSwitch(tab.doc.document, selected) : null;
  const node = tab && selection ? getNodeAtPath(tab.doc.document, selection) : null;
  if (!tab || !selection || !node) {
    return;
  }
  const chosen = tab.session.ui.switchCases[JSON.stringify(selection)];
  showBarMenu("case", anchor, {
    commands: [
      {
        description: chosen === undefined ? "Drawn now" : "What the page selects",
        label: "Live case",
        tag: LIVE_CASE,
      },
      ...switchCaseNames(node).map((name) => ({
        description: name === chosen ? "Drawn now" : "",
        label: name,
        tag: name,
      })),
    ],
    onSelect: (cmd) => {
      void runActiveReported(
        "canvas.setSwitchCase",
        { case: cmd.tag === LIVE_CASE ? null : cmd.tag, path: [...selection] },
        "Block action bar",
      );
    },
  });
}

// ─── The link panel ──────────────────────────────────────────────────────────

/** Dismiss the link popover if open. */
export function dismissLinkPopover(): void {
  _surface?.closeLink();
}

/** True while the link URL popover is open (so a scroll does not move the bar out from under it). */
export function isLinkPopoverOpen(): boolean {
  return _surface?.linkOpen() === true;
}

/**
 * Open the link popover, anchored to the toolbar's Link button if it is on screen, else the bar.
 *
 * The iframe owns the Selection, so the existing-link state comes from the latest selection
 * snapshot; Apply/Remove post `applyFormat` link intents the iframe applies.
 *
 * By RECORD ID, not by rendered text. This queried `sp-action-button[title^="Link"]`, which is the
 * addressing the shot contract's R1 (`scripts/screenshots/README.md`) bans in the screenshot
 * manifest — a match on a title the app DERIVES (it now reads "Link… (⌘K)", and on Windows it reads
 * something else again). The id is the input the app accepts, and the button is one the surface
 * ANNOUNCED as it drew it rather than one this module re-finds.
 */
export function openLinkPopoverFromShortcut(): void {
  const surface = _surface;
  const anchor = surface?.button("format.link") ?? surface?.bar();
  if (!surface || !anchor) {
    return;
  }
  const link = getEditSnapshot().snapshot?.link ?? { active: false, href: null };
  surface.openLink(anchor, link.href, link.active);
}

// ─── Dismissal and suppression ───────────────────────────────────────────────

/** Dismiss the block action bar. */
export function dismissBlockActionBar(): void {
  /* A dismiss is the bar's STRUCTURAL teardown — `canvas/canvas-render.ts` calls it when a stage is
     torn down and again on a mode transition — so it also drops any suppression. The bar it would
     otherwise be holding down does not exist any more; what comes back is a different one. */
  _suppressedFor = null;
  _entryOrigin = null;
  dismissBlockBarOverflow();
  hideBar();
}

/**
 * Take the bar off the screen: the `visible` switch, plus the drag registration that goes with the
 * node the switch is about to remove. The mount itself stays — it is the one thing a repaint must
 * never rebuild.
 */
function hideBar(): void {
  if (_surface) {
    applyBarView({ ...emptyBlockBarView(), visible: false });
  }
  view.selDragCleanup?.();
  view.selDragCleanup = null;
}

/**
 * The document + selection the bar is currently suppressed FOR, or null while it is free to draw.
 *
 * **Why a key and not a boolean.** The bar is `position: fixed` and clamped into the window, so it
 * can sit over the pane context bar, the Inspector and the docks; an author working in the
 * Inspector's Logic tab reported it "blocking a part of the interface that the user needs to
 * utilize". Hiding it on a chrome pointerdown is half an answer — {@link dismissBlockActionBar}
 * alone would flash back on the very next repaint, because the bar is re-rendered from the
 * `toolbarRefresh` seam on every selection snapshot and from the overlays effect on zoom/pan. The
 * key is what makes the state end by itself: a render for a DIFFERENT selection is the click that
 * hid the bar having also chosen a new target (an Outline row, a Navigator entry), and the bar
 * belongs over the new one. {@link releaseBlockActionBar} is the other door, for the click that
 * chose the same target again.
 *
 * Nothing outside this module reads it. "Is the bar suppressed" is not a fact any other surface may
 * branch on — it is one panel declining to draw itself, and a second reader would make it a mode.
 */
let _suppressedFor: { key: string } | null = null;

/**
 * What the bar is suppressed FOR: a path, in a document.
 *
 * The tab is half the key because `["children",0]` names a node in every document there has ever
 * been. Keyed on the path alone, an author who suppressed the bar and then switched tabs — itself a
 * chrome click — would find it hidden over the new document's first block, which they never clicked
 * away from. `JSON.stringify` rather than `join` for the same reason one level down: the document
 * root is `[]` and "nothing selected" is `null`, and those two must not compare equal.
 */
function suppressionKey(tab: ActiveTab | null, path: JxPath | null): string {
  return JSON.stringify([tab?.id ?? null, path]);
}

/**
 * Hide the bar until the canvas is in play again — the author pressed a pointer down in parent
 * chrome, which is a surface the bar may be sitting on top of.
 *
 * **The selection is deliberately untouched.** The Inspector edits the selected node, so a click
 * into it is how the author edits the thing they selected; clearing the selection here would make
 * the panel they just reached for go blank. Only the bar's own rendering is suspended.
 *
 * The `⋮` menu and the link popover go with it, because both are ANCHORED to the bar — the overflow
 * under its `⋮` button, the popover under its Link button. Left open they would float over the
 * chrome with nothing under them to belong to, which is the same defect one level down. Neither can
 * be the cause of this call: {@link isEditChromeTarget} exempts both.
 */
export function suppressBlockActionBar(): void {
  // Clears any earlier key as its first act; this selection's replaces it below.
  dismissBlockActionBar();
  const tab = activeTab.value;
  _suppressedFor = { key: suppressionKey(tab, primarySelection(tab?.session.selection)) };
}

/**
 * Let the bar draw again — a pointer went down in a canvas frame, so the canvas is the surface the
 * author is working on.
 *
 * This is the door the SELECTION cannot open: clicking the already-selected element posts the same
 * path back, so the key comparison in {@link renderBlockActionBar} still matches and the bar would
 * stay hidden for as long as the author kept clicking the block they are editing.
 *
 * A no-op when nothing is suppressed, so the common case — every canvas pointerdown, suppressed or
 * not — costs a null check rather than a render.
 */
export function releaseBlockActionBar(): void {
  if (!_suppressedFor) {
    return;
  }
  _suppressedFor = null;
  renderBlockActionBar();
}

/**
 * Whether `target` sits inside the edit-session chrome — the block action bar, its `⋮` menu, or the
 * slash menu. The parent's pointerdown commit-guard must NOT end the inline-edit session for clicks
 * on these (they operate ON the session); any other parent-chrome press commits it. This module
 * owns those popover roots, hence the helper lives here.
 *
 * The link panel is no longer named separately: it is a `jx-popover` inside the bar's own document,
 * so the bar's host contains it and one root answers for both.
 *
 * @param {EventTarget | null} target
 */
export function isEditChromeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Node)) {
    return false;
  }
  const roots = [
    view.blockActionBarEl,
    _overflowHandle?.host ?? null,
    getLayerSlot("popover", "slash-menu"),
    // The tag popover edits a binding of the block the bar is on (studio.md §6.9).
    getLayerSlot("popover", "dynamic-tag"),
  ];
  return roots.some((root) => root != null && root.contains(target));
}

// ─── The projection ──────────────────────────────────────────────────────────

/**
 * What the bar says right now, or `null` when it must not draw at all.
 *
 * Every branch that used to end in `litRender(nothing)` ends here in `null`, and the five reasons
 * are unchanged: no context, no tab, no selection, a canvas mode that is not design or edit, a
 * selection that resolves to no node, and an anchor the stage no longer shows.
 */
function projectBar(): BlockBarView | null {
  const tab = activeTab.value;
  const canvasMode = _ctx?.getCanvasMode();
  const selection = primarySelection(tab?.session.selection);
  if (!tab || !selection || (canvasMode !== "design" && canvasMode !== "edit")) {
    return null;
  }
  const node = getNodeAtPath(tab.doc.document, selection);
  if (!node) {
    return null;
  }
  // Position from the iframe-host's viewport-space anchor (the bar is position:fixed). The parent
  // Never reads the iframe DOM, so geometry crosses the bridge as the selection snapshot's rect.
  const anchor = getEditBarAnchorRect();
  const pos = anchor ? barPosition(anchor) : null;
  if (!pos) {
    return null;
  }

  const registry = selectionCommandRegistry();
  const tag = (displayTagName(node.tagName) || "div").toLowerCase();
  const { editingProp, snapshot } = getEditSnapshot();
  const actions = getInlineActions(tag) || [];
  /* ONE bar, one shape. The format group used to appear only during an "inline edit session", so
     the toolbar rearranged itself under the author's cursor the moment they started typing. With a
     document-wide caret there is no session to be in or out of: the group is shown whenever the
     selected block can carry inline markup, and the buttons enable when there is a range to apply
     them to. A prop-bound block still suppresses it — it edits a single plain string (belt and
     braces: component tags have no $inlineActions, so `actions` is empty there anyway). */
  const showFormat = !editingProp && actions.length > 0;
  // Formatting applies to a RANGE: disabled for a collapsed caret, and for a block selected without
  // One at all (from the layers panel, or by a structural edit moving the selection).
  const formatDisabled = snapshot?.collapsed ?? true;
  /* The SET is the schema's, the VERBS are the registry's (see {@link formatCommands}).
     `$inlineActions` says which of the eight this tag accepts and in what order — four on an `<h1>`,
     eight on a `<p>` — and each one's name, icon, chord and behaviour come off its record. A record
     is drawn only when it declares `blockbar/format`, read by MEMBERSHIP (`declaredIn`) and not
     `forPlacement`: the format records' `when` is `caret.inCanvas`, which would remove the cluster
     for a block selected from the outline, where it is drawn disabled today
     (studio-ui-guidelines.md §12.1). An action the registry has no such record for is dropped
     rather than drawn as a button that runs nothing, so
     adding a ninth verb to the data file without a record shows up as a missing button and as a red
     `tests/block-action-bar.test.ts`, not as a silent no-op. */
  const formatPlaced = new Set(registry.declaredIn("blockbar/format").map((c) => c.id));
  const formats = actions.flatMap((action) => {
    const command = formatPlaced.has(`format.${action.command}`)
      ? registry.get(`format.${action.command}`)
      : undefined;
    return command
      ? [
          toolOf(registry, command, {
            disabled: formatDisabled && action.command !== "link",
            selected: snapshot?.activeTags.includes(action.tag) === true,
            value: action.tag,
          }),
        ]
      : [];
  });

  // The verb cluster, sliced at the cap. `forPlacement` already dropped the records whose `when` is
  // False and sorted the rest by group; everything past the cap keeps its name and its chord in the
  // `⋮` menu rather than being silently unavailable.
  const placed = registry.forPlacement("blockbar");

  const parentPath = parentElementPath(selection);
  const parentNode = parentPath ? getNodeAtPath(tab.doc.document, parentPath) : null;
  const parentCommand = registry.get("selection.selectParent");
  /* The parent selector renders the `selection.selectParent` record — its name, its chord and its
     handler — but as fixed chrome rather than from `forPlacement("blockbar")`, because that record
     does not declare the placement. Its disabled state is "the selection has no parent", which the
     record's own `enablement` (a bare "there is a selection") cannot express yet. */
  const parentName = parentCommand?.title ?? "Select Parent";
  const parentLabel = parentNode ? `Select parent: ${nodeLabel(parentNode)}` : parentName;
  const parentChord = parentCommand ? registry.keymap.formatBinding(parentCommand.id) : undefined;

  const convertTargets = convertTargetsFor(node);
  // Repeater ($prototype:"Array") pseudo-elements have no tagName — show the "Repeater → items"
  // Label (not a bare "div").
  const tagLabel =
    (node.$prototype === "Array"
      ? nodeLabel(node)
      : node.$id || displayTagName(node.tagName) || "div") +
    (editingProp ? ` · ${editingProp}` : "");
  // The handle is chrome, not a verb, so it renders on every selection; only a node that actually
  // Sits at a child index can be dragged, and at the root it is a disabled affordance rather than a
  // Missing one (studio-ui-guidelines.md §8.6: ONE shape).
  const canDrag = structuralTarget(selection) !== null;

  const pills = pillsOf(tab, selection, node);
  return {
    ...rowsView(tab, selection),
    ...caseView(tab, selection),
    barX: pos.left,
    barY: pos.top,
    canDrag,
    dragHint: canDrag ? "Drag to reorder" : "Drag to reorder — the document root cannot move",
    formats,
    hasOverflow: placed.length > BLOCKBAR_MAX_ITEMS,
    hasPills: pills.length > 0,
    ...insertView(node),
    offscreen: false,
    overflowOpen: _barOverflowOpen,
    parentDisabled: !parentPath,
    parentHint: !parentPath
      ? "This element has no parent to select"
      : parentChord
        ? `${parentLabel} (${parentChord})`
        : parentLabel,
    parentLabel,
    pills,
    showFormat,
    tagDisabled: convertTargets.length === 0,
    tagHint:
      convertTargets.length > 0 ? "Change element type" : `${tagLabel} cannot change element type`,
    tagLabel,
    tagPopup: convertTargets.length > 0 ? "menu" : "",
    verbs: placed.slice(0, BLOCKBAR_MAX_ITEMS).map((command) => toolOf(registry, command)),
    visible: true,
  };
}

/** Render the unified block action bar above the selected element. */
export function renderBlockActionBar(): void {
  if (!_ctx) {
    return;
  }
  ensureSurface();

  const tab = activeTab.value;
  const selection = primarySelection(tab?.session.selection);

  /* Suppressed by a chrome pointerdown, and this pass is the first of the two doors out of it (see
     {@link _suppressedFor}). A different selection means the click that hid the bar also chose a new
     target, so the suppression is over; the same selection keeps it, which is what stops the next
     snapshot- or overlay-driven repaint from flashing the bar back under the author's cursor. */
  if (_suppressedFor) {
    if (_suppressedFor.key === suppressionKey(tab, selection)) {
      hideBar();
      return;
    }
    _suppressedFor = null;
  }

  const next = projectBar();
  if (!next) {
    hideBar();
    return;
  }
  applyBarView(next);

  // Post-render side effect: the clamp measures a box that does not exist until the document has
  // Reconciled, so it waits a frame rather than reading a stale one.
  requestAnimationFrame(() => {
    const bar = _surface?.bar();
    if (bar) {
      clampBarToWindow(bar);
    }
  });
}
