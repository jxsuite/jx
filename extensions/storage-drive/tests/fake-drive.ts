/**
 * A Google Drive in memory, behind `fetch`: the token exchange, listings, metadata, downloads with
 * ranges, and both ways to upload. An assertion is verified with node's own RSA, so what signs it
 * is not what checks it.
 */

import { createHash, createVerify, generateKeyPairSync } from "node:crypto";
import type { JsonObject } from "@jxsuite/schema/types";
import { FOLDER } from "../src/client.ts";
import type { DriveFile } from "../src/client.ts";

export const EMAIL = "site@project.iam.gserviceaccount.com";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});

/** The key file Google gives for the account, with a key made for this run. */
export const KEY_FILE = JSON.stringify({
  client_email: EMAIL,
  private_key: privateKey,
  private_key_id: "key-1",
  token_uri: "https://elsewhere.example/token",
  type: "service_account",
});

interface Stored {
  file: DriveFile;
  body: Uint8Array<ArrayBuffer>;
  trashed: boolean;
}

export interface FakeOptions {
  pageSize?: number;
  /** The folder is in a person's own Drive. */
  personal?: boolean;
  /** The account can read and not add. */
  viewer?: boolean;
  /** Several folders cannot be searched in one request, as with a folder anyone may read. */
  separate?: boolean;
  /** A listing never shows what was added after the drive was made, as one that lags does not. */
  lags?: boolean;
}

export const refusal = (status: number, reason: string, message = "Said so") =>
  Response.json({ error: { code: status, errors: [{ reason }], message } }, { status });

const decoded = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
/** Give a file its bytes, and what Drive says of them. */
function fill(stored: Stored, body: Uint8Array<ArrayBuffer> | null) {
  if (body) {
    stored.body = body;
    stored.file.size = String(body.byteLength);
    stored.file.md5Checksum = createHash("md5").update(body).digest("hex");
  }
}

/** A file's bytes, or the range of them that is asked for. */
function download({ body, file }: Stored, range: string | null): Response {
  const asked = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
  if (!asked) {
    return new Response(body, { headers: { "content-type": file.mimeType } });
  }
  const first = Number(asked[1]);
  return first >= body.byteLength
    ? new Response("past the end", { status: 416 })
    : new Response(body.slice(first, Number(asked[2]) + 1), { status: 206 });
}

let drives = 0;

export class FakeDrive {
  /** The shared folder's id. Different in every drive, so no test shares a connection. */
  readonly folder: string;
  readonly files = new Map<string, Stored>();
  readonly requests: { body: string; headers: Headers; method: string; url: URL }[] = [];
  /** Answers the next API request instead of the service, once each. */
  readonly answers: (Response | Error)[] = [];
  /** The same for the token exchange. */
  readonly tokenAnswers: Response[] = [];
  readonly assertions: { claims: JsonObject; header: JsonObject }[] = [];
  expiresIn = 3600;
  readonly #options: FakeOptions;
  readonly #sessions = new Map<string, { id: string | null; metadata: Partial<DriveFile> }>();
  readonly #tokens = new Set<string>();
  readonly #real = globalThis.fetch;
  #time = Date.parse("2026-01-01T00:00:00Z");
  #next = 0;

  constructor(options: FakeOptions = {}) {
    this.#options = options;
    drives += 1;
    this.folder = `root-${drives}`;
    this.#store({ id: this.folder, mimeType: FOLDER, name: "Site" }, null);
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const { origin } = new URL(request.url);
        return origin.endsWith("googleapis.com")
          ? await this.#handle(request)
          : await this.#real(input, init);
      },
      { preconnect: this.#real.preconnect },
    );
  }

  stop() {
    globalThis.fetch = this.#real;
  }

  /** End every token there is. */
  withdraw() {
    this.#tokens.clear();
  }

  /** Add a file at a path, making its folders. Answers its id. */
  put(path: string, text = path, extra: Partial<DriveFile> = {}): string {
    const segments = path.split("/");
    const name = segments.pop() ?? "";
    let parent = this.folder;
    for (const segment of segments) {
      const found = this.#folderNamed(segment, parent);
      parent = found?.file.id ?? this.add({ mimeType: FOLDER, name: segment, parents: [parent] });
    }
    return this.add({ mimeType: "image/jpeg", name, parents: [parent], ...extra }, text);
  }

  add(metadata: Partial<DriveFile>, text = ""): string {
    const body = metadata.mimeType === FOLDER ? null : new TextEncoder().encode(text);
    return this.#store(metadata, body).file.id;
  }

  /** The names of what is in the shared folder and not in the trash, at any depth. */
  names(): string[] {
    return [...this.files.values()]
      .flatMap(({ file, trashed }) => (trashed || file.id === this.folder ? [] : [file.name]))
      .toSorted();
  }

  #folderNamed(name: string, parent: string): Stored | undefined {
    return [...this.files.values()].find(
      ({ file }) => file.name === name && file.parents?.includes(parent),
    );
  }

  #now(): string {
    this.#time += 1000;
    return new Date(this.#time).toISOString();
  }

  #store(metadata: Partial<DriveFile>, body: Uint8Array<ArrayBuffer> | null): Stored {
    this.#next += 1;
    const now = this.#now();
    const file: DriveFile = {
      createdTime: now,
      id: `id-${String(this.#next).padStart(4, "0")}`,
      mimeType: "application/octet-stream",
      modifiedTime: now,
      name: "Untitled",
      ...metadata,
    };
    const stored = { body: body ?? new Uint8Array(), file, trashed: false };
    this.files.set(file.id, stored);
    fill(stored, body);
    return stored;
  }

  async #handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const bytes = new Uint8Array(await request.arrayBuffer());
    const body = Buffer.from(bytes).toString("latin1");
    this.requests.push({ body, headers: request.headers, method: request.method, url });
    if (url.href === "https://oauth2.googleapis.com/token") {
      return this.tokenAnswers.shift() ?? this.#exchange(new URLSearchParams(body));
    }
    const planned = this.answers.shift();
    if (planned instanceof Error) {
      throw planned;
    }
    if (planned) {
      return planned;
    }
    const session = this.#sessions.get(url.searchParams.get("upload_id") ?? "");
    if (session) {
      return this.#finish(session.id, session.metadata, bytes);
    }
    if (!this.#tokens.has(request.headers.get("authorization")?.replace("Bearer ", "") ?? "")) {
      return refusal(401, "authError", "Invalid Credentials");
    }
    return this.#answer(request, url, bytes);
  }

  #exchange(form: URLSearchParams): Response {
    const [header = "", claims = "", signature = ""] = (form.get("assertion") ?? "").split(".");
    const verified = createVerify("RSA-SHA256")
      .update(`${header}.${claims}`)
      .verify(publicKey, signature, "base64url");
    if (!verified || form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer") {
      const error = { error: "invalid_grant", error_description: "Invalid JWT Signature." };
      return Response.json(error, { status: 400 });
    }
    this.assertions.push({ claims: decoded(claims), header: decoded(header) });
    const token = `token-${this.assertions.length}`;
    this.#tokens.add(token);
    return Response.json({
      access_token: token,
      expires_in: this.expiresIn,
      token_type: "Bearer",
    });
  }

  #answer(request: Request, url: URL, bytes: Uint8Array<ArrayBuffer>): Response {
    const { method } = request;
    const id = /\/files\/([^/]+)$/.exec(url.pathname)?.[1] ?? null;
    if (id === "generateIds") {
      const ids = Array.from(
        { length: 3 },
        (_, i) => `made-${this.#next}-${this.requests.length}-${i}`,
      );
      return Response.json({ ids });
    }
    if (id === null && method === "GET") {
      return this.#list(url.searchParams);
    }
    const stored = id === null ? null : this.files.get(id);
    if (stored === undefined || stored?.trashed) {
      return refusal(404, "notFound", `File not found: ${id}.`);
    }
    if (method === "GET" && stored) {
      return url.searchParams.get("alt") === "media"
        ? download(stored, request.headers.get("range"))
        : this.#show(stored);
    }
    if (this.#options.viewer || this.#options.personal) {
      return refusal(403, "insufficientFilePermissions");
    }
    const text = new TextDecoder().decode(bytes);
    switch (url.searchParams.get("uploadType")) {
      case "multipart": {
        const boundary = request.headers.get("content-type")?.split("boundary=")[1] ?? "";
        const raw = Buffer.from(bytes);
        const parts = raw.toString("latin1").split(`--${boundary}`);
        const [metadata = "", media = ""] = parts
          .slice(1, 3)
          .map((part) => part.slice(part.indexOf("\r\n\r\n") + 4, -2));
        const described = JSON.parse(Buffer.from(metadata, "latin1").toString("utf8"));
        return this.#finish(id, described, new Uint8Array(Buffer.from(media, "latin1")));
      }
      case "resumable": {
        // SAFETY: the client under test sends a file's fields, and the tests check what is kept.
        const metadata = JSON.parse(text) as Partial<DriveFile>;
        if (metadata.id !== undefined && this.files.has(metadata.id)) {
          return refusal(409, "fileIdInUse");
        }
        const key = `session-${this.#sessions.size}`;
        this.#sessions.set(key, { id, metadata });
        const location = `https://www.googleapis.com/upload/drive/v3/files?upload_id=${key}`;
        return new Response(null, { headers: { location } });
      }
      default: {
        // SAFETY: as above, with the mark that puts a file in the trash.
        const changes = JSON.parse(text) as Partial<DriveFile> & { trashed?: boolean };
        if (stored) {
          const { trashed = false, ...fields } = changes;
          const added = url.searchParams.get("addParents");
          Object.assign(stored.file, fields, { modifiedTime: this.#now() });
          if (added !== null) {
            stored.file.parents = [added];
          }
          stored.trashed = trashed;
          return Response.json(stored.file);
        }
        return this.#finish(null, changes, null);
      }
    }
  }

  #finish(id: string | null, metadata: Partial<DriveFile>, body: Uint8Array<ArrayBuffer> | null) {
    const stored = id === null ? undefined : this.files.get(id);
    if (stored) {
      fill(stored, body);
      stored.file.modifiedTime = this.#now();
      return Response.json(stored.file);
    }
    if (metadata.id !== undefined && this.files.has(metadata.id)) {
      return refusal(409, "fileIdInUse");
    }
    return Response.json(this.#store(metadata, body).file);
  }

  #show({ file }: Stored): Response {
    const { personal = false, viewer = false } = this.#options;
    const shown = { ...file, capabilities: { canAddChildren: !viewer } };
    return Response.json(personal ? shown : { ...shown, driveId: "shared-drive" });
  }

  #list(query: URLSearchParams): Response {
    const asked = (query.get("q") ?? "").matchAll(/'([^']+)' in parents/g);
    const parents = new Set(Array.from(asked, ([, id]) => id ?? ""));
    if (this.#options.separate && parents.size > 1) {
      return refusal(403, "insufficientFilePermissions");
    }
    const all = [...this.files.values()].filter(
      ({ file, trashed }) =>
        !trashed &&
        file.parents?.some((id) => parents.has(id)) &&
        !(this.#options.lags && file.id.startsWith("made-")),
    );
    const start = Number(query.get("pageToken") ?? 0);
    const end = start + (this.#options.pageSize ?? 1000);
    const files = all.slice(start, end).map(({ file }) => file);
    return Response.json(end < all.length ? { files, nextPageToken: String(end) } : { files });
  }
}
