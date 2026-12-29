---
status: ready
disposition: implement
claims:
  - storage.md#2
  - storage.md#3
  - storage.md#4
  - storage.md#5
  - storage.md#6
  - storage.md#7
  - storage.md#8
  - storage.md#9
  - storage.md#10.2
  - storage.md#10.3
  - storage.md#11
requires: []
gaps:
  - storage-conditional-write
  - storage-drive-jwt
  - storage-webdav
  - storage-webdav-basic
workspaces:
  - packages/schema
  - packages/protocol
  - packages/compiler
  - packages/server
  - packages/desktop
  - packages/studio
  - extensions/parser
size: L
---

# A project attaches to an S3 bucket, a Google Drive folder or a WebDAV server for its media and content

## Context

`storage.md` §2 to §5, §9 and §11 are `Partial`, §10.1 is `Implemented` and the rest is `Pending`. Today a project's media can only live in its repository: listing, upload, rename and preview are keyed on a path under `public/` or beside a content entry (`packages/studio/src/files/media-paths.ts`, `packages/studio/src/ui/media-picker.ts`), and an asset mount is strictly a local directory resolved synchronously (`packages/schema/src/asset-paths.ts`).

A site built on this repository already needed a one-off extension to build its project pages from a Drive folder, and met three gaps. No `env` or `root` reached a remote loader; a failed remote load became an empty collection; and downloads had to be written into `public/`. The first two are closed (`extensions.md` §8).

## Outcome

- `storage.md` §2 to §11 → Implemented, and the spec graduates.
- `@jxsuite/storage`, `@jxsuite/storage-s3`, `@jxsuite/storage-drive` and `@jxsuite/storage-webdav` ship.
- The four `storage-` standards gaps close.

## Decisions

- **Decided:** files are served from the store by default, because copying a large library into every deploy is what a store is meant to avoid. Drive always copies into the site.
- **Decided:** the dev server and the desktop app come first, and cloud Studio follows under a plan of its own.
- **Decided:** Drive connects by service account. An API key reads public folders only and cannot add files, and Google sign-in needs a hosted callback.
- **Decided:** visitor uploads are a separate plan, because they need a server mount and abuse limits that nothing here needs.
- **Decided:** the connection is a project section and not page state, because one store serves the whole project.
- **Decided:** documents hold `/storage/<store>/<path>`. `classifyRef` (`packages/protocol/src/ref-paths.ts`) treats any scheme as external, so a `storage:` reference would drop out of usage counts and renames.
- **Decided:** `AssetStore` is separate from `AssetMount`. Making every mount consumer asynchronous would touch the canvas for no gain to mounts.
- **Decided:** optimized sizes have no manifest. The names carry what an index would, and an index is what two writers corrupt.

## Implementation

- **Contract.** `packages/schema/src/asset-store.ts` (new), the `stores` role in `format-registry.ts`, `entrySchema` on the connector block composed by `provider` in `project-schemas.ts`.
- **Build.** `resolveVariants` (`packages/compiler/src/site/image-transform.ts`) gains a store branch before `shouldSkip` that answers the existing `ResolvedVariants`, so markup code is unchanged. `variantUrl` stops encoding the scheme of an absolute URL. `variantHash` (`image-optimizer.ts`) splits so its format, quality and `PIPELINE_VERSION` part is the reusable `recipe`. `csp.ts`, `social-image.ts` and the `_redirects` writer learn the store's origin.
- **Content.** `extensions/parser/src/content-loader.ts` accepts `store`, mirrors documents into the cache and runs its directory loader over the mirror.
- **Server.** `/__studio/storage/*` in `STUDIO_ROUTES`, shared by the dev and desktop servers; `serveProjectFile` answers `/storage/` through `materialize`; `refactor/{mounts,find-refs,apply}.ts` accept store targets.
- **Studio.** An optional `mediaStores` platform member. It must not go through `uploadFile`, because `plainWriteRoute` (`packages/studio/src/platform.ts`) turns those calls into project-state writes for files the project does not hold. One new module, `media/media-backend.ts`, is where upload, replace, duplicate, rename, delete and alternative-text writes branch; the favicon upload and `media-record.ts` move onto it. Shrinking reuses `media/image-bake.ts` and `media/image-recipe.ts`. The Test button in `panels/data-grid.ts`, hard-coded to `connections` and `data`, is generalized.
- **Per package.** `bunfig.toml`, README, `release-please-config.json`, `.release-please-manifest.json`, `packages/catalog/catalog.json`, `docs/extending/extensions/first-party.md` and `bun.nix`, as the commerce providers do. `@jxsuite/storage` and `@jxsuite/storage-s3` are `"private": true` until ST1.5, because a site can do nothing with them before then. That slice removes the flag and adds their release-please entries, catalogue entry, first-party docs section, docs pages and `@docs` tags.

## Tests

- One conformance suite, run against an in-memory provider and every real one: paging, conditional write, move, ranges, and that no listing names `_jx/`.
- AWS's published Signature Version 4 vectors; the Drive JWT against a fixed key; WebDAV multistatus answers recorded from Nextcloud and Apache.
- Build snapshots for both delivery modes. A second build makes no encode and downloads no original, and an unreachable store fails the build.
- No secret value appears in the output, a route's answer or a log.

## Specs & docs

- Each slice moves the markers it closes and records a `storage.md` release; `extensions.md` §8 gains the `stores` role and §12 the `storage` kind and `entrySchema` in the slice that builds them.
- Docs pages for stores, for each provider's setup and limits, and for writing a provider, with `docs/nav.json` entries.

## Acceptance

- With a local S3 server (Garage): add a store in Settings, test it, and drop a 6000 pixel photo on the canvas. The stored original is at most `maxWidth` wide, its sizes are under `_jx/variants/`, and the picker shows one item.
- Build and preview: `<picture>` names the public address. After the photo is replaced, the earlier build still displays.
- A rename in Studio repairs every reference. `delivery: "site"` builds with no document edited.
- The same against an R2 bucket, a Nextcloud server and a Shared Drive.
- The site with the one-off Drive extension builds the same pages at the same URLs on `storage-drive`.

## Slices

| Slice  | Scope                                                                                                   | Claims         | State |
| ------ | ------------------------------------------------------------------------------------------------------- | -------------- | ----- |
| ST1.1  | The specification and this plan                                                                         | none           | done  |
| ST1.2  | `env` and `root` reach capabilities, and a failed remote load fails the build (`extensions.md` §8)      | none           | done  |
| ST1.3  | `AssetStore`, the `stores` role, `entrySchema`; `@jxsuite/storage` with the cache and the reserved area | §2, §3, §4, §5 | done  |
| ST1.4  | `storage-s3`, the connection test and the Settings section                                              | §10.1          | done  |
| ST1.5  | Build: stored sizes, both delivery modes, redirects, CSP                                                | §6.1, §7       | open  |
| ST1.6  | Content: `store` on a content type, document mirroring, `MediaFolders`                                  | §8             | open  |
| ST1.7  | Studio browsing: routes, `mediaStores`, library, picker, thumbnails, canvas                             | §9             | open  |
| ST1.8  | Studio writing: destination, shrinking, background sizes, replace, rename, delete, usage                | §6.2, §9       | open  |
| ST1.9  | `storage-drive`, and the site with the one-off extension moved onto it                                  | §10.2          | open  |
| ST1.10 | `storage-webdav`                                                                                        | §10.3          | open  |
| ST1.11 | `jx storage optimize` and `prune`, with their Settings actions; the closing pass over §11               | §6.3, §11      | open  |
