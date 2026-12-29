/**
 * Project-sections — generic section orchestration (specs/extensions.md §8, §9)
 *
 * Loads every extension-contributed project.json section through the owning class's `projectData`
 * capability and returns the results keyed by section key. Hosts thread the record through the
 * build (route expansion, prototype resolution) without knowing any section's shape.
 *
 * @docs extending/extensions/project-sections
 */

import { createNodeFormatIO } from "./format-host.ts";
import { loadAssetStores, storeOpener } from "./asset-stores.ts";
import type { LoadedStores } from "./asset-stores.ts";
import { projectEnv } from "./project-env.ts";
import type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import type { ProjectSectionData } from "@jxsuite/schema/format-registry";
import type { ProjectConfig } from "@jxsuite/schema/types";

/* One section's `projectData` result. The host never reads inside it: it hands it to classes as
   `_project[key]` and back to the owner's own `resolvePaths` as `data`, so the capability contract
   in @jxsuite/schema names it and this module re-exports that name for the hosts built on it. */
export type { ProjectSectionData } from "@jxsuite/schema/format-registry";
export { sectionOwnerActive } from "./section-active.ts";

/** Every loaded project section, keyed by its section key (`content`, `auth`, ...). */
export type ProjectSections = Record<string, ProjectSectionData>;

/** What a host asks of the section owners. */
export interface LoadSectionsOptions {
  /** The host serves one page at a time, so an owner may load on demand (specs/extensions.md §8). */
  lazy?: boolean;
  /**
   * The host shows authors their work, so entries a project's `hold` rules match are kept, labelled
   * (site-architecture.md §7.6). Left off, they are left out.
   */
  includeHeld?: boolean;
  /** A remote source that cannot be read answers its last good copy instead of failing the load. */
  keepLast?: boolean;
  /**
   * The project's external stores, for a host that has opened them. Left out, they are opened when
   * a section first asks for one.
   */
  stores?: LoadedStores;
}

/**
 * Load all extension-contributed project sections.
 *
 * A section is loaded only when its key is present in the project config: `projectData` on an
 * absent section would only manufacture empty data (the parser's returns an empty Map), so skipping
 * keeps `_project` free of keys the author never declared — and is the cheaper rule. Loading is not
 * gated by {@link sectionOwnerActive} (specs/extensions.md §8.4): it contributes no file, route or
 * head entry, and the owner's `resolvePaths` reads the loaded value unguarded, so an empty section
 * must still load.
 *
 * @param {string} projectRoot - Absolute path to the project root
 * @param {ProjectConfig | undefined} projectConfig - Already-loaded project config
 * @param {ExtensionRegistry} registry - The project's extension registry
 * @param {LoadSectionsOptions} [options] - What the host asks of the owners
 * @returns {Promise<ProjectSections>} Section key → projectData result
 */
export async function loadProjectSections(
  projectRoot: string,
  projectConfig: ProjectConfig | undefined,
  registry: ExtensionRegistry,
  options: LoadSectionsOptions = {},
): Promise<ProjectSections> {
  const sections: ProjectSections = {};
  const io = createNodeFormatIO(projectRoot);
  const env = projectEnv(projectRoot);
  const openStore = storeOpener(
    async () =>
      options.stores ?? (await loadAssetStores(registry, projectConfig ?? {}, projectRoot)),
  );
  for (const entry of registry.projectContributions()) {
    const key = entry.project?.key;
    if (!key || !entry.capabilities.projectData) {
      continue;
    }
    if (!projectConfig || !(key in projectConfig)) {
      continue;
    }
    sections[key] = await entry.call("projectData", projectConfig[key], {
      env,
      io,
      openStore,
      projectConfig,
      registry,
      root: projectRoot,
      ...(options.lazy === true && { lazy: true }),
      ...(options.includeHeld === true && { includeHeld: true }),
      ...(options.keepLast === true && { keepLast: true }),
    });
  }
  return sections;
}
