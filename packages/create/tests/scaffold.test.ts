/**
 * Pure scaffolding helpers: wrangler.jsonc generation and adapter-shape patching (no filesystem
 * involved).
 */
import { describe, expect, test } from "bun:test";
import {
  adapterNeedsWrangler,
  applyBindingFragments,
  applyWranglerVars,
  readJsonc,
  buildWranglerJsonc,
  updateWranglerConfig,
} from "../scaffold";

describe("adapterNeedsWrangler", () => {
  test("true only for the Cloudflare adapters", () => {
    expect(adapterNeedsWrangler("cloudflare-pages")).toBe(true);
    expect(adapterNeedsWrangler("cloudflare-workers")).toBe(true);
    expect(adapterNeedsWrangler("node")).toBe(false);
    expect(adapterNeedsWrangler("static")).toBe(false);
    expect(adapterNeedsWrangler("")).toBe(false);
  });
});

describe("buildWranglerJsonc", () => {
  test("pages config carries the build output dir and the project name", () => {
    const config = JSON.parse(buildWranglerJsonc({ adapter: "cloudflare-pages", slug: "my-site" }));
    expect(config.name).toBe("my-site");
    expect(config.pages_build_output_dir).toBe("./dist");
    expect(config.compatibility_flags).toEqual(["nodejs_compat"]);
    expect(config.main).toBeUndefined();
  });

  test("workers config carries main + assets binding instead", () => {
    const config = JSON.parse(buildWranglerJsonc({ adapter: "cloudflare-workers", slug: "api" }));
    expect(config.main).toBe("./dist/worker.js");
    expect(config.assets).toEqual({ binding: "ASSETS", directory: "./dist" });
    expect(config.pages_build_output_dir).toBeUndefined();
  });
});

describe("updateWranglerConfig", () => {
  test("regenerates from scratch when no config exists", () => {
    const { content, patched } = updateWranglerConfig(null, {
      adapter: "cloudflare-pages",
      slug: "fresh",
    });
    expect(patched).toBe(true);
    expect(JSON.parse(content).name).toBe("fresh");
  });

  test("patches pages → workers, preserving user-added keys", () => {
    const existing = buildWranglerJsonc({ adapter: "cloudflare-pages", slug: "site" });
    const withExtras = JSON.stringify({ ...JSON.parse(existing), vars: { FOO: "bar" } });
    const { content, patched } = updateWranglerConfig(withExtras, {
      adapter: "cloudflare-workers",
      slug: "site",
    });
    expect(patched).toBe(true);
    const config = JSON.parse(content);
    expect(config.main).toBe("./dist/worker.js");
    expect(config.pages_build_output_dir).toBeUndefined();
    expect(config.vars).toEqual({ FOO: "bar" });
  });

  test("patches workers → pages and renames the project", () => {
    const existing = buildWranglerJsonc({ adapter: "cloudflare-workers", slug: "old-name" });
    const { content } = updateWranglerConfig(existing, {
      adapter: "cloudflare-pages",
      slug: "new-name",
    });
    const config = JSON.parse(content);
    expect(config.name).toBe("new-name");
    expect(config.pages_build_output_dir).toBe("./dist");
    expect(config.main).toBeUndefined();
    expect(config.assets).toBeUndefined();
  });

  test("leaves comment-bearing JSONC untouched (patched: false)", () => {
    const jsonc = '// hand-tuned\n{\n\t"name": "keep"\n}\n';
    const { content, patched } = updateWranglerConfig(jsonc, {
      adapter: "cloudflare-pages",
      slug: "ignored",
    });
    expect(patched).toBe(false);
    expect(content).toBe(jsonc);
  });
});

describe("applyBindingFragments", () => {
  test("merges d1/hyperdrive fragments into a fresh config, keyed by binding", () => {
    const existing = buildWranglerJsonc({ adapter: "cloudflare-workers", slug: "site" });
    const { content, patched } = applyBindingFragments(existing, [
      { d1_databases: [{ binding: "DB", database_id: "uuid-1", database_name: "main" }] },
      { hyperdrive: [{ binding: "HYPERDRIVE", id: "hd-1" }] },
    ]);
    expect(patched).toBe(true);
    const config = JSON.parse(content);
    expect(config.name).toBe("site");
    expect(config.d1_databases).toEqual([
      { binding: "DB", database_id: "uuid-1", database_name: "main" },
    ]);
    expect(config.hyperdrive).toEqual([{ binding: "HYPERDRIVE", id: "hd-1" }]);
  });

  test("same-binding entries merge (fragment wins, user extras survive); others append", () => {
    const existing = JSON.stringify({
      d1_databases: [
        { binding: "DB", database_id: "old-uuid", preview_database_id: "user-added" },
        { binding: "OTHER", database_id: "keep" },
      ],
      name: "site",
    });
    const { content } = applyBindingFragments(existing, [
      { d1_databases: [{ binding: "DB", database_id: "new-uuid", database_name: "main" }] },
    ]);
    const config = JSON.parse(content);
    expect(config.d1_databases).toEqual([
      {
        binding: "DB",
        database_id: "new-uuid",
        database_name: "main",
        preview_database_id: "user-added",
      },
      { binding: "OTHER", database_id: "keep" },
    ]);
  });

  test("scalar and nested-object keys never clobber user values", () => {
    const existing = JSON.stringify({
      compatibility_date: "2020-01-01",
      vars: { MINE: "keep" },
    });
    const { content } = applyBindingFragments(existing, [
      { compatibility_date: "2026-01-01", vars: { ADDED: "new", MINE: "clobber" } },
    ]);
    const config = JSON.parse(content);
    expect(config.compatibility_date).toBe("2020-01-01");
    expect(config.vars).toEqual({ ADDED: "new", MINE: "keep" });
  });

  test("non-binding array values dedupe by equality; null starts a fresh config", () => {
    const fresh = applyBindingFragments(null, [
      { compatibility_flags: ["nodejs_compat"] },
      { compatibility_flags: ["nodejs_compat", "other"] },
    ]);
    expect(JSON.parse(fresh.content).compatibility_flags).toEqual(["nodejs_compat", "other"]);
  });

  test("nested objects land wholesale when the user config lacks the key", () => {
    const { content } = applyBindingFragments("{}", [{ vars: { FROM_FRAGMENT: "v" } }]);
    expect(JSON.parse(content).vars).toEqual({ FROM_FRAGMENT: "v" });
    // A scalar under the same key blocks the object (user value wins, whatever its shape).
    const blocked = applyBindingFragments('{"vars": "user-scalar"}', [{ vars: { X: "y" } }]);
    expect(JSON.parse(blocked.content).vars).toBe("user-scalar");
  });

  test("empty fragments, and text that is not JSONC, are left untouched", () => {
    expect(applyBindingFragments("{}", [])).toEqual({ content: "{}", patched: false });
    const broken = '{ "name": "keep"';
    const result = applyBindingFragments(broken, [{ d1_databases: [{ binding: "DB" }] }]);
    expect(result).toEqual({ content: broken, patched: false });
  });

  test("comments outside the keys it writes survive (extensions.md §13.2)", () => {
    const jsonc = [
      "// hand-tuned",
      "{",
      '\t"name": "keep", // the Worker',
      "\t/* routes come later */",
      '\t"compatibility_flags": ["nodejs_compat",],',
      "}",
      "",
    ].join("\n");
    const { content, patched } = applyBindingFragments(jsonc, [
      { send_email: [{ name: "EMAIL" }] },
    ]);
    expect(patched).toBe(true);
    expect(content).toContain("// hand-tuned");
    expect(content).toContain('"name": "keep", // the Worker');
    expect(content).toContain("/* routes come later */");
    expect(readJsonc(content)).toEqual({
      compatibility_flags: ["nodejs_compat"],
      name: "keep",
      send_email: [{ name: "EMAIL" }],
    });
  });

  test("send_email entries are keyed by name", () => {
    const existing = JSON.stringify({
      send_email: [{ destination_address: "a@b.c", name: "EMAIL" }],
    });
    const { content } = applyBindingFragments(existing, [
      { send_email: [{ allowed_sender_addresses: ["x@y.z"], name: "EMAIL" }] },
    ]);
    expect(JSON.parse(content).send_email).toEqual([
      { allowed_sender_addresses: ["x@y.z"], destination_address: "a@b.c", name: "EMAIL" },
    ]);
  });

  test("a fragment that changes nothing leaves the text as it was", () => {
    const existing = '{\n\t"send_email": [{ "name": "EMAIL" }] // mail\n}\n';
    const result = applyBindingFragments(existing, [{ send_email: [{ name: "EMAIL" }] }]);
    expect(result).toEqual({ content: existing, patched: false });
  });
});

describe("applyWranglerVars", () => {
  test("the project's values win, and a var added by hand stays", () => {
    const existing = '{\n\t// vars\n\t"vars": { "MINE": "keep", "FROM": "old" }\n}\n';
    const { content, patched } = applyWranglerVars(existing, { FROM: "new@example.com" });
    expect(patched).toBe(true);
    expect(content).toContain("// vars");
    expect(readJsonc(content)).toEqual({ vars: { FROM: "new@example.com", MINE: "keep" } });
  });

  test("adds vars to a file without them, and starts one when there is none", () => {
    const { content } = applyWranglerVars('{\n\t"name": "site"\n}\n', { A: "1" });
    expect(readJsonc(content)).toEqual({ name: "site", vars: { A: "1" } });
    expect(readJsonc(applyWranglerVars(null, { A: "1" }).content)).toEqual({ vars: { A: "1" } });
  });

  test("no vars, a file that is not JSONC, or one that already holds them change nothing", () => {
    expect(applyWranglerVars("{}", {})).toEqual({ content: "{}", patched: false });
    expect(applyWranglerVars("[1]", { A: "1" })).toEqual({ content: "[1]", patched: false });
    const same = '{ "vars": { "A": "1" } }';
    expect(applyWranglerVars(same, { A: "1" })).toEqual({ content: same, patched: false });
  });
});
