/** `loadAssetStores` over in-memory class entries (specs/extensions.md §8.7). */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExtensionRegistry, FormatEntry } from "@jxsuite/schema/extension-registry";
import type { ClassDefLike, StoresContext } from "@jxsuite/schema/format-registry";
import { isJsonObject } from "@jxsuite/schema/guards";
import type { JxDocumentValue } from "@jxsuite/schema/types";
import { loadAssetStores, storeOpener } from "../src/site/asset-stores.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "jx-asset-stores-"));
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

const imported: string[] = [];

type StoresImpl = (section: JxDocumentValue | null, ctx: StoresContext) => object[] | null;

/** A class's static side: a section owner's `stores`, or a provider's `open`. */
interface Statics {
  stores?: StoresImpl;
  open?: () => null;
}

function classEntry(name: string, classDef: ClassDefLike, implementation: Statics): FormatEntry {
  return new FormatEntry(
    name,
    `/virtual/${name}.class.json`,
    { $implementation: `./${name}.js`, title: name, ...classDef },
    {
      importModule: () => {
        imported.push(name);
        return Promise.resolve({ [name]: implementation });
      },
      loadJson: () => Promise.reject(new Error("not used")),
      resolvePath: (_base, ref) => ref,
    },
  );
}

const owner = (name: string, key: string, stores: StoresImpl) =>
  classEntry(
    name,
    { $defs: { methods: { stores: { role: "stores" } } }, project: { key } },
    { stores },
  );

const registryOf = (...classes: FormatEntry[]) =>
  new ExtensionRegistry([
    {
      classes,
      manifest: { name: "virtual" },
      manifestPath: "/virtual/jx-extension.json",
      schemas: {},
      specifier: "virtual",
    },
  ]);

test("hands the owner its section, the environment and the storage providers alone", async () => {
  writeFileSync(join(root, ".dev.vars"), "KEY=from-dev-vars\n");
  imported.length = 0;
  let context: StoresContext | undefined;
  const provider = { open: () => null };
  const registry = registryOf(
    owner("Storage", "storage", (section, ctx) => {
      context = ctx;
      return Object.keys(isJsonObject(section) ? section : {}).map((name) => ({ name }));
    }),
    classEntry("Mem", { connector: { kind: "storage", provider: "memory" } }, provider),
    classEntry("D1", { connector: { kind: "sqlite", provider: "d1" } }, {}),
  );
  const { errors, stores } = await loadAssetStores(registry, { storage: { media: {} } }, root);
  expect(errors).toEqual([]);
  expect(stores.map((store) => store.name)).toEqual(["media"]);
  expect(context?.env?.KEY).toBe("from-dev-vars");
  expect(context?.root).toBe(root);
  expect(Object.keys(context!.connectors)).toEqual(["memory"]);
  expect(imported).not.toContain("D1");
});

test("a project that declares no store imports nothing", async () => {
  imported.length = 0;
  const registry = registryOf(
    owner("Storage", "storage", () => {
      throw new Error("not called");
    }),
    classEntry("Mem", { connector: { kind: "storage", provider: "memory" } }, {}),
  );
  for (const config of [{}, { storage: {} }]) {
    expect(await loadAssetStores(registry, config, root)).toEqual({ errors: [], stores: [] });
  }
  expect(imported).toEqual([]);
});

test("reports a refused definition and a name two sections share, and keeps the rest", async () => {
  const registry = registryOf(
    owner("Broken", "broken", () => {
      throw new Error('Store "x" needs "bucket".');
    }),
    owner("Nothing", "nothing", () => null),
    owner("First", "first", () => [{ name: "media" }]),
    owner("Second", "second", () => [{ name: "media" }, { name: "other" }]),
  );
  const config = { broken: { a: 1 }, first: { a: 1 }, nothing: { a: 1 }, second: { a: 1 } };
  const { errors, stores } = await loadAssetStores(registry, config, root);
  expect(errors).toEqual([
    'Error in Broken.stores: Store "x" needs "bucket".',
    'Store conflict: "media" is declared by more than one section',
  ]);
  expect(stores.map((store) => store.name)).toEqual(["media", "other"]);
});

test("opens a store by name, loading them once, and says why one is missing", async () => {
  const registry = registryOf(owner("First", "first", () => [{ name: "media" }]));
  let loads = 0;
  const open = storeOpener(async () => {
    loads += 1;
    const { stores } = await loadAssetStores(registry, { first: { a: 1 } }, root);
    return { errors: ['Store "x" needs "bucket".'], stores };
  });
  const media = await open("media");
  expect(media.name).toBe("media");
  let message = "";
  try {
    await open("x");
  } catch (error) {
    message = String(error);
  }
  expect(message).toContain('no usable store named "x": Store "x" needs "bucket".');
  expect(loads).toBe(1);

  const none = storeOpener(() => Promise.resolve({ errors: [], stores: [] }));
  await expect(none("x")).rejects.toThrow(/named "x"$/);
});
