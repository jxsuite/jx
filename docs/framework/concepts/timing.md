---
title: "Timing: client, server, compiler"
description: "Where Jx data entries resolve: in the browser, on the server across the RPC boundary, or at build time with values baked into the HTML."
spec:
  - spec.md#11.3
  - spec.md#11.4
  - compiler.md#6
  - spec.md#23.2
code:
  - packages/compiler/src/site/server-request.ts
  - packages/server/src/server-request.ts
  - packages/compiler/src/site/prototype-resolver.ts
  - packages/compiler/src/site/build-time-request.ts
---

# Timing: client, server, compiler

> **Studio writes this format for you.** The **Timing** field on a data source's editor ([Data sources](/docs/studio/logic/data-sources)) sets the values below, and this page documents what each one means.

The `timing` key on a state entry declares **where** its value is resolved. There are three values, and each moves the work to a different machine:

| Value        | When it resolves                                                           |
| ------------ | -------------------------------------------------------------------------- |
| `"client"`   | At runtime, in the visitor's browser (the default for a Web-API prototype) |
| `"server"`   | At runtime, on the server, called over an RPC boundary                     |
| `"compiler"` | At build time; the result is baked into the emitted HTML                   |

The smallest complete server-timed entry is a function that runs on the server, whose return value lands in state:

```json
{
  "state": {
    "metrics": {
      "$src": "./dashboard.server.js",
      "$export": "fetchMetrics",
      "timing": "server"
    }
  }
}
```

## Client

A Web-API [data prototype](/docs/framework/concepts/data-prototypes) (`Request`, `LocalStorage`, `IndexedDB`, …) with no `timing` is client-timed: it resolves in the visitor's browser. An external class, such as a content collection, is different; see [Leaving timing out](#leaving-timing-out).

## Server: the RPC function boundary

`timing: "server"` designates a cross-process function call. The entry names an async export in a server-side module via `$src` and `$export`, and no `$prototype` is used. The function receives `(args, env)`: the caller's arguments object, and the platform's environment bindings (Cloudflare Workers `env`, a Node `process.env` wrapper, …):

```js
export async function fetchMetrics(args, env) {
  const db = env.DB; // e.g. a Cloudflare D1 binding
  const { data } = await db.prepare("SELECT * FROM metrics").all();
  return data;
}
```

A function that needs no bindings simply ignores the second parameter.

A page, layout or component can also carry the server module itself, as a module script with `timing: "server"`, and name it with `$src: "#server"`. The function is the same function, with the same `(args, env)` signature:

```json
{
  "state": {
    "metrics": { "$src": "#server", "$export": "fetchMetrics", "timing": "server" }
  },
  "children": [
    {
      "tagName": "script",
      "attributes": { "type": "module" },
      "timing": "server",
      "textContent": "export async function fetchMetrics(args: { userId: string }, env: Env) {\n  return env.DB.prepare(\"SELECT * FROM metrics WHERE user = ?\").bind(args.userId).all();\n}\n"
    }
  ]
}
```

Server functions share one set of names across the site, so two documents that each export `fetchMetrics` fail the build, and the error names both. During development the dev server, the desktop app's backend and Live Preview run a server script from its document, and an edit to it answers without a restart. Live Preview leaves the server script out of every document it sends to the browser. A server script follows the same rules as a client one: see [Where a script runs](/docs/framework/concepts/functions#where-a-script-runs).

### Arguments

An optional `arguments` field passes named parameters as a single object rather than a positional list. Values may be static or reactive `$ref`s; any reactive value makes the call re-run when it changes:

```json
{
  "metrics": {
    "$src": "./dashboard.server.js",
    "$export": "fetchMetrics",
    "timing": "server",
    "arguments": {
      "userId": { "$ref": "#/state/userId" },
      "filter": "active"
    }
  }
}
```

### The security boundary

Server credentials stay in the server process. The `env` parameter gives the function its platform bindings (databases, KV namespaces, secrets, email workers), and none of it crosses to the client: the browser receives only the function's serialized return value.

:::doc-note
During development the runtime never requests a server module's source: every call runs server-side, on the dev server or in the desktop app's own backend, with your project's `.dev.vars` in `env`. Those servers still serve your project's files at their URLs, so keep secrets out of the module body and read them from `env` inside the function.
:::

## Server: a Request sent by the server

A `Request` marked `timing: "server"` is a call to another service written as data, with no module. The server sends it, so the API key in its headers never reaches the browser, and the page calls it the way it calls a server function:

```json
{
  "state": {
    "zip": "17601",
    "quote": {
      "$prototype": "Request",
      "timing": "server",
      "url": "https://api.example.com/v1/quotes?zip=${args.zip}",
      "headers": { "Authorization": "Bearer ${env.QUOTE_API_KEY}" },
      "arguments": { "zip": { "$ref": "#/state/zip" } },
      "pick": "/data/0"
    }
  }
}
```

Its templates read three things only:

| Template                      | Reads                                                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `${env.QUOTE_API_KEY}`        | A variable of the deployment's environment: a secret or a value you declared ([Environment variables](/docs/framework/site/environment)) |
| `${args.zip}`                 | An argument the entry declares in `arguments`; nothing else the browser sends is read                                                    |
| `${steps.token.access_token}` | The answer of an earlier step                                                                                                            |

`method` defaults to `GET`, or `POST` when there is a `body`. `body` is sent as JSON, or as a form with `"encoding": "form"`. `pick` is a JSON Pointer into the answer, and the entry holds what it names.

When a service wants a token first, send it as a step. Steps run in order before the request, and `cache` keeps a step's answer for that many seconds:

```json
"steps": {
  "token": {
    "url": "https://api.example.com/oauth2/token",
    "method": "POST",
    "headers": { "Authorization": "Basic ${env.CLIENT_CREDENTIALS}" },
    "cache": 3000
  }
},
"headers": { "Authorization": "Bearer ${steps.token.access_token}" }
```

The build checks each entry: a template naming anything else, or an argument in the URL's host, stops it. The browser can never choose where a secret is sent. If the service answers with an error, the entry keeps its last value and the route answers 502.

## Compiler

`timing: "compiler"` resolves the entry during the build. The result is baked into the emitted HTML and the entry is stripped from the shipped state, so visitors download the finished value rather than the machinery that produced it. This is the natural timing for content that changes only when you rebuild, and the content prototypes (`MarkdownFile`, `MarkdownCollection`, `ContentCollection`) use it by design:

```json
{
  "posts": {
    "$prototype": "MarkdownCollection",
    "src": "./content/posts/*.md",
    "timing": "compiler"
  }
}
```

A `Request` can be build-time data too. With `timing: "compiler"`, the build fetches it once, bakes the response into the page and ships no fetch:

```json
{
  "releases": {
    "$prototype": "Request",
    "url": "https://api.example.com/releases",
    "timing": "compiler"
  }
}
```

The URL must be absolute, because there is no page address during a build, and it may use `${…}` or a `$ref` over build-time values such as `$page.params`. `urlParams` is added to it the same way the browser adds it. If the request fails, answers with an error status, returns something other than JSON or takes longer than 30 seconds, the build stops and names the entry. No other Web-API prototype has a build-time value, so the build refuses one marked `"compiler"`. Studio's preview fetches the same entry live, in the browser.

## Leaving timing out

What an entry without `timing` does depends on what it names:

- A Web-API data prototype resolves in the browser, as `"client"`.
- An external class (a content collection, or your own `.class.json`) resolves during the build, as `"compiler"` does, and the page also keeps its value as state, so code running in the browser can still read it. Write `"compiler"` when only the HTML reads the value: the entry is dropped after the build and the page can ship no JavaScript. Write `"client"` when the class has to run in the visitor's browser.
- Studio's canvas and preview have no build, so they resolve every entry while they show the page, whatever its `timing`.

## How it works

For each `timing: "server"` entry, the [compiler](/docs/framework/build) emits two artifacts. On the client it emits a `POST` to `/_jx/server/<export>` (under the [deployment base](/docs/framework/site/deployment#serving-from-a-subfolder) when the site has one), whose JSON body is the entry's `arguments`. A top-level `$ref` argument is read from `#/state/`, `parent#/`, `window#/` or `document#/`, and any other scheme fails the build. The entry is `null` until a call answers, and then holds the parsed response. When an argument is a `$ref` the call runs in an effect, so a change calls again and the answer to a superseded call is dropped. A failed call keeps the entry's last value and logs the error to the console. A page calls when its module loads, and a custom element calls from `connectedCallback`, after its props are merged, and stops when it disconnects. On the server it emits a route in the site worker that imports the export from `$src` and answers with the function's return value as JSON, or `{ ok: false, error: "Server error" }` with status 500 when it throws. What it threw goes to the worker's log and is not sent to the browser, because an error message often quotes a query, a secret's name or an upstream host. To tell the caller something, return it.

When `build.adapter` is set in the project file, every server entry a page, its layouts, the project file's `state` or a component declares is collected and bundled into a single worker, one route per export name (`dist/worker.js`, or `dist/_worker.js` plus a `_routes.json` on Cloudflare Pages; see [Build output and adapters](/docs/framework/site/deployment#what-the-worker-serves)). Without an adapter the build stops with an error naming each server entry and the file declaring it, because a static deployment has nothing to run them on. During development the [dev server](/docs/framework/build/dev-server) stands in for the worker: on a site project it answers the same `/_jx/server/<export>` route from the entries the last build collected, with your `.dev.vars` merged into `env`.

An extension can call a server function too, without a browser: the worker and the dev server hand every server entry to the extension mounts by its state key, so a payment connection's `on` hook runs one when a payment goes through (see [Send a confirmation](/docs/framework/site/commerce#send-a-confirmation)).

Compiler-timed entries never produce runtime artifacts at all. The site build resolves them, bakes the values into the static HTML, and strips the entries from the document. In a component, the value becomes the component's starting state, so it ships inside the component's module. An entry the build cannot resolve stops the build with an error naming it.

An external class with `timing: "client"` is built into a module the page loads. The page waits for the class's value before it hydrates, and a component waits before its first draw, so a template can read the value without guarding against `null` first. See [How compilation works](/docs/framework/build#dynamic-pages).

## Rules

- With no `timing`, a Web-API data prototype resolves in the browser and an external class resolves during the build.
- A server function uses `$src` + `$export` with **no** `$prototype`, and the export must be an async named export.
- A server `Request` is served under its state key, which must be an identifier. Its `url` is absolute, and its templates read only `env`, `args` and `steps`.
- The server function's signature is `(args, env)`; `arguments` is one named-values object.
- A reactive `$ref` in `arguments` makes the RPC call reactive.
- `env` and everything reachable through it stay server-side; only the return value is serialized to the browser.
- In a built site, a relative `$src` resolves against the file that declares the entry (a page, layout, component or the project file). Studio's preview still resolves a layout's or the project file's against the page it renders, so such an entry may not answer there.
- An export name means one function across the whole site: two modules exporting the same name stop the build.
- `timing: "compiler"` values are fixed at build time, so rebuild the site to refresh them.
- `timing: "compiler"` works for an external class and for a `Request`; the build refuses it on any other Web-API prototype.

## Related

- [Data prototypes](/docs/framework/concepts/data-prototypes): the entries `timing` applies to
- [Functions and modules](/docs/framework/concepts/functions): client-side functions by contrast
- [The build](/docs/framework/build): where server bundling and baking happen
- [Dev server](/docs/framework/build/dev-server): server timing during development
- [Data sources in Studio](/docs/studio/logic/data-sources): the Timing field in the editor
