/**
 * Popover correctness rules — one implementation, shared by every surface that judges a document.
 *
 * The HTML Popover API is expressed in Jx entirely through `attributes` and nested `style` keys, so
 * nothing in the toolchain had an opinion about it and three shipped sites drifted into three
 * different wrong answers. These rules are that opinion, and they live in `@jxsuite/schema` because
 * they are facts about a document TREE — no DOM, no renderer, no cascade — which is what lets the
 * Studio's Problems report, `jx build` and the starter conformance test all reach them without any
 * of the three depending on the other two.
 *
 * Two findings here are not intuitions; they are the two defects that actually shipped:
 *
 * 1. **`display` in a popover's base rule.** The UA sheet hides a closed popover with
 *    `[popover]:not(:popover-open) { display: none }`. That rule is UA-origin, so ANY author
 *    `display` beats it at any specificity, and the panel is laid out on every page whether open or
 *    not — usually parked off the side of the viewport by the `transform` that was meant to animate
 *    it. Nothing looks wrong until you scroll sideways or read the page with a screen reader.
 * 2. **`popovertarget` on an `<a>`.** `popovertarget` and `popovertargetaction` come from the
 *    `PopoverTargetAttributes` IDL mixin, which HTML includes into `HTMLButtonElement` and
 *    `HTMLInputElement` and into NOTHING else. On any other element they parse and do nothing. They
 *    look like they work because a link inside an open popover dismisses it by navigating away — an
 *    alibi that fails for `target="_blank"` and for a same-document `#hash`, both of which exist in
 *    the fleet today.
 *
 * @docs framework/concepts/overlays
 */

import {
  getNestedStyle,
  isBoolean,
  isJsonObject,
  isNestedStyle,
  isNodeObject,
  isNonNullObject,
  isString,
} from "./guards";
import type { JsonObject, JxElement, JxStyle } from "../types";

/**
 * How sure an authoring check is: `error` is certainly broken, `warn` is very probably not what was
 * meant. Shared by every check that reports into the editor (overlays, dialogs, accessibility).
 */
export type FindingSeverity = "error" | "warn";

/**
 * The three keywords the `popover` attribute accepts.
 *
 * It is an ENUMERATED attribute, not a boolean one: the missing-value default is `auto` (so a bare
 * `popover` and `popover=""` are both auto popovers) and the **invalid**-value default is `manual`.
 * That asymmetry is why `popover="true"` is a silent defect rather than a loud one — it parses, and
 * the popover simply stops light-dismissing and stops answering Escape.
 */
export const POPOVER_MODES = ["auto", "manual", "hint"] as const;

/**
 * The only two elements that can invoke a popover.
 *
 * Verified against the committed WHATWG IDL (`@webref/idl/html.idl`): `PopoverTargetAttributes` is
 * `includes`d into `HTMLInputElement` and `HTMLButtonElement`, and no third interface.
 */
export const POPOVER_INVOKER_TAGS: ReadonlySet<string> = new Set(["button", "input"]);

/** The house spelling. `""` means the same thing but renders as "unset" in the Studio inspector. */
export const POPOVER_DEFAULT_MODE = "auto";

/** Every rule this module can report. One id per defect, stable enough for a Problem key. */
export type PopoverRule =
  | "base-display"
  | "breakpoint-display"
  | "base-visibility"
  | "invoker-not-button"
  | "invalid-mode"
  | "target-missing"
  | "target-mismatch"
  | "no-invoker"
  | "no-open-rule"
  | "no-open-display"
  | "cut-exit"
  | "link-does-not-dismiss"
  | "unsafe-anchor";

/**
 * The mechanical repair a finding can carry, or absent when the fix is a judgement.
 *
 * `display` moves the declaration into `:popover-open`; `open-display` adds the one the layout
 * implies; `invoker` removes two attributes that do nothing; `mode` writes the house spelling.
 * Everything else — which popover a link should target, whether a `#hash` belongs in a drawer — is
 * a content decision, and a button that guesses at one is worse than no button (ATAG B.3.2's
 * point).
 */
export type PopoverFix = "display" | "open-display" | "invoker" | "mode";

/** A path into the document, in the same segment vocabulary the studio's `JxPath` uses. */
export type PopoverPath = (string | number)[];

export interface PopoverDefect {
  rule: PopoverRule;
  /** Where the defect is, so a repair can address the node without searching for it again. */
  path: PopoverPath;
  /** One sentence naming what is wrong, in the author's language. */
  message: string;
  /** Why it is wrong and what to do instead. */
  detail: string;
  /** `error` is certainly broken; `warn` is very probably not what was meant. */
  severity: FindingSeverity;
  fix?: PopoverFix;
}

// ─── Reading a node ─────────────────────────────────────────────────────────────

/** The attribute bag, whatever shape the author wrote it in. */
export function attrs(node: JxElement): JsonObject {
  return isJsonObject(node.attributes) ? node.attributes : {};
}

/** An attribute's literal string value, or null when absent or bound. */
export function literalAttr(node: JxElement, name: string): string | null {
  const value = attrs(node)[name];
  return isString(value) ? value : null;
}

/** The element's tag, lowercased, or "" when it is a tag expression or absent. */
export function tagOf(node: JxElement): string {
  return isString(node.tagName) ? node.tagName.toLowerCase() : "";
}

/** How the author addresses this node in a message: its id if it has one, else its tag. */
export function labelOf(node: JxElement, fallback = "the popover"): string {
  const id = isString(node.id) ? node.id : literalAttr(node, "id");
  if (id) {
    return `#${id}`;
  }
  const tag = tagOf(node);
  return tag === "" ? fallback : `the <${tag}>`;
}

/**
 * The popover mode this node declares, or null when it is not a popover.
 *
 * Returns the RAW value rather than a normalised one, because the difference between `""`, `"auto"`
 * and `true` is exactly what two of the rules below are about. A bound value (`{"$ref": …}` or a
 * `"${…}"` template) answers `null` for the mode but still counts as a popover — see
 * {@link isPopover} — because the lint must not accuse an author of a defect it cannot see.
 */
export function popoverModeOf(node: JxElement): string | null {
  const raw = attrs(node).popover;
  return isString(raw) ? raw : null;
}

/**
 * What a caller knows about the custom elements in scope, which the schema cannot know by itself.
 *
 * A kit element's `popover` attribute lives in its DEFINITION, so a consumer's node is `{"tagName":
 * "jx-popover", "attributes": {"id": "p1"}}` and every structural rule here read it as an ordinary
 * `<div>`: a command aimed at it was a target mismatch, `documentHasPopover` was false, and an
 * author who dropped one on a page could not open it on the canvas at all. The tags come in rather
 * than out, so the schema keeps no dependency on any particular kit.
 */
export interface OverlayScope {
  /** Tags whose definition declares `popover`. Studio passes the kit's; the compiler the project's. */
  popoverTags?: ReadonlySet<string>;
  /**
   * Tags whose definition FORWARDS the invoker attributes to a native button inside itself.
   *
   * `popovertarget` and `commandfor` come from an IDL mixin HTML includes into `HTMLButtonElement`
   * and `HTMLInputElement` and nothing else, so on any other tag they parse and do nothing — which
   * is what `invoker-not-button` is for. A custom element that observes them and passes them to its
   * own inner `<button>` is the exception, and without this the rule fires on the natural spelling
   * of the kit's own documented usage.
   */
  invokerTags?: ReadonlySet<string>;
}

/** The invoker attributes an element must observe to be forwarding them to a native button. */
const INVOKER_ATTRS = ["popovertarget", "popovertargetaction", "command", "commandfor"] as const;

/**
 * Derive an {@link OverlayScope} from the element definitions a document may use.
 *
 * One definition of what makes a tag each kind, so the kit, `jx validate` and the studio cannot
 * disagree about the same project. A definition IS a popover when its own root carries `popover`,
 * and it FORWARDS invocation when it observes all four invoker attributes — which is the only
 * evidence available from the document alone, and is what a forwarding element must do to receive
 * them at all.
 *
 * @param definitions - The element documents in scope.
 * @returns {OverlayScope} The two tag sets, ready to pass to any rule here.
 */
export function overlayScopeFor(definitions: Iterable<JxElement | null>): OverlayScope {
  const popoverTags = new Set<string>();
  const invokerTags = new Set<string>();
  for (const def of definitions) {
    // A definition file whose JSON is a bare `null` still parses, so the compiler can pass one.
    const tag = def !== null && isString(def.tagName) ? def.tagName : "";
    if (def === null || !tag.includes("-")) {
      continue;
    }
    if (declaresPopover(def)) {
      popoverTags.add(tag);
    }
    const observed = def.observedAttributes;
    if (Array.isArray(observed) && INVOKER_ATTRS.every((attr) => observed.includes(attr))) {
      invokerTags.add(tag);
    }
  }
  return { invokerTags, popoverTags };
}

/**
 * Whether the node ITSELF declares `popover`, however it was written.
 *
 * The style rules are judged against this rather than {@link isPopover}, because they read the
 * style the node carries and a consumer's `<jx-popover>` carries none — the definition owns it. A
 * scope-aware check there would report `no-open-rule` on every correct consumer, and that rule is a
 * warning the conformance suites assert away entirely.
 */
export function declaresPopover(node: JxElement): boolean {
  /* BOTH spellings, which is what "however it was written" has to mean. `popover` is not a reserved
     key, so a top-level `"popover": "auto"` reaches `bindProperty` and is set as the DOM PROPERTY —
     a real popover, reflected back to the attribute — and reading only the bag left one invisible
     to every rule here: no `base-display` finding, no `no-open-rule` finding, and its tag missing
     from the scope, so consumers of that definition went unrecognised too. `idOf` below already
     reads a key either way, for the same reason. */
  return "popover" in attrs(node) || "popover" in node;
}

/**
 * Whether the node IS a popover: it declares `popover`, or its tag names a definition that does.
 *
 * This is the structural question — what an id refers to, what an invoker may target, what a node
 * is enclosed by — and a kit popover answers yes to all three.
 */
export function isPopover(node: JxElement, scope?: OverlayScope): boolean {
  return declaresPopover(node) || (scope?.popoverTags?.has(tagOf(node)) ?? false);
}

/** The node's own `id`, from either the top-level key or the attribute bag. */
export function idOf(node: JxElement): string | null {
  if (isString(node.id) && node.id !== "") {
    return node.id;
  }
  const attr = literalAttr(node, "id");
  return attr === "" ? null : attr;
}

// ─── Walking a document ─────────────────────────────────────────────────────────

export interface Visit {
  node: JxElement;
  path: PopoverPath;
  /** The nearest enclosing popover, so an invoker can be judged against the panel it sits in. */
  enclosing: JxElement | null;
}

/**
 * Every element in the tree, with its path, in document order.
 *
 * Descends `children` (including a repeater's `map` template) and `$switch` `cases`, matching the
 * reach of `a11y-report.ts`'s own walk. The path segments are the ones the studio's mutators
 * address a node by, so a repair can be applied without a second search.
 *
 * @param root - The document or subtree to walk.
 * @yields {Visit} Each element, its path, and the popover it is inside (if any).
 */
export function* walk(
  root: JxElement,
  path: PopoverPath = [],
  enclosing: JxElement | null = null,
  scope?: OverlayScope,
): Generator<Visit> {
  yield { enclosing, node: root, path };
  const inside = isPopover(root, scope) ? root : enclosing;
  const { children } = root;
  if (Array.isArray(children)) {
    for (const [index, child] of children.entries()) {
      if (isNonNullObject(child)) {
        yield* walk(child, [...path, "children", index], inside, scope);
      }
    }
  } else if (isJsonObject(children) && isNodeObject(children.map)) {
    yield* walk(children.map, [...path, "children", "map"], inside, scope);
  }
  const template = isNodeObject(root.map) ? root.map : null;
  if (template) {
    yield* walk(template, [...path, "map"], inside, scope);
  }
  const cases = isJsonObject(root.cases) ? root.cases : {};
  for (const [key, branch] of Object.entries(cases)) {
    if (isNonNullObject(branch)) {
      yield* walk(branch, [...path, "cases", key], inside, scope);
    }
  }
}

/**
 * Every `id` in the document that carries `popover`.
 *
 * The Studio's `popovertarget` picker offers exactly this list. It is the OPEN DOCUMENT only, and
 * deliberately so: a `popovertarget` resolves in the rendered DOM, and a page composes components
 * whose internals this document cannot see. The picker therefore offers what it can prove and never
 * refuses what it cannot — which is also why {@link findPopoverDefects}'s `target-missing` rule only
 * fires in a document that declares at least one popover of its own.
 *
 * @param doc - The document to scan.
 * @returns The ids, in document order, without duplicates.
 */
export function popoverIdsIn(doc: JxElement, scope?: OverlayScope): string[] {
  const ids: string[] = [];
  for (const { node } of walk(doc, [], null, scope)) {
    if (!isPopover(node, scope)) {
      continue;
    }
    const id = idOf(node);
    if (id !== null && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Whether the document declares any popover at all.
 *
 * What "is this command available?" asks. Availability has to be a fact about the DOCUMENT rather
 * than about the selection: a caller may name a popover explicitly — the palette, the assistant, a
 * screenshot step — and gating on the selection would refuse those before they were read. The
 * specific refusal ("that path is not a popover") belongs to the run, where the argument exists.
 *
 * @param doc - The document to scan.
 * @returns True when at least one node declares `popover`.
 */
export function documentHasPopover(doc: JxElement, scope?: OverlayScope): boolean {
  for (const { node } of walk(doc, [], null, scope)) {
    if (isPopover(node, scope)) {
      return true;
    }
  }
  return false;
}

// ─── Style inspection ───────────────────────────────────────────────────────────

/** Whether a style key names an at-rule group (`@--md`, `@(print)`, `@starting-style`). */
function isAtRule(key: string): boolean {
  return key.startsWith("@");
}

/** Whether a style key names a nested selector rather than a property. */
function isSelector(key: string): boolean {
  return key.startsWith(":") || key.startsWith("&") || key.startsWith(".") || key.startsWith("[");
}

/** A scalar style value as text, or null when the key is absent or holds a nested block. */
export function scalar(style: JxStyle | undefined, prop: string): string | null {
  const value = style?.[prop];
  /* `Array.isArray` as well as the block guard: several blocks under one key is a rule written more
     than once (spec.md §9.4), and stringifying it gives `[object Object]` — a declaration value
     that is not one, which every caller here would then compare against. */
  if (value === undefined || isNestedStyle(value) || Array.isArray(value)) {
    return null;
  }
  return String(value);
}

/**
 * Whether any nested selector under `style` declares `display`.
 *
 * Accepts both spellings of the open state — `":popover-open"` and `"&:popover-open"` compile to
 * the same selector — and looks one at-rule deep, because `@--md { ":popover-open": {…} }` is a
 * legitimate place to put a breakpoint-specific open display.
 */
function declaresOpenDisplay(style: JxStyle | undefined): boolean {
  /* `?? {}` rather than an early return: a bare popover with no style at all reaches here, and a
     guard clause for it would be a branch no test can distinguish from the empty-object case. */
  for (const [key, value] of Object.entries(style ?? {})) {
    if (!isNestedStyle(value)) {
      continue;
    }
    if (isSelector(key) && key.includes(":popover-open") && scalar(value, "display") !== null) {
      return true;
    }
    if (isAtRule(key) && declaresOpenDisplay(value)) {
      return true;
    }
  }
  return false;
}

/** Whether any nested selector under `style` is a `:popover-open` rule, whatever it declares. */
function declaresOpenRule(style: JxStyle | undefined): boolean {
  /* `?? {}` rather than an early return: a bare popover with no style at all reaches here, and a
     guard clause for it would be a branch no test can distinguish from the empty-object case. */
  for (const [key, value] of Object.entries(style ?? {})) {
    if (!isNestedStyle(value)) {
      continue;
    }
    if (isSelector(key) && key.includes(":popover-open")) {
      return true;
    }
    if (isAtRule(key) && declaresOpenRule(value)) {
      return true;
    }
  }
  return false;
}

/**
 * Properties that only mean anything under `display: flex` or `display: grid`.
 *
 * The list is short on purpose: each of these is inert under `display: block`, so declaring one is
 * a statement about the box the author expects. `gap` is the exception that earns its place — it
 * applies to multi-column layout too, but on a popover panel it never means that.
 */
const BOX_LAYOUT_PROPS = [
  "flexDirection",
  "flex-direction",
  "alignItems",
  "align-items",
  "justifyContent",
  "justify-content",
  "flexWrap",
  "flex-wrap",
  "gridTemplateColumns",
  "grid-template-columns",
  "gridTemplateRows",
  "grid-template-rows",
  "gap",
];

/** Whether the base rule is written for a flex or grid box. */
function usesBoxLayout(style: JxStyle | undefined): boolean {
  return BOX_LAYOUT_PROPS.some((prop) => scalar(style, prop) !== null);
}

/** The at-rule keys under `style` whose block sets `display` directly. */
function breakpointsSettingDisplay(style: JxStyle | undefined): string[] {
  if (!style) {
    return [];
  }
  const keys: string[] = [];
  for (const [key, value] of Object.entries(style)) {
    if (isAtRule(key) && isNestedStyle(value) && scalar(value, "display") !== null) {
      keys.push(key);
    }
  }
  return keys;
}

/** Every transition value declared on the element, base rule and at-rule blocks alike. */
function transitionValues(style: JxStyle | undefined): string[] {
  if (!style) {
    return [];
  }
  const out: string[] = [];
  const own = scalar(style, "transition");
  if (own !== null) {
    out.push(own);
  }
  for (const [key, value] of Object.entries(style)) {
    if (isAtRule(key) && isNestedStyle(value)) {
      out.push(...transitionValues(value));
    }
  }
  return out;
}

/** Whether the element positions itself with CSS anchor positioning. */
function usesAnchorPositioning(style: JxStyle | undefined): boolean {
  if (!style) {
    return false;
  }
  if (scalar(style, "positionAnchor") !== null || scalar(style, "position-anchor") !== null) {
    return true;
  }
  return ["top", "left", "right", "bottom", "inset", "insetBlockStart", "insetInlineStart"].some(
    (prop) => (scalar(style, prop) ?? "").includes("anchor("),
  );
}

/**
 * Whether an anchor-positioned element has something to fall back on.
 *
 * `position-area` and `position-try-fallbacks` degrade to nothing rather than to `auto`, and a
 * `@supports` block can restate the position without anchors. A bare `top: anchor(bottom)` has
 * neither: when `anchor()` does not resolve the inset computes to `auto`, and a `position: fixed`
 * box with four `auto` insets falls back to its STATIC position — which, for a panel declared
 * inside a header, is in the middle of the header.
 */
function hasAnchorFallback(style: JxStyle | undefined): boolean {
  if (!style) {
    return false;
  }
  if (
    scalar(style, "positionArea") !== null ||
    scalar(style, "position-area") !== null ||
    scalar(style, "positionTryFallbacks") !== null ||
    scalar(style, "position-try-fallbacks") !== null
  ) {
    return true;
  }
  return Object.keys(style).some((key) => key.startsWith("@supports"));
}

// ─── The rules ──────────────────────────────────────────────────────────────────

/** The sentence every overlay and dialog defect ends with, pointing at the concept page. */
export const OVERLAY_DOCS = "See docs/framework/concepts/overlays.";

/**
 * Every popover defect in a document, in document order.
 *
 * One walk. The popover ids are collected on the way, so an invoker naming an id that appears later
 * in the tree still resolves — the rules are about the document, not about reading order.
 *
 * @param doc - The document to check.
 * @returns The defects, most structural first within each node.
 */
export function findPopoverDefects(doc: JxElement, scope?: OverlayScope): PopoverDefect[] {
  const visits = [...walk(doc, [], null, scope)];
  const ids = popoverIdsIn(doc, scope);
  const hasAnyPopover = visits.some(({ node }) => isPopover(node, scope));
  const targeted = new Set<string>();
  for (const { node } of visits) {
    if (POPOVER_INVOKER_TAGS.has(tagOf(node))) {
      const target = literalAttr(node, "popovertarget");
      if (target !== null) {
        targeted.add(target);
      }
    }
  }

  const defects: PopoverDefect[] = [];
  for (const { enclosing, node, path } of visits) {
    defects.push(...invokerDefects(node, path, enclosing, ids, hasAnyPopover, scope));
    // The node's OWN declaration, not the scope-aware one: these rules read the style this node
    // Carries, and a consumer of a kit popover carries none.
    if (declaresPopover(node)) {
      defects.push(...panelDefects(node, path, targeted));
    }
  }
  return defects;
}

/** The rules that judge an element carrying `popovertarget`, or a link inside a panel. */
function invokerDefects(
  node: JxElement,
  path: PopoverPath,
  enclosing: JxElement | null,
  ids: string[],
  hasAnyPopover: boolean,
  scope?: OverlayScope,
): PopoverDefect[] {
  const out: PopoverDefect[] = [];
  const tag = tagOf(node);
  const target = literalAttr(node, "popovertarget");
  const isInvoker = POPOVER_INVOKER_TAGS.has(tag) || (scope?.invokerTags?.has(tag) ?? false);

  if (target !== null && !isInvoker) {
    out.push({
      detail:
        "`popovertarget` and `popovertargetaction` come from the `PopoverTargetAttributes` IDL " +
        "mixin, which HTML includes into `HTMLButtonElement` and `HTMLInputElement` and into " +
        "nothing else. Elsewhere they parse and do nothing. A link inside an open popover " +
        "dismisses it by navigating away, which is why this looks like it works — but it does " +
        `not for a new tab or a same-page fragment. Remove both attributes. ${OVERLAY_DOCS}`,
      fix: "invoker",
      message: `<${tag || "element"}> carries popovertarget, which only <button> and <input> support.`,
      path,
      rule: "invoker-not-button",
      severity: "error",
    });
    return out;
  }

  if (target !== null) {
    if (hasAnyPopover && !ids.includes(target)) {
      const known =
        ids.length > 0 ? `The popovers here are: ${ids.map((id) => `"${id}"`).join(", ")}. ` : "";
      out.push({
        detail:
          `No element in this document declares \`popover\` with the id "${target}". ${known}` +
          `A target that names nothing does nothing, silently. ${OVERLAY_DOCS}`,
        message: `popovertarget="${target}" names no popover in this document.`,
        path,
        rule: "target-missing",
        severity: "error",
      });
    } else if (enclosing !== null && idOf(enclosing) !== null && idOf(enclosing) !== target) {
      out.push({
        detail:
          `This control is inside ${labelOf(enclosing)} but targets "${target}". Dismissing a ` +
          "different popover leaves the one the reader is looking at open. This is usually a " +
          `copy-paste between two panels in the same file. ${OVERLAY_DOCS}`,
        message: `A control inside ${labelOf(enclosing)} targets "${target}" instead.`,
        path,
        rule: "target-mismatch",
        severity: "warn",
      });
    }
  }

  if (tag === "a" && enclosing !== null && target === null) {
    const href = literalAttr(node, "href") ?? (isString(node.href) ? node.href : null);
    const blank = literalAttr(node, "target") === "_blank";
    const fragment = href !== null && href.includes("#");
    if (blank || fragment) {
      const why = blank
        ? "it opens a new tab, so the panel stays open on the page behind it. "
        : "it is a same-document fragment, so the page scrolls behind the open panel. ";
      out.push({
        detail:
          `A link inside a panel normally dismisses it by navigating away. This one does not: ${why}` +
          "There is no declarative fix — a link cannot carry `popovertarget`. Move it out of the " +
          `panel, make it a <button>, or accept it deliberately. ${OVERLAY_DOCS}`,
        message: `A link inside ${labelOf(enclosing)} does not dismiss it.`,
        path,
        rule: "link-does-not-dismiss",
        severity: "warn",
      });
    }
  }
  return out;
}

/** The rules that judge the panel itself. */
function panelDefects(
  node: JxElement,
  path: PopoverPath,
  targeted: ReadonlySet<string>,
): PopoverDefect[] {
  const out: PopoverDefect[] = [];
  const { style } = node;
  const label = labelOf(node);
  const mode = popoverModeOf(node);

  const popoverModes: readonly string[] = POPOVER_MODES;
  if (mode !== null && mode !== "" && !popoverModes.includes(mode)) {
    out.push({
      detail:
        "`popover` is an enumerated attribute taking `auto`, `manual` or `hint`. Anything else " +
        "falls back to the invalid-value default `manual`, which gives up light dismiss and gives " +
        `up Escape — so the panel opens and there is no way to close it. Write "auto". ${OVERLAY_DOCS}`,
      fix: "mode",
      message: `${label} declares popover="${mode}", which is not one of auto, manual or hint.`,
      path,
      rule: "invalid-mode",
      severity: "error",
    });
  } else if (isBoolean(attrs(node).popover)) {
    out.push({
      detail:
        "`popover` carries its value in its text, so a boolean is not the right shape. Written " +
        'as `true` it reaches two of the compiler\'s emitters as `popover="true"`, which is not ' +
        "one of the three keywords, so HTML falls back to `manual`: no light dismiss, no Escape, " +
        `and the trigger stops toggling. Write "auto". ${OVERLAY_DOCS}`,
      fix: "mode",
      message: `${label} writes popover as a boolean.`,
      path,
      rule: "invalid-mode",
      severity: "error",
    });
  }

  const baseDisplay = scalar(style, "display");
  /* `revert` is the one value that does NOT beat the UA rule — it rolls the cascade back TO it, so
     a closed panel still computes `display: none` and an open one still takes its `:popover-open`
     declaration (measured in Chrome 152: closed `none`, open `flex`). It is what an author writes
     when the interpreter would otherwise inject a default `display` on a custom element, which is
     exactly the defect this rule is about — so refusing it would refuse the fix. */
  if (baseDisplay !== null && baseDisplay !== "revert" && baseDisplay !== "revert-layer") {
    out.push({
      detail:
        "A closed popover is hidden by the browser's own `[popover]:not(:popover-open) { display: " +
        "none }`. That rule is UA-origin, so any author `display` beats it at any specificity, and " +
        "the panel is laid out on every page whether it is open or not — usually parked off the " +
        "side of the viewport by the transform meant to animate it, so nothing looks wrong until " +
        `you scroll sideways. \`display\` belongs in \`:popover-open\` and nowhere else. ${OVERLAY_DOCS}`,
      fix: "display",
      message: `${label} sets display in its base rule.`,
      path,
      rule: "base-display",
      severity: "error",
    });
  }

  for (const key of breakpointsSettingDisplay(style)) {
    out.push({
      detail:
        `The same defect as a base \`display\`, arriving through \`${key}\` and therefore only at ` +
        "one width — which is what makes it hard to see. Gate the TRIGGER on a breakpoint, never " +
        `the panel: the popover mechanism is what hides the panel. ${OVERLAY_DOCS}`,
      fix: "display",
      message: `${label} sets display inside ${key}.`,
      path,
      rule: "breakpoint-display",
      severity: "error",
    });
  }

  if (scalar(style, "visibility") !== null) {
    out.push({
      detail:
        "A second hiding mechanism the browser already provides. Once `display` leaves the base " +
        "rule this one only adds a frame of flicker on open, and it hides the element from " +
        `assistive technology in a way \`display: none\` already did. ${OVERLAY_DOCS}`,
      fix: "display",
      message: `${label} also hides itself with visibility.`,
      path,
      rule: "base-visibility",
      severity: "warn",
    });
  }

  if (!declaresOpenRule(style)) {
    out.push({
      detail:
        "Nothing changes when it opens, so no transition on it can run and — if `display` is not " +
        "in the base rule — the panel has no `display` at all while open. This is usually a panel " +
        `that was styled before it was made a popover. ${OVERLAY_DOCS}`,
      message: `${label} has no :popover-open rule.`,
      path,
      rule: "no-open-rule",
      severity: "warn",
    });
  } else if (!declaresOpenDisplay(style) && baseDisplay === null && usesBoxLayout(style)) {
    /* Narrow deliberately. "The open rule sets no display" fires on every panel that is happy with
       the UA's `display: block` — which is two of jxsuite.com's three, so as a bare rule it was
       noise on the one site that gets popovers right. It is only a defect when the base rule is
       ALREADY written for flex or grid, because then nothing ever turns that layout on. */
    out.push({
      detail:
        `${label} declares flex or grid properties, but neither its base rule nor its ` +
        "`:popover-open` rule sets a `display` for them to apply to — and the base rule must not " +
        "(that is what keeps the closed panel hidden). So it opens with the UA's `display: block` " +
        `and the layout silently does nothing. Put \`display: flex\` in \`:popover-open\`. ${OVERLAY_DOCS}`,
      fix: "open-display",
      message: `${label} is laid out with flex or grid but never sets display.`,
      path,
      rule: "no-open-display",
      severity: "error",
    });
  }

  for (const value of transitionValues(style)) {
    if (value.includes("display") && !value.includes("overlay")) {
      out.push({
        detail:
          "`display …allow-discrete` keeps the box alive while it animates out; `overlay " +
          "…allow-discrete` is what keeps it in the TOP LAYER for those same milliseconds. " +
          "Without it the panel drops behind the page content and the backdrop disappears a frame " +
          `early, so the exit reads as a flicker rather than an animation. ${OVERLAY_DOCS}`,
        message: `${label} transitions display but not overlay.`,
        path,
        rule: "cut-exit",
        severity: "warn",
      });
      break;
    }
  }

  if (usesAnchorPositioning(style) && !hasAnchorFallback(style)) {
    out.push({
      detail:
        "When `anchor()` does not resolve, every inset it feeds computes to `auto` — and a " +
        "`position: fixed` box with four `auto` insets falls back to its STATIC position, which " +
        "for a panel declared inside a header is in the middle of the header. Use `position-area` " +
        "with `position-try-fallbacks`, or add a `@supports` block that positions it without " +
        `anchors. ${OVERLAY_DOCS}`,
      message: `${label} is anchor-positioned with no fallback.`,
      path,
      rule: "unsafe-anchor",
      severity: "warn",
    });
  }

  const id = idOf(node);
  if (id !== null && !targeted.has(id)) {
    out.push({
      detail:
        "No `<button>` or `<input>` in this document names it with `popovertarget`. If it is " +
        "opened from another file or from a function that calls `showPopover()`, this is fine; " +
        `otherwise there is no way for a reader to open it. ${OVERLAY_DOCS}`,
      message: `${label} has no invoker in this document.`,
      path,
      rule: "no-invoker",
      severity: "warn",
    });
  }
  return out;
}

export interface PopoverDisplayRepair {
  /** Properties to delete from the popover's BASE rule. */
  base: string[];
  /** At-rule keys (`@--md`, …) whose block should lose its own `display`. The block itself stays. */
  breakpoints: string[];
  /** The `display` value to write into `:popover-open`, or null when it already declares one. */
  openDisplay: string | null;
}

/**
 * The style edit that repairs a `base-display` / `breakpoint-display` / `base-visibility` finding.
 *
 * Pure, and returned as data rather than applied, because the two callers write documents very
 * differently: the Studio goes through `transactDoc` so the move is one undo step, and a CLI fixer
 * would rewrite JSON on disk. Both need the same ANSWER — which declaration moves where — and that
 * answer is the part worth having one of.
 *
 * `null` when there is nothing to move. When `:popover-open` already declares a `display`, the base
 * one is deleted and the existing open value kept: the open state is the author's intent and the
 * base rule is the accident.
 *
 * @param style - The popover's own style object.
 * @returns The properties to remove from the base rule, and the value to write into
 *   `:popover-open`.
 */
export function popoverDisplayRepair(style: JxStyle | undefined): PopoverDisplayRepair | null {
  if (!style) {
    return null;
  }
  const base: string[] = [];
  if (scalar(style, "display") !== null) {
    base.push("display");
  }
  if (scalar(style, "visibility") !== null) {
    base.push("visibility");
  }
  const breakpoints = breakpointsSettingDisplay(style);
  if (base.length === 0 && breakpoints.length === 0) {
    return null;
  }
  const existing =
    getNestedStyle(style, ":popover-open") ?? getNestedStyle(style, "&:popover-open");
  const openDisplay =
    scalar(existing, "display") !== null ? null : (scalar(style, "display") ?? null);
  return { base, breakpoints, openDisplay };
}
