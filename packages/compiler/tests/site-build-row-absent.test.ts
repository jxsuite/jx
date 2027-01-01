/**
 * A list the build expands leaves no row behind for the page's module: a row template that finds
 * nothing writes nothing (spec.md §8.3). Left in place it read `$map` in the browser and threw on
 * hydration, which stopped every other binding on the page.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { JsonValue } from "@jxsuite/schema/types";
import { buildSite } from "../src/site/site-build";

const TMP = resolve(import.meta.dir, "__test-site-row-absent__");

function writeJson(path: string, value: JsonValue) {
  const file = resolve(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const read = (path: string) => readFileSync(resolve(TMP, "dist", path), "utf8");

describe("a row template that finds nothing", () => {
  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJson("project.json", { name: "Rows", url: "https://example.com" });
    writeJson("pages/index.json", {
      children: [
        { attributes: { "aria-current": "${state.flag ? 'page' : null}" }, tagName: "p" },
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/pages" },
            map: {
              attributes: {
                "aria-current": "${$map.item.current ? 'page' : null}",
                "data-note": "${$map.item.missing}",
              },
              style: { color: "${$map.item.current ? 'red' : null}" },
              tagName: "a",
              textContent: "${$map.item.label}",
              title: "${$map.item.current ? 'Here' : null}",
            },
          },
          tagName: "nav",
        },
        {
          children: {
            $prototype: "Array",
            items: { $ref: "#/state/pages" },
            map: { children: ["${$map.item.missing}"], tagName: "li" },
          },
          tagName: "ul",
        },
      ],
      state: {
        flag: false,
        pages: [{ current: true, label: "1" }, { current: false }],
      },
    });
    await buildSite(TMP);
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("writes the values a row has and nothing for the ones it does not", () => {
    const html = read("index.html");
    expect(html).toMatch(/<a [^>]*title="Here"[^>]*aria-current="page"[^>]*>1<\/a>/);
    expect(html).toMatch(/<a class="jx-\d"><\/a>/);
    expect(html).toContain("<ul><li></li>");
    expect(html).not.toContain("data-note");
  });

  it("leaves the module no row to read", () => {
    expect(read("app.js")).not.toContain("$map.item");
  });

  it("binds a plain attribute to the value, so null removes it", () => {
    expect(read("app.js")).toContain("() => (state.flag ? 'page' : null)");
  });
});
