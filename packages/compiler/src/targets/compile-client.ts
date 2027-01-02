/**
 * Compile-client.js — Pre-rendered HTML with reactive bindings
 *
 * Produces clean HTML with `data-bind` marker attributes and a small JS bootstrapper using
 * vue/reactivity's `effect` + `computed`.
 *
 * Function entries the classifier calls computed become computed() on state. Mapped arrays
 * ($prototype: "Array") use lit-html for efficient rendering.
 *
 * Output pattern: HTML: pre-rendered with data-bind, :prop="key", @event="key" JS: state (reactive
 * state + computed signals), bind (DOM getters), on (event handlers), hydrate()
 *
 * A template string written as a text child has no element to carry a `data-bind`, so it is emitted
 * between two comments, `<!--jx-text:_tN-->…<!--/jx-text-->`, and `hydrate()` keeps the text node
 * after the opening comment current (compiler.md §2.2).
 */

import { asyncPrefix, bodyAwaits } from "@jxsuite/schema/body-analysis";
import {
  classifyFunctionEntries,
  declaresParameters,
  handlerParamNames,
} from "@jxsuite/schema/function-role";
import { RESERVED_KEYS, camelToKebab } from "@jxsuite/runtime";
import {
  ATTR_HELPER,
  refuseBodyWithSrc,
  attrHelperSource,
  boundPropertyForm,
  requestNeedsUrlHelper,
  requestUrlHelperSource,
  caseLoaderSource,
  formulaGuardSource,
  hasCallableEntries,
  collectClientClasses,
  emitExternalClassResolution,
  externalClassHelperSource,
  isClientExternalClass,
  refuseBuiltInCompilerTiming,
  booleanAttrValue,
  DEFAULT_LIT_HTML_SRC,
  DEFAULT_REACTIVITY_SRC,
  buildAttrs,
  colorSchemePrePaintScript,
  compileExpression,
  compileStatements,
  compileStyles,
  contentPropertyText,
  createCompileContext,
  emitFormulaFn,
  emitStatementsFn,
  emitRequestFetch,
  emitServerCall,
  escapeHtml,
  escapeTextContent,
  scriptCode,
  isMutating,
  isRefObject,
  isPureTypeDef,
  isTemplateString,
  KEYED_LIST_HELPER,
  KEYED_LIST_IMPORTS,
  keyedListDirectiveSource,
  keyPath,
  LIST_LITERAL_HELPER,
  LIST_ITEMS_HELPER,
  listHelperSource,
  mappedArrayFeatures,
  pageImportMap,
  refExpression,
  isSingleExpression,
  litBoundProperty,
  refuseTemplateItems,
  LIT_PART_GUARD,
  PREFORMATTED_TAGS,
  pureSchemeOf,
  fillSlotted,
  slottedChildren,
  isExpandedInstance,
  isLiteralNode,
  renderStaticNode,
  resolveStaticValue,
  serverCallHelperSource,
  collectFunctionImports,
  emitSrcImports,
  templateValueSource,
  blankUnreadableDate,
  writtenText,
  bindRow,
  bindingGuardSource,
  guardRowHoles,
  rowGuardSource,
  authorClassValue,
  styleHandleOf,
  writesMergedClass,
  inlineStyleSources,
} from "../shared.ts";
import {
  hasStructuredBody,
  isBoolean,
  isExpandedSignal,
  isExpressionDef,
  isFunctionDef,
  isMappedArray,
  isNamedFormulaDef,
  isNonNullObject,
  isNumber,
  isPrototypeDef,
  isServerFnDef,
  isServerRequestDef,
  isString,
  isTagExpression,
  tagNameCandidates,
} from "@jxsuite/schema/guards";
import { blockChildren, joinChildren } from "../child-separator.ts";
import { lowerBuiltInPrototype } from "./builtin-prototypes.ts";
import type { ClientClasses, CompileContext, MappedArrayFeatures, SrcImports } from "../shared.ts";
import {
  canonicalMapRef,
  memberAccessor,
  objectKey,
  refBindingKey,
  refReader,
  refSegments,
} from "@jxsuite/runtime/pointer";
import { emitLitModule, insideElement, litTag, litTagImports } from "./lit-namespace.ts";
import type {
  JsonObject,
  JsonPrimitive,
  JsonValue,
  JxDocument,
  JxExpressionNode,
  JxMappedArray,
  JxMutableNode,
  JxPrototypeDef,
  JxStyle,
} from "@jxsuite/schema/types";

/**
 * A repeater as `isMappedArray` proves it: only `$prototype` is checked, so a parsed document can
 * reach the emitter without `items`, which then renders as an empty list.
 */
type RepeaterSlot = Omit<JxMappedArray, "items"> & { items?: JxMappedArray["items"] };

/**
 * The key counters one compilation shares between the tree walker and the module emitter, and what
 * the walker found that the module has to carry.
 */
interface ClientCounter {
  /** Inline event handlers (`_hN`). */
  h: number;
  /** Lit-rendered regions (`_listN`, `_childrenN`). */
  l: number;
  m: number;
  /** Component-instance prop bindings (`_pN`): one per bound `$props` entry (spec.md §13.3). */
  p: number;
  /** Whether any region is rendered through lit-html. */
  needsLit: boolean;
  needsFormulaGuard: boolean;
  /** Bound style declarations (`_sN`). */
  s: number;
  /** `$switch` regions (`_swN`). */
  sw: number;
  /** Template bindings (`_tN`): `textContent`, attributes, properties and text children. */
  t: number;
  /** Whether any text child is bound between comment markers (compiler.md §2.2). */
  textParts: boolean;
}

/**
 * Elements whose content HTML parses as text, so a comment written there is rendered literally and
 * cannot mark a bound text child.
 */
const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title"]);

/** A compiled event handler entry: parameter names + function body. */
interface HandlerDef {
  /** The parameters the body is built with: `state` first, then the event under some name. */
  args: string[];
  body?: string | undefined;
  /** A structured body (spec §20.2): emitted as an `async` function so a `call` can suspend it. */
  async?: boolean;
}

/** What {@link compileClient} reads. */
export interface CompileClientOptions {
  title?: string;
  reactivitySrc?: string;
  litHtmlSrc?: string;
  /** The build's whole import map, written in place of the two sources above (compiler.md §12). */
  runtimeImports?: Record<string, string> | undefined;
  modulePath?: string;
  /** The URL the page loads the module from, when it is not `./<modulePath>`. */
  moduleSrc?: string;
  projectStyle?: JxStyle | null;
  prePaintScheme?: boolean;
  rewriteSrc?: (specifier: string) => string;
  /**
   * The route prefix a `timing: "server"` entry posts to, deployment base included
   * (`serverRoutePrefix`). The call is written into the module, and no later pass rewrites a
   * module, so the base has to be known when it is compiled.
   */
  serverBaseUrl?: string;
  /**
   * The URL a `timing: "client"` external class's module is served at (compiler.md §3, §12). Only a
   * site build has one; without it such an entry is a compile error.
   */
  resolveClass?: (def: JxPrototypeDef) => string;
  /**
   * Generated case tag to the module specifier (relative to this page module) that defines it. A
   * `$switch` case lowered to one of these tags loads its module the first time its key is active
   * (spec.md §14.1). Only a site build has any.
   */
  caseModules?: ReadonlyMap<string, string>;
  /**
   * Write no module for a page with nothing for one to do (compiler.md §2.1). The site build sets
   * it.
   */
  dropInertModule?: boolean;
}

/**
 * The external-case state of the compilation in progress. The emitters are synchronous and reach a
 * `$switch` through helpers that take no options, so it is held here, set on entry and restored in
 * `finally`.
 */
let caseState: {
  modules: ReadonlyMap<string, string>;
  needsLoader: boolean;
  warned: Set<string>;
} | null = null;

/**
 * Compile a Jx document to pre-rendered HTML + reactive JS module.
 *
 * @param {JxDocument} raw
 * @param {{
 *   title?: string;
 *   reactivitySrc?: string;
 *   litHtmlSrc?: string;
 *   modulePath?: string;
 *   projectStyle?: JxStyle | null;
 *   serverBaseUrl?: string;
 * }} opts
 * @returns {{ html: string; files: { path: string; content: string }[] }}
 */
export function compileClient(raw: JxDocument, opts: CompileClientOptions = {}) {
  const previous = caseState;
  caseState = { modules: opts.caseModules ?? new Map(), needsLoader: false, warned: new Set() };
  try {
    return emitLitModule(() => compileClientDocument(raw, opts));
  } finally {
    caseState = previous;
  }
}

function compileClientDocument(raw: JxDocument, opts: CompileClientOptions) {
  const {
    title = "Jx App",
    reactivitySrc = DEFAULT_REACTIVITY_SRC,
    litHtmlSrc = DEFAULT_LIT_HTML_SRC,
    modulePath = "app.js",
    moduleSrc = `./${modulePath}`,
    serverBaseUrl = "/_jx/server",
  } = opts;

  const context = createCompileContext(raw, null, raw.state ?? {}, raw.$media ?? {});
  // One verdict per Function entry, from the document (spec.md §5.3 4b, 4d).
  const roles = classifyFunctionEntries(raw);
  const styleBlock = compileStyles(raw, raw.$media ?? {}, opts.projectStyle ?? null);

  // Collectors for bindings and handlers
  const counter: ClientCounter = {
    h: 0,
    l: 0,
    m: 0,
    needsFormulaGuard: hasCallableEntries(raw.state ?? {}),
    needsLit: false,
    p: 0,
    s: 0,
    sw: 0,
    t: 0,
    textParts: false,
  };
  const bindings = new Map<string, string>(); // Key → expression string
  const handlers = new Map<string, HandlerDef>(); // Key → { body, args }

  // Classify state entries into reactive state, computed, bind, on, and init blocks
  let autoFetch = false;
  const stateEntries: [string, JsonValue | undefined][] = []; // [key, initValue] → reactive({...})
  const computedEntries: [string, string][] = []; // [key, bodyExpr]   → state.key = computed(...)
  const bindEntries: [string, string][] = []; // [key, bodyExpr]   → bind = {...}
  const onEntries: [string, HandlerDef][] = []; // [key, { args, body }] → on = {...}
  const initBlocks: string[] = []; // Lines emitted after state for prototype init
  const stateCallables = new Set<string>(); // String-body callables also assigned to `state[key]`
  let needsRequestUrl = false; // A Request that reads urlParams or a $ref url carries the URL helper
  const builtInHelpers = new Set<string>(); // What the lowered built-ins call, each source once
  const serverCalls: string[] = []; // One block per `timing: "server"` entry, after the computed block

  const defs = raw.state ?? {};
  // `timing: "client"` external classes: null until the module below resolves them (compiler.md §3)
  const clientClasses = collectClientClasses(defs, opts.resolveClass);
  for (const [key, def] of Object.entries(defs)) {
    if (!isNonNullObject(def) || Array.isArray(def)) {
      // Naked primitive or array → reactive state
      if (isTemplateString(def)) {
        // Template string → computed on state so other computeds can ref it
        computedEntries.push([key, `() => ${templateValueSource(def)}`]);
      } else {
        stateEntries.push([key, def]);
      }
      continue;
    }

    // $expression: Shape 5
    if (isExpressionDef(def)) {
      const node = def.$expression;
      const compiled = compileExpression(node, {
        eventParam: "e",
        statePrefix: "state",
      });
      if (isNamedFormulaDef(def)) {
        // Named formula → a scope callable mapping positional args onto declared parameters.
        // Call sites stay positional, matching the interpreter.
        initBlocks.push(`state[${JSON.stringify(key)}] = ${emitFormulaFn(def, compiled)};`);
      } else if (isMutating(node.operator)) {
        onEntries.push([key, { args: ["state", "e"], body: bindRow(compiled) }]);
      } else {
        computedEntries.push([key, `() => ${compiled}`]);
      }
      continue;
    }

    // $prototype: "Function"
    if (isFunctionDef(def)) {
      const { body } = def;
      if (Array.isArray(body)) {
        // Structured body (spec §20) → an event handler compiled from statements.
        // With parameters, a positional callable like a named formula.
        if (Array.isArray(def.parameters) && def.parameters.length > 0) {
          // A callable has no event: it dispatches from the page's root element (spec.md §20.3).
          const compiled = compileStatements(body, {
            dispatchTarget: "document.body.firstElementChild",
            eventParam: "e",
            statePrefix: "state",
          });
          initBlocks.push(
            `state[${JSON.stringify(key)}] = ${emitStatementsFn(def, bindRow(compiled))};`,
          );
        } else {
          const compiled = compileStatements(body, { eventParam: "e", statePrefix: "state" });
          onEntries.push([key, { args: ["state", "e"], async: true, body: bindRow(compiled) }]);
        }
      } else if (def.$src) {
        if (roles.get(key) === "computed") {
          // Only read, never called: its return value is what the page uses.
          computedEntries.push([key, `() => { return ${key}(state); }`]);
        } else {
          /* Used as a callable: `state[key]` is the import, for a template or `call` site, and
             `on[key]` adapts it for an event binding, which calls it `(state, event)` whatever it
             declares (spec.md §4.3, §5.3 4d), as the interpreter does. */
          initBlocks.push(`state[${JSON.stringify(key)}] = ${key};`);
          onEntries.push([key, { args: ["state", "event"], body: `return ${key}(state, event);` }]);
        }
      } else if (isString(body) && roles.get(key) === "computed") {
        // Body contains return → computed
        computedEntries.push([key, `${asyncPrefix(body)}() => { ${body} }`]);
      } else {
        // A callable: `state[key]` for a template or `call` site, `on[key]` for an event binding.
        stateCallables.add(key);
        onEntries.push([
          key,
          { args: handlerParamNames(def), async: isString(body) && bodyAwaits(body), body },
        ]);
      }
      continue;
    }

    // Pure schema-only type def → skip
    if (isPureTypeDef(def)) {
      continue;
    }

    // Expanded signal with default
    if (isExpandedSignal(def)) {
      stateEntries.push([key, def.default]);
      continue;
    }

    // A server `Request` (spec.md §11.3): null until the site worker's route answers, as below
    if (isServerRequestDef(def)) {
      stateEntries.push([key, null]);
      serverCalls.push(emitServerCall(key, def, { serverBaseUrl, track: true }));
      continue;
    }

    if (isPrototypeDef(def)) {
      refuseBuiltInCompilerTiming(key, def);
      // $prototype: "LocalStorage" / "SessionStorage"
      // $prototype: "Request"
      if (def.$prototype === "Request") {
        stateEntries.push([key, null]);
        initBlocks.push(emitRequestFetch(key, def, { track: true }));
        needsRequestUrl ||= requestNeedsUrlHelper(def);
        if (!def.manual) {
          autoFetch = true;
        }
        continue;
      }

      const builtIn = lowerBuiltInPrototype(key, def);
      if (builtIn) {
        stateEntries.push([key, null]);
        if (builtIn.computed !== undefined) {
          computedEntries.push([key, builtIn.computed]);
        }
        if (builtIn.setup !== undefined) {
          initBlocks.push(builtIn.setup);
        }
        for (const helper of builtIn.helpers) {
          builtInHelpers.add(helper);
        }
        continue;
      }

      if (isClientExternalClass(def)) {
        stateEntries.push([key, null]);
        continue;
      }
    }

    // `timing: "server"`: null until the site worker's route answers (compiler.md §6.1)
    if (isServerFnDef(def)) {
      stateEntries.push([key, null]);
      serverCalls.push(emitServerCall(key, def, { serverBaseUrl, track: true }));
      continue;
    }

    /*
     * Plain object → reactive state.
     * SAFETY: `raw.state` is parsed JSON, so this entry is structurally a JsonObject; the checks
     * above already took the primitives and arrays and every function, expression, schema-only,
     * expanded-signal and storage/request/cookie shape, leaving the naked object literal.
     */
    stateEntries.push([key, def as JsonObject]);
  }

  // Build HTML tree with data-bind markers
  const bodyContent = buildClientNode(raw, context, bindings, handlers, counter);

  // Merge inline-discovered bindings/handlers
  for (const [key, expr] of bindings) {
    if (!bindEntries.some(([k]) => k === key)) {
      bindEntries.push([key, expr]);
    }
  }
  for (const [key, def] of handlers) {
    if (!onEntries.some(([k]) => k === key)) {
      onEntries.push([key, def]);
    }
  }
  /* A handler a `$props` value names has to be a function on `state`, where the page binding and a
     row's `.prop=` read it (`state.<key>` was `undefined`). It is the element target's unbound
     `(state, event)` shape. A key an earlier rule already put on `state` is assigned once. */
  const propRefKeys = collectPropRefKeys(raw);
  for (const [key, def] of onEntries) {
    const target = `state[${JSON.stringify(key)}] =`;
    if (propRefKeys.has(key) && !initBlocks.some((block) => block.startsWith(target))) {
      initBlocks.push(
        `${target} (state, e) => { const fn = ${def.async ? "async " : ""}(${def.args.join(", ")}) => { ${def.body ?? ""}\n}; return fn(state, e); };`,
      );
    }
  }

  // Generate the JS module
  const srcImports = collectFunctionImports(defs, roles);
  const moduleContent = emitClientModule(
    stateEntries,
    computedEntries,
    bindEntries,
    onEntries,
    stateCallables,
    initBlocks,
    serverCalls,
    srcImports,
    counter,
    reactivitySrc,
    opts.rewriteSrc,
    clientClasses,
    mappedArrayFeatures(raw),
    autoFetch,
    { builtInHelpers, needsRequestUrl },
  );

  /* With nothing to bind, handle, run or import, the module would only declare state that nothing
     reads (a computed is lazy), and loading it would cost the reactivity runtime for no change to
     the page (compiler.md §2.1). */
  const inert =
    opts.dropInertModule === true &&
    [bindEntries, onEntries, initBlocks, serverCalls, clientClasses.entries].every(
      (list) => list.length === 0,
    ) &&
    srcImports.eager.size + srcImports.lazy.size === 0;

  // The page's import map: lit-html always, since compiled custom elements need it.
  const importMap = pageImportMap({
    litHtmlSrc,
    reactivitySrc,
    runtimeImports: opts.runtimeImports,
  });

  // Forced-scheme contract (spec §9.5): restore the persisted scheme before any styles apply
  const prePaint =
    opts.prePaintScheme !== false &&
    Object.values(raw.$media ?? {}).some((q) => pureSchemeOf(String(q)) !== null)
      ? `<script>${colorSchemePrePaintScript()}</script>\n  `
      : "";

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  ${prePaint}${importMap}
  ${styleBlock}
  ${inert ? "" : `<script type="module" src="${moduleSrc}"></script>`}
</head>
<body>
  ${bodyContent}
</body>
</html>`;

  return { files: inert ? [] : [{ content: moduleContent, path: modulePath }], html };
}

// ─── HTML tree walker ─────────────────────────────────────────────────────────

/**
 * @param {JxMutableNode | JsonPrimitive} def - A node or child slot as the document holds it
 * @param {CompileContext} context
 * @param {Map<string, string>} bindings
 * @param {Map<string, HandlerDef>} handlers
 * @param {ClientCounter} counter
 * @returns {string}
 */
function buildClientNode(
  def: JxMutableNode | JsonPrimitive,
  context: CompileContext,
  bindings: Map<string, string>,
  handlers: Map<string, HandlerDef>,
  counter: ClientCounter,
): string {
  // String children are text nodes
  if (isString(def)) {
    if (!isTemplateString(def)) {
      return escapeHtml(def);
    }
    /* A template text child is bound without a wrapper element (spec.md §8.4): the two comments
       delimit the one text node the binding owns, so the separator after it and any text sibling
       the parser would merge with it stay out. It holds whatever prerender can resolve, as a
       bound `textContent` does. */
    const key = `_t${counter.t}`;
    counter.t += 1;
    counter.textParts = true;
    // One whole expression keeps its type, so a value that is not there writes nothing.
    bindings.set(key, `() => ${textValueSource(def)}`);
    const value = resolveStaticValue(def, context.scope);
    const text = value == null ? "" : escapeHtml(String(blankUnreadableDate(value)));
    return `<!--jx-text:${key}-->${text}<!--/jx-text-->`;
  }
  if (isNumber(def) || isBoolean(def)) {
    return escapeHtml(String(def));
  }
  if (!isNonNullObject(def)) {
    return "";
  }

  // Spliced content is data (spec.md §8.4): written as static, escaped markup and bound to nothing.
  if (isLiteralNode(def)) {
    return renderStaticNode(def, context.scope, null, null, context.preformatted === true);
  }

  const nextContext = createCompileContext(
    def,
    context.scope,
    def.state ?? context.scopeDefs,
    def.$media ?? context.media,
  );

  /* REFUSED, LOUDLY. A chosen tag has no implementation in this target: the element's identity is
     fixed in the prerendered markup, so there is nothing here to re-choose at hydration the way the
     `$switch` binding below re-chooses a subtree. Emitting a silently wrong element would be an
     instance of the class the tagName pattern was added to end, so a dynamic page that needs a
     chosen tag is told to put the element in a component (which compiles through `compile-element`,
     where the construct is implemented) rather than shipping markup with the wrong tag. */
  if (isTagExpression(def.tagName)) {
    throw new Error(
      "A tag chosen at creation is not supported on a dynamic page yet (candidates: " +
        `${tagNameCandidates(def.tagName).join(", ")}). Move the element into a component, or ` +
        "give it a literal tagName.",
    );
  }
  const tag = def.tagName ?? "div";
  // Every template written from here on renders into this element, so it takes its namespace.
  return insideElement(tag, () =>
    buildClientElement(def, tag, nextContext, context, bindings, handlers, counter),
  );
}

/**
 * The text a bound template writes. One whole expression with no value writes nothing, as it does
 * on the canvas, and not the words "null" or "undefined".
 */
function textValueSource(template: string): string {
  return isSingleExpression(template)
    ? `String((${templateValueSource(template)}) ?? "").replace(/^Invalid Date$/, "")`
    : templateValueSource(template);
}

/** {@link buildClientNode} for an element with a literal tag, its own context already made. */
function buildClientElement(
  def: JxMutableNode,
  tag: string,
  nextContext: CompileContext,
  context: CompileContext,
  bindings: Map<string, string>,
  handlers: Map<string, HandlerDef>,
  counter: ClientCounter,
): string {
  // `white-space` inherits, so once inside a <pre> the whole subtree stays whitespace-significant.
  nextContext.preformatted = context.preformatted === true || PREFORMATTED_TAGS.has(tag);
  const bindAttrs = [];
  let needsBind = false;

  // TextContent bindings
  if (def.textContent !== undefined) {
    const tc = def.textContent;
    if (isRefObject(tc)) {
      const key = refToBindingKey(tc.$ref);
      bindAttrs.push(`:text-content="${key}"`);
      addRefBinding(bindings, key, tc.$ref);
      needsBind = true;
    } else if (isTemplateString(tc) && scriptCode(def) === null) {
      // A script's code is not a template (spec.md §23.2): it is written as it stands below.
      const key = `_t${counter.t}`;
      counter.t += 1;
      bindAttrs.push(`:text-content="${key}"`);
      bindings.set(key, `() => ${textValueSource(tc)}`);
      needsBind = true;
    }
  }

  // Event handlers (onclick, oninput, etc.)
  for (const [prop, val] of Object.entries(def)) {
    if (!prop.startsWith("on") || prop === "observedAttributes") {
      continue;
    }
    refuseBodyWithSrc(`inline "${prop}" handler`, val);
    const eventName = prop.slice(2).toLowerCase();
    if (isRefObject(val)) {
      const key = refToBindingKey(val.$ref);
      bindAttrs.push(`@${eventName}="${key}"`);
      needsBind = true;
    } else if (isFunctionDef(val)) {
      const key = `_h${counter.h}`;
      counter.h += 1;
      bindAttrs.push(`@${eventName}="${key}"`);
      const { body } = val;
      // A structured body (spec §20) compiles from statements; source text is used as written.
      handlers.set(
        key,
        Array.isArray(body)
          ? {
              args: ["state", "e"],
              async: true,
              body: bindRow(compileStatements(body, { eventParam: "e", statePrefix: "state" })),
            }
          : {
              args: declaresParameters(val) ? handlerParamNames(val) : ["state", "event"],
              async: isString(body) && bodyAwaits(body),
              body,
            },
      );
      needsBind = true;
    } else if (isExpressionDef(val)) {
      const key = `_h${counter.h}`;
      counter.h += 1;
      bindAttrs.push(`@${eventName}="${key}"`);
      const compiled = compileExpression(val.$expression, {
        eventParam: "e",
        statePrefix: "state",
      });
      handlers.set(key, { args: ["state", "e"], body: bindRow(compiled) });
      needsBind = true;
    }
  }

  /* The custom properties the element's rules read their reactive values through, at any depth
     (spec.md §9.1). ONE binding for all of them: two `:style` attributes on one tag are a duplicate
     the parser discards. */
  const sources = inlineStyleSources(def.style, styleHandleOf(def));
  if (sources.length > 0) {
    const key = `_s${counter.s}`;
    counter.s += 1;
    const pairs = sources.map(({ name, value }) => {
      const source = isRefObject(value) ? stateRead(value.$ref) : templateValueSource(value);
      return `[${JSON.stringify(name)}, ${source}]`;
    });
    bindAttrs.push(`:style="${key}"`);
    bindings.set(key, `() => [${pairs.join(", ")}]`);
    needsBind = true;
  }

  // Dynamic attributes
  if (isNonNullObject(def.attributes)) {
    for (const [attr, val] of Object.entries(def.attributes)) {
      const handle = attr === "class" ? styleHandleOf(def) : undefined;
      if (handle !== undefined && (isRefObject(val) || isTemplateString(val))) {
        /* A bound `class` attribute would replace the whole attribute and take the style handle
           with it, so its binding joins the bound value and the handle. A key of its own: a ref's
           shared key is also read by every other element binding the same ref. */
        const key = `_t${counter.t}`;
        counter.t += 1;
        // SAFETY: the branch is taken only for a ref or a template string, and a ref is ruled out.
        const source = isRefObject(val) ? stateRead(val.$ref) : templateValueSource(val as string);
        bindAttrs.push(`:attr.class="${key}"`);
        bindings.set(
          key,
          `() => [${source}, ${JSON.stringify(handle)}].filter((c) => c != null && c !== "").join(" ")`,
        );
        needsBind = true;
        continue;
      }
      if (isRefObject(val)) {
        const key = refToBindingKey(val.$ref);
        bindAttrs.push(`:attr.${attr}="${key}"`);
        addRefBinding(bindings, key, val.$ref);
        needsBind = true;
      } else if (isTemplateString(val)) {
        const key = `_t${counter.t}`;
        counter.t += 1;
        bindAttrs.push(`:attr.${attr}="${key}"`);
        // The value, not its text: `null` removes the attribute and does not write "null" (§8.3).
        bindings.set(key, `() => ${templateValueSource(val)}`);
        needsBind = true;
      }
    }
  }

  // Dynamic non-reserved properties (hidden, value, etc.)
  for (const [prop, val] of Object.entries(def)) {
    if (
      RESERVED_KEYS.has(prop) ||
      prop.startsWith("on") ||
      prop.startsWith("$") ||
      prop === "tagName" ||
      prop === "id" ||
      prop === "className" ||
      prop === "style" ||
      prop === "children" ||
      prop === "textContent" ||
      prop === "innerHTML" ||
      prop === "attributes"
    ) {
      continue;
    }
    if (isRefObject(val)) {
      const bound = boundPropertyForm(def, prop);
      if (bound.form === "property") {
        const key = refToBindingKey(val.$ref);
        bindAttrs.push(`:${camelToKebab(prop)}="${key}"`);
        addRefBinding(bindings, key, val.$ref);
      } else {
        // A key of its own: the ref's shared key is also read where a missing value stays missing.
        const key = `_t${counter.t}`;
        counter.t += 1;
        const read = stateRead(val.$ref);
        if (bound.form === "attribute") {
          /* A property's setter writes a boolean as its text, whatever the attribute's family, so
             it is text before the attribute writer sees it. */
          bindAttrs.push(`:attr.${bound.name}="${key}"`);
          bindings.set(
            key,
            `() => { const v = ${read}; return typeof v === "boolean" ? String(v) : v; }`,
          );
        } else {
          bindAttrs.push(`:${camelToKebab(prop)}="${key}"`);
          bindings.set(key, `() => ${read} ?? ""`);
        }
      }
      needsBind = true;
    } else if (isTemplateString(val)) {
      const key = `_t${counter.t}`;
      counter.t += 1;
      const bound = boundPropertyForm(def, prop);
      /* A reflected property set to `null` would read "null", so one whole expression binds its
         attribute, which the writer removes. Any other template is always text. */
      bindAttrs.push(
        bound.form === "attribute" && isSingleExpression(val)
          ? `:attr.${bound.name}="${key}"`
          : `:${camelToKebab(prop)}="${key}"`,
      );
      // One whole expression keeps its type, so `hidden` is written a boolean and not "false".
      bindings.set(key, `() => ${templateValueSource(val)}`);
      needsBind = true;
    }
  }

  /* A component instance's `$props`: each is written onto the element as a property, when the
     module hydrates and again whenever what it reads changes (spec.md §13.3). The property name
     is the directive's value, because an attribute name folds case and cannot hold `-` or `.`. */
  if (isString(def.tagName) && def.tagName.includes("-") && isNonNullObject(def.$props)) {
    for (const [name, val] of Object.entries(def.$props)) {
      if (name.startsWith("#")) {
        continue;
      }
      const key = `_p${counter.p}`;
      counter.p += 1;
      if (isRefObject(val)) {
        bindings.set(key, `() => ${mapRefToClientExpr(val.$ref)}`);
      } else if (isTemplateString(val)) {
        bindings.set(key, `() => ${templateValueSource(val)}`);
      } else {
        bindings.set(key, `() => (${JSON.stringify(val)})`);
      }
      bindAttrs.push(`:prop.${key}="${escapeHtml(name)}"`);
      needsBind = true;
    }
  }

  // Build static attrs
  const staticAttrs = buildAttrs(def, nextContext.scope);
  const dataBindAttr = needsBind ? " data-bind" : "";
  const bindAttrStr = bindAttrs.length > 0 ? ` ${bindAttrs.join(" ")}` : "";

  // Inner content
  let inner = "";
  const source = def;
  if (source.$switch) {
    // ─── $switch → lit-html render binding ───
    // Without this branch the node fell through to the generic element path, which emitted a
    // Container and then looked for `children` to recurse into — `cases` is not `children`, so the
    // Subtree was never visited and the page shipped with the content missing, no error (#127).
    // The container is emitted empty for the same reason the mapped-array branch below is: lit's
    // `render` appends into the container rather than replacing its existing children, so any
    // Prerendered branch would survive alongside the rendered one.
    counter.needsLit = true;
    const swKey = `_sw${counter.sw}`;
    counter.sw += 1;
    const discriminant = isRefObject(source.$switch)
      ? stateRead(source.$switch.$ref)
      : `\`${String(source.$switch)}\``;
    bindings.set(
      swKey,
      `() => ${emitSwitchLookup(source, discriminant, nextContext.preformatted)}`,
    );
    bindAttrs.push(`:render="${swKey}"`);
    const bindAttrStrSwitch = ` ${bindAttrs.join(" ")}`;
    return `<${tag}${staticAttrs} data-bind${bindAttrStrSwitch}></${tag}>`;
  }
  // A content property is the element's text (spec.md §8.1); a bound one keeps its `:prop` above.
  const contentText = contentPropertyText(source, tag, nextContext.scope);
  if (source.textContent !== undefined && !needsBind) {
    const value = scriptCode(source) ?? resolveStaticValue(source.textContent, nextContext.scope);
    inner =
      value == null ? "" : escapeTextContent(tag, String(writtenText(source.textContent, value)));
  } else if (source.textContent !== undefined && needsBind) {
    const value = scriptCode(source) ?? resolveStaticValue(source.textContent, nextContext.scope);
    inner =
      value == null ? "" : escapeTextContent(tag, String(writtenText(source.textContent, value)));
  } else if (source.innerHTML) {
    // ResolveStaticValue may return null if innerHTML contains `${` from rendered content
    // (e.g., code examples) that isn't an actual template expression. Fall back to raw value.
    // An expanded instance's markup is finished HTML, never a template (`isExpandedInstance`).
    const resolved = isExpandedInstance(source)
      ? source.innerHTML
      : resolveStaticValue(source.innerHTML, nextContext.scope);
    inner = resolved == null ? source.innerHTML : String(resolved);
    /* The children written inside a page-level instance are compiled here, in the page's scope, so
       their bindings join the page's table (spec.md §15.2). */
    const slotted = slottedChildren(source);
    if (slotted) {
      /* SAFETY: a slotted child is one the instance was written with, which `buildClientNode` reads
         as it reads any child; a repeater among them is the same pseudo-element the tree holds. */
      inner = fillSlotted(inner, slotted, (c) =>
        buildClientNode(c as JxMutableNode, nextContext, bindings, handlers, counter),
      );
    }
  } else if (contentText !== undefined) {
    inner = contentText;
  } else if (isMappedArray(source.children)) {
    // ─── Mapped array → lit-html render binding ───
    counter.needsLit = true;
    const listKey = `_list${counter.l}`;
    counter.l += 1;
    const arrayDef = source.children;

    // The list, arranged and keyed as the document asks, over the map template (`emitClientList`).
    bindings.set(listKey, `() => ${emitClientList(arrayDef)}`);

    bindAttrs.push(`:render="${listKey}"`);
    needsBind = true;
    // Re-derive the data-bind/attr strings since we added to bindAttrs
    const dataBindAttr2 = " data-bind";
    const bindAttrStr2 = ` ${bindAttrs.join(" ")}`;
    const selfClosing = new Set(["input", "br", "hr", "img", "meta", "link"]);
    if (selfClosing.has(tag)) {
      return `<${tag}${staticAttrs}${dataBindAttr2}${bindAttrStr2}>`;
    }
    return `<${tag}${staticAttrs}${dataBindAttr2}${bindAttrStr2}></${tag}>`;
  } else if (Array.isArray(source.children) && source.children.some((c) => isMappedArray(c))) {
    // ─── Children mix static nodes with array pseudo-elements ───
    // Render the whole children region via one lit binding on this element (wrapper-less, one
    // Lit part per element so multiple arrays among siblings don't collide), with each array
    // Member expanded inline as a `.map()` hole.
    counter.needsLit = true;
    const listKey = `_children${counter.l}`;
    counter.l += 1;
    const childrenTpl = joinChildren(
      source.children.map((c) => emitChildLit(c, nextContext.preformatted)),
      { preformatted: nextContext.preformatted, separator: "\n      " },
    );
    bindings.set(
      listKey,
      nextContext.preformatted
        ? `() => ${litTag()}\`${childrenTpl}\``
        : `() => ${litTag()}\`\n      ${childrenTpl}\n    \``,
    );
    bindAttrs.push(`:render="${listKey}"`);
    needsBind = true;
    const bindAttrStr2 = ` ${bindAttrs.join(" ")}`;
    return `<${tag}${staticAttrs} data-bind${bindAttrStr2}></${tag}>`;
  } else if (Array.isArray(source.children)) {
    if (RAW_TEXT_TAGS.has(tag) && source.children.some((c) => isTemplateString(c))) {
      throw new Error(
        `A template text child of <${tag}> cannot be bound: HTML reads its content as text. ` +
          "Write it as the element's textContent.",
      );
    }
    inner = joinChildren(
      source.children.map((c) => buildClientNode(c, nextContext, bindings, handlers, counter)),
      { preformatted: nextContext.preformatted },
    );
  }

  // Self-closing tags
  const selfClosing = new Set(["input", "br", "hr", "img", "meta", "link"]);
  if (selfClosing.has(tag)) {
    return `<${tag}${staticAttrs}${dataBindAttr}${bindAttrStr}>`;
  }

  return `<${tag}${staticAttrs}${dataBindAttr}${bindAttrStr}>${inner}</${tag}>`;
}

/**
 * The lookup a `$switch` renders as: an object of lit templates keyed by case, indexed by the
 * discriminant's string, with the empty template for a key no case holds (spec.md §14.1). The one
 * emitter of it: the container's `:render` binding and a switch inside a lit region (a mapped row,
 * another switch's case) both call it.
 *
 * @param {JxMutableNode} node - The element holding `$switch` and `cases`
 * @param {string} discriminant - The expression the key is read from
 * @param {boolean} preformatted - Whether the switch sits inside a `<pre>`
 * @returns {string}
 */
function emitSwitchLookup(
  node: JxMutableNode,
  discriminant: string,
  preformatted: boolean,
  /** The switch sits in a list row, so each hole of a case is guarded on its own. */
  inRow = false,
): string {
  const templates: string[] = [];
  const modules: string[] = [];
  // Parsed JSON, so a case slot can hold `null` or a bare value the declared type leaves out.
  for (const [key, caseDef] of Object.entries<JxMutableNode | JsonPrimitive>(node.cases ?? {})) {
    if (!caseDef) {
      continue;
    }
    if (isRefObject(caseDef)) {
      // Only a site build compiles an external case, by lowering it to a registered tag first.
      warnExternalCase(key, caseDef.$ref);
      continue;
    }
    const markup = emitChildLit(caseDef, preformatted);
    templates.push(
      `${JSON.stringify(key)}: ${litTag()}\`${inRow ? guardRowHoles(markup) : markup}\``,
    );
    const specifier =
      isNonNullObject(caseDef) && isString(caseDef.tagName)
        ? caseState?.modules.get(caseDef.tagName)
        : undefined;
    if (specifier !== undefined) {
      modules.push(`${JSON.stringify(key)}: ${JSON.stringify(specifier)}`);
    }
  }
  const lookup = `({${templates.join(", ")}})`;
  if (modules.length > 0 && caseState) {
    caseState.needsLoader = true;
    return `_jxSwitch(${lookup}, {${modules.join(", ")}}, String(${discriminant})) ?? ${litTag()}\`\``;
  }
  return `${lookup}[String(${discriminant})] ?? ${litTag()}\`\``;
}

/** Warn, once per compilation, that an external case reached a target outside a site build. */
function warnExternalCase(key: string, ref: string): void {
  const id = `${key}\u0000${ref}`;
  if (caseState && !caseState.warned.has(id)) {
    caseState.warned.add(id);
    console.warn(
      `Jx $switch: case "${key}" (${ref}) is an external document, which only a site build ` +
        `compiles; it renders an empty container.`,
    );
  }
}

// ─── Lit-html map template generation ─────────────────────────────────────────

/**
 * Compile a map definition to a lit-html template string. Converts $map.item → item, $map.index →
 * index.
 *
 * @param {JxMutableNode | null | undefined} def - Absent, or a JSON `null` child slot, renders
 *   nothing
 * @param {boolean} [preformatted]
 * @returns {string}
 */
function emitLitMapTemplate(def: JxMutableNode | null | undefined, preformatted = false): string {
  if (!def) {
    return "";
  }
  // Same refusal as `buildClientNode` above, for the repeater's item template — this target has no
  // Branch construct, and a silently wrong element is what the tagName pattern exists to prevent.
  if (isTagExpression(def.tagName)) {
    throw new Error(
      "A tag chosen at creation is not supported inside a dynamic page's repeater yet " +
        `(candidates: ${tagNameCandidates(def.tagName).join(", ")}). Move the item into a ` +
        "component, or give it a literal tagName.",
    );
  }
  const tag = def.tagName ?? "div";
  return insideElement(tag, () => emitLitElement(def, tag, preformatted));
}

/** {@link emitLitMapTemplate} for an element with a literal tag. */
function emitLitElement(def: JxMutableNode, tag: string, preformatted: boolean): string {
  // `white-space` inherits, so once inside a <pre> the whole subtree stays whitespace-significant.
  const inPre = preformatted || PREFORMATTED_TAGS.has(tag);
  let attrs = "";

  if (def.id) {
    attrs += ` id="${def.id}"`;
  }
  /* One `class` attribute: the author's classes, then the style handle the page sheet selects
     (spec.md §9.2). The author's are `attributes.class` when the element writes one. */
  const mergesClass = writesMergedClass(def);
  if (mergesClass) {
    const author = authorClassValue(def);
    let authorText = "";
    if (isRefObject(author)) {
      authorText = `\${${mapRefToClientExpr(author.$ref)} ?? ""}`;
    } else if (isString(author)) {
      authorText = mapRefsToLit(author);
    } else if (isNumber(author)) {
      authorText = String(author);
    }
    const classText = [authorText, styleHandleOf(def) ?? ""].filter((t) => t !== "").join(" ");
    attrs += ` class="${classText}"`;
  }

  // $props → lit property bindings. The element target emits these; the client target emitted
  // Nothing, so a component in a list silently received none of its per-item props.
  if (isNonNullObject(def.$props)) {
    for (const [k, v] of Object.entries(def.$props)) {
      if (isRefObject(v)) {
        attrs += ` .${k}="\${${mapRefToClientExpr(v.$ref)}}"`;
      } else if (isTemplateString(v)) {
        attrs += ` .${k}="${mapRefsToLit(v)}"`;
      } else {
        attrs += ` .${k}="\${${JSON.stringify(v)}}"`;
      }
    }
  }

  /* Only custom properties, never a declaration (spec.md §9.1): every declaration is a rule on the
     element's handle in the page sheet (`collectStyles` walks row templates, `$switch` cases and
     mixed children), and an inline copy would outweigh that rule's own `:hover` and `@media`
     blocks. The row sets the ones its rules read. */
  const variables = inlineStyleSources(def.style, styleHandleOf(def)).map(({ name, value }) =>
    isRefObject(value)
      ? `${name}: \${${mapRefToClientExpr(value.$ref)}}`
      : `${name}: ${mapRefsToLit(value)}`,
  );
  // An author's `attributes.style` joins them in the one `style` attribute, after them.
  let authorStyle = "";

  // Attributes object
  if (isNonNullObject(def.attributes)) {
    for (const [k, v] of Object.entries(def.attributes)) {
      // Written once above, merged with the style handle.
      if (mergesClass && k === "class") {
        continue;
      }
      if (variables.length > 0 && k.toLowerCase() === "style") {
        /* Never through the attribute helper: its `nothing` would take the variables off with the
           author's part. Lit renders `null` and `undefined` as "" inside a shared attribute. */
        if (isRefObject(v)) {
          authorStyle = `\${${mapRefToClientExpr(v.$ref)}}`;
        } else if (isString(v)) {
          authorStyle = isTemplateString(v) ? mapRefsToLit(v) : escapeHtml(v);
        }
        continue;
      }
      /* A bound value's type is not known until it is read, so the emitted helper decides it, and
         `nothing` takes the attribute off, as the element target does (spec.md §8.3). */
      if (isRefObject(v)) {
        attrs += ` ${k}="\${${ATTR_HELPER}('${k}', ${mapRefToClientExpr(v.$ref)}) ?? nothing}"`;
        continue;
      }
      if (isString(v) && isSingleExpression(v)) {
        attrs += ` ${k}="\${${ATTR_HELPER}('${k}', ${mapRefsToLit(v).slice(2, -1)}) ?? nothing}"`;
        continue;
      }
      if (isTemplateString(v)) {
        attrs += ` ${k}="${mapRefsToLit(v)}"`;
        continue;
      }
      /* A boolean is the attribute's PRESENCE or its text depending on the family its NAME puts it
         in — `booleanAttrValue` owns that judgement, and the static emitter in `shared.ts` and the
         runtime's `applyAttributes` both defer to it, so a prerendered page cannot change meaning
         as it hydrates (spec.md §8.3). Stringifying here emitted `open="false"`, which HTML reads
         by presence and therefore as an OPEN element: the author wrote "closed" and the page
         rendered open. */
      if (isBoolean(v)) {
        const text = booleanAttrValue(k, v);
        if (text !== null) {
          attrs += text === "" ? ` ${k}` : ` ${k}="${escapeHtml(text)}"`;
        }
        continue;
      }
      attrs += ` ${k}="${escapeHtml(String(v))}"`;
    }
  }

  if (variables.length > 0) {
    attrs += ` style="${[...variables, authorStyle].filter(Boolean).join("; ")}"`;
  }

  // Event handlers in map template
  for (const [prop, val] of Object.entries(def)) {
    if (!prop.startsWith("on") || prop === "observedAttributes") {
      continue;
    }
    refuseBodyWithSrc(`inline "${prop}" handler`, val);
    const eventName = prop.slice(2).toLowerCase();
    if (isRefObject(val)) {
      const key = refToBindingKey(val.$ref);
      attrs += ` @${eventName}=\${(e) => { state.$map = { item, index }; on.${key}(e); }}`;
    } else if (hasStructuredBody(val)) {
      const compiled = compileStatements(val.body, { eventParam: "e", statePrefix: "state" });
      attrs += ` @${eventName}=\${async (e) => { state.$map = { item, index }; ${bindRow(compiled)} }}`;
    } else if (isFunctionDef(val)) {
      /*
       * SAFETY: hasStructuredBody above took every statement-array body, so `body` is source text
       * or absent. An absent one (a `$src` function) reaches replaceAll and throws, as it always
       * has: a repeater handler is emitted inline and needs inline source.
       */
      const body = bareMapRefsToLit(val.body as string);
      /* Published like the sibling branches, so a body reads `state.$map`; with a declaration the
         body is built with the same list every tier uses and called `(state, e)`. The newline ends a
         last-line comment before the brace does. */
      const call = declaresParameters(val)
        ? `(${asyncPrefix(body)}(${handlerParamNames(val).join(", ")}) => { ${body}\n})(state, e);`
        : `${body}\n`;
      const prefix = declaresParameters(val) ? "" : asyncPrefix(body);
      attrs += ` @${eventName}=\${${prefix}(e) => { state.$map = { item, index }; ${call}}}`;
    } else if (isNonNullObject(val) && "$expression" in val) {
      /*
       * SAFETY: an `on*` member carrying `$expression` is a Shape 5 expression entry, whose
       * `$expression` the document schema defines as an expression node. Presence is all this
       * branch has ever tested; a malformed node is not filtered here but fails inside
       * compileExpression, as it did before.
       */
      const compiled = compileExpression(val.$expression as JxExpressionNode, {
        eventParam: "e",
        statePrefix: "state",
      });
      attrs += ` @${eventName}=\${(e) => { state.$map = { item, index }; ${bindRow(compiled)}; }}`;
    }
  }

  /* Every other property the row sets is bound as a property, as the element target and the
     runtime do (spec.md §8.1): the platform reflects the ones HTML reflects. */
  for (const [key, val] of Object.entries(def)) {
    if (
      RESERVED_KEYS.has(key) ||
      key.startsWith("$") ||
      key.startsWith("on") ||
      key === "tagName" ||
      key === "id" ||
      key === "className" ||
      key === "style" ||
      key === "children" ||
      key === "textContent" ||
      key === "innerHTML" ||
      key === "attributes"
    ) {
      continue;
    }
    if (isRefObject(val)) {
      attrs += ` ${litBoundProperty(def, key, mapRefToClientExpr(val.$ref))}`;
    } else if (isTemplateString(val)) {
      attrs += ` .${key}="${mapRefsToLit(val)}"`;
    } else {
      attrs += ` .${key}="\${${JSON.stringify(val)}}"`;
    }
  }

  /* A finished instance drawn into a lit region carries the stamp it has in the page, or the module
     the region's tag loads would draw it again from its state defaults (compiler.md §4.4). Not a
     shadow one: a cloned `<template shadowrootmode>` never becomes a root, so its module draws it. */
  if (def.$static && !String(def.innerHTML).startsWith("<template shadowrootmode")) {
    attrs += " data-jx-static";
  }

  /* A row can hold a component instance, whose children its slots redistribute; a child part
     there ends at a guard rather than at a sibling that may move (`LIT_PART_GUARD`). */
  const guard = tag.includes("-") ? LIT_PART_GUARD : "";

  // Inner content
  let inner = "";
  if (def.$switch) {
    // A switch in a lit region renders its lookup as the element's content, a template hole.
    const discriminant = isRefObject(def.$switch)
      ? mapRefToClientExpr(def.$switch.$ref)
      : `\`${mapRefsToLit(String(def.$switch))}\``;
    inner = `\${${emitSwitchLookup(def, discriminant, inPre, true)}}`;
  } else if (def.textContent !== undefined) {
    const tc = String(def.textContent);
    if (isTemplateString(tc)) {
      inner = `${mapRefsToLit(tc)}${guard}`;
    } else if (isRefObject(def.textContent)) {
      /* Read as the expression the pointer names, the loop variable included. The binding key
         (`refToBindingKey`) is a name, and read as one it made `$map/item` the member
         `state.$map_item`, so a row bound to its own item rendered empty. */
      inner = `\${${mapRefToClientExpr(def.textContent.$ref)}}${guard}`;
    } else {
      inner = escapeHtml(tc);
    }
  } else if (def.innerHTML) {
    inner = mapRefsToLit(String(def.innerHTML));
  } else if (isMappedArray(def.children)) {
    // Legacy whole-children repeater nested inside a map template.
    inner = blockChildren([`${emitArrayHole(def.children)}${guard}`], {
      close: "\n    ",
      open: "\n      ",
      separator: "\n      ",
    });
  } else if (Array.isArray(def.children)) {
    const rendered = def.children.map((c) => {
      const text = emitChildLit(c, inPre);
      const isPart = isMappedArray(c) || (isString(c) && isTemplateString(c));
      return isPart ? `${text}${guard}` : text;
    });
    inner = blockChildren(rendered, {
      close: "\n    ",
      open: "\n      ",
      preformatted: inPre,
      separator: "\n      ",
    });
  }

  const voidTags = new Set(["input", "br", "hr", "img", "meta", "link"]);
  if (voidTags.has(tag)) {
    return `<${tag}${attrs}>`;
  }
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

/**
 * Emit one child of a lit template: a string text node, an array pseudo-element (expanded inline
 * via a `.map()` hole), or a nested element.
 *
 * @param {JxMutableNode | JsonPrimitive} c - A child slot as the document holds it
 * @param {boolean} [preformatted]
 * @returns {string}
 */
function emitChildLit(c: JxMutableNode | JsonPrimitive, preformatted = false): string {
  if (isString(c)) {
    return isTemplateString(c) ? mapRefsToLit(c) : escapeHtml(c);
  }
  if (isNumber(c) || isBoolean(c)) {
    return escapeHtml(String(c));
  }
  if (isMappedArray(c)) {
    return emitArrayHole(c);
  }
  return emitLitMapTemplate(c, preformatted);
}

/**
 * Emit a lit-html hole for a mapped array, expanding its template inline among sibling nodes
 * (wrapper-less).
 *
 * @param {RepeaterSlot} arrayDef
 * @returns {string}
 */
function emitArrayHole(arrayDef: RepeaterSlot): string {
  return `\${${emitClientList(arrayDef)}}`;
}

/**
 * The read of a list source (`items`, `filter` or `sort`): the loop variable for a `$map` pointer,
 * which is how a nested list reads its items off the row, and the null-tolerant state read for
 * anything else, since a `Request` or a server entry holds nothing until it answers.
 *
 * @param {string} ref
 * @returns {string}
 */
function listSourceRead(ref: string): string {
  return canonicalMapRef(ref).startsWith("$map/") ? mapRefToClientExpr(ref) : stateRead(ref);
}

/**
 * The expression a mapped array renders as, the one list emitter of this target: the whole-children
 * binding and a hole among siblings both call it (spec.md §10.3, §10.4, compiler.md §4.7).
 *
 * A keyed list goes through `__jxKeyed`, which shapes it, keys it and hands lit's `repeat()` a
 * snapshot. An unkeyed list is a `.map()`, over `__jxListItems(…)` when it filters or sorts and
 * over `items` as written when it declares neither, so a list compiled before either existed keeps
 * its bytes.
 *
 * @param {RepeaterSlot} arrayDef
 * @returns {string}
 */
function emitClientList(arrayDef: RepeaterSlot): string {
  refuseTemplateItems(arrayDef);
  const { items, filter, sort, key } = arrayDef;
  const keyed = isRefObject(key);
  const literal = JSON.stringify(items ?? []);
  let itemsExpr = keyed ? `${LIST_LITERAL_HELPER}(${JSON.stringify(literal)})` : literal;
  if (isRefObject(items)) {
    itemsExpr = listSourceRead(items.$ref);
  }
  const filterExpr = isRefObject(filter) ? listSourceRead(filter.$ref) : "undefined";
  const sortExpr = isRefObject(sort) ? listSourceRead(sort.$ref) : "undefined";
  const row = `(item, index) => ${litTag()}\`${guardRowHoles(emitLitMapTemplate(arrayDef.map))}\``;
  if (keyed) {
    const pointer = key.$ref;
    const args = [
      // Not `?? []`: a fresh array on every render would read as a new list and never settle.
      itemsExpr,
      filterExpr,
      sortExpr,
      JSON.stringify(keyPath(pointer)),
      JSON.stringify(pointer),
      row,
    ];
    return `${KEYED_LIST_HELPER}(${args.join(", ")})`;
  }
  if (isRefObject(filter) || isRefObject(sort)) {
    return `${LIST_ITEMS_HELPER}(${itemsExpr}, ${filterExpr}, ${sortExpr}).map(${row})`;
  }
  return `(${itemsExpr} ?? []).map(${row})`;
}

/**
 * Replace $map references: $map.item → item, $map.index → index
 *
 * @param {string} str
 * @returns {string}
 */
function mapRefsToLit(str: string) {
  return str.replaceAll("$map.", "");
}

/**
 * {@link mapRefsToLit} for a handler body, which also publishes `state.$map` before it runs: a bare
 * `$map.item` becomes the callback's `item`, and a `state.$map.item` the author wrote is left to
 * read the published context, rather than losing its `$map.` to `state.item`.
 *
 * @param body - The handler body source.
 */
function bareMapRefsToLit(body: string): string {
  return body.replaceAll(/(?<![\w$.])\$map\./gu, "");
}

// ─── JS module generation ─────────────────────────────────────────────────────

/**
 * @param {[string, any][]} stateEntries
 * @param {[string, string][]} computedEntries
 * @param {[string, string][]} bindEntries
 * @param {[string, any][]} onEntries
 * @param {Set<string>} stateCallables - Keys of callable string-body entries, assigned to `state`
 *   before the init blocks; their `on` entry delegates to that function.
 * @param {string[]} initBlocks
 * @param {string[]} serverCalls
 * @param {SrcImports} srcImports
 * @param {ClientCounter} counter
 * @param {string} _reactivitySrc
 * @returns {string}
 */
function emitClientModule(
  stateEntries: [string, JsonValue | undefined][],
  computedEntries: [string, string][],
  bindEntries: [string, string][],
  onEntries: [string, HandlerDef][],
  stateCallables: ReadonlySet<string>,
  initBlocks: string[],
  serverCalls: string[],
  srcImports: SrcImports,
  counter: ClientCounter,
  _reactivitySrc: string,
  rewriteSrc: ((specifier: string) => string) | undefined,
  clientClasses: ClientClasses,
  lists: MappedArrayFeatures,
  needsEffectCleanup: boolean,
  features: {
    builtInHelpers?: ReadonlySet<string>;
    needsRequestUrl?: boolean;
  },
) {
  const lines: string[] = [];
  const { needsLit, textParts } = counter;
  const needsComputed = computedEntries.length > 0;

  lines.push("// Generated by @jxsuite/compiler — do not edit manually");

  // Reactivity imports
  const reactivityImports = ["reactive", "effect"];
  if (needsComputed) {
    reactivityImports.push("computed");
  }
  // The keyed-list directive owns an effect it stops, and a snapshot the page's render reads.
  if (lists.keyed) {
    reactivityImports.push("stop", "shallowRef");
  }
  if (needsEffectCleanup) {
    reactivityImports.push("onEffectCleanup");
  }
  lines.push(`import { ${reactivityImports.join(", ")} } from '@vue/reactivity';`);

  // Lit-html imports (only when arrays are present)
  if (needsLit) {
    const names = [...litTagImports(), ...(lists.mapped ? ["noChange"] : []), "nothing", "render"];
    lines.push(`import { ${names.join(", ")} } from 'lit-html';`);
  }
  if (lists.keyed) {
    lines.push(...KEYED_LIST_IMPORTS);
  }

  // $src imports — bundleable specifiers (npm:…, ./relative) are rewritten to their /assets/
  // Bundle URL; the site build bundles them after all documents compile (spec.md §12).
  const src = emitSrcImports(srcImports, rewriteSrc);

  // State — reactive state
  /* The boolean-attribute rule, inlined because this module loads with `@vue/reactivity` and
     nothing else — see `attrHelperSource`. The hydration script below and the row templates call it. */
  lines.push(
    ...src.imports,
    ...clientClasses.imports,
    ...src.loaders,
    "",
    attrHelperSource(),
    bindingGuardSource(),
    ...(lists.mapped ? [rowGuardSource()] : []),
  );
  if (caseState?.needsLoader) {
    lines.push(caseLoaderSource());
  }
  if (counter.needsFormulaGuard) {
    lines.push(formulaGuardSource());
  }
  if (features.needsRequestUrl) {
    lines.push(requestUrlHelperSource());
  }
  lines.push(...(features.builtInHelpers ?? []));
  /* The list rules (compiler.md §4.7), carried only by a module whose document filters, sorts or
     keys a list. */
  if (lists.arranged || lists.keyed) {
    lines.push(listHelperSource());
  }
  if (lists.keyed) {
    lines.push(keyedListDirectiveSource());
  }
  if (serverCalls.length > 0) {
    lines.push("", serverCallHelperSource());
  }
  const waitsForClasses = clientClasses.entries.length > 0;
  if (waitsForClasses) {
    lines.push("", externalClassHelperSource(), "const _jxInstances = new Map();");
  }
  lines.push("", "const state = reactive({");
  for (const [key, val] of stateEntries) {
    /*
     * State keys come from the document, so `{"user.name": 1}` is legal input. Pasting one raw as
     * an identifier emitted `user.name: 1,` — a SyntaxError the build reported as a success.
     */
    lines.push(`  ${objectKey(key)}: ${JSON.stringify(val)},`);
  }
  lines.push("});", "");

  /* A callable string body is `state[key]` before any init block runs, so a `Request` URL, a
     computed or a template that calls `state.key(…)` finds it whatever the key order. */
  for (const [key, def] of onEntries) {
    if (stateCallables.has(key)) {
      lines.push(
        `${memberAccessor("state", key)} = ${def.async ? "async " : ""}(${def.args.join(", ")}) => { ${def.body}\n};`,
      );
    }
  }

  // Prototype init blocks (Request fetch, LocalStorage read, etc.)
  if (initBlocks.length > 0) {
    for (const block of initBlocks) {
      lines.push(block);
    }
    lines.push("");
  }

  // Computed signals on state
  if (computedEntries.length > 0) {
    for (const [key, expr] of computedEntries) {
      lines.push(`${memberAccessor("state", key)} = computed(${expr});`);
    }
    lines.push("");
  }

  // Server-function calls, after the computed block so a reference to a computed reads its value on
  // The first run
  if (serverCalls.length > 0) {
    for (const block of serverCalls) {
      lines.push(block);
    }
    lines.push("");
  }

  // Bind — DOM getters
  if (bindEntries.length > 0) {
    lines.push("const bind = {");
    for (const [key, expr] of bindEntries) {
      lines.push(`  ${objectKey(key)}: ${expr},`);
    }
    lines.push("};");
  } else {
    lines.push("const bind = {};");
  }
  lines.push("");

  // On — event handlers
  if (onEntries.length > 0) {
    lines.push("const on = {");
    for (const [key, def] of onEntries) {
      if (stateCallables.has(key)) {
        lines.push(`  ${objectKey(key)}: (e) => ${memberAccessor("state", key)}(state, e),`);
        continue;
      }
      // Every entry's list starts with `state`, and the event is the one argument after it.
      lines.push(
        `  ${objectKey(key)}: (e) => { const fn = ${def.async ? "async " : ""}(${def.args.join(", ")}) => { ${def.body}\n}; fn(state, e); },`,
      );
    }
    lines.push("};");
  } else {
    lines.push("const on = {};");
  }
  /* A binding that throws writes nothing and keeps listening (spec.md §6.1): the read is caught
     inside its own effect, so what it read before it threw stays tracked, and the bindings after it
     still run. */
  lines.push(
    "",
    "function __jxBind(key, write, empty) {",
    "  effect(() => {",
    "    let value;",
    "    try { value = bind[key](); } catch (e) {",
    "      __jxFail(key, key, e);",
    "      empty?.();",
    "      return;",
    "    }",
    "    __jxHeld.delete(key);",
    "    write(value);",
    "  });",
    "}",
    "",
    "function hydrate(root) {",
  );
  if (textParts) {
    /* Collected BEFORE the element pass, so a region lit renders during it is never walked. 128 is
       `NodeFilter.SHOW_COMMENT`, written as a literal so the module needs no further global. */
    lines.push(
      "  const texts = [];",
      "  const walker = document.createTreeWalker(root, 128);",
      "  while (walker.nextNode()) {",
      "    const c = walker.currentNode;",
      "    if (c.data.startsWith('jx-text:') && c.data.slice(8) in bind) { texts.push(c); }",
      "  }",
    );
  }
  lines.push(
    "  root.querySelectorAll('[data-bind]').forEach(el => {",
    "    [...el.attributes].forEach(a => {",
    "      if (a.name.startsWith(':')) {",
    "        const parts = a.name.slice(1).split('.');",
    "        const key = a.value;",
  );
  if (needsLit) {
    lines.push(
      "        if (parts[0] === 'render') {",
      "          __jxBind(key, (v) => { render(v, el); });",
      "        } else if (parts[0] === 'style') {",
    );
  } else {
    lines.push("        if (parts[0] === 'style') {");
  }
  lines.push(
    // The custom properties the element's rules read, each a `[name, value]` pair.
    "          __jxBind(key, (v) => { for (const [n, x] of v) el.style.setProperty(n, x == null ? '' : String(x)); });",
    "        } else if (parts[0] === 'prop' && parts.length > 1) {",
    "          const name = key;",
    "          const k = parts[1];",
    "          __jxBind(k, (v) => { el[name] = v; });",
    "        } else if (parts[0] === 'attr' && parts.length > 1) {",
    // A binding that flips back has to take the attribute WITH it: the element is being re-used, so
    // Anything left behind is the state the page just said it had left. Same decision as the
    // Runtime's `applyAttributes`, through the same inlined rule — see `attrHelperSource`.
    "          __jxBind(key, (v) => {",
    `            const _t = ${ATTR_HELPER}(parts[1], v);`,
    "            if (_t === null || _t === undefined) { el.removeAttribute(parts[1]); }",
    "            else { el.setAttribute(parts[1], _t); }",
    "          });",
    "        } else {",
    "          const prop = parts[0].replace(/-([a-z])/g, (_, c) => c.toUpperCase());",
    "          __jxBind(key, (v) => { el[prop] = v; });",
    "        }",
    "      } else if (a.name.startsWith('@')) {",
    "        el.addEventListener(a.name.slice(1), on[a.value]);",
    "      }",
    "    });",
    "  });",
  );
  if (textParts) {
    // The prerendered text node is reused; an empty prerender has none, so one is put there.
    lines.push(
      "  texts.forEach(c => {",
      "    const key = c.data.slice(8);",
      "    let text = c.nextSibling;",
      "    if (!text || text.nodeType !== 3) {",
      "      text = document.createTextNode('');",
      "      c.after(text);",
      "    }",
      "    __jxBind(key, (v) => { text.data = v; }, () => { text.data = ''; });",
      "  });",
    );
  }
  lines.push("}", "");
  if (waitsForClasses) {
    /* Hydration waits for the classes: a binding that reads a class's value
       (`${state.forecast.days.length}`) then reads the value, as it does under the interpreter,
       which awaits every class before it renders. The prerendered page stays on screen meanwhile. */
    lines.push(
      `await ${emitExternalClassResolution(clientClasses.entries, {
        indent: "",
        instances: "_jxInstances",
        statePrefix: "state",
      })};`,
    );
  }
  lines.push("hydrate(document);", "");

  return lines.join("\n");
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Lower a `$ref` to the JS expression that reads it inside a map callback, where a `$map` pointer
 * names the loop variable. Distinct from `refToBindingKey` below, which flattens `/` to `_` to name
 * a binding and would produce nonsense (`state.$map_item`) as an expression.
 *
 * @param {string} ref
 * @returns {string}
 */
function mapRefToClientExpr(ref: string) {
  return refExpression(ref, "state");
}

/**
 * The head state key of every `#/state/`, `parent#/` or bare `$ref` a component instance's `$props`
 * names, anywhere in the document: the keys whose handler entries a prop may deliver.
 *
 * @param {JxMutableNode | JsonPrimitive | undefined} node
 * @returns {Set<string>}
 */
function collectPropRefKeys(node: JxMutableNode | JsonPrimitive | undefined): Set<string> {
  const keys = new Set<string>();
  const pending: unknown[] = [node];
  while (pending.length > 0) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      const items: unknown[] = value;
      pending.push(...items);
    } else if (isNonNullObject(value)) {
      /* SAFETY: authored document JSON; only the members destructured here are read, each as the
         schema types it. */
      const { $props: props, cases, children, map } = value as JxMutableNode;
      if (isNonNullObject(props) && !Array.isArray(props)) {
        for (const prop of Object.values(props)) {
          const head = isRefObject(prop) ? propRefHead(prop.$ref) : undefined;
          if (head) {
            keys.add(head);
          }
        }
      }
      pending.push(children, map);
      if (isNonNullObject(cases) && !Array.isArray(cases)) {
        const branches: unknown[] = Object.values(cases);
        pending.push(...branches);
      }
    }
  }
  return keys;
}

/**
 * The head state key a prop's `$ref` reads, or `undefined` for a pointer that names no state entry
 * (`$map/`, `window#/`, `document#/` or another document).
 *
 * @param {string} written
 * @returns {string | undefined}
 */
function propRefHead(written: string): string | undefined {
  const ref = canonicalMapRef(written);
  let path = ref;
  if (ref.startsWith("#/state/")) {
    path = ref.slice("#/state/".length);
  } else if (ref.startsWith("parent#/")) {
    path = ref.slice("parent#/".length);
  } else if (ref.includes("#/") || ref.startsWith("$map/")) {
    return undefined;
  }
  return refSegments(path)[0];
}

/**
 * The read a `$ref` names, for a binding outside any row: a text, property or attribute binding, a
 * `$switch` discriminant and a repeater's `items`. A server entry or a `Request` is `null` until it
 * answers, so `#/state/contact/status` must read `state.contact?.status` rather than throw on the
 * first run, which inside the hydration loop would end it before any later binding or handler was
 * attached. The path is the ref's own, never its flattened binding key: `contact/status` is two
 * members, not `contact_status`.
 *
 * No loop variable is in scope here, so a `$map` pointer reads the iteration published on `state`.
 */
function stateRead(written: string) {
  const ref = canonicalMapRef(written);
  return ref.startsWith("$map/") ? refReader("state", ref) : refExpression(ref, "state");
}

/**
 * The `bind`/`on` map key for a ref. It is emitted both as an object-literal key and as a
 * `data-bind` attribute value, so it has to survive being a JavaScript identifier and an HTML
 * attribute at once. Stripping the `#/state/` prefix first keeps every pure-slash ref on the key it
 * already had — `#/state/user/name` is still `user_name` — so this fix changes no shipped output.
 *
 * @param {string} ref
 * @returns {string}
 */
function refToBindingKey(ref: string) {
  return refBindingKey(ref.startsWith("#/state/") ? ref.slice("#/state/".length) : ref);
}

/**
 * @param {Map<string, string>} bindings
 * @param {string} key
 * @param {string} ref
 */
function addRefBinding(bindings: Map<string, string>, key: string, ref: string) {
  if (bindings.has(key)) {
    return;
  }
  bindings.set(key, `() => ${stateRead(ref)}`);
}
