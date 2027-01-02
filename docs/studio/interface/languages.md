---
title: "Languages"
description: "Work in more than one language in Studio: one working language for every list, translation parity, rendering language, and the Locales setting."
spec:
  - studio.md#20
code:
  - packages/studio/src/i18n/working-language.ts
  - packages/studio/src/panels/i18n-panel.ts
  - packages/studio/src/i18n/i18n-commands.ts
  - packages/studio/src/settings/locales-section.ts
  - packages/studio/src/site-context.ts
---

# Languages

A [multilingual Jx site](/docs/framework/site/i18n) keeps each language in its own directory (`pages/fr-ca/about.jxn` beside `pages/about.jxn`), and that is the whole mapping. There is no message catalog and no `t()`: a translation is a **different file**, so Studio's job is to show you which files exist, which do not, and which have fallen behind.

Every surface here appears only once the project file declares more than one locale.

## Declare the languages first

**Project Settings › Locales** is where the list lives. Add a tag, pick which one is the default, and choose how locales appear in URLs:

| Routing                             | `/about` is | `/fr-ca/about` is |
| ----------------------------------- | ----------- | ----------------- |
| Prefix every locale but the default | English     | French            |
| Prefix every locale                 | nothing     | French            |

Tags are [BCP 47](https://www.rfc-editor.org/info/bcp47) and validated as you type, by the same parser the build uses, so a tag Studio accepts is a tag that builds. `en_US` is refused with a sentence, so you never write it and find out later.

:::doc-tip
In the command palette (:kbd[⌘K], then `>`), **Add Language** opens this section. It is the one language command available in a project that has none yet. That is exactly where you need it.
:::

## Work in one language

When each language has its own team, its own pages and its own entries, you rarely want to see them all at once. The **Working in** control in the top bar, right after the workspace tabs, picks the one language you are working in:

- the **Site panel** lists only that language's pages, and a collection's row counts only its entries in that language;
- the **Content workspace** lists, searches, counts and groups only that language's pages and entries, in every collection, and its **Filter** offers only the values those entries hold; the **Collections panel** counts and lists them;
- **Add new** starts a new page or entry in that language.

Choose **All languages** to see everything again. The choice is yours and this project's: it is remembered the next time you open the project, and it doesn't change what anyone else sees.

What counts as a language's page is the language it is published in. With the default language unprefixed (`/about` is English), working in English lists `pages/about.jxn` and working in French lists `pages/fr-ca/…`. A page or entry that belongs to no language, such as an entry of a collection you don't keep per language, is listed in every language. An empty list says which language emptied it: _No pages in বাংলা yet_, or _No videos in বাংলা yet. 12 in other languages._ A collection whose entries are published by a template page in each language names the working language's page, or says that language has none, with **Add one** to write it.

It also decides which language's content the canvas draws where a document has no language of its own. A layout or a component that lists the latest videos draws the working language's videos. A page that has a language keeps it: a French page shows its French entries whatever you are working in. The entry picker on a collection's page offers the entries that page can show: a page in a language offers that language's entries, and a page in none offers the working language's. Change the working language and the canvas draws again in the new one, and if the entry you were previewing isn't in the new language, the picker moves to that language's first entry. Content cards still show every language's entries. Under **All languages** nothing is narrowed, so such a list holds every language's entries.

The working language only narrows lists and that content. The **Languages** panel still shows every language side by side, the pane's rendering language is unaffected, and you can still open any file in any language.

:::doc-tip
The **Language** picker in the Content workspace's toolbar is the same choice, so picking Español there picks it everywhere. From the keyboard, press :kbd[⌘K], type `>Set Working Language` and pick the language.
:::

## Languages panel: what exists, what doesn't

Press :kbd[⌘K] and type `>Show Translation Parity` to open **Languages** in the Navigator. It is a grid: one row per page or entry, one column per language, and one of three answers in every cell. A collection whose source has no `{locale}` folder serves the same entries to every language, so its entries are not listed and **Create Translation** declines them.

| Cell        | Means                                                       | Clicking it              |
| ----------- | ----------------------------------------------------------- | ------------------------ |
| **present** | the file is there                                           | opens it                 |
| **stale**   | it is there, and older than the page it was translated from | opens it                 |
| **missing** | it is not there, and this is where it would go              | creates it, and opens it |

A page whose URL is translated still counts as one page: the panel reads the same `$translationKey` the build does, so `pages/fr-ca/a-propos.jxn` sits in the French column of `pages/about.jxn`'s row instead of starting a row of its own.

This is the one thing the rest of the toolchain cannot tell you. A build is perfectly happy to ship a French page that went wrong six months ago, and the `hreflang` links will dutifully advertise it. The Files panel draws `fr-ca/` the way it draws any folder, and a page nobody has translated is invisible precisely because the file that would prove it doesn't exist.

:::doc-note
**Stale** means the default language's file is newer than the translation. A file your platform reports no timestamp for is shown as present, never stale, because an absent timestamp isn't evidence of being behind.
:::

The panel has no rail button on purpose: a language grid shouldn't cost a rail slot in every monolingual project.

## Side by side

Split a pane and choose **Same page in ⟨language⟩** from the derive menu, the same menu that gives you Code, Layout and the component definition. The second pane follows the first: move the source pane to another page and the companion moves with it, to that page's translation.

Because a translation is a different file, the companion **opens** it rather than re-rendering the one you have. If it doesn't exist yet the pane says so and names the fix, instead of going blank under a chip claiming a language.

## Rendering language

The pane context bar's **Language** segment is a different thing, and worth keeping straight:

| Control                 | Changes                                    |
| ----------------------- | ------------------------------------------ |
| **Same page in** (pane) | which **file** the pane is showing         |
| **Language** (context)  | the `lang` and `dir` the artboard draws in |

The second is how you check that a right-to-left language actually mirrors. It sets the language the canvas renders **as**. The text is whatever file is open, and the control says so. So is `$page.locale`: it is the language of the page's own folder, as on the built site, so a date a formula formats follows the file, not this control. It's the same axis as breakpoint and color scheme: a preview state, stored with the tab. It stays set when you reopen the project, and the canvas draws in it from the start, including in a second pane or at a breakpoint you add later.

With no language chosen, the canvas draws in the file's own language: the language of the folder it sits in, for a page or a collection entry alike, or the project's default. An Arabic translation mirrors as soon as you open it. The bar only names a language when it differs from the file's own, so a French page open in a French pane reads as it always did. If the project stops listing a language a pane was set to, the pane goes back to the file's own.

## Finding files by language

The [Content workspace](/docs/studio/projects/browse) has a **Language** column while you are working in all languages, and the Files tree tags each row with the language of the directory it sits under, in that language's own name (_français_ rather than _French_).

## Commands

| Command                     | Does                                                         |
| --------------------------- | ------------------------------------------------------------ |
| **Add Language**            | appends a tag; from the palette, opens **Locales**           |
| **Show Translation Parity** | opens the Languages panel                                    |
| **Open Translation**        | opens this page's file in another language                   |
| **Create Translation**      | creates the missing file, seeded from this one, and opens it |
| **Set Rendering Language**  | sets the language the pane's artboard renders as             |
| **Set Working Language**    | lists only one language's pages and entries, or all of them  |

**Open Translation** and **Create Translation** need to be told a language and a file, so they are not palette rows: click a cell in the Languages panel.

## Related

- [Locales and languages](/docs/framework/site/i18n): what the framework does with all this at build time
- [Browse the library](/docs/studio/projects/browse): the Language picker
- [Project settings](/docs/studio/projects/settings): the rest of the project file
  - packages/studio/src/surfaces/panel-i18n.json
  - packages/studio/src/surfaces/panel-i18n.ts
