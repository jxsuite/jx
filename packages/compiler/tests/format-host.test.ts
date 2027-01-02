import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  anyNowInstalled,
  buildExtensionsPayload,
  handlerOf,
  stateActionOf,
  buildInstalledExtensionRegistry,
  buildProjectExtensionRegistry,
  createNodeFormatIO,
  implementationCandidates,
  implementationFile,
  importImplementation,
  missingExtensionsNotice,
  probeExtension,
  refusingLookupsDuring,
  resolveFromProject,
  unknownFormatError,
} from "../src/site/format-host";
import { installWorkspaceExtension } from "@jxsuite/test-support/install-extension";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JsonObject } from "@jxsuite/schema/types";

describe("unknownFormatError", () => {
  test("names the extensions-based fix", () => {
    const error = unknownFormatError("/site/pages/page.toml", ".toml");
    expect(error.message).toContain('No format class registered for ".toml"');
    expect(error.message).toContain('project.json "extensions"');
  });
});

describe("importImplementation", () => {
  test("falls back from a .js path to its .ts sibling", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jx-import-impl-"));
    try {
      writeFileSync(join(dir, "mod.ts"), "export const hello = 42;\n");
      // Pass the .js path: the first candidate fails, the .ts sibling resolves.
      const mod = await importImplementation(join(dir, "mod.js"));
      expect(mod).toHaveProperty("hello", 42);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("falls back from a src/ .js path to the built module in dist/", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jx-import-impl-"));
    try {
      mkdirSync(join(dir, "dist"));
      writeFileSync(join(dir, "dist", "mod.js"), "export const hello = 7;\n");
      const mod = await importImplementation(join(dir, "src", "mod.js"));
      expect(mod).toHaveProperty("hello", 7);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  /*
   * A descriptor that names its TypeScript source (`"$implementation": "./feed.ts"`) used to make
   * Node look for dist/feed.ts and fail with "Cannot find module", although the build wrote
   * dist/feed.js.
   */
  test("falls back from a src/ .ts path to the built .js module in dist/", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jx-import-impl-"));
    try {
      mkdirSync(join(dir, "dist"));
      writeFileSync(join(dir, "dist", "mod.js"), "export const hello = 9;\n");
      const mod = await importImplementation(join(dir, "src", "mod.ts"));
      expect(mod).toHaveProperty("hello", 9);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("a .ts path outside src/ is not guessed at as a .js file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jx-import-impl-"));
    try {
      writeFileSync(join(dir, "mod.js"), "export const hello = 1;\n");
      // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
      await expect(importImplementation(join(dir, "mod.ts"))).rejects.toThrow();
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("throws the last error when no candidate resolves", async () => {
    // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
    await expect(importImplementation("/no/such/src/missing.js")).rejects.toThrow();
  });
});

describe("implementationFile", () => {
  test("names the candidates in the order an import tries them", () => {
    expect(implementationCandidates("/pkg/src/mod.ts")).toEqual([
      "/pkg/src/mod.ts",
      "/pkg/dist/mod.ts",
      "/pkg/dist/mod.js",
    ]);
    expect(implementationCandidates("/pkg/lib/mod.js")).toEqual([
      "/pkg/lib/mod.js",
      "/pkg/lib/mod.ts",
    ]);
  });

  test("takes the first candidate that exists: literal, its .ts sibling, then dist", () => {
    const dir = mkdtempSync(join(tmpdir(), "jx-import-impl-"));
    try {
      mkdirSync(join(dir, "src"));
      mkdirSync(join(dir, "dist"));
      const literal = join(dir, "src", "mod.js");
      writeFileSync(join(dir, "dist", "mod.js"), "export const built = 1;\n");
      // Only the built module exists: a published package, which ships no `src/`.
      expect(implementationFile(literal)).toBe(join(dir, "dist", "mod.js"));
      // The source beside the literal path wins over a built copy that may be stale.
      writeFileSync(join(dir, "src", "mod.ts"), "export const source = 1;\n");
      expect(implementationFile(literal)).toBe(join(dir, "src", "mod.ts"));
      writeFileSync(literal, "export const literal = 1;\n");
      expect(implementationFile(literal)).toBe(literal);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("throws naming the path when none exists", () => {
    expect(() => implementationFile("/no/such/src/missing.js")).toThrow(
      "no module at /no/such/src/missing.js (tried /no/such/src/missing.js, " +
        "/no/such/src/missing.ts, /no/such/dist/missing.js)",
    );
  });
});

describe("createNodeFormatIO", () => {
  test("resolvePath resolves a bare specifier from the project's own node_modules", () => {
    const root = mkdtempSync(join(tmpdir(), "jx-format-host-"));
    try {
      installWorkspaceExtension(root, "@jxsuite/parser");
      const io = createNodeFormatIO(root);
      const resolved = io.resolvePath(
        join(root, "project.json"),
        "@jxsuite/parser/Markdown.class.jxn",
      );
      expect(resolved.endsWith("Markdown.class.jxn")).toBe(true);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("resolvePath never falls back to the host, first-party packages included", () => {
    // The compiler's own graph resolves @jxsuite/parser; a project without it must not.
    const root = mkdtempSync(join(tmpdir(), "jx-format-host-nohost-"));
    try {
      const io = createNodeFormatIO(root);
      expect(() =>
        io.resolvePath(join(root, "project.json"), "@jxsuite/parser/Markdown.class.jxn"),
      ).toThrow();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("loadJson refuses an extension class with a repeated key, naming the class", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-format-host-json-"));
    try {
      const path = join(root, "Thing.class.json");
      writeFileSync(path, '{"tagName":"x-a","tagName":"x-b"}');
      // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
      await expect(createNodeFormatIO(root).loadJson(path)).rejects.toThrow(
        /Thing\.class\.json.*duplicate key "tagName"/,
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("loadJson reads names in their composed form", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-format-host-nfc-"));
    try {
      const path = join(root, "Thing.class.json");
      writeFileSync(path, String.raw`{"e\u0301":1}`);
      expect(await createNodeFormatIO(root).loadJson(path)).toEqual({ "\u00E9": 1 });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("loadClass reads a class file in either spelling", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-format-host-class-"));
    try {
      const io = createNodeFormatIO(root);
      const jxn = join(root, "Thing.class.jxn");
      writeFileSync(jxn, 'class Thing\ndescription "In KDL"\n');
      const json = join(root, "Other.class.json");
      writeFileSync(json, '{"$prototype":"Class","title":"Other"}');
      expect(await io.loadClass?.(jxn)).toEqual({
        $prototype: "Class",
        description: "In KDL",
        title: "Thing",
      });
      expect(await io.loadClass?.(json)).toEqual({ $prototype: "Class", title: "Other" });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("loadClass refuses a class file that does not read to an object, naming it", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-format-host-class-"));
    try {
      const path = join(root, "List.class.json");
      writeFileSync(path, "[1]");
      const io = createNodeFormatIO(root);
      // oxlint-disable-next-line typescript/await-thenable -- Bun types `.rejects.toThrow` as void, but it resolves a Promise at runtime; the await is required.
      await expect(io.loadClass?.(path)).rejects.toThrow("List.class.json: expected a JSON object");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("importModule imports a class's own module by its specifier", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-format-host-own-"));
    try {
      writeFileSync(join(root, "package.json"), '{"name":"own","type":"module"}');
      const path = join(root, "Thing.class.jxn");
      writeFileSync(
        path,
        'class Thing\nscript type=module timing=server "export class Thing { static answer = 42; }"\n',
      );
      const mod = await createNodeFormatIO(root).importModule(`jx-script:${path}#server`);
      expect(mod).toHaveProperty("Thing.answer", 42);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("resolvePath returns an OS-absolute ref unchanged", () => {
    const root = mkdtempSync(join(tmpdir(), "jx-format-host-abs-"));
    try {
      const io = createNodeFormatIO(root);
      const absPath = join(root, "somewhere", "Thing.class.json");
      const resolved = io.resolvePath(join(root, "project.json"), absPath);
      expect(resolved).toBe(absPath);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("buildProjectExtensionRegistry", () => {
  test("builds the registry from the project's installed extension", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-ext-reg-"));
    try {
      installWorkspaceExtension(root, "@jxsuite/parser");
      const registry = await buildProjectExtensionRegistry(root, {
        extensions: ["@jxsuite/parser"],
      });
      expect(registry.formats.byExtension(".md")?.name).toBe("Markdown");
      expect(registry.formats.byExtension(".csv")?.name).toBe("Csv");
      expect(registry.byProjectKey("content")?.name).toBe("Content");
      expect(registry.byPathsDiscriminator("contentType")?.name).toBe("Content");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("an empty extensions list yields an empty registry", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-ext-empty-"));
    try {
      const registry = await buildProjectExtensionRegistry(root, {});
      expect(registry.extensions).toHaveLength(0);
      expect(registry.formats.entries).toHaveLength(0);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("a first-party extension the project has not installed is an error, not a host answer", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-ext-uninstalled-"));
    try {
      // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
      await expect(
        buildProjectExtensionRegistry(root, { extensions: ["@jxsuite/parser"] }),
      ).rejects.toThrow('Extension "@jxsuite/parser" is not resolvable');
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("an unresolvable extension is an explicit error, not a silent skip", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-ext-broken-"));
    try {
      // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
      await expect(
        buildProjectExtensionRegistry(root, { extensions: ["@jxsuite/does-not-exist"] }),
      ).rejects.toThrow("is not resolvable");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("buildExtensionsPayload", () => {
  test("pairs each project contribution with its fragment entry schema (parser)", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-ext-payload-"));
    try {
      installWorkspaceExtension(root, "@jxsuite/parser");
      const registry = await buildProjectExtensionRegistry(root, {
        extensions: ["@jxsuite/parser"],
      });
      const payload = buildExtensionsPayload(registry);
      expect(payload).toHaveLength(1);
      const [parser] = payload;
      expect(parser!.specifier).toBe("@jxsuite/parser");
      expect(parser!.name).toBe("@jxsuite/parser");
      expect(parser!.title).toBe("Content & Markdown");
      // Additive classes list: every manifest class with its resolved descriptor path.
      const collection = parser!.classes.find((cls) => cls.name === "ContentCollection");
      expect(collection?.path.endsWith("ContentCollection.class.jxn")).toBe(true);
      expect(parser!.classes.length).toBeGreaterThanOrEqual(6);
      expect(parser!.contributions).toHaveLength(1);
      const [content] = parser!.contributions;
      expect(content!.className).toBe("Content");
      expect(content!.project).toMatchObject({ key: "content", title: "Content Types" });
      expect(content!.studio).toMatchObject({ settings: { layout: "map", order: 50 } });
      // The entry schema is properties.content of the shipped project fragment.
      const { entrySchema } = content!;
      expect(entrySchema).toMatchObject({ type: "object" });
      const additional = isJsonObject(entrySchema) ? entrySchema.additionalProperties : null;
      const properties = isJsonObject(additional) ? additional.properties : null;
      expect(isJsonObject(properties) ? Object.keys(properties) : null).toEqual([
        // Studio draws a type's options in this order: the four every type has, then the vault options.
        "$elements",
        "format",
        "schema",
        "source",
        "exclude",
        "where",
        "hold",
        "idField",
        "route",
        "indexRoute",
        "links",
        "alerts",
        "store",
      ]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("degrades to a null entrySchema for unreadable or key-less fragments", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-ext-payload-degrade-"));
    try {
      mkdirSync(join(root, "local-ext"), { recursive: true });
      writeFileSync(
        join(root, "local-ext", "jx-extension.json"),
        JSON.stringify({
          classes: { Guestbook: "./Guestbook.class.json" },
          name: "local-guestbook",
          schemas: { project: "./missing.fragment.schema.json" },
        }),
        "utf8",
      );
      writeFileSync(
        join(root, "local-ext", "Guestbook.class.json"),
        JSON.stringify({
          project: { key: "guestbook" },
          title: "Guestbook",
        }),
        "utf8",
      );
      const registry = await buildProjectExtensionRegistry(root, { extensions: ["./local-ext"] });
      const payload = buildExtensionsPayload(registry);
      expect(payload).toHaveLength(1);
      expect(payload[0]!.title).toBeUndefined();
      expect(payload[0]!.contributions).toEqual([
        {
          className: "Guestbook",
          entrySchema: null,
          project: { key: "guestbook" },
          studio: null,
        },
      ]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("a section whose entries name a provider lists the enabled ones, whoever ships them", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-ext-payload-providers-"));
    try {
      installWorkspaceExtension(root, "@jxsuite/storage", "@jxsuite/storage-s3");
      const alone = await buildProjectExtensionRegistry(root, {
        extensions: ["@jxsuite/storage"],
      });
      expect(buildExtensionsPayload(alone)[0]!.contributions[0]).not.toHaveProperty("providers");
      const registry = await buildProjectExtensionRegistry(root, {
        extensions: ["@jxsuite/storage", "@jxsuite/storage-s3"],
      });
      const [storage] = buildExtensionsPayload(registry);
      expect(storage!.contributions[0]!.providers).toEqual([
        {
          entrySchema: expect.objectContaining({
            required: ["bucket", "accessKeyIdEnv", "secretAccessKeyEnv"],
          }),
          label: "S3",
          provider: "s3",
          testable: true,
          ui: expect.objectContaining({
            accessKeyIdEnv: { control: "secret", label: "Access key ID" },
          }),
        },
      ]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("flags plain state classes and forwards their stateDefaults hint", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-ext-payload-state-"));
    try {
      installWorkspaceExtension(root, "@jxsuite/connector");
      const registry = await buildProjectExtensionRegistry(root, {
        extensions: ["@jxsuite/connector"],
      });
      const [connector] = buildExtensionsPayload(registry);
      const byName = new Map(connector!.classes.map((cls) => [cls.name, cls]));

      // Plain $prototype targets: state + the descriptor's stateDefaults (specs §10).
      expect(byName.get("TableQuery")).toMatchObject({
        state: true,
        stateDefaults: { timing: "client" },
      });
      // Admission-block classes are not state prototypes.
      expect(byName.get("Data")!.state).toBeUndefined();
      expect(byName.get("Sqlite")!.state).toBeUndefined();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("a stateAction hint is read only when it posts under /_jx/ with a label", () => {
    expect(stateActionOf({ label: "Go", post: "https://example.com/" })).toBeUndefined();
    expect(stateActionOf({ post: "/_jx/email/send" })).toBeUndefined();
    expect(stateActionOf("Go")).toBeUndefined();
    expect(stateActionOf({ icon: 3, label: "Go", post: "/_jx/email/send" })).toEqual({
      label: "Go",
      post: "/_jx/email/send",
    });
  });

  test("a handler hint is read only with both an event and a label", () => {
    expect(handlerOf({ event: "submit" })).toBeUndefined();
    expect(handlerOf({ event: "submit", label: "Send email…" })).toEqual({
      event: "submit",
      label: "Send email…",
    });
  });

  test("forwards a class's stateAction hint", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-ext-payload-action-"));
    try {
      // A made-up extension: core names no real one (specs/extensions.md §2).
      const pkg = join(root, "node_modules", "pigeon");
      mkdirSync(join(pkg, "src"), { recursive: true });
      const json = (path: string, value: JsonObject) =>
        writeFileSync(join(pkg, path), JSON.stringify(value));
      json("package.json", { jx: "./jx-extension.json", name: "pigeon", type: "module" });
      json("jx-extension.json", {
        classes: { Coop: "./src/Coop.class.json", Note: "./src/Note.class.json" },
        description: "Carries notes",
        name: "pigeon",
        title: "Pigeon",
      });
      json("src/Coop.class.json", { title: "Coop" });
      json("src/Note.class.json", {
        $studio: {
          handler: { event: "submit", label: "Send a note…" },
          stateAction: { icon: "bird", label: "Send test", post: "/_jx/pigeon/send" },
        },
        title: "Note",
      });
      const registry = await buildProjectExtensionRegistry(root, { extensions: ["pigeon"] });
      const [pigeon] = buildExtensionsPayload(registry);
      const byName = new Map(pigeon!.classes.map((cls) => [cls.name, cls]));

      expect(byName.get("Note")!.stateAction).toEqual({
        icon: "bird",
        label: "Send test",
        post: "/_jx/pigeon/send",
      });
      expect(byName.get("Coop")!.stateAction).toBeUndefined();
      expect(byName.get("Note")!.handler).toEqual({ event: "submit", label: "Send a note…" });
      expect(byName.get("Coop")!.handler).toBeUndefined();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("classes without a project block contribute nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-ext-payload-formats-"));
    try {
      installWorkspaceExtension(root, "@jxsuite/parser");
      const registry = await buildProjectExtensionRegistry(root, {
        extensions: ["@jxsuite/parser"],
      });
      const [parser] = buildExtensionsPayload(registry);
      const names = parser!.contributions.map((c) => c.className);
      expect(names).not.toContain("Markdown");
      expect(names).not.toContain("Csv");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("probeExtension", () => {
  /**
   * A throwaway project with a hand-built node_modules entry. `exports` is written verbatim so a
   * test can omit the manifest subpath and prove the probe follows the exports map rather than the
   * package directory.
   */
  function fixture(pkg: { name: string; exports?: Record<string, string> } | null): string {
    const root = mkdtempSync(join(tmpdir(), "jx-probe-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "site" }));
    if (pkg) {
      const dir = join(root, "node_modules", ...pkg.name.split("/"));
      mkdirSync(dir, { recursive: true });
      const manifest: JsonObject = { name: pkg.name, version: "1.0.0" };
      if (pkg.exports) {
        manifest.exports = pkg.exports;
      }
      writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
      writeFileSync(join(dir, "jx-extension.json"), JSON.stringify({ name: pkg.name }));
    }
    return root;
  }

  test("reports a package installed in the project", () => {
    const root = fixture({
      exports: { "./jx-extension.json": "./jx-extension.json" },
      name: "@acme/jx-toml",
    });
    try {
      const found = probeExtension(root, "@acme/jx-toml");
      expect(found.project).toBe(true);
      expect(found.manifestPath?.endsWith("jx-extension.json")).toBe(true);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("a package the host resolves but the project has not installed is not installed", () => {
    const root = fixture(null);
    try {
      // @jxsuite/parser is a workspace package, so the compiler's own graph resolves it. The
      // Project's answer is the only one asked.
      expect(probeExtension(root, "@jxsuite/parser")).toEqual({ project: false });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("answers with the project's manifest, not the workspace one", () => {
    const root = fixture({
      exports: { "./jx-extension.json": "./jx-extension.json" },
      name: "@jxsuite/parser",
    });
    try {
      const found = probeExtension(root, "@jxsuite/parser");
      expect(found.project).toBe(true);
      expect(found.manifestPath?.startsWith(root)).toBe(true);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("a package whose exports map omits the manifest does not resolve", () => {
    // Present in node_modules, and its exports map has no "./jx-extension.json" entry. The registry
    // Would throw on this package, so the probe must not report it as available.
    const root = fixture({ exports: { ".": "./index.js" }, name: "@acme/jx-half" });
    try {
      const found = probeExtension(root, "@acme/jx-half");
      expect(found.project).toBe(false);
      expect(found.manifestPath).toBeUndefined();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("an unknown package does not resolve", () => {
    const root = fixture(null);
    try {
      expect(probeExtension(root, "@acme/nope")).toEqual({ project: false });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("buildInstalledExtensionRegistry", () => {
  test("skips an enabled package the project has not installed, and names it", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-installed-reg-"));
    try {
      installWorkspaceExtension(root, "@jxsuite/connector");
      mkdirSync(join(root, "local-ext"), { recursive: true });
      writeFileSync(
        join(root, "local-ext", "jx-extension.json"),
        JSON.stringify({ classes: {}, name: "local-ext" }),
      );
      const { missing, registry } = await buildInstalledExtensionRegistry(root, {
        extensions: ["@jxsuite/parser", "@jxsuite/connector", "./local-ext"],
      });
      expect(missing).toEqual(["@jxsuite/parser"]);
      // A local extension is never skipped: no install produces it.
      expect(registry.extensions.map((e) => e.specifier)).toEqual([
        "@jxsuite/connector",
        "./local-ext",
      ]);
      expect(registry.formats.byExtension(".md")).toBeUndefined();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("no config is an empty registry with nothing missing", async () => {
    const root = mkdtempSync(join(tmpdir(), "jx-installed-reg-empty-"));
    try {
      const { missing, registry } = await buildInstalledExtensionRegistry(root);
      expect(missing).toEqual([]);
      expect(registry.extensions).toHaveLength(0);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("anyNowInstalled", () => {
  test("answers whether a previously missing package resolves now", () => {
    const root = mkdtempSync(join(tmpdir(), "jx-now-installed-"));
    try {
      expect(anyNowInstalled(root, [])).toBe(false);
      installWorkspaceExtension(root, "@jxsuite/feed");
      expect(anyNowInstalled(root, ["@acme/nope", "@jxsuite/feed"])).toBe(true);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("missingExtensionsNotice", () => {
  test("is one sentence naming each package and the fix", () => {
    expect(missingExtensionsNotice(["@jxsuite/parser"])).toBe(
      'project.json enables "@jxsuite/parser", which this project has not installed, so it is ' +
        "not loaded. Install the project's dependencies.",
    );
    const two = missingExtensionsNotice(["a", "b"]);
    expect(two).toContain('"a", "b"');
    expect(two).toContain("they are not loaded");
  });
});

describe("an extension installed after the first look", () => {
  test("resolves without restarting the process", () => {
    const root = mkdtempSync(join(tmpdir(), "jx-late-install-"));
    try {
      writeFileSync(join(root, "package.json"), "{}");
      expect(probeExtension(root, "@late/ext").project).toBeFalse();

      const pkg = join(root, "node_modules", "@late", "ext");
      mkdirSync(pkg, { recursive: true });
      writeFileSync(
        join(pkg, "package.json"),
        JSON.stringify({ exports: { "./jx-extension.json": "./jx-extension.json" } }),
      );
      writeFileSync(join(pkg, "jx-extension.json"), "{}");

      expect(probeExtension(root, "@late/ext").project).toBeTrue();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("specifiers that need no install", () => {
  test("an absolute path and the project's own name still resolve", () => {
    const root = mkdtempSync(join(tmpdir(), "jx-self-resolve-"));
    try {
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ exports: { "./thing.json": "./thing.json" }, name: "my-site" }),
      );
      const file = join(root, "thing.json");
      writeFileSync(file, "{}");

      expect(resolveFromProject(root, file)).toBe(realpathSync(file));
      expect(resolveFromProject(root, "my-site/thing.json")).toBe(realpathSync(file));
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

/** A project with `@late/<name>` half installed: its `package.json` and none of the files. */
function halfInstalled(name: string, manifest: string) {
  const root = mkdtempSync(join(tmpdir(), "jx-mid-install-"));
  writeFileSync(join(root, "package.json"), "{}");
  const pkg = join(root, "node_modules", "@late", name);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), manifest);
  return { pkg, root };
}

const MANIFEST_EXPORT = JSON.stringify({
  exports: { "./jx-extension.json": "./jx-extension.json" },
});

describe("a lookup while an install is writing", () => {
  test.each([
    ["the manifest is not there yet", MANIFEST_EXPORT],
    ["package.json is half written", '{"exports":'],
    ["the package exports no manifest", '{"exports":{"./other.json":"./other.json"}}'],
    ["the package has no exports map", "{}"],
    ["the package exports one file only", '{"exports":"./index.js"}'],
    ["package.json has only its opening brace", "{"],
  ])("does not outlive the install when %s", (_case, early) => {
    const { pkg, root } = halfInstalled("ext", early);
    try {
      expect(probeExtension(root, "@late/ext").project).toBeFalse();

      writeFileSync(join(pkg, "package.json"), MANIFEST_EXPORT);
      writeFileSync(join(pkg, "jx-extension.json"), "{}");

      expect(probeExtension(root, "@late/ext").project).toBeTrue();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("a directory being installed into answers for nothing until the install settles", async () => {
    const { pkg, root } = halfInstalled("held", MANIFEST_EXPORT);
    try {
      writeFileSync(join(pkg, "jx-extension.json"), "{}");
      const install = refusingLookupsDuring(root, async () => {
        expect(probeExtension(root, "@late/held").project).toBeFalse();
        throw new Error("install failed");
      });

      await expect(install).rejects.toThrow("install failed");
      expect(probeExtension(root, "@late/held").project).toBeTrue();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

/** A project with `@late/ext` whole, at `root` or in a directory under it. */
function installed(manifest: string, ...under: string[]) {
  const root = mkdtempSync(join(tmpdir(), "jx-held-"));
  const project = join(root, ...under);
  const pkg = join(project, "node_modules", "@late", "ext");
  mkdirSync(join(pkg, "lib"), { recursive: true });
  writeFileSync(join(project, "package.json"), "{}");
  writeFileSync(join(pkg, "package.json"), manifest);
  for (const file of ["jx-extension.json", "lib/data.json"]) {
    writeFileSync(join(pkg, file), "{}");
  }
  return { pkg, project, root };
}

describe("a package.json that repeats a key", () => {
  test("is still installed, as the resolver reads it", () => {
    const { project, root } = installed(
      '{"name":"@late/ext","name":"@late/ext","exports":{"./jx-extension.json":"./jx-extension.json"}}',
    );
    try {
      expect(probeExtension(project, "@late/ext").project).toBeTrue();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("a package with no exports map", () => {
  test.each(["lib/data.json", "lib/format.js"])(
    "does not keep a failure for %s asked before it is written",
    (file) => {
      const { pkg, root } = halfInstalled("bare", "{}");
      try {
        expect(probeExtension(root, `@late/bare`).project).toBeFalse();
        expect(() => resolveFromProject(root, `@late/bare/${file}`)).toThrow();

        mkdirSync(join(pkg, "lib"), { recursive: true });
        writeFileSync(join(pkg, file), "{}");

        expect(resolveFromProject(root, `@late/bare/${file}`)).toEndWith(file.split("/").pop()!);
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    },
  );
});

describe("what an install holds", () => {
  test("a node_modules nested under the directory being installed into", async () => {
    const { project, root } = installed(MANIFEST_EXPORT, "sites", "a");
    try {
      await refusingLookupsDuring(root, async () => {
        expect(probeExtension(project, "@late/ext").project).toBeFalse();
      });
      expect(probeExtension(project, "@late/ext").project).toBeTrue();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("until the last of two installs into one directory settles", async () => {
    const { project, root } = installed(MANIFEST_EXPORT);
    try {
      const first = Promise.withResolvers<null>();
      const second = Promise.withResolvers<null>();
      const one = refusingLookupsDuring(root, () => first.promise);
      const two = refusingLookupsDuring(`${root}/`, () => second.promise);

      first.resolve(null);
      await one;
      expect(probeExtension(project, "@late/ext").project).toBeFalse();

      second.resolve(null);
      await two;
      expect(probeExtension(project, "@late/ext").project).toBeTrue();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("a package.json the resolver accepts", () => {
  test.each([
    ["exports is null", '{"exports":null}', "jx-extension.json"],
    ["it opens with a byte order mark", `\uFEFF${MANIFEST_EXPORT}`, "jx-extension.json"],
    ["string exports are asked for it", '{"exports":"./index.js"}', "package.json"],
    ["object exports leave it out", MANIFEST_EXPORT, "package.json"],
    ["a folder is exported", '{"exports":{"./lib/":"./lib/"}}', "lib/data.json"],
  ])("is not refused when %s", (_case, manifest, subpath) => {
    const { pkg, project, root } = installed(manifest);
    try {
      expect(resolveFromProject(project, `@late/ext/${subpath}`)).toBe(
        realpathSync(join(pkg, subpath)),
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("a path the installed extension has moved (specs/extensions.md §4.1)", () => {
  /** A project with one installed extension whose manifest is `manifest`; the message of asking. */
  function messageFor(manifest: string, specifier = "@acme/maps/Map.class.json"): string {
    const root = mkdtempSync(join(tmpdir(), "jx-moved-"));
    try {
      const dir = join(root, "node_modules", "@acme", "maps");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(root, "package.json"), "{}");
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          exports: { "./jx-extension.json": "./jx-extension.json" },
          name: "@acme/maps",
        }),
      );
      writeFileSync(join(dir, "jx-extension.json"), manifest);
      resolveFromProject(root, specifier);
      return "resolved";
    } catch (error) {
      return error instanceof Error ? error.message : "not an Error";
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  }

  test("the error names the new path and the command that repairs the project", () => {
    const moved = { "./Map.class.json": "./Map.class.jxn" };
    const message = messageFor(JSON.stringify({ classes: {}, moved, name: "@acme/maps" }));
    expect(message).toContain('@acme/maps moved it to "@acme/maps/Map.class.jxn"');
    expect(message).toContain('Run "jx migrate"');
  });

  test("a manifest that says nothing about the path adds nothing", () => {
    for (const manifest of [
      JSON.stringify({ name: "@acme/maps" }),
      JSON.stringify({ moved: { "./Other.json": "./Other.jxn" }, name: "@acme/maps" }),
      "{ not json",
    ]) {
      expect(messageFor(manifest)).toMatch(/^Cannot find module "[^"]+" from "[^"]+"$/u);
    }
  });
});
