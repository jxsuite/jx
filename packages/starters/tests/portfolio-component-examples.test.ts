/**
 * The Site panel draws a component's card with the first `examples` value of each state entry the
 * definition declares (`studio.md` §5.7, `browse/component-examples.ts`). A component whose content
 * comes only from props draws as an empty box without them, so the portfolio starter's components
 * that draw their text and images from props declare an example for each.
 */
import { parseNativeDocument } from "@jxsuite/schema/jxn";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isJsonObject } from "@jxsuite/schema/guards";
import { SITES_DIR } from "../index";

const COMPONENTS = join(SITES_DIR, "portfolio", "components");

/** The state entries each component draws its content from. */
const PROP_DRIVEN = {
  "pv-about-split.jxn": ["image"],
  "pv-category-pill.jxn": ["label"],
  "pv-feature.jxn": ["number", "title", "text"],
  "pv-hero.jxn": ["eyebrow", "heading", "subheading", "bg"],
  "pv-project-card.jxn": ["number", "title", "category", "year", "cover"],
  "pv-section-header.jxn": ["eyebrow", "heading", "subheading"],
};

describe("the portfolio starter's prop-driven components", () => {
  for (const [file, props] of Object.entries(PROP_DRIVEN)) {
    test(`${file} declares a first example for each prop that draws it`, () => {
      const path = join(COMPONENTS, file);
      const { state } = parseNativeDocument(readFileSync(path, "utf8"), path);
      for (const prop of props) {
        const entry = state?.[prop];
        const examples = isJsonObject(entry) && Array.isArray(entry.examples) ? entry.examples : [];
        expect(examples[0]).toEqual(expect.any(String));
        expect(examples[0]).not.toBe("");
      }
    });
  }
});
