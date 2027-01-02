/**
 * Site-build-sized-images.test.ts — a built page keeps the `width` and `height` the image pass
 * writes from becoming an image's used height (site-architecture.md §9.2.2).
 */

import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSite } from "../src/site/site-build";

const RULE = ":where(img[data-jx-sized]) { height: auto }";

describe("buildSite — the rule for images the build sized", () => {
  const roots: string[] = [];

  afterAll(() => {
    for (const root of roots) {
      rmSync(root, { force: true, recursive: true });
    }
  });

  async function build(name: string, optimize: boolean): Promise<string> {
    const root = resolve(import.meta.dir, name);
    roots.push(root);
    rmSync(root, { force: true, recursive: true });
    mkdirSync(resolve(root, "pages"), { recursive: true });
    writeFileSync(
      resolve(root, "project.json"),
      JSON.stringify({ build: { outDir: "./dist" }, images: { optimize }, name }),
    );
    writeFileSync(
      resolve(root, "pages/index.json"),
      JSON.stringify({ $layout: false, children: ["hello"], tagName: "div" }),
    );
    const { errors } = await buildSite(root, { verbose: false });
    expect(errors).toEqual([]);
    return readFileSync(resolve(root, "dist/index.html"), "utf8");
  }

  it("is on every page while the variant pass writes sizes", async () => {
    expect(await build("__test-site-sized-images__", true)).toContain(RULE);
  });

  it("is left out when the project turns the variant pass off", async () => {
    expect(await build("__test-site-unsized-images__", false)).not.toContain(RULE);
  });
});
