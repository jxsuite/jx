/**
 * The Environment section's specimen: a project built for Cloudflare reading three variables, one
 * secret the deployment is missing, and the form that writes them (extensions.md §13.2).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { EnvironmentRowView, EnvironmentScope } from "./settings-environment";

const ROWS: EnvironmentRowView[] = [
  { local: "Set", name: "BETTER_AUTH_SECRET", neededBy: "Auth", remote: "Missing" },
  { local: "In project", name: "MAIL_FROM", neededBy: "This project", remote: "Written as a var" },
  { local: "Missing", name: "SITE_REGION", neededBy: "This project, Mail", remote: "Missing" },
];

/** The section over `rows`, with `typed` already in the value field. */
function section(rows: EnvironmentRowView[], status: string, error: string, typed: string) {
  const scope: EnvironmentScope = reactive<EnvironmentScope>({
    cannotPush: typed === "",
    cannotSaveLocal: typed === "",
    cannotSaveProject: true,
    pushHint: typed === "" ? "Type a value first" : "",
    saveLocalHint: typed === "" ? "Type a value first" : "",
    saveProjectHint: "A secret is never saved in the project file",
    draftShown: typed,
    error,
    hasError: error !== "",
    options: rows.map((row) => ({ label: row.name, value: row.name })),
    pushRemote: () => null,
    refresh: () => null,
    rows,
    saveLocal: () => null,
    saveProject: () => null,
    select: (name) => {
      scope.selected = name;
    },
    selected: rows[0]?.name ?? "",
    setDraft: (value) => {
      scope.draftShown = value;
    },
    status,
    valueType: "password",
  });
  return scope;
}

export const specimen = defineSpecimen<EnvironmentScope>({
  drive: (root) => {
    const fire = (el: Element | null, type: string): void => {
      el?.dispatchEvent(new Event(type, { bubbles: true }));
    };
    fire(root.querySelector('[part="variable"]'), "change");
    fire(root.querySelector('[part="value"]'), "input");
    for (const part of ["save-local", "push-remote", "save-project", "refresh"]) {
      fire(root.querySelector(`[part="${part}"]`), "click");
    }
  },
  scope: () =>
    section(ROWS, "Cloudflare is missing a secret: BETTER_AUTH_SECRET.", "", "typed-value"),
  variants: {
    empty: () => section([], "The project's server code reads no environment variables.", "", ""),
    failed: () => section(ROWS, "", "Could not read the environment: no project file", ""),
  },
});
