---
title: "Preferences"
description: "Application settings in Jx Studio: the theme, the AI provider, every account it holds, and a rebindable keyboard sheet generated from the app itself."
spec: studio.md#15
code:
  - packages/studio/src/settings/preferences-dialog.ts
  - packages/studio/src/surfaces/preferences.json
  - packages/studio/src/surfaces/preferences.ts
  - packages/studio/src/settings/preferences-sections.ts
  - packages/studio/src/panels/settings-menu.ts
  - packages/studio/src/settings/preferences-accounts.ts
  - packages/studio/src/settings/preferences-keymap.ts
  - packages/studio/src/services/settings/kernel.ts
  - packages/studio/src/ui/ai-credentials-form.ts
  - packages/studio/src/settings/developer-panels.ts
---

# Preferences

Preferences holds the settings that belong to **Studio**, not to a project: how the editor looks, which AI provider it talks to, which accounts it has signed you into, and what every keyboard shortcut does. Open it with :kbd[Cmd+,] on macOS or :kbd[Ctrl+,] elsewhere, find **Preferences…** in the command palette, or pick it from the **Settings** menu in the Command Bar, whose submenu takes you straight to Appearance, Assistant, Accounts or Keyboard. However you arrive, the keyboard starts on that section's own item in the list rather than on the first one, so exactly one item reads as the current section.

:::doc-note
**Preferences is not Project Settings.** Preferences follows you between projects, and it works with no project open at all. Project Settings (languages, extensions, contexts, packages) belongs to one project and edits that project's own the project file. You can open both from any workspace: Preferences is a dialog, and Project Settings is a workspace of its own. See **[Project settings](/docs/studio/projects/settings)**. They share the Command Bar's **Settings** menu, which holds exactly these two, side by side, with a divider between what belongs to the app and what belongs to the project. Each one's submenu lists its sections; Project Settings' is grouped into General, Integrations and Advanced, the way its dialog is.
:::

Preferences opens over the workspace rather than replacing it, and :kbd[Escape] closes it. Nothing you do behind it is suspended.

Apart from the Assistant key form, which has its own **Save**, every change here is saved as you make it, with no Apply, and saved for the whole app rather than for this window, so a second window sees it. If a setting cannot be written (a full disk, a configuration folder that is not writable), Studio says so in **Problems** rather than letting it look like it took.

## Appearance

Choose the **Light** or **Dark** chrome theme. The choice applies immediately to the whole window, including any open [code editor](/docs/studio/logic/code) and anything showing over it, and is remembered for the next session.

This is the editor's own theme. It has no effect on the site you're building, whose colors come from your project's styles, and the canvas stays a light document page in either theme so that what you see is what you ship. To preview your own site in a dark color scheme, use the light/dark control on the canvas instead. See **[Contexts](/docs/studio/projects/settings)**.

**Show developer panels** puts **Files** and **Packages** on the Design workspace's rail, beside the Site panel, Insert, Outline and Data. It is off to begin with, because the Site panel already lists your pages, templates, components and media by what they are. Turn it on when you want the project's file tree or its packages a click away; with it off, both are still in the command palette as **Show Files** and **Show Packages**. Like the theme, the choice follows you into every project and window.

## Assistant

Connect the AI provider the [assistant](/docs/studio/ai) talks to: a key from any OpenAI-compatible service or an Anthropic key for Claude, the model to use, and an optional endpoint if you're running a local or self-hosted model. The **Provider** choice appears where the Studio backend can reach Anthropic, which the desktop app and the dev server both can. On platforms that broker it, a keyless **Connect Cloudflare** option sits above the key form.

Everything you enter is stored locally, on this machine, and sent only to the endpoint you chose. The key form's **Save** and **Cancel** appear only once you change the key, model or endpoint, and **Cancel** puts the stored values back. If you disconnect the provider in **Accounts**, the form empties rather than holding on to the old key. Saving leaves Preferences open, so you can check the result in **Accounts** without reopening anything.

## Accounts

Every credential Studio is holding, in one list: **GitHub**, the **AI provider**, and **Cloudflare**. All three are always listed: a connected one says what is stored (whether the AI key is an Anthropic one, the model and endpoint it is used with, the Cloudflare account it is tied to), a disconnected one says what connecting would buy you and when Studio will ask for it.

A connected GitHub account also says **where** the credential is kept, because that differs by build: the desktop app holds it in a file in its own configuration folder that only your user account can read; a browser keeps it in that browser's storage. A connected account offers **Disconnect**, which forgets it on this machine immediately and takes its row back to the disconnected wording. Nothing else is touched (disconnecting the AI provider leaves GitHub signed in), and anything that was waiting on that credential notices at once, so the assistant's setup notice appears or disappears without you reopening anything.

The list never shows the credential itself, only that one is stored. A long endpoint address or account id wraps inside its row rather than being cut off, because it is often the part that tells two connections apart.

On Jx Cloud the Cloudflare row is different in one way that matters: the connection is held for you by the platform rather than stored on this machine, so the row reports what the platform says about it. It names the connected account, or tells you the authorization has expired and offers **Reconnect**, or offers to pick an account when your Cloudflare login covers several and none has been chosen yet. **Disconnect** there reaches the platform and drops the authorization itself, not just a local copy of it.

A hosted Studio may add rows of its own after these three, such as a membership or a role. Each row says what the platform says about it and offers the buttons the platform offers with it, if any. These rows have no **Disconnect**, because what they describe is not a credential Studio holds. Opening Preferences reads them again every time, so a row never reports something that has changed since your last visit. The desktop app adds no rows of its own.

## Keyboard

Every keyboard shortcut Studio has, grouped by where the key is live: **Anywhere**, **Canvas selection**, **Text caret**, **Data grid**, **Code editor**, **Focused dock**, **Palette**. The sheet is **generated from the app's own command registry**, so it cannot be out of date: a shortcut cannot exist without appearing here, a command with no shortcut is not listed because there is nothing to press, and a command an extension adds shows up without anyone maintaining a list.

The same projection produces the published **[Keyboard shortcuts](/docs/studio/interface/shortcuts)** page. That page is what Studio ships with; the sheet in front of you is what your keyboard actually does.

### Finding one

Two searches, because there are two questions:

- **By name.** Type in the field. It matches the command's name, its id, and the printed keys.
- **By keystroke.** Press **Search by keystroke**, then press the keys. The sheet narrows to whatever holds exactly that chord, and says so plainly when nothing does: _Nothing is bound to ⌘J._ This is the question a list can't answer by being read, because a shortcut's printed form is not what you would type looking for it.

While the sheet is listening for a keystroke, the keys you press do **not** run their commands, so you can press :kbd[Cmd+S] to find out what it does without saving anything. :kbd[Escape] stops it listening; it doesn't close Preferences.

### Changing one

**Change** on any row starts listening (the row reads _Press a shortcut…_), and the next keys you press become that command's shortcut. **Cancel** stops without changing anything.

Studio refuses three bindings, tells you which one you hit, and leaves the shortcut alone:

- **That is not a shortcut.** Modifiers on their own are not a chord: hold a key as well.
- **It would fire while you type.** A plain letter, digit or punctuation key needs :kbd[⌘], :kbd[Ctrl] or :kbd[Alt] with it, because Studio listens for shortcuts across the whole window. Keys that type nothing may be bound bare: :kbd[Escape], :kbd[Enter], :kbd[Tab], :kbd[Backspace], :kbd[Delete], the arrows, :kbd[Home], :kbd[End], the page keys, and :kbd[F1]–:kbd[F24].
- **Something already has it.** The refusal names the holder (_⌘D is already Duplicate._) and offers **Show Duplicate**, which filters the sheet to that row so you can move it out of the way first. A shortcut in **Anywhere** is live whichever group has focus, so it conflicts with every group, and the refusal says where the holder is live (_⌘S is already Save, which is live everywhere._). The other groups never have focus at once, so the same keys can mean one thing on the canvas and another in the data grid. **Palette** shortcuts only conflict with each other, because nothing else runs while the palette is open.

A row you have changed is marked **changed** beside its name and grows a **Reset**, which gives the command the shortcut Studio ships with. Choosing that shipped shortcut yourself is the same as resetting: Studio records that you never changed it, so if the default moves in a later release your keyboard moves with it.

A command that ships with two shortcuts has a row each; changing either leaves it with just the one you chose, and **Reset** brings both back.

Your changes take effect immediately in every Studio window you have open, are kept on this machine, and survive a reload. They are yours rather than the project's. Nothing is written into your repository, so a teammate opening the same project keeps their own keyboard.

## Related

- **[The workspace](/docs/studio/interface)**: every region of the Studio window
- **[AI assistant](/docs/studio/ai)**: what the assistant can do once a provider is connected
- **[Keyboard shortcuts](/docs/studio/interface/shortcuts)**: the same sheet, published, showing what Studio ships with
