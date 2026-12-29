/** A store in memory: what the suites here open, and the smallest honest provider. */

import { createHash } from "node:crypto";
import { StoreError } from "../src/provider.ts";
import type { ByteRange, BackendWriteOptions, StoreBackend, StoreEntry } from "../src/provider.ts";

interface MemoryFile {
  body: Blob;
  modified: string;
  revision: number;
  options: BackendWriteOptions;
}

export interface MemoryOptions {
  pageSize?: number;
  readOnly?: boolean;
  /** Give files a digest, as a service that hashes contents does. */
  digests?: boolean;
  /** List a tree in one request. */
  walks?: boolean;
}

export class MemoryBackend implements StoreBackend {
  readonly files = new Map<string, MemoryFile>();
  /** Every call, as `method path`. */
  readonly calls: string[] = [];
  /** Set to make every request fail, as an unreachable service does. */
  down = false;
  readonly walk?: (dir: string) => Promise<StoreEntry[]>;
  readonly #options: MemoryOptions;
  #revision = 0;

  constructor(options: MemoryOptions = {}) {
    this.#options = options;
    if (options.walks) {
      this.walk = async (dir) => {
        this.#called("walk", dir);
        const paths = [...this.files.keys()].filter((path) => path.startsWith(`${dir}/`));
        return await Promise.all(paths.map(async (path) => await this.#entry(path)));
      };
    }
  }

  capabilities() {
    const allowed = !this.#options.readOnly;
    return Promise.resolve({ copy: false, move: allowed, write: allowed });
  }

  async list(dir: string, cursor?: string) {
    this.#called("list", dir);
    const prefix = dir === "" ? "" : `${dir}/`;
    const names = new Map<string, StoreEntry["type"]>();
    for (const path of this.files.keys()) {
      if (path.startsWith(prefix)) {
        const [first, ...rest] = path.slice(prefix.length).split("/");
        names.set(first!, rest.length > 0 ? "directory" : "file");
      }
    }
    if (names.size === 0 && dir !== "") {
      throw new StoreError("not-found", `no folder ${dir}`);
    }
    const all = [...names].toSorted(([a], [b]) => a.localeCompare(b));
    const start = Number(cursor ?? 0);
    const end = start + (this.#options.pageSize ?? 1000);
    const entries: StoreEntry[] = [];
    for (const [name, type] of all.slice(start, end)) {
      const path = `${prefix}${name}`;
      entries.push(
        type === "file"
          ? await this.#entry(path)
          : { modified: "", path, revision: "", size: 0, type },
      );
    }
    return end < all.length ? { cursor: String(end), entries } : { entries };
  }

  async stat(path: string) {
    this.#called("stat", path);
    return this.files.has(path) ? await this.#entry(path) : null;
  }

  async read(path: string, range?: ByteRange) {
    this.#called("read", path);
    const { body } = this.#file(path);
    return await Promise.resolve((range ? body.slice(range.first, range.last + 1) : body).stream());
  }

  async write(path: string, body: Blob, options: BackendWriteOptions) {
    this.#called("write", path);
    if (options.ifAbsent && this.files.has(path)) {
      throw new StoreError("exists", `${path} exists`);
    }
    this.#revision += 1;
    const modified = new Date().toISOString();
    this.files.set(path, { body, modified, options, revision: this.#revision });
    return await this.#entry(path);
  }

  async move(from: string, to: string) {
    this.#called("move", `${from} ${to}`);
    const file = this.#file(from);
    if (this.files.has(to)) {
      throw new StoreError("exists", `${to} exists`);
    }
    this.files.delete(from);
    this.files.set(to, file);
    return await this.#entry(to);
  }

  async remove(path: string) {
    this.#called("remove", path);
    await Promise.resolve(this.files.delete(path));
  }

  #called(method: string, path: string) {
    this.calls.push(`${method} ${path}`);
    if (this.down) {
      throw new StoreError("unavailable", "the service is down");
    }
  }

  #file(path: string): MemoryFile {
    const file = this.files.get(path);
    if (!file) {
      throw new StoreError("not-found", `no file ${path}`);
    }
    return file;
  }

  async #entry(path: string): Promise<StoreEntry> {
    const { body, modified, options, revision } = this.#file(path);
    const entry: StoreEntry = {
      modified,
      path,
      revision: `r${revision}`,
      size: body.size,
      type: "file",
    };
    if (options.mediaType !== undefined) {
      entry.mediaType = options.mediaType;
    }
    if (this.#options.digests) {
      entry.digest = createHash("md5")
        .update(new Uint8Array(await body.arrayBuffer()))
        .digest("hex");
    }
    return entry;
  }
}
