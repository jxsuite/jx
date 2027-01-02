/**
 * Site-build-sized-images.test.ts — a built page keeps the `width` and `height` the image pass
 * writes from becoming an image's used height (site-architecture.md §9.2.2).
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { installFakeBinding } from "./_fake-binding";

// The suite runs without a built native addon, and the variant pass is what is under test.
installFakeBinding();

const { buildSite } = await import("../src/site/site-build");
const { _testResetNpmCacheBase, _testSetNpmCacheBase } = await import("../src/site/image-cache");

const RULE = "@layer jx-sized { :where(img[data-jx-sized]) { height: auto } }";

/** A 1x1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

describe("buildSite — images the build sized", () => {
  const roots: string[] = [];

  // Keep the variant cache inside each throwaway project, so no run reads another's variants.
  beforeAll(() => _testSetNpmCacheBase(null));

  afterAll(() => {
    _testResetNpmCacheBase();
    for (const root of roots) {
      rmSync(root, { force: true, recursive: true });
    }
  });

  async function build(name: string, optimize: boolean): Promise<string> {
    const root = resolve(import.meta.dir, name);
    roots.push(root);
    rmSync(root, { force: true, recursive: true });
    mkdirSync(resolve(root, "pages"), { recursive: true });
    mkdirSync(resolve(root, "public"), { recursive: true });
    writeFileSync(resolve(root, "public/dot.png"), PNG);
    writeFileSync(
      resolve(root, "project.json"),
      JSON.stringify({
        $head: [{ tagName: "style", textContent: "@layer base { img { height: 9px } }" }],
        build: { outDir: "./dist" },
        images: { optimize },
        name,
      }),
    );
    writeFileSync(
      resolve(root, "pages/index.json"),
      JSON.stringify({
        $layout: false,
        children: [{ attributes: { alt: "dot", src: "/dot.png" }, tagName: "img" }],
        tagName: "div",
      }),
    );
    const { errors } = await buildSite(root, { verbose: false });
    expect(errors).toEqual([]);
    return readFileSync(resolve(root, "dist/index.html"), "utf8");
  }

  it("marks them, and declares its rule before any layer the page's own CSS names", async () => {
    const html = await build("__test-site-sized-images__", true);
    expect(html).toMatch(/<img[^>]*height="600"[^>]*data-jx-sized/);
    expect(html).toContain(RULE);
    expect(html.indexOf(RULE)).toBeLessThan(html.indexOf("@layer base"));
  });

  it("leaves both out when the project turns the variant pass off", async () => {
    const html = await build("__test-site-unsized-images__", false);
    expect(html).not.toContain("data-jx-sized");
  });
});
