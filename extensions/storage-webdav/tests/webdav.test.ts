import { afterEach, describe, expect, test } from "bun:test";
import { storeConformance } from "@jxsuite/storage/conformance";
import { StoreError } from "@jxsuite/storage/provider";
import type { JsonObject } from "@jxsuite/schema/types";
import { WebDAV } from "../src/WebDAV.class.jxn";
import { FakeDav, PASSWORD, USER } from "./fake-dav.ts";
import type { FakeOptions } from "./fake-dav.ts";

const env = { DAV_PASSWORD: PASSWORD, DAV_USER: USER };
const running: FakeDav[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map(async (server) => await server.stop()));
});

const definition = (url: string, extra: JsonObject = {}) => ({
  $name: "media",
  delivery: "site",
  passwordEnv: "DAV_PASSWORD",
  provider: "webdav",
  url,
  usernameEnv: "DAV_USER",
  ...extra,
});

function open(options: FakeOptions = {}) {
  const server = new FakeDav(options);
  running.push(server);
  return { backend: WebDAV.open(definition(server.url), env), server };
}

const rejection = async <T>(action: Promise<T>) => {
  try {
    await action;
  } catch (error) {
    return error instanceof StoreError ? error : null;
  }
  return null;
};
const text = async (body: Promise<ReadableStream<Uint8Array>>) =>
  await new Response(await body).text();

for (const options of [
  {},
  { absolute: true, noEtags: true },
  { ignoresCondition: true, wholeFiles: true },
] satisfies FakeOptions[]) {
  describe(`conforms (${JSON.stringify(options)})`, () => {
    for (const check of storeConformance(() => Promise.resolve(open(options).backend))) {
      test(check.name, check.run);
    }
  });
}

describe("requests", () => {
  test("carry the user name and password as UTF-8", async () => {
    const { backend, server } = open();
    server.put("a.jpg");
    expect(await backend.stat("a.jpg")).not.toBeNull();
    const headers = new Headers(server.requests[0]?.headers);
    const credentials = Buffer.from(`${USER}:${PASSWORD}`).toString("base64");
    expect(headers.get("authorization")).toBe(`Basic ${credentials}`);
  });

  test("a folder is looked for once for each connection, and made with those above it", async () => {
    const { backend, server } = open();
    await Promise.all(
      ["a", "b"].map((name) => backend.write(`x/y/${name}.txt`, new Blob([name]), {})),
    );
    expect(server.methods().filter((method) => method === "MKCOL")).toHaveLength(2);
    await backend.write("x/y/c.txt", new Blob(["c"]), {});
    expect(server.methods()).toEqual(["PUT", "PROPFIND"]);
  });

  test("a folder that is there is written into", async () => {
    const { backend, server } = open();
    server.put("x/a.txt");
    await backend.write("x/b.txt", new Blob(["b"]), {});
    expect(server.methods()).toEqual(["PROPFIND", "PUT", "PROPFIND"]);
  });

  test("a folder another writer made first is used, however the server says so", async () => {
    const { backend, server } = open();
    server.answers.push(new Response(null, { status: 404 }), new Response(null, { status: 403 }));
    server.folders.add("/x");
    await backend.write("x/a.txt", new Blob(["a"]), {});
    expect(server.files.has("/x/a.txt")).toBe(true);
  });

  test("a folder that cannot be made says why", async () => {
    const { backend, server } = open();
    const none = new Response(null, { status: 404 });
    server.answers.push(none, new Response(null, { status: 403 }));
    const error = await rejection(backend.write("x/a.txt", new Blob(["a"]), {}));
    expect(error?.code).toBe("denied");
  });

  test("a locked file is asked for again", async () => {
    const { backend, server } = open();
    server.put("a.jpg");
    server.answers.push(new Response(null, { status: 423 }));
    expect(await backend.stat("a.jpg")).not.toBeNull();
  });
});

describe("a folder", () => {
  test("is described, never removed or moved, and is not read as a file", async () => {
    const { backend, server } = open();
    server.put("dir/a.jpg");
    expect(await backend.stat("dir")).toMatchObject({ path: "dir", type: "directory" });
    await backend.remove("dir");
    expect(server.files.size).toBe(1);
    const moved = await rejection(backend.move("dir", "other"));
    expect(moved?.code).toBe("not-found");
    const read = await rejection(backend.read("dir"));
    expect(read?.code).toBe("not-found");
    const written = await rejection(backend.write("dir", new Blob(["x"]), {}));
    expect(written?.code).toBe("exists");
  });

  test("that is a file, or not there, is not found", async () => {
    const { backend, server } = open();
    server.put("a.jpg");
    for (const dir of ["a.jpg", "typo"]) {
      const error = await rejection(backend.list(dir));
      expect(error?.code).toBe("not-found");
    }
  });
});

test("a range is cut from a whole answer, and one past the end is no bytes", async () => {
  for (const wholeFiles of [false, true]) {
    const { backend, server } = open({ wholeFiles });
    server.put("a.txt", "abcdef");
    expect(await text(backend.read("a.txt", { first: 1, last: 2 }))).toBe("bc");
    expect(await text(backend.read("a.txt", { first: 4, last: 99 }))).toBe("ef");
    expect(await text(backend.read("a.txt", { first: 10, last: 20 }))).toBe("");
  }
});

/** A server's description of one file. */
const described = () =>
  new Response(
    "<multistatus><response><href>/a.txt</href><propstat><prop><resourcetype/></prop>" +
      "<status>HTTP/1.1 200 OK</status></propstat></response></multistatus>",
    { status: 207 },
  );

describe("a name taken between the look and the request", () => {
  const none = () => new Response(null, { status: 404 });
  const taken = () => new Response(null, { status: 412 });

  test("is not replaced by a write", async () => {
    const { backend, server } = open();
    server.answers.push(none(), taken());
    const late = await rejection(backend.write("a.txt", new Blob(["x"]), { ifAbsent: true }));
    expect(late?.code).toBe("exists");
  });

  test("is not replaced by a move, and a file gone by then is missing", async () => {
    for (const [last, code] of [
      [taken(), "exists"],
      [none(), "not-found"],
    ] as const) {
      const { backend, server } = open();
      server.put("a.txt");
      server.answers.push(described(), none(), last);
      const late = await rejection(backend.move("a.txt", "b.txt"));
      expect(String(late?.code)).toBe(code);
    }
  });
});

describe("a refusal", () => {
  const sabre = "<d:error><s:exception>X</s:exception><s:message>Said so</s:message></d:error>";
  const digest = { "www-authenticate": 'Digest realm="x"' };

  test.each([
    [401, {}, "denied", "refused this user name and password (HTTP 401: Said so)"],
    [401, digest, "denied", "the Basic way"],
    [403, {}, "denied", "not allowed"],
    [405, {}, "unsupported", "does not take PUT here"],
    [409, {}, "unavailable", "the folder is not there any more"],
    [413, {}, "unavailable", "larger than the server takes"],
    [507, {}, "unavailable", "no room left"],
    [418, {}, "unavailable", "the server answered HTTP 418: Said so."],
    [207, {}, "unavailable", "the server answered HTTP 207"],
  ])("of a write with %i %p is %s", async (status, headers, code, message) => {
    const { backend, server } = open();
    server.answers.push(new Response(sabre, { headers, status }));
    const error = await rejection(backend.write("a.txt", new Blob(["x"]), {}));
    expect(String(error?.code)).toBe(code);
    expect(error?.message).toContain(message);
    expect(error?.message).not.toContain(PASSWORD);
  });

  test("a page that is not WebDAV's is a wrong address", async () => {
    for (const answer of [
      new Response("<html><body>Sign in</body></html>"),
      new Response("not XML", { status: 207 }),
      new Response(null, { status: 405 }),
    ]) {
      const { backend, server } = open();
      server.answers.push(answer);
      const error = await rejection(backend.list(""));
      expect(error?.code).toBe("config");
      expect(error?.message).toContain("does not answer as a WebDAV directory does");
    }
  });

  test("a directory that is not there is named, whatever is asked of it", async () => {
    const { server } = open();
    const backend = WebDAV.open(definition(`${server.url}/nowhere`), env);
    const listed = await rejection(backend.list(""));
    const written = await rejection(backend.write("x/a.txt", new Blob(["a"]), {}));
    for (const error of [listed, written]) {
      expect(error?.code).toBe("config");
      expect(error?.message).toContain("there is no directory at");
    }
  });

  test("a server that calls the directory something else says what", async () => {
    const { backend, server } = open();
    server.answers.push(described());
    const error = await rejection(backend.list(""));
    expect(error?.message).toContain('the server describes "/a.txt"');
    server.answers.push(new Response("<multistatus/>", { status: 207 }));
    const silent = await rejection(backend.list(""));
    expect(silent?.code).toBe("config");
  });

  test("a file the server will not describe is refused, not absent", async () => {
    const { backend, server } = open();
    server.answers.push(new Response("<multistatus/>", { status: 207 }));
    const error = await rejection(backend.stat("a.txt"));
    expect(error?.code).toBe("denied");
  });

  test("a write the server then denies having is reported", async () => {
    const { backend, server } = open();
    server.answers.push(new Response(null, { status: 201 }), new Response(null, { status: 404 }));
    const error = await rejection(backend.write("a.txt", new Blob(["x"]), {}));
    expect(error?.message).toContain("the server does not show it");
  });
});

describe("a definition", () => {
  const problem = (extra: JsonObject, variables: Record<string, string> = env) => {
    try {
      WebDAV.open(definition("https://dav.example/files/", extra), variables);
    } catch (error) {
      return error instanceof StoreError ? error.message : String(error);
    }
    return null;
  };

  test("needs an https address and a user name and password that can be sent", () => {
    expect(problem({})).toBeNull();
    expect(problem({ url: "http://dav.example" })).toContain("must use https");
    expect(problem({}, { DAV_USER: "x" })).toContain("reads DAV_PASSWORD");
    for (const variables of [
      { ...env, DAV_USER: "a:b" },
      { ...env, DAV_PASSWORD: "in\nside" },
    ]) {
      const said = problem({}, variables);
      expect(said).toContain("neither can be sent");
      expect(said).not.toContain("in\nside");
    }
  });

  test("is tested through the shared connection test", async () => {
    const { server } = open();
    expect(await WebDAV.testConnection(definition(server.url), env)).toEqual({
      detail: "Files can be read and added.",
      ok: true,
    });
    expect(server.files.size).toBe(0);
  });
});
