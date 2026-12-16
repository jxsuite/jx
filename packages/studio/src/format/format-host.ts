/**
 * Format-host — the studio's view of the project's format registry.
 *
 * The host builds the registry from the extensions the project enables in project.json
 * (extensions.md §3, studio.md §8.1); the studio introspects it via the PAL (`listFormats`) and
 * invokes parse/serialize capabilities via `formatAction` (POST /__studio/format in the dev server,
 * RPC on desktop). The studio holds no other format knowledge: `.json` is native, and `.jxn` is
 * read and written here in the same process with the same code as everywhere else (`spec.md` §22),
 * so a host with no extension runtime has it too.
 */

import { hasIcon } from "@jxsuite/ui/icons";
import { setProjectSchemasForMonaco } from "../services/monaco-lazy";
import { getPlatform } from "../platform";
import { contentStore } from "../project-state/store";
import { projectStateLive } from "../project-state/subscription";
import type {
  ExtensionCatalogEntry,
  ExtensionsInfo,
  FormatActionRequest,
  ProjectSchemasResponse,
  StudioPlatform,
} from "../types";
import { isString } from "@jxsuite/schema/guards";
import {
  isJxnPath,
  parseJxn,
  parseProject,
  serializeJxn,
  serializeProject,
} from "@jxsuite/schema/jxn";
import { isProjectConfigPath } from "@jxsuite/schema/project-file";
import type {
  JxDocument,
  JxDocumentValue,
  JxMutableNode,
  ProjectConfig,
} from "@jxsuite/schema/types";
import type { FormatDocumentMode } from "@jxsuite/schema/format-registry";

export interface StudioFormatHints {
  /** A Jx UI kit glyph name, drawn for the format's files by {@link formatIcon}. */
  icon?: string;
  modes?: string[];
  documentMode?: {
    default?: FormatDocumentMode;
    componentWhen?: { frontmatterKey?: string; matches?: string };
  };
  newFileTemplate?: string;
  elements?: {
    block?: string[];
    inline?: string[];
    void?: string[];
    textOnly?: string[];
    /**
     * Per-parent child rules. The registry arrives over the wire unvalidated, so a rule may be a
     * JSON `null`, which every reader treats as a tag the format leaves undeclared.
     */
    nesting?: Record<
      string,
      {
        block?: boolean;
        inline?: boolean;
        directive?: boolean;
        only?: string[];
      } | null
    >;
  };
}

export interface StudioFormat {
  name: string;
  extensions: string[];
  mediaType: string | null;
  documentKinds: string[];
  exportTarget: boolean;
  remote: boolean;
  studio: StudioFormatHints | null;
  capabilities: Record<string, { identifier: string; timing: string[] }>;
}

/**
 * What opening a `.jxn` file is told about its format. It is not in {@link getFormats}, which is
 * what a project chose: Jx Notation is native, so no project has to choose it, and the pickers
 * offer it themselves (`format-choices.ts`).
 */
export const JXN_FORMAT_NAME = "jxn";

const JXN_FORMAT: StudioFormat = {
  capabilities: {
    parse: { identifier: "parse", timing: ["compiler", "server"] },
    serialize: { identifier: "serialize", timing: ["compiler", "server"] },
  },
  documentKinds: ["page", "component"],
  exportTarget: false,
  extensions: [".jxn"],
  mediaType: null,
  name: JXN_FORMAT_NAME,
  remote: false,
  studio: {
    documentMode: { default: "component" },
    // The blank document New File writes as `.json`, in this spelling.
    newFileTemplate: "/- kdl-version 2\n\ndiv {\n    p\n}\n",
  },
};

/**
 * A project file in Jx Notation (`spec.md` §22.5), which is not a document and must never be read
 * as one: its top level is the configuration, not an element. Answered only for the project's own
 * file, so no picker offers it and no other `.jxn` file can reach it.
 */
export const PROJECT_FORMAT_NAME = "jx-project";

const PROJECT_JXN_FORMAT: StudioFormat = {
  capabilities: JXN_FORMAT.capabilities,
  documentKinds: [],
  exportTarget: false,
  extensions: [],
  mediaType: null,
  name: PROJECT_FORMAT_NAME,
  remote: false,
  studio: { documentMode: { default: "component" } },
};

let _formats: StudioFormat[] = [];
let _loaded: Promise<StudioFormat[]> | null = null;
/**
 * The host's format-set token (`formats`, `project-state.md` §4.4) the registry was loaded under,
 * or `null` when no subscription was live. The registry is keyed by it (§11.1): while the store
 * follows the host, a load under another token fetches again.
 */
let _token: string | null = null;

/** The store's format-set token while the subscription is live, `null` otherwise. */
function formatSetToken(): string | null {
  return projectStateLive() ? contentStore.formats : null;
}
/* Bumped by every `refreshFormats()`, so a fetch that was still in flight when the registry was
   dropped cannot write the previous answer back over the one fetched after it. */
let _generation = 0;
/* What the registry last answered with, as a comparable signature. Survives `refreshFormats()` on
   purpose: a refresh that re-fetches the same set changed nothing a listener could have derived. */
let _signature = formatSignature([]);
const _formatListeners = new Set<() => void>();

function formatSignature(formats: readonly StudioFormat[]): string {
  return JSON.stringify(formats);
}

/* Record the set the registry now answers with, and tell the listeners when it is not the set they
   were last told about. A listener that throws must not keep the next one from hearing. */
function noteFormats(formats: readonly StudioFormat[]): void {
  const signature = formatSignature(formats);
  if (signature === _signature) {
    return;
  }
  _signature = signature;
  for (const listener of _formatListeners) {
    try {
      listener();
    } catch {
      // Another subscriber's failure is not this registry's.
    }
  }
}

/**
 * Hear when the format registry starts answering with a different set of formats.
 *
 * The registry is fetched per project and again after a dependency install (a fresh clone has no
 * `node_modules`, so the first fetch answers with none). Anything derived from it, such as which
 * files are routed pages, is stale the moment the set changes, and this is the one signal that says
 * so. Not fired when a re-fetch answers with the set it already had.
 *
 * @param listener - Called with no arguments after the new set is readable through `getFormats()`.
 * @returns Unsubscribe.
 */
export function onFormatsChanged(listener: () => void): () => void {
  _formatListeners.add(listener);
  return () => {
    _formatListeners.delete(listener);
  };
}

/** Load (and cache) the project's format registry from the platform. */
export function loadFormats(): Promise<StudioFormat[]> {
  const token = formatSetToken();
  if (_loaded && token !== null && token !== _token) {
    // Loaded under another format set: the registry it holds is not this one's.
    _generation += 1;
    _loaded = null;
  }
  if (!_loaded) {
    _token = token;
    const generation = _generation;
    _loaded = (async () => {
      let formats: StudioFormat[];
      try {
        const platform = getPlatform();
        /* SAFETY: every backend's formats route serializes its format registry as the records this
           Module declares (`StudioFormat`); the PAL types the payload `unknown[]` only because this
           Module, not `types.ts`, owns that shape. */
        formats = ((await platform.listFormats?.()) as StudioFormat[] | undefined) ?? [];
      } catch {
        formats = [];
      }
      if (generation !== _generation) {
        // Dropped while it was fetching: the fetch that replaced it owns the registry now.
        return formats;
      }
      _formats = formats;
      noteFormats(formats);
      return _formats;
    })();
  }
  return _loaded;
}

/** Invalidate the cached registry and extensions payload (call on project switch). */
export function refreshFormats() {
  _generation += 1;
  _loaded = null;
  _token = null;
  _formats = [];
  _extensionsLoaded = null;
  _extensions = [];
  _catalogLoaded = null;
  _catalog = [];
}

/** Seed the registry directly (tests and hosts that preload format metadata). */
export function setFormats(formats: StudioFormat[]) {
  _generation += 1;
  _token = formatSetToken();
  _formats = formats;
  _loaded = Promise.resolve(formats);
  noteFormats(formats);
}

// ─── Extensions payload (specs/extensions.md §9/§9.1) ────────────────────────

let _extensions: ExtensionsInfo[] = [];
let _extensionsLoaded: Promise<ExtensionsInfo[]> | null = null;

/**
 * Load (and cache) the project's enabled extensions with their project-section contributions.
 * Backed by the platform's optional `listExtensions` member; platforms without it (or failures)
 * degrade to an empty list, hiding descriptor-contributed settings sections.
 */
export function loadExtensions(): Promise<ExtensionsInfo[]> {
  if (!_extensionsLoaded) {
    _extensionsLoaded = (async () => {
      try {
        const platform = getPlatform();
        _extensions = (await platform.listExtensions?.()) ?? [];
      } catch {
        _extensions = [];
      }
      return _extensions;
    })();
  }
  return _extensionsLoaded;
}

/** The last-loaded extensions payload (synchronous access for render paths). */
export function getExtensions(): ExtensionsInfo[] {
  return _extensions;
}

/** Seed the extensions payload directly (tests and hosts that preload it). */
export function setExtensions(extensions: ExtensionsInfo[]) {
  _extensions = extensions;
  _extensionsLoaded = Promise.resolve(extensions);
}

// ─── Extension catalogue (specs/extensions.md §9.2) ──────────────────────────
/* The AVAILABLE half beside the ENABLED half above, cached the same way and for a sharper reason:
   the Extensions section and the AI assistant's system prompt both need "what could this project
   turn on", and `buildSystemPrompt` is synchronous. Two caches would be two answers to one
   question, so there is one, loaded here and read synchronously by both. */

let _catalog: ExtensionCatalogEntry[] = [];
let _catalogLoaded: Promise<ExtensionCatalogEntry[]> | null = null;

/**
 * Load (and cache) what this backend can offer. Backed by the optional `listExtensionCatalog`
 * member; a platform without it (or a failure) degrades to an empty list, and the Extensions
 * section falls back to a typed package name.
 *
 * @returns {Promise<ExtensionCatalogEntry[]>}
 */
export function loadExtensionCatalog(): Promise<ExtensionCatalogEntry[]> {
  if (!_catalogLoaded) {
    _catalogLoaded = (async () => {
      try {
        const platform = getPlatform();
        _catalog = (await platform.listExtensionCatalog?.()) ?? [];
      } catch {
        _catalog = [];
      }
      return _catalog;
    })();
  }
  return _catalogLoaded;
}

/** The last-loaded catalogue (synchronous access for render and prompt paths). */
export function getExtensionCatalog(): ExtensionCatalogEntry[] {
  return _catalog;
}

/** Seed the catalogue directly (tests and hosts that preload it). */
export function setExtensionCatalog(catalog: ExtensionCatalogEntry[]) {
  _catalog = catalog;
  _catalogLoaded = Promise.resolve(catalog);
}

/**
 * Fetch the active project's entry documents ONCE and hand the same payload to every consumer.
 *
 * The backends regenerate entry documents that are missing or older than `project.json` and write
 * them to disk (extensions.md §5.2), so a second concurrent fetch is not a harmless duplicate — it
 * races the first on the same two files. One fetch also guarantees Monaco's diagnostics and the AI
 * assistant's gate judge a document by the SAME schema; when they disagree the model ships work its
 * own tool call called clean and the editor immediately paints red.
 *
 * @param {object} platform - The studio platform (only `fetchProjectSchemas` is consulted)
 * @returns {Promise<void>} Resolves once both consumers have been updated
 */
async function shareProjectSchemas(
  platform: Pick<StudioPlatform, "fetchProjectSchemas">,
): Promise<void> {
  let schemas: ProjectSchemasResponse | null = null;
  try {
    schemas = (await platform.fetchProjectSchemas?.()) ?? null;
  } catch {
    // Editor degradation: both consumers keep the bundled core schemas.
  }
  // Monaco's copy is HELD, not applied: this runs at project activation, and importing monaco-setup
  // Here would fetch the whole editor on every cold load for a code view most sessions never open.
  // `services/monaco-lazy` registers them when an editor is actually created.
  // Fire-and-forget: activation must not wait on Monaco, and a failure degrades to core schemas.
  void setProjectSchemasForMonaco(schemas);
  await import("../services/jx-validate")
    .then(({ applyProjectSchemas }) => applyProjectSchemas(schemas))
    .catch(() => false);
}

/**
 * Fire-and-forget refresh of the extension-facing editor surface after project (re)activation, a
 * `project.json` write, or an `extensions` change: the per-project schemas behind Monaco's
 * diagnostics and the AI assistant's validation gate, plus the descriptor-contributed settings
 * sections. Every module loads lazily — monaco is heavy and the settings registry pulls DOM
 * templates — and all of them degrade silently (core schemas, built-in sections only).
 *
 * @param {object} platform - The studio platform (only `fetchProjectSchemas` is consulted here)
 */
export function refreshExtensionUi(platform: Pick<StudioPlatform, "fetchProjectSchemas">): void {
  void shareProjectSchemas(platform);
  // `installed` is a per-project fact, so an install or a project switch can move
  // Them even when the shipped half has not changed.
  void loadExtensionCatalog();
  void import("../settings/extension-sections")
    .then(({ syncExtensionSettingsSections }) => syncExtensionSettingsSections())
    .catch(() => {
      // Contributed sections also refresh on the next settings-modal open.
    });
}

/** The last-loaded registry (synchronous access for render paths). */
export function getFormats(): StudioFormat[] {
  return _formats;
}

/** Look up the format claiming a file extension (".md" or "md"), optionally by capability. */
export function formatByExtension(ext: string, capability?: string): StudioFormat | undefined {
  const norm = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  if (norm === ".jxn") {
    return JXN_FORMAT;
  }
  return _formats.find(
    (f) => f.extensions.includes(norm) && (!capability || f.capabilities[capability]),
  );
}

/** Look up a format by its class name (the key its extension's manifest lists it under). */
export function formatByName(name: string | null | undefined): StudioFormat | undefined {
  if (!name) {
    return undefined;
  }
  if (name === JXN_FORMAT.name) {
    return JXN_FORMAT;
  }
  return name === PROJECT_JXN_FORMAT.name
    ? PROJECT_JXN_FORMAT
    : _formats.find((f) => f.name === name);
}

/** Error for opening a non-JSON file when no registered format class claims its extension. */
export function noFormatError(path: string): Error {
  return new Error(
    `No format class registered for "${path}". Enable an extension that provides one in ` +
      `project.json "extensions" (e.g. "@jxsuite/parser") and make sure the project's ` +
      `dependencies are installed.`,
  );
}

const warnedGlyphs = new Set<string>();

/**
 * Resolve an extension-declared icon name against the Jx UI kit's glyph manifest (extensions.md §10
 * for a format's `icon`, §9.1 for a settings section's). A name the kit ships is returned; a
 * missing, empty or non-string value is undeclared, silently; any other name is undeclared too,
 * with one console warning per name, because a third-party author has no other signal.
 *
 * @param name - The declared value, as it arrived over the wire.
 * @param owner - Who declared it, for the warning.
 * @returns The glyph name, or undefined when it is undeclared.
 */
export function declaredGlyph(name: string | undefined, owner: string): string | undefined {
  if (!isString(name) || name === "") {
    return undefined;
  }
  if (hasIcon(name)) {
    return name;
  }
  if (!warnedGlyphs.has(name)) {
    warnedGlyphs.add(name);
    console.warn(
      `${owner} declares icon "${name}", which the Jx UI kit does not ship; treating it as undeclared (extensions.md §10)`,
    );
  }
  return undefined;
}

/**
 * The glyph a file row draws for the format claiming its extension: the first class, in registry
 * order, whose declared `icon` the kit ships. Never answers `.json`, which no registry claims.
 *
 * @param path - A file name or path; only the last segment's extension is read.
 * @returns A kit glyph name, or undefined when no claiming class declares a usable one.
 * @docs extending/extensions/formats
 */
export function formatIcon(path: string): string | undefined {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot === -1) {
    return undefined;
  }
  const ext = base.slice(dot).toLowerCase();
  for (const f of _formats) {
    if (!f.extensions.includes(ext)) {
      continue;
    }
    const glyph = declaredGlyph(f.studio?.icon, `Format "${f.name}"`);
    if (glyph) {
      return glyph;
    }
  }
  return undefined;
}

/** The format claiming a file path's extension, if any. */
export function formatForPath(path: string | null | undefined): StudioFormat | undefined {
  if (!path) {
    return undefined;
  }
  if (isProjectConfigPath(path)) {
    // The project's own file is configuration in either spelling, never a document.
    return isJxnPath(path) ? PROJECT_JXN_FORMAT : undefined;
  }
  const dot = path.lastIndexOf(".");
  if (dot === -1) {
    return undefined;
  }
  return formatByExtension(path.slice(dot));
}

/** Registered extensions, optionally filtered by document kind. Never includes ".json". */
export function documentExtensions(kind?: string): string[] {
  const exts = new Set<string>();
  for (const f of _formats) {
    if (kind && !f.documentKinds.includes(kind)) {
      continue;
    }
    for (const e of f.extensions) {
      exts.add(e);
    }
  }
  exts.delete(".json");
  return [...exts];
}

/**
 * The extensions every host reads as a document with no format class to import: JSON and Jx
 * Notation (`spec.md` §22, studio.md §8.5).
 */
export const NATIVE_DOCUMENT_EXTENSIONS: readonly string[] = [".json", ".jxn"];

/** The extension every new native document is written in: Jx Notation (`spec.md` §22). */
export const NATIVE_EXT = ".jxn";

/**
 * The extensions an existing document of `kind` may be read from: the native pair and every
 * extension a format of that kind claims. What FINDS a document, where {@link documentExtensions} is
 * what a format offers to CREATE one in; the native pair is offered by the picker itself
 * (`format-choices.ts` `creationFormats`).
 *
 * @param kind - A document kind, or every kind.
 */
export function readableDocumentExtensions(kind?: string): string[] {
  return [...NATIVE_DOCUMENT_EXTENSIONS, ...documentExtensions(kind)];
}

/**
 * The extensions the build routes under `pages/`: `.json`, `.jxn`, and every extension a page
 * format claims (`discoverPages` in `@jxsuite/compiler` walks with the same set). Waits for the
 * registry, so a Markdown page is never judged unroutable because the formats had not landed yet.
 */
export async function routedPageExtensions(): Promise<string[]> {
  await loadFormats();
  return readableDocumentExtensions("page");
}

/** The default format for new content documents (first content-kind serializer). */
export function defaultContentFormat(): StudioFormat | undefined {
  return _formats.find((f) => f.capabilities.serialize && f.documentKinds.includes("content"));
}

/** The options a format capability is invoked with. */
export interface FormatActionOptions {
  /** `"roundtrip"` asks the format to preserve what it can of the source's own spelling. */
  mode?: string;
  /** Whether the serializer writes a frontmatter block. */
  frontmatter?: boolean;
  /**
   * The text the document was read from: a roundtrip serializer keeps the spelling of whatever did
   * not change (`@jxsuite/parser`'s `source` option).
   */
  source?: string;
}

/**
 * Send one request to the format route (POST /__studio/format, or the desktop RPC of the same
 * name). A serialize request carries the caller's document through unchanged.
 */
async function formatAction(payload: FormatActionRequest): Promise<JxMutableNode | string> {
  const platform = getPlatform();
  if (!platform.formatAction) {
    throw new Error("Platform does not support format actions");
  }
  return platform.formatAction(payload);
}

/** Parse source text into a Jx document via the named format's parse capability. */
export async function formatParse(
  name: string,
  source: string,
  options?: FormatActionOptions,
): Promise<JxMutableNode> {
  if (name === JXN_FORMAT.name) {
    return parseJxn(source);
  }
  if (name === PROJECT_JXN_FORMAT.name) {
    /* SAFETY: a project's configuration in its editing form. Studio edits it with the document
       machinery, whose every member is optional, as it does a `project.json` (`tabs/project-config.ts`). */
    return parseProject(source) as JxMutableNode;
  }
  /* SAFETY: a format class's `parse` capability returns the Jx document it built from the source —
     The contract every format class implements (specs/extensions.md) — and nothing here inspects
     It before `splitFormatDocument` reads its keys. */
  return (await formatAction({
    action: "parse",
    format: name,
    options,
    source,
  })) as JxMutableNode;
}

/**
 * Serialize a Jx document to source text via the named format's serialize capability.
 *
 * `doc` is relayed to the format class verbatim: the document merged with its frontmatter, whose
 * open keys are whatever the format's own parser produced.
 */
export async function formatSerialize(
  name: string,
  doc: JxMutableNode,
  options?: FormatActionOptions,
): Promise<string> {
  if (name === JXN_FORMAT.name) {
    // `source` is what keeps the comments: everything that did not change keeps its exact text.
    // SAFETY: a document in its editing form, and every member of a JxDocument is optional.
    return serializeJxn(doc as JxDocument, options?.source);
  }
  if (name === PROJECT_JXN_FORMAT.name) {
    // SAFETY: a configuration in its editing form, and every member of a ProjectConfig is optional.
    return serializeProject(doc as ProjectConfig, options?.source);
  }
  /* SAFETY: a format class's `serialize` capability returns the source text it wrote — the contract
     Every format class implements (specs/extensions.md) — so the answer is a string. */
  return (await formatAction({
    action: "serialize",
    doc,
    format: name,
    options,
  })) as string;
}

/** A document's frontmatter: the open keys of a Jx node, as a format's parser left them. */
export type FormatFrontmatter = Record<string, JxDocumentValue | undefined>;

/** What {@link splitFormatDocument} makes of a parsed format document. */
export interface SplitFormatDocument {
  document: JxMutableNode;
  frontmatter: FormatFrontmatter;
  mode: FormatDocumentMode;
}

/**
 * Split a parsed format document into { document, frontmatter, mode } per the format's
 * `$studio.documentMode` hints. Component documents (e.g. a frontmatter `tagName` with a hyphen)
 * keep their full shape; content documents separate frontmatter metadata from the body children.
 */
export function splitFormatDocument(
  format: StudioFormat | undefined,
  doc: JxMutableNode,
): SplitFormatDocument {
  const hints = format?.studio?.documentMode;
  const componentWhen = hints?.componentWhen;
  if (componentWhen?.frontmatterKey) {
    const value = doc[componentWhen.frontmatterKey];
    const pattern = componentWhen.matches ? new RegExp(componentWhen.matches) : /./;
    if (isString(value) && pattern.test(value)) {
      return { document: doc, frontmatter: {}, mode: "component" };
    }
  }
  if (hints?.default === "component") {
    return { document: doc, frontmatter: {}, mode: "component" };
  }

  // Content document — children form the root-level body; other keys are frontmatter
  const children = doc.children ?? [];
  if (Array.isArray(children) && children.length === 0) {
    children.push({ children: [], tagName: "p" });
  }

  const documentKeys = new Set(["state", "imports"]);
  const contentDoc: JxMutableNode = { children };
  const frontmatter: FormatFrontmatter = {};
  for (const [key, value] of Object.entries(doc)) {
    if (key === "children") {
      continue;
    }
    if (documentKeys.has(key)) {
      contentDoc[key] = value;
    } else {
      frontmatter[key] = value;
    }
  }

  return { document: contentDoc, frontmatter, mode: "content" };
}
