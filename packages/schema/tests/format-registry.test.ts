import { describe, expect, test } from "bun:test";
import { EXTENSION_CAPABILITIES, FormatEntry, buildFormatRegistry } from "../src/format-registry";
import type { FormatHostIO } from "../src/format-registry";
import type { JsonObject } from "../types";

describe("EXTENSION_CAPABILITIES", () => {
  test("includes the build-time emit role", () => {
    expect(EXTENSION_CAPABILITIES).toContain("emit");
  });
});

const MARKDOWN_CLASS = {
  $defs: {
    methods: {
      discover: { identifier: "discover", role: "discover", scope: "static" },
      load: { identifier: "load", role: "load", scope: "static" },
      parse: {
        identifier: "parse",
        role: "parse",
        scope: "static",
        timing: ["compiler", "server", "client"],
      },
      resolve: { identifier: "resolve", role: "method", scope: "instance" },
      serialize: {
        identifier: "serialize",
        role: "serialize",
        scope: "static",
        timing: ["compiler", "server", "client"],
      },
    },
  },
  $implementation: "./markdown.js",
  $prototype: "Class",
  $studio: { elements: { block: ["p", "h1"] }, modes: ["edit", "design"] },
  format: {
    documentKinds: ["page", "component", "content"],
    exportTarget: true,
    extensions: [".md"],
    mediaType: "text/markdown",
  },
  title: "Markdown",
};

const CSV_CLASS = {
  $defs: {
    methods: {
      load: { identifier: "load", role: "load", scope: "static" },
      parse: { identifier: "parse", role: "parse", scope: "static" },
    },
  },
  $implementation: "./csv.js",
  $prototype: "Class",
  format: { documentKinds: ["content"], extensions: [".csv"], remote: true },
  title: "Csv",
};

/** The namespace object `FormatHostIO.importModule` resolves to, taken from the contract itself. */
type ModuleNamespace = Awaited<ReturnType<FormatHostIO["importModule"]>>;

function makeIO(
  files: Readonly<Record<string, JsonObject>>,
  modules: Readonly<Record<string, ModuleNamespace>> = {},
): FormatHostIO {
  return {
    importModule: async (path) => {
      const namespace = modules[path];
      if (namespace === undefined) {
        throw new Error(`no module: ${path}`);
      }
      return namespace;
    },
    loadJson: async (path) => {
      const file = files[path];
      if (file === undefined) {
        throw new Error(`not found: ${path}`);
      }
      return file;
    },
    resolvePath: (base, ref) => new URL(ref, `file://${base}`).pathname,
  };
}

describe("buildFormatRegistry", () => {
  test("builds a registry from an explicit name-to-class map", async () => {
    const io = makeIO({ "/proj/Markdown.class.json": MARKDOWN_CLASS });
    const registry = await buildFormatRegistry(
      { Layout: "./layouts/main.json", Markdown: "./Markdown.class.json" },
      io,
      "/proj/project.json",
    );
    expect(registry.entries.length).toBe(1);
    expect(registry.byName("Markdown")).toBeInstanceOf(FormatEntry);
  });

  test("skips non-.class.json imports without loading them", async () => {
    const io = makeIO({});
    const registry = await buildFormatRegistry({ Layout: "./layouts/main.json" }, io, "/proj/x");
    expect(registry.entries.length).toBe(0);
  });

  test("skips class files without a format block", async () => {
    const io = makeIO({
      "/proj/Calculator.class.json": {
        $prototype: "Class",
        title: "Calculator",
      },
    });
    const registry = await buildFormatRegistry(
      { Calculator: "./Calculator.class.json" },
      io,
      "/proj/project.json",
    );
    expect(registry.entries.length).toBe(0);
  });

  test("skips unreadable imports silently", async () => {
    const io = makeIO({});
    const registry = await buildFormatRegistry(
      { Missing: "./Missing.class.json" },
      io,
      "/proj/project.json",
    );
    expect(registry.entries.length).toBe(0);
  });

  test("skips imports whose path resolution throws, keeping resolvable entries", async () => {
    const io = makeIO({ "/proj/Markdown.class.json": MARKDOWN_CLASS });
    io.resolvePath = (base, ref) => {
      if (ref.startsWith("@missing/")) {
        throw new Error(`Cannot find module '${ref}'`);
      }
      return new URL(ref, `file://${base}`).pathname;
    };
    const registry = await buildFormatRegistry(
      { Broken: "@missing/pkg/Broken.class.json", Markdown: "./Markdown.class.json" },
      io,
      "/proj/project.json",
    );
    expect(registry.entries.length).toBe(1);
    expect(registry.byName("Markdown")).toBeInstanceOf(FormatEntry);
  });

  test("throws on ambiguous (extension, capability) claims", async () => {
    const other = structuredClone(MARKDOWN_CLASS);
    other.title = "OtherMd";
    const io = makeIO({
      "/proj/Markdown.class.json": MARKDOWN_CLASS,
      "/proj/OtherMd.class.json": other,
    });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(
      buildFormatRegistry(
        { Markdown: "./Markdown.class.json", OtherMd: "./OtherMd.class.json" },
        io,
        "/proj/project.json",
      ),
    ).rejects.toThrow(/Format conflict/);
  });

  test("allows two classes claiming the same extension with disjoint capabilities", async () => {
    const parser = {
      $defs: { methods: { parse: { identifier: "parse", role: "parse" } } },
      $implementation: "./a.js",
      format: { extensions: [".md"] },
      title: "MdParse",
    };
    const loader = {
      $defs: { methods: { load: { identifier: "load", role: "load" } } },
      $implementation: "./b.js",
      format: { extensions: [".md"] },
      title: "MdLoad",
    };
    const io = makeIO({ "/p/A.class.json": parser, "/p/B.class.json": loader });
    const registry = await buildFormatRegistry(
      { A: "./A.class.json", B: "./B.class.json" },
      io,
      "/p/project.json",
    );
    expect(registry.byExtension(".md", "parse")?.name).toBe("A");
    expect(registry.byExtension(".md", "load")?.name).toBe("B");
  });
});

describe("FormatRegistry lookups", () => {
  async function registry() {
    const io = makeIO({
      "/p/Csv.class.json": CSV_CLASS,
      "/p/Markdown.class.json": MARKDOWN_CLASS,
    });
    return buildFormatRegistry(
      { Csv: "./Csv.class.json", Markdown: "./Markdown.class.json" },
      io,
      "/p/project.json",
    );
  }

  test("byExtension normalizes extension and is capability-qualified", async () => {
    const reg = await registry();
    expect(reg.byExtension("md")?.name).toBe("Markdown");
    expect(reg.byExtension(".MD")?.name).toBe("Markdown");
    expect(reg.byExtension(".csv", "load")?.name).toBe("Csv");
    expect(reg.byExtension(".csv", "serialize")).toBeUndefined();
    expect(reg.byExtension(".toml")).toBeUndefined();
  });

  test("withCapability filters by declared roles", async () => {
    const reg = await registry();
    expect(reg.withCapability("serialize").map((e) => e.name)).toEqual(["Markdown", "jxn"]);
    expect(reg.withCapability("load").map((e) => e.name)).toEqual(["Csv", "Markdown"]);
  });

  test("documentExtensions filters by kind and never includes .json", async () => {
    const reg = await registry();
    expect(reg.documentExtensions()).toEqual([".csv", ".md", ".jxn"]);
    expect(reg.documentExtensions("page")).toEqual([".md", ".jxn"]);
    expect(reg.documentExtensions("content")).toEqual([".csv", ".md"]);
  });

  test("has() reports claimed extensions", async () => {
    const reg = await registry();
    expect(reg.has(".md")).toBe(true);
    expect(reg.has("csv")).toBe(true);
    expect(reg.has(".yaml")).toBe(false);
  });

  test("exposes format metadata and studio hints", async () => {
    const reg = await registry();
    const md = reg.byName("Markdown")!;
    expect(md.exportTarget).toBe(true);
    expect(md.mediaType).toBe("text/markdown");
    expect(md.studio?.modes).toEqual(["edit", "design"]);
    const csv = reg.byName("Csv")!;
    expect(csv.remote).toBe(true);
    expect(csv.studio).toBeNull();
  });

  test("capability timing defaults to compiler+server", async () => {
    const reg = await registry();
    expect(reg.byName("Markdown")!.capabilities.parse?.timing).toEqual([
      "compiler",
      "server",
      "client",
    ]);
    expect(reg.byName("Csv")!.capabilities.parse?.timing).toEqual(["compiler", "server"]);
  });
});

describe("FormatEntry.call", () => {
  test("invokes the static capability method on the implementation export", async () => {
    const calls: unknown[][] = [];
    const io = makeIO(
      { "/p/Markdown.class.json": MARKDOWN_CLASS },
      {
        "/p/markdown.js": {
          Markdown: {
            parse: (...args: unknown[]) => {
              calls.push(args);
              return { tagName: "article" };
            },
          },
        },
      },
    );
    const reg = await buildFormatRegistry({ Markdown: "./Markdown.class.json" }, io, "/p/x");
    const result = await reg.byName("Markdown")!.call("parse", "# hi", { base: "/p" });
    expect(result).toEqual({ tagName: "article" });
    expect(calls[0]).toEqual(["# hi", { base: "/p" }]);
  });

  test("throws a clear error for undeclared capabilities", async () => {
    const io = makeIO({ "/p/Csv.class.json": CSV_CLASS });
    const reg = await buildFormatRegistry({ Csv: "./Csv.class.json" }, io, "/p/x");
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(reg.byName("Csv")!.call("serialize", {})).rejects.toThrow(
      /does not declare a "serialize" capability/,
    );
  });

  test("throws when the implementation lacks the static method", async () => {
    const io = makeIO({ "/p/Csv.class.json": CSV_CLASS }, { "/p/csv.js": { Csv: {} } });
    const reg = await buildFormatRegistry({ Csv: "./Csv.class.json" }, io, "/p/x");
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(reg.byName("Csv")!.call("parse", "a,b")).rejects.toThrow(
      /no static "parse" method/,
    );
  });

  test("finds the class under its title on the default export, else takes the default export", async () => {
    const parse = (source: string) => ({ tagName: `x-${source}` });
    const io = makeIO(
      { "/p/Markdown.class.json": MARKDOWN_CLASS, "/q/Markdown.class.json": MARKDOWN_CLASS },
      {
        "/p/markdown.js": { default: { Markdown: { parse } } },
        "/q/markdown.js": { default: { parse } },
      },
    );
    const titled = await buildFormatRegistry({ Markdown: "./Markdown.class.json" }, io, "/p/x");
    const bare = await buildFormatRegistry({ Markdown: "./Markdown.class.json" }, io, "/q/x");
    const fromTitled = await titled.byName("Markdown")!.call("parse", "titled");
    const fromBare = await bare.byName("Markdown")!.call("parse", "bare");
    expect([fromTitled, fromBare]).toEqual([{ tagName: "x-titled" }, { tagName: "x-bare" }]);
  });

  test("calls the method with its export as `this`", async () => {
    const Markdown = {
      tagName: "x-bound",
      parse(this: { tagName: string }) {
        return { tagName: this.tagName };
      },
    };
    const io = makeIO(
      { "/p/Markdown.class.json": MARKDOWN_CLASS },
      { "/p/markdown.js": { Markdown } },
    );
    const reg = await buildFormatRegistry({ Markdown: "./Markdown.class.json" }, io, "/p/x");
    const result = await reg.byName("Markdown")!.call("parse", "");
    expect(result).toEqual({ tagName: "x-bound" });
  });
});

describe("FormatEntry.implementationExport", () => {
  test("is nullish when the module exports nothing under the class title", async () => {
    const io = makeIO({ "/p/Csv.class.json": CSV_CLASS }, { "/p/csv.js": { Other: {} } });
    const reg = await buildFormatRegistry({ Csv: "./Csv.class.json" }, io, "/p/x");
    const exported = await reg.byName("Csv")!.implementationExport();
    expect(exported).toBeUndefined();
  });
});

describe("FormatEntry.parseDocument", () => {
  test("parses a page source through the format's parse capability", async () => {
    const calls: unknown[][] = [];
    const io = makeIO(
      { "/p/Markdown.class.json": MARKDOWN_CLASS },
      {
        "/p/markdown.js": {
          Markdown: {
            parse: (...args: unknown[]) => {
              calls.push(args);
              return { tagName: "my-page" };
            },
          },
        },
      },
    );
    const reg = await buildFormatRegistry({ Markdown: "./Markdown.class.json" }, io, "/p/x");
    const doc = await reg.byName("Markdown")!.parseDocument("# hi", { path: "pages/index.md" });
    expect(doc).toEqual({ tagName: "my-page" });
    expect(calls).toEqual([["# hi", { path: "pages/index.md" }]]);
  });
});

describe("FormatRegistry.mediaTypeFor", () => {
  const noteClass = (name: string, extensions: string[], mediaType?: string, role = "load") => ({
    $defs: { methods: { [role]: { identifier: role, role, scope: "static" } } },
    $implementation: "./x.js",
    $prototype: "Class",
    format: mediaType === undefined ? { extensions } : { extensions, mediaType },
    title: name,
  });

  async function build(classes: Record<string, JsonObject>) {
    const files: Record<string, JsonObject> = {};
    const imports: Record<string, string> = {};
    for (const [name, def] of Object.entries(classes)) {
      files[`/p/${name}.class.json`] = def;
      imports[name] = `./${name}.class.json`;
    }
    return buildFormatRegistry(imports, makeIO(files), "/p/project.json");
  }

  test("answers a claimed extension with the served form of its declared type", async () => {
    const reg = await build({ Markdown: MARKDOWN_CLASS });
    expect(reg.mediaTypeFor(".md")).toBe("text/markdown; charset=utf-8");
  });

  test("normalises the extension", async () => {
    const reg = await build({ Markdown: MARKDOWN_CLASS });
    expect(reg.mediaTypeFor("MD")).toBe("text/markdown; charset=utf-8");
    expect(reg.mediaTypeFor("md")).toBe("text/markdown; charset=utf-8");
  });

  test("null for an extension no class declares a type for", async () => {
    const reg = await build({ Csv: CSV_CLASS, Markdown: MARKDOWN_CLASS });
    expect(reg.mediaTypeFor(".csv")).toBeNull();
    expect(reg.mediaTypeFor(".zzz")).toBeNull();
  });

  test("a class that declares no type defers to one that does", async () => {
    const reg = await build({
      A: noteClass("A", [".md"], undefined, "load"),
      B: noteClass("B", [".md"], "text/markdown", "parse"),
    });
    expect(reg.mediaTypeFor(".md")).toBe("text/markdown; charset=utf-8");
  });

  test("never answers .json", async () => {
    const reg = await build({ J: noteClass("J", [".json"], "application/json") });
    expect(reg.mediaTypeFor(".json")).toBeNull();
  });

  test("throws when two classes on one extension declare different media types", async () => {
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(
      build({
        A: noteClass("A", [".md"], "text/markdown", "load"),
        B: noteClass("B", [".md"], "text/x-other", "parse"),
      }),
    ).rejects.toThrow(
      'Format conflict: "A" and "B" both claim ".md" with different media types ("text/markdown; charset=utf-8" and "text/x-other; charset=utf-8")',
    );
  });

  test("the same type spelled differently is not a conflict", async () => {
    await build({
      A: noteClass("A", [".md"], "text/markdown", "load"),
      B: noteClass("B", [".md"], "Text/Markdown", "parse"),
    });
    await build({
      A: noteClass("A", [".md"], "text/markdown; variant=GFM", "load"),
      B: noteClass("B", [".md"], "text/markdown; charset=UTF-8; variant=GFM", "parse"),
    });
  });

  test("a different parameter value or name is a conflict", async () => {
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(
      build({
        A: noteClass("A", [".md"], "text/markdown; variant=GFM", "load"),
        B: noteClass("B", [".md"], "text/markdown; variant=Original", "parse"),
      }),
    ).rejects.toThrow("different media types");
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(
      build({
        A: noteClass("A", [".md"], "text/markdown; variant=GFM", "load"),
        B: noteClass("B", [".md"], "text/markdown; other=GFM", "parse"),
      }),
    ).rejects.toThrow("different media types");
    // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
    await expect(
      build({
        A: noteClass("A", [".md"], "text/markdown; variant=GFM", "load"),
        B: noteClass("B", [".md"], "text/markdown", "parse"),
      }),
    ).rejects.toThrow("different media types");
  });
});
