/**
 * Format-host — node-side FormatHostIO and project registry construction
 *
 * Provides the filesystem/module I/O the shared extension registry needs to run inside the compiler
 * (and dev server). Extensions are declared explicitly in project.json's `extensions` array and
 * discovered through their jx-extension.json manifests; see specs/extensions.md.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { buildExtensionRegistry, EXTENSION_MANIFEST } from "@jxsuite/schema/extension-registry";
import type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
import type {
  FormatHostIO,
  ImplementationExport,
  ProjectBlock,
  SectionProvider,
  StudioHints,
} from "@jxsuite/schema/format-registry";
import { parseScriptSpecifier } from "@jxsuite/schema/document-scripts";
import { extensionMoves, movedTarget } from "@jxsuite/schema/extension-moves";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import { parseClassFile } from "@jxsuite/schema/jxn";
import { parseJson } from "@jxsuite/schema/parse";
import type { JsonObject, JsonValue, ProjectConfig } from "@jxsuite/schema/types";
import { projectFilePath } from "@jxsuite/schema/project-file/node";

import { scriptModuleImporter } from "./script-importer.ts";

export type { ExtensionRegistry } from "@jxsuite/schema/extension-registry";
export type { FormatRegistry, FormatEntry } from "@jxsuite/schema/format-registry";

/**
 * The files an `$implementation` path may mean, in the order they are tried: the literal path, its
 * `src/` read as `dist/`, that built file with a `.ts` extension read as `.js`, and a `.js` read as
 * the `.ts` beside it. See {@link importImplementation} for why each exists.
 *
 * @param {string} path - Absolute path to the implementation module
 * @returns {string[]}
 */
export function implementationCandidates(path: string): string[] {
  const candidates = [path];
  const srcSeg = `${sep}src${sep}`;
  const distSeg = `${sep}dist${sep}`;
  if (path.includes(srcSeg)) {
    const built = path.replace(srcSeg, distSeg);
    candidates.push(built);
    if (built.endsWith(".ts")) {
      candidates.push(`${built.slice(0, -3)}.js`);
    }
  }
  if (path.endsWith(".js")) {
    candidates.push(`${path.slice(0, -3)}.ts`);
  }
  return candidates;
}

/**
 * The file an `$implementation` path names, for a bundler, which needs the file itself where
 * {@link importImplementation} can simply try each import.
 *
 * The candidates are {@link implementationCandidates}', with the source beside the literal path
 * ahead of a built copy: that is the file a Bun import of the literal path loads, so the class a
 * build ran and the class it ships are one source, and a stale `dist/` beside a newer `src/` is not
 * what reaches the browser. A published package has no `src/`, and its built module is found.
 *
 * @param {string} path - Absolute path to the implementation module
 * @returns {string}
 */
export function implementationFile(path: string): string {
  const candidates = implementationCandidates(path);
  const beside = dirname(path);
  const ordered = [
    ...candidates.filter((candidate) => dirname(candidate) === beside),
    ...candidates.filter((candidate) => dirname(candidate) !== beside),
  ];
  const found = ordered.find((candidate) => existsSync(candidate));
  if (found === undefined) {
    throw new Error(`no module at ${path} (tried ${ordered.join(", ")})`);
  }
  return found;
}

/**
 * Import a class $implementation module by absolute path, tolerating source-vs-built layouts. A
 * `.class.json` typically declares `"$implementation": "./markdown.js"` next to its TypeScript
 * source: under Bun the sibling `.ts` resolves directly, while under node the built module lives in
 * the package's `dist/` directory. Tries, in order: the literal path, src/ → dist/, that same file
 * with its `.ts` extension read as `.js` (a descriptor that names its TypeScript source, whose
 * built module is JavaScript), and .js → .ts.
 *
 * @param {string} path - Absolute path to the implementation module
 * @returns {Promise<ImplementationExport>} The module's namespace object, whose named exports (and
 *   `default`) are read by name
 */
export async function importImplementation(path: string): Promise<ImplementationExport> {
  const candidates = implementationCandidates(path);

  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return await import(pathToFileURL(candidate).href);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** The project's own package name, which it may import itself by. */
function projectPackageName(projectRoot: string): string | undefined {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(resolve(projectRoot, "package.json"), "utf8"),
    );
    /* SAFETY: a parsed package.json is an object or null, and only its `name` is read. */
    return (manifest as { name?: string } | null)?.name;
  } catch {
    return undefined;
  }
}

/** The directories an install is writing `node_modules` into now, each with how many are. */
const installing = new Map<string, number>();

/**
 * Run an install into `root`, refusing lookups in any `node_modules` at or under it until it
 * settles. A package can be on disk before the ones it imports, and Bun keeps a failed import as
 * well.
 *
 * @param {string} root - The directory being installed into
 * @param {() => Promise<T>} install
 * @returns {Promise<T>} What `install` answers
 */
export async function refusingLookupsDuring<T>(
  root: string,
  install: () => Promise<T>,
): Promise<T> {
  const dir = resolve(root);
  installing.set(dir, (installing.get(dir) ?? 0) + 1);
  try {
    return await install();
  } finally {
    const rest = (installing.get(dir) ?? 1) - 1;
    if (rest > 0) {
      installing.set(dir, rest);
    } else {
      installing.delete(dir);
    }
  }
}

/** Whether `dir` is, or sits under, a directory being installed into. */
function isBeingInstalled(dir: string): boolean {
  let at = dir;
  while (!installing.has(at)) {
    const parent = dirname(at);
    if (parent === at) {
      return false;
    }
    at = parent;
  }
  return true;
}

/**
 * Whether an installed package holds the one file a subpath names, as far as its `package.json`
 * says. Nothing else is checked: not the package's other files, and not what it imports. Answers
 * true where only the resolver can tell (a bare name, export patterns, folders and conditions).
 */
function holdsSubpath(packageDir: string, subpath: string): boolean {
  let exports: JsonValue | undefined;
  try {
    const file = join(packageDir, "package.json");
    // JSON.parse, as the resolver is no stricter: a repeated key is no reason to refuse a package.
    /* SAFETY: JSON.parse only ever yields JSON values; its `any` return type says nothing more. */
    const manifest = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as JsonValue;
    exports = isJsonObject(manifest) ? (manifest.exports ?? undefined) : undefined;
  } catch {
    return false; // Still being written.
  }
  // Bun resolves `package.json` whatever the exports say, and it has just been read.
  if (subpath === "" || subpath === "package.json") {
    return true;
  }
  if (exports === undefined) {
    // Only a subpath that names a file can be checked: the resolver completes the others.
    return !/\.(?:json|js|mjs|cjs)$/.test(subpath) || existsSync(join(packageDir, subpath));
  }
  if (!isJsonObject(exports)) {
    return false;
  }
  const asked = `./${subpath}`;
  const target = exports[asked];
  if (target === undefined) {
    return Object.keys(exports).some(
      (key) => key.includes("*") || (key.endsWith("/") && asked.startsWith(key)),
    );
  }
  return !isString(target) || existsSync(join(packageDir, target));
}

/**
 * Whether a `node_modules` at or above the project holds the specifier's package, with the file it
 * names, and no install is writing there.
 */
function isInstalledFor(projectRoot: string, specifier: string): boolean {
  const [first = "", second = ""] = specifier.split("/");
  const name = first.startsWith("@") ? `${first}/${second}` : first;
  if (isAbsolute(specifier) || name === projectPackageName(projectRoot)) {
    return true;
  }
  let dir = resolve(projectRoot);
  while (!existsSync(join(dir, "node_modules", name, "package.json"))) {
    const parent = dirname(dir);
    if (parent === dir) {
      return false;
    }
    dir = parent;
  }
  return (
    !isBeingInstalled(dir) &&
    holdsSubpath(join(dir, "node_modules", name), specifier.slice(name.length + 1))
  );
}

/**
 * What to do about a path the installed extension says it has moved (specs/extensions.md §4.1), as
 * the end of the error for not finding it; empty when the package says nothing about it.
 */
function movedNote(projectRoot: string, specifier: string): string {
  const [first = "", second = ""] = specifier.split("/");
  const name = first.startsWith("@") ? `${first}/${second}` : first;
  const { manifestPath } =
    specifier === `${name}/${EXTENSION_MANIFEST}` ? {} : probeExtension(projectRoot, name);
  if (manifestPath === undefined) {
    return "";
  }
  try {
    const manifest = parseJson(readFileSync(manifestPath, "utf8"), manifestPath);
    if (!isJsonObject(manifest) || !isJsonObject(manifest.moved)) {
      return "";
    }
    /* SAFETY: `moved` was just checked to be an object, and `extensionMoves` ignores a member that
       is not a path; the package's name is the one its manifest was resolved by. */
    const moved = manifest.moved as Record<string, string>;
    const to = movedTarget(specifier, extensionMoves([{ moved, name }]));
    return to === null
      ? ""
      : `. ${name} moved it to "${to}". Run "jx migrate" to update the project`;
  } catch {
    return ""; // An unreadable manifest is its own error, where it is loaded.
  }
}

/**
 * Resolve a bare specifier from the PROJECT's own node_modules, and nowhere else.
 *
 * There is deliberately no host fallback (specs/extensions.md §3). Extensions, first-party ones
 * included, reach a project only through its own install, the way a third-party extension must: a
 * host that answered for `@jxsuite/parser` would let a project missing that dependency edit on one
 * machine and fail to build on the next.
 *
 * Some lookups are refused here without asking the runtime's resolver, because Bun keeps a failed
 * one for the life of the process: a package that is not there, one whose named file is not there
 * yet, and anything in a `node_modules` that {@link refusingLookupsDuring} is holding. Under
 * another installer, a half-written package can still get through by a bare name, an export
 * pattern, folder or condition, or through what it imports.
 *
 * @param {string} projectRoot
 * @param {string} specifier - Bare specifier, e.g. "@jxsuite/parser/jx-extension.json"
 * @returns {string} Absolute resolved path
 */
export function resolveFromProject(projectRoot: string, specifier: string): string {
  if (!isInstalledFor(projectRoot, specifier)) {
    throw new Error(
      `Cannot find module "${specifier}" from "${projectRoot}"${movedNote(projectRoot, specifier)}`,
    );
  }
  return createRequire(resolve(projectRoot, "package.json")).resolve(specifier);
}

/**
 * Import a class's own module (spec.md §22.7), bundled from the class file it stands in. One
 * importer for the process, so a module is bundled once for as long as its text stays the same.
 */
const importOwnModule = scriptModuleImporter<ImplementationExport>(
  /* SAFETY: import() resolves to a module namespace, whose members are its exports, which is what
     ImplementationExport names; the export a host takes is checked callable before it is used. */
  (path) => import(pathToFileURL(path).href) as Promise<ImplementationExport>,
);

/**
 * Import a class implementation: a class's own module by its `jx-script:` specifier, anything else
 * as {@link importImplementation} does.
 *
 * @param path - A `jx-script:` specifier, or the absolute path of an implementation module.
 * @param projectRoot - The project root a class's own module bundles against.
 */
export function importClassImplementation(
  path: string,
  projectRoot: string,
): Promise<ImplementationExport> {
  const own = parseScriptSpecifier(path);
  return own
    ? importOwnModule(resolve(projectRoot, own.path), projectRoot, own.side)
    : importImplementation(path);
}

/** Create a node FormatHostIO rooted at a project (bare specifiers resolve from its node_modules). */
export function createNodeFormatIO(projectRoot: string): FormatHostIO {
  return {
    importModule: (path) => importClassImplementation(path, projectRoot),
    loadClass: async (path) =>
      /* SAFETY: either spelling reads to a JSON object or throws, naming the file (parseClassFile
         refuses anything else), and a class descriptor's members are JSON by the class schema. */
      parseClassFile(readFileSync(path, "utf8"), path) as JsonObject,
    loadJson: async (path) => parseJson(readFileSync(path, "utf8"), path),
    resolvePath: (base, ref) => {
      if (ref.startsWith("./") || ref.startsWith("../")) {
        return resolve(dirname(base), ref);
      }
      if (isAbsolute(ref)) {
        return ref;
      }
      return resolveFromProject(projectRoot, ref);
    },
  };
}

/** Where an extension package's manifest resolves from the project, if it does. */
export interface ExtensionResolution {
  /** Resolvable from the PROJECT's own node_modules — the only place an extension resolves from. */
  project: boolean;
  /** The resolved manifest path, when `project` is true. */
  manifestPath?: string;
}

/**
 * Probe whether a project resolves an extension package, without loading it.
 *
 * Probes the MANIFEST rather than the package directory, because the manifest is what the registry
 * resolves (see `loadExtension`): a package present in node_modules whose `exports` map omits
 * `./jx-extension.json` is one whose enablement would throw, so it must not read as resolvable.
 *
 * @param {string} projectRoot - The project whose node_modules is probed
 * @param {string} name - Bare package specifier, e.g. "@jxsuite/parser"
 * @returns {ExtensionResolution}
 */
export function probeExtension(projectRoot: string, name: string): ExtensionResolution {
  try {
    return {
      manifestPath: resolveFromProject(projectRoot, `${name}/${EXTENSION_MANIFEST}`),
      project: true,
    };
  } catch {
    return { project: false };
  }
}

/** Build the extension registry for a project from its project.json `extensions` array. */
export async function buildProjectExtensionRegistry(
  projectRoot: string,
  projectConfig?: ProjectConfig,
): Promise<ExtensionRegistry> {
  return buildExtensionRegistry(
    projectConfig?.extensions,
    createNodeFormatIO(projectRoot),
    projectFilePath(projectRoot),
  );
}

/** A registry of what a project has installed, and the enabled packages it has not. */
export interface InstalledExtensionRegistry {
  registry: ExtensionRegistry;
  /** Bare specifiers `project.json` enables whose manifest the project does not resolve. */
  missing: string[];
}

/**
 * Build the registry an EDITOR needs: every enabled extension the project resolves, skipping the
 * package ones it has not installed yet.
 *
 * A build must fail on a missing extension, and does, through {@link buildProjectExtensionRegistry}.
 * A studio must not: a project opened before its install has run resolves none of its package
 * extensions, and the format list, the extensions panel and the class picker should answer with
 * what is there rather than with an error. `missing` says what was skipped, so the host can say so
 * once instead of logging a resolution stack per request. Relative (local) extensions are never
 * skipped, because no install produces them.
 *
 * @param {string} projectRoot
 * @param {ProjectConfig} [projectConfig]
 * @returns {Promise<InstalledExtensionRegistry>}
 */
export async function buildInstalledExtensionRegistry(
  projectRoot: string,
  projectConfig?: ProjectConfig,
): Promise<InstalledExtensionRegistry> {
  const missing: string[] = [];
  const present: string[] = [];
  for (const specifier of projectConfig?.extensions ?? []) {
    const local = specifier.startsWith("./") || specifier.startsWith("../");
    if (local || probeExtension(projectRoot, specifier).project) {
      present.push(specifier);
    } else {
      missing.push(specifier);
    }
  }
  const registry = await buildExtensionRegistry(
    present,
    createNodeFormatIO(projectRoot),
    projectFilePath(projectRoot),
  );
  return { missing, registry };
}

/**
 * Whether any of a previous build's `missing` packages resolves now — the cache check a host runs
 * so that a registry built before an install does not outlive it.
 *
 * @param {string} projectRoot
 * @param {string[]} missing
 * @returns {boolean}
 */
export function anyNowInstalled(projectRoot: string, missing: string[]): boolean {
  return missing.some((specifier) => probeExtension(projectRoot, specifier).project);
}

/**
 * The one line a host logs for the packages {@link buildInstalledExtensionRegistry} skipped.
 *
 * @param {string[]} missing
 * @returns {string}
 */
export function missingExtensionsNotice(missing: string[]): string {
  const names = missing.map((m) => `"${m}"`).join(", ");
  return (
    `project.json enables ${names}, which this project has not installed, so ` +
    `${missing.length === 1 ? "it is" : "they are"} not loaded. Install the project's dependencies.`
  );
}

// ─── Studio extensions payload ────────────────────────────────────────────────

/** One project-section contribution on the studio wire (specs/extensions.md §9/§9.1). */
export interface ExtensionsPayloadContribution {
  /** The $prototype-visible class name declaring the `project` block. */
  className: string;
  /** The class descriptor's `project` admission block. */
  project: ProjectBlock;
  /** The class descriptor's `$studio` block (settings section vocabulary), when declared. */
  studio: StudioHints | null;
  /**
   * The section's value schema — `properties[<key>]` of the extension's project fragment, which
   * JSON Schema lets be a boolean as well as an object — or null when the extension ships no
   * project fragment (or it lacks the key).
   */
  entrySchema: JsonValue;
  /** The enabled providers this section's entries may name (specs/extensions.md §12), when any. */
  providers?: SectionProvider[];
}

/**
 * The providers a section's entries may name: the connector classes that name the section, whatever
 * extension each is from. The label and the field controls are the class's own `$studio.settings`,
 * in the vocabulary a section owner uses (§9.1).
 */
function sectionProviders(registry: ExtensionRegistry, section: string): SectionProvider[] {
  return registry.connectors().flatMap(({ capabilities, connector, name, studio }) => {
    if (connector?.section !== section) {
      return [];
    }
    const settings = isJsonObject(studio?.settings) ? studio.settings : {};
    const provider: SectionProvider = {
      entrySchema: connector.entrySchema ?? {},
      label: isString(settings.label) ? settings.label : name,
      provider: connector.provider,
      testable: capabilities.testConnection !== undefined,
    };
    const ui = isJsonObject(settings.entry) ? settings.entry.ui : undefined;
    if (isJsonObject(ui)) {
      provider.ui = ui;
    }
    return [provider];
  });
}

/** One manifest class of an extension on the studio wire. */
export interface ExtensionsPayloadClass {
  name: string;
  /** The class's resolved descriptor path. */
  path: string;
  /** Present on a plain state class: one with no admission blocks. */
  state?: boolean;
  /** The descriptor's `$studio.stateDefaults` hint (specs/extensions.md §10), when it is an object. */
  stateDefaults?: JsonObject;
  /** The descriptor's `$studio.stateAction` hint (specs/extensions.md §10), when it is well formed. */
  stateAction?: StateAction;
  /** The descriptor's `$studio.handler` hint (specs/extensions.md §10), when it is well formed. */
  handler?: HandlerHint;
}

/** An entry of a class is an event handler: the Logic tab binds it (specs/extensions.md §10). */
export interface HandlerHint {
  /** The event its quick action binds. */
  event: string;
  /** The quick action's label. */
  label: string;
}

/** A `$studio.handler` hint as the payload carries it, or undefined for one that is malformed. */
export function handlerOf(hint: JsonValue | undefined): HandlerHint | undefined {
  return isJsonObject(hint) && isString(hint.event) && isString(hint.label)
    ? { event: hint.event, label: hint.label }
    : undefined;
}

/** One action the Data panel offers on a state entry of a class (specs/extensions.md §10). */
export interface StateAction {
  label: string;
  /** The mount path the studio posts `{ entry, test: true }` to. */
  post: string;
  icon?: string;
}

/** A `$studio.stateAction` hint as the payload carries it, or undefined for one that is malformed. */
export function stateActionOf(hint: JsonValue | undefined): StateAction | undefined {
  if (!isJsonObject(hint) || !isString(hint.label) || !isString(hint.post)) {
    return undefined;
  }
  if (!hint.post.startsWith("/_jx/")) {
    return undefined;
  }
  const action: StateAction = { label: hint.label, post: hint.post };
  if (isString(hint.icon)) {
    action.icon = hint.icon;
  }
  return action;
}

/** One extension package on the studio wire (the formats route's `extensions` sibling array). */
export interface ExtensionsPayloadEntry {
  specifier: string;
  name: string;
  title?: string;
  description?: string;
  contributions: ExtensionsPayloadContribution[];
  /**
   * Every manifest class of the extension with its resolved descriptor path, in declaration order
   * (additive; lets the studio address a class by `$src` without hardcoding its package layout).
   * Plain state classes (no admission blocks — `$prototype` targets like TableQuery or Session)
   * carry `state: true` plus their `$studio.stateDefaults` hint (specs/extensions.md §10), so the
   * studio can offer them in its add-state picker and seed new defs (e.g. `timing: "client"`).
   */
  classes: ExtensionsPayloadClass[];
}

/**
 * Build the studio-facing extensions payload from a project's extension registry: per extension,
 * its manifest identity plus every project-section contribution paired with the entry schema read
 * from the extension's shipped project fragment. Unreadable fragments degrade to a null entrySchema
 * (the studio renders the section without field metadata).
 *
 * @param {ExtensionRegistry} registry
 * @returns {ExtensionsPayloadEntry[]}
 */
export function buildExtensionsPayload(registry: ExtensionRegistry): ExtensionsPayloadEntry[] {
  const payload: ExtensionsPayloadEntry[] = [];
  for (const ext of registry.extensions) {
    let fragmentProperties: JsonObject = {};
    if (ext.schemas.project) {
      try {
        // SAFETY: JSON.parse only ever yields JSON values; its `any` return type says nothing more.
        const fragment = JSON.parse(readFileSync(ext.schemas.project, "utf8")) as JsonValue;
        const properties = isJsonObject(fragment) ? fragment.properties : undefined;
        fragmentProperties = isJsonObject(properties) ? properties : {};
      } catch {
        fragmentProperties = {};
      }
    }
    const contributions: ExtensionsPayloadContribution[] = [];
    for (const cls of ext.classes) {
      if (!cls.project) {
        continue;
      }
      const contribution: ExtensionsPayloadContribution = {
        className: cls.name,
        entrySchema: fragmentProperties[cls.project.key] ?? null,
        project: cls.project,
        studio: cls.studio,
      };
      const providers = sectionProviders(registry, cls.project.key);
      if (providers.length > 0) {
        contribution.providers = providers;
      }
      contributions.push(contribution);
    }
    const entry: ExtensionsPayloadEntry = {
      classes: ext.classes.map((cls) => {
        const stateDefaults = cls.studio?.stateDefaults;
        const isState =
          cls.project === null &&
          cls.server === null &&
          cls.connector === null &&
          cls.extensions.length === 0 &&
          !cls.store;
        const payloadClass: ExtensionsPayloadClass = { name: cls.name, path: cls.classPath };
        if (isState) {
          payloadClass.state = true;
        }
        if (isJsonObject(stateDefaults)) {
          payloadClass.stateDefaults = stateDefaults;
        }
        const stateAction = stateActionOf(cls.studio?.stateAction);
        if (stateAction) {
          payloadClass.stateAction = stateAction;
        }
        const handler = handlerOf(cls.studio?.handler);
        if (handler) {
          payloadClass.handler = handler;
        }
        return payloadClass;
      }),
      contributions,
      name: ext.manifest.name,
      specifier: ext.specifier,
    };
    if (ext.manifest.title !== undefined) {
      entry.title = ext.manifest.title;
    }
    if (ext.manifest.description !== undefined) {
      entry.description = ext.manifest.description;
    }
    payload.push(entry);
  }
  return payload;
}

/** Error message for an unregistered non-JSON extension, naming the fix. */
export function unknownFormatError(path: string, ext: string): Error {
  return new Error(
    `No format class registered for "${ext}" (${path}). ` +
      `Enable an extension providing this format in project.json "extensions", ` +
      `e.g. "@jxsuite/parser".`,
  );
}
