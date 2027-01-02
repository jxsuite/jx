import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyRename, findReferences } from "../src/refactor/index.ts";
import { FormatRegistry } from "@jxsuite/schema/format-registry";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "jx-page-links-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

const nav = JSON.stringify({
  children: [{ attributes: { href: "/about/" }, tagName: "a" }],
  tagName: "site-nav",
});

describe("a page other documents link to", () => {
  test("counts those links before a delete, and rewrites them on a rename", async () => {
    const root = await project({
      "components/site-nav.json": nav,
      "pages/about.json": "{}",
    });
    const registry = new FormatRegistry([]);

    const before = await findReferences({ path: "pages/about.json", registry, root });
    expect(before.files.map((file) => file.path)).toEqual(["components/site-nav.json"]);

    await rename(join(root, "pages/about.json"), join(root, "pages/story.json"));
    const report = await applyRename({
      absFrom: join(root, "pages/about.json"),
      absTo: join(root, "pages/story.json"),
      registry,
      root,
    });
    expect(report.references.refsUpdated).toBe(1);
    expect(await Bun.file(join(root, "components/site-nav.json")).text()).toContain('"/story/"');
  });

  test("includes the link to a renamed folder's own address when it has an index", async () => {
    const root = await project({
      "components/site-nav.json": JSON.stringify({ attributes: { href: "/blog" }, tagName: "a" }),
      "pages/blog/index.json": "{}",
    });
    const registry = new FormatRegistry([]);

    await rename(join(root, "pages/blog"), join(root, "pages/news"));
    await applyRename({
      absFrom: join(root, "pages/blog"),
      absTo: join(root, "pages/news"),
      registry,
      root,
    });
    expect(await Bun.file(join(root, "components/site-nav.json")).text()).toContain('"/news"');
  });
});
