/**
 * What a storage provider implements (specs/storage.md §2).
 *
 * A provider is the static side of a class whose `connector.kind` is `"storage"`. It speaks to its
 * service and nothing else: the reserved area, the local cache and optimized sizes are added around
 * it by `@jxsuite/storage`, so a provider cannot omit or vary them. It reaches the service with
 * `fetch` and WebCrypto only, so the class runs wherever its host does.
 */

import { StoreError } from "@jxsuite/schema/asset-store";
import type {
  ByteRange,
  StoreCapabilities,
  StoreEntry,
  StoreListing,
  StoreWriteOptions,
} from "@jxsuite/schema/asset-store";
import type { HostEnvironment } from "@jxsuite/schema/format-registry";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

export { StoreError } from "@jxsuite/schema/asset-store";
export type {
  ByteRange,
  StoreCapabilities,
  StoreEntry,
  StoreErrorCode,
  StoreListing,
} from "@jxsuite/schema/asset-store";

/** One entry of the `storage` section, with the name the project gave it. */
export type StoreConnection = JsonObject & { $name: string; provider: string };

/** How a provider writes a file. */
export interface BackendWriteOptions extends StoreWriteOptions {
  /** The `Cache-Control` the file is served with, where the service stores one. */
  cacheControl?: string;
}

/**
 * One open connection. Every path is already cleaned (`cleanStorePath`) and relative to the folder
 * the connection names. A failure rejects with a {@link StoreError}, whose message never holds a
 * secret.
 */
export interface StoreBackend {
  capabilities: () => Promise<StoreCapabilities>;
  /** One page of a folder; `""` is the root. A folder the service knows is absent is `not-found`. */
  list: (dir: string, cursor?: string) => Promise<StoreListing>;
  /**
   * Every file under a folder, for a service that lists a tree in fewer requests than its folders.
   * Omit it otherwise, and folders are listed one by one.
   */
  walk?: (dir: string) => Promise<StoreEntry[]>;
  /** Null only when the service says there is no such file. */
  stat: (path: string) => Promise<StoreEntry | null>;
  read: (path: string, range?: ByteRange) => Promise<ReadableStream<Uint8Array>>;
  /** Create or replace a file, making its folders. */
  write: (path: string, body: Blob, options: BackendWriteOptions) => Promise<StoreEntry>;
  /** Rename a file. A name already in use is `exists`. */
  move: (from: string, to: string) => Promise<StoreEntry>;
  /** Remove a file. One already gone is not an error. */
  remove: (path: string) => Promise<void>;
}

/** The static side of a storage provider class. */
export interface StorageProvider {
  /**
   * `false` for a service with no address fit to serve a public site: its stores are always
   * delivered from the site.
   */
  publicUrls?: boolean;
  /** Read the definition and its secrets. Contacts nothing. */
  open: (connection: StoreConnection, env: HostEnvironment) => StoreBackend;
}

/** A definition's string key, or a `config` error naming the store and the key. */
export function requireSetting(connection: StoreConnection, key: string): string {
  const value = connection[key];
  if (!isString(value) || value === "") {
    throw new StoreError("config", `Store "${connection.$name}" needs "${key}".`);
  }
  return value;
}

/**
 * The secret a definition names in one of its `*Env` keys, or a `config` error naming the variable
 * and never a value.
 */
export function requireSecret(
  connection: StoreConnection,
  key: string,
  env: HostEnvironment,
): string {
  const name = requireSetting(connection, key);
  const value = env[name];
  if (value === undefined || value === "") {
    throw new StoreError(
      "config",
      `Store "${connection.$name}" reads ${name} ("${key}"), which is not set. Add it to .dev.vars, ` +
        `or to the environment the build runs in.`,
    );
  }
  return value;
}

/**
 * An address from a definition: `https`, or `http` on this machine for a local server
 * (specs/storage.md §11). Answered with no trailing slash.
 */
export function storeAddress(connection: StoreConnection, key: string): string {
  const value = requireSetting(connection, key);
  const refuse = (reason: string) =>
    new StoreError("config", `Store "${connection.$name}": "${key}" ${reason}.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw refuse("is not a URL");
  }
  if (url.username !== "" || url.password !== "") {
    throw refuse("holds a user name or password; name them in environment variables instead");
  }
  if (url.search !== "" || url.hash !== "") {
    throw refuse("has a query or a fragment");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw refuse("must use https");
  }
  return url.href.replace(/\/+$/, "");
}
