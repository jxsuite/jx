/**
 * @docs extending/extensions/connectors
 *
 * Paths-access: what a table `$paths` source needs before its rows can be read, decided from the
 * connection's own declaration (specs/extensions.md §8).
 *
 * Every host expands a dynamic route through the same `Data.resolvePaths`, and every host reaches
 * it: the build, the dev server, the desktop app and a cloud session. What differs is what the host
 * holds. A build and a local host hand over their environment (the process environment under
 * `.dev.vars`), credentials included; a host that stores no secrets hands over none. So the rule
 * for which connections expand there lives here, beside the providers, and not in any host:
 *
 * | Provider   | Needs                                  | Why                                                       |
 * | ---------- | -------------------------------------- | --------------------------------------------------------- |
 * | `d1`       | `CLOUDFLARE_API_TOKEN`                 | outside the deployed Worker, D1 is read over the HTTP API |
 * | `supabase` | the env var its `urlEnv` names         | the connection URL carries the database password          |
 * | `sqlite`   | no credentials, the project's own disk | the database is a file read with `bun:sqlite`             |
 *
 * A connection that needs credentials the env does not carry is refused before anything is opened,
 * with {@link PathsAccessError} code `credentials-required`; a SQLite connection inside a Worker,
 * which has no disk to open the file from, with `filesystem-required`. Pure: no node imports, so a
 * Worker can run the check without loading the node reader.
 */

import { isString } from "@jxsuite/schema/guards";
import type { HostEnv } from "./provider-utils.ts";
import type { ConnectionDef, TableDef } from "./types.ts";

/** What a connection needs before its tables can be read for `$paths`. */
export type ConnectionAccess =
  | { kind: "credentials"; env: string[] }
  | { kind: "file" }
  | { kind: "open" };

/** Why a table `$paths` source cannot be read on this host. */
export type PathsAccessCode = "credentials-required" | "filesystem-required";

/** A table `$paths` source refused for what its connection needs, before anything was opened. */
export class PathsAccessError extends Error {
  readonly code: PathsAccessCode;
  readonly connection: string;
  /** The env vars a `credentials-required` refusal is missing, by name; never their values. */
  readonly missing: string[];

  constructor(code: PathsAccessCode, connection: string, message: string, missing: string[] = []) {
    super(message);
    this.name = "PathsAccessError";
    this.code = code;
    this.connection = connection;
    this.missing = missing;
  }
}

/**
 * What a first-party connection needs, by its provider. An unknown provider is `open` here: the
 * reader names it as unknown when it tries to open it, which is the more useful error.
 *
 * @param {ConnectionDef} connection
 * @returns {ConnectionAccess}
 */
export function connectionAccess(connection: ConnectionDef): ConnectionAccess {
  switch (connection.provider) {
    case "d1": {
      return { env: ["CLOUDFLARE_API_TOKEN"], kind: "credentials" };
    }
    case "supabase": {
      return {
        env: [isString(connection.urlEnv) ? connection.urlEnv : "urlEnv"],
        kind: "credentials",
      };
    }
    case "sqlite": {
      return { kind: "file" };
    }
    default: {
      return { kind: "open" };
    }
  }
}

/** Whether this code runs in a Worker, which has no disk for a SQLite file. */
function inWorker(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
}

/**
 * Refuse a table `$paths` source whose connection this host cannot read, or return when it can.
 * Nothing is opened either way.
 *
 * @param {string} table - The table the `$paths` source names
 * @param {{ connections?: Record<string, ConnectionDef> } | undefined} projectConfig
 * @param {Record<string, TableDef> | undefined} tables - The data section's tables
 * @param {HostEnv | undefined} env - The host's environment; absent is a host that holds none
 */
export function assertPathsAccess(
  table: string,
  projectConfig: { connections?: Record<string, ConnectionDef> } | undefined,
  tables: Record<string, TableDef> | undefined,
  env?: HostEnv,
): void {
  const tableDef = tables?.[table];
  const name = tableDef?.connection;
  const connection = name === undefined ? undefined : projectConfig?.connections?.[name];
  if (name === undefined || connection === undefined) {
    // The reader reports an unknown table or connection by name.
    return;
  }
  const access = connectionAccess(connection);
  if (access.kind === "credentials") {
    const missing = access.env.filter((key) => {
      const value = env?.[key];
      return !isString(value) || value === "";
    });
    if (missing.length > 0) {
      throw new PathsAccessError(
        "credentials-required",
        name,
        `Table "${table}" reads connection "${name}" (${connection.provider}), which needs ` +
          `credentials (${missing.join(", ")}) that are not set`,
        missing,
      );
    }
  } else if (access.kind === "file" && inWorker()) {
    throw new PathsAccessError(
      "filesystem-required",
      name,
      `Table "${table}" reads connection "${name}" (sqlite), a database file this host has no ` +
        `disk to open`,
    );
  }
}
