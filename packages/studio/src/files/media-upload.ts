/// <reference lib="dom" />
/**
 * Media upload core — the single path every upload surface goes through.
 *
 * Four surfaces feed it: the image field's Upload button (ui/media-picker), a file dropped on the
 * canvas (editor/file-drop-action), a file dropped on the Files tree (files/files), and the Media
 * workspace's drop zone and Upload button (media/media-library, and Add new › Media). They differ
 * only in how the destination directory is chosen; naming, collision handling, the platform call,
 * and cache invalidation are shared here.
 *
 * Destination (specs/site-architecture.md §9.1/§9.4, studio.md §9.3): a document inside a content
 * collection keeps its media co-located in `content/<collection>/images/` — the entry references it
 * file-relatively and the collection loader rewrites it to the asset mount. Everything else goes to
 * {@link DEFAULT_MEDIA_DIR}, `public/media/`, which is served from the site root as `/media/`.
 *
 * {@link replaceAsset} is the one door that writes over an existing file, and it is asked for by
 * name: the Media workspace's **Replace** (studio.md §9.3). {@link duplicateAsset} is the upload
 * core fed from the project rather than the desktop, and {@link mediaRenameRefusal} is what a new
 * name for a media file may not be.
 *
 * @docs studio/projects/media
 */

import { encodeRefPath } from "@jxsuite/schema/asset-paths";
import { errorMessage } from "@jxsuite/schema/parse";
import { getPlatform, hasPlatform } from "../platform";
import { notify } from "../services/notify";
import { invalidateUsages } from "../services/references";
import { activeTab } from "../workspace/workspace";
import { forgetVersions, noteLocalWrite, notedListing } from "./asset-versions";
import { markLocalWrite } from "./fs-events";
import { storeUrl } from "@jxsuite/schema/asset-store";
import { baseName, storeDirRef, storeFileRef } from "./media-paths";
import type { StoreDir } from "./media-paths";
import { canHoldMediaRecord, carryMediaRecord, forgetMediaRecord } from "./media-record";
import {
  addStoreFile,
  loadStoreInfo,
  readMediaBytes,
  storeUploadDir,
  writeMediaBytes,
} from "./store-files";
import { renameRefusal } from "./new-file-name";
import { IMAGE_EXTENSIONS, MEDIA_EXTENSIONS, extensionOf, mediaKind } from "./media-types";
import type { AssetKind } from "./media-types";

// ─── File classification ─────────────────────────────────────────────────────

/* The classification lives in `media-types.ts`, which imports nothing; it is re-exported here so
   every existing caller of the upload core keeps one import. */
export { IMAGE_EXTENSIONS, MEDIA_EXTENSIONS, extensionOf, isImage, mediaKind } from "./media-types";
export type { AssetKind } from "./media-types";

/** A byte count as a person reads it, for a refusal that names the limit. */
function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : Number(value.toFixed(1))} ${units[unit]}`;
}

/**
 * Whether a file is over the limit the backend DECLARES, saying so when it is. Studio must not
 * invent one: a limit it made up is a file the user cannot upload for no reason anyone can name. A
 * declared one is different, since refusing here saves the round trip and can say the number.
 */
function isTooLarge(file: File): boolean {
  const maxBytes = hasPlatform() ? getPlatform().assetCapabilities?.maxUploadBytes : undefined;
  if (maxBytes === undefined || file.size <= maxBytes) {
    return false;
  }
  notify.error(`${file.name} is too large.`, {
    detail: `This backend accepts at most ${formatBytes(maxBytes)}; that file is ${formatBytes(file.size)}.`,
    source: "Media",
  });
  return true;
}

/** What Studio itself offers, before any backend narrows it. */
const DEFAULT_ACCEPT = [
  "image/*",
  "video/*",
  "audio/*",
  ".pdf",
  ".svg",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
].join(",");

/**
 * The `accept` attribute for every upload file input.
 *
 * A backend may NARROW it by declaring `assetCapabilities.accept`; nothing widens it, because the
 * picker offering a type Studio cannot place in a document helps no one. Read as a function, not a
 * constant, because the platform is registered after this module is imported.
 *
 * @returns {string} An `<input accept>` value
 */
export function uploadAccept(): string {
  const declared = hasPlatform() ? getPlatform().assetCapabilities?.accept : undefined;
  return declared ?? DEFAULT_ACCEPT;
}

/** One successfully uploaded file. */
export interface UploadedAsset {
  /** Project-relative path written, e.g. `public/hero.jpg`. */
  path: string;
  /** The filename actually used (may carry a collision suffix). */
  name: string;
  /** The reference to write into a document `src`/prop, e.g. `/hero.jpg`. */
  ref: string;
  kind: AssetKind;
}

/** Whether a filename is project media. */
export function isMediaFile(name: string): boolean {
  return MEDIA_EXTENSIONS.has(extensionOf(name));
}

/** The font extensions, which a browser shows as a specimen rather than as a file. */
export const FONT_EXTENSIONS: ReadonlySet<string> = new Set([".woff", ".woff2", ".ttf", ".otf"]);

/**
 * What a media file IS, as the Media workspace's filters name it: one of five kinds.
 *
 * Distinct from {@link AssetKind}, which answers "what element does this become" and so has no word
 * for a font or a PDF (both become an `<a href>`). Decided by extension alone, because a file
 * already on disk carries no MIME type: a font first, then the three a browser has an element for,
 * and everything else (a PDF) is a document.
 */
export type MediaFileKind = "image" | "video" | "audio" | "font" | "document";

/** The {@link MediaFileKind} of a file, by its name. */
export function mediaFileKind(name: string): MediaFileKind {
  if (FONT_EXTENSIONS.has(extensionOf(name))) {
    return "font";
  }
  const kind = mediaKind({ name });
  return kind === "file" ? "document" : kind;
}

// ─── Destination resolution ──────────────────────────────────────────────────

/** Matches a path inside a content collection: `content/<collection>/…`. */
const CONTENT_ENTRY = /^content\/([^/]+)\//;

/**
 * Where media with no context lands: `public/media/`, referenced from the site root as `/media/…`.
 *
 * A default and not a rule (site-architecture.md §9.4): a file under any other `public/` path is
 * published and listed exactly the same. Its one definition, so the Media workspace, Add new ›
 * Media and the Library's All view cannot disagree about it.
 */
export const DEFAULT_MEDIA_DIR = "public/media";

/**
 * The directory an upload lands in when the caller doesn't name one. A document inside a content
 * collection gets `content/<collection>/images`; everything else gets {@link DEFAULT_MEDIA_DIR}.
 */
export function uploadDirFor(documentPath: string | null): string {
  const match = documentPath ? CONTENT_ENTRY.exec(documentPath.replaceAll("\\", "/")) : null;
  return match ? `content/${match[1]}/images` : DEFAULT_MEDIA_DIR;
}

/**
 * Where an upload nobody chose a folder for goes: the store the project sends its uploads to
 * (specs/storage.md §9), else {@link uploadDirFor}'s folder of the project.
 */
export function uploadDestination(documentPath: string | null): string {
  return storeUploadDir(documentPath) ?? uploadDirFor(documentPath);
}

/** A destination as a sentence names it: a project folder, or a folder of a store. */
export function uploadPlace(dir: string): string {
  const to = storeDirRef(dir);
  if (to === null) {
    return `${dir}/`;
  }
  return to.dir === "" ? `the store “${to.store}”` : `${to.dir}/ in the store “${to.store}”`;
}

/**
 * Whether `dir` is a folder {@link uploadDirFor} answers: `public/media`, or a collection's
 * `content/<collection>/images`. An upload creates these on its own, so they are the folders a
 * media delete takes away again once it has emptied them (`media/media-library.ts`).
 */
export function isUploadDestination(dir: string): boolean {
  const normalized = dir.replaceAll("\\", "/");
  return normalized === DEFAULT_MEDIA_DIR || /^content\/[^/]+\/images$/.test(normalized);
}

/**
 * The reference to write into a document for a file at `destPath`.
 *
 * `public/` is served from the site root, so its contents get a root-relative `/name`. A content
 * asset is referenced relative to the entry that owns it (`./images/name`) so the collection loader
 * rewrites it to the asset mount. Anything else is project-root relative (`./dir/name`), which is
 * how the compiler resolves a non-`/` path. A name a URL would read differently is encoded.
 */
export function assetRef(destPath: string): string {
  return encodeRefPath(unencodedAssetRef(destPath));
}

/** {@link assetRef} before any encoding. */
function unencodedAssetRef(destPath: string): string {
  const path = destPath.replaceAll("\\", "/");
  if (path.startsWith("public/")) {
    return path.slice("public".length);
  }
  const content = /^content\/[^/]+\/(.+)$/.exec(path);
  if (content) {
    return `./${content[1]}`;
  }
  return `./${path}`;
}

/**
 * `name`, then `name-1`, `name-2` and so on, with the number before the extension.
 *
 * @yields {string} The next name to try
 */
function* numberedNames(name: string): Generator<string, never> {
  yield name;
  const ext = extensionOf(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let i = 1; ; i++) {
    yield `${base}-${i}${ext}`;
  }
}

/**
 * A filename that doesn't collide with `taken`, suffixing `-1`, `-2`, … before the extension. Never
 * overwrites existing media (the previous behaviour clobbered silently). Compared without regard to
 * case: APFS and NTFS take `Hero.jpg` for `hero.jpg`, so a name that differs only in case is a name
 * that overwrites there.
 */
export function uniqueName(name: string, taken: ReadonlySet<string>): string {
  const lower = new Set([...taken].map((entry) => entry.toLowerCase()));
  const names = numberedNames(name);
  let candidate = names.next().value;
  while (lower.has(candidate.toLowerCase())) {
    candidate = names.next().value;
  }
  return candidate;
}

/** Join a directory and a filename, treating `.` (project root) as no prefix. */
export function joinDir(dir: string, name: string): string {
  const normalized = dir.replaceAll("\\", "/").replace(/\/+$/, "");
  return normalized === "." || normalized === "" ? name : `${normalized}/${name}`;
}

// ─── Cache invalidation (injected) ───────────────────────────────────────────

/**
 * Called after a batch of uploads with the directory they landed in. Injected from studio.ts so
 * this module doesn't import the media-picker / Manage / file-tree caches it needs to invalidate
 * (they all import from here) — the same injection pattern as the canvas host's drop handlers.
 */
let mediaChangedHandler: MediaChangedHandler | null = null;

/**
 * The post-upload cache invalidator. `overwritten` names a path whose bytes were replaced IN PLACE,
 * which is the one change a re-list cannot show: the listing is unchanged, so anything already
 * drawn from that path has to be drawn again (studio.md §3.4).
 */
export type MediaChangedHandler = (dir: string, overwritten?: string) => void | Promise<void>;

/** Register the post-upload cache invalidator (see {@link mediaChangedHandler}). */
export function setMediaChangedHandler(fn: MediaChangedHandler | null): void {
  mediaChangedHandler = fn;
}

/**
 * Say that the media in `dir` changed by some door other than {@link uploadAssets} — a replace, or
 * the Media workspace's delete — so every cache keyed on the listing is dropped the same way.
 */
export async function announceMediaChanged(dir: string, overwritten?: string): Promise<void> {
  await (overwritten === undefined
    ? mediaChangedHandler?.(dir)
    : mediaChangedHandler?.(dir, overwritten));
}

/** The directory part of a project path, `.` for a file at the root. */
function parentDir(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const slash = normalized.lastIndexOf("/");
  return slash > 0 ? normalized.slice(0, slash) : ".";
}

// ─── Upload ──────────────────────────────────────────────────────────────────

/**
 * What a media surface may upload: any file the media listing shows (`media`), or only pictures
 * (`image`, a picker for a field that holds one).
 *
 * A file input's `accept` narrows only the chooser; a drop carries whatever the OS hands over, and
 * `image/*` admits types (`.heic`, `.bmp`) no listing names. A surface that selects what it just
 * uploaded must not upload a file it will then fail to show.
 */
export type UploadOnly = "media" | "image";

/** The files `only` admits; the rest are named in one warning rather than written unseen. */
function keepListable(files: File[], only: UploadOnly): File[] {
  const admits = (file: File): boolean =>
    only === "image" ? IMAGE_EXTENSIONS.has(extensionOf(file.name)) : isMediaFile(file.name);
  const kept: File[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    if (admits(file)) {
      kept.push(file);
    } else {
      skipped.push(file.name);
    }
  }
  if (skipped.length > 0) {
    notify.warn(
      skipped.length === 1 ? `Skipped ${skipped[0]}` : `Skipped ${skipped.length} files`,
      {
        detail:
          only === "image"
            ? `Only images can be used here: ${skipped.join(", ")}.`
            : `Studio lists images, video, audio, PDFs and fonts as media, so ${skipped.join(", ")} would not appear in it.`,
        source: "Media",
      },
    );
  }
  return kept;
}

/** `file` as a store keeps it: no wider than the store's `maxWidth`. */
async function fitForStore(store: string, file: File): Promise<File> {
  const info = await loadStoreInfo(store);
  if (info?.maxWidth === undefined) {
    return file;
  }
  const { shrinkImage } = await import("../media/image-shrink");
  const { file: fitted, kept } = await shrinkImage(file, info.maxWidth);
  if (kept !== "") {
    notify.warn(`${file.name} was added at its full size.`, {
      detail: `The store “${store}” keeps images at most ${info.maxWidth} pixels wide. ${kept}`,
      source: "Media",
    });
  }
  return fitted;
}

/** Add files to a folder of a store, each made to fit it unless `asIs`. */
async function addToStore(
  files: readonly File[],
  to: StoreDir,
  { asIs, source }: { asIs: boolean; source: string },
): Promise<UploadedAsset[]> {
  const uploaded: UploadedAsset[] = [];
  for (const file of files) {
    try {
      const fitted = asIs ? file : await fitForStore(to.store, file);
      if (!isTooLarge(fitted)) {
        const entry = await addStoreFile(to, numberedNames(file.name), fitted);
        const path = `storage/${to.store}/${entry.path}`;
        uploaded.push({
          kind: mediaKind(file),
          name: baseName(path),
          path,
          ref: storeUrl(to.store, entry.path),
        });
      }
    } catch (error) {
      notify.error(`Could not upload ${file.name}.`, { detail: errorMessage(error), source });
    }
  }
  return uploaded;
}

/**
 * Upload files into the project, or into a store it declares, and report what landed.
 *
 * `opts.dir` names the destination explicitly (the file tree's target folder, the folder the Media
 * workspace shows); without it the destination follows the active document via
 * {@link uploadDestination}. In the project, names are made collision-free against a single listing
 * of the destination; a store is asked for each name as it is written. A file that fails to upload
 * is reported and skipped — the rest of the batch still lands.
 */
export async function uploadAssets(
  files: Iterable<File>,
  opts: {
    dir?: string;
    /** The destination holds a file already, so a listing that fails says nothing about it. */
    dirExists?: boolean;
    /** Bytes the store holds already, which are not made to fit it again. */
    asIs?: boolean;
    only?: UploadOnly;
    quiet?: boolean;
    source?: string;
    /** Writes each file instead of `uploadFile`, for a caller with a better door than an upload. */
    write?: (path: string) => Promise<{ path: string }>;
  } = {},
): Promise<UploadedAsset[]> {
  const list = opts.only === undefined ? [...files] : keepListable([...files], opts.only);
  if (list.length === 0) {
    return [];
  }
  const platform = getPlatform();
  const dir = opts.dir ?? uploadDestination(activeTab.value?.documentPath ?? null);
  const source = opts.source ?? "Media";
  const store = storeDirRef(dir);
  if (store !== null) {
    const added = await addToStore(list, store, { asIs: opts.asIs === true, source });
    await settleUploads(added, dir, opts.quiet === true);
    return added;
  }

  let taken: Set<string>;
  try {
    // The upload directory is a media directory, so its listing vouches for versions as well.
    const existing = await notedListing(() => platform.listDirectory(dir));
    taken = new Set(existing.map((entry) => entry.name));
  } catch (error) {
    if (opts.dirExists === true) {
      notify.error(`Could not write to ${dir}/.`, {
        detail: `The folder could not be read to choose a name that overwrites nothing: ${errorMessage(error)}`,
        path: dir,
        source,
      });
      return [];
    }
    taken = new Set(); // Directory doesn't exist yet — the backend mkdir -p's on write.
  }

  const uploaded: UploadedAsset[] = [];
  for (const file of list) {
    if (isTooLarge(file)) {
      continue;
    }
    const name = uniqueName(file.name, taken);
    taken.add(name);
    const requested = joinDir(dir, name);
    try {
      /* The path the backend REPORTS, not the one asked for. A store that de-duplicates by content
         hash, appends a collision suffix, or normalizes a name writes somewhere else, and the
         reference that goes into the document has to name what is really there. */
      const { path } = await (opts.write
        ? opts.write(requested)
        : platform.uploadFile(requested, file));
      // New bytes at `path`: whatever version a listing held for it no longer names them.
      forgetVersions([path]);
      uploaded.push({ kind: mediaKind(file), name, path, ref: assetRef(path) });
    } catch (error) {
      notify.error(`Could not upload ${file.name}.`, {
        detail: errorMessage(error),
        path: requested,
        source,
      });
    }
  }

  await settleUploads(uploaded, dir, opts.quiet === true);
  return uploaded;
}

/**
 * Say where a batch went and announce it. `quiet` is a caller with its own sentence: one toast per
 * write, and "uploaded" is not always it.
 */
async function settleUploads(
  uploaded: readonly UploadedAsset[],
  dir: string,
  quiet: boolean,
): Promise<void> {
  const [first] = uploaded;
  if (first === undefined) {
    return;
  }
  if (!quiet) {
    const what = uploaded.length === 1 ? first.name : `${uploaded.length} files`;
    notify.success(`Uploaded ${what} to ${uploadPlace(dir)}`);
  }
  await mediaChangedHandler?.(dir);
}

/** `bytes` as text when `writeFile` can put the same bytes back: valid UTF-8, with no BOM to lose. */
function strictUtf8(bytes: ArrayBuffer): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.startsWith("\uFEFF") ? null : text;
  } catch {
    return null;
  }
}

/**
 * What a copy of `name` is called before any collision: `hero.jpg` is `hero-copy.jpg`.
 *
 * A copy of a copy keeps counting ({@link uniqueName} adds the number) rather than growing a second
 * `-copy`, so duplicating `hero-copy.jpg` or `hero-copy-1.jpg` asks for `hero-copy.jpg` again.
 */
export function duplicateName(name: string): string {
  const stem = name.slice(0, name.length - extensionOf(name).length);
  return `${stem.replace(/-copy(?:-\d+)?$/, "")}-copy${name.slice(stem.length)}`;
}

/**
 * Copy the file at `path` to a new name beside it — **Duplicate**, in the Media workspace and the
 * Content home alike.
 *
 * Through `readFileBytes`, because `readFile` answers UTF-8: a picture read that way comes back as
 * replacement characters, and so does every non-UTF-8 byte of a text file, such as a Latin-1
 * Markdown entry from an imported site. And through {@link uploadAssets}, so a copy is named,
 * limited and announced the way any new file is and can never overwrite anything. What it copies is
 * the file on disk: a pending image edit or an unsaved change belongs to its tab and stays there.
 *
 * A backend that reports the original's own path (a store that keeps identical bytes once) made no
 * second file, which is said rather than called success.
 *
 * `document` is for a file that is usually a document, and it decides the write rather than the
 * read. Studio Cloud files every upload as a binary and answers a text read of one with a 415, so
 * an uploaded copy of a Markdown entry could never be opened. Bytes that are valid UTF-8 go through
 * `writeFile` instead, which loses nothing, since they encode back the same. Bytes that are not
 * stay an upload, and so does a file with a BOM: the dev server decodes a written body as a Fetch
 * `text()` does, which drops one.
 *
 * @param path - The file to copy.
 * @param opts - `source` names the flow in a Problem; `document` is described above.
 * @returns The copy, or `null` when none was made; the reason has been reported.
 */
export async function duplicateAsset(
  path: string,
  opts: { document?: boolean; source?: string } = {},
): Promise<UploadedAsset | null> {
  const name = path.split("/").pop() ?? path;
  const source = opts.source ?? "Media";
  let bytes: ArrayBuffer;
  try {
    bytes = await readMediaBytes(path);
  } catch (error) {
    notify.error(`Could not duplicate ${name}.`, {
      detail: errorMessage(error),
      path,
      source,
    });
    return null;
  }
  const text = opts.document === true ? strictUtf8(bytes) : null;
  const [copy] = await uploadAssets([new File([bytes], duplicateName(name))], {
    asIs: true,
    dir: parentDir(path),
    dirExists: true,
    quiet: true,
    source,
    ...(text !== null && {
      write: async (target: string) => {
        await getPlatform().writeFile(target, text);
        return { path: target };
      },
    }),
  });
  if (!copy) {
    return null;
  }
  if (copy.path === path) {
    notify.warn(`${name} was not duplicated.`, {
      detail: "The backend keeps identical files once, so it made no second file.",
      path,
      source,
    });
    return null;
  }
  notify.success(`Duplicated ${name} as ${copy.name}`);
  return copy;
}

/** Extensions that name one format, so either may stand in for the other. */
const SAME_FORMAT: readonly ReadonlySet<string>[] = [
  new Set([".jpg", ".jpeg"]),
  new Set([".tif", ".tiff"]),
];

/** Every extension that names the same format as `ext` (itself included). */
function formatSiblings(ext: string): ReadonlySet<string> {
  return SAME_FORMAT.find((group) => group.has(ext)) ?? new Set([ext]);
}

/**
 * The `accept` for a Replace of the file at `path`: its own format, and only that.
 *
 * The path is what every document names, and the server answers it with the type its EXTENSION
 * implies, so bytes of another format under it are a broken picture on every page that uses it.
 */
export function replaceAccept(path: string): string {
  return [...formatSiblings(extensionOf(path))].join(",");
}

/** Whether `file` may replace the file at `path`: the same format, by extension. */
export function canReplaceWith(path: string, file: { name: string }): boolean {
  return formatSiblings(extensionOf(path)).has(extensionOf(file.name));
}

/**
 * The refusal a new name for the media file at `path` earns, or `""` when it is usable (studio.md
 * §9.3): every entry's rename rules, and then the one only a media file has.
 *
 * @param path - The file being renamed.
 * @param value - What the reader typed.
 * @param taken - The names in the file's folder.
 */
export function mediaRenameRefusal(
  path: string,
  value: string,
  taken: ReadonlySet<string>,
): string {
  const general = renameRefusal(path, value, taken);
  if (general !== "") {
    return general;
  }
  if (!canReplaceWith(path, { name: value.trim() })) {
    return `Keep the ${extensionOf(path)} extension. A rename does not convert the file, so another extension would break it on every page.`;
  }
  return "";
}

/** `file`, or a copy of it carrying the replaced file's record (`files/media-record.ts`). */
async function withCarriedRecord(path: string, file: File): Promise<File> {
  if (!canHoldMediaRecord(path)) {
    return file;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const carried = await carryMediaRecord(path, bytes);
  return carried === bytes ? file : new File([carried], file.name, { type: file.type });
}

/**
 * Write `file`'s bytes over the existing media file at `path` — the Media workspace's **Replace**.
 *
 * The only overwrite in this module, and asked for by name (studio.md §9.3): every reference to
 * `path` keeps resolving and now shows the new bytes. Nothing about the path tells a cache that the
 * file changed, so this forgets the path's content version (§3.4) and announces the change, which
 * drops the media listing, its metadata and the usage answers derived from it.
 *
 * A backend that reports a DIFFERENT path did not replace anything: it wrote a second file beside
 * the first, and the references still name the old bytes. That is said rather than called success.
 *
 * `carry: false` is for a caller that has already carried the record into `file` itself (the Image
 * editor, which holds the replaced bytes and keeps what it writes as its next source).
 *
 * @returns Whether the bytes now at `path` are the new ones.
 */
export async function replaceAsset(
  path: string,
  file: File,
  opts: { note?: string; carry?: boolean } = {},
): Promise<boolean> {
  const name = path.split("/").pop() ?? path;
  /* An `accept` narrows only the chooser (and a backend's own picker may ignore it), so the format is
     checked here too: same path, other format, is every reference broken at once. */
  if (!canReplaceWith(path, file)) {
    notify.error(`${file.name} cannot replace ${name}.`, {
      detail: `${name} is ${extensionOf(path) || "a file with no extension"} and ${file.name} is ${extensionOf(file.name) || "a file with no extension"}. Every page that uses ${name} would get bytes its address does not describe; choose a file of the same type, or upload it as a new file.`,
      path,
      source: "Media",
    });
    return false;
  }
  const store = storeFileRef(path);
  // The Image editor's size is the one its reader chose, and it carries the record itself.
  const fitted =
    store === null || opts.carry === false ? file : await fitForStore(store.store, file);
  if (isTooLarge(fitted)) {
    return false;
  }
  /* Studio's own write, marked BEFORE it happens (§3.4): the watcher's echo of it is absorbed rather
     than reported as somebody else's change, and the path's content version is forgotten while the
     bytes are still the old ones, so no listing in flight can vouch the old version afterwards. */
  /* The file's alt text and tags describe the picture, not these bytes: where the new file has none
     of its own (a canvas re-encode never does), the old file's are written into it (§22.6). */
  const upload = opts.carry === false ? fitted : await withCarriedRecord(path, fitted);
  if (store === null) {
    markLocalWrite(path, upload);
  }
  let written: string;
  try {
    ({ path: written } = await writeMediaBytes(path, upload));
  } catch (error) {
    notify.error(`Could not replace ${name}.`, {
      detail: errorMessage(error),
      path,
      source: "Media",
    });
    return false;
  }
  forgetVersions([path, written]);
  /* The repaint key: on a host that vouches no version (`jx dev`, desktop) the URL of `path` is
     otherwise byte-identical before and after, and every image already decoded keeps the old
     pixels. Only on the path that was actually written; a second file beside it is new. */
  if (written === path) {
    noteLocalWrite(path);
    forgetMediaRecord(path);
  }
  // The answers were about the old bytes' place in the project; the place is the same, but a stale
  // "Used on" is a list the reader acts on, so it is asked again rather than trusted.
  invalidateUsages();
  await (written === path
    ? announceMediaChanged(parentDir(path), path)
    : announceMediaChanged(parentDir(path)));
  if (written !== path) {
    notify.warn(`${name} was not replaced.`, {
      detail: `The backend stored the new file as ${written}, so every reference still shows the old one.`,
      path,
      source: "Media",
      // A Problem rather than a toast: two files now exist, and the reader has a decision to make.
      tier: "problem",
    });
    return false;
  }
  /* One toast per write. A caller with something to add (the Image editor's written size) adds it
     to the message, because a toast draws its message alone: `detail` is for Problems. */
  notify.success(opts.note === undefined ? `Replaced ${name}` : `Replaced ${name}: ${opts.note}`);
  return true;
}
