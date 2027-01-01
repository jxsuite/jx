/**
 * A component that declares `formAssociated` takes part in a form only once its class is defined
 * (spec.md §16.11), so a page that uses one loads its module however little else it does.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { JsonValue } from "@jxsuite/schema/types";
import { compile } from "../src/compiler";
import { buildSite } from "../src/site/site-build";

const TMP = resolve(import.meta.dir, "__test-site-form-component__");

function writeJson(path: string, value: JsonValue) {
  const file = resolve(TMP, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

describe("a form-associated component with nothing else live", () => {
  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJson("project.json", { name: "Forms", url: "https://example.com" });
    writeJson("components/rate.json", {
      children: [{ tagName: "span", textContent: "three" }],
      formAssociated: true,
      formValue: "3",
      tagName: "my-rate",
    });
    writeJson("pages/index.json", {
      $elements: [{ $ref: "../components/rate.json" }],
      children: [
        { children: [{ attributes: { name: "r" }, tagName: "my-rate" }], tagName: "form" },
      ],
    });
    await buildSite(TMP);
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("loads the component's module", () => {
    const html = readFileSync(resolve(TMP, "dist/index.html"), "utf8");
    expect(html).toContain('src="/components/my-rate.js"');
    expect(html).not.toContain("data-jx-static");
  });
});

describe("compiling a form-associated component on its own", () => {
  it("emits its module", async () => {
    const { files } = await compile({ formAssociated: true, formValue: "3", tagName: "my-rate" });
    expect(files.map((file) => file.path)).toContain("my-rate.js");
  });
});
