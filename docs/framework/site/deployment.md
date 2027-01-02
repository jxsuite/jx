---
title: "Build output and adapters"
description: "What bunx jx build writes to dist/, how trailingSlash shapes URLs, and the deployment adapters for static hosts, Cloudflare, Node, and Bun."
spec:
  - site-architecture.md#14
  - site-architecture.md#14.7
  - site-architecture.md#13.8
code:
  - packages/compiler/src/site/site-build.ts
  - packages/compiler/src/site/server-entries.ts
  - packages/compiler/src/site/headers-emitter.ts
  - packages/compiler/src/site/csp.ts
  - packages/compiler/src/site/well-known.ts
  - packages/compiler/src/site/service-worker.ts
  - packages/compiler/src/site/page-dependencies.ts
  - packages/compiler/src/site/base-path.ts
  - packages/compiler/src/site/locale-roots.ts
  - packages/compiler/src/cli.ts
---

# Build output and adapters

`bunx jx build` turns a project into an ordinary folder of web files. The output is standard static HTML, CSS, and JS, deployable anywhere, and an optional adapter adds the platform-specific pieces for hosts that run a server.

Run it from the project root (or pass the root as an argument). A build of more than 100 pages says how many there are and how far it has got, every 100 pages. `--verbose` prints per-route progress; `--no-clean` skips wiping the output directory first. The other CLI commands are covered in [the jx CLI](/docs/framework/build/cli).

## The dist/ contract

Everything lands in one directory:

```text
dist/
├── index.html                # One HTML file per route
├── about/index.html
├── blog/hello-world/index.html
├── 404.html                  # The not-found page, when pages/404.* exists
├── about/index.md            # A Markdown copy of each page, linked from its <head>
├── components/               # Compiled component JS + CSS sidecars
├── custom-elements.json      # When the site has components
├── images/_optimized/        # Responsive image variants
├── sitemap.xml               # When url is set in the project file
├── robots.txt                # From public/, with a Sitemap: line appended
├── _redirects                # From the redirects map
├── _headers                  # Response headers (below)
├── .nojekyll                 # So GitHub Pages doesn't eat the _-prefixed files above
├── favicon.svg               # public/ is copied in verbatim
└── worker.js                 # Only with a server adapter (see below)
```

With `"routing": "origin"` in the project's `i18n` block, the tree above is written once per language instead, as `dist/en/`, `dist/es/` and so on: each a complete site for that language's origin, with its own pages, sitemap and `robots.txt` and a copy of everything shared. See [one origin per language](/docs/framework/site/i18n#one-origin-per-language).

Pages only load JavaScript for components that actually need it, so a fully static component ships as pre-rendered HTML and CSS with no script. Files from `public/` are copied verbatim, and the `copy` map in the project file can place additional files at chosen output paths.

## Response headers

The build writes `dist/_headers` because cacheability is something only the build can decide. It chose the filenames, so it is the only party that knows which of them contain a content hash:

```text
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  X-Frame-Options: SAMEORIGIN
  Cache-Control: public, max-age=0, must-revalidate

/images/_optimized/*
  Cache-Control: public, max-age=31536000, immutable
```

Only the optimized images are cached forever, because their filenames embed a hash of the source and of the format and quality it was encoded at, so a changed image or a changed quality is a changed URL. **Your component JS and CSS are not**, deliberately: `components/site-header.js` keeps the same URL when you edit the component, so caching it forever would serve stale code to everyone who visited before the edit.

**Cloudflare Pages, Cloudflare Workers and Netlify** read this file. The `node` and `bun` adapters serve no static assets, so there it is a description of what the reverse proxy in front of them should send, and the build says so when you use one.

:::doc-warning
`_headers` is a Cloudflare/Netlify convention, not a web standard. **GitHub Pages and most other plain static hosts ignore it entirely** and serve their own `Cache-Control`. On GitHub Pages that is ten minutes, applied to everything including the optimized images this file marks immutable for a year. The security headers are not sent either.

The build cannot see where your `dist/` is going, so it warns when it can: with no adapter and a `public/CNAME` (GitHub Pages' custom-domain marker), it tells you the file will be ignored. If you need these headers applied, deploy behind a host that reads them.
:::

To add your own rules, or turn parts off:

```json
{
  "build": {
    "headers": {
      "security": { "hsts": { "maxAge": 31536000, "includeSubDomains": true } },
      "rules": { "/downloads/*": { "X-Robots-Tag": "none" } }
    }
  }
}
```

Your own `public/_headers` still works: it is appended below the generated block, verbatim, and a later rule wins, so anything you write there overrides what the build set.

:::doc-warning
HSTS is off by default on purpose. `Strict-Transport-Security` tells browsers to refuse plain HTTP for your domain for `maxAge` seconds, and they remember it, so a wrong value locks the domain to HTTPS long after you notice. Turn it on once your certificate setup is settled.
:::

## Content-Security-Policy

Also off by default, and also on purpose. Turn it on with one line:

```json
{ "build": { "headers": { "security": { "csp": true } } } }
```

The build then derives the policy from the pages it just produced:

```text
Content-Security-Policy: base-uri 'self'; default-src 'self'; font-src 'self'; form-action 'self';
  frame-ancestors 'self'; frame-src 'self'; img-src 'self' data:; object-src 'none';
  script-src 'self' 'sha256-…' 'sha256-…'; style-src 'self' 'unsafe-inline'
```

`script-src` is the strict part, and it costs you nothing: compiled Jx output contains no `eval` and no `new Function`, event handlers are attached as listeners rather than written as `onclick=` attributes, and the runtime is served from your own site. The only inline scripts on a page are the import map and the color-scheme pre-paint script, both identical on every page, so two hashes cover the whole site.

`frame-ancestors` follows `security.frameOptions`, so the two framing headers always agree: the default `SAMEORIGIN` gives `'self'`, `DENY` gives `'none'`, and `false` leaves the directive out. An inline `<script type="speculationrules">` you add is hashed along with the other inline scripts, so your prerender rules keep working under the policy.

If your pages load anything from another origin, such as an analytics script, Google Fonts or a YouTube embed, the build sees it in the finished HTML and adds that origin to the right directive. What it can't see is the second hop: a third-party script that loads _another_ script at runtime. That's the case to check.

:::doc-tip
Start with `"csp": "report-only"`. You get `Content-Security-Policy-Report-Only`, the browser reports what it _would_ have blocked in the console, and nothing on your site breaks while you look. Switch to `true` when the console is clean.
:::

### style-src is not strict

`style-src` keeps `'unsafe-inline'`, and will until the style pipeline changes. Every page carries a generated `<style>` block whose content differs per page, and per-element `style=` attributes have no hash form in CSP at all. Half-measures are worse than none here: a hash and `'unsafe-inline'` in the same directive cancel each other out, so adding a few style hashes would leave your pages unstyled.

### Overriding a directive

```json
{
  "build": {
    "headers": {
      "security": {
        "csp": {
          "mode": "enforce",
          "reportUri": "https://example.report-uri.com/r/d/csp/enforce",
          "directives": {
            "connect-src": "'self' https://api.example.com",
            "frame-src": false
          }
        }
      }
    }
  }
}
```

A string replaces a directive wholesale, so restate the defaults you still want, and `false` removes it. `reportUri` emits `report-to`, the deprecated-but-widely-implemented `report-uri`, and the `Reporting-Endpoints` header that the first of those needs to mean anything.

### Adding sources to a directive

A string in `directives` replaces a directive wholesale, so using it to add one origin means restating the generated script hashes, which you cannot know. To add without restating, use `sources`. It appends to the policy the build derived and leaves the hashes and the origins it found in place.

This is how you allow something that only appears at runtime. Cloudflare Turnstile loads a script and opens a frame, and Cloudflare Web Analytics is injected at the edge, so neither is in your pages when the build scans them:

```json
{
  "build": {
    "headers": {
      "security": {
        "frameOptions": "DENY",
        "csp": {
          "sources": {
            "script-src": [
              "https://challenges.cloudflare.com",
              "https://static.cloudflareinsights.com"
            ],
            "frame-src": "https://challenges.cloudflare.com"
          },
          "directives": { "frame-ancestors": "'none'" }
        }
      }
    }
  }
}
```

The policy that results keeps everything the build derived and adds your origins after it:

```text
Content-Security-Policy: base-uri 'self'; default-src 'self'; font-src 'self'; form-action 'self';
  frame-ancestors 'none'; frame-src 'self' https://challenges.cloudflare.com; img-src 'self' data:;
  object-src 'none'; script-src 'self' 'sha256-…' https://challenges.cloudflare.com https://static.cloudflareinsights.com;
  style-src 'self' 'unsafe-inline'
```

A few rules govern it:

- Sources are appended in the order you write them, and one the directive already names is skipped, so listing an origin the build already found does no harm.
- A value is one source, a space-separated string of sources, or a list.
- A directive the policy does not have, such as `connect-src`, starts from the directive a browser would fall back to (`default-src` for these), so `'self'` stays. Directives that never fall back, such as `base-uri` or `frame-ancestors`, start from your sources alone.
- `'none'` is dropped from a directive that gains a source, because a browser ignores it next to anything else.
- Naming the same directive in `sources` and `directives` is a build error, because the replacement is wholesale. Put the sources in that string instead.
- A source containing `;` or `,` is a build error. It would end the directive and start another.

### Tightening frame-ancestors

`frame-ancestors` follows `frameOptions`, so `"frameOptions": "DENY"` already gives `frame-ancestors 'none'` and keeps the two framing headers in agreement. To tighten the directive without changing `X-Frame-Options`, or to set it to a specific parent, replace it:

```json
{
  "build": {
    "headers": {
      "security": { "csp": { "directives": { "frame-ancestors": "'none'" } } }
    }
  }
}
```

`frame-ancestors` is the one a browser obeys when both headers are present, so make sure the two say the same thing.

## Manifest and security.txt

Two files a site is usually expected to publish. Both are generated from the project file, and both step aside if you put your own copy in `public/`.

### manifest.webmanifest

Declare a `manifest` section and the build writes `dist/manifest.webmanifest`, adds `<link rel="manifest">` to every page, and adds `<meta name="theme-color">` if you set one:

```json
{
  "manifest": {
    "shortName": "Acme",
    "themeColor": "#0b3d91",
    "backgroundColor": "#ffffff",
    "icons": [
      { "src": "/icon-192.png", "sizes": "192x192", "type": "image/png" },
      { "src": "/icon-512.png", "sizes": "512x512", "type": "image/png" }
    ]
  }
}
```

`name` falls back to your project name and `start_url` to `/`, so the shortest useful manifest is a `manifest` key with icons in it. There's no manifest at all unless you declare the section, because it's a claim that your site is meant to be installed and most aren't.

:::doc-tip
The 192px and 512px icons are what a browser wants before it will offer to install the site. Leave one out and the build warns; it still writes the manifest, which is useful on its own for the name and theme color.
:::

### .well-known/security.txt

```json
{
  "securityTxt": {
    "contact": ["mailto:security@example.com"],
    "expires": "2027-01-01T00:00:00Z",
    "preferredLanguages": ["en", "fr-ca"],
    "policy": ["https://example.com/security-policy"]
  }
}
```

Written to `.well-known/security.txt` and nowhere else, because [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116) §3 makes that the canonical spot, and a second copy at the root is a second thing to forget.

:::doc-warning
`expires` is required, and a date in the past **fails the build**. That's deliberate: an expired `security.txt` is worse than none at all, because it advertises a reporting channel while telling the reporter its information is stale. Pick a date you'll actually revisit.
:::

Want a clearsigned file? Put it at `public/.well-known/security.txt` and the build keeps yours. Signing needs a private key, which the build has no business holding.

## Service worker

Also off by default, and this one for a sharper reason than the rest: a service worker is **sticky**. It survives your next deploy, keeps running against a site that has moved on, and the people it breaks are the ones who came back.

```json
{
  "serviceWorker": {
    "precache": ["/", "/offline/"],
    "offlineFallback": "/offline/"
  }
}
```

That writes `dist/sw.js` and adds a small registration script to every page. What it does:

- **HTML is always network-first.** The cache is a fallback for a request that failed, never a substitute for one; otherwise a stale page outlives every attempt you make to fix it.
- **Only `/images/_optimized/*` is cache-first**, because it's the one output whose filename embeds a hash of the source and of the format and quality it was encoded at. A cached hit there can't be wrong. Your components and assets aren't cached first for the same reason they aren't marked `immutable`: editing one reuses its URL.
- **Sessions and data are never cached.** The worker leaves every `/_jx/*` request alone, so a signed-in visitor's session and rows always come from the network, and it doesn't keep any response your host marks `Cache-Control: no-store` or `private`.
- **A precached page brings its scripts and stylesheets with it.** You list `/`, and the build adds the component modules the page loads, so it works offline after a single visit. Images and other files the page uses are kept once a visitor has loaded them, or from the start if you list them.
- **`offlineFallback` is served for a failed navigation.** If you forget to precache it, the build adds it and tells you, because a page that was never cached can't be served offline.

:::doc-warning
Every URL in `precache` must be a page or file this build actually produces, and the build fails if one isn't. That's not pedantry: the browser's `cache.addAll()` is all-or-nothing, so a single typo'd URL stops the worker from installing **at all**, with no error anywhere you'd think to look. The symptom is "the service worker just doesn't do anything".
:::

### Turning it off

```json
{ "serviceWorker": false }
```

**Not by deleting the key.** This is the one setting where "remove the config" is the wrong move.

Once a visitor's browser registers a worker, it keeps running it. Removing `sw.js` from your deploy doesn't help: a 404 at that URL isn't an instruction to stop, it's just a failed update check. Every previous visitor stays on the old worker, serving whatever it cached, and you have no way to reach them.

So `"serviceWorker": false` writes a **tombstone** at the same URL: a worker whose only job is to unregister itself, delete its caches, and reload the tab onto your live site. The next time a returning visitor's browser checks for an update, they get it and they're free.

Leave `false` in place for as long as you think old visitors might come back. Deleting the key later stops emitting the tombstone.

## Build options

The `build` section of the project file:

| Property        | Default    | What it does                                                        |
| --------------- | ---------- | ------------------------------------------------------------------- |
| `outDir`        | `"./dist"` | Output directory                                                    |
| `trailingSlash` | `"always"` | URL shape: `"always"` or `"never"` (below)                          |
| `sitemap`       | `true`     | Set `false` to skip [sitemap generation](/docs/framework/site/seo)  |
| `adapter`       | _(none)_   | `"cloudflare-workers"`, `"cloudflare-pages"`, `"node"`, or `"bun"`  |
| `headers`       | _(on)_     | Response headers written to `_headers` (below)                      |
| `minify`        | `true`     | Minify emitted browser JavaScript; set `false` for readable bundles |

### trailingSlash

`"always"` (the default) writes every route as a directory index, so `/about` becomes `dist/about/index.html`, so the canonical served URL is `/about/`. `"never"` writes flat files, `dist/about.html` (and `dist/about.app.js` for a page with scripting), for hosts that serve extensionless or `.html` URLs. Pick whichever matches how your host serves files, and keep it stable: changing it changes every URL on the site.

The setting also decides the form of the URLs the build writes into the canonical link, `og:url`, `sitemap.xml` and the `hreflang` alternates, so they name the URL your host answers with the page: `/about/` with `"always"` and `/about` with `"never"`.

## The 404 page

Add `pages/404.json` (or `404.md`) and the build writes it to `dist/404.html`, the file name Cloudflare Pages, GitHub Pages and Netlify serve for a URL that matches nothing. It lands there under either `trailingSlash` setting, gets no canonical link and no Markdown copy, and stays out of the sitemap.

Without one, Cloudflare Pages assumes a single-page application and answers every unknown path with your home page and a 200, so a mistyped link never looks broken to a visitor or a crawler.

A `404.html` in `public/` is copied over the built one, for a page you would rather write by hand. `jx preview` serves `dist/404.html` for unknown URLs, so you see the same page locally.

## Adapters

Without an adapter (the **Static** choice in Studio), the build is just `dist/`: HTML, CSS, JS, and assets for any static host or CDN. Setting `build.adapter` additionally packages the site's server tier, meaning state entries with `timing: "server"` plus the server mounts of enabled extensions, into a single deployable worker:

| Adapter                | Extra output                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| _(none / static)_      | Nothing; plain `dist/`                                                                           |
| `"cloudflare-workers"` | `dist/worker.js`, a Hono server that also serves the static assets                               |
| `"cloudflare-pages"`   | `dist/_worker.js` + `dist/_routes.json`, only when there is a server tier or a root to negotiate |
| `"node"` / `"bun"`     | `dist/worker.js`, a Hono server for that runtime                                                 |

### What the worker serves

Three route families:

| Route                  | Served by                                                      |
| ---------------------- | -------------------------------------------------------------- |
| `/_jx/auth/*`          | The auth extension: sign-up, sign-in, sign-out, session lookup |
| `/_jx/data/*`          | The connector extension: table CRUD                            |
| `/_jx/server/<export>` | One route per server function export name                      |

The worker also hands each server function to the extension mounts, by the state key that declares it, so a mount can run one without a request (a payment hook that records an order, for example).

On a site with more than one locale, or with `prefix-always`, it also answers the site root, sending a visitor to their language before the page is served (see [Locales and languages](/docs/framework/site/i18n#sending-a-visitor-to-their-language)). Under `origin` routing it doesn't: each language is its own site with its own `/`.

**Pages are never rendered per request.** Every route is prerendered at build time and served as static HTML; the worker answers the `/_jx/*` API surface and falls through to the assets for everything else. Interactivity arrives by hydration, so a page that shows signed-in content ships its signed-out state in the HTML and swaps once the session resolves in the browser. See [Auth and secrets](/docs/studio/data/auth-and-secrets).

Worker deployment details:

- Server functions are collected from every page, the layouts it uses, the project file's `state` and every component, and bundled once into the worker; no build writes per-route server files. A relative `$src` is resolved from the file that declares it. Each export name is one route: one module declared in several places is served once, and two modules exporting the same name stop the build with an error naming both files.
- The worker is **self-contained**: hono, extension mounts, database connectors, and your server modules are inlined at build time, so `dist/` deploys and runs with no `node_modules` and no deploy-time bundling step.
- On Cloudflare Pages, `_routes.json` limits worker invocation to `/_jx/*`, plus `/` when the site has more than one locale or uses `prefix-always` (but not `origin` routing) so the worker can choose a language for the root, and static assets are served without waking the worker. A Pages site with no server functions, no mounts, and either a single locale without `prefix-always` or `origin` routing gets no worker at all, and the deployment stays purely static.
- A project with a non-empty `data` or `auth` section (served by extension mounts) or any `timing: "server"` entry **must** set a server-capable adapter. On static the build stops with an error naming the offending sections or entries, since a static site has nothing to serve them with.
- Switching hosts means switching the adapter; your source never changes.

## Serving from a subfolder

Most sites live at the root of a domain. Some don't: a preview at `example.pages.dev/m/my-site/`, a docs site under `/docs/`, a project parked in a subfolder of a bigger server. Every link and asset a build writes starts with a slash, which means _from the site root_, so a build that assumed the root would ask the host for `/assets/app.js` when the file is actually at `/m/my-site/assets/app.js`. The page comes up blank, because the runtime scripts are the first things to 404.

You don't configure this. **Set `url` to where the site actually lives**, including the path:

```json
{
  "url": "https://example.pages.dev/m/my-site/"
}
```

That is the same `url` that already drives canonical links and the sitemap, and now it also tells the build where the site's root is. Everything follows from it: page links and images, the import map, component scripts, `_headers` patterns, `_redirects` on both sides, `_routes.json` and the worker's own routes, the calls a page makes to its server functions, the service worker's precache list and scope, and `manifest.webmanifest`. Canonical links and `sitemap.xml` keep the folder in their absolute URLs instead of dropping it.

Nothing changes for a site at a domain root. `"url": "https://example.com"` has no path, so there is no prefix and the output is byte-for-byte what it was.

Three things stay as you wrote them, because they don't mean _from the site root_ in the first place: full URLs (`https://…`), links that start with `./` or `../`, and plain fragments (`#top`).

The build re-roots the URLs it writes, in pages and in the modules it generates: a component's `$src` import, including the dynamic one a `$lazy` function becomes, names the bundle under your path, and the links and images in a component's own markup keep the path when the component redraws them in the browser. It does not rewrite your own code. A URL in a string your script holds, or in a prop a component renders at runtime, is yours to build from `$site.url`. The links in each page's Markdown copy (`index.md`) are re-rooted too.

:::doc-tip
`bunx jx dev` answers both spellings. `localhost:3000/` works exactly as before, and `localhost:3000/m/my-site/` serves the same pages, so you can click through the URLs the build actually emits without deploying first.
:::

## Hooking up a host

The recipe is the same everywhere: build command `bunx jx build`, publish directory `dist`. [Other hosts](/docs/studio/publish/other-hosts) walks through Netlify and GitHub Pages, and [Cloudflare Pages](/docs/studio/publish/cloudflare) is built into Studio's publish flow.

## Related

- [The build pipeline](/docs/framework/build): what happens between source and `dist/`
- [Redirects](/docs/framework/site/redirects): the `_redirects` file in the output
- [SEO and metadata](/docs/framework/site/seo): `sitemap.xml` and `robots.txt` generation
- [Databases](/docs/studio/data): the tables behind `/_jx/data`, and why they need an adapter
- [Timing](/docs/framework/concepts/timing): how a `timing: "server"` entry becomes a `/_jx/server/` route
