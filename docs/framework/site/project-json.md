---
title: "The project file"
description: "Every key in a Jx site's project file, project.jxn or project.json: identity, defaults, head, style tokens, content types, redirects and build."
spec:
  - site-architecture.md#3
  - site-architecture.md#10
  - schema.md#3.2
code:
  - packages/site/src/context.ts
  - packages/compiler/src/site/context-injection.ts
  - packages/schema/src/type-refs.ts
  - packages/schema/schemas/project.core.schema.json
  - extensions/connector/schemas/project.fragment.schema.json
  - extensions/auth/schemas/project.fragment.schema.json
---

# The project file

> **Studio writes this file for you.** [Project settings](/docs/studio/projects/settings) edits the identity, defaults, and build keys; the [content-type builder](/docs/studio/projects/content-types) writes `content`; the [design-token editor](/docs/studio/design/tokens) writes `style`.

The project file at the project root is the only required configuration file in a Jx site. A new project's is `project.jxn`, written in [Jx Notation](/docs/framework/concepts/jxn-files#a-project-file), which can hold comments. A minimal real one (abbreviated from jxsuite.com):

```kdl
/- kdl-version 2
$schema "./project.schema.json"
project "Jx Suite"

url "https://jxsuite.com"

defaults layout="./layouts/base.jxn" lang=en

build outDir="./dist" trailingSlash=always

// The parser reads Markdown pages and collections.
extensions {
    - "@jxsuite/parser"
}
```

The same settings as `project.json`, which every Jx host reads just as well:

```json
{
  "$schema": "./project.schema.json",
  "name": "Jx Suite",
  "url": "https://jxsuite.com",
  "defaults": { "layout": "./layouts/base.json", "lang": "en" },
  "build": { "outDir": "./dist", "trailingSlash": "always" },
  "extensions": ["@jxsuite/parser"]
}
```

:::doc-note
A project has one project file. Projects created before `project.jxn` became the default have a `project.json`, which keeps working with no change. To move one, run `jx convert project.json --to jxn` in its folder. The examples on other pages show the JSON form, and each key means the same in both.
:::

## Key reference

| Key             | Type                  | Purpose                                                                                                                        |
| --------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `$schema`       | `string`              | Path to the generated `project.schema.json` that editors validate against; `jx schema` writes it                               |
| `name`          | `string`              | Site name, the default `<title>` and `$site.name`                                                                              |
| `url`           | `string`              | Production URL, used for canonical URLs and the sitemap                                                                        |
| `defaults`      | `object`              | `layout`, `lang`, `charset`, `dir`, `shadow`, and `format` (the notation Studio writes new documents in) applied to every page |
| `$head`         | `array`               | Global `<head>` entries injected into every page                                                                               |
| `$elements`     | `array`               | Custom elements available to every page: `$ref` objects or npm specifiers                                                      |
| `$media`        | `object`              | Named breakpoints available in every style object                                                                              |
| `style`         | `object`              | Design tokens (`--` keys) and global element rules                                                                             |
| `state`         | `object`              | Site-wide state, merged read-only into every page                                                                              |
| `$defs`         | `object`              | Shared JSON Schema type definitions for the whole project                                                                      |
| `imports`       | `object`              | `$prototype` name → class path, cascaded to all pages                                                                          |
| `env`           | `object`              | Environment variables the server code reads; see [Environment variables and secrets](/docs/framework/site/environment)         |
| `extensions`    | `array`               | Extension packages providing formats, sections, and classes                                                                    |
| `redirects`     | `object`              | Source path → destination; see [Redirects](/docs/framework/site/redirects)                                                     |
| `i18n`          | `object`              | `defaultLocale`, `locales`, `routing`, `origins`; see [Locales and languages](/docs/framework/site/i18n)                       |
| `copy`          | `object`              | Extra source → destination file mappings copied into the build output                                                          |
| `build`         | `object`              | `outDir`, `trailingSlash`, `adapter`, `sitemap`, `headers`, `deploy`; see [Deployment](/docs/framework/site/deployment)        |
| `images`        | `object`              | Image optimization settings; see [Images](/docs/framework/site/images)                                                         |
| `manifest`      | `object`              | Web App Manifest; see [Manifest and security.txt](/docs/framework/site/deployment#manifest-and-securitytxt)                    |
| `securityTxt`   | `object`              | `.well-known/security.txt`; same link                                                                                          |
| `serviceWorker` | `boolean` or `object` | Optional service worker; see [Service worker](/docs/framework/site/deployment#service-worker)                                  |

Enabled extensions add sections of their own alongside these. The first-party ones:

| Key           | Type     | Contributed by       | Purpose                                                                                   |
| ------------- | -------- | -------------------- | ----------------------------------------------------------------------------------------- |
| `connections` | `object` | `@jxsuite/connector` | Named database connections; see [Connections](/docs/studio/data/connections)              |
| `data`        | `object` | `@jxsuite/connector` | Dynamic tables served over `/_jx/data`; see [Data tables](/docs/studio/data/tables)       |
| `auth`        | `object` | `@jxsuite/auth`      | Visitor accounts and sessions; see [Auth and secrets](/docs/studio/data/auth-and-secrets) |
| `search`      | `object` | `@jxsuite/search`    | Build-time search index; see [Search](/docs/framework/site/search)                        |
| `content`     | `object` | `@jxsuite/parser`    | Content collections; see [Content collections](/docs/framework/site/content-collections)  |
| `feed`        | `object` | `@jxsuite/feed`      | Atom and JSON Feed from a collection; see [Feeds](/docs/framework/site/feeds)             |

## Identity and defaults

`name` and `url` identify the site: `name` is the fallback `<title>` and is exposed to every page as `$site.name`; `url` anchors canonical URLs and sitemap entries. `defaults.layout` wraps every page that doesn't declare its own `$layout` (a page can opt out with `"$layout": false`), and `defaults.lang` sets `<html lang>` site-wide. `defaults.charset` sets `<meta charset>` on every page and defaults to `utf-8`, the only encoding the HTML Standard allows.

## Global head entries

`$head` entries are injected into every page's `<head>`, before layout- and page-level entries:

```json
{
  "$head": [
    { "tagName": "link", "attributes": { "rel": "icon", "href": "/favicon.svg" } },
    {
      "tagName": "meta",
      "attributes": { "name": "viewport", "content": "width=device-width, initial-scale=1" }
    }
  ]
}
```

A page's own `$head` appends to the site-level entries, and replaces one with the same identity, such as a second `<meta name="description">`. The page title is not a head entry: it is the page's `title` property. The full merge order is covered in [SEO and metadata](/docs/framework/site/seo).

## Breakpoints and style tokens

`$media` names media queries once so every component can respond to `"@--md"` without redeclaring the query. `style` holds the global stylesheet: `--`-prefixed keys compile to `:root {}` custom properties, plain camelCase properties style the page root, and nested objects are element selectors applied site-wide. Declaring a scheme query like `"--dark": "(prefers-color-scheme: dark)"` additionally enables the visitor-forced [color-scheme contract](/docs/framework/concepts/color-schemes), so `@--dark` token overrides in `style` become the dark variant of the design.

```json
{
  "$media": { "--md": "(max-width: 768px)", "--sm": "(max-width: 640px)" },
  "style": {
    "--color-accent": "#3b82f6",
    "--radius": "8px",
    "fontFamily": "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    "backgroundColor": "var(--color-bg-primary)",
    "table": { "width": "100%", "borderCollapse": "collapse" }
  }
}
```

Every component in the project can reference `var(--color-accent)` and use `"@--md": { … }` overrides without importing anything. See [Styling](/docs/framework/concepts/styling) for the style object format and [Design tokens](/docs/studio/design/tokens) for the Studio editor.

## Site state and shared types

`state` declares site-wide data. Every page and layout receives it two ways. Under the read-only `$site` entry, each key sits beside `$site.name` and `$site.url`, and a state key with one of those names (or `locales` and `defaultLocale`) never replaces them. As the page's own `state`, each key is copied in unless the page or its layout declares the same key, in which case theirs wins; the copy is ordinary state the page may change. A built page keeps that copy only if something on it still reads `state.<key>` in the browser, so a value read through `$site`, or only in text the build fills in, never adds JavaScript. To keep an entry on every page regardless, declare it in the layout's own `state`.

```json
{
  "state": {
    "siteName": "My Site",
    "socialLinks": [{ "label": "GitHub", "url": "https://github.com/example" }]
  }
}
```

`$defs` holds reusable [JSON Schema type definitions](/docs/framework/concepts/documents), such as shapes for API responses, CMS payloads, or shared value types. A document that references `#/$defs/<Name>` without defining `<Name>` itself gets the project's definition, so a shape declared here is available in every page, layout and component, and a document's own definition of the same name wins. Types are for tooling only and never reach the built page: `jx validate` fails a reference that neither the document nor `project.json` defines, and Studio's Data panel offers these shapes as a value's type.

## Content types

The `content` section defines content collections: folders of Markdown, JSON, or CSV entries with a schema (abbreviated from jxsuite.com, which publishes these docs from the repo's `docs/` folder):

```json
{
  "content": {
    "docs": {
      "source": "../../docs",
      "format": "Markdown",
      "$elements": [{ "$ref": "./components/doc-note.json" }],
      "schema": { "type": "object", "required": ["title"] }
    }
  }
}
```

The keys and query prototypes are covered in [Content collections](/docs/framework/site/content-collections).

## Redirects

`redirects` maps old paths to new ones, taking a plain string for a 301, an object to pick the status, or an object with `rewrite: true` to serve the destination's content without redirecting:

```json
{
  "redirects": {
    "/docs/get-studio": "/docs/start/install/",
    "/legacy/post/:slug": { "destination": "/blog/:slug", "status": 308 },
    "/api/*": { "destination": "https://api.example.com/*", "rewrite": true }
  }
}
```

The status must be one of `301`, `302`, `303`, `307`, `308`. Patterns, rewrites and which rules get an HTML fallback are covered in [Redirects](/docs/framework/site/redirects).

## Copying extra files

`copy` maps files from anywhere in the repository into the build output, which suits artifacts that live outside `public/`:

```json
{
  "copy": {
    "../../packages/schema/project-schema.json": "schema/project/v1/index.json"
  }
}
```

Sources resolve relative to the project root; destinations are paths inside `dist/`. The copies run after `public/` assets, so a mapping can overwrite a public file of the same name.

## Build

`build` controls output: `outDir` (default `./dist`), `trailingSlash`, an optional deployment `adapter`, and sitemap generation. See [the build pipeline](/docs/framework/build) and [Deployment](/docs/framework/site/deployment).

## Environment variables

`env` names each variable the site's server code reads: a value for one that is not secret, or `"secret": true` for one whose value must never be committed. With a Cloudflare adapter, `jx build` writes the values into `wrangler.jsonc`. See [Environment variables and secrets](/docs/framework/site/environment).

## Extensions and imports

`extensions` lists extension packages (bare package names or relative paths) that contribute format classes such as `Markdown` and `Csv`, project sections such as `content`, and `$prototype` classes. `imports` maps a `$prototype` name to a class file for all pages at once; a page-level `imports` entry wins on collision. See [Data prototypes](/docs/framework/concepts/data-prototypes) and [Dependencies and imports](/docs/studio/projects/dependencies).

## Extension-contributed sections

An extension can own a whole top-level key. Listing the package in `extensions` is what turns that key on: `jx schema` composes each enabled extension's schema fragment into `project.schema.json`, so an unlisted extension's section is an unknown key that `jx validate` rejects. Re-run `jx schema` whenever the list changes.

```json
{
  "extensions": ["@jxsuite/parser", "@jxsuite/connector", "@jxsuite/auth"],
  "connections": {
    "main": { "provider": "sqlite" }
  },
  "data": {
    "comments": {
      "connection": "main",
      "permissions": { "read": "public", "insert": "authenticated", "update": "owner" },
      "ownerField": "author_id",
      "schema": {
        "type": "object",
        "properties": { "message": { "type": "string" }, "author_id": { "type": "string" } },
        "required": ["message"]
      }
    }
  },
  "auth": {
    "connection": "main",
    "methods": { "emailPassword": true },
    "redirects": { "afterSignIn": "/", "afterSignOut": "/" }
  },
  "build": { "adapter": "cloudflare-pages" }
}
```

Two rules run through all of them:

- **Names, never values.** Sections carry identifiers and env-var _names_ (`urlEnv`, `secretEnv`, `clientIdEnv`); the secret values live in the git-ignored `.dev.vars` locally and your host's secret store in production. See [Auth and secrets](/docs/studio/data/auth-and-secrets).
- **A section served at runtime needs an adapter.** `connections`/`data` and `auth` are served by extension mounts under `/_jx/`, so `build.adapter` must name a server-capable target; the build fails on static. See [Build output and adapters](/docs/framework/site/deployment).

Studio writes these sections for you from _Settings > Connections_, _Data Tables_, and _Authentication_; see [Databases](/docs/studio/data).

## What documents inherit

Site-level declarations cascade into every page automatically, with no imports needed:

- `$head` entries are prepended to every page's `<head>`.
- `$media` breakpoints and `style` tokens are available in every component.
- `defaults.lang` sets `<html lang>` everywhere.
- `state` merges into page state (the page or its layout wins) and is exposed, read-only, as `$site`.
- `imports` and `$elements` merge with page-level entries (page wins on collision); a `$ref` in the project's `$elements` is relative to `project.json`.

Everything else is deliberate: files in `data/` load via an explicit [`$ref`](/docs/framework/concepts/references), collection data requires `ContentCollection` or `ContentEntry` declarations, and components receive outside data only through [`$props`](/docs/framework/concepts/props-and-scope); scope never leaks across a component boundary.
