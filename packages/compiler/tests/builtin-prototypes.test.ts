/**
 * The compiled built-in data prototypes (spec.md §11.2). Each lowering is run and held to what the
 * interpreter's `resolvePrototype` gives for the same entry, and a component is loaded in a DOM to
 * prove both targets link and render one.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BUILT_IN_PROTOTYPES } from "@jxsuite/schema/defs";
import { isFunction, isNonNullObject } from "@jxsuite/schema/guards";
import type { JxDocument, JxPrototypeDef } from "@jxsuite/schema/types";
import { resolvePrototype } from "@jxsuite/runtime";
import type { GetStore } from "@jxsuite/runtime/indexed-db";
import type { JxScope, JxScopeValue } from "@jxsuite/runtime/types";
import { computed, effect, isRef, reactive } from "@vue/reactivity";
import { IDBFactory } from "fake-indexeddb";
import { Window } from "happy-dom";
import { IDB_HELPER, lowerBuiltInPrototype } from "../src/targets/builtin-prototypes";
import { compileClient } from "../src/targets/compile-client";
import { compileElement } from "../src/targets/compile-element";

/** Run an entry's lowering as a generated module would, and return the state it filled. */
function compiled(def: JxPrototypeDef, state: JxScope = reactive({})): JxScope {
  const lowered = lowerBuiltInPrototype("k", def)!;
  const assign = lowered.computed === undefined ? "" : `state.k = computed(${lowered.computed});`;
  state.k = null;
  // oxlint-disable-next-line no-new-func -- the emitted source is the subject under test
  new Function(
    "state",
    "computed",
    "effect",
    `${lowered.helpers.join("\n")}\n${assign}\n${lowered.setup ?? ""}`,
  )(state, computed, effect);
  return state;
}

/** The same entry through the interpreter, assigned as `buildScope` assigns it. */
async function interpreted(def: JxPrototypeDef, state: JxScope = reactive({})): Promise<JxScope> {
  state.k = await resolvePrototype(def, state, "k");
  return state;
}

/** An entry's value, whichever tier filled it. */
function valueOf(state: JxScope): JxScopeValue {
  return isRef<JxScopeValue>(state.k) ? state.k.value : state.k;
}

/** An entry's value as the built-in object it must be. */
function instance<T>(state: JxScope, type: new () => T): T {
  const value: unknown = valueOf(state);
  if (!(value instanceof type)) {
    throw new TypeError(`Expected a ${type.name}`);
  }
  return value;
}

describe("lowerBuiltInPrototype", () => {
  test("covers every built-in data prototype but Request, which its targets fetch", () => {
    const declined = BUILT_IN_PROTOTYPES.filter(
      (name) => !lowerBuiltInPrototype("k", { $prototype: name, database: "d", store: "s" }),
    );
    expect(declined).toEqual(["Function", "Request", "Array"]);
  });

  test("a key and every document string are data", () => {
    const text = "a\"b'\n${1}";
    for (const def of [
      { $prototype: "IndexedDB", database: text, store: text },
      { $prototype: "FormData", fields: { [text]: text } },
      { $prototype: "Blob", parts: [text] },
      { $prototype: "Set", default: [text] },
      { $prototype: "LocalStorage", key: text },
      { $prototype: "Cookie", name: text },
    ]) {
      const { setup = "" } = lowerBuiltInPrototype("user.name", def, "this.state")!;
      expect(setup).toContain('this.state["user.name"] = ');
      expect(setup).toContain(JSON.stringify(text));
      expect(() => new Bun.Transpiler({ loader: "js" }).transformSync(setup)).not.toThrow();
    }
  });

  test("an IndexedDB entry without a database or a store is a build error", () => {
    const message = "Jx: IndexedDB entry 'k' requires database and store";
    expect(() => lowerBuiltInPrototype("k", { $prototype: "IndexedDB", store: "s" })).toThrow(
      message,
    );
    expect(() => lowerBuiltInPrototype("k", { $prototype: "IndexedDB", database: "d" })).toThrow(
      message,
    );
  });
});

describe("a compiled built-in agrees with the interpreter", () => {
  test("URLSearchParams, and again when what it reads changes", async () => {
    const def = {
      $prototype: "URLSearchParams",
      a: "x y",
      b: { $ref: "#/state/q" },
      c: "${state.q}!",
      d: 3,
    };
    const ours = compiled(def, reactive({ q: "one" }));
    const theirs = await interpreted(def, reactive({ q: "one" }));
    expect(valueOf(ours)).toBe("a=x+y&b=one&c=one%21&d=3");
    expect(valueOf(theirs)).toBe(valueOf(ours));
    ours.q = "two";
    theirs.q = "two";
    expect(valueOf(ours)).toBe("a=x+y&b=two&c=two%21&d=3");
    expect(valueOf(theirs)).toBe(valueOf(ours));
  });

  test("Set and Map: a default, none, and one of the wrong type", async () => {
    for (const $prototype of ["Set", "Map"]) {
      for (const value of [["a", "b"], { a: 1, b: [2] }, undefined, "text"]) {
        const def = value === undefined ? { $prototype } : { $prototype, default: value };
        expect(valueOf(compiled(def))).toEqual(valueOf(await interpreted(def)));
      }
    }
  });

  test("a mutation through state is reactive", () => {
    const state = compiled({ $prototype: "Set", default: ["a"] });
    const sizes: number[] = [];
    effect(() => {
      sizes.push(instance(state, Set).size);
    });
    instance(state, Set).add("b");
    expect(sizes).toEqual([1, 2]);
  });

  test("FormData", async () => {
    const def = { $prototype: "FormData", fields: { a: "x", b: 2, c: true } };
    const entries = (state: JxScope) => [...instance(state, FormData).entries()];
    expect(entries(compiled(def))).toEqual([
      ["a", "x"],
      ["b", "2"],
      ["c", "true"],
    ]);
    expect(entries(await interpreted(def))).toEqual(entries(compiled(def)));
    expect(entries(compiled({ $prototype: "FormData" }))).toEqual([]);
  });

  test("Blob", async () => {
    const read = async (state: JxScope) => {
      const blob = instance(state, Blob);
      return [blob.type, await blob.text()];
    };
    for (const def of [
      { $prototype: "Blob", parts: ["a", "b"], type: "text/css" },
      { $prototype: "Blob" },
    ]) {
      expect(await read(compiled(def))).toEqual(await read(await interpreted(def)));
    }
  });
});

interface OpenedStore {
  getStore: GetStore;
}

/** The value of an entry, once its database has opened or been refused. */
async function settled(state: JxScope): Promise<JxScopeValue> {
  for (let turn = 0; turn < 200 && valueOf(state) === null; turn += 1) {
    await Bun.sleep(1);
  }
  return valueOf(state);
}

/** The opened store an entry holds. */
async function openedStore(state: JxScope): Promise<OpenedStore> {
  const isOpened = (entry: JxScopeValue): entry is JxScopeValue & OpenedStore =>
    isNonNullObject(entry) && "getStore" in entry && isFunction(entry.getStore);
  const value = await settled(state);
  if (!isOpened(value)) {
    throw new TypeError(`Expected an opened store, got ${JSON.stringify(value)}`);
  }
  return value;
}

/** The result of one request on a store, in a transaction of its own. */
async function ask<T>(
  { getStore }: OpenedStore,
  request: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const store = await getStore();
  return done(request(store));
}

/** The result of one request. */
function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((settle, refuse) => {
    request.addEventListener("success", () => settle(request.result));
    request.addEventListener("error", () => refuse(request.error));
  });
}

for (const [tier, fill] of [
  ["compiled", compiled],
  ["interpreted", interpreted],
] as const) {
  describe(`an IndexedDB entry, ${tier}`, () => {
    beforeEach(() => {
      globalThis.indexedDB = new IDBFactory();
    });

    afterAll(() => {
      Reflect.deleteProperty(globalThis, "indexedDB");
    });

    const entry = (store: string, rest: Partial<JxPrototypeDef> = {}): JxPrototypeDef => ({
      $prototype: "IndexedDB",
      database: "d",
      store,
      ...rest,
    });

    test("holds null, then the store it declares", async () => {
      const state = await fill(
        entry("s", {
          autoIncrement: false,
          indexes: [
            { keyPath: "at", name: "byAt" },
            { keyPath: "n", name: "byN", unique: true },
          ],
          keyPath: "key",
          version: 3,
        }),
      );
      expect(valueOf(state)).toBeNull();
      const opened = await openedStore(state);
      expect(opened).toMatchObject({ database: "d", isReady: true, store: "s", version: 3 });
      const store = await opened.getStore();
      expect([store.keyPath, store.autoIncrement, store.transaction.mode]).toEqual([
        "key",
        false,
        "readwrite",
      ]);
      expect([store.index("byAt").unique, store.index("byN").unique]).toEqual([false, true]);
    });

    test("defaults to an auto-incremented id, at version 1", async () => {
      const opened = await openedStore(await fill(entry("s")));
      expect(opened).toMatchObject({ version: 1 });
      const key = await ask(opened, (store) => store.add({ text: "a" }));
      expect(await ask(opened, (store) => store.get(key))).toEqual({ id: key, text: "a" });
    });

    test("getStore passes the transaction's mode and options on", async () => {
      const opened = await openedStore(await fill(entry("s")));
      const { transaction } = await opened.getStore("readonly", { durability: "strict" });
      expect([transaction.mode, transaction.durability]).toEqual(["readonly", "strict"]);
    });

    test("entries share a database, each with its own store", async () => {
      const opened = await Promise.all(
        ["a", "b", "c"].map(async (name) => {
          const state = await fill(entry(name));
          return openedStore(state);
        }),
      );
      for (const table of opened) {
        await ask(table, (store) => store.put({ id: 1 }));
      }
      const counts = opened.map((table) => ask(table, (store) => store.count()));
      expect(await Promise.all(counts)).toEqual([1, 1, 1]);
    });

    test("an entry added in a later release keeps what is stored", async () => {
      const before = await openedStore(await fill(entry("a")));
      await ask(before, (store) => store.put({ id: 1 }));
      const added = await openedStore(await fill(entry("b")));
      expect(await ask(added, (store) => store.count())).toBe(0);
      // A page opened afterwards declares version 1 of a database that is now past it.
      const after = await openedStore(await fill(entry("a")));
      expect(await ask(after, (store) => store.count())).toBe(1);
    });

    test("opens again after another page deletes the database", async () => {
      const opened = await openedStore(await fill(entry("a")));
      await done(indexedDB.deleteDatabase("d"));
      const stores = await Promise.all([opened.getStore(), opened.getStore()]);
      expect(stores.map((store) => store.name)).toEqual(["a", "a"]);
    });

    test("holds the error when the browser refuses the database", async () => {
      const state = await fill(entry("s", { version: -1 }));
      expect(await settled(state)).toEqual({ error: expect.any(String) });
    });

    test("holds the error when the browser refuses by throwing", async () => {
      // A sandboxed frame has an `indexedDB` whose `open` throws.
      indexedDB.open = () => {
        throw new DOMException("denied", "SecurityError");
      };
      const state = await fill(entry("s"));
      expect(await settled(state)).toEqual({ error: "denied" });
    });
  });
}

describe("a compiled stored entry agrees with the interpreter", () => {
  /** Stand in for both stores, and answer what they hold. */
  function stubStorage(seed: Record<string, string> = {}): Map<string, string> {
    const items = new Map(Object.entries(seed));
    const store = {
      getItem: (key: string) => items.get(key) ?? null,
      removeItem: (key: string) => items.delete(key),
      setItem: (key: string, value: string) => items.set(key, value),
    };
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: store });
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: store });
    return items;
  }

  /** Make a browser global throw when it is read, as one does in a sandboxed frame. */
  function refuse(target: typeof globalThis | { cookie?: string }, name: string): void {
    const refused = () => {
      throw new Error("denied");
    };
    Object.defineProperty(target, name, { configurable: true, get: refused, set: refused });
  }

  /* `document` is absent here unless a test gives it, and the next suite installs its own. */
  const saved = ["localStorage", "sessionStorage", "document"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  afterEach(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor);
      } else {
        Reflect.deleteProperty(globalThis, name);
      }
    }
  });

  for (const $prototype of ["LocalStorage", "SessionStorage"]) {
    const def = { $prototype, default: { n: 1 }, key: "prefs" };

    test(`${$prototype}: a stored value, none, a corrupt one, and no default`, async () => {
      for (const seed of [{ prefs: '{"n":2}' }, {}, { prefs: "{bad" }, { prefs: "null" }]) {
        for (const entry of [def, { $prototype, key: "prefs" }]) {
          const ours = stubStorage(seed);
          const value = valueOf(compiled(entry));
          const theirs = stubStorage(seed);
          expect(value).toEqual(valueOf(await interpreted(entry)));
          expect([...ours]).toEqual([...theirs]);
        }
      }
    });

    test(`${$prototype}: every change is stored, and null removes the item`, async () => {
      const after: string[][] = [];
      for (const tier of [compiled, interpreted]) {
        const items = stubStorage();
        const state = await tier(def);
        const seen = [items.get("prefs") ?? "gone"];
        const held = valueOf(state);
        if (isNonNullObject(held)) {
          Reflect.set(held, "n", 5);
        }
        seen.push(items.get("prefs") ?? "gone");
        state.k = "x";
        seen.push(items.get("prefs") ?? "gone");
        state.k = null;
        seen.push(items.get("prefs") ?? "gone");
        after.push(seen);
      }
      expect(after[0]).toEqual(['{"n":1}', '{"n":5}', '"x"', "gone"]);
      expect(after[1]).toEqual(after[0]!);
    });
  }

  test("an entry with no key of its own is stored under its state key", () => {
    const items = stubStorage();
    compiled({ $prototype: "LocalStorage", default: 1 });
    expect([...items]).toEqual([["k", "1"]]);
  });

  test("a browser that refuses storage or cookies leaves the default, and throws nothing", async () => {
    refuse(globalThis, "localStorage");
    refuse(globalThis, "sessionStorage");
    const page = {};
    refuse(page, "cookie");
    Object.defineProperty(globalThis, "document", { configurable: true, value: page });
    for (const $prototype of ["LocalStorage", "SessionStorage", "Cookie"]) {
      for (const tier of [compiled, interpreted]) {
        const state = await tier({ $prototype, default: "d" });
        expect(valueOf(state)).toBe("d");
        state.k = "changed";
        expect(valueOf(state)).toBe("changed");
      }
    }
  });
});

const TMP = resolve(import.meta.dir, "__test-builtin-prototypes__");

/**
 * `tags`, `seats` and `query` cover a built-in with a default, one without, and a computed. The
 * empty key is a member like any other, and must not stand for the whole state.
 */
const ENTRIES: JxDocument = {
  children: [
    { id: "tags", tagName: "p", textContent: "${state.tags.size}" },
    { id: "seats", tagName: "p", textContent: "${state.seats.size}" },
    { id: "query", tagName: "p", textContent: "${state.query}" },
    { id: "add", onclick: { $ref: "#/state/add" }, tagName: "button" },
  ],
  state: {
    "": { $prototype: "Set" },
    add: { $prototype: "Function", body: "state.tags.add('b'); state.q = 'next'" },
    downloads: { $prototype: "IndexedDB", database: "d", store: "downloads" },
    q: "first",
    query: { $prototype: "URLSearchParams", q: { $ref: "#/state/q" } },
    seats: { $prototype: "Map" },
    settings: { $prototype: "IndexedDB", database: "d", store: "settings" },
    tags: { $prototype: "Set", default: ["a"] },
  },
  tagName: "builtin-entries",
};

describe("both targets", () => {
  let win: Window;

  beforeAll(() => {
    rmSync(TMP, { force: true, recursive: true });
    mkdirSync(TMP, { recursive: true });
    win = new Window({ url: "https://example.test" });
    Object.assign(globalThis, {
      Element: win.Element,
      Event: win.Event,
      HTMLElement: win.HTMLElement,
      Node: win.Node,
      customElements: win.customElements,
      document: win.document,
      window: win.window,
    });
  });

  afterAll(() => {
    rmSync(TMP, { force: true, recursive: true });
  });

  /** Load a module whose document is on the page, then read the three values before and after. */
  async function drive(name: string, source: string): Promise<(string | undefined)[][]> {
    expect(source.split(`function ${IDB_HELPER}`).length).toBe(2);
    globalThis.indexedDB = new IDBFactory();
    writeFileSync(resolve(TMP, name), source, "utf8");
    await import(resolve(TMP, name));
    const read = () =>
      ["tags", "seats", "query"].map((id) => win.document.querySelector(`#${id}`)?.textContent);
    const before = read();
    win.document.querySelector("#add")!.dispatchEvent(new win.Event("click"));
    await win.happyDOM.waitUntilComplete();
    return [before, read()];
  }

  const expected = [
    ["1", "0", "q=first"],
    ["2", "0", "q=next"],
  ];

  test("a page holds the values", async () => {
    const { files, html } = compileClient({ ...ENTRIES, tagName: "div" }, {});
    const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "";
    win.document.body.innerHTML = body.replaceAll(/<script[\s\S]*?<\/script>/g, "");
    expect(await drive("page.js", files[0]!.content)).toEqual(expected);
  });

  test("a component holds the values", async () => {
    const { files } = await compileElement(ENTRIES);
    win.document.body.innerHTML = "<builtin-entries></builtin-entries>";
    expect(await drive("component.js", files[0]!.content)).toEqual(expected);
  });

  /** A component that keeps three values, and shows each with a control to change them. */
  const STORED: JxDocument = {
    children: [
      { id: "theme", tagName: "p", textContent: "${state.theme}" },
      { id: "visits", tagName: "p", textContent: "${state.visits}" },
      { id: "sid", tagName: "p", textContent: "${state.sid}" },
      { id: "find", tagName: "p", textContent: "${state.find}" },
      { id: "change", onclick: { $ref: "#/state/change" }, tagName: "button" },
    ],
    state: {
      theme: { $prototype: "LocalStorage", default: "light", key: "stored-theme" },
      visits: { $prototype: "SessionStorage", default: 0 },
      sid: { $prototype: "Cookie", default: "anon" },
      find: { $prototype: "URLSearchParams", q: { $ref: "#/state/theme" } },
      change: {
        $prototype: "Function",
        body: "state.theme = 'blue'; state.visits++; state.sid = 'me';",
      },
    },
    tagName: "stored-entries",
  };

  test("a component reads what is stored, keeps what changes, and takes a prop over both", async () => {
    Object.assign(globalThis, {
      localStorage: win.localStorage,
      sessionStorage: win.sessionStorage,
    });
    win.localStorage.setItem("stored-theme", '"dark"');
    const { files } = await compileElement(STORED);
    win.document.body.innerHTML = "<stored-entries></stored-entries>";
    writeFileSync(resolve(TMP, "stored.js"), files[0]!.content, "utf8");
    await import(resolve(TMP, "stored.js"));
    const read = () =>
      ["theme", "visits", "sid", "find"].map(
        (id) => win.document.querySelector(`#${id}`)?.textContent,
      );
    expect(read()).toEqual(["dark", "0", "anon", "q=dark"]);
    expect(win.document.cookie).toContain("sid=%22anon%22");

    win.document.querySelector("#change")!.dispatchEvent(new win.Event("click"));
    await win.happyDOM.waitUntilComplete();
    expect(read()).toEqual(["blue", "1", "me", "q=blue"]);
    expect(win.localStorage.getItem("stored-theme")).toBe('"blue"');
    expect(win.sessionStorage.getItem("visits")).toBe("1");
    expect(win.document.cookie).toContain("sid=%22me%22");

    // A second instance reads the change, and one given a prop takes that and stores it.
    win.document.body.innerHTML = "<stored-entries></stored-entries>";
    expect(read()[0]).toBe("blue");
    const props = JSON.stringify({ theme: "sepia" });
    win.document.body.innerHTML = `<stored-entries data-jx-props='${props}'></stored-entries>`;
    expect(read()[0]).toBe("sepia");
    expect(win.localStorage.getItem("stored-theme")).toBe('"sepia"');
  });

  test("an element put back in the page keeps its value and persists once", async () => {
    const element = win.document.querySelector("stored-entries")!;
    element.remove();
    win.document.body.append(element);
    let writes = 0;
    Object.assign(globalThis, {
      localStorage: {
        setItem: () => {
          writes += 1;
        },
      },
    });
    win.document.querySelector("#change")!.dispatchEvent(new win.Event("click"));
    await win.happyDOM.waitUntilComplete();
    expect(writes).toBe(1);
  });
});
