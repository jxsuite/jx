---
spec: site-architecture.md
level: minor
---

An external $switch case ships as its own module under dist/components, imported by its switch on first activation, with its sheet inlined on every page that can reach it.
