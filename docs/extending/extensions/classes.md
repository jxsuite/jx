---
title: "Custom classes"
description: "Writing class descriptors as .class.json or .class.jxn: the class contract, implementations, admission blocks, host introspection and capabilities."
spec:
  - extensions.md#6
  - extensions.md#6.1
  - spec.md#12.3
  - spec.md#12.4
  - spec.md#22.7
  - compiler.md#5
  - compiler.md#5.4
code:
  - extensions/parser/src/Markdown.class.json
  - packages/schema/src/extension-registry.ts
  - packages/schema/defs/class-def.schema.ts
  - packages/compiler/src/targets/compile-class.ts
  - packages/compiler/src/site/external-class.ts
  - packages/server/src/class-schema.ts
  - packages/schema/src/jxn/class.ts
  - packages/schema/src/document-scripts.ts
  - packages/compiler/src/site/script-importer.ts
---

# Custom classes

An extension's classes are ordinary Jx `.class.json` descriptors: JSON Schema 2020-12 documents describing a class's constructor parameters, fields, and methods, plus an optional `$implementation` key pointing at the JavaScript module that implements it. Hosts read the descriptor to learn everything about the class; they import the implementation only to invoke it.

Each class named in the [manifest](/docs/extending/extensions/anatomy)'s `classes` map becomes a `$prototype`-visible name in any project that enables the extension. A page can then use it as state with no `$src`:

```json
{
  "state": {
    "about": { "$prototype": "Markdown", "src": "./content/about.md" }
  }
}
```

## A descriptor at a glance

The parser's `Markdown.class.json`, heavily abbreviated:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Markdown",
  "$prototype": "Class",
  "extends": "Object",
  "$implementation": "./markdown.js",
  "format": { "extensions": [".md"], "mediaType": "text/markdown", "…": "…" },
  "$defs": {
    "parameters": {
      "src": { "identifier": "src", "type": { "type": "string" } },
      "…": {}
    },
    "constructor": {
      "role": "constructor",
      "parameters": [{ "$ref": "#/$defs/parameters/src" }, "…"],
      "body": ["this.config = config;"]
    },
    "methods": {
      "resolve": { "role": "method", "scope": "instance", "identifier": "resolve" },
      "parse": { "role": "parse", "scope": "static", "timing": ["compiler", "server", "client"] },
      "serialize": { "role": "serialize", "scope": "static", "…": "…" },
      "…": {}
    }
  }
}
```

The `$defs` object is organized into well-known categories:

| Category      | Purpose                                                                                                                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parameters`  | Named, typed parameter schemas. Studio offers each as a key of the constructor's `config`, required when the constructor's `parameters` reference it and its `type` has no `default`; a method's `parameters` reference them to name its own |
| `fields`      | Fields: private through `access: "private"`, static through `scope: "static"`; an instance field takes the `config` key of the same name                                                                                                     |
| `constructor` | The constructor `body` and `superCall.arguments`                                                                                                                                                                                             |
| `methods`     | Methods, accessors (`role: "accessor"` with `getter` and `setter`), and static capability methods by `role`                                                                                                                                  |
| `returnTypes` | Named return-type schemas a method's `returnType` references                                                                                                                                                                                 |

## The external class contract

Every class, extension-shipped or project-local, satisfies the same runtime contract:

- **Constructor** receives a single `config` object containing all `state` properties except the reserved keywords (`$prototype`, `$src`, `$export`, `timing`, `default`, `description`). For the state entry above, `config` is `{ src: "./content/about.md" }`.
- **Value resolution** is checked in order: `instance.resolve()` (async, awaited) → `instance.value` (getter or property) → the instance itself.
- **Reactivity is optional**: implement `subscribe(callback)` / `unsubscribe()` and the runtime re-renders when you notify.

Methods declare their output shape with a JSON Schema in `returnType` (often a `$ref` into `$defs/returnTypes`). Tooling uses this to reason about a class without executing it. A `resolve` whose `returnType` is an array marks instances as valid sources for mapped iteration, so Studio offers the class in repeater pickers. Studio follows a `$ref` into `$defs/returnTypes`, accepts a nullable array, and gives a class that extends another its parent's `resolve` type when it declares none.

## `$implementation`

`$implementation` is resolved relative to the `.class.json` file and names the module exporting the class; the export is named by the descriptor's `title`. The parser ships TypeScript in `src/` and points `$implementation` at the built neighbor (`./markdown.js`).

When `$implementation` is **absent**, the class is self-contained: the compiler generates an ES class from the schema itself. Constructor (with `super()` support), private `#fields`, getters/setters, async methods, and the `extends` clause all come from the descriptor. A site build runs the generated class during the build for `timing: "compiler"`, so a small class needs no JavaScript file of its own, and ships it as a small generated module for `timing: "client"`. A self-contained class whose `extends` points at another `.class.json` is the exception: a site build stops and asks for an `$implementation`. Structured `body` statements are covered in [Functions](/docs/framework/concepts/functions).

## Writing a class in Jx Notation

A descriptor can also be a `.class.jxn` file. It reads to exactly the same descriptor, so everything on this page applies to it, and it can carry the class's TypeScript in the same file. Its first node is `class` with the class's name; every other node is a member of the descriptor, written the way a value is anywhere in [Jx Notation](/docs/framework/concepts/jxn-files):

```kdl
/- kdl-version 2
class Pager
description "Splits a list into pages"

script type=module timing=server #"""
    import { pageSize } from "./page-size.ts";

    export class Pager {
      size: number;
      constructor(config: { size?: number }) {
        this.size = config.size ?? pageSize;
      }
      resolve(): number {
        return this.size;
      }
    }
    """#
```

A class with no `$implementation` and a `script` is implemented by that script. The script must export a class named by the descriptor's `title`, and it can import files beside it, which are bundled with it. Write `timing=server` when the code must never reach a browser, for example when it reads an API key: the dev server runs it, and a site build refuses to ship that class to the browser. Leave `timing` out for a class that runs in the page.

Importing a class file imports its script, so one class's script can use another's exports (`import { sign } from "./Signing.class.jxn"`, or by the path a package exports it at), and a test imports it the same way once `@jxsuite/compiler/bun-plugin` is preloaded. A browser bundle refuses a `timing=server` class. A class with a script needs no `module` in its `server` or `connector` block: the deployed worker imports the script. `tsc` with `@jxsuite/content-mapper` checks the script, and every `.ts` file that imports the class sees its exports' types.

A manifest's `classes`, a state entry's `$src`, `imports` and `extends.$ref` all accept a `.class.jxn` path. `jx validate` checks it against the class schema, and `jx convert` moves it to `.class.json` and back.

## Admission blocks

A plain class with nothing but the contract above is a state prototype: construct, `resolve()`, done. A class additionally participates in **host dispatch** through one or more top-level admission blocks:

| Block       | Grants                                                                                      | Covered in                                                      |
| ----------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `format`    | File-extension dispatch: parsing, serialization, content discovery/loading, Studio editing. | [Custom formats](/docs/extending/extensions/formats)            |
| `project`   | Ownership of a project.json section: data loading, `$paths` resolution, Studio settings UI. | [Project sections](/docs/extending/extensions/project-sections) |
| `server`    | A mounted route subtree in the deployed-site worker and the dev server.                     | [Server mounts](/docs/extending/extensions/server)              |
| `connector` | A database connection provider: dialect, schema deploy, bindings, connection testing.       | [Connectors](/docs/extending/extensions/connectors)             |

`Markdown` carries a `format` block; the connector's `Data` class carries `project` **and** `server` (it owns the `data` section and mounts `/_jx/data`). Blocks compose freely on one class.

## How hosts introspect

Hosts follow a strict JSON-first contract, and the registry (`buildExtensionRegistry()` in `@jxsuite/schema/extension-registry`) implements it once for node and browser hosts:

1. Resolve each `extensions` entry to a package root; read the manifest named by its `"jx"` field; read each listed class file, `.class.json` or `.class.jxn`.
2. Detect participation via the admission blocks.
3. Find capabilities by scanning `$defs.methods` for well-known `role` values; the method's `identifier` (fallback: its key) names the static method.
4. To invoke: import `$implementation`, or the class's own module when it has one, take the export named by the class `title`, call `Export[identifier](...args)`.
5. Respect `timing`: if the host's environment is not listed, delegate to the dev server.

Step 4 is the only point where extension code runs in a host. Everything Studio shows comes from steps 1–3: settings forms, format icons, capability option UIs.

## Capability methods

Capabilities are the static methods step 3 discovers: `parse`, `load`, `projectData`, `mount`, `lower`, and the rest of the well-known roles. Their contract (timing, options-as-parameters, and the compile-away `lower` hook) is the subject of [Capability methods](/docs/extending/extensions/capabilities).

## Related

- [Capability methods](/docs/extending/extensions/capabilities): the static method contract in depth
- [Custom formats](/docs/extending/extensions/formats): the `format` admission block
- [Data prototypes](/docs/framework/concepts/data-prototypes): the built-in classes yours sit beside
- [Tutorial: a TOML format extension](/docs/extending/extensions/tutorial-toml-format): a full descriptor built from scratch
