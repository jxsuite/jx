/**
 * Accessibility rules over a Jx document — the static half of WAI-ARIA and WCAG conformance.
 *
 * The same shape as `overlays.ts` and `dialogs.ts`: one walk, one defect record, a sentence an
 * author can act on, and a rule that stays silent whenever the fact it needs is BOUND rather than
 * written. A `${…}` template or a `{ $ref }` in a name, a role or an id is a value the document
 * decides at run time, and a lint that accused the author of a defect it could not see would teach
 * them to ignore it. Every rule here names the WCAG success criterion it stands on, so a finding
 * reads as a citation rather than an opinion.
 *
 * What is NOT judged, deliberately: colour and contrast (a style question the kit's tokens answer
 * and `check-styles` gates), keyboard behaviour (a runtime question), and reading order. Those
 * belong to a browser, not to a walk over JSON.
 *
 * @docs framework/concepts/accessibility
 */

import { isJsonObject, isNodeObject, isNonNullObject, isRef, isString } from "./guards";
import { attrs, labelOf, tagOf } from "./overlays";
import type { JxElement } from "../types";
import type { FindingSeverity, PopoverPath } from "./overlays";

export type A11yRule =
  | "interactive-unnamed"
  | "img-alt-missing"
  | "aria-target-missing"
  | "tab-outside-tablist"
  | "tablist-none-selected"
  | "menuitem-outside-menu"
  | "option-outside-listbox"
  | "custom-element-in-select"
  | "dialog-unnamed"
  | "activedescendant-not-focusable";

export interface A11yDefect {
  rule: A11yRule;
  /** Where the defect is. */
  path: PopoverPath;
  /** One sentence naming what is wrong, in the author's language. */
  message: string;
  /** Why it is wrong and what to do instead. */
  detail: string;
  /** `error` fails a conformance check; `warn` is very probably not what was meant. */
  severity: FindingSeverity;
  /** The WCAG 2.2 success criterion the rule stands on, e.g. `4.1.2`. */
  criterion: WcagCriterion;
}

/** The success criteria the rules cite, by number. */
export const WCAG_CRITERIA = {
  "1.1.1": "Non-text Content",
  "1.3.1": "Info and Relationships",
  "2.1.1": "Keyboard",
  "4.1.2": "Name, Role, Value",
} as const;

/** The number of a success criterion some rule here cites: a key of {@link WCAG_CRITERIA}. */
export type WcagCriterion = keyof typeof WCAG_CRITERIA;

const DOCS = "See docs/framework/concepts/accessibility.";

// ─── Reading a node ─────────────────────────────────────────────────────────────

/**
 * An attribute or top-level property as the rules can read it.
 *
 * `absent` is not written (or written as `null`); `bound` is a value the document decides at run
 * time (a `$ref`, an expression, or a `${…}` template); `text` is a literal string; `other` is any
 * other literal (a number, a boolean, an array), of which only `true` means anything to a rule.
 */
type Reading =
  | { kind: "absent" }
  | { kind: "bound" }
  | { kind: "text"; text: string }
  | { kind: "other"; isTrue: boolean };

/** Read an attribute or top-level property, whichever the author wrote. */
function read(node: JxElement, name: string): Reading {
  const bag = attrs(node);
  const value = name in bag ? bag[name] : node[name];
  if (value === undefined || value === null) {
    return { kind: "absent" };
  }
  if (isRef(value) || isJsonObject(value)) {
    return { kind: "bound" };
  }
  if (isString(value)) {
    return value.includes("${") ? { kind: "bound" } : { kind: "text", text: value };
  }
  return { isTrue: value === true, kind: "other" };
}

/** A literal, non-empty string value, or null when absent, empty or bound. */
function literal(node: JxElement, name: string): string | null {
  const value = read(node, name);
  return value.kind === "text" && value.text.trim() !== "" ? value.text : null;
}

/** Whether the author wrote the attribute at all, bound or not. */
function has(node: JxElement, name: string): boolean {
  return read(node, name).kind !== "absent";
}

/** The sentinel a reader returns for a value the document decides at run time. */
const BOUND = "bound";

/** The node's role, lowercased; `null` when it has none and `"bound"` when it is not decidable. */
function roleOf(node: JxElement): string | null {
  const value = read(node, "role");
  if (value.kind === "bound") {
    return BOUND;
  }
  return value.kind === "text" ? value.text.trim().toLowerCase().split(/\s+/)[0]! : null;
}

/** The node's literal id, or `"bound"` when it has one the document decides at run time. */
function idStateOf(node: JxElement): string | null {
  const value = read(node, "id");
  if (value.kind === "bound") {
    return BOUND;
  }
  return value.kind === "text" && value.text !== "" ? value.text : null;
}

/** Whether a name source the platform reads is present, bound or literal and non-empty. */
function hasNameSource(node: JxElement, name: string): boolean {
  const value = read(node, name);
  return value.kind === "bound" || (value.kind === "text" && value.text.trim() !== "");
}

/**
 * Whether the node's CONTENT can name it — text, a slot that may carry text, a named image, or
 * anything the document decides at run time.
 *
 * Conservative on purpose: a `$map`, a `$switch` with any named case, or a bound `textContent` all
 * count as content, because the lint may not accuse what it cannot read.
 */
function hasContentName(node: JxElement): boolean {
  const text = node.textContent;
  if (isString(text)) {
    if (text.trim() !== "") {
      return true;
    }
  } else if (text !== undefined && text !== null) {
    return true;
  }
  if (hasNameSource(node, "aria-label") || has(node, "aria-labelledby")) {
    return true;
  }
  if (tagOf(node) === "img" && (hasNameSource(node, "alt") || hasNameSource(node, "title"))) {
    return true;
  }
  if (tagOf(node) === "slot") {
    return true;
  }
  const { children } = node;
  if (Array.isArray(children)) {
    for (const child of children) {
      if (isString(child)) {
        if (child.trim() !== "") {
          return true;
        }
      } else if (isNonNullObject(child) && hasContentName(child)) {
        return true;
      }
    }
  } else if (children != null) {
    // A mapped array: rows the document decides. (`!= null` also refuses a JSON `null`.)
    return true;
  }
  if (isJsonObject(node.map)) {
    return true;
  }
  const cases = isJsonObject(node.cases) ? Object.values(node.cases) : [];
  return cases.some((branch) => isNodeObject(branch) && hasContentName(branch));
}

/** Roles that take their name from content, as ARIA's "name from: contents" allows. */
const CONTENT_NAMED_ROLES = new Set([
  "button",
  "checkbox",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "switch",
  "tab",
  "treeitem",
]);

/** Roles that must be named some other way — an accessible name from content is not allowed. */
const LABELLED_ROLES = new Set([
  "combobox",
  "listbox",
  "searchbox",
  "slider",
  "spinbutton",
  "textbox",
]);

/** `<input>` types named by their `value` rather than a label. */
const VALUE_NAMED_INPUTS = new Set(["button", "reset", "submit"]);

/** For each role the container rules judge, the container roles allowed to own it. */
const OWNING_ROLES: ReadonlyMap<string, readonly string[]> = new Map([
  ["menuitem", ["menu", "menubar"]],
  ["menuitemcheckbox", ["menu", "menubar"]],
  ["menuitemradio", ["menu", "menubar"]],
  ["option", ["listbox"]],
  ["tab", ["tablist"]],
]);

/** Every role on the owning side of that map, so one walk can collect what each of them owns. */
const CONTAINER_ROLES = new Set([...OWNING_ROLES.values()].flat());

// ─── Walking with ancestors ─────────────────────────────────────────────────────

interface Ancestry {
  node: JxElement;
  path: PopoverPath;
  /** Roles of every ancestor, nearest last; `"bound"` where one is not decidable. */
  roles: (string | null)[];
  /** Tags of every ancestor, nearest last. */
  tags: string[];
}

function* walkAncestry(
  root: JxElement,
  path: PopoverPath = [],
  roles: (string | null)[] = [],
  tags: string[] = [],
): Generator<Ancestry> {
  yield { node: root, path, roles, tags };
  const below = [...roles, roleOf(root)];
  const tagsBelow = [...tags, tagOf(root)];
  const { children } = root;
  if (Array.isArray(children)) {
    for (const [index, child] of children.entries()) {
      if (isNonNullObject(child)) {
        yield* walkAncestry(child, [...path, "children", index], below, tagsBelow);
      }
    }
  } else if (isJsonObject(children) && isNodeObject(children.map)) {
    yield* walkAncestry(children.map, [...path, "children", "map"], below, tagsBelow);
  }
  if (isNodeObject(root.map)) {
    yield* walkAncestry(root.map, [...path, "map"], below, tagsBelow);
  }
  if (isJsonObject(root.cases)) {
    for (const [key, branch] of Object.entries(root.cases)) {
      if (isNonNullObject(branch)) {
        yield* walkAncestry(branch, [...path, "cases", key], below, tagsBelow);
      }
    }
  }
}

/** Whether any ancestor is a custom element, whose definition may supply the container role. */
function underCustomElement(tags: string[]): boolean {
  return tags.some((tag) => tag.includes("-"));
}

// ─── The rules ──────────────────────────────────────────────────────────────────

function defect(
  rule: A11yRule,
  path: PopoverPath,
  message: string,
  detail: string,
  criterion: WcagCriterion,
  severity: FindingSeverity = "error",
): A11yDefect {
  return {
    criterion,
    detail: `${detail} ${DOCS}`,
    message,
    path,
    rule,
    severity,
  };
}

/**
 * The literal ids a family of id references names, and whether any of them points somewhere
 * unreadable.
 *
 * Two families use it: what the document's `<label for>` elements point at, where a `<label
 * for="row-${index}">` makes which control it names undecidable; and what the containers of one
 * role own through `aria-owns`, where one owning `"tab-${state.i}"` does the same.
 */
interface IdTargets {
  /** Every literal id named. */
  ids: Set<string>;
  /** One reference is bound, so which elements the family names is not decidable here. */
  bound: boolean;
}

/**
 * Whether an `<input>`, `<select>` or `<textarea>` is labelled by a `<label>`, by `for` or by
 * nesting.
 *
 * A BOUND id on either side answers true, which is this module's rule about not accusing an author
 * of a defect it cannot see. `<label for="row-${index}">` beside `<input id="row-${index}">` is the
 * only correct way to label a field inside a repeater, and both halves are templates: the id
 * resolves to the sentinel rather than to a value, and the `for` never enters the set at all. Read
 * literally that pairing looked like no label at all, so the one correct form was the one reported
 * — and at `error` severity, which fails `jx validate --strict` on a document that is fine.
 */
function labelledByLabel(id: string | null, labelledIds: IdTargets, tags: string[]): boolean {
  if (tags.includes("label")) {
    return true;
  }
  if (id === BOUND || labelledIds.bound) {
    return true;
  }
  return id !== null && labelledIds.ids.has(id);
}

function unnamedInteractive(visit: Ancestry, labelledIds: IdTargets): A11yDefect | null {
  const { node, path, tags } = visit;
  const tag = tagOf(node);
  const role = roleOf(node);
  if (role === "bound") {
    return null;
  }
  const named =
    hasNameSource(node, "aria-label") ||
    has(node, "aria-labelledby") ||
    hasNameSource(node, "title");
  if (named) {
    return null;
  }
  const what = labelOf(node, "the control");
  const fix = (how: string) =>
    defect(
      "interactive-unnamed",
      path,
      `${what} has no accessible name.`,
      `A control with no name is announced as its role alone, so a reader hears "button" and nothing else. ${how}`,
      "4.1.2",
    );
  /*
   * The NATIVE routes, judged before any role branch.
   *
   * A role on a native control is redundant, legal, and for `role="combobox"` on an `<input>` it is
   * the authoring practice the APG prescribes. Reporting the role first meant a `<label for>` was
   * never consulted for one, so the APG combobox — and a `role="slider"` range, and a
   * `role="spinbutton"` number — were all reported as unnamed while carrying a perfectly good name.
   */
  const nativeRoutes = nativeNameRoute(node, tag, labelledIds, tags);
  if (nativeRoutes === "named" || nativeRoutes === "exempt") {
    return null;
  }
  if (role !== null && CONTENT_NAMED_ROLES.has(role)) {
    return hasContentName(node) ? null : fix("Give it text content, or an aria-label.");
  }
  if (role !== null && LABELLED_ROLES.has(role)) {
    return fix("Give it an aria-label, or aria-labelledby naming its visible label.");
  }
  if (role !== null) {
    return null;
  }
  if (tag === "button" || tag === "summary" || (tag === "a" && has(node, "href"))) {
    return hasContentName(node) ? null : fix("Give it text content, or an aria-label.");
  }
  if (nativeRoutes === "unnamed") {
    return fix("Give it a <label for> naming its id, or an aria-label.");
  }
  if (nativeRoutes === "unnamed-value") {
    return fix("Give it a value, or an aria-label.");
  }
  if (nativeRoutes === "unnamed-alt") {
    return fix("Give it an alt, or an aria-label.");
  }
  return null;
}

/**
 * What the NATIVE labelling routes say about a form control or an image-map area, independently of
 * any role it carries.
 *
 * `"none"` means the node has no native route and these do not apply to it.
 */
function nativeNameRoute(
  node: JxElement,
  tag: string,
  labelledIds: IdTargets,
  tags: string[],
): "named" | "exempt" | "unnamed" | "unnamed-value" | "unnamed-alt" | "none" {
  /*
   * An image-map hotspot, whose `alt` IS its link text.
   *
   * HTML requires the attribute on every `<area>` that has an `href`, and there is no other route
   * to a name: an area is a void element, so it has no content to fall back on, and no `<label>`
   * points at one. An empty `alt` is therefore NOT the decision it is on an `<img>` — a decorative
   * link is a contradiction — which is why this reports through the name rule rather than through
   * `img-alt-missing`. An `<area>` with no `href` is not a link and owes nothing, so it falls
   * through to the role branches like any other element.
   */
  if (tag === "area") {
    if (!has(node, "href")) {
      return "none";
    }
    return hasNameSource(node, "alt") ? "named" : "unnamed-alt";
  }
  if (tag === "select" || tag === "textarea") {
    return labelledByLabel(idStateOf(node), labelledIds, tags) || hasNameSource(node, "placeholder")
      ? "named"
      : "unnamed";
  }
  if (tag !== "input") {
    return "none";
  }
  const type = (literal(node, "type") ?? "text").toLowerCase();
  if (type === "hidden" || (has(node, "type") && literal(node, "type") === null)) {
    return "exempt";
  }
  if (VALUE_NAMED_INPUTS.has(type)) {
    return hasNameSource(node, "value") ? "named" : "unnamed-value";
  }
  if (type === "image") {
    return hasNameSource(node, "alt") ? "named" : "unnamed-alt";
  }
  return labelledByLabel(idStateOf(node), labelledIds, tags) || hasNameSource(node, "placeholder")
    ? "named"
    : "unnamed";
}

/** The two tags whose rows the platform builds itself, so nothing authored may stand among them. */
const SELECT_TAGS = new Set(["select", "jx-select"]);

/**
 * A custom element anywhere inside a `<select>` — or inside a `jx-select`, which is one.
 *
 * **This rule is what replaced an absence.** `specs/ui.md` §5.1 used to argue that the kit shipping
 * no `jx-option` WAS the defence, because a custom element inside a `<select>` is a convincing
 * forgery: it survives insertion, it draws, and with `role="option"` the open accessibility tree
 * reads `combobox expanded → MenuListPopup → option "Alpha" selectable`. Measured in Chrome against
 * a real one, the control does nothing: `select.options.length` is 0, ArrowDown then Enter gives
 * `value ""` and `selectedIndex -1`, and no `change` event fires. A test asserting the TREE passes
 * while the control is inert, so an absence was the only defence that held.
 *
 * §5.3's `jx-option` is built now, as a `jx-listbox` row, so the absence is gone and this is what
 * stands in its place. It is deliberately broader than the element that provoked it: an
 * `<option>`'s content model is text, so a `jx-icon` inside one is the same forgery with a
 * different tag, and every custom element in that position fails the same way for the same reason.
 * A native `option`, `optgroup`, `hr` or `slot` is untouched, which is the whole legal vocabulary
 * of a `<select>`.
 */
function customElementInSelect(visit: Ancestry): A11yDefect | null {
  const { node, path, tags } = visit;
  const tag = tagOf(node);
  if (!tag.includes("-") || !tags.some((ancestor) => SELECT_TAGS.has(ancestor))) {
    return null;
  }
  return defect(
    "custom-element-in-select",
    path,
    `<${tag}> is a custom element inside a <select>.`,
    `A <select> builds its own rows: an element it does not know is not in select.options, so it cannot be picked, cannot be reached with the arrow keys, and fires no change event — while role="option" on it still makes the accessibility tree read as though it could. Every row of a <select> is a native <option>; a listbox whose rows are jx-option elements is a jx-listbox.`,
    "4.1.2",
  );
}

function imgAltMissing(visit: Ancestry): A11yDefect | null {
  const { node, path } = visit;
  if (tagOf(node) !== "img") {
    return null;
  }
  const role = roleOf(node);
  if (role === "bound" || role === "presentation" || role === "none") {
    return null;
  }
  if (has(node, "alt") || hasNameSource(node, "aria-label") || has(node, "aria-labelledby")) {
    return null;
  }
  return defect(
    "img-alt-missing",
    path,
    `${labelOf(node, "the image")} has no alt text.`,
    'An image with no alt is announced by its file name. Describe it in alt, or write alt="" for a decorative one.',
    "1.1.1",
  );
}

const ID_REFERENCE_ATTRS = [
  "aria-activedescendant",
  "aria-controls",
  "aria-describedby",
  "aria-details",
  "aria-errormessage",
  "aria-flowto",
  "aria-labelledby",
  "aria-owns",
];

function ariaTargetsMissing(visit: Ancestry, ids: Set<string>): A11yDefect[] {
  const { node, path } = visit;
  const defects: A11yDefect[] = [];
  for (const name of ID_REFERENCE_ATTRS) {
    const value = literal(node, name);
    if (value === null) {
      continue;
    }
    for (const token of value.split(/\s+/)) {
      if (token !== "" && !ids.has(token)) {
        defects.push(
          defect(
            "aria-target-missing",
            path,
            `${labelOf(node, "the element")} points ${name} at #${token}, which nothing in this document has as its id.`,
            "A reference to an id that is not in the document is silently dropped, so the relationship it declares does not exist. Name an element that is here, or give that element the id.",
            "1.3.1",
          ),
        );
      }
    }
  }
  return defects;
}

/**
 * Whether a container that may own this role claims it through `aria-owns`.
 *
 * ARIA states containment where the DOM tree cannot: an element a `tablist` names in `aria-owns` is
 * that tablist's child in the accessibility tree wherever it sits in the markup, and the attribute
 * exists for exactly the arrangements a subtree cannot express. Walking ancestors alone therefore
 * reported the one correct way to write those, at `error` severity, so `jx validate --strict`
 * failed on a document that is fine.
 *
 * A BOUND `aria-owns`, or a bound id on the node itself, answers true, which is this module's rule
 * about not accusing an author of a defect it cannot see. The map is keyed by the OWNER's role, so
 * this stays a silence rather than a hole: a `role="banner" aria-owns="t1"` over a tab owns nothing
 * a tab may belong to, and the tab is still reported.
 */
function ownedByContainer(id: string | null, role: string, owned: Map<string, IdTargets>): boolean {
  for (const container of OWNING_ROLES.get(role) ?? []) {
    const targets = owned.get(container);
    if (targets === undefined) {
      continue;
    }
    if (targets.bound) {
      return true;
    }
    if (id === BOUND && targets.ids.size > 0) {
      return true;
    }
    if (id !== null && id !== BOUND && targets.ids.has(id)) {
      return true;
    }
  }
  return false;
}

function roleOutsideContainer(visit: Ancestry, owned: Map<string, IdTargets>): A11yDefect | null {
  const { node, path, roles, tags } = visit;
  const role = roleOf(node);
  if (role === null || role === "bound" || path.length === 0 || underCustomElement(tags)) {
    return null;
  }
  if (roles.includes("bound") || ownedByContainer(idStateOf(node), role, owned)) {
    return null;
  }
  const what = labelOf(node, "the element");
  if (role === "tab" && !roles.includes("tablist")) {
    return defect(
      "tab-outside-tablist",
      path,
      `${what} is a tab outside any tablist.`,
      'A tab is announced with its position in a tablist, so one with no tablist ancestor has no place to be counted in. Put the tabs in a container with role="tablist".',
      "1.3.1",
    );
  }
  if (
    (role === "menuitem" || role === "menuitemcheckbox" || role === "menuitemradio") &&
    !roles.includes("menu") &&
    !roles.includes("menubar")
  ) {
    return defect(
      "menuitem-outside-menu",
      path,
      `${what} is a ${role} outside any menu.`,
      'A menu item is owned by a menu, and is announced as one of its items. Put it in a container with role="menu" or role="menubar".',
      "1.3.1",
    );
  }
  if (
    role === "option" &&
    !roles.includes("listbox") &&
    !tags.includes("select") &&
    !tags.includes("datalist")
  ) {
    return defect(
      "option-outside-listbox",
      path,
      `${what} is an option outside any listbox.`,
      'An option is owned by a listbox, and is announced as one of its choices. Put it in a container with role="listbox", or in a <select>.',
      "1.3.1",
    );
  }
  return null;
}

/** Every literal `aria-selected` in the subtree's tabs, or null when one is bound. */
function tabSelections(root: JxElement): boolean[] | null {
  const seen: boolean[] = [];
  for (const { node } of walkAncestry(root)) {
    if (roleOf(node) !== "tab") {
      continue;
    }
    const value = read(node, "aria-selected");
    if (value.kind === "bound") {
      return null;
    }
    seen.push(
      (value.kind === "other" && value.isTrue) || (value.kind === "text" && value.text === "true"),
    );
  }
  return seen;
}

function tablistNoneSelected(visit: Ancestry): A11yDefect | null {
  const { node, path } = visit;
  if (roleOf(node) !== "tablist") {
    return null;
  }
  const selections = tabSelections(node);
  if (selections === null || selections.length === 0 || selections.includes(true)) {
    return null;
  }
  return defect(
    "tablist-none-selected",
    path,
    `${labelOf(node, "the tablist")} has ${selections.length} tab(s) and none is selected.`,
    'A tablist always has a current tab, and aria-selected="true" is how it is announced. Mark the tab whose panel is showing.',
    "4.1.2",
    "warn",
  );
}

function dialogUnnamed(visit: Ancestry): A11yDefect | null {
  const { node, path } = visit;
  const role = roleOf(node);
  const isDialog = tagOf(node) === "dialog" || role === "dialog" || role === "alertdialog";
  if (!isDialog || role === "bound") {
    return null;
  }
  if (hasNameSource(node, "aria-label") || has(node, "aria-labelledby")) {
    return null;
  }
  return defect(
    "dialog-unnamed",
    path,
    `${labelOf(node, "the dialog")} has no accessible name.`,
    "A dialog is announced by its name when it opens, and its content does not name it. Give it aria-labelledby naming its heading, or an aria-label.",
    "4.1.2",
  );
}

const FOCUSABLE_TAGS = new Set(["button", "input", "select", "textarea"]);

function activedescendantNotFocusable(visit: Ancestry): A11yDefect | null {
  const { node, path } = visit;
  if (!has(node, "aria-activedescendant")) {
    return null;
  }
  const tag = tagOf(node);
  const focusable =
    FOCUSABLE_TAGS.has(tag) ||
    (tag === "a" && has(node, "href")) ||
    has(node, "tabIndex") ||
    has(node, "tabindex") ||
    has(node, "contenteditable");
  if (focusable) {
    return null;
  }
  return defect(
    "activedescendant-not-focusable",
    path,
    `${labelOf(node, "the element")} manages focus with aria-activedescendant but cannot itself take focus.`,
    "aria-activedescendant names the active child of a FOCUSED container; on one that cannot be focused, the keyboard never reaches it. Give the container a tabindex.",
    "2.1.1",
  );
}

// ─── The entry point ────────────────────────────────────────────────────────────

/**
 * Every accessibility defect in a document, in document order.
 *
 * @param doc - The document (or element definition, or fragment) to judge.
 */
export function findA11yDefects(doc: JxElement): A11yDefect[] {
  const visits = [...walkAncestry(doc)];
  const ids = new Set<string>();
  const labelledIds: IdTargets = { bound: false, ids: new Set<string>() };
  const owned = new Map<string, IdTargets>();
  let boundIds = false;
  for (const { node } of visits) {
    const role = roleOf(node);
    if (role !== null && CONTAINER_ROLES.has(role)) {
      const targets = owned.get(role) ?? { bound: false, ids: new Set<string>() };
      const literalOwns = literal(node, "aria-owns");
      if (literalOwns === null) {
        // An `aria-owns` the document decides at run time: what it owns is not readable here.
        targets.bound ||= has(node, "aria-owns");
      } else {
        for (const token of literalOwns.split(/\s+/)) {
          if (token !== "") {
            targets.ids.add(token);
          }
        }
      }
      owned.set(role, targets);
    }
    const id = idStateOf(node);
    if (id === BOUND) {
      boundIds = true;
    } else if (id !== null) {
      ids.add(id);
    }
    if (tagOf(node) === "label") {
      const target = literal(node, "for") ?? literal(node, "htmlFor");
      if (target === null) {
        // A `for` the document decides at run time: which control it names is not readable here.
        labelledIds.bound ||= has(node, "for") || has(node, "htmlFor");
      } else {
        labelledIds.ids.add(target);
      }
    }
  }
  const defects: A11yDefect[] = [];
  for (const visit of visits) {
    const found = [
      unnamedInteractive(visit, labelledIds),
      imgAltMissing(visit),
      roleOutsideContainer(visit, owned),
      customElementInSelect(visit),
      tablistNoneSelected(visit),
      dialogUnnamed(visit),
      activedescendantNotFocusable(visit),
    ];
    for (const one of found) {
      if (one) {
        defects.push(one);
      }
    }
    // An id the document decides at run time makes every reference undecidable, so the rule sleeps.
    if (!boundIds) {
      defects.push(...ariaTargetsMissing(visit, ids));
    }
  }
  return defects;
}
