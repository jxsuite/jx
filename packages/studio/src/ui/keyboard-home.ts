/// <reference lib="dom" />
/**
 * Somewhere for the keyboard to stand when what held it has gone.
 *
 * Opening a project takes the start screen (and the wizard over it) off the page, and the browser
 * answers a removed control with `<body>`: nothing is announced and Tab starts the window over. The
 * tab of the document that opened is where the reader now is (studio.md §22.6). A workspace switch
 * takes away what the keyboard was on in the same way.
 */

import { workspace } from "../workspace/workspace";

/** The focused pane's open document tab, or `null` where the pane draws no strip. */
export function openedDocumentTab(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-jx-region="pane.${workspace.activePaneId}/tabs"] jx-tab[aria-selected="true"]`,
  );
}

/**
 * After the next frame (a dialog closing on the same turn restores its focus first), focus the open
 * document's tab if the keyboard is on nothing. A reader still on a control is left there.
 */
export function focusOpenedDocumentTab(): void {
  requestAnimationFrame(() => {
    setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) {
        return;
      }
      openedDocumentTab()?.focus();
    }, 0);
  });
}
