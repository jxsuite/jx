/**
 * Environment.test.ts — the variables a project needs, and what a Cloudflare build writes into its
 * wrangler.jsonc (extensions.md §13.2).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  collectEnvironment,
  syncWranglerConfig,
  wranglerContributions,
} from "../src/site/environment";
import { buildProjectExtensionRegistry } from "../src/site/format-host";
import { readJsonc } from "@jxsuite/create/scaffold";
import type { ProjectConfig } from "@jxsuite/schema/types";

const TMP = resolve(import.meta.dir, "__test-environment__");

function write(path: string, content: string): void {
  const full = resolve(TMP, path);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

/** A static method a class descriptor declares by role. */
function role(name: string) {
  return { identifier: name, role: name, scope: "static" };
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  write("package.json", JSON.stringify({ name: "environment-fixture", type: "module" }));
  write(
    "ext/jx-extension.json",
    JSON.stringify({ classes: { Mail: "./Mail.class.json", Db: "./Db.class.json" }, name: "ext" }),
  );
  write(
    "ext/Mail.class.json",
    JSON.stringify({
      $defs: { methods: { bindings: role("bindings"), env: role("env") } },
      $implementation: "./mail.js",
      $prototype: "Class",
      project: { key: "mail" },
      title: "Mail",
    }),
  );
  write(
    "ext/mail.js",
    "export class Mail {\n" +
      "  static env(section) {\n" +
      "    return [\n" +
      "      { name: section.tokenEnv, secret: true, description: 'Sends mail' },\n" +
      "      { name: 'MAIL_FROM', description: 'Who it is from' },\n" +
      "      { name: 'not a name' },\n" +
      "      'junk',\n" +
      "    ];\n" +
      "  }\n" +
      "  static bindings() { return { send_email: [{ name: 'EMAIL' }] }; }\n" +
      "}\n",
  );
  // A connector's roles take a connection, so this one is never asked here.
  write(
    "ext/Db.class.json",
    JSON.stringify({
      $defs: { methods: { bindings: role("bindings"), env: role("env") } },
      $implementation: "./db.js",
      $prototype: "Class",
      connector: { provider: "db" },
      project: { key: "db" },
      title: "Db",
    }),
  );
  write("ext/db.js", "export class Db { static env() { throw new Error('asked'); } }\n");
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

/** A project using the fixture extension. */
function project(extra: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    build: { adapter: "cloudflare-workers" },
    db: { a: 1 },
    env: {
      MAIL_FROM: { value: "hello@example.com" },
      SHARED: { description: "Used by the site", secret: true },
    },
    extensions: ["./ext"],
    mail: { tokenEnv: "MAIL_TOKEN" },
    ...extra,
  };
}

describe("collectEnvironment", () => {
  test("joins the project's env and every active section owner's, sorted by name", async () => {
    const config = project();
    const registry = await buildProjectExtensionRegistry(TMP, config);
    expect(await collectEnvironment(TMP, config, registry)).toEqual([
      {
        description: "Who it is from",
        name: "MAIL_FROM",
        neededBy: ["project", "Mail"],
        secret: false,
        value: "hello@example.com",
      },
      { description: "Sends mail", name: "MAIL_TOKEN", neededBy: ["Mail"], secret: true },
      { description: "Used by the site", name: "SHARED", neededBy: ["project"], secret: true },
    ]);
  });

  test("a class that calls a variable secret takes the project's value away", async () => {
    const config = project({ env: { MAIL_TOKEN: { value: "leaked" } } });
    const registry = await buildProjectExtensionRegistry(TMP, config);
    const rows = await collectEnvironment(TMP, config, registry);
    expect(rows.find((row) => row.name === "MAIL_TOKEN")).toEqual({
      description: "Sends mail",
      name: "MAIL_TOKEN",
      neededBy: ["project", "Mail"],
      secret: true,
    });
  });

  test("an inactive section asks nothing, and a bad name in env is left out", async () => {
    const config = project({ env: { "bad name": { value: "x" } }, mail: {} });
    const registry = await buildProjectExtensionRegistry(TMP, config);
    expect(await collectEnvironment(TMP, config, registry)).toEqual([]);
  });
});

describe("wranglerContributions", () => {
  test("non-secret values become vars, and section owners' bindings fragments", async () => {
    const config = project({ env: { A: { value: "1" }, B: { secret: true }, C: {} } });
    const registry = await buildProjectExtensionRegistry(TMP, config);
    expect(await wranglerContributions(TMP, config, registry)).toEqual({
      fragments: [{ send_email: [{ name: "EMAIL" }] }],
      vars: { A: "1" },
    });
  });
});

describe("syncWranglerConfig", () => {
  test("writes vars and bindings, keeping the file's comments, and then changes nothing", async () => {
    write("wrangler.jsonc", '{\n\t// my worker\n\t"name": "site"\n}\n');
    const config = project();
    const registry = await buildProjectExtensionRegistry(TMP, config);
    const first = await syncWranglerConfig(TMP, config, registry);
    expect(first).toEqual({ patched: true, path: resolve(TMP, "wrangler.jsonc") });
    const text = readFileSync(resolve(TMP, "wrangler.jsonc"), "utf8");
    expect(text).toContain("// my worker");
    expect(readJsonc(text)).toEqual({
      name: "site",
      send_email: [{ name: "EMAIL" }],
      vars: { MAIL_FROM: "hello@example.com" },
    });
    expect(await syncWranglerConfig(TMP, config, registry)).toEqual({
      patched: false,
      path: resolve(TMP, "wrangler.jsonc"),
    });
  });

  test("a project not built for Cloudflare, or with no wrangler.jsonc, is left alone", async () => {
    const config = project({ build: { adapter: "node" } });
    const registry = await buildProjectExtensionRegistry(TMP, config);
    expect(await syncWranglerConfig(TMP, config, registry)).toEqual({ patched: false, path: null });
    rmSync(resolve(TMP, "wrangler.jsonc"));
    const cf = project();
    expect(await syncWranglerConfig(TMP, cf, registry)).toEqual({ patched: false, path: null });
  });
});

describe("a mount naming stateClasses (extensions.md §11.2)", () => {
  const STATE_TMP = resolve(import.meta.dir, "__test-environment-state__");

  function stateWrite(path: string, content: string): void {
    const full = resolve(STATE_TMP, path);
    mkdirSync(resolve(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }

  beforeAll(() => {
    rmSync(STATE_TMP, { force: true, recursive: true });
    stateWrite("package.json", JSON.stringify({ name: "environment-state", type: "module" }));
    stateWrite(
      "ext/jx-extension.json",
      JSON.stringify({ classes: { Post: "./Post.class.json" }, name: "post-ext" }),
    );
    stateWrite(
      "ext/Post.class.json",
      JSON.stringify({
        $defs: { methods: { bindings: role("bindings"), env: role("env") } },
        $implementation: "./post.js",
        $prototype: "Class",
        server: { basePath: "/_jx/post", stateClasses: ["Postbox"] },
        title: "Post",
      }),
    );
    // Asked about its entries: one variable and one binding for each.
    stateWrite(
      "ext/post.js",
      "export class Post {\n" +
        "  static env(entries) {\n" +
        "    return Object.values(entries).map((e) => ({ name: e.tokenEnv, secret: true }));\n" +
        "  }\n" +
        "  static bindings(entries) {\n" +
        "    return { send_email: Object.values(entries).map((e) => ({ name: e.binding })) };\n" +
        "  }\n" +
        "}\n",
    );
  });

  afterAll(() => {
    rmSync(STATE_TMP, { force: true, recursive: true });
  });

  const config: ProjectConfig = { build: { adapter: "cloudflare-workers" }, extensions: ["./ext"] };

  test("asks nothing while no document declares an entry", async () => {
    const registry = await buildProjectExtensionRegistry(STATE_TMP, config);
    expect(await collectEnvironment(STATE_TMP, config, registry)).toEqual([]);
  });

  test("is asked about its entries once a page declares one", async () => {
    stateWrite(
      "pages/index.json",
      JSON.stringify({
        state: { box: { $prototype: "Postbox", binding: "POST", tokenEnv: "POST_TOKEN" } },
        tagName: "main",
      }),
    );
    const registry = await buildProjectExtensionRegistry(STATE_TMP, config);
    expect(await collectEnvironment(STATE_TMP, config, registry)).toEqual([
      { name: "POST_TOKEN", neededBy: ["Post"], secret: true },
    ]);
    expect(await wranglerContributions(STATE_TMP, config, registry)).toEqual({
      fragments: [{ send_email: [{ name: "POST" }] }],
      vars: {},
    });
  });
});
