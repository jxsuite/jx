/**
 * Choosing another picture for an entry's field, from a press on it in the canvas (studio.md
 * §22.5).
 */
import { openMediaPickDialog } from "../media/media-library";
import { commitEntryFields } from "./entry-fields";
import type { Tab } from "../tabs/tab";

/**
 * Open the media picker for one picture field of the entry in `tab`, and write what is chosen as
 * the Entry tab would.
 */
export function pickEntryImage(tab: Tab, field: string): void {
  openMediaPickDialog({
    images: true,
    onPick: (ref) => {
      commitEntryFields(tab, { [field]: ref });
    },
  });
}
