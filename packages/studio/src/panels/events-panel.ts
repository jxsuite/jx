/// <reference lib="dom" />
/**
 * The Logic tab — everything about how this element BEHAVES. The FLOW behind the `logic-panel`
 * surface.
 *
 * The inspector is split by task rather than by data type (§6), and this is the tab that gained by
 * it. Wiring a `$switch`, wiring a repeater to a collection and wiring a click handler are one job;
 * they were three, split across two tabs, because a `$switch` is stored as a property and a click
 * handler is stored as a property-shaped function, and the old split followed the storage. So Logic
 * is now:
 *
 * - **Repeating list** — the `$prototype: "Array"` node's items / filter / sort, and its template.
 * - **Condition** — the `$switch` expression and its cases.
 * - **Events** — declared events, bindings, inline bodies, expressions.
 * - **Observed Attributes · CSS Properties · CSS Parts** — a custom element's outward contract.
 *
 * **The markup left.** It is `surfaces/logic-panel.json`, mounted by `surfaces/logic-panel.ts`, and
 * what is here is the part that was never markup: what the selection is, which rungs a position
 * permits, what a handler holds, which elements of a multi-selection disagree about a key, and what
 * a gesture writes.
 *
 * **This tab never went through the Inspector's scheduler.** The deleted
 * `panels/panel-scheduler.ts` deferred a repaint while focus was inside the dock, because a lit
 * re-render would take the node a reader is typing into. A document does not have that problem —
 * one runtime effect per bound property, and an equal write is skipped — so the tab watches the
 * facts it draws and re-projects, and `right-panel.ts` leaves its container alone exactly as it
 * leaves the assistant's.
 *
 * Three things the conversion settled, and each was a defect rather than a translation:
 *
 * - **A binding had two controls that did the same thing.** The provenance chip cleared the key and
 *   the trash button beside it cleared the same key. studio-ui-guidelines.md §12.5 calls a second
 *   list of actions a defect; there is one control now, and it carries the dot that says whether
 *   the selection agrees.
 * - **The sections would not stay shut.** Repeating list, Condition and Events were rendered with a
 *   hard-coded `open`, so collapsing one lasted until the next repaint. They persist through
 *   `inspectorSections` like every other section in the dock.
 * - **The event NAME is free-form without being a bespoke combobox.** It was a `jx-value-selector`
 *   — a LitElement over Spectrum, dual-mode, with its own popover — for a field that needs a short
 *   list of suggestions and the ability to refuse none of them. It is the kit's menu plus the one
 *   prompt dialog Studio already has.
 *
 * @docs studio/logic/events
 */

import { parseStateRef, stateRef } from "../ui/state-pointer";
import { switchCaseNames } from "../canvas/switch-cases";
import { runActiveReported } from "../commands/run-reported";
import { getNodeAtPath } from "@jxsuite/schema/doc-ops";
import { cssPartCarriers } from "@jxsuite/schema/cem-manifest";
import { resolveShadowMode } from "@jxsuite/runtime/css";
import { projectState } from "../store";
import { activeTab } from "../workspace/workspace";
import { primarySelection, unifyValues } from "../tabs/selection";
import {
  mutateAddDef,
  mutateAddSwitchCase,
  mutateObserveAttribute,
  mutateRemoveSwitchCase,
  mutateRepairAttribute,
  mutateRenameSwitchCase,
  mutateUnobserveAttribute,
  mutateUpdateProperty,
  transactDoc,
} from "../tabs/transact";
import { attributeCandidates, observedRows, unlinkedEntries } from "../services/component-contract";
import { clickAnythingTo, openPageAction, staleSelectionMessage } from "./empty-state";
import { mountExpressionEditor } from "../ui/expression-editor";
import { fieldCommits } from "../ui/field-input";
import { CODE_DEBOUNCE } from "../ui/timing";
import { mountStatementEditor } from "./statement-editor";
import { notify } from "../services/notify";
import { inspectorStatementsRegion } from "../ui/regions";
import { livePreviewExpression } from "../services/live-preview";
import { trackLivePreviews } from "../services/live-preview-revision";
import {
  effectiveSlotMode,
  hasStashedSlotValue,
  slotModeSeed,
  stashSlotValue,
  stateRefOptions,
  switchSlotMode,
} from "../ui/dynamic-slot";
import { VALUE_SOURCE_LABELS, capsForPosition, slotCaps, slotMode } from "../ui/value-source";
import { cloneValue } from "../tabs/doc-op-apply";
import { openMenu } from "../surfaces/menu";
import type { MenuRowProjection } from "../surfaces/menu";
import { showPromptDialog } from "../ui/layers";
import { effect, effectScope } from "../reactivity";
import {
  bindableSignalNames,
  boundLiteralDefault,
  isInspectorSectionOpen,
  mapListSignalsFor,
  mapSignalsFor,
  setInspectorSection,
} from "./properties-panel";
import { extensionStateClasses, isCustomElementDoc, mountEntrySettings } from "./signals-panel";
import type { ExtensionStateClass } from "./signals-panel";
import { openLogicTarget } from "./formula-workspace";
import { emptyLogicView, mountLogicSurface } from "../surfaces/logic-panel";
import {
  getEventBinding,
  isExpressionDef,
  isFunctionDef,
  isJsonObject,
  isNamedFormulaDef,
  isRef,
  isObservedAttributeName,
  isString,
} from "@jxsuite/schema/guards";

import type {
  LogicBindingView,
  LogicBodyKind,
  LogicFieldView,
  LogicKvView,
  LogicSurface,
  LogicView,
} from "../surfaces/logic-panel";
import type { JsonValue } from "../types";
import type { EffectScope } from "@vue/reactivity";
import type { SlotCapsSource, SlotMode } from "../ui/value-source";
import { pathsEqual } from "../state";
import type { JxPath } from "../state";
import type {
  JxDocumentValue,
  JxEventBinding,
  JxFunctionDef,
  JsonObject,
  JxMutableNode,
  JxStateDefinition,
  RepeaterCallbackKey,
} from "@jxsuite/schema/types";
import type { SurfaceAction, SurfaceOption } from "../ui/surface";
import { ariaBoolean } from "../ui/surface-states";

/**
 * The events worth SUGGESTING — not the events an element may have.
 *
 * These ten were a closed `sp-picker`, so `ondragover`, `onpointerdown`, `onwheel`, `onpaste` and
 * every custom event a component emits were unbindable from the Inspector. An event name is typed,
 * not picked (§6.1): the list is still ten, and it is a list of SUGGESTIONS now — the menu's last
 * row asks for any other name.
 */
export const EVENT_NAMES = [
  "onclick",
  "oninput",
  "onchange",
  "onsubmit",
  "onkeydown",
  "onkeyup",
  "onfocus",
  "onblur",
  "onmouseenter",
  "onmouseleave",
];

/** A name this element may bind. Anything matching is accepted; the menu only suggests. */
const EVENT_NAME_PATTERN = /^on[a-z][\da-z-]*$/i;

/**
 * The rungs an `on*` handler permits, derived from the schema (`RefObject | ExpressionEntry |
 * FunctionDef`) rather than listed here.
 *
 * This picker used to read Inline code / Expression / Existing function — a fourth private dialect
 * for the one ladder §6.6 collapses, so a user who learned "Formula" on a property row met
 * "Expression" here and had no reason to think they were the same thing.
 */
const HANDLER_MODES: SlotMode[] = capsForPosition("eventHandler");

/** The value a handler starts at on each rung, when the user has never been on that rung before. */
function seedForHandlerMode(
  mode: SlotMode,
  functionDefs: [string, JxStateDefinition][],
): JsonValue {
  if (mode === "function") {
    return { $prototype: "Function", body: "", parameters: [] };
  }
  if (mode === "expression") {
    return { $expression: { operator: "=", target: null } };
  }
  const [firstFn] = functionDefs;
  return firstFn ? { $ref: stateRef(firstFn[0]) } : { $ref: "" };
}

// ─── The Mixed contract ──────────────────────────────────────────────────────

/**
 * The Logic tab's Mixed contract (§6.7), stated once because it is a judgement, not a mechanism.
 *
 * Wiring splits in two, and a multi-selection treats the halves differently:
 *
 * - **Which events exist, and how each is produced** — the event key, its Value Source rung, and
 *   its removal — is a property of the BATCH. Binding one handler to six buttons, or clearing it
 *   off all six, is a single decision, so those three controls write to every selected element
 *   inside one transaction and one undo step.
 * - **What a handler CONTAINS** — a function body, an expression's operands, a repeater's source
 *   and template — is the PRIMARY's. Six elements do not share one handler body; broadcasting a
 *   keystroke into six different bodies would destroy five of them, and showing one body while
 *   claiming to edit six is the lie the Mixed chip exists to prevent.
 *
 * So the row's dot reads `mixed` when the selected elements disagree about a key — including when
 * some of them do not bind it at all — and the body below it stays what it always was: the
 * primary's, edited alone.
 *
 * @param {readonly JxPath[]} targets
 * @param {string} key
 * @param {JsonValue} [value] - Omitted deletes the key.
 */
function commitToTargets(targets: readonly JxPath[], key: string, value?: JsonValue): void {
  transactDoc(activeTab.value, (t) => {
    for (const target of targets) {
      mutateUpdateProperty(t, target, key, value);
    }
  });
}

/**
 * How many selected elements disagree about one event key — 0 when they agree or there is one.
 *
 * @param {JxMutableNode} doc
 * @param {readonly JxPath[]} targets
 * @param {string} evKey
 * @returns {number}
 */
function mixedEventCount(doc: JxMutableNode, targets: readonly JxPath[], evKey: string): number {
  if (targets.length < 2) {
    return 0;
  }
  const values = targets.map((path) => {
    const n = getNodeAtPath(doc, path);
    return n ? (getEventBinding(n, evKey) ?? null) : null;
  });
  return unifyValues(values).mixed ? targets.length : 0;
}

// ─── The projection's plans ──────────────────────────────────────────────────

/** Everything a bindable row needs, on the flow's side of the seam. */
interface FieldPlan {
  label: string;
  caps: SlotCapsSource;
  /** What the selected node holds at the row's position. */
  value: JxDocumentValue | undefined;
  mode: SlotMode;
  offered: SlotMode[];
  onChange: (v?: JsonValue) => void;
  onClear?: (() => void) | undefined;
  extraSignals: SurfaceOption[] | null;
  literalDefault: JsonValue | undefined;
  stateDefs: readonly string[];
  /**
   * The text the document holds here. A field that has one writes only when the entry is finished,
   * never on a pause, and goes back to this text if the entry is refused.
   */
  heldText?: () => string;
  /** Fills the row's control host when the active rung is a formula. */
  paint?: (host: HTMLElement) => void;
}

/** Everything an event binding needs. */
interface BindingPlan {
  key: string;
  value: JxEventBinding;
  mode: SlotMode;
  fn: JxFunctionDef | null;
  body: LogicBodyKind;
  paint?: (host: HTMLElement) => void;
  mountStatements?: (host: HTMLElement) => void;
  /** Fills the host under a handler bound by name with the bound entry's own settings. */
  paintEntry?: (host: HTMLElement) => void;
}

interface Plans {
  fields: Map<string, FieldPlan>;
  bindings: Map<string, BindingPlan>;
  cases: Set<string>;
  /** The whole selection this projection commits to. */
  targets: JxPath[];
  /** The primary selection — the one whose bodies are edited. */
  selection: JxPath | null;
  functionDefs: [string, JxStateDefinition][];
}

let plans: Plans = {
  bindings: new Map(),
  cases: new Set(),
  fields: new Map(),
  functionDefs: [],
  selection: null,
  targets: [],
};

// ─── Building the view ───────────────────────────────────────────────────────

/**
 * Whether a position has anywhere else to go.
 *
 * Not `offered.length > 1`. A `$switch` discriminant permits exactly one rung — it is a `$ref` and
 * nothing else — and a document that holds a `${…}` template there is on a rung the schema does not
 * permit, which is precisely when the reader needs the chip to work. The question is whether the
 * ladder offers a rung this value is not already on.
 */
function canMove(mode: SlotMode, offered: readonly SlotMode[]): boolean {
  return offered.some((rung) => rung !== mode);
}

/** The Value Source chip's accessible name — and whether the position offers a choice at all. */
function sourceHint(mode: SlotMode, offered: readonly SlotMode[], field: string): string {
  const label = VALUE_SOURCE_LABELS[mode];
  return canMove(mode, offered)
    ? `Value source for ${field}: ${label} — click to change`
    : `Value source for ${field}: ${label} (no other source available here)`;
}

/** The chip's tooltip: its name while it can open, else the one source there is. */
function sourceTip(mode: SlotMode, offered: readonly SlotMode[], field: string): string {
  if (canMove(mode, offered)) {
    return sourceHint(mode, offered, field);
  }
  const [only] = offered;
  return only === undefined
    ? "No other source is available for this field"
    : `Only the ${VALUE_SOURCE_LABELS[only].replace("…", "")} source can supply this field`;
}

/** The clear button's tooltip: its name, or why there is no clearing. */
function clearTip(plan: FieldPlan, set: boolean): string {
  if (plan.onClear) {
    return `Clear ${plan.label}`;
  }
  return set
    ? `${plan.label} is required, so it cannot be cleared`
    : "Nothing is set here to clear";
}

/** Every pointer the From data… rung offers on a bindable position. */
function refOptions(plan: FieldPlan): SurfaceOption[] {
  return [
    ...stateRefOptions(plan.stateDefs, isRef(plan.value) ? { held: plan.value.$ref } : {}),
    ...(plan.extraSignals ?? []),
  ];
}

/**
 * One bindable row, as the document draws it.
 *
 * Every position it serves is a single-line expression, so it draws one widget rather than
 * dispatching over a widget type — the textarea and checkbox arms the lit version carried had no
 * caller in either tab.
 */
function fieldView(key: string, prop: string, plan: FieldPlan): LogicFieldView {
  const set = plan.value !== undefined && plan.value !== "";
  const literal = plan.mode === "literal" || plan.mode === "function";
  return {
    clearHint: clearTip(plan, set),
    clearLocked: !plan.onClear,
    clearTitle: plan.onClear ? `Clear ${plan.label}` : `${plan.label} cannot be cleared`,
    dotState: set ? "set" : "unset",
    key,
    kind: plan.mode === "expression" ? "control" : plan.mode === "ref" ? "select" : "text",
    label: plan.label,
    mono: plan.mode === "template",
    options: plan.mode === "ref" ? refOptions(plan) : [],
    placeholder: plan.mode === "template" ? "${state.…}" : "",
    prop,
    source: plan.mode,
    sourceHint: sourceHint(plan.mode, plan.offered, plan.label),
    sourceLabel: VALUE_SOURCE_LABELS[plan.mode],
    sourceLocked: !canMove(plan.mode, plan.offered),
    sourceTip: sourceTip(plan.mode, plan.offered, plan.label),
    sourceOpen: openRowMenus.has(`source:${key}`),
    tone: "",
    value: literal
      ? String(plan.value ?? "")
      : plan.mode === "ref"
        ? isRef(plan.value)
          ? plan.value.$ref
          : ""
        : String(plan.value ?? ""),
  };
}

/** Register a bindable row and return the view the document draws for it. */
function addField(
  fields: Map<string, FieldPlan>,
  key: string,
  prop: string,
  spec: Omit<FieldPlan, "mode" | "offered">,
): LogicFieldView {
  const offered = slotCaps(spec.caps);
  const mode = effectiveSlotMode(key, spec.value);
  const plan: FieldPlan = { ...spec, mode, offered };
  if (mode === "expression") {
    // The rung is "expression" only for an object carrying `$expression` (value-source.ts slotMode).
    const node = isJsonObject(spec.value) ? spec.value.$expression : undefined;
    plan.paint = (host) =>
      mountExpressionEditor(
        host,
        node,
        // SAFETY: the expression editor reports the tree it edits, built of JSON operator/operand nodes.
        (next) => spec.onChange({ $expression: next } as JsonValue),
        {
          allowEventRef: false,
          extraRefs: spec.extraSignals,
          stateDefs: [...spec.stateDefs],
          stateEntries: null,
        },
      );
  }
  fields.set(key, plan);
  return fieldView(key, prop, plan);
}

/**
 * Build the whole projection, and the plans every key in it addresses.
 *
 * Exported for its own test: the projection IS the tab now, so what it contains and what a key
 * addresses are the contract, not an implementation detail of a template.
 *
 * @returns {LogicView}
 */
export function projectLogicPanel(): LogicView {
  const fields = new Map<string, FieldPlan>();
  const bindings = new Map<string, BindingPlan>();
  const cases = new Set<string>();
  const view = emptyLogicView();
  const tab = activeTab.value;
  const selection = primarySelection(tab?.session.selection);
  const doc = tab?.doc.document;
  if (
    typedAgainst &&
    (typedAgainst.tab !== (tab?.id ?? "") || !pathsEqual(typedAgainst.selection, selection))
  ) {
    typing.drop();
    typedAgainst = null;
  }
  const nothingToWire = (message: string, actions: SurfaceAction[] = []): LogicView => {
    plans = { bindings, cases, fields, functionDefs: [], selection: null, targets: [] };
    view.emptyActions = actions;
    view.emptyMessage = message;
    view.hasEmptyActions = actions.length > 0;
    return view;
  };
  /* Three states, three sentences. The dock used to draw one of them itself — a no-document state
     rendered INTO each tab's container — and it cannot any more: the container is a mounted
     document's, and painting over it would take the field a reader is typing into. So the tab says
     its own words, which it should have all along: "open a page" and "click something" are not the
     same instruction. */
  if (!tab || !doc) {
    return nothingToWire("Open a page to inspect and wire what you click.", [
      { id: "open-page", label: "Open a page…" },
    ]);
  }
  if (!selection) {
    return nothingToWire(clickAnythingTo("wire it up"));
  }
  const node = getNodeAtPath(doc, selection);
  if (!node) {
    return nothingToWire(staleSelectionMessage());
  }

  view.state = "ready";
  const defs = doc.state || {};
  /* A handler is a Function, an entry marked `$handler`, or an entry of a class an extension says
     is one (`$studio.handler`, specs/extensions.md §10), such as an email message, which lowers to
     the function that sends it. */
  const handlerClasses = new Set(handlerClassList().map((cls) => cls.name));
  const functionDefs = Object.entries(defs).filter(
    ([, d]) =>
      isJsonObject(d) &&
      (d.$prototype === "Function" ||
        Boolean(d.$handler) ||
        (isString(d.$prototype) && handlerClasses.has(d.$prototype))),
  );
  // The whole selection the Logic tab wires. `[selection]` when one element is selected — which is
  // Every existing call site's behaviour, unchanged.
  const targets: JxPath[] = tab.session.selection.length > 0 ? tab.session.selection : [selection];
  plans = { bindings, cases, fields, functionDefs, selection, targets };

  const isMapNode = node.$prototype === "Array";
  const isSwitchNode = Boolean(node.$switch);
  const isRoot = selection.length === 0;
  const isCustomElement = isCustomElementDoc({
    document: doc,
    mode: tab.doc.mode,
    selection: tab.session.selection,
    ui: tab.session.ui,
  });
  const stateDefs = bindableSignalNames(doc);
  const key = selection.join("/");
  /* De-escalating to Fixed value restores the bound signal's declared default — the old unbind
     behaviour, and the reason the ladder has to be told what a position's default IS. */
  const literalDefaultOf = (raw: JxDocumentValue | undefined): JsonValue | undefined => {
    const bound = isRef(raw) ? raw.$ref : null;
    if (!bound) {
      return undefined;
    }
    return boundLiteralDefault(bound, defs);
  };

  // ── Repeating list ────────────────────────────────────────────────────────
  if (isMapNode) {
    view.hasRepeater = true;
    view.repeaterOpen = isInspectorSectionOpen("__repeater", true);
    /* Filter and Sort are each a `$ref` to a function (spec.md §10.3), so typed text is the name of
       one: a named formula, or any Function entry, since being named here is what makes one callable
       (`classifyFunctionEntries`). */
    const functionNames = Object.entries(defs).flatMap(([defName, d]) =>
      isNamedFormulaDef(d) || isFunctionDef(d) ? [defName] : [],
    );
    const commit = (name: string, label: string) => (v?: JsonValue) => {
      let next = v || undefined;
      if (isString(v)) {
        const typed = v.trim();
        if (typed && !functionNames.includes(typed)) {
          notify(
            "warn",
            `${label} takes the name of a function in this document. “${typed}” is not one.`,
          );
          return;
        }
        next = typed ? { $ref: stateRef(typed) } : undefined;
      } else if (isRef(v) && !v.$ref) {
        // From data… with nothing to offer seeds an empty pointer, which binds nothing.
        notify("warn", `This document has no function for ${label} to use.`);
        return;
      }
      transactDoc(activeTab.value, (t) => mutateUpdateProperty(t, selection, name, next));
    };
    const optional = (name: RepeaterCallbackKey, label: string) => {
      // What the row already holds stays listed, function or not.
      const raw = node[name];
      const held = isRef(raw) ? parseStateRef(raw.$ref)?.name : undefined;
      return addField(fields, `prop|${key}|${name}`, name, {
        caps: name === "filter" ? "repeaterFilter" : "repeaterSort",
        extraSignals: null,
        label,
        literalDefault: literalDefaultOf(node[name]),
        onChange: commit(name, label),
        heldText: () => {
          const now = getNodeAtPath(activeTab.value!.doc.document, selection)?.[name];
          return isString(now) ? now : "";
        },
        onClear: () =>
          transactDoc(activeTab.value, (t) => mutateUpdateProperty(t, selection, name)),
        stateDefs: held && !functionNames.includes(held) ? [...functionNames, held] : functionNames,
        value: raw,
      });
    };
    view.repeaterFields = [
      addField(fields, `prop|${key}|items`, "items", {
        caps: "repeaterItems",
        extraSignals: mapListSignalsFor(doc, selection),
        label: "Items",
        literalDefault: literalDefaultOf(node.items),
        onChange: (v?: JsonValue) =>
          transactDoc(activeTab.value, (t) => mutateUpdateProperty(t, selection, "items", v)),
        stateDefs,
        value: node.items,
      }),
      optional("filter", "Filter"),
      optional("sort", "Sort"),
    ];
    view.hasTemplate = Boolean(node.map);
  }

  // ── Condition ─────────────────────────────────────────────────────────────
  if (isSwitchNode) {
    view.hasCondition = true;
    view.conditionOpen = isInspectorSectionOpen("__condition", true);
    view.conditionFields = [
      addField(fields, `prop|${key}|$switch`, "$switch", {
        // `SwitchDef` is a $ref and nothing else, so From data… is the only rung — a $switch is
        // Inherently dynamic, and de-escalating it would delete the key and demote the node.
        caps: "switchDiscriminant",
        extraSignals: mapSignalsFor(doc, selection),
        label: "Expression",
        literalDefault: literalDefaultOf(node.$switch),
        onChange: (v?: JsonValue) =>
          transactDoc(activeTab.value, (t) => mutateUpdateProperty(t, selection, "$switch", v)),
        stateDefs,
        value: node.$switch,
      }),
    ];
    view.cases = Object.keys(node.cases || {}).map((caseName) => {
      cases.add(caseName);
      return {
        key: caseName,
        name: caseName,
        openTitle: `Edit case "${caseName}"`,
        prop: `case:${caseName}`,
        removeTitle: `Remove case "${caseName}"`,
      };
    });
  }

  // ── Events ────────────────────────────────────────────────────────────────
  // A repeater is not an element: it has no `on*` position to bind, and offering "Add Event" on one
  // Writes a handler onto a node the renderer never mounts.
  if (!isMapNode) {
    view.hasEvents = true;
    view.eventsOpen = isInspectorSectionOpen("__events", true);
    if (isCustomElement) {
      const declared: LogicView["declared"] = [];
      for (const [fnName, d] of Object.entries(defs)) {
        if (isFunctionDef(d) && Array.isArray(d.emits)) {
          for (const [i, ev] of d.emits.entries()) {
            declared.push({
              key: `${fnName}:${ev.name || i}`,
              name: ev.name || "(unnamed)",
              source: `← ${fnName}`,
              title: ev.description || "",
              type: isJsonObject(ev.type) && isString(ev.type.text) ? ev.type.text : "",
            });
          }
        }
      }
      view.declared = declared;
      view.hasDeclared = declared.length > 0;
    }

    /* Resolved once, as pairs: asking `getEventBinding` for the key and then again for the value
       left an `if (!evVal) return nothing` arm nothing could ever reach. */
    const entries = Object.keys(node)
      .filter((k) => k.startsWith("on"))
      .map((k) => [k, getEventBinding(node, k)] as const)
      .filter((pair): pair is [string, JxEventBinding] => pair[1] !== undefined);
    view.bindings = entries.map(([evKey, evVal]) => bindingView(bindings, evKey, evVal, defs));
    view.hasBindings = entries.length > 0;
    view.handlerActions = handlerClassList()
      .filter(({ handler }) => handler.event !== "submit" || node.tagName === "form")
      .map(({ handler, name }) => ({ id: name, label: handler.label }));
  }

  // ── The custom element's outward contract ────────────────────────────────
  if (isCustomElement && isRoot) {
    const kv = (row: Partial<LogicKvView> & Pick<LogicKvView, "key" | "name" | "prop">) =>
      ({
        detail: "",
        fixLabel: "",
        note: "",
        openTitle: "",
        removeTitle: "",
        tags: "",
        tone: "",
        value: "",
        ...row,
      }) satisfies LogicKvView;
    const observed: LogicView["observed"] = [];
    for (const row of observedRows(doc)) {
      observed.push(
        kv({
          detail: `→ ${row.key}`,
          key: `attribute:${row.name}`,
          name: row.name,
          note: observedNote(row.problem, row.key),
          prop: `attribute:${row.name}`,
          removeTitle: `Stop observing ${row.name}`,
          tags: row.reflects ? "reflects" : "",
          tone: row.problem ? "warning" : "",
          value: row.coercion ?? "",
        }),
      );
    }
    for (const entry of unlinkedEntries(doc)) {
      observed.push(
        kv({
          detail: `→ ${entry.key}`,
          fixLabel: entry.fix === null ? "Clear" : `Observe as ${entry.fix}`,
          key: `unlinked:${entry.key}`,
          name: entry.attribute,
          note: `Declared on ${entry.key}, but not observed, so a page cannot set it`,
          prop: `unlinked:${entry.key}`,
          tone: "warning",
        }),
      );
    }
    view.hasObserved = true;
    view.observedOpen = isInspectorSectionOpen("__observed", false);
    view.observedEmpty = observed.length === 0;
    view.observedMenuOpen = observedMenuOpen;
    view.observed = observed;

    const cssProps = Object.entries(node.style || {}).filter(([k]) => k.startsWith("--"));
    view.hasCssProps = true;
    view.cssPropsOpen = isInspectorSectionOpen("__cssprops", false);
    view.cssPropsEmpty = cssProps.length === 0;
    view.cssProps = cssProps.map(([name, value]) =>
      kv({
        key: name,
        name,
        openTitle: `Open ${name} in the Style tab`,
        prop: `cssprop:${name}`,
        value: String(value),
      }),
    );

    // Parts exist only inside a shadow root: light DOM has no `::part()` (spec.md §16.6).
    const parts = cssPartCarriers(doc);
    view.hasCssParts = resolveShadowMode(doc, projectState?.projectConfig?.defaults) !== null;
    view.cssPartsOpen = isInspectorSectionOpen("__cssparts", false);
    view.cssPartsEmpty = parts.length === 0;
    view.cssParts = parts.map((p) => {
      const { tagName: tag } = p;
      const rowKey = `${p.name}@${p.path.join("/")}`;
      partPaths.set(rowKey, p.path);
      return kv({
        detail: `<${tag}>`,
        key: rowKey,
        name: p.name,
        openTitle: `Select the <${tag}> that carries ${p.name}`,
        prop: `csspart:${p.name}`,
      });
    });
  }

  return view;
}

/** Where each CSS Parts row's element is, by row key; rebuilt by every projection. */
const partPaths = new Map<string, JxPath>();

/** Whether the Add attribute menu is open, for its opener's `aria-expanded`. */
let observedMenuOpen = false;

/** The row menus standing open, by `<menu>:<row key>`, for their openers' `aria-expanded`. */
const openRowMenus = new Set<string>();

/** An `expanded` callback that records the menu `id` and re-projects the tab. */
function tracksRowMenu(id: string): (open: boolean) => void {
  return (open) => {
    if (open) {
      openRowMenus.add(id);
    } else {
      openRowMenus.delete(id);
    }
    renderLogicPanel();
  };
}

/** The sentence a problem with an observed name gets; empty for none. */
function observedNote(problem: string, key: string): string {
  switch (problem) {
    case "not-lowercase": {
      return "Attribute names are lowercase in HTML, so this never matches";
    }
    case "undeclared": {
      return `Sets ${key}, which this component does not declare`;
    }
    case "unsettable": {
      return `Sets ${key}, which an attribute cannot set`;
    }
    default: {
      return "";
    }
  }
}

/** One `on*` key, and the plan behind it. */
function bindingView(
  bindings: Map<string, BindingPlan>,
  evKey: string,
  evVal: JxEventBinding,
  defs: Record<string, JxStateDefinition>,
): LogicBindingView {
  const { functionDefs, selection, targets } = plans;
  const tab = activeTab.value!;
  const fn: JxFunctionDef | null = isFunctionDef(evVal) ? evVal : null;
  const expression = isExpressionDef(evVal) ? evVal.$expression : null;
  const mode = slotMode(evVal);
  const statements = fn && Array.isArray(fn.body) ? fn.body : null;
  const structured = statements !== null;
  const body: LogicBodyKind = fn
    ? structured
      ? "statements"
      : "code"
    : expression
      ? "expression"
      : "ref";
  const mixed = mixedEventCount(tab.doc.document, targets, evKey) > 0;
  const plan: BindingPlan = { body, fn, key: evKey, mode, value: evVal };

  if (fn && statements && selection) {
    plan.mountStatements = (host) =>
      mountStatementEditor(
        host,
        statements,
        (next) =>
          transactDoc(activeTab.value, (t) =>
            mutateUpdateProperty(t, selection, evKey, {
              ...fn,
              body: next,
            }),
          ),
        {
          allowEventRef: true,
          emits: fn.emits ?? [],
          extraRefs: mapSignalsFor(tab.doc.document, selection),
          /* The Inspector's copy, named by the handler it edits. It answered to
             `navigator/statements` until the docks were split, and then to a bare
             `inspector/statements` — which the binding list stamps once per structured handler, so
             two handlers on a node made two elements answer to it and `resolveRegion` took the
             second. */
          region: inspectorStatementsRegion(evKey),
          stateDefs: Object.keys(defs),
          stateEntries: defs,
        },
      );
  }
  if (expression && selection) {
    /* Live-context evaluation in the canvas iframe, snapshot fallback (M6). The selection path is
       the context, so a binding inside a repeater template previews with the first item's $map
       scope. */
    const preview = livePreviewExpression(
      tab,
      `event:${JSON.stringify(selection)}:${evKey}`,
      expression,
      selection,
    );
    const commitExpression: Parameters<typeof mountExpressionEditor>[2] = (newNode) =>
      transactDoc(activeTab.value, (t) =>
        // SAFETY: the expression editor reports the tree it edits, built of JSON operator/operand nodes.
        mutateUpdateProperty(t, selection, evKey, { $expression: newNode as JsonValue }),
      );
    const insertDef = (defName: string, def: JxStateDefinition) =>
      transactDoc(activeTab.value, (t) =>
        /* SAFETY: the only def the expression editor inserts is a packaged formula's vendored entry
           (formula-catalog.ts `ensure`): `$description`, `$expression` and `parameters`, all JSON
           from @jxsuite/formulas. */
        mutateAddDef(t, defName, def as Record<string, JsonValue>),
      );
    plan.paint = (host) =>
      mountExpressionEditor(host, expression, commitExpression, {
        allowEventRef: true,
        extraRefs: mapSignalsFor(tab.doc.document, selection),
        onInsertDef: insertDef,
        preview,
        stateDefs: Object.keys(defs),
        stateEntries: defs,
      });
  }
  if (body === "ref") {
    const bound = isRef(evVal) ? boundEntryName(evVal.$ref) : null;
    const entry = bound === null ? undefined : defs[bound];
    const isHandlerEntry =
      isJsonObject(entry) &&
      isString(entry.$prototype) &&
      handlerClassList().some((cls) => cls.name === entry.$prototype);
    plan.paintEntry = (host) => {
      if (bound === null || !isHandlerEntry) {
        host.replaceChildren();
        return;
      }
      mountEntrySettings(host, bound, {
        documentPath: tab.documentPath ?? null,
        formKey: `logic:${bound}`,
        rerender: renderLogicPanel,
      });
    };
  }
  bindings.set(evKey, plan);

  return {
    body,
    clearTitle: mixed
      ? `${targets.length} selected elements bind ${evKey} differently — clearing removes it from all of them`
      : `Clear ${evKey}`,
    code: fn && !structured && isString(fn.body) ? fn.body : "",
    codeChecked: ariaBoolean(body === "code"),
    dotState: mixed ? "mixed" : "set",
    key: evKey,
    name: evKey,
    handlerOpen: openRowMenus.has(`handler:${evKey}`),
    nameOpen: openRowMenus.has(`name:${evKey}`),
    nameTitle: `Event: ${evKey} — click to change`,
    openTitle: body === "expression" ? "Open in formula workspace" : "Open in editor",
    refOptions: [
      { label: "— none —", value: "" },
      ...functionDefs.map(([fName]) => ({
        label: fName,
        value: stateRef(fName),
      })),
    ],
    refValue: isRef(evVal) ? evVal.$ref : "",
    showToggle: Boolean(fn),
    source: mode,
    sourceHint: sourceHint(mode, HANDLER_MODES, evKey),
    sourceLabel: VALUE_SOURCE_LABELS[mode],
    statementsChecked: ariaBoolean(body === "statements"),
    tone: mixed ? "warning" : "",
  };
}

// ─── The surface ─────────────────────────────────────────────────────────────

/**
 * The text fields' keystrokes waiting out their pause (`studio-ui-guidelines.md` §4.4), and the tab
 * and element they were typed against. The `onChange` closures resolve `activeTab.value` when they
 * run, so a pending write must not outlive the element it belongs to: the projection drops it when
 * either differs, and an unbind drops it too.
 */
const typing = fieldCommits();
let typedAgainst: { tab: string; selection: JxPath | null } | null = null;

/** Arm `key` against the tab and element showing now. */
function typedInto(): void {
  typedAgainst = { selection: plans.selection, tab: activeTab.value?.id ?? "" };
}

let surface: LogicSurface | null = null;
let watcher: EffectScope | null = null;
/** Every island host the tab has been handed, so a re-projection can repaint it. */
const controlHosts = new Map<string, HTMLElement>();
const expressionHosts = new Map<string, HTMLElement>();
const statementHosts = new Map<string, HTMLElement>();
const entryHosts = new Map<string, HTMLElement>();

/** The section ids the document names, and the keys `inspectorSections` stores them under. */
const SECTION_KEYS = new Map([
  ["condition", "__condition"],
  ["cssparts", "__cssparts"],
  ["cssprops", "__cssprops"],
  ["events", "__events"],
  ["observed", "__observed"],
  ["repeater", "__repeater"],
]);

/**
 * Mount the Logic tab into the container the Inspector owns, and subscribe to what it draws.
 *
 * `null` unbinds. Called once from the right panel's container setup — the same seam
 * `panels/ai-panel.ts` uses, for the same reason: the container is built once for the life of the
 * window, and the dock must not render over a mounted document.
 *
 * @param {HTMLElement | null} el
 */
export function bindLogicPanelHost(el: HTMLElement | null): void {
  watcher?.stop();
  watcher = null;
  surface?.dispose();
  surface = null;
  typing.drop();
  typedAgainst = null;
  controlHosts.clear();
  expressionHosts.clear();
  statementHosts.clear();
  if (!el) {
    return;
  }
  surface = mountLogicSurface(
    el,
    projectLogicPanel(),
    {
      addCase: () => {
        const { selection } = plans;
        if (selection) {
          transactDoc(activeTab.value, (t) =>
            mutateAddSwitchCase(t, selection, `case${plans.cases.size + 1}`),
          );
        }
      },
      addEvent: addEventBinding,
      clearEvent: (key) => commitToTargets(plans.targets, key),
      clearField: (key) => plans.fields.get(key)?.onClear?.(),
      editTemplate: () => {
        const { selection } = plans;
        if (selection && activeTab.value) {
          activeTab.value.session.selection = [[...selection, "map"]];
        }
      },
      openCase: (key) => {
        const { selection } = plans;
        const tab = activeTab.value;
        if (selection && tab) {
          // Selecting it is not seeing it: the canvas draws the live case until told otherwise.
          const node = getNodeAtPath(tab.doc.document, selection);
          // No case can be chosen for a switch read from anything but a reference (§4.5).
          if (switchCaseNames(node).includes(key) && isRef(node?.["$switch"])) {
            void runActiveReported(
              "canvas.setSwitchCase",
              { case: key, path: [...selection] },
              "Logic",
            );
          }
          tab.session.selection = [[...selection, "cases", key]];
        }
      },
      openEditor: (key) => {
        const { selection } = plans;
        const plan = plans.bindings.get(key);
        if (selection && plan) {
          openLogicTarget({
            editing: { eventKey: key, path: selection, type: "event" },
            surface: plan.body === "expression" ? "formula" : "function",
          });
        }
      },
      pickEventName: openEventNameMenu,
      pickHandler: openHandlerMenu,
      pickSource: openSourceMenu,
      runEmptyAction: (id) => {
        if (id === "open-page") {
          openPageAction().run();
        }
      },
      runHandlerAction,
      removeCase: (key) => {
        const { selection } = plans;
        if (selection) {
          transactDoc(activeTab.value, (t) => mutateRemoveSwitchCase(t, selection, key));
        }
      },
      renameCase: (key, value) => {
        const { selection } = plans;
        if (selection && value && value !== key) {
          transactDoc(activeTab.value, (t) => mutateRenameSwitchCase(t, selection, key, value));
        }
      },
      setBodyMode: setHandlerBodyMode,
      editCode: (key, value) => {
        const { selection } = plans;
        const plan = plans.bindings.get(key);
        if (selection && plan?.fn) {
          typedInto();
          typing.edit(
            `code:${key}`,
            value,
            (v) => writeCode(selection, plan, key, v),
            CODE_DEBOUNCE,
          );
        }
      },
      editField: (key, value) => {
        const plan = plans.fields.get(key);
        if (plan && !plan.heldText) {
          typedInto();
          typing.edit(`field:${key}`, value, (v) => writeField(plan, v));
        }
      },
      setCode: (key, value) => {
        const { selection } = plans;
        const plan = plans.bindings.get(key);
        if (selection && plan?.fn) {
          typing.commit(`code:${key}`, value, (v) => writeCode(selection, plan, key, v));
        }
      },
      setField: (key, value) => {
        const plan = plans.fields.get(key);
        if (plan) {
          typing.commit(`field:${key}`, value, (v) => writeField(plan, v));
          if (plan.heldText && plan.mode === "literal") {
            restoreText(el, key, plan.heldText());
          }
        }
      },
      setHandlerRef: (key, value) => {
        const { selection } = plans;
        if (!selection) {
          return;
        }
        transactDoc(activeTab.value, (t) =>
          mutateUpdateProperty(t, selection, key, value ? { $ref: value } : undefined),
        );
      },
      addObserved: openObservedMenu,
      fixObserved: (key) => {
        if (key.startsWith("unlinked:")) {
          transactDoc(activeTab.value, (t) => mutateRepairAttribute(t, key.slice(9)));
        }
      },
      openCssPart: (key) => {
        const path = partPaths.get(key);
        if (path && activeTab.value) {
          activeTab.value.session.selection = [[...path]];
          showInspectorTab("properties");
        }
      },
      openCssProp: () => openCustomStyle(),
      openStyle: () => openCustomStyle(),
      removeObserved: (key) => {
        if (key.startsWith("attribute:")) {
          transactDoc(activeTab.value, (t) => mutateUnobserveAttribute(t, key.slice(10)));
        }
      },
      setSection: (id, open) => {
        const stored = SECTION_KEYS.get(id);
        if (stored) {
          setInspectorSection(stored, open);
        }
      },
    },
    {
      controlSlot: (key, host) => {
        controlHosts.set(key, host);
        plans.fields.get(key)?.paint?.(host);
      },
      expressionSlot: (key, host) => {
        expressionHosts.set(key, host);
        plans.bindings.get(key)?.paint?.(host);
      },
      statementsSlot: (key, host) => {
        statementHosts.set(key, host);
        plans.bindings.get(key)?.mountStatements?.(host);
      },
      entrySlot: (key, host) => {
        entryHosts.set(key, host);
        plans.bindings.get(key)?.paintEntry?.(host);
      },
    },
  );
  watch();
}

// ─── Handler classes ─────────────────────────────────────────────────────────

/** An extension state class whose entries are event handlers (`$studio.handler`). */
type HandlerClass = ExtensionStateClass & { handler: NonNullable<ExtensionStateClass["handler"]> };

/** The enabled extensions' handler classes, in manifest order. */
function handlerClassList(): HandlerClass[] {
  return extensionStateClasses().filter((cls): cls is HandlerClass => cls.handler !== undefined);
}

/** The state entry a `#/state/<name>` pointer names, or null for any other pointer. */
function boundEntryName(ref: string): string | null {
  const parsed = parseStateRef(ref);
  return parsed && parsed.path.length === 0 ? parsed.name : null;
}

/** `base`, or `base` with the first number after it that no state entry has taken. */
function freeStateName(doc: JxMutableNode, base: string): string {
  let candidate = base;
  for (let i = 1; doc.state?.[candidate] !== undefined; i += 1) {
    candidate = `${base}${i}`;
  }
  return candidate;
}

/** The tags whose `name` a form submits. */
const FORM_CONTROLS = new Set(["input", "select", "textarea"]);
/** Input types that submit nothing a person typed. */
const NOT_TYPED = new Set(["button", "hidden", "image", "reset", "submit"]);

/**
 * The fields a form submits, each with the rule its control already states: `required`, an email
 * input's address format, and `maxlength`. Read from the element tree as written; a control a
 * repeater or a component draws is not seen.
 */
function formFields(node: JxMutableNode, into: JsonObject = {}): JsonObject {
  const attributes = isJsonObject(node.attributes) ? node.attributes : {};
  const { name } = attributes;
  const type = isString(attributes.type) ? attributes.type : "text";
  const isControl = isString(node.tagName) && FORM_CONTROLS.has(node.tagName);
  if (isControl && isString(name) && name !== "" && !NOT_TYPED.has(type)) {
    const rule: JsonObject = {};
    if (attributes.required === true || attributes.required === "") {
      rule.required = true;
    }
    if (type === "email") {
      rule.format = "email";
    }
    const maxLength = Number(attributes.maxlength);
    if (Number.isInteger(maxLength) && maxLength > 0) {
      rule.maxLength = maxLength;
    }
    into[name] = rule;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      if (isJsonObject(child)) {
        // SAFETY: an object among a node's children is an element node of the same document.
        formFields(child as JxMutableNode, into);
      }
    }
  }
  return into;
}

/**
 * A handler class's quick action: create an entry of the class, seeded with its `stateDefaults`
 * and, when those declare an empty `fields`, the fields the form submits, and bind it to the
 * class's event on every selected element, in one step.
 */
function runHandlerAction(className: string): void {
  const tab = activeTab.value;
  const doc = tab?.doc.document;
  const { selection, targets } = plans;
  const cls = handlerClassList().find((c) => c.name === className);
  const node = doc && selection ? getNodeAtPath(doc, selection) : null;
  if (!tab || !doc || !node || !cls) {
    return;
  }
  const name = freeStateName(doc, `$${className.charAt(0).toLowerCase()}${className.slice(1)}`);
  const def: JsonObject = { $prototype: className, ...cls.stateDefaults };
  if (isJsonObject(def.fields) && Object.keys(def.fields).length === 0) {
    def.fields = formFields(node);
  }
  transactDoc(tab, (t) => {
    mutateAddDef(t, name, def);
    for (const target of targets) {
      mutateUpdateProperty(t, target, `on${cls.handler.event}`, { $ref: stateRef(name) });
    }
  });
}

/** Write a handler body into the element's `key` handler. */
function writeCode(selection: JxPath, plan: BindingPlan, key: string, value: string): void {
  transactDoc(activeTab.value, (t) =>
    mutateUpdateProperty(t, selection, key, {
      $prototype: "Function",
      body: value,
      parameters: plan.fn?.parameters || [],
    }),
  );
}

/**
 * Put a text field back to what the document holds. The view's value did not change when an entry
 * was refused, so the binding has nothing to write over the typed text.
 */
function restoreText(host: HTMLElement, key: string, text: string): void {
  const prop = key.slice(key.lastIndexOf("|") + 1);
  const input = host.querySelector<HTMLInputElement>(
    `[data-prop="${prop}"] [part="text"] [part="input"]`,
  );
  if (input) {
    input.value = text;
  }
}

/** Write a text field's value through its plan, as a reference when the field holds one. */
function writeField(plan: FieldPlan, value: string): void {
  if (plan.mode === "ref") {
    plan.onChange(value ? { $ref: value } : undefined);
    return;
  }
  plan.onChange(value);
}

/** Whether a projection is already queued for the end of this tick. */
let queued = false;

/**
 * Re-project; the surface follows.
 *
 * Coalesced on a microtask for the reason `panels/ai-panel.ts` gives: a transaction writes several
 * reactive facts in one tick and the projection walks the whole selection, so running it per write
 * would rebuild the same view three times for one edit.
 */
export function renderLogicPanel(): void {
  if (queued || !surface) {
    return;
  }
  queued = true;
  queueMicrotask(() => {
    queued = false;
    if (!surface) {
      return;
    }
    surface.update(projectLogicPanel());
    /* The document's own bindings settle on a microtask, so the islands are brought up on the next
       one — after the rows the runtime is about to reconcile exist. A host whose row is gone is
       dropped rather than repainted. */
    queueMicrotask(repaintIslands);
  });
}

/** Fill every island the tab still has, and forget the ones whose row went away. */
function repaintIslands(): void {
  for (const [key, host] of controlHosts) {
    const plan = plans.fields.get(key);
    if (!plan || !host.isConnected) {
      controlHosts.delete(key);
      continue;
    }
    plan.paint?.(host);
  }
  for (const [key, host] of expressionHosts) {
    const plan = plans.bindings.get(key);
    if (!plan || !host.isConnected) {
      expressionHosts.delete(key);
      continue;
    }
    plan.paint?.(host);
  }
  for (const [key, host] of statementHosts) {
    const plan = plans.bindings.get(key);
    if (!plan || !host.isConnected) {
      statementHosts.delete(key);
      continue;
    }
    plan.mountStatements?.(host);
  }
  for (const [key, host] of entryHosts) {
    const plan = plans.bindings.get(key);
    if (!plan || !host.isConnected) {
      entryHosts.delete(key);
      continue;
    }
    plan.paintEntry?.(host);
  }
}

/**
 * Re-project on the facts the tab draws.
 *
 * The Inspector's old scheduler is deliberately not in this path: its focus guard existed because a
 * lit repaint took the node a reader was typing into, and a document's binding skips a write that
 * resolved to the value the control already holds.
 */
function watch(): void {
  watcher?.stop();
  watcher = effectScope();
  watcher.run(() => {
    effect(() => {
      const tab = activeTab.value;
      if (tab) {
        void tab.doc.document;
        void tab.doc.mode;
        // The whole SET, joined — a bare property read would not re-trigger when the selection
        // Changes WITHIN the array.
        void tab.session.selection.map((path) => path.join("/")).join("|");
        void tab.session.ui.inspectorSections;
        void tab.session.canvas.scope;
      }
      // A live formula result lands after the paint that asked for it.
      trackLivePreviews();
      renderLogicPanel();
    });
  });
}

// ─── The menus ───────────────────────────────────────────────────────────────

/** The rung picker for a bindable row: every source this position permits, one action away (§6.6). */
function openSourceMenu(key: string, anchor: HTMLElement): void {
  const plan = plans.fields.get(key);
  if (!plan || !canMove(plan.mode, plan.offered)) {
    return;
  }
  openMenu({
    expanded: tracksRowMenu(`source:${key}`),
    label: "Value source",
    opener: anchor,
    region: "value-source",
    rows: plan.offered.map((rung) => ({
      checked: ariaBoolean(rung === plan.mode),
      radio: true,
      destructive: false,
      disabled: false,
      dividerAbove: false,
      id: rung,
      title: VALUE_SOURCE_LABELS[rung],
    })),
    run: (id) => {
      // The rows are `plan.offered`, so the id names one of its rungs.
      const next = plan.offered.find((rung) => rung === id);
      if (next === undefined || next === plan.mode) {
        return;
      }
      /* Leaving From data… seeds an empty Fixed value stash with the signal's declared default, so
         unbind-restores-default survives a detour (ref → mixed text → fixed value). */
      if (
        plan.mode === "ref" &&
        plan.literalDefault !== undefined &&
        !hasStashedSlotValue(key, "literal")
      ) {
        stashSlotValue(key, "literal", plan.literalDefault);
      }
      plan.onChange(
        switchSlotMode(
          key,
          plan.mode,
          next,
          /* SAFETY: `plan.value` is a property read straight off the selected node, and a document is
             JSON however the editor's node type spells its open keys. */
          cloneValue(plan.value as JsonValue | undefined),
          slotModeSeed(next, {
            extraSignals: plan.extraSignals,
            literalDefault: plan.literalDefault,
            stateDefs: plan.stateDefs,
          }),
        ),
      );
    },
  });
}

/** The handler's rung picker — the same ladder, remembering the representation it left. */
function openHandlerMenu(key: string, anchor: HTMLElement): void {
  const plan = plans.bindings.get(key);
  if (!plan) {
    return;
  }
  openMenu({
    expanded: tracksRowMenu(`handler:${key}`),
    label: "Value source",
    opener: anchor,
    region: "value-source",
    rows: HANDLER_MODES.map((rung) => ({
      checked: ariaBoolean(rung === plan.mode),
      radio: true,
      destructive: false,
      disabled: false,
      dividerAbove: false,
      id: rung,
      title: VALUE_SOURCE_LABELS[rung],
    })),
    run: (id) => {
      // The rows are HANDLER_MODES, so the id names one of its rungs.
      const next = HANDLER_MODES.find((rung) => rung === id);
      if (next === undefined || next === plan.mode) {
        return;
      }
      const seed = seedForHandlerMode(next, plans.functionDefs);
      commitToTargets(
        plans.targets,
        key,
        switchSlotMode(
          `event|${plans.selection?.join("/") ?? ""}|${key}`,
          plan.mode,
          next,
          // SAFETY: an event binding (a `$ref`, function def or expression def) is a JSON object.
          plan.value as JsonValue,
          seed,
        ) ?? seed,
      );
    },
  });
}

/**
 * The event NAME menu: what this element already binds, the ten worth suggesting, and Other….
 *
 * A NAME, not a menu choice — the field refuses what it cannot bind rather than trusting a list it
 * does not constrain, which is why the pattern is checked on the way out of the prompt as well.
 */
function openEventNameMenu(key: string, anchor: HTMLElement): void {
  const bound = [...plans.bindings.keys()];
  const suggestions = [...new Set([...bound, ...EVENT_NAMES])];
  openMenu({
    expanded: tracksRowMenu(`name:${key}`),
    label: "Event name",
    opener: anchor,
    region: "event-name",
    rows: [
      ...suggestions.map((name): MenuRowProjection => ({
        checked: ariaBoolean(name === key),
        radio: true,
        destructive: false,
        disabled: false,
        dividerAbove: false,
        id: name,
        title: name,
      })),
      {
        destructive: false,
        disabled: false,
        dividerAbove: true,
        id: "__custom__",
        run: () => {
          void showPromptDialog("Event name", {
            message: "Any DOM or custom event this element emits — onpointerdown, ondragover.",
            placeholder: "onpointerdown",
            validate: (value) =>
              EVENT_NAME_PATTERN.test(value.trim())
                ? ""
                : "An event key starts with “on” and continues in letters, digits or hyphens.",
            value: key,
          }).then((name) => {
            if (name) {
              renameEvent(key, name.trim());
            }
          });
        },
        title: "Other name…",
      },
    ],
    run: (id) => renameEvent(key, id),
  });
}

/** Switch the Inspector to a tab, without this module importing the dock. */
function showInspectorTab(tab: "properties" | "style"): void {
  void import("./right-panel").then((m) => m.setInspectorTab(tab));
}

/**
 * Open the Style tab's Custom section at the root's own coordinate: the nested selector is cleared
 * and the breakpoint and scheme axes are left alone, since they belong to the pane (§6.2).
 */
function openCustomStyle(): void {
  const tab = activeTab.value;
  if (!tab) {
    return;
  }
  tab.session.ui.activeSelector = null;
  tab.session.ui.styleSections = { ...tab.session.ui.styleSections, other: true };
  showInspectorTab("style");
}

/** The observe step every pick of the Add attribute menu, and the prompt, ends in. */
function observeName(name: string): void {
  transactDoc(activeTab.value, (t) => mutateObserveAttribute(t, name));
}

/**
 * The Add attribute menu: each public entry an attribute can set, under the name it answers to, and
 * Other name… for any lowercase name the prompt accepts.
 */
function openObservedMenu(anchor: HTMLElement): void {
  const doc = activeTab.value?.doc.document;
  if (!doc) {
    return;
  }
  const listed = new Set(Array.isArray(doc.observedAttributes) ? doc.observedAttributes : []);
  observedMenuOpen = true;
  renderLogicPanel();
  openMenu({
    label: "Add attribute",
    onClosed: () => {
      observedMenuOpen = false;
      renderLogicPanel();
    },
    opener: anchor,
    region: "observed-attribute",
    rows: [
      ...attributeCandidates(doc).map((c): MenuRowProjection => ({
        checked: "false",
        destructive: false,
        disabled: false,
        dividerAbove: false,
        id: c.name,
        title: `${c.name} → ${c.key}`,
      })),
      {
        destructive: false,
        disabled: false,
        dividerAbove: true,
        id: "__custom__",
        run: () => {
          void showPromptDialog("Attribute name", {
            message:
              "The attribute sets the value its camel-cased name spells: max-items sets maxItems.",
            placeholder: "max-items",
            validate: (value) => {
              const name = value.trim();
              if (!isObservedAttributeName(name)) {
                return "An attribute name is lowercase letters and digits in hyphen-separated runs.";
              }
              return listed.has(name) ? `${name} is already observed.` : "";
            },
            value: "",
          }).then((name) => {
            if (name) {
              observeName(name.trim());
            }
          });
        },
        title: "Other name…",
      },
    ],
    run: observeName,
  });
}

/** Move a binding onto a different key, on every selected element, in one step. */
function renameEvent(evKey: string, newKey: string): void {
  if (!newKey || newKey === evKey || !EVENT_NAME_PATTERN.test(newKey)) {
    return;
  }
  transactDoc(activeTab.value, (t) => {
    for (const target of plans.targets) {
      const node = getNodeAtPath(t.doc.document, target);
      const existing = node ? getEventBinding(node, evKey) : undefined;
      if (existing === undefined) {
        continue;
      }
      mutateUpdateProperty(t, target, evKey);
      mutateUpdateProperty(t, target, newKey, existing);
    }
  });
}

/**
 * Switch an inline handler between a structured body and a code body.
 *
 * A change of REPRESENTATION, not of view: a `JxStatement[]` and a string are two different values
 * in the document, so the toggle rewrites the entry rather than choosing a renderer.
 */
function setHandlerBodyMode(key: string, mode: string): void {
  const { selection } = plans;
  const plan = plans.bindings.get(key);
  const fn = plan?.fn;
  if (!selection || !fn) {
    return;
  }
  const structured = Array.isArray(fn.body);
  if ((mode === "statements") === structured) {
    return;
  }
  transactDoc(activeTab.value, (t) =>
    mutateUpdateProperty(t, selection, key, {
      ...fn,
      body: mode === "statements" ? [] : "",
    }),
  );
}

/** Add a binding on the first unbound suggestion, pointed at the first function this document has. */
function addEventBinding(): void {
  const { functionDefs, selection, targets } = plans;
  const tab = activeTab.value;
  if (!selection || !tab) {
    return;
  }
  // A repeating list in the selection is not an element, so it has no events to bind.
  const bound = targets.filter((path) => {
    const node = getNodeAtPath(tab.doc.document, path);
    return node !== undefined && !("$prototype" in node);
  });
  // Free on every selected element, so adding never overwrites what one of them already does.
  const evName = EVENT_NAMES.find((name) =>
    bound.every((path) => !getNodeAtPath(tab.doc.document, path)?.[name]),
  );
  if (evName === undefined) {
    notify.warn("Every common event is already bound here. Pick Other name on a binding instead.");
    return;
  }
  commitToTargets(
    bound,
    evName,
    functionDefs.length > 0
      ? { $ref: stateRef(functionDefs[0]![0]) }
      : { $prototype: "Function", body: "", parameters: [] },
  );
}
