/**
 * Connector-provider-schema.test.ts — the built-in database providers stay valid beside another
 * extension's (specs/extensions.md §12).
 *
 * A provider class naming `connections` closes that section's `provider` enum over every provider
 * that names it, so the connector's own three have to name it too.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { JsonObject } from "@jxsuite/schema/types";
import { writeProjectSchemas } from "../src/site/schema-command";
import { validateProjectTree } from "../src/site/validate-command";

const TMP = resolve(import.meta.dir, "__test-connector-provider-schema__");

function writeFile(relPath: string, content: JsonObject) {
  const abs = resolve(TMP, relPath);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  writeFileSync(abs, JSON.stringify(content, null, 2), "utf8");
}

async function validateConnections(connections: JsonObject, extra = ["./acme"]) {
  writeFile("project.json", {
    connections,
    extensions: ["@jxsuite/connector", ...extra],
    name: "Provider Fixture",
  });
  await writeProjectSchemas(TMP);
  return validateProjectTree(TMP);
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  writeFile("acme/jx-extension.json", {
    classes: { Acme: "./Acme.class.json" },
    name: "acme",
  });
  writeFile("acme/Acme.class.json", {
    $prototype: "Class",
    connector: {
      entrySchema: { properties: { region: { type: "string" } }, type: "object" },
      kind: "postgres",
      module: "./acme.js",
      provider: "acme",
      section: "connections",
    },
    title: "Acme",
  });
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

describe("a project with a third-party database provider", () => {
  it("still accepts the built-in sqlite, d1 and supabase connections", async () => {
    const result = await validateConnections({
      cloud: { binding: "DB", databaseId: "abc", provider: "d1" },
      local: { file: "./.jx/data/local.sqlite", provider: "sqlite" },
      other: { provider: "acme", region: "east" },
      pg: { provider: "supabase", urlEnv: "SUPABASE_DB_URL" },
    });
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("refuses a provider no enabled extension has", async () => {
    const result = await validateConnections({ main: { provider: "nosuch" } });
    expect(result.valid).toBe(false);
  });
});

describe("a project with only the connector", () => {
  it("accepts the three built-in connections", async () => {
    const result = await validateConnections(
      {
        cloud: { binding: "DB", provider: "d1" },
        local: { provider: "sqlite" },
        pg: { provider: "supabase", urlEnv: "SUPABASE_DB_URL" },
      },
      [],
    );
    expect(result.issues).toEqual([]);
  });
});
