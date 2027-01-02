---
title: "SEO and metadata"
description: "Declare page metadata with $head, template it from state, and let the build merge heads and emit sitemap.xml and robots.txt."
spec:
  - site-architecture.md#8
code:
  - packages/site/src/head-merger.ts
  - packages/compiler/src/site/link-relations.ts
  - packages/compiler/src/site/social-image.ts
  - packages/compiler/src/site/site-build.ts
  - packages/schema/src/asset-paths.ts
---

# SEO and metadata

Every page's `<head>` is assembled declaratively at build time, with no imperative code. Metadata comes from three places (the project file, the layout, the page), template strings pull values from state, and the build adds a sitemap and `robots.txt` on top.

## Page-level `$head`

A page declares metadata as an array of head elements under `$head`, and its title as a top-level `title` property:

```json
{
  "title": "My Blog Post — My Site",
  "$head": [
    {
      "tagName": "meta",
      "attributes": {
        "name": "description",
        "content": "A great blog post about things"
      }
    }
  ]
}
```

Each entry is `{ "tagName": ..., "attributes": ... }`, and any head element works: `meta`, `link`, `script`, `style`. Use the `title` property rather than a `<title>` entry; the merge always writes the computed title last, so a literal `<title>` in `$head` is overridden. The `title` property is the page title and nothing else. It never becomes a `title` attribute on the page's root element, with or without a layout, and neither does a layout's own `title`, so neither adds a tooltip; write one under `attributes` if you want it. An entry's HTML attributes must sit under `attributes` too. A key at the top level, such as `"name": "description"`, is not rendered, and the build prints one warning for it however many pages carry it.

A page can state its description the same way, as a top-level `description` property; in a Markdown page that is the `description:` frontmatter key beside `title:`. The build writes it as the page's `<meta name="description">`, which beats a description from the site or the layout. A description `meta` in the page's own `$head` still wins over the property.

## Templated metadata

`title` and `$head` attribute values support template strings, evaluated against the page's resolved state. Content-driven pages take their metadata straight from the content entry, with no duplication. This is the docs page template on jxsuite.com:

```json
{
  "$paths": { "contentType": "docs", "param": "slug", "field": "id" },
  "title": "${state.page.data.title} — Jx Suite",
  "$head": [
    {
      "tagName": "meta",
      "attributes": {
        "name": "description",
        "content": "${state.page.data.description}"
      }
    }
  ]
}
```

The injected site and page context is available too: `${state.$site.name}`, `${state.$site.url}`, `${state.$page.url}`, and route params via `${state.$page.params.slug}`.

A layout's `$head` can read the page's own `${state.$page.title}` and `${state.$page.description}`, already resolved, so one `og:title` and `og:description` entry in the layout serves every page:

```json
{
  "$head": [
    {
      "tagName": "meta",
      "attributes": { "property": "og:title", "content": "${state.$page.title}" }
    },
    {
      "tagName": "meta",
      "attributes": { "name": "twitter:title", "content": "${state.$page.title}" }
    },
    {
      "tagName": "meta",
      "attributes": { "property": "og:description", "content": "${state.$page.description ?? ''}" }
    }
  ]
}
```

`$page.title` is the text the page's `<title>` shows, whether the page writes a plain `title` or a template such as the docs page above, and it is the page's own even when the layout declares a `title` of its own. `$page.description` is absent on a page with no description, so give the template a fallback as shown. **Open in Browser** composes a page without building the site, so a templated title or description reads as written there.

## Merge order

The build assembles each page's `<head>` from four layers, later entries winning:

1. **Built-in defaults**: `<meta charset>` (`utf-8` unless `defaults.charset` says otherwise) and a standard viewport tag
2. **Site**: `$head` in the project file (favicon, fonts, global meta)
3. **Layout**: the layout document's `$head`, and when layouts nest, each one's, outermost first
4. **Page**: the page's `$head`

Duplicates are detected by element identity, so a page-level entry replaces the site-level one rather than appearing twice:

| Element                     | Deduplication key                                  |
| --------------------------- | -------------------------------------------------- |
| `<title>`, `<meta charset>` | singleton                                          |
| `<meta name="...">`         | `name`                                             |
| `<meta property="...">`     | `property` (Open Graph)                            |
| `<link rel="...">`          | `rel` + `href` + `hreflang`/`type`/`media`/`sizes` |
| `<script src="...">`        | `src`                                              |

Links carry that fourth part because `rel` and `href` alone are not enough to tell two links apart: an RSS and an Atom feed are both `rel="alternate"` at different `type`s, and two favicon sizes share everything but `sizes`.

### A misspelled `rel` gets a warning

A `<link>` with a typo'd relation is a special kind of frustrating: it's still valid HTML, it still renders, and it does nothing.

```text
<link rel="stylshet"> — "stylshet" is not an IANA link relation, and a relation nobody
recognizes does nothing. Check the spelling, or use an absolute URI if it is an extension
relation (RFC 8288 §2.1.2).
```

You get one warning per distinct value, however many pages carry it, because the ones that matter live in the site or layout `$head`, so they're on every page.

It's a warning and never an error, and three things never trigger it: any relation in the [IANA registry](https://www.iana.org/assignments/link-relations/), the legacy `shortcut` in `rel="shortcut icon"`, and any absolute URI, which is how RFC 8288 says to write a relation the registry doesn't carry:

```json
{
  "tagName": "link",
  "attributes": { "rel": "https://example.com/rel/pricing", "href": "/pricing/" }
}
```

Two tags are added automatically: `<link rel="canonical">` (built from `url` in the project file plus the route as your host serves it, when `url` is set) and the `<html lang>` attribute. Both lose to one you write yourself. The route takes the form `build.trailingSlash` gives it, `/about/` by default and `/about` with `"never"`, so the canonical link, `og:url`, the sitemap and the `hreflang` links all name the URL that answers with the page. If your `url` includes a folder, as in `https://example.com/docs/`, the folder is kept: the canonical for `/about` is `https://example.com/docs/about/`, not `https://example.com/about/`. The [404 page](/docs/framework/site/deployment#the-404-page) gets no canonical link. A page that has a Markdown copy also gets a `<link rel="alternate" type="text/markdown">` pointing at it (see [machine-readable docs](/docs/framework/agents/machine-readable#a-markdown-copy-of-every-page)). See [serving from a subfolder](/docs/framework/site/deployment#serving-from-a-subfolder).

`lang` comes from the page's `$lang` if it has one, otherwise `defaults.lang`, otherwise `"en"`. A page can also set `$dir` (or the site `defaults.dir`) for right-to-left content:

```json
{
  "$lang": "ar-EG",
  "$dir": "rtl"
}
```

`dir` is omitted entirely when neither is set. Nothing is guessed. On a site with [locales](/docs/framework/site/i18n) configured, both are derived from the route's language, and translated pages also gain `rel="alternate"` links pointing at each other.

## Social image size and alt text

A link preview is drawn before the image arrives, so `og:image:width` and `og:image:height` let a chat app or a feed reserve the card's box up front. You do not have to write them. When a page's `og:image` is a file the build can open, the build reads the image and adds both tags right after it:

```html
<meta content="https://example.com/og/default.png" property="og:image" />
<meta content="1200" property="og:image:width" />
<meta content="630" property="og:image:height" />
```

When your project sets `url`, the build writes a site-absolute image such as `/og/default.png` as the full address (`https://example.com/og/default.png`) in `og:image` and `twitter:image`, because a link preview reads the tag away from your page.

The image counts when its content is a site-absolute path such as `/og/default.png`, or an absolute URL that starts with your project's `url`, and the file sits in `public/` or an [asset mount](/docs/extending/extensions/capabilities). A remote image, a `data:` URI, a missing file and a format whose header cannot be read (an SVG, say) get no size, because a wrong size is worse than none. PNG, JPEG, WebP, TIFF, BMP and GIF are read. If your head already has `og:image:width` or `og:image:height`, at any level, the build leaves it exactly as you wrote it, unless it resizes the image (below).

### Large social images are resized

A photo straight from a camera is bigger than some link previews will download, which can leave a shared link with no picture. So when [image optimization](/docs/framework/site/images) is on, a local `og:image` or `twitter:image` that is wider than 1200 pixels, or isn't a JPEG or PNG, is published as a resized copy. The build points the tag at the copy's full URL and states the copy's size, replacing any size you wrote for the original. The copy is a JPEG, or a PNG if the picture has transparency.

Change the cap with `images.socialWidth`, or set it to `0` to publish social images exactly as you wrote them:

```json
{ "images": { "socialWidth": 1920 } }
```

Remote images, GIFs, SVGs and AVIF files are left as they are. With the [Cloudflare image service](/docs/framework/site/images#the-cloudflare-service) the tag points at a Cloudflare transform URL, which also converts AVIF.

The alt text is yours to write, since it describes the picture and only you know what it shows. A layout that gives every page a default card, and lets a page replace it, templates both from state:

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

A page that sets its own `ogImage` and `ogImageAlt` in state changes the image, the alt text and, because the build reads the new file, the size.

## Package files in `$head`

A `$head` entry can point at a file inside an installed package by its bare specifier instead of a URL:

```json
{
  "$head": [
    {
      "tagName": "link",
      "attributes": {
        "rel": "stylesheet",
        "href": "@shoelace-style/shoelace/dist/themes/light.css"
      }
    }
  ]
}
```

The build resolves the specifier against your project root and copies the file into `/assets/`, rewriting the tag to point there. The name is derived from the specifier, so it is the same on every build:

```html
<link rel="stylesheet" href="/assets/shoelace-style-shoelace-dist-themes-light.css" />
```

`$elements` entries are handled the same way except that they are bundled instead of copied, because a component package imports its own dependencies and those imports have to be resolved before the browser sees them.

:::doc-note
If the package is not installed, the build fails and names the specifier. It does not emit a link and hope: a dead stylesheet URL looks identical to a working one until the site is deployed.
:::

## Structured data

A `<script type="application/ld+json">` entry takes an **object** as its `textContent`, and the build serializes it, so you do not write JSON inside a string:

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
        "author": { "@type": "Person", "name": "${$site.name}" }
      }
    }
  ]
}
```

Template strings resolve inside the object, at any depth, so the block can reference the page it describes. Jx emits the JSON-LD as written and does not process it: no context expansion, no validation against schema.org.

In Studio, the **Structured data** group of Search appearance writes this entry for you; see [Frontmatter and page metadata](/docs/studio/editing/frontmatter#structured-data).

## Sitemap

When `url` is set in the project file, the build emits `dist/sitemap.xml` from the route table, one `<url>` per compiled page, with:

- `<loc>`: absolute, built from `url` + the route as `build.trailingSlash` serves it, identical to the page's canonical URL, folder included
- `<lastmod>`: a full timestamp (`2025-03-04T16:00:00Z`), taken from the page source file, or from the content entry or table row when the page was generated from one

Dynamic routes appear as their expanded concrete URLs, each dated by **its own content entry, or its own table row's `updated_at`,** rather than by the `[slug]` template. That matters more than it sounds: you edit a template far more often than the posts under it, and dating by the template made every post in an archive announce itself as changed each time, the opposite of what `<lastmod>` is for. A route with no entry behind it (an authored page, or a `$paths` listing plain values), or whose entry came from a remote source, is still dated by its own file. A [paged listing](/docs/framework/site/routing#paging-a-list) is dated by the newest of its template and every entry in the list, since one new post can move every page.

Redirect sources are not pages and never appear.

Two kinds of page are left out without any setting. One is a page whose `<head>` asks crawlers for `noindex`, a `<meta name="robots">` whose content includes `noindex` or `none`, whether it comes from your layout, your state or `$head`: a sitemap that lists a page the page itself disowns gives a crawler two answers to one question. The other is the [404 page](/docs/framework/site/deployment#the-404-page). Both are still built and served.

To opt a single page out (a thank-you page, say), set `"$sitemap": false` at the page root. A [held content entry](/docs/framework/site/content-collections#holding-entries-back) has no page to opt out, because the build leaves it out entirely. To disable the sitemap entirely, set `"build": { "sitemap": false }`. Without `url` the sitemap is skipped with a build warning, because absolute `<loc>` values can't be built.

## robots.txt

After `public/` is copied into `dist/`, the build appends a `Sitemap: <url>/sitemap.xml` line to `dist/robots.txt`. If you shipped no `robots.txt`, a permissive default is created (`User-agent: *` / `Allow: /`); if yours already has a `Sitemap:` line, it is left untouched.

## Related

- [the project file](/docs/framework/site/project-json): site-level `$head`, `url`, and `defaults`
- [Layouts](/docs/framework/site/layouts): where layout-level head entries come from
- [Content collections](/docs/framework/site/content-collections): the entry data that feeds templated metadata
