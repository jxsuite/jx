# `@jxsuite/storage-s3`

> S3 as a storage provider for `@jxsuite/storage`: Amazon S3, Cloudflare R2, MinIO, Backblaze B2 and any other service with the S3 API.

This package is private until the site build supports stores. The specification is [specs/storage.md](../../specs/storage.md) §10.1.

## Overview

One class, `S3`, with a `connector` block of kind `storage`. It signs requests with AWS Signature Version 4 over WebCrypto and has no SDK.

```json
"storage": {
  "media": {
    "provider": "s3",
    "bucket": "acme",
    "endpoint": "https://account.r2.cloudflarestorage.com",
    "accessKeyIdEnv": "S3_KEY_ID",
    "secretAccessKeyEnv": "S3_SECRET",
    "publicUrl": "https://media.example.com"
  }
}
```

| Key                                    | Meaning                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| `bucket`                               | The bucket's name                                                                  |
| `endpoint`                             | The service's S3 address. Leave it out for Amazon S3                               |
| `region`                               | Required for Amazon S3; with an `endpoint` it defaults to `auto`                   |
| `prefix`                               | A folder in the bucket to keep the project's files in                              |
| `accessKeyIdEnv`, `secretAccessKeyEnv` | The names of the environment variables that hold the credentials, never the values |

The key needs to list the bucket and to read, write and delete its objects. A key that can only read gives a read-only store.

## Limits

- A file is uploaded in one request, which Amazon S3 limits to 5 GB.
- A rename is a copy and a removal, and a new file's name is looked up before it is written. Where a service has no conditional writes, or ignores them as Garage does, another writer can get in between.

## Development

```sh
bun test --isolate --coverage
```

`tests/fake-s3.ts` is an S3 service in memory. `tests/sigv4.test.ts` checks the signer against the examples AWS publishes.

## License

MIT
