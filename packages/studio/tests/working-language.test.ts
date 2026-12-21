/**
 * Tests for src/i18n/working-language.ts — the one choice every listing reads (studio.md §20.6).
 *
 * What the cases defend: the choice is read against the project as it stands, so a language the
 * project no longer declares, and a project in one language, scope nothing; a file in no language
 * is listed under every one; and the picker's rows and value are the command's own argument space.
 */
import { resetStudioState } from "./harness";
import { FOUR_LANGUAGES } from "./shared-fixtures";
import { beforeEach, describe, expect, test } from "bun:test";

const {
  ALL_LANGUAGES,
  inWorkingLanguage,
  setWorkingLanguage,
  storedWorkingLanguage,
  workingLanguage,
  workingLanguageChoices,
  workingLanguageLabel,
  workingLanguageOptions,
  workingLanguageValue,
} = await import("../src/i18n/working-language");

beforeEach(() => {
  resetStudioState({ projectConfig: { i18n: FOUR_LANGUAGES } });
  setWorkingLanguage("");
});

describe("the language in force", () => {
  test("is the stored tag while the project declares it, canonical", () => {
    setWorkingLanguage("BN");
    expect(workingLanguage()).toBe("bn");
  });

  test("is every language for a tag the project no longer declares, which is kept", () => {
    setWorkingLanguage("fr");
    expect(workingLanguage()).toBe("");
    resetStudioState({
      projectConfig: { i18n: { ...FOUR_LANGUAGES, locales: [...FOUR_LANGUAGES.locales, "fr"] } },
    });
    expect(workingLanguage()).toBe("fr");
  });

  test("is every language on a project in one language, or none", () => {
    setWorkingLanguage("en");
    resetStudioState({ projectConfig: { i18n: { defaultLocale: "en", locales: ["en"] } } });
    expect(workingLanguage()).toBe("");
    resetStudioState({ projectConfig: null });
    expect(workingLanguage()).toBe("");
  });
});

describe("what a listing keeps", () => {
  test("every file under every language", () => {
    expect(inWorkingLanguage("ar", "")).toBe(true);
  });

  test("a file in the working language, and a file in none; never another language's", () => {
    expect(inWorkingLanguage("es", "es")).toBe(true);
    expect(inWorkingLanguage(null, "es")).toBe(true);
    expect(inWorkingLanguage(undefined, "es")).toBe(true);
    expect(inWorkingLanguage("en", "es")).toBe(false);
  });
});

describe("the stored value", () => {
  test("is a canonical tag, or every language for anything that is not one", () => {
    expect(storedWorkingLanguage("es")).toBe("es");
    expect(storedWorkingLanguage("pt-br")).toBe("pt-BR");
    expect(storedWorkingLanguage("not_a_tag")).toBe("");
    expect(storedWorkingLanguage(7)).toBe("");
    expect(storedWorkingLanguage()).toBe("");
  });
});

describe("the picker", () => {
  test("lists All languages, then each declared language by its own name", () => {
    expect(workingLanguageOptions()).toEqual([
      { label: "All languages", value: ALL_LANGUAGES },
      { label: "English", value: "en" },
      { label: "Español", value: "es" },
      { label: "বাংলা", value: "bn" },
      { label: "العربية", value: "ar" },
    ]);
    expect(workingLanguageChoices()).toEqual(["all", "en", "es", "bn", "ar"]);
  });

  test("its value and label follow the language in force", () => {
    expect([workingLanguageValue(), workingLanguageLabel()]).toEqual(["all", "All languages"]);
    setWorkingLanguage("es");
    expect([workingLanguageValue(), workingLanguageLabel()]).toEqual(["es", "Español"]);
  });
});
