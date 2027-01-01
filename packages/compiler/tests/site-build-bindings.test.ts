/**
 * The element-property examples of `docs/framework/concepts/reactivity.md` in a built page: one
 * expression keeps its type, and a binding that throws leaves the rest running (spec.md §6.1).
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { effect, ref } from "@vue/reactivity";
import type { JsonValue } from "@jxsuite/schema/types";
import { bindingGuardSource } from "../src/shared";
import { buildSite } from "../src/site/site-build";

const TMP = resolve(import.meta.dir, "__test-site-bindings__");

function writeJson(path: string, value: JsonValue) {
  const file = resolve(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

describe("bindings of a built page", () => {
  let code = "";

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJson("project.json", { name: "Bind", url: "https://example.com" });
    writeJson("pages/index.json", {
      children: [
        { hidden: "${state.items.length === 0}", tagName: "div" },
        { tagName: "p", textContent: "${state.posts.length}" },
        {
          onclick: { $prototype: "Function", body: "state.items.push(1); state.posts = [1]" },
          tagName: "button",
        },
      ],
      state: { items: [], posts: null },
    });
    await buildSite(TMP);
    code = readFileSync(resolve(TMP, "dist/app.js"), "utf8");
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("writes one whole expression as its own value", () => {
    expect(code).toContain("(state.items.length === 0)");
    expect(code).not.toContain("`${state.items.length === 0}`");
  });

  it("writes nothing while a binding throws, and writes once it can", () => {
    const bind = code.indexOf("function __jxBind");
    const source = `${bindingGuardSource()}\n${code.slice(bind, code.indexOf("function hydrate", bind))}`;
    const posts = ref<number[] | null>(null);
    const written: number[] = [];
    // SAFETY: the slice declares one function over the two names passed in, and it is returned.
    const bindOne = new Function("effect", "bind", `${source}; return __jxBind;`)(effect, {
      n: () => posts.value!.length,
    }) as (key: string, write: (v: number) => void) => void;
    const { warn } = console;
    console.warn = () => {};
    try {
      bindOne("n", (v) => written.push(v));
    } finally {
      console.warn = warn;
    }
    expect(written).toEqual([]);
    posts.value = [1, 2];
    expect(written).toEqual([2]);
  });
});
