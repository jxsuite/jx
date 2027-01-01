/**
 * Builtin-prototypes.ts — the compiled form of the built-in data prototypes (spec.md §11.2).
 *
 * Both compiled targets lower an entry through {@link lowerBuiltInPrototype}, so a page and a
 * component cannot come to hold different values for one document, and each result is the one the
 * interpreter's `resolvePrototype` gives: an agreement test holds the two together.
 *
 * @docs framework/concepts/data-prototypes
 */

import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JxPrototypeDef } from "@jxsuite/schema/types";
import { memberAccessor, objectKey } from "@jxsuite/runtime/pointer";
import { cookieHelperSource, emitCookieBinding, requestValueExpr } from "../shared.ts";

/** How a generated module gives a built-in entry its value, once `state` exists. */
export interface LoweredBuiltIn {
  /** A `() => …` source the target assigns to the entry as `computed(…)`. */
  computed?: string;
  /** Statements that assign the entry, which starts as `null`. */
  setup?: string;
  /** Module-level sources `setup` calls, emitted once per module. */
  helpers: string[];
}

/** The function an `IndexedDB` entry opens its database through, in a generated module. */
export const IDB_HELPER = "__jxIdbOpen";

/**
 * The source of {@link IDB_HELPER}, which restates the runtime's `openIndexedStore`
 * (`indexed-db.ts`). It is inlined, as the attribute rule is (`attrHelperSource`), because a built
 * site's module loads without `@jxsuite/runtime`.
 *
 * @returns {string}
 */
export function idbHelperSource(): string {
  return `function ${IDB_HELPER}(o, set) {
  const connect = (version) => new Promise((resolve, reject) => {
    const r = indexedDB.open(o.database, version);
    r.addEventListener('upgradeneeded', () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(o.store)) {
        const s = db.createObjectStore(o.store, { autoIncrement: o.autoIncrement, keyPath: o.keyPath });
        for (const i of o.indexes) s.createIndex(i.name, i.keyPath, { unique: i.unique ?? false });
      }
    });
    r.addEventListener('success', () => {
      const db = r.result;
      if (db.objectStoreNames.contains(o.store)) { resolve(db); return; }
      db.close();
      resolve(connect(db.version + 1));
    });
    r.addEventListener('error', () => {
      if (r.error?.name === 'VersionError') resolve(connect());
      else reject(r.error ?? new Error('The database could not be opened'));
    });
  });
  let connection = null;
  const forget = () => { connection = null; };
  const open = async () => {
    const db = await connect(o.version);
    db.addEventListener('versionchange', () => { forget(); db.close(); });
    db.addEventListener('close', forget);
    return db;
  };
  const connected = () => {
    if (!connection) {
      connection = open();
      connection.catch(forget);
    }
    return connection;
  };
  const getStore = async (mode = 'readwrite', options = {}) =>
    (await connected()).transaction(o.store, mode, options).objectStore(o.store);
  connected().then(
    () => set({ database: o.database, getStore, isReady: true, store: o.store, version: o.version }),
    (e) => set({ error: e.message }),
  );
}`;
}

/**
 * Emit the binding for one storage entry, as the interpreter binds it: read the stored value, then
 * persist through an effect whose first run writes it, `null` removing the item. Each use of the
 * store is inside a `try`, because a browser that refuses storage throws from the `localStorage`
 * getter itself, and the entry then holds its `default`.
 *
 * @param {string} key - The state key, and the storage key unless the entry names one
 * @param {JxPrototypeDef} def
 * @param {string} target - The expression that names the entry
 * @returns {string}
 */
function emitStorageBinding(key: string, def: JxPrototypeDef, target: string): string {
  const store = def.$prototype === "LocalStorage" ? "localStorage" : "sessionStorage";
  const fallback = JSON.stringify(def.default ?? null);
  return `// Storage entry
{
  const _k = ${JSON.stringify(def.key ?? key)};
  try {
    const _s = ${store}.getItem(_k);
    ${target} = _s !== null ? JSON.parse(_s) : ${fallback};
  } catch { ${target} = ${fallback}; }
  effect(() => {
    const _v = ${target};
    try {
      if (_v === null) ${store}.removeItem(_k);
      else ${store}.setItem(_k, JSON.stringify(_v));
    } catch {}
  });
}`;
}

/**
 * Lower one built-in entry, or answer `null` for a prototype this does not cover: `Request`, which
 * each target fetches in its own place, and every name that is not a built-in state entry.
 *
 * The prototype's name alone decides. An entry that is missing what the interpreter requires is a
 * build error with the interpreter's message, because its page could never have worked.
 *
 * @param {string} key - The state key, which is author data and may be any string
 * @param {JxPrototypeDef} def
 * @param {string} [statePrefix] - The expression the generated module reads state through
 * @returns {LoweredBuiltIn | null}
 */
export function lowerBuiltInPrototype(
  key: string,
  def: JxPrototypeDef,
  statePrefix = "state",
): LoweredBuiltIn | null {
  const target = memberAccessor(statePrefix, key);
  switch (def.$prototype) {
    case "URLSearchParams": {
      const params = Object.entries(def)
        .filter(([name]) => name !== "$prototype")
        .map(([name, value]) => `${objectKey(name)}: ${requestValueExpr(value, statePrefix)}`);
      return {
        computed: `() => new URLSearchParams({ ${params.join(", ")} }).toString()`,
        helpers: [],
      };
    }
    case "IndexedDB": {
      const {
        database,
        store,
        version = 1,
        keyPath = "id",
        autoIncrement = true,
        indexes = [],
      } = def;
      if (!database || !store) {
        throw new Error(`Jx: IndexedDB entry '${key}' requires database and store`);
      }
      const config = JSON.stringify({
        autoIncrement,
        database,
        indexes,
        keyPath,
        store,
        version,
      });
      return {
        helpers: [idbHelperSource()],
        setup: `${IDB_HELPER}(${config}, (v) => { ${target} = v; });`,
      };
    }
    case "LocalStorage":
    case "SessionStorage": {
      return { helpers: [], setup: emitStorageBinding(key, def, target) };
    }
    case "Cookie": {
      return { helpers: [cookieHelperSource()], setup: emitCookieBinding(key, def, statePrefix) };
    }
    case "Set": {
      const items = Array.isArray(def.default) ? def.default : [];
      return { helpers: [], setup: `${target} = new Set(${JSON.stringify(items)});` };
    }
    case "Map": {
      const entries = Object.entries(isJsonObject(def.default) ? def.default : {});
      return { helpers: [], setup: `${target} = new Map(${JSON.stringify(entries)});` };
    }
    case "FormData": {
      const appends = Object.entries(def.fields ?? {}).map(
        ([name, value]) => `f.append(${JSON.stringify(name)}, ${JSON.stringify(value)});`,
      );
      return {
        helpers: [],
        setup: `${target} = (() => { const f = new FormData(); ${appends.join(" ")} return f; })();`,
      };
    }
    case "Blob": {
      const type = JSON.stringify(isString(def.type) ? def.type : "text/plain");
      const parts = JSON.stringify(def.parts ?? []);
      return { helpers: [], setup: `${target} = new Blob(${parts}, { type: ${type} });` };
    }
    default: {
      return null;
    }
  }
}
