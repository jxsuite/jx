/**
 * Prototype-resolver.js — Generic $prototype resolution at build time
 *
 * Mirrors the runtime's import-map → .class.json → class → resolve() pipeline, but runs at compile
 * time using filesystem APIs.
 *
 * Any state entry with a $prototype that names an external class (through its `$src`, the
 * document's `imports`, or an enabled extension's manifest) gets resolved: the class is
 * constructed, its value is taken, and the state entry is replaced with it. An entry the build
 * cannot resolve fails the build (compiler.md §3).
 *
 * This is the extension point for content sources (Markdown, CSV, etc.) — each provides a
 * .class.json + JS implementation, and the compiler resolves them generically.
 *
 * @module prototype-resolver
 */

import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { isJsonObject, isPrototypeDef, isString } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import { projectFilePath } from "@jxsuite/schema/project-file/node";
import type { ExtensionRegistry, FormatEntry } from "@jxsuite/schema/extension-registry";
import type {
  JsonValue,
  JxDocument,
  JxMutableNode,
  JxPrototypeDef,
  JxStateDefinition,
  ProjectConfig,
} from "@jxsuite/schema/types";
import { buildInitialScope, externalClassConfig, isExternalClassDef } from "../shared.ts";
import { fetchAtBuildTime } from "./build-time-request.ts";
import type { BuildRequestCache } from "./build-time-request.ts";
import { createNodeFormatIO } from "./format-host.ts";
import { instantiateAndResolve, loadClass, locateClass } from "./external-class.ts";
import type { ClassRoute, ExternalClassConfig } from "./external-class.ts";
import type { ProjectSections } from "./project-sections.ts";

/**
 * Prototype names handled elsewhere (builtins + legacy content system). These are skipped by the
 * generic resolver.
 */
const SKIP_PROTOTYPES = new Set(["Function", "LocalStorage", "SessionStorage", "Array"]);

/** Project-level context the build threads into every resolved class. */
interface PrototypeProjectContext {
  config?: ProjectConfig;
  sections?: ProjectSections;
  registry?: ExtensionRegistry;
  registerBundle?: (specifier: string) => void;
  /**
   * Write each resolved value as the entry's initial value (`{ "default": value }`) instead of the
   * value itself. A component's state is what its compiled module starts from, so a value resolved
   * for one has to stay a state entry; a page's is baked into its markup and then stripped.
   */
  asInitialValues?: boolean;
  /**
   * Shares each distinct `timing: "compiler"` `Request` fetch between the pages of one build, so a
   * request a layout names is sent once. Absent, every entry is fetched on its own.
   */
  requestCache?: BuildRequestCache;
}

/**
 * The class a state entry declares for itself: its own `$src`, else the document's `imports` entry
 * for its `$prototype` (project `imports` already merged in). Absent when it declares none, so the
 * enabled manifest class of that name applies (spec.md §12.5).
 */
function declaredClassSrc(
  def: JxPrototypeDef,
  imports: Record<string, string>,
): string | undefined {
  return def.$src ?? imports[def.$prototype];
}

/**
 * Whether an entry resolves to the manifest class `entry`, so its `lower` capability may rewrite it
 * (specs/extensions.md §3 and §8.3). An entry declaring no class does. One that declares a class
 * does only when that class is the manifest descriptor itself (same real path), because an
 * `imports` entry or `$src` naming another file wins over the manifest class. A declared class that
 * does not resolve is not the manifest class. Paths resolve the way the registry resolved the
 * manifest class: page-relative, then the project, then the host.
 */
function lowersToManifestClass(
  def: JxPrototypeDef,
  imports: Record<string, string>,
  entry: FormatEntry,
  route: ClassRoute,
  projectRoot: string,
): boolean {
  const src = declaredClassSrc(def, imports);
  if (src === undefined) {
    return true;
  }
  try {
    const base = route.sourcePath ?? projectFilePath(projectRoot);
    const declared = createNodeFormatIO(projectRoot).resolvePath(base, src);
    return realpathSync(declared) === realpathSync(entry.classPath);
  } catch {
    return false;
  }
}

/**
 * Resolve all generic $prototype entries in a document's state at build time.
 *
 * A client- or server-timed entry stays for its own pipeline, unless its registry class has a
 * `lower` capability, which compiles it away here into a core-shape def (specs/extensions.md §8.3).
 * Every other entry that names an external class (`timing: "compiler"`, or no `timing`) is located,
 * loaded, constructed and replaced with its value (`external-class.ts`). A `timing: "compiler"`
 * `Request` is fetched once, after the classes, and replaced with its JSON response
 * (`build-time-request.ts`). Any other built-in at compiler timing has no build-time value, so it
 * is refused.
 *
 * Nothing is swallowed: a `lower` that throws, a compiler-timed entry that names no class or has no
 * build-time value, and a class or request that cannot be located, loaded, fetched or resolved are
 * each collected, and one error naming every such entry is thrown after the rest have been tried.
 *
 * @param {JxMutableNode | JxDocument} doc - The document (mutated in place)
 * @param {ClassRoute} route - Route info
 * @param {string} projectRoot - Absolute path to the project root
 * @param {PrototypeProjectContext} [projectContext] - Project-level context injected into all
 *   classes; `sections` holds the extension-loaded project sections keyed by section key (spread
 *   into `_project`); `registry` enables manifest class resolution and the generic `lower`
 *   capability
 * @returns {Promise<Record<string, JxStateDefinition>>} The entries it replaced, lowered or
 *   resolved, by state key
 */
export async function resolvePrototypes(
  doc: JxMutableNode | JxDocument,
  route: ClassRoute,
  projectRoot: string,
  projectContext: PrototypeProjectContext = {},
): Promise<Record<string, JxStateDefinition>> {
  const replaced: Record<string, JxStateDefinition> = {};
  const { state } = doc;
  if (!state) {
    return replaced;
  }
  const failures: string[] = [];
  const lookup = {
    docDir: route.sourcePath ? dirname(route.sourcePath) : null,
    imports: doc.imports,
    projectRoot,
    registry: projectContext.registry,
  };

  /** The `timing: "compiler"` `Request` entries, fetched once every class has resolved. */
  const requests: [string, JxPrototypeDef][] = [];
  /** Writes one resolved value as its entry's state, in the shape the caller asked for. */
  const assign = (key: string, def: JxPrototypeDef, value: JsonValue): void => {
    if (projectContext.asInitialValues) {
      state[key] = { default: value ?? null };
    } else {
      // Preserve timing metadata on the resolved value so compilePage() can strip it
      if (def.timing && isJsonObject(value)) {
        value.timing = def.timing;
      }
      state[key] = value;
    }
    replaced[key] = state[key];
  };

  for (const [key, def] of Object.entries(state)) {
    if (!isPrototypeDef(def)) {
      continue;
    }
    const label = `"${key}" ($prototype "${def.$prototype}")`;
    /* A built-in at compiler timing has a build-time value only when it is a `Request`. Any other
       one is refused, because the page it would bake is the one the build reports as built. */
    if (isBuiltInAtCompilerTiming(def)) {
      if (def.$prototype === "Request") {
        requests.push([key, def]);
      } else {
        failures.push(`${label}: has no build-time value; remove "timing" or use "client"`);
      }
      continue;
    }
    if (SKIP_PROTOTYPES.has(def.$prototype)) {
      continue;
    }
    // Only resolve timing: "compiler" (or unset timing with a class mapping). Timing: "server"
    // And timing: "client" stay for their pipelines — but a registry class with a `lower`
    // Capability compiles away here into a core-shape def (specs/extensions.md §8.3): dynamic
    // Data becomes a plain reactive fetch with no extension code shipped to the browser. `lower`
    // Runs only for an entry that resolves to the manifest class: the entry's `$src` or an
    // `imports` entry naming another class wins over the manifest class (extensions.md §3).
    if (def.timing && def.timing !== "compiler") {
      const entry = projectContext.registry?.byName(def.$prototype);
      if (
        entry?.capabilities.lower &&
        lowersToManifestClass(def, doc.imports ?? {}, entry, route, projectRoot)
      ) {
        try {
          const lowered = await entry.call("lower", def, {
            key,
            projectConfig: projectContext.config,
            root: projectRoot,
            route,
          });
          // A lowered def may name client modules it depends on via `$bundle`
          // (extensions.md §8.3): the site build bundles each specifier for the browser.
          // The key is host metadata, not part of the core def shape — strip it.
          if (isJsonObject(lowered)) {
            const bundles = lowered.$bundle;
            if (Array.isArray(bundles)) {
              for (const specifier of bundles) {
                if (isString(specifier)) {
                  projectContext.registerBundle?.(specifier);
                }
              }
            }
            delete lowered.$bundle;
          }
          state[key] = lowered;
          replaced[key] = lowered;
        } catch (error) {
          failures.push(`${label}: its class could not lower it: ${errorMessage(error)}`);
        }
      }
      continue;
    }

    try {
      const located = locateClass(def, lookup);
      if (located === undefined) {
        /* A built-in that maps to no class belongs to its own target, or to the interpreter. An
           external class that maps to none fails the build, whatever its timing: no target would
           construct it, so the page would be bound to nothing while the build reports success. */
        if (isExternalClassDef(def)) {
          failures.push(
            `${label} names no class: give it a $src or an imports entry, or enable the ` +
              `extension that provides "${def.$prototype}"`,
          );
        }
        continue;
      }
      const Ctor = await loadClass(located);
      const { value } = await instantiateAndResolve(
        Ctor,
        buildConfig(def, route, projectRoot, state, projectContext),
      );
      assign(key, def, value);
    } catch (error) {
      const hint = def.timing ? "" : ' (set "timing": "client" if it must run in the browser)';
      failures.push(`${label}: ${errorMessage(error)}${hint}`);
    }
  }

  if (requests.length > 0) {
    /* One scope over the state as the classes left it: a `url` may read `$site`, `$page`, constants
       and resolved values, and a runtime-only entry (another `Request`) fails as unresolvable. */
    const scope = buildInitialScope(state);
    await Promise.all(
      requests.map(async ([key, def]) => {
        try {
          const value = await fetchAtBuildTime(def, scope, {
            cache: projectContext.requestCache,
          });
          assign(key, def, value);
        } catch (error) {
          failures.push(`"${key}" ($prototype "Request"): ${errorMessage(error)}`);
        }
      }),
    );
  }

  if (failures.length > 0) {
    throw new Error(
      failures.length === 1
        ? `state entry ${failures[0]}`
        : `${failures.length} state entries could not be resolved: ${failures.join("; ")}`,
    );
  }
  return replaced;
}

/**
 * Whether an entry is a built-in at `timing: "compiler"`. Such an entry has a build-time value only
 * when it is a `Request`, which is fetched; any other is refused.
 */
function isBuiltInAtCompilerTiming(def: JxPrototypeDef): boolean {
  return def.timing === "compiler" && !isExternalClassDef(def);
}

/**
 * The config a class is constructed with during the build: the entry's own keys minus the reserved
 * ones (spec.md §12.3), plus what only the build host knows.
 *
 * @param {JxPrototypeDef} def
 * @param {ClassRoute} route
 * @param {string} projectRoot
 * @param {Record<string, JxStateDefinition>} state - The document's whole state
 * @param {PrototypeProjectContext} projectContext
 * @returns {ExternalClassConfig}
 */
function buildConfig(
  def: JxPrototypeDef,
  route: ClassRoute,
  projectRoot: string,
  state: Record<string, JxStateDefinition>,
  projectContext: PrototypeProjectContext,
): ExternalClassConfig {
  const config: ExternalClassConfig = { ...externalClassConfig(def) };

  // Auto-set basePath from the document's directory if the config has `src` but no `basePath`
  if (config.src && !config.basePath && route.sourcePath) {
    config.basePath = dirname(route.sourcePath);
  }

  // Inject universal context — available to all classes. Extension-loaded sections land under
  // Their section keys (e.g. _project.content for the parser's content collections).
  config._project = {
    config: projectContext.config ?? null,
    root: projectRoot,
    ...projectContext.sections,
  };
  config._document = { route, state };
  return config;
}

/**
 * The project `state` entries a registry class lowers, lowered as the project file declares them.
 *
 * `$site` carries the project's state as written, and every page ships it (compiler.md §8.1). An
 * entry a class lowers must not ship that way, because lowering is what keeps its configuration on
 * the server: an email message's recipients, a connection's sender. So `$site` takes the lowered
 * value in its place, lowered under the project file's own path, which is where the entry is
 * declared (extensions.md §8.3). Any other entry stays as written.
 *
 * @param {string} projectRoot - Absolute path to the project root
 * @param {ProjectConfig} config - The project configuration, whose `state` is lowered
 * @param {PrototypeProjectContext} projectContext - The project context, with its registry
 * @returns {Promise<Record<string, JxStateDefinition>>} The lowered entries, by state key
 */
export function lowerSiteState(
  projectRoot: string,
  config: ProjectConfig,
  projectContext: PrototypeProjectContext,
): Promise<Record<string, JxStateDefinition>> {
  // One build reads one config object, so its pages share one lowering.
  let lowering = siteLowerings.get(config);
  if (lowering === undefined) {
    lowering = lowerSiteEntries(projectRoot, config, projectContext);
    siteLowerings.set(config, lowering);
  }
  return lowering;
}

/** Each config's lowered `$site` entries, while the config object lives. */
const siteLowerings = new WeakMap<ProjectConfig, Promise<Record<string, JxStateDefinition>>>();

/** {@link lowerSiteState}, uncached. */
async function lowerSiteEntries(
  projectRoot: string,
  config: ProjectConfig,
  projectContext: PrototypeProjectContext,
): Promise<Record<string, JxStateDefinition>> {
  const { registry } = projectContext;
  const lowerable = Object.entries(config.state ?? {}).filter(
    ([, def]) =>
      isPrototypeDef(def) &&
      def.timing !== undefined &&
      def.timing !== "compiler" &&
      registry?.byName(def.$prototype)?.capabilities.lower !== undefined,
  );
  if (lowerable.length === 0) {
    return {};
  }
  const site: JxDocument = { imports: config.imports ?? {}, state: Object.fromEntries(lowerable) };
  return resolvePrototypes(
    site,
    { sourcePath: projectFilePath(projectRoot) },
    projectRoot,
    projectContext,
  );
}
