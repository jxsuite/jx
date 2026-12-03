/**
 * The Head settings section's specimen: the web fonts a project loads and one entry of each kind
 * the section edits (studio.md §4.6).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { HeadRow, HeadScope } from "./settings-head";

/** One entry, with every field the document may read present and empty. */
function entry(state: Partial<HeadRow> & Pick<HeadRow, "id" | "kind" | "tag">): HeadRow {
  return { body: "", content: "", href: "", name: "", rel: "", src: "", ...state };
}

/** The section over the given fonts and entries. */
function section(fonts: HeadScope["fonts"], rows: HeadRow[]): HeadScope {
  const scope: HeadScope = reactive<HeadScope>({
    add: () => null,
    addFont: () => {
      scope.fontDraft = "";
    },
    commit: () => null,
    draftFont: (value) => {
      scope.fontDraft = value;
    },
    edit: () => null,
    fontDraft: "",
    fonts,
    fontsState: fonts.length === 0 ? "empty" : "listed",
    remove: () => null,
    removeFont: () => null,
    rows,
    tags: [
      { label: "+ Link", tag: "link" },
      { label: "+ Meta", tag: "meta" },
      { label: "+ Script", tag: "script" },
      { label: "+ Style", tag: "style" },
    ],
  });
  return scope;
}

export const specimen = defineSpecimen<HeadScope>({
  drive: (root) => {
    const fire = (el: Element | null, type: string, init?: KeyboardEventInit): void => {
      el?.dispatchEvent(
        type === "keydown"
          ? new KeyboardEvent(type, { bubbles: true, ...init })
          : new Event(type, { bubbles: true }),
      );
    };
    const font = root.querySelector('[part="font-input"]');
    fire(font, "input");
    fire(font, "keydown", { key: "Enter" });
    fire(root.querySelector('[part="add-font"]'), "click");
    fire(root.querySelector('[part="remove-font"]'), "click");
    for (const field of root.querySelectorAll('[part="field"], [part="field-wide"]')) {
      fire(field, "change");
    }
    fire(root.querySelector('[part="body-field"]'), "input");
    fire(root.querySelector('[part="remove-entry"]'), "click");
    fire(root.querySelector('[part="add-entry"]'), "click");
  },
  scope: () =>
    section(
      [
        { family: "Inter", id: "font-1" },
        { family: "Playfair Display", id: "font-2" },
      ],
      [
        entry({ href: "/favicon.svg", id: "head-1", kind: "link", rel: "icon", tag: "link" }),
        entry({ content: "Jx", id: "head-2", kind: "meta", name: "generator", tag: "meta" }),
        entry({ id: "head-3", kind: "script", src: "/analytics.js", tag: "script" }),
        entry({
          body: "window.dataLayer = [];",
          id: "head-4",
          kind: "script-inline",
          tag: "script",
        }),
        entry({ body: "body { margin: 0; }", id: "head-5", kind: "style", tag: "style" }),
      ],
    ),
  variants: { empty: () => section([], []) },
});
