/** An S3 service in memory: ListObjectsV2, HEAD, GET with ranges, PUT, copy and DELETE. */

import { createHash } from "node:crypto";

interface StoredObject {
  body: Uint8Array<ArrayBuffer>;
  type: string;
  cacheControl: string | null;
  modified: Date;
}

export interface FakeOptions {
  pageSize?: number;
  /** Answer a conditional write with 501, as a service without them does. */
  unconditional?: boolean;
  /** Take a conditional write and overwrite anyway, as Garage does. */
  ignoresCondition?: boolean;
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const etag = (object: StoredObject) => `"${createHash("md5").update(object.body).digest("hex")}"`;
const failure = (status: number, code: string, message = code) =>
  new Response(
    `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`,
    {
      status,
    },
  );

export class FakeS3 {
  readonly objects = new Map<string, StoredObject>();
  /** What was asked. Copied, because a request's headers go when it has been answered. */
  readonly requests: { headers: [string, string][]; method: string; path: string }[] = [];
  /** Answers the next request instead of the service, once each. */
  readonly answers: Response[] = [];
  readonly #options: FakeOptions;
  readonly #server;

  constructor(options: FakeOptions = {}) {
    this.#options = options;
    this.#server = Bun.serve({ fetch: async (request) => await this.#handle(request), port: 0 });
  }

  get endpoint(): string {
    return `http://localhost:${this.#server.port}`;
  }

  async stop() {
    await this.#server.stop(true);
  }

  put(key: string, text = key, cacheControl: string | null = null) {
    const body = new TextEncoder().encode(text);
    this.objects.set(key, { body, cacheControl, modified: new Date(), type: "text/plain" });
  }

  async #handle(request: Request): Promise<Response> {
    this.requests.push({
      headers: [...request.headers],
      method: request.method,
      path: new URL(request.url).pathname,
    });
    const planned = this.answers.shift();
    if (planned) {
      return planned;
    }
    const url = new URL(request.url);
    const [bucket, ...rest] = url.pathname.slice(1).split("/");
    if (bucket !== "acme") {
      return failure(404, "NoSuchBucket", "The specified bucket does not exist");
    }
    const key = decodeURIComponent(rest.join("/"));
    if (key === "") {
      return this.#list(url.searchParams);
    }
    if (request.method === "PUT") {
      return await this.#put(request, key);
    }
    if (request.method === "DELETE") {
      this.objects.delete(key);
      return new Response(null, { status: 204 });
    }
    const object = this.objects.get(key);
    if (!object) {
      return request.method === "HEAD"
        ? new Response(null, { status: 404 })
        : failure(404, "NoSuchKey");
    }
    return FakeS3.#read(request, object);
  }

  static #read(request: Request, object: StoredObject): Response {
    const headers = new Headers({
      "content-type": object.type,
      etag: etag(object),
      "last-modified": object.modified.toUTCString(),
    });
    if (request.method === "HEAD") {
      headers.set("content-length", String(object.body.length));
      return new Response(null, { headers });
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("range") ?? "");
    if (!range) {
      return new Response(object.body, { headers });
    }
    const [first, last] = [Number(range[1]), Number(range[2])];
    return first >= object.body.length
      ? failure(416, "InvalidRange")
      : new Response(object.body.slice(first, last + 1), { headers, status: 206 });
  }

  async #put(request: Request, key: string): Promise<Response> {
    const source = request.headers.get("x-amz-copy-source");
    if (source !== null) {
      const from = this.objects.get(decodeURIComponent(source).replace(/^\/acme\//, ""));
      if (!from) {
        return failure(404, "NoSuchKey");
      }
      this.objects.set(key, { ...from, modified: new Date() });
      return new Response("<CopyObjectResult><ETag>x</ETag></CopyObjectResult>");
    }
    if (request.headers.get("if-none-match") === "*" && !this.#options.ignoresCondition) {
      if (this.#options.unconditional) {
        return failure(501, "NotImplemented");
      }
      if (this.objects.has(key)) {
        return failure(412, "PreconditionFailed");
      }
    }
    this.objects.set(key, {
      body: await request.bytes(),
      cacheControl: request.headers.get("cache-control"),
      modified: new Date(),
      type: request.headers.get("content-type") ?? "",
    });
    return new Response(null);
  }

  #list(query: URLSearchParams): Response {
    const prefix = query.get("prefix") ?? "";
    const delimiter = query.get("delimiter");
    const rows = new Map<string, string>();
    for (const [key, object] of [...this.objects].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      const slash = delimiter === null ? -1 : key.indexOf(delimiter, prefix.length);
      if (slash === -1) {
        rows.set(
          key,
          `<Contents><Key>${escape(key)}</Key><LastModified>${object.modified.toISOString()}` +
            `</LastModified><ETag>${escape(etag(object))}</ETag><Size>${object.body.length}</Size></Contents>`,
        );
      } else {
        const folder = key.slice(0, slash + 1);
        rows.set(folder, `<CommonPrefixes><Prefix>${escape(folder)}</Prefix></CommonPrefixes>`);
      }
    }
    const start = Number(query.get("continuation-token") ?? 0);
    const end = start + (this.#options.pageSize ?? 1000);
    const more = end < rows.size;
    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
        `<IsTruncated>${more}</IsTruncated>${[...rows.values()].slice(start, end).join("")}` +
        `${more ? `<NextContinuationToken>${end}</NextContinuationToken>` : ""}</ListBucketResult>`,
    );
  }
}
