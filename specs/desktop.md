# Jx Studio Desktop Architecture

## Platform Abstraction, Project Loading, and Component Scoping

**Version:** 0.8.22-draft\
**Status:** Partial\
**Updated:** 2027-01-02\
**License:** MIT

---

## Table of Contents

1. [Overview](#1-overview)
2. [Design Constraints](#2-design-constraints)
3. [Platform Abstraction Layer](#3-platform-abstraction-layer)
4. [Project Loading](#4-project-loading)
5. [Backend API Contract](#5-backend-api-contract)
6. [Component Scoping](#6-component-scoping)
7. [Desktop Application](#7-desktop-application)
8. [Chrome Development Mode](#8-chrome-development-mode)
9. [Launchers: the Electron Application](#9-launchers-the-electron-application)
10. [SaaS / Cloud Mode](#10-saas--cloud-mode)
11. [Implementation Roadmap](#11-implementation-roadmap)
12. [Standards Alignment](#12-standards-alignment)

---

## 1. Overview

Jx Studio is designed for three deployment targets that share a single core codebase:

| Target          | Runtime                        | Backend                       | Storage                   | Status                            |
| --------------- | ------------------------------ | ----------------------------- | ------------------------- | --------------------------------- |
| **Desktop app** | Electron + Node backend (§9.7) | Utility process (local)       | Filesystem                | macOS, Windows, Linux, NixOS      |
| **Snap**        | Electron + Node backend (§9.6) | Utility process (local)       | Filesystem                | Ubuntu, via the Snap Store (§9.6) |
| **Dev mode**    | Chrome                         | `@jxsuite/server` (localhost) | Filesystem via dev server | Active (Studio development)       |
| **SaaS/PaaS**   | Browser                        | Session gateway over git      | Git repository            | Shipped (see §10)                 |

### 1.1a Platform Strategy

The desktop runtime is chosen at **build time**, not runtime:

- **macOS, Windows, Linux (x64 and arm64)** → the Electron application of §9.7, packaged by electron-builder (§7): Electron is the root process and the backend runs on Electron's own Node as a utility process, so the application carries no second runtime.
- **NixOS** → the same application, built by Nix (§9.3), with nixpkgs Chromium kept as the site import's headless browser.
- **Snap Store (Ubuntu)** → the same Electron application, unpacked from electron-builder and confined in a strict snap (§9.6), with Canonical's Chromium copied in only as the site import's browser.

The studio package (`@jxsuite/studio`) contains all UI logic and is backend-agnostic. It communicates with its environment through a **Platform Abstraction Layer (PAL)** — an interface that each deployment target implements. The server package (`@jxsuite/server`) is one such implementation; the Electron application's Bun backend is another; a cloud API server is a third.

### 1.1 Relationship to Other Specs

- **[Studio Spec](studio.md)** — Defines the visual builder: canvas, layer tree, inspector, state model, keyboard shortcuts. This spec does not alter any of that.
- **[Site Architecture Spec](site-architecture.md)** — Defines project structure (`project.json`, `pages/`, `content/`, etc.), routing, layouts, content collections. This spec defines how Studio _discovers and opens_ those projects.
- **[Server Spec](server.md)** — Defines the `@jxsuite/server` dev server endpoints. This spec defines a backend API contract that the server must satisfy, and that other backends can also satisfy.

---

## 2. Design Constraints

### 2.1 Consistency

The UX and APIs must be consistent regardless of where the project lives. A user opening a project from the local filesystem, from a dev server, or from cloud storage should see the same file tree, the same component list, and the same editing experience. The underlying storage is an implementation detail hidden behind the PAL.

### 2.2 Modularity

The studio package is the heart of every deployment. It imports no platform-specific modules directly. Platform bindings are injected at startup via `registerPlatform()`. The server package is a flexible backend — not the only backend. Any service that implements the Backend API Contract (§5) is a valid backend.

### 2.3 Flexibility

Studio must run in Chrome during its own development (the current workflow). It must also run inside the desktop application's Electron window. And eventually inside a plain browser against a cloud API. No deployment target may require capabilities that break the others — platform-specific features (native dialogs, filesystem access) are accessed exclusively through the PAL.

---

## 3. Platform Abstraction Layer

The PAL is a plain JavaScript object conforming to a `StudioPlatform` interface. It is registered once at startup on `globalThis` (§3.3) and accessed through `getPlatform()`.

### 3.1 Interface

> **Status: Implemented.** The interface, its families and the path, byte, patch, `documentBaseUrl` and `assetSpace` rules ship (`packages/studio/src/types.ts`, `packages/desktop/src/backend/settings-store.ts`).

The canonical `StudioPlatform` interface is `packages/studio/src/types.ts` — roughly 70 members today. This spec deliberately does not duplicate it; the summary below names the member families and the model that governs them. The transport-level view of the same contract is the `STUDIO_ROUTES` table in `@jxsuite/protocol` (§5.1).

| Family                   | Representative members                                                                                                                                                                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Session / project**    | `id`, `projectRoot`, `activate`, `openProject?`, `openProjectPicker?`, `probeRootProject`, `createDestination`, `createProject`, `pickDirectory?`, `listStarters?`, `importSite?`, `listProjects?`, recent-projects persistence                             |
| **Filesystem**           | `listDirectory`, `readFile`, `readFileBytes?`, `writeFile`, `uploadFile`, `deleteFile`, `renameFile`, `findReferences?`, `listMediaStore?`, `mediaStoreFiles?`, `mediaStoreUpkeep?`, `createDirectory`, `locateFile`, `searchFiles`, `subscribeFileEvents?` |
| **Documents / formats**  | `discoverComponents`, `listFormats?`, `listExtensions?`, `listExtensionCatalog?`, `fetchProjectSchemas?`, `formatAction?`, `resolvePaths?`, `fetchPluginSchema`                                                                                             |
| **Packages**             | `listPackages`, `addPackage`, `removePackage`, `installDependencies?`, `packageVersions?`, `setPackageVersions?`, `warmPackages?`                                                                                                                           |
| **Git**                  | `gitStatus`, `gitCommit`, `gitPush`, `gitPull`, `gitDiff`, `gitCheckout`, `gitClone?`, `createPullRequest?`, …                                                                                                                                              |
| **Collab**               | `collab?` (realtime co-editing handle per document)                                                                                                                                                                                                         |
| **Data / secrets**       | `dataConnections?`, `dataRows?`, row CRUD, `dataPush?`, `listSecrets?`, `setSecrets?`                                                                                                                                                                       |
| **Publish / identity**   | `getUser?`, `getAccountStatus?`, `listRepos?`, `listRepoProjects?`, `importProject?`, `cfConnection?`, `cfConnect?`, `cfApi?`                                                                                                                               |
| **Site preview / build** | `previewSite?`, `setPreviewOverlay?`, `clearPreviewOverlay?`, `buildSite?` (specs/studio.md §10.1, §10.2)                                                                                                                                                   |
| **Code services / AI**   | `codeService` (§5.3), `resolveClass?`, `aiChatUrl`                                                                                                                                                                                                          |
| **Multi-window / shell** | `openProjectInNewWindow?`, `pickProject?`, `newWindow?`, `setWindowProject?`, `subscribeOpenDocument?`, `getProjectRoot?`, `getAppInfo?`, `getSettings?`, `patchSettings?`                                                                                  |
| **Canvas**               | `canvasUrl?`, `canvasUrlDeferred?`, `documentBaseUrl?`, `assetSpace?`, `assetCapabilities?`                                                                                                                                                                 |

**Every path across the PAL is project-relative, in both directions.** A caller passes `components/card.json`, and a member that reports paths reports them in that same space — including the refactor members, whose reports name files the sweep found. Where a backend speaks a different space, the adapter translates, and it translates in ONE direction only: an adapter that both prefixes a request and strips a prefix off the reply is asserting that the backend echoes its own input space, which is a property of a particular route rather than of the protocol. The dev server's own convention is stated in `server.md` §4.1.

**`readFile` decodes; `readFileBytes` does not, and the difference is not a convenience.** `readFile` answers a `string`, which means UTF-8, which means every byte sequence that is not valid UTF-8 is replaced with U+FFFD on the way through. That is invisible and irreversible: a JPEG read this way is not a damaged JPEG, it is a run of replacement characters no decoder will turn back into an image. So a caller that must DECODE a project file reads `readFileBytes` instead, and gets an `ArrayBuffer`.

**The `<img>` route is not an alternative wherever the shell and the project's files are different origins.** A preview `src` that resolves to another origin than the shell document TAINTS a canvas and `toBlob()` throws; and `server.md` §4.2 bans CORS outright, because the whole loopback containment rests on the browser refusing cross-origin reads. Bytes that arrive through the PAL become a same-origin `Blob`, so tainting stops being a hazard to work around and becomes one that cannot arise. The desktop application serves its shell and the project's files from one per-window loopback origin, so it does not meet the hazard itself, but a platform whose shell sits on a custom scheme or a shared editor origin does, and the RPC adapters carry the bytes base64-encoded for the same reason `uploadFile` accepts base64: their params and results are JSON, and a JPEG is not a string.

**User settings are written as PATCHES, never as the whole map.** `patchSettings({ set, remove })` must leave a key named by neither exactly as it found it, and answers with the store as it then stands. A whole-map write cannot express "change this one thing", so every writer implicitly claims the whole store: on the per-window launcher this spec once specified (§9.2), where each window was its own process with its own browser profile and therefore its own `localStorage`, a welcome window holding no settings overwrote the credentials another window had just stored — and a `settings.json` was left holding one key of the three its owner had configured. The rule also preserves keys the writing build does not know: one written by a newer version, or by hand. A backend applies the patch under a lock that spans the read and the write, so two concurrent patches compose rather than one overwriting the other.

**The lock spans processes, so a second launcher cannot lose an update.** `updateStore` in `packages/desktop/src/backend/user-store.ts`, which writes `settings.json` and `credentials.json` (§3.6), takes an exclusive lockfile beside the store, created only if absent, before the read and removes it after the atomic rename; within one process a promise chain orders its own writers first. Two processes share one configuration directory when a development checkout runs beside an installed application. A lockfile whose holder's process is gone, or which is older than any write takes (ten seconds), is broken rather than waited on, so a launcher that dies holding it delays the next patch by that bound at most. A patch that still cannot take the lock within fifteen seconds fails, and says so, rather than writing without it. What the lock cannot prevent is a holder that stalls past that bound and then finishes its write.

**The canvas needs project files at a URL, not behind `readFile`.** It renders in an iframe, and the renderer resolves a component `$ref` by fetching it, so a platform must be able to say where the project tree is served. `documentBaseUrl` is that declaration. It defaults to `<canvas origin>/<projectRoot>/`, which is already right for any backend serving the tree from its web root — the dev server and the desktop loopback both do, and both answer a `.jxn` document there as the JSON it parses to (`server.md` §3.4) — and **MUST** be set by a platform whose `projectRoot` is an identifier rather than a served path. It may be absolute or root-relative; a root-relative value is resolved against the canvas origin, because the canvas composes it as `new URL(path, base)` and a relative base throws rather than resolving — which fails the whole canvas MOUNT, not one fetch. A host that answers a missing file with a single-page fallback compounds a wrong base rather than exposing it: the shell arrives at HTTP 200, so the fetch succeeds and the failure surfaces from the JSON parser instead.

**A platform also declares what its ORIGIN answers.** `documentBaseUrl` says where the project tree is served; `assetSpace` says whether the canvas document's own origin serves the published SITE URL space as well. They are different questions, and only the first has a default that is usually right. A backend serving the tree from its web root answers both by construction — the dev server and the desktop loopback do, and declare nothing. A platform on a shared editor origin declares `assetSpace: "repo"` **together with** `documentBaseUrl`, and Studio then addresses every media reference as a project file under that base rather than as a site URL (`studio.md` §3.4). Neither declaration is discoverable: a single-page fallback answers a missing asset with the shell at HTTP 200, so there is nothing for the canvas to detect.

**A versioned URL under `documentBaseUrl` may be cached for good.** When a listing entry carries `version` (an opaque token for the file's bytes, absent whenever the backend cannot vouch for them), Studio requests that file as `<documentBaseUrl><encoded path>?v=<version>` (`studio.md` §3.4). A backend MAY answer it with an immutable cache lifetime (`Cache-Control: private, max-age=31536000, immutable`) only when `v` is a version it issued and it returns exactly the bytes that version names. A version is content-addressed, so this holds for an older version too: the URL means those bytes forever. A `v` the backend does not recognize (authored into the document by hand, say), and every unversioned URL, keeps the ordinary revalidating response. The cloud platform grants it in the session for the current version and serves any older one it still has cached straight from its blob cache. Because the browser keeps an immutable answer for good, an old versioned URL goes on yielding the old bytes after the file changes, so Studio — not the backend — keeps versions true: it drops a version as soon as it can no longer vouch for it (a file event, its own write, a gap in the event stream). An unversioned reference, an authored `v` included, is requested exactly as it always was. A backend that sets no `version` sees no versioned requests, which is the dev server and the desktop loopback today.

**Core vs. optional, and degradation.** Required members are the minimal backend every platform implements. Optional members (marked `?` in the interface) each back an optional protocol route; Studio feature-detects them and degrades gracefully when they are absent — hiding the corresponding UI or falling back to a client-side path. Each optional route's `degradation` note in `STUDIO_ROUTES` records exactly what turns off (e.g. no `collab` → Studio edits solo with file-level saves; no `importSite` → the New Project modal hides its Import tab).

**The converse holds too: an optional route need not be an interface member.** A route can exist purely so an adapter can serve the members it already has more cheaply, with nothing for Studio to feature-detect and no caller that knows it is there. `filesRead` (`POST /__studio/files/read`) is the first: the PAL keeps `readFile(path)` as the only text read, and an adapter whose backend is a network hop away coalesces the reads issued in one tick into one batch request itself (§10.1). Such a route's `degradation` is always the per-member route it stands in for (here, one `fileRead` per path), so a backend that omits it costs latency and nothing else, and an adapter that cannot reach it falls back without any caller noticing. Adding a member for it would have been the wrong trade: every caller that reads many files would have had to learn a second read API and its partial-answer rules, and every backend would have had to implement it to stay conformant, for a saving only remote backends need.

**Launcher-only extras are not interface members.** A platform may carry capabilities that only one shell can have — the desktop's `windowControls` is the one today: present when the Electron shell drew the window frameless, so the command bar draws the buttons and the drag region (§9.5). It deliberately stays **out** of `StudioPlatform`: Studio reaches it by feature-detecting `globalThis.__jxPlatform` against its own local shape (see `resize-edges.ts`, `surfaces/commandbar.ts`), which is what lets the same shell code run unchanged where it does not exist. The updater is not one of them at all: it lives in the Electron main process (§7.5) and reaches the page only as a line on the About screen. The consequence for adapter authors is that a factory annotated `(): StudioPlatform` **erases its own extras** — every caller, including its tests, then sees an object without them. Let the return type be inferred and assert conformance instead (`return platform satisfies StudioPlatform`), which also keeps the optional members the launcher does implement from reading as possibly-absent at the call site.

### 3.2 Types

The wire shapes the interface exchanges (`DirEntry`, `ComponentMeta`, `GitStatusResult`, `DataRowsQuery`, `StarterInfo`, …) live in `@jxsuite/protocol` and are re-exported from `packages/studio/src/types.ts`, so every backend serializes the same JSON the dev server does. Project configuration is the `ProjectConfig` type from `@jxsuite/schema/types` (the parsed `project.json`). `openProject()` resolves to `{ config, handle }`, where the handle is `{ root, name, projectConfig }` — `root` is a filesystem path locally and a project ID on cloud.

### 3.3 Registration

> **Status: Partial.** Registration and all three rules below ship: `registerPlatform` in `packages/studio/src/platform.ts`, the launcher signal in `packages/desktop/src/webview/boot.ts`, the build's refusal in `packages/desktop/scripts/pre-build-rpc.ts`, and `resolveDefaultPlatform` with `PlatformUnavailableError` in `packages/studio/src/platforms/default-platform.ts`. The packaged BACKEND is started and exercised in CI (`bun run smoke`, §7.2), and a launcher started with `JX_STUDIO_BOOT_PROBE` set to a path reports the requests its window's adapter sends (`packages/desktop/src/boot-probe.ts`, run by `bun run --cwd packages/desktop boot-probe electron`), but no CI job boots a packaged WINDOW on any OS yet to observe the desktop adapter register.

Registration lives in `packages/studio/src/platform.ts` and stores the adapter on `globalThis.__jxPlatform` — a global rather than a module-level variable, so a separate init bundle (e.g. the desktop `init.js`) can register the platform **before** the studio bundle loads, without needing to share module instances with it:

```typescript
// packages/studio/src/platform.ts
const g = globalThis as unknown as { __jxPlatform?: StudioPlatform };

export function registerPlatform(platform: StudioPlatform) {
  g.__jxPlatform = platform;
}

export function getPlatform() {
  if (!g.__jxPlatform) {
    throw new Error("No platform registered. Call registerPlatform() before starting Studio.");
  }
  return g.__jxPlatform;
}

export function hasPlatform() {
  return g.__jxPlatform != null;
}
```

Each deployment target either pre-registers its adapter before Studio initializes, or hands Studio a signal to build one itself. The desktop init bundle pre-registers the RPC-backed adapter on `__jxPlatform`.

**Where the init bundle is loaded from is a declared slot, not a string replace.** `studioShellHtml({ boot })` (studio.md §11.2) emits the module tags ahead of the studio entry. Both hosts used to obtain this by an exact-string `replace()` on the shipped `index.html`'s script tag; only the cloud's checked that the replace had matched, so a whitespace change upstream would have produced a packaged desktop app with no platform registered at all — which then self-registers the dev-server adapter and fetches `/__studio/*` against an origin no dev server is behind. The ordering constraint below is unchanged and is why `boot` is a list rather than a single hook. The cloud shell (the platform repo's `edit-init`) instead publishes a `window.__jxCloud` signal — the bound project, or `null` for the project-less hub — and lets the studio entry construct the adapter, so the cloud adapter (and the collab WebSocket client's `yjs` instance) lives **inside** the studio bundle rather than the shell; a second bundled `yjs` in the shell would break collab's cross-module `instanceof` checks. When nothing pre-registered, the studio entry resolves the default adapter: cloud when `__jxCloud` was signalled, the dev server only when the document declared **no** boot module and no launcher announced itself, and otherwise **none** (below):

```javascript
// Desktop (init bundle, loaded before studio.js) — announces itself FIRST, then pre-registers
import { bootLauncher } from "./boot"; // first import: publishes globalThis.__jxLauncher
import { createDesktopPlatform } from "./platform";
await bootLauncher({ create: createDesktopPlatform, hydrateGithubToken, launcher: "chromium" });

// Cloud shell (edit-init, loaded before studio.js) — publishes a signal, not an adapter
globalThis.__jxCloud = { project }; // project: CloudProject | null

// Studio entry (studio.ts) — build the default adapter when none was pre-registered
if (!hasPlatform()) {
  try {
    registerPlatform(resolveDefaultPlatform()); // cloud, dev server, or PlatformUnavailableError
  } catch (error) {
    if (error instanceof PlatformUnavailableError) await mountBootFailureTree(error.refusal);
    throw error; // §3.4: nothing below runs
  }
}
```

**A launcher that declared itself never falls back to the dev server.** The boot slot closed one way to reach the dev-server adapter inside a launcher; a boot module that throws is the other, and it shipped. Desktop 5.0.0 through 5.1.3 built an `init.js` that threw on import, because a module the bundler had inlined threw while it evaluated, so the shim's own body never ran, and `studio.js` (a separate module script) found nothing registered and built the dev-server adapter against an origin with no dev server behind it. Every window was an editor whose backend calls all failed: the New Project gallery offered only Start from scratch (the starters fetch is non-fatal), **Create Project** reported "Failed to fetch" verbatim, and **Browse…** opened Chromium's picker (its button says "Select"; the native dialog says "Open") and swallowed the failed lookup, so the Location never changed. Three rules now hold:

- **The build refuses the bundle.** `packages/desktop/scripts/pre-build-rpc.ts` rejects an `init.js` that lacks the launcher signal, and every build starts there: the Nix derivation, the checkout runners and `stage-app.ts` all run it.
- **A launcher announces itself before anything can throw.** `packages/desktop/src/webview/boot.ts` is the FIRST import of the launcher shim (`packages/desktop/src/webview/init.ts`), and its only runtime dependency is `@jxsuite/studio/platform`, so its body evaluates ahead of every other module the bundler inlines. It publishes `globalThis.__jxLauncher` (a `LauncherSignal`), records the first page `error` event on it (an import-time throw raises one), and `bootLauncher()` records the adapter factory's own throw.
- **The entry refuses rather than guesses.** `resolveDefaultPlatform()` throws `PlatformUnavailableError` when a launcher announced itself (this beats `__jxCloud`), when the document carries the `<meta name="jx-boot" content="launcher">` marker that `studioShellHtml` writes for a non-empty `boot` and no cloud signal arrived, or when the origin is `views:` or `file:`, which no dev server can serve. Studio then renders the §3.4 boot-failure state. A document with no boot module (the dev-server session, an embedder serving the HTTP protocol) keeps the fallback.

Nothing yet boots a packaged window in CI, so these rules are held by the build refusal, the resolver's unit tests, each shim's tests, and an end-to-end test that boots the studio entry under an announced launcher and asserts the failure state, no registered adapter, and no backend call.

### 3.4 Studio Startup Sequence

1. Platform adapter calls `registerPlatform(impl)`. If nothing registered and §3.3 refuses the default, Studio stops here and shows the **boot-failure state** in place of the window: a full-window alert saying Studio couldn't connect to its backend, the error the launcher recorded, the Studio bundle version and the launcher's name, with **Reload** and **Copy details**. Nothing is probed, no welcome state renders, and no backend route is called, so no dialog is reachable that cannot do its job.
2. Studio calls `loadProject()`:
   - If a project was previously open and the handle is still valid, reopen it
   - Otherwise, show the welcome state ("Open a project to get started")
3. When the user triggers "Open Project":
   - With `openProjectPicker: "repo-list"` (cloud), Studio shows its own repository picker over `listRepos`, `listRepoProjects` and `importProject` (write-access repositories only, and a project folder within the chosen one) and opens the choice through the recent-projects path — `openProject()` is never called
   - With a project already open on a platform that implements **both** `openProjectInNewWindow` and `pickProject`, Studio first asks **where** (§4.2a) and routes the answer
   - Otherwise Studio calls `getPlatform().openProject()` and the platform presents its native project opening flow
   - On success, Studio receives `{ config, handle }` and initializes the file tree

### 3.5 Leaving the Webview

The desktop adapter registers Studio's preview-navigation override (`@jxsuite/studio/preview-navigate`) so a page Studio opens outside itself goes to the **user's default browser** via an `openExternal` RPC, not to the editor's own window. `View: Open in Browser` (§9.5) exists to see the page behave like the deployed thing — routing, history, devtools — and an editor window is not that; navigating it would also replace the editor. The Publish workspace's links and the sign-in redirect (§3.6) use the same seam.

**Leaving the webview is one-way.** Nothing on this side can bring a browser tab back: no page can raise a background tab, and handing the OS opener a URL it already has open opens a DUPLICATE rather than switching to the existing one. That is why a live preview retargets its own tab over its reload channel (specs/studio.md §10.1) instead of asking the opener a second time, and why doing so reports where to look rather than pretending to raise anything.

The backend hands the URL to the desktop's own opener (`xdg-open`, `open`, `rundll32 url.dll,FileProtocolHandler`) as a single argument with no shell, and only for `http`, `https` and `mailto`. The scheme restriction is the point of having a list at all: an opener resolves a scheme to whatever handler the desktop registered for it, and the pages whose links arrive here are a project's own content. The backend is a Bun process, so it does this itself rather than asking Electron (`packages/desktop/src/backend/open-external.ts`).

Refusal is a **return value**, not an exception — `{ ok: false }` — because the opener can decline without anything going wrong. A caller that branches only on a rejection loses the click, which is what both platform adapters did before. On a genuine refusal Studio's own `window.open` default applies.

### 3.6 Signing In

> **Status: Implemented.** The loopback redirect, PKCE, the callback's exemption and the owner-only credential store ship (`packages/server/src/oauth-loopback.ts`, `packages/desktop/src/backend/github-signin.ts`, `packages/desktop/src/backend/credential-store.ts`). The webview is never handed the GitHub token: the `githubSignIn` request answers `{ stored }`, and Create GitHub Repository is the `githubCreateRepository` request, which calls the GitHub REST API from the Bun process (`packages/desktop/src/shared/rpc-schema.ts`, `packages/studio/src/github/github-publish.ts`).

The desktop signs in to a provider with the **loopback redirect** of [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) §7.3, protected by [PKCE](https://www.rfc-editor.org/rfc/rfc7636). The browser Studio keeps GitHub's device flow, and must: it has no loopback server to redirect to, and GitHub's device endpoints send no CORS headers, so the page cannot reach them either.

**The device flow is the wrong tool for a desktop app.** RFC 8628 designed it for clients that cannot show a browser or take typed input. A desktop app has both, and paying that price anyway means the user copies a code between two windows while the app polls a token endpoint on a timer.

Four properties are load-bearing, and each is a real attack or a real failure if dropped:

| Property                                                          | Why                                                                                                                         |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The redirect host is the literal `127.0.0.1`, never `localhost`   | §8.3 — a name resolves, and a `hosts` entry or a resolver answering `::1` sends the code somewhere the app is not listening |
| `S256`, never `plain`                                             | The code is the whole credential for a client with no secret; `plain` puts the verifier in the authorization request        |
| `state` is unguessable, single-use, and compared in constant time | Any local page can navigate a browser to the callback; without this the app adopts an attacker's account                    |
| The provider's page opens in the **user's own browser**           | §8.12 — an embedded webview can read what the user types into the provider's login form, and carries no existing session    |

**No client secret is sent.** A desktop app cannot keep one (§8.5): shipping it puts it in every copy of the binary, where it is a secret in name only. The PKCE verifier is what authenticates the exchange.

**The callback route is exempt from the project server's token gate, and only from that.** The provider redirects the user's browser to the `redirect_uri` it was given, and a page cannot append a secret to a URL it does not compose — a token gate there would make the flow impossible rather than safe. The Host check and Fetch Metadata still apply (§4.2 of `server.md`), and an IdP redirect is exactly the one cross-site shape the strict policy admits: a top-level GET document navigation. The callback page carries `Referrer-Policy: no-referrer`, because the authorization code is in that request's query string until it is exchanged.

**Where the token rests.** In the app's own config directory, in a file written owner-only (`0600`), **not** in `localStorage` and **not** in the settings store — the settings store is handed to the webview wholesale by `getSettings`. The RPC surface answers _whether_ a token exists, performs a sign-in, and makes the GitHub requests the webview needs; it never returns the token or the store. The limitation is stated rather than hidden: the file is plaintext, and another process running as the same user can read it. The OS keychain is the right answer and a native dependency per platform; this is strictly better than a browser storage entry and no better than that.

**Which store a credential belongs in** is decided by one question, and the two stores exist to answer it differently: **does the webview have to send this credential itself?** The GitHub token does not — the launcher's sign-in flow writes it and the launcher's own requests to GitHub read it — so it lives in `credentials.json` and the webview is never handed it. The AI provider key does: the browser sends it as `X-Api-Key` on every request to the proxy, so withholding it from the webview and then transmitting it from the webview would be the same trust boundary with more moving parts. It therefore stays in the settings store. Both files are written owner-only, so the property that actually protects a credential at rest — a copied profile, a backup, another account on the machine — does not depend on which one it is in.

**What the webview asks for is a verb, not a credential.** Each GitHub operation the webview needs is one launcher request that reads the token in the Bun process. `githubCreateRepository` takes a name, a description and a visibility (private unless the request says otherwise) and answers the new repository's clone and web URLs. A refusal is a return value, as in §3.5: `signed-out` when no token is stored (the request never starts a sign-in), `unreachable` when the request never reached GitHub, `refused` with GitHub's own message otherwise. `githubSignIn` answers only that a token is now stored. No request forwards an arbitrary path and body: that would hand script in the webview the token's whole `repo` scope under another name. The browser Studio has no launcher, so it keeps its device-flow token in `localStorage` and sends it itself.

---

## 4. Project Loading

### 4.1 The project.json Contract

A project is identified by its project file, `project.jxn` or `project.json` (`site-architecture.md` §2.3), and a search for one believes the name only if the content agrees (§4.6). The native picker offers both. This is the single point of entry for all deployment targets:

- **Desktop:** User selects `project.json` via native file dialog. The parent directory becomes the project root.
- **Dev server:** The window's `?project=` URL parameter names the folder containing `project.json` by its absolute path (§8.2). There is no picker.
- **Cloud:** User picks from a repository list (`openProjectPicker: "repo-list"` — GitHub repositories with write access, Jx-tagged repos first), then a **project folder** within it. Confirming runs `importProject({ owner, name, dir })`, which probes `project.json` in that folder and resolves the catalogue root key Studio navigates to.

The project folder is what lets a repository hold more than one project, or hold one below its root (a monorepo's `sites/marketing`): the folder holding `project.json` is the project root, exactly as the parent directory of the picked file is on the desktop. The picker's two steps:

| Step       | Source                                | Behaviour                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository | `listRepos`                           | A filter field over a `jx-listbox`, narrowed by name and, when the repositories span several accounts, by account. The filter's arrows move the active row; a row the caret only passes through is not scanned until it rests there (250 ms), and a clicked one is scanned at once                                                                                                                |
| Folder     | `listRepoProjects({ owner, name })`   | Every folder of the default branch holding a `project.json`, root first then shallowest, with the `name` each declares. The root is preselected when it is a project, otherwise the first folder. A **Project Folder** field drives the list (its arrows step through it) and accepts any folder, which is the answer when the scan reports `truncated` or the platform has no `listRepoProjects` |
| Confirm    | `importProject({ owner, name, dir })` | **Open** (or **Add**), Enter in either field, or a double-click on a repository holding exactly one project. Disabled until a repository is chosen and its folder is usable; a folder that climbs out of the repository (`..`) is refused in the field                                                                                                                                            |

A folder is canonical everywhere it is spelled: repository-relative, slash-separated, no leading, trailing or doubled slash, and `""` for the root (`packages/studio/src/utils/project-dir.ts`). It is part of the project's identity, so two spellings of one folder must never become two Recent rows or two sessions. On the cloud the root key, the editor URL and the session's revision all carry it in git's own `<rev>:<path>` notation, `owner/repo@main:sites/marketing` (§10.1).

What that list contains is bounded by the App's grant, not by the account's repositories, so the picker (both modes — Open Project and Add Existing Repository) also renders a **repository-access footer** built from `getAccountStatus()`:

| Affordance                | Source                      | Effect                                                                        |
| ------------------------- | --------------------------- | ----------------------------------------------------------------------------- |
| One link per installation | `installations[].manageUrl` | Opens that installation's repository-access settings on GitHub (new tab)      |
| "Another account…"        | `appInstallUrl`             | Installs the App on an account that has none                                  |
| Refresh                   | —                           | Re-runs `listRepos` + `getAccountStatus` in place, without closing the dialog |

The footer is omitted entirely when the status is unknown or nothing is linkable (a platform without `getAccountStatus`, a failed hydrate, or installations that report no `manageUrl` and no install URL) — Studio never renders a dead access link.

The `project.json` file is **required** for project-level features. Studio can still open individual `.json` files for standalone component editing (see §4.3).

### 4.2 Project Open Flow

Open Project is offered only by a host that can carry it out: one with `openProject()`, or with `openProjectPicker: "repo-list"` and the repository members behind it. The dev server has neither, because a dev-server window opens its project from the `?project=` URL parameter (§8.2), so the command, the welcome screen's action and the Files panel's button are all absent there rather than present and dead.

```
User clicks "Open Project"
        │
        ├─── openProjectPicker: "repo-list" (Cloud): Studio's repository picker
        │    → listRepos → write-access repos, Jx-tagged first → user picks
        │    → listRepoProjects → folders holding project.json → user picks one
        │    → importProject({ dir }) → { root } → opens via the recent-projects path
        │    (openProject() is never called)
        │
        ├─── A project is open AND the platform has openProjectInNewWindow + pickProject:
        │    ask WHERE first (§4.2a). "New Window" never reaches openProject().
        ▼
platform.openProject()
        │
        └─── Desktop: the shell's native open dialog (dialog.showOpenDialog), filtered to JSON
        │    → user picks project.json → read + parse → derive project root from parent dir
        │
        ▼
Returns { config, handle } or null
        │
        ▼
Studio initializes project state:
  - projectState.projectRoot = handle.root
  - projectState.projectConfig = config
  - projectState.isSiteProject = true
  - Load root directory listing
  - Load component registry
  - Auto-expand key directories (pages/, layouts/, components/)
  - Switch to Files tab
```

### 4.2a Where the Project Opens

> **Status: Implemented.**

A window holds one project, so opening another is a question with two answers, and Studio asks it whenever both are available: **This Window** or **New Window**, with the open project named in the prompt.

**The question is only asked where it can be honoured.** That takes two PAL members, not one:

| Member                   | What it provides                                                              |
| ------------------------ | ----------------------------------------------------------------------------- |
| `openProjectInNewWindow` | Somewhere else to open into                                                   |
| `pickProject`            | An answer to _which project_ that does not bind **this** window to the answer |

`openProject()` picks **and binds** — the platform re-roots the calling window's session as part of presenting its dialog. That is correct for This Window and unusable for New Window, where the asking window must be left exactly as it was. A platform with only `openProjectInNewWindow` cannot carry out either answer faithfully, so no choice is offered and Open Project behaves as it does with one window.

```
"New Window"
        │
        ▼
platform.pickProject()            → { root, name } | null   (binds nothing, anywhere)
        │                              │
        │                              └── null (cancelled): nothing opens, nothing is reported
        ▼
platform.openProjectInNewWindow(root)
        │
        ▼
Returns { focused }
        │
        ├─── focused: false — a window was created for the project; it loads the project itself
        │    and adds its own recent-projects entry
        │
        └─── focused: true — a window already had this project and was raised instead
        ▼
Studio reports what happened. The asking window's project, tabs and backend binding are untouched
on every branch above.
```

**The outcome is reported, never the intent.** The three results — opened here, opened in a new window, raised an existing window — are distinguishable, and a cancelled picker is silent. Announcing the chosen target instead produces reports of things that did not happen: "Opening the project in a new window…" over a dismissed file dialog, or over a window that merely came to the front.

**An empty window is its own verb.** `newWindow` opens a welcome window with no project, and it is the `view.newWindow` command (`Cmd/Ctrl+Shift+N`, gated on the same multi-window capability every member above is) — not a menu item. It was a menu item, and only a native application menu had it, so on a launcher whose window has no menu bar the member existed on the platform and could not be run. The macOS menu keeps the item and **claims no accelerator**: a chord with two owners fires twice, which is two welcome windows from one press.

### 4.3 Single File Mode

> **Status: Pending.** Current builds have no user-facing entry point into standalone single-file editing — Studio always opens a project (`project.json`), and documents open inside that project context. The `build.format: "single"` project option is reserved for this workflow but currently unused. The behavior below is the design target.

When a user opens an individual `.json` file (via "Open File" or by double-clicking in an already-open project tree), Studio enters **single file mode**:

- The canvas loads the document as a standalone component
- No project tree is shown (unless a project is already open)
- Components sidebar shows only components declared or imported by this file (see §6.1)
- File operations (save, etc.) operate on the individual file

Single file mode is the default when no project is loaded. It is also active within a project when editing an individual component — but the project context remains available.

### 4.4 State Shape

```javascript
// After opening a project:
projectState = {
  root: "/Users/alice/Sites/my-site", // Absolute path (local) or project ID (cloud)
  name: "My Site", // From project.json
  projectRoot: ".", // Relative path prefix for API calls
  isSiteProject: true,
  projectConfig: {/* parsed project.json */},
  dirs: new Map(), // Cached directory listings
  expanded: new Set(), // Expanded tree nodes
  selectedPath: null,
  searchQuery: "",
};
```

### 4.5 Project Create Flow

> **Status: Implemented.**

A new project is written **only** where the user said to put it, and its project file is a `project.jxn` (`site-architecture.md` §2.4). No backend picks a destination on its own, and none falls back to its own root — an unspecified destination is an error, not a default.

**A created project starts with one commit.** After `createProject` writes the files, the desktop and dev-server backends make the folder a git repository and commit them, so the first change has something to be reverted to. Env files (`.env`, `.env.*` except `.env.example`, `.dev.vars`, `.dev.vars.*`) are added to the project's `.gitignore` first. An imported project gets no commit. The first install of a created project writes `package-lock.json`, which is committed on its own as a second commit, but only while the first is still the project's sole commit, `package.json` is unchanged and the folder is inside no other repository; otherwise it is left as a change, silently. A folder that is already inside a repository is never committed to. A missing git or an unconfigured identity does not fail the create: the project is written without a commit, and adoption still initializes the repository (§4.5a).

**The wizard is two steps, and the second collects identity only.** Step 1 (_Choose a starting point_) offers the starter gallery — with one **Start from scratch** card at its end for the minimal scaffold — plus the Import and Agent sources on their own tabs. Step 2 (_Name your project_) collects the project name and the destination, and nothing else: the site's URL, its deployment adapter and its design tokens are project settings, editable for the life of the project, so they are not creation-time decisions. **Cancel is available on both steps**, alongside the underlay, `Escape` and the header close button.

`StudioPlatform.createDestination` declares which kind of destination the platform takes, and the New Project modal renders the matching fields on its Name step:

| `createDestination` | Platforms           | Fields collected                            | `createProject({ destination })`                             |
| ------------------- | ------------------- | ------------------------------------------- | ------------------------------------------------------------ |
| `"path"`            | Desktop, dev server | **Location** (absolute parent), folder name | `{ kind: "path", parent }` → project at `parent/<directory>` |
| `"repo"`            | Cloud               | **Owner**, **Repository**, **Visibility**   | `{ kind: "repo", owner, repo, private }`                     |

```
User fills the Parameters step (name, destination, slug)
        │
        ├─── createDestination: "path"
        │    Location field, prefilled by nothing — required.
        │    Browse… renders only when the platform implements pickDirectory()
        │      ├── Electron desktop: native dialog.showOpenDialog (the XDG desktop portal on Linux)
        │      └── Dev server: omitted — the path is typed (§8.2.1)
        │    null = the user cancelled → Location unchanged; a rejection → its message under Location
        │
        └─── createDestination: "repo"
             Owner picker over getAccountStatus().installations + listRepos() owners
             (free-text when neither is available), repository name, visibility
        ▼
platform.createProject({ …, destination })
        │
        ├─── Desktop: RPC → session refuses a non-"path" or relative destination,
        │    then scaffolds at resolve(destination.parent, directory)
        ├─── Dev server: POST /__studio/create-project → 400 without a destination;
        │    the parent is checked with assertCreatableParent (specs/server.md §4.2)
        └─── Cloud: POST /api/v1/projects { owner, repo, private, … } → the repo is
             created under the chosen account, never a server-side default
        ▼
Returns { root, config }, and the wizard adopts it itself (§4.5a) — no caller of
openNewProjectModal() is left responsible for opening what it created
```

### 4.5a Where the Created Project Opens

> **Status: Implemented.**

Unlike Open (§4.2a), New Project never asks. There is nothing to pick between — the window that already had a project keeps it, and the one just created gets a window of its own whenever `openProjectInNewWindow` is available; without it (single-window platforms) the new project replaces what this window was showing, exactly as Open does with one window.

**Desktop's `createProject` re-roots the calling window's own backend as a side effect of scaffolding** — git init (§4.5's "every created project is a git repository") has no explicit-root form of its own, so it runs through whatever this window's backend is currently bound to, and that has to be the new root for git init to apply to the right directory. This is fine when the window is about to show the new project too, but wrong the moment a DIFFERENT project was already showing here: the new-window flow above dedupes by asking the backend which window already has a root open, and thanks to the reroot that now reads as THIS window, even though its own UI still names the project it had before create ran.

`services/project-adoption.ts`'s `adoptCreatedProject` is what closes that gap, and every path that creates a project — the wizard and both AI bootstrap tools — runs through it:

```
initRepo(root)                    — git init, through this window's (just re-rooted) backend
        │
        ▼
A different project was already showing here, and openProjectInNewWindow exists?
        │
        ├─── No  → adopt(root) binds THIS window to root, exactly as Open's This Window does
        │
        └─── Yes → platform.setWindowProject(shownRoot) FIRST, restoring this window's backend
             to the project its UI still names — otherwise the dedupe above either hands
             root back to this same window or opens a second window while leaving this one
             silently bound to root
                    │
                    ▼
             adopt(root) → openRecentProject's own New Window branch: opens root in a window
             of its own, and this window's project, tabs and backend binding are untouched
```

The outcome is reported the same way §4.2a's is: `adopted` is `workspace.projectRoot === root`, and `openedElsewhere` distinguishes "opened, just not here" from a genuine failure — a caller that only checked `adopted` would otherwise report the ordinary new-window case as one.

A live preview under the fields shows the resolved destination (`/home/you/Sites/my-site`, or `acme/my-site`) before anything is written.

**Browse… is never a silent no-op.** `pickDirectory()` resolves `null` only when the user cancels; every other outcome that yields no path rejects with a sentence a person can act on, and the modal shows it in the destination fields' error slot, the same place a bad typed Location is reported, where typing a path clears it. The desktop adapter rejects when the RPC does (a timeout, a decode failure) or when the native dialog is unavailable in the build. `browseLocation` catches the rejection itself because the button is a fire-and-forget click: it used to have no `catch`, so a failure was an unhandled rejection with nothing on screen, and a picker that swallowed its failures into `null` looked exactly like a cancel.

**Every created project is a git repository.** A scaffold that is not under version control has no undo for its first destructive action, and nothing in the app says so. On the create path — every source, including Import and Agent — Studio therefore binds the backend to the new root (`activate`), reads `gitStatus`, and runs `gitInit` when the tree is not already a repository. It is skipped entirely on `createDestination: "repo"` platforms, where the project _is_ a repository by construction, and a git failure is reported without failing the create: the project that was written stays written.

**The obligation belongs to whatever creates the project, not to the wizard.** The assistant's bootstrap tools create projects too, and for a release only the wizard was keeping this promise — a project the agent scaffolded was not a repository and nothing said so. Both tools now run the same adoption sequence: version control, then the open flow, then a check that the workspace really moved, because the adopter reports its failures rather than raising them and a resolved promise is not proof of adoption.

**Import shares this destination, and hands it to the assistant.** The Import tab is one of the three New Project sources, so it collects the same Location field; the resolved absolute path reaches the backend as `ImportSiteOptions.directory`, and a relative directory arriving there means a caller skipped the field and is refused. The wizard no longer runs the pipeline: it gathers the URL, the crawl options, a model and a brief, then closes without having created anything, and the assistant runs the import as a tool call (`specs/ai.md` §3.5). That is what makes the run watchable and questionable — the wizard's progress log was destroyed at the moment a successful import handed off, taking every phase line and every warning with it. **Stop in the assistant aborts the run**, in place of the wizard's Cancel Import.

**How many breakpoints the project keeps is a decision the wizard makes explicit.** A real site declares as many as it has accumulated frameworks — nine is ordinary — and the importer used to keep every one, so an imported project opened with nine canvas sizes and nine columns in every style editor. Nobody authors against nine, and nobody chose these nine. The Import tab therefore offers three answers: keep a COUNT of them, evenly spaced across the widths the site declares (three by default); name the WIDTHS the project should have; or keep every one. The first two carry a rounding rule — nearest, down, or up — because it decides which DECLARED width backs a kept one, and the styles flip where the site says they do rather than where the author wishes they did. A width that is not kept is FOLDED into the kept one nearest it, so nothing the site expressed is discarded silently, and the run says which widths went where.

**What the import emits is a Jx project, not a transcription of the source.** Seven consequences are normative, and each was a defect before it was a rule:

- **The emitted `project.json` validates against the project's own generated schema.** That document closes its composition with `unevaluatedProperties: false` (extensions.md §5.2), so a key the core fragment does not declare is not a harmless extra — it fails the file, and Studio's Contexts editor validates the whole configuration before saving, which made the base width of an imported site uneditable. A description belongs in `$head`, where `@jxsuite/create` writes it and a browser reads it.
- **The source site's classes do not reach disk.** Every visual fact the pipeline emits comes from computed style, and the only CSS it writes is the `@font-face` rules it recovered; the original stylesheets are never emitted. A `class` attribute that survives therefore names rules that do not exist, in every page, layout and component a reader then edits around — and a class that happens to differ between two instances of one block would otherwise become a component prop nobody chose. The strip runs last, after componentization and after any AI naming pass, both of which legitimately read those names to choose a better one. This is not a claim that Jx is classless: `className` remains a first-class element property (`specs/spec.md` §8.1) and the compiler still emits generated classes for nested style rules (`specs/spec.md` §9.2).
- **One file per responsive image family reaches disk.** A CMS publishes one photograph as a ladder of derivatives — WordPress alone writes `-300x200`, `-768x512`, `-1536x1025` and `-scaled` beside the upload — and every rung appears in the `srcset` of every `<img>` that uses it. Enqueuing each candidate independently made a clone of a 451-image site download 2,446 files, and carried a `srcset` the compiler did not build and cannot reason about into the emitted markup, where an `<img src>` pointing at a derivative is a permanent quality CEILING rather than merely a wasted byte. The importer keeps the largest member the page actually referenced, aliases every dropped rung onto it so no reference is left unresolved, and deletes the now-redundant `srcset` and `sizes`. The winner is always a URL that was seen: synthesising the undecorated name would 404 on the many families a CMS serves only in scaled form, and a failed download leaves the REMOTE url in the markup, so the clone would serve that image from the site it cloned.
- **An interaction the pipeline can read becomes native markup; one it cannot is left alone.** A site drives its widgets with a client framework, the capture strips scripts, and what survives is directives nothing will execute over content frozen in whatever state it was captured in — an accordion whose rows can never open again, with its text still on disk and unreachable. Two readings are available and neither names a framework. The first is the ATTRIBUTE VALUES themselves, read as an algebra — a state declaration, a toggle over one key, a predicate against the same key — which recognises an accordion whatever the directives are called; where that algebra closes over the repeated rows, an exclusive accordion becomes `<details>` sharing a `name`, reproducing the source's single-scalar state exactly with no runtime and nothing left to wire wrong. The second is the ACCESSIBILITY CONTRACT a site already ships, `aria-expanded` and `aria-controls` and `aria-haspopup` and the id links beside them, which pairs a control with the panel it opens and which every framework spells identically. What that pair becomes is decided by the FLOW, not by the vocabulary: a concealed panel still in the flow is content that belongs where it sits and is simply not shown yet, so it becomes `<details>` with the control's label as its `<summary>`; a concealed panel lifted OUT of the flow is drawn on top of the page, so it becomes a popover, its invoker gains `popovertarget`, and the closed state moves out of the base rule into `:popover-open` — a distinction that is not stylistic, because the UA sheet closes a popover from UA origin and any author `display` left in the base rule beats it, laying the panel out whether open or not. Concealment alone never qualifies a panel: a responsive alternate and a closed accordion row are hidden too, and mistaking either for an overlay staples it permanently over the page. Every original node is MOVED rather than rebuilt, and the rewrite is abandoned whole if a single text run or image would go missing — a stale widget is a far smaller defect than deleted content. An element whose semantics live in its tag is never promoted to a component root, because a component template root takes the component's own tag name and would hand back an inert custom element. An invoker is likewise only ever a `<button>` or an `<input>`, the two interfaces HTML gives the popover-target attributes to: an anchor that is really a button becomes one, and an anchor that genuinely navigates is left unconverted, because a dead link is a worse defect than a menu that did not modernise.
- **A measured size is not an authored one, and only authored sizes are emitted.** `getComputedStyle` returns used values, so `width` is the pixels an element happens to occupy rather than the `100%` or `auto` that produced them. Written down unconditionally that PINS the layout: a full-width section captured at 1440px never fills anything else again, which is what a reader sees the moment a canvas is wider than the width the import was taken at. The test is structural rather than numerical, because a numerical one cannot work: a container with `max-width: 1390px` measures 1390 at every width in its own media band, so any second sample agrees with it. A block-level box in normal flow fills its containing block BY DEFINITION, so its measured `width` states a fact the layout already implies and the constraint that narrowed it (`max-width`, `flex-basis`, a grid track) is captured separately and survives; the measurement is therefore dropped and the fluidity comes back. A replaced element, an out-of-flow box and a shrink-to-fit inline box are each sized by something the layout does NOT imply, so theirs are kept. `height` is judged once more against content: a box with content is as tall as its content and pinning it breaks as soon as text reflows, while an EMPTY box's height is its whole purpose and nothing else in the document would reproduce it.
- **A breakpoint's styles are what the site declared there, not what the viewport measured.** `getComputedStyle` returns used values, so a fluid element reports the pixels it happens to occupy and every one of them differs from the base capture. Sampling once per breakpoint therefore recorded the viewport's own width as the element's: two thirds of a real import's responsive declarations, which do not merely waste space but PIN the layout the breakpoint existed to reflow. Each kept breakpoint is sampled twice within its own band — downward for `max-width`, upward for `min-width`, or the second sample leaves the band it is meant to characterise — and only declarations both samples agree on are emitted. A property that reverts to its element's default at a breakpoint is a change like any other and is emitted with the value measured there; iterating only the breakpoint's own surviving declarations made `display: flex` returning to `block` invisible, which is most of what "stack on mobile" means.
- **Downloaded assets are referenced the way an author would write them.** `public/` is served from the site root, so a file at `public/assets/images/hero.jpg` is referenced `/assets/images/hero.jpg`. A reference without a leading slash resolves against the referencing DOCUMENT's directory, so emitting the file path made every imported image resolve to a path under `pages/` — broken on the canvas and in the build alike.

### 4.6 Opening a Path From the Operating System

Every path the operating system hands the application resolves by one rule, in the backend, whichever way it arrived:

| The path is                       | It opens                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| A project file, or a project root | That project                                                                                     |
| A file inside a project           | Its project, with the file in a tab. A window already holding the project is raised and shown it |
| A document in no project          | Nothing yet, and the application says why. §4.3 is what will open it                             |
| Anything else                     | Nothing, and the application says why, naming the file. It never opens a blank or wrong window   |

The shell does not decide what a path means. It posts the raw path as `open-path`, and `resolveOpenTarget` in the backend answers, because the backend can read the tree. It reads at most project files there, as data, so it is safe before anyone has answered for the folder (§4.7).

Several paths in one launch each resolve in turn, and files asked of a window that is still opening wait for it. A launch that was handed a path opens no welcome window, and one that ends with no window at all exits once any notice has been dismissed. A path may arrive as a `file:` URL. A second launch works out what it wants for itself and hands it over with the instance lock (`additionalData`), because only it knows which bare argument is its own script.

A document reaches a window through a queue the page drains (`takeOpenDocuments`, with `documentsPending` to say there is something to take), and not as a pushed path, because a window can be asked before its page has booted. A project file that does not parse, or that is there and cannot be read, is still that project, and the user is told: a typo must not make a page's double-click walk past its project to some ancestor. A candidate is read only if it is an ordinary file of a sane size, so a FIFO or a link to a device cannot hold up the backend before anyone has answered.

A file named like a project file is believed only if its content agrees (`site-architecture.md` §2.3), so `pages/project.json` opens the project above it with that page in a tab. A `project.json` holding a document's members, or the members of Nx's file of that name, is not a project, and a `project.jxn` is one only if it declares itself with its `project` node (`classifyProjectFile` in `@jxsuite/schema/project-file`). A folder holding both names opens as that project, and the user is told to keep one; nothing reads either until then.

On the Mac App Store build the sandbox grants the one file the OS handed over and none of the project around it, so the application asks for the folder, starting beside the file, and then replaces the backend as §7.7 describes. How much a Finder open grants has not been measured on a signed build.

A project root that no longer exists opens nothing, and says so before anything else is asked. `openProjectInNewWindow` and `setWindowProject` answer `missing: true` ahead of the trust prompt and before any window or server exists, and only for `ENOENT` and `ENOTDIR`: a refusal, which the Mac App Store sandbox gives for a folder it has not granted, is not absence and goes on to the prompt. Studio reports the missing folder in a dialog and drops the entry from the recent list, in place of a window that opens and fails.

### 4.7 Trusting a Project

A document is executable input (`spec.md` §21.4). On the desktop that reaches past the canvas: `/__jx_resolve__` and `/__jx_server__` import project modules into the backend (`server.md` §4.2), and the token gating them is in the canvas's own URL by design (§9.7), because the canvas calls them. A file association makes that one click on a file whose origin the user may not have thought about.

So the first time a folder would open, by any path, the application asks in a native dialog, before anything from the folder runs and before a window binds to it. Until the answer, it reads at most the project file, as data. The dialog names the folder by its path, not by the project's own `name`, which is the folder's to choose, and says that opening runs the project's code. It sits over the window that asked, so nothing can be edited there that the answer would discard. Cancel is the default, and declining opens nothing.

The answer is kept per user and per folder, by real path. A project the application created counts as answered, because it was an empty folder a moment ago. An imported site does not: what the import wrote came from the web. The store starts from Recent, so nobody who upgrades is asked about a project they have been working in. Trust is not inherited by subfolders, and a symlink is the folder it points at. A store that cannot be read asks again.

**The prompt is a property of the program and not a list of callers.** A session binds only to an `AuthorizedRoot`, and the only source of one is the hub's gate, so a new way of opening a project that forgets to ask does not compile. Every path answers: Open Project, Recent, a new window, a double-click, a bare argument and a second launch. A decline is an outcome each caller reports (`declined`), and it opens nothing. There is no switch to skip the prompt, and a packaged build ignores `--jx-backend` and `--jx-preload`, because a shortcut file can carry arguments. This is consent and not a sandbox. An opened project still runs with the user's privileges, as `spec.md` §21.4 states, and the answer is about a folder and not its contents: a `git pull` or a re-extracted archive at the same path runs without asking again.

---

## 5. Backend API Contract

> **Status: Implemented.** Both halves are specified. The route table is canonical and complete, and the failure shape is RFC 9457 `application/problem+json` from the `PROBLEM_TYPES` registry in `@jxsuite/protocol` — one table, generated into the docs beside the routes, so a backend implementer reads the failure vocabulary in the same breath as the success one. `server.md` §4.3 holds the reasoning, including the three surfaces that deliberately stay 200.

The Backend API Contract defines the operations that any Studio backend must support. The current `@jxsuite/server` endpoints map directly to these operations. Other backends (the Electron application's Bun backend, cloud API) implement the same operations through their own transport.

### 5.1 Canonical Route Table

The canonical, complete list of backend operations is the `STUDIO_ROUTES` table in `packages/protocol/src/routes.ts` — roughly 60 routes, each carrying its method, literal dev-server path, core-vs-optional flag, one-line contract summary, and (for optional routes) a `degradation` note. A generated human-readable reference is published in the docs (`docs/extending/embedding/backend-protocol.md`). This spec no longer duplicates the table.

Conventions:

- Paths are the dev server's literal `/__studio/*` endpoints; transport-mapped backends (RPC bridges, gateway prefixes) preserve the sub-path and the request/response shapes, which live in `@jxsuite/protocol` alongside the table.
- `STUDIO_PROTOCOL_VERSION` bumps when a route's shape changes incompatibly.
- File search has no dedicated endpoint: `GET /__studio/files?glob=<pattern>` searches matching files project-wide (the same route that lists a directory with `?dir=`), backing `searchFiles()`.
- **Git paths are project-relative, and a project's status and commit cover that project.** `git status` prints from the repository root whatever the cwd is, while `add`, `restore`, `checkout` and the file routes read from the project root, so a backend translates: `git/status` runs over `.` and strips the project's prefix (`git rev-parse --show-prefix`), and a `conflicts` member names a file in the project the same way, leaving a path outside it as git printed it. `git/commit` commits the project's staged paths, else its tracked changes, and never another project's: at the root that is the plain index, or `-a` when nothing is staged; in a subfolder it is `-- .` when nothing of the project's is staged and `--only` over the project's paths when something else is staged too. A merge underway commits whole, because git refuses to split one. The rules are `projectCommitArgs` and `projectRelativePath` in `packages/protocol/src/git-scope.ts`, which both local backends call.
- **A pull conflicts only where the content differs.** `git/pull` (and a hosted `git/commit` that retries over a moved branch) answers `409` with `conflicts` for the dirty files whose base the remote moved, except a file whose working copy is already exactly the remote's blob and mode, or a deletion the remote made too: that file is adopted as clean against the remote, never reported. A hosted backend's commit can reach GitHub after the request that made it fails, and without this rule every later commit of that session is refused as conflicting with itself. A commit that finds every file adopted commits nothing.
- **`git/commit-branch` creates a branch, never moves one.** It commits the commit set (staged, else all dirty) as a new branch whose parent is the session's base commit, answers `409 branch_exists` for a name that exists, and then discards each committed file from the session unless it changed while the commit was made (`moved` and `kept` in `GitCommitBranchResult`). Only a host whose branches are sessions (`gitHosted`) needs it; an ordinary working tree creates and checks out a branch with the changes still in it.
- Both listing shapes answer in **stable path order**, sorted by codepoint rather than locale collation so two backends agree. `readdir` and glob scans report in filesystem order, which varies with a directory's write history, and Studio's collection grid inserts rows in listing order — so an unsorted listing reaches the user as a table that reshuffles itself between opens.

A few illustrative rows (see the table for the rest):

| Operation           | `@jxsuite/server` endpoint      | PAL method                 |
| ------------------- | ------------------------------- | -------------------------- |
| List directory      | `GET /__studio/files?dir=`      | `listDirectory(dir)`       |
| Search contents     | `GET /__studio/files?glob=`     | `searchFiles(query, exts)` |
| Read file           | `GET /__studio/file?path=`      | `readFile(path)`           |
| Write file          | `PUT /__studio/file?path=`      | `writeFile(path, content)` |
| Rename file         | `POST /__studio/file/rename`    | `renameFile(from, to)`     |
| Find references     | `GET /__studio/references`      | `findReferences(target)?`  |
| Discover components | `GET /__studio/components?dir=` | `discoverComponents(dir)`  |
| Realtime co-editing | `GET /__studio/collab` (WS)     | `collab(docPath)`          |

### 5.2 Project Operations

| Operation        | `@jxsuite/server` endpoint      | PAL method                              |
| ---------------- | ------------------------------- | --------------------------------------- |
| Open project     | N/A (native dialog)             | `openProject?()` (§4.2)                 |
| Project metadata | `GET /__studio/project`         | Derived from `ProjectHandle`            |
| Create project   | `POST /__studio/create-project` | `createProject({ destination })` (§4.5) |
| Pick a folder    | N/A (native dialog)             | `pickDirectory?()` (§8.2.1)             |

### 5.3 Code Services

> **Status: Implemented.** One implementation, `runCodeService` in `packages/server/src/code-api.ts`: the dev server serves it over HTTP (`handleCodeApi`), and the desktop backend answers the `codeService` request with it from the window's session (`packages/desktop/src/backend/project-session.ts`), in its own process (§7.1).

| Operation   | `@jxsuite/server` endpoint   | PAL method                       |
| ----------- | ---------------------------- | -------------------------------- |
| Format code | `POST /__studio/code/format` | `codeService("format", payload)` |
| Lint code   | `POST /__studio/code/lint`   | `codeService("lint", payload)`   |

`codeService(action, payload)` is a **required** member of the real interface, but it is null-returning: platforms without server-side code tooling implement it as a stub that resolves `null`, and callers treat a null result as "no service available": the function editor opens a body as stored and shows no lint markers (`studio.md` §6.4). The two routes are correspondingly optional in `STUDIO_ROUTES`, with those degradations recorded on each entry. There is no minify action: Studio stores a body as written (`server.md` §5).

**The tools.** `oxfmt`'s native binding loads in-process. `oxlint` is a CLI script over a native binding, so it runs as a child of the host's own runtime (`process.execPath`: Bun on the dev server, Electron's Node, run as Node, in the packaged application), and no host needs a `node` on its `PATH`. It is given an empty configuration explicitly, in a private temporary directory, so every host lints with oxlint's default rules: without one, oxlint uses the nearest `.oxlintrc.json` above its working directory. A host whose formatter cannot load resolves `null` for `format`, which over HTTP answers `501` `capability-unavailable`, and lint degrades on its own, to no diagnostics. The packaged application stages the platform's two bindings and oxlint's CLI beside its bundled backend (`backend/oxfmt.<triple>.node`, `backend/oxlint/`) from the one list in `packages/desktop/scripts/lib/backend-bundle.ts` (`BACKEND_CODE_TOOLS`), and the staged-backend smoke check (`bun run smoke`) fails a build that cannot format or lint with them (§7.4). The Nix build runs the backend inside a full `node_modules`, which carries both packages.

### 5.4 Runtime Services

| Operation               | `@jxsuite/server` endpoint | Caller                    |
| ----------------------- | -------------------------- | ------------------------- |
| Resolve $prototype/$src | `POST /__jx_resolve__`     | The runtime (direct POST) |
| Execute server function | `POST /__jx_server__`      | The runtime (direct POST) |

These are **not** PAL methods — the runtime POSTs to `/__jx_resolve__` and `/__jx_server__` directly, on every platform. The dev server and the loopback project server (which token-gates them) serve the routes as plain HTTP. The desktop shell's page is served by its window's own loopback project server, so those POSTs reach `/__jx_resolve__` and `/__jx_server__` as plain HTTP there too, token-gated, and no adapter has to bridge them; the `jxResolve` / `jxServerFunction` RPC handlers remain for callers that reach the session without a page. The only PAL member in this area is the optional `resolveClass?`, which **Studio itself** (not the runtime) uses to resolve class-prototype configs through the same `/__jx_resolve__` pipeline (the canvas's preview of a dynamic page, which bakes the state a chosen route parameter binds; the picker's candidate values come from `resolvePaths?`, `POST /__studio/paths`).

Optional PAL members may not exist on all platforms. Studio feature-detects them by presence before calling:

```javascript
const platform = getPlatform();
if (platform.collab) {
  const handle = await platform.collab(docPath);
}
```

---

## 6. Component Scoping

The Components sections of the Insert palette (studio.md §5.4) adapt to context: whether a project is loaded, and which document the focused pane shows.

### 6.1 Single File Mode (No Project)

> **Status: Pending.** There is no project-less Components list: with no project, the dev server's `discoverComponents` answers `[]` (`packages/studio/src/platforms/devserver.ts`) and the desktop session's throws, so there is no registry for the Active set (§6.4) to be drawn from. It waits on §4.3, which has no entry point either.

When editing a standalone component with no project loaded:

- **Shown:** The components the file references (§6.4)
- **Not shown:** A global component scan. There is no project root to scan.

The list is the file's Active set, by §6.4's rule.

### 6.2 Site Project Mode (No Document Open)

When a project is loaded and no document is open in the focused pane:

- **Shown:** Every component the project's discovery finds (site-architecture.md §10.3), plus the npm components the project's `$elements` enables (imports.md §2), as one list
- **Scope label:** the list is one section headed **All Components**

### 6.3 Site Project Mode (Document Level)

When a project is loaded and the focused pane shows a document:

| Section    | Header           | Contents                                  |
| ---------- | ---------------- | ----------------------------------------- |
| **Active** | In This Document | Components the document references (§6.4) |
| **Global** | Other Components | Every other component §6.2 lists          |

This two-tier separation lets the user quickly find components already in use ("Active") while still having access to the full project library ("Global") for drag-and-drop insertion. Active is drawn first. A section with nothing in it, or nothing the palette's filter matches, is not drawn. Both are click and drag sources (studio.md §5.4), and a component inserted from Global is Active from the next repaint (§6.5).

### 6.4 Resolution Logic

A document references a component in three ways:

- it names the component's file by a `$ref` anywhere in it, its `$elements` entries included (an external `$switch` case is one such position, spec.md §14.1);
- a node below its root carries the component's tag, where a tag expression counts every tag it can take (spec.md §16.9 allows a component to nest itself, so an instance of the root's own tag below the root is a use);
- for an npm component, its own `$elements` names the component's subpath or its package.

The root's own `tagName` is not a use, because a component's definition does not reference itself. "Directly" means the document's own JSON: what its layout or `project.json` declares does not make a component Active, which is the only reading under which the Active set can differ between two pages of one project. `$defs` contributes nothing, since it holds JSON Schema type definitions only (spec.md §5.2). `$ref`s are compared as studio.md §9.1.3 compares them, from the document's own directory.

```
componentSections(document, listed):

  if no document is open:
    one "All Components" section → listed

  else:
    refs   = extractReferences(document)
    active = listed.filter(referenced by refs)
    global = the rest
    render: "In This Document" → active, "Other Components" → global
```

Implemented by `extractReferences` and `partitionComponents` in `packages/studio/src/files/component-scope.ts`, drawn by `componentSections` in `packages/studio/src/panels/elements-panel.ts`. With no project loaded there is no project discovery; §6.1 says what the list holds.

### 6.5 Updating on Navigation

The Active and Global sets belong to the document in the focused pane and are recomputed whenever it changes: when another tab becomes active (drilling into a component opens it in a tab of its own, studio.md §14.2), when focus moves to the other pane, and when an edit, an undo or a collaborator's change alters what the document references. Returning to a tab recomputes its sets from its document; nothing is restored from a saved frame, because there is no document stack (studio.md §14.3).

---

## 7. Desktop Application

The packaged application is the Electron application of §9.7: Electron is the root process and the backend is an Electron utility process running on Electron's own Node. This section is how it is built, what a packaged one is made of, and how it reaches users; §9.7 is how it runs.

### 7.1 Architecture

> **Status: Implemented.** `packages/desktop/src/main/`, `packages/desktop/src/backend/`.

```
┌───────────────────────────────────────────────────────────────┐
│  Electron main process            Backend (utility process)    │
│  · windows, menu, dialogs   IPC   · one hub, N windows         │
│  · single-instance lock    ◄────► · ProjectSession + server    │
│  · updater                        · git, packages, compiler    │
└───────┬───────────────────────────────────────┬───────────────┘
        │ one BrowserWindow per window           │ http + ws, loopback, token
        ▼                                        ▼
   Studio page  ◄──────── RPC (a window's own server) ──────────┘
   @jxsuite/studio · @jxsuite/runtime · @jxsuite/ui · Monaco
```

The backend owns every project and all filesystem and OS-adjacent work: file I/O, Git, package management, the compiler. The Electron main process owns everything only an application can: windows, the menu bar, native dialogs, the single-instance lock, file associations and the updater. The two speak the protocol of §9.7 over the message port Electron opens when it forks the backend, and project I/O never crosses it.

**Why the backend runs on Electron's Node, and carries no Bun.** Until 6.1.0 the backend was Bun, carried in `resources/bun`. App Review refused that build: JavaScriptCore links the system ICU on Apple platforms, so every macOS Bun imports some 130 symbols from `/usr/lib/libicucore.A.dylib`, which Apple treats as non-public API, and no Bun version avoids it. Electron already brings Node with an ICU of its own (Electron 43.7.11: Node 24.21.0, ICU 78.2, internal to Electron Framework), so the backend moved there in every channel rather than only in the Mac App Store's: one program from one source, and one runtime to patch and sign. Runtime-specific code is chosen at resolution time through package `imports` conditions, not by testing for `Bun` at run time: `#serve` in `@jxsuite/server` is `Bun.serve` under the `bun` condition and `node:http` plus `ws` by default, and `#bundler-backend` in `@jxsuite/compiler` is `Bun.build` or esbuild the same way. The backend's bundle is built for Node with the default conditions, so it contains no Bun code at all, and `tests/backend-bundle.test.ts` bundles exactly as staging does and fails the pull request that adds a Bun call anywhere the backend reaches. Bun stays the monorepo's tool, and `jx dev`'s dev server stays Bun-only (server.md §1).

**Package management is npm's installer, in-process.** Studio's package operations run `@npmcli/arborist` inside the backend (server.md §4.1): no package-manager binary ships, install scripts never run, a peer conflict fails rather than being forced, a failed operation leaves `package.json` and `package-lock.json` exactly as they were, and only the public registry is read (a project `.npmrc` is not), so a private dependency fails with an error naming the registry and the status. A project an earlier Studio installed with Bun has its `bun.lock` replaced by `package-lock.json` on the first successful install.

**Toolchain boundary.** electron-builder packages the application from what `scripts/stage-app.ts` assembles (§7.4). Electron itself is pinned in `electron-builder.yml` and equals nixpkgs' `electron`, which the Nix package runs; the npm `electron` package is deliberately not a dependency, because its postinstall downloads a ~100 MB binary and electron-builder fetches the same release itself. electron-updater is bundled into the main process, so the asar carries no `node_modules`.

### 7.2 Desktop Platform Adapter

> **Status: Implemented.** `packages/desktop/src/webview/platform.ts`, `packages/desktop/src/webview/init.ts`.

The desktop platform adapter runs in the **webview** and translates PAL calls into requests to the backend over a WebSocket, the one transport every desktop shell uses:

```javascript
// packages/desktop/src/webview/platform.ts (runs in the page)
export function createDesktopPlatform() {
  // The window's own server hands its token to the shell URL; the socket and every privileged
  // route are gated on it.
  const token = new URLSearchParams(location.search).get("token");
  const request = (method, params) =>
    rpcOverSocket(`ws://${location.host}/?token=${token}`, method, params);
  return {
    id: "desktop",
    windowControls: globalThis.__jxShell?.windowControls, // present when Electron drew the window frameless
    openProject: () => request("openProject"),
    listDirectory: (dir) => request("listDirectory", { dir }),
    readFile: (path) => request("readFile", { path }),
    // ... one member per PAL operation
  };
}
```

**Construction needs no native bridge, and the init bundle is the only thing that must not throw.** The adapter is a plain WebSocket client, so it needs nothing the Electron preload provides except the optional `windowControls`. What must hold is §3.3's rule: the init bundle announces its launcher before anything can throw, records the failure when something does, and Studio draws the boot-failure state rather than falling back to a backend that is not there. `pickDirectory` unwraps the RPC's `{ path: string | null }`: `null` is a cancel, and a rejected request propagates to the modal (§4.5).

### 7.3 Backend Handlers

> **Status: Implemented.** `packages/desktop/src/backend/handlers.ts`, `packages/desktop/src/backend/project-session.ts`.

The backend implements the actual operations. Every file operation is contained in the project root (lexically and after resolving symlinks), with one widening the dev server shares: a declared collection whose `source` resolves outside the project (`sites/jxsuite.com`'s `content.docs.source: "../../docs"`) is reachable for listing, reading, writing, uploading, renaming and deleting, its paths reported relative to the project (`../../docs/start/intro.md`). The sources are read from `project.json` on each call, a `{locale}` source is reached from the directory above its first `{locale}` segment, and a single-file source is that file alone; nothing else beside the project is reachable.

The backend answers each window's requests from a handler map built over that window's own `ProjectSession`:

```typescript
// backend/handlers.ts — one map per window
export function buildWindowHandlers(window: HubWindow, hub: HubControl) {
  const { session } = window;
  return {
    readFile: wire(session.handleReadFile),
    listDirectory: wire(session.listDirectory),
    openProject: async () => {
      const result = await session.openProject(); // asks the shell for a dialog (protocol.ts)
      if (result) hub.retitle(window);
      return result;
    },
    // ... one entry per request in rpc-schema.ts
  } satisfies Record<string, RpcHandler>;
}
```

A session resolves every path against its own project root and refuses one that escapes it. `tests/hub-handlers.test.ts` holds the map's names to `rpc-schema.ts`, so a request declared and never answered fails there rather than reaching Studio as a silent empty result.

**The session hosts the project state service.** It runs the project state host (`createProjectStateHost`, `packages/server/src/project-state/host.ts`) for its project through `backend/project-state.ts`: the file index, the replay log, the graph, readiness and a git monitor, served to the window over this socket as `projectSubscribe`, `projectWrite` and `projectDelete` (`project-state.md` §3.2, §10.1). The host starts on the first of those requests, so a window whose Studio never subscribes runs none of it, and it is closed when the window re-roots or closes, which ends every subscription with a `projectEnded` push. A socket that has subscribed writes and deletes with a base, and is refused the unconditional `writeFile`, `uploadFile` and `deleteFile` (`project-state.md` §5). The usage query (`findReferences`) answers from the host's graph once it is indexed, and the live preview overlay is keyed by document and client (`project-state.md` §11.3). The session still forwards watcher batches as `onFileEvents`, which Studio's file tree folds beside the subscription; it no longer pushes `onFileResync`, since the subscription is what repairs a gap (§10.1, `project-state.md` §3.3).

### 7.3a Shared Services Server

> **Status: Removed.** The ElectroBun launcher stood up one process-wide loopback server beside its per-window ones for the two surfaces that stream, the AI proxy (`/__studio/ai/*`) and the site import (`/__studio/import-site`). Each window's own project server now serves both, behind the same per-process token as everything else on it (`server.md` §4.2), so there is no second server and no `aiChatUrl` / `importSiteUrl` request to hand a webview a URL for.

### 7.4 App Structure

> **Status: Implemented.** `packages/desktop/electron-builder.yml`, `packages/desktop/scripts/stage-app.ts`, `packages/desktop/scripts/package-app.ts`, `packages/desktop/release-assets.json`.

```
packages/desktop/
├── electron-builder.yml          # Installer ids and targets, signing, the update feed, Open With, .jxn
├── jx-studio.desktop             # The Nix package's desktop entry
├── jx-studio.mime.xml            # text/x-jxn for the shared MIME database (§7.8)
├── build-resources/              # Committed inputs: macOS entitlements, the Store's logos, installer hooks
├── scripts/
│   ├── stage-app.ts              # Assembles build/ for electron-builder
│   ├── package-app.ts            # Stage, then electron-builder
│   └── smoke-backend.ts          # Starts the staged backend and exercises it
├── src/
│   ├── main/           # Main process: app.ts, shell.ts, updater.ts, layout.ts, preload.ts
│   ├── backend/                      # Backend: window hub, per-window handlers, the IPC protocol
│   └── webview/                  # The webview adapter and its init shim
└── build/, artifacts/            # Generated, gitignored: the staged tree, and what electron-builder writes
```

A packaged application is laid out as `app.asar` (what Electron itself loads) beside a `resources` directory of files that must stay real files: the backend's bundle, which its utility process loads by path, the packages it resolves at run time, and the studio assets its servers read. `src/main/layout.ts` is the one place the application learns where each is:

```
Resources/
├── app.asar                 # app-main.js (with electron-updater inlined), preload.js, package.json
├── backend/
│   ├── index.js             # The backend, one bundle built for Node
│   ├── template/ templates/ registry.json sites/ catalog.json   # Data the inlined modules read
│   ├── oxfmt.<triple>.node  oxlint/   # The code services' formatter binding and linter CLI (§5.3)
│   ├── preview-bundles/     # runtime.js and eraser.js, the live preview's browser modules (server.md §3.4)
│   └── node_modules/        # Packages resolved at run time, and native ones (scripts/lib/backend-bundle.ts)
├── studio/                  # The studio assets each window's server serves
└── icon.png                 # The window icon, off macOS (the bundle's own icon is macOS's)
```

**Distribution names.** The installers carry the names `electron-builder.yml`'s `artifactName` patterns give them, and `packages/desktop/release-assets.json` is the single list of which are downloads and which are signed: `macos-arm64-JxStudio.dmg` (with the `.zip` electron-updater applies), `win-x64-JxStudio-Setup.exe`, `linux-x86_64-JxStudio.AppImage` and `linux-arm64-JxStudio.AppImage`, plus the Microsoft Store's `win-x64-JxStudio.appx`, which is submitted rather than downloaded. `scripts/desktop-build-lanes.test.ts` holds the two lists equal. There is no macOS x64 build: no Intel Mac has had one since the 1.18 toolchain. The Windows installer is NSIS rather than the WiX `.msi` the previous pipeline shipped, because NSIS is what electron-updater replaces in place.

**A bundle is a different program from its sources.** The backend is one bundle built for Node, `resources/backend/index.js`, and inlined modules find their own data and their dependencies by path (`import.meta.dirname`, `createRequire`), none of which survives bundling by accident. Six kinds of thing are therefore staged beside the bundle, listed in `scripts/lib/backend-bundle.ts` and nowhere else: static data (`BACKEND_DATA`: `@jxsuite/create`'s `template` and `templates`, `@jxsuite/starters`' `registry.json` and `sites`, `@jxsuite/catalog`'s `catalog.json`, and `@jxsuite/schema`'s core schema files with its `package.json`, under `node_modules/@jxsuite/schema` so that composing a project's entry schemas resolves them by name); packages the compiler resolves BY NAME from the backend's own directory because what it finds is files to serve (`lit-html`, `@vue/reactivity`, `@vue/shared`, which a built site's import map needs locally or falls back to a third-party CDN that a `default-src 'self'` policy blocks); packages that must stay real files with their own dependencies, because they load native binaries or locate files at run time (`BACKEND_NATIVES`: npm's installer and esbuild, each copied with its installed dependency closure, for the build host's platform only); the code services' tools (`BACKEND_CODE_TOOLS`, §5.3: `oxfmt`'s binding beside `index.js`, and `oxlint`'s CLI with its own binding under `oxlint/`, for the build host's platform only); and the compiler's native addon (`compiler.md` §14), one self-contained file with no dependency closure, copied beside `index.js` under the name it was built with (`stageAddon`), which is where the loader inlined into the bundle looks for it; and the live preview's two browser modules, the `@jxsuite/runtime` bundle every previewed page imports and the body eraser (`stagePreviewBundles`), BUILT from this checkout's source into `preview-bundles/` rather than copied from a package's `dist`. Until they were staged, the live preview answered 500 for both, because the packages resolve from nowhere beside a bundle, and every page Open in Browser opened from an installed app was blank; the Nix package alone escaped, because its bundle runs inside a full `node_modules`. A backend cannot be staged without it: staging fails rather than produce an application whose first build with an image in it fails. Images were encoded by sharp until the addon replaced it; the 6.1.0 bundle inlined sharp with nothing staged, so image optimization did not work in that packaged build. The same bundling function serves `bun run stage`, the checkout's `bun run desktop` and the Nix package, so the three run one program. That list was found by starting the result, not by reading code, and `bun run smoke` is what keeps it true: it starts the STAGED backend under Node (the packaged Electron run as Node in the release lanes), through the IPC a forked child has, and asks it to create a project, read the catalog, format and lint a function body, build a site, preview it and fetch the preview origin's runtime and eraser, resolve the client runtime, and add and remove a package. It runs on every pull request that reaches the package and in every release lane.

**Bun folds module-identity globals, so a bundle cannot ask for its own path.** `__filename`, `module.filename` and `import.meta.filename` become the SOURCE file's name at build time, `import.meta` is a syntax error in the CommonJS main-process bundle, and `require.main` is Electron's own internal module. The application finds its directory with `app.getAppPath()`, and `tests/electron-shell-bundle.test.ts` fails if the bundle relies on any of them or carries a source path at all.

**Installing changes no default.** Jx Studio appears under **Open With** for `.json` and never makes itself the default for a type another application uses. A top-level `fileAssociations` cannot say that, because on Windows it writes the class of the extension itself, which takes the default unless the user has chosen one, and uninstalling leaves the value behind. So each channel declares it in its own terms: macOS at `LSHandlerRank: Alternate`, the Windows installer through `OpenWithProgids` in `build-resources/installer.nsh`, and the Microsoft Store through a package association. Markdown joins JSON at `Alternate` on macOS. Earlier builds did write that class, as `Jx Project`, so the installer also removes the value when it still holds exactly that name, from both hives, and leaves any other value alone.

### 7.5 Self-Updates

> **Status: Implemented.** `packages/desktop/src/main/updater.ts`, `packages/desktop/src/main/app.ts`.

The updater is electron-updater, running in the Electron main process, which is the only process that can replace the application and restart it. Its feed is `publish.url` in `electron-builder.yml`: the `latest*.yml` files and installers of the latest GitHub release, which is why the desktop release is forced to be GitHub's "latest". It checks five seconds after start and every four hours, downloads what it finds, and asks once per version, with a native dialog, whether to restart now; choosing Later installs it the next time the application quits.

It runs only where it can replace the running application: not in a checkout, not in a Microsoft Store install (the Store updates those), and on Linux only for the AppImage (a package manager updates anything else; the Nix package and the snap are unpackaged here and their own tools replace them). What it last found reaches Studio's About screen as one line: the shell tells the backend (`update-status`, §9.7), and `appInfo` returns it as `updateStatus`.

Installed ElectroBun builds cannot update into this application: their updater applies archives of its own format. Those users reinstall once from the download page, and the About screen of the last ElectroBun release says nothing about it.

### 7.6 Signing and Release

> **Status: Partial.** The lanes are written, and what can run without a signing identity was run on macOS: the staged backend, the unpacked application, the DMG and update zip, and `latest-mac.yml`. Not yet run anywhere: macOS signing and notarization, the Windows lane (the NSIS installer, the appx, and its smoke test) and the Linux AppImages. The unpacked Linux arm64 application was also built and run on Ubuntu 24.04 under Xvfb, with its staged backend passing the smoke test.

`bundle-desktop-macos.yml`, `bundle-desktop-windows.yml` and `bundle-desktop-linux.yml` each build natively for their platform with `bun run package --target <os> --arch <arch> -- --publish never`, smoke-test the packaged backend, upload the installers and their update metadata, and attach them to the desktop release. They run only from `release-please.yml` at a release tag, so nothing else exercises them before one.

**macOS** is signed with the hardened runtime and notarized with an App Store Connect API key, from the secrets the previous lane used (`APPLE_CERTIFICATE_BASE64` and its password as `CSC_LINK` / `CSC_KEY_PASSWORD`; `APPLE_API_KEY_BASE64`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER_ID` for notarization). The same entitlements file is the application's and every nested executable's: hardened runtime forbids what a JavaScript engine does for a living, so it grants `allow-jit` and `allow-unsigned-executable-memory` (Electron's V8 JITs, in the main process and in the backend's utility process alike) and `disable-library-validation` (the backend loads native addons signed by their publishers, not by this identity). Without the certificate the build is unsigned, and without the API key it is not notarized; electron-builder says so and carries on.

**Windows** builds the NSIS installer and the Store's appx in one run. Neither is signed in CI: the Store signs its package, and the installer is unsigned today (`release-assets.json` says so). The Store lane (`store-publish.yml`) downloads the appx from the release and waits for the Windows lane that builds it. The package's identity is the Partner Center publisher, written once in `scripts/msix-identity.ts` and held equal to `electron-builder.yml`'s `appx` block by a test.

**Linux** ships an AppImage per architecture, the one Linux package electron-updater replaces in place. It needs FUSE 2, and on Ubuntu 24.04 and later the system restricts the sandbox Electron relies on for apps that are not installed from a package, so the snap is the recommended Ubuntu channel. There is no `.deb`: the snap and the Nix package already cover the package-manager channels, and the tool electron-builder needs for one does not ship for arm64.

### 7.7 Mac App Store

> **Status: Partial.** The `mas` target, its two entitlements files, the updater's refusal inside a Mac App Store install, the upload lane, the submission lane and the sandboxed folder access (below) are built, and a package signed with the distribution identities, installed from TestFlight, opens projects the user picks and reopens them from Recent. App Review accepted 8.0.1 (483), whose backend runs on Electron's own Node (§7.1) with no `libicucore` import; the lane scans every Mach-O for one before it uploads. Git is kept for HTTPS remotes only (below). Not done: the submission lane has not yet run on a release, so the one call that Apple's API may answer differently than documented (a new version's inherited metadata) is unmeasured; and Git over HTTPS has not been run on a TestFlight build.

The Mac App Store is a second macOS channel beside the notarized DMG of §7.6, built from the same staged application by `bun run package --target mas --arch arm64`, which asks electron-builder for its `mas` target. It differs from the DMG in four ways, each forced by the store and not chosen:

- **A different identity and a different container.** The package is signed with the Apple Distribution certificate and wrapped in a `.pkg` signed with the Mac Installer Distribution certificate, and it carries an embedded provisioning profile for `com.jxsuite.studio`, the identifier registered in the Apple developer portal and the `appId` of every channel. The Developer ID certificate of §7.6 cannot sign it. Nothing is notarized: the store's review replaces notarization.
- **The App Sandbox is on.** `build-resources/entitlements.mas.plist` grants the application `com.apple.security.app-sandbox`, user-selected read-write file access, app-scope bookmarks, and outbound and inbound network (the backend listens on loopback, and package installs and Git over HTTPS go out). Hardened-runtime exceptions the DMG needs (`disable-library-validation`) are not part of it; `allow-jit` and `allow-unsigned-executable-memory` stay, because V8 JITs. `build-resources/entitlements.mas.inherit.plist` is what every nested executable is signed with, the Electron helper the backend's utility process runs in included: it carries `app-sandbox` and `com.apple.security.inherit`, so a child runs inside its parent's sandbox.
- **The store updates the app.** `process.mas` is true in the build, and `updatesEnabled` (§7.5) returns false for it, as it does for a Microsoft Store install. The feed in `electron-builder.yml` is never read.
- **Some features do not exist in it.** The site import needs a Chromium that the sandbox will not let the app launch, and `CHROME_PATH` is only ever set by the Nix package and the snap, so the macOS application already ships without it (§9.5). Git runs the system's `git` from `PATH`, which in the sandbox is Apple's developer-tools shim: it may be absent, and it cannot read `~/.gitconfig`, SSH keys or credential helpers. This build therefore keeps Git for HTTPS remotes only: the shell tells the backend it is sandboxed (`JX_STUDIO_SANDBOX`), and adding, pushing, pulling or fetching a remote whose URL is not `https://` fails with a message that names it, instead of a hang on a key prompt the sandbox hides. Local operations (status, commit, branches, diff) are unchanged.

**Folder access.** A sandboxed application reads a folder only after the user has picked it, and the permission belongs to the process that received it and to the children that process starts afterwards. Studio's backend is such a child, so a folder picked after the backend started is invisible to it, and so is a folder granted by picking a file inside it: a picked `project.json` grants that one file and none of the pages beside it. This build therefore asks for the project's folder, stores the dialog's security-scoped bookmark for each folder (`folder-grants.json` in the user-data directory), takes every stored bookmark up again before it starts the backend, and replaces the backend when a pick is not inside a folder it already holds. Replacing the backend closes every open window, so with a project open it asks first and does nothing on Cancel; the projects that were open reopen beside the new one. A folder picked as the place to create a project restarts onto a welcome window, since the request that asked is gone. All of it was measured on a local build of Electron's Mac App Store flavor, signed ad hoc with these entitlements: a project in a picked folder loads in full (pages, templates, components and media), and after a quit and relaunch it opens from Recent with no new pick. That was measured with the backend as a Bun child process; the utility process is an Electron helper signed with the same inherit entitlements, so it is expected to hold the same grants, and the next TestFlight build is the first measurement of it.

**Review.** The store's guideline 2.5.2 forbids an app that downloads or runs code that changes its features. Studio runs the user's own project and installs the npm packages the user asks for, as an editor or an IDE does; the review notes say so.

**Updates are releases.** Each desktop release uploads its build to App Store Connect and submits it to App Review (`mas-publish.yml`, whose `mas-submit` job runs `scripts/mas-submit.ts` through the App Store Connect API with the key the upload uses). The submission waits for the build to process, takes the app's one editable version (renaming a rejected one to the release's number rather than creating a second), attaches the build, fills in "What's New" where it is empty, and submits. A version already waiting, in review or live is success; a different version in review leaves the build in TestFlight with a warning, since the store takes one at a time. The release type is `MANUAL` unless the repository variable `MAS_RELEASE_TYPE` says `AFTER_APPROVAL`, so an approved version waits for a person to release it by default, and `MAS_SUBMIT=false` leaves every release in TestFlight. The build's export compliance is the owner's declaration, never a default: the app declares none (Apple refuses an upload that declares encryption without the documentation's code), and the lane records an answer on a processed build that has none only when the repository variable `MAS_ENCRYPTION` (`exempt` or `non-exempt`) says what it is, through the build's `usesNonExemptEncryption`. With the variable unset, such a build fails the submission, naming it. A release that arrives while an earlier version is in review or awaiting release stays in TestFlight, and a scheduled lane (`mas-submit-latest.yml`, every six hours) submits it once the queue is free; it acts only on the version `main` names, and leaves a version that was rejected, withdrawn or already submitted for a person. A run started by hand uploads only, unless asked to submit.

### 7.8 File Associations

Jx Studio owns `.jxn`, in both of its meanings (a project file and a document), and §4.6 decides what each opens. It may appear under **Open With** for `.json` and `.md`, and it never makes itself the default for a type another application uses.

| Channel              | `.jxn` is declared by                                                                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS, Mac App Store | An exported uniform type that conforms to `public.plain-text`, and an `Owner` document type                                                                                                  |
| Windows installer    | A registered file class, with a document icon                                                                                                                                                |
| Microsoft Store      | A file type association in the package manifest                                                                                                                                              |
| Nix package          | `share/mime/packages` and the desktop entry                                                                                                                                                  |
| AppImage             | A command the user runs, which registers the type and a desktop entry for the current user                                                                                                   |
| Snap                 | The desktop entry names the type, which does nothing until the host knows it. A strict snap cannot add a type to the host's MIME database, so `.jxn` opens from inside the application there |

**A snap is a stated limit, not an omission.** It opens `.jxn` from the file manager only once the host's MIME database knows the type, which needs `*.jxn` in `shared-mime-info` upstream. The snap's desktop entry already names it, so that change reaches snap users with no release of Jx Studio.

The MIME type is `text/x-jxn`, a subclass of `text/plain`, so a file manager still offers text editors. The type names no HTTP behaviour: a site origin answers a `.jxn` document as JSON (`spec.md` §22). `packages/desktop/jx-studio.mime.xml` declares it, the Nix package installs it to `share/mime/packages`, and `tests/file-association-config.test.ts` holds it equal to both desktop entries, to `linux.fileAssociations` and to the entry electron-builder generates for the AppImage. On macOS `mac.extendInfo` exports `com.jxsuite.jxn`, conforming to `public.plain-text`, and declares it with `LSHandlerRank: Owner`; on Windows `win.fileAssociations` registers the class `JxStudio.Document`, which the Store package reads as well. Without a document icon of its own the type shows the application's.

**An AppImage registers when asked.** The command **Register .jxn Files** exists only in an AppImage: the preload asks the main process once whether `APPIMAGE` is set, and publishes `fileTypes` on the shell bridge only then (§3.1's launcher-only extras). It writes the type to `$XDG_DATA_HOME/mime/packages`, a desktop entry whose `Exec` is the running AppImage to `$XDG_DATA_HOME/applications/jx-studio-appimage.desktop`, and the icon beside them, then runs `update-mime-database` and `update-desktop-database` when they are on `PATH` and says which were not. The entry records the AppImage it points at, so a window opened from a copy elsewhere warns that `.jxn` files open the other one, with the command as its fix, and rewrites nothing unasked.

**A `.jxn` that is not ours gets a sentence.** `resolveOpenTarget` (§4.6) refuses a `.jxn` file that is not UTF-8 or not KDL, naming it and, for KDL, the line and column, before it looks for a project. A project file is left to the project walk, which reports a broken one as §4.6 says.

---

## 8. Chrome Development Mode

During Studio's own development, the studio runs in Chrome served by `@jxsuite/server`. This is the current workflow and must remain fully functional.

### 8.1 Dev Server Platform Adapter

```javascript
// packages/studio/platforms/devserver.js
export function createDevServerPlatform() {
  return {
    id: "devserver",

    // No openProject and no pickDirectory: a dev-server window opens its project from
    // `?project=` (§8.2), and the New Project Location field is typed (§8.2.1).

    async listDirectory(dir) {
      const serverDir = projectPath(dir);
      const res = await fetch(`/__studio/files?dir=${encodeURIComponent(serverDir)}`);
      if (!res.ok) throw new Error("Failed to list directory");
      const entries = await res.json();
      for (const e of entries) e.path = stripProjectRoot(e.path);
      return entries;
    },

    async readFile(path) {
      const res = await fetch(`/__studio/file?path=${encodeURIComponent(projectPath(path))}`);
      if (!res.ok) throw new Error("Failed to read file");
      return res.text();
    },

    async writeFile(path, content) {
      const res = await fetch(`/__studio/file?path=${encodeURIComponent(projectPath(path))}`, {
        method: "PUT",
        body: content,
      });
      if (!res.ok) throw new Error("Failed to write file");
    },

    // ... deleteFile, renameFile, discoverComponents, codeService, etc.
  };
}
```

### 8.2 Opening a Project: the `?project=` Parameter

A dev-server window opens its project from its address: `?project=` (or `?open=`) followed by the project folder's absolute path, such as `http://localhost:3000/packages/studio/index.html?project=~/Sites/my-site`. With no parameter, the window probes the server root (`probeRootProject`) and opens it when it is itself a project.

There is no **Open Project** in this mode. A browser page cannot learn a filesystem path from a folder the user picks: `showOpenFilePicker` returns a file handle with no parent, and a `showDirectoryPicker` handle carries only the folder's name. The adapter used to recover a path anyway, by matching the picked `project.json` against `/__studio/sites` and, failing that, by scanning the whole home directory for a folder with the same name (`/__studio/find-project`), which took the first match and could open a different checkout of the same project. The address is exact, costs nothing, and is how the dev server is actually used, so the dialog, the scan and the route were removed rather than repaired. The adapter omits `openProject`, and Studio hides every way of offering it (§4.2).

For the **desktop app**, the native open dialog returns the path directly, so the user can pick `project.json` explicitly.

#### 8.2.1 Picking a destination folder

> **Status: Implemented.**

Choosing where a **new** project goes (§4.5) runs into the same limit as §8.2: a browser folder handle has no path. Every packaged build has a real native folder dialog that returns one directly — the Electron application uses `dialog.showOpenDialog` (the XDG desktop portal on Linux) and implements `pickDirectory` over it. A launcher window whose own adapter failed does not fall back to the dev-server adapter (§3.3); desktop 5.0.0 through 5.1.3 did, which is how a packaged macOS window showed Chromium's picker in place of its native dialog and then did nothing with the answer.

The dev-server adapter omits `pickDirectory`, so the **Browse…** button is not drawn and the **Location** field is typed. It used to recover the picked folder's path by writing a random id into a hidden `.jx-loc-id` file there and asking the server to scan the home directory for it (`/__studio/locate-directory`); that went with §8.2's scan, for the same reason.

---

## 9. Launchers: the Electron Application

> **Status: Implemented.** Available via `nix build` and `bun run desktop`.

Every build runs the Electron application of §9.7: the Nix package, the Ubuntu snap, every installer, and a development checkout (`bun run desktop`). A second arrangement, a Bun launcher per window that drew its window with Chromium in `--app` mode or a frameless Electron shell of its own, was removed: no channel shipped it, and it was a second host for the same hub with its own handler surface, window registry and pickers to keep in step. §9.1, §9.2 and §9.4 keep their numbers and record what went. §9.5 records why a browser cannot draw Studio's titlebar, which is why every window is a frameless Electron one.

### 9.1 Architecture

> **Status: Removed.** One window was one Bun launcher process, which served the window's Studio from `createProjectServer()` and published itself in a cross-process window registry. The Electron application keeps the per-window server, its token gate and its server-to-client push frames (§9.7); the per-process arrangement went with the launcher.

### 9.2 Launcher

> **Status: Removed.** The per-window launcher's entry point resolved a project root, raised an existing window for it, found Electron or Chromium, started a project server and launched the window's shell. The Electron application does each of these in its own way (§9.7): the root from its arguments, the raise through the single-instance lock, and the window through `BrowserWindow`.

### 9.3 Nix Package

> **Status: Implemented.** `packages/desktop/package.nix` (the derivation), `packages/desktop/jx-studio.desktop` (the entry), and `.github/workflows/nix.yml` (the build), which `test.yml` calls on the release pull request and `release-please.yml` calls at the tag.

The flake's `packages.default` produces a fully sandboxed NixOS package:

- **Build dependencies** are the tarballs `bun.nix` pins, each a fixed-output derivation that [bun2nix](https://github.com/nix-community/bun2nix) generates from `bun.lock`, trimmed to the host's `os` and `cpu` (`forThisHost`). `bun install --frozen-lockfile` reads them from a registry shim on loopback (`packages/desktop/scripts/registry-shim.ts`) that answers manifest requests from `bun.lock` and serves those tarballs. That is needed because Bun re-resolves a workspace's directly declared dependencies against a registry even with a full cache. The build needs no network access.
- **`bun.nix` matches `bun.lock` at every release, not at every commit.** It is a pure function of the lockfile. Locally, the root `postinstall` regenerates it after every `bun install` (not under `CI`), and `bun run nix:sync` does it on demand. A Dependabot update cannot, so `main` may carry a stale `bun.nix` between releases. `nix.yml` regenerates it in the working tree before every build that is not a release, `.github/workflows/release-bun-nix.yml` commits the regenerated file to the release pull request, and the release leg runs the same check bare (`scripts/check-bun-nix.ts`, `bun run nix:check`), so a drift that reaches the tag fails the build and `release` does not advance.
- **Build phase** runs `bun run build` (parser, search, compiler, runtime and studio, then the schema artifacts), then `packages/desktop/scripts/pre-build-rpc.ts`, which builds Studio, bundles `src/webview/init.ts` to `assets/studio/dist/init.js`, refuses a bundle that lacks the launcher signal (§3.3), and stages Studio's assets. It then bundles the Electron application's main process and preload into `assets/electron` (§9.7), where the workspace's full tree still resolves them.
- **Runtime install.** The build needs the whole workspace's dependencies, the app does not. After building, the tree's `node_modules` are deleted and reinstalled with `--production --filter '@jxsuite/desktop'` from the same lockfile and registry shim, so the store path carries `@jxsuite/desktop`'s production graph and none of the repository's dev tooling. `monaco-editor` and `tabulator-tables` are then removed (the studio build has bundled them into its assets, and the backend never loads them), as are `tests/` directories. Measured on x86_64-linux at 5.2.0, that took the app's own store path from 947.2 MiB to 326.3 MiB, and the runtime closure from 2.7 GiB to 2.1 GiB, most of the remainder being nixpkgs Chromium. Because nothing then supplies an undeclared import by accident, **the app declares what it reaches without importing**. It declares no extension: a project resolves every extension it enables, first-party ones included, from its own install (extensions.md §3), so the app ships none of them. The **install check** bundles the backend's `backend/main.ts` against the installed tree, so a missing runtime dependency fails `nix build` rather than a user's launch
- **Install phase** copies `packages/` and `node_modules` into the nix store with plain `cp -r`, then deletes dangling symlinks (`find … -xtype l -delete`) rather than dereferencing with `cp -rL`. `extensions/` is not copied, because the app depends on no extension. The prune is why `packages/desktop/tests/nix-bundle-completeness.test.ts` exists: it reads the copied directories back out of `package.nix` and asserts every `@jxsuite/*` dependency of the desktop app lands under one of them, after `extensions/parser` was once pruned out of the bundle silently, and that the app declares no extension package
- **Native binaries.** The compiler's native addon (`compiler.md` §14) is built by the package itself, in a derivation of its own (`rustPlatform.buildRustPackage` over the Cargo workspace in `packages/compiler-binding`, from that workspace's `Cargo.lock`), and copied to where a checkout builds it before the backend is bundled, so the same staging step every channel uses puts it beside `index.js`. It is compiled against this closure's C library and links nothing else, so nothing is patched, and the install check loads it on the packaged Electron run as Node and calls into it. It replaced sharp's prebuilt binaries, which needed `libstdc++` on their RPATH and which some nixpkgs revisions' `patchelf` corrupted while adding it.
- **Wrapper** creates a `jx-studio` binary that starts Electron on the application's bundle (§9.7), naming the backend's bundle, the preload and the icon as `--jx-*` switches, with `CHROMIUM_BIN` and `JX_STUDIO_ASSETS` pre-set to nix store paths, so nixpkgs Chromium serves only the site import. The bundle (`app-main.js` and `preload.js`) is made in the build phase, where the workspace's full tree still resolves it, and needs nothing from `node_modules` at runtime; the backend is bundled in the build phase too, by the same function `bun run stage` uses (§7.4), and runs on the Electron it ships with, as a utility process. The install check proves the backend's imports resolve against that tree, and that the bundle is non-empty and requires nothing but `electron` and Node's builtins. The first positional argument is the **project root**; there is no flag surface

**The desktop entry and the window have to agree.** A taskbar or dock does not read the process, the title or `--class`: it takes the window's Wayland `app_id` (X11: `WM_CLASS`) and looks for an entry claiming it. Two things were in the way, and each hid the other:

- The entry was installed through `desktopItems`, which takes the **store path's basename** — so it shipped as `<hash>-jx-studio.desktop`, an id that changed with every rebuild. It is installed by hand at a fixed name now.
- The window was a Chromium `--app` window, and Chromium derives such a window's id from the shell URL and the profile directory and **ignores `--class`**: measured across two ports and two `--user-data-dir` values, all producing `chrome-127.0.0.1____studio___index.html-Default`, with no switch to override it (`--wm-class-name` / `--wm-class-class` are Electron's, and absent from the binary). The entry had to declare that derived string in `StartupWMClass`, which tied a file in `packages/desktop/` to a URL the launcher composed.

The Electron application sidesteps both: it calls `app.setDesktopName("jx-studio.desktop")`, so its window's Wayland `app_id` is `jx-studio`, the entry's own id, and `--class=jx-studio` sets the X11 `WM_CLASS` (measured on niri: `app_id` `jx-studio`, Jx icon in the taskbar). The entry declares `StartupWMClass=jx-studio`, as the snap's does, so a desktop that matches on it finds the same string. The failure mode is silent, which is why it is written down: nothing errors, the icon is a generic square, and everything else about the app still works, which is how it survived in the app launcher (which reads the file, never the window) while the taskbar showed nothing.

**That is the taskbar/dock icon, and it is a different mechanism from the window's own icon.** A window's title bar and alt-tab thumbnail are not drawn from `StartupWMClass` or the `.desktop` entry at all. The Electron application gives each window the icon it was started with (`--jx-icon`), and a browser showing Studio falls back to the loaded page's favicon, which `studioShellHtml()` links (`STUDIO_FAVICON`, studio.md §11.2). The icons can drift independently, and fixing one does not touch the other.

**Which ref a consumer gets.** `packages/desktop/package.nix` builds whatever tree was fetched, so the ref names the release. `main` is the development trunk and gives the tip; **`release` holds only released code**, advanced by CI to each `desktop-v*` tag once a real `nix build` at that tag has succeeded. The tag's installer builds finish first but do not hold the branch back: a missing installer marks that GitHub release a pre-release and opens an issue instead. A NixOS user therefore pins the branch, not the trunk:

```
$ nix run github:jxsuite/jx/release
$ nix build github:jxsuite/jx/release && ./result/bin/jx-studio [project-root]
```

Locally, `nix build` (no ref) builds the working tree, which is what a contributor wants.

**One commit, one store path, however it was fetched.** `src` is `lib.cleanSource` of the repository root, so `$out` is a function of the tree's content and not of the fetcher. CI builds a git checkout and a consumer of `github:jxsuite/jx/release` builds GitHub's tarball, and the two must be byte-identical or one commit gets two store paths and the cache is complete at an address nobody asks for: `desktop-v5.0.0` published the one no consumer asks for, when an uninitialised submodule's gitlink made the two trees differ by two empty directories. `nix.yml`'s publish step evaluates the tag's `github:` reference and refuses to push any other path, and `verify-cache` asks again of the ref a consumer actually names.

**And the consumer downloads it.** The release publishes `packages.<system>.default` to `https://jxsuite.cachix.org`, and the flake's own `nixConfig` names that cache, so `nix run github:jxsuite/jx/release` fetches the app rather than producing it. What is published is essentially one store path. Everything else in the runtime closure — Chromium, Bun, glibc — is already on `cache.nixos.org`, and any path carrying a cache's signature is filtered out of the push, so what remains is precisely the `bun install` plus `bun run build` a user would otherwise run. Their build-time inputs are never fetched either: Nix does not realise the inputs of a derivation whose output it can substitute, which is why the ~1000 npm tarball derivations `bun.nix` pins do not have to be published for the substitution to be complete.

The push is best-effort by design — a cache is an optimisation, and failing it must not fail the job `release` advances behind, whose worst case is the behaviour that preceded the cache. What is not best-effort is **noticing**. `verify-cache` runs after the branch moves and asks two things of the released ref: does the cache hold the path evaluation produces, and does `nix build --max-jobs 0` — substitute or fail — succeed against `github:jxsuite/jx/release`. Either answering no opens an issue, and dispatching `nix.yml` on `release` with `publish` set backfills the cache.

Nix honours a flake's `nixConfig` substituters only for a user in `trusted-users`, so an unprivileged NixOS account ignores the cache and builds from source anyway. That is a property of Nix rather than of this packaging, and the install page carries the `nix.settings` form that survives it.

`release` never advances to a commit whose flake does not build: `.github/workflows/nix.yml`, called by `release-please.yml` at the tag, builds `.#default` and asserts the wrapper's `CHROMIUM_BIN` and `JX_STUDIO_ASSETS` resolve, and the branch moves only if that succeeds. When it does not, the branch stays where it is and an issue is opened — a stale ref that works beats a fresh one that does not.

**Of all pull requests, only the release pull request builds the flake.** `nix.yml` has no `pull_request` trigger. A path-filtered workflow that does not fire leaves a required check pending forever, so it could never be one. The pull-request leg is instead the `nix` job of `.github/workflows/test.yml`, which has no path filter. It calls `nix.yml` only when the head branch starts with `release-please--`, and it reports into the `ci` aggregate that `main` requires. On every other pull request the job is skipped, and a skipped job leaves `ci` green. The cost is accepted: a dependency update that breaks packaging no longer blocks its own auto-merge. It surfaces on the release pull request, where `ci` still requires the build and a maintainer is reading the diff, and behind that the release leg still refuses to advance `release`.

**Both architectures are built; only one is a gate.** `meta.platforms` has always claimed `aarch64-linux`, and nothing had ever built it — the `forThisHost` filter that trims `bun.nix` to the host's `os`/`cpu` had only been exercised on x86_64. The release therefore runs a second leg on an arm runner, and that leg is **advisory**: it is absent from `advance-release-branch`'s `needs`, because a first-ever aarch64 failure freezing `release` would strand every x86 user over an architecture nobody has received yet. It becomes a gate once it has been green across several releases.

**The workflow also runs on pushes to `main` and nightly, and those triggers are about the cache rather than the check.** A GitHub Actions cache is branch-scoped: a pull request may read the default branch's cache, never another pull request's. With no run on `main` there is no base cache to inherit, so each PR would refetch from scratch the roughly one thousand fixed-output npm tarball derivations `bun.nix` pins — the half of the closure `cache.nixos.org` does not carry and never will, because those derivations exist only here. The `push` trigger carries the Nix build's one remaining path list (`flake.nix`, `flake.lock`, `bun.nix`, `bun.lock`, `packages/desktop/**` and the workflow itself); it decides when `main` refreshes the cache, not whether anything is checked. The nightly `schedule` exists because an auto-merged dependency update merges as `GITHUB_TOKEN`, which raises no `push` event, and without it the cache would go cold on the branch every pull request reads. A release-PR merge consequently builds twice, once through the `push` trigger and once through release-please's `workflow_call`; they sit in different concurrency groups, and the `push` leg is what leaves `main` warm for the next PR.

### 9.4 Windows Are Processes

> **Status: Removed.** On the per-window launcher a window was a process, so its window list was a directory of one owner-only file per window, focus requests were files a window watched for, and each window kept a Chromium profile directory of its own. The Electron application's windows are `BrowserWindow`s the hub holds in memory (§9.7), so none of that remains.

### 9.5 What This Build Does Not Implement, and Why

> **Status: Implemented.** `packages/desktop/src/main/shell.ts`, `packages/desktop/src/shared/bridge.ts`, `packages/desktop/src/webview/platform.ts`.

What a browser cannot give Studio is its own window frame, and that is why every desktop window is a frameless Electron window.

**The frameless window.** `main/shell.ts` builds every `BrowserWindow` with `frame: false`, and its preload (`bridge.ts`, sandboxed, context-isolated, no Node) publishes `globalThis.__jxShell`: `windowControls` (`minimize`, `maximize`, which toggles against the window's real `isMaximized()`, and `close`) plus `focus`, each an IPC call the main process applies to the window that sent it. `webview/platform.ts` exposes those controls as its `windowControls` extra (§3.1), and Studio's command bar then draws the same buttons and drag region it draws on every platform. There is no `getFrame`/`setFrame`: the window system resizes a frameless Electron window from its own edges, so Studio's page-drawn resize edges stay off. Project I/O never crosses the bridge; it stays on the token-gated WebSocket. The window keeps the page on its own server's origin (another navigation is cancelled, and a web or mail link goes to the user's browser; `window.open` never opens a window), installs no application menu off macOS so Studio's keymap receives Ctrl+W, Ctrl+R and the zoom keys, restores Ctrl+Shift+I for DevTools, and answers a `beforeunload` that Studio cancelled with a native unsaved-changes prompt, because Electron would otherwise refuse the close silently. It also draws the native context menu Electron leaves out (`contextMenuTemplate`): Studio leaves a right-click to the platform where the browser's menu is the right one (inside the text being edited on the canvas, in a text field, on the canvas around the artboard where no element is under the pointer), Chromium draws a menu there, and Electron draws none, so those right-clicks did nothing. The shell's menu is the part of Chromium's that answers them: spelling suggestions over a misspelled word, Undo, Redo, Cut, Copy, Paste and Select All in an editable (each enabled as the page reports it can run), Copy over a selection, and Copy Link Address over a link. Electron raises `context-menu` only for a right-click the page did not cancel, so Studio's own menus are untouched, and where none of those applies nothing is shown.

**macOS gets the same window**, and Studio draws its macOS-style window buttons in it (`csd: "mac"`). Two things differ, each because macOS requires it. The application installs a menu built from Electron's roles (app, Edit, View with DevTools at ⌥⌘I, Window), because Cut, Copy, Paste, Select All and Quit are menu items on macOS rather than browser behaviour; it does not pre-empt Studio's keymap, since Electron offers a key equivalent to the menu only after the page leaves it unhandled (`PlatformHandleKeyboardEvent` in `electron_api_web_contents_mac.mm`). And it names the app `Jx Studio` and sets the Dock icon in place of `setDesktopName`, which Electron defines on Linux only.

**Why not the browser's own window controls.** Chrome 155 ships Additional Windowing Controls (`window.minimize()`, `maximize()`, `restore()`, `setResizable()`, the `display-state` and `resizable` media features). Measured on Chrome 155.0.8059.39 on Linux (niri, Wayland), they cannot give a Chromium `--app` window Studio's titlebar: the methods are absent unless Chrome starts with `--enable-features=DesktopPWAsAdditionalWindowingControls`; with it they reject an `--app` window ("API is only supported in web apps") and work only in an installed web app; installing one without UI is possible only over `--remote-debugging-pipe` (`PWA.install` answers "wasn't found" over a debugging port), and doing so writes a desktop entry into the user's `~/.local/share/applications` whose id hashes an origin that includes the window server's ephemeral port. Even installed, Chromium keeps drawing its own caption buttons: Window Controls Overlay is a per-app user toggle no flag, policy or protocol command sets (and its toggle did not render on niri), and the Unframed display mode that would hide the buttons is ChromeOS-only, for Isolated Web Apps. An embedder owns its window, so it can open one without a frame.

### 9.6 Snap Package

> **Status: Implemented.** `packages/desktop/snap/snapcraft.yaml`, `packages/desktop/snap/local/jx-studio`, `packages/desktop/snap/gui/`, `.github/workflows/build-snap.yml`, `.github/workflows/snap-publish.yml`, `scripts/snap-publish.ts`.

Ubuntu users get this build from the Snap Store as `jx-studio`. It runs the same Electron application as every other channel (§9.7): electron-builder's unpacked Linux build, which brings its own Electron and the pinned Bun that runs its backend. Nothing in the snap is the Nix tree, and there is no Bun part of the snap's own.

**Two ingredients.**

| Ingredient | Source                                                                                                                                                                                                                                                                                                                                                                |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App        | `bun run --cwd packages/desktop package --target linux --arch <x64\|arm64> -- --dir --publish never` (§7), staged in `packages/desktop/snap-stage` and dumped under `$SNAP/app/`. The executable is `jx-studio`. Electron's setuid `chrome-sandbox` is removed, because the store refuses a setuid file and the sandbox it helps is the one this snap does not start. |
| Chromium   | Canonical's build, copied from the official `chromium` snap at build time (`usr/lib/chromium-browser` and the libraries it stages beside it; `chromedriver` and the setuid sandbox helper dropped). It is not the shell. It is the site import's browser (`CHROME_PATH`), because puppeteer cannot open a page in Electron (§9.7).                                    |

The snap cannot use the Chromium snap a user already has: a strictly confined snap cannot execute another snap's binaries, and the Chromium snap offers no slot to plug into. So the build carries its own copy, which means a Chromium update reaches Jx Studio users when Jx Studio is next released. That is accepted: the browser loads only the sites a user chooses to import.

| Property    | Value                                                                                                                                                                                                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base        | `core24`, with snapcraft's `gnome` extension: GTK from `gnome-46-2404`, and host-matched Mesa (plus the host's NVIDIA driver, through snapd) from `gpu-2404`. `stage-packages` carries the libraries Electron links against that neither the runtime nor Chromium's set has. |
| Confinement | `strict`, grade `stable`, architectures `amd64` and `arm64`, each built natively on a 24.04 runner.                                                                                                                                                                          |
| Plugs       | The gnome extension's (`desktop`, `desktop-legacy`, `gsettings`, `opengl`, `wayland`, `x11`), plus `browser-support`, `home`, `network`, `network-bind` and `removable-media`.                                                                                               |
| Entry       | `bin/jx-studio` (`snap/local/jx-studio`) execs `$SNAP/app/jx-studio --no-sandbox --class=jx-studio`, after the gnome extension's command chain has set up the display, GTK and GPU environment. `snap/gui/jx-studio.desktop` is the launcher entry.                          |

**Electron's own sandbox is off inside the snap.** It needs `browser-support` with `allow-sandbox: true`, which the Snap Store grants only to trusted publishers after manual review. The launcher passes `--no-sandbox`, so snap confinement is the boundary, around windows that load only this application's own loopback studios. Requesting `allow-sandbox` and dropping the flag is the upgrade path. `--class=jx-studio` is X11's `WM_CLASS`, as on every Linux build (§9.7).

**Hardware acceleration is unmeasured.** The snap carries the gnome extension's `gpu-2404` stack so that a host-matched driver is on offer, and Canonical's Chromium was the proven renderer there. Whether the official Electron prebuilt renders with hardware acceleration through it has not been measured, and the first store build is where that shows. This is a verification item, not a known defect: the snap runs the application either way, and a measured software-rendering result would be recorded here.

**Updates belong to the store.** Like every packaged build (§9.5) it has no feed of its own: the updater is off for a packaged Linux build that is not an AppImage, and the channel reports `snap`.

**Publishing.** On a desktop release, `build-snap.yml` packages the unpacked Electron application and packs it with `snapcraft pack --destructive-mode` for both architectures from the tag, runs the store's `snap-review` over each, and attaches them to the GitHub release; `snap-publish.yml` uploads them with `scripts/snap-publish.ts`. That script is a no-op until `SNAPCRAFT_STORE_CREDENTIALS` exists, treats a byte-identical re-upload and a manual-review hold as success, and warns when the exported login is within 30 days of expiring. Neither job gates the `release` branch.

### 9.7 The Electron Application

> **Status: Implemented.** `packages/desktop/src/main/app.ts`, `packages/desktop/src/backend/`. The application, its hub and its protocol ship and are what every installer (§7), the Nix package and the snap (§9.6) run.

**Electron is the root process and owns every window, and the backend is an Electron utility process and owns every project.** It is the shape a packaged application has to have, because an application bundle's executable is Electron, and it is the shape the single-framework goal needs: the backend runs on the Node Electron already carries (§7.1). The webview's adapter is `webview/platform.ts`, and a window's page talks to its own server over a token-gated WebSocket. That socket carries traffic both ways: frames with an `id` answer something the page asked, and frames with a `method` and **no** `id` are the server speaking first (`ProjectServerHandle.push`), which is how filesystem events reach the sidebar and how a focus request reaches a window. `packages/desktop/tests/_rpc-parity.ts` reads the request names back out of `rpc-schema.ts` and fails when the hub declares one it does not answer.

```
┌──────────────────────────────┐  parentPort   ┌──────────────────────────────────┐
│  Electron main process       │◄─────────────►│  Backend (backend/main.ts, utility)  │
│  windows · menu · dialogs    │  protocol.ts  │  one hub, N windows:             │
│  single-instance lock        │               │   ProjectSession + server + token│
│  file associations           │               │   each                           │
└──────────────┬───────────────┘               └─────────────────┬────────────────┘
               │ one BrowserWindow per window                    │ http + ws, loopback
               ▼                                                 ▼
        Studio page ◄──────────── token-gated WebSocket RPC ─────┘
```

**The two processes speak a small protocol** (`shared/protocol.ts`), over the message port Electron opens when it forks the backend with `utilityProcess.fork` (`process.parentPort` on the backend's side). The backend also answers on a plain Node IPC channel (`process.send`) when it was forked by `child_process` instead, which is how the smoke test drives the staged bundle under Node. Backend to shell: `ready`, `open-window`, `focus-window`, `set-title`, `dialog`, `confirm-trust`, `notice`, `window-root` and `quit`. Shell to backend: `open-project`, `open-path`, `window-closed`, `dialog-result`, `trust-answer` and `update-status`. Project I/O never crosses it. Each side validates what it receives against a guard at the channel (`isBackendMessage`, `isShellMessage`), so nothing past the boundary handles an untyped frame, and a frame that is not one of the protocol's messages is dropped rather than guessed at. A backend that ends while the application is not quitting is reported in a message before the application exits: one wording for a backend that stopped, another for one that ended before it said `ready`.

**A window is a `ProjectSession`, a loopback server and a token.** The hub (`backend/window-hub.ts`) never draws a window: it asks the shell to. Each window has a server of its own rather than a route on a shared one, so a canvas iframe, which is cross-origin by construction and carries its window's token in its URL, can drive its own project and no other. `backend/handlers.ts` builds the RPC map for one window over that window's session, and `tests/hub-handlers.test.ts` holds its names to `rpc-schema.ts`. Window ids are not reused.

**Dedupe is by normalized root** (resolved, symlinks followed, case-folded on Windows; `backend/roots.ts`), and it is a lookup in memory: opening a project that is open raises that window and answers `focused: true`, `setWindowProject` raises the window that holds the project and binds nothing, and a window is never a duplicate of itself. The page storage of a window is an Electron partition rather than a profile directory: a project's is `persist:project-<hash of its normalized root>`, so one project's layout and settings stay apart from another's and survive the window, and a welcome window takes the lowest free `persist:welcome-<n>`.

**One application instance, and one profile.** The shell pins the application's name and its user-data directory (`Jx Studio` under the platform's application-data directory) before it does anything else, because the single-instance lock lives in that directory and an unpackaged Electron is named `Electron`: left alone, every unpackaged Electron application on the machine would share one lock and one profile with this one. It then takes the lock before it reads anything else, so a second launch has no backend of its own to describe: it hands its project to the first instance and exits, in a quarter of a second as measured. The first instance opens that project, or raises its window. A launch names its project with `--jx-project=<path>` or with a bare argument (`jx-studio ./site`), and the bare argument works whether or not the application is packaged: an unpackaged argv is `electron <switches> <script> …`, so no position in it is the user's, and what is known instead is where the application lives (`app.getAppPath()`), so the script is the one bare argument inside that directory. A bundle cannot ask for its own path: Bun folds `__filename`, `module.filename` and `import.meta.filename` to the source file's name at build time, and `require.main` is Electron's own internal module. Failing both, `JSONSX_PROJECT_ROOT`, then the working directory when it holds a `project.json`; a directory nobody typed has to prove itself, so a launch from `$HOME` is a welcome window. On macOS a `project.json` the user opens with the application arrives as an `open-file` event, possibly before the application is ready, and is queued until the backend says `ready`.

**The shell does the native work.** Pickers are Electron's `dialog.showOpenDialog`, sheet-modal on the focused window, which is the desktop portal on Linux and the system panel elsewhere, so the backend carries no picker of its own. The backend asks (`dialog`) and the shell answers (`dialog-result`), and a cancelled or failed dialog is `null`. On macOS the application menu gains a File menu with New Window and Open Project…, without accelerators: both chords are the commands' `keybinding`, which Studio's keymap dispatches, and a chord with two owners fires twice.

**The site import still needs a Chromium-family browser**, found by `CHROMIUM_BIN`, the `PATH`, or on macOS the standard Chrome and Chromium bundles. Without one the application is whole and the import route is not served; with one it is served behind the window's token. Electron cannot stand in: puppeteer cannot open a page in it, since Electron answers `Target.createTarget` with "Not supported" (measured on Electron 43).

**Environment.** The Electron binary comes from `ELECTRON_BIN`, never from `node_modules`, since the npm package downloads one of about 100 MB. Neither process is started with `ELECTRON_RUN_AS_NODE`: the checkout's runner removes it before starting Electron, and the application removes it before starting the backend, because an Electron host that spawns either (VS Code's extension host sets it for every process) passes it on, and Electron would then run its entry as plain Node and open no window.

**Linux.** Electron 38 and later default `--ozone-platform` to `auto`, so the application is a native Wayland client in a Wayland session with no flag from this repository; no Ozone arguments are passed, and setting them from JavaScript would be too late to matter. The wrapper passes `--class=jx-studio` for X11's `WM_CLASS`, and the application sets the Wayland `app_id` itself, as §9.3 explains. File pickers are Chromium's xdg-desktop-portal client (the FileChooser portal), and Chromium's own non-portal chooser when no portal is running.

**Not covered here.** Packaging, signing, the updater and the release lanes are §7, whose own status (§7.6) says what has and has not yet run. The snap (§9.6) packs the same unpacked build, and what remains open for it is a measurement, not a build: whether this Electron renders with hardware acceleration under the snap's `gpu-2404` interface.

---

## 10. SaaS / Cloud Mode

> **Status: Implemented.** The adapter shipped and is deployed (§10.1), it keeps a project in its git repository (§10.2), and collaboration shipped as a CRDT (§10.3).

### 10.1 Cloud Platform Adapter

> **Status: Implemented.** `packages/studio/src/platforms/cloud.ts`, registered by the studio entry rather than by the shell — see §3.3 and the `yjs` singleton note there.

A cloud adapter replaces filesystem operations with API calls to a remote service. The project root becomes a project ID rather than a filesystem path. All PAL methods translate to REST or WebSocket calls to the cloud API.

Concretely, the shipped adapter is session-bound: every call goes to `/api/v1/p/:owner/:repo/:branch/studio/*` with cookie auth, so the "project id" is the triple in the path. It reports `id: "cloud"`, `canvasUrl: "/canvas.html"` and `openProjectPicker: "repo-list"` — that last one routes Open Project through Studio's own repository picker over `listRepos`, `listRepoProjects` + `importProject`, so `openProject()` is never called (§3.4).

**A project in a subfolder is a session of its own.** The `:branch` segment is a REVISION SPEC: the branch, then `:` and the project folder when the project is not the repository root (`main:sites/marketing`), encoded as one segment, so a folder project's routes have exactly the root's shape. git's `<rev>:<path>` notation is unambiguous for the reason git can use it: `:` is one of the characters a ref name may never contain, so the first colon always ends the branch. The same spelling is the root key (`owner/repo@main:sites/marketing`) and the editor URL (`/edit/owner/repo@main:sites/marketing`, the branch one encoded component and the folder's slashes kept), and a key or path without a colon is the repository root exactly as before. The backend serves that session over the folder's SUBTREE, so every path Studio sends and receives is project-relative, as it is against a dev server opened on a subfolder; the folder goes back on only where the session meets the repository, and a commit patches the repository's root tree with the folder's entries alone. It implements the full git family, the identity and publish members, `subscribeFileEvents` over the session's `/events` WebSocket, `collab`, and `importSite`, which posts to the platform's own `/api/v1/import/site` rather than a session route, because importing is how a cloud project comes into existence and the project-less hub is where it must work. That route has not shipped on the platform yet, so the member answers 404 until it does. It deliberately omits `pickDirectory`, the package install family, `gitClone` and `codeService`; each degrades exactly as its protocol route's `degradation` field describes, which is what makes an omission a documented state rather than a break.

**Classes resolve on the session, and server functions do not run there.** `resolveClass` posts to the session's `/resolve` and `fetchPluginSchema` asks its `/plugin-schema` (`STUDIO_ROUTES.resolveClass` and `STUDIO_ROUTES.pluginSchema` in `@jxsuite/protocol`), with the dev server's bodies and answers, for the classes the platform's Worker bundles over the session's own tree. Both were once omitted, and the cost was the canvas rather than a feature list: the canvas bakes the collections a repeater reads before its first render only through `resolveClass`, so without it the frame fell back to the runtime's own `/__jx_resolve__`, which the studio origin does not serve, and a `ContentCollection` drew as `null` while its Data panel entry read "Loading schema…" for good. `resolveClass` throws on a failed answer, so a platform that predates the route leaves each entry as written; `fetchPluginSchema` answers `null` only for a definitive answer (a `null` schema, or the 404 or 405 of a platform that predates the route), which the panel caches for the session and draws as the class having no settings form; a transient failure (a 5xx, a 401 from an expired session, a dropped connection) throws, is not cached, and the panel says the form could not be loaded and asks again after a short wait. Describing or resolving a bundled class executes no project JS, but a `timing: "server"` function would, so the adapter sets `serverFunctions: false` and the canvas keeps such an entry as "Runs on the live page" (`studio.md` §4.5).

**`$paths` expands on the session too.** `resolvePaths` posts to the session's `/paths` (`STUDIO_ROUTES.paths`) with the dev server's body (`paths`, the page as `page`, the working language as `locale`) and answers its `{ entries }`, so the route-parameter picker offers the same values on every host. The session runs the same extension capability the build runs (`extensions.md` §8), but loads no extension code, since extensions are project code: it answers the core shapes inline and `contentType` through the parser's own `Content.resolvePaths` over the session's content section, which it already bundles for class resolution, only when the project enables the parser. It stores no project secrets and passes no `env`. Any other discriminator, a connector `table` included, answers 501 naming the source, and the picker offers no values for it; the build and the local hosts list those routes. Running a project's extensions in the cloud, and managing its secrets there, are deferred. It throws on a failed answer, as the dev server adapter does, so a platform that predates the route offers no values rather than failing the picker.

**`discoverComponents` is NOT among them, and the reason it once was is worth keeping.** It returned nothing under a blanket "no execution of project JS" posture — but for a JSON component, discovery is a file read and a property lookup, and executes nothing. The posture belongs to the formats that genuinely need a project-supplied parser, not to the whole feature. Omitting it did not cost a feature list: the canvas injects the `$elements` a document's tags need only when the component registry is non-empty, so an empty registry meant no component was ever registered or fetched, and every instance rendered as an unregistered custom element — blank space where the component should be. An omission is only a documented state when something actually degrades gracefully. What it discovers is the project's own JSON components. The npm half of discovery (imports.md §2) reads a manifest out of an installed dependency, and a cloud session's repository has none installed, nor could its canvas load a dependency's module, so the Packages panel's per-element checkboxes and the Insert panel's npm cards do not appear there.

**Reads are coalesced, because on a remote session a read is a round trip.** Component discovery reads up to four hundred files at once, a collection grid dozens, the Languages panel every page; one `GET /file` each is that many trips through the gateway and the session. The adapter routes every `readFile` through a batcher (`packages/studio/src/platforms/read-batcher.ts`) that collects the reads issued in one microtask and sends them as one `POST /files/read` (`filesRead`, §3.1), chunked at `READ_FILES_MAX_PATHS` (200) paths with at most four requests in flight. Callers see only `readFile`, and the rules are what keep that true:

- **A lone read is not a batch.** A window holding one path goes out as the plain `GET /file`, so an editor opening one document sends the same request and surfaces the same error text it always did. Same-path reads in one window share one request and one answer.
- **Errors are per path.** Each answered path carries its content or its own error (404 missing, 415 binary, 413 too large, 502 upstream), and a failure rejects that path's readers alone, with the backend's message.
- **Partial answers are re-asked, not failed.** Paths the backend listed under `omitted` (its path or byte budget ran out) join the next batch. The backend always answers the first path; if an answer settles nothing, the adapter reads the first omission singly, so a backend that breaks that promise slows the client down instead of looping it. A path an answer neither settled nor omitted is read singly rather than left hanging.
- **Fallback is per cause.** A 404 or 405 (or a 200 that is not a JSON object with a `files` array) means the platform predates the route, and batching stops for the rest of the session. So does a 403 `read_only`: an older platform's gateway refuses every non-allowlisted POST from a read-only collaborator before it looks the route up, so that refusal is how a missing route reaches a viewer, and since the route is a declared read it can never succeed there. Any other failure re-serves just that chunk as single reads and batching stays on. A network failure rejects every read in the chunk, as single reads issued then would have failed.
- **Nothing is cached.** Files are mutable and nothing would invalidate a cached read, so a read issued after another settles is a new request. The manifest read the package members share is not a cache either: a caller joins a read of `package.json` already in flight, parses its own copy, and nothing is kept once the read settles.

`probe.idle()` is unaffected by design: it counts each `readFile` call until its own promise settles, so Studio is not idle while a batch carrying reads is open. Collab hydration (§10.3) goes through the same batcher, because the batch route keeps the single read's server-side effect of fetching and storing the file, and it is allowed for read-only sessions.

**The `/events` stream carries deltas, and the subscription repairs their gaps.** The socket carries `{kind:"fs"}` batches, and the gateway replays none of them to a socket that comes back. The adapter no longer says so: the resync reasons `subscribeFileEvents` once took through an `onResync` option are retired (`project-state.md` §3.3), and what a dropped stream missed reaches Studio through the project state subscription, which replays it. The socket reconnects on the same jittered backoff and wake triggers as the collab socket (`collab.md` §2) and carries batches again; a `{kind:"git"}` notice reaches no file handler, since a commit is the subscription's `gitChanged` plus whatever file events it produced. The dev server adapter's `EventSource` reconnects by itself and, on every open after the first, claims its tab's project binding back (a restarted server comes back bound to none). The desktop adapter (`packages/desktop/src/webview/platform.ts`) hands the backend's `onFileEvents` pushes to its one subscriber and drops a batch that arrives while nothing is subscribed. The desktop backend's watcher (`createFsWatcher`, `packages/server/src/refactor/watcher.ts`) is a recursive chokidar watch with `ignoreInitial`, so it announces nothing written before its initial scan finishes; it reports a write only once the file's size has held still for 50 ms (`awaitWriteFinish`, the dev server watcher's setting), exposes the scan's end as a `ready` promise, and hands watch errors to its owner rather than throwing. The window's project session keeps one watcher per root, a re-root onto the folder already watched keeping it; what the watcher never announced (a project scaffolded or opened a moment before its scan finished) reaches Studio as the subscription's snapshot, which the host takes from its own index. The desktop binding is a `projectSubscribe` request on this same socket, the cloud binding a subscribe message on `/events`, and a cloud project's log persists in its Durable Object's SQLite storage across hibernation (`project-state.md` §3.2, §10.1, §10.3). The desktop backend answers `projectSubscribe` (§7.3), and the adapter exposes it as `projectState`; the adapter reports a reconnect to its listener as the end of the subscription, which the backend ended with the old socket, and Studio subscribes again with its cursor. **The `/events` socket replays, where the session serves the cloud binding** (`project-state.md` §3.2). The Cloud adapter asks `GET /project-state` first; a session that answers `{ version: 1 }` serves the binding, and the adapter then opens an `/events` socket of the subscription's own, sends `{ kind: "subscribe", clientId?, epoch?, sinceRev? }` naming the last revision it applied, and is answered either the events it missed or a snapshot, then every later event, from the log the Durable Object keeps in its SQLite storage (the most recent 4096 events or those of the last 24 hours, whichever is fewer, `project-state.md` §13.1). Its saves, deletes and renames name their base on the session's `/project-state/file` and `/project-state/rename` routes, so a stale write is refused with `412` rather than overwriting. The client is `createCloudProjectStateClient` (`@jxsuite/protocol/project-state-cloud`), and the adapter exposes it as `subscribeProjectState`, `writeProjectState`, `deleteProjectState` and `renameProjectState`. A session that answers `404` (the platform before its host ships, `project-state.md` §10.3) is not subscribed to, and Studio has no live account of other writers on it (`studio.md` §9.2) until a later subscribe is answered; the socket above keeps feeding the file tree either way.

**Package operations keep the lockfile in step, and install nothing.** A cloud session has no `node_modules`, so `installDependencies` and `dependenciesNeedInstall` stay omitted and the install-on-open prompt never shows. Add, remove and set-versions are not manifest edits: they go to the session's `/packages/*` routes, which run npm's installer lockfile-only in a container (`@jxsuite/server/packages-service`, server.md §4.1) and write `package.json` and `package-lock.json` back into the shared tree as one change, or nothing when the operation fails, so a cloud commit carries a lockfile a build installs from frozen. `packageVersions` asks the registry from the platform. The container starts on demand, so `warmPackages` posts the session's `/packages/warm` when the Dependencies section opens, without waiting for the answer and ignoring a failure, and the first edit finds it running. An adapter that edited `package.json` itself left a committed lockfile stale and wrote the literal range `latest`.

An `action-required` refusal reaches every member with its members intact, the adapter reports refusals on session routes it was not asked to handle, and it tells the routes outside the session base which project a call is for; §10.4 is that contract.

Because a cloud project _is_ a repository, the adapter sets `createDestination: "repo"` and the New Project modal collects a repository location — owner (personal account or organization), repository name, and visibility — instead of a folder (§4.5). The adapter forwards all three to the API, which resolves the owner against the session login to choose between the personal and organization creation endpoints. Nothing about the destination is defaulted server-side.

### 10.2 Storage Backend

> **Status: Implemented.** `packages/studio/src/platforms/cloud.ts` (`packages/studio/tests/cloud-platform.test.ts`); the upload answer is read by `packages/studio/src/files/media-upload.ts` (`packages/studio/tests/media-upload.test.ts`). The gateway is deployed from outside this repository, so this section states what the adapter asks of it, not how it stores a session.

The cloud backend is **git-backed**. A cloud project is a repository (§10.1), and a session is bound to one repository and one branch. It answers the protocol's routes (§5.1) under the session's base path, over a working tree of that branch:

| Filesystem concept  | Cloud equivalent                                                                                                                                                                                                                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project.json`      | The file at the repository root on the session's branch. `project-info` answers it parsed, as `projectConfig`, and answers `null` for a repository that has none, which `probeRootProject` reports as not a site project.                                                                                                                               |
| Directory listing   | `files` lists the session's working tree: the branch's tree with the session's uncommitted writes applied. A git tree holds no empty directory, so a directory exists while a file is under it, and `createDirectory` sends nothing.                                                                                                                    |
| File read/write     | `file`, `file/bytes`, `file/upload`, `file/rename` and a `file` DELETE, all against the working tree. A write stays uncommitted until `git/commit`, which lands the commit on the repository's branch at once and fails when that branch has moved since the session read it. Every commit is already on the remote, so `git/push` is a sync check.     |
| Component discovery | A walk of the working tree in the adapter: `files` for each directory, the coalesced read (`files/read`) for each document file it finds, `componentMetaFrom` for the answer. It skips `node_modules`, build output and dot-directories and stops at a depth and a file count, because every step is a request. The adapter does not call `components`. |
| A file at a URL     | `raw/` under the session's base path, declared as `documentBaseUrl` together with `assetSpace: "repo"` (§3.1), because the editor's origin is shared and does not serve the site's URL space.                                                                                                                                                           |
| A branch            | A session of its own: `gitCheckout` navigates to that branch's editor URL instead of switching the tree in place.                                                                                                                                                                                                                                       |

The same PAL interface means Studio code doesn't change — only the adapter implementation. Another backend may keep projects in anything it likes: the table is the deployed backend's mapping, and what binds every backend is the list below.

#### What a storage backend MUST declare

Whatever it stores projects in, a backend cannot leave these implicit: none is discoverable from the client, and each one fails silently when guessed.

- **Where a project file is served, and in which URL space.** `documentBaseUrl` plus `assetSpace` (§3.1). A backend whose files are perfectly readable through `readFile` can still be `"repo"` space, because what decides it is what answers `GET /hero.jpg` on the canvas document's origin.
- **Where an upload actually landed.** `uploadFile` answers `UploadResult { path, size? }`, and the `path` is the ANSWER (`studio.md` §9.3). A backend that de-duplicates by content hash, suffixes a collision, or normalizes a name MUST report the path it wrote, or the reference Studio writes into the document names a file that is not there.
- **What it will accept.** `assetCapabilities` — `maxUploadBytes`, `accept`. Optional, and absence means no declared limit; a declared one lets Studio refuse before the round trip and name the number.

A backend that stores bytes MUST return them losslessly. Reading a stored blob through a text decoder is not a display concern: a lenient UTF-8 decode is TOTAL — it answers every input, substituting U+FFFD for each byte it cannot represent, and reports nothing — so a backend that re-encodes what it read destroys the file on the next write that touches it.

### 10.3 Collaboration

> **Status: Implemented**, and not as sketched. The interface below is what this section proposed; the paragraph after it is what shipped. Kept side by side because the difference is the design decision: locks were replaced by convergence.

The sketch was a lock-and-notify model:

```typescript
interface CollaborativePlatform extends StudioPlatform {
  onRemoteChange(callback: (change: FileChange) => void): void;
  lockFile(path: string): Promise<boolean>;
  unlockFile(path: string): Promise<void>;
}
```

What shipped is one optional PAL member — `collab?: (docPath) => Promise<CollabHandle | null>` — over a CRDT (`@jxsuite/collab`, Yjs). There are no locks: two authors edit the same document and the document converges, rather than one of them being refused. The adapter probes `/collab` once and passes the `protocols` the backend lists to the wire client, which offers one as `Sec-WebSocket-Protocol`; a client that offers a subprotocol the server does not echo fails the connection outright ([RFC 6455 §4.1](https://www.rfc-editor.org/rfc/rfc6455#section-4.1)), so an unconditional offer would break co-editing against every backend that predates negotiation.

The member answers in one of three ways: a handle, `null` where no room serves the document, or a rejection whose message is the reason an attach could not open. collab.md §4 maps each to what the author sees.

The member is still additive in the way this section intended: Studio checks for its presence and falls back to solo, file-level saves without it.

### 10.4 Backend-Directed Access

> **Status: Implemented.** `actionRequired` and `OfferedAction` in `packages/protocol/src/problems.ts` and `types.ts`; the refusal reading, the report channel and `performAction` in `packages/studio/src/platforms/cloud.ts`; the dialog, the notices and the account rows in `packages/studio/src/account/`, `packages/studio/src/account-status.ts` and `packages/studio/src/settings/preferences-accounts.ts`.

A backend may refuse an action for a reason the user can do something about — a role they do not hold, a policy their organization set, a plan they are not on, a quota they reached — and may want to tell the user things about their account that no request asked about. Studio carries all of it and decides none of it. **Why** something was refused, **what** the user is offered, and **every word** shown are the backend's; Studio knows only how to show a refusal, offer what the backend offered, run the chosen action through the platform, and do what the backend said to do once it is done. A hosted product's business model therefore lives entirely in the hosted product, and changes there without a release of Studio.

**The refusal.** `action-required` (`PROBLEM_TYPES.actionRequired`, HTTP 403) carries three extension members beside its `detail`:

- `actions` — what the user can do, as `OfferedAction`s: an `id`, a `label` (the button's words), an optional `href` (a page the platform opens for the user), and an optional `primary` (the one a surface leads with). A refusal with no actions is a refusal with nothing to offer, and surfaces it as the plain error it is.
- `heading` — a short heading for the refusal in the backend's words, because RFC 9457's `title` is fixed per type and cannot name the product or the policy.
- `retry` — what Studio does once an action is `done`: `reload` the page (the refusal broke the session, as a project that never opened has), `repeat` (the user runs what was refused again), or `none`.

403 rather than 402: the type is about acting before proceeding, not about payment, and 402 would build one business model into the protocol. The adapter carries the refusal through to the thrown error with every member intact (`platformError`), so any surface can recover it with `platformErrorInfo`.

**Two answers stay 200.** The AI models probe answers `code: "action_required"` with `detail` and `actions` beside `managed: true` (`ai.md` §2.1), because a capability probe that failed would read as a backend that is down. The collaboration probe answers `{collab: false, detail}`, and `negotiateCollab` reports that `detail` as its refusal (`collab.md` §4).

**Refusals nobody caught are reported once.** Session requests are made deep inside the adapter by callers that know nothing of access rules, so `api()` raises every `action-required` refusal on a side channel (`account/action-required.ts`) and still returns it, letting the caller throw its own error in its own words. The flow offers the refusal's actions in one dialog — the heading as its headline, the detail as its message, the primary action as its confirm and one other as its secondary — and applies `retry` once an action is done. A burst of refusals is one dialog, and once the user declines, the reports that arrive on their own stop offering until the page reloads. A deliberate action — New Project, adopting a repository, a publish step — still asks, because that is a new question, and New Project and the repository picker run the action once more when the offer is done.

**Running an action.** `performAction(action)` is the platform's: it opens the action's `href` in a window of its own and resolves `done`, `canceled`, `redirect` (no window could be opened, so the page itself is navigating) or `unknown` (the window closed without saying), and resolves `null` for an action it cannot perform. It opens that window before its first `await`, because it is called from a click and a browser grants a popup only to code still inside one. The cloud adapter hears the outcome from the window itself: wherever the action ends, the backend's page posts `{source: "jx-action", status: "done" | "canceled" | "error", reason?}` to its opener, same-origin, and an `error` rejects with the `reason`. After every outcome but `redirect`, Studio re-reads the account status, because an action is how account state changes; a page a redirect lands back on reads it at boot.

**Unscoped routes are told the project.** The AI and Cloudflare routes are not under the session base, so the bound project rides along as `owner/repo`: in the chat URL's `project` query (the models probe inherits it), in the Cloudflare connect URL's, and in an `X-Jx-Project` header on the Cloudflare proxy, never its query, which is forwarded upstream verbatim. It is a hint for an access rule keyed on the repository; the backend verifies it against the user's own access before it counts.

**What the account status carries.** Beside the GitHub App installations, `AccountStatus` may carry:

- `entries` — rows for Preferences › Accounts (`studio.md` §15): an `id`, a `label`, a one-sentence `detail`, whether it reads as `connected`, and the `actions` it offers. Studio draws them after its own credential rows and runs their actions through `performAction`.
- `notices` — things the backend wants said: an `id`, a `title`, a `message`, a `level` (`info` or `warning`), `actions`, and a `display`. A `banner` notice is drawn on the Start pane while the backend keeps sending it; a `toast` notice is shown once as a toast — which is how the backend announces the result of an action that ended in a full-page round trip, since only it knows what happened.

Both are absent on a platform that has nothing to say, and every surface draws nothing for what is absent.
---

## 11. Implementation Roadmap

> **Status: Removed.** This was a phased checklist, and it is retired: its three open rows are tracked on the sections that specify them (the packaged-window boot check on §3.3, desktop code services on §5.3, and Active/Global component scoping on §6.2 to §6.5), and every other row has shipped.

## 12. Standards Alignment

External standards this specification binds itself to. Vocabulary and cell grammar: [`standards.md`](./standards.md). Electron, electron-builder and Chromium are implementations rather than standards, so §7–§9 cite nothing.

| Standard                                                                                          | Class        | Binds | Evidence                                                                                                                                                                                            | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------- | ------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)                                                | **Subset**   | §5    | packages/protocol/src/problem.ts, packages/protocol/src/problems.ts, packages/protocol/tests/problem.test.ts, packages/studio/src/platform-errors.ts, packages/studio/tests/platform-errors.test.ts | The contract now defines one failure shape, so the platform layer carries one reader instead of five: `problemDetail` reads a problem's `detail`, the legacy `error`, then the type's `title`. A problem's `type` **is** the structured error code the UI already branched on — `problemSlug` derives it and `installUrl` is the extension member its type documents. Absent: `instance`, and the WebSocket RPC envelope, which is a frame rather than a response body. |
| [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252)                                                | **Adopted**  | §3.6  | packages/server/src/oauth-loopback.ts, packages/desktop/src/backend/github-signin.ts, packages/server/tests/oauth-loopback.test.ts, packages/desktop/tests/github-signin.test.ts                    | The desktop signs in through a loopback redirect hosted on the project server: the literal `127.0.0.1` (§8.3), the provider's page in the user's own browser (§8.12), no client secret (§8.5), and a callback exempt from the token gate but not from the Host or Fetch Metadata checks. The browser Studio keeps the device flow, because a page has no loopback server to redirect to.                                                                                |
| [RFC 7636](https://www.rfc-editor.org/rfc/rfc7636)                                                | **Adopted**  | §3.6  | packages/server/src/oauth-loopback.ts, packages/desktop/src/backend/github-signin.ts, packages/server/tests/oauth-loopback.test.ts, packages/desktop/tests/github-signin.test.ts                    | Every authorization-code exchange binds a verifier. `S256` only — `plain` is not implemented, and the test asserts the challenge is not the verifier rather than merely asserting the method string.                                                                                                                                                                                                                                                                    |
| [RFC 8414](https://www.rfc-editor.org/rfc/rfc8414)                                                | **Rejected** | §3.6  | —                                                                                                                                                                                                   | because: the flow this would configure now exists, and the provider it talks to publishes no metadata document at either well-known URI. Discovery would be a request that always 404s, followed by the hard-coded endpoints below it. A second provider that does publish one is what would make this worth having.                                                                                                                                                    |
| [Shared MIME-info Database](https://specifications.freedesktop.org/shared-mime-info-spec/latest/) | **Adopted**  | §7.8  | packages/desktop/jx-studio.mime.xml, packages/desktop/src/main/file-types.ts, packages/desktop/tests/file-association-config.test.ts, packages/desktop/tests/file-types.test.ts                     | `text/x-jxn` is a `sub-class-of` `text/plain` with a `*.jxn` glob, installed to `share/mime/packages` by the Nix package and to the user's data directory by an AppImage. `x-` because the type is unregistered, which is what the shared database uses for one.                                                                                                                                                                                                        |
| [Desktop Entry Specification](https://specifications.freedesktop.org/desktop-entry-spec/latest/)  | **Adopted**  | §7.8  | packages/desktop/jx-studio.desktop, packages/desktop/snap/gui/jx-studio.desktop, packages/desktop/src/main/file-types.ts, packages/desktop/tests/file-types.test.ts                                 | Every entry names `text/x-jxn` in `MimeType`. An AppImage's entry quotes its `Exec` path as the specification asks, escaping `"`, `` ` ``, `$` and `\`.                                                                                                                                                                                                                                                                                                                 |
| [RFC 7519](https://www.rfc-editor.org/rfc/rfc7519)                                                | **Rejected** | §3.6  | —                                                                                                                                                                                                   | because: Jx issues and validates no JWTs. The desktop holds an opaque provider access token, and the loopback server's own gate is a random per-server token compared in constant time. The strongest posture against the JWT BCP's failure modes — `alg: none`, unverified `kid`, confused audiences — is not having a JWT, and adopting one to be conformant would create every risk it then manages.                                                                 |

## Changelog

- **0.8.22-draft** (2027-01-02) — The packaged backend stages @jxsuite/schema's core schema files so project entry schemas compose.
- **0.8.21-draft** (2027-01-01) — §4.5: the desktop and dev-server backends give a created project (not an imported one) a first commit and commit the lockfile of its first install, leaving env files out, and skip it inside an existing repository or where git cannot commit.
- **0.8.20-draft** (2026-12-30) — §3.1 the platform's optional mediaStoreUpkeep member.
- **0.8.19-draft** (2026-12-30) — §3.1 the platform's optional mediaStoreFiles member.
- **0.8.18-draft** (2026-12-30) — §3.1 the optional listMediaStore member.
- **0.8.17-draft** (2026-12-30) — §10.1: the session's /paths loads no extension code; it expands the core shapes and contentType, and answers any other discriminator 501.
- **0.8.16-draft** (2026-12-22) — §10.1: the cloud adapter expands $paths on the session (resolvePaths over /paths), which runs the bundled extension classes' own resolvePaths with no env, so a source needing authentication answers 422 with the reason and secrets management is deferred.
- **0.8.15-draft** (2026-12-22) — §3.1 and §5.4: resolvePaths is the optional member behind the route-parameter picker, and resolveClass bakes the canvas state a chosen parameter binds.
- **0.8.14-draft** (2026-12-22) — The Insert palette lists the components the focused document references apart from the rest of the project, under one All Components section when no document is open, and follows the active tab and pane.
- **0.8.13-draft** (2026-12-10) — §7.7: a scheduled lane submits the newest release's Mac App Store build once an earlier version is out of the queue.
- **0.8.12-draft** (2026-12-08) — Packages capability row and cloud adapter: warmPackages? posts the session's /packages/warm when the Dependencies section opens, fire-and-forget.
- **0.8.11-draft** (2026-12-08) — §10.1: the cloud adapter resolves classes and describes their settings on the session (resolveClass over /resolve, fetchPluginSchema over /plugin-schema, which answers null only for a definitive answer and throws a transient failure) and declares that it runs no server function (serverFunctions: false).
- **0.8.10-draft** (2026-12-04) — The backend stages the live preview's runtime and eraser bundles beside itself, and the smoke test fetches them (§7.4).
- **0.8.9-draft** (2026-12-04) — The cloud adapter's component discovery lists project components only, since a cloud session has no installed dependencies to read a manifest from, and the site project list no longer says only the dev server discovers npm components.
- **0.8.8-draft** (2026-12-04) — §3.3: a launcher started with JX_STUDIO_BOOT_PROBE reports the requests its window's adapter sends and quits once Studio's entry asks for getSettings; CI does not run it yet.
- **0.8.7-draft** (2026-12-04) — §3.6: the GitHub token stays in the launcher. Sign-in answers only that a token is stored, Create GitHub Repository is a launcher request that calls GitHub from the Bun process and answers the new repository's URLs or a refusal, and §3.6 is Implemented.
- **0.8.6-draft** (2026-12-04) — §10.2 states the storage mapping that ships: a cloud project is its git repository, so project.json, directory listings, file reads and writes, commits and component discovery map onto the session's branch and working tree, and §10 no longer names an open part.
- **0.8.5-draft** (2026-12-04) — The desktop backend runs format and lint in its own process from the dev server's implementation, and the packaged app stages the code tools beside its bundle.
- **0.8.4-draft** (2026-12-04) — §3.1: the settings lock spans processes. A patch holds an exclusive lockfile beside the store from the read to the write, a lockfile whose holder is gone or which has outlived any write is broken, a patch that cannot take the lock fails rather than writing without it, and §3.1 is Implemented.
- **0.8.3-draft** (2026-12-04) — §7.7: the Mac App Store build keeps Git for HTTPS remotes only, and refuses another remote with a message naming it.
- **0.8.2-draft** (2026-12-04) — §10.3: the collab member answers a handle, null where no room serves the document, or a rejection carrying the reason an attach could not open, as collab.md §4 maps them.
- **0.8.1-draft** (2026-12-04) — §7.7: `mas-submit` records a build's export compliance answer through the API when the repository variable `MAS_ENCRYPTION` names it, so a release needs no manual step in App Store Connect.
- **0.8.0-draft** (2026-11-23) — §7.3 and §10.1 the backend no longer pushes onFileResync and the adapters report no resync reason; a dropped stream is repaired by the project state subscription.
- **0.7.31-draft** (2026-11-23) — The Cloud adapter subscribes to the session's replaying /events where it serves the project state binding, and saves, deletes and renames with a base.
- **0.7.30-draft** (2026-11-23) — The window's session runs the project state host and answers projectSubscribe, projectWrite and projectDelete over its socket, refusing the unconditional writes to a socket that subscribed (§7.3); the adapter exposes the subscription as projectState and reports a reconnect as its end (§10.1).
- **0.7.29-draft** (2026-11-23) — §7.3 and §10.1 point at project-state.md, which makes the window's session the project state host and replaces resync pushes with a replaying subscription.
- **0.7.28-draft** (2026-11-23) — §10.1 the desktop and dev-server adapters report their first open as "open"; the desktop watcher reports a write once it is whole, exposes its initial scan as ready, keeps one watcher per root across a re-root onto the same folder, and pushes onFileResync "open" each time it is ready; a batch reaching no subscriber becomes one "open" for the next.
- **0.7.27-draft** (2026-11-23) — §3.1: the desktop loopback answers a .jxn document under documentBaseUrl as JSON, as the dev server does.
- **0.7.26-draft** (2026-11-23) — §4.6: a project root that no longer exists answers missing before the trust prompt or any window, and Studio reports it in a dialog.
- **0.7.25-draft** (2026-11-23) — §7.7: the submission skips What's New where Apple refuses it (an app's first version) instead of failing.
- **0.7.24-draft** (2026-11-17) — §7.7: the app declares no export compliance; it is answered per build, because Apple refuses an upload that declares encryption without the documentation's code.
- **0.7.23-draft** (2026-11-17) — §7.7: the Mac App Store build declares its export compliance in the app (ITSAppUsesNonExemptEncryption), so the answer travels with every build.
- **0.7.22-draft** (2026-11-14) — §7.7: a desktop release is submitted to App Review after its upload (the mas-submit job), App Review accepted 8.0.1 (483), and the export compliance answer stays a person's.
- **0.7.21-draft** (2026-11-13) — §7.1 and §9.3: the compiler's native addon is staged as one file beside the backend bundle and built from source by the Nix package, replacing the staged and patched sharp binaries.
- **0.7.20-draft** (2026-11-13) — §9.3: the Nix package adds sharp's RPATH with patchelfUnstable, because nixpkgs' patchelf 0.15.2 corrupts those binaries.
- **0.7.19-draft** (2026-11-13) — §3.5: the preview-navigation override routes the pages Studio opens outside itself (Open in Browser, Publish links, sign-in) and no longer mentions Preview mode; §9.5: the browser's own context menu is left to the canvas margin rather than a link in Preview.
- **0.7.18-draft** (2026-11-08) — §4.5: a created project's file is project.jxn.
- **0.7.17-draft** (2026-11-08) — §7.8: Jx Studio declares .jxn on each channel that can register a file type, an AppImage registers it when asked, and a .jxn that is not Jx Notation is refused by name.
- **0.7.16-draft** (2026-11-08) — The project file may be project.jxn, which the picker offers and opening from the OS recognises by its project node.
- **0.7.15-draft** (2026-11-07) — A search for a project believes the file's name only if its content agrees.
- **0.7.14-draft** (2026-11-07) — What the operating system opens resolves by one rule, and a folder is trusted once before its code runs.
- **0.7.13-draft** (2026-11-06) — Reserve sections for opening a path from the operating system, trusting a project, and file associations, all pending.
- **0.7.12-draft** (2026-11-06) — Installing Jx Studio changes no default: it appears under Open With for .json, and an install removes the claim earlier builds made.
- **0.7.11-draft** (2026-11-06) — Source-control paths are project-relative: the status route covers the project and strips its prefix, pull conflicts name project files the same way, and the commit route commits only the project's changes.
- **0.7.10-draft** (2026-10-31) — §5.1: a pull adopts a dirty file whose working copy is already the remote's instead of reporting a conflict, and git/commit-branch creates a branch off the session's base, refusing an existing name, then discards what it committed.
- **0.7.9-draft** (2026-10-29) — The Electron shell draws the native context menu Electron leaves out: spelling, edit commands, Copy and Copy Link Address where Studio leaves a right-click to the platform.
- **0.7.8-draft** (2026-10-29) — Corrects the Linux x64 AppImage's distribution name to linux-x86_64-JxStudio.AppImage, the name electron-builder gives an x64 AppImage.
- **0.7.7-draft** (2026-10-29) — §9.3: the app declares and ships no extension package; projects install their own.
- **0.7.6-draft** (2026-10-29) — The per-window Bun launcher (bun run chromium) is removed: every build, a development checkout included, runs the Electron application; §9.1, §9.2 and §9.4 are Removed, §9.5 describes the frameless Electron window, and the desktop adapter lives in src/webview/.
- **0.7.5-draft** (2026-10-29) — Desktop source paths follow the reorganization by process: src/main, src/preload, src/backend, src/webview and src/shared.
- **0.7.4-draft** (2026-10-29) — §7.1: the pinned Electron is 43.7.11, which nixpkgs ships (Node 24.21.0, ICU 78.2).
- **0.7.3-draft** (2026-10-29) — Mac App Store: the signed TestFlight build is measured, and App Review's refusal (Bun imports the system ICU) is recorded as the open item.
- **0.7.2-draft** (2026-10-29) — The packaged backend runs on Electron's Node as a utility process and carries no Bun; Studio installs packages with npm's installer, strictly; the cloud keeps package-lock.json in step through a lockfile-only package service.
- **0.7.1-draft** (2026-10-29) — §9.3: the Nix package patches sharp's prebuilt binaries to find libstdc++, and its install check loads sharp on the packaged Electron.
- **0.7.0-draft** (2026-10-27) — The dev server has no Open Project: a window opens its project from ?project= (§8.2), openProject is optional and Studio offers Open Project only on a host that can carry it out (§4.2), and the dev-server adapter omits pickDirectory, so its Location field is typed (§8.2.1).
- **0.6.5-draft** (2026-10-23) — §7.7: the sandboxed build asks for the project folder, keeps a bookmark per folder, restores them before the backend starts, and restarts the backend for a pick no bookmark covers.
- **0.6.4-draft** (2026-10-23) — Adds §7.7, the Mac App Store channel: the mas target, the sandbox entitlements, no updater inside it, and the open question of the backend's access to a picked folder.
- **0.6.3-draft** (2026-10-23) — §7.7: every channel shares the appId com.jxsuite.studio, the identifier registered in the developer portal.
- **0.6.2-draft** (2026-10-23) — §7.7: the Mac App Store lane has uploaded a signed package to App Store Connect once; processing and the sandboxed launch are unmeasured.
- **0.6.1-draft** (2026-10-21) — §7.3: a declared collection source outside the project root is reachable for the file operations, as on the dev server.
- **0.6.0-draft** (2026-10-21) — ElectroBun is removed and the Electron application is the one desktop framework: section 7 becomes the packaging chapter (electron-builder, the staged backend and its smoke test, self-updates through electron-updater, signing and the release lanes), the shared services server and the updater, window and canvas-URL RPC requests are gone, the Windows installer is NSIS with a Store appx in place of the MSI, Linux ships an AppImage, and section 9.3 graduates.
- **0.5.17-draft** (2026-10-21) — Adds the Electron application: Electron as the root process owning every window, a Bun backend owning every project over a validated JSON IPC protocol, one session and server and token per window, single-instance launches, native dialogs and the macOS File menu.
- **0.5.16-draft** (2026-10-21) — The NixOS build draws its window with a frameless Electron shell, so Studio's own titlebar, window buttons and drag region now ship on Linux; records why Chrome 155's windowing controls cannot do this.
- **0.5.15-draft** (2026-10-21) — Records that the unpacked Linux arm64 application was built and run on Ubuntu 24.04, with its staged backend passing the smoke test, and that only the AppImages remain unrun.
- **0.5.14-draft** (2026-10-21) — The Nix package runs the Electron application: a build-time bundle, a wrapper that starts Electron on it, a bare project argument that works unpackaged, and the application's name and profile pinned before its single-instance lock; Electron's default native Wayland replaces the launcher's Ozone flags.
- **0.5.13-draft** (2026-10-21) — The snap runs the Electron application like every other channel (9.6); 9.7 is Implemented, and the snap's hardware-accelerated rendering is recorded as unmeasured rather than as a reason to keep a second shell.
- **0.5.12-draft** (2026-10-21) — The launcher's Electron shell also runs on macOS (opt-in through ELECTRON_BIN): an application menu, the Dock identity and AppleScript pickers; --class is Linux-only and ELECTRON_RUN_AS_NODE no longer leaks into the shell.
- **0.5.11-draft** (2026-10-17) — §6.1 names resolveCanvasDocument, not the removed collectTags.
- **0.5.10-draft** (2026-10-07) — Open Project on the cloud picks a project folder within the chosen repository (listRepoProjects, and importProject's dir), and a cloud project's root key, editor URL and session revision carry that folder in git's rev:path notation (§4.1, §4.2, §10.1).
- **0.5.9-draft** (2026-10-04) — §3.1 a backend that sets DirEntry.version may answer a documentBaseUrl request with an immutable cache lifetime only when ?v= is a version it issued and it returns exactly the bytes that version names, an older one included (the browser keeps that answer for good, so Studio keeps versions true); an unrecognized v and every unversioned URL keep the revalidating response. §10.1 the cloud adapter reports its event stream's first open as an "open" resync.
- **0.5.8-draft** (2026-10-04) — §10.1 the cloud /events socket reconnects on jittered backoff with wake triggers and reports onResync: reconnect on every open after the first, commit on a committed git notice; the dev server's EventSource and the Chromium shell's RPC socket report reconnect the same way.
- **0.5.7-draft** (2026-10-04) — §10.4 backend-directed access: an action-required refusal (HTTP 403, actions, heading, retry) reaches every adapter member intact, session refusals nobody caught are reported once and their actions offered, the AI and Cloudflare routes are told the bound project, AccountStatus carries platform account entries and notices, and the platform gains performAction.
- **0.5.6-draft** (2026-10-01) — §3.1 an optional protocol route may be an adapter-internal optimisation with no interface member, filesRead the first; §10.1 the cloud adapter coalesces the reads issued in one tick into POST /files/read, chunked at 200 paths with four in flight, re-asking omitted paths and falling back to one GET per path on an older platform (a 404, a 405, a 403 read_only refusal of a viewer, or a 200 that is not a ReadFilesResult object).
- **0.5.5-draft** (2026-10-01) — Snap Store package for Ubuntu: the Nix-built app tree with Canonical's Chromium build and the gnome runtime's hardware-accelerated graphics stack, in a strict snap (§9.6); the Nix package now ships only the desktop app's production dependencies, with every first-party extension declared and an install check that resolves the launcher (§9.3).
- **0.5.4-draft** (2026-09-29) — Project creation adopts what it creates itself — opening a new window when a different project is already showing, leaving it untouched.
- **0.5.3-draft** (2026-09-29) — Census against the code: §3.1, §3.3, §5.3, §6.1 to §6.5, §7.4 and §9.3 marked with what ships, §3.6 re-marked Partial because the webview is handed the GitHub token, §10 re-marked Implemented over its open §10.2, the header corrected to Partial, and the implementation roadmap retired onto its feature sections.
- **0.5.2-draft** (2026-09-29) — The nested style rules the generated class carries are spec.md §9.2, not this spec's §9.2.
- **0.5.1-draft** (2026-09-29) — §3.1 the PAL gains readFileBytes, an optional raw-bytes read, because readFile decodes UTF-8 and turns an image into replacement characters, and on the desktop the loopback asset URL taints a canvas while CORS is banned outright.
- **0.5.0-draft** (2026-09-29) — §3.3 a launcher announces itself on __jxLauncher from its boot module's first import, the build refuses an init bundle that resolved electrobun from node_modules (the 5.0.0 to 5.1.3 defect), and a document that declared a boot module never falls back to the dev-server adapter; §3.4 Studio shows a boot-failure state naming the recorded error; §4.5 and §8.2.1 pickDirectory resolves null only for a cancel and Browse shows any rejection under Location.
- **0.4.16-draft** (2026-09-29) — §7.3a the shared services server gates its AI route with the per-process token the import route already required, refuses non-loopback Hosts, and advertises the bound literal 127.0.0.1.
- **0.4.15-draft** (2026-09-29) — §10.1 names the cloud adapter's importSite and the /events WebSocket it uses, rather than an omission and SSE.
- **0.4.14-draft** (2026-09-12) — §7.1 webview box names @jxsuite/ui in place of Lit + Spectrum.
- **0.4.13-draft** (2026-09-02) — Only authored sizes are emitted: a block-level box in normal flow drops the width and height a browser measured, so an imported layout stays fluid instead of pinned to the capture viewport.
- **0.4.12-draft** (2026-09-02) — A control that declares which panel it expands becomes a native disclosure, with the flow deciding whether a pair is a details element or a popover.
- **0.4.11-draft** (2026-09-02) — Import pairs a control with the panel it opens from the accessibility contract a site already ships, and emits a popover whose closed state lives in :popover-open rather than the base rule.
- **0.4.10-draft** (2026-09-01) — Import emits one file per image family, rewrites readable interactions to native markup, and samples each breakpoint twice so responsive styles carry declared values rather than measured ones.
- **0.4.9-draft** (2026-08-31) — The PAL member table names listExtensionCatalog, the extension catalogue a backend answers for itself (extensions.md §9.2).
- **0.4.8-draft** (2026-08-28) — Distinguish the window's own icon (favicon-driven, studio.md 11.2) from the taskbar/dock icon (StartupWMClass) in section 9.3.
- **0.4.7-draft** (2026-08-27) — The files route answers in stable path order, in every backend.
- **0.4.6-draft** (2026-08-27) — The PAL is project-relative in both directions; an adapter translates a request space or a reply space, never both.
- **0.4.5-draft** (2026-08-27) — Both launchers preview the working tree live at real routes; Build Site keeps the compiler, and leaving the webview is stated to be one-way.
- **0.4.4-draft** (2026-08-26) — the Import tab chooses how many breakpoints the project keeps, and what an import emits is normative (§4.5).
- **0.4.3-draft** (2026-08-26) — Typechecking resolves the ElectroBun SDK from the pinned vendor/electrobun submodule; .hutch/devkit stays the build sysroot.
- **0.4.2-draft** (2026-08-26) — Packages capability row: the registry seam is `packageVersions?` (each dependency's own latest), not `outdatedPackages?`.
- **0.4.1-draft** (2026-08-26) — the Import source hands its brief to the assistant, which runs the import; the git-init obligation moves to whatever creates the project (§4.5).
- **0.4.0-draft** (2026-08-25) — StudioPlatform writes user settings as patches (set/remove) rather than replacing the whole map, so one window cannot clear another's; and §3.6 states which store a credential belongs in.
- **0.3.24-draft** (2026-08-25) — §3.1: a platform declares assetSpace beside documentBaseUrl; §10.2 (Pending → Partial): what a storage backend must declare, including that stored bytes come back losslessly.
- **0.3.23-draft** (2026-08-25) — 10.1 removes discoverComponents from the cloud adapter's omissions: deriving component metadata from a JSON document executes nothing, and returning an empty registry left the canvas unable to register or fetch any component at all.
- **0.3.22-draft** (2026-08-24) — §7 records the ElectroBun 2 toolchain boundary: the electrobun npm devDependency selects Hutch, Cottontail and ElectroBun together (no machine-wide install and no release pin in hutch.config.ts), the SDK is projected into .hutch/devkit, the main process is pinned to bun explicitly, and stable installers drop the channel prefix that the updater feed keeps.
- **0.3.21-draft** (2026-08-24) — 3.1 states that documentBaseUrl may be absolute or root-relative, and that a root-relative value is resolved against the canvas origin because the canvas composes it as new URL(path, base) — a relative base throws and fails the whole canvas mount.
- **0.3.20-draft** (2026-08-23) — 3.1 adds the Canvas member family and states that the canvas needs project files at a URL rather than behind readFile: documentBaseUrl defaults to the canvas origin plus projectRoot and must be set by a platform whose root is an identifier rather than a served path.
- **0.3.19-draft** (2026-08-22) — 10 SaaS/Cloud is Partial rather than Future: the adapter shipped and is deployed (10.1 Implemented, with what it implements and what it deliberately omits), collaboration shipped as a CRDT rather than the sketched lock model (10.3), and 10.2's storage table is marked Pending because the deployed backend is git-backed.
- **0.3.18-draft** (2026-08-22) — 3.3 the init bundle loads through a declared boot slot rather than an exact-string replace on the shipped document.
- **0.3.17-draft** (2026-08-22) — §9.2: the session watches a project or nothing — a root with no project.json is declined rather than scanned recursively.
- **0.3.16-draft** (2026-08-22) — §9.2: the launcher adopts its working directory as a project root only when that directory holds a project.json — a named root is still taken at its word.
- **0.3.15-draft** (2026-08-21) — §9.3: released builds are published to jxsuite.cachix.org and the flake names it, so a consumer substitutes jx-studio instead of building it; verify-cache proves that after each release. The release also builds aarch64-linux as an advisory leg beside the x86_64 gate, and nix.yml runs on pushes to main so pull requests inherit a warm Actions cache for the npm tarball derivations cache.nixos.org cannot serve.
- **0.3.14-draft** (2026-08-20) — §9.3: the desktop entry ships under a stable id and claims the app_id Chromium actually gives an --app window, so the taskbar/dock can resolve the brand icon.
- **0.3.13-draft** (2026-08-20) — Chromium launcher reaches PAL parity: its own adapter over createProjectServer (§9.1), multi-window through a cross-process window registry (§9.4), a server-to-client push channel behind live sidebar sync and focus, buildSite behind View: Open in Browser, appInfo for the About screen, and an OS-opener fallback so preview links and sign-in leave the app at all (§3.5, §9.5). New Window becomes the `view.newWindow` command rather than a native-menu-only item, and the native menu drops its duplicate accelerators (§4.2a).
- **0.3.12-draft** (2026-08-19) — §9.3 documents the release branch as the ref a Nix consumer pins, and the nix build that gates it; corrects the install phase, which has used cp -r plus a dangling-symlink prune and src/chromium/index.ts since before this text was written.
- **0.3.11-draft** (2026-08-16) — §3.6 the desktop signs in with an RFC 8252 loopback redirect and PKCE; the token rests in a 0600 credential store, not localStorage. RFC 8414 and RFC 7519 recorded Rejected as vacuous. Closes gap:native-oauth and gap:oauth-pkce.
- **0.3.10-draft** (2026-08-16) — §5 the contract's failure half is specified — one RFC 9457 registry; gap:backend-failure-contract closed.
- **0.3.9-draft** (2026-08-15) — Add §12 Standards Alignment; §5 marked Partial — the Backend API Contract specifies no failure shape.
- **0.3.8-draft** (2026-08-13) — Open Project asks where a project should open (§4.2a): New Window is routed through pickProject + openProjectInNewWindow, and the outcome is reported rather than the target.
- **0.3.7-draft** (2026-08-11) — Name the pane context bar's resolving-with popover rather than the tab bar, which P8 deleted.
- **0.3.6-draft** (2026-08-03) — §3.1/§5.1: findReferences? PAL member and the GET /__studio/references route — the read side of the rename refactor's walker.
- **0.3.5-draft** (2026-08-02) — searchFiles, gitShow and openExternal RPC handlers registered on both launchers; styles/ staged into the packaged app.
- **0.3.4-draft** (2026-07-31) — List the cfConnect? PAL member in the Publish/identity family — it ships in StudioPlatform and backs the hosted Cloudflare OAuth flow, but the table omitted it.
- **0.3.3-draft** (2026-07-29) — PAL: launcher-only capabilities (updater, windowControls) stay off the StudioPlatform interface; adapter factories infer their return type and assert conformance instead of annotating it away.
- **0.3.2-draft** (2026-07-29) — The desktop shell routes Studio preview links to the user's default browser via Utils.openExternal (§3.5).
- **0.3.1-draft** (2026-07-25) — Repo picker gains a repository-access footer: per-installation manage links, install-on-another-account, and Refresh.
- **0.3.0-draft** (2026-07-25) — New Project requires a user-chosen destination: StudioPlatform gains the required createDestination declaration, createProject takes a required destination (path parent or repo owner/name/visibility), and §4.5 defines the create flow. No backend picks a location.
- **0.2.7-draft** (2026-07-24) — Cloud platform registers inside studio.js via a window.__jxCloud signal (single yjs for collab).
- **0.2.6-draft** (2026-07-24) — Document packaged static-data staging into app/bun (create templates, starters) and postBuild bundle verification.
- **0.2.5-draft** (2026-07-22) — Proper spec versioning (`05c12d47`).
- **0.2.4-draft** (2026-07-22) — Machine-readable spec status vocabulary + generated status page (`dd415a70`).
- **0.2.3-draft** (2026-07-17) — Align spec.md, site-architecture, desktop, server, extensions with reality (`22b8777f`).
- **0.2.2-draft** (2026-07-13) — Run formatter (`3cc957c0`).
- **0.2.1-draft** (2026-05-20) — Run formatter (`bfb5b932`).
- **0.2.0-draft** (2026-05-17) — Remove auto-detection script and update documentation for NixOS desktop runtime (`e9983802`).
- **0.1.6-draft** (2026-05-16) — Update desktop spec (`51dba223`).
- **0.1.5-draft** (2026-04-23) — Oxfmt (`4497af55`).
- **0.1.4-draft** (2026-04-23) — Rebrand to jxsuite (`39a3fffe`).
- **0.1.3-draft** (2026-04-22) — Consolidate project config schema and rename as such (`de9d0638`).
- **0.1.2-draft** (2026-04-16) — Landing site + working exports + release-it + linting (`b3861f9e`).
- **0.1.1-draft** (2026-04-15) — Rebrand to Jx / Jx Platform (`55a35cfd`).
- **0.1.0-draft** (2026-04-15) — Implement platform abstraction (`ccaeabf9`).

---

_Jx Studio Desktop Architecture Specification v0.8.22-draft_
