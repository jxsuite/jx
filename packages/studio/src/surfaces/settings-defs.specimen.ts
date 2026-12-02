/**
 * The Definitions settings section's specimen: the shapes a project names, one open with a plain
 * field, a reference and a nested object, and the add-field form (studio.md §4.6).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { DefsScope } from "./settings-defs";

const TYPES = [
  { label: "Text", value: "string" },
  { label: "Number", value: "number" },
  { label: "Yes / no", value: "boolean" },
  { label: "Reference", value: "reference" },
  { label: "Object", value: "object" },
];

/** The section over the given state. */
function section(state: Partial<DefsScope>): DefsScope {
  const scope: DefsScope = reactive<DefsScope>({
    addFormat: "",
    addHasFormat: false,
    addName: "",
    addNested: () => null,
    addRequired: false,
    addState: "open",
    addType: "string",
    cancelAdd: () => {
      scope.addState = "closed";
    },
    cancelNew: () => {
      scope.newState = "closed";
    },
    confirmAdd: () => {
      scope.addState = "closed";
    },
    createNew: () => {
      scope.newState = "closed";
    },
    defs: [
      { name: "Author", selected: true },
      { name: "Address", selected: false },
    ],
    editAddFormat: (value) => {
      scope.addFormat = value;
    },
    editAddName: (value) => {
      scope.addName = value;
    },
    editAddRequired: (required) => {
      scope.addRequired = required;
    },
    editAddType: (value) => {
      scope.addType = value;
    },
    editDraftName: () => null,
    editDraftType: () => null,
    editNew: (value) => {
      scope.newName = value;
    },
    editorState: "editing",
    fields: [
      {
        children: [],
        draftName: "",
        draftType: "string",
        extra: "none",
        format: "email",
        hasFormat: true,
        key: "email",
        label: "Email",
        name: "email",
        refTarget: "",
        required: true,
        type: "string",
      },
      {
        children: [],
        draftName: "",
        draftType: "string",
        extra: "reference",
        format: "",
        hasFormat: false,
        key: "home",
        label: "Home",
        name: "home",
        refTarget: "Address",
        required: false,
        type: "reference",
      },
      {
        children: [
          {
            format: "",
            hasFormat: false,
            key: "city",
            name: "city",
            parent: "mailing",
            required: false,
            type: "string",
          },
          {
            format: "uri",
            hasFormat: true,
            key: "map",
            name: "map",
            parent: "mailing",
            required: true,
            type: "string",
          },
        ],
        draftName: "zip",
        draftType: "string",
        extra: "nested",
        format: "",
        hasFormat: false,
        key: "mailing",
        label: "Mailing",
        name: "mailing",
        refTarget: "",
        required: false,
        type: "object",
      },
    ],
    formatOptions: [
      { label: "Email", value: "email" },
      { label: "URL", value: "uri" },
    ],
    newName: "",
    newState: "open",
    openAdd: () => {
      scope.addState = "open";
    },
    openNew: () => {
      scope.newState = "open";
    },
    removeField: () => null,
    removeNested: () => null,
    removeSelected: () => {
      scope.editorState = "empty";
    },
    renameField: () => null,
    renameNested: () => null,
    select: (name) => {
      scope.defs = scope.defs.map((entry) => ({ ...entry, selected: entry.name === name }));
      scope.selected = name;
    },
    selected: "Author",
    setFormat: () => null,
    setNestedFormat: () => null,
    setNestedRequired: () => null,
    setNestedType: () => null,
    setRequired: () => null,
    setTarget: () => null,
    setType: () => null,
    targets: [
      { label: "Address", value: "Address" },
      { label: "Author", value: "Author" },
    ],
    typeOptions: TYPES,
    ...state,
  });
  return scope;
}

export const specimen = defineSpecimen<DefsScope>({
  drive: (root) => {
    const fire = (el: Element | null | undefined, event: Event): void => {
      el?.dispatchEvent(event);
    };
    const click = (part: string): void => {
      fire(root.querySelector(`[part="${part}"]`), new Event("click", { bubbles: true }));
    };
    const change = (parent: Element | null, part: string): void => {
      fire(parent?.querySelector(`[part="${part}"]`), new Event("change", { bubbles: true }));
    };
    const key = (name: string): KeyboardEvent =>
      new KeyboardEvent("keydown", { bubbles: true, key: name });

    click("shape");
    click("new-open");
    const newField = root.querySelector('[part="new-field"]');
    fire(newField, new Event("input", { bubbles: true }));
    fire(newField, key("Enter"));
    fire(newField, key("Escape"));
    click("new-create");

    const cards = root.querySelectorAll('[part="card"]');
    const plain = cards[0] ?? null;
    for (const part of ["field-name", "field-type", "field-format", "field-required"]) {
      change(plain, part);
    }
    fire(plain?.querySelector('[part="field-delete"]'), new Event("click", { bubbles: true }));
    change(cards[1] ?? null, "ref-target-select");
    for (const nested of root.querySelectorAll('[part="nested-card"]')) {
      for (const part of ["field-name", "field-type", "field-format", "field-required"]) {
        change(nested, part);
      }
      fire(nested.querySelector('[part="field-delete"]'), new Event("click", { bubbles: true }));
    }
    const draft = root.querySelector('[part="nested-add-name"]');
    fire(draft, new Event("input", { bubbles: true }));
    fire(draft, key("Enter"));
    change(root, "nested-add-type");
    click("nested-add-button");

    click("add-open");
    const addName = root.querySelector('[part="add-name"]');
    fire(addName, new Event("input", { bubbles: true }));
    change(root, "add-type");
    change(root, "add-format");
    change(root, "add-required");
    fire(addName, key("Enter"));
    fire(addName, key("Escape"));
    click("add-confirm");
    click("add-cancel");
    click("delete-shape");
  },
  scope: () => section({ addHasFormat: true }),
  variants: {
    closed: () => section({ addState: "closed" }),
    empty: () =>
      section({
        addState: "closed",
        defs: [],
        editorState: "empty",
        fields: [],
        newState: "closed",
      }),
  },
});
