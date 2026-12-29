/**
 * An {@link AssetStore} over a provider's connection (specs/storage.md §5).
 *
 * Every rule that holds for all stores is applied here, once: paths are cleaned, the reserved area
 * is neither listed nor writable, and files are copied through one cache.
 */

import {
  STORE_URL_ROOT,
  StoreError,
  cleanStorePath,
  encodeStorePath,
  isReservedStorePath,
} from "@jxsuite/schema/asset-store";
import type {
  AssetStore,
  ByteRange,
  DerivedStore,
  StoreCapabilities,
  StoreDelivery,
  StoreEntry,
  StoreListing,
  StoreVariants,
  StoreWriteOptions,
} from "@jxsuite/schema/asset-store";
import { isString } from "@jxsuite/schema/guards";
import { mediaTypeForPath } from "@jxsuite/schema/media-type";
import { StoreCache } from "./cache.ts";
import type { StoreBackend } from "./provider.ts";
import { VariantStore, walkBackend } from "./variants.ts";

/** A validated definition. */
export interface StoreSettings {
  name: string;
  delivery: StoreDelivery;
  variants: StoreVariants;
  /** With no trailing slash; null under `delivery: "site"`. */
  publicUrl: string | null;
  maxWidth?: number;
  uploads: boolean;
}

export class ProviderStore implements AssetStore {
  readonly name: string;
  readonly urlPrefix: string;
  readonly delivery: StoreDelivery;
  readonly variants: StoreVariants;
  readonly maxWidth?: number;
  readonly uploads: boolean;
  readonly derived: DerivedStore;
  readonly #publicUrl: string | null;
  readonly #cache: StoreCache;
  readonly #connect: () => StoreBackend;
  #backend: StoreBackend | null = null;

  /**
   * @param {StoreSettings} settings
   * @param {string} root - Absolute project root, where the cache is
   * @param {() => StoreBackend} connect - Opens the connection. Called on first use, so a project
   *   with no credentials on this machine still opens
   */
  constructor(settings: StoreSettings, root: string, connect: () => StoreBackend) {
    this.name = settings.name;
    this.urlPrefix = `${STORE_URL_ROOT}${settings.name}`;
    this.delivery = settings.delivery;
    this.variants = settings.variants;
    if (settings.maxWidth !== undefined) {
      this.maxWidth = settings.maxWidth;
    }
    this.uploads = settings.uploads;
    this.#publicUrl = settings.publicUrl;
    this.#cache = new StoreCache(root, settings.name);
    this.#connect = connect;
    this.derived = new VariantStore(
      () => this.#open(),
      this.#cache,
      () => walkBackend(this.#open(), "", isReservedStorePath),
    );
  }

  capabilities(): Promise<StoreCapabilities> {
    return this.#open().capabilities();
  }

  async list(dir: string, cursor?: string): Promise<StoreListing> {
    const page = await this.#open().list(dir === "" ? "" : this.#path(dir), cursor);
    return {
      ...page,
      /* A name no URL can carry is left out too: every host would refuse the reference an author
         made by picking it. */
      entries: page.entries.filter(
        ({ path }) => cleanStorePath(path) === path && !isReservedStorePath(path),
      ),
    };
  }

  async stat(path: string): Promise<StoreEntry | null> {
    return await this.#open().stat(this.#path(path));
  }

  async read(path: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    return await this.#open().read(this.#path(path), range);
  }

  async materialize(file: string | StoreEntry): Promise<string> {
    const listed = isString(file) ? null : file;
    const clean = this.#path(isString(file) ? file : file.path);
    const entry = listed ?? (await this.#open().stat(clean));
    if (entry?.type !== "file") {
      throw new StoreError("not-found", `Store "${this.name}" has no file "${clean}".`);
    }
    return await this.#cache.materialize({
      path: clean,
      read: () => this.#open().read(clean),
      revision: entry.revision,
      size: entry.size,
    });
  }

  async write(path: string, body: Blob, options: StoreWriteOptions = {}): Promise<StoreEntry> {
    const clean = this.#path(path);
    await this.#require("write");
    /* The service serves the type it is given here, so an extension the platform's own tables get
       wrong is corrected before the browser's answer for the file is taken. */
    const mediaType = options.mediaType ?? mediaTypeForPath(clean) ?? body.type;
    return await this.#open().write(
      clean,
      body,
      mediaType === "" ? options : { ...options, mediaType },
    );
  }

  async move(from: string, to: string): Promise<StoreEntry> {
    const source = this.#path(from);
    const target = this.#path(to);
    await this.#require("move");
    return await this.#open().move(source, target);
  }

  async remove(path: string): Promise<void> {
    const clean = this.#path(path);
    await this.#require("write");
    await this.#open().remove(clean);
  }

  publicUrl(path: string, revision?: string): string | null {
    if (this.#publicUrl === null) {
      return null;
    }
    const url = `${this.#publicUrl}/${encodeStorePath(path)}`;
    return revision === undefined ? url : `${url}?v=${encodeURIComponent(revision)}`;
  }

  #open(): StoreBackend {
    this.#backend ??= this.#connect();
    return this.#backend;
  }

  #path(path: string): string {
    const clean = cleanStorePath(path);
    if (clean === null) {
      throw new StoreError(
        "invalid-path",
        `Store "${this.name}": ${JSON.stringify(path)} is not a path in a store.`,
      );
    }
    if (isReservedStorePath(clean)) {
      throw new StoreError(
        "reserved",
        `Store "${this.name}": "${clean}" is in the folder kept for optimized sizes.`,
      );
    }
    return clean;
  }

  async #require(capability: keyof StoreCapabilities): Promise<void> {
    const allowed = await this.capabilities();
    if (!allowed[capability]) {
      throw new StoreError(
        "unsupported",
        `Store "${this.name}" does not allow this connection to ${capability} files.`,
      );
    }
  }
}
