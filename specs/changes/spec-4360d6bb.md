---
spec: spec.md
level: minor
---

A Request's urlParams, a map of literals, references and templates or one reference to an object or query string, is appended to its url as a query string in both tiers and re-fetches when a value it reads changes, and url itself may be a reference; a compiler-timing Request resolves both against the build-time scope.
