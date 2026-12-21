/**
 * Paths-access: which table `$paths` sources a host can expand, decided from the connection's own
 * declaration (specs/extensions.md §8). A host that holds no secrets passes no env; a connection
 * that needs credentials is then refused by name, before anything is opened.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { PathsAccessError, assertPathsAccess, connectionAccess } from "../src/paths-access";
import { Data } from "../src/worker";
import type { TableDef } from "../src/types";

const schema = { properties: { slug: { type: "string" } }, type: "object" } as const;
const tables = {
  cf: { connection: "cf", schema },
  local: { connection: "local", schema },
  pg: { connection: "pg", schema },
} satisfies Record<string, TableDef>;
const projectConfig = {
  connections: {
    cf: { databaseId: "db", provider: "d1" },
    local: { provider: "sqlite" },
    pg: { provider: "supabase", urlEnv: "SUPABASE_DB_URL" },
  },
  data: tables,
};

/** The refusal `pending` rejects with, or null when it resolves. */
async function rejection(pending: Promise<unknown>): Promise<PathsAccessError | null> {
  try {
    await pending;
    return null;
  } catch (error) {
    if (error instanceof PathsAccessError) {
      return error;
    }
    throw error;
  }
}

/** The refusal `run` throws, or null when it returns. */
function refusal(run: () => void): PathsAccessError | null {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof PathsAccessError) {
      return error;
    }
    throw error;
  }
}

const realNavigator = globalThis.navigator;
afterEach(() => {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: realNavigator });
});

/** Run as a Worker does: `navigator.userAgent` is `Cloudflare-Workers`. */
function asWorker(): void {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { userAgent: "Cloudflare-Workers" },
  });
}

describe("connectionAccess", () => {
  test("each first-party provider declares what it needs", () => {
    expect(connectionAccess({ provider: "d1" })).toEqual({
      env: ["CLOUDFLARE_API_TOKEN"],
      kind: "credentials",
    });
    expect(connectionAccess({ provider: "supabase", urlEnv: "DB_URL" })).toEqual({
      env: ["DB_URL"],
      kind: "credentials",
    });
    expect(connectionAccess({ provider: "supabase" })).toEqual({
      env: ["urlEnv"],
      kind: "credentials",
    });
    expect(connectionAccess({ provider: "sqlite" })).toEqual({ kind: "file" });
    expect(connectionAccess({ provider: "elsewhere" })).toEqual({ kind: "open" });
  });
});

describe("assertPathsAccess", () => {
  test("a credentialed connection with no env is refused, naming what is missing", () => {
    const d1 = refusal(() => assertPathsAccess("cf", projectConfig, tables));
    expect(d1?.code).toBe("credentials-required");
    expect(d1?.connection).toBe("cf");
    expect(d1?.missing).toEqual(["CLOUDFLARE_API_TOKEN"]);
    expect(d1?.message).toBe(
      'Table "cf" reads connection "cf" (d1), which needs credentials (CLOUDFLARE_API_TOKEN) that are not set',
    );
    const pg = refusal(() =>
      assertPathsAccess("pg", projectConfig, tables, { SUPABASE_DB_URL: "" }),
    );
    expect(pg?.missing).toEqual(["SUPABASE_DB_URL"]);
  });

  test("a credentialed connection whose env carries the credentials passes", () => {
    expect(
      refusal(() =>
        assertPathsAccess("cf", projectConfig, tables, { CLOUDFLARE_API_TOKEN: "token" }),
      ),
    ).toBeNull();
    expect(
      refusal(() => assertPathsAccess("pg", projectConfig, tables, { SUPABASE_DB_URL: "pg://" })),
    ).toBeNull();
  });

  test("a SQLite file needs no credentials, but needs a disk", () => {
    expect(refusal(() => assertPathsAccess("local", projectConfig, tables))).toBeNull();
    asWorker();
    const worker = refusal(() => assertPathsAccess("local", projectConfig, tables, {}));
    expect(worker?.code).toBe("filesystem-required");
    expect(worker?.message).toContain("no disk to open");
  });

  test("an unknown table or connection is left to the reader to name", () => {
    expect(refusal(() => assertPathsAccess("nope", projectConfig, tables, {}))).toBeNull();
    expect(
      refusal(() =>
        assertPathsAccess("t", { connections: {} }, { t: { connection: "gone", schema } }, {}),
      ),
    ).toBeNull();
    expect(refusal(() => assertPathsAccess("cf", {}, {}))).toBeNull();
  });
});

describe("Data.resolvePaths", () => {
  test("refuses before loading the reader when the host holds no credentials", async () => {
    const refused = await rejection(
      Data.resolvePaths({ table: "cf" }, { projectConfig, root: "/nowhere" }),
    );
    expect(refused?.code).toBe("credentials-required");
  });

  test("refuses a SQLite table in a Worker", async () => {
    asWorker();
    const refused = await rejection(
      Data.resolvePaths(
        { table: "local" },
        { data: tables, env: {}, projectConfig: { connections: projectConfig.connections } },
      ),
    );
    expect(refused?.code).toBe("filesystem-required");
  });
});
