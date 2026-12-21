---
spec: desktop.md
level: minor
---

§10.1: the cloud adapter expands $paths on the session (resolvePaths over /paths), which runs the bundled extension classes' own resolvePaths with no env, so a source needing authentication answers 422 with the reason and secrets management is deferred.
