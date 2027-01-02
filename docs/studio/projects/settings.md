---
title: "Project settings"
description: "Project settings in Jx Studio: a workspace over the project file, grouped into General, Integrations and Advanced, reachable from every workspace."
spec:
  - studio.md#8.6
  - studio.md#9.4
  - studio.md#17
  - studio.md#22.9
  - studio.md#20.5
code:
  - packages/studio/src/tabs/project-config.ts
  - packages/studio/src/settings/settings-document.ts
  - packages/studio/src/settings/settings-workspace.ts
  - packages/studio/src/panels/settings-menu.ts
  - packages/studio/src/settings/format-section.ts
  - packages/studio/src/format/convert-project.ts
  - packages/studio/src/format/convert-project-flow.ts
  - packages/studio/src/settings/section-registry.ts
  - packages/studio/src/settings/project-sections.ts
  - packages/studio/src/settings/general-settings.ts
  - packages/studio/src/settings/contexts-section.ts
  - packages/studio/src/settings/head-editor.ts
  - packages/studio/src/settings/locales-section.ts
  - packages/studio/src/settings/defs-editor.ts
  - packages/studio/src/settings/dependencies-editor.ts
  - packages/studio/src/settings/extension-sections.ts
  - packages/studio/src/settings/extensions-section.ts
  - packages/studio/src/settings/extension-rows.ts
  - packages/studio/src/settings/extension-commands.ts
  - packages/studio/src/panels/settings-pane.ts
  - packages/studio/src/surfaces/settings-pane.ts
  - packages/studio/src/surfaces/settings-overview.json
  - packages/studio/src/surfaces/settings-overview.ts
  - packages/studio/src/surfaces/settings-contexts.json
  - packages/studio/src/surfaces/settings-contexts.ts
  - packages/studio/src/surfaces/settings-head.json
  - packages/studio/src/surfaces/settings-head.ts
  - packages/studio/src/surfaces/settings-locales.json
  - packages/studio/src/surfaces/settings-locales.ts
  - packages/studio/src/surfaces/settings-rawjson.json
  - packages/studio/src/surfaces/settings-rawjson.ts
  - packages/studio/src/surfaces/settings-extensions.json
  - packages/studio/src/surfaces/settings-extensions.ts
  - packages/studio/src/surfaces/settings-packages.json
  - packages/studio/src/surfaces/settings-packages.ts
  - packages/studio/src/surfaces/settings-defs.json
  - packages/studio/src/surfaces/settings-defs.ts
---

# Project settings

Everything that applies to your whole site rather than one page (its name and address, its languages, its extensions, its packages) lives in your project's configuration, the project file at the root of the project: `project.jxn`, written in [Jx Notation](/docs/framework/concepts/jxn-files#a-project-file), or `project.json` in a project created before that was the default. **Project settings** is the workspace that edits it. It takes the whole window, so a section with a list and an editor side by side, such as Content Types, has room for both, and **Back** at its top returns you to the workspace you opened it from.

Open it from the **Settings** menu at the right of the Command Bar: **Open Project Settings**, whose submenu lists every section in the order Project settings lists them, with a divider where each group starts, so you can land on the one you want. It is also on :kbd[⌘⇧,], on :kbd[⌘K] as **Open Project Settings**, and in the **⬢ menu** in the Command Bar. Every link elsewhere in Studio that names a section, such as **Manage contexts…** or a content type's **Fields**, opens it on that section. (:kbd[⌘,] is the other half of the pair: **Preferences**, which configures the app rather than this project.)

Project settings has no tab in the Command Bar's row of workspaces, because you visit it rather than work in it: while it is open none of the five tabs is selected, and clicking any of them leaves.

![Project settings open on the Overview section, with the grouped section list on the left](https://jxsuite.com/content/docs/images/settings-document.png)

## Finding your way around

The sections are listed down the left in three groups:

- **General**: Overview, Locales and Document format, the things every site sets.
- **Integrations**: Extensions, and every section an extension adds, such as Content Types, Data Tables, Authentication, Connections, Site Search and Feeds.
- **Advanced**, marked _For developers_: Contexts, Site head, Data Shapes, Packages and Source. Most sites never need them.

Click a section to show it, or reach a group's list with :kbd[⇥] and walk it with :kbd[↑] and :kbd[↓]. Each group is one stop for :kbd[⇥], so moving from General to Advanced is two presses. Project settings opens with the keyboard on the section you are looking at, and it remembers that section: open it again later in the session and you land where you left off.

**Back to Design** (or whichever workspace you came from) at the top left takes you back there. If Studio reopened straight into Project settings, it goes to Design.

:::doc-note
Under the list, **Moved** names what used to be here and where it went: **Colors and fonts** to the **Variables** view of the **Styles** workspace, **Hosting and domain** to **Publish › Hosting**, and **head and SEO defaults** are also on the **Page tab** in Design (they are still editable under **Advanced › Site head**). Each one's button takes you there; the Page tab button also opens the Inspector on its Page tab. The build adapter's picker is there, under **How it is built**.
:::

## Changes save as you make them

There is no Save or Apply button, because there is nothing to confirm: every section writes the project file the moment a change is complete, such as when you leave a field or flip a switch. :kbd[⌘S] (:kbd[Ctrl+S]) also saves the field you are still typing in. Reloading or closing the window while you are typing asks you to confirm before leaving, and saves the setting you were changing. A name still in an add box, such as a new package or variable, is not added.

- **A failed write is visible.** If the file cannot be written (a read-only project, a full disk, a backend that has gone away), the change is not quietly dropped. Studio raises a problem naming the file in the [Problems list](/docs/studio/interface/problems-and-progress).
- **An edit that changes nothing writes nothing.** Re-committing a field's existing value leaves the file untouched, so your project's diff only ever shows what you actually changed.
- **An edit that changes one field changes one line.** The file is written back in the layout it was read in, the same way [every document is saved](/docs/studio/interface/tabs#studio-saves-only-when-you-do), so a `project.json` your formatter keeps tidy stays tidy through a settings change, and a `project.jxn` keeps every comment. When the [assistant](/docs/studio/ai/chat) rewrites the project file, the layout it wrote is the one the next settings change keeps. Its rewrite is not an undo step: the tab's history starts again from what it wrote.
- **A section that cannot be shown says so.** If a section fails to load, Project settings says which one and why in the space the section would have used, rather than showing an empty column.

:::doc-tip
The project file is also a document you can open: **[Project Styles](/docs/studio/design/stylebook)** in the Styles workspace edits its element defaults (the **Elements** view) and its [design tokens](/docs/studio/design/tokens) (the **Variables** view), and its **Code** view shows the raw file. While that tab is open, a change made here is a step in its history, so :kbd[⌘Z] in that tab takes it back. In Project settings itself :kbd[⌘Z] reaches only the text field you are typing in: to take back a change it has already saved, undo from that tab.
:::

## Overview

What the site _is_:

- **Site Name**: what the site is called. This is the name you gave it when [creating the project](/docs/studio/projects/create), and this is where you change it afterwards. It can't be left blank.
- **Description**: one or two sentences about the site, used by search engines and link previews. Studio stores it as the site-wide `<meta name="description">` tag, so it also shows up in the **Site head** section; clearing it here removes the tag.
- **Production URL**: where the published site lives, as a full address starting with `http://` or `https://`. Sitemap generation is switched on by having one, and absolute links are built from it. Clearing the field turns the sitemap back off.
- **Default template for new pages**: the template a page is drawn in when it doesn't name its own, and the one **Add new** starts a new page in. Choose **None** to draw such pages with no template.
- **Favicon**: the site-wide `<link rel="icon">` tag, so it also shows up in the **Site head** section. Click **Upload Favicon** and pick an image; Studio saves it in `public/` (as `favicon.svg`, `favicon.png` or whatever its type is) and points the tag at it. The current icon shows beside the button.
- **Global Styles**: **Go to Styles** switches to the Styles workspace (:kbd[⌘4]), where the CSS variables and default element styles live with the canvas beside them. See **[Project Styles](/docs/studio/design/stylebook)**.

A value the section refuses (a blank name, an address that isn't a full URL) is reported under the control that caused it, and the stored value stays as it was.

## Locales

The languages this site is published in. Add a [BCP 47](https://www.rfc-editor.org/info/bcp47) tag (`fr-CA`, `ar`, `de`), pick which one is the default, and choose whether the default language's pages sit at the bare URL (`/about`) or under a prefix like every other (`/en/about`).

Tags are checked as you type by the same parser the build uses, so a tag this field accepts is one that builds: `en_US` is refused here rather than discovered later. Declaring a second language is what turns on every other language surface in Studio. See **[Languages](/docs/studio/interface/languages)**.

**URL Routing** has a third choice, **Publish each locale at its own origin**, for a site whose languages each live on a domain of their own (`example.com`, `es.example.com`). Each language's row then gets an **Origin** field; type the origin and press Enter or leave the field to save it. Clearing a field removes that origin, and removing a language removes its origin with it. Switching to another routing choice takes the origins out of your project file, because the build refuses them under any other choice; switch back before you leave Settings and they come back. Choosing this routing doesn't move any pages: every language's pages, your default language's included, have to be in their own folder (`pages/en/`, `pages/es/`), and the build names each page still sitting directly in `pages/` as an error. Anything the build would refuse, such as a language with no origin, an origin with a path, or two languages on one origin, is said under the picker in the build's own words. See [one origin per language](/docs/framework/site/i18n#one-origin-per-language).

## Document format

Which notation new pages, templates and components are written in: **Jx Notation** (`.jxn`) or **JSON** (`.json`). A project that has never chosen uses Jx Notation. The choice is saved as `defaults.format` in the project file and changes only what you create from now on. Both notations are read everywhere, so a project can hold a mixture.

Under the picker, a sentence says how the project's documents divide, such as _12 documents are JSON and 3 are Jx Notation_. When some are not in the chosen notation, a button offers to convert them: **Convert 12 documents to Jx Notation…**. This is how you upgrade a project from JSON.

The conversion covers the pages, templates, components and the project file (`project.json` becomes `project.jxn`), and leaves content collection entries, class definitions and schemas alone. Empty elements left by pasting from Word, such as `<o:p></o:p>`, are removed. Before anything changes, Studio checks every file and tells you what will happen: how many will convert, any it will skip and why, and that every reference to a converted file is rewritten. The original files are not kept, so commit first and the whole conversion becomes one change you can revert.

:::doc-warning
Converting renames files. If other branches have work that is not merged yet, Studio lists them in the dialog and the button changes to **Convert anyway**. A branch that edits a page you converted will conflict when you merge it, so merge or finish those branches first. If Studio cannot tell whether other branches are merged, it warns about all of them.
:::

A document open with unsaved changes stops the conversion until you save or discard them. If a file fails part way, the others stay converted and the failures are listed in Problems. Run the conversion again to finish the rest. When everything converts, the target becomes the project's default format.

## Extensions

Extensions add what Jx does not do on its own: content collections, site search, feeds, sign-ins and databases. Each one is a row with a switch, and the switch is the whole gesture.

- **Available** lists what your setup can run. Turning one on installs its package first if you do not have it, then enables it. The row says so before you click.
- **Installed** lists extensions already among your project's dependencies, including any third-party ones.
- **Named in project.json** lists anything your configuration enables that is not offered above, such as an extension in a folder of your own project. You can still turn those off, which is what you usually want.

Each row names the settings sections the extension owns. Those sections appear under **Integrations** as soon as the change is saved, so a section an extension contributes shows up without reloading Studio, and disappears again when you turn it off.

**Turning an extension off leaves its package installed.** Turning it back on is then instant, and nothing about your pinned version changes. To remove the package itself, use the delete button on its row, which is offered only once the extension is off: deleting the package while your configuration still names it would break the next build.

:::doc-note
An extension has to be two things at once: a dependency your project has installed, and a name in your configuration. That is why the switch does both. If a row warns that an extension is named but not installed, turning it off and on again installs it. This holds for the extensions Jx itself publishes too: Studio never lends a project its own copy, so a project that builds in Studio builds the same way anywhere its dependencies are installed.
:::

## Sections added by extensions

Extensions contribute their own sections, listed under **Integrations** after Extensions. **Content Types**, where you model your site's content, arrives this way from the parser extension and has its own page: **[Content types](/docs/studio/projects/content-types)**. **Connections** arrives from the connector extension: **[Connections](/docs/studio/data/connections)**. Turning an extension off in **Extensions** takes its section away again. An extension can ask for its section to be listed under General or Advanced instead (`group` in its `$studio.settings` block; see [Project sections and settings](/docs/extending/extensions/project-sections#studio-settings-studiosettings)).

A control in one of these sections that opens a tab, such as **Open Data Grid** in Data Tables, leaves Project settings for the workspace that tab belongs to, so the tab it opens is the one you see.

## Contexts

The conditions your pages are rendered under, and the only place they are defined:

- **Base Width**: how wide the Base canvas renders when no other context applies.
- **Size breakpoints**: width conditions like `(max-width: 768px)`. Each one gets its own canvas panel in Design view. See **[Breakpoints](/docs/studio/design/breakpoints)**.
- **Color schemes**: a Light/Dark picker that writes the `prefers-color-scheme` query for you. Declaring one turns on the **Auto / Light / Dark** control in the pane's context bar.
- **Feature queries**: anything else a media query can ask, such as reduced motion, print, hover, orientation. These become toggles in the context bar rather than canvas panels.

Name a context in plain language; Studio derives the stored name ("Wide screen" becomes `--wide-screen`). Each change is schema-checked before it is written, and a refusal (a duplicate name, an empty query) appears under the control that caused it while the stored value stays as it was.

:::doc-note
The check looks at the whole project file, but only holds you responsible for what your edit changed. If the file already had a problem, such as a key from an extension you removed or a key something else wrote, that problem is reported once at the top of the section, naming the key, and your edit still saves.
:::

The context bar's **Context** controls only _choose_ among what is defined here; **Manage contexts…**, at the foot of the popover behind the sliders button, opens this section, as do the breakpoint and color-scheme labels in the Style tab, so you can add a breakpoint without losing your element selection.

## Site head

What goes into every page's `<head>`, the invisible part of a web page that loads fonts, styles, and services:

- **Google Fonts**: type a font family name and press :kbd[Enter] or click **+ Add** to load it across the whole site. Loaded fonts are listed with a delete button each.
- **Head**: add a **Link** (external stylesheet), **Meta** (page metadata), **Script**, or **Style** entry and fill in its fields. Script and Style entries get a text box for their body, which is where an analytics snippet or a custom style block goes.

## Data Shapes

Reusable descriptions of a piece of data (an API response, a shared record type) that other parts of the project can refer to. A data shape uses the same visual field builder as content types: named fields with a type, an optional format, and a required toggle. **New Data Shape** adds one; pick a shape on the left to edit its fields, and a **reference** field gets a picker naming one of your content types. Most sites never need this section; for modeling your content itself, use **[Content types](/docs/studio/projects/content-types)** instead. Any value in the **[Data panel](/docs/studio/logic/data)** of any page, layout or component can take a data shape as its **Type**.

## Packages

The npm packages your project uses, as a table of name, current version, and latest version:

- **Latest** is that package's newest version on npm. Every row carries one, whether or not you're behind, and Jx's own packages are treated the same as any other. A row reads `—` only when there's no npm version to name: a local or workspace package, or a lookup npm didn't answer.
- Type a package name and click **Add** to install one.
- A refresh icon appears on any row that's actually behind, and never on one you've pinned ahead of npm on purpose. **Update all** takes every behind row to its own latest at once.
- A row's remove button refuses a package an enabled extension still needs, and says to turn the extension off first.
- **Reinstall** re-installs everything from scratch: the fix-it button if packages ever end up in a bad state.

Adding packages and choosing which of their components your site uses is covered in **[Dependencies and imports](/docs/studio/projects/dependencies)**.

## Source

The whole of your project file, `project.jxn` or `project.json`, exactly as it is saved, comments included. **Edit as code** opens that same file in the Code editor, in the Styles workspace, where it has one undo history and one unsaved-changes flag like any document. **Back to Variables** (or **Back to Elements**) at the top of the pane returns you to the view you were last in.

:::doc-note
Every section edits the project file at the root of your project: `project.jxn`, as New Project writes it, or `project.json` in an older project. A `project.jxn` keeps its comments through every change made here. The full shape is documented in [Site architecture](/docs/framework/site).
:::

:::doc-note
The project file is not shared through [collaboration](/docs/studio/publish/collaboration) sessions. It configures your copy of the editor and is edited from surfaces that are not the canvas, so each person's project configuration stays their own.
:::

:::doc-warning
If the project file does not read, for example after a typo made in another editor, the project still opens. Studio raises a problem giving the line and column, and opens the file as text in the Code view. Until the file reads again, every section here refuses to save rather than overwrite what you were in the middle of.
:::

## Next

- **[Content types](/docs/studio/projects/content-types)**: model your content in the Content Types section
- **[Dependencies and imports](/docs/studio/projects/dependencies)**: packages and component imports in depth
