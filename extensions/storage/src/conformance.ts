/**
 * What every storage provider must do, as a list of checks a test suite runs against a real or
 * recorded service (specs/storage.md §2, §5).
 *
 * The first-party providers run it, and a third-party one can: `for (const check of
 * storeConformance(open)) test(check.name, check.run)`. It imports no test framework, so it runs
 * under whichever one a package uses.
 */

import { StoreError } from "@jxsuite/schema/asset-store";
import type { StoreErrorCode, StoreEntry } from "@jxsuite/schema/asset-store";
import type { StoreBackend } from "./provider.ts";

export interface ConformanceCheck {
  name: string;
  run: () => Promise<void>;
}

const WRITE = { mediaType: "text/plain" };

function check(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function textOf(stream: ReadableStream<Uint8Array>): Promise<string> {
  return await new Response(stream).text();
}

async function listAll(backend: StoreBackend, dir: string): Promise<StoreEntry[]> {
  const entries: StoreEntry[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await backend.list(dir, cursor);
    entries.push(...page.entries);
    ({ cursor } = page);
    check(cursor === undefined || !cursors.has(cursor), `list repeated the cursor "${cursor}"`);
    cursors.add(cursor ?? "");
  } while (cursor !== undefined);
  return entries;
}

async function rejectsWith<T>(code: StoreErrorCode, action: () => Promise<T>): Promise<void> {
  let failure: unknown;
  try {
    await action();
  } catch (error) {
    failure = error;
  }
  check(failure instanceof StoreError, `expected a StoreError "${code}", got ${String(failure)}`);
  check(failure.code === code, `expected "${code}", got "${failure.code}": ${failure.message}`);
}

/**
 * The checks. Each opens its own connection.
 *
 * @param {() => Promise<StoreBackend>} open - A connection that can write, to an empty folder
 * @param {{ pageOf?: number }} [options] - `pageOf`: how many files to add to make the service
 *   answer a folder in more than one page. Omit it for one that never pages
 * @returns {ConformanceCheck[]}
 */
export function storeConformance(
  open: () => Promise<StoreBackend>,
  options: { pageOf?: number } = {},
): ConformanceCheck[] {
  const { pageOf = 3 } = options;
  return [
    {
      name: "a written file is read, described and listed",
      run: async () => {
        const backend = await open();
        const written = await backend.write("a/b c.txt", new Blob(["hello"]), WRITE);
        check(written.path === "a/b c.txt", `write answered the path "${written.path}"`);
        const found = await backend.stat("a/b c.txt");
        check(found !== null, "stat did not find the file");
        check(found.type === "file" && found.size === 5, "stat gave the wrong type or size");
        check(found.revision !== "", "a file needs a revision");
        check(found.revision === written.revision, "write and stat disagree on the revision");
        check((await textOf(await backend.read("a/b c.txt"))) === "hello", "read gave other bytes");
        const [entry, ...rest] = await listAll(backend, "a");
        check(rest.length === 0 && entry?.path === "a/b c.txt", "list did not name the file once");
        check(entry.revision === found.revision, "list and stat disagree on the revision");
      },
    },
    {
      name: "a folder is an entry of its parent, and its files are not",
      run: async () => {
        const backend = await open();
        await backend.write("top.txt", new Blob(["1"]), WRITE);
        await backend.write("dir/inner.txt", new Blob(["2"]), WRITE);
        const entries = await listAll(backend, "");
        const root = entries
          .map(({ path, type }) => `${type} ${path}`)
          .toSorted()
          .join(",");
        check(root === "directory dir,file top.txt", `the root listed ${root}`);
      },
    },
    {
      name: "a folder of many files is listed whole, each file once",
      run: async () => {
        const backend = await open();
        const names = Array.from(
          { length: pageOf },
          (_, i) => `many/${String(i).padStart(5, "0")}`,
        );
        for (const name of names) {
          await backend.write(name, new Blob([name]), WRITE);
        }
        const entries = await listAll(backend, "many");
        const listed = entries.map(({ path }) => path).toSorted();
        check(
          listed.join(",") === names.join(","),
          `listed ${listed.length} of ${names.length} files`,
        );
      },
    },
    {
      name: "a file that is not there is null to stat and not-found to read",
      run: async () => {
        const backend = await open();
        check((await backend.stat("nowhere.txt")) === null, "stat found a file nobody wrote");
        await rejectsWith("not-found", () => backend.read("nowhere.txt"));
      },
    },
    {
      name: "a range is inclusive at both ends",
      run: async () => {
        const backend = await open();
        await backend.write("range.txt", new Blob(["0123456789"]), WRITE);
        const part = await textOf(await backend.read("range.txt", { first: 2, last: 4 }));
        check(part === "234", `bytes 2 to 4 were "${part}"`);
      },
    },
    {
      name: "writing again replaces the file and changes its revision",
      run: async () => {
        const backend = await open();
        const first = await backend.write("twice.txt", new Blob(["one"]), WRITE);
        const second = await backend.write("twice.txt", new Blob(["two!"]), WRITE);
        check(first.revision !== second.revision, "new bytes kept the old revision");
        check((await textOf(await backend.read("twice.txt"))) === "two!", "the old bytes remain");
        const entries = await listAll(backend, "");
        check(entries.length === 1, "the file is listed twice");
      },
    },
    {
      name: "ifAbsent refuses a name in use and leaves the file alone",
      run: async () => {
        const backend = await open();
        const once = { ...WRITE, ifAbsent: true };
        await backend.write("once.txt", new Blob(["kept"]), once);
        await rejectsWith("exists", () => backend.write("once.txt", new Blob(["lost"]), once));
        check((await textOf(await backend.read("once.txt"))) === "kept", "the file was replaced");
      },
    },
    {
      name: "a move renames across folders, and refuses a name in use",
      run: async () => {
        const backend = await open();
        const { move } = await backend.capabilities();
        if (!move) {
          return;
        }
        await backend.write("from.txt", new Blob(["moved"]), WRITE);
        const moved = await backend.move("from.txt", "new/to.txt");
        check(moved.path === "new/to.txt", `move answered the path "${moved.path}"`);
        check((await backend.stat("from.txt")) === null, "the old name still answers");
        check((await textOf(await backend.read("new/to.txt"))) === "moved", "the bytes changed");
        await backend.write("other.txt", new Blob(["other"]), WRITE);
        await rejectsWith("exists", () => backend.move("other.txt", "new/to.txt"));
        await rejectsWith("not-found", () => backend.move("gone.txt", "anywhere.txt"));
      },
    },
    {
      name: "a removed file is gone, and removing it again is not an error",
      run: async () => {
        const backend = await open();
        await backend.write("gone.txt", new Blob(["x"]), WRITE);
        await backend.remove("gone.txt");
        await backend.remove("gone.txt");
        check((await backend.stat("gone.txt")) === null, "the file is still there");
      },
    },
    {
      name: "walk, where there is one, names every file below a folder",
      run: async () => {
        const backend = await open();
        if (!backend.walk) {
          return;
        }
        for (const path of ["w/1.txt", "w/x/2.txt", "w/x/y/3.txt", "elsewhere.txt"]) {
          await backend.write(path, new Blob([path]), WRITE);
        }
        const entries = await backend.walk("w");
        const walked = entries
          .map(({ path }) => path)
          .toSorted()
          .join(",");
        check(walked === "w/1.txt,w/x/2.txt,w/x/y/3.txt", `walk named ${walked}`);
      },
    },
  ];
}
