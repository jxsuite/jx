/**
 * `script` elements in a build (spec.md §23.2): the code of a script that runs is written as it
 * stands, in every target and every template pass, while a data block's text is still a template; a
 * module script is consumed, never emitted, and an entry may name one by its `id`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { JxDocument, JxElement, JxHeadEntry, ProjectConfig } from "@jxsuite/schema/types";
import { buildSite } from "../src/site/site-build";
import { compileClient } from "../src/targets/compile-client";
import { compileElement } from "../src/targets/compile-element";
import { compileStaticPage } from "../src/targets/compile-static";

const ROOT = resolve(import.meta.dir, "__test-script-elements__");

/** Code no template pass may touch: a template literal and its backticks. */
const CODE = "window.__seen = `${location.href}`; // CLASSIC";

/** A classic inline script holding {@link CODE}. */
const classic = (code = CODE): JxHeadEntry & JxElement => ({
  tagName: "script",
  textContent: code,
});

function write(relPath: string, content: JxDocument | ProjectConfig): void {
  const abs = resolve(ROOT, relPath);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  writeFileSync(abs, JSON.stringify(content, null, 2), "utf8");
}

function read(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

afterAll(() => {
  rmSync(ROOT, { force: true, recursive: true });
});

describe("a classic script's code in each target", () => {
  test("the static target writes it as it stands", () => {
    const { html } = compileStaticPage(
      { children: [classic()], state: { brand: "Acme" }, tagName: "main" },
      {},
    );
    expect(html).toContain(`<script>${CODE}</script>`);
  });

  test("the client target writes it as it stands, and binds nothing to it", () => {
    const doc: JxDocument = {
      children: [classic(), { tagName: "p", textContent: "${state.count}" }],
      state: { count: 0 },
      tagName: "main",
    };
    const { files, html } = compileClient(doc, { title: "T" });
    expect(html).toContain(`<script>${CODE}</script>`);
    const script = html.slice(html.indexOf("<script>window"));
    expect(script.slice(0, script.indexOf("</script>"))).not.toContain("data-bind");
    expect(files.map((file) => file.content).join("\n")).not.toContain("location.href");
  });

  test("an element module writes it as one string, so its `${` stays text", async () => {
    write("element/components/my-code.json", {
      children: [classic(), { tagName: "p", textContent: "${state.n}" }],
      state: { n: 1 },
      tagName: "my-code",
    });
    const { files } = await compileElement(resolve(ROOT, "element/components/my-code.json"), {
      projectRoot: resolve(ROOT, "element"),
    });
    const content = files.map((file) => file.content).join("\n");
    expect(content).toContain(`\${${JSON.stringify(CODE)}}`);
  });

  test("a module script is not part of an element module", async () => {
    write("element/components/my-mod.json", {
      children: [
        {
          attributes: { type: "module" },
          tagName: "script",
          textContent: "export function go() { return 'MODULE_TEXT'; }\n",
        },
        { tagName: "p", textContent: "hi" },
      ],
      tagName: "my-mod",
    });
    const { files } = await compileElement(resolve(ROOT, "element/components/my-mod.json"), {
      projectRoot: resolve(ROOT, "element"),
    });
    expect(files.map((file) => file.content).join("\n")).not.toContain("MODULE_TEXT");
  });
});

describe("a site build", () => {
  const site = resolve(ROOT, "site");
  let html = "";
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(site, { force: true, recursive: true });
    write("site/project.json", { build: { format: "directory", outDir: "./dist" }, name: "S" });
    write("site/pages/index.json", {
      $head: [
        classic("var headCode = `${1 + 1}`;"),
        {
          attributes: { type: "application/ld+json" },
          tagName: "script",
          textContent: '{"name":"${state.brand}"}',
        },
      ],
      children: [
        {
          attributes: { id: "logic", type: "module" },
          tagName: "script",
          textContent:
            "export function go(state: { n: number }): void {\n  state.n += 1;\n  console.log('MODULE_TEXT');\n}\n",
        },
        { tagName: "p", textContent: "${state.brand}" },
        classic(),
        {
          children: [
            {
              $prototype: "Array",
              items: { $ref: "#/state/rows" },
              map: { tagName: "script", textContent: "row(`${it}`); // MAPPED" },
            },
          ],
          tagName: "ul",
        },
        { onclick: { $ref: "#/state/go" }, tagName: "button", textContent: "${state.n}" },
      ],
      state: {
        brand: "Acme",
        go: { $export: "go", $prototype: "Function", $src: "#logic" },
        n: 0,
        rows: { default: ["a", "b"], timing: "compiler", type: "array" },
      },
      tagName: "main",
      title: "Home",
    });
    ({ errors } = await buildSite(site, { verbose: false }));
    html = read("site/dist/index.html");
  });

  test("builds without errors", () => {
    expect(errors).toEqual([]);
  });

  test("writes a classic script's code in the body as it stands", () => {
    expect(html).toContain(`<script>${CODE}</script>`);
    expect(html).toContain("<p>Acme</p>");
  });

  test("writes a mapped script's code as it stands, once per row", () => {
    expect(html.split("<script>row(`${it}`); // MAPPED</script>")).toHaveLength(3);
  });

  test("writes a $head script's code as it stands, and resolves a data block's template", () => {
    expect(html).toContain("<script>var headCode = `${1 + 1}`;</script>");
    expect(html).toContain('<script type="application/ld+json">{"name":"Acme"}</script>');
  });

  test("leaves the module script out of the page, and bundles it for the entry naming its id", () => {
    expect(html).not.toContain("MODULE_TEXT");
    expect(html).not.toContain('type="module" id="logic"');
    const assets = readdirSync(resolve(site, "dist/assets"));
    expect(assets).toContain("pages-index.json.js");
    expect(read("site/dist/assets/pages-index.json.js")).toContain("MODULE_TEXT");
  });
});

describe("a build refuses a module script it cannot read", () => {
  test("a second one for a side, naming the document and the place", async () => {
    const site = resolve(ROOT, "twice");
    rmSync(site, { force: true, recursive: true });
    write("twice/project.json", { build: { format: "directory", outDir: "./dist" }, name: "T" });
    const module = (text: string): JxElement => ({
      attributes: { type: "module" },
      tagName: "script",
      textContent: text,
    });
    write("twice/pages/index.json", {
      children: [module("export const a = 1;"), module("export const b = 2;")],
      tagName: "main",
      title: "Home",
    });
    const result = await buildSite(site, { verbose: false });
    expect(result.errors.join("\n")).toContain(
      "pages/index.json at /children/1: A document has one client module script",
    );
  });
});
