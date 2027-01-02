/** A build that writes a script the browser cannot parse fails, naming the page and the script. */

import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import * as esbuild from "esbuild";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptSyntaxError } from "../src/site/bundler";
import { buildSite } from "../src/site/site-build";
import type { JsonValue } from "@jxsuite/schema/types";

const root = mkdtempSync(join(tmpdir(), "jx-broken-script-"));

function write(path: string, value: JsonValue) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), JSON.stringify(value), "utf8");
}

/** A value with a Markdown escape left in it, which is not JavaScript. */
const broken = "${state.item.\\_meta}";

describe("a script the build writes that does not parse", () => {
  let errors: string[] = [];

  beforeAll(async () => {
    write("ext/jx-extension.json", {
      classes: { Feed: "./Feed.class.json" },
      name: "broken-emitter",
      schemas: { project: "./project.fragment.schema.json" },
    });
    write("ext/project.fragment.schema.json", {
      $id: "https://jxsuite.com/schema/ext/broken-emitter/project/v1",
      properties: { feed: { type: "object" } },
      type: "object",
    });
    write("ext/Feed.class.json", {
      $defs: {
        methods: {
          emit: { identifier: "emit", role: "emit", scope: "static", timing: ["compiler"] },
        },
      },
      $implementation: "./feed.js",
      project: { key: "feed", title: "Feed" },
      title: "Feed",
    });
    writeFileSync(
      join(root, "ext/feed.js"),
      `export class Feed {
  static emit() {
    return [{ content: "const = 1;", path: "/feed.js" }];
  }
}
`,
    );
    write("project.json", {
      extensions: ["./ext"],
      feed: { title: "Updates" },
      $elements: [{ $ref: "./components/x-broken.json" }],
      build: { outDir: "./dist" },
      name: "Broken",
    });
    write("components/x-broken.json", {
      children: [{ tagName: "p", textContent: broken }],
      state: { item: { default: {} } },
      tagName: "x-broken",
    });
    write("pages/index.json", {
      children: [{ tagName: "p", textContent: broken }],
      state: { item: { default: {}, timing: "client" } },
    });
    write("pages/uses.json", { children: [{ tagName: "x-broken" }] });
    ({ errors } = await buildSite(root));
  });

  afterAll(() => rmSync(root, { force: true, recursive: true }));

  it("names the page and its script", () => {
    expect(errors).toContainEqual(
      expect.stringMatching(/Error compiling \/: .*app\.js does not parse \(line \d+/),
    );
  });

  it("names the extension and its script", () => {
    expect(errors).toContainEqual(
      expect.stringMatching(/Error compiling Feed\.emit: .*feed\.js does not parse \(line 1: /),
    );
  });

  it("names the component and its script", () => {
    expect(errors).toContainEqual(
      expect.stringMatching(
        /Error compiling component components\/x-broken\.json: .*x-broken\.js does not parse \(line \d+/,
      ),
    );
  });
});

describe("a parser that fails for a reason other than the script", () => {
  it("is not reported as a fault in the script", async () => {
    const transform = spyOn(esbuild, "transform").mockRejectedValueOnce(
      new Error("The service was stopped"),
    );
    await expect(scriptSyntaxError("export {};")).rejects.toThrow("The service was stopped");
    transform.mockRestore();
  });
});
