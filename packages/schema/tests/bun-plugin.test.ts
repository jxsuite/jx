/**
 * The Bun plugin's `?document` import (spec.md §23.2): a host that ships documents inside its own
 * bundle imports one as the object the `.json` spelling gives. Its other half, importing the module
 * a document carries, is tested where projects use it: packages/compiler/tests/bun-plugin.test.ts.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { documentModuleText, documentScriptsPlugin, importedDocument } from "../src/bun-plugin";

const ROOT = mkdtempSync(join(tmpdir(), "jx-bun-plugin-"));
const at = (path: string) => join(ROOT, path);

const FILES = {
  "class/Greeter.class.jxn": `class Greeter
description "Says hello"

script type=module timing=server #"""
    export class Greeter {}
    """#
`,
  "components/x-hello.jxn": `/- kdl-version 2
x-hello {
    state {
        (export)greet
    }
    p "Hello"
    script type=module #"""
        export const greet = (): string => "hi";
        """#
    script type=module timing=server #"""
        export const secret = (): string => "server";
        """#
}
`,
  "entry.ts": `import hello from "./components/x-hello.jxn?document";
import { greet } from "./components/x-hello.jxn";
import project from "./project.jxn?document";

export default { greeting: greet(), hello, name: project.name };
`,
  "misplaced.jxn": `x-misplaced {
    div {
        script type=module #"""
            export const lost = 1;
            """#
    }
}
`,
  "project.jxn": `project Example
`,
};

beforeAll(() => {
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  }
});

afterAll(() => {
  rmSync(ROOT, { force: true, recursive: true });
});

describe("a .jxn file imported as a document", () => {
  test("is the document without its module scripts, so no script ships twice", () => {
    const doc = importedDocument(`${at("components/x-hello.jxn")}?document`);
    expect(doc).toMatchObject({
      children: [{ tagName: "p", textContent: "Hello" }],
      state: { greet: { $prototype: "Function", $src: "#client" } },
      tagName: "x-hello",
    });
    expect(JSON.stringify(doc)).not.toContain("export const");
  });

  test("a project file gives the project's settings, and a class file its descriptor", () => {
    expect(importedDocument(`${at("project.jxn")}?document`)).toMatchObject({ name: "Example" });
    expect(importedDocument(`${at("class/Greeter.class.jxn")}?document`)).toMatchObject({
      $prototype: "Class",
      description: "Says hello",
      title: "Greeter",
    });
  });

  test("a module script below the root is refused, naming the file", () => {
    expect(() => importedDocument(`${at("misplaced.jxn")}?document`)).toThrow("misplaced.jxn");
  });
});

describe("the same file's module", () => {
  test("is its client script, its server script with ?server, and a class's one module", () => {
    expect(documentModuleText(at("components/x-hello.jxn"))).toContain("greet");
    expect(documentModuleText(`${at("components/x-hello.jxn")}?server`)).toContain("secret");
    expect(documentModuleText(at("class/Greeter.class.jxn"))).toContain("class Greeter");
  });

  test("is an error, by path and side, when there is none", () => {
    expect(() => documentModuleText(at("misplaced.jxn"))).toThrow("has no client script");
  });
});

describe("a bundle with the plugin", () => {
  test("holds the document and its module, each once", async () => {
    const result = await Bun.build({
      entrypoints: [at("entry.ts")],
      outdir: at("out"),
      plugins: [documentScriptsPlugin],
      target: "bun",
    });
    const text = await result.outputs[0]!.text();
    expect(text.split('"hi"')).toHaveLength(2);
    expect(text).not.toContain("secret =");
    const bundled: { default: unknown } = await import(at("out/entry.js"));
    expect(bundled.default).toMatchObject({
      greeting: "hi",
      hello: { tagName: "x-hello" },
      name: "Example",
    });
  });

  test("names a document that is not there", async () => {
    writeFileSync(at("broken.ts"), `import doc from "./missing.jxn?document";\nexport { doc };\n`);
    await expect(
      Bun.build({
        entrypoints: [at("broken.ts")],
        outdir: at("out"),
        plugins: [documentScriptsPlugin],
      }),
    ).rejects.toThrow();
  });
});
