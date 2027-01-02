---
title: "Documents and panes"
description: "How open documents work in Jx Studio: the pane's strip, labels, preview and pinned documents, explicit saving, two panes, and the pane's own bars."
spec:
  - studio.md#9.2
  - studio.md#9.4
  - studio.md#14
  - studio.md#14.7
  - studio.md#18
code:
  - packages/studio/src/panels/tab-strip.ts
  - packages/studio/src/files/file-ops.ts
  - packages/studio/src/files/based-writes.ts
  - packages/studio/src/project-state/buffer.ts
  - packages/studio/src/files/serialize-document.ts
  - packages/schema/src/json-layout.ts
  - packages/studio/src/commands/context.ts
  - packages/studio/src/tabs/tab.ts
  - packages/studio/src/tabs/bare-repeaters.ts
  - packages/studio/src/tabs/project-config.ts
  - packages/studio/src/panels/jump-bar.ts
  - packages/studio/src/panels/pane-context.ts
  - packages/studio/src/surfaces/pane-context.ts
  - packages/studio/src/workspace/workspace.ts
  - packages/studio/src/files/files.ts
  - packages/studio/src/studio.ts
  - packages/studio/src/panels/tab-drop.ts
  - packages/studio/src/panels/pane-grid.ts
  - packages/studio/src/workspace/workspace-back.ts
  - packages/studio/src/workspace/workspace-switch.ts
---

# Documents and panes

Every document you open in Jx Studio belongs to a **pane**. A pane is one editor over one document: the strip of open documents along the top and the context bar saying which editor and view you're in describe the pane you're working in, and the document itself fills the rest. The [jump bar](/docs/studio/interface#the-jump-bar) at the foot of the window names where you are in the pane you're focused on. You can have one pane or two.

![A pane's strip of open documents, one of them showing the unsaved-changes dot](https://jxsuite.com/content/docs/images/tab-strip.png)

## Opening and switching

Open documents from the **Site** panel, the **[Content workspace](/docs/studio/projects/browse)**, or the Command Center (:kbd[⌘K], or :kbd[⌘P] straight into file search). Click a document in the strip to switch to it; the Files tree follows along, so the strip and the tree never disagree about where you are.

**The strip shows the workspace you are in.** Every document belongs to one of the five [workspaces](/docs/studio/interface#workspaces): a page to Design, an entry to Content, an image to Media, Project Styles to Styles. Publish has only its home: a comparison is shown inside Review changes rather than as a document of its own. Each pane's strip shows only the current workspace's documents, and :kbd[⌃Tab] moves only between them. The others stay open in their places and come back when you switch back. Opening a document from another workspace switches to it, and closing a workspace's last document leaves the pane empty rather than switching you somewhere else.

**Only Design and Content show a strip.** They are where you keep several documents open and move between them. Media, Styles and Publish each show their own home (the media library, your project's styles, Review changes) without one. When something opens beside that home, such as a picture in the media viewer or your project file as **Code**, the pane's context bar starts with a **Back** button that names where it leads: **Back to Media**, **Back to Variables**. Press it to return to the home; a viewer closes on the way, and the keyboard lands back on the picture you opened. :kbd[Esc] does the same from a viewer. In the **Code** view :kbd[Esc] belongs to the code editor, so leave Code with the Back button. Closing a viewer with :kbd[⌘W] lands on the home too. These workspaces keep one view beside the home: opening another picture replaces the viewer you had open, unless you pinned it or it holds unsaved changes, and :kbd[⌃Tab] moves between the home and that view. These workspaces never leave you on an empty pane: closing the home itself shows it again. A side pane you opened in Design (a lens such as **Layout**, say) keeps its own row in every workspace, naming what it shows, with the ✕ that closes it.

Media files open too. An image, a video, a font or a PDF gets a document of its own, in the Media workspace, with the same :kbd[⌘W], showing the file in the [Media viewer](/docs/studio/projects/media#open-a-media-file) rather than an editor; a PNG, JPEG or WebP can also [be edited](/docs/studio/projects/media#edit-an-image) in the same tab. **Back to Media** returns you to the library.

- Switch back and forth with :kbd[⌃Tab] / :kbd[⌃⇧Tab], which walk your documents in most-recently-used order.
- Close one with its **×**, by middle-clicking it, or with :kbd[⌘W].
- Reopen the last one you closed with :kbd[⌘⇧T].
- Drag along the strip to reorder, or right-click a document and choose **Move Tab Left** or **Move Tab Right** (:kbd[⌘⇧PgUp] and :kbd[⌘⇧PgDn]), or onto the other pane's strip to move a document there. When more are open than fit, scroll the mouse wheel over the strip, or use the **⌄** button at its right edge to pick from the ones currently out of view.
- Reach the strip from the keyboard with :kbd[Tab]. The whole strip is one stop, so the arrow keys then walk along it and switch as they land, :kbd[Home] and :kbd[End] jump to its ends, and :kbd[Delete] closes the document you are on, asking about unsaved changes exactly as the **×** does.

## Labels

A document is named by the shortest part of its path that tells it apart from the others, so a project full of files called `index.md` still gives you four distinguishable names, and only the ones that actually collide grow a folder in front of them.

Pages are labelled by their **route** instead (`/`, `/blog`, `/blog/[slug]`), because that is the address the page is published at, and it is what you were thinking of when you opened it.

## Preview and pinned documents

A single click from the file tree or the palette opens a document in **preview**: it shows in _italics_ and the next single click replaces it, so browsing around never leaves you with twenty things open. Anything that commits to it makes it permanent: editing it, double-clicking it, pinning it, or running **Keep Document Open**.

On the desktop app, a file you open from your file manager also opens in a tab, as a kept tab rather than a preview. See **[The desktop app](/docs/studio/desktop)**.

**Pin** a document with the ◎ button on it (◉ once pinned) to hold it at the head of the strip, where no preview open can take its slot. Moving a document, by dragging or by command, never interleaves pinned documents with unpinned ones.

## Studio saves only when you do

Jx Studio does **not** auto-save. Edits live in the open document until you save:

- A **●** marks unsaved changes (a screen reader hears "unsaved changes" after the tab's name), and the **Save** button in the Command Bar lights up. With nothing to save it stays grayed out, and it lights up with your first keystroke, including typing in the Code view that has not reached the document yet.
- Save with :kbd[⌘S] or the **Save** button, and the **●** clears.

Closing a document with unsaved changes asks first, and the question has three answers: **Save** writes the file and then closes, **Close Without Saving** throws the edits away, and **Cancel** leaves the tab where it was. A save that fails leaves the tab open and still unsaved, with the reason in [Problems](/docs/studio/interface/problems-and-progress). The close never outruns the write. :kbd[⌘W] and the tab's **×** ask the same question. Studio skips it only when a collaborator still has the document open, because the shared session keeps the edits. A collaborator who has left the document, or is only looking at another file, does not count.

**So does a field you are still typing in.** Saving, undoing, closing and any other keyboard shortcut first write what a field is holding, so you do not have to leave it before you press :kbd[⌘S].

**Text still in a code editor counts.** Closing settles whatever you have typed in a [Code view or a function body](/docs/studio/logic/code) before it decides whether to ask, so a document whose only unsaved change is the word you were halfway through still gets the question.

Undo and redo are per document as well: each keeps its own history, so :kbd[⌘Z] in one never unwinds work in another. A document you have not changed that changes on disk (edited by another program, rewritten by the assistant, or updated by a rename that moved its links) reloads in its tab, and its history starts again from what the file now says.

:::doc-note
Saving writes the file in place, in your project folder, as plain Markdown, JSON, or CSV. Nothing is held in a database; what you save is what git sees. See [Publish](/docs/studio/publish).
:::

**A save keeps the file's layout.** A JSON document goes back to disk the way it was written: an object you kept on one line stays on one line while it fits, a blank line you left between two keys stays, and a character you spelled as an escape stays an escape. Studio reads those facts when it opens the file and honors them when it writes, Text you didn't edit keeps its exact Unicode spelling too, although Studio works on the composed form. Changing one value changes one line of the file, and a project kept in Prettier's or oxfmt's layout is still in it after a save. Something the edit created, a new element or a new object, is laid out the way the formatter would lay it out: a short array on one line, a new object opened up. A repeater written as an element's whole `children` is saved that way too, even though Studio edits it as the one member of a list, so a save never rewrites a list you did not touch. The Code view shows exactly the bytes a save writes, and a change you make there is saved in the layout you typed. A file that repeats a key, or holds a number too large to keep exactly, doesn't open, and Studio names the key or the number.

### When the file changes on disk

Another program, a script or a git checkout can change a file you have open. In the desktop app, on the dev server and in Jx Cloud, Studio notices, and a change made while Studio was disconnected (the machine slept, or the server restarted) arrives as soon as it reconnects:

- A document with no unsaved changes shows the new version. If the file is gone, its tab closes and Studio says why.
- A document with unsaved changes keeps them, and [Problems](/docs/studio/interface/problems-and-progress) says the file changed on disk.

Saving such a document asks first, before anything is written, and the question has three answers:

- **Keep Mine** replaces the copy on disk with your version.
- **Take Disk Copy** throws your edits away and shows the file as it is on disk. Where the file has been removed, the question says so, and taking the disk copy closes the tab.
- **Compare** saves nothing and shows the document as a comparison: the copy **On Disk** beside **Your Unsaved Version**, so you can see what differs before you decide. A file with nothing to draw, such as a collection entry stored as JSON, is compared as text. Your edits stay in the document, and saving again asks the same question. Closing the question does the same.

A save that finds the file changed since you opened it asks the same question. A document you are [co-editing](/docs/studio/publish/collaboration#syncing-is-not-saving) asks it too, about the session's shared edits. The notice in Problems goes away once you save, take the disk copy, close the document, or the file on disk goes back to what you opened.

Studio's other changes to your files, such as a settings change, a new page, an uploaded image or a grid edit, also check that the file is still the one Studio last saw. If another program changed it in the meantime, Studio writes nothing and says so; try again once you have looked. Deleting a file from **Files** or the Library that changed since Studio last listed it deletes nothing and says why; delete it again once you have looked.

## Each document remembers its view

A document keeps its own view state while it's open. Switch from a Markdown page in **Edit** to a component in **Design** and back, and each returns exactly as you left it:

- its [editor and view](/docs/studio/interface/modes),
- its canvas position, and the zoom, but only once you have set one yourself; until then Design keeps fitting the canvas to the pane,
- its selected element and active Inspector tab.

New documents open in their natural editor: Markdown in **Edit**, spreadsheets in **Grid**, the project file in **Variables** the first time, and after that in whichever of **Variables** and **Elements** you were last in.

:::doc-note
**Your project's configuration is one of these documents.** The project file opens like any file, in the Styles workspace, with **Elements**, **Variables** and **Code** as its editors: an unsaved dot, :kbd[⌘Z] to take a change back, :kbd[⌘S] to write it. **Open Project Settings** is a dialog that writes the same file as you change it, through the same document, so while the tab is open a settings change is a step in its history too.
:::

## Reopening a project

**A project comes back the way you left it.** Reopen one and the documents you had open reopen with it: in strip order, in both panes if you were split, with the one you were working on active and the keyboard where you left it. Each document returns in its own editor and view, at the zoom, breakpoint and color scheme you had chosen for it.

If a file was renamed, moved or deleted while you were away, that one is skipped and the rest still open. If none of them survive, the project opens on its home page as it always did. A project with no home page opens with no tab at all, never a blank Untitled one.

Naming a document in the URL still wins: `?file=` opens that file, and Studio leaves the session alone.

## Drilling into a component

Opening a component from the canvas, the Outline tree or the Inspector's **Edit component** action opens it **beside the page, in a second pane**, and puts you in it. The page you came from stays open in the first pane, still on the element you had selected, so you can flip between the two with a click or :kbd[⌃Tab].

The new one carries a small **↳** marker, and hovering it names the document you drilled in from.

## Two panes

:kbd[⌘\\] puts the open document in a **second pane** beside the first. Both are real: each has its own strip of documents, its own context bar and its own editing surface, and either can be a live canvas. Watch the JSON while you edit visually, keep a layout on screen while you edit the page it wraps, or put the same page at two breakpoints side by side.

**Any document can be split.** If it is the only one open, the first pane stays empty until you open something there. The tab moves across as it is, so a page you were designing arrives still in Design rather than reopening as Code, and the side pane offers every editor and every view the document supports.

- **Drag the divider** to change the split. Double-click it to go back to even; the ratio is remembered with the rest of your layout.
- **Click into a pane to work in it.** The Inspector, the Outline, the block action bar and every keyboard shortcut follow the pane you last clicked in: its canvas, its bars, its editor, anywhere. :kbd[⌘⌥0] focuses the side pane without the mouse, and **Focus Primary Pane** in the palette goes back.
- **Drag a document across**, onto the other pane's strip, or onto the right edge of the canvas to create the second pane. :kbd[⌘\\] is the keyboard form of the same move.
- **Open to the Side**, from a file's right-click menu, is the Files tree's own route to a second pane: it opens the file beside whatever you are already looking at, and puts you in it.
- **Close Side Pane** collapses the split. Closing a pane never closes documents. They move back into the pane that remains, and a side pane you empty collapses on its own instead of standing there empty.

The two panes are independent in everything a document owns: each keeps its own view, breakpoint, color scheme, zoom and selection, and editing in one leaves the other exactly as it was.

## A pane that follows the other one

A second pane does not have to hold a document you picked. The **⟲** button on its context bar offers a short list of things it can be _about_ the other pane instead:

- **Code of this document**: the JSON or Markdown, beside the page it draws. In a [co-editing session](/docs/studio/publish/collaboration), which includes the dev server, the Code view holds the document while it is open: type in the code, since text typed on the page is put back.
- **Diff vs HEAD**: what you have changed, beside the page you changed it in, with its own change stepper and its own choice of Visual or Code.
- **Layout of this page**: the layout file the page uses, opened at the element you clicked if you came from **Open Layout →**.
- **Component definition of the selection**: the source of whatever component you select, following you as you select others.
- **Same page at ⟨breakpoint⟩**: one more size of the page you are already looking at.
- **Same page in ⟨language⟩**: the same page's file in another language, on a [multilingual project](/docs/studio/interface/languages). A translation is a different file, so this one _opens_ that file rather than redrawing this one; if it doesn't exist yet the pane says so and names the fix.

The same menu offers **Split Right** in the left-hand pane, and **Close Side Pane**, which works once there are two.

The pane then **follows**: switch documents in the first pane and the Code, the diff and the layout follow along; select a different component and the definition changes with it. Its strip shows what it is about (`Code · /blog`) in place of a filename, with a **✕** that ends the following.

Choose **Keep This Document** (in the ⟲ menu) to stop following and keep what is on screen as an ordinary document, in an ordinary tab, with the strip and history that come with one.

A preset that this document cannot supply is not offered, and it says why: **Layout** on a page that declares none, **Diff** on a file with no changes. If a rule stops resolving while you work (you remove the page's layout, or deselect the component), the pane says so and offers to keep what it has. It does not go blank.

## The jump bar

In the middle of the status bar, along the foot of the window, a breadcrumb trail names where you are in the focused pane (`file › the elements above your selection › the element you have selected`), and every crumb is a button that selects that step. A crumb whose parent has other children carries a **⌃** listing them, so you can move to a sibling element with a click, without hunting through the Outline. The full behavior is in **[The workspace](/docs/studio/interface#the-jump-bar)**.

## The pane context bar

Under the strip (at the top of the pane, in a workspace without one), a labeled row states three things about the document in that pane, and only those three:

- **Editor**, at the left end of the bar, is which editor is open on it: **Canvas**, **Code**, **Grid**, **Entry**, **Home**, **Elements** or **Variables**. It is a row of segments, one per editor this file actually supports, so every choice is on screen and none of them is one that cannot be picked; a document with one editor prints its name as text instead. **Diff** is never offered here. A comparison is opened from [Source control](/docs/studio/publish/source-control), and while you are in one the bar prints **Diff** as text, with **Back to Publish** as the way out. Those are the same names the [status bar](/docs/studio/interface#status-bar) prints, read from one list.
- **View**, for the Canvas editor, offers **Edit │ Design**. See [Editors and views](/docs/studio/interface/modes).
- **Context** is what the page is being rendered _with_. Its popover also holds **Bound data**, which draws every [dynamic tag](/docs/studio/editing/dynamic-tags) as its value or as its name. The size (**Base** and each breakpoint) and, once the project declares a color scheme, **Auto │ Light │ Dark** are segment groups right on the bar, one click each. The rarer choices sit behind the sliders button at the end: the rendering [language](/docs/studio/interface/languages) on a multilingual project, any feature queries, whether the layout's own elements are shown, and **Manage contexts…**, which takes you to where breakpoints and schemes are defined. The button stays a bare icon until one of those is set away from its default, and then it names it (`français`, `No layout`). Before it, a second popover headed **resolving with** carries the document's own data, stacked one per line: a picker per URL parameter on a dynamic page, a small field per option on a component. Its summary counts the values you have set (`2 set`, or `Defaults` when you have set none).

A workspace's home tab (the Content, Media or Publish home) shows only **Editor: Home**. It draws its workspace's own page rather than a document at a breakpoint, so there is no **Context** to choose and no **⟲** menu.

Opening a formula or a function body in the Bottom dock's **[Logic](/docs/studio/logic/formula-workspace)** tab changes nothing here. The bar keeps its three controls, and the status bar keeps its zoom controls, because the document they describe is still on the stage above the dock. The only way out of the editor is the **Close** in its own header. There is one exit and one address.

**Zoom lives in the [status bar](/docs/studio/interface#status-bar)**, at its right end, rather than in this bar or over the canvas: a **fit** picker (**Fit page**, **Fit width**, **Actual size**, **No fit**), the zoom buttons, a slider (double-click it for 100%) and the percentage (click it for 100%). The fit is remembered per document, so coming back to a file frames it the way you left it. It shows the zoom of the focused pane. There is no zoom on the **Code** half of a **Diff** editor, which is a code editor with nothing on it to zoom; the status bar shows no zoom controls there. See **[The canvas](/docs/studio/interface/canvas#pan-and-zoom)**.

Editor-specific actions sit at the right of the bar: **Download** and **Upload**, in the **Code** editor.

## Next

- Find any file fast with **[Quick Access](/docs/studio/interface/quick-access)**
- Browse pages and entries visually in **[the Content workspace](/docs/studio/projects/browse)**
