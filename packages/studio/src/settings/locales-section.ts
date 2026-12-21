/// <reference lib="dom" />
/**
 * Locales — the project's languages, its default, and how a locale appears in a URL.
 *
 * `project.json`'s `i18n` block was authorable only by hand: every other i18n surface in Studio
 * (the parity panel, the pane's locale companion, the translation verbs) reads a locale list
 * nothing in the app could write, so a project became multilingual in a text editor and only then
 * grew any of the affordances that make it worth being.
 *
 * **One write, two doors.** {@link addProjectLocale} is the whole of "declare a language" and the
 * `i18n.addLocale` command calls this function rather than repeating the patch — a second spelling
 * of the same merge is how the command and the form would come to disagree about what happens to
 * `defaultLocale` when the first locale is added.
 *
 * **The form is a document.** The markup and the styling are `surfaces/settings-locales.json`, its
 * mount is `surfaces/settings-locales.ts`, and what is left here is the part that was always this
 * module's: what the file says, what a tag is allowed to be, and what each edit writes back. The
 * section renderer is still `renderLocalesSection`, because a section is a contribution to
 * CONFIGURATION and the registry's seam does not move when the substrate under it does.
 *
 * @docs studio/projects/settings
 */

import { projectConfigPath } from "../tabs/tab";
import {
  canonicalizeLocale,
  isWellFormedLocale,
  localeLabel,
  resolveI18n,
} from "@jxsuite/schema/locale";
import { errorMessage } from "@jxsuite/schema/parse";
import { notify } from "../services/notify";
import { projectState } from "../store";
import { renderLocalesSurface } from "../surfaces/settings-locales";
import { updateSiteConfig } from "../site-context";
import type { LocalesActions, LocalesView } from "../surfaces/settings-locales";
import type { LocaleRouting } from "@jxsuite/schema/locale";
import type { ProjectConfig } from "@jxsuite/schema/types";
import type { ProjectConfigPatch } from "../site-context";

/**
 * The form beside the file: the tag being typed, and the last write that failed.
 *
 * Keyed by container so two mounted copies (and two tests) never share either — the same shape
 * `project-sections.ts` and `general-settings.ts` use for their own errors, and for the same
 * reason: these sections save on change, so a silent rejection would read as "my edit just
 * vanished". The pending tag is here rather than in the document because typing must survive the
 * section being redrawn from outside — a nav click, an extension registering — and a document that
 * remounts is a field that empties.
 */
interface Form {
  pending: string;
  error: string;
  /**
   * The `i18n.origins` map taken out of the file when the author left `origin` routing, given back
   * if they return to it before the section goes away. Out of the file because the build refuses
   * the map under any other mode (site-architecture.md §13.8); kept here so trying a prefix mode
   * and coming back does not mean typing every origin again.
   */
  parkedOrigins?: Record<string, string>;
}

const forms = new WeakMap<HTMLElement, Form>();

/** This container's form, minted on first sight. */
function form(container: HTMLElement): Form {
  let state = forms.get(container);
  if (!state) {
    state = { error: "", pending: "" };
    forms.set(container, state);
  }
  return state;
}

/**
 * Persist a patch, surfacing the rejection instead of swallowing it.
 *
 * `updateSiteConfig` rejects on a failed write and the chokepoint has already filed the Problem, so
 * all that is left here is to keep the form honest about what is on disk. A bare `void
 * updateSiteConfig(...)` would drop the rejection and the field would silently snap back to the
 * value the file still holds.
 *
 * @param {HTMLElement} container
 * @param {ProjectConfigPatch} patch
 */
async function persist(container: HTMLElement, patch: ProjectConfigPatch): Promise<void> {
  try {
    await updateSiteConfig(patch);
    form(container).error = "";
  } catch (error) {
    form(container).error = `Could not save ${projectConfigPath()} — ${errorMessage(error)}`;
  }
  refresh(container);
}

/** The live project configuration, or an empty one before a project is open. */
function config(): ProjectConfig {
  return projectState?.projectConfig ?? {};
}

/**
 * The patch that removes the whole `i18n` block.
 *
 * `undefined` survives the object spread inside `updateSiteConfig` and `JSON.stringify` then drops
 * the key, so removing the last locale leaves a project with no `i18n` at all rather than one
 * declaring an empty list — which `resolveI18n` reports as "declared with no usable locale", a
 * build error for a state the author reached by deleting things. A {@link ProjectConfigPatch}, the
 * same as `general-settings.ts`'s `CLEAR_URL`, because only the patch type can carry `undefined`.
 */
const CLEAR_I18N: ProjectConfigPatch = { i18n: undefined };

/** The routing modes, with the sentence that says what each does to a URL. */
export const LOCALE_ROUTINGS: readonly { value: LocaleRouting; label: string }[] = [
  { label: "Prefix every locale but the default", value: "prefix-except-default" },
  { label: "Prefix every locale", value: "prefix-always" },
  { label: "Publish each locale at its own origin", value: "origin" },
];

/**
 * The tags as the author wrote them, not as `resolveI18n` reports them.
 *
 * Reading the resolved list back would rewrite the file on the next save: `resolveI18n` unshifts a
 * `defaultLocale` that is missing from `locales` and canonicalizes the case of every entry, so a
 * patch built from it edits lines the author did not touch.
 */
function declaredLocales(): string[] {
  const raw = config().i18n?.locales;
  return Array.isArray(raw) ? raw.filter((tag): tag is string => typeof tag === "string") : [];
}

/**
 * The origin `i18n.origins` gives `tag`, as written, or `""`.
 *
 * Matched canonically, as `resolveI18n` matches it, so an origin keyed `"ES"` shows on the row the
 * author wrote as `es`.
 */
function originOf(tag: string): string {
  const origins = config().i18n?.origins ?? {};
  const key = Object.keys(origins).find((k) => canonicalizeLocale(k) === canonicalizeLocale(tag));
  return key === undefined ? "" : (origins[key] ?? "");
}

/**
 * `i18n.origins` without `tag`'s entry, or undefined when nothing is left.
 *
 * Both writers that take an origin away go through this: clearing a field and removing a language.
 * A removed language's origin left behind is a key `resolveI18n` refuses as "not one of
 * i18n.locales", which would break the build of a project whose author only deleted a row.
 */
function originsWithout(tag: string): Record<string, string> | undefined {
  const kept = Object.entries(config().i18n?.origins ?? {}).filter(
    ([key]) => canonicalizeLocale(key) !== canonicalizeLocale(tag),
  );
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

/** The block with `origins` replaced, and dropped rather than written empty. */
function withOrigins(
  i18n: NonNullable<ProjectConfig["i18n"]>,
  origins?: Record<string, string>,
): NonNullable<ProjectConfig["i18n"]> {
  const { origins: _previous, ...rest } = i18n;
  return origins === undefined ? rest : { ...rest, origins };
}

/** Whether `tag` names a language the project already declares, whatever case it was written in. */
function alreadyDeclared(tag: string): boolean {
  const canonical = canonicalizeLocale(tag);
  return declaredLocales().some((declared) => canonicalizeLocale(declared) === canonical);
}

/**
 * Add one tag to `i18n.locales` — the one write both this section and `i18n.addLocale` make.
 *
 * The patch spreads `config().i18n` because `commitProjectConfig` merges at the TOP LEVEL only: `{
 * i18n: { locales } }` replaces the block wholesale and takes `defaultLocale` and `routing` with
 * it, so a project that declared a default would silently lose it the first time a language was
 * added.
 *
 * Refusals are notified rather than thrown: the palette reports a rejected `run` to the console and
 * nowhere else, so a thrown refusal is one the author never sees. The form refuses both of them
 * before it gets here, with the reason under the field.
 *
 * **It answers whether it wrote.** The already-declared case is decided HERE, against the raw
 * `locales` the author wrote — not against the resolved list, which unshifts a `defaultLocale` the
 * array does not hold — and `i18n.addLocale`'s report has to tell the model the same thing this
 * function told the file. A second reading of "is it declared" beside the command would be a second
 * spelling of this predicate, and the two disagreed exactly on that default: the report said
 * "already declared" for a tag this function had just written.
 *
 * @param {string} tag - A BCP 47 language tag, in any case.
 * @returns {Promise<boolean>} `true` when `project.json` was written; `false` for a refused or
 *   already-declared tag, both of which have been notified.
 * @throws {Error} Whatever `updateSiteConfig` rejects with — the caller decides where a failed
 *   write shows.
 */
export async function addProjectLocale(tag: string): Promise<boolean> {
  const canonical = canonicalizeLocale(tag);
  if (canonical === null) {
    notify.error(`"${tag}" is not a well-formed language tag.`, {
      detail:
        "Languages are BCP 47 tags — a language, optionally a script and a region: `fr`, " +
        "`pt-BR`, `zh-Hant`. Underscores and spaces are not part of the grammar.",
      source: "Languages",
    });
    return false;
  }
  if (alreadyDeclared(canonical)) {
    notify.info(`${localeLabel(canonical)} is already one of this project's languages.`, {
      source: "Languages",
    });
    return false;
  }
  await updateSiteConfig({
    i18n: { ...config().i18n, locales: [...declaredLocales(), canonical] },
  });
  return true;
}

/**
 * Why the pending tag cannot be added, or `""` when it can.
 *
 * Both refusals are stated while the author is typing rather than after the Add: a language tag is
 * the one field in this section whose value the author cannot check by looking at it, and "nothing
 * happened" is what a silently refused Add looks like.
 */
function pendingRefusal(container: HTMLElement): string {
  const tag = form(container).pending.trim();
  if (tag === "") {
    return "";
  }
  if (!isWellFormedLocale(tag)) {
    return `"${tag}" is not a well-formed language tag. Try \`fr\`, \`pt-BR\` or \`zh-Hant\`.`;
  }
  return alreadyDeclared(tag) ? `${localeLabel(tag)} is already declared.` : "";
}

/**
 * What the section shows right now.
 *
 * Read from `config()` at the moment of drawing rather than carried from the last one:
 * `projectState` is a plain module binding replaced wholesale on a project switch, and an extension
 * or the raw JSON editor can write `i18n` between two of these.
 */
function view(container: HTMLElement): LocalesView {
  const locales = declaredLocales();
  const { i18n } = config();
  const { error, pending } = form(container);
  return {
    defaultLocale: i18n?.defaultLocale ?? locales[0] ?? "",
    error,
    localeOptions: locales.map((tag) => ({ label: localeLabel(tag), value: tag })),
    locales: locales.map((tag) => ({ label: localeLabel(tag), origin: originOf(tag), tag })),
    pending,
    /* Read from the resolver the build runs, so this section never accepts a block the build
       rejects without saying so — an origin missing, malformed or shared included
       (site-architecture.md §13.8). */
    problems: resolveI18n(config()).errors.join(" "),
    refusal: pendingRefusal(container),
    routing: i18n?.routing ?? "prefix-except-default",
    routings: LOCALE_ROUTINGS.map((mode) => ({ label: mode.label, value: mode.value })),
  };
}

/** Re-read the file and the form, and let the surface reconcile. */
function refresh(container: HTMLElement): void {
  renderLocalesSurface(container, view(container), actions(container));
}

/** Add the pending tag, if it is one this project can take. */
function add(container: HTMLElement): void {
  const tag = form(container).pending.trim();
  if (tag === "" || pendingRefusal(container) !== "") {
    return;
  }
  form(container).pending = "";
  void persist(container, {
    i18n: { ...config().i18n, locales: [...declaredLocales(), canonicalizeLocale(tag)!] },
  });
}

/** Drop a language, and the block itself when it was the last one. */
function remove(container: HTMLElement, tag: string): void {
  const kept = declaredLocales().filter((declared) => declared !== tag);
  if (kept.length === 0) {
    /* The last language leaves with the block. An `i18n` holding an empty `locales` is a build
       error (`resolveI18n`: "declared with no usable locale"), so removing the last row would
       otherwise break the build of a project that is once again ordinary and monolingual. */
    void persist(container, CLEAR_I18N);
    return;
  }
  const current = config().i18n;
  /* A `defaultLocale` naming a locale that is no longer declared does not go away — `resolveI18n`
     puts it BACK at the head of the list, so deleting the default row without this would delete
     nothing and reorder the rest. */
  const orphaned =
    current?.defaultLocale !== undefined &&
    canonicalizeLocale(current.defaultLocale) === canonicalizeLocale(tag);
  const i18n: NonNullable<ProjectConfig["i18n"]> = withOrigins({ ...current }, originsWithout(tag));
  if (orphaned) {
    i18n.defaultLocale = kept[0]!;
  }
  i18n.locales = kept;
  void persist(container, { i18n });
}

/**
 * Give `tag` an origin, or take it away when the field is cleared.
 *
 * Written as typed, trimmed, rather than normalized: `resolveI18n` serializes it for the build and
 * says under the section what it refuses, and an origin rewritten on save would be an edit the
 * author did not make.
 */
function setOrigin(container: HTMLElement, tag: string, value: string): void {
  const origin = value.trim();
  const others = originsWithout(tag);
  const origins = origin === "" ? others : { ...others, [tag]: origin };
  void persist(container, { i18n: withOrigins({ ...config().i18n }, origins) });
}

/**
 * The block under `routing`, with `i18n.origins` parked or given back.
 *
 * The map is read by `origin` routing alone and is a build error under any other mode, so leaving
 * the mode takes it out of the file — kept, the next build would fail over a key the author can no
 * longer see, since the origin fields are drawn only under the mode that reads them. Returning to
 * the mode puts the parked map back when the file has none of its own.
 */
function withRouting(
  container: HTMLElement,
  routing: LocaleRouting,
): NonNullable<ProjectConfig["i18n"]> {
  const i18n = { ...config().i18n, routing };
  const state = form(container);
  if (routing !== "origin") {
    if (i18n.origins !== undefined) {
      state.parkedOrigins = i18n.origins;
    }
    return withOrigins(i18n);
  }
  if (i18n.origins !== undefined || state.parkedOrigins === undefined) {
    return i18n;
  }
  /* Only the languages still declared: one removed meanwhile has no row to clear its origin from,
     and its key would be the build's "not one of i18n.locales" with no field to answer it. */
  const declared = new Set(declaredLocales().map((tag) => canonicalizeLocale(tag)));
  const kept = Object.entries(state.parkedOrigins).filter(([key]) =>
    declared.has(canonicalizeLocale(key)),
  );
  return withOrigins(i18n, kept.length === 0 ? undefined : Object.fromEntries(kept));
}

/**
 * What the reader may do, bound to one container.
 *
 * Memoized per container so the surface is handed the same functions every time: they are read
 * once, when it mounts, and a fresh set on every refresh would be a scope write that says nothing.
 */
const bound = new WeakMap<HTMLElement, LocalesActions>();

function actions(container: HTMLElement): LocalesActions {
  let acts = bound.get(container);
  if (!acts) {
    acts = {
      add: () => {
        add(container);
      },
      chooseDefault: (value: string) => {
        void persist(container, { i18n: { ...config().i18n, defaultLocale: value } });
      },
      chooseRouting: (value: string) => {
        /* The picker's options are LOCALE_ROUTINGS, so the lookup always finds the mode; it is what
           turns the control's string back into the routing it was drawn from. */
        const routing = LOCALE_ROUTINGS.find((mode) => mode.value === value)?.value;
        if (routing === undefined) {
          return;
        }
        void persist(container, { i18n: withRouting(container, routing) });
      },
      edit: (value: string) => {
        /* Every keystroke, with no verdict check in front of it. The lit form re-rendered only when
           the refusal CHANGED, because redrawing pushed `.value` back into the field mid-word; the
           document writes the same string the field already holds and `jx-textfield` leaves the
           caret where it is, so the guard has nothing left to protect. */
        form(container).pending = value;
        refresh(container);
      },
      remove: (tag: string) => {
        remove(container, tag);
      },
      setOrigin: (tag: string, value: string) => {
        setOrigin(container, tag, value);
      },
    };
    bound.set(container, acts);
  }
  return acts;
}

/**
 * The project's languages, its default, and how a locale is spelled in a URL.
 *
 * @param {HTMLElement} container
 */
export function renderLocalesSection(container: HTMLElement): void {
  refresh(container);
}
