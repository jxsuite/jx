# `@jxsuite/email`

> Send email from a Jx site through Cloudflare Email Sending. A connection and messages are declared as state, and the `/_jx/email` mount sends them.

## Overview

Three classes, declared in `jx-extension.json`:

- **`EmailConnection`** is a state class for how the site sends: the Workers `send_email` binding, or the Email Sending REST API with an account id and API token read from env variables it names. It lowers to an empty value, so nothing of it reaches the browser.
- **`SendEmail`** is a state class for one message: recipients, subject, `text` and/or `html`, the form `fields` a request may send, and an optional `guard`. It lowers to a handler that posts the submitting form's fields to `/_jx/email/send`, naming the entry by its key. Lowering fails the build on a message the mount would refuse.
- **`Email`** is the `/_jx/email` server mount. Its `stateClasses` hand it every connection and message the site declares (specs/extensions.md §11.2). Its `env` and `bindings` roles name the variables and the `send_email` binding they need.

What a message says is fixed at build, and a request supplies only the declared fields, so the endpoint is not an open relay (specs/extensions.md §13.3). In the dev server, a connection with no credentials writes each message to `.jx/outbox/` as an `.eml` file.

Docs: [/docs/framework/site/email](https://jxsuite.com/docs/framework/site/email).

## Enable it

```json
{
  "extensions": ["@jxsuite/email"],
  "build": { "adapter": "cloudflare-workers" },
  "state": {
    "mail": {
      "$prototype": "EmailConnection",
      "timing": "client",
      "from": { "email": "hello@example.com", "name": "Example" }
    }
  }
}
```

## Testing

```sh
cd extensions/email && bun test --isolate --coverage
```

The end-to-end build test, a page whose form sends through the bundled worker, lives with the compiler's site-build tests (`packages/compiler/tests/site-build-email.test.ts`).
