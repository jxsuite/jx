---
title: "The Content workspace"
description: "Browse your pages and every content collection, see where each collection is published, and write entries on the canvas inside their template."
spec:
  - studio.md#9.1.2
  - studio.md#20.6
  - studio.md#22.4
  - studio.md#22.5
code:
  - packages/studio/src/browse/library-pane.ts
  - packages/studio/src/surfaces/library-pane.ts
  - packages/studio/src/browse/library-model.ts
  - packages/studio/src/browse/library-layouts.ts
  - packages/studio/src/browse/library-source.ts
  - packages/studio/src/browse/library-commands.ts
  - packages/studio/src/grid/saved-views.ts
  - packages/studio/src/browse/library-preview.ts
  - packages/studio/src/content/content-collections.ts
  - packages/studio/src/content/collection-pages.ts
  - packages/studio/src/content/entry-summaries.ts
  - packages/studio/src/content/file-records.ts
  - packages/studio/src/content/file-record-ids.ts
  - packages/studio/src/content/record-entry.ts
  - packages/studio/src/grid/grid-reveal.ts
  - packages/studio/src/panels/collections-panel.ts
  - packages/studio/src/surfaces/collections-panel.ts
  - packages/studio/src/content/entry-preview.ts
  - packages/studio/src/surfaces/entry-preview.ts
  - packages/studio/src/canvas/live-entry.ts
  - packages/studio/src/create/add-new-flow.ts
---

# The Content workspace

The Content workspace is where you browse and write what your site says: its pages, and the entries of every [content collection](/docs/studio/projects/content-types). Click **Content** in the Command Bar, or press :kbd[⌘2]. It opens on the collection you last looked at, or on **Pages** the first time.

![The Content workspace showing the Pages collection as cards with live previews, with the Collections panel on the left](https://jxsuite.com/content/docs/images/mode-manage.png)

## The Collections panel

The panel on the left lists **Pages** first, then every collection your project declares, in the order the project file declares them, each with how many entries it holds. A collection is named in words, so `project_tag` reads **Project tag**, and one of its items is a "project tag" (a collection named for the whole, such as `menu` or `gallery`, holds a "menu item" or a "gallery item"). Click one to show it.

- A collection's **saved grid views** are listed under it. Click one to open the collection's grid with that view applied. You save a view with **View**, in this workspace's toolbar or in the grid; see [Saved views](/docs/studio/editing/grid#saved-views).
- **+ New collection** at the foot opens **Add new** on **Collection**: a name, the fields each entry has, and whether each entry gets a page of its own. If the project has not turned on an extension that reads content, Studio turns one on for you, so the new pages can show their entries. See [Content types](/docs/studio/projects/content-types).

While you are writing an entry, the panel lists that collection's entries instead, each with its thumbnail (the entry's first image field), its title, its status and, in a [multilingual project](/docs/framework/site/i18n), the language it is written in. While you work in one [working language](/docs/studio/interface/languages#work-in-one-language), the list keeps to that language, and so does every count in the panel. An entry's title is its `title` field, or its `name`, `label` or `heading` when the collection has no `title`, and its file name only when it has none of these. **‹ Posts** at the top takes you back to the collection, and **+ New post** at the foot adds another entry to it.

## One collection at a time

The middle of the window shows the collection you chose, under its title. The toolbar holds:

- the **view switch**: **Table**, **Cards**, **Calendar** and **Board**;
- **Search**, matched against the text in each column and against the file's path, so `2026` narrows to this year's posts and a category's name to the entries in it;
- **Language**, on a [multilingual project](/docs/framework/site/i18n) whose collection keeps its entries by language. It is the same choice as the [working language](/docs/studio/interface/languages#work-in-one-language) in the top bar: picking one here picks it for every collection and the Site panel too;
- **Filter**, which narrows every view to one value of what **Board** groups by: a status (a hold rule's label, or **Published**), or one value of a field, such as one category. It appears when that grouping has at least two values;
- **View**, which opens the same panel as the [grid's](/docs/studio/editing/grid): which columns the Table shows and in what order, the sort, the grouping, and your [saved views](/docs/studio/editing/grid#saved-views). The button reads the applied view's name;
- **Edit in grid**, which opens the collection as a [grid](/docs/studio/data/grid), one row per entry (a collection only);
- **Fields**, which opens [Project Settings](/docs/studio/projects/settings) on this collection's fields (a collection only; pages have none);
- **New page** or **New post** (the collection's own word for one item), which opens **Add new** on that collection.

In **Table**, a collection whose entries have a picture field shows it in a **Cover** column. To delete several entries at once, press **Select** in the toolbar: each entry gains a checkbox (the header's box ticks every entry in view), and a bar at the foot of the table counts what you ticked, with **Delete** to delete them all after one confirmation and **Done** to stop selecting. Ticking a row never opens it. In **Pages**, each row says under its title what the page is: **Home page**, or for a collection's page how many pages it makes ("One page per post · 6 posts"). A language's template page counts that language's entries.

Each collection keeps its own view, search and filter; the language is the window's. The view (Table, Cards, Calendar or Board), the search, the columns, the sort and the grouping are kept in the same saved record as the collection's grid, so a change made in either place shows in the other, and a view you save from either one remembers the layout too. Pages in **Table** and Posts in **Cards** is a state you can leave and come back to.

Every control is a command too, so the toolbar is never the only way in: :kbd[⌘K] → **Content: Show Collection** shows a collection by name, and **Content: Set View**, **Content: Search Collection** and **Content: Rescan Files** are the rest; the language is **Set Working Language**. They are listed with everything else on **[Commands](/docs/studio/interface/commands)**.

:::doc-note
A collection lists its entry files, so an entry a rule holds back sits beside a published one. The pill on its tab, the switch and the project-wide **Include Held Entries** perspective are covered in **[Content types](/docs/studio/projects/content-types#holding-entries-back)**.
:::

### A collection stored in one file

A collection whose `source` names one file, such as a CSV price list (`"source": "./content/pricing/prices.csv"`), lists that file's records: one entry per row under the header (or per object of a JSON array, or one entry for a JSON file holding a single object), named by its `Title` (or `title`, `name`, `label` or `heading`) column, with the other columns in the Table. Its count in the Collections panel and in the Site panel is its number of records. A CSV collection's view and saved views are the file's own grid's, so arranging one arranges the other.

Clicking a CSV record opens it in the [entry form](/docs/studio/projects/content-types#edit-an-entrys-fields): that one row's fields, typed by the collection's schema, under the record's title and its place in the file ("3 of 11"), with **Previous** and **Next** to step through the rows. The form edits the file's own grid, so :kbd[⌘S] saves the file (only the cells you changed are rewritten), :kbd[⌘Z] undoes a field, and **Edit in grid** shows the whole file with that row selected. **Edit in grid** in the toolbar opens the same grid. The grid is where you add and remove rows, so there is no **New** button and no right-click menu on a record. **Calendar** places each record on its own date column, as it places an entry file.

## Where a collection is published

Above a collection's list, one line says where its entries appear on your site:

- **Each post has a page at `/blog/:slug` using Post**: the collection has a template page, here `pages/blog/[slug].jxn`, and every entry is published at that address. **Design the post page** opens the template page in the Design workspace. In a multilingual project each language usually has its own template page: working in one language, the line names that language's page, and never another language's in its place; showing all of them, it names every language's page in turn ("Each exhibition has a page in each language at `/exhibitions/:slug (en), /fr-ca/expositions/:slug (fr-CA)`"). **Design the exhibition page** opens the page of the language you are working in, or the default language's when you show all of them. An entry is written inside the template of its own language.
- **Entries have no page of their own**: no page in `pages/` expands over this collection. A page counts when its `$paths` names the collection (`contentType`), or when it lists its own URLs (`values`) and reads one entry of the collection by the route parameter, as a taxonomy page such as `pages/author/[slug].jxn` does. **Add one** writes `pages/<collection>/[slug].jxn`, the same page **Add new** writes when you create a collection with **Give each item its own page** on, bound to the collection's title, image and body. Working in one language, the line says whose entries have no page ("Entries in বাংলা have no page of their own"), and **Add one** writes that language's page, `pages/bn/<collection>/[slug].jxn`, in that language's template when it has one.

Studio reads this from your pages rather than storing it: the template page is the page whose `$paths` names the collection, so the line can never disagree with what the site build publishes.

### Design a collection's page

The template page is one page drawn once for every entry, so Studio draws it with a real one. Open it (**Design the post page**, or **Post page** under the collection in the Site panel) and the canvas shows a post: its title, its date and its body, where the page places them. A bar above the page says which:

> Previewing entry · **Designing for Slowness** ▾ · ‹ ›

Pick another entry from the list, which names each by its title, or step through them with the arrows. The page is redrawn with that entry, and the choice is the same one the **resolving with** popover on the pane's context bar holds, so the two always agree.

Every element that shows a field of the entry is named for it: hover the element, or put your caret in it, and it shows a dotted outline with a label such as **Title** or **Date · Tag**, and **Computed list** for the entry's body. The words themselves belong to the entry rather than the page, so they are drawn as tags you cannot type into; to change which field an element shows, select it and change its binding in the Inspector, and to change the words themselves, open the entry. A collection with no entries yet says so in the bar, and each tag on its page shows its name instead of a value.

## Four views

All four draw the same scan, so switching view repaints. It never re-scans your project; the Table reads each page once for its template and status.

| View         | What it is good for                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Table**    | For pages, in the order your site matches their addresses: **Title** (the name the address gives the page, as the Site panel names it: Home, About, Post page, and Home (ar) for a page in a language folder), **URL**, **Template**, **Status** when some page is marked a draft, **Language** when pages come in more than one, and **Edited**. For entries: each entry's **Title**, its **Status** when it has one and its **Date** when the collection declares one, then up to six of the collection's own fields (a menu's Course and Price), **Locale** when entries come in more than one language, then its file. The densest way to find one |
| **Cards**    | Every page or entry with its title (or file name) underneath, and under that its description, summary, excerpt or bio when it has one: an entry with a picture (its `cover`, or whichever field the collection declares an image) shows that picture, and anything else a live preview                                                                                                                                                                                                                                                                                                                                                                 |
| **Calendar** | Entries grouped by day, newest first: dated posts, in the order you published them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Board**    | One column per status (each hold rule's label, then **Published**) when the collection has hold rules, otherwise one per value of a field the entries share (a menu's Course), otherwise one per folder, each with a count                                                                                                                                                                                                                                                                                                                                                                                                                             |

The Table follows the collection's view: columns you hide in **View** › **Columns** are left out, the rest stand in the order you set, and a width you dragged in the grid carries over. A sort orders the Table and the Cards, and a grouping keeps each group's entries together.

Every column keeps a minimum width, and the title a readable one, so a collection with many fields scrolls sideways rather than squeezing its titles. A modification date is the day it was in your own time zone.

:::doc-note
The Table lists files; it does not edit them. Changing a name is a rename, not a cell edit, so renaming, duplicating and deleting live in the right-click menu below, where the confirmation can tell you what else is affected. To edit entries' fields in a spreadsheet, click **Edit in grid** in the toolbar, which opens the collection's [grid](/docs/studio/data/grid).
:::

**Calendar** places an entry on the date its own date field holds (a field the collection's schema types as a date, or one named `date` or `published`; a date written `6/3/2026` counts as well as `2026-06-03`). Otherwise it uses the day the file name starts with (`2026-04-12-spring-menu.md`). A collection whose schema has no date field falls back, last, to the file's modification time. A collection that does have one never does: the modification time is the day of the last save, not of publication, so an entry with no date is listed under **No date**, naming the field, rather than parked on a day it was not published. It draws the 60 most recent days and says how many older ones it left out.

**Board** groups by the field the collection's saved view groups by (set in **View**, under Group by, here or in the grid) when it has one, else by the first of the collection's fields that declares a fixed list of values, or else by the first field whose values repeat across entries, so a menu becomes Starters, Mains, Desserts and Drinks. A list field groups by each of its values, so a project tagged both Patios and Stone stands in both columns. Left to choose for itself, Board never groups by a number or a date: two entries with the same price are not a category, and entries with that field empty sit in a last column of their own. You can choose any field **View** offers, or group by another of the collection's columns in the grid, and its columns follow the order of the entries, the empty ones included, as the grid's groups do. Board caps each column at 25 items and prints how many more there are. Both grouped views draw titles only. For the full list, switch to Table.

## Write an entry

Click an entry to open it. An entry with a body, such as a Markdown post, opens on the canvas in **Edit**, drawn the way your site publishes it: inside the collection's page (the one **Design the post page** opens), and that page inside its template. The post's tag, title, excerpt, byline and cover are drawn where the page places them, from the entry you are writing, and the post's own text stands where the page draws its body. A slim banner above the canvas says what that means:

> Writing mode: text and media are editable, the layout is locked · **Design the post page**

The header, the footer and everything else the template draws are shown, dimmed and locked, so you write in context without being able to break the layout. The page's own design is locked too, but drawn at full strength, because it is what your post will look like. The button opens the collection's template page in the Design workspace, with the same words as the line above the collection. A collection with no page of its own names the template instead: **Edit the Base template in Design**, and the entry is written inside that template alone.

**Edit a field where the page shows it.** Wherever the template draws one of the entry's fields, you can change it there:

- **Text**, such as the title, is outlined when you point at it. Click it and type, and when you click away what you typed is saved to that field, exactly as if you had typed it in the **Entry** tab. Saving with :kbd[⌘S] while you are still typing writes it too, and :kbd[⌘Z] while you type takes back your typing. After that, one :kbd[⌘Z] takes the whole change back.
- **Part of a sentence.** In "Available in 6×8 to 14×40.", only the sizes are yours to type. The words around them belong to the template.
- **Text inside a component**, such as a section heading, works the same way. Type in the field's part of it: if you type over the template's own words, nothing is saved.
- **A row of a list** the entry holds, such as one of a product's specifications, is edited in its row. Add and remove rows in the **Entry** tab.
- **A picture** is replaced by clicking it, which opens the media picker.

Only text is typed this way. A date or a number is changed in the **Entry** tab, which knows its type, and so is anything the template works out, such as a price with its currency sign or two fields joined into one component heading.

The Inspector on the right shows the **Entry** tab while you write: the entry's **status** (a hold rule's label or **Published**, with a switch when a rule offers one), its **fields** as the collection's schema types them, the **URL** its page publishes it at, and the **file** it is stored in. The Element tab is there too, because writing still selects elements.

An entry with no body (a JSON entry is nothing but its fields, and a CSV record is one row of its file) opens in the [entry form](/docs/studio/projects/content-types#edit-an-entrys-fields) instead.

:::doc-note
The text of an entry's body appears only where its page places it, with an element that shows the entry's body (`"${state.entry.$children ?? []}"`). The page **Add new** writes for a collection with a body has one. A page with no such element is still drawn with the entry's fields in place, but it has nowhere to write a body.
:::

## Open, rename, duplicate, delete

Right-click any item for **Open**, **Rename…**, **Duplicate** and **Delete**. A page opens in the Design workspace; an entry opens where it is written. From the keyboard, press :kbd[Tab] to reach a row, card or item and :kbd[Enter] or :kbd[Space] to open it: the keyboard moves to the tab of what opened. A duplicate is an exact copy that lands beside the original with `-copy` on its name, plus a number if that name is taken, so it never replaces a file. **Rename** refuses a name the folder already has, and an open tab follows the file.

Rename and delete go through the same confirmations as the Files panel, and they carry the same counts: a rename tells you how many references Studio will rewrite for you, and a delete tells you how many stop resolving. See **[Before you delete, rename or convert](/docs/studio/projects/pages-layouts-components#before-you-delete-rename-or-convert)**.

Images, video, fonts and documents are not content: they live in the [Media workspace](/docs/studio/projects/media), and so does uploading.

## Big projects stay quick

The Content workspace renders what fits the window, not what is in the project: a 300-page site draws about forty cards, and the rest arrive as you scroll. A card's live preview is built the moment the card comes into view (never before), and a fixed number of rendered previews stay in memory however long you browse. Table, Calendar and Board draw text only, so they stay cheap by construction. The Table draws only the rows in view too, and a screen reader is still told the whole list: the table announces how many rows the collection has, and each row announces its place in it.

## When the list is short

A short list has more than one cause, and the Content workspace says which:

- **Scanning the project…**: the scan is still running. Nothing is claimed yet.
- **Every post in this collection is listed here.**: the scan finished and found nothing yet. Use **New** to create the first post.
- **No posts match "hero"**: your search matched nothing, with the collection's total beside it and a **Clear filters** button.
- **Nothing to show, and the scan did not finish**: Studio could not read one or more of your project's directories, so the list is incomplete rather than empty. It offers **Retry**.

That last one also shows up as a banner above the partial list, naming the first directory that could not be read, and as a Problem in the bottom dock with the same retry attached. A scan slow enough to look like a hang gets an **Activity** row while it runs. See **[Problems and progress](/docs/studio/interface/problems-and-progress)**.

:::doc-warning
An unreadable directory and an empty one mean very different things: one is a collection you have not filled in yet, the other is a listing you should not trust. If you see the incomplete banner, fix the directory (or press **Retry**) before concluding an entry is missing.
:::

**Content: Rescan Files** re-reads the project from scratch at any time. Studio also re-scans on its own after anything it creates, renames, duplicates or deletes, and after a file changes on disk.

## Next

- **[Content types](/docs/studio/projects/content-types)**: collections, their fields, entries and hold rules
- **[Pages, layouts, and components](/docs/studio/projects/pages-layouts-components)**: which kind of file you want
- **[Media](/docs/studio/projects/media)**: where every image, video, document and font is uploaded, replaced and deleted
