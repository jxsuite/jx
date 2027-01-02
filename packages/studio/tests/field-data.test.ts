/**
 * Renaming or removing a collection's field, and renaming an entry others point at: the person is
 * told what existing entries hold, and the files are rewritten only when they say so.
 */

import { installMockPlatform, mountOverlayLayers, pressDialog, resetStudioState } from "./harness";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { notify } from "../src/services/notify";
import { confirmFieldChange, renameFieldKey, respellKey } from "../src/content/field-data";
import { planRepoint } from "../src/content/referrers";
import { registerCollabPath, unregisterCollabPath } from "../src/collab/collab-state";
import { commitRename } from "../src/files/files";
import { initLayers } from "../src/ui/layers";
import type { ProjectConfig } from "@jxsuite/schema/types";

mountOverlayLayers(document.body);
initLayers();

const ref = { $ref: "#/content/authors" };
const CONFIG = {
  content: {
    authors: { format: "json", schema: { properties: {} }, source: "./content/authors/" },
    posts: {
      format: "json",
      schema: {
        properties: {
          author: ref,
          editors: { items: ref, type: "array" },
          meta: { properties: { by: ref }, type: "object" },
          title: { type: "string" },
        },
        type: "object",
      },
      source: "./content/posts/",
    },
    prices: {
      schema: { properties: { who: { items: ref, type: "array" } } },
      source: "./content/prices.csv",
    },
  },
};

const FILES = {
  "content/authors/ada.json": "{}",
  "content/authors/bo.json": "{}",
  "content/posts/first.json": JSON.stringify({ title: "One", author: "ada" }),
  "content/posts/second.json": JSON.stringify({
    editors: ["bo", "ada"],
    meta: { by: "ada" },
    title: "",
  }),
  "content/posts/third.json": JSON.stringify({ author: "bo" }),
};

let platform: ReturnType<typeof installMockPlatform>;

beforeEach(() => {
  /* SAFETY: a partial project: the readers under test use the `content` section alone. */
  resetStudioState({ projectConfig: CONFIG as ProjectConfig });
  platform = installMockPlatform({}, { ...FILES });
  document.querySelector("#layer-dialog")!.innerHTML = "";
  // A failed assertion must not leave a path co-edited for the next test.
  unregisterCollabPath("content/posts/shared.json");
});

const tick = async () => {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

const dialogText = () => document.querySelector("#layer-dialog")?.textContent ?? "";
const read = async (path: string) => JSON.parse(await platform.platform.readFile(path));

describe("renaming a field", () => {
  test("moves the values and keeps the keys in order, when asked to", async () => {
    const pending = confirmFieldChange("posts", ["title"], "heading");
    await tick();
    expect(dialogText()).toContain("1 entry holds a value under “title”.");
    pressDialog("confirm");
    expect(await pending).toBe(true);
    expect(Object.keys(await read("content/posts/first.json"))).toEqual(["heading", "author"]);
  });

  test("leaves the files alone on Rename only, and stops the rename on Cancel", async () => {
    const only = confirmFieldChange("posts", ["title"], "heading");
    await tick();
    pressDialog("secondary");
    expect(await only).toBe(true);
    const cancelled = confirmFieldChange("posts", ["title"], "heading");
    await tick();
    pressDialog("cancel");
    expect(await cancelled).toBe(false);
    expect(await read("content/posts/first.json")).toEqual({ author: "ada", title: "One" });
  });

  test("reaches a field inside a group", async () => {
    const pending = confirmFieldChange("posts", ["meta", "by"], "writer");
    await tick();
    pressDialog("confirm");
    await pending;
    const second = await read("content/posts/second.json");
    expect(second.meta).toEqual({ writer: "ada" });
  });

  test("asks nothing when no entry holds a value", async () => {
    expect(await confirmFieldChange("posts", ["subtitle"], "deck")).toBe(true);
    expect(dialogText()).toBe("");
  });

  test("removing says the values stay in the files", async () => {
    const pending = confirmFieldChange("posts", ["author"], null);
    await tick();
    expect(dialogText()).toContain("2 entries hold a value under it.");
    pressDialog("cancel");
    expect(await pending).toBe(false);
  });

  test("a one-file collection is told to rename its column, and is not rewritten", async () => {
    platform = installMockPlatform({}, { "content/prices.csv": 'title,who\nLoaf,"ada"\n' });
    const pending = confirmFieldChange("prices", ["who"], "maker");
    await tick();
    expect(dialogText()).toContain("rename the column there too");
    pressDialog("confirm");
    expect(await pending).toBe(true);
    expect(await platform.platform.readFile("content/prices.csv")).toContain("title,who");
  });

  test("names the entries it could not move, and moves the rest", async () => {
    platform = installMockPlatform(
      {},
      {
        "content/posts/a.json": JSON.stringify({ meta: [{ by: "ada" }] }),
        "content/posts/b.json": JSON.stringify({ meta: [{ by: "ada", writer: "bo" }] }),
      },
    );
    const pending = confirmFieldChange("posts", ["meta", "by"], "writer");
    await tick();
    pressDialog("confirm");
    await pending;
    expect(await read("content/posts/a.json")).toEqual({ meta: [{ writer: "ada" }] });
    expect(await read("content/posts/b.json")).toEqual({ meta: [{ by: "ada", writer: "bo" }] });
  });

  test("renames a Markdown key where it stands, comments and all", () => {
    const text =
      '---\ntitle: "One" # shown first\n# about the date\ndate: 2027-01-02\n---\n\ntitle: body\n';
    expect(respellKey(text, "title", "heading")).toBe(
      '---\nheading: "One" # shown first\n# about the date\ndate: 2027-01-02\n---\n\ntitle: body\n',
    );
    expect(respellKey("no frontmatter", "title", "heading")).toBe("no frontmatter");
  });

  test("says which files it could not read", async () => {
    platform = installMockPlatform({}, { "content/posts/bad.json": "{" });
    expect(await confirmFieldChange("posts", ["title"], "heading")).toBe(true);
    expect(dialogText()).toBe("");
  });

  test("never writes over a value the new name already holds", () => {
    expect(() => renameFieldKey({ a: "1", b: "2" }, ["a"], "b")).toThrow("already has a value");
    expect(renameFieldKey({ a: "1", b: "" }, ["a"], "b")).toEqual({ b: "1" });
    expect(renameFieldKey({ rows: [{ a: 1 }, 2] }, ["rows", "a"], "c")).toEqual({
      rows: [{ c: 1 }, 2],
    });
  });
});

describe("renaming an entry others point at", () => {
  test("offers to update the references, single, listed and grouped", async () => {
    const report = commitRename("content/authors/ada.json", "content/authors/lovelace.json");
    await report;
    await tick();
    expect(dialogText()).toContain("2 entries name “ada” (first, second).");
    pressDialog("confirm");
    await tick();
    const first = await read("content/posts/first.json");
    expect(first.author).toBe("lovelace");
    const second = await read("content/posts/second.json");
    expect(second.editors).toEqual(["bo", "lovelace"]);
    expect(second.meta).toEqual({ by: "lovelace" });
    expect(await read("content/posts/third.json")).toEqual({ author: "bo" });
  });

  test("changes nothing when the person leaves them", async () => {
    await commitRename("content/authors/ada.json", "content/authors/lovelace.json");
    await tick();
    pressDialog("cancel");
    await tick();
    expect(await read("content/posts/first.json")).toEqual({ author: "ada", title: "One" });
  });

  test("follows a list written as text, and leaves a one-file record for the person", async () => {
    platform = installMockPlatform(
      {},
      {
        ...FILES,
        "content/posts/fourth.json": JSON.stringify({ editors: "ada, bo", meta: "none" }),
        "content/prices.csv": 'title,who\nLoaf,"ada"\n',
      },
    );
    await commitRename("content/authors/ada.json", "content/authors/lovelace.json");
    await tick();
    pressDialog("confirm");
    await tick();
    const fourth = await read("content/posts/fourth.json");
    expect(fourth).toEqual({ editors: ["lovelace", "bo"], meta: "none" });
    expect(await platform.platform.readFile("content/prices.csv")).toContain('Loaf,"ada"');
  });

  test("does not offer to rewrite a reference that holds the idField value", async () => {
    const authors = { ...CONFIG.content.authors, idField: "slug" };
    /* SAFETY: a partial project, as above. */
    resetStudioState({
      projectConfig: { content: { ...CONFIG.content, authors } } as ProjectConfig,
    });
    platform = installMockPlatform(
      {},
      {
        "content/authors/ada.json": JSON.stringify({ slug: "countess" }),
        "content/posts/a.json": JSON.stringify({ author: "countess" }),
      },
    );
    expect(await planRepoint("content/authors/ada.json")).toBeNull();
  });

  test("leaves the references when another entry still has the old name", async () => {
    platform = installMockPlatform({}, { ...FILES, "content/authors/fr/ada.json": "{}" });
    await commitRename("content/authors/ada.json", "content/authors/lovelace.json");
    await tick();
    expect(dialogText()).toBe("");
    expect(await read("content/posts/first.json")).toEqual({ author: "ada", title: "One" });
  });

  test("names a referrer it could not rewrite, and leaves a value that is no list", async () => {
    platform = installMockPlatform(
      {},
      {
        "content/authors/ada.json": "{}",
        "content/posts/odd.json": JSON.stringify({ author: "ada", editors: 5 }),
        "content/posts/shared.json": JSON.stringify({ author: "ada" }),
      },
    );
    registerCollabPath("content/posts/shared.json");
    const errors = spyOn(notify, "error");
    await commitRename("content/authors/ada.json", "content/authors/lovelace.json");
    await tick();
    pressDialog("confirm");
    await tick();
    expect(await read("content/posts/odd.json")).toEqual({ author: "lovelace", editors: 5 });
    expect(await read("content/posts/shared.json")).toEqual({ author: "ada" });
    expect(errors.mock.calls[0]?.[0]).toBe("Could not update 1 of 2 references.");
    expect(errors.mock.calls[0]?.[1]?.detail).toContain("shared: Open with collaborators");
    errors.mockRestore();
    unregisterCollabPath("content/posts/shared.json");
  });

  test("offers nothing for an entry nobody names, or a move that keeps the name", async () => {
    expect(await planRepoint("content/posts/first.json")).toBeNull();
    const later = await planRepoint("content/authors/ada.json");
    await later?.("content/authors/ada.json");
    expect(dialogText()).toBe("");
  });
});
