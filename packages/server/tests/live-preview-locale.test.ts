/**
 * A `{locale}` content collection in the live preview, which composes routes at its origin root.
 *
 * The runtime's resolve proxy posts `$base` as that root, whose path names no language, so the
 * resolver could not scope a collection on `/es/videos` and listed every translation where the
 * build lists only Spanish (site-architecture.md §13.3). The page now tells the runtime its route's
 * locale, which the proxy posts as `$locale` (server.md §3.2). This drives the real origin: the
 * page served, then the exact body the runtime would post from it.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import { installWorkspaceExtension } from "@jxsuite/test-support/install-extension";
import { startLivePreview, stopLivePreviews } from "../src/live-preview.ts";

let root = "";

function write(path: string, contents: string) {
  const full = join(root, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, contents, "utf8");
}

const COLLECTION: JsonObject = {
  $prototype: "ContentCollection",
  $src: "@jxsuite/parser/ContentCollection.class.json",
  contentType: "videos",
  sort: { field: "title" },
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "jx-live-preview-locale-"));
  installWorkspaceExtension(root, "@jxsuite/parser");
  write(
    "project.json",
    JSON.stringify({
      content: { videos: { format: "Markdown", source: "./content/videos/{locale}/" } },
      extensions: ["@jxsuite/parser"],
      i18n: { defaultLocale: "en", locales: ["en", "es"], routing: "prefix-except-default" },
      imports: { Markdown: "@jxsuite/parser/Markdown.class.json" },
      name: "Listing",
    }),
  );
  const listing = JSON.stringify({ state: { videos: COLLECTION }, tagName: "main" });
  write("pages/videos.json", listing);
  write("pages/es/videos.json", listing);
  // `intro` exists in both languages; `solo` only in English.
  write("content/videos/en/intro.md", "---\ntitle: Intro\n---\nEnglish.\n");
  write("content/videos/es/intro.md", "---\ntitle: Introduccion\n---\nEspanol.\n");
  write("content/videos/en/solo.md", "---\ntitle: Solo\n---\nEnglish only.\n");
});

afterAll(() => {
  stopLivePreviews();
  rmSync(root, { force: true, recursive: true });
});

/** What the page at `route` sets before its render: the resolve token, and the route's locale. */
async function served(origin: string, route: string) {
  const response = await fetch(`${origin}${route}`);
  const html = await response.text();
  return {
    locale: /setResolveLocale\("([^"]+)"\)/.exec(html)?.[1],
    token: /setResolveToken\("([^"]+)"\)/.exec(html)![1]!,
  };
}

/** The titles the collection lists, posted as the runtime's proxy posts it from `route`. */
async function listed(route: string): Promise<JsonValue[]> {
  const { origin } = await startLivePreview(root);
  const { locale, token } = await served(origin, route);
  const body: JsonObject = { $base: `${origin}/`, ...COLLECTION };
  if (locale !== undefined) {
    body.$locale = locale;
  }
  const response = await fetch(`${origin}/__jx_resolve__?token=${token}`, {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", Origin: origin },
    method: "POST",
  });
  expect(response.status).toBe(200);
  /* SAFETY: the resolver answers the resolved value as JSON. */
  const entries = (await response.json()) as JsonValue;
  expect(Array.isArray(entries)).toBe(true);
  /* SAFETY: checked an array just above; a collection answers entries with frontmatter `data`. */
  return (entries as JsonValue[]).map((entry) =>
    isJsonObject(entry) && isJsonObject(entry.data) ? (entry.data.title ?? null) : null,
  );
}

describe("a {locale} collection in the live preview", () => {
  test("a localized route tells the runtime its locale", async () => {
    const { origin } = await startLivePreview(root);
    const spanish = await served(origin, "/es/videos");
    const english = await served(origin, "/videos");
    expect(spanish.locale).toBe("es");
    expect(english.locale).toBe("en");
  });

  test("lists only the Spanish entries on /es/videos", async () => {
    expect(await listed("/es/videos")).toEqual(["Introduccion"]);
  });

  test("lists only the default language on the unprefixed route", async () => {
    expect(await listed("/videos")).toEqual(["Intro", "Solo"]);
  });
});
