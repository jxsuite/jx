/**
 * The kit's element documents as LOADERS: the same table as `documents`, under the same tags, with
 * every entry a dynamic import rather than the document.
 *
 * `registerUi()` defines every element at once because the shell is about to draw with all of them.
 * A host that draws one of Studio's own surfaces in a second realm (the canvas frame, ui.md §10)
 * needs only the elements that surface names, and only when such a surface is opened, so it
 * resolves them here, one chunk per document.
 *
 * A module of its own, apart from the behaviour loaders in `loaders.ts`: the frame registers those
 * at boot, and a table it reads only when a surface is opened should not ride in its boot path.
 *
 * `document-loaders.test.ts` holds this table to `documents`, key for key and object for object.
 *
 * @docs extending/ui-kit
 */

import type { JxDocument } from "@jxsuite/schema/types";
import { kitDocument } from "./kit-document.ts";

/**
 * A kit element document a host defines on first use. The import's default export is the document;
 * `document-loaders.test.ts` holds each to the very object `documents` carries.
 */
export type KitDocumentLoader = () => Promise<{ default: JxDocument }>;

/**
 * The kit's element documents as LOADERS: the same table as `documents`, in the same registration
 * order (a document's `$elements` come before it), with every entry a dynamic import.
 *
 * `registerUi()` defines all of them at once because the shell is about to draw with all of them. A
 * host that draws one of Studio's own surfaces in a second realm (the canvas frame, ui.md §10)
 * needs only the elements that surface names, and only when such a surface is opened, so it
 * resolves them here, one chunk per document.
 */
export const KIT_DOCUMENT_LOADERS = {
  "jx-icon": () => import("../components/jx-icon.jxn?document"),
  "jx-spinner": () => import("../components/jx-spinner.jxn?document"),
  "jx-tooltip": () => import("../components/jx-tooltip.jxn?document"),
  "jx-button": () => import("../components/jx-button.jxn?document"),
  "jx-action-button": () => import("../components/jx-action-button.jxn?document"),
  "jx-menu-item": () => import("../components/jx-menu-item.jxn?document"),
  "jx-menu": () => import("../components/jx-menu.jxn?document"),
  "jx-popover": () => import("../components/jx-popover.jxn?document"),
  "jx-textfield": () => import("../components/jx-textfield.jxn?document"),
  "jx-checkbox": () => import("../components/jx-checkbox.jxn?document"),
  "jx-switch": () => import("../components/jx-switch.jxn?document"),
  "jx-number-field": () => import("../components/jx-number-field.jxn?document"),
  "jx-select": () => import("../components/jx-select.jxn?document"),
  "jx-slider": () => import("../components/jx-slider.jxn?document"),
  "jx-option": () => import("../components/jx-option.jxn?document"),
  "jx-listbox": () => import("../components/jx-listbox.jxn?document"),
  "jx-combobox": () => import("../components/jx-combobox.jxn?document"),
  "jx-action-group": () => import("../components/jx-action-group.jxn?document"),
  "jx-toolbar": () => import("../components/jx-toolbar.jxn?document"),
  "jx-tab": () => import("../components/jx-tab.jxn?document"),
  "jx-tab-panel": () => import("../components/jx-tab-panel.jxn?document"),
  "jx-tabs": () => import("../components/jx-tabs.jxn?document"),
  "jx-tree-item": () => import("../components/jx-tree-item.jxn?document"),
  "jx-tree": () => import("../components/jx-tree.jxn?document"),
  "jx-accordion-item": () => import("../components/jx-accordion-item.jxn?document"),
  "jx-accordion": () => import("../components/jx-accordion.jxn?document"),
  "jx-table": () => import("../components/jx-table.jxn?document"),
  "jx-tr": () => import("../components/jx-tr.jxn?document"),
  "jx-th": () => import("../components/jx-th.jxn?document"),
  "jx-td": () => import("../components/jx-td.jxn?document"),
  "jx-divider": () => import("../components/jx-divider.jxn?document"),
  "jx-split": () => import("../components/jx-split.jxn?document"),
  "jx-kbd": () => import("../components/jx-kbd.jxn?document"),
  "jx-dot": () => import("../components/jx-dot.jxn?document"),
  "jx-field": () => import("../components/jx-field.jxn?document"),
  "jx-dialog": () => import("../components/jx-dialog.jxn?document"),
  "jx-toast": () => import("../components/jx-toast.jxn?document"),
  "jx-toast-host": () => import("../components/jx-toast-host.jxn?document"),
  "jx-color-area": () => import("../components/jx-color-area.jxn?document"),
  "jx-color-slider": () => import("../components/jx-color-slider.jxn?document"),
  "jx-swatch": () => import("../components/jx-swatch.jxn?document"),
  "jx-swatch-group": () => import("../components/jx-swatch-group.jxn?document"),
  "jx-color-field": () => import("../components/jx-color-field.jxn?document"),
} as const satisfies Readonly<Record<string, KitDocumentLoader>>;

/**
 * The document a loader resolved, as the document the runtime defines an element from.
 *
 * @param tag - The element the loader is for
 * @param loaded - What its {@link KIT_DOCUMENT_LOADERS} entry resolved to
 * @returns The bundled component document
 */
export function kitDocumentOf(tag: string, loaded: { default: JxDocument }): JxDocument {
  return kitDocument(tag, loaded.default);
}
