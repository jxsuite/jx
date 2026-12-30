/**
 * The focal points of the images in external stores (specs/storage.md §7).
 *
 * A picture names its own focal point in its metadata (site-architecture.md §9.2.8). A store is
 * asked only for the part of the file that holds it, and the answer is kept beside the build's
 * image cache, "none" included, so a later build asks nothing about a file that has not changed.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AssetStore, StoreEntry } from "@jxsuite/schema/asset-store";
import { XmpContainerError, readXmp, xmpFormatOf } from "@jxsuite/site/xmp-containers";
import type { XmpFormat } from "@jxsuite/site/xmp-containers";
import { XmpParseError, readMediaRecord } from "@jxsuite/site/xmp-packet";
import type { FocalPoint } from "@jxsuite/site/xmp-packet";
import { getImageCacheDir } from "./image-cache.ts";

const isFraction = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;

/**
 * Read a store's file for its focal point. A file whose metadata is damaged is a picture without
 * one; a store that does not answer rejects.
 */
async function readFocus(
  store: AssetStore,
  entry: StoreEntry,
  format: XmpFormat,
): Promise<FocalPoint | null> {
  try {
    const packet = await readXmp(format, entry.size, async (first, last) => {
      const part = new Response(await store.read(entry.path, { first, last }));
      return new Uint8Array(await part.arrayBuffer());
    });
    return readMediaRecord(packet).focus;
  } catch (error) {
    if (error instanceof XmpContainerError || error instanceof XmpParseError) {
      return null;
    }
    throw error;
  }
}

export class StoreFocalPoints {
  readonly #projectRoot: string;
  /** What earlier builds found; null until a file is asked about. */
  #kept: Map<string, FocalPoint | null> | null = null;
  readonly #used = new Map<string, FocalPoint | null>();
  readonly #reading = new Map<string, Promise<FocalPoint | null>>();
  #changed = false;

  constructor(projectRoot: string) {
    this.#projectRoot = projectRoot;
  }

  /** The focal point of a store's file, asked of the store once per revision. */
  of(store: AssetStore, entry: StoreEntry): Promise<FocalPoint | null> {
    const format = xmpFormatOf(entry.path);
    if (format === null) {
      return Promise.resolve(null);
    }
    const key = JSON.stringify([store.name, entry.path, entry.revision]);
    let point = this.#reading.get(key);
    if (!point) {
      point = this.#find(key, () => readFocus(store, entry, format), entry.revision !== "");
      this.#reading.set(key, point);
    }
    return point;
  }

  /**
   * Keep what this build found for the next one.
   *
   * @param {boolean} complete - Whether the build reached every image, so an entry it did not use
   *   is one no page uses
   */
  save(complete: boolean): void {
    if (this.#kept === null) {
      return;
    }
    const points = complete ? this.#used : new Map([...this.#kept, ...this.#used]);
    if (!this.#changed && points.size === this.#kept.size) {
      return;
    }
    const file = this.#file();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify([...points]), "utf8");
  }

  /**
   * What an earlier build kept, or what the file says now.
   *
   * @param {string} key
   * @param {() => Promise<FocalPoint | null>} ask
   * @param {boolean} revised - Whether the service says when the file changes. One that does not
   *   would be believed forever
   */
  async #find(
    key: string,
    ask: () => Promise<FocalPoint | null>,
    revised: boolean,
  ): Promise<FocalPoint | null> {
    if (!revised) {
      return await ask();
    }
    this.#kept ??= this.#load();
    const kept = this.#kept.get(key);
    if (kept !== undefined) {
      this.#used.set(key, kept);
      return kept;
    }
    const focus = await ask();
    this.#used.set(key, focus);
    this.#changed = true;
    return focus;
  }

  #file(): string {
    return join(getImageCacheDir(this.#projectRoot), "focal-points.json");
  }

  /** The kept points, or none when the file is missing or not one this class writes. */
  #load(): Map<string, FocalPoint | null> {
    const file = this.#file();
    if (!existsSync(file)) {
      return new Map();
    }
    try {
      /* SAFETY: written only by `save`, and each point is checked below; bytes that are not a list
         of pairs throw into the empty answer. */
      const entries = JSON.parse(readFileSync(file, "utf8")) as [string, FocalPoint | null][];
      return new Map(
        entries.filter(
          ([, point]) => point === null || (isFraction(point.x) && isFraction(point.y)),
        ),
      );
    } catch {
      return new Map();
    }
  }
}
