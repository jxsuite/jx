// oxlint-disable typescript/no-invalid-void-type -- `void` marks a request with no payload or no reply
import type { JsonObject, JsonValue, JxMutableNode, ProjectConfig } from "@jxsuite/schema/types";
import type { FsEventPayload, ReferencesResult, RenameReport } from "@jxsuite/server/refactor";
import type {
  ContentHash,
  DeleteRequest,
  RenameOperationResult,
  SubscribeRequest,
  SubscribeResponse,
  WireContents,
  WriteRequest,
} from "@jxsuite/protocol/project-state";
import type {
  ProjectEventsParams,
  WireRenameOperation,
} from "@jxsuite/protocol/project-state-frames";
import type { StarterMeta } from "@jxsuite/starters";
import type {
  GithubRepositoryRequest,
  GithubRepositoryResult,
} from "@jxsuite/studio/github-auth-status";
import type { FormatActionRequest, SiteBuildResult } from "@jxsuite/studio/types";
import type { FormatEntry } from "@jxsuite/schema/format-registry";
import type {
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
  AppInfo,
  CodeServiceResult,
  ComponentMeta,
  DataConnectionTestResult,
  DataConnectionsResponse,
  DataConnectionTestRequest,
  DataPushRequest,
  DataPushResult,
  DataRowDelete,
  DataRowInsert,
  DataRowUpdate,
  DataRowsQuery,
  DataRowsResult,
  DirEntryType,
  ExtensionCatalogEntry,
  ExtensionsInfo,
  GitBranchesResult,
  GitLogEntry,
  GitStatusResult,
  PackageInfo,
  PackageOpResult,
  PackageVersionInfo,
  ProjectSchemasResponse,
  RecentProjectEntry,
  SecretsListResponse,
  KeyValuePatch,
  SecretsSetResponse,
  CloudflareAuth,
  EnvironmentResponse,
  RemoteSecretsResponse,
} from "@jxsuite/protocol";

// ─── Domain types ─────────────────────────────────────────────────────────────

export interface DirEntry {
  name: string;
  path: string;
  type: DirEntryType;
  size?: number;
  modified?: string;
}

// The wire types of the GitHub requests are defined once, in Studio, and re-exported here.
export type {
  GithubRepositoryRequest,
  GithubRepositoryResult,
} from "@jxsuite/studio/github-auth-status";

/* Re-exported, not re-declared. A hand copy of this lived here and drifted: `default?: unknown` and
   `fallback?: unknown[]` where the protocol says `JsonValue` and `(JxMutableNode | string)[]`, which
   made every discoverComponents result unassignable to the PAL's own signature — invisible while this
   package went untypechecked. The wire shape belongs to @jxsuite/protocol; keep it there. */
export type { ComponentMeta } from "@jxsuite/protocol";

export interface ProjectHandle {
  root: string;
  name: string;
  projectConfig: ProjectConfig;
}

export interface OpenProjectResult {
  config: ProjectConfig;
  handle: ProjectHandle;
}

/** One `listFormats` row: a registry entry's wire-facing fields, without its class or its I/O. */
export type FormatSummary = Pick<
  FormatEntry,
  | "capabilities"
  | "documentKinds"
  | "exportTarget"
  | "extensions"
  | "mediaType"
  | "name"
  | "remote"
  | "studio"
>;

/* Re-exported for the same reason as ComponentMeta: a recently-opened project (keyed here by its
   absolute `root` path) is the protocol's `RecentProjectEntry`. */
export type { RecentProjectEntry } from "@jxsuite/protocol";

/* Re-exported for the same reason as ComponentMeta: the wire shape is @jxsuite/protocol's. */
export type { CodeServiceResult } from "@jxsuite/protocol";

// ─── Git types ───────────────────────────────────────────────────────────────

/* The git and package shapes are the protocol's wire contract, re-exported for the same reason as
   ComponentMeta: this bridge serves the routes the protocol declares. */
export type {
  GitBranchesResult,
  GitFileStatus,
  GitLogEntry,
  GitStatusResult,
  PackageInfo,
  PackageOpResult,
  PackageVersionInfo,
} from "@jxsuite/protocol";

/**
 * The shape of one side's half of the RPC: the requests it answers, and the messages it sends
 * unprompted. An identity type, kept so the schema below reads as what it declares.
 */
type RPCSchema<Declared> = Declared;

// ─── RPC Schema ───────────────────────────────────────────────────────────────

export interface StudioRPC {
  bun: RPCSchema<{
    requests: {
      openProject: {
        params: void;
        response: OpenProjectResult | null;
      };
      /**
       * Hand a URL to the OS. Studio's Open in Browser and Publish links route here so the target
       * opens in the user's real browser rather than a webview with no address bar, history or
       * devtools.
       */
      openExternal: {
        params: { url: string };
        response: { ok: boolean };
      };
      listDirectory: {
        params: { dir: string };
        response: DirEntry[];
      };
      readFile: {
        params: { path: string };
        response: string;
      };
      readFileBytes: {
        params: { path: string };
        /* Base64, for the same reason `uploadFile` TAKES base64: these params and results are
           JSON, and a JPEG is not a string. The caller decodes with `base64ToBytes`. */
        response: { data: string };
      };
      writeFile: {
        params: { path: string; content: string };
        response: void;
      };
      deleteFile: {
        params: { path: string };
        response: void;
      };
      renameFile: {
        params: { from: string; to: string };
        response: RenameReport;
      };
      createDirectory: {
        params: { path: string };
        response: void;
      };
      uploadFile: {
        params: { path: string; data: string };
        /* The path is the ANSWER, not an echo: a backend may store the bytes somewhere other than
           the path asked for, and the reference Studio writes has to name what was written. */
        response: { path: string; size: number };
      };
      resolveSiteContext: {
        params: { filePath: string };
        response: { sitePath: string | null };
      };
      discoverComponents: {
        params: { dir?: string };
        response: ComponentMeta[];
      };
      codeService: {
        params: { action: string; payload: JsonValue | undefined };
        response: CodeServiceResult | null;
      };
      locateFile: {
        params: { name: string };
        response: string | null;
      };
      fetchPluginSchema: {
        params: { src: string; prototype?: string; base?: string };
        response: JsonValue;
      };
      // Class / server-function resolution (mirrors dev-server /__jx_resolve__ & /__jx_server__)
      jxResolve: {
        params: { body: string };
        response: { status: number; body: string };
      };
      jxServerFunction: {
        params: { body: string };
        response: { status: number; body: string };
      };
      // Git
      gitStatus: {
        params: void;
        response: GitStatusResult;
      };
      gitBranches: {
        params: void;
        response: GitBranchesResult;
      };
      gitLog: {
        params: { limit?: number };
        response: GitLogEntry[];
      };
      gitStage: {
        params: { files: string[] };
        response: void;
      };
      gitUnstage: {
        params: { files: string[] };
        response: void;
      };
      gitCommit: {
        params: { message: string };
        response: void;
      };
      gitPush: {
        params: { setUpstream?: boolean };
        response: void;
      };
      gitPull: {
        params: void;
        response: void;
      };
      gitFetch: {
        params: void;
        response: void;
      };
      gitCheckout: {
        params: { branch: string };
        response: void;
      };
      gitCreateBranch: {
        params: { name: string };
        response: void;
      };
      gitDiff: {
        params: { path?: string };
        response: string;
      };
      gitShow: {
        params: { path: string; ref?: string };
        response: string;
      };
      gitDiscard: {
        params: { files: string[] };
        response: void;
      };
      gitInit: {
        params: void;
        response: void;
      };
      gitAddRemote: {
        params: { name: string; url: string };
        response: void;
      };
      /**
       * Build the site to its output directory, so `View: Open in Browser` opens what the author is
       * looking at rather than whatever the last build left on disk.
       *
       * Errors come back in the payload, not as a rejection: a partial build still produced pages,
       * and the author is better served by the page they asked for with the failures named beside
       * it.
       */
      buildSite: {
        params: void;
        /* `url` is the origin the result is browsable at — its own port, because this window's
           project server answers for the project's SOURCES and a built page addresses its OUTPUT
           by the same paths.

           `mode` says how the result was produced. It is absent here and means `built`, which is
           what this call always is; it exists on the shape so a reply cannot be read as compiler
           output when it is not — see `previewSite`, which always says `live`. Its absence from
           this schema is why a desktop live answer could not round-trip at all before. */
        response: {
          routes: number;
          files: number;
          errors: string[];
          mode?: SiteBuildResult["mode"];
          url?: string;
        };
      };
      /**
       * Preview the site LIVE, and point the project's open tab at a route.
       *
       * The sibling of `buildSite` and the one `View: Open in Browser` reaches first. Nothing is
       * compiled: the working tree is composed on demand and assembled by the runtime in the
       * reader's browser, so what opens carries the author's unsaved edits.
       *
       * `reused` is the answer the caller must honour. `true` means a tab already holding this
       * project's reload stream took the route, and opening another would give the author two tabs
       * on one project.
       */
      previewSite: {
        params: { route: string };
        response: {
          routes: number;
          files: number;
          errors: string[];
          mode: "live";
          url: string;
          reused: boolean;
        };
      };
      /**
       * Publish the bytes a save WOULD write for one document, so the live preview shows the canvas
       * rather than the disk. Held in memory and written nowhere.
       */
      setPreviewOverlay: {
        /** `clientId` names the window across reconnects (`project-state.md` §11.3). */
        params: { path: string; contents: string; clientId?: string };
        response: void;
      };
      /** Drop one document's unsaved bytes, or every one this client set. */
      clearPreviewOverlay: {
        params: { path?: string; clientId?: string };
        response: void;
      };
      // Files
      /* `extensions` mirrors the PAL's second argument (the format registry's document extensions);
         declaring only `query` silently dropped it and made Quick Access .json-only on desktop. */
      searchFiles: {
        params: { query: string; extensions?: string[] };
        response: DirEntry[];
      };
      /* Where a file / component tag is used. Declared AND handled in the same change: this is the
         request that would otherwise repeat searchFiles' failure — a usage count that silently
         answers "0" is indistinguishable from a component nobody has placed yet, and a delete
         confirmation would then promise nothing breaks. The parity test is the guard. */
      findReferences: {
        params: { path?: string; tagName?: string };
        response: ReferencesResult;
      };
      // Project state (`project-state.md` §3.2, §5)
      /**
       * Subscribe to the project's state: a snapshot or the missed events, then `projectEvents`
       * pushes to this socket, and `projectEnded` when the host ends the subscription.
       */
      projectSubscribe: {
        params: SubscribeRequest;
        response: SubscribeResponse;
      };
      /** A write naming the bytes it replaces; a stale base is refused with a `412` problem. */
      projectWrite: {
        /** A `WriteRequest` whose `contents` is a `WireContents`; `writeId` is required. */
        params: Omit<WriteRequest, "contents"> & { contents: WireContents };
        response: { rev: number; hash: ContentHash };
      };
      /** A delete naming what it removes; a stale base is refused with a `412` problem. */
      projectDelete: {
        params: DeleteRequest;
        response: { rev: number };
      };
      /** A rename as one operation (§9); a refusal is an answer, not an error. */
      projectRename: {
        params: WireRenameOperation;
        response: RenameOperationResult;
      };
      // Formats
      listFormats: {
        params: void;
        response: FormatSummary[];
      };
      // Extensions payload — the formats channel's sibling (specs/extensions.md §9/§9.1)
      /* The studio wire shape, not `Record<string, unknown>[]`: the PAL declares
         `listExtensions?: () => Promise<ExtensionsInfo[]>`, so a loose response type here made the
         whole desktop platform object unassignable to StudioPlatform. */
      listExtensions: {
        params: void;
        response: ExtensionsInfo[];
      };
      // The AVAILABLE half beside the ENABLED half above (specs/extensions.md §9.2). Same reason
      // For the exact wire type rather than a loose one.
      listExtensionCatalog: {
        params: void;
        response: ExtensionCatalogEntry[];
      };
      // Pre-bundled per-project entry schemas for Monaco (project.schema.json / document.schema.json)
      fetchProjectSchemas: {
        params: void;
        response: ProjectSchemasResponse;
      };
      formatAction: {
        params: FormatActionRequest;
        response: JxMutableNode | string;
      };
      resolvePaths: {
        params: ResolvePathsRequest;
        response: ResolvePathsResult;
      };
      // Data surface + secrets — desktop twins of /__studio/data/* + /__studio/secrets
      // (@jxsuite/protocol shapes; names-only secrets, owner-console row CRUD)
      dataConnections: {
        params: void;
        response: DataConnectionsResponse;
      };
      mediaStoreList: {
        params: MediaStoreListRequest;
        response: StoreListing;
      };
      mediaStoreInfo: {
        params: { store: string };
        response: MediaStoreInfo;
      };
      mediaStoreRead: {
        params: StoreRef;
        // Base64, as `readFileBytes` answers.
        response: { data: string };
      };
      mediaStoreWrite: {
        params: MediaStoreWriteRequest & { data: string };
        response: StoreEntry | null;
      };
      mediaStoreDelete: {
        params: StoreRef;
        response: void;
      };
      mediaStoreMove: {
        params: MediaStoreMoveRequest;
        response: RenameReport;
      };
      mediaStoreOptimize: {
        params: { store: string };
        response: MediaStoreOptimizeProgress;
      };
      mediaStoreOptimizing: {
        params: { store: string };
        response: MediaStoreOptimizeProgress;
      };
      mediaStorePrune: {
        params: MediaStorePruneRequest;
        response: MediaStorePruneResult;
      };
      dataConnectionTest: {
        params: DataConnectionTestRequest;
        response: DataConnectionTestResult;
      };
      dataPush: {
        params: DataPushRequest;
        response: DataPushResult;
      };
      dataRows: {
        params: DataRowsQuery;
        response: DataRowsResult;
      };
      dataInsertRow: {
        params: DataRowInsert;
        response: { row: JsonObject };
      };
      dataUpdateRow: {
        params: DataRowUpdate;
        response: { row: JsonObject };
      };
      dataDeleteRow: {
        params: DataRowDelete;
        response: { ok: boolean };
      };
      listSecrets: {
        params: void;
        response: SecretsListResponse;
      };
      setSecrets: {
        params: KeyValuePatch;
        response: SecretsSetResponse;
      };
      environment: {
        params: void;
        response: EnvironmentResponse;
      };
      remoteSecrets: {
        params: { auth: CloudflareAuth; patch?: KeyValuePatch };
        response: RemoteSecretsResponse;
      };
      // Packages
      addPackage: {
        params: { name: string };
        response: void;
      };
      removePackage: {
        params: { name: string };
        response: void;
      };
      listPackages: {
        params: void;
        response: PackageInfo[];
      };
      installDependencies: {
        params: void;
        response: PackageOpResult;
      };
      dependenciesNeedInstall: {
        params: void;
        response: boolean;
      };
      packageVersions: {
        params: void;
        response: PackageVersionInfo[];
      };
      setPackageVersions: {
        params: { updates: { name: string; version: string; dev?: boolean }[] };
        response: PackageOpResult;
      };
      createProject: {
        params: {
          name: string;
          description?: string;
          url?: string;
          adapter?: string;
          directory: string;
          /** Chosen by the user in the New Project modal; the backend never picks one. */
          destination: { kind: "path"; parent: string };
          starter?: string;
          template?: string;
          design?: {
            accent?: string;
            background?: string;
            text?: string;
            bodyFont?: string;
            headingFont?: string;
            media?: Record<string, string>;
            logo?: { name: string; base64: string };
          };
        };
        response: { root: string; config: ProjectConfig };
      };
      listStarters: {
        params: void;
        response: StarterMeta[];
      };
      /**
       * Build info for the About screen — version, channel, commit, and (where the app has an
       * updater) a human-readable update status.
       *
       * Composed on the Bun side rather than in the webview, because what it can truthfully say
       * differs per build and only the backend knows which one it is: the packaged application
       * reports what its updater last found, while a system-packaged build has no feed to check and
       * says nothing rather than guessing.
       */
      appInfo: {
        params: void;
        response: AppInfo;
      };
      // Native directory picker (New Project import destination).
      pickDirectory: {
        params: void;
        response: { path: string | null };
      };
      // Native project.json picker that binds NOTHING — the choice without the consequence, so
      // "open it in a new window" can ask which project without re-rooting the window that asked.
      pickProject: {
        params: void;
        response: { root: string; name: string } | null;
      };
      // Window management (multi-window)
      newWindow: {
        params: void;
        response: void;
      };
      openProjectInNewWindow: {
        // A window was created for the project, or one already had it and came to the front.
        // The response says which, so the caller can report what actually happened.
        params: { root: string };
        response: { declined?: true; focused: boolean; missing?: true };
      };
      setWindowProject: {
        params: { root: string };
        response: {
          declined?: true;
          deduped: boolean;
          config: ProjectConfig | null;
          missing?: true;
        };
      };
      takeOpenDocuments: {
        params: void;
        response: string[];
      };
      getProjectRoot: {
        params: void;
        response: { root: string | null };
      };
      listOpenWindows: {
        params: void;
        response: { id: number; projectRoot: string | null }[];
      };
      // Recent projects (process-shared, user-level store)
      getRecentProjects: {
        params: void;
        response: RecentProjectEntry[];
      };
      saveRecentProjects: {
        params: { projects: RecentProjectEntry[] };
        response: void;
      };
      // User settings (process-shared, user-level store)
      getSettings: {
        params: void;
        response: Record<string, string>;
      };
      /*
       * A PATCH, not the map. A whole-map write let any window overwrite the shared file with its
       * own view — and every window has its own storage partition, so a window holding no
       * settings could clear another's credentials. The resulting map comes
       * back so the caller learns what the store actually holds after composing with any concurrent
       * writer.
       */
      patchSettings: {
        params: { patch: KeyValuePatch };
        response: Record<string, string>;
      };
      /*
       * GitHub sign-in (RFC 8252 loopback + PKCE). Deliberately four narrow requests rather than
       * one credential map: the token is stored at 0600 outside the settings store precisely so the
       * webview cannot enumerate it, and none of them answers it. `githubToken` and `githubSignIn`
       * say only whether one is stored; `githubCreateRepository` spends it in the launcher.
       */
      githubSignIn: {
        params: { force?: boolean };
        response: { stored: boolean };
      };
      githubToken: {
        params: void;
        response: { stored: boolean };
      };
      githubSignOut: {
        params: void;
        response: { ok: boolean };
      };
      githubCreateRepository: {
        params: GithubRepositoryRequest;
        response: GithubRepositoryResult;
      };
    };
    messages: Record<string, never>;
  }>;
  webview: RPCSchema<{
    requests: Record<string, never>;
    messages: {
      /** The user-level settings changed — in this window, another window, or by hand. */
      settingsChanged: { settings: Record<string, string> };
      documentsPending: Record<string, never>;
      fileChanged: { path: string };
      onFileEvents: { events: FsEventPayload[] };
      /** A subscription's later events, batched (`project-state.md` §3.2). */
      projectEvents: ProjectEventsParams;
      /** The host ended a subscription; the client subscribes again (`project-state.md` §3.2). */
      projectEnded: { epoch: string };
    };
  }>;
}
