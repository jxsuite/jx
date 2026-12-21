---
spec: extensions.md
level: minor
---

§8: extensions define dynamic routes and every platform queries them through the same resolvePaths capability, the cloud only for a source that needs no authentication (secrets management is deferred); the route-parameter picker names the working language after the page's own; and the connector declares which table connections need credentials, refusing them before anything is opened with PathsAccessError (credentials-required, or filesystem-required for SQLite in a Worker).
