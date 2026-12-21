/// <reference lib="dom" />
/**
 * Parent-realm adapter for canvas right-clicks: the iframe suppresses the browser menu and posts
 * `contextMenu` with the nearest element path + iframe-viewport coords; the host converts to
 * parent-viewport coords and calls this handler, which shows the Jx element context menu. Replaces
 * the legacy panel-events canvas contextmenu handler that died with the in-parent <div> canvas.
 *
 * The canvas menu IS the `context/element` placement — this adapter contributes coordinates and the
 * component-navigation hook, and never a list of verbs. Which rows appear, what they are called,
 * whether they are enabled and what chord they teach all come from the registry
 * (`context-menu.ts`).
 */

import { dismissContextMenu, showContextMenu } from "./context-menu";
import { bubbleInlinePath } from "../canvas/canvas-helpers";
import { repaintOutline } from "../panels/layers-panel";
import { activeTab } from "../workspace/workspace";
import type { CanvasContextMenuHandler } from "../canvas/iframe-host";

/**
 * Build the handler.
 *
 * It took a `navigateToComponent` dep, threaded into the menu as a per-target `onEditComponent`
 * hook. "Edit Component" is `panels/block-action-bar.ts`'s record now and navigates through the
 * same function this host was handing over, so the dep became a second way to say one thing — and a
 * component right-clicked from a host that forgot to pass it showed neither Edit nor Convert.
 */
export function makeCanvasContextMenuHandler(): CanvasContextMenuHandler {
  return {
    dismiss: () => dismissContextMenu(),
    show: ({ path, clientX, clientY }) => {
      if (!path) {
        return;
      }
      // Lift inline-element paths (a <strong> inside a <p>) to their block parent — right-clicking
      // Formatted text should act on the block, matching the legacy handler.
      const bubbled = bubbleInlinePath(activeTab.value?.doc.document, path);
      // ShowContextMenu reads only preventDefault/clientX/clientY from the event, so a synthetic
      // MouseEvent carries the converted coords safely.
      const evt = new MouseEvent("contextmenu", { clientX, clientY });
      // No `onEditComponent` hook: "Edit Component" is `block-action-bar.ts`'s record now, and it
      // Navigates through the same `navigateToComponent` this host was handing over. The rename
      // Set Title starts edits the Outline's row, so the menu gets the Outline's repaint, as the
      // Outline's own rows give it: without it the canvas drew one row fewer than the same element's
      // Outline menu (studio-ui-guidelines.md §12.1).
      showContextMenu(evt, bubbled, { rerender: repaintOutline });
    },
  };
}
