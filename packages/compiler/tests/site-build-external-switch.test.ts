/**
 * Site-build-external-switch.test.ts — a built site compiles every external `$switch` case (spec.md
 * §14.1).
 *
 * An external `{ "$ref" }` case used to be filtered out of every compiled target, so a built page
 * rendered an empty container with a green build. The site build now compiles each referenced file
 * to an element module of its own under a generated tag, and the switch that renders it imports the
 * module the first time its key is active.
 */

import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { JsonValue } from "@jxsuite/schema/types";
import { buildSite } from "../src/site/site-build";
import { caseTagName } from "../src/switch-cases";

function writeJSON(root: string, path: string, obj: JsonValue) {
  const full = resolve(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, JSON.stringify(obj, null, 2), "utf8");
}

const read = (root: string, path: string) => readFileSync(resolve(root, path), "utf8");

// ── The section's example, a layout case, a component's initial case and a nested case ──

describe("buildSite — external $switch cases", () => {
  const TMP = resolve(import.meta.dir, "__test-external-switch__");
  const tag = (path: string) => caseTagName(TMP, resolve(TMP, path));
  const HOME = tag("pages/views/home.json");
  const ABOUT = tag("pages/views/about.json");
  const PROFILE = tag("pages/views/profile.json");
  const NAV = tag("layouts/partials/nav.json");
  const INNER = tag("components/cases/inner.json");
  const LEAF = tag("components/cases/leaf.json");
  let html = "";
  let appJs = "";
  let errors: string[] = [];

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", {
      build: { outDir: "./dist" },
      defaults: { layout: "./layouts/base.json" },
      name: "Cases",
      url: "https://example.com",
    });
    writeJSON(TMP, "layouts/base.json", {
      children: [
        {
          $switch: { $ref: "#/state/nav" },
          cases: { main: { $ref: "./partials/nav.json" } },
          tagName: "header",
        },
        { tagName: "slot" },
      ],
      state: { nav: "main" },
      tagName: "div",
    });
    writeJSON(TMP, "layouts/partials/nav.json", { tagName: "nav", textContent: "NAV-CASE" });
    writeJSON(TMP, "pages/index.json", {
      children: [
        {
          $switch: { $ref: "#/state/view" },
          cases: {
            about: { $ref: "./views/about.json" },
            home: { $ref: "./views/home.json" },
            profile: { $ref: "./views/profile.json" },
          },
          tagName: "div",
        },
        { tagName: "cs-panel" },
      ],
      state: { view: "home" },
      tagName: "main",
      title: "Home",
    });
    writeJSON(TMP, "pages/views/home.json", {
      children: [{ tagName: "p", textContent: "${state.greeting}" }],
      state: { greeting: "HOME-STATE" },
      tagName: "section",
    });
    writeJSON(TMP, "pages/views/about.json", { tagName: "section", textContent: "ABOUT-VIEW" });
    writeJSON(TMP, "pages/views/profile.json", {
      $elements: [{ $ref: "./_widget.json" }],
      children: [{ tagName: "cs-widget" }],
      tagName: "section",
    });
    writeJSON(TMP, "pages/views/_widget.json", {
      children: [{ tagName: "span", textContent: "WIDGET-TEXT" }],
      style: { color: "tomato" },
      tagName: "cs-widget",
    });
    writeJSON(TMP, "components/cs-panel.json", {
      children: [
        {
          $switch: { $ref: "#/state/view" },
          cases: { inner: { $ref: "./cases/inner.json" } },
          tagName: "div",
        },
      ],
      state: { view: "inner" },
      tagName: "cs-panel",
    });
    writeJSON(TMP, "components/cases/inner.json", {
      children: [
        { tagName: "b", textContent: "INNER-TEXT" },
        { $switch: "leaf", cases: { leaf: { $ref: "./leaf.json" } }, tagName: "div" },
      ],
      tagName: "section",
    });
    writeJSON(TMP, "components/cases/leaf.json", {
      style: { color: "teal" },
      tagName: "i",
      textContent: "LEAF-TEXT",
    });
    const result = await buildSite(TMP, { verbose: false });
    ({ errors } = result);
    html = read(TMP, "dist/index.html");
    appJs = read(TMP, "dist/app.js");
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  it("builds green", () => {
    expect(errors).toEqual([]);
  });

  it("writes one module and sheet per external case under its generated tag", () => {
    for (const t of [HOME, ABOUT, PROFILE, NAV, INNER, LEAF]) {
      expect(existsSync(resolve(TMP, `dist/components/${t}.js`))).toBe(true);
      expect(read(TMP, `dist/components/${t}.css`)).toContain(`${t} { display: contents }`);
    }
    expect(read(TMP, `dist/components/${HOME}.js`)).toContain("HOME-STATE");
  });

  it("the page module loads each case through a specifier that resolves to the written file", () => {
    const specifiers = [...appJs.matchAll(/"(\.\.?\/[^"]*components\/jx-case-[^"]+\.js)"/gu)].map(
      (m) => m[1]!,
    );
    expect(specifiers.length).toBeGreaterThanOrEqual(4);
    for (const specifier of specifiers) {
      expect(existsSync(resolve(TMP, "dist", specifier))).toBe(true);
    }
    expect(specifiers.some((s) => s.includes(HOME))).toBe(true);
    expect(appJs).toContain("function _jxSwitch");
  });

  it("a layout's case resolves against the layout's directory", () => {
    expect(appJs).toContain(`components/${NAV}.js`);
    expect(read(TMP, `dist/components/${NAV}.js`)).toContain("NAV-CASE");
  });

  it("the page inlines every reachable case sheet and loads none with a script", () => {
    for (const t of [HOME, ABOUT, PROFILE, NAV, INNER, LEAF]) {
      expect(html).toContain(`${t} { display: contents }`);
    }
    expect(html).not.toMatch(/<script[^>]*jx-case-/u);
  });

  it("a component's initial external case is prerendered inside it", () => {
    expect(html).toMatch(
      new RegExp(`<cs-panel[^>]*>[\\s\\S]*<${INNER}[^>]*>[\\s\\S]*INNER-TEXT`, "u"),
    );
    // The markup already holds the case's element, so its module is part of the first visit.
    expect(html).toContain(`<link rel="modulepreload" href="/components/${INNER}.js">`);
  });

  it("a case's co-located $elements component is compiled, its sheet is inlined, and no page script loads it", () => {
    expect(existsSync(resolve(TMP, "dist/components/cs-widget.js"))).toBe(true);
    expect(html).toContain("cs-widget { display: block; color: tomato }");
    expect(html).not.toContain('src="/components/cs-widget.js"');
    expect(read(TMP, `dist/components/${PROFILE}.js`)).toContain("import './cs-widget.js'");
  });

  it("a nested case is imported lazily by its owner, never statically", () => {
    const inner = read(TMP, `dist/components/${INNER}.js`);
    expect(inner).toContain(`"leaf": "./${LEAF}.js"`);
    expect(inner).not.toContain(`import './${LEAF}.js'`);
    const panel = read(TMP, "dist/components/cs-panel.js");
    expect(panel).toContain(`"inner": "./${INNER}.js"`);
    expect(panel).not.toContain(`import './${INNER}.js'`);
  });

  it("the Custom Elements Manifest leaves the generated hosts out", () => {
    const manifest = read(TMP, "dist/custom-elements.json");
    expect(manifest).not.toContain("jx-case-");
    expect(manifest).toContain("cs-panel");
  });

  it("writes no component module twice", () => {
    const written = readdirSync(resolve(TMP, "dist/components")).filter((f) => f.endsWith(".js"));
    expect(new Set(written).size).toBe(written.length);
  });
});

// ── A case the build cannot compile fails the build ──

describe("buildSite — a refused external $switch case", () => {
  const TMP = resolve(import.meta.dir, "__test-external-switch-refused__");

  it("a missing file, a path outside the project and a URL each fail the build naming the document, key and reference", async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "Refused" });
    writeJSON(TMP, "pages/index.json", {
      children: [
        {
          $switch: "a",
          cases: {
            a: { tagName: "p", textContent: "INLINE" },
            gone: { $ref: "./views/gone.json" },
            outside: { $ref: "../../outside.json" },
            remote: { $ref: "https://example.com/x.json" },
            torn: { $ref: "./views/torn.json" },
          },
          tagName: "div",
        },
      ],
      tagName: "main",
    });
    mkdirSync(resolve(TMP, "pages/views"), { recursive: true });
    writeFileSync(resolve(TMP, "pages/views/_torn.json"), "{ not json", "utf8");
    writeFileSync(resolve(TMP, "pages/views/torn.json"), "{ not json", "utf8");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { errors } = await buildSite(TMP, { verbose: false });
      const named = errors.filter((e) => e.startsWith("pages/index.json: $switch case"));
      expect(named).toHaveLength(4);
      const text = named.join("\n");
      expect(text).toContain(
        'pages/index.json: $switch case "gone" names ./views/gone.json, which is not a file (pages/views/gone.json)',
      );
      expect(text).toContain('case "outside" names ../../outside.json, outside the project');
      expect(text).toContain(
        'case "remote" names https://example.com/x.json, a URL, which a build cannot compile',
      );
      expect(text).toContain('case "torn" names ./views/torn.json, which does not read');
      // The page is still written, with the inline case and an empty container for the rest.
      expect(read(TMP, "dist/app.js")).toContain("INLINE");
      // A refused case is reported once, by the build, and never again as a compile warning.
      expect(warn.mock.calls.filter((c) => String(c[0]).includes("$switch"))).toEqual([]);
    } finally {
      warn.mockRestore();
      error.mockRestore();
      rmSync(TMP, { force: true, recursive: true });
    }
  });
});

// ── What a case draws is the page's to load, unless the case imports it ──

describe("buildSite — components an external case draws", () => {
  const TMP = resolve(import.meta.dir, "__test-external-switch-drawn__");

  beforeAll(async () => {
    rmSync(TMP, { force: true, recursive: true });
    writeJSON(TMP, "project.json", { build: { outDir: "./dist" }, name: "Drawn" });
    const view = (path: string) => ({
      children: [
        { $switch: { $ref: "#/state/view" }, cases: { on: { $ref: path } }, tagName: "div" },
      ],
      state: { view: "off" },
    });
    writeJSON(TMP, "pages/direct.json", { ...view("./views/case.json"), title: "Direct" });
    writeJSON(TMP, "pages/shown.json", {
      ...view("./views/case.json"),
      state: { view: "on" },
      title: "Shown",
    });
    // The page draws the declared component itself, beside a case that may never be chosen.
    writeJSON(TMP, "pages/both.json", {
      children: [
        ...view("./views/case.json").children,
        { $prototype: "Array", items: { $ref: "#/state/rows" }, map: { tagName: "dr-outer" } },
        { onclick: { $ref: "#/state/add" }, tagName: "button" },
      ],
      state: {
        add: { $prototype: "Function", body: "state.rows.push(1);" },
        rows: { default: [] },
        view: "off",
      },
      title: "Both",
    });
    writeJSON(TMP, "components/dr-outer.json", {
      children: [{ tagName: "dr-declared" }],
      tagName: "dr-outer",
    });
    writeJSON(TMP, "pages/live.json", { children: [{ tagName: "dr-list" }], title: "Live" });
    writeJSON(TMP, "pages/views/case.json", {
      $elements: [{ $ref: "./_declared.json" }],
      children: [{ tagName: "dr-declared" }, { tagName: "dr-plain" }],
      tagName: "section",
    });
    writeJSON(TMP, "pages/views/_declared.json", {
      $elements: [{ $ref: "./_nested.json" }],
      children: [{ tagName: "dr-within" }, { tagName: "dr-nested" }],
      style: { color: "tomato" },
      tagName: "dr-declared",
    });
    writeJSON(TMP, "pages/views/_nested.json", { style: { color: "gold" }, tagName: "dr-nested" });
    // The list starts empty, so its case is two modules away from anything the page holds.
    writeJSON(TMP, "components/dr-list.json", {
      children: [
        { onclick: { $ref: "#/state/add" }, tagName: "button" },
        { $prototype: "Array", items: { $ref: "#/state/rows" }, map: { tagName: "dr-row" } },
      ],
      state: {
        add: { $prototype: "Function", body: "state.rows.push(1);" },
        rows: { default: [] },
      },
      tagName: "dr-list",
    });
    writeJSON(TMP, "components/dr-row.json", {
      ...view("../pages/views/case.json"),
      tagName: "dr-row",
    });
    for (const [tagName, color] of [
      ["dr-plain", "teal"],
      ["dr-within", "navy"],
    ] as const) {
      writeJSON(TMP, `components/${tagName}.json`, { style: { color }, tagName });
    }
    const { errors } = await buildSite(TMP, { verbose: false });
    expect(errors).toEqual([]);
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  for (const page of ["direct", "shown", "live"]) {
    it(`loads what no module imports, and only that (${page})`, () => {
      const html = read(TMP, `dist/${page}/index.html`);
      for (const [tag, color, script] of [
        ["dr-plain", "teal", true],
        ["dr-within", "navy", true],
        ["dr-declared", "tomato", false],
        ["dr-nested", "gold", false],
      ] as const) {
        expect(html).toContain(`${tag} { display: block; color: ${color} }`);
        expect(html.includes(`src="/components/${tag}.js"`)).toBe(script);
      }
      expect(html).not.toContain('src="/components/jx-case-');
    });
  }

  it("loads what a declared component draws when the page draws that component too", () => {
    const html = read(TMP, "dist/both/index.html");
    for (const tag of ["dr-outer", "dr-declared", "dr-nested", "dr-within", "dr-plain"]) {
      expect(html).toContain(`src="/components/${tag}.js"`);
    }
  });
});
