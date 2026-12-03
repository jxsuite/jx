import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { npmComponentsFromManifest } from "../src/component-meta";
import type { JsonObject, JsonValue } from "../types";
import { discoverNpmComponents } from "../src/npm-components";

describe("npmComponentsFromManifest", () => {
  test("maps a custom-element declaration to an npm entry", () => {
    const manifest = {
      modules: [
        {
          declarations: [
            {
              attributes: [
                {
                  default: "'neutral'",
                  description: "Look",
                  name: "variant",
                  type: { text: "string" },
                },
              ],
              cssProperties: [{ name: "--c" }],
              customElement: true,
              description: "A button",
              events: [{ name: "click" }],
              members: [
                { kind: "field", name: "value" },
                { kind: "field", name: "_x", privacy: "private" },
                { kind: "method", name: "go" },
              ],
              slots: [{ name: "" }],
              tagName: "x-btn",
            },
          ],
          path: "dist/btn.js",
        },
      ],
    };
    expect(npmComponentsFromManifest(manifest, "x-pkg")).toEqual([
      {
        $id: null,
        cssProperties: [{ name: "--c" }],
        description: "A button",
        events: [{ name: "click" }],
        hasElements: false,
        members: [{ kind: "field", name: "value" }],
        modulePath: "dist/btn.js",
        package: "x-pkg",
        path: null,
        props: [{ default: "'neutral'", description: "Look", name: "variant", type: "string" }],
        slots: [{ name: "" }],
        source: "npm",
        tagName: "x-btn",
      },
    ]);
  });

  test("skips a declaration without customElement or tagName, and an attribute without a name", () => {
    const out = npmComponentsFromManifest(
      {
        modules: [
          "junk",
          {
            declarations: [
              null,
              { tagName: "a-b" },
              { customElement: true },
              { customElement: true, tagName: "c-d", attributes: [{ type: { text: "x" } }, 4] },
            ],
          },
        ],
      },
      "p",
    );
    expect(out.map((e) => e.tagName)).toEqual(["c-d"]);
    expect(out[0]!.props).toEqual([]);
  });

  test("defaults absent arrays and description, and omits modulePath and type the manifest omits", () => {
    const [entry] = npmComponentsFromManifest(
      {
        modules: [
          {
            declarations: [
              {
                attributes: [{ name: "a" }, { name: "b", type: {} }],
                customElement: true,
                tagName: "e-f",
              },
            ],
          },
        ],
      },
      "p",
    );
    expect(entry!.description).toBeNull();
    expect(entry!.slots).toEqual([]);
    expect(entry!.events).toEqual([]);
    expect(entry!.cssProperties).toEqual([]);
    expect(entry!.members).toEqual([]);
    expect("modulePath" in entry!).toBe(false);
    expect(entry!.props).toEqual([
      { default: undefined, description: null, name: "a" },
      { default: undefined, description: null, name: "b" },
    ]);
  });

  test("returns [] for a non-object manifest or one without modules", () => {
    expect(npmComponentsFromManifest(undefined, "p")).toEqual([]);
    expect(npmComponentsFromManifest("x", "p")).toEqual([]);
    expect(npmComponentsFromManifest({}, "p")).toEqual([]);
    expect(npmComponentsFromManifest({ modules: "no" }, "p")).toEqual([]);
  });
});

describe("discoverNpmComponents", () => {
  let base = "";

  function writeJson(path: string, value: JsonValue) {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  }

  function writeRaw(path: string, text: string) {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  }

  function install(root: string, name: string, tag: string, extra: JsonObject = {}) {
    const dir = join(root, "node_modules", ...name.split("/"));
    writeJson(join(dir, "package.json"), { customElements: "cem.json", name, ...extra });
    writeJson(join(dir, "cem.json"), {
      modules: [{ declarations: [{ customElement: true, tagName: tag }], path: "i.js" }],
    });
  }

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "jx-npm-components-"));
    // Project "main": dependencies, devDependencies, a scoped package, and every skip case.
    const main = join(base, "main");
    writeJson(join(main, "package.json"), {
      dependencies: {
        "@s/els": "1",
        "bad-cem": "1",
        "bad-pkg": "1",
        "no-cem": "1",
        "not-installed": "1",
        "missing-cem": "1",
      },
      devDependencies: { dev: "1", "@s/els": "1" },
    });
    install(main, "@s/els", "s-el");
    install(main, "dev", "d-el");
    writeJson(join(main, "node_modules/no-cem/package.json"), { name: "no-cem" });
    writeRaw(join(main, "node_modules/bad-pkg/package.json"), "{nope");
    writeJson(join(main, "node_modules/missing-cem/package.json"), { customElements: "gone.json" });
    writeJson(join(main, "node_modules/bad-cem/package.json"), { customElements: "cem.json" });
    writeRaw(join(main, "node_modules/bad-cem/cem.json"), "{nope");
    // Roots: "site" has a package.json; "dep" lives in "site" and in the base root.
    const site = join(base, "site");
    writeJson(join(site, "package.json"), { dependencies: { dep: "1", only2: "1" } });
    install(site, "dep", "first-el");
    install(base, "dep", "second-el");
    install(base, "only2", "only-el");
    writeJson(join(base, "plain", "package.json"), { dependencies: { dep: "1" } });
    writeRaw(join(base, "broken", "package.json"), "{nope");
    writeRaw(join(base, "arr", "package.json"), "[]");
  });

  afterAll(() => {
    rmSync(base, { force: true, recursive: true });
  });

  test("lists the elements of dependencies and devDependencies", async () => {
    const out = await discoverNpmComponents(join(base, "main"));
    expect(out.map((e) => [e.package, e.tagName])).toEqual([
      ["@s/els", "s-el"],
      ["dev", "d-el"],
    ]);
  });

  test("searches roots in order", async () => {
    const out = await discoverNpmComponents(join(base, "site"), {
      roots: [join(base, "site"), base],
    });
    expect(out.map((e) => e.tagName)).toEqual(["first-el", "only-el"]);
  });

  test("defaults roots to the project directory", async () => {
    const out = await discoverNpmComponents(join(base, "site"));
    expect(out.map((e) => e.tagName)).toEqual(["first-el"]);
  });

  test("skips an uninstalled dependency, one without customElements, a missing manifest and an unparseable manifest or package.json", async () => {
    expect(await discoverNpmComponents(join(base, "plain"))).toEqual([]);
    const out = await discoverNpmComponents(join(base, "main"));
    expect(out.map((e) => e.package)).toEqual(["@s/els", "dev"]);
  });

  test("returns [] without a readable project package.json", async () => {
    expect(await discoverNpmComponents(join(base, "nowhere"))).toEqual([]);
    expect(await discoverNpmComponents(join(base, "broken"))).toEqual([]);
    expect(await discoverNpmComponents(join(base, "arr"))).toEqual([]);
  });
});
