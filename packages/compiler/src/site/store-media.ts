/**
 * Store-media — what a site build does with a reference into an external store (specs/storage.md
 * §7).
 *
 * A document names a store's file as `/storage/<store>/<path>`. A page is published with either the
 * address the store serves the file at or a copy of it in the output, and an image with its sizes.
 * References are found the way the base-path rewrite finds them: in documents as they are compiled,
 * and then in each finished page, so one is published wherever it came from.
 *
 * One instance serves one build. It asks a store about a file once however many pages use it, and
 * keeps what it finds wrong until the end, so a missing file is reported once with every document
 * that names it.
 *
 * @docs framework/site/external-stores
 */

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { withBase } from "@jxsuite/schema/asset-paths";
import {
  STORE_URL_ROOT,
  listStoreFolder,
  parseStoreUrl,
  storeUrl,
} from "@jxsuite/schema/asset-store";
import type {
  AssetStore,
  StoreEntry,
  StoreErrorCode,
  StoredVariant,
  StoredVariants,
  VariantFile,
} from "@jxsuite/schema/asset-store";
import { mediaTypeForPath } from "@jxsuite/schema/media-type";
import type { JxDocument, JxElement } from "@jxsuite/schema/types";
import type { FocalPoint } from "@jxsuite/site/xmp-packet";
import { mapCssUrls, mapDocumentUrls, rewriteHtmlUrls } from "./base-path.ts";
import type { UrlMap } from "./base-path.ts";
import type { CacheManifest } from "./image-cache.ts";
import { configHash, qualityFor, variantRecipe, variantWidths } from "./image-optimizer.ts";
import type { ImageConfig, ImageManifest, ImageVariant } from "./image-optimizer.ts";
import { resolveManifest } from "./image-transform.ts";
import { StoreFocalPoints } from "./store-focus.ts";

/** A file a reference names, found in its store. */
export interface StoreFile {
  store: AssetStore;
  entry: StoreEntry;
}

export interface StoreMediaOptions {
  projectRoot: string;
  /** The build's variant cache; null when this build encodes nothing. */
  cache: CacheManifest | null;
  /**
   * Whether `stores` is every store the project declares. False when a definition was refused: that
   * is already an error, and each reference into the refused store would only repeat it.
   */
  complete: boolean;
}

/** What a build says about its references into stores. */
export interface StoreProblems {
  errors: string[];
  warnings: string[];
}

/** An image's sizes, wherever they are kept. */
export type StoreImage = Pick<ImageManifest, "variants" | "original">;

/** A connection was told no: it may not write here, whatever it asks. */
const REFUSED: readonly StoreErrorCode[] = ["denied", "unsupported"];

/**
 * How many files of one folder are looked up one by one before the folder is listed instead. A page
 * that uses one photo asks for that photo; a gallery costs a request per thousand files.
 */
const LOOKUPS_BEFORE_LISTING = 4;

/** Copied into the output even from a store that serves its own files (specs/storage.md §7). */
const FONT = /\.(?:woff2?|ttf|otf|eot)$/i;

const digest = (text: string) => createHash("md5").update(text).digest("hex").slice(0, 8);

const stemOf = (path: string) => basename(path, extname(path));

export class StoreMedia {
  readonly #stores: ReadonlyMap<string, AssetStore>;
  readonly #options: StoreMediaOptions;
  readonly #entries = new Map<string, Promise<StoreEntry | null>>();
  readonly #folders = new Map<string, Promise<ReadonlyMap<string, StoreEntry>>>();
  readonly #lookups = new Map<string, number>();
  readonly #images = new Map<string, Promise<StoreImage>>();
  /** Stores whose connection refused a size, which keep new ones in the output. */
  readonly #readOnly = new Set<string>();
  /** Output path to the local file it is a copy of. */
  readonly #outputs = new Map<string, string>();
  /** A URL that names no file, to the documents that name it. */
  readonly #broken = new Map<string, { problem: string; documents: Set<string> }>();
  readonly #mentions = new Set<string>();
  readonly #warnings = new Set<string>();
  readonly #focus: StoreFocalPoints;

  constructor(stores: readonly AssetStore[], options: StoreMediaOptions) {
    this.#stores = new Map(stores.map((store) => [store.name, store]));
    this.#options = options;
    this.#focus = new StoreFocalPoints(options.projectRoot);
  }

  /**
   * The file a URL names, or null when it names no store or no file. The second is recorded against
   * `document` as a broken reference.
   *
   * @param {string} url - A reference as written
   * @param {string} document - The document that holds it, as an error should name it
   */
  async file(url: string, document: string): Promise<StoreFile | null> {
    if (!url.startsWith(STORE_URL_ROOT) || this.#templated(url)) {
      return null;
    }
    const ref = parseStoreUrl(url);
    if (ref === null) {
      return null;
    }
    const store = this.#stores.get(ref.store);
    if (!store) {
      // A project may keep a folder of its own at `public/storage/`, beside its stores.
      const file = resolve(this.#options.projectRoot, "public", "storage", ref.store, ref.path);
      if (this.#options.complete && !existsSync(file)) {
        this.#report(url, document, `project.json declares no store named "${ref.store}"`);
      }
      return null;
    }
    const entry = await this.#entry(store, ref.path);
    if (entry === null) {
      this.#report(url, document, `store "${store.name}" has no file "${ref.path}"`);
      return null;
    }
    return { entry, store };
  }

  /** The address visitors load a file from, copying it into the output where the site carries it. */
  async publish({ entry, store }: StoreFile): Promise<string> {
    const address = store.publicUrl(entry.path, entry.revision);
    if (address !== null && !FONT.test(entry.path)) {
      return address;
    }
    /* A font kept by a store that serves its own files is copied outside `/storage/<store>/`, all of
       which a host redirects to the store. */
    const url =
      address === null
        ? storeUrl(store.name, entry.path)
        : `/assets/${store.name}-${digest(`${entry.path}\n${entry.revision}`)}${extname(entry.path)}`;
    this.#outputs.set(decodeURIComponent(url), await store.materialize(entry));
    return url;
  }

  /**
   * An image's sizes, made when the store lacks one (specs/storage.md §6).
   *
   * Nothing is downloaded when the store has them all: their names say what they are, and the
   * folder they are in says how big the original is.
   */
  image(file: StoreFile, config: ImageConfig): Promise<StoreImage> {
    const { entry, store } = file;
    const key = `${store.urlPrefix}/${entry.path}|${configHash(config)}`;
    let image = this.#images.get(key);
    if (!image) {
      image = this.#image(file, config);
      this.#images.set(key, image);
    }
    return image;
  }

  /** The focal point an image's own metadata names, read without downloading the image. */
  focus({ entry, store }: StoreFile): Promise<FocalPoint | null> {
    return this.#focus.of(store, entry);
  }

  /** Publish every store URL in a finished page. */
  async publishHtml(html: string, document: string): Promise<string> {
    return await this.#rewrite(html, rewriteHtmlUrls, document);
  }

  /** Publish every store URL in a stylesheet the build writes. */
  async publishCss(css: string, document: string): Promise<string> {
    return await this.#rewrite(css, mapCssUrls, document);
  }

  /** Publish every store URL a document's own markup writes, in place. */
  async publishDocument(doc: JxDocument | JxElement, document: string): Promise<void> {
    const urls = new Set<string>();
    mapDocumentUrls(doc, collector(urls));
    const published = await this.#publishAll(urls, document);
    if (published.size > 0) {
      mapDocumentUrls(doc, (url) => published.get(url) ?? url);
    }
  }

  /**
   * Note the store URLs a file of the output still holds: in a script, in data a page carries, in a
   * feed. A store that serves its own files answers them through a redirect. For one that does not,
   * the files are copied, and a URL put together in the browser cannot be, which is said.
   */
  mention(text: string): void {
    for (const { delivery, urlPrefix } of this.#stores.values()) {
      if (delivery === "store") {
        continue;
      }
      for (const [url] of text.matchAll(new RegExp(`${urlPrefix}/[^"'\`\\s<>()\\\\&]+`, "g"))) {
        if (!this.#templated(url)) {
          this.#mentions.add(url);
        }
      }
    }
  }

  /** The origins pages may load media from. */
  origins(): string[] {
    return this.#served().map(([, address]) => new URL(address).origin);
  }

  /**
   * Send `/storage/<store>/*` to the store, for a URL a browser puts together. Written after the
   * project's own rules, which a host reads first. A temporary redirect, because the address behind
   * a store's name is the project's to change.
   *
   * @param {string} outDir
   * @param {string} base - The path the site is deployed under
   * @returns {number} Files written
   */
  writeRedirects(outDir: string, base: string): number {
    const file = join(outDir, "_redirects");
    const written = existsSync(file) ? readFileSync(file, "utf8") : "";
    const present = new Set(written.split("\n"));
    const rules = this.#served()
      .map(([store, address]) => `${withBase(base, `${store.urlPrefix}/*`)} ${address}/:splat 302`)
      .filter((rule) => !present.has(rule));
    if (rules.length === 0) {
      return 0;
    }
    const before = written === "" || written.endsWith("\n") ? written : `${written}\n`;
    writeFileSync(file, `${before}${rules.join("\n")}\n`, "utf8");
    return written === "" ? 1 : 0;
  }

  /**
   * What the project publishes under a declared store's prefix, which is the store's alone
   * (specs/storage.md §4).
   *
   * @param {readonly string[]} routes - Every route the build compiles
   * @returns {string[]} One message each
   */
  conflicts(routes: readonly string[]): string[] {
    return [...this.#stores.values()].flatMap(({ name, urlPrefix }) => {
      const taken = routes.flatMap((route) =>
        route === urlPrefix || route.startsWith(`${urlPrefix}/`) ? [`The page at ${route}`] : [],
      );
      if (existsSync(join(this.#options.projectRoot, "public", urlPrefix))) {
        taken.push(`public${urlPrefix}`);
      }
      return taken.map(
        (what) => `${what} is under ${urlPrefix}/, which belongs to the store "${name}". Move it.`,
      );
    });
  }

  /** Copy into the output every file the site carries. Answers how many. */
  async writeFiles(outDir: string): Promise<number> {
    for (const url of this.#mentions) {
      const ref = parseStoreUrl(url);
      const store = ref && this.#stores.get(ref.store);
      if (!store || this.#broken.has(url)) {
        continue;
      }
      const entry = await this.#entry(store, ref.path);
      if (entry === null) {
        this.#warnings.add(
          `The output mentions ${url}, and store "${store.name}" has no such file.`,
        );
      } else {
        await this.publish({ entry, store });
      }
    }
    for (const [path, source] of this.#outputs) {
      const target = join(outDir, path);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
    }
    return this.#outputs.size;
  }

  /** Keep for the next build what this one read of the originals. `complete`: every page compiled. */
  save(complete: boolean): void {
    this.#focus.save(complete);
  }

  /** What was wrong, for the build to report. */
  problems(): StoreProblems {
    const errors = [...this.#broken].map(
      ([url, { documents, problem }]) => `${url} (in ${[...documents].join(", ")}): ${problem}.`,
    );
    return { errors, warnings: [...this.#warnings] };
  }

  /** The stores that serve their own files, each with the address its files are under. */
  #served(): [store: AssetStore, address: string][] {
    return [...this.#stores.values()].flatMap((store) => {
      const address = store.publicUrl("x");
      return address === null ? [] : [[store, address.slice(0, -"/x".length)]];
    });
  }

  /** Whether part of a URL is filled in later, saying so for a store that cannot answer it then. */
  #templated(url: string): boolean {
    if (!url.includes("${")) {
      return false;
    }
    const name = url.slice(STORE_URL_ROOT.length).split("/")[0] ?? "";
    if (this.#stores.get(name)?.delivery === "site") {
      this.#warnings.add(
        `${url} is completed in the browser, and store "${name}" is copied into the site, so the ` +
          `build cannot tell which files it needs. Name them, or serve the store from "publicUrl".`,
      );
    }
    return true;
  }

  #report(url: string, document: string, problem: string): void {
    const known = this.#broken.get(url) ?? { documents: new Set<string>(), problem };
    known.documents.add(document);
    this.#broken.set(url, known);
  }

  #entry(store: AssetStore, path: string): Promise<StoreEntry | null> {
    const key = `${store.urlPrefix}/${path}`;
    let entry = this.#entries.get(key);
    if (!entry) {
      entry = this.#look(store, path);
      this.#entries.set(key, entry);
    }
    return entry;
  }

  async #look(store: AssetStore, path: string): Promise<StoreEntry | null> {
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const folder = `${store.urlPrefix}/${dir}`;
    const lookups = (this.#lookups.get(folder) ?? 0) + 1;
    this.#lookups.set(folder, lookups);
    if (lookups <= LOOKUPS_BEFORE_LISTING) {
      const entry = await store.stat(path);
      return entry?.type === "file" ? entry : null;
    }
    let listing = this.#folders.get(folder);
    if (!listing) {
      listing = listFiles(store, dir);
      this.#folders.set(folder, listing);
    }
    const files = await listing;
    return files.get(path) ?? null;
  }

  async #rewrite(
    text: string,
    rewrite: (text: string, map: UrlMap) => string,
    document: string,
  ): Promise<string> {
    if (!text.includes(STORE_URL_ROOT)) {
      return text;
    }
    const urls = new Set<string>();
    rewrite(text, collector(urls));
    const published = await this.#publishAll(urls, document);
    return rewrite(text, (url) => published.get(url) ?? url);
  }

  async #publishAll(
    urls: ReadonlySet<string>,
    document: string,
  ): Promise<ReadonlyMap<string, string>> {
    const published = new Map<string, string>();
    for (const url of urls) {
      const written = unescaped(url);
      const file = await this.file(written, document);
      if (file) {
        // The query was the author's cache buster; the revision is the build's. A fragment is kept.
        const [fragment = ""] = /#[\w=&.,-]*/.exec(written) ?? [];
        published.set(url, (await this.publish(file)) + fragment);
      }
    }
    return published;
  }

  async #image(file: StoreFile, config: ImageConfig): Promise<StoreImage> {
    const { entry, store } = file;
    const kept = store.variants === "site" ? null : await store.derived.find(entry);
    if (kept) {
      const sizes = pickSizes(kept, config);
      if (sizes) {
        return { original: kept, variants: await this.#publishSizes(store, sizes, new Map()) };
      }
    }
    const { cache, projectRoot } = this.#options;
    if (cache === null) {
      throw new Error("a store's images are encoded only by a build with a variant cache");
    }
    const manifest = await resolveManifest(
      await store.materialize(entry),
      storeUrl(store.name, entry.path),
      config,
      projectRoot,
      cache,
      stemOf(entry.path),
    );
    const stored = await this.#store(file, manifest, config);
    const sizes = stored && pickSizes(stored, config);
    if (!sizes) {
      return manifest;
    }
    const made = new Map(manifest.variants.map((v) => [`${v.width}.${v.format}`, v.absolutePath]));
    return { original: stored, variants: await this.#publishSizes(store, sizes, made) };
  }

  /** Keep the sizes just made in the store, or null when they stay in the output. */
  async #store(
    { entry, store }: StoreFile,
    manifest: ImageManifest,
    config: ImageConfig,
  ): Promise<StoredVariants | null> {
    const { original, variants } = manifest;
    if (store.variants === "site" || !original || this.#readOnly.has(store.name)) {
      return null;
    }
    const { write } = await store.capabilities();
    if (write) {
      const files = await Promise.all(
        variants.map(async ({ absolutePath, format, width }): Promise<VariantFile> => {
          const mediaType = mediaTypeForPath(absolutePath) ?? `image/${format}`;
          return {
            body: new Blob([await readFile(absolutePath)], { type: mediaType }),
            format,
            mediaType,
            recipe: recipeAsked(format, config),
            width,
          };
        }),
      );
      try {
        return await store.derived.put(entry, original, files);
      } catch (error) {
        if (
          !REFUSED.some((code) => error instanceof Error && "code" in error && error.code === code)
        ) {
          throw error;
        }
      }
    }
    this.#readOnly.add(store.name);
    this.#warnings.add(
      `Store "${store.name}" does not let this build add files, so the optimized sizes it lacks ` +
        `are kept in the site. Allow its credentials to write, or set "variants" to "site".`,
    );
    return null;
  }

  /** Where each stored size is served, copying it into the output when the site carries it. */
  async #publishSizes(
    store: AssetStore,
    sizes: readonly StoredVariant[],
    made: ReadonlyMap<string, string>,
  ): Promise<ImageVariant[]> {
    return await Promise.all(
      sizes.map(async (size): Promise<ImageVariant> => {
        const { format, path, width } = size;
        const address = store.publicUrl(path);
        if (address !== null) {
          return { absolutePath: "", format, outputPath: address, width };
        }
        /* Two originals may share a name and are told apart by their folder, which the output does
           not have, so the whole path is in the name. */
        const outputPath = `/images/_optimized/${stemOf(path)}-${digest(path)}.${format}`;
        const local = made.get(`${width}.${format}`) ?? (await store.derived.materialize(size));
        this.#outputs.set(outputPath, local);
        return { absolutePath: local, format, outputPath, width };
      }),
    );
  }
}

/** Whether a store holds every size these settings make of an image. */
export async function hasStoredSizes(
  { entry, store }: StoreFile,
  config: ImageConfig,
): Promise<boolean> {
  const stored = await store.derived.find(entry);
  return stored !== null && pickSizes(stored, config) !== null;
}

/**
 * A URL as written before it was put in an attribute. What replaces it needs no escaping, because
 * every character an attribute reads is percent-encoded in a store's address.
 */
function unescaped(url: string): string {
  return url
    .replaceAll("&quot;", '"')
    .replaceAll(/&(?:#39|apos);/g, "'")
    .replaceAll("&amp;", "&");
}

/** A map that changes nothing and keeps the store URLs it is shown. */
function collector(into: Set<string>): UrlMap {
  return (url) => {
    if (url.startsWith(STORE_URL_ROOT)) {
      into.add(url);
    }
    return url;
  };
}

async function listFiles(store: AssetStore, dir: string): Promise<ReadonlyMap<string, StoreEntry>> {
  const files = new Map<string, StoreEntry>();
  for (const entry of await listStoreFolder(store, dir)) {
    if (entry.type === "file") {
      files.set(entry.path, entry);
    }
  }
  return files;
}

/**
 * The recipe a written file was asked for by. The encoder writes PNG where JPEG was asked of an
 * image with transparency, and that PNG is the answer to the JPEG recipe.
 */
function recipeAsked(format: string, { formats, quality }: ImageConfig): string {
  const asked = format === "png" && !formats.includes("png") ? "jpeg" : format;
  return variantRecipe(asked, qualityFor(quality, asked));
}

/**
 * The stored sizes that are exactly what these settings make, or null when one is missing. Sizes of
 * another recipe or width are passed over: they belong to other settings, or to a published site.
 */
function pickSizes(stored: StoredVariants, config: ImageConfig): StoredVariant[] | null {
  const { variants, width: sourceWidth } = stored;
  const have = (format: string) => (width: number) =>
    variants.find(
      (v) => v.width === width && v.format === format && v.recipe === recipeAsked(format, config),
    );
  const widths = variantWidths(sourceWidth, config.widths);
  const picked = new Set<StoredVariant>();
  for (const format of config.formats) {
    const sizes = widths.flatMap((width) => have(format)(width) ?? []);
    const transparent = format === "jpeg" && sizes.length === 0;
    const answers = transparent ? widths.flatMap((width) => have("png")(width) ?? []) : sizes;
    if (answers.length < widths.length) {
      return null;
    }
    for (const size of answers) {
      picked.add(size);
    }
  }
  return [...picked];
}
