---
title: "Quick Access"
description: "Open any file in your project by name with the Quick Access palette: how to open it, what it searches, and its keyboard controls."
code:
  - packages/studio/src/panels/quick-search.ts
  - packages/studio/src/surfaces/palette.json
---

# Quick Access

Quick Access is the fastest way to open a file: a search palette that drops over the workspace, finds files by name as you type, and opens your pick on :kbd[Enter]. If you know roughly what a file is called, it beats clicking through the file tree every time.

![The Quick Access palette open over the workspace with results for a typed query](https://jxsuite.com/content/docs/images/quick-access.png)

## Open it

Arrowing through the results announces the highlighted row, so the list is usable without looking at it. The input and the list beneath it are now connected in the way a screen reader expects, which they were not before.

- Press :kbd[⌘P] (macOS) or :kbd[Ctrl+P] (Windows/Linux). It works from anywhere in Studio.
- Or click any segment of the **Command Center** pill in the middle of the Command Bar; the segment you click scopes the search to that level.

Press :kbd[Esc] or click outside the palette to dismiss it.

## What it finds

With a project open, type any part of a filename and Quick Access searches the whole project's documents: pages, components, content, and data files alike. Each result shows the filename and the folder it lives in. Accents are optional, so `cafe` finds `Café`, and installed packages and build output are not listed.

Before you type anything, the palette lists your **recently opened** files, so reopening the file you just closed is :kbd[⌘P], :kbd[Enter]. The list follows a file you rename or move in Studio, and drops one you delete.

With no project open, the palette lists your recent projects instead. Pick one to reopen it. It never mixes the two: with a project open you only ever see that project's files.

A long list of files or elements shows its best 100 matches and says how many there are in all. Type more of the name to reach the rest.

Quick Access matches file names. To find a word inside your pages, use **Search** (**Show Search** in the palette) in the [Navigator](/docs/studio/interface#search).

In the command palette (:kbd[⌘⇧P] or :kbd[Ctrl+Shift+P]), the commands you ran recently come first, under **Recently used**. Until you have run one, the list starts with no heading.

## Keyboard controls

- :kbd[↓] and :kbd[↑] move through the results, and the list scrolls to keep the highlighted row in view.
- :kbd[Enter] opens the highlighted result in a tab.
- :kbd[Esc] closes the palette and puts the keyboard back where it was. :kbd[Tab] stays inside the palette. The mouse works too: click any row to open it. Closing is a display change, so reopening is instant: the palette stays mounted and hidden while closed, and the rows you ranked last time are already there when it opens.

## Next

- See how opened files behave in **[Documents and panes](/docs/studio/interface/tabs)**
- The rest of the keyboard lives in the **[shortcut reference](/docs/studio/interface/shortcuts)**
