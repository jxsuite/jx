/**
 * The contributed-section host's specimen: a list of entries beside the one being edited, the new
 * entry's name field, and the form layout with no list (studio.md §4.6). The two islands the
 * adapter fills stay empty.
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { ContributedScope } from "./settings-contributed";

/** The host over the given state. */
function host(state: Partial<ContributedScope>): ContributedScope {
  const scope: ContributedScope = reactive<ContributedScope>({
    actionsState: "none",
    cancelNew: () => {
      scope.newState = "closed";
    },
    cancelRename: (held) => {
      scope.entryName = held;
    },
    createNew: () => {
      scope.newState = "closed";
    },
    editNew: (value) => {
      scope.newName = value;
    },
    editorRegion: "Editing the hero entry",
    editorState: "editing",
    emptyText: "Choose an entry to edit it.",
    entries: [
      { key: "hero", region: "Entry hero", selected: true },
      { key: "footer", region: "Entry footer", selected: false },
    ],
    entryName: "hero",
    layout: "map",
    newFieldLabel: "New entry name",
    newLabel: "New entry",
    newName: "",
    newPlaceholder: "name",
    newState: "open",
    openNew: () => {
      scope.newState = "open";
    },
    removeEntry: () => {
      scope.editorState = "empty";
    },
    renameEntry: (value) => {
      scope.entryName = value;
    },
    select: (key) => {
      scope.entries = scope.entries.map((entry) => ({ ...entry, selected: entry.key === key }));
    },
    title: "Fonts",
    ...state,
  });
  return scope;
}

export const specimen = defineSpecimen<ContributedScope>({
  drive: (root) => {
    const fire = (el: Element | null, event: Event): void => {
      el?.dispatchEvent(event);
    };
    const key = (name: string): KeyboardEvent =>
      new KeyboardEvent("keydown", { bubbles: true, key: name });
    fire(root.querySelector('[part="entry"]'), new Event("click", { bubbles: true }));
    fire(root.querySelector('[part="new-open"]'), new Event("click", { bubbles: true }));
    const field = root.querySelector('[part="new-field"]');
    fire(field, new Event("input", { bubbles: true }));
    fire(field, key("Enter"));
    fire(field, key("Escape"));
    fire(root.querySelector('[part="new-create"]'), new Event("click", { bubbles: true }));
    const name = root.querySelector('[part="entry-name"]');
    fire(name, new Event("change", { bubbles: true }));
    fire(name, key("Enter"));
    fire(name, key("Escape"));
    fire(root.querySelector('[part="delete-entry"]'), new Event("click", { bubbles: true }));
  },
  scope: () => host({}),
  variants: {
    closed: () => host({ entries: [], entryName: "", editorState: "empty", newState: "closed" }),
    form: () => host({ actionsState: "slot", entries: [], layout: "form" }),
  },
});
