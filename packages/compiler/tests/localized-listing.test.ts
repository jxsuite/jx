/**
 * A listing page over a `{locale}` content type, end to end through a real build.
 *
 * Route expansion and `ContentEntry` were scoped to the route's language, but a `ContentCollection`
 * was not: `/es/videos` listed every Spanish video beside its English original, and a paged list
 * counted pages over every translation (site-architecture.md §13.3). Only a build shows both,
 * because the route's locale reaches the class through the page being built.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSite } from "../src/site/site-build.ts";
import { installWorkspaceExtension } from "@jxsuite/test-support/install-extension";

let root = "";

function write(path: string, contents: string) {
  const full = join(root, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, contents, "utf8");
}

function page(path: string): string {
  return readFileSync(join(root, "dist", path, "index.html"), "utf8");
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "jx-localized-listing-"));
  installWorkspaceExtension(root, "@jxsuite/parser");
  write(
    "project.json",
    JSON.stringify({
      build: { outDir: "./dist" },
      content: { videos: { format: "Markdown", source: "./content/videos/{locale}/" } },
      extensions: ["@jxsuite/parser"],
      i18n: { defaultLocale: "en", locales: ["en", "es"], routing: "prefix-except-default" },
      imports: { Markdown: "@jxsuite/parser/Markdown.class.json" },
      name: "Listing",
      url: "https://listing.example",
    }),
  );
  const listing = JSON.stringify({
    children: [{ tagName: "p", textContent: "${state.videos.map((v) => v.data.title).join('|')}" }],
    state: {
      videos: {
        $prototype: "ContentCollection",
        $src: "@jxsuite/parser/ContentCollection.class.json",
        contentType: "videos",
        sort: { field: "title" },
      },
    },
    tagName: "main",
    title: "Videos",
  });
  write("pages/videos.json", listing);
  write("pages/es/videos.json", listing);
  write(
    "pages/es/archive/[page].json",
    JSON.stringify({
      $paths: { pageSize: 1, paginate: { $ref: "#/state/videos" } },
      children: [
        { tagName: "p", textContent: "${state.videos.map((v) => v.data.title).join('|')}" },
      ],
      state: {
        videos: {
          $prototype: "ContentCollection",
          $src: "@jxsuite/parser/ContentCollection.class.json",
          contentType: "videos",
          sort: { field: "title" },
        },
      },
      tagName: "main",
      title: "Archive",
    }),
  );

  // `intro` exists in both languages and shares its id; `solo` exists only in English.
  write("content/videos/en/intro.md", "---\ntitle: Intro\n---\nEnglish.\n");
  write("content/videos/es/intro.md", "---\ntitle: Introduccion\n---\nEspanol.\n");
  write("content/videos/en/solo.md", "---\ntitle: Solo\n---\nEnglish only.\n");

  await buildSite(root, { verbose: false });
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("a ContentCollection over a {locale} type", () => {
  it("lists only the Spanish entries on /es/videos", () => {
    expect(page("es/videos")).toContain("<p>Introduccion</p>");
  });

  it("lists only the default language on the unprefixed page", () => {
    expect(page("videos")).toContain("<p>Intro|Solo</p>");
  });

  // One Spanish video at one per page is one page: counting every translation would make three.
  it("pages over the scoped entries alone", () => {
    expect(page("es/archive/1")).toContain("<p>Introduccion</p>");
    expect(existsSync(join(root, "dist/es/archive/2/index.html"))).toBe(false);
  });
});
