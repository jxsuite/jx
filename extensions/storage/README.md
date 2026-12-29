# `@jxsuite/storage`

> Attach a Jx project to a store outside its repository: an S3 bucket, a Google Drive folder or a WebDAV directory.

The specification is [specs/storage.md](../../specs/storage.md).

## Overview

Two classes, declared in `jx-extension.json`:

- **`Storage`** owns the `storage` section of `project.json`, a map of store name to definition. Its `stores` role answers one `AssetStore` (`@jxsuite/schema/asset-store`) for each, its `env` role names the variables their definitions read, and its `head` role connects a page to a store's public address early.
- **`MediaFolders`** is a content format that reads a store itself: each folder under a content type's `source` is an entry with its name, its photos and a cover.

What a site gets from it is in [External stores](https://jxsuite.com/docs/framework/site/external-stores).

Around every provider it adds what a provider must not vary:

- the **local cache** in `.cache/storage/<store>/`, whose file names are hashes and never a store's own paths;
- the **reserved area** `_jx/`, which no listing returns and no write, move or removal reaches;
- **optimized sizes**, kept in that area under names that say what they are.

## Write a provider

A provider is a class with a `connector` block of kind `storage` (specs/extensions.md §12). The block's `entrySchema` describes the provider's own keys. The class implements `StorageProvider` from `@jxsuite/storage/provider`:

- `open(connection, env)` reads the definition and answers a `StoreBackend`: `capabilities`, `list`, `stat`, `read`, `write`, `move`, `remove`, and optionally `walk`. It contacts nothing.
- `publicUrls = false` marks a service with no address fit to serve a public site.

Use `fetch` and WebCrypto only. The same module helps with the rest:

- `requireSetting`, `requireSecret` and `storeAddress` read a definition, with errors that name the store and never a secret's value.
- `sendRequest` retries a busy service, limits the wait for an answer, and refuses a redirect instead of sending credentials on.
- `parseXml` reads an XML answer.
- `testStore(provider, connection, env)` is the whole of a provider's `testConnection`.

Run `storeConformance` from `@jxsuite/storage/conformance` in the provider's own test suite. `tests/memory-provider.ts` is the smallest working provider, and [`@jxsuite/storage-s3`](../storage-s3) a complete one. A service with no address fit to serve a public site sets `publicUrls = false`, as [`@jxsuite/storage-drive`](../storage-drive) does.

## Development

```sh
bun test --isolate --coverage
```

## License

MIT
