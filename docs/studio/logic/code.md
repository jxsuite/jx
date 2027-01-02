---
title: "Code editing"
description: "Drop down to real code when you need it: Monaco for function bodies and document scripts, and the Code editor for a document's raw source."
spec:
  - studio.md#6.4 # the code editor
code:
  - packages/studio/src/panels/editors.ts
  - packages/server/src/code-api.ts
  - packages/studio/src/panels/formula-workspace.ts
  - packages/studio/src/canvas/canvas-render.ts
  - packages/studio/src/services/code-services.ts
  - packages/server/src/code-format.ts
  - packages/studio/src/services/type-check.ts
  - packages/studio/src/services/source-type-check.ts
  - packages/studio/src/services/jxn-completion.ts
  - packages/studio/src/settings/project-sections.ts
---

# Code editing

Everything in the Logic pages so far works without writing code. But Studio doesn't pretend code doesn't exist. When a function outgrows **[statements](/docs/studio/logic/statements)**, or you want to see exactly what a file contains, you get a real editor: Monaco, the same component that powers VS Code, with syntax highlighting, completions, and inline error checking.

![Jx Studio editing a component state function in the Monaco code editor](https://jxsuite.com/content/docs/images/mode-script.png)

:::doc-note
The editor loads the first time you open a code surface, not when Studio starts, because it is the single largest piece of the app and most sessions never need it. Expect a brief pause the first time, and none after that.
:::

Both surfaces below follow the chrome theme you chose in **[Preferences → Appearance](/docs/studio/interface/preferences#appearance)**, and switching it repaints an open editor where it stands.

There are two distinct code surfaces for writing code, and a third for reading a change.

While you type in either editor, the code editor's own keys come first, and an app shortcut it doesn't use, such as :kbd[⌘S], still works. Three app shortcuts win even though the editor has its own use for some of them: :kbd[⌘K] for the Command Center, :kbd[⌘⇧A] for the Assistant and :kbd[⌘⇧,] for Project Settings.

## The function editor

A function body in **Code** mode (the **Statements**/**Code** toggle) is TypeScript, and plain JavaScript is fine as it is: types are removed before the body runs ([Functions](/docs/framework/concepts/functions)). The small text field in the panel is fine for one line. For anything more, click the code icon: **Open in code editor** on a Data-panel function, **Open in editor** on an inline event handler. The body opens in the **Logic** tab of the **[Bottom dock](/docs/studio/interface#bottom-dock)**, under the pane, so the page the handler belongs to stays on screen while you write it.

What you get:

- **Formatting on open**: the body is pretty-printed before you start, with two spaces. [`jx format`](/docs/framework/build/cli#jx-format) does the same from a terminal, so the two never undo each other.
- **Live linting**: problems are underlined as you type, with the message on hover.
- **Type errors**: a body is checked against your page's `state`, so `state.nope = 1` is underlined with `Property 'nope' does not exist on type 'State'`, and each error is also listed in **Problems** under **Type check**. Nothing needs installing: the editor does the checking itself, in the desktop app and in the cloud editor alike.
- **Completions**: type `state.` to see every entry from the **[Data panel](/docs/studio/logic/data)** (your values, data sources, and functions), and `window.` for the standard library (`Math`, `JSON`, …). Named formulas carry their descriptions into the suggestions.
- **Automatic write-back**: edits flow into the document as you type; there is no separate apply step. Save the file as usual when you're done.
- **Your last keystrokes are never the ones that get lost.** Write-back is batched, so at any instant the editor can be a moment ahead of the document, and every way out of it settles that first. Switching to Problems, collapsing the dock, moving to another document, opening a different formula, closing the editor: each one lands what you typed. Closing the tab or quitting counts that text as unsaved and asks you about it, even when nothing else in the document has changed. **Save** lights up with your first keystroke for the same reason, and saving lands what you typed before it writes the file.

**Close**, in the editor's header, writes the body back one last time, exactly as you wrote it, types included, and takes the tab off the dock's strip. Until then the editor keeps its place: collapsing the dock or switching to another document and back leaves it exactly as it was. The same tab carries the **[formula workspace](/docs/studio/logic/formula-workspace)** when what you're editing is a structured expression rather than code.

Type checking is as strict as TypeScript is, except that an untyped parameter is allowed, so a body written as plain JavaScript is not flooded with errors. A value your page does not define a type for (a fetched `Request`, a template, a computed function) is treated as any type rather than as an error. An entry that declares a `type` is checked as that type, and one that names a definition in the page's `$defs` is that definition ([Declared types](/docs/framework/concepts/type-checking#declared-types)). A handler knows the event it receives and the element it is on: `event.key` is known in an `onkeydown`, and `event.currentTarget` is the element. `event.target` is that element too when the event cannot have started on a child, and is otherwise what the browser declares, so reading `event.target.value` on an element with children is an error ([Events and rows](/docs/framework/concepts/type-checking#events-and-rows)). A handler on an element inside a section that has its own `state` sees that state and its parents', and one on a repeated element reads its row as `state.$map`, with `item` typed from the list. A page with a layout may use any name, since the layout's state is not known here. So may a page of a project that has state of its own in its settings, and a layout, which reads the state of whichever page it wraps. Errors in a body you are not editing are not listed until you open it, and a Problem stays listed after you close the editor until you open that body again.

Inside a body, `state` holds your entries (`state.$count += 1` is the code twin of a **Set state** statement), event handlers also receive `event`, and a function's declared parameters are available by name, each with the type it declares if it declares one.

## A document's script

A function that needs an `import`, or helpers of its own, lives in the document's script: a TypeScript module the document carries with it, documented in **[Functions](/docs/framework/concepts/functions#a-module-inside-the-document)**. An entry that uses one of its exports shows **Script** in the Data panel in place of a body, or **Server script** for a server function. Click **Open in code editor** beside it, or run **Edit Script** from the [command palette](/docs/studio/interface/quick-access) and choose the client or the server script. A document with no script yet opens an empty one, and the first character you type creates it as a `script type="module"` element at the top of the page, where the **Outline** shows it. Deleting that element in the Outline removes the script.

The script opens in the same **Logic** tab as a function body and writes back the same way. Three things differ:

- **It is a whole module.** The text has its own `import` and `export` lines, so it is not reformatted on open, and the linting and type checking a body gets do not run on it. The script of a `.jxn` document is checked in two other places: the [Code editor](#type-errors-in-a-jxn-file), and `tsc` from a terminal ([Type checking](/docs/framework/concepts/type-checking)).
- **The canvas runs it as last saved.** A body is drawn as you type. A half-typed module does not load, and loading one on every pause would run its top level again each time, so the canvas keeps running the script the document was last saved with. Save to see your change.
- **An emptied script is removed.** Delete all of the text and the document no longer carries that script.

## Module files

A function can also come from a module in a file of its own, which is the right place for code several documents share. The function entry then shows **Source** (the file's path) and **Export** (which function to use from it) in the Data panel, in place of a body. When that path is a relative one, saving the document files a note in **[Problems](/docs/studio/interface/problems-and-progress#checks-over-your-own-content)** under **Modules**, suggesting the document's own script. It is advice, and a shared module is right as it is.

## The Code editor: the whole file as source

The **Code** entry in the context bar's **Editor** control shows the open file itself as raw source (JSON for pages and components, Markdown for content), as introduced in **[Modes and views](/docs/studio/interface/modes)**. It's the same document the visual surfaces edit, from the other side:

- Edits parse back into the document as you type, so switching back to **Edit** or **Design** shows your changes. While the source is momentarily unparseable mid-edit, Studio simply waits. A repeated key, or a number too large to keep exactly, counts as unparseable too. It never replaces your document with a broken parse. Each pause that changes the document is one step in its undo history, so :kbd[⌘Z] after you switch back steps back through what you typed, one pause at a time.
- The text is the file's own bytes, laid out as [a save writes them](/docs/studio/interface/tabs#studio-saves-only-when-you-do), and the layout you type here is the layout the next save keeps: open an object across several lines and it stays open, close one up and it stays closed while it fits.
- **Leaving Code view takes your typing with you.** Parsing back is batched the same way the function editor's write-back is, so switching to **Edit**, **Design** or another editor settles the last keystrokes first, and the unsaved dot appears if they changed anything. Text that could not be parsed stays in the editor and still counts as unsaved, so you are not asked to choose between a broken parse and losing the line you were writing.
- JSON files are checked against your project's own schema as you type: mistyped keys, wrong value types and missing required properties are underlined, and :kbd[Ctrl+Space] completes property names. Studio uses the `project.schema.json` and `document.schema.json` that [`jx schema`](/docs/framework/build/cli) generates from your enabled extensions, so the editor enforces exactly what `jx validate` does, including extension-contributed sections. It reads them directly, with no network access, so an offline project still gets full validation.
- **Download**, at the right of the context bar, saves a copy of the file elsewhere. **Upload** beside it replaces the file with one from your computer. It writes the project file at once, and asks first if you have unsaved changes.

:::doc-note
You never have to generate those files yourself: Studio refreshes them whenever they are missing or out of date, so a project you have never run `jx schema` on still validates, and turning an extension on or off updates the rules without a restart. In the browser at [studio.jxsuite.com](https://studio.jxsuite.com) the rules are composed for you on the server and nothing is written to your repository at all.
:::

### Completion in a `.jxn` file

A `.jxn` file is completed from the same two schemas, so you are offered what the JSON spelling of the file would be allowed to hold. Suggestions open as you type a name, on :kbd[Ctrl+Space], and when you type a character that starts something: `.`, `$`, `(`, `=`, `"` or `/`.

- **Where a node begins**, you are offered the tag names and the members of the element you are in, such as `state`, `style`, `.hidden` and `$props`. At the top of the file you are offered the document's own, such as `$layout` and `$head`. A member that is already written is not offered again.
- **On an element's line**, you are offered its members with their `=`, such as `.hidden=` and `onclick=`. Accepting one opens the list of its values.
- **At a value**, you are offered what the schema lists for it: `ltr`, `rtl` and `auto` for `.dir`, `#true` and `#false` for a boolean. Where the value is a pointer (a handler, a `$array` row, anything after `(ref)`), you are offered the entries of the file's own `state`, and for a handler only its functions.
- **Inside `style`**, you are offered CSS property names, and inside any other block the members its schema declares.
- **After `(`**, you are offered the annotations that fit there.

Each suggestion carries the schema's description. Nothing is suggested inside a comment, inside what a `/-` comments out, or inside code (a function body or a script), where TypeScript is what you are writing. Where the schema names nothing the list is empty, because the words already in the file are not offered. A suggestion is advice from the schema: a custom element's tag, an attribute or a state entry it does not list is as valid as before. The project file is completed the same way when it is a `project.jxn`.

### Type errors in a `.jxn` file

A page or component kept as a `.jxn` file is checked whole here, the way [`tsc` checks it](/docs/framework/concepts/type-checking) from a terminal: its scripts, every function body, every `${}` template, every `$ref` into `state`, and the props it gives a component it defines itself. An error is underlined where you wrote it, with TypeScript's message on hover, and listed in **Problems** under **Type check** with its line and column in the file. The check runs when the file opens and again shortly after you stop typing, and a collaborator's edit counts as typing. As in the function editor, nothing needs installing.

- **A syntax error comes first.** While any code in the file does not parse, only syntax errors are reported, as `tsc` does. A brace left open is marked at the end of the code it is in.
- **Text that is not Jx Notation gets one mark**, where it stops being valid, and nothing in Problems. The document never takes such text, so there is nothing to list once you fix it or leave.
- **Only this file is read.** A component kept in another file is not looked up, so the props you give it are not checked and nothing is reported for it. `tsc` reads the whole project.
- **A `.json` document is not checked here.** Its function bodies are checked in the [function editor](#the-function-editor).

The Problems listed here replace any the function editor listed for the same tab, since the file is the newer reading of every body in it.

### The project file

Your project's configuration is a document like any other, so it has a Code editor too. In **[Project settings](/docs/studio/projects/settings)**, **Advanced › Source** shows the whole of the project file as it is saved, and **Edit as code** opens that same file in Code, in the Styles workspace: one undo stack, one unsaved dot, so a hand edit in the source and a change made in a settings form can never disagree about what the file says. A the project file is schema-checked as you type like any other JSON.

The project file is also the one document co-editing leaves alone: it configures _your_ editor, so it is never shared with a collaborator. See **[Real-time collaboration](/docs/studio/publish/collaboration)**.

## Reading a change as code

The **Diff** editor's **Code** half is the same editor again, showing your working copy beside your last commit with changed lines highlighted. It is read-only on both sides: one of them is a committed version with nowhere on disk to be written back to. A file with no visual form, such as a stylesheet or a script, is only ever read this way. See **[Source control](/docs/studio/publish/source-control#read-a-change)**.

## When to drop down

- A handler needs a loop, error handling, or an API the structured editors don't cover.
- You're doing a bulk edit. Renaming a state entry everywhere it's referenced is a find-and-replace in the Code editor.
- You want to add parameters to a named formula, or make other edits the panels don't surface.
- You're learning the format: build something visually, then read it in the Code editor. It's the fastest way to understand what Studio writes.

:::doc-tip
Everything the visual editors do lands in the same file you see in the Code editor. There is no hidden layer. If you can express a change in either surface, the result on disk is the same kind of JSON.
:::

## Next

- The file format you're reading in the Code editor: **[Components](/docs/framework/concepts/components)** and **[Reactivity](/docs/framework/concepts/reactivity)**
- Prefer structure when it fits: **[Statements](/docs/studio/logic/statements)**
- Ship your work with **[Source control](/docs/studio/publish/source-control)**
