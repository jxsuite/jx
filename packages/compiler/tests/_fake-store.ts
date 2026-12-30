/** An external store in memory (specs/storage.md §5), for the build suites. */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StoreError, encodeStorePath } from "@jxsuite/schema/asset-store";
import { isString } from "@jxsuite/schema/guards";
import type {
  AssetStore,
  ByteRange,
  DerivedStore,
  StoreEntry,
  StoredVariants,
} from "@jxsuite/schema/asset-store";

const unused = () => Promise.reject(new StoreError("unsupported", "a build does not do this"));

export class FakeStore implements AssetStore {
  readonly name: string;
  readonly urlPrefix: string;
  delivery: AssetStore["delivery"];
  variants: AssetStore["variants"];
  readonly uploads = false;
  readonly derived: DerivedStore;
  /** Path to contents. */
  readonly files = new Map<string, string | Uint8Array<ArrayBuffer>>();
  readonly sizes = new Map<string, StoredVariants>();
  /** What was asked, as `method path`. */
  readonly calls: string[] = [];
  /** What the connection says it may do. */
  writes = true;
  /** What storing a size fails with. */
  refuses: Error | null = null;
  /** What reading part of a file fails with. */
  unreadable: Error | null = null;
  /** What pruning answers. */
  unused: string[] = [];
  pageSize = 1000;
  readonly #cache: string;

  constructor(
    cache: string,
    { delivery = "store", name = "media", variants = "add" }: Partial<AssetStore> = {},
  ) {
    this.#cache = cache;
    this.name = name;
    this.urlPrefix = `/storage/${name}`;
    this.delivery = delivery;
    this.variants = variants;
    this.derived = {
      find: (source) => {
        this.calls.push(`find ${source.path}`);
        return Promise.resolve(this.sizes.get(source.revision) ?? null);
      },
      materialize: ({ path }) => {
        this.calls.push(`size ${path}`);
        return Promise.resolve(this.#local(path));
      },
      prune: ({ dryRun, olderThanDays }) => {
        this.calls.push(`${dryRun ? "list" : "remove"} sizes older than ${olderThanDays}`);
        return Promise.resolve(this.unused);
      },
      put: async (source, { height, width }, files) => {
        this.calls.push(`put ${source.path}`);
        if (this.refuses) {
          throw this.refuses;
        }
        const added = files.map(({ format, recipe, width: size }) => {
          const stem = source.path.split("/").pop()?.split(".")[0];
          const dir = `_jx/variants/${source.revision}-${width}x${height}`;
          return {
            format,
            path: `${dir}/${stem}-${size}-${recipe}.${format}`,
            recipe,
            width: size,
          };
        });
        const known = this.sizes.get(source.revision)?.variants ?? [];
        const stored = { height, variants: [...known, ...added], width };
        this.sizes.set(source.revision, stored);
        return await Promise.resolve(stored);
      },
    };
  }

  /** What was asked of the store since the last look. */
  asked(): string[] {
    return this.calls.splice(0);
  }

  capabilities() {
    return Promise.resolve({ copy: false, move: this.writes, write: this.writes });
  }

  list(dir: string, cursor?: string) {
    this.calls.push(`list ${dir}`);
    const prefix = dir === "" ? "" : `${dir}/`;
    const under = [...this.files.keys()].filter((path) => path.startsWith(prefix));
    const all = under.filter((path) => !path.slice(prefix.length).includes("/"));
    const folders = under.flatMap((path) => {
      const [name, ...rest] = path.slice(prefix.length).split("/");
      return rest.length === 0 ? [] : `${prefix}${name}`;
    });
    const start = Number(cursor ?? 0);
    const end = start + this.pageSize;
    const entries: StoreEntry[] = all.slice(start, end).map((path) => this.#entry(path));
    for (const path of start === 0 ? new Set(folders) : []) {
      entries.push({ modified: "", path, revision: "", size: 0, type: "directory" });
    }
    return Promise.resolve(end < all.length ? { cursor: String(end), entries } : { entries });
  }

  stat(path: string) {
    this.calls.push(`stat ${path}`);
    return Promise.resolve(this.files.has(path) ? this.#entry(path) : null);
  }

  materialize(file: string | StoreEntry) {
    const path = isString(file) ? file : file.path;
    this.calls.push(`get ${path}`);
    return Promise.resolve(this.#local(path));
  }

  async read(path: string, range?: ByteRange) {
    this.calls.push(`read ${path}`);
    if (this.unreadable) {
      throw this.unreadable;
    }
    const { first, last } = range ?? { first: 0, last: Infinity };
    return await Promise.resolve(
      new Blob([this.files.get(path) ?? ""]).slice(first, last + 1).stream(),
    );
  }

  publicUrl(path: string, revision?: string) {
    const url = `https://media.example/site/${encodeStorePath(path)}`;
    return this.delivery === "site" ? null : revision ? `${url}?v=${revision}` : url;
  }

  readonly write = unused;
  readonly move = unused;
  readonly remove = unused;

  #entry(path: string): StoreEntry {
    const body = this.files.get(path) ?? "";
    const revision = Bun.hash(`${path}${body}`).toString(16).slice(0, 8);
    return { modified: "", path, revision, size: body.length, type: "file" };
  }

  #local(path: string): string {
    mkdirSync(this.#cache, { recursive: true });
    const name = path.replaceAll("/", "__");
    const file = join(this.#cache, name);
    writeFileSync(file, this.files.get(path) ?? path);
    return file;
  }
}
