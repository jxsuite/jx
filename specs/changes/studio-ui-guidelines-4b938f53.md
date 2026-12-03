---
spec: studio-ui-guidelines.md
level: minor
---

§9.1 and §9.2 state the transaction and history contract: a tab's document is written only inside transactDoc, mutators record forward and inverse ops with periodic checkpoints, the Code view commits as an entry, a reload re-bases the history, a write that changes nothing adds no entry, and a batch holds only its own tab and only when it wrote
