---
title: "Connectors"
description: "The connector block that makes a class a database connection provider, and how @jxsuite/connector implements it for D1, Supabase, and SQLite."
spec:
  - extensions.md#12
  - extensions.md#8
code:
  - extensions/connector/src/D1.class.json
  - extensions/connector/src/Data.class.json
  - extensions/connector/src/worker.ts
  - extensions/connector/src/paths-access.ts
  - extensions/connector/src/dialects/bun-sqlite.ts
  - extensions/connector/jx-extension.json
---

# Connectors

A **connector** is a class that provides database connections: it knows how to open a dialect against a backing service, sync table schemas into it, emit deployment bindings, and probe reachability. A class becomes a connector when its descriptor carries a top-level `connector` object plus the connector [capability methods](/docs/extending/extensions/capabilities).

This page covers the declaration contract, then walks the `@jxsuite/connector` extension (the reference implementation) to show how a full data layer is assembled from it. If you want to _use_ databases rather than provide one, start with the user-level [Databases](/docs/studio/data) docs instead.

## The connector block

The D1 provider class, `extensions/connector/src/D1.class.json`, declares:

```json
"connector": {
  "provider": "d1",
  "kind": "sqlite",
  "local": "sqlite",
  "module": "@jxsuite/connector/d1",
  "section": "connections",
  "entrySchema": { "type": "object" }
}
```

| Key           | Meaning                                                                                                                                                                                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`    | Identifier for the backing service (`d1`, `supabase`, `sqlite`).                                                                                                                                                                                                                                                             |
| `kind`        | SQL dialect family: `"sqlite"` \| `"postgres"`. Consumed by dependents needing a dialect type (e.g. auth).                                                                                                                                                                                                                   |
| `section`     | The project section whose entries name this provider in their `provider` key. Used with `entrySchema`.                                                                                                                                                                                                                       |
| `entrySchema` | A JSON Schema object for the provider's own keys in those entries. The composed project schema applies it to the entries that name this `provider`, and refuses any key that neither it nor the section declares.                                                                                                            |
| `local`       | The provider whose class stands in for this one in the dev server's data mount, Studio's data routes and Studio's schema push. `"sqlite"` serves those from a local SQLite file, auto-synced on first use. Other reads, the deployed worker's included, use the connection as declared.                                      |
| `module`      | Bare import specifier for the provider implementation. The generated site worker imports the class from it and hands it to the data mount, so a deployable build requires it once any section entry names this provider, unless the class is a `.class.jxn` file carrying its own TypeScript, which the worker then imports. |

## Connector capabilities

The block grants nothing by itself. Behavior attaches through static capability methods declared in `$defs.methods` by `role`:

| Role             | Signature                                                                   | Consumers                              |
| ---------------- | --------------------------------------------------------------------------- | -------------------------------------- |
| `dialect`        | `(connection, env) → Kysely Dialect`                                        | data mounts, auth, deploy              |
| `deploySchema`   | `(tables, connection, { env, dryRun }) → { statements, applied, warnings }` | `jx db push`, Studio push              |
| `bindings`       | `(connection) → wrangler config fragment`                                   | `jx db push`                           |
| `testConnection` | `(connection, env) → { ok, error?, detail? }`                               | The Test Connection action in Settings |

All four are `scope: "static"` with `timing: ["compiler", "server"]`, so hosts import the implementation and call them without constructing an instance; browser hosts round-trip through the dev server. `env` is where secret values arrive at call time; the `connection` definition itself carries identifiers and env-var names only ([Security and secrets](/docs/extending/extensions/security)).

## The reference implementation

`@jxsuite/connector` builds a complete data layer from these hooks, wired exactly the way a third-party connector would be.

### Providers

Three provider classes each carry a `connector` block plus the four capabilities. Each names the `connections` section, so another extension's provider joins them there instead of replacing them. They are **D1** (Cloudflare, binding-backed inside Workers, HTTP-API-backed for deploys and tests), **Supabase** (postgres over postgres-js/Hyperdrive), and **Sqlite** (file-backed via `bun:sqlite`). Kysely is the shared bridge: one JSON-drivable query and schema builder across all three dialects, on Workers, Bun, and node. A new provider mostly means implementing `dialect`.

### Project sections

The extension also owns two [project sections](/docs/extending/extensions/project-sections):

- `connections`: named connections (`Connections.class.json`). Entries carry identifiers and env-var names only; the Studio settings form uses the `secret` control for values.
- `data`: dynamic tables (`Data.class.json`). Each entry names its connection, a column `schema` (plain Jx field schemas plus relationship refs), an `id` strategy, `timestamps`, `indexes`, `permissions`, and an optional `ownerField`.

### Schema push

`jx db push` (and Studio's **Push Schema** button) plans DDL through each provider's `deploySchema`. The push is **additive-only**: tables and columns are created, never dropped or retyped. A to-one reference between two tables on one connection is created with a foreign key, and the local SQLite stand-in enforces foreign keys as D1 does. `--dry-run` returns the statements without applying. In dev, `local: "sqlite"` connections are stood in with `.jx/data/<connection>.sqlite`, auto-synced on first touch, so pushes and queries work before any cloud account exists.

### The data mount

`Data.class.json` also declares a [server mount](/docs/extending/extensions/server) at `/_jx/data`, order 20. Its handler (`extensions/connector/src/worker.ts`) serves the canonical wire contract (`GET/POST/PATCH/DELETE /_jx/data/:table[/:id]`). Permission rules are evaluated fail-closed against `ctx.auth` from the auth mount. A provider declares no mount of its own. The host hands this mount every provider class in `options.connectors`, and it opens each connection through that class's `dialect`.

### State classes and lowering

Pages consume tables through state classes: `TableQuery`/`TableEntry` for reads, `TableInsert`/`TableUpdate`/`TableDelete` for form-friendly writes. In compiled sites these **lower** to core defs, so no extension code ships to the browser: queries become plain `Request` fetches against `/_jx/data`, and actions become inline `Function` handlers. Read-after-write rides the `_v` convention: lowered queries append `_v=${(state._v || 0)}` to their URL and successful writes bump `state._v`, re-running every query effect on the page.

### Dynamic routes

`Data.resolvePaths` answers the `table` discriminator, so a page with `"$paths": { "table": "products" }` generates one page per row. The shape is `TablePathsSource`, contributed through the connector's document fragment: `table` is required, `param` and `field` default to `id`, and `filter` takes the content filter grammar a table query takes. Rows are read through the connection as declared, with the host's environment (the process environment under `.dev.vars`), so a D1 table needs `CLOUDFLARE_API_TOKEN` and the account id wherever you build, and the dev server's local stand-in does not apply. A table keeping `timestamps` dates each route by the row's `updated_at`. The implementation loads the node reader on demand, so none of it reaches the generated worker.

Before it opens anything, `Data.resolvePaths` checks what the table's connection needs (`assertPathsAccess` in `@jxsuite/connector/paths-access`). A `d1` connection needs `CLOUDFLARE_API_TOKEN` and a `supabase` connection needs the variable its `urlEnv` names; when the host's environment lacks one, it throws a `PathsAccessError` with code `credentials-required` that names the connection and the missing variables. A `sqlite` connection needs no credentials, but inside a Worker it throws with code `filesystem-required`, because there is no disk to open the file from. Every host that loads the connector calls the same capability and reports the reason instead of listing rows. Jx Cloud loads no extension code, so in the cloud editor a table-backed page offers no route values; the build and the desktop app list them.

### Grid support

Studio's [data grid](/docs/studio/data/grid) is the owner console over the same tables. It rides the dev server's `/__studio/data/*` routes rather than the public mount. Those routes intentionally bypass table permission rules and are protected by the dev server's loopback/token boundary instead ([Security and secrets](/docs/extending/extensions/security)).

:::doc-note
Connections, table schemas, permissions, and the push button are documented for Studio users under [Databases](/docs/studio/data), [Connections](/docs/studio/data/connections), and [Data tables](/docs/studio/data/tables). This page describes the extension machinery those surfaces are built on.
:::

## Related

- [Server mounts](/docs/extending/extensions/server): the `/_jx/data` mount and the shared context.
- [Capability methods](/docs/extending/extensions/capabilities): roles, timing, and lowering.
- [First-party extensions](/docs/extending/extensions/first-party): how connector, auth, and parser fit together.
- [Tutorial: a guestbook extension](/docs/extending/extensions/tutorial-guestbook): a table-backed feature built on the connector.
