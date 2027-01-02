---
title: "Content types"
description: "Define content types in Jx Studio (a source folder, a format, and a field schema), then create seeded entries and edit their fields as a form."
code:
  - packages/studio/src/create/add-new.ts
  - packages/studio/src/settings/contributed-section.ts
  - packages/studio/src/settings/schema-field-ui.ts
  - packages/studio/src/content/entry-model.ts
  - packages/studio/src/content/referrers.ts
  - packages/studio/src/content/entry-editor.ts
  - packages/studio/src/surfaces/entry-editor.ts
  - packages/studio/src/content/entry-open.ts
  - packages/studio/src/content/entry-inspector.ts
  - packages/studio/src/surfaces/entry-inspector.ts
  - packages/studio/src/content/writing-banner.ts
  - packages/studio/src/surfaces/writing-banner.ts
  - packages/studio/src/content/entry-fields.ts
  - packages/studio/src/content/field-data.ts
  - packages/studio/src/content/record-entry.ts
  - packages/studio/src/ui/schema-form.ts
  - packages/studio/src/content/entry-commands.ts
  - packages/studio/src/content/collection-match.ts
  - packages/studio/src/browse/library-model.ts
  - packages/studio/src/browse/library-pane.ts
  - extensions/parser/src/Content.class.json
---

# Content types

Content types are your site's CMS schema. Each one describes a collection (blog posts, team members, projects) by naming the folder its entries live in, the file format they use, and the fields every entry carries. Once a type exists, Studio can create entries against it and draw their fields as a form.

The builder is a section of [Project settings](/docs/studio/projects/settings), listed under **Integrations** because the parser extension contributes it. Pick **Open Project Settings › Content Types** from the **Settings** menu in the Command Bar. You can also press :kbd[⌘K] and type `>Open Project Settings`, or use the **⬢ menu** in the Command Bar, then choose **Content Types** from the section list: the section opens with one sentence on what a content type is, your types are listed on the left, and selecting one opens its editor on the right. Like every other section, what you change here is written to the project file as you make it.

![The Content Types section with a type selected and its field schema open in the builder](https://jxsuite.com/content/docs/images/content-type-builder.png)

## Create a content type

The quickest way is **Add new** (:kbd[⌘N], or :kbd[⌘⌥N] in a browser): choose **Collection** and type a name such as `Recipes`.

- **Each recipe has** offers the fields most collections start with: **Title**, **Image**, **Rich text** (the entry's body, when your project writes Markdown), **Date**, **Tags**, **Number** and **Link**. Title, Image and Rich text start chosen; click a chip to add or drop it. You can change the fields here afterwards.
- **Give each recipe its own page** (on by default) also creates the page every entry opens at, `/recipes/:slug`, using the template you pick. It is the same page a blog starter ships: the entry's title, image and body, bound to whichever entry the address names.

**Create collection** adds the `recipes` type to the project file, a `content/recipes/` folder with a first entry, and the page `pages/recipes/[slug].jxn`. The dialog says all of that before you click. If no extension that reads content is turned on yet, Studio also turns one on (installing it first), so the page can show its entries.

You can also start a type here, from scratch:

1. Click **New content type** at the bottom of the type list.
2. Type a name ("Blog Posts" becomes `blog-posts`) and click **Create**. A type's name is part of a web address, so accents are dropped ("Straße" becomes `strasse`) and a name needs at least one Latin letter or digit.

The new type starts with a matching source folder (`content/blog-posts/`) and an empty field schema, and is selected ready to edit.

## Source and format

- **Source**: the project folder entries are read from. The default matches the type's name; change it to point anywhere inside your project.
- **Format**: the file format entries use, by name (for example Markdown or Csv). Leave it empty and the format is worked out from each file's extension.

## Build the field schema

The fields you add here become the form every entry fills in. Each field row has:

- A **name**: click it to rename. See [Rename, delete and reorder fields](#rename-delete-and-reorder-fields) for what happens to entries.
- A **type**: string (text), number, boolean (yes/no), array (a list), object (a group of sub-fields), or reference.
- A **format** for string and array fields (**image**, **date**, or **color**), which upgrades the field's editor: image fields get the [media picker](/docs/studio/projects/media), date fields a date, and so on.
- A **Req** toggle marking the field as required.

An **object** field opens a nested area where you add sub-fields the same way. A **reference** field gets a **Target** picker naming another content type, which is how a post points at its author. A new reference field points at the first content type until you choose another. The trash icon deletes a field.

## Rename, delete and reorder fields

The **up** and **down** arrows on a field's row move it, by mouse or keyboard. The entry form draws fields in that order, after the title field.

An entry keeps each value under the field's name, so Studio checks your entries before a rename or a delete:

- **Renaming** a field that entries hold a value for asks first, and says how many. **Rename and move values** rewrites those files to the new name. **Rename only** leaves them, and their values stop showing. An entry open with unsaved changes or being edited with others, or one that already has a value under the new name, is left alone and named in the message.
- **Deleting** such a field asks first. The values stay in the files.
- An entry file that cannot be read is not counted, and Studio says which.
- A collection kept in one file, such as a CSV, is not rewritten: rename its column there too.

Pages and templates that show a field by its old name are not changed.

:::doc-tip
No field name is special. To give a collection a draft workflow, name a field and write a [hold rule](#holding-entries-back) for it.
:::

## Rename or delete a type

With a type selected, edit its name in the editor's header to rename it, or click the trash icon beside the name to delete it. Deleting the type does not delete the entry files in its source folder.

## Create an entry

Open **Add new** (:kbd[⌘N], or **New menu** in the [Content workspace](/docs/studio/projects/browse) with the collection showing), choose **Entry**, pick the collection, and type a name such as `Spring menu`. Studio writes `content/menus/spring-menu.md` and opens it where it is written: a Markdown entry on the canvas inside its template, with its fields in the Inspector's **Entry** tab ([below](#edit-an-entrys-fields)); a JSON entry in the entry form. Entries then appear in the Content workspace under their collection.

Two things make an entry different from a blank file: it is named with the collection's **own extension**, so the entry is actually matched by the collection it was created in, and its fields are **seeded from the schema**, so it is valid the moment it exists rather than being a pile of absent required fields. When the schema has a `title`, it starts as the name you typed.

**The Files tree knows about this too.** Right-click a content type's folder and choose **New File…**: because that folder belongs to a collection, you get the New Entry flow (the collection's extension and the seeded fields, opened where the entry is written) rather than a blank document. In a **subfolder** of it the format picker is locked to the collection's extension instead, because a document there is still one of its entries but the images and notes beside them are not; the picker's **Other…** row still creates those. What it will not accept is a document of a different format, which the collection would discover as an entry it cannot read.

A **localized** collection (a `{locale}` in its source) keeps one folder per language, so Add new asks which **Language** the entry is written in. It starts on the language you are [working in](/docs/studio/interface/languages#work-in-one-language) (or the language of the entry you are writing, from **+ New** in the entries list), else on the site's default, and the entry is saved in that language's folder: `content/exhibitions/fr-CA/night-tide.md`.

In a multilingual project a new **Collection** is localized too, with **One folder per language** checked: its source is `./content/<name>/{locale}`, its first entry goes in the default language's folder, and with **Give each item its own page** on it gets a template page in every language (`pages/<name>/[slug].jxn`, `pages/fr-ca/<name>/[slug].jxn`, and so on), each drawn in its language's own template when your project has one named for the language (`layouts/fr-ca.jxn`). Uncheck it for a collection whose entries are the same in every language, which is then served under every language's URLs.

An entry is also not something you can convert: **Convert Format…** is not offered inside a content type's folder, in either direction. Changing the format of one entry would remove it from the collection; the collection's format belongs to the type, and you change it here.

Seeded means:

- a field that declares a **default** gets that default;
- a **required** field with no default gets its type's empty value: `""`, `0`, `false`, `[]`, or `{}` for an object;
- an **optional** field with no default is left out of the file. The form still draws a row for it, because the form draws the schema, not the file.

## Edit an entry's fields

Open an entry from the [Content workspace](/docs/studio/projects/browse), or right-click it in the Files tree and choose **Open Entry** (the row is offered only for a file that belongs to a collection). Where its fields appear depends on whether it has a body:

- **An entry with a body** (a Markdown post) is written on the canvas inside its collection's page, and its fields are the Inspector's **Entry** tab (a field the page shows, such as the title or a picture, can also be changed where the page draws it), beside its status, the URL its page publishes it at (with a **Search appearance** button beside it), and the file it is stored in. A page that lists the entries it publishes (`$paths.values`, as a taxonomy page does) gives a URL only to those; the Entry tab of any other entry says it is not published. See **[Write an entry](/docs/studio/projects/browse#write-an-entry)**.
- **An entry that is only fields** (a JSON entry) opens in the **entry form**, on the same tab, so :kbd[⌘Z] and :kbd[⌘S] behave as they do anywhere else.
- **A record of a CSV collection** (one row of its file) opens in the same entry form, headed by its place in the file with **Previous** and **Next**. Its fields are written into the file's own grid, so :kbd[⌘S] saves the file and only the cells you changed are rewritten. See **[A collection stored in one file](/docs/studio/projects/browse#a-collection-stored-in-one-file)**.

Both are the same form: your schema, drawn as one control per field, the title field first and the rest in the order the schema declares them.

- **Where the fields live depends on the format.** A Markdown entry keeps them in frontmatter above its body; a JSON entry _is_ its fields, with no body to separate. The form is identical either way, so you should not be able to tell from using it which shape the file has.
- **A key the type does not declare is a field too**, after the declared ones, with the control its value calls for. It stays in the form while the entry is open, even once emptied.
- **The field's type and format choose the control.** Text, numbers, yes/no switches, dates, colors and the [media picker](/docs/studio/projects/media) for image fields. An image stored as an object (`featuredImage: { src, alt, width, height }`, as a site imported from WordPress keeps one) gets the media picker too, over its `src`, with its alt text as a field of its own. Picking a new picture keeps the alt text and drops the old picture's width and height.
- **A list is one row per item.** A list of text, numbers or choices (`categories`, `tags`) is a row for each item, with **Add** below and a remove button beside each; a list of pictures (a gallery) gives every row the media picker. Clearing an item's text keeps its row until you remove it. A CSV collection's list column works the same way, and its cell in the grid shows the change.
- **A reference field is a picker**, listing the entries of the collection it targets, so pointing a post at its author is a choice from a list, not an id you have to remember.
- **A required field the file does not have** is marked "Required — this entry does not have one." A required field that is present but empty is not an error: you have not done anything wrong by not having typed it yet.
- **A value that is not right says why** under its field: a link needs a full web address, an email field an email address, and an object typed as JSON has to be valid JSON. Text that is not valid JSON stays in the field, marked as not saved, until you fix it.
- **Deleting or renaming an entry that others point at warns you first**, naming the entries whose reference fields hold its id. After a rename, Studio offers to **Update references**, which rewrites those fields. A record in a one-file collection, or an entry open with unsaved changes, is left for you and named. Nothing is offered while another entry in that collection, such as a translation, still has the old name.
- **Edits are ordinary document edits.** :kbd[⌘S] saves, :kbd[⌘Z] takes one back, and a collaborator sees the change as they would any other.
- **Saving changes only what you edited.** Every frontmatter field you did not touch is written back exactly as it was in the file: its quotes (`"717-669-8739"`), a value wrapped over several lines, a `|` block, comments. The body keeps its own emphasis and list markers (`_emphasis_` stays `_emphasis_`), so a one-word edit is a one-line change in your version history.

Open a file that belongs to no collection and the form says exactly that, and offers a button through to the Content Types section rather than drawing an empty form.

A Markdown entry's frontmatter is reachable while you write it on the canvas, too, from the Inspector's **Entry** tab, the one place an entry's fields are edited (the canvas shows only the writing banner above the entry). See **[Frontmatter and page metadata](/docs/studio/editing/frontmatter)**.

## Holding entries back

A collection's `hold` rules say what keeps an entry out of a production build, in your own fields and your own words. Studio has no built-in idea of a draft: `draft: true` means nothing until a rule says so. Write rules in the type's **hold** option in the Content Types section, each with a label and a JSON condition, or in the project file. See **[Holding entries back](/docs/framework/site/content-collections#holding-entries-back)** for the format, including publishing on a date.

A collection with rules shows each entry's state:

- the matching rule's label, or **Published**, as a pill on the document's tab, so the state is visible while you are looking at the tab strip and not only while you are looking at the form;
- the same state on the Inspector's **Entry** tab, and on the Content home's rows.

A rule on one field equal to `true`, such as `{ "label": "Draft", "when": { "draft": true } }`, is also a switch you can flip:

- a switch with that label in the Inspector's **Entry** tab and in the entry form's header;
- the **Set Hold** command (:kbd[⌘K], **Set Hold**, then **on** or **off**), which writes the field on the open entry;
- the field's column moved to just after **Path** in the collection's grid: right-click the collection's folder in the Files panel and choose **Edit Collection in Grid**. See **[The grid](/docs/studio/editing/grid)**.

A rule on a date or on a list of values has no switch, because there is no single other state to flip to. Edit its field in the form, and the state follows.

**Include Held Entries** (:kbd[⌘K], **Include Held Entries**, **on** or **off**) sets whether a collection's grid includes entries a rule holds. The Content home always lists every entry, with its state. It is one setting for the whole project rather than one per list: whether you want them in view is a fact about what you are doing, not about any one list.

A collection with no rules shows none of this: painting "Published" on entries of a project that never defined the state would be inventing one.

:::doc-note
A held entry still renders on the canvas and in **Open in Browser**, because you are the one writing it. It is `jx build` that leaves it out, and pages, routes, search, feeds and the sitemap all agree.
:::

:::doc-note
Studio stores your types in the `content` section of the project file, one entry per type, recording its `source` folder, `format`, and field `schema`. Pages query these collections to list and display entries; see [Site architecture](/docs/framework/site). Options that choose which files are entries, or say where each one is routed, are covered in [Content collections](/docs/framework/site/content-collections).
:::

## Next

- **[The Content workspace](/docs/studio/projects/browse)**: where entries are listed, created and written
- **[Project settings](/docs/studio/projects/settings)**: the rest of the configuration document
