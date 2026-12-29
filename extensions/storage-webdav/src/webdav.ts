/** The `webdav` storage provider: a directory on a WebDAV server (specs/storage.md §10.3). */

import { encodeStorePath } from "@jxsuite/schema/asset-store";
import type { HostEnvironment, TestConnectionResult } from "@jxsuite/schema/format-registry";
import type { JsonObject } from "@jxsuite/schema/types";
import {
  StoreError,
  bodyOf,
  parseXml,
  requireSecret,
  sendRequest,
  storeAddress,
  testStore,
  textOfChild,
} from "@jxsuite/storage/provider";
import type {
  BackendWriteOptions,
  ByteRange,
  SendOptions,
  StoreBackend,
  StoreCapabilities,
  StoreConnection,
  StoreEntry,
  StoreListing,
} from "@jxsuite/storage/provider";
import { PROPFIND_BODY, pathSegments, readMultistatus } from "./multistatus.ts";
import type { Resource } from "./multistatus.ts";

/** How long the server may take to describe a folder: a full one takes a slow disk a while. */
const DESCRIBE_MS = 60_000;

interface DavSettings {
  /** The store's name in the project, for messages. */
  store: string;
  /** The directory's address, with no trailing slash. */
  base: string;
  authorization: string;
}

interface DavRequest {
  headers?: Record<string, string>;
  body?: Blob;
  /** Statuses the caller reads itself; any other failure rejects. */
  expect?: number[];
  retry?: boolean;
  answerMs?: number;
}

/** The folder a path is in; `""` is the store's own. */
function folderOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

function entryOf(resource: Resource, path: string): StoreEntry {
  const { folder, mediaType, modified, revision, size } = resource;
  if (folder) {
    return { modified, path, revision: "", size: 0, type: "directory" };
  }
  const entry: StoreEntry = { modified, path, revision, size, type: "file" };
  if (mediaType !== "") {
    entry.mediaType = mediaType;
  }
  return entry;
}

/** Whether a redirect says no more than that an address is a folder's, by the slash it adds. */
function namesFolder(target: URL, asked: string): boolean {
  const same =
    pathSegments(target.href, asked)?.join("/") === pathSegments(asked, asked)?.join("/");
  return same && target.pathname.endsWith("/") && !asked.endsWith("/");
}

/** The part of a whole file a range asks for, for a server that answers with all of it. */
function cut({ first, last }: ByteRange): TransformStream<Uint8Array, Uint8Array> {
  let position = 0;
  return new TransformStream({
    transform(chunk, controller) {
      const part = chunk.subarray(Math.max(0, first - position), Math.max(0, last + 1 - position));
      position += chunk.byteLength;
      if (part.byteLength > 0) {
        controller.enqueue(part);
      }
      if (position > last) {
        controller.terminate();
      }
    },
  });
}

class DavBackend implements StoreBackend {
  readonly #settings: DavSettings;
  /** Folders known to be there, or being made. */
  readonly #folders = new Map<string, Promise<void>>();

  constructor(settings: DavSettings) {
    this.#settings = settings;
  }

  /** No server says reliably what an account may do, so a refusal is found when it is met. */
  // oxlint-disable-next-line eslint/class-methods-use-this -- the answer is the same for every WebDAV connection
  capabilities(): Promise<StoreCapabilities> {
    return Promise.resolve({ copy: true, move: true, write: true });
  }

  /** A folder whole: the protocol has no pages. */
  async list(dir: string): Promise<StoreListing> {
    const { base, store } = this.#settings;
    const address = `${this.#url(dir)}${dir === "" ? "" : "/"}`;
    const resources = await this.#describe(address, "1");
    if (resources === null) {
      throw dir === "" ? this.#noDirectory() : this.#missing(dir);
    }
    const asked = (pathSegments(address, base) ?? []).map((name) => name.normalize("NFC"));
    const inside = resources.filter(({ segments }) =>
      asked.every((name, at) => segments[at]?.normalize("NFC") === name),
    );
    const self = inside.find(({ segments }) => segments.length === asked.length);
    if (!self) {
      const told = resources[0]?.segments.join("/") ?? "";
      throw new StoreError(
        "config",
        `Store "${store}": asked for "/${asked.join("/")}", the server describes "/${told}". Set ` +
          `"url" to the address the server uses itself.`,
      );
    }
    if (!self.folder) {
      throw this.#missing(dir);
    }
    const prefix = dir === "" ? "" : `${dir}/`;
    const entries = inside.flatMap((resource) => {
      const [name, ...deeper] = resource.segments.slice(asked.length);
      return name === undefined || deeper.length > 0 ? [] : [entryOf(resource, prefix + name)];
    });
    return { entries };
  }

  async stat(path: string): Promise<StoreEntry | null> {
    const resources = await this.#describe(this.#url(path), "0");
    if (resources === null) {
      return null;
    }
    const [resource] = resources;
    if (!resource) {
      throw this.#error("denied", `the server does not describe "${path}" to this account.`);
    }
    return entryOf(resource, path);
  }

  async read(path: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    // The bytes as they are: a range of a compressed answer would be a range of something else.
    const whole = { "accept-encoding": "identity" };
    const headers = range ? { ...whole, range: `bytes=${range.first}-${range.last}` } : whole;
    const response = await this.#send("GET", path, { expect: [404, 416], headers });
    if (response.status === 404) {
      await response.body?.cancel();
      throw this.#missing(path);
    }
    if (response.status === 416) {
      // Nothing of the file is in the range, which is no bytes and not a failure.
      await response.body?.cancel();
      return new Blob([]).stream();
    }
    const body = bodyOf(response);
    return range && response.status !== 206 ? body.pipeThrough(cut(range)) : body;
  }

  async write(path: string, body: Blob, options: BackendWriteOptions): Promise<StoreEntry> {
    const { ifAbsent = false, mediaType = "application/octet-stream" } = options;
    // Some servers take the condition below and ignore it, so the name is always looked up first.
    if (ifAbsent && (await this.stat(path)) !== null) {
      throw this.#used(path);
    }
    await this.#makeFolder(folderOf(path));
    const replace = { "content-type": mediaType };
    const headers = ifAbsent ? { ...replace, "if-none-match": "*" } : replace;
    const response = await this.#send("PUT", path, {
      body,
      expect: ifAbsent ? [412] : [],
      headers,
      retry: !ifAbsent,
    });
    await response.body?.cancel();
    if (response.status === 412) {
      throw this.#used(path);
    }
    return await this.#written(path);
  }

  async move(from: string, to: string): Promise<StoreEntry> {
    const source = await this.stat(from);
    if (source?.type !== "file") {
      throw this.#missing(from);
    }
    // Refused by the request below too, but not by every server when the name is a folder's.
    if ((await this.stat(to)) !== null) {
      throw this.#used(to);
    }
    await this.#makeFolder(folderOf(to));
    const response = await this.#send("MOVE", from, {
      expect: [404, 412],
      headers: { destination: this.#url(to), overwrite: "F" },
      retry: false,
    });
    await response.body?.cancel();
    if (response.status === 412) {
      throw this.#used(to);
    }
    if (response.status === 404) {
      throw this.#missing(from);
    }
    return await this.#written(to);
  }

  /** A folder is looked for first, because a server removes one with everything in it. */
  async remove(path: string): Promise<void> {
    const entry = await this.stat(path);
    if (entry?.type !== "file") {
      return;
    }
    const response = await this.#send("DELETE", path, { expect: [404] });
    await response.body?.cancel();
  }

  /** Make a folder and those above it, once for each connection. */
  #makeFolder(dir: string): Promise<void> {
    if (dir === "") {
      return Promise.resolve();
    }
    const known = this.#folders.get(dir);
    if (known) {
      return known;
    }
    const made = this.#addFolder(dir);
    this.#folders.set(dir, made);
    made.catch(() => this.#folders.delete(dir));
    return made;
  }

  async #addFolder(dir: string): Promise<void> {
    if ((await this.#describe(`${this.#url(dir)}/`, "0")) !== null) {
      return;
    }
    await this.#makeFolder(folderOf(dir));
    try {
      const response = await this.#send("MKCOL", `${dir}/`, {});
      await response.body?.cancel();
    } catch (error) {
      // Servers refuse a folder another writer made in the meantime each in their own way.
      if ((await this.#describe(`${this.#url(dir)}/`, "0")) === null) {
        throw error;
      }
    }
  }

  #url(path: string): string {
    return `${this.#settings.base}/${encodeStorePath(path)}`;
  }

  /**
   * What the server says about an address and, at depth 1, what is directly in it. Null when there
   * is nothing there.
   */
  async #describe(address: string, depth: "0" | "1"): Promise<Resource[] | null> {
    const response = await this.#request("PROPFIND", address, {
      answerMs: DESCRIBE_MS,
      body: new Blob([PROPFIND_BODY]),
      expect: [301, 302, 307, 308, 404],
      headers: { "content-type": "application/xml; charset=utf-8", depth },
    });
    const answer = parseXml(await response.text());
    if (response.status === 404) {
      return null;
    }
    if (response.status >= 300) {
      // Only a redirect to the same address with a slash comes this far: it is a folder.
      return await this.#describe(`${address}/`, depth);
    }
    if (response.status !== 207 || answer?.name !== "multistatus") {
      throw this.#notWebDav();
    }
    return readMultistatus(answer, address);
  }

  /** What the server now says about a file just written. */
  async #written(path: string): Promise<StoreEntry> {
    const entry = await this.stat(path);
    if (entry === null) {
      throw this.#error("unavailable", `"${path}" was written, and the server does not show it.`);
    }
    return entry;
  }

  #send(method: string, path: string, request: DavRequest): Promise<Response> {
    return this.#request(method, this.#url(path), request);
  }

  async #request(method: string, url: string, request: DavRequest): Promise<Response> {
    const { authorization, store } = this.#settings;
    const { answerMs, body, expect = [], headers, retry = true } = request;
    const built = { headers: { ...headers, authorization }, method, url };
    const options: SendOptions = {
      // A lock is most often another request's, and gone a moment later.
      busy: ({ status }) => Promise.resolve(status === 423),
      redirect: (target) => namesFolder(target, url),
      retry,
    };
    if (answerMs !== undefined) {
      options.answerMs = answerMs;
    }
    const response = await sendRequest(
      store,
      () => (body === undefined ? built : { ...built, body }),
      options,
    );
    // Asked to change one file, a server answers 207 only to say that it did not.
    const refused = response.status === 207 && method !== "PROPFIND";
    if ((response.ok && !refused) || expect.includes(response.status)) {
      return response;
    }
    throw await this.#failure(method, response);
  }

  #error(code: StoreError["code"], message: string): StoreError {
    return new StoreError(code, `Store "${this.#settings.store}": ${message}`);
  }

  #missing(path: string): StoreError {
    return new StoreError("not-found", `Store "${this.#settings.store}" has nothing at "${path}".`);
  }

  #used(path: string): StoreError {
    return new StoreError("exists", `Store "${this.#settings.store}" already has "${path}".`);
  }

  #noDirectory(): StoreError {
    return this.#error("config", `there is no directory at ${this.#settings.base}. Check "url".`);
  }

  #notWebDav(): StoreError {
    const { base } = this.#settings;
    return this.#error(
      "config",
      `${base} does not answer as a WebDAV directory does. Check "url": a server's WebDAV address ` +
        `is often not the one its pages are at.`,
    );
  }

  /**
   * A refusal as the author should read it. Only the message Nextcloud and its like give is
   * repeated.
   */
  async #failure(method: string, response: Response): Promise<StoreError> {
    const { status } = response;
    if (status < 400 && status !== 207) {
      const code = method === "GET" ? "not-found" : "exists";
      return this.#error(code, "there is a folder of that name, and not a file.");
    }
    const said = textOfChild(parseXml(await response.text()) ?? undefined, "message");
    const detail = said === "" ? `HTTP ${status}` : `HTTP ${status}: ${said}`;
    if (status === 401) {
      const offered = response.headers.get("www-authenticate");
      return this.#error(
        "denied",
        offered === null || /\bbasic\b/i.test(offered)
          ? `the server refused this user name and password (${detail}).`
          : `the server does not accept a user name and password sent the Basic way (${detail}).`,
      );
    }
    if (status === 403) {
      return this.#error("denied", `this account is not allowed to do that (${detail}).`);
    }
    if (method === "PROPFIND" && status < 500) {
      return this.#notWebDav();
    }
    if (status === 405 || status === 501) {
      return this.#error("unsupported", `the server does not take ${method} here (${detail}).`);
    }
    if (status === 409) {
      return method === "MKCOL" ? this.#noDirectory() : this.#conflict(detail);
    }
    const reasons = new Map([
      [413, "the file is larger than the server takes"],
      [423, "the file is locked by another program"],
      [507, "the server has no room left"],
    ]);
    const reason = reasons.get(status);
    return this.#error(
      "unavailable",
      reason === undefined ? `the server answered ${detail}.` : `${reason} (${detail}).`,
    );
  }

  #conflict(detail: string): StoreError {
    return this.#error("unavailable", `the folder is not there any more (${detail}). Try again.`);
  }
}

/** The `Authorization` header for a user name and password (RFC 7617), in UTF-8. */
function basicAuthorization(connection: StoreConnection, env: HostEnvironment): string {
  const username = requireSecret(connection, "usernameEnv", env);
  const password = requireSecret(connection, "passwordEnv", env);
  // oxlint-disable-next-line eslint/no-control-regex -- control characters are what is refused
  if (username.includes(":") || /[\u0000-\u001F\u007F]/u.test(username + password)) {
    throw new StoreError(
      "config",
      `Store "${connection.$name}": the user name holds a colon, or it or the password a line ` +
        `break or another control character, and neither can be sent.`,
    );
  }
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  return `Basic ${btoa(String.fromCodePoint(...bytes))}`;
}

// oxlint-disable-next-line typescript/no-extraneous-class, unicorn/no-static-only-class -- the extension capability contract dispatches static methods on the class export named by the descriptor title (specs/extensions.md §6.1)
export class WebDAV {
  /** Read the definition and its secrets. Contacts nothing. */
  static open(connection: StoreConnection, env: HostEnvironment): StoreBackend {
    return new DavBackend({
      authorization: basicAuthorization(connection, env),
      base: storeAddress(connection, "url"),
      store: connection.$name,
    });
  }

  /** @returns {Promise<TestConnectionResult>} What works, in a sentence */
  static testConnection(
    connection: JsonObject,
    env: HostEnvironment,
  ): Promise<TestConnectionResult> {
    return testStore(WebDAV, connection, env);
  }
}
