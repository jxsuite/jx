---
status: drafted
disposition: implement
claims:
  - extensions.md#13.4
requires:
  - extensions/email-commerce
gaps:
  - commerce-visitor-oauth
  - commerce-visitor-pkce
workspaces:
  - extensions/commerce
  - extensions/commerce-stripe
  - extensions/commerce-square
  - extensions/commerce-paypal
  - extensions/auth
  - packages/compiler
  - packages/server
size: L
---

# A site's visitor connects their own Stripe, Square or PayPal account, and a page shows their orders, subscriptions and invoices

## Context

`specs/extensions.md` §13.4:

> **Status: Pending.** Nothing is built: no commerce class lets a visitor connect their own provider account, and no mount serves orders or subscriptions. This section is the design the implementation follows.

Checkout ships (§13.3): `@jxsuite/commerce` mounts `/_jx/commerce` with `checkout`, `return` and `webhook/<connection>` routes (`extensions/commerce/src/worker.ts`), and four provider packages implement `createCheckout`, `verifyWebhook` and, for PayPal, `completeCheckout`. Nothing reads a visitor's own records. Sessions come from `@jxsuite/auth`, which publishes `ctx.auth` (`extensions/auth/src/worker.ts`); the desktop app's GitHub sign-in already runs an RFC 7636 `S256` exchange (`packages/server/src/oauth-loopback.ts`), the pattern to follow.

## Outcome

- §13.4 is Implemented: connect, callback, `me/*` and disconnect routes on the commerce mount, gated by `ctx.auth`, with encrypted token storage.
- Stripe, Square and PayPal provider packages gain `oauthStart`, `oauthCallback`, `listOrders`, `listSubscriptions` and `listInvoices`; Authorize.Net declares none.
- A `CommerceAccount` state class lowers to `Request`s a page binds.
- The RFC 6749 and RFC 7636 rows in §16 become Adopted with test evidence.

## Decisions

- **Decided:** the visitor's own account, not the merchant's, because the goal is a customer area (orders, subscriptions) rather than an admin dashboard.
- **Decided:** fail closed without `@jxsuite/auth`: no session, no route answers anything but `401`.
- **Decided:** tokens are encrypted at rest with AES-GCM under `JX_COMMERCE_KEY`, and never sent to the browser.
- **Decided:** Authorize.Net has no visitor OAuth, so its provider declares no phase 2 role.
- **Open:** where the token table lives when the project has no `data` connection: refuse to activate the routes, or fall back to a Workers KV binding the mount asks wrangler for.
- **Open:** whether `listInvoices` is a separate role or a filter on `listOrders` for providers (Square) whose invoices are orders.

## Implementation

- `extensions/commerce`: the routes, the PKCE and `state` handling (WebCrypto only), the token store, the normalized `Order`, `Subscription` and `Invoice` types, and the `CommerceAccount` class with its `lower`.
- Each provider package: the OAuth URLs and token exchange for its sandbox and production hosts, and the list roles mapped to the normalized shapes.
- `packages/compiler` and `packages/server`: the token table through the section owner's `deploySchema`, in the worker and the dev server alike.

## Tests

- PKCE: the challenge is the `S256` of the verifier, never the verifier; a callback with a mismatched `state` or no session is refused.
- Tokens: stored encrypted, decrypted only server-side, refreshed and replaced; disconnect deletes them.
- Each provider's list roles against a mocked `fetch` with recorded sandbox answers, mapped to the normalized shapes.
- Every new workspace file at the package's coverage threshold.

## Specs & docs

- `bun run spec:change specs/extensions.md minor -m "…"` as §13.4 lands, and the §16 rows move to Adopted.
- A docs page on showing a visitor their orders, beside "Taking payments", with a `docs/nav.json` entry.

## Acceptance

- In each of the Stripe, Square and PayPal sandboxes: a signed-in visitor connects, sees their test orders on a page, and disconnects.
- A visitor who is not signed in is refused every route.

## Slices

| Slice | Scope                                                                  | Claims | State |
| ----- | ---------------------------------------------------------------------- | ------ | ----- |
| VA1.1 | Routes, PKCE and `state`, token store, `CommerceAccount`, Stripe roles | §13.4  | open  |
| VA1.2 | Square and PayPal roles                                                | §13.4  | open  |
