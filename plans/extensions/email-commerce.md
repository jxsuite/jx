---
status: drafted
disposition: implement
claims: []
requires: []
workspaces:
  - packages/schema
  - packages/compiler
  - packages/server
  - packages/create
  - packages/desktop
  - packages/studio
  - extensions/connector
size: L
---

# A site sends email and takes payment through Cloudflare, Stripe, Square, PayPal and Authorize.Net, configured from Studio's Data panel and Logic tab

## Context

Sites send mail today through code each one writes for itself: the lancastercountybackyard lead form posts to a bespoke `/quote/` endpoint (`sites/lancastercountybackyard-com/components/lead-form.jxn`), and `extensions.md` §13 says no extension sends mail. Nothing takes payment. The goal stays the one external classes were built for: most API connections are data (state entries and the `Request` primitive), and code is written only where data stops being enough.

The core has landed:

- A class descriptor may be written as a `.class.jxn` file that carries its own TypeScript module (spec.md §22.7), so a provider that needs code is one file.
- A server-timed `Request` (spec.md §11.3) sends a call to another service as data, with `${env.X}` holding its secret.
- A mount receives the state entries of the classes it names in `stateClasses` (`extensions.md` §11.2). This is how an email connection or a payment provider declared as state reaches the code that uses it.

The email extension has landed as well (`extensions.md` §13.3), with its Studio UX (`extensions.md` §10). So has checkout: `@jxsuite/commerce` prices from content and opens a checkout through any of the four providers (`commerce-stripe`, `commerce-square`, `commerce-paypal`, `commerce-authorizenet`), and verifies their webhooks (§13.3). A verified payment runs its connection's hooks, which send a `SendEmail` confirmation through the actions the email mount publishes on the shared server context (§11). A hook can also run a server function, which the site worker and the dev server publish as actions. What remains is moving a real site's form onto email, and phase 2.

## Outcome

- `extensions.md` §11 gains `stateClasses` and `options.entries`, and §13 drops "no extension sends mail".
- Email and commerce are specified in `extensions.md` §13.3, whose Standards Alignment rows cover RFC 5322, RFC 2047, RFC 2104 and ISO 4217. Phase 2 gets a spec of its own, `commerce.md`, with RFC 6749.
- `@jxsuite/email`, `@jxsuite/commerce` and one package per provider (`commerce-stripe`, `commerce-square`, `commerce-paypal`, `commerce-authorizenet`).
- Visitor-connected accounts (OAuth, orders, subscriptions) land as a `Pending` section of `commerce.md` with a plan of its own.

## Decisions

- **Decided:** one core package plus one package per provider, because a site installs only the provider it uses and a third party can add a fifth through the same `commerce` provider block, which mirrors `connector` (`extensions.md` §12).
- **Decided:** a product's price comes from a content-collection entry first, or from a provider catalog id on an allowlist; the browser never sends an amount.
- **Decided:** a message's template is fixed at build and inlined into the worker; the browser sends only declared arguments, so the email endpoint is not an open relay. A recipient taken from arguments needs a guard (Turnstile or honeypot) and is rate-limited.
- **Decided:** every provider call is `fetch` and WebCrypto only, with no SDK, so it runs in Workers.
- **Decided:** Authorize.Net offers no visitor OAuth, so it has no phase 2 roles.
- **Decided:** the Environment section lives under Publish › Hosting, beside the build adapter (`extensions.md` §13.2, studio.md §22.8).

## Implementation

- **Email.** `EmailConnection` (binding or REST transport, `from`, env names) and `SendEmail` (connection, recipients, subject, text, html, arguments, guard) as `.class.jxn`. Mount `/_jx/email`; dev with no credentials writes `.jx/outbox/<ts>.eml`. Data panel entry with a "Send test" action; the Logic tab shows a Message card when an event targets a `SendEmail` entry, and offers "Send email…" as a quick action.
- **Commerce.** `CommerceConnection` and `Checkout`; mount `/_jx/commerce` with create, return and webhook routes. Provider roles `createCheckout`, `completeCheckout`, `verifyWebhook`, `testConnection`, `env`. A checkout answers a redirect, or a form post for Authorize.Net's hosted page. Webhooks normalise to a `CommerceEvent` and may invoke a server function entry or a `SendEmail` entry.

## Tests

- Wrangler patch keeps comments; project `env` schema refusals.
- Generated-worker snapshots for server `Request`, email and commerce mounts (`compile-server` tests).
- Guard tests: an argument recipient without a guard, a client-sent price and an unlisted catalog id are each refused.
- Webhook signature tests per provider with published vectors; provider calls against a mocked `fetch` with recorded sandbox answers.
- Each new workspace ships a `bunfig.toml` threshold and passes the coverage manifest check.

## Specs & docs

- `bun run spec:change specs/spec.md minor -m "…"` for the server `Request`; `extensions.md` minor for `env`, `bindings`, `stateClasses` and remote secrets; `compiler.md` minor for wrangler patching and generated handlers; `studio.md` minor for the Environment page and the Logic-tab cards.
- New `specs/email.md` and `specs/commerce.md`, with phase 2 as a `Pending` section and its own plan.
- Docs pages for email, commerce and environment variables, an extending page on writing a commerce provider, and `docs/nav.json` entries.

## Acceptance

- `jx build` with `cloudflare-workers`, then `wrangler dev`: a real `send_email` send to an address we control, and a test-mode checkout on each of the four sandboxes ending in a verified `CommerceEvent` and a confirmation email.
- In Studio: add an email connection in the Data panel, bind a form through "Send email…", submit in preview and find the `.eml` in the outbox; set and push a secret from the Environment page.
- The lancastercountybackyard lead form sends through a `SendEmail` entry instead of `/quote/`.

## Slices

| Slice  | Scope                                                                                                                    | Claims | State |
| ------ | ------------------------------------------------------------------------------------------------------------------------ | ------ | ----- |
| EC1.1  | Env and bindings at build, project `env`, remote secrets, Studio Environment page                                        | §13.2  | done  |
| EC1.2  | State entries reaching mounts (`stateClasses`)                                                                           | §11.2  | done  |
| EC1.3  | `@jxsuite/email`: the classes, the `/_jx/email` mount and the dev outbox                                                 | §13.3  | done  |
| EC1.7  | Studio email UX: `stateAction` (Data panel Send test), `handler` (Logic tab form, "Send email…")                         | §13.3  | done  |
| EC1.8  | Move the lancastercountybackyard lead form onto `SendEmail`, once `@jxsuite/email` is published                          | §13.3  | open  |
| EC1.4  | `@jxsuite/commerce` and `commerce-stripe`: checkout priced from content, verified webhooks                               | §13.3  | done  |
| EC1.9  | Act on a verified payment: a connection's hooks send a `SendEmail` confirmation or run a server function                 | §13.3  | done  |
| EC1.10 | A hook runs a server function: the worker and the dev server publish each `timing: "server"` function entry as an action | §13.3  | done  |
| EC1.5  | `commerce-square`, `commerce-paypal`, `commerce-authorizenet`                                                            | none   | done  |
| EC1.6  | Phase 2 spec section (Pending) and its plan                                                                              | none   | open  |
