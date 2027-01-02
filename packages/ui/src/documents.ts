/**
 * The kit's element documents, imported into the bundle as documents (spec.md §23.2). This is the
 * whole authored surface of the kit: every element is one of these files, interpreted by the
 * runtime, and the canvas edits the same bytes the shell runs.
 */
import { overlayScopeFor } from "@jxsuite/schema/overlays";
import type { JxDocument } from "@jxsuite/schema/types";
import jxAccordion from "../components/jx-accordion.jxn?document";
import jxAccordionItem from "../components/jx-accordion-item.jxn?document";
import jxActionButton from "../components/jx-action-button.jxn?document";
import jxActionGroup from "../components/jx-action-group.jxn?document";
import jxButton from "../components/jx-button.jxn?document";
import jxCheckbox from "../components/jx-checkbox.jxn?document";
import jxColorArea from "../components/jx-color-area.jxn?document";
import jxColorField from "../components/jx-color-field.jxn?document";
import jxColorSlider from "../components/jx-color-slider.jxn?document";
import jxDialog from "../components/jx-dialog.jxn?document";
import jxDivider from "../components/jx-divider.jxn?document";
import jxDot from "../components/jx-dot.jxn?document";
import jxField from "../components/jx-field.jxn?document";
import jxKbd from "../components/jx-kbd.jxn?document";
import jxIcon from "../components/jx-icon.jxn?document";
import jxMenu from "../components/jx-menu.jxn?document";
import jxMenuItem from "../components/jx-menu-item.jxn?document";
import jxPopover from "../components/jx-popover.jxn?document";
import jxCombobox from "../components/jx-combobox.jxn?document";
import jxListbox from "../components/jx-listbox.jxn?document";
import jxOption from "../components/jx-option.jxn?document";
import jxSelect from "../components/jx-select.jxn?document";
import jxSlider from "../components/jx-slider.jxn?document";
import jxSpinner from "../components/jx-spinner.jxn?document";
import jxSplit from "../components/jx-split.jxn?document";
import jxTooltip from "../components/jx-tooltip.jxn?document";
import jxNumberField from "../components/jx-number-field.jxn?document";
import jxSwatch from "../components/jx-swatch.jxn?document";
import jxSwatchGroup from "../components/jx-swatch-group.jxn?document";
import jxSwitch from "../components/jx-switch.jxn?document";
import jxTab from "../components/jx-tab.jxn?document";
import jxTabPanel from "../components/jx-tab-panel.jxn?document";
import jxTable from "../components/jx-table.jxn?document";
import jxTabs from "../components/jx-tabs.jxn?document";
import jxTd from "../components/jx-td.jxn?document";
import jxTextfield from "../components/jx-textfield.jxn?document";
import jxTh from "../components/jx-th.jxn?document";
import jxToast from "../components/jx-toast.jxn?document";
import jxTr from "../components/jx-tr.jxn?document";
import jxTree from "../components/jx-tree.jxn?document";
import jxTreeItem from "../components/jx-tree-item.jxn?document";
import jxToastHost from "../components/jx-toast-host.jxn?document";
import jxToolbar from "../components/jx-toolbar.jxn?document";
import { kitDocument } from "./kit-document.ts";

/** Tag name → document, in registration order (a document's `$elements` come before it). */
export const documents = {
  "jx-icon": kitDocument("jx-icon", jxIcon),
  "jx-spinner": kitDocument("jx-spinner", jxSpinner),
  // Before the buttons: each renders a `jx-tooltip` for its `hint`.
  "jx-tooltip": kitDocument("jx-tooltip", jxTooltip),
  "jx-button": kitDocument("jx-button", jxButton),
  "jx-action-button": kitDocument("jx-action-button", jxActionButton),
  "jx-menu-item": kitDocument("jx-menu-item", jxMenuItem),
  "jx-menu": kitDocument("jx-menu", jxMenu),
  "jx-popover": kitDocument("jx-popover", jxPopover),
  "jx-textfield": kitDocument("jx-textfield", jxTextfield),
  "jx-checkbox": kitDocument("jx-checkbox", jxCheckbox),
  "jx-switch": kitDocument("jx-switch", jxSwitch),
  "jx-number-field": kitDocument("jx-number-field", jxNumberField),
  "jx-select": kitDocument("jx-select", jxSelect),
  "jx-slider": kitDocument("jx-slider", jxSlider),
  "jx-option": kitDocument("jx-option", jxOption),
  "jx-listbox": kitDocument("jx-listbox", jxListbox),
  "jx-combobox": kitDocument("jx-combobox", jxCombobox),
  "jx-action-group": kitDocument("jx-action-group", jxActionGroup),
  "jx-toolbar": kitDocument("jx-toolbar", jxToolbar),
  "jx-tab": kitDocument("jx-tab", jxTab),
  "jx-tab-panel": kitDocument("jx-tab-panel", jxTabPanel),
  "jx-tabs": kitDocument("jx-tabs", jxTabs),
  "jx-tree-item": kitDocument("jx-tree-item", jxTreeItem),
  "jx-tree": kitDocument("jx-tree", jxTree),
  "jx-accordion-item": kitDocument("jx-accordion-item", jxAccordionItem),
  "jx-accordion": kitDocument("jx-accordion", jxAccordion),
  "jx-table": kitDocument("jx-table", jxTable),
  "jx-tr": kitDocument("jx-tr", jxTr),
  "jx-th": kitDocument("jx-th", jxTh),
  "jx-td": kitDocument("jx-td", jxTd),
  "jx-divider": kitDocument("jx-divider", jxDivider),
  "jx-split": kitDocument("jx-split", jxSplit),
  "jx-kbd": kitDocument("jx-kbd", jxKbd),
  "jx-dot": kitDocument("jx-dot", jxDot),
  "jx-field": kitDocument("jx-field", jxField),
  "jx-dialog": kitDocument("jx-dialog", jxDialog),
  "jx-toast": kitDocument("jx-toast", jxToast),
  "jx-toast-host": kitDocument("jx-toast-host", jxToastHost),
  "jx-color-area": kitDocument("jx-color-area", jxColorArea),
  "jx-color-slider": kitDocument("jx-color-slider", jxColorSlider),
  "jx-swatch": kitDocument("jx-swatch", jxSwatch),
  "jx-swatch-group": kitDocument("jx-swatch-group", jxSwatchGroup),
  "jx-color-field": kitDocument("jx-color-field", jxColorField),
} as const satisfies Readonly<Record<string, JxDocument>>;

/** Every tag the kit defines. */
export const KIT_TAGS: readonly string[] = Object.keys(documents);

/**
 * The tags whose DEFINITION declares `popover` on its root, and the tags that forward the invoker
 * attributes to a native `<button>` inside themselves.
 *
 * A consumer writes `<jx-menu id="m1">` and the `popover` attribute is nowhere in their document,
 * so every structural rule in `@jxsuite/schema/overlays` read it as an ordinary element: a command
 * aimed at it was a target mismatch, and a host asking "does this document have a popover?" was
 * told no. The mirror image is `popovertarget`, which HTML gives only to `<button>` and `<input>`,
 * so the lints refused it on a kit button that observes it and passes it to its own control.
 *
 * DERIVED from the documents by the schema's own `overlayScopeFor`, not listed here: the compiler
 * asks the same question of a project's `*.class.json` definitions, and two derivations of "what
 * makes a tag a popover" is two chances to disagree about one project.
 */
const KIT_SCOPE = overlayScopeFor(Object.values(documents));

/** Tags whose definition declares `popover`. */
export const POPOVER_TAGS: ReadonlySet<string> = KIT_SCOPE.popoverTags ?? new Set();

/** Tags that forward `popovertarget` and `commandfor` to a native button inside themselves. */
export const INVOKER_TAGS: ReadonlySet<string> = KIT_SCOPE.invokerTags ?? new Set();
