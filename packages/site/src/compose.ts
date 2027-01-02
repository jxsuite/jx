/**
 * Composing one page — routing, layout, `<head>` and context — over a project's working tree.
 *
 * Every rule here belongs to a sibling module in this package, not to this one: a page's URL
 * ({@link ./routes.ts}), the layout it wraps in ({@link ./layout.ts}), the `<head>` those merge
 * into ({@link ./head-merger.ts}) and the `$site`/`$page` state it binds against
 * ({@link ./context.ts}) are each decided in exactly one place, so a live render and `jx build`
 * cannot quietly disagree about what a route is. What is written here is only the assembly, and the
 * IO is injected — the same function reads off a disk, out of a Durable Object's SQLite table, or
 * over `fetch`.
 *
 * Two things the build does are deliberately NOT done:
 *
 * **`$paths` is not expanded.** Expanding a dynamic route means resolving a content collection or
 * running a module. It is also not needed: this serves on demand, so `/blog/hello` MATCHES
 * `pages/blog/[slug].json` and takes `slug` from the URL. What is lost is knowing which concrete
 * pages exist — `/blog/anything` renders — and that is the right trade for a surface whose job is
 * "show me this page".
 *
 * **No state is resolved and no translation set is known.** The build evaluates a templated `title`
 * or description against the page's state before a layout reads `$page`, and derives
 * `$page.alternates` from every route of the site. This composes one page from one URL, so a
 * templated title reads as written in `$page.title`, and `$page.alternates` is absent
 * (site-architecture.md §5.5). The browser tab is the exception: the shell binds it after mount.
 *
 * **`imports` are not rebased.** The build rewrites a project-level relative import onto the page's
 * own directory because the output tree has a different shape from the source tree. This serves the
 * source tree at the origin root, where the authored path already means what it says.
 */

import {
  compareRoutes,
  fileToRoute,
  fillRoutePattern,
  isRoutedPageFile,
  matchRoute,
} from "./routes.ts";
import type { FileRoute } from "./routes.ts";
import { LayoutCycleError, readPageFacts, resolveLayout } from "./layout.ts";
import { mergeHead } from "./head-merger.ts";
import type { HeadMergeContext } from "./head-merger.ts";
import { injectContext } from "./context.ts";
import { pageIndex, translationsFor } from "./page-index.ts";
import { resolveShadowMode } from "@jxsuite/runtime/css";
import type { ToggleState } from "@jxsuite/runtime/css";
import { inheritableFormulas } from "@jxsuite/runtime/expression";
import { qualifyScripts, withoutModuleScripts } from "@jxsuite/schema/document-scripts";
import {
  isNonNullObject,
  isString,
  isTemplateString,
  tagNameCandidates,
} from "@jxsuite/schema/guards";
import {
  localeDirection,
  localeOfRoute,
  resolveI18n,
  singleOriginI18n,
} from "@jxsuite/schema/locale";
import { isNativeDocumentPath, parseNativeDocument } from "@jxsuite/schema/jxn";
import type {
  JxDocument,
  JxElement,
  JxHeadEntry,
  JsonValue,
  JxStateDefinition,
  ProjectConfig,
  TextDirection,
} from "@jxsuite/schema/types";
import { PROJECT_FILE_NAMES, parseProjectSource } from "@jxsuite/schema/project-file";

/** Everything the composer settled about a page before a renderer sees it. */
export interface ComposedPage {
  doc: JxDocument;
  head: JxHeadEntry[];
  lang: string;
  dir: TextDirection;
  /**
   * The project's pure named formulas a component inherits (spec.md §13.4), when it has any. The
   * page has them in its own `state` already; a component's document is fetched as written, so the
   * shell hands these to the runtime before it renders.
   */
  formulas?: Record<string, JxStateDefinition>;
  /**
   * The page's `title` when it is a template. This composes no state, so the shell writes the tab's
   * title from it once the runtime has built the page's scope.
   */
  titleTemplate?: string;
  /**
   * The project's `defaults.shadow` when it names a mode (spec.md §16.6), so the page's components
   * render into the tree a build would give them. Absent for light DOM, and for a value that is not
   * a mode, which reads as light here as it does in a build.
   */
  shadow?: ToggleState;
  /**
   * The locale the route serves, as a build gives it to `_document.route.locale`: absent in a
   * project with no `i18n`. Not `lang`, which a page's `$lang` or `defaults.lang` can override and
   * which need not be a declared locale. The shell hands it to the runtime's resolve proxy, whose
   * `$base` at the origin root names no language (server.md §3.2).
   */
  locale?: string;
  /**
   * The route the page was composed for, as a build gives it to a class's `_document.route`: the
   * parameters by the names a build gives them, the page's source path and its filled URL. A host
   * that resolves the page's build-time state on its own side (`bake-state.ts`) hands it on.
   */
  route: ComposedRoute;
}

/** A composed page's route, in the shape a build hands a class (`_document.route`). */
export interface ComposedRoute {
  _pathParams: Record<string, string>;
  sourcePath: string;
  urlPattern: string;
}

/**
 * Turning a non-JSON document's bytes into a document, or null when this host has no parser for it.
 *
 * Named for the same reason {@link ./layout.ts}'s `LayoutLoader` is: it is the seam a host fills,
 * and what it decides is whether non-JSON pages render at all. A host with the project's format
 * registry (a Bun server, the desktop app) supplies one and `pages/index.md` composes; a host
 * without one (a Worker, where a format's parser is not reachable) omits it, and the caller gets a
 * named error instead of a blank page.
 */
export type DocumentParser = (
  path: string,
  text: string,
) => Promise<JxDocument | null> | JxDocument | null;

/** Reading the working tree — the one thing this module cannot do for itself. */
export interface SiteIO {
  /** A project file's text, or null when the tree has no such file. */
  read: (path: string) => Promise<string | null>;
  /** Every non-deleted path in the tree. */
  paths: () => readonly string[];
  /** Parse a non-JSON document through its format. Absent where the host has no format registry. */
  parse?: DocumentParser;
}

/** A page file and the route it answers. */
export interface PageRoute extends FileRoute {
  /** Project path of the page source, e.g. `pages/blog/[slug].json`. */
  sourcePath: string;
}

/** The route table, in match order (`site-architecture.md` §4.4). */
export function routeTable(paths: readonly string[]): PageRoute[] {
  return paths
    .flatMap((path) =>
      path.startsWith("pages/") && isRoutedPageFile(path)
        ? [Object.assign(fileToRoute(path), { sourcePath: path })]
        : [],
    )
    .toSorted((a, b) => compareRoutes(a, b) || a.sourcePath.localeCompare(b.sourcePath));
}

/**
 * Read and parse a document, whatever format its extension claims.
 *
 * Every entry naming the document's own script is qualified with the document's path here, as it is
 * read (`spec.md` §23.2): a page is about to be merged onto its layout, and after that nothing
 * records which of the two an entry was written in.
 */
async function readDocument(io: SiteIO, path: string): Promise<JxDocument | null> {
  const text = await io.read(path);
  if (text === null) {
    return null;
  }
  if (isNativeDocumentPath(path)) {
    return ownScripts(parseNativeDocument(text, path), path);
  }
  const parsed = io.parse ? await io.parse(path, text) : null;
  return parsed ? ownScripts(parsed, path) : null;
}

/**
 * A document with its entries naming its own modules by its path, and its module scripts gone. A
 * page merged onto its layout would otherwise carry two documents' module scripts under one root,
 * neither of them an element of the page; every entry already names its own document, and the page
 * fetches the client module from there. The server module is the other reason: a reader is never
 * sent one (`spec.md` §23.2).
 */
function ownScripts(doc: JxDocument, path: string): JxDocument {
  return withoutModuleScripts(qualifyScripts(doc, path));
}

/**
 * The project's configuration, or an empty one when it has none this host can read.
 *
 * Both names are read, because a host that can only fetch has no other way to know which one a
 * project has. A project with both has neither, as it has everywhere else (`site-architecture.md`
 * §2.3).
 */
export async function readProjectConfig(io: SiteIO): Promise<ProjectConfig> {
  const texts = await Promise.all(PROJECT_FILE_NAMES.map((name) => io.read(name)));
  const found = PROJECT_FILE_NAMES.flatMap((name, index) => {
    const text = texts[index];
    return text === null || text === undefined ? [] : [{ name, text }];
  });
  const [only] = found;
  if (!only || found.length > 1) {
    return {};
  }
  try {
    /* Only the syntax is checked here, deliberately: every ProjectConfig member is optional, and
       shape checking is `validateProject`'s job against the per-project schema, which `jx build`
       runs and a live preview of a half-edited config must not refuse over. */
    return parseProjectSource(only.text, only.name);
  } catch {
    /* A project whose config does not parse, or is not I-JSON (schema.md §3.4), still has pages, and refusing to render any of them
       would hide the one error the author can act on behind a blank origin. */
    return {};
  }
}

/**
 * Union two `$elements` lists, keeping declaration order and dropping repeats.
 *
 * An entry is either a bare specifier (a string) or a `{ $ref }`; both are keyed by the thing they
 * name, so a page and its layout declaring the same component register it once.
 */
export function unionElements(
  ...lists: (readonly (string | JxElement)[] | undefined)[]
): (string | JxElement)[] | undefined {
  const seen = new Set<string>();
  const merged: (string | JxElement)[] = [];
  for (const entry of lists.flatMap((list) => list ?? [])) {
    /* An authored list can hold a `null` its type does not admit; it is keyed by its own JSON
       (`"null"`) like any other entry without a `$ref`, rather than throwing. */
    const ref = isNonNullObject(entry) ? entry.$ref : undefined;
    const key = isString(entry) ? entry : (ref ?? JSON.stringify(entry));
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(entry);
    }
  }
  return merged.length > 0 ? merged : undefined;
}

/** A component file in the project's own library, keyed by the tag it defines. */
const COMPONENT_FILE = /^components\/([^/]+-[^/]*)\.(?:json|jxn)$/;

/**
 * A `$ref`'s project path, so the same file written from two places is one key.
 *
 * A layout says `../components/nav.json` and a page says `./components/nav.json` for one file. Both
 * resolve against the shell's base rather than against the document that wrote them, so both name
 * `/components/nav.json` — and comparing the raw strings would register it twice.
 */
function refPath(ref: string): string {
  return new URL(ref, "file:///").pathname;
}

/** A custom element's opening tag inside an `innerHTML` string. */
const MARKUP_TAG = /<([a-z][\w.]*-[\w.-]*)/gi;

/**
 * Every custom-element tag a document names, at any depth, and every document file it points at.
 *
 * The walk is over the whole tree rather than over `children`, because the runtime renders from
 * more than that: a repeater's `map`, a `$switch`'s `cases`, element trees held in `state` (a baked
 * content entry's `$children`), a tag chosen by an expression and `innerHTML`. Naming too much is
 * harmless: a tag counts only when the project has a component for it.
 */
function collectTagNames(
  value: JxDocument | JsonValue,
  tags: Set<string>,
  refs: Set<string>,
): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectTagNames(item, tags, refs);
    }
    return;
  }
  if (!isNonNullObject(value)) {
    return;
  }
  /* SAFETY: a document is parsed JSON or composed from it, so every value it holds is JSON. */
  for (const [key, held] of Object.entries(value) as [string, JsonValue][]) {
    if (key === "tagName") {
      for (const tag of tagNameCandidates(held)) {
        tags.add(tag);
      }
    } else if (key === "innerHTML" && isString(held)) {
      for (const match of held.matchAll(MARKUP_TAG)) {
        tags.add(String(match[1]).toLowerCase());
      }
    } else if (key === "$ref" && isString(held) && isNativeDocumentPath(held)) {
      refs.add(held);
    }
    collectTagNames(held, tags, refs);
  }
}

/**
 * The tree files a `$ref` may name. A composed document merges layouts, so which directory a ref
 * was written against is gone by now; every file it could be is read, for the reason over-naming a
 * tag is harmless.
 */
function filesForRef(io: SiteIO, ref: string): string[] {
  const tail = ref.replace(/^(?:\.{0,2}\/)+/, "");
  return [...io.paths()].filter((path) => path === tail || path.endsWith(`/${tail}`));
}

/**
 * The project components a document USES, as `$elements` entries it never declared.
 *
 * `$elements` is a declaration, and almost nothing declares one: across the shipped starters a
 * layout names the chrome it uses and no page names anything, because in a BUILD it does not have
 * to — the compiler scans the rendered HTML for tags it compiled and emits a module script per tag
 * (`site-build.ts`, `injectComponentScripts`). The studio canvas reaches the same answer a third
 * way, walking the document against its component registry. Only this composer took `$elements`
 * literally, so a page rendered its own components as inert unknown tags while the canvas beside it
 * rendered them correctly — and, as everywhere else in this area, with nothing reported anywhere.
 *
 * The walk is transitive, which the other two auto-discoveries are not: a component's own tags are
 * found by reading it, so `sa-pricing` bringing `sa-check-item` registers both. The build gets that
 * for free by scanning HTML it has already rendered; here the definition has to be opened. It is
 * bounded by the components a page actually reaches, and each is opened once.
 *
 * Only native components are discoverable, because a `$ref` is resolved by the browser: the runtime
 * fetches the file and parses it as a document, so a component in a format needing an extension's
 * parser cannot be registered this way whoever discovers it. A `.jxn` component qualifies because
 * this origin answers it as JSON (`serve.ts`).
 */
async function discoverElements(io: SiteIO, doc: JxDocument): Promise<{ $ref: string }[]> {
  const available = new Map<string, string>();
  for (const path of io.paths()) {
    const tag = COMPONENT_FILE.exec(path)?.[1];
    if (tag !== undefined) {
      available.set(tag, path);
    }
  }
  if (available.size === 0) {
    return [];
  }

  /* What the document already declares, at any level: the union above has run, so this is the
     page's, the layout's and the project's together. A declared entry is still WALKED — it may
     bring components of its own — it is just not declared a second time. */
  const declared = new Set<string>();
  for (const entry of doc.$elements ?? []) {
    const ref = isNonNullObject(entry) ? entry.$ref : undefined;
    if (isString(ref)) {
      declared.add(refPath(ref));
    }
  }

  const discovered: { $ref: string }[] = [];
  const opened = new Set<string>();
  const registered = new Set<string>();
  let frontier: JxDocument[] = [doc];
  while (frontier.length > 0) {
    const tags = new Set<string>();
    const refs = new Set<string>();
    for (const node of frontier) {
      collectTagNames(node, tags, refs);
    }
    const next: JxDocument[] = [];
    const open = async (path: string) => {
      if (opened.has(path)) {
        return;
      }
      opened.add(path);
      const definition = await readDocument(io, path);
      if (definition) {
        next.push(definition);
      }
    };
    /* Registered apart from opened: a `$ref` may have opened a component's file before any
       document was read that names its tag. */
    for (const tag of tags) {
      const path = available.get(tag);
      if (path === undefined || registered.has(path)) {
        continue;
      }
      registered.add(path);
      const ref = `./${path}`;
      if (!declared.has(refPath(ref))) {
        discovered.push({ $ref: ref });
      }
      await open(path);
    }
    /* A `$ref`'d file, a switch case above all, is opened for the components it names. One that
       cannot be read adds none: composing the page is not where it fails, whatever fetches it is. */
    for (const ref of refs) {
      for (const path of filesForRef(io, ref)) {
        await open(path).catch(() => {});
      }
    }
    frontier = next;
  }
  return discovered;
}

/** Add to a composed document's `$elements` every project component it names and does not declare. */
export async function registerUsedComponents(io: SiteIO, doc: JxDocument): Promise<void> {
  const elements = unionElements(doc.$elements, await discoverElements(io, doc));
  if (elements) {
    doc.$elements = elements;
  }
}

/**
 * Why a route could not be composed — a sentence for the reader, not a stack trace.
 *
 * The constructor is explicit rather than a `name` field initializer, and that is a coverage fact
 * rather than a style one: a class field on a subclass synthesizes a constructor, Bun counts that
 * synthesized function, and `new ComposeError(...)` never marks it entered — V8 attributes the call
 * to `Error`. The file then sits at 14/15 functions forever with every line covered, which reads
 * like an untested branch and is not one. Writing the constructor out is what makes the count
 * true.
 */
export class ComposeError extends Error {
  override readonly name: string;

  constructor(message: string) {
    super(message);
    this.name = "ComposeError";
  }
}

/**
 * Compose the page a URL asks for, or null when no route claims it.
 *
 * @param {SiteIO} io - Reads the working tree
 * @param {readonly PageRoute[]} routes - The table, in match order
 * @param {ProjectConfig} config - The project's configuration
 * @param {string} pathname - The request path, e.g. `/blog/hello/`
 */
export async function composeRoute(
  io: SiteIO,
  routes: readonly PageRoute[],
  config: ProjectConfig,
  pathname: string,
): Promise<ComposedPage | null> {
  const match = matchRoute(routes, pathname);
  if (!match) {
    return null;
  }
  return composePage(io, match.route, config, match.params);
}

/** Compose one known route with known parameters. */
export async function composePage(
  io: SiteIO,
  route: PageRoute,
  config: ProjectConfig,
  params: Record<string, string>,
): Promise<ComposedPage> {
  const pageDoc = await readDocument(io, route.sourcePath);
  if (!pageDoc) {
    throw new ComposeError(
      `${route.sourcePath} could not be read as a page. Only .json and .jxn pages render here; other formats need their extension's parser, which this host does not run.`,
    );
  }

  /* Read before a layout wraps the page: the wrapped document is a clone of the outermost layout,
     so its `title` and `$lang` are that layout's (site-architecture.md §5.5). */
  const facts = readPageFacts(pageDoc);
  const url = fillRoutePattern(route.urlPattern, params);

  /* Every layout the loader returns, innermost first because `layoutLevels` loads in that order. */
  const layouts: JxDocument[] = [];
  let merged: JxDocument;
  try {
    merged = await resolveLayout(pageDoc, config, async (ref) => {
      const doc = await readDocument(io, ref.replace(/^\.\//, ""));
      if (!doc) {
        throw new ComposeError(`Layout not found: ${ref}`);
      }
      layouts.push(doc);
      return doc;
    });
  } catch (error) {
    throw error instanceof LayoutCycleError ? new ComposeError(error.message) : error;
  }

  /*
   * `$elements` is legal on the page AND on every layout, and `resolveLayout` merges none of them
   * into another document, so the composed document has only the OUTERMOST layout's, and every
   * custom element a page or an inner layout declared for itself goes unregistered. The compiler
   * reads every document for exactly this reason (`site-build.ts`, "a page of inert unknown
   * elements with no error anywhere"), and the failure is just as quiet here: the runtime renders
   * `<site-card>` into the DOM, nothing defines it, and the browser reports nothing at all. The
   * union is every layout's, outermost first, then the page's.
   */
  const elements = unionElements(
    ...layouts.toReversed().map((layout) => layout.$elements),
    pageDoc.$elements,
  );
  if (elements) {
    merged.$elements = elements;
  }

  /* A live page is served from one origin, so `origin` routing is read as the prefixed tree it is
     underneath (site-architecture.md §13.8): publishing onto origins is the build's concern. */
  const i18n = singleOriginI18n(resolveI18n(config).i18n);
  const siteRoute = {
    _pathParams: pathParams(route, pageDoc, params),
    sourcePath: route.sourcePath,
    urlPattern: url,
  };
  /* The page's translation set, from the project's pages (`page-index.ts`): the same `$page.alternates`
     a built page gets, so the live preview and Studio's canvas answer with one derivation. */
  const translations =
    i18n === null
      ? []
      : translationsFor(
          await pageIndex(io),
          { sourcePath: route.sourcePath, urlPattern: url },
          params,
          i18n,
        );
  injectContext(merged, config, siteRoute, null, i18n, translations, facts);

  /* After `injectContext`, because that is what merges the PROJECT's `$elements` in — discovering
     before it would re-declare every component the project already names for every page. */
  await registerUsedComponents(io, merged);

  const pageHead = [...(facts.head ?? [])];
  const layoutHead = merged.$head ?? [];
  const siteHead = config.$head ?? [];
  const locale = localeOfRoute(url, i18n);
  const lang = facts.lang ?? locale ?? config.defaults?.lang ?? "en";

  const headContext: HeadMergeContext = { lang };
  /* A templated title is read in the browser (`titleTemplate`); until then the tab names the site. */
  if (facts.title !== undefined && !isTemplateString(facts.title)) {
    headContext.title = facts.title;
  }
  if (config.name !== undefined) {
    headContext.siteName = config.name;
  }
  if (config.defaults?.charset !== undefined) {
    headContext.charset = config.defaults.charset;
  }
  const head = mergeHead(siteHead, layoutHead, pageHead, headContext);

  /* `$head` is merged out of the document and rendered into the shell, so leaving it on the
     document would have the runtime inject every entry a second time on mount. */
  delete merged.$head;
  /* The title is read above and `injectContext` has run, so it is no longer anyone's to read. It is
     page metadata and never the root's `title` attribute, which would be a tooltip over the whole
     page: with no layout `merged` IS `pageDoc`, and with one it is a clone of the outermost
     layout, whose own `title` is no more the page's (site-architecture.md §8.1). */
  delete merged.title;

  const composed: ComposedPage = {
    dir: localeDirection(lang),
    doc: merged,
    head,
    lang,
    route: siteRoute,
  };
  const formulas = inheritableFormulas(config.state);
  if (Object.keys(formulas).length > 0) {
    composed.formulas = formulas;
  }
  if (locale !== null) {
    composed.locale = locale;
  }
  if (isTemplateString(facts.title)) {
    composed.titleTemplate = facts.title;
  }
  const shadow = resolveShadowMode(null, config.defaults);
  if (shadow !== null) {
    composed.shadow = shadow;
  }
  return composed;
}

/**
 * The route parameters a page's `$page.params` carries, named as the build names them.
 *
 * {@link matchRoute} keys a catch-all's value `*`, where the build keys it by the page's
 * `$paths.param`, else by the name in the file's brackets (`[...slug]`), so a page reading
 * `state.$page.params.slug` sees the same thing in both.
 */
function pathParams(route: PageRoute, pageDoc: JxDocument, params: Record<string, string>) {
  if (!route.isCatchAll || !("*" in params)) {
    return params;
  }
  const { "*": rest, ...named } = params;
  const paths = pageDoc.$paths;
  const declared =
    isNonNullObject(paths) && !Array.isArray(paths) && "param" in paths ? paths.param : undefined;
  return { ...named, [isString(declared) ? declared : (route.params.at(-1) ?? "*")]: rest };
}
