/**
 * Building a site whose folders are symlinks into a template shared with other sites.
 *
 * The layout is a real one: `sites/en/{pages,public}` link to `template/{pages,public}`, so each
 * language site builds the same pages and assets. A build must see through every link: the linked
 * folders themselves, a linked folder nested inside them, and a linked file named by `copy`. What
 * lands in dist/ must be plain files, never links back into the build machine's tree.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSite } from "../src/site/site-build";

const page = (text: string) =>
  JSON.stringify({ children: [{ children: [text], tagName: "p" }], title: text });

describe("buildSite — folders linked into a shared template", () => {
  let repo = "";
  let site = "";

  beforeAll(async () => {
    repo = mkdtempSync(join(tmpdir(), "jx-shared-template-"));
    const template = join(repo, "template");
    site = join(repo, "sites", "en");

    mkdirSync(join(template, "pages"), { recursive: true });
    writeFileSync(join(template, "pages", "index.json"), page("Home"));
    mkdirSync(join(template, "stories", "first"), { recursive: true });
    writeFileSync(join(template, "stories", "first", "index.json"), page("First story"));
    // A link inside the linked pages folder: pages/stories → ../stories.
    symlinkSync("../stories", join(template, "pages", "stories"));
    mkdirSync(join(template, "public", "images"), { recursive: true });
    writeFileSync(join(template, "public", "robots.txt"), "User-agent: *\n");
    writeFileSync(join(template, "public", "images", "hero.svg"), "<svg/>");
    writeFileSync(join(template, "favicon.svg"), "<svg id=favicon/>");

    mkdirSync(site, { recursive: true });
    writeFileSync(
      join(site, "project.json"),
      JSON.stringify({
        build: { outDir: "./dist" },
        copy: { "favicon.svg": "favicon.svg" },
        name: "Shared Template",
      }),
    );
    symlinkSync("../../template/pages", join(site, "pages"));
    symlinkSync("../../template/public", join(site, "public"));
    // A linked file named by `copy`.
    symlinkSync("../../template/favicon.svg", join(site, "favicon.svg"));

    await buildSite(site, { verbose: false });
  });

  afterAll(() => {
    rmSync(repo, { force: true, recursive: true });
  });

  it("routes the pages of a linked pages/ folder, and of a folder linked inside it", () => {
    expect(existsSync(join(site, "dist", "index.html"))).toBe(true);
    expect(readFileSync(join(site, "dist", "stories", "first", "index.html"), "utf8")).toContain(
      "First story",
    );
  });

  it("copies a linked public/ folder as plain files", () => {
    const robots = join(site, "dist", "robots.txt");
    const hero = join(site, "dist", "images", "hero.svg");
    expect(readFileSync(robots, "utf8")).toContain("User-agent: *");
    expect(readFileSync(hero, "utf8")).toBe("<svg/>");
    expect(lstatSync(join(site, "dist", "images")).isSymbolicLink()).toBe(false);
    expect(lstatSync(hero).isSymbolicLink()).toBe(false);
  });

  it("copies a linked `copy` source as the file it points at", () => {
    const favicon = join(site, "dist", "favicon.svg");
    expect(lstatSync(favicon).isSymbolicLink()).toBe(false);
    expect(readFileSync(favicon, "utf8")).toBe("<svg id=favicon/>");
  });
});
