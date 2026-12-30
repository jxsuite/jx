---
spec: compiler.md
level: patch
---

§4.3 and §4.7: a compiled $ref read is optional past its first step, so a binding or a list over state that has not arrived is empty instead of throwing; a keyed list takes its items pointer without a fresh empty array, which re-rendered forever.
