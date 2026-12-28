/** The `s3` storage provider: any service that speaks the S3 API (specs/storage.md §10.1). */

import { cleanStorePath } from "@jxsuite/schema/asset-store";
import type { HostEnvironment, TestConnectionResult } from "@jxsuite/schema/format-registry";
import type { JsonObject } from "@jxsuite/schema/types";
import {
  StoreError,
  bodyOf,
  childOf,
  parseXml,
  requireSecret,
  requireSetting,
  sendRequest,
  storeAddress,
  testStore,
  textOfChild,
} from "@jxsuite/storage/provider";
import type {
  BackendWriteOptions,
  ByteRange,
  StoreBackend,
  StoreCapabilities,
  StoreConnection,
  StoreEntry,
  StoreListing,
  XmlElement,
} from "@jxsuite/storage/provider";
import { encodeKey, encodeQuery, encodeStrict, signRequest } from "./sigv4.ts";
import type { Credentials } from "./sigv4.ts";

/* The body is protected by TLS rather than hashed, so a large file is streamed and not read twice.
   The one address allowed without TLS is this machine's own. */
const UNSIGNED = "UNSIGNED-PAYLOAD";

interface S3Settings {
  /** The store's name in the project, for messages. */
  store: string;
  /** Address and bucket, with no trailing slash. */
  base: string;
  region: string;
  /** `""`, or a folder with its trailing slash. */
  prefix: string;
  credentials: Credentials;
}

interface S3Request {
  key?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: Blob;
  /** Statuses the caller reads itself; any other failure rejects. */
  expect?: number[];
  retry?: boolean;
}

/** An ETag with neither its quotes nor the mark a compressing proxy adds. */
function revisionOf(etag: string): string {
  return etag.replace(/^W\//, "").replaceAll('"', "");
}

/**
 * An entry for an object. A single-part upload's ETag identifies its bytes; a multipart one's does
 * not.
 */
function fileEntry(path: string, etag: string, size: string, modified: string): StoreEntry {
  const revision = revisionOf(etag);
  const time = Date.parse(modified);
  const entry: StoreEntry = {
    modified: Number.isNaN(time) ? "" : new Date(time).toISOString(),
    path,
    revision,
    size: Number(size),
    type: "file",
  };
  if (/^[0-9a-f]{32}$/i.test(revision)) {
    entry.digest = revision.toLowerCase();
  }
  return entry;
}

class S3Backend implements StoreBackend {
  readonly #settings: S3Settings;

  constructor(settings: S3Settings) {
    this.#settings = settings;
  }

  /** The API does not say what a key may do, so a refusal is found when it is met. */
  // oxlint-disable-next-line eslint/class-methods-use-this -- the answer is the same for every S3 connection
  capabilities(): Promise<StoreCapabilities> {
    return Promise.resolve({ copy: true, move: true, write: true });
  }

  async list(dir: string, cursor?: string): Promise<StoreListing> {
    const prefix = this.#key(dir === "" ? "" : `${dir}/`);
    const { listing, marked, next } = await this.#page({ delimiter: "/", prefix }, cursor);
    const folders = listing.children
      .filter((child) => child.name === "CommonPrefixes")
      .map((child): StoreEntry => {
        const path = textOfChild(child, "Prefix").slice(this.#settings.prefix.length, -1);
        return { modified: "", path, revision: "", size: 0, type: "directory" };
      });
    const entries = [...folders, ...this.#files(listing)];
    // S3 has no folders: one nothing is in exists only when something marked it.
    const empty = entries.length === 0 && cursor === undefined && next === undefined;
    if (empty && !marked && dir !== "") {
      throw this.#missing(dir);
    }
    return next === undefined ? { entries } : { cursor: next, entries };
  }

  async walk(dir: string): Promise<StoreEntry[]> {
    const prefix = this.#key(dir === "" ? "" : `${dir}/`);
    const entries: StoreEntry[] = [];
    let cursor: string | undefined;
    do {
      const { listing, next } = await this.#page({ prefix }, cursor);
      entries.push(...this.#files(listing));
      cursor = next;
    } while (cursor !== undefined);
    return entries;
  }

  async stat(path: string): Promise<StoreEntry | null> {
    const response = await this.#send("HEAD", { expect: [404], key: this.#key(path) });
    if (response.status === 404) {
      return null;
    }
    const { headers } = response;
    const entry = fileEntry(
      path,
      headers.get("etag") ?? "",
      headers.get("content-length") ?? "0",
      headers.get("last-modified") ?? "",
    );
    const mediaType = headers.get("content-type");
    if (mediaType !== null) {
      entry.mediaType = mediaType;
    }
    return entry;
  }

  async read(path: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    const headers: Record<string, string> = {};
    if (range) {
      headers.range = `bytes=${range.first}-${range.last}`;
    }
    const response = await this.#send("GET", { expect: [416], headers, key: this.#key(path) });
    if (response.status === 416) {
      // Nothing of the file is in the range, which is no bytes and not a failure.
      await response.body?.cancel();
      return new Blob([]).stream();
    }
    return bodyOf(response);
  }

  async write(path: string, body: Blob, options: BackendWriteOptions): Promise<StoreEntry> {
    const { cacheControl, mediaType = "application/octet-stream" } = options;
    const caching = cacheControl === undefined ? {} : { "cache-control": cacheControl };
    const headers = { "content-type": mediaType, ...caching };
    const key = this.#key(path);
    if (options.ifAbsent) {
      // Some services take the condition below and ignore it, so the name is always looked up first.
      if ((await this.stat(path)) !== null) {
        throw this.#used(path);
      }
      const conditional = { ...headers, "if-none-match": "*" };
      const response = await this.#send("PUT", {
        body,
        expect: [409, 412, 501],
        headers: conditional,
        key,
        retry: false,
      });
      if (response.ok) {
        return await this.#written(path);
      }
      await response.body?.cancel();
      if (response.status !== 501) {
        throw this.#used(path);
      }
      // The service has no conditional write, so another writer can still get in between.
    }
    await this.#send("PUT", { body, headers, key });
    return await this.#written(path);
  }

  async move(from: string, to: string): Promise<StoreEntry> {
    if ((await this.stat(from)) === null) {
      throw this.#missing(from);
    }
    if ((await this.stat(to)) !== null) {
      throw this.#used(to);
    }
    const bucket = new URL(this.#settings.base).pathname;
    const source = `${bucket}/${encodeKey(this.#key(from))}`;
    const response = await this.#send("PUT", {
      headers: { "x-amz-copy-source": source },
      key: this.#key(to),
    });
    // A copy that fails part way answers 200 with an error for a body.
    const result = parseXml(await response.text());
    if (result?.name === "Error") {
      throw this.#failure(200, result);
    }
    await this.remove(from);
    return await this.#written(to);
  }

  async remove(path: string): Promise<void> {
    await this.#send("DELETE", { expect: [404], key: this.#key(path) });
  }

  #key(path: string): string {
    return `${this.#settings.prefix}${path}`;
  }

  /** One page of a listing, whether it holds the folder's own marker, and the next page's cursor. */
  async #page(query: { prefix: string; delimiter?: string }, cursor: string | undefined) {
    const next = cursor === undefined ? {} : { "continuation-token": cursor };
    const sent = { "list-type": "2", ...query, ...next };
    const response = await this.#send("GET", { query: sent });
    const listing = parseXml(await response.text());
    if (listing?.name !== "ListBucketResult") {
      throw new StoreError(
        "config",
        `Store "${this.#settings.store}": ${new URL(this.#settings.base).host} did not answer as an ` +
          `S3 service does. Check "endpoint" and "bucket".`,
      );
    }
    const token = textOfChild(listing, "NextContinuationToken");
    const more = textOfChild(listing, "IsTruncated") === "true" && token !== "";
    const marked = listing.children.some(
      (child) => child.name === "Contents" && textOfChild(child, "Key") === query.prefix,
    );
    return { listing, marked, next: more ? token : undefined };
  }

  /** The files of a page. A key ending in a slash is a folder's marker. */
  #files(listing: XmlElement): StoreEntry[] {
    return listing.children
      .filter((child) => child.name === "Contents" && !textOfChild(child, "Key").endsWith("/"))
      .map((child) =>
        fileEntry(
          textOfChild(child, "Key").slice(this.#settings.prefix.length),
          textOfChild(child, "ETag"),
          textOfChild(child, "Size"),
          textOfChild(child, "LastModified"),
        ),
      );
  }

  /** What the service now says about a file just written. */
  async #written(path: string): Promise<StoreEntry> {
    const entry = await this.stat(path);
    if (entry === null) {
      throw new StoreError(
        "unavailable",
        `Store "${this.#settings.store}": "${path}" was written, and the service does not show it.`,
      );
    }
    return entry;
  }

  async #send(method: string, request: S3Request): Promise<Response> {
    const { base, credentials, region, store } = this.#settings;
    const { body, expect = [], headers = {}, key, query = {}, retry = true } = request;
    const url = new URL(base + (key === undefined ? "" : `/${encodeKey(key)}`));
    url.search = encodeQuery(query);
    const response = await sendRequest(
      store,
      async () => {
        const date = new Date();
        const input = { credentials, date, headers, method, payloadHash: UNSIGNED, region, url };
        const signed = await signRequest(input);
        const built = { headers: signed, method, url: url.href };
        return body === undefined ? built : { ...built, body };
      },
      { retry },
    );
    if (response.ok || expect.includes(response.status)) {
      return response;
    }
    throw this.#failure(response.status, parseXml(await response.text()), key);
  }

  #missing(path: string): StoreError {
    return new StoreError("not-found", `Store "${this.#settings.store}" has nothing at "${path}".`);
  }

  #used(path: string): StoreError {
    return new StoreError("exists", `Store "${this.#settings.store}" already has "${path}".`);
  }

  /** A refusal as the author should read it. Only the service's code and message are repeated. */
  #failure(status: number, error: XmlElement | null, key?: string): StoreError {
    const { store } = this.#settings;
    const code = textOfChild(error ?? undefined, "Code");
    const said = [code, childOf(error ?? undefined, "Message")?.text ?? ""]
      .filter((part) => part !== "")
      .join(": ");
    const detail = said === "" ? `HTTP ${status}` : said;
    if (code === "NoSuchBucket") {
      return new StoreError("config", `Store "${store}": there is no such bucket (${detail}).`);
    }
    if (status === 401 || status === 403) {
      return new StoreError(
        "denied",
        `Store "${store}": the service refused these credentials, or they do not allow this (${detail}).`,
      );
    }
    if (status === 404 && key !== undefined) {
      return this.#missing(key.slice(this.#settings.prefix.length));
    }
    return new StoreError(
      status === 400 || status === 404 ? "config" : "unavailable",
      `Store "${store}": the service answered ${detail}.`,
    );
  }
}

/** The folder a definition keeps its files in, as a key prefix. */
function prefixOf(connection: StoreConnection): string {
  if (connection.prefix === undefined || connection.prefix === "") {
    return "";
  }
  const clean = cleanStorePath(requireSetting(connection, "prefix").replace(/^\//, ""));
  if (clean === null) {
    throw new StoreError(
      "config",
      `Store "${connection.$name}": "prefix" is a folder in the bucket, such as "site/media".`,
    );
  }
  return `${clean}/`;
}

/** The service's address and the region its signatures name. */
interface Service {
  endpoint: string;
  region: string;
}

function serviceOf(connection: StoreConnection): Service {
  if (connection.endpoint === undefined || connection.endpoint === "") {
    const region = requireSetting(connection, "region");
    if (!/^[a-z0-9-]+$/.test(region)) {
      throw new StoreError("config", `Store "${connection.$name}": "region" is not a region name.`);
    }
    return { endpoint: `https://s3.${region}.amazonaws.com`, region };
  }
  const named = connection.region !== undefined && connection.region !== "";
  return {
    endpoint: storeAddress(connection, "endpoint"),
    region: named ? requireSetting(connection, "region") : "auto",
  };
}

// oxlint-disable-next-line typescript/no-extraneous-class, unicorn/no-static-only-class -- the extension capability contract dispatches static methods on the class export named by the descriptor title (specs/extensions.md §6.1)
export class S3 {
  /** Read the definition and its secrets. Contacts nothing. */
  static open(connection: StoreConnection, env: HostEnvironment): StoreBackend {
    const { endpoint, region } = serviceOf(connection);
    return new S3Backend({
      base: `${endpoint}/${encodeStrict(requireSetting(connection, "bucket"))}`,
      credentials: {
        accessKeyId: requireSecret(connection, "accessKeyIdEnv", env),
        secretAccessKey: requireSecret(connection, "secretAccessKeyEnv", env),
      },
      prefix: prefixOf(connection),
      region,
      store: connection.$name,
    });
  }

  /** @returns {Promise<TestConnectionResult>} What works, in a sentence */
  static testConnection(
    connection: JsonObject,
    env: HostEnvironment,
  ): Promise<TestConnectionResult> {
    return testStore(S3, connection, env);
  }
}
