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
                "data-branch": "${state.flag ? item.label : null}",
                "data-bracket": '${state["$map"].item.missing}',
                "data-picked": "${state.picked}",
                "data-word": "${state.flag ? 'item' : null}",
                "data-found": "${state.pages.find((item) => item.nope) ?? null}",
                "data-both": "${state.pages.find((item) => item.nope) ?? item.nope}",
                "data-fn": "${state.pages.find(function (item) { return item.nope }) ?? null}",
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
            map: {
              children: [
                "${$map.item.missing}",
                { $props: { name: "${state.user?.name}" }, tagName: "x-who" },
              ],
              tagName: "li",
            },
          },
          tagName: "ul",
        },
      ],
      state: {
        flag: false,
        pick: { $prototype: "Function", body: "state.picked = 'x';" },
        picked: null,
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
    // Only the state binding is left on the row that has no `current` and no label.
    expect(html).toMatch(
      /<a class="jx-\d" data-bind( :attr\.data-(picked|word|found|fn)="_t\d"){4}><\/a>/,
    );
    expect(html).toContain("<ul><li><x-who");
    expect(html).not.toContain("data-note");
    // A row read in a branch the build did not take is still a row read.
    expect(html).not.toContain("data-branch");
    expect(html).not.toContain("data-bracket");
  });

  it("leaves the module no row to read", () => {
    expect(read("app.js")).not.toContain("$map.item");
  });

  it("keeps a row template that reads only state bound, so a later value arrives", () => {
    expect(read("app.js")).toContain("() => (state.picked)");
  });

  it("does not take a string or a callback parameter for a read of the row", () => {
    const module = read("app.js");
    expect(module).toContain("() => (state.flag ? 'item' : null)");
    expect(module).toContain("() => (state.pages.find((item) => item.nope) ?? null)");
    expect(module).toContain(
      "() => (state.pages.find(function (item) { return item.nope }) ?? null)",
    );
    expect(module).not.toContain("?? item.nope");
  });

  it("passes null to a row prop that finds no data", () => {
    const module = read("app.js");
    expect(module).toContain("_p0: () => (null)");
    expect(module).not.toContain("state.user");
  });

  it("binds a plain attribute to the value, so null removes it", () => {
    expect(read("app.js")).toContain("() => (state.flag ? 'page' : null)");
  });
});
