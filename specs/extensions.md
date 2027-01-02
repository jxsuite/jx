# Jx Extensions Specification

## Extension Packages, Schema Composition, and the Capability Contract

**Version:** 0.5.49-draft\
**Status:** Partial\
**Updated:** 2027-01-02\
**License:** MIT

Supersedes v1 ("Format-Extension Classes and the Capability Contract"). The format-class contract from v1 survives unchanged (§6–§8); v2 adds the package layer around it: extension packages, manifest-driven registration, JSON-Schema composition, project sections, server mounts, and the studio settings vocabulary. The relationships vocabulary has a companion spec: [relationships.md](./relationships.md).

---

## 1. Overview and principles

Jx documents are JSON. Everything else — markdown and CSV content, dynamic data tables, authentication, payments, or anything a third party dreams up — enters the system through **extension packages**. The core story:

> Jx provides the canvas. Each project defines its own shape. Any developer can extend the framework in every way the core extensions do — without forking or refactoring the core packages.

Principles:

1. **Extensions are packages.** The unit of admission is an npm package (or a local directory) shipping a `jx-extension.json` manifest. A project opts in with one line.
2. **Core never depends on extensions.** Extension packages live in the repository's top-level `extensions/` tree and may depend on core packages (`packages/*`) and on each other. No core package may declare a runtime dependency on an extension package or import from one in `src/`. CI enforces this (`scripts/check-dep-rules.ts`).
3. **JSON introspection first.** Hosts read JSON (manifests, `.class.json` descriptors and their `.class.jxn` spelling, schema fragments) to discover what an extension provides, and import implementation code only to invoke declared static capability methods by `role`.
4. **JSON-Schema-native validation.** A project's effective schema is a plain JSON Schema 2020-12 document composed from the core schema and each extension's shipped schema fragment. Any compliant validator can validate a project offline — there is no jx-specific composition runtime.
5. **`.json` and `.jxn` are the native formats.** Jx _is_ JSON, so hosts handle `.json` inline and consult the registry for everything else. `.jxn` is a built-in registry entry (`spec.md` §22): every registry answers for it, it declares `page` and `component`, it is not in the list of classes a project chose, and a class claiming `.jxn` is a configuration error.

`@jxsuite/parser` is the reference extension: its content collections are wired exactly the way a third-party extension would wire them. Swap it out or add new extensions, and every integration point (build, dev server, studio editing, runtime data access, deployed-site serving) keeps working.

---

## 2. Package layout and dependency rules

```
extensions/
  parser/                    # @jxsuite/parser — content collections, markdown, CSV
    package.json             # "jx": "./jx-extension.json"; exports manifest, schemas, classes
    jx-extension.json
    schemas/
      project.fragment.schema.json
      document.fragment.schema.json
    src/
      *.class.json           # class descriptors (format/project/server/connector blocks)
      *.ts                   # implementations
  connector/                 # @jxsuite/connector — database connections + dynamic data tables over /_jx/data
  auth/                      # @jxsuite/auth — Better Auth sessions and sign-in flows over /_jx/auth, plus the ctx.auth permission evaluator the data mount authorizes against
  search/                    # @jxsuite/search — build-time search index + headless browser query client
  feed/                      # @jxsuite/feed — Atom and JSON Feed documents emitted from a content collection
```

Rules:

- `packages/*` = **core**, `extensions/*` = **extensions**, `examples` and `sites/*` = leaf apps (exempt consumers, like user projects).
- Extensions may list core packages and other extensions in `dependencies`.
- Core packages may **never** list an extension in `dependencies`, `peerDependencies`, or `optionalDependencies`, and may never import `@jxsuite/<extension>` from `src/`. `devDependencies` are permitted (test fixtures only) — the publish graph uses runtime deps.
- **Bundling carve-outs** are explicit, allowlisted with rationale in `scripts/check-dep-rules.ts`: `packages/desktop` (an offline app shipping a complete environment as installers; never published to npm) bundles the first-party extensions. A cloud studio distribution may do the same in its own app build. Carve-outs live at the app layer, never in core libraries.
- Extension packages follow the same conventions as core packages: published as TypeScript source under `@jxsuite/*`, `workspace:^` intra-repo deps, per-package `bunfig.toml` coverage ratchet, release-please versioning.

---

## 3. Declaration model

A project declares its extensions in `project.json`:

```json
{
  "$schema": "./project.schema.json",
  "extensions": ["@jxsuite/parser", "@jxsuite/connector", "./my-local-ext"],
  "imports": { "PostCard": "./components/post-card.class.json" },
  "content": {
    "posts": { "source": "./content/posts/", "format": "Markdown", "schema": {} }
  }
}
```

- `extensions` entries are bare package names or relative paths (for local / unpublished extensions). Package names resolve from the **project only**: the project's own `node_modules`, through the package's exports map, and never from the host running the tool (`createNodeFormatIO`). First-party extensions get no exemption, which is the point: `@jxsuite/parser` reaches a project exactly the way a third-party extension does, so anything a first-party extension can do, a third-party one can do the same way. Projects own their extension dependencies — a scaffolded project lists `@jxsuite/parser` in its `package.json` — and a host ships none. A project whose install has not run yet resolves none of its package extensions; a host editing it lists what does resolve and says what does not (§9.2), and a build fails naming the package.
- `imports` retains its original, reduced job ([imports.md](./imports.md)): mapping `$prototype` names to **project-local** class files. It no longer registers formats or extensions; imports-based auto-discovery is gone.
- Name visibility: the manifest's class keys become `$prototype`-visible names. On a name collision, a project-local `imports` entry wins over a manifest class, and a state entry's own `$src` wins over both (spec.md §12.5). This holds at every `timing`: a same-named manifest class's `lower` capability (§8.3) never rewrites an entry that names another class file, while an `imports` entry or `$src` naming the manifest class's own descriptor is that class. Two extensions exporting the same class name is an error the registry reports (rename via a local wrapper class to disambiguate).
- **No implicit defaults.** A project with no `extensions` supports only `.json` documents and core state prototypes.

### 3.1 Section keys

Extensions contribute top-level `project.json` keys ("sections") — `content` (parser), `connections` and `data` (connector), `auth` (auth). By convention section keys are single words. The section key is used verbatim as:

- the property name in `project.json`,
- the key under `_project` in resolved scope (`config._project.content`),
- the wire-path segment where applicable.

Two extensions claiming the same section key is a registry error.

---

## 4. The `jx-extension.json` manifest

Located at the package root, referenced by a `"jx"` field in `package.json` (`"jx": "./jx-extension.json"`) and included in `exports` and `files`.

```json
{
  "name": "@jxsuite/parser",
  "title": "Content & Markdown",
  "description": "File-based content collections with Markdown and CSV formats",
  "classes": {
    "Markdown": "./src/Markdown.class.jxn",
    "Csv": "./src/Csv.class.jxn",
    "MarkdownCollection": "./src/MarkdownCollection.class.jxn",
    "ContentCollection": "./src/ContentCollection.class.jxn",
    "ContentEntry": "./src/ContentEntry.class.jxn",
    "Content": "./src/Content.class.jxn"
  },
  "schemas": {
    "project": "./schemas/project.fragment.schema.json",
    "document": "./schemas/document.fragment.schema.json"
  }
}
```

| Key           | Type                     | Meaning                                                                                                                                                                                          |
| ------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`        | `string` (required)      | Package name; must match `package.json`.                                                                                                                                                         |
| `title`       | `string`                 | Human-readable name for studio surfaces.                                                                                                                                                         |
| `description` | `string`                 | One-line description.                                                                                                                                                                            |
| `classes`     | `Record<string, string>` | `$prototype`-visible name → class descriptor path (`.class.json` or `.class.jxn`), relative to the manifest.                                                                                     |
| `schemas`     | `object`                 | Schema fragments this package contributes: `project` (project.json sections), `document` (document positions), `fields` (a fragment whose `$defs` members join the project's field union, §5.3). |
| `moved`       | `Record<string, string>` | Package path a former release exported → the path that replaced it, both as `exports` keys (§4.1).                                                                                               |

The manifest is pure data, validated by the generated `extension-manifest.schema.json` (`@jxsuite/schema`). It enumerates; it does not define behavior — behavior lives in the class descriptors it points to.

### 4.1 Moved paths

> **Status: Implemented.**

A project names an extension's classes by package path (`"$src": "@acme/maps/Map.class.json"`), so renaming an export breaks every project that wrote it, and only the extension knows the new name. Its manifest says so with `moved`, a map from each path a former release exported to the path that replaced it, both written as `exports` keys:

```json
"moved": { "./Map.class.json": "./Map.class.jxn" }
```

- **The moves that apply are the installed ones.** A host reads `moved` from the manifests of the extensions the project enables and has installed (§3), so a project is brought to the version it builds with and never ahead of it. First-party and third-party extensions are read alike, and no host holds a table of its own.
- **A reference is rewritten where it is a reference:** a `$src`, a `$ref` (keeping its `#fragment`), or a member of `imports`, in the project file, a document, a class file or a content file. The same text in prose is left alone. Code is not rewritten: a module that imports a moved path fails to resolve, with the message below.
- **The rest of the file keeps its bytes.** Only the path changes, unless the file also names the old path in prose, when the format's serializer writes it. A file no write-back path covers, or that does not read, is reported and left as it was.
- **Chains collapse.** A path that moved twice is rewritten to its last name, so an extension keeps old entries for as long as it wants a project that skipped releases to be repaired. A chain that returns to itself is ignored.
- **Three places run it.** `jx migrate [root] [--dry-run]` (compiler.md §2.3); a host's package install and version update, which report what they rewrote in `PackageOpResult.migrated` and never fail the package operation over it; and the error for a bare specifier that does not resolve, which names the new path and the command.

A host that installs nothing (a cloud session, which edits the lockfile only) has no manifest to read, and rewrites nothing.

---

## 5. Schema composition

### 5.1 Fragments

- **Core** ships `@jxsuite/schema/schemas/project.core.schema.json`: the core project properties (`name`, `url`, `build`, `imports`, `extensions`, `$schema`, …) plus two published `$defs`: `JxFieldSchema` (the JSON-Schema-subset field shape used by content/table schemas) and `RelationshipRef` (see [relationships.md](./relationships.md)). The core fragment is **open** (no `additionalProperties: false`) — closure happens in the generated entry document.
- **Each extension** ships fragments named in its manifest. A project fragment contributes plain `properties` for its section keys. Fragments must be **standalone-valid** 2020-12 schema documents with their own `$id`.
- **First-party fragment `$id`s** follow `https://jxsuite.com/schema/ext/<extension>/<kind>/v<n>`, where `<kind>` names what the fragment contributes (`project`, `document`, `fields`). Nothing resolves by `$id` — §5.2 embeds fragments by slug and drops the `$id` — so this is a convention rather than a resolution requirement, and a third-party fragment with any other `$id` composes normally. It is worth holding to because the `<kind>` segment is what lets one extension ship a second fragment without renaming its first.

### 5.2 Generated entry documents

`jx schema` writes two committed files into the project root, each a **self-contained, single-resource schema**: the core schema and every enabled extension's fragments are embedded under `$defs`, and **every `$ref` is a root-relative JSON Pointer** (`#/$defs/project-core-v2/$defs/StyleObject`). Generation is two passes — bundle (resolve each fragment file and embed it, keyed by `$id`) then flatten (§5.4: rekey the embeds to readable slugs, drop their `$id`s, rewrite every ref to a root pointer). Neither the relative `./node_modules/...` paths of the intermediate form nor the canonical `$id` refs of the bundled form survive into the committed file, because neither resolves everywhere: relative paths need Node module resolution, which editors do not perform (hoisted workspaces leave in-repo projects without their own `node_modules`), and `$id`-scoped refs inside a compound document need a fully compliant validator, which the editors are not (§5.4). Root pointers are the one form ajv `jx validate`, VS Code's JSON language service, and the studio's Monaco all resolve identically. `jx dev` does not run it on startup (it builds the site); live regeneration happens **on demand** instead: the dev server's `GET /__studio/project-schemas` endpoint (behind the studio's `fetchProjectSchemas` PAL member) regenerates entry documents that are missing or older than `project.json` — so a studio settings save (which rewrites `project.json`) is picked up on the next fetch. The two files:

**`<project>/project.schema.json`**

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$comment": "Generated by `jx schema` from project.json#/extensions — do not edit.",
  "type": "object",
  "allOf": [{ "$ref": "#/$defs/project-core-v2" }, { "$ref": "#/$defs/ext-parser-project-v1" }],
  "unevaluatedProperties": false,
  "$defs": {
    "Fields": {
      "anyOf": [
        { "$ref": "#/$defs/project-core-v2/$defs/JxFieldSchema" },
        { "$ref": "#/$defs/project-core-v2/$defs/RelationshipRef" }
      ],
      "properties": { "$ref": { "pattern": "^#/(?:content)/[A-Za-z0-9._-]+$" } }
    },
    "project-core-v2": { "...": "embedded core fragment, $id dropped" },
    "ext-parser-project-v1": { "...": "embedded parser fragment, $id dropped" }
  }
}
```

Each `$defs` slug is derived from the resource's `$id` — scheme, authority and the conventional `schema/` segment dropped, remaining path segments joined with dashes (`https://jxsuite.com/schema/project/core/v2` → `project-core-v2`), numeric suffix on collision.

**`<project>/document.schema.json`** — the core document schema (`@jxsuite/schema/schema.json`, `$id` `https://jxsuite.com/schema/v1`) embedded the same way and referenced as `"allOf": [{ "$ref": "#/$defs/v1" }]`, plus the paths union resource (`https://jxsuite.com/schema/document/paths/v2`) re-embedded under `$defs.PathsValue` as the union of extension-contributed `$paths` shapes, with each contributing document fragment embedded alongside it. The core reference sits in a single-member `allOf` and **never** as a root-level `$ref`: VS Code resolves a `$ref` by shallow-merging the target's keys into the referencing node, so from the root that overwrites the entry's own `$defs` with the core resource's, breaking every `#/$defs/<embed>/...` pointer.

The emitter composes with project-relative fragment paths as an intermediate form only; the committed output is always run through the bundler and then the flattener (§5.4). Both passes are idempotent on an already-committed document — a resource whose `$id` is already present is never embedded twice, and a document with no `$id`s and no relative refs has nothing left to rewrite — so re-processing a committed entry document is a no-op.

`project.json` binds via `"$schema": "./project.schema.json"`.

### 5.3 The two union resources ($id shadowing)

Two positions are **open recursion points** where fragments must reference the _effective_ union without knowing it. Each is a well-known schema resource that core ships as a default and the generated entry document **re-embeds under the same `$id` with the effective union** — compound-document `$id` resolution then lands every reference on the entry document's embed instead of the shipped default. The override is decided during generation, not at validation time: the flattener (§5.4) rewrites each canonical-`$id` reference to the root pointer of the entry's embed, so the committed file states the outcome outright and no consumer has to implement `$id` shadowing to get it right.

| Resource $id                                   | Position                                                                                                                               | Shipped default → entry-document union                                                                                                                                                                                                                                                             |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https://jxsuite.com/schema/project/fields/v2` | Field-schema values inside section entry schemas (content frontmatter fields, table columns) — recursive through `properties`/`items`. | Default: core `JxFieldSchema` + `RelationshipRef`. Entry adds the `$defs` members of each enabled extension's `schemas.fields` fragment (§4); no first-party extension ships one yet. The entry also constrains every field's `$ref` to the referenceable sections of the enabled extensions (§9). |
| `https://jxsuite.com/schema/document/paths/v2` | The `$paths` value of a document.                                                                                                      | Default: the core source shapes (`values`, data-file `$ref`, a `paginate` list, legacy array) plus an unknown-source escape hatch. Entry drops the escape hatch and unions each extension's paths shape (parser's `ContentPathsSource`, connector's `TablePathsSource`).                           |

Fragments write `{ "$ref": "https://jxsuite.com/schema/project/fields/v2" }` at field positions — no local fallbacks needed.

**Unions are additive, and the two differ in one member.** An entry embed shadows the shipped default outright rather than extending it, so it must restate the core members or they stop validating the moment an extension contributes one. The paths union carries one member the entry union does not: a permissive "source shape from an extension this schema cannot see" branch. A shipped default has no way to know which extensions a project enables, so without it every `{ "contentType": "blog" }` would be a false error wherever the default is what is in play — the studio's offline fallback before per-project schemas arrive, and clients fetching the canonical URL. The entry document does know, so it omits that branch and validates `$paths` exactly: an unrecognized source (a misspelled discriminator, a shape whose extension is not enabled) is an error rather than a route that silently expands to nothing.

Standalone validation registers the shipped defaults (`@jxsuite/schema/schemas/project.fields.schema.json`, `schemas/document.paths.schema.json`); composed validation gets the entry embeds. Because `RelationshipRef` is part of the shipped default, and because the paths default carries its unknown-source branch, a validator that only sees the defaults never reports false errors . The entry differs from the defaults in two places, and checks both exactly: it adds extension extras, and it constrains a field's `$ref` to the project's referenceable sections (§9), which a default cannot know, so against the defaults a pointer into any section passes.

> **Why not `$dynamicRef`?** The 2020-12 dynamic-anchor keywords are the textbook fit on paper, but ajv (8.x) supports `$dynamicAnchor` only at schema-resource roots — and our recursion unit (a field schema) is not the document root, so the entry document cannot legally host the override anchor. `$id` shadowing achieves the identical outermost-wins override with plain `$ref`s and first-class validator support (verified against ajv 8.20; see `packages/schema/tests/project-schemas.test.ts`).

**Everything else is plain composition.** Top-level section keys combine via `allOf` + `unevaluatedProperties: false` at the entry document (2020-12 `unevaluatedProperties` sees annotations from adjacent `allOf` branches — its designed use). Cross-extension unions and enums (such as the provider names a `connections` entry accepts) are emitted by the generator, which is the single aggregation party.

### 5.4 Validation

> **Status: Implemented.**

- Every consumer resolves the committed entry documents **offline with no file access at all**: they are self-contained single-resource schemas (§5.2), so every `$ref` is a root-relative JSON Pointer into the same document. No `node_modules`, no network, no editor configuration.

  **Why root pointers and not a `$id`-keyed compound document.** VS Code's JSON language service — which Monaco embeds, so this covers the studio too — implements neither half of compound-document resolution. It resolves a `#/pointer` ref against the DOCUMENT ROOT, never re-based on an enclosing `$id`, so an embedded fragment's own `#/$defs/StyleObject` reports `$ref '/$defs/StyleObject' ... can not be resolved`; and it treats any ref with a non-empty part before `#` as external, fetching `https://jxsuite.com/schema/...` over the network rather than matching the embedded resource sitting in the same file. Offline that fails outright; online it silently substitutes the shipped defaults for the project's effective unions, which is the §5.3 override quietly not applying. Only the first resolve error surfaces as a diagnostic, so one visible complaint can hide many. Root pointers avoid both paths, and cost nothing under ajv.

  **The `$schema` binding must be satisfied by registration, not by fetching.** A file's own `$schema` (§5.2) OVERRIDES any file-pattern association the host configured — the language service resolves it first and returns — so a host that registers the entry documents only by pattern leaves every bound file resolving a URI it has no way to load. That is not a partial failure: the file then validates against an empty schema, so one "cannot load schema" diagnostic hides every real error in it. A host holding the entry documents in memory (the studio, via `fetchProjectSchemas`) must therefore ALSO register them under the id the pointer resolves to — for a project mounted at the root, `file:///project.schema.json` and `file:///document.schema.json` — which keeps resolution offline and makes the binding equivalent to the pattern association. Enabling a schema-request service is not an alternative: the resolved id carries a `file:` scheme, and fetching would reopen the external-`$ref` hazard the flattening exists to close.

  A relative pointer resolves against the file's OWN directory, so it needs one `../` per level (`../document.schema.json` from `pages/`, `../../` from `pages/blog/`). A pointer with too few names a file that does not exist, and fails identically in every consumer — it is an authoring error, not something a host compensates for.

- **The core schema resolves from the HOST, and a generator that cannot find it stops.** `@jxsuite/schema/*.json` refs are read from the workspace running the generator, before the project-local file at the same path is looked at. The core is the host's because it defines the document contract the host itself reads and writes. Everything else, every extension fragment included, resolves from the project only (§3): a first-party extension's fragments come from the project's install of that extension, exactly as a third-party one's do, so a fragment and the implementation it describes are always the same version. There is no fallback in either direction: if the host has no core the composition fails naming the ref, and if the project has not installed an extension it enables, the composition fails naming the package.

  **Refusing is the point.** A starter pins PUBLISHED `@jxsuite/*` versions because it is a template a user scaffolds from, so iterating one inside the studio runs `bun install` in its root and materialises a real `@jxsuite/schema` beside a workspace far ahead of it. Both the file shortcut and the project-first require preferred that copy, and one starter's committed document schema was composed from a core nine minor versions behind — not merely stale but NARROWER than its own content: `ChildrenValue.oneOf` lost its computed-children branch, which made that starter's own pages invalid against its own schema. Nothing noticed for six weeks, because the artifact was only ever regenerated on the machine that had the shadow. A fallback would restore exactly that failure, silently, on whichever machine happened to carry a stray install.

- **A validator does not write what it is checking.** `jx validate` composes a stale entry document in memory and leaves the committed file untouched; `jx schema` is the command that writes. Regenerating during validation made the check green on a machine with a shadowed core precisely because it validated against the narrower artifact it had just written over the repository's.

- `jx validate` (compiler CLI) validates the WHOLE project tree: `project.json` against `./project.schema.json` (ajv-2020; a restricted file loader with a host-resolution fallback still handles legacy unbundled entry documents); every document under `components/`, `pages/`, and `layouts/` against the bundled document schema; that no named formula reaches itself through `call`, a page judged together with `project.json`'s `state` as the build merges them (spec.md §19.4c); every one of those documents and `project.json`'s `state` against the expression rules (spec.md §19.3 to §19.5); every project-local class file (`*.class.json`, `*.class.jxn`) against the class schema; each enabled extension's fragments compiled standalone against the shipped default unions; and a self-containment check that flags any residual relative `$ref` in a committed entry document ("regenerate with `jx schema`"). CI runs this over every project root in the repo (`bun run schema:validate-all`).
- The generic bundler (embed fragments under `$defs` keyed by `$id`, preserving resource boundaries) is the mechanism behind the committed form, not just an escape hatch: `jx schema` bundles before writing, and the dev server / cloud studio serve the same bundles via `fetchProjectSchemas`. Where a client fetches the canonical URLs instead, it gets the shipped defaults — degradation is _under-suggestion_ of extension field extras, never false errors. Every core schema artifact is served from jxsuite.com at its `$id`: the site's `copy` map publishes each one at its `$id`'s path as `index.json`, so `https://jxsuite.com/schema/project/fields/v2`, and the `project/core/v2` resource its members point into, resolve for a client holding no entry document. `scripts/docs/schema-publication.test.ts` fails when a core artifact's `$id`, or a canonical `$ref` in a core artifact or an extension fragment, names a path the map does not publish. First-party fragment `$id`s (`https://jxsuite.com/schema/ext/...`) are not served, because nothing resolves them (§5.1). The site publishes the released tree, so the served copies are the last release's.

### 5.5 Composition is host-agnostic

Composition itself — core fragment plus each enabled extension's fragments, bundled then flattened — is one pure function taking an injected JSON loader. Every host supplies only the loader, the refs and the section keys its registry reports as referenceable (§9); none supplies the algorithm. A host that passes no keys gets an unconstrained field union, which under-validates (§5.3) rather than refusing a valid pointer. A project's entry documents therefore cannot depend on which host generated them, which is what lets a project move between a laptop, the desktop app and the cloud without its validation changing.

The loader is the entire host-specific surface:

| Host                             | Loader                                                                                                                         | Refs                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `jx schema`, dev server, desktop | Filesystem, restricted to the project root; `@jxsuite/schema` from the host, every other `./node_modules/...` from the project | Project-relative paths                                                        |
| Cloud session                    | A build-time table of bundled artifacts, plus the session's working tree                                                       | Bare specifiers for bundled packages; tree paths for project-local extensions |

The cloud composes **on demand and writes nothing back**: a cloud project needs no committed `*.schema.json` to get full editor validation. Its constraint is that a Worker ships a fixed set of extension packages, so an extension the platform does not bundle is dropped from the registry before composition rather than passed to it — the composer fails loudly on a fragment it cannot load, because emitting an entry document that silently under-validates would be worse than an error. Dropping the extension instead lands on the §5.3 degradation: under-suggestion of that extension's extras, never false errors.

---

## 6. Class descriptors and admission blocks

An extension's classes are ordinary Jx class descriptors, written as `.class.json` or as `.class.jxn` (spec.md §22.7). A class participates in host dispatch through one or more **admission blocks**:

| Block       | Grants                                                                                      | Spec section |
| ----------- | ------------------------------------------------------------------------------------------- | ------------ |
| `format`    | File-extension dispatch: parsing, serialization, content discovery/loading, studio editing. | §7           |
| `project`   | Ownership of a project.json section: data loading, `$paths` resolution, studio settings UI. | §9           |
| `server`    | A mounted route subtree in the deployed-site worker and the dev server.                     | §11          |
| `connector` | A database connection provider: dialect, schema deploy, bindings, connection testing.       | §12          |

Classes with no admission block are plain external classes (state `$prototype` targets) — the standard contract: a constructor taking a single `config` object, an instance `resolve()` returning JSON-serializable data, optional `subscribe()` for reactive updates.

### 6.1 Host introspection contract

> **Status: Partial.** Steps 2 to 4 ship in `buildExtensionRegistry` (`packages/schema/src/extension-registry.ts`) and `FormatEntry` (`packages/schema/src/format-registry.ts`). Step 1 diverges: hosts resolve `<specifier>/jx-extension.json` through the package's exports map, the rule §9.2 states, and never locate a manifest through the `"jx"` field, which only the catalogue reads, as the §9.2 hint (`declaresJxField`, `packages/server/src/extension-catalog.ts`). Step 5 is not built: no host reads a capability's `timing` (§8.1).

Hosts **introspect JSON only** and import code only to invoke:

1. Resolve each `extensions` entry to a package root; read the manifest named by its `"jx"` field; read each listed class file. A host reads a `.class.jxn` through `FormatHostIO.loadClass`; a host with none reads JSON only.
2. Detect participation via the admission blocks.
3. Find capabilities by scanning `$defs.methods` for well-known `role` values; the method's `identifier` (fallback: its key) names the static method.
4. To invoke: import `$implementation` (resolved relative to the class file's location), or, without one, the class's own module by its `jx-script:` specifier (spec.md §22.7); take the export named by the class `title`, call `Export[identifier](...args)`.
5. Respect `timing`: if the host's environment is not listed, delegate to the dev server.

The registry implementing this contract lives at `@jxsuite/schema/extension-registry` (`buildExtensionRegistry(extensions, io, projectRoot)`) with injected I/O so the identical logic serves node and browser hosts.

---

## 7. The `format` block

> **Status: Implemented.**

Unchanged from v1. A class participates in format dispatch iff it has a top-level `format` object:

```json
"format": {
  "extensions": [".md"],
  "mediaType": "text/markdown",
  "documentKinds": ["page", "component", "content"],
  "exportTarget": true,
  "remote": false
}
```

| Key             | Type                                 | Default | Meaning                                                                                                                                                                                                                                        |
| --------------- | ------------------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extensions`    | `string[]` (required)                | —       | File extensions claimed, with leading dot.                                                                                                                                                                                                     |
| `mediaType`     | `string`                             | —       | Media type (RFC 6838), **validated**: a malformed value fails the registry build. The `Content-Type` every server Jx runs sends for the claimed extensions' files; its essence keys the studio's file pickers and editor language id.          |
| `documentKinds` | `("page"\|"component"\|"content")[]` | `[]`    | `page`/`component` admit the extension into pages/components discovery globs; `content` admits it as a content source.                                                                                                                         |
| `exportTarget`  | `boolean`                            | `false` | When true, site builds emit a serialized sidecar per page in this format (requires a `serialize` capability).                                                                                                                                  |
| `remote`        | `boolean`                            | `false` | When true, the `load` capability accepts `http(s)` URLs as sources. Remote content sources **must** name a remote-capable format explicitly — there is no implicit remote format. A remote source that cannot be read fails the load (§8).     |
| `store`         | `boolean`                            | `false` | When true, the `load` capability reads a path in an external store itself, through `options.store` (`storage.md` §8). Such a format may claim no extension: `"extensions": []`. Any other format is given local copies of a store's documents. |

Two classes may claim the same extension **only with disjoint capabilities**; the registry build fails on an ambiguous `(extension, capability)` pair, and on two classes that declare different `mediaType`s for one extension, compared in their served form (a class that declares none defers to one that does). A registry never claims `.json`.

**An `exportTarget` sidecar is advertised from its page.** The site build adds `<link rel="alternate" type="…" href="…">` to the page's `<head>` for each sidecar it wrote, using the format's media type without parameters, so a reader of the HTML can find the twin without guessing its path (site-architecture.md §8.4.3). A format with no `mediaType` is still exported and is not advertised.

**`mediaType` is parsed, not passed through.** The value reaches an HTTP header, a file picker's `accept` filter and an editor's language id, and nothing checked it — so `text/markdown;variant GFM`, one missing `=`, would have been served verbatim as a malformed header value. The grammar enforced is RFC 6838 §4.2: `type "/" [tree "."] subtype ["+" suffix] *(";" parameter)`, both halves limited to 127 characters of the restricted set, with the `vnd.`, `prs.` and `x.` registration trees recognized. The check is **grammatical, not a registry lookup** — an unregistered subtype is well-formed and is accepted.

**What a server sends.** The dev server (every static lane, asset mounts and `jx dev`'s built pages included), the desktop project server, the built-site and live preview origins and `jx preview` answer a file whose extension an enabled format claims with that format's `mediaType`, rendered canonically, with `charset=utf-8` appended to a `text/*` type that names no charset: RFC 7763 requires one for `text/markdown`, and every host reads a format's source as UTF-8. An extension no enabled format claims keeps the host's own answer, corrected by the core table (`MEDIA_TYPE_BY_EXTENSION` in `@jxsuite/schema/media-type`) where a registration disagrees with it, which is why a project without `@jxsuite/parser` still serves `.md` with its `variant`. A deployed site's static files are typed by its host: the two hosts that read `_headers` give a suffix wildcard no common meaning (Netlify specifies `*` inside one path segment, Cloudflare's splat spans segments), so no rule the build could emit names every file of an extension on both.

Parameters are part of the value and carry meaning: `@jxsuite/parser` declares `text/markdown; variant=GFM`, which is how RFC 7763 and RFC 7764 say _which_ markdown a format speaks. That is also why a consumer that **keys** on a type — a File System Access `accept` map, an editor language id — must use the type's **essence** (`text/markdown`) rather than the declared string. `mediaTypeEssence` on the registry entry is that value; two Studio call sites broke the moment the parameter was declared, which is the argument for the distinction existing in the type rather than in each caller's `split("/")`.

---

## 8. Capability methods

> **Status: Implemented.** Every role below is declared in `EXTENSION_CAPABILITIES` (`packages/schema/src/format-registry.ts`) and by a first-party descriptor under `extensions/*/src/`. `resolvePaths` dispatches by discriminator through `resolvePathEntries` (`packages/compiler/src/site/pages-discovery.ts`) in the site build and, through the backend's `POST /__studio/paths`, in the studio's route-parameter picker; the parser registers `contentType` and the connector `table` (`tablePathEntries`, `extensions/connector/src/table-node.ts`).

Capabilities are declared in `$defs.methods` using well-known `role` values. All capability methods are `scope: "static"` — hosts call them on the implementation class without constructing an instance. The instance `resolve()` method remains the runtime's on-demand access path.

| Role             | Block       | Signature                                                                                                         | Consumers                                                                                                                         |
| ---------------- | ----------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `parse`          | `format`    | `(source, options?) → JxDocument \| ContentLoaderEntry[]`                                                         | compiler, server, studio (open file, convert a file)                                                                              |
| `serialize`      | `format`    | `(doc, options?) → string`                                                                                        | studio (save, create a file, convert a file), site build (export sidecars)                                                        |
| `rewrite`        | `format`    | `(source, edits) → string`                                                                                        | rename refactor (repair a reference inside a format that does not round-trip)                                                     |
| `discover`       | `format`    | `(source, { baseDir, exclude? }) → string[]`                                                                      | content loading (list entry files)                                                                                                |
| `load`           | `format`    | `(path, { schema, directiveOptions, root, env, store?, ... }) → ContentLoaderEntry[]`                             | content loading (parse one source)                                                                                                |
| `projectData`    | `project`   | `(sectionValue, { projectConfig, root, registry, io, env, openStore, lazy?, includeHeld?, keepLast? }) → unknown` | compiler site build, dev server resolve — result stored as `_project[<key>]`                                                      |
| `resolvePaths`   | `project`   | `(pathsDef, { data, projectConfig, root, locale, env, urlPattern, params }) → Record<string, unknown>[]`          | pages discovery (`$paths` expansion), studio preview (route-parameter picker, through its backend)                                |
| `lower`          | any         | `(def, context) → JxStateDefinition`                                                                              | compiler — rewrites a state def into a core shape for client output                                                               |
| `emit`           | `project`   | `(sectionValue, { projectConfig, root, env, sections, routes, buildTime }) → EmitFile[]`                          | compiler site build — writes derived assets into the build output (§8.4)                                                          |
| `assets`         | `project`   | `(sectionValue, { projectConfig, root, env }) → AssetMount[]`                                                     | compiler site build, dev server — publishes source directories at site URLs (§8.5)                                                |
| `head`           | `project`   | `(sectionValue, { projectConfig, root, env }) → JxHeadEntry[]`                                                    | compiler site build — contributes `<head>` entries to every page (§8.6)                                                           |
| `stores`         | `project`   | `(sectionValue, { projectConfig, root, env, connectors }) → AssetStore[]`                                         | hosts, through `loadAssetStores` — opens the external stores a project declares (§8.7)                                            |
| `mount`          | `server`    | `(options, ctx) → (request: Request, env) => Promise<Response>`                                                   | generated site worker, dev server                                                                                                 |
| `dialect`        | `connector` | `(connection, env) → Kysely Dialect`                                                                              | data mounts, auth, deploy                                                                                                         |
| `deploySchema`   | `connector` | `(tables, connection, { env, dryRun }) → { statements, applied, warnings }`                                       | `jx db push`, studio push                                                                                                         |
| `bindings`       | any         | connector: `(connection)`; section owner: `(sectionValue, { projectConfig, root })` → wrangler config fragment    | connector: `jx db push`; section owner: `jx build` (§13.2)                                                                        |
| `env`            | any         | `(sectionValue, { projectConfig, root }) → { name, secret?, description? }[]`                                     | `jx build`, studio's Environment section (§13.2)                                                                                  |
| `testConnection` | `connector` | `(connection, env) → { ok, error?, detail? }`                                                                     | the Test Connection action of the settings section whose entries name the provider (§12); `detail` says what a passing test found |

**What `parse` returns is decided by `documentKinds`, not by a second declaration.** A format declaring `page` or `component` returns a `JxDocument`: the compiler builds its page and component globs from `documentExtensions("page"|"component")` and casts every `parse` result, so the claim is already load-bearing in the build. A format declaring only `content` makes no such claim, and may return `ContentLoaderEntry[]` — the parser's `Csv` does exactly that, which is why it declares no `serialize`.

**`rewrite` is not a weaker `serialize`, and the two are not ranked.** `serialize` says _this document round-trips through me_; `rewrite` says only _I can replace these authored values in my own source text and change nothing else_. A format may declare either, both or neither, and a load-only format can honestly promise the second while never being able to promise the first: re-emitting a CSV collection would mean choosing a quoting style, a line ending and a column order the author already chose, while replacing one cell's text requires no opinion about any of them.

`edits` is a list of `{ from, to }` naming values as `parse` produced them, and a match is on the WHOLE value, never a substring — `hero.jpg` must not rewrite the middle of `my-hero.jpg`. Every other byte of the source is preserved. That is the whole contract, and it is enough for the rename refactor: a reference living inside a collection is repaired rather than reported as a remainder the author has to fix by hand (§9.3 of site-architecture.md). Where a format declares both, a rename prefers `serialize`, because a full round trip can express a change — a custom-element tag rename — that a list of value edits cannot.

Studio reads the pair to answer two questions it used to have no answer for:

- **Creation.** A format is offered in the New File dialog when some registered class declares BOTH `parse` and `serialize` for its extension (per `(extension, capability)`, so a split claim across two classes counts). Without `parse` the file cannot be opened after it is created; without `serialize` its first save writes another format's bytes into it.
- **Conversion.** A format is a conversion endpoint when it declares both capabilities AND a `page` or `component` document kind. `.json` is the endpoint every conversion shares, because a registry never claims it (studio.md §8.4).

Declaring both capabilities is therefore the whole of what a third-party format extension has to do to appear in both surfaces; neither carries a list of format names. |

**A host that serves one page at a time may ask for a section on demand.** The dev server and Studio pass `lazy: true` in `projectData`'s context; a build passes nothing, because it reads every part of every section anyway. An owner may then answer data that loads each part the first time a class asks for it. That data keeps the shape a whole load has (the parser's is still a map of collection name to entries), and adds an optional `complete(): Promise<void>` that makes it whole. A host hands an on-demand section to a class as it is only when the class's implementation declares `static projectOnDemand = true`, meaning it reads the section through the owner's on-demand methods. Any other class, and every self-contained class, gets each section's `complete()` awaited first, so a class written against a whole section never sees a part missing. An owner that ignores `lazy` answers whole data, which every host reads unchanged. The parser's `content` section is the one that uses it (parser.md §9).

**A host that shows authors their work asks for held entries.** The dev server and Studio pass `includeHeld: true` in `projectData`'s context, and an owner keeps what its project's rules would otherwise leave out (`site-architecture.md` §7.6). A host that passes nothing gets a production answer, so one that forgets cannot publish a held entry.

**The host's environment reaches every capability that may read a remote source.** `load`, `projectData`, `assets`, `head` and `emit` receive `env`, the process environment under the project's `.dev.vars` (§13), beside `root`. A section or a source names a variable, and the class reads its value here rather than from the process, so one class works in every host. What these capabilities answer is published, so a value read from `env` never appears in it. A host with no project secrets passes no `env`.

**A section's owner opens a store through its host.** `projectData` receives `openStore(name)`, which answers the external store the project declares by that name (§8.7) and rejects when there is none, or when its definition is refused. Nothing is opened until an owner asks. `load` of a format with `"store": true` (§7) receives the opened `store`, `loadDocument(entry)`, which loads one of the store's documents through the format that claims its extension, and `excluded(path)`, which says whether the content type's `exclude` hides a path under `source`.

**A remote source that cannot be read fails the load.** An empty collection looks the same as a collection with nothing in it, so a build that carried on would publish a site with its pages missing. A build therefore stops, naming the content type and the source. A host an author is working in passes `keepLast: true` in `projectData`'s context, and an owner then answers the last copy that process loaded, or nothing when there is none, and reports the failure on the host's console.

`resolvePaths` methods declare a `"discriminator"` — the `$paths` key that routes to them (parser: `contentType`; connector: `table`). Hosts dispatch on which discriminator key is present in the `$paths` value. The studio's route-parameter picker asks its backend to run the same expansion (`POST /__studio/paths`, the optional `resolvePaths` platform member), so every discriminator an enabled extension registers offers its values there; the core shapes resolve in the studio itself, and a backend without the route offers values for those alone. The picker names the page and the working language (`studio.md` §20.6): the page's own language scopes the expansion, then the working language, then the build's reading of the route. **Extensions define dynamic routes, and every platform queries them through the same capability:** the build, the dev server, the desktop app and the cloud session (`desktop.md` §10.1) all dispatch a discriminator to the extension class that registers it, and none of them reimplements one. What a host can expand differs only in what it holds. A build and a local host load the project's extensions and pass their environment, credentials included. The cloud session loads no extension code, because extensions are project code: it expands the core shapes and `contentType` through the parser it bundles for class resolution, passes no `env`, and answers any other discriminator (a connector `table` among them) as one it does not expand, so the picker offers that page's values on the local hosts and the build only. Running a project's extensions in the cloud, and managing its secrets there, are deferred.

**The connector's `table` source** expands a route from the rows of a `data` section table: `{ "table": "products", "param": "id", "field": "id", "filter": … }` yields one parameter object per row whose `field` value is present, bound to `param`. Both default to `id`, a reference field names its target row's id, and `filter` takes the content filter grammar `TableQuery` takes. Rows are read through the connection as declared, with the host's `env`: D1 over Cloudflare's HTTP API (`CLOUDFLARE_API_TOKEN` and the account id), Supabase through its `urlEnv`. The dev server's `local` stand-in (§12) does not apply, because the routes a build writes must be rows the deployed site serves, and the studio's picker reads the database the canvas's `TableEntry` resolves against. A table keeping `timestamps` dates each route by the row's `updated_at` in `_meta.mtime`. The shape is `TablePathsSource`, in the connector's document fragment (§5.3).

**Which table sources need authentication** is the connector's rule, declared per provider beside the providers (`connectionAccess` and `assertPathsAccess`, `extensions/connector/src/paths-access.ts`), never in a host. A `d1` connection needs `CLOUDFLARE_API_TOKEN`, because outside the deployed Worker D1 is read over the HTTP API. A `supabase` connection needs the env var its `urlEnv` names, because the URL carries the database password. A `sqlite` connection needs no credentials but needs the project's own disk, because the database is a file read with `bun:sqlite`. `Data.resolvePaths` checks before it opens anything: a credential the `env` does not carry throws a `PathsAccessError` with code `credentials-required`, naming the connection and the missing variables (never their values), and a SQLite connection inside a Worker throws one with code `filesystem-required`. A host that loads the connector reports either as the reason the source was not expanded.

`locale` is the locale of the route being expanded, when the project declares any (`site-architecture.md` §13.3). `env` is the host's environment, the process environment under the project's `.dev.vars` (the one `jx db push` hands a connector), and is where a source that reads a database finds its credentials (§13). A `resolvePaths` that throws does not stop the build: it is a build error naming the route, the route generates no pages, and every other page is still built.

**The host tells `resolvePaths` which page it is expanding.** The context carries `urlPattern` (`/kb/:category/:slug`, `/kb/*`), `params` (the page's parameter names, in order) and `patterns` (the URL pattern of every dynamic page in the project), so a capability can return the parameters THAT page needs instead of making the author name them: the parser's `Content` matches each entry's route against the pattern when its content type declares a `route` and the `$paths` value names no `param` or `field` (parser.md §9.5). `patterns` is what lets it tell an entry that THIS page does not serve from one that NO page serves, and report only the second (parser.md §9.5). A capability that does not need them ignores them, and a host that does not pass them gets the older behavior. A host also refuses a concrete page URL that has a `.` or `..` segment, a backslash or a NUL, whatever produced the parameter value, because a value read from a document must not name a path outside the output directory.

**`_meta` is reserved in a `resolvePaths` result.** Every other key in a returned object is a route parameter, substituted into the URL pattern; `_meta` is not, and the host strips it before substitution. It carries facts about the **source entry** the route was generated from, which the route would otherwise have no way to learn — its `sourcePath` is the `[slug]` template, not the entry. The one the build reads today is `mtime`, which is what lets a sitemap date each post in a collection by the post rather than by the template (`site-architecture.md` §8.4.1). A capability may omit it; a route with no entry behind it falls back to its own file.

### 8.1 `timing`

> **Status: Partial.** `timing` is parsed with its default (`DEFAULT_TIMING`, `packages/schema/src/format-registry.ts`) and forwarded to the studio (`packages/server/src/studio-api.ts`), but no host acts on it: the compiler and server import the implementation whatever a capability declares, and the studio round-trips every call through `formatAction` (`packages/studio/src/format/format-host.ts`), including the `"client"` capabilities `Markdown` and `Csv` declare.

Each capability method may declare a `timing` array — the environments allowed to invoke it directly:

- Values: `"compiler"`, `"server"`, `"client"`. Default when omitted: `["compiler", "server"]` (assume node-only).
- A host whose environment is excluded round-trips through the dev server (`POST /__studio/format`, `POST /__jx_resolve__`) instead of importing the implementation.
- Browser-safe capabilities (no `fs`/`glob`/node imports on their code path) should declare `"client"` so the studio can call them in-process.

### 8.2 Options as parameters

Capability options are declared as ordinary `parameters` with JSON-Schema types. This gives the studio enough metadata to render option UIs without any host-side knowledge of the extension.

### 8.3 `lower`

`lower` lets a state class compile away: at build time, when a state entry's timing excludes the compiler, the compiler checks the class descriptor for a `lower` capability and, if present, replaces the def in place with the returned core-shape def (`Request`, `Function`, …). This is how dynamic-data queries become plain reactive fetches in compiled sites with no extension code shipped to the browser. `lower` is dispatched through the extension registry, so only a manifest class lowers, and only for an entry that resolves to it under §3's precedence: an entry whose own `$src` or `imports` entry names a different class file keeps that class and is left to its own pipeline.

`context` carries the state key the entry is declared under (`key`), the document's `route` (with its `sourcePath` and path parameters), the project `root` and the `projectConfig`. A class whose entries a mount serves (§11.2) names the entry to that mount from `key` and `route.sourcePath`, as `<document path>#/state/<key>`. A project `state` entry is lowered once more as the project file declares it, with the project file as `route.sourcePath`, and `$site` holds that lowered def in place of the entry as written (site-architecture.md §10.4): lowering is what keeps an entry's configuration on the server, so the entry as written never ships.

A lowered def may carry a `$bundle: string[]` key naming client modules it depends on (typically `npm:` specifiers, e.g. a browser client the def dynamic-imports). The compiler registers each specifier with the sidecar bundler (spec.md §5.3 "Compiled-site delivery") and strips `$bundle` from the def — it is host metadata, never part of the emitted core shape. The def obtains its bundle URL from the shared deterministic mapping (`@jxsuite/schema/asset-paths` `sidecarAssetPath`), so extension and compiler agree on the path without coordination at lower time.

### 8.4 `emit`

> **Status: Implemented.**

`emit` lets a section-owner class contribute derived build artifacts — search indexes, feeds, export manifests — to the compiled site:

```
emit(sectionValue, { projectConfig, root, env, sections, routes, buildTime })
  → { path: string, content: string | Uint8Array }[]
```

- **`buildTime`** is the build's timestamp as RFC 3339 in UTC at second precision, for a derived file with no date of its own to report (an empty feed's `<updated>`). It is `SOURCE_DATE_EPOCH` when that is set, so a reproducible build writes the same bytes, and the clock otherwise; the host resolves it once, so every emitter in a build agrees. A `SOURCE_DATE_EPOCH` that is not a non-negative integer number of seconds is a reported build error. A date the content carries is never replaced by it.
- **Timing** is `["compiler"]`; the site build invokes it after routes, components, and the worker are generated, before redirects and the `public/` copy.
- **Gating**: when the class owns a project section (`project.key`), `emit` runs only if the project declares a non-empty value for that key. A value is empty when the key is absent, when it is `null`, or when it is an object or array with no entries; any other value is declared. The same test decides every other contribution a section owner makes: its `assets` mounts (§8.5), its `head` entries (§8.6), its server mount in the site worker, the dev server and the desktop server (§11), and its `deploySchema` steps in a schema push (§11.1). An empty section therefore switches nothing on, and a section whose every key is optional, such as the auth extension's, is turned on by declaring at least one of them. Section loading is deliberately not gated this way: `projectData` runs whenever the key is present, so `_project[<key>]` holds the normalized value of any section the author wrote, and a mount's section manifest carries every present key. Classes without a `project` block always run.
- **The host writes the files.** `path` is outDir-relative (a leading `/` is tolerated); the host creates directories, guards against path traversal (a path escaping the build output is a build error), and counts the files in the build summary. Extensions return data and never touch the filesystem, keeping `emit` pure and testable.
- **Errors** from one emitter are collected like route errors — they fail the build report without aborting other emitters. Files earlier in a returned batch are already written when a later path is rejected.
- **Ordering**: the `public/` copy runs after `emit`, so a same-named file in `public/` shadows an emitted file — the same semantics as `sitemap.xml`.
- **Context**: `sections` holds the loaded project sections (e.g. the parser's content collections keyed by collection name), `routes` the expanded route table. Emitters derive their output from this loaded data rather than re-reading source files.
- **An emitted artifact is downloaded and parsed by a visitor**, so an emitter owes it the same care as any other output — and above all must not emit the same content twice. `@jxsuite/search` did: it wrote one document per page carrying the full page text **and** one per heading section carrying its own slice of that same text. On jxsuite.com that was 922,007 characters of page text against 899,502 of section text, of which only ~22,505 (2.4%) was preamble no section already covered — an index twice the size it needed to be, and twice the tokenising cost on every visitor's main thread.

  With sections on, the page document now carries only the text **before** the first section-starting heading; the sections partition the rest. An entry that yielded no sections keeps its full text, because nothing else would index it. No word leaves the index, and a body-text match now surfaces the section that contains it rather than competing with it.

- **An entry may opt out of an emitted artifact, and the opt-out is per entry.** The index is otherwise a pure function of the collection, and a corpus has pages worth publishing that are not worth finding: a generated reference page — a spec changelog, a standards table — is a projection of data that lives elsewhere, regenerated on every release, so it grows on its own and pays into the index (6.4% of jxsuite.com's, for the changelog alone) without a reader ever searching for it. `@jxsuite/search` reads `search: false` from an entry's frontmatter and emits nothing for that entry — the page document and every section document alike, because a page that should not be found by its title should not be found by its headings either. The key removes the entry from the INDEX and nothing else: the page still builds, still routes, and still sits in whatever navigation the site derives from the same collection.

  Only the boolean `false` opts out. A `"false"`, a `0` or a `"no"` reads like an opt-out to whoever wrote it and like nothing to a strict reader, and honouring the looser reading would make the index depend on YAML's coercion rules; so a non-boolean value is **indexed** — the safe failure, since a page that is present can be found and a page that is absent cannot say why — and reported once per entry rather than once per document it yields. `search: true` and an absent key are the same thing.

- **An emitted index is one artifact, and a reader searches part of it with a scope, not a second file.** A site that holds many parts (several projects' documentation behind one domain, each under its own prefix) wants a reader in one part to find that part's pages. Splitting the index per part at build time duplicates every document into two files and makes each part's pages search a different URL than the rest of the site, so a host that wanted it had to rewrite the build output after `emit` ran. Instead the `@jxsuite/search` client takes a `scope` with each query: a URL a result's URL must be within, by the Web App Manifest's _within scope_ test (same origin, and the result's path starts with the scope's path; query and fragment ignored). The test runs before the result limit is applied, so a scoped search fills its rows from the scope rather than keeping whichever of the top rows fell inside it. A relative scope resolves against the document's base URL, an empty one searches everything, and one that is not a URL holds nothing. The `Search` def takes `scope` as a literal or a `$ref` into page state; a component on the `$src` conventions sets `state.searchScope`.

### 8.5 `assets`

> **Status: Implemented.**

`assets` publishes a directory the section already reads from at a site URL, so files that live beside a section's sources — an external content collection's co-located images, most of all — resolve for every host:

```
assets(sectionValue, { projectConfig, root, env }) → { urlPrefix: string, dir: string }[]
```

A returned pair is an **asset mount**: `urlPrefix` is a site-absolute URL prefix (a leading slash is added if missing, a trailing one dropped), `dir` the absolute directory it maps onto, and an optional `filter(path)` says whether it serves the file at a path relative to `dir`. A mount with no `filter` serves everything under `dir`; one with it (a collection that declares `exclude`, `where` or `route`) serves nothing the filter refuses, in every host, because `assetUrlFor` gives a refused file no URL and `resolveAssetUrl` resolves a refused URL to nothing. A `filter` is a function, so it exists where the mount was declared and is not carried through a serialized copy. `dir` may sit outside the project root — that is the point: a `content` source of `../../docs` is unreachable by every other path the host knows.

- **Timing** is `["compiler", "server"]`, and the call is a pure function of the section's configuration — no loaded entries, no filesystem walk beyond checking that a source directory exists. Hosts may call it per build, per project-context load, or per request.
- **Gating** matches `emit`: a class owning a project section contributes only when the project declares a non-empty value for that key.
- **Prefix exclusivity**: two mounts may share a `dir`, but a `urlPrefix` claimed for two different directories is a configuration error, reported like a route error. The first declaration wins.
- **URL mapping** is deterministic and hash-free, shared by every host through `@jxsuite/schema/asset-paths` (`assetUrlFor`, `resolveAssetUrl`, `collectAssetUrls`). Reverse mapping decodes a URL exactly once, refuses a still-encoded dot or slash, and refuses `.`/`..` and empty segments, so a mounted URL can never escape its directory.

Hosts consume mounts in three places:

- **The site build** resolves mounted URLs while optimizing images (so a mounted image gets the same `srcset` treatment as one in `public/`), scans its compiled HTML and CSS for mounted URLs, and copies **only the referenced files** into the build output at their URL path. Entry files beside them never reach `dist/`. A referenced URL with no file behind it is reported as a warning, not a build error. The copy runs after `emit` and before the `public/` copy, so `public/` still shadows.
- **The dev and desktop servers** serve mounts ahead of the project root and `public/`, each contained against its own `dir` — so a preview renders the same URLs the built site will.
- **`jx preview`** needs nothing: it serves `dist/`, where the files already are.

Statically referenced assets are the contract. A `src` a page computes at runtime cannot be discovered by the build scan, so those files belong in `public/`.

**A host that cannot execute extension code sees only content-section mounts.** `assets` is a class capability, so a host with no extension runtime — a browser-hosted editor, a Worker session that loads configuration but not implementations — cannot call it and cannot know a third-party section's mounts. Such a host derives the mounts of the built-in `content` section from `project.json` alone, which is deterministic (`/content/<type>`, one per locale directory for a `{locale}` source), and treats every other section as having none. The consequence is bounded and worth stating: media beside an unknown section's sources resolves as authored rather than at a mount URL, so it is broken in that host's preview and correct on the built site. A mount whose `dir` sits outside the project root is unreachable for such a host in any case, because it addresses files by project path.

---

### 8.6 `head`

> **Status: Implemented.**

`head` lets a section-owner class contribute `<head>` entries to every compiled page:

```
head(sectionValue, { projectConfig, root, env }) → JxHeadEntry[]
```

- **Timing** is `["compiler"]`, and it runs **once, before the first page is built** — not per page.
- **Gating** is the same as `emit` and `assets`: a class owning a project section contributes only when the project declares a non-empty value for its key (§8.4 defines empty).
- **Placement.** Contributions sit below the project's own `$head`, so the ordinary dedup rule (§8.3 of `site-architecture.md`) lets an author override one by writing the same entry themselves.
- **Failure** is a warning naming the class, not a build error. A missing discovery link is not worth failing a build over.

**Why this is not `emit`.** The two answer different questions at different times. `emit` derives _files_ from loaded content and runs after the last page has been written; `head` derives _entries_ from **configuration** and must run before the first one. A feed needs both — the document from `emit`, the `<link rel="alternate">` from here — and a capability that ran at `emit`'s point could not reach any page's `<head>`, because they were all written already.

It is deliberately narrow: the context carries `projectConfig`, `root` and `env` and **not** the loaded sections, because a contribution that depends on content is a contribution that cannot run early enough to be used.

### 8.7 `stores`

> **Status: Implemented.** `loadAssetStores` (`packages/compiler/src/site/asset-stores.ts`) gathers every store a project declares. What a host does with one is storage.md's, whose §7 and §9 say which hosts do.

`stores` lets a section-owner class give hosts the external stores a project declares, as `AssetStore` objects (storage.md §5):

```
stores(sectionValue, { projectConfig, root, env, connectors }) → AssetStore[]
```

- **Timing** is `["compiler", "server"]`.
- **Gating** is the same as `emit`, `assets` and `head` (§8.4).
- **`connectors`** holds the enabled classes whose `connector.kind` is `"storage"` (§12), keyed by `provider`. The host imports no other connector for it.
- **Nothing is contacted.** Opening a store reads its definition only, so an unreachable service is found by the first host that reads from it.
- **Failure** is reported with the class's name, and the class contributes no store. Two classes that answer one store name are a conflict, and the first keeps it.

## 9. The `project` block

> **Status: Implemented.**

A class owns a project.json section iff it has a top-level `project` object:

```kdl
project {
    key content
    title "Content Types"
    description "File-based content collections"
    referenceable #true
}
```

| Key             | Type      | Default | Meaning                                                                                                                                                                              |
| --------------- | --------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `key`           | `string`  | —       | The project.json top-level property this class owns (single word by convention).                                                                                                     |
| `title`         | `string`  | —       | Studio label.                                                                                                                                                                        |
| `description`   | `string`  | —       | Human-readable summary of the section. Carried to Studio on each contribution's `project` block; no host draws it.                                                                   |
| `referenceable` | `boolean` | `false` | Opts the section's named entries into the relationships vocabulary ([relationships.md](./relationships.md)): a relationship pointer may target the section only when this is `true`. |

**`referenceable` is enforced where the project is composed.** A relationship pointer `#/<key>/<name>` ([relationships.md](./relationships.md) §1) may target a section only when its owning class declares `referenceable: true`; an absent or non-boolean value is `false`. The registry reports those sections (`referenceableSections()`), and the generated entry document (§5.2) constrains the `$ref` of every field schema to a pointer into exactly their keys, so `jx validate` and every editor bound to the entry document report a pointer into any other section, including one whose extension the project does not enable. Hosts that read a pointer at load or request time (the parser's content references, the connector's columns) parse its shape and do not check the section again. The flag reaches Studio unchanged on each contribution's `project` block.

The section's **value schema is not duplicated here** — it lives in the package's project fragment (`manifest.schemas.project`, §5.1). Hosts needing the entry shape (studio settings forms, reference pickers) read `properties[<key>]` from the fragment via the registry.

Behavior attaches through capabilities on the same class: `projectData` loads the section into `_project[<key>]`; `resolvePaths` expands `$paths` values carrying its discriminator.

### 9.1 `$studio.settings`

> **Status: Partial.** `label`, `intro`, `order`, `group`, both layouts, `entry.ui`, `entry.noun`, `entry.newEntry`, the `schema-builder` and `secret` controls and `#/$context/` enum pointers ship (`packages/studio/src/settings/extension-sections.ts`, `packages/studio/src/settings/contributed-section.ts`, `packages/studio/src/ui/form-controls.ts`). `icon` is carried but not drawn (`section-registry.ts` reserves it), no `renderer` escape hatch exists, and the built-in controls differ from the list: `"binding"` was replaced by the value-source ladder and a `"reference"` control ships unlisted.

The `project` class's `$studio` block may declare a settings section, rendered generically by the studio:

```json
"$studio": {
  "settings": {
    "icon": "grid-four",
    "label": "Content Types",
    "group": "integrations",
    "order": 50,
    "layout": "map",
    "entry": {
      "ui": { "schema": { "control": "schema-builder" } },
      "newEntry": { "source": "./content/${key}/", "schema": { "type": "object", "properties": {}, "required": [] } }
    }
  }
}
```

| Key              | Meaning                                                                                                                                                                                                                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `icon`           | Section icon in the settings nav — a glyph NAME from the Jx UI kit's icon set (`@jxsuite/ui/icons`), never an element tag. A name the kit does not ship draws nothing.                                                                                                                              |
| `label`          | Section label (defaults to `project.title`).                                                                                                                                                                                                                                                        |
| `group`          | The settings nav group the section is listed under: `general`, `integrations` (default) or `advanced` (the studio's Advanced group, marked for developers). An unrecognised value is read as the default.                                                                                           |
| `intro`          | One sentence the settings body opens with while this section shows, in place of its group's own (Integrations: "Turn on what your site needs…"). For a section that is not something to switch on, such as Content Types, a list of the project's collections. Absent, the group's sentence stands. |
| `order`          | Sort position within its group.                                                                                                                                                                                                                                                                     |
| `layout`         | `"map"` — master-detail for `type: object` + `additionalProperties` sections: key list left (add/rename/delete, slugified), entry form right. `"form"` (default) — one form over the whole section value.                                                                                           |
| `entry.ui`       | Per-field overrides for the entry form: `{ "<field>": { "control": "<name>", "label": "<words>", "enumLabels": { "<value>": "<words>" } } }`. `label` titles the field, and `enumLabels` words its choices, where a key or a value is not what an author would call it.                             |
| `entry.noun`     | What one entry of a `map` section is called, singular and lowercase (`"content type"`, `"table"`). The key column offers **New ⟨noun⟩** and the empty editor says **Select a ⟨noun⟩ or create one**; defaults to `entry`, a word that names a collection's item everywhere else in Studio.          |
| `entry.newEntry` | Template for freshly created entries, with `${key}` substitution.                                                                                                                                                                                                                                   |
| `renderer`       | Escape hatch: names a studio-registered custom section renderer. First-party extensions use the generic path.                                                                                                                                                                                       |

**Provider keys.** When connector classes name the section (`connector.section`, §12), the extensions payload lists them with the contribution as `providers`, whatever extension each is from: its `provider` id, its `entrySchema`, whether it has the `testConnection` capability, and the `label` and `entry.ui` of its own `$studio.settings`. An entry's form offers those providers as the choices of `provider`, draws the named one's keys beside the section's, and drops the keys of the one it replaces. A key both describe is drawn as the provider has it, and a key of the section's that the provider's `entrySchema` sets to `false` is not drawn, and is dropped from an entry that comes to name that provider. A new entry starts on the first. The section gains the Test Connection action when any of them can be tested and the host serves the route.

Built-in controls: `"schema-builder"` (visual JSON-Schema field editor), `"secret"` (value committed via the platform's secret store, **never** project.json), `"binding"` (signal/route-param binding), plus implicit defaults per type/enum/format. Enum choices may be dynamic via `{ "$ref": "#/$context/<pointer>" }` — a JSON-pointer walk over the project config (with `{@param}` segment substitution and the `$formats` virtual root), e.g. `#/$context/connections`, `#/$context/auth/roles`.

### 9.2 The extension catalogue

§3 says a project opts in with one line, and that line is only half the truth: the package must also be a dependency, or the registry cannot resolve it. Nothing in the model connects the two, so a host that lets a person type a package name into `extensions` produces a project that fails to build.

The **catalogue** is what a host offers instead: the extensions it can run, whether or not this project enables them, each annotated with what the project would still have to do.

| Key           | Type                         | Meaning                                                                   |
| ------------- | ---------------------------- | ------------------------------------------------------------------------- |
| `name`        | `string`                     | Package name; the `extensions` entry and the install argument.            |
| `title`       | `string`                     | Manifest `title`.                                                         |
| `description` | `string`                     | Manifest `description`.                                                   |
| `sections`    | `{ key, title? }[]`          | The sections enabling it makes legal, from its classes' `project` blocks. |
| `formats`     | `string[]`                   | File extensions its format classes claim.                                 |
| `requires`    | `string[]`                   | Other catalogue members it depends on.                                    |
| `installed`   | `boolean`                    | The project resolves it.                                                  |
| `source`      | `"first-party" \| "project"` | The shipped catalogue, or a package found in the project's dependencies.  |
| `docs`        | `string`                     | Documentation link, for a first-party entry.                              |
| `problem`     | `string`                     | Why it cannot be enabled as it stands.                                    |

Every entry enables under its `name`. A bare `extensions` entry must equal its manifest's `name`, so a linked or path-installed package enables under its package name too; the one entry that differs, a relative path (§3), is the project's own code rather than something a host offers.

Three rules make it correct rather than merely convenient.

**It is a host capability, not a constant.** Not every host can run every extension: a Worker ships a fixed set of packages (§5.5), and one it does not bundle is dropped from the registry before composition. A host that served a shipped list would offer an action it would then refuse, so a host answers for itself and one that cannot answer offers nothing.

**`installed` answers for the build that will load the package.** A host that builds the project where it runs answers by resolving `<name>/jx-extension.json` from the project the way §3 says every host resolves it, because whether the project resolves a package is a fact about its install, not about its manifest. A host whose project is built somewhere else cannot see that build's resolution, so it reports the project's `package.json` declaration, which is what that build installs from. The cloud session is such a host: its Worker resolves no modules and the deployed site is built from the repository. Enabling an entry that is not installed is therefore always install-then-enable, first-party or not. There is no "ships with this host" state: a host that answered for an extension the project lacks would offer a project that edits on one machine and fails to build on the next (§3).

**Discovery follows the exports map, and `"jx"` is a hint.** A package is an extension to a host exactly when `<name>/jx-extension.json` resolves, because that is the only path §4 gives. A package declaring `"jx"` whose `exports` omit that subpath will fail to enable, so it is reported with a `problem` naming the missing entry rather than silently dropped: the difference between an omission and a message the reader can act on.

**No version rides the catalogue.** It names packages, and the version is resolved when one is installed. A range recorded here would be read long after it was written, and can name a version that was never published.

---

## 10. Studio format hints

> **Status: Implemented.**

Unchanged from v1: format classes describe their studio control surface declaratively in `$studio` — `icon`, `modes`, `documentMode`, `newFileTemplate`, and the `elements` allowlist/nesting constraints gating structural editing. The studio interprets this data generically; it never hard-codes per-format element sets.

**`icon` names a glyph, and every file row draws it.** The value is a glyph name from the Jx UI kit's icon set (`@jxsuite/ui/icons`), the key space §9.1's settings `icon` uses, never an element tag. The studio's file tree and its palette's file rows draw it for a file whose extension the class claims; where two classes claim the extension, the first in registry order whose name the kit ships is drawn. A name the kit does not ship is treated as undeclared: the row keeps the glyph the studio draws for a file with no hint, and the studio warns once per name. The registry build does not check the name, since the registry is host-agnostic and the kit is the studio's; first-party classes are held to the kit's manifest by the studio's icon check (`packages/studio/scripts/check-icons.ts`).

Additional generic hint: `$studio.stateDefaults` — an object merged into state defs the studio creates for this prototype (e.g. `{ "timing": "client" }` for browser-only classes).

**A state class may name one action on its entries, `$studio.stateAction`:** `{ "label", "post", "icon"? }`. The Data panel draws it as a button on each entry of the class in a saved document, and pressing it posts `{ "entry": "<document path>#/state/<name>", "test": true }` to the mount path `post` (which starts `/_jx/`) on the dev server, where the class's mount answers for the saved entry. The panel says what came of it in one line: the answer's `error` when its status is an error, else its `message`, else "Done". Only a backend that serves the project's mounts runs it (the dev server's platform), and elsewhere the button is not drawn. `@jxsuite/email`'s "Send test" is one (§13.3).

**A state class whose entries are event handlers says so, `$studio.handler`:** `{ "event", "label" }`, for a class that lowers its entries to a Function (§8.3). The Logic tab offers an entry of such a class wherever a handler is bound by name, and under a binding to one it draws the entry's settings form, the one the Data panel draws, so the entry is edited where it is bound. `label` is a quick action on the selected element, offered on a `form` when `event` is `submit` and on any element otherwise: it adds an entry of the class seeded with its `stateDefaults`, fills an empty `fields` object from the form's named controls (`input`, `select`, `textarea`, with `required`, an email input's `format: "email"` and `maxlength` as rules), and binds it to `on<event>` on every selected element, in one undo step.

---

## 11. The `server` block

> **Status: Implemented.**

A class contributes routes to the deployed-site worker (and the dev server) iff it has a top-level `server` object plus a `mount` capability, and, when it owns a project section, the project declares a non-empty value for it (§8.4). A mount that names `stateClasses` is also active when a document declares an entry of one of them (§11.2):

```kdl
server basePath="/_jx/data" order=20 module="@jxsuite/connector/worker"
```

| Key            | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `basePath`     | The route subtree this mount owns. Must be under `/_jx/`. Conflicts are a registry error.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `order`        | Mount order (ascending). Earlier mounts run first and may populate the shared context.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `stateClasses` | The classes whose state entries this mount serves, by title (§11.2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `module`       | Import specifier the generated worker imports the mount class from, by its `title` (`import { Data } from "@jxsuite/connector/worker"`). It resolves from the project root, as the project's own imports do: a package export for a published extension, a project-relative path for a local one (§3). A class that carries its own module (spec.md §22.7) may leave it out: the worker then imports that module by its `jx-script:` specifier, bundled from the class file. A deployable build requires one or the other and has no further fallback, because the worker's imports are the package's to declare. The site build, which `jx build` runs and `jx dev` runs before it serves, fails before it writes any output when a mount it activates has neither. The dev server's mount runtime does not read it: it invokes `mount` through `$implementation`, as it invokes every capability (§6.1). |

Contract:

- `mount(options, ctx)` is static, `timing: ["server"]`. It returns a **fetch-style handler** `(request: Request, env: Record<string, unknown>) => Promise<Response>`. Mount providers need no HTTP framework; the generated worker wraps handlers (`app.all('<basePath>/*', c => handler(c.req.raw, c.env))`), and the dev server dispatches to them directly.
- `options` is JSON inlined at generation time plus host-provided values: the section manifest, resolved class constructors, and `references`, the entries of every file-based section the mount's own section points into ([relationships.md](./relationships.md) §2), a snapshot in the generated worker and a function over the loaded project context in the dev server. What is inlined is identifiers and `projectData` output only, never a secret value (§13).
- `ctx` is one shared mutable `JxServerContext` object created per worker isolate and passed to every mount in `order`. Mounts communicate through it. The auth extension (order 10) sets `ctx.auth`; the connector data mount (order 20) consumes it:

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

- **Actions**: a mount that serves state entries may publish an action under an entry's key (`<document path>#/state/<name>`) in `ctx.actions`, and another mount runs it with arguments of its own, at request time, so one extension acts through another without depending on it (`publishAction` and `serverActions` in `@jxsuite/schema/server-actions`). An action resolves once done and throws what stopped it. The email mount publishes every `SendEmail`, and the host publishes, before any mount, every `timing: "server"` function and server `Request` under the key of each entry that declares it (the site worker from the build's server entries, compiler.md §6.3; the dev server from the project's documents, server.md §2), run as its route runs it. A commerce connection's hooks run them (§13.3).
- **Fail-closed rule**: a mount that gates writes on authorization must deny everything except explicitly-public rules when `ctx.auth` is absent.

The connector's data mount serves the canonical wire contract:

```
GET    /_jx/data/:table        ?filter=<json>&sort=<json>&limit=&offset=&include=
GET    /_jx/data/:table/:id
POST   /_jx/data/:table
PATCH  /_jx/data/:table/:id
DELETE /_jx/data/:table/:id
```

### 11.1 Section-owner `deploySchema` (push contributions)

> **Status: Implemented.** `jx db push` and the studio push both run every section owner's `deploySchema` after the connector plan, through one loop (`pushSectionOwners`, `packages/compiler/src/site/section-push.ts`; `dbPush`, `packages/compiler/src/site/db-push.ts`; `pushDataSchema`, `packages/server/src/data-api.ts`).

A **non-connector** `project` class may also declare a `deploySchema` capability, letting its section contribute steps to the schema push (`jx db push`, the studio push button). The signature differs from the connector variant — there is no single connection def to hand over:

```
deploySchema(sectionValue, projectConfig, { env, dryRun?, connection?, connectors? })
  → { steps, applied, warnings, connection }
```

`steps` are ready push-plan entries (`{ kind, table?, summary, sql?, connection? }`); hosts append them **after** the connector plan and default each step's `kind` to the contributing section key — the auth extension's Better Auth system-table migration lands as `kind: "auth"` steps this way. `connectors` maps each provider id to the class the push reaches. A dev host (the dev server, and the desktop app behind the studio push button) hands the `local:` stand-ins its mounts receive (§12), so a studio push lands in the stand-in databases; `jx db push` hands each provider's own class, as the generated worker does, so a section's steps land on the connection as declared, the database the connector plan has just written. When a push is filtered to a `connection` the section does not live on, the capability returns empty steps without opening its database. A section owner that throws does not stop the push: the host reports its error beside the plan. Hosts stay extension-agnostic: registry dispatch only, no extension imports, no hardcoded section names.

### 11.2 State entries reaching a mount

> **Status: Implemented.** `collectStateClassEntries` (`packages/compiler/src/site/state-class-entries.ts`) collects for the site build and the dev server's mount runtime (`packages/server/src/jx-mounts.ts`) alike.

A `server` block may name `stateClasses`, the titles of the classes whose state entries it serves. The build collects every state entry whose `$prototype` is one of them, from the project file's `state` and from every `.json` or `.jxn` document under `pages/`, `layouts/` and `components/`, at any depth of the document's tree. It hands each mount the entries of its own classes as `options.entries`, keyed `<document path>#/state/<name>` (`project.json#/state/mail`, `pages/contact.json#/state/sendLead`), each as its document writes it. Documents are read as written, before layout merging, so a key names the file that declares the entry. When one document declares a name twice, the shallower entry is kept.

An entry carries configuration and env-var names, never a value (§13). The generated worker inlines it as JSON, as it inlines a section. An entry counts as a section entry does in two more ways: a `provider` it names marks that connector class for the worker to import (§12), and a relationship pointer in it (`"products": { "$ref": "#/content/products" }`) makes the pointed-at entries part of the mount's `references`, inlined by the build and read from the loaded project in the dev server, so a payment connection can price from content.

A mount that names `stateClasses` is active when it has at least one entry, or when it owns a project section with a non-empty value. One that names none and owns no section stays always active. The dev server collects the same set, and collects again when a document under those directories changes, so a mount appears as soon as a page declares its first entry. This is how a connection declared as state (an email connection, a payment provider) reaches the server code that uses it.

---

## 12. The `connector` block

> **Status: Implemented.**

A class provides connections iff it has a top-level `connector` object: a database's, with the connector capabilities (§8), a payment provider's, with the commerce provider methods (§13.3), or an external store's (storage.md §2):

```kdl
connector {
    provider d1
    kind sqlite
    local sqlite
    module "@jxsuite/connector/d1"
    section connections
    entrySchema type=object
}
```

| Key           | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `provider`    | Identifier for the backing service (`d1`, `supabase`, `sqlite`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `kind`        | What the provider is: a SQL dialect family, `"sqlite"` \| `"postgres"`, consumed by dependents needing a dialect type (e.g. auth); or `"commerce"` for a payment provider the commerce mount drives (§13.3); or `"storage"` for an external store's provider (§8.7).                                                                                                                                                                                                                                                                                   |
| `section`     | The project section whose entries name this provider in their `provider` key (`"storage"`). Read with `entrySchema`.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `entrySchema` | A JSON Schema object for the provider's own keys in such an entry. The composed project schema (§5) applies it to the entries of `section` that name this `provider`, and refuses a key that neither it nor the section declares.                                                                                                                                                                                                                                                                                                                      |
| `local`       | The provider whose class stands in for this one in the dev and desktop servers. Their data mount, studio data routes and studio schema push resolve this connector to the registered class whose `provider` equals `local`, or to its own class when none is registered. `"sqlite"` stands it in with a local SQLite file (`.jx/data/<connection>.sqlite`, auto-synced on first use). The generated site worker always imports the connector's own `module`.                                                                                           |
| `module`      | Bare import specifier for the provider's implementation. The generated site worker imports the provider class from it statically (`import { D1 } from "@jxsuite/connector/d1"`) and hands it to mounts via `options.connectors`; required for a deployable build when any section entry, or any state entry a mount serves (§11.2), names this `provider` (Workers cannot import filesystem paths), unless the class carries its own module (spec.md §22.7), which the worker then imports by its `jx-script:` specifier, bundled from the class file. |

A connector names no serving module. The `data` section's owner, `Data.class.jxn`, is the one data mount (§11: `/_jx/data`, order 20). Hosts hand it the provider classes in `options.connectors`, keyed by `provider`, and it opens each connection through that class's `dialect` capability (§8). A provider therefore joins the data mount by declaring this block and the connector capabilities. A database provider also names `section: "connections"` with an `entrySchema` (`{ "type": "object" }` when it adds no keys): once one provider names that section, the composed project schema accepts only the providers that do. A `"storage"` provider is never imported by the generated worker and needs no `module`: the build and the authoring hosts open stores (§8.7), and no mount does. The block is open: a key a provider adds for its own use validates, and no host reads it.

---

## 13. Security and secrets

- **Secrets never enter `project.json`.** Committed config carries identifiers and env-var _names_ only (`urlEnv: "SUPABASE_DB_URL"`, `secretEnv: "BETTER_AUTH_SECRET"`).
- Local development: values live in `<project>/.dev.vars` (git-ignored; wrangler convention). The dev server merges it over `process.env` when constructing mount environments.
- Production: Studio's Environment section pushes a secret to the deployed Worker or Pages project (§13.2), or `wrangler secret put <NAME>` sets it by hand.
- Studio secret entry goes through the platform's secrets surface (`/__studio/secrets` — list returns **names only**, never values); the `"secret"` form control writes there, never to project.json.
- Dev-server studio data routes (`/__studio/data/*`) are the owner console: they intentionally bypass table permission rules and are protected by the dev server's loopback/token boundary. Cloud backends must gate them on collaboration permission.
- **Mounts sit behind the worker's request gate** (compiler.md §6.4): a cross-site or same-site request that is not a navigation never reaches `handle()`, and every response gains `nosniff`, `Cross-Origin-Resource-Policy: same-origin` and a default `Cache-Control: no-store`. A mount that reads a request body must not act on one that is not declared JSON, because a navigation (a form post from any site) passes the gate. The data mount answers `400` "Body must be JSON" to an insert or update whose `Content-Type` is not `application/json` or a `+json` type, in the dev server as in the worker.
- **A `500` does not carry its cause.** A mount that catches a failure writes it to the log with `console.error` and answers a fixed sentence: the data mount `"Connection error"` when a connection cannot be opened and `"Server error"` when a statement fails, the auth mount `"Authentication is unavailable"`. A driver's message quotes the statement, the table and the constraint, and a configuration error names the env var that is missing, so the cause is the owner's to read and not a visitor's. A `400` still says what was wrong with the request, because that is the caller's own input.
- **Signing out clears the browser's caches for the origin.** The auth mount adds `Clear-Site-Data: "cache"` to a successful `POST …/sign-out`. Expiring the cookie ends the session and leaves the pages seen while signed in in the HTTP cache and the back/forward cache, which restores a page without asking the server. `"storage"` is not sent: it would delete the site's own `localStorage` and unregister its service worker.
- **An email address is not verified at sign-up.** `methods.emailPassword` creates the account and the session in one step, and the auth extension sends no mail, so the address on a user row is what the person typed. A permission rule or a role must not treat it as proof of who they are; a social provider's account is the verified path.

### 13.1 Auth session cookies

> **Status: Implemented.**

The `auth` section's Better Auth options are not left at the library's defaults, because two of those defaults are wrong for the platform Jx deploys to:

- **Cookies default to secure, and step down only for an origin positively known to be plain HTTP.** Better Auth derives `useSecureCookies` from the base URL, falling back to `NODE_ENV === "production"` — which is unset on Cloudflare Workers, so the library's own default produced non-`Secure`, unprefixed session cookies in exactly the place it matters. The one host that genuinely serves auth over plain HTTP is the local dev server, and it pins `BETTER_AUTH_URL` to its own origin so the answer is read rather than guessed.
- **Rate limiting is on everywhere.** The library gates its own default on the same `NODE_ENV`, so the limit was off in production and off in development — a limit nobody ever finds out is broken. Storage is the in-memory default, which on a serverless runtime is per-isolate: a speed bump for credential stuffing, not a wall.

A secure deployment names its cookies **`__Host-`**, not `__Secure-` ([RFC 6265bis](https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis) §4.1.3.2). `__Secure-` only promises the cookie was set with `Secure`; a page on a sibling origin can still overwrite it by setting a `Domain`. `__Host-` forbids `Domain` and pins `Path=/`, which Better Auth's defaults already satisfy — so the stronger prefix costs nothing.

**`Partitioned` is not set, and must not default on.** CHIPS is for cookies in a _third-party_ context; Jx auth cookies are first-party to the site that serves them. Setting it would force `SameSite=None; Secure` and partition the session per top-level site, signing a visitor out whenever the embedding page changed.

Session lifetime (7 days, extended on activity after a day) is stated in the options rather than inherited, so it shows up in a diff when it changes. A session lifetime that lives only in a dependency's default is one nobody chose.

### 13.2 Environment and remote secrets

> **Status: Implemented.**

**What a project needs is declared, not discovered.** The project file's `env` key names each variable its own server code reads, keyed by a name a shell accepts (`^[A-Za-z_][A-Za-z0-9_]*$`): `{ "description"?, "secret"?, "value"? }`. A secret has a name there and never a value, and the schema refuses one that carries a `value`. An active section owner (§9, not a connector) adds to the list through the static `env` role, `(sectionValue, { projectConfig, root }) → { name, secret?, description? }[]`: the auth extension names its signing secret and each social provider's credentials this way. A mount naming `stateClasses` (§11.2) that has entries is asked the same way about them, the entries keyed as `options.entries` keys them, so an email connection declared on a page names its API token. A name either source calls secret is a secret, and a value the project gave it is dropped.

**`jx build` writes the non-secret values and the bindings into `wrangler.jsonc`.** With a Cloudflare adapter and a `wrangler.jsonc` present, the build merges every non-secret `value` into `vars` and the `bindings` fragment of every active section owner and of every `stateClasses` mount with entries into the matching keys (`send_email`, `d1_databases`, …), keyed by `binding` or `name` so a fragment replaces its own entry and never another's. Only the top-level keys that change are rewritten, so the file's comments, its other keys and a var the author added by hand survive, and a build that changes nothing writes nothing. A connector's `bindings` is still `jx db push`'s to write, because it describes a database that push provisions. The dev server reads the same values: `process.env`, then the project's non-secret values, then `.dev.vars`, so an author can override one locally.

**Studio sets a secret on the deployed Worker or Pages project without wrangler.** `GET /__studio/environment` answers every variable, who needs it and the project's value for a non-secret one. `GET`/`PUT /__studio/cf/secrets` list and set the deployment's secrets through the Cloudflare REST API (`/accounts/{id}/workers/scripts/{name}/secrets` for a Worker named by `wrangler.jsonc`, the production `env_vars` of the Pages project `build.deploy` names), with Studio's stored API token and account sent per request in `X-CF-Token` and `X-CF-Account` and kept nowhere on the server. A value goes one way: every answer is names, and a name that is not one a secret may have is refused before anything is sent. Publish › Hosting's Environment section draws the list with whether this machine and the deployment each have each variable, and a secret the deployment is missing is a publish check that is not done (studio.md §22.8).

### 13.3 A mount that sends mail or takes payment on a visitor's request

> **Status: Implemented.** `@jxsuite/email` sends mail under these rules (`extensions/email/src/SendEmail.class.jxn`, `extensions/email/src/Email.class.jxn`), and `@jxsuite/commerce` takes payment through `@jxsuite/commerce-stripe`, `@jxsuite/commerce-square`, `@jxsuite/commerce-paypal` and `@jxsuite/commerce-authorizenet` (`extensions/commerce/src/Commerce.class.jxn` and each provider's class file). A verified payment runs the connection's hooks through the actions the hosts and other mounts publish (§11), so it can send a `SendEmail` confirmation or run a server function.

A mount that acts on a visitor's request with the project's credentials (sending an email, opening a checkout) treats the request as arguments, never as instructions:

- **What is sent is fixed at build.** The message (sender, recipients, subject, body) or the line items come from a state entry the mount received through `stateClasses` (§11.2). The request names that entry by its key and supplies only the arguments the entry declares; an undeclared argument is ignored.
- **A value from the request is escaped where it lands.** An argument placed in an HTML body is HTML-escaped, and one placed in a header must hold no line break.
- **A recipient taken from the request needs a guard.** An entry whose recipient reads an argument (a confirmation to the address a visitor typed) must declare a guard, a Turnstile check or a honeypot field, and the mount limits how often one isolate sends to it. Without a guard the build fails, so the endpoint cannot become an open relay. An entry marked `serverOnly` is the exception: no request sends it, only another mount's action, so its arguments come from the server and it needs no guard.
- **The browser never sends an amount.** A price comes from a content entry the mount resolves itself, or from a provider catalog id the entry names. A quantity the request asks for outside the entry's bounds is refused, and one the entry writes is capped at them.

**The email mount.** `@jxsuite/email` mounts `/_jx/email` (order 30) with `stateClasses: ["EmailConnection", "SendEmail"]`. An `EmailConnection` names how the site sends: the Workers `send_email` binding (`transport: "binding"`, the binding's name in `binding`, default `EMAIL`), which its `bindings` role asks wrangler for, or the Email Sending REST API (`transport: "api"`), with the account id and API token read from the variables `accountIdEnv` and `apiTokenEnv` name, which its `env` role lists. A `SendEmail` names its connection (`{ "$ref": "#/state/<name>" }`), its recipients, `subject`, `text` and/or `html`, the `fields` a request may send and their rules (`required`, `maxLength`, `format: "email"`), and its `guard`; `serverOnly: true` marks one that only another mount sends, such as a payment's confirmation, which the send route refuses (`404`) and `lower` compiles to `null`, and which a test send still sends. The mount publishes every `SendEmail` as an action under its key (§11): the caller's arguments are checked by the message's rules, no guard is asked and no rate limit counted, and with no credentials the dev server writes it to the outbox. Its templates read `${args.<field>}` and nothing else, and `lower` refuses an entry whose template reads anything else or an undeclared field. A reply-to read from a field is not a recipient and needs no guard.

`POST /_jx/email/send` takes `{ "entry": "<key>", "args": { … } }` as JSON. The mount looks the key up among its entries, and a key naming a page whose entry is inherited from the project file resolves to the project file's entry of that name; the connection is resolved the same way from the document that holds the message. It answers `200` when the message is sent, and also, sending nothing, when the honeypot field is filled; `202` with the path written when, in the dev server, the connection has no binding or credentials there, and the message is written to `.jx/outbox/` as an RFC 5322 file instead; `400` for a request that breaks a field's rule or puts a line break in a header; `403` when Turnstile does not pass; `404` for a key that names no `SendEmail`; `429` past three sends to one visitor-chosen address in ten minutes in one isolate; and `500` with a fixed sentence for anything else, the cause going to the log (§13). The lowered handler posts the submitting form's fields, resets the form on success, and dispatches `jx-email-sent` or `jx-email-failed` on it with `{ ok, status, error }`.

**A test send** is `{ "entry": "<key>", "test": true }`, and only the dev server answers one (`400` elsewhere). The mount fills each declared field with a value that passes its rule (an address for `format: "email"`, `Test <field>` cut to `maxLength` otherwise), does not ask the guard, since the request is the site's author's, and answers with a `message` saying what it did: `200` "Sent to …" when the connection has credentials there, `202` "Written to …" when the message went to the outbox. A message whose recipient is read from a field always goes to the outbox, so a test never mails the sample address. Studio's Data panel sends one through `SendEmail`'s `$studio.stateAction` (§10).

**The commerce mount.** `@jxsuite/commerce` mounts `/_jx/commerce` (order 40) with `stateClasses: ["CommerceConnection", "Checkout"]`. A `CommerceConnection` names its `provider`, the `connector.provider` id of a class of `kind: "commerce"` (§12) that a provider extension such as `@jxsuite/commerce-stripe` registers; its `mode` (`test`, the default, or `live`); its `currency` (ISO 4217, default `usd`); the `successUrl` and `cancelUrl` the visitor returns to, each a URL or a path on the site; `products`, a pointer to the content type a product is an entry of, with `priceField` (default `price`, in major units) and `nameField` (default `title`); `credentials`, the variable holding each credential by the role the provider reads it as (Stripe's `secretKey` and `webhookSecret`, for example), all of which its `env` role lists as secrets; and `on`, the state entries to run for `checkout.completed` and for `payment.failed`, each a `{ "$ref": "#/state/<name>" }` or a list of them. A `Checkout` names its connection (`{ "$ref": "#/state/<name>" }`) and its `items`: each line a `product`, an entry's id written out or read from the request as `${args.<field>}`, or a `price` in the provider's catalog, never read from the request; and a `quantity`, a number or `${args.<field>}`, at most `maxQuantity` (default 10). `email` may read the payer's address from a field, and the provider prefills it. `lower` refuses an entry the mount would refuse.

`POST /_jx/commerce/checkout` takes `{ "entry": "<key>", "args": { … } }` as JSON and finds the entry and its connection as the email mount does. It prices each product line from the content entry (a major-unit price in the currency's minor units, a zero-decimal currency's as written), asks the provider's `createCheckout(input, connection, env)` for the checkout, with the return URLs made absolute against the request's origin, the entry's key as `reference`, and `returnUrl`, the mount's own return route for this entry, and answers `200` with how the visitor reaches it: `{ "kind": "redirect", "url" }` or `{ "kind": "form-post", "action", "fields" }`. It answers `400` for a request that breaks the entry's rules, `404` for a key that names no `Checkout`, a connection that is not one, or a product with no entry, `409` for a product whose entry has no price, which the site does not sell now, `415` for a body that is not JSON, `503` naming a credential variable that is not set, `502` when the provider refuses, and `500` with a fixed sentence for anything else. The lowered handler posts the clicked element's `data-*` attributes and its form's fields, then navigates or posts the provider's form; a refusal is dispatched on the element as `jx-checkout-failed`. `GET /_jx/commerce/return?entry=<key>` is where a provider that completes a payment when the visitor comes back sends them: the mount hands its optional `completeCheckout(query, connection, env)` the query, then redirects (`303`) to `successUrl`, or to `cancelUrl` when the provider throws; for a provider with no `completeCheckout` it redirects to `successUrl` at once. `POST /_jx/commerce/webhook/<connection>`, for a connection the project file declares, hands the provider's `verifyWebhook(request, connection, env)` the notification and answers `200` with the normalized event's `type` (`checkout.completed`, `payment.failed` or `other`), or `400` when its signature does not verify. Before answering, it runs the connection's hooks for the event, in order, through the actions published under each entry's key (§11), each handed `{ type, id, orderId, amount, currency, email, products, total }` (what the event carries, `amount` in minor units, `total` in major units as text, and `products` the ids of the content products the payment bought). A hook no mount published, or one that throws, answers `500`, so the provider sends the notification again; an event whose hooks all ran is remembered by its id, among the isolate's last thousand, and its retry runs none of them again. A test checkout (`"test": true`, dev server only) buys one of the first product on a connection in `test` mode, refuses a `live` one, and answers with a `message` naming where the checkout opened; Studio's Data panel opens one through `Checkout`'s `$studio.stateAction`, and the Logic tab's **Checkout…** binds one to a click.

**Stripe.** `@jxsuite/commerce-stripe` opens a Checkout Session (`POST https://api.stripe.com/v1/checkout/sessions`, form-encoded, a product line as `price_data` and a catalog line as `price`, the entry's key in `metadata[jx_entry]`) with the key `credentials.secretKey` names, which must be a test key (`sk_test_`, `rk_test_`) on a `test` connection and a live one on a `live` connection. It verifies a notification's `Stripe-Signature` as HMAC-SHA256 over `<t>.<body>` with the endpoint's signing secret, through WebCrypto's constant-time `verify`, refusing a timestamp more than five minutes from now.

**Square.** `@jxsuite/commerce-square` creates a payment link (`POST /v2/online-checkout/payment-links` on `connect.squareup.com`, or `connect.squareupsandbox.com` for a `test` connection, with a pinned `Square-Version`) for an order at the location `credentials.locationId` names, a product line as a named `base_price_money` and a catalog line as the item variation's `catalog_object_id`, authorized by `credentials.accessToken`. It verifies a notification's `x-square-hmacsha256-signature` as the base64 HMAC-SHA256 of the notification URL followed by the body, under `credentials.signatureKey`; the URL is the one the request arrived at, so the subscription must name the site's public URL. A payment `COMPLETED` is `checkout.completed`, and `FAILED` or `CANCELED` is `payment.failed`.

**PayPal.** `@jxsuite/commerce-paypal` takes an access token by the client credentials grant (`credentials.clientId`, `credentials.clientSecret`), reused within the isolate until a minute before it expires, and creates an Orders v2 order (`intent: "CAPTURE"`) whose one purchase unit carries the lines in major units, their total and the entry's key as `custom_id`, with the mount's `returnUrl` as its `return_url`. The visitor approves it at PayPal's `payer-action` link, and `completeCheckout` captures the order the return query's `token` names, failing unless PayPal answers `COMPLETED`. A line must be a content product, because an order carries no catalog prices. A notification is verified by PayPal itself (`POST /v1/notifications/verify-webhook-signature` with the five transmission headers and the webhook `credentials.webhookId` names); `PAYMENT.CAPTURE.COMPLETED` is `checkout.completed`, and `PAYMENT.CAPTURE.DECLINED` or `DENIED` is `payment.failed`.

**Authorize.Net.** `@jxsuite/commerce-authorizenet` asks for an Accept Hosted token (`getHostedPaymentPageRequest` on `api.authorize.net`, or `apitest.authorize.net` for a `test` connection, authenticated by `credentials.apiLoginId` and `credentials.transactionKey`), its elements in the order the API reads them as XML, the lines as `lineItems` with ids and names cut to 31 characters, each product's whole id as its line's `description`, and at most 30 lines, the order's `description` naming the lines, the return options naming `successUrl` and `cancelUrl`, and the customer and billing address options requiring the payer's email and billing address. It answers a `form-post` of that `token` to `accept.authorize.net/payment/payment` (or `test.authorize.net`). A line must be a content product, and the account charges in its own currency. It verifies a notification's `X-ANET-Signature`, `sha512=` and the hexadecimal HMAC-SHA512 of the body under `credentials.signatureKey` as written; `net.authorize.payment.authcapture.created` is `checkout.completed`, and `net.authorize.payment.fraud.declined` is `payment.failed`. A captured payment's notification names neither the payer nor the products, so the provider reads the transaction back (`getTransactionDetailsRequest`) for the customer's `email` and the lines' descriptions as `products`; a read that fails throws, so the mount answers an error and Authorize.Net sends the notification again.

---

### 13.4 Visitor-connected commerce accounts

> **Status: Pending.** Nothing is built: no commerce class lets a visitor connect their own provider account, and no mount serves orders or subscriptions. This section is the design the implementation follows.

A site's visitor may connect their own account at a commerce provider, so a page can show their past orders, subscriptions and invoices. The visitor signs in to the site first (`@jxsuite/auth`, §13.1), and the commerce mount fails closed without `ctx.auth`: every route below answers `401` to a request with no session.

- **Connecting.** `GET /_jx/commerce/<connection>/connect` starts an OAuth 2.0 authorization code grant at the provider, with PKCE (`S256`) and a `state` bound to the session, and `GET /_jx/commerce/<connection>/callback` exchanges the code. A provider class that supports it adds the roles `oauthStart(connection, env, redirectUri, state, challenge) → URL` and `oauthCallback(query, connection, env, verifier) → AccountTokens`. Stripe (Connect OAuth), Square (its OAuth code flow) and PayPal (Log In with PayPal) are the intended providers; Authorize.Net offers no visitor OAuth, so its provider declares neither role, and a connection naming it refuses `connect`.
- **Keeping tokens.** The tokens are stored per session user and connection, encrypted with AES-GCM under the secret `JX_COMMERCE_KEY` (which the mount's `env` role lists), in a table the commerce extension contributes through a section owner's `deploySchema` (§11.1). A token never reaches the browser, and a refresh token is used, and replaced, server-side.
- **Reading.** `GET /_jx/commerce/<connection>/me/orders`, `/me/subscriptions` and `/me/invoices` answer the visitor's own records through the provider roles `listOrders`, `listSubscriptions` and `listInvoices`, each returning the normalized `Order`, `Subscription` and `Invoice` shapes `@jxsuite/commerce` ships, paged by an opaque cursor. `DELETE /_jx/commerce/<connection>/me` disconnects: it revokes the grant at the provider where the provider allows it, and deletes the stored tokens.
- **On a page.** A `CommerceAccount` state entry (`connection`, and which list it reads) lowers to a `Request` against those routes, so a page binds a visitor's orders the way it binds any fetched value, and a `connect` action navigates to the connect route.

## 14. Worked example: a third-party TOML format

A hypothetical `@acme/jx-toml` package ships:

**`package.json`** (excerpt)

```json
{
  "name": "@acme/jx-toml",
  "type": "module",
  "jx": "./jx-extension.json",
  "files": ["src/", "jx-extension.json"],
  "exports": {
    ".": "./src/toml.ts",
    "./jx-extension.json": "./jx-extension.json",
    "./Toml.class.json": "./src/Toml.class.json"
  }
}
```

**`jx-extension.json`**

```json
{
  "name": "@acme/jx-toml",
  "title": "TOML",
  "classes": { "Toml": "./src/Toml.class.json" }
}
```

**`src/Toml.class.json`**

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Toml",
  "description": "TOML content files as Jx content entries",
  "$prototype": "Class",
  "$implementation": "./toml.js",
  "format": {
    "extensions": [".toml"],
    "mediaType": "application/toml",
    "documentKinds": ["content"]
  },
  "$defs": {
    "parameters": {
      "src": { "identifier": "src", "type": { "type": "string" } }
    },
    "constructor": {
      "role": "constructor",
      "parameters": [{ "$ref": "#/$defs/parameters/src" }],
      "body": ["this.config = config;"]
    },
    "methods": {
      "resolve": {
        "role": "method",
        "scope": "instance",
        "identifier": "resolve",
        "returnType": { "type": "object" }
      },
      "parse": {
        "role": "parse",
        "scope": "static",
        "identifier": "parse",
        "timing": ["compiler", "server", "client"],
        "parameters": [{ "identifier": "source", "type": { "type": "string" } }],
        "returnType": { "type": "object" }
      },
      "discover": {
        "role": "discover",
        "scope": "static",
        "identifier": "discover",
        "timing": ["compiler", "server"],
        "parameters": [
          { "identifier": "source", "type": { "type": "string" } },
          { "identifier": "options", "type": { "type": "object" } }
        ],
        "returnType": { "type": "array", "items": { "type": "string" } }
      },
      "load": {
        "role": "load",
        "scope": "static",
        "identifier": "load",
        "timing": ["compiler", "server"],
        "parameters": [
          { "identifier": "path", "type": { "type": "string" } },
          { "identifier": "options", "type": { "type": "object" } }
        ],
        "returnType": { "type": "array" }
      }
    }
  }
}
```

A project enables it with one line:

```json
{
  "extensions": ["@jxsuite/parser", "@acme/jx-toml"],
  "content": {
    "settings": { "source": "./content/settings/", "format": "Toml" }
  }
}
```

With that entry in place: the content loader discovers and loads `.toml` entries through the class, `ContentCollection`/`ContentEntry` queries work unchanged, pages can declare `{ "$prototype": "Toml", "src": "./x.toml" }` state for runtime access, and the studio lists `.toml` files with the class's `$studio` hints. No host package changes.

---

## 15. Worked example: a guestbook extension

`@acme/jx-guestbook` demonstrates the full surface: a dynamic table, a studio form, a server mount, and an auth gate — using the connector and auth extensions as dependencies.

1. **Manifest + fragment** — the package contributes a `guestbook` section whose fragment schema defines `{ table, moderation }`; the section class declares `project: { "key": "guestbook" }` with a `$studio.settings` form (`layout: "form"`).
2. **Table** — the project declares the table in its own `data` section (columns `name`, `message`, `approved`) with every permission `none`, and the `guestbook` section names it. It rides the connector's DDL sync and the owner's data grid, and the public data mount refuses it.

   > **Open design note.** There is no registry hook yet by which a non-connector section could _materialize_ a `data`-section table definition. A section owner that needs tables of its own contributes them through `deploySchema` (§11.1), which the data mount does not serve.

3. **Mount** — a `server` block (`/_jx/guestbook`, order 30, module `@acme/jx-guestbook/worker`) with a `mount` returning a fetch handler that reads `ctx.auth` for session lookups and performs moderated guestbook reads/writes against the connection through the shared connector providers (`options.connectors`).
4. **Page** — a `Request` state entry listing approved entries and a form handler posting to the mount.

A project adds `"@acme/jx-guestbook"` to `extensions`, runs `jx schema && jx db push`, and has a moderated, auth-gated guestbook — with project.json validation, a studio settings section, and dev-server parity, none of it requiring changes to any core package.

## 16. Standards Alignment

External standards this specification binds itself to. Vocabulary and cell grammar: [`standards.md`](./standards.md).

| Standard                                                            | Class        | Binds | Evidence                                                                                                                                                                                                                                                         | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------- | ------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [JSON Schema 2020-12](https://json-schema.org/draft/2020-12/schema) | **Adopted**  | §5    | packages/schema/src/project-schemas.ts, packages/schema/tests/project-schemas.test.ts                                                                                                                                                                            | Fragment composition, `$id` shadowing and `unevaluatedProperties: false` closure are all standard vocabulary — an extension contributes a schema, not a plugin hook.                                                                                                                                                                                                                                                                                                                     |
| [RFC 6838](https://www.rfc-editor.org/rfc/rfc6838)                  | **Adopted**  | §7    | packages/schema/src/media-type.ts, packages/schema/tests/media-type.test.ts                                                                                                                                                                                      | The §4.2 grammar is enforced on every declared `mediaType` and a malformed value fails the registry build; the `vnd.`, `prs.` and `x.` trees and `+suffix` are parsed out. Registration itself is out of scope — this checks the syntax, not the IANA registry.                                                                                                                                                                                                                          |
| [RFC 7763](https://www.rfc-editor.org/rfc/rfc7763)                  | **Adopted**  | §7    | extensions/parser/src/Markdown.class.jxn, packages/schema/tests/media-type.test.ts, packages/server/tests/declared-media-types.test.ts                                                                                                                           | `text/markdown` with the `variant` parameter the standard defines, so a format says _which_ markdown it speaks rather than leaving it to be guessed; every server Jx runs sends it as a `.md` file's `Content-Type`, with the `charset` §2 requires.                                                                                                                                                                                                                                     |
| [RFC 7764](https://www.rfc-editor.org/rfc/rfc7764)                  | **Subset**   | §7    | extensions/parser/src/Markdown.class.jxn                                                                                                                                                                                                                         | `variant=GFM` names the registered GitHub Flavored Markdown variant, which is what `remark-gfm` implements. The other registered variants are not offered; the parser speaks one dialect.                                                                                                                                                                                                                                                                                                |
| [RFC 6902](https://www.rfc-editor.org/rfc/rfc6902)                  | **Rejected** | §8.3  | —                                                                                                                                                                                                                                                                | because: `lower` rewrites a section value into the document tree as a whole-value transform, and a patch document would describe the same result less legibly while adding a format an extension author would have to learn. The capability signature is the contract instead.                                                                                                                                                                                                           |
| [RFC 6265](https://www.rfc-editor.org/rfc/rfc6265)                  | **Adopted**  | §13.1 | extensions/auth/src/config.ts, extensions/auth/tests/config.test.ts                                                                                                                                                                                              | Auth session cookies carry the `__Host-` name prefix ([6265bis](https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis) §4.1.3.2) wherever the origin is not known to be plain HTTP — the stronger of the two prefixes, since `__Secure-` still lets a page on a sibling origin overwrite the cookie by setting a `Domain`. `Partitioned` is deliberately not set. The `Cookie` state prototype applies the same derivations to what an author declares (`spec.md` §11.2a). |
| [RFC 5322](https://www.rfc-editor.org/rfc/rfc5322)                  | **Subset**   | §13.3 | extensions/email/src/Email.class.jxn, extensions/email/tests/connection-eml.test.ts                                                                                                                                                                              | The dev outbox writes each message as an Internet Message Format file: the originator, destination, `Reply-To`, `Subject`, `Date` and `MIME-Version` fields, CRLF lines of at most 78 characters, a long field folded.                                                                                                                                                                                                                                                                   |
| [RFC 2104](https://www.rfc-editor.org/rfc/rfc2104)                  | **Adopted**  | §13.3 | extensions/commerce/src/CommerceConnection.class.jxn, extensions/commerce/tests/signature.test.ts, extensions/commerce-stripe/tests/stripe.test.ts, extensions/commerce-square/tests/square.test.ts, extensions/commerce-authorizenet/tests/authorizenet.test.ts | A Stripe, Square or Authorize.Net notification is accepted only when its signature is the HMAC (SHA-256, or SHA-512 for Authorize.Net) of the signed text under the provider's key, checked by WebCrypto's `verify` so the comparison takes constant time; each test signs with `node:crypto` independently.                                                                                                                                                                             |
| [ISO 4217](https://www.iso.org/standard/64758.html)                 | **Subset**   | §13.3 | extensions/commerce/src/CommerceConnection.class.jxn, extensions/commerce/tests/connection.test.ts                                                                                                                                                               | A connection's currency is a three-letter code, and a price is converted to the currency's minor units by its exponent: 2, or 0 for the zero-decimal currencies the module lists. Exponent 3 currencies are not distinguished.                                                                                                                                                                                                                                                           |
| [RFC 6749](https://www.rfc-editor.org/rfc/rfc6749)                  | **Pending**  | §13.4 | —                                                                                                                                                                                                                                                                | `gap:commerce-visitor-oauth` A visitor connects their own provider account through the authorization code grant, and the mount keeps the tokens server-side.                                                                                                                                                                                                                                                                                                                             |
| [RFC 7636](https://www.rfc-editor.org/rfc/rfc7636)                  | **Pending**  | §13.4 | —                                                                                                                                                                                                                                                                | `gap:commerce-visitor-pkce` Every visitor authorization code exchange binds an `S256` verifier, as the desktop sign-in does (desktop.md §3.6).                                                                                                                                                                                                                                                                                                                                           |
| [RFC 2047](https://www.rfc-editor.org/rfc/rfc2047)                  | **Subset**   | §13.3 | extensions/email/src/Email.class.jxn, extensions/email/tests/connection-eml.test.ts                                                                                                                                                                              | A subject or display name that is not ASCII is one `B`-encoded UTF-8 word; the `Q` encoding is not written.                                                                                                                                                                                                                                                                                                                                                                              |

## Changelog

- **0.5.49-draft** (2027-01-02) — §12 a database provider names the connections section with an entrySchema, as the first-party D1, Supabase and SQLite providers now do.
- **0.5.48-draft** (2027-01-02) — The guestbook example declares its table in the data section, closed to the data mount, and posts to its own mount.
- **0.5.47-draft** (2027-01-02) — §5.3: the schema generator emits no format-name enum, so the example of a generated enum is now the connection provider names.
- **0.5.46-draft** (2026-12-30) — §9.1 a provider's entrySchema can describe one of its section's keys its own way, or set it to false to leave it out of the entry form.
- **0.5.45-draft** (2026-12-30) — §7 a format may declare store: true, reading an external store itself and claiming no extension; §8 projectData receives openStore, and such a format's load receives store, loadDocument and excluded.
- **0.5.44-draft** (2026-12-30) — env and root reach load, projectData, assets, head and emit; a remote source that cannot be read fails the load, and an authoring host may ask for the last copy instead (keepLast) (§7, §8).
- **0.5.43-draft** (2026-12-30) — §9.1 entry.ui also carries a field's label and the words for its choices.
- **0.5.42-draft** (2026-12-30) — §8.7 stores: a section owner gives hosts the external stores a project declares; §12 gains kind "storage", section and entrySchema, which composes a provider's own keys into its section's schema.
- **0.5.41-draft** (2026-12-30) — §9.1 a section's entry form offers the providers that name the section and draws the chosen one's keys; §8 testConnection may answer detail and serves any such section; §12 a storage provider is never imported by the worker.
- **0.5.40-draft** (2026-12-30) — §8: the cloud session loads no extension code (extensions are project code); it expands only the core shapes and contentType through its bundled parser, and answers any other discriminator, a connector table included, as one it does not expand.
- **0.5.39-draft** (2026-12-22) — §8 and §5.3: resolvePaths receives the route locale and the host env, a source that throws is a build error naming its route, the studio route-parameter picker expands every registered $paths discriminator through its backend, and the connector registers the table discriminator, dated by updated_at.
- **0.5.38-draft** (2026-12-22) — §8: extensions define dynamic routes and every platform queries them through the same resolvePaths capability, the cloud only for a source that needs no authentication (secrets management is deferred); the route-parameter picker names the working language after the page's own; and the connector declares which table connections need credentials, refusing them before anything is opened with PathsAccessError (credentials-required, or filesystem-required for SQLite in a Worker).
- **0.5.37-draft** (2026-12-22) — §13.3: a checkout of a product whose entry has no price answers 409, a commerce event carries the products it bought to the hooks, and Authorize.Net carries each product's id on its line, requires the payer's email and billing address, and reads a captured payment back for them.
- **0.5.36-draft** (2026-12-21) — §13.3: the email and commerce extensions' classes are .class.jxn files carrying their own code; the status line and the RFC 2104 and ISO 4217 evidence name those files.
- **0.5.35-draft** (2026-12-21) — §13.3: the email extension's classes are .class.jxn files carrying their own code; the status line and the RFC 5322 and RFC 2047 evidence name those files.
- **0.5.34-draft** (2026-12-21) — §11, §12: a mount or connector class carrying its own module may omit server.module or connector.module, and the site worker imports that module by its jx-script: specifier.
- **0.5.33-draft** (2026-12-21) — §13.3 is Implemented: a commerce hook may run a server function, which the host publishes as an action under each declaring entry's key (§11).
- **0.5.32-draft** (2026-12-21) — §13.4 (Pending): visitor-connected commerce accounts, an OAuth 2.0 code grant with PKCE behind ctx.auth, encrypted tokens, and me/orders, subscriptions and invoices routes; §16 gains Pending RFC 6749 and RFC 7636 rows.
- **0.5.31-draft** (2026-12-21) — §11: a mount may publish an action per state entry on the shared context, which another mount runs; §13.3: a commerce connection's on hooks run on a verified payment, the email mount publishes each SendEmail, and serverOnly marks a message only another mount sends.
- **0.5.30-draft** (2026-12-21) — §13.3: Square, PayPal and Authorize.Net commerce providers, and the commerce mount's return route, through which a provider completes a payment when the visitor comes back.
- **0.5.29-draft** (2026-12-21) — Payments (§13.3): @jxsuite/commerce's /_jx/commerce mount opens a provider's checkout priced from content and verifies its notifications, and @jxsuite/commerce-stripe is the first provider. A connector's kind may be commerce (§12), and a state entry a mount serves can name a provider and point into content (§11.2).
- **0.5.28-draft** (2026-12-21) — Two Studio hints a state class may declare (§10): stateAction, one Data-panel action on its entries, and handler, entries the Logic tab binds, edits and creates from a form. The email mount answers a dev-only test send (§13.3).
- **0.5.27-draft** (2026-12-21) — The email extension sends mail under §13.3 (now Partial); lower's context carries the entry's key, a project state entry is lowered once more for $site, and a stateClasses mount answers env and bindings about its entries.
- **0.5.26-draft** (2026-12-21) — A server block's stateClasses hand a mount every state entry of those classes as options.entries, and activate it when one exists (§11.2).
- **0.5.25-draft** (2026-12-21) — A mount that sends mail or takes payment on a visitor's request takes arguments only, fixed at build (§13.3, Pending).
- **0.5.24-draft** (2026-12-21) — §13.2 is Implemented: a project's env key and a class's env role declare the variables its server code reads; jx build writes non-secret values and section owners' bindings into wrangler.jsonc, keeping comments; Studio lists and sets a deployment's secrets through the Cloudflare API, by name only.
- **0.5.23-draft** (2026-12-21) — An extension manifest's classes may be .class.jxn files, read through FormatHostIO.loadClass, and a class with its own module is invoked through its jx-script: specifier (§4, §6.1).
- **0.5.22-draft** (2026-12-21) — Two Pending contracts: a server block's stateClasses hand matching state entries to its mount (§11.2), and classes declare env and bindings that jx build writes to wrangler.jsonc, with secrets set remotely through the Cloudflare API (§13.2).
- **0.5.21-draft** (2026-12-11) — §3 and §8.3: the $src of a state entry or a project-local imports entry wins over a same-named manifest class at every timing, so the lower capability of a manifest class rewrites only an entry that resolves to that class.
- **0.5.20-draft** (2026-12-04) — §7: every server Jx runs sends a registered format's declared mediaType, with a UTF-8 charset on text types, as the Content-Type of the extensions it claims; two classes may not declare different types for one extension; the row names the consumers that read the value, and a deployed site's files are typed by its host.
- **0.5.19-draft** (2026-12-04) — §11: a mount whose section references file-based entries receives them as the references option, inlined by the site build and read from the loaded project context by the dev server.
- **0.5.18-draft** (2026-12-04) — §9: the registry reports which project sections are referenceable, and the generated entry document constrains every field's relationship pointer to their keys, so jx validate and editors refuse a pointer into any other section. The project block's description is documented as carried, not drawn.
- **0.5.17-draft** (2026-12-04) — §5.4 jx validate also judges every document's expressions against the rules of spec.md §19.3 to §19.5.
- **0.5.16-draft** (2026-12-04) — §11: a deployable build requires server.module, the import specifier the site worker imports the mount class from, resolved from the project root; nothing falls back to $implementation, which only the dev server mount runtime reads, and the site build fails before writing any output when an active mount omits it.
- **0.5.15-draft** (2026-12-04) — §10: the studio's file tree and palette draw the icon a format class declares; icon is a glyph name from the Jx UI kit, and a name the kit does not ship is treated as undeclared.
- **0.5.14-draft** (2026-12-04) — §12 strikes the connector block's serve key, which no host read: a connector names no serving module, since the data section's owner mounts /_jx/data once and serves every provider through options.connectors; the local row states the dev-server stand-in rule for any provider.
- **0.5.13-draft** (2026-12-04) — The extension catalogue drops the specifier key and lists docs, and a host whose project builds elsewhere reports installed as the package.json declaration.
- **0.5.12-draft** (2026-12-04) — §5.4 jx validate also reports a named formula that reaches itself through call (spec.md §19.4c).
- **0.5.11-draft** (2026-12-04) — §8.4 and §8.6: one test decides whether a section owner contributes: emit, assets, head, server-mount activation in every host and section-owner push steps all skip an absent, null or empty section, while projectData still loads any section whose key is present.
- **0.5.10-draft** (2026-12-04) — §11.1: jx db push runs every section owner's deploySchema after the connector plan and hands it each provider's own class, so the auth extension's tables reach the declared database from the CLI; a section owner answers a push filtered to another connection without opening its database.
- **0.5.9-draft** (2026-12-04) — §5.4 serves every core schema artifact from jxsuite.com at its $id, the project core and the default field union included, and a test holds each canonical reference a shipped schema makes to a served path; §4 lists the manifest schemas.fields key and §5.3 names it as the source of field extras.
- **0.5.8-draft** (2026-11-17) — §8.4: emit receives buildTime, the build's RFC 3339 timestamp (SOURCE_DATE_EPOCH when set, the clock otherwise), for derived files with no date of their own.
- **0.5.7-draft** (2026-11-13) — Mount 500s carry a fixed sentence and log their cause; sign-out answers Clear-Site-Data "cache"; email sign-up is recorded as unverified (§13).
- **0.5.6-draft** (2026-11-13) — §13 mounts sit behind the worker's request gate, and the data mount refuses an insert or update whose body is not declared JSON.
- **0.5.5-draft** (2026-11-08) — The jxsuite.com project's file is project.jxn.
- **0.5.4-draft** (2026-11-07) — §1: .jxn is a built-in registry entry that no class can claim.
- **0.5.3-draft** (2026-11-06) — §8: projectData's context may ask for held entries (includeHeld); a host that passes nothing gets a production answer.
- **0.5.2-draft** (2026-11-04) — §5.3 the core paths union gains the paginate source, which pages a list in the page's own state.
- **0.5.1-draft** (2026-10-31) — §8.4: the search client takes a scope, a URL prefix tested by the Web App Manifest's within-scope rule before the result limit, so one emitted index serves every part of a site.
- **0.5.0-draft** (2026-10-29) — §3, §5.4, §5.5, §9.2: extensions resolve from the project only, first-party ones included; only the core schema resolves from the host, and the catalogue drops bundled.
- **0.4.11-draft** (2026-10-21) — §9.1: a $studio.settings block may declare group (general, integrations or advanced; integrations by default), which places the section in the studio's settings nav.
- **0.4.10-draft** (2026-10-21) — §9.1 $studio.settings gains intro (the section's own opening sentence) and entry.noun (what one map entry is called).
- **0.4.9-draft** (2026-10-17) — §8: `projectData` may be asked for a section on demand (`lazy`); on-demand data offers `complete()`, and a host completes it for any class that does not declare `static projectOnDemand = true`.
- **0.4.8-draft** (2026-10-07) — An exportTarget sidecar is advertised from its page with a link rel=alternate (site-architecture.md 8.4.3); a format with no mediaType is exported but not advertised.
- **0.4.7-draft** (2026-10-06) — §8 the resolvePaths context carries the expanding page's urlPattern and params and every dynamic page's pattern, discover takes an exclude option, an asset mount may carry a filter, and a host refuses a page URL that climbs out of the output directory.
- **0.4.6-draft** (2026-09-29) — Census against the code: thirteen unmarked sections (§3, §5.4, §6.1, §7, §8, §8.1, §8.4, §9, §9.1, §9.2, §10, §11.1 and §12) gain Partial markers naming what ships and what does not, §11 is marked Partial for its module fallback divergence, and the stale Implemented marker on §8.6 is corrected to Partial.
- **0.4.5-draft** (2026-09-13) — §8.4: an entry's frontmatter may say search: false, and @jxsuite/search emits nothing for it — page and sections alike; only the boolean opts out, a non-boolean value is indexed and reported once.
- **0.4.4-draft** (2026-09-10) — A settings section's icon is a key in the Jx UI kit's glyph manifest, never an element tag; the §9.1 example named a Spectrum element, which resolved to nothing.
- **0.4.3-draft** (2026-08-31) — The extension catalogue (§9.2): a host answers for what it can run, with bundled and installed probed rather than declared; §2 lists feed.
- **0.4.2-draft** (2026-08-29) — A format may declare rewrite: replace authored values in its own source text, for a format that is read but never round-tripped.
- **0.4.1-draft** (2026-08-27) — Studio conversion and creation are parse/serialize consumers; what parse returns is decided by documentKinds.
- **0.4.0-draft** (2026-08-26) — §8.4: an emitter must not emit the same content twice — the search index carries page preamble plus sections, not the corpus twice.
- **0.3.11-draft** (2026-08-25) — §8.5: record that a host which cannot execute extension code sees only content-section mounts.
- **0.3.10-draft** (2026-08-20) — §5.1 records the first-party fragment $id shape, https://jxsuite.com/schema/ext/<extension>/<kind>/v<n>.
- **0.3.9-draft** (2026-08-16) — §13.1 auth session cookies: __Host- prefix derived from the origin's scheme, rate limiting on everywhere, session lifetime stated, Partitioned never set. Closes gap:cookie-prefixes.
- **0.3.8-draft** (2026-08-16) — §8 _meta is reserved in a resolvePaths result — it carries the source entry's facts, never a route parameter.
- **0.3.7-draft** (2026-08-15) — mediaType is validated against RFC 6838 and carries RFC 7763 variant parameters; mediaTypeEssence for callers that key on a type (§7).
- **0.3.6-draft** (2026-08-15) — Add §8.6 head: a section owner contributes <head> entries from configuration, before the first page is built.
- **0.3.5-draft** (2026-08-15) — Add §16 Standards Alignment: JSON Schema composition, media-type registration, and why JSON Patch is declined for lower.
- **0.3.4-draft** (2026-08-08) — §5.4 states first-party schema resolution — an @jxsuite/*.json ref reads from the host workspace before any project-local file at the same path, with no fallback in that direction, so a stray install inside a starter can no longer answer for the core; and a validator composes a stale entry document in memory rather than writing over the one it is checking.
- **0.3.3-draft** (2026-07-25) — Composition is host-agnostic: one pure function with an injected loader, so the cloud session composes the same entry documents in-Worker with no filesystem (§5.5).
- **0.3.2-draft** (2026-07-25) — $schema bindings must be satisfied by by-id registration, never fetching — an in-document $schema overrides fileMatch and an unresolvable one voids validation entirely (§5.4).
- **0.3.1-draft** (2026-07-25) — $paths validates against the source union instead of accepting any object (§5.3).
- **0.3.0-draft** (2026-07-25) — Committed entry documents are single-resource: every $ref a root pointer (§5.2, §5.4).
- **0.2.9-draft** (2026-07-24) — §2 package layout: correct the auth package description, note that /_jx/auth serves the Better Auth routes while table permission rules are enforced at /_jx/data, and add the missing search extension to the tree.
- **0.2.8-draft** (2026-07-23) — Add the assets capability (§8.5): section owners publish source directories at site URLs.
- **0.2.7-draft** (2026-07-22) — Proper spec versioning (`05c12d47`).
- **0.2.6-draft** (2026-07-22) — Machine-readable spec status vocabulary + generated status page (`dd415a70`).
- **0.2.5-draft** (2026-07-22) — Align specs and docs with the bundled-schema validation contract (`53ead006`).
- **0.2.4-draft** (2026-07-17) — Sidecar bundling, extension emit capability, heading anchors (`a3603333`).
- **0.2.3-draft** (2026-07-17) — Align spec.md, site-architecture, desktop, server, extensions with reality (`22b8777f`).
- **0.2.2-draft** (2026-07-11) — Better Auth extension — sessions, permissions, auth-gated data (`32c871e9`).
- **0.2.1-draft** (2026-07-08) — Shipped schema fragments + per-project schema emitters (`2d9d790d`).
- **0.2.0-draft** (2026-07-08) — Extensions v2 framework + docs (`9662bbf0`).
- **0.1.0-draft** (2026-06-10) — Consolidate markdown and csv handling to the parser package (`66ea8c35`).

---

_Jx Extensions Specification v0.5.49-draft_
