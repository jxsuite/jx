---
spec: extensions.md
level: minor
---

§11: a deployable build requires server.module, the import specifier the site worker imports the mount class from, resolved from the project root; nothing falls back to $implementation, which only the dev server mount runtime reads, and the site build fails before writing any output when an active mount omits it
