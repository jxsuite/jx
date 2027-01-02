/**
 * Grid reads and saves of a Markdown entry whose fields the format host keeps on the document:
 * every key of a component entry (its frontmatter `tagName` has a hyphen), and `state` on any
 * entry.
 */
import { installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import { mockFormatAction, seedMarkdownFormat } from "./format-fixture";
import { closeAllTabs } from "../src/workspace/workspace";
import { createCollectionSource, createPagesSource } from "../src/grid/sources/content-source";
import type { GridEditBatch, GridSource } from "../src/grid/grid-source";

const CARD_MD = `---
tagName: promo-card
title: Old title
author: jane
state:
  count: 1
---

Body text
`;

const PROPERTIES = { author: { type: "string" }, title: { type: "string" } };

const SOURCES = [
  {
    create: () => createCollectionSource("posts"),
    name: "collection",
    path: "content/posts/card.md",
  },
  { create: () => createPagesSource(), name: "pages", path: "pages/card.md" },
];

function setup(path: string, text: string, properties: Record<string, { type: string }>) {
  const { state } = installMockPlatform({ formatAction: mockFormatAction }, { [path]: text });
  resetStudioState({
    projectConfig: {
      content: {
        posts: { format: "Markdown", schema: { properties }, source: "./content/posts/" },
      },
    },
  });
  return state;
}

/** Commit one cell edit and say whether it was accepted. */
async function commitCell(
  source: GridSource,
  cell: GridEditBatch["cells"][number],
): Promise<boolean[]> {
  const result = await source.commit({ cells: [cell], deletes: [], inserts: [] });
  return result.cells.map((outcome) => outcome.ok);
}

beforeEach(() => {
  closeAllTabs();
  seedMarkdownFormat();
});

describe.each(SOURCES)("a component-mode Markdown entry in the $name grid", ({ create, path }) => {
  test("its row shows the frontmatter values", async () => {
    setup(path, CARD_MD, PROPERTIES);
    const { rows } = await create().rows();
    expect(rows[0]!.cells).toMatchObject({ author: "jane", title: "Old title" });
  });

  test("its state block gets no column of its own", async () => {
    setup(path, CARD_MD, PROPERTIES);
    const columns = await create().columns();
    const fields = columns.map((column) => column.field);
    expect(fields).toContain("title");
    expect(fields).not.toContain("state");
  });

  test("an edited cell is written to the file, and nothing else in it changes", async () => {
    const state = setup(path, CARD_MD, PROPERTIES);
    const source = create();
    await source.rows();
    expect(
      await commitCell(source, {
        baseline: "Old title",
        field: "title",
        rowKey: path,
        value: "New title",
      }),
    ).toEqual([true]);
    expect(state.files.get(path)).toBe(CARD_MD.replace("Old title", "New title"));
    await source.refresh!();
    const { rows } = await source.rows();
    expect(rows[0]!.cells["title"]).toBe("New title");
  });

  test("a cleared cell drops its key from the file, and a later edit does not restore it", async () => {
    const state = setup(path, CARD_MD, PROPERTIES);
    const source = create();
    await source.rows();
    expect(
      await commitCell(source, { baseline: "jane", field: "author", rowKey: path, value: null }),
    ).toEqual([true]);
    const cleared = CARD_MD.replace("author: jane\n", "");
    expect(state.files.get(path)).toBe(cleared);
    expect(
      await commitCell(source, {
        baseline: "Old title",
        field: "title",
        rowKey: path,
        value: "New title",
      }),
    ).toEqual([true]);
    expect(state.files.get(path)).toBe(cleared.replace("Old title", "New title"));
  });
});

describe.each([
  { key: "tagName: promo-card", name: "component" },
  { key: "layout: wide", name: "content" },
])("a `state` field the schema declares, on a $name entry", ({ key }) => {
  const path = "content/posts/shop.md";
  const SHOP_MD = `---\n${key}\ntitle: Shop\nstate: Ohio\n---\n\nBody text\n`;
  const properties = { state: { type: "string" }, title: { type: "string" } };

  test("shows its value, and an edit reaches the file", async () => {
    const state = setup(path, SHOP_MD, properties);
    const source = createCollectionSource("posts");
    const { rows } = await source.rows();
    expect(rows[0]!.cells["state"]).toBe("Ohio");
    expect(
      await commitCell(source, { baseline: "Ohio", field: "state", rowKey: path, value: "Iowa" }),
    ).toEqual([true]);
    expect(state.files.get(path)).toBe(SHOP_MD.replace("Ohio", "Iowa"));
  });

  test("a clear drops the key from the file", async () => {
    const state = setup(path, SHOP_MD, properties);
    const source = createCollectionSource("posts");
    await source.rows();
    expect(
      await commitCell(source, { baseline: "Ohio", field: "state", rowKey: path, value: null }),
    ).toEqual([true]);
    expect(state.files.get(path)).toBe(SHOP_MD.replace("state: Ohio\n", ""));
  });
});
