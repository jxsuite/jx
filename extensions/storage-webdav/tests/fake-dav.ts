/** A WebDAV server in memory: PROPFIND, GET with ranges, PUT, MKCOL, MOVE and DELETE. */

import { createHash } from "node:crypto";

export interface FakeOptions {
  /** Name resources by whole addresses rather than by paths, as some servers do. */
  absolute?: boolean;
  /** Take a conditional write and overwrite anyway. */
  ignoresCondition?: boolean;
  /** Give no ETags, as nginx does. */
  noEtags?: boolean;
  /** Answer a range with the whole file, as RFC 9110 allows. */
  wholeFiles?: boolean;
}

export const USER = "zoë";
export const PASSWORD = "a-secret-that-stays-here";
/** The directory a store is given, inside the server's own tree as Nextcloud's is. */
const HOME = "/remote.php/dav/files/zoë";

interface StoredFile {
  body: Uint8Array<ArrayBuffer>;
  type: string;
  modified: Date;
}

interface Asked {
  headers: [string, string][];
  method: string;
  /** Below the store's directory, decoded. */
  path: string;
}

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
const plain = (status: number) => new Response(null, { status });
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

export class FakeDav {
  /** Files by path below the store's directory, each with a leading slash. */
  readonly files = new Map<string, StoredFile>();
  readonly folders = new Set([""]);
  readonly requests: Asked[] = [];
  /** Answers the next request instead of the server, once each. */
  readonly answers: Response[] = [];
  readonly #options: FakeOptions;
  readonly #server;

  constructor(options: FakeOptions = {}) {
    this.#options = options;
    this.#server = Bun.serve({ fetch: async (request) => await this.#handle(request), port: 0 });
  }

  get origin(): string {
    return `http://localhost:${this.#server.port}`;
  }

  get url(): string {
    return this.origin + encodeURI(HOME);
  }

  async stop() {
    await this.#server.stop(true);
  }

  /** Put a file there, with its folders. */
  put(path: string, text = path) {
    const segments = path.split("/").slice(0, -1);
    for (const at of segments.keys()) {
      this.folders.add(`/${segments.slice(0, at + 1).join("/")}`);
    }
    const body = new TextEncoder().encode(text);
    this.files.set(`/${path}`, { body, modified: new Date(), type: "image/jpeg" });
  }

  /** The methods asked for since the last call. */
  methods(): string[] {
    return this.requests.splice(0).map(({ method }) => method);
  }

  async #handle(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const named = decodeURIComponent(pathname).slice(HOME.length);
    const path = named.replace(/\/$/, "");
    this.requests.push({ headers: [...request.headers], method: request.method, path });
    const planned = this.answers.shift();
    if (planned) {
      return planned;
    }
    const sent = Buffer.from(request.headers.get("authorization")?.slice(6) ?? "", "base64");
    if (sent.toString() !== `${USER}:${PASSWORD}`) {
      return new Response(null, {
        headers: { "www-authenticate": 'Basic realm="x"' },
        status: 401,
      });
    }
    if (this.folders.has(path) && !named.endsWith("/")) {
      // As Apache does.
      return new Response(null, { headers: { location: `${pathname}/` }, status: 301 });
    }
    switch (request.method) {
      case "PROPFIND": {
        return this.#describe(path, request.headers.get("depth") === "1");
      }
      case "PUT": {
        return await this.#put(request, path);
      }
      case "MKCOL": {
        return this.#makeFolder(path);
      }
      case "MOVE": {
        return this.#move(request, path);
      }
      case "DELETE": {
        return plain(this.files.delete(path) ? 204 : 404);
      }
      default: {
        return this.#read(request, path);
      }
    }
  }

  #describe(path: string, inside: boolean): Response {
    if (!this.folders.has(path) && !this.files.has(path)) {
      return plain(404);
    }
    const names = [...this.folders, ...this.files.keys()];
    const inner = names.filter((name) => name !== "" && parentOf(name) === path);
    const listed = inside && this.folders.has(path) ? [path, ...inner] : [path];
    return new Response(
      `<?xml version="1.0"?>\n<d:multistatus xmlns:d="DAV:">${listed.map((name) => this.#resource(name)).join("")}</d:multistatus>`,
      { headers: { "content-type": "application/xml" }, status: 207 },
    );
  }

  #resource(path: string): string {
    const file = this.files.get(path);
    const address = encodeURI(HOME + path).replaceAll(/[?#]/g, (char) => encodeURIComponent(char));
    const href = `${this.#options.absolute ? this.origin : ""}${address}${file ? "" : "/"}`;
    const known = file
      ? `<d:resourcetype/><d:getcontentlength>${file.body.length}</d:getcontentlength>` +
        `<d:getlastmodified>${file.modified.toUTCString()}</d:getlastmodified>` +
        `<d:getcontenttype>${file.type}</d:getcontenttype>${this.#etag(file)}`
      : "<d:resourcetype><d:collection/></d:resourcetype>";
    return (
      `<d:response><d:href>${escape(href)}</d:href><d:propstat><d:prop>${known}</d:prop>` +
      `<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
    );
  }

  #etag(file: StoredFile): string {
    const hash = createHash("md5").update(file.body).digest("hex");
    return this.#options.noEtags ? "" : `<d:getetag>&quot;${hash}&quot;</d:getetag>`;
  }

  #read(request: Request, path: string): Response {
    const file = this.files.get(path);
    if (!file) {
      return plain(404);
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("range") ?? "");
    if (!range || this.#options.wholeFiles) {
      return new Response(file.body);
    }
    const [first, last] = [Number(range[1]), Number(range[2])];
    return first >= file.body.length
      ? plain(416)
      : new Response(file.body.slice(first, last + 1), { status: 206 });
  }

  async #put(request: Request, path: string): Promise<Response> {
    if (!this.folders.has(parentOf(path))) {
      return plain(409);
    }
    const conditional = request.headers.get("if-none-match") === "*";
    if (conditional && this.files.has(path) && !this.#options.ignoresCondition) {
      return plain(412);
    }
    this.files.set(path, {
      body: await request.bytes(),
      modified: new Date(),
      type: request.headers.get("content-type") ?? "",
    });
    return plain(201);
  }

  #makeFolder(path: string): Response {
    if (this.folders.has(path)) {
      return plain(405);
    }
    if (!this.folders.has(parentOf(path))) {
      return plain(409);
    }
    this.folders.add(path);
    return plain(201);
  }

  #move(request: Request, path: string): Response {
    const target = new URL(request.headers.get("destination") ?? "").pathname;
    const to = decodeURIComponent(target).slice(HOME.length);
    const file = this.files.get(path);
    if (!file) {
      return plain(404);
    }
    if (this.files.has(to) && request.headers.get("overwrite") === "F") {
      return plain(412);
    }
    if (!this.folders.has(parentOf(to))) {
      return plain(409);
    }
    this.files.delete(path);
    this.files.set(to, file);
    return plain(201);
  }
}
