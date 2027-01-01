/**
 * Studio Backend Protocol — the canonical route table. The dev server (@jxsuite/server) is the
 * reference implementation; every other backend (desktop RPC bridge, cloud platforms) serves the
 * same shapes, either at these literal paths or through an equivalent transport. Optional routes
 * mostly back optional StudioPlatform members — Studio degrades without them, as described by each
 * entry's `degradation`. A few back no member at all: an adapter uses them to serve members it
 * already has more cheaply (`filesRead`), and their `degradation` is the route they stand in for.
 *
 * @license MIT
 */

/** Bumped when a route's request/response shape changes incompatibly. */
export const STUDIO_PROTOCOL_VERSION = 1;

export type StudioRouteMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface StudioRoute {
  path: string;
  method: StudioRouteMethod;
  /**
   * True when a backend may omit the route: its PAL member is optional, or it has no member and an
   * adapter falls back to another route.
   */
  optional: boolean;
  /** One-line contract summary. */
  summary: string;
  /** What Studio does when an optional route is absent. */
  degradation?: string;
}

const route = (
  method: StudioRouteMethod,
  path: string,
  summary: string,
  degradation?: string,
): StudioRoute => {
  const declared: StudioRoute = {
    method,
    path,
    optional: degradation !== undefined,
    summary,
  };
  if (degradation !== undefined) {
    declared.degradation = degradation;
  }
  return declared;
};

/**
 * Every protocol route, keyed by a stable name. Paths are the dev server's literal `/__studio/*`
 * endpoints; transport-mapped backends (RPC, gateway prefixes) preserve the sub-path and shapes.
 */
export const STUDIO_ROUTES = {
  // ─── Session / project ────────────────────────────────────────────────────
  activate: route("POST", "/__studio/activate", "Bind the backend to a project root"),
  project: route("GET", "/__studio/project", "Root project metadata {name, root}"),
  /**
   * The project state stream (project-state.md §3.2, §10.2): the active project's host, served as
   * Server-Sent Events, separate from the reload stream because that one deliberately replays
   * nothing. The cursor travels as `Last-Event-ID`, so a browser's own reconnection resumes it.
   */
  projectEvents: route(
    "GET",
    "/__studio/project/events",
    "The active project's state as Server-Sent Events: the first frame (`event: subscribe`) " +
      "answers the subscribe that `Last-Event-ID: <epoch>:<rev>` names (none, or one the log no " +
      "longer holds, is a snapshot), and each later `event: project` frame carries " +
      "`{epoch, events}` with `id: <epoch>:<rev>`. `?clientId=` names the client. The stream " +
      "closes when the host ends the subscription; activating another project starts a new " +
      "epoch (specs/project-state.md §3.2)",
    "A client reconnects by subscribing again with its cursor (project-state.md §3.3); the " +
      "reload stream's fs frames carry no revision and are never replayed.",
  ),
  /**
   * A rename as one operation (project-state.md §9, §10.2): the host plans the move and every
   * reference rewrite, applies them from an outbox that rolls back on failure, and answers what it
   * did or why it refused.
   */
  projectRename: route(
    "POST",
    "/__studio/project/rename",
    "A rename as one operation: the body is a RenameOperation {opId, from, to, policy, " +
      "dirtyReferrers, rewrites?} with project-relative paths (each rewrite's contents a " +
      "WireContents) → RenameOperationResult: {ok: true, rev, files, references, errors, buffers, " +
      "…} once every step is applied, or {ok: false, reason, message, paths} with every file as it " +
      "was (specs/project-state.md §9)",
    "Studio renames through fileRename, whose move and rewrites are separate writes with no " +
      "rollback, and a dirty referrer is rewritten on disk under its buffer.",
  ),
  projectInfo: route(
    "GET",
    "/__studio/project-info",
    "Probe a directory: {isSiteProject, projectConfig?, directories?}",
  ),
  resolveSite: route(
    "GET",
    "/__studio/resolve-site",
    "Resolve the owning site of a file path {sitePath, projectConfig?, fileRelPath?}",
  ),
  sites: route(
    "GET",
    "/__studio/sites",
    "Enumerate site projects [{config, path}] (backs listProjects)",
    "The welcome screen's Projects catalogue stays hidden.",
  ),
  createProject: route(
    "POST",
    "/__studio/create-project",
    "Scaffold a project at a caller-chosen destination → {root, config}",
  ),
  starters: route(
    "GET",
    "/__studio/starters",
    "Starter templates (StarterInfo[])",
    "The New Project picker offers only blank/templates.",
  ),
  importSite: route(
    "POST",
    "/__studio/import-site",
    "Clone a live website into a project; streams NDJSON progress",
    "The New Project Import tab is unavailable.",
  ),

  // ─── Filesystem ───────────────────────────────────────────────────────────
  files: route(
    "GET",
    "/__studio/files",
    "List a directory (DirEntry[]) in stable path order; an entry may carry an opaque content " +
      "`version` the backend vouches for; with ?glob=<pattern>, search matching files project-wide",
  ),
  fileRead: route("GET", "/__studio/file", "Read a file's text content"),
  /**
   * Many reads in ONE round trip, for a backend whose every request is a network hop.
   *
   * The first optional route with no `StudioPlatform` member behind it: the PAL keeps `readFile`,
   * and an adapter for such a backend coalesces the reads issued in one tick into this call itself
   * (specs/desktop.md §3.1, §10.1). Callers never see it, so a backend without it costs latency and
   * nothing else — which is why the dev server, whose reads are loopback, does not serve it.
   *
   * The answer is partial by design, never a 400: past `READ_FILES_MAX_PATHS` paths or the
   * backend's byte budget, the rest come back in `omitted` for the client to ask again, and the
   * first path is always answered so that asking again makes progress. Each answered path carries
   * its own outcome, because one missing file is not a failed batch. It is a READ: a read-only
   * session may call it, and whatever a single `fileRead` does on the backend's side (a cloud
   * session fetches and stores the file it serves) this does per path too.
   */
  filesRead: route(
    "POST",
    "/__studio/files/read",
    "Read many files' text content {paths} → ReadFilesResult {files: [path, {content} | " +
      "{error: {status, code?, message}}][], omitted}. At most READ_FILES_MAX_PATHS (200) paths " +
      "and a backend byte budget per call: the excess is listed in `omitted` (never a 400) and " +
      "the first path is always answered. Per-path errors: 404 missing/deleted, 415 binary, 413 " +
      "too large, 502 upstream. Allowed for read-only sessions; keeps fileRead's server-side effects",
    "Adapters fall back to one fileRead per path.",
  ),
  fileWrite: route(
    "PUT",
    "/__studio/file",
    'Write a file\'s text content. With `If-Match: "<hash>"` (or `If-None-Match: *` for a ' +
      "create) and `Jx-Write-Id`, the body is the bytes of a conditional write → {ok, rev, hash, " +
      "path} and an ETag, or 412 precondition-failed {path, docId, diskHash} when the base is " +
      "stale (specs/project-state.md §5); without them it is last-writer-wins",
  ),
  fileDelete: route(
    "DELETE",
    "/__studio/file",
    "Delete a file. With `If-Match` (a file) or a `{files}` body (a directory) and " +
      "`Jx-Write-Id`, a conditional delete → {ok, rev, path}, or 412 precondition-failed when " +
      "the base is stale (specs/project-state.md §5)",
  ),
  fileUpload: route(
    "POST",
    "/__studio/file/upload",
    "Upload binary content to a path → UploadResult {path, size?}. `path` is the answer, not an " +
      "echo: a store that de-duplicates, suffixes, or normalizes names reports what it really wrote",
  ),
  /**
   * A project file's raw BYTES, as an answer rather than as a URL.
   *
   * `fileRead` cannot serve this and never could: it answers `readFile(abs, "utf8")`, and Bun
   * replaces every byte sequence that is not valid UTF-8 with U+FFFD — so a JPEG round-trips
   * through it as mojibake, silently and losslessly-looking. A caller that wants to DECODE a
   * project image (Studio's image editor) needs the bytes intact.
   *
   * Distinct from {@link documentRaw}, which serves files at a URL a `<img src>` or a `fetch` in
   * the canvas realm can name. That is the right shape for rendering and the wrong one for reading:
   * on the desktop the canvas origin is a cross-origin loopback, and `server.md` §4.2 bans CORS
   * outright, so nothing in the shell can read those bytes back. This route is addressed by the
   * PAL, not by a document, which is what lets every backend answer it the same way.
   *
   * `Cache-Control: no-store`, deliberately unlike `fileRead`'s `max-age=5`: the caller is an
   * editor about to overwrite the file, and five seconds of staleness is an edit applied to the
   * wrong bytes.
   */
  fileBytes: route(
    "GET",
    "/__studio/file/bytes",
    "A project file's raw bytes, undecoded — the read side of `fileUpload`, for a caller that must " +
      "not go through UTF-8",
    "Studio can only read a project file as text, so any surface that must decode one stays hidden.",
  ),
  /**
   * A project file as its own BYTES, at its own URL.
   *
   * `fileRead` answers `{ path, content }`, which is right for the editor and useless to the
   * renderer: `@jxsuite/runtime` resolves a component `$ref` with `fetch(url).then(r => r.json())`
   * and expects the DOCUMENT, and an `<img src>` cannot be a JSON envelope at all. So a backend
   * whose origin does not serve the site's own URL space serves this instead, declares `assetSpace:
   * "repo"`, and Studio addresses every project file under it.
   *
   * The path is appended to the prefix, so this is the one route whose `path` is a PREFIX rather
   * than a whole path. It was a textual assertion on both sides of the cloud seam before it was a
   * route; naming it here is what makes that assertion a contract.
   */
  documentRaw: route(
    "GET",
    "/__studio/raw/",
    "A project file as its own bytes, at its own URL — the mount a canvas renders against when " +
      "the editor origin does not serve the site's URL space. The project-relative path is " +
      "appended to this prefix",
    "The canvas cannot address project files by URL, so a host whose origin does not serve the " +
      "site URL space renders no component $refs and no images.",
  ),
  fileRename: route(
    "POST",
    "/__studio/file/rename",
    "Rename/move (+ refactor report). `from`/`to` are server-root-relative; every path in the " +
      "report is relative to the active project (specs/server.md §4.1)",
  ),
  references: route(
    "GET",
    "/__studio/references",
    "Where a file or a component tag is used (?path=&tag=, at least one) → ReferencesResult " +
      "{files, filesReferencing, refsTotal} — the read side of the rename refactor's own walker, " +
      "cached until the backend's watcher sees the tree move (backs findReferences). `?path=` is " +
      "server-root-relative and every path in the answer is relative to the active project; a " +
      "target outside that project is a 400, never a zero-result 200 (specs/server.md §4.1)",
    'Usage counts are hidden: no "Used on N pages" in the inspector, no Selection: Find Usages, ' +
      "and delete/rename confirmations state no reference count.",
  ),
  locate: route("POST", "/__studio/locate", "Find a file by name → {path | null}"),
  collab: route(
    "GET",
    "/__studio/collab",
    "Realtime co-editing: a WebSocket upgrade speaking the @jxsuite/collab wire envelope (one " +
      "socket per project, documents multiplexed by path; y-protocols sync + project-level " +
      "awareness in lib0 binary frames — see @jxsuite/collab/envelope for the frame layout and " +
      "the docEpoch/doc-reset lifecycle). A plain GET (no Upgrade) answers {collab, protocols, " +
      "version} as the capability probe, and `protocols` is the subprotocol negotiation: the " +
      "client offers one of them as Sec-WebSocket-Protocol and the server echoes it, or the " +
      "client offers none when the server advertises none, because RFC 6455 §4.1 fails a " +
      "connection whose offer went unechoed.",
    "Realtime co-editing is unavailable; Studio edits solo with file-level saves",
  ),

  // ─── Documents / components / formats ─────────────────────────────────────
  components: route(
    "GET",
    "/__studio/components",
    "Discover components (ComponentMeta[]): the project's component documents, plus one " +
      '`source: "npm"` entry per custom element an installed dependency\'s Custom Elements ' +
      "Manifest declares",
  ),
  cem: route(
    "GET",
    "/__studio/cem",
    "Custom-elements manifest of an npm dependency",
    "Dependency components lose prop/slot metadata.",
  ),
  formats: route(
    "GET",
    "/__studio/formats",
    "The project's format registry entries plus a sibling `extensions` array — per enabled " +
      "extension its manifest identity and project-section contributions (ExtensionsInfo[]; " +
      "backs listFormats and listExtensions).",
    "Only .json documents open (backs listFormats); descriptor-contributed settings sections " +
      "do not appear.",
  ),
  extensionCatalog: route(
    "GET",
    "/__studio/catalog",
    "Extensions this backend can OFFER (ExtensionCatalogEntry[]) — the shipped first-party " +
      "catalogue plus any package in the project's own dependencies exporting a jx-extension.json, " +
      "each marked with whether the host resolves it without a project install and whether the " +
      "project has it installed. A capability rather than a constant: a Worker ships a fixed set " +
      "of extension packages (specs/extensions.md §5.5). Backs listExtensionCatalog.",
    "The Extensions section offers no catalogue; adding an extension stays a typed package name.",
  ),
  projectSchemas: route(
    "GET",
    "/__studio/project-schemas",
    "The project's generated entry documents (project.schema.json / document.schema.json), " +
      "PRE-BUNDLED into self-contained schemas — {project, document} (backs fetchProjectSchemas). " +
      "Regenerated on demand when missing or older than project.json.",
    "The JSON editor falls back to the bundled core schemas (extension sections get no " +
      "editor validation/completion).",
  ),
  format: route(
    "POST",
    "/__studio/format",
    "Dispatch a format capability {format, action: parse|serialize, source?|doc?}",
    "Non-JSON documents cannot be parsed/serialized (backs formatAction).",
  ),
  paths: route(
    "POST",
    "/__studio/paths",
    "Expand a page's $paths value with the site build's own resolver {paths, page?, locale?} → " +
      "{entries}, _meta included (backs resolvePaths)",
    "The resolving-with popover offers URL-parameter values only for a value list, a JSON data " +
      "file or a literal-array $paths.",
  ),
  pluginSchema: route(
    "GET",
    "/__studio/plugin-schema",
    "Extract a $studio schema from a class source: ?src=&prototype?=&base? → {schema, error?}, " +
      "schema null when the class has none (backs fetchPluginSchema)",
    "Plugin property panels fall back to generic JSON editing.",
  ),
  /**
   * Resolve a class-prototype config, the runtime's `/__jx_resolve__` pipeline at the protocol's
   * path. The body is the state entry's own members plus `$src`, `$base` (the document's URL) when
   * the caller knows it, and `$locale` (the editor's working language) when it has one; `_project`
   * and `_document` are the backend's to inject. The route's locale is the one the `$base` document
   * is served in, else `$locale`, and a `$locale` the project does not declare is refused with a
   * 400 (server.md §3.2). The answer is the class's resolved JSON value, which the canvas bakes
   * into the render as a plain value.
   *
   * Studio asks through `resolveClass` so a host whose page origin serves no `/__jx_resolve__` (a
   * cloud session, whose canvas is the studio's own origin) can still draw a collection.
   */
  resolveClass: route(
    "POST",
    "/__studio/resolve",
    "Resolve a class-prototype config {$prototype, $src, $base?, $locale?, ...config} → the class's " +
      "resolved JSON value (backs resolveClass)",
    "The canvas leaves class-backed state to the runtime's own /__jx_resolve__, a repeater over " +
      "a collection draws its template alone where that is not served, and the route-param " +
      "picker offers no entries.",
  ),
  codeFormat: route(
    "POST",
    "/__studio/code/format",
    "Format a function body {code, args?} → {code, errors}",
    "The function editor opens a body as stored (codeService returns null).",
  ),
  codeLint: route(
    "POST",
    "/__studio/code/lint",
    "Lint a function body {code, args?} → {diagnostics}",
    "Code editors show no lint markers.",
  ),

  // ─── Site build ───────────────────────────────────────────────────────────
  /**
   * Build the site to its output directory, so what a reader opens is what the author sees.
   *
   * `View: Open in Browser` runs this first. Without it the reader gets whatever the last build
   * left on disk — which for most projects is nothing, and for the rest is yesterday — while the
   * canvas beside them shows today. A preview that silently shows stale output is worse than one
   * that says it cannot open.
   *
   * The reply also names `url`, the ORIGIN the result is browsable at. It is not this server's:
   * these paths mean the project's SOURCES, and a built page addresses its own OUTPUT by the same
   * paths (`/components/x.js` is the formula module here and the custom element there), so a
   * backend serves the built site somewhere of its own and says where.
   *
   * A backend that cannot run the compiler at all — a hosted one executes no project JS and has no
   * bundler, image pipeline or filesystem — may instead serve the working tree as a site and let
   * the runtime assemble each page in the reader's browser. `mode` reports which happened, and an
   * absent `mode` means `built`, so a backend predating the field keeps its meaning.
   */
  buildSite: route(
    "POST",
    "/__studio/build",
    "Build or render the site → {routes, files, errors, mode?, url}",
    "Build Site reports that this target cannot build.",
  ),

  /**
   * Preview the site LIVE at a route, with no build on the path.
   *
   * The sibling of `buildSite` and what `Open in Browser` reaches first. Nothing is compiled: the
   * working tree is composed on demand and the runtime assembles each page in the reader's browser,
   * so what opens carries edits nobody has saved (see `previewOverlay`).
   *
   * `reused` is the answer a caller must honour: `true` means a client already holding this
   * project's preview took the route, and opening a tab anyway would leave the author with two on
   * one project.
   */
  previewSite: route(
    "POST",
    "/__studio/preview",
    "Preview the working tree at a route → {routes, files, errors, mode, url, reused}",
    "Open in Browser falls back to buildSite.",
  ),

  /**
   * The unsaved bytes a live preview reads before the disk.
   *
   * POST publishes one document's bytes, DELETE retracts one (or all, with no path). The editor
   * owns the lifecycle — it knows which documents are dirty and when a save, a close or a discard
   * ends that — so a backend stores what it is told and decides nothing.
   */
  previewOverlay: route(
    "POST",
    "/__studio/preview/overlay",
    "Publish (POST) or retract (DELETE) a document's unsaved bytes in the project named by ?root= → 204; a request that names no project, a project never activated, or one that is not the active project → 409 conflict",
    "A live preview shows the last saved state instead of the editor's.",
  ),

  // ─── Packages ─────────────────────────────────────────────────────────────
  packages: route(
    "GET",
    "/__studio/packages",
    "List declared dependencies, installed or not (PackageInfo[])",
  ),
  packagesAdd: route(
    "POST",
    "/__studio/packages/add",
    "Add a registry dependency, writing package.json and package-lock.json together",
  ),
  packagesRemove: route(
    "POST",
    "/__studio/packages/remove",
    "Remove a dependency, writing package.json and package-lock.json together",
  ),
  packagesInstall: route(
    "POST",
    "/__studio/packages/install",
    "Install the declared dependencies (npm's installer, writing package-lock.json)",
    "Install/reinstall affordances are hidden; add, remove and version updates still work where the backend serves them (a cloud session updates the lockfile without installing).",
  ),
  packagesNeedsInstall: route(
    "GET",
    "/__studio/packages/needs-install",
    "Whether node_modules is stale",
    "The install-on-open prompt never shows.",
  ),
  packagesVersions: route(
    "GET",
    "/__studio/packages/versions",
    "Newest published version of each dependency (PackageVersionInfo[])",
    "The Latest column stays empty and the update affordances are hidden.",
  ),
  packagesSetVersions: route(
    "POST",
    "/__studio/packages/set-versions",
    "Rewrite dependency ranges and install (lockfile-only where nothing installs)",
    "Bulk version updates are hidden.",
  ),
  packagesWarm: route(
    "POST",
    "/__studio/packages/warm",
    "Start the package service ahead of an operation without waiting for it → 202; safe to repeat",
    "The first package operation pays the package service's start-up.",
  ),

  // ─── Git ──────────────────────────────────────────────────────────────────
  gitStatus: route(
    "GET",
    "/__studio/git/status",
    "The project's working-tree status (GitStatusResult), project-relative",
  ),
  gitBranches: route("GET", "/__studio/git/branches", "Branch list (GitBranchesResult)"),
  gitLog: route("GET", "/__studio/git/log", "Recent commits (GitLogEntry[])"),
  gitStage: route("POST", "/__studio/git/stage", "Stage files"),
  gitUnstage: route("POST", "/__studio/git/unstage", "Unstage files"),
  gitCommit: route(
    "POST",
    "/__studio/git/commit",
    "Commit the project's staged (else all its dirty) files",
  ),
  gitPush: route("POST", "/__studio/git/push", "Push (cloud: sync check — commits land on push)"),
  gitPull: route("POST", "/__studio/git/pull", "Pull/fast-forward; 409 {conflicts} on overlap"),
  gitFetch: route("POST", "/__studio/git/fetch", "Refresh remote tracking state"),
  gitCheckout: route("POST", "/__studio/git/checkout", "Switch branches"),
  gitCreateBranch: route("POST", "/__studio/git/create-branch", "Create a branch"),
  gitCommitBranch: route(
    "POST",
    "/__studio/git/commit-branch",
    "Commit the change set as a NEW branch off the session's base, then take it out of this one " +
      "→ GitCommitBranchResult; 409 branch_exists",
    "A publish the remote conflicts with reports the conflict alone, and Send for review stays " +
      "refused on a branch whose every commit is live.",
  ),
  gitDiff: route("GET", "/__studio/git/diff", "Unified diff of dirty files (or one path)"),
  gitShow: route("GET", "/__studio/git/show", "File content at a ref"),
  gitDiscard: route("POST", "/__studio/git/discard", "Discard working changes"),
  gitInit: route("POST", "/__studio/git/init", "Initialize a repository"),
  gitAddRemote: route("POST", "/__studio/git/add-remote", "Add a remote"),
  gitClone: route(
    "POST",
    "/__studio/git/clone",
    "Clone a repository",
    "The welcome screen hides Clone Git Repository.",
  ),
  gitPr: route(
    "POST",
    "/__studio/git/pr",
    "Open a pull request → PullRequestInfo",
    "Studio falls back to a direct GitHub API call with the user's token.",
  ),

  // ─── Media in an external store (specs/storage.md §9) ─────────────────────
  mediaStoreList: route(
    "GET",
    "/__studio/storage/list",
    "One page of a folder of a store the project declares ?store=&folder=&cursor= → StoreListing " +
      "{entries, cursor?}; generated sizes are never named (backs listMediaStore)",
    "The media library and the pickers offer the project's own files only.",
  ),
  mediaStoreInfo: route(
    "GET",
    "/__studio/storage/info",
    "What a store allows and how it is set up ?store= → MediaStoreInfo {capabilities, delivery, " +
      "maxWidth?} (backs mediaStoreFiles.describe)",
    "Studio shows a store's files and changes none of them.",
  ),
  mediaStoreRead: route(
    "GET",
    "/__studio/storage/file",
    "A store file's bytes ?store=&path= → the file, never cached (backs mediaStoreFiles.read)",
    "Studio shows a store's files and changes none of them.",
  ),
  mediaStoreWrite: route(
    "PUT",
    "/__studio/storage/file",
    "Write a store file from the raw body ?store=&path=&new=1 → StoreEntry; with new=1 a name in " +
      "use is a 409 conflict. An image's sizes are made afterwards (backs mediaStoreFiles.write)",
    "Studio shows a store's files and changes none of them.",
  ),
  mediaStoreDelete: route(
    "DELETE",
    "/__studio/storage/file",
    "Remove a store file ?store=&path= → {ok}; its sizes stay for the published site (backs " +
      "mediaStoreFiles.remove)",
    "Studio shows a store's files and changes none of them.",
  ),
  mediaStoreMove: route(
    "POST",
    "/__studio/storage/move",
    "Rename a store file {store, from, to} and rewrite the project's references to it → " +
      "RenameResult (backs mediaStoreFiles.move)",
    "Studio shows a store's files and changes none of them.",
  ),
  mediaStoreOptimize: route(
    "POST",
    "/__studio/storage/optimize",
    "Start making the optimized sizes a store's images lack {store}, or join the pass already " +
      "running → MediaStoreOptimizeProgress (backs mediaStoreUpkeep.optimize)",
    "Settings offers no Optimize images; `jx storage optimize` does the same.",
  ),
  mediaStoreOptimizing: route(
    "GET",
    "/__studio/storage/optimize",
    "How far that pass is ?store= → MediaStoreOptimizeProgress (backs mediaStoreUpkeep.progress)",
    "Settings offers no Optimize images; `jx storage optimize` does the same.",
  ),
  mediaStorePrune: route(
    "POST",
    "/__studio/storage/prune",
    "List a store's unused optimized sizes {store, dryRun}, and remove them when dryRun is false " +
      "→ MediaStorePruneResult (backs mediaStoreUpkeep.prune)",
    "Settings offers no Remove unused sizes; `jx storage prune` does the same.",
  ),

  // ─── Data surface (connector domain owner console) ───────────────────────
  // These routes intentionally bypass table permission rules — the backend boundary
  // (dev-server loopback/token, cloud collaboration permission) is the gate
  // (specs/extensions.md §13). Secret VALUES never ride them; env-var NAMES only.
  dataConnections: route(
    "GET",
    "/__studio/data/connections",
    "Connector connections with configured/missingSecrets/isDefault state, reachable table " +
      "names, and registry-descriptor provider metadata (DataConnectionsResponse; backs " +
      "dataConnections)",
    "The connections settings section shows no status, and data-domain actions stay hidden.",
  ),
  dataConnectionTest: route(
    "POST",
    "/__studio/data/connections/test",
    "Probe an entry of a section whose entries name a provider {connection, section?} → " +
      "DataConnectionTestResult; `section` defaults to `connections` (backs dataConnectionTest)",
    "The Test Connection action is hidden.",
  ),
  dataPush: route(
    "POST",
    "/__studio/data/push",
    "Additive schema push {connection?, dryRun?} → DataPushResult (plan of DataPushStep[], " +
      "applied, warnings/errors; backs dataPush)",
    "The Push Schema action is hidden; schemas deploy via `jx db push` instead.",
  ),
  dataRows: route(
    "GET",
    "/__studio/data/rows",
    "Page a table (DataRowsQuery params, its sort `dir` sent as `orderDir`) → DataRowsResult {rows, total, columns} (backs dataRows)",
    "The data grid is unavailable.",
  ),
  dataInsertRow: route(
    "POST",
    "/__studio/data/rows",
    "Insert a row {table, connection?, values} → {row} (backs dataInsertRow)",
    "The data grid hides its add-row footer.",
  ),
  dataUpdateRow: route(
    "PUT",
    "/__studio/data/rows",
    "Update a row keyed on its primary key {table, connection?, pk, set} → {row} (backs " +
      "dataUpdateRow)",
    "Data grid cells are read-only.",
  ),
  dataDeleteRow: route(
    "DELETE",
    "/__studio/data/rows",
    "Delete a row (?table=&pk=&connection=) → {ok} (backs dataDeleteRow)",
    "The data grid hides row deletion.",
  ),

  // ─── Secrets (names only) ─────────────────────────────────────────────────
  secretsList: route(
    "GET",
    "/__studio/secrets",
    "Configured secret env-var NAMES, never values (SecretsListResponse; backs listSecrets)",
    "Secret fields cannot show set/unset state.",
  ),
  secretsSet: route(
    "PUT",
    "/__studio/secrets",
    "Write/remove secrets in the backend store (.dev.vars locally) {set?, remove?} → names " +
      "(backs setSecrets)",
    "The secret form control renders disabled; secrets are edited in .dev.vars by hand.",
  ),

  // ─── Environment (extensions.md §13.2) ─────────────────────────────────────
  environment: route(
    "GET",
    "/__studio/environment",
    "Every env var the project's server code reads, with who needs it (EnvironmentResponse; " +
      "backs environment)",
    "The Environment section lists the project file's env key alone.",
  ),
  remoteSecretsList: route(
    "GET",
    "/__studio/cf/secrets",
    "The deployed Worker's or Pages project's secret NAMES, read with the X-CF-Token and " +
      "X-CF-Account headers (RemoteSecretsResponse; backs remoteSecrets)",
    "The Environment section has no Cloudflare column; secrets are set with wrangler.",
  ),
  remoteSecretsSet: route(
    "PUT",
    "/__studio/cf/secrets",
    "Set/remove the deployment's secrets {set?, remove?} → names (backs setRemoteSecrets)",
    "The Environment section cannot push a secret to Cloudflare.",
  ),

  // ─── AI proxy ─────────────────────────────────────────────────────────────
  aiChat: route(
    "POST",
    "/__studio/ai/chat",
    "StreamEvent SSE chat proxy {messages, tools, systemPrompt, model}",
  ),
  aiModels: route("GET", "/__studio/ai/models", "Model catalogue (AiModelsResponse)"),

  // ─── Cloudflare publish surface ───────────────────────────────────────────
  cfProxy: route(
    "POST",
    "/__studio/cf/proxy",
    "Allowlisted Cloudflare API passthrough {path, method?, body?} (backs cfApi)",
    "The Publish panel explains the git-push publishing path instead.",
  ),
} as const satisfies Record<string, StudioRoute>;

/** A stable route name in {@link STUDIO_ROUTES}. */
export type StudioRouteName = keyof typeof STUDIO_ROUTES;

/** Every route name, in declaration order. */
function routeNames(): StudioRouteName[] {
  /*
   * SAFETY: StudioRouteName is derived from this very literal (`keyof typeof STUDIO_ROUTES`), its
   * members are readonly under `as const`, and nothing in the protocol adds keys at runtime, so its
   * own enumerable string keys are exactly the StudioRouteName members.
   */
  return Object.keys(STUDIO_ROUTES) as StudioRouteName[];
}

/** Names of every route a minimal (core) backend must implement. */
export function coreRouteNames(): StudioRouteName[] {
  return routeNames().filter((name) => !STUDIO_ROUTES[name].optional);
}

/**
 * Names of the optional routes (each backs an optional StudioPlatform member, or is an adapter's
 * optimisation with a fallback).
 */
export function optionalRouteNames(): StudioRouteName[] {
  return routeNames().filter((name) => STUDIO_ROUTES[name].optional);
}
