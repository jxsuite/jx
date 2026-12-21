/**
 * One deployable site root per locale, for `i18n.routing: "origin"` (site-architecture.md §13.8).
 *
 * The build writes an `origin`-routed site exactly as it writes a `prefix-always` one: each
 * locale's pages under `dist/<tag>/`, and everything the locales share — components, bundles,
 * optimized images, mounted content assets, the `public/` copy, `_redirects` — once, beside them.
 * That is already the right shape for every locale's own pages, because the prefix the route table
 * carries is the directory the page was written into. What it is not is deployable: `dist/es/`
 * holds the Spanish pages and none of the files they load.
 *
 * So the shared half is copied into every root and then removed from `dist/`, which is left holding
 * the roots and nothing else. Doing it once, at the end, is what keeps the rest of the build
 * ignorant of the mode: no emitter has to know that `/components/` will be served from N origins,
 * and an emitter added later is covered without being told.
 *
 * @docs framework/site/i18n
 * @docs framework/site/deployment
 */

import { cpSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ResolvedI18n } from "@jxsuite/schema/locale";

/** One locale's site root after the split. */
export interface LocaleRoot {
  /** Absolute path of the root: `dist/<tag>`, the tag lowercased as its directory is. */
  dir: string;
  /** Canonical BCP 47 tag. */
  locale: string;
  /** The origin the root is deployed at. */
  origin: string;
}

/**
 * Copy what the locales share into each locale's root, then take it out of `outDir`.
 *
 * **The shared copy replaces what a root already holds.** A build without `clean` starts from the
 * last one's roots, so a component, a bundle or a `public/` file left in `dist/es/` from then is
 * stale, and keeping it would ship last week's component to the Spanish origin while the English
 * one got today's. Where a shared file and a locale's page name the same path, the shared file wins
 * for the reason it wins in a single-root build, where the `public/` copy and the redirect pages
 * are written after the pages and over them: the build has already warned about the collision (a
 * redirect is checked against the published paths), and one rule for both builds is one fewer thing
 * a project can mean differently depending on how it is deployed.
 *
 * A locale with no pages still gets a root, holding the shared files: its origin is declared, so
 * something is deployed there, and a root that did not exist would fail the deploy with a far less
 * useful message than the empty sitemap this leaves.
 *
 * @param {string} outDir - The build's output directory
 * @param {ResolvedI18n} i18n - An `origin`-routed block, `origins` present
 * @returns {LocaleRoot[]} In declaration order, the default first
 */
export function splitLocaleRoots(outDir: string, i18n: ResolvedI18n): LocaleRoot[] {
  const origins = i18n.origins ?? {};
  const roots = i18n.locales.map((locale) => ({
    dir: join(outDir, locale.toLowerCase()),
    locale,
    origin: origins[locale] ?? "",
  }));
  const rootNames = new Set(i18n.locales.map((locale) => locale.toLowerCase()));
  const shared = readdirSync(outDir).filter((name) => !rootNames.has(name));
  for (const root of roots) {
    mkdirSync(root.dir, { recursive: true });
    for (const name of shared) {
      cpSync(join(outDir, name), join(root.dir, name), { force: true, recursive: true });
    }
  }
  for (const name of shared) {
    rmSync(join(outDir, name), { force: true, recursive: true });
  }
  return roots;
}
