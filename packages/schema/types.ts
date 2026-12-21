import type { FromSchema } from "json-schema-to-ts";

import type { headEntrySchema } from "./defs/head-entry.schema";
import type { imageConfigSchema } from "./defs/image-config.schema";
import type { cemEventSchema, cemParameterSchema } from "./defs/cem.schema";
import type { projectConfigSchema } from "./defs/project-config.schema";
import type { refObjectSchema } from "./defs/ref-object.schema";
import type { styleObjectSchema } from "./defs/style-object.schema";
import type { elementDefSchema } from "./defs/element-def.schema";
import type { functionDefSchema } from "./defs/function-def.schema";
import type { externalClassDefSchema } from "./defs/external-class-def.schema";
import type { typedStateDefSchema } from "./defs/typed-state-def.schema";
import type { pureTypeDefSchema } from "./defs/pure-type-def.schema";
import type { expressionEntrySchema, expressionNodeSchema } from "./defs/expression-node.schema";
import type { defsMapSchema, stateEntrySchema, stateMapSchema } from "./defs/state-entry.schema";
import type {
  classConstructorDefSchema,
  classDefSchema,
  classFieldDefSchema,
  classMethodDefSchema,
  classParameterDefSchema,
} from "./defs/class-def.schema";

// ─── Strict Schema-Derived Types ────────────────────────────────────────────────
// These are the precise types derived from the JSON Schema defs via FromSchema.
// Use these when you need exact schema conformance (e.g., validation, serialization).

// oxlint-disable typescript/no-namespace, no-shadow -- type-only grouping of schema-derived types whose members intentionally mirror the loose top-level type names (Strict.ImageConfig vs ImageConfig); an ES module split would fragment the schema package's public surface
export namespace Strict {
  export type HeadEntry = FromSchema<typeof headEntrySchema>;
  export type ImageConfig = FromSchema<typeof imageConfigSchema>;
  export type CemParameter = FromSchema<typeof cemParameterSchema>;
  export type CemEvent = FromSchema<typeof cemEventSchema>;
  export type RefObject = FromSchema<typeof refObjectSchema>;
  export type Style = FromSchema<typeof styleObjectSchema>;
  export type Element = FromSchema<typeof elementDefSchema>;
  export type FunctionDef = FromSchema<typeof functionDefSchema>;
  export type ExternalClassDef = FromSchema<typeof externalClassDefSchema>;
  export type TypedStateDef = FromSchema<typeof typedStateDefSchema>;
  export type PureTypeDef = FromSchema<typeof pureTypeDefSchema>;
  export type ExpressionNode = FromSchema<typeof expressionNodeSchema>;
  export type ExpressionEntry = FromSchema<typeof expressionEntrySchema>;
  export type StateDefinition = FromSchema<typeof stateEntrySchema>;
  export type StateMap = FromSchema<typeof stateMapSchema>;
  export type DefsMap = FromSchema<typeof defsMapSchema>;
  export type ClassDef = FromSchema<typeof classDefSchema>;
  export type ClassFieldDef = FromSchema<typeof classFieldDefSchema>;
  export type ClassMethodDef = FromSchema<typeof classMethodDefSchema>;
  export type ClassParameterDef = FromSchema<typeof classParameterDefSchema>;
  export type ClassConstructorDef = FromSchema<typeof classConstructorDefSchema>;
  export type ProjectConfig = FromSchema<typeof projectConfigSchema>;
}
// oxlint-enable typescript/no-namespace, no-shadow

// ─── JSON Value Model ───────────────────────────────────────────────────────────
// Jx documents are JSON. These types describe what can actually appear in one,
// As opposed to `unknown` (nothing known) or `any` (checking disabled).

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

/**
 * What a Jx document object holds under a key its interface leaves open.
 *
 * Documents are JSON, so this is the JSON value space widened by the typed shapes this module's
 * declared keys use (an interface is never assignable to {@link JsonObject}). Each index signature
 * adds `undefined`, for a key an editor has cleared. Narrow it with the guards in
 * `@jxsuite/schema/guards`.
 */
export type JxDocumentValue =
  | JsonPrimitive
  | JxRef
  | JxExpressionNode
  | JxExpressionDef
  | JxStatement
  | CemParameter
  | CemEvent
  | JxFunctionDef
  | JxServerFnDef
  | JxPrototypeDef
  | JxStateObject
  | JxHeadEntry
  | JxStyle
  | JxElement
  | JxMutableNode
  | JxMappedArray
  | { $expression: JxTagExpression }
  | JxClassParamDef
  | JxClassFieldDef
  | JxClassCtorDef
  | JxClassMethodDef
  | JxClassDefs
  | ImageConfig
  | DeployConfig
  | HeadersConfig
  | ManifestConfig
  | SecurityTxtConfig
  | ServiceWorkerConfig
  | JxDocumentValue[]
  | { [key: string]: JxDocumentValue };

// ─── Binding Model ──────────────────────────────────────────────────────────────
// Any bindable position in a document holds either a literal value or a JSON
// Pointer reference into the reactive scope.

/**
 * A JSON Pointer reference into document state, e.g. `{ $ref: "#/state/count" }`. Every member is
 * JSON, but as an interface it has no implicit index signature, so it is not assignable to
 * `JsonObject`; {@link JxDocumentValue} names it for that reason.
 */
export interface JxRef {
  $ref: string;
}

/** A value that may be given literally or bound via `$ref`. */
export type Bindable<T> = T | JxRef;

// ─── Expression Model ───────────────────────────────────────────────────────────
// Declarative expressions: operator + target (+ value), with operands that are
// Pointers, literals, or nested expression nodes.

export type JxExpressionOperand =
  | JxRef
  | JxExpressionNode
  | string
  | number
  | boolean
  | null
  | JxExpressionOperand[]
  // Plain-object literal (e.g. an Intl options bag); $ref/operator shapes are the members above.
  | Record<string, JsonValue>;

export interface JxExpressionNode {
  operator: string;
  target: JxExpressionOperand;
  value?: JxExpressionOperand;
  initial?: JxExpressionOperand;
  /** `switch` only: matched discriminant value (string form) → result operand. */
  cases?: Record<string, JxExpressionOperand>;
  /** `switch` only: result operand when no case key matches. */
  default?: JxExpressionOperand;
}

/** A state entry (or event binding) whose value is computed from a declarative expression. */
export interface JxExpressionDef {
  $expression: JxExpressionNode;
  /**
   * Named-formula parameters (CEM convention, as on Function entries). Present ⇒ the entry is a
   * callable formula invoked via the `call` operator, with `$args/<name>` refs in its body.
   */
  parameters?: (string | CemParameter)[];
  [key: string]: JxDocumentValue | undefined;
}

// ─── State Definition Model ─────────────────────────────────────────────────────
// The shapes a `state` entry can take, mirroring the runtime's five-shape
// Detection algorithm in buildScope(). Use the guards in `@jxsuite/schema/guards`
// To discriminate.

// ─── Statement Model (spec §20) ─────────────────────────────────────────────────
// Structured function bodies: `body` as a statement array instead of opaque JS source,
// Mirroring ESTree's BlockStatement.body = Statement[].

/** An `{ if, then, else }` branch — the JSON Schema 2020-12 conditional keyword triple. */
export interface JxIfStatement {
  if: JxExpressionOperand;
  then: JxStatement[];
  else?: JxStatement[];
}

/** A `{ $switch, cases }` multiway branch in statement position (element-level convention). */
export interface JxSwitchStatement {
  $switch: JxExpressionOperand;
  cases: Record<string, JxStatement[]>;
  default?: JxStatement[];
}

/** A WHATWG `dispatchEvent` statement: emits a CustomEvent with CustomEventInit members. */
export interface JxDispatchStatement {
  dispatchEvent: string;
  detail?: JxExpressionOperand;
  bubbles?: boolean;
  composed?: boolean;
}

/**
 * One statement of a structured function body: a bare expression node in statement position
 * (mutation or `call`), a branch, a multiway branch, or an event dispatch.
 */
/** `{ stopPropagation: true }` — stop the handler's event at the current target (WHATWG DOM). */
export interface JxStopPropagationStatement {
  stopPropagation: true;
}

/** `{ preventDefault: true }` — cancel the handler's event's default action (WHATWG DOM). */
export interface JxPreventDefaultStatement {
  preventDefault: true;
}

export type JxStatement =
  | JxExpressionNode
  | JxIfStatement
  | JxSwitchStatement
  | JxDispatchStatement
  | JxStopPropagationStatement
  | JxPreventDefaultStatement;

/** A function declaration: inline `body` or external `$src`/`$export`. */
export interface JxFunctionDef {
  $prototype: "Function";
  /**
   * Inline function body: opaque JS source (the reactive scope is the implicit first parameter) or
   * a structured statement array (spec §20).
   */
  body?: string | JxStatement[];
  /** Parameters after the implicit scope parameter: bare names or CEM parameter objects. */
  parameters?: (string | CemParameter)[];
  /** Explicit function name; defaults to the state key. */
  name?: string;
  /** External module specifier; mutually exclusive with `body`. */
  $src?: string;
  /** Named export within `$src`; defaults to the state key. */
  $export?: string;
  /**
   * Load `$src` on first call rather than importing it with the module.
   *
   * The function returns a promise once lazy, so it may only be called — never bound as a computed
   * value. Meant for code most visitors never reach.
   */
  $lazy?: boolean;
  /** Legacy alias for `parameters` (bare names only). */
  arguments?: string[];
  timing?: FormatTiming;
  debounce?: number;
  emits?: CemEvent[];
  description?: string;
  deprecated?: string | boolean;
  [key: string]: JxDocumentValue | undefined;
}

/** A `timing: "server"` function proxy — executed server-side, no `$prototype`. */
export interface JxServerFnDef {
  timing: "server";
  $src: string;
  $export: string;
  parameters?: (string | CemParameter)[];
  /** Named arguments forwarded to the server function: literals or `$ref` bindings. */
  arguments?: Record<string, JsonValue>;
  debounce?: number;
  [key: string]: JxDocumentValue | undefined;
}

/**
 * A `$prototype: "Request"` entry at `timing: "server"`: a request the server sends, with
 * `${env.X}`, `${args.x}` and `${steps.name}` templates, served as a route like a server function
 * (spec.md §11.3).
 */
export interface JxServerRequestDef {
  $prototype: "Request";
  timing: "server";
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: JsonValue;
  /** How an object `body` is written: `json` (the default) or `form`. */
  encoding?: "json" | "form";
  /** A JSON Pointer into the answer; the entry's value is what it names. */
  pick?: string;
  /** Named arguments the caller sends: literals or `$ref` bindings, as a server function's. */
  arguments?: Record<string, JsonValue>;
  /** Requests sent first, by name, each read by the ones after it as `${steps.<name>…}`. */
  steps?: Record<string, JsonObject>;
  debounce?: number;
  [key: string]: JxDocumentValue | undefined;
}

// ─── Consumer-Friendly Types ────────────────────────────────────────────────────
// Relaxed types for everyday use in the runtime/compiler/studio. These add an index
// Signature for dynamic property access while preserving the known property structure.

/** The attribute a `<meta>` head entry is keyed by: `name`, or Open Graph's `property`. */
export type MetaKeyAttribute = "name" | "property";

export interface JxHeadEntry {
  tagName: string;
  attributes?: Record<string, string | boolean>;
  /**
   * Element content. An **object** is a structured data block — the compiler serializes it to JSON
   * inside the tag, which is how JSON-LD is authored (site-architecture.md §8.5).
   */
  textContent?: string | JsonObject;
  children?: (JxHeadEntry | string)[];
  [key: string]: JxDocumentValue | undefined;
}

export interface ImageConfig {
  optimize?: boolean;
  widths?: number[];
  formats?: string[];
  quality?: { webp?: number; avif?: number; jpeg?: number; png?: number };
  sizes?: string;
  lazyLoad?: boolean;
  /** Wrap a multi-format image in a `<picture>` with one `<source>` per format. Default true. */
  picture?: boolean;
  service?: ImageService;
  remoteDomains?: string[];
  /** The widest `og:image` and `twitter:image` are published at, in pixels. 0 turns it off. */
  socialWidth?: number;
}

/** A CEM-compatible function parameter. Every member is JSON (see {@link JxDocumentValue}). */
export interface CemParameter {
  name: string;
  /** Parameter type — JSON Schema or CEM `{ text }` format. */
  type?: JsonValue;
  description?: string;
  optional?: boolean;
  default?: JsonValue;
}

/** A CEM-compatible event a function dispatches. Every member is JSON (see {@link JxDocumentValue}). */
export interface CemEvent {
  name: string;
  type?: JsonValue;
  description?: string;
  deprecated?: boolean | string;
}

export type RefObject = FromSchema<typeof refObjectSchema>;

export interface JxStyle {
  /**
   * A declaration's value, a nested block, or SEVERAL blocks under one key.
   *
   * The array is what `@font-face` needs: an object's keys are unique, so a key can name a rule
   * once, and that at-rule's identity is not in its key — a family with three weights has no other
   * spelling. It means what writing the key that many times would mean, in order (spec.md §9.4).
   */
  [property: string]: string | number | RefObject | JxStyle | JxStyle[] | undefined;
}

/**
 * A tag chosen when the element is created, from a set the schema enumerates.
 *
 * Both branches resolve to a `TagName`, so the candidates are readable without evaluating anything
 * — which is what lets the compiler emit one template per candidate and `jx validate` refuse an
 * illegal name at authoring time. See `defs/tag-expression.schema.ts` for why this is not a `${…}`
 * template and not a third `$switch` spelling.
 */
export type JxTagExpression =
  | { operator: "?:"; target: JxExpressionOperand; value: string; initial: string }
  | {
      operator: "switch";
      target: JxExpressionOperand;
      cases: Record<string, string>;
      default: string;
    };

/**
 * An ELEMENT's tag. The document root's and a head entry's stay `string` — see
 * `defs/tag-expression.schema.ts`.
 */
export type JxElementTagName = string | { $expression: JxTagExpression };

export interface JxElement {
  tagName?: JxElementTagName;
  textContent?: string | null | JxRef;
  innerHTML?: string;
  /**
   * Child nodes. A repeater (`{ $prototype: "Array", … }`) may appear as a member of the array —
   * nestled among siblings or as the sole child — and is structurally a `JxElement` (its
   * `items`/`map`/`filter`/`sort` are absorbed by the open index signature; narrow with
   * `isMappedArray`). The bare `| JxMappedArray` form (whole children slot is one repeater) is
   * retained for backward compatibility with legacy docs.
   */
  children?: (JxElement | string)[] | JxMappedArray | ComputedChildren;
  style?: JxStyle;
  attributes?: Record<string, JxAttributeValue>;
  className?: string | JxRef;
  id?: string;
  hidden?: boolean | JxRef;
  tabIndex?: number;
  title?: string;
  lang?: string;
  dir?: string;
  $ref?: string;
  $props?: Record<string, JsonValue>;
  $switch?: string | JxRef;
  cases?: Record<string, JxElement>;
  $prototype?: string;
  $static?: boolean;
  $prerendered?: boolean;
  /** Spliced content the build marked: no string in it is a template (spec.md §8.4). Never authored. */
  $literal?: boolean;
  $title?: string;
  $id?: string;
  $src?: string;
  observedAttributes?: string[];
  /** A form-associated custom element (spec.md §16.11). */
  formAssociated?: boolean;
  /** What a form-associated element submits: a `$ref`, a template or a literal (spec.md §16.11). */
  formValue?: JsonValue;
  /**
   * On a module script (`script type="module"`), `"server"` makes it its document's server module
   * (spec.md §23.2). No other element reads it.
   */
  timing?: "server";
  state?: Record<string, JxStateDefinition>;
  [key: string]: JxDocumentValue | undefined;
}

/**
 * The repeater keys that name a per-item callback: which rows to keep, and their order (spec.md
 * §10.3).
 */
export type RepeaterCallbackKey = "filter" | "sort";

export interface JxMappedArray {
  $prototype: "Array";
  items: Bindable<JsonValue[]>;
  map?: JxElement;
  filter?: Bindable<string>;
  sort?: Bindable<string>;
  /**
   * A `$map/item` pointer naming each row's identity (spec §10.4), in either spelling
   * (`$map/item/id` or `#/$map/item/id`). Keyed rows keep their DOM node and effects across
   * reorders, insertions and removals; absent, rows are keyed by index.
   */
  key?: JxRef;
}

/**
 * A document's own modules, as its module scripts hold them (spec.md §23.2): the TypeScript module
 * text of each side. Read from the document by `moduleScripts`; never a member of a document.
 *
 * A type alias rather than an interface, because a document member has to be a `JxDocumentValue`,
 * and only an alias is given the implicit index signature that makes an object type one.
 */
// oxlint-disable-next-line typescript/consistent-type-definitions -- See above.
export type JxDocumentScripts = {
  /** The module the browser runs. Its exports are what `$src: "#client"` entries name. */
  client?: string;
  /** The module the server runs. Its exports are what `$src: "#server"` entries name. */
  server?: string;
};

export interface JxDocument extends JxElement {
  /**
   * The custom element's NAME, always a literal.
   *
   * Narrowed from {@link JxElement.tagName} deliberately: this string becomes
   * `customElements.define(…)`, the emitted module's file name and a CSS selector prefix, none of
   * which can be chosen per instance. Carrying the rule in the type means `defineElement` and the
   * compiler keep receiving a string without a positional guard anyone can forget to write.
   */
  tagName?: string;
  state?: Record<string, JxStateDefinition>;
  $layout?: string | false;
  /** This page's identity across languages, overriding the one its path implies (§13.5). */
  $translationKey?: string;
  $paths?: JxPathsDef;
  $elements?: (JxElement | string)[];
  $head?: JxHeadEntry[];
  $media?: Record<string, string>;
  $defs?: Record<string, JsonValue>;
  imports?: Record<string, string>;
}

export type FunctionDef = FromSchema<typeof functionDefSchema>;

export type ExternalClassDef = FromSchema<typeof externalClassDefSchema>;

export type TypedStateDef = FromSchema<typeof typedStateDefSchema>;

export type PureTypeDef = FromSchema<typeof pureTypeDefSchema>;

export type ExpressionNode = FromSchema<typeof expressionNodeSchema>;
export type ExpressionEntry = FromSchema<typeof expressionEntrySchema>;

/**
 * Every shape a `state` entry can take — the runtime's five-shape detection algorithm: naked values
 * (Shape 1), expanded signals / pure type defs (Shape 2/2b), function declarations (Shape 4),
 * expressions (Shape 5), prototype instances, and server function proxies. Discriminate with the
 * guards in `@jxsuite/schema/guards`.
 */
export type JxStateDefinition =
  | JsonPrimitive
  | JsonValue[]
  | JxFunctionDef
  | JxPrototypeDef
  | JxExpressionDef
  | JxServerFnDef
  | JxStateObject;

/** An expanded signal (`{ default }`), pure type definition, or naked plain object. */
export interface JxStateObject {
  /** A primitive's name, or a JSON Schema: a `#/$defs/<Name>` reference or an inline schema. */
  type?: string | JsonObject;
  default?: JsonValue;
  properties?: Record<string, JxStateObject>;
  items?: JxStateObject | JxStateObject[];
  enum?: JsonValue[];
  description?: string;
  /** Linked HTML attribute name for CEM extraction. */
  attribute?: string;
  /** Whether property changes reflect back to the HTML attribute. */
  reflects?: boolean;
  deprecated?: string | boolean;
  [key: string]: JxDocumentValue | undefined;
}

/** A `$prototype` instance entry (Request, Storage, ContentCollection, custom classes, …). */
export interface JxPrototypeDef {
  $prototype: string;
  $src?: string;
  $export?: string;
  /** Function body (Function entries) or request body (Request entries). */
  body?: string | JsonObject;
  parameters?: (string | CemParameter)[];
  arguments?: string[];
  timing?: FormatTiming;
  default?: JsonValue;
  debounce?: number;
  contentType?: string;
  filter?: Record<string, JsonValue>;
  sort?: { field: string; order?: string };
  limit?: number;
  id?: Bindable<string>;
  /** Request prototype config. */
  url?: Bindable<string>;
  /** Query parameters: a map of literals, `$ref`s and templates, or one `$ref` to a map or string. */
  urlParams?: JxRef | Record<string, JsonValue | JxRef>;
  method?: string;
  manual?: boolean;
  headers?: Record<string, string>;
  /** Storage prototype config (LocalStorage / SessionStorage key). */
  key?: string;
  /** Cookie prototype config. */
  name?: string;
  maxAge?: number;
  path?: string;
  domain?: string;
  secure?: boolean;
  sameSite?: string;
  /** IndexedDB prototype config. */
  database?: string;
  store?: string;
  version?: number;
  keyPath?: string;
  autoIncrement?: boolean;
  indexes?: { name: string; keyPath: string; unique?: boolean }[];
  /** FormData prototype config. */
  fields?: Record<string, JsonValue>;
  [key: string]: JxDocumentValue | undefined;
}

// ─── Event Binding Model ────────────────────────────────────────────────────────

/**
 * The value of an `on*` document key: a `$ref` to a state function, an inline function declaration,
 * or a declarative expression.
 */
export type JxEventBinding = JxRef | JxFunctionDef | JxExpressionDef;

export type StateMap = FromSchema<typeof stateMapSchema>;
export type DefsMap = FromSchema<typeof defsMapSchema>;

export type ClassDef = FromSchema<typeof classDefSchema>;
export type ClassFieldDef = FromSchema<typeof classFieldDefSchema>;
export type ClassMethodDef = FromSchema<typeof classMethodDefSchema>;
export type ClassParameterDef = FromSchema<typeof classParameterDefSchema>;
export type ClassConstructorDef = FromSchema<typeof classConstructorDefSchema>;

// ─── Class Definition Model (consumer-friendly) ────────────────────────────────
// Working types for .class.json schema-defined classes, mirroring class-def.schema.

/** A typed parameter definition (or a `$ref` into `$defs/parameters`). */
export interface JxClassParamDef {
  identifier?: string;
  $ref?: string;
  type?: JsonValue;
  format?: string;
  default?: JsonValue;
  description?: string;
  [key: string]: JxDocumentValue | undefined;
}

export interface JxClassFieldDef {
  role?: "field";
  access?: ClassMemberAccess;
  scope?: ClassMemberScope;
  identifier?: string;
  type?: JsonValue;
  $prototype?: string;
  initializer?: JsonValue;
  default?: JsonValue;
  description?: string;
  [key: string]: JxDocumentValue | undefined;
}

export interface JxClassCtorDef {
  role?: "constructor";
  $prototype?: "Function";
  parameters?: JxClassParamDef[];
  superCall?: { arguments?: string[] };
  body?: string | string[];
  description?: string;
  [key: string]: JxDocumentValue | undefined;
}

export interface JxClassMethodDef {
  role?: "method" | "accessor" | "parse" | "serialize" | "discover" | "load";
  $prototype?: "Function";
  access?: ClassMemberAccess;
  scope?: ClassMemberScope;
  identifier?: string;
  timing?: FormatTiming[];
  parameters?: JxClassParamDef[];
  returnType?: { $ref?: string };
  body?: string | string[];
  getter?: { body?: string };
  setter?: { parameters?: JxClassParamDef[]; body?: string };
  description?: string;
  [key: string]: JxDocumentValue | undefined;
}

/** A .class.json document: `$prototype: "Class"` with fields/constructor/methods in `$defs`. */
export interface JxClassDef {
  $prototype: "Class";
  $schema?: string;
  $id?: string;
  title?: string;
  description?: string;
  extends?: string | JxRef;
  $implementation?: string;
  $defs?: JxClassDefs;
  [key: string]: JxDocumentValue | undefined;
}

/** The `$defs` of a .class.json document: the class's members, by role. */
export interface JxClassDefs {
  fields?: Record<string, JxClassFieldDef>;
  /**
   * The constructor definition. On objects parsed from JSON without an explicit "constructor" key,
   * plain property access yields `Object.prototype.constructor` (a Function) — narrow with `typeof
   * === "object"` before use.
   */
  // oxlint-disable-next-line typescript/ban-types, typescript/no-unsafe-function-type -- only `Function` absorbs the inherited Object.prototype.constructor on plain object literals
  constructor?: JxClassCtorDef | Function;
  methods?: Record<string, JxClassMethodDef>;
  parameters?: Record<string, JxClassParamDef>;
  /** Any other definitions a class document keeps beside its members. */
  [key: string]: JxDocumentValue | JxClassDefs["constructor"];
}

/** Where images are optimized: at build time, or by Cloudflare Images on request. */
export type ImageService = "build" | "cloudflare";

/** The two notations a Jx document is written in: Jx Notation, or plain JSON. */
export type DocumentNotation = "json" | "jxn";

/** When a function or format runs: at compile time, on the server, or in the browser. */
export type FormatTiming = "compiler" | "server" | "client";

/** A class member's visibility, as TypeScript spells it. */
export type ClassMemberAccess = "public" | "private" | "protected";

/** Whether a class member lives on each instance or on the class itself. */
export type ClassMemberScope = "instance" | "static";

/** Writing direction of a language tag's text. */
export type TextDirection = "ltr" | "rtl";

/**
 * How locales appear in URLs.
 *
 * `origin` is the one mode that is not a prefix: each locale is published on an origin of its own
 * (site-architecture.md §13.8). Its route table is `prefix-always`'s, so every reader that asks "is
 * the default locale prefixed" answers it the way `prefix-always` does; only what ships differs.
 */
export type LocaleRouting = "prefix-except-default" | "prefix-always" | "origin";

/** The adapters the compiler actually implements (site-loader VALID_ADAPTERS + "static"). */
export type AdapterId = "static" | "cloudflare-pages" | "cloudflare-workers" | "node" | "bun";

/**
 * Deployment tracking (project.json `build.deploy`): the hosting project this repo publishes to.
 * Identifiers only — no secrets — so it travels with the repo and any Studio (local or cloud) can
 * tell whether publishing is set up.
 */
/** `dist/_headers` output — the response headers only the build can know (RFC 9111, RFC 8246). */
/**
 * CSP Level 3, as far as a static build can go.
 *
 * Off by default. Every other security header the build emits is safe to turn on for a site that
 * has never seen one; a policy is the one that can leave a page blank, because it governs code the
 * build cannot see — a third-party script that loads a second script, a widget that opens a frame.
 * Turning it on is one line and one look at the browser console.
 */
export interface CspConfig {
  /** `"report-only"` sends `Content-Security-Policy-Report-Only`. Default `"enforce"`. */
  mode?: "enforce" | "report-only";
  /**
   * Replace or remove a computed directive. `false` removes it; a string replaces it wholesale, so
   * an addition means restating the default's sources alongside the new one.
   */
  directives?: Record<string, string | false>;
  /**
   * Add sources to a computed directive without restating it. Each entry is appended after the
   * derived sources, in the order written, and skipped when the directive already names it, so the
   * generated script hashes and collected origins stay. A directive the policy does not carry is
   * created from the directive a browser would fall back to (`default-src` for the fetch
   * directives), so adding to `connect-src` keeps `'self'`. For origins that arrive only at
   * runtime, such as a widget's second script. A directive named here and in `directives` is a
   * build error: the replacement is wholesale, so list the sources in it.
   */
  sources?: Record<string, string | string[]>;
  /** Where violation reports go. Emits `report-to`, `report-uri` and `Reporting-Endpoints`. */
  reportUri?: string;
}

/**
 * W3C Web App Manifest. Off unless declared — a manifest is a claim that a site is meant to be
 * installed, and most are not.
 */
export interface ManifestConfig {
  enabled?: boolean;
  /** Defaults to the project `name`. */
  name?: string;
  shortName?: string;
  description?: string;
  /** Defaults to `/`. */
  startUrl?: string;
  scope?: string;
  display?: "fullscreen" | "standalone" | "minimal-ui" | "browser";
  orientation?: string;
  themeColor?: string;
  backgroundColor?: string;
  lang?: string;
  dir?: TextDirection | "auto";
  categories?: string[];
  icons?: { src: string; sizes?: string; type?: string; purpose?: string }[];
}

/**
 * W3C Service Worker. **Off unless declared, and turning it off means `false`, not deleting the
 * key** — a worker is sticky, so a site that once had one must keep serving something at that URL
 * to tell previous visitors to stop.
 */
export interface ServiceWorkerConfig {
  enabled?: boolean;
  /** Registration scope. Cannot exceed the worker's own path. Default `"/"`. */
  scope?: string;
  /** URLs fetched and cached at install time. */
  precache?: string[];
  /** Page served for a failed navigation. Added to `precache` if it is not already there. */
  offlineFallback?: string;
}

/**
 * RFC 9116 `security.txt`. `expires` is required by §2.5.5 and an absent or past one is a build
 * error: an expired file advertises a reporting channel while telling the reporter not to trust
 * it.
 */
export interface SecurityTxtConfig {
  enabled?: boolean;
  /** At least one is required (§2.5.3): a `mailto:`, `https:` or `tel:` URI. */
  contact?: string[];
  /** RFC 3339 date-time; §2.5.5. */
  expires?: string;
  encryption?: string[];
  acknowledgments?: string[];
  /** BCP 47 tags, validated and canonicalized like `i18n.locales`. */
  preferredLanguages?: string[];
  canonical?: string;
  policy?: string[];
  hiring?: string[];
}

export interface HeadersConfig {
  /** Emit the file at all. Default true. */
  enabled?: boolean;
  /**
   * `"auto"` marks the content-addressed image variants immutable and revalidates everything else.
   * `"off"` emits no `Cache-Control` at all, for a host that manages caching itself.
   */
  cache?: "auto" | "off";
  security?: {
    /** `X-Content-Type-Options: nosniff`. Default true. */
    contentTypeOptions?: boolean;
    /** `X-Frame-Options`, or false to omit. Default `"SAMEORIGIN"`. */
    frameOptions?: "DENY" | "SAMEORIGIN" | false;
    /** `Referrer-Policy`, or false to omit. Default `"strict-origin-when-cross-origin"`. */
    referrerPolicy?: string | false;
    /** `Permissions-Policy`, or false to omit. */
    permissionsPolicy?: string | false;
    /**
     * RFC 6797. **Off by default**: a wrong `max-age` locks an apex domain to HTTPS for that long,
     * and the mistake is not visible until a certificate lapses.
     */
    hsts?: boolean | { maxAge?: number; includeSubDomains?: boolean; preload?: boolean };
    /** CSP Level 3. Off by default — see {@link CspConfig}. */
    csp?: boolean | "report-only" | CspConfig;
  };
  /** Verbatim rules, merged after the generated block. Keys are path patterns. */
  rules?: Record<string, Record<string, string>>;
}

export interface DeployConfig {
  provider: "cloudflare-pages";
  accountId: string;
  projectName: string;
  productionUrl?: string | undefined;
}

/** One project environment variable (extensions.md §13.2). A secret carries no value. */
export interface ProjectEnvVar {
  description?: string;
  secret?: boolean;
  value?: string;
}

export interface ProjectConfig {
  /** Relative path to the generated per-project schema (written by `jx schema`). */
  $schema?: string;
  name?: string;
  url?: string;
  state?: Record<string, JxStateDefinition>;
  $media?: Record<string, string>;
  $elements?: (string | JxElement)[];
  $head?: JxHeadEntry[];
  $defs?: Record<string, JsonValue>;
  build?: {
    adapter?: AdapterId | (string & Record<never, never>);
    deploy?: DeployConfig;
    sitemap?: boolean;
    headers?: HeadersConfig;
    /**
     * Minify emitted browser JavaScript. Defaults to true.
     *
     * Set false to ship readable bundles — debugging a deployed page, or diffing `dist/` where the
     * two bundler backends agree on semantics but not on minified bytes.
     */
    minify?: boolean;
    [key: string]: JxDocumentValue | undefined;
  };
  images?: ImageConfig;
  imports?: Record<string, string>;
  /** Environment variables the project's server code reads (extensions.md §13.2). */
  env?: Record<string, ProjectEnvVar>;
  /**
   * Extension packages: bare package names (resolved project-first) or relative paths. Each must
   * export jx-extension.json. Extension-contributed sections (e.g. `content`) are opaque top-level
   * keys absorbed by the index signature.
   */
  extensions?: string[];
  /** Redirect map: source path → destination (or destination with HTTP status). */
  redirects?: Record<
    string,
    string | { destination: string; status?: number } | { destination: string; rewrite: true }
  >;
  /** W3C Web App Manifest, emitted as `manifest.webmanifest`. */
  manifest?: ManifestConfig;
  /** RFC 9116, emitted as `.well-known/security.txt`. */
  securityTxt?: SecurityTxtConfig;
  /**
   * W3C Service Worker, emitted as `sw.js`. Off unless declared; `false` emits a tombstone that
   * unregisters a previously deployed worker (site-architecture.md §14.6).
   */
  serviceWorker?: ServiceWorkerConfig | boolean;
  /**
   * Locale routing. Tags are BCP 47; a malformed one is a build error, since a locale is a URL
   * prefix, an `hreflang` value and an `<html lang>` at once.
   */
  i18n?: {
    defaultLocale?: string;
    locales?: string[];
    routing?: LocaleRouting;
    /** With `routing: "origin"`, each locale's origin (site-architecture.md §13.8). */
    origins?: Record<string, string>;
  };
  defaults?: {
    /** Default layout path; `null` means explicitly no layout. */
    layout?: string | null;
    lang?: string;
    /** Base direction for `<html dir>`. A page's `$dir` overrides it. */
    dir?: TextDirection | "auto";
    /**
     * Default shadow-DOM mode for components. `false` (light DOM) unless set; a component's own
     * `$shadow` overrides it in both directions.
     */
    shadow?: "open" | "closed" | false;
    charset?: string;
    /**
     * The native notation new documents are written in: `jxn` (Jx Notation) or `json`. Unset reads
     * as `jxn`. It decides only what Studio creates; every document is read in either notation, and
     * converting the project's existing documents is a separate act (studio.md §8.6).
     */
    format?: DocumentNotation;
    [key: string]: JxDocumentValue | undefined;
  };
  style?: JxStyle;
  [key: string]: JxDocumentValue | undefined;
}

// ─── Editor/Mutation Types ──────────────────────────────────────────────────────

/** The value of an HTML attribute in a document: a literal or a `$ref` binding. */
export type JxAttributeValue = Bindable<string | number | boolean>;

/**
 * A dynamic-route path source (spec §4.3): explicit values, data-file ref, a paged list of an entry
 * of the page's own state (with `each` naming the source of a second parameter), a legacy array of
 * param objects, or an extension-discriminated source (an object carrying a `resolvePaths`
 * discriminator key registered by an enabled extension, e.g. the parser's `contentType` — the
 * extension owns the narrow shape).
 */
export type JxPathsDef =
  | { values: JsonValue[]; param?: string }
  | { $ref: string; param?: string; field?: string }
  | { paginate: { $ref: string }; pageSize: number; each?: JsonValue }
  | { param?: string; field?: string; [discriminator: string]: JsonValue | undefined }
  | Record<string, JsonValue>[];

/**
 * The editor's working representation of a document node. Known properties are fully typed;
 * unrecognized keys (open schema) surface as {@link JxDocumentValue} and must be narrowed with the
 * guards in `@jxsuite/schema/guards` before use.
 */
export interface JxMutableNode {
  tagName?: JxElementTagName;
  textContent?: string | null | JxRef;
  innerHTML?: string;
  /**
   * Child nodes. The editor models a mapped-array (repeater) member as a `JxMutableNode` carrying
   * `$prototype: "Array"` (plus `items`/`map`/`filter`/`sort` below), so members stay assignable
   * here. The bare `| JxMappedArray` form (whole children slot is one repeater) is retained for
   * backward compatibility.
   */
  children?: (JxMutableNode | string)[] | JxMappedArray | ComputedChildren;
  style?: JxStyle;
  attributes?: Record<string, JxAttributeValue>;
  className?: string | JxRef;
  id?: string;
  title?: string;
  $ref?: string;
  $props?: Record<string, JsonValue>;
  $switch?: string | JxRef;
  cases?: Record<string, JxMutableNode>;
  $prototype?: string;
  $title?: string;
  $id?: string;
  $src?: string;
  $layout?: string | false;
  $static?: boolean;
  $paths?: JxPathsDef;
  state?: Record<string, JxStateDefinition>;
  /** Repeater fields when this node is a mapped-array container. */
  items?: Bindable<JsonValue[]>;
  filter?: Bindable<string>;
  sort?: Bindable<string>;
  map?: JxMutableNode;
  $elements?: (JxMutableNode | string | JxRef)[];
  $head?: JxHeadEntry[];
  $media?: Record<string, string>;
  $defs?: Record<string, JsonValue>;
  imports?: Record<string, string>;
  observedAttributes?: string[];
  /** A form-associated custom element (spec.md §16.11). */
  formAssociated?: boolean;
  /** What a form-associated element submits: a `$ref`, a template or a literal (spec.md §16.11). */
  formValue?: JsonValue;
  [key: string]: JxDocumentValue | undefined;
}

// ─── Paths ──────────────────────────────────────────────────────────────────────

export type JxPath = (string | number)[];

// ─── Content Type Schema ────────────────────────────────────────────────────────
// Part-3 cleanup: move to parser — the parser extension owns the content-section shapes now; these
// Stay here only while the studio still imports them from @jxsuite/schema/types.

/** One field within a content-type JSON schema; recursive for nested objects. */
export interface ContentTypeSchemaField {
  type?: string;
  $ref?: string;
  properties?: Record<string, ContentTypeSchemaField>;
  items?: ContentTypeSchemaField;
  required?: string[];
  description?: string;
  [key: string]: ContentTypeSchemaValue | undefined;
}

/** A keyword's value inside a content-type schema: JSON, or a nested field schema. */
export type ContentTypeSchemaValue =
  | JsonPrimitive
  | ContentTypeSchemaField
  | ContentTypeSchemaValue[]
  | { [key: string]: ContentTypeSchemaValue };

export interface ContentTypeSchema {
  properties?: Record<string, ContentTypeSchemaField>;
  required?: string[];
  [key: string]: ContentTypeSchemaValue | undefined;
}

// ─── Content Wire Types ─────────────────────────────────────────────────────────
// Core wire shapes for content loading (specs/extensions.md §8): format classes' `load`
// Capabilities return ContentLoaderEntry[], and hosts pass the entries through untouched.
// Extensions implement them; core only threads them.

/** A table-of-contents entry extracted from a loaded content document. */
export interface TocEntry {
  depth: number;
  text: string;
  id: string;
}

/**
 * A field of a loaded content entry's `data`: what front matter parses to, plus the entry a
 * reference field resolves to. YAML has a timestamp type the parser returns as a `Date`, so this is
 * wider than {@link JsonValue}.
 */
export type ContentFieldValue =
  | JsonPrimitive
  | Date
  | ContentLoaderEntry
  | ContentFieldValue[]
  | { [key: string]: ContentFieldValue };

/**
 * A `${…}` template holding an element's whole child list (spec.md §8.4), as `"${item.$children ??
 * []}"`. A plain string is not a `children` value, so the type asks for the opening of a template
 * rather than any string.
 */
export type ComputedChildren = `${string}\${${string}`;

/** One loaded content entry, as produced by a format class's `load` capability. */
export interface ContentLoaderEntry {
  id: string;
  data: Record<string, ContentFieldValue | undefined>;
  body: string | null;
  $children?: (JxElement | string)[];
  _meta?: {
    excerpt?: string;
    toc?: TocEntry[];
    readingTime?: number;
    wordCount?: number;
    /** The label of the `hold` rule that holds this entry, on a host that keeps held entries. */
    hold?: string;
    /**
     * The source file's modification time, RFC 3339. The fallback a feed uses when an entry carries
     * no authored date, and what lets the sitemap give a generated page its own `<lastmod>` rather
     * than its template's.
     */
    mtime?: string;
    /** Authored text of a field the date-coercion pass rewrote, keyed by field name. */
    rawDates?: Record<string, ContentFieldValue>;
    /**
     * The entry's source file, relative to its content type's source directory, `/`-separated and
     * with its extension (`Frappe/Bench Operations.md`). Stamped by the content loader for every
     * entry it reads from a directory, so a message or an "edit this page" link can name the file
     * an entry came from.
     */
    path?: string;
    /**
     * The entry's route: the site-absolute path its content type's `route` template gives it,
     * without a locale prefix or a trailing slash (`/kb/frappe/bench-operations`). Present only
     * when the content type declares a `route`. Everything that needs a URL for the entry (links
     * between entries, `$paths`, search, feeds) reads this, so they cannot disagree.
     */
    route?: string;
    /**
     * The entry's URL as a link target: {@link route} percent-encoded, with the locale prefix of a
     * `{locale}` collection and the site's `build.trailingSlash` applied
     * (`/kb/frappe/bench-operations/`).
     */
    url?: string;
    /**
     * The locale this entry was loaded for, set only when its content type's `source` carried a
     * `{locale}` placeholder. It is what lets a `[slug]` route under `/fr/` expand the French
     * entries and not the English ones — without it, two translations of one post share an id and
     * the second silently overwrites the first's route.
     */
    locale?: string;
  };
}
