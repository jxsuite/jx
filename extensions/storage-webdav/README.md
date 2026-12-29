# `@jxsuite/storage-webdav`

> WebDAV as a storage provider for `@jxsuite/storage`: a directory on Nextcloud, ownCloud, Apache or another WebDAV server.

The specification is [specs/storage.md](../../specs/storage.md) §10.3.

## Overview

One class, `WebDAV`, with a `connector` block of kind `storage`. It sends its requests with `fetch` and has no SDK.

```json
"storage": {
  "photos": {
    "provider": "webdav",
    "url": "https://cloud.example.com/remote.php/dav/files/USER/Website",
    "usernameEnv": "WEBDAV_USER",
    "passwordEnv": "WEBDAV_PASSWORD",
    "delivery": "site"
  }
}
```

| Key                          | Meaning                                                                                       |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| `url`                        | The directory's WebDAV address. The directory has to exist                                    |
| `usernameEnv`, `passwordEnv` | The names of the environment variables that hold the user name and password, never the values |

Leave `delivery` out and set `publicUrl` only when the server also serves the same files to anyone.

## Limits

- The server has to accept Basic credentials. Digest authentication and bearer tokens are not supported.
- A file is uploaded in one request, so the server's own limit on a request's size applies.
- A new file's name is looked up before it is written. Where a server ignores `If-None-Match`, another writer can get in between.
- On a server that gives no ETags, a file replaced within the same second by one of the same size looks unchanged.

## Development

```sh
bun test --isolate --coverage
```

`tests/fake-dav.ts` is a WebDAV server in memory. `tests/multistatus.test.ts` reads answers recorded from Apache and rclone.

## License

MIT
