/// <reference lib="dom" />
/**
 * Dynamic route-param helpers for the tab-bar's $params picker.
 *
 * A page like `pages/products/[sku].json` declares its candidate values in a `$paths` block
 * (site-architecture.md §4.3). At build time the compiler expands those into concrete routes
 * (`resolvePathEntries` in `@jxsuite/compiler`); in the studio the core shapes are resolved live,
 * and every extension source is expanded by the backend with that same resolver
 * (`StudioPlatform.resolvePaths`), so the author can pick one value to render. A content
 * collection's values are named by their entries' titles, read through the canvas's own class
 * pipeline. The chosen values are substituted into the canvas render document
 * (`substitutePreviewParams`), and `canvasPageRoute` gives the page's context injection the route
 * the build gives the matching built page (§4.1).
 */

import { routeForPage } from "@jxsuite/site/page-index";
import type { SiteRoute } from "@jxsuite/site/context";
import { documentUrlPattern, dynamicRouteParams } from "@jxsuite/site/routes";
import { pageCount, pagedSource, pageSlice, pagination } from "@jxsuite/site/pagination";
import { getPlatform } from "./platform";
import { REMOTE_TIMEOUT_MS } from "./canvas/iframe-protocol";
import { loadExtensions } from "./format/format-host";
import { withWorkingLanguage, workingLanguage } from "./i18n/working-language";
import { documentBase } from "./canvas/canvas-origin";
import { projectState } from "./store";
import { isJsonObject, isRef, isString } from "@jxsuite/schema/guards";
import { titleFieldOf } from "./content/entry-title";
import { readsState } from "./canvas/repeater-sources";
import type {
  JsonObject,
  JsonValue,
  JxDocumentValue,
  JxMutableNode,
  JxPathsDef,
  JxStateDefinition,
} from "@jxsuite/schema/types";

import type { PathParams } from "@jxsuite/schema/format-registry";
import type { ResolvePathsRequest } from "@jxsuite/protocol/types";
/** Param name → candidate values, in `$paths` declaration order. */
export type ParamValues = Record<string, string[]>;

/** Param name → value → what the value is called: an entry's title, where it has one. */
export type ParamLabels = Record<string, Record<string, string>>;

/** A `$paths` block's candidate values, with the names they go by. */
interface ParamResolution {
  values: ParamValues;
  labels: ParamLabels;
}

/** The page's own `state` and `imports` and its base URL: what a paged `$paths` reads its list from. */
export interface PageSource {
  state?: Record<string, JxStateDefinition> | null | undefined;
  imports?: Record<string, string> | null | undefined;
  docBase?: string | undefined;
}

/** One entry of a resolved ContentCollection, as `/__jx_resolve__` serializes it to JSON. */
interface ResolvedContentEntry {
  id?: JsonValue;
  data?: JsonObject;
}

/**
 * Route derivation is `@jxsuite/site/routes`, re-exported so this module stays the studio's one
 * import for everything `$params`.
 *
 * These two used to be written out here, under a docblock admitting they mirrored the compiler's
 * `fileToRoute`. A mirror is a copy that nothing checks, and a route is the worst place to keep
 * one: a disagreement is a page that renders on the canvas and 404s in a browser. The studio cannot
 * import `@jxsuite/compiler` (its graph carries `sharp` and `esbuild`, and this bundles for a
 * browser), so the rules moved down to the package both CAN import.
 */
export { documentUrlPattern, dynamicRouteParams } from "@jxsuite/site/routes";

/**
 * The `$paths` declaration of an open document. JSON pages carry it on the document root;
 * format-class pages (markdown) keep it in the frontmatter.
 *
 * @param {{
 *   document?: JxMutableNode | null;
 *   frontmatter?: Record<string, JxDocumentValue | undefined> | null;
 * }} doc
 * @returns {JxPathsDef | null}
 */
export function pagePathsDef(doc: {
  document?: JxMutableNode | null;
  frontmatter?: Record<string, JxDocumentValue | undefined> | null;
}) {
  const fromDoc = doc.document?.$paths;
  /* SAFETY: frontmatter `$paths` is the format-page form of the root `$paths` block
     (site-architecture.md §4.3). Its only consumer, loadParamValues, re-checks every JxPathsDef
     shape (array, contentType, values, $ref) before reading it and turns any other value into an
     empty result, so an off-shape block degrades to "no candidates" rather than a crash. */
  const fromFrontmatter = doc.frontmatter?.$paths as JxPathsDef | undefined;
  return fromDoc ?? fromFrontmatter ?? null;
}

const valueCache = new Map<string, Promise<ParamResolution>>();

/** Drop all cached enumerations (e.g. after content files change). */
export function invalidateParamValues() {
  valueCache.clear();
}

/**
 * Enumerate candidate values for each param declared by a `$paths` block. Results are cached per
 * (documentPath, $paths) pair; failures are not cached so a transient backend error retries on the
 * next call.
 *
 * @param {string | null | undefined} documentPath - Cache key component
 * @param {JxPathsDef | null} pathsDef
 * @returns {Promise<ParamValues>}
 */
export function loadParamValues(
  documentPath: string | null | undefined,
  pathsDef: JxPathsDef | null,
  page?: PageSource,
): Promise<ParamValues> {
  return loadParams(documentPath, pathsDef, page).then(({ values }) => values);
}

/**
 * What each candidate value is called, for a `$paths` block that enumerates a content collection:
 * the entry's title (`titleFieldOf`), so a picker offers "Designing for Slowness" rather than
 * `designing-for-slowness`. A value with no title, and every other shape, is absent, and is called
 * by the value itself. Shares {@link loadParamValues}' one read and its cache.
 */
export function loadParamLabels(
  documentPath: string | null | undefined,
  pathsDef: JxPathsDef | null,
): Promise<ParamLabels> {
  return loadParams(documentPath, pathsDef).then(({ labels }) => labels);
}

function loadParams(
  documentPath: string | null | undefined,
  pathsDef: JxPathsDef | null,
  page?: PageSource,
): Promise<ParamResolution> {
  if (!pathsDef) {
    return Promise.resolve({ labels: {}, values: {} });
  }
  let entry = "";
  try {
    const paged = pagedSource(pathsDef);
    entry = paged ? JSON.stringify(page?.state?.[paged.key] ?? null) : "";
  } catch {
    // A malformed paged source resolves to no values below; nothing to key on.
  }
  // Per working language too: the candidates a collection offers are the ones in that language.
  const key = `${documentPath ?? ""}::${JSON.stringify(pathsDef)}::${entry}::${workingLanguage()}`;
  let pending = valueCache.get(key);
  if (!pending) {
    pending = resolveParamValues(pathsDef, documentPath, page).catch((error): ParamResolution => {
      valueCache.delete(key);
      console.warn("page-params: failed to enumerate $paths values:", error);
      return { labels: {}, values: {} };
    });
    valueCache.set(key, pending);
  }
  return pending;
}

/**
 * Resolve one `$paths` shape to values, mirroring the compiler's `resolvePathEntries`.
 *
 * @param {JxPathsDef} pathsDef
 * @param {string | null | undefined} documentPath - The page the values are for
 * @returns {Promise<ParamValues>}
 */
async function resolveParamValues(
  pathsDef: JxPathsDef,
  documentPath: string | null | undefined,
  page?: PageSource,
): Promise<ParamResolution> {
  // Paged list: the page number fills the route's one remaining parameter. `each` fills the other
  // From its own source; the list is resolved per value at build time, so the picker offers page 1
  // And the canvas pages whatever the chosen value resolves to.
  let paged: ReturnType<typeof pagedSource> = null;
  try {
    paged = pagedSource(pathsDef);
  } catch {
    return { labels: {}, values: {} };
  }
  if (paged) {
    return resolvePagedValues(paged, documentPath, page);
  }

  // Legacy: array of param objects — group values per param key
  if (Array.isArray(pathsDef)) {
    const out: ParamValues = {};
    for (const entry of pathsDef) {
      for (const [param, value] of Object.entries(entry)) {
        pushValue(out, param, value);
      }
    }
    return { labels: {}, values: out };
  }

  // Explicit values: { values: ["en", "fr"], param: "lang" }
  if ("values" in pathsDef && Array.isArray(pathsDef.values)) {
    const param = pathsDef.param ?? "value";
    const out = { [param]: [] } satisfies ParamValues;
    for (const value of pathsDef.values) {
      pushValue(out, param, value);
    }
    return { labels: {}, values: out };
  }

  // Data file ref: { "$ref": "./data/products.json", param: "id", field: "sku" } — `$ref` also
  // Reaches here as an open discriminator key, so narrow to a non-empty string.
  if ("$ref" in pathsDef && isString(pathsDef.$ref) && pathsDef.$ref) {
    const param = pathsDef.param ?? "id";
    const field = pathsDef.field ?? "id";
    const content = await getPlatform().readFile(pathsDef.$ref.replace(/^\.\//, ""));
    // SAFETY: JSON.parse only ever produces JSON values.
    const data = JSON.parse(content) as JsonValue;
    const out = { [param]: [] } satisfies ParamValues;
    if (!Array.isArray(data)) {
      return { labels: {}, values: out };
    }
    for (const item of data) {
      pushValue(out, param, isJsonObject(item) ? (item[field] ?? item.id ?? item) : item);
    }
    return { labels: {}, values: out };
  }

  // Any other object is an extension source (the parser's `contentType`, the connector's `table`):
  // The backend runs the build's own expansion, so no discriminator is mirrored here. A backend
  // Without the route offers nothing for it.
  const { resolvePaths } = getPlatform();
  if (!resolvePaths) {
    return { labels: {}, values: {} };
  }
  const request: ResolvePathsRequest = { paths: pathsDef };
  if (documentPath) {
    request.page = documentPath;
  }
  // The working language, as a class entry carries it as `$locale` (studio.md §20.6).
  const language = workingLanguage();
  if (language) {
    request.locale = language;
  }
  const { entries } = await resolvePaths(request);
  const out: ParamValues = {};
  for (const entry of entries) {
    for (const [param, value] of Object.entries(entry)) {
      if (param !== "_meta") {
        pushValue(out, param, value);
      }
    }
  }
  return { labels: await contentLabels(pathsDef, documentPath), values: out };
}

/**
 * What a content collection's values are called, for a `$paths` block that enumerates one: the
 * entry's title (`titleFieldOf`), read through the canvas's own class pipeline. The values come
 * from the backend's expansion; only their names come from here, so a platform without
 * `resolveClass`, a class the enabled extensions do not provide, or a read that fails, leaves the
 * values called by themselves.
 *
 * Posted as the page posts its own entry (studio.md §20.6): with the page's URL as `$base` and the
 * working language as `$locale` (resolveStateEntry adds it), so the titles are the ones of the
 * entries the page's `ContentEntry` finds.
 *
 * @param {JxPathsDef} pathsDef
 * @param {string | null | undefined} documentPath
 * @returns {Promise<ParamLabels>}
 */
async function contentLabels(
  pathsDef: JxPathsDef,
  documentPath: string | null | undefined,
): Promise<ParamLabels> {
  if (Array.isArray(pathsDef) || !("contentType" in pathsDef) || !getPlatform().resolveClass) {
    return {};
  }
  const { contentType } = pathsDef;
  if (!isString(contentType) || !contentType) {
    return {};
  }
  const param = pathsDef.param ?? "slug";
  const field = pathsDef.field ?? "id";
  const labels: Record<string, string> = {};
  try {
    const base = documentPath ? pageBase(documentPath) : null;
    const resolved = await resolveStateEntry(
      { $prototype: "ContentCollection", contentType },
      undefined,
      base ?? undefined,
    );
    if (!Array.isArray(resolved)) {
      return { [param]: labels };
    }
    /* SAFETY: a resolved ContentCollection is its entries array, each `{ id, data }`; an off-shape
       entry reads as having no id or title and is skipped, and a null throws below. */
    for (const entry of resolved as ResolvedContentEntry[]) {
      const value = field === "id" ? entry.id : (entry.data?.[field] ?? entry.id);
      const title = entryTitle(entry.data);
      if (title && value !== null && value !== undefined && value !== "") {
        labels[String(value)] ??= title;
      }
    }
  } catch {
    return {};
  }
  return { [param]: labels };
}

/** An entry's title, by the field Content lists it by, or null when it has none. */
function entryTitle(data: JsonObject | undefined): string | null {
  if (!data) {
    return null;
  }
  const key = titleFieldOf(null, data);
  const title = key === null ? undefined : data[key];
  return isString(title) && title.trim() ? title.trim() : null;
}

/**
 * The page numbers of a paged `$paths`, with the values of its `each` source beside them.
 *
 * @param {NonNullable<ReturnType<typeof pagedSource>>} paged
 * @param {string | null | undefined} documentPath
 * @param {PageSource} [page]
 */
async function resolvePagedValues(
  paged: NonNullable<ReturnType<typeof pagedSource>>,
  documentPath: string | null | undefined,
  page?: PageSource,
): Promise<ParamResolution> {
  const params = dynamicRouteParams(documentPath);
  const outer = paged.each
    ? /* SAFETY: `each` is a `$paths` source (an object or a legacy array), which pagedSource checked. */
      await resolveParamValues(paged.each as JxPathsDef, documentPath, page)
    : { labels: {}, values: {} };
  const filled = paged.each ? eachParamNames(paged.each) : [];
  const pageParam = params.find((name) => !filled.includes(name));
  if (pageParam === undefined || params.length - filled.length !== 1) {
    return { labels: {}, values: {} };
  }
  let count = 1;
  if (!paged.each) {
    const items = await resolveStateEntry(page?.state?.[paged.key], page?.imports, page?.docBase);
    if (!Array.isArray(items)) {
      return { labels: {}, values: {} };
    }
    count = pageCount(items.length, paged.pageSize);
  }
  const numbers = Array.from({ length: count }, (_, index) => String(index + 1));
  return { labels: outer.labels, values: { ...outer.values, [pageParam]: numbers } };
}

/**
 * The `$src` of a class by the name a `$prototype` gives it, as the build looks it up: the
 * document's own `imports`, then the enabled extensions' manifest classes (spec.md §12.5). Null
 * when no class is found: Studio names no extension's class itself (extensions.md §2).
 *
 * @param {string} name
 * @param {Record<string, string> | null} [imports]
 * @returns {Promise<string | null>}
 */
async function classSrc(
  name: string,
  imports?: Record<string, string> | null,
): Promise<string | null> {
  const declared = imports?.[name];
  if (declared) {
    return declared;
  }
  const extensions = await loadExtensions();
  for (const ext of extensions) {
    const cls = ext.classes?.find((c) => c.name === name);
    if (cls) {
      return cls.path;
    }
  }
  return null;
}

/**
 * The URL a page posts its class entries from, as the canvas forms it (`canvas-live-render.ts`):
 * its path under the document base. Null when the base cannot be formed, so the picker posts as it
 * did before rather than failing to offer anything.
 */
function pageBase(documentPath: string): string | null {
  const base = documentBase(projectState?.projectRoot);
  return URL.canParse(base) ? new URL(documentPath, base).href : null;
}

/**
 * Resolve a state entry the canvas can bake: a literal array as is, a class entry through the PAL
 * (falling back to a plain dev-proxy fetch on platforms that predate `resolveClass`). Null for
 * anything else, including a class with no findable `$src`, which the backend would answer 400.
 *
 * A class entry is posted in the working language (studio.md §20.6), as the canvas's bakes post it:
 * `$locale` is added by {@link withWorkingLanguage}, and the same entry resolves the same way
 * whether it is a bake, a paged list or a `$paths` candidate.
 *
 * @param {JxStateDefinition | undefined} def
 * @param {Record<string, string> | null} [imports]
 * @param {string} [docBase]
 * @returns {Promise<JsonValue | null>}
 */
export async function resolveStateEntry(
  def: JxStateDefinition | undefined,
  imports?: Record<string, string> | null,
  docBase?: string,
): Promise<JsonValue | null> {
  if (Array.isArray(def)) {
    return def;
  }
  if (!isJsonObject(def) || !isString(def.$prototype)) {
    return null;
  }
  const $src = isString(def.$src) ? def.$src : await classSrc(def.$prototype, imports);
  if (!$src) {
    return null;
  }
  const body = withWorkingLanguage<JsonObject>({
    ...def,
    $src,
    ...(docBase && { $base: docBase }),
  });
  const platform = getPlatform();
  if (platform.resolveClass) {
    /* SAFETY: resolveClass hands back the backend's parsed `/__jx_resolve__` response, and that
       endpoint answers with a JSON body, so the value is a JSON value. */
    return platform.resolveClass(body) as Promise<JsonValue>;
  }
  return fetch("/__jx_resolve__", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  }).then((res): Promise<JsonValue> => {
    if (!res.ok) {
      throw new Error(`Class resolution failed: ${res.status}`);
    }
    return res.json();
  });
}

/**
 * Page a paged route's list for the canvas: replace the list's state entry with the chosen page's
 * slice and put `pagination` on `$page`, the way the build does for the matching built page. A
 * no-op for any other `$paths`.
 *
 * @param {JxMutableNode} renderDoc - Mutated in place (the fresh rebuild, never the source doc)
 * @param {JxPathsDef | null} pathsDef
 * @param {Record<string, string>} params - The chosen route params
 * @param {string | null | undefined} documentPath
 * @param {string} [docBase]
 */
export async function applyPreviewPage(
  renderDoc: JxMutableNode,
  pathsDef: JxPathsDef | null,
  params: Record<string, string>,
  documentPath: string | null | undefined,
  docBase?: string,
) {
  let paged: ReturnType<typeof pagedSource> = null;
  try {
    paged = pagedSource(pathsDef ?? undefined);
  } catch {
    return;
  }
  const names = dynamicRouteParams(documentPath);
  const outer = paged?.each ? eachParamNames(paged.each) : [];
  const pageParam = names.find((name) => !outer.includes(name));
  if (!paged || pageParam === undefined || names.length - outer.length !== 1) {
    return;
  }
  const { state } = renderDoc;
  const entry = state?.[paged.key];
  if (!state || entry === undefined) {
    return;
  }
  let items: JsonValue | null = null;
  try {
    items = Array.isArray(entry)
      ? entry
      : await resolveStateEntry(entry, renderDoc.imports, docBase);
  } catch (error) {
    console.warn(`page-params: failed to resolve state.${paged.key} for paging:`, error);
  }
  if (!Array.isArray(items)) {
    return;
  }
  const parsed = Math.trunc(Number(params[pageParam] ?? ""));
  const count = pageCount(items.length, paged.pageSize);
  const number = Number.isNaN(parsed) ? 1 : Math.min(Math.max(parsed, 1), count);
  const urlPattern = documentUrlPattern(documentPath);
  const $page = isJsonObject(state.$page) ? state.$page : {};
  const pager = pagination(urlPattern, number, paged.pageSize, items.length);
  /* A new state object, not an edit of the one read: the render document can still share its
     state with the tab's source document, which the canvas must never change. */
  renderDoc.state = {
    ...state,
    [paged.key]: pageSlice(items, number, paged.pageSize),
    $page: {
      ...$page,
      pagination: {
        first: pager.first,
        itemCount: pager.itemCount,
        last: pager.last,
        next: pager.next,
        number: pager.number,
        pageCount: pager.pageCount,
        pageSize: pager.pageSize,
        pages: pager.pages.map(({ current, number: n, url }) => ({ current, number: n, url })),
        prev: pager.prev,
      },
    },
  };
}

/**
 * The route parameters an `each` source fills, read off its shape without resolving it: the keys of
 * a legacy array's entries, else the source's `param` (named by default as `resolveParamValues`
 * names it).
 */
function eachParamNames(each: JsonObject | JsonValue[]): string[] {
  if (Array.isArray(each)) {
    return [...new Set(each.flatMap((entry) => (isJsonObject(entry) ? Object.keys(entry) : [])))];
  }
  if (isString(each.param)) {
    return [each.param];
  }
  if ("contentType" in each) {
    return ["slug"];
  }
  return ["values" in each ? "value" : "id"];
}

/**
 * @param {ParamValues} out
 * @param {string} param
 * @param {JsonValue | PathParams[string]} value
 */
function pushValue(out: ParamValues, param: string, value: JsonValue | PathParams[string]) {
  if (value === null || value === undefined || value === "") {
    return;
  }
  const str = String(value);
  out[param] ??= [];
  const list = out[param];
  if (!list.includes(str)) {
    list.push(str);
  }
}

/**
 * The route a page is drawn at on the canvas: the build's route for the page with the parameters
 * chosen for its preview (`routeForPage`, `@jxsuite/site/page-index`). `injectContext` takes it to
 * write `$page.url` and `$page.params` (§4.1), so the URL is concrete once a value is chosen and
 * the route pattern before that.
 *
 * @param {string} documentPath - The page's project path
 * @param {Readonly<Record<string, string>>} [params] - The values chosen for its preview
 * @returns {SiteRoute}
 */
export function canvasPageRoute(
  documentPath: string,
  params: Readonly<Record<string, string>> = {},
): SiteRoute {
  return routeForPage(documentPath, params);
}

/**
 * Substitute chosen param values into a canvas render document:
 *
 * - Every `{ "$ref": "#/$params/<name>" }` value with a chosen `<name>` becomes the literal string
 *   (the exact dereference `ContentEntry.resolve()` performs against `route._pathParams`).
 *
 * `$page` is not written here: `injectContext` writes it from the route (`canvasPageRoute`), and
 * the substitution runs after that injection, as `resolvePrototypes` runs after `injectContext` in
 * the build (§4.1).
 *
 * Pure: returns a rebuilt tree. The design/edit render doc shares node references with the tab's
 * source document (stripEventHandlers/prepareForEditMode shallow-rebuild), so in-place mutation
 * here would corrupt the document being edited and saved.
 *
 * @param {JxMutableNode} renderDoc
 * @param {Record<string, string>} params
 * @returns {JxMutableNode}
 */
export function substitutePreviewParams(
  renderDoc: JxMutableNode,
  params: Record<string, string>,
): JxMutableNode {
  if (Object.keys(params).length === 0) {
    return renderDoc;
  }
  /* SAFETY: a render document is a JSON tree (it reaches the canvas iframe by structured clone and
     is serialized back to disk), so its root is a JSON object; substituteObjectRefs rebuilds it key
     for key, replacing only `$params` ref values with strings, so the copy keeps the node's shape. */
  return substituteObjectRefs(renderDoc as JsonObject, params) as JxMutableNode;
}

/**
 * State keys whose entries are class prototypes ($prototype + $src) referencing a route param.
 * These are the entries `substitutePreviewParams` rewrites, and the ones `resolveParamBoundState`
 * bakes.
 *
 * @param {Record<string, JxStateDefinition> | null | undefined} state - The ORIGINAL document state
 *   (with `$ref`s intact — substitution removes the marker)
 * @returns {string[]}
 */
export function paramBoundStateKeys(state: Record<string, JxStateDefinition> | null | undefined) {
  if (!state) {
    return [];
  }
  return Object.keys(state).filter((key) => {
    const entry = state[key];
    return (
      isJsonObject(entry) &&
      isString(entry.$prototype) &&
      isString(entry.$src) &&
      JSON.stringify(entry).includes('"#/$params/') &&
      // A query that also reads another entry waits for it (canvas/repeater-sources.ts).
      !readsState(entry)
    );
  });
}

/** What a wait for a param-bound entry answers with when the time runs out first. */
const PARAM_TIMED_OUT = Symbol("timed out");

/**
 * Resolve substituted class-prototype state entries through the backend and bake the values into
 * `renderDoc.state` — compiler parity: the built site resolves ContentEntry/ContentCollection
 * BEFORE templates run. Without baking, the iframe runtime resolves these entries asynchronously
 * (null on the first render pass), so preview templates like `${state.product.data.title}`
 * dereference null and abort the whole render.
 *
 * Failures leave the entry in place (the runtime's own async resolution remains the fallback).
 *
 * **The render is held for a bounded time**, as `bakeRepeaterSources` holds it: an entry not
 * resolved within `timeoutMs` (the 30 seconds a frame gives a lookup of its own) is left as written
 * and said in the console. A local backend answers at once, but a session's `/resolve` may first
 * fetch cold content from the forge, and one that hangs would otherwise hold the whole canvas
 * render with nothing drawn to say why.
 *
 * @param {JxMutableNode} renderDoc - The substituted render doc (mutated in place — it is the fresh
 *   rebuild from substitutePreviewParams, never the source doc)
 * @param {string[]} keys - From paramBoundStateKeys(originalDoc.state)
 * @param {string | undefined} docBase - Document base URL for relative-$src rebasing
 * @param {number} timeoutMs - How long the render waits for each entry
 */
export async function resolveParamBoundState(
  renderDoc: JxMutableNode,
  keys: string[],
  docBase?: string,
  timeoutMs: number = REMOTE_TIMEOUT_MS,
) {
  if (keys.length === 0) {
    return;
  }
  const platform = getPlatform();
  const { resolveClass } = platform;
  if (!resolveClass) {
    return;
  }
  const { state } = renderDoc;
  if (!state) {
    return;
  }
  await Promise.all(
    keys.map(async (key) => {
      /* Keys come from paramBoundStateKeys, which only selects plain-object entries; substitution
         keeps such an entry an object unless the whole entry was a param ref (then a string). */
      const entry = state[key];
      if (!isJsonObject(entry)) {
        return;
      }
      const body = withWorkingLanguage({ ...entry });
      if (docBase) {
        body.$base = docBase;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<typeof PARAM_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(PARAM_TIMED_OUT), timeoutMs);
      });
      try {
        const value = await Promise.race([resolveClass.call(platform, body), late]);
        if (value === PARAM_TIMED_OUT) {
          console.warn(
            `page-params: no answer for state.${key} in ${Math.round(timeoutMs / 1000)} seconds; ` +
              "drawn as written",
          );
          return;
        }
        /* SAFETY: the backend answers with the class's resolved JSON value (no `$prototype`), which
           the runtime reads as a naked-value state entry, so it is a JxStateDefinition. */
        state[key] = value as JxStateDefinition;
      } catch (error) {
        console.warn(`page-params: failed to resolve state.${key} for preview:`, error);
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}

/**
 * @param {JsonValue} node
 * @param {Record<string, string>} params
 * @returns {JsonValue} — a rebuilt copy with matched param refs replaced by literals
 */
function substituteParamRefs(node: JsonValue, params: Record<string, string>): JsonValue {
  const replaced = paramRefValue(node, params);
  if (replaced !== null) {
    return replaced;
  }
  if (Array.isArray(node)) {
    return node.map((item) => substituteParamRefs(item, params));
  }
  return isJsonObject(node) ? substituteObjectRefs(node, params) : node;
}

/**
 * @param {JsonObject} node
 * @param {Record<string, string>} params
 * @returns {JsonObject} — a rebuilt copy of every member, param refs replaced by literals
 */
function substituteObjectRefs(node: JsonObject, params: Record<string, string>): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(node)) {
    out[key] = substituteParamRefs(value, params);
  }
  return out;
}

/**
 * The chosen literal for a `{ "$ref": "#/$params/<name>" }` value, or null when the value is not a
 * param ref (or no value was chosen for it).
 *
 * @param {JsonValue} value
 * @param {Record<string, string>} params
 * @returns {string | null}
 */
function paramRefValue(value: JsonValue, params: Record<string, string>) {
  if (!isRef(value) || !value.$ref.startsWith("#/$params/")) {
    return null;
  }
  return params[value.$ref.slice("#/$params/".length)] ?? null;
}
