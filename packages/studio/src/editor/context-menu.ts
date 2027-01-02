/// <reference lib="dom" />
// ─── Clipboard & Context Menu ─────────────────────────────────────────────────
/**
 * The element context menu is a RENDERING of the command registry (studio-ui-guidelines.md §12).
 *
 * This file used to hold an 18-item literal of `{ label, action, danger }` records — a fourth
 * hand-maintained copy of verbs that also exist in the toolbar, the block action bar and the
 * keymap, with bare labels that taught no chords and hand-set danger styling. It now holds the
 * command RECORDS (next to their implementations, which have always lived here) and a renderer that
 * asks `registry.forPlacement("context/element")` what to draw.
 *
 * Everything a row prints is derived:
 *
 * - The `title` — the record is the only place the action is named;
 * - The chord, via `keymap.formatBinding(id)`, so ⌘C is finally taught where it is used;
 * - `destructive` styling, from the record rather than a per-row `danger: true`;
 * - `disabledReason(id)` as a greyed subtitle, so an inapplicable verb explains itself instead of
 *   vanishing and leaving the author to guess the menu is state-dependent at all.
 *
 * Group ordering and `when` filtering are the registry's; dividers fall where `group` changes. What
 * is left here is the projection: the menu itself is the `menu` surface (`surfaces/menu.json`), a
 * `jx-menu` the kit gives its keyboard contract, its popover and its dismissal.
 */
import { getNodeAtPath } from "@jxsuite/schema/doc-ops";
import { displayTagName, isNodeObject, isNonNullObject, isString } from "@jxsuite/schema/guards";
import { jsonClone } from "../utils/studio-utils";
import { clipboardToJx, plainTextToJx } from "@jxsuite/markup/clipboard-to-jx";
import { childIndex, parentElementPath } from "../store";
import { activeTab, workspace } from "../workspace/workspace";
import { isSelected, isSpliceablePath, primarySelection } from "../tabs/selection";
import {
  mutateDuplicateNode,
  mutateInsertNode,
  mutateRemoveNode,
  mutateRemoveNodes,
  mutateReplaceStyle,
  mutateWrapNode,
  transactDoc,
} from "../tabs/transact";
import { notify } from "../services/notify";
import { componentRegistry } from "../files/components";
import { createCommandRegistry } from "../commands/registry";
import { registerSelectionCommands } from "../panels/block-action-bar";
import { convertToComponent } from "./convert-to-component";
import { activeRegistry } from "../commands/active-registry";
import { runReported } from "../commands/run-reported";
import { openMenu } from "../surfaces/menu";
import type { MenuHandle, MenuRowProjection } from "../surfaces/menu";
import { defaultCommands, noopCommandDeps } from "../commands/defaults";
import { inspectorCommands } from "../panels/properties-panel";
import { usagesSupported } from "../services/references";
import {
  editorKindForMode,
  hasElementSelection,
  hasSelection,
  makeContext,
} from "../commands/context";

import type { AnyCommand, CommandRegistry } from "../commands/registry";
import type { CommandContext } from "../commands/context";
import type { Placement } from "../commands/levels";
import type { JxPath } from "../state";
import { instanceHoldsNothing } from "./slotless";
import type { JxAttributeValue, JxMutableNode, JxStyle } from "@jxsuite/schema/types";

// ─── Clipboard helpers ───────────────────────────────────────────────────────

export const JX_MIME = "web application/jx+json";

/** @param {JxMutableNode | string} node */
function nodeToHtml(node: JxMutableNode | string): string {
  if (isString(node)) {
    return node;
  }
  /* A chosen tag cannot be serialised to one HTML string, so the copy takes the branch the
     candidates list first — clipboard HTML is a lossy export by nature (it drops bindings too),
     and emitting `<[object Object]>` would be worse than lossy. */
  const tag = displayTagName(node.tagName).split("|")[0] || "div";
  let attrs = "";
  if (node.attributes) {
    // A document's attribute value is read as possibly JSON `null`, which is skipped with the refs.
    for (const [k, v] of Object.entries<JxAttributeValue | null>(node.attributes)) {
      // Bound ($ref) attribute values have no static HTML representation — skip.
      if (v === null || isNonNullObject(v)) {
        continue;
      }
      attrs += v === "" ? ` ${k}` : ` ${k}="${String(v).replaceAll('"', "&quot;")}"`;
    }
  }
  if (node.style) {
    const css = Object.entries(node.style)
      .map(([k, v]) => `${k}:${v}`)
      .join(";");
    if (css) {
      attrs += ` style="${css.replaceAll('"', "&quot;")}"`;
    }
  }
  let inner = "";
  if (isString(node.textContent)) {
    inner = node.textContent;
  } else if (Array.isArray(node.children)) {
    inner = node.children.map((c) => nodeToHtml(c)).join("");
  }
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

/**
 * Write a Jx node to the system clipboard with both jx+json and text/html types.
 *
 * @param {JxMutableNode} json
 */
/**
 * The JSON this session last wrote to the clipboard as a node. A page can set `web
 * application/jx+json` or any JSON text on a copy, with any attributes, so a node is read back only
 * when the clipboard holds exactly what this session wrote.
 */
let trustedJson: string | null = null;

async function writeToClipboard(json: JxMutableNode) {
  workspace.clipboard = json;
  const serialized = JSON.stringify(json);
  trustedJson = serialized;
  try {
    const jxBlob = new Blob([serialized], { type: JX_MIME });
    const htmlBlob = new Blob([nodeToHtml(json)], { type: "text/html" });
    await navigator.clipboard.write([
      new ClipboardItem({
        [JX_MIME]: jxBlob,
        "text/html": htmlBlob,
      }),
    ]);
  } catch {
    // Fallback: write as plain text if custom MIME not supported
    try {
      await navigator.clipboard.writeText(serialized);
    } catch {
      // Clipboard API unavailable — workspace.clipboard is the fallback
    }
  }
}

/**
 * The text of one clipboard type, or null when the item does not offer that type.
 *
 * @param {ClipboardItem} item
 * @param {string} type
 * @returns {Promise<string | null>}
 */
async function clipboardText(item: ClipboardItem, type: string): Promise<string | null> {
  if (!item.types.includes(type)) {
    return null;
  }
  const blob = await item.getType(type);
  return blob.text();
}

/**
 * A Jx node written as JSON text, or null when the text is anything else.
 *
 * @param {string} text
 * @returns {JxMutableNode | null}
 */
function jxNodeFromText(text: string): JxMutableNode | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isNodeObject(parsed) && parsed.tagName ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * How a paste reads the clipboard. `rich` keeps what the copy is (its markup, its formatting);
 * `plain` takes its words alone, which is what `Ctrl+Shift+V` (`⌘⇧V`) asks for.
 */
export type ClipboardReading = "rich" | "plain";

/**
 * Read from the system clipboard. Returns Jx node(s) or null.
 *
 * A copy of a node pastes the node back, whichever reading is asked for, but only when the
 * clipboard holds the node this session wrote (see {@link trustedJson}): a page's copy of a node is
 * not a node. Anything else is what the reading makes of the clipboard's text: `rich` takes the
 * markup and HTML (`clipboardToJx`), and `plain` takes the text as words (`plainTextToJx`), both of
 * which clean it.
 *
 * @param {ClipboardReading} reading
 * @returns {Promise<JxMutableNode[] | null>}
 */
async function readFromClipboard(
  reading: ClipboardReading = "rich",
): Promise<JxMutableNode[] | null> {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      if (item.types.includes(JX_MIME)) {
        const blob = await item.getType(JX_MIME);
        const raw = await blob.text();
        // Any page can set this type on a copy, so an untrusted one is ignored and read as text below.
        if (raw === trustedJson) {
          /* SAFETY: `raw` is the string `writeToClipboard` serialized from a JxMutableNode, equal to the one just checked. */
          return [JSON.parse(raw) as JxMutableNode];
        }
      }
      const text = await clipboardText(item, "text/plain");
      // A node written as text is the fallback `writeToClipboard` leaves, and it is trusted only so.
      const node = text !== null && text === trustedJson ? jxNodeFromText(text) : null;
      if (node) {
        return [node];
      }
      if (reading === "plain") {
        const words = plainTextToJx(text);
        if (words.length > 0) {
          return words;
        }
        continue;
      }
      // Markup or words: what the clipboard's HTML and text make of a paste (`@jxsuite/markup`).
      const nodes = clipboardToJx({ html: await clipboardText(item, "text/html"), text });
      if (nodes.length > 0) {
        return nodes;
      }
    }
  } catch {
    // Clipboard API unavailable — use workspace fallback
    if (workspace.clipboard) {
      return [jsonClone(workspace.clipboard)];
    }
  }
  return null;
}

// ─── Clipboard actions ───────────────────────────────────────────────────────

export async function copyNode() {
  const tab = activeTab.value;
  const selected = primarySelection(tab?.session.selection);
  if (!tab || !selected) {
    return;
  }
  const node = getNodeAtPath(tab.doc.document, selected);
  if (!node) {
    return;
  }
  const json = jsonClone(node);
  await writeToClipboard(json);
  notify.success("Copied", { key: "clipboard" });
}

export async function cutNode() {
  const tab = activeTab.value;
  const sel = primarySelection(tab?.session.selection);
  if (!tab || !sel || sel.length < 2) {
    return;
  }
  const node = getNodeAtPath(tab.doc.document, sel);
  if (!node) {
    return;
  }
  const json = jsonClone(node);
  await writeToClipboard(json);
  // The clipboard holds the primary node; the cut removes everything selected, in one undo step.
  const cutting = tab.session.selection.filter((path) => path.length >= 2);
  /* AND THE REMOVAL CAN BE REFUSED, which makes this a copy rather than a cut.
     `transactDoc` consults the collab gate, which pauses structural editing for the whole room
     while source is canonical. Reporting "Cut" anyway claims a removal that did not happen — and
     the toast's action is `edit.undo`, so the one recovery it offered was aimed at whatever edit
     came BEFORE this one. The gate raises its own keyed toast saying why; this one stays silent
     rather than adding a false claim beside it. */
  if (!transactDoc(tab, (t) => mutateRemoveNodes(t, cutting))) {
    return;
  }
  notify.success("Cut", { action: "edit.undo", key: "clipboard" });
}

/**
 * Paste the clipboard as nodes after the selection, or inside the selected container. `reading`
 * decides what the clipboard's text is: `rich` (the default, `Cmd+V`) keeps its markup, `plain`
 * (`Cmd+Shift+V`) takes its words.
 *
 * @param {ClipboardReading} [reading]
 */
export async function pasteNode(reading: ClipboardReading = "rich") {
  const tab = activeTab.value;
  if (!tab) {
    return;
  }

  const nodes = await readFromClipboard(reading);
  if (!nodes || nodes.length === 0) {
    return;
  }

  const selected = primarySelection(tab.session.selection);
  const pPath = selected ?? [];
  const parent = getNodeAtPath(tab.doc.document, pPath);
  if (!parent) {
    return;
  }

  if (selected && selected.length >= 2) {
    // SAFETY: parentElementPath returns a path for any path of two or more segments, checked above.
    const pp = parentElementPath(selected) as JxPath;
    /* SAFETY: a selection with a sibling position ends in `"children", <index>`, so this is the
       numeric child index. A selected repeater template (`…, "map"`) or `$switch` case also has two
       or more segments; callers do not exclude that case yet, so it reaches here with a string
       segment exactly as before this cast. */
    const idx = childIndex(selected) as number;
    transactDoc(tab, (t) => {
      for (let i = 0; i < nodes.length; i++) {
        mutateInsertNode(t, pp, idx + 1 + i, nodes[i]!);
      }
    });
  } else {
    const idx = Array.isArray(parent.children) ? parent.children.length : 0;
    transactDoc(tab, (t) => {
      for (let i = 0; i < nodes.length; i++) {
        mutateInsertNode(t, pPath, idx + i, nodes[i]!);
      }
    });
  }
  notify.success("Pasted", { action: "edit.undo", key: "clipboard" });
}

export function copyStyles() {
  const tab = activeTab.value;
  const selected = primarySelection(tab?.session.selection);
  if (!tab || !selected) {
    return;
  }
  const node = getNodeAtPath(tab.doc.document, selected);
  if (!node?.style) {
    return;
  }
  workspace.styleClipboard = jsonClone(node.style);
  notify.success("Styles copied", { key: "clipboard" });
}

export function pasteStyles() {
  if (!workspace.styleClipboard) {
    return;
  }
  const tab = activeTab.value;
  const targets = tab?.session.selection ?? [];
  if (!tab || targets.length === 0) {
    return;
  }
  const style = jsonClone(workspace.styleClipboard);
  // Pasting one style onto six cards is one decision and one undo step (§6.7): `transactDoc`
  // Records everything its callback mutates as a single history entry.
  transactDoc(tab, (t) => {
    for (const sel of targets) {
      mutateReplaceStyle(t, sel, jsonClone(style));
    }
  });
  notify.success(
    targets.length === 1 ? "Styles pasted" : `Styles pasted to ${targets.length} elements`,
    { action: "edit.undo", key: "clipboard" },
  );
}

// ─── The menu target ─────────────────────────────────────────────────────────

/**
 * The node an open element menu addresses, plus the per-invocation hooks its rows need.
 *
 * The registry is module-level and long-lived; the target is per-right-click. Every record's `when`
 * / `enablement` / `run` reaches the node through {@link ElementCommandDeps.target}, which is what
 * lets one set of records serve every right-click without being rebuilt.
 */
export interface ElementMenuTarget {
  path: JxPath;
  node: JxMutableNode;
  /* `onEditComponent` was here, read only by this file's own `selection.editComponent`. That verb
     is `block-action-bar.ts`'s now, and it navigates through the same `navigateToComponent` both
     hosts were already passing in — so the per-target hook was one more way to say one thing. */
  /** Re-render the surface that opened the menu — the outline's inline title editor needs it. */
  rerender?: (() => void) | undefined;
}

/** What the element command records read from the rest of Studio. */
export interface ElementCommandDeps {
  /** The node the open menu addresses, or `null` when no menu is open. */
  target: () => ElementMenuTarget | null;
  /** The style payload available to paste, or `null` when nothing has been copied. */
  styleClipboard: () => JxStyle | null;
  /** The component document's path when `tagName` names a registered component, else `null`. */
  componentPathFor: (tagName: string) => string | null;
}

/** Whether the node is a repeater (an `Array` prototype node), whose one child is its template. */
function isArrayNode(node: JxMutableNode): boolean {
  return node.$prototype === "Array";
}

// ─── The element command records ─────────────────────────────────────────────

/**
 * The commands the element context menu contributes.
 *
 * `selection.duplicate`, `selection.delete` and `selection.repeat` are deliberately NOT here: they
 * are defined in `commands/defaults.ts` and already declare `context/element`, and a second
 * definition site is the exact failure the registry exists to prevent.
 *
 * `selection.repeat` was here, in this file's PRIVATE registry, which is why the two
 * `repeat-dialog` shots were quarantined: the app registry never held it, so the palette could not
 * list it, no chord could reach it, the AI could not call it, and
 * `__jxAutomation.run("selection.repeat")` answered "unknown command" — the Repeat dialog was
 * reachable by right-click and by nothing else.
 */
export function elementCommands(deps: ElementCommandDeps): AnyCommand[] {
  /** A menu is open over some node — the precondition every row in this file shares. */
  const hasTarget = () => deps.target() !== null;
  /**
   * The document under the menu is one whose ELEMENT TREE may be restructured.
   *
   * `liveContext` below already computes the honest editor kind, and its own comment says a verb
   * reading it "would have been dead in this menu and live over a settings document, which is
   * exactly backwards" — but no record here read it, so the menu got the backwards half. The menu
   * opens from the canvas AND from the Outline, and the Outline renders whatever the active tab's
   * document is: with Project Settings open that is `project.json` drawn as a layer tree. Delete
   * and Duplicate, inherited from `commands/defaults.ts`, carry `editor.kind === "canvas"` and were
   * correctly filtered out there — while Cut, Paste after, Paste inside, Insert before, Insert
   * after, Wrap, Set Title and Convert to Component all rendered and ran, each transacting an
   * element splice into the file that defines the project. One menu, one target, two rules, and the
   * loose ones were the mutating majority.
   */
  const structurallyEditable = () => {
    const tab = activeTab.value;
    return Boolean(tab) && editorKindForMode(tab!.session.ui.canvasMode) === "canvas";
  };
  /** The target sits in a splice coordinate, so structural verbs can address it. */
  const spliceable = () => {
    const target = deps.target();
    return target !== null && isSpliceablePath(target.path) && structurallyEditable();
  };
  /** Not the repeater itself: its content is the single `map` template, not a child list. */
  const notRepeater = () => {
    const target = deps.target();
    return target !== null && !isArrayNode(target.node);
  };
  const NOT_STRUCTURAL =
    "an element with a sibling position — not the page root or a repeater item";

  return [
    /* COPY AND CUT LIVE IN `editor/shortcuts.ts`, which owns the chord table.
       Two records with this id existed — same title, same `mod+c`, both calling the `copyNode()`
       exported from THIS file — because the menu's registry and the app's never met. They meet now,
       and the menu inherits them by `menus: ["context/element"]` like Duplicate and Delete. */
    {
      id: "edit.pasteAfter",
      title: "Paste after",
      category: "Edit",
      level: "selection",
      keyScope: "canvas",
      /* NO CHORD. ⌘V is `edit.paste`'s (`editor/shortcuts.ts`), and `pasteNode()` — the function it
         runs — already inserts after the selection when there is one. This record claimed the same
         chord in the same scope, which the keymap refuses; the two registries never met, so the
         conflict was latent until the element family joined the app's. The row is kept because it
         is the specific verb with the specific refusal sentence, but the key belongs to the general
         one, and printing a chord this record does not own would be a lie in the menu. */
      menus: ["context/element", "palette"],
      group: "1_clipboard",
      undo: "document",
      when: () => hasTarget() && structurallyEditable(),
      enablement: () => spliceable() && notRepeater(),
      requires: NOT_STRUCTURAL,
      run: async () => {
        const target = deps.target();
        const nodes = await readFromClipboard();
        if (!target || !nodes || nodes.length === 0) {
          return;
        }
        /* SAFETY: this record runs only when enabled, and `spliceable` admits a target whose path
           ends in `"children", <index>` — so it has a parent element path. */
        const parent = parentElementPath(target.path) as JxPath;
        // SAFETY: the same `spliceable` check proved the last segment is a numeric child index.
        const idx = childIndex(target.path) as number;
        transactDoc(activeTab.value, (t) => {
          for (const [offset, node] of nodes.entries()) {
            mutateInsertNode(t, parent, idx + 1 + offset, node);
          }
        });
        notify.success("Pasted", { action: "edit.undo", key: "clipboard" });
      },
    },
    {
      id: "edit.pasteInside",
      title: "Paste inside",
      category: "Edit",
      level: "selection",
      menus: ["context/element", "palette"],
      group: "1_clipboard",
      undo: "document",
      when: () => hasTarget() && structurallyEditable(),
      // A repeater has no child list to paste into, and the document root is addressed by the
      // Canvas itself rather than by an element menu.
      enablement: () => {
        const target = deps.target();
        return (
          target !== null &&
          target.path.length >= 2 &&
          notRepeater() &&
          !instanceHoldsNothing(target.node)
        );
      },
      requires: "a container that can show content and is not a repeater",
      run: async () => {
        const target = deps.target();
        const nodes = await readFromClipboard();
        if (!target || !nodes || nodes.length === 0) {
          return;
        }
        const idx = Array.isArray(target.node.children) ? target.node.children.length : 0;
        transactDoc(activeTab.value, (t) => {
          for (const [offset, node] of nodes.entries()) {
            mutateInsertNode(t, target.path, idx + offset, node);
          }
        });
        notify.success("Pasted", { action: "edit.undo", key: "clipboard" });
      },
    },

    // ── Styles ──
    {
      id: "edit.copyStyles",
      title: "Copy styles",
      category: "Edit",
      level: "selection",
      menus: ["context/element", "palette"],
      group: "2_styles",
      undo: "none",
      when: hasTarget,
      enablement: () => Boolean(deps.target()?.node.style),
      requires: "styles on the selected element",
      run: () => {
        const style = deps.target()?.node.style;
        if (!style) {
          return;
        }
        workspace.styleClipboard = jsonClone(style);
        notify.success("Styles copied", { key: "clipboard" });
      },
    },
    {
      id: "edit.pasteStyles",
      title: "Paste styles",
      category: "Edit",
      level: "selection",
      menus: ["context/element", "palette"],
      group: "2_styles",
      undo: "document",
      when: () => hasTarget() && structurallyEditable(),
      enablement: () => deps.styleClipboard() !== null,
      requires: "a copied style set",
      run: () => {
        const target = deps.target();
        const style = deps.styleClipboard();
        if (!target || !style) {
          return;
        }
        const clone = jsonClone(style);
        transactDoc(activeTab.value, (t) => mutateReplaceStyle(t, target.path, clone));
        notify.success("Styles pasted", { action: "edit.undo", key: "clipboard" });
      },
    },

    // ── Structure ── (shares "3_structure" with the default set's Duplicate)
    {
      id: "selection.insertBefore",
      title: "Insert before",
      category: "Insert",
      level: "selection",
      menus: ["context/element", "palette"],
      group: "3_structure",
      undo: "document",
      when: hasTarget,
      enablement: spliceable,
      requires: NOT_STRUCTURAL,
      run: () => insertSiblingParagraph(deps.target(), 0),
    },
    {
      id: "selection.insertAfter",
      title: "Insert after",
      category: "Insert",
      level: "selection",
      menus: ["context/element", "palette"],
      group: "3_structure",
      undo: "document",
      when: hasTarget,
      enablement: spliceable,
      requires: NOT_STRUCTURAL,
      run: () => insertSiblingParagraph(deps.target(), 1),
    },
    {
      id: "selection.wrap",
      title: "Wrap in Div",
      category: "Selection",
      level: "selection",
      menus: ["context/element", "palette"],
      group: "3_structure",
      undo: "document",
      when: hasTarget,
      enablement: spliceable,
      requires: NOT_STRUCTURAL,
      run: () => {
        const target = deps.target();
        if (target) {
          transactDoc(activeTab.value, (t) => mutateWrapNode(t, target.path));
        }
      },
    },

    // ── Identity ──
    {
      id: "selection.setTitle",
      title: "Set Title",
      category: "Selection",
      level: "selection",
      menus: ["context/element", "palette"],
      group: "4_identity",
      undo: "document",
      // The inline title editor is the Outline's row, and it repaints through the opener's hook.
      // Both the canvas and the Outline's rows hand it the repaint that editor needs.
      // Without one there is nothing to edit into: the row used to render as a silent no-op.
      when: () => Boolean(deps.target()?.rerender),
      enablement: spliceable,
      requires: NOT_STRUCTURAL,
      run: async () => {
        const target = deps.target();
        if (!target?.rerender) {
          return;
        }
        // Lazy import breaks the context-menu ↔ layers-panel module cycle
        const { startLayerTitleEdit } = await import("../panels/layers-panel");
        startLayerTitleEdit(target.path, target.rerender);
      },
    },
    /* EDIT COMPONENT AND CONVERT TO COMPONENT LIVE IN `panels/block-action-bar.ts`, beside the
       block bar's other selection verbs, and are inherited here by `menus`. Both were defined twice
       with different `when` predicates, so the menu row and the block-bar button could disagree
       about whether the same selection was a component instance. */
  ];
}

/** Insert an empty paragraph `offset` positions from the target (0 = before, 1 = after). */
function insertSiblingParagraph(target: ElementMenuTarget | null, offset: number): void {
  if (!target) {
    return;
  }
  /* SAFETY: both callers are records enabled only by `spliceable`, which admits a target whose path
     ends in `"children", <index>` — so it has a parent element path. */
  const parent = parentElementPath(target.path) as JxPath;
  // SAFETY: the same `spliceable` check proved the last segment is a numeric child index.
  const idx = childIndex(target.path) as number;
  transactDoc(activeTab.value, (t) =>
    mutateInsertNode(t, parent, idx + offset, { children: [], tagName: "p" }),
  );
}

/**
 * Copy and Cut — the two clipboard verbs, defined ONCE, beside the functions they call.
 *
 * They were defined twice: here, as part of the element menu's family, and in
 * `editor/shortcuts.ts`'s chord table — same ids, same chords, both calling the `copyNode()` and
 * `cutNode()` exported from this file. The two registries never met, so the duplicate ids were a
 * debt rather than a crash; composing the element family into the app registry collected it.
 *
 * `edit.cut` is VISIBLE on the document root and disabled there with its `requires` sentence,
 * rather than hidden — a greyed row that explains itself teaches, an absent one does not.
 */
export function clipboardCommands(): AnyCommand[] {
  return [
    {
      category: "Edit",
      group: "1_clipboard",
      id: "edit.copy",
      keybinding: "mod+c",
      keyScope: "canvas",
      level: "selection",
      menus: ["context/element", "palette"],
      requires: "an element selection",
      run: () => {
        void copyNode();
      },
      title: "Copy",
      undo: "none",
      when: hasSelection,
    },
    {
      category: "Edit",
      destructive: true,
      enablement: hasElementSelection,
      group: "1_clipboard",
      id: "edit.cut",
      keybinding: "mod+x",
      keyScope: "canvas",
      level: "selection",
      menus: ["context/element", "palette"],
      requires: "an element selection that is not the document root",
      run: () => {
        void cutNode();
      },
      title: "Cut",
      undo: "document",
      when: hasSelection,
    },
  ];
}

/** Define the element menu's commands on `registry`. Throws on a duplicate id or chord clash. */
export function registerElementCommands(registry: CommandRegistry, deps: ElementCommandDeps): void {
  registry.registerAll(elementCommands(deps));
}

// ─── The live registry ───────────────────────────────────────────────────────

/** The node the currently open menu addresses. */
let _target: ElementMenuTarget | null = null;

/**
 * How the FALLBACK registry opens a component document.
 *
 * Set by `setContextMenuNavigate` from the bootstrap. In the running app `contextMenuRegistry()`
 * returns the app's registry and this is never read; it exists so the fallback the tests and the
 * pre-bootstrap window use is not a registry with a lying no-op in it.
 */
let _navigate: ((path: string) => void | Promise<void>) | null = null;

/** Publish how the fallback registry opens a component document. */
export function setContextMenuNavigate(
  navigate: ((path: string) => void | Promise<void>) | null,
): void {
  _navigate = navigate;
}

/**
 * The node these verbs act on: the open menu's target, or — when no menu is open — the SELECTION.
 *
 * The fallback is what makes these eight records reachable from anywhere but a right-click. Every
 * one of them declares `menus: ["context/element", "palette"]` and the palette never listed one,
 * because `target()` returned `null` outside the menu and each record's `when` reads it. "Paste
 * Style" and "Convert to Component" were pointer-only verbs advertising themselves as palette
 * entries, in a plan whose first principle is that a capability has exactly one definition site and
 * every surface projects it.
 *
 * A right-click already writes the selection it targets (see `openElementMenu`), so the two agree
 * by construction rather than by coincidence.
 */
function commandTarget(): ElementMenuTarget | null {
  if (_target) {
    return _target;
  }
  const tab = activeTab.value;
  const path = primarySelection(tab?.session.selection);
  if (!tab || !path) {
    return null;
  }
  const node = getNodeAtPath(tab.doc.document, path);
  return node ? { node, path } : null;
}

/** Deps bound to the live modules. */
const liveDeps: ElementCommandDeps = {
  componentPathFor: (tagName) =>
    // A custom-element tag is the only thing that CAN name a component; the registry lookup is
    // What decides whether it does.
    (tagName.includes("-") && componentRegistry.find((c) => c.tagName === tagName)?.path) || null,
  styleClipboard: () => workspace.styleClipboard,
  target: commandTarget,
};

/**
 * The eight element records, bound to the live modules, for the APP registry.
 *
 * `contextMenuRegistry()` below still builds its own — the menu needs a context whose selection
 * facts describe the right-clicked node rather than the app's ambient one — but the records are
 * these, so the palette row and the menu row are one definition rather than two that drift.
 */
export function liveElementCommands(): AnyCommand[] {
  return elementCommands(liveDeps);
}

/**
 * The facts the predicates read, derived from the open menu's target.
 *
 * `selection.isRoot` is the context's "this selection has no removable position" flag — it is what
 * `selection.delete` gates on — so it reports true for a repeater template as well as for the
 * document root. Both are unspliceable, and treating only the literal root as root would let Delete
 * splice a template at NaN (see {@link isSpliceablePath}).
 */
function liveContext(): CommandContext {
  const target = commandTarget();
  const tab = activeTab.value;
  // One read, two consumers — a chosen tag reads as `a|div`, which matches no component id.
  const targetTag = displayTagName(target?.node.tagName);

  return makeContext({
    // The menu's context has to carry capabilities too, now that it renders a record gated on one:
    // `makeContext` defaults every capability to false, which would hide Find Usages on every host.
    capability: { findReferences: usagesSupported() },
    document: { dirty: Boolean(tab?.doc.dirty), open: Boolean(tab) },
    /* The editor the menu was opened over. `makeContext` defaults this to "none", which was a
       falsehood the records here got away with only because every one of them gates on the menu's
       own target instead: a verb that reads `editor.kind` — as the canvas verbs in `shortcuts.ts`
       now do — would have been dead in this menu and live over a settings document, which is
       exactly backwards. The menu opens from the canvas AND from the Outline, so the kind comes
       from the tab rather than being asserted. */
    editor: { kind: tab ? editorKindForMode(tab.session.ui.canvasMode) : "none" },
    selection: {
      count: target ? 1 : 0,
      isComponentInstance: Boolean(target && liveDeps.componentPathFor(targetTag)),
      isRepeater: target ? isArrayNode(target.node) : false,
      isRoot: target ? !isSpliceablePath(target.path) : false,
      kind: targetTag,
    },
  });
}

let _registry: CommandRegistry | null = null;

/**
 * The registry the menu renders.
 *
 * It carries this file's records PLUS every `context/element` record from `commands/defaults.ts`
 * (Duplicate and Delete). Those two have their one definition site there; until a bootstrap
 * composes every contribution point into a single app-wide registry, the menu builds its own and
 * supplies real implementations for exactly the verbs it renders.
 */
export function contextMenuRegistry(): CommandRegistry {
  /*
   * THE APP'S REGISTRY, when there is one — a menu is a rendering of the records (§13), so this
   * file keeps positioning and popover rendering only.
   *
   * The private registry below existed because the menu's context had to describe the RIGHT-CLICKED
   * node while the app's described the ambient selection. Those are the same node now:
   * `openElementMenu` writes the selection it targets before opening, and `commandTarget()` reads
   * the selection when no menu is open. So the divergence the second registry was built to survive
   * no longer exists, and keeping it meant the menu rendered a different `edit.copy` from the one
   * ⌘C runs.
   *
   * It also means the menu renders every `context/element` record in the app — including ones
   * contributed after this file loads — instead of the four families it happened to import.
   */
  const app = activeRegistry();
  if (app) {
    return app;
  }
  if (_registry) {
    return _registry;
  }
  const registry = createCommandRegistry({ getContext: liveContext });
  const inherited = defaultCommands({
    ...noopCommandDeps(),
    // Neither implementation re-checks spliceability. `selection.delete` and `selection.duplicate`
    // Both declare `enablement: structurallyEditable`, which reads `selection.isRoot` — and
    // {@link liveContext} sets that from the very predicate a hand-guard here would repeat.
    // `registry.run` throws `CommandUnavailableError` before a disabled record's `run` is reached,
    // So the guard was unreachable, and a second copy of the invariant is how the two come to
    // Disagree.
    deleteSelection: () => {
      const target = _target;
      if (target) {
        transactDoc(activeTab.value, (t) => mutateRemoveNode(t, target.path));
      }
    },
    duplicateSelection: () => {
      const target = _target;
      if (target) {
        transactDoc(activeTab.value, (t) => mutateDuplicateNode(t, target.path));
      }
    },
  }).filter((command) => (command.menus ?? []).includes("context/element"));
  registry.registerAll(inherited);
  // Find Usages has its one definition site in `panels/properties-panel.ts`, beside the section it
  // Opens. Pulling its `context/element` records in here — the same move `defaultCommands` gets
  // Above — is what keeps the menu row and the palette entry a single record rather than two that
  // Drift.
  registry.registerAll(
    inspectorCommands().filter((command) => (command.menus ?? []).includes("context/element")),
  );
  /* The clipboard pair and the two component verbs, from the modules that own them. Each was
     DEFINED a second time in this file until composing the element family into the app registry
     turned the duplicate ids into a hard failure — which is what a "debt with a name" becomes when
     the thing it was waiting for arrives. */
  registry.registerAll(clipboardCommands());
  registerSelectionCommands(registry, {
    convertToComponent: () => convertToComponent(),
    // The same seam `panels/block-action-bar.ts`'s own fallback uses: the host that opened the menu
    // Supplies navigation, and in the real app this whole registry is bypassed for the app's.
    navigateToComponent: (path) => {
      void _navigate?.(path);
    },
  });
  registerElementCommands(registry, liveDeps);
  _registry = registry;
  return registry;
}

// ─── Context menu ─────────────────────────────────────────────────────────────

let _menu: MenuHandle | null = null;
let _rows: MenuRowProjection[] = [];

/**
 * Run the row's command, then close. A disabled row never reaches here; a refusal that does (state
 * moved between render and click) is filed in Problems under Context Menu.
 */
function activateRow(id: string): void {
  const row = _rows.find((r) => r.id === id);
  if (!row || row.disabled) {
    return;
  }
  // Run BEFORE dismissing: every `run` reads `deps.target()` synchronously on entry, and dismissal
  // Clears the target.
  const settled = runReported(contextMenuRegistry(), id, undefined, "Context Menu");
  dismissContextMenu();
  void settled;
}

/** Dismiss the context menu if open. */
export function dismissContextMenu() {
  _menu?.close();
}

/** Ask the registry what belongs in `placement` right now and project each record for the surface. */
function buildRows(placement: Placement): MenuRowProjection[] {
  const registry = contextMenuRegistry();
  let group: string | undefined;
  return registry.forPlacement(placement).map((command, index) => {
    const dividerAbove = index > 0 && command.group !== group;
    ({ group } = command);
    const enabled = registry.isEnabled(command.id);
    const chord = registry.keymap.formatBinding(command.id);
    // A chord that just restates the row's own name ("Delete" bound to Delete) teaches nothing
    // And reads as a stutter, so it is not printed.
    const taught = chord && chord.toLowerCase() !== command.title.toLowerCase() ? chord : undefined;
    const reason = enabled ? undefined : registry.disabledReason(command.id);
    const row: MenuRowProjection = {
      destructive: command.destructive === true,
      disabled: !enabled,
      dividerAbove,
      id: command.id,
      title: command.title,
    };
    if (taught) {
      row.chord = taught;
    }
    if (reason) {
      row.requires = reason;
    }
    return row;
  });
}

/**
 * Open the element menu at the pointer. The menu itself is the `menu` surface — a `jx-menu` of the
 * rows built here — so what this function owns is the target, the selection and the projection.
 *
 * @param {MouseEvent} e
 * @param {JxPath} path
 * @param {{
 *   rerender?: () => void;
 *   placement?: Placement;
 * }} [opts]
 */
export function showContextMenu(
  e: MouseEvent,
  path: JxPath,
  opts: {
    rerender?: () => void;
    /** Which registry placement to render. The canvas and the outline are both element menus. */
    placement?: Placement;
  } = {},
) {
  e.preventDefault();
  dismissContextMenu();

  const tab = activeTab.value;
  if (!tab) {
    return;
  }
  const node = getNodeAtPath(tab.doc.document, path);
  if (!node) {
    return;
  }

  // Select the node — the menu addresses it, and so does everything the commands read. A
  // Right-click INSIDE an existing multi-selection keeps that selection, the way every list does:
  // Collapsing six selected cards to one because the user aimed at one of them would silently
  // Retarget the very batch commands the menu is about to offer.
  if (!isSelected(tab.session.selection, path)) {
    tab.session.selection = [path];
  }
  _target = { node, path, rerender: opts.rerender };
  _rows = buildRows(opts.placement ?? "context/element");
  if (_rows.length === 0) {
    _target = null;
    return;
  }

  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  _menu = openMenu({
    label: "Element actions",
    onClosed: (handle) => {
      if (_menu === handle) {
        _menu = null;
        _target = null;
        _rows = [];
      }
    },
    opener,
    origin: { x: e.clientX, y: e.clientY },
    region: "context",
    rows: _rows,
    run: activateRow,
  });
}
