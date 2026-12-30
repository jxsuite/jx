/// <reference lib="dom" />
import type { CollabHandle } from "@jxsuite/collab/provider";
import type {
  ContentTypeSchema,
  JsonObject,
  JxMutableNode,
  JxPath,
  ProjectConfig,
} from "@jxsuite/schema/types";

// ─── Wire types (the Studio Backend Protocol) ───────────────────────────────
/* The request/response shapes every backend serves live in @jxsuite/protocol;
   re-exported here so existing `../types` imports keep working. */

import type {
  AppInfo,
  AssetCapabilities,
  OfferedAction,
  CfAccountSummary,
  CfConnection,
  CfConnectOutcome,
  CodeServiceResult,
  ComponentMeta,
  DataConnectionsResponse,
  DataConnectionTestResult,
  DataPushResult,
  DataRowDelete,
  DataRowInsert,
  DataRowsQuery,
  DataRowsResult,
  DataRowUpdate,
  DirEntry,
  ExtensionCatalogEntry,
  ExtensionsInfo,
  FsEvent,
  GitBranchesResult,
  GitCommitBranchResult,
  GitLogEntry,
  GitStatusResult,
  ImportProgressEvent,
  ImportReadyEvent,
  ImportSiteOptions,
  ImportSiteSummary,
  JsonValue,
  PackageInfo,
  PackageOpResult,
  PackageVersionInfo,
  ProjectListEntry,
  ProjectSchemasResponse,
  RecentProjectEntry,
  StoreRef,
  MediaStoreInfo,
  MediaStoreListRequest,
  MediaStoreMoveRequest,
  MediaStoreOptimizeProgress,
  MediaStorePruneRequest,
  MediaStorePruneResult,
  MediaStoreWriteRequest,
  StoreEntry,
  ResolvePathsRequest,
  StoreListing,
  ResolvePathsResult,
  ReferencesResult,
  RenameResult,
  KeyValuePatch,
  SecretsSetResponse,
  StarterInfo,
  UploadResult,
  CloudflareAuth,
  EnvironmentResponse,
  RemoteSecretsResponse,
} from "@jxsuite/protocol";
import type { ProjectStateClient } from "@jxsuite/protocol/project-state-frames";
import type { ScriptSide } from "@jxsuite/schema/document-scripts";

export type {
  AiModelInfo,
  AiModelsResponse,
  AppInfo,
  OfferedAction,
  RetryHint,
  CfAccountSummary,
  CfConnection,
  CfConnectOutcome,
  CodeServiceResult,
  ComponentMeta,
  ComponentSlotMeta,
  DataColumnMeta,
  DataConnectionInfo,
  DataConnectionsResponse,
  DataConnectionTestResult,
  DataConnectorInfo,
  DataPushRequest,
  DataPushResult,
  DataPushStep,
  DataRowDelete,
  DataRowInsert,
  DataRowsQuery,
  DataRowsResult,
  DataRowUpdate,
  DirEntry,
  ExtensionCatalogEntry,
  ExtensionContributionInfo,
  ExtensionProjectBlock,
  ExtensionSectionInfo,
  ExtensionsInfo,
  FsEvent,
  GitBranchesResult,
  GitCommitBranchResult,
  GitFileStatus,
  GitLogEntry,
  GitStatusResult,
  ImportBreakpointPolicy,
  ImportProgressEvent,
  ImportReadyEvent,
  ImportSiteOptions,
  ImportSiteSummary,
  JsonValue,
  PackageInfo,
  PackageOpResult,
  PackageVersionInfo,
  ProjectListEntry,
  ProjectSchemasResponse,
  PullRequestInfo,
  RecentProjectEntry,
  ReferenceFile,
  ReferenceHit,
  ReferencesResult,
  RenameResult,
  SecretsListResponse,
  KeyValuePatch,
  SecretsSetResponse,
  StarterInfo,
  CloudflareAuth,
  EnvironmentResponse,
  EnvironmentVariable,
  RemoteSecretsResponse,
} from "@jxsuite/protocol";

/** Repository-access onboarding state returned by `StudioPlatform.getAccountStatus`. */
export interface AccountStatus {
  /**
   * GitHub App installations (personal + organization) visible to the signed-in user. `manageUrl`
   * is that installation's own settings page, where the user widens which repositories the App can
   * reach; absent when the platform cannot report one.
   */
  installations: { id: number; account: string | null; manageUrl?: string }[];
  /** Where to install the App (github.com/apps/<slug>/installations/new), when known. */
  appInstallUrl?: string;
  /** Rows the platform adds to Preferences › Accounts (desktop.md §10.4). Absent: none. */
  entries?: AccountEntry[];
  /** Things the platform wants said: Start-pane banners and one-time toasts. Absent: none. */
  notices?: AccountNotice[];
}

/**
 * A row the platform adds to Preferences › Accounts. Every word is the platform's; Studio draws it
 * after its own credential rows and runs its actions through `performAction`.
 */
export interface AccountEntry {
  /** Stable — the row's `data-account`, prefixed so it can never collide with Studio's own. */
  id: string;
  /** What the row is about. */
  label: string;
  /** One sentence: where the user stands, and the next move when there is one. */
  detail: string;
  /** Whether the row reads as active. */
  connected?: boolean;
  /** What the user can do from the row. */
  actions?: OfferedAction[];
}

/**
 * Something the platform wants said that no request asked about (desktop.md §10.4). A `banner` is
 * drawn on the Start pane while the platform keeps sending it; a `toast` is shown once — which is
 * how a platform announces how an action that left the page ended.
 */
export interface AccountNotice {
  id: string;
  title: string;
  message: string;
  level?: "info" | "warning";
  display?: "banner" | "toast";
  actions?: OfferedAction[];
}

/**
 * How {@link StudioPlatform.performAction} ended.
 *
 * - `done` — the platform says the action completed.
 * - `redirect` — no window could be opened, so the whole page is navigating to the action. The caller
 *   must draw nothing more: the document is on its way out.
 * - `canceled` — the user closed the action's window having said so.
 * - `unknown` — the window closed, or the wait ran out, without anything being said.
 */
export type ActionOutcome =
  | { status: "done" }
  | { status: "redirect" }
  | { status: "canceled" }
  | { status: "unknown" };

/** A repository visible to `StudioPlatform.listRepos` (the add-existing-repository picker). */
export interface RepoInfo {
  owner: string;
  name: string;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  permission: "admin" | "write" | "read" | "none";
  /** Already recognized as a Jx project (topic-tagged / cataloged). */
  isJxProject: boolean;
}

/**
 * One folder of a repository that holds a `project.json`, as `StudioPlatform.listRepoProjects`
 * finds it: a place Open Project can start a session from.
 */
export interface RepoProjectLocation {
  /**
   * The folder, relative to the repository root, without leading or trailing slashes; `""` is the
   * root.
   */
  dir: string;
  /** The `name` its `project.json` declares, when the platform read one; absent otherwise. */
  name?: string;
}

/** Every project a repository holds, as far as the platform could look. */
export interface RepoProjects {
  /** The branch the scan read: the repository's default branch. */
  branch: string;
  /** Each folder holding a `project.json`, the root first and the rest in path order. */
  locations: RepoProjectLocation[];
  /**
   * The repository was too large to list in one read, so a project may exist that `locations` does
   * not name. The picker offers a typed folder when this is set.
   */
  truncated: boolean;
}

/**
 * Where a new project is written. The New Project modal collects this from the user and the backend
 * MUST honor it — no backend may pick a destination on its own (see
 * `StudioPlatform.createDestination`).
 *
 * - `"path"`: `parent` is an absolute filesystem directory; the project lands at
 *   `parent/<directory>`.
 * - `"repo"`: a remote repository — `owner` is a GitHub account or organization login, `repo` the
 *   repository name, `private` its visibility.
 */
export type CreateProjectDestination =
  | { kind: "path"; parent: string }
  | { kind: "repo"; owner: string; repo: string; private: boolean };

/**
 * What a site build reports back.
 *
 * `errors` is a list rather than a thrown exception because a partial build still produced pages:
 * the author is better served by opening the page they asked for with the failures named beside it
 * than by a refusal that says only that something went wrong.
 */
export interface SiteBuildResult {
  routes: number;
  files: number;
  errors: string[];
  /**
   * How the backend produced what {@link url} serves.
   *
   * `"built"` is compiler output — what the published site will literally be. `"live"` is the
   * working tree rendered as a site: the same pages at the same routes, assembled by the runtime in
   * the reader's browser rather than prerendered, because the backend cannot run a build at all.
   *
   * The distinction is reported rather than hidden because the two differ in ways a reader would
   * otherwise be misled by — a live preview has no prerendered HTML, no optimized images, no
   * islands and no server-timing results — and because a live preview has something a build does
   * not: it shows the tree as it stands, unsaved edits included. Absent means `"built"`, so a
   * backend that predates this keeps its meaning.
   */
  mode?: "built" | "live";
  /**
   * Origin the built site is browsable at, e.g. `http://127.0.0.1:41234`.
   *
   * The backend names it because only the backend knows it: the built site is served on a port of
   * its own, not on the editor's, since the editor's paths mean the project's SOURCES and a built
   * page means its own output by the very same paths. Absent when the backend serves no preview,
   * and `View: Open in Browser` then says so rather than guessing an origin.
   */
  url?: string;
}

/**
 * What a live site preview reports back.
 *
 * Everything {@link SiteBuildResult} carries, plus the one answer only a live preview can give:
 * whether the reader already had a tab on this project.
 */
export interface SitePreviewResult extends SiteBuildResult {
  /**
   * A tab already holding this project's preview took the route, so open nothing.
   *
   * The caller MUST honour it. One tab per project is the contract, and a caller that opens a
   * second one anyway gives the author two tabs on the same project — which is precisely what
   * retargeting the first one exists to prevent. `false` means the backend has no live client, or
   * had one that did not answer, and the caller should open a tab itself.
   */
  reused?: boolean;
}

/** The URL space a canvas origin answers for media: published site URLs, or project-relative paths. */
export type AssetSpace = "site" | "repo";

/**
 * One request to a format class's capability (`POST /__studio/format`, or the desktop RPC of the
 * same name): `parse` reads `source` into a Jx document, `serialize` writes `doc` back out as text,
 * and the answer is that document or that text. The backend refuses an action the format does not
 * declare, so `action` stays an open name.
 */
export interface FormatActionRequest {
  action: string;
  format: string;
  source?: string | undefined;
  /** The document to serialize, merged with its frontmatter. */
  doc?: JxMutableNode | undefined;
  options?: { mode?: string | undefined; frontmatter?: boolean | undefined } | undefined;
}

/** What a host does with the files of an external store the project declares (storage.md §9). */
export interface MediaStoreFiles {
  /** What the store allows and how it is set up. */
  describe: (store: string) => Promise<MediaStoreInfo>;
  read: (request: StoreRef) => Promise<ArrayBuffer>;
  /** Answers the file as stored, or null when `ifAbsent` was asked for and the name is in use. */
  write: (request: MediaStoreWriteRequest, data: Blob) => Promise<StoreEntry | null>;
  remove: (request: StoreRef) => Promise<void>;
  /** Rename a file and rewrite the project's references to it. */
  move: (request: MediaStoreMoveRequest) => Promise<RenameResult>;
}

/** Upkeep of the optimized sizes an external store keeps, for an author who asks for it. */
export interface MediaStoreUpkeep {
  /** Start making the sizes the store's images lack, or join the pass already running. */
  optimize: (store: string) => Promise<MediaStoreOptimizeProgress>;
  progress: (store: string) => Promise<MediaStoreOptimizeProgress>;
  /** Remove the sizes whose image is gone, or with `dryRun` only list them. */
  prune: (request: MediaStorePruneRequest) => Promise<MediaStorePruneResult>;
}

export interface StudioPlatform {
  id: string;
  projectRoot: string;
  /**
   * URL of the canvas iframe document. Optional: when set (chromium serves it from the project
   * server under the studio namespace), the iframe host uses it; otherwise the host falls back to
   * the default dev-server path. Not keyed on `id`.
   */
  canvasUrl?: string | undefined;
  /**
   * Base URL the canvas fetches PROJECT FILES from — component `$ref`s, `$src` modules, images.
   *
   * The renderer resolves a `$ref` with `fetch(url).then(r => r.json())` from inside the iframe, so
   * project files have to exist at a URL, not merely behind {@link readFile}. Hosts that serve the
   * project tree from their web root need no value here: the default is `<canvas
   * origin>/<projectRoot>/`, which is what the dev server and the desktop loopback both already
   * answer.
   *
   * A host whose project files are NOT at a URL-shaped `projectRoot` must set this. Jx Cloud is
   * one: its `projectRoot` is the identifier `owner/repo@branch`, nothing served the tree, and
   * every `$ref` fetch landed on the SPA fallback — which answers HTML at **200**, so `res.ok`
   * passed and the parse died on `Unexpected token '<'`. Images failed the same way in silence.
   *
   * May be absolute or root-relative — a root-relative value is resolved against the canvas origin,
   * because the canvas uses this as `new URL(path, base)` and a relative BASE throws. A missing
   * trailing `/` is added: without it `new URL` drops the last segment.
   */
  documentBaseUrl?: string;
  /**
   * What the canvas ORIGIN answers for a SITE URL — and therefore how Studio must address media.
   *
   * `"site"` (the default when absent): the canvas origin already serves the published site URL
   * space, so `/hero.jpg` and `/styles/main.css` resolve on their own and Studio touches neither.
   * The dev server and the desktop loopback both do — `serveProjectFile` in `@jxsuite/server` IS
   * that URL space — so neither declares anything here and both stay byte-identical.
   *
   * `"repo"`: the host serves PROJECT-RELATIVE paths under {@link documentBaseUrl}, and nothing
   * answers the site URL space. Studio resolves each authored reference to the project file it
   * names and rebases that path onto `documentBaseUrl`. Inert without one — a host that says its
   * site URLs are wrong without saying what is right has told Studio nothing it can act on.
   *
   * This is about the ORIGIN, not the backend: a host whose files are perfectly reachable can still
   * be `"repo"` space, because what decides it is what answers `GET /hero.jpg` on the document the
   * canvas is running in.
   */
  assetSpace?: AssetSpace;
  /**
   * What this backend will accept as an upload, when it says.
   *
   * Absent, or any field absent, means "no declared limit", and Studio must not invent one — a
   * limit it made up is a file the user cannot upload for no reason anyone can name. A DECLARED
   * limit is different: Studio refuses before spending the round trip and names the number in the
   * refusal, and narrows the file picker's `accept` to match.
   */
  assetCapabilities?: AssetCapabilities;
  activate: (root?: string) => Promise<void>;
  /**
   * Present a native project dialog and bind the chosen project to this window. Absent (the dev
   * server, whose windows open a project from `?project=`), and with no `openProjectPicker` either,
   * Studio offers no Open Project at all.
   */
  openProject?: () => Promise<{
    config: ProjectConfig;
    handle: { root: string; name: string; projectConfig: ProjectConfig };
  } | null>;
  /**
   * How "Open Project" picks a project. Absent: `openProject()` owns picking (the native dialog).
   * `"repo-list"`: Studio shows its repository picker over `listRepos` + `importProject`
   * (write-access repositories) and opens the choice through the recent-projects path —
   * `openProject()` is never called. Cloud sets this: its sessions are URL-bound, so there is no
   * backend dialog to delegate to.
   */
  openProjectPicker?: "repo-list";
  probeRootProject: () => Promise<{
    meta: { root: string; name: string };
    info: {
      isSiteProject: boolean;
      projectConfig?: ProjectConfig | null;
      directories?: string[];
    };
  } | null>;
  listDirectory: (dir: string) => Promise<DirEntry[]>;
  readFile: (path: string) => Promise<string>;
  /**
   * A project file's raw bytes — what {@link readFile} cannot answer.
   *
   * `readFile` decodes as UTF-8, and every byte sequence that is not valid UTF-8 becomes U+FFFD on
   * the way through. That is invisible and irreversible: a JPEG read this way is not a corrupted
   * JPEG, it is a string of replacement characters that no decoder will ever turn back into an
   * image. So a caller that must DECODE a project file — the image editor — needs this instead.
   *
   * **The `<img>` route is not an alternative, on the one platform that matters most.** A preview
   * `src` from `files/media-paths.ts` can be a cross-origin loopback URL while the shell sits on
   * another origin, so drawing it into a canvas taints the canvas and `toBlob()` throws; and
   * `server.md` §4.2 bans CORS outright, because the whole loopback security model rests on the
   * browser refusing cross-origin reads. Bytes through the PAL become a same-origin `Blob`, so
   * tainting stops being a thing that can happen rather than a thing that is worked around.
   *
   * Optional, and feature-detected like every optional member: a backend without it simply does not
   * offer the image editor or a file's Duplicate, which is the honest degradation
   * `specs/desktop.md` §3.1 asks for.
   */
  readFileBytes?: (path: string) => Promise<ArrayBuffer>;
  writeFile: (path: string, content: string) => Promise<void>;
  /**
   * Store bytes at a project path, and report where they really landed.
   *
   * The result's `path` is the ANSWER, not an echo: a backend may de-duplicate by content hash,
   * append a collision suffix, or normalize a name, and the reference Studio writes into the
   * document has to name what was actually written. This was `Promise<unknown>` and every caller
   * used the REQUESTED path, so any such backend produced documents pointing at files that are not
   * there.
   */
  uploadFile: (path: string, data: string | File | Blob | ArrayBuffer) => Promise<UploadResult>;
  deleteFile: (path: string) => Promise<void>;
  /**
   * Move a file and rewrite the project's references to it.
   *
   * `from` and `to` are project-relative, and so is every path in the report — including
   * `references.files[].path` and the `errors[].path` naming a document the refactor could not
   * write. An adapter over a backend with a different path space translates the REQUEST or the
   * REPLY, never both: which one needs translating is a property of that backend's route, and doing
   * both silently assumes it echoes its own input space (specs/desktop.md §3.1).
   */
  renameFile: (from: string, to: string) => Promise<RenameResult>;
  /**
   * Where a file or a component tag is used across the project — the read side of the same walker
   * `renameFile` writes through. Backs `capability.findReferences`, and with it the inspector's
   * "Used on N pages", `Selection: Find Usages`, and the reference count inside every delete and
   * rename confirmation.
   *
   * Optional so a backend without the route hides those three renderings rather than reporting a
   * confident zero — the one answer a destructive dialog must never invent. Every shipped host
   * implements it: the walker lives in `@jxsuite/server`, which desktop and cloud both run.
   *
   * At least one of `path` / `tagName` must be given. A `path` naming a component document
   * contributes its own root tag, so one call answers "as a file AND as an element" together.
   *
   * `path` is project-relative going in, and every path coming back is too. A backend that cannot
   * place the target inside the active project MUST fail rather than answer zero.
   */
  findReferences?: (target: { path?: string; tagName?: string }) => Promise<ReferencesResult>;
  createDirectory: (path: string) => Promise<void>;
  /**
   * Subscribe to backend filesystem change events for the active project. Returns an unsubscribe
   * function. Optional: platforms without a watcher omit it and the sidebar stays manual-refresh.
   *
   * The events are deltas for the file tree, and Studio repairs no gap in them: the project state
   * subscription ({@link subscribeProjectState}) replays what a dropped stream missed, and a
   * platform without it has no gap repair at all (`studio.md` §9.2). An older adapter that still
   * takes a second `{ onResync }` argument is never passed one.
   *
   * An empty batch says the repository moved with no file event (a commit made by another client of
   * a shared session): Studio reads git status again and changes nothing else.
   */
  subscribeFileEvents?: (handler: (events: FsEvent[]) => void) => () => void;
  /**
   * Subscribe to the host's project state (`project-state.md` §3): send `request`, answer with the
   * host's subscribe answer, and hand every later batch of events to `listener.events` until the
   * next call replaces the subscription, reporting its end through `listener.ended`. Studio sends
   * its cursor on every connect, the first included, and subscribes again on a gap or an end: a
   * reconnect is a subscribe with `{ epoch, sinceRev }` (`project-state.md` §3.3).
   *
   * Optional. It is the only account Studio takes of other writers' changes: its content store
   * (`project-state.md` §11.1), the caches derived from it, the open tabs and the canvas's
   * definitions all follow it, and Studio recognises its own writes by their bytes. A call that
   * rejects before any has answered means the host does not serve it (yet): Studio then follows no
   * other writer, writes unconditionally, and asks again with a growing delay (`studio.md` §9.2).
   */
  subscribeProjectState?: ProjectStateClient["subscribe"];
  /**
   * Write a file naming the bytes it replaces (`project-state.md` §5): a stale `baseHash` answers
   * `{ ok: false, conflict }` and leaves the disk untouched, rather than throwing. While its
   * subscription is served, Studio saves a tab through it with the tab's base hash
   * (`project-state.md` §6.1), and through `writeFile` otherwise. Optional, beside
   * `subscribeProjectState`.
   */
  writeProjectState?: ProjectStateClient["write"];
  /**
   * Delete a file or directory naming what it removes (`project-state.md` §5): a stale base answers
   * its conflict. While its subscription is served, Studio deletes through it, and through
   * `deleteFile` otherwise. Optional, beside `subscribeProjectState`.
   */
  deleteProjectState?: ProjectStateClient["delete"];
  /**
   * Rename a file or a directory as one operation (`project-state.md` §9): the host plans the move
   * and every reference rewrite, applies them from an outbox that rolls back on failure, and leaves
   * a dirty referrer's file alone for Studio to rewrite in its buffer (§9.2). While its
   * subscription is served, Studio's rename goes through it, and through `renameFile` otherwise.
   * Optional, beside `subscribeProjectState`.
   */
  renameProjectState?: NonNullable<ProjectStateClient["rename"]>;
  discoverComponents: (dir?: string) => Promise<ComponentMeta[]>;
  /* Resolves once the dependency is added (or removed) and rejects when it could not be. No caller
     reads an answer, and the desktop RPC carries none. */
  addPackage: (name: string) => Promise<void>;
  removePackage: (name: string) => Promise<void>;
  /**
   * The dependencies and devDependencies `package.json` declares, installed or not (imports.md
   * §4.2).
   */
  listPackages: () => Promise<PackageInfo[]>;
  /**
   * Install the project's dependencies (npm's installer, writing `package-lock.json`). Optional:
   * platforms with no `node_modules` to install into (the cloud) omit it and the install-on-open /
   * reinstall affordances are skipped.
   */
  installDependencies?: () => Promise<PackageOpResult>;
  /** Whether the project has uninstalled dependencies (node_modules missing). */
  dependenciesNeedInstall?: () => Promise<boolean>;
  /**
   * The newest version published on the registry for each dependency, whether or not it is behind.
   * Optional: a platform that cannot reach a registry omits it, and Studio shows no Latest column
   * values rather than inventing them.
   */
  packageVersions?: () => Promise<PackageVersionInfo[]>;
  /**
   * Ask the backend to start its package service ahead of an operation, so the first add, remove or
   * version update does not also pay its start-up. Fire-and-forget: it resolves at once, never
   * rejects, and nothing waits on it. Optional: a backend whose package operations run in-process
   * (the dev server, the desktop) has nothing to start and omits it.
   */
  warmPackages?: () => void;
  /**
   * Rewrite the version range of each named package (preserving its dependencies/devDependencies
   * placement) and install. Used by the @jxsuite bump and per-dependency updates.
   */
  setPackageVersions?: (
    updates: { name: string; version: string; dev?: boolean }[],
  ) => Promise<PackageOpResult>;
  /**
   * Desktop-only app/build info (release channel, commit hash, update status). Platforms without a
   * native shell (e.g. the dev server) omit it, and the About screen hides the corresponding
   * section.
   */
  getAppInfo?: () => Promise<AppInfo>;
  codeService: (action: string, payload: JsonValue) => Promise<CodeServiceResult | null>;
  resolveSiteContext: (filePath: string) => Promise<{
    sitePath: string | null;
    /** Null when the project's file does not read (`site-architecture.md` §2.3), with the reason. */
    projectConfig?: ProjectConfig | null;
    projectProblem?: string;
    fileRelPath?: string;
  }>;
  locateFile: (name: string) => Promise<string | null>;
  searchFiles: (query: string, extensions?: string[]) => Promise<DirEntry[]>;
  /**
   * List the project's registered format classes (built by the host from the extensions
   * project.json enables).
   */
  listFormats?: () => Promise<unknown[]>;
  /**
   * List the project's enabled extension packages with their project-section contributions
   * (specs/extensions.md §9/§9.1) — the formats route's sibling `extensions` payload. Optional:
   * platforms without it lose descriptor-contributed settings sections.
   */
  listExtensions?: () => Promise<ExtensionsInfo[]>;
  /**
   * The extensions this backend can OFFER, enabled or not — the AVAILABLE half of the pair whose
   * enabled half is {@link StudioPlatform.listExtensions} above.
   *
   * A capability rather than a constant because not every host can run every extension: a Worker
   * ships a fixed set of extension packages (specs/extensions.md §5.5), and one it does not bundle
   * is dropped from the registry before composition rather than passed to it. A studio that
   * advertised a shipped list would offer rows the host would refuse.
   *
   * Each entry additionally carries one fact only a backend holds: whether the project has it
   * installed (`installed`), because `listPackages` lists declarations, not what resolves
   * (imports.md §4.2). No host answers for an extension the project lacks (specs/extensions.md §3),
   * so a row that is not installed is always install-then-enable. `enabled` is deliberately absent:
   * it is `projectConfig.extensions.includes(name)`, which Studio already owns and rewrites through
   * the `updateSiteConfig` chokepoint.
   *
   * Optional: platforms without it offer no catalogue, and adding an extension stays a typed
   * package name.
   */
  listExtensionCatalog?: () => Promise<ExtensionCatalogEntry[]>;
  /**
   * Fetch the project's generated entry schemas (project.schema.json / document.schema.json),
   * PRE-BUNDLED into self-contained documents for editor registration. Optional: without it the
   * JSON editor keeps the bundled core schemas.
   */
  fetchProjectSchemas?: () => Promise<ProjectSchemasResponse>;
  /** Invoke a format capability (parse/serialize) — { format, action, source?, doc?, options? }. */
  formatAction?: (payload: FormatActionRequest) => Promise<JxMutableNode | string>;
  // ─── Data surface + secrets (owner console; specs/extensions.md §13) ────────
  // Optional as a family: backends without the connector data routes omit them all, and Studio
  // Hides the data grid and connection/push/test actions. Row CRUD is the ADMIN path — it
  // Intentionally bypasses table permission rules; the backend boundary is the gate.
  /** List connector connections with configured state, table names, and provider metadata. */
  dataConnections?: () => Promise<DataConnectionsResponse>;
  /**
   * Probe one entry of a section whose entries name a provider, through the backend's connector
   * registry. `section` defaults to `connections`.
   */
  dataConnectionTest?: (connection: string, section?: string) => Promise<DataConnectionTestResult>;
  /**
   * Run a class's `$studio.stateAction` on one state entry: post `{ entry, test: true }` to the
   * mount path `post` (specs/extensions.md §10) and hand back the status and the JSON answer. Only
   * a backend that serves the project's mounts has it.
   */
  stateAction?: (post: string, entry: string) => Promise<StateActionAnswer>;
  /** Additive schema push; `dryRun` compiles the plan without applying it. */
  dataPush?: (opts?: { connection?: string; dryRun?: boolean }) => Promise<DataPushResult>;
  /** Page a table's rows with introspected column metadata. */
  dataRows?: (query: DataRowsQuery) => Promise<DataRowsResult>;
  dataInsertRow?: (req: DataRowInsert) => Promise<{ row: JsonObject }>;
  dataUpdateRow?: (req: DataRowUpdate) => Promise<{ row: JsonObject }>;
  dataDeleteRow?: (req: DataRowDelete) => Promise<{ ok: boolean }>;
  /** Configured secret env-var NAMES — never values. */
  listSecrets?: () => Promise<string[]>;
  /** Write/remove secrets in the backend store (.dev.vars locally); names-only response. */
  setSecrets?: (req: KeyValuePatch) => Promise<SecretsSetResponse>;
  /** Every env var the project's server code reads, with who needs it (extensions.md §13.2). */
  environment?: () => Promise<EnvironmentResponse>;
  /** The deployed Worker's or Pages project's secret NAMES, read with Studio's CF connection. */
  remoteSecrets?: (auth: CloudflareAuth) => Promise<RemoteSecretsResponse>;
  /** Set/remove the deployment's secrets; values go one way, and the answer is names. */
  setRemoteSecrets?: (auth: CloudflareAuth, patch: KeyValuePatch) => Promise<RemoteSecretsResponse>;
  fetchPluginSchema: (src: string, prototype?: string, base?: string) => Promise<JsonValue>;
  /**
   * Resolve a class-prototype config through the backend's `/__jx_resolve__` pipeline (with the
   * project's content types loaded) and return the parsed result. Bakes a dynamic page's
   * param-bound state for preview (`resolveParamBoundState`) and reads the titles the tab-bar's
   * route-param picker names a content collection's values by. Optional: platforms without a
   * resolve backend omit it and the canvas falls back to a plain fetch. The body is posted as the
   * caller built it: the caller adds the working language as `$locale` (studio.md §20.6), so a
   * platform forwards it and adds nothing of its own.
   */
  resolveClass?: (body: JsonObject) => Promise<JsonValue>;
  /**
   * Expand a page's `$paths` with the site build's own resolver (`POST /__studio/paths`). The
   * route-parameter picker's source for every extension `$paths` source; the core shapes resolve in
   * the studio itself. Optional: a backend without the route offers values for those alone.
   */
  resolvePaths?: (request: ResolvePathsRequest) => Promise<ResolvePathsResult>;
  /**
   * One page of a folder of an external store the project declares (`GET /__studio/storage/list`).
   * Optional: without it the media library and the pickers offer the project's own files only.
   */
  listMediaStore?: (request: MediaStoreListRequest) => Promise<StoreListing>;
  /**
   * The files of an external store, read and changed (`/__studio/storage/{info,file,move}`).
   * Separate from the file members, whose paths name files of the project. Optional: without it
   * Studio shows a store's files and changes none of them.
   */
  mediaStoreFiles?: MediaStoreFiles;
  /**
   * Upkeep of a store's optimized sizes (`/__studio/storage/{optimize,prune}`). Optional: a host
   * with no encoder has none, and Settings then offers neither action.
   */
  mediaStoreUpkeep?: MediaStoreUpkeep;
  /**
   * Whether the canvas may run a `timing: "server"` function through the runtime's
   * `/__jx_server__`. Absent means the host's answer is `resolveClass`'s presence, which is true of
   * every host that has both; `false` is a host that resolves classes but executes no project JS
   * (the cloud), whose server functions then read "Runs on the live page".
   */
  serverFunctions?: false;
  gitStatus: () => Promise<GitStatusResult>;
  gitBranches: () => Promise<GitBranchesResult>;
  gitLog: (limit?: number) => Promise<GitLogEntry[]>;
  gitStage: (files: string[]) => Promise<void>;
  gitUnstage: (files: string[]) => Promise<void>;
  gitCommit: (message: string) => Promise<void>;
  gitPush: (opts?: { setUpstream?: boolean }) => Promise<void>;
  gitPull: () => Promise<void>;
  gitFetch: () => Promise<void>;
  gitCheckout: (branch: string) => Promise<void>;
  gitCreateBranch: (name: string) => Promise<void>;
  /**
   * Commit the change set as a NEW branch, parented on the commit this session's edits were made
   * against, and take the committed files out of this session. Rejects with code `branch_exists`
   * when the name is taken (the ref is created, never moved).
   *
   * The way out on a host where a branch is a session (`gitHosted`): a commit to the session's own
   * branch that the remote conflicts with can still be published, as a branch of its own the pull
   * request then reconciles, and a change set on a branch whose every commit is live can be sent
   * for review without landing there first. An ordinary working tree has no need of it: there a
   * branch is created and checked out with the changes still in it (studio.md §22.8).
   */
  gitCommitBranch?: (opts: { branch: string; message: string }) => Promise<GitCommitBranchResult>;
  gitDiff: (path?: string) => Promise<string>;
  gitShow: (opts: { path: string; ref?: string }) => Promise<string>;
  gitDiscard: (files: string[]) => Promise<void>;
  gitClone?: (url: string) => Promise<{ ok: boolean; root: string }>;
  gitInit: () => Promise<void>;
  /**
   * True on a host whose git is the remote's: a commit lands on GitHub as it is made, a push is
   * only a check that it did, and each branch is a session of its own, so a checkout reloads the
   * window into that branch's session (the cloud). Absent means an ordinary working tree, where a
   * commit is local until it is pushed and a checkout swaps files in place.
   *
   * A declaration rather than a method, because what differs is the meaning of the verbs every host
   * has: the Publish workspace reads it to say what a verb will do (studio.md §22.8).
   */
  gitHosted?: boolean;
  /**
   * Build the site to its output directory, so a reader opens what the author is looking at.
   *
   * `View: Open in Browser` runs this first and reports what it says. Optional because it is a
   * capability, not an assumption: a backend that cannot build (a read-only cloud viewer) simply
   * does not declare it, and the command says so rather than opening whatever stale output the last
   * build happened to leave — which for most projects is nothing at all.
   */
  buildSite?: () => Promise<SiteBuildResult>;
  /**
   * Preview the site LIVE at `route`, with no build on the path.
   *
   * The sibling of {@link buildSite} and what `View: Open in Browser` reaches first. Nothing is
   * compiled: the backend composes the working tree on demand and the runtime assembles each page
   * in the reader's browser, so what opens carries edits nobody has saved. `buildSite` keeps its
   * own meaning and its own command, because "what does this page look like at its real URL?" and
   * "does my site build?" are different questions and only one of them wants to wait.
   *
   * Optional, and the fallback is `buildSite`: a backend that predates this keeps working, and a
   * backend that can do neither says so rather than opening an origin where half the site is the
   * wrong file.
   */
  previewSite?: (opts: { route: string }) => Promise<SitePreviewResult>;
  /**
   * Publish the bytes a save WOULD write for one document, so a live preview shows the canvas
   * rather than the disk.
   *
   * Bytes rather than a document, and the same bytes `writeFile` would receive: that is what makes
   * "what the reader sees" and "what saving would produce" one answer instead of two that drift. A
   * backend holds them in memory and writes them nowhere.
   */
  setPreviewOverlay?: (path: string, contents: string) => Promise<void>;
  /** Drop one document's unsaved bytes, or every one of this project's when no path is given. */
  clearPreviewOverlay?: (path?: string) => Promise<void>;
  gitAddRemote: (name: string, url: string) => Promise<void>;
  /**
   * How the New Project modal collects a destination, and which `CreateProjectDestination` variant
   * `createProject` requires. `"path"`: a Location field (absolute parent directory) plus a Browse…
   * button over `pickDirectory`. `"repo"`: owner / repository-name / visibility fields. Every
   * backend sets one — a project is never written to a destination the user did not choose.
   */
  createDestination: CreateProjectDestination["kind"];
  createProject: (opts: {
    name: string;
    description?: string;
    url?: string;
    adapter?: string;
    directory: string;
    /** Where to write it. Required; its `kind` matches this platform's `createDestination`. */
    destination: CreateProjectDestination;
    /** Id of a starter template to clone, or "blank"/undefined for the minimal template. */
    starter?: string;
    /** Id of a built-in template variant (from `@jxsuite/create/templates`); undefined = blank. */
    template?: string;
    /** Design quickstart (colors, fonts, logo, breakpoints) applied on top of the scaffold. */
    design?: {
      accent?: string;
      background?: string;
      text?: string;
      bodyFont?: string;
      headingFont?: string;
      media?: Record<string, string>;
      logo?: { name: string; base64: string };
    };
  }) => Promise<{ root: string; config: ProjectConfig }>;
  /**
   * List the starter templates available in the New Project picker. Absent on platforms that don't
   * ship starters (the picker then offers only a blank project).
   */
  listStarters?: () => Promise<StarterInfo[]>;
  /**
   * AI-guided import of an existing site into a new project. Runs in the backend (headless Chrome +
   * fs), streaming progress until the project is written. Absent on platforms without a backend
   * import pipeline — the New Project modal hides its Import tab then.
   *
   * `onReady` fires the moment the destination holds an openable `project.json` — seconds in, where
   * the resolved promise is minutes away on a real crawl. It is what lets the caller OPEN the
   * project and let its file tree fill up while the run continues, instead of showing a welcome
   * screen throughout. Optional on both sides: a backend that never sends the line simply never
   * calls it, and the caller opens the project when the run ends, as it always did.
   */
  importSite?: (
    opts: ImportSiteOptions,
    onProgress: (evt: ImportProgressEvent) => void,
    signal?: AbortSignal,
    onReady?: (evt: ImportReadyEvent) => void,
  ) => Promise<{ root: string; config: ProjectConfig; result?: ImportSiteSummary }>;
  /**
   * Open a native directory picker and return the chosen absolute path. Backs the New Project
   * modal's **Browse…** button on `createDestination: "path"` platforms that have a native dialog
   * (desktop). The dev server has none, so its Location field is typed.
   *
   * Resolves `null` only when the user cancels; rejects with a displayable Error otherwise. The
   * modal shows that message under the Location field, and typing a path clears it. A picker that
   * resolves `null` for a failure is a dead button: the click visibly does nothing.
   */
  pickDirectory?: () => Promise<string | null>;
  /** Stack B AI assistant: URL of the OpenAI-compatible SSE chat proxy (`/__studio/ai/chat`). */
  aiChatUrl: () => string | Promise<string>;
  // ─── Multi-window (desktop only; undefined on dev-server) ───────────────────
  /**
   * Open a project in a new window, focusing an existing window if it is already open.
   *
   * `focused` says which of the two happened, so the caller reports the outcome instead of
   * announcing the intent — "opened in a new window" is a lie when the project was already open
   * somewhere and that window merely came to the front.
   */
  openProjectInNewWindow?: (
    root: string,
  ) => Promise<{ declined?: true; focused: boolean; missing?: true }>;
  /**
   * Pick a project WITHOUT binding this window to it — the answer to "which project", separated
   * from the act of opening it here. Backs the New Window branch of Open Project: `openProject()`
   * re-roots this window's backend as a side effect of picking, so it cannot ask a question whose
   * answer is "not in this window". Resolves null when the user cancels the picker.
   *
   * Desktop only. Without it Studio does not offer the choice, because it could not honour it.
   */
  pickProject?: () => Promise<{ root: string; name: string } | null>;
  /** Open a fresh welcome window. */
  newWindow?: () => Promise<void>;
  /**
   * Point THIS window's backend at a project and return its config. If the project is already open
   * in another window, that window is focused and `deduped` is true (no project is loaded here).
   */
  setWindowProject?: (root: string) => Promise<{
    declined?: true;
    deduped: boolean;
    config: ProjectConfig | null;
    missing?: true;
  }>;
  /**
   * Be told when the operating system asks this window to show a document, by its project-relative
   * path. Includes anything asked before this was called, so a window that was opened for a
   * document shows it once it has booted. Returns the unsubscribe. A platform with no operating
   * system to hand it files omits it.
   */
  subscribeOpenDocument?: (handler: (path: string) => void) => () => void;
  /** The project root this window's backend is currently bound to. */
  getProjectRoot?: () => Promise<{ root: string | null }>;
  // ─── Recent projects (backend-persisted; undefined on dev-server) ───────────
  /**
   * Read the user-level recent-projects list from a backend store shared across all
   * projects/windows. Platforms without a native backend (dev server) omit it and the studio falls
   * back to localStorage.
   */
  getRecentProjects?: () => Promise<RecentProjectEntry[]>;
  /** Persist the full recent-projects list to the backend store. */
  saveRecentProjects?: (projects: RecentProjectEntry[]) => Promise<void>;
  // ─── Project catalogue (platforms that can enumerate openable projects) ─────
  /**
   * Enumerate every project this platform can open — the dev server's sites under its root, a cloud
   * platform's remote projects. Entry `root` values re-open through the same paths as recent
   * projects (openRecentProject). Absent on desktop, where the OS file system is the catalogue and
   * projects are found via the native picker instead.
   */
  listProjects?: () => Promise<ProjectListEntry[]>;
  /**
   * Open a realtime co-editing session for a project-relative document path. Optional: platforms
   * without a collab backend omit it and Studio edits solo with file-level saves. Resolves null
   * where no room serves the document (no endpoint, collaboration switched off, a path such as a
   * binary file) and rejects with an author-readable reason when an attach was tried and could not
   * open (collab.md §4). The returned handle's Y.Doc starts empty and fills from the provider — see
   * `@jxsuite/collab/provider` for the contract.
   */
  collab?: (docPath: string) => Promise<CollabHandle | null>;
  // ─── Identity & hosting connections (publish surface) ───────────────────────
  /** The signed-in user's identity, when the platform has one (cloud). */
  getUser?: () => Promise<{ login: string; name?: string; avatarUrl?: string } | null>;
  /**
   * Repository-access onboarding state: the platform's GitHub App installations visible to this
   * user and where to install the App. Cloud-only; when the list is empty Studio's welcome screen
   * prompts the user to install the App (without it, no repos are reachable). Null = unknown (don't
   * prompt).
   */
  getAccountStatus?: () => Promise<AccountStatus | null>;
  /**
   * Perform an action the backend offered (desktop.md §10.4) — on an `action-required` refusal, a
   * notice or an account row. The platform decides what it means; for an action with an `href`,
   * that is a window of the platform's own, and the outcome is what the platform heard back.
   *
   * MUST open its window before its first `await`: it is called from a click, and a browser grants
   * a popup only to code still running inside that click.
   */
  performAction?: (action: OfferedAction) => Promise<ActionOutcome | null>;
  /**
   * Browse every repository the platform's account link can reach — personal and organization repos
   * covered by a GitHub App installation on cloud. Backs the "Add Existing Repository" picker;
   * local platforms omit it (the OS picker / clone flow covers them).
   */
  listRepos?: () => Promise<RepoInfo[]>;
  /**
   * The folders of a repository that hold a `project.json` — the project locations Open Project
   * offers once a repository is chosen, so a project that lives in a subfolder (a monorepo's
   * `sites/marketing`) can be opened as itself. Optional beside `listRepos`: without it the picker
   * opens a repository at its root, as it always has.
   */
  listRepoProjects?: (repo: { owner: string; name: string }) => Promise<RepoProjects>;
  /**
   * Adopt an existing repository as a Jx project and return its catalogue root key (openable via
   * the recent-projects path). `dir` names the folder that holds the `project.json`, relative to
   * the repository root; absent or `""` is the root. Rejects with a structured message when that
   * folder carries no project.json.
   */
  importProject?: (opts: {
    owner: string;
    name: string;
    dir?: string;
  }) => Promise<{ root: string }>;
  /**
   * Open a pull request for the current branch. Cloud platforms implement it against their session;
   * local platforms omit it and Studio falls back to a direct GitHub API call with the user's
   * stored token.
   */
  createPullRequest?: (opts: {
    title: string;
    body?: string;
    head?: string;
    base?: string;
  }) => Promise<{ url: string; number: number }>;
  /**
   * Current Cloudflare connection state, when the platform can broker one. See {@link CfConnection}
   * for what null, `{connected: false}` and `needsReconnect` each mean — they are three different
   * states and the UI says a different sentence for each.
   */
  cfConnection?: () => Promise<CfConnection | null>;
  /**
   * Interactively connect a Cloudflare account (hosted OAuth on the cloud platform). Local
   * platforms omit it — the publish UI collects an API token instead and verifies via
   * cfConnection.
   *
   * Resolves a {@link CfConnectOutcome} rather than a connection, because "connected" is only one of
   * four endings: a blocked popup navigates the whole page (`redirect`), a closed popup is a
   * cancellation, and a passed deadline is a timeout. Rejects only when the flow actually failed —
   * a relayed OAuth error, or a success the platform could not confirm. Resolves null only where
   * there is no DOM to open a popup in.
   */
  cfConnect?: () => Promise<CfConnectOutcome | null>;
  /**
   * Every Cloudflare account the connected grant can reach. Backs the account picker a
   * multi-account user needs before publishing: the broker stores one account id per connection,
   * and until one is chosen every Cloudflare-backed call answers `cf_account_required`.
   */
  cfAccounts?: () => Promise<CfAccountSummary[]>;
  /** Store the chosen account on the brokered connection (the picker's commit). */
  cfSelectAccount?: (account: { id: string; name?: string }) => Promise<void>;
  /** Forget the brokered connection and revoke its tokens upstream. */
  cfDisconnect?: () => Promise<void>;
  /**
   * Allowlisted Cloudflare API passthrough (accounts, Pages projects and deployments). The backend
   * injects credentials — an OAuth token on the cloud platform, the user's pasted API token locally
   * — so no secret ever rides in the request body.
   */
  cfApi?: (path: string, init?: { method?: string; body?: unknown }) => Promise<JsonValue>;
  // ─── User settings (backend-persisted; undefined on dev-server) ─────────────
  /**
   * Read the user-level settings map (e.g. the AI connection parameters) from a backend store
   * shared across all projects/windows. Platforms without a native backend (dev server) omit it and
   * settings live in localStorage only.
   */
  getSettings?: () => Promise<Record<string, string>>;
  /**
   * Apply a set of changes to the backend store, and answer with the store as it then stands.
   *
   * A PATCH rather than the whole map, which is a correctness property and not an optimisation: a
   * key named by neither `set` nor `remove` must be left exactly as it was found. Writing the whole
   * map let any window overwrite the shared file with its own view of it, and on the chromium
   * launcher every window is a separate process with a separate browser profile — so a window that
   * held no settings could, and did, clear the credentials another window had just stored. It also
   * preserves keys this build does not know: one written by a newer version, or by hand.
   */
  patchSettings?: (patch: KeyValuePatch) => Promise<Record<string, string>>;
  /**
   * Be told when the backend store changes — by another window, or by hand. Returns the
   * unsubscribe.
   *
   * Optional, and a display concern rather than a correctness one: `patchSettings` already stops a
   * window from clobbering another's keys. A platform without this no longer leaves a second window
   * stale until its next boot; the kernel falls back to the browser's `storage` event, which
   * reaches tabs of one origin.
   */
  subscribeSettings?: (handler: (settings: Record<string, string>) => void) => () => void;
  /**
   * Watch the backend connection, on platforms whose transport can lose one.
   *
   * Only a socket-based launcher implements this: the dev server talks over `fetch` and has nothing
   * to lose, The chromium launcher holds one long-lived WebSocket, and when it died every call
   * after it hung with no error anywhere — so the transport reports the state, and the studio says
   * it out loud.
   *
   * The handler is called on each transition, never repeatedly for one state.
   */
  subscribeConnection?: (
    handler: (state: { online: boolean; reason?: string }) => void,
  ) => () => void;
}

// ─── Studio Types ───────────────────────────────────────────────────────────

/**
 * A project.json `content` section entry, as the studio consumes it. The parser extension owns the
 * full shape (its project fragment schema is the validation source of truth); the studio only reads
 * these fields.
 */
export interface ContentSectionEntry {
  source?: string;
  /** Set when `source` is a path in an external store, and no path of the project (storage.md §8). */
  store?: unknown;
  format?: string;
  schema?: ContentTypeSchema;
  /** The field a file-backed collection's records are identified by (the loader's `idField`). */
  idField?: string;
  $elements?: unknown[];
  /** What keeps an entry back from production (site-architecture.md §7.6), read by `hold-state`. */
  hold?: unknown;
}

export interface CanvasPanel {
  mediaName: string;
  element: HTMLElement;
  canvas: HTMLElement;
  viewport: HTMLElement;
  scrollContainer: HTMLElement;
  _width: number | null;
  /** True when the panel's DOM reflects the current document via a successful live render. */
  ready: boolean;
  /**
   * Effect scope owning the reactive effects created while rendering this panel's content
   * (including child scopes from surgical subtree renders). Stopped when panels are rebuilt.
   */
  renderScope: { stop: () => void; run: <T>(fn: () => T) => T | undefined } | null;
}

export interface FunctionEditDef {
  type: string;
  defName?: string;
  path?: JxPath;
  eventKey?: string;
  /** Which of the document's own modules, for `type: "script"` (`spec.md` §23.2). */
  side?: ScriptSide;
  key?: string;
  body?: string;
  parameters?: string[];
}

/**
 * Identifies which document position's `$expression` the Bottom dock's Logic tab is editing: a
 * state entry (`type: "def"` + defName) or an element event binding (`type: "event"` + path +
 * eventKey). Mirrors FunctionEditDef, the Monaco function editor's target shape.
 */
export interface FormulaEditDef {
  type: "def" | "event";
  defName?: string;
  path?: JxPath;
  eventKey?: string;
}

export interface GitDiffState {
  filePath: string;
  originalContent: string;
  currentContent: string;
  fileStatus: string;
  originalDoc?: JxMutableNode;
  currentDoc?: JxMutableNode;
  original?: unknown;
}

export interface InlineEditDef {
  path: JxPath;
  mediaName?: string;
}

export interface ProjectState {
  root?: string;
  name: string;
  projectRoot: string;
  isSiteProject: boolean;
  projectConfig: ProjectConfig | null;
  dirs: Map<string, DirEntry[]>;
  expanded: Set<string>;
  selectedPath: string | null;
  searchQuery: string;
  projectDirs?: string[];
}

// ─── Launcher-only: registering `.jxn` (desktop.md §7.8) ───────────────────

/** What registering `.jxn` did: the database tools that ran, those not installed, and files written. */
export interface FileTypeReport {
  ran: string[];
  skipped: string[];
  wrote: string[];
}

/** Whether `.jxn` is registered for this copy of Jx Studio. */
export type FileTypeState = "unregistered" | "registered" | "stale";

/**
 * Registering `.jxn` with the desktop: a launcher-only member outside {@link StudioPlatform}, which
 * only an AppImage publishes, because every other channel declares the type when it is installed.
 */
export interface FileTypeRegistration {
  register: () => Promise<FileTypeReport>;
  state: () => Promise<FileTypeState>;
}

/** What a mount answered a state action with: its status, and its JSON body (null when none). */
export interface StateActionAnswer {
  status: number;
  body: JsonValue;
}
