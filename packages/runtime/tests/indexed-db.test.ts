/**
 * Indexed-db.test.ts — the store behind an `IndexedDB` entry (spec.md §11.2b). The compiler's
 * builtin-prototypes.test.ts runs the full set over this and the copy a built module carries.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { openIndexedStore } from "../src/indexed-db";
import { reactive } from "@vue/reactivity";
import { resolvePrototype } from "../src/runtime";
import type { IndexedStoreConfig } from "../src/indexed-db";

const config = (store: string, rest: Partial<IndexedStoreConfig> = {}): IndexedStoreConfig => ({
  autoIncrement: true,
  database: "d",
  indexes: [{ keyPath: "at", name: "byAt" }],
  keyPath: "id",
  store,
  version: 1,
  ...rest,
});

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe("openIndexedStore", () => {
  test("gives each entry of one database its own store", async () => {
    const [a, b] = await Promise.all([
      openIndexedStore(config("a")),
      openIndexedStore(config("b")),
    ]);
    const stores = [await a.getStore(), await b.getStore("readonly", { durability: "strict" })];
    expect(stores.map((store) => store.name)).toEqual(["a", "b"]);
    expect(stores.map((store) => store.transaction.mode)).toEqual(["readwrite", "readonly"]);
    expect(stores.map((store) => store.index("byAt").unique)).toEqual([false, false]);
  });

  test("opens a database that is already past the declared version", async () => {
    await openIndexedStore(config("a", { version: 4 }));
    const opened = await openIndexedStore(config("a"));
    const { transaction } = await opened.getStore();
    expect([opened.version, transaction.db.version]).toEqual([1, 4]);
  });

  test("closes for another page's upgrade, and opens again when used", async () => {
    const opened = await openIndexedStore(config("a"));
    const upgraded = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open("d", 9);
      request.addEventListener("success", () => resolve(request.result));
    });
    expect(upgraded.version).toBe(9);
    const { transaction } = await opened.getStore();
    expect(transaction.db.version).toBe(9);
  });

  test("rejects when the store cannot be created", async () => {
    const factory = new IDBFactory();
    const request = new EventTarget();
    Object.assign(request, { error: new DOMException("no space", "QuotaExceededError") });
    /* SAFETY: `openIndexedStore` listens on the request and reads its `error`, which is all a
       request that fails before it opens offers. */
    factory.open = () => request as IDBOpenDBRequest;
    globalThis.indexedDB = factory;
    const opening = openIndexedStore(config("a"));
    request.dispatchEvent(new Event("error"));
    await expect(opening).rejects.toThrow("no space");
  });

  test("rejects when the browser refuses the database, and tries again when asked", async () => {
    const working = globalThis.indexedDB;
    const opened = await openIndexedStore(config("a"));
    await new Promise((resolve) => {
      indexedDB.deleteDatabase("d").addEventListener("success", resolve);
    });
    globalThis.indexedDB = refusing();
    await expect(opened.getStore()).rejects.toThrow("refused");
    await expect(openIndexedStore(config("b"))).rejects.toThrow("refused");
    globalThis.indexedDB = working;
    const store = await opened.getStore();
    expect(store.name).toBe("a");
  });
});

/** A factory whose `open` throws, as a browser's does where storage is blocked. */
function refusing(): IDBFactory {
  const factory = new IDBFactory();
  factory.open = () => {
    throw new DOMException("refused", "SecurityError");
  };
  return factory;
}

describe("an IndexedDB entry in the interpreter", () => {
  const entry = { $prototype: "IndexedDB", database: "d", store: "a" } as const;
  const settled = async () => {
    const value = await resolvePrototype(entry, reactive({}), "a");
    // The entry is a ref that holds null until the database has answered.
    await Bun.sleep(20);
    return value;
  };

  test("holds the opened store", async () => {
    expect(await settled()).toMatchObject({
      value: { database: "d", isReady: true, store: "a", version: 1 },
    });
  });

  test("holds the reason when the browser refuses the database", async () => {
    globalThis.indexedDB = refusing();
    expect(await settled()).toMatchObject({ value: { error: "refused" } });
  });
});
