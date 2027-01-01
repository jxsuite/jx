---
title: "Data prototypes"
description: "The $prototype model in Jx: built-in Web-API data sources, content collections, external classes with .class.json, and import maps."
spec:
  - spec.md#11
  - spec.md#12
code:
  - packages/compiler/src/targets/builtin-prototypes.ts
  - packages/runtime/src/indexed-db.ts
  - packages/runtime/src/request-url.ts
---

# Data prototypes

> **Studio writes this format for you.** The source editors in the Data panel ([Data sources](/docs/studio/logic/data-sources)) generate these entries field by field, and this page documents the underlying model.

A `$prototype` entry declares where a state value comes from instead of what it is. The prototype names a class, whether a built-in Web-API wrapper, a content loader, or your own, and the entry's remaining keys are its configuration. The resolved value is reactive: when the source changes, everything bound to it updates.

The smallest complete data prototype is an HTTP request whose URL tracks another state value:

```json
{
  "state": {
    "userData": {
      "$prototype": "Request",
      "url": "/api/users",
      "urlParams": { "id": { "$ref": "#/state/userId" } },
      "method": "GET"
    }
  }
}
```

`urlParams` becomes the request's query string. Each key is a parameter, and its value may be a literal, a `$ref` or a `${…}` template; an array sends the parameter once per item. A `null` value leaves the parameter out, and an `undefined` one (a reference to something not set yet) holds the request until it has a value. `urlParams` may instead be one `$ref` to an object of parameters or to a query string, such as a `URLSearchParams` entry. The request fetches again whenever a value it reads changes, after any `debounce`.

## Built-in Web-API prototypes

These resolve automatically, with no imports or `$src`, and each maps to a genuine Web API:

- `Request`: HTTP fetch with reactive URL parameters, debouncing, and manual mode, or one fetch during the build with `timing: "compiler"`.
- `LocalStorage`: a persistent key-value entry that survives closing the browser.
- `SessionStorage`: the same, scoped to the visit.
- `Cookie`: a cookie with `maxAge`, `path`, `domain`, `secure`, and `sameSite`. Name it with the `__Host-` prefix and the rest is filled in for you: `Secure`, `Path=/`, and no `Domain`, which is what the browser requires of that name and refuses the cookie without. `SameSite: "none"` likewise implies `Secure`. There is no `expires`, because `maxAge` wins wherever both appear, and no `HttpOnly`, which a cookie written by the page could never read back. The cookie is written when the page loads, with the `default` if none is stored yet, and again on every change, in built pages as in the interpreter. A site that gates cookies on consent should not declare a `Cookie` entry before consent is given, because a visitor receives it on their first visit.
- `IndexedDB`: a browser database store with indexes. Once the database opens, `getStore(mode, options)` gives you the object store in a transaction of its own. Entries may name the same `database`: each gets its own `store`, including one you add after the site has visitors.
- `FormData`: form fields assembled for submission.
- `URLSearchParams`: a computed query string.
- `Set` / `Map`: reactive wrappers over the corresponding collections.
- `Blob`: binary data from parts and a MIME type.
- `Array`: a reactive array driving a [mapped list](/docs/framework/concepts/lists).

Field-level documentation for each source lives in [Data sources](/docs/studio/logic/data-sources). A storage entry is as small as:

```json
{
  "theme": { "$prototype": "LocalStorage", "key": "theme", "default": "light" }
}
```

In a component, the stored value is read once per instance, before its props arrive. A value the parent passes in for the same entry replaces it and is stored, on every load, so leave the prop out when the visitor's own choice should last. Where the browser refuses storage or cookies, the entry holds its `default`.

## Content prototypes

Content loaders come with the `@jxsuite/parser` extension: list it under `extensions` in `project.json`. They resolve at build time (`timing: "compiler"`; see [Timing](/docs/framework/concepts/timing)):

- `Markdown`: parses one `.md` file into frontmatter and a content tree.
- `MarkdownCollection`: globs and parses many `.md` files.
- `ContentCollection`: a schema-validated, multi-format content source.
- `ContentEntry`: a single entry within a collection.

```json
{
  "posts": {
    "$prototype": "MarkdownCollection",
    "src": "../content/posts/*.md",
    "timing": "compiler"
  }
}
```

With the extension listed, these names need no `$src` or `imports` entry. A relative `src` is read from the folder of the file that declares the entry, so the example above belongs to a page in `pages/`.

## External classes

Any other prototype name is an **external class**. Its `$src` must point to a class file, `.class.json` or [`.class.jxn`](/docs/extending/extensions/classes#writing-a-class-in-jx-notation): a JSON Schema document describing the class's parameters, fields, and methods, optionally delegating to a JS module via `$implementation`:

```json
{
  "forecast": {
    "$prototype": "WeatherForecast",
    "$src": "./lib/WeatherForecast.class.json",
    "location": "Lancaster, PA",
    "days": 5
  }
}
```

The class contract is small: the constructor receives one configuration object (the entry minus reserved keys), and the value resolves through `instance.resolve()` (async), then `instance.value`, then the instance itself. A class may also expose `subscribe`/`unsubscribe` for push updates, and its methods may declare a `returnType` schema so tooling knows, for example, that instances can feed mapped iteration. Authoring your own `.class.json` classes is covered in depth in the Extending section.

## Import maps

To avoid repeating `$src` on every entry, declare a top-level `imports` map from prototype names to `.class.json` paths:

```json
{
  "imports": {
    "WeatherForecast": "@acme/weather/WeatherForecast.class.json",
    "GeoLocation": "./lib/GeoLocation.class.json"
  },
  "state": {
    "forecast": { "$prototype": "WeatherForecast", "location": "Lancaster, PA" },
    "coords": { "$prototype": "GeoLocation", "address": "123 Main St" }
  }
}
```

`imports` in `site.json` cascade to every page; page-level entries win on collision, and an explicit `imports` entry may even override a built-in prototype mapping.

## How it works

The scope builder injects any import-mapped `$src`, constructs the class with the entry's configuration, and wraps the resolved value in a reactive reference automatically. Resolution order for `$src` is: explicit `$src` → page `imports` → site `imports` → built-in mappings → unknown-prototype warning. A `Request` reads its `url` and `urlParams` inside the fetch, so it fetches again when any state they reference changes. The `timing` field decides where resolution happens: in the browser, on the server, or at build time. See [Timing](/docs/framework/concepts/timing).

## Rules

- A non-Function `$src` **must** point to a `.class.json` or `.class.jxn` file. Direct `.js` sources are for `$prototype: "Function"` only (see [Functions and modules](/docs/framework/concepts/functions)).
- Reserved keys (`$prototype`, `$src`, `$export`, `timing`, `default`, `description`) are never passed to the constructor.
- Import-map values must end in `.class.json` or `.class.jxn`; anything else is warned about and skipped.
- An entry's own `$src` always beats the import map.
- Built-in prototypes need no `imports` entry and are unaffected by the map unless explicitly overridden.

## Related

- [Timing](/docs/framework/concepts/timing): client, server, and compiler resolution
- [State](/docs/framework/concepts/state): the grammar prototypes live inside
- [Lists](/docs/framework/concepts/lists): iterating over a source's resolved array
- [Reactivity](/docs/framework/concepts/reactivity): how resolved values propagate
- [Data sources in Studio](/docs/studio/logic/data-sources): every field, source by source
- [The Data panel in Studio](/docs/studio/logic/data): inspecting resolved values live
