import { beforeEach, describe, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import {
  ServerRequestError,
  clearServerRequestCache,
  pickPointer,
  runServerRequest,
  serverRequestProblems,
} from "../src/site/server-request.ts";
import type { ServerRequestDef } from "../src/site/server-request.ts";

/** One request a fake upstream received. */
interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

/** A `fetch` that answers with `call`; `preconnect` is the one other member fetch declares. */
function fakeFetch(call: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const fetchImpl: typeof fetch = Object.assign(call, { preconnect: () => {} });
  return fetchImpl;
}

/** A fetch that records each request and answers from `answer`. */
function upstream(answer: (sent: Sent) => Response) {
  const sent: Sent[] = [];
  const fetchImpl = fakeFetch(async (input, init) => {
    const request = new Request(input, init);
    const record: Sent = {
      body: init?.body === undefined ? null : await request.text(),
      headers: Object.fromEntries(request.headers),
      method: request.method,
      url: request.url,
    };
    sent.push(record);
    return answer(record);
  });
  return { fetchImpl, sent };
}

const json = (value: JsonValue, status = 200) => Response.json(value, { status });

/** An entry as a document holds it, before any check: what the build hands the checker. */
function raw(rest: JsonObject = {}): JsonObject {
  return { $prototype: "Request", timing: "server", url: "https://api.example.com/v1/x", ...rest };
}

/** A server Request entry, with `rest` over a GET of the example API. */
function entry(rest: Partial<ServerRequestDef> = {}): ServerRequestDef {
  return { $prototype: "Request", timing: "server", url: "https://api.example.com/v1/x", ...rest };
}

beforeEach(() => {
  clearServerRequestCache();
});

describe("serverRequestProblems", () => {
  test("a well-formed entry with steps has none", () => {
    const def = raw({
      arguments: { q: { $ref: "#/state/q" } },
      body: { q: "${args.q}", token: "${steps.token.access_token}" },
      cache: 60,
      encoding: "form",
      headers: { Authorization: "Bearer ${env.KEY}" },
      method: "post",
      pick: "/items",
      steps: {
        token: { cache: 300, method: "POST", url: "https://${env.HOST}/oauth" },
      },
      url: "https://${env.HOST}/v1/search?q=${args.q}",
    });
    expect(serverRequestProblems(def)).toEqual([]);
  });

  test("names each problem with where it is", () => {
    const def = raw({
      body: { a: "${args.missing}", b: "${state.x}", c: "${steps.later.v}", d: "${env}" },
      cache: 0,
      encoding: "xml",
      headers: "nope",
      method: "TRACE",
      pick: "items",
      steps: { first: { url: "ftp://x" }, later: { url: "https://${args.host}/x" } },
      url: "https://api.example.com/${steps.first.id}",
    });
    expect(serverRequestProblems(def)).toEqual([
      "steps.first: url must be a string that starts with https:// or http://",
      "steps.later: url may read only env in its host",
      "steps.later: ${args.host} is not a declared argument",
      "the request: method must be one of GET, POST, PUT, PATCH, DELETE, HEAD",
      'the request: encoding must be "json" or "form"',
      "the request: headers must be an object of strings",
      "the request: pick must be a JSON Pointer such as /data/0",
      "the request: cache must be a number of seconds above 0",
      "the request: ${args.missing} is not a declared argument",
      "the request: ${state…} is not env, args or steps",
      "the request: ${env} names nothing",
    ]);
  });

  test("an environment variable is read whole, with no path below it", () => {
    expect(serverRequestProblems(raw({ headers: { X: "${env.A.B}" } }))).toEqual([
      "the request: ${env.A} reads a variable, and has no path below it",
    ]);
  });

  test("a step may read only the steps before it", () => {
    const def = raw({
      steps: {
        a: { url: "https://x.example/${steps.b.id}" },
        b: { url: "https://x.example/b" },
      },
    });
    expect(serverRequestProblems(def)).toEqual(["steps.a: ${steps.b} is not an earlier step"]);
  });

  test("refuses steps that are not an object, and a step that is not one", () => {
    expect(serverRequestProblems(raw({ steps: [] }))).toEqual([
      "steps must be an object of requests",
    ]);
    const def = raw({ steps: { a: "x" } });
    expect(serverRequestProblems(def)).toEqual(["steps.a is not an object"]);
  });
});

describe("pickPointer", () => {
  test("reads RFC 6901 pointers, escapes included", () => {
    const value = { "a/b": { "c~d": [1, { e: "f" }] } };
    expect(pickPointer(value, "/a~1b/c~0d/1/e")).toBe("f");
    expect(pickPointer(value, "")).toEqual(value);
    expect(pickPointer(value)).toEqual(value);
    expect(pickPointer(value, "/missing/x")).toBeNull();
    expect(pickPointer([1, 2], "/x")).toBeNull();
  });
});

describe("runServerRequest", () => {
  test("sends env and declared args, encodes the url, and picks the answer", async () => {
    const { fetchImpl, sent } = upstream(() => json({ data: [{ id: 7 }] }));
    const value = await runServerRequest(
      entry({
        arguments: { q: "", qty: 1 },
        body: {
          list: ["${args.q}", 1],
          note: "q is ${args.q}",
          qty: "${args.qty}",
          undeclared: "${args.secret}",
        },
        headers: { Authorization: "Bearer ${env.KEY}" },
        pick: "/data/0",
        url: "https://api.example.com/v1/x?q=${args.q}",
      }),
      { q: "a&b=c", qty: 3, secret: "s" },
      { KEY: "sk_test" },
      fetchImpl,
    );
    expect(value).toEqual({ id: 7 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://api.example.com/v1/x?q=a%26b%3Dc");
    expect(sent[0]?.method).toBe("POST");
    expect(sent[0]?.headers.authorization).toBe("Bearer sk_test");
    expect(sent[0]?.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(sent[0]?.body ?? "")).toEqual({
      list: ["a&b=c", 1],
      note: "q is a&b=c",
      qty: 3,
      undeclared: null,
    });
  });

  test("form-encodes a body and keeps a content type the entry set", async () => {
    const { fetchImpl, sent } = upstream(() => new Response("ok"));
    await runServerRequest(
      entry({
        body: { "line_items[0][quantity]": 2, meta: { a: 1 }, none: null },
        encoding: "form",
        method: "POST",
      }),
      {},
      {},
      fetchImpl,
    );
    expect(sent[0]?.body).toBe("line_items%5B0%5D%5Bquantity%5D=2&meta=%7B%22a%22%3A1%7D&none=");
    expect(sent[0]?.headers["content-type"]).toBe("application/x-www-form-urlencoded");

    await runServerRequest(
      entry({ body: "raw", headers: { "Content-Type": "text/plain" }, method: "PUT" }),
      {},
      {},
      fetchImpl,
    );
    expect(sent[1]?.body).toBe("raw");
    expect(sent[1]?.headers["content-type"]).toBe("text/plain");

    await runServerRequest(
      entry({ body: { a: 1 }, encoding: "form", headers: { "content-type": "x/y" } }),
      {},
      {},
      fetchImpl,
    );
    expect(sent[2]?.headers["content-type"]).toBe("x/y");
  });

  test("sends no body on GET, and answers text that is not JSON", async () => {
    const { fetchImpl, sent } = upstream(() => new Response("plain text"));
    const value = await runServerRequest(
      entry({ body: { a: 1 }, method: "GET" }),
      {},
      {},
      fetchImpl,
    );
    expect(value).toBe("plain text");
    expect(sent[0]?.body).toBeNull();
  });

  test("answers malformed JSON as its text", async () => {
    const { fetchImpl } = upstream(
      () => new Response("{oops", { headers: { "content-type": "application/json" } }),
    );
    expect(await runServerRequest(entry(), {}, {}, fetchImpl)).toBe("{oops");
  });

  test("runs steps in order and caches a step for its lifetime", async () => {
    const { fetchImpl, sent } = upstream((request) =>
      request.url.endsWith("/oauth") ? json({ access_token: "tok" }) : json({ ok: true }),
    );
    const def = entry({
      headers: { Authorization: "Bearer ${steps.token.access_token}" },
      steps: { token: { cache: 300, method: "POST", url: "https://api.example.com/oauth" } },
    });
    await runServerRequest(def, {}, {}, fetchImpl);
    await runServerRequest(def, {}, {}, fetchImpl);
    expect(sent.map((request) => request.url)).toEqual([
      "https://api.example.com/oauth",
      "https://api.example.com/v1/x",
      "https://api.example.com/v1/x",
    ]);
    expect(sent[1]?.headers.authorization).toBe("Bearer tok");
  });

  test("a non-2xx answer or a failed send is a 502 that names the step", async () => {
    const refused = upstream(() => json({ error: "no" }, 401));
    const refusal = runServerRequest(
      entry({ steps: { token: { url: "https://api.example.com/t" } } }),
      {},
      {},
      refused.fetchImpl,
    );
    await expect(refusal).rejects.toBeInstanceOf(ServerRequestError);
    await expect(refusal).rejects.toMatchObject({
      message: 'Step "token" was answered 401',
      status: 502,
    });

    const unreachable = fakeFetch(async () => {
      throw new Error("ECONNREFUSED");
    });
    await expect(runServerRequest(entry(), {}, {}, unreachable)).rejects.toMatchObject({
      message: "The request could not be sent: ECONNREFUSED",
      status: 502,
    });
  });

  test("a template outside env, args and steps fails the call", async () => {
    const { fetchImpl } = upstream(() => json({}));
    await expect(
      runServerRequest(entry({ headers: { X: "${state.x}" } }), {}, {}, fetchImpl),
    ).rejects.toMatchObject({ message: "${state…} is not env, args or steps", status: 500 });
  });

  test("an entry with undeclared arguments reads none of what the caller sent", async () => {
    const { fetchImpl, sent } = upstream(() => json({}));
    await runServerRequest(entry({ body: { a: "${args.a}" } }), { a: "x" }, {}, fetchImpl);
    expect(JSON.parse(sent[0]?.body ?? "")).toEqual({ a: null });
  });
});
