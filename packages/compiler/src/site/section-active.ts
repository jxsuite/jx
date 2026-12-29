/** Section-active: the one test of whether a section owner contributes (specs/extensions.md §8.4). */

import { isNonNullObject } from "@jxsuite/schema/guards";
import type { FormatEntry } from "@jxsuite/schema/format-registry";
import type { ProjectConfig } from "@jxsuite/schema/types";

/**
 * Whether a section owner contributes to the build or the dev server (specs/extensions.md §8.4).
 *
 * A class that owns no project section is always active. A section owner is inactive when its value
 * is absent, `null`, or an object or array with no own keys, and active for any other value. One
 * test decides `emit`, `assets`, `head`, server-mount activation and section-owner push steps in
 * every host. Section loading is deliberately not gated by it.
 *
 * @param {Pick<FormatEntry, "project">} entry - The class entry
 * @param {ProjectConfig | undefined} projectConfig - The project config
 * @returns {boolean} Whether the entry's contributions apply
 */
export function sectionOwnerActive(
  entry: Pick<FormatEntry, "project">,
  projectConfig: ProjectConfig | undefined,
): boolean {
  if (entry.project == null) {
    return true;
  }
  const value: unknown = projectConfig?.[entry.project.key];
  if (value === undefined || value === null) {
    return false;
  }
  return isNonNullObject(value) ? Object.keys(value).length > 0 : true;
}
