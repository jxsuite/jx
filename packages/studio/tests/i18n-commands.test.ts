/**
 * Tests for src/i18n/i18n-commands.ts — the four translation verbs and the working language.
 *
 * They are exercised through a LIVE registry (`registry.run(id, args)`) rather than by calling
 * `record.run` directly, so registration's own placement and duplicate checks run, and so the
 * refusals a record's `when` owns are asserted where the app would meet them.
 */
import { flush, installMockPlatform, resetStudioState, resetWorkspaceWithTab } from "./harness";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { closeAllTabs, openTab, workspace } from "../src/workspace/workspace";
import { isString } from "@jxsuite/schema/guards";

import type { MockPlatformState } from "./harness";
import type { CommandArgValues } from "../src/commands/command-args";
import type { AiToolProjection, AiToolReport, CommandRegistry } from "../src/commands/registry";
import type { NewFileRequest } from "../src/files/files";
import type { ProjectConfig } from "@jxsuite/schema/types";

const opened: string[] = [];
const created: NewFileRequest[] = [];
let createResult: string | null = "pages/fr/about.json";

function mockFiles(): void {
  void mock.module("../src/files/files", () => ({
    createFileIn: (request: NewFileRequest) => {
      created.push(request);
      return Promise.resolve(createResult);
    },
    openFileInTab: (path: string) => {
      opened.push(path);
      return Promise.resolve();
    },
  }));
}
mockFiles();

const { i18nCommands, registerI18nCommands } = await import("../src/i18n/i18n-commands");
const { createCommandRegistry } = await import("../src/commands/registry");
const { makeContext } = await import("../src/commands/context");
const { problems, toasts } = await import("../src/services/notify");
const { setActivityTab, shell, syncProjectWorkspace } = await import("../src/shell");
const { setWorkingLanguage, workingLanguage, workingLanguageState } =
  await import("../src/i18n/working-language");
const { paletteArgs } = await import("../src/panels/quick-search");

const EN_FR = { defaultLocale: "en", locales: ["en", "fr"] };

/** A live registry over the records, so registration's own checks run too. */
function liveRegistry(multilingual = true) {
  const registry = createCommandRegistry({
    getContext: () =>
      makeContext({
        document: { open: true },
        project: { isMultilingual: multilingual, open: true },
      }),
  });
  registerI18nCommands(registry);
  return registry;
}

function command(id: string) {
  const record = i18nCommands().find((c) => c.id === id);
  if (!record) {
    throw new Error(`no command ${id}`);
  }
  return record;
}

/** What i18n.addLocale's report is handed: the contexts around the run and its argument record. */
type AddLocaleFacts = Parameters<AiToolProjection<CommandArgValues>["report"]>[0];

/** The live i18n.addLocale record's assistant report, read with its real argument type. */
function addLocaleReport(registry: CommandRegistry, facts: AddLocaleFacts): string | AiToolReport {
  const tool = registry.get("i18n.addLocale")?.aiTool;
  if (!tool) {
    throw new Error("i18n.addLocale projects no aiTool");
  }
  /* SAFETY: the registry stores every record as Command<never>, which erases A. i18n.addLocale is
     declared over CommandArgValues (its report reads `locale` through stringArg), so restoring that
     parameter type is the record's own signature, not a widening. */
  const report = tool.report as (facts: AddLocaleFacts) => string | AiToolReport;
  return report(facts);
}

/** The project.json the section's own write left on the mock platform. */
function writtenConfig(state: MockPlatformState): ProjectConfig {
  const raw = state.files.get("project.json");
  if (raw === undefined) {
    throw new Error("project.json was never written");
  }
  /* SAFETY: the only writer of project.json in these tests is the project-settings save, which
     JSON.stringifies projectState.projectConfig, a ProjectConfig. */
  return JSON.parse(raw) as ProjectConfig;
}

/** The one message the last run produced, whichever store it landed in. */
function said(): string {
  return [...problems, ...toasts].map((record) => record.message).join(" | ");
}

beforeEach(() => {
  opened.length = 0;
  created.length = 0;
  createResult = "pages/fr/about.json";
  problems.length = 0;
  toasts.length = 0;
  mockFiles();
  closeAllTabs();
  resetWorkspaceWithTab(undefined, { documentPath: "pages/about.json" });
  resetStudioState({ projectConfig: { i18n: EN_FR } });
  installMockPlatform({}, { "pages/about.json": '{"tagName":"div"}' });
});

describe("the records", () => {
  test("declares six, each with a requires sentence", () => {
    expect(i18nCommands().map((c) => c.id)).toEqual([
      "i18n.openTranslation",
      "i18n.createTranslation",
      "i18n.showParity",
      "i18n.addLocale",
      "i18n.promptAddLocale",
      "i18n.setWorkingLanguage",
    ]);
    for (const record of i18nCommands()) {
      expect(record.requires, `${record.id} has no requires sentence`).toBeTruthy();
    }
  });

  test("only the two Add Language records are reachable in a project with one language", () => {
    const registry = liveRegistry(false);
    const visible = i18nCommands()
      .filter((c) => registry.isVisible(c.id))
      .map((c) => c.id);
    // The whole point of Add Language is to be there BEFORE the project is multilingual.
    expect(visible).toEqual(["i18n.addLocale", "i18n.promptAddLocale"]);
  });

  test("the locale enum is a getter, so it is not frozen at boot", () => {
    // The records are built here with a project open, then read again after the project changes —
    // A snapshot taken at record-construction time cannot pass both halves.
    const schema = command("i18n.openTranslation").args;
    expect(schema?.properties?.["locale"]?.enum).toEqual(["en", "fr"]);
    resetStudioState({ projectConfig: { i18n: { locales: ["en", "de", "ja"] } } });
    expect(schema?.properties?.["locale"]?.enum).toEqual(["en", "de", "ja"]);
  });
});

describe("i18n.openTranslation", () => {
  test("opens the sibling file for the locale", async () => {
    installMockPlatform({}, { "pages/about.json": "{}", "pages/fr/about.json": "{}" });
    await liveRegistry().run("i18n.openTranslation", { locale: "fr" });
    expect(opened).toEqual(["pages/fr/about.json"]);
  });

  test("addresses a named pane rather than the focus", async () => {
    installMockPlatform({}, { "pages/fr/contact.json": "{}" });
    const tab = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/contact.json",
      id: "pages/contact.json",
    });
    const pane = workspace.panes.find((p) => p.tabOrder.includes(tab.id))!;
    await liveRegistry().run("i18n.openTranslation", { locale: "fr", pane: pane.id });
    expect(opened).toEqual(["pages/fr/contact.json"]);
  });

  test("a pane holding no document is refused by name", () => {
    expect(() =>
      liveRegistry().run("i18n.openTranslation", { locale: "fr", pane: "no-such-pane" }),
    ).toThrow(/no document is open in pane/);
  });

  test("addresses a named file rather than the focus — the Languages panel's row", async () => {
    // The focused tab is `pages/about.json`; the row the panel clicked is another file entirely,
    // And it need not be open in any pane.
    installMockPlatform({}, { "pages/fr/contact.json": "{}" });
    await liveRegistry().run("i18n.openTranslation", { locale: "fr", path: "pages/contact.json" });
    expect(opened).toEqual(["pages/fr/contact.json"]);
  });

  test("a file AND a pane is two addresses, and is refused rather than picked between", () => {
    const pane = workspace.activePaneId;
    expect(() =>
      liveRegistry().run("i18n.openTranslation", {
        locale: "fr",
        pane,
        path: "pages/contact.json",
      }),
    ).toThrow(
      'command "i18n.openTranslation" argument "path": names a file while "pane" names a pane',
    );
    expect(opened).toEqual([]);
  });

  test("a missing translation names the verb that would create it, and opens nothing", async () => {
    await liveRegistry().run("i18n.openTranslation", { locale: "fr" });
    expect(opened).toEqual([]);
    expect(said()).toContain("no français translation");
    // `warn`, so it rests and fades: a translation that does not exist yet is not a fault to fix.
    // The action carries the whole address: `locale` is required, and the toast may be clicked
    // After the author has moved to another document.
    expect(toasts.find((t) => t.action === "i18n.createTranslation")?.actionArgs).toEqual({
      locale: "fr",
      path: "pages/about.json",
    });
  });

  test("does not offer to create a translation of an entry that serves every language", async () => {
    resetStudioState({
      projectConfig: { content: { menu: { source: "./content/menu" } }, i18n: EN_FR },
    });
    resetWorkspaceWithTab(undefined, { documentPath: "content/menu/soup.md" });
    await liveRegistry().run("i18n.openTranslation", { locale: "fr" });
    expect(said()).toContain("content/menu/soup.md cannot have a translation");
    expect(toasts.find((t) => t.action === "i18n.createTranslation")).toBeUndefined();
  });

  test("a locale the project does not declare is refused, not silently defaulted", () => {
    // The schema's refusal, before `run`: `locale` is a derived enum over the declared locales and
    // `registry.run` coerces against it, so the sentence names what the project DOES declare — the
    // Toast `siblingPath` raises remains for a caller that reaches the body directly.
    expect(() => liveRegistry().run("i18n.openTranslation", { locale: "de" })).toThrow(
      'command "i18n.openTranslation" argument "locale": "de" is not declared — declared: en, fr',
    );
    expect(opened).toEqual([]);
  });

  test("a file that cannot carry a locale says so rather than inventing a path", async () => {
    resetWorkspaceWithTab(undefined, { documentPath: "project.json" });
    await liveRegistry().run("i18n.openTranslation", { locale: "fr" });
    expect(opened).toEqual([]);
    expect(said()).toContain("cannot have a translation");
  });

  test("asking for the locale the open file already is, is a statement not a navigation", async () => {
    await liveRegistry().run("i18n.openTranslation", { locale: "en" });
    expect(opened).toEqual([]);
    expect(said()).toContain("already the English copy");
  });

  test("no document at all is refused before any path arithmetic happens", () => {
    closeAllTabs();
    expect(() => liveRegistry().run("i18n.openTranslation", { locale: "fr" })).toThrow(
      /needs a document open/,
    );
  });

  test("a document that was never saved is refused", () => {
    closeAllTabs();
    openTab({ document: { children: [], tagName: "div" }, id: "untitled" });
    expect(() => liveRegistry().run("i18n.openTranslation", { locale: "fr" })).toThrow(
      /saved to a file/,
    );
  });
});

describe("i18n.createTranslation", () => {
  test("creates the sibling seeded from the source file, then opens it", async () => {
    installMockPlatform({}, { "pages/about.json": '{"tagName":"main"}' });
    await liveRegistry().run("i18n.createTranslation", { locale: "fr" });
    expect(created).toEqual([
      {
        content: '{"tagName":"main"}',
        dir: "pages/fr",
        source: "Languages",
        suggestedName: "about.json",
        title: "New français translation",
      },
    ]);
    expect(opened).toEqual(["pages/fr/about.json"]);
  });

  /* Both remember that the file was missing, and neither hears about a file the command wrote. */
  test("tells the Languages grid and the side-by-side companion about the new file", async () => {
    const told: string[] = [];
    const panel = await import("../src/panels/i18n-panel");
    const derive = await import("../src/workspace/pane-derive");
    await mock.module("../src/panels/i18n-panel", () => ({
      ...panel,
      rescanParity: () => told.push("grid"),
    }));
    await mock.module("../src/workspace/pane-derive", () => ({
      ...derive,
      forgetTranslationProbes: () => told.push("companion"),
    }));
    installMockPlatform({}, { "pages/about.json": '{"tagName":"main"}' });
    await liveRegistry().run("i18n.createTranslation", { locale: "fr" });
    expect(told).toEqual(["grid", "companion"]);
  });

  test("refuses an entry of a collection that has no {locale} folder", async () => {
    resetStudioState({
      projectConfig: { content: { menu: { source: "./content/menu" } }, i18n: EN_FR },
    });
    resetWorkspaceWithTab(undefined, { documentPath: "content/menu/soup.md" });
    await liveRegistry().run("i18n.createTranslation", { locale: "fr" });
    expect(created).toEqual([]);
    expect(said()).toContain("content/menu/soup.md cannot have a translation");
  });

  test("a cancelled name field opens nothing", async () => {
    createResult = null;
    await liveRegistry().run("i18n.createTranslation", { locale: "fr" });
    expect(opened).toEqual([]);
  });

  test("refuses when the translation already exists, naming the verb that opens it", async () => {
    installMockPlatform({}, { "pages/about.json": "{}", "pages/fr/about.json": "{}" });
    await liveRegistry().run("i18n.createTranslation", { locale: "fr" });
    expect(created).toEqual([]);
    expect(said()).toContain("already exists");
    expect(toasts.find((t) => t.action === "i18n.openTranslation")?.actionArgs).toEqual({
      locale: "fr",
      path: "pages/about.json",
    });
  });

  test("seeds from the file `path` names, whatever document has the focus", async () => {
    // What the Languages panel's "+" cell sends: the ROW's file, which is not the focused tab.
    installMockPlatform({}, { "pages/contact.json": '{"tagName":"section"}' });
    createResult = "pages/fr/contact.json";
    await liveRegistry().run("i18n.createTranslation", {
      locale: "fr",
      path: "pages/contact.json",
    });
    expect(created).toEqual([
      {
        content: '{"tagName":"section"}',
        dir: "pages/fr",
        source: "Languages",
        suggestedName: "contact.json",
        title: "New français translation",
      },
    ]);
    expect(opened).toEqual(["pages/fr/contact.json"]);
  });

  test("an unreadable source is reported with its path and creates nothing", async () => {
    installMockPlatform({});
    await liveRegistry().run("i18n.createTranslation", { locale: "fr" });
    expect(created).toEqual([]);
    expect(said()).toContain("Could not read pages/about.json");
  });

  test("a source at the project root creates into the root, not into an empty directory", async () => {
    resetStudioState({
      projectConfig: { i18n: { locales: ["en", "fr"], routing: "prefix-always" } },
    });
    resetWorkspaceWithTab(undefined, { documentPath: "en/index.json" });
    installMockPlatform({}, { "en/index.json": "{}" });
    createResult = "fr/index.json";
    await liveRegistry().run("i18n.createTranslation", { locale: "fr" });
    expect(created[0]).toMatchObject({ dir: "fr", suggestedName: "index.json" });
  });
});

describe("i18n.showParity", () => {
  test("reveals the Languages panel — the only door to it, since it is off the rail", async () => {
    setActivityTab("files");
    await liveRegistry().run("i18n.showParity");
    expect(shell.leftTab).toBe("i18n");
    expect(shell.docks.left.collapsed).toBe(false);
  });
});

describe("i18n.addLocale", () => {
  test("declares the tag through the section's own write", async () => {
    const { state } = installMockPlatform();
    resetStudioState({ projectConfig: { i18n: { defaultLocale: "en", locales: ["en"] } } });
    await liveRegistry().run("i18n.addLocale", { locale: "ja" });
    await flush(2);
    expect(writtenConfig(state).i18n).toEqual({ defaultLocale: "en", locales: ["en", "ja"] });
  });

  test("the palette's row opens Settings › Locales and writes nothing", async () => {
    const sections: (string | undefined)[] = [];
    const real = await import("../src/settings/settings-document");
    await mock.module("../src/settings/settings-document", () => ({
      ...real,
      openProjectSettings: (section?: string) => {
        sections.push(section);
        return Promise.resolve();
      },
    }));
    const { state } = installMockPlatform();
    resetStudioState({ projectConfig: {} });
    await liveRegistry().run("i18n.promptAddLocale");
    await flush(2);
    expect(sections).toEqual(["locales"]);
    expect(state.files.has("project.json")).toBe(false);
  });

  test("a malformed tag is refused by THROWING, names the tag, and writes nothing", async () => {
    /* It used to toast and return — a refusal only the person could read. `add_project_locale`
       is this record now (a declaration makes a tool), and the model reads a thrown `RangeError`
       exactly as it reads every other argument refusal; the Locales form still refuses under its
       own field, before it ever gets here. */
    const { state } = installMockPlatform();
    resetStudioState({ projectConfig: { i18n: { locales: ["en"] } } });
    // oxlint-disable-next-line typescript/await-thenable -- Bun types the matcher `void`; it returns a real Promise and the await is load-bearing.
    await expect(liveRegistry().run("i18n.addLocale", { locale: "en_US" })).rejects.toThrow(
      'command "i18n.addLocale" argument "locale": "en_US" is not a well-formed BCP 47 tag',
    );
    await flush(2);
    expect(state.files.has("project.json")).toBe(false);
    expect(said()).toBe("");
  });

  test("the assistant's report names the canonical tag and the list it joined", async () => {
    installMockPlatform();
    resetStudioState({ projectConfig: { i18n: { defaultLocale: "en", locales: ["en"] } } });
    const registry = liveRegistry();
    const facts: AddLocaleFacts = {
      after: makeContext(),
      args: { locale: "pt-br" },
      before: makeContext(),
    };
    await registry.run("i18n.addLocale", { locale: "pt-br" });
    await flush(2);
    expect(addLocaleReport(registry, facts)).toBe(
      "Declared pt-BR; project locales are now en, pt-BR.",
    );
    // Asking again is a statement, not a change: `addProjectLocale` toasts and returns, and the
    // Report says so rather than claiming a declaration — with `wrote: []`, so the bridge files no
    // `project.json` entry for a run that never touched it (the `undo: "project"` default would).
    await registry.run("i18n.addLocale", { locale: "pt-BR" });
    await flush(2);
    expect(addLocaleReport(registry, facts)).toEqual({
      summary:
        "Português (Brasil) was already one of this project's languages; the locales are en, pt-BR.",
      wrote: [],
    });
  });

  test("a defaultLocale the array does not hold is NOT already declared: the write and the report agree", async () => {
    /* The report used to decide "already declared" against the RESOLVED locales, which unshift a
       `defaultLocale` missing from the array, while `addProjectLocale` decides against the raw
       array the author wrote. With `{ defaultLocale: "en", locales: ["fr"] }` the write declared
       `en` and the report said it was already there. The latch is now the write's own answer. */
    const { state } = installMockPlatform();
    resetStudioState({ projectConfig: { i18n: { defaultLocale: "en", locales: ["fr"] } } });
    const registry = liveRegistry();
    await registry.run("i18n.addLocale", { locale: "en" });
    await flush(2);
    expect(writtenConfig(state).i18n).toEqual({
      defaultLocale: "en",
      locales: ["fr", "en"],
    });
    const report = addLocaleReport(registry, {
      after: makeContext(),
      args: { locale: "en" },
      before: makeContext(),
    });
    expect(isString(report) ? report : report.summary).toMatch(/^Declared en; /);
  });

  test("is reachable in a project that declares nothing at all", async () => {
    const { state } = installMockPlatform();
    resetStudioState({ projectConfig: {} });
    const registry = liveRegistry(false);
    expect(registry.isEnabled("i18n.addLocale")).toBe(true);
    await registry.run("i18n.addLocale", { locale: "fr" });
    await flush(2);
    expect(writtenConfig(state).i18n).toEqual({
      locales: ["fr"],
    });
  });
});

describe("i18n.setWorkingLanguage", () => {
  beforeEach(() => {
    localStorage.clear();
    setWorkingLanguage("");
  });

  test('names a language, and "all" lists every language again', async () => {
    const registry = liveRegistry();
    await registry.run("i18n.setWorkingLanguage", { locale: "fr" });
    expect(workingLanguage()).toBe("fr");
    await registry.run("i18n.setWorkingLanguage", { locale: "all" });
    expect(workingLanguage()).toBe("");
  });

  test("refuses a language the project does not declare, naming the set", () => {
    const registry = liveRegistry();
    expect(() => registry.run("i18n.setWorkingLanguage", { locale: "de" })).toThrow(
      "declared: all, en, fr",
    );
    expect(workingLanguageState.stored).toBe("");
  });

  test("is written to the open project's own record", async () => {
    workspace.projectRoot = "/site";
    syncProjectWorkspace("/site");
    await liveRegistry().run("i18n.setWorkingLanguage", { locale: "fr" });
    const record: unknown = JSON.parse(localStorage.getItem("jx-studio-project::/site") ?? "{}");
    expect(record).toMatchObject({ workingLanguage: "fr" });
    workspace.projectRoot = null;
    syncProjectWorkspace(null);
  });

  test("is hidden on a project in one language, and offered to no assistant", () => {
    expect(liveRegistry(false).isVisible("i18n.setWorkingLanguage")).toBe(false);
    expect(command("i18n.setWorkingLanguage").aiTool).toBeUndefined();
  });

  test("the palette offers its choices, read from the project when it asks", () => {
    const record = command("i18n.setWorkingLanguage");
    expect(paletteArgs(record)).toEqual({
      choices: [
        { label: "all", value: "all" },
        { label: "en", value: "en" },
        { label: "fr", value: "fr" },
      ],
      kind: "choice",
      name: "locale",
    });
    resetStudioState({ projectConfig: { i18n: { locales: ["en", "es", "bn", "ar"] } } });
    expect(record.args?.properties?.["locale"]?.enum).toEqual(["all", "en", "es", "bn", "ar"]);
  });
});
