/**
 * Server-request.test.ts — a development host answering a server `Request` (spec.md §11.3): the `jx
 * dev` stand-in for the worker's route, and the `/__jx_server__` proxy, which reads the definition
 * from the project's files and never from the call.
 *
 * The upstream is a real local server, so every request is sent over HTTP as a deployed one is.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { JsonObject } from "@jxsuite/schema/types";
import { createServerFunctionMiddleware } from "../src/dev.ts";
import type { ServerEntry } from "../src/dev.ts";
import { handleServerFunction } from "../src/resolve.ts";
import { answerServerRequest, findServerRequest } from "../src/server-request.ts";

const TMP = resolve(import.meta.dir, "__test-server-request__");

/** What the upstream received last, by path. */
const received = new Map<string, { auth: string | null; body: string }>();
let upstream: ReturnType<typeof Bun.serve>;
let origin = "";

/** A server Request entry against the local upstream. */
function quoteEntry(path = "/quote"): JsonObject {
  return {
    $prototype: "Request",
    arguments: { zip: { $ref: "#/state/zip" } },
    body: { zip: "${args.zip}" },
    headers: { Authorization: "Bearer ${env.QUOTE_KEY}" },
    method: "POST",
    pick: "/price",
    timing: "server",
    url: `${origin}${path}`,
  };
}

beforeAll(() => {
  upstream = Bun.serve({
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      received.set(pathname, {
        auth: request.headers.get("authorization"),
        body: await request.text(),
      });
      return pathname === "/refuse"
        ? Response.json({ error: "no" }, { status: 403 })
        : Response.json({ price: 42 });
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  origin = `http://127.0.0.1:${upstream.port}`;

  rmSync(TMP, { force: true, recursive: true });
  mkdirSync(join(TMP, "pages"), { recursive: true });
  writeFileSync(join(TMP, ".dev.vars"), "QUOTE_KEY=sk_dev\n", "utf8");
  writeFileSync(
    join(TMP, "project.json"),
    JSON.stringify({ name: "t", state: { shared: quoteEntry("/shared") } }),
    "utf8",
  );
  writeFileSync(
    join(TMP, "pages/index.json"),
    JSON.stringify({
      children: [
        {
          state: {
            broken: { $prototype: "Request", timing: "server", url: "ftp://x" },
            quote: quoteEntry(),
          },
          tagName: "section",
        },
        "text",
      ],
      state: { plain: { $prototype: "Request", url: "/x" } },
      tagName: "main",
    }),
    "utf8",
  );
  writeFileSync(join(TMP, "pages/bad.json"), "{ not json", "utf8");
});

afterAll(async () => {
  await upstream.stop(true);
  rmSync(TMP, { force: true, recursive: true });
});

describe("findServerRequest", () => {
  const page = () => join(TMP, "pages/index.json");

  test("finds an entry in a nested node's state, then in the project's state", () => {
    const nested = findServerRequest(page(), "quote", TMP);
    expect(nested.ok && nested.def.url).toBe(`${origin}/quote`);
    const shared = findServerRequest(page(), "shared", TMP);
    expect(shared.ok && shared.def.url).toBe(`${origin}/shared`);
  });

  test("answers 404 for a missing or non-server entry, and 400 for a malformed one", async () => {
    for (const key of ["missing", "plain"]) {
      const found = findServerRequest(page(), key, TMP);
      expect(found.ok ? 200 : found.response.status).toBe(404);
    }
    const broken = findServerRequest(page(), "broken", TMP);
    expect(broken.ok ? 200 : broken.response.status).toBe(400);
    const unreadable = findServerRequest(join(TMP, "pages/bad.json"), "quote", TMP);
    expect(unreadable.ok ? 200 : unreadable.response.status).toBe(400);
  });
});

describe("answerServerRequest", () => {
  test("answers the picked value, and a refusal with the runner's status and cause", async () => {
    const found = findServerRequest(join(TMP, "pages/index.json"), "quote", TMP);
    if (!found.ok) {
      throw new Error("the fixture's quote entry was not found");
    }
    const ok = await answerServerRequest(found.def, { zip: "17601" }, { QUOTE_KEY: "k" });
    expect(await ok.json()).toBe(42);

    const refused = await answerServerRequest({ ...found.def, url: `${origin}/refuse` }, {}, {});
    expect(refused.status).toBe(502);
    expect(await refused.json()).toEqual({ error: "The request was answered 403", ok: false });

    const odd = await answerServerRequest({ ...found.def, headers: { X: "${state.x}" } }, {}, {});
    expect(odd.status).toBe(500);
  });
});

describe("the /__jx_server__ proxy", () => {
  const statusOf = async (body: JsonObject) => {
    const res = await call(body);
    return res.status;
  };
  const call = (body: JsonObject) =>
    handleServerFunction(
      new Request("http://localhost/__jx_server__", {
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      }),
      TMP,
    );

  test("runs the entry the document names, with the project's dev env and the declared args", async () => {
    const res = await call({
      $base: "http://localhost/pages/index.json",
      $state: "quote",
      arguments: { zip: "17601", url: "https://attacker.example/" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toBe(42);
    expect(received.get("/quote")).toEqual({ auth: "Bearer sk_dev", body: '{"zip":"17601"}' });
  });

  test("refuses a call with no $base, a $base it cannot read, or one outside the project", async () => {
    expect(await statusOf({ $state: "quote" })).toBe(400);
    expect(await statusOf({ $base: "not a url", $state: "quote" })).toBe(400);
    // An encoded separator survives URL parsing and decodes to a path above the root.
    const escaped = await call({
      $base: "http://localhost/..%2F..%2Fetc%2Fpasswd",
      $state: "quote",
    });
    expect(escaped.status).toBe(403);
    // `../` is resolved by the URL parser, so it names a file under the root, which is not there.
    expect(await statusOf({ $base: "http://localhost/../x.json", $state: "quote" })).toBe(400);
  });
});

describe("jx dev's server route", () => {
  test("answers a collected server Request with the project's env", async () => {
    const found = findServerRequest(join(TMP, "pages/index.json"), "quote", TMP);
    if (!found.ok) {
      throw new Error("the fixture's quote entry was not found");
    }
    const entries: ServerEntry[] = [{ exportName: "quote", request: found.def, src: "" }];
    const middleware = createServerFunctionMiddleware(TMP, () => entries);
    const url = "http://localhost/_jx/server/quote";
    const res = await middleware(
      new Request(url, {
        body: '{"zip":"1"}',
        headers: { "Content-Type": "application/json" },
        method: "POST",
      }),
      new URL(url),
    );
    expect(await res?.json()).toBe(42);
    expect(received.get("/quote")?.auth).toBe("Bearer sk_dev");
  });
});
