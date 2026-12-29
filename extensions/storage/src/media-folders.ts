/**
 * The `MediaFolders` content format: a folder of a store whose subfolders are the entries
 * (specs/storage.md §8.2).
 *
 * It is how a photo library becomes pages with nothing written down: a folder's name and its
 * pictures are an entry. An `index.md` in the folder adds a body and any field the service has
 * nowhere to keep.
 *
 * @docs framework/site/external-stores
 */

import {
  cleanStorePath,
  eachStoreRequest,
  listStoreFolder,
  storeUrl,
} from "@jxsuite/schema/asset-store";
import type { AssetStore, StoreEntry } from "@jxsuite/schema/asset-store";
import type { FormatLoadOptions } from "@jxsuite/schema/format-registry";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { ContentFieldValue, ContentLoaderEntry } from "@jxsuite/schema/types";

/** The image types every browser a site is built for can show, and the names their files have. */
const SHOWN_TYPE = /^image\/(?:avif|gif|jpeg|png|svg\+xml|webp)$/;
const SHOWN_NAME = /\.(?:avif|gif|jpe?g|png|svg|webp)$/i;

/** What a service answers for a file it was told nothing about. */
const NO_TYPE = "application/octet-stream";

/** The names that make an image its folder's cover. */
const COVER = /^(?:cover|featured)$/i;

/** One picture of an entry's `photos`. */
interface Photo {
  src: string;
  name: string;
  description?: string;
}

/** By name, with the numbers in names counted: `photo 2` is before `photo 10`. */
const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A file's name as a person would say it, without the extension. */
const titleOf = (path: string) => nameOf(path).replace(/\.[a-z0-9]{1,5}$/i, "");

/** A folder's name as a URL segment, keeping the letters of every script. */
function slugOf(name: string): string {
  return name
    .normalize("NFKD")
    .replaceAll(/\p{Mark}/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replaceAll(/^-|-$/g, "")
    .normalize("NFC");
}

/** By the type the service gives, and by the name where it gives none. */
function isImage({ mediaType = NO_TYPE, path, type }: StoreEntry): boolean {
  const shown = mediaType === NO_TYPE ? SHOWN_NAME.test(path) : SHOWN_TYPE.test(mediaType);
  return type === "file" && shown;
}

function photoOf(store: AssetStore, file: StoreEntry): Photo {
  const photo: Photo = { name: titleOf(file.path), src: storeUrl(store.name, file.path) };
  const description = file.description?.trim();
  if (description) {
    photo.description = description;
  }
  return photo;
}

/**
 * A picture `index.md` names, as a page can use it: one written relative to the folder becomes its
 * URL. Anything else, and a name the folder has no picture by, is left as written.
 */
function pictureUrl(value: string, folder: string, urls: ReadonlySet<string>, store: string) {
  const relative = value.replace(/^\.\//, "");
  let decoded = relative;
  try {
    decoded = decodeURIComponent(relative);
  } catch {
    // A name with a bare "%" is that name.
  }
  const path = cleanStorePath(`${folder}/${decoded}`);
  const url = path === null ? "" : storeUrl(store, path);
  return urls.has(url) ? url : value;
}

/** The fields an `index.md` gives, its `cover` and `photos` resolved against the folder. */
function overridesOf(
  data: ContentLoaderEntry["data"],
  resolvePicture: (value: string) => string,
): ContentLoaderEntry["data"] {
  const fields = { ...data };
  if (isString(fields.cover)) {
    fields.cover = resolvePicture(fields.cover);
  }
  if (Array.isArray(fields.photos)) {
    fields.photos = fields.photos.map((photo): ContentFieldValue => {
      if (isString(photo)) {
        const src = resolvePicture(photo);
        return { name: titleOf(photo), src };
      }
      return isJsonObject(photo) && isString(photo.src)
        ? { ...photo, src: resolvePicture(photo.src) }
        : photo;
    });
  }
  return fields;
}

// oxlint-disable-next-line typescript/no-extraneous-class, unicorn/no-static-only-class -- the extension capability contract dispatches static methods on the class export named by the descriptor title (specs/extensions.md §6.1)
export class MediaFolders {
  /**
   * One entry for each folder directly under `source`, in the service's own order.
   *
   * @param {string} source - A path in the store; `""` is its root
   * @param {FormatLoadOptions} options - The host's options: `store` is the store to read
   * @returns {Promise<ContentLoaderEntry[]>}
   */
  static async load(source: string, options: FormatLoadOptions): Promise<ContentLoaderEntry[]> {
    const { excluded = () => false, loadDocument, store } = options;
    if (!store) {
      throw new Error("MediaFolders reads an external store, and was given none");
    }
    const within = (path: string) => (source === "" ? path : path.slice(source.length + 1));
    const top = await listStoreFolder(store, source);
    const folders = top.filter(({ path, type }) => type === "directory" && !excluded(within(path)));

    return await eachStoreRequest(
      folders.map((folder, order) => ({ folder, order })),
      async ({ folder, order }) => {
        const listed = await listStoreFolder(store, folder.path);
        const files = listed.filter(({ path }) => !excluded(within(path)));
        const images = files
          .filter((file) => isImage(file))
          .toSorted((a, b) => byName.compare(nameOf(a.path), nameOf(b.path)));
        const photos = images.map((image) => photoOf(store, image));
        const name = nameOf(folder.path).trim();
        const entry: ContentLoaderEntry = {
          body: null,
          data: { name },
          id: slugOf(name) || `folder-${order}`,
        };
        const { data } = entry;
        const description = folder.description?.trim();
        if (description) {
          data.description = description;
        }
        const cover = photos.find((photo) => COVER.test(photo.name)) ?? photos[0];
        if (cover) {
          data.cover = cover.src;
        }
        data.photos = photos.map((photo) => ({ ...photo }));
        data.order = order;
        if (folder.sourceId !== undefined) {
          data.sourceId = folder.sourceId;
        }

        const index = files.find(({ path }) => nameOf(path).toLowerCase() === "index.md");
        if (index && loadDocument) {
          const urls = new Set(photos.map(({ src }) => src));
          const document = await loadDocument(index);
          Object.assign(
            data,
            overridesOf(document.data, (value) => pictureUrl(value, folder.path, urls, store.name)),
          );
          if (document.$children !== undefined) {
            entry.$children = document.$children;
          }
          entry.body = document.body;
          entry._meta = { ...document._meta };
        }
        const changed = [...images, ...(index ? [index] : [])].map(({ modified }) =>
          Date.parse(modified),
        );
        const latest = Math.max(...changed.filter((time) => !Number.isNaN(time)));
        if (Number.isFinite(latest)) {
          entry._meta = {
            ...entry._meta,
            mtime: new Date(latest).toISOString().replace(/\.\d+Z$/, "Z"),
          };
        }
        return entry;
      },
    );
  }
}
