/**
 * Asset references, resolved for the canvas — the PURE half.
 *
 * Separate from `asset-refs.ts` for one reason, and it is a hard one: this module runs **inside the
 * canvas iframe**, which is a deliberately dependency-light bundle. `asset-refs.ts` reaches the
 * open project, the active tab and the registered platform, and importing any of that from the
 * iframe drags the entire editor shell in behind it. The build gate caught exactly that.
 *
 * So the split is by REALM, not by taste: everything here is a pure function of its arguments, and
 * everything that has to ask the running editor a question lives next door.
 *
 * A document names media in one of two shapes, and neither is a URL the canvas can use as written.
 *
 * A content entry references media relative to ITSELF — `![](./images/hero.png)` — so the file
 * reads correctly in a plain markdown editor and so collections sourced outside the project root
 * still reach their media (specs/site-architecture.md §9.3). On the built site the collection
 * loader rewrites those refs onto the content type's asset mount,
 * `/content/<type>/images/hero.png`. Studio opens an entry as a STANDALONE document, so that loader
 * never runs.
 *
 * A page references media by SITE URL — `/hero.jpg` — which is a file the project tree calls
 * `public/hero.jpg`. That works wherever the canvas is hosted by something that serves the site's
 * own URL space, which is what the dev server and the desktop loopback both are.
 *
 * {@link AssetContext} is the host's answer to "which of those two do you serve", and
 * {@link resolveAssetRef} is the whole of the resolution:
 *
 * - `"site"` — the origin already answers site URLs, so only the content-mount mapping is missing.
 *   This is what desktop and `jx dev` have always done, and the default when a host says nothing.
 * - `"repo"` — nothing answers a site URL, and the host serves PROJECT PATHS under a base instead.
 *   Every reference resolves to the file it names and is rebased onto that base. The mount detour
 *   disappears: a content entry's `./images/hero.png` is already `content/posts/images/hero.png`, a
 *   real path the host can serve.
 *
 * The SOURCE document is never touched in either case: the authored ref is what gets serialized
 * back to disk, and the properties panel shows the author what they wrote.
 *
 * One deliberate divergence from the content loader: it declines to rewrite a ref whose target does
 * not exist (`existsSync`), leaving an unresolvable path alone rather than changing its meaning.
 * The browser has no filesystem, so this resolves optimistically. A missing file is broken either
 * way; pointing at the URL the built site would have attempted is the more informative failure.
 *
 * @docs studio/projects/media
 */

import {
  assetUrlFor,
  CONTENT_SECTION_KEY,
  encodeProjectPath,
  isNonRelativeRef,
  joinProjectPath,
  LOCALE_PLACEHOLDER,
  projectPathForRef,
  SAFE_CONTENT_TYPE_NAME,
  splitRefSuffix,
} from "@jxsuite/schema/asset-paths";
import type { AssetLane, AssetMount } from "@jxsuite/schema/asset-paths";
import { isString } from "@jxsuite/schema/guards";
import type { AssetSpace, ContentSectionEntry } from "../types";

/* The content namespace, the URL-safe name test and the `{locale}` token come from
   `@jxsuite/schema/asset-paths`, the one module both this browser-side resolver and the parser
   extension's content loader may import: the loader reads the filesystem, and it is an extension,
   which core may not import. Re-exported so Studio's content modules keep one local import. */
export { LOCALE_PLACEHOLDER } from "@jxsuite/schema/asset-paths";

/**
 * Everything the canvas needs to resolve one reference, as PLAIN DATA.
 *
 * Plain data because it has to cross a realm. The resolver itself is a function and cannot be
 * posted into the canvas iframe, so the parent posts this beside the render document and the iframe
 * builds the resolver from it locally.
 */
export interface AssetContext {
  /** What the canvas ORIGIN answers for a site URL — the platform's `assetSpace`, defaulted. */
  space: AssetSpace;
  /**
   * Base URL under which the host serves PROJECT PATHS. Required by `"repo"` and inert without it:
   * a host that declares repo space and no base has told us its site URLs are wrong without telling
   * us what is right, and inventing an answer there would be worse than leaving the ref alone.
   */
  fileBaseUrl?: string | undefined;
  /** Project-relative directory of the document being rendered (`""` at the project root). */
  documentDir: string;
  /** Project-relative asset mounts that apply to this document. */
  mounts: AssetMount[];
  /**
   * The resolution order for a site-absolute URL.
   *
   * `BUILD_LANES` by default, and that is the deliberate answer rather than an omission: with no
   * filesystem to probe, a lane list has to collapse to ONE candidate, and the one that makes the
   * preview agree with the deployed site is the build's. See `DEV_SERVER_LANES` for the order the
   * editing servers actually use, and why the two differ.
   */
  lanes: readonly AssetLane[];
  /**
   * Content versions by normalized project path, for repo-space URLs (`?v=<version>`, see
   * {@link withVersion}). Only paths the backend vouches for appear; a path absent here resolves
   * unversioned, exactly as before versions existed.
   */
  versions?: Readonly<Record<string, string>> | undefined;
  /**
   * Studio's own repaint keys by normalized project path, appended as `?r=<key>` in BOTH spaces
   * (see {@link withRevision}). A path appears only after Studio itself wrote its bytes.
   */
  revisions?: Readonly<Record<string, string>> | undefined;
}

/**
 * `url` with `v=<version>` in its query — appended to an existing query, inserted before any
 * `#fragment`, and replacing every `v` parameter the URL already had. The host reads ONE `v`, and
 * it decodes the key to find it (`URLSearchParams.get("v")` returns the FIRST match), so when
 * Studio appends its own, an authored `v` — `?v=2`, `?v`, or a percent-encoded `?%76=…` — is
 * dropped by its DECODED name rather than left to shadow it.
 *
 * With no version the URL comes back EXACTLY as given, authored `v` and all: an unversioned
 * reference keeps working precisely as it did before versions existed. That is safe because a host
 * may answer a `v` immutably only when it is a version the host issued, with exactly the bytes it
 * names (specs/studio.md §3.4), so an authored cache-buster like `?v=2` gets the ordinary
 * revalidating response. A version that is not a non-empty string is no version.
 *
 * The version is opaque and equal versions mean identical bytes, so a host that recognizes it may
 * answer the URL with an immutable cache lifetime (specs/studio.md §3.4).
 *
 * @param {string} url - A URL, absolute or relative
 * @param {string | undefined} version - The file's content version, if any
 * @returns {string} The versioned URL
 */
export function withVersion(url: string, version: string | undefined): string {
  return withParam(url, "v", version);
}

/**
 * `url` with `r=<revision>` in its query: Studio's own repaint key for a path it has just written
 * (specs/studio.md §3.4). Same placement rules as {@link withVersion}, and a different name on
 * purpose: `v` is a version the HOST issued and may answer immutably, and this is a token Studio
 * minted, which never may be. It exists because an unversioned URL is byte-identical before and
 * after an in-place overwrite, so without it a decoded `<img>` keeps the old pixels.
 *
 * @param {string} url - A URL, absolute or relative
 * @param {string | undefined} revision - The path's repaint key, if Studio holds one
 * @returns {string} The URL carrying the key
 */
export function withRevision(url: string, revision?: string): string {
  return withParam(url, "r", revision);
}

/** `url` with one `name=value` query parameter, replacing every `name` it already had. */
function withParam(url: string, name: "v" | "r", value: string | undefined): string {
  if (!isString(value) || value === "") {
    return url;
  }
  const hashAt = url.indexOf("#");
  const fragment = hashAt === -1 ? "" : url.slice(hashAt);
  const beforeHash = hashAt === -1 ? url : url.slice(0, hashAt);
  const queryAt = beforeHash.indexOf("?");
  const base = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
  const parts = queryAt === -1 ? [] : beforeHash.slice(queryAt + 1).split("&");
  const kept = parts.filter((part) => part !== "" && !namesKey(part, name));
  kept.push(`${name}=${encodeURIComponent(value)}`);
  return `${base}?${kept.join("&")}${fragment}`;
}

/** Whether one `key[=value]` query part's key decodes to `name`, the way `URLSearchParams` reads it. */
function namesKey(part: string, name: string): boolean {
  const eq = part.indexOf("=");
  const key = eq === -1 ? part : part.slice(0, eq);
  if (key === name) {
    return true;
  }
  if (!key.includes("%")) {
    return false;
  }
  try {
    return decodeURIComponent(key) === name;
  } catch {
    // A malformed escape decodes to itself under `URLSearchParams`, which is never a bare `v`.
    return false;
  }
}

/**
 * The version `versions` holds for `path`, or undefined. Own keys only: the map is a plain object
 * (and a structured clone of one inside the canvas iframe), so a path named `constructor` or
 * `__proto__` would otherwise read a member of `Object.prototype` as its version.
 */
function ownVersion(
  versions: Readonly<Record<string, string>> | undefined,
  path: string,
): string | undefined {
  if (!versions || !Object.hasOwn(versions, path)) {
    return undefined;
  }
  const version: unknown = versions[path];
  return isString(version) ? version : undefined;
}

/**
 * The asset mount for the content type that owns `documentPath`, or null when the document is not a
 * directory-backed content entry.
 *
 * Only in-project sources can match: an entry Studio can address project-relatively is by
 * definition inside the project, and a source pointing elsewhere (`../../docs`) names files the
 * file tree cannot reach in the first place.
 *
 * @param {string | null | undefined} documentPath - Project-relative path of the open document
 * @param {Record<string, ContentSectionEntry | null | undefined> | null | undefined} content
 *   Project.json `content`
 * @param {readonly string[]} [locales] - Canonical locale tags, for `{locale}` sources
 * @returns {AssetMount | null} The mount, project-relative
 */
export function contentMountFor(
  documentPath: string | null | undefined,
  content: Record<string, ContentSectionEntry | null | undefined> | null | undefined,
  locales: readonly string[] = [],
): AssetMount | null {
  if (!documentPath || !content) {
    return null;
  }
  const path = documentPath.replaceAll("\\", "/").replace(/^\.\//, "");
  let best: AssetMount | null = null;
  const consider = (dir: string, urlPrefix: string): void => {
    if (path.startsWith(`${dir}/`) && (!best || dir.length > best.dir.length)) {
      best = { dir, urlPrefix };
    }
  };
  for (const [name, def] of Object.entries(content)) {
    if (!def?.source || def.store !== undefined || !SAFE_CONTENT_TYPE_NAME.test(name)) {
      continue;
    }
    const dir = normalizeSource(def.source);
    // A single-file source is not a collection directory — its siblings are not its assets.
    if (dir === "" || dir.startsWith("..")) {
      continue;
    }
    if (dir.includes(LOCALE_PLACEHOLDER)) {
      const mount = localeMountFor(path, dir, name, locales);
      if (mount) {
        consider(mount.dir, mount.urlPrefix);
      }
      continue;
    }
    if (/\.[a-z0-9]+$/i.test(dir)) {
      continue;
    }
    consider(dir, `/${CONTENT_SECTION_KEY}/${name}`);
  }
  return best;
}

/**
 * The mount for ONE locale of a `{locale}` source — the locale being whichever one `path` is in.
 *
 * A localized content type is N directories, not N content types, and each publishes separately at
 * `/content/<type>/<locale>` so a French post's `./hero.png` and its English translation's cannot
 * collide at one URL. The content loader picks the directory by probing the disk (`localeSource`);
 * Studio has no disk, so it reads the locale out of the document path it was given and checks that
 * against the project's declared tags. That is not a weaker test — the path IS the file, so the
 * only question left is whether its directory is a locale the project declares.
 *
 * Matched case-insensitively, for the same reason the loader does: two writers name that directory
 * and they differ. A project that declared `fr-CA` most likely typed `fr-CA/`, while Studio creates
 * `fr-ca/` because a page directory becomes a URL and the site's URLs are lowercase. The mount's
 * `dir` is the spelling on disk and its `urlPrefix` is the CANONICAL tag, exactly as the loader
 * publishes it.
 */
function localeMountFor(
  path: string,
  source: string,
  name: string,
  locales: readonly string[],
): AssetMount | null {
  const cut = source.indexOf(LOCALE_PLACEHOLDER);
  const head = source.slice(0, cut);
  const tail = source.slice(cut + LOCALE_PLACEHOLDER.length);
  if (!path.startsWith(head)) {
    return null;
  }
  const segment = path.slice(head.length).split("/")[0] ?? "";
  if (segment === "" || !SAFE_CONTENT_TYPE_NAME.test(segment)) {
    return null;
  }
  const canonical = locales.find((tag) => tag.toLowerCase() === segment.toLowerCase());
  if (canonical === undefined || !SAFE_CONTENT_TYPE_NAME.test(canonical)) {
    return null;
  }
  const dir = `${head}${segment}${tail}`.replace(/\/+$/, "");
  return { dir, urlPrefix: `/${CONTENT_SECTION_KEY}/${name}/${canonical}` };
}

/** Strip `./` and any trailing slash from a configured `source`, the way collectionDirs does. */
function normalizeSource(source: string): string {
  return source.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

/**
 * The URL the canvas should load for one authored reference, or null to leave it as written.
 *
 * Null is not a failure — it is most of the answers. An absolute URL, a `data:` URI, a `${…}`
 * template that did not resolve to a project file, a `../` escape out of the collection: each one
 * already means what it says, and changing it would be the bug.
 *
 * @param {string} value - The reference as the author wrote it
 * @param {AssetContext | null} ctx - The host's asset context, or null for no resolution at all
 * @returns {string | null} The URL to load, or null to leave `value` untouched
 */
export function resolveAssetRef(value: string, ctx: AssetContext | null): string | null {
  if (!ctx || value === "") {
    return null;
  }
  if (ctx.space === "repo") {
    if (!ctx.fileBaseUrl) {
      return null;
    }
    const path = projectPathForRef(value, ctx.documentDir, ctx.mounts, ctx.lanes);
    if (path === null) {
      return null;
    }
    const { suffix } = splitRefSuffix(value);
    return withRevision(
      withVersion(
        `${ctx.fileBaseUrl}${encodeProjectPath(path)}${suffix}`,
        ownVersion(ctx.versions, path),
      ),
      ownVersion(ctx.revisions, path),
    );
  }
  const [mount] = ctx.mounts;
  const mounted = mount ? mountedRefFor(value, ctx.documentDir, mount) : null;
  /* In site space a reference is otherwise left as written, which after an in-place overwrite is
     the same string naming new bytes. So a path Studio has just written gets its repaint key here
     too, on the mounted URL or on the reference as written. The lane lookup only runs when Studio
     holds a key at all, which on most sessions is never. */
  const revision = siteRevision(value, ctx);
  return revision === undefined ? mounted : withRevision(mounted ?? value, revision);
}

/** The repaint key for the project file a site-space reference names, or undefined. */
function siteRevision(value: string, ctx: AssetContext): string | undefined {
  if (!ctx.revisions || Object.keys(ctx.revisions).length === 0) {
    return undefined;
  }
  const path = projectPathForRef(value, ctx.documentDir, ctx.mounts, ctx.lanes);
  return path === null ? undefined : ownVersion(ctx.revisions, path);
}

/**
 * The mounted URL for one content-relative reference, or null to leave it as written. A ref is
 * rewritten only when it is relative and lands inside the collection directory — anything else (an
 * absolute URL, a project-root path, a bound template, a `../` escape out of the collection) keeps
 * the meaning it already had.
 */
export function mountedRefFor(value: string, entryDir: string, mount: AssetMount): string | null {
  if (isNonRelativeRef(value)) {
    return null;
  }
  const { path: bare, suffix } = splitRefSuffix(value);
  let decoded: string;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    return null;
  }
  const target = joinProjectPath(entryDir, decoded);
  if (target === null) {
    return null;
  }
  const url = assetUrlFor([mount], target);
  if (!url) {
    return null; // Outside the collection — not the mount's to publish.
  }
  return `${url}${suffix}`;
}
