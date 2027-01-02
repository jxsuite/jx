---
title: "Tutorial: a guestbook extension"
description: "Assemble a moderated, auth-gated guestbook from extension parts: a project section, a data table, a /_jx/ server mount, and a page form."
spec:
  - extensions.md#15
  - extensions.md#11
  - extensions.md#12
code:
  - extensions/connector/src/Data.class.jxn
  - extensions/auth/src/Auth.class.jxn
---

# Tutorial: a guestbook extension

This tutorial builds `@acme/jx-guestbook`, the spec's second worked example: a moderated, auth-gated guestbook a site enables with one `extensions` line. Where the [TOML tutorial](/docs/extending/extensions/tutorial-toml-format) exercised the format surface, this one demonstrates the full stack: a project file section with a Studio settings form, a data table, a server mount cooperating with auth, and a page that posts to it. It builds **on** the connector and auth extensions as dependencies rather than reimplementing them. Plan on about an hour, reading the first-party sources alongside.

**Prerequisites**: [Project sections](/docs/extending/extensions/project-sections), [Server mounts](/docs/extending/extensions/server), and [Connectors](/docs/extending/extensions/connectors); a test project with `@jxsuite/connector` and `@jxsuite/auth` already enabled ([Databases](/docs/studio/data)).

The spec describes this example at the architecture level, and this tutorial keeps that altitude: each step pins down the declarations and points at the first-party file implementing the same pattern, rather than reprinting implementation code.

## 1. Manifest and fragment

Scaffold the package the same way as the [TOML tutorial](/docs/extending/extensions/tutorial-toml-format): a `package.json` with a `"jx"` field, a `jx-extension.json` whose `name` is the package name and which names one section class (say `Guestbook`), and (because this extension owns a project file section) a project [schema fragment](/docs/extending/extensions/schema-composition) listed under `schemas.project`.

The fragment's schema defines the section value, `{ table, moderation }`: which table entries land in, and whether they await approval. The section class declares ownership plus a generic settings form:

```json
"project": { "key": "guestbook" },
"$studio": { "settings": { "layout": "form" } }
```

You should now see, after enabling the extension in your test project and running `jx schema`, a `guestbook` key validating in the project file, and a **Guestbook** section rendered from your fragment in Studio's Settings, with no Studio code written. The connector's `extensions/connector/schemas/project.fragment.schema.json` and `Data.class.jxn` are the fuller reference for this step.

## 2. The table

The guestbook stores entries in an ordinary connector table instead of hand-rolled SQL. An extension cannot add a table to the `data` section for you, so the project declares it and the `guestbook` section names it. Close it to the public route, because your mount is the only door:

```json
"build": { "adapter": "bun" },
"connections": { "main": { "provider": "sqlite" } },
"auth": { "connection": "main" },
"data": {
  "guestbook": {
    "connection": "main",
    "schema": {
      "type": "object",
      "properties": {
        "name": { "type": "string" },
        "message": { "type": "string" },
        "approved": { "type": "boolean" }
      }
    },
    "permissions": { "read": "none", "insert": "none", "update": "none", "delete": "none" }
  }
},
"guestbook": { "table": "guestbook", "moderation": true }
```

Because this is a standard table, `jx db push` creates it additively, the dev server's local SQLite stand-in serves it, and the Studio [data grid](/docs/studio/data/grid) doubles as your moderation console: tick `approved` there. The grid bypasses table permissions, while `/_jx/data/guestbook` refuses every visitor. You should now see `jx db push` report one `create table` statement for `guestbook`.

## 3. The mount

Moderation needs server-side logic, so the class also declares a [server block](/docs/extending/extensions/server) and a `mount` capability:

```json
"server": { "basePath": "/_jx/guestbook", "order": 30, "module": "@acme/jx-guestbook/worker" }
```

`module` is the package export the deployed worker imports `Guestbook` from, so list `./worker` in your `package.json` `exports`, pointing at the same file as the class's `$implementation`. Ship that file as JavaScript, or build it as the [TOML tutorial](/docs/extending/extensions/tutorial-toml-format) does. The dev server runs the class through `$implementation`, but `jx dev` builds the site before it serves, and that build stops without `module`, as `jx build` does.

Order 30 places it after auth (10) and the data mount (20), so by the time your `mount(options, ctx)` runs, `ctx.auth` is published. The mount returns a fetch-style handler. It finds its table through `options.sections.guestbook`. It opens a database from `options.sections.connections` with the matching provider in `options.connectors`, calling its `dialect` with `{ ...connection, $name: "main" }` so that it opens the same database as `jx db push`. It answers two requests. `GET` returns the approved rows. `POST` accepts an entry from a signed-in visitor (`ctx.auth.getSession`), stamps it unapproved when `moderation` is on, and answers 401 to a visitor with no session. Because the mount queries the database itself, the table's closed permissions do not limit it, and every rule about who may do what lives in this handler. `Auth.mount` in `extensions/auth/src/Auth.class.jxn` is the pattern to copy: per-isolate state in the closure, the handler as the return value, secrets only ever read from `env`.

You should now see `jx dev` answering under `/_jx/guestbook`, with the same behavior the generated worker will have in production.

## 4. The page

The visitor-facing page needs no extension-specific runtime. A `Request` state entry reads `/_jx/guestbook`, and a handler on the form posts to it:

```json
"state": {
  "entries": { "$prototype": "Request", "url": "/_jx/guestbook", "default": [] },
  "name": "",
  "message": "",
  "status": ""
},
"onsubmit": {
  "$prototype": "Function",
  "body": "event.preventDefault(); return fetch('/_jx/guestbook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: state.name, message: state.message }) }).then((res) => { state.status = res.ok ? 'Thanks. Your entry appears once approved.' : res.status === 401 ? 'Sign in to leave a message.' : 'Your entry could not be saved.'; });"
}
```

The `onsubmit` property goes on the `form` element. Each input writes its value into `state` with an `oninput` assignment, and a list maps over `state.entries`. You should now see a signed-out visitor told to sign in, and a signed-in visitor's entry appear in the list after you approve it in the data grid.

## 5. Ship it

A project adds the package and syncs:

```json
{ "extensions": ["@jxsuite/parser", "@jxsuite/connector", "@jxsuite/auth", "@acme/jx-guestbook"] }
```

Then `jx schema && bunx --bun jx db push`, with `BETTER_AUTH_SECRET` set in `.dev.vars` for auth. The local `sqlite` provider needs Bun, which is what `--bun` asks for. You should now have a moderated, auth-gated guestbook with validation in the project file, a Studio settings section, and dev-server parity. None of it required changes to any core package.

## What you built

| Piece               | Mechanism                             | First-party reference                             |
| ------------------- | ------------------------------------- | ------------------------------------------------- |
| `guestbook` section | `project` block + schema fragment     | `extensions/connector/src/Data.class.jxn`         |
| Settings form       | `$studio.settings` (`layout: "form"`) | `extensions/auth/src/Auth.class.jxn`              |
| Entries table       | a `data` table closed to `/_jx/data`  | `extensions/connector/src/Data.class.jxn`         |
| `/_jx/guestbook`    | `server` block + `mount`, order 30    | `extensions/auth/src/Auth.class.jxn`              |
| Page state          | `Request` entry and a form handler    | [Statements](/docs/framework/concepts/statements) |

## Next steps

- [Security and secrets](/docs/extending/extensions/security): the fail-closed rules your mount inherits.
- [Server mounts](/docs/extending/extensions/server): the shared-context contract in full.
- [First-party extensions](/docs/extending/extensions/first-party): the three packages this tutorial leaned on.
