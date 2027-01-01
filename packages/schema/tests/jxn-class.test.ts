/**
 * A class file in Jx Notation (`spec.md` §22.7): the grammar, what it refuses, the canonical form,
 * the class's own module, and saving without losing a comment.
 *
 * The property that matters most is the corpus one: every tracked `*.class.json` written as
 * `.class.jxn` reads back deep-equal.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { JsonObject, JsonValue, JxClassDef, JxDocument } from "../types.ts";
import { isJsonObject } from "../src/guards.ts";
import { classImplementation, classModuleSide, moduleScripts } from "../src/document-scripts.ts";
import {
  JxnError,
  classifyJxn,
  isClassFilePath,
  isClassJxnPath,
  parseClass,
  parseClassFile,
  parseClassWithSpans,
  parseJxn,
  serializeClass,
  serializeJxn,
} from "../src/jxn/index.ts";
import { classifyProjectFile } from "../src/project-file.ts";
import { validateClass } from "../src/schema.ts";

const ROOT = resolve(import.meta.dir, "../../..");

const PAGER = `/- kdl-version 2
$schema "https://jxsuite.com/schema/class/v1"
class Pager

description "Pages a list"
extends Object
server basePath="/_jx/pager" order=50

$defs {
    methods {
        resolve role=method scope=instance identifier=resolve
    }
}

script type=module timing=server #"""
    export class Pager {
      resolve(): number {
        return 1;
      }
    }
    """#
`;

/** A class file's descriptor, as the JSON object it is. */
function read(text: string, path?: string): JsonObject {
  const def: unknown = parseClass(text, path);
  if (!isJsonObject(def)) {
    throw new TypeError("a descriptor was expected");
  }
  return def;
}

/** A descriptor for the writer, from a literal. */
function asClass(value: JsonValue): JxClassDef {
  // SAFETY: each test decides what the descriptor holds, and the writer reads only JSON.
  return value as JxClassDef;
}

/** The JSON text of a value with every object's keys in one order, so key order does not count. */
function sorted(value: JsonValue | JxClassDef | JxDocument): string {
  return JSON.stringify(value, (_key, member: JsonValue) =>
    isJsonObject(member)
      ? Object.fromEntries(Object.entries(member).toSorted(([a], [b]) => a.localeCompare(b)))
      : member,
  );
}

describe("classifying a class file", () => {
  test("the first node after $ metadata declares it", () => {
    expect(classifyJxn(PAGER)).toBe("class");
    expect(classifyJxn("class A")).toBe("class");
    expect(classifyJxn('$schema "x"\nclass A')).toBe("class");
    expect(classifyJxn("div class=x")).toBe("document");
  });

  test("a class file is never a project file", () => {
    expect(classifyProjectFile("class A", "A.class.jxn")).toBe("other");
  });

  test("a path names a class file in either spelling", () => {
    expect(isClassJxnPath("src/Pager.class.jxn")).toBe(true);
    expect(isClassJxnPath("https://x.test/Pager.class.jxn?v=1")).toBe(true);
    expect(isClassJxnPath("src/Pager.class.json")).toBe(false);
    expect(isClassFilePath("src/Pager.class.json")).toBe(true);
    expect(isClassFilePath("src/Pager.class.jxn#x")).toBe(true);
    expect(isClassFilePath("pages/index.jxn")).toBe(false);
  });
});

describe("reading a class file", () => {
  test("members are JSON blocks, and the class node gives the title", () => {
    const def = read(PAGER);
    expect(def.$prototype).toBe("Class");
    expect(def.title).toBe("Pager");
    expect(def.description).toBe("Pages a list");
    expect(def.server).toEqual({ basePath: "/_jx/pager", order: 50 });
    expect(def.$defs).toEqual({
      methods: { resolve: { identifier: "resolve", role: "method", scope: "instance" } },
    });
  });

  test("the script is the class's own module, kept as a document keeps its own", async () => {
    const def = read(PAGER);
    expect(classModuleSide(def)).toBe("server");
    const { server, client } = moduleScripts(def);
    expect(client).toBeUndefined();
    expect(server).toContain("export class Pager");
    const result = await validateClass(def);
    expect(result.valid).toBe(true);
  });

  test("a script without timing is the client side, and no script is no module", () => {
    expect(classModuleSide(read('class A\nscript type=module "export class A {}"'))).toBe("client");
    expect(classModuleSide(read("class A"))).toBeNull();
    expect(classModuleSide({ children: "x" })).toBeNull();
  });

  test("what implements a class", () => {
    expect(classImplementation(read(PAGER), "src/Pager.class.jxn")).toEqual({
      kind: "own",
      side: "server",
      specifier: "jx-script:src/Pager.class.jxn#server",
    });
    expect(
      classImplementation({ ...read(PAGER), $implementation: "./pager.ts" }, "src/Pager.class.jxn"),
    ).toEqual({ kind: "file", ref: "./pager.ts" });
    expect(classImplementation(read("class A"), "A.class.jxn")).toBeNull();
  });

  test("parseClassFile reads either spelling by its path", () => {
    expect(parseClassFile('{"$prototype":"Class","title":"A"}', "A.class.json").title).toBe("A");
    expect(parseClassFile("class A", "A.class.jxn").title).toBe("A");
  });

  test("parseJxn reads a class file as its descriptor", () => {
    expect(sorted(parseJxn(PAGER))).toEqual(sorted(read(PAGER)));
  });

  test("spans say where each member was written", () => {
    const { def, spans } = parseClassWithSpans(PAGER);
    expect(def.title).toBe("Pager");
    expect(PAGER.slice(spans.get("/title")?.start, spans.get("/title")?.end)).toBe("class Pager");
    expect(PAGER.slice(spans.get("/server")?.start).startsWith("server basePath")).toBe(true);
  });

  test.each([
    ["no declaration", "description x", "declares itself"],
    ["a second class", "class A\nclass B", "written twice"],
    ["an annotated class", "(object)class A", "takes no annotation"],
    ["a class with no title", "class", "one value"],
    ["a class with two titles", "class A B", "one value"],
    ["a class with a block", "class A { x 1 }", "one value"],
    ["a title that is not a name", "class 1", "a name"],
    ["a $prototype", "class A\n$prototype Other", "writes no $prototype"],
    ["children written out", "class A\nchildren 1", "script node"],
    ["a classic script", 'class A\nscript "x"', "own module"],
    ["a script with src", 'class A\nscript type=module src="./a.ts"', "own module"],
    [
      "two scripts",
      'class A\nscript type=module "a"\nscript type=module timing=server "b"',
      "a second script",
    ],
    ["a duplicate member", "class A\ndescription x\ndescription y", "description"],
  ])("refuses %s", (_name, text, message) => {
    expect(() => parseClass(text)).toThrow(message);
  });

  test("an error names the file it was in", () => {
    expect(() => parseClass("class A B", "src/A.class.jxn")).toThrow("src/A.class.jxn");
    try {
      parseClass("class A B", "src/A.class.jxn");
    } catch (error) {
      expect(error).toBeInstanceOf(JxnError);
    }
    // Not a JxnError: passed through as it was.
    expect(() => parseClass("class A")).not.toThrow();
  });

  test("read as any .jxn file, a broken class names its file only when given one", () => {
    expect(() => parseJxn("class A B", "src/A.class.jxn")).toThrow("src/A.class.jxn");
    try {
      parseJxn("class A B");
    } catch (error) {
      expect(error).toBeInstanceOf(JxnError);
      expect(String(error)).not.toContain(".class.jxn");
    }
  });
});

describe("writing a class file", () => {
  test("the canonical form", () => {
    const written = serializeClass(asClass(read(PAGER)));
    expect(
      written.startsWith(
        '/- kdl-version 2\n$schema "https://jxsuite.com/schema/class/v1"\nclass Pager\n\n',
      ),
    ).toBe(true);
    expect(written).toContain(
      'description "Pages a list"\nextends Object\nserver basePath="/_jx/pager" order=50\n\n$defs {',
    );
    expect(written).toContain("script type=module timing=server");
    expect(sorted(parseClass(written))).toEqual(sorted(read(PAGER)));
  });

  test("serializeJxn writes a descriptor as a class file", () => {
    const def = asClass(read(PAGER));
    expect(serializeJxn(def)).toBe(serializeClass(def));
  });

  test("a file it replaces keeps its comments", () => {
    const previous = `// The pager.\nclass Pager\n\n// Shown in Studio.\ndescription "old"\n`;
    const def = read(previous);
    def.description = "new";
    const written = serializeClass(asClass(def), previous);
    expect(written).toContain("// The pager.");
    expect(written).toContain("// Shown in Studio.");
    expect(written).toContain("description new");
  });

  test.each([
    ["not an object", [], "is an object"],
    ["no title", { $prototype: "Class" }, "/title"],
    [
      "children that are not one module",
      { children: [{ tagName: "div" }], title: "A" },
      "/children",
    ],
    [
      "two modules",
      {
        children: [
          { attributes: { type: "module" }, tagName: "script" },
          { attributes: { type: "module" }, tagName: "script" },
        ],
        title: "A",
      },
      "/children",
    ],
  ])("refuses %s", (_name, def, message) => {
    expect(() => serializeClass(asClass(def))).toThrow(message);
  });

  test("a lone module script outside a list is still the one module", () => {
    const written = serializeClass(
      asClass({ children: { attributes: { type: "module" }, tagName: "script" }, title: "A" }),
    );
    expect(written).toContain("script type=module");
  });
});

describe("the corpus", () => {
  const files = execFileSync("git", ["ls-files", "*.class.json"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => file !== "");

  test("there are class files to read", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  test.each(files)("%s reads back the same written as .class.jxn", (file) => {
    const json: unknown = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
    if (!isJsonObject(json)) {
      throw new TypeError(`${file} is not an object`);
    }
    const back = parseJxn(serializeJxn(asClass(json)));
    expect(sorted(back)).toEqual(sorted({ $prototype: "Class", ...json }));
  });
});

describe("a descriptor the notation cannot spell", () => {
  test("is refused rather than written", () => {
    const def = {
      $prototype: "Class",
      title: "A",
      $defs: { parameters: { n: { identifier: "n", default: 1e21 } } },
    };
    expect(() => serializeJxn(def)).toThrow(JxnError);
  });
});

describe("a key holding undefined in a class file", () => {
  test("is left out of the file", () => {
    const def = { title: "C", $prototype: "Class", description: undefined, $defs: {} };
    // SAFETY: the type forbids the `undefined` value this is about.
    const text = serializeClass(def as never);
    expect(text).not.toContain("description");
  });
});
