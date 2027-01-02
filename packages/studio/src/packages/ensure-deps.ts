/// <reference lib="dom" />
/**
 * Ensure the active project's dependencies are installed before the editor loads. When the backend
 * reports node_modules is missing, install them behind a blocking progress modal so component and
 * format resolution see the real dependency tree. No-op on platforms without package support.
 *
 * It REPORTS whether an install actually ran, because "format resolution sees the real dependency
 * tree" was only half true: project activation fetches the format registry before calling this, and
 * `loadFormats` memoises its answer — so on a fresh clone the empty registry it got survived the
 * whole session, and the New File picker offered nothing but JSON in a project whose `project.json`
 * enables the markdown extension. The caller re-fetches on a true.
 */

import { errorMessage } from "@jxsuite/schema/parse";
import { getPlatform } from "../platform";
import { showProgressModal } from "../ui/progress-modal";
import { REINSTALL, clearPackageFailure, packageFailureKey } from "../services/package-problems";
import { shouldInstallAutomation } from "../services/automation";
import { noteMigration } from "./migration-note";

export async function ensureDependenciesInstalled(): Promise<boolean> {
  // Automation/screenshot runs open projects read-only to drive the canvas — they must never mutate
  // The project on disk (an install would litter node_modules and a lockfile into starter templates).
  if (shouldInstallAutomation(location.search)) {
    return false;
  }
  const platform = getPlatform();
  if (!platform.dependenciesNeedInstall || !platform.installDependencies) {
    return false;
  }
  let needs = false;
  try {
    needs = await platform.dependenciesNeedInstall();
  } catch {
    return false;
  }
  if (!needs) {
    return false;
  }
  return installDependencies("Installing dependencies");
}

/**
 * Install everything the project names, behind the progress modal. A failure is filed as a Problem
 * whose button runs it again (`packages.install`), and a later success takes that Problem off.
 *
 * @returns {Promise<boolean>} Whether the install succeeded.
 */
export async function installDependencies(title: string): Promise<boolean> {
  _installing ??= runInstall(title).finally(() => {
    _installing = null;
  });
  return _installing;
}

/** The install under way, which a second request waits for instead of starting another. */
let _installing: Promise<boolean> | null = null;

async function runInstall(title: string): Promise<boolean> {
  const platform = getPlatform();
  if (!platform.installDependencies) {
    return false;
  }
  const progress = showProgressModal({ status: "Installing dependencies…", title });
  let reason: string;
  try {
    const result = await platform.installDependencies();
    if (result.ok) {
      clearPackageFailure(REINSTALL);
      progress.done();
      noteMigration(result);
      return true;
    }
    reason = result.log ?? "";
  } catch (error) {
    reason = errorMessage(error);
  }
  const [first = "", ...rest] = reason.trim().split("\n");
  if (rest.length > 0) {
    progress.log(reason);
  }
  progress.fail(
    first === ""
      ? "Could not install the dependencies."
      : `Could not install the dependencies: ${first}`,
    packageFailureKey(REINSTALL),
    "packages.install",
  );
  return false;
}
