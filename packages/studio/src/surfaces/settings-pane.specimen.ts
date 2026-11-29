/**
 * The Project settings pane's specimen: the groups of sections with one chosen, the sections that
 * moved, and the pane when a section failed or none is open (studio.md §4.6). The host the chosen
 * section is drawn into stays empty.
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { SettingsPaneScope } from "./settings-pane";

/** The pane over the given state. */
function pane(state: Partial<SettingsPaneScope>): SettingsPaneScope {
  const scope: SettingsPaneScope = reactive<SettingsPaneScope>({
    active: "overview",
    activeTabId: "settings-tab-overview",
    back: () => null,
    backLabel: "Back to the page",
    empty: "Choose a section to see its settings.",
    failure: "",
    failureState: "ok",
    groups: [
      {
        id: "project",
        label: "Project",
        note: "What the project is.",
        sections: [
          { key: "overview", label: "Overview", tabId: "settings-tab-overview" },
          { key: "locales", label: "Locales", tabId: "settings-tab-locales" },
        ],
        tabsLabel: "Project sections",
        titleId: "settings-group-project",
      },
      {
        id: "build",
        label: "Build",
        note: "How it is built and shipped.",
        sections: [
          { key: "deploy", label: "Deploy", tabId: "settings-tab-deploy" },
          { key: "packages", label: "Packages", tabId: "settings-tab-packages" },
        ],
        tabsLabel: "Build sections",
        titleId: "settings-group-build",
      },
    ],
    hasSection: true,
    heading: "Project settings",
    intro: "Settings for this project, kept in project.json.",
    moved: [
      {
        linkLabel: "Open Site",
        place: "the Site panel",
        what: "Pages and routes",
        workspace: "site",
      },
    ],
    openMoved: () => null,
    region: "Project settings",
    selectSection: (key) => {
      scope.active = key;
      scope.activeTabId = `settings-tab-${key}`;
    },
    ...state,
  });
  return scope;
}

export const specimen = defineSpecimen<SettingsPaneScope>({
  drive: (root) => {
    root.querySelector('[part="back"]')?.dispatchEvent(new Event("click", { bubbles: true }));
    root
      .querySelector('[part="group-tabs"]')
      ?.dispatchEvent(new Event("change", { bubbles: true }));
    root.querySelector('[part="moved-link"]')?.dispatchEvent(new Event("click", { bubbles: true }));
  },
  scope: () => pane({}),
  variants: {
    failed: () =>
      pane({
        failure: "Locales could not be drawn: the section threw while it was opening.",
        failureState: "failed",
      }),
    none: () => pane({ active: "", activeTabId: "", hasSection: false, moved: [] }),
  },
});
