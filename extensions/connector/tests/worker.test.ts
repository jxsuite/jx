/**
 * Worker — handleDataRequest over real in-memory bun:sqlite with constructed Requests: the wire
 * contract (specs/extensions.md §11), the fail-closed permission matrix, setColumns/whereOwner
 * grants, junction writes, and include expansion.
 */

import { describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createBunSqliteDialect } from "../src/dialects/bun-sqlite";
import { Data, createDataMountState, handleDataRequest } from "../src/worker";
import type { DataMountOptions, DataMountState } from "../src/worker";
import type { JxAuthHooks, JxServerContext, TableDef } from "../src/types";
import { isJsonObject, isNumber, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";

const JSON_HEADERS = { "Content-Type": "application/json" };

const TABLES = {
  comments: {
    connection: "main",
    ownerField: "user_id",
    permissions: { delete: "owner", insert: "public", read: "public", update: "public" },
    schema: {
      properties: {
        approved: { type: "boolean", default: false },
        author: { $ref: "#/data/users" },
        message: { type: "string" },
        views: { type: "integer" },
      },
      required: ["message"],
      type: "object",
    },
  },
  drafts: {
    connection: "main",
    permissions: { insert: "authenticated", read: "none", update: "role:editor" },
    schema: { properties: { body: { type: "string" } }, type: "object" },
  },
  posts: {
    connection: "main",
    permissions: { delete: "public", insert: "public", read: "public", update: "public" },
    schema: {
      properties: {
        tags: { items: { $ref: "#/data/tags" }, type: "array" },
        title: { type: "string" },
      },
      type: "object",
    },
  },
  tags: {
    connection: "main",
    permissions: { insert: "public", read: "public" },
    schema: { properties: { name: { type: "string" } }, type: "object" },
  },
  users: {
    connection: "main",
    permissions: { insert: "public", read: "public" },
    schema: { properties: { name: { type: "string" } }, type: "object" },
  },
} satisfies Record<string, TableDef>;

type Call = (method: string, path: string, body?: JsonValue) => Promise<Response>;

interface Harness {
  options: DataMountOptions;
  state: DataMountState;
  ctx: JxServerContext;
  call: Call;
}

function makeHarness(
  ctx: JxServerContext = {},
  tables: Record<string, TableDef> = TABLES,
  prepare?: (database: Database) => void,
): Harness {
  const database = new Database(":memory:");
  prepare?.(database);
  const options: DataMountOptions = {
    autoSync: true,
    connectors: {
      test: { dialect: () => createBunSqliteDialect({ database }), kind: "sqlite" },
    },
    sections: { connections: { main: { provider: "test" } }, data: tables },
  };
  const state = createDataMountState();
  const call: Call = (method, path, body) => {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = JSON_HEADERS;
    }
    const request = new Request(`http://site.test${path}`, init);
    return handleDataRequest(request, {}, options, ctx, state);
  };
  return { call, ctx, options, state };
}

/** A list of JSON rows: what list routes and `include` expansions of to-many refs return. */
function isRowList(value: unknown): value is JsonObject[] {
  return Array.isArray(value) && value.every((item) => isJsonObject(item));
}

async function json(promise: Promise<Response> | Response): Promise<JsonObject> {
  const response = await promise;
  const body = await response.json();
  if (!isJsonObject(body)) {
    throw new Error(`Expected a JSON object body, got ${JSON.stringify(body)}`);
  }
  return body;
}

async function rows(promise: Promise<Response>): Promise<JsonObject[]> {
  const response = await promise;
  const body = await response.json();
  if (!isRowList(body)) {
    throw new Error(`Expected a JSON array of rows, got ${JSON.stringify(body)}`);
  }
  return body;
}

/** The rows an `include` expanded under `field` on a fetched row. */
function includedRows(row: JsonObject, field: string): JsonObject[] {
  const value = row[field];
  if (!isRowList(value)) {
    throw new Error(`Expected include "${field}" to expand to rows, got ${JSON.stringify(value)}`);
  }
  return value;
}

/** The id the worker assigned a created row: a uuid string, or an integer on `id: "integer"`. */
function idOf(row: JsonObject): string | number {
  const { id } = row;
  if (isString(id) || isNumber(id)) {
    return id;
  }
  throw new Error(`Expected a created row with an id, got ${JSON.stringify(row)}`);
}

async function statusOf(promise: Promise<Response>): Promise<number> {
  const response = await promise;
  return response.status;
}

describe("wire contract", () => {
  test("full CRUD round-trip with coercion, timestamps, and uuid ids", async () => {
    const { call } = makeHarness();

    const created = await call("POST", "/_jx/data/comments", {
      approved: "on",
      message: "hello",
      views: "3",
    });
    expect(created.status).toBe(201);
    const row = await json(created);
    expect(row.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(row.approved).toBe(true);
    expect(row.views).toBe(3);
    expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(row.updated_at).toBe(row.created_at);

    const listed = await rows(call("GET", "/_jx/data/comments"));
    expect(listed).toHaveLength(1);
    expect(listed[0]!.message).toBe("hello");

    expect(await statusOf(call("GET", `/_jx/data/comments/${row.id}`))).toBe(200);

    const patched = await json(
      call("PATCH", `/_jx/data/comments/${row.id}`, { message: "edited" }),
    );
    expect(patched.message).toBe("edited");
    expect(patched.approved).toBe(true);

    // Delete rule is "owner" and there is no auth mount → fail-closed 401.
    expect(await statusOf(call("DELETE", `/_jx/data/comments/${row.id}`))).toBe(401);
  });

  test("filters, sort, limit, and offset flow through the query grammar", async () => {
    const { call } = makeHarness();
    for (const [message, views] of [
      ["alpha", 1],
      ["beta", 5],
      ["gamma", 9],
    ] as const) {
      await call("POST", "/_jx/data/comments", { message, views });
    }
    const filter = encodeURIComponent(JSON.stringify([{ field: "views", op: ">", value: 2 }]));
    const sort = encodeURIComponent(JSON.stringify({ field: "views", order: "desc" }));
    const filtered = await rows(call("GET", `/_jx/data/comments?filter=${filter}&sort=${sort}`));
    expect(filtered.map((r) => r.message)).toEqual(["gamma", "beta"]);

    const paged = await rows(call("GET", `/_jx/data/comments?sort=${sort}&limit=1&offset=1`));
    expect(paged.map((r) => r.message)).toEqual(["beta"]);

    const offsetOnly = await rows(call("GET", `/_jx/data/comments?sort=${sort}&offset=2`));
    expect(offsetOnly.map((r) => r.message)).toEqual(["alpha"]);

    expect(await statusOf(call("GET", "/_jx/data/comments?filter={broken"))).toBe(400);
  });

  test("route and method errors: unknown table, bad ids, wrong methods", async () => {
    const { call } = makeHarness();
    expect(await statusOf(call("GET", "/_jx/data/nope"))).toBe(404);
    expect(await statusOf(call("GET", "/_jx/data"))).toBe(404);
    expect(await statusOf(call("GET", "/_jx/data/comments/x/y"))).toBe(404);
    expect(await statusOf(call("GET", "/other/path"))).toBe(404);
    expect(await statusOf(call("PATCH", "/_jx/data/comments"))).toBe(405);
    expect(await statusOf(call("DELETE", "/_jx/data/comments"))).toBe(405);
    expect(await statusOf(call("POST", "/_jx/data/comments/some-id", {}))).toBe(405);
    expect(await statusOf(call("PUT", "/_jx/data/comments/x", {}))).toBe(405);
    expect(await statusOf(call("GET", "/_jx/data/comments/missing"))).toBe(404);
  });

  test("validation failures are 400 with issues; empty patches are rejected", async () => {
    const { call } = makeHarness();
    const invalid = await call("POST", "/_jx/data/comments", { junk: 1 });
    expect(invalid.status).toBe(400);
    const body = await json(invalid);
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);

    const created = await json(call("POST", "/_jx/data/comments", { message: "x" }));
    expect(await statusOf(call("PATCH", `/_jx/data/comments/${created.id}`, {}))).toBe(400);
    // A patch that fails type coercion is a 400 too, and names the field.
    expect(
      await statusOf(call("PATCH", `/_jx/data/comments/${created.id}`, { views: "abc" })),
    ).toBe(400);

    const harness = makeHarness();
    const rawBad = new Request("http://site.test/_jx/data/comments", {
      body: "{not json",
      headers: JSON_HEADERS,
      method: "POST",
    });
    const parsed = await handleDataRequest(rawBad, {}, harness.options, {}, harness.state);
    expect(parsed.status).toBe(400);

    /*
     * A well-formed body that does not say it is JSON is the shape a form on another site can post
     * with the visitor's cookies (`enctype="text/plain"`): refused, and nothing is written.
     */
    const count = async () => {
      const listed = await rows(harness.call("GET", "/_jx/data/comments"));
      return listed.length;
    };
    expect(await count()).toBe(0);
    for (const type of ["text/plain", "application/x-www-form-urlencoded"]) {
      const forged = new Request("http://site.test/_jx/data/comments", {
        body: JSON.stringify({ message: "forged" }),
        headers: { "Content-Type": type },
        method: "POST",
      });
      const refused = await handleDataRequest(forged, {}, harness.options, {}, harness.state);
      expect(refused.status).toBe(400);
    }
    expect(await count()).toBe(0);
    const typed = new Request("http://site.test/_jx/data/comments", {
      body: JSON.stringify({ message: "typed" }),
      headers: { "Content-Type": "application/vnd.api+json; charset=utf-8" },
      method: "POST",
    });
    const accepted = await handleDataRequest(typed, {}, harness.options, {}, harness.state);
    expect(accepted.status).toBe(201);
    expect(await count()).toBe(1);

    // The same malformed-JSON guard on the PATCH path specifically (a distinct branch from POST's).
    const rawBadPatch = new Request(`http://site.test/_jx/data/comments/${created.id}`, {
      body: "{not json",
      headers: JSON_HEADERS,
      method: "PATCH",
    });
    const parsedPatch = await handleDataRequest(
      rawBadPatch,
      {},
      harness.options,
      {},
      harness.state,
    );
    expect(parsedPatch.status).toBe(400);
  });

  test("integer-id tables parse path ids numerically", async () => {
    const tables = {
      posts: {
        connection: "main",
        id: "integer",
        permissions: { insert: "public", read: "public" },
        schema: { properties: { title: { type: "string" } }, type: "object" },
        timestamps: false,
      },
    } satisfies Record<string, TableDef>;
    const { call } = makeHarness({}, tables);
    const created = await json(call("POST", "/_jx/data/posts", { title: "first" }));
    expect(created.id).toBe(1);
    expect(await statusOf(call("GET", "/_jx/data/posts/1"))).toBe(200);
    expect(await statusOf(call("GET", "/_jx/data/posts/1.5"))).toBe(404);
    expect(await statusOf(call("GET", "/_jx/data/posts/1e3"))).toBe(404);
  });

  describe("foreign keys", () => {
    const keyed = {
      comments: {
        connection: "main",
        permissions: { delete: "public", insert: "public", read: "public", update: "public" },
        schema: {
          properties: { author: { $ref: "#/data/users" }, message: { type: "string" } },
          type: "object",
        },
      },
      users: {
        connection: "main",
        id: "integer",
        permissions: { delete: "public", insert: "public", read: "public" },
        schema: { properties: { name: { type: "string" } }, type: "object" },
      },
    } satisfies Record<string, TableDef>;

    test("a to-one include resolves onto an integer-id table", async () => {
      const { call } = makeHarness({}, keyed);
      await call("POST", "/_jx/data/users", { name: "kevin" });
      const first = await json(call("POST", "/_jx/data/comments", { author: "1", message: "a" }));
      expect(first.author_id).toBe("1");
      await call("POST", "/_jx/data/comments", { author: "1", message: "b" });
      const got = await json(call("GET", `/_jx/data/comments/${idOf(first)}?include=author`));
      expect(got.author).toMatchObject({ id: 1, name: "kevin" });
      const list = await rows(call("GET", "/_jx/data/comments?include=author"));
      expect(list.map((r) => r.author)).toEqual([got.author, got.author]);
    });

    test("a legacy text reference column still resolves", async () => {
      const { call } = makeHarness({}, keyed, (database) => {
        database.run(
          "create table users (id integer primary key autoincrement, name text, created_at text, updated_at text)",
        );
        database.run("insert into users (name) values ('kevin')");
        database.run(
          "create table comments (id text primary key, created_at text, updated_at text, message text, author_id text)",
        );
        database.run(
          "insert into comments (id, author_id, message) values ('c1', '1', 'a'), ('c2', 'zzz', 'b'), ('c3', null, 'c')",
        );
      });
      const list = await rows(call("GET", "/_jx/data/comments?include=author"));
      const byId = new Map(list.map((r) => [r.id, r.author]));
      expect(byId.get("c1")).toMatchObject({ name: "kevin" });
      expect(byId.get("c2")).toBeNull();
    });

    test("a missing referenced row is a 400, and deleting the target clears the reference", async () => {
      const { call } = makeHarness({}, keyed);
      await call("POST", "/_jx/data/users", { name: "kevin" });
      const spy = spyOn(console, "error").mockImplementation(() => {});
      const missing = await call("POST", "/_jx/data/comments", { author: "99", message: "a" });
      expect(missing.status).toBe(400);
      const missingBody = await json(missing);
      expect(missingBody.error).toBe("A reference names a row that does not exist");
      spy.mockRestore();
      const bad = await call("POST", "/_jx/data/comments", { author: "abc", message: "a" });
      expect(bad.status).toBe(400);
      const badBody = await json(bad);
      expect(badBody.error).toBe("Validation failed");
      const ok = await json(call("POST", "/_jx/data/comments", { author: "1", message: "a" }));
      expect(await statusOf(call("DELETE", "/_jx/data/users/1"))).toBe(200);
      const after = await json(call("GET", `/_jx/data/comments/${idOf(ok)}`));
      expect(after.author_id).toBeNull();
    });

    test("a cross-connection reference is stored and not expanded", async () => {
      const tables = {
        ...keyed,
        users: { ...keyed.users, connection: "cold" },
      } satisfies Record<string, TableDef>;
      const { call } = makeHarness({}, tables);
      const made = await call("POST", "/_jx/data/comments", { author: "anything", message: "a" });
      expect(made.status).toBe(201);
      const list = await rows(call("GET", "/_jx/data/comments?include=author"));
      expect(list[0]!.author_id).toBe("anything");
      expect("author" in list[0]!).toBe(false);
    });
  });

  test("junction writes replace link rows; include expands them and to-one refs", async () => {
    const { call } = makeHarness();
    const tagA = await json(call("POST", "/_jx/data/tags", { name: "a" }));
    const tagB = await json(call("POST", "/_jx/data/tags", { name: "b" }));
    const user = await json(call("POST", "/_jx/data/users", { name: "kevin" }));

    const post = await json(
      call("POST", "/_jx/data/posts", { tags: [idOf(tagA), idOf(tagB)], title: "hello" }),
    );
    const included = await json(call("GET", `/_jx/data/posts/${post.id}?include=tags`));
    const tagNames = includedRows(included, "tags")
      .map((t) => t.name)
      .toSorted();
    expect(tagNames).toEqual(["a", "b"]);

    // Replace the link set.
    await call("PATCH", `/_jx/data/posts/${post.id}`, { tags: [idOf(tagB)] });
    const after = await json(call("GET", `/_jx/data/posts/${post.id}?include=tags`));
    expect(includedRows(after, "tags").map((t) => t.name)).toEqual(["b"]);

    // To-one include: comments.author → users row; unknown include fields are ignored.
    const comment = await json(
      call("POST", "/_jx/data/comments", { author: idOf(user), message: "hi" }),
    );
    expect(comment.author_id).toBe(idOf(user));
    const withAuthor = await json(
      call("GET", `/_jx/data/comments/${comment.id}?include=author,ghost`),
    );
    expect(withAuthor.author).toMatchObject({ name: "kevin" });

    // A to-one include with no row carrying that ref: nothing to fetch, but no crash either.
    const solo = await json(call("POST", "/_jx/data/comments", { message: "no author" }));
    const withoutAuthor = await json(call("GET", `/_jx/data/comments/${solo.id}?include=author`));
    expect(withoutAuthor.author).toBeUndefined();

    // Deleting a row with live junction links cleans up those link rows too.
    expect(await statusOf(call("DELETE", `/_jx/data/posts/${post.id}`))).toBe(200);
  });

  test("a patch touching only a junction field, on a table with no timestamps, still applies", async () => {
    // With timestamps off, a patch containing only `tags` leaves the direct-column row empty —
    // The update falls back to a plain re-select instead of an (empty) UPDATE statement.
    const tables = {
      posts: {
        connection: "main",
        permissions: { insert: "public", read: "public", update: "public" },
        schema: {
          properties: {
            tags: { items: { $ref: "#/data/tags" }, type: "array" },
            title: { type: "string" },
          },
          type: "object",
        },
        timestamps: false,
      },
      tags: {
        connection: "main",
        permissions: { insert: "public", read: "public" },
        schema: { properties: { name: { type: "string" } }, type: "object" },
      },
    } satisfies Record<string, TableDef>;
    const { call } = makeHarness({}, tables);
    const tag = await json(call("POST", "/_jx/data/tags", { name: "x" }));
    const post = await json(call("POST", "/_jx/data/posts", { title: "hello" }));
    const patched = await call("PATCH", `/_jx/data/posts/${post.id}`, { tags: [idOf(tag)] });
    expect(patched.status).toBe(200);
    const after = await json(call("GET", `/_jx/data/posts/${post.id}?include=tags`));
    expect(includedRows(after, "tags").map((t) => t.name)).toEqual(["x"]);
  });

  test("Data.mount returns a memoizing fetch-style handler and projectData echoes the section", async () => {
    const database = new Database(":memory:");
    const options: DataMountOptions = {
      autoSync: true,
      connectors: { test: { dialect: () => createBunSqliteDialect({ database }), kind: "sqlite" } },
      sections: { connections: { main: { provider: "test" } }, data: TABLES },
    };
    const handler = Data.mount(options, {});
    const created = await handler(
      new Request("http://x/_jx/data/comments", {
        body: JSON.stringify({ message: "via mount" }),
        headers: JSON_HEADERS,
        method: "POST",
      }),
      {},
    );
    expect(created.status).toBe(201);

    expect(Data.projectData(TABLES)).toEqual(TABLES);
    expect(Data.projectData(null)).toEqual({});
  });

  test("unknown connections and providers are 500 config errors", async () => {
    const tables = {
      x: { connection: "ghost", permissions: { read: "public" }, schema: { type: "object" } },
      y: { connection: "badprov", permissions: { read: "public" }, schema: { type: "object" } },
    } satisfies Record<string, TableDef>;
    const options: DataMountOptions = {
      connectors: {},
      sections: {
        connections: { badprov: { provider: "nope" } },
        data: tables,
      },
    };
    const logged = spyOn(console, "error").mockImplementation(() => {});
    const missingConn = await handleDataRequest(
      new Request("http://x/_jx/data/x"),
      {},
      options,
      {},
    );
    expect(missingConn.status).toBe(500);
    const missingProv = await handleDataRequest(
      new Request("http://x/_jx/data/y"),
      {},
      options,
      {},
    );
    expect(missingProv.status).toBe(500);
    /* Which provider, env var or host failed is the owner's to read in the log, not a visitor's. */
    const body = await json(missingProv);
    expect(body.error).toBe("Connection error");
    expect(String(logged.mock.calls.at(-1))).toContain("provider");
    logged.mockRestore();
  });

  test("an error inside the action itself (not connection setup) is also a 500", async () => {
    // With autoSync off, getDb succeeds without querying; the query that fails is the read itself,
    // Which is caught by handleDataRequest's own try/catch rather than getDb's connection guard.
    const options: DataMountOptions = {
      autoSync: false,
      connectors: {
        test: {
          dialect: () =>
            createBunSqliteDialect({
              database: {
                prepare: () => {
                  throw new Error("disk I/O error");
                },
              },
            }),
          kind: "sqlite",
        },
      },
      sections: {
        connections: { main: { provider: "test" } },
        data: { comments: TABLES.comments! },
      },
    };
    const logged = spyOn(console, "error").mockImplementation(() => {});
    const response = await handleDataRequest(
      new Request("http://x/_jx/data/comments"),
      {},
      options,
      {},
    );
    expect(response.status).toBe(500);
    /* A driver's message quotes statements and constraints, which is the schema. */
    const body = await json(response);
    expect(body.error).toBe("Server error");
    expect(String(logged.mock.calls[0])).toContain("disk I/O error");
    logged.mockRestore();
  });
});

describe("fail-closed permission matrix", () => {
  test("without ctx.auth: only public rules pass; writes default closed", async () => {
    const { call } = makeHarness();
    // Drafts: read "none" → 403 even without auth; insert "authenticated" → 401 fail-closed.
    expect(await statusOf(call("GET", "/_jx/data/drafts"))).toBe(403);
    expect(await statusOf(call("POST", "/_jx/data/drafts", { body: "x" }))).toBe(401);
    expect(await statusOf(call("PATCH", "/_jx/data/drafts/1", { body: "x" }))).toBe(401);
    // Comments: update "public" passes (404 for a missing row, not 401).
    expect(await statusOf(call("PATCH", "/_jx/data/comments/nope", { message: "x" }))).toBe(404);
    // Users/tags: no rule for the action → default read public / writes none.
    expect(await statusOf(call("GET", "/_jx/data/users"))).toBe(200);
    expect(await statusOf(call("DELETE", "/_jx/data/tags/1"))).toBe(403);
    expect(await statusOf(call("PATCH", "/_jx/data/users/1", { name: "x" }))).toBe(403);
  });

  test("with ctx.auth: session and rule flow into authorize; denials carry its status", async () => {
    const seen: { rule: string; ownerField?: string }[] = [];
    const auth: JxAuthHooks = {
      authorize: async (input) => {
        seen.push({ rule: input.rule, ...(input.ownerField && { ownerField: input.ownerField }) });
        if (input.rule === "authenticated") {
          return input.session ? { allow: true } : { allow: false, status: 401 };
        }
        return { allow: false, error: "Editor role required", status: 403 };
      },
      getSession: async (request) =>
        request.headers.get("x-user") ? { role: "member", userId: "u1" } : null,
    };
    const { call, options, state } = makeHarness({ auth });

    expect(await statusOf(call("POST", "/_jx/data/drafts", { body: "x" }))).toBe(401);

    const authed = await handleDataRequest(
      new Request("http://x/_jx/data/drafts", {
        body: JSON.stringify({ body: "mine" }),
        headers: { ...JSON_HEADERS, "x-user": "u1" },
        method: "POST",
      }),
      {},
      options,
      { auth },
      state,
    );
    expect(authed.status).toBe(201);

    const roleDenied = await call("PATCH", "/_jx/data/drafts/some-id", { body: "x" });
    expect(roleDenied.status).toBe(403);
    const denial = await json(roleDenied);
    expect(denial.error).toBe("Editor role required");
    expect(seen.at(-1)!.rule).toBe("role:editor");
  });

  test("owner grants apply setColumns on insert and whereOwner scoping on reads/deletes", async () => {
    const asUser = (userId: string | null): JxAuthHooks => ({
      authorize: async (input) => {
        if (!userId) {
          return { allow: false, status: 401 };
        }
        return {
          allow: true,
          setColumns: input.action === "insert" ? { [input.ownerField!]: userId } : {},
          whereOwner: input.rule === "owner" ? { field: input.ownerField!, value: userId } : null,
        };
      },
      getSession: async () => (userId ? { userId } : null),
    });

    const tables = {
      notes: {
        connection: "main",
        ownerField: "user_id",
        permissions: { delete: "owner", insert: "authenticated", read: "owner" },
        schema: { properties: { text: { type: "string" } }, type: "object" },
      },
    } satisfies Record<string, TableDef>;
    const database = new Database(":memory:");
    const options: DataMountOptions = {
      autoSync: true,
      connectors: { test: { dialect: () => createBunSqliteDialect({ database }), kind: "sqlite" } },
      sections: { connections: { main: { provider: "test" } }, data: tables },
    };
    const state = createDataMountState();
    const callAs = (user: string | null, method: string, path: string, body?: JsonValue) => {
      const init: RequestInit = { method };
      if (body !== undefined) {
        init.body = JSON.stringify(body);
        init.headers = JSON_HEADERS;
      }
      return handleDataRequest(
        new Request(`http://x${path}`, init),
        {},
        options,
        { auth: asUser(user) },
        state,
      );
    };

    const mine = await json(callAs("alice", "POST", "/_jx/data/notes", { text: "mine" }));
    expect(mine.user_id).toBe("alice");
    await callAs("bob", "POST", "/_jx/data/notes", { text: "bobs" });

    const aliceRows = await rows(callAs("alice", "GET", "/_jx/data/notes"));
    expect(aliceRows.map((r) => r.text)).toEqual(["mine"]);

    // Bob cannot delete Alice's note: owner scoping turns it into a 404.
    expect(await statusOf(callAs("bob", "DELETE", `/_jx/data/notes/${mine.id}`))).toBe(404);
    const allowed = await callAs("alice", "DELETE", `/_jx/data/notes/${mine.id}`);
    expect(allowed.status).toBe(200);
    expect(await json(allowed)).toEqual({ ok: true });
  });
});

describe("content include", () => {
  const tables = {
    ...TABLES,
    comments: {
      ...TABLES.comments,
      schema: {
        ...TABLES.comments.schema,
        properties: {
          ...TABLES.comments.schema.properties,
          topics: { items: { $ref: "#/content/topics" }, type: "array" },
          writer: { $ref: "#/content/authors" },
        },
      },
    },
  } satisfies Record<string, TableDef>;
  const view = { content: { authors: [{ data: { name: "Jane" }, id: "jane" }] } };

  test("a to-one content include resolves from options.references", async () => {
    const harness = makeHarness({}, tables);
    harness.options.references = view;
    const made = await json(
      harness.call("POST", "/_jx/data/comments", { message: "a", writer: "jane" }),
    );
    const got = await json(harness.call("GET", `/_jx/data/comments/${made.id}?include=writer`));
    expect(got.writer).toEqual({ data: { name: "Jane" }, id: "jane" });
    const list = await rows(harness.call("GET", "/_jx/data/comments?include=writer"));
    expect(list[0]!.writer).toEqual({ data: { name: "Jane" }, id: "jane" });
  });

  test("the references function is called only when an include names a content field", async () => {
    const harness = makeHarness({}, tables);
    let calls = 0;
    harness.options.references = async () => {
      calls += 1;
      return view;
    };
    await harness.call("POST", "/_jx/data/comments", { message: "a", writer: "jane" });
    await harness.call("GET", "/_jx/data/comments?include=author");
    expect(calls).toBe(0);
    const list = await rows(harness.call("GET", "/_jx/data/comments?include=writer"));
    expect(calls).toBe(1);
    expect(list[0]!.writer).toMatchObject({ id: "jane" });
  });

  test("a missing content id resolves to null and a to-many content field keeps its ids", async () => {
    const harness = makeHarness({}, tables);
    harness.options.references = view;
    await harness.call("POST", "/_jx/data/comments", {
      message: "a",
      topics: ["t1"],
      writer: "ghost",
    });
    await harness.call("POST", "/_jx/data/comments", { message: "b" });
    const list = await rows(harness.call("GET", "/_jx/data/comments?include=writer,topics"));
    const [ghost, none] = list;
    expect(ghost!.writer).toBeNull();
    expect(ghost!.topics).toEqual(["t1"]);
    expect(none!.writer).toBeNull();
  });

  test("without a references option a content include resolves to null", async () => {
    const harness = makeHarness({}, tables);
    await harness.call("POST", "/_jx/data/comments", { message: "a", writer: "jane" });
    const list = await rows(harness.call("GET", "/_jx/data/comments?include=writer"));
    expect(list[0]!.writer).toBeNull();
  });

  test("a to-many include on a row with no links expands to an empty list", async () => {
    const { call } = makeHarness();
    const post = await json(call("POST", "/_jx/data/posts", { title: "alone" }));
    const got = await json(call("GET", `/_jx/data/posts/${post.id}?include=tags`));
    expect(got.tags).toEqual([]);
  });
});
