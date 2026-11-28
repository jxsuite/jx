/**
 * Table-paths: the connector's `table` `$paths` discriminator (specs/extensions.md §8), against a
 * real sqlite file seeded through direct inserts. Each case awaits its call before the next, so no
 * two dynamic imports of table-node overlap.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorMessage } from "@jxsuite/schema/parse";
import { Kysely } from "kysely";
import { resolveDialect } from "../src/connectors";
import { tablePathEntries } from "../src/table-node";
import { Data } from "../src/worker";
import type { TablePathsContext } from "../src/table-node";
import type { TableDef } from "../src/types";

const data = {
  authors: {
    connection: "main",
    schema: { properties: { name: { type: "string" } }, type: "object" },
  },
  plain: {
    connection: "main",
    schema: { properties: { slug: { type: "string" } }, type: "object" },
    timestamps: false,
  },
  posts: {
    connection: "main",
    schema: {
      properties: {
        author: { $ref: "#/data/authors" },
        live: { type: "boolean" },
        slug: { type: "string" },
      },
      type: "object",
    },
  },
} satisfies Record<string, TableDef>;

const projectConfig = { connections: { main: { provider: "sqlite" } }, data };

interface SeedDatabase {
  authors: { id: string; name: string };
  plain: { id: string; slug: string };
  posts: {
    author_id: string | null;
    id: string;
    live: number;
    slug: string | null;
    updated_at: string | null;
  };
}

let root = "";

afterEach(() => {
  if (root) {
    rmSync(root, { force: true, recursive: true });
    root = "";
  }
});

/** A temp project root whose sqlite file has every table created and seeded. */
async function seeded(): Promise<TablePathsContext> {
  root = mkdtempSync(join(tmpdir(), "jx-table-paths-"));
  const ctx: TablePathsContext = { data, projectConfig, root };
  // Reading once auto-syncs the schema.
  await tablePathEntries({ table: "posts" }, ctx);
  await tablePathEntries({ table: "authors" }, ctx);
  await tablePathEntries({ table: "plain" }, ctx);
  const { dialect } = await resolveDialect("main", projectConfig, { JX_PROJECT_ROOT: root });
  const db = new Kysely<SeedDatabase>({ dialect });
  await db.insertInto("authors").values({ id: "a1", name: "Ada" }).execute();
  await db
    .insertInto("posts")
    .values([
      { author_id: "a1", id: "p1", live: 1, slug: "one", updated_at: "2026-01-01T00:00:00.000Z" },
      { author_id: null, id: "p2", live: 0, slug: "two", updated_at: "2026-02-01T00:00:00.000Z" },
      { author_id: "a1", id: "p3", live: 1, slug: null, updated_at: null },
      { author_id: "a1", id: "p4", live: 1, slug: "", updated_at: "" },
    ])
    .execute();
  await db.insertInto("plain").values({ id: "q1", slug: "x" }).execute();
  await db.destroy();
  return ctx;
}

/** The message a rejected promise carries, or the empty string when it resolved. */
async function failure(pending: Promise<unknown>): Promise<string> {
  try {
    await pending;
    return "";
  } catch (error) {
    return errorMessage(error);
  }
}

describe("tablePathEntries", () => {
  test("one entry per row, param and field defaulting to id", async () => {
    const ctx = await seeded();
    const entries = await tablePathEntries({ table: "posts" }, ctx);
    expect(entries.map((e) => e["id"])).toEqual(["p1", "p2", "p3", "p4"]);
  });

  test("param, field and filter shape the entries, and a reference field reads its _id column", async () => {
    const ctx = await seeded();
    const bySlug = await tablePathEntries(
      { field: "slug", filter: { live: true }, param: "slug", table: "posts" },
      ctx,
    );
    expect(bySlug.map((e) => e["slug"])).toEqual(["one"]);
    const byAuthor = await tablePathEntries({ field: "author", param: "by", table: "posts" }, ctx);
    expect(byAuthor.map((e) => e["by"])).toEqual(["a1", "a1", "a1"]);
  });

  test("a null or empty field value yields no route", async () => {
    const ctx = await seeded();
    const entries = await tablePathEntries({ field: "slug", table: "posts" }, ctx);
    expect(entries.map((e) => e["id"])).toEqual(["one", "two"]);
  });

  test("_meta.mtime is the row's updated_at, and absent when the table keeps no timestamps", async () => {
    const ctx = await seeded();
    const entries = await tablePathEntries({ table: "posts" }, ctx);
    expect(entries[0]!["_meta"]).toEqual({ mtime: "2026-01-01T00:00:00.000Z" });
    expect(entries[2]!["_meta"]).toBeUndefined();
    expect(entries[3]!["_meta"]).toBeUndefined();
    const plain = await tablePathEntries({ table: "plain" }, ctx);
    expect(plain).toEqual([{ id: "q1" }]);
  });

  test("an explicit env reaches the connection", async () => {
    await seeded();
    const entries = await tablePathEntries(
      { table: "posts" },
      { data, env: { JX_PROJECT_ROOT: root }, projectConfig },
    );
    expect(entries).toHaveLength(4);
    // With no root and an empty env the file resolves under ".": a different, empty database.
    const cwdRoot = mkdtempSync(join(tmpdir(), "jx-table-paths-cwd-"));
    try {
      const elsewhere = await tablePathEntries(
        { table: "posts" },
        { data, env: { JX_PROJECT_ROOT: cwdRoot }, projectConfig },
      );
      expect(elsewhere).toEqual([]);
    } finally {
      rmSync(cwdRoot, { force: true, recursive: true });
    }
  });

  test("a missing table name, an unknown table and an unreachable D1 connection reject", async () => {
    const ctx = await seeded();
    expect(await failure(tablePathEntries({ table: "" }, ctx))).toBe(
      "$paths.table must name a data table",
    );
    expect(await failure(tablePathEntries({ table: "ghost" }, ctx))).toContain(
      'unknown table "ghost"',
    );
    const d1 = { connections: { main: { databaseId: "x", provider: "d1" } }, data };
    const unreachable = await failure(
      tablePathEntries({ table: "posts" }, { data, env: {}, projectConfig: d1 }),
    );
    expect(unreachable).not.toBe("");
  });

  test("Data.resolvePaths delegates to the node reader", async () => {
    const ctx = await seeded();
    const entries = await Data.resolvePaths({ field: "slug", table: "plain" }, ctx);
    expect(entries).toEqual([{ id: "x" }]);
  });
});
