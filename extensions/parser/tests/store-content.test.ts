/**
 * Content types whose entries are in an external store (specs/storage.md §8): their documents are
 * loaded as a directory's are, and what they refer to becomes the store's own URLs.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoreError } from "@jxsuite/schema/asset-store";
import type { AssetStore, StoreEntry } from "@jxsuite/schema/asset-store";
import { FormatEntry, FormatRegistry } from "@jxsuite/schema/format-registry";
import type { FormatLoadOptions, ImplementationModule } from "@jxsuite/schema/format-registry";
import { isString } from "@jxsuite/schema/guards";
import type { ContentLoaderEntry, JsonObject, ProjectConfig } from "@jxsuite/schema/types";
import { ContentStore, contentAssetMounts, loadContentSection } from "../src/content-loader.ts";
import type { ContentSection, RemoteAccess } from "../src/content-loader.ts";
import { Csv } from "../src/csv.ts";
import { Markdown } from "../src/markdown.ts";

let root: string;
let warnings: string[];
const files = new Map<string, string>();
const calls: string[] = [];
let down = false;

const warn = spyOn(console, "warn");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "jx-store-content-"));
  files.clear();
  calls.length = 0;
  down = false;
  warnings = [];
  warn.mockImplementation((message: string) => {
    warnings.push(message);
  });
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

function asked(call: string) {
  calls.push(call);
  if (down) {
    throw new StoreError("unavailable", "the service is down");
  }
}

const entryOf = (path: string): StoreEntry => ({
  modified: "2026-03-04T05:06:07.890Z",
  path,
  revision: Bun.hash(files.get(path) ?? "").toString(16),
  size: files.get(path)?.length ?? 0,
  type: "file",
});

const refused = () => Promise.reject(new StoreError("unsupported", "loading does not do this"));

/** A store of the files above, two entries to a page. */
const store: AssetStore = {
  capabilities: refused,
  delivery: "store",
  derived: { find: refused, materialize: refused, prune: refused, put: refused },
  list: async (dir, cursor) => {
    asked(`list ${dir}`);
    const prefix = dir === "" ? "" : `${dir}/`;
    const found = new Map<string, StoreEntry>();
    for (const path of [...files.keys()].toSorted()) {
      if (path.startsWith(prefix)) {
        const [first = "", ...rest] = path.slice(prefix.length).split("/");
        const child = `${prefix}${first}`;
        found.set(
          child,
          rest.length === 0
            ? entryOf(path)
            : { modified: "", path: child, revision: "", size: 0, type: "directory" },
        );
      }
    }
    const start = Number(cursor ?? 0);
    const entries = [...found.values()].slice(start, start + 2);
    return await Promise.resolve(
      start + 2 < found.size ? { cursor: String(start + 2), entries } : { entries },
    );
  },
  materialize: async (file) => {
    const path = isString(file) ? file : file.path;
    asked(`get ${path}`);
    const { revision } = entryOf(path);
    const copy = join(root, ".cache", "copies", `${revision}${path.slice(path.lastIndexOf("."))}`);
    mkdirSync(join(copy, ".."), { recursive: true });
    writeFileSync(copy, files.get(path) ?? "");
    return await Promise.resolve(copy);
  },
  move: refused,
  name: "media",
  publicUrl: () => null,
  read: refused,
  remove: refused,
  stat: async (path) => {
    asked(`stat ${path}`);
    return await Promise.resolve(files.has(path) ? entryOf(path) : null);
  },
  uploads: false,
  urlPrefix: "/storage/media",
  variants: "add",
  write: refused,
};

function format(name: string, block: FormatBlockLike, implementation: FormatStatics): FormatEntry {
  const roles = ["discover", "load"].filter((role) => role in implementation);
  return new FormatEntry(
    name,
    `/virtual/${name}.class.json`,
    {
      $defs: { methods: Object.fromEntries(roles.map((role) => [role, { role }])) },
      $implementation: `./${name}.js`,
      format: block,
      title: name,
    },
    {
      // SAFETY: a module is read by export name, and this one has the class under its own.
      importModule: () => Promise.resolve({ [name]: implementation } as ImplementationModule),
      loadJson: () => Promise.reject(new Error("not used")),
      resolvePath: (_base, ref) => ref,
    },
  );
}

type StoreLoad = (path: string, options: FormatLoadOptions) => Promise<ContentLoaderEntry[]>;

/** A format class's static side. */
interface FormatStatics {
  discover?: typeof Markdown.discover;
  load: typeof Csv.load | typeof Markdown.load | StoreLoad;
}

interface FormatBlockLike {
  documentKinds?: ("content" | "page")[];
  extensions: string[];
  store?: boolean;
}

/** What the store-reading format below was last given, and what it answers. */
let given: { source: string; options: FormatLoadOptions } | null = null;
let answer: (options: FormatLoadOptions) => Promise<ContentLoaderEntry[]>;

const formats = new FormatRegistry([
  format("Markdown", { documentKinds: ["content"], extensions: [".md"] }, Markdown),
  format("Csv", { extensions: [".csv"] }, Csv),
  format(
    "Albums",
    { extensions: [], store: true },
    {
      load: async (source: string, options: FormatLoadOptions) => {
        given = { options, source };
        return await answer(options);
      },
    },
  ),
]);

const remote: RemoteAccess = {
  openStore: (name) =>
    name === "media" ? Promise.resolve(store) : Promise.reject(new Error(`no store "${name}"`)),
};
const media = { $ref: "#/storage/media" };

async function load(
  type: JsonObject,
  { access = remote, config }: { access?: RemoteAccess; config?: ProjectConfig } = {},
): Promise<ContentLoaderEntry[]> {
  // SAFETY: a definition is project.json data, malformed ones included.
  const section = { posts: type } as ContentSection;
  const loaded = await loadContentSection(section, root, formats, config, false, access);
  return loaded.get("posts") ?? [];
}

const posts: JsonObject = { format: "Markdown", source: "blog/", store: media };
const failure = async (type: JsonObject, access = remote) => {
  try {
    await load(type, { access });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "no error";
};

describe("documents in a store", () => {
  test("load as a directory's do, dated by the store, and only they are fetched", async () => {
    files.set("blog/hello.md", "---\ntitle: Hello\n---\nHi");
    files.set("blog/2026/deep.md", "---\ntitle: Deep\n---\nIn a folder");
    files.set("blog/photo.jpg", "a photo");
    files.set("other/no.md", "Not here");
    const entries = await load(posts);
    expect(entries.map(({ _meta, data, id }) => [id, data.title, _meta?.path])).toEqual([
      ["2026/deep", "Deep", "2026/deep.md"],
      ["hello", "Hello", "hello.md"],
    ]);
    expect(entries[0]?._meta?.mtime).toBe("2026-03-04T05:06:07Z");
    expect(calls.filter((call) => call.startsWith("get"))).toEqual([
      "get blog/hello.md",
      "get blog/2026/deep.md",
    ]);
  });

  test("a relative reference becomes the store's URL, and one to no file is reported", async () => {
    files.set(
      "blog/hello.md",
      "---\nhero: ../shared/big deck.jpg\ngallery: [./a.jpg, ./b.jpg]\n---\n" +
        "![](./a.jpg#top)\n\n![](./gone.jpg)\n\n![](https://example.com/x.jpg)\n\n" +
        "![](../../outside.jpg)\n\n![](./%E0%A4%A.jpg)",
    );
    files.set("blog/a.jpg", "a");
    files.set("shared/big deck.jpg", "deck");
    const schema = {
      properties: {
        gallery: { items: { format: "uri-reference", type: "string" }, type: "array" },
        hero: { format: "uri-reference", type: "string" },
      },
      type: "object",
    };
    const [entry] = await load({ ...posts, schema });
    expect(entry?.data.hero).toBe("/storage/media/shared/big%20deck.jpg");
    expect(entry?.data.gallery).toEqual(["/storage/media/blog/a.jpg", "./b.jpg"]);
    const body = JSON.stringify(entry?.$children);
    expect(body).toContain('"/storage/media/blog/a.jpg#top"');
    expect(body).toContain('"./gone.jpg"');
    expect(body).toContain('"https://example.com/x.jpg"');
    expect(warnings.filter((line) => line.includes("missing asset")).toSorted()).toEqual([
      'Content type "posts": entry "hello" references missing asset "./b.jpg"',
      'Content type "posts": entry "hello" references missing asset "./gone.jpg"',
    ]);
    // Listed files are known; the store is asked only about the rest, once each.
    expect(calls.filter((call) => call.startsWith("stat")).toSorted()).toEqual([
      "stat blog/b.jpg",
      "stat blog/gone.jpg",
      "stat shared/big deck.jpg",
    ]);
  });

  test("exclude hides documents and what they show, and prunes whole folders", async () => {
    files.set("blog/hello.md", "![](./private/x.jpg)");
    files.set("blog/private/note.md", "Secret");
    files.set("blog/private/x.jpg", "x");
    const entries = await load({ ...posts, exclude: ["private/**"] });
    expect(entries.map(({ id }) => id)).toEqual(["hello"]);
    expect(calls).not.toContain("list blog/private");
    expect(warnings.join("\n")).toContain("does not publish");
    expect(JSON.stringify(entries[0]?.$children)).toContain('"./private/x.jpg"');
  });

  test("links go to entries' routes and to the store's files", async () => {
    files.set(
      "blog/hello.md",
      "[next](./next.md) [plan](./docs/plan.pdf) [hidden](./docs/no.pdf) [dir](./docs/)",
    );
    files.set("blog/next.md", "Next");
    files.set("blog/docs/plan.pdf", "pdf");
    files.set("blog/docs/no.pdf", "pdf");
    const entries = await load({ ...posts, exclude: ["docs/no.pdf"], route: "/blog/{id}" });
    const body = JSON.stringify(entries.find(({ id }) => id === "hello")?.$children);
    expect(body).toContain('"/blog/next/"');
    expect(body).toContain('"/storage/media/blog/docs/plan.pdf"');
    const said = warnings.join("\n");
    expect(said).toContain('links to "./docs/no.pdf", which');
    expect(said).toContain('links to "./docs/", which');
  });

  test("links from a collection that is the whole store", async () => {
    files.set("hello.md", "[plan](./plan.pdf)");
    files.set("plan.pdf", "pdf");
    const [entry] = await load({ format: "Markdown", route: "/{id}", store: media });
    expect(JSON.stringify(entry?.$children)).toContain('"/storage/media/plan.pdf"');
  });

  test("one file holds many entries, and JSON needs no format class", async () => {
    files.set("data/prices.csv", "id,name\na,Apple\nb,Pear");
    files.set("data/people/ann.json", '{"id":"ann","name":"Ann"}');
    files.set("data/people/bob.json", '{"id":"bob","name":"Bob"}');
    files.set("data/people/readme.txt", "no entry");
    const prices = await load({ source: "./data/prices.csv", store: media });
    expect(prices.map(({ data }) => data.name)).toEqual(["Apple", "Pear"]);
    expect(prices[0]?._meta?.mtime).toBe("2026-03-04T05:06:07Z");
    const people = await load({ format: "json", source: "/data/people", store: media });
    expect(people.map(({ id }) => id)).toEqual(["ann", "bob"]);
    expect(calls).not.toContain("get data/people/readme.txt");
  });

  test("a document taken out of the store is gone from the next load", async () => {
    files.set("blog/one.md", "One");
    files.set("blog/two.md", "Two");
    expect(await load(posts)).toHaveLength(2);
    files.delete("blog/one.md");
    files.set("blog/two.md", "Two, edited");
    const entries = await load(posts);
    expect(entries.map(({ body, id }) => [id, body])).toEqual([["two", "Two, edited"]]);
    const [copy = ""] = readdirSync(join(root, ".cache/content"));
    expect(readdirSync(join(root, ".cache/content", copy, "blog"))).toEqual(["two.md"]);
  });

  test("a {locale} source finds each locale's folder whatever its case", async () => {
    files.set("posts/en/hi.md", "Hi");
    files.set("posts/fr-ca/hi.md", "Allo");
    const entries = await load(
      { ...posts, source: "posts/{locale}/" },
      { config: { i18n: { defaultLocale: "en", locales: ["en", "fr-CA"] } } },
    );
    expect(entries.map(({ _meta, body }) => [_meta?.locale, body])).toEqual([
      ["en", "Hi"],
      ["fr-CA", "Allo"],
    ]);
  });

  test("two names one disk folds together are refused", async () => {
    files.set("blog/Hello.md", "1");
    files.set("blog/hello.md", "2");
    expect(await failure(posts)).toContain("differ only in letter case");
  });

  test("a type that reads a store publishes no folder of the project", () => {
    mkdirSync(join(root, "blog"));
    // SAFETY: a definition is project.json data.
    expect(contentAssetMounts({ posts } as ContentSection, root)).toEqual([]);
  });
});

describe("a format that reads the store itself", () => {
  const albums: JsonObject = { format: "Albums", source: "albums/", store: media };

  test("is given the store, the path, and what loads a document", async () => {
    files.set("albums/a/index.md", "---\ntitle: A\n---\n![](./x.jpg) ![](./gone.jpg)");
    files.set("albums/a/x.jpg", "x");
    files.set("intro.md", "At the root");
    answer = async ({ excluded, loadDocument }) => {
      const document = await loadDocument?.(entryOf("albums/a/index.md"));
      const intro = await loadDocument?.(entryOf("intro.md"));
      return [
        {
          body: intro?.body ?? null,
          data: { ...document?.data, hidden: excluded?.("b/x.jpg") ?? false, key: "k-1" },
          id: "a",
          ...(document?.$children && { $children: document.$children }),
        },
      ];
    };
    const [entry] = await load({ ...albums, alerts: true, exclude: ["b/**"], idField: "key" });
    expect(given?.source).toBe("albums");
    expect(given?.options.store).toBe(store);
    expect(entry?.id).toBe("k-1");
    expect(entry?.data).toEqual({ hidden: true, key: "k-1", title: "A" });
    expect(entry?.body).toBe("At the root");
    expect(JSON.stringify(entry?.$children)).toContain('"/storage/media/albums/a/x.jpg"');
    expect(warnings).toEqual([
      'Content type "posts": entry "a/index.md" references missing asset "./gone.jpg"',
    ]);
  });

  test("a document that cannot be loaded names itself", async () => {
    const reading = (path: string, text: string) => {
      files.set(path, text);
      answer = async ({ loadDocument }) => [(await loadDocument?.(entryOf(path)))!];
      return failure(albums);
    };
    expect(await reading("a.md", "---\ntitle: [\n---\n")).toContain('cannot read "a.md"');
    expect(await reading("a.docx", "x")).toContain('No format class registered for ".docx"');
    expect(await reading("a.csv", "id,name")).toContain('"a.csv" holds no entry');
  });

  test("needs a store", async () => {
    expect(await failure({ format: "Albums", source: "albums/" })).toContain(
      'needs "store": { "$ref": "#/storage/<name>" }',
    );
  });
});

describe("a store that cannot be read", () => {
  test("fails a build, naming the type and the source", async () => {
    down = true;
    expect(await failure(posts)).toBe(
      'Content type "posts": cannot load "blog" in store "media": the service is down',
    );
    expect(await failure({ format: "Markdown", store: media })).toContain('"/" in store "media"');
  });

  test("shows an author the last copy, and nothing before there is one", async () => {
    files.set("blog/hello.md", "![](./a.jpg) ![](../later.jpg)");
    files.set("blog/a.jpg", "a");
    const access = { ...remote, keepLast: true };
    const section = { ...posts, source: "blog" };
    down = true;
    expect(await load(section, { access })).toEqual([]);
    expect(warnings.join("\n")).toContain("showing no entries");
    down = false;
    expect(await load(section, { access })).toHaveLength(1);
    down = true;
    const [entry] = await load(section, { access });
    expect(warnings.join("\n")).toContain("showing the last copy that loaded");
    // Nothing can be said about a file that was not listed, so it is not called missing now.
    const body = JSON.stringify(entry?.$children);
    expect(body).toContain('"/storage/media/blog/a.jpg"');
    expect(body).toContain('"/storage/media/later.jpg"');
  });

  test("keeps a store-reading format's entries, as copies", async () => {
    answer = () => Promise.resolve([{ body: null, data: { n: 1 }, id: "a" }]);
    const albums: JsonObject = { format: "Albums", source: "kept", store: media };
    const access = { ...remote, keepLast: true };
    const [first] = await load(albums, { access });
    first!.data.n = 2;
    answer = () => Promise.reject(new Error("down"));
    const [kept] = await load(albums, { access });
    expect(kept?.data).toEqual({ n: 1 });
  });

  test("a name with no store, no opener, or no file behind it is an error", async () => {
    expect(await failure({ ...posts, store: { $ref: "#/storage/nope" } })).toContain(
      'no store "nope"',
    );
    expect(await failure(posts, {})).toContain("this host opens no stores");
    expect(await failure({ source: "data/gone.csv", store: media })).toContain(
      'store "media" has no file "data/gone.csv"',
    );
  });
});

test("a definition that names its store or source wrongly says so", async () => {
  expect(await failure({ ...posts, store: "media" })).toContain('{ "$ref": "#/storage/<name>" }');
  expect(await failure({ ...posts, source: "../up" })).toContain("is not a path in a store");
  expect(await failure({ ...posts, source: "_jx/variants" })).toContain("is not a path in a store");
});

test("a folder in a store that names no format is read by each file's extension", async () => {
  files.set("blog/hello.md", "Hi");
  files.set("blog/ann.json", '{"id":"ann"}');
  files.set("blog/photo.jpg", "a photo");
  const entries = await load({ source: "blog", store: media });
  expect(entries.map(({ id }) => id).toSorted()).toEqual(["ann", "hello"]);
  expect(calls).not.toContain("get blog/photo.jpg");
});

test("a host that loads on demand gets whole entries", async () => {
  files.set("blog/hello.md", "Hi");
  const section = new Map([["posts", posts]]);
  const lazy = ContentStore.lazy({
    formats,
    projectConfig: undefined,
    remote,
    root,
    // SAFETY: a definition is project.json data.
    section: Object.fromEntries(section) as ContentSection,
  });
  expect(existsSync(join(root, ".cache"))).toBe(false);
  const entries = await lazy.load("posts");
  expect(entries?.[0]?.$children).toBeDefined();
});
