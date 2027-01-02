---
title: "The workspace"
description: "Every region of the Jx Studio window: the Command Bar, the Navigator, the pane grid, the jump bar, the Inspector, the Bottom dock, and the status bar."
spec:
  - studio.md#3.1
  - studio.md#5.8
  - studio.md#8.4
  - studio.md#9.1.1
  - studio.md#9.1.4
  - studio.md#13.4
  - studio.md#16
  - studio.md#18
  - project-state.md#11.2
code:
  - packages/studio/src/surfaces/commandbar.json
  - packages/studio/src/surfaces/commandbar.ts
  - packages/studio/src/preview/browser-target.ts
  - packages/studio/src/preview/preview-overlay.ts
  - packages/studio/src/surfaces/rail.ts
  - packages/studio/src/panels/search-panel.ts
  - packages/studio/src/services/project-search.ts
  - packages/studio/src/workspace/workspace-ids.ts
  - packages/studio/src/workspace/tab-workspace.ts
  - packages/studio/src/workspace/workspace-switch.ts
  - packages/studio/src/workspace/workspace-home.ts
  - packages/studio/src/panels/left-panel.ts
  - packages/studio/src/panels/site-panel.ts
  - packages/studio/src/browse/preview-style.ts
  - packages/studio/src/browse/preview-root.ts
  - packages/studio/src/preview-realm/protocol.ts
  - packages/studio/src/preview-realm/frame.ts
  - packages/studio/src/preview-realm/host.ts
  - packages/studio/src/preview-realm/client.ts
  - packages/studio/src/preview-realm/ask.ts
  - packages/studio/src/browse/component-examples.ts
  - packages/studio/src/panels/site-model.ts
  - packages/studio/src/surfaces/site-panel.ts
  - packages/studio/src/surfaces/site-panel.json
  - packages/studio/src/settings/developer-panels.ts
  - packages/studio/src/surfaces/inspector-dock.ts
  - packages/studio/src/files/files.ts
  - packages/studio/src/files/file-move.ts
  - packages/studio/src/files/new-file-name.ts
  - packages/studio/src/surfaces/files-panel.json
  - packages/studio/src/surfaces/files-panel.ts
  - packages/studio/src/files/gitignore.ts
  - packages/studio/src/format/format-host.ts
  - packages/studio/src/format/format-choices.ts
  - packages/studio/src/format/convert-file.ts
  - packages/studio/src/content/collection-match.ts
  - packages/studio/src/panels/right-panel.ts
  - packages/studio/src/panels/jump-bar.ts
  - packages/studio/src/panels/bottom-dock.ts
  - packages/studio/src/panels/formula-workspace.ts
  - packages/studio/src/surfaces/statusbar.ts
  - packages/studio/src/ui/panel-resize.ts
  - packages/studio/src/editor/shortcuts.ts
---

# The workspace

The Jx Studio window is one workspace with a fixed set of regions: the **Command Bar** across the top, the **Navigator** (a labeled rail and the panel it opens) on the left, the **pane grid** in the middle with the canvas in it, the **Inspector** on the right, the **Bottom dock** under the panes, and the **status bar** along the bottom, with the **jump bar** in the middle of it naming where you are. This page walks through each one. For a quicker orientation, start with **[A tour of Jx Studio](/docs/start/studio-tour)**.

![The Jx Studio workspace with the canvas in the center, panels on both sides, and the Command Bar across the top](https://jxsuite.com/content/docs/images/hero.png)

Press :kbd[F6] to move the keyboard to the next part of the window, and :kbd[Shift+F6] to move it back. The order is the Navigator rail, the Navigator panel, the pane grid, the Inspector, the Bottom dock and the status bar. A part that is not on screen is skipped, such as a closed panel, or the rail outside the Design workspace. It starts from wherever you last clicked, typed or moved with :kbd[Tab]: click in the Inspector, then press :kbd[F6], and the keyboard goes to the part after the Inspector. The Command Bar, menus and dialogs don't count, so using one leaves that starting point where it was.

Studio's own labels, buttons and headings can't be selected, so dragging across the window never highlights the interface. Text you may need to copy still can be: a dialog's message, the sign-in code GitHub gives you, anything in a text field or the code editor, your conversation with the assistant, the logs in Problems and Activity, the version and commit on the About window, the error details if Studio ever refuses to start, and your page on the canvas.

## Command Bar

The bar across the top of the window. Everything in it is a command, so what you see here, what the [command palette](/docs/studio/interface/quick-access) offers and what a keyboard shortcut does can never disagree.

Its buttons are full size, 24 pixels square or wider, so they are easy to hit; only the window's own close, minimize and maximize controls are smaller, matching your operating system.

From left to right:

- The **Studio menu** (the ≡ button at the left edge) holds the commands that don't need a permanent button, each with its own keyboard shortcut printed beside it: **Open Project…**, **Open Recent…**, **New Project…**, **Preferences…**, **Zen Mode**, and the rest.
- The **workspace tabs** (**Design · Content · Media · Styles · Publish**, :kbd[⌘1] to :kbd[⌘5]) switch what you are working on. See [Workspaces](#workspaces). The **Publish** tab counts the changes you have not published yet, and the small arrow beside it opens **Quick publish**. See [Publish](/docs/studio/publish).
- **Working in**, on a project in more than one language, picks the one language you are working in: the Site panel, the Content workspace and **Add new** then show and start only that language's pages and entries. **All languages** shows everything. See [Work in one language](/docs/studio/interface/languages#work-in-one-language).
- The **Command Center pill** sits in the middle: `◈ project › document › selection`, with :kbd[⌘K] at its right end. It names the project you're in, the document you're editing and the element you have selected, and each segment is a button that opens the palette already scoped to that level. Click the pill's empty space to open the palette with nothing pre-picked. The pill is where you go to _search_ for a place; the [jump bar](#the-jump-bar) in the status bar is where you _step_ to one.
- The **verb cluster** on the right holds the four actions worth a permanent button: **Save**, **Open in Browser**, **Undo** and **Redo**. When your project's repository has commits you don't, a filled **Pull Updates** button joins them beside **Save** (see [Stay in sync](/docs/studio/publish/source-control#stay-in-sync)). A grayed-out one tells you in its tooltip what it is waiting for: **Save** stays grayed out until the document has unsaved changes, and lights up with the first keystroke. In a narrower window the buttons first drop their words and show only their icons; hover or focus one to see its name and shortcut. If the icons still don't fit, the cluster makes room by moving whole buttons into the Studio menu: **Open in Browser** first, then **Undo** and **Redo** together, then **Save** and **Pull Updates** together. Each one sits at the top of the menu with its shortcut beside it. As the window widens they come back as icons first, and the words return once every button fits with them. In a very narrow window, after every button has moved, the workspace tabs (Design, Content and the rest) show only their icons too.
- The **Settings** gear opens a menu rather than a panel. See [The Settings menu](#the-settings-menu).
- **Dock toggles** for the Navigator (:kbd[⌘B]), the Inspector (:kbd[⌘⌥B]) and the Bottom dock (:kbd[⌘J]).

In the desktop app, the window's minimize, maximize and close controls also live in this row.

**Open in Browser** (:kbd[⇧⌘O] on macOS, :kbd[Ctrl+Shift+O] on Windows/Linux) opens the page you're editing in your own browser, the fastest way to check the actual page instead of the canvas's approximation of it. It opens **at the route it will be published at**, on a local address of its own, so styles, scripts and images load the way they will in production and every link goes where it will go once the site is live. You can click through the whole thing.

Nothing is compiled on the way there. Your project's own files are served as a site and each page is assembled as it's asked for, which is why it appears at once, and why it shows **the work in progress rather than the last save**. Keep typing and the page reloads as you go, including edits to a layout or a component you have open in another tab. Save, and it reloads once more against the file you just wrote.

Press it again and you get **the same tab**, moved to whatever page you're on now. One project, one preview tab, however many times you press it. Your browser won't come forward on its own when that happens, because a page can't raise a tab you're not looking at, so Studio tells you which page it moved to and you switch over when you're ready. Close the tab and the next press opens a fresh one.

It works on more than pages. With a component or a layout open, it runs that file on its own: a component with the test values you've set, a layout around placeholder content. See [Run a component in your browser](/docs/studio/design/components#run-a-component-in-your-browser).

It is always there while a project is open: in the bar, or at the top of the Studio menu when the window is too narrow for its button. When it can't open the file you're on it's greyed out and its tooltip says why: a data file is not a page, a component or a layout, a `[slug]` route needs a value picked in the pane context bar's **resolving with** popover first, a project that doesn't build a site has nothing to serve, and some hosts can't serve a preview at all. Pressing :kbd[⇧⌘O] then does nothing, and the command palette shows the same reason under the greyed row.

**Build Site** is the other half, and it answers a different question: not "what does this page look like?" but "does my site build?" It's in the Studio menu and the Command Center. It runs the real compiler (bundling, image variants, the sitemap and the rest) and reports what it produced. When the build has errors, they are listed under Problems. That's the one to reach for before you publish; Open in Browser is the one for everything else. It builds what you would publish, so [held entries](/docs/framework/site/content-collections#holding-entries-back) are left out, and **Open in Browser** still shows them. It does not clear the output folder first, so a page an earlier build wrote stays until the next `jx build`.

## Workspaces

Studio has five workspaces in the Command Bar, one for each kind of work, and a sixth, **Project settings**, that you open from its links. Every open tab belongs to exactly one of them, and each pane's tab strip shows only the tabs of the workspace you are in. Only **Design** and **Content** show a tab strip: Media, Styles, Publish and Project settings show their home on its own, with a **Back** button on the pane's context bar for anything opened beside it (see [Documents and panes](/docs/studio/interface/tabs)). Nothing is closed when you switch: the other tabs keep their places and come back with their workspace.

- **Design** (:kbd[⌘1]): pages, layouts, components and every other file, on the canvas. It is the only workspace with the rail.
- **Content** (:kbd[⌘2]): the [Content workspace](/docs/studio/projects/browse), with the Collections panel, a home tab for one collection at a time, the content grids, and every entry of a content collection, written on the canvas inside its template.
- **Media** (:kbd[⌘3]): your images, video, audio, documents and fonts in one library you can filter, search, upload to, replace and delete from, the viewer for each one, and an editor for PNG, JPEG and WebP images. See [Media](/docs/studio/projects/media#the-media-workspace).
- **Styles** (:kbd[⌘4]): [Project Styles](/docs/studio/design/stylebook) over the project file, in three views: **Variables** (your [CSS custom properties](/docs/studio/design/tokens), where it opens), **Elements** (the default look of each element type) and **Code**. The **Styles** panel beside it lists your variables, your element defaults and your color schemes, and takes you to each one.
- **Publish** (:kbd[⌘5]): your unpublished changes and the comparison of each one.

Switching to a workspace takes you back to the tab you were last in there. When it has no tab open it opens its home instead: the Content home on a collection for Content, Project Styles on its Variables view for Styles, the media library for Media, and Review changes for Publish. Design with nothing open shows an empty canvas. Closed a workspace's home? Click its tab in the Command Bar again and the home comes back. Media and Publish have no tab strip, so when you land in one of them on another of its tabs (a picture opened from the Site panel), its home is kept beside it, and **Back to Media** (or :kbd[Esc]) takes you there. Their stage is never left empty: closing the home itself, or the last of their tabs, shows the home again.

Opening a document switches to its workspace for you, so opening a page from the Content workspace lands you in Design, and opening an entry lands you in Content. The same goes for a second pane: it only ever shows a tab of the workspace you are in, and **Compare With…** on a document from another workspace switches you to that workspace to show it.

Each workspace sets up the window for its kind of work every time you enter it: Design opens the Navigator and the Inspector, Styles opens the Styles panel, and the Inspector on its Style tab while you are in the Elements view (the Variables view is edited in place, so it gets the full width), and Media, Publish and Project settings give the whole width to their own page. Content opens the Navigator on its Collections panel and gives the rest of the width to the Content home, and opens the Inspector only while you write an entry on the canvas. The dock toggles work in every workspace, and a dock a workspace hides comes back at the width you left it and in the state you left it, because a workspace never changes your own collapse choices. Design comes back on the Navigator panel you left it on. The workspace you were in is remembered per project, so a project reopens where you left it.

**Project settings** is a workspace too, but it has no tab in the Command Bar and no :kbd[⌘] digit: open it from the **Settings** menu, with :kbd[⌘⇧,], or from any link that names one of its sections. It takes the whole window, and **Back to** the workspace you came from, at its top left, returns you there. See [Project settings](/docs/studio/projects/settings).

## Navigator rail

The vertical strip on the far left, drawn in the **Design** workspace. Every button carries a **text label under its icon**, and the buttons are split into two labeled groups, because a panel is either about your whole project or about the one document in front of you:

**Project**

- **Site**: your project the way a visitor meets it. See [The Site panel](#the-site-panel). This is the panel the Navigator opens on.

**Document**

- **Insert**: the elements and components you can add to a page, on an **Elements** tab and a **Components** tab, as named cards you drag onto the canvas or click to add at the selection. It stays open while you work, so the next card is one drag away. See [Insert palette](/docs/studio/design/elements).
- **Outline**: the element structure of the open page or component, as a tree you can select and reorder. Beside a page's or component's **Elements** view it lists the element catalog instead.
- **Data**: the values, data sources and functions the document knows about, with what each one currently resolves to. See [Logic](/docs/studio/logic).

Clicking the button of the panel that's already open collapses the Navigator; clicking any button brings it back. A document-level panel with no document open says what it needs. Every panel is also in the palette as **Show** and its name, for example **Show Files**.

### Developer panels

Two panels are for working with the project as files and packages, and they stay off the rail until you ask for them: turn on **Show developer panels** in **[Preferences › Appearance](/docs/studio/interface/preferences)** and they join it.

- **Files** (in the Project group): the project file tree. Open, rename, convert and organize the files in your project folder. **Rename** changes a name in place: the dialog refuses a name something else in the folder already has, so a rename can't replace another file, and it refuses a path or a leading dot too. To move a file to another folder, drag it. **New File…** (from the panel's toolbar, or from a folder's right-click menu) opens the [creation dialog](#creating-a-file), which asks for a name and offers a **Format** picker beside it. Studio picks the starting content from the format you choose. The tree leaves out whatever your project ignores; see [Files the tree hides](#files-the-tree-hides). Drag files in from your desktop and they upload into whichever folder you drop them on; see [Media](/docs/studio/projects/media). Drag a file onto the other pane's strip, or right-click it and choose **Open to the Side**, to open it in a [second pane](/docs/studio/interface/tabs#two-panes) instead of the one you are in. On a [multilingual project](/docs/studio/interface/languages), a file under a language's directory carries that language's name beside it: _français_, not _French_.
- **Packages** (in the Document group): the components and packages the open document pulls in. See [Dependencies](/docs/studio/projects/dependencies).

With the switch off, both are still one palette row away: **Show Files** and **Show Packages**.

Source control is not a Navigator panel: it is the **Publish** workspace, whose tab in the Command Bar counts your changes. See [Publish](/docs/studio/publish).

### Search

**Search** finds words across the project. It has no rail button; open it from the palette with **Show Search**. Type in its field and it lists every page, layout, component and content file that holds your words, including edits you have not saved yet. Matches are grouped by file: the text on the page, attribute values such as link targets and alt text, the values you give a component, element names, and a page's title and frontmatter. The match is a plain, case-insensitive piece of text, so `pricing` finds `Pricing`, and an expression such as `${state.date}` is not searched, though the words around it are.

Click a match to open its file as a preview tab and select the element that holds it. A page title or frontmatter match opens the file and selects nothing. At most 500 matches are listed, and the summary says how many more there were. If a folder or a file could not be read, the summary names it, so "nothing matched" never hides "some files were not searched". Quick Access matches file names; Search looks inside them.

### The Site panel

The Site panel lists your project the way you think about it: pages by address, then the parts pages are made of. A filter at the top narrows all four sections at once, and a section with nothing left in it keeps its heading and says so, so you can always tell the filter is what emptied it. The **+** beside the filter opens the **New** menu for a page, template, component or collection entry.

- **Pages** are listed by the address a visitor types, in the order the site resolves them: the home page first, then the other fixed addresses, then the ones with a value in them (`/blog/:slug`). A page that gives every entry of a collection its own address sits under a row naming that collection and how many entries it has, labelled for what it is, such as **Post page**. On a multilingual site a page in a language folder is named for its address without the folder and marked with its language, so the Arabic home page reads **Home (ar)**. While you [work in one language](/docs/studio/interface/languages#work-in-one-language), only that language's pages are listed, a collection's row counts only its entries in that language, and an empty list names the language: _No pages in বাংলা yet_. Only files your site actually publishes are listed: a backup such as `index.json.bak` beside a page is not one. A Markdown page (`.md`) whose format is not loaded yet, because the project's packages are still installing or the install failed, is still listed, with **needs extension** where its address would be; once the format loads the row becomes an ordinary page by itself. Click a page to open it.
- **Templates** are your layouts, with your default layout marked as such. Click one to open it.
- **Components** are cards that show each of your components rendered live on a small page, followed by the components your installed packages provide. A preview is only a picture: its links and buttons do nothing, and it is drawn in a separate preview frame and kept apart from Studio's own page, so nothing inside it can clash with Studio. Your components' code runs in that frame, and what Studio shows is a copy of the result with its scripts, embedded frames and event handlers taken out. A preview also stays inside its card: an element your component pins to the page with `position: fixed`, such as a sticky site header, is drawn at the top of the card rather than across Studio's window. It is drawn with your site's styles (the `style` block and the stylesheets your **Head** settings link, though not your web fonts) and with sample content: the first example each prop declares in the component's definition. Give a prop an `examples` value to control what its card shows. A card is drawn again when you save its component or the file changes outside Studio, with no reload, and a preview that could not be drawn (for example while the project's packages were installing) is tried again a few times as the panel updates. A card is named in words (`site-card` reads Site card); the filter still matches the tag. Click one of your cards to open the component, or drag any card onto the canvas to place one; it is imported into the page as it lands, along with its package. Clicking a package's card opens the **Packages** panel.
- **Media** shows a strip of the first eight images and files in your `public/` folder and in every collection's `images/` folder, so the panel stays short however much media the project holds. Fonts are left out of the strip; find them in the Media workspace. **Show all N in Media** under the strip, and **Open Media** beside the heading, switch to the Media workspace, where every file is. Drag a thumbnail onto the canvas to place an image (or a link, for a file) that points at it; the new element is selected, so the Inspector is ready for its alt text. Clicking one opens it in the **Media** workspace, as its tooltip says; :kbd[⌘1] brings you back to Design.

The row of the document you have open is highlighted, and the panel keeps up as files are added, renamed and removed, whether by Studio or by another program.

### The Settings menu

The **Settings** gear at the right of the Command Bar opens a menu rather than a panel:

- **Preferences…** (:kbd[⌘,]) holds the settings that belong to Studio itself and follow you between projects: the theme, the AI provider, your accounts, the keyboard sheet. Its submenu jumps straight to one of those four. See **[Preferences](/docs/studio/interface/preferences)**.
- **Open Project Settings** (:kbd[⌘⇧,]) holds this project's configuration, from the site name and languages through extensions to contexts, data shapes and packages. Its submenu lists every section in the order the dialog lists them, General first, then Integrations, then Advanced, with a divider where each group starts, so you can land on the one you want instead of arriving at Overview and hunting. See **[Project settings](/docs/studio/projects/settings)**.

Clicking an entry opens that dialog where you last left it; following its submenu opens it on the section you picked. A divider separates what belongs to the app from what belongs to the project. With no project open the project entry is still listed, grayed, saying what it needs, so the menu tells you what Studio can do before you have opened anything. Project Styles is not in the menu: it is the **Styles** workspace, one tab along in the Command Bar.

## Navigator dock

The dock to the right of the rail shows one panel at a time, under a header naming the panel and the level it works at: `FILES · project`, `OUTLINE · document`. That header is how you always know which panel you're looking at and whether closing the last document would empty it.

Drag the dock's inner edge to resize it (up to half the window), and double-click that edge to snap back to the default width. The edge is a keyboard stop too: :kbd[Tab] to it, then :kbd[←] and :kbd[→] move it a step at a time (:kbd[Shift] for a larger one), :kbd[Home] and :kbd[End] take it to its narrowest and widest, and :kbd[Enter] snaps it back to the default width the way a double-click does. The bottom dock's edge answers :kbd[↑] and :kbd[↓] instead.

Both trees in the dock, **Files** and **[Outline](/docs/studio/design/layers)**, answer the same keys. :kbd[Tab] enters the tree at the row you were last on, :kbd[↑] and :kbd[↓] walk the rows, :kbd[→] opens a folder or steps into it, :kbd[←] closes it or steps out to the one it sits in, and :kbd[Home] / :kbd[End] jump to the ends of the whole tree rather than to the ends of what is on screen. Typing a letter jumps to the next row whose name starts with it, skipping closed folders and branches. Everything the tree does not use reaches your commands untouched, so cut, paste and delete still work on the row you are standing on.

## Moving a file

Drag a row onto a folder and the file moves into it, taking its open tab with it and repairing every reference to it across the project (see [Renaming and moving](/docs/studio/projects/pages-layouts-components)). If the folder already has something of that name, in any case, nothing moves and Studio tells you why, so a drag can't replace a file. To move without dragging, right-click the file or folder and choose **Cut** (or press :kbd[⌘X] on its row), then right-click the folder it should go into, or any file already in that folder, and choose **Paste** (:kbd[⌘V]). The cut row fades until you paste, and :kbd[Esc] cancels. Paste is offered only where a drop would be accepted. Renaming a folder takes the open tabs inside it along, unsaved changes included. The folder highlights as you hover it, and that highlight is the whole promise: if nothing lights up, nothing will happen when you let go.

Some drops are refused, and refusing them looks like refusing them. A file dropped on the folder it is already in stays where it is. A folder cannot be dropped inside itself or into anything it contains. Dropping on a file does nothing, because a file has no inside. To move something to the top level of your project, drop it on the empty space below the tree, which highlights as a whole while nothing else does.

## Creating a file

Pages, templates, components, collections and uploads are made with **Add new** (:kbd[⌘N]; see [Pages, layouts, and components](/docs/studio/projects/pages-layouts-components#create-one)), which derives the file from a name. **New File…** in the Files tree is the developer's version, which asks for the file itself, and both refuse a name with the same rules. The New File dialog behaves like this:

- **It says where the file is going**, above the field: `Creating in content/blog/`, or _Creating in the project root_. The destination is part of the gesture you made, never guessed from a filter or a fallback.
- **A name that folder already has is refused at the field.** The dialog stays open and tells you `about.md already exists in content/blog/.`, so nothing is overwritten and there is nothing to undo. A blank name, or one with no letters or digits left in it, is refused the same way.
- **You choose the format; you don't type the extension.** The **Format** picker lists `JSON` and every format your project's extensions provide (`Markdown`, if you have the [content extension](/docs/extending/extensions/formats) installed), and the file gets that extension. The name is taken exactly as you type it, so `[slug]` stays `[slug]`.

Switching the picker re-checks the name against the folder, so a name that is free as a `.json` and taken as a `.md` tells you the moment you switch, rather than after you press **Create**.

### Creating something that isn't a document

The last row of the picker is **Other…**, and it hands the field back to you whole: type `styles/main.css`, `public/robots.txt` or `.gitignore` and that is exactly what you get. Folders in the path are created for you, so **Other…** is also how you make a new folder from the tree.

### Creating inside a content collection

A [content type](/docs/studio/projects/content-types) already fixes the format of its entries, so the dialog does not ask twice:

- In the collection's **own folder**, **New File…** _is_ **New Entry**: the extension is the collection's, the fields are seeded from its schema, and the file opens where it is written (the canvas for a Markdown entry, the entry form for a JSON one).
- In a **subfolder** of it, the picker is locked to the collection's format, because a document there is still one of its entries. **Other…** stays available for the images and notes you keep beside them. What **Other…** will not accept there is a document of a _different_ format, which would be discovered as an entry the collection cannot read.

Anywhere else, **New File…** asks for a name and a format. In `pages/`, `layouts/` and `components/` it starts on **Jx Notation (.jxn)**, the format every new document is written in, and elsewhere on **JSON (.json)**. The new file is written with the starting content its type calls for: a content entry is seeded from its content type's fields, so it is valid the moment it exists. Creating in a collection's folder opens the new entry for you as well.

## Converting a file to another format

Right-click a page or component in the Files tree and choose **Convert Format…** to move it between formats: a Markdown page to JSON, a JSON page to [Jx Notation](/docs/framework/concepts/jxn-files), or back. The file keeps its name and takes the new extension, and every `$ref` in your project that pointed at it is rewritten to match. The tab you had open follows.

Studio offers the action only where it means something. Files outside `pages/` and `components/` are not offered it, nor are layouts (use `jx convert` for those), nor anything inside a content collection: converting an entry would quietly remove it from its collection, and converting a file that merely sits beside the entries would quietly add it.

Before the button, the dialog tells you what is about to happen: how many references will be rewritten, whether the result reads back identically, and that the original is not kept. Afterwards, a reference the refactor could not rewrite is [reported as a warning naming the file](/docs/studio/projects/pages-layouts-components#before-you-delete-rename-or-convert) rather than as a plain success. If the file is open with unsaved changes, the conversion is refused until you save or discard them.

:::doc-note
There is no undo for a conversion. The file has moved and its references have moved with it. That is why the count is on screen before you confirm, rather than in a toast afterwards.
:::

:::doc-note
If the write itself fails, the reason arrives as a **Problem** in the [Bottom dock](#bottom-dock) carrying the path. A toast would scroll away, and the thing you have to do next is about that path.
:::

## Files the tree hides

The Files tree draws the files you write, not the files your tools write for you. Anything your project's `.gitignore` covers (`node_modules`, `dist`, `build`, `coverage`, `.next`) is left out, so a project of forty documents opens as a list of forty rows rather than tens of thousands.

Studio reads the same `.gitignore` files git reads, at every level of the project: the one in the project folder, and one in any folder below it. The rules mean what they mean in git: a later line beats an earlier one, a `.gitignore` further down the tree beats one above it, and a `!` line puts something back. Folders don't list dotfiles at all, so `.gitignore` itself isn't a row either.

To see what's hidden, click **Show ignored files** in the Files toolbar, beside **New File** and **Refresh**. The tree redraws with everything in it and the button becomes **Hide ignored files**. Studio starts out hiding, and the choice is yours rather than the project's; it follows you into every project and every window.

Change a `.gitignore` and the tree catches up as soon as the file is saved, whether the change came from Studio or from another editor. **Refresh** re-reads the rules as well.

:::doc-note
A project with no `.gitignore` is unaffected: nothing is hidden, and the toggle has nothing to change. Studio only reads `.gitignore` files that live inside the project folder; the ignore rules git keeps outside it (`.git/info/exclude`, and a global excludes file) are not consulted. So anything missing from the tree is always named by a `.gitignore` you can open.
:::

## Panes and the canvas

The middle of the window is the **pane grid**: one editor pane, or two side by side with a divider you can drag (:kbd[⌘\\] splits, :kbd[⌘⌥0] focuses the second one). The divider is a keyboard-accessible control rather than a plain drag handle. Press :kbd[Tab] to reach it, and use :kbd[←] and :kbd[→] to step across the width (hold :kbd[Shift] for larger steps). :kbd[Home] and :kbd[End] move it to each pane's minimum width, while :kbd[Enter] or a double click toggles between an even split and your previous position. A pane renders one document in one editor: **Canvas**, **Code**, **Grid**, **Diff**, **Entry**, **Media**, **Elements** or **Variables**, or a workspace's **Home** (the Content home, the media library, the Publish workspace). It carries its own strip of open documents and its own context bar, so everything around a document describes the pane it is in. Both panes can be a live canvas, and clicking into one is what points the Inspector, the Outline, the keyboard and the [jump bar](#the-jump-bar) at it. See **[Documents and panes](/docs/studio/interface/tabs)**.

A Diff pane compares one file against your last commit and carries its own change stepper, so two panes can be reviewing two different files at once. See **[Source control](/docs/studio/publish/source-control#read-a-change)**.

A Canvas pane renders the open file live. Panning, zooming, selection and direct manipulation are covered in **[The canvas](/docs/studio/interface/canvas)**. The stage shows the page and nothing above it: a page's title, URL, layout, frontmatter and the way in to Search appearance are on the Inspector's **Page** tab, in every view. Edit draws a band over only two documents: the writing banner over a collection entry, and the **Previewing entry** bar over a [collection's page](/docs/studio/projects/browse#design-a-collections-page).

## The jump bar

The middle of the status bar, along the foot of the window, is a breadcrumb trail that names **where you are**, from the outside in. It prints the file, then the chain of elements down to the one you have selected:

`pages/blog/[slug].json › Repeater › article › h1 — Latest posts`

The last crumb is where you are, in bold, named the way the [Outline](/docs/studio/design/layers) names it; the ones before it print their tag, so a deep address still fits on one line.

- **Click a crumb to select it.** Every crumb is a button, so selecting a parent, or a grandparent several levels up, is one click, without hunting through the Outline. The file crumb opens file search. Each one runs a real Studio command, so its tooltip carries that command's own name and shortcut.
- **A crumb with siblings carries a ⌃.** It opens a list of the other children of the same parent, under their Outline names, with the one you're on marked. A step whose parent has only one child shows no chevron: one alternative is not a choice.
- **A step you can't take stays on the trail as plain text.** An address with a hole in it would be a lie about what contains what.
- With a formula or a function open in the Bottom dock's **Logic** tab, the trail ends there (`fx total`, `ƒ onSubmit`) because a definition has no element under it.
- A tab that isn't a file names itself instead: a workspace home reads **Content**, **Media** or **Publish**, and a grid its own name. Only a new document you haven't saved yet reads **Untitled**.

The trail follows the **focused pane**. With two panes open, it names the one you last clicked into, which is also the one the Inspector and the Outline are showing. It names the **primary** selection: select several elements and the count appears at the right of the status bar, while the trail keeps naming the one the Inspector is pointed at.

## Inspector

The dock on the right inspects what you are working on, in three tabs:

- **Page** (:kbd[⌘⇧1]): the open document's own settings: its title, address, template, search and sharing details, and the advanced head tags. The tab is named for what the document is: **Page** for a page, **Template** for a layout, **Component** for a component, **Entry** for an entry of a content collection, and **Document** for anything else. See [Frontmatter and page settings](/docs/studio/editing/frontmatter).
- **Element**: the selected element, in three views you switch between at the top of the tab:
  - **Content** (:kbd[⌘⇧2]): its settings, including its text, links, images and component options.
  - **Style** (:kbd[⌘⇧3]): the visual inspector for spacing, typography, color, layout and more. See [Design mode](/docs/studio/design).
  - **Logic** (:kbd[⌘⇧4]): what it does on click, input, submit and other interactions. See [Logic](/docs/studio/logic).
- **Assistant** (:kbd[⌘⇧5]): the [AI assistant](/docs/studio/ai), which lives in this dock as a tab, so showing it never narrows the canvas.

**The Inspector follows your selection.** Select an element while the Page tab is showing and it switches to Element, on whichever view you used last; select nothing and it switches back to Page. It only switches when the selection appears or goes away, so a tab you click stays put while you click from one element to another. The Assistant is never switched away from.

Every tab renders under a header naming the tab and what it is pointed at: the selected element, or the open document when nothing is selected. The Page tab always names the document, because that is what it edits. Closing the Assistant brings back Element if something is selected, and Page if not. Resize the dock by dragging its inner edge, or collapse it with :kbd[⌘⌥B].

:::doc-note
Studio remembers your docks: their widths and which ones are collapsed carry over to your next session, whichever project you open. Each workspace still chooses which docks it shows.
:::

In a narrow window, or when you zoom a long way in, there may not be room for both side docks and the canvas. Studio then shows one of them: the one you last opened or resized, starting with the Navigator. Press the other dock's toggle to swap them. Nothing is forgotten, so both come back when the window is wide enough.

## Bottom dock

Press :kbd[⌘J] for the dock under the pane grid. It sits in the panes' column only, so opening it never narrows the Navigator or the Inspector, and it opens **collapsed**, because an empty list shouldn't spend canvas to say nothing.

- **Problems**: everything Studio is waiting for you to fix, grouped by where it came from. A row can carry the file it happened in (click it to open the file) and a disclosure with the captured log. When there is something to do about it, the row shows the button for it. That button is the real command, with its own name, its shortcut, and its reason when it isn't available yet. Dismiss a row you've dealt with, or clear the list.
- **Logic**: the [formula workspace](/docs/studio/logic/formula-workspace) and the [function editor](/docs/studio/logic/code). It joins the strip when you open a formula or a function body and leaves it when you close one, so the tab exists exactly while there is something in it. Opening one reveals the dock on it; close the dock over an open formula and it stays closed until you open another.
- **Activity**: one entry per long operation, with a title, a status line, the steps it's working through, a streaming log, and **Cancel** when the operation can be cancelled. An entry outlives the run, so you can read what a publish or an import actually did after it finished. A failure leaves both the entry and a Problem carrying its log.

Because the dock sits under the stage rather than over it, **the page keeps rendering while you edit its logic**. You can watch a value change on the canvas as you edit the formula that computes it.

Drag the dock's top edge to resize it, or close it with the **×** in its tab strip.

:::doc-note
Almost nothing in Studio blocks the whole app any more. Installing dependencies is the exception, and even there the progress dialog offers **Run in the background** and leaves its Activity entry behind either way.
:::

## Status bar

The strip along the bottom carries **ambient state only** (things that are true until something changes them) in three fields, in the same order as the levels above them, and the focused pane's zoom controls at the far right:

- **Project** shows the project name, the git branch with its ahead/behind counts, a count of open problems, and who else is in the document with you.
- **Document** is the [jump bar](#the-jump-bar): the open file, then every element above the one you have selected, each one a button that selects it.
- **Selection** shows what the trail can't say: **3 selected** when more than one element is picked, or the style rule the Style panel is editing, while Project Styles is the tab in front. The rule stays picked when you switch workspaces and shows again when you come back.
- **Zoom**, at the right end, is the focused pane's zoom: a fit picker, **−** and **+**, a slider and the percentage. Double-click the slider, or press the percentage, to return to 100%. It follows the pane you last clicked into, and it is not there when the pane has nothing to zoom (Code, the Grid, a workspace home). See **[Pan and zoom](/docs/studio/interface/canvas#pan-and-zoom)**.

Nearly every item is a button that runs the command behind it: the project name opens your recents, the branch opens the Publish workspace on **Review changes** (its tooltip counts the changed files), the problem count opens the Bottom dock, and a crumb selects its element. Whether a document has unsaved changes is shown by the dot on its tab and by the Command Bar's **Save**; which view a pane is in is on its [context bar](/docs/studio/interface/tabs#the-pane-context-bar).

:::doc-note
Outcomes don't appear here. Something that happened at a moment and is reversible appears as a **toast** that retires itself; something that must be fixed becomes a **Problem** in the Bottom dock; something wrong with a value you just typed is shown at the field you typed it in.
:::

## Next

- Work with several documents at once in **[Documents and panes](/docs/studio/interface/tabs)**
- Meet the editors and views in **[Modes and views](/docs/studio/interface/modes)**
- Work directly on the page in **[The canvas](/docs/studio/interface/canvas)**
- Learn the **[keyboard shortcuts](/docs/studio/interface/shortcuts)**
