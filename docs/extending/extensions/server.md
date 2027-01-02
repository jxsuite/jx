---
title: "Server mounts"
description: "How an extension class mounts routes under /_jx/ in the deployed-site worker and the dev server: the server block, mount order, and the shared context."
spec:
  - extensions.md#11
  - extensions.md#11.1
  - extensions.md#11.2
code:
  - packages/compiler/src/site/section-push.ts
  - packages/compiler/src/site/state-class-entries.ts
  - extensions/auth/src/Auth.class.jxn
  - extensions/auth/src/Auth.class.jxn
  - extensions/connector/src/Data.class.jxn
  - extensions/connector/src/worker.ts
  - packages/schema/src/server-actions.ts
---

# Server mounts

An extension class contributes live routes to a deployed Jx site (and to the dev server) when its descriptor carries a top-level `server` object plus a `mount` capability. That is the whole admission test: no plugin API to register against, no HTTP framework to adopt. The generated site worker and the dev server both discover the block through the [extension registry](/docs/extending/extensions/anatomy) and dispatch requests to the handler your `mount` method returns.

This page covers the declaration, the handler contract, how mounts cooperate through the shared context, and the section-owner `deploySchema` hook that lets a mounted section contribute to schema pushes.

## The server block

The auth extension's section class, `extensions/auth/src/Auth.class.jxn`, declares its mount in one line. It names no `module`, because the class file carries the handler itself:

```kdl
server basePath="/_jx/auth" order=10
```

| Key            | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `basePath`     | The route subtree this mount owns. Must be under `/_jx/`. Conflicts are a registry error.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `order`        | Mount order (ascending). Earlier mounts run first and may populate the shared context.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `stateClasses` | The titles of the classes whose state entries this mount serves. See [State entries a mount serves](#state-entries-a-mount-serves).                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `module`       | The import specifier the generated worker imports your class from, by its `title`, resolved from the project root: a package export such as `@jxsuite/connector/worker`, or a project-relative path for a local extension. Leave it out when the class is a `.class.jxn` file carrying its own TypeScript: the worker then imports that script. Otherwise the site build requires it and stops before writing `dist/` without it, and `jx dev` runs that build before it serves, so a missing one stops `jx dev` too, even though the dev server itself runs your class through `$implementation`. |

Every mount lives under `/_jx/` (the reserved subtree for extension routes on a running site), and each `basePath` has exactly one owner. Two extensions claiming the same subtree fail the registry build instead of shadowing each other.

## The mount capability

`mount` is a static [capability method](/docs/extending/extensions/capabilities) with `timing: ["server"]`. It returns a **fetch-style handler**:

```ts
(request: Request, env: Record<string, unknown>) => Promise<Response>;
```

You need no HTTP framework: the generated worker wraps each handler itself (`app.all('<basePath>/*', c => handler(c.req.raw, c.env))`), and the dev server dispatches to it directly.

`mount(options, ctx)` receives:

- `options`: JSON inlined at generation time, plus host-provided values: the section manifest, resolved class constructors, and `references`, the entries of every file-based section the mount's own section points into. Because it is baked into the worker, it may carry identifiers and `projectData` output only, never secret values. See [Security and secrets](/docs/extending/extensions/security).
- `ctx`: the shared server context, described below.

Here is the auth extension's real mount, abbreviated from `extensions/auth/src/Auth.class.jxn`:

```ts
export const Auth = {
  mount(options: AuthMountOptions, ctx: JxServerContext) {
    const state = createAuthMountState();
    ctx.auth = {
      authorize: (input) => Promise.resolve(evaluatePermission(input)),
      getSession: async (request, env) => {
        try {
          const auth = await getAuthForEnv(state, options, env);
          return await getSessionContext(auth, request);
        } catch {
          return null; // fail-closed: an unreachable auth backend means signed out
        }
      },
    };
    return (request: Request, env: Env): Promise<Response> =>
      handleAuthRequest(request, env, options, state);
  },
};
```

The pattern to copy: set up per-isolate state in the closure, publish anything later mounts need onto `ctx`, and return the handler. Secret values (the signing secret, database URLs) never appear here. They arrive through `env` on each request.

## Mount order and the shared context

Each worker isolate creates **one** mutable `JxServerContext` object and passes it to every mount in ascending `order`. Mounts communicate through it:

```ts
interface JxServerContext {
  auth?: {
    getSession(request: Request, env: Record<string, unknown>): Promise<SessionInfo | null>;
    authorize(input: AuthorizeInput, env: Record<string, unknown>): Promise<AuthorizeDecision>;
  };
  actions?: Map<string, (args: JsonObject, env: Record<string, unknown>) => Promise<void>>;
  [key: string]: unknown;
}
```

A mount that serves state entries can also publish an **action** for one of them, and a later mount runs it at request time with arguments of its own. One extension then acts through another without depending on it:

```ts
import { publishAction, serverActions } from "@jxsuite/schema/server-actions";

// In the email mount: each SendEmail entry, by its key.
publishAction(ctx, "project.json#/state/receipt", (args, env) => send(args, env));

// In the commerce mount, when a payment is verified:
await serverActions(ctx)["project.json#/state/receipt"]?.({ orderId: "O1" }, env);
```

The host publishes the project's own server code the same way, before any mount: every `timing: "server"` function and server `Request`, under the key of each entry that declares it. The site worker does it from the build, and the dev server from the project's documents, so a mount runs a site's server function by its key in both.

The first-party extensions demonstrate the choreography: the auth mount (order 10) sets `ctx.auth`; the connector's data mount (order 20) consumes it to evaluate table permission rules. Pick an order above the mounts you depend on: the guestbook example mounts at order 30 so both hooks are already in place.

**Fail-closed rule**: a mount that gates writes on authorization must deny everything except explicitly-public rules when `ctx.auth` is absent. The data mount does exactly this. Without the auth extension, only `public` permission rules pass.

The connector's data mount is the canonical consumer, serving the wire contract every table rides on:

```text
GET    /_jx/data/:table        ?filter=<json>&sort=<json>&limit=&offset=&include=
GET    /_jx/data/:table/:id
POST   /_jx/data/:table
PATCH  /_jx/data/:table/:id
DELETE /_jx/data/:table/:id
```

:::doc-note
The dev server constructs mounts the same way the generated worker does, so `jx dev` exercises the identical code path, including `ctx` ordering and the fail-closed behavior. It activates the same mounts as well: a class owning a project section only when that section is non-empty, a class naming `stateClasses` when an entry of one exists, and any other class always. See [The dev server](/docs/extending/embedding/dev-server).
:::

## State entries a mount serves

Some configuration belongs on a page, not in a project section: the email connection a contact form sends through, or the checkout a button opens. A mount names the classes it acts on in `stateClasses`:

```json
"server": { "basePath": "/_jx/email", "order": 30, "module": "@acme/email/worker", "stateClasses": ["EmailConnection", "SendEmail"] }
```

The build collects every state entry whose `$prototype` is one of those classes, from the project file's `state` and from every document under `pages/`, `layouts/` and `components/`. Your `mount` receives them as `options.entries`, keyed by the file that declares each one:

```json
{
  "project.json#/state/mail": {
    "$prototype": "EmailConnection",
    "from": "site@example.com",
    "apiTokenEnv": "CF_EMAIL_TOKEN"
  },
  "pages/contact.json#/state/sendLead": {
    "$prototype": "SendEmail",
    "connection": { "$ref": "#/state/mail" },
    "subject": "New lead"
  }
}
```

- An entry is inlined into the worker as written, so it holds configuration and env-var names, never a secret value. Read the value from `env` at request time.
- The browser names an entry by its key and sends arguments; your mount looks the entry up in `options.entries`, so what it does is fixed at build.
- An entry counts like a section entry in two more ways. A `provider` it names marks that connector class for the worker to import, so a payment connection reaches its provider in `options.connectors`. A relationship pointer in it (`"products": { "$ref": "#/content/products" }`) adds the entries it points at to `options.references`, inlined by the build and read live by the dev server.
- A mount that names `stateClasses` is active only when it has at least one entry, or when it also owns a non-empty project section. A site that declares no such entry needs no `build.adapter` for this mount.
- The dev server collects the same set and collects again when a document changes, so the mount appears as soon as a page declares its first entry.

## Section-owner deploySchema

Connector classes declare a `deploySchema` capability to sync tables ([Connectors](/docs/extending/extensions/connectors)). A **non-connector** [project-section class](/docs/extending/extensions/project-sections) may declare one too, letting its section contribute steps to the schema push (`jx db push`, the Studio push button). The signature differs, because there is no single connection definition to hand over:

```text
deploySchema(sectionValue, projectConfig, { env, dryRun?, connection?, connectors? })
  → { steps, applied, warnings, connection }
```

- `steps` are ready push-plan entries (`{ kind, table?, summary, sql?, connection? }`). Hosts append them **after** the connector plan and default each step's `kind` to the contributing section key. The auth extension's Better Auth system-table migration lands as `kind: "auth"` steps this way.
- `connectors` maps each provider id to the class the push reaches. A dev host (the dev server, and the desktop app behind the studio push button) hands the `local:` stand-ins its mounts receive, so a studio push lands in the stand-in databases; `jx db push` hands each provider's own class, as the generated worker does, so a section's steps land on the connection as declared, the database the connector plan has just written.
- When a push is filtered to a `connection` the section does not live on, return empty steps before opening its database.
- A section owner that throws does not stop the push: the host reports its error beside the plan.

Hosts stay extension-agnostic throughout: registry dispatch only, no extension imports, no hardcoded section names. `Auth.deploySchema` in `extensions/auth/src/Auth.class.jxn` is the working reference.

## Related

- [Capability methods](/docs/extending/extensions/capabilities): roles, `timing`, and how hosts invoke statics.
- [Security and secrets](/docs/extending/extensions/security): why mount options carry identifiers and `projectData` output only.
- [Tutorial: a guestbook extension](/docs/extending/extensions/tutorial-guestbook): a mount built end to end.
- [Protocol route reference](/docs/extending/reference/studio-routes): the `/__studio/*` routes, a separate surface from `/_jx/*` mounts.
