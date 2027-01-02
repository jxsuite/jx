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
import { embedXmp } from "@jxsuite/site/xmp-containers";
import { writeMediaRecord } from "@jxsuite/site/xmp-packet";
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
  return html.match(/<picture[^>]*>[\s\S]*?<\/picture>/g) ?? [];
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

// ── A styled image: its rules must select the <img>, slotted or not ──────────────────────────

/** The opening tag of the `<img>` with this alt text. */
function imgTag(html: string, alt: string): string {
  return (html.match(/<img\b[^>]*>/g) ?? []).find((tag) => tag.includes(`alt="${alt}"`)) ?? "";
}

/** The generated style handle in a tag's `class`. */
function handleOf(tag: string): string {
  return /class="(?:[^"]* )?(jxs?-\d+)"/.exec(tag)?.[1] ?? "";
}

/** Every rule keyed on the handle of the image with this alt text, the handle's name taken out. */
function rulesOf(page: string, alt: string): string[] {
  const handle = handleOf(imgTag(page, alt));
  return page
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => new RegExp(`\\.${handle}(?!\\d)`).test(line))
    .map((line) => line.replaceAll(`.${handle}`, ".H"));
}

describe("buildSite — the styles of an image inside a component instance", () => {
  const TMP = resolve(import.meta.dir, "__test-site-image-slotted-style__");
  const styled = (alt: string, className: string) => ({
    attributes: { alt, src: "/images/focused.jpg" },
    className,
    id: `${className}-id`,
    style: {
      ":hover": { opacity: "0.9" },
      "@media (min-width: 900px)": { maxWidth: "600px" },
      height: "auto",
      maxWidth: "440px",
      objectFit: "cover",
      width: "100%",
    },
    tagName: "img",
  });
  const plain = (alt: string) => ({
    attributes: { alt, src: "/images/focused.jpg" },
    tagName: "img",
  });
  let errors: string[] = [];
  let html = "";

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    Object.assign(fakeSource, { format: "jpeg", height: 1824, width: 3840 });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "image-slotted-style" });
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
            // One child of the instance itself, one deeper, one inside a nested instance.
            styled("slotted", "slotted"),
            { children: [plain("slotted plain")], tagName: "div" },
            { children: [styled("nested", "nested")], tagName: "photo-card" },
          ],
          tagName: "photo-card",
        },
        styled("control", "control"),
        plain("control plain"),
      ],
      tagName: "div",
      title: "image-slotted-style",
    });
    mkdirSync(resolve(TMP, "public/images"), { recursive: true });
    writeFileSync(
      resolve(TMP, "public/images/focused.jpg"),
      embedXmp(
        Uint8Array.of(0xff, 0xd8, 0xff, 0xd9),
        "jpeg",
        writeMediaRecord(null, { alt: "", focus: { x: 0.25, y: 0.8 }, tags: [] }),
      ),
    );
    ({ errors } = await buildSite(TMP, { verbose: false }));
    html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds every image into a <picture> that draws no box and carries nothing else", () => {
    const sources = html.match(/<source\b[^>]*>/g) ?? [];
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.filter((tag) => !/ hidden[ >=]/.test(tag))).toEqual([]);
    expect(errors).toEqual([]);
    const tags = [...(html.match(/<picture\b[^>]*>/g) ?? [])];
    expect(tags).toEqual(Array.from({ length: 5 }, () => `<picture style="display: contents">`));
  });

  it.each(["control", "slotted", "nested"])(
    "the %s image's own <img> carries its handle, class and id",
    (name) => {
      const tag = imgTag(html, name);
      expect(handleOf(tag)).not.toBe("");
      expect(tag).toMatch(new RegExp(`class="(?:[^"]* )?${name}[ "]`));
      expect(tag).toContain(`id="${name}-id"`);
    },
  );

  it.each(["slotted", "nested"])("the %s image is styled by the control's rules", (name) => {
    const control = rulesOf(html, "control");
    const sheet = control.join("\n");
    expect(sheet).toContain("max-width: 440px");
    expect(sheet).toContain("object-position: 25% 80%");
    expect(sheet).toContain(".H:hover");
    expect(sheet).toContain("(min-width: 900px)");
    expect(rulesOf(html, name)).toEqual(control);
  });

  it("an image with no style of its own still gets its file's focal point", () => {
    const control = rulesOf(html, "control plain");
    expect(control).toEqual([".H { object-position: 25% 80% }"]);
    expect(rulesOf(html, "slotted plain")).toEqual(control);
  });
});
