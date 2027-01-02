/** A field renamed across Markdown entries keeps each key's place and comments. */

import { installMockPlatform, mountOverlayLayers, pressDialog, resetStudioState } from "./harness";
import { mockFormatAction, seedMarkdownFormat } from "./format-fixture";
import { expect, test } from "bun:test";
import { confirmFieldChange } from "../src/content/field-data";
import { commitRename } from "../src/files/files";
import { initLayers } from "../src/ui/layers";
import { openTab } from "../src/workspace/workspace";
import { registerCollabPath } from "../src/collab/collab-state";
import type { ProjectConfig } from "@jxsuite/schema/types";

mountOverlayLayers(document.body);
initLayers();

const CONFIG = {
  content: {
    posts: {
      format: "Markdown",
      schema: { properties: { tags: { type: "array" }, title: { type: "string" } } },
      source: "./content/posts/",
    },
  },
};

const tick = async () => {
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

test("renames the key where it stands, and rewrites what it cannot respell", async () => {
  /* SAFETY: a partial project: the readers under test use the `content` section alone. */
  resetStudioState({ projectConfig: CONFIG as ProjectConfig });
  const { platform } = installMockPlatform(
    { formatAction: mockFormatAction },
    {
      "content/posts/a.md": '---\ntitle: "One" # shown first\ntags: [x]\n---\n\nBody\n',
      // Flow style has no line of its own to respell, so the entry is serialized again.
      "content/posts/b.md": "---\n{ title: Two }\n---\n\nBody\n",
    },
  );
  seedMarkdownFormat();
  const pending = confirmFieldChange("posts", ["title"], "heading");
  await tick();
  pressDialog("confirm");
  expect(await pending).toBe(true);
  await tick();
  expect(await platform.readFile("content/posts/a.md")).toBe(
    '---\nheading: "One" # shown first\ntags: [x]\n---\n\nBody\n',
  );
  expect(await platform.readFile("content/posts/b.md")).toContain("heading: Two");
});

test("a rename goes ahead, and says so, when the entries cannot be checked", async () => {
  const posts = { format: "json", schema: {}, source: "./content/posts/" };
  Object.defineProperty(posts, "schema", {
    get: () => {
      throw new Error("boom");
    },
  });
  /* SAFETY: a collection whose schema cannot be read, so that finding who names an entry throws. */
  resetStudioState({ projectConfig: { content: { posts } } as ProjectConfig });
  const { platform } = installMockPlatform({}, { "content/posts/a.json": "{}" });
  await commitRename("content/posts/a.json", "content/posts/b.json");
  expect(await platform.readFile("content/posts/b.json")).toBe("{}");
});

test("an entry open with unsaved changes keeps its old key, and a clean one is reloaded", async () => {
  /* SAFETY: a partial project: the readers under test use the `content` section alone. */
  resetStudioState({ projectConfig: CONFIG as ProjectConfig });
  const { platform } = installMockPlatform(
    { formatAction: mockFormatAction },
    {
      "content/posts/clean.md": "---\ntitle: A\n---\n",
      "content/posts/dirty.md": "---\ntitle: B\n---\n",
    },
  );
  seedMarkdownFormat();
  for (const [name, dirty] of [
    ["clean", false],
    ["dirty", true],
  ] as const) {
    const path = `content/posts/${name}.md`;
    const tab = openTab({ document: { tagName: "div" }, documentPath: path, id: path });
    tab.doc.dirty = dirty;
  }
  const pending = confirmFieldChange("posts", ["title"], "heading");
  await tick();
  pressDialog("confirm");
  await pending;
  await tick();
  expect(await platform.readFile("content/posts/clean.md")).toContain("heading: A");
  expect(await platform.readFile("content/posts/dirty.md")).toContain("title: B");
});

test("an entry being co-edited keeps its old key", async () => {
  /* SAFETY: a partial project: the readers under test use the `content` section alone. */
  resetStudioState({ projectConfig: CONFIG as ProjectConfig });
  const { platform } = installMockPlatform(
    { formatAction: mockFormatAction },
    { "content/posts/shared.md": "---\ntitle: A\n---\n" },
  );
  seedMarkdownFormat();
  registerCollabPath("content/posts/shared.md");
  const pending = confirmFieldChange("posts", ["title"], "heading");
  await tick();
  pressDialog("confirm");
  await pending;
  await tick();
  expect(await platform.readFile("content/posts/shared.md")).toContain("title: A");
});
