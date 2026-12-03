/**
 * The Extensions settings section's specimen: the project's own and the shipped packages, one
 * switched off, one broken, one blocked, and the write that was refused (studio.md §4.6).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { ExtensionGroupView, ExtensionRowView, ExtensionsScope } from "./settings-extensions";

/** One row, with the plain case filled in. */
function row(state: Partial<ExtensionRowView>): ExtensionRowView {
  return {
    blocked: false,
    blockedReason: "",
    broken: false,
    canRemove: true,
    description: "Adds the charts block.",
    enabled: true,
    hasDescription: true,
    hasSections: true,
    name: "charts",
    note: "",
    noteTone: "none",
    removeDisabled: false,
    removeHint: "Remove this extension from the project",
    removeLabel: "Remove charts",
    sections: [{ key: "Charts" }],
    specifier: "@acme/jx-charts",
    title: "Charts",
    ...state,
  };
}

/** The section over the given groups and refusal. */
function section(groups: ExtensionGroupView[], error: string): ExtensionsScope {
  const scope: ExtensionsScope = reactive<ExtensionsScope>({
    error,
    groups,
    hasError: error !== "",
    listState: groups.length === 0 ? "empty" : "groups",
    remove: () => null,
    toggle: () => null,
  });
  return scope;
}

export const specimen = defineSpecimen<ExtensionsScope>({
  drive: (root) => {
    root.querySelector('[part="toggle"]')?.dispatchEvent(new Event("change", { bubbles: true }));
    root.querySelector('[part="remove"]')?.dispatchEvent(new Event("click", { bubbles: true }));
  },
  scope: () =>
    section(
      [
        {
          blurb: "Packages this project names in its own project.json.",
          label: "Project",
          origin: "project",
          rows: [
            row({}),
            row({
              description: "",
              enabled: false,
              hasDescription: false,
              hasSections: false,
              name: "maps",
              note: "Switched off for this project.",
              noteTone: "note",
              sections: [],
              specifier: "@acme/jx-maps",
              title: "Maps",
            }),
            row({
              broken: true,
              name: "broken",
              note: "The package could not be loaded.",
              noteTone: "warn",
              specifier: "@acme/jx-broken",
              title: "Broken",
            }),
          ],
        },
        {
          blurb: "Packages Studio ships with.",
          label: "Built in",
          origin: "builtin",
          rows: [
            row({
              blocked: true,
              blockedReason: "Required by the project's pages.",
              canRemove: false,
              name: "core",
              removeDisabled: true,
              specifier: "@jxsuite/core",
              title: "Core",
            }),
          ],
        },
      ],
      "",
    ),
  variants: {
    empty: () => section([], "project.json could not be written: the file is read-only"),
  },
});
