/**
 * The element-property examples of `docs/framework/concepts/reactivity.md` in a built page: one
 * expression keeps its type, and a binding that throws leaves the rest running (spec.md §6.1).
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { JsonValue } from "@jxsuite/schema/types";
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

  it("reads every binding inside its own guard", () => {
    expect(code).toContain("try { value = bind[key](); } catch");
    expect(code).not.toContain("= bind[key](); });");
  });
});
