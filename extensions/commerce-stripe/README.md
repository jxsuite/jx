# `@jxsuite/commerce-stripe`

> Stripe as a commerce provider for `@jxsuite/commerce`: Checkout Sessions for the priced lines, and webhook notifications verified by their signature.

## Overview

One class, `Stripe`, carrying a `connector` block of kind `commerce` and provider `stripe` (specs/extensions.md §12). The `/_jx/commerce` mount calls it for a `CommerceConnection` whose `provider` is `stripe`:

- **`createCheckout`** opens a Checkout Session with the secret key the connection's `credentials.secretKey` names, and sends the visitor to it. A connection in `test` mode refuses a live key, and one in `live` mode a test key.
- **`verifyWebhook`** checks a notification's `Stripe-Signature` (HMAC-SHA256 with the signing secret `credentials.webhookSecret` names, five minutes' tolerance) and normalizes it to a `CommerceEvent`.

It uses `fetch` and WebCrypto only, so it runs on Cloudflare Workers with no SDK.

Docs: [/docs/framework/site/commerce](https://jxsuite.com/docs/framework/site/commerce).

## Enable it

```json
{
  "extensions": ["@jxsuite/commerce", "@jxsuite/commerce-stripe"],
  "state": {
    "shop": {
      "$prototype": "CommerceConnection",
      "timing": "client",
      "provider": "stripe",
      "credentials": {
        "secretKey": "STRIPE_SECRET_KEY",
        "webhookSecret": "STRIPE_WEBHOOK_SECRET"
      }
    }
  }
}
```

## Development

```sh
bun test --isolate --coverage
```

## License

MIT
