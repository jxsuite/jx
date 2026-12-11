/** OXC code services (server-backed) */

import { getPlatform } from "../platform";
import { isJsonObject, paramNames } from "@jxsuite/schema/guards";
import { projectState } from "../state";
import { loadExtensions } from "../format/format-host";
import { getNodeAtPath } from "../store";
import { loadedMonaco } from "./monaco-lazy";
import type { JxPath } from "../state";
import type {
  JsonObject,
  JsonValue,
  JxDocumentValue,
  JxFunctionDef,
  JxMutableNode,
} from "@jxsuite/schema/types";
import type { editor } from "monaco-editor";

export interface OxLintDiagnostic {
  severity: string;
  message: string;
  help?: string;
  code?: string;
  url?: string;
  labels?: { span: { line: number; column: number; length?: number } }[];
}

/**
 * Run one code-service action. The payload travels to the backend as a JSON body.
 *
 * @param {string} action
 * @param {JsonValue} payload
 */
export async function codeService(action: string, payload: JsonValue) {
  return getPlatform().codeService(action, payload);
}

/**
 * Ask the server to locate a document by filename within the project root.
 *
 * @param {string} name
 */
export async function locateDocument(name: string) {
  return getPlatform().locateFile(name);
}

/** Schema returned by a plugin's `$prototype` module (loose superset used across panels). */
export interface PluginSchema {
  type?: string;
  description?: string;
  properties?: JsonObject;
  required?: string[];
  /** What `resolve()` returns (spec.md §12.3), resolved and inherited by the backend. */
  returnType?: JsonObject & { type?: string | string[] };
  [key: string]: JsonValue | undefined;
}

/** Cache of plugin schemas keyed by "$src::$prototype". */
export const pluginSchemaCache = new Map<string, PluginSchema | null>();

/**
 * How long a failed schema lookup is remembered before the panel asks again. Long enough that the
 * repaint a failure itself causes does not ask again at once (which would loop for as long as the
 * backend stays down), short enough that a cold start or a dropped connection heals on its own.
 */
export const PLUGIN_SCHEMA_RETRY_MS = 15_000;

/**
 * Lookups that failed rather than answered, by the same key, with when they failed. Kept apart from
 * {@link pluginSchemaCache}: a cached `null` is the backend saying the class has no form, for the
 * session, and a failure is only that it could not say this time.
 */
const pluginSchemaFailures = new Map<string, number>();

/** Whether the lookup for `cacheKey` failed within the last {@link PLUGIN_SCHEMA_RETRY_MS}. */
export function pluginSchemaFailed(cacheKey: string, now: number = Date.now()): boolean {
  const failedAt = pluginSchemaFailures.get(cacheKey);
  return failedAt !== undefined && now - failedAt < PLUGIN_SCHEMA_RETRY_MS;
}

/**
 * Forget what is known of `cacheKey`'s schema, its answer and any failure alike, so the next ask
 * goes to the backend. Editing an entry's Source or Kind does this for the pair it now names.
 */
export function forgetPluginSchema(cacheKey: string): void {
  pluginSchemaCache.delete(cacheKey);
  pluginSchemaFailures.delete(cacheKey);
}

/**
 * Fetch and cache the schema for a $prototype module via the server. Works for both external
 * prototypes (with $src) and prototypes resolved from project.json imports.
 *
 * @param {{ $src?: string; $prototype?: string }} def
 * @param {{ documentPath?: string }} state
 */
export async function fetchPluginSchema(
  def: { $src?: string; $prototype?: string },
  state: { documentPath?: string },
) {
  const importedPath = def.$prototype
    ? projectState?.projectConfig?.imports?.[def.$prototype]
    : null;
  const proto = def.$prototype;
  // The runtime's order: `$src`, the project's imports, then the enabled extension whose manifest
  // Declares a class of that name (the way every shipped array class is reached).
  let src = def.$src || importedPath;
  if (!src && proto) {
    const extensions = await loadExtensions();
    src = extensions.flatMap((e) => e.classes ?? []).find((c) => c.name === proto)?.path;
  }
  if (!src || !proto) {
    return null;
  }
  const cacheKey = `${src}::${def.$prototype}`;
  if (pluginSchemaCache.has(cacheKey)) {
    return pluginSchemaCache.get(cacheKey);
  }

  try {
    const platform = getPlatform();
    const base =
      def.$src && !importedPath && state.documentPath
        ? `${location.origin}/${state.documentPath}`
        : undefined;
    /* SAFETY: every platform answers with the plugin module's JSON Schema export, parsed from JSON,
       Or null when it has none; PluginSchema is the all-optional, JSON-open view of that object. */
    const schema = (await platform.fetchPluginSchema(
      src,
      def.$prototype,
      base,
    )) as PluginSchema | null;
    pluginSchemaFailures.delete(cacheKey);
    pluginSchemaCache.set(cacheKey, schema);
    return schema;
  } catch {
    /* A throw is a failure to answer, not an answer (a backend that is down, a session that has
       expired, a platform without the method): not cached, so it is asked again once
       PLUGIN_SCHEMA_RETRY_MS has passed, and remembered until then so the caller can say so. */
    pluginSchemaFailures.set(cacheKey, Date.now());
    return null;
  }
}

/**
 * @param {import("monaco-editor").editor.IStandaloneCodeEditor} editor
 * @param {OxLintDiagnostic[]} diagnostics
 */
export function setLintMarkers(
  editor: editor.IStandaloneCodeEditor,
  diagnostics: OxLintDiagnostic[],
) {
  const model = editor.getModel();
  if (!model) {
    return;
  }
  // Reachable only with a live editor in hand, so Monaco is already loaded.
  const monaco = loadedMonaco();
  if (!monaco) {
    return;
  }
  const markers = diagnostics.flatMap((d) => {
    const label = d.labels?.[0];
    if (!label) {
      return [];
    }
    const { line, column, length } = label.span;
    return [
      {
        code: d.url ? { target: monaco.Uri.parse(d.url), value: d.code } : d.code,
        endColumn: column + (length || 1),
        endLineNumber: line,
        message: d.message + (d.help ? `\n${d.help}` : ""),
        severity:
          d.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
        source: "oxlint",
        startColumn: column,
        startLineNumber: line,
      },
    ];
  });
  /* SAFETY: each marker is an IMarkerData except that `code` (and the object form's `value`) may be
     Undefined when oxlint reports a diagnostic without a rule code; Monaco treats an undefined code
     Exactly like an absent one. */
  monaco.editor.setModelMarkers(model, "oxlint", markers as editor.IMarkerData[]);
}

/**
 * @param {{ type: string; defName?: string; path?: JxPath; eventKey?: string }} editing
 * @param {JxMutableNode | null | undefined} document
 */
export function getFunctionArgs(
  editing: { type: string; defName?: string; path?: JxPath; eventKey?: string },
  document: JxMutableNode | null | undefined,
): string[] {
  // Read parameters off any object-shaped def (covers legacy entries without $prototype).
  const fromDef = (def: JxDocumentValue | undefined): string[] | null => {
    if (!isJsonObject(def)) {
      return null;
    }
    const params = def.parameters;
    if (!Array.isArray(params) || params.length === 0) {
      return null;
    }
    /* SAFETY: a def's `parameters` array holds bare names or CEM parameter objects — the form the
       Schema admits for Function, prototype and legacy handler entries alike — which is the
       Element type paramNames reads. */
    return paramNames(params as JxFunctionDef["parameters"]);
  };
  if (editing.type === "def") {
    const args = editing.defName ? fromDef(document?.state?.[editing.defName]) : null;
    if (args) {
      return args;
    }
  } else if (editing.type === "event") {
    if (!document || !editing.path) {
      return ["state", "event"];
    }
    const node = getNodeAtPath(document, editing.path);
    const args = node && editing.eventKey ? fromDef(node[editing.eventKey]) : null;
    if (args) {
      return args;
    }
  }
  return ["state", "event"];
}
