/**
 * The browser modules a live preview serves under `/__jx_live__/`: the runtime every page imports,
 * and the body eraser a page fetches when a function body is TypeScript.
 *
 * Neither is a file of this package. Each is a workspace package's source, bundled for the browser,
 * so wherever the server runs it has to find that source and bundle it, or find the bytes already
 * bundled. In a checkout and in an npm install the source resolves from this module, and that is
 * the whole story. A desktop backend is a single bundled `index.js` with no workspace around it:
 * the packages resolve from nowhere, both modules answered 500, and every page opened from the
 * desktop app was blank, because the page's own script imports the runtime and nothing else draws
 * it.
 *
 * So a host that bundles the server STAGES the two modules beside its bundle, in
 * {@link PREVIEW_BUNDLES_DIR}, built by {@link buildPreviewBundle} at the same time and from the
 * same source as the bundle itself, and {@link loadPreviewBundle} reads them from there first. The
 * directory is found with `import.meta.dirname`, which a bundler leaves as the bundle's own
 * directory (`@jxsuite/catalog` finds `catalog.json` the same way).
 *
 * @docs framework/build/dev-server
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { bundleToString } from "@jxsuite/compiler/bundler";

/** The directory, beside a bundled server, that holds the staged browser modules. */
export const PREVIEW_BUNDLES_DIR = "preview-bundles";

/** Each browser module: the file it is staged as, the package it is built from, and how. */
export const PREVIEW_BUNDLES = {
  eraser: { file: "eraser.js", minify: true, specifier: "@jxsuite/erase/browser" },
  runtime: {
    /* A package's own published bundle, preferred to building one when no staged copy exists. */
    built: "@jxsuite/runtime/dist/runtime.js",
    file: "runtime.js",
    minify: false,
    specifier: "@jxsuite/runtime",
  },
} as const;

/** The name of one of {@link PREVIEW_BUNDLES}. */
export type PreviewBundleName = keyof typeof PREVIEW_BUNDLES;

/** Where this module looks for staged bundles: {@link PREVIEW_BUNDLES_DIR} beside itself. */
const STAGED_DIR = join(import.meta.dirname, PREVIEW_BUNDLES_DIR);

/**
 * Bundle one browser module from its package's source.
 *
 * @param name - Which module.
 * @param from - Where its package resolves from; this module by default.
 */
export async function buildPreviewBundle(
  name: PreviewBundleName,
  from: string = import.meta.url,
): Promise<string> {
  const { minify, specifier } = PREVIEW_BUNDLES[name];
  return bundleToString(createRequire(from).resolve(specifier), { minify, target: "browser" });
}

/**
 * One browser module's bytes: the staged copy when a host staged one, then the package's own built
 * file where it publishes one, then a bundle built here from source.
 *
 * @param name - Which module.
 * @param stagedDir - Where staged copies live; {@link PREVIEW_BUNDLES_DIR} beside this module by
 *   default.
 * @param from - Where its package resolves from; this module by default.
 */
export async function loadPreviewBundle(
  name: PreviewBundleName,
  stagedDir: string = STAGED_DIR,
  from: string = import.meta.url,
): Promise<string> {
  const entry = PREVIEW_BUNDLES[name];
  const staged = join(stagedDir, entry.file);
  if (existsSync(staged)) {
    return readFile(staged, "utf8");
  }
  if ("built" in entry) {
    try {
      const built = createRequire(from).resolve(entry.built);
      if (existsSync(built)) {
        return await readFile(built, "utf8");
      }
    } catch {
      // No published dist on this install; fall through and build one.
    }
  }
  return buildPreviewBundle(name, from);
}
