---
title: "CLI commands"
description: "Reference for bun create @jxsuite and the jx CLI: build, schema, validate, convert, migrate, format, db push and storage, with every flag."
spec:
  - extensions.md#5.2 # generated entry documents (jx schema)
  - extensions.md#5.4 # validation (jx validate)
  - compiler.md#2.3 # jx convert, jx migrate, jx format
  - extensions.md#4.1 # moved paths (jx migrate)
  - extensions.md#11.1 # section-owner push steps (jx db push)
  - storage.md#6.2 # jx storage optimize
  - storage.md#6.3 # jx storage prune
code:
  - packages/create/index.ts
  - packages/create/cli-args.ts
  - packages/create/templates.ts
  - packages/create/generate.ts
  - packages/compiler/bin/jx.js
  - packages/compiler/src/cli.ts
  - packages/compiler/src/site/schema-command.ts
  - packages/compiler/src/site/validate-command.ts
  - packages/compiler/src/site/db-push.ts
  - packages/compiler/src/site/section-push.ts
  - packages/compiler/src/site/storage-command.ts
  - packages/compiler/src/site/convert-command.ts
  - packages/server/src/convert.ts
  - packages/compiler/src/site/migrate-command.ts
  - packages/server/src/migrate.ts
  - packages/compiler/src/site/server-command.ts
  - packages/compiler/src/site/format-command.ts
  - packages/server/src/format.ts
  - packages/server/src/code-format.ts
---

# CLI commands

Jx has two command-line surfaces: `bun create @jxsuite`, which scaffolds a new project once, and the `jx` CLI, which ships with `@jxsuite/compiler` (a devDependency of every scaffolded project) and operates on an existing project. Every `jx` command takes an optional project root as its first positional argument and defaults to the current directory.

## `bun create @jxsuite`

Scaffold a new Jx project.

```bash
bun create @jxsuite <directory> [--template <id>] [--yes]
```

| Flag              | What it does                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--template <id>` | Skip the template prompt. Accepts a built-in template id (`blank`, `desktop-first`, `mobile-first`, `mobile-app`) or a starter id; built-in ids win over starter ids, and an unknown id falls back to `blank`. |
| `--yes`, `-y`     | Ask nothing and take the default for everything the flags leave unsaid: the directory's name, the blank template, and the `static` adapter.                                                                    |

Without a terminal to ask in, as in a script or a coding agent's shell, `--yes` is required: the scaffolder exits `1` and says so instead of waiting for answers.

Without `--yes`, the scaffolder then prompts for a project name, description, production URL, a template (when `--template` wasn't given, from the built-in variants plus the starter sites), and a deployment adapter: `static` (default), `cloudflare-pages`, `node`, `bun`, or `cloudflare-workers`.

A blank scaffold produces:

- `project.jxn`: the [project file](/docs/framework/site/project-json) in Jx Notation, with a comment saying what `extensions` is for, bound to `./project.schema.json`, with a viewport `$head`, `$media` breakpoints matching the template (desktop-first `max-width` queries or mobile-first `min-width` queries), a `build` block (`outDir: "./dist"`, `format: "directory"`, `trailingSlash: "always"`, plus `adapter` when not static), `extensions: ["@jxsuite/parser"]`, an empty `content` section, base `style`, and `defaults` pointing at `./layouts/base.jxn`
- `package.json`: `@jxsuite/parser` as a dependency, `@jxsuite/compiler` and `@jxsuite/runtime` as devDependencies, and `build`/`dev` scripts (plus a `deploy` script and `wrangler` for the Cloudflare adapters)
- `layouts/base.jxn` (in [Jx Notation](/docs/framework/concepts/jxn-files)), `pages/index.md`, empty `components/`, `content/`, and `public/` directories, and a `.gitignore`
- `wrangler.jsonc` for the Cloudflare adapters; the `mobile-app` template overlays an app-shell layout and home page

Choosing a starter instead copies the starter site verbatim (minus build artifacts and the starter's `package-lock.json`), then re-stamps its project file with your name, URL, description, and adapter, and rebuilds `package.json` with current dependency ranges. The lockfile is left behind because the rebuilt `package.json` adds dependencies it does not hold; your first install writes a matching one.

The new project is always writable, whatever permissions the templates themselves carry. Templates are copied from wherever `@jxsuite/create` and `@jxsuite/starters` are installed, and a read-only install (every path under `/nix/store` is read-only by construction) would otherwise hand you a project you could not edit, install into, or build.

A scaffold that fails partway cleans up after itself, so a retry sees the destination it expects rather than the debris of the previous attempt. Only what the scaffolder wrote is removed: a directory it created is deleted, a directory that already existed is emptied, and a destination that already had content is refused before anything is written at all.

## `jx build`

Build the site to the configured `outDir` (default `dist/`). See [How compilation works](/docs/framework/build) for what happens inside.

```bash
jx build [root] [--verbose] [--no-clean] [--include-held] [--no-optimize-images]
```

| Flag                   | What it does                                                                                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--verbose`            | Print detailed build progress.                                                                                                                                                                           |
| `--no-clean`           | Don't remove the output directory first. Pages already there stay, including a held entry's page that `jx dev` wrote.                                                                                    |
| `--include-held`       | Keep entries a content type's [`hold` rules](/docs/framework/site/content-collections#holding-entries-back) match, for a preview deploy. Without it, they are left out.                                  |
| `--no-optimize-images` | Publish images as they are, whatever `images.optimize` says. `JX_IMAGES_OPTIMIZE=false` in the environment does the same. See [Images](/docs/framework/site/images#skipping-optimization-for-one-build). |

Prints a summary (`Done: 12 routes → 34 files`) on success; lists route errors and exits `1` if any page failed to compile or a `$paths` source could not be expanded. So does a page, component or extension script the build wrote that does not parse: the error names what wrote it, the script and the line, and the usual cause is a template expression that is not JavaScript, such as a Markdown escape left inside `${…}`. A page whose `$paths` names a data table reads it during the build, with credentials from the environment merged with the project's `.dev.vars`, as `jx db push` does. Warnings, such as a style value the built page cannot carry, print as the build runs and never fail it.

## `jx dev`

Start the dev server for a project: builds the site, serves the built pages with live reload (edits rebuild before the browser refreshes), and exposes the Studio backend API. Requires [Bun](https://bun.sh) and `@jxsuite/server` in the project's devDependencies, both part of every scaffolded project; `jx dev` prints an install hint when either is missing.

```bash
jx dev [root] [--port <n>]
```

| Flag         | What it does                        |
| ------------ | ----------------------------------- |
| `--port <n>` | Port to listen on (default `3000`). |

See [The dev server](/docs/framework/build/dev-server) for what runs underneath.

## `jx preview`

Serve an already-built `dist/` directory, a dependency-free static server for checking the production build locally. Run `jx build` first.

```bash
jx preview [root] [--port <n>]
```

| Flag         | What it does                        |
| ------------ | ----------------------------------- |
| `--port <n>` | Port to listen on (default `4173`). |

Directory URLs map to their `index.html` (with or without a trailing slash) and `404.html` is served for missing routes when present. Files are typed as the dev server types them: a format your project enables sends its declared media type, and `.md` and `.yaml` get their registered types.

## `jx schema`

Generate the project's JSON Schema entry documents, `project.schema.json` and `document.schema.json`, by composing the core schemas with the fragments shipped by each extension in the project file's `extensions`. The outputs are written into the project root as committed, **self-contained** artifacts: the core and fragment resources are embedded under `$defs` keyed by their canonical `$id`s, so editors resolve them offline with no `node_modules`, network, or editor configuration. No flags.

```bash
jx schema [root]
```

Re-run it whenever you change the `extensions` list so editors and `jx validate` see the current schema.

## `jx validate`

Validate the whole project tree (run `jx schema` first). One flag.

```bash
jx validate [root] [--strict]
```

Checks, in order: that both committed entry documents are self-contained (every `$ref` a root-relative JSON Pointer that resolves in the same file, and if one does not, it asks you to regenerate with `jx schema` and stops there, since the remaining checks compile those files); the project file against the generated `project.schema.json`; every document under `components/`, `pages/`, and `layouts/` against the bundled document schema, and every `#/$defs/<Name>` type reference in it resolves in the document's own `$defs` or in `project.json`'s (a reference inside `project.json`'s `$defs` must resolve there); that no named formula reaches itself through `call` (a page together with `project.json`'s formulas, as the build merges them); every one of those documents and `project.json`'s `state` against the [expression rules](/docs/framework/concepts/expressions) (an unknown operator, a mutating operator nested as an operand, `event#/` outside a handler), which `jx build` enforces too; every project-local class file (`*.class.json` or `*.class.jxn`) against the class schema; and each enabled extension's schema fragments compile standalone.

Every file is read the way the build reads it. A file that isn't JSON, repeats a key or holds a number too large to keep exactly is reported as that file's violation, and the run goes on to the rest. Names are compared in their composed Unicode form, so a reference typed on one machine matches a declaration typed on another.

Prints `Project is valid (N files checked)` on success; otherwise lists each file's violations with their instance paths and exits `1`.

After the schema checks, every well-formed document is also judged by the popover, dialog, [accessibility](/docs/framework/concepts/accessibility) and [chosen-tag](/docs/framework/concepts/expressions) rules. Their findings print beside the verdict, one per line as `file: severity: message [source/rule, WCAG n]`, and they are advisory: a well-formed project stays valid. Pass `--strict` to fail the run, and exit `1`, on a lint error. A warning or an `info` line never fails it.

:::doc-note
`jx validate` never writes. If an entry document is older than the project file it composes a current one in memory for the duration of the run and leaves the committed file exactly as it is. Run `jx schema` when you want the file itself updated. A checker that edits what it is checking can report green on bytes it just wrote.
:::

The output shape is meant to be read by whatever wrote the file, a person or a generator: one line naming the file, then one `- <instance path>: <message>` line per violation. Paired with the non-zero exit it drops straight into a write-check-fix loop. Because `jx schema` embeds every core and fragment resource under `$defs` keyed by its canonical `$id`, the document checks resolve from the committed entry documents alone (no network fetch, no module resolution), so an editor's inline squiggles and this command are looking at exactly the same schema.

A `.jxn` document that does not read is reported with its line and column, and a `\\s` or `\\b` in a quoted string is a `notation/escape` warning. See [Jx Notation](/docs/framework/concepts/jxn-files).

A function body that uses TypeScript which can't be erased (`enum`, a value `namespace`, a module `import`) is reported with its file, its place in the document, and its line and column, because `jx build` would stop on it. A body whose meaning changes when it's read as TypeScript, such as `a < b > (c)`, is a `function-body/typescript-reading` warning. See [Functions](/docs/framework/concepts/functions).

An entry whose `$src` is a relative path to a script file is a `module/relative-src` line at severity `info`, because that module could be the document's [own script](/docs/framework/concepts/functions#a-module-inside-the-document). A `$lazy` entry of a script that another entry loads with the page is `module/lazy-shares-script`. Both are advice about a document that is right as it stands, so no flag makes them fail the run, `--strict` included.

## `jx convert`

Move documents between `.json` and `.jxn`, repairing every reference to them, and the project file between `project.json` and `project.jxn`. It runs under Bun and needs `@jxsuite/server` in the project, as `jx dev` does.

```bash
jx convert <paths…> --to jxn|json [--dry-run] [--drop-comments]
```

A path may be a file or a directory, under `pages/`, `layouts/` or `components/`, or the project file itself. Converting `.` converts the project file and every document under those three folders, and says nothing about other files such as `package.json`.

```bash
jx convert project.json --to jxn
```

The project file is written in its canonical form, as [Jx Notation](/docs/framework/concepts/jxn-files#a-project-file) describes, and nothing refers to it by path, so nothing else changes. A folder that already holds both `project.json` and `project.jxn` is refused, naming both, because a project has one.

| Flag              | Effect                                                       |
| ----------------- | ------------------------------------------------------------ |
| `--to jxn\|json`  | The format to move to. Required                              |
| `--dry-run`       | Print what would change, and change nothing                  |
| `--drop-comments` | Convert a `.jxn` file to `.json` even though it has comments |

It leaves a file alone, says why, and exits `1` when the file is already in the target format, belongs to a content collection, has a target name that already exists, or does not read. Converting a `.jxn` file with comments to `.json` is refused and gives the count, because `.json` has nowhere to keep them.

## `jx migrate`

Update a project after an extension renames a path. An extension lists the paths it has renamed, and this command rewrites every `$src`, `$ref` and `imports` entry that still uses an old one. It runs under Bun and needs `@jxsuite/server` in the project, as `jx dev` does.

```bash
jx migrate [root] [--dry-run]
```

Update and install your packages first, because the command reads the versions you have installed:

```bash
npm install @jxsuite/parser@latest
npx jx migrate
```

It prints each file with the paths it changed, and changes nothing else in the file. `--dry-run` prints the same and writes nothing. Running it again is safe. It exits `1` if a file still names an old path, for example because the file does not read.

Imports in your own scripts are not rewritten. Studio does the same update for you when it installs or updates a project's packages.

## `jx format`

Format the code in `.jxn` files, and the files around it. It runs under Bun and needs `@jxsuite/server` in the project, as `jx dev` does.

```bash
jx format [paths…] [--check]
```

A path may be a `.jxn` file or a directory. With no path, the whole project is formatted. A directory is searched for `.jxn` files, skipping `node_modules`, `dist` and any folder whose name starts with a dot.

The code is every function's body and the text of each of a document's module scripts, formatted as TypeScript with two spaces and a line of 100 columns. It is the formatter Studio's code editor uses, so the two never undo each other.

```
button Go {
    (fn)onclick "if(state.ready){state.count=state.count+1}"
}
```

becomes

```
button Go {
    (fn)onclick #"""
        if (state.ready) {
          state.count = state.count + 1;
        }
        """#
}
```

| Flag      | Effect                                                               |
| --------- | -------------------------------------------------------------------- |
| `--check` | Write nothing, name each file that would change, and exit `1` if any |

What it leaves alone:

- **Comments.** A file with a comment keeps it, and keeps the layout of every node the formatter did not change. A file with no comment is written in the one layout Studio writes.
- **Anything that is not code.** A `Request`'s `body`, a template string and a function written as statements are data, and stay as they are.
- **Code that does not parse.** It stays as written and the command names it, as `pages/index.jxn#/state/save/body: Unexpected token (line 2)`, formats the rest of the file, and exits `1`.
- **`.json` documents.** JSON has nowhere to break a line of code. Run [`jx convert`](#jx-convert) first.

`oxfmt` and `oxlint` do not read `.jxn` files, so run `jx format --check` beside them in CI.

## `jx db push`

Additively sync the tables declared in the project file's `data` section to their `connections` databases, through each connection's connector. Credentials come from the environment merged with the project's `.dev.vars` file. After a real (non-dry-run) apply, each connector's binding fragments are merged into `wrangler.jsonc`, preserving your keys. Every enabled extension that owns a section with push steps then runs its own additive migration on the same connections, which is how the auth extension's account tables arrive.

```bash
jx db push [root] [--dry-run] [--connection <name>]
```

| Flag                  | What it does                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------- |
| `--dry-run`           | Print the SQL statements without executing them.                                                          |
| `--connection <name>` | Restrict the push to one `connections` entry. A section living on another connection contributes nothing. |

The sync is additive-only: it creates missing tables and columns and never drops or rewrites existing ones. Per-connection output lists the tables, statements, and warnings, and each section owner adds a line of its own (`auth (section) — 12 step(s) [applied]`) with its steps and warnings. A section failure prints the whole push first, then exits 1; a missing `connections` section or an unknown connection name is an error.

The CLI talks to each connection exactly as declared: a `d1` connection reaches the real D1 database (through its binding, or the D1 HTTP API with `CLOUDFLARE_API_TOKEN` plus the account and database ids). Studio's **Push Schema** button runs through the dev server, which substitutes a local stand-in for any provider that declares one, so a D1 connection pushed from Studio lands in `.jx/data/<connection>.sqlite`, while the same connection pushed from a terminal lands in D1 itself. The account tables land wherever the data tables did.

## `jx storage`

Look after the optimized image sizes kept in the project's [external stores](/docs/framework/site/external-stores#optimized-sizes). Credentials come from the environment merged with the project's `.dev.vars` file.

```bash
jx storage optimize [root] [--store <name>]
jx storage prune [root] [--store <name>] [--yes]
```

`optimize` makes the sizes that images in the store lack, for files added outside Studio. `prune` lists the sizes whose image is gone and that are more than 30 days old. It removes nothing unless you add `--yes`. Publish the site before you do, because an earlier deploy may still use them.

| Flag             | What it does                                                     |
| ---------------- | ---------------------------------------------------------------- |
| `--store <name>` | Work on one store. Without it, every store the project declares. |
| `--yes`          | `prune` only: remove the sizes listed, which can't be undone.    |

An image that can't be read is reported and the rest are still made. The command exits `1` if any image or store was left undone.

## What the scaffolded scripts run

| Script                     | Runs                                             |
| -------------------------- | ------------------------------------------------ |
| `bun run build`            | `jx build`                                       |
| `bun run dev`              | `jx dev`                                         |
| `bun run preview`          | `jx preview`                                     |
| `bun run deploy` (CF only) | `wrangler deploy` / `wrangler pages deploy dist` |

## Related

- [How compilation works](/docs/framework/build): what `jx build` produces and why
- [The dev server](/docs/framework/build/dev-server): what `jx dev` runs underneath, and the proxies Studio's preview uses
- [Site architecture](/docs/framework/site): the project layout these commands operate on
- [Data tables](/docs/studio/data/tables): the tables and push plan behind `jx db push`
