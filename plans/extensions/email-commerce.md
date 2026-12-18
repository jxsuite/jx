---
status: drafted
disposition: implement
claims:
  - extensions.md#11.2
  - extensions.md#13.2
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

The first step has landed: a class descriptor may be written as a `.class.jxn` file that carries its own TypeScript module (spec.md §22.7), so a provider that needs code is one file. What is still missing is core, not mail- or payment-specific:

| Gap                                       | Today                                                                                                                                            | Needed                                                                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Declarative server calls                  | `timing: "server"` is functions only (spec.md §11.3)                                                                                             | A server-timed `Request` with `${env.X}` and `${args.x}` templates, compiled into the worker with no user code                                 |
| State-defined connections reaching mounts | Mounts receive project sections only (`extensions.md` §11)                                                                                       | Mounts also receive the state entries whose `$prototype` is one of their classes                                                               |
| Env and bindings at build                 | `bindings` belongs to the connector block and is applied only on scaffold or `jx db push` (`packages/create/scaffold.ts`); nothing writes `vars` | Any class may declare `env` and `bindings`; `jx build` patches `wrangler.jsonc`, keeping comments; a project `env` key holds non-secret values |
| Remote secrets                            | `CF_PROXY_ALLOWLIST` (`packages/server/src/studio-api.ts`) covers Pages only; desktop has no `cfApi`                                             | Secrets set through the Cloudflare REST API over `cfApi`, so wrangler is not required; desktop falls back to `wrangler secret put` on stdin    |

## Outcome

- spec.md §11.3 gains the server-timed `Request`; `extensions.md` §8 gains the `env` role and a generalised `bindings`, §11 gains `stateClasses` and `options.entries`, §13 gains remote secrets and drops "no extension sends mail".
- New specs `email.md` and `commerce.md`, each with a Standards Alignment table (RFC 5322, RFC 2104, RFC 6749 for phase 2).
- `@jxsuite/email`, `@jxsuite/commerce` and one package per provider (`commerce-stripe`, `commerce-square`, `commerce-paypal`, `commerce-authorizenet`).
- Visitor-connected accounts (OAuth, orders, subscriptions) land as a `Pending` section of `commerce.md` with a plan of its own.

## Decisions

- **Decided:** one core package plus one package per provider, because a site installs only the provider it uses and a third party can add a fifth through the same `commerce` provider block, which mirrors `connector` (`extensions.md` §12).
- **Decided:** a product's price comes from a content-collection entry first, or from a provider catalog id on an allowlist; the browser never sends an amount.
- **Decided:** a message's template is fixed at build and inlined into the worker; the browser sends only declared arguments, so the email endpoint is not an open relay. A recipient taken from arguments needs a guard (Turnstile or honeypot) and is rate-limited.
- **Decided:** every provider call is `fetch` and WebCrypto only, with no SDK, so it runs in Workers.
- **Decided:** Authorize.Net offers no visitor OAuth, so it has no phase 2 roles.
- **Open:** whether the Environment page lives under Publish › Hosting or in project settings.

## Implementation

- **Env and bindings.** A core `env` key in `schemas/project.core.schema.json` (`{ NAME: { value?, secret?, description? } }`, `value` forbidden when `secret`). Roles `env` and `bindings` on any class. `jx build` merges vars and bindings into `wrangler.jsonc` with `jsonc-parser` edits, reusing `applyBindingFragments`. Protocol routes `remoteSecretsList` and `remoteSecretsSet` return names only. A Studio Environment page lists each name, who needs it, and whether `.dev.vars` and Cloudflare hold it; the deploy checklist gains "every required secret is set remotely".
- **Server `Request`.** `site/server-entries.ts` collects it; `targets/compile-server.ts` emits a handler at `/_jx/server/<name>`; the client reuses `emitServerCall`. `steps` chains calls (an OAuth token, then the call that uses it), with a per-isolate cache. The same shape is legal as a class method body with `timing: ["server"]`.
- **State entries reach mounts.** A `server` block may declare `stateClasses`; the build collects matching entries from every document and project `state` into `options.entries` (configuration and env names, never values) and activates the mount when any exist.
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

| Slice | Scope                                                                              | Claims | State |
| ----- | ---------------------------------------------------------------------------------- | ------ | ----- |
| EC1.1 | Env and bindings at build, project `env`, remote secrets, Studio Environment page  | §13.2  | open  |
| EC1.2 | Server-timed declarative `Request`; state entries reaching mounts (`stateClasses`) | §11.2  | open  |
| EC1.3 | `@jxsuite/email` with Data and Logic UX and the outbox; migrate the lead form      | none   | open  |
| EC1.4 | `@jxsuite/commerce` and `commerce-stripe`, content product to confirmation email   | none   | open  |
| EC1.5 | `commerce-square`, `commerce-paypal`, `commerce-authorizenet`                      | none   | open  |
| EC1.6 | Phase 2 spec section (Pending) and its plan                                        | none   | open  |
