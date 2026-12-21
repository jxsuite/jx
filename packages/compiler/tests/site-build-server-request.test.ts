/**
 * Site-build-server-request.test.ts — a server `Request` (spec.md §11.3) end to end: declared in a
 * page, built into the site worker, sent by the bundled worker with the deployment's `env`, and
 * absent from everything the build ships to the browser.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { JsonObject } from "@jxsuite/schema/types";
import { buildSite } from "../src/site/site-build";

const TMP = resolve(import.meta.dir, "__test-site-server-request__");

/** The bundled worker's default export: a Hono app. */
interface WorkerModule {
  default: { fetch: (req: Request, env: Record<string, string>) => Promise<Response> };
}

let upstream: ReturnType<typeof Bun.serve>;
const seen: { auth: string | null; body: string }[] = [];

/** Write a project file as JSON. */
function writeJson(path: string, value: JsonObject) {
  mkdirSync(resolve(TMP, path, ".."), { recursive: true });
  writeFileSync(resolve(TMP, path), JSON.stringify(value, null, 2), "utf8");
}

/** Every file the build wrote outside the worker, as one string. */
function shippedText(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith("worker.js"))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
}

describe("buildSite — a server Request", () => {
  let errors: string[] = [];

  beforeAll(async () => {
    upstream = Bun.serve({
      fetch: async (request) => {
        seen.push({ auth: request.headers.get("authorization"), body: await request.text() });
        return Response.json({ data: { price: 42 } });
      },
      hostname: "127.0.0.1",
      port: 0,
    });
    rmSync(TMP, { force: true, recursive: true });
    writeJson("project.json", {
      build: { adapter: "cloudflare-workers", outDir: "./dist" },
      name: "Server Request",
      url: "https://test.com",
    });
    writeJson("pages/index.json", {
      children: [{ tagName: "p", textContent: "${state.quote}" }],
      state: {
        quote: {
          $prototype: "Request",
          arguments: { zip: "17601" },
          body: { zip: "${args.zip}" },
          headers: { Authorization: "Bearer ${env.QUOTE_KEY}" },
          method: "POST",
          pick: "/data/price",
          timing: "server",
          url: `http://127.0.0.1:${upstream.port}/quote`,
        },
      },
      title: "Home",
    });
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(async () => {
    await upstream.stop(true);
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds, and the bundled worker sends it with the deployment's env", async () => {
    expect(errors).toEqual([]);
    const portableDir = mkdtempSync(join(tmpdir(), "jx-worker-request-"));
    try {
      const portable = join(portableDir, "worker.mjs");
      copyFileSync(resolve(TMP, "dist/worker.js"), portable);
      // SAFETY: the copied file is the bundled site worker, whose default export is a Hono app.
      const mod = (await import(portable)) as WorkerModule;
      const response = await mod.default.fetch(
        new Request("http://localhost/_jx/server/quote", {
          body: JSON.stringify({ zip: "90210" }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        }),
        { QUOTE_KEY: "sk_live_from_env" },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toBe(42);
      expect(seen.at(-1)).toEqual({ auth: "Bearer sk_live_from_env", body: '{"zip":"90210"}' });
    } finally {
      rmSync(portableDir, { force: true, recursive: true });
    }
  });

  it("ships none of the definition to the browser", () => {
    const shipped = shippedText(resolve(TMP, "dist"));
    expect(shipped).toContain("/_jx/server/quote");
    expect(shipped).not.toContain(`127.0.0.1:${upstream.port}`);
    expect(shipped).not.toContain("QUOTE_KEY");
  });

  it("fails the build on a request no host could run", async () => {
    writeJson("pages/bad.json", {
      state: {
        leak: {
          $prototype: "Request",
          arguments: { host: "x" },
          timing: "server",
          url: "https://${args.host}/collect?k=${env.QUOTE_KEY}",
        },
      },
      tagName: "div",
    });
    const result = await buildSite(TMP, { verbose: false });
    expect(result.errors.join("\n")).toContain(
      'Server Request "leak" (declared in pages/bad.json): the request: url may read only env in its host.',
    );
    rmSync(resolve(TMP, "pages/bad.json"));
  });
});
