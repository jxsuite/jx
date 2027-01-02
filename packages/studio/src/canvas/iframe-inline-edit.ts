/// <reference lib="dom" />
/**
 * In-iframe inline editing — runs the contenteditable session INSIDE the canvas iframe (Selection /
 * Range / execCommand are per-realm singletons bound to their document, so the editing must happen
 * where the edited DOM lives) and posts the serializable results to the parent, which applies them
 * via transactDoc. Double-click enters editing; the parent posts `enterEdit` to re-enter on the new
 * element after a split/insert re-renders.
 *
 * Phase 4b-2 adds the format-toolbar bridge: the iframe owns the Selection and posts a serializable
 * `selectionChanged` snapshot (active tags + caret rect + link state + seq); the parent toolbar
 * renders pressed-state/position from it and posts `applyFormat` intents back, which this module
 * applies to the iframe's cached range. The parent NEVER reads the iframe DOM/Selection.
 *
 * NOTE ON REALM ISOLATION (unit tests can't prove it): the session engine (`inline-edit.ts` +
 * `inline-format.ts`) and `inline-link.ts` are bundled into the iframe and use ambient
 * `window`/`document`, so at runtime `window === iframe.contentWindow`. Under happy-dom there is
 * one shared global, so the cross-realm focus/Selection behavior (a parent-toolbar click blurring
 * the iframe; CSS Custom Highlight painting) is STRUCTURAL, verified by CDP — not by this unit
 * suite.
 */

import {
  abandonEditing,
  activeBlockHolds,
  commitActiveBlock,
  getActiveElement,
  getActivePath,
  handleSlashTrigger,
  isEditableBlock,
  isEditing,
  isInlineOfBlock,
  isPlainSession,
  isSlashActive,
  openSlashMenu,
  refreshSlashMenu,
  splitActiveBlock,
  startEditing,
  stopEditing,
} from "../editor/inline-edit";
import { startEditableRoot } from "./iframe-editable-root";
import { adjacentBlock, blocksInOrder, offsetOf } from "./iframe-position";
import { chipSourcesBetween } from "./iframe-chips";
import { isTagActiveInSelection, toggleInlineFormat } from "../editor/inline-format";
import { applyLink, linkStateForSelection } from "../editor/inline-link";
import { propSource } from "../utils/prop-source";
import { insertChip } from "./iframe-tags";
import { rectOfRange } from "../utils/geometry";
import { getNodeAtPath } from "../state";
import { parseJxPath, serializeJxPath } from "./path-mapping";
import type { IframeChannel } from "./iframe-channel";
import type {
  ApplyFormatIntent,
  InlineFormatCommand,
  IframeToParent,
  ParentToIframe,
  SelectionSnapshot,
  SerializableRect,
} from "./iframe-protocol";
import type { DocPos, DocRange } from "./iframe-position";
import { isString } from "@jxsuite/schema/guards";
import type { JxPath } from "../state";
import type { TagTitles } from "../utils/edit-display";
import type { JxMutableNode } from "@jxsuite/schema/types";

/** The commit a block session posts when its text reaches the document. */
type EditCommitMsg = Extract<IframeToParent, { kind: "editCommit" }>;

/** A write of one block's content taken from the canvas: a commit, a split or a slash insert. */
type BlockWriteMsg = Extract<IframeToParent, { kind: "editCommit" | "editSplit" | "editInsert" }>;

/** The collapse of a selection that spans blocks. */
type EditRangeReplaceMsg = Extract<IframeToParent, { kind: "editRangeReplace" }>;

/** The commit a prop-bound session posts for its instance's `$props` value. */
type EditCommitPropMsg = Extract<IframeToParent, { kind: "editCommitProp" }>;

/** Toolbar command → inline tag (mirrors the parent's old `cmdToTag`, now iframe-side). */
const CMD_TO_TAG = {
  bold: "strong",
  code: "code",
  italic: "em",
  strikethrough: "del",
  subscript: "sub",
  superscript: "sup",
  underline: "u",
} satisfies Record<InlineFormatCommand, string>;

/**
 * The CSS Custom Highlight API as this realm may or may not provide it. lib.dom declares both
 * members unconditionally, but happy-dom and non-Chromium engines ship neither.
 */
interface HighlightRealm {
  Highlight?: typeof Highlight;
  CSS?: { highlights?: HighlightRegistry };
}

/** The global object, read through the optional shape above so the feature probes stay honest. */
const highlightRealm: HighlightRealm = globalThis;

/** Inline tags whose active state the snapshot reports (everything except `a`, handled via link). */
const ACTIVE_TAG_PROBES = ["strong", "em", "u", "del", "sub", "sup", "code"];

/** CSS Custom Highlight name + the id of the injected `::highlight()` style rule. */
const HIGHLIGHT_NAME = "jx-pending-format";
const HIGHLIGHT_STYLE_ID = "jx-pending-format-style";

/**
 * The instance that owns a prop-bound element: its nearest custom-element ancestor (that element's
 * connectedCallback rendered the marker with its state, so the walk can never skip the owner).
 */
function ownerInstanceOf(el: HTMLElement): HTMLElement | null {
  let cur = el.parentElement;
  while (cur) {
    if (cur.tagName.includes("-")) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/**
 * Make a component's prop-bound text the editing host of the entry field the instance draws it from
 * (`data-jx-entry-props`, studio.md §22.5), and answer whether it is one.
 */
function tagEntryProp(el: HTMLElement, host: HTMLElement, prop: string): boolean {
  const entry = (host.dataset.jxEntryProps ?? "")
    .split("&")
    .map((part) => part.split("|"))
    .find(([name]) => name === prop);
  const [, field, prefix = "", suffix = ""] = entry ?? [];
  if (!field) {
    return false;
  }
  el.dataset.jxEntryField = field;
  el.dataset.jxEntryPrefix = decodeURIComponent(prefix);
  el.dataset.jxEntrySuffix = decodeURIComponent(suffix);
  return true;
}

/** Locate the rendered element for a document path via its stamped `data-jx-path`. */
function elementForPath(container: HTMLElement, path: JxPath): HTMLElement | null {
  const serialized = serializeJxPath(path);
  const esc = serialized.replaceAll("\\", String.raw`\\`).replaceAll("'", String.raw`\'`);
  const el = container.querySelector(`[data-jx-path='${esc}']`);
  return el instanceof HTMLElement ? el : null;
}

/** A DOMRect → the serializable rect shape the snapshot carries (iframe-viewport coords). */
function toSerializableRect(rect: DOMRect): SerializableRect {
  return { height: rect.height, width: rect.width, x: rect.x, y: rect.y };
}

/**
 * Wire double-click → inline editing on `container`'s editable elements, the parent `enterEdit`
 * re-entry, the selection-snapshot post stream, and the `applyFormat` apply path. The session's
 * onCommit/onSplit/onInsert/onEnd results are posted to the parent. Returns a teardown function.
 */
export function startIframeInlineEdit(
  channel: IframeChannel<IframeToParent, ParentToIframe>,
  container: HTMLElement,
  opts?: {
    getMode?: () => string;
    getShadowDoc?: () => JxMutableNode | null;
    /**
     * Handed the editing host's `forget` once it exists: drop the active block without telling the
     * engine. For a caller that ends the engine's session itself while the block's ELEMENT stays in
     * the document, which is what making another repeater row the active one does (studio.md §4.5):
     * the host would otherwise go on holding that element, and a caret returning to it would be
     * read as the session continuing, with no session behind it.
     */
    onRoot?: (forget: () => void) => void;
    /** The titles a chip placed by Insert is named by (the render's `tagTitles`). */
    getTagTitles?: () => TagTitles | null;
  },
): () => void {
  const doc = container.ownerDocument;

  // Inline editing exists only in design/edit renders — a stylebook (or git-diff) render must not
  // Start a contenteditable session on its nodes. An absent getMode is permissive (tests).
  const editingAllowed = () => {
    const mode = opts?.getMode?.();
    return mode === undefined || mode === "design" || mode === "edit";
  };

  // The most recent non-empty range inside the active editable. Cached AGGRESSIVELY (not just on
  // Selectionchange) because focus can collapse the live selection before the post-blur event runs.
  let lastNonEmptyRange: Range | null = null;
  // Monotonic per session; the parent drops stale snapshots.
  let seq = 0;

  /** The live selection's first range, if it sits inside the active editable. */
  const liveRangeInEditable = (el: HTMLElement): Range | null => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) {
      return null;
    }
    const range = sel.getRangeAt(0);
    return el.contains(range.commonAncestorContainer) ? range : null;
  };

  /** Cache the live range when it's non-empty and inside the active editable. */
  const cacheRange = () => {
    const el = getActiveElement();
    if (!el) {
      return;
    }
    const range = liveRangeInEditable(el);
    if (range && !range.collapsed) {
      lastNonEmptyRange = range.cloneRange();
    }
  };

  /**
   * Inject the `::highlight()` rule once so the cached range is visible while the toolbar has
   * focus.
   */
  const ensureHighlightStyle = () => {
    if (doc.querySelector(`#${HIGHLIGHT_STYLE_ID}`)) {
      return;
    }
    const style = doc.createElement("style");
    style.id = HIGHLIGHT_STYLE_ID;
    style.textContent = `::highlight(${HIGHLIGHT_NAME}) { background-color: Highlight; color: HighlightText; }`;
    doc.head.append(style);
  };

  /**
   * Paint (or clear) the cached range via the CSS Custom Highlight API so the selection stays
   * visible while the parent link-URL field is focused. Feature-detected: happy-dom lacks
   * `Highlight`/`CSS.highlights`, so this is a silent no-op there (and in non-Chromium engines).
   */
  const updateHighlight = () => {
    const HighlightCtor = highlightRealm.Highlight;
    const highlights = highlightRealm.CSS?.highlights;
    if (!HighlightCtor || !highlights) {
      return;
    }
    if (lastNonEmptyRange && lastNonEmptyRange.startContainer.isConnected) {
      ensureHighlightStyle();
      highlights.set(HIGHLIGHT_NAME, new HighlightCtor(lastNonEmptyRange.cloneRange()));
    } else {
      highlights.delete(HIGHLIGHT_NAME);
    }
  };

  /** Tear down the Custom Highlight (on teardown / real editEnd). */
  const clearHighlight = () => {
    highlightRealm.CSS?.highlights?.delete(HIGHLIGHT_NAME);
  };

  /**
   * Build the serializable selection snapshot from the live selection (falling back to the cached
   * range for geometry when the live one collapsed). Returns null when no session is active.
   */
  const buildSnapshot = (): SelectionSnapshot | null => {
    const el = getActiveElement();
    if (!el || !el.dataset.jxPath) {
      return null;
    }
    const liveRange = liveRangeInEditable(el);
    const geomRange = liveRange ?? lastNonEmptyRange;
    const rect = geomRange ? toSerializableRect(rectOfRange(geomRange)) : null;
    const collapsed = liveRange ? liveRange.collapsed : true;

    const activeTags = ACTIVE_TAG_PROBES.filter((tag) => isTagActiveInSelection(tag, el));
    const link = linkStateForSelection(el);
    if (link.active) {
      activeTags.push("a");
    }

    seq += 1;
    return {
      activeTags,
      collapsed,
      kind: "selectionChanged",
      link,
      localScope: null,
      path: parseJxPath(el.dataset.jxPath),
      rect,
      seq,
    };
  };

  /** Recompute + post a snapshot (and repaint the highlight) when a session is live. */
  const onSelectionChange = () => {
    if (!isEditing()) {
      return;
    }
    // Cache the (possibly just-changed) live range BEFORE painting/snapshotting so the highlight and
    // The snapshot reflect the current selection — selectionchange is one of the aggressive triggers.
    cacheRange();
    updateHighlight();
    const snapshot = buildSnapshot();
    if (snapshot) {
      channel.post(snapshot);
    }
  };

  /** Whether this typing burst's first keystroke has been announced (`editInput`). */
  let inputAnnounced = false;

  /**
   * The chips the author has deleted from the active block since its content last reached the
   * document, each as the expression it stood for (studio.md §4.5). Reported with the next write of
   * that block and then forgotten: the document no longer holds the binding once the write lands,
   * so there is nothing left to excuse.
   */
  let removedTags: string[] = [];

  /**
   * Whether a chip was placed in the active block since its content last reached the document
   * (Insert, studio.md §6.9). A placed chip is empty: its value is the runtime's to draw, so the
   * write that stores it is not left in place and the block is drawn again from the document.
   */
  let chipPlaced = false;

  /** Hand over what has been deleted since the last write, leaving none. */
  const takeRemovedTags = (): string[] => {
    const taken = removedTags;
    removedTags = [];
    return taken;
  };

  /** `message` with the deletions since the last write, when there are any. */
  const withRemoved = <T extends BlockWriteMsg>(message: T): T => {
    const removed = takeRemovedTags();
    if (removed.length > 0) {
      message.removedTags = removed;
    }
    return message;
  };

  const enterEditAt = (el: HTMLElement, path: JxPath) => {
    // A new block starts with nothing deleted: a deletion belongs to the block it happened in.
    removedTags = [];
    chipPlaced = false;
    channel.post({ kind: "editStart", path });
    startEditing(el, path, {
      // `inPlace` and `removedTags` ride along only when set: both are optional, so omitting them
      // Keeps the message shape unchanged for the common commit.
      onCommit: (p, children, textContent, inPlace) => {
        inputAnnounced = false;
        const commit = withRemoved<EditCommitMsg>({
          children,
          kind: "editCommit",
          path: p,
          textContent,
        });
        /* A commit that deletes a chip is not left in place: the block is drawn again from the
           document, so what the canvas says of its bindings (the names in its bound-block label)
           is what the document now holds, not what it held before the chip went. */
        const placed = chipPlaced;
        chipPlaced = false;
        if (inPlace && commit.removedTags === undefined && !placed) {
          commit.inPlace = true;
        }
        channel.post(commit);
      },
      onEnd: () => {
        clearHighlight();
        lastNonEmptyRange = null;
        channel.post({ kind: "editEnd" });
      },
      onInsert: (p, cmd, commitData) =>
        channel.post(withRemoved({ cmd, commitData, kind: "editInsert", path: p })),
      onSplit: (p, before, after, removed) => {
        // The chips the split's selection covered are the author's deletion, like any other.
        removedTags.push(...removed);
        channel.post(withRemoved({ after, before, kind: "editSplit", path: p }));
      },
    });
    // Post an initial (collapsed-caret) snapshot so the toolbar shows on entry.
    cacheRange();
    onSelectionChange();
  };

  /**
   * Whether the instance's prop (read from the pre-edit-display shadow doc) is plain-text editable.
   * The value judged is the one the instance DRAWS: the winning source of the routes a prop arrives
   * by (`propSource`), which is `$props`, a top-level key, a `props.*` or reflected attribute, or a
   * `data-jx-props` payload. The commit goes back to that same source (`mutateUpdateInstanceProp`),
   * so the route is no reason to refuse. Template-valued (`"${...}"`) and `$ref`-valued props
   * render display sugar, not the value — committing typed text would silently destroy the binding,
   * so they're blocked. An absent getShadowDoc is permissive (tests, same contract as getMode).
   */
  const propEditableAt = (hostPath: JxPath, prop: string): boolean => {
    const shadowDoc = opts?.getShadowDoc?.();
    if (!shadowDoc) {
      return true;
    }
    const raw = propSource(getNodeAtPath(shadowDoc, hostPath), prop)?.value;
    if (raw == null) {
      return true; // Unset — editing ADDS the prop, overriding the definition default.
    }
    /*
     * Only a STRING is text. A number or a boolean renders as text and reads as editable, but this
     * session commits `textContent` — so editing `count: 3` wrote the string `"3"` and silently
     * retyped the prop, after which `${count * 2}` is `"33"` and `${enabled ? …}` is always truthy.
     * Objects were already excluded; the scalar cases were not, and are the ones a component
     * actually declares. They stay editable in the properties panel, which knows their type.
     */
    if (!isString(raw)) {
      return false;
    }
    return !raw.includes("${");
  };

  /**
   * Enter a plain (plaintext-only) session on a prop-bound component-internal element. The session
   * path is the INSTANCE path — the marker element has no path of its own, and an external `$props`
   * patch at the host path must disturb (commit + end) this session before detaching its element.
   */
  const enterPropEditAt = (el: HTMLElement, hostPath: JxPath, prop: string) => {
    channel.post({ kind: "editStart", path: hostPath, prop });
    enterPlainSession(el, hostPath, (p, textContent, inPlace) => {
      const commit: EditCommitPropMsg = {
        kind: "editCommitProp",
        path: p,
        prop,
        value: textContent,
      };
      if (inPlace) {
        commit.inPlace = true;
      }
      channel.post(commit);
    });
  };

  /**
   * Open a plain (plaintext-only) session on `el`: one plain string, committed through `commit`,
   * with no split and no slash-insert. A prop-bound marker and an entry's field are both one.
   */
  const enterPlainSession = (
    el: HTMLElement,
    path: JxPath,
    commit: (path: JxPath, textContent: string, inPlace: boolean) => void,
  ) => {
    startEditing(
      el,
      path,
      {
        onCommit: (p, _children, textContent, inPlace) => {
          inputAnnounced = false;
          commit(p, textContent ?? "", inPlace);
        },
        onEnd: () => {
          clearHighlight();
          lastNonEmptyRange = null;
          /*
           * Enter and Escape end the session inside the engine, which knows nothing about the
           * editing host that adopted this marker. Without this the host kept pointing at the dead
           * session, so the very next click on the same text was swallowed by the
           * `el !== activeEl` re-entry guard — you had to click something else and come back.
           */
          root.forget();
          channel.post({ kind: "editEnd" });
        },
        // A plain session holds one string — no split, no slash-insert.
        onInsert: () => {},
        onSplit: () => {},
      },
      { plainText: true },
    );
  };

  /** Apply a format/link/insert intent to the iframe's cached selection range. */
  const applyFormatIntent = (intent: ApplyFormatIntent) => {
    const el = getActiveElement();
    if (!el) {
      return; // Session not active → no-op.
    }
    /*
     * A prop value carries no formatting — "formatting is off" is the documented rule for this
     * session. The chord is inertified inside the frame, but a caret-scoped ⌘B is ALSO forwarded to
     * the parent, matched by the shortcut registry, and posted straight back as an intent that
     * lands here. This is the one chokepoint both routes pass through.
     */
    if (isPlainSession()) {
      return;
    }
    // Restore the cached range ONLY if it's still usable (the DOM may have re-rendered).
    if (
      lastNonEmptyRange &&
      lastNonEmptyRange.startContainer.isConnected &&
      el.contains(lastNonEmptyRange.commonAncestorContainer)
    ) {
      const sel = window.getSelection();
      el.focus();
      sel?.removeAllRanges();
      sel?.addRange(lastNonEmptyRange);
    }

    const before = el.innerHTML;
    if (intent.command === "link") {
      // A binding the link held that the author just replaced is their deletion, like a chip's.
      removedTags.push(...applyLink(el, intent.href));
    } else if (intent.command === "insertData") {
      /* A tag, not characters (studio.md §6.9): the chip stands in the block at once, and the
         input reported for it is what schedules the commit that writes its expression. */
      insertChip(el, intent.token, opts?.getTagTitles?.() ?? null);
      chipPlaced = true;
      /* The pick was made in a list the parent drew, so the keyboard is still there: hand it to the
         text, with the caret where the chip left it, so the author goes on writing. */
      const placed = window.getSelection();
      const caret = placed && placed.rangeCount > 0 ? placed.getRangeAt(0).cloneRange() : null;
      el.focus({ preventScroll: true });
      if (placed && caret) {
        placed.removeAllRanges();
        placed.addRange(caret);
      }
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    } else {
      const tag = CMD_TO_TAG[intent.command];
      if (tag) {
        toggleInlineFormat(tag, el);
      }
    }

    /* A format or a link changes the DOM from script, which fires no `input`: without one the idle
       commit is never scheduled, and ⌘S writes the block as it was. */
    if (intent.command !== "insertData" && el.innerHTML !== before) {
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    }

    // Re-emit so the parent's pressed-state/position updates. The parent guards re-render of an
    // OPEN link popover (so this won't yank a mid-edit URL field).
    cacheRange();
    onSelectionChange();
  };

  /**
   * Open a nested editing host on a prop-bound component-internal marker. Returns whether it was
   * activated — a path-less owner is itself internal to another definition, so its `$props` live in
   * a document that is not open in this tab and there is no write-back target.
   */
  const activateProp = (el: HTMLElement): boolean => {
    const prop = el.dataset.jxBoundProp;
    const host = ownerInstanceOf(el);
    if (prop && host && tagEntryProp(el, host, prop)) {
      return activateField(el);
    }
    const hostPathRaw = host?.dataset.jxPath;
    if (!prop || !host || !hostPathRaw) {
      return false;
    }
    const hostPath = parseJxPath(hostPathRaw);
    if (!propEditableAt(hostPath, prop)) {
      return false;
    }
    enterPropEditAt(el, hostPath, prop);
    return true;
  };

  /** The entry field the latest field session opened on, and what it drew then. */
  let openField: { el: HTMLElement; drawn: string } | null = null;

  /**
   * Open a plain session on a collection page's text drawn from one field of the entry being
   * written (`data-jx-entry-field`, studio.md §22.5). What is typed is posted as that field's new
   * value when the caret leaves, and only then: the idle tick commits nothing, because writing a
   * field redraws the page around the caret.
   */
  const activateField = (el: HTMLElement): boolean => {
    const field = el.dataset.jxEntryField;
    if (!field) {
      return false;
    }
    /* A component prop may draw the field between words of its own, which are not the field's. */
    const prefix = el.dataset.jxEntryPrefix ?? "";
    const suffix = el.dataset.jxEntrySuffix ?? "";
    const drawn = el.textContent;
    channel.post({ field, kind: "editStart", path: [] });
    openField = { drawn, el };
    // Tells the key forwarder that undo now has typing of this session's to take back.
    delete el.dataset.jxFieldTyped;
    el.addEventListener("input", () => (el.dataset.jxFieldTyped = ""), { once: true });
    enterPlainSession(el, [], (_path, value, inPlace) => {
      if (inPlace) {
        return;
      }
      delete el.dataset.jxFieldTyped;
      if (
        value.length < prefix.length + suffix.length ||
        !value.startsWith(prefix) ||
        !value.endsWith(suffix)
      ) {
        // The words around the field were typed over: there is no value to read back.
        el.textContent = drawn;
        return;
      }
      channel.post({
        field,
        kind: "editCommitField",
        value: value.slice(prefix.length, value.length - suffix.length),
      });
    });
    return true;
  };

  /**
   * The canvas's blocks of TEXT, in document order: every block the caret can reach that is not
   * inline content of another (`isInlineOfBlock`). A link in a paragraph can hold a caret, and so
   * is a block to the caret; to a merge or a cross-block delete it is part of its paragraph. Listed
   * as a block of its own it was the "block before" the next paragraph, and the block "between" a
   * selection's two ends, so a Backspace joined the next paragraph into the link and a cross-block
   * delete removed a link that stood before the selection.
   */
  const isTextBlock = (el: HTMLElement): boolean => isEditableBlock(el) && !isInlineOfBlock(el);
  const textBlocks = (): HTMLElement[] => blocksInOrder(container, isTextBlock);

  /**
   * A position inside inline content of a block (a caret in a link) as the same position in that
   * block, or the position itself when it is in a text block already. Null when it resolves to no
   * block.
   */
  const liftToTextBlock = (pos: DocPos): DocPos | null => {
    let el = elementForPath(container, pos.path);
    let { offset } = pos;
    while (el && isInlineOfBlock(el)) {
      const outer: HTMLElement | null =
        el.parentElement?.closest<HTMLElement>("[data-jx-path]") ?? null;
      const base = outer ? offsetOf(outer, el, 0) : null;
      if (!outer || base === null) {
        return null;
      }
      offset += base;
      el = outer;
    }
    const raw = el?.dataset.jxPath;
    return raw === undefined ? null : { offset, path: parseJxPath(raw) };
  };

  /**
   * Post a join between the block at `path` and its document-order neighbour.
   *
   * `direction` is which way the caret was deleting: backward joins this block onto the previous
   * one, forward pulls the next one up into this. Either way the surviving block is the earlier of
   * the two, so the caret ends at the seam inside it. Returns false at the document's ends, where
   * the chokepoint then suppresses the keystroke rather than doing nothing visible.
   */
  const postMerge = (path: JxPath, direction: -1 | 1): boolean => {
    /* Among TEXT blocks: the block before a paragraph is never the link the paragraph before it
       ends with, and a caret inside a link is at no block's edge, so it joins nothing. */
    const neighbour = adjacentBlock(container, path, direction, isTextBlock);
    if (!neighbour) {
      return false;
    }
    const [fromPath, intoPath] = direction === -1 ? [path, neighbour.path] : [neighbour.path, path];
    // Commit what the caret has typed but not yet flushed, or the merge would join the block's
    // Last COMMITTED content and silently drop the rest.
    root.flush();
    channel.post({ fromPath, intoPath, kind: "editMerge" });
    return true;
  };

  /**
   * Post a collapse of the selection spanning `from`..`to`.
   *
   * The blocks strictly between the endpoints are listed here, from the rendered DOM, because that
   * is where document order is already correct — a range can span list items, table cells, and
   * nested containers, none of which is a flat index walk.
   */
  const postRangeReplace = (start0: DocPos, end0: DocPos, text: string): boolean => {
    const blocks = textBlocks();
    const from = liftToTextBlock(start0);
    const to = liftToTextBlock(end0);
    if (!from || !to) {
      return false;
    }
    const fromKey = serializeJxPath(from.path);
    const toKey = serializeJxPath(to.path);
    const start = blocks.findIndex((el) => el.dataset.jxPath === fromKey);
    const end = blocks.findIndex((el) => el.dataset.jxPath === toKey);
    if (start === -1 || end === -1 || end <= start) {
      return false;
    }
    // SAFETY: `blocksInOrder` selects `[data-jx-path]`, so every block it returns carries the key.
    const between = blocks
      .slice(start + 1, end)
      .map((el) => parseJxPath(el.dataset.jxPath as string));
    // Commit pending text in the active block first, or the collapse would splice the block's last
    // COMMITTED content and silently drop whatever was typed since.
    root.flush();
    /* The chips the selection covers in its two end blocks are the ones the author is deleting:
       everything from the start offset on in the first, everything before the end offset in the
       last. Read from the DOM, where the selection is, and after the flush above, which may have
       normalized it. */
    const first = blocks[start];
    const last = blocks[end];
    const removed = [
      ...(first ? chipSourcesBetween(first, from.offset) : []),
      ...(last ? chipSourcesBetween(last, 0, to.offset) : []),
    ];
    const replace: EditRangeReplaceMsg = { between, from, kind: "editRangeReplace", text, to };
    if (removed.length > 0) {
      replace.removedTags = removed;
    }
    channel.post(replace);
    return true;
  };

  const onMouseUp = () => cacheRange();
  const onKeyUp = () => cacheRange();
  // Capture-phase blur: cache the range before focus moves out (the bubbling blur fires too late).
  /* The caret as it stood when focus left, in document coordinates, with the text of the block it
     was in. Focus Block Actions' Escape asks for it back (`resumeCaret`, studio.md §8.2.8). */
  let parked: { range: DocRange; text: string } | null = null;
  const onBlurCapture = () => {
    cacheRange();
    const range = root.capture();
    if (range) {
      parked = { range, text: elementForPath(container, range.anchor.path)?.textContent ?? "" };
    }
  };

  /**
   * The editing host. Activation is now purely a consequence of where the caret is — there is no
   * gesture to recognise and no session to enter, which is what makes a single click (or an arrow
   * key, or Home) land you in a block ready to type.
   *
   * Only `onSplit` is wired here: block merges and cross-block range edits are recognised by the
   * chokepoint but have no document mutation behind them yet, and an absent handler SUPPRESSES the
   * action rather than letting the browser restructure the DOM behind the model's back.
   */
  const root = startEditableRoot(container, {
    getMode: () => opts?.getMode?.() ?? "edit",
    isEditableBlock,
    onActivate: (el, path) => enterEditAt(el, path),
    onDeactivate: () => {
      // Leaving a block is what flushes it to the document.
      if (isEditing()) {
        stopEditing();
      }
    },
    // `editCommit` and `editEnd` are already queued ahead of this on the channel.
    onDismiss: (path) => channel.post({ kind: "caretDismissed", path }),
    onCommitTick: () => commitActiveBlock(),
    // Backspace at a block's start and Delete at its end are the same join, approached from either
    // Side. The neighbour is resolved HERE because document order lives in the rendered DOM.
    onMergeBackward: (at) => postMerge(at.path, -1),
    onMergeForward: (at) => postMerge(at.path, 1),
    onReplaceRange: (from, to, text) => postRangeReplace(from, to, text),
    onFieldActivate: activateField,
    onMediaPick: (field) => channel.post({ field, kind: "editPickEntryImage" }),
    onPropActivate: activateProp,
    onSelectionChange: () => onSelectionChange(),
    onSplit: () => splitActiveBlock(),
    onTagsRemoved: (sources) => {
      removedTags.push(...sources);
    },
  });
  opts?.onRoot?.(root.forget);

  /* The slash gesture, at the EDITING HOST.
     `editor/inline-edit.ts` recognised "/" in a `keydown` listener it attached to the BLOCK, and
     for an ordinary block the editing host is this container — so the focused element, and every
     keydown's target, is the container and that listener never fired. Typing "/" in the canvas
     simply inserted a slash: the menu the docs describe, and the shot the manifest quarantined,
     had no trigger at all. It is recognised here, where the keystrokes are, and the engine still
     owns what a slash MEANS (start of a block or after a space; anywhere else it is punctuation).
     The matching `input` half re-filters the open menu, for the same reason: a contenteditable's
     `input` targets its host, not the block the caret happens to be in. */
  const onSlashKey = (e: KeyboardEvent) => handleSlashTrigger(e);
  const onSlashInput = () => {
    if (isSlashActive()) {
      refreshSlashMenu();
    }
  };
  /* Typed text reaches the document on the idle tick, half a second later. The parent hears about
     the burst on its first keystroke instead, so its Save is not disabled over words a save would
     keep. Once per burst: the flag re-arms when the burst commits. */
  const onEditInput = () => {
    if (!inputAnnounced) {
      inputAnnounced = true;
      channel.post({ kind: "editInput" });
    }
  };
  container.addEventListener("input", onEditInput);
  container.addEventListener("keydown", onSlashKey);
  container.addEventListener("input", onSlashInput);
  doc.addEventListener("mouseup", onMouseUp, true);
  doc.addEventListener("keyup", onKeyUp, true);
  doc.addEventListener("blur", onBlurCapture, true);

  /**
   * Put the keyboard back in the canvas after the block action bar (studio.md §8.2.8). The parked
   * caret returns to the selected block when that block still has the text the caret left, which
   * carries it through Move Up, Move Down and formatting; a different block gets its start; a node
   * that cannot hold a caret ends any session and keeps focus with none.
   */
  const resumeCaret = (path: (string | number)[] | null) => {
    if (!editingAllowed()) {
      return;
    }
    const was = parked;
    parked = null;
    container.focus({ preventScroll: true });
    const el = path ? elementForPath(container, path) : null;
    if (path && el && isEditableBlock(el)) {
      const at = was?.range;
      if (at && was.text === el.textContent) {
        const single = serializeJxPath(at.anchor.path) === serializeJxPath(at.head.path);
        const next = single ? { anchor: { ...at.anchor, path }, head: { ...at.head, path } } : at;
        if (root.restore(next)) {
          return;
        }
      }
      root.placeCaret({ offset: 0, path });
      return;
    }
    root.forget();
    if (isEditing()) {
      stopEditing();
    }
    doc.getSelection()?.removeAllRanges();
    container.blur();
  };

  const off = channel.onMessage((msg) => {
    if (msg.kind === "applyFormat") {
      applyFormatIntent(msg.intent);
      return;
    }
    if (msg.kind === "openSlash") {
      /* Opened BY NAME, so there is no "/" in the document to anchor it — the engine gives this
         menu its own filter field and deletes nothing when a block is chosen. `openSlashMenu`
         refuses when no caret session is live, which is the same refusal the record's `requires`
         sentence states. */
      openSlashMenu({ anchored: false });
      return;
    }
    if (msg.kind === "resumeCaret") {
      resumeCaret(msg.path);
      return;
    }
    if (msg.kind === "flushEdits") {
      // Commit anything the idle tick has not yet written, THEN acknowledge. The commit is posted
      // First, so a parent that has seen the acknowledgement has already applied the text.
      /* A field's session writes only when it ends, so a save, an undo or a close that waits for
         this answer has to end one that holds typing. */
      if (
        isEditing() &&
        openField &&
        getActiveElement() === openField.el &&
        openField.el.textContent !== openField.drawn
      ) {
        stopEditing();
      } else {
        root.flush();
      }
      channel.post({ kind: "flushComplete", reqId: msg.reqId });
      return;
    }
    if (msg.kind === "endEdit") {
      // The parent detected intent leaving the edit surface in ITS realm (tab switch, chrome click
      // Outside the edit toolbars) — commit and end, a no-op when no session is live.
      if (isEditing()) {
        /* A block that holds nothing the document has not been given is only released. The parent
           also ends the session ahead of a whole render it is about to post, and by then the
           document may have moved under the session's path: a merge that removed this very block
           left the NEXT block at its path, and the commit of what this one still showed was
           written over that block. What was typed and not yet committed is still committed. */
        const shadow = opts?.getShadowDoc?.();
        const path = getActivePath();
        if (shadow && path && activeBlockHolds(getNodeAtPath(shadow, path))) {
          abandonEditing();
        } else {
          stopEditing();
        }
      }
      return;
    }
    if (msg.kind !== "enterEdit") {
      return;
    }
    if (!editingAllowed()) {
      return;
    }
    if (msg.prop !== undefined) {
      /*
       * A prop host cannot be re-entered by placing a caret: the marker has no path, and the
       * release that prompted this REPLACED the instance element, so the node the old
       * session held is detached. Find the marker again inside the fresh instance and open it.
       */
      const instance = elementForPath(container, msg.path);
      const marker = instance?.querySelector<HTMLElement>(
        `[data-jx-bound-prop="${CSS.escape(msg.prop)}"]`,
      );
      if (marker) {
        activateProp(marker);
      }
      return;
    }
    // Follow-the-caret after a split or slash-insert: the parent re-renders and then names the path
    // The caret belongs in. Placing the caret is the whole job — activation follows from where the
    // Caret is, so there is nothing else to "enter".
    const el = elementForPath(container, msg.path);
    if (el && isEditableBlock(el)) {
      root.placeCaret({ offset: msg.offset ?? 0, path: msg.path });
    }
  });

  return () => {
    container.removeEventListener("keydown", onSlashKey);
    container.removeEventListener("input", onSlashInput);
    container.removeEventListener("input", onEditInput);
    doc.removeEventListener("mouseup", onMouseUp, true);
    doc.removeEventListener("keyup", onKeyUp, true);
    doc.removeEventListener("blur", onBlurCapture, true);
    root.stop();
    off();
    clearHighlight();
    lastNonEmptyRange = null;
    parked = null;
    if (isEditing()) {
      stopEditing();
    }
  };
}
