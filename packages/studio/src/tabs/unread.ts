/**
 * A document file that does not parse still opens, as its text in Code view, so it can be repaired
 * there. Its tab holds an empty stand-in document and offers no other mode until the text reads.
 *
 * @license MIT
 * @docs studio/interface/problems-and-progress
 */

import { ensureCollab } from "../collab/collab-session";
import { openTab } from "../workspace/workspace";
import { formatForPath } from "../format/format-host";
import { clearProblems, notify } from "../services/notify";
import { inferModes, unreadProblemKey } from "./tab";
import { rebaseHistory } from "./transact";
import type { Tab } from "./tab";

/** Whether a file that fails to parse is still one to open, as text: a format's file, or `.json`. */
export function opensAsText(path: string): boolean {
  return Boolean(formatForPath(path)) || path.toLowerCase().endsWith(".json");
}

/** What opening a file that does not read needs to know. */
export interface UnreadFile {
  path: string;
  /** The file's bytes, which the Code view shows as they are. */
  text: string;
  /** Why the parser refused it. */
  reason: string;
  sourceFormat: string | null;
  paneId?: string | undefined;
  preview?: boolean | undefined;
  focus?: boolean | undefined;
}

/** Open the file's text in Code view and say why it is not a page. */
export function openUnreadDocument(file: UnreadFile): Tab {
  const { path, reason, text } = file;
  const tab = openTab({
    id: path,
    documentPath: path,
    document: { children: [], tagName: "div" },
    source: text,
    sourceFormat: file.sourceFormat,
    unread: reason,
    ...(file.paneId !== undefined && { paneId: file.paneId }),
    ...(file.preview === true && { preview: true }),
    ...(file.focus === false && { focus: false }),
  });
  notify.error(`${path} does not read, so it is open in Code view to be fixed.`, {
    detail: reason,
    key: unreadProblemKey(path),
    path,
    source: "Open File",
  });
  return tab;
}

/**
 * Run the edit that puts the parsed file into the tab. The tab stops being unread only if the edit
 * is taken, since nothing else may edit the stand-in.
 *
 * @returns Whether the edit was applied.
 */
export function repairUnread(tab: Tab, apply: () => boolean): boolean {
  const reason = tab.doc.unread;
  tab.doc.unread = null;
  if (!apply()) {
    tab.doc.unread = reason;
    return false;
  }
  if (reason !== null) {
    tab.doc.unread = reason;
    settleUnread(tab);
  }
  return true;
}

/** The file reads now: it is a document again, and the Problem that said otherwise is withdrawn. */
export function settleUnread(tab: Tab): void {
  if (tab.doc.unread === null) {
    return;
  }
  tab.doc.unread = null;
  tab.capabilities.modes = inferModes(tab.documentPath, tab.doc.sourceFormat);
  // Nothing to undo back to: the entries before this one hold the stand-in, not the file.
  rebaseHistory(tab);
  // The Problem was filed under the path the tab opened at, which a rename since has left behind.
  withdrawUnread(tab.id);
  withdrawUnread(tab.documentPath ?? tab.id);
  ensureCollab(tab);
}

/** Take the "does not read" Problem for `path` off the list. */
export function withdrawUnread(path: string): void {
  const key = unreadProblemKey(path);
  clearProblems((record) => record.key === key);
}
