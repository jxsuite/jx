/**
 * The Packages settings section's specimen: the project's dependencies with the ones that can be
 * upgraded, the lookup still running, and the empty project (studio.md §4.6).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { PackagesScope } from "./settings-packages";

/** A button with nothing running. */
const idle = (hint = "") => ({ disabled: false, hint, loading: false });

/** One row as the adapter draws it at rest. */
function at(row: Omit<PackagesScope["rows"][number], "removeButton" | "updateButton">) {
  return {
    ...row,
    removeButton: idle(`Remove ${row.name}`),
    updateButton: idle(`Update ${row.name} to ${row.upgrade}`),
  };
}

/** The section; `rows` is what the project lists, `loading` the lookup in flight. */
function section(rows: PackagesScope["rows"], loading: boolean): PackagesScope {
  const scope: PackagesScope = reactive<PackagesScope>({
    add: () => {
      scope.addName = "";
    },
    addButton: idle(),
    addName: "",
    busy: false,
    busyReason: "",
    edit: (value) => {
      scope.addName = value;
    },
    hasUpdates: rows.some((row) => row.canUpdate),
    listState: loading ? "loading" : rows.length > 0 ? "listed" : "empty",
    loading,
    reinstall: () => null,
    reinstallButton: idle(),
    remove: () => null,
    rows,
    update: () => null,
    updateAll: () => null,
    updateAllButton: idle(),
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
        at({
          canUpdate: true,
          dev: false,
          latest: "1.4.0",
          name: "@jxsuite/core",
          upgrade: "1.4.0",
          version: "1.2.0",
        }),
        at({
          canUpdate: false,
          dev: true,
          latest: "5.9.0",
          name: "typescript",
          upgrade: "",
          version: "5.9.0",
        }),
      ],
      false,
    ),
  variants: { empty: () => section([], false), loading: () => section([], true) },
});
