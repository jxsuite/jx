---
spec: server.md
level: minor
---

§3.2: the class resolve body takes an optional $locale, the editor's working language; the route's locale is the one the $base document is served in, else $locale, and an undeclared $locale is refused with a 400. The check runs after $src resolves, as the cloud's does. The runtime's proxy posts $locale when its host sets one (setResolveLocale), and the live preview sets each composed route's locale, because its $base is the origin root and names no language.
