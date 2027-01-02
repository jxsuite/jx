/// <reference lib="dom" />
/**
 * The Inspector's Style tab, as a Jx document over the kit.
 *
 * This is the adapter. `panels/style-panel.ts` keeps every decision — which compound coordinate the
 * tab is editing, what css-meta says a property is, where a value came from, what a commit writes
 * and into how many elements — and hands this module one projection whose every field is already a
 * string, a boolean or a list of them. The document draws it and decides nothing.
 *
 * **One seam, and it is announced rather than queried** (specs/studio-ui-guidelines.md §9.4). The
 * Target Line is its own document and cannot share a container with this one, so the tab draws an
 * empty `[part="target-host"]` and the runtime reports it through `onNodeCreated` as it is made.
 * There was a second: a colour row drew an empty `[part="control-host"]` a lit island filled,
 * because the kit's colour elements were `ui.md` §5.6 and §5.6 was Pending. It landed, the row is a
 * `jx-color-field` in the document beside every other control, and the sink that carried it is gone
 * with it.
 *
 * **The mount is only ever ASSIGNED to.** A repaint that rebuilt it would take the field a reader
 * is typing into out from under them, which is the whole reason the lit panel needed the deleted
 * `panels/panel-scheduler.ts`'s focus guard, which this one never needed.
 *
 * @docs studio/design/style-inspector
 */

import { isString } from "@jxsuite/schema/guards";
import { reactive } from "../reactivity";
import { mountSurface, registerSurface } from "../ui/surface";
import { keepOpen } from "./keep-open";
import stylePanelDoc from "./style-panel.jxn?document";
import type { JxElement } from "@jxsuite/schema/types";
import type { SurfaceHandle } from "../ui/surface";
import type { ColorTokenView } from "../ui/color-selector";
import type { AriaBoolean, Shown } from "../ui/surface-states";

registerSurface("style-panel", stylePanelDoc);

// ─── The projection ──────────────────────────────────────────────────────────

/** Which control a row draws. The flow picks it; the document switches on it. */
export type StyleWidgetKind =
  | "text"
  | "number"
  | "keywords"
  | "group"
  | "buttons"
  | "color"
  | "shorthand"
  | "kv"
  | "kvadd"
  | "nested"
  | "nestedadd";

/** What a row IS, independently of what it draws — the identity a screenshot region reads. */
export type StyleRowKind =
  | "field"
  | "shorthand"
  | "custom"
  | "custom-add"
  | "nested"
  | "nested-add";

/** How the provenance chip is drawn: not at all, as a control, or as a statement. */
export type StyleChipControl = "none" | "button" | "text";

/**
 * One keyword a `keywords` row lists under its field.
 *
 * `value` is what the row commits and `label` is how it reads — `Inline block` over `inline-block`
 * — and the two stay separate because the field holds the value: a combobox row's label is a
 * courtesy, never a second spelling the reader could end up with.
 */
export interface StyleOptionView {
  value: string;
  label: string;
  /** A muted note at the end of the row — a font token's own name beside its display name. */
  description?: string;
  /**
   * The `jx-option` drawing channels (ui.md §5.3), for a row that is its own preview: the font
   * family the words are set in, and the typographic axis the row's value would move. A weight row
   * carries `weight: "700"` and the element's own `face`, so its `700` reads as 700 in that face.
   */
  face?: string;
  weight?: string;
  slant?: string;
  variant?: string;
  transform?: string;
  decoration?: string;
}

/** One value of a button-group row. */
export interface StyleButtonView {
  /** The owning row's key — a nested `$map` shadows `$map.item`, so the row carries it here. */
  row: string;
  /** The CSS value this button commits, and the button's identity in the repeater. */
  value: string;
  /** The accessible name and tooltip. */
  title: string;
  /** A kit manifest name, css-meta's `$icons` entry verbatim, or `""` where the value has none. */
  icon: string;
  /** The abbreviation drawn when there is no glyph. Empty when there is one, and its span hidden. */
  text: string;
  /**
   * `"true"` / `"false"` — a row's buttons are RADIOS, one choice of several, and never toggles.
   *
   * The value is a fact about the document, so the button may draw it and must not decide it. With
   * the kit's `toggles` on, the button flipped its own `selected` in a click listener that ran
   * AFTER the row's: a real click flushes microtasks between listeners, so the projection had
   * already drawn the committed value when the flip inverted it, and Display read unset after
   * pressing Flex and set after pressing it again. `checked` draws the state without the button
   * ever writing it.
   */
  checked: AriaBoolean;
}

/**
 * One row of the tab, as the document reads it.
 *
 * Every field is present on every row whatever its `widget`, because a binding renders a value and
 * a `$switch` chooses on one: a row that omitted `buttons` would leave that case reading an absent
 * path. `key` is the identity — the repeater's key and the argument every action is given — and
 * `prop` is the name a reader, the region grammar and the inspector see. The two are different on
 * purpose: one coordinate's `color` and another's are two rows with one name.
 */
export interface StyleRowView {
  key: string;
  prop: string;
  label: string;
  kind: StyleRowKind;
  widget: StyleWidgetKind;
  /** A longhand under an expanded shorthand — indented, and it carries no Value Source chip. */
  child: boolean;
  /** A value whose `$show` condition no longer passes: it is set, and it cannot apply. */
  warning: boolean;
  /** Span both columns of a grid section. */
  span: boolean;
  /** Whether the row draws a label line at all — the add-a-property field does not. */
  hasLabel: boolean;
  chip: StyleChipControl;
  chipState: string;
  chipText: string;
  chipTitle: string;
  /** The Value Source chip (§6.6). Absent on a child, a custom pair and a nested rule. */
  hasSource: boolean;
  sourceState: string;
  sourceLabel: string;
  sourceHint: string;
  /** Whether the Value Source menu is open. */
  sourceOpen?: boolean;
  /** Whether the row's choices menu is open. */
  choicesOpen?: boolean;
  /** The control's value, always as a string. */
  value: string;
  /**
   * A colour row whose value is a token reference: the literal behind it, so the field's chip can
   * draw a colour this page cannot resolve. Empty on every other row and for a literal value.
   */
  resolved: string;
  placeholder: string;
  mono: boolean;
  min: string;
  max: string;
  step: string;
  /**
   * The keywords a `keywords` row suggests. The field is free text over them: an enum is the values
   * worth offering, not a whitelist, so the list never refuses what the reader typed.
   */
  options: StyleOptionView[];
  /** Whether the row offers a list beside its field — units, fonts, or a button overflow. */
  hasChoices: boolean;
  /** The chooser's own label: the current unit, a chevron, or the overflow glyph's name. */
  choicesLabel: string;
  choicesHint: string;
  buttons: StyleButtonView[];
  /** The palette a colour row offers inside its picker, and whether it has one to offer. */
  tokens: ColorTokenView[];
  hasTokens: boolean;
  overflowSelected: boolean;
  expanded: boolean;
  expandIcon: string;
  expandLabel: string;
  /** A custom pair's key cell, or a nested rule's selector. */
  name: string;
  removeLabel: string;
  openTitle: string;
}

/** One accordion section. */
export interface StyleSectionView {
  key: string;
  label: string;
  open: boolean;
  /** `grid` lays the rows in two columns — the Size section, and nothing else. */
  layout: string;
  /** The inert half of the heading tally: one mark per informative state present. */
  marks: { state: string }[];
  /** Whether {@link StyleSectionView.marks} has anything in it — an empty tally draws nothing. */
  hasMarks: boolean;
  /** "3 set here · 2 inherited" — the sentence the retired Active toggle used to answer by hiding. */
  tally: string;
  /** Whether anything in the section can be cleared, which is what makes the accent dot a control. */
  canClear: boolean;
  clearTitle: string;
  rows: StyleRowView[];
}

/** What the Style tab draws: the `empty` teaching state, or the `editor`. */
export type StylePanelMode = "empty" | "editor";

/** What the tab is showing right now. */
export interface StylePanelView {
  /** `empty` draws a teaching state; `editor` draws the Target Line, the filter and the sections. */
  view: StylePanelMode;
  emptyMessage: string;
  hasEmptyAction: boolean;
  emptyActionLabel: string;
  filter: string;
  sections: StyleSectionView[];
  /** What else styles the element Project Styles is editing (studio.md §7.4). */
  restyle: StyleRestyleView;
  /** In Design, whether an edit is to this element or to every one of its tag (§6.2). */
  appliesTo: StyleAppliesToView;
}

/**
 * The Design Style tab's "Applies to" pair: this element, which is what an edit here changes, or
 * every element of its tag on the site, which is Project Styles' to edit and is where the second
 * option takes the reader.
 */
export interface StyleAppliesToView {
  /** `shown` for one plain HTML element selected in Design; `hidden` otherwise. */
  state: Shown;
  /** The selected element's tag, `h1`: what the second option opens Project Styles on. */
  tag: string;
  /** `This <h1>`. */
  thisLabel: string;
  /** `All <h1>s`. */
  allLabel: string;
  /** What choosing the second does: it opens Project Styles on the tag. */
  allHint: string;
}

/** The pair when it has nothing to offer: every field present, as the document binds them all. */
export const NO_APPLIES_TO: StyleAppliesToView = {
  allHint: "",
  allLabel: "",
  state: "hidden",
  tag: "",
  thisLabel: "",
};

/** A component that restyles the element its own way, with a way to open it. */
export interface StyleRestyleComponent {
  path: string;
  tagName: string;
  /** `Open site-newsletter`: the button names what it opens. */
  openLabel: string;
}

/**
 * Beside a Project Styles element: the components whose own style restyles it, which an edit here
 * does not reach, and the way to a second kind of it, which is a component and not a variant.
 */
export interface StyleRestyleView {
  /** `shown` while Project Styles has an element chosen; `hidden` everywhere else. */
  state: Shown;
  /** `shown` when a component restyles the element, `hidden` when none does. */
  listState: Shown;
  listTitle: string;
  components: StyleRestyleComponent[];
  promptTitle: string;
  promptText: string;
}

/** The view when there is nothing to say: every field present, as the document binds them all. */
export const NO_RESTYLE: StyleRestyleView = {
  components: [],
  listState: "hidden",
  listTitle: "",
  promptText: "",
  promptTitle: "",
  state: "hidden",
};

/**
 * What the reader can do here. Every one of them names a row by its `key`, never by its `prop`: the
 * flow decides what a key commits into, and two rows may legitimately share a name.
 */
export interface StylePanelActions {
  /** The empty state's one button. */
  runEmptyAction: () => void;
  setFilter: (value: string) => void;
  setSection: (key: string, open: boolean) => void;
  clearSection: (key: string) => void;
  /** The reader is typing: commit after a pause, so the canvas follows without a write per key. */
  editText: (key: string, value: string) => void;
  /**
   * The reader left the field or pressed Enter: commit now, cancelling any pending write.
   * `badInput` is a number control holding text it cannot read, whose `value` then reads empty.
   */
  commitText: (key: string, value: string, badInput?: boolean) => void;
  /** The provenance chip, a custom pair's remove and a nested rule's remove are one verb. */
  chipClick: (key: string) => void;
  /** Open the Value Source picker under the chip that was pressed. */
  pickSource: (key: string, anchor: EventTarget | null, expanded?: (open: boolean) => void) => void;
  /** Open the row's list of offerable values under the button that was pressed. */
  pickChoice: (key: string, anchor: EventTarget | null, expanded?: (open: boolean) => void) => void;
  pressButton: (key: string, value: string) => void;
  toggleShorthand: (key: string) => void;
  renameCustom: (key: string, name: string) => void;
  /** Enter in the add-a-property field. Given the field too, because it is emptied on success. */
  addCustom: (key: string, field: EventTarget | null) => void;
  openNested: (key: string) => void;
  addNested: () => void;
  /** Open a component that restyles the element, by its definition's path. */
  openComponent: (path: string) => void;
  /** Start a new component: the second kind of an element is one. */
  newComponent: () => void;
  /** Style every element of a tag: Project Styles, on that tag. */
  styleAllOfTag: (tag: string) => void;
}

/** Where the one announced host belongs. */
export interface StyleHostSink {
  /** The Target Line's container, as it is created — and `null` when the document is taken down. */
  target: (host: HTMLElement | null) => void;
}

export interface StylePanelSurface {
  /** Bring the standing document up to date. */
  update: (view: StylePanelView) => void;
  /** Whether the document this mounted is still standing in the host it was given. */
  connected: () => boolean;
  /** Take the document down. Idempotent. */
  dispose: () => void;
}

/** The scope the document reads: the view plus the actions, flat. */
export interface StylePanelScope extends StylePanelView, StylePanelActions {}

/** A node definition's `part`, as written in the document. */
function partOf(def: JxElement | string): string {
  const part = isString(def) ? undefined : def.attributes?.["part"];
  return isString(part) ? part : "";
}

/** Write a whole view into the scope. Assignment only — the mount is never rebuilt for a repaint. */
function project(scope: StylePanelScope, view: StylePanelView): void {
  scope.view = view.view;
  scope.emptyMessage = view.emptyMessage;
  scope.hasEmptyAction = view.hasEmptyAction;
  scope.emptyActionLabel = view.emptyActionLabel;
  scope.filter = view.filter;
  scope.sections = view.sections.map((section) => {
    const previous = scope.sections.find((candidate) => candidate.key === section.key)?.rows ?? [];
    const rows = keepOpen(previous, section.rows, "choicesOpen");
    return { ...section, rows: keepOpen(previous, rows, "sourceOpen") };
  });
  scope.restyle = view.restyle;
  scope.appliesTo = view.appliesTo;
}

/**
 * Mount the tab into `host` — the Inspector's own body for the Style tab.
 *
 * The host is CLEARED first: a document owns the node it is given, and whatever the dock painted
 * there belongs to a state this tab is no longer in.
 *
 * @param {HTMLElement} host - The Inspector's Style tab body.
 * @param {StylePanelView} view - What the tab says to begin with.
 * @param {StylePanelActions} actions - What each control does. Read once, when the scope is made.
 * @param {StyleHostSink} hosts - Where the announced Target Line host is handed to.
 * @returns {StylePanelSurface}
 */
export function mountStylePanelSurface(
  host: HTMLElement,
  view: StylePanelView,
  actions: StylePanelActions,
  hosts: StyleHostSink,
): StylePanelSurface {
  const scope: StylePanelScope = reactive<StylePanelScope>({
    ...actions,
    emptyActionLabel: "",
    emptyMessage: "",
    filter: "",
    hasEmptyAction: false,
    appliesTo: NO_APPLIES_TO,
    restyle: NO_RESTYLE,
    sections: [],
    view: "empty",
  });
  project(scope, view);
  /* The two row menus say whether they are open on the row that opened them. */
  const mark = (key: string, patch: Partial<StyleRowView>): void => {
    for (const section of scope.sections) {
      const row = section.rows.find((candidate) => candidate.key === key);
      if (row) {
        Object.assign(row, patch);
      }
    }
  };
  scope.pickChoice = (key, anchor) => {
    actions.pickChoice(key, anchor, (open) => mark(key, { choicesOpen: open }));
  };
  scope.pickSource = (key, anchor) => {
    actions.pickSource(key, anchor, (open) => mark(key, { sourceOpen: open }));
  };

  host.replaceChildren();
  let mounted: SurfaceHandle | null = null;
  let disposed = false;
  void mountSurface("style-panel", scope, host, {
    onNodeCreated: (element, _path, def) => {
      if (element instanceof HTMLElement && partOf(def) === "target-host") {
        hosts.target(element);
      }
    },
  }).then((surface) => {
    if (disposed) {
      surface.dispose();
      return;
    }
    mounted = surface;
  });

  return {
    /* While the mount is in flight the tab owns the host only for as long as the host is still the
       empty one it was handed; once mounted, the question is whether the root is still in it — a
       dock that redrew took the tab's root away without telling anyone. */
    connected: () =>
      !disposed &&
      (mounted === null ? host.childNodes.length === 0 : mounted.root.parentNode === host),
    dispose() {
      disposed = true;
      hosts.target(null);
      mounted?.dispose();
      mounted = null;
    },
    update: (next) => project(scope, next),
  };
}
