---
title: "Environment variables and secrets"
description: "Declare the variables your site's server code reads, have jx build write them into wrangler.jsonc, and set secrets on Cloudflare from Studio."
spec:
  - extensions.md#13.2
code:
  - packages/compiler/src/site/environment.ts
  - packages/create/wrangler-jsonc.ts
  - packages/server/src/dev-vars.ts
  - packages/server/src/environment-api.ts
  - packages/server/src/remote-secrets.ts
  - packages/studio/src/settings/environment-section.ts
  - packages/studio/src/surfaces/settings-environment.ts
---

# Environment variables and secrets

Server code reads settings it should not hard-code: an API key, a sender address, the region a site runs in. In Jx these are environment variables, and the project says which ones it needs. Values that are not secret are saved in the project file. Secrets have a name there and nothing more: their values live on your machine and on your host, never in a commit.

## Declare what the site reads

The project file's `env` key names each variable, keyed by a name a shell accepts (letters, digits and underscores, not starting with a digit):

```json
{
  "env": {
    "MAIL_FROM": { "value": "hello@example.com", "description": "Who our mail comes from" },
    "MAIL_TOKEN": { "secret": true, "description": "Sends mail" },
    "SITE_REGION": { "description": "Where the site runs" }
  }
}
```

| Key           | Meaning                                                                         |
| ------------- | ------------------------------------------------------------------------------- |
| `value`       | The value, for a variable that is not secret. It is committed with the project. |
| `secret`      | `true` for a secret. A secret may not carry a `value`; validation refuses one.  |
| `description` | What the variable is for, shown beside it in Studio.                            |

Extensions declare their own variables too, so you do not list them by hand. The auth extension names its signing secret (`BETTER_AUTH_SECRET` unless you chose another name) and each social provider's client ID and secret. When the project and an extension both name a variable and either calls it a secret, it is a secret.

## What the build writes

With a Cloudflare adapter (`cloudflare-workers` or `cloudflare-pages`) and a `wrangler.jsonc` beside the project file, `jx build` writes every non-secret value into its `vars`, and adds the bindings an active extension asks for (a `send_email` binding, for example). It rewrites only the keys that change, so your comments, your other settings and any var you added by hand stay as they are, and a build that changes nothing leaves the file alone. A database connection's bindings are still written by `jx db push`, because that is the command that creates the database.

Locally, `jx dev` and the desktop app hand server code the same values: the process environment, then the project's non-secret values, then `.dev.vars`. A value in `.dev.vars` wins, so you can override one on your own machine without touching the project.

## Secrets in Studio

**[Publish](/docs/studio/publish) › Hosting** has an **Environment** section that lists every variable the site reads, who needs it (the project, or an extension by name), and whether this machine and the Cloudflare deployment each have it. Below the list, one form writes the variable you choose:

- **Save on this machine** stores the value in `.dev.vars`.
- **Push to Cloudflare** sets a secret on the deployed Worker (named by `wrangler.jsonc`) or Pages project (the one Hosting connected), through Cloudflare's API with the account you connected in step 2. Wrangler is not needed.
- **Save in project** writes a value that is not secret into the project file.

The value field is a password field for a secret and empties after each save. Studio only ever reads names back, from your machine and from Cloudflare, so a secret is never shown again once it is set. A secret the deployment is missing appears in the publish checks, so you see it before you publish.

:::doc-tip
Your Cloudflare API token needs permission to edit Workers scripts (for a Worker) or Pages (for a Pages project) to push secrets.
:::
