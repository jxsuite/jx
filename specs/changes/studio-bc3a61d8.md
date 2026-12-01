---
spec: studio.md
level: minor
---

The canvas composes a page as the build does: it wraps the page in its whole layout chain and injects the site and page context, the project's state, media, imports and element declarations, $page.alternates from the project's pages, and a concrete URL once route parameters are chosen; a layout, component or content entry opened on its own receives the site context and no page context
