/**
 * A row text child that evaluates to an object or an array is settled at build time like every
 * other row template (compiler.md §2.2). The list is expanded, so the page's module has no `$map`
 * to read.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { JsonValue } from "@jxsuite/schema/types";
import { buildSite } from "../src/site/site-build";

const TMP = resolve(import.meta.dir, "__test-site-row-object__");

function writeJson(path: string, value: JsonValue) {
  const file = resolve(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const read = (path: string) => readFileSync(resolve(TMP, "dist", path), "utf8");

/** A `<ul>` of one row per page entry, whose row is an `<li>` with the given members. */
const list = (id: string, row: Record<string, JsonValue>): JsonValue => ({
  children: [
    {
      $prototype: "Array",
      items: { $ref: "#/state/rows" },
      map: { tagName: "li", ...row },
    },
  ],
  id,
  tagName: "ul",
});

/** What the page holds inside the one row of a list. */
const rowOf = (id: string) =>
  read("index.html").split(`<ul id="${id}"><li>`)[1]?.split("</li></ul>")[0];

describe("a row text child that evaluates to an object", () => {
  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJson("project.json", { name: "Rows", url: "https://example.com" });
    writeJson("pages/index.json", {
      children: [
        // Written by a handler, so the page has a module whatever the rows come to.
        { id: "live", tagName: "p", textContent: "${state.word}" },
        { onclick: { $ref: "#/state/change" }, tagName: "button", textContent: "Change" },
        list("array", { children: ["${$map.item.tags}"] }),
        list("object", { children: ["${$map.item.meta}"] }),
        list("bare", { children: ["${item.meta}"] }),
        list("text", { textContent: "${$map.item.meta}" }),
        list("live-array", { children: ["${state.word === 'after' ? [] : $map.item.tags}"] }),
        list("site", { children: ["${$site.name ? item.meta : null}"] }),
        list("symbol", { children: ["a", "${Symbol(item.label)}", "b"] }),
        list("state", { children: ["${state.obj}"] }),
        list("nodes", { children: ["${item.nodes}"] }),
      ],
      state: {
        change: { $prototype: "Function", body: "state.word = 'after';" },
        obj: { b: 2 },
        rows: [
          {
            label: "one",
            meta: { a: 1 },
            nodes: [
              { tagName: "b", textContent: "${state.word}" },
              {
                $prototype: "Array",
                items: ["expanded"],
                map: { tagName: "i", textContent: "${item}" },
              },
            ],
            tags: ["x", "y"],
          },
        ],
        word: "before",
      },
    });
    await buildSite(TMP);
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("splices an array into the row", () => {
    expect(rowOf("array")).toBe("xy");
  });

  it("splices an array a template picks by state a handler writes", () => {
    expect(rowOf("live-array")).toBe("xy");
  });

  it("writes the text that the same template writes as textContent", () => {
    expect(rowOf("text")).toBe("[object Object]");
    expect(rowOf("object")).toBe(rowOf("text"));
    expect(rowOf("bare")).toBe(rowOf("text"));
  });

  it("writes the text of an object only the site context leads to", () => {
    expect(rowOf("site")).toBe("[object Object]");
  });

  it("writes nothing for a value that has no text", () => {
    expect(rowOf("symbol")).toBe("ab");
  });

  it("leaves the module no row to read", () => {
    const module = read("app.js");
    expect(module).toContain("state.word");
    expect(module).not.toContain("$map.item");
    expect(module).not.toContain("item.meta");
    expect(module).not.toContain("item.label");
  });

  it("keeps a template that names only state bound", () => {
    expect(rowOf("state")).toContain("<!--jx-text:");
    expect(read("app.js")).toContain("state.obj");
  });

  it("does not expand a list held in spliced content", () => {
    const html = read("index.html");
    expect(html).toMatch(/<ul id="nodes"><li [^>]*:render="/);
    expect(html).not.toContain("<i>expanded</i>");
  });
});
