/**
 * Image-transform-slotted.test.ts — an image written inside a page-level component instance gets
 * the same optimisation as an image written on the page itself.
 *
 * The children of an expanded page-level instance are kept as `$slotted` (PR #830) and compiled by
 * the page's target, after the page's image pass has walked the document. The pass must visit them
 * as it visits `children`, or their `<img>` keeps its original file and loses its `<picture>`.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSite } from "../src/site/site-build";
import { fakeSource, installFakeBinding } from "./_fake-binding.ts";
import type { JsonValue } from "@jxsuite/schema/types";

installFakeBinding();

/** @param {string} root - @param {string} path @param {JsonValue} obj */
function writeJSON(root: string, path: string, obj: JsonValue) {
  const full = resolve(root, path);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, JSON.stringify(obj, null, 2), "utf8");
}

/** The built page, with the emitter's indentation and newlines collapsed out of its body. */
function builtPage(root: string, page = "index.html"): string {
  return readFileSync(resolve(root, "dist", page), "utf8").replaceAll(/\s*\n\s*/g, "");
}

/** Every `<picture>` in a built page, in document order. */
function picturesOf(html: string): string[] {
  return html.match(/<picture>[\s\S]*?<\/picture>/g) ?? [];
}

describe("buildSite — images inside a page-level component instance", () => {
  const TMP = resolve(import.meta.dir, "__test-site-image-slotted__");
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    Object.assign(fakeSource, { format: "png", height: 720, width: 1280 });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "image-slotted" });
    writeJSON(TMP, "components/photo-card.json", {
      children: [{ children: [{ tagName: "slot" }], tagName: "section" }],
      tagName: "photo-card",
    });
    writeJSON(TMP, "pages/index.json", {
      $elements: [{ $ref: "../components/photo-card.json" }],
      $layout: false,
      children: [
        {
          children: [
            {
              children: [
                {
                  attributes: { alt: "Slotted design", src: "/images/mode-design.png" },
                  tagName: "img",
                },
              ],
              tagName: "div",
            },
          ],
          tagName: "photo-card",
        },
        {
          attributes: { alt: "Page control", src: "/images/hero.png" },
          tagName: "img",
        },
      ],
      tagName: "div",
      title: "image-slotted",
    });
    mkdirSync(resolve(TMP, "public/images"), { recursive: true });
    writeFileSync(resolve(TMP, "public/images/mode-design.png"), "fake-png-data", "utf8");
    writeFileSync(resolve(TMP, "public/images/hero.png"), "fake-png-data", "utf8");
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds without error", () => {
    expect(errors).toEqual([]);
  });

  it("the image inside the instance is wrapped in a <picture> with a srcset", () => {
    const html = builtPage(TMP);
    const slotted = picturesOf(html).find((picture) => picture.includes('alt="Slotted design"'));
    expect(slotted).toBeDefined();
    expect(slotted).toContain("<source");
    expect(slotted).toContain('srcset="');
  });

  it("the page's own image is still wrapped in a <picture> with a srcset", () => {
    const html = builtPage(TMP);
    const control = picturesOf(html).find((picture) => picture.includes('alt="Page control"'));
    expect(control).toBeDefined();
    expect(control).toContain("<source");
    expect(control).toContain('srcset="');
  });
});
