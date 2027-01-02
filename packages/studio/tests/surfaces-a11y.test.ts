/**
 * Every Studio surface document passes the spec.md §8.7–§8.8 lints: overlay, dialog and
 * accessibility. The same lints Studio files as Problems for an author's document, run over its own
 * chrome — studio.md §2 principle 4 made literal.
 */
import { describe, expect, test } from "bun:test";
import { findA11yDefects } from "@jxsuite/schema/a11y";
import { findDialogDefects } from "@jxsuite/schema/dialogs";
import { findPopoverDefects } from "@jxsuite/schema/overlays";
import { isNodeObject } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";
import { readDocument, surfaceFiles } from "./surface-files";

const documents = surfaceFiles();

describe("surface documents", () => {
  test("there are surfaces to judge", () => {
    expect(documents.length).toBeGreaterThan(0);
  });

  for (const name of documents) {
    test(`${name} passes the overlay, dialog and accessibility lints`, () => {
      /* SAFETY: a document read from its file is JSON by construction. */
      const doc = readDocument(name) as JsonValue;
      if (!isNodeObject(doc)) {
        throw new Error(`${name} is not an element document`);
      }
      expect(findPopoverDefects(doc)).toEqual([]);
      expect(findDialogDefects(doc)).toEqual([]);
      expect(findA11yDefects(doc)).toEqual([]);
    });
  }
});
