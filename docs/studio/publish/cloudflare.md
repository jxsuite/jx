---
title: "Publish to Cloudflare Pages"
description: "Connect Jx Studio to Cloudflare Pages: sign in or paste a token, create and connect a Pages project, and watch deployments ride every commit."
code:
  - packages/studio/src/publish/publish-panel.ts
  - packages/studio/src/publish/pages-service.ts
  - packages/studio/src/publish/publish-workspace.ts
---

# Publish to Cloudflare Pages

The Publish panel connects your project to Cloudflare Pages, so that every change you publish builds and goes live automatically. Cloudflare Pages is a free host that serves your prebuilt pages from a CDN, and if your project has a database, sign-ins or more than one language, it also runs the small worker Jx emits for its `/_jx/*` routes and for choosing a visitor's language at `/`. Open it from **Publish › Hosting**: the host section's **Set Up Publishing** button, which is also the **Set Up Publishing** command in [Quick Access](/docs/studio/interface/quick-access).

![The Publish modal showing the connected state with the latest deployment status](https://jxsuite.com/content/docs/images/publish-panel.png)

Before you start, the project needs to live on GitHub. If it doesn't yet, **[GitHub](/docs/studio/publish/github)** walks you through publishing it from Studio.

## Connect your Cloudflare account

The first time you open the panel, it asks for a Cloudflare connection. What you see depends on your Studio platform:

- **Connect Cloudflare**: click it and sign in to Cloudflare in the window that opens. Done.
- **API token form**: some platforms ask you to paste a Cloudflare API token instead. Create one in the Cloudflare dashboard with the permissions the panel names (Account Settings Read, Pages Read/Write), then click **Verify & Connect**. The token stays on your machine.

:::doc-note
Once a token is stored, the panel reports that it is stored. It never renders the token back into the field. The box is drawn empty, and only when you ask to replace the token. Revoking lives with every other credential, in **[Preferences › Accounts](/docs/studio/interface/preferences)**.
:::

If the panel instead says it can't reach the Cloudflare API on this platform, you don't need it at all. Set up Pages once in Cloudflare's own dashboard and publishing still works the same way: publish your changes, and your host builds.

Where the platform holds the connection for you, an authorization that has expired is named as exactly that: the panel says the connection expired and offers **Reconnect Cloudflare**, rather than asking you to connect an account you already connected. Your deployments are untouched. The site keeps serving, and only the panel's ability to read and change the Pages project is waiting on the reconnection.

A hosted Studio may need something from you before it publishes. If so, the step that was refused says why, and Studio offers what the platform offers. Once that is done, run the step again.

## Create and connect a Pages project

Once connected, the panel offers to create a Pages project tied to your repository:

1. **Account**: pick your Cloudflare account.
2. **Pages Project Name**: pre-filled from your project's name; this becomes part of your free site address.
3. **GitHub Owner** and **GitHub Repository**: where the project lives.
4. **Production Branch**: the branch that publishes to your live site, normally `main`.
5. Click **Create & Connect**.

Studio creates the Pages project (or reuses one with that name if it already exists) and configures it to build and publish your site on every push. If Cloudflare reports it can't see the repository, the error includes a link to install the **Cloudflare Workers and Pages** GitHub App. Install it on the repository and try again.

### Connect GitHub to Cloudflare the first time

A Cloudflare account that has never been connected to GitHub has to be connected once, in Cloudflare's dashboard. Until then, **Create & Connect** fails and says there is no GitHub installation for your owner name. Start with these steps rather than the error's install link.

1. In the Cloudflare dashboard, go to **Workers & Pages**, choose **Create application**, then **From Git repository** › **Connect GitHub**.
2. Choose **Connect GitHub account** and approve the request on GitHub.
3. On GitHub's install page for the **Cloudflare Workers and Pages** app, choose the account that owns your site's repository. **Only select repositories** is enough: pick that repository, then **Install & Authorize**. GitHub may ask you to confirm it's you. If Cloudflare lists an organization's repositories instead of opening that page, choose **Add GitHub account** in the account picker above the list.
4. Go back to Studio and click **Create & Connect** again. Studio creates the project, so you don't need to finish the dashboard's setup.

Cloudflare advises connecting a GitHub account to only one Cloudflare account. If yours is already connected to a different one, publish with that account. **[Cloudflare's GitHub integration guide](https://developers.cloudflare.com/pages/configuration/git-integration/github-integration/)** covers changing or removing the app.

### Preview deployments skip image optimization

Cloudflare builds a preview for every branch other than the production one. Those builds are for looking a change over, so Studio sets the variable `JX_IMAGES_OPTIMIZE` to `false` on the Pages project's **Preview** environment when it connects, whether it created the project or reused it. A preview then publishes your images as they are and finishes much sooner. Production builds are not affected.

To have previews optimized like the live site, set `JX_IMAGES_OPTIMIZE` to `true` for the Preview environment under **Settings › Variables and Secrets** in Cloudflare's dashboard. Studio leaves a value you set alone. The variable needs `@jxsuite/compiler` 9.1 or newer in the project; an older compiler ignores it.

## Watch deployments

After connecting, the panel becomes a status view:

- The connected Pages project's name, with a link to your live site address.
- The latest deployment's stage and status (for example _deploy: success_), with a **preview** link to that exact build.
- **Refresh** re-checks; **Disconnect** removes the connection (your Pages project and site stay up; only the link from Studio is removed).

Studio runs one sign-in, project setup or disconnect at a time. While one is in progress, the buttons that would start another are disabled and say what they are waiting for.

There is no publish button here, because publishing is automatic: once a provider is connected, **Publish live** in **[Review changes](/docs/studio/publish/source-control)** commits, pushes and asks Cloudflare what it built. Right after connecting, the panel shows _No deployments yet_. Your next publish starts the first one.

**Publish › Deploys** follows it from then on: the live address and the latest production deployment, a deploy that is running with its steps, every deployment Cloudflare reports, and the branch previews, the deployments built from a branch other than production. Each row says its state in words: **Live** for the production deployment serving the site, **Replaced** for an older one, **Ready** for a finished preview, and **Building…**, **Failed** or **Canceled** otherwise; hover the word for the stage and status Cloudflare reported. The list is read when you open Deploys, when you click its **Refresh**, and again after a deploy finishes.

## Sites with a database or sign-in

Pages serves both halves of a Jx site, but a project with **[data tables](/docs/studio/data)** or accounts needs three things arranged once:

1. **Set the adapter.** Set `build.adapter` in the project file to `cloudflare-pages`, or to `cloudflare-workers` if you deploy the site as a Worker instead: pick it under **How it is built** in **Publish › Hosting**. Connecting this panel doesn't change the adapter for you, and the build stops with an error on **Static** as soon as the project declares data tables.
2. **Push the schema to the real database, from a terminal.** While you develop, a [D1 connection](/docs/studio/data/connections) is stood in by a local SQLite file. Studio's **Push Schema** button goes through that same local backend, so it creates your tables in `.jx/data/<connection>.sqlite` and never touches D1 or `wrangler.jsonc`. `jx db push` is the path that talks to the connection as declared: it applies the same additive plan to D1 itself, and writes D1's binding into your project's `wrangler.jsonc` on the way through. Reaching D1 from outside a deployed worker goes over Cloudflare's API, which needs three things together: the connection's **database ID**, a `CLOUDFLARE_API_TOKEN`, and an account ID (the connection's own **account ID**, or `CLOUDFLARE_ACCOUNT_ID`). Miss one and the push reports the connection as unreachable. With the auth extension enabled, the same command creates its account tables in D1 after yours; **[Auth and secrets](/docs/studio/data/auth-and-secrets)** covers them.
3. **Set the secret values on Cloudflare.** The project file records only the _names_ of environment variables: the session signing secret, a database URL, OAuth credentials. Give each name a value on the Pages project, with `wrangler pages secret put <NAME>` or the environment settings in Cloudflare's dashboard; locally the same names are read from `.dev.vars`. **[Auth and secrets](/docs/studio/data/auth-and-secrets)** covers the whole arrangement.

Your pages stay prerendered and CDN-served either way, because only the `/_jx/*` routes, and the root of a multilingual site, reach the worker. The two adapters arrange that differently: **Cloudflare Pages** ships a `_routes.json` alongside the worker that tells Cloudflare to wake it for those paths and nothing else, while a **Cloudflare Workers** deploy puts the worker in front of every request and hands anything that isn't one of its routes straight to the static assets.

:::doc-note
Studio records the connection under `build.deploy` in the project file (provider, account, project name, and live address), so it travels with the repository, and any copy of Studio that opens the project knows publishing is already set up. Cloudflare builds with `bunx jx build` and serves the `dist/` output. For a project that lives in a subfolder of its repository (opened on Jx Cloud from that folder), the Pages project Studio creates builds in that folder, so the same command builds that project and nothing beside it.
:::

## Next

- **[Source control](/docs/studio/publish/source-control)** is the commit-and-sync flow that triggers each deployment.
- **[Other hosts](/docs/studio/publish/other-hosts)** puts the same site on Netlify, GitHub Pages, or anywhere else.
  - packages/studio/src/surfaces/publish.ts
