---
title: "First-party extensions"
description: "What parser, connector, auth, search, feed, email, commerce and storage each contribute to a Jx project: sections, formats, classes, mounts and settings."
spec:
  - extensions.md#2
code:
  - extensions/parser/jx-extension.json
  - extensions/connector/jx-extension.json
  - extensions/auth/jx-extension.json
  - extensions/search/jx-extension.json
  - extensions/feed/jx-extension.json
  - extensions/email/jx-extension.json
  - extensions/commerce/jx-extension.json
  - extensions/commerce-stripe/jx-extension.json
  - extensions/commerce-square/jx-extension.json
  - extensions/commerce-paypal/jx-extension.json
  - extensions/commerce-authorizenet/jx-extension.json
  - extensions/storage/jx-extension.json
  - extensions/storage-s3/jx-extension.json
  - extensions/storage-drive/jx-extension.json
  - extensions/storage-webdav/jx-extension.json
---

# First-party extensions

Fifteen extensions ship with Jx, and they are deliberately unprivileged: each is wired through the same manifest, admission blocks, and capability roles available to any third-party package. They are both the batteries most projects start with and the reference implementations to crib from when you build your own. They also reach a project the way yours would: as a dependency the project installs. Neither the desktop app nor the dev server ships one or resolves one for a project that lacks it, so Studio's Extensions section offers each as install-then-enable. This page maps what each one contributes; follow the links for the mechanics.

| Package                          | Sections              | Formats       | Server mounts              | Connector providers      |
| -------------------------------- | --------------------- | ------------- | -------------------------- | ------------------------ |
| `@jxsuite/parser`                | `content`             | Markdown, CSV | —                          | —                        |
| `@jxsuite/connector`             | `connections`, `data` | —             | `/_jx/data` (order 20)     | D1, Supabase, Sqlite     |
| `@jxsuite/auth`                  | `auth`                | —             | `/_jx/auth` (order 10)     | —                        |
| `@jxsuite/search`                | `search`              | —             | —                          | —                        |
| `@jxsuite/feed`                  | `feed`                | —             | —                          | —                        |
| `@jxsuite/email`                 | —                     | —             | `/_jx/email` (order 30)    | —                        |
| `@jxsuite/commerce`              | —                     | —             | `/_jx/commerce` (order 40) | —                        |
| `@jxsuite/commerce-stripe`       | —                     | —             | —                          | Stripe (commerce)        |
| `@jxsuite/commerce-square`       | —                     | —             | —                          | Square (commerce)        |
| `@jxsuite/commerce-paypal`       | —                     | —             | —                          | PayPal (commerce)        |
| `@jxsuite/commerce-authorizenet` | —                     | —             | —                          | Authorize.Net (commerce) |
| `@jxsuite/storage`               | `storage`             | MediaFolders  | —                          | —                        |
| `@jxsuite/storage-s3`            | —                     | —             | —                          | S3 (storage)             |
| `@jxsuite/storage-drive`         | —                     | —             | —                          | Google Drive (storage)   |
| `@jxsuite/storage-webdav`        | —                     | —             | —                          | WebDAV (storage)         |

## @jxsuite/parser: content and Markdown

The content layer, and the model [format extension](/docs/extending/extensions/formats).

- **Section**: `content`, file-based content collections owned by the `Content` class (`referenceable`, so collections join the relationships vocabulary). Its `projectData` and `resolvePaths` capabilities load collections into `_project.content` and expand `$paths` for pages discovery.
- **Formats**: `Markdown` (`.md`, admitted to pages, components, and content; an `exportTarget` with parse, serialize, discover, and load capabilities) and `Csv` (`.csv`, content-only, `remote: true` so sources may be `http(s)` URLs).
- **Classes**: `MarkdownCollection`, `ContentCollection`, `ContentEntry`, which are glob-and-query state prototypes over content files.
- **Schemas**: the only first-party package shipping a `document` fragment as well as a `project` one, so its content-source shapes join both [composed schemas](/docs/extending/extensions/schema-composition).
- **Studio settings**: the **Content Types** section, a `layout: "map"` master-detail with the `schema-builder` control for frontmatter fields.

User-level docs: [Content collections](/docs/framework/site/content-collections) and [Jx Markdown](/docs/framework/site/jx-markdown).

## @jxsuite/connector: connections and data tables

The data layer, and the reference for both the [connector block](/docs/extending/extensions/connectors) and a [server mount](/docs/extending/extensions/server).

- **Sections**: `connections` (named database connections; identifiers and env-var names only) and `data` (dynamic tables: column schema, id strategy, indexes, permissions, `ownerField`; `referenceable`).
- **Providers**: `D1`, `Supabase`, and `Sqlite` classes, each with the four connector capabilities (`dialect`, `deploySchema`, `bindings`, `testConnection`) over a shared Kysely bridge.
- **Mount**: `/_jx/data` (order 20), the canonical table wire contract, fail-closed against `ctx.auth`.
- **Classes**: `TableQuery`, `TableEntry`, `TableInsert`, `TableUpdate`, `TableDelete`, state prototypes that [lower](/docs/extending/extensions/capabilities) to core `Request`/`Function` defs in compiled sites.
- **Studio settings**: **Connections** and **Data Tables** sections (`layout: "map"`), with the `secret` control for connection URLs and the `schema-builder` for table fields. **Test Connection** and **Push Schema** are built on the connector capabilities.

User-level docs: [Databases](/docs/studio/data), [Connections](/docs/studio/data/connections), [Data tables](/docs/studio/data/tables), [Data grid](/docs/studio/data/grid).

## @jxsuite/auth: sessions and permissions

Better Auth behind the connector's tables, and the reference for mount cooperation through the shared context.

- **Section**: `auth`, holding sign-in methods, redirects, roles, and the connection its system tables (`user`, `session`, `account`, `verification`) live on.
- **Mount**: `/_jx/auth` (order 10), serving Better Auth's routes and publishing `ctx.auth = { getSession, authorize }` for the data mount to authorize against. Without it, table rules beyond `public`/`none` deny.
- **Push contribution**: a section-owner `deploySchema` capability contributes the system-table migration to `jx db push` as `kind: "auth"` steps ([Server mounts](/docs/extending/extensions/server)).
- **Classes**: `Session` (the live session, `null` when signed out, and always `null` outside browsers, so static pages render signed-out) and `AuthActions` (`signInEmail`, `signUpEmail`, `signInSocial`, `signOut` handlers to wire onto forms). Both default to client timing via `$studio.stateDefaults`.
- **Studio settings**: the **Authentication** section (`layout: "form"`), with the `secret` control for `secretEnv`. The signing secret itself never touches the project file ([Security and secrets](/docs/extending/extensions/security)).

User-level docs: [Auth and secrets](/docs/studio/data/auth-and-secrets).

## @jxsuite/search: build-time site search

Headless full-text search, and the reference for the [`emit` capability](/docs/extending/extensions/search).

- **Section**: `search`, naming which content collections to index, per-collection fields and boosts, and the output path. `projectData` normalizes it into `_project.search`.
- **Emit**: builds `/search-index.json` at build time from the loaded content collections, as page-level documents plus per-heading section documents with `#anchor` deep links (heading ids come from the parser).
- **Classes**: `Search`, reactive query results in page state, [lowered](/docs/extending/extensions/capabilities) to a core `Function` computed that lazy-loads the bundled MiniSearch client. Defaults to client timing via `$studio.stateDefaults`.
- **Client**: `@jxsuite/search/client`, a headless browser module (`preload`/`query` plus `$src` state conventions) bundled into `/assets/` by the site build; sites author their own search UI over it.
- **Studio settings**: the **Site Search** section (`layout: "form"`).

User-level docs: [Site search](/docs/framework/site/search).

## @jxsuite/feed: syndication feeds

Atom and JSON Feed documents written at build time, and the reference for the [`head` capability](/docs/extending/extensions/capabilities).

- **Section**: `feed`, one entry per feed. Each names the `collection` it syndicates and the `basePath` its entries are served under, and may set a title, a description, the `formats` to emit, the `output` base path, a `pageSize`, and whether to write RFC 5005 `archive` pages.
- **Emit**: writes `/feed.xml` (Atom, RFC 4287) and `/feed.json` (JSON Feed) from the loaded content collection. RSS 2.0 is deliberately not offered: it has no standards body, and every reader handles Atom.
- **Head**: contributes the `<link rel="alternate">` tags that let a browser and a reader discover the feeds, so a page does not have to declare them by hand.
- **Classes**: `Feed`, which owns the section and both capabilities. It registers no format and no state prototype, which makes it the smallest of the six and the easiest to read first.
- **Studio settings**: the **Feeds** section (`layout: "map"`), one entry at a time.

## @jxsuite/email: sending email

Email sent through Cloudflare Email Sending, and the reference for a mount that serves state entries (`stateClasses`, see [Server mounts](/docs/extending/extensions/server)).

- **Classes**: `EmailConnection` (how the site sends: the `send_email` binding or the REST API) and `SendEmail` (one message, fixed at build). Both are state prototypes that lower: a connection to an empty value, a message to a handler that posts the submitting form's fields. `Email` is the mount.
- **Server mount**: `/_jx/email` (order 30), active once a document declares an email entry. It checks a message's guard, fills its templates with the fields it declares, and sends. In the dev server, a connection with no credentials writes an `.eml` file to `.jx/outbox/` instead.
- **Env and bindings**: its `env` role names the variables a REST connection reads and the Turnstile secret, and its `bindings` role asks wrangler for each `send_email` binding. Both are asked about the mount's entries, since it owns no project section.
- **Sections and Studio settings**: none. A connection and its messages are state, edited in the Data panel.

User-level docs: [Sending email](/docs/framework/site/email).

## @jxsuite/commerce: taking payments

Payments through a provider extension, and the reference for a mount that drives connector classes of its own kind (`kind: "commerce"`, see [Server mounts](/docs/extending/extensions/server)).

- **Classes**: `CommerceConnection` (which provider, currency, return URLs, the content type products come from, and the variables holding the credentials) and `Checkout` (what a click buys, fixed at build). Both lower: a connection to an empty value, a checkout to a click handler that posts the element's `data-*` fields and follows the provider's answer. `Commerce` is the mount.
- **Server mount**: `/_jx/commerce` (order 40), active once a document declares a commerce entry. It prices each line from the content the connection points at, which reaches it as `references`, asks the provider for a checkout, and verifies the provider's webhook notifications.
- **Env**: its `env` role names each connection's credential variables, all secret.
- **Sections and Studio settings**: none. A connection and its checkouts are state, edited in the Data panel; the Logic tab's **Checkout…** binds one to a click.

## @jxsuite/commerce-stripe: Stripe

The first commerce provider: a class with a `connector` block of kind `commerce` and provider `stripe`, which the commerce mount receives in `options.connectors`. It opens a Checkout Session with `fetch` and verifies a notification's `Stripe-Signature` with WebCrypto, so it runs on Workers with no SDK. A third-party provider is a package shaped the same way.

User-level docs: [Taking payments](/docs/framework/site/commerce).

## @jxsuite/commerce-square: Square

A commerce provider shaped like the Stripe one: a class with a `connector` block of kind `commerce` and provider `square`. It creates a payment link for the priced lines and verifies a notification's HMAC-SHA256 signature over the notification URL and body, with `fetch` and WebCrypto only.

User-level docs: [Taking payments](/docs/framework/site/commerce#providers).

## @jxsuite/commerce-paypal: PayPal

The `paypal` provider creates an Orders v2 order the visitor approves at PayPal, and adds `completeCheckout`, which the commerce mount's return route calls to capture the payment when the visitor comes back. PayPal verifies its own notifications, so the provider asks its API rather than checking a signature itself.

User-level docs: [Taking payments](/docs/framework/site/commerce#providers).

## @jxsuite/commerce-authorizenet: Authorize.Net

The `authorizenet` provider answers a form post to Authorize.Net's hosted payment page instead of a redirect, the other shape a checkout may take, and verifies a notification's HMAC-SHA512 signature with WebCrypto.

User-level docs: [Taking payments](/docs/framework/site/commerce#providers).

## @jxsuite/storage: external stores

Media kept outside the repository, and the reference for a section owner that drives connector classes of its own kind (`kind: "storage"`).

- **Section**: `storage`, a map of store name to definition. A provider's `entrySchema` describes its own keys, and the composed project schema applies it to the entries that name that provider.
- **Format**: `MediaFolders`, a [content format](/docs/framework/site/external-stores#a-page-for-each-photo-folder) that reads a store itself (`"store": true`) and claims no file extension.
- **Classes**: `Storage`, whose `stores` capability answers one store object per entry. Hosts reach a store only through that contract.
- **Head and env**: its `head` role connects a page to a store's public address early, and its `env` role names the variables each definition reads.
- **What it adds to every provider**: a local cache, optimized sizes, and the reserved folder they are kept in. A provider supplies none of that and can't change it.
- **Studio settings**: the **Storage** section (`layout: "map"`), with **Test Connection**.

User-level docs: [External stores](/docs/framework/site/external-stores).

## @jxsuite/storage-s3: S3

The first storage provider: a class with a `connector` block of kind `storage` and provider `s3`. It signs requests with `fetch` and WebCrypto, with no SDK, and `endpoint` points it at any service with the S3 API. A third-party provider is a package shaped the same way, and `@jxsuite/storage/conformance` is a test suite it can run against itself.

User-level docs: [External stores](/docs/framework/site/external-stores).

## @jxsuite/storage-drive: Google Drive

The `drive` provider reads and fills a folder that is shared with a Google service account. It signs the account's token request with WebCrypto and has no SDK. Drive has no address fit to serve a public site, so the class sets `publicUrls = false`, and its files are always copied into the site.

User-level docs: [A Google Drive folder](/docs/framework/site/external-stores#a-google-drive-folder).

## @jxsuite/storage-webdav: WebDAV

The `webdav` provider reads and fills a directory on a WebDAV server, such as Nextcloud, ownCloud or Apache. It sends plain WebDAV requests with a user name and password, and nothing that only one server understands.

User-level docs: [A WebDAV directory](/docs/framework/site/external-stores#a-webdav-directory).

## How they depend on each other

Auth depends on the connector (its dialect seam and permission types); search and feed both read what the parser loads but depend only on core; email, commerce and storage depend only on core, a commerce provider on commerce, and a storage provider on storage; all of them may depend on core packages; core packages never depend on any of them. That direction is CI-enforced, and it is what guarantees the claim these pages keep making: anything the first-party extensions do, yours can do too.

## Related

- [The anatomy of an extension](/docs/extending/extensions/anatomy): manifests, admission blocks, and the registry.
- [Connectors](/docs/extending/extensions/connectors) and [Server mounts](/docs/extending/extensions/server): the machinery connector and auth are built on.
- [Tutorial: a TOML format extension](/docs/extending/extensions/tutorial-toml-format) and [Tutorial: a guestbook extension](/docs/extending/extensions/tutorial-guestbook): build your own alongside these references.
