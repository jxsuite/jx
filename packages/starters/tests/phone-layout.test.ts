/**
 * What a starter needs on a phone: long words wrap in running text, and a hero picture is not held
 * back by lazy loading (site-architecture.md §9.2).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseNativeDocument, parseProject } from "@jxsuite/schema/jxn";
import { listStarters, SITES_DIR } from "../index";

const TEXT = "& :where(h1, h2, h3, h4, h5, h6, p, li, dd, blockquote, figcaption)";

const read = (path: string) => readFileSync(join(SITES_DIR, path), "utf8");

describe("long words wrap on a phone", () => {
  for (const { id } of listStarters()) {
    test(id, () => {
      const { style } = parseProject(read(`${id}/project.jxn`), `${id}/project.jxn`);
      expect(style).toHaveProperty("overflowWrap", "break-word");
      // Text only: on the root, `anywhere` would split the words of a narrow menu.
      expect(style).toHaveProperty([TEXT], { overflowWrap: "anywhere" });
    });
  }
});

describe("hero pictures load first", () => {
  const heroes = [
    "event/components/ev-hero.jxn",
    "fitness-studio/components/fs-hero.jxn",
    "nonprofit/components/np-hero.jxn",
    "saas/components/sa-hero.jxn",
    "shop/components/shp-hero.jxn",
  ];
  for (const path of heroes) {
    test(path, () => {
      const document = JSON.stringify(parseNativeDocument(read(path), path));
      expect(document).toContain('"fetchpriority":"high"');
    });
  }
});
