---
spec: site-architecture.md
level: minor
---

§13.3: a ContentCollection listing is scoped to the route's language before its filter, sort and limit, each type of a combined list on its own, so a localized page lists its own translations and a paginate source counts pages from them alone. The resolve endpoint and the live preview give the class the same route locale, so every host lists what the build lists.
