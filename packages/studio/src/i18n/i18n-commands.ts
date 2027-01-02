/**
 * The `i18n:` family — the five verbs that are NOT a rendering context.
 *
 * Jx has no message catalogue. A translation is a different file in a different directory
 * (`specs/site-architecture.md` §13.3), so "show this page in French" is two unrelated jobs, and
 * conflating them is how a language control comes to change a chip and nothing else:
 *
 * | id                        | job                                                         |
 * | ------------------------- | ----------------------------------------------------------- |
 * | `i18n.openTranslation`    | NAVIGATION — open the sibling file for a locale             |
 * | `i18n.createTranslation`  | create that sibling, seeded from the document it translates |
 * | `i18n.showParity`         | reveal the Languages panel                                  |
 * | `i18n.addLocale`          | declare a language in `project.json`                        |
 * | `i18n.setWorkingLanguage` | SCOPE — list one language's pages and entries everywhere    |
 *
 * `i18n.switchLocale` is the sixth verb and lives in `canvas/canvas-utils.ts` with the per-tab UI
 * state it writes: it changes how the artboard RENDERS — `lang`, `dir` and the injected `$locale` —
 * while the text on screen stays whatever file is open. The first four change which file that is,
 * or which languages exist; `i18n.setWorkingLanguage` changes which files the listings show
 * (`i18n/working-language.ts`), and is the window's one writer of that choice.
 *
 * **`i18n.addLocale` is the one that is not gated on `isMultilingual`.** Gating it would make the
 * first language of a project unreachable by every door except a text editor, which is the state
 * this family exists to end.
 *
 * The locale enums are GETTERS — `command-args.ts`'s `derivedEnumProperty`, the one definition of
 * that shape. A command record is built at module scope — `commands/app-commands.ts` builds the
 * whole set before a project is open — so `enumProperty(locales(), …)` would freeze the list at
 * `[]` for the lifetime of the window, a defect this repo has already shipped once
 * (`content/entry-commands.ts` carries the post-mortem). This file used to carry a private copy of
 * the getter; `coerceArgs` reads the getter to resolve a derived list at run time, so a second
 * spelling of it is exactly the kind of drift the coercion exists to end.
 */

import { getPlatform } from "../platform";
import { getEffectiveLocales } from "../site-context";
import { canonicalizeLocale, localeLabel, translationPathFor } from "@jxsuite/schema/locale";
import { notify } from "../services/notify";
import { isTranslatablePath } from "../content/collection-match";
import { persistProjectShell, setActivityTab } from "../shell";
import { ALL_LANGUAGES, setWorkingLanguage, workingLanguageChoices } from "./working-language";
import { tabOfPane } from "../canvas/canvas-surface";
import { activeTab } from "../workspace/workspace";
import { addProjectLocale } from "../settings/locales-section";
import {
  argsSchema,
  derivedEnumProperty,
  enumArg,
  optionalStringArg,
  stringArg,
  stringProperty,
} from "../commands/command-args";
import type { CommandArgValues } from "../commands/command-args";
import type { AnyCommand, CommandRegistry } from "../commands/registry";

/** The tags a translation verb may be asked for — the project's declared locales, read live. */
function declaredLocales(): string[] {
  return getEffectiveLocales()?.locales ?? [];
}

/**
 * Whether the last `i18n.addLocale` wrote `project.json`, for the report.
 *
 * A latch beside `run` rather than a fact on the context, because the context carries
 * `isMultilingual` and not the list: going from one language to two flips it, going from two to
 * three does not. The value is `addProjectLocale`'s own answer, not a second reading of "is it
 * declared" made here: that reading compared against the RESOLVED locales, which carry a
 * `defaultLocale` the raw array may not, so with `{ defaultLocale: "en", locales: ["fr"] }` the
 * write declared `en` and the report said it was already there. One predicate, in the function that
 * writes.
 */
let _lastAddLocaleWrote = false;

/**
 * The document a translation verb acts on, as a project-relative path: the file `path` names, the
 * named pane's, or the focused one's.
 *
 * `path` is how the Languages panel addresses a row — a grid of files against locales has no pane
 * for each square, and the row's own file is the one its cells are about (`panels/i18n-panel.ts`
 * says so at `projectRow`). It is also what a toast's action carries, so "Create Translation" from
 * the warning `openTranslation` raises still writes beside the document that raised it after the
 * author has switched tabs.
 *
 * `pane` is optional because the palette addresses the focus and the pane's own context bar
 * addresses itself. Refusing by name rather than falling back to the active tab is deliberate: a
 * caller that named a pane meant that pane, and quietly translating a different document is worse
 * than doing nothing. The same rule refuses `path` AND `pane` together: two addresses that could
 * disagree are not a document, and the caller that sent both has already said two things.
 *
 * A tab with no `documentPath` is refused here too. Every one of these verbs is a statement about
 * where a file LIVES, and a document that has never been written has no locale directory to be
 * beside.
 */
function addressedDocument(commandId: string, args: CommandArgValues): string {
  const path = optionalStringArg(commandId, args, "path");
  const paneId = optionalStringArg(commandId, args, "pane");
  if (path !== undefined) {
    if (paneId !== undefined) {
      throw new RangeError(
        `command "${commandId}" argument "path": names a file while "pane" names a pane — give one`,
      );
    }
    return path;
  }
  const tab = paneId === undefined ? activeTab.value : tabOfPane(paneId);
  if (!tab) {
    throw new RangeError(
      paneId === undefined
        ? `command "${commandId}" needs a document open`
        : `command "${commandId}" argument "pane": no document is open in pane "${paneId}"`,
    );
  }
  if (tab.documentPath === null) {
    throw new RangeError(`command "${commandId}" needs a document that has been saved to a file`);
  }
  return tab.documentPath;
}

/** An entry that serves every language has no copy of its own to create or open. */
function sayUntranslatable(source: string): void {
  notify.error(`${source} cannot have a translation.`, {
    detail: "Its collection's source has no {locale} folder, so it serves every language.",
    path: source,
    source: "Languages",
  });
}

/**
 * Where this document's copy in `locale` belongs, or null with the reason already notified.
 *
 * `translationPathFor` answers null for three different situations and the author needs to know
 * which: an undeclared tag, a project with no locales at all, and a path that cannot carry a locale
 * segment (a component, a layout, a file at the project root).
 */
function siblingPath(documentPath: string, locale: string): string | null {
  const i18n = getEffectiveLocales();
  const path = translationPathFor(documentPath, locale, i18n);
  if (path !== null) {
    return path;
  }
  if (i18n === null || !i18n.locales.includes(locale)) {
    notify.error(`This project does not declare ${localeLabel(locale)}.`, {
      action: "settings.open",
      actionArgs: { section: "locales" },
      detail: "Add it in Settings › Locales, or with the Add Language command.",
      source: "Languages",
    });
    return null;
  }
  notify.error(`${documentPath} cannot have a translation.`, {
    detail:
      "A translation is the same file under a locale directory, so only files that live under a " +
      "routed directory — pages and content entries — have one. A layout, a component or a file " +
      "at the project root is shared by every language.",
    path: documentPath,
    source: "Languages",
  });
  return null;
}

/** Whether a path is on disk. The platform has no `exists`, and a read is the honest probe. */
async function fileExists(path: string): Promise<boolean> {
  try {
    await getPlatform().readFile(path);
    return true;
  } catch {
    // A read that fails is the answer, not an error to report: "no such file" is the whole question
    // And an unreadable file is one the caller cannot open either.
    return false;
  }
}

/**
 * The two ways a translation verb is addressed, as {@link addressedDocument} reads them.
 *
 * Declared on both records because `registry.run` coerces every received key against the schema
 * before `run`: the Languages panel's `{ locale, path }` was an undeclared key — a synchronous
 * refusal out of a click — until `path` was written down here.
 */
const ADDRESS_PROPERTIES = {
  pane: stringProperty("Pane whose document to translate. Defaults to the focused one."),
  path: stringProperty(
    "Project-relative path of the document to translate. Defaults to the addressed pane's " +
      "document; not combined with `pane`.",
  ),
};

/** The five records. */
export function i18nCommands(): AnyCommand[] {
  return [
    {
      args: argsSchema(
        {
          locale: derivedEnumProperty(
            declaredLocales,
            "The language to open this document's translation in.",
          ),
          ...ADDRESS_PROPERTIES,
        },
        ["locale"],
      ),
      category: "File",
      id: "i18n.openTranslation",
      level: "document",
      /* `context/tab`, not `context/file`: the subject is the document a tab holds, and
         `commands/levels.ts` admits only `project` verbs onto a file row — a `document`-level
         record declared there is a level × placement violation `check-command-levels.ts` fails on.
         The brief's `context/file` was written against the file row this verb does not act on. */
      menus: ["context/tab", "palette"],
      group: "2_navigate",
      requires: "a document open in a project that declares more than one language",
      /* `ctx.document.open` stays in the gate although `path` no longer needs a document open
         (issue 333). `registry.run` evaluates `when` BEFORE `run` and refuses with
         `CommandUnavailableError`, so relaxing it is the only way `{ locale, path }` could run with
         no document open — and `when` reads the context, not the arguments, so the same relaxation
         would light the palette row too, where the record runs with no `path` and would then throw
         `addressedDocument`'s "needs a document open" out of a click instead of standing disabled
         with its `requires` sentence. The palette's availability is the person's contract; an
         argument-only gate needs a shape the registry does not have. Same on `createTranslation`. */
      when: (ctx) => ctx.project.isMultilingual && ctx.document.open,
      /* No `aiTool`, by studio-ui-guidelines.md §12.4's first deletion rule: this opens a surface
         for a person, and the model has `open_document` for the file it names. */
      run: async (_ctx, args) => {
        const source = addressedDocument("i18n.openTranslation", args);
        const locale = stringArg("i18n.openTranslation", args, "locale");
        const path = siblingPath(source, locale);
        if (path === null) {
          return;
        }
        if (path === source) {
          notify.info(`${source} is already the ${localeLabel(locale)} copy.`, {
            source: "Languages",
          });
          return;
        }
        if (!(await fileExists(path))) {
          if (!isTranslatablePath(source)) {
            sayUntranslatable(source);
            return;
          }
          /* `actionArgs` carries the whole address, not just the locale: the toast's button runs
             `registry.run(action, actionArgs)` whenever the author clicks it, and by then the
             focused document may be another file. `locale` is required, so without it the action
             was a refusal before `run`. */
          notify.warn(`There is no ${localeLabel(locale)} translation of this document yet.`, {
            action: "i18n.createTranslation",
            actionArgs: { locale, path: source },
            detail: `Create Translation writes ${path}, seeded from the document you are on.`,
            path,
            source: "Languages",
          });
          return;
        }
        const { openFileInTab } = await import("../files/files");
        await openFileInTab(path);
      },
      title: "Open Translation",
    },
    {
      args: argsSchema(
        {
          locale: derivedEnumProperty(
            declaredLocales,
            "The language to create this document's translation in.",
          ),
          ...ADDRESS_PROPERTIES,
        },
        ["locale"],
      ),
      category: "File",
      id: "i18n.createTranslation",
      level: "document",
      menus: ["palette"],
      group: "2_navigate",
      requires: "a document open in a project that declares more than one language",
      // `document.open` stays for the reason `i18n.openTranslation` gives: the gate runs before
      // `run`, and it cannot see `path`.
      when: (ctx) => ctx.project.isMultilingual && ctx.document.open,
      /* The document history cannot hold this: the change is a file that did not exist, and
         `undo: "project"` would claim `project.json` moved, which it did not. */
      undo: "none",
      /* No `aiTool`, by studio-ui-guidelines.md §12.4's second deletion rule: `createFileIn` awaits
         the New File prompt for the name, which the loop does not count as interactive, and a
         cancel resolves `null` with nothing thrown — a report would describe a file that was never
         made. An optional `name` argument that skips the prompt is the way back in, and is a UX
         call (issue 273). */
      run: async (_ctx, args) => {
        const source = addressedDocument("i18n.createTranslation", args);
        const locale = stringArg("i18n.createTranslation", args, "locale");
        if (!isTranslatablePath(source)) {
          sayUntranslatable(source);
          return;
        }
        const path = siblingPath(source, locale);
        if (path === null) {
          return;
        }
        if (await fileExists(path)) {
          notify.info(`The ${localeLabel(locale)} translation already exists.`, {
            action: "i18n.openTranslation",
            actionArgs: { locale, path: source },
            path,
            source: "Languages",
          });
          return;
        }
        /* SEEDED FROM DISK, not from the open document. What is on screen may hold unsaved edits
           and an in-memory tree would have to be re-serialized by whichever format owns the file —
           a second serializer for the same bytes. The file the author is translating is the file
           they saved. */
        let content: string;
        try {
          content = await getPlatform().readFile(source);
        } catch {
          // An unreadable source is not a translation that can be seeded, and the path says which.
          notify.error(`Could not read ${source} to copy it.`, {
            path: source,
            source: "Languages",
          });
          return;
        }
        const cut = path.lastIndexOf("/");
        const { createFileIn, openFileInTab } = await import("../files/files");
        const created = await createFileIn({
          content,
          dir: cut === -1 ? "." : path.slice(0, cut),
          source: "Languages",
          suggestedName: path.slice(cut + 1),
          title: `New ${localeLabel(locale)} translation`,
        });
        if (created !== null) {
          const { rescanParity } = await import("../panels/i18n-panel");
          rescanParity();
          const { forgetTranslationProbes } = await import("../workspace/pane-derive");
          forgetTranslationProbes();
          await openFileInTab(created);
        }
      },
      title: "Create Translation",
    },
    {
      category: "View",
      id: "i18n.showParity",
      level: "project",
      menus: ["commandbar/overflow", "palette"],
      group: "2_view",
      requires: "a project that declares more than one language",
      when: (ctx) => ctx.project.isMultilingual,
      /* No `aiTool`, by studio-ui-guidelines.md §12.4's first deletion rule: the panel is a surface
         for a person. */
      /* The panel is off the rail — it spends no rail slot — so this
         command and the generated `panel.focus.i18n` are its only two doors, and both open the
         same one. The TITLES must differ even though the behaviour does not: the palette is a flat
         searchable list where "View: Show Languages" twice is two rows a reader cannot choose
         between. This one is named for what the panel SAYS (which pages are translated and which
         are stale); `panel.focus.i18n` is named for the panel. */
      run: () => {
        setActivityTab("i18n");
      },
      title: "Show Translation Parity",
    },
    {
      args: argsSchema(
        {
          locale: stringProperty(
            "A BCP 47 language tag to declare — `fr`, `pt-BR`, `zh-Hant`. Canonicalized on the way " +
              "in; a malformed tag is refused rather than written. Without it, Settings › Locales opens.",
          ),
        },
        [],
      ),
      category: "Project",
      id: "i18n.addLocale",
      level: "project",
      menus: ["palette"],
      group: "7_settings",
      /* THE ONE RECORD HERE THAT IS NOT GATED ON `isMultilingual`, and the reason the gate is
         spelled out at each record rather than applied to the family: a project declaring zero or
         one language is exactly the project that needs this verb. */
      requires: "an open project",
      when: (ctx) => ctx.project.open,
      undo: "project",
      /* The palette cannot prompt for free text, so its row runs this with no tag, and a run with
         no tag opens Settings › Locales, where the tag is typed. Without it the first language of
         a project had no palette door at all. */
      runsBare: true,
      aiTool: {
        description:
          "Declare a language for this project, adding it to the project file's i18n.locales. Every " +
          "other language surface reads that list. Canonicalizes the tag; a malformed one is " +
          "refused.",
        name: "add_project_locale",
        /* The read is the same one the translation verbs' enum makes — the effective locales —
           so "what did that unlock" is answered from the list the next round's schemas are built
           from. The already-declared case is a statement, not a change: `addProjectLocale` toasts
           and returns `false`, the sentence here says so rather than reporting a declaration, and
           `wrote: []` keeps the ledger from filing a `project.json` the run never touched. */
        report: ({ args }) => {
          if (optionalStringArg("i18n.addLocale", args, "locale") === undefined) {
            return {
              summary:
                "Opened Settings › Locales. No language was declared; pass `locale` to do it.",
              wrote: [],
            };
          }
          const canonical = canonicalizeLocale(stringArg("i18n.addLocale", args, "locale")) ?? "";
          const declared = declaredLocales().join(", ") || canonical;
          return _lastAddLocaleWrote
            ? `Declared ${canonical}; project locales are now ${declared}.`
            : {
                summary: `${localeLabel(canonical)} was already one of this project's languages; the locales are ${declared}.`,
                wrote: [],
              };
        },
      },
      run: async (_ctx, args) => {
        const tag = optionalStringArg("i18n.addLocale", args, "locale");
        if (tag === undefined) {
          _lastAddLocaleWrote = false;
          const { openProjectSettings } = await import("../settings/settings-document");
          await openProjectSettings("locales");
          return;
        }
        /* Refuse by THROWING, not by toasting. `addProjectLocale` notifies a malformed tag and
           returns, because its other caller is the Locales form, which has already refused it under
           the field — but a projected `run` is read by the model, and a toast is a refusal only the
           person can read. The canonical check is the section's own (`canonicalizeLocale`), read
           here rather than respelled. */
        if (canonicalizeLocale(tag) === null) {
          throw new RangeError(
            `command "i18n.addLocale" argument "locale": "${tag}" is not a well-formed BCP 47 ` +
              `tag — a language, optionally a script and a region: fr, pt-BR, zh-Hant`,
          );
        }
        _lastAddLocaleWrote = await addProjectLocale(tag);
      },
      title: "Add Language",
    },
    {
      args: argsSchema(
        {
          /* Derived, for the reason this file's header gives: the record is built before a project
             is open. "all" rather than "": a palette prompt lists the enum, and an empty row is a
             choice nobody can read. */
          locale: derivedEnumProperty(
            workingLanguageChoices,
            "The language every listing of pages and entries shows, as a BCP 47 tag the project " +
              'declares. "all" lists every language.',
          ),
        },
        ["locale"],
      ),
      category: "View",
      id: "i18n.setWorkingLanguage",
      level: "project",
      /* The Command Bar's Working language control runs this by id (studio.md §20.6); it is a
         placement of its own, like the workspace switcher, and declares no `commandbar/*` menu. */
      menus: ["palette"],
      group: "2_view",
      requires: "a project that declares more than one language",
      when: (ctx) => ctx.project.isMultilingual,
      /* No `aiTool`, by studio-ui-guidelines.md §12.4's first rule: the whole effect is which rows
         the person's listings show. A creation the model names is never placed by it (`file.new`
         without the dialog reads only its own `locale`, §20.6), so there is no hidden state the
         model would need to read or set, and the assistant budget stays where it is. */
      run: (_ctx, args) => {
        /* The schema has already refused an undeclared tag by name ("declared: all, en, es"),
           before `run`; this read is the typed value. */
        const choice = enumArg("i18n.setWorkingLanguage", args, "locale", workingLanguageChoices());
        setWorkingLanguage(choice === ALL_LANGUAGES ? "" : choice);
        persistProjectShell();
        /* The Content home, the Command Bar and the Navigator's panels (Site, Collections) repaint
           from the working language's reactive state: the Navigator's effect reads it
           (`panels/left-panel.ts`), so nothing here repaints a surface by name. */
      },
      title: "Set Working Language",
    },
  ];
}

/** Register the `i18n:` family. */
export function registerI18nCommands(registry: CommandRegistry): void {
  registry.registerAll(i18nCommands());
}
