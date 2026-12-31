/**
 * The Locales settings section's specimen: the locales a project is written in with the default and
 * the routing, the locale that was refused, the empty project, and a project publishing each locale
 * at its own origin with one still missing (studio.md §4.6).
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
  problems = "",
  routing = "prefix",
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
    hasProblems: problems !== "",
    invalid: refusal !== "",
    listState: locales.length > 0 ? "listed" : "empty",
    localeOptions: locales.map((locale) => ({ label: locale.label, value: locale.tag })),
    locales,
    noLocales: locales.length === 0,
    originRouting: routing === "origin",
    pending,
    pickerHelp: locales.length === 0 ? "Add a language first" : "",
    problems,
    refusal,
    remove: () => null,
    setOrigin: (tag, value) => {
      scope.locales = scope.locales.map((row) =>
        row.tag === tag ? { ...row, origin: value } : row,
      );
    },
    routing,
    routings: [
      { label: "Locale prefix (/fr/about)", value: "prefix" },
      { label: "Default has no prefix (/about, /fr/about)", value: "default-unprefixed" },
      { label: "Each locale at its own origin", value: "origin" },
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
    fire(root.querySelector('[part="origin"]'), new Event("change", { bubbles: true }));
  },
  scope: () =>
    section(
      [
        { label: "English", origin: "", tag: "en" },
        { label: "French", origin: "", tag: "fr" },
      ],
      "de",
      "",
      "",
    ),
  variants: {
    failed: () =>
      section(
        [{ label: "English", origin: "", tag: "en" }],
        "english",
        "english is not a language tag.",
        "project.json could not be written: the file is read-only",
      ),
    none: () => section([], "", "", ""),
    origins: () =>
      section(
        [
          { label: "English", origin: "https://example.com", tag: "en" },
          { label: "Arabic", origin: "", tag: "ar" },
        ],
        "",
        "",
        "",
        'i18n.origins.ar: the locale "ar" has no origin to be published on.',
        "origin",
      ),
  },
});
