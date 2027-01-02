/**
 * Compile-element.js — Custom element compilation with lit-html
 *
 * Compiles Jx documents into self-registering custom element ES modules using @vue/reactivity for
 * state and lit-html for rendering.
 */

import { asyncPrefix } from "@jxsuite/schema/body-analysis";
import { joinChildren, padChildren } from "../child-separator.ts";
import { erasedDocument } from "../erased.ts";
import { wrapCaseDocument } from "../switch-cases.ts";
import {
  assertModuleScripts,
  qualifyScripts,
  withoutModuleScripts,
} from "@jxsuite/schema/document-scripts";
import {
  LIFECYCLE_KEYS,
  classifyFunctionEntries,
  declaresParameters,
  handlerParamNames,
} from "@jxsuite/schema/function-role";
import { RESERVED_KEYS, derivedStateKeys, formStateKeys } from "@jxsuite/runtime";
import {
  ATTR_HELPER,
  DEFAULT_LIT_HTML_SRC,
  DEFAULT_REACTIVITY_SRC,
  assertExpressionRules,
  assertNoCallCycles,
  attrHelperSource,
  requestNeedsUrlHelper,
  requestUrlHelperSource,
  caseLoaderSource,
  formulaGuardSource,
  hasCallableEntries,
  booleanAttrValue,
  definitionHasSlot,
  KEYED_LIST_HELPER,
  KEYED_LIST_IMPORTS,
  keyedListDirectiveSource,
  isComponentFullyStatic,
  keyPath,
  LIST_LITERAL_HELPER,
  LIST_ITEMS_HELPER,
  listHelperSource,
  mappedArrayFeatures,
  pageImportMap,
  readsBareState,
  refExpression,
  isSingleExpression,
  litBoundProperty,
  refuseTemplateItems,
  LIT_PART_GUARD,
  NATIVE_SETTER_HELPER,
  OBSERVED_ATTR_HELPER,
  PREFORMATTED_TAGS,
  PROP_SUPPLY_HELPER,
  propSupplyHelperSource,
  observedAttrHelperSource,
  collectClientClasses,
  emitExternalClassResolution,
  externalClassHelperSource,
  isClientExternalClass,
  refuseBuiltInCompilerTiming,
  observedAttributeNames,
  observedDefaultsSource,
  SLOT_CAPTURE_HELPER,
  SLOT_DISTRIBUTE_HELPER,
  FORM_ASSOCIATION_HELPER,
  formAssociationHelperSource,
  slotHelperSource,
  assignStyleHandles,
  authorClassValue,
  styleChildren,
  styleHandleOf,
  inlineStyleSources,
  writesMergedClass,
  compileExpression,
  compileOperandSource,
  compileStatements,
  emitFormulaFn,
  emitStatementsFn,
  collectFunctionImports,
  emitSrcImports,
  refuseBodyWithSrc,
  emitRequestFetch,
  emitServerCall,
  escapeHtml,
  buildComponentCSS,
  escapeStyleText,
  shadowSheetText,
  assertHandlersInScope,
  inheritProjectFormulas,
  isMutating,
  isPureTypeDef,
  rewriteState,
  serverCallHelperSource,
  tagNameToClassName,
  scriptCode,
  templateValueSource,
  bindRow,
  bindingGuardSource,
  guardRowHoles,
  rowGuardSource,
} from "../shared.ts";
import {
  childLitTag,
  emitLitModule,
  insideElement,
  litTag,
  litTagImports,
} from "./lit-namespace.ts";
import {
  hasStructuredBody,
  isExpressionDef,
  isBoolean,
  isFunctionDef,
  isMappedArray,
  isNamedFormulaDef,
  isNonNullObject,
  isNumber,
  isPrivateStateKey,
  isPrototypeDef,
  isRef,
  isServerFnDef,
  isServerRequestDef,
  isString,
  isTagExpression,
} from "@jxsuite/schema/guards";
import { isNativeDocumentPath, parseNativeDocument } from "@jxsuite/schema/jxn";
import { lowerBuiltInPrototype } from "./builtin-prototypes.ts";
import { resolveShadowMode } from "../shadow.ts";
import type { ToggleState } from "../shadow.ts";
import type { FormatRegistry } from "@jxsuite/schema/format-registry";
import { memberAccessor, objectKey } from "@jxsuite/runtime/pointer";
import type {
  JsonPrimitive,
  JxDocument,
  JxDocumentValue,
  JxElement,
  JxExpressionDef,
  JxExpressionNode,
  JxFunctionDef,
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

/**
 * A member of a node's `children` (or a `$switch` case) as a parsed document holds it: an element,
 * a text string, or — since the document is JSON — a number, boolean or `null`, rendered as text or
 * skipped.
 */
type LitChild = JxMutableNode | JsonPrimitive;

/**
 * The names the emitted class defines itself. A state key with one of these names still arrives
 * through `data-jx-props` and `props.*`, which write `this.state[key]`, but is neither merged from
 * a property nor given a forwarding accessor (compiler.md §4.4): reading `this.state` as a prop
 * would merge state into itself, and an accessor named `template` or `connectedCallback` would
 * replace the member the element runs on. The interpreter's element class has no such members, so
 * this is the compiled tier's one exception. A change that adds a public member to the emitted
 * class adds its name here.
 */
const ELEMENT_MEMBERS: ReadonlySet<string> = new Set([
  "state",
  "template",
  "constructor",
  "connectedCallback",
  "disconnectedCallback",
  "adoptedCallback",
  "attributeChangedCallback",
  "formResetCallback",
  "formDisabledCallback",
]);

/** Options accepted by compileElement. */
export interface CompileElementOptions {
  /** Resolve an `$elements` ref path to its emitted JS module path. */
  resolveElementPath?: (refPath: string, currentDir: string | null) => string;
  /**
   * Rewrite a Function-def `$src` specifier to its served URL (bundleable specifiers → their
   * `/assets/` bundle path). Receives the directory of the declaring document for relative
   * specifiers. Identity when omitted.
   */
  rewriteSrc?: (specifier: string, docDir: string | null) => string;
  $media?: Record<string, string>;
  formats?: FormatRegistry;
  basePath?: string | null;
  /** Project `defaults`, read for `defaults.shadow` (spec.md §16.6). */
  defaults?: ProjectConfig["defaults"];
  /**
   * The route prefix a `timing: "server"` entry posts to, deployment base included
   * (`serverRoutePrefix`). The call is written into the module and no later pass rewrites a module,
   * so the base has to be known when it is compiled. Handed to every `$elements` dependency too.
   */
  serverBaseUrl?: string;
  /**
   * The project root, when the component is compiled as part of a project. With it, an entry naming
   * its own document's script (`$src: "#client"`) reaches `rewriteSrc` qualified by the document's
   * project-relative path (spec.md §23.2), for every `$elements` dependency too. Without it such a
   * `$src` is emitted as written, and nothing can import it.
   */
  projectRoot?: string;
  /**
   * The project's `state`, when the component is compiled as part of a project. The component, and
   * every `$elements` dependency, inherits the pure named formulas it reads from it (spec.md
   * §13.4), each written into that component's own module. Without it a component is its own
   * document.
   */
  projectState?: Record<string, JxStateDefinition> | undefined;
  /**
   * Called with each document as it is read, the component's own and every `$elements`
   * dependency's, before anything is compiled from it. A site build resolves the document's
   * build-time external classes here (compiler.md §3), so the module is compiled from state that
   * already holds their values. `filePath` is `null` for a document passed as an object.
   */
  prepareDocument?: (doc: JxDocument, filePath: string | null) => Promise<void>;
  /**
   * The URL a `timing: "client"` external class's module is served at (compiler.md §3, §12), given
   * the entry, the directory of the document that declares it and that document's `imports`. Only a
   * site build has one; without it such an entry is a compile error.
   */
  resolveClass?: (
    def: JxPrototypeDef,
    docDir: string | null,
    imports: Record<string, string>,
  ) => string;
  /**
   * The URL of a shadow component's stylesheet, by tag, or `null` for a component whose sheet the
   * caller does not write (spec.md §16.6). A root the module attaches itself, for an instance no
   * prerender drew, links it, because the document's sheets cannot reach into the root. A result
   * opening with `./` or `../` is resolved against the module's own URL, which is how a pack names
   * the sibling it ships; anything else is linked as written. Without the option nothing is linked.
   * Read for every `$elements` dependency too, and never for a light-DOM component.
   */
  stylesheetHref?: (tagName: string) => string | null;
  /**
   * Compile the root document as the host of this external `$switch` case (spec.md §14.1): the
   * document is wrapped by `wrapCaseDocument` under this tag, and its `onMount` is called with the
   * scope alone, as the interpreter calls a case's.
   */
  caseTag?: string;
  /**
   * Applied to every document read from disk, the root and each `$elements` dependency, before
   * anything is compiled from it. A site build lowers each document's external `$switch` cases here
   * (`lowerExternalCases`). Must not mutate its input.
   */
  transformDocument?: (doc: JxDocument, filePath: string) => JxDocument;
  /**
   * Generated case tag to the module specifier (relative to the emitted module) that defines it. A
   * `$switch` case lowered to one of these tags loads its module the first time its key is active.
   */
  caseModules?: ReadonlyMap<string, string>;
  /**
   * For a caller that writes no stylesheet file: a shadow component with no `stylesheetHref` links
   * its sheet as a `data:` URL, so its root still has the rules (spec.md §9.1).
   */
  inlineShadowSheets?: boolean;
}

/**
 * The source of a stylesheet link's `href`: a module-relative reference resolved against the
 * module's own URL when it runs, anything else as a literal.
 */
function stylesheetHrefSource(href: string): string {
  const literal = JSON.stringify(href);
  return /^\.{1,2}\//u.test(href) ? `new URL(${literal}, import.meta.url).href` : literal;
}

/**
 * Compile a Jx custom element document to a JS module string.
 *
 * @param {string | JxDocument} sourcePath - Path to .json file or raw object
 * @param {CompileElementOptions} [opts]
 * @returns {Promise<{ files: ElementFile[] }>}
 */
export async function compileElement(
  sourcePath: string | JxDocument,
  opts: CompileElementOptions = {},
) {
  const { resolveElementPath, $media: optsMedia, formats } = opts;
  const files: ElementFile[] = [];
  const visited = new Set<string>();
  // What a shadow root's sheet is closed over: every definition compiled so far, dependencies first.
  const definitions = new Map<string, JxDocument>();
  const ownSheets = new Map<string, string>();
  const shadowTags = new Set<string>();
  // The root call is the first one, and the only one `caseTag` applies to.
  let rootPending = true;

  /**
   * @param {string | JxDocument} srcPath
   * @param {string | null} parentDir
   */
  async function processElement(srcPath: string | JxDocument, parentDir: string | null) {
    const isRoot = rootPending;
    rootPending = false;
    let doc: JxDocument;
    let filePath: string | null;
    if (isString(srcPath)) {
      const { readFileSync } = await import("node:fs");
      const { resolve } = await import("node:path");
      filePath = parentDir ? resolve(parentDir, srcPath) : resolve(srcPath);
      if (visited.has(filePath)) {
        return;
      }
      visited.add(filePath);
      if (isNativeDocumentPath(filePath)) {
        doc = parseNativeDocument(readFileSync(filePath, "utf8"), filePath);
      } else {
        const { extname } = await import("node:path");
        const ext = extname(filePath).toLowerCase();
        const entry = formats?.byExtension(ext, "parse");
        if (!entry) {
          const { unknownFormatError } = await import("../site/format-host.ts");
          throw unknownFormatError(filePath, ext);
        }
        doc = await entry.parseDocument(readFileSync(filePath, "utf8"));
      }
      // Function bodies as JavaScript before anything analyses them (spec.md §23.1).
      doc = erasedDocument(doc, filePath);
      if (opts.projectRoot !== undefined) {
        const { relative } = await import("node:path");
        const where = relative(opts.projectRoot, filePath);
        assertModuleScripts(doc, where);
        doc = qualifyScripts(doc, where);
      }
      // A module script is consumed, never emitted (spec.md §23.2).
      doc = withoutModuleScripts(doc);
      if (opts.transformDocument) {
        doc = opts.transformDocument(doc, filePath);
      }
    } else {
      doc = erasedDocument(srcPath, srcPath.tagName ?? "a component");
      filePath = null;
      if (doc.tagName && visited.has(doc.tagName)) {
        return;
      }
      if (doc.tagName) {
        visited.add(doc.tagName);
      }
    }

    const caseHost = isRoot && opts.caseTag !== undefined;
    if (caseHost) {
      doc = wrapCaseDocument(doc, opts.caseTag!);
    }

    await opts.prepareDocument?.(doc, filePath);

    const declaredState = doc.state ?? {};
    doc = inheritProjectFormulas(doc, opts.projectState);

    const { tagName } = doc;
    if (!tagName || !tagName.includes("-")) {
      throw new Error(`compileElement: tagName "${tagName}" must contain a hyphen`);
    }
    assertExpressionRules(doc);
    assertHandlersInScope(doc, opts.projectState);

    const { dirname: dn } = await import("node:path");
    const currentDir = filePath ? dn(filePath) : null;

    // Process $elements dependencies depth-first
    const elementImports: string[] = [];
    if (Array.isArray(doc.$elements)) {
      for (const elRef of doc.$elements) {
        const refPath = isRef(elRef) ? elRef.$ref : elRef;
        if (!isString(refPath)) {
          continue;
        }

        if (currentDir) {
          await processElement(refPath, currentDir);
        }

        /** @type {string} */
        const importPath = resolveElementPath
          ? resolveElementPath(refPath, currentDir)
          : refPath.replace(/\.(?:json|jxn)$/i, ".js");
        elementImports.push(importPath);
      }
    }

    const className = tagNameToClassName(tagName);
    if (optsMedia) {
      doc.$media = { ...optsMedia, ...doc.$media };
    }
    const { resolveClass, rewriteSrc } = opts;
    const classImports = doc.imports ?? {};
    const shadow = resolveShadowMode(doc, opts.defaults);
    const definition = doc;
    const sheet = () =>
      buildComponentCSS(tagName, definition.style, definition, definition.$media ?? {}, shadow);
    let href = opts.stylesheetHref?.(tagName) ?? null;
    if (opts.inlineShadowSheets) {
      definitions.set(tagName, doc);
      ownSheets.set(tagName, sheet());
      if (shadow !== null) {
        shadowTags.add(tagName);
        const text = shadowSheetText(tagName, definitions, ownSheets, shadowTags);
        href ??= `data:text/css,${encodeURIComponent(text)}`;
      }
    }
    const jsContent = emitElementModule(
      doc,
      className,
      elementImports,
      rewriteSrc ? (spec: string) => rewriteSrc(spec, currentDir) : undefined,
      shadow,
      opts.serverBaseUrl,
      Object.keys(doc.state ?? {}).filter((key) => !(key in declaredState)),
      resolveClass
        ? (def: JxPrototypeDef) => resolveClass(def, currentDir, classImports)
        : undefined,
      href,
      opts.caseModules,
      caseHost,
    );
    const outputPath = filePath ? filePath.replace(/\.(?:json|jxn)$/i, ".js") : `${tagName}.js`;
    files.push({ content: jsContent, path: outputPath, shadow: shadow !== null, sheet, tagName });
  }

  await processElement(sourcePath, opts.basePath ?? null);
  return { files };
}

/** One compiled element module, and the stylesheet its declarations are rules in (spec.md §9.1). */
export interface ElementFile {
  path: string;
  content: string;
  tagName: string;
  /** Whether the sheet belongs inside the element's shadow root rather than in the document. */
  shadow: boolean;
  sheet: () => string;
}

/** Options accepted by compileElementPage: the page shell's, plus everything compileElement takes. */
export interface CompileElementPageOptions extends CompileElementOptions {
  title?: string;
  reactivitySrc?: string;
  litHtmlSrc?: string;
  /** The build's whole import map, written in place of the two sources above (compiler.md §12). */
  runtimeImports?: Record<string, string>;
}

/**
 * Compile a Jx custom element document to a complete HTML page with an import map for CDN
 * dependencies.
 *
 * @param {string | JxDocument} sourcePath
 * @param {CompileElementPageOptions} [opts]
 * @returns {Promise<{
 *   html: string;
 *   files: { path: string; content: string; tagName: string }[];
 * }>}
 */
export async function compileElementPage(
  sourcePath: string | JxDocument,
  opts: CompileElementPageOptions = {},
) {
  const {
    title = "Jx App",
    reactivitySrc = DEFAULT_REACTIVITY_SRC,
    litHtmlSrc = DEFAULT_LIT_HTML_SRC,
  } = opts;

  const result = await compileElement(sourcePath, { ...opts, inlineShadowSheets: true });
  const root = result.files.at(-1);
  if (!root) {
    throw new Error("compileElementPage: no element modules were produced");
  }

  const { basename } = await import("node:path");
  const rootScript = basename(root.path);
  const sheets = result.files
    .filter((file) => !file.shadow)
    .map((file) => file.sheet())
    .join("");
  const styleBlock = sheets === "" ? "" : `\n  <style>\n${escapeStyleText(sheets)}  </style>`;

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  ${pageImportMap({ litHtmlSrc, reactivitySrc, runtimeImports: opts.runtimeImports })}${styleBlock}
</head>
<body>
  <${root.tagName}></${root.tagName}>
  <script type="module" src="./${rootScript}"></script>
</body>
</html>`;

  return { files: result.files, html: htmlContent };
}

// ─── Element code generation helpers ──────────────────────────────────────────

/**
 * Extract the initial value for a state entry to use in reactive({}). Bug fix: expanded signals
 * like { type, default, description } now correctly extract the `default` value instead of dumping
 * the whole object.
 *
 * @param {JxStateDefinition} def
 * @returns {string | undefined}
 */
function extractInitialValue(def: JxStateDefinition) {
  if (!isNonNullObject(def) || Array.isArray(def)) {
    return JSON.stringify(def);
  }
  // Expanded signal with explicit default
  if ("default" in def) {
    return JSON.stringify(def.default);
  }
  // Pure schema-only type definitions — skip (no runtime value)
  if (isPureTypeDef(def)) {
    return; // Caller should skip this entry
  }
  // A `Request` holds nothing until it is fetched
  if (def.$prototype === "Request") {
    return "null";
  }
  // A `timing: "client"` external class holds nothing until its class resolves (compiler.md §3)
  if (isClientExternalClass(def)) {
    return "null";
  }
  // A `timing: "server"` entry holds nothing until the site worker's route answers (§6.1)
  if (isServerFnDef(def)) {
    return "null";
  }
  // Plain object → treat as initial state value
  return JSON.stringify(def);
}

/**
 * Generate a complete ES module string for a custom element.
 *
 * @param {JxDocument} doc
 * @param {string} className
 * @param {string[]} elementImports
 * @returns {string}
 */
export function emitElementModule(
  doc: JxDocument,
  className: string,
  elementImports: string[],
  rewriteSrc?: (specifier: string) => string,
  shadow: ToggleState | null = null,
  serverBaseUrl = "/_jx/server",
  inherited: readonly string[] = [],
  resolveClass?: (def: JxPrototypeDef) => string,
  stylesheetHref: string | null = null,
  caseModules?: ReadonlyMap<string, string>,
  caseHost = false,
): string {
  const previous = caseState;
  caseState = { modules: caseModules ?? new Map(), needsLoader: false, warned: new Set() };
  try {
    const text = emitLitModule(() => {
      const emitted = emitElementModuleText(
        doc,
        className,
        elementImports,
        rewriteSrc,
        shadow,
        serverBaseUrl,
        inherited,
        resolveClass,
        stylesheetHref,
        caseHost,
      );
      const lit = ["render", ...litTagImports(), "nothing"].join(", ");
      return emitted.replace(LIT_IMPORT_MARKER, `import { ${lit}`);
    });
    return text.replace(CASE_LOADER_MARKER, caseState.needsLoader ? `\n${caseLoaderSource()}` : "");
  } finally {
    caseState = previous;
  }
}

/** Where a module that holds a lowered `$switch` case gets `_jxSwitch`, before any class uses it. */
const CASE_LOADER_MARKER = "\n// @jx-case-loader";

/** The start of the lit import: which tags it names is known once the template is written. */
const LIT_IMPORT_MARKER = "// @jx-lit-import";

/**
 * The external-case state of the module being emitted. `emitNodeInner` is reached through helpers
 * that take no options and the emitter is synchronous, so it is held here, set on entry to
 * {@link emitElementModule} and restored in `finally`.
 */
let caseState: {
  modules: ReadonlyMap<string, string>;
  needsLoader: boolean;
  warned: Set<string>;
} | null = null;

function emitElementModuleText(
  doc: JxDocument,
  className: string,
  elementImports: string[],
  rewriteSrc: ((specifier: string) => string) | undefined,
  shadow: ToggleState | null,
  serverBaseUrl: string,
  inherited: readonly string[],
  resolveClass: ((def: JxPrototypeDef) => string) | undefined,
  stylesheetHref: string | null,
  caseHost: boolean,
): string {
  const lines: string[] = ["// Generated by @jxsuite/compiler — do not edit manually"];

  if (doc.$id) {
    lines.push(`// Source: ${doc.$id}`);
  }

  for (const imp of elementImports) {
    lines.push(`import '${imp}';`);
  }

  // Collect $src imports from state entries before emitting other imports
  const defs = doc.state ?? {};
  for (const [key, def] of Object.entries(defs)) {
    refuseBuiltInCompilerTiming(key, def);
  }
  assertNoCallCycles(defs);
  const roles = classifyFunctionEntries(doc);
  const srcImports = emitSrcImports(collectFunctionImports(defs, roles), rewriteSrc);
  // Bundleable specifiers (npm:…, ./relative) are rewritten to their /assets/ bundle URL;
  // The site build bundles them after all documents compile (spec.md §12).
  lines.push(...srcImports.imports);

  /* `timing: "client"` external classes (compiler.md §3): each class module is imported here, and
     the instance constructs and resolves them before it first renders. Everything below that
     exists for them is emitted only when the document has one, so a document without a client
     class compiles to exactly the module it did before. */
  const clientClasses = collectClientClasses(defs, resolveClass);
  const waitsForClasses = clientClasses.entries.length > 0;
  lines.push(...clientClasses.imports);

  // `$prototype: "Request"` entries each get an auto-fetch effect in connectedCallback, plus the
  // Machinery to stop those effects again on disconnect, and the `onEffectCleanup` import follows the
  // Same rule. All are emitted only when one exists, so
  // Documents without a Request produce exactly the same module as before.
  const requestEntries = Object.entries(defs).flatMap(([key, def]): [string, JxPrototypeDef][] =>
    isPrototypeDef(def) && def.$prototype === "Request" && !isServerRequestDef(def)
      ? [[key, def]]
      : [],
  );

  // `timing: "server"` entries each call the site worker's route from connectedCallback, after the
  // Request fetches, and share one module-level helper that reads the response.
  const serverEntries = Object.entries(defs).flatMap(
    ([key, def]): [string, JxServerFnDef | JxServerRequestDef][] =>
      isServerFnDef(def) || isServerRequestDef(def) ? [[key, def]] : [],
  );

  /* What the document's lists need (compiler.md §4.7), decided before anything is emitted. A
     module with no filtered, sorted or keyed list carries none of it. */
  const lists = mappedArrayFeatures(doc);
  const reactivityNames = ["reactive", "computed", "effect", "stop"];
  if (lists.keyed) {
    reactivityNames.push("shallowRef");
  }
  // `onEffectCleanup` aborts a Request fetch on a re-run and on `stop()`; only an auto-fetch needs it.
  if (requestEntries.some(([, d]) => !d.manual)) {
    reactivityNames.push("onEffectCleanup");
  }
  lines.push(
    `import { ${reactivityNames.join(", ")} } from '@vue/reactivity';`,
    /* `nothing` is what REMOVES an attribute in a lit template, and it is the only way to express a
       false presence attribute: writing `open="false"` produces an OPEN <details>. See
       `attrHelperSource`. */
    `${LIT_IMPORT_MARKER}${lists.mapped ? ", noChange" : ""} } from 'lit-html';`,
    ...(lists.keyed ? KEYED_LIST_IMPORTS : []),
    attrHelperSource(),
    CASE_LOADER_MARKER.slice(1),
  );
  if (lists.mapped) {
    lines.push(bindingGuardSource(), rowGuardSource());
  }
  // Like the import above, the URL helper is emitted only when a Request needs it.
  if (requestEntries.some(([, d]) => requestNeedsUrlHelper(d))) {
    lines.push(requestUrlHelperSource());
  }
  /* The built-in data prototypes (spec.md §11.2): each starts as `null` in the state literal and the
     constructor gives it its value, once per instance, as the interpreter's scope does. */
  const builtIns = new Map(
    Object.entries(defs).flatMap(([key, def]) => {
      const lowered = isPrototypeDef(def) ? lowerBuiltInPrototype(key, def, "this.state") : null;
      return lowered ? [[key, lowered] as const] : [];
    }),
  );
  lines.push(...new Set([...builtIns.values()].flatMap((lowered) => lowered.helpers)));
  if (hasCallableEntries(defs)) {
    lines.push(formulaGuardSource());
  }
  if (lists.arranged || lists.keyed) {
    lines.push(listHelperSource());
  }
  if (lists.keyed) {
    lines.push(keyedListDirectiveSource());
  }

  /* The property bridge's key sets, taken from the DEFINITION (spec.md §13.2, §16.2). Not from
     `this.state`: a pure type definition (`{ "type": "string" }`) holds no value, so it is not in
     the reactive object until a prop sets it, and a membership test against state refused the most
     common way to declare a prop. `__jxProps` is what the two attribute sources accept; the
     bridged keys are those that can also be a property of the element. */
  const propKeys = Object.keys(defs).filter((key) => !isPrivateStateKey(key));
  const bridgedKeys = propKeys.filter((key) => !ELEMENT_MEMBERS.has(key));
  /* A fully static definition is also loaded where another instance of it is drawn client-side, and
     the instances the build finished carry no props to draw them again from. */
  const mayBeFinished = isComponentFullyStatic(doc);
  /* A later property write draws such an instance from scratch, its given children recovered from
     the brackets the build wrote (`keepsSlotBrackets`). */
  const mayRedraw = mayBeFinished && bridgedKeys.length > 0;
  /* An inherited project formula is in the scope and not in the element's interface (spec.md
     §13.4): it is bridged only on an instance that was given a prop of that name. */
  const inheritedKeys = bridgedKeys.filter((key) => inherited.includes(key));
  const tracksGiven = inheritedKeys.length > 0;
  lines.push(`const __jxProps = ${JSON.stringify(propKeys)};`);
  /* The bridged keys the scope DERIVES (spec.md §16.2): each gets a getter and no setter, from
     the verdict the interpreter reads, and is never merged from a property. */
  const derived = derivedStateKeys(doc, roles);
  const derivedKeys = bridgedKeys.filter((key) => derived.has(key));
  if (bridgedKeys.length > 0) {
    lines.push(`const __jxBridged = ${JSON.stringify(bridgedKeys)};`, propSupplyHelperSource());
  }
  if (derivedKeys.length > 0) {
    lines.push(`const __jxDerived = new Set(${JSON.stringify(derivedKeys)});`);
  }
  if (tracksGiven) {
    lines.push(`const __jxInherited = new Set(${JSON.stringify(inheritedKeys)});`);
  }
  /* Observed attributes (spec.md §16.5), emitted only when the definition declares any: the rule,
     the list the platform reads, and the observed keys' declared defaults. */
  const observed = observedAttributeNames(doc);
  if (observed.length > 0) {
    lines.push(
      observedAttrHelperSource(),
      `const __jxObserved = ${JSON.stringify(observed)};`,
      `const __jxObservedDefaults = () => ${observedDefaultsSource(doc)};`,
    );
  }
  if (serverEntries.length > 0) {
    lines.push(serverCallHelperSource());
  }
  if (waitsForClasses) {
    lines.push(externalClassHelperSource());
  }
  /* Light-DOM slot distribution, by the rule the interpreter applies (spec.md §8.5): only a module
     whose template draws a slot carries it, and a shadow component never does — its light children
     ARE the slotted content, and a real `<slot>` distributes them. */
  const hasSlot = shadow === null && definitionHasSlot(doc.children);
  if (hasSlot) {
    lines.push(slotHelperSource());
  }

  /* Form association (spec.md §16.11). Everything it adds is emitted only for a definition that
     declares `formAssociated: true`, so every other module is the one it was. */
  const formAssociated = doc.formAssociated === true;
  if (formAssociated) {
    lines.push(formAssociationHelperSource());
  }

  // `$lazy` entries load on their first call instead of with the page (spec.md §5.3 4d).
  lines.push(
    ...srcImports.loaders,
    "",
    `class ${className} extends HTMLElement {`,
    // One registry for every effect the element creates — render, dynamic host styles, Request
    // Auto-fetches. Calling an @vue/reactivity runner re-runs it, so teardown has to be `stop()`,
    // And a single list keeps every effect on the same lifecycle instead of leaking the ones nobody
    // Held a handle to.
    "  #effects = [];",
    "  #rendered = false;",
    ...(mayBeFinished ? ["  #finished = false;"] : []),
    /* The part lit's `render()` returns, kept by a module with a keyed list so the element can
       tell lit when its host leaves and returns: standalone `render()` never disconnects an
       `AsyncDirective` on its own, and the list's effect would keep a removed element subscribed
       to an array its parent owns. */
    ...(lists.keyed ? ["  #part = null;"] : []),
    ...(shadow === null ? [] : ["  #root = null;"]),
    /* The one `attachInternals()` an element may make, shared by a closed root's adoption and the
       form binding, and the binding itself. `undefined` is "not asked yet"; `null`, a platform
       with no `ElementInternals`, where the element is simply not associated. */
    ...(formAssociated ? ["  #internals;", "  #form = null;"] : []),
    /* A component with client classes draws in `#jxRender()`, once they have resolved: the
       instances by state key, the one resolution an instance ever starts, the connection a pending
       draw belongs to, and whether a draw has happened yet. */
    ...(waitsForClasses
      ? [
          "  #jxInstances = new Map();",
          "  #jxReady = null;",
          "  #jxConnection = 0;",
          "  #jxDrawn = false;",
        ]
      : []),
    "",
    ...(observed.length > 0
      ? ["  static get observedAttributes() { return __jxObserved; }", ""]
      : []),
    ...(formAssociated
      ? [
          "  static formAssociated = true;",
          "",
          "  #attach() {",
          "    if (this.#internals === undefined) {",
          "      this.#internals = typeof this.attachInternals === 'function' ? this.attachInternals() : null;",
          "    }",
          "    return this.#internals;",
          "  }",
          "",
        ]
      : []),
    // Constructor: build reactive state
    "  constructor() {",
    "    super();",
  );

  const stateEntries: [string, string][] = [];
  const computedEntries: [string, JxExpressionDef | JxFunctionDef][] = [];
  const functionEntries: [string, JxExpressionDef | JxFunctionDef][] = [];

  const formulaEntries: [string, JxExpressionDef][] = [];
  /** `"${…}"` state entries — computed, exactly as the runtime treats them. */
  const templateEntries: [string, string][] = [];
  for (const [key, def] of Object.entries(defs)) {
    if (isExpressionDef(def)) {
      if (isNamedFormulaDef(def)) {
        formulaEntries.push([key, def]);
      } else if (isMutating(def.$expression.operator)) {
        functionEntries.push([key, def]);
      } else {
        computedEntries.push([key, def]);
      }
    } else if (isFunctionDef(def)) {
      (roles.get(key) === "computed" ? computedEntries : functionEntries).push([key, def]);
    } else if (isString(def) && def.includes("${")) {
      /* A TEMPLATE STRING IS A COMPUTED, and the runtime has always said so — `runtime.ts`'s
         second state pass is `if (typeof def === "string" && def.includes("${")) state[key] =
         computed(() => evaluateTemplate(def, state))`, and `StateEntry`'s own schema description
         reads "string with ${} → computed". This branch did not exist, so the compiler fell
         through to `extractInitialValue` and emitted the template as a LITERAL.

         The consequence is the worst shape a bug can take: the same component behaved one way in
         Studio's canvas, which runs the runtime, and another way on the deployed site, which runs
         this. A real site's `$switch` discriminant (`imageKey: "${state.image ? 'set' : ''}"`)
         evaluated correctly in the editor and shipped as the literal text of its own expression,
         so the case never matched and the image silently never rendered in production. Found by
         building that site and reading the emitted component. */
      templateEntries.push([key, def]);
    } else {
      // Use extractInitialValue to get the correct initial value
      const initVal = builtIns.has(key) ? "null" : extractInitialValue(def);
      if (initVal !== undefined) {
        stateEntries.push([key, initVal]);
      }
    }
  }

  // Emit reactive({...}) with initial state values
  lines.push("    this.state = reactive({");
  for (const [key, initVal] of stateEntries) {
    /*
     * A state key is author data, not an identifier: `{"user.name": 1}` is a legal document, and
     * pasting it raw emitted `user.name: 1,` — a SyntaxError this build reported as a success.
     */
    lines.push(`      ${objectKey(key)}: ${initVal},`);
  }
  lines.push("    });");
  for (const [key, { computed, setup }] of builtIns) {
    if (computed !== undefined) {
      lines.push(`    ${memberAccessor("this.state", key)} = computed(${computed});`);
    }
    if (setup !== undefined) {
      // A document string is a JSON literal in `setup`, so no line break here is inside one.
      lines.push(...setup.split("\n").map((line) => `    ${line}`));
    }
  }

  // Emit functions: this.state.fnName = (state) => { body } or imported $src function
  for (const [key, def] of functionEntries) {
    lines.push("");
    if (isExpressionDef(def)) {
      const compiled = compileExpression(def.$expression, {
        eventParam: "e",
        statePrefix: "s",
      });
      lines.push(
        `    ${memberAccessor("this.state", key)} = (s, e) => { ${bindRow(compiled, "s")}; };`,
      );
    } else if (hasStructuredBody(def)) {
      // Structured body (spec §20) — statements compiled against this.state; dispatch target is
      // The component instance itself (WHATWG dispatchEvent on the custom element). A non-empty
      // `parameters` list lowers to a positional callable (spec.md §20.3), else a handler.
      const compiled = compileStatements(def.body, {
        dispatchTarget: "this",
        eventParam: "e",
        indent: "      ",
        statePrefix: "this.state",
      });
      if (Array.isArray(def.parameters) && def.parameters.length > 0) {
        lines.push(
          `    ${memberAccessor("this.state", key)} = ${emitStatementsFn(def, compiled)};`,
        );
      } else {
        /* A lifecycle hook takes no event: the host the element passes second never reaches a verb. */
        const lifecycle = LIFECYCLE_KEYS.has(key);
        lines.push(
          `    ${memberAccessor("this.state", key)} = ${lifecycle ? "async (s)" : "async (s, e)"} => {`,
          ...(lifecycle ? ["      const e = null;"] : []),
          bindRow(compiled, "this.state"),
          "    };",
        );
      }
    } else {
      /* One calling convention (spec.md §4.3, §5.3 4d): every event site and lifecycle call invokes
         `s.fn(s, e)`, so a string body is built with `state` first and its other declared names after
         it, which binds `state` by name and the event by position. A `$src` entry is its import,
         called as its call site calls it. Nothing here maps a name onto an argument. */
      const target = memberAccessor("this.state", key);
      if (def.$src) {
        lines.push(`    ${target} = ${key};`);
      } else {
        const body = isString(def.body) ? def.body : "";
        lines.push(
          `    ${target} = ${asyncPrefix(body)}(${handlerParamNames(def).join(", ")}) => {`,
          `      ${body}`,
          "    };",
        );
      }
    }
  }

  // Emit named formulas — scope callables mapping positional args onto declared parameters
  for (const [key, def] of formulaEntries) {
    lines.push("");
    const compiled = compileExpression(def.$expression, {
      eventParam: "e",
      statePrefix: "this.state",
    });
    lines.push(`    ${memberAccessor("this.state", key)} = ${emitFormulaFn(def, compiled)};`);
  }

  /* Emitted with the same `state.` → `this.state.` rewrite the inline-body path below uses. A
     single expression keeps its own type and anything else is a template literal, exactly as the
     runtime and the build-time scope evaluate it (spec.md §5.3), so a component reads the same
     value hydrated as it did prerendered. */
  for (const [key, template] of templateEntries) {
    const rewritten = rewriteState(template, "this.state", { code: false });
    const value = templateValueSource(rewritten);
    /* A template may hand the scope itself to a helper (`${state.applySelection(state)}`), which
       the interpreter binds as a parameter. Here it is declared for the computed that reads it. */
    lines.push(
      "",
      holesReadBareState(rewritten)
        ? `    ${memberAccessor("this.state", key)} = computed(() => { const state = this.state; return ${value}; });`
        : `    ${memberAccessor("this.state", key)} = computed(() => ${value});`,
    );
  }

  // Emit computed signals — $src or inline body
  for (const [key, def] of computedEntries) {
    lines.push("");
    if (isExpressionDef(def)) {
      const compiled = compileExpression(def.$expression, {
        eventParam: "e",
        statePrefix: "this.state",
      });
      lines.push(`    ${memberAccessor("this.state", key)} = computed(() => ${compiled});`);
    } else if (def.$src) {
      lines.push(`    ${memberAccessor("this.state", key)} = computed(() => ${key}(this.state));`);
    } else {
      const body = rewriteState(isString(def.body) ? def.body : "", "this.state");
      lines.push(
        `    ${memberAccessor("this.state", key)} = computed(${asyncPrefix(body)}() => {`,
        `      ${body}`,
        "    });",
      );
    }
  }

  /* Root-level handlers listen on the host (spec.md §16.1, §4.3). They have no node in the
     template, so the constructor attaches each to the element, lowered as a child's binding is. It
     runs once per instance, which is the once-only the interpreter gets from its initialized flag:
     no options, the element's own lifetime, never removed. The block keeps `s` out of the
     constructor's scope, where a `$src` import could share the name. */
  const listeners = hostHandlers(doc);
  if (listeners.length > 0) {
    lines.push("", "    {", "      const s = this.state;");
    for (const { type, source } of listeners) {
      lines.push(`      this.addEventListener(${JSON.stringify(type)}, ${source});`);
    }
    lines.push("    }");
  }

  lines.push("  }", ""); // End constructor

  /* Give the template's styled nodes the handles the component's sheet selects (spec.md §9.2).
     The sheet itself is `buildComponentCSS`'s; this walk makes the same traversal over this parse,
     so the two number the same nodes alike, and it builds no rule. */
  const handleCounter = { n: 0 };
  for (const child of styleChildren(doc)) {
    assignStyleHandles(child, handleCounter, doc.tagName ?? "jx");
  }

  // Subtrees a branching construct would otherwise repeat are lifted into `const _cN = html`…``
  // Declarations emitted inside `template()`, above the `return` — inside it, so they are rebuilt
  // Per render and read the same `s` the template does.
  const hoistScope = createHoistScope();
  /*
   * A component whose content is root-level `textContent` has no `children`, and emitLitChildren
   * returns "" for that — so the element rendered nothing, matching a prerender that dropped the
   * same shape. spec.md §17.2 recommends `textContent` whenever every child is a bare string.
   */
  const templateBody =
    !Array.isArray(doc.children) && doc.textContent !== undefined
      ? `      ${toLitTextContent(doc.textContent)}`
      : emitLitChildren(doc.children, doc.style, "      ", false, false, hoistScope);

  /* `state` on its own inside a template hole (a helper handed the scope) reads the same object
     `s` does; declared only for a template that names it. */
  const templateNamesState = [templateBody, ...hoistScope.decls].some((text) =>
    holesReadBareState(text),
  );
  lines.push(
    // Template method
    "  template() {",
    "    const s = this.state;",
    ...(templateNamesState ? ["    const state = s;"] : []),
    ...hoistScope.decls,
    "    return html`",
    templateBody,
    "    `;",
    "  }",
    "",
    ...(shadow === null
      ? []
      : [
          /*
           * The hydration contract. A declarative shadow root the parser already materialized
           * MUST be adopted rather than replaced — calling `attachShadow` over one throws, and
           * even where it did not, replacing it would discard the server-rendered markup this
           * whole feature exists to ship.
           *
           * An `open` root is on the element. A `closed` one is not, by definition, and
           * `ElementInternals` is the standard's only way back to it — which is why the two modes
           * need different code rather than a mode string in one call.
           */
          "  #renderRoot() {",
          "    if (this.#root) return this.#root;",
          shadow === "closed"
            ? formAssociated
              ? "    const _a = this.#attach()?.shadowRoot ?? null;"
              : "    const _a = this.attachInternals().shadowRoot;"
            : "    const _a = this.shadowRoot;",
          `    this.#root = _a ?? this.attachShadow({ mode: '${shadow}' });`,
          /* A root the parser made carries the link its prerender wrote. One attached here, for
             an instance a list, a `$switch` case or a script created, has none, and the
             document's sheets cannot reach in, so the module links the same sheet itself. */
          ...(stylesheetHref === null
            ? []
            : [
                "    if (!_a) this.#root.append(Object.assign(document.createElement('link'), " +
                  `{ rel: 'stylesheet', href: ${stylesheetHrefSource(stylesheetHref)} }));`,
              ]),
          "    return this.#root;",
          "  }",
          "",
        ]),
    // ConnectedCallback
    "  connectedCallback() {",
    /*
     * What happens to an instance ONCE is decided by this flag, read before anything else.
     * `connectedCallback` runs again each time the element is put back in a document (a list
     * reordered with `append`, a panel moved between containers), and `disconnectedCallback` only
     * stopped the effects: the tree lit drew is still there, and so is the part lit cached on the
     * container for it. Clearing the container a second time removed the nodes that part still
     * points at, so the render that followed updated a detached tree and the element stayed empty
     * for good. A second slot capture is wrong for its own reason: by then the host's children are
     * the component's own render, not what the author slotted. And a second property merge would
     * read the element's own accessors back into the state they forward to.
     */
    "    const _first = !this.#rendered;",
    "    this.#rendered = true;",
    ...(lists.keyed ? ["    this.#part?.setConnected(true);"] : []),
    ...(tracksGiven ? ["    const _given = new Set();"] : []),
    /*
     * Observed attributes already on the element, read first so that `$props` and a property a
     * parent set still win (spec.md §16.5), and on the first connection only: a re-insertion must
     * not put an attribute's value back over state a handler has changed since. A browser has
     * already delivered these through `attributeChangedCallback` when the element was created or
     * upgraded, so the read repeats it there; it is kept because it is the interpreter's shape,
     * and because it does not depend on that delivery.
     */
    ...(observed.length > 0
      ? [
          "    if (_first) {",
          "      const _d = __jxObservedDefaults();",
          "      for (const _a of __jxObserved) {",
          `        if (this.hasAttribute(_a)) ${OBSERVED_ATTR_HELPER}(this.state, _a, this.getAttribute(_a), _d);`,
          "      }",
          "    }",
        ]
      : []),
    /*
     * Each of the three absorption paths below skips a `#`-prefixed key: private state is not part
     * of the component's interface and is never settable through $props (spec.md §5.6). The two
     * attribute paths check at run time because they read keys that arrive with the instance — an
     * attribute payload, an attribute name — which the compiler cannot see; the property path reads
     * a list that never held one. The interpreter enforces the same rule in `runtime.ts`; the two
     * tiers agreeing is the point, since a document is authored against whichever runs.
     */
    // Read $props from data-jx-props attribute (set by compiler for pre-rendered instances)
    "    const _pa = this.getAttribute('data-jx-props');",
    "    if (_pa) {",
    "      try {",
    "        const _p = JSON.parse(_pa);",
    "        for (const [k, v] of Object.entries(_p)) {",
    "          if (k.startsWith('#')) continue;",
    tracksGiven
      ? "          if (__jxProps.includes(k)) { this.state[k] = v; _given.add(k); }"
      : "          if (__jxProps.includes(k)) this.state[k] = v;",
    "        }",
    "      } catch {}",
    "      this.removeAttribute('data-jx-props');",
    "    }",
    // Literal `props.*` attributes — the live-render mirror of the build-time lift in site-build.
    // String values only: HTML lowercases attribute names, so a state key must be lowercase to match.
    // Names are collected first because removing while iterating the live NamedNodeMap skips entries.
    "    const _pn = this.getAttributeNames().filter(n => n.startsWith('props.') && n.length > 6);",
    "    for (const _n of _pn) {",
    "      const _k = _n.slice(6);",
    "      if (_k.startsWith('#')) { this.removeAttribute(_n); continue; }",
    "      if (__jxProps.includes(_k)) {",
    "        this.state[_k] = this.getAttribute(_n);",
    ...(tracksGiven ? ["        _given.add(_k);"] : []),
    "        this.removeAttribute(_n);",
    "      }",
    "    }",
  );

  /* Read before the property bridge installs its accessors, which would count as supplied. */
  if (mayBeFinished) {
    /* Own properties only: the attributes a finished host carries are the build's own writing, a
       root attribute named after a prop included. */
    const supplied =
      bridgedKeys.length > 0 ? " && !__jxBridged.some((k) => Object.hasOwn(this, k))" : "";
    lines.push(`    if (_first) this.#finished = this.hasAttribute('data-jx-static')${supplied};`);
  }

  if (bridgedKeys.length > 0) {
    lines.push(
      /*
       * The property bridge (spec.md §13.2, §16.2), on the first connection only, as the
       * interpreter does it. First the merge: a property the instance genuinely carries, by the
       * supply rule, so a reflected name nobody set (`title` answering "") does not beat the
       * declared default, and a parent's `.title=`, which creates no own property, is not dropped.
       * Then the accessors, on the INSTANCE and after the merge: a write before connection made an
       * own property the merge has just read, and the accessor now replaces it. On the prototype it
       * would have put that early write straight into state, where the two attribute reads above
       * would then overwrite it, and a property is the source that wins.
       */
      "    if (_first) {",
      "      for (const _k of __jxBridged) {",
      // A derived key has no cell to merge into; the property a parent wrote is discarded below.
      ...(derivedKeys.length > 0 ? ["        if (__jxDerived.has(_k)) continue;"] : []),
      `        if (_k in this && this[_k] !== undefined && ${PROP_SUPPLY_HELPER}(this, _k)) {`,
      "          this.state[_k] = this[_k];",
      ...(tracksGiven ? ["          _given.add(_k);"] : []),
      "        }",
      "      }",
      "      for (const _k of __jxBridged) {",
      ...(tracksGiven ? ["        if (__jxInherited.has(_k) && !_given.has(_k)) continue;"] : []),
      // A derived key is read-only: a getter and no setter, as a read-only IDL attribute has.
      ...(derivedKeys.length > 0
        ? [
            "        if (__jxDerived.has(_k)) {",
            "          Object.defineProperty(this, _k, { configurable: true, get: () => this.state[_k] });",
            "          continue;",
            "        }",
          ]
        : []),
      // A name the platform owns keeps reflecting: its own setter runs first, then state.
      `        const _set = ${NATIVE_SETTER_HELPER}(this, _k);`,
      "        Object.defineProperty(this, _k, {",
      "          configurable: true,",
      "          get: () => this.state[_k],",
      mayRedraw
        ? "          set: (v) => { if (_set) _set.call(this, v); this.state[_k] = v; if (this.#finished) this.#redraw(); },"
        : "          set: (v) => { if (_set) _set.call(this, v); this.state[_k] = v; },",
      "        });",
      "      }",
      "    }",
    );
  }

  /* Before anything writes from state: a finished instance keeps what the build resolved against
     its own props, its host attributes and custom properties included. */
  if (mayBeFinished) {
    lines.push("    if (this.#finished) return;");
  }

  if (waitsForClasses) {
    lines.push(
      /*
       * The classes are constructed once per instance, after the merge above so a class reads the
       * props the instance arrived with, and the first draw waits for them: a template that reads
       * a class's value (`${state.forecast.days.length}`) sees the value, as it does under the
       * interpreter, which awaits every class before it renders. The prerendered markup stays in
       * place meanwhile. A draw belongs to the connection that asked for it: an instance removed
       * before its classes settle does not draw, and one put back draws once, for the connection
       * it now has.
       */
      `    this.#jxReady ??= ${emitExternalClassResolution(clientClasses.entries, {
        indent: "    ",
        instances: "this.#jxInstances",
        statePrefix: "this.state",
      })};`,
      "    const _c = ++this.#jxConnection;",
      "    this.#jxReady.then(() => {",
      "      if (_c === this.#jxConnection && this.isConnected) this.#jxRender();",
      "    });",
      "  }",
      "",
      /* Everything a connection does once its classes have resolved. `_first` is the first DRAW
         here, not the first connection: an instance removed and put back before its classes
         settled has connected twice and drawn nothing. */
      "  #jxRender() {",
      "    const _first = !this.#jxDrawn;",
      "    this.#jxDrawn = true;",
    );
  }

  // `$prototype: "Request"` entries fetch on connect — after the `$props`/property merge above, so
  // A template `url` interpolates the values the parent passed in rather than the initial ones.
  // Runners are collected so disconnectedCallback can stop them: a reactive URL would otherwise
  // Keep fetching after removal, and every re-insertion would stack another effect on top.
  for (const [key, def] of requestEntries) {
    lines.push(
      emitRequestFetch(key, def, {
        collect: "this.#effects",
        indent: "    ",
        statePrefix: "this.state",
        track: lists.mapped,
      }),
    );
  }
  // Last, so a `$ref` argument reads the props the parent delivered above, and an effect it starts
  // Joins the registry `disconnectedCallback` stops.
  for (const [key, def] of serverEntries) {
    lines.push(
      emitServerCall(key, def, {
        collect: "this.#effects",
        indent: "    ",
        serverBaseUrl,
        statePrefix: "this.state",
        track: lists.mapped,
      }),
    );
  }
  /* The definition's root `attributes`, written on the host (spec.md §16.1) after the props merge
     and before the render, as the interpreter's `applyAttributes(this, def.attributes)` is. */
  lines.push(...hostAttributeLines(doc));
  /* The host's reactive values, set as the custom properties the component sheet reads (spec.md
     §9.1), so the sheet's state blocks and breakpoints keep their say over each declaration. */
  const hostSources = inlineStyleSources(doc.style, doc.tagName, { host: "light" });
  if (hostSources.length > 0) {
    const writes = hostSources.map(({ name, value }) => {
      const write = (source: string) =>
        `      this.style.setProperty(${JSON.stringify(name)}, String(${source} ?? ""));`;
      if (isRef(value)) {
        return { line: write(refExpression(value.$ref, "this.state")), namesState: false };
      }
      const template = rewriteState(value, "this.state", { code: false });
      // A template may hand the scope itself to a helper, as a computed one may.
      return {
        line: write(templateValueSource(template)),
        namesState: holesReadBareState(template),
      };
    });
    lines.push(
      "    this.#effects.push(effect(() => {",
      ...(writes.some((write) => write.namesState) ? ["      const state = this.state;"] : []),
      ...writes.map((write) => write.line),
      "    }));",
    );
  }
  /*
   * The slot emulation is a light-DOM construction: capture the host's children, render over them,
   * then replace each literal `<slot>` with its group (spec.md §8.5). Inside a shadow root that
   * would be actively wrong — the light children ARE the slotted content and must stay in the
   * light tree, where a real `<slot>` distributes them. This is the single largest behavioural
   * difference between the two modes, and the reason shadow cannot be the default. Captured before
   * `data-jx-prerendered` goes and before the clear: a prerendered instance's children are its
   * markup, and capture recovers what the prerender placed from its brackets instead.
   */
  if (hasSlot) {
    lines.push(`    const _slotted = _first ? ${SLOT_CAPTURE_HELPER}(this) : null;`);
  }
  lines.push(
    "    if (this.hasAttribute('data-jx-prerendered')) {",
    "      this.removeAttribute('data-jx-prerendered');",
    "    }",
  );
  if (shadow === null) {
    lines.push(
      /*
       * `replaceChildren()`, not `innerHTML = ''`: identical semantics for clearing an element, and
       * it is not a DOM injection sink. The runtime made the same change for the same reason — a
       * write that was never injecting anything still costs a page a Trusted Types policy under
       * `require-trusted-types-for 'script'`, and this one is emitted into every light-DOM element
       * module a site ships.
       */
      "    if (_first) this.replaceChildren();",
      lists.keyed
        ? "    this.#effects.push(effect(() => { this.#part = render(this.template(), this); }));"
        : "    this.#effects.push(effect(() => render(this.template(), this)));",
    );
  } else {
    /*
     * Nothing clears the LIGHT DOM here: those children are the slotted content, and a real
     * `<slot>` distributes them.
     *
     * The shadow root is cleared, and for the same reason light mode clears `innerHTML`: lit
     * renders into a container by appending its own tree, so leaving the declarative markup in
     * place shows the component twice. A declarative shadow root is a first paint, not a
     * hydration target — Jx does not use lit-ssr's `hydrate`, and the light path discards its
     * prerender too.
     *
     * The stylesheet link is the one thing that survives: it is what styles this root, the
     * document's head cannot reach in here, and re-adding it would refetch it.
     */
    lines.push(
      "    const _root = this.#renderRoot();",
      "    if (_first) {",
      "      for (const _n of [..._root.childNodes]) {",
      "        if (!(_n.nodeType === 1 && _n.tagName === 'LINK')) _n.remove();",
      "      }",
      "    }",
      lists.keyed
        ? "    this.#effects.push(effect(() => { this.#part = render(this.template(), _root); }));"
        : "    this.#effects.push(effect(() => render(this.template(), _root)));",
    );
  }
  if (hasSlot) {
    // Once, after the first render: a slot a later render draws stays literal (spec.md §8.5).
    lines.push(`    if (_first) ${SLOT_DISTRIBUTE_HELPER}(this, _slotted);`);
  }
  if (formAssociated) {
    /* Bound once, after the first render, so the element's control is in its tree; the reactive
       half starts again on every connection, with effects `disconnectedCallback` stops. */
    lines.push(
      "    if (_first) {",
      "      const _i = this.#attach();",
      "      if (_i) {",
      `        this.#form = ${FORM_ASSOCIATION_HELPER}(this, _i, this.state, ${JSON.stringify(formStateKeys(doc))}, ` +
        `() => ${shadow === null ? "this" : "this.#renderRoot()"}, ${formValueSource(doc.formValue)}, ` +
        "(fn) => { this.#effects.push(effect(fn)); });",
      "      }",
      "    }",
      "    if (this.#form) this.#form.start();",
    );
  }
  lines.push(
    /* Lifecycle: onMount (spec.md §16.4), by the interpreter's contract. On a microtask after the
       render; with the scope and the HOST, and the host as its receiver, so a sidecar reaches the
       element it belongs to; and on the first connection only, like everything else that happens
       to an instance once. A parent's slot distribution moves a slotted element straight after it
       rendered, and a hook that ran per connection handed every slotted component its host twice. */
    "    if (_first && typeof this.state.onMount === 'function') {",
    /* A case host is not the case document's element, so its hook is called as the interpreter
       calls a case's: with the scope alone, and the scope as its receiver. */
    caseHost
      ? "      queueMicrotask(() => this.state.onMount(this.state));"
      : "      queueMicrotask(() => this.state.onMount.call(this, this.state, this));",
    "    }",
    "  }",
    "",
    /* A write reaches an instance whose markup was kept: from here it draws like any other. What
       the build knew about its other props is not in the element to recover. */
    ...(mayRedraw
      ? [
          "  #redraw() {",
          "    this.#finished = false;",
          "    this.removeAttribute('data-jx-static');",
          "    this.#rendered = false;",
          "    if (this.isConnected) this.connectedCallback();",
          "  }",
          "",
        ]
      : []),
    // DisconnectedCallback
    "  disconnectedCallback() {",
    ...(lists.keyed ? ["    this.#part?.setConnected(false);"] : []),
    "    for (const _e of this.#effects) { stop(_e); }",
    "    this.#effects.length = 0;",
    "    if (typeof this.state.onUnmount === 'function') { this.state.onUnmount(this.state); }",
    "  }",
  );
  if ("onAdopted" in defs) {
    lines.push(
      "",
      "  adoptedCallback() {",
      "    if (typeof this.state.onAdopted === 'function') { this.state.onAdopted(this.state); }",
      "  }",
    );
  }
  if (formAssociated) {
    lines.push(
      "",
      "  formResetCallback() { if (this.#form) this.#form.reset(); }",
      "",
      "  formDisabledCallback(disabled) { if (this.#form) this.#form.disabled(disabled); }",
    );
  }
  if (observed.length > 0) {
    lines.push(
      "",
      /* The constructor built the state, so unlike the interpreter this needs no state guard and
         hears a change made before connection too. */
      "  attributeChangedCallback(name, oldVal, newVal) {",
      "    if (oldVal === newVal) return;",
      `    ${OBSERVED_ATTR_HELPER}(this.state, name, newVal, __jxObservedDefaults());`,
      "  }",
    );
  }
  lines.push("}", "", `customElements.define('${doc.tagName}', ${className});`, "");

  return lines.join("\n");
}

/**
 * Declarations that must be emitted _beside_ a lit template rather than inside it.
 *
 * `emitLitNode` writes one template string, so a construct with N branches recursed once per branch
 * and wrote the whole subtree N times into the bundle — the authored document contains it once. A
 * scope collects `const _cN = html`…`;` declarations for subtrees that would otherwise repeat, and
 * the branches reference those instead.
 *
 * One scope per template body: `template()` has its own, and each map callback gets a fresh one
 * because its declarations close over that callback's `item`/`index`.
 */
interface HoistScope {
  decls: string[];
  byText: Map<string, string>;
}

/** A nested template of a list row guards its own holes, so one throw does not take all of it. */
function guardInRow(markup: string, inMap: boolean): string {
  return inMap ? guardRowHoles(markup) : markup;
}

function createHoistScope(): HoistScope {
  return { byText: new Map(), decls: [] };
}

/**
 * Hoist an emitted subtree into a `const` and return the `${_cN}` expression referencing it.
 * Identical subtrees collapse onto a single declaration.
 *
 * @param {HoistScope} scope
 * @param {string} text
 * @returns {string}
 */
function hoistSubtree(scope: HoistScope, text: string): string {
  // The same text is another template in another namespace.
  const template = `${litTag()}\`\n${text}\n    \``;
  const existing = scope.byText.get(template);
  if (existing) {
    return existing;
  }
  const name = `_c${scope.decls.length}`;
  scope.decls.push(`    const ${name} = ${template};`);
  const ref = `\${${name}}`;
  scope.byText.set(template, ref);
  return ref;
}

/**
 * Convert Jx children to lit-html template content.
 *
 * @param {JxMutableNode["children"]} children
 * @param {JxStyle | null | undefined} parentStyle
 * @param {string} indent
 * @param {boolean} [preformatted]
 * @returns {string}
 */
function emitLitChildren(
  children: JxMutableNode["children"],
  _parentStyle: JxStyle | null | undefined,
  indent: string,
  preformatted = false,
  inMap = false,
  scope: HoistScope | null = null,
  /** The children are an instance's, so each child part ends at a guard rather than a sibling. */
  guardParts = false,
) {
  if (!children) {
    return "";
  }

  const guard = guardParts ? LIT_PART_GUARD : "";

  // Legacy whole-children repeater: the array IS the children slot.
  if (isMappedArray(children)) {
    return `${emitMappedArray(children, indent)}${guard}`;
  }

  if (!Array.isArray(children)) {
    return "";
  }

  /* Mixed children: elements/text plus array pseudo-elements expanded inline among siblings. Among
     an instance's children, a child that emits a lit child part — a binding, a repeater, a chosen
     tag — is followed by a guard: distribution moves its neighbours, and a part that ended at one
     would clear its new parent on the next update (`LIT_PART_GUARD`). */
  return joinChildren(
    children.map((child) => {
      if (isMappedArray(child)) {
        return `${emitMappedArray(child, indent)}${guard}`;
      }
      const text = emitLitNode(child, preformatted ? "" : indent, preformatted, inMap, scope);
      const isPart =
        (isString(child) && child.includes("${")) ||
        (isNonNullObject(child) && isTagExpression(child.tagName));
      return isPart ? `${text}${guard}` : text;
    }),
    { lead: indent, preformatted, separator: "\n" },
  );
}

/**
 * @param {LitChild} def
 * @param {string} indent
 * @param {boolean} [preformatted]
 * @returns {string}
 */
function emitLitNode(
  def: LitChild,
  indent: string,
  preformatted = false,
  inMap = false,
  scope: HoistScope | null = null,
  /** Pre-emitted inner content, so a branching construct can share one subtree across branches. */
  innerOverride: string | null = null,
): string {
  // String children are text nodes
  if (isString(def)) {
    if (def.includes("${")) {
      return `${indent}${toLitTextContent(def)}`;
    }
    return `${indent}${escapeHtml(def)}`;
  }
  if (isNumber(def) || isBoolean(def)) {
    return `${indent}${escapeHtml(String(def))}`;
  }
  if (!isNonNullObject(def)) {
    return "";
  }

  /* A CHOSEN TAG BECOMES ONE TEMPLATE PER CANDIDATE, keyed by the discriminant — the same shape
     this function already emits for `$switch` twenty lines down, because it is the same problem:
     lit cannot bind a tag name, and the alternative (`lit-html/static.js`'s `unsafeStatic`) is an
     HTML-injection primitive with an unbounded template cache, deliberately avoided in this repo.

     The candidates are literal `TagName`s by schema, so this terminates and every branch is a legal
     element. The subtree is written once in the DOCUMENT, and — since the hoist scope below lifts it
     into a single `const` the branches share — once in the BUNDLE too. */
  if (isTagExpression(def.tagName)) {
    const expression = def.tagName.$expression;
    // The same two shapes `$switch` accepts: a pointer, or an expression node.
    // `compileOperandSource` — the compiler's counterpart to the runtime's `evaluateOperand`, so
    // Both sides read the discriminant the same way.
    const discriminant = compileOperandSource(expression.target, {
      eventParam: "e",
      statePrefix: "s",
    });
    const branches: [string | boolean, string][] =
      expression.operator === "?:"
        ? [
            [true, expression.value],
            [false, expression.initial],
          ]
        : [...Object.entries(expression.cases), ["__default__", expression.default]];
    // The inner content is identical across candidates — only the tag differs — so it is emitted
    // Once and every branch references it. Skipped when the candidates disagree about being
    // Preformatted, because `white-space` decides how the subtree itself is indented.
    const candidateTags = branches.map(([, candidate]) => candidate);
    const sharedPre = candidateTags.map((t) => preformatted || PREFORMATTED_TAGS.has(t));
    let innerRef: string | null = null;
    const [firstTag = "div"] = candidateTags;
    // Nor is it shared when they disagree about the namespace it is in.
    const sameNamespace = candidateTags.every((t) => childLitTag(t) === childLitTag(firstTag));
    if (scope && sameNamespace && sharedPre.every((p) => p === sharedPre[0])) {
      innerRef = insideElement(firstTag, () => {
        const sharedInner = emitNodeInner(
          def,
          `${indent}  `,
          sharedPre[0] === true,
          inMap,
          scope,
          candidateTags.some((t) => t.includes("-")),
        );
        return sharedInner.trim() === ""
          ? null
          : hoistSubtree(scope, guardInRow(sharedInner, inMap));
      });
    }
    const rendered: [string | boolean, string][] = branches.map(([key, candidate]) => {
      const asLiteral = { ...def, tagName: candidate };
      return [key, emitLitNode(asLiteral, `${indent}  `, preformatted, inMap, scope, innerRef)];
    });
    if (expression.operator === "?:") {
      const yes = guardInRow(rendered[0]![1], inMap);
      const no = guardInRow(rendered[1]![1], inMap);
      return `${indent}\${${discriminant}
  ? ${litTag()}\`
${yes}
  \`
  : ${litTag()}\`
${no}
  \`}`;
    }
    const entries = rendered.flatMap(([key, text]) =>
      key === "__default__"
        ? []
        : [`  ${JSON.stringify(key)}: ${litTag()}\`\n${guardInRow(text, inMap)}\n  \``],
    );
    const [, fallback] = rendered.at(-1)!;
    return (
      `${indent}${"$"}{{\n${entries.join(",\n")}\n}` +
      `[String(${discriminant})] ?? ${litTag()}\`\n${guardInRow(fallback, inMap)}\n\`}`
    );
  }

  const tag = def.tagName ?? "div";
  // `white-space` inherits, so once inside a <pre> the whole subtree stays whitespace-significant.
  const inPre = preformatted || PREFORMATTED_TAGS.has(tag);

  const parts: string[] = [];

  const classAttr = litClassAttr(def, toLitExpr, refToExpr);
  const styleStr = emitStyleString(def.style, styleHandleOf(def), def.attributes);

  parts.push(...attributeParts(def.attributes, classAttr !== null, styleStr !== ""));

  // `id`/`className` take the same template rewriting as every other attribute — inside a map
  // These routinely carry `${$map.item…}`/`${$map.index}`, which emitMappedArray already rewrites
  // On the map root but nothing rewrote on its descendants.
  if (def.id) {
    parts.push(`id="${toLitExpr(String(def.id))}"`);
  }
  if (classAttr !== null) {
    parts.push(classAttr);
  }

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

    if (isBoundRef(val)) {
      parts.push(litBoundProperty(def, key, refToExpr(val.$ref)));
    } else if (isString(val) && val.includes("${")) {
      parts.push(`.${key}="${toLitExpr(val)}"`);
    } else {
      // A literal IDL value (`value: "a"`, `checked: true`) is still a property the author asked
      // For. Without this branch it was dropped outright — including every `${…}` a build-time map
      // Expansion had already resolved to a constant, which is how an unrolled `<option>` lost its
      // Value and fell back to using its own label as its key.
      parts.push(`.${key}="\${${JSON.stringify(val)}}"`);
    }
  }

  if (def.$props) {
    for (const [key, val] of Object.entries(def.$props)) {
      if (isBoundRef(val)) {
        parts.push(`.${key}="\${${refToExpr(val.$ref)}}"`);
      } else if (isString(val) && val.includes("${")) {
        // A template value is a binding, not text. JSON-quoting it emitted the template's own source
        // As the prop value (`.label="${"${state.x}"}"`), so the component received the literal
        // String `${state.x}` forever.
        parts.push(`.${key}="${toLitExpr(val)}"`);
      } else {
        parts.push(`.${key}="\${${JSON.stringify(val)}}"`);
      }
    }
  }

  // A handler bound inside a map publishes its iteration to state before running, matching the
  // Interpreter's child scope and the client target's handler wrapper. Bodies read it as
  // `state.$map.index` / `state.$map.item`.
  const mapCtx = inMap ? "s.$map = $map; " : "";
  for (const [key, val] of Object.entries(def)) {
    if (!key.startsWith("on") || key === "observedAttributes") {
      continue;
    }
    refuseBodyWithSrc(`inline "${key}" handler`, val);
    const eventName = key.slice(2).toLowerCase();
    const handler = handlerSource(val, mapCtx);
    if (handler !== null) {
      parts.push(`@${eventName}="\${${handler}}"`);
    }
  }

  if (styleStr) {
    parts.push(`style="${styleStr}"`);
  }

  const attrsStr = parts.length > 0 ? `\n${indent}  ${parts.join(`\n${indent}  `)}` : "";

  const selfClosing = new Set(["input", "br", "hr", "img", "meta", "link"]);
  if (selfClosing.has(tag)) {
    return `${indent}<${tag}${attrsStr}\n${indent}>`;
  }

  // A custom element's children are distributed into its slots, so their parts need guards.
  const inner =
    innerOverride ??
    insideElement(tag, () => emitNodeInner(def, indent, inPre, inMap, scope, tag.includes("-")));

  /* A `<slot>` is replaced after the first render, so no part may end at it or at its last child:
     one guard before the slot (where an adjacent part ends) and one before `</slot>` (where a last
     fallback binding ends, and which travels with the fallback when it is shown). */
  const guard = tag === "slot" ? LIT_PART_GUARD : "";

  // Inside a <pre>, the newline before `>` would land in the element's own text.
  return inPre
    ? `${guard}<${tag}${attrsStr}>${inner}${guard}</${tag}>`
    : `${indent}${guard}<${tag}${attrsStr}\n${indent}>${inner}${guard}</${tag}>`;
}

/**
 * Emit an element's inner content — the `$switch` lookup, text, raw HTML, or children.
 *
 * Split out of `emitLitNode` so a chosen `tagName` can emit it once and share it across candidates
 * instead of recursing into the same subtree per branch.
 *
 * @param {JxMutableNode} def
 * @param {string} indent
 * @param {boolean} inPre
 * @param {boolean} inMap
 * @param {HoistScope | null} scope
 * @returns {string}
 */
/** Warn, once per module, that an external case reached a target outside a site build. */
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

function emitNodeInner(
  def: JxMutableNode,
  indent: string,
  inPre: boolean,
  inMap: boolean,
  scope: HoistScope | null,
  /** `def` is a custom element, whose children are distributed: see `emitLitChildren`. */
  guardParts = false,
): string {
  if (def.$switch) {
    const switchRef = isRef(def.$switch) ? def.$switch.$ref : def.$switch;
    const switchExpr = refToExpr(switchRef);
    const rendered: [string, string][] = [];
    const modules: string[] = [];
    // A case value is document data, so a `null` or empty one can reach here and is skipped.
    for (const [key, caseDef] of Object.entries<LitChild>(def.cases ?? {})) {
      if (!caseDef) {
        continue;
      }
      if (isRef(caseDef)) {
        // Only a site build compiles an external case, by lowering it to a registered tag first.
        warnExternalCase(key, caseDef.$ref);
        continue;
      }
      rendered.push([key, emitLitNode(caseDef, `${indent}  `, false, inMap, scope)]);
      const specifier =
        isNonNullObject(caseDef) && isString(caseDef.tagName)
          ? caseState?.modules.get(caseDef.tagName)
          : undefined;
      if (specifier !== undefined) {
        modules.push(`${JSON.stringify(key)}: ${JSON.stringify(specifier)}`);
      }
    }
    // Cases that emit byte-identical subtrees share one hoisted `const` rather than repeating it
    // Once per case — the authored document names the subtree once (#126).
    const texts = rendered.map(([, text]) => text);
    const repeated = new Set(
      texts.filter((text, i) => texts.indexOf(text) !== i && text.trim() !== ""),
    );
    const caseEntries = rendered.map(([key, text]) => {
      const markup = guardInRow(text, inMap);
      const body = scope && repeated.has(text) ? hoistSubtree(scope, markup) : markup;
      return `  ${JSON.stringify(key)}: ${litTag()}\`\n${body}\n  \``;
    });
    if (modules.length > 0 && caseState) {
      caseState.needsLoader = true;
      return `\${_jxSwitch({\n${caseEntries.join(",\n")}\n}, {${modules.join(", ")}}, String(${switchExpr}))}`;
    }
    return `\${{\n${caseEntries.join(",\n")}\n}[${switchExpr}]}`;
  }
  if (def.textContent !== undefined) {
    // A script's code is not a template (spec.md §23.2): written as one string, its `${` stays text.
    const code = scriptCode(def);
    if (code !== null) {
      return `\${${JSON.stringify(code)}}`;
    }
    const text = toLitTextContent(def.textContent);
    const bound =
      isRef(def.textContent) || (isString(def.textContent) && def.textContent.includes("${"));
    return guardParts && bound ? `${text}${LIT_PART_GUARD}` : text;
  }
  if (def.innerHTML !== undefined) {
    return def.innerHTML;
  }
  if (def.children) {
    return inPre
      ? emitLitChildren(def.children, def.style, "", true, inMap, scope, guardParts)
      : padChildren(
          emitLitChildren(def.children, def.style, `${indent}  `, false, inMap, scope, guardParts),
          { close: `\n${indent}`, lead: `${indent}  `, open: "\n" },
        );
  }
  return "";
}

/**
 * @param {JxMappedArray} arrayDef
 * @param {string} indent
 * @returns {string}
 */
function emitMappedArray(arrayDef: JxMappedArray, indent: string) {
  /* A literal `items` is written into the module as JSON, as the client target writes it. A
     pointer that reads nothing is an empty list, as in the interpreter, not a `TypeError` thrown
     inside the render effect after the prerender has been cleared. */
  refuseTemplateItems(arrayDef);
  const keyed = isRef(arrayDef.key);
  const literal = JSON.stringify(Array.isArray(arrayDef.items) ? arrayDef.items : []);
  let itemsExpr = keyed ? `${LIST_LITERAL_HELPER}(${JSON.stringify(literal)})` : literal;
  if (isRef(arrayDef.items)) {
    /* A keyed list takes the read as it is: `__jxListItems` answers an empty list for a missing one,
       and a fresh `[]` on every render would read as a new list, which re-renders without end. */
    const read = refToExpr(arrayDef.items.$ref);
    itemsExpr = keyed ? read : `(${read} ?? [])`;
  }
  /* `filter` and `sort` are each a `$ref` to a callable (spec.md §10.3); anything else is ignored,
     as the interpreter ignores it. */
  const filterExpr = isRef(arrayDef.filter) ? refToExpr(arrayDef.filter.$ref) : "undefined";
  const sortExpr = isRef(arrayDef.sort) ? refToExpr(arrayDef.sort.$ref) : "undefined";
  const arranged = isRef(arrayDef.filter) || isRef(arrayDef.sort);
  const mapDef = arrayDef.map;

  if (!mapDef) {
    return "";
  }

  const tag = mapDef.tagName ?? "div";
  const parts: string[] = [];

  // The map root gets the same attribute treatment as any other element (emitLitNode above);
  // `${item…}`/`${index…}` templates resolve against the map callback's own parameters.
  const classAttr = litClassAttr(mapDef, toLitExpr, refToExpr);
  const styleStr = emitStyleString(mapDef.style, styleHandleOf(mapDef), mapDef.attributes);
  parts.push(...attributeParts(mapDef.attributes, classAttr !== null, styleStr !== ""));

  if (mapDef.id) {
    parts.push(`id="${toLitExpr(String(mapDef.id))}"`);
  }
  if (classAttr !== null) {
    parts.push(classAttr);
  }

  // IDL properties (`value`, `checked`, `selected`, …) go straight on the element, exactly as they
  // Do outside a map (emitLitNode above). Without this loop the map body silently dropped them, so
  // An `<option value="${$map.item.v}">` emitted no value at all and every option fell back to its
  // Own label — a change handler then received a display string instead of the key.
  for (const [key, val] of Object.entries(mapDef)) {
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

    if (isBoundRef(val)) {
      parts.push(litBoundProperty(mapDef, key, refToExpr(val.$ref)));
    } else if (isString(val) && val.includes("${")) {
      parts.push(`.${key}="${toLitExpr(val)}"`);
    } else {
      parts.push(`.${key}="\${${JSON.stringify(val)}}"`);
    }
  }

  if (mapDef.$props) {
    for (const [key, val] of Object.entries(mapDef.$props)) {
      if (isRef(val)) {
        parts.push(`.${key}="\${${refToExpr(val.$ref)}}"`);
      } else if (isString(val) && val.includes("${")) {
        // `$props: { label: "${$map.item.name}" }` is the ordinary way to pass per-item data to a
        // Component in a list; JSON-quoting it handed over the template source instead.
        parts.push(`.${key}="${toLitExpr(val)}"`);
      } else {
        parts.push(`.${key}="\${${JSON.stringify(val)}}"`);
      }
    }
  }

  if (styleStr) {
    parts.push(`style="${styleStr}"`);
  }

  for (const [key, val] of Object.entries(mapDef)) {
    if (!key.startsWith("on")) {
      continue;
    }
    refuseBodyWithSrc(`inline "${key}" handler`, val);
    const eventName = key.slice(2).toLowerCase();
    // A map root binds a handler as any other element does, with the iteration published.
    const handler = handlerSource(val, "s.$map = $map; ");
    if (handler !== null) {
      parts.push(`@${eventName}="\${${handler}}"`);
    }
  }

  const attrsStr = parts.length > 0 ? `\n${indent}    ${parts.join(`\n${indent}    `)}` : "";

  // The map body gets its own hoist scope: a subtree lifted out of a branch here closes over this
  // Callback's `item`/`index`, so its declaration belongs inside the callback, not in `template()`.
  const mapScope = createHoistScope();
  let inner = "";
  if (mapDef.textContent !== undefined) {
    inner = toLitTextContent(mapDef.textContent);
  } else if (mapDef.children) {
    const { children } = mapDef;
    inner = padChildren(
      insideElement(String(tag), () =>
        emitLitChildren(children, null, `${indent}      `, false, true, mapScope),
      ),
      { close: `\n${indent}    `, lead: `${indent}      `, open: "\n" },
    );
  }

  const markup = `\n${indent}  <${tag}${attrsStr}\n${indent}  >${inner}</${tag}>\n${indent}`;
  const body = `${litTag()}\`${guardRowHoles(markup)}\``;

  // `${$map.item…}` and `${$map.index}` are spec-sanctioned template forms: spec.md §6.6 names
  // `$map` alongside `item`/`index` as an iteration binding, and the interpreter passes it into the
  // Template evaluator as a real parameter. The compiled callback bound only `item`/`index`, so
  // Every such template survived into the module as a dead `$map` reference and threw at render.
  // Binding the same object here resolves every access form — `$map.item`, `$map?.item`,
  // `$map["item"]` — and nests correctly, since an inner map shadows the outer binding exactly as
  // The interpreter's child scope does. Emitted only when referenced, so output is otherwise
  // Unchanged.
  const prelude =
    (body.includes("$map") ? `const $map = { item, index }; ` : "") +
    mapScope.decls.map((d) => `${d.trim()} `).join("");
  const callback = prelude
    ? `(item, index) => { ${prelude}return ${body}; }`
    : `(item, index) => ${body}`;

  /* Three lowerings (spec.md §10.3, §10.4, compiler.md §4.7). A keyed list goes through the
     directive, which shapes it, keys it and hands lit's `repeat()` a snapshot. An unkeyed list has
     no identity but its position, which is what lit's own array rendering reconciles by, so it is a
     plain `.map()`, over `__jxListItems(…)` when it filters or sorts and over `items` as written when
     it declares neither, which is every list compiled before either existed. */
  if (isRef(arrayDef.key)) {
    const pointer = arrayDef.key.$ref;
    const args = [
      itemsExpr,
      filterExpr,
      sortExpr,
      JSON.stringify(keyPath(pointer)),
      JSON.stringify(pointer),
      callback,
    ];
    return `${indent}\${${KEYED_LIST_HELPER}(${args.join(", ")})}`;
  }
  const listExpr = arranged
    ? `${LIST_ITEMS_HELPER}(${itemsExpr}, ${filterExpr}, ${sortExpr})`
    : itemsExpr;
  return `${indent}\${${listExpr}.map(${callback})}`;
}

/**
 * An element's one `class` attribute for a lit template: the author's classes, then the style
 * handle (spec.md §9.2). `null` for an element with neither a handle nor a `className`, whose
 * `attributes.class` is then emitted by the attributes loop as it always was.
 *
 * @param {JxMutableNode | JxElement} def
 * @param {(template: string) => string} templ - Rewrites a string's `${…}` for the template
 * @param {(ref: string) => string} ref - Lowers a `$ref` to the expression that reads it
 * @returns {string | null}
 */
function litClassAttr(
  def: JxMutableNode | JxElement,
  templ: (template: string) => string,
  ref: (pointer: string) => string,
): string | null {
  if (!writesMergedClass(def)) {
    return null;
  }
  const author = authorClassValue(def);
  let authorText = "";
  if (isRef(author)) {
    authorText = `\${${ref(author.$ref)} ?? ""}`;
  } else if (isString(author)) {
    authorText = templ(author);
  } else if (isNumber(author)) {
    authorText = String(author);
  }
  const handle = styleHandleOf(def) ?? "";
  return `class="${[authorText, handle].filter((token) => token !== "").join(" ")}"`;
}

/**
 * Whether a document value binds through a non-empty `$ref` pointer. An empty pointer names no
 * state, so the emitters treat that object as a literal value rather than a binding.
 *
 * @param {JxDocumentValue | undefined} value
 * @returns {boolean}
 */
function isBoundRef(value: JxDocumentValue | undefined): value is JxRef {
  return isRef(value) && value.$ref !== "";
}

/**
 * Lower a `$ref` to the JS expression that reads it, with `s` as the `this.state` alias.
 *
 * @param {string} ref
 * @returns {string}
 */
function refToExpr(ref: string) {
  return refExpression(ref, "s");
}

/**
 * @param {string} str
 * @returns {string}
 */
function toLitExpr(str: string) {
  return rewriteState(str, "s", { code: false });
}

/**
 * An element's `attributes` as lit template parts, for a list's row as for any other element.
 *
 * Every branch answers the same question the runtime's `applyAttributes` answers, and must answer
 * it the same way or a prerendered page changes meaning as it hydrates (spec.md §8.3). A LITERAL
 * boolean is decided now; a BOUND value cannot be, because its resolved type is not known until the
 * effect runs, so it goes through the emitted helper, whose `null` becomes lit's `nothing` and
 * takes the attribute off, as a value that resolves to nothing does.
 *
 * @param {JxElement["attributes"]} attributes
 * @param {boolean} classWritten - The caller writes `class` itself, merged with the style handle
 * @param {boolean} styleWritten - The caller writes `style` itself, merged with the variables
 * @returns {string[]}
 */
function attributeParts(
  attributes: JxElement["attributes"],
  classWritten: boolean,
  styleWritten: boolean,
): string[] {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(attributes ?? {})) {
    if ((key === "class" && classWritten) || (key.toLowerCase() === "style" && styleWritten)) {
      continue;
    }
    if (isRef(val)) {
      parts.push(`${key}="\${${ATTR_HELPER}('${key}', ${refToExpr(val.$ref)}) ?? nothing}"`);
    } else if (isString(val) && isSingleExpression(val)) {
      parts.push(
        `${key}="\${${ATTR_HELPER}('${key}', ${toLitExpr(val).slice(2, -1)}) ?? nothing}"`,
      );
    } else if (isString(val) && val.includes("${")) {
      /* A template with literal text around it — `"page ${n}"` — is a string by construction, so
         there is no boolean to decide and wrapping it would only add a call. */
      parts.push(`${key}="${toLitExpr(val)}"`);
    } else if (isBoolean(val)) {
      const text = booleanAttrValue(key, val);
      if (text !== null) {
        parts.push(text === "" ? key : `${key}="${text}"`);
      }
    } else {
      parts.push(`${key}="${val}"`);
    }
  }
  return parts;
}

/**
 * Convert textContent value to lit-html text content. Bug fix: handles $ref objects, which
 * previously produced [object Object].
 *
 * @param {string | null | JxRef} value
 * @returns {string}
 */
function toLitTextContent(value: string | null | JxRef) {
  // Handle $ref objects → emit as lit expression
  if (isRef(value)) {
    return `\${${refToExpr(value.$ref)}}`;
  }
  // A date made from a field that is not there writes nothing (compiler.md §8.1).
  if (isString(value) && isSingleExpression(value) && value.includes("new Date(")) {
    return `\${String((${toLitExpr(value).slice(2, -1)}) ?? "").replace(/^Invalid Date$/, "")}`;
  }
  if (isString(value) && value.includes("${")) {
    return toLitExpr(value);
  }
  return String(value);
}

/**
 * Whether any `${…}` hole of emitted lit template text names `state` on its own ({@link
 * readsBareState}). Only the holes are read: the word in a template's literal text is text.
 *
 * @param {string} text - Emitted template source
 * @returns {boolean}
 */
function holesReadBareState(text: string): boolean {
  let depth = 0;
  let hole = "";
  for (let at = 0; at < text.length; at++) {
    const char = text.charAt(at);
    if (depth === 0) {
      if (char === "$" && text.charAt(at + 1) === "{") {
        depth = 1;
        hole = "";
        at += 1;
      }
      continue;
    }
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        if (readsBareState(hole)) {
          return true;
        }
        continue;
      }
    }
    hole += char;
  }
  return false;
}

/**
 * The arrow an `on*` value lowers to, in each of the spellings a handler has (spec.md §4.3), or
 * `null` for a value that is none of them. One lowering for every place a handler binds: a child's
 * `@event` binding, a map root's, and a listener on the host (spec.md §16.1), which says a root
 * handler attaches "exactly as they would to an element inside a document".
 *
 * @param {JxDocumentValue | undefined} val - The `on*` value as the document holds it
 * @param {string} mapCtx - The statement that publishes the iteration inside a map, or `""`
 * @returns {string | null}
 */
function handlerSource(val: JxDocumentValue | undefined, mapCtx: string): string | null {
  if (isBoundRef(val)) {
    const callee = refExpression(val.$ref, "s", { callee: true });
    return mapCtx ? `(e) => { ${mapCtx}${callee}(s, e); }` : `(e) => ${callee}(s, e)`;
  }
  if (isNonNullObject(val) && "$expression" in val) {
    /* SAFETY: an `on*` binding object carrying `$expression` is a declarative handler, and the
       document schema types that member as an expression node (spec.md §19). It is passed on
       unvalidated, exactly as authored, so a malformed node fails inside compileExpression. */
    const compiled = compileExpression(val.$expression as JxExpressionNode, {
      eventParam: "e",
      statePrefix: "s",
    });
    return `(e) => { ${mapCtx}${mapCtx ? bindRow(compiled, "s") : compiled}; }`;
  }
  if (isFunctionDef(val)) {
    const body = inlineHandlerBody(val);
    const inRow = mapCtx && hasStructuredBody(val) ? bindRow(body, "s") : body;
    return `${inlineHandlerPrefix(val)}(e) => { ${mapCtx}${inRow} }`;
  }
  return null;
}

/**
 * A definition's root-level event handlers (spec.md §16.1), as the listeners the constructor
 * attaches to the host: every root key that passes the interpreter's test (`bindDefinitionHandlers`
 * in `@jxsuite/runtime`: it starts with `on` and is not reserved) and holds a handler.
 *
 * @param {JxDocument} doc
 * @returns {{ type: string; source: string }[]}
 */
function hostHandlers(doc: JxDocument): { type: string; source: string }[] {
  const listeners: { type: string; source: string }[] = [];
  for (const [key, val] of Object.entries(doc)) {
    if (!key.startsWith("on") || RESERVED_KEYS.has(key)) {
      continue;
    }
    refuseBodyWithSrc(`root "${key}" handler`, val);
    const source = handlerSource(val, "");
    if (source !== null) {
      listeners.push({ source, type: key.slice(2).toLowerCase() });
    }
  }
  return listeners;
}

/**
 * The statements that write a definition's root `attributes` on the host (spec.md §16.1), by the
 * rule the interpreter's `applyAttributes` applies to them: a value that resolves to nothing takes
 * the attribute off, a boolean is presence or text by its attribute's family (spec.md §8.3), and
 * anything else is its string form. A literal is written once, on the first connection; a `$ref` or
 * a template is an effect, registered with the element's others so it stops when the host leaves.
 *
 * In `connectedCallback` and never the constructor: a custom element constructor must not add
 * attributes, and the values read state the props merge has just filled.
 *
 * @param {JxDocument} doc
 * @returns {string[]} Lines for `connectedCallback`, at its indentation
 */
function hostAttributeLines(doc: JxDocument): string[] {
  const lines: string[] = [];
  const write = (name: string, expr: string, namesState: boolean): string[] => [
    "    this.#effects.push(effect(() => {",
    namesState ? "      const s = this.state, state = s;" : "      const s = this.state;",
    `      const _v = ${ATTR_HELPER}(${name}, ${expr});`,
    `      if (_v === null || _v === undefined) this.removeAttribute(${name});`,
    `      else this.setAttribute(${name}, String(_v));`,
    "    }));",
  ];
  for (const [key, val] of Object.entries(doc.attributes ?? {})) {
    const name = JSON.stringify(key);
    if (isRef(val)) {
      lines.push(...write(name, refToExpr(val.$ref), false));
    } else if (isString(val) && isSingleExpression(val)) {
      const template = toLitExpr(val);
      lines.push(...write(name, template.slice(2, -1), holesReadBareState(template)));
    } else if (isString(val) && val.includes("${")) {
      const template = toLitExpr(val);
      lines.push(...write(name, `\`${template}\``, holesReadBareState(template)));
    } else if (isBoolean(val)) {
      const text = booleanAttrValue(key, val);
      if (text !== null) {
        lines.push(`    if (_first) this.setAttribute(${name}, ${JSON.stringify(text)});`);
      }
    } else if (isString(val) || isNumber(val)) {
      // A document is JSON, so anything else here (a `null`) names no attribute.
      lines.push(`    if (_first) this.setAttribute(${name}, ${JSON.stringify(String(val))});`);
    }
  }
  return lines;
}

/**
 * A definition's declared `formValue` (spec.md §16.11) as the source of the function the form
 * binding reads it through, or `null` when it declares none: a `$ref`, a `${…}` template, which
 * submits nothing while its expression throws, or a literal.
 *
 * @param {JxDocument["formValue"]} value
 * @returns {string}
 */
function formValueSource(value: JxDocument["formValue"]): string {
  if (value === undefined) {
    return "null";
  }
  if (isRef(value)) {
    return `() => { const s = this.state; return ${refToExpr(value.$ref)}; }`;
  }
  if (isString(value) && value.includes("${")) {
    const template = toLitExpr(value);
    const expr = isSingleExpression(value) ? template.slice(2, -1) : `\`${template}\``;
    return `() => { const s = this.state, state = s; try { return ${expr}; } catch { return null; } }`;
  }
  return `() => ${JSON.stringify(value)}`;
}

/**
 * What the arrow holding {@link inlineHandlerBody} is: `async` where the statements or the body it
 * holds await. A body with declared parameters is a function of its own, which says it itself.
 */
function inlineHandlerPrefix(def: JxFunctionDef) {
  if (hasStructuredBody(def)) {
    return "async ";
  }
  return declaresParameters(def) ? "" : asyncPrefix(isString(def.body) ? def.body : "");
}

/**
 * @param {import("@jxsuite/schema/types").JxFunctionDef} def
 * @returns {string}
 */
function inlineHandlerBody(def: JxFunctionDef) {
  if (hasStructuredBody(def)) {
    return compileStatements(def.body, {
      dispatchTarget: "e.currentTarget",
      eventParam: "e",
      statePrefix: "s",
    });
  }
  const body = isString(def.body) ? def.body : "";
  if (declaresParameters(def)) {
    /* The same list every tier builds a body with, called `(s, e)` like any other handler: `state`
       binds by name, the first other declared name is the event, and a declared `event` stops
       silently resolving to the deprecated `window.event` global. The newline ends a last-line
       comment before the brace does. */
    return `(${asyncPrefix(body)}(${handlerParamNames(def).join(", ")}) => { ${body}\n})(s, e);`;
  }
  return `${rewriteState(body, "s", { bare: true })}\n`;
}

/**
 * The `style` attribute of a template element: the custom properties its rules read, each set from
 * its live value (spec.md §9.1). Every declaration is a rule in the component's sheet. An author's
 * `attributes.style` joins them, after them, as `buildAttrs` writes it: a second `style` attribute
 * on one tag is one the parser discards.
 *
 * @param {JxStyle | null | undefined} styleDef
 * @param {string | undefined} key - The element's style handle
 * @param {JxElement["attributes"]} attributes
 * @returns {string} "" when the style holds nothing reactive, which leaves `attributes` to write it
 */
function emitStyleString(
  styleDef: JxStyle | null | undefined,
  key: string | undefined,
  attributes: JxElement["attributes"],
) {
  const variables = inlineStyleSources(styleDef, key).map(({ name, value }) =>
    isRef(value) ? `${name}: \${${refToExpr(value.$ref)}}` : `${name}: ${toLitExpr(value)}`,
  );
  if (variables.length === 0) {
    return "";
  }
  const authored = Object.entries(attributes ?? {}).find(([k]) => k.toLowerCase() === "style")?.[1];
  let text = "";
  if (isRef(authored)) {
    // `?? ""`: lit drops the whole attribute for `nothing`, and the variables with it.
    text = `\${${refToExpr(authored.$ref)} ?? ""}`;
  } else if (isString(authored) && isSingleExpression(authored)) {
    text = `\${(${toLitExpr(authored).slice(2, -1)}) ?? ""}`;
  } else if (isString(authored)) {
    text = authored.includes("${") ? toLitExpr(authored) : escapeHtml(authored);
  }
  return [...variables, text].filter(Boolean).join("; ");
}
