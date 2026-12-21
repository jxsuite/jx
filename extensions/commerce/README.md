# `@jxsuite/commerce`

> Take payments from a Jx site. A connection and checkout buttons are declared as state, products are priced from content, and the `/_jx/commerce` mount opens the provider's checkout.

## Overview

Three classes, declared in `jx-extension.json`:

- **`CommerceConnection`** is a state class for how the site takes payment: the provider's id, `test` or `live` mode, the currency, the return URLs, the content type products are entries of, and the env variables holding the provider's credentials. It lowers to an empty value, so nothing of it reaches the browser.
- **`Checkout`** is a state class for what a click buys: lines naming a product (written out, or read from the request as `${args.<field>}`) or a catalog price, and their quantities. It lowers to a click handler that posts the element's `data-*` fields to `/_jx/commerce/checkout` and follows the provider's answer. Lowering fails the build on a checkout the mount would refuse.
- **`Commerce`** is the `/_jx/commerce` server mount. Its `stateClasses` hand it every connection and checkout the site declares, and a connection's `products` pointer hands it the product entries (specs/extensions.md §11.2). Its `env` role names each connection's credentials as secrets.

A provider is a separate package whose class carries a `connector` block of kind `commerce` (specs/extensions.md §12): `@jxsuite/commerce-stripe` is the first. Prices are read on the server, never from the request (specs/extensions.md §13.3).

Docs: [/docs/framework/site/commerce](https://jxsuite.com/docs/framework/site/commerce).

## Write a provider

A provider is a `.class.jxn` file with a `connector` block (`kind=commerce`) and a `script type=module timing=server` holding the class. It imports the contract from `@jxsuite/commerce/CommerceConnection.class.jxn` and answers two static methods:

- `createCheckout(input, connection, env)`: open a checkout for the priced lines and answer `{ kind: "redirect", url }` or `{ kind: "form-post", action, fields }`.
- `verifyWebhook(request, connection, env)`: verify a notification and answer a `CommerceEvent`, or `null` when it does not verify.

Read a credential with `credential(connection, env, role)`, which answers `503` naming a variable that is not set.

## Development

```sh
bun test --isolate --coverage
```

## License

MIT
