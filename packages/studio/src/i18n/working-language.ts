/**
 * The working language (studio.md §20.6): the one language an author has chosen to work in, which
 * scopes every listing of pages and entries in the window to that language.
 *
 * A multilingual site run by separate translation teams is N sites that share a design: the Bengali
 * team has its own videos, released in its own order, and a Site panel that lists every language's
 * pages interleaved by route is a list in which three quarters of the rows are somebody else's
 * work. The Content home has always had a language filter, but it was kept per collection, so
 * choosing Bengali in Videos left Pages, the Site panel and the Collections panel's counts in every
 * language. One choice, read by every listing, is the fix: this module holds it, and nothing else
 * keeps a second copy.
 *
 * **What it scopes is listings, and the data a class resolves; nothing else that renders.** The
 * Languages panel is a grid across languages by nature, and the pane's rendering language (§20.2)
 * and the locale companion (§20.3) are views of one document; none of them reads this. A class
 * resolve does ({@link withWorkingLanguage}): a layout's list of videos has no language of its own,
 * and the one the author is working in is the only answer that matches what the listings show.
 *
 * The stored value is the author's, kept per project in the project's namespaced record beside its
 * workspace (`shell.ts`'s `persistProjectShell`). It is read through {@link workingLanguage}, which
 * answers "all languages" for a tag the project no longer declares, the way `previewLocale` is read
 * through `getEffectiveRenderLocale`: the stored value is left alone, so a language that is
 * declared again comes back.
 */

import { reactive } from "../reactivity";
import { projectState } from "../store";
import { canonicalizeLocale, localeLabel, resolveI18n } from "@jxsuite/schema/locale";
import { isString } from "@jxsuite/schema/guards";
import type { JsonValue, ProjectConfig } from "@jxsuite/schema/types";

/** The argument value that means every language. A word, because an empty enum row is unreadable. */
export const ALL_LANGUAGES = "all";

/** The stored choice: a tag as the author picked it, or `""` for every language. */
export interface WorkingLanguageState {
  stored: string;
}

/**
 * The window's working language, reactive so every listing that reads it repaints when it moves.
 * Written by {@link setWorkingLanguage} (the command's `run`) and by the project's record on open.
 */
export const workingLanguageState: WorkingLanguageState = reactive({ stored: "" });

/**
 * The project's declared locales, canonical, default first.
 *
 * Read at call time: `projectState` is replaced wholesale on a project switch, so a cached list
 * would describe the project before last. `projectState` is not reactive, so a surface that must
 * repaint when a language is declared tracks `workspace.projectConfig`, its reactive twin, itself:
 * this module stays free of the workspace's imports, so the pure models can read
 * {@link inWorkingLanguage}.
 */
export function declaredLocales(
  config: ProjectConfig | null | undefined = projectState?.projectConfig,
): readonly string[] {
  return resolveI18n(config ?? {}).i18n?.locales ?? [];
}

/**
 * The working language in force: a declared canonical tag, or `""` for every language.
 *
 * `""` on a project in fewer than two languages, whatever is stored, because there is nothing to
 * scope: the control is not drawn there (`isMultilingual`, §13.4) and a stored choice must not keep
 * narrowing lists the author can no longer see a reason for. `""` too for a stored tag the project
 * no longer declares.
 */
export function workingLanguage(): string {
  return workingLanguageIn(projectState?.projectConfig);
}

/**
 * {@link workingLanguage} against a given project config: what a surface that must repaint when the
 * answer moves reads, with `workspace.projectConfig` (reactive) as the config, so declaring the
 * stored language is a change and a stored value that moves on a project in one language is not.
 */
export function workingLanguageIn(config: ProjectConfig | null | undefined): string {
  const locales = declaredLocales(config);
  if (locales.length < 2) {
    return "";
  }
  const chosen = canonicalizeLocale(workingLanguageState.stored);
  return chosen !== null && locales.includes(chosen) ? chosen : "";
}

/** Store a choice: a declared tag, or `""` for every language. The command is the one caller. */
export function setWorkingLanguage(locale: string): void {
  workingLanguageState.stored = locale;
}

/**
 * The stored value a project's record carries, or `""` for one that is absent, not a string, or not
 * a well-formed tag: a record written by hand or by another build is a fact about that build, not a
 * reason to scope every list to nothing.
 */
export function storedWorkingLanguage(value?: JsonValue): string {
  return isString(value) ? (canonicalizeLocale(value) ?? "") : "";
}

/**
 * Whether a file served in `locale` is listed under the working language.
 *
 * A file in no language (an unlocalized collection's entry, a page outside the locale tree under
 * `prefix-always`) is listed under every one: it is served under every locale's route
 * (`site-architecture.md` §13.3), so it is as much the Bengali team's as anybody's, and hiding it
 * would leave a non-localized collection empty in every language. Only another language's file is
 * hidden.
 *
 * @param locale - The file's served locale (`servedLocaleOfPath`), or nothing for none.
 * @param working - The working language, `""` for every one.
 */
export function inWorkingLanguage(locale: string | null | undefined, working: string): boolean {
  return working === "" || locale === null || locale === undefined || locale === working;
}

/** The working language in words, by its autonym: "español", or "All languages". */
export function workingLanguageLabel(working: string = workingLanguage()): string {
  return working === "" ? "All languages" : localeLabel(working);
}

/** The values `i18n.setWorkingLanguage` accepts: {@link ALL_LANGUAGES}, then each declared tag. */
export function workingLanguageChoices(): string[] {
  return [ALL_LANGUAGES, ...declaredLocales()];
}

/** One row of a working-language picker. */
export interface WorkingLanguageOption {
  label: string;
  value: string;
}

/**
 * The picker's rows: All languages, then each declared language by its autonym, in declaration
 * order, the default first, as every language list in Studio is ordered. Each value is the
 * command's own argument, so a picker hands its choice straight to the command.
 */
export function workingLanguageOptions(): WorkingLanguageOption[] {
  return [
    { label: workingLanguageLabel(""), value: ALL_LANGUAGES },
    ...declaredLocales().map((tag) => ({ label: localeLabel(tag), value: tag })),
  ];
}

/** The picker's value for the working language: its tag, or {@link ALL_LANGUAGES}. */
export function workingLanguageValue(working: string = workingLanguage()): string {
  return working === "" ? ALL_LANGUAGES : working;
}

/**
 * `body`, a class entry about to be posted for resolution, with the working language as `$locale`;
 * `body` itself under All languages and on a project in fewer than two languages.
 *
 * The class resolves Studio posts for the canvas go through this (studio.md §20.6): the canvas's
 * bakes and the `$paths` candidates; the frame's runtime and the render check are told the same
 * language through `setResolveLocale`. The backend reads `$locale` only for a document whose path
 * names no language (a layout, a component, a page outside the locale tree), so a Spanish page
 * still resolves in Spanish whatever is chosen here, and sending it always is safe. Omitted rather
 * than sent empty, because the backend refuses a `$locale` the project does not declare, and "every
 * language" is the absence of one.
 */
export function withWorkingLanguage<T extends Record<string, JsonValue>>(body: T): T {
  const working = workingLanguage();
  return working === "" ? body : { ...body, $locale: working };
}
