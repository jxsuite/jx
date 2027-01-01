/**
 * Page-dependencies.test.ts: what a precached page needs to run with the network gone.
 *
 * Found on an installable app: after one visit its cache held `/` and none of the modules the page
 * loads, so opening it offline showed the prerendered markup and ran nothing.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { JsonValue } from "@jxsuite/schema/types";
import { pageDependencies } from "../src/site/page-dependencies";
import { buildServiceWorker } from "../src/site/service-worker";
import { buildSite } from "../src/site/site-build";

let dist = "";
const put = (path: string, text: string): void => {
  const file = join(dist, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
};

const PAGE = `<html><head>
<script type="importmap">{"imports":{"lit":"/assets/lit.js","lit/":"/assets/lit/","lit/deep/":"/assets/deep/"}}</script>
<link rel="modulepreload" href="/assets/lit.js">
<link rel="stylesheet" href="/theme.css">
<link rel="icon" href="/icon.svg">
<link rel="stylesheet" href="https://cdn.example/x.css">
</head><body>
<script>from "/assets/not-a-module.js"</script>
<script type="module" src="/components/app.js"></script>
<script type="module">import "/assets/inline.js";</script>
<script src="/broken%zz.js"></script><script src="http://"></script><script src="/gone.js"></script>
</body></html>`;

beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), "jx-deps-"));
  put("index.html", PAGE);
  put(
    "components/app.js",
    'import{a}from"lit/deep/x.js";import "./row.js";import {b} from "lit";import c from "bare";import("/assets/later.js");',
  );
  put("components/row.js", "import './app.js'; import 'lit/repeat.js';");
  for (const path of ["lit.js", "deep/x.js", "lit/repeat.js", "inline.js", "later.js"]) {
    put(`assets/${path}`, "export {};");
  }
  put("assets/not-a-module.js", "");
  put("theme.css", "");
  put("icon.svg", "");
});
afterAll(() => {
  rmSync(dist, { force: true, recursive: true });
});

const NEEDED = [
  "/assets/deep/x.js",
  "/assets/inline.js",
  "/assets/lit.js",
  "/assets/lit/repeat.js",
  "/components/app.js",
  "/components/row.js",
  "/theme.css",
];

describe("pageDependencies", () => {
  test("follows scripts, styles and static imports, each once", () => {
    expect(pageDependencies(PAGE, "/", dist).toSorted()).toEqual(NEEDED);
  });

  test("reads a page served under a base, and answers without it", () => {
    const based = PAGE.replaceAll(/"\/(?=\w)/g, '"/m/site/');
    expect(pageDependencies(based, "/", dist, "/m/site")).toContain("/components/row.js");
    expect(pageDependencies(PAGE, "/", dist, "/m/site")).toEqual([]);
  });
});

describe("the worker", () => {
  test("keeps what a precached page loads, under the base and after the page", () => {
    const { source } = buildServiceWorker({ precache: ["/", "/icon.svg"] }, dist);
    const list = /const PRECACHE = (.*);/.exec(source)?.[1] ?? "";
    expect(list.startsWith('["/","/icon.svg",')).toBe(true);
    for (const url of NEEDED) {
      expect(list.split(JSON.stringify(url))).toHaveLength(2);
    }
  });

  test("the cache name still follows the configuration alone", () => {
    const name = (text: string) => /const CACHE = (.*);/.exec(text)?.[1];
    const config = { precache: ["/"] };
    expect(name(buildServiceWorker(config, dist).source)).toBe(
      name(buildServiceWorker(config).source),
    );
  });

  test("a built page's component and the runtime it imports are kept", async () => {
    const root = mkdtempSync(join(import.meta.dir, "__test-precache-"));
    const write = (path: string, value: JsonValue): void => {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(value), "utf8");
    };
    try {
      write("project.json", {
        build: { outDir: "./dist" },
        name: "Offline",
        serviceWorker: { precache: ["/"] },
        url: "https://example.com/m/app/",
      });
      write("pages/index.json", { children: [{ tagName: "off-counter" }], title: "Home" });
      write("components/off-counter.json", {
        children: [
          { onclick: { $ref: "#/state/add" }, tagName: "button", textContent: "${state.n}" },
        ],
        state: { add: { $prototype: "Function", body: "state.n++;" }, n: { default: 0 } },
        tagName: "off-counter",
      });
      await buildSite(root, { verbose: false });
      const worker = await Bun.file(join(root, "dist/sw.js")).text();
      expect(worker).toContain('"/m/app/components/off-counter.js"');
      expect(worker).toContain('"/m/app/assets/vue-reactivity.js"');
      expect(worker).toContain('"/m/app/assets/lit-html.js"');
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});
