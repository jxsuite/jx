---
spec: collab.md
level: minor
---

§3: the epoch invariant holds across reconnects, empty-room teardown and host restarts: a client resets when it is reopened at any epoch but the one it held, the host issues a new epoch whenever it discards a room's history and starts each instance at a random point, an editor that was away with unsaved edits brings them into the new room, and §3 is Implemented.
