---
spec: studio.md
level: minor
---

The canvas composes a page as the build does: it wraps the page in its whole layout chain and injects the site and page context, the project's state, media, imports and element declarations, $page.alternates from the project's pages, and a concrete URL once route parameters are chosen; a layout or component opened on its own receives the site context and no page context; a content entry receives page context only when a collection page draws it; the tag picker's Site entries are planned, not built (§3.6 is Partial)
