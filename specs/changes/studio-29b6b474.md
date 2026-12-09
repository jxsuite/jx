---
spec: studio.md
level: minor
---

§20.6 the working language: one per-project choice, set in the Command Bar by i18n.setWorkingLanguage, scopes the Site panel's pages, the Content home, the Collections panel's counts and Add new's default to one language, reads the Filter, Board and columns from that language's entries, names its template page or none (Add one then writing that language's), and names the language in every empty list; content.setLocale and the per-collection language filter are retired into it; the class resolves Studio posts for the canvas (the canvas bake, the $paths candidates of the resolving-with picker and the entry-preview bar, posted with the page's $base so a page's own language wins, the canvas runtime through the render message, and the assistant's render check) carry it as $locale, none under All languages; a change of the language in force re-renders the canvas, re-reads the candidates and moves a route parameter the new list does not hold to its first entry; preview-realm cards are not scoped
