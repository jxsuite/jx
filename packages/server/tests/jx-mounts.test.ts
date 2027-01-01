/**
 * Jx-mounts.test.ts — registry-driven /_jx/* dispatch in the dev server (plan Part 4a)
 *
 * Uses a tempdir project with the real @jxsuite/connector extension (D1 connection stood in by
 * local sqlite with auto-sync on first touch) plus a local fixture extension whose mount echoes its
 * env — proving generic dispatch, .dev.vars merging, and JX_PROJECT_ROOT injection without any
 * connector-specific code in the server.
 */

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { handleJxMounts, resetJxMounts } from "../src/jx-mounts";
import { loadDevVars, parseDevVars, projectDevEnv, projectEnvValues } from "../src/dev-vars";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

const TMP = resolve(import.meta.dir, "__test-jx-mounts__");

/** What the fixture extension's echo mount (mount-ext/echo.ts below) answers with. */
interface EchoBody {
  basePath: string;
  root: string;
  secret: string | null;
  sections: string[];
}

/** A row of the fixture's `comments` collection as the data mount returns it. */
interface CommentRow {
  id: number;
  approved: boolean;
  message: string;
}

function writeFile(relPath: string, content: string | JsonObject) {
  const abs = resolve(TMP, relPath);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  writeFileSync(abs, isString(content) ? content : JSON.stringify(content, null, 2), "utf8");
}

function call(method: string, path: string, body?: JsonObject): Promise<Response | null> {
  const url = `http://localhost:3000${path}`;
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  return handleJxMounts(new Request(url, init), new URL(url), TMP);
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  resetJxMounts();

  // Local fixture extension: a mount that echoes selected env values.
  writeFile("mount-ext/jx-extension.json", {
    classes: { Echo: "./Echo.class.json" },
    name: "echo-ext",
  });
  writeFile("mount-ext/Echo.class.json", {
    $defs: {
      methods: {
        mount: {
          identifier: "mount",
          role: "mount",
          scope: "static",
          timing: ["server"],
        },
      },
    },
    $implementation: "./echo.js",
    server: { basePath: "/_jx/echo", order: 5 },
    title: "Echo",
  });
  writeFile(
    "mount-ext/echo.ts",
    `export const Echo = {
  mount(options: Record<string, unknown>, ctx: Record<string, unknown>) {
    ctx.echoed = true;
    return async (request: Request, env: Record<string, unknown>) =>
      Response.json({
        basePath: options.basePath,
        root: env.JX_PROJECT_ROOT,
        secret: env.MOUNT_TEST_SECRET ?? null,
        sections: Object.keys(options.sections as Record<string, unknown>),
      });
  },
};
`,
  );

  writeFile("project.json", {
    connections: { main: { binding: "DB", databaseId: "remote-uuid", provider: "d1" } },
    data: {
      comments: {
        connection: "main",
        permissions: { delete: "public", insert: "public", read: "public", update: "public" },
        schema: {
          properties: { approved: { type: "boolean" }, message: { type: "string" } },
          required: ["message"],
          type: "object",
        },
      },
    },
    extensions: ["@jxsuite/connector", "./mount-ext"],
    name: "Mounts Fixture",
  });
  writeFile(".dev.vars", "MOUNT_TEST_SECRET=shh\n");
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  resetJxMounts();
});

describe("handleJxMounts", () => {
  test("non-/_jx paths and unclaimed subtrees return null", async () => {
    const url = new URL("http://x/other");
    expect(await handleJxMounts(new Request(url), url, TMP)).toBeNull();
    expect(await call("GET", "/_jx/unclaimed/route")).toBeNull();
  });

  test("a broken project.json is warned about and dispatches nothing", async () => {
    const broken = `${TMP}-broken`;
    rmSync(broken, { force: true, recursive: true });
    const warned: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warned.push(args.map(String).join(" "));
    };
    try {
      mkdirSync(broken, { recursive: true });
      writeFileSync(resolve(broken, "project.json"), "{not json", "utf8");
      const url = new URL("http://x/_jx/data/comments");
      expect(await handleJxMounts(new Request(url), url, broken)).toBeNull();
      expect(warned.some((w) => w.includes("failed to build extension mounts"))).toBe(true);
    } finally {
      console.warn = origWarn;
      rmSync(broken, { force: true, recursive: true });
    }
  });

  test("projects without extensions dispatch nothing", async () => {
    const bare = `${TMP}-bare`;
    rmSync(bare, { force: true, recursive: true });
    try {
      mkdirSync(bare, { recursive: true });
      writeFileSync(resolve(bare, "project.json"), JSON.stringify({ name: "Bare" }), "utf8");
      const url = new URL("http://x/_jx/data/comments");
      expect(await handleJxMounts(new Request(url), url, bare)).toBeNull();
      // Missing project.json is null too, not an error.
      const ghostUrl = new URL("http://x/_jx/data/comments");
      expect(await handleJxMounts(new Request(ghostUrl), ghostUrl, `${bare}/ghost`)).toBeNull();
    } finally {
      rmSync(bare, { force: true, recursive: true });
    }
  });

  test("fixture mounts get merged env (.dev.vars + JX_PROJECT_ROOT) and section manifests", async () => {
    const response = await call("GET", "/_jx/echo/anything");
    expect(response).not.toBeNull();
    const body: EchoBody = await response!.json();
    expect(body.basePath).toBe("/_jx/echo");
    expect(body.root).toBe(TMP);
    expect(body.secret).toBe("shh");
    expect(body.sections.toSorted()).toEqual(["connections", "data"]);
  });

  test("D1 connections are stood in by local sqlite with auto-sync on first touch", async () => {
    const dbFile = resolve(TMP, ".jx/data/main.sqlite");
    expect(existsSync(dbFile)).toBe(false);

    const created = await call("POST", "/_jx/data/comments", {
      approved: "on",
      message: "hello dev",
    });
    expect(created!.status).toBe(201);
    const row: CommentRow = await created!.json();
    expect(row.approved).toBe(true);
    expect(existsSync(dbFile)).toBe(true);

    const filter = encodeURIComponent(JSON.stringify({ approved: true }));
    const listed = await call("GET", `/_jx/data/comments?filter=${filter}`);
    const rows: CommentRow[] = await listed!.json();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.message).toBe("hello dev");

    const patched = await call("PATCH", `/_jx/data/comments/${row.id}`, { message: "edited" });
    expect(patched!.status).toBe(200);

    const removed = await call("DELETE", `/_jx/data/comments/${row.id}`);
    expect(removed!.status).toBe(200);
    const after = await call("GET", "/_jx/data/comments");
    expect(await after!.json()).toHaveLength(0);
  });

  test("fail-closed without an auth mount: non-public rules are denied", async () => {
    writeFile("project.json", {
      connections: { main: { provider: "sqlite" } },
      data: {
        secrets: {
          connection: "main",
          permissions: { insert: "authenticated", read: "none" },
          schema: { properties: { value: { type: "string" } }, type: "object" },
        },
      },
      extensions: ["@jxsuite/connector"],
      name: "Mounts Fixture",
    });
    resetJxMounts();
    const denied = await call("GET", "/_jx/data/secrets");
    expect(denied!.status).toBe(403);
    const insert = await call("POST", "/_jx/data/secrets", { value: "x" });
    expect(insert!.status).toBe(401);
  });
});

describe("content references on the data mount", () => {
  const REF_TMP = `${TMP}-refs`;

  beforeAll(() => {
    rmSync(REF_TMP, { force: true, recursive: true });
    mkdirSync(resolve(REF_TMP, "content/authors"), { recursive: true });
    writeFileSync(
      resolve(REF_TMP, "content/authors/jane.md"),
      "---\nname: Jane\n---\n\nJane writes.\n",
      "utf8",
    );
    writeFileSync(
      resolve(REF_TMP, "project.json"),
      JSON.stringify({
        connections: { main: { provider: "sqlite" } },
        content: {
          authors: {
            format: "Markdown",
            schema: { properties: { name: { type: "string" } }, type: "object" },
            source: "./content/authors/",
          },
        },
        data: {
          comments: {
            connection: "main",
            permissions: { insert: "public", read: "public" },
            schema: {
              properties: {
                message: { type: "string" },
                writer: { $ref: "#/content/authors" },
              },
              type: "object",
            },
          },
        },
        extensions: ["@jxsuite/parser", "@jxsuite/connector"],
        name: "Refs Fixture",
      }),
      "utf8",
    );
    resetJxMounts();
  });

  afterAll(() => {
    rmSync(REF_TMP, { force: true, recursive: true });
    resetJxMounts();
  });

  function refCall(method: string, path: string, body?: JsonObject) {
    const url = `http://localhost:3000${path}`;
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = { "Content-Type": "application/json" };
    }
    return handleJxMounts(new Request(url, init), new URL(url), REF_TMP);
  }

  test("a to-one content include resolves through the resolve proxy's project context", async () => {
    const created = await refCall("POST", "/_jx/data/comments", { message: "hi", writer: "jane" });
    expect(created!.status).toBe(201);
    const first = await refCall("GET", "/_jx/data/comments?include=writer");
    const rows: { writer: unknown }[] = await first!.json();
    expect(rows[0]!.writer).toEqual({ data: { name: "Jane" }, id: "jane" });
    // A second read reuses the view built for the same context.
    const second = await refCall("GET", "/_jx/data/comments?include=writer");
    expect(await second!.json()).toEqual(rows);
  });
});

describe("dev-vars", () => {
  test("parseDevVars handles comments, quotes, and malformed lines", () => {
    const parsed = parseDevVars(
      `# comment\nA=1\nB="two words"\nC='sq'\nnoequals\n  \nD=  spaced  \n=novalue\n`,
    );
    expect(parsed).toEqual({ A: "1", B: "two words", C: "sq", D: "spaced" });
  });

  test("loadDevVars returns {} when the file is absent", () => {
    expect(loadDevVars(`${TMP}/nope`)).toEqual({});
    expect(loadDevVars(TMP)).toEqual({ MOUNT_TEST_SECRET: "shh" });
  });

  test("loadDevVars returns {} when the file is unreadable", () => {
    // A DIRECTORY named .dev.vars exists but readFileSync throws (EISDIR).
    const dir = `${TMP}-unreadable-vars`;
    rmSync(dir, { force: true, recursive: true });
    try {
      mkdirSync(resolve(dir, ".dev.vars"), { recursive: true });
      expect(loadDevVars(dir)).toEqual({});
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

describe("the project file's env values (extensions.md §13.2)", () => {
  const ROOT = resolve(import.meta.dir, "_env_values_fixture");

  beforeAll(() => {
    rmSync(ROOT, { force: true, recursive: true });
    mkdirSync(ROOT, { recursive: true });
    writeFileSync(
      resolve(ROOT, "project.json"),
      JSON.stringify({
        env: { FROM: { value: "a@b.c" }, KEY: { secret: true }, OVERRIDDEN: { value: "file" } },
      }),
    );
    writeFileSync(resolve(ROOT, ".dev.vars"), "OVERRIDDEN=local\nKEY=shh\n");
  });

  afterAll(() => {
    rmSync(ROOT, { force: true, recursive: true });
  });

  test("non-secret values are read, and .dev.vars overrides them", () => {
    expect(Object.fromEntries(projectEnvValues(ROOT))).toEqual({
      FROM: "a@b.c",
      OVERRIDDEN: "file",
    });
    const env = projectDevEnv(ROOT);
    expect(env.FROM).toBe("a@b.c");
    expect(env.OVERRIDDEN).toBe("local");
    expect(env.KEY).toBe("shh");
    expect(env.JX_PROJECT_ROOT).toBe(ROOT);
  });

  test("a folder with no project file, or one that does not read, declares none", () => {
    expect(projectEnvValues(`${ROOT}/nope`).size).toBe(0);
    const broken = resolve(ROOT, "broken");
    mkdirSync(broken, { recursive: true });
    writeFileSync(resolve(broken, "project.json"), "{ nope");
    expect(projectEnvValues(broken).size).toBe(0);
  });
});

describe("auth mount dispatch (@jxsuite/auth)", () => {
  const AUTH_TMP = `${TMP}-auth`;

  function authCall(method: string, path: string, body?: JsonObject, cookie = "") {
    const url = `http://localhost:3000${path}`;
    const headers = new Headers({ "Content-Type": "application/json" });
    if (cookie) {
      headers.set("cookie", cookie);
    }
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }
    init.headers = headers;
    return handleJxMounts(new Request(url, init), new URL(url), AUTH_TMP);
  }

  beforeAll(() => {
    rmSync(AUTH_TMP, { force: true, recursive: true });
    mkdirSync(AUTH_TMP, { recursive: true });
    writeFileSync(
      resolve(AUTH_TMP, "project.json"),
      JSON.stringify({
        auth: { connection: "main" },
        connections: { main: { binding: "DB", databaseId: "remote-uuid", provider: "d1" } },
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
        name: "Auth Mounts Fixture",
      }),
      "utf8",
    );
    writeFileSync(
      resolve(AUTH_TMP, ".dev.vars"),
      "BETTER_AUTH_SECRET=dev-mount-secret-0123456789\n",
      "utf8",
    );
  });

  afterAll(() => {
    rmSync(AUTH_TMP, { force: true, recursive: true });
  });

  test("the auth mount answers real Better Auth routes over the local sqlite stand-in", async () => {
    // Anonymous session: the route resolves (no 404 from dispatch) and reports null.
    const anonymous = await authCall("GET", "/_jx/auth/get-session");
    expect(anonymous).not.toBeNull();
    expect(anonymous!.status).toBe(200);
    expect(await anonymous!.json()).toBeNull();

    // Sign-up over the D1 connection's local sqlite stand-in (auto-synced on first touch).
    const signUp = await authCall("POST", "/_jx/auth/sign-up/email", {
      email: "mounts@example.com",
      name: "Mounts",
      password: "hunter2hunter2",
    });
    expect(signUp!.status).toBe(200);
    const cookie = (signUp!.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(cookie).toContain("better-auth");
    expect(existsSync(resolve(AUTH_TMP, ".jx/data/main.sqlite"))).toBe(true);

    // The data mount (order 20) shares ctx.auth: anonymous insert 401, cookie insert 201.
    const denied = await authCall("POST", "/_jx/data/comments", { message: "anon" });
    expect(denied!.status).toBe(401);
    const created = await authCall("POST", "/_jx/data/comments", { message: "hi" }, cookie);
    expect(created!.status).toBe(201);

    // Public read passes without a session.
    const listed = await authCall("GET", "/_jx/data/comments");
    expect(listed!.status).toBe(200);
    expect(await listed!.json()).toHaveLength(1);
  });
});

describe("section gating", () => {
  const GATE_TMP = `${TMP}-gating`;

  function gateCall(method: string, path: string, body?: JsonObject) {
    const url = `http://localhost:3000${path}`;
    const init: RequestInit = { headers: { "Content-Type": "application/json" }, method };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }
    return handleJxMounts(new Request(url, init), new URL(url), GATE_TMP);
  }

  function writeProject(data: JsonObject | null) {
    const project: JsonObject = {
      auth: {},
      connections: { main: { provider: "sqlite" } },
      extensions: ["@jxsuite/connector", "@jxsuite/auth"],
      name: "Gating Fixture",
    };
    if (data) {
      project.data = data;
    }
    writeFileSync(resolve(GATE_TMP, "project.json"), JSON.stringify(project), "utf8");
    resetJxMounts();
  }

  const notes = {
    notes: {
      connection: "main",
      permissions: { insert: "authenticated", read: "public" },
      schema: { properties: { text: { type: "string" } }, type: "object" },
    },
  };

  beforeAll(() => {
    rmSync(GATE_TMP, { force: true, recursive: true });
    mkdirSync(GATE_TMP, { recursive: true });
    writeFileSync(
      resolve(GATE_TMP, ".dev.vars"),
      "BETTER_AUTH_SECRET=dev-gate-secret-0123456789\n",
    );
  });

  afterAll(() => {
    rmSync(GATE_TMP, { force: true, recursive: true });
    resetJxMounts();
  });

  test("an empty auth section mounts no auth", async () => {
    writeProject(notes);
    expect(await gateCall("GET", "/_jx/auth/get-session")).toBeNull();
    const denied = await gateCall("POST", "/_jx/data/notes", { text: "x" });
    expect(denied?.status).toBe(401);
    expect(JSON.stringify(await denied?.json())).toContain("no auth mount configured");
  });

  test("an empty data section mounts nothing", async () => {
    writeProject({});
    expect(await gateCall("GET", "/_jx/data/notes")).toBeNull();
  });
});

describe("a mount that serves state entries (extensions.md §11.2)", () => {
  const STATE_TMP = `${TMP}-state-classes`;

  function stateWrite(path: string, content: string | JsonObject) {
    const abs = resolve(STATE_TMP, path);
    mkdirSync(resolve(abs, ".."), { recursive: true });
    writeFileSync(abs, isString(content) ? content : JSON.stringify(content), "utf8");
  }

  function stateCall(path: string) {
    const url = `http://localhost:3000${path}`;
    return handleJxMounts(new Request(url), new URL(url), STATE_TMP);
  }

  /** Rewrite the page, with a modification time the stamp cannot mistake for the last one. */
  function writePage(page: JsonObject, at: number) {
    stateWrite("pages/index.json", page);
    utimesSync(resolve(STATE_TMP, "pages/index.json"), at, at);
  }

  beforeAll(() => {
    rmSync(STATE_TMP, { force: true, recursive: true });
    resetJxMounts();
    stateWrite("project.json", { extensions: ["./ext"], name: "State Classes" });
    stateWrite("ext/jx-extension.json", {
      classes: { Mail: "./Mail.class.json" },
      name: "state-ext",
    });
    stateWrite("ext/Mail.class.json", {
      $defs: { methods: { mount: { identifier: "mount", role: "mount", scope: "static" } } },
      $implementation: "./mail.js",
      $prototype: "Class",
      server: { basePath: "/_jx/mail", stateClasses: ["Letter"] },
      title: "Mail",
    });
    stateWrite(
      "ext/mail.js",
      "export class Mail {\n" +
        "  static async mount(options) {\n" +
        "    return () => Response.json(options.entries);\n" +
        "  }\n" +
        "}\n",
    );
  });

  afterAll(() => {
    rmSync(STATE_TMP, { force: true, recursive: true });
    resetJxMounts();
  });

  test("is not mounted until a document declares an entry, then sees each edit", async () => {
    writePage({ tagName: "main" }, 1_000_000);
    // Asked twice: the second reuses the runtime, since no document moved.
    const answers = [await stateCall("/_jx/mail/"), await stateCall("/_jx/mail/")];
    expect(answers).toEqual([null, null]);

    writePage(
      { state: { hi: { $prototype: "Letter", subject: "Hi" } }, tagName: "main" },
      2_000_000,
    );
    const first = await stateCall("/_jx/mail/");
    expect(await first?.json()).toEqual({
      "pages/index.json#/state/hi": { $prototype: "Letter", subject: "Hi" },
    });

    writePage(
      { state: { hi: { $prototype: "Letter", subject: "Hello" } }, tagName: "main" },
      3_000_000,
    );
    const second = await stateCall("/_jx/mail/");
    expect(await second?.json()).toEqual({
      "pages/index.json#/state/hi": { $prototype: "Letter", subject: "Hello" },
    });
  });

  test("an entry that points into content is handed those entries as references", async () => {
    stateWrite("project.json", {
      content: {
        products: {
          format: "Markdown",
          schema: { properties: { price: { type: "number" } }, type: "object" },
          source: "./content/products/",
        },
      },
      extensions: ["@jxsuite/parser", "./ext"],
      name: "State Classes",
    });
    stateWrite("content/products/shed.md", "---\nprice: 4200\n---\n\nA shed.\n");
    stateWrite("ext/jx-extension.json", {
      classes: { Mail: "./Mail.class.json", Shop: "./Shop.class.json" },
      name: "state-ext",
    });
    stateWrite("ext/Shop.class.json", {
      $defs: { methods: { mount: { identifier: "mount", role: "mount", scope: "static" } } },
      $implementation: "./shop.js",
      $prototype: "Class",
      server: { basePath: "/_jx/shop", stateClasses: ["Till"] },
      title: "Shop",
    });
    stateWrite(
      "ext/shop.js",
      "export class Shop {\n" +
        "  static async mount(options) {\n" +
        "    return async () => Response.json(await options.references());\n" +
        "  }\n" +
        "}\n",
    );
    writePage(
      {
        state: { till: { $prototype: "Till", products: { $ref: "#/content/products" } } },
        tagName: "main",
      },
      4_000_000,
    );
    const answer = await stateCall("/_jx/shop/");
    expect(await answer?.json()).toEqual({
      content: { products: [{ data: { price: 4200 }, id: "shed" }] },
    });
  });

  test("a mount runs the project's server functions and Requests as actions, by key", async () => {
    stateWrite("project.json", {
      extensions: ["./ext"],
      name: "State Classes",
      state: { ping: { $prototype: "Request", timing: "server", url: "https://ping.test/" } },
    });
    stateWrite("ext/jx-extension.json", {
      classes: { Bell: "./Bell.class.json" },
      name: "state-ext",
    });
    stateWrite("ext/Bell.class.json", {
      $defs: { methods: { mount: { identifier: "mount", role: "mount", scope: "static" } } },
      $implementation: "./bell.js",
      $prototype: "Class",
      server: { basePath: "/_jx/bell", stateClasses: ["Chime"] },
      title: "Bell",
    });
    stateWrite(
      "ext/bell.js",
      "export class Bell {\n" +
        "  static async mount(options, ctx) {\n" +
        "    return async (request) => {\n" +
        "      const key = new URL(request.url).searchParams.get('key');\n" +
        "      try {\n" +
        "        await ctx.actions.get(key)({ order: 'O1' }, {});\n" +
        "        return Response.json({ keys: [...ctx.actions.keys()], ran: true });\n" +
        "      } catch (error) {\n" +
        "        return Response.json({ error: String(error.message) });\n" +
        "      }\n" +
        "    };\n" +
        "  }\n" +
        "}\n",
    );
    stateWrite(
      "pages/record.server.js",
      "import { writeFileSync } from 'node:fs';\n" +
        "export async function record(args, env) {\n" +
        `  writeFileSync(${JSON.stringify(resolve(STATE_TMP, "recorded.json"))}, JSON.stringify([args, Boolean(env.JX_PROJECT_ROOT)]));\n` +
        "}\n" +
        "export async function refuse() {\n" +
        "  throw new Error('the store is down');\n" +
        "}\n",
    );
    writePage(
      {
        state: {
          bell: { $prototype: "Chime" },
          record: { $export: "record", $src: "./record.server.js", timing: "server" },
          refuse: { $export: "refuse", $src: "./record.server.js", timing: "server" },
        },
        tagName: "main",
      },
      5_000_000,
    );
    const ran = await stateCall(
      `/_jx/bell/?key=${encodeURIComponent("pages/index.json#/state/record")}`,
    );
    expect(await ran?.json()).toEqual({
      keys: [
        "project.json#/state/ping",
        "pages/index.json#/state/record",
        "pages/index.json#/state/refuse",
      ],
      ran: true,
    });
    const recorded = readFileSync(resolve(STATE_TMP, "recorded.json"), "utf8");
    expect(JSON.parse(recorded)).toEqual([{ order: "O1" }, true]);
    const refused = await stateCall(
      `/_jx/bell/?key=${encodeURIComponent("pages/index.json#/state/refuse")}`,
    );
    expect(await refused?.json()).toEqual({
      error: "server function refuse: the store is down",
    });
    const realFetch = globalThis.fetch;
    const pinged: string[] = [];
    globalThis.fetch = Object.assign(
      async (url: string | URL | Request) => {
        pinged.push(String(url));
        return Response.json({});
      },
      { preconnect: realFetch.preconnect },
    );
    try {
      const sent = await stateCall(
        `/_jx/bell/?key=${encodeURIComponent("project.json#/state/ping")}`,
      );
      expect(await sent?.json()).toMatchObject({ ran: true });
      expect(pinged).toEqual(["https://ping.test/"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("a request made before the extension is installed", () => {
  test("does not leave the mounts off once it is", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-late-mount-"));
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      writeFileSync(join(root, "package.json"), "{}");
      writeFileSync(join(root, "project.json"), JSON.stringify({ extensions: ["@late/echo"] }));
      const url = new URL("http://x/_jx/late/ping");
      expect(await handleJxMounts(new Request(url), url, root)).toBeNull();

      const pkg = join(root, "node_modules", "@late", "echo");
      mkdirSync(pkg, { recursive: true });
      const files = {
        "Late.class.json": JSON.stringify({
          $defs: {
            methods: {
              mount: { identifier: "mount", role: "mount", scope: "static", timing: ["server"] },
            },
          },
          $implementation: "./late.js",
          server: { basePath: "/_jx/late", order: 5 },
          title: "Late",
        }),
        "jx-extension.json": JSON.stringify({
          classes: { Late: "./Late.class.json" },
          name: "@late/echo",
        }),
        "late.ts": `export const Late = { mount: () => async () => new Response("mounted") };\n`,
        "package.json": JSON.stringify({
          exports: { "./jx-extension.json": "./jx-extension.json" },
          name: "@late/echo",
        }),
      };
      for (const [name, text] of Object.entries(files)) {
        writeFileSync(join(pkg, name), text);
      }

      const response = await handleJxMounts(new Request(url), url, root);
      expect(await response?.text()).toBe("mounted");
    } finally {
      warned.mockRestore();
      rmSync(root, { force: true, recursive: true });
    }
  });
});
