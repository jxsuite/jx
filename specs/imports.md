# Imports

**Version:** 0.1.19-draft\
**Status:** Partial\
**Updated:** 2026-12-04\
**License:** MIT

---

The JX import system provides a unified way to manage three types of external dependencies: JX class files, npm packages, and web component libraries.

## 1. Import Types

### 1.1 JX Class Imports

> **Status: Partial.** The build meets it: `injectContext` (`packages/site/src/context.ts`) merges project `imports` under the page's, and `nodeImportRebaser` (`packages/compiler/src/site/context-injection.ts`) rewrites a relative project entry onto the page's directory. The studio canvas does not rebase: `getEffectiveImports` (`packages/studio/src/site-context.ts`) merges project `imports` unchanged, and the canvas resolves each `$src` against the open document's own URL (`docBase` in `packages/studio/src/canvas/canvas-live-render.ts`), so a relative project import resolves against the wrong directory in any document outside the project root.

Class imports map short names to file paths, enabling `$prototype` resolution without full paths. Defined in `project.json` under `imports`:

```json
{
  "imports": {
    "GeoLocation": "./lib/GeoLocation.class.json",
    "PostCard": "./components/post-card.class.json"
  }
}
```

These cascade from site level into every page. Page-level `imports` merge on top (page wins on conflict).

### 1.2 Format Classes Come From Extensions

Format-extension classes (a `.class.json` carrying a top-level `format` block, `extensions.md` §7) are registered by the extensions a project enables, never by `imports`. Hosts build the format registry from the `project.json` `extensions` array (`extensions.md` §3), each package contributing the classes its `jx-extension.json` manifest lists (`extensions.md` §4), and the studio reads its host's (`studio.md` §8.1):

```json
{ "extensions": ["@jxsuite/parser"] }
```

With `@jxsuite/parser` enabled, `.md` files are discoverable as pages and components, content types can use `"format": "Markdown"` / `"format": "Csv"`, and the studio offers the formats' editing surfaces. A project that enables no format extension handles only `.json`; there are no implicit format defaults. An `imports` entry that names a format class is a `$prototype` mapping like any other (§1.1) and registers no format, and page-level imports take no part in file-extension dispatch.

### 1.3 `$elements` - Component Registration

`$elements` declares which custom elements a page uses. It accepts two formats:

```json
{
  "$elements": [
    { "$ref": "./components/task-item.json" },
    { "$ref": "./components/task-stats.json" },
    "@shoelace-style/shoelace"
  ]
}
```

- **`{ $ref }` objects**: JX custom element definitions. The runtime fetches the JSON, registers the custom element via `defineElement()`. A site build compiles the component instead, resolving the `$ref` against the directory of the document that declares it, wherever the file lives, and fails when it names no component (site-architecture.md §10.3).
- **Bare strings**: npm package specifiers. The runtime calls `import(pkgName)` as a side-effect import, which registers the package's custom elements globally. A site build bundles the specifiers a page, each of its layouts and the project declare into one module per page (site-architecture.md §8.7).

### 1.4 Cascading

> **Status: Partial.** The union and dedup ship in `injectContext` (`packages/site/src/context.ts`). `discoverElements` in `packages/site/src/compose.ts` meets the rule for everything the composed and baked document names: it matches `components/<tag>.jxn` or `.json` or `.jxn`, walks the whole document transitively and dedups by resolved path. The build meets it: `injectComponentScripts` in `packages/compiler/src/site/site-build.ts` scans the rendered HTML for every component the build compiled, and that set is a superset of the effective one, because the build compiles every file directly in `components/` plus every declared component and its dependencies, deduplicated by resolved path (site-architecture.md §10.3). The studio canvas (`packages/studio/src/canvas/canvas-live-render.ts`) does not meet it: it merges project-level `$elements` without rebasing their `$ref`s onto the document's directory (`getEffectiveElements` in `packages/studio/src/site-context.ts`), discovers only in content mode, for a layout-wrapped page or for a document under `layouts/`, follows a component's own tags transitively only through the registry's `uses` lists (§4.1) rather than by opening the definitions, matches tags against the whole component registry rather than `components/<tag>.jxn` or `.json`, and dedups declared entries by their raw `$ref` string.

`$elements` defined in `project.json` apply to every page. Page-level `$elements` merge with site-level via union (deduplicated by `$ref` value or string value). Page entries take precedence on conflict.

```
project.json $elements  +  page $elements  =  effective $elements (union, dedup)
```

**A component the project itself defines does not have to be declared.** Almost nothing writes `$elements` for its own components, and three surfaces each reach the same effective set a different way: a build scans the rendered HTML for tags it compiled and emits a module script per tag, the studio canvas walks the document against the project's component registry, and a host composing from the working tree walks the document against the tree. Every hyphenated tag a document names that `components/<tag>.jxn` or `.json` or `.jxn` defines joins the effective set, transitively through the components those definitions name, so a component that brings another registers both.

Declaration remains what a page needs for anything the project does not define — an npm specifier, or a component whose file name is not its tag — and a declared entry is deduplicated against a discovered one by the path it RESOLVES to, so a layout's `../components/nav.json` and a discovered `./components/nav.json` are one entry. Only native (`.json` and `.jxn`) components are discoverable: a `$ref` is fetched and parsed by the browser, which has no extension parser to hand, and the host answers a `.jxn` file as JSON.

## 2. npm Web Component Discovery

Packages that ship a [Custom Elements Manifest](https://github.com/webcomponents/custom-elements-manifest) (CEM) are auto-discovered. A Studio backend reads the project's `package.json` `dependencies` and `devDependencies`, looks each one up in the project's `node_modules` and then in the host's own root when the project is a subdirectory of it (where a workspace install hoists packages), and reads the manifest named by the installed package's `customElements` field, relative to that package. Each declaration with `customElement: true` and a `tagName` becomes one `source: "npm"` entry of the component registry (§4.1), naming its `package` and the declaring module's path as `modulePath`. A dependency that is not installed, declares no `customElements`, or names a missing or malformed manifest contributes nothing. The dev server and the desktop app run the same scan, so they list the same entries for the same project.

The CEM provides:

- Tag names (`declarations[].tagName`), as `tagName`
- Attributes and their types, as `props` (`name`, `type` from `type.text`, `default`, `description`)
- Slots, events, CSS custom properties, as `slots`, `events` and `cssProperties`
- Member properties, as `members` (public fields only)

This metadata powers the Studio property inspector and enables drag-and-drop of npm web components onto the canvas.

A cloud session discovers no npm components. Its project is a repository whose dependencies are not installed (a package change there edits `package.json`, and the site's build resolves it), so there is no manifest to read and no module its canvas could load. Its registry lists the project's own components (desktop.md §10.1).

## 3. Runtime Behavior

### 3.1 `$ref` entries

```js
// For each { $ref } in $elements:
const url = new URL(entry.$ref, base);
const doc = await fetch(url).then((r) => r.json());
defineElement(doc); // registers <tag-name> custom element
```

### 3.2 Bare string entries

```js
// For each string in $elements:
await import(entry); // side-effect import, registers custom elements globally
```

Failed imports log a warning but do not block page rendering.

## 4. Server API

### 4.1 `GET /__studio/components?dir=<path>`

Returns the component registry for a project. Each entry includes:

```json
{
  "tagName": "task-item",
  "path": "components/task-item.class.json",
  "source": "jx",
  "props": [{ "name": "title", "type": "string" }],
  "uses": ["task-chip", "task-icon"]
}
```

`uses` lists the custom-element tags the component's own tree renders, sorted, through `children`, a repeater's `map` and a `$switch`'s `cases` (`componentMetaFrom` in `packages/schema/src/component-meta.ts`, shared by every backend), and is absent when there are none. Components address one another by bare `tagName` and declare no `$elements`, so it is how the canvas registers a component that appears only inside another one without fetching every definition. `branchSlot` is `true` when a default `<slot>` sits in a `$switch` case or a repeater template, which `slots` does not list, so a caller does not read the component as one that shows nothing it is handed.

For npm packages with CEM:

```json
{
  "tagName": "sl-button",
  "source": "npm",
  "package": "@shoelace-style/shoelace",
  "props": [{ "name": "variant", "type": "string" }]
}
```

### 4.2 `GET /__studio/packages`

Lists the dependencies the project's `package.json` declares, as `PackageInfo[]` (`packages/protocol/src/types.ts`): `{ name, version }` for each `dependencies` member, then `{ name, version, dev: true }` for each `devDependencies` member, where `version` is the range as written. A name declared in both sections is listed twice.

```json
[
  { "name": "@shoelace-style/shoelace", "version": "^2.15.0" },
  { "name": "@jxsuite/compiler", "version": "^0.19.0", "dev": true }
]
```

The list is the manifest's, not the install's. A declared dependency that is not installed is listed, and nothing is read from `node_modules`. Whether the tree needs installing is `GET /__studio/packages/needs-install`, and Custom Elements Manifest metadata reaches the studio as §4.1's `source: "npm"` entries, not through this route. The optional `dir` names the project, resolved against the server root (server.md §4.1), and defaults to the active project, then the server root; a `dir` outside both answers an `invalidRequest` problem (server.md §4.2). A project with no `package.json` answers `[]`; one whose `package.json` does not parse answers an `internalError` problem (server.md §4.3). The desktop and cloud backends answer the studio's `listPackages` with the same list (desktop.md §5.1).

### 4.3 `GET /__studio/cem?pkg=<name>`

> **Status: Partial.** The route in `packages/server/src/studio-api.ts` returns the manifest wrapped as `{ cem }`, answers `{ cem: null }` when the package, its `customElements` field or the manifest file is missing, and takes an optional `dir`. No studio platform calls it: the inspector's CEM metadata arrives through `GET /__studio/components` (§4.1).

Returns the full Custom Elements Manifest JSON for a package.

### 4.4 `POST /__studio/packages/add`

Body: `{ "name": "<package-name>" }`. Runs `bun add <name>`.

### 4.5 `POST /__studio/packages/remove`

Body: `{ "name": "<package-name>" }`. Runs `bun remove <name>`.

## 5. Studio Packages Panel

The Packages panel (`packages`, in the Activity Bar's Document group, studio.md §5.1) manages what the project and the open document import. It follows the focused document and has two moods; with no document open it says it needs one.

When the focused document is `project.json`, it manages the project:

1. **Imported Modules**: the name-to-path mappings in `project.json` `imports`, each removable, with a name and path form that adds one. Written back to `project.json`.
2. **One section per installed package** whose components §2 discovers, headed by the package name and a control that uninstalls the package (§4.5) after a confirmation and removes the package's entries from the project's `$elements`. Beneath it, one checkbox per element, ticked when the project's `$elements` imports that element.
3. **Add Dependency**: a package-name field that installs the package (§4.4) and rediscovers components, so a package that ships a manifest gains its section.

For any other document, it manages that document's own `$elements`:

1. **Components**: the document's `{ "$ref" }` entries, each removable, and a picker offering the project components the document does not already import. A pick adds the component's `{ "$ref" }`, relative to the document.
2. **The same package sections**, without the uninstall control: a checkbox imports an element into this document, or removes it.

A checkbox writes an element's cherry-picked `package/modulePath` specifier rather than the bare package name, and every write goes through the one service studio.md §9.1.3 specifies, so the checkboxes, the picker and §5.1 agree on what is already imported. The project's list is written through the project configuration and is not undoable; a document's is an undoable edit. Component cards, with their live previews, are the Insert panel's (studio.md §5.3 and §5.4); this panel draws none.

### 5.1 Auto-Import on Insert

Placing a component from the Insert panel (studio.md §5.3 and §5.4), by dropping its card on the canvas or the Outline or by clicking it, also imports the component into the open document's `$elements` unless that list already imports it:

- **JX component**: a `{ "$ref" }` relative to the document is added.
- **npm component**: its cherry-picked `package/modulePath` specifier is added, or the package name when the component has no module path.

"Already imported" is studio.md §9.1.3's comparison over the document's own list, so a whole-package entry satisfies an element's specifier; an entry in `project.json`'s `$elements` does not count, and the document records what it places. The element and its import are one edit, undone together. A tag the component registry does not name is placed without an import.

## 6. Content Collection `$elements`

> **Status: Partial.** The `injectContext()` merge in the last paragraph ships (`packages/site/src/context.ts`), and `loadContentType` (`extensions/parser/src/content-loader.ts`) derives `allowedNames` from a content type's `$elements`, but nothing enforces it: `processMarkdown` (`extensions/parser/src/md.ts`) uses `directiveOptions` only to switch on an unconfigured `remark-directive` (so a collection that declares no `$elements` parses no directives at all), no `MarkdownDirective` plugin exists, and the values are raw specifiers and `$ref` paths rather than tag names. Collection `$elements` are never merged with site-level `$elements` for rendering (nothing outside tests reads `getContentTypeElements`), and the example is stale: the section is `content.<type>` (`extensions/parser/schemas/project.fragment.schema.json`), not `contentTypes` or `collections`, and `format` names a class such as `Markdown`, not `md`.

Content collections support `$elements` in their `project.json `collections``, controlling which custom element directives are available in that collection's markdown files:

```json
{
  "contentTypes": {
    "blog": {
      "source": "./content/blog/",
      "format": "md",
      "$elements": ["@shoelace-style/shoelace", { "$ref": "./components/callout.json" }]
    }
  }
}
```

Collection `$elements` merge with site-level `$elements` to determine the full set of available components for markdown rendering. The `$elements` entries are passed as `allowedNames` to the `MarkdownDirective` plugin, restricting which directive tag names are valid in that collection's markdown files.

The compiler's `injectContext()` also merges site-level `$elements` into page-level `$elements` during the build, using the same union-dedup strategy as the runtime.

## 7. Standards Alignment

External standards this specification binds itself to. Vocabulary and cell grammar: [`standards.md`](./standards.md). Subresource Integrity for a bare-specifier `$elements` script is tracked against `compiler.md` §3, where the emitted-script contract lives.

| Standard                                                                                  | Class        | Binds | Evidence                                                                                                                   | Note                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------- | ------------ | ----- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ECMA-262](https://ecma-international.org/publications-and-standards/standards/ecma-262/) | **Adopted**  | §3    | packages/runtime/src/runtime.ts                                                                                            | A bare-string `$elements` entry is loaded with a dynamic `import()` for its registration side effect — the standard's own module semantics, with no loader of Jx's own.                                                                                                                                                                                                                                                                        |
| [WHATWG HTML](https://html.spec.whatwg.org/)                                              | **Borrowed** | §1    | packages/compiler/src/site/site-build.ts                                                                                   | The project-level `imports` map has an import map's shape — bare specifier to URL — but it is resolved by Jx at build and load time and is never emitted as a `<script type="importmap">`, so a browser never sees it. The import map the compiler _does_ emit is a separate, fixed two-entry object naming the client runtime, which the build serves from `/assets/` (`compiler.md` §12).                                                    |
| [Custom Elements Manifest](https://github.com/webcomponents/custom-elements-manifest)     | **Subset**   | §2    | packages/schema/src/component-meta.ts, packages/schema/src/npm-components.ts, packages/schema/tests/npm-components.test.ts | Read, never written: a dependency's `customElements` field locates its manifest, and a declaration carrying `customElement` and a `tagName` contributes its `attributes` (one without a string `name` is skipped), non-private `field` members, `events`, `slots`, `cssProperties`, `description` and module `path`. `schemaVersion` is not checked, and `cssParts`, methods, `exports` and inheritance (`superclass`, `mixins`) are not read. |

## Changelog

- **0.1.19-draft** (2026-12-04) — §4.2: GET /__studio/packages lists every dependency and devDependency package.json declares, installed or not, as name, version and dev, with no manifest fields, as the desktop and cloud backends already do, and refuses a dir outside the server root and the active project.
- **0.1.18-draft** (2026-12-04) — The dev server and the desktop app discover Custom Elements Manifest components through one shared scan, and a cloud session lists project components only.
- **0.1.17-draft** (2026-12-04) — §5 and §5.1: the Packages panel is specified in its project and document moods, and placing a component from the Insert panel, by drop or by click, imports it in the same undo step.
- **0.1.16-draft** (2026-12-04) — §7 cites the Custom Elements Manifest as a Subset bound to §2, and §2 links the manifest's schema rather than an analyzer's documentation.
- **0.1.15-draft** (2026-12-04) — §1.2: format classes come from the extensions a project enables, and an imports entry registers no format; the §1.1 example maps only .class.json paths.
- **0.1.14-draft** (2026-11-13) — A site build compiles every component a page, layout or project declares by reference, wherever the file lives, fails on a reference it cannot compile, and bundles bare specifiers from every layout.
- **0.1.13-draft** (2026-10-29) — Desktop source paths follow the reorganization by process: src/main, src/preload, src/backend, src/webview and src/shared.
- **0.1.12-draft** (2026-10-17) — GET /__studio/components entries carry uses, the custom-element tags a component renders, which the canvas follows transitively (§1.4, §4.1).
- **0.1.11-draft** (2026-09-29) — Census against the code: §1.1, §1.2, §1.4, §2, §4.2, §4.3, §5, §5.1 and §6 gain Partial markers for the studio canvas's unrebased project imports and elements and its narrower component discovery, the retired imports-based format discovery, Custom Elements Manifest discovery that only the dev server performs, the package route payloads, the Packages and Insert panels, and unenforced collection elements. §1.3 gains a Partial marker and §1.4 is corrected, because the build compiles only the top level of components/ and never reads a page's $ref elements.
- **0.1.10-draft** (2026-08-27) — Components a project defines are discovered from the tree rather than only declared.
- **0.1.9-draft** (2026-08-15) — Name where the emitted import map now points (§1).
- **0.1.8-draft** (2026-08-15) — Number the sections so they are addressable, and add §7 Standards Alignment.
- **0.1.7-draft** (2026-08-02) — Imports panel section renamed to Imported Modules in the UI.
- **0.1.6-draft** (2026-07-22) — Proper spec versioning (`05c12d47`).
- **0.1.5-draft** (2026-07-22) — Machine-readable spec status vocabulary + generated status page (`dd415a70`).
- **0.1.4-draft** (2026-06-10) — Consolidate markdown and csv handling to the parser package (`66ea8c35`).
- **0.1.3-draft** (2026-06-01) — Remove old glob-based content type references (`8c3d373f`).
- **0.1.2-draft** (2026-05-19) — Reflect new content type transition (`120a4a15`).
- **0.1.1-draft** (2026-04-22) — Consolidate project config schema and rename as such (`de9d0638`).
- **0.1.0-draft** (2026-04-22) — External web component support (`f34c6889`).
