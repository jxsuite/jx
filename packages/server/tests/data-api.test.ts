/**
 * Data-api.test.ts — the /__studio/data/* + /__studio/secrets owner console (plan Part 4a).
 *
 * Uses a tempdir project with the real @jxsuite/connector extension over local sqlite: connections
 * listing (configured/missingSecrets/isDefault + registry metadata), test, push dry-run/apply, the
 * permission-free admin row CRUD (declared, junction, and undeclared tables), the names-only
 * secrets surface over .dev.vars, and the path-traversal/missing-project error paths.
 */

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { installWorkspaceExtension } from "@jxsuite/test-support/install-extension";
import { join, resolve } from "node:path";
import {
  classifyStatement,
  deleteDataRow,
  handleDataApi,
  insertDataRow,
  listDataConnections,
  listSecretNames,
  pushDataSchema,
  queryDataRows,
  resetDataApi,
  setProjectSecrets,
  testDataConnection,
  updateDataRow,
} from "../src/data-api";
import type { DataConnectionsResponse, DataPushResult, DataRowsResult } from "@jxsuite/protocol";
import { isNumber, isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

const TMP = resolve(import.meta.dir, "__test-data-api__");

function writeFixture(relPath: string, content: string | JsonObject) {
  const abs = resolve(TMP, relPath);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  writeFileSync(abs, isString(content) ? content : JSON.stringify(content, null, 2), "utf8");
}

interface CallOptions {
  /** A string is sent verbatim (malformed-JSON cases); an object is serialized. */
  body?: string | JsonObject;
  params?: Record<string, string>;
  root?: string;
  active?: string | null;
}

function call(method: string, path: string, opts: CallOptions = {}): Promise<Response | null> {
  const url = new URL(`http://localhost${path}`);
  for (const [key, value] of Object.entries(opts.params ?? {})) {
    url.searchParams.set(key, value);
  }
  const body =
    opts.body === undefined
      ? {}
      : { body: isString(opts.body) ? opts.body : JSON.stringify(opts.body) };
  return handleDataApi(
    new Request(url, { method, ...body }),
    url,
    opts.root ?? TMP,
    opts.active ?? null,
  );
}

async function json<T>(res: Response | null): Promise<T> {
  expect(res).not.toBeNull();
  /* SAFETY: each caller names the protocol response type of the route it just called (the
     Data*-types or the route's documented `{ row }` / `{ ok }` / `{ names }` body), and the test
     then asserts the very fields it reads, so a shape mismatch fails the test rather than passing. */
  return (await res!.json()) as T;
}

/** A row primary key as the row routes accept it: a uuid string or an integer id. */
function assertRowPk(value: unknown): asserts value is string | number {
  if (!isString(value) && !isNumber(value)) {
    throw new Error("Expected the inserted row to carry a string or numeric id");
  }
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  resetDataApi();

  writeFixture("project.json", {
    connections: {
      main: { provider: "sqlite" },
      remote: { provider: "supabase", urlEnv: "MISSING_DB_URL" },
      bogus: { provider: "nope" },
      broken: { file: "/dev/null/nope/x.sqlite", provider: "sqlite" },
    },
    data: {
      posts: {
        connection: "main",
        indexes: ["title"],
        schema: {
          properties: {
            day: { format: "date", type: "string" },
            meta: { type: "object" },
            published: { type: "boolean" },
            tags: { items: { $ref: "#/data/tags" }, type: "array" },
            title: { type: "string" },
            views: { type: "integer" },
          },
          required: ["title"],
          type: "object",
        },
      },
      tags: {
        connection: "main",
        schema: { properties: { name: { type: "string" } }, type: "object" },
      },
      comments: {
        connection: "main",
        id: "integer",
        schema: { properties: { message: { type: "string" } }, type: "object" },
      },
      notes: {
        connection: "main",
        schema: {
          properties: { body: { type: "string" }, topic: { $ref: "#/data/tags" } },
          required: ["topic"],
          type: "object",
        },
        timestamps: false,
      },
    },
    extensions: ["@jxsuite/connector"],
    name: "Data Api Fixture",
  });
  writeFixture(".dev.vars", "# Seeded comment\nEXISTING_KEY=old\nOTHER=1\n");
  writeFixture("sub/project.json", { name: "Sub Project" });
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  resetDataApi();
});

describe("routing and guards", () => {
  test("non-data paths return null", async () => {
    expect(await call("GET", "/__studio/files")).toBeNull();
    expect(await call("GET", "/__studio/datax")).toBeNull();
  });

  test("unknown method on a known path is 405", async () => {
    const res = await call("PATCH", "/__studio/data/rows", { params: { table: "posts" } });
    expect(res!.status).toBe(405);
  });

  test("path traversal via dir is rejected", async () => {
    const res = await call("GET", "/__studio/data/connections", { params: { dir: "../outside" } });
    expect(res!.status).toBe(400);
    const body = await json<{ error: string }>(res);
    expect(body.error).toContain("outside project root");
  });

  test("a dir under the active project root is allowed", async () => {
    const res = await call("GET", "/__studio/secrets", {
      active: TMP,
      params: { dir: TMP },
      root: resolve(TMP, "elsewhere"),
    });
    expect(res!.status).toBe(200);
  });

  test("a directory without project.json is 404", async () => {
    mkdirSync(resolve(TMP, "ghost"), { recursive: true });
    const res = await call("GET", "/__studio/data/connections", { params: { dir: "ghost" } });
    expect(res!.status).toBe(404);
  });

  test("a project.json that does not parse is 404, and says why", async () => {
    mkdirSync(resolve(TMP, "broken"), { recursive: true });
    writeFileSync(resolve(TMP, "broken", "project.json"), "{ oops");
    const res = await call("GET", "/__studio/data/connections", { params: { dir: "broken" } });
    expect(res!.status).toBe(404);
    const body = await json<{ error: string }>(res);
    expect(body.error).toContain("does not parse");
  });

  test("malformed JSON bodies are 400", async () => {
    const res = await call("POST", "/__studio/data/push", { body: "not json" });
    expect(res!.status).toBe(400);
  });
});

describe("connections", () => {
  test("lists connections with configured state, registry metadata, and table names", async () => {
    const { connections } = await json<DataConnectionsResponse>(
      await call("GET", "/__studio/data/connections"),
    );
    expect(connections.map((c) => c.name)).toEqual(["main", "remote", "bogus", "broken"]);

    const main = connections[0]!;
    expect(main.isDefault).toBe(true);
    expect(main.configured).toBe(true);
    expect(main.missingSecrets).toEqual([]);
    expect(main.provider).toBe("sqlite");
    expect(main.connector?.kind).toBe("sqlite");
    expect(main.tables.toSorted()).toEqual(["comments", "notes", "posts", "tags"]);
    expect(main.settings).toEqual({ provider: "sqlite" });

    const remote = connections[1]!;
    expect(remote.isDefault).toBe(false);
    expect(remote.configured).toBe(false);
    expect(remote.missingSecrets).toEqual(["MISSING_DB_URL"]);
    expect(remote.connector?.kind).toBe("postgres");
    expect(remote.tables).toEqual([]);

    const bogus = connections[2]!;
    expect(bogus.connector).toBeNull();
    expect(bogus.configured).toBe(true);

    // Configured but unreachable: introspection fails and declared tables win.
    const broken = connections[3]!;
    expect(broken.configured).toBe(true);
    expect(broken.tables).toEqual([]);
  });

  test("projects without a connector extension list no connections", async () => {
    const { connections } = await listDataConnections(resolve(TMP, "sub"));
    expect(connections).toEqual([]);
  });

  test("testConnection probes through the registry", async () => {
    expect(await testDataConnection(TMP, "main")).toEqual({ ok: true });
    const broken = await testDataConnection(TMP, "broken");
    expect(broken.ok).toBe(false);
    expect(broken.error).toBeTruthy();
  });

  test("test route validates its inputs", async () => {
    const ok = await call("POST", "/__studio/data/connections/test", {
      body: { connection: "main" },
    });
    expect(await json<{ ok: boolean }>(ok)).toEqual({ ok: true });
    const unknown = await call("POST", "/__studio/data/connections/test", {
      body: { connection: "nope" },
    });
    expect(unknown!.status).toBe(404);
    const missing = await call("POST", "/__studio/data/connections/test", { body: {} });
    expect(missing!.status).toBe(400);
    const bogus = await call("POST", "/__studio/data/connections/test", {
      body: { connection: "bogus" },
    });
    expect(bogus!.status).toBe(400);
  });

  test("tests an entry of another section through the provider that names it", async () => {
    const service = Bun.serve({
      fetch: (request) =>
        request.method === "GET"
          ? new Response("<ListBucketResult/>")
          : new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }),
      port: 0,
    });
    const store = {
      accessKeyIdEnv: "EXISTING_KEY",
      bucket: "acme",
      delivery: "site",
      endpoint: `http://localhost:${service.port}`,
      provider: "s3",
      secretAccessKeyEnv: "OTHER",
    };
    writeFixture("stores/project.json", {
      extensions: ["@jxsuite/storage", "@jxsuite/storage-s3", "@jxsuite/connector"],
      name: "Stores",
      storage: { database: { provider: "sqlite" }, media: store },
    });
    writeFixture("stores/.dev.vars", "EXISTING_KEY=id\nOTHER=secret\n");
    const run = (connection: string, section = "storage") =>
      call("POST", "/__studio/data/connections/test", {
        body: { connection, section },
        params: { dir: "stores" },
      });
    try {
      const tested = await json<{ detail: string; ok: boolean }>(await run("media"));
      expect(tested.ok).toBe(true);
      expect(tested.detail).toContain("Files can be read but not added");
      const undeclared = await run("nope");
      expect(undeclared!.status).toBe(404);
      const inherited = await run("constructor");
      expect(inherited!.status).toBe(404);
      const elsewhere = await run("media", "missing");
      expect(elsewhere!.status).toBe(404);
      // A provider of another section is not one of this section's.
      const foreign = await run("database");
      expect(foreign!.status).toBe(400);
    } finally {
      await service.stop(true);
    }
  });
});

describe("push", () => {
  test("dry-run compiles a classified plan without applying", async () => {
    const result = await json<DataPushResult>(
      await call("POST", "/__studio/data/push", { body: { connection: "main", dryRun: true } }),
    );
    expect(result.applied).toBe(false);
    expect(result.errors).toBeUndefined();

    const byKind = (kind: string) => result.plan.filter((s) => s.kind === kind);
    expect(
      byKind("createTable")
        .map((s) => s.table)
        .toSorted(),
    ).toEqual(["comments", "notes", "posts", "tags"]);
    expect(byKind("junction").map((s) => s.table)).toEqual(["posts_tags"]);
    expect(byKind("index").length).toBeGreaterThanOrEqual(2);
    for (const step of result.plan) {
      expect(step.sql).toBeTruthy();
      expect(step.summary).toBeTruthy();
      expect(step.connection).toBe("main");
    }
  });

  test("apply executes the plan; a second push is a no-op", async () => {
    const applied = await pushDataSchema(TMP, { connection: "main" });
    expect(applied.applied).toBe(true);
    expect(applied.plan.length).toBeGreaterThan(0);
    expect(existsSync(resolve(TMP, ".jx/data/main.sqlite"))).toBe(true);

    const again = await pushDataSchema(TMP, { connection: "main" });
    expect(again.applied).toBe(true);
    expect(again.plan).toEqual([]);
  });

  test("pushing every connection surfaces per-connection errors", async () => {
    const result = await pushDataSchema(TMP, {});
    expect(result.applied).toBe(false);
    expect(result.errors?.length).toBe(3);
    expect(result.errors?.some((e) => e.startsWith("remote:"))).toBe(true);
    expect(result.errors?.some((e) => e.startsWith("bogus:"))).toBe(true);
    expect(result.errors?.some((e) => e.startsWith("broken:"))).toBe(true);
    // The reachable connection still contributed its (empty, already-applied) plan.
    expect(result.plan).toEqual([]);
  });

  test("pushing an unknown connection is 404", async () => {
    const res = await call("POST", "/__studio/data/push", { body: { connection: "nope" } });
    expect(res!.status).toBe(404);
  });

  test("classifyStatement falls back to a generic statement step", () => {
    const step = classifyStatement("drop view something", new Set(), "main");
    expect(step.kind).toBe("statement");
    expect(step.summary).toBe("drop view something");
  });
});

describe("rows", () => {
  test("insert applies uuid + timestamp conveniences and storage coercion", async () => {
    const res = await call("POST", "/__studio/data/rows", {
      body: {
        table: "posts",
        values: { meta: { a: 1 }, published: true, title: "Hello", views: "3" },
      },
    });
    expect(res!.status).toBe(201);
    const { row } = await json<{ row: JsonObject }>(res);
    expect(row.id).toBeString();
    expect(row.id).toHaveLength(36);
    expect(row.views).toBe(3);
    expect(row.published).toBe(true);
    expect(row.meta).toBe(JSON.stringify({ a: 1 }));
    expect(row.created_at).toBeTruthy();
    expect(row.updated_at).toBeTruthy();
  });

  test("insert rejects unknown columns", async () => {
    const res = await call("POST", "/__studio/data/rows", {
      body: { table: "posts", values: { nope: "x" } },
    });
    expect(res!.status).toBe(400);
  });

  test("a required reference marks the key column it is stored in", async () => {
    const page = await json<DataRowsResult>(
      await call("GET", "/__studio/data/rows", { params: { dir: ".", table: "notes" } }),
    );
    expect(page.columns.filter((c) => c.required).map((c) => c.name)).toEqual(["topic_id"]);
  });

  test("a declared boolean or date column is reported as its schema type", async () => {
    await insertDataRow(TMP, {
      table: "posts",
      values: { day: "2026-03-04", published: false, title: "Typed" },
    });
    const page = await json<DataRowsResult>(
      await call("GET", "/__studio/data/rows", {
        params: { dir: ".", orderBy: "title", table: "posts" },
      }),
    );
    const typeOf = (name: string) => page.columns.find((c) => c.name === name)?.type;
    expect(typeOf("published")).toBe("boolean");
    expect(typeOf("day")).toBe("date");
    // The schema's `required` is not a database constraint, so the console has to be told.
    const requiredNames = page.columns.filter((c) => c.required).map((c) => c.name);
    expect(requiredNames).toEqual(["title"]);
    const typed = page.rows.find((r) => r.title === "Typed")!;
    expect(typed.published).toBe(false);
    expect(typed.day).toBe("2026-03-04");
    await deleteDataRow(TMP, { pk: String(typed.id), table: "posts" });
  });

  test("a boolean declared over a text column reads back the stored 1", async () => {
    const db = new Database(resolve(TMP, ".jx/data/main.sqlite"));
    db.run('CREATE TABLE "user" (id text primary key, "emailVerified" text)');
    db.run(`INSERT INTO "user" VALUES ('a', '1'), ('b', '0'), ('c', NULL)`);
    db.close();
    const page = await queryDataRows(TMP, { orderBy: "id", table: "user" });
    expect(page.columns.find((c) => c.name === "emailVerified")?.type).toBe("boolean");
    expect(page.rows.map((r) => r.emailVerified)).toEqual([true, false, null]);
    const { row } = await updateDataRow(TMP, {
      pk: "c",
      set: { emailVerified: true },
      table: "user",
    });
    expect(row.emailVerified).toBe(true);
    const drop = new Database(resolve(TMP, ".jx/data/main.sqlite"));
    drop.run('DROP TABLE "user"');
    drop.close();
  });

  test("lists rows with columns metadata, total, ordering, and paging", async () => {
    await insertDataRow(TMP, { table: "posts", values: { title: "Apple" } });
    await insertDataRow(TMP, { table: "posts", values: { title: "Zebra" } });

    const page = await json<DataRowsResult>(
      await call("GET", "/__studio/data/rows", {
        params: { dir: ".", limit: "2", orderBy: "title", table: "posts" },
      }),
    );
    expect(page.total).toBe(3);
    expect(page.rows.map((r) => r.title)).toEqual(["Apple", "Hello", "Zebra"].slice(0, 2));
    const id = page.columns.find((c) => c.name === "id");
    expect(id?.pk).toBe(true);
    expect(page.columns.map((c) => c.name)).toContain("created_at");

    const desc = await json<DataRowsResult>(
      await call("GET", "/__studio/data/rows", {
        params: { dir: ".", orderBy: "title", orderDir: "desc", table: "posts" },
      }),
    );
    expect(desc.rows[0]!.title).toBe("Zebra");
    const last = await queryDataRows(TMP, {
      limit: 0,
      offset: 2,
      orderBy: "title",
      table: "posts",
    });
    expect(last.rows).toHaveLength(1);

    const badLimit = await json<DataRowsResult>(
      await call("GET", "/__studio/data/rows", { params: { limit: "abc", table: "posts" } }),
    );
    expect(badLimit.rows.length).toBe(3);
  });

  test("orderBy must be a real column; unknown tables are 404; table param required", async () => {
    const bad = await call("GET", "/__studio/data/rows", {
      params: { orderBy: "nope", table: "posts" },
    });
    expect(bad!.status).toBe(400);
    const unknown = await call("GET", "/__studio/data/rows", { params: { table: "ghost" } });
    expect(unknown!.status).toBe(404);
    const missing = await call("GET", "/__studio/data/rows");
    expect(missing!.status).toBe(400);
  });

  test("update commits by pk (normalizing integer pks) and bumps updated_at", async () => {
    const { row } = await insertDataRow(TMP, { table: "comments", values: { message: "hi" } });
    expect(row.id).toBeNumber();
    const pk = row.id;
    assertRowPk(pk);

    const res = await call("PUT", "/__studio/data/rows", {
      body: { pk: String(pk), set: { message: "edited" }, table: "comments" },
    });
    const updated = await json<{ row: JsonObject }>(res);
    expect(updated.row.message).toBe("edited");
    expect(updated.row.updated_at).toBeTruthy();

    const gone = await call("PUT", "/__studio/data/rows", {
      body: { pk: 999, set: { message: "x" }, table: "comments" },
    });
    expect(gone!.status).toBe(404);
    const empty = await call("PUT", "/__studio/data/rows", {
      body: { pk, set: {}, table: "comments" },
    });
    expect(empty!.status).toBe(400);
  });

  test("tables with timestamps disabled skip the conveniences", async () => {
    const { row } = await insertDataRow(TMP, { table: "notes", values: { body: "n1" } });
    expect(row.created_at).toBeUndefined();
    const pk = row.id;
    assertRowPk(pk);
    const updated = await updateDataRow(TMP, {
      pk,
      set: { body: "n2" },
      table: "notes",
    });
    expect(updated.row.body).toBe("n2");
  });

  test("delete removes by pk and 404s on a second attempt", async () => {
    const { row } = await insertDataRow(TMP, { table: "tags", values: { name: "temp" } });
    const pk = row.id;
    assertRowPk(pk);
    const res = await call("DELETE", "/__studio/data/rows", {
      params: { pk: String(pk), table: "tags" },
    });
    expect(await json<{ ok: boolean }>(res)).toEqual({ ok: true });
    const again = await deleteDataRow(TMP, { pk, table: "tags" }).catch(
      (error: { status?: number }) => error,
    );
    expect(again).toMatchObject({ status: 404 });
  });

  test("undeclared tables (junctions, system tables) are browsable via explicit connection", async () => {
    const junction = await json<DataRowsResult>(
      await call("GET", "/__studio/data/rows", {
        params: { connection: "main", table: "posts_tags" },
      }),
    );
    expect(junction.total).toBe(0);
    expect(
      junction.columns
        .filter((c) => c.pk)
        .map((c) => c.name)
        .toSorted(),
    ).toEqual(["posts_id", "tags_id"]);

    // A pk-less table (no pragma pk rows) falls back to the id convention: no column flagged.
    const db = new Database(resolve(TMP, ".jx/data/main.sqlite"));
    db.run("create table if not exists syslog (msg text)");
    db.close();
    const syslog = await queryDataRows(TMP, { table: "syslog" });
    expect(syslog.columns.some((c) => c.pk)).toBe(false);
    const inserted = await insertDataRow(TMP, { table: "syslog", values: { msg: "raw" } });
    expect(inserted.row.msg).toBe("raw");
  });

  test("rows on a project without connections is 400", async () => {
    const res = await call("GET", "/__studio/data/rows", {
      params: { dir: "sub", table: "anything" },
    });
    expect(res!.status).toBe(400);
  });
});

describe("secrets", () => {
  test("list returns names only", async () => {
    const res = await json<{ names: string[] }>(await call("GET", "/__studio/secrets"));
    expect(res.names).toEqual(["EXISTING_KEY", "OTHER"]);
    expect(JSON.stringify(res)).not.toContain("old");
  });

  test("set updates in place, preserves comments/order, appends, and removes", async () => {
    const res = await json<{ ok: boolean; names: string[] }>(
      await call("PUT", "/__studio/secrets", {
        body: { remove: ["OTHER"], set: { EXISTING_KEY: "new value", FRESH: "v1" } },
      }),
    );
    expect(res.ok).toBe(true);
    expect(res.names).toEqual(["EXISTING_KEY", "FRESH"]);

    const text = readFileSync(resolve(TMP, ".dev.vars"), "utf8");
    expect(text).toBe("# Seeded comment\nEXISTING_KEY=new value\nFRESH=v1\n");
  });

  test("invalid names and multi-line values are rejected", async () => {
    const badName = await call("PUT", "/__studio/secrets", { body: { set: { "BAD NAME": "x" } } });
    expect(badName!.status).toBe(400);
    const multiline = await call("PUT", "/__studio/secrets", { body: { set: { OK: "a\nb" } } });
    expect(multiline!.status).toBe(400);
    const nonString = await call("PUT", "/__studio/secrets", { body: { set: { OK: 5 } } });
    expect(nonString!.status).toBe(400);
    const badRemove = await call("PUT", "/__studio/secrets", { body: { remove: ["BAD NAME"] } });
    expect(badRemove!.status).toBe(400);
  });

  test("removing every key leaves an empty file; a missing file lists nothing", async () => {
    await setProjectSecrets(TMP, { remove: ["EXISTING_KEY", "FRESH"] });
    expect(readFileSync(resolve(TMP, ".dev.vars"), "utf8")).toBe("# Seeded comment\n");
    await setProjectSecrets(TMP, { remove: [] });
    const emptied = await listSecretNames(TMP);
    expect(emptied.names).toEqual([]);

    const sub = resolve(TMP, "sub");
    const absent = await listSecretNames(sub);
    expect(absent.names).toEqual([]);
    await setProjectSecrets(sub, { set: { ONLY: "1" } });
    expect(readFileSync(resolve(sub, ".dev.vars"), "utf8")).toBe("ONLY=1\n");
  });
});

describe("push with the auth extension (section-owner deploySchema)", () => {
  const AUTH_DIR = resolve(TMP, "authproj");

  beforeAll(() => {
    writeFixture("authproj/project.json", {
      auth: { connection: "main" },
      connections: { main: { provider: "sqlite" } },
      data: {
        comments: {
          connection: "main",
          ownerField: "author_id",
          permissions: { insert: "authenticated", read: "public", update: "owner" },
          schema: {
            properties: { author_id: { type: "string" }, message: { type: "string" } },
            required: ["message"],
            type: "object",
          },
        },
      },
      extensions: ["@jxsuite/connector", "@jxsuite/auth"],
      name: "Auth Push Fixture",
    });
  });

  test("dry-run composes kind-auth steps after the connector plan", async () => {
    const result = await pushDataSchema(AUTH_DIR, { dryRun: true });
    expect(result.applied).toBe(false);
    expect(result.errors).toBeUndefined();

    const kinds = result.plan.map((step) => step.kind);
    const authSteps = result.plan.filter((step) => step.kind === "auth");
    expect(kinds).toContain("createTable");
    expect(authSteps.length).toBeGreaterThan(0);
    // Every auth step trails the connector statements.
    expect(kinds.indexOf("auth")).toBeGreaterThan(kinds.lastIndexOf("createTable"));
    expect(authSteps.map((step) => step.table)).toContain("user");
    for (const step of authSteps) {
      expect(step.connection).toBe("main");
      expect(step.sql).toBeTruthy();
      expect(step.summary).toContain("auth");
    }
  });

  test("apply creates the auth system tables; a second push is a clean no-op", async () => {
    const applied = await pushDataSchema(AUTH_DIR, {});
    expect(applied.applied).toBe(true);
    expect(applied.plan.some((step) => step.kind === "auth" && step.table === "user")).toBe(true);

    const rows = await queryDataRows(AUTH_DIR, { table: "user" });
    expect(rows.total).toBe(0);
    expect(rows.columns.some((column) => column.name === "email")).toBe(true);

    const again = await pushDataSchema(AUTH_DIR, {});
    expect(again.plan).toEqual([]);
    expect(again.applied).toBe(true);
  });

  test("an empty auth section contributes no push steps", async () => {
    writeFixture("authproj-empty/project.json", {
      auth: {},
      connections: { main: { provider: "sqlite" } },
      extensions: ["@jxsuite/connector", "@jxsuite/auth"],
      name: "Empty Auth Push Fixture",
    });
    const result = await pushDataSchema(resolve(TMP, "authproj-empty"), { dryRun: true });
    expect(result.plan.some((step) => step.kind === "auth")).toBe(false);
  });

  test("a push filtered to a foreign connection skips the auth steps", async () => {
    writeFixture("authproj2/project.json", {
      auth: { connection: "main" },
      connections: {
        main: { provider: "sqlite" },
        other: { file: "./other.sqlite", provider: "sqlite" },
      },
      extensions: ["@jxsuite/connector", "@jxsuite/auth"],
      name: "Auth Push Filter Fixture",
    });
    const result = await pushDataSchema(resolve(TMP, "authproj2"), {
      connection: "other",
      dryRun: true,
    });
    expect(result.errors).toBeUndefined();
    expect(result.plan.filter((step) => step.kind === "auth")).toEqual([]);
  });
});

describe("push with a non-auth section owner (warnings and failures)", () => {
  function writeLedgerProject(dir: string, ledger: JsonObject) {
    writeFixture(`${dir}/project.json`, {
      connections: { main: { provider: "sqlite" } },
      extensions: ["@jxsuite/connector", "./ledger-ext"],
      ledger,
      name: "Ledger Push Fixture",
    });
    writeFixture(`${dir}/ledger-ext/jx-extension.json`, {
      classes: { Ledger: "./Ledger.class.json" },
      name: "ledger-ext",
    });
    writeFixture(`${dir}/ledger-ext/Ledger.class.json`, {
      $defs: {
        methods: {
          deploySchema: {
            identifier: "deploySchema",
            role: "deploySchema",
            scope: "static",
            timing: ["server"],
          },
        },
      },
      $implementation: "./ledger.js",
      project: { key: "ledger" },
      title: "Ledger",
    });
    writeFixture(
      `${dir}/ledger-ext/ledger.ts`,
      `export const Ledger = {
  deploySchema(section: Record<string, unknown>) {
    if (section.fail === true) {
      throw new Error("ledger exploded");
    }
    return {
      steps: [{ summary: "Create ledger", sql: "create table ledger (id integer)", table: "ledger" }],
      warnings: ["ledger warning"],
    };
  },
};
`,
    );
  }

  test("the owner's steps and warnings join the plan", async () => {
    writeLedgerProject("ledgerproj", { enabled: true });
    const result = await pushDataSchema(resolve(TMP, "ledgerproj"), { dryRun: true });
    expect(result.errors).toBeUndefined();
    expect(result.warnings).toEqual(["ledger warning"]);
    expect(result.plan.map((step) => step.kind)).toEqual(["ledger"]);
    expect(result.plan[0]!.table).toBe("ledger");
  });

  test("an owner that throws is reported under its section key and blocks apply", async () => {
    writeLedgerProject("ledgerfail", { fail: true });
    const result = await pushDataSchema(resolve(TMP, "ledgerfail"), {});
    expect(result.errors).toEqual(["ledger: ledger exploded"]);
    expect(result.applied).toBe(false);
  });
});

describe("a console call made before the extension is installed", () => {
  test("does not keep failing once it is", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-late-data-"));
    try {
      writeFileSync(join(root, "package.json"), "{}");
      writeFileSync(
        join(root, "project.json"),
        JSON.stringify({
          connections: { main: { provider: "sqlite" } },
          extensions: ["@jxsuite/connector"],
        }),
      );
      await expect(listDataConnections(root)).rejects.toThrow("@jxsuite/connector");

      installWorkspaceExtension(root, "@jxsuite/connector");

      const { connections } = await listDataConnections(root);
      expect(connections.map((connection) => connection.name)).toEqual(["main"]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});
