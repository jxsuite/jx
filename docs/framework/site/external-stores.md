---
title: "External stores"
description: "Keep a site's photos and files in an S3 bucket instead of the repository, use them anywhere on the site, and let the build make and keep their sizes."
spec:
  - storage.md#3
  - storage.md#4
  - storage.md#6.1
  - storage.md#7
  - storage.md#10.1
code:
  - extensions/storage/src/storage.ts
  - extensions/storage-s3/src/s3.ts
  - packages/compiler/src/site/store-media.ts
---

# External stores

A site's media normally lives in the project, under `public/` or beside the content that uses it. A large photo library doesn't belong in a repository. The `@jxsuite/storage` extension connects the project to a **store** outside it, and pages use the store's files as if they were the site's own.

Today a store is an S3 bucket: Amazon S3, Cloudflare R2, Backblaze B2, or any other service with the S3 API.

:::doc-warning
Studio connects a store and tests the connection, but doesn't list a store's files in the media library yet, and its canvas can't show them. Add files with your storage service's own tools and write their addresses by hand. The built site shows them.
:::

## Enable the extensions

Add both packages to the project and list them in `extensions`:

```json
{
  "extensions": ["@jxsuite/parser", "@jxsuite/storage", "@jxsuite/storage-s3"]
}
```

## Declare a store

Each entry of `storage` is one store. You choose its name:

```json
{
  "storage": {
    "media": {
      "provider": "s3",
      "bucket": "acme",
      "endpoint": "https://ACCOUNT.r2.cloudflarestorage.com",
      "prefix": "site/",
      "accessKeyIdEnv": "S3_KEY_ID",
      "secretAccessKeyEnv": "S3_SECRET",
      "publicUrl": "https://media.example.com/site"
    }
  }
}
```

- `endpoint` is the service's S3 address. Leave it out for Amazon S3 and set `region` instead.
- `prefix` keeps the project's files in one folder of the bucket. Leave it out to use the whole bucket.
- `accessKeyIdEnv` and `secretAccessKeyEnv` are the **names** of the variables that hold the key. The values never go in the project file. Put them in `.dev.vars` on your machine and in your build host's settings. See [Environment variables and secrets](/docs/framework/site/environment).
- `publicUrl` is the address visitors can read the same files at. With a `prefix`, it includes that folder.

You can do the same in Studio, under **Settings › Storage**. **Test Connection** says whether the store can be read, whether files can be added, and whether visitors can load a file from `publicUrl`.

## Use a file

Write `/storage/`, the store's name, and the file's path in it:

```json
{
  "tagName": "img",
  "attributes": { "src": "/storage/media/spring/deck.jpg", "alt": "A cedar deck" }
}
```

The address works for any media: images, video, a PDF behind a link, a CSS background, an `og:image`. It never names the service, so you can move to another bucket or change how files are delivered without editing a page.

Percent-encode a space or another special character, as in any URL: `/storage/media/spring%20photos/deck.jpg`.

The build fails if a file a page uses isn't in the store, if the store can't be reached, or if a page names a store you haven't declared. Nothing else can be published under `/storage/<name>/`.

## Choose who serves the files

| `delivery`          | What visitors load                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `"store"` (default) | Files straight from `publicUrl`. Nothing is copied into `dist/` except fonts, so a large library doesn't slow your deploys |
| `"site"`            | Copies in `dist/`, only of the files pages use. `publicUrl` isn't needed, and the bucket can stay private                  |

With `"store"`, the build also writes a `_redirects` rule, so an address your own script puts together in the browser still works on hosts that read that file (Cloudflare and Netlify). With `"site"` the build can only copy files it can see named, and it warns about an address that is completed in the browser.

:::doc-warning
With `"delivery": "store"` your published site uses the bucket directly. Deleting or replacing a file there changes the live site before you deploy again.
:::

## Optimized sizes

Images from a store get the same responsive sizes as [any other image](/docs/framework/site/images). `variants` says where those sizes are kept:

| `variants`           | Where sizes are kept                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------------- |
| `"add"` or `"build"` | In the store. The first build that needs a size makes and uploads it, and later builds on any machine reuse it |
| `"site"`             | In `dist/`, made by the build as for local images                                                              |

Stored sizes go in a folder called `_jx` at the root of the store. Leave that folder alone: it's never treated as part of your library, and a published page may be using what is in it. Replacing a photo makes new sizes under new names and leaves the old ones, so an earlier deploy keeps working.

If the key can only read, the build says so and keeps new sizes in `dist/`.

With `images.service` set to `"cloudflare"`, no sizes are made. Cloudflare resizes the store's public address, so allow that host under _Images > Transformations > Sources_.

A [focal point](/docs/framework/site/images#focal-point) saved in a file isn't read from a store yet. Set `objectPosition` on the image instead.

## Related

- [Images](/docs/framework/site/images): sizes, formats and quality
- [Redirects](/docs/framework/site/redirects): the `_redirects` file
- [First-party extensions](/docs/extending/extensions/first-party): what each package contributes
