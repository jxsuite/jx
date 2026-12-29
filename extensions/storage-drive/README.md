# `@jxsuite/storage-drive`

> Google Drive as a storage provider for `@jxsuite/storage`: a folder shared with a service account.

The specification is [specs/storage.md](../../specs/storage.md) §10.2.

## Overview

One class, `Drive`, with a `connector` block of kind `storage`. It signs the account's token request with WebCrypto and has no SDK.

```json
"storage": {
  "photos": {
    "provider": "drive",
    "folder": "https://drive.google.com/drive/folders/FOLDER_ID",
    "serviceAccountKeyEnv": "GOOGLE_SERVICE_ACCOUNT"
  }
}
```

| Key                    | Meaning                                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `folder`               | The folder's address in a browser, or its id                                                                                        |
| `serviceAccountKeyEnv` | The name of the environment variable that holds the service account's JSON key file, on one line or as Base64. Never the key itself |

Share the folder with the account's email address. On a Shared Drive, give the account the Content manager role to add, change and remove files.

## Limits

- Files are always copied into the site. Drive has no address fit to serve a public one.
- A folder in a personal Drive is read-only, because a service account has no storage of its own.
- A new file's name is looked up before it is written, and Drive has no conditional write, so another writer can get in between. Both files are then kept, and the newer one has its id in its name.
- A change made in Drive itself can take ten seconds to show.

## Development

```sh
bun test --isolate --coverage
```

`tests/fake-drive.ts` is a Google Drive in memory, behind `fetch`. It checks each assertion's signature with node's own RSA.

## License

MIT
