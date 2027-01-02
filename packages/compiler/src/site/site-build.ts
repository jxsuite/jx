/**
 * Site-build — Multi-page build orchestrator
 *
 * Coordinates the full site build pipeline: 1. Load project.json 2. Discover pages/ routes 3.
 * Expand dynamic routes ($paths) 4. For each route: resolve layout, merge $head, inject context,
 * compile 5. Emit compiled files to dist/, with the Custom Elements Manifest of the components it
 * compiled (spec.md §16.8) 6. Generate redirects
 *
 * This is the Phase 1 implementation of site-architecture spec §12.
 *
 * @docs framework/build
 * @docs framework/concepts/lists
 */

import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type * as Esbuild from "esbuild";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  isJsonObject,
  isMappedArray,
  isBoolean,
  isFunction,
  isNonNullObject,
  isNumber,
  isPrototypeDef,
  isRef,
  isString,
  isTemplateString,
} from "@jxsuite/schema/guards";
import { cemManifest, cemManifestText } from "@jxsuite/schema/cem-manifest";
import type { CemDefinition } from "@jxsuite/schema/cem-manifest";
import { DEFAULT_CHARSET, REDIRECT_STATUSES } from "@jxsuite/schema/defs";
import { classifyFunctionEntries } from "@jxsuite/schema/function-role";
import { errorMessage } from "@jxsuite/schema/parse";
import { buildReferenceView, relationshipTargets } from "@jxsuite/schema/reference-view";
import {
  isNpmSpecifier,
  npmAssetPath,
  sidecarAssetPath,
  siteAbsoluteUrl,
  siteBasePath,
  withBase,
} from "@jxsuite/schema/asset-paths";
import { resolveBuildTime } from "./build-time.ts";
import {
  rebaseDocument,
  rewriteCssUrls,
  rewriteHtmlBase,
  rewriteHtmlUrls,
  rewriteMarkdownUrls,
} from "./base-path.ts";
import {
  CLIENT_EXTERNALS,
  bundleEntries,
  bundleEntry,
  bundleWorkerSource,
  isBundleableSrc,
  bundleSource,
  resolveSidecarEntry,
  scriptSyntaxError,
} from "./bundler.ts";
import type { BundleRequest } from "./bundler.ts";
import { negotiatesRoot } from "./locale-negotiation.ts";
import { splitLocaleRoots } from "./locale-roots.ts";
import { publishedRoute, publishedUrl, singleOriginI18n } from "@jxsuite/schema/locale";
import { pageRelativePath, routePatternProblem } from "@jxsuite/site/routes";
import { projectEnv } from "./project-env.ts";
import { loadProjectConfig } from "./site-loader.ts";
import type { ResolvedProjectConfig } from "./site-loader.ts";
import {
  discoverPages,
  expandDynamicRoutes,
  readPageDocument,
  readTranslationKeys,
  resolveRouteCollisions,
} from "./pages-discovery.ts";
import {
  buildHeaderRules,
  contentTypeRules,
  rebaseHeaderRules,
  writeHeaders,
  writeNoJekyll,
} from "./headers-emitter.ts";
import { buildProjectExtensionRegistry } from "./format-host.ts";
import { syncWranglerConfig } from "./environment.ts";
import { loadProjectSections, sectionOwnerActive } from "./project-sections.ts";
import {
  collectStateClassEntries,
  entriesFor,
  mountActive,
  stateClassNames,
} from "./state-class-entries.ts";
import type { StateClassEntries } from "./state-class-entries.ts";
import type { ProjectSections } from "./project-sections.ts";
import { collectAssetRefs, copyMountedAssets, loadAssetMounts } from "./asset-mounts.ts";
import { loadAssetStores } from "./asset-stores.ts";
import { StoreMedia } from "./store-media.ts";
import type { AssetMount } from "@jxsuite/schema/asset-paths";
import type { FormatEntry, FormatRegistry } from "@jxsuite/schema/format-registry";
import type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import { collectSiteComponents } from "./component-set.ts";
import { documentScripts, qualifiedDocument } from "./document-scripts.ts";
import {
  classImplementation,
  isScriptSpecifier,
  parseScriptSpecifier,
  scriptRefSide,
} from "@jxsuite/schema/document-scripts";
import { layoutChain, resolveLayout } from "./layout-resolver.ts";
import { lowerExternalCases, wrapCaseDocument } from "../switch-cases.ts";
import { dedupeServerEntries, documentServerEntries } from "./server-entries.ts";
import type { DedupedServerEntries, ServerEntryRecord } from "./server-entries.ts";
import { unrenderedHeadWarnings, mergeHead, renderHead } from "@jxsuite/site/head-merger";
import { pageDescription } from "@jxsuite/site/context";
import { readPageFacts } from "@jxsuite/site/layout";
import type { PagePagination } from "@jxsuite/site/pagination";
import { unregisteredHeadRelations } from "./link-relations.ts";
import { injectContext } from "./context-injection.ts";
import { joinChildren } from "../child-separator.ts";
import { compile, compileSiteServer } from "../compiler.ts";
import type { CompileOptions } from "../compiler.ts";
import { compileElement } from "../targets/compile-element.ts";
import type { CompileElementOptions } from "../targets/compile-element.ts";
import { serverRoutePrefix } from "../targets/compile-server.ts";
import type { SiteConnectorSpec, SiteMountSpec } from "../targets/compile-server.ts";
import {
  buildComponentCSS,
  componentStylesheetHref,
  shadowSheetText,
  buildInitialScope,
  collectSrcImports,
  buildInstanceScope,
  cloneValue,
  collectStyles,
  colorSchemePrePaintScript,
  createDroppedStyleReport,
  takeDroppedReactiveStyles,
  computeLiveTags,
  createSlotFill,
  keepSlotted,
  slotPlaceholder,
  keepsSlotBrackets,
  escapeStyleText,
  evaluateStaticTemplate,
  inheritProjectFormulas,
  isLiteralNode,
  scriptCode,
  isLiveComponent,
  markLiteral,
  isPureNamedFormula,
  isRuntimeOnlyStateKey,
  listSettled,
  isSingleExpression,
  liftPropsAttributes,
  observedAttributeProps,
  nextSlotId,
  orderComponentTags,
  renderedComponentTags,
  preRenderComponentHtml,
  refReadsRuntimeOnlyState,
  resolveRefValue,
  resolveStaticValue,
  pureSchemeOf,
  referencesStateKey,
  resolveHostAttributes,
  resolveHostStyle,
  refuseTemplateItems,
  buildListRows,
  tagNameToClassName,
  assertExpressionRules,
  RESERVED_KEYS,
} from "../shared.ts";
import type { ComponentPrerenderContext, SlottedChild, StaticChild } from "../shared.ts";
import { SLOT_ATTR, isDeclarationAtRule, isKeyframesAtRule } from "@jxsuite/runtime";
import { lowerSiteState, resolvePrototypes } from "./prototype-resolver.ts";
import type { BuildRequestCache } from "./build-time-request.ts";
import { classEntrySource, locateClass, readsBuildContext } from "./external-class.ts";
import { literalReplacement, SIZED_IMAGE_CSS, transformImageNodes } from "./image-transform.ts";
import { withAbsoluteImages, withSocialImage } from "./social-image.ts";
import { collectCspSources, emptyCspSources } from "./csp.ts";
import { resolveShadowMode } from "../shadow.ts";
import {
  buildServiceWorker,
  normalizeServiceWorker,
  registrationScript,
  tombstoneServiceWorker,
} from "./service-worker.ts";
import {
  htmlDeclaresNoindex,
  isNotFoundRoute,
  outputUrlPath,
  servedRoute,
  withAlternateLink,
} from "./static-host.ts";
import {
  buildManifest,
  buildSecurityTxt,
  manifestHeadEntries,
  writeWellKnown,
} from "./well-known.ts";
import {
  localeAlternates,
  localeOfRoute,
  localizedNotFoundRoutes,
  pageLanguage,
  resolveI18n,
  translationSets,
  undeclaredLocalePrefix,
  unprefixedRoutes,
  unpublishedRoutes,
} from "./i18n.ts";
import type { LocaleAlternate, PageLocaleContext } from "./i18n.ts";
import {
  importMapAssets,
  importMapAssetsInHtml,
  renderImportMap,
  resolveClientRuntime,
  writeClientRuntime,
  writeRuntimeSubpaths,
} from "./client-runtime.ts";
import { loadCache, saveCache, usedVariantPaths } from "./image-cache.ts";
import type { ImageConfig } from "./image-optimizer.ts";
import type { ImageMetaCache, StoreScope } from "./image-transform.ts";
import type {
  JsonObject,
  JsonValue,
  JxAttributeValue,
  JxDocument,
  JxElement,
  JxHeadEntry,
  JxDocumentValue,
  JxMappedArray,
  JxPrototypeDef,
  JxStateDefinition,
  JxStateObject,
  JxStyle,
  ProjectConfig,
} from "@jxsuite/schema/types";
import type { JxScope } from "@jxsuite/runtime/types";
import type { CacheManifest } from "./image-cache.js";
import { projectFilePath } from "@jxsuite/schema/project-file/node";

declare module "@jxsuite/schema/format-registry" {
  /**
   * The template hooks a site build adds to an export sidecar's `serialize` options
   * (specs/extensions.md §7). The format builds a document's scope with `buildScope` and hands that
   * scope back to `evaluateTemplate` unread, so both are typed by the compiler's static scope.
   */
  interface SerializeExportOptions {
    buildScope?: (state: Record<string, JxStateDefinition>) => JxScope;
    /** Evaluate one template string against that scope; `undefined` keeps it as written. */
    evaluateTemplate?: (value: string, scope: JxScope) => JxScope[string] | undefined;
  }
}

/**
 * The remedy both adapter errors give: a dynamic section and a server function are served by the
 * same worker, so a project that declares either needs one of the same four adapters.
 */
const ADAPTER_REMEDY =
  'set build.adapter to "cloudflare-workers", "cloudflare-pages", "node", or "bun".';

/**
 * The phases a build's time is divided into, in the order they run. Each is the wall-clock time
 * between two points in `buildSite`, so together they account for all of `total`:
 *
 * - `setup`: reading the project file, the extension registry, document scripts and server mounts.
 * - `content`: discovering pages, loading extension project sections (collections), asset mounts
 *   and expanding dynamic routes. This is extension code, not the compiler's own.
 * - `components`: compiling the site's components to modules and style sheets.
 * - `routes`: compiling every route, including optimizing the images each one uses.
 * - `bundles`: the image cache, the server worker, client bundles and extension-emitted assets.
 * - `outputs`: redirects, sitemap, copied assets, the manifest, the service worker and headers.
 */
export type BuildPhase = "setup" | "content" | "components" | "routes" | "bundles" | "outputs";

/** Milliseconds per phase, and for the whole build. Measured, never estimated. */
export type BuildTimings = Record<BuildPhase | "total", number>;

/** How often a large build says how far it has got; a smaller one says nothing. */
const PAGES_PER_PROGRESS_LINE = 100;

/**
 * Build an entire Jx site from a project directory.
 *
 * @param {string} projectRoot - Absolute path to the project root (contains project.json)
 * @param {object} [options]
 * @param {boolean} [options.clean] - Remove outDir before building
 * @param {boolean} [options.verbose] - Log progress
 * @param {boolean} [options.includeHeld] - Keep entries a content type's `hold` rules match, for a
 *   preview. Left off, a build leaves them out (site-architecture.md §7.6).
 * @param {boolean} [options.optimizeImages] - `false` builds as if the project said
 *   `images.optimize: false`, whatever it says: no variant is encoded and every `<img>` keeps its
 *   source. For a build nobody measures, such as a preview deploy (site-architecture.md §9.2.1).
 * @param {boolean} [options.localeRoots] - `false` builds an `i18n.routing: "origin"` project as
 *   one prefixed tree, read as `prefix-always`, rather than one site root per locale: how `jx dev`
 *   and a build preview show every locale from one origin (site-architecture.md §13.8).
 * @returns {Promise<{ routes: number; files: number; errors: string[]; timings: BuildTimings }>}
 */
export async function buildSite(
  projectRoot: string,
  options: {
    clean?: boolean;
    verbose?: boolean;
    includeHeld?: boolean;
    optimizeImages?: boolean;
    localeRoots?: boolean;
  } = {},
) {
  const {
    clean = true,
    includeHeld = false,
    localeRoots = true,
    optimizeImages = true,
    verbose = false,
  } = options;
  const errors: string[] = [];
  const log = verbose ? console.log.bind(console) : () => {};
  const timings: BuildTimings = {
    bundles: 0,
    components: 0,
    content: 0,
    outputs: 0,
    routes: 0,
    setup: 0,
    total: 0,
  };
  const started = performance.now();
  let lap = started;
  /** Close the phase that just ran: everything since the last one closed is its time. */
  const closePhase = (name: BuildPhase) => {
    const now = performance.now();
    timings[name] = now - lap;
    lap = now;
  };

  // ── 1. Load project configuration ──────────────────────────────────────────
  log("Loading project.json...");
  const { config: projectConfig } = loadProjectConfig(projectRoot);
  /* A reactive style declaration the built page lacks is warned once, after the routes, naming the
     files it was built into. Anything an earlier compile in this process left is not this build's. */
  takeDroppedReactiveStyles();
  const droppedStyles = createDroppedStyleReport(basename(projectFilePath(projectRoot)));
  const relativeSource = (path: string) => relative(projectRoot, path).replaceAll("\\", "/");
  if (!optimizeImages && projectConfig.images.optimize) {
    projectConfig.images = { ...projectConfig.images, optimize: false };
    console.log("Image optimization is off for this build: images are published as they are.");
  }

  // The legacy imports-based content model is gone (specs/extensions.md v2) — fail loudly with
  // The migration path instead of silently ignoring the section.
  if ("contentTypes" in projectConfig) {
    throw new Error(
      `project.json declares "contentTypes", which is no longer supported. ` +
        `Run \`bun scripts/migrate-project-extensions.ts <project>\` to migrate to ` +
        `"extensions" + "content", then \`jx schema\`.`,
    );
  }

  const outDir = resolve(projectRoot, projectConfig.build.outDir);
  const pagesDir = resolve(projectRoot, "pages");
  const publicDir = resolve(projectRoot, "public");
  const trailingSlash = projectConfig.build.trailingSlash ?? "always";
  /*
   * Browser bundles are minified unless the project opts out. Off, the six scripts jxsuite.com
   * loads weigh 155 kB of source a phone has to parse before it can paint; on, 65 kB. The opt-out
   * exists for two real cases: reading a deployed stack trace, and diffing `dist/` across bundler
   * backends, which agree on semantics but not on minified bytes.
   */
  const minify = projectConfig.build.minify !== false;

  // Client sidecar bundles: bundleable Function-def `$src` specifiers (and lowered-def `$bundle`
  // Hints) are rewritten to their /assets/ URL during compilation, registered here, and bundled
  // In step 6d (spec.md §12). Keyed by asset path so duplicate specifiers bundle once.
  /* A document's own script (spec.md §23.2) is bundled like a sidecar, but it is not a file: an
     entry with `script` is one, named by its qualified specifier and read from its document. */
  const sidecarBundles = new Map<string, { entryPath: string; specifier: string; script?: true }>();
  /*
   * Files a `$head` entry names by bare specifier — a package's stylesheet, most often. Copied
   * rather than bundled.
   *
   * These used to be rewritten to `/node_modules/<specifier>`, which resolves in dev, where the
   * server serves that path, and 404s in production, where nothing copies node_modules into dist.
   */
  const npmAssets = new Map<string, string>();
  /*
   * One entry per distinct SET of npm `$elements`, bundled self-contained. Keyed by the set rather
   * than by specifier so two pages registering the same components share one file, and so a package
   * that ships its own framework copy inlines it exactly once per page instead of once per
   * component. See `injectNpmElementScripts` for why sharing Jx's copy is not an option.
   */
  const elementBundles = new Map<string, string[]>();
  const registerElementBundle = (specifiers: string[]): string => {
    const sorted = specifiers.toSorted();
    /*
     * `node:crypto` rather than `Bun.hash`: the jx bin runs under Node, where the Bun global does
     * not exist, and this line is reached by any page registering npm `$elements`.
     */
    const key = createHash("sha1").update(sorted.join("\u0000")).digest("hex").slice(0, 12);
    const assetPath = `/assets/elements-${key}.js`;
    elementBundles.set(assetPath, sorted);
    return assetPath;
  };
  /*
   * Bundles and copies land in one URL directory, so one map arbitrates it. Two different files
   * that slug to the same name is a build error, not a silent last-writer-wins overwrite.
   */
  /*
   * The two modules the import map names. Resolved up front so every page's map is identical, and
   * written at the end only if some page actually emitted one.
   */
  const clientRuntime = resolveClientRuntime();
  const runtimeImports = clientRuntime.imports;
  /*
   * What step 6d bundles, scanned back out of each finished page rather than recorded wherever a
   * map is emitted. Several places emit one and only `injectComponentScripts` was recording, so a
   * page whose interactivity came from anything else shipped a map naming files no build wrote.
   */
  const runtimeAssetsUsed = new Set<string>();
  /*
   * Scanned from every finished page, so the hashes name the exact bytes shipped rather than what
   * some emission site believed it wrote.
   */
  const cspSources = emptyCspSources();

  /*
   * Locale routing (§13). Validated once: a malformed BCP 47 tag is a build error, because a
   * locale is a URL prefix, an `hreflang` value and an `<html lang>` at once — a typo does not
   * degrade, it produces a site claiming a language that does not exist.
   */
  const { errors: i18nErrors, i18n: declaredI18n } = resolveI18n(projectConfig);
  for (const error of i18nErrors) {
    errors.push(error);
    console.error(error);
  }
  /*
   * Under `origin` routing `url` is the default locale's origin (§13.8), and `resolveI18n` has
   * already refused a `url` that says otherwise — so filling an absent one in is the same fact, not
   * a guess, and every reader below (the sitemap gate, the base path, `$site.url` on a page-less
   * document) gets it without a branch.
   *
   * Only when the roots are built. With `localeRoots: false` every locale is served from one
   * origin, and the default's production origin is not it: filled in, it would name
   * `/es/about/` on the English domain in the canonical link and `hreflang` of every page `jx dev`
   * serves, a URL that exists nowhere, where the live preview and the canvas name none at all.
   */
  const homeOrigin = declaredI18n?.origins?.[declaredI18n.defaultLocale];
  if (localeRoots && homeOrigin !== undefined && projectConfig.url === "") {
    projectConfig.url = homeOrigin;
  }
  /* With `localeRoots: false` the mode is read as the one-origin tree it already is underneath, so
     nothing below publishes onto an origin and `jx dev` serves every locale from its own. */
  const i18n = localeRoots ? declaredI18n : singleOriginI18n(declaredI18n);
  for (const warning of clientRuntime.warnings) {
    console.warn(warning);
  }

  const assetClaims = new Map<string, { entryPath: string; specifier: string }>();
  const claimAsset = (assetPath: string, entryPath: string, specifier: string) => {
    const existing = assetClaims.get(assetPath);
    if (existing !== undefined && existing.entryPath !== entryPath) {
      throw new Error(
        `"${specifier}" and "${existing.specifier}" both map to ${assetPath} — rename one`,
      );
    }
    assetClaims.set(assetPath, { entryPath, specifier });
  };
  /*
   * A document's client module: one bundle per document, keyed on the document's project-relative
   * path, so two documents each exporting `bump` are two files (spec.md §23.2). Whether the
   * document carries a client script at all is found when the bundle is made, which reports it.
   */
  const scriptErrors = new Set<string>();
  /** A layout's entry is rewritten once per page it wraps, and its mistake is one mistake. */
  const scriptError = (message: string) => {
    if (!scriptErrors.has(message)) {
      scriptErrors.add(message);
      errors.push(message);
      console.error(message);
    }
  };
  const rewriteScriptSrc = (specifier: string): string => {
    const parsed = parseScriptSpecifier(specifier);
    if (parsed === null) {
      scriptError(`$src "${specifier}" is not a document script specifier`);
      return specifier;
    }
    if (parsed.side === "server") {
      scriptError(
        `${parsed.path}: a client function names "#server". A server module is called by a ` +
          `timing: "server" entry and never imported by a page`,
      );
      return specifier;
    }
    try {
      const assetPath = sidecarAssetPath(`./${parsed.path}`);
      claimAsset(assetPath, specifier, specifier);
      sidecarBundles.set(assetPath, { entryPath: specifier, script: true, specifier });
      return assetPath;
    } catch (error) {
      scriptError(`Script of ${parsed.path}: ${errorMessage(error)}`);
      return specifier;
    }
  };
  const rewriteSidecarSrc = (specifier: string, docDir: string | null): string => {
    if (isScriptSpecifier(specifier)) {
      return rewriteScriptSrc(specifier);
    }
    if (scriptRefSide(specifier) !== null) {
      /* Every document the build reads is qualified as it is read, so this is an entry written
         somewhere that has no document of its own to name: `project.json`'s `state`. */
      scriptError(
        `$src "${specifier}" names its own document's script, but it is not in a document: ` +
          `project.json has no module script. Move the entry into the page, layout or component ` +
          `that carries the script`,
      );
      return specifier;
    }
    if (!isBundleableSrc(specifier)) {
      return specifier;
    }
    try {
      const entryPath = resolveSidecarEntry(specifier, docDir ?? projectRoot, projectRoot);
      // A declared-but-absent relative sidecar keeps its verbatim import (the historical
      // Behavior) with a warning — the doc may only ever run interpreted. Unresolvable npm
      // Specifiers stay hard errors: a missing dependency should fail the build.
      if (!isNpmSpecifier(specifier) && !existsSync(entryPath)) {
        console.warn(`Sidecar "${specifier}" not found at ${entryPath} — emitting unbundled`);
        return specifier;
      }
      // Relative specifiers key on their project-relative resolved path so `./x.js` declared in
      // Two directories cannot collide on one slug; npm specifiers are location-independent.
      const assetKey = isNpmSpecifier(specifier)
        ? specifier
        : `./${relative(projectRoot, entryPath)}`;
      const assetPath = sidecarAssetPath(assetKey);
      claimAsset(assetPath, entryPath, specifier);
      sidecarBundles.set(assetPath, { entryPath, specifier });
      return assetPath;
    } catch (error) {
      errors.push(`Sidecar "${specifier}": ${errorMessage(error)}`);
      return specifier;
    }
  };

  const rewriteNpmAsset = (specifier: string): string => {
    const assetPath = npmAssetPath(specifier);
    try {
      const entryPath = resolveSidecarEntry(`npm:${specifier}`, projectRoot, projectRoot);
      claimAsset(assetPath, entryPath, specifier);
      npmAssets.set(assetPath, entryPath);
      return assetPath;
    } catch (error) {
      // A missing dependency is a hard error, like an unresolvable sidecar: the alternative is a
      // Page that looks fine in dev and loses its stylesheet on deploy.
      errors.push(`$head specifier "${specifier}": ${errorMessage(error)}`);
      return specifier;
    }
  };

  // ── 1b. Build the extension registry from project.json#/extensions ─────
  const registry = await buildProjectExtensionRegistry(projectRoot, projectConfig);
  /*
   * Class modules: each `timing: "client"` external class a page or component names is delivered
   * as an entry module that default-exports the class, keyed by its `/assets/class-<Name>.js` URL
   * and bundled in ONE call after every document has compiled (compiler.md §12). One call, because
   * two classes that import the same module have to meet the same instance of it in the browser.
   */
  const classEntries = new Map<string, string>();
  const deliverClass = (
    def: JxPrototypeDef,
    docDir: string | null,
    imports: Record<string, string>,
  ): string => {
    const located = locateClass(def, { docDir, imports, projectRoot, registry });
    if (located === undefined) {
      throw new Error(
        `external class "${def.$prototype}" names no class: give it a $src or an imports ` +
          `entry, or enable the extension that provides "${def.$prototype}"`,
      );
    }
    if (readsBuildContext(located.classDef)) {
      throw new Error(
        `external class "${def.$prototype}" reads the build's context (#/$context/) and cannot ` +
          `run in a browser: use "timing": "compiler"`,
      );
    }
    const source = classEntrySource(located);
    const assetPath = sidecarAssetPath(`class:${located.exportName}`);
    claimAsset(assetPath, located.classJsonPath, def.$prototype);
    classEntries.set(assetPath, source);
    return assetPath;
  };
  const formatRegistry = registry.formats;
  // Every document's own modules (spec.md §23.2), read with the formats this project registered.
  const scripts = documentScripts(projectRoot, (path) => readPageDocument(path, formatRegistry));
  if (formatRegistry.entries.length > 0) {
    log(
      `  Registered ${formatRegistry.entries.length} format(s): ${formatRegistry.entries
        .map((e) => e.name)
        .join(", ")}`,
    );
  }

  // ── 1c. Active extension server mounts (specs/extensions.md §11) ────────
  // A mount is active when its class owns no project section, or the project declares a
  // Non-empty value for its section key. Sites with active mounts always get a worker; a
  // Static site cannot serve dynamic sections, so that combination is a build error.
  // (specs/extensions.md §8.4 defines empty.)
  /* A mount listing `stateClasses` is active when an entry of one exists (specs/extensions.md
     §11.2), so every document is read for them first. */
  const candidateMounts = registry.serverMounts();
  const stateEntries = await collectStateClassEntries(
    projectRoot,
    projectConfig,
    basename(projectFilePath(projectRoot)),
    stateClassNames(candidateMounts),
    (path) => readPageDocument(path, formatRegistry),
  );
  const activeMounts = candidateMounts.filter((entry) =>
    mountActive(entry, projectConfig, stateEntries),
  );
  if (activeMounts.length > 0 && !projectConfig.build.adapter) {
    const sections = activeMounts
      .map((entry) => (entry.project ? `"${entry.project.key}"` : `"${entry.server!.basePath}"`))
      .join(", ");
    throw new Error(
      `project.json declares dynamic section(s) ${sections} served by extension mounts, but ` +
        `build.adapter is "static". Dynamic tables need a server-capable adapter — ${ADAPTER_REMEDY}`,
    );
  }

  // The worker's imports, resolved here rather than at step 6c so a mount or connector with no
  // Import specifier (specs/extensions.md §11, §12) fails before dist/ is cleaned. Mount options
  // Inline the project's section manifest, never a secret value (§13).
  const workerImports = buildMountSpecs(activeMounts, registry, projectConfig, stateEntries);

  closePhase("setup");

  // ── 2. Clean output directory ───────────────────────────────────────────
  if (clean && existsSync(outDir)) {
    rmSync(outDir, { force: true, recursive: true });
  }
  mkdirSync(outDir, { recursive: true });

  // ── 3. Discover routes ──────────────────────────────────────────────────
  if (!existsSync(pagesDir)) {
    throw new Error(`pages/ directory not found in ${projectRoot}`);
  }

  log("Discovering pages...");
  const staticRoutes = await discoverPages(pagesDir, formatRegistry);
  log(`  Found ${staticRoutes.length} page(s)`);

  /* A page file whose name would derive a pattern outside the forms routes use is an error naming
     the file (site-architecture.md §4.2). The route stays in the table so the rest builds. */
  for (const route of staticRoutes) {
    const problem = routePatternProblem(route.relativePath);
    if (problem) {
      const message = `pages/${pageRelativePath(route.relativePath)}: ${problem}. Rename the file.`;
      errors.push(message);
      console.error(message);
    }
  }

  // ── 3a. External stores (storage.md §5) ─────────────────────────────────
  // Declared here and contacted by the first content type or document that names
  // One of their files.
  const { errors: storeErrors, stores } = await loadAssetStores(
    registry,
    projectConfig,
    projectRoot,
  );
  errors.push(...storeErrors);
  for (const message of storeErrors) {
    console.error(message);
  }

  // ── 3b. Load extension-contributed project sections ────────────────────
  log("Loading project sections...");
  const sections = await loadProjectSections(projectRoot, projectConfig, registry, {
    includeHeld,
    stores: { errors: storeErrors, stores },
  });
  const sectionKeys = Object.keys(sections);
  if (sectionKeys.length > 0) {
    log(`  Loaded ${sectionKeys.length} section(s): ${sectionKeys.join(", ")}`);
  }

  // ── 3c. Extension asset mounts (extensions.md §8.5) ─────────────────────
  // Directories published at a site URL — typically an external content source's co-located
  // Images. They resolve for image optimization below, and the files pages actually reference
  // Are copied into dist in step 7c.
  const { errors: mountErrors, mounts: assetMounts } = await loadAssetMounts(
    registry,
    projectConfig,
    projectRoot,
  );
  errors.push(...mountErrors);
  for (const message of mountErrors) {
    console.error(message);
  }
  if (assetMounts.length > 0) {
    log(
      `  Mounted ${assetMounts.length} asset dir(s): ${assetMounts.map((m) => m.urlPrefix).join(", ")}`,
    );
  }
  const assetRefs = new Set<string>();

  // ── 4. Expand dynamic routes ────────────────────────────────────────────
  const extensionHead = await collectExtensionHead(registry, projectConfig, projectRoot);
  // One build's `timing: "compiler"` `Request` fetches, shared by every page and component it serves.
  // Declared before the expansion, which resolves a paged list's request from the same cache.
  const requestCache: BuildRequestCache = new Map();

  const { collisions, routes: expandedRoutes } = resolveRouteCollisions(
    await expandDynamicRoutes(staticRoutes, projectRoot, sections, registry, projectConfig, i18n, {
      env: projectEnv(projectRoot),
      errors,
      requestCache,
    }),
  );
  for (const collision of collisions) {
    if (collision.kind === "tie") {
      errors.push(collision.message);
      console.error(collision.message);
    } else {
      console.warn(collision.message);
    }
  }
  /*
   * Every route carries the locale it serves, resolved once here rather than re-derived by each
   * reader. It is what scopes a `ContentEntry` lookup on a localized collection: two translations
   * of one entry share an id (§13.3), so a page that asked for `hello` without saying in which
   * language got whichever translation was loaded first — the English copy under a French route,
   * silently, on a page whose `<html lang>` said otherwise.
   *
   * Stamped onto each route object in place, so every holder of a route (the extension `emit`
   * capability receives this table) sees the same `locale` member.
   */
  const routes = localizedNotFoundRoutes(expandedRoutes, i18n).map((route) =>
    Object.assign(route, { locale: localeOfRoute(route.urlPattern, i18n) }),
  );
  log(`  ${routes.length} route(s) after expansion`);

  let fileCount = 0;

  closePhase("content");

  /* The image pipeline's state, opened before the components compile: a component's images are
     decided on its definition (step 5), so its module and its prerender agree. */
  const cfImages = projectConfig.images.optimize && projectConfig.images.service === "cloudflare";
  const imageCache = projectConfig.images.optimize && !cfImages ? loadCache(projectRoot) : null;
  const imageMetaCache: ImageMetaCache | null = cfImages ? new Map() : null;
  if (imageCache && projectConfig.images.formats?.includes("webp")) {
    console.warn(
      `images.formats lists "webp", which this compiler writes losslessly: its files are several ` +
        `times the size of AVIF or JPEG. Keep it only for pixel-exact output; ["avif", "jpeg"] ` +
        `is the default.`,
    );
  }
  if (cfImages) {
    console.log(
      `images.service is "cloudflare" — srcsets use /cdn-cgi/image transform URLs. ` +
        `Ensure Image Transformations are enabled for your zone (Cloudflare dashboard → ` +
        `Images → Transformations); these URLs do not work on *.pages.dev / *.workers.dev previews.`,
    );
  }

  /* Null in a project that declares no store, whose `/storage/` URLs are its own. */
  const storeMedia =
    stores.length > 0
      ? new StoreMedia(stores, {
          cache: imageCache,
          complete: storeErrors.length === 0,
          projectRoot,
        })
      : null;
  if (storeMedia) {
    for (const message of storeMedia.conflicts(routes.map((route) => route.urlPattern))) {
      errors.push(message);
      console.error(message);
    }
    for (const origin of storeMedia.origins()) {
      cspSources.imgOrigins.add(origin);
      cspSources.mediaOrigins.add(origin);
    }
  }
  const storeScope = (path: string) =>
    storeMedia && { document: relativeSource(path), media: storeMedia };

  // ── 5. Compile site components ──────────────────────────────────────────
  const compiledComponentTags: string[] = [];
  const componentCSS = new Map<string, string>(); // TagName → CSS text
  const componentDefs = new Map<string, JxElement>(); // TagName → parsed component definition
  // TagName → the absolute path its definition was read from, for what is relative to that file.
  const componentPathByTag = new Map<string, string>();
  const writtenModules: {
    content: string;
    name: string;
    parent: string;
    parentKind: string;
    tag: string;
  }[] = [];
  /* What this build compiles: every file directly in `components/`, plus every component a page,
     a layout or project.json names by `$ref`, wherever it lives (site-architecture.md §10.3). */
  const {
    components: siteComponents,
    errors: componentErrors,
    cases: siteCases,
    caseReach,
  } = await collectSiteComponents({
    formatRegistry,
    pageSources: routes.map((route) => route.sourcePath),
    projectConfig,
    projectRoot,
  });
  for (const message of componentErrors) {
    errors.push(message);
    console.error(message);
  }
  /* Each external `$switch` case the build accepted is a compiled element under its generated tag
     (spec.md §14.1). Every document is lowered against the file that declares it, so a case
     reference becomes an instance of that element before any merge or compile. */
  const casePathToTag = new Map(siteCases.map((c) => [c.path, c.tagName]));
  const lowerCases = (doc: JxDocument, filePath: string): JxDocument =>
    lowerExternalCases(doc, dirname(filePath), (path) => casePathToTag.get(path));
  const caseTags = new Set(casePathToTag.values());
  const elementCaseModules = new Map([...caseTags].map((tag) => [tag, `./${tag}.js`]));
  if (siteComponents.length > 0 || siteCases.length > 0) {
    log("Compiling components...");
    const componentOutDir = resolve(outDir, "components");
    mkdirSync(componentOutDir, { recursive: true });

    // Emitted modules are named after the component's `tagName` — the name the page's loader
    // `<script>` and the CSS sidecar both use, wherever the source file lives. So a component's
    // `$elements` imports are renamed to match, which needs every component's tag up front.
    const componentTagByPath = new Map(
      [...siteComponents, ...siteCases].map((c) => [c.path, c.tagName]),
    );
    // The components whose stylesheet this build writes, and so the only ones a module may link.
    const localTags = new Set(componentTagByPath.values());
    // Each component's own rules, and which of them render into a shadow root (spec.md §16.6).
    const ownSheets = new Map<string, string>();
    const shadowTags = new Set<string>();

    /*
     * A component is a JavaScript module the page loads, and the page rewrite (`rewriteHtmlBase`) never
     * reads it: the `/assets/` URLs the compiler writes into it for a `$src` function (a static import,
     * or the dynamic one a `$lazy` function becomes) are re-rooted here, or they name files a site
     * served from a path does not have.
     */
    const componentBase = siteBasePath(projectConfig.url);
    // A component's server-function call is written into its module, which no later pass rewrites,
    // So it is given the deployment base now (site-architecture.md §14.7).
    const serverBaseUrl = serverRoutePrefix(componentBase);

    /*
     * A component's build-time external classes (compiler.md §3), resolved once per component file
     * and written as its initial state, so the module compiled from the file and the definition
     * every page prerenders from start from the same value. The file is read more than once (as a
     * site component, as the module's source, as another component's `$elements` dependency), so
     * the entries the first read resolved are kept and assigned onto each later one.
     */
    const componentResolutions = new Map<string, Promise<Record<string, JxStateDefinition>>>();
    const prepareComponent = async (
      componentDoc: JxDocument | JxElement,
      filePath: string | null,
    ): Promise<void> => {
      /*
       * A component's images are decided on its definition, before the module is compiled from it
       * and before any page prerenders it (site-architecture.md §9.2.7). Decided on the page alone,
       * as it was, they reached only the prerendered markup: the module then replaced an `<img>`
       * carrying `loading="lazy"` and a candidate list with one that had neither.
       */
      await transformImageNodes(
        componentDoc,
        /* SAFETY: `loadProjectConfig` spreads its `images` defaults under the author's block, so
           every member the optimizer's config requires is present. */
        projectConfig.images as ImageConfig,
        projectRoot,
        imageCache,
        imageMetaCache ?? undefined,
        assetMounts,
        storeScope(filePath ?? projectRoot),
      );
      await storeMedia?.publishDocument(componentDoc, relativeSource(filePath ?? projectRoot));
      // Every document this build compiles is a file, so the empty key is never shared in practice.
      const key = filePath ?? "";
      const resolved = componentResolutions.get(key);
      if (resolved === undefined) {
        const resolving = resolvePrototypes(
          componentDoc,
          filePath === null ? {} : { sourcePath: filePath },
          projectRoot,
          {
            asInitialValues: true,
            config: projectConfig,
            registerBundle: (specifier: string) => {
              rewriteSidecarSrc(specifier, null);
            },
            registry,
            requestCache,
            sections,
          },
        );
        componentResolutions.set(key, resolving);
        await resolving;
        return;
      }
      const entries = await resolved;
      if (componentDoc.state) {
        Object.assign(componentDoc.state, entries);
      }
    };

    const toCompile: { doc: JxDocument; path: string; caseTag?: string }[] = [
      ...siteComponents.map((c) => ({ doc: c.doc, path: c.path })),
      ...siteCases.map((c) => ({ caseTag: c.tagName, doc: c.doc, path: c.path })),
    ];
    for (const { doc: written, path: componentPath, caseTag } of toCompile) {
      /* The definition every page prerenders from, with the project formulas it reads (spec.md
         §13.4). The module is compiled from the file, and is given the same project state. A case
         is its generated host holding the document's root, as `compileElement` wraps it. */
      const lowered = lowerCases(written, componentPath);
      const doc = inheritProjectFormulas(
        caseTag === undefined ? lowered : wrapCaseDocument(lowered, caseTag),
        projectConfig.state,
      );
      try {
        await prepareComponent(doc, componentPath);
        const elementOptions: CompileElementOptions = {
          caseModules: elementCaseModules,
          formats: formatRegistry,
          /* The module's own copy of the definition is re-rooted after its images are decided, so
             what the module draws is what the page rewrite makes of the prerender. The copy every
             page prerenders from stays as written: its markup goes through that rewrite. */
          prepareDocument: async (moduleDoc, filePath) => {
            await prepareComponent(moduleDoc, filePath);
            rebaseDocument(moduleDoc, componentBase);
          },
          resolveClass: (def, docDir, imports) =>
            withBase(componentBase, deliverClass(def, docDir, imports)),
          resolveElementPath: (refPath: string, currentDir: string | null) => {
            const depPath = currentDir ? resolve(currentDir, refPath) : resolve(refPath);
            const depTag = componentTagByPath.get(depPath);
            return depTag ? `./${depTag}.js` : refPath.replace(/\.(?:json|jxn)$/i, ".js");
          },
          projectRoot,
          projectState: projectConfig.state,
          rewriteSrc: (specifier: string, docDir: string | null) =>
            withBase(componentBase, rewriteSidecarSrc(specifier, docDir)),
          serverBaseUrl,
          transformDocument: lowerCases,
          /* A root the module attaches itself links the sheet its prerender would have. Only for
             a component whose sheet is written below; a `$elements` dependency compiled from
             elsewhere has none. */
          stylesheetHref: (tag) =>
            localTags.has(tag) ? withBase(componentBase, componentStylesheetHref(tag)) : null,
        };
        if (projectConfig.$media) {
          elementOptions.$media = projectConfig.$media;
        }
        /* The project default decides the module's mode as it decides the prerender's: without
           it a page shipped a declarative root and a module that cleared the light DOM and
           rendered into the host beside it. */
        elementOptions.defaults = projectConfig.defaults;
        if (caseTag !== undefined) {
          elementOptions.caseTag = caseTag;
        }
        const result = await compileElement(componentPath, elementOptions);
        for (const f of result.files) {
          // Name the output after the tag. `injectComponentScripts` emits
          // `<script src="/components/<tag>.js">` and the CSS sidecar is written as `<tag>.css`, so
          // A source basename here left the loader pointing at a file that was never written.
          // Basename is the fallback, and handles both / and \ — a forward-slash-only split left
          // The full drive path on Windows, so resolve() then wrote the sidecar back into the
          // Source tree instead of dist.
          const outName = f.tagName ? `${f.tagName}.js` : basename(f.path);
          /*
           * Written and recorded ONCE per tag, in first-seen order. `compileElement` returns a
           * component's `$elements` dependencies as extra files, so a dependency two parents name
           * arrives here once per parent and once more for its own compile — and
           * `injectComponentScripts` inlines a tag's stylesheet and loads its module once per
           * record: three copies of `lcb-icon { display: inline-block }` in one head on a
           * card → button → icon page (#330). The FIRST position is the one kept, because
           * equal-specificity component rules cascade by source order and a later duplicate must
           * not move a sheet that already landed. The write is skipped with the record: every
           * arrival is the same file compiled with the same options (a fresh `visited` set each
           * call), so the bytes are identical and a second write only inflates `fileCount`, which
           * reports files produced rather than writes attempted.
           */
          if (!compiledComponentTags.includes(f.tagName)) {
            storeMedia?.mention(f.content);
            writeFileSync(resolve(componentOutDir, outName), f.content, "utf8");
            compiledComponentTags.push(f.tagName);
            fileCount += 1;
            writtenModules.push({
              content: f.content,
              name: outName,
              parent: componentPath,
              parentKind: caseTag === undefined ? "component" : "case",
              tag: f.tagName,
            });
          }
        }

        // Pre-render component HTML scaffold and CSS sidecar
        if (doc.tagName) {
          componentDefs.set(doc.tagName, doc);
          componentPathByTag.set(doc.tagName, componentPath);
          const componentShadow = resolveShadowMode(doc, projectConfig.defaults);
          const authoredCss = buildComponentCSS(
            doc.tagName,
            doc.style,
            doc,
            projectConfig.$media ?? {},
            componentShadow,
          );
          const css =
            (await storeMedia?.publishCss(authoredCss, relativeSource(componentPath))) ??
            authoredCss;
          ownSheets.set(doc.tagName, css);
          if (componentShadow === null) {
            // Inlined into every page that uses it, and written for anything that links it.
            componentCSS.set(doc.tagName, css);
            collectAssetRefs(css, assetMounts, assetRefs);
            writeFileSync(
              resolve(componentOutDir, `${doc.tagName}.css`),
              rewriteCssUrls(css, componentBase),
              "utf8",
            );
            fileCount += 1;
          } else {
            /* Linked from inside its own root, so it is kept OUT of the page-level map: a
               `:host` rule in the document head matches nothing. Written after the loop, once
               every light component it renders has a sheet to carry in. */
            shadowTags.add(doc.tagName);
          }
        }
      } catch (error) {
        const message = errorMessage(error);
        const file = relative(projectRoot, componentPath).replaceAll("\\", "/");
        const kind = caseTag === undefined ? "component" : "case";
        errors.push(`Error compiling ${kind} ${file}: ${message}`);
        console.error(`Error compiling ${kind} ${file}: ${message}`);
      } finally {
        droppedStyles.note(relativeSource(componentPath));
      }
    }
    /* Checked once every component has compiled: a `$elements` dependency is first written by its
       parent, and the error should name the dependency's own file. */
    for (const module of writtenModules) {
      const own = componentPathByTag.get(module.tag);
      const source = relative(projectRoot, own ?? module.parent).replaceAll("\\", "/");
      const kind = own === undefined ? module.parentKind : "component";
      await checkScript(`${kind} ${source}`, module.name, module.content, errors);
    }
    /* A shadow component's file carries its own rules and those of every light component it can
       render, because the page's sheet cannot reach into the root (spec.md §16.6). The file is
       fetched as written, so its `url()` references are re-rooted here. */
    for (const tag of shadowTags) {
      const css = shadowSheetText(tag, componentDefs, ownSheets, shadowTags);
      collectAssetRefs(css, assetMounts, assetRefs);
      writeFileSync(
        resolve(componentOutDir, `${tag}.css`),
        rewriteCssUrls(css, componentBase),
        "utf8",
      );
      fileCount += 1;
    }
    log(
      `  Compiled ${compiledComponentTags.length} component(s): ${compiledComponentTags.join(", ")}`,
    );
  }

  // ── 5a. Custom Elements Manifest (spec.md §16.8) ────────────────────────
  /*
   * One manifest for every definition this build compiled, written beside the modules it
   * describes. Module paths are relative to the project root, which is the package root a
   * manifest's paths are read against, so a project that publishes its `dist/` names this file in
   * its own `package.json` and nothing else has to be rewritten. A build that compiled no
   * component writes none.
   */
  /* The generated host of an external `$switch` case is the build's, not the project's own element
     (spec.md §14.1), so the manifest leaves it out. */
  const manifestDefs = [...componentDefs].filter(([tag]) => !caseTags.has(tag));
  if (manifestDefs.length > 0) {
    const definitions = manifestDefs.map(([tag, doc]): CemDefinition => ({
      className: tagNameToClassName(tag),
      doc,
      modulePath: relative(projectRoot, resolve(outDir, "components", `${tag}.js`))
        .split(sep)
        .join("/"),
      shadow: resolveShadowMode(doc, projectConfig.defaults) !== null,
      tagName: tag,
    }));
    const { manifest, warnings } = cemManifest(definitions);
    for (const warning of warnings) {
      console.warn(warning);
    }
    writeFileSync(resolve(outDir, "custom-elements.json"), cemManifestText(manifest), "utf8");
    fileCount += 1;
    log(`  Wrote custom-elements.json (${definitions.length} element(s))`);
  }

  // A page writes its module scripts so each tag follows every tag it renders.
  const scriptOrder = orderComponentTags(compiledComponentTags, componentDefs);

  // ── 5b. Collect server entries ──────────────────────────────────────────
  /*
   * Every `timing: "server"` entry the site declares, before deduplication: each compiled
   * component's here, then `project.json`'s `state`, which every page that does not shadow a key
   * inherits (site-architecture.md §3.2), then each route's page and the layouts it is wrapped in,
   * pushed as the route compiles. Each document is read as written, so a relative `$src` resolves
   * against the file that declares it (`server-entries.ts`). Collected whatever the adapter; step
   * 6c deduplicates and serves them when there is one.
   */
  const siteServerEntries: ServerEntryRecord[] = [];
  for (const [tag, doc] of componentDefs) {
    siteServerEntries.push(
      ...documentServerEntries(doc, componentPathByTag.get(tag)!, projectRoot),
    );
  }
  if (projectConfig.state) {
    const projectEntries = documentServerEntries(
      /* SAFETY: `ProjectConfig.state` is a plain record of state entries, and the collector reads
         only a document's `state`, so a document carrying that one member is all it needs. */
      { state: projectConfig.state } as JxElement,
      projectFilePath(projectRoot),
      projectRoot,
    );
    for (const entry of projectEntries) {
      // `project.json` carries no module script, so a `#server` written there names nothing.
      if (scriptRefSide(entry.src) === null) {
        siteServerEntries.push(entry);
      } else {
        scriptError(
          `Server function "${entry.exportName}" in ${entry.declaredIn} names "${entry.src}", ` +
            `its own document's script, but project.json has no module script. Move the entry into ` +
            `the page, layout or component that carries the script`,
        );
      }
    }
  }

  closePhase("components");

  // ── 6. Compile each route ───────────────────────────────────────────────

  // Sitemap is generated from the route table when a production `url` is configured
  // (absolute <loc> URLs require it) and not explicitly disabled via build.sitemap: false.
  const siteUrl = projectConfig.url;
  /*
   * The path the site is deployed under, read back off `url` (RFC 3986 §5 — see `base-path.ts`).
   * `""` for a site at an origin root, which is every deployment Jx documents, so every use below
   * is a no-op there rather than a branch.
   */
  const basePath = siteBasePath(siteUrl);
  const sitemapEnabled = Boolean(siteUrl) && projectConfig.build.sitemap !== false;
  const sitemapEntries: SitemapEntry[] = [];

  // Warned once per distinct prefix rather than once per route: one mistyped directory is one
  // Mistake, however many pages live under it.
  /*
   * Translation sets, computed from the whole route table before the first page is compiled: a
   * page's alternates include its siblings, which do not exist until every route is known.
   * Dynamic patterns are excluded — an unexpanded `:slug` is not a URL.
   */
  const concreteRoutes = routes.filter(
    (r) => !r.urlPattern.includes(":") && !r.urlPattern.includes("*"),
  );
  /*
   * A localized slug shares nothing with the page it translates — `/fr-ca/a-propos/` and `/about/`
   * reduce to different keys — so the document says so itself, and the whole annotation follows
   * from the one key. Read only when the project has locales to group across.
   */
  const declaredKeys =
    i18n === null
      ? new Map<string, string>()
      : await readTranslationKeys(concreteRoutes, formatRegistry);
  const keyedRoutes = concreteRoutes.map((r) => ({
    translationKey: declaredKeys.get(r.urlPattern),
    urlPattern: r.urlPattern,
  }));
  const alternateMap = localeAlternates(keyedRoutes, i18n, siteUrl, trailingSlash);
  /*
   * The same sets, site-absolute, for `$page.alternates`. Computed from the whole table for the
   * same reason the alternates are — and separately from them because a switcher must work in a
   * project that has not configured `url` yet, which is every project in development.
   */
  const { conflicts, sets: translationMap } = translationSets(keyedRoutes, i18n);

  /*
   * Two routes claiming to be the same page in the same language. A set is single-valued, so one
   * of them is dropped either way; what differs is whether the author asserted it.
   *
   * A **declared** collision fails the build: `$translationKey` is a promise written down twice,
   * and silently advertising one of the two URLs as *the* page in that language is a wrong answer
   * nobody can see. A derived one warns — parallel paths that happen to collide may be a deliberate
   * alias, and failing a build over pages that work would be the compiler overruling a decision it
   * cannot see the reason for.
   */
  for (const conflict of conflicts) {
    const [kept, dropped] = conflict.urlPatterns;
    const fix = conflict.declared
      ? "Give one of them a different $translationKey."
      : "Move one out of the locale tree, or give it its own $translationKey.";
    const message =
      `${dropped} and ${kept} are both the "${conflict.locale}" version of ` +
      `"${conflict.key}". A translation set names one URL per language, so ${dropped} is ` +
      `dropped from it — it carries no alternates and no switcher. ${fix}`;
    if (conflict.declared) {
      errors.push(message);
      console.error(message);
    } else {
      console.warn(message);
    }
  }

  /*
   * `prefix-always` says every URL names its language, and until now nothing checked it: a page
   * outside the locale tree built, served, and claimed the default locale, so a site that promised
   * no unprefixed URLs shipped them silently. Reported once with the whole list, not once per
   * page — an author who moved a directory wants to see the extent of it.
   */
  const unprefixed = unprefixedRoutes(routes, i18n);
  if (unprefixed.length > 0) {
    console.warn(
      `i18n.routing is "prefix-always", but ${unprefixed.length} route(s) sit outside the locale ` +
        `tree and are served as "${i18n?.defaultLocale}": ${unprefixed.slice(0, 10).join(", ")}` +
        `${unprefixed.length > 10 ? `, and ${unprefixed.length - 10} more` : ""}. ` +
        `Move them under a locale directory, or use "prefix-except-default".`,
    );
  }

  /*
   * Under `origin` routing a page outside every locale tree is published on no origin, so it is an
   * error rather than `prefix-always`'s warning: there is no site root for it to land in. Named
   * once, with the whole list, for the same reason.
   */
  const unpublished = unpublishedRoutes(routes, i18n);
  if (unpublished.length > 0) {
    const message =
      `i18n.routing is "origin", but ${unpublished.length} route(s) sit outside the locale tree ` +
      `and have no origin to be published on: ${unpublished.slice(0, 10).join(", ")}` +
      `${unpublished.length > 10 ? `, and ${unpublished.length - 10} more` : ""}. ` +
      `Move them under pages/<locale>/.`;
    errors.push(message);
    console.error(message);
  }

  /*
   * `prefix-always` with no adapter, and no page at `/`. The mode leaves the root for negotiation
   * to answer (§13.6), negotiation needs a request, and a static deployment never sees one — so the
   * site's front door is a 404 and nothing else in the build says so. `unprefixedRoutes` above
   * deliberately never reports `/`, because under an adapter it is handled: `negotiatesRoot` is
   * true for every `prefix-always` site, so any adapter's worker answers the root, and `!adapter`
   * is exactly the unhandled shape.
   *
   * A warning rather than a generated redirect: which URL the root should send a visitor to is a
   * deployment decision, and inventing one would be the compiler overruling a choice it cannot see.
   */
  /* Read off the DECLARED mode: an `origin`-routed site built as one tree for `jx dev` is read as
     `prefix-always`, but each of its origins has a `/` of its own and the warning would be false. */
  if (
    i18n !== null &&
    declaredI18n?.routing === "prefix-always" &&
    !projectConfig.build.adapter &&
    !routes.some((r) => r.urlPattern === "/")
  ) {
    console.warn(
      `i18n.routing is "prefix-always" and no page claims "/", so the site root is a 404. ` +
        `Locale negotiation answers "/" only when build.adapter is set — a static deployment has ` +
        `no runtime to read Accept-Language. Add a redirect from "/" to "/${i18n.defaultLocale.toLowerCase()}/", ` +
        `set build.adapter, or use "prefix-except-default".`,
    );
  }

  const warnedLocalePrefixes = new Set<string>();
  /*
   * A mistyped `rel` is silent: the tag is still valid HTML, still renders, and simply does
   * nothing — the stylesheet never loads, the canonical never consolidates. Warned once per
   * distinct value across the whole build, because the one that matters lives in the layout and is
   * therefore on every page.
   */
  const warnedRelations = new Set<string>();
  /* Each case module's specifier from this route's own module, which is written beside its HTML:
     relative, so a base-path deployment resolves it as it resolves the module itself. Measured
     from the site root the page ships in, which under `origin` routing is its locale's, where the
     split puts a copy of `components/` (§13.8). */
  const pageCaseModules = (outPath: string, siteRoot: string): Map<string, string> => {
    const pageDir = dirname(outPath);
    return new Map(
      [...caseTags].map((tag) => {
        const target = relative(pageDir, resolve(siteRoot, "components", `${tag}.js`));
        const specifier = target.split(sep).join("/");
        return [tag, specifier.startsWith(".") ? specifier : `./${specifier}`];
      }),
    );
  };
  /* Head material the build does not render (a flat attribute key, a `<title>` entry) is as silent
     as a mistyped `rel`, and lives in the same shared heads, so it is warned once per message too. */
  const warnedUnrenderedHead = new Set<string>();
  /* A large build takes long enough to look stuck, and with `verbose` off its only lines are the
     images being encoded, which have no total. So it says how far through the pages it is. */
  const reportsPages = routes.length > PAGES_PER_PROGRESS_LINE;
  if (reportsPages) {
    console.log(`Building ${routes.length} pages...`);
  }
  for (const [built, route] of routes.entries()) {
    if (built > 0 && built % PAGES_PER_PROGRESS_LINE === 0) {
      console.log(`  ${built} of ${routes.length} pages built`);
    }
    const mismatch = undeclaredLocalePrefix(route.urlPattern, i18n);
    if (mismatch && !warnedLocalePrefixes.has(mismatch.segment)) {
      warnedLocalePrefixes.add(mismatch.segment);
      console.warn(
        `Routes under /${mismatch.segment}/ are served as "${i18n?.defaultLocale}" — ` +
          `i18n.locales declares "${mismatch.meant}", not "${mismatch.segment}". ` +
          `Rename the directory to "${mismatch.meant.toLowerCase()}" or declare the shorter tag.`,
      );
    }
    /*
     * Where the page ships. Under `origin` routing (§13.8) it is its locale's site root and the
     * route with the prefix removed, so `/es/about/` is `dist/es/about/index.html` either way and
     * `/es/404` is the Spanish origin's `404.html`; under every other mode it is the route itself.
     */
    const published = publishedRoute(route.urlPattern, i18n);
    const siteRoot = published === null ? outDir : resolve(outDir, published.locale.toLowerCase());
    const servedPath = published?.path ?? route.urlPattern;
    const outPath = routeToOutputPath(servedPath, siteRoot, trailingSlash);
    try {
      log(`  Compiling ${route.urlPattern} ...`);
      const result = await compilePage(
        route,
        projectConfig,
        projectRoot,
        sections,
        imageCache,
        componentDefs,
        imageMetaCache,
        formatRegistry,
        registry,
        rewriteSidecarSrc,
        assetMounts,
        extensionHead,
        rewriteNpmAsset,
        {
          alternates: alternateMap.get(route.urlPattern) ?? [],
          i18n,
          translations: translationMap.get(route.urlPattern) ?? [],
        },
        runtimeImports,
        registerElementBundle,
        deliverClass,
        lowerCases,
        pageCaseModules(outPath, siteRoot),
        requestCache,
        storeScope(route.sourcePath),
        pageModuleNames(outPath, isNotFoundRoute(servedPath)),
      );
      siteServerEntries.push(...result.serverEntries);

      for (const relation of result.unregisteredRelations) {
        if (!warnedRelations.has(relation)) {
          warnedRelations.add(relation);
          console.warn(
            `<link rel="${relation}"> — "${relation}" is not an IANA link relation, and a ` +
              `relation nobody recognizes does nothing. Check the spelling, or use an absolute ` +
              `URI if it is an extension relation (RFC 8288 §2.1.2).`,
          );
        }
      }

      for (const message of result.unrenderedHeadMaterial) {
        if (!warnedUnrenderedHead.has(message)) {
          warnedUnrenderedHead.add(message);
          console.warn(message);
        }
      }

      // Inject component CSS and JS scripts
      if (compiledComponentTags.length > 0) {
        result.html = injectComponentScripts(
          result.html,
          compiledComponentTags,
          componentCSS,
          new Set(
            compiledComponentTags.filter(
              (tag) => !result.liveTags.has(tag) && !result.liveInstanceTags.includes(tag),
            ),
          ),
          result.files.map((f: { content: string }) => f.content).join("\n"),
          runtimeImports,
          scriptOrder,
          { reach: caseReach, tags: caseTags },
          componentDefs,
        );
      }

      /*
       * Whatever import map this page ended up with, step 6d owes it the files it names. Read from
       * the finished HTML so the answer does not depend on which of the emission paths produced
       * the map — the one that reported and the one that shipped were different sets (issue #227).
       */
      for (const assetPath of importMapAssetsInHtml(result.html)) {
        runtimeAssetsUsed.add(assetPath);
      }

      /* What the page still names in a store: its head, its styles, and markup rendered from data.
         Before the policy is collected, so it admits what the page ends up loading. */
      if (storeMedia) {
        result.html = await storeMedia.publishHtml(result.html, relativeSource(route.sourcePath));
        for (const text of [result.html, ...result.files.map((file) => file.content)]) {
          storeMedia.mention(text);
        }
      }

      // Mounted assets this page actually references — scanned from the finished HTML so a
      // Reference is caught wherever it came from (markdown image, hand-authored page, $head).
      collectAssetRefs(result.html, assetMounts, assetRefs);
      collectCspSources(result.html, cspSources);

      mkdirSync(dirname(outPath), { recursive: true });
      // Record a sitemap entry for this concrete page (skip unexpanded dynamic routes and
      // Pages that opted out via $sitemap: false). <loc> is built like the canonical URL so
      // The two always agree.
      const isConcrete = !route.urlPattern.includes(":") && !route.urlPattern.includes("*");
      /*
       * A page the sitemap would list and the page itself disowns sends two answers to one question,
       * so a page that asks crawlers for `noindex` is left out, and so is the not-found page.
       */
      const indexable = !isNotFoundRoute(servedPath) && !htmlDeclaresNoindex(result.html);
      if (sitemapEnabled && !result.excludeFromSitemap && indexable && isConcrete) {
        const routeAlternates = alternateMap.get(route.urlPattern) ?? [];
        sitemapEntries.push({
          /*
           * The route's own timestamp when it has one, and only then the template's. A concrete
           * route expanded from a collection carries the entry it was generated from
           * (`sourceMtime`), because `sourcePath` still points at the `[slug]` template — so
           * without this every post in an archive claims to have been edited the moment the
           * template was, which is precisely the signal `<lastmod>` exists to give.
           */
          lastmod:
            isString(route.sourceMtime) && route.sourceMtime !== ""
              ? route.sourceMtime
              : toRfc3339(statSync(route.sourcePath).mtime),
          loc: siteAbsoluteUrl(
            servedRoute(servedPath, trailingSlash),
            published?.origin ?? siteUrl,
          ),
          ...(routeAlternates.length > 0 && { alternates: routeAlternates }),
        });
      }

      /*
       * Serialize the export sidecars (formats with exportTarget: true, e.g. Markdown) BEFORE the page
       * is written, so its `<head>` advertises exactly the twins that exist: a link to a file the
       * build did not write is worse than no link. The not-found page has none: it is served for
       * whatever URL was mistyped, so there is nothing for a twin to be a twin of.
       */
      const sidecars: { content: string; path: string; type: string | null }[] = [];
      for (const fmt of formatRegistry.withCapability("serialize")) {
        if (!fmt.exportTarget || isNotFoundRoute(servedPath)) {
          continue;
        }
        try {
          const content = await fmt.call("serialize", result.doc, {
            buildScope: (state: Record<string, JxStateDefinition>) =>
              buildInitialScope(state, null),
            componentDefs,
            evaluateTemplate: (value: string, scope: JxScope) => {
              if (!isTemplateString(value)) {
                return;
              }
              return evaluateStaticTemplate(value, scope) ?? value;
            },
            mode: "export",
          });
          if (content) {
            const sidecarPath = outPath.replace(/\.html$/, fmt.extensions[0]!);
            sidecars.push({ content, path: sidecarPath, type: fmt.mediaTypeEssence });
          }
        } catch (error) {
          errors.push(
            `Error exporting ${fmt.name} for ${route.urlPattern}: ${errorMessage(error)}`,
          );
        }
      }
      for (const sidecar of sidecars) {
        if (sidecar.type !== null) {
          result.html = withAlternateLink(result.html, {
            href: outputUrlPath(siteRoot, sidecar.path),
            type: sidecar.type,
          });
        }
      }

      /* Last, after the scans above: they ask what this page REFERENCES, and the answer is a
         build-output path, not a deployed URL. Re-rooting first would make every one of them miss.
         Under `origin` routing the page's links are published onto origins in the same pass family:
         its own locale's `/es/about/` becomes `/about/`, another's becomes absolute (§13.8). */
      const html =
        published === null
          ? result.html
          : rewriteHtmlUrls(result.html, (url) => publishedUrl(url, published.locale, i18n));
      writeFileSync(outPath, rewriteHtmlBase(html, basePath), "utf8");
      fileCount += 1;
      /* A Markdown twin is read the way the page is, links followed, so its URLs are published the
         same way: onto the locale's origin and under the base path. Another format's syntax is its
         own, and is shipped as written. */
      const shipUrl = (url: string) =>
        withBase(basePath, published === null ? url : publishedUrl(url, published.locale, i18n));
      for (const sidecar of sidecars) {
        const content =
          sidecar.type === "text/markdown" && (published !== null || basePath !== "")
            ? rewriteMarkdownUrls(sidecar.content, shipUrl)
            : sidecar.content;
        writeFileSync(sidecar.path, content, "utf8");
        fileCount += 1;
      }

      // Write any additional files (the page's own module, etc.)
      for (const file of result.files) {
        const filePath = resolve(dirname(outPath), file.path);
        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(filePath, file.content, "utf8");
        fileCount += 1;
        const name = relative(outDir, filePath).replaceAll("\\", "/");
        await checkScript(route.urlPattern, name, file.content, errors);
      }
    } catch (error) {
      const msg = `Error compiling ${route.urlPattern}: ${errorMessage(error)}`;
      errors.push(msg);
      console.error(msg);
    } finally {
      droppedStyles.note(relativeSource(route.sourcePath));
    }
  }
  for (const message of droppedStyles.messages()) {
    console.warn(message);
  }

  closePhase("routes");

  // ── 6b. Save image cache and copy variants to dist ──────────────────────
  if (imageCache && projectConfig.images.optimize) {
    // Prune only on fully successful builds — a route that failed to compile never
    // Touched its images, and pruning would evict their still-valid entries.
    saveCache(projectRoot, imageCache, { prune: errors.length === 0 });
    /* Only the variants of entries this build resolved, never the directory: whatever else the
       cache holds (another build's leftovers, a stray file) is not part of this site. */
    const used = usedVariantPaths(imageCache).filter((path) => existsSync(path));
    if (used.length > 0) {
      const distOptimizedDir = resolve(outDir, "images/_optimized");
      mkdirSync(distOptimizedDir, { recursive: true });
      for (const path of used) {
        copyFileSync(path, resolve(distOptimizedDir, basename(path)));
      }
    }
    const totalImages = Object.keys(imageCache.entries).length;
    if (totalImages > 0) {
      log(`  Optimized ${totalImages} image(s)`);
    }
  }

  // ── 6c. Generate site-wide server worker ────────────────────────────────
  // What the worker serves, handed back to the caller: `jx dev` answers the same routes from it.
  // Empty with no adapter, where nothing is served (compiler.md §6.3).
  let serverEntries: DedupedServerEntries["entries"] = [];
  /*
   * A server function is served by the site worker and by nothing else, so with no adapter its
   * entry has no route, and a page built that way would ship without the value it declared. It is
   * an error as an active mount is, but a server entry is only known once each page's layout is
   * resolved, which is after `dist/` is cleaned: the error goes into `errors`, so the pages are
   * still written and `jx dev` still serves them, and `jx build` exits non-zero. `siteServerEntries`
   * holds one record per document that declares an entry, a shared layout's once per page using it,
   * so each distinct export and document is named once, in the order first seen.
   */
  if (!projectConfig.build.adapter && siteServerEntries.length > 0) {
    const named = [
      ...new Set(
        siteServerEntries.map(({ exportName, declaredIn }) => `${exportName} (${declaredIn})`),
      ),
    ];
    const message =
      `timing: "server" entries ${named.join(", ")} need a server-capable adapter, but ` +
      `build.adapter is "static": a static deployment has nothing to serve /_jx/server — ${
        ADAPTER_REMEDY
      }`;
    errors.push(message);
    console.error(message);
  }
  if (projectConfig.build.adapter) {
    const { adapter } = projectConfig.build;
    log("Generating site-wide server worker...");

    /*
     * One route per export name (compiler.md §6.3). Two modules claiming one name is a build
     * error, not a silent choice: the worker can serve only one of them, and a page calling the
     * other would receive its answer. The first module is still kept, so the worker is written
     * and `jx dev` keeps serving the pages while the author renames one.
     */
    const { entries: dedupedEntries, errors: clashErrors } = dedupeServerEntries(siteServerEntries);
    serverEntries = dedupedEntries;
    for (const error of clashErrors) {
      errors.push(error);
      console.error(error);
    }

    // The mount and connector specs were resolved at step 1c (`workerImports`). `references`
    // Inlines the referenced entries' `projectData` output (id and frontmatter), attached here
    // From the step-3b sections.
    const { connectors } = workerImports;
    const mounts = attachReferenceViews(
      workerImports.mounts,
      activeMounts,
      projectConfig,
      sections,
      log,
    );
    if (mounts.length > 0) {
      log(
        `  Mounting ${mounts.length} extension route(s): ${mounts.map((m) => m.basePath).join(", ")}`,
      );
    }

    // Cloudflare Pages uses advanced mode (_worker.js inside the build output) — the
    // Functions/ directory convention only works from the project root, not from dist/.
    // A Pages site with no server tier and no root to negotiate needs no worker; one with mounts,
    // Server entries or a negotiating root (site-architecture.md §13.6) always gets one.
    const skipWorker =
      adapter === "cloudflare-pages" &&
      serverEntries.length === 0 &&
      mounts.length === 0 &&
      !negotiatesRoot(i18n);
    const workerSource = skipWorker
      ? null
      : compileSiteServer(serverEntries, {
          adapter,
          base: basePath,
          connectors,
          i18n,
          mounts,
        });

    if (workerSource) {
      // Bundle the worker self-contained for the adapter's runtime (compiler.md §12): mount
      // Modules, connectors, hono, and user server functions are inlined, so dist deploys
      // Without node_modules or deploy-time bundling.
      const workerName = adapter === "cloudflare-pages" ? "_worker.js" : "worker.js";
      try {
        await bundleWorkerSource(workerSource, {
          adapter,
          outfile: resolve(outDir, workerName),
          // A server function may live in a document's own server script (spec.md §23.2).
          plugins: [scripts.serverPlugin],
          projectRoot,
        });
        fileCount += 1;
        log(`  Generated dist/${workerName} (bundled, ${serverEntries.length} server function(s))`);
      } catch (error) {
        const msg = `Error bundling dist/${workerName}: ${errorMessage(error)}`;
        errors.push(msg);
        console.error(msg);
      }

      if (adapter === "cloudflare-pages") {
        // Only invoke the worker for server routes; everything else stays static.
        writeFileSync(
          resolve(outDir, "_routes.json"),
          /*
           * `/` joins the include list only when the worker negotiates the root: Pages invokes the
           * worker for included paths only, so an uninvoked middleware is an inert one. Both carry
           * the deployment base, because Pages matches them against the request path, and the
           * worker's own routes are registered under it (site-architecture.md §14.7).
           */
          `${JSON.stringify(
            {
              exclude: [],
              include: (negotiatesRoot(i18n) ? ["/", "/_jx/*"] : ["/_jx/*"]).map((pattern) =>
                withBase(basePath, pattern),
              ),
              version: 1,
            },
            null,
            2,
          )}\n`,
          "utf8",
        );
        fileCount += 1;
      }
    }

    /* A Cloudflare deploy reads its vars and bindings from wrangler.jsonc, so the project's
       non-secret env values and its classes' bindings are written there (extensions.md §13.2). */
    try {
      const wrangler = await syncWranglerConfig(projectRoot, projectConfig, registry);
      if (wrangler.patched) {
        log("  Updated wrangler.jsonc (vars and bindings)");
      }
    } catch (error) {
      const msg = `Error updating wrangler.jsonc: ${errorMessage(error)}`;
      errors.push(msg);
      console.error(msg);
    }
  }

  // ── 6d. Bundle client sidecar modules (spec.md §12) ─────────────────────
  if (runtimeAssetsUsed.size > 0) {
    log(`Bundling ${runtimeAssetsUsed.size} client runtime module(s)...`);
    const runtime = await writeClientRuntime(
      { ...clientRuntime, assetPaths: [...runtimeAssetsUsed] },
      outDir,
      undefined,
      minify,
    );
    fileCount += runtime.written;
    for (const error of runtime.errors) {
      errors.push(error);
      console.error(error);
    }
  }

  if (npmAssets.size > 0) {
    log(`Copying ${npmAssets.size} package asset(s)...`);
    for (const [assetPath, entryPath] of npmAssets) {
      const outfile = resolve(outDir, assetPath.replace(/^\//, ""));
      mkdirSync(dirname(outfile), { recursive: true });
      cpSync(entryPath, outfile);
      fileCount += 1;
      log(`  ${entryPath} → ${assetPath}`);
    }
  }

  if (sidecarBundles.size > 0) {
    log(`Bundling ${sidecarBundles.size} client sidecar module(s)...`);
    for (const [assetPath, bundle] of sidecarBundles) {
      try {
        const outfile = resolve(outDir, assetPath.replace(/^\//, ""));
        mkdirSync(dirname(outfile), { recursive: true });
        /* A document's script is bundled from its text, standing beside its document. Every
           bundle gets the plugin, because a file module may import a `.jxn` document too. */
        const request: BundleRequest = { entryPath: bundle.entryPath, outfile };
        if (bundle.script) {
          const module = await scripts.module(bundle.specifier);
          request.entryPath = module.path;
          request.contents = module.contents;
        }
        await bundleEntry(request, {
          external: CLIENT_EXTERNALS,
          minify,
          plugins: [scripts.clientPlugin],
          target: "browser",
        });
        fileCount += 1;
        log(`  ${bundle.specifier} → ${assetPath}`);
      } catch (error) {
        const msg = `Error bundling sidecar "${bundle.specifier}": ${errorMessage(error)}`;
        errors.push(msg);
        console.error(msg);
      }
    }
  }

  if (classEntries.size > 0) {
    log(`Bundling ${classEntries.size} external class module(s)...`);
    /* Each entry is written to a temporary directory under its asset's base name, which is the name
       the bundler gives its output; an entry's imports are absolute paths, so where it stands does
       not matter. */
    const entryDir = mkdtempSync(join(tmpdir(), "jx-class-entries-"));
    try {
      const entryPaths = [...classEntries].map(([assetPath, source]) => {
        const entryPath = join(entryDir, basename(assetPath));
        writeFileSync(entryPath, source, "utf8");
        return entryPath;
      });
      const written = await bundleEntries(entryPaths, resolve(outDir, "assets"), {
        external: CLIENT_EXTERNALS,
        minify,
        // A class carrying its own module (spec.md §22.7) imports it by its `jx-script:` specifier.
        plugins: [scripts.clientPlugin],
        target: "browser",
      });
      fileCount += written.length;
      for (const assetPath of classEntries.keys()) {
        log(`  ${assetPath}`);
      }
    } catch (error) {
      const msg = `Error bundling external classes: ${errorMessage(error)}`;
      errors.push(msg);
      console.error(msg);
    } finally {
      rmSync(entryDir, { force: true, recursive: true });
    }
  }

  if (elementBundles.size > 0) {
    log(`Bundling ${elementBundles.size} npm element set(s)...`);
    for (const [assetPath, specifiers] of elementBundles) {
      const outfile = resolve(outDir, assetPath.replace(/^\//, ""));
      mkdirSync(dirname(outfile), { recursive: true });
      try {
        /*
         * `external: []` — the whole point. A component package re-exporting its framework is
         * exactly the shape Bun mis-compiles when that framework is external.
         */
        await bundleSource(
          `${specifiers.map((sp) => `import ${JSON.stringify(sp)};`).join("\n")}\n`,
          { outfile, resolveDir: projectRoot },
          { minify, target: "browser" },
        );
        fileCount += 1;
        log(`  ${specifiers.length} element(s) → ${assetPath}`);
      } catch (error) {
        const msg = `Error bundling npm $elements [${specifiers.join(", ")}]: ${errorMessage(error)}`;
        errors.push(msg);
        console.error(msg);
      }
    }
  }

  /*
   * Package subpaths the emitted bundles import — run AFTER every bundle exists, because the set is
   * discovered from their contents rather than declared anywhere (site-architecture.md §8.7).
   */
  if (runtimeAssetsUsed.size > 0) {
    const subpaths = await writeRuntimeSubpaths(outDir, undefined, minify);
    if (subpaths.written > 0) {
      log(`Bundling ${subpaths.written} runtime subpath module(s)...`);
    }
    fileCount += subpaths.written;
    for (const error of subpaths.errors) {
      errors.push(error);
      console.error(error);
    }
  }

  // ── 6e. Extension-emitted assets (extensions.md §8.4) ───────────────────
  // Section-owner classes with an `emit` capability contribute derived build artifacts
  // (search indexes, feeds, …). The host writes the returned files so extensions stay pure;
  // Paths are outDir-relative and guarded against traversal. Note the `public/` copy (7c)
  // Runs later and can shadow emitted files — same semantics as sitemap.xml.
  /*
   * One timestamp for every emitter, resolved before the first runs so two emitters in one build
   * agree. A malformed SOURCE_DATE_EPOCH is a reported build error rather than a silent switch to
   * the clock, and the build still finishes with the clock so the other errors are reported too.
   */
  let buildTime: string;
  try {
    buildTime = resolveBuildTime(process.env);
  } catch (error) {
    errors.push(errorMessage(error));
    console.error(errorMessage(error));
    buildTime = resolveBuildTime({});
  }
  for (const entry of registry.emitters()) {
    const sectionKey = entry.project?.key;
    const sectionValue = sectionKey ? projectConfig[sectionKey] : undefined;
    if (!sectionOwnerActive(entry, projectConfig)) {
      continue; // The §8.4 gate, shared with assets, head and mount activation
    }
    try {
      /* The emit contract (extensions.md §8.4) answers outDir-relative files, or null for none; each
         `path` is still checked for traversal below before anything is written. */
      const emitted = await entry.call("emit", sectionValue ?? null, {
        buildTime,
        env: projectEnv(projectRoot),
        projectConfig,
        root: projectRoot,
        routes,
        sections,
      });
      for (const file of emitted ?? []) {
        const target = resolve(outDir, file.path.replace(/^\//, ""));
        if (!target.startsWith(outDir + sep)) {
          throw new Error(`emit path escapes outDir: ${file.path}`);
        }
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, file.content);
        if (isString(file.content)) {
          storeMedia?.mention(file.content);
          await checkScript(`${entry.name}.emit`, file.path, file.content, errors);
        }
        fileCount += 1;
        log(`  ${entry.name} emitted ${file.path}`);
      }
    } catch (error) {
      const msg = `Error in ${entry.name}.emit: ${errorMessage(error)}`;
      errors.push(msg);
      console.error(msg);
    }
  }

  closePhase("bundles");

  // ── 7. Generate redirects ───────────────────────────────────────────────
  if (projectConfig.redirects && Object.keys(projectConfig.redirects).length > 0) {
    log("Generating redirects...");
    /* The URLs pages are served at, which under `origin` routing are the routes without their
       prefix: that is the namespace a redirect, published to every root as written, lives in. */
    const compiledUrls = new Set(
      routes.map((r) => publishedRoute(r.urlPattern, i18n)?.path ?? r.urlPattern),
    );
    const redirects = generateRedirects(projectConfig.redirects, outDir, {
      basePath,
      compiledUrls,
      trailingSlash: projectConfig.build.trailingSlash,
    });
    fileCount += redirects.files;
    errors.push(...redirects.errors);
  }

  // ── 7b. Generate sitemap.xml ────────────────────────────────────────────
  // Under `origin` routing each root gets its own, once the roots exist (step 8b).
  if (sitemapEnabled && i18n?.origins === undefined) {
    log(`Generating sitemap (${sitemapEntries.length} URL(s))...`);
    fileCount += generateSitemap(sitemapEntries, outDir);
  } else if (!siteUrl && projectConfig.build.sitemap !== false) {
    console.warn("sitemap.xml skipped — set `url` in project.json to enable sitemap generation.");
  }

  // ── 7c. Copy referenced mounted assets (extensions.md §8.5) ─────────────
  // Only files the compiled output references are copied, so a content source's entry files
  // Never land in dist. Runs before the public/ copy, which keeps shadowing everything.
  if (assetRefs.size > 0) {
    const { copied, missing } = copyMountedAssets(assetRefs, assetMounts, outDir);
    fileCount += copied;
    log(`Copying ${copied} mounted asset(s)...`);
    for (const url of missing) {
      console.warn(`Referenced asset not found: ${url}`);
    }
  }

  // ── 7c(i). Files the site carries for a store (storage.md §7) ───────────
  if (storeMedia) {
    const copied = await storeMedia.writeFiles(outDir);
    fileCount += copied;
    log(`Copying ${copied} file(s) from external stores...`);
    const problems = storeMedia.problems();
    errors.push(...problems.errors);
    storeMedia.save(errors.length === 0);
    for (const message of problems.errors) {
      console.error(message);
    }
    for (const message of problems.warnings) {
      console.warn(message);
    }
  }

  // ── 7c(ii). Copy public/ assets ─────────────────────────────────────────
  if (existsSync(publicDir)) {
    log("Copying public/ assets...");
    /* `dereference`: a symlinked public/ (or a link inside it) is copied as the files it points at.
       Without it, a symlinked public/ fails the copy outright and a link inside it lands in dist/ as
       a link to an absolute path on the build machine. */
    cpSync(publicDir, outDir, { dereference: true, recursive: true });
  }
  // After the copy, so a project's own `public/_redirects` keeps its rules and gains these.
  fileCount += storeMedia?.writeRedirects(outDir, basePath) ?? 0;

  /*
   * Steps 7d–7e finish a site ROOT: the directory a host serves at one origin. A site has one,
   * `dist/` itself, unless `i18n.routing` is `"origin"`, where each locale's directory is one and
   * they are finished after the split in step 8b (§13.8). What depends only on the project — the
   * manifest and security.txt, the header rules, their errors — is decided once here, so a
   * mistake in project.json is reported once rather than once per locale.
   */
  const wellKnown = [buildManifest(projectConfig), buildSecurityTxt(projectConfig, new Date())];
  for (const output of wellKnown) {
    for (const error of output.errors) {
      errors.push(error);
      console.error(error);
    }
    for (const warning of output.warnings) {
      console.warn(warning);
    }
  }
  const { errors: headerErrors, rules: securityRules } = buildHeaderRules(
    projectConfig.build,
    cspSources,
  );
  errors.push(...headerErrors);
  /* A service worker is checked against the files of the root it is built for, so its messages
     can repeat across roots; each distinct one is reported once. */
  const reportedWorkerMessages = new Set<string>();
  let headersNoted = false;

  const finishRoot = (root: string, rootUrl: string | undefined) => {
    // ── 7d. Reference the sitemap from robots.txt ───────────────────────────
    // Runs after the public/ copy so it edits the deployed dist/robots.txt.
    if (sitemapEnabled && rootUrl !== undefined) {
      fileCount += ensureRobotsSitemap(root, rootUrl);
    }

    // ── 7d.1 manifest.webmanifest and .well-known/security.txt ──────────────
    /*
     * After the public/ copy, and skipping anything already there. That skip is how an author ships
     * a **clearsigned** security.txt: signing needs a private key at build time, so the build cannot
     * do it, but `public/.well-known/security.txt` shadows this at zero cost.
     */
    {
      const { skipped, written } = writeWellKnown(
        wellKnown.flatMap((o) => o.files),
        root,
        existsSync,
      );
      fileCount += written;
      for (const path of skipped) {
        log(`  ${path} — kept the copy from public/`);
      }
    }

    // ── 7d.2 The service worker, or the tombstone that removes one ──────────
    /*
     * `serviceWorker: false` is not the same as omitting the key, and this is the one place in the
     * build where that distinction carries weight. A worker is sticky: deleting the file leaves
     * every previous visitor running the old one forever, because a 404 at that URL is not an
     * instruction to stop. `false` says "I had one" and emits the instruction.
     */
    {
      const sw = normalizeServiceWorker(projectConfig.serviceWorker);
      if (sw !== null) {
        const output =
          sw === false ? tombstoneServiceWorker() : buildServiceWorker(sw, root, basePath);
        for (const warning of output.warnings) {
          if (!reportedWorkerMessages.has(warning)) {
            reportedWorkerMessages.add(warning);
            console.warn(warning);
          }
        }
        for (const error of output.errors) {
          if (!reportedWorkerMessages.has(error)) {
            reportedWorkerMessages.add(error);
            errors.push(error);
            console.error(error);
          }
        }
        // `path` is null only when there is nothing to emit; both builders always name sw.js.
        if (output.path !== null) {
          writeFileSync(join(root, output.path), output.source, "utf8");
          fileCount += 1;
          log(sw === false ? "  sw.js — tombstone (unregisters and clears)" : "  sw.js");
        }
      }
    }

    // ── 7e. Response headers and the Jekyll opt-out ─────────────────────────
    // Also after the public/ copy, for the same reason — but PREPENDING rather than appending, since
    // A later `_headers` rule wins for a duplicate header name and the author's block must override.
    {
      // Runs here, after every emitter, so it can see which of these files the build actually wrote.
      const rules = rebaseHeaderRules([...securityRules, ...contentTypeRules(root)], basePath);
      if (rules.length > 0) {
        log("Writing response headers...");
        fileCount += writeHeaders(root, rules);
        if (!headersNoted) {
          headersNoted = true;
          noteHeaders();
        }
      }
      fileCount += writeNoJekyll(root);
    }
  };

  /** Say, once, which hosts will not read the `_headers` the build just wrote. */
  const noteHeaders = () => {
    const { adapter, deploy } = projectConfig.build;
    if (adapter === "node" || adapter === "bun") {
      console.warn(
        `The "${adapter}" adapter serves no static assets, so dist/_headers is documentation ` +
          `rather than configuration — apply these headers at the reverse proxy in front of it.`,
      );
    } else if (adapter === undefined && deploy === undefined) {
      /*
       * `_headers` is a Cloudflare/Netlify convention, not a web standard, and the build has no
       * way to know where a plain static `dist/` is going. Most static hosts — GitHub Pages among
       * them — ignore the file entirely and serve their own `Cache-Control`, which is how a site
       * ends up shipping a year-long `immutable` rule for its content-addressed images and
       * getting ten minutes.
       *
       * A `public/CNAME` is GitHub Pages' custom-domain marker and nothing else's, so it is a
       * specific enough signal to say so out loud rather than warn every static build.
       */
      if (existsSync(resolve(publicDir, "CNAME"))) {
        console.warn(
          "GitHub Pages ignores dist/_headers and serves its own Cache-Control: max-age=600, " +
            "so the generated caching and security rules will not take effect. Deploy behind a " +
            "host that reads _headers (Cloudflare Pages, Cloudflare Workers assets, Netlify) " +
            "to apply them.",
        );
      } else {
        log(
          "  note: _headers is read by Cloudflare Pages, Cloudflare Workers assets and Netlify; " +
            "other static hosts ignore it and serve their own Cache-Control.",
        );
      }
    }
  };

  if (i18n?.origins === undefined) {
    finishRoot(outDir, siteUrl);
  }

  // ── 8. Copy declarative file mappings ──────────────────────────────────
  if (projectConfig.copy) {
    log("Copying mapped files...");
    for (const [src, dest] of Object.entries(projectConfig.copy)) {
      if (!isString(dest)) {
        throw new TypeError(`project.json copy["${src}"] must be a destination path string`);
      }
      const srcPath = resolve(projectRoot, src);
      const destPath = resolve(outDir, dest);
      mkdirSync(dirname(destPath), { recursive: true });
      // A symlinked source is copied as the file it points at, never as a link (see public/ above).
      cpSync(srcPath, destPath, { dereference: true });
    }
  }

  // ── 8b. One site root per locale (§13.8) ────────────────────────────────
  /*
   * Last of all, so every file any step above wrote outside the locale trees is in the copy each
   * root receives. Each root then gets the outputs that name its origin — a sitemap of its own
   * pages, the `robots.txt` line pointing at it — and the rest of what finishes a root. A
   * `sitemap.xml` from `public/` is kept, as the public copy shadows it in a single-root build.
   * That is asked of `public/` and not of the root: a build without `clean` finds last build's
   * generated sitemap there, and reading it as the author's would freeze the page list.
   */
  if (i18n?.origins !== undefined) {
    const roots = splitLocaleRoots(outDir, i18n);
    log(`Published ${roots.length} locale root(s): ${roots.map((r) => r.origin).join(", ")}`);
    const authoredSitemap = existsSync(join(publicDir, "sitemap.xml"));
    for (const root of roots) {
      if (sitemapEnabled && !authoredSitemap) {
        fileCount += generateSitemap(
          sitemapEntries.filter((entry) => new URL(entry.loc).origin === root.origin),
          root.dir,
        );
      }
      finishRoot(root.dir, root.origin);
    }
  }

  // ── 9. Summary ──────────────────────────────────────────────────────────
  log(`\nBuild complete: ${routes.length} routes, ${fileCount} files`);
  if (errors.length > 0) {
    log(`  ${errors.length} error(s)`);
  }

  closePhase("outputs");
  timings.total = performance.now() - started;
  return { errors, files: fileCount, routes: routes.length, serverEntries, timings };
}

/** The route `compilePage` renders: a URL and the page document that produces it. */
interface PageRoute {
  urlPattern: string;
  sourcePath: string;
  _pathParams?: Record<string, string>;
  /** A page of a paged list (site-architecture.md §4.3): its pager values and its slice. */
  pagination?: PagePagination;
  pagedState?: { key: string; items: JsonValue[] };
}

/**
 * Compile a single page within the site build context.
 *
 * Pipeline: load JSON → resolve layout → inject context → merge head → compile
 *
 * @param {PageRoute} route
 * @param {ProjectConfig} projectConfig
 * @param {string} projectRoot
 * @param {ProjectSections} sections - Extension-loaded project sections
 * @param {import("./image-cache.js").CacheManifest | null} [imageCache]
 * @param {Map<string, JxElement>} [componentDefs]
 * @param {ImageMetaCache | null} [imageMetaCache] - Set when images.service is "cloudflare"
 * @returns {Promise<{
 *   html: string;
 *   files: { path: string; content: string; tagName?: string }[];
 *   serverEntries: ServerEntryRecord[];
 *   doc: JxDocument;
 * }>}
 *   Every parameter is required. There is exactly one caller and it passes all fifteen, so the
 *   defaults this list used to carry described no reachable call — and one of them, an identity
 *   `rewriteNpmAsset`, was a function that could never run pretending to be a safety net.
 */
async function compilePage(
  route: PageRoute,
  projectConfig: ResolvedProjectConfig,
  projectRoot: string,
  sections: ProjectSections,
  imageCache: CacheManifest | null,
  componentDefs: Map<string, JxElement>,
  imageMetaCache: ImageMetaCache | null,
  formatRegistry: FormatRegistry,
  registry: ExtensionRegistry,
  rewriteSidecarSrc: (specifier: string, docDir: string | null) => string,
  assetMounts: readonly AssetMount[],
  extensionHead: readonly JxHeadEntry[],
  rewriteNpmAsset: (specifier: string) => string,
  locale: PageLocaleContext,
  runtimeImports: Record<string, string>,
  /** Registers a page's npm `$elements` set as one bundle and returns its URL. */
  registerElementBundle: (specifiers: string[]) => string,
  /** Registers a `timing: "client"` external class's module and returns its URL (compiler.md §3). */
  deliverClass: (
    def: JxPrototypeDef,
    docDir: string | null,
    imports: Record<string, string>,
  ) => string,
  /** Lowers a document's external `$switch` cases against the file that declares them. */
  lower: (doc: JxDocument, filePath: string) => JxDocument,
  /** Generated case tag to its module's specifier from this page's module (spec.md §14.1). */
  caseModules: ReadonlyMap<string, string>,
  /** The build's shared `timing: "compiler"` `Request` fetches (spec.md §11.3). */
  requestCache: BuildRequestCache,
  /** The project's external stores, and this page's name in an error (storage.md §7). */
  stores: StoreScope | null,
  /** The page module's file name and URL, unless it is the default `app.js`. */
  pageModule: PageModuleNames,
) {
  /* Derived rather than passed as one more parameter: it is a pure function of
     `projectConfig.url`, which is already here, so the two cannot disagree. */
  const basePath = siteBasePath(projectConfig.url);

  // Load the raw page document (.json natively, other formats via the registry). Its `#client` and
  // `#server` name this page from here on, before a layout's can meet them (spec.md §23.2).
  const pageDoc = lower(
    qualifiedDocument(
      await readPageDocument(route.sourcePath, formatRegistry),
      route.sourcePath,
      projectRoot,
    ),
    route.sourcePath,
  );

  // Resolve layout (wraps page in layout with slot distribution)
  const layoutDoc = await resolveLayout(pageDoc, projectConfig, projectRoot, lower);

  /*
   * This page's and its layouts' server entries, each read from the file that declares it, so a
   * relative `$src` resolves against that file (compiler.md §6.3). Read here, before
   * `injectContext`: with no layout `resolveLayout` hands back `pageDoc` itself, and injection
   * then adds project.json's state to it, which `buildSite` collects once, as project.json's own.
   */
  const layoutLevels = layoutChain(pageDoc, projectConfig, projectRoot);
  const serverEntries = [
    ...documentServerEntries(pageDoc, route.sourcePath, projectRoot),
    ...layoutLevels.flatMap((level) => documentServerEntries(level.doc, level.path, projectRoot)),
  ];

  /* What the page says about itself, read from the page and never from the wrapped document, which
     is a clone of the outermost layout (site-architecture.md §5.5). */
  const facts = readPageFacts(pageDoc);
  const pageHead = [...(facts.head ?? [])];
  const layoutHead = layoutDoc.$head ?? [];
  const pageTitle = facts.title ?? null;

  // Inject $site and $page context
  const declaredStateKeys = new Set(Object.keys(layoutDoc.state ?? {}));
  injectContext(
    layoutDoc,
    projectConfig,
    route,
    projectRoot,
    locale.i18n,
    locale.translations,
    facts,
  );
  /* `$site` carries the project's state as written: an entry a class lowers ships lowered there, as
     the project file declares it, so its configuration stays on the server (extensions.md §8.3). */
  const site = layoutDoc.state?.$site;
  if (isJsonObject(site)) {
    Object.assign(
      site,
      await lowerSiteState(projectRoot, projectConfig, {
        config: projectConfig,
        registerBundle: (specifier: string) => {
          rewriteSidecarSrc(specifier, null);
        },
        registry,
        requestCache,
        sections,
      }),
    );
  }
  /* Before `resolvePrototypes` and `buildInitialScope` evaluate anything, so a refused page is never
     run at build time, and `project.json`'s state, merged in just above, is judged with it. */
  assertExpressionRules(layoutDoc);
  /* The title is page metadata and never the root's `title` attribute, which would be a tooltip over
     the whole page. `pageTitle` was read above and `injectContext` has just read `$page.title`; with
     no layout this is `pageDoc` itself, and with one it is a clone of the outermost layout, whose own
     `title` is no more the page's (site-architecture.md §8.1). */
  delete layoutDoc.title;
  /* The project `state` entries this page did not declare, nor its layout: the ones the injection
     just copied in, which the page keeps only while something on it reads them (compiler.md §8.1). */
  const inheritedStateKeys = Object.keys(projectConfig.state ?? {}).filter(
    (key) => key !== "$site" && key !== "$page" && !declaredStateKeys.has(key),
  );

  /*
   * The page's language and writing direction. `$lang` on the document wins over the locale its
   * route implies, and `dir` is emitted only when it is `rtl` or the author asked — `ltr` is
   * HTML's default and writing it on every page says nothing.
   */
  const language = pageLanguage({
    defaults: projectConfig.defaults,
    pageDir: isString(pageDoc.$dir) ? pageDoc.$dir : undefined,
    pageLang: facts.lang,
    routeLocale: localeOfRoute(route.urlPattern, locale.i18n),
  });

  /*
   * A page of a paged list gets its slice in place of the entry it pages. The entry was resolved
   * once while the route was expanded, so it is not queried again for every page.
   */
  /* The state as authored, read after resolution to tell which entries the build itself resolved
     (see `buildResolvedStateKeys`). A shallow copy: only the identity of each entry is compared. */
  const authoredState = { ...layoutDoc.state };
  if (route.pagedState && layoutDoc.state && route.pagedState.key in layoutDoc.state) {
    layoutDoc.state[route.pagedState.key] = route.pagedState.items;
  }

  /* The keys the author declared `timing: "compiler"`, read before resolution: a resolved value is
     no longer a prototype def that says so, and an array value carries no marker to say so either. */
  const compilerTimedKeys = new Set(
    Object.entries(layoutDoc.state ?? {})
      .filter(([, def]) => isJsonObject(def) && def.timing === "compiler")
      .map(([key]) => key),
  );

  // Resolve generic $prototype entries via .class.json imports (and lower registry classes)
  await resolvePrototypes(layoutDoc, route, projectRoot, {
    config: projectConfig,
    registerBundle: (specifier: string) => {
      rewriteSidecarSrc(specifier, null);
    },
    registry,
    requestCache,
    sections,
  });

  const buildResolved = buildResolvedStateKeys(
    authoredState,
    layoutDoc.state ?? {},
    route.pagedState?.key,
  );

  // Build scope from resolved state so template strings in title/$head can be evaluated. It HOLDS
  // Every entry a handler writes: the template pass below replaces a template with its value, and a
  // Value baked over a binding the page's module must keep is a dead binding (compiler.md §8.1).
  const scope = buildInitialScope(layoutDoc.state ?? {}, null, {
    document: layoutDoc,
    holdMutable: true,
    roles: classifyFunctionEntries(layoutDoc),
  });

  /*
   * What the page says about itself is settled into `$page` before anything else reads it, so a
   * layout's `$head` (`og:title`) and its tree read `${state.$page.title}` as the text the page's
   * `<title>` shows, never as a template (site-architecture.md §5.5). The page's own `state` is
   * where a templated title or description resolves from, and it is merged over the layout's, so
   * the scope already holds it. A page that ships its `state` to the browser ships the settled
   * values, not the templates.
   */
  const settlePage = (fields: JxStateObject) => {
    /* SAFETY: `injectContext` wrote `state.$page` as an object above, and `buildInitialScope`
       cloned it into `scope.$page`; both are the `$page` this assigns into. */
    Object.assign(layoutDoc.state!.$page as JxStateObject, fields);
    /* SAFETY: as above, the scope's `$page` is that clone. */
    Object.assign(scope.$page as JxStateObject, fields);
  };

  // Determine the page title — resolve template strings against the scope
  let title = pageTitle ?? projectConfig.name;
  if (isTemplateString(title)) {
    /* SAFETY: the result stands in for the title text it was written as, and its one consumer,
       `mergeHead`, places it as the `<title>` element's only child, which `renderHead` joins into
       the markup as text, so a non-string result renders as its string form. */
    title = (evaluateStaticTemplate(title, scope) as string | null) ?? title;
  }
  settlePage({ title });

  // Resolve template strings in $head entries
  /*
   * Bare specifiers resolve on ALL THREE heads, not just the project's.
   *
   * A `$head` entry may name a package file — a component library's stylesheet, most often — and
   * `rewriteNpmAsset` copies it into `/assets/` so it survives deploy. That ran only over
   * `projectConfig.$head`, so the same link written on a PAGE shipped its bare specifier verbatim
   * into the HTML: the browser resolved `@scope/pkg/x.css` against the page URL and 404'd, and the
   * page rendered unstyled with nothing in the build log. `resolveHeadBareSpecifiers` leaves an
   * entry with no bare specifier untouched, so widening the scope costs nothing where it does not
   * apply.
   */
  const resolvedPageHead = resolveHeadBareSpecifiers(
    resolveHeadTemplates(writtenHead(pageHead, scope, buildResolved), scope),
    rewriteNpmAsset,
  );
  const description = pageDescription(resolvedPageHead);
  if (description !== undefined) {
    settlePage({ description });
  }
  const resolvedLayoutHead = resolveHeadBareSpecifiers(
    resolveHeadTemplates(writtenHead(layoutHead, scope, buildResolved), scope),
    rewriteNpmAsset,
  );

  // Resolve template strings in the document tree (innerHTML, textContent, style, attributes)
  // So that timing: "compiler" data is baked into the static HTML
  resolveDocTemplates(layoutDoc, scope, buildResolved);

  // Expand registered custom elements (apply $props, pre-render, mark static/prerendered).
  // The page's own style pass does not reach the children written inside an instance, so expansion
  // Lists them here and their styles are collected below, once the image pass has settled them.
  const slotMedia = { ...projectConfig.$media, ...layoutDoc.$media };
  const slotStyled: SlotStyled[] = [];
  // One counter per page, so every `data-jx-slots` id on it is unique (spec.md §8.5).
  const slotIds = { n: 0 };
  /*
   * Which components ship their module on this page (compiler.md §8.1): a definition that is not
   * fully static, and every registered tag such a definition renders when this page draws it,
   * because its module creates that element bare and only the element's own module fills it in.
   * The rest are static here: stamped `data-jx-static`, with no module loaded for them. Read
   * before the expansion, which replaces each instance's children with its prerender.
   */
  const liveTags = computeLiveTags(componentDefs, layoutDoc);
  const liveInstanceTags = new Set<string>();
  expandComponents(layoutDoc, componentDefs, {
    defaults: projectConfig.defaults,
    liveInstanceTags,
    liveTags,
    scope,
    slotIds,
    slotStyled,
  });

  // Strip resolved timing: "compiler" state entries — they're now baked into the tree
  // And keeping them would cause isDynamic() to misclassify the page as dynamic.
  // Also strip resolved content arrays (from ContentCollection) that have been
  // Baked into unrolled map templates.
  if (layoutDoc.state) {
    // An array is only strippable if nothing that survives the build still reads it. A map
    // Expansion is one consumer, not the only one: the same array is routinely also read by a
    // Computed at runtime, and dropping it there left `state.rows` undefined in the browser while
    // The build reported success (issue #122). `timing: "compiler"` is excluded from this rescue —
    // That is the author declaring the entry build-time-only, so it is stripped as before. An
    // Inherited project entry is only droppable on the same terms (compiler.md §8.1).
    // A pure named formula is droppable on those terms too, wherever it is declared: every call
    // The build resolved is gone from the tree, so a formula nothing left for the client reads is
    // Dead, and keeping it would make a page with one date tag a client page (compiler.md §3).
    const droppable = new Set<string>();
    /** Entries a `$src` module may read unseen: the inherited ones, and every pure formula. */
    const unseenReads = new Set<string>(inheritedStateKeys);
    for (const [key, def] of Object.entries(layoutDoc.state)) {
      if (key === "$site" || key === "$page") {
        continue;
      }
      if (compilerTimedKeys.has(key) || (isJsonObject(def) && def.timing === "compiler")) {
        delete layoutDoc.state[key];
      } else if (Array.isArray(def)) {
        droppable.add(key);
      } else if (isPureNamedFormula(def)) {
        droppable.add(key);
        unseenReads.add(key);
      }
    }
    for (const key of inheritedStateKeys) {
      if (key in layoutDoc.state) {
        droppable.add(key);
      }
    }
    // Iterated to a fixpoint: rescuing one entry can reveal a read of another from its own def.
    let rescued = true;
    while (rescued) {
      rescued = false;
      const surviving = { ...layoutDoc.state };
      /* `$site` holds project definitions as written and never runs, so a handler body there is no
         read; scanning it would keep every entry a project handler names alive on every page. */
      delete surviving.$site;
      delete surviving.$page;
      for (const key of droppable) {
        delete surviving[key];
      }
      /* The whole document, because a root-level `attributes`, `style` or `$switch` read is a read;
         minus `$head` and `title`, which are resolved into `<head>` and never reach the island, and
         `$paths`, which route discovery consumed before this page existed: its `paginate` pointer
         names the paged entry, and read as a reference it kept every page of a paged list dynamic. */
      const { $head: _head, $paths: _paths, title: _title, ...body } = layoutDoc;
      const probe: JxElement = { ...body, state: surviving };
      /* A `$src` module's reads are invisible to the scan below, so while one survives every
         inherited entry stays, and every pure formula with it. Judged on the surviving state: a
         project-level `$src` Function is itself inherited, and must not keep everything alive on
         pages that never use it. */
      if (collectSrcImports(probe).length > 0) {
        for (const key of unseenReads) {
          if (droppable.delete(key)) {
            rescued = true;
          }
        }
      }
      const haystack = JSON.stringify(probe);
      for (const key of droppable) {
        if (referencesStateKey(haystack, key)) {
          droppable.delete(key);
          rescued = true;
        }
      }
    }
    for (const key of droppable) {
      delete layoutDoc.state[key];
    }
  }

  // Resolve bare npm specifiers in $head (e.g. "@pkg/name/file.css" → "/node_modules/@pkg/name/file.css")
  /*
   * Extension `head` contributions sit BELOW the project's own `$head`, so a project that writes
   * its own feed link keeps it — the same "author wins" rule every auto-injected entry follows.
   */
  /*
   * The registration script. Byte-identical on every page, so a strict `script-src` needs exactly
   * one hash for it (§14.3.1) — and it is only emitted when a worker actually exists, since a
   * tombstone must not be registered by the page that is trying to get rid of it.
   */
  const swConfig = normalizeServiceWorker(projectConfig.serviceWorker);
  const swHead: JxHeadEntry[] =
    swConfig === null || swConfig === false
      ? []
      : [{ tagName: "script", textContent: registrationScript(swConfig.scope ?? "/", basePath) }];

  const resolvedSiteHead = [
    // The manifest link and theme colour are first-party and unconditional once declared, so they
    // Sit with the extension contributions: below the project's own $head, which still wins.
    ...manifestHeadEntries(projectConfig),
    ...swHead,
    ...extensionHead,
    ...resolveHeadBareSpecifiers(projectConfig.$head ?? [], rewriteNpmAsset),
  ];

  /*
   * The origin the page is served from and its path there. Under `origin` routing that is its
   * locale's origin and the route without its prefix (§13.8), so the canonical link and `og:url`
   * name the URL a reader actually reaches; under every other mode it is `url` and the route.
   */
  const published = publishedRoute(route.urlPattern, locale.i18n);
  const pageSiteUrl = published?.origin ?? projectConfig.url;
  const servedPath = published?.path ?? route.urlPattern;

  // Merge $head from site + layout + page
  const mergedHeadBase = mergeHead(resolvedSiteHead, resolvedLayoutHead, resolvedPageHead, {
    title,
    charset: projectConfig.defaults.charset ?? DEFAULT_CHARSET,
    siteName: projectConfig.name,
    siteUrl: pageSiteUrl,
    /*
     * Alternates name a page's translations. The not-found page has none to name: under `origin`
     * routing each locale's 404 is one of a set, but none is served at a URL of its own (§13.8), so
     * every alternate would point at a page that answers 404.
     */
    ...(locale.alternates.length > 0 &&
      !isNotFoundRoute(servedPath) && { alternates: locale.alternates }),
    /*
     * The canonical link and og:url name the URL the host answers with the page: the route as
     * `build.trailingSlash` serves it. The not-found page gets neither, since the URL it answers at
     * is whatever the visitor mistyped.
     */
    ...(!isNotFoundRoute(servedPath) && {
      pageUrl: servedRoute(servedPath, projectConfig.build.trailingSlash),
    }),
  });
  /* SAFETY: `loadProjectConfig` spreads its `images` defaults (optimize, widths, formats, quality,
     sizes, lazyLoad, socialWidth) under the author's block, so every member the optimizer's config
     requires is present. */
  const imageConfig = projectConfig.images as ImageConfig;
  // A social image too large for crawlers is resized, and its size stated (§8.4.4).
  const sizedHead = await withSocialImage(mergedHeadBase, {
    images: { cache: imageCache, config: imageConfig, metaCache: imageMetaCache ?? undefined },
    mounts: assetMounts,
    projectRoot,
    siteUrl: pageSiteUrl,
    stores,
  });
  const mergedHead = withAbsoluteImages(sizedHead, pageSiteUrl);

  // Merge project-level $media into the layout document so responsive queries are available
  if (projectConfig.$media) {
    layoutDoc.$media = { ...projectConfig.$media, ...layoutDoc.$media };
  }

  // The variant pass writes `width` and `height`; this keeps them from becoming a used height.
  // Spliced before the script below, so the script still precedes the page's first `<style>`.
  if (imageConfig.optimize) {
    mergedHead.splice(2, 0, { tagName: "style", textContent: SIZED_IMAGE_CSS });
  }

  // Declaring a pure color-scheme query opts the page into the forced-scheme contract: restore
  // The visitor's persisted scheme before first paint (spec §9.5). Injected after the
  // Charset/viewport defaults and ahead of every preserved <style> block.
  if (Object.values(layoutDoc.$media ?? {}).some((q) => pureSchemeOf(String(q)) !== null)) {
    mergedHead.splice(2, 0, { tagName: "script", textContent: colorSchemePrePaintScript() });
  }

  /*
   * Responsive images. This runs whether or not `images.optimize` is on: the loading pass inside
   * it is governed by `images.lazyLoad`, and declining to generate variants for an image says
   * nothing about when the browser should fetch it.
   */
  await transformImageNodes(
    layoutDoc,
    imageConfig,
    projectRoot,
    imageCache,
    imageMetaCache ?? undefined,
    assetMounts,
    stores,
  );
  // The rest of what the document names, before it is compiled: the page's module says the same.
  await stores?.media.publishDocument(layoutDoc, stores.document);

  /*
   * The styles of slotted children, collected only now. The image pass turns a styled `<img>` into
   * a `<picture>` holding it and gives an image its focal point, so a handle minted before it named
   * the wrapper, and a rule written before it lacked the `object-position`.
   */
  const slotRules: string[] = [];
  const slotCounter = { n: 0 };
  for (const child of slotStyled) {
    collectStyles(child, slotRules, slotMedia, "", slotCounter, "jxs");
  }

  // Compile the document using the existing compiler
  const compileOptions: CompileOptions = {
    caseModules,
    lang: language.lang,
    prePaintScheme: false, // Injected via the merged <head> above, not the target template
    projectStyle: projectConfig.style ?? null,
    /*
     * The page's own module is JavaScript the page loads, like a component: the page
     * rewrite does not read it, so its `/assets/` imports are re-rooted on the site base here.
     */
    /* A `timing: "client"` external class the page still holds after resolution and lowering: its
       module is bundled under `/assets/`, and the page's module imports it (compiler.md §3). */
    resolveClass: (def: JxPrototypeDef) =>
      withBase(basePath, deliverClass(def, dirname(route.sourcePath), layoutDoc.imports ?? {})),
    rewriteSrc: (specifier: string) =>
      withBase(basePath, rewriteSidecarSrc(specifier, dirname(route.sourcePath))),
    /*
     * The page-template tiers emit their own import map, and `injectComponentScripts` sees a map
     * already present and declines to add its own, so both halves have to name the same URLs. The
     * whole map, prefix keys included: a compiled module imports lit subpaths (a keyed list's
     * `repeat`), and a page map holding only the two exact keys left those unresolvable on exactly
     * the pages that write their own map (site-architecture.md §8.7).
     */
    runtimeImports,
    ...pageModule,
    // The page's own module calls the worker's routes, under the same base the worker registers.
    serverBaseUrl: serverRoutePrefix(basePath),
    title,
    dropInertModule: true,
  };
  const result = await compile(layoutDoc, compileOptions);

  // Inject CSS rules collected from component slot content
  if (slotRules.length > 0) {
    const slotStyle = `<style>\n${escapeStyleText(slotRules.join("\n"))}\n</style>\n</head>`;
    result.html = result.html.replace("</head>", literalReplacement(slotStyle));
  }

  // Post-process: inject merged <head> content into the compiled HTML
  result.html = injectHead(result.html, mergedHead, language);

  /*
   * Inject <script type="module"> for npm $elements (cherry-picked component imports).
   *
   * BOTH documents, because `$elements` is legal on either and `resolveLayout` does not merge the
   * page's into the layout's. Reading only the layout dropped every bare specifier a PAGE declared:
   * the page still rendered `<sl-card>` and friends into the markup, nothing imported the modules
   * that define them, and the result was a page of inert unknown elements with no error anywhere.
   * A local `./x.json` element never hit this, because those are registered through `componentDefs`
   * on a different path — which is why the failure looked component-specific rather than general.
   */
  /*
   * Deliberately the original predicate, not the stricter module-level `isBareSpecifier`: this fix
   * is about WHERE entries are read from, and narrowing WHICH ones count would silently drop an
   * absolute-URL `$element` that reaches this path today.
   */
  const isNpmElementEntry = (e: JxElement | string): e is string =>
    typeof e === "string" && !e.startsWith("./") && !e.startsWith("../");
  const npmElements = [
    ...new Set(
      [
        ...(layoutDoc.$elements ?? []),
        // Every layout in the chain: resolution keeps only the outermost layout's entries.
        ...layoutLevels.flatMap((level) => level.doc.$elements ?? []),
        ...(pageDoc.$elements ?? []),
      ].filter((e) => isNpmElementEntry(e)),
    ),
  ];
  if (npmElements.length > 0) {
    result.html = injectNpmElementScripts(result.html, registerElementBundle(npmElements));
  }

  return {
    doc: layoutDoc,
    // A page opts out of the sitemap by setting `$sitemap: false`.
    excludeFromSitemap: pageDoc.$sitemap === false,
    files: result.files,
    html: result.html,
    liveInstanceTags: [...liveInstanceTags],
    liveTags,
    /*
     * Reported rather than warned about here: a mistyped `rel` almost always lives in the site or
     * layout `$head`, which means it is on every page, and the caller is the only scope that can
     * say it once instead of four hundred times.
     */
    unregisteredRelations: unregisteredHeadRelations(mergedHead),
    /* Over the authored arrays, not the resolved ones: the extension, manifest and service-worker
       entries are generated, and a flat key the author wrote is what the warning is for. */
    unrenderedHeadMaterial: unrenderedHeadWarnings([
      ...(projectConfig.$head ?? []),
      ...layoutHead,
      ...pageHead,
    ]),
    serverEntries,
  };
}

/**
 * What the generated worker imports a mount or connector class from: the block's `module`, a bare
 * specifier resolved from the project root, or else the class's own module (spec.md §22.7) by its
 * `jx-script:` specifier, which the worker bundle's document-scripts plugin answers. `null` when
 * the class has neither.
 *
 * @param entry - The class.
 * @param module - The block's `module`, as written.
 */
function workerModule(entry: FormatEntry, module: string | undefined): string | null {
  if (isString(module) && module !== "") {
    return module;
  }
  const impl = classImplementation({ ...entry.classDef }, entry.classPath);
  return impl?.kind === "own" ? impl.specifier : null;
}

/**
 * Build the mount + connector specs for the generated worker (specs/extensions.md §11–§12).
 *
 * Mount options inline the extension-contributed sections from project.json — identifiers only,
 * never secrets (§13). Connector classes are included when any section entry, or any state entry a
 * mount serves, names their `connector.provider`; the import specifier comes from the descriptor's
 * `connector.module`.
 *
 * Runs at step 1c of `buildSite`, before `dist/` is cleaned, so a missing import specifier leaves
 * the previous build in place. Specifiers resolve from the project root when the worker is bundled
 * (`bundleWorkerSource`).
 *
 * @param {FormatEntry[]} activeMounts - Server-mount classes with active sections
 * @param {ExtensionRegistry} registry
 * @param {ProjectConfig} projectConfig
 * @param {StateClassEntries} stateEntries - Every entry of a class a mount lists in `stateClasses`
 * @returns {WorkerMountSpecs}
 */
function buildMountSpecs(
  activeMounts: FormatEntry[],
  registry: ExtensionRegistry,
  projectConfig: ProjectConfig,
  stateEntries: StateClassEntries,
): WorkerMountSpecs {
  if (activeMounts.length === 0) {
    return { connectors: [], mounts: [] };
  }
  const base = siteBasePath(projectConfig.url);

  const sections: Record<string, ProjectConfig[string]> = {};
  for (const contribution of registry.projectContributions()) {
    const { key } = contribution.project!;
    if (key in projectConfig) {
      sections[key] = projectConfig[key];
    }
  }

  const usedProviders = new Set<string>();
  const mounts: SiteMountSpec[] = activeMounts.map((entry) => {
    const server = entry.server!;
    const className = entry.classDef.title ?? entry.name;
    const module = workerModule(entry, server.module);
    if (module === null) {
      throw new Error(
        `Extension class "${entry.name}" mounts ${server.basePath} but declares no server.module, ` +
          `the import specifier (resolved from the project root) a deployable worker imports ` +
          `"${className}" from, and carries no module of its own (spec.md §22.7). The dev ` +
          `server's $implementation is not used for a build.`,
      );
    }
    /* Both are request paths in the deployed worker: the route it registers, and the prefix the
       mount strips to find its own sub-path. They must carry the same base or the handler would
       answer a URL and then mis-read it. */
    const mountBase = withBase(base, server.basePath);
    // The state entries it serves, inlined as written: configuration and env names (§11.2).
    const options: SiteMountSpec["options"] = { basePath: mountBase, sections };
    if (server.stateClasses !== undefined && server.stateClasses.length > 0) {
      const entries = entriesFor(stateEntries, server.stateClasses);
      options.entries = entries;
      // An entry naming a `provider` marks it for import, as a section entry does (§12).
      for (const stateEntry of Object.values(entries)) {
        if (isString(stateEntry.provider)) {
          usedProviders.add(stateEntry.provider);
        }
      }
    }
    return { basePath: mountBase, className, module, options, order: server.order ?? 100 };
  });

  // Used providers: any section entry object carrying a string `provider` field (the connector
  // Vocabulary, §12) marks that provider's class for import.
  for (const value of Object.values(sections)) {
    if (!isJsonObject(value)) {
      continue;
    }
    for (const sectionEntry of Object.values(value)) {
      const provider = isJsonObject(sectionEntry) ? sectionEntry.provider : undefined;
      if (isString(provider)) {
        usedProviders.add(provider);
      }
    }
  }

  const connectors: SiteConnectorSpec[] = [];
  for (const entry of registry.connectors()) {
    const provider = String(entry.connector!.provider);
    // A store is read by the build and the authoring hosts; no mount opens one (§8.7).
    if (!usedProviders.has(provider) || entry.connector?.kind === "storage") {
      continue;
    }
    const module = workerModule(entry, entry.connector!.module);
    if (module === null) {
      throw new Error(
        `Connector class "${entry.name}": connector.module (a bare import specifier), or a ` +
          `module of the class's own (spec.md §22.7), is required to generate a deployable worker`,
      );
    }
    connectors.push({
      className: entry.classDef.title ?? entry.name,
      module,
      provider,
    });
  }

  return { connectors, mounts };
}

/**
 * Attach each mount's `references`: the entries of the file-based sections its own section, or a
 * state entry it serves, points at (specs/relationships.md §2), built from the step-3b loaded
 * sections. A deployed worker has no content directory, so this snapshot is how `?include=` reaches
 * content. A mount whose section holds no pointer keeps its options as they were.
 *
 * @param {SiteMountSpec[]} mounts - Specs from {@link buildMountSpecs}, one per active mount
 * @param {FormatEntry[]} activeMounts - The classes those specs were built from, in the same order
 * @param {ProjectConfig} projectConfig
 * @param {ProjectSections} sections - Extension-loaded project sections
 * @param {(message: string) => void} log
 * @returns {SiteMountSpec[]}
 */
function attachReferenceViews(
  mounts: SiteMountSpec[],
  activeMounts: FormatEntry[],
  projectConfig: ProjectConfig,
  sections: ProjectSections,
  log: (message: string) => void,
): SiteMountSpec[] {
  return mounts.map((spec) => {
    const key = activeMounts.find(
      (entry) => (entry.classDef.title ?? entry.name) === spec.className,
    )?.project?.key;
    // The state entries it serves point into content the same way its section does (§11.2).
    const targets = relationshipTargets([
      key === undefined ? null : (projectConfig[key] ?? null),
      spec.options.entries ?? null,
    ]);
    const view = buildReferenceView(targets, sections, projectConfig);
    const named = targets.filter(({ name, section }) => view[section]?.[name] !== undefined);
    if (named.length === 0) {
      return spec;
    }
    log(
      `  Inlined referenced entries: ${named
        .map(({ name, section }) => `${section}/${name} (${view[section]![name]!.length})`)
        .join(", ")}`,
    );
    return { ...spec, options: { ...spec.options, references: view } };
  });
}

/** What the generated worker imports and mounts, as `buildMountSpecs` derives it. */
interface WorkerMountSpecs {
  mounts: SiteMountSpec[];
  connectors: SiteConnectorSpec[];
}

/**
 * Gather every extension's `<head>` contribution, once, before the first page is built.
 *
 * Separate from `emit` because the two answer different questions at different times: `emit`
 * derives files from loaded content long after every page was written, while this derives entries
 * from CONFIGURATION and must run first. Gated like every other section capability — a class only
 * contributes when the project declares a non-empty value for its section key.
 */
async function collectExtensionHead(
  registry: ExtensionRegistry,
  projectConfig: ProjectConfig,
  projectRoot: string,
): Promise<JxHeadEntry[]> {
  const out: JxHeadEntry[] = [];
  for (const entry of registry.headProviders()) {
    const key = entry.project?.key;
    const sectionValue = key === undefined ? null : projectConfig[key];
    if (!sectionOwnerActive(entry, projectConfig)) {
      continue;
    }
    try {
      const contributed = await entry.call("head", sectionValue ?? null, {
        env: projectEnv(projectRoot),
        projectConfig,
        root: projectRoot,
      });
      out.push(...(contributed ?? []));
    } catch (error) {
      console.warn(`${entry.name} head capability failed: ${errorMessage(error)}`);
    }
  }
  return out;
}

/**
 * Resolve template strings anywhere inside a structured data block (a JSON-LD `textContent`).
 *
 * @param {JsonValue} value
 * @param {JxScope} scope
 * @returns {JsonValue}
 */
function resolveTemplatesDeep(value: JsonValue, scope: JxScope): JsonValue {
  if (Array.isArray(value)) {
    return value.map((v) => resolveTemplatesDeep(v, scope));
  }
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, resolveTemplatesDeep(v, scope)]),
    );
  }
  if (isTemplateString(value)) {
    /* SAFETY: the block is JSON that `renderHead` serializes with JSON.stringify, and the result
       takes the place of the string it was written as, so it is serialized exactly as a value
       authored at that position would be. */
    return (evaluateStaticTemplate(value, scope) ?? value) as JsonValue;
  }
  return value;
}

/**
 * The `$head` entries that have something to say: a tag whose content or address is a field the
 * entry lacks is not written (compiler.md §8.1).
 */
function writtenHead(
  headEntries: JxHeadEntry[],
  scope: JxScope,
  buildResolved: ReadonlySet<string>,
): JxHeadEntry[] {
  return headEntries.filter(
    (entry) =>
      !isNonNullObject(entry) ||
      !Object.entries(entry.attributes ?? {}).some(
        ([name, value]) =>
          (name === "content" || URL_NAMES.has(name)) &&
          isTemplateString(value) &&
          readsMissingBuildValue(value, scope, buildResolved, true),
      ),
  );
}

/**
 * Resolve template strings in $head entries against the compiled scope.
 *
 * @param {JxHeadEntry[]} headEntries
 * @param {JxScope} scope
 * @returns {JxHeadEntry[]}
 */
function resolveHeadTemplates(headEntries: JxHeadEntry[], scope: JxScope) {
  return headEntries.map((entry: JxHeadEntry) => {
    // A document's `$head` is authored JSON, so a member is not guaranteed to be an entry object.
    if (!isNonNullObject(entry)) {
      return entry;
    }
    const resolved = { ...entry };
    if (resolved.attributes) {
      resolved.attributes = { ...resolved.attributes };
      for (const [k, v] of Object.entries(resolved.attributes)) {
        if (isTemplateString(v)) {
          /* SAFETY: the result replaces the attribute value it was written as, and `renderHead`
             writes every attribute value other than `true` through `String()`. */
          resolved.attributes[k] =
            (evaluateStaticTemplate(v, scope) as string | boolean | null) ?? v;
        }
      }
    }
    // A script's code is not a template (spec.md §23.2); a data block's text still is.
    if (isTemplateString(resolved.textContent) && scriptCode(resolved) === null) {
      /* SAFETY: the result replaces the text it was written as, and `renderHead` interpolates a
         non-object `textContent` into the markup as text (an object one is serialized as JSON). */
      resolved.textContent =
        (evaluateStaticTemplate(resolved.textContent, scope) as string | null) ??
        resolved.textContent;
    } else if (isNonNullObject(resolved.textContent)) {
      /*
       * A structured data block (§8.5): templates inside it resolve too, or a JSON-LD object could
       * never reference the page it describes.
       *
       * SAFETY: `resolveTemplatesDeep` keeps a container's shape (an object resolves to an object,
       * an array to an array, and JSON-LD admits either at the top), and `renderHead` serializes
       * any object `textContent` with JSON.stringify.
       */
      resolved.textContent = resolveTemplatesDeep(resolved.textContent, scope) as JsonObject;
    }
    return resolved;
  });
}

/**
 * Resolve bare npm specifiers in $head entry attributes (href, src) to their copied `/assets/` URL.
 *
 * `"@shoelace-style/shoelace/dist/themes/light.css"` →
 * `"/assets/shoelace-style-shoelace-dist-themes-light.css"`.
 *
 * @param {JxHeadEntry[]} headEntries
 * @param {(specifier: string) => string} rewrite
 * @returns {JxHeadEntry[]}
 */
function resolveHeadBareSpecifiers(
  headEntries: JxHeadEntry[],
  rewrite: (specifier: string) => string,
) {
  return headEntries.map((entry: JxHeadEntry) => {
    // Authored JSON, as in `resolveHeadTemplates`: a member is not guaranteed to be an object.
    if (!isNonNullObject(entry) || !entry.attributes) {
      return entry;
    }
    const resolved = { ...entry, attributes: { ...entry.attributes } };
    for (const key of ["href", "src"]) {
      const val = resolved.attributes[key];
      if (isString(val) && isBareSpecifier(val)) {
        resolved.attributes[key] = rewrite(val);
      }
    }
    return resolved;
  });
}

/**
 * Check if a string is a bare npm specifier (not a relative/absolute path or URL).
 *
 * @param {string} s
 * @returns {boolean}
 */
function isBareSpecifier(s: string) {
  return (
    !s.startsWith("/") &&
    !s.startsWith("./") &&
    !s.startsWith("../") &&
    !s.startsWith("http") &&
    !s.startsWith("data:")
  );
}

/**
 * The resolved value of a text template that still contains `${`, as escaped `innerHTML`.
 *
 * A template's result is data: an excerpt, a heading, a title. When that data itself holds `${` (a
 * note that explains template syntax) it is text to show, and left as `textContent` the compile
 * phase would read it as a template a second time, bind it to an expression that throws or renders
 * nothing, and the words would be gone. The same entity spelling the `innerHTML` resolution below
 * uses keeps it text.
 *
 * @param {string} resolved
 * @returns {string}
 */
function inertTextHtml(resolved: string): string {
  return escapeHtml(resolved).replaceAll("${", "&#36;{");
}

/**
 * A resolved attribute, prop or style value with any `${` in it split by a zero-width space. An
 * entity cannot be written into one, and a value that kept the sequence would be evaluated as a
 * template again. A value that is not a string holds no template and is answered as it is.
 *
 * @param {Value} resolved
 * @returns {Value | string}
 */
function inertValue<Value>(resolved: Value): Value | string {
  return isString(resolved) ? resolved.replaceAll("${", "$\u200B{") : resolved;
}

/**
 * What a resolved template text child becomes, or `null` to keep the template (compiler.md §2.2). A
 * string, number or boolean is substituted, and `null` and `undefined` keep the template, as
 * `textContent`'s fallback does.
 *
 * Any other value keeps it too, outside a row or when the template names only state. One that names
 * the row of an expanded list cannot be kept, because the page's module has no row to read: an
 * array is spliced in (spec.md §8.4), and anything else is written as `textContent` writes it.
 *
 * @param {string} template
 * @param {JxScope[string]} value - What the template evaluated to
 * @param {JxScope} scope - Holds `$map` inside a row, and only there
 * @returns {(JxElement | string)[] | null}
 */
function textChildren(
  template: string,
  value: JxScope[string],
  scope: JxScope,
): (JxElement | string)[] | null {
  // The result is data, so a `${` in it is not a template.
  if (isString(value) || isNumber(value) || isBoolean(value)) {
    return markLiteral([String(value)]);
  }
  if (
    value === null ||
    value === undefined ||
    !isNonNullObject(scope.$map) ||
    !namesRow(templateBody(template))
  ) {
    return null;
  }
  if (Array.isArray(value)) {
    /* SAFETY: a child template that yields an array stands for the children it splices in, which
       are content: `markLiteral` keeps every template in them text. */
    return markLiteral(value as (JxElement | string)[]);
  }
  try {
    return markLiteral([`${value}`]);
  } catch {
    // A symbol, or an object with no usable `toString`, has no text to write.
    return [];
  }
}

/**
 * Deep-clone a map template, resolving template strings and $ref values against the given scope. A
 * template text child resolves per item like every other position.
 *
 * @param {JxElement} template
 * @param {JxScope} scope
 * @returns {JxElement}
 */
function expandMapTemplate(template: JxElement, scope: JxScope): JxElement {
  // A map template is authored JSON, so a child reached by recursion may not be an object. Spliced
  // Content is data (spec.md §8.4) and is kept as it stands.
  if (!isNonNullObject(template) || isLiteralNode(template)) {
    return template;
  }
  const node: JxElement = {};
  for (const [k, v] of Object.entries(template)) {
    // Each branch reads `template[k]` through its declared member, which is the same value as `v`.
    if (k === "children" && Array.isArray(template.children)) {
      node.children = template.children.flatMap((child) => {
        if (isString(child)) {
          if (!isTemplateString(child)) {
            return [child];
          }
          const row = evaluateMapTemplate(child, scope);
          return row.absent ? [] : (textChildren(child, row.value, scope) ?? [child]);
        }
        return [expandMapTemplate(child, scope)];
      });
    } else if (k === "style" && isNonNullObject(template.style)) {
      node.style = expandRowStyle(template.style, scope);
    } else if (k === "attributes" && isNonNullObject(template.attributes)) {
      const attrs = { ...template.attributes };
      for (const [ak, av] of Object.entries(attrs)) {
        /* SAFETY: a row template is authored JSON, so each of its members is a document value. */
        const bound = readRowRef(av as JxDocumentValue, scope);
        if (!bound.kept) {
          if (bound.value === undefined) {
            delete attrs[ak];
          } else {
            attrs[ak] = inertValue(bound.value);
          }
        } else if (isTemplateString(av)) {
          const row = evaluateMapTemplate(av, scope);
          if (row.absent) {
            delete attrs[ak];
            continue;
          }
          /* SAFETY: the result replaces the attribute value it was written as, and the compile
             targets write attribute values into markup as their string form. */
          const resolved = row.value as JxAttributeValue | undefined;
          attrs[ak] = inertValue(resolved) ?? av;
        }
      }
      node.attributes = attrs;
    } else if (k === "$props" && isNonNullObject(template.$props)) {
      const props = { ...template.$props };
      for (const [pk, pv] of Object.entries(props)) {
        if (isRef(pv) && pv.$ref.startsWith("$map/")) {
          // The row exists only at build time, so its pointer resolves here like its templates.
          /* SAFETY: as below, a prop leaves the build only as JSON, so the row value is one. */
          props[pk] = (cloneValue(resolveRefValue(pv.$ref, scope)) ?? null) as JsonValue;
        } else if (isTemplateString(pv)) {
          const row = evaluateMapTemplate(pv, scope);
          /* SAFETY: props leave the build only as JSON (`expandComponents` writes them into
             `data-jx-props` with JSON.stringify), so a result is serialized exactly as a value
             authored at that prop would be. */
          const resolved = row.value as JsonValue | undefined;
          // A template that threw is kept; one that finds nothing passes null.
          props[pk] = row.absent || resolved === undefined ? null : (inertValue(resolved) ?? pv);
        }
      }
      node.$props = props;
    } else if (isTemplateString(v) && !(k === "textContent" && scriptCode(template) !== null)) {
      // A script's code is not a template (spec.md §23.2), so it is copied as it stands.
      const { absent, value: resolved } = evaluateMapTemplate(v, scope);
      if (absent) {
        continue;
      }
      if (k === "textContent" && isString(resolved) && resolved.includes("${")) {
        node.innerHTML = inertTextHtml(resolved);
      } else {
        /* SAFETY: the result takes the place of the template string at the same key, which is the
           substitution a map template asks for; a member the compile targets emit as text or an
           attribute is interpolated there as its string form. */
        node[k] = (resolved ?? v) as JxElement[string];
      }
    } else {
      const bound =
        /* SAFETY: a row template is authored JSON, so each of its members is a document value. */
        k === "$switch" ? { kept: true as const } : readRowRef(v as JxDocumentValue, scope);
      if (bound.kept) {
        node[k] = v;
      } else if (k === "textContent" && isString(bound.value) && bound.value.includes("${")) {
        node.innerHTML = inertTextHtml(bound.value);
      } else if (bound.value !== undefined) {
        /* SAFETY: a scalar read off the row takes the place of the pointer at the same key, as a
           row template's substitution does. */
        node[k] = inertValue(bound.value) as JxElement[string];
      }
    }
  }
  return node;
}

/**
 * A copy of a row's style with every value that names the row resolved against it, at every depth:
 * the row's scope exists only while the build expands the list, so no later stage could resolve
 * one. A value the row lacks is removed and one that does not resolve keeps its source. A
 * declaration-body at-rule and `@keyframes` are left as written, as the style pass reads neither
 * from an element (spec.md §9.2). Inside a nested block, a resolved value holding `<` is left out:
 * it is not text a declaration block carries.
 *
 * @param {JxStyle} style
 * @param {JxScope} scope - The row's scope
 * @param {boolean} [nested] - Inside a selector or at-rule block
 * @returns {JxStyle}
 */
function expandRowStyle(style: JxStyle, scope: JxScope, nested = false): JxStyle {
  /* SAFETY: a row template is authored JSON, so each member of its style is a document value. */
  const members = style as Record<string, JxDocumentValue>;
  const out: Record<string, JxDocumentValue> = {};
  for (const [key, value] of Object.entries(members)) {
    if (isDeclarationAtRule(key) || isKeyframesAtRule(key)) {
      out[key] = value;
      continue;
    }
    const bound = readRowRef(value, scope);
    if (!bound.kept) {
      if (bound.value !== undefined && !(nested && String(bound.value).includes("<"))) {
        /* SAFETY: `readRowRef` returns only text, numbers and booleans. */
        out[key] = inertValue(bound.value) as JxDocumentValue;
      }
    } else if (isTemplateString(value)) {
      const row = evaluateMapTemplate(value, scope);
      if (!row.absent && !(nested && String(row.value).includes("<"))) {
        /* SAFETY: template evaluation yields a substituted scalar for the declaration it was
           written as, and the style compilers interpolate declaration values into CSS text. */
        out[key] = (inertValue(row.value) as JxDocumentValue | null) ?? value;
      }
    } else if (isNonNullObject(value) && !isRef(value) && !Array.isArray(value)) {
      /* SAFETY: a non-ref object inside a style is a nested selector or at-rule block. */
      out[key] = expandRowStyle(value as JxStyle, scope, true) as JxDocumentValue;
    } else {
      out[key] = value;
    }
  }
  /* SAFETY: every key is `style`'s own, and each value is the authored one or its substitution. */
  return out as JxStyle;
}

/** What one row template came to: its value, and whether the row lacks what it reads. */
interface RowRead {
  absent: boolean;
  value: JxScope[string];
}

/** Stands for a row name in {@link namesRow}; the spelling is one no document would write. */
const ROW_MARK = "__jxRowRead";

/** Every row of a list runs the same bodies, and one transform costs about half a millisecond. */
const rowNaming = new Map<string, boolean>();

/**
 * Whether an expression names the row anywhere, in a branch taken or not. esbuild's `define`
 * replaces only unbound references, so a string's words and a callback's own `item` are left out.
 *
 * @param body - A `return` statement, as the evaluator compiles it
 */
function namesRow(body: string): boolean {
  const known = rowNaming.get(body);
  if (known !== undefined) {
    return known;
  }
  /* SAFETY: the module `require` returns is the package the type import names. It is loaded here,
     not at the top, so a build with no row template never loads esbuild's native binary. */
  const { transformSync } = createRequire(import.meta.url)("esbuild") as typeof Esbuild;
  const { code } = transformSync(`function row() { ${body} }`, {
    define: { $map: ROW_MARK, index: ROW_MARK, item: ROW_MARK, "state.$map": ROW_MARK },
  });
  const named = code.includes(ROW_MARK);
  rowNaming.set(body, named);
  return named;
}

/** The function body a template string is compiled as: its one expression, or the whole text. */
function templateBody(template: string): string {
  return isSingleExpression(template)
    ? `return (${template.slice(2, -1)})`
    : `return \`${template}\``;
}

/**
 * Evaluate a template string in the context of a mapped array item. Exposes `item`, `index`,
 * `state`, and `$map` as local variables.
 *
 * `absent` says the template names the row and came to nothing. The page's module never has a row
 * of a list the build expanded, so leaving that template in place would throw when it ran; the
 * caller writes nothing. A template that throws, or names only state, is not absent.
 *
 * @param {string} str
 * @param {JxScope} scope
 * @returns The value (null when the expression throws) and whether the row lacks it
 */
function evaluateMapTemplate(str: string, scope: JxScope): RowRead {
  const body = templateBody(str);
  try {
    /* SAFETY: `new Function` compiles exactly the four named parameters, and its body returns one
       expression's value, which may be any scope value. */
    const fn = new Function("state", "$map", "index", "item", body) as (
      ...args: JxScope[string][]
    ) => JxScope[string];
    const frame = scope.$map;
    const value = fn(
      scope,
      frame,
      isNonNullObject(frame) && "index" in frame ? frame.index : undefined,
      isNonNullObject(frame) && "item" in frame ? frame.item : undefined,
    );
    return { absent: (value === null || value === undefined) && namesRow(body), value };
  } catch {
    return { absent: false, value: null };
  }
}

/** One expression that only reads a path of names and indexes off `state`, `$site` or `$page`. */
const BUILD_PATH =
  /^\$\{\s*((?:state\.([A-Za-z_$][\w$]*)|\$site|\$page)(?:\??\.[A-Za-z_$][\w$]*|\[\d+\])*)\s*\}$/;

/**
 * Whether a template reads a build-resolved value that is not there: a field an entry leaves out,
 * or writes with no value (compiler.md §8.1). Nothing is written for it and nothing stays bound.
 * Anything else that resolves to nothing keeps its template, for the page's module to answer.
 *
 * @param {string} template
 * @param {JxScope} scope
 * @param {ReadonlySet<string>} buildResolved - See {@link buildResolvedStateKeys}
 * @returns {boolean}
 */
function readsMissingBuildValue(
  template: string,
  scope: JxScope,
  buildResolved: ReadonlySet<string>,
  emptyToo = false,
): boolean {
  const [, path, key] = BUILD_PATH.exec(template) ?? [];
  if (path === undefined || (key !== undefined && !buildResolved.has(key))) {
    return false;
  }
  // A field under a reference or group the entry leaves out is as absent as the parent.
  const read = path.replaceAll(/(?<!\?)\./g, "?.").replaceAll(/(?<!\?\.)\[/g, "?.[");
  // An address written empty is no address: `src=""` asks for the page itself.
  const test = emptyToo ? `((${read}) ?? "") === ""` : `(${read}) == null`;
  // `true` only when the read succeeded: a throw or a runtime-only entry evaluates to `null`.
  return evaluateStaticTemplate(`\${${test}}`, scope) === true;
}

/** The properties and attributes that hold an address. */
const URL_NAMES = new Set(["href", "poster", "src", "srcset"]);

/**
 * Recursively resolve template strings in a document tree against a scope. Mutates the document in
 * place — evaluates ${...} in innerHTML, textContent, style values, attribute values, and text
 * children (compiler.md §2.2).
 *
 * @param {JxElement | string} node
 * @param {JxScope} scope
 * @param {ReadonlySet<string>} buildResolved - See {@link buildResolvedStateKeys}
 */
function resolveDocTemplates(
  node: JxElement | string,
  scope: JxScope,
  buildResolved: ReadonlySet<string>,
) {
  // Children are authored JSON, so a member reached by recursion may be neither node nor string.
  // Spliced content is data, never a template (spec.md §8.4).
  if (!isNonNullObject(node) || isLiteralNode(node)) {
    return;
  }

  if (
    isTemplateString(node.innerHTML) &&
    readsMissingBuildValue(node.innerHTML, scope, buildResolved)
  ) {
    delete node.innerHTML;
  }
  if (isTemplateString(node.innerHTML)) {
    const resolved = evaluateStaticTemplate(node.innerHTML, scope);
    if (resolved != null) {
      // Encode any remaining `${` as HTML entities so the compile phase won't
      // Re-interpret them as template expressions. After resolution, any `${` in the
      // Result is literal content (e.g., code examples), not an intentional template.
      node.innerHTML = String(resolved).replaceAll("${", "&#36;{");
    }
  }
  /* An element property (`src`, `href`, `textContent`) there is no value for is not written. */
  for (const [k, v] of Object.entries(node)) {
    if (
      (k === "textContent" ? scriptCode(node) === null : !RESERVED_KEYS.has(k)) &&
      !k.startsWith("$") &&
      !k.startsWith("on") &&
      isTemplateString(v) &&
      readsMissingBuildValue(v, scope, buildResolved, URL_NAMES.has(k))
    ) {
      Reflect.deleteProperty(node, k);
    }
  }
  const text = node.textContent;
  // A script's code is not a template (spec.md §23.2): its `${` is JavaScript's.
  if (isTemplateString(text) && scriptCode(node) === null) {
    const resolved = evaluateStaticTemplate(text, scope);
    if (isString(resolved) && resolved.includes("${")) {
      // The resolved value is data (an excerpt, a heading, a title) that happens to contain `${`, not
      // A template. Left as `textContent` the compile phase would read it as one again and bind it
      // To an expression that throws or renders nothing, so it stays text as escaped `innerHTML`.
      node.innerHTML = inertTextHtml(resolved);
      delete node.textContent;
    } else {
      /* SAFETY: the result is the text the template stands for, and the compile targets
         interpolate `textContent` into the markup, so a non-string result renders as its string
         form. */
      node.textContent = (resolved as string | null) ?? text;
    }
  }
  if (isNonNullObject(node.style)) {
    for (const [k, v] of Object.entries(node.style)) {
      if (isTemplateString(v)) {
        /* SAFETY: the result replaces the declaration value it was written as, and the page style
           pass interpolates declaration values into CSS text. */
        const resolved = evaluateStaticTemplate(v, scope) as string | number | JxStyle | undefined;
        node.style[k] = inertValue(resolved) ?? v;
      }
    }
  }
  if (isNonNullObject(node.attributes)) {
    for (const [k, v] of Object.entries(node.attributes)) {
      if (
        isTemplateString(v) &&
        readsMissingBuildValue(v, scope, buildResolved, URL_NAMES.has(k))
      ) {
        delete node.attributes[k];
      } else if (isTemplateString(v)) {
        /* SAFETY: the result replaces the attribute value it was written as, and the compile
           targets write attribute values into markup as their string form. */
        const resolved = evaluateStaticTemplate(v, scope) as JxAttributeValue | null;
        // A resolved value is data: a `${` left in it must not become a template a second time.
        node.attributes[k] = inertValue(resolved) ?? v;
      }
    }
  }
  if (isNonNullObject(node.$props)) {
    const props = node.$props;
    for (const [k, v] of Object.entries(props)) {
      if (isTemplateString(v)) {
        /* SAFETY: props leave the build only as JSON (`expandComponents` writes them into
           `data-jx-props` with JSON.stringify), so a result is serialized exactly as a value
           authored at that prop would be. */
        const resolved = evaluateStaticTemplate(v, scope) as JsonValue | null;
        props[k] = readsMissingBuildValue(v, scope, buildResolved)
          ? null
          : (inertValue(resolved) ?? v);
      }
    }
  }
  const rawChildren = node.children;
  // Legacy whole-children repeater: expand the items into the node's static children.
  // `expandMappedArrayStatic` answers `null` for a list the client must keep: one whose `items`
  // Cannot be resolved at build time, and one that resolves to an EMPTY array out of client state.
  // Replacing the second with its empty expansion would discard the definition the client needs,
  // And the list could never populate. An empty array comes back only for a list the build itself
  // Resolved, which renders nothing and leaves nothing for the client (compiler.md §8.1).
  if (isMappedArray(rawChildren)) {
    const expanded = expandMappedArrayStatic(rawChildren, scope, buildResolved);
    if (expanded) {
      node.children = expanded;
      return;
    }
  }
  if (isTemplateString(rawChildren)) {
    const resolved = evaluateStaticTemplate(rawChildren, scope);
    if (Array.isArray(resolved)) {
      /* SAFETY: a children template that yields an array stands for the child list itself, which
         is content: `markLiteral` keeps every template in it text. */
      node.children = markLiteral(resolved as (JxElement | string)[]);
    }
  } else if (Array.isArray(node.children)) {
    let i = 0;
    while (i < node.children.length) {
      const child = node.children[i]!;
      if (isTemplateString(child) && readsMissingBuildValue(child, scope, buildResolved)) {
        node.children.splice(i, 1);
        continue;
      }
      if (isTemplateString(child)) {
        const resolved = evaluateStaticTemplate(child, scope);
        if (Array.isArray(resolved)) {
          /* SAFETY: a child template that yields an array stands for the children it splices in,
             which are content: `markLiteral` keeps every template in them text. */
          const resolvedNodes = markLiteral(resolved as (JxElement | string)[]);
          node.children.splice(i, 1, ...resolvedNodes);
          i += resolvedNodes.length;
          continue;
        }
        const parts = textChildren(child, resolved, scope);
        if (parts !== null) {
          node.children.splice(i, 1, ...parts);
          i += parts.length;
          continue;
        }
      }
      // Array pseudo-element among siblings: expand its items in place, on the same rule as the
      // Whole-children branch above. An empty expansion removes the member and nothing else. A list
      // Held in spliced content is data, as the rest of that content is.
      if (isMappedArray(child) && !isLiteralNode(child)) {
        const expanded = expandMappedArrayStatic(child, scope, buildResolved);
        if (expanded) {
          node.children.splice(i, 1, ...expanded);
          i += expanded.length;
          continue;
        }
      }
      resolveDocTemplates(child, scope, buildResolved);
      i += 1;
    }
  }
}

/**
 * The top-level state keys whose value the BUILD produced, so nothing in the browser fills them in
 * later: an entry resolved through its class (`timing: "compiler"`, or no `timing` and a class
 * mapping, which is how a content collection is written), the entry a paged route replaced with its
 * slice, and the injected `$site` and `$page` context.
 *
 * An authored value is not in the set, whatever its shape: `{ "default": [] }` and a bare `[]` are
 * client state that starts empty, and a list over one is the client's to populate. A key in the set
 * that a handler writes is excluded where the set is read ({@link isBuildResolvedListSource}).
 *
 * @param {Record<string, JxStateDefinition>} authored - The state before `resolvePrototypes` ran
 * @param {Record<string, JxStateDefinition>} resolved - The same state afterwards
 * @param {string} [pagedKey] - The entry a paged route replaced with its slice
 * @returns {Set<string>}
 */
function buildResolvedStateKeys(
  authored: Record<string, JxStateDefinition>,
  resolved: Record<string, JxStateDefinition>,
  pagedKey?: string,
): Set<string> {
  const keys = new Set<string>(["$site", "$page"]);
  if (pagedKey !== undefined) {
    keys.add(pagedKey);
  }
  for (const [key, def] of Object.entries(authored)) {
    // `resolvePrototypes` replaces an entry it resolved and leaves one it could not resolve as the
    // Same object, so identity says which happened. A client- or server-timed entry it LOWERED is
    // Replaced too, by a definition the browser runs, and is not build-resolved.
    if (
      isPrototypeDef(def) &&
      (def.timing === undefined || def.timing === "compiler") &&
      resolved[key] !== def
    ) {
      keys.add(key);
    }
  }
  return keys;
}

/**
 * Whether a mapped array's `items` is a source the build fully resolved, so an empty result is the
 * list's final answer: a literal, a `$map/` pointer (a row exists only while the build expands it),
 * or a `#/state/` pointer into a build-resolved entry no handler writes.
 *
 * @param {JxMappedArray["items"]} itemsSrc
 * @param {JxScope} scope
 * @param {ReadonlySet<string>} buildResolved - See {@link buildResolvedStateKeys}
 * @returns {boolean}
 */
function isBuildResolvedListSource(
  itemsSrc: JxMappedArray["items"],
  scope: JxScope,
  buildResolved: ReadonlySet<string>,
): boolean {
  if (!isRef(itemsSrc)) {
    return true;
  }
  const ref = itemsSrc.$ref;
  if (ref.startsWith("$map/")) {
    return true;
  }
  // The first reference token, unescaped as RFC 6901 §4 orders it (`~1` before `~0`). A pointer in
  // Any other scheme names nothing the build is known to have resolved.
  const [token = ""] = ref.slice("#/state/".length).split("/");
  const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
  return ref.startsWith("#/state/") && buildResolved.has(key) && !isRuntimeOnlyStateKey(scope, key);
}

/**
 * Statically expand a mapped array to its resolved item nodes, or null when the array node is left
 * for client-side rendering: a source it reads is not settled at build time ({@link listSettled}),
 * `items` does not resolve to an array, or it resolves to an empty one out of client state, which
 * the client may still fill. An empty array is returned only for a source the build fully resolved
 * ({@link isBuildResolvedListSource}).
 *
 * @param {JxMappedArray} arrayDef
 * @param {JxScope} scope
 * @param {ReadonlySet<string>} buildResolved - See {@link buildResolvedStateKeys}
 * @returns {(JxElement | string)[] | null}
 */
function expandMappedArrayStatic(
  arrayDef: JxMappedArray,
  scope: JxScope,
  buildResolved: ReadonlySet<string>,
): (JxElement | string)[] | null {
  refuseTemplateItems(arrayDef);
  const itemsSrc = arrayDef.items;
  const mapTemplate = arrayDef.map;
  /* Expanded only when everything the list reads is settled at build time (spec.md §10.3). A list
     whose `items`, `filter` or `sort` reads state a handler writes, or that only exists after
     hydration, was baked: the page shipped its first rows and a module with no binding to change
     them. A list nested in the template is asked too, because a row left unexpanded inside an
     expanded one would lose the `$map` it reads. */
  if (!mapTemplate || !listSettled(arrayDef, scope) || handlersReadRow(mapTemplate, scope)) {
    return null;
  }
  // `items` filtered, then sorted, or null when it is not an array or a read threw.
  const rows = buildListRows(arrayDef, scope);
  if (rows === null) {
    return null;
  }
  if (rows.length === 0 && !isBuildResolvedListSource(itemsSrc, scope, buildResolved)) {
    return null;
  }
  return rows.map((item, index) => {
    /* SAFETY: `Object.create(scope)` is a new object with no own keys whose prototype is `scope`,
       so every key it answers is a binding of `scope` until the row's own are set below. */
    const childScope = Object.create(scope) as JxScope;
    childScope.$map = { index, item };
    childScope["$map/item"] = item;
    childScope["$map/index"] = index;
    const expanded = expandMapTemplate(mapTemplate, childScope);
    resolveDocTemplates(expanded, childScope, buildResolved);
    return expanded;
  });
}

/**
 * Whether a handler anywhere in a row template reads the row it ran for. Only the page's module
 * publishes `state.$map` (spec.md §10.2), so rows written into the page would hand it nothing. A
 * `$src` handler's body is a file the build does not open, and is not seen.
 */
function handlersReadRow(node: JxDocumentValue, scope: JxScope): boolean {
  if (Array.isArray(node)) {
    return node.some((entry) => handlersReadRow(entry, scope));
  }
  if (!isNonNullObject(node)) {
    return false;
  }
  return Object.entries(node).some(([key, value]) => {
    if (!key.startsWith("on") || !isNonNullObject(value)) {
      /* SAFETY: a row template is authored JSON, so each of its members is a document value. */
      return handlersReadRow(value as JxDocumentValue, scope);
    }
    return JSON.stringify(value).includes("$map") || anyFunctionReadsRow(scope);
  });
}

/**
 * Whether any function of the page reads `$map`. A handler may reach the row through another
 * function it calls, and which one it calls is not read off its body.
 */
function anyFunctionReadsRow(scope: JxScope): boolean {
  /* Descriptors, not values: a computed entry is a getter, and reading it here would run it. */
  return Object.values(Object.getOwnPropertyDescriptors(scope)).some(
    ({ value }) => isFunction(value) && String(value).includes("$map"),
  );
}

/**
 * What a `$map/` pointer written on a row comes to. Only text, numbers and booleans can be written
 * into the page; `kept` leaves anything else as the author wrote it.
 */
function readRowRef(value: JxDocumentValue, scope: JxScope) {
  if (!isRef(value) || !value.$ref.startsWith("$map/")) {
    return { kept: true as const };
  }
  const read = resolveRefValue(value.$ref, scope);
  if (read === null || read === undefined) {
    return { kept: false as const, value: undefined };
  }
  return isString(read) || isNumber(read) || isBoolean(read)
    ? { kept: false as const, value: read }
    : { kept: true as const };
}

/** A child written inside a component instance, as {@link collectStyles} walks it. */
type SlotStyled = Parameters<typeof collectStyles>[0];

/** What {@link expandComponents} carries down the page tree. */
interface ExpandOptions {
  /** Lists the slotted children placed on the page, in the order their styles are collected. */
  slotStyled?: SlotStyled[];
  /** Project defaults, read for `defaults.shadow` (spec.md §16.6). */
  defaults?: ProjectConfig["defaults"];
  /** The page's `data-jx-slots` counter. */
  slotIds?: { n: number };
  /** The tags whose instances ship their module (`computeLiveTags`). */
  liveTags?: ReadonlySet<string>;
  /** The page's build-time scope, which a `$ref` prop of an instance resolves against. */
  scope?: JxScope;
  /** Collects the tags of instances left with a prop the page's module delivers (compiler.md §8.1). */
  liveInstanceTags?: Set<string>;
}

/**
 * Walk the document tree and expand registered custom elements in-place. Applies $props via
 * preRenderComponentHtml, marks static/prerendered. Slot children are listed in `slotStyled`, whose
 * styles the caller collects (each styled one given its `jxs-<n>` handle) after the image pass.
 *
 * @param {JxElement | string | (JxElement | string)[]} node - A nested array (authored JSON can
 *   carry one among children) is walked member by member
 * @param {Map<string, JxElement>} componentDefs
 * @param {ExpandOptions} [options]
 */
function expandComponents(
  node: JxElement | string | (JxElement | string)[],
  componentDefs: Map<string, JxElement>,
  options: ExpandOptions = {},
) {
  const { defaults, liveTags, slotIds, slotStyled, scope, liveInstanceTags } = options;
  if (!isNonNullObject(node)) {
    return;
  }
  if (Array.isArray(node)) {
    for (const n of node) {
      expandComponents(n, componentDefs, options);
    }
    return;
  }

  // Recurse into children first (bottom-up expansion)
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      expandComponents(child, componentDefs, options);
    }
  }

  // Only a literal tag can name a registered component; a tag expression never matches one.
  const { tagName } = node;
  if (!isString(tagName)) {
    return;
  }
  const def = componentDefs.get(tagName);
  if (def) {
    // Literal `props.*` attribute keys become $props (`liftPropsAttributes` says why) and leave the
    // Attributes, so they do not reach the emitted HTML. Explicit $props wins on key conflicts.
    if (node.attributes) {
      const { lifted, rest } = liftPropsAttributes(node.attributes);
      if (lifted) {
        node.attributes = rest;
        node.$props = { ...lifted, ...node.$props };
      }
    }

    /*
     * Slotted children are rendered with NO component registry: this walk is bottom-up, so any
     * instance among them was expanded a moment ago and now carries its markup as `innerHTML` and
     * no `$props`. Expanding it again would render the definition's defaults over the props it
     * was given. Instances written inside `def` itself are another matter — those are reached
     * below, through `preRenderComponentHtml`, with `node` as the first frame of the path.
     */
    /* The children stay nodes on the instance and the markup holds a placeholder for each: the
       target that compiles the page renders them in the page's scope, so a binding among them is
       bound by the page's module (spec.md §15.2). */
    const slotted: SlottedChild[] = [];
    const renderSlotted = (c: SlottedChild) => {
      if (isNonNullObject(c) && !Array.isArray(c)) {
        slotStyled?.push(c);
      }
      return slotPlaceholder(slotted, c);
    };

    /*
     * In shadow mode the slotted children are NOT substituted into the prerendered markup: they
     * stay in the light tree as siblings of the template, where a real `<slot>` distributes them.
     * Passing them here instead would bake them into the shadow root, and the browser would then
     * render them twice.
     */
    const shadow = resolveShadowMode(def, defaults);
    /* The instance's observed attributes, coerced, lie beneath its `$props` (spec.md §16.5): they
       feed the prerender, the host style and the path, and stay out of `data-jx-props`, because the
       element's module reads the attribute itself. The page walk has resolved the templates, so
       the attribute values resolve against nothing. */
    const observedProps = observedAttributeProps(def, node.attributes, {});
    /* A prop is live when the build cannot settle it (compiler.md §8.1): the page's module
       delivers it. Every other prop is settled here, so the prerender and the payload carry it. */
    const live: Record<string, JsonValue> = {};
    const settled: Record<string, JsonValue> = {};
    for (const [key, value] of Object.entries(node.$props ?? {})) {
      if (key.startsWith("#")) {
        continue;
      }
      if (
        isTemplateString(value) ||
        (isRef(value) && refReadsRuntimeOnlyState(value.$ref, scope ?? null))
      ) {
        live[key] = value;
      } else if (isRef(value)) {
        const resolved = cloneValue(resolveStaticValue(value, scope ?? null));
        if (resolved !== undefined) {
          /* SAFETY: a prop leaves the build only as JSON, so a resolved value is one. */
          settled[key] = resolved as JsonValue;
        }
      } else {
        settled[key] = value;
      }
    }
    const hasLive = Object.keys(live).length > 0;
    const props = observedProps || node.$props ? { ...observedProps, ...settled } : null;
    // This instance is the first frame of the path, so a definition that names itself is reported
    // At the first nesting rather than after the stack overflows.
    const context: ComponentPrerenderContext = {
      componentDefs,
      defaults,
      liveTags,
      path: [{ key: JSON.stringify(props ?? {}), tag: tagName }],
      slotIds,
    };
    const isStatic = !hasLive && !isLiveComponent(tagName, def, liveTags);
    const { children } = node;
    /* Light mode places the children by slot name (spec.md §8.5), bracketing the groups where the
       element may have to recover them (`keepsSlotBrackets`). */
    const slotId = !shadow && keepsSlotBrackets(def, isStatic) ? nextSlotId(context) : null;
    const slotContent = shadow
      ? joinChildren(
          (Array.isArray(children) ? children : []).map((c: StaticChild) => renderSlotted(c)),
          { separator: "\n" },
        )
      : null;
    const innerHTML = preRenderComponentHtml(
      def,
      props,
      shadow ? null : createSlotFill(children, scope ?? null, renderSlotted, slotId),
      context,
    );
    if (slotId !== null) {
      node.attributes = { ...node.attributes, [SLOT_ATTR]: String(slotId) };
    }

    /*
     * A declarative shadow root: markup the parser materializes before any script runs, which the
     * element then adopts rather than replaces (spec.md §16.6). The stylesheet link moves inside
     * it because a shadow root does not inherit the document's stylesheets — and it stays an
     * external `<link>`, so no Content-Security-Policy hash changes.
     */
    node.innerHTML = shadow
      ? `<template shadowrootmode="${shadow}">` +
        `<link rel="stylesheet" href="${componentStylesheetHref(tagName)}">` +
        `${innerHTML}</template>${slotContent ?? ""}`
      : innerHTML;
    delete node.children;
    if (slotted.length > 0) {
      keepSlotted(node, slotted);
    }

    /*
     * The values this instance gives the definition's reactive host style (per-instance values like
     * a mask image). The component sheet reads each through a custom property (spec.md §9.1), so
     * they are declarations of those properties: the page's style pass puts them in the rule for
     * the instance's handle, and a nested instance sets the same ones inline, from the same
     * resolver (`renderComponentInstance` in shared.ts). They come first, so the instance's own
     * declarations win where the two collide (spec.md §9.6).
     *
     * Resolved whether or not the instance passes props: the sheet reads the property either way,
     * so an instance that takes the definition's defaults gets the defaults.
     */
    const instanceScope = buildInstanceScope(def, props);
    const hostVars = Object.entries(resolveHostStyle(def.style, tagName, instanceScope));
    if (hostVars.length > 0) {
      // A resolved value is data: the page's style pass must not read a `${` in it as a template.
      node.style = {
        ...Object.fromEntries(hostVars.map(([name, value]) => [name, inertValue(value)])),
        ...node.style,
      };
    }

    /* The definition's root attributes, resolved against the instance and written over the
       instance's own, as the element writes them on itself when it connects (spec.md §16.1). The
       prerendered host therefore already matches a rule keyed on one (`&[data-variant="accent"]`),
       and a static instance, which loads no module, carries them at all. */
    const hostAttributes = resolveHostAttributes(def.attributes, instanceScope);
    if (Object.keys(hostAttributes).length > 0) {
      node.attributes = { ...node.attributes, ...hostAttributes };
    }

    /*
     * A non-static instance discards its prerendered markup on upgrade and re-renders, so the
     * props have to survive as data or the element comes back with its state defaults — correct
     * content painting first and then being replaced by the wrong content. compiler.md §4.4 gives
     * connectedCallback three prop sources and this is the first of them; the compiler read it but
     * never wrote it, and lifting `props.*` into $props above removed the other channel too.
     *
     * JSON rather than re-emitted `props.*` attributes because those are strings by spec: a number
     * or an array would arrive stringified, and a key that is not lowercase would be dropped by
     * attribute-name folding.
     */
    if (!isStatic && Object.keys(settled).length > 0) {
      // `${` is written `\u0024{`: still JSON, but no emitter reads it as a template.
      node.attributes = {
        ...node.attributes,
        "data-jx-props": JSON.stringify(settled).replaceAll("${", String.raw`\u0024{`),
      };
    }
    if (hasLive) {
      node.$props = live;
      liveInstanceTags?.add(tagName);
    } else {
      delete node.$props;
    }

    if (isStatic) {
      node.$static = true;
    } else {
      node.$prerendered = true;
    }
  }
}

/**
 * Inject component script and CSS link tags into compiled HTML for any referenced custom elements.
 * Adds an import map and module scripts before </body>, and CSS links in <head>.
 *
 * @param {string} html
 * @param {string[]} allComponentTags - All compiled component tag names
 * @param {Map<string, string>} cssMap - TagName → CSS text (for link injection)
 * @param {Set<string>} staticTags - Tags where ALL instances are fully static (skip JS)
 * @param {string} islandSource - Concatenated island modules emitted for this page
 * @param {Record<string, string>} runtimeImports - The import map's `imports` object
 * @param {readonly string[]} scriptOrder - The tags in the order their module scripts are written
 *   (`orderComponentTags`); the component CSS keeps the order of `allComponentTags`, so the cascade
 *   does not move
 * @param {object} cases - The external `$switch` cases (spec.md §14.1): every generated case tag,
 *   and what each module that renders a case, or a component a case declares, reaches. A case is
 *   loaded by the switch that renders it, never by a `<script>`.
 * @param {ReadonlyMap<string, JxElement>} definitions - TagName → component definition
 * @returns {string}
 */
function injectComponentScripts(
  html: string,
  allComponentTags: string[],
  cssMap: Map<string, string>,
  staticTags: Set<string>,
  islandSource: string,
  runtimeImports: Record<string, string>,
  scriptOrder: readonly string[],
  cases: {
    tags: ReadonlySet<string>;
    reach: ReadonlyMap<string, readonly string[]>;
  },
  definitions: ReadonlyMap<string, JxElement>,
) {
  // A component reaches a page three ways. Two are in what the page ships: as a literal tag in the static HTML, or referenced only
  // From inside an island's client template — in which case the tag exists solely in the island's
  // Compiled JS and never in the HTML the page ships. Searching the HTML alone missed the second
  // Kind entirely, so its module was never loaded and the element sat in the DOM un-upgraded.
  const inHtml = (tag: string) => html.includes(`<${tag}`); // Matches <tag> and <tag ...>
  const inIsland = (tag: string) => islandSource.includes(`<${tag}`);
  const direct = new Set(allComponentTags.filter((tag: string) => inHtml(tag) || inIsland(tag)));
  /* The third way: a component whose module this page loads renders it. The prerender holds no
     such tag when nothing drew it at build time (a repeater over a list the browser fills), so it
     is read from the definition (compiler.md §8.1), and each one found is asked in turn. */
  const fromModule = new Set<string>();
  const shipsModule = (tag: string) => inIsland(tag) || fromModule.has(tag) || !staticTags.has(tag);
  /* A case's module imports what the case declares in its `$elements`, and what those declare in
     turn, so the page loads no script for a tag drawn only among them. It imports nothing else, so
     any other component drawn there is the page's. */
  const asked = new Set([...direct].filter((tag) => shipsModule(tag)));
  for (const tag of asked) {
    const imported = (cases.tags.has(tag) ? cases.reach.get(tag) : undefined) ?? [];
    const loadedTogether = new Set([tag]);
    for (const member of loadedTogether) {
      const definition = definitions.get(member);
      for (const next of definition ? renderedComponentTags(definition, definitions) : []) {
        if (imported.includes(next) && !cases.tags.has(next)) {
          loadedTogether.add(next);
        } else {
          fromModule.add(next);
          direct.add(next);
          asked.add(next);
        }
      }
    }
  }
  /* A module that renders a case imports it, and one that declares a component imports that: no
     scan of this page sees either. They count as used for the sheets, in first-seen order, and for
     no script (a case's module is loaded by the switch that renders it). */
  const reached = new Set(direct);
  for (const tag of reached) {
    for (const next of cases.reach.get(tag) ?? []) {
      reached.add(next);
    }
  }
  const usedTags = allComponentTags.filter((tag: string) => reached.has(tag));
  if (usedTags.length === 0) {
    return html;
  }

  /*
   * Component CSS is INLINED, not linked.
   *
   * A `<link rel="stylesheet">` per component tag is a render-blocking request per component: on
   * jxsuite.com's home page, 11 of them totalling 22 kB — the whole of its critical request chain,
   * for sheets averaging 2 kB each. The page already carries its project and page CSS inline
   * (`buildStyleBlock`), so this is the same delivery, applied consistently.
   *
   * The trade is real and deliberate: these bytes now repeat on every page instead of caching
   * across navigations. They are small, they gzip against the markup around them, and a round trip
   * on a phone costs more than the bytes do. Components in shadow mode are untouched — their sheet
   * is linked from inside the declarative shadow root and never enters `cssMap`.
   *
   * Emitted last in <head>, exactly where the links were, so the cascade is unchanged.
   */
  const componentCss = usedTags
    .flatMap((tag: string) => {
      const css = cssMap.get(tag);
      return css === undefined || css === "" ? [] : [css];
    })
    .join("\n");
  const styleBlock =
    componentCss === "" ? "" : `<style>\n${escapeStyleText(componentCss)}\n  </style>`;
  const intoHead = (fragments: string[]) => {
    const block = fragments.filter(Boolean).join("\n  ");
    return block === "" ? html : html.replace("</head>", literalReplacement(`  ${block}\n</head>`));
  };

  // Only inject JS for components that have non-static instances. An island-rendered instance is
  // Never prerendered, so it needs its module even when the component itself is fully static —
  // That module is what fills the element in client-side. This holds when the tag ALSO appears in
  // The static HTML: those instances are prerendered, but the ones the island creates are not.
  const jsTags = scriptOrder.filter(
    (tag: string) => direct.has(tag) && !cases.tags.has(tag) && shipsModule(tag),
  );
  if (jsTags.length === 0) {
    return intoHead([styleBlock]);
  }

  // Build import map (needed for @vue/reactivity and lit-html)
  const importMap = renderImportMap(runtimeImports);
  /*
   * The runtime modules THIS page needs — the hints are per page, so they are read from this
   * page's map rather than from the build-wide set, which would have every page hint at every
   * other page's runtime.
   */
  const pageRuntimeAssets = importMapAssets(runtimeImports);

  /*
   * An import map declares where a bare specifier lives; it does not tell the browser to go get it.
   * Without these hints `/assets/vue-reactivity.js` is discovered only after a component module has
   * been fetched AND parsed — a three-deep request chain on the critical path, on a connection
   * where each hop is a round trip. The component modules are hinted too so the whole set starts
   * downloading while the HTML is still being parsed.
   */
  // A case the prerendered markup already holds is part of the first visit, so it is hinted.
  const prerenderedCases = [...cases.tags].filter((tag) => inHtml(tag));
  const preloads = [
    ...pageRuntimeAssets,
    ...jsTags.map((tag: string) => `/components/${tag}.js`),
    ...prerenderedCases.map((tag) => `/components/${tag}.js`),
  ]
    .map((href) => `<link rel="modulepreload" href="${href}">`)
    .join("\n  ");

  /*
   * The import map goes in <head>, AHEAD of the hints. The HTML spec rejects an import map that
   * arrives after a module load or preload has started, and Firefox enforces it: with the map at
   * the end of <body>, the `modulepreload` links above had already started, so the map was
   * dropped ("Import maps are not allowed after a module load or preload has started") and every
   * component module died on `@vue/reactivity` being a bare specifier nothing remapped. That took
   * down the theme toggle, site search and every interactive component, in Firefox only.
   *
   * A map already present (islands, a page template) is already in <head> and is left where it is;
   * the hints are inserted at `</head>`, behind it.
   */
  const hasImportMap = html.includes('<script type="importmap">');
  const result = intoHead([hasImportMap ? "" : importMap, preloads, styleBlock]);

  const moduleScripts = jsTags
    .map((tag: string) => `<script type="module" src="/components/${tag}.js"></script>`)
    .join("\n  ");

  return result.replace("</body>", literalReplacement(`  ${moduleScripts}\n</body>`));
}

/**
 * Inject <script type="module"> tags for npm package $elements (cherry-picked component imports).
 *
 * Bare specifiers are BUNDLED to `/assets/`, not linked into node_modules. Bundling rather than
 * copying because a component package imports its own dependencies by bare specifier too, and the
 * import map only ever carried two entries.
 *
 * @param {string} html
 * @param {string[]} npmElements - Bare specifier strings, e.g.
 *   "@shoelace-style/shoelace/components/button/button.js"
 * @returns {string}
 */
function injectNpmElementScripts(html: string, bundleUrl: string) {
  /*
   * ONE self-contained module for the whole set, and no import map.
   *
   * Each specifier used to be bundled separately with `lit-html` external, shared through the page
   * import map. Two things were wrong with that. Bun's codegen for `export *` from an external
   * emits a `__reExport(…, lit_html)` against a namespace it never imports, so the bundle threw
   * `lit_html is not defined` before defining anything — measured, not inferred. And a package
   * brings its own framework copy anyway, so sharing Jx's was a version-skew bet with no upside.
   *
   * Inlining per specifier would fix the codegen and cost seven copies of Lit on this page — a
   * documented breakage, not merely 462kb. Bundling the SET as one entry gives one copy, no
   * external, and 190kb for the seven-component demo that motivated this.
   */
  return html.replace(
    "</body>",
    literalReplacement(`  <script type="module" src="${bundleUrl}"></script>\n</body>`),
  );
}

/**
 * Replaces the compiler's default <head> section with our merged version.
 *
 * @param {string} html
 * @param {JxHeadEntry[]} headEntries
 * @param {string} lang
 * @returns {string}
 */
function injectHead(
  html: string,
  headEntries: JxHeadEntry[],
  root: { lang: string; dir?: string },
) {
  const headHtml = renderHead(headEntries);

  // Replace the existing <head>...</head> block, preserving compiler-generated <style> and <script> blocks
  const headPattern = /<head>([\s\S]*?)<\/head>/i;
  const existingMatch = html.match(headPattern);
  let preservedBlocks = "";
  if (existingMatch) {
    const styles = existingMatch[1]!.match(/<style>[\s\S]*?<\/style>/gi);
    if (styles) {
      preservedBlocks += `\n  ${styles.join("\n  ")}`;
    }
    const scripts = existingMatch[1]!.match(/<script[\s\S]*?<\/script>/gi);
    if (scripts) {
      preservedBlocks += `\n  ${scripts.join("\n  ")}`;
    }
  }
  let result = html;
  if (headPattern.test(result)) {
    /* Escaped, never raw: a replacement STRING reads `$1`, `$&` and `$'` as patterns, so a
     * head entry holding "$10 a month" spliced capture group 1 (the old head) into the tag. */
    result = result.replace(
      headPattern,
      literalReplacement(`<head>\n  ${headHtml}${preservedBlocks}\n</head>`),
    );
  }

  // Set lang and dir on <html>. `dir` matters for the same reason `lang` does: without it, a
  // Right-to-left page renders left-to-right, and the default is not "unset" but "ltr".
  result = result.replace(/<html\s[^>]*>/i, (match: string) => {
    let tag = /lang=/.test(match)
      ? match.replace(/lang="[^"]*"/, literalReplacement(`lang="${root.lang}"`))
      : match.replace("<html", `<html lang="${root.lang}"`);
    if (root.dir !== undefined) {
      tag = /\sdir=/.test(tag)
        ? tag.replace(/\sdir="[^"]*"/, ` dir="${root.dir}"`)
        : tag.replace("<html", literalReplacement(`<html dir="${root.dir}"`));
    }
    return tag;
  });

  return result;
}

/**
 * Convert a URL pattern to an output file path.
 *
 * "/" → dist/index.html "/about" → dist/about/index.html (with trailingSlash: "always")
 * "/blog/hello" → dist/blog/hello/index.html "/404" → dist/404.html
 *
 * @param {string} urlPattern
 * @param {string} outDir
 * @param {string} trailingSlash
 * @returns {string}
 */
function routeToOutputPath(urlPattern: string, outDir: string, trailingSlash: string) {
  if (urlPattern === "/") {
    return join(outDir, "index.html");
  }

  // The not-found page is the one file a static host looks for by name (specs/site-architecture.md
  // §8.4.2), whatever the trailingSlash setting.
  if (isNotFoundRoute(urlPattern)) {
    return join(outDir, "404.html");
  }

  // Remove leading slash
  const segments = urlPattern.replace(/^\//, "");

  if (trailingSlash === "always") {
    return join(outDir, segments, "index.html");
  }

  // TrailingSlash: "never" or default
  return join(outDir, `${segments}.html`);
}

/** Report a `.js` file the build wrote that does not parse, naming what wrote it. */
async function checkScript(owner: string, name: string, content: string, errors: string[]) {
  const fault = /\.m?js$/.test(name) ? await scriptSyntaxError(content) : null;
  if (fault !== null) {
    const message = `Error compiling ${owner}: its script ${name} does not parse (${fault})`;
    errors.push(message);
    console.error(message);
  }
}

/** Where a page's own module is written and how the page loads it; empty for the default `app.js`. */
interface PageModuleNames {
  modulePath?: string;
  moduleSrc?: string;
}

/**
 * An `index.html` page has its directory to itself and keeps `app.js`. A flat `<name>.html` shares
 * its directory with its siblings, so its module is `<name>.app.js`. The not-found page is served
 * at whatever URL was mistyped, so it names its module from the site root (re-rooted on the base
 * path with the rest of the page's URLs).
 */
function pageModuleNames(outPath: string, isNotFound: boolean): PageModuleNames {
  const name = basename(outPath, ".html");
  if (name === "index") {
    return {};
  }
  const modulePath = `${name}.app.js`;
  return {
    modulePath,
    moduleSrc: isNotFound ? `/${modulePath}` : `./${encodeURIComponent(modulePath)}`,
  };
}

/**
 * Which statuses get an HTML fallback, and why each other one does not.
 *
 * An HTML meta-refresh is a _client-side_ redirect: the browser fetches the source, then navigates.
 * That is a reasonable stand-in for a 301 or a 303 on a host that ignores `_redirects`, and it is
 * actively wrong for everything else.
 *
 * Keyed by the schema's `REDIRECT_STATUSES` (schema.md §7, RFC 9110 row), so a status added there
 * fails typecheck here until it has a policy. Looked up through the status's number, so an authored
 * `"status": "301"` (schema-invalid, but project.json is not validated at build time) still
 * matches.
 */
const REDIRECT_HTML_POLICY = {
  // The permanent case: a canonical link is exactly the right signal.
  301: { canonical: true, html: true, why: "" },
  // Temporary — a canonical link would assert the permanence the status denies.
  302: { canonical: false, html: true, why: "" },
  // "See other, with GET" is what a meta-refresh already does.
  303: { canonical: false, html: true, why: "" },
  307: {
    canonical: false,
    html: false,
    why: "307 preserves the request method and body; a meta-refresh silently converts POST to GET",
  },
  308: {
    canonical: false,
    html: false,
    why: "308 preserves the request method and body; a meta-refresh silently converts POST to GET",
  },
} satisfies Record<RedirectStatus, RedirectHtmlPolicy>;

/** One redirection status's HTML-fallback rule, in {@link REDIRECT_HTML_POLICY}. */
interface RedirectHtmlPolicy {
  html: boolean;
  canonical: boolean;
  why: string;
}

type RedirectStatus = (typeof REDIRECT_STATUSES)[number];

function isRedirectStatus(status: number): status is RedirectStatus {
  // SAFETY: widening the tuple to `readonly number[]` only lets `includes` take any number.
  return (REDIRECT_STATUSES as readonly number[]).includes(status);
}

/**
 * Emit `dist/_redirects` plus an HTML fallback for the literal sources whose status has one.
 *
 * @param {Record<
 *   string,
 *   string | { destination: string; status?: number } | { destination: string; rewrite: true }
 * >} redirects
 * @param {string} outDir
 * @param {{ compiledUrls?: Set<string>; trailingSlash?: string | null }} [opts]
 * @returns {{ files: number; errors: string[] }}
 */
function generateRedirects(
  redirects: Record<
    string,
    string | { destination: string; status?: number } | { destination: string; rewrite: true }
  >,
  outDir: string,
  opts: { compiledUrls?: Set<string>; trailingSlash?: string | null; basePath?: string } = {},
) {
  let files = 0;
  const errors: string[] = [];
  const redirectLines: string[] = [];
  const normalizeUrl = (u: string) => (u.length > 1 && u.endsWith("/") ? u.slice(0, -1) : u);
  const compiled = new Set([...(opts.compiledUrls ?? [])].map((u) => normalizeUrl(u)));
  const trailingSlash = opts.trailingSlash ?? "always";

  for (const [source, target] of Object.entries(redirects)) {
    const dest = isString(target) ? target : target.destination;
    const isRewrite = !isString(target) && "rewrite" in target && target.rewrite;
    const status = isRewrite
      ? 200
      : !isString(target) && "status" in target
        ? (target.status ?? 301)
        : 301;

    const code = Number(status);
    const policy = isRewrite
      ? null
      : isRedirectStatus(code)
        ? REDIRECT_HTML_POLICY[code]
        : undefined;

    if (policy === undefined) {
      errors.push(
        `Redirect "${source}" has status ${status}, which is not an RFC 9110 §15.4 redirection ` +
          `status. Use one of ${REDIRECT_STATUSES.join(", ")}, or ` +
          `{ destination, rewrite: true } for a proxy.`,
      );
      continue;
    }

    /* Both halves are site URLs, and the host matches the source against a REQUEST path — which
       arrives under the base. A rule left at the old root would never fire, and one that did would
       send the visitor out of the deployment. */
    const rebased = opts.basePath ?? "";
    redirectLines.push(`${withBase(rebased, source)} ${withBase(rebased, dest)} ${status}`);

    // A pattern source cannot be a file on disk, so it lives only in `_redirects`.
    if (source.includes(":") || source.includes("*")) {
      continue;
    }

    if (compiled.has(normalizeUrl(source))) {
      const what = isRewrite ? "rewrite" : "redirect";
      console.warn(
        `The ${what} "${source}" collides with a compiled page at the same route — ` +
          `remove one or the other.`,
      );
    }

    /*
     * A rewrite serves the destination's content AT the source URL. Writing an HTML file there
     * shadows the rewrite on hosts that honour `_redirects`, and turns it into a redirect on the
     * hosts that do not — so it is wrong in both directions. This was the bug.
     */
    if (policy === null || !policy.html) {
      continue;
    }

    const htmlPath = routeToOutputPath(source, outDir, trailingSlash);
    const canonical = policy.canonical
      ? `\n  <link rel="canonical" href="${escapeAttr(dest)}">`
      : `\n  <meta name="robots" content="noindex">`;
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="refresh" content="0;url=${escapeAttr(dest)}">${canonical}
  <title>Redirecting...</title>
</head>
<body>
  <p>Redirecting to <a href="${escapeAttr(dest)}">${escapeHtml(dest)}</a>...</p>
</body>
</html>`;
    mkdirSync(dirname(htmlPath), { recursive: true });
    writeFileSync(htmlPath, html, "utf8");
    files += 1;
  }

  if (redirectLines.length > 0) {
    writeFileSync(join(outDir, "_redirects"), `${redirectLines.join("\n")}\n`, "utf8");
    files += 1;
  }

  return { errors, files };
}

/**
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str: string) {
  return String(str).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * @param {string} str
 * @returns {string}
 */
function escapeAttr(str: string) {
  return String(str).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

/**
 * Escape a value for inclusion in XML text (e.g. a sitemap `<loc>`). Handles the five predefined
 * XML entities — `&` must be first so the others aren't double-escaped.
 *
 * @param {string} str
 * @returns {string}
 */
function escapeXml(str: string) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Write a sitemap.xml from the collected page entries (sitemaps.org urlset 0.9). Each entry emits a
 * `<loc>` plus a full RFC 3339 `<lastmod>`.
 *
 * The W3C Datetime profile sitemaps.org cites admits both `YYYY-MM-DD` and a complete timestamp.
 * The date-only form threw away the time and, with it, any way to tell two edits on one day apart.
 *
 * @param {{ loc: string; lastmod: string }[]} entries
 * @param {string} outDir
 * @returns {number} Number of files written
 */
/** A `Date` to RFC 3339 in UTC, without fractional seconds. */
function toRfc3339(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The namespace `xhtml:link` alternates live in, declared only when some entry has them. */
const XHTML_NS = "http://www.w3.org/1999/xhtml";

interface SitemapEntry {
  loc: string;
  lastmod: string;
  alternates?: readonly LocaleAlternate[];
}

function generateSitemap(entries: SitemapEntry[], outDir: string) {
  if (entries.length === 0) {
    return 0;
  }
  const urls = entries
    .map((e) => {
      /*
       * Every member of a translation set lists every member including itself — that reciprocity
       * is what the annotation means, and a validator checks for it.
       */
      const links = (e.alternates ?? [])
        .map(
          (a) =>
            `    <xhtml:link rel="alternate" hreflang="${escapeXml(a.hreflang)}" ` +
            `href="${escapeXml(a.href)}"/>`,
        )
        .join("\n");
      return (
        `  <url>\n    <loc>${escapeXml(e.loc)}</loc>\n` +
        `    <lastmod>${e.lastmod}</lastmod>\n${links === "" ? "" : `${links}\n`}  </url>`
      );
    })
    .join("\n");
  // The namespace declaration is conditional: a monolingual sitemap should not carry a namespace
  // It never uses.
  const ns = entries.some((e) => (e.alternates?.length ?? 0) > 0)
    ? ` xmlns:xhtml="${XHTML_NS}"`
    : "";
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${ns}>\n${urls}\n</urlset>\n`;
  writeFileSync(join(outDir, "sitemap.xml"), xml, "utf8");
  return 1;
}

/**
 * Ensure dist/robots.txt references the sitemap. Appends a `Sitemap:` line to an existing
 * robots.txt (creating a permissive default if none was copied from public/), unless one is already
 * present.
 *
 * @param {string} outDir
 * @param {string} siteUrl
 * @returns {number} Number of files newly created (0 if robots.txt already existed)
 */
function ensureRobotsSitemap(outDir: string, siteUrl: string) {
  const robotsPath = join(outDir, "robots.txt");
  const existed = existsSync(robotsPath);
  let content = existed ? readFileSync(robotsPath, "utf8") : "User-agent: *\nAllow: /\n";
  if (/^Sitemap:/im.test(content)) {
    return 0;
  }
  if (!content.endsWith("\n")) {
    content += "\n";
  }
  content += `\nSitemap: ${siteAbsoluteUrl("/sitemap.xml", siteUrl)}\n`;
  writeFileSync(robotsPath, content, "utf8");
  return existed ? 0 : 1;
}
