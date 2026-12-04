/**
 * The Packages settings section's specimen: the project's dependencies with the ones that can be
 * upgraded, the lookup still running, and the empty project (studio.md §4.6).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { PackagesScope } from "./settings-packages";

/** The section; `rows` is what the project lists, `loading` the lookup in flight. */
function section(rows: PackagesScope["rows"], loading: boolean): PackagesScope {
  const scope: PackagesScope = reactive<PackagesScope>({
    add: () => {
      scope.addName = "";
    },
    addName: "",
    busy: false,
    edit: (value) => {
      scope.addName = value;
    },
    hasUpdates: rows.some((row) => row.canUpdate),
    listState: loading ? "loading" : rows.length === 0 ? "empty" : "listed",
    loading,
    reinstall: () => null,
    remove: () => null,
    rows,
    update: () => null,
    updateAll: () => null,
  });
  return scope;
}

export const specimen = defineSpecimen<PackagesScope>({
  drive: (root) => {
    const fire = (el: Element | null, event: Event): void => {
      el?.dispatchEvent(event);
    };
    const click = (part: string): void => {
      fire(root.querySelector(`[part="${part}"]`), new Event("click", { bubbles: true }));
    };
    const field = root.querySelector('[part="add-field"]');
    fire(field, new Event("input", { bubbles: true }));
    fire(field, new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    for (const part of ["add-button", "update-all", "reinstall", "update", "remove"]) {
      click(part);
    }
  },
  scope: () =>
    section(
      [
        {
          canUpdate: true,
          dev: false,
          latest: "1.4.0",
          name: "@jxsuite/core",
          upgrade: "1.4.0",
          version: "1.2.0",
        },
        {
          canUpdate: false,
          dev: true,
          latest: "5.9.0",
          name: "typescript",
          upgrade: "",
          version: "5.9.0",
        },
      ],
      false,
    ),
  variants: { empty: () => section([], false), loading: () => section([], true) },
});
