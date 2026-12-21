/**
 * Dev-vars — `<project>/.dev.vars` parsing (wrangler convention, specs/extensions.md §13).
 *
 * Secret VALUES never enter project.json; locally they live in the git-ignored .dev.vars file and
 * the dev server merges them over process.env when constructing the `env` it hands project code:
 * the extension mounts' and the server-function proxy's (`projectDevEnv`). The format is
 * dotenv-shaped: KEY=VALUE lines, `#` comments, optional single/double quotes. The compiler CLI
 * keeps its own tiny copy (db-push.ts) — the compiler cannot depend on this package.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readProjectFile } from "@jxsuite/schema/project-file/node";

/**
 * The `env` project code receives on a development host: the process environment with the project's
 * `.dev.vars` merged over it, and `JX_PROJECT_ROOT` always present.
 */
export interface ProjectDevEnv {
  [name: string]: string | undefined;
  JX_PROJECT_ROOT: string;
}

/**
 * Parse .dev.vars text into a name → value record.
 *
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseDevVars(text: string): Record<string, string> {
  // A later line for the same name replaces the earlier value, as dotenv loaders do.
  const vars = new Map<string, string>();
  for (const rawLine of text.split("\n")) {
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

/**
 * Load `<projectRoot>/.dev.vars`, or an empty record when absent.
 *
 * @param {string} projectRoot
 * @returns {Record<string, string>}
 */
export function loadDevVars(projectRoot: string): Record<string, string> {
  const path = resolve(projectRoot, ".dev.vars");
  if (!existsSync(path)) {
    return {};
  }
  try {
    return parseDevVars(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

/**
 * The non-secret values a project file's `env` key declares (extensions.md §13.2), by name: what a
 * Cloudflare build writes as `vars`, so a development host reads the same. A secret has no value
 * there, and a project file that does not read declares none.
 *
 * @param {string} root - Absolute project root
 * @returns {Map<string, string>}
 */
export function projectEnvValues(root: string): Map<string, string> {
  const read = readProjectFile(root);
  const declared = read !== null && "config" in read ? (read.config.env ?? {}) : {};
  const values = new Map<string, string>();
  for (const [name, variable] of Object.entries(declared)) {
    if (variable.secret !== true && variable.value !== undefined) {
      values.set(name, variable.value);
    }
  }
  return values;
}

/**
 * The `env` a development host hands project code that runs server-side: `process.env`, then the
 * project file's non-secret `env` values, then the project's `.dev.vars`, each over the last, plus
 * `JX_PROJECT_ROOT`. `.dev.vars` comes last so an author can override a value on their own machine.
 * The extension mounts (server.md §3) and the server-function proxy (server.md §3.3) both build
 * theirs here, so a server function reads the same secrets a mount does.
 *
 * @param {string} root - Absolute project root
 * @returns {ProjectDevEnv}
 */
export function projectDevEnv(root: string): ProjectDevEnv {
  return {
    ...process.env,
    ...Object.fromEntries(projectEnvValues(root)),
    ...loadDevVars(root),
    JX_PROJECT_ROOT: root,
  };
}
