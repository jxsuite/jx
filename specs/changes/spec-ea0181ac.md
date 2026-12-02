---
spec: spec.md
level: minor
---

§20.2: a structured body runs as an async function in the interpreter and every compiled target, suspending only on a call that returns a thenable; a captured call stores the settled value, a call of a structured function suspends its caller, the dispatch target is read when the body starts, and stopPropagation and preventDefault are guaranteed to act only before the first suspension.
