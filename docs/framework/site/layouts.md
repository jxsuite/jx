---
title: "Layouts"
description: "Shared page shells in Jx sites: $layout, slot injection, named slots, layout nesting, and how layout and page state merge."
spec:
  - site-architecture.md#5
code:
  - packages/site/src/layout.ts
  - packages/site/src/context.ts
  - packages/compiler/src/site/layout-resolver.ts
---

# Layouts

> **Studio writes this format for you.** Layouts appear alongside pages and components in [Pages, layouts, components](/docs/studio/projects/pages-layouts-components), and you edit them on the same canvas.

A layout is an ordinary Jx document that provides the shell shared across pages, such as navigation, a footer and wrappers, with HTML `<slot>` elements marking where page content is injected. It is the same slot mechanism [components](/docs/framework/concepts/components) use, run at compile time instead of DOM time.

## Layout documents

A minimal layout registers its chrome components via `$elements` (paths relative to the layout file) and places one default `<slot>`:

```json
{
  "$elements": [{ "$ref": "../components/site-header.json" }],
  "tagName": "div",
  "children": [
    { "tagName": "site-header" },
    { "tagName": "main", "children": [{ "tagName": "slot" }] }
  ]
}
```

A layout is body content. The compiler writes the full HTML document around it, with `<html lang>`, the merged `<head>` and `<body>`, so a layout's root is an ordinary element such as a `div`, never `html`, `head` or `body`. jxsuite.com's docs layout is a flex `<div>` with a sidebar. Head material a layout needs, such as a shared stylesheet, goes in its own `$head`.

## Declaring a layout

Pages opt in with a top-level `$layout`, resolved from the **project root** (not the page's folder):

```json
{
  "$layout": "./layouts/base.json",
  "children": [{ "tagName": "h1", "textContent": "About us" }]
}
```

- If a page omits `$layout`, the site default from the project file `defaults.layout` applies.
- `"$layout": false` renders the page with no layout at all, which suits standalone landing pages and embeds.

The page's `children` are distributed into the layout's `<slot>` positions when the page compiles. The layout's root element is the page's root: the page's `state`, `style` and `attributes` extend it, and a `tagName` at the top of the page is not used.

## Named slots

Layouts can define several regions by naming their slots:

```json
{
  "tagName": "div",
  "children": [
    {
      "tagName": "aside",
      "children": [{ "tagName": "slot", "attributes": { "name": "sidebar" } }]
    },
    { "tagName": "main", "children": [{ "tagName": "slot" }] }
  ]
}
```

Pages target a named slot with the standard `slot` attribute; children without one go to the default slot:

```json
{
  "$layout": "./layouts/docs.json",
  "children": [
    {
      "tagName": "nav",
      "attributes": { "slot": "sidebar" },
      "children": [{ "tagName": "a", "href": "/docs/intro", "textContent": "Intro" }]
    },
    { "tagName": "article", "children": [{ "tagName": "h1", "textContent": "Documentation" }] }
  ]
}
```

Per the HTML spec, a `<slot>`'s own children are fallback content, and they render only when the page supplies nothing for that slot.

## Nesting

A layout may declare its own `$layout`, composing shells:

```json
{
  "$layout": "./layouts/base.json",
  "children": [
    {
      "tagName": "aside",
      "children": [{ "tagName": "slot", "attributes": { "name": "sidebar" } }]
    },
    { "tagName": "article", "children": [{ "tagName": "slot" }] }
  ]
}
```

Saved as `layouts/blog-post.json`, this wraps blog pages in blog chrome while inheriting the site shell from `base.json`. Inner layouts resolve first, so the page's content threads through every level. Each layout's `$head` joins the layout layer of the merged `<head>`, outermost first, so `blog-post.json` can add a stylesheet to what `base.json` declares. A `title` on a layout never becomes the page's `<title>`, at any level: that is the page's own `title`, or the site's `name`. A layout that wraps itself, directly or through another layout, is a build error naming the chain.

## What merges

Compiling a page against its layout produces one document:

- **Children**: page children are distributed into the layout's slots.
- **State**: the layout's `state` is kept and the page's is merged over it; **the page wins** on any shared key. Project `state` fills in any key neither declares. Layouts can carry state of their own; jxsuite.com's docs layout loads the sidebar nav with a `ContentEntry`. In a built site, a layout's `timing: "server"` entries are served like a page's, with a relative `$src` resolved from the layout's own file (see [Timing](/docs/framework/concepts/timing)).
- **`$media`, `style`, `attributes`**: merged the same way, page over layout.
- **Module scripts**: not merged. A layout's [module script](/docs/framework/concepts/functions#a-module-inside-the-document) and a page's stay two modules, in a build and in Live Preview, so each can export a function of the same name, and a `#client` entry calls the script of the file it is written in.
- **`$elements`**: in a build, every level counts. The page's, each layout's and the project's entries are all registered, and each `$ref` is relative to the file that declares it.
- **`$head`**: merged site, then each layout from the outermost in, then page, a later entry replacing an earlier one with the same identity; see [SEO and metadata](/docs/framework/site/seo). The page's `<title>` comes from its `title` property, not from a `$head` entry.

Layouts also receive the injected contexts: `$page` (`title`, `description`, `url`, `params`, `locale`, `dir`, `alternates`) and `$site` (`name`, `url`, `locales`, `defaultLocale`, plus site state; see [the project file](/docs/framework/site/project-json)). `$page` always describes the page, not the layout: `${state.$page.title}` is the page's own title, the text its `<title>` shows, even when the layout declares a `title` of its own, and `$page.locale` follows the page's `$lang`, not the layout's. Write `state.$page` in a layout: the bare `$page` works only where the build evaluates the template, and **Open in Browser** renders in the reader's browser.

## Related

- [Routing](/docs/framework/site/routing): which pages exist and how they resolve
- [Components](/docs/framework/concepts/components): the runtime slot mechanism layouts reuse
- [SEO and metadata](/docs/framework/site/seo): the `$head` merge in detail
