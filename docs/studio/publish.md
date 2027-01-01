---
title: "Publish"
description: "How a Jx site goes live from the Publish workspace: review your changes, pick where they go, and your host builds prebuilt pages plus a worker if needed."
spec:
  - studio.md#22.8
code:
  - packages/studio/src/publish/publish-workspace.ts
  - packages/studio/src/surfaces/publish-workspace.ts
  - packages/studio/src/surfaces/publish-workspace.json
  - packages/studio/src/publish/publish-changes.ts
  - packages/studio/src/publish/protected-branch.ts
  - packages/studio/src/publish/publish-quick.ts
  - packages/studio/src/surfaces/publish-quick.ts
  - packages/studio/src/surfaces/publish-quick.json
  - packages/studio/src/publish/publish-ids.ts
  - packages/studio/src/publish/publish-commands.ts
  - packages/studio/src/publish/deploy-checklist.ts
  - packages/studio/src/surfaces/panel-deploy-checklist.ts
  - packages/studio/src/github/github-publish.ts
---

# Publish

Shipping a Jx site is part of the Studio flow, with no terminal and no separate deploy tool. It happens in the **Publish** workspace, the last tab in the Command Bar (:kbd[⌘5]), which counts your unpublished changes. Remember the primary boundary: **Studio publishes your code; it doesn't build the site.** Studio's job ends when your files reach your repository and your provider has been told about it; the build itself happens on your host.

![Jx Studio's Publish workspace: the destination, the summary and the publish button beside the changes](https://jxsuite.com/content/docs/images/git-commit.png)

## How it goes live

1. In **Publish › Review changes**, every change is included the first time it shows up. Uncheck any file you want to leave out of this publish (it stays out until you check it again), write a one-line summary, and choose where the changes go.
2. Check the card under the summary, which says where your site is hosted and what publishing there does, then click the button below it. Its words say what it will do: **Publish live** when a host is connected, **Commit and push** when there is a remote but no host, **Commit** when the project has no remote yet, **Send for review** for a pull request.
3. The push wakes your host (or CI), which builds the project into plain HTML, CSS, and a little JavaScript, and serves it from a CDN. Your site is live.

**Quick publish.** The small arrow beside the Publish tab opens a panel under it with the change count, the first few changes named the way Review changes names them (**NEW Pricing**, **EDIT Base**), the rest summed up by kind ("+ 1 post, 2 images"), the destination, a summary field and one line of checks. A changed template says how many pages it changes, such as "affects 4 pages". **Publish now** takes every change to the destination you picked; **Review all** opens Review changes instead, where you can leave a change out. Click anywhere else or press :kbd[Esc] to close it.

**How you hear about it.** Anything that takes a while runs as an **Activity** in the Bottom dock, with its steps ticked off in order and its log underneath (creating the repository, adding the remote, pushing, waiting on the host), and the same steps show in **Publish › Deploys** while they run. Nothing about that is transient once it goes wrong: a push the remote refused goes on the **Problems** list, carrying the host's own error and the activity's log, and stays there until you deal with it. Without a connected host, a Publish live or Send for review that saved your commit but could not push it says **Committed, but the push was refused.** there until a push gets through, with a Push button for a refused Publish live, unless your branch rules were the reason. See **[Problems and progress](/docs/studio/interface/problems-and-progress)**.

Because every Jx file is plain text, JSON, Jx Notation or Markdown, each publish is a clean, reviewable set of changes: no binary blobs, no database dumps.

## Where your changes go

Review changes and quick publish both offer two destinations, and each says in one sentence what choosing it does:

- **Publish live** commits what you included to the branch you are on, then ships it. With a host connected it pushes and asks the host what it built; with only a remote it pushes; with neither it commits, and says nothing leaves your machine.
- **Send for review** saves the change to a new branch named after your summary (`studio/add-a-pricing-page`), pushes it, and opens a pull request into the branch you were on. Once you have typed a summary, the choice names the branch it will create. It is Jx Cloud only, the one host that can open pull requests. In the desktop app and the dev server the choice is drawn disabled with that reason, rather than pushing a branch that opens nothing.

:::doc-note
In Jx Cloud, every commit lands on GitHub as you make it, and each branch opens in a session of its own. So Send for review from a branch of your own opens the pull request from that branch into the repository's default branch. From the default branch itself, a commit there would already be live, so Send for review saves your changes to a new `studio/` branch on GitHub instead, takes them out of the default branch's session, and opens the pull request from the new branch.
:::

### When the branch moved while you were editing

In Jx Cloud, someone else can publish to the same branch while you are still editing it. If their changes touch the same files as yours, your publish can't land on that branch as it stands, so Studio asks whether to **Publish to a New Branch** instead. The dialog names the branch that moved and the files both of you changed, and suggests a branch name based on your summary, which you can change.

Confirm, and Studio saves your changes to that new branch, opens a pull request from it into the branch that moved, and brings your session up to date with everyone else's changes. Resolve the overlap in the pull request on GitHub, then merge it. Choose **Cancel** to keep your changes where they are, with your summary.

Files you changed in exactly the same way as the published version don't count as a conflict. Studio treats them as already published.

### When the branch is protected

If your repository's rules on GitHub only let changes into a branch through a pull request, pushing to that branch directly is refused. Studio recognises that refusal and asks whether to **Push to a New Branch** instead. Your commit is already saved on your computer, and the dialog suggests a branch name based on its summary, which you can change.

Confirm, and Studio moves you onto the new branch, pushes it, and opens a pull request from it into the protected branch. Where Studio can't open the pull request itself, it opens GitHub's page for creating it, with both branches filled in. Choose **Cancel** to leave the commit where it is.

Publishing first saves any file you are co-editing with someone else. If one of them can't be saved, nothing is committed: your summary stays in the box and the error names the file.

## The four views

- **Review changes** is three columns: your changes on the left, each named as your site names it (a page by its name and address, a post by its title) with a tag saying what happened, the comparison of the change you pick in the middle, and the destination, the summary and the publish button on the right. The checks sit at the foot of the list. See **[Source control](/docs/studio/publish/source-control)**.
- **Deploys** is the live site (its address and its latest deployment), any deploy running now with its steps, every deployment your host reports, and the branch previews: the deployments built from a branch rather than for production. The address is the one your host reports, or else the **Production URL** in Project Settings › Overview. Until a host is connected, Deploys offers **Set Up Publishing** rather than **Deploy**.
- **Branches** lists your branches, including ones that are only on the remote (switching to one makes a local copy that follows it), with **Switch** on every one but the current, which shows how far ahead or behind its remote it is. **Create Branch…** asks for a name and creates it from the one you are on.
- **Hosting** sets up publishing in three numbered steps, each marked **Done** or **To do**. It is where the site is published from and to: where the project is saved (git, and the GitHub connection), where it is hosted (Jx Cloud or your own Cloudflare account), how it is built (the build adapter), its environment (the variables the site's server code reads, and the secrets you save locally or push to Cloudflare; see [Environment variables and secrets](/docs/framework/site/environment)) and its address (the host's, or the Production URL you set), with the deploy checklist underneath. **Open Deployment Dashboard** appears once a host is connected.

## The checks

Review changes lists two checks above the destination, and quick publish folds them into one line:

- **The next deploy step**, from the checklist below, with the button that fixes it.
- **Does the site build**, where your host can build it. **Check build** runs a build of the changes as they stand and reports the page count or the first error. Save any file afterwards and the check shows as not run again, rather than as passed.

Each check starts with an icon for its state: a tick when it passed, a warning when there is something to do, a question mark when it has not been checked yet, and a cross when it failed. A screen reader reads the state out in words. The steps of the deploy checklist are marked the same way. **Create GitHub Repository** needs a commit to push, so on a project without one it says so in Problems and creates nothing.

## What's missing, before you start

Publishing is a chain: the project is tracked by git, it has a remote and the remote is current, a provider is connected, and something has actually deployed. Each link is a different action, so Studio keeps the whole chain in one place: the **Deploy checklist**, in **Publish › Hosting**, and also in the **Activity** tab of the Bottom dock (:kbd[⌘J] / :kbd[Ctrl+J]), beside the long operations, because a deploy is one.

Four steps, in the order they have to be done, each ticked off or explained:

| Step                            | Satisfied by                                |
| ------------------------------- | ------------------------------------------- |
| **Track this project with git** | **Initialize Repository**                   |
| **Push to a remote**            | **Create GitHub Repository**, then **Push** |
| **Connect a deploy provider**   | **Set Up Publishing**                       |
| **Deploy**                      | **Deploy**                                  |

Every step carries the command that satisfies it as a button, rather than a sentence telling you to go and find one. The button wears that command's own name, so it's disabled with a reason when it isn't available yet. A step that's done says what is true now (the branch you're on, the Pages project you're connected to); a step that isn't says what satisfying it buys you. When a Deploy ends with no new deployment reported, the **Deploy** step shows the latest one known and says that Cloudflare has not reported a newer one.

:::doc-note
A step Studio can't answer says so with a **?** rather than guessing. "Nothing has deployed" and "nobody has asked Cloudflare" look the same from inside the app, and a checklist that renders the second as the first would tell you to redo a deploy that already worked.
:::

The **status bar** carries the same chain in 24 pixels: its project field shows the **next blocking step** as its label, so the item both explains what's missing and fixes it when you click it. With the chain whole it reads **Deployed**, and clicking it opens your provider's dashboard. The branch item beside it opens the Publish workspace.

## The build adapter

The **deployment adapter** tells the build how to package the output for your target: Static, Bun, Node, Cloudflare Workers, or Cloudflare Pages. It isn't a creation-time decision: set it whenever you know where the site is going, from the **How it is built** picker in **Publish › Hosting**. Switching hosts means switching the adapter; your pages, components, and content stay the same.

Every page is built ahead of time, so what the CDN serves is finished HTML however the site is put together. Pick one of the non-Static adapters and the same build writes a small worker beside those files for your host to run. That worker is what answers the `/_jx/*` routes behind a database, sign-ins, or server functions. A database, sign-ins or server functions make an adapter mandatory: the build stops with an error on **Static**. **[Build output and adapters](/docs/framework/site/deployment)** lists what each adapter emits.

## The Publish commands

Four commands are in [Quick Access](/docs/studio/interface/quick-access) under **Publish**, always listed and each disabled with the one sentence that says why:

- **Quick Publish** opens the quick publish panel. Needs a project tracked by git.
- **Set Up Publishing** opens the provider connection flow. Needs a platform that can reach the Cloudflare API; see **[Cloudflare Pages](/docs/studio/publish/cloudflare)**.
- **Deploy** pushes the current branch and then asks your provider what it made of it. Needs a repository with a remote and a connected provider. It doesn't commit for you: publish from Review changes to commit and deploy in one step.
- **Open Deployment Dashboard** opens the connected Pages project on Cloudflare.

**Go to Publish** (:kbd[⌘5]) opens the workspace on the view you left it on.

**Deploy runs as an Activity, not a toast.** The row shows its two steps (pushing, then asking for the deployment) with the log underneath, and it's honest about which one it's on: it waits for the deployment _record_, which appears within seconds, not for the build, which takes minutes. If the push fails, the failure becomes a Problem that outlives the operation, carrying the log and a recovery button: **Push**, the real command, so it can be run straight from the row. It reports only a deployment your provider started since the push, never an earlier one, and not one your provider names another branch for. Studio asks git which branch it is pushing just before the push, so a deployment that names a branch is accepted only when the names match. A deployment with no branch named is accepted. If nothing new has been reported when the wait is over, the activity says exactly that instead of claiming a result. The wait is shorter when there is nothing to push on a branch your provider has already built, except on a host that keeps your git for you.

:::doc-note
Rolling a deployment back is not in Studio yet: no host API is wired to it. Use your host's dashboard (**Open Deployment Dashboard**) to promote an earlier deployment.
:::

## The surfaces

- **[Source control](/docs/studio/publish/source-control)**: Review changes and Branches, where you include and compare changes, sync, branch, and read the history.
- **[GitHub](/docs/studio/publish/github)**: connect your GitHub account and publish a brand-new project as a repository in one flow.
- **[Cloudflare Pages](/docs/studio/publish/cloudflare)**: connect a provider so every push builds and publishes on its own.
- **[Redirects](/docs/studio/publish/redirects)**: keep old URLs working when a page moves, checked for chains, loops and rules a real page shadows.

## Next

- Understand the build and routing in **[Site architecture](/docs/framework/site)**
