/**
 * Environment — the variables a project's server code reads, and the Cloudflare configuration they
 * and its bindings become (extensions.md §13.2).
 *
 * Three sources say what a project needs: its own `env` key, and every active class that declares
 * an `env` role (what it reads) or a `bindings` role (what wrangler must provision for it): a
 * section owner, asked about its section, or a mount naming `stateClasses`, asked about its
 * entries. A connector's `bindings` are not read here: they need a provisioned database, so `jx db
 * push` writes them. With a Cloudflare adapter, `jx build` writes the non-secret values as `vars`
 * and the bindings into `wrangler.jsonc`, keeping everything else its author wrote there.
 *
 * @docs framework/site/environment
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  adapterNeedsWrangler,
  applyBindingFragments,
  applyWranglerVars,
} from "@jxsuite/create/scaffold";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import type {
  SectionContext,
  EnvironmentVariable,
  EnvRequirement,
  FormatEntry,
} from "@jxsuite/schema/format-registry";
import type { JsonObject, ProjectConfig } from "@jxsuite/schema/types";
import { projectFilePath } from "@jxsuite/schema/project-file/node";
import { readPageDocument } from "./pages-discovery.ts";
import { sectionOwnerActive } from "./project-sections.ts";
import { collectStateClassEntries, entriesFor, stateClassNames } from "./state-class-entries.ts";

/** What a Cloudflare build writes into `wrangler.jsonc`. */
export interface WranglerContributions {
  vars: Record<string, string>;
  fragments: JsonObject[];
}

/** What syncing `wrangler.jsonc` did. */
export interface WranglerSync {
  /** The file, when the project has one to write. */
  path: string | null;
  patched: boolean;
}

/** A name a variable may have: what a shell, wrangler and `.dev.vars` all accept. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** A class whose needs are the project's, with the value its role is asked about. */
interface RoleOwner {
  entry: FormatEntry;
  value: JsonObject;
}

/**
 * The classes that declare `role` and whose needs are the project's: an active section owner, asked
 * with its section's value, and a mount naming `stateClasses` (§11.2) that has entries, asked with
 * them, keyed as `options.entries` keys them. A class that is both is asked with its section. A
 * connector is left out, because its roles take a connection.
 */
async function roleOwners(
  root: string,
  config: ProjectConfig,
  registry: ExtensionRegistry,
  role: "bindings" | "env",
): Promise<RoleOwner[]> {
  const declaring = registry.classes.filter(
    (entry) => entry.capabilities[role] !== undefined && entry.connector === null,
  );
  const owners: RoleOwner[] = declaring.flatMap((entry) => {
    const key = entry.project?.key;
    const value: unknown = key === undefined ? undefined : config[key];
    return sectionOwnerActive(entry, config) && isJsonObject(value) ? [{ entry, value }] : [];
  });
  const asked = new Set(owners.map((owner) => owner.entry));
  const mounts = declaring.filter(
    (entry) => (entry.server?.stateClasses ?? []).length > 0 && !asked.has(entry),
  );
  if (mounts.length === 0) {
    return owners;
  }
  const entries = await collectStateClassEntries(
    root,
    config,
    basename(projectFilePath(root)),
    stateClassNames(mounts),
    (path) => readPageDocument(path),
  );
  for (const entry of mounts) {
    const own = entriesFor(entries, entry.server?.stateClasses ?? []);
    if (Object.keys(own).length > 0) {
      owners.push({ entry, value: own });
    }
  }
  return owners;
}

/**
 * The requirements a class answered, without the ones that are not one. The answer is extension
 * code's, so each item is checked before it is used: a hole, or a name no host accepts, names
 * nothing.
 */
function requirementsOf(answer: readonly EnvRequirement[] | null | undefined): EnvRequirement[] {
  const requirements: EnvRequirement[] = [];
  for (const item of Array.isArray(answer) ? answer : []) {
    if (!isJsonObject(item) || !isString(item.name) || !ENV_NAME.test(item.name)) {
      continue;
    }
    const requirement: EnvRequirement = { name: item.name, secret: item.secret === true };
    if (isString(item.description)) {
      requirement.description = item.description;
    }
    requirements.push(requirement);
  }
  return requirements;
}

/**
 * Every variable the project's server code needs, sorted by name.
 *
 * @param root - The project root.
 * @param config - The project configuration.
 * @param registry - Its extension registry.
 */
export async function collectEnvironment(
  root: string,
  config: ProjectConfig,
  registry: ExtensionRegistry,
): Promise<EnvironmentVariable[]> {
  const rows = new Map<string, EnvironmentVariable>();
  const rowFor = (name: string): EnvironmentVariable => {
    const row = rows.get(name) ?? { name, neededBy: [], secret: false };
    rows.set(name, row);
    return row;
  };
  for (const [name, declared] of Object.entries(config.env ?? {})) {
    if (!ENV_NAME.test(name)) {
      continue;
    }
    const row = rowFor(name);
    row.secret = declared.secret === true;
    row.neededBy.push("project");
    if (declared.description !== undefined) {
      row.description = declared.description;
    }
    if (!row.secret && declared.value !== undefined) {
      row.value = declared.value;
    }
  }
  const context: SectionContext = { projectConfig: config, root };
  for (const { entry, value } of await roleOwners(root, config, registry, "env")) {
    for (const requirement of requirementsOf(await entry.call("env", value, context))) {
      const row = rowFor(requirement.name);
      row.secret ||= requirement.secret === true;
      if (row.description === undefined && requirement.description !== undefined) {
        row.description = requirement.description;
      }
      row.neededBy.push(entry.name);
      if (row.secret) {
        delete row.value;
      }
    }
  }
  return [...rows.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

/**
 * What a Cloudflare build writes into `wrangler.jsonc`: the project's non-secret values, and the
 * bindings fragments its active section owners and state-entry mounts answer.
 *
 * @param root - The project root.
 * @param config - The project configuration.
 * @param registry - Its extension registry.
 */
export async function wranglerContributions(
  root: string,
  config: ProjectConfig,
  registry: ExtensionRegistry,
): Promise<WranglerContributions> {
  const vars: Record<string, string> = {};
  for (const [name, declared] of Object.entries(config.env ?? {})) {
    if (ENV_NAME.test(name) && declared.secret !== true && declared.value !== undefined) {
      vars[name] = declared.value;
    }
  }
  const context: SectionContext = { projectConfig: config, root };
  const fragments: JsonObject[] = [];
  for (const { entry, value } of await roleOwners(root, config, registry, "bindings")) {
    const fragment = await entry.call("bindings", value, context);
    if (isJsonObject(fragment)) {
      fragments.push(fragment);
    }
  }
  return { fragments, vars };
}

/**
 * Write the project's vars and bindings into its `wrangler.jsonc`, when it is built for Cloudflare
 * and has one. Only the keys that change are written, so a build that changes nothing writes
 * nothing.
 *
 * @param root - The project root.
 * @param config - The project configuration.
 * @param registry - Its extension registry.
 */
export async function syncWranglerConfig(
  root: string,
  config: ProjectConfig,
  registry: ExtensionRegistry,
): Promise<WranglerSync> {
  const path = resolve(root, "wrangler.jsonc");
  if (!adapterNeedsWrangler(config.build?.adapter) || !existsSync(path)) {
    return { patched: false, path: null };
  }
  const existing = readFileSync(path, "utf8");
  const { fragments, vars } = await wranglerContributions(root, config, registry);
  const { content: bound } = applyBindingFragments(existing, fragments);
  const { content } = applyWranglerVars(bound, vars);
  if (content === existing) {
    return { patched: false, path };
  }
  writeFileSync(path, content, "utf8");
  return { patched: true, path };
}
