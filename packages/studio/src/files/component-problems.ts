/**
 * Component files that do not read. A component scan leaves out a file it cannot parse, so the
 * component vanishes from the Components list and from every page that uses it. This says which
 * file, and why.
 *
 * @license MIT
 * @docs studio/interface/problems-and-progress
 */

import { parseJsonDocument } from "@jxsuite/schema/json-layout";
import { formatForPath, loadFormats } from "../format/format-host";
import { getPlatform } from "../platform";
import { clearProblems, notify } from "../services/notify";
import { errorMessage } from "@jxsuite/schema/parse";

/** The folder a project keeps its components in (`site-architecture.md` §2). */
const COMPONENTS_DIR = "components";

const KEY_PREFIX = "component:";

/** Every file below `dir`; none where there is no such folder. */
async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  let entries;
  try {
    entries = await getPlatform().listDirectory(dir);
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (entry.type === "directory") {
      found.push(...(await filesUnder(entry.path)));
    } else {
      found.push(entry.path);
    }
  }
  return found;
}

/** Why the file at `path` does not read, or `null` when it does or is not a document. */
async function parseFailure(path: string): Promise<string | null> {
  const isFormat = formatForPath(path)?.documentKinds.includes("component") ?? false;
  if (!isFormat && !path.endsWith(".json")) {
    return null;
  }
  let text: string;
  try {
    text = await getPlatform().readFile(path);
  } catch {
    return null;
  }
  // An empty file is one nobody has written yet, not a component that went missing.
  if (text.trim() === "") {
    return null;
  }
  try {
    if (isFormat) {
      const { parseSourceForPath } = await import("./file-ops");
      await parseSourceForPath(path, text);
    } else {
      parseJsonDocument(text, path);
    }
    return null;
  } catch (error) {
    return errorMessage(error);
  }
}

/**
 * File one Problem for each component file that does not read, and clear those that now do. Only
 * the files the scan answered nothing for are read, which in a healthy project is none.
 *
 * @param found - The paths the scan did answer for.
 * @param isCurrent - Whether the scan this follows is still the newest one.
 */
export async function reportUnreadComponents(
  found: ReadonlySet<string>,
  isCurrent: () => boolean,
): Promise<void> {
  const failures: [string, string][] = [];
  const paths = await filesUnder(COMPONENTS_DIR);
  await loadFormats();
  for (const path of paths) {
    if (!found.has(path)) {
      const reason = await parseFailure(path);
      if (reason !== null) {
        failures.push([path, reason]);
      }
    }
  }
  if (!isCurrent()) {
    return;
  }
  const failed = new Set(failures.map(([path]) => `${KEY_PREFIX}${path}`));
  clearProblems((record) => record.key?.startsWith(KEY_PREFIX) === true && !failed.has(record.key));
  for (const [path, reason] of failures) {
    notify.error(`Could not read ${path}, so its component is missing from the project.`, {
      detail: reason,
      key: `${KEY_PREFIX}${path}`,
      path,
      source: "Components",
    });
  }
}
