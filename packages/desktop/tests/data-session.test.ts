/**
 * Tests for the project-session data-surface + secrets members — the desktop twins of
 * /__studio/data/* and /__studio/secrets, delegating verbatim to @jxsuite/server/data against this
 * session's project root (plan Part 4a).
 */
import { authorized } from "./_authorized";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { isString } from "@jxsuite/schema/guards";
import { createProjectSession } from "../src/backend/project-session";
import type { ProjectSession } from "../src/backend/project-session";
import { installWorkspaceExtension } from "@jxsuite/test-support/install-extension";

/*
 * In the OS temp dir, not beside this file. These tests open a real SQLite database under the
 * fixture, and nothing closes it: the data surface delegates to @jxsuite/server/data free
 * functions that cache the connection by root, so the session has no handle to release. Windows
 * locks an open database file, so the teardown below cannot remove the directory while the test
 * process lives — and beside this file, that leftover dirtied the repo and tripped docs:verify.
 */
const TMP = join(tmpdir(), `jx-data-session-${process.pid}`);

/** An extension of the project's own, whose store is the directory `bucket/`. */
function installShelf(): void {
  const put = (path: string, content: string) => writeFileSync(join(TMP, path), content);
  mkdirSync(join(TMP, "shelf"));
  mkdirSync(join(TMP, "bucket"));
  mkdirSync(join(TMP, "pages"));
  put(
    "shelf/jx-extension.json",
    JSON.stringify({ classes: { Shelf: "./Shelf.class.json" }, name: "shelf" }),
  );
  put(
    "shelf/Shelf.class.json",
    JSON.stringify({
      $defs: { methods: { stores: { identifier: "stores", role: "stores", scope: "static" } } },
      $implementation: "./shelf.js",
      $prototype: "Class",
      project: { key: "storage" },
      title: "Shelf",
    }),
  );
  put(
    "shelf/shelf.js",
    `import { renameSync, rmSync } from "node:fs";
    const at = (path) => ${JSON.stringify(join(TMP, "bucket"))} + "/" + path;
    const file = (path) => ({ modified: "", path, revision: "1", size: 1, type: "file" });
    export class Shelf {
      static stores(section) {
        return Object.keys(section).map((name) => ({
          name, delivery: "site", variants: "site",
          capabilities: async () => ({ copy: true, move: true, write: true }),
          list: async () => ({ entries: [] }),
          derived: { prune: async () => ["_jx/a"] },
          materialize: async (path) => at(path),
          move: async (from, to) => { renameSync(at(from), at(to)); return file(to); },
          remove: async (path) => rmSync(at(path)),
          write: async (path, body) => { await Bun.write(at(path), body); return file(path); },
        }));
      }
    }`,
  );
  put("pages/index.json", JSON.stringify({ attributes: { src: "/storage/media/a.jpg" } }));
}

let session: ProjectSession;

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  mkdirSync(TMP, { recursive: true });
  // The project's own install: the app ships no extension (specs/extensions.md §3).
  installWorkspaceExtension(TMP, "@jxsuite/connector");
  writeFileSync(
    resolve(TMP, "project.json"),
    JSON.stringify(
      {
        connections: { main: { provider: "sqlite" } },
        data: {
          notes: {
            connection: "main",
            schema: { properties: { body: { type: "string" } }, type: "object" },
          },
        },
        extensions: ["@jxsuite/connector", "./shelf"],
        name: "Desktop Data Fixture",
        storage: { media: {} },
      },
      null,
      2,
    ),
    "utf8",
  );
  installShelf();
  writeFileSync(resolve(TMP, ".dev.vars"), "SEEDED=1\n", "utf8");
  session = createProjectSession(authorized(TMP));
});

afterAll(async () => {
  await session.dispose();
  /* Best-effort, and deliberately not an assertion. POSIX unlinks the tree happily; Windows holds
     the open SQLite file and answers EBUSY, which as a throw in afterAll failed the whole file
     under a name no reader could place ("(unnamed)"). The directory is in the OS temp dir for
     exactly this reason — see TMP. Closing the database is the real fix, and it belongs to
     @jxsuite/server/data rather than here. */
  try {
    rmSync(TMP, { force: true, maxRetries: 5, recursive: true, retryDelay: 50 });
  } catch {
    // The OS still holds the database; the temp dir is the OS's to reap.
  }
});

describe("without a project root", () => {
  test("every data member refuses with No project open", async () => {
    const bare = createProjectSession(null);
    expect(() => bare.dataConnections()).toThrow("No project open");
    expect(() => bare.dataConnectionTest({ connection: "main" })).toThrow("No project open");
    expect(() => bare.dataPush({})).toThrow("No project open");
    expect(() => bare.mediaStoreList({ dir: "", store: "media" })).toThrow("No project open");
    expect(() => bare.dataRows({ table: "notes" })).toThrow("No project open");
    expect(() => bare.dataInsertRow({ table: "notes", values: {} })).toThrow("No project open");
    expect(() => bare.dataUpdateRow({ pk: 1, set: {}, table: "notes" })).toThrow("No project open");
    expect(() => bare.dataDeleteRow({ pk: 1, table: "notes" })).toThrow("No project open");
    expect(() => bare.listSecrets()).toThrow("No project open");
    expect(() => bare.setSecrets({ set: { A: "1" } })).toThrow("No project open");
    await expect(bare.environment()).rejects.toThrow("No project open");
    await expect(bare.remoteSecrets({ auth: { accountId: "", token: "t" } })).rejects.toThrow(
      "No project open",
    );
    void bare.dispose();
  });
});

describe("the files of a store", () => {
  test("are described, written, read, renamed with their references, and removed", async () => {
    const data = Buffer.from("photo").toString("base64");
    expect(await session.mediaStoreInfo({ store: "media" })).toMatchObject({ delivery: "site" });
    const entry = await session.mediaStoreWrite({ data, path: "a.jpg", store: "media" });
    expect(entry?.path).toBe("a.jpg");
    expect(await session.mediaStoreRead({ path: "a.jpg", store: "media" })).toEqual({ data });
    const report = await session.mediaStoreMove({ from: "a.jpg", store: "media", to: "b.jpg" });
    expect(report.references.refsUpdated).toBe(1);
    expect(readFileSync(join(TMP, "pages/index.json"), "utf8")).toContain("/storage/media/b.jpg");
    await session.mediaStoreDelete({ path: "b.jpg", store: "media" });
    expect(existsSync(join(TMP, "bucket/b.jpg"))).toBe(false);
  });

  test("have their optimized sizes looked after", async () => {
    expect(await session.mediaStorePrune({ dryRun: true, store: "media" })).toEqual({
      paths: ["_jx/a"],
    });
    const store = { store: "media" };
    expect(await session.mediaStoreOptimizing(store)).toMatchObject({ running: false, total: 0 });
    // This store keeps its sizes in the site, so the pass ends by saying so.
    await session.mediaStoreOptimize(store);
    let pass = await session.mediaStoreOptimizing(store);
    while (pass.running) {
      await Bun.sleep(1);
      pass = await session.mediaStoreOptimizing(store);
    }
    expect(pass.error).toContain('"variants": "site"');
  });
});

describe("data surface delegation", () => {
  test("dataConnections lists the project's connections through the registry", async () => {
    const { connections } = await session.dataConnections();
    expect(connections).toHaveLength(1);
    expect(connections[0]!.name).toBe("main");
    expect(connections[0]!.isDefault).toBe(true);
    expect(connections[0]!.configured).toBe(true);
    expect(connections[0]!.connector?.kind).toBe("sqlite");
  });

  test("dataConnectionTest probes the connection", async () => {
    expect(await session.dataConnectionTest({ connection: "main" })).toEqual({ ok: true });
  });

  test("dataPush dry-runs and applies, then row CRUD round-trips", async () => {
    const dry = await session.dataPush({ connection: "main", dryRun: true });
    expect(dry.applied).toBe(false);
    expect(dry.plan.some((s) => s.kind === "createTable" && s.table === "notes")).toBe(true);

    const applied = await session.dataPush({ connection: "main" });
    expect(applied.applied).toBe(true);

    const inserted = await session.dataInsertRow({ table: "notes", values: { body: "hello" } });
    const { id } = inserted.row;
    if (!isString(id)) {
      throw new Error(`inserted row id should be a string, got ${JSON.stringify(id)}`);
    }

    const page = await session.dataRows({ table: "notes" });
    expect(page.total).toBe(1);
    expect(page.columns.find((c) => c.name === "id")?.pk).toBe(true);

    const updated = await session.dataUpdateRow({
      pk: id,
      set: { body: "edited" },
      table: "notes",
    });
    expect(updated.row.body).toBe("edited");

    expect(await session.dataDeleteRow({ pk: id, table: "notes" })).toEqual({
      ok: true,
    });
    const after = await session.dataRows({ table: "notes" });
    expect(after.total).toBe(0);
  });
});

describe("secrets delegation", () => {
  test("listSecrets returns names only; setSecrets writes .dev.vars", async () => {
    expect(await session.listSecrets()).toEqual({ names: ["SEEDED"] });
    const result = await session.setSecrets({ set: { NEW_KEY: "value" } });
    expect(result).toEqual({ names: ["SEEDED", "NEW_KEY"], ok: true });
    const text = readFileSync(resolve(TMP, ".dev.vars"), "utf8");
    expect(text).toBe("SEEDED=1\nNEW_KEY=value\n");
  });
});

describe("environment delegation (extensions.md §13.2)", () => {
  test("environment lists what the project needs", async () => {
    const { vars } = await session.environment();
    expect(Array.isArray(vars)).toBe(true);
  });

  test("remoteSecrets refuses a project not built for Cloudflare, naming why", async () => {
    const auth = { accountId: "0123456789abcdef0123456789abcdef", token: "t" };
    await expect(session.remoteSecrets({ auth })).rejects.toThrow("not built for Cloudflare");
    await expect(session.remoteSecrets({ auth, patch: { set: { A: "1" } } })).rejects.toThrow(
      "not built for Cloudflare",
    );
  });
});
