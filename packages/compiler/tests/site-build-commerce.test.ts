/**
 * Site-build-commerce.test.ts — a site that takes payment, built for Workers: the page ships a
 * click handler naming its entry and no price, the bundled worker prices the product from the
 * inlined content and opens a Stripe session, and a checkout the mount would refuse fails the build
 * (extensions.md §11.2, §12, §13.3).
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildSite } from "../src/site/site-build";
import { isString } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

const TMP = resolve(import.meta.dir, "__test-site-build-commerce__");

/** The bundled worker's default export: a Hono app. */
interface WorkerModule {
  default: { fetch: (request: Request, env: Record<string, string>) => Promise<Response> };
}

function write(path: string, content: string | JsonObject) {
  const full = resolve(TMP, path);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, isString(content) ? content : JSON.stringify(content, null, 2), "utf8");
}

const buy: JsonObject = {
  $prototype: "Checkout",
  connection: { $ref: "#/state/shop" },
  items: [{ product: "${args.product}", quantity: 1 }],
  timing: "client",
};

const realFetch = globalThis.fetch;
/** The form bodies the worker sent Stripe. */
const toStripe: string[] = [];

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  write("package.json", JSON.stringify({ name: "commerce-site", type: "module" }));
  write("project.json", {
    build: { adapter: "cloudflare-workers", outDir: "./dist" },
    content: {
      products: {
        format: "Markdown",
        schema: { properties: { price: { type: "number" }, title: { type: "string" } } },
        source: "./content/products/",
      },
    },
    extensions: ["@jxsuite/parser", "@jxsuite/commerce", "@jxsuite/commerce-stripe"],
    name: "Commerce Site",
    state: {
      shop: {
        $prototype: "CommerceConnection",
        credentials: { secretKey: "STRIPE_SECRET_KEY" },
        products: { $ref: "#/content/products" },
        provider: "stripe",
        successUrl: "/thanks/",
        timing: "client",
      },
    },
    url: "https://shop.test",
  });
  write("content/products/coop.md", "---\ntitle: Chicken coop\nprice: 899.5\n---\n\nA coop.\n");
  write("pages/index.json", {
    children: [
      {
        attributes: { "data-product": "coop" },
        onclick: { $ref: "#/state/buy" },
        tagName: "button",
        textContent: "Buy",
      },
    ],
    state: { buy },
    tagName: "main",
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

/** Copy the built worker out of the workspace, then POST a checkout to it. */
async function checkoutFromWorker(args: JsonObject): Promise<Response> {
  const dir = mkdtempSync(join(tmpdir(), "jx-worker-commerce-"));
  try {
    const portable = join(dir, "worker.mjs");
    copyFileSync(resolve(TMP, "dist/worker.js"), portable);
    // SAFETY: the copied file is the bundled site worker, whose default export is a Hono app.
    const mod = (await import(portable)) as WorkerModule;
    const request = new Request("https://shop.test/_jx/commerce/checkout", {
      body: JSON.stringify({ args, entry: "pages/index.json#/state/buy" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    return await mod.default.fetch(request, { STRIPE_SECRET_KEY: "sk_test_x" });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

describe("buildSite — a site that takes payment", () => {
  test("the worker prices the product from content and opens a Stripe session", async () => {
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors).toEqual([]);
    const page = readFileSync(resolve(TMP, "dist/app.js"), "utf8");
    expect(page).toContain('"pages/index.json#/state/buy"');
    expect(page).not.toContain("899");

    globalThis.fetch = Object.assign(
      async (_url: string | URL | Request, init?: RequestInit) => {
        toStripe.push(decodeURIComponent(String(init?.body)));
        return Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/cs_1" });
      },
      { preconnect: realFetch.preconnect },
    );
    const res = await checkoutFromWorker({ product: "coop" });
    expect(await res.json()).toEqual({
      kind: "redirect",
      url: "https://checkout.stripe.com/c/cs_1",
    });
    expect(toStripe[0]).toContain("line_items[0][price_data][unit_amount]=89950");
    expect(toStripe[0]).toContain("success_url=https://shop.test/thanks/");

    const unknown = await checkoutFromWorker({ product: "boat" });
    expect(unknown.status).toBe(404);
  }, 30_000);

  test("a checkout the mount would refuse fails the build", async () => {
    write("pages/index.json", {
      state: { buy: { ...buy, items: [{ price: "${args.price}" }] } },
      tagName: "main",
    });
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors.join("\n")).toContain("never a request field");
  }, 30_000);
});
