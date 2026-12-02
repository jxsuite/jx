---
spec: spec.md
level: minor
---

Signal forwarding is one way in every tier: a bound prop is re-delivered from parent to child, a child's write stays in the child except through a shared object, and a child reaches its parent by dispatching an event
