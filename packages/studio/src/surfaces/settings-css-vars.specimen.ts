/**
 * The CSS variables settings section's specimen: the colours as swatches with the chosen one's
 * detail, a list of rows with an override and a font preview, and a group that has no contexts to
 * vary by (studio.md §4.6).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type {
  CssVarsScope,
  GroupView,
  OverrideRowView,
  TokenDetailView,
  TokenRowView,
} from "./settings-css-vars";
import type { Shown } from "../ui/surface-states";

const PICKER = [
  { label: "Dark", value: "--dark" },
  { label: "Large", value: "--lg" },
];

/** One override of a token under a context. */
function override(owner: string, ctx: string, value: string): OverrideRowView {
  return {
    ctx,
    fieldLabel: `${owner} under ${ctx}`,
    id: `${owner}${ctx}`,
    kind: "colour",
    label: ctx,
    swatchBg: value,
    swatchInput: value,
    swatchLabel: `${owner} under ${ctx} swatch`,
    swatchState: "swatch",
    token: owner,
    value,
  };
}

/** One token, a plain row until `state` says otherwise. */
function token(name: string, value: string, state: Partial<TokenRowView>): TokenRowView {
  return {
    addLabel: "Add an override",
    addOptions: PICKER,
    addPick: "",
    addState: "hidden",
    chipLabel: "",
    chipState: "none",
    chipSwatch: "",
    chipTitle: "",
    current: false,
    currentFlag: "false",
    label: name,
    name,
    overrideState: "hidden",
    overrides: [],
    previewFont: "",
    previewState: "none",
    removeLabel: `Remove ${name}`,
    swatchBg: "",
    swatchInput: "",
    swatchLabel: `${name} swatch`,
    swatchState: "none",
    tileBg: "",
    tileValue: value,
    value,
    ...state,
  };
}

/** One group, empty of tokens and notices until `state` says otherwise. */
function group(id: string, title: string, state: Partial<GroupView>): GroupView {
  return {
    addLabel: `Add ${title.toLowerCase()}`,
    addError: "",
    addInvalid: false,
    addName: "",
    addValue: "",
    id,
    layout: "rows",
    nameHint: "--name",
    nameLabel: "Name",
    noticeState: "hidden",
    schemeState: "hidden",
    title,
    tokens: [],
    valueHint: "value",
    valueLabel: "Value",
    ...state,
  };
}

const DETAIL: TokenDetailView = {
  addLabel: "Add an override",
  addOptions: PICKER,
  addPick: "",
  addState: "shown",
  contrast: "Contrast 7.1 against the page: passes AA.",
  contrastIcon: "check",
  contrastState: "pass",
  fieldLabel: "--accent",
  name: "--accent",
  overrideState: "shown",
  overrides: [override("--accent", "--dark", "#7aa2ff")],
  removeLabel: "Remove --accent",
  resolved: "#2257d6",
  saved: "Saved in project.json",
  schemeLabel: "Light",
  usedBy: "Used by 4 styles",
  value: "#2257d6",
};

/** The section over the given groups. */
function section(
  groups: GroupView[],
  detail: TokenDetailView,
  detailState: Shown,
  error: string,
): CssVarsScope {
  const scope: CssVarsScope = reactive<CssVarsScope>({
    addOverride: () => null,
    addToken: () => null,
    detail,
    detailState,
    error,
    groups,
    hasError: error !== "",
    manageContexts: () => null,
    removeToken: () => null,
    schemes: [
      { checked: "true", label: "Light", value: "light" },
      { checked: "false", label: "Dark", value: "dark" },
    ],
    select: () => null,
    setAddName: () => null,
    setAddValue: () => null,
    setOverride: () => null,
    setScheme: () => null,
    setShownValue: () => null,
    setToken: () => null,
  });
  return scope;
}

const GROUPS = (): GroupView[] => [
  group("colour", "Colours", {
    layout: "tiles",
    schemeState: "shown",
    tokens: [
      token("--accent", "#2257d6", {
        current: true,
        currentFlag: "true",
        tileBg: "#2257d6",
      }),
      token("--surface", "#ffffff", { tileBg: "#ffffff" }),
    ],
  }),
  group("font", "Fonts", {
    tokens: [
      token("--font-body", "Inter, sans-serif", {
        addState: "shown",
        chipLabel: "System",
        chipState: "plain",
        chipTitle: "Falls back to the system font",
        overrideState: "shown",
        overrides: [override("--font-body", "--lg", "Georgia, serif")],
        previewFont: "Inter, sans-serif",
        previewState: "font",
      }),
      token("--font-code", "ui-monospace", {
        chipLabel: "Colour",
        chipState: "swatch",
        chipSwatch: "#2257d6",
        swatchBg: "#2257d6",
        swatchInput: "#2257d6",
        swatchState: "swatch",
      }),
    ],
  }),
  group("space", "Spacing", {
    noticeState: "shown",
    tokens: [token("--space-3", "12px", {})],
  }),
];

export const specimen = defineSpecimen<CssVarsScope>({
  drive: (root) => {
    const fire = (el: Element | null, type: string): void => {
      el?.dispatchEvent(new Event(type, { bubbles: true }));
    };
    const each = (selector: string, type: string): void => {
      for (const el of root.querySelectorAll(selector)) {
        fire(el, type);
      }
    };
    each('[part="scheme"]', "click");
    each('[part="tile"]', "click");
    each('[part="swatch-input"]', "input");
    each('[part="value"], [part="override-value"]', "change");
    each('[part="detail-color"]', "change");
    each('[part="add-picker"]', "change");
    each('[part="add-name"]', "input");
    each('[part="add-value"]', "input");
    each('[part="add-button"], [part="manage"]', "click");
    each('[part="remove"], [part="detail-remove"]', "click");
  },
  scope: () => section(GROUPS(), DETAIL, "shown", ""),
  variants: {
    failed: () =>
      section(
        GROUPS(),
        {
          ...DETAIL,
          contrast: "Contrast 1.4 against the page: fails AA.",
          contrastIcon: "x",
          contrastState: "fail",
        },
        "shown",
        "project.json could not be written: the file is read-only",
      ),
    none: () =>
      section(
        GROUPS().map((held) =>
          group(held.id, held.title, { layout: held.layout, schemeState: held.schemeState }),
        ),
        DETAIL,
        "hidden",
        "",
      ),
  },
});
