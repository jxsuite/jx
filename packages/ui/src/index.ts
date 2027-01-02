/**
 * `@jxsuite/ui` — register the kit's elements into the current realm, with no network.
 *
 * The kit ships Jx Notation sources, not compiled classes. `registerUi()` preloads every document
 * under its `jx-ui:/components/<tag>.jxn` URL and every behaviour module under the specifier the
 * documents spell in `$src`, then defines each element through the runtime's own `defineElement`. A
 * document's `$elements` and `$src` therefore resolve exactly as they would from a server, and the
 * bundler saw every file (embedding.md §6).
 *
 * @docs extending/ui-kit
 */
import { defineElement, preloadDocument, preloadModule } from "@jxsuite/runtime";
import type { JxScope } from "@jxsuite/runtime/types";
import * as color from "./color.ts";
import * as colorArea from "./behaviors/color-area.ts";
import * as colorField from "./behaviors/color-field.ts";
import * as colorSlider from "../components/jx-color-slider.jxn";
import * as combobox from "../components/jx-combobox.jxn";
import * as listbox from "../components/jx-listbox.jxn";
import * as dialog from "./behaviors/dialog.ts";
import * as menu from "./behaviors/menu.ts";
import * as numberField from "../components/jx-number-field.jxn";
import * as actionGroup from "./behaviors/action-group.ts";
import * as popover from "./behaviors/popover.ts";
import * as select from "./behaviors/select.ts";
import * as slider from "../components/jx-slider.jxn";
import * as split from "./behaviors/split.ts";
import * as swatchGroup from "../components/jx-swatch-group.jxn";
import * as tabs from "../components/jx-tabs.jxn";
import * as toolbar from "../components/jx-toolbar.jxn";
import * as tree from "../components/jx-tree.jxn";
import * as tooltip from "./behaviors/tooltip.ts";
import * as textfield from "./behaviors/textfield.ts";
import * as toast from "./behaviors/toast.ts";
import * as toastHost from "./behaviors/toast-host.ts";
import { documents } from "./documents.ts";
import * as icons from "./icons.ts";
import { KIT_BASE, kitDocumentUrl, kitScript } from "./kit-document.ts";
import { installTheme } from "./theme.ts";

export { documents, INVOKER_TAGS, KIT_TAGS, POPOVER_TAGS } from "./documents.ts";
export { hasIcon, ICON_NAMES, ICON_WEIGHTS, iconPath, iconViewBox } from "./icons.ts";
export type { IconWeight } from "./icons.ts";
export {
  installTheme,
  THEME_LAYER,
  themeCSS,
  themeInstalled,
  themeTokenNames,
  themeTokens,
} from "./theme.ts";

export { KIT_BASE, kitDocument } from "./kit-document.ts";

/**
 * Behaviour modules, under the `$src` specifiers the documents use. The runtime reads each
 * namespace's exports into scope, so every entry must be a `JxScope`: export name → value, narrowed
 * where the runtime uses it.
 */
export const KIT_MODULES = {
  "jx-ui:/behaviors/color-area.ts": colorArea,
  "jx-ui:/behaviors/color-field.ts": colorField,
  [kitScript("jx-color-slider")]: colorSlider,
  [kitScript("jx-combobox")]: combobox,
  "jx-ui:/behaviors/dialog.ts": dialog,
  [kitScript("jx-listbox")]: listbox,
  "jx-ui:/behaviors/menu.ts": menu,
  [kitScript("jx-number-field")]: numberField,
  "jx-ui:/behaviors/action-group.ts": actionGroup,
  "jx-ui:/behaviors/popover.ts": popover,
  "jx-ui:/behaviors/select.ts": select,
  [kitScript("jx-slider")]: slider,
  "jx-ui:/behaviors/split.ts": split,
  [kitScript("jx-swatch-group")]: swatchGroup,
  [kitScript("jx-tabs")]: tabs,
  [kitScript("jx-toolbar")]: toolbar,
  [kitScript("jx-tree")]: tree,
  "jx-ui:/behaviors/tooltip.ts": tooltip,
  "jx-ui:/behaviors/textfield.ts": textfield,
  "jx-ui:/behaviors/toast.ts": toast,
  "jx-ui:/behaviors/toast-host.ts": toastHost,
  "jx-ui:/color.ts": color,
  "jx-ui:/icons.ts": icons,
} as const satisfies Readonly<Record<string, JxScope>>;

export interface RegisterUiOptions {
  /** Adopt the theme into the document as well. Default is true. */
  theme?: boolean;
  /** The document to adopt the theme into. Default is the global document. */
  document?: Document;
}

let registration: Promise<void> | null = null;

/**
 * Define every kit element in this realm, once. Idempotent: later calls return the same promise.
 *
 * @param {RegisterUiOptions} [options]
 * @returns {Promise<void>} Settles when every element is defined
 */
export function registerUi(options: RegisterUiOptions = {}): Promise<void> {
  if (options.theme !== false) {
    installTheme(options.document);
  }
  registration ??= (async () => {
    for (const [specifier, mod] of Object.entries(KIT_MODULES)) {
      preloadModule(specifier, mod);
    }
    for (const [tag, doc] of Object.entries(documents)) {
      preloadDocument(kitDocumentUrl(tag), doc);
    }
    for (const doc of Object.values(documents)) {
      await defineElement(doc, KIT_BASE);
    }
  })();
  return registration;
}
