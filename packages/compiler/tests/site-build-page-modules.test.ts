/** Sibling pages that share an output directory each keep their own module. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildSite } from "../src/site/site-build";

const root = mkdtempSync(join(tmpdir(), "jx-page-modules-"));

function write(path: string, json: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), json);
}

function page(greeting: string) {
  return {
    state: {
      greeting,
      bump: { $prototype: "Function", body: "state.greeting += '!'" },
    },
    children: [{ tagName: "button", onclick: { $ref: "#/state/bump" }, textContent: "Bump" }],
  };
}

const read = (path: string) => readFileSync(join(root, "dist", path), "utf8");

describe("page modules of flat output files", () => {
  beforeAll(async () => {
    write(
      "project.json",
      JSON.stringify({
        build: { trailingSlash: "never" },
        name: "Flat",
        url: "https://example.com/base/",
      }),
    );
    write("pages/index.json", JSON.stringify(page("home")));
    write("pages/about.json", JSON.stringify(page("about")));
    write("pages/contact.json", JSON.stringify(page("contact")));
    write("pages/404.json", JSON.stringify(page("missing")));
    write("pages/widget.json", JSON.stringify({ ...page("widget"), tagName: "my-widget" }));
    const result = await buildSite(root);
    expect(result.errors).toEqual([]);
  });

  afterAll(() => rmSync(root, { force: true, recursive: true }));

  test.each([
    ["index.html", "./app.js", "app.js", "home"],
    ["about.html", "./about.app.js", "about.app.js", "about"],
    ["contact.html", "./contact.app.js", "contact.app.js", "contact"],
    ["404.html", "/base/404.app.js", "404.app.js", "missing"],
    ["widget.html", "./widget.app.js", "widget.app.js", "widget"],
  ])("%s loads its own module", (html, src, module, greeting) => {
    expect(read(html)).toContain(`<script type="module" src="${src}"></script>`);
    expect(existsSync(join(root, "dist", module))).toBe(true);
    expect(read(module)).toContain(`"${greeting}"`);
  });
});
