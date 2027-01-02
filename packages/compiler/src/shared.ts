/// <reference lib="dom" />
/**
 * Shared.js — Shared compiler utilities
 *
 * Detection, scope resolution, HTML building, CSS extraction, and naming utilities used across all
 * compilation targets (static, client, element, server).
 */

import { bodyAwaits, bodyFunction } from "@jxsuite/schema/body-analysis";
import {
  classifyFunctionEntries,
  declaresBodyAndSrc,
  handlerParamNames,
} from "@jxsuite/schema/function-role";
import { PROJECT_FILE_NAMES } from "@jxsuite/schema/project-file";
import type { FunctionRole } from "@jxsuite/schema/function-role";
import {
  COLOR_SCHEME_ATTR,
  COLOR_SCHEME_STORAGE_KEY,
  MAX_COMPONENT_NESTING,
  RESERVED_KEYS,
  SLOT_ATTR,
  SLOT_MARK,
  SLOT_RECORD_KEY,
  SLOT_WHITESPACE,
  absorbAttribute,
  booleanAttrValue,
  buildStyleRules,
  commentedRuleText,
  declaredDefaults,
  enumeratedAttrNames,
  COOKIE_HOST_PREFIX,
  COOKIE_SECURE_PREFIX,
  hashCss,
  isSingleExpression,
  mappedListItems,
} from "@jxsuite/runtime";
import type { CssBuildOptions } from "@jxsuite/runtime/css";
import { isContentProperty, reflectedAttribute } from "@jxsuite/runtime/dom-properties";
import type { Reflection } from "@jxsuite/runtime/dom-properties";
import {
  CALL_DEPTH_EXCEEDED,
  MAX_CALL_DEPTH,
  bindFormulaArgs,
  compileOperandSource,
  evaluateExpression,
  findCallCycles,
  formulaCallable,
  formulaScopeReads,
  inheritableFormulas,
  isCallableEntry,
  isMutating,
  isPureNamedFormula,
} from "@jxsuite/runtime/expression";
import { runStatements } from "@jxsuite/runtime/statements";
import { findExpressionDefects } from "@jxsuite/schema/expressions";
import type { ExpressionSource } from "@jxsuite/schema/expressions";
import { BUILT_IN_PROTOTYPES } from "@jxsuite/schema/defs";
import { buildSiteStyleCSS } from "@jxsuite/site/site-style";
import {
  attributeStateKey,
  childrenContainArray,
  hasStructuredBody,
  isExpressionDef,
  isBoolean,
  isFunction,
  isFunctionDef,
  isMappedArray,
  isNamedFormulaDef,
  isNodeObject,
  isNonNullObject,
  isPrivateStateKey,
  isNumber,
  isPrototypeDef,
  isPureTypeDef,
  isRef,
  isServerFnDef,
  isServerRequestDef,
  isString,
  isTagExpression,
  isTemplateString,
  tagNameCandidates,
  maskCode,
  templateExpressions,
} from "@jxsuite/schema/guards";
import type { TagNameSlot } from "@jxsuite/schema/guards";
import { isRunnableScript } from "@jxsuite/schema/document-scripts";
import { joinChildren } from "./child-separator.ts";
import { walk } from "@jxsuite/schema/overlays";
import { resolveShadowMode, styleScopePrefix } from "./shadow.ts";
import type { ToggleState } from "./shadow.ts";
import {
  canonicalMapRef,
  escapeToken,
  objectKey,
  readPath,
  memberAccessor,
  refAccessor,
  refReader,
  refSegments,
} from "@jxsuite/runtime/pointer";
import type { JxScope } from "@jxsuite/runtime/types";
import type {
  CemParameter,
  JsonValue,
  JxAttributeValue,
  JxDocument,
  JxDocumentValue,
  JxElement,
  JxHeadEntry,
  JxExpressionDef,
  JxMappedArray,
  JxMutableNode,
  JxPrototypeDef,
  JxRef,
  JxServerFnDef,
  JxServerRequestDef,
  JxStateDefinition,
  JxStyle,
  ProjectConfig,
} from "@jxsuite/schema/types";

// Re-export runtime utilities used by submodules
export {
  COLOR_SCHEME_ATTR,
  COLOR_SCHEME_STORAGE_KEY,
  RESERVED_KEYS,
  booleanAttrValue,
  camelToKebab,
  isSingleExpression,
  pureSchemeOf,
  schemeSelectors,
  toCSSText,
} from "@jxsuite/runtime";
export {
  compileExpression,
  compileOperandSource,
  evaluateExpression,
  evaluateOperand,
  isMutating,
} from "@jxsuite/runtime/expression";
export { compileStatements, runStatements } from "@jxsuite/runtime/statements";

/**
 * Emit the JS source of a named formula's scope callable: positional arguments are mapped onto the
 * declared parameter names (honoring CemParameter defaults) as the `_args` object the compiled
 * body's `$args/` refs read from. Call sites stay positional, matching the interpreter.
 */
export function emitFormulaFn(
  def: { parameters?: readonly FormulaParameter[] | undefined },
  compiledBody: string,
): string {
  return `(..._a) => ${FORMULA_GUARD}(() => { const _args = ${formulaArgsSource(def.parameters)}; return ${compiledBody}; })`;
}

/** The `{ "name": _a[i] … }` literal a positional callable binds its `$args/` names from. */
function formulaArgsSource(parameters: readonly FormulaParameter[] | undefined): string {
  const entries: string[] = [];
  for (const [i, p] of (parameters ?? []).entries()) {
    const name = formulaParameterName(p);
    if (!name) {
      continue;
    }
    const arg = hasParameterDefault(p)
      ? `_a[${i}] === undefined ? ${JSON.stringify(p.default)} : _a[${i}]`
      : `_a[${i}]`;
    entries.push(`${JSON.stringify(name)}: ${arg}`);
  }
  return `{ ${entries.join(", ")} }`;
}

/** The inlined call-depth guard's function name in a generated module. */
export const FORMULA_GUARD = "__jxFormula";

/**
 * The call-depth bound a generated module inlines (spec.md §19.4c): a copy of the interpreter's
 * `withCallDepth`, with its limit and message serialized from the runtime's exports rather than
 * retyped. A module that declares a callable entry carries it once, beside `attrHelperSource()`.
 *
 * @returns {string} The guard's source, ready to push into a module's line list.
 */
export function formulaGuardSource(): string {
  return (
    `let __jxFormulaDepth = 0;\n` +
    `function ${FORMULA_GUARD}(run) {\n` +
    `  if (__jxFormulaDepth >= ${MAX_CALL_DEPTH}) throw new Error(${JSON.stringify(CALL_DEPTH_EXCEEDED)});\n` +
    `  __jxFormulaDepth++;\n` +
    `  try { return run(); } finally { __jxFormulaDepth--; }\n` +
    `}`
  );
}

/**
 * The message for one call cycle, from its path (`["a", "b", "a"]`).
 *
 * @param cycle - The path {@link findCallCycles} returned
 * @returns {string}
 */
export function callCycleMessage(cycle: string[]): string {
  return `$expression: call cycle ${cycle.join(" → ")}: a named formula may not reach itself (spec.md §19.4c)`;
}

/**
 * Refuse a scope whose callable entries reach themselves (spec.md §19.4c).
 *
 * @param defs - The scope's state entries
 * @throws {Error} One message per cycle, joined by newlines
 */
export function assertNoCallCycles(defs: Record<string, JxStateDefinition>): void {
  const cycles = findCallCycles(defs);
  if (cycles.length > 0) {
    throw new Error(cycles.map((c) => callCycleMessage(c)).join("\n"));
  }
}

/**
 * Refuse a document that breaks a compile-time expression rule: an unknown operator, a mutating
 * node outside a handler boundary, or an `event#/` pointer outside handler position (spec.md §19.3
 * to §19.5). `jx validate` reports the same findings as issues.
 *
 * @param doc - The document, or `project.json`
 * @throws {Error} One line per defect, each naming its JSON Pointer
 */
export function assertExpressionRules(doc: ExpressionSource): void {
  const defects = findExpressionDefects(doc);
  if (defects.length > 0) {
    throw new Error(
      `expression rules (spec.md §19):\n${defects.map((d) => `  ${d.pointer}: ${d.message}`).join("\n")}`,
    );
  }
}

/**
 * Refuse a component whose event handler, its own or one it passes to a child in `$props`, names a
 * project `state` entry it does not inherit (spec.md §13.4). The component's module would bind the
 * event to nothing, and a prop cannot supply the handler either, since a component takes only the
 * props it declares.
 *
 * Judged after {@link inheritProjectFormulas}, so a formula the component inherits is one it has. A
 * name the project does not declare is left alone: the component's own code may put it in scope.
 *
 * @param doc - The component definition, with what it inherits
 * @param projectState - `project.json` `state`
 * @throws {Error} One line per handler, each naming its JSON Pointer
 */
export function assertHandlersInScope(
  doc: JxElement | JxDocument,
  projectState: Record<string, JxStateDefinition> | null | undefined,
): void {
  if (!projectState) {
    return;
  }
  // The root's `state` is the component's scope; its module holds none a nested node declares.
  const own = new Set(Object.keys(doc.state ?? {}));
  const handlers: { name: string; pointer: string }[] = [];
  const collect = (
    bindings: JxMutableNode | NonNullable<JxMutableNode["$props"]>,
    path: (string | number)[],
  ): void => {
    for (const [key, value] of Object.entries(bindings)) {
      if (key.startsWith("on") && isRef(value) && value.$ref.startsWith("#/state/")) {
        const [name = ""] = refSegments(value.$ref.slice("#/state/".length));
        const pointer = [...path, key].map((part) => `/${escapeToken(String(part))}`).join("");
        handlers.push({ name, pointer });
      }
    }
  };
  for (const { node, path } of walk(doc)) {
    collect(node, path);
    // A handler handed to a child component is read from this component's scope too.
    collect(node.$props ?? {}, [...path, "$props"]);
  }
  const dead = handlers.filter(({ name }) => !own.has(name) && Object.hasOwn(projectState, name));
  if (dead.length > 0) {
    throw new Error(
      `a component does not inherit project state (spec.md §13.4):\n${dead
        .map(
          ({ name, pointer }) =>
            `  ${pointer}: "#/state/${name}" is declared by the project; declare "${name}" in the ` +
            "component's own state",
        )
        .join("\n")}`,
    );
  }
}

/**
 * Whether a scope declares a callable entry, so its module needs {@link formulaGuardSource}.
 *
 * @param defs - The scope's state entries
 * @returns {boolean}
 */
export function hasCallableEntries(defs: Record<string, JxStateDefinition>): boolean {
  return Object.values(defs).some((d) => isCallableEntry(d));
}

/**
 * The positional callable a structured body with `parameters` lowers to (spec.md §20.3): arguments
 * bind to `$args/` names, and the body runs without an event. The callable is `async`: a `call` of
 * it always suspends its caller (spec.md §20.2).
 */
export function emitStatementsFn(
  def: { parameters?: readonly FormulaParameter[] | undefined },
  compiledStatements: string,
  eventParam = "e",
): string {
  return `async (..._a) => ${FORMULA_GUARD}(async () => {\nconst _args = ${formulaArgsSource(def.parameters)};\nconst ${eventParam} = null;\n${compiledStatements}\n})`;
}

/**
 * One declared formula parameter as a document holds it: a bare name or a CEM parameter object. A
 * hand-edited list may also carry a `null` hole, which both the emitted and the build-time callable
 * skip like an unnamed entry.
 */
type FormulaParameter = string | CemParameter | null;

/**
 * The name a formula parameter binds under `$args/`, or "" for an entry that names nothing.
 *
 * @param {FormulaParameter} p
 * @returns {string}
 */
function formulaParameterName(p: FormulaParameter): string {
  return isString(p) ? p : (p?.name ?? "");
}

/**
 * Whether a formula parameter declares a `default`, which fills an argument the call site omits.
 *
 * @param {FormulaParameter} p
 * @returns {boolean}
 */
function hasParameterDefault(p: FormulaParameter): p is CemParameter {
  return isNonNullObject(p) && "default" in p;
}

/**
 * Emit the import-clause binding for one Function-def `$src` entry.
 *
 * `$export` names the export inside the module and defaults to the state key (spec.md §5.3 4d).
 * When the two differ the clause has to alias, because the local name the rest of the generated
 * module calls is the state key — importing the bare key instead requests an export the module does
 * not have, and the browser rejects the whole module at link time.
 *
 * Aliasing rather than renaming call sites is what makes the awkward cases work: two keys may alias
 * the same export, a key may collide with another entry's export name, and `$export: "default"` is
 * only reachable as `default as key`.
 *
 * @param {string} key - State key, and the local binding name
 * @param {SrcExportOwner} def - The Function definition
 * @returns {string}
 */
export function srcImportBinding(key: string, def: SrcExportOwner) {
  const exportName = srcExportName(key, def);
  return exportName === key ? key : `${exportName} as ${key}`;
}

/**
 * The export a Function-def `$src` entry names inside its module: `$export`, or the state key.
 *
 * Separate from {@link srcImportBinding} because a lazily loaded `$src` has no import clause to
 * alias in — it reaches the export off the module namespace object a dynamic `import()` resolves
 * to, where the local name is chosen by the generated code and only the export name is fixed.
 *
 * @param {string} key - State key
 * @param {SrcExportOwner} def - The Function definition
 * @returns {string}
 */
export function srcExportName(key: string, def: SrcExportOwner): string {
  const declared = def?.$export;
  return isString(declared) && declared !== "" ? declared : key;
}

/**
 * The Function definition a `$src` export is named on, as the document holds it. `$export` is read
 * unchecked from document data, so anything but a non-empty string falls back to the state key.
 */
type SrcExportOwner =
  | { $export?: JxDocumentValue | undefined; [key: string]: JxDocumentValue | undefined }
  | null
  | undefined;

/** The inlined `Request` URL builder's function name in a generated module. */
export const REQUEST_URL_HELPER = "__jxRequestUrl";

/**
 * The `Request` URL rule a generated module inlines (spec.md §11.1): a copy of the runtime's
 * `requestUrl` (`packages/runtime/src/request-url.ts`), so a built module carries no runtime import
 * for it. It lives here rather than in the runtime so `dist/runtime.js` does not carry text it
 * never runs, as `attrHelperSource` does. `request-url-helper.test.ts` holds the two equal by
 * comparing their outputs. A caller emitting an entry for which {@link requestNeedsUrlHelper} holds
 * must emit this once.
 *
 * @returns {string} The helper's source, ready to push into a module's line list.
 */
export function requestUrlHelperSource(): string {
  return `function ${REQUEST_URL_HELPER}(u, p) {
  if (typeof u !== "string" || u === "" || u.includes("undefined") || p === undefined) return undefined;
  const q = new URLSearchParams();
  if (typeof p === "string") {
    for (const [k, v] of new URLSearchParams(p)) q.append(k, v);
  } else if (typeof p === "object" && p !== null) {
    for (const [k, v] of Object.entries(p)) {
      for (const i of Array.isArray(v) ? v : [v]) {
        if (i === undefined) return undefined;
        if (i !== null) q.append(k, String(i));
      }
    }
  }
  const t = q.toString();
  if (t === "") return u;
  const h = u.indexOf("#");
  const b = h === -1 ? u : u.slice(0, h);
  const f = h === -1 ? "" : u.slice(h);
  let j = "?";
  if (b.includes("?")) j = b.endsWith("?") || b.endsWith("&") ? "" : "&";
  return b + j + t + f;
}`;
}

/**
 * Whether a `Request` entry's emitted fetch builds its URL through {@link requestUrlHelperSource}:
 * it reads `urlParams` or a `$ref` `url`, and is not `manual`.
 *
 * @param {JxPrototypeDef} def
 * @returns {boolean}
 */
export function requestNeedsUrlHelper(def: JxPrototypeDef): boolean {
  return !def.manual && (def.urlParams !== undefined || isRef(def.url));
}

/**
 * One `$ref` read as `resolveRef` reads it, optional past the first member so a path through a
 * pending entry yields `undefined` rather than throwing.
 */
function refReadExpr(ref: string, statePrefix: string): string {
  let base = statePrefix;
  let path = ref;
  let fallback = false;
  if (ref.startsWith("#/state/")) {
    path = ref.slice("#/state/".length);
  } else if (ref.startsWith("parent#/")) {
    path = ref.slice("parent#/".length);
  } else if (ref.startsWith("window#/")) {
    base = "window";
    path = ref.slice("window#/".length);
  } else if (ref.startsWith("document#/")) {
    base = "document";
    path = ref.slice("document#/".length);
  } else {
    fallback = true;
  }
  let read = base;
  for (const [i, seg] of refSegments(path).entries()) {
    const plain = objectKey(seg) === seg;
    if (i === 0) {
      read += plain ? `.${seg}` : `[${JSON.stringify(seg)}]`;
    } else {
      read += plain ? `?.${seg}` : `?.[${JSON.stringify(seg)}]`;
    }
  }
  return fallback ? `(${read} ?? null)` : read;
}

/** One query parameter's value, in a `urlParams` or a `URLSearchParams` entry, as an expression. */
export function requestValueExpr(v: JxDocumentValue | undefined, statePrefix: string): string {
  if (isRef(v)) {
    return refReadExpr(v.$ref, statePrefix);
  }
  if (isTemplateString(v)) {
    return isSingleExpression(v)
      ? `(${withStatePrefix(v, statePrefix).slice(2, -1)})`
      : `\`${withStatePrefix(v, statePrefix)}\``;
  }
  return JSON.stringify(v);
}

/** A `Request`'s `urlParams` lowered to the expression passed to the inlined helper. */
function requestParamsExpr(p: JxPrototypeDef["urlParams"], statePrefix: string): string {
  if (p === undefined) {
    return "null";
  }
  if (isRef(p)) {
    return refReadExpr(p.$ref, statePrefix);
  }
  if (isNonNullObject(p) && !Array.isArray(p)) {
    const entries = Object.entries(p).map(
      ([k, v]) => `${objectKey(k)}: ${requestValueExpr(v, statePrefix)}`,
    );
    return `{ ${entries.join(", ")} }`;
  }
  return JSON.stringify(p);
}

/**
 * Emit the auto-fetch `effect()` for a `$prototype: "Request"` state entry.
 *
 * Shared by the client and element targets so both honour `manual`, template URLs and
 * `method`/`headers`/`body` the same way. They diverged once: the element target emitted no fetch
 * at all, leaving every Request entry permanently `null` with nothing thrown.
 *
 * A template `url` is read inside the effect, so the fetch re-runs whenever the interpolated state
 * changes; an URL that still interpolates to `undefined` is skipped rather than fetched.
 *
 * `debounce` (a finite number above 0) delays every fetch by that many milliseconds, the first
 * included. Each run passes `fetch` an `AbortController` signal, and the effect's cleanup aborts it
 * and clears a pending delay, so a change cancels the fetch it replaces and `stop()` cancels one
 * still in flight. An `AbortError` is never written to the entry. A caller that emits a
 * non-`manual` entry must import `onEffectCleanup` from `@vue/reactivity`; every tracked read has
 * to happen synchronously before the timer.
 *
 * A `urlParams`, or a `$ref` `url`, builds the URL through {@link requestUrlHelperSource}, so a
 * caller emitting such an entry must emit that helper once.
 *
 * @param {string} key - State key receiving the response
 * @param {JxPrototypeDef} def - The Request definition
 * @param {{ statePrefix?: string; indent?: string; collect?: string }} [opts] - `statePrefix` is
 *   the expression the emitted code assigns through (`state` for the client module scope,
 *   `this.state` inside a custom element); `indent` prefixes every emitted line; `collect`, when
 *   given, is an array expression the effect runner is pushed onto so the caller can `stop()` it on
 *   teardown.
 * @returns {string}
 */
export function emitRequestFetch(
  key: string,
  def: JxPrototypeDef,
  opts: { statePrefix?: string; indent?: string; collect?: string; track?: boolean } = {},
) {
  const { statePrefix = "state", indent = "", collect, track = false } = opts;
  const { url } = def;
  const isTemplateUrl = isTemplateString(url);
  const usesHelper = requestNeedsUrlHelper(def);
  const method = def.method ?? "GET";
  const debounceMs =
    isNumber(def.debounce) && Number.isFinite(def.debounce) && def.debounce > 0 ? def.debounce : 0;

  if (def.manual) {
    return `${indent}// ${key}: manual Request — fetch triggered by user action`;
  }

  const lines: string[] = [
    `// ${key}: auto-fetch from ${isTemplateUrl || usesHelper ? "(dynamic URL)" : url}`,
    collect ? `${collect}.push(effect(() => {` : "effect(() => {",
  ];

  if (usesHelper) {
    let base = JSON.stringify(url);
    if (isRef(url)) {
      base = refReadExpr(url.$ref, statePrefix);
    } else if (isTemplateUrl) {
      base = `\`${withStatePrefix(url, statePrefix)}\``;
    }
    lines.push(
      `  const url = ${REQUEST_URL_HELPER}(${base}, ${requestParamsExpr(def.urlParams, statePrefix)});`,
      "  if (url === undefined) return;",
    );
  } else if (isTemplateUrl) {
    lines.push(
      `  const url = \`${withStatePrefix(url, statePrefix)}\`;`,
      '  if (!url || url === "undefined" || url.includes("undefined")) return;',
    );
  } else {
    lines.push(`  const url = ${JSON.stringify(url)};`);
  }

  lines.push("  const _ac = new AbortController();");

  const fetchOpts: string[] = [];
  if (method !== "GET") {
    fetchOpts.push(`method: ${JSON.stringify(method)}`);
  }
  if (def.headers) {
    fetchOpts.push(`headers: ${JSON.stringify(def.headers)}`);
  }
  if (def.body) {
    const bodyStr = isNonNullObject(def.body)
      ? JSON.stringify(JSON.stringify(def.body))
      : JSON.stringify(def.body);
    fetchOpts.push(`body: ${bodyStr}`);
  }
  fetchOpts.push("signal: _ac.signal");

  const chain = [
    `${track ? "__jxLookup(" : ""}fetch(url, { ${fetchOpts.join(", ")} })`,
    "  .then(r => r.ok ? r.json() : Promise.reject(r.statusText))",
    `  .then(d => { ${statePrefix}.${key} = d; })`,
    `  .catch(e => { if (e?.name !== "AbortError") ${statePrefix}.${key} = { error: String(e) }; })${track ? ")" : ""};`,
  ];

  if (debounceMs > 0) {
    lines.push(
      "  const _t = setTimeout(() => {",
      ...chain.map((line) => `    ${line}`),
      `  }, ${debounceMs});`,
      "  onEffectCleanup(() => { _ac.abort(); clearTimeout(_t); });",
    );
  } else {
    lines.push("  onEffectCleanup(() => _ac.abort());", ...chain.map((line) => `  ${line}`));
  }
  lines.push(collect ? "}));" : "});");

  return lines.map((line) => `${indent}${line}`).join("\n");
}

/**
 * A handler compiled from data names its row `_item` and `_index`, as an aggregate names the
 * element it folds. Outside an aggregate they are the repeater's row, read off state (spec.md
 * §10.2).
 *
 * @param code - The compiled handler statements
 * @param statePrefix - The expression the scope is reached through
 */
export function bindRow(code: string, statePrefix = "state"): string {
  return /\b_(?:item|index)\b/.test(code)
    ? `const _item = ${statePrefix}.$map?.item, _index = ${statePrefix}.$map?.index; ${code}`
    : code;
}

/**
 * Guard each hole of a list row's lit template, so one that throws writes nothing and the row and
 * its neighbours still render (spec.md §6.1). Where the hole sits decides what "nothing" is: a
 * child renders empty, and an attribute or property is left as it was (lit's `noChange`), which
 * keeps the static half of a mixed attribute. A listener is left as written: making one cannot
 * throw.
 *
 * @param template - The row template, without the backticks of the literal
 * @returns The template with each expression read through `__jxRow`, which needs the row's `item`
 *   and `index` in scope.
 */
export function guardRowHoles(template: string): string {
  let out = "";
  let from = 0;
  const at = { inTag: false, quote: "" };
  /* Only the text between holes is read, so a `<` or `>` inside an expression cannot mislead. */
  const scan = (text: string) => {
    for (const char of text) {
      if (at.quote) {
        at.quote = char === at.quote ? "" : at.quote;
      } else if (at.inTag && (char === '"' || char === "'")) {
        at.quote = char;
      } else if (char === "<" || char === ">") {
        at.inTag = char === "<";
      }
    }
  };
  for (const { start, end, expr } of templateExpressions(template)) {
    const listener = /^(?:async )?\(e\) =>/u.test(expr);
    const before = template.slice(from, start);
    scan(before);
    out += before;
    const miss = at.inTag ? ", noChange" : "";
    out += listener
      ? template.slice(start, end)
      : `\${__jxRow(() => (${expr}), index, item${miss})}`;
    from = end;
  }
  return out + template.slice(from);
}

/**
 * What a generated module needs to survive a throwing binding (spec.md §6.1): each is warned once,
 * and the warning waits while a lookup the module started is in flight, so a binding that only
 * needed the answer is never reported.
 */
export function bindingGuardSource(): string {
  return [
    "const __jxWarned = new Set();",
    "const __jxHeld = new Map();",
    // One count for the page: a component waits on a Request its page is still making.
    "const __jxLookups = (globalThis.__jxLookups ??= { pending: 0, flush: new Set() });",
    "__jxLookups.flush.add(() => {",
    "  for (const { e, key } of __jxHeld.values()) __jxWarn(key, e);",
    "  __jxHeld.clear();",
    "});",
    // A task later, not now: a component renders as it is defined, before its page has passed it
    // Anything or asked for anything.
    "function __jxSettle() {",
    "  setTimeout(() => {",
    "    if (__jxLookups.pending === 0) for (const flush of __jxLookups.flush) flush();",
    "  });",
    "}",
    "function __jxWarn(key, e) {",
    "  if (!__jxWarned.has(key)) { __jxWarned.add(key); console.warn('Jx binding failed:', e); }",
    "}",
    "function __jxFail(key, held, e, item) {",
    "  __jxHeld.set(held, { e, item, key });",
    "  if (__jxLookups.pending === 0) __jxSettle();",
    "}",
    "function __jxLookup(lookup) {",
    "  __jxLookups.pending++;",
    "  lookup.finally(() => {",
    "    if (--__jxLookups.pending === 0) __jxSettle();",
    "  });",
    "}",
  ].join("\n");
}

/**
 * The row half of {@link bindingGuardSource}, for a module whose document holds a list: `__jxRow`
 * reads a row's expression and answers lit's `nothing` for one that throws.
 */
export function rowGuardSource(): string {
  return [
    "function __jxRow(read, index, item, miss = nothing) {",
    "  const key = String(read);",
    "  const held = key + ':' + index;",
    "  try {",
    "    const value = read();",
    "    if (__jxHeld.get(held)?.item === item) __jxHeld.delete(held);",
    "    return value;",
    "  } catch (e) {",
    "    __jxFail(key, held, e, item);",
    "    return miss;",
    "  }",
    "}",
  ].join("\n");
}

/**
 * A `$ref` scheme that names something only a loop, an event or a formula has. A state entry sits
 * in none of those scopes, so lowering one would emit an identifier nothing declares.
 */
const SERVER_CALL_REFUSED_REFS = ["$map/", "event#/", "$args/", "$reduce/"];

/**
 * Emit the call a `timing: "server"` state entry makes to its route in the site worker (compiler.md
 * §6.1): a `POST <serverBaseUrl>/<export>` whose JSON body is the entry's `arguments`, the answer
 * written to the entry's state key.
 *
 * Shared by the client and element targets, as `emitRequestFetch` is, so one rule decides what an
 * answer, a failure and a superseded call each do. A literal argument is sent as written. A
 * top-level `$ref` argument is lowered by the runtime's own table (`compileOperandSource`) and read
 * inside an `effect()`, so the call repeats when it changes. Only the latest call may write: a
 * sequence number drops the answer to a call whose arguments have since moved on, because aborting
 * a `POST` does not stop the function that is already running on the server. A non-2xx answer is
 * never stored: the entry keeps its last value and the error goes to the console naming the
 * export.
 *
 * @param {string} key - State key receiving the answer
 * @param {JxServerFnDef | JxServerRequestDef} def - The server entry: a function, routed by its
 *   export, or a server `Request` (spec.md §11.3), routed by its state key
 * @param {{ statePrefix?: string; indent?: string; collect?: string; serverBaseUrl?: string }} [opts]
 *   `statePrefix` is the expression the emitted code assigns through (`state` for the client module
 *   scope, `this.state` inside a custom element); `indent` prefixes every emitted line; `collect`,
 *   when given, is an array expression the effect runner is pushed onto so the caller can `stop()`
 *   it on teardown; `serverBaseUrl` is the route prefix, deployment base included.
 * @returns {string}
 */
export function emitServerCall(
  key: string,
  def: JxServerFnDef | JxServerRequestDef,
  opts: {
    statePrefix?: string;
    indent?: string;
    collect?: string;
    serverBaseUrl?: string;
    track?: boolean;
  } = {},
): string {
  const { statePrefix = "state", indent = "", collect, serverBaseUrl = "/_jx/server" } = opts;
  const [open, close] = opts.track ? ["__jxLookup(", ")"] : ["", ""];
  const isRequest = isServerRequestDef(def);
  const route = isRequest ? key : def.$export;
  const label = isRequest ? `server request ${key}` : `server function ${def.$export}`;
  const url = JSON.stringify(`${serverBaseUrl}/${route}`);

  const written = Object.entries(def.arguments ?? {});
  const args = written.map(([name, value]) => {
    if (!isRef(value)) {
      return `${objectKey(name)}: ${JSON.stringify(value)}`;
    }
    if (SERVER_CALL_REFUSED_REFS.some((prefix) => value.$ref.startsWith(prefix))) {
      throw new Error(
        `Server function "${key}": argument "${name}" references "${value.$ref}", which a state ` +
          `entry cannot read. Use a #/state/, parent#/, window#/ or document#/ reference.`,
      );
    }
    return `${objectKey(name)}: ${compileOperandSource({ $ref: value.$ref }, { statePrefix })}`;
  });
  // Any top-level reference makes the call reactive: it is read inside an effect, so it repeats.
  const reactive = written.some(([, value]) => isRef(value));
  const call = `${SERVER_CALL_HELPER}(${url}, ${args.length > 0 ? `{ ${args.join(", ")} }` : "{}"})`;
  const target = memberAccessor(statePrefix, key);
  const failed = `console.error(${JSON.stringify(`Jx ${label}:`)}, e)`;

  const lines = reactive
    ? [
        `// ${key}: ${label}, called again when an argument changes`,
        "{",
        "  let _jxSeq = 0;",
        collect ? `  ${collect}.push(effect(() => {` : "  effect(() => {",
        "    const _seq = ++_jxSeq;",
        `    ${open}${call}`,
        `      .then((d) => { if (_seq === _jxSeq) ${target} = d; })`,
        `      .catch((e) => { if (_seq === _jxSeq) ${failed}; })${close};`,
        collect ? "  }));" : "  });",
        "}",
      ]
    : [
        `// ${key}: ${label}, called once`,
        `${open}${call}`,
        `  .then((d) => { ${target} = d; })`,
        `  .catch((e) => { ${failed}; })${close};`,
      ];
  return lines.map((line) => `${indent}${line}`).join("\n");
}

/**
 * Rebase the bare `state.` reads in a template string onto `statePrefix`.
 *
 * Only the `${…}` interpolation holes are rewritten. A blanket replace would corrupt the literal
 * text around them — `/api/state.json?q=${state.q}` would request `/api/this.state.json` — and the
 * `\b` guard keeps an identifier that merely ends in `state` (`substate.z`) intact. Reads already
 * carrying the prefix are left alone.
 *
 * @param {string} str
 * @param {string} statePrefix
 * @returns {string}
 */
function withStatePrefix(str: string, statePrefix: string) {
  if (statePrefix === "state") {
    return str;
  }
  return str.replaceAll(
    /\$\{([^}]*)\}/g,
    (_match: string, expr: string) =>
      `\${${expr.replaceAll(/(?<!this\.)\bstate\./g, `${statePrefix}.`)}}`,
  );
}

/**
 * Non-enumerable marker on a build-time scope listing the state keys that hold no build-time value.
 * Non-enumerable so it stays out of `Object.entries(scope)` and out of template evaluation.
 */
const RUNTIME_ONLY_KEYS = Symbol("jx.runtimeOnlyStateKeys");

// CDN defaults
export const DEFAULT_REACTIVITY_SRC = "https://esm.sh/@vue/reactivity@3.5.40";
export const DEFAULT_LIT_HTML_SRC = "https://esm.sh/lit-html@3.3.0";

/**
 * Render the `<script type="importmap">` block for an `imports` object.
 *
 * @param {Record<string, string>} imports
 * @returns {string}
 */
export function renderImportMap(imports: Record<string, string>): string {
  const entries = Object.entries(imports)
    .map(([name, url]) => `      ${JSON.stringify(name)}: ${JSON.stringify(url)}`)
    .join(",\n");
  return `<script type="importmap">\n  {\n    "imports": {\n${entries}\n    }\n  }\n  </script>`;
}

/** What a page-template tier is told about where its runtime modules are served. */
export interface PageImportSources {
  /** The build's whole import map, prefix keys included. Wins over the two sources below. */
  runtimeImports?: Record<string, string> | undefined;
  reactivitySrc: string;
  litHtmlSrc: string;
}

/**
 * The import map a page-template tier writes (compiler.md §12). A site build hands over its whole
 * map, so a page's own map carries the prefix keys a compiled module's package subpath resolves
 * through (`lit-html/directives/repeat.js`, which a keyed list imports). A document compiled on its
 * own gets the two exact keys, plus the `lit-html/` prefix when lit is served from the default CDN,
 * whose URL space has the subpaths under it. A caller's own `litHtmlSrc` names one file and says
 * nothing about where its siblings are, so no prefix is invented for it.
 *
 * @param {PageImportSources} sources
 * @returns {string} The `<script type="importmap">` block
 */
export function pageImportMap(sources: PageImportSources): string {
  if (sources.runtimeImports !== undefined) {
    return renderImportMap(sources.runtimeImports);
  }
  const exact = { "@vue/reactivity": sources.reactivitySrc, "lit-html": sources.litHtmlSrc };
  return renderImportMap(
    sources.litHtmlSrc === DEFAULT_LIT_HTML_SRC
      ? { ...exact, "lit-html/": `${DEFAULT_LIT_HTML_SRC}/` }
      : exact,
  );
}

// ─── Schema keywords & detection ─────────────────────────────────────────────
// Centralized in @jxsuite/schema/guards; re-exported here for existing callers.

export { SCHEMA_KEYWORDS, isPureTypeDef, isTemplateString } from "@jxsuite/schema/guards";

/**
 * Returns true if a $src path points to a schema-defined class: a `.class.json` or `.class.jxn`
 * file (spec.md §22.7).
 *
 * @param {unknown} src
 * @returns {boolean}
 */
export function isClassJsonSrc(src?: unknown): src is string {
  return typeof src === "string" && /\.class\.(?:json|jxn)$/u.test(src);
}

/** White space between tokens of a body, as JSON serializes it: itself, or an escaped line end. */
const BODY_SPACE = String.raw`(?:\s|\\[nrt])*`;

/**
 * `state` handed on whole in a body: assigned or destructured (`const { fmt } = state;`) or spread
 * (`{ ...state }`). Whatever takes it can read any entry by a name the scan below never sees, so
 * such a fragment counts as reading every key. What must follow it (punctuation, a line end, the
 * end of the body) keeps prose out (`a = state of mind`), and `state.x` and `state[…]` are member
 * reads, judged by name.
 */
const STATE_HANDED_ON = new RegExp(
  String.raw`(?:=|\.\.\.)${BODY_SPACE}state[ \t]*(?:[;,)}\]"]|\\[nr])`,
);

/**
 * Whether a serialized document fragment still reads a given state key: as a `${state.key}`
 * template, a `state.key` or `state?.key` inside a handler or computed body, a literal-keyed
 * `state["key"]`, or a `#/state/key` $ref. A fragment that hands `state` on whole
 * ({@link STATE_HANDED_ON}) reads every key.
 *
 * What it cannot see is a key that is computed (`state[name]`), and a read made by code outside the
 * document (a `$src` module), which callers account for themselves.
 *
 * @param {string} haystack - JSON-serialized document fragment
 * @param {string} key
 * @returns {boolean}
 */
export function referencesStateKey(haystack: string, key: string): boolean {
  const escaped = key.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  /* The name must end where the key does. `(?![\w$])` and not `\b`: a key may end in `$`, after
     which `\b` sees no boundary before `(` and a read of `state.fmt$(…)` went unseen. */
  const member = String.raw`\bstate${BODY_SPACE}\??\.${BODY_SPACE}${escaped}(?![\w$])`;
  /* A quote inside a body is `\"` once the document is serialized; `'` and a backtick are bare. */
  const quote = "(?:\\\\\"|['`])";
  const bracket = String.raw`\bstate${BODY_SPACE}(?:\?\.)?\[${BODY_SPACE}${quote}${escaped}${quote}`;
  const pointer = String.raw`#/state/${escaped}(?=["/])`;
  return (
    new RegExp(`${member}|${bracket}|${pointer}`).test(haystack) || STATE_HANDED_ON.test(haystack)
  );
}

/* The predicate lives beside the expression engine, where the runtime reads it too: a component
   inherits the same formulas in the interpreter as in a build (spec.md §13.4). */
export { isPureNamedFormula } from "@jxsuite/runtime/expression";

/**
 * A component document as a project compiles it (spec.md §13.4): the project's closed pure named
 * formulas the component reads, under its own `state`.
 *
 * Inheritance is from the PROJECT, never from the page an instance stands on, so a definition is
 * the same document on every page and its one emitted module serves them all. Only what the
 * component reads is merged, so a component that calls no project formula is byte-for-byte what it
 * was, and each formula it does call is written once, into that component's own module:
 *
 * - A formula is read when the document names it ({@link referencesStateKey}), or when another
 *   merged formula's body calls it.
 * - An entry the component declares is never replaced. That includes one a merged formula calls:
 *   the call resolves in the component's scope, so it reaches the component's entry.
 * - While the component declares a `$src` Function every inheritable formula is merged, because
 *   that module's reads cannot be seen (the rule compiler.md §3 states for a page).
 *
 * @param {T} doc - The component definition
 * @param {Record<string, JxStateDefinition> | null | undefined} projectState - `project.json`
 *   `state`
 * @returns {T} `doc` itself when it inherits nothing
 */
export function inheritProjectFormulas<T extends JxElement | JxDocument>(
  doc: T,
  projectState: Record<string, JxStateDefinition> | null | undefined,
): T {
  const available = inheritableFormulas(projectState);
  const own = doc.state ?? {};
  const names = Object.keys(available).filter((key) => !(key in own));
  if (names.length === 0) {
    return doc;
  }
  const text = JSON.stringify(doc);
  const opaque = Object.values(own).some(
    (entry) => isNonNullObject(entry) && !Array.isArray(entry) && isString(entry.$src),
  );
  const taken = new Set(names.filter((key) => opaque || referencesStateKey(text, key)));
  // What a taken formula calls is taken with it. A Set visits members added while it is walked.
  for (const key of taken) {
    /* SAFETY: every member of `available` passed `isPureNamedFormula`, an expression entry. */
    for (const read of formulaScopeReads(available[key] as JxExpressionDef)) {
      if (!(read in own)) {
        taken.add(read);
      }
    }
  }
  if (taken.size === 0) {
    return doc;
  }
  const inherited = Object.fromEntries(
    names.filter((k) => taken.has(k)).map((k) => [k, available[k]!]),
  );
  return { ...doc, state: { ...inherited, ...own } };
}

/**
 * A node as the text a read of its pure named formulas is looked for in: the whole node, without
 * the formulas themselves. One formula calling another is not a read that reaches the browser
 * unless something else reads the caller, and the caller is then found on its own.
 */
function withoutPureFormulas(def: JxElement | JxMutableNode): string {
  const state = Object.fromEntries(
    Object.entries(def.state ?? {}).filter(([, entry]) => !isPureNamedFormula(entry)),
  );
  return JSON.stringify({ ...def, state });
}

/**
 * A node's `textContent` as written, when it is code: the text of a script that runs (a classic or
 * module script, spec.md §23.2). Code is never a template, so its `${` is JavaScript's and every
 * pass writes it as it stands. Null for any other node, whose text may be a template.
 *
 * @param {JxElement | JxHeadEntry} node
 * @returns {string | null}
 */
export function scriptCode(node: JxElement | JxHeadEntry): string | null {
  return isRunnableScript(node) && isString(node.textContent) ? node.textContent : null;
}

/** The internal key a spliced node carries: no string in its subtree is a template (spec.md §8.4). */
export const LITERAL_KEY = "$literal";

/**
 * Whether a node is spliced content: an element `markLiteral` marked, whose text, attributes and
 * styles every pass writes as they stand (spec.md §8.4).
 *
 * @param {unknown} node
 * @returns {boolean}
 */
export function isLiteralNode(node: StaticChild | JxMappedArray): boolean {
  return (
    isNonNullObject(node) && !Array.isArray(node) && LITERAL_KEY in node && node.$literal === true
  );
}

/**
 * Mark content a computed-children template splices in as literal (spec.md §8.4). Each element, at
 * every depth, is copied with `$literal: true` (the entry's cached tree is not mutated), and a
 * string holding `${` is split after each `$` so no part holds a template and the parts render as
 * one run of text.
 *
 * @param {(JxElement | string)[]} nodes
 * @returns {(JxElement | string)[]}
 */
export function markLiteral(nodes: (JxElement | string)[]): (JxElement | string)[] {
  return nodes.flatMap((node): (JxElement | string)[] => {
    if (isString(node)) {
      const parts: string[] = [];
      let rest = node;
      for (let at = rest.indexOf("${"); at >= 0; at = rest.indexOf("${")) {
        parts.push(rest.slice(0, at + 1));
        rest = rest.slice(at + 1);
      }
      parts.push(rest);
      return parts;
    }
    if (!isNonNullObject(node) || Array.isArray(node)) {
      return [node];
    }
    const copy: JxElement = { ...node, [LITERAL_KEY]: true };
    if (Array.isArray(copy.children)) {
      copy.children = markLiteral(copy.children);
    }
    return [copy];
  });
}

/**
 * Determine whether a node (or any of its descendants) requires client-side JavaScript.
 *
 * A template string written as a text child counts, at any depth, exactly as a template in a
 * property does (compiler.md §2.1, §2.2): the site build bakes every one it can before routing, so
 * one that reaches here needs the client. A whole-`children` template string is not a text child
 * and is not counted (spec.md §8.4 resolves it at build time only).
 *
 * @param {JxElement | JxMutableNode | string} def
 * @returns {boolean}
 */
export function isDynamic(def: JxElement | JxMutableNode | string) {
  if (isString(def)) {
    return isTemplateString(def);
  }
  // Spliced content is data: a template in it is text, so it never needs the client (spec.md §8.4).
  if (!isNonNullObject(def) || isLiteralNode(def)) {
    return false;
  }

  if (def.state) {
    /** Built on the first formula met, since most nodes with state declare none. */
    let readers: string | undefined;
    for (const [k, d] of Object.entries(def.state)) {
      // Skip injected context (read-only, not reactive)
      if (k === "$site" || k === "$page") {
        continue;
      }
      if (!isNonNullObject(d) || Array.isArray(d)) {
        return true;
      }
      // Skip timing: "compiler" entries — resolved at build time, baked into static HTML
      if (d.timing === "compiler") {
        continue;
      }
      /* A pure named formula is a function, not state: it makes the node dynamic only when
         something on the node still reads it (compiler.md §3). A page whose every call was
         resolved at build time keeps no reader, so the declaration alone ships nothing. */
      if (isPureNamedFormula(d)) {
        readers ??= withoutPureFormulas(def);
        if (referencesStateKey(readers, k)) {
          return true;
        }
        continue;
      }
      if (d.$prototype) {
        return true;
      }
      if ("default" in d) {
        return true;
      }
      if (isPureTypeDef(d)) {
        continue;
      }
      return true;
    }
  }

  if (def.$switch) {
    return true;
  }
  if (isMappedArray(def) || childrenContainArray(def.children)) {
    return true;
  }

  if (Array.isArray(def.children) && def.children.some((c) => isDynamic(c))) {
    return true;
  }
  // The children an instance was given wait on it until the page's target compiles them.
  /* SAFETY: a slotted child is a child of the instance as written: an element, a string or a
     repeater, and `isDynamic` answers true for the repeater before reading it as an element. */
  if (slottedChildren(def)?.some((c) => isDynamic(c as JxElement | string))) {
    return true;
  }

  const finished = isExpandedInstance(def);
  for (const [key, val] of Object.entries(def)) {
    // An expanded instance's `innerHTML` is its prerender: a `${` in it is text, not a template.
    if (RESERVED_KEYS.has(key) || (finished && key === "innerHTML")) {
      continue;
    }
    if (isRef(val)) {
      return true;
    }
    // A script's code is not a template (spec.md §23.2), so its `${` needs nothing of the client.
    if (isTemplateString(val) && !(key === "textContent" && scriptCode(def) !== null)) {
      return true;
    }
  }

  if (isNonNullObject(def.$props)) {
    for (const [key, val] of Object.entries(def.$props)) {
      if (!key.startsWith("#") && (isRef(val) || isTemplateString(val))) {
        return true;
      }
    }
  }

  if (isNonNullObject(def.style)) {
    for (const val of Object.values(def.style)) {
      if (isTemplateString(val)) {
        return true;
      }
    }
  }

  if (isNonNullObject(def.attributes)) {
    for (const val of Object.values(def.attributes)) {
      if (isTemplateString(val)) {
        return true;
      }
    }
  }

  return false;
}

/** The key an expanded page-level instance holds its slotted children under (compiler.md §8.1). */
export const SLOTTED_KEY = "$slotted";

const SLOTTED_PLACEHOLDER = /<!--jx-slotted (\d+)-->/g;

/** A child written inside a component instance: what `createSlotFill` is given. */
export type SlottedChild = StaticChild | JxMappedArray;

/**
 * The children an expanded page-level instance waits to have compiled by the page's target.
 *
 * @param {JxElement | JxMutableNode} def
 * @returns {readonly SlottedChild[] | undefined}
 */
export function slottedChildren(
  def: JxElement | JxMutableNode,
): readonly SlottedChild[] | undefined {
  const slotted = def[SLOTTED_KEY];
  /* SAFETY: `keepSlotted` is the only writer of `$slotted`, and it writes a `SlottedChild[]`. */
  return Array.isArray(slotted) ? (slotted as SlottedChild[]) : undefined;
}

/**
 * Hand an instance the children it was written with, for the page's target to compile.
 *
 * @param {JxElement | JxMutableNode} node
 * @param {SlottedChild[]} slotted
 */
export function keepSlotted(node: JxElement | JxMutableNode, slotted: SlottedChild[]): void {
  /* SAFETY: `$slotted` is internal: only the page's target reads it, between the expansion and the
     compile, so its nodes are never serialised as document values. */
  node[SLOTTED_KEY] = slotted as JxDocumentValue;
}

/**
 * Keep a child written inside an instance for the page's target and return the placeholder that
 * stands where its markup goes (`fillSlotted` swaps it back).
 *
 * @param {SlottedChild[]} slotted - The instance's list, appended to
 * @param {SlottedChild} child
 * @returns {string}
 */
export function slotPlaceholder(slotted: SlottedChild[], child: SlottedChild): string {
  slotted.push(child);
  return `<!--jx-slotted ${slotted.length - 1}-->`;
}

/**
 * Replace each slotted placeholder in an instance's markup with its child as the page's target
 * renders it, so the child is compiled in the page's scope (spec.md §15.2).
 *
 * @param {string} html - The instance's `innerHTML`
 * @param {readonly SlottedChild[]} slotted - The instance's `$slotted`
 * @param {(child: SlottedChild) => string} render
 * @returns {string}
 */
export function fillSlotted(
  html: string,
  slotted: readonly SlottedChild[],
  render: (child: SlottedChild) => string,
): string {
  return html.replaceAll(SLOTTED_PLACEHOLDER, (_match, index: string) => {
    const n = Number(index);
    if (n >= slotted.length) {
      throw new Error(
        `A slotted placeholder (${n}) names no child of its component instance: a pass rewrote the markup.`,
      );
    }
    return render(slotted[n]!);
  });
}

/**
 * Whether a node is a component instance the site build already expanded: it carries the stamp, and
 * its `innerHTML` is the definition's prerender. That markup is finished HTML, resolved against the
 * instance's own scope, so no later pass reads a `${` in it as a template: resolved against the
 * page's scope a code sample would render `undefined`, and the template alone would route a static
 * page to the client target (compiler.md §8.1).
 *
 * @param {JxElement | JxMutableNode} def
 * @returns {boolean}
 */
export function isExpandedInstance(def: JxElement | JxMutableNode): boolean {
  return def.$static === true || def.$prerendered === true;
}

// ─── Scope / value resolution ─────────────────────────────────────────────────

/** What a compile target threads down the tree: the scope in effect, its definitions and `$media`. */
export interface CompileContext {
  scope: JxScope;
  /** The `state` definitions the scope was built from. */
  scopeDefs: Record<string, JxStateDefinition>;
  media: Record<string, string>;
  /** True inside a `<pre>`-like subtree, where emitters must not indent nested children. */
  preformatted?: boolean;
}

/**
 * @param {JxElement | JxMutableNode | null} raw
 * @param {JxScope | null} [parentScope]
 * @param {Record<string, JxStateDefinition>} [scopeDefs]
 * @param {Record<string, string>} [media]
 * @param roles - The node's verdicts when the caller already classified this same node, so the
 *   document is not walked for usage twice.
 * @returns {CompileContext}
 */
export function createCompileContext(
  raw: JxElement | JxMutableNode | null,
  parentScope: JxScope | null = null,
  scopeDefs: Record<string, JxStateDefinition> = {},
  media: Record<string, string> = {},
  roles?: ReadonlyMap<string, FunctionRole>,
): CompileContext {
  const scope = raw?.state
    ? buildInitialScope(raw.state, parentScope, { roles: roles ?? classifyFunctionEntries(raw) })
    : (parentScope ?? emptyScope());
  return { media, scope, scopeDefs };
}

/**
 * A fresh scope inheriting from `parent`, or from nothing at all, so no `Object.prototype` member
 * can answer for an undeclared state key.
 *
 * @param {JxScope | null} [parent]
 * @returns {JxScope}
 */
function emptyScope(parent: JxScope | null = null): JxScope {
  /* SAFETY: `Object.create` returns a new object with no own keys whose prototype is `parent` (a
     scope) or null, so every key it answers is a scope member or absent — exactly a JxScope. */
  return Object.create(parent) as JxScope;
}

/**
 * The runtime-only marks `buildInitialScope` attached to `scope` or to a scope it inherits from.
 *
 * @param {JxScope} scope
 * @returns {Set<string> | undefined}
 */
function runtimeOnlyKeysOf(scope: JxScope): Set<string> | undefined {
  /* SAFETY: `RUNTIME_ONLY_KEYS` is module-private and `buildInitialScope` is the only writer, which
     always stores a `Set<string>` under it; a scope built anywhere else answers undefined. */
  return (scope as { [RUNTIME_ONLY_KEYS]?: Set<string> })[RUNTIME_ONLY_KEYS];
}

/**
 * Whether prerender holds a state entry to be runtime-only: its real value exists only after
 * hydration, or some handler in the document writes it (see `buildInitialScope`). A scope built
 * anywhere else has no marks and answers false.
 *
 * @param {JxScope} scope - The build-time scope, or a row scope whose prototype chain reaches it
 * @param {string} key - A top-level state key
 * @returns {boolean}
 */
export function isRuntimeOnlyStateKey(scope: JxScope, key: string): boolean {
  return runtimeOnlyKeysOf(scope)?.has(key) ?? false;
}

/**
 * Whether a `$ref` names state the build holds as runtime-only: a `#/state/<key>` pointer whose
 * first reference token is marked. A `$map/` pointer never is. Asked BEFORE the pointer is read,
 * because reading a marked computed runs a getter that is free to throw on partial build-time data,
 * and a bodyless `$src` Function reads as a placeholder callable, never as its value.
 *
 * @param {string} ref - The `$ref` as written
 * @param {JxScope} scope - The build-time scope, or a row scope whose prototype chain reaches it
 * @returns {boolean}
 */
export function isRuntimeOnlyRef(ref: string, scope: JxScope): boolean {
  if (!ref.startsWith("#/state/")) {
    return false;
  }
  // The first reference token, unescaped as RFC 6901 §4 orders it (`~1` before `~0`).
  const [token = ""] = ref.slice("#/state/".length).split("/");
  return isRuntimeOnlyStateKey(scope, token.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/**
 * `state.x = …`, `state.x += …`, `state.x++` — every form a string handler body can use to write a
 * state entry. `===`/`!==`/`<=`/`>=` are excluded by the `(?!=)` guard and by the operator set.
 */
const STATE_ASSIGNMENT_RE =
  /\bstate\.([A-Za-z_$][\w$]*)(?:\s*\??\.\s*[A-Za-z_$][\w$]*|\s*\[(?:[^[\]]|\[(?:[^[\]]|\[[^[\]]*\])*\])*\])*\s*(?:\+\+|--|(?:\*\*|\|\||&&|\?\?|<<|>>>|>>|[-+*/%&|^])?=(?!=))/g;

/** `state.list.push(…)` and friends mutate in place without ever assigning to the entry. */
const STATE_MUTATING_METHOD_RE =
  /\bstate\.([A-Za-z_$][\w$]*)(?:\s*\??\.\s*[A-Za-z_$][\w$]*|\s*\[(?:[^[\]]|\[(?:[^[\]]|\[[^[\]]*\])*\])*\])*?\s*\??\.\s*(?:push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin)\s*\(/g;

/** A character that continues an identifier, or a `.` that makes `state` someone's member. */
const JOINS_STATE = /[\w$.]/u;

/** A character that continues an identifier. */
const CONTINUES_NAME = /[\w$]/u;

/** Whether `state` at `at` in `read` is the one to move: standalone, and a member read unless bare. */
function movesState(read: string, at: number, bare: boolean): boolean {
  if (at > 0 && JOINS_STATE.test(read.charAt(at - 1))) {
    return false;
  }
  let next = at + "state".length;
  if (bare) {
    return !CONTINUES_NAME.test(read.charAt(next));
  }
  while (/\s/u.test(read.charAt(next))) {
    next += 1;
  }
  return read.charAt(next) === ".";
}

/**
 * Rewrite `state` in emitted code to what holds it there (`this.state`, `s`): the one way every
 * target does it (`spec.md` §23.1). Only a standalone `state` moves, so `prevstate.n` stays itself,
 * and in a body only code moves, so a string or a comment that mentions `state.` is left as
 * written.
 *
 * @param text - The body, or an expression.
 * @param to - What `state` becomes.
 * @param options - `bare` moves `state` alone too, not only `state.member`; `code: false` reads
 *   text that is not a body (an attribute's template), where nothing is a string or a comment.
 */
/**
 * Whether emitted source still names `state` on its own, after {@link rewriteState} moved every
 * `state.member` read: `${state.applySelection(state)}` hands the scope itself to a helper, as a
 * template may (the interpreter binds `state` as a parameter of every template). The element target
 * has no variable of that name, so a module whose templates do this declares one beside the alias
 * it reads through. A false positive (the word in literal text) costs one unused `const`.
 *
 * @param {string} source - Emitted template or expression source
 * @returns {boolean}
 */
export function readsBareState(source: string): boolean {
  for (let at = source.indexOf("state"); at !== -1; at = source.indexOf("state", at + 1)) {
    if (movesState(source, at, true) && !movesState(source, at, false)) {
      return true;
    }
  }
  return false;
}

export function rewriteState(
  text: string,
  to: string,
  options: { bare?: boolean; code?: boolean } = {},
): string {
  // Most text never names `state`, and every emitter calls this on every body and template.
  if (!text.includes("state")) {
    return text;
  }
  const bare = options.bare === true;
  const read = options.code === false ? text : maskCode(text);
  /* A scan rather than a lookbehind pattern: every emitter runs this on every body and template,
     and JavaScriptCore runs `(?<!…)` on its slow path, which a compile benchmark measured. */
  let out = "";
  let last = 0;
  for (let at = read.indexOf("state"); at !== -1; at = read.indexOf("state", at + 1)) {
    if (movesState(read, at, bare)) {
      out += text.slice(last, at) + to;
      last = at + "state".length;
    }
  }
  return out + text.slice(last);
}

/**
 * Collect every state key a handler writes to, across all the forms a body can take: a string body,
 * a structured body (spec §20), and an `$expression` node with a mutating operator.
 *
 * Used to keep prerender from baking a binding over an entry that changes after hydration. A plain
 * `{ "type": "string" }` entry holds a perfectly ordinary build-time value, so nothing else
 * distinguishes it from a constant — but if a handler assigns to it, interpolating it at build time
 * replaces the template in the emitted output and the element is dead for the life of the page.
 *
 * @param {JxDocumentValue | undefined} node
 * @param {Set<string>} into
 */
function collectAssignedStateKeys(node: JxDocumentValue | undefined, into: Set<string>) {
  if (isString(node)) {
    if (!node.includes("state.")) {
      return;
    }
    // Code only: an assignment a comment or a string mentions writes nothing (spec.md §23.1).
    const code = maskCode(node);
    for (const m of code.matchAll(STATE_ASSIGNMENT_RE)) {
      // SAFETY: the pattern's one capture group is outside any optional part, so a match has it.
      into.add(m[1] as string);
    }
    for (const m of code.matchAll(STATE_MUTATING_METHOD_RE)) {
      // SAFETY: the pattern's one capture group is outside any optional part, so a match has it.
      into.add(m[1] as string);
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const entry of node) {
      collectAssignedStateKeys(entry, into);
    }
    return;
  }
  if (!isNonNullObject(node)) {
    return;
  }
  /* SAFETY: `node` is a non-array object inside a handler body or an expression, so it is a
     document object, and every member of a document object is itself a document value. */
  const rec = node as Record<string, JxDocumentValue | undefined>;
  // A mutating expression names its destination as `target: { $ref: "#/state/x" }`.
  const { operator, target } = rec;
  if (
    isString(operator) &&
    isMutating(operator) &&
    isRef(target) &&
    target.$ref.startsWith("#/state/")
  ) {
    // SAFETY: `String.prototype.split` always returns at least one element.
    into.add(target.$ref.slice("#/state/".length).split("/")[0] as string);
  }
  for (const value of Object.values(rec)) {
    collectAssignedStateKeys(value, into);
  }
}

/**
 * The state keys written by handlers declared inline on an element (`onclick: { "$prototype":
 * "Function", … }` or an `$expression`), anywhere a render can reach: `children` in either shape, a
 * repeater's `map`, and a `$switch`'s `cases`.
 *
 * @param {SlotChildren} children
 * @param {Set<string>} into
 */
function collectInlineHandlerWrites(children: SlotChildren, into: Set<string>): void {
  for (const child of slotChildList(children)) {
    if (isMappedArray(child)) {
      collectInlineHandlerWrites(child.map ? [child.map] : [], into);
      continue;
    }
    if (!isNodeObject(child)) {
      continue;
    }
    for (const [key, value] of Object.entries(child)) {
      if (key.startsWith("on") && (isFunctionDef(value) || isExpressionDef(value))) {
        collectAssignedStateKeys(value.body ?? value.$expression, into);
      }
    }
    collectInlineHandlerWrites(
      Object.values(child.cases ?? {}).filter((c) => isNodeObject(c) && !isRefObject(c)),
      into,
    );
    collectInlineHandlerWrites(child.children, into);
  }
}

/**
 * Refuse a Function declaration that names both a `body` and a `$src` (spec.md §5.3 4d). The pair
 * has no meaning: each tier used to keep a different half, so a document that built in one target
 * did something else in another. Every place the compiler lowers a Function declaration calls this
 * first, so no target lets the pair through, and `where` names the declaration for the build
 * error.
 *
 * @param where - What the declaration is, for the message: `state entry "save"`.
 * @param def - The value found there; anything but a Function declaration is left alone.
 */
export function refuseBodyWithSrc(
  where: string,
  def: JxDocumentValue | JxStateDefinition | undefined,
): void {
  if (isFunctionDef(def) && declaresBodyAndSrc(def)) {
    throw new Error(
      `${where} declares both "body" and "$src"; they are mutually exclusive (spec.md §5.3 4d). Keep one.`,
    );
  }
}

/** What a document's `$src` Function entries import, split by when the module loads. */
export interface SrcImports {
  /** Statically imported modules → the `import { … }` clause members each one supplies. */
  eager: Map<string, Set<string>>;
  /** `$lazy` modules → the (export, local binding) pairs each one supplies. */
  lazy: Map<string, { binding: string; exportName: string }[]>;
}

/** The module text for a document's `$src` imports: static `import` lines, then lazy loaders. */
export interface SrcImportText {
  imports: string[];
  loaders: string[];
}

/**
 * The `$src` modules a document's Function entries import (spec.md §5.3 4d), for every compiled
 * target. A `$lazy` entry is split off from the eager imports, because its module loads on the
 * first call rather than with the page. One reader of `$lazy` is the point: two emitters of one
 * feature is how the client target came to ignore it and ship a static import.
 *
 * Refuses a lazy entry the document uses as a computed value: a computed reads its value
 * synchronously and a lazy binding can only hand back a promise, so binding it would render
 * `[object Promise]`.
 *
 * @param defs - The document's `state`.
 * @param roles - The document's verdicts from `classifyFunctionEntries`.
 */
export function collectFunctionImports(
  defs: Record<string, JxStateDefinition>,
  roles: ReadonlyMap<string, FunctionRole>,
): SrcImports {
  const imports: SrcImports = { eager: new Map(), lazy: new Map() };
  for (const [key, def] of Object.entries(defs)) {
    refuseBodyWithSrc(`state entry "${key}"`, def);
    if (!isFunctionDef(def) || !def.$src) {
      continue;
    }
    if (def.$lazy === true) {
      if (roles.get(key) === "computed") {
        throw new Error(
          `"${key}" declares "$lazy": true but is used as a computed value, not called. ` +
            `A lazily loaded function resolves to a promise; a computed must resolve now. ` +
            `Remove "$lazy", or call ${key}() from a handler instead of binding its value.`,
        );
      }
      let bindings = imports.lazy.get(def.$src);
      if (!bindings) {
        bindings = [];
        imports.lazy.set(def.$src, bindings);
      }
      bindings.push({ binding: key, exportName: srcExportName(key, def) });
      continue;
    }
    let names = imports.eager.get(def.$src);
    if (!names) {
      names = new Set();
      imports.eager.set(def.$src, names);
    }
    names.add(srcImportBinding(key, def));
  }
  return imports;
}

/**
 * The module text for {@link collectFunctionImports}: the static `import` lines, and the memoized
 * dynamic loaders for `$lazy` entries. A static import is a download, a parse and an evaluate on
 * every page that renders the component, whether or not anybody calls the function: jxsuite.com's
 * search client is 70 kB of MiniSearch fetched by every visitor, most of whom never open search.
 * The local binding keeps its name so every call site is unchanged; what changes is that it now
 * returns a promise.
 *
 * @param imports - What the document imports.
 * @param rewriteSrc - Maps a bundleable specifier (`npm:…`, `./relative`) to its `/assets/` bundle
 *   URL; the site build bundles them after all documents compile (spec.md §12).
 */
export function emitSrcImports(
  imports: SrcImports,
  rewriteSrc?: (specifier: string) => string,
): SrcImportText {
  const importLines: string[] = [];
  for (const [src, names] of imports.eager) {
    importLines.push(
      `import { ${[...names].join(", ")} } from '${rewriteSrc ? rewriteSrc(src) : src}';`,
    );
  }
  const loaders: string[] = [];
  let index = 0;
  for (const [src, entries] of imports.lazy) {
    const mod = `_jxLazy${index}`;
    index += 1;
    loaders.push(
      `let ${mod};`,
      `const ${mod}Load = () => (${mod} ??= import('${rewriteSrc ? rewriteSrc(src) : src}'));`,
      ...entries.map(
        ({ binding, exportName }) =>
          `const ${binding} = (...args) => ${mod}Load().then((m) => m.${exportName}(...args));`,
      ),
    );
  }
  return { imports: importLines, loaders };
}

/** How {@link buildInitialScope} treats an entry a handler writes. */
export interface BuildScopeOptions {
  /**
   * Hold every entry a handler in the document writes as runtime-only, so no template reading it
   * resolves. Only the pass that REPLACES a template with its value asks for this (the site build's
   * page-document scope, compiler.md §8.1): a baked value there is a dead binding. Everywhere a
   * binding survives the prerender (a component's module re-renders its template, a dynamic page's
   * module binds what it prerenders) the entry bakes its initial value, which is the first paint.
   */
  holdMutable?: boolean;
  /**
   * The document the `state` block belongs to, for a holding scope: a handler written inline on an
   * element's `on*` key writes state exactly as one declared in `state` does, and its writes are
   * held too (compiler.md §8.1 scans "every handler body in the document").
   */
  document?: JxElement | JxMutableNode | undefined;
  /**
   * The document's verdicts from `classifyFunctionEntries`. A caller that holds the document passes
   * them so a use outside `state` (an `on*` binding, a template's `state.key(…)`) counts. Absent,
   * only a use inside `state` does (spec.md §5.3 4b).
   */
  roles?: ReadonlyMap<string, FunctionRole>;
}

/**
 * A scope function that wraps authored data answers `String()` with that data, as a function built
 * from source text does, so a reader asking what it mentions finds out.
 */
function readingAs<Fn extends object>(source: string, fn: Fn): Fn {
  return Object.defineProperty(fn, "toString", { value: () => source });
}

/**
 * The build-time scope of a `state` block: what each entry holds before any handler has run.
 *
 * @param {Record<string, JxStateDefinition>} [defs]
 * @param {JxScope | null} [parentScope]
 * @param {BuildScopeOptions} [options]
 * @returns {JxScope}
 * @docs framework/build
 */
export function buildInitialScope(
  defs: Record<string, JxStateDefinition> = {},
  parentScope: JxScope | null = null,
  options: BuildScopeOptions = {},
) {
  assertNoCallCycles(defs);
  const scope = emptyScope(parentScope);
  // Keys whose real value only exists after hydration, so prerender must not interpolate them —
  // See `readsRuntimeOnlyState`. Seeded from the parent so nested scopes inherit the marks.
  const inherited = parentScope ? runtimeOnlyKeysOf(parentScope) : undefined;
  const runtimeOnly = new Set<string>(inherited);
  // Attached up front, and mutated in place by the passes below, so the template pass at the end can
  // Consult the marks the earlier passes added.
  Object.defineProperty(scope, RUNTIME_ONLY_KEYS, {
    configurable: true,
    enumerable: false,
    value: runtimeOnly,
    writable: true,
  });

  // Pass 0, for a holding scope only: every entry some handler in this document writes to is
  // Mutable, so a pass that replaces a template with its value must not bake over it. Narrow on
  // Purpose: an entry nothing ever writes stays bakeable, so prerendered content is preserved for
  // SEO. A `$src` handler's assignments live in a JS file this builder cannot open, so a write that
  // Only happens there is still missed. A scope that does not hold bakes the entry's initial value,
  // Because the binding that reads it outlives the prerender (compiler.md §8.1).
  if (options.holdMutable === true) {
    const assigned = new Set<string>();
    for (const def of Object.values(defs)) {
      if (isFunctionDef(def) || isExpressionDef(def)) {
        collectAssignedStateKeys(def.body ?? def.$expression, assigned);
      }
    }
    if (options.document) {
      collectInlineHandlerWrites([options.document], assigned);
    }
    for (const key of assigned) {
      if (key in defs) {
        runtimeOnly.add(key);
      }
    }
  }

  // The same verdict every other tier reads (spec.md §5.3 4b, 4d).
  const roles = options.roles ?? classifyFunctionEntries({ state: defs });

  for (const [key, def] of Object.entries(defs)) {
    if (!isNonNullObject(def) || Array.isArray(def)) {
      setOwnScopeValue(scope, key, cloneValue(def));
      continue;
    }
    if ("default" in def) {
      setOwnScopeValue(scope, key, cloneValue(def.default));
      continue;
    }
    if (isServerFnDef(def)) {
      // Its value is an answer from the site worker. Storing the definition object instead would
      // Let a template that reads it bake `{ $src, $export, timing }` into the page.
      runtimeOnly.add(key);
      continue;
    }
    if (!def.$prototype && !("$expression" in def) && !isPureTypeDef(def)) {
      setOwnScopeValue(scope, key, cloneValue(def));
    }
  }

  // Template-string entries are deferred to a third pass: whether one is resolvable depends on the
  // Runtime-only marks the loop below adds, and key order must not decide the answer.
  const templateDefs: [string, string][] = [];
  // Entries the classifier calls computed are deferred for the same reason. A computed is stored in
  // The scope as its already-evaluated *result*, so a template reading it sees an ordinary string
  // And prerender bakes it — destroying the binding rather than merely staling it (issue #124).
  const computedBodies: [string, string][] = [];
  /* Every other entry the scope holds a value or a callable for, by its source: an `$expression`
     (a computed, a handler or a named formula) and a Function body, string or structured. Each
     joins the fixpoint below, so what compiler.md §8.1 says of a computed holds of them all: one
     that reads a runtime-only entry is runtime-only in turn. A repeater asks this of its `items`,
     `filter` and `sort` before the build expands it (`isRuntimeOnlyRef`). */
  const entrySources: [string, string][] = [];

  for (const [key, def] of Object.entries(defs)) {
    if (isTemplateString(def)) {
      templateDefs.push([key, def]);
      continue;
    }
    if (!isNonNullObject(def)) {
      continue;
    }
    if (isExpressionDef(def)) {
      const node = def.$expression;
      entrySources.push([key, JSON.stringify(node)]);
      if (isNamedFormulaDef(def)) {
        // Named formula: callable, positional args mapped onto its declared parameters.
        setOwnScopeValue(scope, key, formulaCallable(node, def.parameters, scope));
      } else if (isMutating(node.operator)) {
        setOwnScopeValue(
          scope,
          key,
          readingAs(JSON.stringify(node), (s: JxScope, event: Event) =>
            evaluateExpression(node, s, event),
          ),
        );
      } else {
        defineLazyScopeValue(scope, key, () => evaluateExpression(node, scope, null));
      }
      continue;
    }
    if (isFunctionDef(def)) {
      refuseBodyWithSrc(`state entry "${key}"`, def);
      if (hasStructuredBody(def)) {
        // Structured body (spec §20): a side-effecting handler in the build-time scope. Build-time
        // Code may call it bare, so the scope it runs against falls back to this one.
        const { body } = def;
        entrySources.push([key, JSON.stringify(body)]);
        if (Array.isArray(def.parameters) && def.parameters.length > 0) {
          // A non-empty `parameters` list makes a positional callable (spec.md §20.3). No dispatch
          // Target: the build has no DOM.
          const params: readonly FormulaParameter[] = def.parameters;
          setOwnScopeValue(
            scope,
            key,
            readingAs(JSON.stringify(body), (...argValues: JxScope[string][]) =>
              runStatements(body, scope, null, { args: bindFormulaArgs(params, argValues) }),
            ),
          );
        } else {
          setOwnScopeValue(
            scope,
            key,
            readingAs(JSON.stringify(body), (s?: JxScope, event?: Event) =>
              runStatements(body, s ?? scope, event ?? null),
            ),
          );
        }
      } else if (isString(def.body)) {
        const { body } = def;
        // One parameter list in every tier (spec.md §5.3 4d): `state` first, then the other declared
        // Names in order, so a call site's `(state, event)` binds by position.
        /* SAFETY: the function takes exactly those parameters; a call never checks its arguments,
           and what the body returns is one more scope member. */
        const fn = bodyFunction(handlerParamNames(def), body) as (
          ...args: (JxScope | Event | undefined)[]
        ) => JxScope[string];
        if (roles.get(key) === "computed" && bodyAwaits(body)) {
          // A computed that awaits answers a promise, which is no value to prerender.
          setOwnScopeValue(scope, key, null);
          runtimeOnly.add(key);
        } else if (roles.get(key) === "computed") {
          defineLazyScopeValue(scope, key, () => fn(scope));
          computedBodies.push([key, body]);
        } else {
          setOwnScopeValue(scope, key, fn);
          entrySources.push([key, body]);
        }
      } else {
        // Bodyless `$src` Function — the real implementation is only loaded in the browser, so this
        // Is a placeholder standing in for its callable shape, never its value.
        setOwnScopeValue(scope, key, () => {});
        runtimeOnly.add(key);
      }
      continue;
    }
    if (
      isPrototypeDef(def) &&
      (def.$prototype === "LocalStorage" || def.$prototype === "SessionStorage")
    ) {
      setOwnScopeValue(scope, key, cloneValue(def.default ?? null));
      continue;
    }
    if (isPrototypeDef(def) && def.$prototype === "Request") {
      // A client-timing fetch has no build-time value at all — not even a placeholder.
      runtimeOnly.add(key);
    }
    if (isClientExternalClass(def)) {
      // Its value is whatever the class resolves to in the browser (compiler.md §3).
      runtimeOnly.add(key);
    }
  }

  // A state entry that reads a runtime-only key cannot resolve until hydration either, so it is
  // Runtime-only in turn. Without this, prerender would bake the failed evaluation (`null`) into
  // Every template that reads *this* entry, one step removed from the original. Iterated to a
  // Fixpoint because marking one entry can qualify another, in either direction, and declaration
  // Order must not decide the answer.
  let marked = true;
  while (marked) {
    marked = false;
    for (const [key, source] of [...computedBodies, ...templateDefs]) {
      if (!runtimeOnly.has(key) && readsRuntimeOnlyState(source, scope)) {
        runtimeOnly.add(key);
        marked = true;
      }
    }
    for (const [key, source] of entrySources) {
      if (!runtimeOnly.has(key) && readsMarkedState(source, runtimeOnly)) {
        runtimeOnly.add(key);
        marked = true;
      }
    }
  }

  for (const [key, template] of templateDefs) {
    defineLazyScopeValue(scope, key, () => evaluateStaticTemplate(template, scope));
  }

  return scope;
}

/**
 * @param {JxScope} scope
 * @param {string} key
 * @param {JxScope[string]} value - Any scope member: document data or a build-time callable
 */
export function setOwnScopeValue(scope: JxScope, key: string, value: JxScope[string]) {
  Object.defineProperty(scope, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });
}

/**
 * @param {JxScope} scope
 * @param {string} key
 * @param {() => JxScope[string]} getter - Computes the member on read
 */
export function defineLazyScopeValue(scope: JxScope, key: string, getter: () => JxScope[string]) {
  Object.defineProperty(scope, key, {
    configurable: true,
    enumerable: true,
    get: getter,
  });
}

/**
 * @param {JxDocumentValue | undefined} value - A bindable document value: a `$ref`, a template
 *   string, or a literal returned as is
 * @param {JxScope | null} scope
 * @returns {unknown}
 */
export function resolveStaticValue(value: JxDocumentValue | undefined, scope: JxScope | null) {
  if (isRef(value)) {
    return resolveRefValue(value.$ref, scope!);
  }
  if (isTemplateString(value)) {
    return evaluateStaticTemplate(value, scope);
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRefObject(value: unknown): value is JxRef {
  return isRef(value);
}

/**
 * The JavaScript expression a `$ref` lowers to in an emitted template: the one lowering of both
 * compiled targets, dispatching on the scheme as `resolveRef` in `@jxsuite/runtime` does.
 *
 * A read answers `undefined` through a missing step, as the interpreter does (spec.md §7.1), so a
 * list over a `Request` that has not answered is empty rather than a `TypeError` thrown inside the
 * render effect. A callee keeps the plain accessor, because calling nothing is not a read.
 *
 * A prop reaches a component through its state, so `parent#/` reads `state` as `#/state/` does. The
 * first segment of a `$map/` pointer is the emitted loop variable, which a row may leave empty.
 *
 * @param {string} written - The `$ref` as the document holds it
 * @param {string} statePrefix - The identifier state is bound to, `s` or `state`
 * @param {{ callee?: boolean }} [position]
 * @returns {string}
 */
export function refExpression(
  written: string,
  statePrefix: string,
  { callee = false }: { callee?: boolean } = {},
): string {
  const member = (base: string, path: string, nullableBase = false) =>
    callee ? refAccessor(base, path) : refReader(base, path, nullableBase);
  const ref = canonicalMapRef(written);
  if (ref.startsWith("$map/")) {
    const [head, ...rest] = refSegments(ref.slice("$map/".length));
    return member(head ?? "", rest.map((seg) => escapeToken(seg)).join("/"), true);
  }
  if (ref.startsWith("#/state/")) {
    return member(statePrefix, ref.slice("#/state/".length));
  }
  if (ref.startsWith("parent#/")) {
    return member(statePrefix, ref.slice("parent#/".length));
  }
  if (ref.startsWith("window#/")) {
    return member("window", ref.slice("window#/".length));
  }
  if (ref.startsWith("document#/")) {
    return member("document", ref.slice("document#/".length));
  }
  return member(statePrefix, ref);
}

/**
 * @param {JsonValue | undefined} refValue - A `$ref` member as the document holds it; anything but
 *   a string is returned as is
 * @param {JxScope} scope
 * @returns {unknown}
 */
export function resolveRefValue(refValue: JsonValue | undefined, scope: JxScope) {
  if (!isString(refValue)) {
    return refValue;
  }
  const mapRef = canonicalMapRef(refValue);
  if (mapRef.startsWith("$map/")) {
    const parts = mapRef.split("/");
    const key = parts[1]!;
    /* SAFETY: `?.` stops at null and undefined, and every other value answers a member read by
       name; the member comes back as a scope member, so the view claims nothing about its type. */
    const row = scope.$map as JxScope | null | undefined;
    const base = row?.[key] ?? scope[`$map/${key}`];
    return parts.length > 2 ? getPathValue(base, parts.slice(2).join("/")) : base;
  }
  if (refValue.startsWith("#/state/")) {
    // One call, not a hand-split leading token: slicing at the first `/` skipped unescaping it, so
    // `#/state/a~1b/c` looked for a member called `a~1b` rather than `a/b`.
    return getPathValue(scope, refValue.slice("#/state/".length));
  }
  /*
   * An unrecognized scheme is still a path, matching the runtime resolvers and the lowerer.
   * Reading it as one key returned null for `a/b` while the emitted client module walked it.
   */
  return getPathValue(scope, refValue) ?? null;
}

/**
 * Detect whether a template string interpolates a state value that only exists after hydration.
 *
 * Evaluating one of those at build time is worse than leaving it alone. The build-time scope holds
 * a `() => {}` placeholder for a bodyless `$src` Function and nothing at all for a `Request`, so
 * the template resolves to text like `() => {}`, `undefined` or `""` — and that text _replaces_ the
 * template in the emitted HTML, so the client-side binding is destroyed rather than merely wrong.
 * Returning "unresolvable" instead leaves the template in place for the client to populate.
 *
 * A read that _calls_ the value is left alone: invoking a build-time callable is exactly how named
 * formulas (spec.md §19.4c) are meant to be used during prerender.
 *
 * @param {string} str
 * @param {JxScope | null} scope
 * @returns {boolean}
 */
function readsRuntimeOnlyState(str: string, scope: JxScope | null) {
  if (!scope) {
    return false;
  }
  for (const match of str.matchAll(/\bstate\.([A-Za-z_$][\w$]*)\s*(\()?/g)) {
    if (match[2]) {
      continue;
    }
    // SAFETY: capture group 1 is outside any optional part of the pattern, so a match has it.
    const key = match[1] as string;
    if (isRuntimeOnlyKey(scope, key)) {
      return true;
    }
  }
  return false;
}

/**
 * Whether one state key holds no build-time value: it carries a runtime-only mark, or reading it
 * yields a function (a placeholder for a bodyless `$src`, or a handler).
 *
 * @param {JxScope} scope
 * @param {string} key
 * @returns {boolean}
 */
function isRuntimeOnlyKey(scope: JxScope, key: string): boolean {
  if (runtimeOnlyKeysOf(scope)?.has(key)) {
    return true;
  }
  // Reading the key can run a computed's getter, which is free to throw on partial build-time
  // Data. A throw says nothing about whether the entry is runtime-only, so it is not a mark.
  let value: JxScope[string];
  try {
    value = scope[key];
  } catch {
    return false;
  }
  return isFunction(value);
}

/**
 * Whether a `$ref` reads state the build cannot settle (compiler.md §8.1): `window#/` and
 * `document#/` have no build-time value, a `$map/` pointer is a row value, and a state pointer
 * (`#/state/`, `parent#/` or a bare path) is judged by its head entry.
 *
 * @param {string} ref
 * @param {JxScope | null} scope
 * @returns {boolean}
 */
export function refReadsRuntimeOnlyState(ref: string, scope: JxScope | null): boolean {
  if (ref.startsWith("window#/") || ref.startsWith("document#/")) {
    return true;
  }
  if (ref.startsWith("$map/") || !scope) {
    return false;
  }
  let path = ref;
  if (ref.startsWith("#/state/")) {
    path = ref.slice("#/state/".length);
  } else if (ref.startsWith("parent#/")) {
    path = ref.slice("parent#/".length);
  } else if (ref.includes("#/")) {
    return false;
  }
  const [head] = refSegments(path);
  return head !== undefined && head !== "" && isRuntimeOnlyKey(scope, head);
}

/**
 * Whether an entry's source reads a state key already marked runtime-only: a `#/state/<key>`
 * pointer in a structured body or an `$expression`, or a `state.<key>` member in a string body.
 * Narrower than {@link readsRuntimeOnlyState} on purpose: it consults the marks alone and never
 * reads the scope, so a callable that names another callable is not marked for that.
 *
 * @param {string} source - A string body, or the JSON text of a structured body or expression
 * @param {ReadonlySet<string>} runtimeOnly
 * @returns {boolean}
 */
function readsMarkedState(source: string, runtimeOnly: ReadonlySet<string>): boolean {
  for (const match of source.matchAll(/#\/state\/([^"/\\]+)|\bstate\.([A-Za-z_$][\w$]*)/g)) {
    const [, token, member] = match;
    const key = token === undefined ? member : token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (key !== undefined && runtimeOnly.has(key)) {
      return true;
    }
  }
  return false;
}

/** A bound text's value as it is written: a date that could not be read is no value (§8.1). */
export function blankUnreadableDate<T>(value: T): T | "" {
  const unreadable =
    value instanceof Date ? Number.isNaN(value.getTime()) : value === "Invalid Date";
  return unreadable ? "" : value;
}

/**
 * The same for an element's text, which only a template or a `$ref` can have made from a missing
 * field: words an author typed are written as typed.
 */
export function writtenText<T>(source: JxDocumentValue | undefined, value: T): T | "" {
  return isTemplateString(source) || isRef(source) ? blankUnreadableDate(value) : value;
}

/**
 * The JavaScript expression a Shape 3 template string compiles to (spec.md §5.3): the expression
 * itself, parenthesized, when the template is ONE expression, so it keeps its own type, and a
 * template literal otherwise, which is a string by construction. The same line
 * {@link evaluateStaticTemplate} and the runtime draw, so a prerendered page, a hydrated component
 * and Studio's canvas read `"${state.a === state.b}"` as the same boolean.
 *
 * @param {string} template - Template source, already rewritten to the target's state prefix
 * @returns {string} A JavaScript expression
 */
export function templateValueSource(template: string): string {
  return isSingleExpression(template) ? `(${template.slice(2, -1)})` : `\`${template}\``;
}

/**
 * @param {string} str
 * @param {JxScope | null} scope
 * @returns {unknown}
 */
export function evaluateStaticTemplate(str: string, scope: JxScope | null) {
  if (readsRuntimeOnlyState(str, scope)) {
    return null;
  }
  /*
   * `$site` and `$page` are bound as parameters, not just left on `state`.
   *
   * `injectContext` puts them on the document's state, so `${state.$site.name}` always worked — but
   * every example in site-architecture.md §8.2 writes the bare `${$site.name}`, and that threw a
   * ReferenceError the catch below turned into a silent null. A `$head` title referencing the site
   * name reached the page as the literal template text.
   */
  const args = ["state", "$map", "$site", "$page"];
  const values = [scope, scope?.$map, scope?.$site, scope?.$page];
  /* Inside a repeater row the bare `item` and `index` are bound too, as the compiled map callback
     and the interpreter bind them (spec.md §10.2). Only there: outside a row the names stay
     unbound, so a template that reads one fails to resolve as it always did. */
  const row = scope?.$map;
  if (isNonNullObject(row) && !Array.isArray(row)) {
    args.push("item", "index");
    /* SAFETY: a non-array object answers a member read by name, and a row frame's members are scope
       values; the view claims nothing about their types. */
    const frame = row as JxScope;
    values.push(frame.item, frame.index);
  }
  try {
    const body = isSingleExpression(str) ? `return (${str.slice(2, -1)})` : `return \`${str}\``;
    /* SAFETY: `new Function` compiles exactly the parameters in `args`, and its body returns a
       template's value, which is whatever the scope it reads holds: one more scope member. */
    const fn = new Function(...args, body) as (...a: JxScope[string][]) => JxScope[string];
    return fn(...values);
  } catch {
    return null;
  }
}

/**
 * @param {JxScope[string]} base - A scope, or any member read from one
 * @param {string} path
 * @returns {unknown}
 */
export function getPathValue(base: JxScope[string], path: string) {
  return readPath(base, path);
}

/**
 * A deep copy of an object, so a scope never aliases the document it was built from; anything else
 * is returned as is.
 *
 * @template T The value being copied; returned unchanged unless it is an object.
 * @param {T} value
 * @returns {T}
 */
export function cloneValue<T>(value: T): T {
  if (!isNonNullObject(value)) {
    return value;
  }
  return structuredClone(value);
}

// ─── HTML building ────────────────────────────────────────────────────────────

/**
 * The inline `style` declarations of one node: the custom properties its rules read their reactive
 * values through, resolved against `scope`. Custom properties, never a declaration: every
 * declaration is a stylesheet rule (`collectStyles` gives it a class handle).
 *
 * @param {JxStyle | null | undefined} style
 * @param {JxScope | null} scope
 * @param {string | undefined} key - The element's style handle ({@link styleHandleOf})
 * @param {boolean} [literal] - The node is spliced data, whose values are written as they stand
 * @returns {string} `--name: value; --name: value`, or "" when nothing resolves
 */
export function inlineStyleDeclarations(
  style: JxStyle | null | undefined,
  scope: JxScope | null,
  key: string | undefined,
  literal = false,
): string {
  if (!scope) {
    return "";
  }
  return resolveInlineStyle(style, key, scope, {}, literal)
    .map(([name, value]) => `${name}: ${value}`)
    .join("; ");
}

/**
 * The text a DOM property writes into its content attribute, converted as the property's setter
 * converts it (spec.md §8.1), or `null` when it writes no attribute.
 *
 * - `null`, `undefined` and anything that is not a string, number or boolean write nothing.
 * - A `text` row writes the value's string form, the empty string included (`alt=""` and `value=""`
 *   mean something).
 * - A `boolean` row applies ToBoolean, then writes its keyword (`translate` is `yes` or `no`) or
 *   what `booleanAttrValue` gives the attribute: `""` for presence, a word for an enumerated one.
 * - `hidden` keeps the `until-found` keyword and otherwise follows truthiness.
 *
 * @param {Reflection} reflection - The row `reflectedAttribute` returned for the property
 * @param {JxScope[string]} value - The property's value, already resolved
 * @returns {string | null} The attribute's text (`""` is the bare form for a `boolean` or `hidden`
 *   row), or null to write nothing
 * @docs framework/concepts/elements
 */
export function propertyAttrText(reflection: Reflection, value: JxScope[string]): string | null {
  if (!isString(value) && !isNumber(value) && !isBoolean(value)) {
    return null;
  }
  if (reflection.kind === "text") {
    return String(value);
  }
  if (reflection.kind === "hidden") {
    if (isString(value) && value.toLowerCase() === "until-found") {
      return "until-found";
    }
    return value ? "" : null;
  }
  const on = Boolean(value);
  if (reflection.keywords) {
    return reflection.keywords[on ? 0 : 1];
  }
  return booleanAttrValue(reflection.attribute, on);
}

/** The `<input>` types whose `value` is the attribute itself, and never text someone edits. */
const VALUE_REFLECTS: ReadonlySet<string> = new Set([
  "button",
  "checkbox",
  "hidden",
  "image",
  "radio",
  "reset",
  "submit",
]);

/** Whether an `<input>`'s literal type makes its `value` reflect; with no type it is a text field. */
function valueReflects(def: JxMutableNode): boolean {
  const type = def.type ?? def.attributes?.type;
  return isString(type) && VALUE_REFLECTS.has(type.toLowerCase());
}

/**
 * How a generated module binds a DOM property to a `$ref`, so that a missing value writes nothing
 * (spec.md §8.1) as the interpreter's `clearProperty` leaves it. The platform's setters turn
 * `undefined` into the word "undefined" or into `0`, so such a property is not assigned:
 *
 * - `attribute`: it reflects, so the attribute is bound and a missing value removes it;
 * - `text`: it is live text, or `attributes` names the same attribute, so a missing value is `""`;
 * - `property`: anything else is assigned as it is. A custom element's properties are props
 *   (§13.2).
 *
 * @param {JxMutableNode} def - The element
 * @param {string} key - The DOM property name
 * @returns {{ form: "attribute"; name: string } | { form: "property" | "text" }}
 */
export function boundPropertyForm(
  def: JxMutableNode,
  key: string,
): { form: "attribute"; name: string } | { form: "property" | "text" } {
  const tag = isString(def.tagName) ? def.tagName : "div";
  if (tag.includes("-")) {
    return { form: "property" };
  }
  if (isContentProperty(tag, key)) {
    return { form: "text" };
  }
  const reflection = reflectedAttribute(tag, key);
  if (reflection?.kind !== "text") {
    return { form: "property" };
  }
  const shared = Object.keys(def.attributes ?? {}).some(
    (name) => name.toLowerCase() === reflection.attribute,
  );
  const live = reflection.live && !(key === "value" && valueReflects(def));
  return live || shared ? { form: "text" } : { form: "attribute", name: reflection.attribute };
}

/**
 * A property bound to a `$ref`, as one part of a lit template ({@link boundPropertyForm}).
 *
 * @param {JxMutableNode} def - The element
 * @param {string} key - The DOM property name
 * @param {string} read - The expression the `$ref` lowers to
 * @returns {string}
 */
export function litBoundProperty(def: JxMutableNode, key: string, read: string): string {
  const bound = boundPropertyForm(def, key);
  if (bound.form === "attribute") {
    return `${bound.name}="\${${read} ?? nothing}"`;
  }
  return `.${key}="\${${read}${bound.form === "text" ? ' ?? ""' : ""}}"`;
}

/** The properties `buildAttrs` has always written, in the order it writes them. */
const LEADING_PROPERTIES = ["hidden", "tabIndex", "title", "lang", "dir"] as const;

/** Keys `buildAttrs` writes at a fixed position, ahead of the definition's other properties. */
const NON_PROPERTY_KEYS: ReadonlySet<string> = new Set([...LEADING_PROPERTIES, "id", "className"]);

/**
 * Every key `buildAttrs` does not read as a property in key order, so a member costs one lookup:
 * the reserved keys, the positioned ones, and the two content members nearly every element sets,
 * which HTML reflects to no attribute.
 */
const POSITIONED_OR_RESERVED_KEYS: ReadonlySet<string> = new Set([
  ...RESERVED_KEYS,
  ...NON_PROPERTY_KEYS,
  "textContent",
  "innerHTML",
]);

/**
 * A property's value at build time, or `undefined` when the build has none: the pointer names
 * runtime-only state (asked before the read, as `renderMappedRows` does), or reading it threw,
 * which a computed's getter is free to do on build-time data.
 *
 * @param {JxDocumentValue | undefined} value
 * @param {JxScope | null} scope
 * @returns {JxScope[string]}
 */
function resolvePropertyValue(
  value: JxDocumentValue | undefined,
  scope: JxScope | null,
): JxScope[string] {
  if (isRef(value) && (scope === null || isRuntimeOnlyRef(value.$ref, scope))) {
    return undefined;
  }
  try {
    return resolveStaticValue(value, scope);
  } catch {
    return undefined;
  }
}

/**
 * One attribute as it is written into a start tag: bare when a boolean wrote the empty string.
 *
 * @param {string} name
 * @param {string} text
 * @param {boolean} bare - Whether an empty text is presence (`open`) and not a value (`alt=""`)
 * @returns {string}
 */
function serializeAttr(name: string, text: string, bare: boolean): string {
  return bare && text === "" ? ` ${name}` : ` ${name}="${escapeHtml(text)}"`;
}

/**
 * Build an HTML attribute string from a static element definition.
 *
 * Every DOM property the definition sets is written as the content attribute HTML reflects it to
 * (spec.md §8.1), from the one table in `@jxsuite/runtime/dom-properties`: the runtime assigns the
 * property and the platform reflects it, and built HTML has to say the same thing in attributes.
 * Order: `id`, `class`, then `hidden`, `tabindex`, `title`, `lang` and `dir`, then the other
 * properties in the definition's key order, then `style`, then `attributes`, then the markers.
 *
 * Each attribute name is written once. Where a property and an `attributes` entry name the same
 * attribute, the entry is written in the property's place, because the runtime applies attributes
 * after properties; an entry that resolves to nothing removes it. A live row (`value` on an
 * `<input>`, `checked`, `selected`, `muted`) is the exception: the property set a state a later
 * attribute write does not move, so the property's attribute stays. `class` is one attribute by its
 * own rule (spec.md §9.2).
 *
 * @param {JxElement | JxMutableNode} def
 * @param {JxScope | null} scope
 * @param {string} [hostStyle] - Custom properties resolved by the caller against ANOTHER scope,
 *   folded into the same `style` attribute after the node's own. A nested component instance is the
 *   one caller: its own `style` resolves against the parent's scope, while the definition's host
 *   style resolves against the instance's, and an element cannot carry two `style` attributes.
 * @returns {string}
 * @docs framework/concepts/elements
 */
export function buildAttrs(def: JxElement | JxMutableNode, scope: JxScope | null, hostStyle = "") {
  const tag = resolveStaticTagName(def.tagName, scope);
  // Attribute name to its serialized form, in the order written. Names are lowercase.
  const written = new Map<string, string>();
  // Allocated by the first live row: most elements have none.
  let live: Set<string> | undefined;

  /* Spliced content is data, never a template (spec.md §8.4): its values are written as they stand. */
  const literal = isLiteralNode(def);
  /* SAFETY: a template resolves to a scope value, the same as `resolvePropertyValue` reads it. */
  const resolve = (value: JxDocumentValue | undefined): JxDocumentValue | JxScope[string] =>
    literal ? value : (resolveStaticValue(value, scope) as JxScope[string]);

  const id = resolve(def.id);
  if (id) {
    written.set("id", serializeAttr("id", String(id), false));
  }
  /* One `class` attribute, at the `className` position: the author's classes, then the style
     handle (spec.md §9.2). The author's are `attributes.class` when the element writes one, which
     is what the runtime leaves in effect, since it applies attributes after properties. */
  const mergesClass = writesMergedClass(def);
  const authorClass = mergesClass ? resolve(authorClassValue(def)) : null;
  const className = [
    isString(authorClass) || isNumber(authorClass) ? String(authorClass) : "",
    styleHandleOf(def) ?? "",
  ]
    .filter((token) => token !== "")
    .join(" ");
  if (className) {
    written.set("class", serializeAttr("class", className, false));
  }

  const writeProperty = (key: string, value: JxDocumentValue | undefined) => {
    // An absent member writes nothing and decides nothing, so it is not worth a table lookup.
    if (value === undefined) {
      return;
    }
    const reflection = reflectedAttribute(tag, key);
    if (!reflection) {
      return;
    }
    /* SAFETY: a literal property is a document value the build reads as the scope value it
       would have resolved to; the reflection below ignores any that is not text. */
    const resolved = literal ? (value as JxScope[string]) : resolvePropertyValue(value, scope);
    /* A live row decides its attribute even when it writes none: `checked: false` leaves the box
       unchecked whatever `attributes.checked` says afterwards. A value the build cannot read
       decides nothing. */
    if (reflection.live && resolved !== undefined) {
      live ??= new Set();
      live.add(reflection.attribute);
    }
    const text = propertyAttrText(reflection, resolved);
    if (text !== null) {
      written.set(
        reflection.attribute,
        serializeAttr(reflection.attribute, text, reflection.kind !== "text"),
      );
    }
  };
  for (const key of LEADING_PROPERTIES) {
    writeProperty(key, def[key]);
  }
  /* Read by key, not as entries: this runs for every element a build writes, and an entry array per
     member was a measurable share of a static page's compile. */
  const members: Readonly<Record<string, JxDocumentValue | undefined>> = def;
  for (const key of Object.keys(members)) {
    if (
      POSITIONED_OR_RESERVED_KEYS.has(key) ||
      key.startsWith("$") ||
      key.startsWith("on") ||
      isContentProperty(tag, key)
    ) {
      continue;
    }
    /* A definition's own member outside the reserved, `$` and `on` keys is a DOM property's value,
       which a document writes as a literal, a `$ref` or a template (spec.md §8.1). */
    writeProperty(key, members[key]);
  }

  /* The variables the element's rules read, then the ones a nested instance's host is given: one
     element carries them in a single `style` attribute. */
  const variables = [
    inlineStyleDeclarations(def.style, scope, styleHandleOf(def), literal),
    hostStyle,
  ]
    .filter(Boolean)
    .join("; ");
  /* An author's own `attributes.style` joins them, after them. A second `style` attribute is one the
     parser discards, and the author's is literal text at inline precedence (spec.md §9.1). */
  let authorStyle = "";

  let rest = "";
  if (def.attributes) {
    for (const [k, v] of Object.entries(def.attributes)) {
      // Already written above, merged with the style handle.
      if (mergesClass && k === "class") {
        continue;
      }
      const value = resolve(v);
      if (variables && k.toLowerCase() === "style") {
        authorStyle = isString(value) ? value : "";
        continue;
      }
      /**
       * A boolean is the attribute's PRESENCE or its text, depending on which family HTML puts the
       * attribute in — `booleanAttrValue` owns that judgement, and the runtime asks it the same
       * question so a prerendered page cannot change meaning as it hydrates.
       *
       * @docs framework/concepts/elements
       *
       * Stringifying a boolean emitted `open="false"`, and HTML reads a boolean attribute by
       * Presence alone — so the author wrote "closed" and the page rendered open. Nor could the
       * Template return nothing instead: `resolveDocTemplates` and `expandMapTemplate` both `?? v`,
       * Which restores the raw `${…}` source on a null. Absence therefore has to be expressible
       * HERE, and `false` is the only value that can mean it.
       *
       * A _string_ is never reinterpreted, in either family. `"aria-current": "false"` is the docs
       * Sidebar's own not-the-current-page marker, and second-guessing it would be this same defect
       * Pointed the other way.
       */
      let serialized: string | null = null;
      if (isBoolean(value)) {
        const text = booleanAttrValue(k, value);
        serialized = text === null ? null : serializeAttr(k, text, true);
      } else if (isString(value) || isNumber(value)) {
        serialized = serializeAttr(k, String(value), false);
      }
      /* A name a property already wrote (`setAttribute` lowercases the name on an HTML element, so
         the match ignores ASCII case) is written once, as the runtime leaves it. */
      const name = k.toLowerCase();
      if (live?.has(name)) {
        continue;
      }
      if (written.has(name)) {
        if (serialized === null && (value === null || value === undefined || isBoolean(value))) {
          written.delete(name);
        } else if (serialized !== null) {
          written.set(name, serialized);
        }
        continue;
      }
      rest += serialized ?? "";
    }
  }

  let out = "";
  for (const serialized of written.values()) {
    out += serialized;
  }

  const inline = [variables, authorStyle].filter(Boolean).join("; ");
  if (inline) {
    /*
     * Escaped like every other attribute. The variables carry values a template string resolved
     * from data — a host's `mask-image: url("…")` reads its target from a prop — and a
     * `"` in that data would otherwise end the attribute and hand the rest of the value to the
     * parser as attributes. The HTML parser decodes `&quot;` before the CSS parser sees the
     * declaration, so `url(&quot;…&quot;)` renders exactly as `url("…")`, and `rewriteHtmlBase`
     * already reads the entity-wrapped form back when it re-roots a `url()`.
     */
    out += ` style="${escapeHtml(inline)}"`;
  }
  out += rest;

  if (def.$static) {
    out += ` data-jx-static`;
  } else if (def.$prerendered) {
    out += ` data-jx-prerendered`;
  }

  return out;
}

/**
 * The element's text when one of its content properties sets it (spec.md §8.1): `innerText`
 * anywhere, `value` on a `<textarea>` or `<output>`, `text` on an `<option>`. Each of those setters
 * replaces the element's children with text, so built HTML writes it as escaped text; `innerText`
 * also turns each line break into a `<br>`, as its setter does. The first one in the definition's
 * key order wins: a definition with two has contradicted itself. An expanded component instance has
 * none, because its `innerHTML` is its finished content (`isExpandedInstance`).
 *
 * @param {JxElement | JxMutableNode} source
 * @param {string} tag - The element's resolved tag
 * @param {JxScope | null} scope
 * @returns {string | undefined} Escaped HTML, or undefined when the definition sets none
 * @docs framework/concepts/elements
 */
export function contentPropertyText(
  source: JxElement | JxMutableNode,
  tag: string,
  scope: JxScope | null,
): string | undefined {
  if (isExpandedInstance(source)) {
    return undefined;
  }
  // The four keys `isContentProperty` can say yes to: most elements name none of them.
  if (!(
    "innerText" in source ||
    "value" in source ||
    "defaultValue" in source ||
    "text" in source
  )) {
    return undefined;
  }
  for (const [key, raw] of Object.entries(source)) {
    if (raw === undefined || !isContentProperty(tag, key)) {
      continue;
    }
    /* SAFETY: a content property is a DOM property like any other, written as a literal, a `$ref`
       or a template (spec.md §8.1). */
    const value = writtenText(
      raw as JxDocumentValue,
      resolvePropertyValue(raw as JxDocumentValue, scope),
    );
    const text = value === null || value === undefined ? "" : escapeHtml(String(value));
    return key === "innerText" ? text.replaceAll(/\r\n|\r|\n/gu, "<br>") : text;
  }
  return undefined;
}

/**
 * Tags rendered with `white-space: pre` by every UA, where inter-element whitespace is content
 * rather than formatting. Emitters indent nested children for readability; inside these tags — and
 * anywhere below them, since `white-space` inherits — that indentation would render as literal
 * blank lines and leading spaces, so children must be concatenated with no separator.
 */
export const PREFORMATTED_TAGS = new Set(["pre", "textarea", "listing", "plaintext", "xmp"]);

/**
 * A {@link CompileContext} as a static emitter hands it to a node, before that node's own scope is
 * known: the scope in effect may still be none.
 */
export type InnerCompileContext = Omit<CompileContext, "scope"> & { scope: JxScope | null };

/**
 * A node's text as the HTML between its tags. `script` and `style` are raw text elements: HTML
 * reads no character reference inside them, so escaping would change the code (`a && b` would reach
 * the engine as `a &amp;&amp; b`). Their only hazard is a sequence that ends the element early,
 * which a backslash defuses without changing what a string, a regular expression or JSON means.
 *
 * @param {string} tag
 * @param {string} text
 * @returns {string}
 */
export function escapeTextContent(tag: string, text: string): string {
  if (tag === "script") {
    const closed = text.replaceAll(/<\/(?=script)/giu, String.raw`<\/`);
    // `<!--` before `<script` makes the parser read past the element's own end tag.
    return /<script/iu.test(closed) ? closed.replaceAll("<!--", String.raw`<\!--`) : closed;
  }
  if (tag === "style") {
    return text.replaceAll(/<\/(?=style)/giu, String.raw`<\/`);
  }
  return escapeHtml(text);
}

/**
 * Build the inner HTML (textContent, innerHTML, a content property or children) for a node.
 *
 * @param {JxElement} def
 * @param {JxElement | null} raw
 * @param {InnerCompileContext} context
 * @param {(
 *   def: JxElement | string,
 *   raw: JxElement | string,
 *   context: InnerCompileContext,
 * ) => string} childCompiler
 * @returns {string}
 */
export function buildInner(
  def: JxElement,
  raw: JxElement | null,
  context: InnerCompileContext,
  childCompiler: (
    def: JxElement | string,
    raw: JxElement | string,
    context: InnerCompileContext,
  ) => string,
) {
  const source = raw ?? def;

  if (source.textContent !== undefined) {
    const value = scriptCode(source) ?? resolveStaticValue(source.textContent, context.scope);
    const tag = resolveStaticTagName(source.tagName, context.scope);
    return value == null ? "" : escapeTextContent(tag, String(value));
  }
  if (source.innerHTML) {
    const value = resolveStaticValue(source.innerHTML, context.scope);
    return value == null ? "" : String(value);
  }
  const content = contentPropertyText(
    source,
    resolveStaticTagName(source.tagName, context.scope),
    context.scope,
  );
  if (content !== undefined) {
    return content;
  }
  if (Array.isArray(source.children)) {
    const rawChildren = raw?.children;
    return joinChildren(
      source.children.map((c, i) => {
        const childRaw = (Array.isArray(rawChildren) ? rawChildren[i] : undefined) ?? c;
        return childCompiler(c, childRaw, context);
      }),
      { preformatted: context.preformatted },
    );
  }
  return "";
}

// ─── CSS extraction ───────────────────────────────────────────────────────────

/**
 * The inline pre-paint script injected into <head> when a project declares a pure color-scheme
 * media query: restores the visitor's persisted forced scheme before first paint (no FOUC).
 *
 * @returns {string}
 * @docs framework/concepts/color-schemes
 */
export function colorSchemePrePaintScript(): string {
  const key = JSON.stringify(COLOR_SCHEME_STORAGE_KEY);
  const attr = JSON.stringify(COLOR_SCHEME_ATTR);
  return `(function(){try{var s=localStorage.getItem(${key});if(s==="light"||s==="dark"){document.documentElement.setAttribute(${attr},s)}}catch(e){}})()`;
}

/**
 * Which tree a style object's rules are written into: the builder's `host` and `shadowTree`
 * (spec.md §16.6), passed through by every emitter that writes a component's sheet.
 */
export type StyleTreeOptions = Pick<CssBuildOptions, "host" | "shadowTree">;

// ─── Style variables (spec.md §9.1) ───────────────────────────────────────────

/** One custom property an element sets inline: its name, and the value it is set from. */
export interface InlineStyleSource {
  name: string;
  value: string | JxRef;
}

/**
 * The custom property a reactive value is read through. The name depends only on the element's
 * style handle (a component host's is its tag name) and the value's source, so the component sheet,
 * the prerender, the element module and the page module agree on it without sharing any state, and
 * neither call order nor `$media` can shift it.
 *
 * @param {string} key - The element's handle, or the host's tag name
 * @param {string | JxRef} value - A `${…}` template, or a `$ref`
 * @returns {string}
 * @docs framework/concepts/styling
 */
export function styleVariable(key: string, value: string | JxRef): string {
  return `--jx-s${hashCss(`${key}\u0000${isString(value) ? value : value.$ref}`)}`;
}

/** Whether a style object holds a reactive value at any depth. Most hold none. */
function holdsReactiveValue(value: JxStyle | JxStyle[keyof JxStyle] | null): boolean {
  return (
    isTemplateString(value) ||
    isRef(value) ||
    (isNonNullObject(value) && Object.values(value).some((member) => holdsReactiveValue(member)))
  );
}

/**
 * The builder's answer for a reactive value, the static form of the runtime's indirection (spec.md
 * §9.6): the rule reads a custom property, and `sink` lists what the element must set. A custom
 * property in a rule targeting the element itself is set under the author's own name and adds no
 * declaration, except on a component's `host`, where an inline value would outrank the rule an
 * instance writes. A declaration-body at-rule has no element to set anything on, so `onDrop` is
 * told.
 */
function styleVariableResolver(
  key: string,
  sink: InlineStyleSource[],
  onDrop: (property: string, value: string | JxRef, path: readonly string[]) => void,
  host: boolean,
): NonNullable<CssBuildOptions["resolveValue"]> {
  return (property, value, target, site) => {
    if (target === "unscoped") {
      onDrop(property, value, site.path);
      return null;
    }
    // A component's host keeps the indirection: an instance's rule has to be able to outrank it.
    const own = !host && target === "self" && property.startsWith("--");
    const name = own ? property : styleVariable(key, value);
    // A name is set once. The last value written under it wins, as the runtime's later effect does.
    const at = sink.findIndex((source) => source.name === name);
    sink.splice(at === -1 ? sink.length : at, 1, { name, value });
    if (own) {
      return null;
    }
    // A host's custom property with no value still inherits, as it does where nothing declares it.
    const fallback = host && target === "self" && property.startsWith("--") ? ", inherit" : "";
    return `var(${name}${fallback})`;
  };
}

/**
 * What an element sets for its `style` object: every custom property its rules read, and every
 * reactive custom property of its own. These are the only way an emitter learns what to write.
 *
 * @param {JxStyle | null | undefined} style
 * @param {string | null | undefined} key - The element's handle, or the host's tag name
 * @param {Pick<CssBuildOptions, "host">} [tree] - Set for a component's host, whose keys the sheet
 *   resolves against the host (spec.md §16.6)
 * @returns {InlineStyleSource[]}
 */
export function inlineStyleSources(
  style: JxStyle | null | undefined,
  key: string | null | undefined,
  tree: Pick<CssBuildOptions, "host"> = {},
): InlineStyleSource[] {
  const sink: InlineStyleSource[] = [];
  if (style && key && holdsReactiveValue(style)) {
    buildStyleRules(style, {
      ...tree,
      resolveValue: styleVariableResolver(key, sink, () => null, tree.host !== undefined),
      scope: key,
    });
  }
  return sink;
}

/**
 * {@link inlineStyleSources} with each value resolved against a build-time scope. A value the scope
 * cannot resolve is left out, so the declaration reads an unset property.
 *
 * @param {JxStyle | null | undefined} style
 * @param {string | null | undefined} key
 * @param {JxScope | null} scope
 * @param {Pick<CssBuildOptions, "host">} [tree]
 * @param {boolean} [literal] - The style is spliced data: a string is written as it stands and
 *   never evaluated (spec.md §8.4)
 * @returns {[name: string, value: string][]}
 */
export function resolveInlineStyle(
  style: JxStyle | null | undefined,
  key: string | null | undefined,
  scope: JxScope | null,
  tree: Pick<CssBuildOptions, "host"> = {},
  literal = false,
): [name: string, value: string][] {
  return inlineStyleSources(style, key, tree).flatMap(({ name, value }): [string, string][] => {
    let resolved: unknown = isString(value) ? value : null;
    if (!literal) {
      resolved = resolveStaticValue(value, scope);
    }
    return resolved === null || resolved === undefined ? [] : [[name, String(resolved)]];
  });
}

/**
 * Push the rules one style object becomes, scoped to `selector`: each rule's text, and above it the
 * comment a static build writes for a block that carries a `$description` (spec.md §9.2).
 *
 * The single door from the compiler to `buildStyleRules`, which is now the ONE definition of what a
 * Jx style object means as CSS — shared with the DOM runtime and the site-style builder. Three
 * emitters used to answer that question separately, and each dropped a different combination: this
 * one emitted `selector → @media` but only ever ONE selector level inside an at-rule group, so
 * `@media → .card → :hover` was silently lost, while the runtime dropped the opposite order.
 *
 * A template-string or `$ref` value is never resolved into the sheet: the rule reads it through a
 * custom property ({@link styleVariable}) that whatever writes the element sets, so the sheet stays
 * static and a state block or a breakpoint can still override it (spec.md §9.1).
 *
 * @param {string[]} rules
 * @param {JxStyle} style
 * @param {string | null} selector - The scope, or null for a bare declaration-body at-rule
 * @param {Record<string, string>} mediaQueries
 * @param {StyleTreeOptions & { key?: string }} [options] - Which tree the rules are written into,
 *   and what the variables are named for (`key`, the selector unless given)
 */
function pushStyleRules(
  rules: string[],
  style: JxStyle,
  selector: string | null,
  mediaQueries: Record<string, string>,
  options: StyleTreeOptions & { key?: string } = {},
) {
  const { key = selector ?? "", ...tree } = options;
  for (const rule of buildStyleRules(style, {
    ...tree,
    mediaQueries,
    // Only a value no element can carry is recorded: the warning the build prints (spec.md §9.3).
    resolveValue: styleVariableResolver(
      key,
      [],
      (property, value, path) => {
        recordDroppedReactive({
          origin: "element",
          path,
          property,
          selector,
          source: isString(value) ? value : value.$ref,
        });
      },
      tree.host !== undefined,
    ),
    scope: selector,
  })) {
    rules.push(commentedRuleText(rule));
  }
}

/** Where a dropped reactive declaration was authored. */
export type DroppedStyleOrigin = "element" | "project";

/** One reactive style declaration a built page lacks. */
export interface DroppedReactiveStyle {
  origin: DroppedStyleOrigin;
  /** The property as authored. */
  property: string;
  /** The template text, or the `$ref` pointer. */
  source: string;
  selector: string | null;
  /** The authored keys from the style object's root down to the declaring block. */
  path: readonly string[];
}

const dropKey = (entry: DroppedReactiveStyle): string =>
  [entry.origin, entry.property, entry.source, entry.selector ?? "", ...entry.path].join("\u0000");

/** Declarations a static build dropped since the last drain, deduplicated, in insertion order. */
const _droppedReactive = new Map<string, DroppedReactiveStyle>();

/**
 * Record a reactive declaration a static build drops, and answer `null` so it is dropped.
 *
 * One recorder for both emitters the build reaches: `pushStyleRules` for element styles, and
 * `buildSiteStyleCSS` for the project block, which takes it as its resolver.
 */
function recordDroppedReactive(entry: DroppedReactiveStyle): null {
  _droppedReactive.set(dropKey(entry), entry);
  return null;
}

/**
 * Take the reactive declarations dropped since the last call, and clear them. `buildSite` and
 * `runCli` drain it, through {@link createDroppedStyleReport}; draining keeps two builds in one
 * process from inheriting each other's drops and the list from growing without bound.
 *
 * @returns {DroppedReactiveStyle[]}
 */
export function takeDroppedReactiveStyles(): DroppedReactiveStyle[] {
  const entries = [..._droppedReactive.values()];
  _droppedReactive.clear();
  return entries;
}

/**
 * One warning for a dropped declaration: the declaration, its selector, the block path, up to three
 * files and a count of the rest, then the remedy for where it was authored.
 *
 * @param {DroppedReactiveStyle} entry
 * @param {readonly string[]} files
 * @returns {string}
 * @docs framework/concepts/styling
 */
export function droppedReactiveStyleMessage(
  entry: DroppedReactiveStyle,
  files: readonly string[],
): string {
  const where = entry.selector === null ? "" : ` on \`${entry.selector}\``;
  const under =
    entry.path.length === 0 ? "" : ` under ${entry.path.map((key) => `\`${key}\``).join(" › ")}`;
  const shown = files.slice(0, 3).join(", ");
  const rest = files.length > 3 ? ` and ${files.length - 3} more` : "";
  const remedy = {
    element:
      "A declaration-body at-rule (`@font-face`, `@property`, `@counter-style`, `@position-try`) " +
      "belongs to the whole document, so it has no element to carry a value that changes. Give it " +
      "a static value.",
    project:
      "The project's style block becomes the site stylesheet with no state to read, so it takes " +
      "static values only, and `jx validate` refuses this one.",
  }[entry.origin];
  return (
    `The built page lacks the reactive style declaration \`${entry.property}: ${entry.source}\`` +
    `${where}${under} (${shown}${rest}). ${remedy}`
  );
}

/** What a build keeps of the drops it meets: see {@link createDroppedStyleReport}. */
export interface DroppedStyleReport {
  note: (file: string) => void;
  messages: () => string[];
}

/**
 * Collect the drops of a build. `note(file)` drains the recorder and attributes what it found to
 * `file` (a project entry to `project.json`, whatever page noted it); `messages()` formats each
 * declaration once, in first-seen order.
 *
 * @param {string} [projectFile] - What a project entry is attributed to; `project.json` unless the
 *   project is written as `project.jxn`
 * @returns {DroppedStyleReport}
 */
export function createDroppedStyleReport(
  projectFile: string = PROJECT_FILE_NAMES[1],
): DroppedStyleReport {
  const found = new Map<string, { entry: DroppedReactiveStyle; files: Set<string> }>();
  return {
    messages: () =>
      [...found.values()].map(({ entry, files }) => droppedReactiveStyleMessage(entry, [...files])),
    note(file) {
      for (const entry of takeDroppedReactiveStyles()) {
        const key = dropKey(entry);
        let hit = found.get(key);
        if (hit === undefined) {
          hit = { entry, files: new Set() };
          found.set(key, hit);
        }
        hit.files.add(entry.origin === "project" ? projectFile : file);
      }
    },
  };
}

/**
 * The name of the boolean-attribute helper the generated modules call.
 *
 * Prefixed and improbable because it lands in the same scope as the author's own bindings.
 */
export const ATTR_HELPER = "__jxAttrText";

/**
 * The source of that helper, to be emitted into a generated module's preamble.
 *
 * **Why an inlined copy rather than an import.** `booleanAttrValue` is the single decision about
 * which family an attribute belongs to, and `buildAttrs` here calls it directly — but the element
 * and client targets emit standalone ES modules that a built site loads with `lit-html` and
 * `@vue/reactivity` and nothing else. Importing `@jxsuite/runtime` into every compiled component to
 * reach four lines would put the whole renderer on the critical path of pages that never use it.
 *
 * So the rule is inlined, and the enumerated names are SERIALIZED from `enumeratedAttrNames()`
 * rather than retyped. `compile-element.test.ts` asserts the emitted literal still equals that
 * export, which is what keeps this from becoming a fourth, drifting definition — the exact failure
 * the essay above `buildAttrs` exists to prevent, and the one these two targets shipped for months:
 * they stringified booleans, so a component's `open: true` compiled to `open="true"` and a bound
 * `open` that flipped false wrote `open="false"` — an OPEN `<details>` the author had closed.
 *
 * Returns the text to write, or `null` to mean "remove the attribute"; each caller adapts that null
 * to its own idiom (`nothing` in a lit template, `removeAttribute` in the hydration script).
 *
 * @returns {string} One `function` declaration, ready to push into a module's line list.
 */
export function attrHelperSource(): string {
  const names = JSON.stringify(enumeratedAttrNames());
  return (
    `const __jxEnumAttrs = new Set(${names});\n` +
    `function ${ATTR_HELPER}(n, v) {\n` +
    `  if (typeof v !== 'boolean') return v;\n` +
    `  const l = n.toLowerCase();\n` +
    `  if (l.startsWith('aria-') || __jxEnumAttrs.has(l)) return String(v);\n` +
    `  return v ? '' : null;\n` +
    `}`
  );
}

/**
 * The source of `_jxSwitch`, the loader a compiled `$switch` calls for an external case (spec.md
 * §14.1, compiler.md §11). It returns the case's template for the key and, the first time a key
 * with a module is active, starts `import()`ing that module, which defines the case's element.
 * Inlined for the reason {@link attrHelperSource} gives, and only into a module that holds a
 * lowered case, so a module without one is byte-identical to what it was.
 *
 * @returns {string} A `const` and one `function` declaration, ready to push into a module's lines.
 */
export function caseLoaderSource(): string {
  return (
    "const _jxCaseLoads = new Set();\n" +
    "function _jxSwitch(templates, modules, key) {\n" +
    "  const spec = Object.hasOwn(modules, key) ? modules[key] : undefined;\n" +
    "  if (spec !== undefined && !_jxCaseLoads.has(spec)) {\n" +
    "    _jxCaseLoads.add(spec);\n" +
    "    import(spec).catch((e) => {\n" +
    "      _jxCaseLoads.delete(spec);\n" +
    '      console.error("Jx $switch: failed to load external case", spec, e);\n' +
    "    });\n" +
    "  }\n" +
    "  return templates[key];\n" +
    "}"
  );
}

/** The cookie-reading helper the generated modules call; prefixed like {@link ATTR_HELPER}. */
export const COOKIE_READ_HELPER = "__jxCookieRead";

/** The cookie-serializing helper the generated modules call. */
export const COOKIE_WRITE_HELPER = "__jxCookieText";

/**
 * The source of the two cookie helpers, to be emitted into a module that binds a `Cookie` entry
 * (spec.md §11.2a).
 *
 * Inlined for the reason {@link attrHelperSource} gives: a built module loads without
 * `@jxsuite/runtime`. The rule is `readCookieValue` and `serializeCookie` from the runtime, with
 * the two prefixes serialized from the runtime's exports. `cookie-helper.test.ts` compares the
 * copy's output with the runtime's over every prefix, attribute and value combination, so a changed
 * branch goes red as well as a changed prefix.
 *
 * @returns {string} Two `function` declarations.
 */
export function cookieHelperSource(): string {
  const host = JSON.stringify(COOKIE_HOST_PREFIX);
  const secure = JSON.stringify(COOKIE_SECURE_PREFIX);
  return (
    `function ${COOKIE_READ_HELPER}(h, n) {\n` +
    `  for (const p of h.split(";")) {\n` +
    `    const i = p.indexOf("=");\n` +
    `    if (i === -1 || p.slice(0, i).trim() !== n) continue;\n` +
    `    const r = p.slice(i + 1);\n` +
    `    try { return JSON.parse(decodeURIComponent(r)); } catch { return r; }\n` +
    `  }\n` +
    `  return null;\n` +
    `}\n` +
    `function ${COOKIE_WRITE_HELPER}(n, v, o) {\n` +
    `  const host = n.startsWith(${host});\n` +
    `  const parts = [n + "=" + encodeURIComponent(JSON.stringify(v))];\n` +
    `  if (o.maxAge !== undefined) parts.push("Max-Age=" + o.maxAge);\n` +
    `  const path = host ? "/" : o.path;\n` +
    `  if (path) parts.push("Path=" + path);\n` +
    `  if (o.domain && !host) parts.push("Domain=" + o.domain);\n` +
    `  if (o.secure === true || host || n.startsWith(${secure}) || o.sameSite?.toLowerCase() === "none") parts.push("Secure");\n` +
    `  if (o.sameSite) parts.push("SameSite=" + o.sameSite);\n` +
    `  return parts.join("; ");\n` +
    `}`
  );
}

/**
 * Emit the binding for one `Cookie` state entry: read the cookie into state on creation, then
 * persist through an effect whose first run writes it, so a declared `default` reaches the server
 * from the first load (spec.md §11.2a). The block is self-contained, so two entries in one module
 * do not redeclare its constants. A browser that refuses cookies throws from `document.cookie`, and
 * the entry then holds its `default`. The name and key appear only as JSON string literals or
 * through `memberAccessor`, never in a comment.
 *
 * @param {string} key - State key
 * @param {JxPrototypeDef} def - The Cookie definition
 * @param {string} [statePrefix] - The expression the generated module reads state through
 * @returns {string}
 */
export function emitCookieBinding(key: string, def: JxPrototypeDef, statePrefix = "state") {
  const accessor = memberAccessor(statePrefix, key);
  const fallback = JSON.stringify(def.default ?? null);
  const options: Record<string, JsonValue> = {};
  for (const field of ["domain", "maxAge", "path", "sameSite", "secure"] as const) {
    const declared = def[field];
    if (declared !== undefined) {
      options[field] = declared;
    }
  }
  return [
    "// Cookie entry",
    "{",
    `  const _n = ${JSON.stringify(def.name ?? key)};`,
    `  const _o = ${JSON.stringify(options)};`,
    `  try { ${accessor} = ${COOKIE_READ_HELPER}(document.cookie, _n) ?? ${fallback}; }`,
    `  catch { ${accessor} = ${fallback}; }`,
    "  effect(() => {",
    `    const _t = ${COOKIE_WRITE_HELPER}(_n, ${accessor}, _o);`,
    "    try { document.cookie = _t; } catch {}",
    "  });",
    "}",
  ].join("\n");
}

/** What the mapped arrays of a document need from the module compiled for it. */
export interface MappedArrayFeatures {
  /** Some list declares a `$ref` `filter` or `sort`, so the module carries `__jxListItems`. */
  arranged: boolean;
  /** Some list declares a `key`, so the module carries the keyed-list directive. */
  keyed: boolean;
  /** There is a list at all, so the module carries the row guard. */
  mapped: boolean;
}

/**
 * Which list helpers a document's module needs, from one walk made before anything is emitted: its
 * `children` in either shape, every repeater's `map`, and every `$switch` case. Decided here and
 * not while emitting, because a list is reached through emitters that carry no module-level state.
 *
 * @param {JxElement | JxMutableNode} doc
 * @returns {MappedArrayFeatures}
 */
export function mappedArrayFeatures(doc: JxElement | JxMutableNode): MappedArrayFeatures {
  const features: MappedArrayFeatures = { arranged: false, keyed: false, mapped: false };
  const visit = (children: SlotChildren): void => {
    for (const child of slotChildList(children)) {
      if (isMappedArray(child)) {
        features.mapped = true;
        features.arranged ||= isRef(child.filter) || isRef(child.sort);
        features.keyed ||= isRef(child.key);
        visit(child.map ? [child.map] : []);
        continue;
      }
      if (!isNodeObject(child)) {
        continue;
      }
      visit(Object.values(child.cases ?? {}).filter((c) => isNodeObject(c) && !isRefObject(c)));
      visit(child.children);
    }
  };
  visit([doc]);
  return features;
}

/**
 * Whether everything a mapped array reads is settled at build time: none of `items`, `filter` and
 * `sort` names runtime-only state ({@link isRuntimeOnlyRef}), and the same holds of every mapped
 * array in its `map` template, through `children` and `$switch` cases. A list nested in the
 * template is asked too, because a row left unexpanded inside an expanded one would lose the `$map`
 * it reads.
 *
 * @param {JxMappedArray} arrayDef
 * @param {JxScope} scope - The build-time scope the repeater sits in
 * @returns {boolean}
 */
export function listSettled(arrayDef: JxMappedArray, scope: JxScope): boolean {
  for (const source of [arrayDef.items, arrayDef.filter, arrayDef.sort]) {
    if (isRef(source) && isRuntimeOnlyRef(source.$ref, scope)) {
      return false;
    }
  }
  const settled = (children: SlotChildren): boolean => {
    for (const child of slotChildList(children)) {
      if (isMappedArray(child)) {
        if (!listSettled(child, scope)) {
          return false;
        }
        continue;
      }
      if (!isNodeObject(child)) {
        continue;
      }
      const cases = Object.values(child.cases ?? {}).filter(
        (c) => isNodeObject(c) && !isRefObject(c),
      );
      if (!settled(cases) || !settled(child.children)) {
        return false;
      }
    }
    return true;
  };
  return settled(arrayDef.map ? [arrayDef.map] : []);
}

/**
 * Refuse a repeater whose `items` is a template string. `items` is a `$ref` or a literal array
 * (spec.md §10.1); a `${…}` template there is a string in every tier, which is no rows and no
 * diagnostic, so the build says so instead of shipping an empty list.
 *
 * @param {{ items?: JxDocumentValue }} arrayDef - A repeater as the document holds it
 */
export function refuseTemplateItems(arrayDef: { items?: JxDocumentValue | undefined }): void {
  const { items } = arrayDef;
  if (isTemplateString(items)) {
    throw new Error(
      `A repeater's items must be a $ref or a literal array, not the template string ` +
        `${JSON.stringify(items)}. A template is not read as a list: bind items to a state entry ` +
        "by $ref, and compute the list in that entry.",
    );
  }
}

/**
 * The member names a `key` pointer walks from each item (spec.md §10.4): none for `$map/item`, the
 * unescaped reference tokens for `$map/item/<path>`, in either spelling, and `null` for a pointer
 * that names no item, which the emitted key rule reports and answers with the index. Split here so
 * the emitted helper walks plain names and carries no pointer grammar.
 *
 * @param {string} pointer - The `key` pointer as written
 * @returns {string[] | null}
 */
export function keyPath(pointer: string): string[] | null {
  const ref = canonicalMapRef(pointer);
  if (ref === "$map/item") {
    return [];
  }
  return ref.startsWith("$map/item/") ? refSegments(ref.slice("$map/item/".length)) : null;
}

/** The name of the list-shaping helper a module with a filtered or sorted list calls. */
export const LIST_ITEMS_HELPER = "__jxListItems";

/** The name of the row-key helper the keyed-list directive calls. */
export const LIST_KEYS_HELPER = "__jxRowKeys";

/** The name of the helper that holds a keyed list's literal `items` array across renders. */
export const LIST_LITERAL_HELPER = "__jxLiteral";

/** The name of the keyed-list directive a module with a keyed list calls in its template. */
export const KEYED_LIST_HELPER = "__jxKeyed";

/**
 * The source of the two list rules, to be emitted into a generated module's preamble:
 * `__jxListItems`, the port of `mappedListItems` (spec.md §10.3), and `__jxRowKeys`, the port of
 * `mappedRowKeys` over a key path split at compile time (spec.md §10.4, {@link keyPath}).
 *
 * Inlined copies for the reason `attrHelperSource` gives: a compiled module loads `lit-html` and
 * `@vue/reactivity` and nothing else. `list-helpers.test.ts` evaluates this text and holds each
 * function to the runtime export it ports, messages included.
 *
 * @returns {string} Two `function` declarations
 * @docs framework/concepts/lists
 */
export function listHelperSource(): string {
  return (
    `function ${LIST_ITEMS_HELPER}(items, filter, sort) {\n` +
    `  if (!Array.isArray(items)) return [];\n` +
    `  let list = items;\n` +
    `  if (typeof filter === 'function') list = list.filter(filter);\n` +
    `  if (typeof sort === 'function') list = [...list].sort(sort);\n` +
    `  return list;\n` +
    `}\n` +
    `function ${LIST_KEYS_HELPER}(list, path, pointer, warn) {\n` +
    `  const keys = list.map((item, index) => {\n` +
    `    if (pointer === null) return index;\n` +
    `    if (path === null) {\n` +
    '      warn(`key "${pointer}" is not a $map/item pointer — rows fall back to their index`);\n' +
    `      return index;\n` +
    `    }\n` +
    `    if (path.length === 0) return item;\n` +
    `    let key = item;\n` +
    `    for (const name of path) key = key?.[name];\n` +
    `    if (key === undefined || key === null) {\n` +
    '      warn(`key "${pointer}" is empty for some items — those rows fall back to their index`);\n' +
    `      return index;\n` +
    `    }\n` +
    `    return key;\n` +
    `  });\n` +
    `  const seen = new Set();\n` +
    `  for (let i = 0; i < keys.length; i++) {\n` +
    `    if (seen.has(keys[i])) {\n` +
    "      warn(`duplicate key ${String(keys[i])} — every occurrence after the first is rebuilt on each change`);\n" +
    `      keys[i] = { duplicate: i };\n` +
    `    } else {\n` +
    `      seen.add(keys[i]);\n` +
    `    }\n` +
    `  }\n` +
    `  return keys;\n` +
    `}`
  );
}

/** The lit imports a module with a keyed list adds: the directive base class, and `repeat`. */
export const KEYED_LIST_IMPORTS: readonly string[] = [
  `import { AsyncDirective, directive } from 'lit-html/async-directive.js';`,
  `import { repeat } from 'lit-html/directives/repeat.js';`,
];

/**
 * The source of the keyed-list directive (spec.md §10.4), to be emitted after `listHelperSource()`
 * in a module that imports {@link KEYED_LIST_IMPORTS} and `effect`, `stop` and `shallowRef`.
 *
 * `__jxKeyed(items, filter, sort, path, pointer, row)` sits in a lit template where a list goes and
 * renders lit's `repeat()` over a snapshot it owns. The snapshot is computed in an effect of the
 * directive's own, which is what gives a compiled keyed list the interpreter's two properties:
 *
 * - **Coalescing.** A reactive array mutated in place (`reverse()`, `sort()`, an index write)
 *   triggers once per element it touches. The host's render is synchronous, so a `repeat()` fed the
 *   live array would reconcile against an array that is half of each state and tear down the row
 *   whose key exists to keep it. The directive's effect runs on one microtask per burst, as
 *   `renderMappedArrayInto`'s does, and only then hands the host a new snapshot.
 * - **A plain copy.** The snapshot is `Array.from` of the arranged list, taken inside that effect,
 *   so the host render never iterates the reactive source and is not re-run per index.
 *
 * Row templates stay in the host's render: `row(item, index)` is called by `repeat()` there, so a
 * row's own bindings update synchronously with the rest of the template.
 *
 * The first run is synchronous, inside the host's first render. A reconnected directive's first run
 * is queued, because lit reconnects inside a commit, where a write to the snapshot could not
 * re-trigger the host effect that is running it.
 *
 * @returns {string} One class declaration and the directive made from it
 * @docs framework/concepts/lists
 */
export function keyedListDirectiveSource(): string {
  return [
    "class __JxKeyedList extends AsyncDirective {",
    "  #args = null;",
    "  #runner = null;",
    "  #queued = false;",
    "  #warned = false;",
    "  #snap = shallowRef({ list: [], keys: [] });",
    "  #warn = (message) => {",
    "    if (this.#warned) return;",
    "    this.#warned = true;",
    "    console.warn(`Jx $map: ${message}`);",
    "  };",
    "  #compute = () => {",
    "    const [items, filter, sort, path, pointer] = this.#args;",
    `    const list = Array.from(${LIST_ITEMS_HELPER}(items, filter, sort));`,
    `    this.#snap.value = { list, keys: ${LIST_KEYS_HELPER}(list, path, pointer, this.#warn) };`,
    "  };",
    "  #schedule = () => {",
    "    if (this.#queued) return;",
    "    this.#queued = true;",
    "    queueMicrotask(() => {",
    "      this.#queued = false;",
    "      if (this.#runner) this.#runner();",
    "    });",
    "  };",
    "  #start(lazy) {",
    "    this.#runner = effect(this.#compute, { lazy, scheduler: this.#schedule });",
    "    if (lazy) this.#schedule();",
    "  }",
    "  render() {}",
    "  update(_part, args) {",
    "    const previous = this.#args;",
    "    this.#args = args;",
    "    if (!this.#runner) {",
    "      if (this.isConnected) this.#start(false);",
    "    } else if (previous[0] !== args[0] || previous[1] !== args[1] || previous[2] !== args[2]) {",
    "      this.#schedule();",
    "    }",
    "    const snap = this.#snap.value;",
    "    return repeat(snap.list, (_item, index) => snap.keys[index], args[5]);",
    "  }",
    "  disconnected() {",
    "    if (this.#runner) stop(this.#runner);",
    "    this.#runner = null;",
    "  }",
    "  reconnected() {",
    "    if (!this.#runner && this.#args) this.#start(true);",
    "  }",
    "}",
    `const ${KEYED_LIST_HELPER} = directive(__JxKeyedList);`,
    /* A literal `items` array, by its JSON text, parsed once. Written inline it would be a new
       array on every render, which the directive reads as a new list: it would reshape, hand the
       host a new snapshot, and the host's re-render would hand it another new array, forever. */
    "const __jxLiterals = new Map();",
    `function ${LIST_LITERAL_HELPER}(text) {`,
    "  if (!__jxLiterals.has(text)) __jxLiterals.set(text, JSON.parse(text));",
    "  return __jxLiterals.get(text);",
    "}",
  ].join("\n");
}

/** The name of the prop-supply helper an element module with a property bridge calls. */
export const PROP_SUPPLY_HELPER = "__jxSupplies";

/** The name of the helper that finds the platform's own setter for a bridged key. */
export const NATIVE_SETTER_HELPER = "__jxNativeSetter";

/**
 * The property bridge's two rules as source for a generated element module (compiler.md §4.4),
 * inlined for the reason {@link attrHelperSource} gives.
 *
 * `__jxSupplies` restates `instanceSupplies` from `@jxsuite/runtime` line for line, the rule
 * spec.md §13.2 states: an instance carries a prop when it has an own property of that name, an
 * attribute of that name, or the kebab attribute a camelCase reflection writes. The rule is logic
 * rather than data, so its guard is behavioural: `compile-element-render.test.ts` runs this source
 * and the runtime's export over one input matrix.
 *
 * `__jxNativeSetter` is the walk the interpreter's accessor makes for a key the platform already
 * owns (spec.md §16.2): the first descriptor of that name on the prototype chain, whose setter the
 * forwarding accessor calls before it writes state, so `title` and `hidden` still reflect.
 *
 * @returns {string} Two `function` declarations, ready to push into a module's line list.
 */
export function propSupplyHelperSource(): string {
  return [
    `function ${PROP_SUPPLY_HELPER}(el, k) {`,
    "  if (Object.hasOwn(el, k)) return true;",
    "  if (el.hasAttribute(k)) return true;",
    "  const kebab = k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());",
    "  return kebab !== k && el.hasAttribute(kebab);",
    "}",
    `function ${NATIVE_SETTER_HELPER}(el, k) {`,
    "  for (let p = Object.getPrototypeOf(el); p; p = Object.getPrototypeOf(p)) {",
    "    const d = Object.getOwnPropertyDescriptor(p, k);",
    "    if (d) return d.set;",
    "  }",
    "  return undefined;",
    "}",
  ].join("\n");
}

/** The name of the observed-attribute helper an element module that observes any calls. */
export const OBSERVED_ATTR_HELPER = "__jxAbsorbAttr";

/**
 * The observed-attribute rule (spec.md §16.5) as source for a generated element module:
 * `absorbAttribute` from `@jxsuite/runtime`, restated line for line and inlined for the reason
 * {@link attrHelperSource} gives. The key is the attribute's name camel-cased; a computed entry
 * (present in the defaults with `undefined`) is never written; a boolean is presence, with the text
 * `false` counting as absent; a removal restores the declared default, or falls back by the type of
 * the value held; a number parses and anything else is the string.
 *
 * The rule is logic, so its guard is behavioural: `observed-attr-agreement.test.ts` runs this
 * source and the runtime's export over one matrix of held type, attribute value and default. The
 * defaults a module passes are not re-derived either: they are `declaredDefaults`' output for the
 * observed keys, serialized ({@link observedDefaultsSource}).
 *
 * @returns {string} One `function` declaration, ready to push into a module's line list.
 */
export function observedAttrHelperSource(): string {
  return [
    `function ${OBSERVED_ATTR_HELPER}(state, name, value, defaults) {`,
    "  const key = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());",
    "  if (defaults && defaults.has(key) && defaults.get(key) === undefined) return;",
    "  const current = state[key];",
    "  if (typeof current === 'boolean') {",
    "    state[key] = value !== null && value !== 'false';",
    "    return;",
    "  }",
    "  if (value === null) {",
    "    const declared = defaults ? defaults.get(key) : undefined;",
    "    state[key] = declared === undefined ? (typeof current === 'number' ? 0 : '') : declared;",
    "    return;",
    "  }",
    "  state[key] = typeof current === 'number' ? Number(value) : value;",
    "}",
  ].join("\n");
}

/** The state key an observed attribute writes: its name, camel-cased (spec.md §16.5). */
function observedStateKey(name: string): string {
  return attributeStateKey(name);
}

/**
 * The names a definition observes: its `observedAttributes`, when that is an array, less anything
 * in it that is not a string.
 *
 * @param {JxElement | JxDocument} def
 * @returns {string[]}
 */
export function observedAttributeNames(def: JxElement | JxDocument): string[] {
  const { observedAttributes: observed } = def;
  return Array.isArray(observed) ? observed.filter((name) => isString(name)) : [];
}

/**
 * The declared defaults of a definition's observed keys as the source of a `new Map([...])`
 * expression: the runtime's `declaredDefaults(def)`, kept to the observed keys and serialized. A
 * `Map`, because an object literal would give a `__proto__` key meaning. A computed entry is
 * written as `undefined`, which JSON cannot spell and which is how the rule knows never to write
 * it. The module evaluates the expression per use, so an object default is a fresh copy for each
 * removal rather than one object every instance then mutates.
 *
 * @param {JxElement | JxDocument} def
 * @returns {string}
 */
export function observedDefaultsSource(def: JxElement | JxDocument): string {
  const defaults = declaredDefaults(def);
  const keys = new Set(observedAttributeNames(def).map((name) => observedStateKey(name)));
  const pairs = [...defaults].flatMap(([key, value]) =>
    keys.has(key)
      ? [`[${JSON.stringify(key)}, ${value === undefined ? "undefined" : JSON.stringify(value)}]`]
      : [],
  );
  return `new Map([${pairs.join(", ")}])`;
}

/** The name of the call helper a module holding a `timing: "server"` entry declares once. */
export const SERVER_CALL_HELPER = "__jxServerCall";

/**
 * The request a compiled server-function call makes, as source for a generated module's preamble
 * (compiler.md §6.1), declared once per module and called by every `emitServerCall` block in it.
 *
 * The response rule lives here, in one place: the body is read as text and parsed when it is not
 * empty, so a function that returns nothing answers `null`; a non-2xx answer rejects with the
 * parsed body's `error`, else the body text, else the status text. A body that is not JSON only
 * matters on success, where it is a defect worth surfacing, and a failure still reports its text.
 *
 * @returns {string} One `async function` declaration.
 */
export function serverCallHelperSource(): string {
  return [
    `async function ${SERVER_CALL_HELPER}(url, args) {`,
    "  const r = await fetch(url, {",
    "    method: 'POST',",
    "    headers: { 'Content-Type': 'application/json' },",
    "    body: JSON.stringify(args),",
    "  });",
    "  const text = await r.text();",
    "  let body = null;",
    "  if (text !== '') {",
    "    try { body = JSON.parse(text); } catch (e) { if (r.ok) throw e; }",
    "  }",
    "  if (!r.ok) throw new Error((body && body.error) || text || r.statusText);",
    "  return body;",
    "}",
  ].join("\n");
}

// ─── External classes (compiler.md §3) ────────────────────────────────────────

/**
 * The keys the prototype system owns on a state entry, stripped before the rest is handed to an
 * external class as its config (spec.md §12.3). One list for the build-time resolver and both
 * compile targets, so a class is constructed with the same config at either timing.
 */
export const EXTERNAL_CONFIG_RESERVED: ReadonlySet<string> = new Set([
  "$prototype",
  "$src",
  "$export",
  "timing",
  "default",
  "description",
]);

/** An external class's config as its state entry wrote it: any keys, document values. */
export type ExternalClassEntryConfig = Record<string, JxDocumentValue>;

/**
 * The config an external class is constructed with: the entry's own keys minus the reserved ones,
 * values as written.
 *
 * @param {JxPrototypeDef} def
 * @returns {ExternalClassEntryConfig}
 */
export function externalClassConfig(def: JxPrototypeDef) {
  const config: ExternalClassEntryConfig = {};
  for (const [key, value] of Object.entries(def)) {
    if (!EXTERNAL_CONFIG_RESERVED.has(key) && value !== undefined) {
      config[key] = value;
    }
  }
  return config;
}

const BUILT_IN_PROTOTYPE_NAMES: ReadonlySet<string> = new Set(BUILT_IN_PROTOTYPES);

/**
 * Whether a state entry names an external class: a `$prototype` that is not one of the built-ins
 * (spec.md §12), which always mean the built-in.
 */
export function isExternalClassDef(def: unknown): def is JxPrototypeDef {
  return isPrototypeDef(def) && !BUILT_IN_PROTOTYPE_NAMES.has(def.$prototype);
}

/**
 * Whether a state entry is an external class the compiled page or element constructs in the
 * browser. Only an explicit `timing: "client"` is: an entry with no `timing` is resolved during the
 * build. This is the one predicate that decides what hydrates.
 */
export function isClientExternalClass(def: unknown): def is JxPrototypeDef {
  return isExternalClassDef(def) && def.timing === "client";
}

/**
 * Refuses a built-in prototype at `timing: "compiler"` reaching a compile target. A site build
 * resolves each one it has a value for (`prototype-resolver.ts`), and fails on the rest, so a
 * target that sees one was compiled outside a site build, where nothing would bake it (spec.md
 * §11.3).
 *
 * @param key - The state key of the entry
 * @param def - The state entry
 * @throws {Error} For a `Request`, or any other built-in, at compiler timing
 */
export function refuseBuiltInCompilerTiming(key: string, def: JxStateDefinition): void {
  if (
    !isPrototypeDef(def) ||
    def.timing !== "compiler" ||
    !BUILT_IN_PROTOTYPE_NAMES.has(def.$prototype)
  ) {
    return;
  }
  throw new Error(
    def.$prototype === "Request"
      ? `state entry "${key}": a timing "compiler" Request resolves only in a site build`
      : `state entry "${key}" ($prototype "${def.$prototype}"): has no build-time value; ` +
          `remove "timing" or use "client"`,
  );
}

/** The name of the helper a module holding a `timing: "client"` external class declares once. */
export const EXTERNAL_CLASS_HELPER = "__jxInstantiate";

/**
 * The external class contract (spec.md §12.3) as source for a generated module's preamble, inlined
 * for the reason {@link attrHelperSource} gives: construct the class with its config, then take
 * `resolve()` when the instance has one, else `value` when it has that, else the instance. It
 * answers with the value and the instance, which the caller keeps for `subscribe`.
 *
 * The order is `instantiateAndResolve`'s (`site/external-class.ts`), the build-time half of the
 * same rule, and `external-class-hydration.test.ts` runs this source and that export over one
 * matrix of class shapes.
 *
 * @returns {string} One `async function` declaration.
 */
export function externalClassHelperSource(): string {
  return [
    `async function ${EXTERNAL_CLASS_HELPER}(C, name, config) {`,
    "  if (typeof C !== 'function') throw new TypeError('Jx: \"' + name + '\" is not a class');",
    "  const i = new C(config);",
    "  const v = typeof i.resolve === 'function' ? await i.resolve() : 'value' in i ? i.value : i;",
    "  return [v, i];",
    "}",
  ].join("\n");
}

/** One `timing: "client"` external class of a document, as a compile target emits it. */
export interface ClientClassEntry {
  /** The state key the class's value is written to. */
  key: string;
  /** The module-level name its class is imported under. */
  binding: string;
  /** The class's name as the entry wrote it, for diagnostics. */
  name: string;
  /** What the class is constructed with ({@link externalClassConfig}). */
  config: ExternalClassEntryConfig;
}

/** A document's client classes, and the import each distinct class module needs. */
export interface ClientClasses {
  entries: ClientClassEntry[];
  imports: string[];
}

/**
 * Collect a document's `timing: "client"` external classes and the imports their modules need, one
 * default import per distinct module URL.
 *
 * `resolveClass` answers the URL a class's module is served at, and only a site build has one: it
 * is what bundles the module (compiler.md §12). Without it a client class cannot be delivered, so
 * the compile fails and names the entry.
 *
 * @param {Record<string, JxStateDefinition>} defs
 * @param {((def: JxPrototypeDef) => string) | undefined} resolveClass
 * @returns {ClientClasses}
 */
export function collectClientClasses(
  defs: Record<string, JxStateDefinition>,
  resolveClass?: (def: JxPrototypeDef) => string,
): ClientClasses {
  const entries: ClientClassEntry[] = [];
  const bindings = new Map<string, string>();
  for (const [key, def] of Object.entries(defs)) {
    if (!isClientExternalClass(def)) {
      continue;
    }
    if (resolveClass === undefined) {
      throw new Error(
        `"${key}": external class "${def.$prototype}" with timing "client" compiles only in a site build`,
      );
    }
    const url = resolveClass(def);
    let binding = bindings.get(url);
    if (binding === undefined) {
      binding = `_JxClass${bindings.size}`;
      bindings.set(url, binding);
    }
    entries.push({ binding, config: externalClassConfig(def), key, name: def.$prototype });
  }
  return {
    entries,
    imports: [...bindings].map(([url, binding]) => `import ${binding} from '${url}';`),
  };
}

/**
 * The expression that constructs and resolves every client class of a document: a `Promise.all`
 * that settles once each entry has its value in state, or has failed.
 *
 * Each entry writes its value to state, records its instance under its state key in `instances` (a
 * `Map`, where a teardown finds what it subscribed to), and follows `subscribe` when the class
 * offers one. A class that fails to construct or resolve is logged and its entry stays `null`, so
 * one failing class does not keep the rest of the page from hydrating.
 *
 * @param {ClientClassEntry[]} entries
 * @param {{ statePrefix: string; instances: string; indent: string }} opts
 * @returns {string}
 */
export function emitExternalClassResolution(
  entries: readonly ClientClassEntry[],
  opts: { statePrefix: string; instances: string; indent: string },
): string {
  const { indent, instances, statePrefix } = opts;
  const lines = ["Promise.all(["];
  for (const { binding, config, key, name } of entries) {
    const target = memberAccessor(statePrefix, key);
    const label = JSON.stringify(key);
    lines.push(
      `${indent}  ${EXTERNAL_CLASS_HELPER}(${binding}, ${JSON.stringify(name)}, ${JSON.stringify(config)}).then(([v, i]) => {`,
      `${indent}    ${target} = v;`,
      `${indent}    ${instances}.set(${label}, i);`,
      `${indent}    if (typeof i.subscribe === 'function') i.subscribe((n) => { ${target} = n; });`,
      `${indent}  }).catch((e) => { console.error(${JSON.stringify(`Jx: external class "${key}" failed`)}, e); }),`,
    );
  }
  lines.push(`${indent}])`);
  return lines.join("\n");
}

/** The helper a form-associated component module binds its `ElementInternals` with. */
export const FORM_ASSOCIATION_HELPER = "__jxAssociateForm";

/**
 * The form-association rule (spec.md §16.11) as source for a generated module: `associateForm` from
 * `@jxsuite/runtime`, inlined for the reason `attrHelperSource` gives. The module calls it once per
 * instance and `start()` on each connection, with an `effect` that stops when the element is
 * removed. `form-association-agreement.test.ts` runs this source and the runtime's function over
 * one scenario table, which is what keeps the two from drifting.
 *
 * @returns {string} One `function` declaration, for a module's preamble.
 */
export function formAssociationHelperSource(): string {
  return [
    `function ${FORM_ASSOCIATION_HELPER}(host, internals, state, keys, root, formValue, watch) {`,
    `  const initial = { checked: state.checked, value: state.value };`,
    `  let ownDisabled = state.disabled;`,
    `  let forced = false;`,
    `  const control = () => root().querySelector('input, textarea, select');`,
    // `internals.labels` is a live list the document then keeps current on every mutation, so it
    // Is read only for a host a label can be naming, as the runtime's binding does.
    `  const mayBeLabelled = () => {`,
    `    if (host.closest('label')) return true;`,
    `    const id = host.id;`,
    `    if (id === '') return false;`,
    `    const tree = host.getRootNode();`,
    `    const scope = tree instanceof DocumentFragment ? tree : host.ownerDocument;`,
    `    return Array.from(scope.querySelectorAll('label[for]'))`,
    `      .some((label) => label.getAttribute('for') === id);`,
    `  };`,
    `  const nameControl = () => {`,
    `    if (!mayBeLabelled()) return;`,
    `    const target = control();`,
    `    const labels = internals.labels;`,
    `    if (target && labels.length > 0 && 'ariaLabelledByElements' in target &&`,
    `        !target.hasAttribute('aria-label') && !target.getAttribute('aria-labelledby')) {`,
    `      target.ariaLabelledByElements = Array.from(labels).filter((l) => l instanceof Element);`,
    `    }`,
    `  };`,
    `  host.addEventListener('click', (event) => {`,
    `    const target = control();`,
    `    if (event.target !== host || !target || target.disabled) return;`,
    `    target.focus();`,
    `    if (target.type === 'checkbox' || target.type === 'radio') target.click();`,
    `  });`,
    `  host.addEventListener('focusin', nameControl);`,
    `  const valueMissingMessage = () => {`,
    `    const probe = host.ownerDocument.createElement('input');`,
    `    probe.required = true;`,
    `    if (keys.checked) probe.type = 'checkbox';`,
    `    return probe.validationMessage || 'Please fill out this field.';`,
    `  };`,
    `  return {`,
    `    disabled(flag) {`,
    `      if (!keys.disabled) return;`,
    `      if (flag) {`,
    `        if (!forced) { ownDisabled = host.hasAttribute('disabled') ? false : state.disabled; forced = true; }`,
    `        state.disabled = true;`,
    `      } else if (forced) {`,
    `        forced = false;`,
    `        state.disabled = ownDisabled;`,
    `      }`,
    `    },`,
    `    reset() {`,
    `      if (keys.value) state.value = initial.value;`,
    `      if (keys.checked) state.checked = initial.checked;`,
    `    },`,
    `    start() {`,
    `      if (formValue) {`,
    `        watch(() => {`,
    `          const value = formValue();`,
    `          if (value === null || value === undefined) internals.setFormValue(null);`,
    `          else if (value instanceof File || value instanceof FormData) internals.setFormValue(value);`,
    `          else internals.setFormValue(String(value));`,
    `        });`,
    `      }`,
    `      if (keys.required) {`,
    `        watch(() => {`,
    `          const empty = keys.checked`,
    `            ? !state.checked`,
    `            : state.value === null || state.value === undefined || state.value === '';`,
    `          if (state.required && empty) {`,
    `            internals.setValidity({ valueMissing: true }, valueMissingMessage(), control() ?? undefined);`,
    `          } else {`,
    `            internals.setValidity({});`,
    `          }`,
    `        });`,
    `      }`,
    `      nameControl();`,
    `    },`,
    `  };`,
    `}`,
  ].join("\n");
}

/** The capture helper a light-DOM component module calls before its first render. */
export const SLOT_CAPTURE_HELPER = "__jxCaptureSlotted";

/** The distribution helper a light-DOM component module calls after its first render. */
export const SLOT_DISTRIBUTE_HELPER = "__jxDistributeSlots";

/**
 * The slot rule (spec.md §8.5) as source for a generated module: `captureSlotted` and
 * `distributeSlots` from `@jxsuite/runtime`, inlined for the reason `attrHelperSource` gives, with
 * the whitespace pattern, the bracket word, the attribute and the record key SERIALIZED from the
 * runtime's exports rather than retyped. The record lives on `globalThis` under the same registered
 * symbol, so a group one module (or the interpreter) records is read by the element that captures
 * next. `slot-distribution-agreement.test.ts` runs this source and the runtime's functions over one
 * fixture table, which is what keeps the two from drifting.
 *
 * @returns {string} Two `function` declarations and their two constants, for a module's preamble.
 */
export function slotHelperSource(): string {
  const ws = `new RegExp(${JSON.stringify(SLOT_WHITESPACE.source)}, ${JSON.stringify(SLOT_WHITESPACE.flags)})`;
  const key = `Symbol.for(${JSON.stringify(SLOT_RECORD_KEY)})`;
  const attr = JSON.stringify(SLOT_ATTR);
  const mark = JSON.stringify(SLOT_MARK);
  return [
    `const __jxSlotWs = ${ws};`,
    `const __jxSlotRec = globalThis[${key}] || (globalThis[${key}] = new WeakMap());`,
    `function ${SLOT_CAPTURE_HELPER}(host) {`,
    `  const id = host.getAttribute(${attr});`,
    `  if (id === null) return Array.from(host.childNodes);`,
    `  host.removeAttribute(${attr});`,
    `  const open = ${mark} + ' ' + id + ' ';`,
    `  const close = '/' + ${mark} + ' ' + id;`,
    `  const openers = [];`,
    `  const w = host.ownerDocument.createTreeWalker(host, 128);`,
    `  for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.startsWith(open)) openers.push(n);`,
    `  const out = [];`,
    `  for (const o of openers) {`,
    `    const name = decodeURIComponent(o.data.slice(open.length));`,
    `    for (let n = o.nextSibling; n; n = n.nextSibling) {`,
    `      if (n.nodeType === 8 && n.data === close) break;`,
    `      __jxSlotRec.set(n, name);`,
    `      out.push(n);`,
    `    }`,
    `  }`,
    `  return out;`,
    `}`,
    `function ${SLOT_DISTRIBUTE_HELPER}(host, captured) {`,
    `  const slots = Array.from(host.querySelectorAll('slot'));`,
    `  if (slots.length === 0) return;`,
    `  const groups = new Map();`,
    `  for (const n of captured) {`,
    `    if (n.nodeType === 3 && __jxSlotWs.test(n.data)) continue;`,
    `    const r = __jxSlotRec.get(n);`,
    `    __jxSlotRec.delete(n);`,
    `    const name = r !== undefined ? r : n.nodeType === 1 ? n.getAttribute('slot') || '' : '';`,
    `    let g = groups.get(name);`,
    `    if (!g) { g = []; groups.set(name, g); }`,
    `    g.push(n);`,
    `  }`,
    `  const taken = new Set();`,
    `  for (const slot of slots) {`,
    `    const name = slot.getAttribute('name') || '';`,
    `    let g = [];`,
    `    if (!taken.has(name)) { taken.add(name); g = groups.get(name) || []; }`,
    `    const content = g.some((n) => n.nodeType === 1 || (n.nodeType === 3 && n.data !== ''));`,
    `    const placed = content ? g : g.concat(Array.from(slot.childNodes));`,
    `    const p = slot.parentElement;`,
    `    if (p && p !== host && p.localName.includes('-')) {`,
    `      const r = __jxSlotRec.get(slot);`,
    `      const f = r !== undefined ? r : slot.getAttribute('slot') || '';`,
    `      for (const n of placed) __jxSlotRec.set(n, f);`,
    `    }`,
    `    slot.replaceWith(...placed);`,
    `  }`,
    `}`,
  ].join("\n");
}

/**
 * An empty comment written where a lit child part would otherwise end at a node distribution moves.
 *
 * Lit ends a child part at the node that followed its marker when the template was cloned. A `$map`
 * or `$switch` written directly before a `<slot>` ends at that slot, and once the slot is replaced
 * the part's next update clears every later sibling of its new parent and throws; a binding among
 * an instance's children ends at a named sibling, which moves to another group, in the same way. A
 * comment ends the part instead: it travels with its group, and it affects neither `:empty` nor a
 * child combinator, so a slot still "leaves no node" in the selector tree §16.6 is about.
 */
export const LIT_PART_GUARD = "<!---->";

/**
 * Whether a light instance's slot groups are bracketed (compiler.md §8.1): its element has to
 * recover the given children, on upgrade for a live one and on a later property write for a
 * finished one that declares a public `state` key.
 */
export function keepsSlotBrackets(def: JxElement, isStatic: boolean): boolean {
  return (
    definitionHasSlot(def.children) &&
    (!isStatic || Object.keys(def.state ?? {}).some((key) => !isPrivateStateKey(key)))
  );
}

/**
 * Whether a definition's tree draws a `<slot>` anywhere a render can reach: `children`, a
 * `$switch`'s `cases`, or a repeater's `map` (a whole-children repeater included).
 *
 * @param {JxMutableNode["children"]} children
 * @returns {boolean}
 */
export function definitionHasSlot(children: SlotChildren): boolean {
  for (const child of slotChildList(children)) {
    if (isMappedArray(child)) {
      if (child.map && definitionHasSlot([child.map])) {
        return true;
      }
      continue;
    }
    if (!isNodeObject(child)) {
      continue;
    }
    if (child.tagName === "slot") {
      return true;
    }
    const cases = Object.values(child.cases ?? {}).filter(
      (c) => isNodeObject(c) && !isRefObject(c),
    );
    if (definitionHasSlot(cases) || definitionHasSlot(child.children)) {
      return true;
    }
  }
  return false;
}

/** A node's `children` as either document shape writes it. */
export type SlotChildren =
  | JxElement["children"]
  | JxMutableNode["children"]
  | readonly StaticChild[]
  | null
  | undefined;

/**
 * `children` as a list: an array as it is, a whole-children repeater as its one member, nothing as
 * nothing.
 *
 * @param {SlotChildren} children
 * @returns {readonly (StaticChild | JxMappedArray)[]}
 */
function slotChildList(children: SlotChildren): readonly (StaticChild | JxMappedArray)[] {
  if (isMappedArray(children)) {
    return [children];
  }
  // Document JSON can hold anything here; what is neither a list nor a repeater holds no child.
  if (!Array.isArray(children)) {
    return [];
  }
  /* SAFETY: every array member of `SlotChildren` is a list of children; `Array.isArray` narrows the
     union to `any[]`, so the cast only restores the element type it already had. */
  return children as readonly StaticChild[];
}

/**
 * Walk the entire document tree and collect all static nested CSS rules.
 *
 * The project block is NOT split here. `buildSiteStyleCSS` (`@jxsuite/site/site-style`) is the one
 * definition of how `project.json#/style` becomes a page's stylesheet — custom properties and
 * `color-scheme` on `:root`, other declarations on `body`, `&`-keyed blocks as states of `:root`,
 * selector keys as their own rules, `@`-blocks resolved and dual-emitted, then the forced-scheme
 * `color-scheme` triplet — and the built page calls it with an identity transposer, so the canvas
 * and the live preview show what the build ships by construction. This function used to carry its
 * own copy of that split, and the two copies disagreed on two shapes the site builder had right: a
 * top-level `&[data-theme="light"]` reached the page as a raw `&` selector, which no engine
 * matches, and a top-level `colorScheme` went to `body`, where `light-dark()` on the root reads the
 * UA default instead (#329, spec.md §9.5).
 *
 * The one thing the build adds is the resolver: a host drops a reactive project declaration in
 * silence because it has nothing to evaluate it against, and a static build drops it for the same
 * reason but SAYS SO, through the same recorder `pushStyleRules` uses for element styles.
 *
 * @param {JxElement | JxMutableNode} doc
 * @param {Record<string, string>} [mediaQueries]
 * @param {JxStyle | null} [projectStyle]
 * @returns {string}
 */
export function compileStyles(
  doc: JxElement | JxMutableNode,
  mediaQueries: Record<string, string> = {},
  projectStyle: JxStyle | null = null,
) {
  const rules: string[] = [];

  /* An absent project block is an empty one: the builder emits nothing for `{}` except the
     `color-scheme` triplet a scheme query in `$media` still calls for, which is exactly what a
     page with a scheme query and no project style has always carried. */
  const projectSheet = buildSiteStyleCSS(
    isNonNullObject(projectStyle) ? projectStyle : {},
    mediaQueries,
    (value) => value,
    (property, value, selector, site) =>
      recordDroppedReactive({
        origin: "project",
        path: site.path,
        property,
        selector,
        source: isString(value) ? value : value.$ref,
      }),
    undefined,
    { comments: true },
  );
  if (projectSheet !== "") {
    rules.push(projectSheet);
  }

  const counter = { n: 0 };
  collectStyles(doc, rules, mediaQueries, "", counter);
  if (rules.length === 0) {
    return "";
  }
  return `<style>\n${escapeStyleText(rules.join("\n"))}\n</style>`;
}

/**
 * Make CSS safe to sit inside a `<style>` element.
 *
 * An HTML parser ends a `<style>` at the first `</style` in the text, wherever it appears — inside
 * a CSS string, inside a comment, anywhere. Since a project's style values are author data
 * (`content: "</style>"` is a legal declaration), inlining them unescaped would let content close
 * the element and the rest of the stylesheet would render as markup. `\/` is a valid CSS escape for
 * `/`, so the declaration keeps its meaning.
 */
export function escapeStyleText(css: string): string {
  return css.replaceAll(/<\/(?=style)/gi, String.raw`<\/`);
}

/**
 * Where a style pass keeps the handle it gave a node. A symbol, because `className` is author data
 * that may be a `$ref` or a template and is never written; an assigned symbol-keyed property is
 * enumerable, so it survives the object spreads the prerender and the element target make, and it
 * stays out of `JSON.stringify` (`data-jx-props`, emitted documents). `structuredClone` would drop
 * it: a pass that deep-clones a node between a style pass and an emitter must carry it over.
 */
const STYLE_HANDLE = Symbol("jx.styleHandle");

/** A node as a style pass leaves it. */
interface Handled {
  [STYLE_HANDLE]?: string;
}

/** A node a style pass walks: an element, or a repeater standing among its children. */
type StyleScopeNode = JxElement | JxMutableNode | JxMappedArray;

/**
 * The generated class a style pass gave `node`, without its dot, or `undefined` for a node no pass
 * has handled. The class selects that element and nothing else (for a repeater's item template, the
 * rows it renders), and its static rules are keyed on it (spec.md §9.2).
 *
 * @param {StyleScopeNode} node
 * @returns {string | undefined}
 * @docs framework/concepts/styling
 */
export function styleHandleOf(node: StyleScopeNode): string | undefined {
  /* SAFETY: `STYLE_HANDLE` is module-private and `handleFor` is its only writer, which always
     stores a string under it; a node no pass has walked answers undefined. */
  return (node as Handled)[STYLE_HANDLE];
}

/**
 * The handle of `def`, minted on first use. Idempotent: a node keeps the first handle any pass
 * gives it, because one object can be walked by two passes that must agree (the element module's
 * stamping pass and the page sheet, in `compile()`'s custom-element route).
 */
function handleFor(def: JxElement | JxMutableNode, counter: { n: number }, prefix: string): string {
  const existing = styleHandleOf(def);
  if (existing !== undefined) {
    return existing;
  }
  const handle = `${prefix}-${counter.n}`;
  counter.n += 1;
  /* SAFETY: the same private slot `styleHandleOf` reads; no declared member of a node is touched. */
  (def as Handled)[STYLE_HANDLE] = handle;
  return handle;
}

/**
 * The members a style pass descends into from `def`: an array `children`, or the repeater itself
 * when `children` is one (the legacy whole-children form).
 *
 * @param {JxElement | JxMutableNode} def
 * @returns {(StyleScopeNode | string)[]}
 */
export function styleChildren(def: JxElement | JxMutableNode): (StyleScopeNode | string)[] {
  const { children } = def;
  if (Array.isArray(children)) {
    return children;
  }
  return isMappedArray(children) ? [children] : [];
}

/**
 * The one traversal every style pass makes, so the sheet and each emitter number the same nodes in
 * the same order. Pre-order: the node, its children in order with a repeater's `map` template at
 * the repeater's position, then its `$switch` cases. A repeater is not itself an element, so only
 * its template is visited, and one with no template is skipped.
 */
function walkStyleScopes(
  def: StyleScopeNode | string,
  visit: (node: JxElement | JxMutableNode) => void,
): void {
  if (!isNonNullObject(def)) {
    return;
  }
  if (isMappedArray(def)) {
    if (def.map) {
      walkStyleScopes(def.map, visit);
    }
    return;
  }
  visit(def);
  for (const child of styleChildren(def)) {
    walkStyleScopes(child, visit);
  }
  // $switch case nodes render in place of the container's content — walk them too
  if (isNonNullObject(def.cases)) {
    for (const c of Object.values<JxElement | JxMutableNode>(def.cases)) {
      walkStyleScopes(c, visit);
    }
  }
}

/**
 * Give every node under `def` that carries a `style` object its handle, without building a rule.
 * The element target stamps its template with this: its sheet is `buildComponentCSS`'s, and
 * building the rules a second time would write a sheet nobody ships.
 *
 * @param {StyleScopeNode | string} def
 * @param {{ n: number }} counter
 * @param {string} prefix - Names the sheet that holds the rules: `jx`, `jxs`, or a component's tag
 */
export function assignStyleHandles(
  def: StyleScopeNode | string,
  counter: { n: number },
  prefix: string,
): void {
  walkStyleScopes(def, (node) => {
    if (node.style) {
      handleFor(node, counter, prefix);
    }
  });
}

/**
 * Give each object under `copy` the style handle its counterpart under `source` holds. A pass that
 * copies a document shape for shape (`erasedDocument`) builds new objects, and a symbol-keyed
 * handle does not survive the copy. A slotted child a style pass gave one before `compile()`, and
 * which the page's target then compiles from `$slotted`, would be emitted without its class while
 * its rule stays in the page's stylesheet.
 *
 * @param {JxDocumentValue | undefined} source - The document as the style pass left it
 * @param {JxDocumentValue | undefined} copy - Its copy, of the same shape
 */
export function carryStyleHandles(
  source: JxDocumentValue | undefined,
  copy: JxDocumentValue | undefined,
): void {
  if (Array.isArray(source)) {
    if (Array.isArray(copy)) {
      for (const [index, item] of source.entries()) {
        carryStyleHandles(item, copy[index]);
      }
    }
    return;
  }
  if (!isNonNullObject(source) || !isNonNullObject(copy)) {
    return;
  }
  /* SAFETY: `styleHandleOf` reads a private slot that is undefined on any object no pass has
     walked, so it answers for a document's objects of any kind. */
  const handle = styleHandleOf(source as StyleScopeNode);
  if (handle !== undefined) {
    /* SAFETY: the same private slot `styleHandleOf` reads, which `handleFor` writes. */
    (copy as Handled)[STYLE_HANDLE] = handle;
  }
  /* SAFETY: a document object's own keys name its members, each a document value. */
  const members = source as Record<string, JxDocumentValue | undefined>;
  /* SAFETY: the copy keeps every key of the source under the same name, so each lookup finds the
     counterpart of the member it reads. */
  const copied = copy as Record<string, JxDocumentValue | undefined>;
  for (const key of Object.keys(members)) {
    carryStyleHandles(members[key], copied[key]);
  }
}

/**
 * Whether an emitter writes this element's `class` attribute once, merged: it has a style handle or
 * a `className`. An element with neither keeps whatever `attributes.class` it writes, where and how
 * it always was.
 *
 * @param {JxElement | JxMutableNode} def
 * @returns {boolean}
 */
export function writesMergedClass(def: JxElement | JxMutableNode): boolean {
  return styleHandleOf(def) !== undefined || Boolean(def.className);
}

/**
 * The author's own classes for an element: `attributes.class` when the element writes one, else
 * `className`. The runtime applies attributes after properties, so that is the value it leaves in
 * effect, and the compiled emitters follow it.
 *
 * @param {JxElement | JxMutableNode} def
 * @returns {JxDocumentValue | undefined} A string, a `$ref`, or whatever the document holds there
 */
export function authorClassValue(def: JxElement | JxMutableNode): JxDocumentValue | undefined {
  const { attributes } = def;
  return isNonNullObject(attributes) && Object.hasOwn(attributes, "class")
    ? attributes.class
    : def.className;
}

/**
 * Collect the static rules of every styled node under `def`, each keyed on a generated class of the
 * node's own (spec.md §9.2): never an author's class, which every other element carrying it would
 * share, and never an `id`, whose rule would outweigh the runtime's (0,1,0) handle and make a built
 * page cascade differently from its preview. A repeater's item template gets one handle its rows
 * share. The class reaches markup through `styleHandleOf`, which every emitter reads.
 *
 * @param {StyleScopeNode | string} def
 * @param {string[]} rules
 * @param {Record<string, string>} mediaQueries
 * @param {string} [_parentSel]
 * @param {{ n: number }} [counterArg]
 * @param {string} [prefix] - Names the sheet that holds the rules: `jx`, `jxs`, or a component's
 *   tag
 * @param {Pick<StyleTreeOptions, "shadowTree">} [options] - Set `shadowTree` for nodes inside a
 *   shadow root
 */
export function collectStyles(
  def: StyleScopeNode | string,
  rules: string[],
  mediaQueries: Record<string, string>,
  _parentSel = "",
  counterArg?: { n: number },
  prefix = "jx",
  options: Pick<StyleTreeOptions, "shadowTree"> = {},
) {
  const counter = counterArg ?? { n: 0 };
  walkStyleScopes(def, (node) => {
    if (node.style) {
      const handle = handleFor(node, counter, prefix);
      pushStyleRules(rules, node.style, `.${handle}`, mediaQueries, { ...options, key: handle });
    }
  });
}

// ─── Utilities ────────────────────────────────────────────────────────────────

/**
 * HTML-escape a string for safe attribute and text content embedding.
 *
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str: string) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Convert a page title to a valid custom element tag name.
 *
 * @param {string} title
 * @returns {string}
 */
export function titleToTagName(title: string) {
  const slug = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
  return slug.includes("-") ? slug : `jx-${slug}`;
}

/**
 * @param {string} tagName
 * @returns {string}
 */
export function tagNameToClassName(tagName: string) {
  return tagName
    .split("-")
    .map((s: string) => s.charAt(0).toUpperCase() + s.slice(1))
    .join("");
}

/**
 * Recursively collect unique $src values from $prototype: "Function" entries. The site build asks
 * it whether a page still loads a module whose state reads it cannot see.
 *
 * @param {JxElement} doc
 * @returns {string[]}
 */
export function collectSrcImports(doc: JxElement) {
  const srcs = new Set<string>();
  _walkSrc(doc, srcs);
  return [...srcs];
}

/**
 * @param {JxElement | JxMutableNode | string} def
 * @param {Set<string>} srcs
 */
function _walkSrc(def: JxElement | JxMutableNode | string, srcs: Set<string>) {
  if (!isNonNullObject(def)) {
    return;
  }
  if (def.state) {
    for (const d of Object.values(def.state)) {
      if (isFunctionDef(d) && d.$src) {
        srcs.add(d.$src);
      }
    }
  }
  if (Array.isArray(def.children)) {
    for (const c of def.children) {
      _walkSrc(c, srcs);
    }
  }
}

/**
 * Recursively collect all `timing: "server"` entries from the document tree: one record per entry,
 * in walk order (the root's `state` keys, then `children` depth-first). Nothing is deduplicated, so
 * two keys naming one export are both listed; which of them a handler serves is the caller's rule
 * (compiler.md §6.3).
 *
 * @param {JxElement} doc
 * @returns {{ key: string; exportName: string; src: string }[]}
 */
export function collectServerEntries(doc: JxElement) {
  const entries: CollectedServerEntry[] = [];
  _walkServerEntries(doc, entries);
  return entries;
}

/**
 * One server entry a document declares. A function names its module and export; a server `Request`
 * (spec.md §11.3) is served under its state key and carries its definition, with `src` empty.
 */
export interface CollectedServerEntry {
  key: string;
  exportName: string;
  src: string;
  request?: JxServerRequestDef;
}

/**
 * @param {JxElement | JxMutableNode | string} def
 * @param {{ key: string; exportName: string; src: string }[]} entries
 */
function _walkServerEntries(
  def: JxElement | JxMutableNode | string,
  entries: CollectedServerEntry[],
) {
  if (!isNonNullObject(def)) {
    return;
  }
  if (def.state) {
    for (const [key, d] of Object.entries(def.state)) {
      if (isServerFnDef(d)) {
        entries.push({ exportName: d.$export, key, src: d.$src });
      } else if (isServerRequestDef(d)) {
        entries.push({ exportName: key, key, request: d, src: "" });
      }
    }
  }
  if (Array.isArray(def.children)) {
    for (const c of def.children) {
      _walkServerEntries(c, entries);
    }
  }
}

// ─── Component pre-rendering ─────────────────────────────────────────────────

export const SELF_CLOSING = new Set<string>([
  "input",
  "br",
  "hr",
  "img",
  "meta",
  "link",
  "area",
  "col",
  "source",
]);

/**
 * A tag for the PRERENDER, resolved against the same scope the attributes are.
 *
 * The static renderer produces bytes, so it must commit to one element. Every candidate is a
 * literal `TagName`, so committing is safe — and it is resolved here rather than left as text
 * precisely because the old `${…}` form was left as text and then re-resolved against the page
 * scope, where a component's own state is undefined.
 *
 * @param {TagNameSlot} tagName
 * @param {JxScope | null} scope
 * @returns {string}
 */
export function resolveStaticTagName(tagName: TagNameSlot, scope: JxScope | null): string {
  if (isString(tagName)) {
    return tagName;
  }
  const candidates = tagNameCandidates(tagName);
  if (candidates.length === 0) {
    return "div";
  }
  if (!isTagExpression(tagName)) {
    return candidates[0]!;
  }
  const expression = tagName.$expression;
  /* SAFETY: a tag expression is parsed from a document, so its `target` is a document value (a
     `$ref`, a template string or a literal); the schema leaves it untyped only because any operand
     may stand there. */
  const target = expression.target as JxDocumentValue | undefined;
  if (expression.operator === "?:") {
    return resolveStaticValue(target, scope) ? expression.value : expression.initial;
  }
  const key = resolveStaticValue(target, scope);
  return expression.cases[String(key)] ?? expression.default;
}

/**
 * What the static renderer needs to expand a component instance it meets INSIDE a definition.
 *
 * Without one, a custom-element tag in a component's `children` is an element like any other: the
 * generic path emits `<inner-chip></inner-chip>` with the instance's own (empty) children, no
 * content and no host style — and because the parent still looks static, no module ever loads to
 * fill it (issue #286). The page walk in `site-build` has always expanded the instances it meets in
 * the PAGE tree; this is the same registry, handed down so the definition walk expands too.
 *
 * `path` is the chain of instances currently being expanded, outermost first. It is what makes the
 * recursion terminate: a component graph is bounded, but a definition may name itself.
 */
export interface ComponentPrerenderContext {
  /** Tag name → parsed definition, the registry the page walk expands from. */
  componentDefs: ReadonlyMap<string, JxElement>;
  /** Project defaults, read for `defaults.shadow` (spec.md §16.6). */
  defaults?: ProjectConfig["defaults"] | undefined;
  /** The instances being expanded, outermost first; empty at a page-level instance. */
  path?: readonly PrerenderFrame[] | undefined;
  /**
   * The page's counter for `data-jx-slots` ids. Nested contexts are spread copies, so they share
   * it; without one (a unit test, a definition preview) no instance is stamped or bracketed.
   */
  slotIds?: { n: number } | undefined;
  /**
   * The tags whose instances ship their module (`computeLiveTags`): every definition that is not
   * fully static, and every registered tag such a definition renders. An instance of one is stamped
   * `data-jx-prerendered` and keeps its props as data. Without the set (a unit test, a definition
   * preview) each definition answers for itself through `isComponentFullyStatic`.
   */
  liveTags?: ReadonlySet<string> | undefined;
}

/**
 * An instance's children, grouped by the slot they name, as the static renderer places them
 * (spec.md §8.5). One render consumes a fill: `taken` records which names a slot already took.
 */
export interface SlotFill {
  /** Group name (`""` is the unnamed group) → its rendered HTML and whether it holds content. */
  groups: Map<string, { html: string; content: boolean }>;
  taken: Set<string>;
  /** The instance's `data-jx-slots` id, whose brackets wrap each placed group; null for none. */
  id: number | null;
}

/**
 * The next `data-jx-slots` id of the page being rendered, or null without a counter.
 *
 * @param {ComponentPrerenderContext | null} context
 * @returns {number | null}
 */
export function nextSlotId(context: ComponentPrerenderContext | null): number | null {
  if (!context?.slotIds) {
    return null;
  }
  context.slotIds.n += 1;
  return context.slotIds.n;
}

/**
 * Group an instance's children by slot name, as definitions, applying the rule the interpreter's
 * `distributeSlots` applies to nodes: a string or number whose rendered text is only HTML
 * whitespace is dropped; an element names its group by its resolved `attributes.slot`, else its
 * resolved node-level `slot` (which is then rendered as the attribute, so a recovered child still
 * names its group); everything else joins the unnamed group. An element, `$switch` or repeater
 * child is content; a string or number is when its text is not empty.
 *
 * @param {StaticChild} children
 * @param {JxScope | null} scope - The scope the children resolve in (the parent's)
 * @param {(child: StaticChild) => string} render - Renders one child
 * @param {number | null} [id]
 * @returns {SlotFill}
 */
export function createSlotFill(
  children: SlotChildren,
  scope: JxScope | null,
  render: (child: StaticChild | JxMappedArray) => string,
  id: number | null = null,
): SlotFill {
  const groups: SlotFill["groups"] = new Map();
  for (const child of slotChildList(children)) {
    let name = "";
    let content = true;
    let html: string;
    if (isString(child) || isNumber(child) || isBoolean(child)) {
      html = render(child);
      if (SLOT_WHITESPACE.test(html)) {
        continue;
      }
      content = html !== "";
    } else if (isMappedArray(child)) {
      // A repeater is content whether or not the build can render its rows, as its rows will be.
      html = render(child);
    } else if (!isNodeObject(child)) {
      html = render(child);
      content = html !== "";
    } else {
      const fromAttr = resolveStaticValue(child.attributes?.slot, scope);
      const fromNode = isString(child.slot) ? resolveStaticValue(child.slot, scope) : null;
      if (isString(fromAttr) && fromAttr !== "") {
        name = fromAttr;
        html = render(child);
      } else if (isString(fromNode) && fromNode !== "") {
        name = fromNode;
        const { slot: _slot, ...rest } = child;
        html = render({ ...rest, attributes: { ...rest.attributes, slot: fromNode } });
      } else {
        html = render(child);
      }
    }
    const group = groups.get(name);
    if (group) {
      group.html = joinChildren([group.html, html], { separator: "\n" });
      group.content ||= content;
    } else {
      groups.set(name, { content, html });
    }
  }
  return { groups, id, taken: new Set() };
}

/**
 * Mark every slot name inside a fallback that is not rendered as taken, in tree order, so the
 * prerender's answer matches the DOM tiers', where such a slot is still met by `querySelectorAll`.
 *
 * @param {StaticChild} node
 * @param {JxScope | null} scope
 * @param {SlotFill} slots
 */
function takeSlotNames(children: SlotChildren, scope: JxScope | null, slots: SlotFill): void {
  for (const node of slotChildList(children)) {
    if (isMappedArray(node) || !isNodeObject(node)) {
      continue;
    }
    if (node.tagName === "slot") {
      const name = resolveStaticValue(node.attributes?.name, scope);
      slots.taken.add(isString(name) ? name : "");
    }
    takeSlotNames(node.children, scope, slots);
  }
}

/** One instance on the expansion path: its tag, and its resolved props as an identity. */
interface PrerenderFrame {
  tag: string;
  /** `JSON.stringify` of the resolved props — two frames with equal keys are the same instance. */
  key: string;
}

/** What {@link liftPropsAttributes} splits an instance's attributes into. */
export interface LiftedPropsAttributes {
  /** The `props.*` values keyed by prop name, or null when the instance wrote none. */
  lifted: Record<string, JsonValue> | null;
  /** Every other attribute, unchanged. */
  rest: NonNullable<JxElement["attributes"]>;
}

/**
 * Lift literal `props.*` attribute keys off an instance's attributes.
 *
 * JSON-authored instances pass props as literal `props.*` attribute keys (markdown directives are
 * normalized to `$props` by the parser's `expandDotPaths`, but JSON is parsed verbatim). They are
 * lifted so the prerender sees them, and stripped so they do not leak into the emitted HTML. Values
 * stay raw strings — no coercion, matching the markdown path and the runtime's `$props` semantics.
 * Pure: the page walk writes the result back onto its node, the definition walk must not touch a
 * definition every page shares.
 *
 * @param {Record<string, JxAttributeValue> | undefined} attributes
 * @returns {LiftedPropsAttributes} The lifted props (null when there were none) and the attributes
 *   that remain
 */
export function liftPropsAttributes(attributes: JxElement["attributes"]): LiftedPropsAttributes {
  let lifted: Record<string, JsonValue> | null = null;
  const rest: NonNullable<JxElement["attributes"]> = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (key.startsWith("props.") && key.length > "props.".length) {
      lifted ??= {};
      /* SAFETY: a JxAttributeValue is a JSON primitive or a `{ $ref }` object with one string
         member, so it is a JsonValue; only the interface's missing index signature hides that. */
      lifted[key.slice("props.".length)] = value as JsonValue;
    } else {
      rest[key] = value;
    }
  }
  return { lifted, rest };
}

/**
 * The build-time scope of one component instance: the definition's `state` with the instance's
 * props laid over it.
 *
 * A prop for an entry declared as an object keeps the declaration and replaces its `default`, so a
 * typed entry stays typed; a bare or undeclared entry is the value itself. A prop is resolved
 * before it gets here, so a string holding `${` is text and is stored as a `default`, which nothing
 * reads as a template (compiler.md §2.2). Shared by the inner render and the host-style resolution
 * so both read the same instance — they used to build the scope separately, in two slightly
 * different ways.
 *
 * @param {JxElement} doc - Component definition
 * @param {Record<string, JsonValue> | null} props - Instance-specific prop values
 * @returns {JxScope}
 */
export function buildInstanceScope(
  doc: JxElement,
  props: Record<string, JsonValue> | null,
): JxScope {
  if (!props) {
    return buildInitialScope(doc.state ?? {}, null, { roles: classifyFunctionEntries(doc) });
  }
  const stateDefs = { ...doc.state };
  for (const [key, value] of Object.entries(props)) {
    const existing = stateDefs[key];
    stateDefs[key] =
      isNonNullObject(existing) && !Array.isArray(existing) && "default" in existing
        ? { ...existing, default: value }
        : isTemplateString(value)
          ? { default: value }
          : value;
  }
  return buildInitialScope(stateDefs, null, {
    roles: classifyFunctionEntries({ ...doc, state: stateDefs }),
  });
}

/**
 * The props an instance's observed attributes amount to at build time (spec.md §16.5), or null when
 * it writes none: what the element's own first-connection read would put into state, so the
 * prerender shows it on the first paint.
 *
 * Each observed attribute the instance writes with a statically resolvable value is turned into the
 * attribute text `buildAttrs` would emit for it (a boolean through `booleanAttrValue`, where null
 * means the attribute is absent), then coerced by the runtime's own `absorbAttribute` against the
 * definition's build-time scope and its declared defaults, so a computed entry is skipped here as
 * it is in the browser. The caller lays the result UNDER the instance's `$props`, which is the
 * order the element applies, and never writes it into `data-jx-props`: the module reads the
 * attribute itself, and a prop there would outrank a later attribute change on the first
 * connection.
 *
 * @param {JxElement} def - The component definition
 * @param {JxElement["attributes"]} attributes - The instance's attributes, `props.*` already lifted
 * @param {JxScope | null} scope - The scope the instance's attribute values resolve against
 * @returns {Record<string, JsonValue> | null}
 */
export function observedAttributeProps(
  def: JxElement,
  attributes: JxElement["attributes"],
  scope: JxScope | null,
): Record<string, JsonValue> | null {
  const names = observedAttributeNames(def).filter((name) => Object.hasOwn(attributes ?? {}, name));
  if (!attributes || names.length === 0) {
    return null;
  }
  const defaults = declaredDefaults(def);
  const scratch = buildInstanceScope(def, null);
  let out: Record<string, JsonValue> | null = null;
  for (const name of names) {
    const value = resolveStaticValue(attributes[name], scope);
    let text: string | null = null;
    if (isBoolean(value)) {
      text = booleanAttrValue(name, value);
    } else if (isString(value) || isNumber(value)) {
      text = String(value);
    }
    const key = observedStateKey(name);
    if (text === null || (defaults.has(key) && defaults.get(key) === undefined)) {
      continue;
    }
    absorbAttribute(scratch, name, text, defaults);
    out ??= {};
    /* SAFETY: `absorbAttribute` has just written this key with a boolean, a number or the string. */
    out[key] = scratch[key] as JsonValue;
  }
  return out;
}

/**
 * What an instance's host is given, by custom property: each value is what its template or `$ref`
 * read from the instance's scope.
 */
export type ResolvedHostStyle = Record<string, string>;

/** A definition's root attributes, resolved against one instance. */
export type ResolvedHostAttributes = Record<string, JxAttributeValue>;

/**
 * A definition's root `attributes` as an instance's host carries them at build time (spec.md
 * §16.1): each value resolved against the instance's scope, so the prerendered host already holds
 * what the element writes on itself when it connects, and a static instance, which never runs a
 * module, holds them at all. A value the build cannot resolve, or one that resolves to nothing, is
 * left out: the module decides it.
 *
 * @param {JxElement["attributes"]} attributes - The definition's root `attributes`
 * @param {JxScope} scope - The instance's scope
 * @returns {ResolvedHostAttributes}
 */
export function resolveHostAttributes(attributes: JxElement["attributes"], scope: JxScope) {
  const resolved: ResolvedHostAttributes = {};
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (isRef(value) && isRuntimeOnlyRef(value.$ref, scope)) {
      continue;
    }
    let result: JxScope[string];
    try {
      result = resolveStaticValue(value, scope);
    } catch {
      continue;
    }
    if (isString(result) || isNumber(result) || isBoolean(result)) {
      resolved[name] = result;
    }
  }
  return resolved;
}

/**
 * The custom properties one instance's host sets so the component sheet's rules read the
 * definition's reactive values (spec.md §9.1), resolved against the instance. A literal declaration
 * is in the component's stylesheet already. This is the resolution the page walk performs for a
 * page-level instance, shared so a nested instance gets the same one.
 *
 * @param {JxStyle | null | undefined} style - The definition's `style`
 * @param {string} tagName - The definition's tag, which names the host's variables in either shadow
 *   mode
 * @param {JxScope} scope - The instance's scope (`buildInstanceScope`)
 * @returns {ResolvedHostStyle}
 */
export function resolveHostStyle(
  style: JxStyle | null | undefined,
  tagName: string,
  scope: JxScope,
): ResolvedHostStyle {
  return Object.fromEntries(resolveInlineStyle(style, tagName, scope, { host: "light" }));
}

/**
 * The content of one node: `textContent`, else `innerHTML`, else rendered `children`.
 *
 * Shared with `preRenderComponentHtml`, which returns a component's innerHTML and so cannot call
 * `renderStaticNode` (that would wrap the result in the host tag). It used to look at `children`
 * alone and return "" for anything else, so a component whose content is root-level `textContent` —
 * the shape spec.md §17.2 recommends when every child is a bare string — prerendered to nothing.
 *
 * @param {JxElement | JxMutableNode} node
 * @param {JxScope | null} scope
 * @param {SlotFill | null} slots
 * @param {ComponentPrerenderContext | null} context
 * @param {boolean} [preformatted] - Inside a `<pre>`-like subtree, where children are joined with
 *   nothing: a separator there is text the page shows
 * @returns {string}
 */
function renderInner(
  node: JxElement | JxMutableNode,
  scope: JxScope | null,
  slots: SlotFill | null,
  context: ComponentPrerenderContext | null,
  preformatted = false,
): string {
  // Spliced content is data (spec.md §8.4): its text is escaped and written, never evaluated.
  const literal = isLiteralNode(node);
  if (node.textContent !== undefined) {
    const val =
      literal || scriptCode(node) !== null
        ? node.textContent
        : resolveStaticValue(node.textContent, scope);
    const tag = resolveStaticTagName(node.tagName, scope);
    return val != null ? escapeTextContent(tag, String(writtenText(node.textContent, val))) : "";
  }
  if (node.innerHTML) {
    const val = literal ? node.innerHTML : resolveStaticValue(node.innerHTML, scope);
    const html = val != null ? String(val) : node.innerHTML;
    const slotted = slottedChildren(node);
    return slotted
      ? fillSlotted(html, slotted, (c) => renderStaticNode(c, scope, null, context, preformatted))
      : html;
  }
  // A content property is the element's text (spec.md §8.1).
  const content = literal
    ? undefined
    : contentPropertyText(node, resolveStaticTagName(node.tagName, scope), scope);
  if (content !== undefined) {
    return content;
  }
  // The legacy whole-`children` repeater: the array IS the children slot.
  if (isMappedArray(node.children)) {
    return renderMappedRows(node.children, scope, slots, context, preformatted);
  }
  if (Array.isArray(node.children)) {
    return joinChildren(
      node.children.map((c: JxElement | JxMutableNode | string) =>
        renderStaticNode(c, scope, slots, context, preformatted),
      ),
      { preformatted, separator: "\n" },
    );
  }
  return "";
}

/**
 * The rows of a repeater as the element's first render draws them (compiler.md §8.1), so a
 * component's list is in the HTML it ships and not only in the DOM its module builds.
 *
 * `items` is a literal array, or a `$ref` read from the scope the repeater sits in, and `filter`
 * and `sort` are applied to it by the rule the element applies (`mappedListItems`, spec.md §10.3),
 * so the rows here are the rows of its first render, in its order. No row is rendered when any of
 * the three pointers names runtime-only state (`isRuntimeOnlyRef`, asked before the read: a
 * placeholder callable must never filter a list to nothing), or when a read or a predicate throws
 * on build-time data, or when `items` does not yield an array. `key` is not consulted, because
 * nothing adopts a row (spec.md §16.10).
 *
 * Each row renders the `map` template in a scope of its own that inherits the repeater's and
 * carries the iteration frame the way `resolveRefValue` and `evaluateStaticTemplate` read it, so a
 * per-row `$switch`, a nested repeater and a per-row component instance need nothing further.
 *
 * @param {JxMappedArray} arrayDef
 * @param {JxScope | null} scope - The scope the repeater sits in
 * @param {SlotFill | null} slots
 * @param {ComponentPrerenderContext | null} context
 * @param {boolean} [preformatted]
 * @returns {string}
 * @docs framework/concepts/lists
 */
export function renderMappedRows(
  arrayDef: JxMappedArray,
  scope: JxScope | null,
  slots: SlotFill | null = null,
  context: ComponentPrerenderContext | null = null,
  preformatted = false,
): string {
  const template = arrayDef.map;
  if (!template) {
    return "";
  }
  refuseTemplateItems(arrayDef);
  const parent = scope ?? emptyScope();
  const rows = buildListRows(arrayDef, parent);
  if (rows === null) {
    return "";
  }
  return joinChildren(
    rows.map((item, index) => {
      const rowScope = emptyScope(parent);
      rowScope.$map = { index, item };
      rowScope["$map/item"] = item;
      rowScope["$map/index"] = index;
      return renderStaticNode(template, rowScope, slots, context, preformatted);
    }),
    { preformatted, separator: "\n" },
  );
}

/**
 * A repeater's rows at build time: `items` filtered, then sorted, by the interpreter's own rule
 * (`mappedListItems`), or `null` when the build cannot know them. That is when `items`, `filter` or
 * `sort` names runtime-only state, when reading one throws (a computed's getter is free to on
 * build-time data), when a predicate or comparator throws, or when `items` is not an array.
 *
 * The component prerender and the site build's page expansion both ask here, so a list is arranged
 * by one rule wherever the build draws it.
 *
 * @param {JxMappedArray} arrayDef
 * @param {JxScope} scope - The scope the repeater sits in
 * @returns {readonly JxScope[string][] | null}
 */
export function buildListRows(
  arrayDef: JxMappedArray,
  scope: JxScope,
): readonly JxScope[string][] | null {
  const read = (source: JxDocumentValue | undefined): JxScope[string] =>
    isRef(source) ? resolveRefValue(source.$ref, scope) : undefined;
  for (const source of [arrayDef.items, arrayDef.filter, arrayDef.sort]) {
    if (isRef(source) && isRuntimeOnlyRef(source.$ref, scope)) {
      return null;
    }
  }
  try {
    const items = isRef(arrayDef.items) ? read(arrayDef.items) : arrayDef.items;
    if (!Array.isArray(items)) {
      return null;
    }
    return mappedListItems(items, read(arrayDef.filter), read(arrayDef.sort));
  } catch {
    return null;
  }
}

/**
 * A child slot as the static renderer meets it: a node or a text string, plus the JSON scalars,
 * holes and nested lists a hand-written `children` array may also carry.
 */
export type StaticChild =
  | JxElement
  | JxMutableNode
  | string
  | number
  | boolean
  | null
  | undefined
  | StaticChild[];

/**
 * Recursively render a Jx node tree to static HTML for pre-rendering.
 *
 * @param {StaticChild} node
 * @param {JxScope | null} scope
 * @param {SlotFill | null} [slots] - The instance's children by slot name; `null` leaves a `<slot>`
 *   literal (a shadow root, or a definition rendered with no instance)
 * @param {ComponentPrerenderContext | null} [context] - The component registry, when a custom
 *   element tag met here should be expanded rather than emitted bare
 * @param {boolean} [preformatted] - Inside a `<pre>`-like subtree (see `renderInner`)
 * @returns {string}
 */
export function renderStaticNode(
  node: StaticChild | JxMappedArray,
  scope: JxScope | null,
  slots: SlotFill | null = null,
  context: ComponentPrerenderContext | null = null,
  preformatted = false,
): string {
  if (isString(node)) {
    if (isTemplateString(node) && scope) {
      const val = evaluateStaticTemplate(node, scope);
      if (val != null) {
        return escapeHtml(String(blankUnreadableDate(val)));
      }
      /* Inside a component a text child that resolves to nothing renders nothing, as the module's
         first render does and as `textContent` does: the module owns the binding, and its source
         left in the markup would be read as a template a second time by the page that holds the
         instance. A page's own text keeps its source, which is what keeps an unresolvable binding
         alive for the client (compiler.md §8.1). */
      return context ? "" : escapeHtml(node);
    }
    return escapeHtml(node);
  }
  if (isNumber(node) || isBoolean(node)) {
    return escapeHtml(String(node));
  }
  if (Array.isArray(node)) {
    return joinChildren(
      node.map((c): string => renderStaticNode(c, scope, slots, context, preformatted)),
      { preformatted, separator: "\n" },
    );
  }
  if (!isNonNullObject(node)) {
    return "";
  }

  // A repeater among siblings renders its rows in place (the whole-`children` form is `renderInner`'s).
  if (isMappedArray(node)) {
    return renderMappedRows(node, scope, slots, context, preformatted);
  }

  // $switch/cases — resolve the key statically and render the matched case inside a container
  // Element (mirrors the runtime's renderSwitch DOM shape). A site build lowers an external $ref
  // Case to a registered tag, which is expanded like any component; an unlowered one only exists
  // Outside a site build, and renders the empty container.
  if (node.$switch) {
    const switchTag = node.tagName ?? "div";
    const attrs = buildAttrs(node, scope);
    // A discriminant with no build-time value is not read: the container renders empty.
    const held =
      isRef(node.$switch) && scope !== null && isRuntimeOnlyRef(node.$switch.$ref, scope);
    const key = held ? null : resolveStaticValue(node.$switch, scope);
    const caseDef = key == null ? undefined : node.cases?.[String(key)];
    const inner =
      caseDef !== undefined && !isRefObject(caseDef)
        ? renderStaticNode(caseDef, scope, slots, context, preformatted)
        : "";
    return `<${switchTag}${attrs}>${inner}</${switchTag}>`;
  }

  /* Resolved against the SAME scope the attributes are resolved against, so the prerendered markup
     and the client's first render agree about what element this is. The old `${…}` form could not
     do this — it re-resolved the emitted string against the page scope, where a component's own
     state does not exist, so SSR silently emitted the fallback branch's tag. */
  const tag = resolveStaticTagName(node.tagName, scope);

  /* A slot is REPLACED by its group (spec.md §8.5), and leaves no node: the first slot of a name
     takes the group, and the fallback follows only when the group holds no content. A slot inside
     a fallback that is not rendered still takes its name, as it does in the DOM tiers. */
  if (tag === "slot" && slots) {
    const resolved = resolveStaticValue(node.attributes?.name, scope);
    const name = isString(resolved) ? resolved : "";
    let group: { html: string; content: boolean } | undefined;
    if (!slots.taken.has(name)) {
      slots.taken.add(name);
      group = slots.groups.get(name);
    }
    let out = group?.html ?? "";
    if (out !== "" && slots.id !== null) {
      out = `<!--${SLOT_MARK} ${slots.id} ${encodeURIComponent(name)}-->${out}<!--/${SLOT_MARK} ${slots.id}-->`;
    }
    if (group?.content) {
      takeSlotNames(node.children, scope, slots);
      return out;
    }
    const fallback = renderInner(node, scope, slots, context, preformatted);
    return joinChildren([out, fallback], { preformatted, separator: "\n" });
  }

  // A registered component: expanded exactly as the page walk expands one, not emitted bare.
  const def = context?.componentDefs.get(tag);
  if (def && context) {
    return renderComponentInstance(node, def, scope, slots, context);
  }

  const attrs = buildAttrs(node, scope);

  if (SELF_CLOSING.has(tag)) {
    return `<${tag}${attrs}>`;
  }

  const inner = renderInner(
    node,
    scope,
    slots,
    context,
    preformatted || PREFORMATTED_TAGS.has(tag),
  );
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

/**
 * Render one component instance met inside a definition, with everything the page walk gives a
 * page-level instance — the expansion is the same in both places, so the pieces are shared.
 *
 * - Props: `props.*` attributes lifted, then `$props`; a template value resolves against the
 *   PARENT's scope, which is what `resolveDocTemplates` does for a page-level instance before the
 *   page walk reaches it. Beneath them, the instance's observed attributes, coerced (spec.md
 *   §16.5), which feed the scope and the path but never `data-jx-props`.
 * - Slot content: the instance's own children, rendered in the parent's scope and with the parent's
 *   fill, so a `<slot>` written among them passes the grandparent's group of that name through, and
 *   placed in the definition's slots by name (`createSlotFill`, spec.md §8.5). A live instance
 *   whose definition has a slot carries `data-jx-slots` and brackets each group, so its element
 *   recovers what it was given when it upgrades (`captureSlotted` in the runtime).
 * - Shadow mode: a declarative shadow root with the stylesheet link inside it (spec.md §16.6).
 * - Host style: the definition's reactive values resolved against the INSTANCE and set on the
 *   element as custom properties the component sheet reads — the page walk's `hostVars` in inline
 *   form, since there is no page stylesheet to append a class rule to from here.
 * - `data-jx-props` when the instance is not static, so the props survive the element's re-render
 *   on upgrade (compiler.md §4.4); `data-jx-static` / `data-jx-prerendered` by the same predicate.
 *   Slot groups are bracketed by `keepsSlotBrackets`.
 *
 * Termination: a frame equal to one already on the path — same tag, same props — is the instance
 * rendering itself, and a path at the cap is recursion that never settled. Both are the author's
 * error and both name the chain, because "Maximum call stack size exceeded" names nothing.
 *
 * @param {JxElement | JxMutableNode} node - The instance as written in the parent's tree
 * @param {JxElement} def - The registered definition for its tag
 * @param {JxScope | null} scope - The parent's scope
 * @param {SlotFill | null} parentSlots - The parent's fill
 * @param {ComponentPrerenderContext} context
 * @returns {string}
 * @docs framework/build
 */
function renderComponentInstance(
  node: JxElement | JxMutableNode,
  def: JxElement,
  scope: JxScope | null,
  parentSlots: SlotFill | null,
  context: ComponentPrerenderContext,
): string {
  /* SAFETY: the caller looked `def` up in `componentDefs` by the node's resolved string tag, and
     that registry is keyed by each definition's own `tagName`, so this is that same string. */
  const tag = def.tagName as string;
  const { lifted, rest: attributes } = liftPropsAttributes(node.attributes);
  const written = { ...lifted, ...node.$props };
  const props: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(written)) {
    /* SAFETY: a prop resolves against the parent's build-time scope, where what a `$ref` or template
       may read is JSON state, and the props travel on as JSON either way (`data-jx-props` below), as
       the page walk serializes a page-level instance's. */
    props[key] = (resolveStaticValue(value, scope) as JsonValue | null) ?? value;
  }
  const hasProps = Object.keys(props).length > 0;
  /* What the instance's scope is built from: its observed attributes, coerced, with its props over
     them (spec.md §16.5). It is the instance's identity on the path too (spec.md §16.9), so two
     nested instances of one tag told apart only by an observed attribute are two instances. */
  const scopeProps = { ...observedAttributeProps(def, attributes, scope), ...props };
  const hasScopeProps = Object.keys(scopeProps).length > 0;

  const path = context.path ?? [];
  const frame: PrerenderFrame = { key: JSON.stringify(scopeProps), tag };
  const chain = [...path.map((f) => f.tag), tag].join(" → ");
  if (path.some((f) => f.tag === frame.tag && f.key === frame.key)) {
    throw new Error(
      `Component <${tag}> renders itself: ${chain}. A component cannot appear inside its own ` +
        `definition with the same props — the expansion would never end.`,
    );
  }
  if (path.length >= MAX_COMPONENT_NESTING) {
    throw new Error(
      `Component nesting exceeds ${MAX_COMPONENT_NESTING} levels: ${chain}. A component that ` +
        `renders itself with changing props needs a case that stops.`,
    );
  }
  const nested: ComponentPrerenderContext = { ...context, path: [...path, frame] };

  // The instance's children are the parent's nodes: parent scope, parent fill, parent path.
  const { children } = node;
  const renderChild = (c: StaticChild | JxMappedArray) =>
    renderStaticNode(c, scope, parentSlots, context);

  const shadow = resolveShadowMode(def, context.defaults);
  const isStatic = !isLiveComponent(tag, def, context.liveTags);
  const instanceScope = buildInstanceScope(def, hasScopeProps ? scopeProps : null);
  let innerHTML: string;
  let slotId: number | null = null;
  if (shadow) {
    // The light children stay siblings of the template, where a real `<slot>` distributes them.
    const light = Array.isArray(children)
      ? joinChildren(
          children.map((c: StaticChild) => renderChild(c)),
          { separator: "\n" },
        )
      : "";
    innerHTML =
      `<template shadowrootmode="${shadow}">` +
      `<link rel="stylesheet" href="${componentStylesheetHref(tag)}">` +
      `${renderInner(def, instanceScope, null, nested)}</template>${light}`;
  } else {
    slotId = keepsSlotBrackets(def, isStatic) ? nextSlotId(context) : null;
    const fill = createSlotFill(children, scope, renderChild, slotId);
    innerHTML = renderInner(def, instanceScope, fill, nested);
  }

  const hostStyle = Object.entries(resolveHostStyle(def.style, tag, instanceScope))
    .map(([name, value]) => `${name}: ${value}`)
    .join("; ");

  // The element as the page walk would leave it: props consumed, children rendered, stamped. A
  // Copy, because `node` is a definition every page shares.
  const instance = { ...node };
  delete instance.$props;
  delete instance.children;
  // The definition's own root attributes over the instance's, as the element writes them (§16.1).
  const hostAttributes = { ...attributes, ...resolveHostAttributes(def.attributes, instanceScope) };
  instance.attributes =
    !isStatic && hasProps
      ? { ...hostAttributes, "data-jx-props": JSON.stringify(props) }
      : hostAttributes;
  if (slotId !== null) {
    instance.attributes = { ...instance.attributes, [SLOT_ATTR]: String(slotId) };
  }
  if (isStatic) {
    instance.$static = true;
  } else {
    instance.$prerendered = true;
  }
  return `<${tag}${buildAttrs(instance, scope, hostStyle)}>${innerHTML}</${tag}>`;
}

/**
 * Pre-render a component definition to static HTML for its inner content.
 *
 * @param {JxElement} doc - Component JSON definition
 * @param {Record<string, JsonValue> | null} [propsOverride] - Instance-specific prop values to
 *   merge into state
 * @param {SlotFill | null} [slots] - The instance's children by slot name (`createSlotFill`);
 *   `null` leaves every `<slot>` literal
 * @param {ComponentPrerenderContext | null} [context] - The component registry; with one, an
 *   instance of a registered component inside `doc` is expanded rather than emitted bare
 * @returns {string} The pre-rendered innerHTML
 */
export function preRenderComponentHtml(
  doc: JxElement,
  propsOverride: Record<string, JsonValue> | null = null,
  slots: SlotFill | null = null,
  context: ComponentPrerenderContext | null = null,
) {
  return renderInner(doc, buildInstanceScope(doc, propsOverride), slots, context);
}

/**
 * Whether an instance of `tag` ships its module: its tag is in the site's live set when there is
 * one, and otherwise its own definition is not fully static.
 *
 * @param {string} tag
 * @param {JxElement} def
 * @param {ReadonlySet<string>} [liveTags] - See {@link computeLiveTags}
 * @returns {boolean}
 */
export function isLiveComponent(
  tag: string,
  def: JxElement,
  liveTags?: ReadonlySet<string>,
): boolean {
  return liveTags ? liveTags.has(tag) : !isComponentFullyStatic(def);
}

/**
 * The registered component tags a definition's template can create: every literal `tagName` and
 * every candidate of a tag expression, walked through `children` (arrays and both repeater forms'
 * `map`) and `$switch` `cases`. What a live definition renders, it renders from its module, which
 * creates each element bare, so each of these needs its own module wherever the definition loads.
 *
 * @param {JxElement} def - A component definition
 * @param {ReadonlyMap<string, JxElement>} registry - Tag name → definition
 * @returns {Set<string>}
 */
export function renderedComponentTags(
  def: JxElement,
  registry: ReadonlyMap<string, JxElement>,
): Set<string> {
  const out = new Set<string>();
  const visit = (node: StaticChild | JxMappedArray | undefined, root: boolean): void => {
    if (Array.isArray(node)) {
      for (const child of node) {
        visit(child, false);
      }
      return;
    }
    if (!isNonNullObject(node)) {
      return;
    }
    if (isMappedArray(node)) {
      visit(node.map, false);
      return;
    }
    // The root is the definition itself, not an instance it renders.
    if (!root) {
      for (const tag of tagNameCandidates(node.tagName)) {
        if (registry.has(tag)) {
          out.add(tag);
        }
      }
    }
    visit(node.children, false);
    for (const caseDef of Object.values<StaticChild>(node.cases ?? {})) {
      if (!isRefObject(caseDef)) {
        visit(caseDef, false);
      }
    }
  };
  visit(def, true);
  return out;
}

/**
 * The tags whose module a page loads (compiler.md §8.1): every definition that is not fully static,
 * and, to a fixpoint, every registered tag that such a definition renders when the page can draw
 * that definition. The answer is the page's: a static component used on its own on one page and
 * inside a live one on another is static on the first and live on the second. Without `page` every
 * live definition counts as drawn, which is the answer for a site as a whole.
 *
 * @param {ReadonlyMap<string, JxElement>} registry - Tag name → definition
 * @param {JxElement} [page] - The composed page document, before its instances are expanded
 * @returns {Set<string>}
 * @docs framework/build
 */
export function computeLiveTags(
  registry: ReadonlyMap<string, JxElement>,
  page?: JxElement,
): Set<string> {
  const closure = (seeds: Iterable<string>): Set<string> => {
    const reached = new Set(seeds);
    const queue = [...reached];
    for (let tag = queue.pop(); tag !== undefined; tag = queue.pop()) {
      /* SAFETY: every tag on the queue was read from `registry` or passed `registry.has`. */
      for (const rendered of renderedComponentTags(registry.get(tag) as JxElement, registry)) {
        if (!reached.has(rendered)) {
          reached.add(rendered);
          queue.push(rendered);
        }
      }
    }
    return reached;
  };
  const drawn = page ? closure(renderedComponentTags(page, registry)) : undefined;
  const live = new Set<string>();
  const seeds: string[] = [];
  for (const [tag, def] of registry) {
    if (!isComponentFullyStatic(def)) {
      live.add(tag);
      if (!drawn || drawn.has(tag)) {
        seeds.push(tag);
      }
    }
  }
  for (const tag of closure(seeds)) {
    live.add(tag);
  }
  return live;
}

/**
 * Component tags ordered so each comes after every registered tag its definition renders, ties by
 * name: the order a page's module scripts are written in. Module scripts run in document order, and
 * an outer element defined before its inner one renders that inner element un-upgraded until the
 * next script runs. A cycle is broken where it is met.
 *
 * @param {readonly string[]} tags
 * @param {ReadonlyMap<string, JxElement>} registry - Tag name → definition
 * @returns {string[]}
 */
export function orderComponentTags(
  tags: readonly string[],
  registry: ReadonlyMap<string, JxElement>,
): string[] {
  const wanted = new Set(tags);
  const seen = new Set<string>();
  const out: string[] = [];
  const visit = (tag: string): void => {
    if (seen.has(tag)) {
      return;
    }
    seen.add(tag);
    const def = registry.get(tag);
    if (def) {
      for (const rendered of [...renderedComponentTags(def, registry)].toSorted()) {
        visit(rendered);
      }
    }
    if (wanted.has(tag)) {
      out.push(tag);
    }
  };
  for (const tag of [...tags].toSorted()) {
    visit(tag);
  }
  return out;
}

/**
 * Check if a component definition is fully static (no runtime behavior needed).
 *
 * Returns true when: no event handlers, no $prototype entries (Functions, Request, Storage), no
 * $ref values, no `$switch`, no tag chosen at creation, no observed attributes, and no form
 * association (spec.md §16.11), which only the element's class can give it. A repeater is static
 * only when its `items` is a literal array, it declares no `filter`, `sort` or `key`, and its `map`
 * is static. Conservative — returns false when uncertain.
 *
 * A definition that declares `observedAttributes` is never static (spec.md §16.5): declaring the
 * list is declaring a runtime interface, since every later change and removal of one must apply and
 * only the element's module can hear it. Asked of the root alone, the only place the list is
 * declared.
 *
 * @param {JxElement} doc - Component JSON definition
 * @returns {boolean}
 */
export function isComponentFullyStatic(doc: JxElement) {
  if (observedAttributeNames(doc).length > 0 || doc.formAssociated === true) {
    return false;
  }
  return _isStaticNode(doc);
}

/**
 * @param {JxElement | string | (JxElement | string)[]} node
 * @returns {boolean}
 */
function _isStaticNode(node: JxElement | JxMappedArray | string | (JxElement | string)[]): boolean {
  if (!isNonNullObject(node)) {
    return true;
  }
  if (Array.isArray(node)) {
    return node.every((n) => _isStaticNode(n));
  }

  /* A repeater over a literal array, with nothing to filter, sort or key by, is its rows: the
     build renders them and nothing changes them. Any other repeater is built at run time. */
  if (isMappedArray(node)) {
    return (
      Array.isArray(node.items) &&
      node.filter === undefined &&
      node.sort === undefined &&
      node.key === undefined &&
      (node.map === undefined || _isStaticNode(node.map))
    );
  }
  // Check for $prototype (Functions, Request, Storage, etc.)
  if (node.$prototype) {
    return false;
  }
  /* A `$switch` re-chooses its case and a tag expression its element from state, which only the
     module can do: the discriminant is a `$ref` the checks below never reach. */
  if (node.$switch !== undefined || isTagExpression(node.tagName)) {
    return false;
  }
  // Check for $ref
  if (node.$ref) {
    return false;
  }

  // Check state entries
  if (node.state) {
    for (const def of Object.values(node.state)) {
      if (!isNonNullObject(def) || Array.isArray(def)) {
        continue;
      }
      if (def.$prototype) {
        return false;
      }
      if (def.$ref) {
        return false;
      }
    }
  }

  // Check for event handlers
  for (const key of Object.keys(node)) {
    if (key.startsWith("on") && key !== "observedAttributes") {
      return false;
    }
  }

  // Recurse into children
  if (Array.isArray(node.children)) {
    return node.children.every((c) => _isStaticNode(c));
  }
  // The legacy bare children slot: the repeater answers for itself, as one among siblings does.
  if (isMappedArray(node.children)) {
    return _isStaticNode(node.children);
  }

  return true;
}

/**
 * The URL a site build serves a component's stylesheet at: the one spelling the prerender's
 * declarative shadow root, the element module and the file written to `dist/` all share.
 *
 * @param {string} tagName
 * @returns {string}
 */
export function componentStylesheetHref(tagName: string): string {
  return `/components/${tagName}.css`;
}

/**
 * The text of a shadow component's stylesheet file: its own rules, then the rules of every
 * light-DOM component its definition can render.
 *
 * The page inlines a light component's sheet into its `<head>`, which cannot reach into a shadow
 * root, so a light component rendered inside one was unstyled. Its sheet rides in the root's own
 * instead, which keeps it one request per root. The walk follows light definitions transitively and
 * stops at a shadow one, which brings its own root and its own sheet; each sheet is written once,
 * in first-seen order.
 *
 * @param {string} tag - A shadow component
 * @param {ReadonlyMap<string, JxElement>} registry - Tag name → definition
 * @param {ReadonlyMap<string, string>} ownSheets - Tag name → that component's own rules
 * @param {ReadonlySet<string>} shadowTags - The components that render into a shadow root
 * @returns {string}
 */
export function shadowSheetText(
  tag: string,
  registry: ReadonlyMap<string, JxElement>,
  ownSheets: ReadonlyMap<string, string>,
  shadowTags: ReadonlySet<string>,
): string {
  const seen = new Set<string>([tag]);
  const sheets = [ownSheets.get(tag) ?? ""];
  const visit = (from: string): void => {
    // `from` is a registered tag: the walk only ever follows tags the registry answered for.
    for (const rendered of renderedComponentTags(registry.get(from) ?? {}, registry)) {
      if (seen.has(rendered) || shadowTags.has(rendered)) {
        continue;
      }
      seen.add(rendered);
      sheets.push(ownSheets.get(rendered) ?? "");
      visit(rendered);
    }
  };
  visit(tag);
  return sheets.join("");
}

/**
 * The stylesheet of one component: its definition's own style under the host's selector, then the
 * rules of every styled node the definition renders.
 *
 * The scope is the tag name in light DOM, which is what keeps `sty-card .inner` from reaching
 * another component's `.inner`, and `:host` inside a shadow root, where a selector cannot see the
 * host's tag name at all. The same style object produces different, correct CSS in each mode
 * without the author restating it: `:host` keys are translated and a key compounding onto a shadow
 * host is folded into `:host()` by the one function the interpreter also calls (`resolveHostKey` in
 * `@jxsuite/runtime/css`, spec.md §16.6).
 *
 * @param {string} tagName
 * @param {JxStyle | null} [styleDef] - The definition's own `style`
 * @param {JxElement | null} [doc] - The definition, for its children's styles
 * @param {Record<string, string>} [mediaQueries]
 * @param {ToggleState | null} [shadow]
 * @returns {string} The sheet's text, one rule per line
 */
export function buildComponentCSS(
  tagName: string,
  styleDef?: JxStyle | null | undefined,
  doc: JxElement | null = null,
  mediaQueries: Record<string, string> = {},
  shadow: ToggleState | null = null,
) {
  const rules: string[] = [];
  const scope = styleScopePrefix(tagName, shadow);
  const tree: StyleTreeOptions = { host: shadow === null ? "light" : "shadow" };
  if (shadow !== null) {
    tree.shadowTree = true;
  }
  /* A custom element is `inline` by default and a Jx container behaves like a `<div>`, so a
     definition whose BASE block declares no `display` is given `display: block` in its own rule,
     ahead of its own declarations (spec.md §9.6). The interpreter writes the same default, so a
     component lays out alike in Studio and in a built page. Only the base block is read: a
     `display` inside `:hover` or a breakpoint is not the author supplying one. */
  const own: JxStyle = isNonNullObject(styleDef) ? styleDef : {};
  pushStyleRules(
    rules,
    "display" in own ? own : { display: "block", ...own },
    scope,
    mediaQueries,
    // The host's variables are named for its tag in either mode, never for `:host`.
    { ...tree, key: tagName },
  );

  if (doc) {
    const counter = { n: 0 };
    for (const child of styleChildren(doc)) {
      collectStyles(child, rules, mediaQueries, "", counter, tagName, {
        shadowTree: shadow !== null,
      });
    }
  }

  return rules.length > 0 ? `${rules.join("\n")}\n` : "";
}
