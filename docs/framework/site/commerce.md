---
title: "Taking payments"
description: "Sell from a site: declare a payment connection and a checkout as state, price products from content, and /_jx/commerce opens the checkout."
spec:
  - extensions.md#11.2
  - extensions.md#12
  - extensions.md#13.3
code:
  - extensions/commerce/src/checkout.ts
  - extensions/commerce/src/classes.ts
  - extensions/commerce/src/connection.ts
  - extensions/commerce/src/worker.ts
  - extensions/commerce-stripe/src/stripe.ts
---

# Taking payments

A "Buy" button needs no code of your own. The `@jxsuite/commerce` extension adds two state classes and a server mount: a `CommerceConnection` says which payment provider takes the money, a `Checkout` says what a button buys, and the `/_jx/commerce` mount opens the provider's checkout page when a visitor clicks. A provider is its own package, so a site installs only the one it uses. Stripe is the first: `@jxsuite/commerce-stripe`.

Prices never come from the browser. A product's price is read on the server from its content entry, so a visitor can't change what they pay.

## Enable the extensions

Add both packages to the project and list them in `extensions`:

```json
{
  "extensions": ["@jxsuite/parser", "@jxsuite/commerce", "@jxsuite/commerce-stripe"],
  "build": { "adapter": "cloudflare-workers" }
}
```

The mount needs a server, so set a `build.adapter`. It is active only once a document declares a commerce entry.

## Describe your products as content

Products are a [content collection](/docs/framework/site/content-collections) with a price field in major units (`42.5` is $42.50):

```markdown
---
title: Garden shed
price: 4200
---

A sturdy shed for tools and bikes.
```

## Declare the connection

Declare the connection once, in the project file's `state`:

```json
{
  "state": {
    "shop": {
      "$prototype": "CommerceConnection",
      "timing": "client",
      "provider": "stripe",
      "mode": "test",
      "currency": "usd",
      "successUrl": "/thanks/",
      "cancelUrl": "/",
      "products": { "$ref": "#/content/products" },
      "credentials": {
        "secretKey": "STRIPE_SECRET_KEY",
        "webhookSecret": "STRIPE_WEBHOOK_SECRET"
      }
    }
  }
}
```

- `mode` is `test` until you are ready to take real money. A Stripe connection in test mode refuses a live key, and one in live mode refuses a test key.
- `products` points at the content type a product is an entry of. `priceField` (default `price`) and `nameField` (default `title`) say which fields hold the price and the name.
- `credentials` names the variables that hold the provider's keys. They appear in Publish › Hosting › Environment as secrets, and their values never enter the project file. See [Environment variables and secrets](/docs/framework/site/environment).

The connection compiles to an empty value, so nothing in it reaches the browser.

## Declare a checkout

A `Checkout` lists what a click buys. One checkout can serve every product button, reading the product from the button:

```json
{
  "state": {
    "buy": {
      "$prototype": "Checkout",
      "timing": "client",
      "connection": { "$ref": "#/state/shop" },
      "items": [{ "product": "${args.product}", "quantity": 1 }]
    }
  }
}
```

Each line names either a `product`, an entry's id written out (`"shed"`) or read from the request (`"${args.product}"`), or a `price` id from your provider's own catalog, which is always written out. `quantity` is a number, or `${args.<field>}` to let the visitor choose up to `maxQuantity` (default 10). `"email": "${args.email}"` prefills the payer's address at the provider.

## Bind it to a button

Point a button's `onclick` at the checkout, and put the product on the button as a `data-` attribute:

```json
{
  "tagName": "button",
  "attributes": { "data-product": "shed" },
  "onclick": { "$ref": "#/state/buy" },
  "textContent": "Buy the shed"
}
```

The click posts the button's `data-*` attributes, and the fields of the form it sits in, to `/_jx/commerce/checkout`. The visitor is then taken to the provider's checkout page, and back to `successUrl` or `cancelUrl`. When the checkout can't open, the button receives a `jx-checkout-failed` event whose `detail` holds `{ ok, status, error }`, so a page can show what went wrong.

## In Studio

1. Declare the connection in the project file's `state`, as above.
2. Select a button, open the Inspector's **Logic** tab, and click **Checkout…**. Studio adds a checkout seeded with one requested product and binds it to the button's `onclick`. Its settings appear under the binding.
3. Save, then press **Try checkout** on the checkout in the Data panel. The dev server opens a test-mode checkout for one of your first product and shows where it opened, or says which key is not set yet.

## Hear about payments

Stripe tells the site a payment went through by calling a webhook. Point a Stripe webhook endpoint at `https://<your site>/_jx/commerce/webhook/shop`, where `shop` is the connection's name in the project file, and set its signing secret as `STRIPE_WEBHOOK_SECRET`. The mount checks every notification's signature and answers Stripe; a notification that isn't signed with your secret is refused.

:::doc-note
The mount verifies notifications but does not act on them yet: it sends no confirmation and records no order. Use Stripe's dashboard or its own receipts for now.
:::

## What the mount answers

| Status | When                                                                  |
| ------ | --------------------------------------------------------------------- |
| `200`  | The checkout is open, with where to send the visitor                  |
| `400`  | A product is missing or a quantity is out of bounds                   |
| `404`  | The entry is not a `Checkout`, or the product has no content entry    |
| `502`  | The provider refused, with its reason                                 |
| `503`  | A credential variable is not set                                      |
| `500`  | Anything else; the cause goes to the server log, never to the visitor |

## Related

- [Sending email](/docs/framework/site/email)
- [Environment variables and secrets](/docs/framework/site/environment)
- [Content collections](/docs/framework/site/content-collections)
- [First-party extensions](/docs/extending/extensions/first-party)
