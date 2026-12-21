import { describe, expect, test } from "bun:test";
import {
  BUILD_REQUEST_TIMEOUT_MS,
  buildRequest,
  fetchAtBuildTime,
} from "../src/site/build-time-request";
import type { BuildRequestCache } from "../src/site/build-time-request";
import { buildInitialScope } from "../src/shared";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JxPrototypeDef } from "@jxsuite/schema/types";

/** A `fetch` that answers through `answer`, with the global's own `preconnect` beside it. */
function fetchDouble(
  answer: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return Object.assign(answer, { preconnect: fetch.preconnect });
}

/** Swaps `globalThis.fetch` for `stub` while `run` runs, and restores the real one after. */
async function withFetch<T>(
  stub: (url: string, init: RequestInit) => Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = fetchDouble((input, init) => stub(String(input), init ?? {}));
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}

/** The rejection of a promise that must reject, as an `Error`. */
async function rejection(pending: Promise<unknown>): Promise<Error> {
  try {
    await pending;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
  }
  throw new Error("expected a rejection");
}

const URL_A = "https://api.example.com/a";

describe("buildRequest", () => {
  test("sends the interpreter's method, headers and body", () => {
    const def: JxPrototypeDef = {
      $prototype: "Request",
      body: { q: 1 },
      headers: { "X-Key": "k" },
      method: "POST",
      timing: "compiler",
      url: URL_A,
    };
    const built = buildRequest(def, null);
    expect(built.url).toBe(URL_A);
    expect(built.init).toEqual({
      body: '{"q":1}',
      headers: { "X-Key": "k" },
      method: "POST",
    });
  });

  test("defaults to GET with no body, and sends a string body as it is", () => {
    expect(buildRequest({ $prototype: "Request", url: URL_A }, null).init).toEqual({
      method: "GET",
    });
    expect(buildRequest({ $prototype: "Request", body: "raw", url: URL_A }, null).init).toEqual({
      body: "raw",
      method: "GET",
    });
  });

  test("resolves a url template against the build-time scope, $page included", () => {
    const scope = buildInitialScope({
      $page: { params: { slug: "hello" } },
      $site: { name: "x" },
    });
    const def: JxPrototypeDef = {
      $prototype: "Request",
      url: "https://api.example.com/posts/${$page.params.slug}",
    };
    expect(buildRequest(def, scope).url).toBe("https://api.example.com/posts/hello");
  });

  test("resolves a $ref url and appends urlParams as the interpreter does", () => {
    const scope = buildInitialScope({
      $page: { params: { slug: "hello" } },
      base: URL_A,
      tags: ["x", "y"],
    });
    const def: JxPrototypeDef = {
      $prototype: "Request",
      url: { $ref: "#/state/base" },
      urlParams: {
        draft: null,
        page: 2,
        slug: "${$page.params.slug}",
        tag: { $ref: "#/state/tags" },
      },
    };
    expect(buildRequest(def, scope).url).toBe(`${URL_A}?page=2&slug=hello&tag=x&tag=y`);
  });

  test("appends a $ref urlParams query string, and refuses one that does not resolve", () => {
    const scope = buildInitialScope({ query: "a=1&b=2" });
    expect(
      buildRequest(
        { $prototype: "Request", url: `${URL_A}#top`, urlParams: { $ref: "#/state/query" } },
        scope,
      ).url,
    ).toBe(`${URL_A}?a=1&b=2#top`);
    expect(() =>
      buildRequest(
        { $prototype: "Request", url: URL_A, urlParams: { $ref: "#/state/missing" } },
        scope,
      ),
    ).toThrow("does not resolve at build time");
    expect(() =>
      buildRequest(
        { $prototype: "Request", url: URL_A, urlParams: { id: "${$page.missing}" } },
        scope,
      ),
    ).toThrow("does not resolve at build time");
  });

  test("refuses a url that reads a runtime-only entry", () => {
    const scope = buildInitialScope({
      other: { $prototype: "Request", url: URL_A, timing: "compiler" },
    });
    expect(() =>
      buildRequest({ $prototype: "Request", url: "https://x.test/${state.other}" }, scope),
    ).toThrow('Request url "https://x.test/${state.other}" does not resolve at build time');
  });

  test("refuses a url that is missing or reads undefined", () => {
    expect(() => buildRequest({ $prototype: "Request" }, null)).toThrow(
      "Request url null does not resolve at build time",
    );
    expect(() =>
      buildRequest({ $prototype: "Request", url: "https://x.test/${$page.missing}" }, null),
    ).toThrow("does not resolve at build time");
  });

  test("refuses a relative url and a non-http scheme", () => {
    expect(() => buildRequest({ $prototype: "Request", url: "/api/x" }, null)).toThrow(
      'a build-time Request needs an absolute http(s) URL, got "/api/x"',
    );
    expect(() => buildRequest({ $prototype: "Request", url: "ftp://x.test/a" }, null)).toThrow(
      "needs an absolute http(s) URL",
    );
  });

  test("refuses a manual Request", () => {
    expect(() => buildRequest({ $prototype: "Request", manual: true, url: URL_A }, null)).toThrow(
      "a manual Request has no build-time value",
    );
  });
});

describe("fetchAtBuildTime", () => {
  test("returns the parsed JSON response", async () => {
    const value = await withFetch(
      async () => Response.json({ name: "v1" }),
      () => fetchAtBuildTime({ $prototype: "Request", url: URL_A }, null),
    );
    expect(value).toEqual({ name: "v1" });
  });

  test("passes the built method, headers and body to fetch with a timeout signal", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    await withFetch(
      async (url, init) => {
        seen.push({ init, url });
        return Response.json(null);
      },
      () =>
        fetchAtBuildTime(
          { $prototype: "Request", body: { q: 2 }, method: "PUT", url: URL_A },
          null,
        ),
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(URL_A);
    expect(seen[0]?.init.method).toBe("PUT");
    expect(seen[0]?.init.body).toBe('{"q":2}');
    expect(seen[0]?.init.signal).toBeDefined();
  });

  test("fails on a non-2xx answer, naming the status", async () => {
    const error = await rejection(
      withFetch(
        async () => new Response("nope", { status: 404, statusText: "Not Found" }),
        () => fetchAtBuildTime({ $prototype: "Request", url: URL_A }, null),
      ),
    );
    expect(error.message).toBe("HTTP 404 Not Found");
  });

  test("names the status alone when the answer has no status text", async () => {
    const error = await rejection(
      withFetch(
        async () => new Response("nope", { status: 500 }),
        () => fetchAtBuildTime({ $prototype: "Request", url: URL_A }, null),
      ),
    );
    expect(error.message).toBe("HTTP 500");
  });

  test("fails on a body that is not JSON", async () => {
    const error = await rejection(
      withFetch(
        async () => new Response("<html>"),
        () => fetchAtBuildTime({ $prototype: "Request", url: URL_A }, null),
      ),
    );
    expect(error.message).toBe("response is not JSON");
  });

  test("fails naming the timeout when the answer never comes", async () => {
    const error = await rejection(
      withFetch(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          }),
        () =>
          fetchAtBuildTime({ $prototype: "Request", url: URL_A }, null, {
            timeoutMs: 10,
          }),
      ),
    );
    expect(error.message).toBe("no response within 0.01 s");
  });

  test("names the timeout when the body read is what runs out of time", async () => {
    const error = await rejection(
      withFetch(
        async () =>
          Object.assign(new Response("late"), {
            text: () => Promise.reject(new DOMException("late", "TimeoutError")),
          }),
        () => fetchAtBuildTime({ $prototype: "Request", url: URL_A }, null),
      ),
    );
    expect(error.message).toBe(`no response within ${BUILD_REQUEST_TIMEOUT_MS / 1000} s`);
  });

  test("rethrows a connection dropped mid-body as it is, not as a body that is not JSON", async () => {
    const error = await rejection(
      withFetch(
        async () => {
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"items":'));
              controller.error(new TypeError("The socket connection was closed unexpectedly"));
            },
          });
          return new Response(body);
        },
        () => fetchAtBuildTime({ $prototype: "Request", url: URL_A }, null),
      ),
    );
    expect(error.message).toBe("The socket connection was closed unexpectedly");
  });

  test("rethrows a network failure as it is", async () => {
    const error = await rejection(
      withFetch(
        async () => {
          throw new TypeError("network down");
        },
        () => fetchAtBuildTime({ $prototype: "Request", url: URL_A }, null),
      ),
    );
    expect(error.message).toBe("network down");
  });

  test("a request with no cache is sent for every call", async () => {
    let calls = 0;
    await withFetch(
      async () => {
        calls += 1;
        return Response.json(calls);
      },
      async () => {
        await fetchAtBuildTime({ $prototype: "Request", url: URL_A }, null);
        await fetchAtBuildTime({ $prototype: "Request", url: URL_A }, null);
      },
    );
    expect(calls).toBe(2);
  });

  test("one cache shares a fetch between identical requests, and not between different bodies", async () => {
    const cache: BuildRequestCache = new Map();
    let calls = 0;
    await withFetch(
      async () => {
        calls += 1;
        return Response.json(calls);
      },
      async () => {
        const plain: JxPrototypeDef = { $prototype: "Request", url: URL_A };
        await fetchAtBuildTime(plain, null, { cache });
        await fetchAtBuildTime(plain, null, { cache });
        await fetchAtBuildTime({ $prototype: "Request", body: { q: 1 }, url: URL_A }, null, {
          cache,
        });
      },
    );
    expect(calls).toBe(2);
    expect(cache.size).toBe(2);
  });

  test("a failed fetch is cached too, so identical entries fail alike without a second call", async () => {
    const cache: BuildRequestCache = new Map();
    let calls = 0;
    await withFetch(
      async () => {
        calls += 1;
        return new Response("no", { status: 503, statusText: "Unavailable" });
      },
      async () => {
        const def: JxPrototypeDef = { $prototype: "Request", url: URL_A };
        const first = await rejection(fetchAtBuildTime(def, null, { cache }));
        expect(first.message).toBe("HTTP 503 Unavailable");
        const second = await rejection(fetchAtBuildTime(def, null, { cache }));
        expect(second.message).toBe("HTTP 503 Unavailable");
      },
    );
    expect(calls).toBe(1);
  });

  test("each caller gets its own copy of a cached response", async () => {
    const cache: BuildRequestCache = new Map();
    const def: JxPrototypeDef = { $prototype: "Request", url: URL_A };
    await withFetch(
      async () => Response.json({ x: 1 }),
      async () => {
        const first = await fetchAtBuildTime(def, null, { cache });
        if (!isJsonObject(first)) {
          throw new Error("expected a JSON object");
        }
        first.x = 9;
        const second = await fetchAtBuildTime(def, null, { cache });
        expect(second).toEqual({ x: 1 });
      },
    );
  });
});
