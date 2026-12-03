/**
 * Discover the custom elements a project's installed dependencies declare.
 *
 * Reads the project's `package.json` dependencies, finds each one in a `node_modules` directory,
 * follows its `customElements` field to a Custom Elements Manifest and maps the manifest's elements
 * to registry entries (imports.md §2). The pure mapping is `npmComponentsFromManifest` in
 * `./component-meta`; this half is the filesystem walk, Node-only (static `node:fs`), so it lives
 * in its own subpath and the browser-safe extractor stays loadable by the studio and the cloud
 * adapter.
 *
 * Shared by the dev server and the desktop session so both list the same entries for the same
 * project. Nothing here throws on project content: whatever cannot be read contributes nothing.
 *
 * @license MIT
 * @docs studio/projects/dependencies
 * @docs extending/embedding/backend-protocol
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { npmComponentsFromManifest } from "./component-meta";
import type { NpmComponentMetaOut } from "./component-meta";
import { isJsonObject, isString } from "./guards";
import type { JsonValue } from "../types";

export interface NpmDiscoveryOptions {
  /**
   * Directories whose `node_modules` are searched for each dependency, in order, the first hit
   * winning. Defaults to the project directory. A host passes its own root after the project's to
   * reach a hoisted workspace install.
   */
  roots?: readonly string[];
}

/** Parse a JSON file, or `undefined` when it is missing or unparseable. */
async function readJson(path: string): Promise<JsonValue | undefined> {
  try {
    // SAFETY: JSON.parse without a reviver only ever produces JSON values.
    return JSON.parse(await readFile(path, "utf8")) as JsonValue;
  } catch {
    return undefined;
  }
}

/** The names of a `package.json` section, or none when it is not an object. */
function dependencyNames(pkg: JsonValue | undefined): string[] {
  if (!isJsonObject(pkg)) {
    return [];
  }
  const names: string[] = [];
  for (const key of ["dependencies", "devDependencies"]) {
    const section = pkg[key];
    if (isJsonObject(section)) {
      for (const name of Object.keys(section)) {
        if (!names.includes(name)) {
          names.push(name);
        }
      }
    }
  }
  return names;
}

/**
 * The npm custom elements of a project, in dependency key order, then module, then declaration.
 * `[]` when nothing is readable.
 */
export async function discoverNpmComponents(
  projectDir: string,
  options: NpmDiscoveryOptions = {},
): Promise<NpmComponentMetaOut[]> {
  const names = dependencyNames(await readJson(resolve(projectDir, "package.json")));
  const roots = [...new Set((options.roots ?? [projectDir]).map((r) => resolve(r)))];
  const out: NpmComponentMetaOut[] = [];
  for (const name of names) {
    const found = roots
      .map((r) => resolve(r, "node_modules", ...name.split("/"), "package.json"))
      .find((p) => existsSync(p));
    if (!found) {
      continue;
    }
    const depPkg = await readJson(found);
    if (!isJsonObject(depPkg) || !isString(depPkg.customElements)) {
      continue;
    }
    const manifest = await readJson(resolve(dirname(found), depPkg.customElements));
    out.push(...npmComponentsFromManifest(manifest, name));
  }
  return out;
}
