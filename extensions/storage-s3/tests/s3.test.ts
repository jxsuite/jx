import { afterEach, describe, expect, test } from "bun:test";
import { storeConformance } from "@jxsuite/storage/conformance";
import { StoreError } from "@jxsuite/storage/provider";
import type { JsonObject } from "@jxsuite/schema/types";
import { S3 } from "../src/S3.class.jxn";
import { FakeS3 } from "./fake-s3.ts";
import type { FakeOptions } from "./fake-s3.ts";

const env = { KEY: "id-value", SECRET: "secret-value" };
const running: FakeS3[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map(async (server) => await server.stop()));
});

function service(options: FakeOptions = {}) {
  const server = new FakeS3(options);
  running.push(server);
  return server;
}

const definition = (endpoint: string, extra: JsonObject = {}) => ({
  $name: "media",
  accessKeyIdEnv: "KEY",
  bucket: "acme",
  delivery: "site",
  endpoint,
  provider: "s3",
  secretAccessKeyEnv: "SECRET",
  ...extra,
});

function open(options: FakeOptions = {}, extra: JsonObject = {}) {
  const server = service(options);
  return { backend: S3.open(definition(server.endpoint, extra), env), server };
}

const rejection = async <T>(action: Promise<T>) => {
  try {
    await action;
  } catch (error) {
    return error instanceof StoreError ? error : null;
  }
  return null;
};

for (const [options, extra] of [
  [{ pageSize: 2 }, {}],
  [{ ignoresCondition: true }, {}],
  [{ unconditional: true }, { prefix: "/site/media/", region: "us-east-1" }],
] as const) {
  describe(`conforms (${JSON.stringify({ ...options, ...extra })})`, () => {
    for (const check of storeConformance(() => Promise.resolve(open(options, extra).backend))) {
      test(check.name, check.run);
    }
  });
}

describe("requests", () => {
  test("are signed, path-addressed, and kept inside the prefix", async () => {
    const { backend, server } = open({}, { prefix: "site" });
    server.put("other/secret.txt");
    server.put("site/a.txt");
    const { entries } = await backend.list("");
    expect(entries.map((entry) => entry.path)).toEqual(["a.txt"]);
    const [request] = server.requests;
    expect(request?.path).toBe("/acme");
    const headers = new Headers(request?.headers);
    expect(headers.get("authorization")).toStartWith("AWS4-HMAC-SHA256 Credential=id-value/");
    expect(JSON.stringify(request)).not.toContain("secret-value");
  });

  test("a stored size carries its cache lifetime and type", async () => {
    const { backend, server } = open();
    const options = { cacheControl: "public, max-age=1", mediaType: "image/webp" };
    await backend.write("a.webp", new Blob(["x"]), options);
    expect(server.objects.get("a.webp")).toMatchObject({
      cacheControl: "public, max-age=1",
      type: "image/webp",
    });
  });

  test("a busy service is asked again", async () => {
    const { backend, server } = open();
    server.put("a.txt");
    server.answers.push(new Response(null, { headers: { "retry-after": "0" }, status: 503 }));
    expect(await backend.stat("a.txt")).not.toBeNull();
    expect(server.requests).toHaveLength(2);
  });
});

describe("listings", () => {
  test("give a digest for a single-part upload only, and hide folder markers", async () => {
    const { backend, server } = open();
    server.put("f/");
    server.put("f/a & b.txt", "hello");
    const { entries } = await backend.list("f");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      digest: "5d41402abc4b2a76b9719d911017c592",
      path: "f/a & b.txt",
      size: 5,
    });
    server.answers.push(
      new Response(
        '<ListBucketResult><Contents><Key>big.mp4</Key><ETag>"abc-3"</ETag><Size>9</Size></Contents></ListBucketResult>',
      ),
    );
    const parts = await backend.list("");
    expect(parts.entries).toEqual([
      { modified: "", path: "big.mp4", revision: "abc-3", size: 9, type: "file" },
    ]);
  });

  test("walk reads every page", async () => {
    const { backend, server } = open({ pageSize: 1 });
    for (const key of ["w/1", "w/x/2", "w/x/y/3"]) {
      server.put(key);
    }
    expect(await backend.walk!("w")).toHaveLength(3);
    expect(await backend.walk!("")).toHaveLength(3);
  });

  test("a marked folder is empty, and one nothing marks is not there", async () => {
    const { backend, server } = open();
    server.put("empty/");
    expect(await backend.list("empty")).toEqual({ entries: [] });
    const typo = await rejection(backend.list("typo"));
    expect(typo?.code).toBe("not-found");
  });
});

describe("a refusal", () => {
  const refused = (status: number, code: string) =>
    new Response(
      `<Error><Code>${code}</Code><Message>Said so</Message><StringToSign>private</StringToSign></Error>`,
      { status },
    );

  test.each([
    [403, "AccessDenied", "denied"],
    [400, "AuthorizationHeaderMalformed", "config"],
    [404, "NoSuchBucket", "config"],
    [405, "MethodNotAllowed", "unavailable"],
  ])("%i %s is %s, with the service's own message", async (status, code, expected) => {
    const { backend, server } = open();
    server.answers.push(refused(status, code));
    const error = await rejection(backend.list(""));
    expect(String(error?.code)).toBe(expected);
    expect(error?.message).toContain(`${code}: Said so`);
    expect(error?.message).not.toContain("private");
  });

  test("with no body names the status", async () => {
    const { backend, server } = open();
    server.answers.push(new Response(null, { status: 403 }));
    const error = await rejection(backend.stat("a.txt"));
    expect(error?.message).toContain("HTTP 403");
  });

  test("a page that is not S3's is a wrong address", async () => {
    const { backend, server } = open();
    server.answers.push(new Response("<html><body>Welcome</body></html>"));
    const error = await rejection(backend.list(""));
    expect(error?.message).toContain('Check "endpoint" and "bucket"');
  });

  test("a copy that fails after answering 200 keeps the original", async () => {
    const { backend, server } = open();
    server.put("a.txt");
    const move = backend.move("a.txt", "b.txt");
    // The two lookups pass through; the copy is the third request.
    server.answers.push(
      new Response(null, { headers: { etag: '"1"' } }),
      new Response(null, { status: 404 }),
      refused(200, "InternalError"),
    );
    const error = await rejection(move);
    expect(error?.message).toContain("InternalError");
    expect(server.objects.has("a.txt")).toBe(true);
  });

  test("a write the service then denies having is reported", async () => {
    const { backend, server } = open();
    server.answers.push(new Response(null), new Response(null, { status: 404 }));
    const error = await rejection(backend.write("a.txt", new Blob(["x"]), {}));
    expect(error?.code).toBe("unavailable");
  });
});

test("a name taken between the look and the write is refused, not replaced", async () => {
  const { backend, server } = open();
  server.answers.push(new Response(null, { status: 404 }), new Response(null, { status: 412 }));
  const write = backend.write("a.txt", new Blob(["late"]), { ifAbsent: true });
  const refusal = await rejection(write);
  expect(refusal?.code).toBe("exists");
  expect(server.objects.size).toBe(0);
});

test("a range past the end of a file is no bytes", async () => {
  const { backend, server } = open();
  server.put("a.txt", "abc");
  const part = await backend.read("a.txt", { first: 10, last: 20 });
  expect(await new Response(part).text()).toBe("");
});

describe("a definition", () => {
  const problem = (extra: JsonObject, variables: Record<string, string> = env) => {
    try {
      S3.open(definition("https://s3.example.com", extra), variables);
    } catch (error) {
      return error instanceof StoreError ? error.message : String(error);
    }
    return null;
  };

  test("needs a bucket, both credentials, and a usable prefix and region", () => {
    expect(problem({})).toBeNull();
    expect(problem({ endpoint: "", region: "eu-west-1" })).toBeNull();
    expect(problem({ bucket: "" })).toContain('needs "bucket"');
    expect(problem({}, { KEY: "k" })).toContain("reads SECRET");
    expect(problem({ prefix: "../up" })).toContain('"prefix" is a folder');
    expect(problem({ endpoint: "" })).toContain('needs "region"');
    expect(problem({ endpoint: "", region: "evil.example/" })).toContain("not a region name");
    expect(problem({ endpoint: "http://s3.example.com" })).toContain("must use https");
  });

  test("is tested through the shared connection test", async () => {
    const server = service();
    expect(await S3.testConnection(definition(server.endpoint), env)).toEqual({
      detail: "Files can be read and added.",
      ok: true,
    });
    expect(server.objects.size).toBe(0);
  });
});
