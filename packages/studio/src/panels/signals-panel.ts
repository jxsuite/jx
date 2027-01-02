/// <reference lib="dom" />
/**
 * The Data panel's flow — what a state entry IS, and every transaction that edits one.
 *
 * The markup is `surfaces/panel-signals.json`, mounted by `surfaces/panel-signals.ts`. What is left
 * here is the half a document cannot hold: which category an entry falls in, what its badge and its
 * one-line summary say, WHICH CONTROL each field of a `$prototype` gets, what a commit is worth,
 * what a rename collides with, and the four foreign surfaces that arrive as islands.
 *
 * **The field list is a projection.** A `Request` entry and an `IndexedDB` entry differ only in the
 * rows {@link signalsView} hands over, so a new prototype is a case here and no markup at all —
 * which is why `renderDataSourceFields`, `renderFunctionFields`, `renderParameterEditorTemplate`
 * and `renderEmitsEditorTemplate` are gone rather than moved: each was a template per shape, and
 * there is one shape now.
 *
 * **A control hands back names, and this module looks up what they mean.** Every field is
 * registered as a {@link FieldPlan} under its entry and key while the view is built, so
 * `commitField("$items", "url", "/api")` finds the writer that knows `url` is a `Request`'s URL.
 * Nothing crosses the seam but strings.
 *
 * @docs studio/logic/data
 */

import { deferEdit } from "../ui/pending-edits";
import type { DeferredEdit } from "../ui/pending-edits";
import { parseStateRef, stateRef, stateRefLabel } from "../ui/state-pointer";
import { keyToLabel } from "../utils/labels";
import {
  displayTagName,
  isJsonObject,
  isNonNullObject,
  isNumber,
  isRef,
  isString,
  observedAttributeFor,
} from "@jxsuite/schema/guards";
import {
  DEFS_POINTER_PREFIX,
  resolveTypeRef,
  typeDefinitionNames,
  typeRefFor,
  typeRefName,
} from "@jxsuite/schema/type-refs";
import { dynamicRouteParams } from "../page-params";
import { projectState } from "../state";
import { getEffectiveImports } from "../site-context";
import type { JsonValue } from "../types";
import { activeTab } from "../workspace/workspace";
import {
  mutateAddDef,
  mutateObserveAttribute,
  mutateRemoveDef,
  mutateRenameDef,
  mutateUnobserveAttribute,
  mutateUpdateDef,
  transactDoc,
} from "../tabs/transact";
import { attributeCoercion } from "../services/component-contract";
import { expressionHint, isActionExpression, mountExpressionEditor } from "../ui/expression-editor";
import {
  dataTypeLabel,
  expandedDataRows,
  isDataRowExpanded,
  paintDataTree,
  setDataRowExpanded,
  unwrapSignal,
} from "./data-explorer";
import { disposeDetachedDataTrees } from "../surfaces/panel-data";
import { openLogicTarget } from "./formula-workspace";
import { moduleScriptIds, scriptRefSide } from "@jxsuite/schema/document-scripts";
import { bindableSignalNames } from "./properties-panel";
import { mountStatementEditor } from "./statement-editor";
import { NAVIGATOR_STATEMENTS_REGION } from "../ui/regions";
import { livePreviewExpression } from "../services/live-preview";
import { mountMediaPicker } from "../ui/media-picker";
import { CODE_DEBOUNCE } from "../ui/timing";
import { mountSchemaForm, validateFieldValue } from "../ui/schema-form";
import { resolveContextPointer } from "../services/context-resolver";
import type { ResolveContextOptions } from "../services/context-resolver";
import { mountSignalsSurface } from "../surfaces/panel-signals";
import type { JsonSchema, SchemaFormContext } from "../ui/schema-form";
import type { Tab, TabUi } from "../tabs/tab";
import type {
  CemEvent,
  CemParameter,
  JsonObject,
  JxDocumentValue,
  JxMutableNode,
  JxStatement,
  JxStateDefinition,
} from "@jxsuite/schema/types";
import {
  fetchPluginSchema,
  forgetPluginSchema,
  pluginSchemaCache,
  pluginSchemaFailed,
} from "../services/code-services";
import { getExtensions, loadExtensions } from "../format/format-host";
import { runStateAction, stateActionAvailable } from "../services/state-action";
import { optionalStringArg, stringProperty } from "../commands/command-args";
import { runActiveReported } from "../commands/run-reported";
import {
  documentStateValue,
  isPlainStateEntry,
  parseStateValue,
  stateValueControl,
  stateValueText,
} from "../canvas/state-values";
import { FAILED_NOTE, NOT_RUN_NOTE, PENDING_NOTE } from "../canvas/iframe-protocol";
import type { EntryStatus } from "../canvas/iframe-protocol";
import type { AnyCommand, CommandRegistry } from "../commands/registry";
import { isMediaFormat } from "../utils/studio-utils";
import type {
  SignalCategoryView,
  SignalCellRowView,
  SignalCellView,
  SignalChipView,
  SignalFieldKind,
  SignalFieldView,
  SignalRowView,
  SignalsActions,
  SignalsSurfaceHandle,
  SignalsView,
} from "../surfaces/panel-signals";
import type { SurfaceOptionGroup } from "../ui/surface";
import { ariaBoolean, listedWhen } from "../ui/surface-states";

/**
 * Whether a Data panel category is open: the tab's own record, open until the reader closes it. The
 * record is the tab's session, not this panel's state object, which every Navigator paint replaces
 * (`studio-ui-guidelines.md` §5.3).
 */
function categoryOpen(key: string): boolean {
  return activeTab.value?.session.ui.dataCategories[key] ?? true;
}

interface SignalsPanelState {
  document: JxMutableNode;
  ui?: TabUi;
  mode?: string;
  selection?: (string | number)[][];
  canvas?: Tab["session"]["canvas"] | null;
  documentPath?: string | null | undefined;
}

/**
 * What the Data panel's surface needs from its host: a repaint, and the one verb a repaint is not.
 *
 * It carried `renderCanvas` and `updateSession` too, and both are gone for the same reason. The
 * canvas hook lost its last caller when the takeovers went; the session writer lost its two when
 * the Logic buttons started going through `openLogicTarget`, which addresses the focused tab
 * itself. A ctx field with no reader is an invitation to write the wrong thing through it.
 */
interface SignalsPanelCtx {
  renderLeftPanel: () => void;
  /**
   * Re-fire automatic `Request` entries and repaint (the Refresh button).
   *
   * Edit and design suppress automatic fetches — a full render re-resolves every state entry, so
   * authoring would refetch constantly — which is why watching a fetched value needs a verb and not
   * just a repaint.
   */
  refreshData?: () => void;
}

export interface SignalDef {
  $prototype?: string;
  $src?: string;
  $export?: string;
  $compute?: string;
  $deps?: string[];
  $expression?: JsonObject;
  $handler?: string;
  /**
   * A primitive's name, or a JSON Schema: a `$defs` reference (`{ "$ref": "#/$defs/Count" }`) or
   * inline.
   */
  type?: string | JsonObject;
  default?: JsonValue;
  body?: string | JxStatement[];
  parameters?: (string | CemParameter)[];
  timing?: string;
  description?: string;
  fields?: JsonObject;
  url?: string | { $ref: string };
  method?: string;
  key?: string;
  database?: string;
  store?: string;
  version?: number;
  name?: string;
  attribute?: string;
  reflects?: boolean;
  deprecated?: string | boolean;
  format?: string;
  emits?: CemEvent[];
  [key: string]: JxDocumentValue | undefined;
}

// ─── Module-local state ─────────────────────────────────────────────────────

/**
 * The rename that was refused, and why — cleared by the next accepted one.
 *
 * A collision used to be a silent no-op: the field kept the typed name, the document kept the old
 * one, and nothing said which had won. The shell redesign asked for "collision-checked rename with
 * a visible error", and half of that had shipped.
 *
 * `typed` is what the author entered, and the Name field shows it while the refusal stands, so the
 * red line sits under the text it refuses. Drawing the entry's own name back into the field instead
 * broke the way out: typing that name again left the control's value where it was when focus
 * arrived, so the browser fired no `change`, nothing committed, and the refusal never cleared.
 */
let renameError: { name: string; message: string; typed: string } | null = null;

/**
 * The numeric Default that was refused, and why. Held against the entry it was typed into, so it
 * shows on no other, and any write from the entry's fields drops it (a new Type changes what the
 * text had to be).
 */
let defaultRefusal: { def: SignalDef; message: string; typed: string } | null = null;

/** Track which functions have the advanced param editor open. */
const advancedParamOpen = new Set<string>();

/** A field write: the def members to set, with `undefined` dropping one (`mutateUpdateDef`). */
type DefPatch = Record<string, JxDocumentValue | undefined>;

/** Default templates for creating new signal definitions, by the add picker's value. */
const DEF_TEMPLATES = new Map<string, JsonObject>([
  ["computed", { $compute: "", $deps: [] }],
  ["cookie", { $prototype: "Cookie", default: "", name: "" }],
  ["expression", { $expression: { operator: "=", target: null } }],
  ["external", { $prototype: "", $src: "" }],
  ["formData", { $prototype: "FormData", fields: {} }],
  ["function", { $prototype: "Function", body: "", parameters: [] }],
  ["indexedDB", { $prototype: "IndexedDB", database: "", store: "", version: 1 }],
  ["localStorage", { $prototype: "LocalStorage", default: null, key: "" }],
  ["map", { $prototype: "Map", default: {} }],
  ["request", { $prototype: "Request", method: "GET", timing: "client", url: "" }],
  ["sessionStorage", { $prototype: "SessionStorage", default: null, key: "" }],
  ["set", { $prototype: "Set", default: [] }],
  ["state", { default: "", type: "string" }],
]);

/** Keys handled by the framework — skip when rendering schema fields. */
const STUDIO_RESERVED_KEYS = new Set([
  "$prototype",
  "$src",
  "$export",
  "timing",
  "default",
  "description",
  "body",
  "parameters",
  "name",
  "attribute",
  "reflects",
  "deprecated",
  "emits",
]);

// ─── Signals / defs helpers ──────────────────────────────────────────────────

/** One manifest state class the add picker offers, with the def fields it seeds. */
export interface ExtensionStateClass {
  name: string;
  stateDefaults?: JsonObject;
  /** The class's descriptor, which its settings form is read from. */
  path?: string;
  /** The one action the Data panel offers on an entry of the class (specs/extensions.md §10). */
  stateAction?: { label: string; post: string; icon?: string };
  /** An entry of the class is an event handler the Logic tab binds (specs/extensions.md §10). */
  handler?: { event: string; label: string };
}

/**
 * Extension-manifest state classes for the add-state picker: plain `$prototype` targets (no
 * admission blocks) across the enabled extensions, each with its `$studio.stateDefaults` hint
 * (specs/extensions.md §10). Manifest classes need no `$src` — the registry resolves them.
 */
export function extensionStateClasses(): ExtensionStateClass[] {
  const out: ExtensionStateClass[] = [];
  for (const ext of getExtensions()) {
    for (const cls of ext.classes ?? []) {
      if (cls.state) {
        const entry: ExtensionStateClass = { name: cls.name };
        if (cls.stateDefaults !== undefined) {
          entry.stateDefaults = cls.stateDefaults;
        }
        if (cls.path) {
          entry.path = cls.path;
        }
        if (cls.stateAction) {
          entry.stateAction = cls.stateAction;
        }
        if (cls.handler) {
          entry.handler = cls.handler;
        }
        out.push(entry);
      }
    }
  }
  return out;
}

/**
 * View a state entry through the panel's flattened editing lens. Naked primitive and array entries
 * surface as an empty view — the builders guard every field access.
 */
function asSignalDef(def: SignalDef | JxStateDefinition): SignalDef {
  if (!isNonNullObject(def) || Array.isArray(def)) {
    return {};
  }
  /* SAFETY: `def` is one of a state entry's object shapes (function, prototype, expression, server
     function or plain object), and SignalDef is their union flattened into one all-optional record.
     The two places it is narrower than a shape are read only behind the branch that owns them:
     `body` as statements or source for a Function entry, and `$expression` (a JSON node) for an
     expression entry, which is all `expressionHint` and the expression editor take it as. */
  return def as SignalDef;
}

/** Classify a state entry into a category string. */
export function defCategory(def: SignalDef | JxStateDefinition | undefined) {
  if (!def) {
    return "state";
  }
  const d = asSignalDef(def);
  if (d.$expression) {
    return "expression";
  }
  if (d.$handler || d.$prototype === "Function") {
    return "function";
  }
  if (d.$compute) {
    return "computed";
  }
  if (d.$prototype) {
    return "data";
  }
  return "state";
}

/** Badge label for a def category. */
export function defBadgeLabel(def: SignalDef | JxStateDefinition | undefined) {
  if (!def) {
    return "S";
  }
  const d = asSignalDef(def);
  if (d.$expression) {
    return "E";
  }
  if (d.$handler || d.$prototype === "Function") {
    return "F";
  }
  if (d.$compute) {
    return "C";
  }
  if (d.$prototype) {
    return d.$prototype.charAt(0);
  }
  return "S";
}

/**
 * Hint text for a signal row.
 *
 * @param {string} name
 * @param {SignalDef | null | undefined} def
 */
export function defHint(_name: string, def: SignalDef | null | undefined) {
  if (!def) {
    return "";
  }
  if (def.$expression) {
    return expressionHint(def.$expression);
  }
  if (def.$prototype === "Function") {
    if (Array.isArray(def.body)) {
      return `${def.body.length} statement${def.body.length === 1 ? "" : "s"}`;
    }
    if (def.body) {
      return def.body.length > 20 ? `${def.body.slice(0, 20)}...` : def.body;
    }
    if (def.$src) {
      return def.$src;
    }
    return "function";
  }
  if (def.$handler) {
    return "handler (legacy)";
  }
  if (def.$compute) {
    return `=${def.$compute.length > 20 ? `${def.$compute.slice(0, 20)}...` : def.$compute}`;
  }
  if (def.$prototype === "Request") {
    return `${def.method || "GET"} ${requestUrlText(def.url).slice(0, 20)}`;
  }
  if (def.$prototype === "LocalStorage" || def.$prototype === "SessionStorage") {
    return def.key || "";
  }
  if (def.$prototype === "IndexedDB") {
    return def.database || "";
  }
  if (def.$prototype === "Cookie") {
    return def.name || "";
  }
  if (def.$prototype) {
    return def.$prototype;
  }
  if (def.attribute) {
    return `[${def.attribute}] ${typeHint(def.type)}`;
  }
  return typeHint(def.type);
}

/** What a row says about a type: a primitive's name, a data shape's name, or "schema" for inline. */
function typeHint(type: SignalDef["type"]): string {
  if (isString(type)) {
    return type;
  }
  if (type === undefined) {
    return "";
  }
  return typeRefName(type) ?? "schema";
}

/**
 * Whether the current document defines a custom element (hyphenated tagName).
 *
 * @param {SignalsPanelState} S
 */
export function isCustomElementDoc(S: SignalsPanelState) {
  return displayTagName(S.document.tagName).includes("-");
}

/**
 * Resolve a $ref value to a display string using signal defaults. Used by the canvas to show real
 * values instead of raw refs.
 *
 * @param {JsonValue | undefined} value
 * @param {Record<string, JxStateDefinition> | null | undefined} defs
 */
export function resolveDefaultForCanvas(
  value: JsonValue | undefined,
  defs: Record<string, JxStateDefinition> | null | undefined,
) {
  // Anything but a `{ $ref }` with a non-empty pointer is a literal, shown as it is.
  if (!isRef(value) || !value.$ref) {
    return value;
  }
  const ref = value.$ref;
  /** @type {string | undefined} */
  let defName;
  const target = parseStateRef(ref);
  if (target && target.path.length === 0) {
    defName = target.name;
  } else if (target) {
    return `{${stateRefLabel(ref)}}`;
  } else if (ref.startsWith("$")) {
    defName = ref;
  } else {
    return `{${ref}}`;
  }

  const rawDef = defs?.[defName];
  if (!rawDef) {
    return `{${defName}}`;
  }
  const def = asSignalDef(rawDef);

  // State signal → use default
  if (!def.$compute && !def.$prototype) {
    if (def.default !== undefined && def.default !== null) {
      if (isNonNullObject(def.default)) {
        return JSON.stringify(def.default);
      }
      return String(def.default);
    }
    return "";
  }
  // Computed → expression indicator
  if (def.$compute) {
    return `ƒ(${defName})`;
  }
  // Request → URL hint
  if (def.$prototype === "Request") {
    return `⟳ ${requestUrlText(def.url) || "fetch"}`;
  }
  // Storage → use default or key
  if (def.$prototype === "LocalStorage" || def.$prototype === "SessionStorage") {
    if (def.default !== undefined && def.default !== null) {
      if (isNonNullObject(def.default)) {
        return JSON.stringify(def.default);
      }
      return String(def.default);
    }
    return `[${def.key || "storage"}]`;
  }
  if (def.$prototype) {
    return `{${def.$prototype}}`;
  }
  return `{${defName}}`;
}

/** Normalize a parameter entry to a CEM object. */
export function normParam(p: string | CemParameter): CemParameter {
  return isString(p) ? { name: p } : p;
}

/** Extract the display text from a CEM `{ text }` type value, if present. */
function cemTypeText(type: JsonValue | undefined): string {
  if (isJsonObject(type)) {
    const { text } = type;
    if (isString(text)) {
      return text;
    }
  }
  return "";
}

/** A value as a field shows it: JSON for a structure, the string for anything else. */
function asText(value: JsonValue | undefined, indent = false): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (isNonNullObject(value)) {
    return indent ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  }
  return String(value);
}

// ─── The field plans ─────────────────────────────────────────────────────────

/**
 * What one field of one entry can be asked to do.
 *
 * The document hands back the entry's name and this field's key and nothing else, so this is where
 * `url` becomes "a `Request`'s URL". Rebuilt on every projection, which is what keeps a writer
 * closed over the def that is actually on screen.
 */
interface FieldPlan {
  /** What the projection put in the control — a commit equal to it is nothing happening. */
  value: string;
  /** What a KEYSTROKE is worth here: nothing (commit on leaving) or a debounced write. */
  live: "none" | "debounce";
  write?: (value: string) => void;
  check?: (checked: boolean) => void;
  press?: (action: string) => void;
  cell?: (row: string, cell: string, value: string) => void;
  cellCheck?: (row: string, cell: string, checked: boolean) => void;
  dropRow?: (row: string) => void;
  addRow?: () => void;
  addChip?: (value: string) => void;
  dropChip?: (chip: string) => void;
}

/** Every field of every entry the last projection drew, by `<entry>` and `<field key>`. */
const plans = new Map<string, FieldPlan>();

/** Every island the last projection drew, by `<entry>/<slot>`. See {@link paintIsland}. */
const islands = new Map<string, (host: HTMLElement) => void>();

/** Debounced writes in flight, by the same key as {@link plans}. */
const timers = new Map<string, DeferredEdit>();

/** Plugin schemas asked for and not yet answered, by cache key. See {@link externalFields}. */
const schemaRequests = new Set<string>();

/** The panel state and host hooks the last render was given — what an action acts against. */
let panelState: SignalsPanelState | null = null;
let panelCtx: SignalsPanelCtx | null = null;

/** One field's identity, as both maps key it. A state entry's name cannot contain a newline. */
function planKey(signal: string, fieldKey: string): string {
  return `${signal}\n${fieldKey}`;
}

/** Register what a field's controls do, and return the field the document draws. */
function field(
  spec: Partial<SignalFieldView> & { key: string; kind: SignalFieldKind; signal: string },
  plan?: FieldPlan,
): SignalFieldView {
  const view: SignalFieldView = {
    addLabel: "",
    buttons: [],
    cellRows: [],
    checked: false,
    chips: [],
    error: "",
    footer: "",
    hasError: false,
    hasFooter: false,
    label: "",
    mono: false,
    options: [],
    placeholder: "",
    prop: spec.prop ?? spec.label ?? spec.key,
    rows: "",
    segments: [],
    slot: "",
    span: false,
    value: "",
    ...spec,
  };
  plans.set(planKey(spec.signal, spec.key), {
    ...(plan ?? { live: "none", value: "" }),
    value: view.value,
  });
  return view;
}

/** A text row committed when the reader leaves it — the shape every `signalFieldRow` had. */
function textField(
  signal: string,
  key: string,
  label: string,
  value: string,
  write: (value: string) => void,
  extra: Partial<SignalFieldView> = {},
): SignalFieldView {
  return field(
    { key, kind: "text", label, signal, value, ...extra },
    { live: "none", value, write },
  );
}

/** A closed set of values, committed on the pick. */
function selectField(
  signal: string,
  key: string,
  label: string,
  values: readonly (string | { label: string; value: string })[],
  value: string,
  write: (value: string) => void,
): SignalFieldView {
  return field(
    {
      key,
      kind: "select",
      label,
      options: values.map((v) => (isString(v) ? { label: v, value: v } : v)),
      signal,
      value,
    },
    { live: "none", value, write },
  );
}

// ─── The editor, field by field ──────────────────────────────────────────────

/** The rename field, which every category starts with. */
function nameField(S: SignalsPanelState, name: string): SignalFieldView {
  const refused = renameError?.name === name ? renameError : null;
  const message = refused?.message ?? "";
  const shown = refused?.typed ?? name;
  return field(
    {
      error: message,
      hasError: message !== "",
      key: "name",
      kind: "text",
      label: "Name",
      prop: "Name",
      signal: name,
      value: shown,
    },
    {
      live: "none",
      value: shown,
      /*
       * Every refusal SAYS SO. A collision silently kept the old name while the field showed the
       * new one, so the panel and the document disagreed and only the canvas could tell you which
       * had won — and an empty name did the same. The expansion follows the rename so the editor
       * you are typing in is still the one on screen afterwards.
       */
      write: (v: string) => {
        const next = v.trim();
        if (next === name) {
          /* Putting the name back is not a rename, but it still ends the refusal, and the paint
             below is what takes the red line off the field. */
          renameError = null;
        } else if (!next) {
          renameError = { message: "A name is required.", name, typed: v };
        } else if (S.document.state?.[next]) {
          renameError = {
            message: `"${next}" is already defined by this document.`,
            name,
            typed: v,
          };
        } else {
          renameError = null;
          setDataRowExpanded(name, false);
          setDataRowExpanded(next, true);
          transactDoc(activeTab.value, (t) => mutateRenameDef(t, name, next));
        }
        repaint();
      },
    },
  );
}

/** The members of a declared `enum` a select can offer, or null when it offers none. */
function enumChoices(values: readonly unknown[]): (string | number)[] | null {
  const out = values.filter((v): v is string | number => isString(v) || isNumber(v));
  return out.length > 0 ? out : null;
}

/**
 * The Options field's text as the entry's `enum`: comma-separated values, trimmed, each once, in
 * the order typed. A numeric entry keeps only the numbers (an integer one only whole numbers), and
 * no values at all removes the `enum`, so the prop takes any value again.
 */
function parseOptions(text: string, type: string | undefined): (string | number)[] | undefined {
  const words = [...new Set(text.split(",").map((w) => w.trim()))].filter(Boolean);
  const numeric = type === "number" || type === "integer";
  const values: (string | number)[] = numeric
    ? words.flatMap((w) => {
        const n = Number(w);
        return Number.isFinite(n) && (type === "number" || Number.isInteger(n)) ? [n] : [];
      })
    : words;
  return values.length > 0 ? values : undefined;
}

/** The value of the Type option that stands for a hand-written inline schema. */
const INLINE_TYPE = "__inline__";

/** The primitive types the Type select always offers. */
const PRIMITIVE_TYPES = ["string", "integer", "number", "boolean", "array", "object"] as const;

/**
 * The Type select's options: the primitives, then the document's and the project's data shapes
 * (site-architecture.md §3.1). A type the file already says that the list would not offer is added,
 * so the select shows what the file holds.
 */
function typeChoices(S: SignalsPanelState, def: SignalDef): { label: string; value: string }[] {
  const definitions = typeDefinitionNames(S.document.$defs, projectState?.projectConfig?.$defs);
  const name = typeRefName(def.type);
  const choices = [
    ...PRIMITIVE_TYPES.map((v) => ({ label: v, value: v })),
    ...definitions.map((definition) => ({
      label: definition.name,
      value: typeRefFor(definition.name),
    })),
  ];
  if (name !== null && !definitions.some((definition) => definition.name === name)) {
    choices.push({ label: `${name} (not defined)`, value: typeRefFor(name) });
  }
  if (isNonNullObject(def.type) && name === null) {
    choices.unshift({ label: "Inline schema", value: INLINE_TYPE });
  }
  return choices;
}

/** The type a typed default is converted to: a primitive, or the primitive a data shape names. */
function coercionType(S: SignalsPanelState, def: SignalDef): string | undefined {
  if (isString(def.type)) {
    return def.type;
  }
  const ref = def.type?.$ref;
  if (!isString(ref)) {
    return undefined;
  }
  const schema = resolveTypeRef(ref, S.document.$defs, projectState?.projectConfig?.$defs)?.schema;
  const namedType = isJsonObject(schema) ? schema.type : undefined;
  return isString(namedType) ? namedType : undefined;
}

/** A plain value entry: its type, its default, and the CEM facts a custom element adds. */
function stateFields(S: SignalsPanelState, name: string, def: SignalDef): SignalFieldView[] {
  const patch = (value: DefPatch): void => {
    defaultRefusal = null;
    transactDoc(activeTab.value, (t) => mutateUpdateDef(t, name, value));
  };
  const defaultVal = asText(def.default);
  const primitive = isString(def.type) ? def.type : undefined;
  const refName = typeRefName(def.type);
  let typeValue = INLINE_TYPE;
  if (refName === null && def.type === undefined) {
    typeValue = "string";
  } else if (primitive !== undefined) {
    typeValue = primitive || "string";
  } else if (refName !== null) {
    typeValue = typeRefFor(refName);
  }
  const out: SignalFieldView[] = [
    selectField(name, "type", "Type", typeChoices(S, def), typeValue, (v) => {
      if (v === INLINE_TYPE) {
        return;
      }
      patch({ type: v.startsWith(DEFS_POINTER_PREFIX) ? { $ref: v } : v });
    }),
  ];
  if (primitive === "string" || !def.type) {
    out.push(
      selectField(name, "format", "Format", ["", "image", "date", "color"], def.format || "", (v) =>
        patch({ format: v || undefined }),
      ),
    );
  }
  const choosable =
    !def.type || (primitive !== undefined && ["string", "number", "integer"].includes(primitive));
  const choices = choosable && Array.isArray(def.enum) ? enumChoices(def.enum) : null;
  if (choosable && !isMediaFormat(def.format)) {
    out.push(
      textField(
        name,
        "enum",
        "Options",
        choices ? choices.map(String).join(", ") : "",
        (v: string) => patch({ enum: parseOptions(v, primitive) }),
        { placeholder: "Any value" },
      ),
    );
  }
  if (choices) {
    out.push(
      selectField(name, "default", "Default", ["", ...choices.map(String)], defaultVal, (v) =>
        patch({ default: choices.find((c) => String(c) === v) }),
      ),
    );
  } else if (isMediaFormat(def.format)) {
    out.push(
      field({
        key: "default",
        kind: "slot-field",
        label: "Default",
        prop: "Default",
        signal: name,
        slot: "media",
      }),
    );
    islands.set(`${name}/media`, (host) => {
      mountMediaPicker(host, "default", defaultVal, (v: string) =>
        patch({ default: v || undefined }),
      );
    });
  } else {
    const refused = defaultRefusal?.def === def ? defaultRefusal : null;
    const write = (v: string): void => {
      const coerced = coercionType(S, def);
      const numeric = coerced === "integer" || coerced === "number";
      /* An empty field on an entry with no default has nothing to refuse. */
      if (numeric && v.trim() === "" && def.default == null) {
        defaultRefusal = null;
        repaint();
        return;
      }
      /* Empty text, or text that is not a number, is refused and said so, never written as 0. */
      const message = numeric ? validateFieldValue({ type: coerced }, v.trim(), true) : "";
      if (message) {
        defaultRefusal = { def, message, typed: v };
        repaint();
        return;
      }
      defaultRefusal = null;
      let parsed: JsonValue = v;
      if (numeric) {
        parsed = Number(v);
      } else if (coerced === "boolean") {
        parsed = v === "true";
      } else if (coerced === "array" || coerced === "object") {
        try {
          // SAFETY: whatever `JSON.parse` returns without throwing is a JSON value.
          parsed = JSON.parse(v) as JsonValue;
        } catch {
          parsed = v;
        }
      }
      if (parsed === def.default) {
        repaint();
        return;
      }
      patch({ default: parsed });
    };
    out.push(
      textField(name, "default", "Default", refused?.typed ?? defaultVal, write, {
        error: refused?.message ?? "",
        hasError: refused !== null,
      }),
    );
  }
  out.push(
    textField(name, "description", "Description", def.description || "", (v) =>
      patch({ description: v || undefined }),
    ),
  );
  if (isCustomElementDoc(S)) {
    /* An attribute writes the entry its camel-cased name spells (spec.md §16.5), so the one name an
       entry can be observed as is its key in kebab case; an entry without one gets no control. */
    const spelling = observedAttributeFor(name);
    const observed =
      spelling !== null && Boolean(S.document.observedAttributes?.includes(spelling));
    if (spelling !== null && (observed || attributeCoercion(S.document.state?.[name]) !== null)) {
      out.push(
        field(
          {
            checked: observed,
            key: "observed",
            kind: "checkbox",
            label: `Observed as ${spelling}`,
            prop: "observed",
            signal: name,
          },
          {
            check: (checked) =>
              transactDoc(activeTab.value, (t) =>
                checked
                  ? mutateObserveAttribute(t, spelling)
                  : mutateUnobserveAttribute(t, spelling),
              ),
            live: "none",
            value: "",
          },
        ),
      );
    }
    if (observed || def.reflects) {
      out.push(
        field(
          {
            checked: Boolean(def.reflects),
            key: "reflects",
            kind: "checkbox",
            label: "Reflects",
            prop: "reflects",
            signal: name,
          },
          {
            check: (checked) =>
              /* One write: a typed observed entry carries its `attribute`, and this makes a Shape 1
                 value typed. */
              patch(
                checked && observed
                  ? { attribute: spelling, reflects: true }
                  : { reflects: checked || undefined },
              ),
            live: "none",
            value: "",
          },
        ),
      );
    }
    out.push(
      textField(
        name,
        "deprecated",
        "Deprecated",
        isString(def.deprecated) ? def.deprecated : "",
        (v) => patch({ deprecated: v || undefined }),
      ),
    );
  }
  return out;
}

/** A derived value: the expression, and the dependencies it was read out of. */
function computedFields(name: string, def: SignalDef): SignalFieldView[] {
  const expression = def.$compute || "";
  const out: SignalFieldView[] = [
    field(
      {
        key: "expression",
        kind: "multiline",
        label: "Expression",
        prop: "expression",
        rows: "2",
        signal: name,
        value: expression,
      },
      {
        live: "debounce",
        value: expression,
        write: (expr: string) => {
          const depMatches = expr.match(/\$[a-zA-Z_]\w*/g) || [];
          const deps = [...new Set(depMatches)].map((d) => stateRef(d));
          transactDoc(activeTab.value, (t) =>
            mutateUpdateDef(t, name, { $compute: expr, $deps: deps }),
          );
        },
      },
    ),
  ];
  if (def.$deps && def.$deps.length > 0) {
    out.push(
      field({
        key: "dependencies",
        kind: "note",
        label: "Dependencies",
        prop: "dependencies",
        signal: name,
        value: def.$deps.map((d: string) => stateRefLabel(d)).join(", "),
      }),
    );
  }
  return out;
}

/** A Request's `url` as text: the pointer of a `$ref`, the string otherwise. */
function requestUrlText(url: string | { $ref: string } | undefined): string {
  return isRef(url) ? url.$ref : (url ?? "");
}

/**
 * The timings a `Request`'s Timing select lists: `client`, `compiler` (fetched once while the site
 * builds) and `server`. A stored value none of those names stays listed, so an entry's timing is
 * never silently shown as another one.
 */
function requestTimings(stored: string | undefined): string[] {
  const offered = ["client", "compiler", "server"];
  return stored && !offered.includes(stored) ? [...offered, stored] : offered;
}

/** A fetched, stored or constructed value — one case per `$prototype`. */
function dataFields(S: SignalsPanelState, name: string, def: SignalDef): SignalFieldView[] {
  const patch = (value: DefPatch): void => {
    transactDoc(activeTab.value, (t) => mutateUpdateDef(t, name, value));
  };
  const proto = def.$prototype;

  if (proto === "Request") {
    /* A `$ref` url is shown as its pointer and edited in Code view, so no text field offers it as a
       string that would replace the binding. */
    const urlField = isRef(def.url)
      ? [
          field({
            key: "url",
            kind: "note",
            label: "URL",
            prop: "url",
            signal: name,
            value: requestUrlText(def.url),
          }),
        ]
      : [textField(name, "url", "URL", def.url || "", (v) => patch({ url: v }))];
    return [
      ...urlField,
      selectField(
        name,
        "method",
        "Method",
        ["GET", "POST", "PUT", "DELETE", "PATCH"],
        def.method || "GET",
        (v) => patch({ method: v }),
      ),
      selectField(
        name,
        "timing",
        "Timing",
        requestTimings(def.timing),
        def.timing || "client",
        (v) => patch({ timing: v }),
      ),
    ];
  }
  if (proto === "LocalStorage" || proto === "SessionStorage") {
    const stored = asText(def.default, true);
    return [
      textField(name, "key", "Key", def.key || "", (v) => patch({ key: v })),
      field(
        {
          key: "default",
          kind: "multiline",
          label: "Default",
          prop: "Default",
          rows: "3",
          signal: name,
          value: stored,
        },
        {
          live: "debounce",
          value: stored,
          write: (v: string) => {
            try {
              /* SAFETY: `JSON.parse` answers `any`, but whatever it returns without throwing is a
                 JSON value — and a document default is exactly that. */
              patch({ default: JSON.parse(v) as JsonValue });
            } catch {
              patch({ default: v });
            }
          },
        },
      ),
    ];
  }
  if (proto === "IndexedDB") {
    return [
      textField(name, "database", "Database", def.database || "", (v) => patch({ database: v })),
      textField(name, "store", "Store", def.store || "", (v) => patch({ store: v })),
      textField(name, "version", "Version", String(def.version || 1), (v) =>
        patch({ version: Math.trunc(Number(v)) || 1 }),
      ),
    ];
  }
  if (proto === "Cookie") {
    return [
      textField(name, "cookie", "Cookie", def.name || "", (v) => patch({ name: v })),
      textField(name, "default", "Default", String(def.default || ""), (v) =>
        patch({ default: v }),
      ),
    ];
  }
  if (proto === "Set" || proto === "Map" || proto === "FormData") {
    const isForm = proto === "FormData";
    const key = isForm ? "fields" : "default";
    const label = isForm ? "Fields" : "Default";
    const text =
      def.default !== undefined && def.default !== null
        ? JSON.stringify(def.default, null, 2)
        : isForm
          ? JSON.stringify(def.fields || {}, null, 2)
          : "";
    return [
      field(
        { key, kind: "multiline", label, prop: label, rows: "3", signal: name, value: text },
        {
          live: "debounce",
          value: text,
          write: (v: string) => {
            try {
              // SAFETY: whatever `JSON.parse` returns without throwing is a JSON value.
              patch({ [key]: JSON.parse(v) as JsonValue });
            } catch {}
          },
        },
      ),
    ];
  }
  return externalFields(S, name, def);
}

/**
 * An external `$prototype` — its source, and the config form its own schema describes.
 *
 * The schema arrives asynchronously and is cached, so the field list says "Loading schema…" once
 * and the fetch's resolution is what repaints the panel: with the form in it, or with a line saying
 * the class has none when the answer is `null`.
 */
function externalFields(S: SignalsPanelState, name: string, def: SignalDef): SignalFieldView[] {
  const patch = (value: DefPatch): void => {
    transactDoc(activeTab.value, (t) => mutateUpdateDef(t, name, value));
  };
  const importedPath = def.$prototype
    ? projectState?.projectConfig?.imports?.[def.$prototype]
    : null;
  /* The runtime's order, as `fetchPluginSchema` follows it: `$src`, the project's imports, then an
     enabled extension's manifest. A manifest class is named, not sourced, so it is drawn as the
     imported one is: its name, and no Source box to fill in. */
  const manifest =
    def.$src || importedPath || !def.$prototype
      ? undefined
      : extensionStateClasses().find((cls) => cls.name === def.$prototype);
  const out: SignalFieldView[] = [];

  if (importedPath || manifest) {
    out.push(field({ key: "prototype", kind: "hint", signal: name, value: def.$prototype || "" }));
  } else {
    out.push(
      textField(name, "src", keyToLabel("$src"), def.$src || "", (v) => {
        patch({ $src: v || undefined });
        forgetPluginSchema(`${v}::${def.$prototype}`);
      }),
      textField(name, "kind", keyToLabel("$prototype"), def.$prototype || "", (v) => {
        patch({ $prototype: v || undefined });
        forgetPluginSchema(`${def.$src}::${v}`);
      }),
    );
  }
  out.push(...scriptFields(name, def));
  if (def.$export) {
    out.push(
      textField(name, "export", keyToLabel("$export"), def.$export || "", (v) =>
        patch({ $export: v || undefined }),
      ),
    );
  }

  if (manifest?.stateAction) {
    out.push(...stateActionFields(S, name, manifest.stateAction));
  }
  const resolvedSrc = def.$src || importedPath || manifest?.path;
  if (!resolvedSrc || !def.$prototype) {
    return out;
  }
  const cacheKey = `${resolvedSrc}::${def.$prototype}`;
  if (!pluginSchemaCache.has(cacheKey) && pluginSchemaFailed(cacheKey)) {
    /* The lookup failed rather than answered (a backend that was down, a session that expired):
       said as that, not as "no form", and not asked again until the retry window has passed, so
       the repaint the failure causes does not loop on a backend that stays down. */
    out.push(
      field({
        key: "schema-failed",
        kind: "hint",
        signal: name,
        value: "Could not load the settings form.",
      }),
    );
    return out;
  }
  if (!pluginSchemaCache.has(cacheKey)) {
    out.push(
      field({ key: "schema-loading", kind: "hint", signal: name, value: "Loading schema…" }),
    );
    /* ONE request per schema, not one per repaint. `fetchPluginSchema` caches what it got but has
       nothing in flight to answer with, so two projections between the ask and the reply sent the
       same request twice — and the Navigator repaints on every document change. */
    if (!schemaRequests.has(cacheKey)) {
      schemaRequests.add(cacheKey);
      void fetchPluginSchema(def, {
        ...(S.documentPath != null && { documentPath: S.documentPath }),
      })
        /* Repaint on ANY answer, `null` included. This repainted only for a schema, so a `null`
           left "Loading schema…" on screen until something unrelated redrew the panel — which on
           a host that describes no class (the cloud, before it could) was never, so the entry
           read as forever loading. `fetchPluginSchema` caches an answer (`null` included) and
           remembers a failure for a while, so the repaint takes one of the branches beside this
           one rather than asking again. */
        .then(() => repaint())
        .finally(() => schemaRequests.delete(cacheKey));
    }
    return out;
  }
  const schema = pluginSchemaCache.get(cacheKey);
  if (!schema) {
    /* The answer is that there is no form: said, rather than drawn as nothing, so an entry with
       no settings is told apart from one whose rows failed to draw. */
    out.push(
      field({
        key: "schema-none",
        kind: "hint",
        signal: name,
        value: "No settings form for this class.",
      }),
    );
    return out;
  }
  if (schema.description) {
    out.push(field({ key: "schema-note", kind: "hint", signal: name, value: schema.description }));
  }
  out.push(field({ key: "schema", kind: "slot", signal: name, slot: "schema" }));
  islands.set(`${name}/schema`, (host) => {
    /* SAFETY: the cache holds what `fetchPluginSchema` read from the plugin's own schema export,
       which is a JSON Schema object; `JsonSchema` is the form's all-optional view of those same
       keywords. */
    placeSchemaForm(host, schema as JsonSchema, def, name, S);
  });
  return out;
}

/** What the last run of each entry's state action came to, keyed by the entry's mount key. */
const actionAnswers = new Map<string, string>();

/**
 * A class's state action on one entry: a button that runs it, and a line saying what the last run
 * came to. The mount reads the entry from the saved document, by its key `<document
 * path>#/state/<name>`, so a document never saved has no button.
 */
function stateActionFields(
  S: SignalsPanelState,
  name: string,
  action: NonNullable<ExtensionStateClass["stateAction"]>,
): SignalFieldView[] {
  if (!S.documentPath || !stateActionAvailable()) {
    return [];
  }
  const entry = `${S.documentPath}#/state/${name}`;
  const out = [
    field(
      {
        buttons: [
          {
            field: "action",
            icon: action.icon ?? "play",
            key: "run",
            label: action.label,
            signal: name,
          },
        ],
        key: "action",
        kind: "bar",
        label: action.label,
        prop: "Action",
        signal: name,
      },
      {
        live: "none",
        press: () => {
          actionAnswers.set(entry, `${action.label}…`);
          repaint();
          void runStateAction(action.post, entry).then((said) => {
            actionAnswers.set(entry, said);
            repaint();
          });
        },
        value: "",
      },
    ),
  ];
  const said = actionAnswers.get(entry);
  if (said !== undefined) {
    out.push(field({ key: "action-answer", kind: "hint", signal: name, value: said }));
  }
  return out;
}

/** Write one of the three CEM text columns, dropping the key when the value is emptied. */
function writeCemField<T extends CemParameter | CemEvent>(
  entry: T,
  column: string,
  value: string,
): T {
  if (column === "name") {
    return { ...entry, name: value };
  }
  if (column === "type") {
    const { type: _type, ...rest } = entry;
    /* SAFETY: `rest` is `entry` less `type`, which CemParameter and CemEvent both declare optional,
       so it is still a `T` whether `type` comes back as `{ text }` or stays dropped. */
    return (value ? { ...rest, type: { text: value } } : rest) as T;
  }
  const { description: _description, ...rest } = entry;
  /* SAFETY: `rest` is `entry` less `description`, which CemParameter and CemEvent both declare
     optional, so it is still a `T` whether `description` comes back or stays dropped. */
  return (value ? { ...rest, description: value } : rest) as T;
}

/** One text column of a CEM table. */
function cemCell(
  key: string,
  placeholder: string,
  value: string,
  grow: string,
): Omit<SignalCellView, "field" | "row" | "signal"> {
  return { checked: false, grow, key, kind: "text", label: placeholder, placeholder, value };
}

/** One row of a CEM table, with the identity every cell in it has to carry. */
function cemRow(
  signal: string,
  fieldKey: string,
  key: string,
  label: string,
  cells: Omit<SignalCellView, "field" | "row" | "signal">[],
): SignalCellRowView {
  return {
    cells: cells.map((cell) => ({ ...cell, field: fieldKey, row: key, signal })),
    field: fieldKey,
    key,
    removeLabel: `Remove ${label}`,
    signal,
  };
}

/** The CEM parameter editor, in whichever of its two views is open. */
function parameterField(name: string, def: SignalDef): SignalFieldView {
  const params = (def.parameters || []).map((p) => normParam(p));
  const advanced = advancedParamOpen.has(name);
  const write = (next: CemParameter[]): void => {
    transactDoc(activeTab.value, (t) =>
      mutateUpdateDef(t, name, { parameters: next.length > 0 ? next : undefined }),
    );
  };
  const plan: FieldPlan = {
    addChip: (value: string) => {
      const trimmed = value.trim();
      if (trimmed) {
        write([...params, { name: trimmed }]);
      }
    },
    addRow: () => {
      transactDoc(activeTab.value, (t) =>
        mutateUpdateDef(t, name, { parameters: [...params, { name: "" }] }),
      );
    },
    cell: (row: string, cell: string, value: string) => {
      const next = [...params];
      const current = next[Number(row)];
      if (!current) {
        return;
      }
      next[Number(row)] = writeCemField(current, cell, value);
      write(next);
    },
    cellCheck: (row: string, _cell: string, checked: boolean) => {
      const next = [...params];
      const current = next[Number(row)];
      if (!current) {
        return;
      }
      const { optional: _optional, ...rest } = current;
      next[Number(row)] = checked ? { ...rest, optional: true } : rest;
      write(next);
    },
    dropChip: (chip: string) => write(params.filter((_, j) => j !== Number(chip))),
    dropRow: (row: string) => write(params.filter((_, j) => j !== Number(row))),
    live: "none",
    press: (action: string) => {
      if (action !== "footer") {
        return;
      }
      if (advanced) {
        advancedParamOpen.delete(name);
      } else {
        advancedParamOpen.add(name);
      }
      repaint();
    },
    value: "",
  };

  if (!advanced) {
    const chips: SignalChipView[] = params.map((p, i) => ({
      field: "parameters",
      key: String(i),
      label: p.name || "?",
      removeLabel: `Remove ${p.name || "parameter"}`,
      signal: name,
    }));
    return field(
      {
        addLabel: "Add a parameter",
        chips,
        footer: "▸ Advanced",
        hasFooter: true,
        key: "parameters",
        kind: "chips",
        label: "Parameters",
        prop: "parameters",
        signal: name,
      },
      plan,
    );
  }
  return field(
    {
      addLabel: "Add parameter",
      cellRows: params.map((p, i) =>
        cemRow(name, "parameters", String(i), p.name || "parameter", [
          cemCell("name", "name", p.name || "", "1"),
          cemCell("type", "type", cemTypeText(p.type), "1"),
          cemCell("description", "desc", p.description || "", "2"),
          {
            checked: Boolean(p.optional),
            grow: "0",
            key: "optional",
            kind: "checkbox",
            label: "Optional",
            placeholder: "",
            value: "",
          },
        ]),
      ),
      footer: "▾ Basic",
      hasFooter: true,
      key: "parameters",
      kind: "rows",
      label: "Parameters",
      prop: "parameters",
      signal: name,
      span: true,
    },
    plan,
  );
}

/** The CEM emits editor — the same table shape, over `emits`. */
function emitsField(name: string, def: SignalDef): SignalFieldView {
  const emits = def.emits ?? [];
  const write = (next: CemEvent[]): void => {
    transactDoc(activeTab.value, (t) =>
      mutateUpdateDef(t, name, { emits: next.length > 0 ? next : undefined }),
    );
  };
  return field(
    {
      addLabel: "Add event",
      cellRows: emits.map((e, i) =>
        cemRow(name, "emits", String(i), e.name || "event", [
          cemCell("name", "event name", e.name || "", "1"),
          cemCell("type", "type", cemTypeText(e.type), "1"),
          cemCell("description", "description", e.description || "", "2"),
        ]),
      ),
      key: "emits",
      kind: "rows",
      label: "Emits",
      prop: "emits",
      signal: name,
      span: true,
    },
    {
      addRow: () => {
        transactDoc(activeTab.value, (t) =>
          mutateUpdateDef(t, name, { emits: [...emits, { name: "" }] }),
        );
      },
      cell: (row: string, cell: string, value: string) => {
        const next = [...emits];
        const current = next[Number(row)];
        if (!current) {
          return;
        }
        next[Number(row)] = writeCemField(current, cell, value);
        write(next);
      },
      dropRow: (row: string) => write(emits.filter((_, j) => j !== Number(row))),
      live: "none",
      value: "",
    },
  );
}

/**
 * The way from an entry to the module it names, when that module is the document's own (`spec.md`
 * §23.2): one button that opens the script in the Logic tab. An entry naming any other module gets
 * nothing, because that module is a file and the Files panel is the way to a file.
 */
function scriptFields(name: string, def: SignalDef): SignalFieldView[] {
  const doc = activeTab.value?.doc.document;
  const side = def.$src ? scriptRefSide(def.$src, doc ? moduleScriptIds(doc) : undefined) : null;
  if (side === null) {
    return [];
  }
  return [
    field(
      {
        buttons: [
          {
            field: "script",
            icon: "code",
            key: "editor",
            label: "Open in code editor",
            signal: name,
          },
        ],
        key: "script",
        kind: "bar",
        label: side === "server" ? "Server script" : "Script",
        prop: "Script",
        signal: name,
      },
      {
        live: "none",
        press: () => {
          openLogicTarget({ editing: { side, type: "script" }, surface: "function" });
        },
        value: "",
      },
    ),
  ];
}

/**
 * A function: what it is for, what it takes, what it emits, and its body.
 *
 * Structured bodies (`spec.md` §20) are a body MODE rather than a new entity: "Statements" is the
 * statement-card editor over `body: JxStatement[]`, "Code" is the text path over `body: string`.
 * Switching modes replaces the body with the other representation's empty seed — an explicit mode
 * change, nothing is converted.
 */
function functionFields(S: SignalsPanelState, name: string, def: SignalDef): SignalFieldView[] {
  const patch = (value: DefPatch): void => {
    transactDoc(activeTab.value, (t) => mutateUpdateDef(t, name, value));
  };
  const out: SignalFieldView[] = [
    textField(name, "description", "Description", def.description || "", (v) =>
      patch({ description: v || undefined }),
    ),
    parameterField(name, def),
  ];
  if (isCustomElementDoc(S)) {
    out.push(emitsField(name, def));
  }

  if (def.$src) {
    out.push(
      textField(name, "src", keyToLabel("$src"), def.$src || "", (v) =>
        patch({ $src: v || undefined }),
      ),
      textField(name, "export", keyToLabel("$export"), def.$export || "", (v) =>
        patch({ $export: v || undefined }),
      ),
      ...scriptFields(name, def),
    );
    return out;
  }

  const statementBody = Array.isArray(def.body) ? def.body : null;
  const statements = statementBody !== null;
  out.push(
    field(
      {
        buttons: statements
          ? []
          : [
              {
                field: "body",
                icon: "code",
                key: "editor",
                label: "Open in code editor",
                signal: name,
              },
            ],
        key: "body",
        kind: "bar",
        label: "Body",
        prop: "Body",
        segments: [
          {
            checked: ariaBoolean(statements),
            field: "body",
            key: "statements",
            label: "Statements",
            signal: name,
          },
          {
            checked: ariaBoolean(!statements),
            field: "body",
            key: "code",
            label: "Code",
            signal: name,
          },
        ],
        signal: name,
      },
      {
        live: "none",
        press: (action: string) => {
          if (action === "statements" && !statements) {
            patch({ body: [] });
            repaint();
          } else if (action === "code" && statements) {
            patch({ body: "" });
            repaint();
          } else if (action === "editor") {
            // Target AND reveal, in one call. See the formula button below.
            openLogicTarget({ editing: { defName: name, type: "def" }, surface: "function" });
          }
        },
        value: "",
      },
    ),
  );

  if (statementBody) {
    out.push(field({ key: "statements", kind: "slot", signal: name, slot: "statements" }));
    islands.set(`${name}/statements`, (host) => {
      mountStatementEditor(
        host,
        statementBody,
        (next) => {
          patch({ body: next });
          repaint();
        },
        {
          allowEventRef: true,
          emits: def.emits ?? [],
          // This editor is in the Navigator's Data panel; the Events tab's is not.
          region: NAVIGATOR_STATEMENTS_REGION,
          stateDefs: Object.keys(S.document.state || {}),
          stateEntries: S.document.state || {},
        },
      );
    });
    return out;
  }
  const source = isString(def.body) ? def.body : "";
  out.push(
    field(
      {
        key: "code",
        kind: "code",
        label: "Body",
        prop: "Body",
        rows: "3",
        signal: name,
        value: source,
      },
      { live: "debounce", value: source, write: (v: string) => patch({ body: v }) },
    ),
  );
  return out;
}

/** An assignment or a call the page performs — edited as a formula tree. */
function expressionFields(S: SignalsPanelState, name: string, def: SignalDef): SignalFieldView[] {
  const exprNode = def.$expression || { operator: "=", target: null };
  const out: SignalFieldView[] = [
    field(
      {
        buttons: [
          {
            field: "expression",
            icon: "align-bottom",
            key: "formula",
            label: "Open in formula workspace",
            signal: name,
          },
        ],
        key: "expression",
        kind: "bar",
        label: "Expression",
        prop: "Expression",
        signal: name,
      },
      {
        live: "none",
        /* One call, because a click is BOTH events: it names the target and it asks for the
           surface. Setting the field alone leaned on the dock's reveal effect, which fires at most
           once per target — so clicking this again after closing the dock was a dead click. It also
           left `editingFunction` set, and that one wins the tie. */
        press: () =>
          openLogicTarget({ editing: { defName: name, type: "def" }, surface: "formula" }),
        value: "",
      },
    ),
    field({ key: "editor", kind: "slot", signal: name, slot: "expression" }),
  ];
  islands.set(`${name}/expression`, (host) => {
    mountExpressionEditor(
      host,
      exprNode,
      (newNode) =>
        transactDoc(activeTab.value, (t) =>
          // Expression editors emit JSON expression nodes, written back as the editor built them.
          mutateUpdateDef(t, name, { $expression: newNode }),
        ),
      {
        allowEventRef: false,
        // Live-context evaluation in the canvas iframe, snapshot fallback (M6). The panel lives
        // In the Navigator, whose effect tracks the live results, so a fresh one repaints it.
        preview: livePreviewExpression(activeTab.value, `def:${name}`, exprNode, null),
        onInsertDef: (defName, vendored) =>
          transactDoc(activeTab.value, (t) =>
            /* SAFETY: the one caller is `applyCatalogPick`, vending a packaged formula's entry
               (`packagedFormulaEntries` in ui/formula-catalog.ts): the object literal
               `{ $description, $expression, parameters }`, copied from the formulas' JSON. */
            mutateAddDef(t, defName, vendored as Record<string, JsonValue>),
          ),
        stateDefs: Object.keys(S.document.state || {}),
        stateEntries: S.document.state || {},
      },
    );
  });
  return out;
}

/** Every field of one entry's editor, in the order they are read. */
function editorFields(S: SignalsPanelState, name: string, def: SignalDef): SignalFieldView[] {
  const head = nameField(S, name);
  switch (defCategory(def)) {
    case "state": {
      // A server function has no `$prototype`, so it is read as state: its way to the document's
      // Server script hangs here.
      const raw = S.document.state?.[name];
      return [
        head,
        ...stateFields(S, name, def),
        ...(isPlainStateEntry(raw) ? [canvasValueField(name, raw, S.ui?.stateValues[name])] : []),
        ...scriptFields(name, def),
      ];
    }
    case "computed": {
      return [head, ...computedFields(name, def)];
    }
    case "data": {
      return [head, ...dataFields(S, name, def)];
    }
    case "function": {
      return [head, ...functionFields(S, name, def)];
    }
    case "expression": {
      return [head, ...expressionFields(S, name, def)];
    }
    default: {
      return [head];
    }
  }
}

// ─── Plugin schema-driven form ───────────────────────────────────────────────

/**
 * Resolve a schema context pointer for signal config forms — a thin wrapper over the generic
 * `resolveContextPointer` making the content-type roots always-present (a missing section resolves
 * to `{}` → empty choices rather than a plain textfield): the parser's real descriptors point at
 * the `#/$context/content` root, while the deprecated `"$contentTypes"` string sentinel and the
 * legacy `#/$context/contentTypes` root keep resolving bit-for-bit for old class descriptors.
 *
 * Typed by the schema form's own context contract, which owns both what a `scope` is (the form's
 * value record, for `{@param}` substitution) and what an answer may be.
 */
const resolveSignalsContextPointer: SchemaFormContext["resolvePointer"] = (pointer, scope) => {
  if (pointer === "#/$context/content") {
    return projectState?.projectConfig?.content ?? {};
  }
  if (pointer === "$contentTypes" || pointer === "#/$context/contentTypes") {
    return projectState?.projectConfig?.contentTypes ?? {};
  }
  const options: ResolveContextOptions = { projectConfig: projectState?.projectConfig ?? {} };
  // The form hands over its own value record — the def being configured — for `{@param}` lookups.
  if (isJsonObject(scope)) {
    options.scope = scope;
  }
  return resolveContextPointer(pointer, options);
};

/**
 * Put the shared schema form into the node the document made for it.
 *
 * `ui/schema-form.ts` is a document too, and a document CLEARS the host it is given — so what comes
 * back is the form's own host element rather than a template, and this function's whole job is to
 * place it. Calling `mountSchemaForm` again with the same key updates the standing form in place,
 * which is what keeps the caret in a field across the repaint a commit provokes.
 *
 * @param {HTMLElement} host - The empty node the document drew
 * @param {JsonSchema} schema - The plugin's own schema
 * @param {SignalDef} def - The entry being configured
 * @param {string} name - The entry's name
 * @param {SignalsPanelState} S - The focused document
 */
function placeSchemaForm(
  host: HTMLElement,
  schema: JsonSchema,
  def: SignalDef,
  name: string,
  S: Pick<SignalsPanelState, "document" | "documentPath">,
  placement?: { formKey: string; rerender: () => void },
): void {
  const formKey = placement?.formKey ?? `signal:${name}`;
  const rerender = placement?.rerender ?? repaint;
  if (!schema.properties) {
    host.replaceChildren();
    return;
  }
  const properties = Object.fromEntries(
    Object.entries(schema.properties).filter(([prop]) => !STUDIO_RESERVED_KEYS.has(prop)),
  );
  /* SAFETY: `def` is a state entry read from the parsed document (JSON on disk), so every member
     is JSON; the typed members SignalDef names are views of those same JSON values. */
  const form = mountSchemaForm(formKey, { ...schema, properties }, def as JsonObject, {
    context: {
      fieldKeyPrefix: name,
      recordKey: S.documentPath ?? "",
      params: dynamicRouteParams(S.documentPath),
      resolvePointer: resolveSignalsContextPointer,
      // A config value may point at any signal but this one — a def that reads itself is a cycle.
      signals: bindableSignalNames(S.document).filter((signal) => signal !== name),
    },
    onChange: (patch) => transactDoc(activeTab.value, (t) => mutateUpdateDef(t, name, patch)),
    rerender,
  });
  if (form.parentNode !== host) {
    host.replaceChildren(form);
  }
}

/**
 * Mount the settings form of the active document's state entry `name` into `host`, outside the Data
 * panel: the Logic tab draws a bound handler entry's form under its binding, so an email message is
 * edited where it is bound. Each place keeps a form of its own (`formKey`), since one element
 * cannot stand in two panels. The schema is fetched once and `rerender` is asked to paint again
 * when it arrives; an entry with no form leaves the host empty.
 */
export function mountEntrySettings(
  host: HTMLElement,
  name: string,
  placement: { documentPath: string | null; formKey: string; rerender: () => void },
): void {
  const document = activeTab.value?.doc.document;
  const raw = document?.state?.[name];
  const def = raw === undefined ? {} : asSignalDef(raw);
  const proto = def.$prototype;
  const src =
    def.$src ||
    (proto && projectState?.projectConfig?.imports?.[proto]) ||
    extensionStateClasses().find((cls) => cls.name === proto)?.path;
  const cacheKey = `${src}::${proto}`;
  const schema = src && proto ? pluginSchemaCache.get(cacheKey) : undefined;
  if (!document || !schema) {
    host.replaceChildren();
    /* Asked once: not again while the question is out, and not again after a failure until its
       retry window has passed, so the repaint the answer causes cannot loop. */
    const unasked =
      !pluginSchemaCache.has(cacheKey) &&
      !pluginSchemaFailed(cacheKey) &&
      !schemaRequests.has(cacheKey);
    if (document && src && proto && unasked) {
      schemaRequests.add(cacheKey);
      void fetchPluginSchema(def, {})
        .then(() => placement.rerender())
        .finally(() => schemaRequests.delete(cacheKey));
    }
    return;
  }
  placeSchemaForm(
    host,
    // SAFETY: as in `externalFields`: the cache holds the class's own JSON Schema.
    schema as JsonSchema,
    def,
    name,
    { document, documentPath: placement.documentPath },
    { formKey: placement.formKey, rerender: placement.rerender },
  );
}

// ─── The projection ──────────────────────────────────────────────────────────

/**
 * ONE summary slot per row, and the resolved value wins it as soon as there is one.
 *
 * The row wants to say four things about an entry — its category, its name, how it is defined and
 * what it became — and a 240px Navigator fits three. Eliding both summaries to make room produced
 * "recentproje… C… Array(3)": two truncated descriptions and a truncated identity. So the
 * definition hint holds the slot until the canvas resolves a value and then steps aside for it, and
 * the full definition is one click down in fields — which is what the hint was abbreviating.
 *
 * The switch is whether the canvas has reported a scope AT ALL, not whether this entry appears in
 * it. An entry the canvas ran and did not produce is "pending", which is a fact about the value; a
 * panel opened before the canvas has rendered knows nothing about any of them, and guessing
 * "pending" for the whole list there would be a fact about the panel dressed up as one about data.
 *
 * ENTRIES THAT CANNOT HOLD A VALUE never get the column. A function and an assignment expression
 * are things the page DOES, not things it knows, and they are absent from the resolved scope for
 * exactly that reason — so the value column called all eight of a component's `setFilter` handlers
 * "pending", which reads as "still loading" for something that will never load.
 */
function summary(
  name: string,
  def: SignalDef,
  live: JsonValue | undefined,
  resolved: boolean,
  standing: Standing = {},
): Pick<SignalRowView, "summary" | "summaryTitle" | "summaryTone"> {
  /* A value set for the canvas comes first: it is what the canvas is drawing, and a row that went
     on showing the document's own value would be describing a page nobody is looking at. */
  if (standing.set !== undefined) {
    const text = stateValueText(standing.set);
    return {
      // An empty text is a value too, and `= ` alone reads as a row that failed to draw one.
      summary: `= ${text === "" ? '""' : text}`,
      /* The value again, whole: the slot beside a name holds about ten characters, so anything
         longer is drawn cut off and this is where it is read. */
      summaryTitle: `Set for the canvas: ${text === "" ? "an empty text" : text}. The document is unchanged.`,
      summaryTone: "override",
    };
  }
  /* Then what the canvas could not get (studio.md §4.5): a request or a server function with no
     answer says which of the three reasons it is, instead of a `null` that reads as a value. In a
     word or two, because that is what the slot holds: "Could not load" and "Runs on the live page"
     were both drawn cut off in it. The phrase is the tooltip's and the editor's last line. */
  const { status } = standing;
  if (status?.status === "failed") {
    return {
      summary: ROW_FAILED,
      summaryTitle: status.error ?? FAILED_NOTE,
      summaryTone: "failed",
    };
  }
  if (status?.status === "not-run") {
    return {
      summary: ROW_NOT_RUN,
      summaryTitle: "The canvas does not run this entry. It runs on the live page.",
      summaryTone: "not-run",
    };
  }
  if (status?.status === "pending") {
    return {
      summary: PENDING_NOTE,
      summaryTitle: "The canvas is waiting for this entry's answer",
      summaryTone: "pending",
    };
  }
  if (!resolved || holdsNoValue(def)) {
    const hint = defHint(name, def);
    return { summary: hint, summaryTitle: hint, summaryTone: "hint" };
  }
  return {
    summary: dataTypeLabel(live),
    summaryTitle: "What this resolved to on the canvas",
    summaryTone: unwrapSignal(live) === null ? "pending" : "value",
  };
}

/**
 * A function, an assignment and a formula with parameters have no value of their own: the first two
 * are things the page does, and the third is called rather than read.
 */
function holdsNoValue(def: SignalDef): boolean {
  return (
    defCategory(def) === "function" ||
    (def.$expression != null &&
      (isActionExpression(def.$expression) || (def.parameters?.length ?? 0) > 0))
  );
}

/** A failed entry's row summary: {@link FAILED_NOTE} in a word. */
const ROW_FAILED = "Failed";

/** A not-run entry's row summary: {@link NOT_RUN_NOTE} in two. */
const ROW_NOT_RUN = "Not run";

/** What the canvas says about one entry beyond its value. */
interface Standing {
  /** Where a remote entry stands, as the frame last reported it. */
  status?: EntryStatus | undefined;
  /** The value set for the canvas, when one is. */
  set?: JsonValue | undefined;
}

/**
 * The control that sets a plain entry's value for the canvas (`canvas.setStateValue`, studio.md
 * §4.5): a picker for a boolean or an entry with declared options, a text field for anything else.
 * Empty is "the document's own value", which is also what clearing means, so the field needs no
 * second control to undo itself; the row carries a button for that all the same, since the row is
 * what is on screen when the editor is closed.
 *
 * A value that IS the document's own clears too, whichever option or text says it. Kept, it would
 * mark the row as set while the canvas drew exactly what the document says, and the mark exists to
 * say the two differ.
 */
function canvasValueField(
  name: string,
  def: JxStateDefinition | undefined,
  set: JsonValue | undefined,
): SignalFieldView {
  const control = stateValueControl(def);
  const value = set === undefined ? "" : stateValueText(set);
  const own = documentStateValue(def);
  const write = (text: string): void => {
    const parsed = text === "" ? null : parseStateValue(text, def);
    const same = own !== undefined && JSON.stringify(parsed) === JSON.stringify(own);
    void runActiveReported(
      "canvas.setStateValue",
      { key: name, value: same ? null : parsed },
      "Data",
    );
  };
  const placeholder = `The document's: ${control.documentText || "nothing"}`;
  if (control.choices) {
    return field(
      {
        key: "canvasValue",
        kind: "select",
        label: "On canvas",
        options: [
          { label: placeholder, value: "" },
          ...control.choices.map((choice) => ({ label: choice, value: choice })),
        ],
        prop: "canvasValue",
        signal: name,
        value,
      },
      { live: "none", value, write },
    );
  }
  return textField(name, "canvasValue", "On canvas", value, write, {
    placeholder,
    prop: "canvasValue",
  });
}

/**
 * Why the canvas has no answer for an entry, as the last line of its editor: the reason a failed
 * one failed, and the whole phrase for one the canvas does not run, whose row has room for two
 * words of it.
 */
function failureFields(name: string, status: EntryStatus | undefined): SignalFieldView[] {
  if (status?.status === "not-run") {
    return [
      field({
        key: "canvasNotRun",
        kind: "note",
        label: "On canvas",
        prop: "canvasNotRun",
        signal: name,
        value: `${NOT_RUN_NOTE}. The canvas does not run this entry.`,
      }),
    ];
  }
  if (status?.status !== "failed") {
    return [];
  }
  return [
    field({
      key: "canvasFailure",
      kind: "note",
      label: "On canvas",
      prop: "canvasFailure",
      signal: name,
      value: `${FAILED_NOTE}: ${status.error ?? "no reason was given"}. Refresh asks again.`,
    }),
  ];
}

/** The five categories, in the order the panel lists them. */
const CATEGORY_LABELS: readonly { key: string; label: string }[] = [
  { key: "state", label: "State" },
  { key: "computed", label: "Computed" },
  { key: "data", label: "Data" },
  { key: "expression", label: "Expressions" },
  { key: "function", label: "Functions" },
];

/**
 * The picker's fixed rows.
 *
 * GROUPED rather than divided: `jx-select` draws both halves of a group's delimiter, so the three
 * unlabelled `sp-menu-divider`s this replaces are named runs a reader can aim at.
 */
const ADD_GROUPS: readonly SurfaceOptionGroup[] = [
  {
    id: "values",
    label: "Values",
    rows: [
      { label: "Value", value: "state" },
      { label: "Computed", value: "computed" },
    ],
  },
  {
    id: "sources",
    label: "Data sources",
    rows: [
      { label: "Fetch from a URL", value: "request" },
      { label: "LocalStorage", value: "localStorage" },
      { label: "SessionStorage", value: "sessionStorage" },
      { label: "IndexedDB", value: "indexedDB" },
      { label: "Cookie", value: "cookie" },
      { label: "Set", value: "set" },
      { label: "Map", value: "map" },
      { label: "FormData", value: "formData" },
      { label: "From a module…", value: "external" },
    ],
  },
  {
    id: "logic",
    label: "Logic",
    rows: [
      { label: "Expression", value: "expression" },
      { label: "Function", value: "function" },
    ],
  },
];

/** Everything the surface should be showing, from the panel state it was last handed. */
export function signalsView(S: SignalsPanelState, ctx: SignalsPanelCtx): SignalsView {
  plans.clear();
  islands.clear();

  const defs = S.document.state || {};
  const entries = Object.entries(defs);
  /* What the canvas actually resolved these to. `S.canvas` is the session's canvas record, so this
     costs a property read — the panel already had the scope in hand.
     SAFETY: the canvas scope's one writer (iframe-host.ts, on a `dataScope` message) stores that
     message's `scope`, a JsonObject of deep-cloned values (serialize-scope.ts). */
  const liveScope = (S.canvas?.scope ?? null) as JsonObject | null;
  const scope = liveScope ?? {};
  /* A Refresh is out and the canvas has not answered. Read off the tab, so it survives the repaints
     between the press and the `dataScope` that ends it. */
  const refreshing = S.canvas?.refreshing === true;

  /* Warm the extensions payload so manifest state classes appear in the add picker (the panel
     re-renders constantly; loadExtensions memoizes, so this is a one-time fetch per project). */
  void loadExtensions();

  const grouped = new Map<string, [string, SignalDef][]>(
    CATEGORY_LABELS.map(({ key }) => [key, []]),
  );
  for (const [name, raw] of entries) {
    grouped.get(defCategory(raw))?.push([name, asSignalDef(raw)]);
  }

  const categories: SignalCategoryView[] = [];
  for (const { key, label } of CATEGORY_LABELS) {
    const items = grouped.get(key) ?? [];
    if (items.length === 0) {
      continue;
    }
    const rows: SignalRowView[] = items.map(([name, def]) => {
      const expanded = isDataRowExpanded(name);
      const live = scope[name];
      const set = isPlainStateEntry(defs[name]) ? S.ui?.stateValues[name] : undefined;
      const showLive = !holdsNoValue(def);
      if (expanded && showLive) {
        islands.set(`${name}/tree`, (host) => {
          paintDataTree(host, unwrapSignal(live), name, repaint);
        });
      }
      return {
        badge: defBadgeLabel(def),
        category: defCategory(def),
        categoryLabel: label,
        clearLabel: `Use the document's value of ${name}`,
        deleteLabel: `Delete ${name}`,
        expanded,
        fields: expanded
          ? [
              ...editorFields(S, name, def),
              ...failureFields(name, S.canvas?.bindings?.entries[name]),
            ]
          : [],
        key: name,
        liveLabel: "Resolved to",
        showLive,
        name,
        overridden: set !== undefined,
        ...summary(name, def, live, liveScope !== null, {
          set,
          status: S.canvas?.bindings?.entries[name],
        }),
      };
    });
    categories.push({ key, label: `${label} (${items.length})`, open: categoryOpen(key), rows });
  }

  const groups = [...ADD_GROUPS];
  const imports = projectState?.projectConfig?.imports;
  if (imports) {
    groups.splice(2, 0, {
      id: "imports",
      label: "Project imports",
      rows: Object.keys(imports).map((k) => ({ label: k, value: `import:${k}` })),
    });
  }
  // A class an import shadows is not what its name resolves to (specs/extensions.md §3).
  const shadowed = getEffectiveImports(S.document.imports);
  const classes = extensionStateClasses().filter((cls) => !Object.hasOwn(shadowed, cls.name));
  if (classes.length > 0) {
    groups.splice(imports ? 3 : 2, 0, {
      id: "extensions",
      label: "Extensions",
      rows: classes.map((cls) => ({ label: cls.name, value: `ext:${cls.name}` })),
    });
  }

  return {
    addGroups: groups,
    addOptions: [{ label: "+ Add…", value: "" }],
    addValue: "",
    categories,
    emptyMessage:
      "Data lives here — values this page can read, compute or fetch, " +
      "ready to bind to any element.",
    listState: listedWhen(entries.length > 0),
    refreshState: ctx.refreshData && entries.length > 0 ? (refreshing ? "busy" : "idle") : "none",
    refreshing,
  };
}

// ─── Adding an entry ─────────────────────────────────────────────────────────

/** The first free name of the form `<base>`, `<base>1`, `<base>2`… */
function freeName(S: SignalsPanelState, base: string): string {
  let candidate = base;
  let i = 1;
  while (S.document.state && S.document.state[candidate]) {
    candidate = base + i;
    i += 1;
  }
  return candidate;
}

/**
 * Add a def from one of the built-in templates under a free name, and expand it for editing. Shared
 * by the "+ Add…" picker and the panel's empty state, so both create the same thing.
 */
function addTemplateDef(type: string, S: SignalsPanelState): void {
  const template = DEF_TEMPLATES.get(type);
  if (!template) {
    return;
  }
  const name = freeName(S, type === "function" ? "newFunction" : "$newSignal");
  transactDoc(activeTab.value, (t) => mutateAddDef(t, name, structuredClone(template)));
  setDataRowExpanded(name, true);
  repaint();
}

/** The name a prototype-backed entry is created under: `$contentCollection` for `ContentCollection`. */
function prototypeName(S: SignalsPanelState, proto: string): string {
  return freeName(S, `$${proto.charAt(0).toLowerCase()}${proto.slice(1)}`);
}

/** Create the entry the picker names — a template, an extension class, or a project import. */
function addSignalOfType(type: string): void {
  const S = panelState;
  if (!S || !type) {
    return;
  }
  /* Extension-manifest state classes ("ext:Session"): no $src needed — the registry resolves them;
     the descriptor's stateDefaults seed the def (e.g. timing "client"). */
  if (type.startsWith("ext:")) {
    const proto = type.slice(4);
    const cls = extensionStateClasses().find((c) => c.name === proto);
    const name = prototypeName(S, proto);
    transactDoc(activeTab.value, (t) =>
      mutateAddDef(t, name, {
        $prototype: proto,
        ...cls?.stateDefaults,
      }),
    );
    setDataRowExpanded(name, true);
    repaint();
    return;
  }
  /* A project import ("import:ContentCollection") is the prototype name and nothing else — the
     registry resolves the path. The schema is NOT fetched here: the entry is opened, and an open
     entry's field list is what asks for it (see {@link externalFields}), which repaints when it
     lands. Fetching in both places sent the same request twice. */
  if (type.startsWith("import:")) {
    const proto = type.slice(7);
    const name = prototypeName(S, proto);
    transactDoc(activeTab.value, (t) => mutateAddDef(t, name, { $prototype: proto }));
    setDataRowExpanded(name, true);
    repaint();
    return;
  }
  addTemplateDef(type, S);
}

// ─── The panel ───────────────────────────────────────────────────────────────

/** Ask the Navigator to paint again. Every action ends here or in a transaction. */
function repaint(): void {
  panelCtx?.renderLeftPanel();
}

/** The plan a control names, or `undefined` if the projection has moved on without it. */
function planFor(signal: string, fieldKey: string): FieldPlan | undefined {
  return plans.get(planKey(signal, fieldKey));
}

/** Write a value now, cancelling any debounce that was waiting to write the same field. */
function commitNow(signal: string, fieldKey: string, value: string): void {
  const key = planKey(signal, fieldKey);
  timers.get(key)?.cancel();
  timers.delete(key);
  const plan = plans.get(key);
  if (!plan?.write || value === plan.value) {
    return;
  }
  plan.write(value);
}

/** Everything a control in the document may ask for. */
const ACTIONS: SignalsActions = {
  addChip: (signal, fieldKey, value) => planFor(signal, fieldKey)?.addChip?.(value),
  addRow: (signal, fieldKey) => planFor(signal, fieldKey)?.addRow?.(),
  addSignal: (type) => addSignalOfType(type),
  checkCell: (signal, fieldKey, row, cell, checked) =>
    planFor(signal, fieldKey)?.cellCheck?.(row, cell, checked),
  checkField: (signal, fieldKey, checked) => planFor(signal, fieldKey)?.check?.(checked),
  clearValue: (name) => {
    void runActiveReported("canvas.setStateValue", { key: name, value: null }, "Data");
  },
  commitField: (signal, fieldKey, value) => commitNow(signal, fieldKey, value),
  dropChip: (signal, fieldKey, chip) => planFor(signal, fieldKey)?.dropChip?.(chip),
  dropRow: (signal, fieldKey, row) => planFor(signal, fieldKey)?.dropRow?.(row),
  dropSignal: (name) => transactDoc(activeTab.value, (t) => mutateRemoveDef(t, name)),
  editCell: (signal, fieldKey, row, cell, value) =>
    planFor(signal, fieldKey)?.cell?.(row, cell, value),
  /*
   * What a KEYSTROKE is worth is the field's own answer, which is why the document asks the same
   * question of every control and this decides. A rename committed per keystroke would rename the
   * entry eight times on the way to a nine-letter name.
   */
  inputField: (signal, fieldKey, value) => {
    const key = planKey(signal, fieldKey);
    const plan = plans.get(key);
    if (!plan?.write || plan.live === "none") {
      return;
    }
    timers.get(key)?.cancel();
    timers.set(
      key,
      deferEdit(() => {
        timers.delete(key);
        plans.get(key)?.write?.(value);
      }, CODE_DEBOUNCE),
    );
  },
  pressField: (signal, fieldKey, action) => planFor(signal, fieldKey)?.press?.(action),
  refresh: () => {
    panelCtx?.refreshData?.();
    repaint();
  },
  setCategory: (key, open) => {
    const tab = activeTab.value;
    if (!tab) {
      return;
    }
    tab.session.ui.dataCategories = { ...tab.session.ui.dataCategories, [key]: open };
    repaint();
  },
  toggleRow: (name) => {
    setDataRowExpanded(name, !isDataRowExpanded(name));
    repaint();
  },
};

/**
 * Fill one island: the four foreign surfaces an entry's editor embeds, plus its value tree.
 *
 * The painters are closures the projection built, so each is already holding the def that is on
 * screen; a host whose entry has since gone finds nothing and is emptied rather than being painted
 * from a stale closure.
 *
 * @param {HTMLElement} host - The empty node the document drew
 * @param {string} signal - The entry it belongs to
 * @param {string} slot - `expression`, `statements`, `media`, `schema` or `tree`
 */
function paintIsland(host: HTMLElement, signal: string, slot: string): void {
  const painter = islands.get(`${signal}/${slot}`);
  if (painter) {
    painter(host);
    return;
  }
  host.replaceChildren();
}

/** The mounted surface, and the container it is standing in. */
let standing: { handle: SignalsSurfaceHandle; host: HTMLElement } | null = null;

/**
 * Draw the Data panel — mounting the document the first time, and projecting into it every time
 * after.
 *
 * The document goes into `.panel-content`, not into the `.panel-body` this is handed, because only
 * one of them is the node lit renders this panel's body into, and appending to the other would
 * leave the panel drawn under whatever the Navigator paints next.
 *
 * A container that has CHANGED means the Navigator rebuilt the panel, so the panel-local record of
 * which parameter editor is in its advanced view — and which rename was refused — starts over with
 * it. Neither belongs to the document, and neither should outlive the panel that was showing it.
 *
 * @param {HTMLElement} host - The painted `.panel-body`
 * @param {SignalsPanelState} S - The focused document, as the Navigator reads it
 * @param {SignalsPanelCtx} ctx - The repaint, and the Refresh verb
 */
export function mountSignalsPanel(
  host: HTMLElement,
  S: SignalsPanelState,
  ctx: SignalsPanelCtx,
): void {
  const container = host.querySelector<HTMLElement>(".panel-content") ?? host;
  panelState = S;
  panelCtx = ctx;
  /* A row the reader collapsed took its tree's host out of the page, and the tree registry holds a
     host by reference — this is the one moment a closed tree can be taken down. */
  disposeDetachedDataTrees();
  if (standing && (standing.host !== container || !standing.handle.attached())) {
    standing.handle.dispose();
    standing = null;
    advancedParamOpen.clear();
    schemaRequests.clear();
    renameError = null;
    defaultRefusal = null;
  }
  const view = signalsView(S, ctx);
  if (standing) {
    standing.handle.update(view);
    return;
  }
  standing = {
    handle: mountSignalsSurface(container, view, ACTIONS, paintIsland),
    host: container,
  };
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/* THE ROW VERB IS `data.expandRow` — one gesture, one command.
   `state.selectSignal` opened exactly one editor and `data.expandRow` opened any number of value
   trees, on the same rows, from two panels. Merging the panels merged the verbs, and the survivor
   is the one that names the state it ends in (`{expanded: false}` collapses, running it twice
   photographs the same picture) rather than the one whose only argument was a new selection. */

/** The state entries the open document defines. */
function definedSignalNames(): string[] {
  return Object.keys(activeTab.value?.doc.document.state ?? {});
}

/* THE VERB NEEDS NOTHING FROM ITS HOST ANY MORE.
   `SignalsCommandDeps` carried `renderLeftPanel` for `state.selectSignal`, which is gone; the one
   verb left reveals its own surface through `openLogicTarget`. A dep with no reader is an
   invitation to write the wrong thing through it, which is why the parameter went with it. */

/**
 * Open a state entry's formula in the Bottom dock.
 *
 * It used to be an XPath press matching the row's RENDERED NAME, which R1
 * (`scripts/screenshots/README.md`) forbids outright: a panel that starts eliding long names, or
 * grouping differently, breaks a shot by improving the app. The document defines these names, so
 * the document is what validates them.
 *
 * It defaults its target to the one open Data row — the button it replaces is rendered inside that
 * entry's own editor, so "the one that is open" is what a reader means, and with several open it
 * asks rather than guesses. It REFUSES a signal with no `$expression`: the workspace edits an
 * expression tree, and opening it over a plain state entry used to paint an empty canvas takeover.
 *
 * It goes through `openLogicTarget` rather than the canvas repaint it used to fire, for the same
 * reason the panel BUTTONS do. A command is the palette's and the automation's door:
 * `formula.editDef` and `formula.editEvent` both leave the surface on screen when they return, and
 * a verb that merely arms a dock the user has collapsed would report success while showing nothing.
 * The reveal is idempotent.
 *
 * @returns {AnyCommand[]}
 */
export function signalsCommands(): AnyCommand[] {
  /** The named entry, or a refusal listing what the document does define. */
  function requireDef(commandId: string, name: string): SignalDef {
    const def = activeTab.value?.doc.document.state?.[name];
    if (!def) {
      const defined = definedSignalNames();
      throw new RangeError(
        `command "${commandId}" argument "name": "${name}" is not a state entry this document ` +
          `defines — it defines: ${defined.length > 0 ? defined.join(", ") : "nothing"}`,
      );
    }
    return asSignalDef(def);
  }

  return [
    {
      args: {
        additionalProperties: false,
        properties: {
          defName: stringProperty(
            "The state entry whose $expression to edit. Defaults to the selected one.",
          ),
        },
        required: [],
        type: "object",
      },
      category: "Document",
      id: "formula.openWorkspace",
      level: "document",
      menus: ["palette"],
      group: "5_data",
      requires: "a selected state entry that holds a formula",
      when: (ctx) => ctx.document.open,
      run: (_commandCtx, args) => {
        const named = optionalStringArg("formula.openWorkspace", args, "defName");
        // With no argument the target is the one open row — and only if there is exactly one.
        // Multiple rows open is now the normal state of this panel, so "the selected one" has to
        // Refuse an ambiguous answer rather than pick the first key it happens to enumerate.
        const open = expandedDataRows();
        const defName = named ?? (open.length === 1 ? open[0]! : null);
        if (defName === null) {
          throw new RangeError(
            open.length > 1
              ? `command "formula.openWorkspace" needs a target: ${open.length} Data rows are ` +
                  `open (${open.join(", ")}), so pass "defName"`
              : `command "formula.openWorkspace" needs a target: pass "defName", or open a state ` +
                  `entry's row first with data.expandRow`,
          );
        }
        const def = requireDef("formula.openWorkspace", defName);
        if (!def.$expression) {
          throw new RangeError(
            `command "formula.openWorkspace" argument "defName": "${defName}" holds no ` +
              `$expression — the workspace edits formulas, and this entry is not one`,
          );
        }
        // The workspace reads its target off the tab; the Bottom dock's Logic tab is where it
        // Draws. Nothing on the canvas depends on this field any more.
        openLogicTarget({ editing: { defName, type: "def" }, surface: "formula" });
      },
      title: "Open Formula Workspace",
    },
  ];
}

/**
 * Register the State panel's verbs.
 *
 * @param {CommandRegistry} registry
 */
export function registerSignalsCommands(registry: CommandRegistry): void {
  registry.registerAll(signalsCommands());
}

/* THE STATE PANEL IS GONE, AND ITS EDITOR IS IN DATA — `panels/data-explorer.ts`.
   It was registered here `rail: false`, waiting for its merge into Data (§5.6), and the merge did
   not follow: the button was removed and the editor was left reachable only by typing "State" into
   the palette. Declaring a state variable — or a component property, which is a state entry with a
   default — is not an advanced move to hide behind a search box, so the entry list is now the Data
   panel's own document and there is no second record. A stored `leftTab: "state"` migrates to
   `data` in `shell.ts`. */
