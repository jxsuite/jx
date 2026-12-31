/** Resolve.js — Generic $src module proxy + timing: "server" function proxy */

import { bodyFunction } from "@jxsuite/schema/body-analysis";
import { eraseClass } from "@jxsuite/erase";
import { siteBasePath } from "@jxsuite/schema/asset-paths";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { errorMessage } from "@jxsuite/schema/parse";
import { classImplementation, isScriptSpecifier } from "@jxsuite/schema/document-scripts";
import {
  canonicalizeLocale,
  resolveI18n,
  servedLocaleOfPath,
  localeOfRoute,
} from "@jxsuite/schema/locale";
import { mediaTypeForPath } from "@jxsuite/schema/media-type";
import { isClassFilePath, isJxnPath, parseClassFile } from "@jxsuite/schema/jxn";
import { isFunction, isNonNullObject, isString } from "@jxsuite/schema/guards";
import { readFileSync } from "node:fs";
import { projectDevEnv } from "./dev-vars.ts";
import { containedPath } from "./net-guard.ts";
import { serverScriptAddress, serverScriptImporter } from "./server-script.ts";
import {
  buildProjectExtensionRegistry,
  importClassImplementation,
  resolveFromProject,
} from "@jxsuite/compiler/format-host";
import { loadProjectSections } from "@jxsuite/compiler/project-sections";
import { loadAssetMounts } from "@jxsuite/compiler/asset-mounts";
import { loadAssetStores } from "@jxsuite/compiler/asset-stores";
import type { LoadedStores } from "@jxsuite/compiler/asset-stores";
import { resolvePathEntries } from "@jxsuite/compiler/pages-discovery";
import { projectEnv } from "@jxsuite/compiler/db-push";
import { documentUrlPattern, dynamicRouteParams } from "@jxsuite/site/routes";
import type { ResolvePathsRequest, ResolvePathsResult } from "@jxsuite/protocol/types";
import type { AssetMount } from "@jxsuite/schema/asset-paths";
import type { DynamicMethod } from "@jxsuite/runtime/types";
import type { EntryContext } from "@jxsuite/site/bake-state";
import type { ProjectSections } from "@jxsuite/compiler/project-sections";
import type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import type {
  JsonObject,
  JsonPrimitive,
  JsonValue,
  JxClassCtorDef,
  JxClassDef,
  ProjectConfig,
} from "@jxsuite/schema/types";
import type { ProjectDevEnv } from "./dev-vars.ts";
import type { SiteServerEntry } from "@jxsuite/compiler/server-request";
import { answerServerRequest, findServerRequest } from "./server-request.ts";
import { problem } from "./problem.ts";
import { parseProjectSource } from "@jxsuite/schema/project-file";
import { isSameStamp, projectFileStamp } from "@jxsuite/schema/project-file/node";

/**
 * Any value a module exports, as the proxies see it before they check it. Nothing about an export
 * is known statically (it is project or package code loaded by path), so the type only says what
 * reading it can yield: a function, an object whose members can be read in turn, or a primitive.
 */
type ExportedValue =
  | ExportedFunction
  | ExportedConstructor
  | ExportedObject
  | JsonPrimitive
  | bigint
  | symbol
  | undefined;

/** A function export as it is called. Its real signature is the contract of whoever calls it. */
type ExportedFunction = (...args: never[]) => ExportedValue | Promise<ExportedValue>;

/** A class export as it is constructed. Its real signature is the contract of whoever builds it. */
type ExportedConstructor = new (...args: never[]) => object;

/** A non-primitive export. Reading any member of it yields another {@link ExportedValue}. */
interface ExportedObject {
  readonly [member: string]: ExportedValue;
}

/**
 * A loaded module's namespace object. `default` is read as an object because the proxies only ever
 * read a named member off it, which is defined for any non-nullish value.
 */
export interface ModuleNamespace extends ExportedObject {
  readonly default?: ExportedObject;
}

/**
 * The project context a class receives as `config._project`: the config, the root, and every
 * extension-loaded section under its section key (the compiler's `_project` shape).
 */
type ProjectContext = ProjectSections & { config: ProjectConfig; root: string };

/**
 * One `project.json` generation: its config, extension registry and asset mounts, loaded together
 * because they are cheap, and the extension-loaded sections, loaded only when a class asks for
 * them.
 */
interface ProjectEntry {
  mtime: number;
  config: ProjectConfig;
  registry: ExtensionRegistry;
  mounts: AssetMount[];
  /** The full `_project` context, started by the first {@link projectContext} and shared. */
  context?: Promise<ProjectContext> | undefined;
  /** The sections a build loads (whole, not on demand), started by the first `$paths` expansion. */
  sections?: Promise<ProjectSections> | undefined;
}

/** A value the resolve proxy hands a class constructor under one config key. */
type ConfigValue = JsonValue | ProjectContext | EntryContext | undefined;

/**
 * The `config` a class is constructed with: the request's own members, plus the injected project
 * context and an empty document scope.
 */
interface ResolveConfig {
  [key: string]: ConfigValue;
  _project?: ProjectContext;
}

/** A class `/__jx_resolve__` constructs from an `$implementation` module. */
type ResolvableClass = new (config: ResolveConfig) => ResolvableInstance;

/**
 * What the resolve proxy reads off a constructed instance, in the order spec.md §12.3 fixes:
 * `resolve()` when it is a method, else `value` when the instance has one, else the instance.
 */
interface ResolvableInstance {
  readonly resolve?: ExportedValue;
  readonly value?: ExportedValue;
}

/**
 * What a server function may answer: a JSON value, sent as the response body (`undefined` →
 * `null`).
 */
type ServerFunctionResult = JsonValue | undefined;

/** A `timing: "server"` function: `fn(args, env)`, the production contract the compiler emits. */
type ServerFunction = (
  args: JsonObject,
  env: ProjectDevEnv,
) => ServerFunctionResult | Promise<ServerFunctionResult>;

export interface ResolveBody {
  $src?: string;
  $prototype?: string;
  $export?: string;
  $base?: string;
  /** The editor's working language, for a document whose path names none (server.md §3.2). */
  $locale?: JsonValue;
  [key: string]: JsonValue | undefined;
}

interface ServerFunctionBody {
  $src?: string;
  $export?: string;
  $base?: string;
  /** A server `Request`'s state key, in the document at `$base` (spec.md §11.3). */
  $state?: string;
  arguments?: JsonObject;
  [key: string]: JsonValue | undefined;
}

/**
 * True when `p` is contained within `root` or (when set) `activeProjectRoot`. Guards every
 * `import()`/read of a caller-supplied `$src`/`$base`/`$implementation` so a `../` or absolute path
 * cannot pull in arbitrary modules from the filesystem.
 */
function isImportable(p: string, root: string, activeProjectRoot: string | null): boolean {
  if (containedPath(p, root) !== null) {
    return true;
  }
  if (activeProjectRoot && containedPath(p, activeProjectRoot) !== null) {
    return true;
  }
  return false;
}

/**
 * The directory holding the document a `$base` names, which a relative `$src` resolves against.
 *
 * Hosts spell a base two ways. A page served at a site URL (`jx dev`, the live preview) names a
 * path under `root`, and a single leading slash always means that, even when the path would also
 * read as an absolute one: a root `/app` may hold a site directory `app/`. Studio's canvas
 * addresses a project by its absolute filesystem path instead (`documentBase` in
 * `packages/studio`), so its base arrives as `//abs/project/pages/x.json`, or
 * `/C:/project/pages/x.json` on Windows: the spelling the static file lanes map back to the file
 * (`serveProjectFile`). A `file:` URL's path is a filesystem path too. Those spellings name the
 * path itself only when it lies under `root` or the active project, so any other path keeps meaning
 * a site URL. The pathname is percent-decoded first, because a URL encodes a space in a directory
 * name and the filesystem does not.
 *
 * @param {string} $base - The document URL the runtime sent
 * @param {string} root - The root a site URL names a path under
 * @param {string} projectRoot - The active project, which may sit outside `root`
 * @returns {string} An absolute directory
 */
function baseDirectory($base: string, root: string, projectRoot: string): string {
  const url = new URL($base);
  const pathname = decodeURIComponent(url.pathname);
  const urlDir = pathname.slice(0, pathname.lastIndexOf("/") + 1);
  return pathOfUrl(url, urlDir, root, projectRoot);
}

/**
 * The file a document's URL names, by the rule {@link baseDirectory} reads a directory with: the
 * address a browser read a document from, back to the document on disk.
 *
 * @param {URL} url - The document's URL
 * @param {string} root - The root a site URL names a path under
 * @param {string} projectRoot - The active project, which may sit outside `root`
 * @returns {string} An absolute path
 */
function documentFile(url: URL, root: string, projectRoot: string): string {
  return pathOfUrl(url, decodeURIComponent(url.pathname), root, projectRoot);
}

/**
 * The filesystem path one URL path names: itself when it spells a path under `root` or the active
 * project, and otherwise a path under `root`.
 *
 * @param {URL} url - The URL the path was read from, for its scheme
 * @param {string} urlPath - The decoded path to map: the URL's own, or its directory
 * @param {string} root - The root a site URL names a path under
 * @param {string} projectRoot - The active project, which may sit outside `root`
 * @returns {string} An absolute path
 */
function pathOfUrl(url: URL, urlPath: string, root: string, projectRoot: string): string {
  const spellsPath = urlPath.startsWith("//") || /^\/[A-Za-z]:/.test(urlPath);
  const fsPath = spellsPath ? urlPath.slice(1) : url.protocol === "file:" ? urlPath : null;
  if (
    fsPath !== null &&
    isAbsolute(fsPath) &&
    (containedPath(fsPath, root) !== null || containedPath(fsPath, projectRoot) !== null)
  ) {
    return resolve(fsPath);
  }
  return resolve(root, `.${urlPath}`);
}

/**
 * The project-relative path of the document a `$base` names, by the rule {@link baseDirectory} reads
 * it with: the path a page's served locale is read off (`pages/es/videos.json`). `""` when there is
 * no `$base`, or when it names a document outside the project, whose path says nothing about the
 * project's locales: a `../es/x.json` would otherwise read as Spanish.
 *
 * @param {string | undefined} $base - The document URL the caller sent
 * @param {string} root - The root a site URL names a path under
 * @param {string} projectRoot - The active project
 * @returns {string} A `/`-separated project-relative path, or `""`
 */
function documentPathInProject($base: string | undefined, root: string, projectRoot: string) {
  if (!$base) {
    return "";
  }
  const rel = relative(projectRoot, documentFile(new URL($base), root, projectRoot));
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return "";
  }
  return rel.split(sep).join("/");
}

/**
 * Per-project cache, invalidated when project.json changes on disk. It holds the PROMISE, keyed by
 * the mtime it was started for, so concurrent requests on a cold cache share one load.
 *
 * Both halves of that are load-bearing. Every project file the canvas fetches asks for the asset
 * mounts, and the canvas fetches a document's `$elements` in parallel: before the promise was
 * cached, each of them started its own load, so a page with 25 components ran 25 at once. And the
 * sections are not part of it: a content section loads every entry of every collection, which for a
 * 910-entry knowledge base is ten seconds of parsing, so serving a JSON file next to it waited ten
 * seconds for data it never reads. Both together put a component fetch past the canvas's register
 * timeout on every cold open.
 */
const projectEntryCache = new Map<
  string,
  { mtime: number; path: string; entry: Promise<ProjectEntry | null> }
>();

/**
 * Lazy-load project context (project.json + extension-loaded sections) for class instantiation.
 * Sections land under their section keys (e.g. `content` for the parser), matching the compiler's
 * `_project` shape.
 *
 * @param {string} projectRoot
 * @returns {Promise<ProjectContext | null>} `{ config, root, ...sections }` or null
 */
export async function projectContext(projectRoot: string): Promise<ProjectContext | null> {
  const entry = await loadProjectEntry(projectRoot);
  if (!entry) {
    return null;
  }
  // This host draws the canvas, so entries a project holds back stay visible to authors.
  entry.context ??= loadProjectSections(projectRoot, entry.config, entry.registry, {
    includeHeld: true,
    keepLast: true,
    lazy: true,
  }).then((sections) => ({ config: entry.config, root: projectRoot, ...sections }));
  try {
    return await entry.context;
  } catch {
    // A failed load is not remembered: the next class to ask tries again.
    entry.context = undefined;
    return null;
  }
}

/**
 * Whether a class reads `_project` through its sections' on-demand methods, by declaring `static
 * projectOnDemand = true` (specs/extensions.md §8). The sections here are loaded lazily, so a class
 * that reads one synchronously (a `content.get(type)`) would find nothing it had not loaded; such a
 * class is handed every section whole instead, exactly what it was always given.
 */
function readsProjectOnDemand(ExportedClass: ExportedFunction | ExportedConstructor): boolean {
  return "projectOnDemand" in ExportedClass && ExportedClass.projectOnDemand === true;
}

/** A section an owner loaded on demand: `complete()` makes it whole (extensions.md §8). */
interface OnDemandSection {
  complete: () => Promise<void>;
}

/** Whether a project-context value is a section loaded on demand, by its `complete` method. */
function isOnDemandSection(
  value: ProjectContext[string],
): value is ProjectContext[string] & OnDemandSection {
  return isNonNullObject(value) && "complete" in value && isFunction(value.complete);
}

/** Make every section of a project context whole, for a class that reads them synchronously. */
async function completeSections(context: ProjectContext): Promise<void> {
  for (const value of Object.values(context)) {
    if (isOnDemandSection(value)) {
      await value.complete();
    }
  }
}

/** Load (or reuse) the cached project config, extension registry and asset mounts. */
async function loadProjectEntry(projectRoot: string): Promise<ProjectEntry | null> {
  const stamp = projectFileStamp(projectRoot);
  if (!stamp) {
    return null;
  }
  const cached = projectEntryCache.get(projectRoot);
  if (cached && isSameStamp(cached, stamp)) {
    return cached.entry;
  }
  const entry = readProjectEntry(projectRoot, stamp.path, stamp.mtime);
  projectEntryCache.set(projectRoot, { ...stamp, entry });
  /* A failed read is not kept: the usual one is a project whose install has not run, and an install
     leaves `project.json` as it was. */
  const read = await entry;
  if (!read && projectEntryCache.get(projectRoot)?.entry === entry) {
    projectEntryCache.delete(projectRoot);
  }
  return read;
}

/** Read one project file generation. Never rejects: any failure answers "no project context". */
async function readProjectEntry(
  projectRoot: string,
  projectFile: string,
  mtime: number,
): Promise<ProjectEntry | null> {
  try {
    /* Trust boundary. The project file is the project's own config, which the editor and
       `jx validate` hold to its per-project schema. Any failure reading it below is caught here
       and answers "no project context". */
    const config = parseProjectSource(readFileSync(projectFile, "utf8"), projectFile);
    const registry = await buildProjectExtensionRegistry(projectRoot, config);
    const { mounts } = await loadAssetMounts(registry, config, projectRoot);
    return { config, mounts, mtime, registry };
  } catch {
    return null;
  }
}

/**
 * The path a project says it is deployed under, or `""` for a site at an origin root.
 *
 * Read off `project.json`'s `url` (`@jxsuite/schema/asset-paths`), through the same mtime-keyed
 * cache the asset mounts use — a second cache on the same file would be a second thing to
 * invalidate, and this is asked on every request.
 *
 * @param {string} projectRoot
 * @returns {Promise<string>} A path with a leading slash and no trailing one, or `""`
 */
export async function projectSiteBase(projectRoot: string): Promise<string> {
  const entry = await loadProjectEntry(projectRoot);
  return siteBasePath(entry?.config.url);
}

/**
 * The `Content-Type` a server sends for a project file: the media type an enabled format declares
 * for its extension, else the core correction table (specs/extensions.md §7).
 *
 * @param {string} projectRoot
 * @param {string} path - A file path or name; only its extension is read
 * @returns {Promise<string | null>} Null leaves the host's own answer alone
 */
export async function projectMediaType(projectRoot: string, path: string): Promise<string | null> {
  const entry = await loadProjectEntry(projectRoot);
  return mediaTypeForPath(path, entry?.registry.formats);
}

/**
 * Set `Content-Type` on a static response when {@link projectMediaType} answers.
 *
 * A `.jxn` file is left alone: its responder already serves it as the JSON a reader parses.
 *
 * @param {Response} res
 * @param {string} projectRoot
 * @param {string} path
 * @returns {Promise<Response>} `res`
 */
export async function withProjectMediaType(
  res: Response,
  projectRoot: string,
  path: string,
): Promise<Response> {
  if (isJxnPath(path)) {
    return res;
  }
  const type = await projectMediaType(projectRoot, path);
  if (type !== null) {
    res.headers.set("Content-Type", type);
  }
  return res;
}

/**
 * Extension asset mounts for a project (specs/extensions.md §8.5) — the directories the dev server
 * serves at their site URLs, so content-relative images resolve exactly as they will once built.
 *
 * @param {string} projectRoot
 * @returns {Promise<AssetMount[]>} Mounts, or an empty list when there is no project here
 */
export async function projectAssetMounts(projectRoot: string): Promise<AssetMount[]> {
  const entry = await loadProjectEntry(projectRoot);
  return entry?.mounts ?? [];
}

/**
 * The external stores a project declares (specs/storage.md §5), opened on each ask: opening one
 * contacts no service, and its credentials come from `.dev.vars`, which changes on its own.
 *
 * @param {string} projectRoot
 * @returns {Promise<LoadedStores>}
 */
export async function projectStores(projectRoot: string): Promise<LoadedStores> {
  const entry = await loadProjectEntry(projectRoot);
  return entry
    ? loadAssetStores(entry.registry, entry.config, projectRoot)
    : { errors: [], stores: [] };
}

/**
 * Expand a page's `$paths` with the build's own resolver (extensions.md §8), over the project
 * context the resolve proxy loads: the studio's route-parameter picker asks for it, so every
 * discriminator an enabled extension registers offers its values there.
 *
 * @param {string} projectRoot
 * @param {ResolvePathsRequest} request - The `$paths` value, and the page it belongs to (whose
 *   locale scopes a localized collection)
 * @returns {Promise<ResolvePathsResult>}
 */
export async function resolveProjectPaths(
  projectRoot: string,
  request: ResolvePathsRequest,
): Promise<ResolvePathsResult> {
  const entry = await loadProjectEntry(projectRoot);
  if (!entry) {
    throw new Error(`No loadable project at ${projectRoot}`);
  }
  const { paths } = request;
  let workingLocale: string | null = null;
  if (request.locale !== undefined) {
    workingLocale = canonicalizeLocale(request.locale);
    if (
      workingLocale === null ||
      !resolveI18n(entry.config).i18n?.locales.includes(workingLocale)
    ) {
      throw new Error(
        `locale ${JSON.stringify(request.locale)} is not one of the project's declared locales`,
      );
    }
  }
  const ref = !Array.isArray(paths) && "$ref" in paths ? paths.$ref : undefined;
  if (isString(ref) && containedPath(resolve(projectRoot, ref), projectRoot) === null) {
    throw new Error("$paths.$ref escapes the project");
  }
  try {
    entry.sections ??= loadProjectSections(projectRoot, entry.config, entry.registry, {
      includeHeld: true,
      keepLast: true,
    });
    const sections = await entry.sections;
    // The page's own pattern and parameters reach the source, as the build hands them, so a
    // Content type with a route derives each entry's parameters from the page it serves.
    const urlPattern = request.page === undefined ? undefined : documentUrlPattern(request.page);
    const { i18n } = resolveI18n(entry.config);
    /* The page's own language wins, then the working language (studio.md §20.6), as the resolve
       proxy reads a `$base` and a `$locale`; with neither, the build's reading of the route. */
    const locale =
      (request.page === undefined ? null : servedLocaleOfPath(request.page, i18n)) ??
      workingLocale ??
      (urlPattern === undefined ? null : localeOfRoute(urlPattern, i18n));
    const route =
      urlPattern === undefined
        ? undefined
        : { params: dynamicRouteParams(request.page), urlPattern };
    return {
      entries: await resolvePathEntries(paths, {
        env: projectEnv(projectRoot),
        locale,
        projectConfig: entry.config,
        projectRoot,
        registry: entry.registry,
        route,
        sections,
      }),
    };
  } catch (error) {
    // A failed load is not remembered: the next request tries again.
    entry.sections = undefined;
    throw error;
  }
}

/**
 * Handle POST /**jx_resolve** — proxy $prototype + $src entries.
 *
 * @param {Request} req
 * @param {string} root
 * @param {string | null} [activeProjectRoot]
 */
export async function handleResolve(
  req: Request,
  root: string,
  activeProjectRoot: string | null = null,
) {
  let body: ResolveBody;
  try {
    /* SAFETY: trust boundary. The body parsed as JSON, and this route's caller is the runtime's
       `$prototype` proxy, which posts the entry's own JSON members with string `$`-keys. A body
       that breaks that throws in this handler, as it always has. */
    body = (await req.json()) as ResolveBody;
  } catch {
    return problem("invalidRequest", "Invalid JSON body");
  }
  return resolveEntryBody(body, root, activeProjectRoot);
}

/**
 * The class an enabled extension's manifest provides under `name`, as a descriptor path: what a
 * bare `$prototype` with no `$src` names, as the build's manifest lookup reads it. Undefined when
 * no enabled extension provides one, or there is no project at `projectRoot`.
 *
 * @param {string} projectRoot
 * @param {string} name - The entry's `$prototype`
 */
export async function projectClassSrc(
  projectRoot: string,
  name: string,
): Promise<string | undefined> {
  const project = await loadProjectEntry(projectRoot);
  return project?.registry.byName(name)?.classPath;
}

/**
 * Construct the class one `$prototype` entry names and answer with its value: the pipeline behind
 * POST `/__jx_resolve__`, for a host that holds the entry itself.
 *
 * The runtime posts an entry with no page around it, so its class sees an empty route and state. A
 * host that composed the page (the live preview, resolving a page's build-time entries before it is
 * shelled) passes `document` instead: the route with its parameters and the state resolved so far,
 * which is what a build hands a class as `_document`. Without it a `ContentEntry` whose `id` is
 * `#/$params/slug` reads no slug and resolves to `null`.
 *
 * @param {ResolveBody} body - The entry's own members, with `$src` and an optional `$base`
 * @param {string} root
 * @param {string | null} [activeProjectRoot]
 * @param {EntryContext} [document] - The page the entry belongs to, when the caller has it
 * @returns {Promise<Response>} The value as JSON, or a problem naming why it did not resolve
 */
export async function resolveEntryBody(
  body: ResolveBody,
  root: string,
  activeProjectRoot: string | null = null,
  document?: EntryContext,
): Promise<Response> {
  const { $src, $prototype, $export: xport, $base, $locale, ...members } = body;
  const config: ResolveConfig = members;
  if (!$src) {
    return problem("invalidRequest", "Missing $src");
  }
  const projectRoot = activeProjectRoot || root;
  const project = await loadProjectEntry(projectRoot);
  const { i18n } = resolveI18n(project?.config ?? {});

  let moduleAbsPath;
  let docDir: string | null = null;
  // A bare specifier resolves through Node's module resolution (an installed package), so the
  // Class file — and the `$implementation` sibling it names — are as trusted as the package's own
  // Code. The root-escape guard only binds a caller-supplied relative `$src`/`$base`.
  let trustedResolution = false;
  try {
    docDir = $base ? baseDirectory($base, root, activeProjectRoot || root) : null;
    if ($src.startsWith("./") || $src.startsWith("../")) {
      // Relative path
      moduleAbsPath = resolve(docDir ?? (activeProjectRoot || root), $src);
      if (!isImportable(moduleAbsPath, root, activeProjectRoot)) {
        return new Response(`$src "${$src}" escapes the project root`, { status: 403 });
      }
    } else {
      // Npm/bare specifier — the project's own install, never the server's (a class package is an
      // Extension of the project, specs/extensions.md §3, and the build resolves it the same way).
      moduleAbsPath = resolveFromProject(projectRoot, $src);
      trustedResolution = true;
    }
  } catch (error) {
    return new Response(`Cannot resolve $src "${$src}": ${errorMessage(error)}`, { status: 400 });
  }

  /* The language the editor is working in, for a document whose path names none: a layout, a
     component, or a body posted with no `$base`, such as Studio's `$paths` parameter picker. A tag
     the project does not declare is refused rather than ignored: answering unscoped would draw
     every translation at once, which is the defect the locale exists to prevent. The cloud
     session's resolver refuses the same bodies, so a body means one thing on every host, and in
     the same order: after `$src` resolves, so a body wrong in both ways is answered for its `$src`
     on either. */
  let workingLocale: string | null = null;
  if ($locale !== undefined) {
    workingLocale = canonicalizeLocale($locale);
    if (workingLocale === null || !i18n?.locales.includes(workingLocale)) {
      return problem(
        "invalidRequest",
        `$locale ${JSON.stringify($locale)} is not one of the project's declared locales`,
      );
    }
  }

  // Rebase relative config paths from doc-relative to CWD-relative
  if (docDir) {
    for (const [k, v] of Object.entries(config)) {
      if (isString(v) && (v.startsWith("./") || v.startsWith("../"))) {
        config[k] = `./${relative(process.cwd(), resolve(docDir, v)).split("\\").join("/")}`;
      }
    }
  }

  // A class file (.class.json, or .class.jxn, spec.md §22.7): read it, and follow what implements it
  if (isClassFilePath(moduleAbsPath)) {
    try {
      const content = readFileSync(moduleAbsPath, "utf8");
      const classDef = parseClassFile(content, moduleAbsPath);

      // Inject project context for classes that need it
      const projectCtx = await projectContext(projectRoot);
      if (projectCtx) {
        config._project = projectCtx;
      }
      /* The route's locale, which a `ContentEntry` or `ContentCollection` scopes a `{locale}` type
         by (site-architecture.md §13.3). The page's own language wins over the working one:
         `pages/es/x.json` is served in Spanish whatever the editor last picked. */
      const locale =
        servedLocaleOfPath(documentPathInProject($base, root, projectRoot), i18n) ?? workingLocale;
      config._document = document ?? {
        route: { _pathParams: {}, ...(locale !== null && { locale }) },
        state: {},
      };

      const impl = classImplementation(classDef, moduleAbsPath);
      if (impl) {
        // Hybrid mode: redirect to the JS implementation, or to the class's own module
        let mod: ModuleNamespace;
        if (impl.kind === "own") {
          // The module is text inside the class file, which the checks above let this host read.
          mod = await importClassImplementation(impl.specifier, projectRoot);
        } else {
          const implPath = resolve(dirname(moduleAbsPath), impl.ref);
          // A trusted (bare-specifier) class file names its own sibling implementation; only a
          // Project-local relative $src is held to the root-escape guard.
          if (!trustedResolution && !isImportable(implPath, root, activeProjectRoot)) {
            return problem("pathOutsideProject", "$implementation escapes the project root");
          }
          mod = await importModule(implPath);
        }
        const exportName = xport ?? classDef.title ?? $prototype;
        const ExportedClass =
          exportName === undefined ? undefined : (mod[exportName] ?? mod.default?.[exportName]);
        if (!isExportedFunction(ExportedClass)) {
          const where = impl.kind === "own" ? "its own module" : impl.ref;
          return new Response(`Export "${exportName}" not found in "${where}"`, {
            status: 500,
          });
        }
        if (config._project && !readsProjectOnDemand(ExportedClass)) {
          await completeSections(config._project);
        }
        /* SAFETY: trust boundary. A class file's `$implementation` names the module exporting the
           class it describes, whose constructor takes one config object (spec.md §12.3, §12.4).
           It is a function, checked above; one that is not constructible throws here, inside the
           try whose catch answers a problem. */
        const ClassCtor = ExportedClass as ResolvableClass;
        return Response.json(await instanceResult(new ClassCtor(config)));
      }

      // Self-contained: construct class from schema. Its JSON bodies cannot await a section.
      if (config._project) {
        await completeSections(config._project);
      }
      const DynClass = classFromSchema(classDef);
      return Response.json(await instanceResult(new DynClass(config)));
    } catch (error) {
      return problem("internalError", errorMessage(error));
    }
  }

  // Non-Function $prototype must use a class file as entrypoint
  return new Response(
    `Non-Function $prototype "${$prototype}" requires a .class.json or .class.jxn $src, got ` +
      `"${$src}". Wrap the class in a class file with $implementation, or its own module.`,
    { status: 400 },
  );
}

/**
 * Handle POST `/__jx_server__` — proxy timing: "server" function calls. It is the only way an
 * interpreting runtime calls a server function (spec.md §11.4): the runtime never imports the
 * module in the browser, it posts the call here, and the function runs server-side with `env`.
 *
 * A relative `$src` resolves against the directory of the document `$base` names (`baseDirectory`):
 * a site URL's path under `root`, or the absolute path Studio's canvas sends. The imported module
 * stays cached for as long as the host runs, so an edit to it takes effect when the host restarts.
 *
 * @param {Request} req
 * @param {string} root - The root a site-URL `$base`, or a `$src` without one, resolves under
 * @param {string} [projectRoot] - The active project: the function's `env` carries its `.dev.vars`,
 *   and a module under it is importable as one under `root` is. `root` when omitted
 */
export async function handleServerFunction(req: Request, root: string, projectRoot = root) {
  let body: ServerFunctionBody;
  try {
    /* SAFETY: trust boundary. The body parsed as JSON, and this route's caller is the runtime's
       server-function proxy, which posts `{ $src, $export, $base, arguments }` with string
       `$`-keys and an object of arguments. A body that breaks that throws in this handler, as it
       always has. */
    body = (await req.json()) as ServerFunctionBody;
  } catch {
    return problem("invalidRequest", "Invalid JSON body");
  }

  const { $src, $export: xport, $base, $state, arguments: args = {} } = body;
  if ($state) {
    return proxyServerRequest($state, $base, args, root, projectRoot);
  }
  if (!$src || !xport) {
    return problem("invalidRequest", "Missing $src or $export");
  }

  let module: string | (() => Promise<ModuleNamespace>);
  if (isScriptSpecifier($src)) {
    // The document's own server script (spec.md §23.2): text inside a document, named by where
    // Whoever read the document found it.
    const address = serverScriptAddress($src);
    if (address.kind === "refused") {
      return problem("invalidRequest", address.reason);
    }
    const documentPath =
      address.kind === "path"
        ? resolve(projectRoot, address.path)
        : documentFile(address.url, root, projectRoot);
    if (!isImportable(documentPath, root, projectRoot)) {
      return new Response(`$src "${$src}" escapes the project root`, { status: 403 });
    }
    module = () => importServerScript(documentPath, projectRoot);
  } else {
    try {
      module = $base ? resolve(baseDirectory($base, root, projectRoot), $src) : resolve(root, $src);
    } catch (error) {
      return problem("invalidRequest", `Cannot resolve $src: ${errorMessage(error)}`);
    }

    if (!isImportable(module, root, projectRoot)) {
      return new Response(`$src "${$src}" escapes the project root`, { status: 403 });
    }
  }

  // Match the production contract `fn(args, env)` (compiler emits `fn(args, c.env)`): the dev proxy
  // Runs server-side, so its `env` is the extension mounts' own, `process.env` merged under the
  // Project's `.dev.vars` plus `JX_PROJECT_ROOT` (server.md §3.3).
  const result = await callServerExport(module, xport, args, projectDevEnv(projectRoot));
  if (result.ok) {
    return Response.json(result.value ?? null);
  }
  if (result.stage === "import") {
    return new Response(`Failed to import "${$src}": ${result.message}`, { status: 500 });
  }
  if (result.stage === "export") {
    return new Response(`Export "${xport}" not found in "${$src}"`, { status: 500 });
  }
  return problem("internalError", result.message);
}

/**
 * Answer the proxy's call of a server `Request`: the entry named `key` in the document at `$base`,
 * or in the project's `state`, run with the development environment. The definition is read from
 * the project, never from the request.
 */
async function proxyServerRequest(
  key: string,
  $base: string | undefined,
  args: JsonObject,
  root: string,
  projectRoot: string,
): Promise<Response> {
  if (!$base) {
    return problem("invalidRequest", "A server Request call needs $base, the document's address");
  }
  let documentPath: string;
  try {
    documentPath = documentFile(new URL($base), root, projectRoot);
  } catch (error) {
    return problem("invalidRequest", `Cannot resolve $base: ${errorMessage(error)}`);
  }
  if (!isImportable(documentPath, root, projectRoot)) {
    return new Response(`$base "${$base}" escapes the project root`, { status: 403 });
  }
  const found = findServerRequest(documentPath, key, projectRoot);
  if (!found.ok) {
    return found.response;
  }
  return answerServerRequest(found.def, args, projectDevEnv(projectRoot));
}

/** What {@link callServerExport} answers: the function's value, or the stage that failed and why. */
export type ServerExportResult =
  | { ok: true; value: ServerFunctionResult }
  | { ok: false; stage: "import" | "export" | "call"; message: string };

/**
 * Import a module, read one export and call it as `fn(args, env)`, the contract a `timing:
 * "server"` function has in production (compiler.md §6.3).
 *
 * The one place a dev host runs a server function, so the `/__jx_server__` proxy and the site
 * worker's stand-in route in `jx dev` agree on what an export is (a named export, else a member of
 * a default export) and on where each failure belongs. It decides nothing about WHICH module may
 * run: the proxy's caller names one in a request and checks containment first, while the stand-in
 * route's modules come from the build, so each does its own checking before it gets here.
 *
 * @param {string | (() => Promise<ModuleNamespace>)} module - Absolute path of the module or a
 *   specifier already resolved, or how the module is imported when it is no file: a document's own
 *   server script (`importServerScript`)
 * @param {string} exportName - The export to call
 * @param {JsonObject} args - The function's first argument
 * @param {ProjectDevEnv} env - The function's second argument: the platform environment
 * @returns {Promise<ServerExportResult>}
 */
export async function callServerExport(
  module: string | (() => Promise<ModuleNamespace>),
  exportName: string,
  args: JsonObject,
  env: ProjectDevEnv,
): Promise<ServerExportResult> {
  let mod: ModuleNamespace;
  try {
    mod = await (isString(module) ? importModule(module) : module());
  } catch (error) {
    return { message: errorMessage(error), ok: false, stage: "import" };
  }

  const fn = mod[exportName] ?? mod.default?.[exportName];
  if (!isExportedFunction(fn)) {
    return { message: `Export "${exportName}" not found`, ok: false, stage: "export" };
  }

  try {
    /* SAFETY: trust boundary. A `timing: "server"` module exports its functions with the signature
       `fn(args, env)` and a JSON answer (spec.md §11.4); this one is a function, checked above. */
    const serverFn = fn as ServerFunction;
    return { ok: true, value: await serverFn(args, env) };
  } catch (error) {
    return { message: errorMessage(error), ok: false, stage: "call" };
  }
}

/**
 * Run a server function the build collected (`SiteServerEntry`), as the site worker would: a `./`
 * path resolves against the root, a document's own server script (`jx-script:pages/x.json#server`,
 * spec.md §23.2) from that document, any other specifier through the project's own `package.json`.
 * It applies no containment check, because the module path comes from the build and never from a
 * request. `jx dev`'s stand-in route and the dev mounts' published actions both run entries through
 * it.
 *
 * @param {string} root - Absolute project root
 * @param {SiteServerEntry} entry - A function entry; a server `Request` is sent, not run, here
 * @param {JsonObject} args
 * @param {ProjectDevEnv} env
 * @returns {Promise<ServerExportResult>}
 */
export async function runSiteServerExport(
  root: string,
  entry: SiteServerEntry,
  args: JsonObject,
  env: ProjectDevEnv,
): Promise<ServerExportResult> {
  let module: string | (() => Promise<ModuleNamespace>);
  if (isScriptSpecifier(entry.src)) {
    // A document's own server script (spec.md §23.2), which the build named by its project path.
    const address = serverScriptAddress(entry.src);
    if (address.kind !== "path") {
      const message = `"${entry.src}" names no server script of a document in this project`;
      return { message, ok: false, stage: "import" };
    }
    const documentPath = resolve(root, address.path);
    module = () => importServerScript(documentPath, root);
  } else {
    try {
      module =
        entry.src.startsWith("./") || entry.src.startsWith("../")
          ? resolve(root, entry.src)
          : resolveFromProject(root, entry.src);
    } catch (error) {
      return { message: errorMessage(error), ok: false, stage: "import" };
    }
  }
  return callServerExport(module, entry.exportName, args, env);
}

/**
 * Whether an export is a function. Every function is callable, constructible or both, which is all
 * the narrowed type claims; which of the two a proxy needs is that proxy's own contract.
 */
function isExportedFunction(value: ExportedValue): value is ExportedFunction | ExportedConstructor {
  return isFunction(value);
}

/** Import a module by absolute path, as its namespace object. */
async function importModule(path: string): Promise<ModuleNamespace> {
  /* SAFETY: a dynamic import() resolves to the module's namespace object, whose own members are its
     exports; every member the proxies read off one is checked to be a function before use. */
  return (await import(path)) as ModuleNamespace;
}

/**
 * Import the server module a document carries (spec.md §23.2), as its namespace object. One
 * importer for every dev host in the process, so a script is imported once whichever route asks.
 *
 * @param documentPath - Absolute path of the document. The caller has checked it may be read.
 * @param projectRoot - The project the document belongs to.
 */
export const importServerScript = serverScriptImporter(importModule);

/**
 * What a constructed class answers with: its `resolve()` result, else its `value`, else itself; a
 * function answers `null`.
 */
async function instanceResult(
  instance: ResolvableInstance,
): Promise<ExportedValue | ResolvableInstance> {
  if (isFunction(instance.resolve)) {
    return await instance.resolve();
  }
  const value = "value" in instance ? instance.value : instance;
  /* A value that is a function, such as an event handler a class gives the canvas, is no JSON: it
     answers null, which binds nothing, rather than failing the whole resolve. */
  return isFunction(value) ? null : value;
}

/**
 * Whether a class document's `$defs.constructor` is its own constructor definition, rather than the
 * `Object.prototype.constructor` function every object parsed from JSON inherits.
 *
 * @param rawCtor - What `$defs.constructor` reads as
 */
function isCtorDef(
  rawCtor: NonNullable<JxClassDef["$defs"]>["constructor"],
): rawCtor is JxClassCtorDef {
  return isNonNullObject(rawCtor);
}

/**
 * Dynamically construct a class from a .class.json schema definition. Server-side variant — no
 * private field limitations.
 *
 * @param {JxClassDef} classDef
 */
function classFromSchema(authored: JxClassDef) {
  // Member bodies as JavaScript before anything compiles them (spec.md §23.1).
  const classDef = eraseClass(authored, authored.title ?? "a class");
  const fields = classDef.$defs?.fields ?? {};
  const rawCtor = classDef.$defs?.constructor;
  const ctor = isCtorDef(rawCtor) ? rawCtor : undefined;
  const methods = classDef.$defs?.methods ?? {};

  // oxlint-disable-next-line typescript/no-extraneous-class -- methods are attached to the prototype dynamically below
  class DynClass {
    constructor(config: ResolveConfig = {}) {
      // Each field lands as an own property by assignment, as `this[id] = value` would put it.
      for (const [key, field] of Object.entries(fields)) {
        const id = field.identifier ?? key;
        if (config[id] !== undefined) {
          Object.assign(this, { [id]: config[id] });
        } else if (field.initializer !== undefined) {
          Object.assign(this, { [id]: field.initializer });
        } else if (field.default !== undefined) {
          Object.assign(this, { [id]: structuredClone(field.default) });
        } else {
          Object.assign(this, { [id]: null });
        }
      }
      if (ctor?.body) {
        const bodyStr = Array.isArray(ctor.body) ? ctor.body.join("\n") : ctor.body;
        new Function("config", bodyStr).call(this, config);
      }
    }
  }

  for (const [key, method] of Object.entries(methods)) {
    const name = method.identifier ?? key;
    const params = (method.parameters ?? []).map((p) => {
      if (p.$ref) {
        return p.$ref.split("/").pop() ?? "arg";
      }
      const n = p.identifier ?? p.name;
      return isString(n) ? n : "arg";
    });
    const bodyStr = Array.isArray(method.body) ? method.body.join("\n") : (method.body ?? "");

    if (method.role === "accessor") {
      const descriptor: PropertyDescriptor = {};
      if (method.getter) {
        // SAFETY: `new Function(body)` with no parameter names builds the zero-argument getter.
        descriptor.get = new Function(method.getter.body ?? "") as DynamicMethod;
      }
      if (method.setter) {
        const sp = (method.setter.parameters ?? []).map((p) => p.$ref?.split("/").pop() ?? "v");
        // SAFETY: `new Function(...sp, body)` builds a function over the setter's own parameters.
        descriptor.set = new Function(...sp, method.setter.body ?? "") as DynamicMethod;
      }
      Object.defineProperty(DynClass.prototype, name, {
        ...descriptor,
        configurable: true,
      });
    } else if (method.scope === "static") {
      Object.assign(DynClass, { [name]: bodyFunction(params, bodyStr) });
    } else {
      Object.assign(DynClass.prototype, { [name]: bodyFunction(params, bodyStr) });
    }
  }

  Object.defineProperty(DynClass, "name", {
    configurable: true,
    value: classDef.title,
  });
  return DynClass;
}
