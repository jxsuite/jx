/**
 * The Command Bar's Working language control (studio.md §20.6).
 *
 * What the cases defend: the control is a rendering of `i18n.setWorkingLanguage`, drawn on a
 * multilingual project and nowhere else; its rows are All languages and each declared language by
 * its autonym; choosing one runs the record by id, so the palette and this control are one door;
 * and the control follows a choice made anywhere else.
 */
import { flush, resetStudioState } from "./harness";
import { FOUR_LANGUAGES } from "./shared-fixtures";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

const toolbar = await import("../src/surfaces/commandbar");
const { createCommandRegistry } = await import("../src/commands/registry");
const { makeContext } = await import("../src/commands/context");
const { setActiveRegistry } = await import("../src/commands/active-registry");
const { i18nCommands } = await import("../src/i18n/i18n-commands");
const { setWorkingLanguage, workingLanguageState } = await import("../src/i18n/working-language");
const { problems } = await import("../src/services/notify");

let multilingual = true;
let root: HTMLElement;

function installRegistry(): void {
  const registry = createCommandRegistry({
    getContext: () => makeContext({ project: { isMultilingual: multilingual, open: true } }),
  });
  registry.registerAll(i18nCommands().filter((c) => c.id === "i18n.setWorkingLanguage"));
  setActiveRegistry(registry);
}

async function mounted(): Promise<void> {
  toolbar.mount(root);
  await flush();
  await flush();
  await flush();
}

const control = () => root.querySelector<HTMLElement>('[part="language"]');
const select = () => root.querySelector<HTMLSelectElement>('[part="language-select"] select');

beforeEach(() => {
  localStorage.clear();
  multilingual = true;
  problems.length = 0;
  resetStudioState({ projectConfig: { i18n: FOUR_LANGUAGES } });
  setWorkingLanguage("");
  installRegistry();
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  toolbar.unmount();
  root.remove();
  setActiveRegistry(null);
});

describe("the Working language control", () => {
  test("is drawn on a multilingual project, naming what it is", async () => {
    await mounted();
    expect(control()?.getAttribute("aria-label")).toBe("Working language");
    expect(control()?.textContent).toContain("Working in");
    const options = [...select()!.options].map((option) => [option.value, option.textContent]);
    expect(options).toEqual([
      ["all", "All languages"],
      ["en", "English"],
      ["es", "Español"],
      ["bn", "বাংলা"],
      ["ar", "العربية"],
    ]);
    expect(select()!.value).toBe("all");
  });

  test("is not drawn on a project in one language", async () => {
    multilingual = false;
    await mounted();
    expect(control()).toBeNull();
  });

  test("choosing a language runs the record, and the control says what it scopes", async () => {
    await mounted();
    select()!.value = "es";
    select()!.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(workingLanguageState.stored).toBe("es");
    expect(root.querySelector('[part="language-select"]')?.getAttribute("title")).toBe(
      "Working language: only Español pages and entries are listed",
    );
  });

  test("follows a choice made through another door", async () => {
    await mounted();
    setWorkingLanguage("ar");
    await flush();
    expect(select()!.value).toBe("ar");
  });

  test("says every language is listed while none is chosen", () => {
    expect(toolbar.workingLanguageTooltip("")).toBe(
      "Working language: every language's pages and entries are listed",
    );
  });
});
