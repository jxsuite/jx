/**
 * Content-loader tests — the parser's extension-model content loader (src/content-loader.ts).
 *
 * Dispatch and error branches use real FormatEntry/FormatRegistry instances backed by in-memory
 * fake implementations (no parser code involved); the Content capability tests build a real
 * ExtensionRegistry from a fixture manifest pointing at the package's own class descriptors, so
 * markdown content loads through the actual Markdown class exactly as a host would drive it.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { isNonNullObject, isString } from "@jxsuite/schema/guards";
import type { ContentFieldValue, JsonValue, ProjectConfig } from "@jxsuite/schema/types";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildExtensionRegistry } from "@jxsuite/schema/extension-registry";
import type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import { FormatEntry, FormatRegistry } from "@jxsuite/schema/format-registry";
import type { FormatBlock, FormatHostIO } from "@jxsuite/schema/format-registry";
import {
  Content,
  contentAssetMounts,
  getContentTypeElements,
  loadContentConfig,
  loadContentSection,
  localesForExpansion,
  localeSource,
  resolveContentTypeRefs,
} from "../src/content-loader.ts";
import type {
  ContentLoaderEntry,
  ContentSection,
  ProjectDataContext,
} from "../src/content-loader.ts";
import type { ContentNodes } from "../src/inert.ts";
import type { ContentTypeDef } from "../src/types.ts";
import { readClass } from "./class-file";

const TMP = mkdtempSync(join(tmpdir(), "jx-parser-content-loader-"));

beforeAll(() => {
  // JSON fixtures
  mkdirSync(resolve(TMP, "content/things"), { recursive: true });
  writeFileSync(
    resolve(TMP, "content/things/one.json"),
    JSON.stringify({ id: "one", name: "One" }),
  );
  mkdirSync(resolve(TMP, "content/array"), { recursive: true });
  writeFileSync(
    resolve(TMP, "content/array/list.json"),
    JSON.stringify([{ id: "two", name: "Two" }, { name: "anon" }]),
  );
  writeFileSync(resolve(TMP, "content/plain.json"), JSON.stringify({ name: "no-id" }));
  writeFileSync(resolve(TMP, "content/single.fake"), "raw fake body");

  // Markdown + authors fixtures for the extension-registry-driven Content tests
  mkdirSync(resolve(TMP, "content/posts"), { recursive: true });
  writeFileSync(
    resolve(TMP, "content/posts/hello.md"),
    "---\ntitle: Hello\nauthor: jane\nreviewers:\n  - jane\n  - ghost\n---\n\n# Hello World\n",
  );
  mkdirSync(resolve(TMP, "content/authors"), { recursive: true });
  writeFileSync(
    resolve(TMP, "content/authors/jane.json"),
    JSON.stringify({ id: "jane", name: "Jane" }),
  );

  // Nested markdown tree for path-based id derivation
  mkdirSync(resolve(TMP, "content/tree/guides/nested"), { recursive: true });
  writeFileSync(resolve(TMP, "content/tree/root.md"), "---\ntitle: Root\n---\n\nRoot.\n");
  writeFileSync(resolve(TMP, "content/tree/guides/deep.md"), "---\ntitle: Deep\n---\n\nDeep.\n");
  writeFileSync(
    resolve(TMP, "content/tree/guides/nested/index.md"),
    "---\ntitle: Nested\n---\n\nNested.\n",
  );

  // Extension fixture: a manifest naming the package's real class descriptors
  mkdirSync(resolve(TMP, "ext"), { recursive: true });
  writeFileSync(
    resolve(TMP, "ext/jx-extension.json"),
    JSON.stringify({
      classes: {
        Content: resolve(import.meta.dir, "../src/Content.class.jxn"),
        Csv: resolve(import.meta.dir, "../src/Csv.class.jxn"),
        Markdown: resolve(import.meta.dir, "../src/Markdown.class.jxn"),
      },
      name: "parser-fixture",
    }),
  );
});

afterAll(() => {
  rmSync(TMP, { force: true, recursive: true });
});

const origWarn = console.warn;
afterEach(() => {
  console.warn = origWarn;
});

function captureWarnings(): string[] {
  const warnings: string[] = [];
  console.warn = (msg: string) => warnings.push(msg);
  return warnings;
}

/** The entries a loaded section holds for `name`, failing the test when the type is absent. */
function entriesOf(data: Map<string, ContentLoaderEntry[]>, name: string): ContentLoaderEntry[] {
  const entries = data.get(name);
  if (entries === undefined) {
    throw new Error(`no content type "${name}" was loaded`);
  }
  return entries;
}

/** Whether a field holds an entry a relationship ref resolved, rather than the raw id. */
function isResolvedEntry(value: ContentFieldValue | undefined): value is ContentLoaderEntry {
  return (
    isNonNullObject(value) &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    isString(value.id) &&
    isNonNullObject(value.data)
  );
}

/** The entry a relationship field resolved to, failing the test when it still holds the id. */
function resolvedEntry(value: ContentFieldValue | undefined): ContentLoaderEntry {
  if (!isResolvedEntry(value)) {
    throw new Error(`expected a resolved entry, got ${JSON.stringify(value)}`);
  }
  return value;
}

/** A to-many field's list, failing the test when it is not an array. */
function listOf(value: ContentFieldValue | undefined): ContentFieldValue[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`expected a list, got ${JSON.stringify(value)}`);
  }
  return value;
}

/** The `src` of every img in a rendered tree, walking element children (not nested lists). */
function imageSrcsIn(nodes: ContentNodes): string[] {
  const srcs: string[] = [];
  for (const node of nodes) {
    // A string, a nested list or a `null` hole has no img of its own here.
    if (isString(node) || Array.isArray(node) || !isNonNullObject(node)) {
      continue;
    }
    const src = node.attributes?.src;
    if (node.tagName === "img" && isString(src)) {
      srcs.push(src);
    }
    if (Array.isArray(node.children)) {
      srcs.push(...imageSrcsIn(node.children));
    }
  }
  return srcs;
}

/** The `src` of every img in an entry's rendered children. */
const imageSrcs = (entry: ContentLoaderEntry): string[] => imageSrcsIn(entry.$children ?? []);

// ─── Fake format machinery ───────────────────────────────────────────────────

/**
 * The option bag either fake capability receives: `discover` gets `baseDir` (and `exclude`), `load`
 * the rest. Only the members a test reads back are declared.
 */
interface FakeCallOptions {
  baseDir?: string;
  exclude?: readonly string[];
  directiveOptions?: { allowedNames?: string[] };
  sourceRoot?: string;
}

/** One recorded capability call: which method, and the arguments the loader passed it. */
interface FakeCall {
  method: "discover" | "load";
  args: [source: string, options: FakeCallOptions | undefined];
}

interface FakeImplOptions {
  remote?: boolean;
  withDiscover?: boolean;
  documentKinds?: FormatBlock["documentKinds"];
  discoverResult?: string[];
  loadImpl?: (source: string, options?: FakeCallOptions) => ContentLoaderEntry[];
}

/** Build a real FormatEntry backed by an in-memory implementation class. */
function makeFakeEntry(name: string, opts: FakeImplOptions = {}) {
  const calls: FakeCall[] = [];
  const Impl = {
    discover: (source: string, options?: FakeCallOptions) => {
      calls.push({ args: [source, options], method: "discover" });
      return opts.discoverResult ?? [];
    },
    load: (source: string, options?: FakeCallOptions) => {
      calls.push({ args: [source, options], method: "load" });
      if (opts.loadImpl) {
        return opts.loadImpl(source, options);
      }
      return [{ body: null, data: { name: "fake" }, id: "fake-entry" }];
    },
  };
  const io: FormatHostIO = {
    importModule: () => Promise.resolve({ [name]: Impl }),
    loadJson: () => Promise.reject(new Error("not used")),
    resolvePath: (_base, ref) => ref,
  };
  const load = { identifier: "load", role: "load" };
  const methods = opts.withDiscover
    ? { discover: { identifier: "discover", role: "discover" }, load }
    : { load };
  const format: FormatBlock = { extensions: [".fake"] };
  if (opts.remote) {
    format.remote = true;
  }
  if (opts.documentKinds) {
    format.documentKinds = opts.documentKinds;
  }
  const classDef = {
    $defs: { methods },
    $implementation: "./fake.js",
    format,
    title: name,
  };
  const entry = new FormatEntry(name, "/virtual/fake.class.json", classDef, io);
  return { calls, entry };
}

function makeRegistry(...entries: FormatEntry[]) {
  return new FormatRegistry(entries);
}

// ─── Real extension registry fixture ─────────────────────────────────────────

/** Node-backed FormatHostIO: real fs + dynamic import, with a .js → .ts source fallback. */
function makeNodeIO(): FormatHostIO {
  return {
    importModule: async (path) => {
      try {
        return await import(pathToFileURL(path).href);
      } catch {
        const tsPath = `${path.slice(0, -3)}.ts`;
        return await import(pathToFileURL(tsPath).href);
      }
    },
    loadClass: (path) => Promise.resolve(readClass(path)),
    loadJson: (path) => {
      const parsed: JsonValue = JSON.parse(readFileSync(path, "utf8"));
      return Promise.resolve(parsed);
    },
    resolvePath: (base, ref) => (isAbsolute(ref) ? ref : resolve(dirname(base), ref)),
  };
}

async function buildFixtureRegistry(): Promise<ExtensionRegistry> {
  return await buildExtensionRegistry(["./ext"], makeNodeIO(), resolve(TMP, "project.json"));
}

// ─── loadContentConfig ───────────────────────────────────────────────────────

describe("loadContentConfig", () => {
  it("resolves contentDir under the project root", () => {
    const result = loadContentConfig(TMP);
    expect(result.contentDir).toBe(resolve(TMP, "content"));
    expect(result.config.content).toEqual({});
  });

  it("passes through the content section from the project config", () => {
    const result = loadContentConfig(TMP, {
      content: { posts: { source: "./content/posts/" } },
    });
    expect(result.config.content.posts).toEqual({ source: "./content/posts/" });
  });
});

// ─── loadContentSection — dispatch and error branches ────────────────────────

describe("loadContentSection", () => {
  it("returns an empty map for an empty section", async () => {
    const result = await loadContentSection({}, TMP, makeRegistry());
    expect(result.size).toBe(0);
  });

  it("returns empty entries for a content type without a source", async () => {
    const section: ContentSection = { empty: {} };
    const result = await loadContentSection(section, TMP, makeRegistry());
    expect(result.get("empty")).toEqual([]);
  });

  it("throws when format names a class missing from the registry", async () => {
    const section = { posts: { format: "Bogus", source: "./content/posts/" } };
    const promise = loadContentSection(section, TMP, makeRegistry());
    // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
    await expect(promise).rejects.toThrow(/format "Bogus" is not a registered format class/);
  });

  it("throws for a remote source without an explicit format", async () => {
    const section = { feed: { source: "https://example.com/feed.csv" } };
    const promise = loadContentSection(section, TMP, makeRegistry());
    // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
    await expect(promise).rejects.toThrow(/remote sources require an explicit "format"/);
  });

  it("throws for a remote source whose format is not remote-capable", async () => {
    const { entry } = makeFakeEntry("LocalOnly");
    const section = { feed: { format: "LocalOnly", source: "https://example.com/feed.fake" } };
    const promise = loadContentSection(section, TMP, makeRegistry(entry));
    // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
    await expect(promise).rejects.toThrow(/does not support remote sources/);
  });

  it("loads remote entries through a remote-capable format", async () => {
    const { calls, entry } = makeFakeEntry("RemoteFake", {
      loadImpl: () => [
        { body: null, data: { name: "Remote A" }, id: "a" },
        { body: null, data: { name: "Remote B" }, id: "b" },
      ],
      remote: true,
    });
    const section = {
      feed: {
        format: "RemoteFake",
        schema: { properties: { name: { type: "string" } }, required: ["name"] },
        source: "https://example.com/feed.fake",
      },
    };
    const result = await loadContentSection(section, TMP, makeRegistry(entry));
    const feed = entriesOf(result, "feed");
    expect(feed.map((e) => e.id)).toEqual(["a", "b"]);
    expect(calls[0]?.method).toBe("load");
    expect(calls[0]?.args[0]).toBe("https://example.com/feed.fake");
  });

  it("fails the section when a remote load fails, keeping the cause", async () => {
    const cause = new Error("connection refused");
    const { entry } = makeFakeEntry("RemoteFake", {
      loadImpl: () => {
        throw cause;
      },
      remote: true,
    });
    const section = { feed: { format: "RemoteFake", source: "https://example.com/feed.fake" } };
    // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
    await expect(loadContentSection(section, TMP, makeRegistry(entry))).rejects.toMatchObject({
      cause,
      message: expect.stringContaining("connection refused"),
    });
  });

  it("throws unknown-format error for an unregistered extension", async () => {
    const section = { data: { source: "./content/data.xyz" } };
    const promise = loadContentSection(section, TMP, makeRegistry());
    // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
    await expect(promise).rejects.toThrow(/No format class registered for "\.xyz"/);
  });

  it("reads each file of a folder source by its extension when no format is named", async () => {
    mkdirSync(resolve(TMP, "content/mixed/sub"), { recursive: true });
    writeFileSync(resolve(TMP, "content/mixed/a.json"), JSON.stringify({ name: "A" }));
    writeFileSync(resolve(TMP, "content/mixed/sub/b.fake"), "raw fake body");
    writeFileSync(resolve(TMP, "content/mixed/photo.png"), "png-bytes");
    const { calls, entry } = makeFakeEntry("FakeFmt", { documentKinds: ["content"] });
    const section = { mixed: { source: "./content/mixed/" } };
    const result = await loadContentSection(section, TMP, makeRegistry(entry));
    expect(entriesOf(result, "mixed").map((e) => e.id)).toEqual(["a", "fake-entry"]);
    expect(calls.map((c) => c.args[0])).toEqual([
      resolve(TMP, "content/mixed/sub/b.fake").split("\\").join("/"),
    ]);
  });

  it("refuses a folder source with no format that is not a folder", async () => {
    writeFileSync(resolve(TMP, "content/bare"), "a file with no extension");
    for (const source of ["./content/nope/", "./content/bare"]) {
      const promise = loadContentSection({ docs: { source } }, TMP, makeRegistry());
      // oxlint-disable-next-line typescript/await-thenable -- bun:test async matcher returns a Promise; type-aware engine misresolves its return type
      await expect(promise).rejects.toThrow(/Content type "docs": source ".*" is not a folder/);
    }
  });

  it("warns, and keeps the other languages, when a locale has no folder yet", async () => {
    mkdirSync(resolve(TMP, "content/untranslated/en"), { recursive: true });
    writeFileSync(resolve(TMP, "content/untranslated/en/hi.json"), JSON.stringify({ name: "Hi" }));
    const section = { posts: { source: "./content/untranslated/{locale}/" } };
    const config = { i18n: { defaultLocale: "en", locales: ["en", "fr"] } };
    const warnings = captureWarnings();
    const result = await loadContentSection(section, TMP, makeRegistry(), config);
    expect(entriesOf(result, "posts").map((e) => [e.id, e._meta?.locale])).toEqual([["hi", "en"]]);
    expect(warnings.join("\n")).toContain('source "./content/untranslated/fr/" is not a folder');
  });

  it("uses the discover capability to enumerate entry files", async () => {
    const { calls, entry } = makeFakeEntry("FakeFmt", {
      discoverResult: ["/virtual/a.fake", "/virtual/b.fake"],
      loadImpl: (source) => [{ body: null, data: { src: source }, id: source }],
      withDiscover: true,
    });
    const section = { docs: { format: "FakeFmt", source: "./content/docs/" } };
    const result = await loadContentSection(section, TMP, makeRegistry(entry));
    const docs = entriesOf(result, "docs");
    expect(docs.map((e) => e.id)).toEqual(["/virtual/a.fake", "/virtual/b.fake"]);
    expect(calls[0]?.method).toBe("discover");
    expect(calls[0]?.args[1]).toEqual({ baseDir: TMP });
  });

  it("falls back to the resolved source when the format lacks discover", async () => {
    const { calls, entry } = makeFakeEntry("FakeFmt", {
      loadImpl: (source) => [{ body: null, data: { src: source }, id: "solo" }],
    });
    const section = { docs: { format: "FakeFmt", source: "./content/single.fake" } };
    const result = await loadContentSection(section, TMP, makeRegistry(entry));
    const docs = entriesOf(result, "docs");
    expect(docs).toHaveLength(1);
    expect(calls[0]?.method).toBe("load");
    expect(String(calls[0]?.args[0])).toContain("content/single.fake");
  });

  it("derives the format from the source extension when none is named", async () => {
    const { entry } = makeFakeEntry("FakeFmt", {
      loadImpl: () => [{ body: null, data: {}, id: "by-ext" }],
    });
    const section = { docs: { source: "./content/single.fake" } };
    const result = await loadContentSection(section, TMP, makeRegistry(entry));
    expect(entriesOf(result, "docs")[0]?.id).toBe("by-ext");
  });

  it("validates registry-loaded entries against the schema", async () => {
    const warnings = captureWarnings();
    const { entry } = makeFakeEntry("FakeFmt", {
      loadImpl: () => [
        { body: null, data: { arr: "x", count: "ten", flag: "y", name: 5, skip: null }, id: "bad" },
      ],
    });
    const section = {
      docs: {
        format: "FakeFmt",
        schema: {
          properties: {
            arr: { type: "array" },
            count: { type: "number" },
            flag: { type: "boolean" },
            name: { type: "string" },
            skip: { type: "string" },
          },
          required: ["title"],
        },
        source: "./content/single.fake",
      },
    };
    await loadContentSection(section, TMP, makeRegistry(entry));
    expect(warnings.some((w) => w.includes('missing required field "title"'))).toBe(true);
    expect(warnings.some((w) => w.includes("expected string, got number"))).toBe(true);
    expect(warnings.some((w) => w.includes("expected number, got string"))).toBe(true);
    expect(warnings.some((w) => w.includes("expected boolean, got string"))).toBe(true);
    expect(warnings.some((w) => w.includes("expected array, got string"))).toBe(true);
    expect(warnings.some((w) => w.includes('field "skip"'))).toBe(false);
  });

  it("reports a relationship value that is not an entry id", async () => {
    const warnings = captureWarnings();
    const { entry } = makeFakeEntry("FakeFmt", {
      loadImpl: () => [
        { body: null, data: { author: 5, editor: "", reviewers: 5, tags: ["a", 7] }, id: "post" },
      ],
    });
    const section = {
      docs: {
        format: "FakeFmt",
        schema: {
          properties: {
            author: { $ref: "#/content/authors" },
            editor: { $ref: "#/content/authors" },
            reviewers: { items: { $ref: "#/content/authors" } },
            tags: { items: { $ref: "#/content/tags" }, type: "array" },
          },
        },
        source: "./content/single.fake",
      },
    };
    await loadContentSection(section, TMP, makeRegistry(entry));
    expect(warnings.filter((w) => w.startsWith("Content validation"))).toEqual([
      'Content validation: "docs/post" field "author" expected an entry id string, got number',
      'Content validation: "docs/post" field "editor" expected an entry id string, got an empty string',
      'Content validation: "docs/post" field "reviewers" expected array, got number',
      'Content validation: "docs/post" field "tags" element 1 expected an entry id string, got number',
    ]);
  });

  it("loads native JSON entries via the explicit json format name", async () => {
    const section = { things: { format: "json", source: "./content/things/" } };
    const result = await loadContentSection(section, TMP, makeRegistry());
    const things = entriesOf(result, "things");
    expect(things).toHaveLength(1);
    expect(things[0]?.id).toBe("one");
    expect(things[0]?.data.name).toBe("One");
  });

  it("loads JSON array files with per-item ids and index fallbacks", async () => {
    const section = {
      rows: {
        format: "json",
        schema: { properties: { name: { type: "string" } } },
        source: "./content/array/",
      },
    };
    const result = await loadContentSection(section, TMP, makeRegistry());
    const rows = entriesOf(result, "rows");
    expect(rows.map((e) => e.id)).toEqual(["two", "list-1"]);
  });

  it("derives JSON from a .json source extension and falls back to the filename id", async () => {
    const section = { plain: { source: "./content/plain.json" } };
    const result = await loadContentSection(section, TMP, makeRegistry());
    const plain = entriesOf(result, "plain");
    expect(plain).toHaveLength(1);
    expect(plain[0]?.id).toBe("plain");
    expect(plain[0]?.data.name).toBe("no-id");
  });

  it("returns no entries for a missing JSON directory", async () => {
    const section = { ghosts: { format: "json", source: "./content/ghosts/" } };
    const result = await loadContentSection(section, TMP, makeRegistry());
    expect(result.get("ghosts")).toEqual([]);
  });

  it("returns no entries for a missing single JSON file", async () => {
    const section = { ghost: { format: "json", source: "./content/nope.json" } };
    const result = await loadContentSection(section, TMP, makeRegistry());
    expect(result.get("ghost")).toEqual([]);
  });

  it("passes $elements-derived allowedNames in directive options", async () => {
    const { calls, entry } = makeFakeEntry("FakeFmt", {
      loadImpl: () => [{ body: null, data: {}, id: "x" }],
    });
    // `$elements` is project.json data, where nothing stops an entry being a number.
    const authoredElements: JsonValue[] = ["my-widget", { $ref: "./card.json" }, 42];
    const section: ContentSection = {
      docs: {
        /* SAFETY: deliberately unsound: ContentTypeDef admits only names and refs, and the 42 is
           here to pin that deriving `allowedNames` drops an entry that is neither instead of
           passing it on to the directive options. */
        $elements: authoredElements as NonNullable<ContentTypeDef["$elements"]>,
        format: "FakeFmt",
        source: "./content/single.fake",
      },
    };
    await loadContentSection(section, TMP, makeRegistry(entry));
    expect(calls[0]?.args[1]?.directiveOptions?.allowedNames).toEqual(["my-widget", "./card.json"]);
  });

  it("passes sourceRoot to load for directory sources but not single files", async () => {
    const { calls, entry } = makeFakeEntry("FakeFmt", {
      discoverResult: [resolve(TMP, "content/single.fake")],
      loadImpl: () => [{ body: null, data: {}, id: "x" }],
      withDiscover: true,
    });
    const section = { docs: { format: "FakeFmt", source: "./content/" } };
    await loadContentSection(section, TMP, makeRegistry(entry));
    const dirLoad = calls.find((c) => c.method === "load");
    expect(dirLoad?.args[1]?.sourceRoot).toBe(resolve(TMP, "content"));

    calls.length = 0;
    const single = { one: { format: "FakeFmt", source: "./content/single.fake" } };
    await loadContentSection(single, TMP, makeRegistry(entry));
    const singleLoad = calls.find((c) => c.method === "load");
    expect(singleLoad?.args[1]?.sourceRoot).toBeUndefined();
  });
});

// ─── getContentTypeElements ──────────────────────────────────────────────────

describe("getContentTypeElements", () => {
  it("returns undefined when the content type is not defined", () => {
    expect(getContentTypeElements(TMP, "missing", { content: {} })).toBeUndefined();
  });

  it("returns the $elements list for a defined content type", () => {
    const config = {
      content: { posts: { $elements: ["a-card"], source: "./content/posts/" } },
    };
    expect(getContentTypeElements(TMP, "posts", config)).toEqual(["a-card"]);
  });
});

// ─── resolveContentTypeRefs ──────────────────────────────────────────────────

describe("resolveContentTypeRefs", () => {
  it("skips content types without schema properties or entries", () => {
    const contentTypes = new Map<string, ContentLoaderEntry[]>([
      ["present", [{ body: null, data: { a: 1 }, id: "p" }]],
    ]);
    // No schema → skip; schema but no loaded entries → skip; non-#/content ref → skip
    resolveContentTypeRefs(contentTypes, {
      absent: {
        schema: { properties: { x: { $ref: "#/content/present" } } },
        source: "./a/",
      },
      noschema: { source: "./b/" },
      present: {
        schema: { properties: { a: { $ref: "#/$defs/Other" } } },
        source: "./c/",
      },
    });
    expect(contentTypes.get("present")?.[0]?.data.a).toBe(1);
  });

  it("warns on dangling relationship ids and unknown target types", () => {
    const warnings = captureWarnings();
    const contentTypes = new Map<string, ContentLoaderEntry[]>([
      [
        "posts",
        [{ body: null, data: { author: "ghost-author", reviewers: ["jane", "nobody"] }, id: "p1" }],
      ],
      ["authors", [{ body: null, data: { name: "Jane" }, id: "jane" }]],
    ]);
    resolveContentTypeRefs(contentTypes, {
      posts: {
        schema: {
          properties: {
            author: { $ref: "#/content/authors" },
            category: { $ref: "#/content/categories" },
            reviewers: { items: { $ref: "#/content/authors" }, type: "array" },
          },
        },
        source: "./posts/",
      },
    });
    expect(
      warnings.some((w) => w.includes('references missing "authors" entry "ghost-author"')),
    ).toBe(true);
    expect(warnings.some((w) => w.includes('references missing "authors" entry "nobody"'))).toBe(
      true,
    );
    expect(warnings.some((w) => w.includes('references unknown content type "categories"'))).toBe(
      true,
    );
    // Resolvable id still resolves; dangling ids stay untouched
    const reviewers = listOf(contentTypes.get("posts")?.[0]?.data.reviewers);
    expect(resolvedEntry(reviewers[0]).id).toBe("jane");
    expect(reviewers[1]).toBe("nobody");
  });

  it("does not resolve legacy #/contentTypes/ pointers", () => {
    const contentTypes = new Map<string, ContentLoaderEntry[]>([
      ["posts", [{ body: null, data: { author: "jane" }, id: "p1" }]],
      ["authors", [{ body: null, data: { name: "Jane" }, id: "jane" }]],
    ]);
    resolveContentTypeRefs(contentTypes, {
      posts: {
        schema: { properties: { author: { $ref: "#/contentTypes/authors" } } },
        source: "./posts/",
      },
    });
    expect(contentTypes.get("posts")?.[0]?.data.author).toBe("jane");
  });

  it("warns once per field on a pointer outside the content section, with or without entries", () => {
    const messages = captureWarnings();
    {
      const contentTypes = new Map<string, ContentLoaderEntry[]>([
        ["posts", [{ body: null, data: { owner: "u1", readers: ["u1"] }, id: "p1" }]],
      ]);
      resolveContentTypeRefs(contentTypes, {
        legacy: {
          schema: { properties: { author: { $ref: "#/contentTypes/authors" } } },
          source: "./legacy/",
        },
        notes: {
          schema: { properties: { owner: { $ref: "#/data/users" } } },
          source: "./notes/",
        },
        posts: {
          schema: {
            properties: {
              owner: { $ref: "#/data/users" },
              readers: { items: { $ref: "#/data/tags" }, type: "array" },
            },
          },
          source: "./posts/",
        },
      });
      expect(messages).toHaveLength(4);
      expect(messages.every((m) => m.includes("not a content type"))).toBe(true);
      expect(
        messages.some((m) => m.includes('"posts" field "owner" references "#/data/users"')),
      ).toBe(true);
      expect(messages.some((m) => m.includes('field "readers" references "#/data/tags"'))).toBe(
        true,
      );
      expect(messages.some((m) => m.includes('"notes" field "owner"'))).toBe(true);
      expect(messages.some((m) => m.includes("#/contentTypes/authors"))).toBe(true);
      expect(contentTypes.get("posts")?.[0]?.data).toEqual({ owner: "u1", readers: ["u1"] });
    }
  });

  it("leaves unresolved ids and non-string values untouched", () => {
    const contentTypes = new Map<string, ContentLoaderEntry[]>([
      [
        "posts",
        [
          { body: null, data: { author: "ghost" }, id: "p1" },
          { body: null, data: { author: 7 }, id: "p2" },
        ],
      ],
      ["authors", [{ body: null, data: { name: "Jane" }, id: "jane" }]],
    ]);
    resolveContentTypeRefs(contentTypes, {
      posts: {
        schema: { properties: { author: { $ref: "#/content/authors" } } },
        source: "./posts/",
      },
    });
    expect(contentTypes.get("posts")?.[0]?.data.author).toBe("ghost");
    expect(contentTypes.get("posts")?.[1]?.data.author).toBe(7);
  });

  it("does not report an empty string as a missing entry", () => {
    const warnings = captureWarnings();
    const contentTypes = new Map<string, ContentLoaderEntry[]>([
      ["posts", [{ body: null, data: { author: "", tags: ["", "jane"] }, id: "p1" }]],
      ["authors", [{ body: null, data: { name: "Jane" }, id: "jane" }]],
    ]);
    resolveContentTypeRefs(contentTypes, {
      posts: {
        schema: {
          properties: {
            author: { $ref: "#/content/authors" },
            tags: { items: { $ref: "#/content/authors" }, type: "array" },
          },
        },
        source: "./posts/",
      },
    });
    expect(contentTypes.get("posts")?.[0]?.data.author).toBe("");
    expect(warnings).toEqual([]);
  });

  it("skips refs to content types that are not loaded", () => {
    const contentTypes = new Map<string, ContentLoaderEntry[]>([
      ["posts", [{ body: null, data: { author: "jane" }, id: "p1" }]],
    ]);
    resolveContentTypeRefs(contentTypes, {
      posts: {
        schema: { properties: { author: { $ref: "#/content/missing" } } },
        source: "./posts/",
      },
    });
    expect(contentTypes.get("posts")?.[0]?.data.author).toBe("jane");
  });

  it("resolves a to-one string id into the referenced entry", () => {
    const contentTypes = new Map<string, ContentLoaderEntry[]>([
      ["posts", [{ body: null, data: { author: "jane" }, id: "p1" }]],
      ["authors", [{ body: null, data: { name: "Jane" }, id: "jane" }]],
    ]);
    resolveContentTypeRefs(contentTypes, {
      posts: {
        schema: { properties: { author: { $ref: "#/content/authors" } } },
        source: "./posts/",
      },
    });
    const author = resolvedEntry(contentTypes.get("posts")?.[0]?.data.author);
    expect(author.id).toBe("jane");
    expect(author.data.name).toBe("Jane");
  });

  it("resolves to-many id arrays through items.$ref, keeping unresolved elements", () => {
    const contentTypes = new Map<string, ContentLoaderEntry[]>([
      [
        "posts",
        [
          { body: null, data: { tags: ["alpha", "ghost", 7] }, id: "p1" },
          { body: null, data: { tags: "not-an-array" }, id: "p2" },
        ],
      ],
      ["tags", [{ body: null, data: { label: "Alpha" }, id: "alpha" }]],
    ]);
    resolveContentTypeRefs(contentTypes, {
      posts: {
        schema: {
          properties: { tags: { items: { $ref: "#/content/tags" }, type: "array" } },
        },
        source: "./posts/",
      },
    });
    const tags = listOf(contentTypes.get("posts")?.[0]?.data.tags);
    expect(resolvedEntry(tags[0]).data.label).toBe("Alpha");
    expect(tags[1]).toBe("ghost");
    expect(tags[2]).toBe(7);
    expect(contentTypes.get("posts")?.[1]?.data.tags).toBe("not-an-array");
  });
});

// ─── Content.projectData (real extension registry) ───────────────────────────

describe("Content.projectData", () => {
  it("loads the section through the real Markdown class and resolves relationships", async () => {
    const registry = await buildFixtureRegistry();
    const section: ContentSection = {
      authors: { format: "json", source: "./content/authors/" },
      posts: {
        format: "Markdown",
        schema: {
          properties: {
            author: { $ref: "#/content/authors" },
            reviewers: { items: { $ref: "#/content/authors" }, type: "array" },
            title: { type: "string" },
          },
          required: ["title"],
          type: "object",
        },
        source: "./content/posts/",
      },
    };
    const data = await Content.projectData(section, { projectConfig: {}, registry, root: TMP });

    expect([...data.keys()].toSorted()).toEqual(["authors", "posts"]);
    const posts = entriesOf(data, "posts");
    expect(posts).toHaveLength(1);
    const post = posts[0]!;
    expect(post.id).toBe("hello");
    expect(post.data.title).toBe("Hello");
    expect(post.body).toContain("# Hello World");

    // To-one and to-many relationship refs resolved via #/content/ pointers
    const author = resolvedEntry(post.data.author);
    expect(author.id).toBe("jane");
    expect(author.data.name).toBe("Jane");
    const reviewers = listOf(post.data.reviewers);
    expect(resolvedEntry(reviewers[0]).id).toBe("jane");
    expect(reviewers[1]).toBe("ghost");
  });

  it("loads a Markdown folder that names no format", async () => {
    const registry = await buildFixtureRegistry();
    const section: ContentSection = { tree: { source: "./content/tree/" } };
    const data = await Content.projectData(section, { projectConfig: {}, registry, root: TMP });
    const ids = entriesOf(data, "tree")
      .map((e) => e.id)
      .toSorted();
    expect(ids).toEqual(["guides/deep", "guides/nested", "root"]);
  });

  it("derives path-based ids for markdown files in subdirectories of the source", async () => {
    const registry = await buildFixtureRegistry();
    const section: ContentSection = { tree: { format: "Markdown", source: "./content/tree/" } };
    const data = await Content.projectData(section, { projectConfig: {}, registry, root: TMP });
    const ids = entriesOf(data, "tree")
      .map((e) => e.id)
      .toSorted();
    expect(ids).toEqual(["guides/deep", "guides/nested", "root"]);
  });

  it("returns an empty map for a nullish section value", async () => {
    const registry = await buildFixtureRegistry();
    const data = await Content.projectData(undefined, { registry, root: TMP });
    expect(data.size).toBe(0);
  });

  it("dispatches through the Content.class.jxn descriptor in the registry", async () => {
    const registry = await buildFixtureRegistry();
    const entry = registry.byProjectKey("content");
    expect(entry?.name).toBe("Content");
    expect(entry?.project?.referenceable).toBe(true);
    expect(entry?.capabilities.projectData?.identifier).toBe("projectData");
    expect(entry?.capabilities.projectData?.timing).toEqual(["compiler", "server"]);
    expect(entry?.capabilities.resolvePaths?.discriminator).toBe("contentType");
    expect(registry.byPathsDiscriminator("contentType")?.name).toBe("Content");

    const section = { things: { format: "json", source: "./content/things/" } };
    const data = await entry?.call("projectData", section, {
      projectConfig: {},
      registry,
      root: TMP,
    });
    // Content's section data is its collection map: content type name → loaded entries.
    const things = data instanceof Map ? data.get("things") : undefined;
    expect(things?.[0]?.id).toBe("one");
  });
});

// ─── Content.resolvePaths ────────────────────────────────────────────────────

describe("Content.resolvePaths", () => {
  const data = new Map<string, ContentLoaderEntry[]>([
    [
      "posts",
      [
        { body: null, data: { title: "Hello" }, id: "hello" },
        { body: null, data: {}, id: "world" },
      ],
    ],
    ["blank", [{ body: null, data: {}, id: "" }]],
    ["none", []],
  ]);

  it("defaults to param slug and field id", async () => {
    const paths = await Content.resolvePaths({ contentType: "posts" }, { data, root: TMP });
    expect(paths).toEqual([{ slug: "hello" }, { slug: "world" }]);
  });

  /*
   * The route's own timestamp travelling with its parameters. Without it a collection route is
   * dated by the `[slug]` template that rendered it, so every post in an archive claims to have
   * been edited the moment the template was — see site-architecture.md §8.4.1.
   */
  it("carries the entry's own _meta alongside the route parameter", async () => {
    const dated = new Map<string, ContentLoaderEntry[]>([
      [
        "posts",
        [
          { _meta: { mtime: "2024-03-04T05:06:07Z" }, body: null, data: {}, id: "dated" },
          { body: null, data: {}, id: "undated" },
        ],
      ],
    ]);
    const paths = await Content.resolvePaths({ contentType: "posts" }, { data: dated, root: TMP });
    expect(paths).toEqual([
      { _meta: { mtime: "2024-03-04T05:06:07Z" }, slug: "dated" },
      { slug: "undated" },
    ]);
  });

  it("honors a custom param and field, falling back to the entry id", async () => {
    const paths = await Content.resolvePaths(
      { contentType: "posts", field: "title", param: "name" },
      { data, root: TMP },
    );
    expect(paths).toEqual([{ name: "Hello" }, { name: "world" }]);
  });

  it("filters out entries producing falsy param values", async () => {
    const warnings = captureWarnings();
    const paths = await Content.resolvePaths({ contentType: "blank" }, { data, root: TMP });
    expect(paths).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("warns and returns [] for a missing content type", async () => {
    const warnings = captureWarnings();
    const paths = await Content.resolvePaths({ contentType: "ghost" }, { data, root: TMP });
    expect(paths).toEqual([]);
    expect(warnings.some((w) => w.includes('content type "ghost"'))).toBe(true);
  });

  it("warns and returns [] for a content type with no entries", async () => {
    const warnings = captureWarnings();
    const paths = await Content.resolvePaths({ contentType: "none" }, { data, root: TMP });
    expect(paths).toEqual([]);
    expect(warnings.some((w) => w.includes('content type "none"'))).toBe(true);
  });
});

// ─── Asset mounts and content-relative references ────────────────────────────

describe("content asset mounts", () => {
  const MEDIA = resolve(TMP, "content/media");

  beforeAll(() => {
    mkdirSync(resolve(MEDIA, "images"), { recursive: true });
    mkdirSync(resolve(MEDIA, "nested"), { recursive: true });
    writeFileSync(resolve(MEDIA, "images/hero.png"), "png-bytes");
    writeFileSync(resolve(MEDIA, "images/my shot.png"), "png-bytes");
    writeFileSync(resolve(TMP, "outside.png"), "png-bytes");
    writeFileSync(
      resolve(MEDIA, "post.md"),
      [
        "---",
        "title: Post",
        "cover: ./images/hero.png",
        "gallery:",
        "  - ./images/hero.png",
        "code: packages/compiler/src/site/site-build.ts",
        "---",
        "",
        "![hero](./images/hero.png)",
        "",
        "![spaced](<./images/my shot.png>)",
        "",
        "![gone](./images/nope.png)",
        "",
        "![rooted](/images/hero.png)",
        "",
        "![remote](https://example.com/hero.png)",
        "",
        "![escaping](../../outside.png)",
        "",
      ].join("\n"),
    );
    writeFileSync(
      resolve(MEDIA, "nested/deep.md"),
      "---\ntitle: Deep\n---\n\n![hero](../images/hero.png)\n",
    );
  });

  const mediaSection: ContentSection = {
    media: {
      format: "Markdown",
      schema: {
        properties: {
          code: { type: "string" },
          cover: { format: "uri-reference", type: "string" },
          gallery: { items: { format: "uri-reference", type: "string" }, type: "array" },
          title: { type: "string" },
        },
        type: "object",
      },
      source: "./content/media/",
    },
  };

  /** Load the media content type through the real Markdown class. */
  async function loadMedia(): Promise<Map<string, ContentLoaderEntry[]>> {
    const registry = await buildFixtureRegistry();
    return await Content.projectData(mediaSection, { projectConfig: {}, registry, root: TMP });
  }

  describe("Content.assets", () => {
    it("publishes each directory source at /content/<type>", () => {
      const mounts = Content.assets(
        { media: { source: "./content/media/" }, posts: { source: "./content/posts/" } },
        { root: TMP },
      );
      expect(mounts).toEqual([
        { dir: resolve(TMP, "content/media").split("\\").join("/"), urlPrefix: "/content/media" },
        { dir: resolve(TMP, "content/posts").split("\\").join("/"), urlPrefix: "/content/posts" },
      ]);
    });

    it("skips single-file, remote, missing, and source-less types", () => {
      const mounts = Content.assets(
        {
          bare: {},
          gone: { source: "./content/not-here/" },
          nav: { format: "json", source: "./content/plain.json" },
          remote: { format: "Csv", source: "https://example.com/data.csv" },
        },
        { root: TMP },
      );
      expect(mounts).toEqual([]);
    });

    it("warns and skips a content type name that is not URL-safe", () => {
      const warnings = captureWarnings();
      const mounts = Content.assets(
        { "odd name/x": { source: "./content/media/" } },
        { root: TMP },
      );
      expect(mounts).toEqual([]);
      expect(warnings.filter((w) => w.includes("not URL-safe"))).toHaveLength(1);
    });

    it("returns [] for an absent section", () => {
      expect(Content.assets(undefined, { root: TMP })).toEqual([]);
    });
  });

  describe("reference rewriting", () => {
    it("remaps entry-relative image srcs onto the mount", async () => {
      const warnings = captureWarnings();
      const data = await loadMedia();
      const post = entriesOf(data, "media").find((e) => e.id === "post")!;

      expect(imageSrcs(post)).toEqual([
        "/content/media/images/hero.png",
        "/content/media/images/my%20shot.png",
        "./images/nope.png",
        "/images/hero.png",
        "https://example.com/hero.png",
        "../../outside.png",
      ]);
      expect(warnings.some((w) => w.includes('references missing asset "./images/nope.png"'))).toBe(
        true,
      );
    });

    it("resolves against the entry's own directory, not the source root", async () => {
      const data = await loadMedia();
      const deep = entriesOf(data, "media").find((e) => e.id === "nested/deep")!;
      expect(imageSrcs(deep)).toEqual(["/content/media/images/hero.png"]);
    });

    it("remaps only frontmatter fields declared uri-reference", async () => {
      const data = await loadMedia();
      const post = entriesOf(data, "media").find((e) => e.id === "post")!;
      expect(post.data.cover).toBe("/content/media/images/hero.png");
      expect(post.data.gallery).toEqual(["/content/media/images/hero.png"]);
      expect(post.data.code).toBe("packages/compiler/src/site/site-build.ts");
    });

    it("leaves the raw body untouched so round-tripping still writes the authored path", async () => {
      const data = await loadMedia();
      const post = entriesOf(data, "media").find((e) => e.id === "post")!;
      expect(post.body).toContain("![hero](./images/hero.png)");
      expect(post.body).not.toContain("/content/media/");
    });
  });
});

describe("asset reference rewriting — edge cases", () => {
  const EDGE = resolve(TMP, "content/edge");

  beforeAll(() => {
    mkdirSync(resolve(EDGE, "images"), { recursive: true });
    writeFileSync(resolve(EDGE, "images/hero.png"), "png-bytes");
    writeFileSync(
      resolve(EDGE, "post.md"),
      [
        "---",
        "title: Edge",
        "---",
        "",
        "Words ![hero](./images/hero.png) around an image.",
        "",
      ].join("\n"),
    );
    writeFileSync(resolve(EDGE, "bad-uri.md"), "---\ntitle: Bad URI\n---\n\n![escaped](%zz)\n");
    mkdirSync(resolve(TMP, "content/dated"), { recursive: true });
    writeFileSync(
      resolve(TMP, "content/dated/ambiguous.md"),
      "---\ntitle: Ambiguous\npublished: 03/04/2025\n---\n\nBody.\n",
    );
  });

  const edgeSection: ContentSection = {
    dated: {
      format: "Markdown",
      schema: {
        properties: { published: { format: "date", type: "string" } },
        type: "object",
      },
      source: "./content/dated/",
    },
    edge: { format: "Markdown", source: "./content/edge/" },
  };

  /** Load the edge content type through the real Markdown class. */
  async function loadEdge(): Promise<Map<string, ContentLoaderEntry[]>> {
    const registry = await buildFixtureRegistry();
    return await Content.projectData(edgeSection, { projectConfig: {}, registry, root: TMP });
  }

  it("rewrites an image that shares a paragraph with text, not only a lone one", async () => {
    const data = await loadEdge();
    const post = entriesOf(data, "edge").find((e) => e.id === "post")!;
    // The image sits beside text nodes in the same paragraph's children — walking past them (rather
    // Than stopping at the first non-element sibling) is what this asserts.
    expect(JSON.stringify(post.$children)).toContain("/content/edge/images/hero.png");
  });

  it("leaves an unparseable percent-escape alone instead of throwing", async () => {
    const data = await loadEdge();
    const bad = entriesOf(data, "edge").find((e) => e.id === "bad-uri")!;
    // Decoding "%zz" throws (an invalid percent-escape); the reference is left exactly as written
    // Rather than crashing the whole load.
    expect(JSON.stringify(bad.$children)).toContain("%zz");
  });

  it("warns on an ambiguous date field instead of guessing", async () => {
    const warnings = captureWarnings();
    await loadEdge();
    expect(warnings.some((w) => w.includes('field "published"') && w.includes("03/04/2025"))).toBe(
      true,
    );
  });
});

// ─── {locale} sources ────────────────────────────────────────────────────────

describe("localesForExpansion", () => {
  it("reads the declared locales, deduplicated", () => {
    expect(
      localesForExpansion({ i18n: { defaultLocale: "en", locales: ["en", "fr", "en"] } }),
    ).toEqual(["en", "fr"]);
  });

  it("drops a tag that is not well-formed, so every locale is a URL-safe path segment", () => {
    const locales = localesForExpansion({
      i18n: {
        defaultLocale: "en",
        locales: ["en", "../evil", "a b", "zh-hant-tw", "en-u-ca-buddhist", "en_US"],
      },
    });
    expect(locales).toEqual(["en", "zh-Hant-TW", "en-u-ca-buddhist"]);
    for (const locale of locales) {
      expect(locale).toMatch(/^[\w.~-]+$/);
    }
  });

  // A project may declare only a default; expanding over it alone is still a real expansion.
  it("falls back to the default locale when no list is given", () => {
    expect(localesForExpansion({ i18n: { defaultLocale: "de" } })).toEqual(["de"]);
  });

  it("a project with no i18n expands over nothing", () => {
    // A host context that carries no project config at all, as `Content.projectData` may receive.
    const bare: Partial<ProjectDataContext> = {};
    expect(localesForExpansion(bare.projectConfig)).toEqual([]);
    expect(localesForExpansion({})).toEqual([]);
    expect(localesForExpansion({ i18n: {} })).toEqual([]);
  });

  /*
   * Canonical, from the resolver the compiler and Studio also run. This module read the raw list
   * until the resolver moved out of the compiler, which left the loader as the one place a
   * locale's spelling came from the config — and `_meta.locale` is compared against the canonical
   * tag a route resolves to, so `fr-ca` here meant a `[slug]` route under `/fr-ca/` scoped to
   * nothing.
   */
  it("canonicalizes, so a route's locale and an entry's are the same string", () => {
    expect(
      localesForExpansion({ i18n: { defaultLocale: "EN", locales: ["en-us", "FR-ca"] } }),
    ).toEqual(["en", "en-US", "fr-CA"]);
  });
});

describe("a locale directory's spelling", () => {
  const ROOT = resolve(TMP, "spelling");
  const section: ContentSection = {
    notes: { format: "Markdown", source: "./notes/{locale}/" },
  };
  const config: ProjectConfig = { i18n: { defaultLocale: "en", locales: ["en", "fr-CA"] } };

  beforeAll(() => {
    // Studio writes the lowercase spelling, because a locale directory becomes a URL segment.
    for (const dir of ["en", "fr-ca"]) {
      mkdirSync(resolve(ROOT, "notes", dir), { recursive: true });
      writeFileSync(resolve(ROOT, "notes", dir, "hello.md"), `---\ntitle: ${dir}\n---\n`);
    }
  });

  /*
   * Two writers name this directory and they differ: an author who declared `fr-CA` most likely
   * typed `fr-CA/`, while Studio creates `fr-ca/`. Reading only one spelling makes a translation
   * somebody just created invisible to the build — the directory is there, the entries are there,
   * and the collection loads none of them, with no error.
   */
  it("is matched case-insensitively, so a lowercase directory is still found", () => {
    const mounts = contentAssetMounts(section, ROOT, config);
    expect(mounts.map((m) => m.urlPrefix)).toEqual(["/content/notes/en", "/content/notes/fr-CA"]);
    // The URL namespace is the canonical tag; the directory behind it is whatever is on disk.
    expect(mounts[1]?.dir).toBe(resolve(ROOT, "notes/fr-ca").split("\\").join("/"));
  });

  // A THIRD casing — neither the canonical spelling nor Studio's lowercase one — is still found by
  // The directory scan, which is what makes the match "case-insensitive" rather than "these two
  // Spellings, tried in order." An isolated root: the shared one's later test relies on "ar"
  // Having no directory at all.
  it("finds a directory in neither the canonical nor the lowercase spelling", () => {
    const thirdCasingRoot = resolve(TMP, "third-casing");
    mkdirSync(resolve(thirdCasingRoot, "notes", "AR"), { recursive: true });
    expect(localeSource(thirdCasingRoot, "./notes/{locale}/", "ar")).toBe("./notes/AR/");
  });

  // A locale nobody has written yet resolves to the canonical spelling, so the miss is reported
  // Against the name that was declared rather than against a spelling nobody typed.
  it("falls back to the canonical spelling when the directory is absent", () => {
    const three: ProjectConfig = { i18n: { defaultLocale: "en", locales: ["en", "fr-CA", "ar"] } };
    expect(contentAssetMounts(section, ROOT, three).map((m) => m.urlPrefix)).toEqual([
      "/content/notes/en",
      "/content/notes/fr-CA",
    ]);
  });
});

describe("Content.resolvePaths — localized collections", () => {
  const localized = new Map<string, ContentLoaderEntry[]>([
    [
      "blog",
      [
        { _meta: { locale: "en" }, body: null, data: {}, id: "hello" },
        { _meta: { locale: "en" }, body: null, data: {}, id: "solo" },
        { _meta: { locale: "fr" }, body: null, data: {}, id: "hello" },
      ],
    ],
  ]);

  /*
   * Two translations of one post share an id. Expanding both under `/fr/[slug]` would emit the
   * route twice and let the second overwrite the first — so the route's own locale is what scopes
   * a localized collection.
   */
  it("expands only the entries belonging to the route's locale", async () => {
    const fr = await Content.resolvePaths(
      { contentType: "blog" },
      { data: localized, locale: "fr", root: TMP },
    );
    expect(fr.map((p) => p.slug)).toEqual(["hello"]);

    const en = await Content.resolvePaths(
      { contentType: "blog" },
      { data: localized, locale: "en", root: TMP },
    );
    expect(en.map((p) => p.slug)).toEqual(["hello", "solo"]);
  });

  // An unlocalized collection must be untouched, whatever the route's locale happens to be.
  it("leaves a collection with no locales alone", async () => {
    const plain = new Map<string, ContentLoaderEntry[]>([
      [
        "posts",
        [
          { body: null, data: {}, id: "a" },
          { body: null, data: {}, id: "b" },
        ],
      ],
    ]);
    const paths = await Content.resolvePaths(
      { contentType: "posts" },
      { data: plain, locale: "fr", root: TMP },
    );
    expect(paths.map((p) => p.slug)).toEqual(["a", "b"]);
  });

  // A project without i18n gives no locale at all; the collection must not vanish.
  it("a route with no locale expands everything", async () => {
    const paths = await Content.resolvePaths(
      { contentType: "blog" },
      { data: localized, locale: null, root: TMP },
    );
    expect(paths).toHaveLength(3);
  });
});

// ─── {locale} sources — expansion, mounts, and per-locale assets ──────────────

describe("localized content types", () => {
  const I18N = resolve(TMP, "content/i18n-posts");
  const section: ContentSection = {
    "i18n-posts": { format: "Markdown", source: "./content/i18n-posts/{locale}/" },
  };
  const config: ProjectConfig = { i18n: { defaultLocale: "en", locales: ["en", "fr"] } };

  beforeAll(() => {
    for (const locale of ["en", "fr"]) {
      mkdirSync(resolve(I18N, locale), { recursive: true });
      writeFileSync(resolve(I18N, locale, "hero.png"), "png-bytes");
      writeFileSync(
        resolve(I18N, locale, "hello.md"),
        `---\ntitle: Hello ${locale}\n---\n\n![hero](./hero.png)\n`,
      );
    }
  });

  /*
   * One source, N directories, N mounts. They are published per locale because a French post's
   * `./hero.png` and its English translation's are different files that would otherwise land on
   * one URL — the second overwriting the first.
   */
  it("publishes one mount per locale the source expands over", () => {
    expect(contentAssetMounts(section, TMP, config)).toEqual([
      {
        dir: resolve(I18N, "en").split("\\").join("/"),
        urlPrefix: "/content/i18n-posts/en",
      },
      {
        dir: resolve(I18N, "fr").split("\\").join("/"),
        urlPrefix: "/content/i18n-posts/fr",
      },
    ]);
  });

  it("skips a locale with no directory, and a malformed tag never reaches the loop", () => {
    const mounts = contentAssetMounts(section, TMP, {
      i18n: { defaultLocale: "en", locales: ["en", "de", "../evil"] },
    });
    expect(mounts.map((mount) => mount.urlPrefix)).toEqual(["/content/i18n-posts/en"]);
  });

  const unsafe: ContentSection = {
    "i18n posts": { format: "Markdown", source: "./content/i18n-posts/{locale}/" },
  };

  it("warns once and publishes nothing for a type whose name is not URL-safe", () => {
    for (const projectConfig of [config, {}]) {
      const warnings = captureWarnings();
      expect(contentAssetMounts(unsafe, TMP, projectConfig)).toEqual([]);
      const matching = warnings.filter(
        (w) => w.includes("not URL-safe") && w.includes('"i18n posts"'),
      );
      expect(matching).toHaveLength(1);
    }
  });

  it("still loads that type's entries, leaving their references as authored", async () => {
    const registry = await buildFixtureRegistry();
    const data = await Content.projectData(unsafe, { projectConfig: config, registry, root: TMP });
    const entries = entriesOf(data, "i18n posts");
    expect(entries.map((entry) => entry._meta?.locale)).toEqual(["en", "fr"]);
    for (const entry of entries) {
      expect(imageSrcs(entry)).toEqual(["./hero.png"]);
    }
  });

  it("loads every locale's directory and stamps where each entry came from", async () => {
    const registry = await buildFixtureRegistry();
    const data = await Content.projectData(section, { projectConfig: config, registry, root: TMP });
    const entries = entriesOf(data, "i18n-posts");

    expect(entries.map((entry) => [entry.id, entry._meta?.locale])).toEqual([
      ["hello", "en"],
      ["hello", "fr"],
    ]);
    // The locale is the ONLY thing telling two translations of one id apart.
    expect(entries.map((entry) => entry.data.title)).toEqual(["Hello en", "Hello fr"]);
  });

  /*
   * The regression that made the per-locale mounts pointless: the lookup asks for `<type>/<locale>`
   * and the map was keyed by the last URL segment, so it always missed and a translated entry kept
   * its authored `./hero.png`.
   */
  it("rewrites a translated entry's assets onto its own locale's mount", async () => {
    const registry = await buildFixtureRegistry();
    const data = await Content.projectData(section, { projectConfig: config, registry, root: TMP });
    const entries = entriesOf(data, "i18n-posts");

    expect(entries.map((entry) => imageSrcs(entry))).toEqual([
      ["/content/i18n-posts/en/hero.png"],
      ["/content/i18n-posts/fr/hero.png"],
    ]);
  });

  // Nothing to expand over is a warning and an empty collection, not a crash or a literal path.
  it("warns and loads nothing when the project declares no locales", async () => {
    const warnings = captureWarnings();
    const registry = await buildFixtureRegistry();
    const data = await Content.projectData(section, { projectConfig: {}, registry, root: TMP });

    expect(data.get("i18n-posts")).toEqual([]);
    expect(warnings.some((warning) => warning.includes("declares no i18n locales"))).toBe(true);
  });
});

describe("asset references written as the published address", () => {
  const OWN = resolve(TMP, "content/own");

  beforeAll(() => {
    mkdirSync(resolve(OWN, "images"), { recursive: true });
    writeFileSync(resolve(OWN, "images/hero.png"), "png-bytes");
    mkdirSync(resolve(TMP, "content/other/images"), { recursive: true });
    writeFileSync(resolve(TMP, "content/other/images/hero.png"), "png-bytes");
    writeFileSync(
      resolve(OWN, "post.md"),
      [
        "---",
        "title: Own",
        "cover: https://example.com/content/own/images/hero.png",
        "---",
        "",
        "![on disk](https://example.com/content/own/images/hero.png)",
        "",
        "![versioned](https://example.com/content/own/images/hero.png?v=2)",
        "",
        "![not captured](https://example.com/content/own/images/absent.png)",
        "",
        "![another collection](https://example.com/content/other/images/hero.png)",
        "",
        "![another site](https://elsewhere.example/content/own/images/hero.png)",
        "",
        "![a longer host](https://example.com.evil.example/content/own/images/hero.png)",
        "",
      ].join("\n"),
    );
  });

  const ownSection: ContentSection = {
    other: { format: "Markdown", source: "./content/other/" },
    own: {
      format: "Markdown",
      schema: {
        properties: { cover: { format: "uri-reference", type: "string" } },
        type: "object",
      },
      source: "./content/own/",
    },
  };

  async function loadOwn(projectConfig: ProjectConfig): Promise<ContentLoaderEntry> {
    const registry = await buildFixtureRegistry();
    const data = await Content.projectData(ownSection, { projectConfig, registry, root: TMP });
    return entriesOf(data, "own").find((e) => e.id === "post")!;
  }

  it("remaps the collection's own asset, on disk, to its site path", async () => {
    const warnings = captureWarnings();
    // The trailing slash is how a project commonly writes its url.
    const post = await loadOwn({ url: "https://example.com/" });
    expect(imageSrcs(post)).toEqual([
      "/content/own/images/hero.png",
      "/content/own/images/hero.png?v=2",
      // Not on disk: a checkout without the build's outputs loads the published picture.
      "https://example.com/content/own/images/absent.png",
      // Only THIS collection's mount is the collection's own.
      "https://example.com/content/other/images/hero.png",
      "https://elsewhere.example/content/own/images/hero.png",
      "https://example.com.evil.example/content/own/images/hero.png",
    ]);
    expect(post.data.cover).toBe("/content/own/images/hero.png");
    // An absolute URL that is left alone is an ordinary URL, not a missing asset.
    expect(warnings.filter((w) => w.includes("missing asset"))).toEqual([]);
  });

  it("leaves every one of them as written when the project states no url", async () => {
    const post = await loadOwn({});
    expect(imageSrcs(post)[0]).toBe("https://example.com/content/own/images/hero.png");
    expect(post.data.cover).toBe("https://example.com/content/own/images/hero.png");
  });

  it("leaves the raw body alone, so the entry still round-trips as authored", async () => {
    const post = await loadOwn({ url: "https://example.com" });
    expect(post.body).toContain("](https://example.com/content/own/images/hero.png)");
  });
});

// ─── Dates and modification times on every branch ────────────────────────────

describe("entry dates and modification times on every branch", () => {
  const T_LIST = new Date("2021-02-03T04:05:06Z");
  const T_SOLO = new Date("2022-03-04T05:06:07Z");
  const T_CSV = new Date("2023-04-05T06:07:08Z");
  const T_MD = new Date("2024-05-06T07:08:09Z");
  const instant = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
  const schema = { properties: { published: { format: "date-time", type: "string" } } };

  beforeAll(() => {
    const write = (rel: string, text: string, when: Date) => {
      const path = resolve(TMP, rel);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
      utimesSync(path, when, when);
    };
    write(
      "content/dated-json/list.json",
      JSON.stringify([
        { id: "early", published: "2025-03-04T01:00:00+02:00" },
        { id: "late", published: "2025-03-04T00:30:00Z" },
        { id: "bad", published: "03/04/2025" },
      ]),
      T_LIST,
    );
    write("content/dated-json/solo.json", JSON.stringify({ id: "solo" }), T_SOLO);
    write(
      "content/dated-csv/rows.csv",
      "id,published\none,2025-03-04T01:00:00+02:00\ntwo,2025-03-04T00:30:00Z\n",
      T_CSV,
    );
    write("content/dated-md/post.md", "---\ntitle: Post\n---\n\nBody.\n", T_MD);
  });

  const loadJson = async () => {
    const section = { dj: { format: "json", schema, source: "./content/dated-json/" } };
    return entriesOf(await loadContentSection(section, TMP, makeRegistry()), "dj");
  };
  const byId = (entries: ContentLoaderEntry[], id: string) => {
    const found = entries.find((e) => e.id === id);
    if (!found) {
      throw new Error(`no entry ${id}`);
    }
    return found;
  };

  it("normalizes a JSON collection's declared dates and keeps the authored text", async () => {
    captureWarnings();
    const entries = await loadJson();
    const early = byId(entries, "early");
    const late = byId(entries, "late");
    expect(early.data.published).toBe("2025-03-03T23:00:00Z");
    expect(early._meta?.rawDates?.published).toBe("2025-03-04T01:00:00+02:00");
    expect(late.data.published).toBe("2025-03-04T00:30:00Z");
    expect(late._meta?.rawDates).toBeUndefined();
    expect(String(early.data.published) < String(late.data.published)).toBe(true);
  });

  it("reports a date it cannot read once", async () => {
    const warnings = captureWarnings();
    await loadJson();
    const about = warnings.filter((w) => w.includes("dated-json/bad") || w.includes("03/04/2025"));
    expect(about).toHaveLength(1);
    expect(warnings.some((w) => w.includes("was not coerced"))).toBe(false);
  });

  it("coerces a remote source's declared dates", async () => {
    const { entry } = makeFakeEntry("RemoteDates", {
      loadImpl: () => [{ body: null, data: { published: "2025-03-04T01:00:00+02:00" }, id: "r" }],
      remote: true,
    });
    const section = { feed: { format: "RemoteDates", schema, source: "https://example.com/f" } };
    const [loaded] = entriesOf(await loadContentSection(section, TMP, makeRegistry(entry)), "feed");
    expect(loaded?.data.published).toBe("2025-03-03T23:00:00Z");
    expect(loaded?._meta?.rawDates?.published).toBe("2025-03-04T01:00:00+02:00");
    expect(loaded?._meta?.mtime).toBeUndefined();
  });

  it("stamps a JSON entry with its file's modification time", async () => {
    captureWarnings();
    const entries = await loadJson();
    expect(byId(entries, "early")._meta?.mtime).toBe(instant(T_LIST));
    expect(byId(entries, "late")._meta?.mtime).toBe(instant(T_LIST));
    expect(byId(entries, "solo")._meta?.mtime).toBe(instant(T_SOLO));
  });

  it("stamps a CSV row with its file's modification time", async () => {
    const registry = await buildFixtureRegistry();
    const section: ContentSection = {
      dc: { format: "Csv", schema, source: "./content/dated-csv/rows.csv" },
    };
    const data = await Content.projectData(section, { projectConfig: {}, registry, root: TMP });
    const rows = entriesOf(data, "dc");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row._meta?.mtime).toBe(instant(T_CSV));
    }
    expect(rows[0]?.data.published).toBe("2025-03-03T23:00:00Z");
  });

  it("still stamps a markdown entry, from the loader", async () => {
    const registry = await buildFixtureRegistry();
    const section: ContentSection = { dm: { format: "Markdown", source: "./content/dated-md/" } };
    const data = await Content.projectData(section, { projectConfig: {}, registry, root: TMP });
    expect(entriesOf(data, "dm")[0]?._meta?.mtime).toBe(instant(T_MD));
  });

  it("stamps a third-party format class's entries from the file it loaded", async () => {
    const { entry } = makeFakeEntry("ThirdParty", {
      discoverResult: [resolve(TMP, "content/dated-md/post.md")],
      withDiscover: true,
    });
    const section = { tp: { format: "ThirdParty", source: "./content/dated-md/" } };
    const loaded = entriesOf(await loadContentSection(section, TMP, makeRegistry(entry)), "tp");
    expect(loaded[0]?._meta?.mtime).toBe(instant(T_MD));
  });

  it("keeps a modification time the format class set", async () => {
    const { entry } = makeFakeEntry("OwnTime", {
      discoverResult: [resolve(TMP, "content/dated-md/post.md")],
      loadImpl: () => [
        { _meta: { mtime: "2020-01-01T00:00:00Z" }, body: null, data: {}, id: "own" },
      ],
      withDiscover: true,
    });
    const section = { ot: { format: "OwnTime", source: "./content/dated-md/" } };
    const loaded = entriesOf(await loadContentSection(section, TMP, makeRegistry(entry)), "ot");
    expect(loaded[0]?._meta?.mtime).toBe("2020-01-01T00:00:00Z");
  });

  it("dates nothing that is not a file", async () => {
    const dir = makeFakeEntry("DirSource");
    const virtual = makeFakeEntry("Virtual", {
      discoverResult: ["/virtual/a.fake"],
      withDiscover: true,
    });
    const section = {
      d: { format: "DirSource", source: "./content/dated-md/" },
      v: { format: "Virtual", source: "./content/dated-md/" },
    };
    const dirData = await loadContentSection({ d: section.d }, TMP, makeRegistry(dir.entry));
    const virtualData = await loadContentSection(
      { v: section.v },
      TMP,
      makeRegistry(virtual.entry),
    );
    expect(entriesOf(dirData, "d")[0]?._meta).toBeUndefined();
    expect(entriesOf(virtualData, "v")[0]?._meta).toBeUndefined();
  });
});
