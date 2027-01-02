/**
 * Saying what a package update did to the project's own files.
 *
 * An installed extension can name paths it has moved, and the host rewrites the project's
 * references to them (specs/extensions.md §4.1). That edits documents the author did not open, so
 * it is always said, and a document that could not be repaired is named, because the next build
 * fails on it.
 *
 * @docs studio/projects/dependencies
 */
import { notify } from "../services/notify";
import type { PackageOpResult } from "../types";

/** Report a finished package operation's migration; silent when it touched nothing. */
export function noteMigration(result: PackageOpResult): void {
  const { migrated } = result;
  if (!migrated) {
    return;
  }
  const { files, problems, references } = migrated;
  if (files.length > 0) {
    notify.success(
      `Updated ${references} extension path${references === 1 ? "" : "s"} in ` +
        `${files.length} file${files.length === 1 ? "" : "s"}.`,
    );
  }
  for (const { error, path } of problems) {
    notify.warn(
      path === ""
        ? `Could not update the project's extension paths: ${error}`
        : `${path} still names an old extension path: ${error}`,
    );
  }
}
