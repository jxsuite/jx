# `@jxsuite/storage` Specification

## Media and Content in an External Store: S3, Google Drive and WebDAV

**Version:** 0.1.8\
**Status:** Implemented\
**Updated:** 2026-12-30\
**License:** MIT

Companion to [extensions.md](./extensions.md), whose admission blocks and capability roles this specification builds on. It defines how a project attaches to a store outside its repository, how files in one are named, served and optimized, and how a content collection is read from one.

---

## 1. Overview

A project's media lives in its repository: every listing, upload, rename and preview is keyed on a path under `public/` or beside a content entry. That suits a brochure site and does not suit a photo library, or a folder a client manages. A **store** is a named connection to an S3 bucket, a Google Drive folder or a WebDAV directory. A project that declares one can:

1. load content collections from it (§8);
2. send media added in Studio to it, made smaller on the way if the author asks (§6.2, §9);
3. use its media anywhere a page uses media (§4, §9).

Four rules hold throughout:

- **A document never names the service.** It holds a site path (§4), so moving to another bucket, address or delivery mode edits no document.
- **Generated files are never shown as media.** Optimized sizes live in one reserved area that no listing returns (§6).
- **A store that cannot be read stops a build.** It is never read as an empty one (`extensions.md` §8).
- **The project file holds names, never secrets** (§11).

## 2. Packages

> **Status: Implemented.** `extensions/storage`, `extensions/storage-s3`, `extensions/storage-drive` and `extensions/storage-webdav`.

| Package                   | Provides                                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `@jxsuite/storage`        | `Storage`, which owns the `storage` section; `MediaFolders`, a content format (§8.2); the local cache and the reserved area's enforcement |
| `@jxsuite/storage-s3`     | The `s3` provider, for any service that speaks the S3 API                                                                                 |
| `@jxsuite/storage-drive`  | The `drive` provider                                                                                                                      |
| `@jxsuite/storage-webdav` | The `webdav` provider                                                                                                                     |

A site installs `@jxsuite/storage` and the providers it uses. A provider is a class with a `connector` block (`extensions.md` §12) whose `kind` is `"storage"`, and a third party adds one the same way. A provider reaches its service with `fetch` and WebCrypto only, with no SDK, so it runs wherever the class does.

A provider implements the operations its service has: list, stat, read (whole or a range), write, move, copy and remove. It does not implement the cache, the reserved area or optimized sizes. `Storage` wraps every provider with those, so no provider can omit or vary them.

## 3. The `storage` section

> **Status: Implemented.** `Storage` (`extensions/storage/src/Storage.class.jxn`) owns the section, checks it and answers its environment variables, and Settings draws each provider's keys.

`storage` is a map of store name to definition. A name is URL-safe (`^[a-z0-9][a-z0-9-]*$`), because it is part of every URL (§4).

```json
"storage": {
  "media": {
    "provider": "s3",
    "bucket": "acme",
    "endpoint": "https://account.r2.cloudflarestorage.com",
    "prefix": "site/",
    "accessKeyIdEnv": "S3_KEY_ID",
    "secretAccessKeyEnv": "S3_SECRET",
    "publicUrl": "https://media.acme.com",
    "delivery": "store",
    "variants": "add",
    "maxWidth": 2560,
    "uploads": true
  }
}
```

| Key         | Default   | Meaning                                                                                                                                                                                              |
| ----------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`  | required  | The `connector.provider` of an enabled class whose `kind` is `"storage"`                                                                                                                             |
| `delivery`  | `"store"` | Who serves a file to visitors: `"store"`, from `publicUrl`; or `"site"`, from a copy in the build output. A provider with no public addresses accepts `"site"` only, and that is its default (§10.2) |
| `publicUrl` | none      | The `https` address `prefix` is publicly readable at. Required by `delivery: "store"`                                                                                                                |
| `variants`  | `"add"`   | Where optimized sizes are made and kept (§6)                                                                                                                                                         |
| `maxWidth`  | none      | Widest original kept when an image is added in Studio, in pixels. Without it originals are stored as added                                                                                           |
| `uploads`   | `false`   | Whether Studio offers this store first for new media. At most one store sets it                                                                                                                      |

Every other key belongs to the provider. A provider's `connector` block carries an `entrySchema`, a JSON Schema object for its own keys, and the composed project schema (`extensions.md` §5) applies it to the entries that name that `provider`. Validation and the Settings form read the same schema. An entry that holds a key neither the section nor its provider declares is refused, so a secret pasted under a key of its own does not pass validation.

A key ending in `Env` names an environment variable. `Storage` answers each one from its `env` capability (`extensions.md` §13.2), so Studio's Environment section lists what a store needs.

`delivery: "store"` with no `publicUrl` is a build error that names the store and both remedies. The build does not choose the other mode, because that would change what the site publishes without anyone asking for it.

## 4. Store URLs

> **Status: Implemented.** The site build resolves a store URL, reserves the prefix and reports an unknown store, an editing host serves one (§9), and `@jxsuite/storage-drive` names files kept by id.

A document refers to a file in a store as `/storage/<store>/<path>`, each path segment percent-encoded, quotes and parentheses included, so that the URL can stand in a CSS `url()`. It is a site path and not a URL with a scheme of its own, because a reference with a scheme is external to every host that reads references: it would be left out of usage counts and not repaired by a rename.

- `/storage/` is reserved while the section is non-empty. A page route or a file in `public/` under the prefix of a declared store is a build error.
- A URL naming a store the project does not declare is reported as a broken reference, unless `public/storage/` holds the file it names.
- Two files in one folder may share a name in a service that keys files by id. The one created first keeps the name (the first in id order, if two were created at once), and each other one gains `~<id>` before its extension. A file added later therefore never takes a URL that a page already uses. The longer URL keeps working after the older file has gone.

## 5. The store contract

> **Status: Implemented.** `packages/schema/src/asset-store.ts`, `extensions/storage/src/store.ts` and `loadAssetStores` (`packages/compiler/src/site/asset-stores.ts`). The site build uses them for media and for content, the dev server and the desktop app for content and for Studio (§9), and the command line for the upkeep of sizes (§6.2, §6.3).

Core packages may not import an extension, so they reach a store through a capability. The section owner declares `stores`:

```
stores(sectionValue, { projectConfig, root, env, connectors }) → AssetStore[]
```

`extensions.md` §8.7 says when a host calls it.

An `AssetStore` is separate from an asset mount (`extensions.md` §8.5). A mount is a local directory answered synchronously; a store is neither.

| Member                                                                | Contract                                                                                                                                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`, `urlPrefix`, `delivery`, `variants`, `maxWidth`, `uploads`    | From the section, with defaults applied                                                                                                                                   |
| `capabilities()`                                                      | Which of `write`, `move` and `copy` the connection allows. Asked of the service, because it can depend on the folder and the account. A host offers nothing a store lacks |
| `list(dir, cursor?)`                                                  | One page of a folder's entries, and a `cursor` when there are more. Never names the reserved area                                                                         |
| `stat(path)`                                                          | One entry, or `null` when there is no such file. A failure to ask is an error, never `null`                                                                               |
| `read(path, range?)`                                                  | The file's bytes, or the part in `range`                                                                                                                                  |
| `materialize(file)`                                                   | The absolute path of a local copy of the current revision. `file` is a path, or an entry a listing answered, which spares asking about it again                           |
| `write(path, body, { ifAbsent })`, `move`, `remove`                   | Change the store. With `ifAbsent`, a name already in use is refused. The reserved area is refused always                                                                  |
| `publicUrl(path, revision?)`                                          | The address visitors load the file from, or `null` under `delivery: "site"`. A stored size needs no `revision`, because its name changes with its bytes                   |
| `derived.find`, `derived.put`, `derived.materialize`, `derived.prune` | The only way to reach the reserved area (§6)                                                                                                                              |

An entry carries `path`, `type`, `size`, `modified`, and a `revision` that changes whenever the bytes do. It carries `digest`, `mediaType`, `description` and `sourceId` (the service's own id) when the service has them.

**The cache.** Local copies live in `.cache/storage/<store>/`, each named by a hash of its path and revision. No path from a store is ever used as a local file name, which rules out a path that climbs out of the directory, two names that differ only by case, and bytes from an older revision. A build and a dev server may share the directory; a copy is written under a temporary name and renamed into place.

## 6. Optimized sizes

> **Status: Implemented.** `packages/compiler/src/site/store-media.ts` for a build, `packages/compiler/src/site/store-sizes.ts` for an editing host and the command line.

`variants` decides who makes the smaller sizes of an image and where they are kept:

| Value     | Made                                                              | Kept                |
| --------- | ----------------------------------------------------------------- | ------------------- |
| `"add"`   | When the image is added in Studio; a build makes any missing ones | In the store        |
| `"build"` | By the first build that needs them                                | In the store        |
| `"site"`  | By the build                                                      | In the build output |

### 6.1 The reserved area

> **Status: Implemented.** `extensions/storage/src/variants.ts`, filled by `packages/compiler/src/site/store-media.ts`.

Everything generated is kept under `_jx/` at the root of the store:

```
_jx/variants/<sourceKey>-<W>x<H>/<stem>-<width>-<recipe>.<format>
```

`sourceKey` identifies the original's bytes: the service's content digest where it has one, otherwise a hash of path and revision. `W` and `H` are the original's dimensions after orientation. `recipe` is a hash of the format, the quality and the encoder pipeline's version.

- **It is never listed.** `list` leaves `_jx/` out, and `write`, `move` and `remove` refuse a path inside it. The rule is enforced once, around every provider (§2), so Studio needs no rule for telling a generated size from an author's file.
- **There is no manifest.** The names say what exists, so one folder listing answers it. Two machines that write at once cannot corrupt an index, and an interrupted upload leaves only sizes to make later.
- **A size never changes.** Different bytes, or a different recipe, give a different name, so a size is stored with a one-year immutable cache lifetime.

### 6.2 On add

> **Status: Implemented.** `packages/studio/src/media/image-shrink.ts`, `makeStoreSizes` and `optimizeStore` (`packages/compiler/src/site/store-sizes.ts`), `packages/compiler/src/site/storage-command.ts`.

A PNG, JPEG or WebP image wider than `maxWidth` is made that wide in the browser before it is uploaded, keeping its alternative text, tags and focal point. One the browser cannot make smaller, such as an animated image, is added whole, and Studio says why. The original is usable as soon as it is stored. Under `variants: "add"` the host then makes its sizes, one image at a time, from the same settings and by the same code as a build, so the next build finds them all. A host that stops before they are finished, or a size that fails, is left to the next build. A host with no encoder stores the original alone.

`jx storage optimize [root] [--store <name>]` makes the sizes of files added to the store by other means, for every store the project declares or the one named. It looks in every folder, downloads only the images that lack a size, and looks each of those up again first, so an image replaced meanwhile never has the sizes of other bytes. An image the encoder cannot read is reported and passed over; a store that cannot be read, or refuses a size, ends the pass over it. A store that keeps no sizes, or that this connection cannot add files to, is an error that says so. The command fails when any image or store was left undone. Studio offers the same pass (§9).

### 6.3 Removal

> **Status: Implemented.** `prune` (`extensions/storage/src/variants.ts`), `pruneStore` (`packages/compiler/src/site/store-sizes.ts`), `packages/compiler/src/site/storage-command.ts`.

Replacing, renaming or deleting an original leaves its sizes in place, because the published site uses them until its next deploy. A build never removes one, because builds of other branches share the store. `jx storage prune [root] [--store <name>]` lists the sizes whose original is gone and that are more than 30 days old, and removes them only when run with `--yes`. Studio offers the same (§9).

The age is the size's own, because a store does not say when an original went away. So a size of an image replaced yesterday is listed too when it is old enough, and a site published before then may still use it: the command and Studio both say to publish first. A size whose age the store does not give is kept.

## 7. Build and delivery

> **Status: Implemented.** `packages/compiler/src/site/store-media.ts` and `store-focus.ts`, driven from `site-build.ts`.

|                               | `delivery: "store"`                                                            | `delivery: "site"`                                                |
| ----------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Images                        | `srcset` and `<picture>` name stored sizes; a missing one is made and uploaded | Sizes are copied from the store, or made, into the build output   |
| Other media                   | `publicUrl` address, with the revision as its query                            | Copied to `/storage/<store>/<path>` in the output when referenced |
| Fonts                         | Copied into the output                                                         | Copied into the output                                            |
| Social images                 | A resized copy, kept and served as any other size                              | A resized copy in the output                                      |
| A URL computed in the browser | A `_redirects` rule sends `/storage/<store>/*` to `publicUrl`                  | Not supported, and reported when the build can see one            |

- A reference is published wherever it is written: in a document's elements and styles, in a component's module, in the head, and in markup rendered from data. What the build writes for others to complete, such as a script, page data or a feed, keeps the store URL, which the `_redirects` rule answers under `delivery: "store"`. Under `"site"` the files such text names are copied.
- A font is copied because one from another origin needs CORS headers a bucket may not send. It goes to `/assets/`, because a host that reads `_redirects` sends all of `/storage/<store>/` to the store.
- A social image always gets a copy of its own when `images.optimize` is on, even one within `images.socialWidth` (`site-architecture.md` §8.4.4). The copy's name and folder say its size, so a later build can state it without downloading the original.
- The `_redirects` rule is temporary (302), because the address behind a store's name may change, and follows the project's own rules, `public/_redirects` included. A host that ignores the file does not answer a URL computed in the browser.
- `variants: "site"` with `delivery: "store"` serves originals from the store and sizes from the site.
- A referenced file that is not in the store is a build error naming the document and the path.
- A connection that cannot write keeps new sizes in the build output, with a warning.
- Under `images.service: "cloudflare"` (`site-architecture.md` §9.2.6) the `publicUrl` host is treated as an allowed remote source, and no sizes are stored.
- The `publicUrl` origin joins the generated Content-Security-Policy, and gets a `preconnect` through the `head` capability.
- A second build with nothing changed encodes nothing. It downloads no original of an optimized image either, on any machine, unless `variants` is `"site"`: the originals are then read again on a machine whose `.cache/` is empty.
- A build that uses more than a few files of one folder lists the folder instead of asking for each.
- An image's own focal point (`site-architecture.md` §9.2.8) is applied as a local image's is. It is read with range requests (§5) for the parts of the file that can hold it, so no photo is downloaded for it; an SVG is read whole. In a PNG it is looked for before the image data only. The answer is kept beside the build's image cache for as long as the file's revision is the same, and a store that does not answer fails the build.

## 8. Content from a store

> **Status: Implemented.** `loadStoreType` (`extensions/parser/src/content-loader.ts`) and `MediaFolders` (`extensions/storage/src/MediaFolders.class.jxn`).

A content type names a store beside its source, and `source` is then a path in that store, or the whole store when it is left out:

```json
"projects": {
  "store": { "$ref": "#/storage/media" },
  "source": "projects/",
  "format": "MediaFolders"
}
```

Every other option of a content type (`where`, `exclude`, `idField`, `route` and the rest, `parser.md` §9) means what it means for a local source, and `{locale}` in `source` names a folder of the store. The type publishes no mount of its own (`parser.md` §9.1), because the store's files have URLs already.

### 8.1 Document collections

> **Status: Implemented.**

For a format that reads documents (`Markdown`, `Csv`, JSON), the documents are copied to the cache, and the collection loads from there exactly as it loads from a local directory. Media is not copied. A relative media reference in a document, resolved against the document's own folder, becomes the store URL of the file it names, and one that names no file is reported like any broken content reference. It may leave `source`, and it may not leave the store. A relative link to a file under `source` that is not an entry becomes the file's store URL.

The copies are in `.cache/content/`, one directory for each content type and locale, at the paths the documents have in the store. Every document is fetched before the directory changes, and one the store no longer has is removed from it. Two documents whose paths differ only in letter case are an error, because some disks hold one file for both. An entry's `_meta.mtime` is the store's date for its document.

### 8.2 `MediaFolders`

> **Status: Implemented.**

A format class with `"store": true` in its `format` block (`extensions.md` §7) reads the store itself. `MediaFolders` is one. Each folder directly under `source` is one entry:

| Field         | Value                                                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | The folder's name                                                                                                                                                          |
| `description` | The folder's description, in a service that has one                                                                                                                        |
| `photos`      | The folder's images, each with `src` (a store URL), `name` (the file's name without its extension), and `description` when it has one. Ordered by name, numbers as numbers |
| `cover`       | The `src` of the image named `cover` or `featured`, or of the first. Absent in a folder with no image                                                                      |
| `order`       | The folder's position in the service's own listing                                                                                                                         |
| `sourceId`    | The service's id for the folder, in a service that has them                                                                                                                |

An image is an AVIF, GIF, JPEG, PNG, SVG or WebP file directly in the folder, by the media type the service gives and otherwise by its name.

An optional `index.md` in the folder supplies the entry's body and overrides any of these fields, so a service with no folder descriptions can still say everything the format can. Its `cover` and `photos` may name the folder's images by file name, and media in its body is resolved as §8.1 says. Its links are left as written.

The entry id is the folder's name made URL-safe, or the field `idField` names. An entry's `_meta.mtime` is the date of the newest image or `index.md` in the folder.

### 8.3 Failure

> **Status: Implemented.**

A store that cannot be read fails the load, and so does a store the project does not declare. The hosts treat either as they treat any remote source (`extensions.md` §8): a build stops, and a host an author is working in shows the last copy it loaded.

---

## 9. Studio

> **Status: Implemented.** `packages/server/src/storage-api.ts` answers for the host; `packages/studio/src/files/store-files.ts` reads and changes a file, and `packages/studio/src/media/media-backend.ts` holds the folders shown.

- **Location.** The media library and every media picker offer the project and each declared store as locations. A store is listed one folder and one page at a time, folders first, because a bucket is too large to read whole. The filters, their counts and the search answer for what has been read of the open folder, and the library says when that is part of it. **Unused** and **Missing alt text** ask about every file, so a store has neither.
- **Listing.** `mediaStoreList` (`GET /__studio/storage/list`) answers one page of one folder as `AssetStore.list` gives it, with the cursor of the next. The reserved area is never in it. It is optional: on a host without it Studio offers no stores. A store that cannot be read is an error that names the store and the reason, never an empty folder.
- **Showing a file.** The dev server, the project origin and the desktop app answer `/storage/<store>/<path>` for a declared store from a local copy, under either delivery mode, so the canvas and Studio's previews show a file at the address a document writes. A store the project does not declare falls through to `public/`. An HTML, XML or SVG file is served with a `sandbox` policy, because its bytes come from outside the project and would otherwise run on the host's origin.
- **Thumbnails.** The same address with `?thumb=<revision>` answers the smallest size stored for the image (§6), or the original when none is. The answer may be kept for good when the revision is the file's current one, and is revalidated otherwise.
- **Reading and changing a file.** `mediaStoreInfo` (`GET /__studio/storage/info`) answers a store's `capabilities`, `delivery` and `maxWidth`. `mediaStoreRead`, `mediaStoreWrite` and `mediaStoreDelete` (`GET`, `PUT` and `DELETE /__studio/storage/file`) carry a file's raw bytes, and `mediaStoreMove` (`POST /__studio/storage/move`) renames one. They are optional together: on a host without them Studio shows a store's files and changes none. A store's file never goes through the project's own file routes, which a host records as changes to the project.
- **Adding.** An upload goes to the place the library shows: a folder of a store, or the project. Where nothing is shown (a field's **Upload**, a drop on the canvas, **Add new › Media**) it goes to the store with `uploads: true` when there is one, into a folder named after the collection for a document of a content collection, and otherwise into the project. The Upload control names the destination beforehand and the confirmation names it afterwards. A name in use gains a number, and the store decides whether a name is free in the write itself, because a folder may be too large to list and others add to it. The host names the file's media type from its extension, because a store may serve the file to visitors with the type it was given.
- **Changing.** Replace, rename, duplicate, delete, the Image editor and editing alternative text and tags work on a store's files as they do on the project's, each offered only once the store has said its `capabilities` allow it. A rename keeps the file in its store and folder, never takes a name in use, and repairs every reference to the file. A replacement is made no wider than `maxWidth`; a duplicate is the bytes as they are. The focal point is not offered, because a build does not apply it (§7).
- **Alternative text and tags** are read for the selected file only: each read is a download of the original.
- **Warning.** Under `delivery: "store"` the published site uses the store's files directly, so the confirmation for a rename or a delete says that it affects the live site before the next deploy.
- **Upkeep.** A store's Settings entry offers **Optimize images** (§6.2) and **Remove unused sizes** (§6.3). `mediaStoreOptimize` (`POST /__studio/storage/optimize`) starts a pass over the store, or joins the one running, and answers at once; `mediaStoreOptimizing` (`GET` on the same path) says how far it is. The pass takes turns with the sizes of images being added, and goes on when Settings is closed. `mediaStorePrune` (`POST /__studio/storage/prune`) answers what would go for `dryRun: true` and removes it for `dryRun: false`; a request that does not say which is refused. Studio lists the images the sizes were made from and removes nothing until the author agrees. All three are optional: on a host without them Settings offers neither.
- **Testing a connection.** The Settings entry reports whether the store can be read, whether a file can be added to it, and, under `delivery: "store"`, whether visitors can read a file at `publicUrl`. The test adds one small file in the reserved area and removes it. A connection that can only read passes, and the report says so. One whose files visitors cannot read fails.

## 10. Providers

Each provider is one class in a package of its own (§2).

### 10.1 S3

> **Status: Implemented.** `extensions/storage-s3`.

Requests are signed with AWS Signature Version 4, which is one vendor's interface and so has no row in §12 (`standards.md` §2.2). `endpoint` selects any service with the S3 API, and the bucket is addressed by path. Without it the service is Amazon S3 in `region`, which is then required. `prefix` keeps the project in one folder of the bucket. The API does not say what a key may do, so a connection that cannot write is found by its first refusal. The bucket, or a CDN in front of it, must be publicly readable for `delivery: "store"`. A single-part ETag is used as the content digest; a multipart one is not a digest and is used as the revision only.

### 10.2 Google Drive

> **Status: Implemented.** `extensions/storage-drive`.

The connection is a folder, by its address or its id, and a service account whose key file is held in an environment variable, as JSON or as Base64. The folder is shared with the account's address. The account signs a JWT and exchanges it for an access token at Google's own token address, whatever address the key file names (§12).

Drive has no address suitable for serving a public site, so `delivery` is always `"site"` and `publicUrl` is refused. A service account has no storage of its own, so files can be added only to a folder on a Shared Drive. A folder in a personal Drive is read-only here: it supplies galleries and content, accepts no uploads, and keeps no optimized sizes. The connection test says which applies.

Drive keys files by id, so a path is found by listing the folders on the way to it.

- **Listings.** An editing host opens a store for every request (§9), so connections to one folder share a token and their listings within a process. A listing is used again for ten seconds. Several folders are searched in one request where Drive allows it, and one by one where it does not. A change made through the connection is laid over a listing at once, because Drive's own can be a moment behind it.
- **Names.** Two files of one name are told apart as §4 says. A character no path segment can hold, such as the `/` in `Kitchen/Bath`, becomes `-`.
- **Left out.** Google's own documents and shortcuts hold no bytes and are not listed.
- **Digest.** The MD5 checksum Drive answers is both the digest and the revision. A file's description and id are its `description` and `sourceId`.
- **Writing.** A new file's id is asked for before the file is sent, so a request made again after its answer was lost adds no second file. A file over 5 MB is sent through an upload session. A removed file goes to the trash and is not destroyed.

### 10.3 WebDAV

> **Status: Implemented.** `extensions/storage-webdav`.

The connection is a directory's URL and the names of the variables holding a user name and password, which are sent as Basic credentials. The directory must exist: the provider makes folders in it and never the directory itself. Many servers have no public address; a project on one sets `delivery: "site"`. Under `delivery: "store"` the server decides how long a visitor may keep an optimized size, because the protocol has no way to say so.

- **Listings.** A folder is listed whole, by a `PROPFIND` of depth 1. A depth of `infinity` is not asked for, because common servers refuse it. An answer that describes other addresses than the one asked for is a wrong `url`, and the error names both.
- **Revision.** The ETag, with the mark of a weak one removed, because a server may give a file changed a moment ago a weak tag and drop the mark a second later. A server that answers no ETag leaves the file's time and size.
- **Digest.** There is none, so a file that is renamed gets new optimized sizes.
- **Ranges.** A server may answer a range with the whole file, and the part is then cut from it.
- **Writing.** Folders are made on the way to a new file. Several writers may make one at once, so a refusal counts only when the folder is still not there. A name is looked up before a `PUT` that must not replace and before a `MOVE`, and both requests also carry the condition, for the servers that apply it.
- **Removing.** A folder is never sent a `DELETE` or a `MOVE`, because a server would act on everything in it.
- **Permissions.** No server says reliably what an account may do, so a connection that cannot write is found by its first refusal, as with S3 (§10.1).

## 11. Security

> **Status: Implemented.** `extensions/storage/src/http.ts` and the three providers for credentials and addresses, `packages/server/src/storage-api.ts` for the routes. `extensions/storage-s3/tests/site-build.test.ts` builds a site from a bucket whose names and descriptions hold markup and `${`.

- The section holds the names of environment variables. A definition that holds a secret's value is refused by its schema (`extensions.md` §13).
- Secrets are read from the host's `env`, are never written to the build output or the cache, and are left out of every error message and backend answer.
- An address in a definition is `https`. A dev or desktop host also accepts `http` on a loopback address, for a local server. Credentials are not sent on to another origin when a server redirects.
- Text from a store (names, descriptions, documents) is content. It is escaped wherever it is rendered, and never treated as markup unless its format is a document format. A `${` in it is never a template (`compiler.md` §2.2), so a store cannot make a build or a page run code.
- The dev server's store routes act only on stores the open project declares, addressed by name, and never on an address from the request.

## 12. Standards Alignment

External standards this specification binds itself to. Vocabulary and cell grammar: [`standards.md`](./standards.md).

| Standard                                           | Class       | Binds | Evidence                                                                                                                                          | Note                                                                                                                                                                                                      |
| -------------------------------------------------- | ----------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [RFC 4918](https://www.rfc-editor.org/rfc/rfc4918) | **Subset**  | §10.3 | extensions/storage-webdav/src/WebDAV.class.jxn, extensions/storage-webdav/src/multistatus.ts, extensions/storage-webdav/tests/multistatus.test.ts | As a client: PROPFIND, MKCOL, MOVE and multistatus answers. COPY, PROPPATCH and locking are not used.                                                                                                     |
| [RFC 7523](https://www.rfc-editor.org/rfc/rfc7523) | **Subset**  | §10.2 | extensions/storage-drive/src/service-account.ts, extensions/storage-drive/src/client.ts, extensions/storage-drive/tests/drive.test.ts             | The authorization grant (§2.1) only, signed with RS256. A service account exchanges the assertion for an access token; client authentication by JWT (§2.2) is not used.                                   |
| [RFC 7617](https://www.rfc-editor.org/rfc/rfc7617) | **Adopted** | §10.3 | extensions/storage-webdav/src/WebDAV.class.jxn, extensions/storage-webdav/tests/webdav.test.ts                                                    | A WebDAV connection sends its credentials in UTF-8, over `https` or to this machine, without waiting to be challenged.                                                                                    |
| [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110) | **Subset**  | §5    | extensions/storage-s3/src/S3.class.jxn, extensions/storage-webdav/src/WebDAV.class.jxn, extensions/storage/src/conformance.ts                     | A range read is a `Range` request for one range, and `ifAbsent` looks the name up and then sends `If-None-Match: *`, because some services ignore the condition. Other conditional requests are not used. |

## Changelog

- **0.1.8** (2026-12-30) — §6.2 jx storage optimize and a Settings action make the sizes of images added outside Studio; §6.3 jx storage prune and a Settings action list unused sizes and remove them when confirmed; §9 the routes behind both; §11 a ${ in a store's text is never a template.
- **0.1.7** (2026-12-30) — §10.3 a WebDAV directory is a storage provider: Basic credentials over https, folders listed whole, no digest, and folders never removed or moved; §2 the four packages are built.
- **0.1.6** (2026-12-30) — §10.2 Google Drive is a storage provider: a folder shared with a service account, read-only in a personal Drive, always copied into the site; §4 the oldest of two files with one name keeps it, and a longer name keeps working after the older file has gone; §9 the host gives an added file's media type by its extension.
- **0.1.5** (2026-12-30) — §9 Studio adds files to a store and changes them, over the info, file and move routes; an upload goes where the library looks, else to the store that takes uploads; §6.2 an added image is made no wider than maxWidth and its sizes are made by the host.
- **0.1.4** (2026-12-30) — §9 Studio lists a declared store in the media library and every picker, one folder and page at a time, and the dev server, project origin and desktop app answer /storage/<store>/<path>, with a stored size for a thumbnail; §5 which hosts read a store.
- **0.1.3** (2026-12-30) — §8 a content type names a store: documents are loaded from local copies with their media as store URLs, and MediaFolders makes an entry of each photo folder; a cover may be named featured, a photo's name has no extension, index.md may name the folder's images by file name; §5 materialize takes a listed entry.
- **0.1.2** (2026-12-30) — §4, §6.1 and §7: the site build publishes store URLs, keeps optimized sizes in the store, and serves or copies files as delivery says; a social image is a stored size and not a copied file.
- **0.1.1** (2026-12-30) — §7 an image's own focal point is applied to a store's image, read without downloading it; every section is Implemented.
- **0.1.0-draft** (2026-12-26) — A project attaches to an S3, Google Drive or WebDAV store: the storage section, store URLs, the store contract, the reserved area for optimized sizes, delivery, content collections and Studio.

---

_`@jxsuite/storage` Specification v0.1.8_
