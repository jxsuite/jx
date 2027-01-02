# `@jxsuite/schema` Specification

## JSON Schema 2020-12 Meta-Schema Generator

**Version:** 0.5.0-draft\
**Status:** Partial\
**Updated:** 2027-01-02\
**License:** MIT

---

## 1. Overview

`@jxsuite/schema` generates three Jx meta-schemas — JSON Schema 2020-12 documents that validate Jx source files:

1. **Component schema** (`schema.json`) — validates Jx component, page, and layout files
2. **Project schema** (`project-schema.json`) — validates `project.json` configuration files
3. **Class schema** (`class-schema.json`) — validates `.class.json` class definition files

The component schema is derived at generation time from web standards data (`@webref/css`, `@webref/elements`, `@webref/idl`), ensuring it stays current with browser capabilities. The project and class schemas are static.

---

## 2. Exports

| Export                       | Description                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| `generateSchema()`           | Returns the Jx component meta-schema as a JavaScript object                                               |
| `generateProjectSchema()`    | Returns the project.json schema as a JavaScript object                                                    |
| `generateClassSchema()`      | Returns the .class.json schema as a JavaScript object                                                     |
| `generateSchemaString()`     | Returns the component schema as a formatted JSON string                                                   |
| `validateDocument(doc)`      | Validates a Jx document against the component schema                                                      |
| `validateClass(doc)`         | Validates a .class.json definition against the class schema                                               |
| `validateWithSchema(doc, s)` | Validates against an arbitrary self-contained 2020-12 schema (e.g. a bundled per-project document schema) |

Two subpaths let any host edit and write a Jx document the way Studio does, with no DOM, no reactive store and no yjs:

- **`@jxsuite/schema/doc-ops`** is the document-op vocabulary: `applyDocOpToDoc(doc, op)` applies one `JxDocOp` (`set-key`, `insert-child`, `remove-child`, `set-child`, `move-child`) to a plain tree, `inverseOf(doc, op)` computes the op that undoes it, and `applyDocOpsWithInverse(doc, ops)` applies a sequence and answers each forward/inverse pair. An inverse is computed against the document before its op and expressed in the coordinates after it; an index the applier clamps is recorded as the slot the node actually lands in. **An op that cannot apply has no inverse**, and a move into the moved node's own subtree is refused by the applier itself, before anything is spliced. `inverseOf` also refuses an index that is not an integer (`doc-op-index:<path>`; a producer coerces a canonical numeric string first) and a `set-key` whose target is a text child, a children array or `null` (`doc-op-not-a-node:<path>`). The module also carries the structural-path helpers any host editing a document needs: `isAncestor`, `comparePaths`, `topLevelSelection`, `spliceCoordinate`, `isSpliceablePath`, `structuralBatch` (contained and unspliceable paths dropped, last first), `shiftPrefixedIndex`, `insertionSlot` and `coerceIndex`. `@jxsuite/collab/ops` re-exports this module, so Studio's history, the canvas shadow document and the collab bridge replay through one implementation.
- **`@jxsuite/schema/json-layout`** is the layout-preserving JSON serializer behind every save (`studio.md` §9.4): `parseJsonDocument(text, sourcePath?)` answers the document, read through the parse boundary (§3.4, §3.5), and the layout facts of its text, and `serializeJson(document, layout)` writes it back with them honoured.
- **`@jxsuite/schema/dynamic-tag`** is the structured reading of one template expression (`studio.md` §6.9): `templateSegments(template)` splits a template into its literal text and its `${…}` expressions with each expression's verbatim source, `parseDynamicTag(source)` answers a model (negations, one or more sources joined by one operator, `??` or `||`, each a path, nested formula calls or a whole tag in parentheses, and an optional fallback literal) or `null` for any expression outside that subset, and `printDynamicTag(model)` writes one canonical form. Reading never normalises: a writer keeps the verbatim source of a tag it did not edit. An argument or fallback that JSON and JavaScript read differently (a `__proto__` key, a number that overflows to `Infinity`) is outside the subset.

---

## 3. Schema Coverage

### 3.1 Component Schema (`schema.json`)

> **Status: Partial.** The shapes below validate, but three statements outrun `generateSchema` (`packages/schema/src/schema.ts`). `computeWebData` takes only the `EventHandler` names from `@webref/idl`, so no DOM property set is derived (`ElementDef` hand-declares its common properties and admits the rest through `additionalProperties`), and the `@webref/elements` names are `examples` on the pattern-typed `TagName`, not an enumeration. A computed `state` entry is admitted by `StateEntry`'s plain string branch, not a pattern match.

**`$id`:** `https://jxsuite.com/schema/v1`

Root-level fields: `$schema`, `$id`, `$defs`, `state`, `tagName`, `children`, `$media`, `$elements`, `$head`, `$layout`, `$paths`, `$lang`, `$dir`, `$sitemap`, `title`, `imports`, `observedAttributes`, `cases`, `style`, `attributes`.

- `$lang` and `$dir` are page-level overrides of `defaults.lang` / `defaults.dir`, written onto `<html>` (site-architecture.md §8.4)
- **`$sitemap` was read by the build and declared nowhere**, so a page opting out of the sitemap failed `jx validate` against its own closed entry document
- **`HeadEntry.textContent` accepts an object** as well as a string: that is how a JSON-LD block is authored, and the compiler serializes it (site-architecture.md §8.5)
- `tagName` is optional (pages with `$layout` may omit it)
- `tagName` enumeration: all standard HTML elements derived from `@webref/elements`
- `children`: array of element definitions and/or text nodes, or Array namespace (`$prototype: "Array"`)

#### `state` Entry Shapes

| Shape                                        | Schema Definition                                                     | Status          |
| -------------------------------------------- | --------------------------------------------------------------------- | --------------- |
| Naked value (scalar, array, object)          | `StateEntry.oneOf`                                                    | **Implemented** |
| Typed value (`TypedStateDef` with `default`) | `TypedStateDef` with `attribute`, `reflects`, `deprecated` CEM fields | **Implemented** |
| Computed (template string containing `${}`)  | String pattern match                                                  | **Implemented** |
| Function (`$prototype: "Function"`)          | `FunctionDef` with `body`, `parameters`, `$src`, `$export`, `emits`   | **Implemented** |
| External class (`$prototype: <ClassName>`)   | `ExternalClassDef` with all built-in prototypes                       | **Implemented** |

#### `$defs` Pure Type Definitions

`PureTypeDef` — requires `type`, forbids `default` and `$prototype`.

#### Built-in Prototypes

All 12 built-in prototypes with their specific configuration properties:

- `Request` — url, method, headers, body, debounce, manual, urlParams, timing
- `URLSearchParams` — default params
- `FormData` — default fields
- `LocalStorage` / `SessionStorage` — key, default value
- `Cookie` — name, maxAge, path, domain, secure, sameSite
- `IndexedDB` — database, version, store, indexes, keyPath
- `Array` — items, map, filter, sort, key (a `$map/item` pointer; spec.md §10.4)
- `Set` / `Map` — default values
- `Blob` — parts, type

#### Element Properties

- All standard HTML DOM properties derived from `@webref/idl`
- CSSOM camelCase style properties derived from `@webref/css`
- All `EventHandler` names (onclick, oninput, etc.) derived from IDL
- Every `on*` handler accepts a `$ref` binding, an inline `$expression`, or an inline `FunctionDef` (`$prototype: "Function"` with `body` and `parameters`/legacy `arguments`)
- `StyleObject` is recursive: selector and at-rule groups nest to arbitrary depth (spec.md §9.2); the project-level `style` shares the same contract
- `ChildrenValue` accepts a `${…}` template string resolving at build time to an array of child definitions (spec.md §8.4), alongside the array and Array-namespace forms
- Element-level `$switch`/`cases`: the discriminant is a `StateRef` (`#/state/…`), and `cases` maps case values to element definitions or external component refs (spec.md §14.1). `SwitchNode` is admitted **as a child**, under `ChildrenValue`'s item alternatives — which are `anyOf`, not `oneOf`, because a switch child may also carry the `tagName` of its own container and would otherwise match two branches and be rejected for matching both. It was defined and referenced from nowhere until 2026-08-09, so every document with a `$switch` child failed validation while the compiler rendered it correctly.
- **`TagName` is a name, never an expression** — `pattern` `^[a-zA-Z][a-zA-Z0-9._-]*$`.
- **`ElementTagName` = `TagName` | `{ $expression: TagExpression }`**, wired into `ElementDef` alone. `TagExpression` is a closed two-branch def (`?:` and `switch`) whose every RESULT operand `$ref`s `TagName` — so the pattern above is kept rather than relocated, and the candidate set is readable straight out of the JSON without evaluating anything. The document root and `SwitchNode`'s container keep the bare `TagName`; `HeadEntry` declares its own. `default` and `initial` are required here, unlike the expression-level `switch`, because an element with no tag cannot exist. Resolved once, at element creation — see spec.md §19.6.
- **`$head` items are `HeadEntry`, not `ElementDef`.** They had been elements, which was harmless only while an element's tag was a plain name: the moment one could be chosen, a head tag could be too, and `head-merger.ts` splices it into the built page as `<${tag} …>`. This also un-orphaned `HeadEntry`, whose only inbound `$ref` had been its own recursive `children`. No position in the pipeline evaluates a `${…}` in tag position, and each consumer failed differently and silently when one was written: the runtime threw `InvalidCharacterError` from `createElement`, the compiler emitted a lit binding in tag position, and the static renderer re-resolved the emitted HTML against the _page_ scope — where a component's own `state` does not exist — so a built page collapsed to the fallback branch's tag carrying the other branch's attributes. Vary an element with `$switch`.
- **`ExternalClassDef` is one flat property set shared by every state `$prototype`**, so a property name it defines for a built-in constrains every extension class that declares the same name. `filter` and `sort` are therefore unions (reactive `$ref`, single object, ordered rule array) rather than the `$ref`-only shape the built-in `Array` prototype wants: both `@jxsuite/parser`'s ContentCollection and `@jxsuite/connector`'s TableQuery declare `filter` as a rule array, and the narrower core shape silently overrode the class's own declaration. The exceptions are names one built-in alone reads: `Request`'s `urlParams` (a map of parameters or one reference), `FormData`'s `fields` (an object of strings, numbers and booleans) and `Blob`'s `parts` (an array of strings) and `type` (a string) are declared under an `if`/`then` on `$prototype`, so they bind only that prototype's entries, and a `URLSearchParams` param or an extension class parameter of the same name keeps its own shape.

#### CEM Annotations

| Annotation   | On              | Purpose                               |
| ------------ | --------------- | ------------------------------------- |
| `attribute`  | `TypedStateDef` | Maps state entry to an HTML attribute |
| `reflects`   | `TypedStateDef` | Attribute reflects property changes   |
| `deprecated` | `TypedStateDef` | Marks entry as deprecated             |
| `parameters` | `FunctionDef`   | CEM `Parameter` objects               |
| `emits`      | `FunctionDef`   | CEM `Event` objects                   |

### 3.2 Project Schema (`project-schema.json`)

> **Status: Implemented.** Every top-level key the core project schema declares is listed below, and the three language-tag keys carry `LANGUAGE_TAG_PATTERN`.

**`$id`:** `https://jxsuite.com/schema/project/v1`

Validates `project.json` files. Its properties are `projectConfigSchema.properties` (`packages/schema/defs/project-config.schema.ts`), which the core fragment `schemas/project.core.schema.json` shares (extensions.md §5.1):

- `$schema` — the editor binding to the generated per-project entry document, conventionally `./project.schema.json`; `jx validate` reads that file from the project root whatever this says (extensions.md §5.2, §5.4)
- `name`, `url` — project metadata
- `defaults` — default page settings (`layout`, `lang`, `charset`, `dir`, `shadow`, `format`)
- `$head` — global `<head>` entries
- `$elements` — global custom element dependencies
- `$defs` — project-wide JSON Schema type definitions (site-architecture.md §3.1)
- `imports` — global prototype-to-path import map
- `env` — the environment variables the project's server code reads, each a `value` or `secret: true`, never both (extensions.md §13.2)
- `extensions` — the extension packages the project enables (extensions.md §3)
- `$media` — named media breakpoints
- `style` — global CSS styles
- `state` — site-wide reactive state
- `redirects` — static redirect and rewrite rules; a redirect's status is one of `REDIRECT_STATUSES` (site-architecture.md §11.3)
- `i18n` — internationalization (`defaultLocale`, `locales`, `routing`, `origins`), site-architecture.md §13.2 and §13.8
- `images` — image optimization, the `ImageConfig` definition (site-architecture.md §9.2)
- `copy` — declarative file copy map, project-relative source to `outDir`-relative destination
- `build` — build configuration (`outDir`, `trailingSlash`, `adapter`, `sitemap`, `headers`, `deploy`, `format`); `format` is reserved and unused (site-architecture.md §14.1.1), and `headers` is site-architecture.md §14.3
- `manifest` — the Web App Manifest; absent means none (site-architecture.md §14.5)
- `securityTxt` — the RFC 9116 `security.txt` (site-architecture.md §14.5)
- `serviceWorker` — the service worker, where `false` emits the tombstone that removes one (site-architecture.md §14.6)

**Extension sections are not core keys.** The schema declares no top-level `additionalProperties`, so a section an extension contributes (extensions.md §3.1) is an opaque key here: content collections are the parser extension's `content` section (parser.md §9, `extensions/parser/schemas/project.fragment.schema.json`), and every other first-party section (the connector's `connections` and `data`, `auth`, `search`, `feed`) arrives the same way. The generated entry document closes the composition with `unevaluatedProperties: false` (extensions.md §5.2), which is where an unknown key fails `jx validate`.

Every top-level key carries a `description` (for `images`, on the `ImageConfig` definition it references), and a test holds the list above to the declared keys in both directions, sub-key lists included.

**Language-tag keys carry a `pattern`.** `i18n.defaultLocale`, `i18n.locales[]` and `securityTxt.preferredLanguages[]` are all BCP 47 tags, and all three are validated at author time against `LANGUAGE_TAG_PATTERN` — one exported constant in `packages/schema/src/locale.ts`, so the schema and the build read the same source.

The pattern is deliberately looser than the build's `Intl.Locale` parse, and the direction of that inequality is the contract: **the pattern accepts every tag the build accepts**, so a project that compiles can never fail `jx validate`. It catches the class of mistake an author makes — an underscore for a hyphen, an empty subtag, a one-letter primary language — and leaves subtag ordering and registry membership to the build, which is where a full RFC 5646 parse already lives. Neither side trims: surrounding whitespace is outside the pattern and the grammar alike, so `"en "` fails `jx validate` and the build rather than building as `en`. A test asserts the inequality against a corpus rather than restating it as prose.

### 3.3 Class Schema (`class-schema.json`)

**`$id`:** `https://jxsuite.com/schema/class/v1`

Validates `.class.json` files with:

- `$prototype: "Class"` (required), `title` (required)
- `extends` — base class (string or `$ref`)
- `$implementation` — path to JS module
- `$defs.parameters` — typed parameter schemas
- `$defs.returnTypes` — output type schemas
- `$defs.fields` — class fields with role, access, scope
- `$defs.constructor` — constructor definition
- `$defs.methods` — methods and accessors; the `role` enum covers `method`/`accessor` plus every static capability role hosts dispatch on (with a `timing` array): the format roles `parse`, `serialize`, `discover`, `load` and the admission-block roles `projectData`, `resolvePaths`, `lower`, `emit`, `mount`, `dialect`, `deploySchema`, `bindings`, `testConnection`. The enum is kept in lockstep with format-registry's `EXTENSION_CAPABILITIES` by the drift-guard test (`packages/schema/tests/class-schema-drift.test.ts`); see specs/extensions.md §8
- Admission blocks (specs/extensions.md §6): `format` (`extensions`, `mediaType`, `documentKinds`, `exportTarget`, `remote`), `project` (`key` required; `title`, `description`, `referenceable`), `server` (`basePath` required; `order`, `module`), and `connector` (`provider` + `kind` required; `local`, `module`, open for provider extras)
- `$studio` — studio control-surface hints (modes, documentMode, newFileTemplate, element/nesting constraints)

### 3.4 I-JSON at the Parse Boundary

> **Status: Implemented.** `ijson.ts`, enforced by `parse.ts` for every document, project config and class definition, at every reader listed below.

`JSON.parse` accepts documents that mean something other than what they say, and RFC 7493 names the two that matter here:

- **A repeated name** (§2.3). `JSON.parse` keeps the last and says nothing, so a document with two `state` keys — a bad merge, most often — loses the first one's contents silently.
- **An integer outside what a double holds** (§2.2). `9007199254740993` parses as `9007199254740992`, and the next serialization writes the wrong number back to disk. The spelling does not matter: `12345678901234567890e0` is rounded as its plain form is.

Both are **parse failures**, not warnings. They are silent data loss, and neither has a reading under which the author got what they wrote. The whole repository — 375 JSON documents — was already clean when this landed, so the rule rejects mistakes rather than existing work.

This matters more in Jx than it would elsewhere. A Jx document does not stay JSON: it round-trips through markdown frontmatter (`parser.md`) and through a Yjs CRDT (`collab.md`), and each crossing rebuilds the object from the **parsed value**. Whatever `JSON.parse` discarded at the boundary is discarded for good, and the file the author reopens is not the file they wrote.

Detection is a scan of the source text rather than a `JSON.parse` reviver, because by the time a reviver runs the duplicate is already gone. **Fractions are never judged**: `0.1` is not exactly representable either, so flagging them would flag most real documents while saying nothing about whether the author's value survived. A literal is a fraction when its value is not an integer, however it is written, so `1.5e3` is judged and `1e21`, written back as `1e+21`, passes. A literal outside a double's range fails in any spelling: `1e400`, RFC 7493's own example, becomes `Infinity`, and the next serialization writes `null`.

**Every reader crosses it.** The boundary is `@jxsuite/schema/parse`: `parseJxDocument`, `parseProjectConfig` and `parseClassDef`, and `parseJson` for a reader that accepts any JSON value; `parseJsonDocument` (§2) crosses it before it records a layout. Whatever turns the text of a Jx document, a `project.json` or a `.class.json` into a value it builds, renders, validates, edits or serves reads it through the boundary: the build, `jx validate`, Studio, the dev server, the desktop app's session and the runtime's fetch of a document or a class definition. A reader answers a boundary failure as it answers text that is not JSON, except `jx validate`, which reports either as an issue naming the file and checks the rest.

Four inputs are not required to cross it. A data file (under `data/`, a content collection entry, a `$paths` source) belongs to its loader, and its values become URLs and text; a reader that writes one back from its parsed value, as Studio does with any JSON file it opens, reads it through the boundary all the same. A document a format extension's own `parse` produces is that extension's (§7). A starter's `project.json` re-stamped by `@jxsuite/create` is repository content `jx validate` already judges. A value parsed once and handed on is not read again, and a backend outside this repository owes Studio a configuration read through the same boundary.

### 3.5 Unicode Normalization at the Parse Boundary

> **Status: Implemented.** `parse.ts` puts every key and every string value into NFC, for documents, project configs and class definitions alike, at every reader §3.4 lists.

A state name is an **identifier**: declared as a key in `state`, referenced as `${state.état}` in a template and as `#/state/état` in a `$ref`. Typed on macOS it arrives decomposed (`e` + U+0301); typed on Windows, or pasted from most of the web, it arrives precomposed (U+00E9).

Those are two different JavaScript property names. A document whose declaration and reference were typed on different machines therefore **builds cleanly, emits a valid bundle, and renders nothing** — `state.état` is `undefined`, there is no error, and no search finds the problem because both spellings look identical in every editor. UAX #31 §R4 exists for this case, and NFC is the form the rest of the web platform assumes.

Two consequences are worth stating, because both look like overreach until the reason is given:

- **String values are normalized too, and that is not a content change.** Two canonically equivalent strings are the same text by UAX #15's own definition: a conforming renderer must display them identically and no process may distinguish them. It is also unavoidable — Jx has no syntactic boundary between content and code, since `"Café ${state.été}"` is one string carrying both, and normalizing "only identifier positions" would mean parsing every template to find them.
- **It runs on the parsed value, not on the source text.** `"état"` is pure ASCII until `JSON.parse` turns the escapes into a combining mark, so normalizing the text would miss exactly the documents a generator wrote.

NFC composes; it does not fold or strip. Scripts with no composed forms, CJK and emoji all survive byte for byte, and a test asserts it.

**Two keys that differ only by form are one name**, so an object holding both is a parse failure, as a repeated name is (§3.4): normalizing would otherwise keep the later and discard the first without a word. A key spelled `__proto__` is a parse failure too, because assigning it would set the new object's prototype and the value would silently stop being data.

Studio edits the composed document but writes a key or string the edit did not change in the form its file spelt it (`studio.md` §9.4), so opening and saving a decomposed file changes only the lines the edit reached. It is §3.4's boundary, crossed by every reader §3.4 lists, so Studio's canvas and collab room, `jx validate` and the dev server join a declaration and a reference typed in different forms as the build does. Text entering a document that is already open (an Inspector field, a paste) is normalized when the document is next read.

---

## 4. Generation Pipeline

> **Status: Partial.** `computeWebData` (`packages/schema/src/schema.ts`) extracts the non-obsolete tag names, the CSSOM camelCase names and the `EventHandler` names, but no per-element property set, so step 2 is half done. `runSchemaCli` composes and writes seven artifacts, not the three steps 5 and 6 name: `extension-manifest.schema.json` and `schemas/project.core.schema.json`, `project.fields.schema.json` and `document.paths.schema.json` as well.

1. Load web standards data from `@webref/css`, `@webref/elements`, `@webref/idl`
2. Extract HTML tag names and their valid properties
3. Extract CSS properties and convert to CSSOM camelCase
4. Extract DOM event handler names
5. Compose all three schemas
6. Write to `schema.json`, `project-schema.json`, `class-schema.json`

The component schema is regenerated when web standards packages are updated. The project and class schemas are static.

---

## 5. Output

Three JSON Schema 2020-12 documents:

```json
{ "$schema": "https://jxsuite.com/schema/v1" }
```

```json
{ "$schema": "https://jxsuite.com/schema/project/v1" }
```

```json
{ "$schema": "https://jxsuite.com/schema/class/v1" }
```

---

## 6. Dependencies

| Package            | Purpose                       |
| ------------------ | ----------------------------- |
| `@webref/css`      | CSS property definitions      |
| `@webref/elements` | HTML element definitions      |
| `@webref/idl`      | Web IDL interface definitions |

## 7. Standards Alignment

External standards this specification binds itself to. Vocabulary and cell grammar: [`standards.md`](./standards.md). `@webref/*` is a tooling package rather than a standard; what it carries are extracts of the specifications cited below.

| Standard                                                            | Class       | Binds  | Evidence                                                                                                                                                                                            | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------- | ----------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [JSON Schema 2020-12](https://json-schema.org/draft/2020-12/schema) | **Adopted** | §3, §5 | packages/schema/src/schema.ts, packages/schema/tests/schema.test.ts                                                                                                                                 | The emitted meta-schemas are conformant 2020-12, so any 2020-12 validator can check a Jx document as an instance. Jx is not a _dialect_: it declares no `$vocabulary`, and its reserved keywords are not JSON Schema vocabulary — a standards-only processor ignores them (spec.md §3.2).                                                                                                                                                                                                                                                       |
| [RFC 7493](https://www.rfc-editor.org/rfc/rfc7493)                  | **Subset**  | §3.4   | packages/schema/src/ijson.ts, packages/schema/tests/ijson.test.ts, packages/schema/tests/parse.test.ts, packages/schema/tests/json-layout.test.ts, packages/compiler/tests/validate-command.test.ts | The two constraints that are silent data loss, both parse failures at every reader §3.4 lists: duplicate names (§2.3), including two keys equal after normalization (§3.5), and integers a double cannot hold (§2.2) in any spelling, with any literal outside a double's range. Not enforced: the top-level-value and unpaired-surrogate rules, neither of which can lose an author's content the way these two do.                                                                                                                            |
| [WHATWG HTML](https://html.spec.whatwg.org/)                        | **Subset**  | §3, §4 | packages/schema/src/schema.ts                                                                                                                                                                       | Only the element and IDL-attribute inventories are used, extracted via `@webref/elements` and `@webref/idl` to build the `tagName` enumeration, the DOM property set and the `EventHandler` names. Nothing else of the standard is implemented here.                                                                                                                                                                                                                                                                                            |
| [CSSOM](https://www.w3.org/TR/cssom-1/)                             | **Subset**  | §3, §4 | packages/schema/src/schema.ts                                                                                                                                                                       | Only the camelCase IDL attribute names for CSS properties are used, to type the `style` object. Neither the object model nor its serialization rules are implemented.                                                                                                                                                                                                                                                                                                                                                                           |
| [BCP 47](https://www.rfc-editor.org/info/bcp47)                     | **Subset**  | §3.2   | packages/schema/src/locale.ts, packages/schema/defs/project-config.schema.ts, packages/schema/tests/locale.test.ts, packages/schema/tests/validate-project.test.ts                                  | `LANGUAGE_TAG_PATTERN` puts the separator and subtag-length rules into the schema, so `jx validate` refuses `en_US`, `en--US` and `e` exactly as the build does. Absent here: subtag ordering, the singleton rules, and registry membership — all of which stay with `Intl.Locale` at build time (`site-architecture.md` §13.2), and a test pins that the pattern accepts everything that parse accepts.                                                                                                                                        |
| [UAX #31](https://www.unicode.org/reports/tr31/)                    | **Subset**  | §3.5   | packages/schema/src/parse.ts, packages/schema/tests/parse.test.ts, packages/schema/tests/json-layout.test.ts                                                                                        | §R4 Equivalent Normalized Identifiers: every key and string value crosses the parse boundary in NFC, at every reader §3.4 lists, so a name typed decomposed and referenced precomposed is one identifier rather than two. Absent: §R1's identifier profiles — Jx restricts what a state name may contain no further than ECMAScript does, since the name becomes a property on the `state` proxy. A document arriving through a format extension's own `parse` capability rather than through this boundary is that extension's responsibility. |
| [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110)                  | **Subset**  | §3.2   | packages/schema/defs/project-config.schema.ts                                                                                                                                                       | `REDIRECT_STATUSES` enumerates the five §15.4 statuses a static host can express, and the compiler and the Studio grid both import it rather than declaring their own. A rewrite is a separate shape, not a sixth status — see site-architecture.md §11.3.                                                                                                                                                                                                                                                                                      |

## Changelog

- **0.5.0-draft** (2027-01-02) — §3.1: the built-in prototype list drops ReadableStream, which was never implemented, so a build that meets one fails as it does for any unknown name.
- **0.4.22-draft** (2026-12-22) — ExternalClassDef declares a Request's urlParams, a map of parameters or one reference, bound to the Request prototype alone.
- **0.4.21-draft** (2026-12-21) — §3.2: project.json gains the env key, the environment variables the project's server code reads (extensions.md §13.2).
- **0.4.20-draft** (2026-12-10) — §3.2 lists i18n.origins among the i18n block's sub-keys (site-architecture.md §13.8).
- **0.4.19-draft** (2026-12-04) — §3.4 judges an integer however it is spelt and any literal outside a double's range, §3.5 refuses two keys that differ only by normalization form, every reader of a Jx document, a project.json or a class definition crosses the parse boundary, and jx validate reports a file that fails it as an issue naming the file.
- **0.4.18-draft** (2026-12-04) — §3.1: ExternalClassDef declares FormData fields and Blob parts and type, each bound to its own prototype by an if/then on $prototype.
- **0.4.17-draft** (2026-12-04) — §3.2 lists every top-level key the core project schema declares with complete defaults, build and i18n sub-keys, points content collections at the parser extension's content section, and states that the core schema is open, every top-level key is described, and a test holds the list to the schema.
- **0.4.16-draft** (2026-12-04) — §3.3 lists the connector block's declared keys without serve, matching the class schema.
- **0.4.15-draft** (2026-12-04) — §3.2: the build refuses a language tag with surrounding whitespace instead of trimming it, so the pattern accepts every tag the build accepts, and the compiler keys its redirect policy by REDIRECT_STATUSES.
- **0.4.14-draft** (2026-11-15) — §2 the dynamic-tag model reads one or more sources under one operator, and a whole tag in parentheses as a source.
- **0.4.13-draft** (2026-11-13) — §2 exports dynamic-tag: a template expression read as a structured tag, or null outside the subset.
- **0.4.12-draft** (2026-10-27) — §2 inverseOf refuses a non-integer index and a set-key on a non-node; the structural-path helpers move into doc-ops.
- **0.4.11-draft** (2026-09-29) — Census against the code: §3.2, §3.4 and §3.5 re-marked Partial from Implemented because the project key list, padded language tags, the compiler's redirect table, exponent-form integers and the readers that bypass the parse boundary (Studio, jx validate) lag the text, and §3.1 and §4 marked Partial where the component schema and its generator diverge from it.
- **0.4.10-draft** (2026-09-29) — §2 exports doc-ops and json-layout; an op that cannot apply has no inverse, and a move into its own subtree is refused.
- **0.4.9-draft** (2026-09-02) — ArrayNamespace gains key, a $map/item pointer.
- **0.4.8-draft** (2026-08-16) — §3.5 documents, configs and class definitions cross the parse boundary in NFC (UAX #31 §R4).
- **0.4.7-draft** (2026-08-16) — §3.2 language-tag keys carry a BCP 47 pattern, so author-time and build-time agree; gap:bcp47-locale-validation closed.
- **0.4.6-draft** (2026-08-16) — §3.2 and §7: BCP 47 validation exists in the build; the schema is the half that still lacks it.
- **0.4.5-draft** (2026-08-15) — I-JSON enforced at the parse boundary: duplicate names and unrepresentable integers are parse failures (§3.4).
- **0.4.4-draft** (2026-08-15) — The class method role enum gains head (extensions.md §8.6).
- **0.4.3-draft** (2026-08-15) — §3.1 records the root fields the 0.4.2 entry described.
- **0.4.2-draft** (2026-08-15) — Document $lang, $dir and the previously undeclared $sitemap; defaults.dir; HeadEntry.textContent admits an object.
- **0.4.1-draft** (2026-08-15) — build.headers declares the response-header output (site-architecture.md §14.3).
- **0.4.0-draft** (2026-08-15) — redirects admits the object form the compiler and Studio already write, with an RFC 9110 status enum and a distinct rewrite shape; §3.2's redirect defect is resolved.
- **0.3.2-draft** (2026-08-15) — Add §7 Standards Alignment; §3.2 marked Partial — redirects and i18n do not describe what the rest of the platform reads.
- **0.3.1-draft** (2026-08-10) — §3.1 ElementTagName admits a TagExpression on ElementDef alone — a closed two-branch def whose every result $refs TagName, so the pattern is kept and the candidates stay enumerable; $head items are pinned to HeadEntry so a head tag cannot become choosable.
- **0.3.0-draft** (2026-08-09) — §3.1 TagName gains a pattern — a tag name is a name, never an expression, because no consumer evaluates one and each failed differently and silently; SwitchNode is admitted as a child under ChildrenValue (anyOf, so a switch child may still carry its container tagName); ExternalClassDef.filter widened to a union like sort, since one flat property set is shared by every $prototype and was overriding extension classes' own declared parameters.
- **0.2.8-draft** (2026-07-22) — Proper spec versioning (`05c12d47`).
- **0.2.7-draft** (2026-07-22) — Machine-readable spec status vocabulary + generated status page (`dd415a70`).
- **0.2.6-draft** (2026-07-22) — Align specs and docs with the bundled-schema validation contract (`53ead006`).
- **0.2.5-draft** (2026-06-10) — Consolidate markdown and csv handling to the parser package (`66ea8c35`).
- **0.2.4-draft** (2026-05-18) — Always emit worker.js for cloudflare (`5a69fd32`).
- **0.2.3-draft** (2026-05-15) — Provider-sepcific Site-Wide Bundling (`aa27e139`).
- **0.2.2-draft** (2026-04-23) — Site build (`85306923`).
- **0.2.1-draft** (2026-04-23) — Compiler cli + published site (`5dcda4b8`).
- **0.2.0-draft** (2026-04-22) — Consolidate project config schema and rename as such (`de9d0638`).
- **0.1.3-draft** (2026-04-20) — Text nodes support (`06914719`).
- **0.1.2-draft** (2026-04-16) — Landing site + working exports + release-it + linting (`b3861f9e`).
- **0.1.1-draft** (2026-04-15) — Rebrand to Jx / Jx Platform (`55a35cfd`).
- **0.1.0-draft** (2026-04-10) — Consolidate specs (`72fe8c92`).

---

_`@jxsuite/schema` Specification v0.5.0-draft_
