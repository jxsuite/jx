/**
 * The Bun plugin that makes a `.jxn` file importable (spec.md §23.2), under the name a project that
 * has the compiler installed writes in `bunfig.toml`:
 *
 *     [test];
 *     preload = ["@jxsuite/compiler/bun-plugin"];
 *
 * Importing this file registers it. It is `@jxsuite/schema/bun-plugin`, which says what each form
 * of import means.
 *
 * @docs framework/concepts/functions
 */

export {
  documentModuleText,
  documentScriptsPlugin,
  importedDocument,
} from "@jxsuite/schema/bun-plugin";
