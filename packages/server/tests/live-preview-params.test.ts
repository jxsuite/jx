/**
 * A dynamic route's build-time content entry in the live preview.
 *
 * The runtime used to resolve each such entry through `/__jx_resolve__`, which posts the entry with
 * no page around it: its class saw an empty route, so a `ContentEntry` whose `id` is
 * `#/$params/slug` read no slug and resolved to `null`, and the page rendered without its entry.
 * The origin now resolves a page's build-time entries before shelling it, with the route the page
 * was composed for, as a build does.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installWorkspaceExtension } from "@jxsuite/test-support/install-extension";
import { startLivePreview, stopLivePreviews } from "../src/live-preview.ts";

let root = "";

function write(path: string, contents: string) {
  const full = join(root, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, contents, "utf8");
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "jx-live-preview-params-"));
  installWorkspaceExtension(root, "@jxsuite/parser");
  write(
    "project.json",
    JSON.stringify({
      content: { posts: { format: "Markdown", source: "./content/posts/" } },
      extensions: ["@jxsuite/parser"],
      imports: { Markdown: "@jxsuite/parser/Markdown.class.json" },
      name: "Posts",
    }),
  );
  write(
    "pages/posts/[slug].json",
    JSON.stringify({
      $paths: { contentType: "posts", field: "id", param: "slug" },
      state: {
        post: {
          $prototype: "ContentEntry",
          $src: "@jxsuite/parser/ContentEntry.class.json",
          contentType: "posts",
          id: { $ref: "#/$params/slug" },
          timing: "compiler",
        },
      },
      tagName: "main",
      textContent: "${state.post.data.title}",
    }),
  );
  /* The same entry naming its class only by `$prototype`, which the parser extension's manifest
     provides; one naming a class nobody provides; and two whose class cannot be read. */
  write(
    "pages/bare/[slug].json",
    JSON.stringify({
      $paths: { contentType: "posts", field: "id", param: "slug" },
      state: {
        post: {
          $prototype: "ContentEntry",
          contentType: "posts",
          id: { $ref: "#/$params/slug" },
          timing: "compiler",
        },
      },
      tagName: "main",
      textContent: "${state.post.data.title}",
    }),
  );
  write(
    "pages/unnamed.json",
    JSON.stringify({
      state: { widget: { $prototype: "NobodysWidget", timing: "compiler" } },
      tagName: "main",
    }),
  );
  write(
    "pages/missing.json",
    JSON.stringify({
      state: { widget: { $prototype: "Widget", $src: "./widget.class.json", timing: "compiler" } },
      tagName: "main",
    }),
  );
  write(
    "pages/outside.json",
    JSON.stringify({
      state: {
        widget: { $prototype: "Widget", $src: "../../outside.class.json", timing: "compiler" },
      },
      tagName: "main",
    }),
  );
  write("content/posts/first.md", "---\ntitle: First Post\n---\nOne.\n");
  write("content/posts/second.md", "---\ntitle: Second Post\n---\nTwo.\n");
});

afterAll(() => {
  stopLivePreviews();
  rmSync(root, { force: true, recursive: true });
});

/** The page the origin serves at `route`. */
async function page(route: string): Promise<{ status: number; html: string }> {
  const { origin } = await startLivePreview(root);
  const response = await fetch(`${origin}${route}`);
  return { html: await response.text(), status: response.status };
}

describe("a dynamic route's build-time entry in the live preview", () => {
  test("is the entry the route's parameter names, baked into the page", async () => {
    const { html, status } = await page("/posts/first/");
    expect(status).toBe(200);
    expect(html).toContain("First Post");
    expect(html).not.toContain("Second Post");
    // Baked: the page no longer asks the runtime to resolve it.
    expect(html).not.toContain("#/$params/slug");
  });

  test("names its class through the project's extensions when it has no $src", async () => {
    const { html, status } = await page("/bare/second/");
    expect(status).toBe(200);
    expect(html).toContain("Second Post");
    expect(html).not.toContain("First Post");
  });

  test("is left for the runtime when no class can be named for it", async () => {
    const { html, status } = await page("/unnamed");
    expect(status).toBe(200);
    expect(html).toContain("NobodysWidget");
  });

  test("names the entry on the page when its class cannot be read", async () => {
    const { html, status } = await page("/missing");
    expect(status).toBe(500);
    expect(html).toContain('State entry "widget" ($prototype "Widget")');
  });

  test("names the entry with the resolver's own words when it refuses the class", async () => {
    const { html, status } = await page("/outside");
    expect(status).toBe(500);
    expect(html).toContain("escapes the project root");
  });

  test("follows the parameter to another entry", async () => {
    const { html } = await page("/posts/second/");
    expect(html).toContain("Second Post");
    expect(html).not.toContain("First Post");
  });
});
