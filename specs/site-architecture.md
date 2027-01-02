# Jx Site Architecture Specification

## File-Based Routing, Content Collections, Layouts, and Static Site Generation

**Version:** 0.9.52-draft\
**Status:** Partial\
**Updated:** 2027-01-02\
**License:** MIT

---

## Table of Contents

1. [Vision](#1-vision)
2. [Project Structure](#2-project-structure)
3. [Site Configuration](#3-site-configuration)
4. [File-Based Routing](#4-file-based-routing)
5. [Layouts](#5-layouts)
6. [Content Collections](#6-content-collections)
7. [Data Management in Studio](#7-data-management-in-studio)
8. [SEO & Metadata](#8-seo--metadata)
9. [Media Management](#9-media-management)
10. [Inheritance Model](#10-inheritance-model)
11. [Redirect & Rewrite Management](#11-redirect--rewrite-management)
12. [Multi-Page Compilation](#12-multi-page-compilation)
13. [Internationalization](#13-internationalization)
14. [Deployment](#14-deployment)
15. [Application Tier](#15-application-tier)
16. [Standards Alignment](#16-standards-alignment)

---

## 1. Vision

Jx Studio is a visual IDE for the development and management of local-first, statically compiled applications and websites which are composed and deployed via the Jx schema and pipeline.

"Statically compiled" describes how pages are produced, not a ceiling on what a project may be. Every page is prerendered at build time — that never changes — but a project may also carry signed-in users, application data, and server-side logic, served by a generated worker deployed alongside those pages (§14.1, §15).

### 1.1 Design Principles

1. **File-based is canonical.** The filesystem is the source of truth for the project itself. Every page, component, layout, and content entry has a location on disk — no CMS backend and no proprietary store holds what an author edits. Studio is a filesystem editor with a visual canvas. Application data (accounts, sessions, rows an end user creates) is a separate concern living in a database the project connects to, declared in `project.json` by identifier and env-var name only (§15).

2. **Convention over configuration.** Sensible defaults derived from well-known prior art (Astro, Next.js, Eleventy). A `pages/` directory means file-based routing. A `content/` directory means content collections. A `layouts/` directory means shared page shells. Zero configuration required — but overridable.

3. **Static-first, with a real server tier.** All page output is static HTML/CSS/JS: the compiler prerenders every page at build time, and interactivity hydrates as islands in the browser. There is no per-request page rendering. **No server runtime ships by default** — the worker is opt-in via `build.adapter`, and a project that leaves it unset deploys as plain static files. Setting an adapter emits a worker serving `/_jx/*` alongside the same prerendered pages: a single Hono app carrying every server entry the site's pages, layouts, components and `project.json` declare, one route per export name, plus registry-driven extension mounts (§14.1). With no adapter nothing server-side is produced, so a project that declares a server function or an active extension mount fails to build until it sets one (§15.4).

4. **JSON all the way down.** Site configuration is JSON. Page templates are JSON, or Jx Notation, which reads to the same object (`spec.md` §22). Content schemas are JSON Schema. Layouts are JSON or Jx Notation. The only files that are neither are content entries (Markdown, CSV, media) and user-authored JavaScript sidecar functions. This makes the entire project machine-readable and Studio-editable.

5. **Local-first.** No hosted Jx service sits between an author and their project. The dev server runs on localhost and the build writes to a `dist/` folder on disk; nothing in that loop requires an account or a hosted service. (A project that connects to a remote database does reach that database in development too — only connectors declaring a local stand-in, D1 among them, are served from disk instead; §15.4.) Deployment is a file upload to any host — static files alone for a purely static project, those same files plus the generated worker when the project has a server tier (§14). A project that connects to a database points at one the author controls; `project.json` records its name, never its credentials (§15).

### 1.2 What This Spec Covers

This spec defines everything that sits _above_ the component model: how components compose into pages, how pages compose into sites, how content enters the system, how a site grows into an application with accounts and data, and how Studio manages all of it. It answers:

- How to compose a new site with Jx
- How to define datatypes and content collections
- How to manage (add/edit/delete) data in Studio
- How templates (Jx) and datasets (Markdown, CSV, media) correlate on the filesystem
- How to bake SEO metadata into pages
- How to manage redirects, rewrites, and other CMS concerns
- How to manage media assets
- How the inheritance model works (global styles, variables, `<head>` tags, application-wide state)
- How a project builds and deploys, and what each adapter emits
- Where the application tier fits: signed-in users, application data, and server functions (§15)

Content collections (§6) and the application tier (§15) are deliberately different things. A collection is authored content, read at build time and baked into the prerendered page. An application table is end-user data, read and written at request time over `/_jx/data`. Both are declared in committed files — a collection's schema and a table's schema both sit in `project.json` — and both appear in Studio. What differs is where the entries live: a collection's are files in the repository, a table's rows are in the connected database.

Two neighboring specs carry the detail this one only points at: `extensions.md` §11–§13 defines the server-mount, connector, and secrets contracts that `@jxsuite/auth` and `@jxsuite/connector` implement, and `server.md` defines the dev server that stands in for the generated worker locally.

---

## 2. Project Structure

A Jx site project follows a conventional directory layout. Only the project file (`project.jxn` or `project.json`, §2.3) and `pages/` are required — everything else is optional and additive. A file by that name is a project's only if its content agrees: `pages/project.json` is a page with the route `/project`, and Nx keeps a `project.json` of its own in every package of a workspace.

```
my-site/
├── project.json                    # Site configuration (required)
├── pages/                       # File-based routing (required)
│   ├── index.json               # → /
│   ├── about.json               # → /about
│   ├── blog/
│   │   ├── index.json           # → /blog
│   │   └── [slug].json          # → /blog/:slug (dynamic)
│   └── docs/
│       └── [...path].json       # → /docs/* (catch-all)
├── layouts/                     # Shared page shells
│   ├── base.json                # Root layout: <html>, <head>, <body>
│   ├── blog-post.json           # Blog-specific layout
│   └── docs.json                # Documentation layout with sidebar
├── components/                  # Reusable Jx components
│   ├── header.json
│   ├── footer.json
│   └── nav.json
├── content/                     # Content collections (see project.json `content`)
│   ├── blog/                    # "blog" content type
│   │   ├── hello-world.md
│   │   ├── second-post.md
│   │   └── images/
│   │       └── hero.jpg
│   ├── authors/                 # "authors" collection
│   │   └── authors.json
│   └── products/                # "products" collection
│       └── catalog.csv
├── data/                        # Static data files (not collections)
│   └── navigation.json
├── public/                      # Static assets (copied verbatim)
│   ├── favicon.svg
│   ├── robots.txt
│   └── fonts/
├── styles/                      # Shared style partials
│   └── tokens.json              # Design token definitions
└── dist/                        # Build output (generated)
```

### 2.1 Directory Conventions

| Directory     | Purpose                                                        | Required  |
| ------------- | -------------------------------------------------------------- | --------- |
| `pages/`      | File-based routing. Each `.json` file becomes a route.         | **Yes**   |
| `layouts/`    | Layout components. Referenced by pages via `$layout`.          | No        |
| `components/` | Reusable components. Referenced via `$ref` or `$elements`.     | No        |
| `content/`    | Content collections with schema validation.                    | No        |
| `data/`       | Static data files loaded at build time. No schema enforcement. | No        |
| `public/`     | Static assets copied verbatim to `dist/`. No processing.       | No        |
| `styles/`     | Shared style fragments and design tokens.                      | No        |
| `dist/`       | Build output. Ignored by git.                                  | Generated |

### 2.2 Component Co-location

Components may be co-located with their pages. Files prefixed with `_` in the `pages/` directory are excluded from routing (following Astro's convention):

```
pages/
├── blog/
│   ├── index.json               # → /blog (routed)
│   ├── [slug].json              # → /blog/:slug (routed)
│   └── _blog-card.json          # Not routed — local component
```

A co-located component is not routed, and nothing about its location is special to the build: a page or layout that names it in `$elements` (`{ "$ref": "./_blog-card.json" }` from `pages/blog/index.json`) gets it compiled like any component in `components/` (§10.3). One that no document names is not compiled.

### 2.3 The Project File

A project is declared by one file at its root, either `project.jxn` (Jx Notation, `spec.md` §22) or `project.json`. Both parse to the same `ProjectConfig`. A folder holding both is refused, naming both files, rather than one silently winning.

A `project.jxn` declares itself: its first node after any `$` metadata is `project`, whose one optional value is the project's `name`. So a file named `project.jxn` with no such node is an ordinary document, which is what keeps `pages/project.jxn` a page with the route `/project` rather than a false project root for everything beneath it. A file that does not parse is still identified by that node, so a typo does not stop its folder being a project.

Comments and layout in a `project.jxn` survive every save, whether the save came from Studio's settings, a rename that repaired a reference, or a tool. A file that does not parse is reported at its line and column and is never overwritten. A host that hands a project to Studio relays one whose file does not parse with no configuration rather than finding no project, and Studio opens the file as its own text in the Code view, where fixing it is the only edit Project Settings accepts. The desktop application's open still refuses such a folder, naming the file and the reason (`desktop.md` §4.6). The project file never joins a collaboration session, including when a rename moves a shared document onto its path.

`jx convert` moves a project between the two files in place (`compiler.md` §2.3). Studio names the file the project has wherever it names it at all, and tells the assistant which one it is and, for `project.jxn`, how it is written.

### 2.4 Provisioning a Project

> **Status: Implemented.**

Every new project is provisioned with a `project.jxn`, whichever way it is created: `create-jxsuite`, Studio's New Project, the site import, and every starter. A scaffold's `project.jxn` carries a comment explaining `extensions`, which survives every save, and the scaffold adds `.gitattributes` (`*.jxn linguist-language=KDL`) and `.vscode/` settings mapping `*.jxn` to KDL, so the file is highlighted in an editor and in a code review from the first commit. A scaffold or starter holding a `project.jxn` must pin versions of `@jxsuite/compiler` and `@jxsuite/server` that read one, and a test enforces the floor. Its pages, layouts and components are `.jxn` (`spec.md` §22), which every host reads, and which the published `@jxsuite/compiler`, `@jxsuite/server` and `@jxsuite/runtime` a starter pins have read since #554; content entries, data files and schemas stay in their own formats. An existing project is never converted without being asked, and `project.json` keeps working.

---

## 3. Site Configuration

The project file at the project root (`project.jxn`, or `project.json` in an older project, §2.3) defines site-wide settings. The examples in this spec show its JSON form, which is the same data model. It is the only required configuration file.

```json
{
  "$schema": "https://jxsuite.com/schema/project/v1",
  "name": "My Site",
  "url": "https://example.com",

  "defaults": {
    "layout": "./layouts/base.json",
    "lang": "en",
    "charset": "utf-8"
  },

  "$head": [
    {
      "tagName": "meta",
      "attributes": { "name": "viewport", "content": "width=device-width, initial-scale=1" }
    },
    { "tagName": "link", "attributes": { "rel": "icon", "href": "/favicon.svg" } },
    { "tagName": "link", "attributes": { "rel": "stylesheet", "href": "/fonts/inter.css" } }
  ],

  "$media": {
    "--sm": "(min-width: 640px)",
    "--md": "(min-width: 768px)",
    "--lg": "(min-width: 1024px)",
    "--xl": "(min-width: 1280px)",
    "--dark": "(prefers-color-scheme: dark)"
  },

  "style": {
    "--color-primary": "#3b82f6",
    "--color-surface": "#ffffff",
    "--font-sans": "Inter, system-ui, sans-serif",
    "--font-mono": "JetBrains Mono, monospace",
    "@--dark": {
      "--color-surface": "#0f172a"
    }
  },

  "state": {
    "siteName": "My Site",
    "socialLinks": [
      { "label": "GitHub", "url": "https://github.com/example" },
      { "label": "Twitter", "url": "https://twitter.com/example" }
    ]
  },

  "extensions": ["@jxsuite/parser"],

  "redirects": {
    "/old-blog": "/blog",
    "/legacy/post/:slug": { "destination": "/blog/:slug", "status": 301 }
  },

  "build": {
    "outDir": "./dist",
    "trailingSlash": "always",
    "adapter": "cloudflare-pages"
  }
}
```

### 3.1 Configuration Properties

> **Status: Implemented.** Every key below is in the project schema (`packages/schema/defs/project-config.schema.ts`) except `content`, which the parser extension contributes (`extensions/parser/src/Content.class.json`). Each is read by the build or the page context (`packages/site/src/context.ts`, `packages/compiler/src/site/site-build.ts`), except `$schema`, which binds editors to the generated `project.schema.json`, and `$defs`, which is tooling-only and is read by the type-reference resolver that `jx validate` and Studio's Data panel share (`packages/schema/src/type-refs.ts`).

| Property           | Type                  | Description                                                                                                                                                                          |
| ------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `$schema`          | `string`              | The editor binding to the generated `project.schema.json` (extensions.md §5.2)                                                                                                       |
| `name`             | `string`              | Site name, used in default `<title>` and meta tags                                                                                                                                   |
| `url`              | `string`              | Production URL, read without a trailing slash. The base URI every emitted reference resolves against — canonical links, the sitemap, and the path the site is deployed under (§14.7) |
| `defaults.layout`  | `string`              | Default layout applied to all pages that don't specify `$layout`                                                                                                                     |
| `defaults.format`  | `string`              | The notation Studio writes new documents in: `jxn` (default) or `json`. Both are read everywhere; studio.md §8.6                                                                     |
| `defaults.lang`    | `string`              | Default `<html lang>` attribute                                                                                                                                                      |
| `defaults.dir`     | `string`              | Default `<html dir>`: `ltr`, `rtl` or `auto`; omitted when unset (§13.4)                                                                                                             |
| `defaults.shadow`  | `string` or `false`   | Default shadow-DOM mode for every component (spec.md §16.6)                                                                                                                          |
| `defaults.charset` | `string`              | `<meta charset>` on every page (§8.4); `utf-8` unless set, the only value the HTML Standard allows                                                                                   |
| `$head`            | `array`               | Global `<head>` elements injected into every page                                                                                                                                    |
| `$media`           | `object`              | Named media query breakpoints, available to all components                                                                                                                           |
| `style`            | `object`              | Root-level CSS custom properties and global styles                                                                                                                                   |
| `state`            | `object`              | Site-wide state every page and layout reads (§10.4); components get none at build time                                                                                               |
| `redirects`        | `object`              | Static redirect rules (see §11)                                                                                                                                                      |
| `imports`          | `object`              | Import map: `$prototype` name → `.class.json` path (see spec §12.4)                                                                                                                  |
| `extensions`       | `array`               | Extension packages (bare npm names or relative paths) providing formats, connectors, and project sections                                                                            |
| `content`          | `object`              | Content type definitions: name → `source`/`format`/`schema` (see §6)                                                                                                                 |
| `copy`             | `object`              | Declarative file copy map: source path (project-root relative) → destination path (relative to `outDir`)                                                                             |
| `$defs`            | `object`              | JSON Schema type definitions every page, layout and component can reference as `#/$defs/<Name>` (see below)                                                                          |
| `$elements`        | `array`               | Global custom element dependencies (`$ref` objects or npm specifier strings)                                                                                                         |
| `build`            | `object`              | Build output configuration (see §14)                                                                                                                                                 |
| `images`           | `object`              | Image optimization settings (see §9.2)                                                                                                                                               |
| `i18n`             | `object`              | Locales and locale routing (§13.2)                                                                                                                                                   |
| `manifest`         | `object`              | Web App Manifest; absent means none (§14.5)                                                                                                                                          |
| `securityTxt`      | `object`              | `.well-known/security.txt` (§14.5)                                                                                                                                                   |
| `serviceWorker`    | `boolean` or `object` | Optional service worker (§14.6)                                                                                                                                                      |

**Project type definitions.** A document's type reference (`{ "$ref": "#/$defs/<Name>" }`, spec.md §5.2 and §5.3) resolves against the document's own `$defs` first and then against the project's, by definition name: a document that defines `<Name>` shadows the project's whole definition, and a longer pointer (`#/$defs/<Name>/properties/id`) is walked inside whichever definition the name chose. A reference written in `project.json`'s own `$defs` resolves against the project alone. Nothing is copied into a page, because `$defs` has no runtime artifact (spec.md §5.1): `jx validate` reports a reference that resolves in neither place as an error on the file that carries it, and Studio's Data panel offers the document's and the project's definitions as a value's type. The name fallback departs from JSON Schema, which reads `#/…` against the document alone (§16).

### 3.2 Inheritance

Site-level declarations cascade to all pages:

- `$head` entries are prepended to every page's `<head>`
- `$media` breakpoints are available in every component's style objects
- `style` properties prefixed with `--` are compiled to `:root {}` automatically — including inside conditional `@--name` blocks (spec §9.5); element selectors use nested objects
- `state` entries are available to every page and its layout, read-only as `$site.<key>` and as the page's own `state` entries (§10.4)
- `imports` entries cascade to all pages; page-level entries take precedence on collision

Pages may override any inherited value. A page declaring its own `$head` entries appends to (does not replace) the site-level `$head`. A page or its layout may shadow a site-level `state` entry by declaring the same key; `$site.<key>` still reads the site's value.

**The cascade is why editing this file is editing every page.** A bare tag key in `style` compiles to a global rule — `h1 { … }`, not a scoped one — and components render into light DOM, so it applies inside every component instance too. Studio states that blast radius before the first keystroke rather than after the fact (`studio.md` §6.2), and edits `project.json` as a document under undo (`studio.md` §17), because a file whose every property reaches every route is the last place a silent write belongs.

---

## 4. File-Based Routing

> **Status: Implemented.** File-based routing ships (`discoverPages` in `packages/compiler/src/site/pages-discovery.ts`; `fileToRoute`, `matchRoute` and `routePatternProblem` in `packages/site/src/routes.ts`), and `jx build` reports every page file whose name breaks the rules in §4.2.

Inspired by Astro and Next.js, every `.json` file in the `pages/` directory automatically becomes a route. No routing configuration is needed.

> **Standards note:** All URL pattern syntax in this specification (`:param`, `*`, optional `?`, regexp groups) conforms to the [WHATWG URLPattern Standard](https://urlpattern.spec.whatwg.org/), which is included in the [WinterTC Minimum Common API](https://min-common-api.proposal.wintertc.org/). A page route uses two of those forms, a `:param` that is a whole segment and a final `*`, and the build checks every page file's name against the rules in §4.2 that keep it inside them. The check is string rules rather than a `new URLPattern({ pathname: pattern })` call, because the `jx` CLI runs on Node releases that do not ship `URLPattern`; its tests run every accepted and refused shape through `new URLPattern` instead.

### 4.1 Static Routes

The file path determines the URL path:

| File                              | URL                     |
| --------------------------------- | ----------------------- |
| `pages/index.json`                | `/`                     |
| `pages/about.json`                | `/about`                |
| `pages/about/index.json`          | `/about`                |
| `pages/blog/index.json`           | `/blog`                 |
| `pages/blog/first-post.json`      | `/blog/first-post`      |
| `pages/docs/getting-started.json` | `/docs/getting-started` |

A symlink in `pages/` routes as what it points at: a link to a folder is walked as that folder and a link to a page file is that page, so `pages/` itself or any folder in it can be a link into a template other sites share. A dangling link is skipped, and so is a link to a folder the walk is already inside, which would otherwise never end. The `public/` copy follows links the same way: `dist/` receives the files a link points at, never the link. This is the build's behaviour only. Studio's hosts follow a link only when it resolves inside the project root (project-state.md), and the cloud host does not follow links.

### 4.2 Dynamic Routes

Bracket syntax in filenames creates parameterized routes:

| File                         | URL Pattern      | Example                     |
| ---------------------------- | ---------------- | --------------------------- |
| `pages/blog/[slug].json`     | `/blog/:slug`    | `/blog/hello-world`         |
| `pages/[category]/[id].json` | `/:category/:id` | `/products/42`              |
| `pages/docs/[...path].json`  | `/docs/*`        | `/docs/api/runtime/install` |

A parameter is a whole path segment, and a catch-all is the last segment. A parameter name is ASCII letters, digits and `_`, does not start with a digit, and appears once in a path. No routed page file, and no directory above one under `pages/`, may have a name containing `:`, `*`, `?`, `+`, `(`, `)`, `{` or `}`, which URLPattern reads as syntax. A page file that breaks one of these rules is a build error naming the file, because its pattern would fail to parse (`[1st]`, `[id]/[id]`, `c++`), would match URLs its name does not spell (`(marketing)/about` matches `/marketing/about`), or would be one the live preview cannot match (`post-[id]`, `[...path]/edit`). The rest of the site still builds.

A trailing slash is not significant when a URL is matched against a route, so `/docs/*` answers `/docs` as well as `/docs/` and everything under it, and a literal segment matches its percent-encoded spelling, so `pages/café.json` answers `/caf%C3%A9`.

Dynamic route parameters are resolved at build time by querying content collections or providing explicit path sets.

### 4.3 Dynamic Route Resolution

> **Status: Implemented.** The four `$paths` shapes and the extension discriminator ship (`expandDynamicRoutes` in `packages/compiler/src/site/pages-discovery.ts`, the page arithmetic in `packages/site/src/pagination.ts`, `Content.resolvePaths` in `extensions/parser/src/content-loader.ts`), and Studio's picker and canvas page a paged route (`packages/studio/src/page-params.ts`).

A dynamic page must declare which paths it generates. This is done via a top-level `$paths` property:

```json
{
  "$layout": "./layouts/blog-post.json",
  "$paths": {
    "contentType": "blog",
    "param": "slug",
    "field": "id"
  },
  "state": {
    "post": {
      "$prototype": "ContentEntry",
      "contentType": "blog",
      "id": { "$ref": "#/$params/slug" }
    }
  },
  "children": [
    {
      "tagName": "h1",
      "textContent": "${state.post.data.title}"
    },
    {
      "tagName": "article",
      "children": "${state.post.$children ?? []}"
    }
  ]
}
```

**`$paths` shapes:**

```json
// From a content collection — one page per entry
{ "contentType": "blog", "param": "slug", "field": "id" }

// Explicit list
{ "values": ["en", "fr", "de"], "param": "lang" }

// From a data file
{ "$ref": "./data/products.json", "param": "id", "field": "sku" }

// A paged list: one page per pageSize items of a state entry
{ "paginate": { "$ref": "#/state/posts" }, "pageSize": 10 }
```

The compiler iterates `$paths` at build time, injecting each set of parameters into `$params` and compiling one HTML page per entry. A `$ref` data file that cannot be read or parsed, or that is not an array, is a build error naming the route, and every other page still builds.

**Paging a list.** A `paginate` source splits a list the page already declares into numbered pages. It names an entry of the page's own `state`, which must resolve to an array at build time: a `ContentCollection`, any class entry with `timing: "compiler"`, or a literal array. The build resolves the entry once, and the list fills ⌈items ÷ `pageSize`⌉ pages, at least one, so a listing URL exists before its first item does. Each page is compiled with the entry replaced by its slice, so the entry's own `filter`, `sort` and `limit` decide what is paged and in what order, and the query is written once.

The page number fills the route's one parameter that nothing else fills. A catch-all may be empty, so its first page is the list's own URL; a named parameter is always one segment, so every page is numbered:

| File                        | Pages                           |
| --------------------------- | ------------------------------- |
| `pages/blog/[...page].json` | `/blog`, `/blog/2`, `/blog/3`   |
| `pages/blog/[page].json`    | `/blog/1`, `/blog/2`, `/blog/3` |

`$page.params.<name>` is the page number as a string on every page, `"1"` included, even where the URL omits it. `$page.pagination` carries `{ number, pageCount, pageSize, itemCount, first, prev, next, last, pages }`: the URLs are site-absolute route URLs in the form `$page.url` uses, `prev` is `null` on the first page and `next` on the last, and `pages` is `{ number, url, current }[]`, which maps straight into a numbered pager. No `<link rel="prev">` or `<link rel="next">` is injected; a template can emit them from `$page.pagination`. A pager hides a link through a boolean `state` entry that holds an expression (`spec.md` §19.7) and binds the property to it by `$ref`, because a template string in a property yields text and is always truthy.

**A list per value of another parameter.** `each` holds another `$paths` source (any shape above but a paged one, or an extension's), and the list is paged once per value it gives, as a paged archive per tag is: `{ "each": { "contentType": "tags", "param": "tag" }, "paginate": { "$ref": "#/state/posts" }, "pageSize": 10 }` on `pages/tags/[tag]/[...page].json` gives `/tags/news`, `/tags/news/2`, … for every tag. The entry is resolved once per value, with that value among the route's parameters, so a filter reads it as `{ "$ref": "#/$params/tag" }` (§6.4). Only the paged entry is resolved there, so its filter may read route parameters but not the page's other state.

A misconfigured source is a build error naming the route, and that route generates no pages while every other page builds: a `paginate` that is not `{ "$ref": "#/state/<key>" }`, a `pageSize` that is not a positive integer, an `each` that is not a `$paths` source or is itself paged, a route left with other than exactly one parameter for the page number, a key the page's `state` lacks, and an entry that does not resolve to an array. Paged routes are dated in the sitemap by their newest item (§8.4.1) and pair across locales page N with page N, by the directory rule (§13.5). Paging happens where `$paths` is expanded: the build, and Studio's canvas for the page chosen in its route-parameter picker. A host that composes a route by matching its pattern (the live preview, `composeRoute` in `packages/site/src/compose.ts`) renders the entry whole, with no `$page.pagination`.

**A content type that declares a `route`** (§6.1) needs no `param` or `field`: `{ "contentType": "kb" }` is the whole `$paths`. The compiler passes the page's own URL pattern and parameter names to the extension, and each entry's route is matched against that pattern, so one `$paths` serves `pages/kb/[...path].json`, `pages/kb/[category]/[slug].json` and `pages/kb/[category].json` alike, and every page is generated at the URL its entry's links point to. A `ContentEntry` with no `id` binds to the entry whose route is the page's URL. Naming `param` or `field` keeps the shape above. The contract is in [parser.md §9.5](./parser.md).

### 4.4 Route Priority

> **Status: Implemented.** `routePriority` and `compareRoutes` in `packages/site/src/routes.ts` order the build's route table and the live preview's; `resolveRouteCollisions` in `packages/compiler/src/site/pages-discovery.ts` settles two pages generating one URL; the `_` exclusion is in `pages-discovery.ts`.

When multiple routes could match a URL, priority follows Astro's rules. Two routes are compared segment by segment from the left, and the first segment where they differ decides:

1. Static routes over dynamic routes (`/about` beats `/[slug]`): a literal segment outranks a parameter.
2. Named parameters over rest/catch-all (`/[slug]` beats `/[...path]`): a `[param]` segment outranks a `[...rest]` segment.
3. More specific paths over less specific (`/blog/[slug]` beats `/[...path]` and `/[category]/[id]`): because the first difference decides, a literal earlier in the path outranks any parameter after it, so `pages/docs/[...path].json` answers `/docs` and everything under it ahead of `pages/[slug].json`. A route that ends where another continues ranks first, so `/docs` beats `/docs/[...path]`.
4. Files prefixed with `_` are excluded from routing entirely

Routes that tie at every segment (`/blog/[slug]` and `/blog/[id]`, or `about.json` and `about/index.json`) have no priority between them; they are listed by pattern text, then by file path, so every host builds the same table.

**Two pages, one URL.** A build expands every dynamic route (§4.3) before it writes a page, so it sees when two routes generate the same URL (a trailing slash is not significant). The route with priority builds that URL and the build warns, naming the URL and both page files; the other route's page for that URL is not compiled and has no sitemap entry. When neither route has priority, the build fails, naming both files. A `$paths` that yields one URL twice builds it once, with a warning.

### 4.5 Route Params at Runtime

Inside a dynamic page, route parameters surface in two places:

```json
{
  "state": {
    "post": {
      "$prototype": "ContentEntry",
      "contentType": "blog",
      "id": { "$ref": "#/$params/slug" }
    }
  }
}
```

1. **State references** — `{ "$ref": "#/$params/<name>" }` inside a state entry resolves to the parameter value at build time (e.g. a `ContentEntry` id, as above).
2. **`$page.params`** — the compiler injects the resolved parameters into page state as `$page.params`, alongside `$page.url` and `$page.title` (§5.5), and `$page.pagination` on a paged route (§4.3).

There is no bare `${$params.…}` template binding. Parameters are resolved at compile time — each expanded route is compiled with its own literal values, so nothing param-related ships to the browser.

---

## 5. Layouts

Layouts are Jx documents that provide the chrome shared across pages: navigation, a footer, and any other wrapper common to them. The document around them (`<!DOCTYPE html>`, `<html>`, `<head>` and `<body>`) is written by the build, not by a layout (§5.1).

### 5.1 Layout Documents

A layout is a standard Jx file that uses HTML `<slot>` elements — the same mechanism already implemented for custom elements — to indicate where page content is injected:

```json
{
  "tagName": "div",
  "$elements": [
    { "$ref": "../components/site-header.json" },
    { "$ref": "../components/site-footer.json" }
  ],
  "$head": [
    { "tagName": "link", "attributes": { "rel": "stylesheet", "href": "/styles/site.css" } }
  ],
  "children": [
    { "tagName": "site-header" },
    { "tagName": "main", "children": [{ "tagName": "slot" }] },
    { "tagName": "site-footer" }
  ]
}
```

**A layout is body content.** The build writes the document around the composed page: `<!DOCTYPE html>`, `<html>` carrying the `lang` and `dir` of §8.4 and §13.4, the merged `<head>`, and `<body>`. A layout's root is the first element inside `<body>`, so it is an ordinary element such as a `div`. An `html`, `head` or `body` root would nest inside the real `<body>`. Head material a layout contributes is its own `$head`, the layout level of the merge (§8.3). `<meta charset>`, the viewport and `<title>` need no entry, because the build writes them (§8.4). A layout's chrome components are registered in its `$elements` and placed by tag, as in any document (`spec.md` §13.1).

### 5.2 Referencing Layouts from Pages

Pages declare their layout via `$layout`:

```json
{
  "$layout": "./layouts/base.json",
  "title": "About Us",
  "$head": [
    {
      "tagName": "meta",
      "attributes": { "name": "description", "content": "Learn about our company" }
    }
  ],
  "children": [
    {
      "tagName": "section",
      "children": [
        { "tagName": "h1", "textContent": "About Us" },
        { "tagName": "p", "textContent": "We build things." }
      ]
    }
  ]
}
```

The page's `children` are injected at the layout's `<slot>` position via the same `distributeSlots()` algorithm already implemented for custom elements — just run at compile time instead of DOM time. The page's `$head` entries merge with the layout's and site's head entries (§8.3), and its `title` becomes the page's `<title>` (§8.4).

`$layout` paths — like `defaults.layout` — are resolved against the **project root**, not the referencing file. The same `"./layouts/base.json"` works from a page at any directory depth.

If a page omits `$layout`, it uses the default layout from `project.json`. If `$layout` is explicitly set to `false`, no layout wraps the page (useful for standalone pages like landing pages or embeds).

### 5.3 Named Slots

Layouts may define multiple named slots for structured page regions, using the standard HTML `<slot>` element with `name` attribute — identical to how custom element slots already work:

```json
{
  "tagName": "div",
  "$elements": [
    { "$ref": "../components/site-header.json" },
    { "$ref": "../components/site-footer.json" }
  ],
  "children": [
    { "tagName": "site-header" },
    {
      "tagName": "aside",
      "children": [{ "tagName": "slot", "attributes": { "name": "sidebar" } }]
    },
    { "tagName": "main", "children": [{ "tagName": "slot" }] },
    { "tagName": "site-footer" }
  ]
}
```

Pages target named slots via the standard `slot` attribute — the same mechanism consumers already use with custom elements:

```json
{
  "$layout": "./layouts/docs.json",
  "children": [
    {
      "tagName": "nav",
      "attributes": { "slot": "sidebar" },
      "children": [{ "tagName": "a", "href": "/docs/intro", "textContent": "Intro" }]
    },
    {
      "tagName": "article",
      "children": [{ "tagName": "h1", "textContent": "Documentation" }]
    }
  ]
}
```

Children without a `slot` attribute go into the default (unnamed) slot. Fallback content is supported: children of the `<slot>` element are displayed when no matching content is provided — per the HTML spec.

### 5.4 Layout Nesting

> **Status: Implemented.** `layoutLevels` and `resolveLayout` (`packages/site/src/layout.ts`) resolve the chain for the build (`compilePage` in `packages/compiler/src/site/site-build.ts`) and the live preview (`composePage` in `packages/site/src/compose.ts`), and Studio's merged-head preview reads the same levels (`packages/studio/src/panels/head-panel.ts`).

Layouts can reference other layouts, enabling composition:

```json
{
  "$layout": "./layouts/base.json",
  "children": [
    {
      "tagName": "div",
      "className": "blog-wrapper",
      "children": [
        {
          "tagName": "aside",
          "children": [{ "tagName": "slot", "attributes": { "name": "sidebar" } }]
        },
        {
          "tagName": "article",
          "children": [{ "tagName": "slot" }]
        }
      ]
    }
  ]
}
```

This allows `blog-post.json` layout to wrap within `base.json`, providing blog-specific chrome while inheriting the site shell.

Every layout in the chain is resolved as a layout, whatever its depth. Its children fill the slots of the layout it names, and its `state`, `$media`, `style` and `attributes` extend that layout's, key by key, the way a page's extend its layout's.

Its `$head` joins the **layout level** of the head merge (§8.3). The layout level is every layout's `$head`, outermost first, so `blog-post.json` adds its stylesheet to what `base.json` declares, and an inner layout's entry replaces an outer one's under the same key. The page's own `$head` is the page level, which follows.

A layout's `title` is not a page title, at any depth: the page's `<title>` is its own `title`, else the project `name` (§8.4).

A layout that reaches itself through `$layout`, directly or through another layout, is an error naming the chain: `Layout cycle: ./layouts/a.json → ./layouts/b.json → ./layouts/a.json`. The build reports it for each page that uses the layout, and the live preview renders it as that page's problem.

### 5.5 Layout Props

> **Status: Implemented.** `injectContext` (`packages/site/src/context.ts`) writes both objects for the build (`compilePage` in `packages/compiler/src/site/site-build.ts`) and the live preview (`composePage` in `packages/site/src/compose.ts`) from the page's own facts (`readPageFacts` in `packages/site/src/layout.ts`), never from the layout-wrapped document.

Layouts receive page metadata via the `$page` context object:

| Property            | Source                                                                                                                            | Description                                                                                                                                                                           |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$page.title`       | The page's `title` (§8.1), else `$site.name`                                                                                      | Page title, as its `<title>` shows it                                                                                                                                                 |
| `$page.description` | The `content` of the page's own `<meta name="description">`: its `description` property or its `$head` entry, the last one (§8.4) | Meta description; absent when the page declares none                                                                                                                                  |
| `$page.url`         | Computed from file path, with a dynamic route's parameters filled in                                                              | Page URL path, e.g. `/blog/hello`                                                                                                                                                     |
| `$page.params`      | The route's parameters (§4.5)                                                                                                     | `{ name: value }`                                                                                                                                                                     |
| `$page.locale`      | The page's own `$lang`, else the route's locale, else the site default (§13.4)                                                    | BCP 47 language tag                                                                                                                                                                   |
| `$page.dir`         | Derived from `$page.locale`'s script (§13.4)                                                                                      | `ltr` or `rtl`                                                                                                                                                                        |
| `$page.alternates`  | The page's translation set (§13.5)                                                                                                | `{code, label, url, dir, current}[]`                                                                                                                                                  |
| `$page.pagination`  | The paged route (§4.3)                                                                                                            | `{number, pageCount, pageSize, itemCount, first, prev, next, last, pages}`; only on a paged route, and absent where a host matches the route's pattern instead of expanding it (§4.3) |

`$page` describes the page, never the layout around it: a layout's own `title` or `$lang` changes neither `$page.title` nor `$page.locale`. The build resolves a templated `title` or description against the page's state before any template of the layout reads it, so `$page.title` is the text the page's `<title>` shows and `$page.description` is what its description meta carries (§8.2). A layout can therefore write `<meta property="og:title" content="${state.$page.title}">` once and every page, a plain page and a content page alike, gets its own.

The `$site` context provides site-level data:

| Property              | Source                                        | Description                                          |
| --------------------- | --------------------------------------------- | ---------------------------------------------------- |
| `$site.name`          | `project.json` `name`                         | Site name                                            |
| `$site.url`           | `project.json` `url`                          | Production URL                                       |
| `$site.locales`       | `i18n.locales`, canonicalized                 | Declared locales, default first                      |
| `$site.defaultLocale` | `i18n.defaultLocale`                          | The locale `/` serves                                |
| `$site.<key>`         | Each `project.json` `state` entry, as written | Site-wide state; never replaces a name above (§10.4) |

Head entries are not context: the site's, the layout's and the page's `$head` reach `<head>` through the merge (§8.3). A content page's entry is not either: a layout reads it through the page's own state entry (`state.post.data` in §4.3's example), because a page's `state` is merged over its layout's when it is wrapped.

Both objects are state entries, so `${state.$page.title}` binds wherever a page renders; the bare `${$page.title}` resolves only in a template the build evaluates (§8.2), since the interpreting runtime and a hydrated binding see `state` alone (spec.md §6.6). A host that composes one page on demand instead of building the site, the live preview (server.md §3.4), resolves no state and knows no translation set before it renders, so there `$page.title` and `$page.description` read as written and `$page.alternates` is absent. The browser tab is the exception: a templated `title` is bound to `document.title` once the page is mounted, so it follows state that arrives later, and the tab names the site until it can be read. Text around an expression reads as JavaScript writes it, as in a built page (compiler.md §8.1), so a field that is absent from loaded data reads `undefined` there.

---

## 6. Content Collections

Content collections are the data layer for content-driven sites. They bring structure, schema validation, and queryability to plain Markdown, JSON, CSV, and other data files.

### 6.1 Defining Collections

Collections are defined in the `content` key of `project.json`. Each key names a content type:

```json
{
  "$schema": "https://jxsuite.com/schema/project/v1",
  "content": {
    "blog": {
      "source": "./content/blog/",
      "format": "Markdown",
      "schema": {
        "type": "object",
        "properties": {
          "title": { "type": "string" },
          "description": { "type": "string" },
          "pubDate": { "type": "string", "format": "date" },
          "updatedDate": { "type": "string", "format": "date" },
          "author": { "$ref": "#/content/authors" },
          "tags": {
            "type": "array",
            "items": { "type": "string" }
          },
          "draft": { "type": "boolean", "default": false },
          "heroImage": { "type": "string", "format": "uri-reference" }
        },
        "required": ["title", "pubDate"]
      }
    },

    "authors": {
      "source": "./content/authors/",
      "format": "json",
      "schema": {
        "type": "object",
        "properties": {
          "name": { "type": "string" },
          "bio": { "type": "string" },
          "avatar": { "type": "string", "format": "uri-reference" },
          "links": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "label": { "type": "string" },
                "url": { "type": "string", "format": "uri" }
              }
            }
          }
        },
        "required": ["name"]
      }
    },

    "products": {
      "source": "./content/products/catalog.csv",
      "schema": {
        "type": "object",
        "properties": {
          "sku": { "type": "string" },
          "name": { "type": "string" },
          "price": { "type": "number" },
          "category": { "type": "string" }
        },
        "required": ["sku", "name", "price"]
      }
    }
  }
}
```

A content type also takes `exclude` and `where` (which files are entries), `idField`, `route` and `indexRoute` (what each entry is called and where it lives), `links` (how a relative link to an entry with no page is reported) and `alerts` (how GitHub-style callouts render). They let a folder of Markdown written for an editor, an Obsidian vault for example, publish as it is, with no copy or export step:

```json
"kb": {
  "source": "../..",
  "format": "Markdown",
  "exclude": ["internal/**", "Sites/**", "STYLE.md", ".*/**", "**/node_modules/**"],
  "where": { "publish": true, "status": { "$ne": "draft" } },
  "route": "/kb/{category:slug}/{slug}/",
  "indexRoute": "/kb/{dir:slug}/"
}
```

Excluded and filtered files are never routed, queried, linked to, searched or published, and a relative link between two entries resolves to the target's route. The contract is in [parser.md §9.4–§9.6](./parser.md).

A collection whose `source` is a **directory** also publishes that directory at `/content/<type>` — the collection's asset mount ([extensions.md §8.5](./extensions.md)). Files sitting beside the entries (images, downloads) therefore have a stable site URL even when the source lives outside the project, and entries address them relative to themselves. See §9.3.

### 6.2 Collection Shapes

`format` values are **format class names** provided by enabled extensions (§6.5) — `"json"` is the only native built-in. There is no YAML format class.

| Format     | File Type                 | Entry ID                                                                             | Notes                                                        |
| ---------- | ------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `Markdown` | Markdown with frontmatter | Filename (path-based for nested files; `README` stands for its folder, or `idField`) | Body parsed to Jx tree (`$children`); from `@jxsuite/parser` |
| `json`     | JSON objects              | `id` field or filename                                                               | Native built-in — direct data access                         |
| `Csv`      | CSV rows                  | Row index or ID column                                                               | From `@jxsuite/parser`; supports remote (`https`) sources    |

### 6.3 Schema Validation

Collection schemas are standard JSON Schema. The `@jxsuite/schema` package already generates JSON Schema from web platform IDL — the same infrastructure validates content entries.

At build time:

- Every content entry is validated against its collection schema as it loads
- Missing required fields log a **warning** keyed by content type and entry id (e.g. `"blog/hello-world" missing required field "title"`); the build continues
- Type mismatches warn with the expected vs actual type — these are console warnings, not compile errors, and no line numbers are reported
- The `$ref` between collections (e.g., `author` referencing the `authors` collection) is resolved at load time; ids that match no entry in the target collection log a warning and are **left unresolved** in the entry data

In Studio:

- Schema drives form generation for content editing (see §7)
- Autocomplete and inline validation in the content editor

### 6.4 Querying Collections in Pages

Pages access collection data via state entries with `$prototype: "ContentCollection"` or `$prototype: "ContentEntry"`:

```json
{
  "state": {
    "posts": {
      "$prototype": "ContentCollection",
      "contentType": "blog",
      "filter": { "draft": false },
      "sort": { "field": "pubDate", "order": "desc" },
      "limit": 10
    }
  },
  "children": [
    {
      "tagName": "ul",
      "children": {
        "$prototype": "Array",
        "items": { "$ref": "#/state/posts" },
        "map": {
          "tagName": "li",
          "children": [
            {
              "tagName": "a",
              "href": "/blog/${item.id}",
              "textContent": "${item.data.title}"
            },
            {
              "tagName": "time",
              "textContent": "${item.data.pubDate}"
            }
          ]
        }
      }
    }
  ]
}
```

A query reaches past the shape of one flat type in three ways:

- **Several types.** `contentType` may be a list (`["post", "episode"]`). Their entries are one list, filtered, sorted and cut together, so a sort by date interleaves them.
- **Dotted fields.** A rule's `field`, in `filter` and in `sort`, is `id`, a top-level key (one with a dot in its name included), or a dotted path through the entry's data: `terms.category.slug`. A path that crosses an array collects the value in every item, flattened one level, so `{ "field": "terms.category.slug", "op": "contains", "value": "bible" }` asks whether any of the entry's categories is `bible`. A path that finds nothing is `undefined`, and a field with no value contains nothing, so `not contains` keeps that entry.
- **References in a value.** A rule's `value` may be `{ "$ref": "#/$params/<name>" }`, the route's parameter, or `{ "$ref": "#/state/<pointer>" }`, a JSON Pointer into the page's state as it has resolved so far: an entry declared earlier in `state`, such as the `ContentEntry` a single page renders. A reference that finds nothing compares as `undefined`. So a tag archive filters by its own tag, and a post's "related" list by the post's first series while leaving the post itself out.

Studio's form for a collection offers one type and the type's top-level fields; a list of types and a dotted path are written in the JSON.

#### Entry Access

```json
{
  "state": {
    "post": {
      "$prototype": "ContentEntry",
      "contentType": "blog",
      "id": { "$ref": "#/$params/slug" }
    }
  }
}
```

A `ContentEntry` resolves to:

```json
{
  "id": "hello-world",
  "data": {
    "title": "Hello World",
    "pubDate": "2024-01-15",
    "tags": ["intro"]
  },
  "body": "# Hello\n\nThis is my first post.",
  "$children": [
    { "tagName": "h1", "textContent": "Hello" },
    { "tagName": "p", "textContent": "This is my first post." }
  ]
}
```

#### Collection References

The `$ref` syntax in schemas creates cross-collection links. Relationship pointers use the `#/content/<type>` prefix:

```json
{
  "author": { "$ref": "#/content/authors" }
}
```

In a Markdown frontmatter:

```yaml
---
title: My Post
author: jane-doe
---
```

The value `"jane-doe"` is resolved at build time to the matching entry in the `authors` collection by its `id`. Templates can then access `state.post.data.author.data.name`. An id that matches no entry is left as the bare string, with a build warning (§6.3).

### 6.5 Filesystem Correlation

The filesystem structure directly mirrors the logical model:

```
content/                         # Schemas live in project.json `content`
├── blog/                        # "blog" collection
│   ├── hello-world.md           # Entry: id = "hello-world"
│   ├── second-post.md           # Entry: id = "second-post"
│   └── images/                  # Co-located media for blog posts
│       ├── hello-hero.jpg       # Referenced as "./content/blog/images/hello-hero.jpg"
│       └── second-hero.png
├── authors/                     # "authors" collection
│   └── authors.json             # All author entries in one file
└── products/                    # "products" collection
    └── catalog.csv              # All product entries in one file
```

**Key rules:**

- One directory per collection (named after the collection)
- `format` names a **format class** provided by an extension the project enables in `extensions` (e.g. `"Markdown"`, `"Csv"` from `@jxsuite/parser`; see `extensions.md` §3 and §4). A name no enabled extension provides is refused as not a registered format class; declaring the class in `imports` does not register it. `"json"` is the only built-in. When omitted, the format is derived from each file's extension via the format registry: a file source from its own, and a directory source file by file, reading `.json` natively and every extension a format declaring `content` can load, and leaving other files alone.
- Remote `http(s)` sources require an explicit `format` whose class declares `"remote": true` (e.g. `Csv`). There is no implicit remote format. A remote source that cannot be read fails the build; the dev server and Studio show the last copy they loaded and report the failure (`extensions.md` §8).
- For directory-based collections, the named format class's `discover` capability lists entry files; with no `format`, the loader walks the folder itself and takes each file it can read. A source with no `format` and no extension that is not a folder fails the load (a locale's missing folder only warns). Studio's collection grid has one row per file, so in such a folder it lists only `.json` and formats that can write a document back, not a many-record file such as a `.csv`
- Discovery is **recursive**: a document in a subdirectory of the source (`content/blog/2026/hello.md`) is an entry of that collection, while a co-located media file in the same subdirectory is not — an entry is a file whose extension the collection's format claims, or, with no `format`, one that is `.json` or that any content format claims
- For file-based collections (single CSV or JSON file as `source`), one file contains many entries
- Media can be co-located next to content entries
- The collection directory name matches the key in the `content` section of `project.json`

---

### 6.7 Syndication feeds

> **Status: Implemented.** Provided by `@jxsuite/feed`, a first-party extension rather than a compiler built-in: a feed is derived from a content collection, and hard-coding the compiler to one extension's section is the coupling `extensions.md` §1 exists to prevent.

A `feed` section names a collection and the URL prefix its entries are served under:

```json
{
  "feed": {
    "blog": {
      "collection": "posts",
      "basePath": "/blog/",
      "title": "Example Blog",
      "archive": true
    }
  }
}
```

**Atom (RFC 4287) and JSON Feed 1.1. RSS 2.0 is deliberately not offered** — it has no standards body, its `<guid>` semantics were never settled, and every reader handles Atom. The omission is a decision rather than an oversight, which is why it is written down.

**Dates come from the entry, never the build.** The `date` and `updated` frontmatter fields are already normalized to RFC 3339 by the parser (`parser.md` §9.3); an entry with no authored date falls back to `_meta.mtime`. The feed-level `<updated>` is the newest **item** — a feed stamped with the build time re-notifies every subscriber on every deploy. A feed with no dated item at all, an empty collection included, has no newest item to report and says so with the **build time** (`SOURCE_DATE_EPOCH` when set, the clock otherwise, one value for every emitter in the build; `extensions.md` §8.4) rather than the Unix epoch, which a reader shows as 1970. JSON Feed has no feed-level date and is unaffected.

**RFC 5005.** With `archive: true`, entries beyond `pageSize` are written to `/feed/archive/<n>.xml`, linked by `prev-archive` and `next-archive`, each pointing back at the subscription document with `rel="current"`. Archives are chunked **from the oldest end**, so archive 1 keeps its contents as entries are added and only the newest archive changes — RFC 5005 §2 asks that a published archive not change. When a feed holds its entire history it says so with `<fh:complete/>`, and only then: a document trimmed by `pageSize` is not complete even with no archives, and claiming otherwise would be believed.

**Discovery.** The `<link rel="alternate">` tags come from the `head` capability (`extensions.md` §8.6), not from `emit` — emitters run after every page is written and cannot reach a `<head>`. Both formats' links survive the merge because §8.3 keys a link on its `type` as well as its `rel` and `href`.

**A localized collection is several feeds, not one.** When the named collection's `source` carries `{locale}` (§13.3), each language is published in its own URL space — `/feed.xml` and `/fr-ca/feed.xml` — holding only that language's entries, at that language's item URLs, and saying what it carries: `xml:lang` on the Atom feed element, which RFC 4287 §2 makes every child inherit, and JSON Feed's `language` member. One feed mixing three languages is worse than it sounds: a reader subscribes in theirs and receives every post three times, twice in a language they do not read.

Discovery advertises **all** of them, each with `hreflang`. The `head` capability runs before routing and cannot know which locale its page is in — one link per language, and the client picks, which is what `hreflang` on an `alternate` link is for.

## 7. Data Management in Studio

Studio extends from a component editor to a full content management interface.

### 7.1 Project Explorer (Implemented)

The left panel includes a file tree (`Files` tab) that displays the project directory structure. When a site project is detected (i.e., `project.json` exists), the tree auto-expands conventional directories.

Browsing content by collection, rather than by directory, is the Content workspace's home (§7.2; `studio.md` §22.5).

### 7.2 Content Collection Browser

> **Status: Implemented.** The browser ships as the Content workspace's home (`studio.md` §22.5): one collection at a time, the built-in Pages or a declared collection, over a `GridSource` scan with four views and windowed, LRU-capped previews (`packages/studio/src/browse/library-pane.ts`, `library-source.ts`, `library-layouts.ts`, `library-preview.ts`). Cards, Calendar and Board read the entries' own fields (title, picture, summary, date and the grouping field), and a collection's layout and search are the `layout` and `filter` facets of the record its grid saves (`packages/studio/src/grid/grid-layout.ts`). The home has the grid's View panel (`packages/studio/src/grid/saved-views.ts`), and sorts, groups and searches by the grid's own rules (`grid/row-order.ts`).

The **Content home** is the collection browser, over a `GridSource`, so a collection is the same kind of thing as a data table and is windowed by the same primitive. Media is not a collection: it is browsed in the Media workspace (`studio.md` §22.6).

| Layout       | Status          | Description                                                               |
| ------------ | --------------- | ------------------------------------------------------------------------- |
| **Table**    | **Implemented** | Fields, URL (for Pages), Locale and file, as the saved view arranges them |
| **Cards**    | **Implemented** | Hero image, title and summary, with previews mounted only while on screen |
| **Calendar** | **Implemented** | Date-sorted, for date-bearing collections                                 |
| **Board**    | **Implemented** | Grouped by a chosen field                                                 |

**Views are windowed, and the window is the contract.** Rendering a live runtime instance per card does not survive a real project: the measured case is 300 pages in one category, where the whole list is 300 cards and 1,830 DOM nodes against a window's 40 and 270. Previews are mounted by an `IntersectionObserver` and held in an LRU whose cap must exceed one window's worth — a cap smaller than the window thrashes against itself and re-renders continuously.

The layout is selectable per collection and remembered, along with the filter, sort, columns and grouping, as a **saved view**. The collection's grid and the home read and write one record, so a view is saved, applied, deleted and reset from either, and the four `grid.*View` commands act on whichever is on screen. The home's Table draws the view's columns in its order and widths, without the hidden ones; Table and Cards follow its sort and grouping; the search matches the text of any column, or the file's path.

### 7.3 Markdown WYSIWYG Editing (Implemented)

Markdown files (`.md`) open in the **Edit** view (`studio.md` §4.2), a centred-column WYSIWYG canvas where headings, paragraphs, lists, and other block elements are directly editable:

- **Inline rich text:** Click any text block to edit. `Cmd+B` (bold), `Cmd+I` (italic), `Cmd+\`` (code), plus toolbar buttons for `strong`, `em`, `del`, `sub`, `sup`, `u`.
- **Slash commands:** Type `/` in any block to insert headings, paragraphs, lists, blockquotes, images, tables, code blocks, horizontal rules, etc.
- **Bidirectional MD ↔ Jx conversion:** Markdown AST (`remark-parse`) converts to the Jx tree for canvas rendering; on save, the tree converts back to Markdown (`remark-stringify`) with frontmatter preserved.
- **Frontmatter round-trip:** YAML frontmatter is parsed on load (`S.content.frontmatter`) and serialized back on save. Currently stored but not editable via a UI form (see §7.4).

### 7.4 Content Entry Editor

#### Frontmatter Form

> **Status: Partial.** Entry editing is canvas-first (`studio.md` §22.5): an entry with a body is written on the canvas inside its template's layout, and its fields are the Inspector's Entry tab, the same schema-driven form over the same widget mapping the inspector uses (`packages/studio/src/content/entry-inspector.ts` over `mountSchemaForm` in `packages/studio/src/ui/schema-form.ts`). A JSON entry file opens the form-only **entry editor** instead (`content/entry-editor.ts`), and so does a CSV record of a file-backed collection, whose form reads and writes that one row through its file's grid (`content/record-entry.ts`, `studio.md` §22.5). Splicing an entry into its template page's bound body is Pending (`studio.md` §22.5). Five rows of the table below do not ship there: `format: "date"` and `format: "uri-reference"` are plain text fields, a `boolean` is a checkbox rather than a toggle, an `array` of `string` is a row per item with Add and Remove rather than a chip editor (an item with `format: "image"` is the media field, and an array of numbers, yes/no values, enum members or entry references gets the same rows with its own cell control), and an `object` is raw JSON text, except an image object (`{ src, alt?, width?, height?, title? }`), which is the media field over its `src` with an alt text row of its own.

**One editor, two storage shapes.** Where an entry's fields LIVE depends on its format and nothing else: a Markdown entry keeps them in frontmatter, a JSON entry _is_ the document. The editor reads and writes whichever the format declares — forking the editor per format is how a JSON entry came to render a blank form and discard every edit while reporting success.

| JSON Schema Type                     | Widget                                        |
| ------------------------------------ | --------------------------------------------- |
| `string`                             | Text input                                    |
| `string` + `format: "date"`          | Date picker                                   |
| `string` + `format: "uri-reference"` | File picker (opens media browser)             |
| `string` + `enum`                    | Select dropdown                               |
| `number`                             | Number input                                  |
| `boolean`                            | Toggle switch                                 |
| `array` of `string`                  | Tag input (chip editor)                       |
| `array` of `object`                  | Repeatable field group                        |
| `object`                             | Nested form group                             |
| `$ref` to collection                 | Entry picker (dropdown of collection entries) |

#### JSON Data Entry Editing

> **Status: Implemented.** A JSON entry opens the same form as a Markdown one, generated from the collection's schema. Its fields are the document's own properties — see the storage-shape rule above.

#### CSV Editing

> **Status: Implemented**, though not as this section imagined it. A `.csv` entry opens as a **`GridSource`** rather than a bespoke `<sp-table>`, so it inherits the table, the edit buffer, undo and the import path that every other tabular surface uses. Column types still derive from the schema.

### 7.5 Content CRUD Operations

| Operation       | Status          | Action                                                                                                                                                                    |
| --------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Create**      | **Implemented** | Collection-scoped **New Entry**, seeded from the content type's schema defaults so the entry is valid the moment it exists. One creation flow, shared with the file tree. |
| **Read**        | **Implemented** | The Content home lists a collection; opening an entry gives the WYSIWYG canvas inside its layout (Markdown) or the entry editor (JSON).                                   |
| **Update**      | **Implemented** | The Entry tab and the entry editor edit an entry's fields for both storage shapes — Markdown frontmatter and the JSON document itself.                                    |
| **Delete**      | **Implemented** | Context menu → Delete, behind a confirmation that states the reference count (§9.4) and names the entries whose reference fields hold the entry's id.                     |
| **Rename/Move** | **Implemented** | Context menu → Rename. Updates the filename, and therefore the entry id and slug. Reference fields holding the old id are named in the prompt and are not rewritten.      |

### 7.6 Holding Entries Back

> **Status: Implemented.** `compileHold` in `packages/schema/src/content-query.ts` is the one rule. The loader applies it where `where` runs (`finishEntries` in `extensions/parser/src/content-loader.ts`), and Studio's badge, switch, column and perspective read the same rules (`packages/studio/src/content/hold-state.ts`). Evidence: `packages/schema/tests/content-query.test.ts`, `extensions/parser/tests/content-hold.test.ts`, `packages/compiler/tests/site-build-hold.test.ts`, `packages/studio/tests/hold-state.test.ts`.

No web standard defines an entry's publication state for a build to act on. AtomPub's `app:draft` (RFC 5023 §13.1.1) is a request a server may ignore, iCalendar's `STATUS:DRAFT` (RFC 5545 §3.8.1.11) describes a journal entry, and schema.org's `creativeWorkStatus` gives its values only as examples. So Jx gives no field a meaning of its own. A project names its own fields in its schema and says what they imply, per content type, in `hold`:

```json
{
  "content": {
    "work": {
      "source": "./content/work/",
      "hold": [
        { "label": "Draft", "when": { "draft": true } },
        {
          "label": "Pending client review",
          "when": { "client_review": { "$nin": ["approved", "not-needed"] } }
        },
        { "label": "Scheduled", "when": { "publishDate": { "$gt": { "$now": true } } } },
        { "label": "Expired", "when": { "expiryDate": { "$lte": { "$now": true } } } }
      ]
    }
  }
}
```

**An entry is held when any rule matches**, and the first match names why. `when` has the grammar of `where` (§6) and each rule's `label` is the words every surface shows. A type with no `hold` holds nothing, and `draft: true` on such a type is a field like any other.

| Host                         | Held entries                                                                                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `jx build`                   | Left out when the type loads, so every consumer agrees: pages, `$paths`, queries, search, feeds and the sitemap. This is the default, and a host has to ask for anything else |
| `jx build --include-held`    | Kept, for a preview deploy                                                                                                                                                    |
| `jx dev` and Studio's canvas | Kept                                                                                                                                                                          |

A kept entry carries the label as `_meta.hold`, which a page can read to draw a chip. A build reports what it held and why, because an entry that disappears from a site with no message reads as a bug. A held entry's documents are not served from its type's asset mount, and files only it references are not published (§6). A published entry's reference to a held one stays its id, with a warning, as an id that matches no entry does (§6.3), because resolving it would embed the held entry's fields in a published page.

**Only a clean build is clean of them.** `jx dev` builds held entries into the same `dist/`, and a build that does not clean its output (`jx build --no-clean`, Studio's Build Site) writes no held page but does not delete one already there, exactly as it keeps a page whose source was deleted. A deploy runs `jx build`, which cleans by default.

**Three filters answer three questions.** `where` decides what exists, for everyone. `hold` decides what authors can see and production cannot. A `ContentCollection`'s `filter` is one page's query.

**`$now`** is an operand of `$gt`, `$gte`, `$lt` and `$lte`, in `where` as well as `when`: the moment the rule is evaluated. Three rules follow from it:

1. **A value parses by ECMAScript's `Date.parse`.** A date alone is the start of that day in UTC, and a date-time with no offset is the local time of the machine running the build.
2. **A missing field does not match,** so an entry with no `publishDate` is not scheduled.
3. **A value that is not a date fails closed.** A mistyped `publishDate` holds the entry under `hold` and leaves it out under `where`, rather than publishing it early.

`$now` is the build machine's real clock and never `SOURCE_DATE_EPOCH`, because rebuilding one commit must still publish what has come due. **Pages are prerendered, so a date takes effect at the first build after it.** A site that publishes on a schedule runs a build on a schedule.

**In Studio,** a type with a `hold` shows each entry's state: the rule's label or Published, on the tab chip, in the Inspector, in the entry form and on the Library's rows, because publishing something the author believed was private is a mistake made while editing, not while browsing. A rule whose `when` is one field equal to `true` is also a switch that writes that field; a rule on a date or a list of values is shown but set by editing its field. The collection grid leaves held entries out until the author turns on the including-held perspective, which is explicit rather than a hidden default. The Content home always lists every entry with its state, because that is where an author goes to find one.

---

## 8. SEO & Metadata

Every page compiles with proper SEO metadata. The system is declarative — no imperative code required.

### 8.1 Page-Level `$head`

Pages declare their title as a top-level `title`, and the rest of their metadata via `$head`. The compiler resolves these into `<head>` elements:

```json
{
  "title": "My Blog Post — My Site",
  "$head": [
    {
      "tagName": "meta",
      "attributes": { "name": "description", "content": "A great blog post about things" }
    },
    {
      "tagName": "meta",
      "attributes": { "property": "og:title", "content": "My Blog Post" }
    },
    {
      "tagName": "meta",
      "attributes": { "property": "og:description", "content": "A great blog post about things" }
    },
    {
      "tagName": "meta",
      "attributes": {
        "property": "og:image",
        "content": "https://example.com/blog/images/hero.jpg"
      }
    },
    { "tagName": "meta", "attributes": { "property": "og:type", "content": "article" } },
    {
      "tagName": "meta",
      "attributes": { "name": "twitter:card", "content": "summary_large_image" }
    },
    {
      "tagName": "link",
      "attributes": { "rel": "canonical", "href": "https://example.com/blog/my-post" }
    }
  ]
}
```

**An entry is an element with attributes.** Each `$head` entry is `{ tagName, attributes, textContent?, children? }`, and its HTML attributes go under `attributes`, as on any element (`spec.md` §8.3). A head entry's keys never become DOM properties: the build writes the entry as markup, and the interpreting runtime sets only the keys of `attributes` on the element it creates. So a key at the top level of an entry is not an attribute and is not rendered: `{ "tagName": "meta", "name": "description" }` ships as a bare `<meta>`. The build warns about such a key, once per tag and key across the build.

**The title is a property, not an entry.** A page's title is its top-level `title`, from which the build writes `<title>` (§8.4). It is page metadata and never the root element's `title` attribute, whether the root is the page's own (`$layout: false`, or no default layout) or its layout's. A tooltip over the root is written `"attributes": { "title": … }`. A `<title>` entry in `$head` is discarded (§8.3), and the build warns about it.

### 8.2 Templated Metadata

The page's `title`, and the attribute values and `textContent` of a page's or layout's `$head` entries, support template strings referencing state, `$site` and `$page`:

```json
{
  "title": "${state.post.data.title} — ${$site.name}",
  "$head": [
    {
      "tagName": "meta",
      "attributes": { "name": "description", "content": "${state.post.data.description}" }
    },
    {
      "tagName": "link",
      "attributes": { "rel": "canonical", "href": "${$site.url}/blog/${$page.params.slug}" }
    }
  ]
}
```

For content-driven pages, metadata comes directly from the content entry's frontmatter — no duplication.

### 8.3 Head Merge Order

The compiler assembles `<head>` content from three sources, in order:

1. **Site-level** (`project.json` `$head`) — global meta tags, fonts, icons
2. **Layout-level** (the layout document's `$head`, and when layouts nest every layout's, outermost first, §5.1 and §5.4) — shared stylesheets, scripts and other structural tags
3. **Page-level** (the page's `$head`) — the page's description, Open Graph tags and canonical link

Before them come the two entries the build injects itself, `<meta charset>` and the viewport (§8.4), and a later entry replaces an earlier one under the same key. The title is not merged from these layers: `<title>` is written from the page's `title` property after them (§8.4), so a `<title>` entry in any level's `$head` is discarded. The build warns about one, and Studio's Search appearance modal reports it (§8.6). The title is written as text, so markup in it is shown and never read, and no text in a `<script>` or `<style>` entry can end that element.

Deduplication is by `tagName` plus the attribute, read from the entry's `attributes`, that identifies the element: `name` for a `<meta name>`, `property` for a `<meta property>`, and for a `<link>`, `rel` **plus `href` plus whichever of `hreflang`, `type`, `media` or `sizes` is present**. That last part is not pedantry — `rel` and `href` alone are not identity, and the cases where they collide are ones a real site needs: `hreflang="x-default"` conventionally points at the same href as the default locale's alternate, and an RSS and an Atom feed are both `rel="alternate"` differing only in `type`.

An auto-injected entry loses to an author-supplied one under the same key, including the canonical link.

**`rel` values are checked against the IANA Link Relation Types registry.** A misspelled relation — `stylshet`, `canonicial`, `alternative` — is well-formed HTML that renders, passes every other check in this build, and does nothing at all: the stylesheet never loads, the canonical never consolidates. There is no runtime symptom, so the build says so instead.

It is a **warning, never an error**, and reported once per distinct value across the whole build rather than once per page — the mistake that matters lives in the site or layout `$head` and is therefore on every page. Three things are deliberately not reported: registered relations (`link-relations.ts` snapshots the registry CSV and names the date it was taken), `shortcut` (the legacy spelling in `rel="shortcut icon"`, which the HTML Standard handles explicitly), and any absolute URI, which is RFC 8288 §2.1.2's extension mechanism and the one way to express a relation the registry does not carry. The snapshot going stale therefore costs one line of noise, not a broken build.

### 8.4 Automatic SEO

The compiler automatically generates certain tags if not explicitly declared:

| Auto-generated                   | Condition                                                                                                                                                                                     |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<meta charset>`                 | Always (from `defaults.charset`)                                                                                                                                                              |
| `<meta name="viewport">`         | Always, unless the author supplies one                                                                                                                                                        |
| `<title>`                        | Always — page title, falling back to the site `name`                                                                                                                                          |
| `<meta name="description">`      | The page's `description` property (a Markdown page's frontmatter `description`), above the site's and the layout's; a description meta in the page's own `$head` wins (`withPageDescription`) |
| `<link rel="canonical">`         | `url` set: `$site.url` + served path (§8.4.1); not the 404 page (§8.4.2)                                                                                                                      |
| `<meta property="og:url">`       | With the canonical; an author-supplied value wins                                                                                                                                             |
| `<meta property="og:site_name">` | From `$site.name`; an author-supplied value wins                                                                                                                                              |
| `og:image:width`, `:height`      | The page's `og:image` names a local file the build can read (§8.4.4); an author-supplied size wins                                                                                            |
| `<html lang>`                    | From the page's `$lang`, else `defaults.lang`                                                                                                                                                 |
| `<html dir>`                     | From the page's `$dir`, else `defaults.dir`; omitted when neither is set                                                                                                                      |
| `sitemap.xml` entry              | Every indexable page, when `url` is set (§8.4.1)                                                                                                                                              |

A page that has a Markdown twin also gets a `<link rel="alternate">` to it (§8.4.3).

#### 8.4.1 Sitemap & `robots.txt`

When `url` is set in `project.json`, the build emits `dist/sitemap.xml` from the route table — one `<url>` entry per compiled page, each with a `<loc>` (absolute, built from `url` + the route as `build.trailingSlash` serves it via `new URL(route, url)`, so it is identical to the page's `<link rel="canonical">`) and a `<lastmod>` — the page source file's modification time as a **full RFC 3339 timestamp**. The W3C Datetime profile sitemaps.org cites admits both that and a bare `YYYY-MM-DD`; the date-only form threw away any way to tell two edits on one day apart.

- **Requires `url`.** Absolute `<loc>` values cannot be built without it; if `url` is absent the sitemap is skipped with a build warning.
- **Per-page opt-out.** A page sets `$sitemap: false` at its root to be excluded (e.g. thank-you pages). A held entry (§7.6) generates no page, so it needs no opt-out. Two kinds of page are left out without it: a page whose built `<head>` carries `<meta name="robots">` with `noindex` (or `none`), because a sitemap that lists a page the page itself disowns gives a crawler two answers to one question, and the not-found page (§8.4.2). Both are still built and served. Every other page is included.
- **Disable entirely.** Set `build.sitemap: false` (§14.1.1).
- **Dynamic routes** are listed by their expanded concrete URLs, each dated by **the entry it was generated from** rather than by the template. A route's `sourcePath` is the `[slug]` file that rendered it, and a template is edited far more often than the posts beneath it — so dating by the template made an entire archive announce itself as changed whenever the template moved, which is the opposite of what `<lastmod>` is for. A `resolvePaths` result therefore carries the entry's `_meta` (`parser.md` §9.3) beside its route parameters; `_meta` is reserved, is never a route parameter, and is stripped before URL substitution. A route with no entry behind it — an authored page, or a `$paths` shape describing only parameter values — still uses its own file's modification time, which for those is the right answer.
- **Paged routes** (§4.3) are dated by the newest of their template and every item of the paged list that carries `_meta`, because one new or edited entry can move every page.
- **`<loc>` form** is the canonical URL exactly, and both are the route as `build.trailingSlash` serves it (§14.1.1): `/about/` under `"always"`, where the page is written to `about/index.html`, and `/about` under `"never"`, where it is written to `about.html`. The root is `/` either way. An earlier revision left both un-normalized, so a site built with the default `"always"` named URLs other than the ones its host serves. The `hreflang` alternates (§13.5) follow the same rule.
- **Per origin under `origin` routing** (§13.8). Each locale's site root gets a `sitemap.xml` of its own pages, every `<loc>` on that locale's origin, and a `robots.txt` whose `Sitemap:` line names that origin. One sitemap listing several origins is valid only when every host verifies the others, which a static build cannot arrange; one per origin needs nothing.
- **`robots.txt`.** After the `public/` copy, a `Sitemap: <url>/sitemap.xml` line is appended to `dist/robots.txt` (creating a minimal `robots.txt` if none was provided). An existing `Sitemap:` line is left untouched.

Redirect sources are not pages and never appear in the sitemap.

#### 8.4.2 The not-found page

A page at the route `/404` (`pages/404.json`, `pages/404.md`, or any registered page format) is the site's not-found page. Static hosts look for it by name: Cloudflare Pages, GitHub Pages and Netlify serve `/404.html` for a URL nothing answers, and Cloudflare Pages treats a site with no top-level `404.html` as a single-page application, answering every unknown path with the root page. `jx preview` already serves `dist/404.html` for an unknown URL. So the build:

- writes the page to `dist/404.html` under either `build.trailingSlash` setting, and not also to `dist/404/index.html`, since the second is a URL that answers 200 with a page that says the URL is missing;
- gives it no canonical link and no `og:url`, because the URL it answers at is whatever the visitor mistyped;
- leaves it out of the sitemap (§8.4.1);
- writes no Markdown twin for it (§8.4.3), since a twin is of a URL and this page has none;
- names its own script module from the site root (the base path included), since a relative URL would resolve against the mistyped address.

A `404.html` in `public/` is copied over it like any other `public/` file, so a project that wants a hand-written one can ship it. Only the route `/404` is special: `/docs/404` and a locale-prefixed `/fr/404` are ordinary pages. The exception is `origin` routing (§13.8), where each locale is its own site and `/fr/404` is published as the French origin's `/404`; the shared `pages/404.*` is then compiled once per locale that has none of its own.

#### 8.4.3 Export sidecars and how a page points to them

A format that declares `exportTarget` (extensions.md §7) gets a serialized twin of every page, written beside the page's HTML at a path derived from it: with `build.trailingSlash: "always"`, `about/index.html` has `about/index.md`; with `"never"`, `about.html` has `about.md`. For a URL without a file name that is the llms.txt proposal's `index.md`. A twin nobody can find is a twin nobody uses, and `/about/` is not `/about/index.md` to a reader who has not been told, so the page advertises each twin that was written:

```html
<link href="/about/index.md" rel="alternate" type="text/markdown" />
```

The `type` is the format's media type without its parameters, and the `href` is site-absolute, so it carries the deployment's base path like every other URL the build writes (§14.7). This is the discovery the llms.txt proposal recommends (`rel="alternate" type="text/markdown"`).

- **An author's own wins.** A page that already has an alternate of that type, from its own `$head` or its layout, keeps it and gets no second one, like every auto-injected entry (§8.4).
- **Only files that exist.** Twins are serialized before the page is written, and the link is added only for a twin that was. A format that throws or returns nothing for a page leaves that page without a link, and the build still reports the error.
- **No twin for the not-found page** (§8.4.2): the URL it answers at is whatever was mistyped, so there is nothing for a twin to be a twin of. None is written, and none is advertised.
- **A format without a media type** advertises nothing, since an alternate with no type says only that something else exists.
- **A Markdown twin's links are published as the page's are.** Its inline and reference link destinations, and the URLs in any HTML it holds, pass through the same map as the page's HTML: under a base path (§14.7) they are re-rooted onto it, and under `origin` routing (§13.8) a route-table link is published onto its locale's origin. A twin is read the way its page is, links followed, so a twin whose links 404 where the page's work is a broken copy of the page. Fenced code is shipped as written. A format other than Markdown keeps its own syntax and is shipped as serialized.

#### 8.4.4 Social image size and alt text

A link preview is drawn before the image has been fetched, so Open Graph's `og:image:width` and `og:image:height` let a consumer reserve the card's box without downloading the picture. They are a fact about the file, not a decision, so the build states them instead of leaving a page to type them twice and let them drift when the image is replaced.

**A file name is path text.** A `#`, `?` or `%` in a route (`pages/a#b.md`) is percent-encoded wherever the build writes the route as a URL (canonical link, `og:url`, sitemap, language alternates, export links), so it is not read as a fragment, a query or an escape.

**A social image is written as a full address.** When the project sets `url`, a site-absolute `og:image`, `og:image:url`, `og:image:secure_url`, `twitter:image` or `twitter:image:src` that the steps below leave as written is prefixed with it, folder included, because a consumer reads the tag away from the page. Without a `url` it is left as written.

After the head is merged, the build looks at `<meta property="og:image">`. When the head holds neither `og:image:width` nor `og:image:height` and the image is one the build can open, it writes both after `og:image`, as the size a viewer sees (an EXIF orientation that turns the image on its side has already exchanged the two).

- **Local only.** The image is read when its content is a site-absolute path (`/og/card.png`), or an absolute URL under the project's own `url` (`${state.$site.url}/og/card.png`, with that `url`'s path removed), and the file exists under `public/` or an extension's asset mount (extensions.md §8.5). An image in an external store follows storage.md §7. A query or fragment is dropped and a percent-encoded path is decoded. A remote image, a scheme-relative URL, a `data:` URI, a path that climbs out of `public/` and a file that does not exist state no size, because a wrong size is worse than none.
- **Formats.** PNG, JPEG, WebP, TIFF and BMP through the compiler's native core (§9.2), and GIF from its 10-byte header. A file whose header cannot be read (an SVG, an unknown format, no native addon for the platform) states no size and does not fail the build.
- **The author's wins.** A head, from any of the three levels (§8.3), that already carries `og:image:width` or `og:image:height` is left exactly as written, so a card whose image is served from elsewhere declares its own. The one exception is an image the build replaces with a resized derivative, below.
- **No new key.** Nothing in `project.json` or a page's frontmatter names a social image: `og:image` is a `$head` entry, and a layout that wants one default with a per-page override declares it as a `timing: "compiler"` state entry and templates it (§8.2).

A camera original is also larger than some consumers will fetch (Facebook documents an 8 MB limit), so with `images.optimize` on (§9.2) the build publishes a **resized derivative** of a local social image and rewrites the meta to name it. This applies to `og:image`, `og:image:url`, `og:image:secure_url`, `twitter:image` and `twitter:image:src`.

- **When.** The file is local, by the rule above, and either wider than `images.socialWidth` (default 1200 pixels) or not a JPEG or PNG. A JPEG or PNG no wider than the cap is published as written, as is a remote image, a GIF, an SVG and a file whose header cannot be read. `socialWidth: 0` leaves every social image as written.
- **What.** One copy, no wider than the cap and never upscaled, in JPEG, or PNG where the source has transparency, at `quality.jpeg`. AVIF is never written, and `images.formats` and `images.widths` do not apply, because a crawler negotiates nothing. It is a variant like any other: cached (§9.2.5) and copied to `dist/images/_optimized/`. An AVIF source is published as written, since the native core cannot decode it.
- **URL.** Absolute under the project's `url` (a locale's origin under `origin` routing). With no `url`, the path stays root-relative.
- **Size and type.** `og:image:width` and `og:image:height` state the derivative's size and `og:image:type`, where the head has one, its type. Values the author wrote described the file that is no longer named, so they are replaced.
- **Cloudflare.** Under `images.service: "cloudflare"` (§9.2.6) the meta names a transform URL, `/cdn-cgi/image/width=1200,quality=80,fit=scale-down/…`, which keeps a JPEG or PNG in its own format and adds `format=jpeg` for any other source, AVIF included. Like the other transform URLs, it resolves only on a zone with Image Transformations enabled.

The alternative text is not derived, because it describes the picture and only its author can. It is two more `$head` entries, templated from a state entry the same way, so a page overrides only what it needs:

```json
{
  "state": {
    "ogImage": { "timing": "compiler", "default": "/og/default.png" },
    "ogImageAlt": { "timing": "compiler", "default": "The Example card" }
  },
  "$head": [
    {
      "tagName": "meta",
      "attributes": { "property": "og:image", "content": "${state.$site.url}${state.ogImage}" }
    },
    {
      "tagName": "meta",
      "attributes": { "property": "og:image:alt", "content": "${state.ogImageAlt}" }
    },
    {
      "tagName": "meta",
      "attributes": { "name": "twitter:image:alt", "content": "${state.ogImageAlt}" }
    }
  ]
}
```

### 8.5 Structured Data (JSON-LD)

> **Status: Implemented.** A head entry's `textContent` may be an object; the compiler serializes it to JSON inside the tag, and template strings **inside** the object resolve against the same scope as everywhere else — a structured-data block that cannot reference the page it describes would not be much use. The interpreting runtime serializes it identically, so a dev preview and a built page agree.

Pages may include JSON-LD for rich search results:

```json
{
  "$head": [
    {
      "tagName": "script",
      "attributes": { "type": "application/ld+json" },
      "textContent": {
        "@context": "https://schema.org",
        "@type": "BlogPosting",
        "headline": "${state.post.data.title}",
        "datePublished": "${state.post.data.pubDate}",
        "author": {
          "@type": "Person",
          "name": "${state.post.data.author.data.name}"
        }
      }
    }
  ]
}
```

The compiler serializes the `textContent` object to a JSON string within the `<script>` tag, resolving template expressions first. `type` is an HTML attribute like any other, so it goes under `attributes`. Without it the block is a plain `<script>`, which a browser runs as JavaScript rather than reading as JSON-LD.

### 8.6 Studio SEO Panel

> **Status: Implemented.** The `Search appearance` modal ships the merged-`$head` previews with provenance, the counters, the warnings, the grouped live fields and the structured-data form (`packages/studio/src/panels/seo-modal.ts`, `packages/studio/src/panels/head-panel.ts`, `packages/studio/src/panels/structured-data.ts`).
>
> The previews live in a **modal**, `Search appearance`, rather than an inspector tab: they describe the document rather than a selection, and a rendered SERP row is a picture you study at width, not a field you fill in beside four others. They began as a disclosure inside the Document Header card, which Edit no longer draws (`studio.md` §4.2), and outgrew it: a card's job is the handful of values you type while writing, and those are the Inspector's Page tab now.

**The preview shows the MERGED `$head`** (§8.3), not the page's own entries — a page appends to the site's head rather than replacing it, so a preview of the page's half would misreport every title that inherits. Values the page did not author are marked as inherited, naming the donor, in the same provenance vocabulary the inspector uses for style and props.

**There is no score.** Counters and named warnings only. A number out of 100 invites optimising the number, and the number is not the thing.

**One door and a command.** The surface is opened by `document.openSeo` — a document-level command in the palette, with no `aiTool` projection, because a verb whose whole effect is opening a surface for a person is not a tool (`studio-ui-guidelines.md` §12.4) — and projected onto one button in the Inspector's Page tab, beside its `Page` heading, whether the tab is drawing a page's settings or a collection entry's (`studio.md` §6). The tab does not own it, so the palette reaches it by name. (A second button stood at the foot of the Document Header card until Edit stopped drawing that card, `studio.md` §4.2.)

For any page or content entry it shows:

- **Title preview:** Shows how the title will appear in Google search results (truncated to ~60 chars)
- **Description preview:** Shows the meta description (truncated to ~160 chars)
- **OG preview:** Renders a social media card preview (Facebook/Twitter)
- **Structured data:** a form over one Schema.org JSON-LD block (below)
- **Warnings:** missing title, description, Open Graph title, description or image; a counted field over its budget; no site URL; a `<title>` in `$head`; and structured data that is not valid JSON or lacks a property its type requires

The editable fields sit **below** the previews and the warnings, grouped by the preview each group feeds — `Search result` (description, viewport, icon) and `Social card` (the Open Graph four), then `Structured data`, which feeds no preview. Ungrouped they collide: Open Graph carries its own `Title`, `Description` and `Image`, so one flat column gave `Description` two meanings. Every field commits live, and the previews redraw with it.

**Structured data is a form over one block.** The `Structured data` group edits one entry of the page's own `$head`, written as `{ "tagName": "script", "attributes": { "type": "application/ld+json" }, "textContent": { "@context": "https://schema.org", "@type": … } }`, which §8.5 serializes. A type picker offers Article, BlogPosting, NewsArticle, Event, LocalBusiness, Organization, Person and Product, each drawing its common properties as fields; a nested property (`author`, `offers`, `location`, `address`) creates its object with the Schema.org type it needs. Every field takes a template string, resolved as §8.5 says. Changing the type keeps every property; `None` removes the block. The warnings judge this block: text that is not valid JSON, and a property the type's table marks required, where required means what the search engine the table cites requires, since Schema.org requires nothing.

**What the form cannot model it keeps and names.** It edits the first block whose `@type` it offers. A property with no field is kept as written and listed; every other JSON-LD block on the page, and every block the page inherits from the site or its layout, is listed read-only with its donor, the provenance rule the previews follow. The Page panel's custom tags remain where a block is removed.

### 8.7 Bare Specifiers in `$head` and `$elements`

> **Status: Implemented.** `rewriteNpmAsset` in `site-build.ts`; the copy step runs beside sidecar bundling. Resolution runs on all three `$head` levels and both `$elements` levels — see "Every level" below, which is a correction rather than an addition — package subpaths resolve through an import-map prefix key, and an npm `$elements` set is bundled as one self-contained module.

A `$head` entry may name a file inside an installed package by bare specifier rather than by URL — `"@shoelace-style/shoelace/dist/themes/light.css"`. The build **resolves it against the project root and copies the file into `/assets/`** under a flattened, hash-free name derived from the specifier: `/assets/shoelace-style-shoelace-dist-themes-light.css`. The extension is preserved, because both the browser and the host dispatch on it.

`$elements` entries name modules rather than files, so they are **bundled** through the same path a Function-def `$src` takes (`spec.md` §12) and land at the same kind of URL. Bundling rather than copying is what makes the package's own bare imports resolvable: the emitted import map carries two entries, and a component package imports far more than that.

**Every level, not just the project's.** Both keys are legal on the project, on a layout and on a page, and resolution applies wherever they are written. This is stated because it did not hold: the `$head` pass ran over `projectConfig.$head` alone and the `$elements` pass read the layout alone, so the identical declaration written on a **page** was silently skipped — its stylesheet shipped as a bare specifier the browser resolved against the page URL, and its component modules were never imported at all. The page rendered unknown elements with nothing in the build log, because a dropped entry produced no output to be wrong.

**A page whose only components come from npm still gets an import map.** The map is what makes the two external runtime modules resolvable, and it was emitted only alongside Jx component scripts — so a page with npm elements and no Jx components got modules that immediately failed on `Failed to resolve module specifier "lit-html"`.

Copies and bundles share one output directory, so they share one namespace. Two different files that flatten to the same name is a **build error** naming both, never a last-writer-wins overwrite.

**A package subpath resolves through a prefix key.** A `$src` sidecar may import a _subpath_ of a runtime module — `lit-html/directives/class-map.js` — and a package-name external covers the package's subpaths as well, so the specifier survives into the bundle. The import map therefore carries a `/`-suffixed prefix entry beside each exact one (`"lit-html/": "/assets/lit-html/"`), and the build writes the subpaths it finds referenced in every module it emits: bundles, compiled component modules and page modules. Every page that writes its own import map writes the build's whole map, prefix keys included, so a subpath a compiled module imports (a keyed list's `lit-html/directives/repeat.js`, compiler.md §4.7) resolves on a dynamic page as it does on one the component injector gave its map. The set is **discovered from the output**, never enumerated: which subpaths exist is a property of the third-party code a page happens to use.

**The subpath is bundled; only the core is external.** That the package-name external covers subpaths is what makes the specifier survive into a page's bundle, and it is also the trap when the build comes to satisfy it: listing the package in `external` externalises the subpath ENTRY too, so the emitted asset is a re-export of the very specifier the prefix key points back at it — `export * from "lit-html/directives/class-map.js"` served AS `/assets/lit-html/directives/class-map.js`. A self-referential module has an empty namespace, so every page using a directive failed on an undefined import while the build reported success. The externals are therefore decided per import by a hook that can see the **importer**: the entry's own import resolves and is bundled, and everything reached through it that belongs to a runtime package stays external.

**The core is reached through a stub, so a page gets one copy.** A package imports its own core by RELATIVE path from inside itself (`../lit-html.js`), and a bundler keeps an external's specifier exactly as the source wrote it — a rewritten one is not honoured. The shared copy is therefore reached by emitting a stub at the place that relative path lands in the OUTPUT tree, re-exporting the bare specifier the import map already resolves. Two copies of lit on a page is a documented breakage, not a size regression, and a text assertion about the emitted file cannot tell the two apart: the guarantee is proved by loading the asset and reading its exports.

Discovery runs to closure rather than once, because bundling one subpath can reveal the next — a directive importing another directive stays external and is found on the following pass. A graph deeper than the pass budget is a build error rather than a silent truncation: at that depth the likelier explanation is a cycle in the scan than a real dependency chain.

**An npm `$elements` set is bundled as ONE self-contained module**, with nothing external. Two measurements decided this. Bundling each specifier separately against an external framework produced output that threw before defining anything: Bun's codegen for `export *` from an external emits a re-export against a namespace it never imports, and a component package re-exporting its framework is exactly that shape. Inlining per specifier fixes the codegen and gives each component its own framework copy — seven of them on the demo that motivated this. Bundling the set as one entry gives one copy, no external and no import map: 190kb against 462kb, and correct instead of broken.

An unresolvable specifier is a build error too. It was previously rewritten to `/node_modules/<specifier>`, which the dev server happens to serve and which nothing copies into `dist/` — so the page worked while it was being written and lost the file on deploy. A missing dependency now fails the build that would have shipped it.

---

## 9. Media Management

### 9.1 Media Organization

Media files live in two locations:

| Location                            | Purpose                                     | Processing                                                      |
| ----------------------------------- | ------------------------------------------- | --------------------------------------------------------------- |
| `public/`                           | Global static assets (favicon, fonts, PDFs) | Copied verbatim to `dist/`                                      |
| `content/*/images/` (or co-located) | Collection-specific media                   | Optimized at build time; published at `/content/<type>/` (§9.3) |

### 9.2 Image Optimization

The compiler includes a build-time image optimization pipeline, encoded by its own native core (`compiler.md` §14) with nothing else to install. When enabled, it generates responsive image variants, converts formats, and adds performance attributes automatically.

#### 9.2.1 Configuration

Image optimization is configured in `project.json` under the `images` key. All properties have sensible defaults:

```json
{
  "images": {
    "optimize": true,
    "widths": [320, 640, 960, 1280, 1920],
    "formats": ["avif", "jpeg"],
    "quality": { "avif": 65, "jpeg": 80 },
    "sizes": "(max-width: 768px) 100vw, 50vw",
    "lazyLoad": true,
    "picture": true,
    "service": "build",
    "socialWidth": 1200
  }
}
```

| Property        | Type       | Default                            | Description                                                                                                                                  |
| --------------- | ---------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `optimize`      | `boolean`  | `true`                             | Runs the variant pass: variants, the `srcset` or `<picture>`, and `width`/`height` (§9.2.2). Loading attributes do not depend on it (§9.2.7) |
| `widths`        | `number[]` | `[320, 640, 960, 1280, 1920]`      | Pixel widths for responsive `srcset` variants                                                                                                |
| `formats`       | `string[]` | `["avif", "jpeg"]`                 | Output formats: `"avif"` and `"jpeg"` are lossy, `"png"` and `"webp"` lossless (§9.2.2) — `"build"` service only                             |
| `quality`       | `object`   | `{ avif: 65, jpeg: 80 }`           | Lossy quality per format (1–100); the `"cloudflare"` service uses the `webp` value (default 80) as its one quality                           |
| `sizes`         | `string`   | `"(max-width: 768px) 100vw, 50vw"` | Fallback CSS `sizes`, used only when neither the tag nor its container says (§9.2.2)                                                         |
| `lazyLoad`      | `boolean`  | `true`                             | Adds `loading="lazy"` and `decoding="async"` to `<img>` tags (§9.2.7) — independent of `optimize`                                            |
| `picture`       | `boolean`  | `true`                             | Wrap a multi-format image in a `<picture>`, one `<source>` per format (§9.2.2)                                                               |
| `service`       | `string`   | `"build"`                          | `"build"` = encoded at build time; `"cloudflare"` = `/cdn-cgi/image` transform URLs served by Cloudflare (§9.2.6)                            |
| `remoteDomains` | `string[]` | `[]`                               | Hostnames whose remote (https) images get transform srcsets — `"cloudflare"` service only (see §9.2.6)                                       |
| `socialWidth`   | `integer`  | `1200`                             | Widest a local `og:image` or `twitter:image` is published at; `0` leaves social images as written (§8.4.4)                                   |

**One build can leave images alone without the project saying so.** `jx build --no-optimize-images`, `JX_IMAGES_OPTIMIZE` set to `false`, `0`, `no` or `off` in the build's environment, and `buildSite`'s `optimizeImages: false` each build as if `optimize` were `false`: no variant is encoded, the native core is never loaded, and every `<img>` keeps its source, while `lazyLoad` and the focal point apply as they do in any project with `optimize: false`. It is for a build nobody measures, a preview deployment above all, where encoding is most of the build's time. The switch only turns off: any other value of the variable, and its absence, leave the project's own `optimize` in charge, so it cannot turn on what a project turned off. The build says so in one line when it applies.

#### 9.2.2 Build-Time Behavior

With `optimize` on and the `"build"` service, the compiler processes every eligible image (§9.2.3) during page compilation. An `<img>` node and an `<img>` inside pre-rendered `innerHTML`, such as Markdown content, are processed alike: every rule below holds for both.

1. **Widths** — one variant per configured width that is ≤ the source image's natural width; nothing is upscaled. The source's own width is added only when it is **below** the largest configured width: a source smaller than every rung would otherwise produce no variants at all, and one falling between rungs would never be offered at its native resolution. A source larger than the top rung does not get one — the largest configured width is the ceiling the project chose. (Adding it unconditionally meant a 3840 px screenshot emitted a 3840 px variant in every format, encoded on every cold build and offered as a `3840w` candidate no real viewport would select.)
2. **Encoding** — each width × format combination produces one variant, encoded by the compiler's native core (`compiler.md` §7.2, §14). AVIF and JPEG are lossy; PNG and WebP are written losslessly, so listing `webp` produces much larger files and the build warns once. A source with transparency is written as PNG wherever `jpeg` is listed, because JPEG has no alpha channel, and that PNG is offered as `image/png`. EXIF orientation is applied and an embedded colour profile is converted to sRGB. Variants are written into the image cache (§9.2.5) as `{stem}-{width}-{hash}.{format}` (e.g., `hero-640-a1b2c3d4.avif`), where `{hash}` is 8 hex characters digesting the source's bytes, the pipeline version, the format and the quality that format is encoded at. After every route has compiled, the variants the build used are copied to `dist/images/_optimized/`.
3. **Markup** — one of two shapes, decided by how many formats produced variants:
   - **One format** — the `<img>` gains `srcset` (e.g. `hero-320-a1b2.avif 320w, hero-640-a1b2.avif 640w, …`) and the `sizes` step 4 resolves.
   - **Two or more** — the `<img>` is wrapped in a `<picture>` carrying one `<source type="image/…">` per format, best compression first, each with its `srcset` and the `sizes` step 4 resolves, and the `<img>` carries **no** `srcset` and no `sizes`. This is not cosmetic: `srcset` alone carries no format information, so a browser that cannot decode AVIF still selects an AVIF candidate from a mixed list and fails to render it. `<source type>` is the only markup that lets it decline. Set `picture: false` to keep the bare `<img>` and accept that.

   The `<picture>` is a wrapper with no presentation of its own. It is written with `style="display: contents"`, so it draws no box and the `<img>` is the grid or flex item the image's own rules place, in a shadow root too. Each `<source>` is `hidden`, because inside a boxless wrapper a browser would otherwise lay it out as an empty item; `hidden` does not affect which candidate is chosen. The image's `style`, `className` and `id` and the generated class its rules are keyed on (`spec.md` §9.2) all stay on the `<img>`, along with its focal point (§9.2.8), whether the image is written on the page, in a component's definition or inside a component's instance. The `<img>` is then a child of the `<picture>`, so an ancestor's rule reaches it with a descendant selector (`& img`), not a child selector (`& > img`). The same limit applies to a parent's `& > *` or `:first-child` rule: it matches the `<picture>`, which has no box, so name the image in such a rule too. An `<img>` inside a `<picture>` the author wrote is left as written, and a `slot` attribute moves to the generated `<picture>`.

   Each candidate URL is the variant's path with every segment percent-encoded, because a variant is named after its source file and a `srcset` splits candidates on whitespace: `Designer, White.jpg` written raw became the candidate `…/Designer,` with a descriptor of `White-640-a1b2.avif`. The same encoding applies to a variant used as `src`.

   In both shapes the `<img>` `src` becomes the largest emitted variant in a universally decodable format (`jpeg` or `png`) when the project emits one; otherwise it stays the original file. `src` is reached only by a client that understood neither `srcset` nor any `<source type>`, so it has to stay decodable — but the original is the **unresized** source, and a resized variant of the same format is strictly better. A project emitting only `webp`/`avif` keeps the original: a smaller image nobody can decode is not an improvement.

4. **`sizes`** — `sizes` is a promise about layout that the browser keeps absolutely: it selects a candidate from the string before layout exists, and never revisits the choice. A single project-wide default therefore cannot be right for every image on a site — `(max-width: 768px) 100vw, 50vw` describes a half-width image, and applied to a hero that renders full-width inside a 960 px column it is too small on a wide screen and too large on a narrow one. Resolution order, first match wins:
   1. A `sizes` written on the tag.
   2. **Derived from the container** — the narrowest literal `max-width`/`width` in `px` or `rem` declared on the image or any ancestor, emitted as `(max-width: Npx) 100vw, Npx`. This is layout the compiler already holds, so it outranks a project-wide guess. Both properties count on every element, the image included, so `{ "width": "320px", "maxWidth": "960px" }` derives `(max-width: 320px) 100vw, 320px`. The container of an image inside pre-rendered `innerHTML` is the node holding that `innerHTML`, then that node's ancestors.
   3. `images.sizes`, when the project sets one.
   4. Nothing — the browser assumes `100vw`.

   Only literal lengths derive. A `clamp()`, a percentage or a custom property is a real constraint too, but not one the build can resolve, and a wrong `sizes` is worse than none. Only an element's base `style` is read: a length inside a nested block (a media query, a named breakpoint, a pseudo-class, or an ancestor's descendant selector) is not, because which block applies depends on the viewport, so a container that widens at a breakpoint needs `sizes` written on the tag.

5. **Dimensions** — `width` and `height` are the source image's intrinsic dimensions after orientation (prevents layout shift), written unless the author already set either attribute. They come from the variant pass, so an image the pass does not process gets none: with `optimize: false`, for an ineligible image (§9.2.3) or for one that opts out (§9.2.4), the author writes them. A remote source gets none either, nor does an image under the Cloudflare service whose header cannot be read (§9.2.6).
   An image given its size this way is marked `data-jx-sized`, and every page of a build whose variant pass is on carries `:where(img[data-jx-sized]) { height: auto }`. The `height` attribute is a presentational hint that would otherwise stand as the used height: an image styled with a `width` and an `aspect-ratio`, or narrowed by `max-width`, would be drawn at its file's full height. The rule has no specificity, so any author rule for `height` beats it. A page rule does not reach into a shadow root, so an image inside a `$shadow` component still needs its own `height: auto`.
   The rule sits in its own cascade layer, `jx-sized`, declared at the top of the head, so a layered author rule beats it too. The written `width` is still a used width: a rule that sets only an image's `height` or `max-height` has to set `width: auto` as well.

Under the `"build"` service, an eligible source the encoder cannot read, or a native core that cannot load, fails every route that uses the image, with that error: no variant can be produced, and shipping the original silently would hide a corrupt file or a broken install.

Loading attributes are decided separately — see §9.2.7.

#### 9.2.3 Which Images Are Processed

The optimizer processes an image, as a node or inside pre-rendered `innerHTML`, whose `src` is:

- A static path (a string, not a `${...}` template expression)
- A local path (relative or `/`-prefixed) that exists on disk — resolved through an extension asset mount first ([extensions.md §8.5](./extensions.md)), then as §9.3 says; or a file in an external store, `/storage/<store>/<path>`, whose sizes are kept and served as [storage.md](./storage.md) §6 and §7 say
- A raster format the native core decodes, by extension: `.jpg`, `.jpeg`, `.png`, `.webp`, `.tif`, `.tiff`, `.bmp`

**Skipped automatically** — left as written, apart from loading attributes (§9.2.7) and the focal point (§9.2.8):

- External URLs (`http://`, `https://`, `//`, `data:`)
- SVGs (`.svg`) and GIFs (`.gif`), animated or not
- Any other extension, and a path with none: the list above is an allowlist, so a `.ico`, a `.heic` or an upload with no extension never reaches the encoder
- AVIF sources (`.avif`) under the `"build"` service: already in the best format the pipeline writes, so served as written
- Dynamic `src` containing `${...}` template expressions
- Images that already carry a `srcset`
- Images with `data-no-optimize` attribute

Under the Cloudflare service (§9.2.6) a local `.avif` is eligible, since Cloudflare reads it, and an allowlisted remote source is skipped only for a `.svg` or `.gif` path, because a remote URL often has no extension at all.

#### 9.2.4 Per-Image Overrides

Individual `<img>` nodes can override global defaults:

```json
{
  "tagName": "img",
  "attributes": {
    "src": "/images/hero.jpg",
    "alt": "Hero image",
    "sizes": "(max-width: 640px) 80vw, 40vw",
    "fetchpriority": "high",
    "data-no-optimize": true
  }
}
```

- `sizes` — used for this image in place of the container-derived value and the global `sizes` (§9.2.2)
- `srcset` — an image that already has one keeps it and is left out of the variant pass, as with `data-no-optimize`; loading attributes still apply
- `loading="eager"` — prevents `loading="lazy"` from being added (for above-the-fold images)
- `fetchpriority="high"` — marks this image as the largest contentful paint: it is fetched at high priority and never lazy-loaded (§9.2.7)
- `data-no-optimize` — leaves this image out of the variant pass; loading attributes still apply

#### 9.2.5 Caching

The optimizer caches processed images to avoid redundant re-encoding on subsequent builds:

- **Cache location:** `<npm cache>/jxsuite-images/<project directory name>-<digest>/`, holding `manifest.json` and the variants in `_optimized/`. The digest is 8 hex characters of the project root's absolute path, so two projects with one directory name never share a cache. It lives in npm's cache (`npm_config_cache` in the environment, else `npm config get cache`, given 3 seconds to answer) so that a CI host that persists `~/.npm`, as Cloudflare Pages does, persists the variants across builds. When npm does not name its cache, the location is `.cache/images/` in the project.
- **Cache key:** `{contentHash}:{configHash}:{stem}` — MD5 of the source file contents, MD5 of the optimization config (`widths`, `formats`, `quality`) and the pipeline version, and the source's file name without its extension. The name is in the key because it is in the output: variants are named after the source file, so a key of content alone handed a renamed file its old entry and its old variant names. The pipeline version is in it because settings and source bytes say what the output is only while the code between them is fixed.
- **Invalidation:** A cache entry is invalidated when the source image changes (new content hash), the optimization config changes (new config hash), the file is renamed, or a variant file is missing from the cache directory. A variant's filename covers its format and quality (§9.2.2), so a changed setting encodes new files under new names; an existing file is never reused for different bytes.
- **Persistence:** The cache is outside `dist/`, so it survives `dist/` cleanup — a clean build copies the variants back without encoding them
- **Pruning:** After a build in which every route compiled without errors, entries not resolved during the build are removed and their variant files deleted (files shared with a surviving entry are kept), so a persisted cache stays bounded to images in use. Only the variants of entries the build resolved are copied into `dist/images/_optimized/`, whatever else the cache directory holds.

The in-project fallback, `.cache/`, belongs in `.gitignore`.

#### 9.2.6 Cloudflare Images Service

Setting `"service": "cloudflare"` replaces the build-time pipeline with Cloudflare [transform-via-URL](https://developers.cloudflare.com/images/transform-images/transform-via-url/) markup — no code is deployed and no bindings are required, so it works with any adapter as long as the site is served through a Cloudflare zone:

- **No variants are generated at build time** — the native core is only used to read original image dimensions (for `width`/`height` attributes), and the image cache (§9.2.5) is neither read nor written, and nothing is copied to `dist/images/_optimized/`.
- **srcset rewriting** — eligible `<img>` nodes (same skip rules as §9.2.3) get a `srcset` of transform URLs, one per configured width ≤ the original width: `/cdn-cgi/image/width=640,quality=80,fit=scale-down,format=auto/images/hero.png?v=<hash8> 640w, ...` `format=auto` makes Cloudflare negotiate AVIF/WebP per browser; the single `quality` comes from `quality.webp`. The `v` param is an 8-char content hash for cache busting. The original `src` is left untouched as a fallback.
- **Remote sources** — https URLs whose hostname is in `images.remoteDomains` get the same treatment with the full URL as the transform source (every configured width is emitted since original dimensions are unknown; `fit=scale-down` prevents upscaling). The zone must allow resizing from the remote origin (Images → Transformations → Sources).
- **Zone requirement** — Image Transformations must be enabled for the zone (Cloudflare dashboard → Images → Transformations). The build prints a reminder. These URLs do **not** resolve on `*.pages.dev` / `*.workers.dev` preview hosts — only on the production custom domain; previews fall back to the untouched `src` originals.

#### 9.2.7 Loading Attributes

> **Status: Implemented.** `img-loading.ts`, applied by both halves of `image-transform.ts`.

`loading` and `decoding` are decided **once**, by `images.lazyLoad`, for every `<img>` in the project — including images the optimizer skipped and images in projects with `optimize: false`. Declining to generate variants for an image says nothing about when the browser should fetch it.

The compiler adds `loading="lazy"` and `decoding="async"` unless one of three things is true:

| Condition                | Result                                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `lazyLoad: false`        | Nothing is added anywhere                                                                                      |
| The author set `loading` | Left exactly as written, `eager` or `lazy`                                                                     |
| `fetchpriority="high"`   | Nothing is added — a high-priority lazy image is a contradiction the browser resolves by ignoring the priority |

A component's images are decided on its definition, before its module is compiled and before any page prerenders it, so the element's own render writes the same `<img>` (or `<picture>`, §9.2.2) the page was built with; a repeater's `map` template and every `$switch` case are decided with it. An `<img>` already inside a `<picture>` in prerendered markup is left its sources.

A document compiled on its own — outside a project, with no `images` config to read — gets no loading attributes at all. The setting is the project's, and inventing a default for a document that never declared one is how the previous behaviour reached the LCP image in the first place.

**The compiler does not guess which image is the LCP.** That depends on the viewport, not the document, so there is no correct static answer; `fetchpriority="high"` is how the author gives one. Before this contract the static emitter added `loading="lazy"` to every `<img>` that lacked one — outside `images.optimize`, outside the pipeline, and therefore to the LCP image as well, which is the one image on a page that must never be lazy.

#### 9.2.8 Focal Point

> **Status: Implemented.** `applyFocalPoint` in `packages/compiler/src/site/image-transform.ts`, reading the file through `@jxsuite/site/xmp-packet`.

A picture can name its own focal point, the point any crop of it should keep in view, in its embedded metadata: an IPTC Image Region (`Iptc4xmpExt:ImageRegion`) holding a one-vertex polygon in relative units whose role is `areaOfInterest` (`studio.md` §22.6, where Studio writes it). For every `<img>` whose `src` names a project file (resolved as §9.2.3 resolves it, mounts first) or a file in an external store of a format that can hold XMP (JPEG, PNG, WebP or SVG), the compiler reads that point and sets it as the image's `objectPosition` (`25% 80%`), so `object-fit: cover` crops around it. This runs for every image, independent of `optimize`, and changes nothing else:

- The author's own `objectPosition` wins, and a `style` that is not an object is left as written.
- A bound (`${…}`), remote or `data:` `src` names no file, and gets nothing.
- A file with no focal point, a missing file, and one whose metadata does not parse are drawn as they were; a picture whose metadata is damaged is still a picture, not a failed build.
- Each file is read once per build state, keyed by its path, modified time and size.
- An image in an external store is asked for its point without being downloaded (`storage.md` §7).

### 9.3 Referencing Media

In Jx documents:

```json
{
  "tagName": "img",
  "src": "./content/blog/images/hero.jpg",
  "alt": "A hero image"
}
```

The compiler resolves image `src` paths against the **project root**, not the referring file: root-relative paths (`/…`) resolve into the `public/` directory, and relative paths resolve from the project root (e.g. `./content/blog/images/hero.jpg`).

A reference is a URL. Where a file's name holds `#`, `?` or `%`, which a URL reads as a fragment, a query and an escape, the reference percent-encodes it: `public/my hero #1.png` is written `/my%20hero%20%231.png`. The build decodes a reference that names no file as written, so an encoded one reaches its source image. A usage count and a rename also read such a reference as written, so a document that holds the raw name is counted before a delete and repaired by a rename.

#### Content-relative media

Content entries are the exception, and they resolve against **themselves**. A markdown entry references media the way any markdown editor expects — relative to the file:

```markdown
![Alt text](./images/diagram.png)
```

```yaml
heroImage: ./images/hero.jpg
```

When the collection is loaded, such a reference is rewritten to the collection's asset mount (§6.1): `content/blog/images/diagram.png` becomes `/content/blog/images/diagram.png`, which the site build copies into `dist/` and the dev server serves from the original file. The result is content that renders both in a markdown editor and on the built site — including collections whose `source` points outside the project, where no project-root path could reach the file at all.

The rewrite is deliberately conservative. A value is remapped only when it:

- appears as an element `src`/`poster`, or in a frontmatter field the collection schema declares `"format": "uri-reference"`;
- is relative — not `/…`, not `scheme:…`, not `#…`, and carries no `${…}` template;
- resolves against the entry's own directory to a **file that exists**, inside the collection directory.

One absolute form is remapped as well: the asset's own published address, the project's `url` followed by the collection's mount path (`https://example.com/content/blog/images/diagram.png`), when the file it names is on disk in that collection (parser.md §9.2). It is for a collection whose assets are not committed beside its entries, where no relative path would show a reader of the source the picture. With the file on disk the build optimizes and copies it as it does a relative reference; without it the address is left as written and loads from the published site.

Anything else is left exactly as authored, so existing project-root-relative paths keep their meaning. A relative `src` that resolves to nothing is reported as a warning naming the entry. The raw markdown `body` is never rewritten — it is the round-trip source Studio writes back to disk — and `href` links are out of scope: links between entries are routes, not assets.

#### Editors that open an entry standalone

The rewrite above runs when a **collection** is loaded. An editor that opens a single entry as a document — Studio's canvas does — never triggers it, and would render the authored path against the editor's own document URL instead of the entry's. Such an editor MUST apply the same mapping to whatever it renders, so the preview shows the URL the built site serves. Two rules bound it:

- Map the **render** representation only. The authored relative reference is what round-trips to disk; rewriting the source would break both the markdown-editor property above and serialization.
- Use the same containment math (`assetUrlFor`) and the same eligibility rules, so a preview can never claim a URL the build would not produce.

A browser-hosted editor cannot perform the existence check, so it maps optimistically: a reference to a missing file resolves to its mount URL and 404s there rather than 404ing against the editor's document. Both are broken; the mount URL is the failure the build would also report.

#### Editors whose host does not serve the site URL space

The mapping above assumes the editor's own origin answers a site URL — that `/hero.jpg` reaches `public/hero.jpg` because something on that origin serves the published site. A local editing server is that thing; a multi-tenant editor origin is not, and there a site URL reaches the editor's own application shell instead. Behind a single-page-app fallback it reaches it at **HTTP 200**, so the failure is silent: the image renders broken and nothing is logged.

Such an editor MUST NOT emit site URLs at all. It MUST resolve every authored reference to the **project file** it names and address that file by path, under a base its host serves:

- A content-relative reference resolves against the entry's own directory, which is already a project path — `content/blog/images/hero.jpg`. **The mount detour disappears**: a mount publishes a file at a site URL, and this editor is not using site URLs.
- A site-absolute reference is resolved the way a **build** resolves it — `public/…` first, then a mount's directory — never the way a local editing server does, whose extra project-root lane is a compatibility affordance and not part of this contract. An editor with no filesystem cannot probe, so it must take the build's answer: the preview's job is to agree with the deployed site.
- A reference that names no project file — an absolute URL, a `data:` URI, a template — is left exactly as authored.

An editor that declares this and gives no base has said its site URLs are wrong without saying what is right, and MUST leave every reference untouched rather than invent one.

#### Tools that ask about a reference, rather than render one

A usage count and a rename refactor resolve the same authored references a renderer does, in the opposite direction: given a FILE, which documents name it? That is the same lane math read backwards, and it belongs to the engine that answers the question — not to each host that asks it. A host-side workaround (querying every authored spelling of a file and unioning the answers) can make a COUNT come out right, and cannot make a rewrite come out right at all, because the rewrite happens inside the engine.

So the contract binds the engine, both ways:

- A rooted reference resolves through every lane the host serves, and a match against **any** of them is a usage. Where two lanes both name an existing file the reference is genuinely ambiguous, and a warning shown before a destructive action counts both.
- A rewritten rooted reference is re-emitted through the lanes a **build** publishes, falling back to the project-root lane only for a file no build would publish. A `public/` file must come back as `/hero.jpg`, never `/public/hero.jpg`: the second resolves on a local editing server and 404s on the deployed site, which is the failure mode this section exists to prevent.
- A reference the engine counts but **cannot** write is NAMED in the report rather than dropped. A rename that reports success while leaving a reference pointing at a moved file is worse than one that never claimed to fix it, because the claim is what stops the author looking.
- Writing a reference back does not require the document to round-trip. A format that can be read but not re-emitted — a CSV collection is a data source entries are loaded FROM, and re-emitting one would mean choosing a quoting style, a line ending and a column order the author already chose — may instead declare that it can replace authored VALUES in its own source text and change nothing else (`extensions.md` §8's `rewrite`). That is all a rename ever needed, so a reference inside such a file is repaired rather than left as a remainder. What stays un-writable is a document that fails to parse, and a structural change no list of value edits can express: renaming a custom-element tag inside a format with no serializer.
- A reference is not always a VALUE, and not always shaped like a file. `project.json`'s `copy` map names the files it copies in its **keys**, and a content collection's `source` may name a **directory**, which carries no extension for the shape rule below to recognise. Both sit at a key the engine already knows by name, so both are read by name. The other half of `copy` is the counterexample that makes the rule: its values are destinations inside `outDir`, a directory no rename inside the project can move, so they are not references and are never rewritten.
- A link to a page is a URL and names no file. An `href`, or a component prop whose name ends in `href` (its declared default included), that holds a site-rooted address is read against the routes of `pages/`: a usage count for a page, or for a folder of pages, includes the links to its address, and a rename or move writes the new address in their place, keeping the authored trailing slash, query and fragment. `/` is never rewritten, because it names the home page whichever file that is, and a dynamic route is not matched. A link whose page moves to an address no link can name (a dynamic or private one, or outside `pages/`) is left as written.
- A rewritten reference keeps the style the author wrote, trailing slash included. A directory `source` re-emitted without one is a diff on a line the rename had no business restyling.

**A file outside the project root has no project-relative name, and that is the whole of why it has no usage count.** A collection's `source` may point outside the project (§9.3), and the compiler and the dev server both publish its media at the collection's mount URL, so it renders correctly. Nothing else about it works, and the pieces agree with each other: the engine drops a mount resolving outside the root, because no project-relative path names the file and no rename inside the project could move it; and the editing host's file API is project-scoped by containment check, so such a file cannot be listed, opened or previewed either. The result is coherent rather than broken — no surface can name the file, so no surface reports a confident zero about it, which is the failure this section exists to prevent. Closing the gap is not a matter of widening the engine: it means deciding how a file outside the project is ADDRESSED at all, most likely a mount-relative identity rather than a project-relative path, which is a change to the host's file API and not to the reference engine. That decision is not owed until a cross-root collection ships.

Which keys carry a reference is not a fixed list. The document shapes that carry one grow with every extension that defines a media-typed prop, so an engine that enumerates key names is wrong by construction the next time one is added; what it can rely on is that a reference is a string SHAPED like a file, and that precision comes from resolving it and comparing against the file in question.

Only statically referenced files are copied into the build. A `src` computed at runtime belongs in `public/`.

### 9.4 Studio Media Browser

> **Status: Implemented.** Upload, browsing, metadata, the referenced-file warning, browsable usage and the `public/media/` default all ship (`packages/studio/src/files/media-upload.ts` `DEFAULT_MEDIA_DIR`, the Media workspace's library in `packages/studio/src/media/media-library.ts`, the viewer in `media/media-pane.ts`; `packages/studio/tests/media-upload.test.ts`, `tests/media-library.test.ts`). The full Studio-side contract is `studio.md` §9.3 — this section states only what it means for the media on disk.

**A preview resolves in the same space the canvas does.** Panel chrome — a media-picker thumbnail, the social card in a search-appearance preview — renders in the editor's own document, not the canvas, so a reference resolved for one and not the other breaks in exactly the places nobody photographs. The two take different things and must not be confused: a preview of what the AUTHOR WROTE resolves as §9.3 describes, while a preview of a FILE the browser is listing starts from the path and asks where that file publishes. `public/hero.jpg` is written `/hero.jpg` — a string that shares not one segment with it — so a preview built by prefixing a file path with a slash names a URL the site does not publish.

**Usage is asked about the FILE, once.** A content-relative `./images/` reference previews at its asset-mount URL while the source keeps the authored form, so a media surface holds at least three names for one file and could ask under any of them. It asks under the file: §9.3 binds the engine to resolve every authored spelling, so a host that enumerated the spellings itself would be a second implementation of that rule — and the half that can fix a count but never a rewrite. Under-counting is what makes a delete look safe when it is not, so a delete states its reference count, and where the count cannot be answered it says **unknown**, never zero.

Studio adds media to a project from four places: the Upload button on any image field, a file dropped on the canvas, a file dropped on the Files tree, and the Media workspace's Upload and drop zone (with Add new › Media, which is the same door). All of them write through the same core, which decides:

- **Destination** — a document inside a content collection co-locates its media in `content/<collection>/images/` (§9.1); everything else lands in `public/media/`, which the Media workspace uses too and states before the drop. The Files tree names its destination explicitly instead: the row the file is dropped on. `public/media/` is a default and not a rule; a file under any other `public/` path is published and listed exactly the same.
- **Reference** — written per §9.3: `public/` contents from the site root (`/media/hero.jpg`), a content asset relative to its own entry (`./images/hero.jpg`) so the collection loader rewrites it to the asset mount, anything else relative to the project root.
- **Collisions** — an upload never overwrites. A colliding name gains a `-1`, `-2`, … suffix before its extension.

Uploaded images are ordinary project files and go through the build's optimization pipeline (§9.2) exactly like hand-placed ones.

Shipped:

- **Grid view** of all media in the project — every file under `public/` and every collection's `images/` — in the Media workspace (`studio.md` §22.6), filtered by kind and by **Unused**, searched, and sorted by newest, name or size
- **Upload** — drag-and-drop or a file picker, on all four surfaces above
- **Replace** — the one overwrite: the chosen file's bytes are written to the selected file's own path, so every reference keeps resolving (`studio.md` §9.3)
- **Preview** — thumbnails for images, in the picker and in the Media workspace, requested as their tiles scroll into view
- **Metadata** — dimensions and file size, as a row caption in the media picker (`files/media-meta.ts`: `1200 × 800 · 84 KB`). Both halves come from work already done — the size from the directory listing that built the list, the pixels from the thumbnail once the browser has decoded it — so a caption never costs a second download
- **Delete** — the confirmation states the reference count, computed on the authored ref, and says **unknown** rather than zero when a lane cannot be counted (`files/file-ops.ts`)
- **Viewing** — clicking a media file in the Files tree, the Site panel or the Media workspace (**Open in viewer**) opens it in a tab of its own (`studio.md` §4.2's Media mode). It shows the asset at full size — an image, a video or audio with controls, a font as a specimen, a PDF embedded — with its kind and dimensions, the site URL a document would reference it by, and the list of documents that do. Before it, opening a media file was not merely unsupported: it produced an error telling the author to add a format class to `project.json`, which is not advice about a PNG.
- **Usage tracking as a surface** — the Media view and the Media workspace's detail pane are that reader, and **Unused** asks the same question of every file when it is chosen. The engine (`packages/server/src/refactor/find-refs.ts`) reads what every document references once per tree change and answers each question from that index, so asking about every file costs one sweep of the project, not one per file. The query already shipped and was already correct; what was missing was anywhere to see it outside the delete confirmation, so the answer to "which pages use this image?" arrived at the one moment the author had already decided. A failed count still reads **unknown**, never zero.

---

## 10. Inheritance Model

This section defines exactly what cascades from site → layout → page → component, and how global vs local scope works.

### 10.1 Cascade Hierarchy

```
project.json
  └── layout.json
        └── page.json
              └── component.json (via $ref or $elements)
```

| Scope Level   | Inherits From          | What Cascades                                                                                                       |
| ------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Component** | Nothing (encapsulated) | Own `state`, own `style`. Receives `$props` explicitly.                                                             |
| **Page**      | Site + Layout          | Site `state` (as page state, and read-only as `$site`), site `$media`, site CSS custom properties, layout structure |
| **Layout**    | Site                   | Site `state`, site `$media`, site CSS custom properties, site `$head`                                               |
| **Site**      | Nothing (root)         | Defines global `$media`, global CSS custom properties, global `$head`, global `state`                               |

### 10.2 What Inherits Automatically

These cascade without explicit import:

1. **CSS Custom Properties** — Defined as `--`-prefixed keys in `project.json` `style`, they are compiled to `:root {}` and cascade through the DOM naturally. Every component can reference `var(--color-primary)` without importing anything.

2. **Named media breakpoints** — `$media` from `project.json` is available in every component's style objects. A component can use `"@--md": { ... }` without knowing where `--md` was defined.

3. **`<head>` entries** — Site-level `$head` entries (fonts, viewport, icons) are included in every page automatically.

4. **Language** — `defaults.lang` from `project.json` sets `<html lang>` on every page.

5. **Global stylesheet rules** — Root-level `style` rules from `project.json` (custom properties compiled to `:root`, element selectors as nested objects) are applied to all pages and cascaded into all rendered contexts including Studio's canvas and stylebook.

6. **Type definitions** — `$defs` from `project.json` resolve any `#/$defs/<Name>` reference a document does not define itself (§3.1). Tooling only: nothing reaches the rendered page.

### 10.3 Component Scoping

Components are scoped to the site project. When a site context is active:

- Every component document in the project tree is discoverable, whatever directory holds it: `components/`, a subdirectory of it, or a `_`-prefixed file beside the pages that use it (§2.2). `node_modules`, `dist` and hidden directories are not searched. Every host lists `.json` component documents; the dev server, which runs the project's format registry, also lists components written in an enabled format, and the cloud host bounds its walk (six directory levels, 400 JSON files) and also skips `build`.
- Explicit `$elements` imports add to (not replace) the project set: an npm package's components join it once a document's or the project's `$elements` names the package or one of its modules (imports.md §2 says which hosts discover them)
- Components from other projects or global scope do not appear in the palette or autocomplete
- The `imports` map in `project.json` defines project-wide `$prototype` resolutions

Discovery is what an editor offers; compilation is what a build emits, and the two sets differ. `jx build` compiles every component document directly in `components/` (the ones a page may use undeclared, imports.md §1.4) and every component that a page, each layout wrapping it or `project.json` names by `{ "$ref" }` in `$elements`, followed through each compiled component's own `$elements`, wherever the file lives. A `$ref` resolves against the directory of the document that declares it, and `project.json`'s against the project root. Every compiled component is emitted by tag, as `components/<tag>.js` and `components/<tag>.css`, and its `timing: "server"` entries are served like any other component's (compiler.md §6.3). A declared `$ref` that names no file, a file outside the project or a document with no hyphenated `tagName` fails the build, and so do two compiled files that declare one `tagName`; the message names the declaring document, the entry and the path it resolved to, the page itself still builds, and the first file keeps the tag.

This ensures that each site is a self-contained unit — moving between components, pages, and layouts within a project always sees the same component registry.

### 10.4 What Requires Explicit Access

> **Status: Implemented.** `injectContext` (`packages/site/src/context.ts`) gives a page both paths in the build and the live preview, and `compilePage` (`packages/compiler/src/site/site-build.ts`) drops a bare copy nothing on the built page reads.

These require deliberate reference:

1. **Site state** — The one inherited value a page reads by name, and it stops at the component boundary (item 4), except for a pure named formula. A page or layout reaches a project `state` entry two ways. As **`$site.<key>`** it is read-only: `$site` is injected context, which never makes a page dynamic, so this is the path for a site-wide constant. It holds the entry as written, except an entry a registry class lowers, which it holds lowered under the project file's own path, so that what lowering keeps on the server is not shipped beside it (extensions.md §8.3); and a name `$site` defines itself (§5.5) is never replaced: an entry called `name` is `state.name`, while `$site.name` stays the project `name`. As **bare `state.<key>`** it is the page's own entry, copied in only when neither the page nor its layout declares the key, so either one shadows it. The copy behaves as the page's own entry of that shape (spec.md §5.3): writable, with a write reaching that page alone. A built page keeps the copy only while something on it still reads `state.<key>` once the build has resolved its templates (compiler.md §8.1), so a site constant costs nothing on a page that reads it through `$site`, only in templates the build resolves, or not at all.

2. **Data files** — Static data from `data/` must be explicitly loaded via `$ref`:

   ```json
   {
     "state": {
       "nav": { "$ref": "../data/navigation.json" }
     }
   }
   ```

3. **Content collections** — Collection data requires explicit `$prototype: "ContentCollection"` or `$prototype: "ContentEntry"` declarations.

4. **Cross-component state** — Components receive external data only through `$props`. No implicit scope leaking. The one thing a component has without being passed it is the project's pure named formulas that read no project data: functions, not data (spec.md §13.4). At build time `$site`, `$page` and every other project `state` entry stay on the page side, and a built component receives none of them. The build merges the formulas a component reads into that component (compiler.md §8.1); a page rendered live is served with them beside its document (`pageShell`, `packages/site/src/shell.ts`), and the runtime is given them before it renders. **Amended:** a component receives project state on the canvas. A component opened as its own document gets the page-less site context the canvas gives it (studio.md §4.1): `$site` and each project `state` entry it does not declare itself, with no `$page`, since a build gives a component no page. The Data panel does not list those entries yet: its Site section is planned, not built (studio.md §3.6, Partial). A binding to one of them resolves on the canvas only; the build-time rule above is unchanged.

### 10.6 Studio Runtime Behavior

Studio must fully enforce the site-based paradigm at edit time, not just build time. When a site project is open:

- **Canvas rendering** applies the site's global styles (`project.json` `style`) and CSS custom properties so every file preview is accurate
- **Media breakpoint tabs** reflect the site's `$media` definitions, not the individual file's — ensuring consistent responsive editing across all project files
- **Component palette** is scoped to the project (§10.3)
- **Stylebook mode** applies site-level design tokens when rendering element and component previews
- **Components inherit the project's pure named formulas** on the canvas as in a build (item 4 of §10.4): every render message carries them to the canvas frame's runtime, a stylebook specimen included, and a component definition opened as the document is drawn with them under its own state
- **Navigation between files** (components, pages, layouts) preserves the site context — opening a component file does not lose the site's media, styles, or component registry

Individual file `$media`, `$style`, and `$elements` merge on top of site-level definitions (file takes precedence on conflict), matching the cascade behavior at build time.

### 10.7 CSS Cascade

A built page carries its CSS in its `<head>`, in this order, after any stylesheet its merged `$head` links or embeds (§8.3); there is no site-wide stylesheet file (§14.2):

1. Site-level `:root` custom properties (from `--`-prefixed keys in `style`) and `body` direct properties
2. Site-level conditional (`@--dark`, `@--md`, etc.) overrides — custom properties on `:root`, direct properties on `body`; scheme-query blocks dual-emitted as a media-guarded copy plus a forced `data-color-scheme` copy (spec §9.5)
3. The `color-scheme` declaration triplet, when a scheme query is declared
4. Layout and page styles, from the page merged into its layout (§5.1): the root element's `style`, where a key the page sets overrides the layout's, then every other element's rules in document order. Items 1 to 4 are one `<style>` block.
5. The styles of content a page or layout passes into a component's slots, in a second block.
6. Component styles: the sheet of every light-DOM component the page or one of its islands uses, inlined into one `<style>` block at the end of `<head>`, after everything above (compiler.md §8.2). Components render into light DOM by default, so these rules are scoped by selector: the component's tag name prefixes its own rules, and a nested element with its own `style` is selected by a per-element handle (`spec.md` §9.2, §16.6).

A component that opts into a shadow root (`$shadow`, or `defaults.shadow` for the project; `spec.md` §16.6) takes no part in this order. Its rules are written against `:host`, its sheet `/components/<tag>.css` is linked from inside its declarative shadow root, and no page or project selector matches inside that root. Inherited properties and the custom properties of item 1 still cross the boundary, so `var(--color-primary)` works in either mode.

This follows the natural CSS cascade — more specific sources override less specific ones, and base rules always precede their conditional overrides so equal-specificity variants win by source order. When a scheme query is declared, the pre-paint scheme-restore `<script>` is injected into the merged `<head>` immediately after the charset/viewport defaults — ahead of every style block.

---

## 11. Redirect & Rewrite Management

> **Standards note:** Redirect pattern strings use [URLPattern pathname syntax](https://urlpattern.spec.whatwg.org/#pattern-strings) (`:param` named groups, `*` wildcards). Patterns are passed through to the `_redirects` file verbatim — the compiler does not validate them.

### 11.1 Static Redirects

Defined in `project.json`:

```json
{
  "redirects": {
    "/old-page": "/new-page",
    "/blog/:slug": "/posts/:slug",
    "/legacy/*": { "destination": "/archive/*", "status": 301 }
  }
}
```

The compiler emits two outputs:

- **HTML meta-refresh pages** — a literal (pattern-free) source compiles to an HTML file with a `<meta http-equiv="refresh">` tag, **for the statuses that have an HTML equivalent** (§11.3). A literal source that collides with a compiled page logs a build **warning** (the redirect file overwrites the page — remove one or the other).
- **`_redirects` file** — every rule (literal and pattern) is written to `dist/_redirects` in the Netlify/Cloudflare format. Sources containing `:param` or `*` cannot be expressed as static HTML, so they appear **only** here, for platforms that process it.

No `vercel.json` or other platform-specific redirect map is generated.

### 11.2 Dynamic Parameters

Redirect rules support `:param` and `*` wildcard syntax:

```json
{
  "/blog/:year/:slug": "/posts/:slug",
  "/docs/v1/*": "/docs/v2/*"
}
```

### 11.3 Status Codes and Rewrites

A rule is either a **redirect**, carrying an RFC 9110 §15.4 redirection status, or a **rewrite**, which is a different thing wearing a status code's clothes.

```json
{
  "/moved-permanently": { "destination": "/new-location", "status": 301 },
  "/temporary-redirect": { "destination": "/other-page", "status": 302 },
  "/method-preserving": { "destination": "/new-endpoint", "status": 308 },
  "/api/*": { "destination": "https://api.example.com/*", "rewrite": true }
}
```

A bare string is a 301. An unrecognised status is a **build error naming the rule**, not a value written through to the host.

| Status | Means                           | HTML fallback                                      |
| ------ | ------------------------------- | -------------------------------------------------- |
| `301`  | Permanent                       | yes, with `<link rel="canonical">`                 |
| `302`  | Temporary                       | yes, with `<meta name="robots" content="noindex">` |
| `303`  | See other, with GET             | yes, with `noindex`                                |
| `307`  | Temporary, **method preserved** | **no**                                             |
| `308`  | Permanent, **method preserved** | **no**                                             |

**Why the fallback is not universal.** An HTML meta-refresh is a _client-side_ redirect: the browser fetches the source, then navigates. That is a fair stand-in for a 301 on a host that ignores `_redirects`, and a misrepresentation of a 307 or 308, which exist precisely to preserve the request method and body — a meta-refresh silently converts a POST into a GET. A canonical link is likewise correct only for 301: on a temporary redirect it asserts the permanence the status denies, so 302 and 303 get `noindex` instead.

**A rewrite is not status 200.** It serves the destination's content _at_ the source URL, with no redirect at all; the `200` that reaches `_redirects` is the host's convention for saying so. It is written `{ "destination": …, "rewrite": true }`, and it gets **no** HTML file — a file at the source URL shadows the rewrite on hosts that honour `_redirects` and turns it into a redirect on the hosts that do not, which is wrong in both directions.

### 11.4 Studio Redirect Editor

> **Status: Implemented.** Redirects are edited as a `GridSource`, so they get the same table, the same undo and the same import path as any other tabular data.

Three validations run over the rule set, each reporting as a Problem naming the rule, because none of them is visible by reading the file:

- **Chains** — a redirect whose target is itself a redirect, costing a second round trip.
- **Loops** — a cycle, which is a broken page rather than a slow one.
- **Shadows** — a rule for a path a real route already serves, which is dead configuration the author will never find by inspection.

Studio provides redirect management as a document:

- Table of all redirects with source, destination, and status columns
- Add/edit/delete with inline editing
- A source starts with `/`, and neither a source nor a destination contains whitespace; a batch holding one that does is refused, and nothing is written
- Validation: warns about redirect chains, loops, and conflicts with existing pages
- Import: paste from `_redirects` format or CSV

---

## 12. Multi-Page Compilation

The compiler currently processes one document at a time. Site-level builds require orchestrating compilation across all pages.

### 12.1 Build Pipeline

```
project.json
    ↓
Discover pages/         → route table
Discover content/       → content index, held entries left out (§7.6)
Resolve $paths          → expand dynamic routes
    ↓
Compile components      → element modules + CSS: components/, plus every
                          component a page, layout or project.json names (§10.3)
Collect server entries  → from components and project.json state
    ↓
For each route:
    Load page.json
    Resolve $layout     → wrap in layout
    Collect server entries → from the page and each layout, each $src
                             resolved against its own file (compiler.md §6.3)
    Resolve $head       → merge site + layout + page heads
    Resolve state       → inject content entries, site state
    Transform images    → generate responsive variants, inject srcset/sizes
                          (images.service "cloudflare": no variants — srcset
                           uses /cdn-cgi/image transform URLs)
    Compile             → existing compiler routes (static/dynamic/custom-element)
    ↓
Bundle server entries   → dist/worker.js, or dist/_worker.js + _routes.json for
                          cloudflare-pages (if adapter set; with none, any server entry fails the build).
                          The worker is bundled SELF-CONTAINED per adapter (compiler.md
                          §12): hono, extension mounts, connectors, and user server
                          modules are inlined — dist deploys without node_modules.
                          Cloudflare resolves with workerd/worker conditions and keeps
                          cloudflare:*/node:* external (nodejs_compat); node/bun bundle
                          platform-native.
    ↓
Bundle client sidecars  → dist/assets/<slug>.js — one self-contained ESM bundle per
                          bundleable Function `$src` specifier (npm:…, ./relative;
                          spec.md §5.3) collected from pages, components,
                          and lowered-def $bundle hints (extensions.md §8.3).
                          Backend: Bun.build under Bun, esbuild under Node.
    ↓
Extension emit          → section-owner classes with an `emit` capability write
                          derived assets (search indexes, feeds) via the host
                          (extensions.md §8.4); shadowed by same-named public/ files
    ↓
Copy mounted assets     → files the compiled HTML/CSS reference under an extension
                          asset mount (extensions.md §8.5), copied to their URL path;
                          unreferenced siblings and entry files stay out of dist/
    ↓
External stores         → the sizes and files the site carries for a store, and a
                          _redirects rule for each store that serves its own
                          (storage.md §7)
    ↓
Emit dist/
    ├── index.html
    ├── about/index.html
    ├── blog/hello-world/index.html
    ├── assets/
    │   └── jxsuite-search-client.js    (bundled $src sidecars)
    ├── components/
    │   ├── site-header.js
    │   └── site-header.css
    ├── custom-elements.json            (Custom Elements Manifest of the compiled components, spec.md §16.8)
    ├── content/
    │   └── blog/images/hero.jpg        (referenced collection media)
    ├── images/
    │   └── _optimized/         (responsive image variants)
    ├── sitemap.xml
    └── _redirects
dist/worker.js              (inside dist/, if adapter set)
```

### 12.2 Build Commands

```bash
# Development
jx dev                   # Build, then serve with live reload (rebuilds before each reload)

# Production build
jx build                 # Full static site build
jx build --include-held  # The same, keeping held entries (§7.6)
jx build --no-optimize-images  # The same, publishing images as they are (§9.2.1)

# Preview production build
jx preview               # Serve an already-built dist/ (default port 4173)

# Tooling
jx schema                # Generate project.schema.json + document.schema.json from extensions
jx validate              # Validate project.json against its generated schema
jx db push               # Sync data tables, then section owners' steps, to their connections (additive-only)
```

`jx build`, `jx preview`, `jx schema`, `jx validate`, and `jx db push` run inside the `jx` CLI itself (`@jxsuite/compiler`). `jx dev` resolves the project's `@jxsuite/server/dev` entry and spawns it under **Bun** — the dev server builds the site up front, serves the built pages from `dist/` ahead of the static-source fallback, and rebuilds before each live-reload broadcast so the browser always reloads into fresh output. It requires `@jxsuite/server` in the project's dependencies and Bun on the PATH. `jx preview` is a plain static file server over `dist/`. Both, and Studio's build preview, redirect a route that has a directory index to its trailing slash, so a page's relative URLs resolve beside it, and answer a route with `<route>.html` when a flat build wrote one. Both accept `--port` (defaults: 3000 for dev, 4173 for preview).

### 12.3 Incremental Builds

> **Status: Pending.** No dependency graph exists. `jx build` and the dev server's pre-reload rebuild are both FULL builds, so the paragraph below describes an intended design rather than shipped behaviour. It is fast enough that nothing has forced the issue yet; the cost is that it scales with the project rather than with the edit.

The build system tracks dependencies between files. When a content entry changes, only pages that reference that collection are recompiled. When a layout changes, all pages using that layout are recompiled. When `project.json` changes, everything is recompiled.

### 12.4 Asset Pipeline

Static assets are emitted per component, with page styles inlined:

- **CSS:** Page and layout styles are inlined into each page's `<style>` block, and so is the CSS of every light-DOM component the page uses — appended after the page block, so the cascade matches the `<link>` order it replaces (compiler.md §8.2). Each compiled component still ships its own `dist/components/<tag>.css` for anything that references it directly. A shadow-mode component's sheet is linked from inside its declarative shadow root instead
- **JS:** Each interactive component ships its own module (`dist/components/<tag>.js`), loaded via `<script type="module">` only by pages that use it; fully static components ship no script. An external `$switch` case (spec.md §14.1) ships as `dist/components/<tag>.js` too, but no page loads it with a `<script>`: the switch that renders it imports it the first time the case is active, and it imports the components it declares itself. Its sheet, and theirs, is inlined on every page that can reach it, through the page's own module or a component the page uses. A page "uses" a component when its tag appears in the prerendered HTML, in one of the page's island modules, **or** in the template of a live component the page loads (compiler.md §8.1: a component a live one renders is live with it, and its module is written first) — an island builds its markup in the browser, so a component it renders needs its module even when the component is fully static, because no prerendered markup exists for that instance
- **Preload hints:** A page emits `<link rel="modulepreload">` in `<head>` for every component module it loads and every client-runtime asset its import map names. An import map declares where a bare specifier lives; it does not ask for it. Without the hints `/assets/vue-reactivity.js` is discovered only after a component module has been fetched **and parsed** — a three-deep request chain on the critical path, where every hop is a round trip. The hints name only what **this** page loads, never the build-wide set, and never a module reached through a dynamic `import()` (spec.md §5.3 `$lazy`, an external `$switch` case), which by definition is not part of the first visit, unless the prerendered markup already holds its element: a component's prerendered initial case is hinted
- **Images:** Optimized variants are written to `dist/images/_optimized/` with content-hash-suffixed filenames for caching
- **Fonts:** Copied verbatim from `public/`

---

## 13. Internationalization

> **Status: Partial.** §13.1–§13.7 ship: tags are validated and canonicalized, a route's prefix decides its locale, a `{locale}` collection source expands over the declared locales, each page carries the `lang` and `dir` that follow, translations advertise one another in `<head>` and in the sitemap, and under any adapter the root sends a visitor to their own language. §13.8's per-locale origins ship for the build and Studio, with the gaps its own marker names.
>
> This marker previously said negotiation was absent and `{locale}` collections unread. Both had shipped — §13.6 and §13.3 each said so — so the parent contradicted two of its own subsections. A summary marker that restates what its children already record is a second source of truth, and this one drifted; it now names the boundary and defers the rest to the sections that own it.
>
> **Jx is not a translation system**, and this section will not become one. There is no message catalogue, no `t()` and no fallback chain. A locale is a property of a _route_; what the route serves is whatever the author put in that directory.
>
> That decision is recorded here and nowhere else, deliberately. Unicode MessageFormat 2.0 is the format a reversal would adopt — it is stable in CLDR and it is what `Intl.MessageFormat` will be when TC39 finishes with it — but it is part of UTS #35, which this specification already cites as `Borrowed` (§16), and a standard may not be cited in one place and rejected in another (`standards.md` §8). So there is no row to write: the decision lives in this paragraph, and reversing it means designing the section that would own it first.

### 13.1 Locale-Based Routing

For multi-language sites, pages are organized by locale prefix:

```
pages/
├── en/
│   ├── index.json         # → /en/
│   ├── about.json         # → /en/about
│   └── blog/
│       └── [slug].json    # → /en/blog/:slug
└── fr/
    ├── index.json         # → /fr/
    ├── about.json         # → /fr/about
    └── blog/
        └── [slug].json    # → /fr/blog/:slug
```

This is the `prefix-always` layout (§13.2); under `prefix-except-default` the default locale's pages sit directly in `pages/`, unprefixed. Under `origin` the directories are the same as `prefix-always`'s, and each one is published at its locale's own origin with the prefix removed (§13.8). No page claims `/`: under an adapter the generated worker sends a visitor who arrives there to their own language (§13.6), and a static build with no page at `/` says so.

### 13.2 Configuration

```json
{
  "i18n": {
    "defaultLocale": "en",
    "locales": ["en", "fr", "de"],
    "routing": "prefix-except-default"
  }
}
```

`"prefix-except-default"` means:

- `/about` → English (default, no prefix)
- `/fr/about` → French
- `/de/about` → German

`"prefix-always"` names every locale, the default included: `/en/about`, `/fr/about`. `"origin"` publishes each locale on an origin of its own, `https://example.com/about` and `https://fr.example.com/about`, and is configured with an `origins` map beside it (§13.8). An `origins` map under any other mode is a build error rather than a key nothing reads.

**Tags are BCP 47 and a malformed one is a build error.** `en_US`, `en--US` and `e` are rejected by the RFC 5646 grammar; `EN-us` is accepted and canonicalized to `en-US`. That case matters, because the same tag is compared as a string in a route table, written into `<html lang>` and later into an `hreflang` attribute — so there is one spelling of it, applied everywhere.

The check is **well-formedness, not registry membership**: `zz` and `xx-YY` are well-formed tags for languages that do not exist, and Jx does not ship a copy of the IANA registry to say otherwise.

**Matching is on the first path segment, compared canonically.** A project declaring `fr-ca` is served from `pages/fr-ca/`; `pages/fr/` does **not** match it. Silently that would be invisible — every page under it would become the default locale and claim the wrong language — so a directory naming the _primary language_ of a declared locale is a build warning that names both spellings. The warning is scoped that narrowly on purpose: any two-to-eight-letter segment is a well-formed language tag, so warning on "looks like a tag" would fire on `/docs/` and `/api/`.

A `defaultLocale` absent from `locales` joins the list rather than being rejected — the pages under it exist either way, and no reading of that config is the one the author meant.

**Studio edits this block through `studio.md` §20.5**, and resolves it with this section's own resolver rather than a second implementation of it — which is why the resolver lives in `@jxsuite/schema/locale`, reachable from a package that cannot import the compiler.

**`prefix-always` is checked.** The mode is a promise that every URL names its language, and a page outside the locale tree breaks it silently: it builds, it serves, and `localeOfRoute` calls it the default locale — so a site that declared "no unprefixed URLs" ships them anyway, and the only reader who finds out is a visitor who lands on one and sees the wrong language with no way to switch. The build now names every such route, once, with the whole list.

It is a warning rather than an error, because the author may mean it — a landing page with no translations, a machine-readable endpoint — and failing a build over a page that works would be the compiler overruling a decision it cannot see the reason for. `/` is never reported: under `prefix-always` the site root is the one URL that exists to send a visitor somewhere else, and §13.6 is what it is for.

### 13.3 Content Localization

Content collections can be organized by locale:

```
content/
├── blog/
│   ├── en/
│   │   ├── hello-world.md
│   │   └── second-post.md
│   └── fr/
│       ├── bonjour-monde.md
│       └── deuxieme-article.md
```

The collection config can specify locale awareness:

```json
{
  "blog": {
    "source": "./blog/{locale}/",
    "schema": { "...": "..." }
  }
}
```

> **Status: Implemented.** `extensions/parser/src/content-loader.ts` expands `{locale}` over the declared locales, stamps each entry with the locale its directory named, and scopes route expansion to it; `entriesForLocale` in `extensions/parser/src/content-data.ts` is the one scoping rule that expansion, `ContentEntry` and `ContentCollection` share.

**One content type, N directories — not N content types.** That distinction is what keeps a translated post the same post: it keeps one schema, one set of relationship targets, and one name in `$paths`, and differs only in which directory it was read from.

Each entry carries the locale it was loaded for in `_meta.locale`, and that is load-bearing rather than informational. **Two translations of one post share an id** — `blog/en/hello.md` and `blog/fr/hello.md` are both `hello` — so a `[slug]` route expanding the whole collection would emit each URL twice and let the second overwrite the first. The route's own locale prefix scopes the expansion, so `/fr/blog/:slug` expands the French entries and no others. A collection whose entries carry no locale is untouched by this, whatever the route's locale happens to be.

**A `ContentEntry` lookup is scoped the same way.** Two translations share an id, so an unscoped lookup answers with whichever language loaded first: under `/fr-ca/…` that is the English copy, rendered on a page whose `<html lang>` and every `hreflang` say French. The route carries the locale it serves and the lookup reads it, exactly as route expansion does. A collection whose entries carry no locale is untouched — it is not in one language, and filtering it by the route's would empty it.

**A `ContentCollection` listing is scoped the same way**, before its `filter`, `sort` and `limit` apply. A `{locale}` type holds every translation at once, so an unscoped listing draws each post once per language on a page that is in one, and `limit: 5` would be five entries from every language rather than five in the page's. On `/es/videos` the list holds the Spanish entries and no others, and a `paginate` source over it counts its pages from those entries alone. When `contentType` names several types, each type is scoped on its own: a localized type keeps the route's language, and an unlocalized type listed beside it keeps every entry. A route with no locale (a project without `i18n`, or a page outside the locale tree) lists every entry. Outside a build the route's locale reaches the class through the resolve endpoint (server.md §3.2), and the live preview hands each composed route's locale to it, so the dev server, the desktop and the live preview list what the build lists.

**The directory is matched case-insensitively.** Two writers name it: an author who declared `fr-CA` most likely typed `fr-CA/`, while Studio creates the lowercase form, because a locale directory becomes a URL segment and the site's own URLs are lowercase. Reading one spelling only would make a translation somebody just created invisible to the build — the directory there, the entries there, and the collection loading none of them, with nothing to report. The canonical spelling wins where both exist, and a locale nobody has written yet reports against the tag that was declared.

Asset mounts expand with the source: each locale directory publishes at `/content/<type>/<locale>`, so a French post's `./hero.png` and its English translation's cannot collide at one URL.

A `{locale}` source in a project that declares no `i18n` locales loads nothing, with a warning naming the reason — there is no list to expand over, and reading the path literally is what made the old behavior invisible.

### 13.4 Language and Direction on the Page

> **Status: Implemented.** `i18n.ts` and `locale.ts`, applied through `injectHead` and `injectContext`.

Every page carries the language its route implies:

| The page has             | `<html lang>` is           |
| ------------------------ | -------------------------- |
| its own `$lang`          | that tag                   |
| a declared locale prefix | that locale, canonicalized |
| neither                  | `defaults.lang`, else `en` |

An explicit `$lang` wins over the route because a page really can be a French translation living at `/en/a-propos/`, and an author who writes that down means it. Under `prefix-always` a page outside the locale tree still builds and is served as the default locale, so its `lang` is the default's; §13.2's check is what names it.

**`dir` is derived, and only appears when it is not the default.** The direction comes from the _script_, obtained by maximizing the tag through CLDR likely-subtags (UTS #35) and testing it against the ISO 15924 right-to-left set (UAX #9). It is deliberately not `Intl.Locale`'s own `getTextInfo()`, which answers from the language's CLDR entry and gets two ordinary cases wrong: `dv` (Dhivehi, written in Thaana) where an ICU build lacks its data, and `az-Arab` — Azerbaijani deliberately written in the Arabic script — because that language's default script is Latin. Both are right-to-left.

`dir="ltr"` is never written. It is HTML's default for every element, so emitting it on every page of a left-to-right site is noise that carries no information. An explicit `$dir` or `defaults.dir` is emitted verbatim, including `auto`.

**The locale is readable from a template** as `$page.locale`, with `$page.dir` beside it, and the project's list as `$site.locales` / `$site.defaultLocale`. It lives on `$page` rather than as a top-level `$locale` because that is what it is — a property of the route, not a third ambient namespace beside `$site` and `$page` — and because `$page.locale` is the _resolved_ answer, after a document's own `$lang` has had its say, rather than the prefix.

### 13.5 Alternate Discovery

> **Status: Implemented.** `localeAlternates()` in `i18n.ts`, emitted through `mergeHead` and `generateSitemap`.

A translated site that does not say so is three unrelated sites to anything but a reader. Each page in a translation set therefore advertises the whole set, in `<head>`:

```html
<link href="https://example.com/about/" hreflang="en" rel="alternate" />
<link href="https://example.com/fr-ca/about/" hreflang="fr-CA" rel="alternate" />
<link href="https://example.com/about/" hreflang="x-default" rel="alternate" />
```

and again as `xhtml:link` inside the page's `<url>` entry in `sitemap.xml`, under a `xmlns:xhtml` declaration the document carries only when some entry uses it.

**A translation set is a directory layout, unless a page says otherwise.** Two routes are translations when they share a path with the locale prefix removed: `/fr-ca/about/` and `/about/` share `about`. That derivation is right whenever the paths are parallel, and it is the whole mapping for most sites.

A **localized slug** is the case it cannot reach. `/fr-ca/a-propos/` shares nothing with `/about/`, and translating a URL is ordinary practice rather than an edge case — the words in a path are read by the same person who reads the page. A document therefore declares its own identity:

```json
{ "$translationKey": "about", "title": "À propos" }
```

at `pages/fr-ca/a-propos.json`. `$translationKey` overrides the derived key exactly as `$lang` overrides the derived locale (§13.4), and it is the **only** new key this needs: the grouping is already keyed, so `hreflang`, `x-default`, the sitemap and `$page.alternates` all follow from it with nothing else changed. Leading and trailing slashes are trimmed, so the key can be written the way the URL reads.

It is read in a **pre-pass**, before the first page compiles, because a page's alternates depend on the whole route table — a document cannot tell the build what its key is while it is being compiled. Pages that do not mention the key are not parsed twice for it.

**Two routes claiming one language is a contradiction, and the build says so.** A set names one URL per language, so one of the two is dropped from it either way. What differs is whether the author asserted it:

- **Declared on both** — a build error. `$translationKey` is a promise written down twice, and silently advertising one of the two URLs as _the_ page in that language is a wrong answer nobody downstream can detect.
- **Derived** — a warning. Parallel paths that happen to meet (`pages/about.json` beside `pages/en/about.json` under `prefix-except-default`) may be a deliberate alias, and failing a build over pages that work would be the compiler overruling a decision it cannot see.

A `$paths` template that declares a key is the declared case by construction: every route it expands to claims the same one, and the error names them.

**A key may name its route's own parameters**, written `${slug}`, and that is what makes a collection's localized URLs work. One `[slug]` template expands to one route per entry, so a fixed key would claim a single identity for the whole collection — every entry the translation of every other, which the duplicate rule above reports rather than serves. `pages/fr-ca/expositions/[slug].json` declaring `"exhibitions/${slug}"` pairs each French post with the English one, because two translations of an entry share an id (§13.3) and the id is what the parameter carries.

A parameter with no value is left as written rather than blanked, so the duplicate it produces is reported against a key that still says `${slug}` — which names what is wrong instead of describing a collection that collapsed.

Four rules follow from what the annotation means rather than from convenience:

- **Every member lists every member, itself included.** That reciprocity is the specified behaviour and the thing validators check for.
- **A page with no translations gets nothing.** A lone `hreflang` pointing at itself is noise; the annotation describes a set.
- **`x-default` names the default locale's URL**, and is omitted when the set has no default-locale member — inventing one would advertise a URL that does not exist.
- **A duplicate locale within a set is dropped rather than emitted twice.** Two routes claiming one translation is a contradiction, and a single-valued annotation is the better failure.

**Under `origin` routing every `href` is on its member's own origin** (§13.8): `/fr/about/` is advertised as `https://fr.example.com/about/`, and `x-default` names the default locale's member on the default locale's origin. The rules above are otherwise unchanged — the set is still complete and still lists the page itself — and they matter more here, because a crawler has no shared host from which to infer that two origins are one site.

An author-supplied alternate for the same `hreflang` wins, like every other auto-injected entry (§8.4). This whole section depends on the §8.3 dedup key: these links share `rel="alternate"` and differ only in `hreflang`, and `x-default` conventionally shares its `href` with the default locale's entry, so a key of `rel` + `href` alone collapsed the set into one link.

**The same set is readable from the page**, as `$page.alternates`: an array of `{ code, label, url, dir, current }`, ordered by tag, which maps straight into a language switcher through the ordinary `{"$prototype": "Array"}` form. A switcher is the one part of a multilingual site the framework cannot write for the author, and without this the only way to build one is a hardcoded list of URLs — which goes stale the moment a page gains or loses a translation, silently, in the one place a reader would have used it.

Three differences from the `<head>` annotation above, each following from who reads it:

- **URLs are site-absolute, not absolute** — except under `origin` routing, where every other member is on another origin and only an absolute URL reaches it (§13.8). A switcher is an internal link, and it has to work in a project that has not configured `url` yet — which is every project in development. The `<head>` form must be absolute because a crawler may have arrived at the page by any URL.
- **A page with no translations gets itself**, where `<head>` gets nothing. A lone `hreflang` pointing at itself is noise to a crawler; a template asking "which languages is this page in" wants the honest answer, and dropping the page itself would leave a switcher unable to mark where the reader is.
- **`x-default` is absent.** It names no language a reader could choose.

`current` marks the member this route **is**, taken from the route rather than from `$page.locale`, because a document whose `$lang` disagrees with its directory (§13.4) is still served from that directory.

`label` is the locale's **autonym** — its name in its own language, from CLDR — because that is what a reader scans a switcher for: a menu reading "French" is unreadable to exactly the person it exists for. It is resolved into the array rather than left to `Intl/displayName` (§13.7) because a switcher is a mapped array, and a map template interpolates scope values rather than evaluating expressions; without the field the only label available is one the author typed, which is the hand-kept table CLDR exists to replace.

Both readings are derived from one grouping, so they cannot come to disagree about which pages are translations of one another — a disagreement that would otherwise be invisible, because only a machine ever reads one of them.

**Negotiation is not this.** Discovery tells a crawler the set exists; §13.6 is what sends a visitor to their own language.

### 13.6 Locale Negotiation

> **Status: Implemented.** `locale-negotiation.ts` implements RFC 4647 Lookup and emits it into the generated worker (`packages/compiler/src/targets/compile-server.ts`) under every adapter, `"cloudflare-pages"` included, registered at the deployment base (§14.7). That adapter-less static output cannot negotiate is the output shape, not a gap (see below).

**Which deployments can negotiate, and which cannot.** Negotiation needs a request, and adapter-less static output has no runtime that sees one: `dist/` is files, and the preview server is a pure file mapper. That is a property of the output shape, not missing work, and it is stated here rather than tracked as a gap so nobody sets out to close it. A site with `build.adapter` set gets a generated worker, the worker sees the request, and negotiation runs there. It runs whenever the root has something to answer: the site declares more than one locale, or declares `prefix-always`, under which nothing else lives at `/` even with one. That is why `"cloudflare-pages"`, the one adapter that can decline to emit a worker (§14.1.1), does not decline for such a site: its `_routes.json` wakes the worker for the root, and the rest of the site stays static.

**A static `prefix-always` site is told about its root.** The two facts above compose into one deployment that is simply broken: `prefix-always` puts every page under a locale, negotiation is what answers `/`, and an adapter-less build has no runtime to negotiate with — so the site's front door is a 404 and nothing else in the build says so. The `prefix-always` check in §13.2 deliberately never reports `/`, because under any adapter the worker answers it, with one locale or several; this is the one shape where it is not, so the build names it, once, with the locale a visitor would have been sent to.

A warning and not a generated redirect. Which URL the root should serve is a deployment decision — a redirect, a language-choice page, a rewrite at the CDN — and emitting one would be the compiler overruling a choice it cannot see the reason for.

**Not under `origin` routing.** Each origin's `/` is its own locale's index page, so there is no root left to answer and nothing to negotiate: a reader arrives at a language by arriving at its origin, and the alternates in `<head>` (§13.5) are what tell a crawler the others exist. `negotiatesRoot` is false for the mode, so no worker is generated for it alone.

**The bare `/` only.** A visitor who asked for `/fr/about/` has expressed a preference far stronger than a header, and overriding it would make a shared link mean different things to different people. Under `prefix-except-default` the default locale owns `/`, so a negotiation landing there continues down the ordinary chain rather than redirecting to itself; under `prefix-always` nothing lives at `/` and the redirect is what makes the root work at all. The implementation is middleware for exactly that reason: one of its two outcomes is "carry on". On a site served below a base path (§14.7) the root is the base, `/m/my-site/`, and every redirect keeps it; the origin's own `/` is not the site's root.

**The algorithm is RFC 4647 Lookup, not Filtering.** Filtering returns every matching tag, which is right for a content-negotiation menu and wrong for "which page do I send this person to". Lookup truncates progressively — `de-CH-1901`, then `de-CH`, then `de` — dropping a single-character subtag together with the one before it, since a lone `u` or `x` is an extension singleton and never a tag. Ranges are ordered by RFC 9110 §12.5.4 quality; `q=0` is a **refusal** and the range is dropped rather than ranked last. `*` is skipped when another range follows it, and otherwise selects the site's `defaultLocale`, wherever `locales` declares it (RFC 4647 §3.4). The answer is always one of the declared locales.

**`Vary: Accept-Language` is emitted on every `/` response**, redirect or not, and it is not optional. Without it any cache in front of the site stores the first visitor's answer and serves it to everyone — a site stuck in one language for every later reader, and invisible to the author, whose own browser was that first visitor. The redirect is **302**: its target depends on the request, so a permanent status would let a cache pin one reader's language for all of them. A `Content-Language` names the choice that was made.

**Never from an IP address.** Where someone is has never been what they read.

---

### 13.7 Formatting Numbers, Dates and Text

> **Status: Implemented.**

A document formats through **blessed `Intl` helpers**, listed once in `packages/schema/src/intl.ts` and read by the runtime interpreter, the compiler's emitter and the `call` operator's JSON-Schema description. The list lived in those places separately before, and the schema description — a prose sentence naming three helpers, checked by nothing — is what made a single source necessary.

| Helper                    | Wraps                     | For                                                  |
| ------------------------- | ------------------------- | ---------------------------------------------------- |
| `Intl/formatNumber`       | `Intl.NumberFormat`       | grouping, decimals, currency, percent, units         |
| `Intl/formatDate`         | `Intl.DateTimeFormat`     | dates and times                                      |
| `Intl/formatRelativeTime` | `Intl.RelativeTimeFormat` | "3 days ago"                                         |
| `Intl/formatList`         | `Intl.ListFormat`         | "a, b, and c", rather than a hand-written comma join |
| `Intl/plural`             | `Intl.PluralRules`        | which plural form a number takes                     |
| `Intl/compare`            | `Intl.Collator`           | sorting strings                                      |
| `Intl/displayName`        | `Intl.DisplayNames`       | the name of a language, region, script or currency   |
| `Intl/segment`            | `Intl.Segmenter`          | graphemes, words and sentences                       |

**They are helpers because ECMA-402's formatters are constructors.** `new` is not in the expression grammar and should not be; each helper wraps construct-then-format, which is the shape an author wants anyway.

**A helper that is given no locale uses the page's own**, and `Intl/formatDate` with no `timeZone` uses `UTC`. Never the host's, in either case. `new Intl.NumberFormat(undefined)` reads the build machine's locale, so the same document emits `1,234.5` on one machine and `1.234,5` on another and a site's output stops being a function of its input. The time zone is the worse of the two: a locale changes how a date reads, a zone can change **which day it is** — `2026-08-16T02:00Z` is the 16th in UTC and the 15th in New York.

`$page.locale` (§13.4) is the default because it has the same property the fixed one was chosen for — it is a function of the route and the document, not of the machine — and because the alternative is worse than it looks: a page under `/fr/` that formats a number without naming a locale used to render it in English, on a page whose `<html lang>` and every `hreflang` on it said French. That defect is invisible to whoever built the site in their own language and obvious to every reader of the other one. An explicit locale still wins; a scope with **no page** — a component's own state, or the runtime evaluated standalone — keeps `en-US`, which is what the fixed default now exists for.

**`compare` is the one worth saying out loud.** `<` and `Array.sort()` order by UTF-16 code unit, which puts `Zebra` before `apple` and sorts every accented word after `z`. A sorted list built any other way is wrong in every language with an accent.

**`DurationFormat` is deliberately absent.** Its baseline support is not universal, and a blessed global that throws on a browser Jx claims to support is worse than one that does not exist: the author writes a formula that works on their machine and fails on a visitor's.

**What is not built.** There is no `i18n.timeZone` key: an unread config key is the exact defect §13.2 records `i18n` itself having had for months, and unlike a locale a time zone is not derivable from anything the route already says. A **component's** own scope has no `$page`, so a formula inside a custom element formats in `en-US` unless the locale is passed to it — the component boundary is the state boundary (§10.4), and reaching across it for one value would make `$page` ambient in a way nothing else is.

### 13.8 Locale Origins

> **Status: Partial.** `resolveI18n` validates the block for the build and Studio alike, and the build publishes one deployable root per locale with its own sitemap, `robots.txt`, alternates, canonical links and `$site.url`; `jx dev`, the live preview, Studio's canvas and both build previews (the server's and the desktop app's) stay on one prefixed origin. Studio's Locales section edits `i18n.origins` (`studio.md` §20.5). Not built: the URLs inside an extension's own output (a feed's links, a search index's results, an entry's `_meta.url` held in a hydrated island's state) are written in the route table's prefixed form and are not published onto origins, as only a page's finished HTML and its Markdown twin (§8.4.3) are; **no deploy path publishes the roots** — Studio's Cloudflare publish uploads `dist/` as one site, and `jx preview` serves `dist/` itself, both of which under this mode hold only the roots, so each root is deployed by hand or by a pipeline that names it; `custom-elements.json` keeps the pre-split `dist/components/…` paths; every locale's mounted content assets are copied into every root rather than only its own; and Studio does not say, when the mode is chosen, which pages sit outside the locale tree and will fail the build.

A language with its own translation team, its own release order and its own audience is often published as its own site: `videostorytelling.org` in English, `es.videostorytelling.org` in Spanish. That is one project with one component set and one content model, and N deployments. The mode that says so is `"origin"`:

```json
{
  "i18n": {
    "defaultLocale": "en",
    "locales": ["en", "es", "ar"],
    "routing": "origin",
    "origins": {
      "en": "https://videostorytelling.org",
      "es": "https://es.videostorytelling.org",
      "ar": "https://ar.videostorytelling.org"
    }
  }
}
```

The value is an **origin** in the WHATWG URL Standard's sense — a scheme, a host and an optional port — because that is exactly what a locale owns under this mode: everything at that origin, and nothing anywhere else. A URL with a path would be a base path (§14.7), which is a different deployment.

**The block is checked by `resolveI18n`**, so the build and Studio refuse the same configurations with the same sentences, each naming the key:

- `routing: "origin"` with no `origins` map;
- a key that is not a declared locale, compared canonically, so `"ES"` names `es`;
- a declared locale with no origin, because its pages would have nowhere to be published;
- a value that is not an origin: one the URL parser rejects, or one whose serialized origin differs from the value once a single trailing `/` is removed — which refuses a path, a query, a fragment, credentials and a scheme with an opaque origin (`mailto:`, `data:`) alike, and accepts `https://example.com/` as `https://example.com`;
- two locales on one origin, since both would claim its `/`;
- two keys naming one locale (`"en"` and `"EN"`), since which of the two the build read would be decided by key order;
- `origins` under any other `routing`, because the map is read by this mode alone and an unread key is the defect §13.2 records the whole `i18n` block having had.

**`url` is the default locale's origin.** Absent, it is filled from `origins[defaultLocale]` when the roots are built, so a project need not say the same thing twice; a build for one origin (below) leaves it absent, because the default's production origin is not where that build is served. Present, it must name that origin with no path — `https://videostorytelling.org` or `https://videostorytelling.org/` — and anything else is a build error. `url` is the base every reference is resolved against (§14.7) and `origins` would be a second writer on the same fact; requiring them to agree is the only reading under which neither is silently ignored.

**The pages are laid out as under `prefix-always`.** The default locale's pages are in `pages/en/`, not in `pages/`, and the route table is `prefix-always`'s: `/es/about/` is the route, and everything route-shaped — collection expansion scoped by locale (§13.3), `$translationKey` (§13.5), `localeUrlPrefix` — works unchanged. That layout was chosen over `prefix-except-default`'s because every locale is the default of its own origin; giving one of them the unprefixed directory would make one language's tree look different from the others' in the editor for a reason that no longer exists in the output. A page outside the locale tree has no origin to be published on and is a **build error** naming every one, with one exception: `pages/404.*` is the shared not-found page. It is compiled once for each locale that has no `pages/<locale>/404.*` of its own, as that locale's page — its `<html lang>`, its `$site.url` and the links the build publishes all follow the locale — because one compile copied into every root would tell every origin's reader the page is in the default language and point its links at a prefix no origin serves. An existing `prefix-except-default` site moving to this mode therefore moves its default locale's pages from `pages/` into `pages/<default>/`.

**What is built.** Each locale is published as its own deployable site root at `dist/<tag>/`, the tag lowercased as its directory is (§13.3). A root holds:

- its locale's pages, with the prefix removed: route `/es/about/` is `dist/es/about/index.html`, served at `https://es.videostorytelling.org/about/`, and `pages/es/404.*` (or the shared `pages/404.*` compiled for `es`) is that origin's `404.html` (§8.4.2);
- a copy of everything the build writes outside the locale trees: components, bundles and runtime modules, optimized images, mounted content assets, the `public/` copy, `_redirects`, `_headers`, `.nojekyll`, the manifest, `security.txt` and the worker, so each directory deploys alone. The copy replaces what the root already holds, so a build without `clean` ships this build's shared files and not the last one's; where a shared file and a locale's page name the same path the shared file wins, as the `public/` copy and the redirect pages win over a page in a single-root build;
- a `sitemap.xml` of that locale's pages on that locale's origin, and a `robots.txt` whose `Sitemap:` line names it (§8.4.1). A `public/sitemap.xml` is kept instead; whether one exists is asked of `public/`, not of the root, which after a build without `clean` holds the last build's generated one;
- the service worker, when one is configured (§14.6), built against the root's own files.

`dist/` itself then holds the roots and nothing else. Redirects (§11) are published to every root as written: they are path-shaped, and a project that needs one origin's redirect only writes it in a path that origin alone serves.

**What a page says.** Everything the build writes about a page names it on its locale's origin:

- the canonical link and `og:url`: `https://es.videostorytelling.org/about/`;
- the `hreflang` alternates (§13.5), each on its member's origin, `x-default` on the default locale's — except on the not-found page, which carries none: each locale's 404 is one of a set, but none is served at a URL of its own, so every alternate would name a page that answers 404;
- `$site.url`, which is the page's own locale's origin — the origin the page is actually served from, which is what a template that builds an absolute URL from it means;
- `$page.url`, which is the path on that origin, `/about/`, and every URL in `$page.pagination`;
- `$page.alternates[].url`, which is absolute: every other member is on another origin, and a site-absolute link would resolve on the wrong one.

**Links are written in the route table's form and published by the build.** A page in `pages/es/` links to `/es/about/`, which is the URL `jx dev` serves it at; the build rewrites it to `/about/` on the page's own origin and to `https://videostorytelling.org/about/` from a page in another locale. It is the same pass over finished HTML as the base-path rewrite (§14.7), over the same attributes, for the same reason: a list of emitters is complete until the next one is added, and one pass over the bytes that ship cannot drift from them. An unprefixed link is left as written and resolves on the page's own origin. A component's module is shared by every root, so its markup is not rewritten per locale; a component that links into a locale takes the URL from the page.

**Origins are a build concern.** `jx dev`, the live preview, Studio's canvas and the build previews (the server's and the desktop app's) serve every locale from one origin, prefixed exactly as `prefix-always` would — a preview that needed N hostnames to show N languages could not be opened from a link. `buildSite` takes `localeRoots: false` for that, and every value above (`$site.url`, `$page.url`, the alternates) takes its prefixed, single-origin form under it: `$site.url` is the project's `url` (§3.1), or empty, exactly as the live preview and the canvas give it.

## 14. Deployment

> **Status: Implemented.** The adapters, their worker output, the response-header file and `.nojekyll` all ship. `vercel.json` is declined rather than missing: there is no Vercel adapter, and the file belongs at the repository root rather than inside `build.outDir`.

### 14.1 Output Targets

The build output is standard static files deployable anywhere. When `build.adapter` is set, the compiler additionally generates platform-specific files:

| Provider               | Extra Output                                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _(none)_               | Just `dist/` with HTML/CSS/JS/assets                                                                                                                                    |
| `"cloudflare-workers"` | `dist/worker.js` (Hono server with asset fallback)                                                                                                                      |
| `"cloudflare-pages"`   | `dist/_worker.js` (advanced-mode Hono server) + `dist/_routes.json`, unless the site has no server entries, no active extension mounts and no root to negotiate (§13.6) |
| `"node"` / `"bun"`     | `dist/worker.js` (Hono server, no asset fallback)                                                                                                                       |

`_redirects` is not adapter output. The build writes `dist/_redirects` whenever `redirects` has a rule, under every adapter and with none, beside the HTML fallbacks that §11.3 writes for hosts that ignore the file (§11.1). `_headers` (§14.3) and `.nojekyll` (§14.4) likewise do not depend on the adapter.

Configured in `project.json`:

```json
{
  "build": {
    "adapter": "cloudflare-pages"
  }
}
```

#### 14.1.1 `build.adapter` Properties

| Property        | Type             | Default       | Description                                                                                                                                                                                                                                                                                               |
| --------------- | ---------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outDir`        | `string`         | `"./dist"`    | Output directory for static assets                                                                                                                                                                                                                                                                        |
| `format`        | `string`         | `"directory"` | **Reserved; currently unused.** Accepted for forward compatibility with single-file output — the build emits per-route directories regardless                                                                                                                                                             |
| `trailingSlash` | `string`         | `"always"`    | `"always"` or `"never"`: the output layout, and the form of the canonical, `og:url`, sitemap and `hreflang` URLs (§8.4.1)                                                                                                                                                                                 |
| `sitemap`       | `boolean`        | `true`        | Generate `sitemap.xml` from the route table (requires `url`; §8.4.1)                                                                                                                                                                                                                                      |
| `adapter`       | `string \| null` | `null`        | Deployment adapter: `"cloudflare-workers"`, `"cloudflare-pages"`, `"node"`, `"bun"`. `"static"`, Studio's explicit choice of none, is the same as unset                                                                                                                                                   |
| `deploy`        | `object`         | —             | The hosting project the site publishes to, which Studio records when it connects one: `provider` (`"cloudflare-pages"`), `accountId`, `projectName`, optional `productionUrl`; identifiers only. The build reads it once: a build with neither `adapter` nor `deploy` gets §14.3's `public/CNAME` warning |

`build.headers` is specified in §14.3, and `build.minify` in compiler.md §12.

Worker generation is gated on `adapter` alone — not on the project having server functions or extension mounts. When `adapter` is set, the compiler:

1. Collects `timing: "server"` entries from every page, from each layout in the page's chain, from `project.json`'s `state` (which every page inherits, §3.2) and from every component directly in `components/` (§10.3), resolving a relative `$src` against the directory of the document that declares it
2. Deduplicates by export name, since each entry is served at `/_jx/server/<export>`: one module declared by several documents is one route, and two different modules exporting one name fail the build with an error naming each module and a document declaring it
3. Serves every entry step 1 collects, a page's own included, from that one worker; no build writes a per-page handler (§15.4)
4. Collects the active extension server mounts (§15.1) and registers each under its `basePath` in `order`
5. Emits a single Hono worker via `compileSiteServer()` — `dist/worker.js`, or `dist/_worker.js` for `"cloudflare-pages"` ([advanced mode](https://developers.cloudflare.com/pages/functions/advanced-mode/), the only Functions convention that lives inside the build output; the root-level `functions/` directory convention is not used). For Pages, a `dist/_routes.json` is emitted alongside so that static assets are served without invoking the worker: its `include` list is `/_jx/*`, plus `/` whenever the worker negotiates the root (§13.6), each under the deployment base (§14.7).
6. Adds the Cloudflare asset fallback (`app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw))`) for both Cloudflare adapters

`"cloudflare-pages"` is the one adapter that can decline: with no server entries, no active mounts _and_ no root to negotiate (§13.6), no worker and no `_routes.json` are emitted and the deployment stays purely static. The other adapters emit their worker unconditionally — with nothing to serve, it carries only the asset fallback (`"cloudflare-workers"`) or no routes at all (`"node"` / `"bun"`). The generated worker is a build artifact inside `dist/` and is excluded by the standard `dist/` gitignore rule.

#### 14.1.2 Cloudflare Image Transformation

When `images.service` is `"cloudflare"` (§9.2.6), no additional adapter output is generated — image optimization is pure markup (`/cdn-cgi/image` transform URLs) served by Cloudflare's zone-level Image Transformations feature, which must be enabled in the dashboard (Images → Transformations).

### 14.2 Build Artifacts

```
dist/
├── index.html                   # Static HTML page (page styles inlined in <style>)
├── about/
│   └── index.html
├── blog/
│   ├── index.html
│   ├── hello-world/
│   │   └── index.html
│   └── second-post/
│       └── index.html
├── components/                  # Per-component modules + styles
│   ├── site-header.js
│   ├── site-header.css
│   ├── cta-button.js
│   └── cta-button.css
├── custom-elements.json         # Custom Elements Manifest of the compiled components (spec.md §16.8)
├── images/
│   └── _optimized/              # Responsive image variants (content-hashed)
│       ├── hero-320-a1b2c3d4.webp
│       ├── hero-640-a1b2c3d4.webp
│       ├── hero-320-a1b2c3d4.avif
│       └── hero-640-a1b2c3d4.avif
├── 404.html                     # The not-found page, when pages/404.* exists (§8.4.2)
├── sitemap.xml                  # Auto-generated from the route table (when url is set)
├── robots.txt                   # From public/, or a permissive default when the sitemap needs one; Sitemap: line appended
├── favicon.svg                  # Copied from public/
├── _headers                     # Response headers (§14.3)
├── _redirects                   # From redirects, whatever the adapter (§11.1, §14.1)
├── .nojekyll                    # Stops GitHub Pages' Jekyll eating every _-prefixed path
└── worker.js                    # Server worker (whenever adapter is set; on cloudflare-pages it is
                                 # named _worker.js, paired with _routes.json, and skipped entirely
                                 # when there are no server entries, no active mounts and no root to negotiate)
```

A page with client behaviour has a module of its own beside its HTML: `app.js` beside an `index.html`, and `<name>.app.js` beside a flat `<name>.html`, whose directory it shares with its siblings (a custom-element page's is `<tagName>.js` beside an `index.html`).

A page carries its own CSS. Page and layout styles, and the sheet of every light-DOM component the page uses, are inlined into its `<head>` in the order §10.7 gives (compiler.md §8.2). There is no site-wide bundled stylesheet and no hashed `_assets/` directory, and the document never links a component sheet: `dist/components/<tag>.css` is still written for every component that has styles, and is linked only from inside a shadow component's declarative shadow root (`spec.md` §16.6). A component with a non-static instance on the page, or one an island renders, is loaded with `<script type="module" src="/components/<tag>.js">` and hinted with `<link rel="modulepreload">` (§12.4). A component whose every instance is prerendered, and which no island renders, ships no script.

---

### 14.3 Response Headers (`_headers`)

Cacheability is something only the build can decide: it chose the filenames, so it is the only party that knows which of them embed a content hash. Left unsaid, every host applies its own default to output whose lifetime it cannot see. The build therefore writes `dist/_headers`.

```
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  X-Frame-Options: SAMEORIGIN
  Cache-Control: public, max-age=0, must-revalidate

/images/_optimized/*
  Cache-Control: public, max-age=31536000, immutable
```

Two cache rules, and the reasoning is the whole design.

- **`/*` revalidates.** HTML at `/about/`, `/components/*.js`, `/assets/*.js`, `sitemap.xml` — none of their URLs change when their content does, so the only correct default is to check. The ETag makes checking cheap.
- **`/images/_optimized/*` is immutable** (RFC 8246). It is the one content-addressed output: the filename embeds a digest of the source bytes and the settings they were encoded with, so a changed image or a changed quality is a changed URL.
- **`/components/*` and `/assets/*` are deliberately excluded**, and a test asserts it. They are named after the tag or specifier they contain, so editing a component reuses the URL. Marking either immutable is a year-long cache-poisoning bug visible only to visitors who came before the edit. Content-hashing those filenames is the prerequisite, not a config flag.

**Which hosts read it.** `_headers` is a Cloudflare/Netlify convention, not a web standard. **Cloudflare Pages, Cloudflare Workers assets and Netlify** read it; **GitHub Pages and most other plain static hosts ignore it entirely** and serve their own `Cache-Control` — 10 minutes, in GitHub Pages' case, applied to everything including the content-addressed images the file marks immutable for a year. The build cannot know where a `dist/` is going, so it says what it can:

- Under the `node` or `bun` adapter, which serves no static assets at all, the build warns that the file is documentation rather than configuration — apply the headers at the reverse proxy.
- With no adapter, no `build.deploy` (§14.1.1) and a `public/CNAME` — GitHub Pages' custom-domain marker, and nothing else's — the build warns that the file will be ignored.
- Otherwise a verbose-only note names the hosts that read it.

The warnings exist because the failure is silent in the worst way: the build writes a caching policy, reports success, and the site ships with none.

**Ordering.** The file is written _after_ the `public/` copy, like the `robots.txt` edit — but it **prepends** rather than appends. On both Cloudflare Pages and Netlify a later matching rule wins for a duplicate header name, so a hand-authored `public/_headers` has to come last to override, and it is concatenated verbatim below a banner. It is not merged structurally: both platforms carry removal (`! Header-Name`) and conditional (`Language=`, `Country=`) extensions that a parser would silently drop.

**Configuration** lives under `build.headers` — `enabled`, `cache` (`"auto"` or `"off"`), `security.{contentTypeOptions, frameOptions, referrerPolicy, permissionsPolicy, hsts, csp}`, and `rules` for verbatim stanzas. **HSTS is off by default**: a wrong `max-age` locks an apex domain to HTTPS for that long and the mistake is invisible until a certificate lapses. `preload` without `includeSubDomains` is a build error, because the preload list will not accept the header without it and emitting one anyway produces something that looks submitted and is not.

#### 14.3.1 Content-Security-Policy

> **Status: Implemented.** `csp.ts`, emitted through `buildHeaderRules`. Off by default.

A static site cannot use nonces — a nonce must be fresh per response, and these responses are files — so hashes are the only route to a strict `script-src`. That works here because the inline scripts Jx emits are **constants**: the colour-scheme pre-paint script is one fixed IIFE, and the import map is the same object on every page of a build. A handful of hashes covers a whole site, which is what makes the policy fit in the `/*` stanza; a per-page policy would exhaust Cloudflare Pages' ~100-rule budget on any real site.

Sources are collected by **scanning finished HTML** — the exact bytes about to be written — rather than by asking each emission site what it emitted. Seven places can put a `<script>` on a page, and a hash that does not match the shipped bytes is worse than no policy at all. The one origin added without being seen is an external store's public address (storage.md §7), in `img-src` and in a `media-src` written for it, because a URL a browser puts together is redirected there.

The emitted policy for a site with no third-party content:

```
Content-Security-Policy: base-uri 'self'; default-src 'self'; font-src 'self'; form-action 'self';
  frame-ancestors 'self'; frame-src 'self'; img-src 'self' data:; object-src 'none';
  script-src 'self' 'sha256-…' 'sha256-…'; style-src 'self' 'unsafe-inline'
```

`frame-ancestors` follows `security.frameOptions`, so the two framing headers never disagree: `SAMEORIGIN` (the default) is `'self'`, `DENY` is `'none'`, and `false` leaves the directive out, because a browser given both obeys `frame-ancestors` and a default there would overrule the author who switched framing rules off. An inline `<script type="speculationrules">` is hashed with the executable scripts: it is not executed, and `script-src` governs it all the same, so an unhashed rule set is dropped the moment the policy is on.

Four decisions in that line:

- **`script-src` is strict.** Compiled output contains no `eval` and no `new Function` (a committed test asserts it), and event handlers are bound as listeners rather than emitted as `onclick=` attributes — so there is nothing for `'unsafe-inline'` or `'unsafe-eval'` to be needed for. Since §12 the runtime is same-origin too, so `'self'` plus the constant hashes is the whole directive.
- **`style-src` keeps `'unsafe-inline'`, and this is a divergence, not an oversight.** Every page carries a generated `<style>` block whose content is per-page, so hashing them would put one hash per page into a site-wide header; per-element `style=` attributes have no hash form at all. The two cannot be half-done: a hash and `'unsafe-inline'` in the same directive cancel, so a partial set of hashes would turn working pages blank. Hoisting inline attributes into the generated stylesheet is the reachable end state and is not this section's work.
- **A data block is never hashed.** `<script type="application/ld+json">` is not executed, CSP does not check it, and a hash for it would authorize nothing.
- **`frame-ancestors` is `'self'`**, matching the `X-Frame-Options: SAMEORIGIN` emitted beside it. Two headers disagreeing about framing is a worse outcome than either answer alone.

**Off by default**, unlike every other header in this section. Those describe the response; this one governs code the build cannot see — a third-party script that loads a second script, a widget that opens a frame. `csp: true` enforces, `"report-only"` observes, and an object form takes `mode`, `reportUri` (which emits `report-to`, `report-uri` **and** the `Reporting-Endpoints` header the first of those requires) `directives` for wholesale replacement or removal of any computed directive, and `sources` for adding to one.

**Adding sources.** Some origins arrive only at runtime and so are not in the markup the scan reads: Cloudflare Turnstile's script and frame, or the Web Analytics beacon Cloudflare injects at the edge. `directives` cannot name them without restating the generated hashes, which the author cannot know, so `csp.sources` is a map of directive name to a source or a list of sources that the build **appends** to the derived directive. The derived hashes and collected origins stay. Entries are appended in the order written, after everything derived; a source the directive already names is skipped (compared exactly, since a hash is case-sensitive); and a string may carry several space-separated sources. A directive the policy does not carry is created from the directive a browser would fall back to for it: `default-src` for the fetch directives, so adding to `connect-src` keeps `'self'`, with the nearer fallbacks respected (`script-src-elem` and `script-src-attr` fall back to `script-src`, `style-src-elem` and `style-src-attr` to `style-src`, `worker-src` through `child-src` and `script-src`). A directive that does not fall back (`frame-ancestors`, `base-uri`, `form-action`, the reporting directives, `sandbox`) is created from the listed sources alone. `'none'` is dropped from a directive that gains a source, because a browser ignores it beside any other source. Directive names are case-insensitive. The map composes with `directives` on different directives: a string there replaces and `false` removes, as before, and a final replacement can itself be tightened without `sources`, for instance `directives: {"frame-ancestors": "'none'"}` to match `X-Frame-Options: DENY`. Naming one directive in both maps is a **build error**, since the replacement is wholesale and either reading of the pair would be silently wrong. A source containing `;` or `,` is a build error too, because it would end the directive and start another. Every adapter that writes `_headers` takes the same path, so the policy is identical under `static`, `cloudflare-pages`, `cloudflare-workers`, `node` and `bun`.

**Per adapter.** Cloudflare Pages, Cloudflare Workers assets and Netlify read the file. The `node` and `bun` adapters serve no static assets at all, so for them it is documentation of what a reverse proxy must send — the build says so with a warning rather than skipping the file.

### 14.4 `.nojekyll`

Written unconditionally. GitHub Pages runs Jekyll, which leaves every `_`-prefixed path out of the published site, at any depth. The build writes one that a page needs, `images/_optimized/`, where the image pipeline puts its variants (§9.2), and a project may ship its own from `public/`; the host-configuration files (`_headers`, `_redirects`, `_worker.js`, `_routes.json`) mean nothing to GitHub Pages either way. One empty file closes the whole class of "works locally, half-broken on Pages", which is why it is not an adapter option.

### 14.5 Installability and Disclosure Output

> **Status: Implemented.** `well-known.ts`, written after the `public/` copy in step 7d.1.

Two files a site is expected to publish and nothing generated. Both are pure functions of `project.json` plus what the build already knows, which is the argument for generating them rather than leaving them in `public/`: an author copying either between projects also copies the values that were right for the other one.

**`manifest.webmanifest`** (W3C Web App Manifest) is emitted when the `manifest` section is present — absence means no manifest, because a manifest is a claim that a site is meant to be installed and most are not. `name` falls back to the project's own and `start_url` to `/`; camelCase config maps onto the standard's `snake_case` keys, and a key the project did not set is absent rather than null. `<link rel="manifest">` and, when a theme colour is set, `<meta name="theme-color">` join the site-level `$head` below the author's own entries.

Icons at 192px and 512px are the installability criterion, and their absence is a **warning**, not an error: the manifest is still valid and still supplies the name and colour a browser shows, so refusing to emit it would be a worse trade than saying so.

**`.well-known/security.txt`** (RFC 9116) is emitted when `securityTxt` is present. `.well-known` only — §3 makes it canonical, and a second copy at the root is a second thing to forget to update. `preferredLanguages` runs through the same BCP 47 canonicalization as `i18n.locales` (§13.2): one implementation for the repo.

**`Expires` is required and a past value is a build error.** §2.5.5 requires it, it is the field everyone forgets, and an expired file is worse than a missing one — it advertises a reporting channel while telling the reporter not to trust what it says. A missing `Contact` (§2.5.3) fails for the same reason.

**Clearsigning is not implemented** and does not need to be. It requires a private key at build time, which a build cannot have; a hand-placed `public/.well-known/security.txt` is copied before this step and is kept rather than overwritten, so shipping a signed file costs zero code. The same shadowing applies to the manifest.

### 14.6 Service Worker

> **Status: Implemented.** `service-worker.ts`, written in step 7d.2. **Off by default.**

A service worker is unlike every other output in this section: it is **sticky**. It survives redeploys, it keeps running against a site that has moved on, and the visitors it breaks are precisely the ones who came back. Nothing else the build emits can do that, which is why it is off by default and why most of the contract below is about getting rid of one.

**`serviceWorker: false` is not the same as omitting the key**, and this is the load-bearing distinction. Absence means "never had one" and emits nothing. `false` means "had one, remove it" and emits a **tombstone** at the same URL: a worker whose only job is to unregister itself, delete every cache it made, and reload its clients onto the live site. Deleting the file instead would leave every previous visitor running the old worker forever — a 404 at that URL is not an instruction to stop, and there is no other channel to reach them through.

**HTML is always network-first.** The cache is a fallback for a failed request, never a substitute for one. A cache-first worker serves a stale page indefinitely and the author's next deploy cannot reach the visitor to fix it. The single exception is `/images/_optimized/*`, which is the build's only content-addressed output (§14.3) — its filename embeds a digest, so a cached hit can never be wrong. `/components/*` and `/assets/*` are deliberately **not** cache-first for the same reason they are not `immutable`: they are named after what they contain, not after their content.

**`/_jx/*` is never handled, and a response marked `no-store` or `private` is never cached.** The site worker's routes (compiler.md §6.4) answer with one visitor's session or rows. A network-first copy of one would be served back when the network fails, after sign-out or to the next person on the device, so the worker returns from its `fetch` handler without responding and the request reaches the network as if no worker were registered. The second rule covers a host that serves something personal from any other path: the worker honours the `Cache-Control` the response carries.

**A precache URL that this build did not produce is a build error.** `cache.addAll()` is all-or-nothing, so one unreachable entry rejects the install and the worker never activates — with no error anywhere the author would look. The symptom is "the service worker does nothing", which is how it presented the first time this was run against a browser. The emitted worker also fetches precache entries individually rather than through `addAll()`, covering what the build cannot see.

**A precached page brings what it loads.** For each page in `precache` the build adds the page's scripts, the modules they statically import (through the page's import map), its stylesheets and the stylesheets those `@import`, read from the finished files. A URL's query string is kept, because the cache matches the whole URL, and a URL whose decoded path leaves the output directory is never read. Without them a page opened offline is prerendered markup in which no component runs, and the first visit cannot keep them any other way: the page has loaded them before the worker answers a request. A dynamic `import()`, an image, and anything on another origin are not added; the author lists those that matter.

An `offlineFallback` is added to `precache` if it is not already there, with a warning: a page that was never cached cannot be served when the network is gone, which is the only moment it exists for.

**The cache name rotates on a configuration change, not on every build.** HTML is network-first and images are content-addressed, so a content-only deploy needs no rotation, and rotating anyway would discard a warm cache on every deploy for nothing.

The registration script is inline, byte-identical on every page, and therefore one hash in a strict `script-src` (§14.3.1). It registers on `load` rather than immediately — a worker competing with the page's own resources makes the first visit slower, and that is the visit that matters. It is emitted only when a worker exists: registering a tombstone from the page trying to shed it would be self-defeating.

### 14.7 Deployment Base Path

> **Status: Implemented.** Derived from `url`, applied to every output a host reads, and answered by the dev server alongside the bare path.

A site is not always served from an origin root. Deployed at `https://example.pages.dev/m/my-site/`, every absolute-path reference the build emits — `/assets/vue-reactivity.js`, `/components/site-counter.js`, `/images/hero.jpg` — resolves against `example.pages.dev/` instead, where nothing is. The page renders blank rather than merely wrong, because the runtime assets 404 before anything can draw.

**The base is `url`'s path, and there is no second key for it.** Every URL a build emits is a URI reference and `url` is the base URI it is resolved against ([RFC 3986](https://www.rfc-editor.org/rfc/rfc3986) §5). The site above has already said where it lives. A `build.base` beside it would be a second writer on one fact — free to disagree with the canonical links and the sitemap that are built from the same value — so the base is READ BACK off `url`'s pathname, and a site with no `url`, or one at an origin root, has a base of `""` and is unaffected in every particular.

What went wrong was narrower than a missing option: the compiler resolved against the base's **origin** and discarded its path, which is what §5.2 does to an absolute-path reference and is not what a deployment means by one.

Two rules follow, and they are different operations:

1. **An absolute-path reference is re-rooted.** `/assets/x.js` becomes `/m/my-site/assets/x.js`. It is the only form whose meaning is "from the site root", and therefore the only form that moves when the site root does. An absolute URL, a protocol-relative reference, a fragment, a query and every relative path already resolve against something else and are left exactly as written.
2. **An absolute URL built FROM `url` keeps its path.** `<link rel="canonical">`, `og:url`, `sitemap.xml`'s `<loc>`, the `hreflang` alternates and `robots.txt`'s `Sitemap:` line resolve the route as a relative-path reference, because §5.2 resolution of an absolute-path reference would replace `url`'s whole path and name a page the origin root does not serve.

Every output a host reads carries the base, not only the page:

| Output                         | Why it moves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page HTML                      | Import map and its modulepreloads, component and island scripts, images and `srcset`, `url()` in a `<style>` block or a `style` attribute, `$head` entries, and every link the author wrote                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Component and page modules     | The `/assets/` URLs the compiler writes into a module for a `$src` function (a static `import … from` and the dynamic `import()` a `$lazy` function becomes) and the route a `timing: "server"` entry posts to (compiler.md §6.1). A component module also carries the markup it draws, so the URL attributes of its definition (the page rewrite's own list, an optimized image's candidates and `innerHTML` included) are re-rooted on the module's copy of the definition before it is compiled, and `url()` in the `<tag>.css` file written beside it likewise. The page rewrite never reads a `.js` or `.css` file, so these are re-rooted where they are written |
| `_headers` (§14.3)             | A pattern is matched against the REQUEST path, so a rule at the bare path matches nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `_redirects` (§11)             | The source is matched against the request path; the destination is where the visitor is sent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `sw.js` (§14.6)                | Precache entries, the cache-first prefix and the registration's scope are all request paths; a scope the worker's own URL is not inside fails to register                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `manifest.webmanifest` (§14.5) | `start_url`, `scope` and icon `src` are fetched or navigated to                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| The generated worker (§14.1)   | It IS the origin: the request it sees carries the prefix, so its routes, its extension mounts and the root's locale negotiation (§13.6) are registered under the base                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `_routes.json` (§14.1.1)       | Cloudflare Pages matches its `include` patterns against the request path, so an unprefixed pattern never invokes the worker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

**What the page rewrite cannot reach.** It reads HTML, and a component or a page module is JavaScript the page loads, so a URL the compiler writes into one is re-rooted at the point it is written (`rewriteSrc`, with `withBase`; `rebaseDocument` for a component's markup, so the element draws the URLs its prerender carries). A URL an AUTHOR writes into a string a script holds, or into a prop that a component renders at runtime, is data to this pass, not a reference: it keeps the form it was written in, and a site served from a path builds such a URL from `$site.url` in the document that supplies it.

**The page rewrite happens on finished HTML, deliberately.** The alternative is to thread a prefix through every emitter that can put a URL on a page — the import map, three page-template tiers that each write their own map, component scripts, island modules, sidecar and npm bundles, image `srcset`, `$head`, and whatever the author wrote by hand. That list is complete until the next emitter is added, and a build has already shipped an import map naming files a different emitter never wrote. One pass over the bytes that ship cannot drift from them. Re-rooting is idempotent, so an emitter that already prefixed is unaffected.

**`jx dev` answers both spellings.** It strips a leading base at the edge rather than moving the dev root, so `localhost:3000/` is unchanged for every project that never sets a `url` path, and the based URL a build emits resolves to the same file. A preview that only answered the bare path would exercise URLs the deployed site never uses, which is the class of bug that is only found in production (`server.md` §3).

---

---

## 15. Application Tier

Sections 1–14 describe a project's static surface: pages prerendered from files on disk. That surface is not the ceiling. A Jx project may also have signed-in users, application data, and server-side logic — the **application tier** — and this section is the map of where those pieces live and what they change about the build. It is an orientation section: the normative contracts are in `extensions.md` §11–§13 (server mounts, connectors, secrets), `spec.md` §11.4 (`timing: "server"`), and §14.1 above (adapter output).

> **Status: Implemented.** Server functions compile to worker routes (`compileSiteServer()`) and are answered in development by `jx dev` on a site project (`server.md` §2) or through the proxy in an interpreting host (`server.md` §3.3). `@jxsuite/auth` and `@jxsuite/connector` ship as extensions declaring `server` mounts; the build wires them into the generated worker.

### 15.1 The Three Mechanisms

| Mechanism            | Declared as                                                                                                  | Serves                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server functions** | a `state` entry with `timing: "server"` on a page, its layout, a component or `project.json` (spec.md §11.4) | `POST /_jx/server/<export>` — the named export runs on the server, called as `(args, env)`                                                      |
| **Authentication**   | the `auth` section of `project.json`, from `@jxsuite/auth`                                                   | `/_jx/auth/*` — Better Auth sessions, email/password and social sign-in, roles, and the system tables `user`/`session`/`account`/`verification` |
| **Application data** | the `data` section of `project.json`, from `@jxsuite/connector`                                              | `/_jx/data/*` — CRUD over rows in a connected database (Cloudflare D1, Supabase, SQLite); wire contract in extensions.md §11                    |

All three land in the **same** generated worker (§14.1). Extension mounts are registry-driven: the compiler collects every class carrying a `server` block that is _active_ — one owning no project section, or one whose section is present and non-empty in `project.json` — imports its mount module, and registers it under its `basePath` in `order`. No extension name is hardcoded in the compiler. Auth mounts first and publishes `ctx.auth` on the shared server context; the data mount consumes it to enforce per-table permission rules, and fails closed when it is absent.

Two scoping rules are easy to trip over. First, `@jxsuite/connector` also contributes a `connections` section, naming the databases a `data` table binds to — but `Connections` carries no `server` block, so it is configuration rather than a mount: it serves no routes, and a project that declares connections while leaving `data` and `auth` empty has no active mounts at all. Second, the generated worker serves a server function wherever it is declared (a page, a layout it uses, `project.json`'s `state` or a component), one route per export name (§14.1.1). So like a mount it needs an adapter: with none there is no worker, and the build fails, naming each entry (§15.4).

### 15.2 Configuration Surface

Extensions contribute their own `project.json` sections through schema composition (extensions.md §5), so `auth`, `connections`, and `data` appear in the generated project schema — and in Studio's project settings (extensions.md §9) — only when the extension is enabled. They sit alongside the sections in §3.1 and follow the same rule as the rest of the file: **committed config carries identifiers and env-var _names_ only**. `secretEnv: "BETTER_AUTH_SECRET"` and `urlEnv: "SUPABASE_DB_URL"` name a variable; the value lives in `.dev.vars` locally (git-ignored) and in the host's secret store in production. See extensions.md §13.

Table schemas declared under `data` are synced to their connection by `jx db push` (§12.2), which is **additive-only** — it creates missing tables and columns and never drops or rewrites existing ones. Sections may contribute their own push steps (extensions.md §11.1), which `jx db push` runs after the connector sync, on the same connections; the auth extension's Better Auth system tables arrive that way.

### 15.3 Prerendering Still Holds

The application tier does **not** introduce per-request page rendering. Every page is still prerendered by the build exactly as §12.1 describes, and the worker serves `/_jx/*` plus (on the Cloudflare adapters) the static asset fallback — never HTML assembled per request.

The consequence to design around is that build-time and browser-time see different session state. `Session` resolves to `{ userId, role?, user }` or `null`, and is **always `null` outside a browser**. A prerendered page therefore ships its signed-out view; the signed-in view appears when the island hydrates and the session resolves against `/_jx/auth`. Anything that must never reach an unauthenticated reader belongs behind `/_jx/data` permission rules or a server function — not behind a conditional in the page, since both branches ship to the browser in the emitted markup or element module.

Reads and form actions against `data` tables lower at build time (extensions.md §8.3): table queries and single-entry lookups become core `Request` defs, and insert/update/delete actions become inline `Function` handlers that call the wire contract. No connector code ships to the browser.

### 15.4 Consequences for the Build

> **Status: Implemented.** Both adapter errors, worker emission gated on `build.adapter` alone and the `"cloudflare-pages"` skip ship (`buildSite` in `packages/compiler/src/site/site-build.ts`; `packages/compiler/tests/connector-mounts.test.ts`, `site-build.test.ts`).

A project with an **active extension mount** (a non-empty `auth` or `data` section) or any **`timing: "server"` entry**, wherever it is declared (a page, a layout, a component or `project.json`'s `state`), **requires a server-capable adapter**. `build.adapter` must be `"cloudflare-workers"`, `"cloudflare-pages"`, `"node"`, or `"bun"`; with no adapter (a purely static build) the build **fails**, because a static deployment cannot serve either. A mount fails it before anything is written, naming the offending sections. A server entry is found as its page compiles, so its error names each entry and the document declaring it, arrives with the build's other errors once the pages are written, and `jx build` exits non-zero.

Nothing else forces either error: a `connections` section on its own does not, since `Connections` is not a mount (§15.1). And the converse of the rule does _not_ hold: whether a worker is emitted turns on `build.adapter`, not on the project using any of the three mechanisms. With an adapter set and nothing to serve, the build still writes a worker — except under `"cloudflare-pages"`, the one adapter that skips it when there are no server entries, no active mounts and no root to negotiate (§13.6, §14.1).

The tier does not change the shape of publishing. There is no `jx deploy` command (§12.2 lists the full CLI surface); the build writes `dist/` — including the worker when one is generated — and publishing is git-push-driven, with the host running the build and serving the output.

Locally, `jx dev` (server.md) stands in for the worker: it dispatches to the same mount handlers directly, answers the server-function routes for the entries the build collected (server.md §2), merges `.dev.vars` over `process.env` when constructing mount environments, and substitutes a local SQLite file for any connector declaring `local: "sqlite"`. That stand-in is narrow: of the shipped connectors only Cloudflare D1 declares it, so a D1-backed project's auth and data run entirely on the machine, while a connection to a hosted service (Supabase, say) needs the real endpoint reachable and its `urlEnv` set in `.dev.vars`.

---

## 16. Standards Alignment

External standards this specification binds itself to. Vocabulary and cell grammar: [`standards.md`](./standards.md).

| Standard                                                                                  | Class         | Binds             | Evidence                                                                                                                                                                                                         | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------- | ------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [RFC 4287](https://www.rfc-editor.org/rfc/rfc4287)                                        | **Subset**    | §6.7              | extensions/feed/src/atom.ts, extensions/feed/tests/feed.test.ts                                                                                                                                                  | Feed and entry documents carry the required `id`, `title` and `updated`, plus `self` and `alternate` links, and `xml:lang` on the feed element (§2) when the feed is one language of a localized collection. Not implemented: `<category>`, `<contributor>`, `<rights>`, and Atom's own paging — RFC 5005 covers the last of those.                                                                                                                                                                                                                                                                                 |
| [JSON Feed 1.1](https://www.jsonfeed.org/version/1.1/)                                    | **Subset**    | §6.7              | extensions/feed/src/json-feed.ts, extensions/feed/tests/feed.test.ts                                                                                                                                             | Feed identity, `language` — the locale of the collection directory the entries came from, when there is one — and per-item content, dates and authors. Attachments, tags, `banner_image` and hubs are not emitted; `next_url` is available but archives are offered in Atom alone rather than mixing two pagination conventions in one feed.                                                                                                                                                                                                                                                                        |
| [RFC 5005](https://www.rfc-editor.org/rfc/rfc5005)                                        | **Subset**    | §6.7              | extensions/feed/src/feed.ts, extensions/feed/tests/feed.test.ts                                                                                                                                                  | The archived-feeds flavour (§2) plus `<fh:complete/>` (§4), which is the one designed for static hosting. Paged feeds (§3) are not offered: they are explicitly unstable for subscription, which is the only thing a static site publishes.                                                                                                                                                                                                                                                                                                                                                                         |
| [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309)                                        | **Adopted**   | §8.4.1            | packages/compiler/src/site/site-build.ts                                                                                                                                                                         | A minimal `robots.txt` is created when none was provided, and an existing one is appended to rather than replaced. The `Sitemap:` line the build adds is a sitemaps.org extension, not part of this standard.                                                                                                                                                                                                                                                                                                                                                                                                       |
| [Sitemaps 0.9](https://www.sitemaps.org/protocol.html)                                    | **Subset**    | §8.4.1, §13.5     | packages/compiler/src/site/site-build.ts, packages/compiler/src/site/pages-discovery.ts, packages/compiler/tests/sitemap-lastmod.test.ts                                                                         | `<loc>`, a full RFC 3339 `<lastmod>` — taken from the content entry a generated route came from, not from the template that rendered it — and `xhtml:link` alternates for translated pages. Absent: `<changefreq>` and `<priority>`, both advisory and widely ignored, and the sitemap index, which is for sites past the 50,000-URL limit.                                                                                                                                                                                                                                                                         |
| [RFC 3986](https://www.rfc-editor.org/rfc/rfc3986)                                        | **Subset**    | §14.7             | packages/schema/src/asset-paths.ts, packages/compiler/src/site/base-path.ts, packages/schema/tests/asset-paths.test.ts, packages/compiler/tests/base-path.test.ts                                                | §5 reference resolution against `url` as the base URI, in the two directions a build needs: an absolute-path reference is re-rooted onto the base's path, and a route resolved to an absolute URL is resolved as a relative-path reference so §5.2 does not replace that path. The other reference forms are classified and left alone. Not implemented: §6 normalization and comparison, and §5's full merge algorithm — the base is always an absolute URL with a path, which is the one case that arises.                                                                                                        |
| [WHATWG URLPattern](https://urlpattern.spec.whatwg.org/)                                  | **Subset**    | §4, §11.1         | packages/site/src/routes.ts, packages/site/tests/route-urlpattern.test.ts, packages/compiler/src/site/site-build.ts                                                                                              | Page routes (§4) use two pathname forms, a `:name` group that is a whole segment and a final `*`, and the build reports a page file whose name would derive anything else; a test runs every accepted and refused shape through `new URLPattern`. The route matcher tries a request path with and without its trailing slash, so `/docs/*` also answers `/docs`. Redirect pattern strings (§11) are passed through to `_redirects` verbatim; the compiler neither parses nor validates them, so a malformed redirect pattern is a deploy-time failure rather than a build-time one.                                 |
| [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110)                                        | **Subset**    | §11.3, §13.6      | packages/compiler/src/site/site-build.ts, packages/compiler/src/site/locale-negotiation.ts                                                                                                                       | All five §15.4 redirection statuses are accepted and validated — 301, 302, 303, 307 and 308 — so a redirect can preserve a request method. A rewrite is modelled as `{destination, rewrite: true}` rather than as status `200`, which was never a redirection status but the host's own convention for serving another URL's content in place. Not implemented: content negotiation, `Retry-After` on 503, or any conditional-request handling — a static host owns those. Also §12.5.4 `Accept-Language`, parsed for locale negotiation: quality order, and `q=0` read as a refusal rather than a weak preference. |
| [RFC 8288](https://www.rfc-editor.org/rfc/rfc8288)                                        | **Subset**    | §8.1, §8.3, §13.5 | packages/site/src/head-merger.ts, packages/compiler/src/site/link-relations.ts, packages/site/tests/head-merger.test.ts, packages/compiler/tests/link-relations.test.ts                                          | Link identity accounts for the target attributes — `rel`, `href`, and whichever of `hreflang`, `type`, `media` or `sizes` distinguishes two links sharing the first two. That is what lets a set of `alternate` links coexist. Relation types are checked against a snapshot of the IANA registry, with RFC 8288 §2.1.2 extension URIs accepted; unregistered values warn once per build. Absent: the header form of `Link:` — Jx expresses every relation in HTML.                                                                                                                                                 |
| [JSON-LD 1.1](https://www.w3.org/TR/json-ld11/)                                           | **Subset**    | §8.5              | packages/site/src/head-merger.ts, packages/site/tests/head-merger.test.ts                                                                                                                                        | An object `textContent` is serialized into the tag and templates inside it resolve, so a document can carry structured data that references itself. Jx does not process the JSON-LD — no context expansion, no compaction, no framing; it is emitted for the consumer to interpret.                                                                                                                                                                                                                                                                                                                                 |
| [Open Graph](https://ogp.me/)                                                             | **Subset**    | §8.4              | packages/site/src/head-merger.ts, packages/site/tests/head-merger.test.ts                                                                                                                                        | `og:url` (the canonical) and `og:site_name` (`$site.name`) are emitted with the meanings the protocol gives them, unless the author supplied either. Every other property, three of the four the protocol requires among them, is whatever the page's `$head` declares (§8.1).                                                                                                                                                                                                                                                                                                                                      |
| [BCP 47](https://www.rfc-editor.org/info/bcp47)                                           | **Subset**    | §13.2, §13.4      | packages/schema/src/locale.ts, packages/schema/tests/locale.test.ts, packages/compiler/src/site/i18n.ts                                                                                                          | Tags are parsed against the RFC 5646 grammar and canonicalized (`EN-us` → `en-US`) through `Intl.Locale`; a malformed tag fails the build. Well-formedness only — the IANA registry is not consulted, so `zz` and `xx-YY` are accepted for languages that do not exist.                                                                                                                                                                                                                                                                                                                                             |
| [RFC 4647](https://www.rfc-editor.org/rfc/rfc4647)                                        | **Subset**    | §13.6             | packages/compiler/src/site/locale-negotiation.ts, packages/compiler/tests/locale-negotiation.test.ts, packages/compiler/tests/locale-worker.test.ts                                                              | §3.4 Lookup, run against `i18n.locales` in the generated worker: progressive truncation, singleton subtags removed with their parent, RFC 9110 §12.5.4 quality order, `q=0` honoured as a refusal, and `*` skipped when another range follows it and otherwise answered with `defaultLocale`. Absent: §3.3 Filtering, which returns a set and cannot answer "which page". Adapter-less static output negotiates nothing and permanently cannot — there is no runtime that sees a request (§13.6).                                                                                                                   |
| [ECMA-402](https://ecma-international.org/publications-and-standards/standards/ecma-402/) | **Subset**    | §13.4, §13.7      | packages/schema/src/intl.ts, packages/schema/src/locale.ts, packages/schema/tests/intl.test.ts, packages/runtime/tests/expression.test.ts                                                                        | `Intl.Locale` supplies tag parsing, canonical case and likely-subtags maximization. The formatting half is now reachable from a document: eight blessed helpers wrap the ECMA-402 constructors as pure calls, and each defaults to the **page's** locale and a **fixed** time zone rather than the host's, so a build's output is a function of its input. `DurationFormat` is deliberately not offered — its baseline support is not universal, and a blessed global that throws on a supported browser is worse than its absence.                                                                                 |
| [RFC 9111](https://www.rfc-editor.org/rfc/rfc9111)                                        | **Adopted**   | §14.3             | packages/compiler/src/site/headers-emitter.ts, packages/compiler/tests/headers-emitter.test.ts                                                                                                                   | Every output declares its cacheability: `must-revalidate` for anything whose URL does not change with its content, and a year for the one output whose URL does.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [RFC 8246](https://www.rfc-editor.org/rfc/rfc8246)                                        | **Adopted**   | §14.3             | packages/compiler/src/site/headers-emitter.ts, packages/compiler/tests/headers-emitter.test.ts                                                                                                                   | `immutable` is emitted for `/images/_optimized/*` alone. A test asserts no other path can acquire it, because every other filename is reused when its content changes.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [RFC 6797](https://www.rfc-editor.org/rfc/rfc6797)                                        | **Subset**    | §14.3             | packages/compiler/src/site/headers-emitter.ts                                                                                                                                                                    | Off by default and opt-in per project, with `max-age`, `includeSubDomains` and `preload`. `preload` without `includeSubDomains` is refused rather than emitted, since the preload list would reject it.                                                                                                                                                                                                                                                                                                                                                                                                             |
| [Referrer Policy](https://www.w3.org/TR/referrer-policy/)                                 | **Adopted**   | §14.3             | packages/compiler/src/site/headers-emitter.ts                                                                                                                                                                    | `strict-origin-when-cross-origin` by default; any policy token from the standard, or `false` to omit the header.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [Service Workers](https://www.w3.org/TR/service-workers/)                                 | **Subset**    | §14.6             | packages/compiler/src/site/service-worker.ts, packages/compiler/tests/service-worker.test.ts                                                                                                                     | Install/activate/fetch with a network-first strategy, precaching, an offline fallback, and a tombstone that unregisters a previously deployed worker. Not offered: push, background sync, periodic sync, or navigation preload — every one of them is a capability rather than a caching decision, and none is derivable from a static build's own output.                                                                                                                                                                                                                                                          |
| [Web Application Manifest](https://www.w3.org/TR/appmanifest/)                            | **Subset**    | §14.5             | packages/compiler/src/site/well-known.ts, packages/compiler/tests/well-known.test.ts                                                                                                                             | Identity, presentation and icons: `name`, `short_name`, `start_url`, `scope`, `display`, `orientation`, colours, `lang`/`dir`, `categories`. Not offered: `shortcuts`, `share_target`, `file_handlers`, `protocol_handlers`, `screenshots` and the other members that describe an app's integration with an OS rather than a site's identity.                                                                                                                                                                                                                                                                       |
| [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116)                                        | **Subset**    | §14.5             | packages/compiler/src/site/well-known.ts, packages/compiler/tests/well-known.test.ts                                                                                                                             | Every field the standard defines, at the canonical `.well-known` location, with `Expires` (§2.5.5) and `Contact` (§2.5.3) enforced as build errors. Clearsigning (§2.3) is not implemented — it needs a private key at build time — but a hand-placed `public/.well-known/security.txt` shadows the generated file, which is how a signed one ships.                                                                                                                                                                                                                                                                |
| [RFC 8615](https://www.rfc-editor.org/rfc/rfc8615)                                        | **Adopted**   | §14.5             | packages/compiler/src/site/well-known.ts                                                                                                                                                                         | The `/.well-known/` prefix is used as the registry defines it and nothing else is placed there.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [WHATWG HTML](https://html.spec.whatwg.org/)                                              | **Subset**    | §3.1, §9.2        | packages/compiler/src/site/image-transform.ts, packages/compiler/src/site/img-loading.ts, packages/compiler/tests/img-loading.test.ts, packages/site/src/head-merger.ts, packages/site/tests/head-merger.test.ts | Responsive images: `srcset` with `w` descriptors, `sizes`, `<picture>` with one `<source type>` per format, and the `loading`/`decoding`/`fetchpriority` interaction. Art direction is not offered — no `media` on a source, and no `x` descriptors — because both are per-image authoring decisions a build-time pass cannot infer. `<meta charset>` declares `utf-8`, the only encoding the standard allows, unless `defaults.charset` names another, which is emitted as written (§3.1).                                                                                                                         |
| [CSP Level 3](https://www.w3.org/TR/CSP3/)                                                | **Divergent** | §14.3.1           | packages/compiler/src/site/csp.ts, packages/compiler/tests/csp.test.ts, packages/compiler/tests/site-build.test.ts                                                                                               | `script-src` is strict — `'self'` plus a hash per constant inline script, no `'unsafe-inline'` and no `'unsafe-eval'`, verified in a browser against a real build. `style-src` keeps `'unsafe-inline'`: per-page `<style>` blocks and per-element `style=` attributes have no site-wide hash, and a partial set would cancel the keyword and blank the page. Off by default, because a policy governs code the build cannot see.                                                                                                                                                                                    |
| [UAX #9](https://www.unicode.org/reports/tr9/)                                            | **Subset**    | §13.4             | packages/schema/src/locale.ts, packages/schema/tests/locale.test.ts                                                                                                                                              | The `<html dir>` half: a tag's script decides direction, tested against the ISO 15924 right-to-left set, and `dir` is emitted only when it is not the default. The algorithm itself — bidi resolution within a run of text — belongs to the browser; Jx neither implements nor overrides it, and emits no `bdi`, `bdo` or isolate controls of its own.                                                                                                                                                                                                                                                              |
| [UTS #35](https://www.unicode.org/reports/tr35/)                                          | **Borrowed**  | §13.4             | packages/schema/src/locale.ts                                                                                                                                                                                    | CLDR likely-subtags, reached through `Intl.Locale.maximize()`, is what turns `dv` into `dv-Thaa-MV` and therefore what makes the direction answer right. No other CLDR data is consumed and none is bundled.                                                                                                                                                                                                                                                                                                                                                                                                        |
| [Permissions Policy](https://www.w3.org/TR/permissions-policy/)                           | **Subset**    | §14.3             | packages/compiler/src/site/headers-emitter.ts                                                                                                                                                                    | A default deny-list for camera, microphone and geolocation is emitted, and the whole header is author-replaceable. The structured-field grammar is passed through rather than parsed.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [IPTC Photo Metadata](https://iptc.org/standards/photo-metadata/iptc-standard/)           | **Subset**    | §9.2.8            | packages/compiler/src/site/image-transform.ts, packages/compiler/tests/image-transform.test.ts, packages/site/src/xmp-packet.ts                                                                                  | A picture's focal point is read from its Image Region (`Iptc4xmpExt:ImageRegion`): the first one-vertex polygon in relative units whose Region Role is `areaOfInterest`. No other region is read.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [JSON Schema 2020-12](https://json-schema.org/draft/2020-12/schema)                       | **Divergent** | §3.1              | packages/schema/src/type-refs.ts, packages/schema/tests/type-refs.test.ts, packages/compiler/tests/validate-command.test.ts                                                                                      | A `#/$defs/` reference resolves against the document that carries it exactly as the standard reads it, with one deviation: a name the document does not define falls back to the project's `$defs`, where the standard would report the reference as unresolvable. The fallback is by definition name, never by longer pointer, and a reference inside the project's own definitions sees the project alone.                                                                                                                                                                                                        |
| [WHATWG URL](https://url.spec.whatwg.org/)                                                | **Subset**    | §13.8             | packages/schema/src/locale.ts, packages/schema/tests/locale.test.ts                                                                                                                                              | An `i18n.origins` value is parsed with the URL parser and must equal the ASCII serialization of its own origin once one trailing `/` is removed, so a path, a query, a fragment, credentials, a written-out default port and a scheme with an opaque origin are all refused. Only the origin concept and its serialization are used; Jx does not parse or resolve any other URL through this standard here.                                                                                                                                                                                                         |

## Appendix: Element Annotations

Jx elements support `$title` and `$description` as developer-facing annotation metadata. These are inspired by JSON Schema's annotation keywords and are never compiled to HTML output.

| Property       | Type     | Purpose                                                   |
| -------------- | -------- | --------------------------------------------------------- |
| `$title`       | `string` | Human-friendly label. Displayed in studio layers panel.   |
| `$description` | `string` | Extended description. Reserved for future studio tooltip. |

**Behavior:**

- Both are `$`-prefixed, signaling they are JX-specific metadata (not DOM properties)
- Neither appears in compiled HTML or is applied to the DOM at runtime
- `$title` takes priority over `$id` and `textContent` as the layer label in Jx Studio
- In the studio layers panel, double-click a layer item to edit `$title` inline
- The context menu provides a "Set Title" action for the same purpose

**Markdown remark directive mapping:**

- `$title` → `--title` attribute on the directive
- `$description` → `--description` attribute on the directive

**Example:**

```json
{
  "tagName": "section",
  "$title": "Hero Section",
  "$description": "Main landing page hero with CTA button",
  "children": [...]
}
```

## Appendix A: New Keywords Summary

This spec introduces the following new reserved keywords:

| Keyword             | Context             | Purpose                                          |
| ------------------- | ------------------- | ------------------------------------------------ |
| `$layout`           | Page root           | Specifies the layout wrapping this page          |
| `$paths`            | Page root           | Dynamic route parameter generation               |
| `$params`           | State `$ref` target | Route parameters (`#/$params/<name>`, read-only) |
| `$page`             | Template string     | Page metadata context                            |
| `$site`             | Template string     | Site metadata context                            |
| `$head`             | Page/site root      | `<head>` element declarations                    |
| `$sitemap`          | Page root           | Set `false` to exclude from `sitemap.xml`        |
| `$translationKey`   | Page root           | This page's identity across languages (§13.5)    |
| `ContentCollection` | `$prototype` value  | Collection query                                 |
| `ContentEntry`      | `$prototype` value  | Single entry access                              |

**Reused existing primitives (no new keywords needed):**

| Mechanism             | Existing Primitive                     | Site-Level Use                                   |
| --------------------- | -------------------------------------- | ------------------------------------------------ |
| Layout slot injection | `{ "tagName": "slot" }`                | Marks where page content goes in a layout        |
| Named slot targeting  | `{ "attributes": { "slot": "name" } }` | Pages target specific layout regions             |
| Slot fallback content | Children of `<slot>` element           | Default content when no page content is provided |

## Appendix B: Mapping to Existing Primitives

This spec builds on existing Jx primitives wherever possible:

| New Concept        | Built On                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Layouts            | Standard Jx documents + HTML `<slot>` element (already implemented for custom elements)                                       |
| Named layout slots | Standard `slot` attribute targeting (already implemented)                                                                     |
| Content query      | `$prototype` (same pattern as `Array`, `URL`, etc.)                                                                           |
| Dynamic routes     | `$ref` + compiler-time resolution                                                                                             |
| Site state         | Standard `state` with scope prefix                                                                                            |
| Media breakpoints  | Existing `$media` (already implemented)                                                                                       |
| SEO metadata       | `$head` entries written as elements (`tagName`, with HTML attributes under `attributes`), and the document's `title` property |
| Redirects          | Compiler output (new, but no runtime concept)                                                                                 |
| File-based routing | Convention only (no new language feature)                                                                                     |

## Changelog

- **0.9.52-draft** (2027-01-02) — A precached page brings the scripts and stylesheets it loads, with what those import, so it runs offline after one visit (14.6).
- **0.9.51-draft** (2027-01-01) — §4.3: an unusable $ref data file is a build error naming the route.
- **0.9.50-draft** (2027-01-01) — §3.1: url is read without a trailing slash.
- **0.9.49-draft** (2027-01-01) — §12.2: the preview servers redirect a directory route to its trailing slash and serve <route>.html.
- **0.9.48-draft** (2027-01-01) — §6.4: the repeater example names its array with items.
- **0.9.47-draft** (2027-01-01) — §14.2: a flat page's script module is <name>.app.js, and the not-found page loads its module from the site root.
- **0.9.46-draft** (2027-01-01) — §9.3: a media reference percent-encodes a name holding #, ? or %, and the build, usage count and rename read it.
- **0.9.45-draft** (2027-01-01) — §7.2 is Implemented: the Content home has the grid's View panel, its Table follows the saved view's columns, sort and grouping, and §7.1 names the Content home in place of the Browse canvas.
- **0.9.44-draft** (2027-01-01) — A directory content source naming no format is read file by file, by each file's extension.
- **0.9.43-draft** (2027-01-01) — A folder source with no format that is not a folder fails the load; Studio's grid lists every file the loader reads.
- **0.9.42-draft** (2026-12-30) — §9.2.8 an image in an external store gets its own focal point too.
- **0.9.41-draft** (2026-12-30) — §8.3 the title is written as text, and no text can end a script or style entry early.
- **0.9.40-draft** (2026-12-30) — §9.2.2 an image wrapped in a `<picture>` keeps its styles, class, id and focal point on the `<img>`, inside a component instance too.
- **0.9.39-draft** (2026-12-30) — §8.4.4, §9.2.3, §9.2.8 and §14.3.1 name external stores: their images are optimized, their focal points are not read, and their public address joins the policy.
- **0.9.38-draft** (2026-12-30) — A remote content source that cannot be read fails the build instead of loading as an empty collection.
- **0.9.37-draft** (2026-12-21) — $site holds a project state entry a registry class lowers as its lowered def, never as written (§10.4).
- **0.9.36-draft** (2026-12-17) — §10.4 item 4: in Studio a component receives project state on the canvas, as the page-less site context gives it ($site and each project state entry it does not declare, with no $page); the Data panel does not list those entries yet, so its Site section is planned, not built (studio.md §3.6 is Partial); the build-time rule that a built component receives no project state is unchanged, and the §3.1 state row says components get none at build time.
- **0.9.35-draft** (2026-12-15) — §4.3 Studio's route-parameter picker offers a paged page's numbers and its canvas renders the chosen page's slice with its pagination.
- **0.9.34-draft** (2026-12-15) — The Content home's layout and search are facets of the collection's saved grid record, a Board groups by the saved view's grouping field, a card shows the entry's summary, and a Calendar never dates a dated collection's entry by its modification time.
- **0.9.33-draft** (2026-12-11) — §8.4.4, §9.2.1: with images.optimize on, a local og:image or twitter:image wider than the new images.socialWidth (default 1200), or not a JPEG or PNG, is published as a resized derivative whose absolute URL and size the head states.
- **0.9.32-draft** (2026-12-11) — §4.3 a pager hides a link through a boolean state entry that holds an expression, bound to hidden by $ref, since a template string in a property yields text.
- **0.9.31-draft** (2026-12-10) — §8.4.3: a Markdown twin's links are published as its page's are, onto the base path and, under origin routing, onto each locale's origin; §13.8: the not-found page carries no hreflang alternates.
- **0.9.30-draft** (2026-12-10) — §13.3: a ContentCollection listing is scoped to the route's language before its filter, sort and limit, each type of a combined list on its own, so a localized page lists its own translations and a paginate source counts pages from them alone. The resolve endpoint and the live preview give the class the same route locale, so every host lists what the build lists.
- **0.9.29-draft** (2026-12-10) — §13.8 adds per-locale origins: i18n.routing "origin" with an i18n.origins map, validated by resolveI18n; the build publishes one deployable site root per locale with its own sitemap, robots.txt, canonical links, absolute alternates and $site.url, while jx dev, the live preview and Studio stay on one prefixed origin. §13.1, §13.2, §13.5, §13.6 and §8.4.1 name the mode, and §16 cites the WHATWG URL Standard for what an origin is. The shared pages/404.* is compiled once per locale without its own (§8.4.2 notes the exception), two keys for one locale are refused, a build without clean replaces each root's shared files and regenerates its sitemap, and url is filled from the default's origin only when the roots are built.
- **0.9.28-draft** (2026-12-10) — §4.1: the build follows symlinks in pages/ and public/ (dangling and looping links are skipped); Studio's hosts and the cloud do not.
- **0.9.27-draft** (2026-12-04) — §8.6: Search appearance edits one Schema.org JSON-LD block of the page as a form, with a closed list of types, template strings accepted, and unmodelled properties and blocks kept and listed; structured data that is invalid or lacks a required property is warned about; the description is counted to 160; and document.openSeo is stated to have no assistant tool.
- **0.9.26-draft** (2026-12-04) — §16 cites the Open Graph protocol as a Subset bound to §8.4: the build emits og:url and og:site_name as the protocol defines them.
- **0.9.25-draft** (2026-12-04) — An external $switch case ships as its own module under dist/components, imported by its switch on first activation, with its sheet inlined on every page that can reach it.
- **0.9.24-draft** (2026-12-04) — §6.5: a collection format names a format class provided by an enabled extension, never one declared only in imports.
- **0.9.23-draft** (2026-12-04) — §4.4 routes rank segment by segment, so a more specific dynamic route outranks a less specific one; when two pages generate one URL the route with priority builds it with a warning, and a tie between two pages of one shape fails the build.
- **0.9.22-draft** (2026-12-04) — §4 page routes are checked at build time: a page file whose name would derive a pattern outside the URLPattern forms routes use (a parameter that is not a whole segment, a catch-all before the end, a malformed or repeated parameter name, or a character URLPattern reads as syntax) is a build error naming the file, and a literal route segment matches its percent-encoded spelling.
- **0.9.21-draft** (2026-12-04) — §15.2: jx db push runs section owners' push steps after the connector sync, so the auth extension's Better Auth tables arrive through the CLI.
- **0.9.20-draft** (2026-11-23) — §2: defaults.format chooses the native notation new documents are written in.
- **0.9.19-draft** (2026-11-17) — §5.5: $page describes the page and never its layout, so $page.title is the page's own title as its title element shows it, resolved in the build before a layout reads it, $page.description carries the page's description meta and $page.locale follows the page's own $lang; the live preview gives a dynamic page its concrete URL and named parameters; the $page.$head, $page.frontmatter and $site.$head rows are dropped because nothing reads them.
- **0.9.18-draft** (2026-11-17) — A page's title property is never rendered as its root element's title attribute, with or without a layout, and the build warns once about a head entry key it does not render: a top-level attribute-like key, or a title entry.
- **0.9.17-draft** (2026-11-17) — §5.4: every layout in a nested chain contributes its head entries to the layout level of the head merge, outermost first, a layout's title is never the page title at any depth, and a layout cycle is an error naming the chain.
- **0.9.16-draft** (2026-11-17) — §3.1: a document's #/$defs/Name type reference resolves against project.json's $defs when the document does not define the name, checked by jx validate and offered by Studio's Data panel; defaults.charset defaults to utf-8 in the schema, the build and the live preview; the property table names every core key; §10.2 lists type definitions, and §16 records the JSON Schema divergence and binds the HTML Standard's charset rule to §3.1.
- **0.9.15-draft** (2026-11-17) — §14.3.1: csp.sources appends origins to a derived directive without restating its hashes, creating one from its fallback when absent, and composes with directives; naming a directive in both is a build error.
- **0.9.14-draft** (2026-11-17) — §6.7: a feed with no dated item, an empty collection included, reports the build time (SOURCE_DATE_EPOCH when set) in its Atom updated element instead of the Unix epoch.
- **0.9.13-draft** (2026-11-17) — §13.6: every adapter's worker negotiates the root of a site with more than one locale or with prefix-always, cloudflare-pages included and under the deployment base, and a wildcard is skipped when another range follows it and otherwise answers defaultLocale, which resolved locales now always list first.
- **0.9.12-draft** (2026-11-17) — §8.4.4: the build states og:image:width and og:image:height from the local image file named by og:image (an author-supplied size wins), and the og:image:alt recipe is state-templated head entries.
- **0.9.11-draft** (2026-11-17) — The project, layout, page, templated-metadata and structured-data examples use the head-entry shape the build reads, with HTML attributes under attributes and the page title as the document's title property; a layout is body content that registers its chrome in its elements list, and a title entry in any head list is discarded.
- **0.9.10-draft** (2026-11-15) — content asset references: an entry may name its collection's asset by published address, which is remapped when the file is on disk (parser.md §9.2).
- **0.9.9-draft** (2026-11-15) — 8.7: every page import map carries the prefix keys, and the subpath scan covers compiled component and page modules.
- **0.9.8-draft** (2026-11-15) — §12.4 a page also uses a component when a live component the page loads renders it.
- **0.9.7-draft** (2026-11-15) — 9.2.7 a component's images are decided on its definition, so its module renders the loading attributes and candidate lists its prerender carries.
- **0.9.6-draft** (2026-11-15) — A component module's markup URLs and its stylesheet file's url() references are re-rooted on the deployment base path (14.7).
- **0.9.5-draft** (2026-11-15) — 12.1, 14.2: the build output lists the Custom Elements Manifest a site build writes.
- **0.9.4-draft** (2026-11-14) — §10.7, §14.1 and §14.2 describe the build output that ships: a page inlines the CSS of every light-DOM component it uses after its own styles, a shadow component links its sheet from inside its declarative shadow root and stands outside the page cascade, and _redirects is written whenever redirects has a rule, under every adapter and with none.
- **0.9.3-draft** (2026-11-14) — §14.4 names the underscore-prefixed output GitHub Pages would drop that a page needs, the optimized-image directory, instead of an island directory the build never writes; §12.1 no longer lists islands among the sidecar-collection sites.
- **0.9.2-draft** (2026-11-14) — Image optimization is specified once, in §9.2: variants go through a per-project image cache and only those a build uses reach dist, a variant's name covers its format and quality, only listed raster formats are processed, and Markdown images follow the same src, sizes and srcset rules as nodes.
- **0.9.1-draft** (2026-11-14) — §9.2.1, §12.2: one build can leave images alone without the project saying so (jx build --no-optimize-images, JX_IMAGES_OPTIMIZE, buildSite's optimizeImages).
- **0.9.0-draft** (2026-11-13) — §9.2: the image defaults become avif and jpeg with lossless PNG and WebP, the encoder is the compiler's native core rather than sharp, AVIF sources are served as written, and the §9.2.2 marker no longer lists the four-encode limit as unmet.
- **0.8.14-draft** (2026-11-13) — §7.3: Markdown files open in the Edit view rather than a content mode; §7.6: held entries are kept by jx dev and Studio's canvas.
- **0.8.13-draft** (2026-11-13) — §10.4, §10.6: a project's pure named formulas reach components; the live page shell and the Studio canvas hand them to the runtime.
- **0.8.12-draft** (2026-11-13) — CSP frame-ancestors follows security.frameOptions (DENY is 'none', false omits it) and inline speculation rules are hashed (§14.3.1).
- **0.8.11-draft** (2026-11-13) — §14.6 the service worker never handles /_jx/* and never caches a response marked no-store or private.
- **0.8.10-draft** (2026-11-13) — §10.4: site state reaches a page two ways, as read-only $site entries that never replace the names the site context defines and as the page's own shadowable, writable state, which a built page keeps only where it still reads it; §10.4 and §5.5 no longer describe a nested site state object, and §3.1 no longer offers site state to components.
- **0.8.9-draft** (2026-11-13) — Palette discovery and build compilation are two rules: the palette finds a component anywhere in the project, and a build compiles every component a page, layout or project declares wherever it lives, failing on one it cannot compile.
- **0.8.8-draft** (2026-11-11) — §2.4: starter documents are .jxn.
- **0.8.7-draft** (2026-11-11) — §9.2.8: an <img> takes its file's focal point (IPTC Image Region) as its object-position; §16 binds IPTC Photo Metadata.
- **0.8.6-draft** (2026-11-08) — §2.4: new projects are provisioned with project.jxn, with editor support for KDL highlighting.
- **0.8.5-draft** (2026-11-08) — §2.3: jx convert moves the project file, Studio names the file the project has, a project file that does not parse opens as text in the Code view, and the project file never joins a collaboration session.
- **0.8.4-draft** (2026-11-08) — §2.3's marker says the project.jxn grammar exists and no host reads it yet.
- **0.8.3-draft** (2026-11-08) — Every host reads project.jxn and every writer keeps its comments; a folder holding both project files is refused.
- **0.8.2-draft** (2026-11-07) — §1: page templates and layouts may be Jx Notation.
- **0.8.1-draft** (2026-11-07) — A file named project.json is a project only if its content is a project configuration.
- **0.8.0-draft** (2026-11-06) — §7.6: Jx gives no field a meaning of its own. A content type's hold rules say what keeps an entry out of a production build, jx build leaves held entries out when the type loads, and $now reads the clock in where and when; the draft convention is gone.
- **0.7.8-draft** (2026-11-06) — Reserve a section for provisioning new projects as project.jxn, pending.
- **0.7.7-draft** (2026-11-06) — Reserve a section for the project file, written as project.jxn or project.json, pending.
- **0.7.6-draft** (2026-11-04) — §4.3 a paginate source splits an array in the page's own state into numbered routes, the first at the list's own URL under a catch-all, each built with its slice and its pager values, once per value of an each source when the list belongs to another parameter; §4.5, §5.5 and §8.4.1 say so. §6.4 a ContentCollection queries several content types as one list, reads dotted field paths through arrays, and resolves #/$params and #/state references in a filter value; a field with no value contains nothing, so not contains keeps the entry.
- **0.7.5-draft** (2026-10-29) — The image cache's npm lookup reads npm_config_cache first and gives npm config get cache 3 seconds.
- **0.7.4-draft** (2026-10-29) — Desktop source paths follow the reorganization by process: src/main, src/preload, src/backend, src/webview and src/shared.
- **0.7.3-draft** (2026-10-27) — §15 and §15.4: jx dev stands in for the worker's server-function routes as it does for its mounts.
- **0.7.2-draft** (2026-10-27) — §14.1.1: the worker serves server entries from pages, their layouts, project.json state and components, two modules exporting one name fail the build, the Pages _routes.json include list carries the locale root and the deployment base, and build.deploy joins the table.
- **0.7.1-draft** (2026-10-27) — §14.7: a compiled page or component module carries the deployment base in its server-function URL, set when the module is compiled.
- **0.7.0-draft** (2026-10-27) — §15.4: a server function with no build.adapter fails the build as an active mount does, and no build writes a per-route server handler.
- **0.6.26-draft** (2026-10-21) — The usage engine answers every question from one per-tree-change index of the project's references.
- **0.6.25-draft** (2026-10-21) — §8.6: Search appearance has one button, on the Inspector's Page tab for a page and a collection entry alike, now that Edit draws no Document Header card.
- **0.6.24-draft** (2026-10-21) — §7.4: a CSV record opens in the form-only entry editor, and an image object is the media field with an alt text row.
- **0.6.23-draft** (2026-10-21) — A page's description property (a Markdown page's frontmatter description) is written as its description meta, below a description meta in the page's own $head.
- **0.6.22-draft** (2026-10-21) — §7.4 an array of single values in the entry form is a row per item with Add and Remove (pictures get the media field per row) rather than raw JSON text.
- **0.6.21-draft** (2026-10-21) — §9.4: an upload with no collection context lands in public/media/, and the Media workspace is the fourth upload surface, with Replace as the one overwrite (Implemented).
- **0.6.20-draft** (2026-10-21) — §7.4: a JSON entry file opens the form-only entry editor, and a file-backed collection's record opens its file's grid on that record's row.
- **0.6.19-draft** (2026-10-21) — §7.2, §7.4 and §7.5: the collection browser is the Content home, one collection at a time with its own view, and entry editing is canvas-first, with the form-only editor kept for JSON and file-backed entries.
- **0.6.18-draft** (2026-10-21) — §9.4: an upload with no collection context lands in public/media/, and the Media workspace replaces the Library as the fourth upload surface (Partial).
- **0.6.17-draft** (2026-10-16) — The /assets/ URLs the compiler writes into component and page modules for $src functions are re-rooted on the deployment base path (14.7).
- **0.6.16-draft** (2026-10-07) — The not-found page gets no Markdown twin: none is written and none is advertised (8.4.2, 8.4.3).
- **0.6.15-draft** (2026-10-07) — A page advertises each export sidecar it has with a link rel=alternate of the format's media type (new 8.4.3); only twins that were written, an author's own link wins, none on the not-found page.
- **0.6.14-draft** (2026-10-07) — Canonical link, og:url, sitemap loc and hreflang alternates take the served form of build.trailingSlash (reversing the earlier un-normalized form), the sitemap leaves out noindex pages and the not-found page, and a page at /404 is written to 404.html (new 8.4.2).
- **0.6.13-draft** (2026-10-06) — §4.3 a routed content type needs no param in $paths, and §6.1 names the exclude, where, idField, route, links and alerts options that publish a folder of Markdown as it is.
- **0.6.12-draft** (2026-09-29) — Census against the code: twenty-five unmarked sections gain leading Partial markers (ten for missing or broken behaviour, fifteen for divergent examples or prose), §7.4, §8.5, §8.6 and three §7.2 cells are corrected to Partial, §9.4, §13 and §14 close as Implemented with §13.6's reason corrected, and the implementation roadmap is retired onto its feature sections. §2.2 and §10.3 now say the build compiles only the top level of components/ and drops a page's or layout's $ref elements, and §8.1 says a layout-less page puts its title on the root element.
- **0.6.11-draft** (2026-09-10) — the CSV table-editor backlog item names a grid rather than a Spectrum element that no longer exists.
- **0.6.10-draft** (2026-08-29) — A site deployed under a subpath: url's path is the base every emitted reference resolves against, applied to every output a host reads and answered by the dev server alongside the bare path.
- **0.6.9-draft** (2026-08-29) — A reference inside a format that cannot round-trip is repaired through the rewrite capability rather than reported as a remainder.
- **0.6.8-draft** (2026-08-29) — Media reachable only through a cross-root asset mount has no project-relative name, which is why it has no usage count; addressing it is a host file-API question, not an engine one.
- **0.6.6-draft** (2026-08-29) — A copy map's keys and a directory content source are references the engine reads by name; a copy destination is not, and a rewritten reference keeps its trailing slash.
- **0.6.5-draft** (2026-08-29) — A media usage query asks about the file once; enumerating a file's authored spellings host-side is the engine's job, not a media surface's.
- **0.6.4-draft** (2026-08-27) — Record that collection discovery is recursive, so a subdirectory holds entries as well as co-located media.
- **0.6.3-draft** (2026-08-27) — Reference resolution through the asset lanes is the refactor engine's contract, in both directions: a rooted ref is counted through every lane, rewritten through the lanes a build publishes, and named in the report when it cannot be written.
- **0.6.2-draft** (2026-08-27) — Routing, layout, context and head-merge move to @jxsuite/site; standards evidence follows.
- **0.6.1-draft** (2026-08-27) — media files open in a viewer, which is the reader the usage query was missing (§9.4).
- **0.6.0-draft** (2026-08-26) — §12.4: component CSS inlined and modulepreload hints emitted; §14.3: name the hosts that read _headers, and warn when one will not.
- **0.5.18-draft** (2026-08-26) — Standards evidence follows head-merger to @jxsuite/schema.
- **0.5.17-draft** (2026-08-25) — §9.3: an editor whose host does not serve the site URL space MUST resolve references to the project files they name; §9.4: a parent-realm preview resolves in the same space, and an authored reference is not a file path.
- **0.5.16-draft** (2026-08-19) — §13.5: a translation key may name its route's parameters, so a collection's URLs can be localized; §13.3: a ContentEntry lookup is scoped to the route's language and a locale directory is matched case-insensitively; §6.7: a localized collection publishes one feed per language.
- **0.5.15-draft** (2026-08-18) — §13.5: a document declares its identity across languages with $translationKey, so a localized slug is a translation; two routes claiming one language are reported, as an error when declared.
- **0.5.14-draft** (2026-08-18) — §13.5 exposes the translation set to the page as $page.alternates, with each locale's autonym; §13.7 defaults a helper's locale to the page's own; §13.6 reports a prefix-always root no static deployment can answer.
- **0.5.13-draft** (2026-08-18) — §8.7: the subpath entry is bundled rather than externalised, and the shared core is reached through an emitted stub — a self-referential asset broke every page using a directive.
- **0.5.12-draft** (2026-08-18) — §8.7: subpaths resolve through a prefix key and an npm $elements set bundles as one self-contained module.
- **0.5.11-draft** (2026-08-18) — §8.7: bare specifiers resolve on page and layout too, npm-only pages get an import map, and the package-subpath gap is recorded.
- **0.5.10-draft** (2026-08-18) — §13: correct a status marker that contradicted §13.3 and §13.6 — {locale} expansion and Accept-Language negotiation both ship.
- **0.5.9-draft** (2026-08-16) — §13.7 blessed Intl helpers — one shared list, five new helpers, and a fixed en-US/UTC default so a build's output is a function of its input. Closes gap:locale-formatting.
- **0.5.8-draft** (2026-08-16) — §13.3 {locale} sources expand and scope route expansion; §13.6 Accept-Language negotiation in the generated worker; prefix-always is checked; gap:locale-lookup closed.
- **0.5.7-draft** (2026-08-16) — §8.4.1 a generated route's lastmod comes from the entry it was generated from; gap:sitemap-fields closed.
- **0.5.6-draft** (2026-08-16) — §8.3 link relations are checked against the IANA registry, warning once per build; gap:link-relation-validation closed.
- **0.5.5-draft** (2026-08-16) — §16: the RFC 9110 row states the five statuses B1 shipped instead of the two that predated it.
- **0.5.4-draft** (2026-08-16) — Optional service worker with a tombstone contract: off by default, network-first HTML, precache validated against the build's own output (§14.6).
- **0.5.3-draft** (2026-08-16) — Cascade layer 6 describes the scoping that exists — there is no shadow DOM.
- **0.5.2-draft** (2026-08-15) — Generate manifest.webmanifest and .well-known/security.txt (§14.5).
- **0.5.1-draft** (2026-08-15) — hreflang alternates in <head> and sitemap xhtml:link for translated pages (§13, §13.5).
- **0.5.0-draft** (2026-08-15) — i18n: BCP 47 validation and canonicalization, route prefixes resolve to locales, per-page lang and script-derived dir, $page.locale (§13, §13.2, §13.4).
- **0.4.1-draft** (2026-08-15) — Emit a Content-Security-Policy derived from the built pages: strict script-src from constant inline-script hashes, style-src divergence recorded (§14.3.1).
- **0.4.0-draft** (2026-08-15) — Responsive images: <picture> per format, one owner for loading attributes, fetchpriority honoured, lazyLoad independent of optimize (§9.2, §9.2.7).
- **0.3.3-draft** (2026-08-15) — $head bare specifiers copy into /assets/ and $elements bundle there; an unresolvable one is a build error (§8.7).
- **0.3.2-draft** (2026-08-15) — §8.4.1 <lastmod> is a full RFC 3339 timestamp; the per-template lastmod wart is named rather than implied.
- **0.3.1-draft** (2026-08-15) — Add §6.7 syndication feeds: Atom and JSON Feed via @jxsuite/feed, RFC 5005 archives, RSS declined.
- **0.3.0-draft** (2026-08-15) — §8.3 link identity includes hreflang/type/media/sizes; §8.5 JSON-LD objects serialize; §8.4 lang and dir come from the page.
- **0.2.1-draft** (2026-08-15) — Add §14.3 response headers and §14.4 .nojekyll; §14's header gap is closed and vercel.json is declined.
- **0.2.0-draft** (2026-08-15) — §11.3 separates redirects from rewrites: an RFC 9110 status enum, a per-status HTML-fallback policy, and no file for a rewrite.
- **0.1.45-draft** (2026-08-15) — Add §16 Standards Alignment; §8.5 marked Pending — the JSON-LD object form is unimplemented — and §14 Partial: no _headers or .nojekyll is emitted.
- **0.1.44-draft** (2026-08-12) — Header status corrected from Pending to Partial — all seven marked sections were Implemented while the header claimed nothing was; §9.4's marker and its own Still-planned list contradicted each other (metadata and the delete warning ship; browsable usage does not); §12.3 and §13 marked Pending, having no dependency graph and no reader of the i18n config respectively.
- **0.1.43-draft** (2026-08-11) — Studio SEO previews move from a Document Header disclosure into the Search appearance modal (document.openSeo), reachable from the card, the Page panel and the palette; fields grouped by the preview each feeds.
- **0.1.42-draft** (2026-08-06) — §7.2 the Library and its window contract, §7.5 the CRUD table corrected — rename, delete and CSV editing already shipped and were listed Pending, §7.6 the draft pill, §8.6 merged-$head previews with no score, §9.4 usage keyed on the authored ref, §11.4 redirects as a GridSource with chain, loop and shadow validation.
- **0.1.41-draft** (2026-08-05) — §3.2 names the consequence of the cascade — every property reaches every route, which is why Studio states the blast radius and edits the file under undo.
- **0.1.40-draft** (2026-07-30) — A page uses a component when its tag appears in the prerendered HTML or in one of the page's island modules (§12.4).
- **0.1.39-draft** (2026-07-28) — §9.3: editors that open a collection entry standalone must apply the mount rewrite to their render representation only, with the browser-side existence-check divergence stated.
- **0.1.38-draft** (2026-07-28) — Media browser (§9.4) is Partial: upload ships on four Studio surfaces with content-collection destinations and collision-safe naming; metadata and usage tracking still pending.
- **0.1.37-draft** (2026-07-24) — Document the application tier and correct the static-only framing: §1 vision, §1.1 principles 1/3/5, §1.2 coverage, §14.1/§14.2 adapter output (worker generation is gated on build.adapter alone), and new §15 Application Tier covering server functions, auth, and data mounts.
- **0.1.36-draft** (2026-07-23) — Note the mounted-asset copy step in the build pipeline (§12.1).
- **0.1.35-draft** (2026-07-23) — Content entries address media relative to themselves; collections publish their directory at /content/<type> (§9.3).
- **0.1.34-draft** (2026-07-22) — Proper spec versioning (`05c12d47`).
- **0.1.33-draft** (2026-07-22) — Machine-readable spec status vocabulary + generated status page (`dd415a70`).
- **0.1.32-draft** (2026-07-17) — Forced color-scheme contract — dual emission, color-scheme triplet, pre-paint script (`3f7a0469`).
- **0.1.31-draft** (2026-07-17) — Bundle the site worker self-contained per adapter (`da0e3d3b`).
- **0.1.30-draft** (2026-07-17) — Sidecar bundling, extension emit capability, heading anchors (`a3603333`).
- **0.1.29-draft** (2026-07-17) — Image pruning for persistent site build cache + github ci cache (`5c995a8a`).
- **0.1.28-draft** (2026-07-17) — Align spec.md, site-architecture, desktop, server, extensions with reality (`22b8777f`).
- **0.1.27-draft** (2026-06-25) — Sitemap generation (`b1783686`).
- **0.1.26-draft** (2026-06-10) — Update site architecture to reflect new changes (`93e9b23a`).
- **0.1.25-draft** (2026-06-10) — Use cloudflare cgi for image optimization (`e9fabe63`).
- **0.1.24-draft** (2026-06-10) — Consolidate markdown and csv handling to the parser package (`66ea8c35`).
- **0.1.23-draft** (2026-06-03) — Use `.cache` isntead of `.jx-cache` to support cloudflare build cache (`1dd47fcf`).
- **0.1.22-draft** (2026-06-01) — Remove old glob-based content type references (`8c3d373f`).
- **0.1.21-draft** (2026-05-28) — Separate directory + format for content type defs (`bf2e28bf`).
- **0.1.20-draft** (2026-05-25) — Element annotations (title/description) (`a189b13e`).
- **0.1.19-draft** (2026-05-25) — Allow nested global styles (`090c8666`).
- **0.1.18-draft** (2026-05-20) — Run formatter (`bfb5b932`).
- **0.1.17-draft** (2026-05-19) — Reflect new content type transition (`120a4a15`).
- **0.1.16-draft** (2026-05-18) — Always emit worker.js for cloudflare (`5a69fd32`).
- **0.1.15-draft** (2026-05-18) — Remove unused 'rendered' property from JSON and CSV entries (`9b2684c5`).
- **0.1.14-draft** (2026-05-15) — Image optimization specs (`a87bba27`).
- **0.1.13-draft** (2026-05-15) — Provider-sepcific Site-Wide Bundling (`aa27e139`).
- **0.1.12-draft** (2026-05-04) — Longhand/shorthand property input sync (`5177dc3b`).
- **0.1.11-draft** (2026-04-29) — Update site architecture progress (`3ddcec61`).
- **0.1.10-draft** (2026-04-29) — Project browser (`91488879`).
- **0.1.9-draft** (2026-04-23) — Site build (`85306923`).
- **0.1.8-draft** (2026-04-23) — Compiler cli + published site (`5dcda4b8`).
- **0.1.7-draft** (2026-04-22) — Consolidate project config schema and rename as such (`de9d0638`).
- **0.1.6-draft** (2026-04-20) — Better project-level scoping (`4e5bf2c2`).
- **0.1.5-draft** (2026-04-16) — Landing site + working exports + release-it + linting (`b3861f9e`).
- **0.1.4-draft** (2026-04-15) — Rebrand to Jx / Jx Platform (`55a35cfd`).
- **0.1.3-draft** (2026-04-15) — Importmap support (`31de74d7`).
- **0.1.2-draft** (2026-04-10) — WinterTC server-side conventions (`c596f3fc`).
- **0.1.1-draft** (2026-04-10) — Site architecture update (`523923ff`).
- **0.1.0-draft** (2026-04-10) — Enhanced font picker (`d09a0067`).
