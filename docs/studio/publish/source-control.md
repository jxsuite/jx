---
title: "Source control"
description: "Review changes and Branches in the Publish workspace: include and compare changes, sync, switch and create branches, and read your project's history."
spec:
  - studio.md#5.5
  - studio.md#21
code:
  - packages/studio/src/files/deleted-tabs.ts
  - packages/studio/src/publish/source-control.ts
  - packages/studio/src/publish/publish-workspace.ts
  - packages/studio/src/publish/review-changes.ts
  - packages/studio/src/surfaces/publish-workspace.ts
  - packages/studio/src/surfaces/publish-workspace.json
  - packages/studio/src/packages/pull-package-sync.ts
  - packages/studio/src/panels/git-diff-open.ts
  - packages/studio/src/canvas/diff-marks.ts
  - packages/studio/src/canvas/diff-toolbar.ts
  - packages/studio/src/surfaces/diff-toolbar.ts
  - packages/studio/src/canvas/diff-view.ts
  - packages/protocol/src/git-scope.ts
  - packages/protocol/src/git-branches.ts
  - packages/protocol/src/git-pull.ts
---

# Source control

Source control is Studio's built-in git client: it records your work as commits and keeps your copy of the project in sync with its repository. It lives in the **Publish** workspace (:kbd[⌘5]), whose tab in the Command Bar counts the files that have changed: **Review changes** is the change list, the comparison of the change you pick, and the publish card, and **Branches** is the branch list. The count and the change list are about the project, so they stand whether or not a document is open.

![The Publish workspace's Review changes: sync status, the changed files with their checkboxes, and the publish card](https://jxsuite.com/content/docs/images/git-panel.png)

If the project isn't tracked by git yet, Review changes explains what a repository buys you and offers **Initialize Repository** to start tracking it. **Create GitHub Repository** waits beside it, disabled until the project is tracked and has a commit, and hovering it says why. Once it is, **Create GitHub Repository** puts it on GitHub; see **[GitHub](/docs/studio/publish/github)**. Projects created from the [New Project wizard](/docs/studio/projects/create) are already tracked, so you'll only meet this on a folder that came from somewhere else.

A project copied into a folder that another repository ignores (a scratch copy inside a larger checkout, say) counts as not tracked too. Studio never publishes, switches branches or syncs in the repository around it, because none of the project's files could be committed there. A site that is a tracked folder of a larger repository is tracked as usual.

When the project is a folder of a larger repository, Review changes lists that folder's changes and nothing else, named from the project's own root, and publishing commits only those. Anything staged elsewhere in the repository stays staged, so publishing one site never carries another's changes with it. The exception is finishing a merge: git commits a merge whole, whichever folder you finish it from. Pull, push and branches still act on the whole repository, because a branch belongs to the repository rather than to a folder.

With no project open at all, it says what publishing is for and offers **Clone Git Repository** where the platform supports it.

## Review your changes

Review changes is three columns. **Changes** on the left lists everything that changed, named the way your site names it rather than by file: a page by its name and address (**Pricing**, **Page · /pricing**), a post by its title, a component or a template by its name, and an image or any other file by its file name. Pages come first, then entries, components, templates, styles, media and the rest. A tag on each row says what happened: **NEW**, **EDIT**, **DELETE** or **RENAME**. A new folder is listed file by file, so the count is the number of files from the start. Hover a row to see the file it stands for.

- **Pick a row** to see its change in the middle column. The change you are looking at stays picked while you work; once it is published or discarded, the first change in the list takes its place.
- The checkbox **includes** the change in your next publish, and clearing it leaves it out. A change is included the first time Review changes shows it, so an untouched change set reads "5 of 5 included"; one you clear stays out until you check it again, and a file that changes for the first time after that comes in checked. A file you have published is checked again the next time it changes, even if you save it while the publish is still running. **Include all** at the top checks or clears every row. Including a change is staging its file. Save it again and Studio stages the new version when you publish, so what you see is what git will commit.
- **Discard** (the arrow that appears on a row as you point at it) throws its changes away. Studio asks for confirmation first. A new or copied file has no copy in the last commit to go back to, so its Discard is disabled rather than offering to throw the file away. Discarding a renamed file brings it back under its old name. The file under the new name is removed only if nothing in it changed. Otherwise it stays as a new file, because it may hold your edits, or be a different page that git mistook for a rename. It is also disabled where a new file has taken a folder's place, or a folder a file's, because restoring the old one would delete the new. A disabled Discard's tooltip says which of these it is.

The foot of the column holds the checks and the sync controls.

:::doc-warning
**Discard** permanently throws away a file's changes since the last commit. There is no undo beyond the confirmation dialog.
:::

## Read a change

The middle column heads the change with its name, its address and one sentence saying what publishing it does, such as "A new page. It goes live at /pricing." A component or a template says that every page using it changes too. Below the heading is the comparison of your working copy against your last commit. It shows the change two ways, and the switch beside the heading chooses between them.

**Visual** draws the page twice, side by side, inside its layout: **Last published** on the left and **After publishing** on the right, fitted to the column's width. A new page reads **Not published yet** on the left, and a deleted one **Removed by publishing** on the right. Added blocks are marked in green, removed blocks in red, and edited ones are marked on both sides so you can read the before and the after together. Each mark also carries a symbol and its own edge style, so the change is legible without relying on color.

**Code** shows the file's text instead, with changed lines highlighted the way any code editor shows them. A page can be read either way. A file with no visual form, such as a stylesheet, a script or a collection entry stored as JSON, opens straight into Code and the switch reads as a label. A page keeps the full Visual and Code switch while in Code, even after you move to another change or pass over a file with no visual form, so Visual is always one click away. Code scrolls like any code editor and has no zoom pod, because there is nothing on it to zoom.

:::doc-note
The two views answer different questions and neither replaces the other. Visual tells you what moved on the page. Code tells you exactly which characters changed. Some changes are visible in one and not the other: reordering a key, or editing something inside a component, can leave the page looking identical while the text plainly differs.
:::

Use **Next change** and **Previous change**, or :kbd[F7] and :kbd[⇧F7], to walk the changes in order. The counter beside them says where you are. Both sides of the comparison move together, so the block you are reading stays lined up. The stepper stops at the last change rather than looping back to the first.

The comparison keeps up with your work. Saving the file you are reviewing, publishing, discarding, pulling or switching branches all refresh it, and your place in the change list is kept rather than reset. A change you have just published leaves the list, and the next one takes the middle column.

Two kinds of change have no comparison, and the middle column says so. An **image** is shown as the image itself, because a picture is easier to check than a description of one. A **renamed** file needs both of its names to be compared and only the new one is recorded.

## Commit and publish

1. Leave checked the files you want in this publish (every new change starts checked) and clear the rest.
2. Write a summary of your work in the **Summary** box. It becomes the commit message.
3. Choose **Publish live** or **Send for review**, and click the button under the summary. Its words say what it will do. **[Publish](/docs/studio/publish)** describes each destination.

The button is disabled, with the reason beside it, until there is something to publish: a file included and a summary written. Studio folds any live [co-editing](/docs/studio/publish/collaboration) session into the files first, so a commit never misses the last few keystrokes a collaborator typed. If one of those files can't be saved, the commit stops, keeps your summary, and says which file.

If the commit fails, the summary goes back into the box, so you can fix the problem and publish again without retyping it. A summary you started typing while the commit was running is left alone. A push that fails after the commit landed does not offer the same summary again.

![The publish card: the destination, the summary that becomes the commit message, and the publish button](https://jxsuite.com/content/docs/images/git-commit.png)

## Stay in sync

Studio checks the repository for news by itself: when you open a project, every few minutes after that, and when you come back to the window. When there are commits to bring in, a **Pull Updates** button appears beside **Save** in the Command Bar, showing how many, and the **Publish** workspace shows the same button above its content. Click either one. When you are up to date, there is no button.

The bar at the foot of the change list shows where you stand against the repository, with a last-updated time: **Up to date**, or how many commits you are ahead or behind. Studio refreshes this automatically whenever a file in the project changes, whether you saved it in Studio or another program changed it on disk, and whenever someone else commits in the same Jx Cloud session; it checks again every 30 seconds while the Publish workspace is showing. The circular arrow at the left of the bar is **Check for updates**, which asks the repository right away without changing your files.

**Push** sends your local commits up. If the branch is protected on GitHub, Studio offers to push your commits to a new branch and open a pull request instead (see [When the branch is protected](/docs/studio/publish#when-the-branch-is-protected)). It drops to a line of its own under the status when the column cannot hold both on one, so the status never breaks a word at a time to make room.

Studio also pulls automatically when you open a project that has a remote, so a session starts from the current state. If you have commits of your own that haven't been pushed, pulling merges the two for you, and what you haven't committed yet stays as it was. (If you have told git to rebase on pull, Studio rebases instead.) Studio tells you it brought commits in and to which branch, and if you have commits of your own you can then **Push** them.

If you and a teammate changed the same lines, Studio stops the pull, leaves your files as they were, and names the ones that collide. Settle those in git or on GitHub, then pull again. Any other pull that can't go ahead is reported the same way, and changes nothing. There is one exception: conflicts caused purely by Studio's own automated package updates are resolved for you (Studio discards its own machine-generated edits, pulls, and re-applies them; if _you_ edited those files it asks before discarding anything).

A project with no remote yet shows **Local only (no remote)** here, with a **Create GitHub Repository** shortcut.

## Branches

**Publish › Branches** lists your branches, including any that exist only on the remote; switching to one of those makes a local branch that follows it. The one you are on is marked **Current**, with how far ahead or behind its remote it is; every other has **Switch**. **Create Branch…** opens a **New Branch** dialog; type a name and click **Create**, and Studio creates it from the branch you are on and switches to it. Spaces in the name become hyphens. Branches let you try a redesign on the side and only merge it when it's ready.

A page you have open may not exist on the branch you switch to. Studio closes its tab and says so. If the tab has unsaved changes it stays open instead, and Studio says the file was removed. Saving then asks whether to write your changes back or discard them.

:::doc-note
In Jx Cloud each branch opens in a session of its own, so switching reloads Studio on that branch. The button there reads **Switch and reload**, and Studio asks before it does.
:::

## History

**Recent commits**, under the change list, shows your project's latest commits (short hash, message, author, and how long ago), so you can see how the site got to where it is. Before your first commit it explains what one is; with nothing changed since the last commit, the change list says so too.

## As commands

Every source-control verb is a command, listed in [Quick Access](/docs/studio/interface/quick-access) under **Source Control**, and every button in Review changes and Branches is that command: it prints the command's name, and when the command is off, its tooltip says what it needs. The commands that change how the project is set up, and the ones the Publish workspace draws most, are:

| Command                      | What it does                                            |
| ---------------------------- | ------------------------------------------------------- |
| **Initialize Repository**    | starts tracking the open project with git               |
| **Create GitHub Repository** | creates a repository, sets it as the remote, and pushes |
| **Pull Updates**             | brings in the commits the remote has, when it has any   |
| **Push**                     | sends the current branch to its remote                  |
| **Sign In to GitHub**        | authorizes this machine, with or without a project open |

The rest (**Check for Updates**, **Stage**, **Unstage**, **Discard Changes**, **Switch Branch**, **Create Branch…** and **Clone Git Repository…**) are listed in the [command reference](/docs/studio/interface/commands). There is no separate Fetch: Studio checks the remote by itself, and **Check for Updates** checks it now. **Push** needs a remote, and **Pull Updates** is listed only while the branch is behind its remote. The assistant does not run any of them, because it cannot read your working tree.

Naming them gives everything else something to point at: the [deploy checklist](/docs/studio/publish) puts them on its steps, Review changes and **Publish › Hosting** draw their buttons from them, and a failed push can put **Push** itself on the Problem as a working button. **Initialize Repository** is offered only where it makes sense (on a project git isn't already tracking), and says so when it isn't.

:::doc-note
**Sign In to GitHub** belongs to the app rather than the project: a GitHub token is one per machine, and it's revoked in **Preferences › Accounts**. The other four belong to one repository.
:::

## Next

- **[GitHub](/docs/studio/publish/github)** puts a local project on GitHub without leaving Studio.
- **[Publish](/docs/studio/publish)** covers how a commit becomes a live site.
