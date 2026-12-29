/**
 * Local copies of a store's files (specs/storage.md §5), in `.cache/storage/<store>/`.
 *
 * A copy's name is a hash of the path and the revision it holds. No name from a store reaches the
 * file system, which rules out a path that climbs out of the directory and two names one disk folds
 * into one, and a changed file is a different copy rather than a stale one.
 */

import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { StoreError } from "@jxsuite/schema/asset-store";

/** Downloads in progress, so two asks for one file share it. */
const inFlight = new Map<string, Promise<string>>();

/** A file to keep a copy of. */
export interface CacheRequest {
  path: string;
  /** What the copy is a copy of; a new revision is a new copy. */
  revision: string;
  /** The size the service gave, which a complete download has. */
  size?: number;
  read: () => Promise<ReadableStream<Uint8Array>>;
}

export class StoreCache {
  readonly #store: string;
  readonly #dir: string;

  constructor(root: string, store: string) {
    this.#store = store;
    this.#dir = resolve(root, ".cache", "storage", store);
  }

  /** The absolute path of a copy, downloading it when there is none. */
  materialize(request: CacheRequest): Promise<string> {
    const hash = createHash("sha256")
      .update(JSON.stringify([request.path, request.revision]))
      .digest("hex");
    // The extension is kept because encoders and media types are chosen by it.
    const ext = /^\.[a-z0-9]{1,8}$/.exec(extname(request.path).toLowerCase())?.[0] ?? "";
    const target = resolve(this.#dir, `${hash}${ext}`);
    if (existsSync(target)) {
      return Promise.resolve(target);
    }
    let download = inFlight.get(target);
    if (!download) {
      download = this.#download(request, target).finally(() => inFlight.delete(target));
      inFlight.set(target, download);
    }
    return download;
  }

  /** Written under a name of its own and renamed, so another process never reads half a file. */
  async #download(request: CacheRequest, target: string): Promise<string> {
    await mkdir(this.#dir, { recursive: true });
    const partial = `${target}.${randomUUID()}.partial`;
    try {
      const file = await open(partial, "wx");
      let written = 0;
      try {
        for await (const chunk of await request.read()) {
          await file.writeFile(chunk);
          written += chunk.byteLength;
        }
      } finally {
        await file.close();
      }
      if (request.size !== undefined && written !== request.size) {
        throw new StoreError(
          "unavailable",
          `Store "${this.#store}": "${request.path}" ended after ${written} of ${request.size} bytes.`,
        );
      }
      await rename(partial, target);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    return target;
  }
}
