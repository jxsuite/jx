---
title: "Taking payments"
description: "Sell from a site: declare a payment connection and a checkout as state, price products from content, and /_jx/commerce opens the checkout."
spec:
  - extensions.md#11.2
  - extensions.md#12
  - extensions.md#13.3
code:
  - extensions/commerce/src/Checkout.class.jxn
  - extensions/commerce/src/Commerce.class.jxn
  - extensions/commerce/src/CommerceConnection.class.jxn
  - extensions/commerce-stripe/src/Stripe.class.jxn
  - extensions/commerce-square/src/Square.class.jxn
  - extensions/commerce-paypal/src/PayPal.class.jxn
  - extensions/commerce-authorizenet/src/AuthorizeNet.class.jxn
---

# Taking payments

A "Buy" button needs no code of your own. The `@jxsuite/commerce` extension adds two state classes and a server mount: a `CommerceConnection` says which payment provider takes the money, a `Checkout` says what a button buys, and the `/_jx/commerce` mount opens the provider's checkout page when a visitor clicks. A provider is its own package, so a site installs only the one it uses: `@jxsuite/commerce-stripe`, `@jxsuite/commerce-square`, `@jxsuite/commerce-paypal` or `@jxsuite/commerce-authorizenet`.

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

An entry with no price is not for sale: a checkout for it answers `409`. To take a deposit instead of the full price, give each entry a field holding the deposit and name it as the connection's `priceField`, and leave that field out of an entry you are not selling now.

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
- `credentials` names the variables that hold the provider's keys, by the names the provider reads them as (see [Providers](#providers)). They appear in Publish › Hosting › Environment as secrets, and their values never enter the project file. See [Environment variables and secrets](/docs/framework/site/environment).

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

Each line names either a `product`, an entry's id written out (`"shed"`) or read from the request (`"${args.product}"`), or a `price` id from your provider's own catalog, which is always written out. PayPal and Authorize.Net have no catalog to price from, so with them every line is a `product`. `quantity` is a number, or `${args.<field>}` to let the visitor choose up to `maxQuantity` (default 10). `"email": "${args.email}"` prefills the payer's address at the provider.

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

The click posts the button's `data-*` attributes, and the fields of the form it sits in, to `/_jx/commerce/checkout`. The visitor is then taken to the provider's checkout page, and back to `successUrl` or `cancelUrl`. With PayPal the visitor comes back through `/_jx/commerce/return` first, where the mount captures the payment they approved; if PayPal refuses, they land on `cancelUrl` instead. When the checkout can't open, the button receives a `jx-checkout-failed` event whose `detail` holds `{ ok, status, error }`, so a page can show what went wrong.

## In Studio

1. Declare the connection in the project file's `state`, as above.
2. Select a button, open the Inspector's **Logic** tab, and click **Checkout…**. Studio adds a checkout seeded with one requested product and binds it to the button's `onclick`. Its settings appear under the binding.
3. Save, then press **Try checkout** on the checkout in the Data panel. The dev server opens a test-mode checkout for one of your first product and shows where it opened, or says which key is not set yet.

## Providers

Each provider reads its own credentials. Name a variable for each one in `credentials`:

| Provider      | `provider`     | `credentials`                                  | The visitor pays on                 |
| ------------- | -------------- | ---------------------------------------------- | ----------------------------------- |
| Stripe        | `stripe`       | `secretKey`, `webhookSecret`                   | a Stripe Checkout page              |
| Square        | `square`       | `accessToken`, `locationId`, `signatureKey`    | a Square payment link               |
| PayPal        | `paypal`       | `clientId`, `clientSecret`, `webhookId`        | PayPal, then back through the mount |
| Authorize.Net | `authorizenet` | `apiLoginId`, `transactionKey`, `signatureKey` | an Authorize.Net hosted form        |

A connection in `test` mode talks to the provider's sandbox, and one in `live` mode to production. Stripe also refuses a key from the other mode. Authorize.Net charges in your account's own currency, so set the connection's `currency` to match it. Its hosted form asks the payer for an email and a billing address, and each line carries its product's id, so the transaction in your Authorize.Net account names what was bought.

## Hear about payments

A provider tells the site a payment went through by calling a webhook. Point the provider's webhook at `https://<your site>/_jx/commerce/webhook/shop`, where `shop` is the connection's name in the project file, and set the secret it signs with:

- **Stripe:** the endpoint's signing secret, as the variable `webhookSecret` names.
- **Square:** the subscription's signature key, as `signatureKey`. Square signs the URL too, so the subscription must name the exact public URL above.
- **PayPal:** the webhook's id, as `webhookId`. The mount asks PayPal to confirm each notification.
- **Authorize.Net:** the account's signature key, as `signatureKey`.

The mount checks every notification and answers the provider; one that doesn't verify is refused.

## Send a confirmation

A connection's `on` names what to run when a payment goes through (`checkout.completed`) or fails (`payment.failed`). Point it at a `SendEmail` marked `serverOnly`, and the buyer gets a receipt (this needs `@jxsuite/email`, see [Sending email](/docs/framework/site/email)):

```json
{
  "state": {
    "shop": {
      "$prototype": "CommerceConnection",
      "provider": "stripe",
      "on": { "checkout.completed": { "$ref": "#/state/receipt" } }
    },
    "receipt": {
      "$prototype": "SendEmail",
      "timing": "client",
      "serverOnly": true,
      "connection": { "$ref": "#/state/mail" },
      "to": "${args.email}",
      "subject": "Order ${args.orderId}",
      "text": "Thanks! We received ${args.total} ${args.currency}.",
      "fields": {
        "email": { "format": "email", "required": true },
        "orderId": {},
        "total": {},
        "currency": {}
      }
    }
  }
}
```

The message reads what the payment carries: `orderId`, `email`, `amount` (in cents, or the currency's smallest unit), `total` (the same amount as `85.99`), `currency`, `products` (the ids of the products it bought), `id` (the provider's event id) and `type`. A provider leaves out what it doesn't report, so a field the message needs should be one the provider sends. `on` takes a list too, to run several entries in order.

If a hook fails, the mount answers the provider with an error, and the provider sends the notification again later. Once every hook has run, a repeat of the same event runs none of them again.

A hook can also be a server function of your own, to record the order for example. Declare it as state with `"timing": "server"` and point `on` at it; it receives the same arguments as its first parameter, and the environment as its second:

```json
{
  "on": {
    "checkout.completed": [{ "$ref": "#/state/receipt" }, { "$ref": "#/state/recordOrder" }]
  }
}
```

```json
{
  "recordOrder": { "timing": "server", "$src": "./orders.server.js", "$export": "recordOrder" }
}
```

The function's answer is ignored. If it throws, the provider is asked to send the notification again.

## What the mount answers

| Status | When                                                                  |
| ------ | --------------------------------------------------------------------- |
| `200`  | The checkout is open, with where to send the visitor                  |
| `400`  | A product is missing or a quantity is out of bounds                   |
| `404`  | The entry is not a `Checkout`, or the product has no content entry    |
| `409`  | The product's entry has no price, so it is not for sale now           |
| `502`  | The provider refused, with its reason                                 |
| `503`  | A credential variable is not set                                      |
| `500`  | Anything else; the cause goes to the server log, never to the visitor |

## Related

- [Sending email](/docs/framework/site/email)
- [Environment variables and secrets](/docs/framework/site/environment)
- [Content collections](/docs/framework/site/content-collections)
- [First-party extensions](/docs/extending/extensions/first-party)
