/**
 * The open tabs a delete takes with it. A tab over a deleted file has nowhere to save to, so its
 * unsaved edits are lost with the file: the confirmation says so first, and the tab closes after.
 */
import { closeTab, workspace } from "../workspace/workspace";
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

/** What a delete of `paths` loses from the open tabs, as a sentence, or `""` for nothing. */
export function unsavedLostLine(paths: readonly string[]): string {
  const unsaved = paths
    .flatMap((path) => tabsUnder(path))
    .filter(([, tab]) => tab.doc.dirty || imageEditorDirty(tab) || tabBufferUnsaved(tab));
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
