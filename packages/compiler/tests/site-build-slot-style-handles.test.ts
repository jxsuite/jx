/**
 * Site-build-slot-style-handles.test.ts — the children written inside a page-level instance keep
 * their style handles once the page is compiled (PR #830 compiles them in the page's scope).
 *
 * A style pass mints a child's handle while the instance is expanded, before `compile()` copies the
 * document for its erasure. The copy drops the handle, so the child was emitted without its class
 * while its rule stayed in the page's stylesheet. The class must reach the markup, and its rule
 * must name it.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSite } from "../src/site/site-build";
import type { JsonValue } from "@jxsuite/schema/types";

/** @param {string} root - @param {string} path @param {JsonValue} obj */
function writeJSON(root: string, path: string, obj: JsonValue) {
  const full = resolve(root, path);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, JSON.stringify(obj, null, 2), "utf8");
}

/** The built page, with the emitter's indentation and newlines collapsed out of its body. */
function builtPage(root: string, page = "index.html"): string {
  return readFileSync(resolve(root, "dist", page), "utf8").replaceAll(/\s*\n\s*/g, "");
}

/** The `<body>` of a built page. */
function bodyOf(html: string): string {
  return html.slice(html.indexOf("<body>") + "<body>".length, html.indexOf("</body>"));
}

// ── A static page: a slotted subtree with a style object on the wrapper and on its image ─────

describe("buildSite — style handles of children written inside a component instance", () => {
  const TMP = resolve(import.meta.dir, "__test-site-slot-style-static__");
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "slot-style" });
    writeJSON(TMP, "components/card-box.json", {
      children: [{ children: [{ tagName: "slot" }], tagName: "section" }],
      tagName: "card-box",
    });
    writeJSON(TMP, "pages/index.json", {
      $elements: [{ $ref: "../components/card-box.json" }],
      $layout: false,
      children: [
        {
          children: [
            {
              children: [
                {
                  attributes: { alt: "design view", src: "mode-design.png" },
                  style: { display: "block", width: "100%" },
                  tagName: "img",
                },
              ],
              style: { color: "red" },
              tagName: "div",
            },
          ],
          tagName: "card-box",
        },
      ],
      tagName: "div",
      title: "slot-style",
    });
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds without error", () => {
    expect(errors).toEqual([]);
  });

  it("the slotted wrapper and its image carry their classes, as the page's own nodes do", () => {
    expect(bodyOf(builtPage(TMP))).toContain(
      '<div><card-box data-jx-static><section><div class="jxs-0">' +
        '<img class="jxs-1" alt="design view" src="mode-design.png" decoding="async" loading="lazy">' +
        "</div></section></card-box></div>",
    );
  });

  it("each class names a rule of the page's stylesheet", () => {
    const html = builtPage(TMP);
    expect(html).toContain(".jxs-0 { color: red }");
    expect(html).toContain(".jxs-1 { display: block; width: 100% }");
  });
});

// ── A page with runtime state: the children are compiled by the client target ─────────────────

describe("buildSite — style handles of slotted children on a page with runtime state", () => {
  const TMP = resolve(import.meta.dir, "__test-site-slot-style-client__");
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "slot-style-client" });
    writeJSON(TMP, "components/card-box.json", {
      children: [{ children: [{ tagName: "slot" }], tagName: "section" }],
      tagName: "card-box",
    });
    writeJSON(TMP, "pages/index.json", {
      $elements: [{ $ref: "../components/card-box.json" }],
      $layout: false,
      children: [
        {
          children: [
            {
              style: { color: "blue" },
              tagName: "button",
              textContent: "${state.count}",
            },
          ],
          tagName: "card-box",
        },
        { onclick: { $ref: "#/state/bump" }, tagName: "p", textContent: "${state.count}" },
      ],
      state: {
        bump: { $prototype: "Function", body: "state.count++" },
        count: { default: 0 },
      },
      tagName: "div",
      title: "slot-style-client",
    });
    ({ errors } = await buildSite(TMP, { verbose: false }));
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds without error", () => {
    expect(errors).toEqual([]);
  });

  it("the slotted button carries its class, and its rule names it", () => {
    const html = builtPage(TMP);
    expect(bodyOf(html)).toContain(
      '<button class="jxs-0" data-bind :text-content="_t0">0</button>',
    );
    expect(html).toContain(".jxs-0 { color: blue }");
  });
});
