/**
 * The Contexts settings section's specimen: the base width and the three groups of `$media`
 * entries, one of them with a refused row, and the whole-file messages (studio.md §4.6).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type {
  ContextControl,
  ContextGroupView,
  ContextRowView,
  ContextsScope,
} from "./settings-contexts";

/** One row; `control` is what its value cell holds. */
function row(key: string, control: ContextControl, value: string, error: string): ContextRowView {
  return {
    control,
    error,
    invalid: error !== "",
    key,
    name: key.slice(2),
    nameLabel: `Name of ${key}`,
    query: control === "query" ? value : "",
    removeLabel: `Remove ${key}`,
    scheme: control === "scheme" ? value : "",
    valueLabel: control === "query" ? `Query of ${key}` : `Scheme of ${key}`,
  };
}

/** One group; an empty `rows` draws the sentence in its place. */
function group(
  kind: string,
  label: string,
  desc: string,
  empty: string,
  rows: ContextRowView[],
): ContextGroupView {
  return {
    addLabel: `Add ${label.toLowerCase()}`,
    desc,
    empty,
    hasRows: rows.length > 0,
    kind,
    label,
    rows,
  };
}

/** The section over the given groups and messages. */
function section(
  groups: ContextGroupView[],
  base: string,
  baseError: string,
  sectionError: string,
  notice: string,
): ContextsScope {
  const scope: ContextsScope = reactive<ContextsScope>({
    add: (kind) => {
      const held = scope.groups.find((candidate) => candidate.kind === kind);
      if (held) {
        held.hasRows = true;
      }
    },
    base,
    baseError,
    baseInvalid: baseError !== "",
    groups,
    hasNotice: notice !== "",
    hasSectionError: sectionError !== "",
    notice,
    queryPlaceholder: "(min-width: 600px)",
    remove: (key) => {
      for (const held of scope.groups) {
        held.rows = held.rows.filter((candidate) => candidate.key !== key);
        held.hasRows = held.rows.length > 0;
      }
    },
    rename: () => null,
    sectionError,
    setBase: (value) => {
      scope.base = value;
    },
    setQuery: () => null,
    setScheme: () => null,
  });
  return scope;
}

const GROUPS = (): ContextGroupView[] => [
  group("size", "Sizes", "Breakpoints the canvas can be drawn at.", "No sizes yet.", [
    row("--sm", "query", "(min-width: 640px)", ""),
    row("--lg", "query", "(min-width: 1024px", "A media query needs a closing parenthesis."),
  ]),
  group("scheme", "Colour schemes", "Light and dark.", "No colour schemes yet.", [
    row("--dark", "scheme", "dark", ""),
  ]),
  group("feature", "Features", "Feature queries.", "No feature queries yet.", []),
];

export const specimen = defineSpecimen<ContextsScope>({
  drive: (root) => {
    const fire = (el: Element | null | undefined, type: string): void => {
      el?.dispatchEvent(new Event(type, { bubbles: true }));
    };
    fire(root.querySelector('[data-context="base"]'), "change");
    const sm = root.querySelector('[data-context="--sm"]');
    fire(sm?.querySelector('[part="name"]'), "change");
    fire(sm?.querySelector('[part="value"]'), "change");
    fire(root.querySelector('[data-context="--dark"] [part="value"]'), "change");
    for (const add of root.querySelectorAll('[part="add"]')) {
      fire(add, "click");
    }
    fire(root.querySelector('[data-remove="--lg"]'), "click");
  },
  scope: () =>
    section(
      GROUPS(),
      "1280px",
      "",
      "project.json could not be written: the file is read-only",
      "project.json already names a context this section cannot read.",
    ),
  variants: {
    empty: () =>
      section(
        GROUPS().map((held) => group(held.kind, held.label, held.desc, held.empty, [])),
        "",
        "A width needs a unit, such as 1280px.",
        "",
        "",
      ),
  },
});
