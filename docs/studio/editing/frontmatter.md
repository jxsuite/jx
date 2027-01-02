---
title: "Frontmatter and page metadata"
description: "Fill in titles, descriptions, social cards, and content-type fields on the Inspector's Page tab, then preview the head in Search appearance."
spec:
  - site-architecture.md#8.6
code:
  - packages/studio/src/panels/head-panel.ts
  - packages/studio/src/surfaces/panel-page.ts
  - packages/studio/src/panels/right-panel.ts
  - packages/studio/src/panels/seo-modal.ts
  - packages/studio/src/panels/structured-data.ts
  - packages/studio/src/surfaces/seo.ts
  - packages/studio/src/panels/frontmatter-fields.ts
  - packages/studio/src/panels/provenance.ts
---

# Frontmatter and page metadata

Every page carries information that isn't part of its visible text: a title, a description for search engines, an image for social shares. Content like a blog post adds fields such as a date, an author, or tags. This is the page's _frontmatter_, and Studio edits all of it as plain forms.

All of it lives in one place: the **Page** tab of the Inspector. The canvas shows only the page itself, so in Edit view a page opens at the top with nothing docked above it, and its settings are a click away in the Inspector whichever view you are in.

## The Page panel

The Page panel is the Inspector's first tab. Click it, press :kbd[⌘⇧1] (:kbd[Ctrl+Shift+1] on Windows/Linux), or select nothing on the canvas: the Inspector switches to Page on its own when the selection goes away, and back to the element you select next. The tab is named for what the open file is (**Page**, **Template**, **Component**, **Entry**, or **Document**), and its sections, top to bottom, depend on the file you have open:

![The Inspector's Page tab for a page, showing its Page, Template, Search & sharing and Advanced sections](https://jxsuite.com/content/docs/images/document-panel.png)

A component has no page settings of its own, because its title, search and social details come from the page it is placed on. Its **Component** tab says so, and **Edit tag and props** selects the component's root, where Element › Content edits its tag name and the defaults of the props it takes.

### Frontmatter

For a content page that belongs to a collection (a blog post, a product, a listing), this section lists the collection's fields, with required ones marked `*`. Each field gets a control that fits its type:

- Text fields, number fields, and date fields (dates as `YYYY-MM-DD`)
- On/off checkboxes
- A dropdown for fields with a fixed set of choices
- A media picker for image fields
- A list editor for list fields: one row per item, with **Add** below and a remove button beside each (a list of pictures gets the media picker on every row)
- An entry picker for a field that points at another collection, so you choose an existing entry instead of typing its id from memory

Any extra field already present in the file appears too, even if the collection doesn't define it. On a page, an extra list is one line with commas between the items; an item with a comma of its own is in double quotes, as in `"Smith, John", Jane`. Clearing a field removes it from the file entirely. Collections and their fields are defined in **[Content types](/docs/studio/projects/content-types)**.

### Page

The basics every page should have:

- **Title**: the browser-tab and search-result title.
- **URL**: the address the page is published at, which comes from where its file sits in `pages/`. To change it, rename or move the file.
- **Language**: the language this page is written in, as a tag such as `fr` or `es-MX`. Leave it empty to use the site's default, which the field shows. A site published in [several languages](/docs/framework/site/i18n) has no Language field, because each address sets its own.

A template has no Page section: its title never becomes a page's title.

### Template

The **Template** picker: keep the project default, choose a specific layout, or pick **None**; see **[Pages, layouts, components](/docs/studio/projects/pages-layouts-components)**. **Edit template** under it opens the layout the page is drawn in, so you can change the header or footer every page shares. A Markdown page keeps its choice as a `$layout` key in its frontmatter, and a JSON page on its root. If the template a page names has been deleted or moved, the picker marks it **(missing)** and says so, because the site will not build until you pick another.

### Search & sharing

What the page looks like in search results and when it is shared, with the **Search appearance** button beside the heading:

- **Description**: the summary search engines show under the title. A page has one description, and this field edits it wherever the page keeps it: a Markdown page's `description:` frontmatter key, or a description tag in the page's head. Because it is edited here, that frontmatter key is not listed again among the page's other fields.
- **Social image**: the picture on the card shown when the page is shared, picked from your media.
- **Hide from search engines**: asks search engines not to list the page, and leaves it out of the sitemap. It writes a `robots` meta tag with `noindex`.

### Advanced

The rest of what a page's head can say, which most pages never change:

- **Viewport**: leave the suggested default unless you have a specific reason not to.
- **Icon**: the small icon in the browser tab, picked from your media.
- **Social title**, **Social description** and **Social type**: the shared card's own wording, when it should differ from the page's title and description.
- **File**: where the page is stored.

### A collection's page

A page that gives every entry of a collection its own address (**Post page** under its collection in the Site panel) leads with **One page for every entry in Posts** instead of Page: its **URL pattern** (such as `/blog/:slug`, where each entry fills in `:slug`) and its **Template**. It has no Title row, because its title is each entry's.

**Fields you can place** follows: every field the collection defines, with what it holds (text, number, date, image, list), and **Body** when entries have one. Drag a field onto the page to place an element that shows it, such as a picture for an image field or the post's text for Body. It is drawn with the [entry you are previewing](/docs/studio/projects/browse#design-a-collections-page) and outlined with the field's name. To show a field in an element that is already there, select it and choose **From data…** in its content row.

### Custom Tags

The escape hatch for everything else that can live in a page's head: analytics, a verification token, a webfont. Pick a tag (`meta`, `link`, or `script`), type its attribute and value, and click the add button or press :kbd[Enter] in either field. Existing custom entries are listed with a remove button each (a structured-data block is listed by its Schema.org type, for example `BlogPosting`); before you add the first one the section says what it's for, with the add form right beneath. Most sites never need this section.

## Search appearance

**Search appearance** is a window of its own, and there are two ways in: the button beside the Page tab's **Search & sharing** heading (on a collection entry too, where the tab is titled **Entry**), and the command palette. Both open the same thing over the document you're working on.

The first thing it shows is not a form but two pictures of the finished page: a **Search result** preview (breadcrumb, title, description) and a **Social card** preview with its image, domain, headline and summary. Below them is the resolved-field list, then the warnings, and only then the controls that change any of it.

![Search appearance, open over a post: the search-result and social-card previews, the resolved fields, the warnings, and the fields that change them](https://jxsuite.com/content/docs/images/seo-modal.png)

Every field commits as you type, and the previews above redraw with it. That is the reason it is a window rather than a panel: the previews want the width, and a search result rendered a third of a column wide is not a preview of anything.

:::doc-note
**The previews show the merged head, not just what this page declares.** A page's metadata is layered: the project's own `$head`, then the layout's (every layout in the chain, outermost first, when one wraps another), then the page's, with the later layer winning key by key. The title follows the same idea: the page's own title, or the project name, or `Jx Site` if nothing supplies one. What the previews draw is the result, which is what a search engine or a chat app will actually see.
:::

### The resolved fields

One row per value that reaches the browser: Title, Description, Social title, Social description, Social image, Social type. Each row shows the merged value, a character count against the length at which that field gets cut (`47/160`), and a chip saying where the value came from.

The count is of **characters as you see them**: an emoji counts as one, a flag counts as one, and an accented letter counts as one however it was typed. That is not what `length` gives you in most tools: it counts a rocket as two and a flag as four, so a headline with three emoji used to report six characters of budget it had not spent. The count is not a measure of _width_, and deliberately so: a search result truncates on pixels, in a font the engine picks at a size it picks, and any number here claiming to predict that would be a guess wearing a measurement's clothes.

A value this page sets shows the ordinary set dot. A value it inherits is marked **inherited** and names its donor: _from Base_ for a layout (naming the layout in the chain that set the value), _from Site head_ or _from Site name_ for the project, _from the build_ for a value the build supplies on your behalf. The two chips that lead somewhere are clickable and open the setting in Project Settings; the layout and build chips are plain text, because the card has no verb for them.

That marking is the whole point. A page inheriting its description from the site is not a page missing a description, and until the preview said which was which, the two looked identical.

### The warnings

A named list, in plain language, of things that are wrong or absent. It is decided on the **merged** value, so a page that inherits a description is never told it has none. Among them:

- Nothing names a title, so the build ships `Jx Site`.
- No description reaches this page from the site, its layout, or the page itself, so a result row will show whatever text the engine picks instead.
- No `og:title`, `og:description`, or `og:image`: a shared link with no headline, no summary, or a text-only card.
- A field is longer than its budget, with the actual length: _Description is 187 characters; summaries are cut near 160._
- Project Settings names no site URL, so the build emits no canonical link and no `og:url`.
- A structured-data block is not valid JSON, which search engines ignore.
- A structured-data property is empty that the search engine requires for that type, such as an event with no start date, which Google's event results require.

:::doc-note
**These warnings also appear in Problems**, in the Bottom dock, filed the moment you open this window. Studio flags a page shipped with no description so it is caught even when this window is closed. Problems is where Studio keeps issues waiting to be fixed. Each row opens this window again.

There is a companion check for accessibility: **Check Accessibility** in the command palette reads the open document and files a Problem for each thing an author can fix, such as an image with no alt text, a control with no label, a skipped heading level, a link that reads "click here", a duplicate id. Every row names the WCAG criterion it comes from. It also always files two rows saying what it could **not** check: color contrast and target size are properties of the built page in a browser, not of the document, so a report that stayed silent about them would read as a clean bill it has no way to give.
:::

- A `<title>` element inside `$head` is discarded, because the build writes the title from the document's own title property.

When there is nothing to say, it says that too: _Nothing to flag — every previewed field resolves to a value._

:::doc-tip
**There is no score.** Counters and named warnings only. A single number out of a hundred adds unrelated facts together into a verdict, and the verdict is what ends up being optimized; a count beside a limit and a named consequence tell you the same thing without ranking anything.
:::

### The fields themselves

Under the warnings are the controls, in three groups. The first two are named after the preview each one feeds. **Search result** holds **Description**, **Viewport** and the **Icon** picker; **Social card** holds the four OpenGraph fields. They're grouped because they collide: Open Graph has its own Title, Description and Image, and in one flat column "Description" named two different fields.

These edit exactly what the Page panel's Search & sharing and Advanced sections edit: the same values, from wherever you happen to be working.

### Structured data

The third group, **Structured data**, writes the facts search engines read to describe a page as a thing: an article with an author and a date, an event with a place and a start time, a product with a price. It is one block of Schema.org data in the page's head, which the build writes into the page as JSON-LD.

Pick a **Type**: Article, Blog post, News article, Event, Local business, Organization, Person or Product. The group then draws that type's common fields, and the objects nested inside them (an author, an offer, a venue and its address) are built for you with the type they need. Every field takes plain text or a template string, so a post template can use `${state.post.data.title}` as its headline. Image fields have Upload and Browse like the Icon. Choosing **None** removes the block, and Undo brings it back.

The form edits the first block whose type it offers and never discards anything it cannot draw. Properties with no field, such as `sameAs`, stay as written and are listed under the fields as kept; every other structured-data block on the page, and every block the page inherits from the site or its layout (named with where it comes from), is listed but not edited here. To remove one of those, use **Custom Tags** in the Page panel.

:::doc-note
On disk, all of this lives at the top of the page's own file, in a small labeled block above the content: the frontmatter. That's why metadata travels with the page: copy the file and everything comes along, and any text editor can read it.
:::

## Next

- Edit a whole collection's frontmatter at once in **[Grid mode](/docs/studio/editing/grid)**
- Define collections and their fields in **[Content types](/docs/studio/projects/content-types)**
- How the three layers merge, and what the build adds, in **[SEO and metadata](/docs/framework/site/seo)**
