/**
 * A tab's document, as the bytes a file would hold.
 *
 * Its own module because four callers need it and one of them is `file-ops` itself: the save path
 * writes what this returns, the source view shows it, the collab layer publishes it, and the live
 * preview overlay sends it. Leaving it in `file-ops` meant the overlay had to import the module
 * that imports the overlay, and the collab layer had already worked around the same shape by
 * injecting the function at boot. One home resolves both.
 *
 * That every one of them goes through this function is the point rather than an accident: what a
 * reader sees in a preview, what a peer sees in a session and what lands on disk are the same
 * bytes, so they cannot drift.
 */

import { getGridController } from "../grid/grid-controller";
import {
  JXN_FORMAT_NAME,
  PROJECT_FORMAT_NAME,
  defaultContentFormat,
  formatByName,
  formatSerialize,
  loadFormats,
} from "../format/format-host";
import { serializeJson } from "@jxsuite/schema/json-layout";
import { restoreBareRepeaters } from "../tabs/bare-repeaters";
import type { Tab } from "../tabs/tab";

/**
 * Serialize the current document to its output format. Format tabs round-trip through the format
 * class's serialize capability; everything else is native JSON.
 *
 * @param {import("../tabs/tab.js").Tab} tab
 * @returns {Promise<string>}
 */
export async function serializeDocument(tab: Tab): Promise<string> {
  // A file that did not parse has only its text; its stand-in document must never reach the disk.
  if (tab.doc.unread !== null && tab.doc.source !== null) {
    return tab.doc.source;
  }
  // Grid tabs serialize through their source (pending edits included) — e.g. the Monaco source
  // View of a CSV grid tab shows the live file text.
  const grid = getGridController(tab);
  const gridText = grid?.serializeForSource();
  if (gridText) {
    return gridText;
  }
  /* A repeater the file wrote as a node's whole `children` is written that way again, in every
     format (`tabs/bare-repeaters.ts`), so the member form the editor works in never reaches the disk.
     Copy-on-write: the tab's document is left as it is. */
  const restored = restoreBareRepeaters(tab.doc.document, tab.doc.bareRepeaters ?? null);
  await loadFormats();
  const sourceFormat = formatByName(tab.doc.sourceFormat);
  if (sourceFormat?.name === PROJECT_FORMAT_NAME || sourceFormat?.name === JXN_FORMAT_NAME) {
    /* Jx Notation is the document itself, in either grammar: no frontmatter to fold in (the format
       opens whole), and no `children` a format document is given, which a `.jxn` file would then
       gain as `(array).children` on an element that had none, and a project file as a member. */
    return formatSerialize(sourceFormat.name, restored, {
      mode: "roundtrip",
      ...(tab.doc.source !== null && { source: tab.doc.source }),
    });
  }
  if (sourceFormat?.capabilities.serialize) {
    const fm = tab.doc.content.frontmatter;
    const fullDoc = { ...fm, ...restored, children: restored.children ?? [] };
    // The text the file was read as, so what the author did not edit keeps its own spelling.
    return formatSerialize(sourceFormat.name, fullDoc, {
      mode: "roundtrip",
      ...(tab.doc.source !== null && { source: tab.doc.source }),
    });
  }
  if (tab.doc.mode === "content") {
    const format = defaultContentFormat();
    if (format) {
      const fm = tab.doc.content.frontmatter;
      const hasFrontmatter = Object.keys(fm).length > 0;
      const fullDoc = { ...fm, ...restored };
      return formatSerialize(format.name, fullDoc, {
        frontmatter: hasFrontmatter,
        mode: "roundtrip",
      });
    }
  }
  /* Native JSON, in the layout the file was read in (`json-layout.ts`, issue 308).
     `tab.doc.layout` is what the read recorded — which objects the author kept on one line, where
     a blank line sits, which characters were escaped — and it is null for a document with no JSON
     source, where every object expands and every array is laid by fit: the formatter's own answer
     for stringified output. Either way the text ends with one newline, as every formatted file
     does. Restoring the bare repeaters is what keeps the layout's pointers, taken from the file's
     own text, lined up. */
  return serializeJson(restored, tab.doc.layout ?? null);
}
