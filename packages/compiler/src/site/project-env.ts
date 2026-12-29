/**
 * Project-env — the environment a build resolves a project's credentials against
 * (specs/extensions.md §13).
 *
 * It is its own module because everything that dispatches a capability needs it, and `db-push.ts`,
 * where it began, imports those dispatchers.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The environment a connector, a section owner or a `$paths` source reads its credentials from: the
 * process environment under the project's `.dev.vars`, naming the project root.
 *
 * @param {string} projectRoot
 * @returns {Record<string, string | undefined>}
 */
export function projectEnv(projectRoot: string): NodeJS.ProcessEnv {
  return { ...process.env, ...readDevVars(projectRoot), JX_PROJECT_ROOT: projectRoot };
}

/**
 * Parse `<root>/.dev.vars` (wrangler convention): KEY=VALUE lines, `#` comments, optional
 * single/double quotes. Kept deliberately tiny; the dev server has its own copy in
 * `@jxsuite/server` (dev-vars.ts) — the compiler cannot depend on the server package.
 *
 * @param {string} projectRoot
 * @returns {Record<string, string>}
 */
export function readDevVars(projectRoot: string): Record<string, string> {
  const path = resolve(projectRoot, ".dev.vars");
  if (!existsSync(path)) {
    return {};
  }
  // A later line for the same key replaces an earlier one.
  const vars = new Map<string, string>();
  for (const rawLine of readFileSync(path, "utf8").split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key !== "") {
      vars.set(key, value);
    }
  }
  return Object.fromEntries(vars);
}
