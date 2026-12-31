---
title: "Tutorial: a blog with content collections"
description: "Give a Jx site a blog in Studio: define a posts content type, create entries, bulk-edit them in Grid mode, and list them on a page with a repeater."
---

# Tutorial: a blog with content collections

In this tutorial you give your site a blog the structured way: a `posts` content type with a field schema, three entries created from it, a round of bulk editing in Grid mode, and a Blog page that lists every post from live data. Add a fourth post next month and the page updates itself.

![The Blog page on the canvas, listing three post cards with titles, dates, and descriptions](https://jxsuite.com/content/docs/images/blog-finished.png)

**About 20 minutes.** Before you start:

- Have a project open in Jx Studio. **[Your first project](/docs/start/first-project)** gets you there.
- Knowing your way around the canvas and panels helps; **[Tutorial: your first interactive component](/docs/start/first-component)** is the gentlest way in, but isn't required.

## 1. Create the posts content type

A content type is your CMS schema: where a collection's entries live, and what fields each one carries.

1. Open the **Settings** menu in the Command Bar and pick **Open Project Settings › Content Types**. (:kbd[⌘K] and `>Open Project Settings` gets you to the same place.)
2. Click **New content type** at the bottom of the type list.
3. Type `Posts` and click **Create**.

![The Content Types section with the new posts type selected and its empty field schema](https://jxsuite.com/content/docs/images/blog-content-type.png)

You should see the new type selected, named `posts`, with a matching source folder (`content/posts/`) and an empty field schema ready to fill.

:::doc-tip
**Add new › Collection** (:kbd[⌘N]) does steps 1 and 2 in one go, from a set of common fields, and can create the page each post opens at as well. This tutorial builds the type by hand so you see every part of it. See **[Content types](/docs/studio/projects/content-types#create-a-content-type)**.
:::

## 2. Give it fields

Add three fields. For each one, click **Add Field**, type the name, pick its type, and click **Add**:

1. `title`, type **string**, with the **Required** switch on.
2. `date`, type **string**, format **date**, so entries get a proper date field.
3. `description`, type **string**.

![The posts type with title, date, and description rows in its field schema](https://jxsuite.com/content/docs/images/blog-schema-fields.png)

You should now see three field rows in the schema. These become the form every post fills in. Leave **Source** and **Format** as they are, and close Settings. Everything else the builder can do, from nested fields to references between types, is in **[Content types](/docs/studio/projects/content-types)**.

## 3. Create your first post

1. Press :kbd[⌘N] to open **Add new** (in a browser, :kbd[⌘⌥N]).
2. Choose **Entry** in the list on the left. It appears now that your project has a content type, and **Posts** is already picked as its collection.
3. Type `Hello World` and click **Create entry**.

![The Content workspace showing a collection as cards with live previews, with the Collections panel on the left](https://jxsuite.com/content/docs/images/mode-manage.png)

Studio creates `content/posts/hello-world.md` with the title filled in from the name you typed. **date** and **description** stay empty until you fill them. Studio then opens it in the [Content workspace](/docs/studio/projects/browse), where **Posts** is now listed in the Collections panel on the left.

## 4. Fill it in

The post opens on the canvas, inside your site's template: the banner above it says the text is yours to write and the layout is locked. Its fields are on the right, in the Inspector's **Entry** tab:

1. Check that **title** says `Hello World`.
2. Pick today in the **date** field.
3. Give **description** a sentence: `The first post on my brand-new blog.`

Then click into the page below and write a paragraph or two of body text.

![Jx Studio editing markdown content inline with a WYSIWYG editor](https://jxsuite.com/content/docs/images/mode-edit.png)

You should see the fields filled in and your words on the page. See **[Write an entry](/docs/studio/projects/browse#write-an-entry)** for the rest of the Entry tab.

## 5. Add two more posts

Repeat step 3 twice, naming them `Grid mode rocks` and `Hello again` (or anything you like). This time skip the other fields on purpose; you'll fill them in bulk next.

You should now have three entries under **Posts** in the Collections panel, two of them with nothing but a title.

## 6. Open the collection as a grid

Editing entries one file at a time doesn't scale, so Studio can open the whole collection as a spreadsheet:

1. Click **Posts** in the Collections panel, then click **Edit in grid** in the toolbar above the list. (The same action is on the right-click menu of the `content/posts` folder in the Files panel, as **Edit Collection in Grid**.)
2. The grid opens in the Content workspace, beside your posts. A view you save there is listed under **Posts** in the Collections panel next time.

![The posts collection open in Grid mode, one row per entry with title, date, and description columns](https://jxsuite.com/content/docs/images/blog-grid.png)

You should see one row per post and one column per schema field, with the **Path** column pinned at the left, and your two blank rows plain to see.

## 7. Fill in the blanks and save

1. The titles are already filled in. Double-click each empty **date** cell and pick a day. Cells are typed, so **date** cells give you a date field.
2. Fill in the **description** cells the same way. Edited cells are highlighted, and nothing touches your files yet.
3. Click **Save**, which counts your pending changes, or press :kbd[⌘S] (macOS) or :kbd[Ctrl+S] (Windows/Linux).

Studio writes every change in one batch and reports what saved. Ranges, fill-down, and find & replace are covered in **[Grid mode](/docs/studio/editing/grid)**.

:::doc-note
Saving a collection row rewrites that file's frontmatter block, which is exactly what fills in your blank entries here.
:::

## 8. Create the Blog page

1. Press :kbd[⌘N] to open **Add new** again (in a browser, :kbd[⌘⌥N]), keep **Page**, type `Blog` and click **Create page**. Studio writes the page and opens it at your site's `/blog` address.
2. In the **View** control on the pane's context bar, click **Design**.

You should see the new page on the design canvas, with only its heading, once per breakpoint.

## 9. Design one post card

Design a single card, which the repeater will copy per post:

1. Click **Insert** on the Navigator rail. With nothing selected, click the **Article** card in the **Layout** section.
2. With the article selected, click the **Heading 3** card, then the **Paragraph** card twice. Each new element lands inside the selection.
3. Select each of the three in turn and give it placeholder text via **Text Content** in the Inspector's **Content** view: `Post title`, `A line about the post.`, and `2026-01-01`.

![The design canvas with one article card holding a heading and two placeholder paragraphs](https://jxsuite.com/content/docs/images/blog-card.png)

You should see one plausible-looking post card on the canvas. Style it as much or as little as you like; **[Design mode](/docs/studio/design)** covers the tools.

## 10. Query the collection from state

The page needs the posts as data it can render:

1. Click **Data** on the Navigator rail to open the **Data** panel, then click the **+ Add…** picker.
2. Pick **ContentCollection**, listed with the sources your project's imports and extensions provide.
3. Rename the new entry to `posts` (type the name and press :kbd[Enter]).
4. Set **Content Type** (`contentType`) to `posts`, and add a **Sort** rule on the `date` field with order `desc`, so the newest post lists first.

![The Data panel editing a ContentCollection entry with Content Type posts and a date sort rule](https://jxsuite.com/content/docs/images/blog-collection-state.png)

Open the **Data** panel and you should see `posts` worth `Array(3)`, which is your three entries, live. Filters, limits, and the other sources are covered in **[Data sources](/docs/studio/logic/data-sources)**.

## 11. Repeat the card for every post

1. Right-click the article, on the canvas or in **Outline**, and choose **Repeat…**.
2. In the dialog, set **Items Source** to `posts`.
3. Click **Create Repeater**.

![The Repeat dialog with posts chosen as the items source](https://jxsuite.com/content/docs/images/blog-repeat-dialog.png)

Your card is now the repeater's _template_, marked **↻** in Outline. On the design canvas it is drawn once for each post, so you see three. Everything about repeaters lives in **[Repeaters](/docs/studio/design/repeaters)**.

## 12. Bind the card to each post's fields

Inside the template, each post's data is in scope:

1. Double-click the heading, select the placeholder text, and delete it.
2. Click **Insert dynamic tag** on the floating toolbar and pick **Title**. A live placeholder lands in the text.
3. Do the same for the two paragraphs: **Description** and **Date**.

![The Insert dynamic tag list open over the card's heading, offering the post's fields](https://jxsuite.com/content/docs/images/blog-insert-data.png)

Each text now holds a placeholder that fills itself from the current post. (A collection entry's schema fields live under `item.data`; **Whole item** and **Row number** are in the list too.)

## 13. Check and save

The canvas already draws the list: the card you designed is repeated once per post. Switch the **View** control to **Edit** to read the page as one column.

![The page in Edit, the single card drawn as three post cards with real titles, dates, and descriptions](https://jxsuite.com/content/docs/images/blog-preview.png)

You should see three cards, newest first, each filled in from its own post. Click into any of them to edit the card they share. Switch the **View** control back to **Design**, then save your open documents with :kbd[⌘S] / :kbd[Ctrl+S]. When you're ready, publish the lot from the **Publish** workspace's **Review changes** (:kbd[⌘5]). See **[Source control](/docs/studio/publish/source-control)**.

![The publish card in Review changes: the destination, the summary and the publish button](https://jxsuite.com/content/docs/images/git-commit.png)

## Give each post its own page

The listing links nowhere yet, and that's deliberate: one page per post is the job of a _dynamic page_, a single page file with a parameter in its name (like `[slug]`) that the build expands into one page per entry of the collection. That wiring lives in the page's own format rather than a Studio panel today; **[Routing](/docs/framework/site/routing)** shows the exact file, and **[Content collections](/docs/framework/site/content-collections)** covers looking up "the entry this URL names". Once a dynamic page exists, Studio meets you halfway: opening it puts a picker per URL parameter in the context bar's **resolving with** popover, so the canvas draws a real post instead of a placeholder.

## What you built

A complete content pipeline, end to end:

- A **content type** (`posts`) gives you schema-backed entries with one-click creation from **New post** in the Content workspace.
- **Three entries**, edited both one at a time (the Inspector's **Entry** tab) and in bulk (**Grid mode**).
- A **ContentCollection** state entry is the collection as live, sorted data on a page.
- A **repeater** whose template binds `item.data` fields is one designed card, rendered per post.

:::doc-note
On disk this is all plain files: your types in the `content` section of the project file, one file per post in `content/posts/`, and the Blog page holding the query and the repeater. The formats are documented in **[Content collections](/docs/framework/site/content-collections)** and **[Lists](/docs/framework/concepts/lists)**.
:::

## Next steps

- Turn the post card into a reusable component with **[Working with components](/docs/studio/design/components)**.
- Add an author type and point posts at it with a **reference** field: **[Content types](/docs/studio/projects/content-types)** and **[Relationships](/docs/framework/site/relationships)**.
- Give posts their own pages with a dynamic route, described in **[Routing](/docs/framework/site/routing)**.
- Publish it, following **[Publish](/docs/studio/publish)**.
