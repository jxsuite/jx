/**
 * Connector-mounts.test.ts — generic host plumbing for extension server mounts (plan Part 4a)
 *
 * Exercises, with the real @jxsuite/connector extension: worker generation (mount imports, order,
 * shared ctx, inlined section manifest, ASSETS fallthrough), the static-adapter build error, the
 * generic `lower` capability at the prototype-resolver timing skip, `jx db push` (dry-run,
 * --connection filter, .dev.vars env, wrangler bindings), and the `schemas.fields` manifest
 * convention flowing into the emitted project schema.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileSiteServer } from "../src/targets/compile-server";
import { buildProjectExtensionRegistry } from "../src/site/format-host";
import { resolvePrototypes } from "../src/site/prototype-resolver";
import { buildSite } from "../src/site/site-build";
import { dbPush, projectEnv, readDevVars } from "../src/site/db-push";
import { loadProjectSections } from "../src/site/project-sections";
import { discoverPages, expandDynamicRoutes } from "../src/site/pages-discovery";
import { writeProjectSchemas } from "../src/site/schema-command";
import type { TableDef } from "@jxsuite/connector/types";
import type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import type { JsonObject, JsonValue, JxDocument, ProjectConfig } from "@jxsuite/schema/types";

const TMP = resolve(import.meta.dir, "__test-connector-mounts__");

function writeFile(relPath: string, content: JsonValue) {
  const abs = resolve(TMP, relPath);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  writeFileSync(abs, isString(content) ? content : JSON.stringify(content, null, 2), "utf8");
}

/** A state entry as resolvePrototypes left it (lowered or untouched), read as a JSON object. */
function resolvedEntry(doc: JxDocument, key: string): JsonObject {
  const entry = doc.state?.[key];
  if (!isJsonObject(entry)) {
    throw new Error(`Expected state.${key} to be an object after resolvePrototypes`);
  }
  return entry;
}

/** A `fetch` that answers through `answer`, with the global's own `preconnect` beside it. */
function fetchDouble(
  answer: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return Object.assign(answer, { preconnect: fetch.preconnect });
}

const PROJECT = {
  build: { adapter: "cloudflare-workers", format: "directory", outDir: "./dist" },
  connections: {
    main: { binding: "DB", databaseId: "d1-uuid", provider: "d1" },
  },
  data: {
    comments: {
      connection: "main",
      permissions: { insert: "public", read: "public" },
      schema: {
        properties: { message: { type: "string" } },
        required: ["message"],
        type: "object",
      },
    },
  },
  extensions: ["@jxsuite/parser", "@jxsuite/connector"],
  name: "Connector Mounts",
} satisfies ProjectConfig;

let registry: ExtensionRegistry;

beforeAll(async () => {
  rmSync(TMP, { force: true, recursive: true });
  writeFile("project.json", PROJECT);
  writeFile("pages/index.json", {
    children: [{ tagName: "h1", textContent: "Comments" }],
    state: {
      addComment: { $prototype: "TableInsert", table: "comments", timing: "client" },
      comments: {
        $prototype: "TableQuery",
        filter: { approved: true },
        table: "comments",
        timing: "client",
      },
    },
    tagName: "main",
  });
  registry = await buildProjectExtensionRegistry(TMP, PROJECT);
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

// ─── compileSiteServer mounts emission ───────────────────────────────────────

describe("compileSiteServer with mounts", () => {
  const mounts = [
    {
      basePath: "/_jx/data",
      className: "Data",
      module: "@jxsuite/connector/worker",
      options: { basePath: "/_jx/data", sections: { data: { comments: {} } } },
      order: 20,
    },
    {
      basePath: "/_jx/auth",
      className: "Auth",
      module: "@acme/auth/worker",
      options: { basePath: "/_jx/auth", sections: {} },
      order: 10,
    },
  ];
  const connectors = [{ className: "D1", module: "@jxsuite/connector/d1", provider: "d1" }];

  test("emits static imports, ordered mounts over one ctx, and app.all wrappers", () => {
    const source = compileSiteServer([], { adapter: "cloudflare-workers", connectors, mounts })!;
    expect(source).toContain("import { Data } from '@jxsuite/connector/worker'");
    expect(source).toContain("import { Auth } from '@acme/auth/worker'");
    expect(source).toContain("import { D1 } from '@jxsuite/connector/d1'");
    expect(source).toContain("const jxCtx = {}");
    expect(source).toContain(`const jxConnectors = { "d1": D1 }`);

    // Auth (order 10) mounts before Data (order 20), sharing jxCtx.
    const authAt = source.indexOf("Auth.mount(");
    const dataAt = source.indexOf("Data.mount(");
    expect(authAt).toBeGreaterThan(-1);
    expect(dataAt).toBeGreaterThan(authAt);
    expect(source).toContain("connectors: jxConnectors }, jxCtx)");

    // Wrappers registered before the ASSETS fallthrough, with the inlined JSON options.
    expect(source).toContain("app.all('/_jx/data/*', (c) => jxMount1(c.req.raw, c.env))");
    expect(source).toContain("app.all('/_jx/auth/*', (c) => jxMount0(c.req.raw, c.env))");
    expect(source).toContain(`"sections":{"data":{"comments":{}}}`);
    const mountAt = source.indexOf("app.all('/_jx/data/*'");
    const assetsAt = source.indexOf("app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw))");
    expect(assetsAt).toBeGreaterThan(mountAt);
  });

  test("publishes each server entry on jxCtx under its state keys, before any mount", () => {
    const source = compileSiteServer(
      [
        {
          exportName: "record",
          src: "./pages/orders.server.js",
          stateKeys: ["pages/shop.json#/state/record", "pages/till.json#/state/record"],
        },
        { exportName: "unhooked", src: "./x.js" },
      ],
      { adapter: "cloudflare-workers", connectors, mounts },
    )!;
    expect(source).toContain(
      'jxCtx.actions = new Map([["pages/shop.json#/state/record", async (args, env) => { await record(args, env) }], ' +
        '["pages/till.json#/state/record", async (args, env) => { await record(args, env) }]])',
    );
    expect(source.indexOf("jxCtx.actions")).toBeLessThan(source.indexOf("Auth.mount("));
    const keyless = compileSiteServer([{ exportName: "x", src: "./x.js" }], { mounts })!;
    expect(keyless).not.toContain("jxCtx.actions");
  });

  test("mounts registered before /_jx/server routes; entries-only output unchanged", () => {
    const source = compileSiteServer([{ exportName: "doThing", src: "./components/x.js" }], {
      adapter: "cloudflare-workers",
      connectors,
      mounts,
    })!;
    const mountAt = source.indexOf("app.all('/_jx/data/*'");
    const serverFnAt = source.indexOf("app.post('/_jx/server/doThing'");
    expect(mountAt).toBeGreaterThan(-1);
    expect(serverFnAt).toBeGreaterThan(mountAt);

    // No mounts → no mount block, same as before this feature.
    const plain = compileSiteServer([{ exportName: "doThing", src: "./x.js" }], {
      adapter: "cloudflare-workers",
    })!;
    expect(plain).not.toContain("jxCtx");
    expect(compileSiteServer([], {})).toBeNull();

    // Mounts alone (no server entries, no adapter) still produce a worker.
    const mountsOnly = compileSiteServer([], { mounts })!;
    expect(mountsOnly).toContain("Data.mount(");
  });
});

// ─── buildSite integration ───────────────────────────────────────────────────

describe("buildSite with the connector extension", () => {
  test("generates a self-contained bundled dist/worker.js with the data mount", async () => {
    const result = await buildSite(TMP, { clean: true });
    expect(result.errors).toEqual([]);

    const workerPath = resolve(TMP, "dist/worker.js");
    expect(existsSync(workerPath)).toBe(true);
    const worker = readFileSync(workerPath, "utf8");
    // Behavioral surface survives bundling: mount route, inlined manifest, asset fallthrough.
    expect(worker).toContain("/_jx/data/*");
    expect(worker).toContain("d1-uuid");
    expect(worker).toContain("connections");
    expect(worker).toContain("ASSETS.fetch");
    // Self-contained (compiler.md §12): no unresolved workspace/hono imports remain — kysely,
    // The mount module, and hono are inlined, so dist deploys without node_modules.
    expect(worker).not.toMatch(/from\s*["']@jxsuite\//);
    expect(worker).not.toMatch(/from\s*["']hono["']/);
    expect(worker).not.toMatch(/from\s*["']kysely["']/);
    // `Data.resolvePaths` loads the node reader through an opaque specifier, so it stays out.
    expect(worker).not.toContain("must name a data table");
    // Cold-bundles kysely + hono via Bun.build (~1s+ unloaded); headroom over the 5s default so a
    // Heavily parallel `bun test --isolate` run can't time it out under filesystem load.
  }, 30_000);

  test("the worker inlines the referenced content entries' id and data, and nothing else", async () => {
    const dir = `${TMP}-references`;
    rmSync(dir, { force: true, recursive: true });
    try {
      writeFile(`${dir}/project.json`, {
        ...PROJECT,
        content: {
          authors: {
            format: "Markdown",
            schema: { properties: { name: { type: "string" } }, type: "object" },
            source: "./content/authors/",
          },
          posts: {
            format: "Markdown",
            schema: { properties: { title: { type: "string" } }, type: "object" },
            source: "./content/posts/",
          },
        },
        data: {
          comments: {
            connection: "main",
            permissions: { insert: "public", read: "public" },
            schema: {
              properties: { message: { type: "string" }, writer: { $ref: "#/content/authors" } },
              type: "object",
            },
          },
        },
      });
      writeFile(
        `${dir}/content/authors/jane.md`,
        "---\nname: Quillfeather Jane\n---\n\nBodyline about marmalade harvests.\n",
      );
      writeFile(
        `${dir}/content/posts/one.md`,
        "---\ntitle: Unreferenced Walrus Title\n---\n\nSome text.\n",
      );
      writeFile(`${dir}/pages/index.json`, { tagName: "main" });
      const result = await buildSite(dir, { clean: true });
      expect(result.errors).toEqual([]);
      const worker = readFileSync(resolve(dir, "dist/worker.js"), "utf8");
      expect(worker).toContain("Quillfeather Jane");
      expect(worker).not.toContain("marmalade");
      expect(worker).not.toContain("Walrus");
      // The raw content section rides in `sections`, so the key is there; its entries are not.
      expect(worker).toContain("posts");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }, 30_000);

  test("static adapter + data tables is a clear build error", async () => {
    const staticDir = `${TMP}-static`;
    rmSync(staticDir, { force: true, recursive: true });
    try {
      mkdirSync(resolve(staticDir, "pages"), { recursive: true });
      writeFileSync(
        resolve(staticDir, "project.json"),
        JSON.stringify({ ...PROJECT, build: { format: "directory", outDir: "./dist" } }),
        "utf8",
      );
      writeFileSync(resolve(staticDir, "pages/index.json"), JSON.stringify({ tagName: "main" }));
      await expect(buildSite(staticDir, {})).rejects.toThrow(
        /dynamic section\(s\) "data".*adapter/s,
      );
    } finally {
      rmSync(staticDir, { force: true, recursive: true });
    }
  });

  test("a null or empty data section activates no mount, so a static build succeeds", async () => {
    const dir = `${TMP}-empty-data`;
    try {
      for (const data of [null, {}]) {
        rmSync(dir, { force: true, recursive: true });
        mkdirSync(resolve(dir, "pages"), { recursive: true });
        writeFileSync(
          resolve(dir, "project.json"),
          JSON.stringify({ ...PROJECT, build: { format: "directory", outDir: "./dist" }, data }),
          "utf8",
        );
        writeFileSync(resolve(dir, "pages/index.json"), JSON.stringify({ tagName: "main" }));
        await buildSite(dir, {});
        expect(existsSync(resolve(dir, "dist/worker.js"))).toBe(false);
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("a server-mount class declaring no server.module fails the build before dist/ is touched", async () => {
    const dir = `${TMP}-no-server-module`;
    rmSync(dir, { force: true, recursive: true });
    try {
      mkdirSync(resolve(dir, "ext"), { recursive: true });
      mkdirSync(resolve(dir, "pages"), { recursive: true });
      writeFileSync(
        resolve(dir, "ext/jx-extension.json"),
        JSON.stringify({ classes: { NoModule: "./NoModule.class.json" }, name: "no-module-ext" }),
      );
      // No `project` block: an unconditionally active mount (site-build.ts's activeMounts filter
      // Treats a class owning no project section as always active), so the missing module is
      // Reached without a project section to configure.
      writeFileSync(
        resolve(dir, "ext/NoModule.class.json"),
        JSON.stringify({ server: { basePath: "/_jx/x" }, title: "NoModule" }),
      );
      writeFileSync(
        resolve(dir, "project.json"),
        JSON.stringify({
          build: { adapter: "cloudflare-workers", outDir: "./dist" },
          extensions: ["./ext"],
          name: "No Module",
        }),
      );
      writeFileSync(resolve(dir, "pages/index.json"), JSON.stringify({ tagName: "main" }));
      mkdirSync(resolve(dir, "dist"), { recursive: true });
      writeFileSync(resolve(dir, "dist/keep.txt"), "previous build");
      // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
      await expect(buildSite(dir, {})).rejects.toThrow(
        /Extension class "NoModule" mounts \/_jx\/x but declares no server\.module/,
      );
      expect(existsSync(resolve(dir, "dist/keep.txt"))).toBe(true);
      expect(existsSync(resolve(dir, "dist/index.html"))).toBe(false);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("a store's provider is never imported by the worker", async () => {
    const dir = `${TMP}-store-provider`;
    rmSync(dir, { force: true, recursive: true });
    mkdirSync(resolve(dir, "pages"), { recursive: true });
    try {
      const store = { bucket: "acme", delivery: "site", provider: "s3" };
      const storage = { media: { ...store, accessKeyIdEnv: "K", secretAccessKeyEnv: "S" } };
      const extensions = [...PROJECT.extensions, "@jxsuite/storage", "@jxsuite/storage-s3"];
      writeFileSync(
        resolve(dir, "project.json"),
        JSON.stringify({ ...PROJECT, extensions, storage }),
      );
      writeFileSync(resolve(dir, "pages/index.json"), JSON.stringify({ tagName: "main" }));
      const result = await buildSite(dir, { clean: true });
      expect(result.errors).toEqual([]);
      const worker = readFileSync(resolve(dir, "dist/worker.js"), "utf8");
      expect(worker).not.toMatch(/AWS4-HMAC-SHA256|class S3\b/);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("a connector class declaring no connector.module is a clear build error", async () => {
    const dir = `${TMP}-no-connector-module`;
    rmSync(dir, { force: true, recursive: true });
    try {
      mkdirSync(resolve(dir, "ext"), { recursive: true });
      mkdirSync(resolve(dir, "pages"), { recursive: true });
      writeFileSync(
        resolve(dir, "ext/jx-extension.json"),
        JSON.stringify({
          classes: {
            BrokenConn: "./BrokenConn.class.json",
            ServerThing: "./ServerThing.class.json",
          },
          name: "no-conn-module-ext",
        }),
      );
      // ServerThing owns the "thing" project section and gives it a valid module, so it is the
      // Active mount that lets buildMountSpecs reach the connector loop; BrokenConn is the
      // Provider "thing.entry1" names, and it is the one missing a module.
      writeFileSync(
        resolve(dir, "ext/ServerThing.class.json"),
        JSON.stringify({
          project: { key: "thing" },
          server: { basePath: "/_jx/thing", module: "virtual:server-thing" },
          title: "ServerThing",
        }),
      );
      writeFileSync(
        resolve(dir, "ext/BrokenConn.class.json"),
        JSON.stringify({ connector: { provider: "broken-provider" }, title: "BrokenConn" }),
      );
      writeFileSync(
        resolve(dir, "project.json"),
        JSON.stringify({
          build: { adapter: "cloudflare-workers", outDir: "./dist" },
          extensions: ["./ext"],
          name: "No Connector Module",
          thing: { entry1: { provider: "broken-provider" } },
        }),
      );
      writeFileSync(resolve(dir, "pages/index.json"), JSON.stringify({ tagName: "main" }));
      mkdirSync(resolve(dir, "dist"), { recursive: true });
      writeFileSync(resolve(dir, "dist/keep.txt"), "previous build");
      // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
      await expect(buildSite(dir, {})).rejects.toThrow(
        /Connector class "BrokenConn": connector\.module .* is required/,
      );
      expect(existsSync(resolve(dir, "dist/keep.txt"))).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("a local extension's project-relative server.module is bundled into the worker", async () => {
    const dir = `${TMP}-local-module`;
    rmSync(dir, { force: true, recursive: true });
    try {
      mkdirSync(resolve(dir, "ext"), { recursive: true });
      mkdirSync(resolve(dir, "pages"), { recursive: true });
      writeFileSync(
        resolve(dir, "ext/jx-extension.json"),
        JSON.stringify({ classes: { Hello: "./Hello.class.json" }, name: "hello-ext" }),
      );
      writeFileSync(
        resolve(dir, "ext/Hello.class.json"),
        JSON.stringify({
          $implementation: "./hello.js",
          methods: { mount: { role: "mount", static: true, timing: ["server"] } },
          server: { basePath: "/_jx/hello", module: "./ext/hello.js" },
          title: "Hello",
        }),
      );
      writeFileSync(
        resolve(dir, "ext/hello.js"),
        'export const Hello = { mount() { return async () => new Response("jx-hello-marker"); } };\n',
      );
      writeFileSync(
        resolve(dir, "project.json"),
        JSON.stringify({
          build: { adapter: "cloudflare-workers", outDir: "./dist" },
          extensions: ["./ext"],
          name: "Local Module",
        }),
      );
      writeFileSync(resolve(dir, "pages/index.json"), JSON.stringify({ tagName: "main" }));
      const result = await buildSite(dir, {});
      expect(result.errors).toEqual([]);
      const worker = readFileSync(resolve(dir, "dist/worker.js"), "utf8");
      expect(worker).toContain("/_jx/hello/*");
      expect(worker).toContain("jx-hello-marker");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }, 30_000);
});

// ─── Generic lower capability ────────────────────────────────────────────────

describe("prototype-resolver lower", () => {
  function writeLocalTableQuery() {
    writeFile("local/table-query.class.json", {
      $implementation: "./table-query.js",
      title: "TableQuery",
    });
    writeFile(
      "local/table-query.js",
      "export class TableQuery { constructor(c) { this.table = c.table; } resolve() { return { local: true, table: this.table }; } }\n",
    );
  }

  test("a project-local imports entry named like a lowering class keeps its own class at every timing", async () => {
    writeLocalTableQuery();
    const doc: JxDocument = {
      imports: { TableQuery: "./local/table-query.class.json" },
      state: {
        client: { $prototype: "TableQuery", table: "comments", timing: "client" },
        compiler: { $prototype: "TableQuery", table: "comments", timing: "compiler" },
        server: { $prototype: "TableQuery", table: "comments", timing: "server" },
        unset: { $prototype: "TableQuery", table: "comments" },
      },
      tagName: "main",
    };
    const clientBefore = structuredClone(doc.state?.client);
    const serverBefore = structuredClone(doc.state?.server);
    await resolvePrototypes(doc, {}, TMP, { config: PROJECT, registry });
    expect(doc.state?.client).toEqual(clientBefore);
    expect(doc.state?.server).toEqual(serverBefore);
    expect(doc.state?.compiler).toEqual({ local: true, table: "comments", timing: "compiler" });
    expect(doc.state?.unset).toEqual({ local: true, table: "comments" });
  });

  test("an entry's own $src naming another class file is not lowered", async () => {
    writeLocalTableQuery();
    const doc: JxDocument = {
      state: {
        q: {
          $prototype: "TableQuery",
          $src: "./local/table-query.class.json",
          table: "comments",
          timing: "client",
        },
      },
      tagName: "main",
    };
    const before = structuredClone(doc.state?.q);
    await resolvePrototypes(doc, {}, TMP, { config: PROJECT, registry });
    expect(doc.state?.q).toEqual(before);
  });

  test("an imports entry naming the manifest class's own descriptor still lowers", async () => {
    const doc: JxDocument = {
      imports: { TableQuery: "@jxsuite/connector/TableQuery.class.json" },
      state: { q: { $prototype: "TableQuery", table: "comments", timing: "client" } },
      tagName: "main",
    };
    await resolvePrototypes(doc, {}, TMP, { config: PROJECT, registry });
    const q = resolvedEntry(doc, "q");
    expect(q.$prototype).toBe("Request");
    expect(q.url).toStartWith("/_jx/data/comments");
  });

  test("a declared class that does not resolve is not lowered", async () => {
    const doc: JxDocument = {
      state: {
        q: {
          $prototype: "TableQuery",
          $src: "./local/missing.class.json",
          table: "comments",
          timing: "client",
        },
      },
      tagName: "main",
    };
    const before = structuredClone(doc.state?.q);
    await resolvePrototypes(doc, {}, TMP, { config: PROJECT, registry });
    expect(doc.state?.q).toEqual(before);
  });

  test("TableQuery lowers to a Request def; actions lower to Function defs", async () => {
    const doc: JxDocument = {
      state: {
        addComment: { $prototype: "TableInsert", table: "comments", timing: "client" },
        comments: {
          $prototype: "TableQuery",
          filter: { approved: true },
          table: "comments",
          timing: "client",
        },
        entry: {
          $prototype: "TableEntry",
          id: { $ref: "#/$params/id" },
          table: "comments",
          timing: "client",
        },
      },
      tagName: "main",
    };

    await resolvePrototypes(doc, { _pathParams: { id: "row-1" } }, TMP, {
      config: PROJECT,
      registry,
    });

    const comments = resolvedEntry(doc, "comments");
    expect(comments.$prototype).toBe("Request");
    expect(comments.timing).toBe("client");
    expect(comments.url).toStartWith("/_jx/data/comments?filter=");
    expect(comments.url).toContain("_v=${(state._v || 0)}");

    const entry = resolvedEntry(doc, "entry");
    expect(entry.url).toStartWith("/_jx/data/comments/row-1");

    const action = resolvedEntry(doc, "addComment");
    expect(action.$prototype).toBe("Function");
    expect(action.parameters).toEqual(["event"]);
    expect(action.body).toContain('fetch("/_jx/data/comments"');
    expect(action.body).toContain("state._v = (state._v || 0) + 1;");
  });

  test("timing: 'compiler' bakes through the normal resolve path (registry class, real sqlite)", async () => {
    const bakeDir = `${TMP}-bake`;
    rmSync(bakeDir, { force: true, recursive: true });
    try {
      mkdirSync(bakeDir, { recursive: true });
      const bakeTables = {
        comments: {
          connection: "main",
          permissions: { insert: "public", read: "public" },
          schema: { properties: { message: { type: "string" } }, type: "object" },
        },
      } satisfies Record<string, TableDef>;
      const bakeConfig = {
        connections: { main: { provider: "sqlite" } },
        data: bakeTables,
        extensions: ["@jxsuite/parser", "@jxsuite/connector"],
        name: "Bake",
      } satisfies ProjectConfig;
      writeFileSync(resolve(bakeDir, "project.json"), JSON.stringify(bakeConfig), "utf8");
      const bakeRegistry = await buildProjectExtensionRegistry(bakeDir, bakeConfig);

      // Seed a row through the connector's own deploy + data mount machinery.
      const { Sqlite } = await import("@jxsuite/connector/sqlite");
      const env = { JX_PROJECT_ROOT: bakeDir };
      await Sqlite.deploySchema(bakeTables, { $name: "main", provider: "sqlite" }, { env });
      const { handleDataRequest } = await import("@jxsuite/connector/worker");
      const seeded = await handleDataRequest(
        new Request("http://x/_jx/data/comments", {
          body: JSON.stringify({ message: "baked" }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        }),
        env,
        {
          connectors: { sqlite: Sqlite },
          sections: {
            connections: { main: { provider: "sqlite" } },
            data: bakeTables,
          },
        },
        {},
      );
      expect(seeded.status).toBe(201);

      const doc: JxDocument = {
        state: {
          comments: { $prototype: "TableQuery", table: "comments", timing: "compiler" },
        },
        tagName: "main",
      };
      await resolvePrototypes(doc, {}, bakeDir, {
        config: bakeConfig,
        registry: bakeRegistry,
      });
      const baked = doc.state!.comments;
      expect(Array.isArray(baked)).toBe(true);
      expect(baked).toHaveProperty(["0", "message"], "baked");
    } finally {
      rmSync(bakeDir, { force: true, recursive: true });
    }
  });

  test("a table $paths source expands one route per row through the real connector", async () => {
    const pathsDir = `${TMP}-paths`;
    rmSync(pathsDir, { force: true, recursive: true });
    try {
      mkdirSync(resolve(pathsDir, "pages/products"), { recursive: true });
      const pathTables = {
        products: {
          connection: "main",
          permissions: { insert: "public", read: "public" },
          schema: { properties: { name: { type: "string" } }, type: "object" },
        },
      } satisfies Record<string, TableDef>;
      const pathsConfig = {
        connections: { main: { provider: "sqlite" } },
        data: pathTables,
        extensions: ["@jxsuite/parser", "@jxsuite/connector"],
        name: "Paths",
      } satisfies ProjectConfig;
      writeFileSync(resolve(pathsDir, "project.json"), JSON.stringify(pathsConfig), "utf8");
      writeFileSync(
        resolve(pathsDir, "pages/products/[id].json"),
        JSON.stringify({ $paths: { table: "products" }, tagName: "main" }),
        "utf8",
      );
      const pathsRegistry = await buildProjectExtensionRegistry(pathsDir, pathsConfig);

      const { Sqlite } = await import("@jxsuite/connector/sqlite");
      const env = { JX_PROJECT_ROOT: pathsDir };
      await Sqlite.deploySchema(pathTables, { $name: "main", provider: "sqlite" }, { env });
      const { handleDataRequest } = await import("@jxsuite/connector/worker");
      const created: string[] = [];
      for (const name of ["Widget", "Gadget"]) {
        const response = await handleDataRequest(
          new Request("http://x/_jx/data/products", {
            body: JSON.stringify({ name }),
            headers: { "Content-Type": "application/json" },
            method: "POST",
          }),
          env,
          {
            connectors: { sqlite: Sqlite },
            sections: { connections: pathsConfig.connections, data: pathTables },
          },
          {},
        );
        expect(response.status).toBe(201);
        const body: JsonValue = await response.json();
        created.push(String(isJsonObject(body) ? body.id : ""));
      }

      const sections = await loadProjectSections(pathsDir, pathsConfig, pathsRegistry);
      const routes = await discoverPages(resolve(pathsDir, "pages"), pathsRegistry.formats);
      const errors: string[] = [];
      const expanded = await expandDynamicRoutes(
        routes,
        pathsDir,
        sections,
        pathsRegistry,
        pathsConfig,
        null,
        { env: projectEnv(pathsDir), errors },
      );
      expect(errors).toEqual([]);
      const urls = expanded.map((r) => r.urlPattern).toSorted();
      const want = created.map((id) => `/products/${id}`).toSorted();
      expect(urls).toEqual(want);
      const dates = expanded.map((r) => Date.parse(String(r.sourceMtime)));
      expect(dates.some((date) => Number.isNaN(date))).toBe(false);

      // An unknown table is a collected route error, not a thrown build.
      writeFileSync(
        resolve(pathsDir, "pages/products/[id].json"),
        JSON.stringify({ $paths: { table: "ghost" }, tagName: "main" }),
        "utf8",
      );
      const failures: string[] = [];
      const none = await expandDynamicRoutes(
        routes,
        pathsDir,
        sections,
        pathsRegistry,
        pathsConfig,
        null,
        { env: projectEnv(pathsDir), errors: failures },
      );
      expect(none).toEqual([]);
      expect(failures).toEqual([
        'Dynamic route /products/:id: $paths could not be expanded: unknown table "ghost" (no data section entry)',
      ]);
    } finally {
      rmSync(pathsDir, { force: true, recursive: true });
    }
  });

  test("unreachable databases bake to [] with a warning, never a failed build", async () => {
    // D1 with no binding and no CLOUDFLARE_API_TOKEN: the SSG bake degrades to an empty result.
    const doc: JxDocument = {
      state: {
        comments: { $prototype: "TableQuery", table: "comments", timing: "compiler" },
      },
      tagName: "main",
    };
    const cleanEnv = { ...process.env };
    delete process.env.CLOUDFLARE_API_TOKEN;
    try {
      await resolvePrototypes(doc, {}, TMP, { config: PROJECT, registry });
    } finally {
      process.env = cleanEnv;
    }
    expect(doc.state!.comments).toEqual([]);
  });

  test("defs without a registry lower capability are left for their pipelines", async () => {
    const doc: JxDocument = {
      state: { thing: { $prototype: "NotRegistered", timing: "client" } },
      tagName: "main",
    };
    await resolvePrototypes(doc, {}, TMP, { config: PROJECT, registry });
    expect(resolvedEntry(doc, "thing").$prototype).toBe("NotRegistered");
  });

  test("a lower() capability that throws fails, naming the entry", async () => {
    const boomDir = `${TMP}-boom`;
    rmSync(boomDir, { force: true, recursive: true });
    try {
      mkdirSync(resolve(boomDir, "ext"), { recursive: true });
      writeFileSync(
        resolve(boomDir, "ext/jx-extension.json"),
        JSON.stringify({ classes: { Boom: "./Boom.class.json" }, name: "boom-ext" }),
      );
      writeFileSync(
        resolve(boomDir, "ext/Boom.class.json"),
        JSON.stringify({
          $defs: { methods: { lower: { identifier: "lower", role: "lower", scope: "static" } } },
          $implementation: "./boom.js",
          title: "Boom",
        }),
      );
      writeFileSync(
        resolve(boomDir, "ext/boom.js"),
        `export class Boom {\n  static lower() {\n    throw new Error("lower failed");\n  }\n}\n`,
      );
      const boomConfig: ProjectConfig = { extensions: ["./ext"], name: "Boom Project" };
      const boomRegistry = await buildProjectExtensionRegistry(boomDir, boomConfig);

      const doc: JxDocument = {
        state: { result: { $prototype: "Boom", timing: "server" } },
        tagName: "main",
      };
      let message = "";
      try {
        await resolvePrototypes(doc, {}, boomDir, {
          config: boomConfig,
          registry: boomRegistry,
        });
      } catch (error) {
        message = errorMessage(error);
      }
      expect(message).toBe(
        'state entry "result" ($prototype "Boom"): its class could not lower it: lower failed',
      );
      // The def is left exactly as it was.
      expect(resolvedEntry(doc, "result").$prototype).toBe("Boom");
    } finally {
      rmSync(boomDir, { force: true, recursive: true });
    }
  });
});

// ─── jx db push ──────────────────────────────────────────────────────────────

describe("dbPush", () => {
  test("dry-run compiles statements through the D1 HTTP dialect without applying", async () => {
    const sqls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchDouble(async (_input, init) => {
      const body: JsonValue = JSON.parse(String(init?.body));
      if (!isJsonObject(body) || !isString(body.sql)) {
        throw new Error("Expected a D1 HTTP query body carrying `sql`");
      }
      sqls.push(body.sql);
      return Response.json({ result: [{ meta: {}, results: [], success: true }], success: true });
    });
    try {
      writeFile(".dev.vars", 'CLOUDFLARE_API_TOKEN="tok"\nCLOUDFLARE_ACCOUNT_ID=acct\n# comment\n');
      const { results, sections, bindingsPatched } = await dbPush(TMP, { dryRun: true });
      expect(results).toHaveLength(1);
      const [main] = results;
      expect(main!.connection).toBe("main");
      expect(main!.provider).toBe("d1");
      expect(main!.tables).toEqual(["comments"]);
      expect(main!.applied).toBe(false);
      expect(main!.statements.some((s) => s.startsWith('create table "comments"'))).toBe(true);
      expect(sections).toEqual([]);
      expect(bindingsPatched).toBe(false);
      expect(sqls.some((s) => s.startsWith("create table"))).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("apply patches wrangler.jsonc with the connector's binding fragments", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchDouble(async () =>
      Response.json({
        result: [{ meta: {}, results: [], success: true }],
        success: true,
      }),
    );
    try {
      writeFile(
        "wrangler.jsonc",
        JSON.stringify({ compatibility_date: "2026-01-01", name: "site" }, null, "\t"),
      );
      const { results, sections, bindingsPatched, wranglerPath } = await dbPush(TMP, {
        connection: "main",
      });
      expect(results[0]!.applied).toBe(true);
      expect(sections).toEqual([]);
      expect(bindingsPatched).toBe(true);
      const wrangler: JsonValue = JSON.parse(readFileSync(wranglerPath!, "utf8"));
      expect(wrangler).toHaveProperty("name", "site");
      expect(wrangler).toHaveProperty("d1_databases", [
        { binding: "DB", database_id: "d1-uuid", database_name: "main" },
      ]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("--connection validates the name and readDevVars parses the file", async () => {
    await expect(dbPush(TMP, { connection: "ghost" })).rejects.toThrow(
      'Unknown connection "ghost"',
    );
    const vars = readDevVars(TMP);
    expect(vars).toEqual({ CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "tok" });
    expect(readDevVars(`${TMP}/nope`)).toEqual({});
  });

  test("projectEnv lays .dev.vars over the process environment and names the project root", () => {
    const env = projectEnv(TMP);
    expect(env["CLOUDFLARE_API_TOKEN"]).toBe("tok");
    expect(env["JX_PROJECT_ROOT"]).toBe(TMP);
    expect(env["PATH"]).toBe(process.env["PATH"]);
  });

  test("a project without connections fails with guidance", async () => {
    const emptyDir = `${TMP}-empty`;
    rmSync(emptyDir, { force: true, recursive: true });
    try {
      mkdirSync(emptyDir, { recursive: true });
      writeFileSync(
        resolve(emptyDir, "project.json"),
        JSON.stringify({ extensions: ["@jxsuite/connector"], name: "Empty" }),
        "utf8",
      );
      await expect(dbPush(emptyDir, {})).rejects.toThrow('no "connections" section');
    } finally {
      rmSync(emptyDir, { force: true, recursive: true });
    }
  });

  test("a connection naming an unenabled provider fails with guidance", async () => {
    const noProviderDir = `${TMP}-no-provider`;
    rmSync(noProviderDir, { force: true, recursive: true });
    try {
      mkdirSync(noProviderDir, { recursive: true });
      writeFileSync(
        resolve(noProviderDir, "project.json"),
        JSON.stringify({
          connections: { main: { provider: "not-a-real-provider" } },
          extensions: ["@jxsuite/connector"],
          name: "No Provider",
        }),
        "utf8",
      );
      await expect(dbPush(noProviderDir, {})).rejects.toThrow(
        'Connection "main" names provider "not-a-real-provider"',
      );
    } finally {
      rmSync(noProviderDir, { force: true, recursive: true });
    }
  });
});

describe("dbPush with the auth extension", () => {
  /** A fresh project directory with `project` as its project.json. */
  function authProject(name: string, project: JsonObject): string {
    const dir = `${TMP}-${name}`;
    rmSync(dir, { force: true, recursive: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, "project.json"), JSON.stringify(project), "utf8");
    return dir;
  }

  const SQLITE_PROJECT = {
    auth: { connection: "main" },
    connections: { main: { provider: "sqlite" } },
    data: {
      notes: {
        connection: "main",
        schema: { properties: { text: { type: "string" } }, type: "object" },
      },
    },
    extensions: ["@jxsuite/connector", "@jxsuite/auth"],
    name: "Auth Push",
  };

  test("dry-run plans the Better Auth tables after the connector plan", async () => {
    const dir = authProject("auth-dry", SQLITE_PROJECT);
    try {
      const { results, sections } = await dbPush(dir, { dryRun: true });
      expect(sections).toHaveLength(1);
      expect(sections[0]!.section).toBe("auth");
      expect(sections[0]!.steps.length).toBeGreaterThan(0);
      expect(new Set(sections[0]!.steps.map((step) => step.kind))).toEqual(new Set(["auth"]));
      expect(new Set(sections[0]!.steps.map((step) => step.connection))).toEqual(new Set(["main"]));
      expect(sections[0]!.steps.some((step) => step.table === "user")).toBe(true);
      expect(results[0]!.statements.some((s) => s.startsWith('create table "notes"'))).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("apply creates the auth tables and a second push plans none", async () => {
    const dir = authProject("auth-apply", SQLITE_PROJECT);
    try {
      const first = await dbPush(dir, {});
      expect(first.sections[0]!.error).toBeUndefined();
      expect(first.sections[0]!.applied).toBe(true);
      const db = new Database(resolve(dir, ".jx/data/main.sqlite"), { readonly: true });
      try {
        const rows = db
          .query("select name from sqlite_master where type = 'table' and name = 'user'")
          .all();
        expect(rows).toHaveLength(1);
      } finally {
        db.close();
      }
      const second = await dbPush(dir, {});
      expect(second.sections[0]!.steps).toEqual([]);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("a D1 connection receives the auth steps over the HTTP API, not the stand-in", async () => {
    const dir = authProject("auth-d1", {
      ...PROJECT,
      auth: { connection: "main" },
      extensions: [...PROJECT.extensions, "@jxsuite/auth"],
    });
    writeFileSync(
      resolve(dir, ".dev.vars"),
      'CLOUDFLARE_API_TOKEN="tok"\nCLOUDFLARE_ACCOUNT_ID=acct\n',
      "utf8",
    );
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchDouble(async () =>
      Response.json({ result: [{ meta: {}, results: [], success: true }], success: true }),
    );
    try {
      const { sections } = await dbPush(dir, { dryRun: true });
      expect(sections[0]!.error).toBeUndefined();
      expect(sections[0]!.steps.length).toBeGreaterThan(0);
      expect(existsSync(resolve(dir, ".jx/data/main.sqlite"))).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("--connection to another connection skips the auth steps without reaching the auth database", async () => {
    const dir = authProject("auth-other", {
      auth: { connection: "main" },
      connections: { main: { binding: "DB", provider: "d1" }, other: { provider: "sqlite" } },
      extensions: ["@jxsuite/connector", "@jxsuite/auth"],
      name: "Auth Other",
    });
    try {
      const { sections } = await dbPush(dir, { connection: "other", dryRun: true });
      expect(sections).toHaveLength(1);
      expect(sections[0]!.steps).toEqual([]);
      expect(sections[0]!.error).toBeUndefined();
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

// ─── schemas.fields manifest convention ──────────────────────────────────────

describe("schemas.fields plumbing", () => {
  test("a fields fragment's $defs land in the emitted field union", async () => {
    const dir = `${TMP}-fields`;
    rmSync(dir, { force: true, recursive: true });
    try {
      mkdirSync(resolve(dir, "local-ext/schemas"), { recursive: true });
      writeFileSync(
        resolve(dir, "local-ext/jx-extension.json"),
        JSON.stringify({
          name: "local-fields",
          schemas: { fields: "./schemas/fields.fragment.schema.json" },
        }),
        "utf8",
      );
      writeFileSync(
        resolve(dir, "local-ext/schemas/fields.fragment.schema.json"),
        JSON.stringify({
          $defs: {
            ColumnExtra: {
              properties: { column: { type: "string" } },
              required: ["column"],
              type: "object",
            },
          },
          $id: "https://acme.test/schema/fields/v1",
          $schema: "https://json-schema.org/draft/2020-12/schema",
        }),
        "utf8",
      );
      writeFileSync(
        resolve(dir, "project.json"),
        JSON.stringify({ extensions: ["./local-ext"], name: "Fields" }),
        "utf8",
      );

      const { projectSchemaPath } = await writeProjectSchemas(dir);
      const schema: JsonValue = JSON.parse(readFileSync(projectSchemaPath, "utf8"));
      expect(schema).toHaveProperty(
        ["$defs", "Fields", "anyOf"],
        expect.arrayContaining([
          expect.objectContaining({ $ref: "#/$defs/fields-v1/$defs/ColumnExtra" }),
        ]),
      );
      /* The fragment joins the allOf and its resource embeds under $defs, both addressed by root
         pointer — committed entry documents are bundled AND flattened to one resource. */
      expect(schema).toHaveProperty(
        "allOf",
        expect.arrayContaining([expect.objectContaining({ $ref: "#/$defs/fields-v1" })]),
      );
      expect(schema).toHaveProperty(["$defs", "fields-v1"]);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

// ─── Real auth extension: mount order in the generated worker ────────────────

describe("buildSite with the auth extension", () => {
  test("auth (order 10) mounts before data (order 20) over one shared ctx", async () => {
    const dir = `${TMP}-auth`;
    rmSync(dir, { force: true, recursive: true });
    try {
      mkdirSync(resolve(dir, "pages"), { recursive: true });
      writeFileSync(
        resolve(dir, "project.json"),
        JSON.stringify({
          ...PROJECT,
          auth: { connection: "main" },
          extensions: [...PROJECT.extensions, "@jxsuite/auth"],
          name: "Auth Mounts",
        }),
        "utf8",
      );
      writeFileSync(resolve(dir, "pages/index.json"), JSON.stringify({ tagName: "main" }));

      const result = await buildSite(dir, { clean: true });
      expect(result.errors).toEqual([]);
      const worker = readFileSync(resolve(dir, "dist/worker.js"), "utf8");

      // Both mounts wired; better-auth and the mount modules are inlined (self-contained).
      expect(worker).toContain("/_jx/auth/*");
      expect(worker).toContain("/_jx/data/*");
      expect(worker).not.toMatch(/from\s*["']@jxsuite\//);
      expect(worker).not.toMatch(/from\s*["']better-auth/);
      // Auth (order 10) registers its route before data (order 20); statement order survives
      // Bundling of the entry module.
      expect(worker.indexOf("/_jx/auth/*")).toBeLessThan(worker.lastIndexOf("/_jx/data/*"));
      // The inlined section manifest carries the auth section — identifiers only, no secrets.
      expect(worker).toContain('"connection"');
      expect(worker).not.toContain("BETTER_AUTH_SECRET=");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
    // Cold-bundles better-auth via Bun.build (~2s unloaded); headroom over the 5s default keeps a
    // Heavily parallel `bun test --isolate` run from timing it out under filesystem load.
  }, 30_000);
});
