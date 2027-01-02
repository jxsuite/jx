/**
 * An entry that another entry names in a reference field: the delete and rename dialogs say so,
 * though the file usage query (which follows paths, not ids) finds nothing.
 */

import { installMockPlatform, mountOverlayLayers, pressDialog, resetStudioState } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import { confirmFileDelete, renamePromptMessage } from "../src/files/file-ops";
import { entryReferrers } from "../src/content/referrers";
import { initLayers } from "../src/ui/layers";
import { invalidateUsages } from "../src/services/references";
import type { ProjectConfig } from "@jxsuite/schema/types";

mountOverlayLayers(document.body);
initLayers();

const CONFIG = {
  content: {
    authors: { format: "json", schema: { properties: {} }, source: "./content/authors/" },
    people: { format: "json", schema: { properties: {} }, source: "./content/people/" },
    posts: {
      format: "json",
      schema: {
        properties: {
          author: { $ref: "#/content/authors" },
          editors: { items: { $ref: "#/content/authors" }, type: "array" },
          title: { type: "string" },
        },
        type: "object",
      },
      source: "./content/posts/",
    },
  },
};

const FILES = {
  "content/authors/ada.json": "{}",
  "content/authors/bo.json": "{}",
  "content/posts/broken.json": "{",
  "content/posts/first.json": JSON.stringify({ author: "ada" }),
  "content/posts/second.json": JSON.stringify({ editors: ["bo", "ada"] }),
  "content/posts/third.json": JSON.stringify({ title: "ada" }),
};

beforeEach(async () => {
  /* SAFETY: a partial project: the readers under test use the `content` section alone, which is
     the parser extension's and not part of the core config type. */
  resetStudioState({ projectConfig: CONFIG as ProjectConfig });
  installMockPlatform(
    {
      findReferences: async () => ({
        errors: [],
        files: [],
        filesReferencing: 0,
        path: "content/authors/ada.json",
        refsTotal: 0,
        tagName: null,
      }),
    },
    FILES,
  );
  invalidateUsages();
  document.querySelector("#layer-dialog")!.innerHTML = "";
});

const tick = async () => {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

describe("entries named in a reference field", () => {
  test("single and list references are both found", async () => {
    expect(await entryReferrers("content/authors/ada.json")).toEqual(["first", "second"]);
    expect(await entryReferrers("content/authors/bo.json")).toEqual(["second"]);
  });

  test("a file outside every referenced collection has none", async () => {
    expect(await entryReferrers("content/posts/first.json")).toEqual([]);
    expect(await entryReferrers("pages/index.json")).toEqual([]);
    expect(await entryReferrers("content/authors/notes.png")).toEqual([]);
  });

  test("the delete dialog names them instead of saying nothing refers to the entry", async () => {
    const pending = confirmFileDelete({ name: "ada.json", path: "content/authors/ada.json" });
    await tick();
    const text = document.querySelector("#layer-dialog")?.textContent ?? "";
    expect(text).toContain("2 entries name it in a reference field (first, second).");
    expect(text).toContain("will point at nothing");
    expect(text).not.toContain("Nothing else in this project refers to it");
    pressDialog("confirm");
    expect(await pending).toBe(true);
  });

  test("the rename prompt says the reference is not updated", async () => {
    const message = await renamePromptMessage("content/authors/bo.json");
    expect(message).toContain("1 entry names it in a reference field (second).");
    expect(message).toContain("is not updated");
  });
});
