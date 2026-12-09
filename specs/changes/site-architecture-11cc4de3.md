---
spec: site-architecture.md
level: minor
---

§13.8 adds per-locale origins: i18n.routing "origin" with an i18n.origins map, validated by resolveI18n; the build publishes one deployable site root per locale with its own sitemap, robots.txt, canonical links, absolute alternates and $site.url, while jx dev, the live preview and Studio stay on one prefixed origin. §13.1, §13.2, §13.5, §13.6 and §8.4.1 name the mode, and §16 cites the WHATWG URL Standard for what an origin is. The shared pages/404.* is compiled once per locale without its own (§8.4.2 notes the exception), two keys for one locale are refused, a build without clean replaces each root's shared files and regenerates its sitemap, and url is filled from the default's origin only when the roots are built.
