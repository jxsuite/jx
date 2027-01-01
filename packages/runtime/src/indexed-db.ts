/**
 * Indexed-db.ts — the object store behind an `IndexedDB` entry (spec.md §11.2b).
 *
 * Object stores are created only while a database upgrades, and a database upgrades only when it is
 * opened at a higher version. So the entry that opens a database first would be the only one whose
 * store exists, and every other entry naming that database would fail on its first read. An entry
 * whose store is missing therefore opens the database again one version up, and every connection
 * closes when another asks to upgrade, because an open one blocks it, and opens again when next
 * used.
 *
 * A built site's module inlines this rule (`idbHelperSource` in `@jxsuite/compiler`), and a test
 * holds the two together.
 *
 * @docs framework/concepts/data-prototypes
 */

/** What an entry declares, with its defaults filled in. */
export interface IndexedStoreConfig {
  autoIncrement: boolean;
  database: string;
  indexes: readonly { name: string; keyPath: string; unique?: boolean }[];
  keyPath: string;
  store: string;
  version: number;
}

/** Open the entry's object store, in a transaction of its own. */
export type GetStore = (
  mode?: IDBTransactionMode,
  options?: IDBTransactionOptions,
) => Promise<IDBObjectStore>;

/** What an entry holds once its database is open. */
export interface IndexedStore {
  database: string;
  getStore: GetStore;
  isReady: true;
  store: string;
  version: number;
}

/**
 * Open a database that holds the entry's store, creating the store when it is missing.
 *
 * @param {IndexedStoreConfig} config
 * @param {number} [version] - Absent, the database opens at the version it already has
 * @returns {Promise<IDBDatabase>}
 */
function connect(config: IndexedStoreConfig, version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(config.database, version);
    request.addEventListener("upgradeneeded", () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(config.store)) {
        const { autoIncrement, keyPath } = config;
        const store = db.createObjectStore(config.store, { autoIncrement, keyPath });
        for (const index of config.indexes) {
          store.createIndex(index.name, index.keyPath, { unique: index.unique ?? false });
        }
      }
    });
    request.addEventListener("success", () => {
      const db = request.result;
      if (db.objectStoreNames.contains(config.store)) {
        resolve(db);
        return;
      }
      db.close();
      resolve(connect(config, db.version + 1));
    });
    request.addEventListener("error", () => {
      // Another entry has upgraded the database past the version this one declares.
      if (request.error?.name === "VersionError") {
        resolve(connect(config));
      } else {
        reject(request.error ?? new Error("The database could not be opened"));
      }
    });
  });
}

/**
 * Open an entry's store and answer the value the entry holds. Rejects when the browser refuses the
 * database.
 *
 * @param {IndexedStoreConfig} config
 * @returns {Promise<IndexedStore>}
 */
export async function openIndexedStore(config: IndexedStoreConfig): Promise<IndexedStore> {
  let connection: Promise<IDBDatabase> | null = null;
  const forget = (): void => {
    connection = null;
  };
  const open = async (): Promise<IDBDatabase> => {
    const db = await connect(config, config.version);
    db.addEventListener("versionchange", () => {
      forget();
      db.close();
    });
    // The browser closed it: the visitor cleared the site's data, or the disk failed.
    db.addEventListener("close", forget);
    return db;
  };
  const connected = (): Promise<IDBDatabase> => {
    if (!connection) {
      connection = open();
      connection.catch(forget);
    }
    return connection;
  };
  await connected();
  const { database, store, version } = config;
  return {
    database,
    getStore: async (mode = "readwrite", options = {}) => {
      const db = await connected();
      return db.transaction(store, mode, options).objectStore(store);
    },
    isReady: true,
    store,
    version,
  };
}
