/**
 * Site-build-compiler-request.test.ts — a `timing: "compiler"` `Request` is fetched during the site
 * build, once for the whole build, and its response is baked into every page it serves (spec.md
 * §11.3). The network is a stub: no test reaches a server.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSite } from "../src/site/site-build";
import type { JsonValue } from "@jxsuite/schema/types";

const TMP = resolve(import.meta.dir, "__test-site-compiler-request__");
const RELEASES = "https://api.example.com/releases";
const ROWS = "https://api.example.com/rows";

/** @param {string} path - @param {JsonValue} obj */
function writeJSON(path: string, obj: JsonValue) {
  mkdirSync(resolve(TMP, ...path.split("/").slice(0, -1)), { recursive: true });
  writeFileSync(resolve(TMP, path), JSON.stringify(obj, null, 2), "utf8");
}

const REAL_FETCH = globalThis.fetch;

/** A `fetch` that answers through `answer`, with the global's own `preconnect` beside it. */
function fetchDouble(
  answer: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return Object.assign(answer, { preconnect: fetch.preconnect });
}

/** Every URL the build asked for, in order. */
let calls: string[] = [];

/** Answers each request from `answer`, recording its URL, until the build ends. */
function stubFetch(answer: (url: string) => Response) {
  calls = [];
  globalThis.fetch = fetchDouble(async (input) => {
    const url = String(input);
    calls.push(url);
    return answer(url);
  });
}

beforeAll(() => {
  rmSync(TMP, { force: true, recursive: true });
  writeJSON("project.json", {
    build: { outDir: "./dist" },
    defaults: { layout: "./layouts/base.json" },
    name: "compiler-request",
  });
  // A layout's Request is one entry the two pages below share, so the build must fetch it once.
  writeJSON("layouts/base.json", {
    children: [
      { attributes: { id: "rel" }, tagName: "p", textContent: "${state.releases.name}" },
      { tagName: "slot" },
    ],
    state: {
      releases: { $prototype: "Request", timing: "compiler", url: RELEASES },
    },
    tagName: "cr-base",
  });
  writeJSON("pages/index.json", {
    children: [{ tagName: "h1", textContent: "Home" }],
    title: "Home",
  });
  writeJSON("pages/about.json", {
    children: [{ tagName: "h1", textContent: "About" }],
    title: "About",
  });
});

afterAll(() => {
  globalThis.fetch = REAL_FETCH;
  rmSync(TMP, { force: true, recursive: true });
});

describe("buildSite — a timing compiler Request", () => {
  test("a layout's compiler-timed Request is fetched once and baked into every page", async () => {
    stubFetch(() => Response.json({ name: "v1" }));
    const result = await buildSite(TMP, { verbose: false });
    expect(result.errors).toHaveLength(0);
    expect(calls).toEqual([RELEASES]);
    const home = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    const about = readFileSync(resolve(TMP, "dist/about/index.html"), "utf8");
    expect(home).toContain('<p id="rel">v1</p>');
    expect(about).toContain('<p id="rel">v1</p>');
  });

  test("a failed fetch fails every route it serves, naming the entry", async () => {
    stubFetch(() => new Response("", { status: 500, statusText: "Internal Server Error" }));
    const result = await buildSite(TMP, { verbose: false });
    expect(result.errors.length).toBeGreaterThan(0);
    for (const error of result.errors) {
      expect(error).toContain('"releases" ($prototype "Request"): HTTP 500 Internal Server Error');
    }
  });

  test("an array response is baked into the module, and no state literal carries it", async () => {
    writeJSON("pages/rows.json", {
      children: [
        {
          $prototype: "Array",
          items: { $ref: "#/state/rows" },
          map: { tagName: "li", textContent: "${$map.item.label}" },
        },
      ],
      state: {
        rows: { $prototype: "Request", timing: "compiler", url: ROWS },
        // A runtime reader: it keeps the page's client code, but not the baked array.
        picked: {
          $prototype: "Function",
          body: "var l = state.rows; return (l && l.length) ? l[0].label : 'NO-ROWS';",
        },
      },
      title: "Rows",
    });
    stubFetch((url) =>
      url === ROWS ? Response.json([{ label: "A" }]) : Response.json({ name: "v1" }),
    );
    const result = await buildSite(TMP, { verbose: false });
    expect(result.errors).toHaveLength(0);
    /* The page's layout is a live island here (its `picked` reads state at runtime), so the baked
       rows are in its module's template, and its state literal does not carry the array. */
    const module = readFileSync(resolve(TMP, "dist/rows/cr-base.js"), "utf8");
    expect(module).toContain(">A</li>");
    expect(module).toContain("this.state.rows");
    expect(module).not.toContain('{"label":"A"}');
    rmSync(resolve(TMP, "pages/rows.json"), { force: true });
  });

  test("a compiler-timed LocalStorage fails the build, naming the entry", async () => {
    writeJSON("pages/store.json", {
      children: [{ tagName: "p", textContent: "store" }],
      state: { store: { $prototype: "LocalStorage", key: "k", timing: "compiler" } },
      title: "Store",
    });
    stubFetch(() => Response.json({ name: "v1" }));
    const result = await buildSite(TMP, { verbose: false });
    expect(
      result.errors.some((error) => error.includes('"store" ($prototype "LocalStorage")')),
    ).toBe(true);
    rmSync(resolve(TMP, "pages/store.json"), { force: true });
  });
});

describe("buildSite — a timing compiler Request in a component", () => {
  const COMPONENT_TMP = resolve(import.meta.dir, "__test-site-compiler-request-component__");

  beforeAll(() => {
    rmSync(COMPONENT_TMP, { force: true, recursive: true });
    const write = (path: string, obj: JsonValue) => {
      mkdirSync(resolve(COMPONENT_TMP, ...path.split("/").slice(0, -1)), { recursive: true });
      writeFileSync(resolve(COMPONENT_TMP, path), JSON.stringify(obj, null, 2), "utf8");
    };
    write("project.json", { build: { outDir: "./dist" }, name: "compiler-request-component" });
    // A component's Request is its initial state: fetched once per build, not in the browser.
    write("components/x-feed.json", {
      children: [{ tagName: "p", textContent: "${state.items.name}" }],
      state: {
        items: { $prototype: "Request", timing: "compiler", url: "https://api.example.com/items" },
      },
      tagName: "x-feed",
    });
    write("pages/feed.json", { children: [{ tagName: "x-feed" }], title: "Feed" });
  });

  afterAll(() => {
    rmSync(COMPONENT_TMP, { force: true, recursive: true });
  });

  test("a component's compiler-timed Request is baked into its prerender and its module", async () => {
    stubFetch(() => Response.json({ name: "item-1" }));
    const result = await buildSite(COMPONENT_TMP, { verbose: false });
    expect(result.errors).toHaveLength(0);
    expect(calls).toEqual(["https://api.example.com/items"]);
    const page = readFileSync(resolve(COMPONENT_TMP, "dist/feed/index.html"), "utf8");
    expect(page).toContain("<p>item-1</p>");
    const module = readFileSync(resolve(COMPONENT_TMP, "dist/components/x-feed.js"), "utf8");
    expect(module).toContain('{"name":"item-1"}');
    expect(module).not.toContain("fetch(");
  });
});
