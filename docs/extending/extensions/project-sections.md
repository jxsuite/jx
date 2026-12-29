---
title: "Project sections and settings"
description: "Owning a project.json section: the project block, projectData and resolvePaths capabilities, and contributing a settings section to Studio."
spec:
  - extensions.md#8
  - extensions.md#9
  - extensions.md#9.1
  - extensions.md#8.5
code:
  - extensions/parser/src/Content.class.json
  - extensions/parser/src/content-data.ts
  - extensions/auth/src/Auth.class.json
  - packages/compiler/src/site/project-sections.ts
  - packages/schema/src/extension-registry.ts
---

# Project sections and settings

A project section is a top-level key of the project file owned by an extension class: `content` (parser), `connections` and `data` (connector), `auth` (auth). Owning a section means three things: your fragment defines its schema, your capabilities load it and expand its `$paths`, and your `$studio` block gives it a settings page. A class claims a section iff its descriptor has a top-level `project` object.

## The `project` block

The parser's `Content.class.json` declares, verbatim:

```json
"project": {
  "key": "content",
  "title": "Content Types",
  "description": "File-based content collections loaded at build and dev-serve time",
  "referenceable": true
}
```

| Key             | Type      | Default | Meaning                                                                                                                                                                                           |
| --------------- | --------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`           | `string`  | —       | The project.json top-level property this class owns (single word by convention; exclusive across extensions).                                                                                     |
| `title`         | `string`  | —       | Studio label.                                                                                                                                                                                     |
| `description`   | `string`  | —       | Human-readable summary of the section. Carried to Studio on each contribution's `project` block; no host draws it.                                                                                |
| `referenceable` | `boolean` | `false` | Opts the section's named entries into the relationships vocabulary ([Relationships](/docs/framework/site/relationships)): a relationship pointer may target the section only when this is `true`. |

The generated `project.schema.json` enforces it. Every field's `$ref` must point into a referenceable section of an extension the project enables, so `jx validate` and your editor report `{ "$ref": "#/auth/users" }` as an error. Run `jx schema` after changing `extensions` so the list is current.

The section's **value schema is not duplicated here**. It lives in the package's project fragment (the manifest's `schemas.project`, see [Schema composition](/docs/extending/extensions/schema-composition)). Hosts that need the entry shape (Studio settings forms, reference pickers) read `properties[<key>]` from the fragment via the registry.

## Loading section data: `projectData`

Behavior attaches through [capability methods](/docs/extending/extensions/capabilities) on the same class. The `projectData` capability turns the raw section value into loaded data:

```text
projectData(sectionValue, { projectConfig, root, registry, io, env, openStore, lazy?, includeHeld?, keepLast? }) → unknown
```

The compiler's site build and the dev server's resolve path both call it, storing the result as `_project[<key>]` in resolved scope, so the parser's `projectData` loads content types through the format registry and pages see the entries as `config._project.content`. The auth extension's `projectData` is nearly a passthrough: it exposes the section's identifiers under `_project.auth` (never secrets).

`projectData` runs whenever the section's key is present, even when its value is empty, so `_project[<key>]` always holds the normalized value of a section the author wrote. What a section contributes is gated more strictly: its `emit` files, `assets` mounts, `head` entries, server mount and schema-push steps appear only when the section is non-empty. A missing key, `null`, `{}` and `[]` all count as empty, so a section whose every field is optional, such as `auth`, is turned on by setting at least one of them.

### Loading on demand

A build reads every part of every section, so it calls `projectData` without `lazy` and gets everything at once. The dev server and Studio serve one page at a time, so they pass `lazy: true`. An owner may then return data that loads each part the first time a class asks for it, with the same shape a whole load has, plus a `complete()` method that loads the rest. An owner that ignores `lazy` returns whole data, and every host reads it unchanged.

`includeHeld` says the host shows authors their work. The dev server and Studio pass `true`, and a build passes nothing unless asked. A section whose entries can be [held back](/docs/framework/site/content-collections#holding-entries-back) leaves them out unless it is `true`, before anything else reads them, so a host that forgets cannot publish one. A section with no such idea ignores it.

### Reading a remote source

`env` holds the host's environment: the process environment with the project's `.dev.vars` applied over it. Store the name of a variable in the section, and read its value from `env`. The same `env` reaches `assets`, `head`, `emit` and a format's `load`. Everything these methods return is published, so never return a value you read from it.

`openStore(name)` answers an [external store](/docs/framework/site/external-stores) the project declares, for a section that reads content from one. It rejects when there is no store by that name, and nothing is contacted until you ask.

When a source cannot be read, throw. A build stops and shows your message, because a site published without its content is worse than a failed build. The dev server and Studio pass `keepLast: true`. You may then return the last data that loaded, or empty data if nothing has loaded yet, and log the failure.

The parser's `content` section uses this. With `lazy`, `_project.content` starts empty: a collection loads the first time it is asked for, with only its frontmatter, and an entry's Markdown body is parsed only when that entry is returned. A page that shows four case studies parses four bodies instead of every collection in the project.

A class written against a whole section still gets one. Unless its implementation declares `static projectOnDemand = true`, the server calls each section's `complete()` before constructing it, so a synchronous `_project.content.get("posts")` sees every entry with its body, as in a build. To get the on-demand speed in your own class, read the section the way `ContentCollection` does and declare the flag:

```js
export class LatestPosts {
  static projectOnDemand = true;

  constructor(config) {
    this.config = config;
  }

  async resolve() {
    const content = this.config._project?.content;
    const posts = (await content?.load?.("posts")) ?? content?.get("posts") ?? [];
    const latest = posts.slice(0, 3);
    await content?.materialize?.(latest);
    return latest;
  }
}
```

`load` and `materialize` are optional, so the same code reads a whole section (a build, or a plain `Map` in a test) unchanged.

## Expanding routes: `resolvePaths` and discriminators

A dynamic route's `$paths` value is dispatched to the section class whose `resolvePaths` capability declares the matching **discriminator**, the key that routes to it. The parser's discriminator is `contentType`, so this page head:

```json
{ "$paths": { "contentType": "blog", "param": "slug" } }
```

dispatches to `Content.resolvePaths(pathsDef, { data, projectConfig, root, locale, env })`, which returns one route-param object per entry (`[{ "slug": "hello-world" }, …]`). Hosts dispatch purely on which discriminator key is present: no central switch statement, no extension aware of any other. The contributed `$paths` shape is also what your document fragment unions into the paths schema resource, so editors validate it. `env` carries the host's environment, which is where a source that reads a database finds its credentials. Studio's **resolving with** popover asks its backend to run the same expansion, so a discriminator you register is offered there with no Studio code. See [Routing](/docs/framework/site/routing) for the authoring side.

## Publishing files: `assets`

If your section reads from directories, the `assets` capability publishes them at a site URL so the files beside its sources are reachable:

```text
assets(sectionValue, { projectConfig, root, env }) → [{ urlPrefix: "/content/blog", dir: "/abs/content/blog" }]
```

The parser returns one mount per content type with a directory source. The site build resolves those URLs for image optimization and copies the referenced files into `dist/`; the dev server serves them from the source. That is what makes a collection's co-located images work, including when the source lives outside the project. Details in [Capability methods](/docs/extending/extensions/capabilities).

## Studio settings: `$studio.settings`

The section class's `$studio` block may declare a settings section, rendered generically by Studio in its Project settings workspace. The auth extension's, verbatim:

```json
"$studio": {
  "settings": {
    "icon": "lock-simple",
    "label": "Authentication",
    "order": 58,
    "layout": "form",
    "entry": {
      "ui": {
        "connection": { "enum": { "$ref": "#/$context/connections" } },
        "secretEnv": { "control": "secret" }
      }
    }
  }
}
```

| Key              | Meaning                                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `icon`           | Section icon in the settings nav. Names a glyph from the Jx UI kit icon set (`@jxsuite/ui/icons`), never an element tag. A name the kit does not ship draws nothing.                 |
| `label`          | Section label (defaults to `project.title`).                                                                                                                                         |
| `group`          | Which group of the settings nav lists the section: `"general"`, `"integrations"` (default) or `"advanced"` (Studio marks it _For developers_). Any other value reads as the default. |
| `order`          | Sort position within its group.                                                                                                                                                      |
| `layout`         | `"form"` (default) renders one form over the whole section value. `"map"` gives master-detail for `type: object` + `additionalProperties` sections: key list left, entry form right. |
| `entry.ui`       | Per-field overrides for the entry form: `control` names a control, `label` titles the field, and `enumLabels` words its choices.                                                     |
| `entry.newEntry` | Template for freshly created entries, with `${key}` substitution.                                                                                                                    |
| `renderer`       | Escape hatch: names a Studio-registered custom section renderer. First-party extensions use the generic path.                                                                        |

Everything else (field labels, types, required marks) comes from the project fragment's schema for the section, so the form stays in sync with validation for free. A field's label is its schema `title`, else its key in Title Case (`databaseId` reads "Database ID").

A section whose entries name a provider, as `connections` does, can let each provider bring its own fields. A connector class that declares `section` and `entrySchema` in its [`connector` block](/docs/extending/extensions/connectors) is offered as a choice of the entry's `provider`, and the entry form then draws that class's keys beside the section's. A class can also describe one of the section's keys its own way, or set it to `false` in `entrySchema` to leave it out of the form. The class's own `$studio.settings` gives the choice its `label` and the keys their `entry.ui` controls. Test Connection appears when any of the enabled providers implements `testConnection`.

The parser's `Content` class shows the `map` layout: its section is a map of content types, so Studio renders a key list (add/rename/delete, slugified) beside an entry form, seeds new entries from `entry.newEntry` (`"source": "./content/${key}/"`, where `${key}` becomes the new entry's name), and swaps the `schema` field for the visual `schema-builder` control. That is the entire implementation of the [Content types](/docs/studio/projects/content-types) surface. No parser-specific Studio code exists.

### Controls and dynamic enums

Built-in controls you can name in `entry.ui`:

- `"schema-builder"`: the visual JSON-Schema field editor.
- `"secret"`: the value is committed via the platform's secret store, **never** project.json.
- `"binding"`: signal/route-param binding.
- Implicit defaults per type, enum, and format cover everything else.

Enum choices may be dynamic via `{ "$ref": "#/$context/<pointer>" }`, a JSON-pointer walk over the project config (with `{@param}` segment substitution and the `$formats` virtual root). Auth's `connection` field above lists the keys of the project's `connections` section; `#/$context/auth/roles` would list configured roles.

:::doc-warning
Secrets never enter the project file. Committed config carries identifiers and env-var _names_ only (`"secretEnv": "BETTER_AUTH_SECRET"`); the `secret` control writes actual values to the platform's secret store, and locally they live in the git-ignored `.dev.vars`. See [Security and secrets](/docs/extending/extensions/security).
:::

## Related

- [Schema composition](/docs/extending/extensions/schema-composition): where the section's value schema lives
- [Capability methods](/docs/extending/extensions/capabilities): `projectData` and `resolvePaths` contracts
- [Server mounts](/docs/extending/extensions/server): giving a section a route subtree
- [Project settings in Studio](/docs/studio/projects/settings): what users see
