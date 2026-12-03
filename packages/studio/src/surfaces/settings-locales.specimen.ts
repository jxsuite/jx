/**
 * The Locales settings section's specimen: the locales a project is written in with the default and
 * the routing, the locale that was refused, and the empty project (studio.md §4.6).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { LocalesScope } from "./settings-locales";

/** The section over the given locales and messages. */
function section(
  locales: LocalesScope["locales"],
  pending: string,
  refusal: string,
  error: string,
): LocalesScope {
  const scope: LocalesScope = reactive<LocalesScope>({
    add: () => {
      scope.pending = "";
    },
    chooseDefault: (value) => {
      scope.defaultLocale = value;
    },
    chooseRouting: (value) => {
      scope.routing = value;
    },
    defaultLocale: locales[0]?.tag ?? "",
    edit: (value) => {
      scope.pending = value;
    },
    error,
    hasError: error !== "",
    invalid: refusal !== "",
    listState: locales.length === 0 ? "empty" : "listed",
    localeOptions: locales.map((locale) => ({ label: locale.label, value: locale.tag })),
    locales,
    noLocales: locales.length === 0,
    pending,
    refusal,
    remove: () => null,
    routing: "prefix",
    routings: [
      { label: "Locale prefix (/fr/about)", value: "prefix" },
      { label: "Default has no prefix (/about, /fr/about)", value: "default-unprefixed" },
    ],
  });
  return scope;
}

export const specimen = defineSpecimen<LocalesScope>({
  drive: (root) => {
    const fire = (el: Element | null, event: Event): void => {
      el?.dispatchEvent(event);
    };
    const field = root.querySelector('[part="add-field"]');
    fire(field, new Event("input", { bubbles: true }));
    fire(field, new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    fire(root.querySelector('[part="add-button"]'), new Event("click", { bubbles: true }));
    fire(root.querySelector('[part="remove"]'), new Event("click", { bubbles: true }));
    fire(root.querySelector('[part="default"]'), new Event("change", { bubbles: true }));
    fire(root.querySelector('[part="routing"]'), new Event("change", { bubbles: true }));
  },
  scope: () =>
    section(
      [
        { label: "English", tag: "en" },
        { label: "French", tag: "fr" },
      ],
      "de",
      "",
      "",
    ),
  variants: {
    failed: () =>
      section(
        [{ label: "English", tag: "en" }],
        "english",
        "english is not a language tag.",
        "project.json could not be written: the file is read-only",
      ),
    none: () => section([], "", "", ""),
  },
});
