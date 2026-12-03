/// <reference lib="dom" />
/**
 * Dynamic route-param helpers for the tab-bar's $params picker.
 *
 * A page like `pages/products/[sku].json` declares its candidate values in a `$paths` block
 * (site-architecture.md §4.3). At build time the compiler expands those into concrete routes
 * (`resolvePathEntries` in `@jxsuite/compiler`); in the studio the three core shapes are resolved
 * live, and every extension source is expanded by the backend with that same resolver
 * (`StudioPlatform.resolvePaths`), so the author can pick one value to render. A content
 * collection's values are named by their entries' titles, read through `resolveClass`. The chosen
 * values are substituted into the canvas render document (`substitutePreviewParams`), which mirrors
 * what the compiler's context injection produces for the matching built page.
 */

import { documentUrlPattern } from "@jxsuite/site/routes";
import { getPlatform } from "./platform";
import { loadExtensions } from "./format/format-host";
import { titleFieldOf } from "./content/entry-title";
import { isJsonObject, isRef, isString } from "@jxsuite/schema/guards";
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
): Promise<ParamValues> {
  return loadParams(documentPath, pathsDef).then(({ values }) => values);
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
): Promise<ParamResolution> {
  if (!pathsDef) {
    return Promise.resolve({ labels: {}, values: {} });
  }
  const key = `${documentPath ?? ""}::${JSON.stringify(pathsDef)}`;
  let pending = valueCache.get(key);
  if (!pending) {
    pending = resolveParamValues(pathsDef, documentPath).catch((error): ParamResolution => {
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
 * @param {string | null | undefined} documentPath - The page, whose locale scopes a collection
 * @returns {Promise<ParamValues>}
 */
async function resolveParamValues(
  pathsDef: JxPathsDef,
  documentPath: string | null | undefined,
): Promise<ParamResolution> {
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
  const { entries } = await resolvePaths(request);
  const out: ParamValues = {};
  for (const entry of entries) {
    for (const [param, value] of Object.entries(entry)) {
      if (param !== "_meta") {
        pushValue(out, param, value);
      }
    }
  }
  return { labels: await contentLabels(pathsDef), values: out };
}

/**
 * What a content collection's values are called, for a `$paths` block that enumerates one: the
 * entry's title (`titleFieldOf`), read through the canvas's own ContentCollection pipeline. The
 * values come from the backend's expansion; only their names come from here, so a platform without
 * `resolveClass`, or a read that fails, leaves the values called by themselves.
 */
async function contentLabels(pathsDef: JxPathsDef): Promise<ParamLabels> {
  const platform = getPlatform();
  if (Array.isArray(pathsDef) || !("contentType" in pathsDef) || !platform.resolveClass) {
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
    const resolved = await platform.resolveClass({
      $prototype: "ContentCollection",
      $src: await contentCollectionSrc(),
      contentType,
    });
    if (Array.isArray(resolved)) {
      /* SAFETY: a resolved ContentCollection is its entries array, each `{ id, data }`; an
         off-shape entry reads as having no id or title and is skipped, and a null throws below. */
      for (const entry of resolved as ResolvedContentEntry[]) {
        const value = field === "id" ? entry.id : (entry.data?.[field] ?? entry.id);
        const title = entryTitle(entry.data);
        if (title && value !== null && value !== undefined && value !== "") {
          labels[String(value)] ??= title;
        }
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
 * The `$src` of the ContentCollection class from the enabled extensions payload, falling back to
 * the historical parser-package specifier on platforms without one.
 */
async function contentCollectionSrc(): Promise<string> {
  for (const ext of await loadExtensions()) {
    const cls = ext.classes?.find((c) => c.name === "ContentCollection");
    if (cls) {
      return cls.path;
    }
  }
  return "@jxsuite/parser/ContentCollection.class.json";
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
 * Substitute chosen param values into a canvas render document:
 *
 * - Every `{ "$ref": "#/$params/<name>" }` value with a chosen `<name>` becomes the literal string
 *   (the exact dereference `ContentEntry.resolve()` performs against `route._pathParams`), and
 * - `state.$page` is injected mirroring the compiler's `injectContext`, so `${state.$page.params.x}`
 *   template expressions render.
 *
 * Pure: returns a rebuilt tree. The design/edit render doc shares node references with the tab's
 * source document (stripEventHandlers/prepareForEditMode shallow-rebuild), so in-place mutation
 * here would corrupt the document being edited and saved.
 *
 * @param {JxMutableNode} renderDoc
 * @param {Record<string, string>} params
 * @param {string | null | undefined} documentPath
 * @returns {JxMutableNode}
 */
export function substitutePreviewParams(
  renderDoc: JxMutableNode,
  params: Record<string, string>,
  documentPath: string | null | undefined,
): JxMutableNode {
  if (Object.keys(params).length === 0) {
    return renderDoc;
  }
  /* SAFETY: a render document is a JSON tree (it reaches the canvas iframe by structured clone and
     is serialized back to disk), so its root is a JSON object; substituteObjectRefs rebuilds it key
     for key, replacing only `$params` ref values with strings, so the copy keeps the node's shape. */
  const doc = substituteObjectRefs(renderDoc as JsonObject, params) as JxMutableNode;
  doc.state ??= {};
  doc.state.$page = {
    params: { ...params },
    title: isString(doc.title) ? doc.title : "",
    url: documentUrlPattern(documentPath),
  };
  return doc;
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
      JSON.stringify(entry).includes('"#/$params/')
    );
  });
}

/**
 * Resolve substituted class-prototype state entries through the backend and bake the values into
 * `renderDoc.state` — compiler parity: the built site resolves ContentEntry/ContentCollection
 * BEFORE templates run. Without baking, the iframe runtime resolves these entries asynchronously
 * (null on the first render pass), so preview templates like `${state.product.data.title}`
 * dereference null and abort the whole render.
 *
 * Failures leave the entry in place (the runtime's own async resolution remains the fallback).
 *
 * @param {JxMutableNode} renderDoc - The substituted render doc (mutated in place — it is the fresh
 *   rebuild from substitutePreviewParams, never the source doc)
 * @param {string[]} keys - From paramBoundStateKeys(originalDoc.state)
 * @param {string | undefined} docBase - Document base URL for relative-$src rebasing
 */
export async function resolveParamBoundState(
  renderDoc: JxMutableNode,
  keys: string[],
  docBase?: string,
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
      const body = { ...entry };
      if (docBase) {
        body.$base = docBase;
      }
      try {
        /* SAFETY: the backend answers with the class's resolved JSON value (no `$prototype`), which
           the runtime reads as a naked-value state entry, so it is a JxStateDefinition. */
        state[key] = (await resolveClass.call(platform, body)) as JxStateDefinition;
      } catch (error) {
        console.warn(`page-params: failed to resolve state.${key} for preview:`, error);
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
