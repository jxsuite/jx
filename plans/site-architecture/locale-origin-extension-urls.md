---
status: stub
disposition: implement
claims:
  - site-architecture.md#13
  - site-architecture.md#13.8
size: M
---

# An extension's own output names its URLs on the locale's origin under `origin` routing

## Context

`specs/site-architecture.md` §13.8's marker:

> **Status: Partial.** `resolveI18n` validates the block for the build and Studio alike, and the build publishes one deployable root per locale with its own sitemap, `robots.txt`, alternates, canonical links and `$site.url`; `jx dev`, the live preview, Studio's canvas and both build previews (the server's and the desktop app's) stay on one prefixed origin. Studio's Locales section edits `i18n.origins` (`studio.md` §20.5). Not built: the URLs inside an extension's own output (a feed's links, a search index's results, an entry's `_meta.url` held in a hydrated island's state) are written in the route table's prefixed form and are not published onto origins, as only a page's finished HTML is; **no deploy path publishes the roots** — Studio's Cloudflare publish uploads `dist/` as one site, and `jx preview` serves `dist/` itself, both of which under this mode hold only the roots, so each root is deployed by hand or by a pipeline that names it; `custom-elements.json` keeps the pre-split `dist/components/…` paths; every locale's mounted content assets are copied into every root rather than only its own; and Studio does not say, when the mode is chosen, which pages sit outside the locale tree and will fail the build.

§13's parent marker is Partial for these gaps alone.

What ships: `publishedRoute` and `publishedUrl` in `packages/schema/src/locale.ts` map a route-table URL (`/es/about/`) onto its locale's origin, and `packages/compiler/src/site/site-build.ts` runs them over each page's finished HTML through `rewriteHtmlUrls` (`base-path.ts`). `splitLocaleRoots` (`packages/compiler/src/site/locale-roots.ts`) copies shared output into each `dist/<tag>/` root.

What is missing:

- **Extension output URLs.** `extensions/feed/src/feed.ts` builds item links from `localeUrlPrefix` and the project `url`, so a Spanish feed links at `https://example.com/es/…`; `extensions/search/src/search-index.ts` indexes prefixed URLs; and `_meta.url` stamped by `extensions/parser/src/content-loader.ts` reaches a hydrated island's state unpublished. Each should resolve through `publishedUrl` (or the build should publish emitted files per root).
- **Deploying the roots.** Studio's Cloudflare publish flow uploads `dist/` as one site, and `jx preview` serves `dist/` itself; under `origin` routing `dist/` holds only the roots, so neither works. Each needs to name a root (or loop over them, one deployment per origin).
- **Studio does not warn about pages outside the locale tree** when the mode is chosen: a `prefix-except-default` site's default pages in `pages/` become build errors with nothing in the Locales section saying so. It needs the page list (`unpublishedRoutes` over the project's routes) or an offer to move them into `pages/<default>/`.
- `custom-elements.json` keeps `dist/components/…` module paths after the split.
- Mounted content assets of every locale are copied into every root rather than only that locale's.
