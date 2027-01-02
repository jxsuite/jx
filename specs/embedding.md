# Jx Embedding Specification

## Mounting Documents in an Imperative Host

**Version:** 0.1.18\
**Status:** Implemented\
**Updated:** 2026-12-10\
**License:** MIT

Companion to [spec.md](./spec.md) §4, §13 and §16. Defines how an application written in ordinary TypeScript hosts Jx documents: how it mounts one into a node it owns, how its own state and functions reach the document, how the document reaches back, and what a mount may configure for itself rather than for the page. Jx Studio's chrome is the first such host; a site that embeds a Jx component beside a foreign framework is the second.

---

## 1. Overview

> **Status: Implemented.** §2–§8 are implemented; `redefineElement` (§7) closed the last gap.

The interpreter's original entry point, `Jx(source, target)`, was written for a page that owns the whole document: it fetched, registered elements, seeded page-wide settings and appended. A host that renders many documents beside code of its own needs three things that entry point did not give:

1. **A disposer.** Every binding a render creates is a reactive effect. A host that removes a root without stopping them leaks every one.
2. **A way in and a way out.** The host's records and functions have to be readable and callable from a document, and a document has to be able to tell the host something happened, without either side importing the other.
3. **Configuration per mount, not per page.** `$media`, the reference base, where documents come from and which side effects to suppress are answers a shell gives differently for each root it hosts.

`mount()` is that entry point. `Jx()` is now defined in terms of it and keeps its contract.

## 2. The Mount Contract

> **Status: Implemented.**

### 2.1 `mount(doc, target, options)`

```ts
const handle = await mount(doc, target, {
  scope: { workspace, run, formatBinding }, // §3
  base: "jx-app:/surfaces/", // §5
  media: { "--md": "(min-width: 768px)" },
  resolver: (url) => bundled.get(url),
  signal: controller.signal,
  onNodeCreated: (el, path, def, state) => {},
});
handle.scope; // the live reactive scope
handle.root; // the rendered root, already appended to target
handle.elements; // ReadonlySet<string>: custom-element tags this render instantiated
handle.dispose(); // idempotent
```

`doc` is a document **object**. A host that holds a URL resolves it first with `resolve()`; a host that bundled its documents imports them as JSON and hands them over as they are (§6). `target` is any `ParentNode`; the root is appended, never replaced into it, so a host may mount several documents into one node.

The sequence is fixed: the host scope is validated (§3), the document's `$elements` are registered depth-first and its `$head` entries injected, the scope is built with the host's members merged in, the tree is rendered inside a detached effect scope, the root is appended, and `onMount` runs. `elements` is filled by the render itself, so a tag reached only through a `$switch` case or a mapped row that renders later is added when it renders.

Three further options serve a host that draws a document to be edited, and each is off unless named, so a mount without them renders exactly as before. `rowLimit` caps the rows any one mapped list draws, nested lists each for themselves; a negative or non-numeric value is ignored. `emptyRow(arrayDef, path)` is called for a mapped list that resolved to no items, and any return but `undefined` draws one row from it under a private key that a real row never reuses; the limit applies after it. `onListReconciled(path, { count, rendered, empty, nodes })` fires after every reconcile, where `count` is the items after filter and sort and before the limit, `rendered` includes the sample row, and `nodes` is the root node of each row that stands, in order. `replaceListRow(current, next, stop)` is exported beside `mount` for the same host: it puts `next` where the row node `current` stands and makes it that row's node, so the list moves it when the row is reused and removes it when the row goes, calling `stop` once then. The row keeps its key and its `$map` record, nothing is reconciled, the old node's effects are stopped, and the answer is `false`, with nothing touched, for a node that is no row's. `evaluateTemplateValue(template, scope)` is exported beside `mount` and answers the value a template string has in a scope, catching nothing and tracked by the calling effect.

### 2.2 Disposal

`dispose()` removes the root from its parent, then stops every effect the render created, then calls `onUnmount` if the document declares one and the root was ever attached. The root leaves first so that releasing each element's styles writes to nodes that are no longer in the document, which a browser does not have to re-style; it is also the order a component's own `onUnmount` sees, since that runs from `disconnectedCallback`. A keyed `$map` row and a `$switch` case are taken down in the same order. Rules the mount adopted into the document's stylesheet (spec.md §9.6) are released by the same scope, so `documentStyleText()` no longer reports them. Calling it twice is a no-op.

`signal` ties disposal to an `AbortSignal`. Aborting after the mount disposes it; a signal that is already aborted when `mount()` runs renders and then disposes without attaching, and `onMount` never runs.

The disposer belongs to this module's reactivity instance. A host MUST NOT wrap the render in an effect scope of its own copy of `@vue/reactivity`: scope collection is per module instance, so such a scope collects nothing and its `stop()` leaks every binding (spec.md §16.4, `runScoped`).

### 2.3 `Jx()`

`Jx(source, target, options)` resolves a URL or accepts an object, seeds the page-wide `$media` fallback from the document when it declares one, and mounts. It returns the scope, as it always has, and honours `options.signal`. Nothing that ran before continues to run differently; a page that owns its whole document loses nothing by staying on it.

### 2.4 What the node hooks report, and what they do not

`onNodeCreated` fires as the node is CREATED, before its properties, its style and its attributes are applied to it. The element the hook receives therefore carries none of its own bindings yet, and `def` is the raw template: an attribute the document wrote as `"part": "${state.which}"` reaches the hook as that literal string, and the element answers `null` when asked for it. A host that files nodes by `part` reads the DEFINITION for that reason, and can only key on a part written out — `attrOf` in `packages/studio/src/surfaces/pane-context.ts` is that reader, and it says at its definition site why it is not `element.getAttribute`. A host that must key on a bound value schedules a microtask and reads the element then; several Studio adapters do, and each states it where it does it. The ordering is a contract between two packages rather than an accident, so `packages/runtime/tests/runtime-canvas.test.ts` asserts it directly: the canvas stamper writes `data-jx-path` from inside the hook and the attribute walk that follows depends on finding it already there.

`onNodeMoved` reports the ROOT of a keyed row reused at a new index and nothing inside it, so a host that keeps a path on a row's descendants rewrites the row's part of those paths itself. An element that a templated string child spliced in (`spec.md` §8.4) is reported at the string's own index followed by the member's index in the array it resolved to, `[…, "children", i, j]`; that path names no node of the document, which holds a string there. A text node is never reported.

**There is no detach counterpart.** A row a keyed `$map` drops has its effect scope stopped and its node removed with nothing announced, and `dispose()` (§2.2) reports the MOUNT going away rather than any node inside it — `onUnmount` is the document's own hook, not the host's. So a host that adopted a node through `onNodeCreated` and must take it apart in a particular order owns that order itself: it keeps its own record of what it adopted and tears that down BEFORE the render removes the node, rather than being told afterwards. `disposeCell` in `packages/studio/src/panels/pane-grid.ts` is the worked example — three registrations released in one order, each step needing the one before it — and it argues that stating the order beats inheriting one, because a teardown driven by a framework's detach callback runs whenever that framework chose to call it.

## 3. Host Scope

> **Status: Implemented.**

`options.scope` is an object whose members are merged into the raw scope **before** the document's own `state` passes run. Any value is admitted: a `reactive()` record, a `ref`, a `computed`, a plain object, a function, a scalar.

- **A document `state` entry of the same name wins.** The document is the authority on what its scope contains; the host fills in what the document did not declare.
- **Keys beginning with `$` or `#` are refused** with a `TypeError` before anything renders. `$media` and `$map` are runtime vocabulary, `$`-prefixed names are the render's own locals, and `#`-prefixed entries are private state (spec.md §5.6).
- **A ref unwraps on read**, as it does for a `state` entry: `${state.count}` reads a host `ref(1)` as `1` and tracks it.
- **Tracking is per reactivity instance.** A host record is live inside a document only if it was made by the same `@vue/reactivity` module the runtime imports. A host that pins the same exact version and bundles once satisfies this; a second copy of the package silently does not.

Members are read through the scope proxy, so a host record handed in raw is returned proxied and a document's writes to it reach the host's object.

## 4. Host Functions and Events

> **Status: Implemented.**

### 4.1 Handler position

A handler that names a host function directly — `"onclick": { "$ref": "#/state/onPress" }` — receives `(scope, event)`, the contract every scope function has (spec.md §4.3). The host function sees the same proxy `mount()` returned.

### 4.2 Through `call`

A `call` expression (spec.md §19.4c) invokes a host function with its `value` operands as positional arguments, and with **the object that owns the pointer's last segment as its receiver**: `{ "$ref": "#/state/commands/run" }` calls `commands.run(...)` with `this` bound to `commands`, `#/state/run` binds the scope itself, `$map/item/fn` binds the item. This is what the compiled tier's lowering (`s.commands.run(...)`) has always done, so a method that reads `this` behaves alike in both tiers.

```json
{
  "onclick": {
    "$expression": {
      "operator": "call",
      "target": { "$ref": "#/state/commands/run" },
      "value": ["file.save", { "mode": "preview" }]
    }
  }
}
```

A bare object operand is a literal (spec.md §19.2), so an options bag passes through as written.

### 4.3 Events out

A `dispatchEvent` statement (spec.md §20.2) run **from an event** dispatches from that event's `currentTarget`, as before. A body run **without one** — a parameterised function invoked through `call`, a lifecycle hook — dispatches from the mount's root, or from the host element when the body belongs to a custom element. The host listens on the node it passed as `target`; a document that means to be heard sets `bubbles: true`.

```json
{
  "notify": {
    "$prototype": "Function",
    "parameters": ["what"],
    "body": [{ "dispatchEvent": "jx-notify", "detail": { "$ref": "$args/what" }, "bubbles": true }]
  }
}
```

## 5. Per-Mount Context

> **Status: Implemented.**

### 5.1 What a context carries

Every mount builds a context from its options and threads it through scope construction and rendering, where the module-level setters used to be read. The setters remain as the defaults a context inherits when an option is absent, so the canvas iframe and every existing direct caller are unchanged.

| Option                | Replaces                   | Reach                                                                                                                  |
| --------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `base`                | `location.href`            | `$ref` cases of a `$switch`, `$elements`, `$head`, `$src`, asset paths                                                 |
| `media`               | `setRootMedia()`           | the `$media` fallback for a document, and the components it renders, that declare `@--name` blocks but no own `$media` |
| `resolver`            | the shared fetch cache     | every document resolved for this mount: a `$switch` case, an `$elements` ref                                           |
| `skipServerFunctions` | `setSkipServerFunctions()` | `timing: "server"` entries of this mount's scopes                                                                      |
| `skipAutoRequests`    | `setSkipAutoRequests()`    | automatic `$prototype: "Request"` fetches of this mount's scopes                                                       |

`media` defaults to the document's own `$media` when it declares one, so a document that carries its breakpoints needs no option. A resolver hit is served for this mount and **never enters the shared cache**: two mounts may answer the same URL differently, and a later `resolve()` with no context still fetches.

### 5.2 What stays module-global

Four things are per realm by nature and are not in a context: the project's shadow default (`setShadowDefault("open" | "closed" | false)`, spec.md §16.6), which every element the realm defines reads when it connects and a component's own `$shadow` overrides, and which is per realm for the registry's reason; the custom-element registry (`customElements` is one per window, so `defineElement` is too, and with it `setProjectFormulas(projectState | null)`, which names the project whose pure named formulas every component defined in the realm inherits, spec.md §13.4; a host that mounts documents of no project never calls it, and its components are exactly their documents), the `$src` module cache (an ES module namespace is one per specifier; a document's client script is one specifier per document, §6.3), and the canvas transposition switches (`setCanvasViewportTranspose`, `setCanvasDelinkAnchors`, `setCanvasDelinkPopovers`, `setCanvasLightComponents`, which renders every component in the light DOM whatever its shadow setting, `setCanvasAssetResolver`, `setStampPropBindings`), which exist for the Studio canvas iframe — a realm whose runtime instance serves exactly one document at a time. So does `setTemplateErrorHandler(handler | null)`: a template binding that throws renders empty and keeps listening (spec.md §6.1), and a host whose question is whether a document renders at all — Studio's render critic — installs a handler around one render to receive every such error, which otherwise reaches only a once-per-source console warning. `lookupsSettled()` answers once no lookup the runtime started is in flight (a dev-proxy class resolve, a `timing: "server"` call, or a `Request` whose fetch has begun), so such a host awaits it between `buildScope` and `renderNode`: its templates then read the data rather than the `null` before it, as they do in a build. A lookup can hang and `lookupsSettled()` waits for it, so bounding the wait is the host's job.

One more is per realm for the canvas iframe's reason, and is the third answer the two skip switches of §5.1 lack. They are all or nothing: a host either lets every `timing: "server"` call and every automatic `Request` run, on every scope it builds, or lets none. A host that draws one document over and over (Studio's canvas builds the scope again on every structural edit) needs each lookup to run once. `setRemoteLookupHandler(handler | null)` puts the host between the runtime and every remote lookup it would start. The handler is asked each time one would start, after the skip switches have had their say (a skipped entry, and a `manual` request, are never offered), and is told what the lookup is: its `kind` (`"request"` or `"server"`), the state `key` it is declared under, the `scope` it belongs to (a document's, or a component instance's), and its `request`, which is what it asks for with every binding resolved (a request's `method`, `url`, and `headers` and `body` where declared; a server function's `$src`, `$export`, `arguments`, and `$base` where the document has one). Two lookups that ask for the same thing hold equal `request` values, which is what a host keys a cache on. It is also handed `run`, which starts the lookup itself and answers with its promise. Its answer is one of three:

- `{ value }` is written to the entry at once, with nothing in flight, so a document drawn again shows its data with its first paint.
- A promise stands for the lookup: its value is written when it settles, and a rejection is the entry's failure exactly as the lookup's own would be (a request holds `{ error }`, a server function keeps its value and the failure is logged). A rejection named `AbortError` is no failure of either kind: it is how a host gives up a promise it handed out, and the entry is left as it is with nothing logged. Returning `run()` lets the lookup happen as it would have.
- `null` starts nothing, and the entry keeps the value it has.

A lookup started through `run` is the host's. It is not aborted when the binding that asked for it is torn down, since the host may be keeping the answer for the next one that asks; the runtime only declines to write an answer that arrives for a binding no longer there, or for a server call a later one has superseded. One call is not offered: a `timing: "server"` export of a module the host registered itself (§6), with no reactive argument, is called in process and awaited while the scope is built, and is the host's own act already.

The dev proxy's two settings are per realm too. `setResolveToken(token | null)` appends the token a loopback server gates `/__jx_resolve__` and `/__jx_server__` on (`server.md` §4.2), and `setResolveLocale(locale | null)` names the language every class the runtime resolves through `/__jx_resolve__` is asked for in: the body carries it as `$locale`, beside `$base`, and with null (the default) carries none, so a built site and a plain dev page post what they always did. A document whose path names a language is answered in that language by the backend whatever this says; the setting is for one whose path names none (a layout, a component), whose collections would otherwise be read in every language at once. The runtime only carries the tag; validating it against the project's declared locales is the backend's job. Studio's canvas sets it on every render from the author's working language (studio.md §20.6).

## 6. Preloading Bundled Documents and Modules

> **Status: Implemented.**

A host that ships its documents inside its own bundle imports each as an object: a `.jxn` file with `?document` through the plugin in `@jxsuite/schema/bun-plugin` (spec.md §23.2), a `.json` one as a JSON module. Two seams let such documents keep naming their dependencies by URL and by `$src` without a network:

- **`preloadDocument(url, doc)`** seeds the resolve cache under `url` and, when it parses as one, under its absolute form, so a `$elements` entry or a `$switch` case pointing at that URL resolves to the object the host already holds, and `defineElement("<url>")` dedupes on the same key it would have fetched. A custom scheme (`jx-ui:/components/jx-button.jxn`) is a valid base for relative references.
- **`preloadModule(specifier, namespace)`** seeds the `$src` module cache under the specifier as the document spells it. The host imports the sidecar itself — which is what lets a bundler see it — and registers the namespace; the document's `$src` then resolves exactly as it would have from the network. **Given a function instead of a namespace, the registration is lazy:** `preloadModule(specifier, () => import("./sidecar.ts"))` imports nothing until a document names the specifier, runs the loader once — two entries resolving the same sidecar in one tick share the one load — and caches the namespace; a load that rejects puts the loader back, so the next document to name it tries again rather than inheriting the failure. A namespace registered after a loader replaces it and the loader never runs. That is the shape for a host that can bundle a sidecar as its own chunk but should not pay for it on the chance: Studio's canvas frame registers every kit behaviour this way, so a page that draws no kit element loads none of them and a page that draws one loads only its own (ui.md §10).

`preloadModule` is also the only way a `timing: "server"` entry runs in process: for any specifier not registered here, the runtime calls the host's `/__jx_server__` proxy and never imports the module (spec.md §11.4).

Both are process-wide, like the caches they seed. A host that must serve one URL differently per mount uses `resolver` (§5) instead.

Only a success is cached. A fetch that fails, answers a non-2xx status, answers HTML, or does not parse leaves no entry in the resolve cache, and a `defineElement("<url>")` that fails at any step releases its claim on the URL, so the next request for it tries again instead of replaying the failure, or returning with nothing defined, for the life of the realm. A host whose documents change under it (an editor reading a project from disk) drops what the realm remembers about one URL with **`forgetSource(url)`**, under the URL as given and its absolute form, so the next `resolve` or `defineElement` of it reads it afresh. It does not unregister a tag already defined, since `customElements` cannot; a changed definition still goes through `redefineElement` (§7).

### 6.1 Reading a `.jxn` Reference

A site origin answers a `.jxn` file as JSON (`server.md`), so a page never needs a parser for it. A host that serves one as its text supplies the parser with `setDocumentParser(parseJxn)`, where `parseJxn` is from `@jxsuite/schema/jxn`, and Studio's canvas does this. The parser may answer a promise, so a host can load it when one turns up, as Studio's canvas does. It is a setting and not a lazy import in the core because a host that bundles the runtime into one file would inline that import and ship the parser to every reader. With no parser, a `.jxn` URL answered as anything but JSON is refused with an error naming that import. Like the custom-element registry, the parser is per realm.

### 6.2 TypeScript Function Bodies

A function body may be TypeScript (spec.md §23.1), and the runtime compiles every body through one seam rather than carrying a stripper. `setBodyEraser(eraseBody)`, with `eraseBody` from `@jxsuite/erase/browser`, installs one now, and every body goes through it, cached by its text. `setBodyEraserLoader(() => import(url))` names how to fetch one instead: `resolve()` and the fetch of a class definition, which already wait, check each body first and await the loader when one does not compile as JavaScript or holds a generic call, so a page with no typed body fetches nothing. The loader runs once, and a loader replaced while it loads installs nothing. A host builds `@jxsuite/erase/browser` as a file of its own beside the runtime; it imports no runtime, so the runtime the page already has is the one it is handed to. `prepareBodies(doc)` runs the same check for a host that renders a document it did not resolve, as Studio's canvas does before each render, and `pageShell` sets the loader when given `eraserUrl`. With neither, a typed body fails with an error naming the body and `setBodyEraser`.

### 6.3 TypeScript Modules and Document Scripts

> **Status: Implemented.** `setModuleLoader` in `@jxsuite/runtime`, `loadModule` in `@jxsuite/erase/browser`. Exercised by `packages/erase/tests/module-loader.test.ts` and `packages/runtime/tests/document-scripts.test.ts`.

A browser imports JavaScript from a URL, and a `$src` may name a `.ts` file or a document's own client script, which is text inside the document (spec.md §23.2). The runtime imports both through one seam and carries no loader of its own. `setModuleLoader(loadModule)`, with `loadModule` from `@jxsuite/erase/browser`, installs one now. A host that set `setBodyEraserLoader` (§6.2) needs no second call: the file that loader fetches carries `loadModule` beside `eraseBody`, the runtime fetches it when the first document with a client script, or the first `.ts` `$src`, is imported, and a page that has neither fetches nothing. `pageShell` given `eraserUrl` is therefore enough for both.

`loadModule(specifier, { base, resolveNpm, text })` answers the module's namespace. The specifier is a `jx-script:<address>#client` specifier or the URL of a `.ts` file; `base` is what a relative one, and a document's project path, resolves against; `resolveNpm` is what the host gave `setNpmModuleResolver`; and `text` is the module's text where the runtime already holds it, which it does for every document it read, so a document's script costs no second fetch and a document that was never at a URL can still run one. The loader fetches what it was not handed, erases the types, rewrites each import to an absolute URL, loads a relative `.ts` or `.jxn` import the same way, and imports the result from a `blob:` URL. It finds imports by reading the erased text with its strings and comments blanked rather than by parsing it again, so an `import()` whose argument is not a string literal is left as written.

Its limits are errors that name the modules: a cycle among loaded modules, a package import where no resolver was given, TypeScript that has to be compiled rather than erased, and a document with no client script. A page whose Content-Security-Policy refuses `blob:` in `script-src` cannot use it, and compiled output never needs it (spec.md §21.5). With no loader at all, a `.ts` `$src` is imported as written, which a host that transpiles what it serves still answers, and a document's script stops with an error naming the document and `setModuleLoader`.

**What `preloadModule` is given for a script.** The module cache is keyed by the specifier after qualification, so a host that bundles a document's client module itself registers it as `preloadModule("jx-script:<document URL>#client", namespace)`, the document's absolute URL being the address the runtime qualifies with when it reads the document from there. A module the host seeded stays the module when the document is read again with different text, because the host is then what says what the module is.

## 7. Redefinition

> **Status: Implemented.** `redefineElement(doc, base)` and `elementDefinition(tag)` in `@jxsuite/runtime`; the generated class reads its definition through the registry at connection. Exercised by `packages/runtime/tests/redefine.test.ts`.

A host that authors its own components live needs to replace an element definition after it was registered and re-mount the roots that used it. A host with a second realm — Studio's canvas frame — forwards the same call across its bridge (`redefineElement` in `canvas/iframe-protocol.ts`), and the instances already in that realm keep the old definition until its next render replaces them, which is why the host follows the message with a render. `customElements.define` is one-shot, so the runtime reads a definition through a registry at connection time rather than from the class's closure, and exposes `redefineElement(doc, base)`; `mount().elements` names which roots a redefinition touches, and `elementDefinition(tag)` answers what a tag renders from now.

The contract has three edges, each deliberate. An instance connected after the call renders the new definition; one already on the page keeps the definition it rendered — its bindings stay live against its own state — until it is re-mounted, because tearing a connected instance down underneath its host is the host's decision, not the runtime's. `observedAttributes` stays as first defined, because the platform freezes it with the class; a changed list is reported on the console and takes effect only in a fresh realm. A tag not yet defined is defined, so a host may use one call for both.

## 8. Security

> **Status: Implemented** as a stated property.

A mounted document runs with the host's privileges. Templates and inline bodies are compiled with `new Function` (spec.md §21.3), so a host page requires `'unsafe-eval'` in its Content Security Policy for as long as it hosts the interpreter, and a document is executable input to be trusted as a script would be (spec.md §21.4). Jx Studio's shell is such a host and states the requirement rather than working around it. Nothing in this specification adds a sink: the root is placed with `append()`, events are real `CustomEvent`s, and no host-supplied string is ever interpreted as markup.

## 9. Standards Alignment

External standards this specification binds itself to. Vocabulary and cell grammar: [`standards.md`](./standards.md). `@vue/reactivity` is a library and is prose in §3, not a row.

| Standard                                                                                  | Class       | Binds  | Evidence                                                                      | Note                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------- | ----------- | ------ | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [WHATWG DOM](https://dom.spec.whatwg.org/)                                                | **Subset**  | §2, §4 | packages/runtime/src/runtime.ts, packages/runtime/tests/mount.test.ts         | An `AbortSignal` drives disposal and `ParentNode.append()` places the root (§2); a body run without an event dispatches a real `CustomEvent` from that root (§4). Not offered: `AbortSignal.reason`, or teardown driven by a `MutationObserver` on removal. |
| [ECMA-262](https://ecma-international.org/publications-and-standards/standards/ecma-262/) | **Subset**  | §4     | packages/runtime/src/expression.ts, packages/runtime/tests/call-owner.test.ts | A `call` invokes its callee as `Function.prototype.apply` does, with the receiver the pointer's parent path names. Nothing else of the language's call forms (spread, `new`, tagged templates) is offered; the operator set stays closed (spec.md §19.4).   |
| [CSSOM](https://www.w3.org/TR/cssom-1/)                                                   | **Adopted** | §2     | packages/runtime/src/runtime.ts, packages/runtime/tests/mount.test.ts         | The rules a mount delivered through `document.adoptedStyleSheets` are released with its effect scope (§2.2). The delivery mechanism itself is spec.md §9.6.                                                                                                 |

## Changelog

- **0.1.18** (2026-12-10) — §5.2: setResolveLocale(locale | null) names the language the runtime's dev-proxy class resolves ask for, posted as $locale beside $base (none by default); setResolveToken is listed beside it as the other per-realm dev-proxy setting.
- **0.1.17** (2026-11-23) — Only a successful resolve is cached and a failed defineElement releases its URL; forgetSource(url) drops what the realm remembers about one document URL (§6).
- **0.1.16** (2026-11-15) — The project shadow default is a per-realm setting, set with setShadowDefault, and the canvas switches gain one that renders every component in the light DOM.
- **0.1.15** (2026-11-13) — setRemoteLookupHandler: a host answers each automatic Request and each timing server call itself, running it, answering from what it holds, or leaving it alone, and gives up a promise it handed out by rejecting it with an AbortError (§5.2).
- **0.1.14** (2026-11-13) — §2.1: onListReconciled also names the root node of each row that stands, and replaceListRow hands a mapped list a new root node for a row it has drawn.
- **0.1.13** (2026-11-13) — §5.2: setProjectFormulas names the project whose pure named formulas components in the realm inherit.
- **0.1.12** (2026-11-13) — §2.1 rowLimit, emptyRow, onListReconciled and evaluateTemplateValue; §2.4 onNodeMoved reports a row's root, and a spliced element's path.
- **0.1.11** (2026-11-13) — §6.3: setModuleLoader and loadModule import a .ts $src and a document's client script in the browser, with the loader's limits and the specifier preloadModule takes for a script.
- **0.1.10** (2026-11-11) — §6.2: setBodyEraser and setBodyEraserLoader, for a host whose documents have TypeScript function bodies.
- **0.1.9** (2026-11-07) — §6.1: setDocumentParser, for a host that serves a .jxn file as its text.
- **0.1.8** (2026-11-06) — §5.2: lookupsSettled() answers once no lookup is in flight, so a host checking a document renders against its data.
- **0.1.7** (2026-10-21) — §2.2: dispose() removes the root before it stops the render's effects and calls onUnmount, so style release writes to detached nodes; keyed $map rows and $switch cases are taken down in the same order.
- **0.1.6** (2026-10-17) — setTemplateErrorHandler routes throwing template bindings to a host for one render (§5.2).
- **0.1.5** (2026-10-11) — §6: preloadModule is the only way a server-timed entry runs in process.
- **0.1.4** (2026-09-11) — preloadModule accepts a loader: a lazy registration that imports on first use, once, shared by concurrent resolvers, and retried after a failed load (§6).
- **0.1.3** (2026-09-10) — §2.4 the node hooks: onNodeCreated fires before a node's bindings are applied, and there is no detach counterpart.
- **0.1.2** (2026-09-02) — A second realm forwards redefineElement across its bridge and re-renders (§7).
- **0.1.1** (2026-09-02) — redefineElement and elementDefinition: a definition is read through the registry at connection, so a host may replace it live (§7); every section is now implemented.
- **0.1.0-draft** (2026-09-02) — Initial release: mount() with dispose and AbortSignal, host scope, host functions through call, events out, per-mount context, preloadDocument and preloadModule.

---

_Jx Embedding Specification v0.1.18_
