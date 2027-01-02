/**
 * What a starter needs on a phone: long words wrap in running text, a hero picture is not held back
 * by lazy loading, and a picture drawn at another width than half the page says so
 * (site-architecture.md §9.2.2, §9.2.7).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseNativeDocument, parseProject } from "@jxsuite/schema/jxn";
import { listStarters, SITES_DIR } from "../index";

const TEXT = "& :where(h1, h2, h3, h4, h5, h6, p, li, dd, blockquote, figcaption)";

const read = (path: string) => readFileSync(join(SITES_DIR, path), "utf8");

/** Each `img` element of a document, as JSON text. */
function images(path: string): string[] {
  const found: string[] = [];
  const document = parseNativeDocument(read(path), path);
  JSON.parse(JSON.stringify(document), (_key, value) => {
    if (value?.tagName === "img") {
      found.push(JSON.stringify(value));
    }
    return value;
  });
  return found;
}

describe("long words wrap on a phone", () => {
  for (const { id } of listStarters()) {
    test(id, () => {
      const { style } = parseProject(read(`${id}/project.jxn`), `${id}/project.jxn`);
      expect(style).toHaveProperty("overflowWrap", "break-word");
      // Running text only: on the root, `anywhere` split the words of narrow menus.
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
      const first = images(path).filter((img) => img.includes('"fetchpriority":"high"'));
      expect(first).toHaveLength(1);
      expect(first[0]).not.toContain('"loading":"lazy"');
    });
  }

  test("course/pages/about.md", () => {
    expect(read("course/pages/about.md")).toContain('loading="eager" fetchpriority="high"');
  });
});

describe("a picture says how wide it is drawn", () => {
  test("the full-width fitness hero", () => {
    const [hero] = images("fitness-studio/components/fs-hero.jxn");
    expect(hero).toContain('"sizes":"100vw"');
  });

  test("the author avatar", () => {
    const [avatar] = images("blog/components/bl-author-bio.jxn");
    expect(avatar).toContain('"sizes":"84px"');
  });
});
