/**
 * A page's social image: published at a size crawlers accept, with that size stated.
 *
 * A link preview is drawn before the image has been fetched, so Open Graph's `og:image:width` and
 * `og:image:height` let a consumer reserve the card's box (and decide between a large and a small
 * card) without downloading the picture first. A page states the image (`og:image`) and the build
 * already holds the file, so the two numbers are read from it rather than typed twice and left to
 * drift when the image is replaced (site-architecture.md §8.4.4).
 *
 * A camera original named as `og:image` is also too large for some consumers to fetch, so with
 * `images.optimize` on, a local `og:image` or `twitter:image` wider than `images.socialWidth`, or
 * in a format other than JPEG and PNG, is published as a resized derivative and the meta rewritten
 * to name it.
 *
 * Only an image the build can open is touched: one under `public/`, an extension's asset mount or
 * an external store, named by a site-absolute path or by an absolute URL under the project's own
 * `url`. A remote image, a `data:` URI, a file that does not exist and one whose header the
 * compiler cannot read are left alone, because a wrong size is worse than none. The author's own
 * `og:image:width` or `og:image:height` wins unless the build replaced the file they described.
 *
 * @docs framework/site/seo
 */

import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { extname } from "node:path";
import { getImageMetadata, variantUrl } from "./image-optimizer.ts";
import { resolveCfMeta, resolveImagePath, resolveManifest } from "./image-transform.ts";
import { isNonNullObject, isString } from "@jxsuite/schema/guards";
import { siteBasePath, withBase } from "@jxsuite/schema/asset-paths";

import type { AssetMount } from "@jxsuite/schema/asset-paths";
import type { JxHeadEntry } from "@jxsuite/schema/types";
import type { CacheManifest } from "./image-cache.ts";
import type { ImageConfig } from "./image-optimizer.ts";
import type { ImageMetaCache, StoreScope } from "./image-transform.ts";
import type { StoreFile } from "./store-media.ts";

/** What the build knows about where an image named in the head may live. */
export interface SocialImageContext {
  projectRoot: string;
  /** The project's `url`, whose origin and path an absolute `og:image` is read relative to. */
  siteUrl?: string | undefined;
  mounts: readonly AssetMount[];
  /** The project's external stores (specs/storage.md §7). */
  stores?: StoreScope | null;
  /** The image pipeline. Absent, or with `optimize` off, no image is resized. */
  images?:
    | {
        config: ImageConfig;
        /** The variant cache of the `"build"` service; null under Cloudflare. */
        cache: CacheManifest | null;
        /** The dimension memo of the Cloudflare service. */
        metaCache?: ImageMetaCache | undefined;
      }
    | undefined;
}

/** Sizes already read, keyed by the file's path, modified time and byte length. */
const sizeCache = new Map<string, { width: number; height: number } | null>();

/**
 * The size of a GIF, from the 10 bytes that carry it. The compiler's native core decodes no GIF
 * (§9.2.3), but the logical screen descriptor is two little-endian words after the signature.
 *
 * @param {string} absolute - Path to a file
 * @returns {{ width: number; height: number } | null} Null when the file is not a GIF
 */
function gifSize(absolute: string): { width: number; height: number } | null {
  const head = new Uint8Array(10);
  const fd = openSync(absolute, "r");
  try {
    if (readSync(fd, head, 0, 10, 0) < 10) {
      return null;
    }
  } finally {
    closeSync(fd);
  }
  const signature = String.fromCodePoint(...head.subarray(0, 6));
  if (signature !== "GIF87a" && signature !== "GIF89a") {
    return null;
  }
  const view = new DataView(head.buffer);
  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  return width > 0 && height > 0 ? { height, width } : null;
}

/**
 * The size of an image file as a viewer sees it, or null when the build cannot tell.
 *
 * @param {string} absolute - Path to the file
 * @returns {Promise<{ width: number; height: number } | null>}
 */
async function readSize(absolute: string): Promise<{ width: number; height: number } | null> {
  const stat = statSync(absolute);
  const key = `${absolute}:${stat.mtimeMs}:${stat.size}`;
  if (sizeCache.has(key)) {
    return sizeCache.get(key) ?? null;
  }
  let size: { width: number; height: number } | null = null;
  try {
    size = gifSize(absolute);
    if (size === null) {
      const { height, width } = await getImageMetadata(absolute);
      size = width > 0 && height > 0 ? { height, width } : null;
    }
  } catch {
    // A header the compiler cannot read (an SVG, an unknown format, no native addon) states no size.
    size = null;
  }
  sizeCache.set(key, size);
  return size;
}

/**
 * The site-absolute path a head value names, or null when it names no file the build can open.
 *
 * @param {string} value - The `og:image` content
 * @param {string | undefined} siteUrl - The project's `url`
 * @returns {string | null}
 */
function localPath(value: string, siteUrl: string | undefined): string | null {
  let path = value.trim();
  const base = siteUrl?.replace(/\/+$/, "");
  if (base && path.startsWith(`${base}/`)) {
    path = path.slice(base.length);
  }
  // `//host/x` is a scheme-relative URL and a bare `x.png` names no site path: neither is ours.
  if (!path.startsWith("/") || path.startsWith("//")) {
    return null;
  }
  path = path.split("#")[0]!.split("?")[0]!;
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  return path.split("/").includes("..") ? null : path;
}

/** The meta tags that name a social image, by `property` or `name`. */
const IMAGE_METAS = new Set([
  "og:image",
  "og:image:url",
  "og:image:secure_url",
  "twitter:image",
  "twitter:image:src",
]);
/** Sources every crawler reads, so one no wider than the cap is published as it is. */
const CRAWLER_EXTENSIONS = new Set([".jpg", ".jpeg", ".png"]);
/** Sources the build service can make a derivative of; Cloudflare reads AVIF as well. */
const BUILD_EXTENSIONS = new Set([...CRAWLER_EXTENSIONS, ".webp", ".tif", ".tiff", ".bmp"]);

/** A local file a head value names. */
interface LocalImage {
  absolute: string;
  /** Its site-absolute path, decoded. */
  path: string;
}

interface Size {
  width: number;
  height: number;
}

/** What replaces a social image: where it is published, and what is there. */
interface Derivative {
  url: string;
  /** Null when the build cannot tell without fetching the file. */
  size: Size | null;
  /** Null for a file published as it is, whose own type and size the author may have stated. */
  type: string | null;
}

const metaKey = (entry: JxHeadEntry) =>
  isNonNullObject(entry) && entry.tagName === "meta"
    ? (entry.attributes?.property ?? entry.attributes?.name)
    : undefined;

const pathOf = (entry: JxHeadEntry, context: SocialImageContext): string | null => {
  const content = entry.attributes?.content;
  return isString(content) ? localPath(content, context.siteUrl) : null;
};

function localImage(entry: JxHeadEntry, context: SocialImageContext): LocalImage | null {
  const path = pathOf(entry, context);
  if (path === null) {
    return null;
  }
  const absolute = resolveImagePath(path, context.projectRoot, context.mounts);
  return existsSync(absolute) && statSync(absolute).isFile() ? { absolute, path } : null;
}

/** Cloudflare's address for a resized copy. `target` is a site path, or a remote URL. */
function cloudflareUrl(
  target: string,
  extension: string,
  width: number,
  config: ImageConfig,
  siteUrl: string,
): string {
  const options = [
    `width=${width}`,
    `quality=${config.quality.webp ?? 80}`,
    "fit=scale-down",
    // Without a `format`, Cloudflare answers in the source's own: right for JPEG and PNG alone.
    ...(CRAWLER_EXTENSIONS.has(extension) ? [] : ["format=jpeg"]),
  ].join(",");
  const origin = siteUrl && new URL(siteUrl).origin;
  const basePath = siteUrl && new URL(siteUrl).pathname.replace(/\/+$/, "");
  return target.startsWith("/")
    ? `${origin}/cdn-cgi/image/${options}${basePath}${target}`
    : `${origin}/cdn-cgi/image/${options}/${target}`;
}

const siteBase = (context: SocialImageContext) => context.siteUrl?.replace(/\/+$/, "") ?? "";

/**
 * A social image in an external store. It is always published as a copy of its own when the
 * pipeline is on, even one within the cap: the copy is kept with the image's sizes, and its name
 * and folder say what it is, so the next build states its size without downloading the original.
 */
async function deriveStored(
  file: StoreFile,
  { media }: StoreScope,
  context: SocialImageContext,
): Promise<Derivative> {
  const { images } = context;
  const base = siteBase(context);
  const cap = images?.config.socialWidth ?? 0;
  const extension = extname(file.entry.path).toLowerCase();
  const cloudflare = images?.config.service === "cloudflare";
  const readable = BUILD_EXTENSIONS.has(extension) || (cloudflare && extension === ".avif");
  if (images?.config.optimize && cap > 0 && readable) {
    if (cloudflare) {
      const target = await media.publish(file);
      return {
        size: null,
        type: extension === ".png" ? "image/png" : "image/jpeg",
        url: cloudflareUrl(target, extension, cap, images.config, base),
      };
    }
    const { original, variants } = await media.image(file, {
      ...images.config,
      formats: ["jpeg"],
      widths: [cap],
    });
    const [variant] = variants;
    if (variant && original) {
      const { width } = variant;
      const url = variantUrl(variant.outputPath);
      return {
        size: { height: scaledHeight(original, width), width },
        type: `image/${variant.format}`,
        url: url.startsWith("/") ? `${base}${url}` : url,
      };
    }
  }
  const url = await media.publish(file);
  return { size: null, type: null, url: url.startsWith("/") ? `${base}${url}` : url };
}

/** The height the encoder gives a copy: its own rounding (`scaled_height` in `jx_media`). */
const scaledHeight = (size: Size, width: number) =>
  Math.max(1, Math.round((size.height * width) / size.width));

/**
 * The resized copy of a social image, or null when the file is published as it is: the pipeline is
 * off, the file is one it cannot read, or it is already a JPEG or PNG within the cap.
 *
 * Under the `"build"` service the copy is a variant like any other, cached and copied into `dist/`
 * with them. The encoder writes PNG where JPEG is asked of a source with transparency. Under
 * `"cloudflare"` it is a transform URL, which keeps a JPEG or PNG in its own format.
 */
async function derive(
  { absolute, path }: LocalImage,
  context: SocialImageContext,
): Promise<Derivative | null> {
  const { images } = context;
  const cap = images?.config.socialWidth ?? 0;
  if (!images?.config.optimize || cap <= 0) {
    return null;
  }
  const { cache, config } = images;
  const cloudflare = config.service === "cloudflare";
  const extension = extname(absolute).toLowerCase();
  if (!BUILD_EXTENSIONS.has(extension) && !(cloudflare && extension === ".avif")) {
    return null;
  }
  const size = await readSize(absolute);
  if (size === null || (size.width <= cap && CRAWLER_EXTENSIONS.has(extension))) {
    return null;
  }
  const width = Math.min(cap, size.width);
  const height = scaledHeight(size, width);
  const base = siteBase(context);

  if (cloudflare) {
    const { hash } = await resolveCfMeta(absolute, images.metaCache ?? new Map());
    const format = extension === ".png" ? "png" : "jpeg";
    return {
      size: { height, width },
      type: `image/${format}`,
      url: `${cloudflareUrl(variantUrl(path), extension, width, config, base)}?v=${hash}`,
    };
  }

  const manifest = await resolveManifest(
    absolute,
    path,
    { ...config, formats: ["jpeg"], widths: [cap] },
    context.projectRoot,
    cache!,
  );
  // One width in one format is one variant.
  const [variant] = manifest.variants;
  return variant
    ? {
        size: { height, width },
        type: `image/${variant.format}`,
        url: `${base}${variantUrl(variant.outputPath)}`,
      }
    : null;
}

const sizeMetas = (size: { width: number; height: number }): JxHeadEntry[] =>
  (["width", "height"] as const).map((side) => ({
    attributes: { content: String(size[side]), property: `og:image:${side}` },
    tagName: "meta",
  }));

const withContent = (entry: JxHeadEntry, content: string): JxHeadEntry => ({
  ...entry,
  attributes: { ...entry.attributes, content },
});

/**
 * Social images still written site-absolute, as addresses a crawler can fetch: it reads the tag
 * away from the page, so `/media/hero.jpg` names nothing to it. Without a project `url` there is no
 * origin to name, and the head is returned as it is.
 *
 * @param {JxHeadEntry[]} head
 * @param {string | undefined} siteUrl - The project's `url`, folder included
 * @returns {JxHeadEntry[]}
 */
export function withAbsoluteImages(head: JxHeadEntry[], siteUrl: string | undefined) {
  if (!siteUrl) {
    return head;
  }
  const { origin } = new URL(siteUrl);
  const base = siteBasePath(siteUrl);
  return head.map((entry) => {
    const key = metaKey(entry);
    const content = entry.attributes?.content;
    return isString(key) &&
      IMAGE_METAS.has(key) &&
      isString(content) &&
      content.startsWith("/") &&
      !content.startsWith("//")
      ? withContent(entry, `${origin}${withBase(base, content)}`)
      : entry;
  });
}

/**
 * The head as crawlers should read it: each local social image that needs it replaced by a resized
 * derivative, and `og:image:width` and `og:image:height` after `og:image` when the build can tell
 * them. An author's own size is kept for a file published as it is, and replaced for one that was
 * not, since it described the other file.
 *
 * @param {JxHeadEntry[]} head - The merged head
 * @param {SocialImageContext} context
 * @returns {Promise<JxHeadEntry[]>} The same array when nothing changed
 */
export async function withSocialImage(
  head: JxHeadEntry[],
  context: SocialImageContext,
): Promise<JxHeadEntry[]> {
  const derived = new Map<string, Derivative | null>();
  const replaced = new Map<JxHeadEntry, Derivative>();
  for (const entry of head) {
    const key = metaKey(entry);
    if (!isString(key) || !IMAGE_METAS.has(key)) {
      continue;
    }
    const path = pathOf(entry, context);
    const stored =
      path && (await context.stores?.media.file(variantUrl(path), context.stores.document));
    if (stored && context.stores) {
      replaced.set(entry, await deriveStored(stored, context.stores, context));
      continue;
    }
    const image = localImage(entry, context);
    if (image === null) {
      continue;
    }
    let derivative = derived.get(image.absolute);
    if (derivative === undefined) {
      derivative = await derive(image, context);
      derived.set(image.absolute, derivative);
    }
    if (derivative !== null) {
      replaced.set(entry, derivative);
    }
  }

  const card = head.findLast((entry) => metaKey(entry) === "og:image");
  const stated = head.some((entry) => /^og:image:(width|height)$/.test(String(metaKey(entry))));
  const cardCopy = card && replaced.get(card);
  let size: Size | null = cardCopy?.size ?? null;
  if (card && !cardCopy && !stated) {
    const image = localImage(card, context);
    size = image && (await readSize(image.absolute));
  }
  if (replaced.size === 0 && size === null) {
    return head;
  }

  return head.flatMap((entry) => {
    const key = metaKey(entry);
    // The author's size and type described the file that is no longer named.
    if (cardCopy?.type && (key === "og:image:width" || key === "og:image:height")) {
      return [];
    }
    if (cardCopy?.type && key === "og:image:type") {
      return [withContent(entry, cardCopy.type)];
    }
    const copy = replaced.get(entry);
    const written = copy ? withContent(entry, copy.url) : entry;
    return entry === card && size ? [written, ...sizeMetas(size)] : [written];
  });
}
