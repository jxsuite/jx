/**
 * The two list examples of `docs/framework/concepts/lists.md`: a row bound to its item by `$ref` is
 * written into the page, and a handler that reads `state.$map` is given the row it ran for (spec.md
 * §10.2).
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { JsonValue } from "@jxsuite/schema/types";
import { buildSite } from "../src/site/site-build";

const TMP = resolve(import.meta.dir, "__test-site-map-rows__");

function writeJson(path: string, value: JsonValue) {
  const file = resolve(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const read = (path: string) => readFileSync(resolve(TMP, "dist", path), "utf8");

const list = (items: string, map: JsonValue): JsonValue => ({
  $prototype: "Array",
  items: { $ref: items },
  map,
});

describe("rows of a built list", () => {
  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJson("project.json", { name: "Rows", url: "https://example.com" });
    writeJson("pages/refs.json", {
      children: [
        {
          children: [
            list("#/state/todoList", { tagName: "li", textContent: { $ref: "$map/item" } }),
          ],
          tagName: "ul",
        },
        {
          children: [
            list("#/state/posts", {
              attributes: { "data-at": { $ref: "$map/index" } },
              tagName: "li",
              textContent: { $ref: "$map/item/title" },
            }),
          ],
          tagName: "ol",
        },
      ],
      state: { posts: [{ title: "Bee" }], todoList: ["milk", "eggs"] },
    });
    // A handler that writes into a member of the list it repeats.
    writeJson("pages/toggle.json", {
      children: list("#/state/items", {
        children: [{ onclick: { $ref: "#/state/toggle" }, tagName: "button" }],
        tagName: "li",
      }),
      state: {
        items: [{ done: false }],
        toggle: {
          $prototype: "Function",
          body: "state.items[state.$map.index].done = !state.items[state.$map.index].done",
        },
      },
    });
    // A handler that only reads the row.
    writeJson("pages/pick.json", {
      children: [
        {
          children: [list("#/state/names", { onclick: { $ref: "#/state/pick" }, tagName: "li" })],
          tagName: "ul",
        },
        { tagName: "p", textContent: "${state.picked}" },
      ],
      state: {
        names: ["a"],
        pick: { $prototype: "Function", body: "state.picked = state.$map.item" },
        picked: "",
      },
    });
    writeJson("pages/inert.json", {
      children: list("#/state/rows", {
        attributes: { title: { $ref: "$map/item" } },
        innerHTML: { $ref: "$map/item" },
        style: { content: { $ref: "$map/item" } },
        tagName: "p",
      }),
      state: { rows: ["X${6*7}Y"] },
    });
    writeJson("pages/indirect.json", {
      children: list("#/state/names", { onclick: { $ref: "#/state/outer" }, tagName: "li" }),
      state: {
        inner: { $prototype: "Function", body: "state.picked = state.$map.item" },
        names: ["a"],
        outer: { $prototype: "Function", body: "state.inner()" },
        picked: "",
      },
    });
    writeJson("pages/push.json", {
      children: list("#/state/names", { onclick: { $ref: "#/state/add" }, tagName: "li" }),
      state: {
        add: {
          $expression: {
            operator: "push",
            target: { $ref: "#/state/cart" },
            value: { $ref: "$map/item" },
          },
        },
        cart: [],
        names: ["a"],
      },
    });
    writeJson("pages/gaps.json", {
      children: list("#/state/rows", {
        attributes: { "data-none": { $ref: "$map/item/none" } },
        style: { color: { $ref: "$map/item/color" }, width: { $ref: "$map/item/none" } },
        tagName: "p",
        textContent: { $ref: "$map/item/text" },
        title: { $ref: "$map/item/none" },
      }),
      state: { rows: [{ color: "red", text: "${6*7}" }] },
    });
    const note = {
      operator: "push",
      target: { $ref: "#/state/cart" },
      value: { $ref: "$map/item" },
    };
    for (const [page, onclick] of [
      ["inline", { $expression: note }],
      ["index", { $ref: "#/state/add" }],
    ] as const) {
      writeJson(`pages/written-${page}.json`, {
        children: list("#/state/names", { onclick, tagName: "li" }),
        state: { add: { $expression: note }, cart: [], names: ["a"] },
      });
    }
    await buildSite(TMP);
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("writes a row's `$ref` into the page", () => {
    const html = read("refs/index.html");
    expect(html).toContain("<li>milk</li>");
    expect(html).toContain("<li>eggs</li>");
    expect(html).toContain('<li data-at="0">Bee</li>');
    expect(html).not.toContain("data-bind");
  });

  it("writes a row's text as text on every key, never as a template", () => {
    const html = read("inert/index.html");
    expect(html).not.toContain("X42Y");
    expect(html).toContain("${6*7}".slice(1));
    expect(read("inert/index.html")).not.toContain("() =>");
  });

  it("renders a list in the browser when a handler reaches the row through another", () => {
    expect(read("indirect/app.js")).toContain("state.$map = { item, index }");
  });

  it("hands a handler written as data the row it ran for", () => {
    const code = read("push/app.js");
    expect(code).toContain("const _item = state.$map?.item");
    expect(code).toContain("state.$map = { item, index }");
  });

  it("omits what a row lacks and leaves a value that is not text as written", () => {
    const html = read("gaps/index.html");
    expect(html).toContain("color: red");
    expect(html).not.toContain("width:");
    expect(html).not.toContain("title=");
    expect(html).not.toContain("data-none");
    expect(html).toContain("&#36;{6*7}");
  });

  it("renders a list in the browser for a data handler on the row, inline or named", () => {
    expect(read("written-inline/app.js")).toContain("state.$map = { item, index }");
    expect(read("written-index/app.js")).toContain("state.$map = { item, index }");
  });

  it("renders a list in the browser when a handler writes into it", () => {
    expect(read("toggle/app.js")).toContain("state.$map = { item, index }");
  });

  it("renders a list in the browser when a row's handler reads the row", () => {
    expect(read("pick/app.js")).toContain("state.$map = { item, index }");
  });
});
