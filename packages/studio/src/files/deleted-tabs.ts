/**
 * The open tabs a delete takes with it. A tab over a deleted file has nowhere to save to, so its
 * unsaved edits are lost with the file: the confirmation says so first, and the tab closes after.
 */
import { toRaw } from "../reactivity";
import { closeTab, workspace } from "../workspace/workspace";
import { getPlatform } from "../platform";
import { notify } from "../services/notify";
import { flushPendingEdits } from "../ui/pending-edits";
import { conflictProblemKey } from "../project-state/buffer";
import { moveRecentFiles } from "../recent-projects";
import { projectState } from "../store";
import { imageEditorDirty } from "../media/image-editor";
import { tabBufferUnsaved } from "../services/monaco-buffer";
import type { Tab } from "../tabs/tab";

const slashed = (path: string) => path.replaceAll("\\", "/");

/** Every tab on `path`, or on a file inside it when `path` is a folder. */
function tabsUnder(path: string): [string, Tab][] {
  const gone = slashed(path);
  return [...workspace.tabs].filter(([, tab]) => {
    const held = tab.documentPath === null ? null : slashed(tab.documentPath);
    return held !== null && (held === gone || held.startsWith(`${gone}/`));
  });
}

const holdsUnsaved = (tab: Tab) => tab.doc.dirty || imageEditorDirty(tab) || tabBufferUnsaved(tab);

/**
 * Whether the project's listings say nothing is at `path`. A listing that fails says nothing, so
 * the answer is then `false`: a file that only could not be read keeps its tab. Listings leave dot
 * entries out, so a dot path is never answered as gone.
 */
export async function fileIsGone(path: string): Promise<boolean> {
  const platform = getPlatform();
  const segments = slashed(path).split("/");
  if (segments.some((name) => name.startsWith("."))) {
    return false;
  }
  let dir = ".";
  try {
    for (const name of segments) {
      const entries = await platform.listDirectory(dir);
      if (!entries.some((entry) => entry.name === name)) {
        return true;
      }
      dir = dir === "." ? name : `${dir}/${name}`;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Close a tab whose file another writer took away (a branch without it, another program) and say
 * so. A tab with unsaved work stays, since that is the only copy left, unless the author said to
 * `discard` it.
 *
 * @docs studio/publish/source-control
 */
export function closeTabOfRemovedFile(
  tab: Tab,
  path: string,
  { discard = false }: { discard?: boolean } = {},
): void {
  // Typing still inside its pause is unsaved work too.
  flushPendingEdits();
  // A caller may hold the raw tab the workspace hands out through a reactive proxy.
  const entry = [...workspace.tabs].find(([, open]) => toRaw(open) === toRaw(tab));
  if (!entry || tab.documentPath !== path) {
    return;
  }
  if (!discard && holdsUnsaved(tab)) {
    // The key of the conflict notice, which this says again where there is none to raise.
    notify.warn(
      `${path.split("/").pop()} was removed from disk while it had unsaved edits. Saving writes it again.`,
      { key: conflictProblemKey(path), path, source: "Save", tier: "problem" },
    );
    return;
  }
  closeTab(entry[0]);
  // The message alone: a toast draws no detail line.
  notify.info(
    `Closed ${path}: the file is no longer there. It was deleted, or this branch does not have it.`,
    { key: `removed:${path}`, source: "Files" },
  );
}

/** What a delete of `paths` loses from the open tabs, as a sentence, or `""` for nothing. */
export function unsavedLostLine(paths: readonly string[]): string {
  const unsaved = paths.flatMap((path) => tabsUnder(path)).filter(([, tab]) => holdsUnsaved(tab));
  if (unsaved.length === 0) {
    return "";
  }
  return unsaved.length === 1
    ? "It is open with unsaved changes, which will be lost too."
    : `${unsaved.length} open documents have unsaved changes, which will be lost too.`;
}

/** Close the tabs over a file or folder that has been deleted, and forget it as a recent file. */
export function closeDeletedTabs(path: string): void {
  if (projectState) {
    moveRecentFiles(projectState.projectRoot, slashed(path), null);
  }
  for (const [id] of tabsUnder(path)) {
    closeTab(id);
  }
}
