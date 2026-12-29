/**
 * Asset-stores — the external stores a project declares (specs/storage.md §5).
 *
 * The compiler and the dev server reach a store only through the `stores` capability of the class
 * that owns the section, so neither names the storage extension (specs/extensions.md §1).
 */

import type { AssetStore } from "@jxsuite/schema/asset-store";
import type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import type { StoresContext } from "@jxsuite/schema/format-registry";
import { errorMessage } from "@jxsuite/schema/parse";
import type { ProjectConfig } from "@jxsuite/schema/types";
import { projectEnv } from "./project-env.ts";
import { sectionOwnerActive } from "./section-active.ts";

/** The stores a project declares, and what is wrong with the definitions that gave none. */
export interface LoadedStores {
  stores: AssetStore[];
  errors: string[];
}

/**
 * Gather every store the project's extensions declare. Gated like `assets` (specs/extensions.md
 * §8.4). A definition the owner refuses is reported and contributes no store, so a reference into
 * it is then an unknown store rather than an empty one.
 *
 * No service is contacted here: an unreachable store is found by the first host that reads it.
 *
 * @param {ExtensionRegistry} registry - The project's extension registry
 * @param {ProjectConfig} projectConfig
 * @param {string} projectRoot - Absolute project root
 * @returns {Promise<LoadedStores>}
 */
export async function loadAssetStores(
  registry: ExtensionRegistry,
  projectConfig: ProjectConfig,
  projectRoot: string,
): Promise<LoadedStores> {
  const errors: string[] = [];
  const byName = new Map<string, AssetStore>();
  const owners = registry
    .storeProviders()
    .filter((entry) => sectionOwnerActive(entry, projectConfig));
  if (owners.length === 0) {
    return { errors, stores: [] };
  }

  /* Only the storage providers: importing a database connector to read a photo would load a driver
     this build may never use. */
  const connectors: Record<string, StoresContext["connectors"][string]> = {};
  for (const entry of registry.connectors()) {
    if (entry.connector?.kind === "storage") {
      connectors[entry.connector.provider] = await entry.implementationExport();
    }
  }

  const context = { connectors, env: projectEnv(projectRoot), projectConfig, root: projectRoot };
  for (const entry of owners) {
    const key = entry.project?.key;
    const sectionValue = key === undefined ? null : projectConfig[key];
    try {
      for (const store of (await entry.call("stores", sectionValue ?? null, context)) ?? []) {
        if (byName.has(store.name)) {
          errors.push(`Store conflict: "${store.name}" is declared by more than one section`);
          continue;
        }
        byName.set(store.name, store);
      }
    } catch (error) {
      errors.push(`Error in ${entry.name}.stores: ${errorMessage(error)}`);
    }
  }
  return { errors, stores: [...byName.values()] };
}

/**
 * Opens a store by name for a section that reads content from one (specs/extensions.md §8). The
 * stores are loaded once, by the first ask.
 *
 * @param {() => Promise<LoadedStores>} load
 * @returns {(name: string) => Promise<AssetStore>}
 */
export function storeOpener(load: () => Promise<LoadedStores>) {
  let loading: Promise<LoadedStores> | undefined;
  return async (name: string): Promise<AssetStore> => {
    loading ??= load();
    const { errors, stores } = await loading;
    const store = stores.find((each) => each.name === name);
    if (!store) {
      const refused = errors.length > 0 ? `: ${errors.join("; ")}` : "";
      throw new Error(`project.json declares no usable store named "${name}"${refused}`);
    }
    return store;
  };
}
