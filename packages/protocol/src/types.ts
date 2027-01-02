/**
 * Studio Backend Protocol — wire types. Every shape a Studio backend serves (or a `StudioPlatform`
 * adapter consumes) lives here so client adapters and server implementations (the dev server, the
 * desktop RPC bridge, cloud platforms) share one contract. Environment-agnostic: no DOM, no node —
 * importable in browsers, Bun, and Cloudflare Workers alike.
 *
 * @license MIT
 */

import type {
  DirEntryType,
  StoreCapabilities,
  StoreDelivery,
  StoreRef,
} from "@jxsuite/schema/asset-store";
import type {
  EnvironmentVariable,
  PathParams,
  ProjectBlock,
  SectionProvider,
  StudioHints,
} from "@jxsuite/schema/format-registry";
import type {
  JsonObject,
  JsonValue as SchemaJsonValue,
  JxMutableNode,
  JxPathsDef,
} from "@jxsuite/schema/types";

/**
 * A JSON document value, or `undefined` to signal property removal in the mutators. Re-uses the
 * schema's precise recursive JSON model.
 */
export type JsonValue = SchemaJsonValue | undefined;

// ─── Route parameters ────────────────────────────────────────────────────────

/** `POST /__studio/paths`: a page's `$paths` value, expanded by the site build's own resolver. */
export interface ResolvePathsRequest {
  /** The `$paths` value (an array or an object). */
  paths: JxPathsDef;
  /** The page's project-relative path; its locale scopes a localized collection. */
  page?: string;
  /**
   * The working language (studio.md §20.6), for a page whose path names no language: the language a
   * `$locale` names to the class resolver. The page's own language wins over it.
   */
  locale?: string;
}

/** The expanded entries: one route-parameter object each, `_meta` included. */
export interface ResolvePathsResult {
  entries: PathParams[];
}

// ─── Media in an external store ───────────────────────────────────────────────

/** `GET /__studio/storage/list`: one page of one folder of a store the project declares. */
export interface MediaStoreListRequest {
  /** The store's name in `project.json`. */
  store: string;
  /** The folder's path in the store; `""` is the root. */
  dir: string;
  /** What the previous page answered, for the next one. */
  cursor?: string;
}

/** `GET /__studio/storage/info`: what a store lets Studio do, and how it is set up. */
export interface MediaStoreInfo {
  capabilities: StoreCapabilities;
  /** `store` when the published site loads the store's files directly. */
  delivery: StoreDelivery;
  /** Widest original kept when an image is added, in pixels; absent keeps originals as added. */
  maxWidth?: number;
}

/** `PUT /__studio/storage/file`: where the bytes go. */
export interface MediaStoreWriteRequest extends StoreRef {
  /** Leave a file that already has the name as it is, and answer null. */
  ifAbsent?: boolean;
}

/** `POST /__studio/storage/move`. */
export interface MediaStoreMoveRequest {
  store: string;
  from: string;
  to: string;
}

/**
 * How far making the sizes of a store's images is. A store with no pass, now or since the host
 * started, answers zeros and `running: false`.
 */
export interface MediaStoreOptimizeProgress {
  running: boolean;
  /** The images in the store; 0 until it has been read. */
  total: number;
  done: number;
  /** The images whose sizes were missing and are made. */
  made: number;
  /** The images whose sizes could not be made. */
  failures: { path: string; error: string }[];
  /** Why the pass ended early. */
  error?: string;
}

/** `POST /__studio/storage/prune`. */
export interface MediaStorePruneRequest {
  store: string;
  /** Answer what would be removed, and remove nothing. */
  dryRun: boolean;
}

/** The paths of the sizes removed, or that would be. */
export interface MediaStorePruneResult {
  paths: string[];
}

// ─── Errors ──────────────────────────────────────────────────────────────────

/**
 * The pre-RFC-9457 failure body.
 *
 * Superseded by {@link ProblemDetails} in `./problem.ts`, and kept because it is still the shape a
 * client may receive from a backend that has not migrated. A conforming backend answers
 * `application/problem+json`; a reader written with `problemDetail` handles both.
 *
 * @deprecated Emit a problem document. Read this only through `problemDetail`.
 */
export interface ErrorBody {
  error: string;
  /** Machine-readable discriminator (e.g. "remote_moved", "cf_not_connected"). */
  code?: string;
  detail?: SchemaJsonValue;
}

/** A sort order. */
export type SortDirection = "asc" | "desc";

/** Where a component comes from: the project itself, or an npm dependency (imports.md §2). */
export type ComponentSource = "jx" | "npm";

// ─── Filesystem ──────────────────────────────────────────────────────────────

export type { DirEntryType, StoreEntry, StoreListing, StoreRef } from "@jxsuite/schema/asset-store";

export interface DirEntry {
  name: string;
  path: string;
  type: DirEntryType;
  size?: number;
  modified?: string;
  /**
   * An opaque version of the file's bytes: two equal versions mean identical bytes. ABSENT whenever
   * the backend cannot vouch for the bytes — an uncommitted, dirty or just-uploaded file, and every
   * directory. A client may append it to the file's URL (`?v=<version>`) so a host that recognizes
   * it can answer with an immutable cache lifetime; a backend with no such notion never sets it.
   */
  version?: string;
}

/** What happened to a watched path, by chokidar's names. */
export type FsEventType = "add" | "change" | "unlink" | "addDir" | "unlinkDir";

/** A filesystem change pushed from the backend (project-relative, forward-slashed path). */
export interface FsEvent {
  type: FsEventType;
  path: string;
  isDir: boolean;
}

/** Result of a rename, including the references rewritten across the project (refactor report). */
export interface RenameResult {
  ok: boolean;
  from: string;
  to: string;
  isDir?: boolean;
  references?: {
    filesChanged: number;
    refsUpdated: number;
    files: { path: string; count: number }[];
  };
  errors?: { path: string; error: string }[];
  tag?: { from: string; to: string; filesChanged: number; refsUpdated: number };
  tagSkipped?: string;
  error?: string;
}

/**
 * What an upload actually stored.
 *
 * `path` is the ANSWER, not an echo. A backend may store the bytes somewhere other than the path
 * asked for — a store that de-duplicates by content hash, one that appends a collision suffix, one
 * that normalizes a name — and the client has to write a reference to what was really written. The
 * upload response used to be untyped (`Promise<unknown>`), and every caller ignored it and used the
 * requested path, so any such backend produced a document pointing at a file that is not there.
 *
 * `size` is what the backend recorded, when it says: the client already knows the bytes it sent, so
 * a differing value is the backend telling you it transformed them.
 */
export interface UploadResult {
  /** Project-relative path the bytes were stored at. */
  path: string;
  /** Stored size in bytes, when the backend reports one. */
  size?: number;
}

/**
 * The most paths one `filesRead` request may name. A backend answers at most this many and lists
 * the rest under {@link ReadFilesResult.omitted}, so a client that sends more is not refused — it
 * is answered in part, and asks again.
 *
 * One of this file's three runtime values (with {@link IMPORT_MAX_PAGES} and
 * {@link IMPORT_MAX_BREAKPOINTS}): a client sizes its batches to it, so it has to exist at runtime
 * rather than only in a summary string.
 */
export const READ_FILES_MAX_PATHS = 200;

/** Body of `POST /__studio/files/read` (`filesRead`): the project-relative paths to read. */
export interface ReadFilesRequest {
  paths: string[];
}

/**
 * One path's answer inside a {@link ReadFilesResult}: its text, or why it has none.
 *
 * Per path rather than per request, because one unreadable file in a batch of two hundred is not a
 * failed batch. `status` borrows the HTTP code the single-file read would have answered (404
 * missing or deleted, 415 binary, 413 too large, 502 upstream), so a client can treat both routes'
 * failures alike.
 */
export type ReadFilesOutcome =
  | { content: string }
  | { error: { status: number; code?: string; message: string } };

/**
 * Answer of `POST /__studio/files/read`. `files` pairs each answered path with its outcome;
 * `omitted` lists the requested paths this response did not get to (a path or byte budget ran out).
 * Omission is never an error and never a 400: the client asks for those paths again. A backend
 * always answers the FIRST requested path, which is what guarantees that asking again makes
 * progress.
 */
export interface ReadFilesResult {
  files: [path: string, outcome: ReadFilesOutcome][];
  omitted: string[];
}

/**
 * What a backend will accept as an upload, when it says.
 *
 * Every field is optional and absence means "no declared limit" — a client must not invent one,
 * because a limit it made up is a file the user cannot upload for no reason it can name. A DECLARED
 * limit is different: it lets the client refuse before spending the round trip, and name the number
 * in the refusal.
 */
export interface AssetCapabilities {
  /** Largest single upload the backend accepts, in bytes. */
  maxUploadBytes?: number;
  /**
   * Media types and extensions the backend accepts, in `<input accept>` syntax (`"image/*,.pdf"`).
   * Narrows the client's own default; it never widens it.
   */
  accept?: string;
}

/** One kind of reference in one file, with how many times it occurs there. */
export interface ReferenceHit {
  /**
   * Which key carried it: `$ref`, `$layout`, `$src`, `attr`, `imports`, `$elements`, `url`,
   * `source`, `copy`, `tagName`.
   */
  refType: string;
  /** The reference exactly as authored (`"./Card.json"`), or `"<my-card>"` for a tag instance. */
  ref: string;
  count: number;
}

/** Every reference to the queried target from one document. */
export interface ReferenceFile {
  /** Project-relative, forward-slashed. */
  path: string;
  /** Total references in this file (the sum of `refs[].count`). */
  count: number;
  refs: ReferenceHit[];
}

/**
 * Where a file or a component tag is used — the answer behind "Used on N pages", Find Usages, and
 * the reference count inside every delete and rename confirmation. Never includes the target file
 * itself: a component's own definition declares the tag it is named by, and counting that would
 * report an unused component as used once.
 */
export interface ReferencesResult {
  /** The project-relative path queried, or null when only a tag was. */
  path: string | null;
  /** The tag queried — passed in, or derived from a component document at `path`. */
  tagName: string | null;
  /** Referencing files, sorted by path. */
  files: ReferenceFile[];
  /** `files.length`, carried on the wire so a caller can render a count without the list. */
  filesReferencing: number;
  /** Total references across every file. */
  refsTotal: number;
  /** Documents that could not be parsed. A non-empty list makes every count above a FLOOR. */
  errors: { path: string; error: string }[];
}

// ─── Git ─────────────────────────────────────────────────────────────────────

export interface GitFileStatus {
  /**
   * One porcelain letter — `M`, `A`, `D`, `R`, `U` — never a word and never the raw two-column
   * code.
   */
  status: string;
  /**
   * Relative to the PROJECT root, never the repository's: the path every other git verb and file
   * route reads. A project nested in a larger repository lists only its own changes.
   */
  path: string;
  /** Whether this change is in the index. Absent reads as unstaged. */
  staged?: boolean;
  /** The name a staged rename had in the last commit, relative to the project root. */
  from?: string;
}

export interface GitStatusResult {
  branch: string;
  files: GitFileStatus[];
  ahead: number;
  behind: number;
  isRepo: boolean;
  remotes: string[];
}

export interface GitBranchesResult {
  current: string;
  branches: string[];
  /**
   * The repository's default branch (the one a pull request merges into), when the host knows it. A
   * host whose branches are sessions reports it so a review is never committed to the live branch;
   * a local repository may omit it.
   */
  defaultBranch?: string;
  /**
   * The branches other than the current one that hold commits the current branch does not (`git
   * branch --no-merged`). Absent when the host cannot say, which is not the same as empty: a caller
   * that needs the answer treats an absent list as unknown rather than as none. Only local branches
   * are judged: a remote-only name in `branches` is never listed here.
   */
  unmerged?: string[];
}

export interface GitLogEntry {
  hash: string;
  message: string;
  author: string;
  date: string;
}

/**
 * Response of `git/commit-branch` (see StudioPlatform.gitCommitBranch): the branch the change set
 * now lives on, its commit, and which files left this session (`moved`) or stayed because they were
 * edited while it was made (`kept`).
 */
export interface GitCommitBranchResult {
  branch: string;
  sha: string;
  moved: string[];
  kept: string[];
}

/** Response of the pull-request route (see StudioPlatform.createPullRequest). */
export interface PullRequestInfo {
  url: string;
  number: number;
}

// ─── Components ──────────────────────────────────────────────────────────────

export interface ComponentSlotMeta {
  name: string;
  description?: string;
  fallback?: (JxMutableNode | string)[];
}

export interface ComponentMeta {
  tagName: string;
  $id?: string | null;
  /** The component document's path; `null` for a dependency's element (imports.md §2). */
  path: string | null;
  props?: { name: string; type?: string; default?: JsonValue; [k: string]: JsonValue }[];
  slots?: ComponentSlotMeta[];
  /** The default slot sits in a `$switch` case or repeater template (`componentMetaFrom`). */
  branchSlot?: true;
  hasElements?: boolean;
  /** The custom-element tags the component's own tree renders (`componentMetaFrom`'s `uses`). */
  uses?: string[];
  /** `"npm"` for a dependency's element (imports.md §2); `"jx"` or absent for a project component. */
  source?: ComponentSource;
  /** The dependency that declares the element (imports.md §2). */
  package?: string;
  /** The declaring module's path inside the package, from its manifest (imports.md §2). */
  modulePath?: string;
  /** The element's description from its manifest (imports.md §2). */
  description?: string | null;
  /** The element's events from its manifest (imports.md §2). */
  events?: unknown[];
  /** The element's public fields from its manifest (imports.md §2). */
  members?: unknown[];
  /** The element's CSS custom properties from its manifest (imports.md §2). */
  cssProperties?: unknown[];
}

// ─── Extensions (specs/extensions.md §9/§9.1) ────────────────────────────────

/* The `project` admission block of a section-owning extension class: the descriptor's own block,
   declared once in @jxsuite/schema and served here unchanged. */
export type { ProjectBlock as ExtensionProjectBlock } from "@jxsuite/schema/format-registry";

/** One project-section contribution of an extension class, as served on the formats route. */
export interface ExtensionContributionInfo {
  /** The $prototype-visible class name declaring the `project` block. */
  className: string;
  project: ProjectBlock;
  /** The class descriptor's `$studio` block (settings-section vocabulary), when declared. */
  studio?: StudioHints | null;
  /**
   * The section's value schema — `properties[<key>]` of the extension's shipped project fragment,
   * which JSON Schema lets be a boolean as well as an object — resolved backend-side; null when the
   * extension ships no fragment (or it lacks the key).
   */
  entrySchema?: SchemaJsonValue;
  /**
   * The enabled providers an entry of the section may name, from whichever extensions provide them
   * (specs/extensions.md §12). Absent when the section's entries name none.
   */
  providers?: SectionProvider[];
}

/**
 * One enabled extension package on the wire — the `extensions` sibling of the formats route's
 * `formats` array (additive; the `formats` shape is unchanged).
 */
export interface ExtensionsInfo {
  /** The project.json `extensions` entry that produced this extension. */
  specifier: string;
  /** The manifest's package name. */
  name: string;
  title?: string;
  description?: string;
  /** Project-section contributions, in class declaration order. */
  contributions: ExtensionContributionInfo[];
  /**
   * Every manifest class of the extension with its backend-resolved descriptor path, in declaration
   * order. Optional (additive): older backends omit it, and consumers needing a class `$src` fall
   * back to their historical literals. Plain state classes (no admission blocks) carry `state:
   * true` plus their `$studio.stateDefaults` hint, seeding studio-created defs.
   */
  classes?: {
    name: string;
    path: string;
    state?: boolean;
    stateDefaults?: JsonObject;
    /**
     * The `$studio.stateAction` hint: one action the Data panel offers on an entry of the class,
     * posting `{ entry, test: true }` to `post` on the dev server (specs/extensions.md §10).
     */
    stateAction?: { label: string; post: string; icon?: string };
    /**
     * The `$studio.handler` hint: an entry of the class is an event handler the Logic tab binds,
     * and `label` is its quick action for `event` (specs/extensions.md §10).
     */
    handler?: { event: string; label: string };
  }[];
}

// ─── Extension catalogue ─────────────────────────────────────────────────────
/* The AVAILABLE half of the pair whose ENABLED half is ExtensionsInfo above. A backend answers it
   for itself rather than serving a constant, because not every host can run every extension: a
   Worker ships a fixed set of extension packages (specs/extensions.md §5.5), and one it does not
   bundle is dropped from the registry before composition. Offering such an extension would promise
   an action the host would refuse. */

/** One `project.json` section an extension's classes claim (specs/extensions.md §9). */
export interface ExtensionSectionInfo {
  /** The `project.json` top-level property, e.g. "content". */
  key: string;
  /** The owning class's `project.title`, e.g. "Content Types". */
  title?: string;
}

/** One extension a backend can offer a project, whether or not the project enables it. */
export interface ExtensionCatalogEntry {
  /** Package name: the identity, and the argument an add passes the installer. */
  name: string;
  /**
   * @deprecated No host sets it and Studio ignores it. Every catalogue entry enables under
   *   {@link name}: a bare `extensions` entry must equal its manifest name, and a relative-path
   *   extension is the project's own code, never an offer (specs/extensions.md §9.2). Removed at
   *   the next major.
   */
  specifier?: string;
  title?: string;
  description?: string;
  /**
   * The sections enabling it makes legal.
   *
   * The one field a client cannot compute for itself: `listExtensions` describes only extensions
   * already enabled, which is the state the reader is trying to leave. It is also what lets a
   * surface warn before disabling something whose sections the project still uses.
   */
  sections: ExtensionSectionInfo[];
  /** File extensions its format classes claim (".md", ".csv"), when it claims any. */
  formats?: string[];
  /** Other catalogue members it depends on — auth needs connector. */
  requires?: string[];
  /**
   * The PROJECT resolves it.
   *
   * Answered here rather than derived from `listPackages`, because that member lists what
   * `package.json` declares, installed or not (imports.md §4.2). A host whose project is built
   * elsewhere reports the package.json declaration, which is what that build installs from
   * (specs/extensions.md §9.2).
   */
  installed?: boolean;
  /** The shipped catalogue, or a package discovered in this project's own dependencies. */
  source: "first-party" | "project";
  /** Documentation deep link. */
  docs?: string;
  /**
   * Why this entry cannot be enabled as it stands, as one sentence for a disabled control.
   *
   * Set rather than dropped: a package the reader installed on purpose vanishing with no
   * explanation is worse than a row that says what is wrong with it.
   */
  problem?: string;
}

/**
 * Response of the project-schemas route: the project's generated entry documents
 * (project.schema.json / document.schema.json), PRE-BUNDLED into self-contained compound schemas so
 * editors can register them without resolving relative `$ref`s.
 */
export interface ProjectSchemasResponse {
  project?: JsonObject | null;
  document?: JsonObject | null;
}

// ─── Data surface (connector domain; specs/extensions.md §13) ───────────────
/* The /__studio/data/* routes are the project owner's admin console over the connector
   extension's connections and tables. They intentionally bypass table permission rules —
   the backend's own boundary (dev-server loopback/token, cloud collaboration permission)
   is the gate. Secret VALUES never ride these shapes; env-var NAMES only. */

/** Connector-provider metadata resolved from the extension registry's class descriptors. */
export interface DataConnectorInfo {
  /** Backing-service identifier (`d1`, `supabase`, `sqlite`, ...). */
  provider: string;
  /** SQL dialect family (`"sqlite"` | `"postgres"`), or `"commerce"` for a payment provider. */
  kind?: string;
  /** Dev-server stand-in provider (specs/extensions.md §12), when the class declares one. */
  local?: string;
  /** The descriptor's human description, when present. */
  description?: string;
}

/** One project connection with its configuration state (identifiers and env NAMES only). */
export interface DataConnectionInfo {
  /** The `connections` section key. */
  name: string;
  provider: string;
  /** The connection's project.json value — identifiers and env-var names, never secrets. */
  settings: JsonObject;
  /** True when every env-var name the connection references resolves in the backend env. */
  configured: boolean;
  /** Referenced env-var NAMES with no value in the backend environment. */
  missingSecrets: string[];
  /** True for the first-declared connection (the console's default pick). */
  isDefault: boolean;
  /**
   * Table names reachable on this connection: tables declared in project.json plus tables
   * discovered by introspection (e.g. auth system tables). Best-effort — introspection is skipped
   * when the connection is missing secrets or unreachable.
   */
  tables: string[];
  /** Provider metadata from the registry descriptor, when the provider class is resolvable. */
  connector?: DataConnectorInfo | null;
}

/** Response of the data-connections route. */
export interface DataConnectionsResponse {
  connections: DataConnectionInfo[];
}

/* Result of the connection-test route: the connector `testConnection` capability's own result,
   declared once in @jxsuite/schema and relayed unchanged. */
export type { TestConnectionResult as DataConnectionTestResult } from "@jxsuite/schema/format-registry";

/** What a connection test names. */
export interface DataConnectionTestRequest {
  connection: string;
  /** The project section the connection is an entry of; `connections` when omitted. */
  section?: string;
}

/**
 * A push-plan step kind. Open string union: connector DDL kinds today, and future push-step
 * contributors (e.g. `"auth"` migration steps) extend it without a protocol bump.
 */
export type DataPushStepKind =
  | "createTable"
  | "addColumn"
  | "index"
  | "junction"
  | "auth"
  | (string & Record<never, never>);

/** One step of a schema-push plan. */
export interface DataPushStep {
  kind: DataPushStepKind;
  /** Affected table, when derivable from the statement. */
  table?: string;
  /** One-line human description of the step. */
  summary: string;
  /** The compiled SQL statement, when the step is SQL-backed. */
  sql?: string;
  /** The connection the step applies to. */
  connection?: string;
}

/* Request body of the data-push route: the same request `jx db push` takes, declared once in
   @jxsuite/schema. */
export type { DataPushRequest } from "@jxsuite/schema/format-registry";

/** Result of the data-push route. */
export interface DataPushResult {
  plan: DataPushStep[];
  /** True when the plan was executed (never on dryRun or after an error). */
  applied: boolean;
  /** Drift/orphan warnings from the additive-only sync. */
  warnings?: string[];
  errors?: string[];
}

/** Query of the data-rows route (wire form: query params). */
export interface DataRowsQuery {
  table: string;
  /** Connection to resolve undeclared (system) tables against; default = first declared. */
  connection?: string;
  /** Page size; default 50. */
  limit?: number;
  offset?: number;
  /** Column to order by (must exist on the table). */
  orderBy?: string;
  /** Sort direction. Sent as `orderDir` on the HTTP route, where `dir` names the project root. */
  dir?: SortDirection;
}

/** Column metadata from backend introspection; a declared boolean or date column keeps that type. */
export interface DataColumnMeta {
  name: string;
  type: string;
  pk?: boolean;
  nullable?: boolean;
  /** The table's declared schema lists this column in `required`. */
  required?: boolean;
}

/** Result of the data-rows route. */
export interface DataRowsResult {
  rows: JsonObject[];
  /** Total row count of the table (for pagination). */
  total: number;
  columns: DataColumnMeta[];
}

/** Body of the row-insert route. */
export interface DataRowInsert {
  table: string;
  connection?: string;
  values: JsonObject;
}

/** Body of the row-update route (keyed on the introspected primary key). */
export interface DataRowUpdate {
  table: string;
  connection?: string;
  pk: string | number;
  set: JsonObject;
}

/** Parameters of the row-delete route. */
export interface DataRowDelete {
  table: string;
  connection?: string;
  pk: string | number;
}

// ─── Secrets (names only; specs/extensions.md §13) ──────────────────────────

/** Response of the secrets-list route — env-var NAMES only, never values. */
export interface SecretsListResponse {
  names: string[];
}

/** Response of the secrets-set route — the resulting NAMES, never values. */
export interface SecretsSetResponse {
  ok: boolean;
  names: string[];
}

// ─── Environment (extensions.md §13.2) ───────────────────────────────────────

/** One environment variable the project's server code reads; declared once, in the schema. */
export type { EnvironmentVariable } from "@jxsuite/schema/format-registry";

/** The deployment a project's secrets belong to: a Worker, or a Pages project. */
export interface RemoteSecretsTarget {
  kind: "pages" | "workers";
  name: string;
}

/** Response of the environment route: every variable the project needs, sorted by name. */
export interface EnvironmentResponse {
  vars: EnvironmentVariable[];
}

/** The Cloudflare connection Studio holds, sent with each remote-secrets call and never stored. */
export interface CloudflareAuth {
  token: string;
  accountId: string;
}

/** Response of the remote-secrets routes: the deployment meant, and its secret NAMES. */
export interface RemoteSecretsResponse {
  target: RemoteSecretsTarget;
  names: string[];
}

// ─── Key-value patches (secrets and user settings) ──────────────────────────

/**
 * A set of changes to a string-valued key store: the request body of the secrets-set route (values
 * flow in, never back out; specs/extensions.md §13), and the patch the desktop launchers apply to
 * the user-level settings store (specs/desktop.md §3.1).
 *
 * A patch rather than the whole map: a key named by neither `set` nor `remove` must be left exactly
 * as it was found. Writing the whole settings map let any window overwrite the shared store with
 * its own view of it — and on the chromium launcher every window is a separate process with a
 * separate browser profile, so a window holding no settings could clear the credentials another had
 * just stored.
 */
export interface KeyValuePatch {
  /** Keys to store, with their new values. */
  set?: Record<string, string>;
  /** Keys to forget. */
  remove?: string[];
}

/** The former published names of {@link KeyValuePatch}, kept for existing importers. */
export type { KeyValuePatch as SecretsSetRequest, KeyValuePatch as SettingsPatch };

// ─── Packages ────────────────────────────────────────────────────────────────

export interface PackageInfo {
  name: string;
  version: string;
  /** True when the dependency lives in `devDependencies` rather than `dependencies`. */
  dev?: boolean;
}

/**
 * A dependency's pinned range beside the newest version published for it on the npm registry.
 *
 * Reported for EVERY dependency whose spec is a registry range, whether or not it is behind — "is
 * this outdated?" is a comparison the caller makes, not a filter the backend applies. That matters
 * for the Packages table, which shows a Latest column for every row: a backend that only answered
 * about outdated packages could describe the up-to-date ones only as a blank.
 */
export interface PackageVersionInfo {
  name: string;
  /** The version range pinned in package.json (e.g. "^0.19.0"). */
  current: string;
  /** The newest version published for this package on the registry. */
  latest: string;
  dev?: boolean;
}

/** Result of a package mutation that runs an install (install / set-versions). */
export interface PackageOpResult {
  ok: boolean;
  /** Combined stdout/stderr from the bun invocation, surfaced to the user on failure. */
  log?: string;
  /**
   * What the operation did to references an installed extension's manifest says have moved
   * (specs/extensions.md §4.1). Absent when no document named one.
   */
  migrated?: PackageMigration;
}

/** The project's references brought along with an updated extension. */
export interface PackageMigration {
  /** The documents rewritten, project-relative. */
  files: string[];
  /** Documents that still name an old path, and why. `path` is "" when the pass itself failed. */
  problems: { error: string; path: string }[];
  /** How many references were rewritten, across `files`. */
  references: number;
}

// ─── App / code services ─────────────────────────────────────────────────────

/** Desktop app/build info surfaced in the About screen. */
export interface AppInfo {
  version: string;
  channel: string;
  hash: string;
  /** Human-readable update status (e.g. "Up to date", "Update available"), if known. */
  updateStatus?: string;
}

export interface CodeServiceResult {
  code?: string;
  diagnostics?: SchemaJsonValue[];
  [key: string]: JsonValue;
}

// ─── Projects & starters ─────────────────────────────────────────────────────

/**
 * A starter template surfaced in the New Project picker: one entry of `@jxsuite/starters`'
 * `registry.json`, everything the picker needs to render a template card.
 */
export interface StarterInfo {
  /** Stable id; also the directory name under `sites/` and the value threaded as `starter`. */
  id: string;
  /** Human-facing display name, e.g. "Bistro & Café". */
  name: string;
  /** Industry archetype label, e.g. "Restaurant & Food". */
  industry: string;
  /** One-line summary shown under the name. */
  tagline: string;
  /** Longer description for the showcase / tooltip. */
  description: string;
  /** Short bullets naming the Jx features the starter demonstrates. */
  features: string[];
  /** Accent colour (hex), mirroring the site's primary token; used for card theming. */
  accent: string;
  /** Small preview image as a self-contained `data:` URI so the picker needs no extra plumbing. */
  thumbnail: string;
}

/** A recently-opened project, keyed by its re-openable `root` (platform-specific). */
export interface RecentProjectEntry {
  name: string;
  root: string;
  timestamp: number;
}

/** One entry in the platform's project catalogue (see StudioPlatform.listProjects). */
export interface ProjectListEntry {
  /** Display name (project.json name, repository name, ...). */
  name: string;
  /** Re-openable root key (server-relative path, owner/repo, absolute path). */
  root: string;
  /** Optional one-line descriptor shown under the name (path, permission, ...). */
  description?: string | undefined;
}

// ─── Site import ─────────────────────────────────────────────────────────────

/** A progress line from the AI-guided site import (mirrors @jxsuite/import ImportProgressEvent). */
export interface ImportProgressEvent {
  phase: string;
  message: string;
  current?: number;
  total?: number;
}

/**
 * How many of a site's declared breakpoints the imported project keeps.
 *
 * A real site declares as many as it has accumulated frameworks — nine is ordinary — and each one
 * becomes a canvas size in Studio and a column in every style editor. `limit` is the default
 * because that is the complaint it answers; `explicit` is for an author who already knows the
 * widths their project should have. `rounding` decides which DECLARED width backs a kept one, since
 * the styles flip where the site says they do, not where the author wishes they did.
 */
export type BreakpointRounding = "nearest" | "down" | "up";

/** Which declared breakpoints an import keeps: all of them, an evenly spaced few, or named widths. */
export type BreakpointMode = "all" | "limit" | "explicit";

export interface ImportBreakpointPolicy {
  mode: BreakpointMode;
  /** `limit` only — how many to keep, evenly spaced across the declared range. */
  count?: number;
  /** `explicit` only — the widths the project should have, in CSS pixels. */
  widths?: number[];
  /** `limit` and `explicit` — how a kept width matches a declared one. */
  rounding?: BreakpointRounding;
}

/**
 * The line the import stream sends the moment the destination exists and holds a `project.json`.
 *
 * It is what makes an import watchable. The emit phase rewrites that file completely, so nothing
 * here is a guess about the result — it says the directory is now a PROJECT, so the caller can open
 * it and see the pages, components and assets arrive in its own file tree over the several minutes
 * a crawl takes, rather than facing a welcome screen until the run ends.
 */
export interface ImportReadyEvent {
  /** The project root, in the platform's own form. */
  root: string;
}

/**
 * The most pages one site import may capture. A backend clamps {@link ImportSiteOptions.maxPages} to
 * it, and a client that builds the options clamps to the same bound before it asks.
 */
export const IMPORT_MAX_PAGES = 100;

/**
 * The most breakpoints one site import may be asked to keep; past it, a "limit" policy is not
 * limiting. `@jxsuite/import`'s planner clamps to it, and a client offers no larger count.
 */
export const IMPORT_MAX_BREAKPOINTS = 12;

/** Options for the import-site pipeline (StudioPlatform.importSite). */
export interface ImportSiteOptions {
  /** The live site to clone; must be http(s). */
  url: string;
  /** Display name for the new project. */
  name: string;
  /**
   * Where the project goes, interpreted by the platform that receives it: an absolute path on
   * desktop, project-relative on the dev server, `owner/repo` on a host whose projects are
   * repositories. Never a path the caller assumes a filesystem for.
   */
  directory: string;
  /** Max crawl depth; 0 = single page. */
  depth: number;
  /** Max pages to capture. */
  maxPages: number;
  /** Which of the site's declared breakpoints the project keeps. Omitted means the default limit. */
  breakpoints?: ImportBreakpointPolicy;
  /** Refine component/prop names with the LLM (requires a key). */
  aiComponents: boolean;
  /**
   * Build the emitted project and screenshot-diff every page against the original.
   *
   * Off by default: it runs a full compile and a second browser pass, so it roughly doubles the
   * run. What it buys is the one number the assistant can act on — a page at 61% fidelity is a
   * question worth asking, and every other finding is a count of things that were skipped.
   */
  verify?: boolean;
  /**
   * Pixelmatch's per-pixel COLOUR tolerance, 0..1, for `verify` (default 0.15).
   *
   * It decides when two pixels count as the same colour, so it moves the score and never the
   * outcome. `verifyMinFidelity` is the bar.
   */
  verifyThreshold?: number;
  /**
   * The average fidelity, 0..100, this run has to reach for `verify` to report `passed`.
   *
   * A finding rather than a failure on this transport: the project is written and opened either
   * way, and the summary says the bar was missed. `jx-import` uses the same number to decide an
   * exit code, because a script in a pipeline has no reader to tell.
   */
  verifyMinFidelity?: number;
  /** OpenAI-compatible credentials, from the user's AI settings. */
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

/** Per-page fidelity from the `verify` pass. */
export interface ImportVerifyPage {
  route: string;
  /** 0..100 — the percentage of pixels that matched the original. */
  fidelity: number;
  /**
   * Console errors and uncaught exceptions the rendered page produced.
   *
   * What a percentage cannot say. A page that 404s on fifteen images scores badly, and only this
   * and `failedRequests` name the reason (issue #232).
   */
  consoleErrors?: number;
  /** Requests the rendered page made that failed or answered 4xx/5xx. */
  failedRequests?: number;
  /** Why this page has no score at all — it could not be rendered. */
  error?: string;
}

/**
 * What the run produced, carried on the import stream's terminal `done` line.
 *
 * It exists because the pipeline computed all of this and the HTTP layer threw it away: the `done`
 * line carried `{root, config}` and nothing else, so the caller could report that an import had
 * happened and nothing whatever about what it found. Every field is optional — a backend that does
 * not send one is not broken, and an older client ignores them.
 */
export interface ImportSiteSummary {
  pages?: { route: string; title: string; nodeCount: number }[];
  fileCount?: number;
  /** Soft failures the pipeline recorded: assets that would not download, pages it skipped. */
  warnings?: string[];
  /** Present only when `verify` was requested and reference screenshots were captured. */
  verify?: {
    averageFidelity: number;
    reportDir: string;
    pages?: ImportVerifyPage[];
    /**
     * Whether the run met its bar: the project built cleanly, every page rendered, and the average
     * fidelity reached `minFidelity`. Over HTTP that bar is 0 by default, so `passed: false` from
     * this backend means the project did not build or a page did not render — not that the clone
     * merely scored low. The `jx-import` CLI sets a real floor and exits non-zero.
     */
    passed?: boolean;
    /** The bar `passed` was measured against, 0..100. */
    minFidelity?: number;
    /** Errors the compiler reported building the emitted project. */
    buildErrors?: string[];
  };
}

// ─── AI proxy ────────────────────────────────────────────────────────────────

/** One entry of the AI proxy's model catalogue. */
export interface AiModelInfo {
  id: string;
  name?: string;
  contextWindow?: number;
  /** Whether the model supports tool/function calling (agentic editing). */
  toolSupport?: boolean;
  /** One sentence about the model, when the provider's listing carries one. */
  description?: string;
  /** Who publishes the model, as the provider's listing names them (`owned_by`). */
  ownedBy?: string;
  /** The wire the model is reached over, when a backend lists models of more than one family. */
  family?: AiProviderFamily;
  /** Whether the model streams chain-of-thought, when the backend knows. */
  reasoning?: boolean;
}

/**
 * The ceilings a backend's chat route enforces, as its models route declares them (ai.md §2). A
 * client that knows them trims before it sends, rather than learning them from a 413.
 */
export interface AiChatLimits {
  /** The most messages one chat request may carry. */
  maxMessages?: number;
  /** The largest chat request body accepted, in bytes. */
  maxBodyBytes?: number;
}

/** Response of the AI proxy's models route (the chat route's sibling). */
/**
 * The wire a provider speaks: the OpenAI-compatible chat-completions API, or the Anthropic Messages
 * API (ai.md §2.6). The chat route's own body and frames are the same for both.
 */
export type AiProviderFamily = "openai-compat" | "anthropic";

export interface AiModelsResponse {
  models: AiModelInfo[];
  /** True when the backend holds working credentials (env key, managed platform). */
  configured: boolean;
  /** True when the platform manages AI credentials itself (e.g. cloud Workers AI). */
  managed?: boolean;
  /** The backend's preferred model id, when it declares one. */
  defaultModel?: string;
  /**
   * The provider families the chat route can reach with a caller's own key, chosen per request with
   * the `X-Api-Provider` header (ai.md §2.6). Absent means `["openai-compat"]`: a backend that
   * predates the header forwards every key to an OpenAI-compatible endpoint, so a client **MUST
   * NOT** send it a key for any other family.
   */
  providers?: AiProviderFamily[];
  /**
   * The chat-route wire versions this backend accepts (ai.md §2). Absent means `[1]`: a backend
   * that predates the member speaks version 1 and nothing else.
   */
  wire?: number[];
  /** The ceilings the chat route enforces, when the backend enforces any. */
  limits?: AiChatLimits;
  /**
   * Set when the upstream listing failed: its HTTP status, or `"network"` when it could not be
   * reached. Defaults were returned. This, not {@link upstreamMessage}, is what marks the failure.
   */
  upstreamError?: number | string;
  /**
   * The upstream's own error message, when {@link upstreamError} is set. Populated from whatever
   * envelope the upstream used — OpenAI's `{error}`, or an array-shaped one like Cloudflare's
   * `{errors: [{message}]}` — so a caller can show the real reason (e.g. "No route for that URI")
   * instead of a bare status code. May be absent or empty; a client then shows the status.
   */
  upstreamMessage?: string;
  /**
   * Why the backend holds no working credentials, when it holds none.
   *
   * `configured: false` alone cannot tell "this user has never connected" from "this user's grant
   * lapsed", and those are different sentences on screen — the second one explains a thing that
   * used to work. `cf_upstream_error` is the third case and deliberately arrives WITH `configured:
   * true`: Cloudflare being briefly unreachable is not a reason to send someone round an OAuth flow
   * that fixes nothing. `cf_account_required` is a live grant with no account chosen (ai.md §2.1):
   * re-authorizing lands back in the same state, so it calls for the account picker instead.
   *
   * `action_required` is the fourth, and no connection fixes it: the backend requires something of
   * the user before the assistant will run (desktop.md §10.4, ai.md §2.1). It arrives with
   * {@link detail} and {@link actions}, the same members the `action-required` problem carries, so
   * the gate can offer what the backend offers in the backend's own words.
   */
  code?:
    | "cf_not_connected"
    | "cf_reconnect_required"
    | "cf_account_required"
    | "cf_upstream_error"
    | "action_required";
  /** Why the backend refuses, in its own words. Sent with `action_required`. */
  detail?: string;
  /** What the user can do about it. Sent with `action_required`. */
  actions?: OfferedAction[];
}

// ─── Backend-directed access (desktop.md §10.4) ──────────────────────────────

/**
 * Something the user can do, offered by the backend: on an `action-required` refusal, a notice, or
 * an account row. The backend decides what it means; the platform adapter performs it.
 */
export interface OfferedAction {
  /** Stable within the offer — for the backend's bookkeeping and a test's selector. */
  id: string;
  /** The button's words. */
  label: string;
  /** A page the platform opens for the user. Absent: the platform performs it by `id`. */
  href?: string;
  /** The one action a surface leads with. */
  primary?: boolean;
}

/**
 * What the client does once an offered action is done: `reload` the page (the refusal broke the
 * session), `repeat` (the user runs what was refused again), or `none`.
 */
export type RetryHint = "reload" | "repeat" | "none";

// ─── Cloudflare publish surface ──────────────────────────────────────────────

/**
 * Cloudflare connection state (see StudioPlatform.cfConnection).
 *
 * Three answers, not two, and a reader tells them apart by SHAPE:
 *
 * - `null` — no credential and no row exists at all; nothing was ever connected here.
 * - `{connected: false}` — a credential exists but the provider rejected it. That is the dev
 *   server's stored-token-invalid case, and the publish panel's "Replace token" branch keys on it.
 * - `{connected: true, needsReconnect: true}` — a brokered row exists whose OAuth grant has lapsed.
 *   Its access token is gone or unrenewable, so every Cloudflare call will fail until the user goes
 *   back through the hosted flow.
 *
 * Each platform emits a strict subset: **cloud never emits `{connected: false}`** (a broker row it
 * cannot use is a reconnect, not a bad token) and **the dev server never emits `needsReconnect`**
 * (it holds a pasted token, not a grant, so there is nothing to lapse). Collapsing the lapsed case
 * into a healthy one is precisely the defect that let the connect popup close over a dead row while
 * the user was still typing their Cloudflare password.
 */
export interface CfConnection {
  connected: boolean;
  accountId?: string | undefined;
  accountName?: string | undefined;
  /** A broker row exists but its grant has lapsed — reconnect before any Cloudflare call. */
  needsReconnect?: boolean | undefined;
  /** Connected and usable, but no account has been chosen yet (multi-account connect). */
  needsAccount?: boolean | undefined;
  code?: "cf_reconnect_required" | "cf_account_required" | undefined;
  reason?: string | undefined;
  /**
   * Whether the broker holds a refresh token for this row. Diagnostic: without one the connection
   * dies at the access token's expiry and cannot renew itself silently, which is a degraded state
   * worth naming on screen rather than discovering an hour later.
   */
  hasRefreshToken?: boolean | undefined;
  /** Unix seconds at which the current access token expires (after any silent refresh). */
  expiresAt?: number | undefined;
}

/** One Cloudflare account the connected grant can reach (the account picker's row). */
export interface CfAccountSummary {
  id: string;
  name: string;
}

/**
 * How an interactive `cfConnect` ended.
 *
 * A connect flow has four endings and only one of them is a failure, so they are a union rather
 * than a nullable connection: `redirect` means the page is already navigating away and the caller
 * must render nothing, `timeout` means the deadline passed with no confirmation, and `canceled`
 * means the user closed the popup. Returning `null` for all three made "the user changed their
 * mind" indistinguishable from "this browser blocked the popup", and the UI apologised for both.
 */
export type CfConnectOutcome =
  | { status: "connected"; connection: CfConnection }
  | { status: "redirect" }
  | { status: "timeout" }
  | { status: "canceled" };
