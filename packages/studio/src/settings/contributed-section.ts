/// <reference lib="dom" />
/**
 * Contributed settings section — the generic renderer behind `$studio.settings`
 * (specs/extensions.md §9.1). An extension's `project` class declares a settings section and this
 * module renders it over `projectConfig[key]`: layout "form" is one schema form over the whole
 * section value; layout "map" is master-detail (key list left, entry form right) for `type:
 * object`
 *
 * - `additionalProperties` sections. Persistence mirrors the content-types editor: mutate
 *   projectState.projectConfig and rewrite project.json through the platform.
 *
 * **The markup left.** The section is the `settings-contributed` surface
 * (`surfaces/settings-contributed.json`), mounted by `surfaces/settings-contributed.ts`; what is
 * here is the section itself — what an entry may be named, what reaches `project.json`, and what
 * the validator said about it. `renderContributedSection` is unchanged as a contract: the registry
 * hands a container to a `render`, and this one mounts a document into it instead of rendering
 * lit.
 *
 * **Two islands, and both are somebody else's surface.** The form is drawn from a JSON Schema by
 * `ui/schema-form.ts`, and the actions row (Test Connection, Push Schema, Open Data Grid) is
 * contributed by `panels/data-grid.ts`. The document renders a host node for each and nothing
 * inside it, announced through `onNodeCreated` (specs/studio-ui-guidelines.md §9.4), and this
 * module fills them. That is what made the two convert one at a time, and BOTH have since gone: the
 * schema form is a document of its own, so {@link paintForm} PLACES its host element, and the
 * actions row is one too, so {@link paintActions} hands the host over and the contributor MOUNTS
 * into it. The seam did not move, exactly as designed — what changed is that nothing on either side
 * of it renders a template any more.
 *
 * Two things the conversion settled, and each was a defect rather than a translation:
 *
 * - **A refused rename snaps back because the scope moves, not because a handler writes to an
 *   input.** The lit version assigned `target.value = selected` from inside the change handler. A
 *   document's binding writes only when the scope value CHANGES, and after a refusal the scope
 *   still holds the key on disk — so {@link say} states what the control now holds first, and the
 *   correction that follows is a real move.
 * - **The new-entry name lives in this module rather than in the DOM.** It always did for `Create`,
 *   but the field itself was uncontrolled, so a redraw arriving mid-typing (an extension
 *   registering, a validator returning) put the field back to empty while the module still held the
 *   text. It is one value now, and the field shows it.
 */

import { keyToLabel } from "../utils/labels";
import { isFunction, isJsonObject, isNonNullObject, isString } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import { slugifyAscii } from "@jxsuite/schema/slug";
import { getPlatform } from "../platform";
import { sayNameTaken } from "../services/name-taken";
import { commitProjectConfig } from "../tabs/project-config";
import { projectState } from "../store";
import { mountSchemaForm } from "../ui/schema-form";
import { resolveContextPointer } from "../services/context-resolver";
import { deriveSecretEnvName } from "../services/data-service";
import { validateProjectConfig } from "../services/jx-validate";
import { notify } from "../services/notify";
import { REGION_ATTR } from "../ui/regions";
import { leftoverKeys, providerForm } from "./provider-fields";
import { settingsRegion } from "./settings-workspace";
import { mountContributedSurface } from "../surfaces/settings-contributed";

import type { SectionProvider } from "@jxsuite/schema/format-registry";
import type { JsonSchema, RenderFormOptions, SchemaFormContext } from "../ui/schema-form";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import type { ResolveContextOptions } from "../services/context-resolver";
import type {
  ContributedActions,
  ContributedLayout,
  ContributedSurfaceHandle,
  ContributedView,
} from "../surfaces/settings-contributed";
import { projectConfigPath } from "../tabs/tab";

// ─── Contribution shape ───────────────────────────────────────────────────────

/** A `$studio.settings` contribution paired with the entry schema from the project fragment. */
export interface SettingsContribution {
  /** The project.json top-level property the section owns. */
  key: string;
  /** Section heading; falls back to the key. */
  title?: string | undefined;
  /** The `$studio.settings` block from the class descriptor. */
  settings: {
    layout?: ContributedLayout | undefined;
    entry?:
      | {
          ui?: RenderFormOptions["ui"];
          newEntry?: JsonObject | undefined;
          /**
           * What ONE entry of a map section is called, singular and lowercase ("content type",
           * "table"), so the column offers "New content type" rather than "New Entry", a word that
           * means a collection's item everywhere else in Studio. Defaults to "entry".
           */
          noun?: string | undefined;
          /**
           * The `newEntry` key that names a project folder ("source"). Studio makes the folder with
           * the entry, because a build refuses one that is not there.
           */
          folder?: string | undefined;
        }
      | undefined;
  };
  /** JSON Schema for one entry (map layout) or the whole section value (form layout). */
  entrySchema: JsonSchema;
  /** The enabled providers an entry may name; its form then shows the named one's own keys. */
  providers?: readonly SectionProvider[] | undefined;
}

/** Context handed to a host-provided section actions renderer. */
export interface SectionActionsContext {
  sectionKey: string;
  /** The selected entry key (map layout), or null. */
  selected: string | null;
  rerender: () => void;
}

/** Host options threaded to the schema-form context. */
export interface ContributedSectionOptions {
  /** Registered formats backing the `$formats` virtual root. */
  formats?: { name: string }[] | undefined;
  /**
   * Optional actions row rendered under the section title — the hook domain modules use to surface
   * section-scoped operations (e.g. the data surface's Test/Push actions) without the generic
   * renderer knowing any extension.
   */
  actions?: ((host: HTMLElement, ctx: SectionActionsContext) => void) | undefined;
}

// ─── Module state ─────────────────────────────────────────────────────────────

/**
 * Selected entry key per SECTION (map layout), and the two halves of the new-entry form beside it.
 *
 * Per section rather than per container, unlike `settings/defs-editor.ts`, and the reason is a
 * contract rather than an oversight: {@link selectContributedEntry} is the `settings.open {section,
 * entry}` command's writer and addresses an entry by its section key alone. A per- container
 * selection would have nothing for that command to write into.
 */
const selectedEntries = new Map<string, string | null>();
/** Sections whose new-entry form is open (map layout). */
const newEntryOpen = new Set<string>();
/** Pending new-entry names per section (map layout). */
const newEntryNames = new Map<string, string>();

/** Reset contributed-section ephemeral UI state (test hook). */
export function resetContributedSectionState(): void {
  selectedEntries.clear();
  newEntryOpen.clear();
  newEntryNames.clear();
}

/**
 * Select an entry of a map-layout section by key — the addressable form of clicking an entry row.
 *
 * Five screenshot steps used to reach these rows by typing an empty string into a hand-stamped
 * region id, carrying an `unstable` hatch whose reason was `"settings.selectEntry" has no command
 * record`. The record is `settings.open {section, entry}`: an entry is a KEY in the section's own
 * map, so naming it is naming state rather than reproducing a gesture.
 *
 * @param {string} sectionKey
 * @param {string} entryKey
 * @returns {string[] | null} `null` once selected; the section's actual entry keys when it has no
 *   such entry, so the caller's refusal can name both sides.
 */
export function selectContributedEntry(sectionKey: string, entryKey: string): string[] | null {
  const section = projectState?.projectConfig?.[sectionKey];
  const entries = isJsonObject(section) ? section : {};
  if (!Object.hasOwn(entries, entryKey)) {
    return Object.keys(entries);
  }
  selectedEntries.set(sectionKey, entryKey);
  return null;
}

// ─── Validation (§16.1 inline tier, §16.3 Problems) ───────────────────────────

/**
 * The last validator run's messages, keyed by the JSON-pointer base they were rendered under.
 *
 * `jx-validate` validates the WHOLE `project.json` against the project's generated entry document,
 * so its output has to be routed back to individual controls. Until now it was wired to exactly one
 * caller — the AI's `write_project_config` — which meant the model's edits to this file were
 * schema-checked and a human's edits through this very form were not.
 */
const diagnostics = new Map<string, Record<string, string>>();

/** Drop every cached diagnostic (test hook, and the "project closed" path). */
export function resetContributedDiagnostics(): void {
  diagnostics.clear();
}

/** {@link routeDiagnostics}' answer: per-field messages, and the ones about the record itself. */
export interface RoutedDiagnostics {
  /** The first message for each property one level under the base, keyed by property name. */
  fields: Record<string, string>;
  /** Messages whose pointer is the base itself, for the section line. */
  section: string[];
}

/**
 * Route `jx-validate` messages ("/search/index: must be string") to the field they are about.
 *
 * Only the messages one level under `base` become field errors: `/search/index` belongs to the
 * `index` control, and `/search/index/0/kind` belongs to it too — the deepest control that exists
 * on this form is the one that can be corrected. A message ABOUT the base itself has no field to
 * live at and is returned separately, for the section line.
 *
 * @param {string} base - JSON pointer of the record the form is editing, e.g. `/search`
 * @param {string[]} messages
 * @returns
 */
export function routeDiagnostics(base: string, messages: string[]): RoutedDiagnostics {
  const fields: Record<string, string> = {};
  const section: string[] = [];
  for (const message of messages) {
    const at = message.indexOf(": ");
    const pointer = at === -1 ? "" : message.slice(0, at);
    const text = at === -1 ? message : message.slice(at + 2);
    if (pointer === base) {
      section.push(text);
      continue;
    }
    if (!pointer.startsWith(`${base}/`)) {
      continue;
    }
    const [prop] = pointer.slice(base.length + 1).split("/");
    if (prop && fields[prop] === undefined) {
      fields[prop] = text;
    }
  }
  return { fields, section };
}

// ─── Persistence ──────────────────────────────────────────────────────────────

/**
 * Commit `project.json`, then say what is wrong with it.
 *
 * The write itself now belongs to `tabs/project-config.ts` — one serialisation, one error path, and
 * a transaction the author can undo. This module used to own a second writer, at
 * `JSON.stringify(config, null, "\t")`, which re-indented the whole file on any edit; and before
 * that it was `void saveProjectConfig()` at five call sites with no validation at all. §17.1 files
 * a failed config write as a Problem, because it must be fixed and it is about a named file; the
 * chokepoint files it, so a failure here only has to stop.
 *
 * **The write comes first, and the order is the honest one.** This form mutates
 * `projectState.projectConfig` in place before calling here, so the value is already live in the
 * editor and the canvas; a validator run in front of the write could not have prevented anything,
 * it would only have delayed persisting what the user can already see. This surface REPORTS. The
 * one that gates is `contexts-section.ts`, which builds a candidate map and validates it before
 * anything is applied.
 *
 * @param {string} base - JSON pointer of the record being edited, for routing field errors
 * @param {() => void} rerender
 */
async function saveProjectConfig(base: string, rerender: () => void) {
  /* Every caller reached this through `sectionValue`, which returns null without a config, so a
     project is open here; the guard only states that to the compiler. */
  const config = projectState?.projectConfig;
  if (!config) {
    return;
  }

  const commit = await commitProjectConfig();
  if (!commit.ok) {
    return;
  }

  let messages: string[] = [];
  try {
    messages = await validateProjectConfig(config);
  } catch (error) {
    /* A validator that will not compile must not be silent about it — but it is not the edit's
       fault, so it is a problem of its own rather than an error parked on the user's field. */
    notify.warn(`Could not validate ${projectConfigPath()} — ${errorMessage(error)}`, {
      key: "settings:validator",
      path: projectConfigPath(),
      source: "Settings",
      tier: "problem",
    });
    return;
  }
  diagnostics.set(base, routeDiagnostics(base, messages).fields);
  rerender();
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Apply a schema-form patch onto a record in place; `undefined` values unset the key. */
function applyPatch<V>(target: Record<string, V>, patch: Record<string, V | undefined>) {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      delete target[key];
    } else {
      target[key] = value;
    }
  }
}

/**
 * The key a typed entry name is stored under, or `""` with the reason said. Keys are ASCII: a
 * content type's is the segment of its `/content/<name>` asset mount, and the others name a table,
 * a store or a connection.
 */
function typedEntryKey(typed: string): string {
  const key = slugifyAscii(typed);
  if (key === "" && typed.trim() !== "") {
    notify.warn(`“${typed.trim()}” has no Latin letter or number, so it cannot be a name.`);
  }
  return key;
}

/**
 * Make the project folder a new entry names, with a placeholder file: Git keeps no empty folder, so
 * a bare one would be missing again on the next clone.
 */
async function ensureEntryFolder(value: string): Promise<void> {
  const folder = value.replace(/^\.\//u, "").replace(/\/+$/u, "");
  // Only a folder inside the project: never a URL, an absolute path or a climb out of it.
  if (folder === "" || folder.startsWith("/") || folder.includes(":") || folder.includes("..")) {
    return;
  }
  const platform = getPlatform();
  try {
    // A listing of a missing folder throws on one host and is empty on another.
    const entries = await platform.listDirectory(folder).catch(() => []);
    if (entries.length === 0) {
      await platform.writeFile(`${folder}/.gitkeep`, "");
    }
  } catch (error) {
    notify.warn(`Could not create the folder ${folder} — ${errorMessage(error)}`);
  }
}

/** Instantiate a newEntry template, substituting `${key}` in every string value. */
function instantiateNewEntry(template: JsonObject | undefined, key: string): JsonObject {
  if (!template) {
    return {};
  }
  const substituteObject = (value: JsonObject): JsonObject => {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = substitute(v);
    }
    return out;
  };
  const substitute = (value: JsonValue): JsonValue => {
    if (isString(value)) {
      return value.replaceAll("${key}", key);
    }
    if (Array.isArray(value)) {
      return value.map((item) => substitute(item));
    }
    if (isJsonObject(value)) {
      return substituteObject(value);
    }
    return value;
  };
  return substituteObject(template);
}

/**
 * Schema-form context resolving `#/$context/…` pointers over the live project config. When the
 * platform has a secrets surface, `commitSecret` backs the "secret" control: the VALUE goes to
 * platform.setSecrets under a derived env name; the returned NAME is what lands in project.json.
 */
function buildContext(
  sectionKey: string,
  opts: ContributedSectionOptions,
  entryKey: string | null = null,
): SchemaFormContext {
  const platform = getPlatform();
  const context: SchemaFormContext = {
    fieldKeyPrefix: `$settings.${sectionKey}`,
    resolvePointer: (pointer, scope) => {
      const resolveOpts: ResolveContextOptions = {
        projectConfig: projectState?.projectConfig ?? {},
      };
      /* The scope is the form's current value record, which is section JSON; the guard is what
         lets the compiler see that, and it also stands for the old `!== undefined` test. */
      if (isJsonObject(scope)) {
        resolveOpts.scope = scope;
      }
      if (opts.formats !== undefined) {
        resolveOpts.formats = opts.formats;
      }
      return resolveContextPointer(pointer, resolveOpts);
    },
  };
  if (isFunction(platform.setSecrets)) {
    context.commitSecret = async (key: string, value: string) => {
      const envName = deriveSecretEnvName(sectionKey, entryKey, key);
      await platform.setSecrets!({ set: { [envName]: value } });
      return envName;
    };
  }
  return context;
}

/** The section's value object in the project config, created on demand. */
function sectionValue(key: string): JsonObject | null {
  const config = projectState?.projectConfig;
  if (!config) {
    return null;
  }
  const existing = config[key];
  if (isJsonObject(existing)) {
    return existing;
  }
  const fresh: JsonObject = {};
  config[key] = fresh;
  return fresh;
}

// ─── Per-container mount ──────────────────────────────────────────────────────

/**
 * A region under the Settings home, which is where a contributed section is drawn (§17.1): its
 * entry rows and its entry editor are named under `pane.<id>/settings`, so a shot can crop one
 * without a selector.
 *
 * The home is per pane, and a renderer is handed a container and nothing else, so the base is READ
 * off the nearest region around the container, which is the home's own: the id is derived from what
 * is on screen, as every region is (`ui/regions.ts`). A container not yet in a home names the
 * primary pane's.
 *
 * @param {HTMLElement} container - The element the section was rendered into
 * @param {string} part
 * @returns {string}
 */
function sectionRegion(container: HTMLElement, part: string): string {
  const base =
    container.closest(`[${REGION_ATTR}]`)?.getAttribute(REGION_ATTR) ?? settingsRegion("primary");
  return `${base}/${part}`;
}

/** One mounted section: its document, its two island hosts, and what it was last asked to draw. */
interface SectionMount {
  /** The element the registry handed the renderer, and this record's identity. */
  container: HTMLElement;
  /** The mounted document, or `null` for the instant between creating this record and mounting. */
  handle: ContributedSurfaceHandle | null;
  contribution: SettingsContribution;
  opts: ContributedSectionOptions;
  /** Where the schema form goes, once the document has made one. */
  formHost: HTMLElement | null;
  /** Where the host's actions row goes, once the document has made one. */
  actionsHost: HTMLElement | null;
  /**
   * What the rename field holds while a rename is being decided, or `null`.
   *
   * One at a time is the whole truth of it: a `change` commits one control and the decision about
   * it is synchronous, so there is never a second control in flight. See {@link say}.
   */
  echo: string | null;
}

const mounts = new WeakMap<HTMLElement, SectionMount>();

/** Draw the section again from what the store and this module now say. */
function redraw(record: SectionMount): void {
  renderContributedSection(record.container, record.contribution, record.opts);
}

/**
 * Say what the rename field now holds, before anything is decided about it.
 *
 * This is what `live()` did for the lit template. A document's binding writes only when the SCOPE
 * value changes, and after a refusal the scope still holds the key on disk — so without this
 * nothing is written back and the refused text stays in the field.
 */
function say(record: SectionMount, value: string): void {
  record.echo = value;
  redraw(record);
}

// ─── Projection ───────────────────────────────────────────────────────────────

/** The default name for one entry of a map section, when the contribution names none. */
const DEFAULT_ENTRY_NOUN = "entry";

/** The map column's words for one entry: the four places a map section names it. */
export interface EntryWords {
  newLabel: string;
  newFieldLabel: string;
  newPlaceholder: string;
  emptyText: string;
}

/** The map column's words, from what the contribution calls one entry. */
export function entryWords(noun?: string): EntryWords {
  const word = noun?.trim().toLowerCase() || DEFAULT_ENTRY_NOUN;
  const capitalised = `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
  // "an entry", "a table": the article English reads before the word's first sound, by its letter.
  const article = /^[aeiou]/u.test(word) ? "an" : "a";
  return {
    emptyText: `Select ${article} ${word} or create one`,
    newFieldLabel: `${capitalised} name`,
    newLabel: `New ${word}`,
    newPlaceholder: `${slugifyAscii(word)}-name`,
  };
}

/** What the document draws right now, read from the store and this module's own state. */
function project(record: SectionMount): ContributedView {
  const { contribution, opts } = record;
  const sectionKey = contribution.key;
  const title = contribution.title ?? keyToLabel(sectionKey);
  const actionsState = opts.actions ? "slot" : "none";
  const editorRegion = sectionRegion(record.container, "editor");
  const words = entryWords(contribution.settings.entry?.noun);

  if ((contribution.settings.layout ?? "form") !== "map") {
    return {
      actionsState,
      editorRegion,
      editorState: "empty",
      entries: [],
      entryName: "",
      layout: "form",
      newName: "",
      newState: "closed",
      title,
      ...words,
    };
  }

  const entries = sectionValue(sectionKey) ?? {};
  const selected = selectedEntries.get(sectionKey) ?? null;
  const value = selected === null ? undefined : entries[selected];
  const editing = selected !== null && isNonNullObject(value);
  return {
    actionsState,
    editorRegion,
    editorState: editing ? "editing" : "empty",
    entries: Object.keys(entries).map((name) => ({
      key: name,
      region: sectionRegion(record.container, `entry:${name}`),
      selected: name === selected,
    })),
    entryName: record.echo ?? (editing ? selected : ""),
    layout: "map",
    newName: newEntryNames.get(sectionKey) ?? "",
    newState: newEntryOpen.has(sectionKey) ? "open" : "closed",
    title,
    ...words,
  };
}

// ─── The two islands ──────────────────────────────────────────────────────────

/**
 * Put the schema form into the node the document made for it.
 *
 * `ui/schema-form.ts` is a document too now, and a document CLEARS the host it is given — so what
 * arrives here is the form's own host element rather than a template, and this function's whole job
 * is to place it. Calling `mountSchemaForm` again with the same key updates the standing form in
 * place, which is what keeps the caret in a field across the repaint a commit provokes; a key that
 * stops being asked for is swept when its host leaves the page.
 */
function paintForm(record: SectionMount): void {
  const host = record.formHost;
  if (!host) {
    return;
  }
  const { contribution, opts } = record;
  const sectionKey = contribution.key;
  const ui = contribution.settings.entry?.ui;
  const rerender = () => redraw(record);

  const place = (form: HTMLElement) => {
    if (form.parentNode !== host) {
      host.replaceChildren(form);
    }
  };

  if ((contribution.settings.layout ?? "form") !== "map") {
    const base = `/${sectionKey}`;
    place(
      mountSchemaForm(
        `section:${sectionKey}`,
        contribution.entrySchema,
        sectionValue(sectionKey) ?? {},
        {
          context: buildContext(sectionKey, opts, null),
          errors: diagnostics.get(base) ?? {},
          onChange: (patch) => {
            const target = sectionValue(sectionKey);
            if (!target) {
              return;
            }
            applyPatch(target, patch);
            rerender();
            void saveProjectConfig(base, rerender);
          },
          rerender,
          ...(ui !== undefined && { ui }),
        },
      ),
    );
    return;
  }

  const entries = sectionValue(sectionKey) ?? {};
  const selected = selectedEntries.get(sectionKey) ?? null;
  const value = selected === null ? undefined : entries[selected];
  if (selected === null || !isNonNullObject(value)) {
    host.replaceChildren();
    return;
  }
  /* SAFETY: a map section's entries are objects by the section schema (`additionalProperties`
     of type object), and the check above admits only objects; an array entry is malformed config
     the form still treats as the record it should be, reading and writing named members. */
  const entry = value as JsonObject;
  const base = `/${sectionKey}/${selected}`;
  const { providers = [] } = contribution;
  const form = providerForm(contribution.entrySchema, ui ?? {}, providers, entry.provider);
  place(
    mountSchemaForm(`section:${sectionKey}:${selected}`, form.schema, entry, {
      context: buildContext(sectionKey, opts, selected),
      errors: diagnostics.get(base) ?? {},
      onChange: (patch) => {
        if ("provider" in patch) {
          const { entrySchema } = contribution;
          for (const key of leftoverKeys(entry, patch.provider, entrySchema, providers)) {
            delete entry[key];
          }
        }
        applyPatch(entry, patch);
        rerender();
        void saveProjectConfig(base, rerender);
      },
      rerender,
      ui: form.ui,
    }),
  );
}

/** Draw the host's actions row into the node the document made for it. */
function paintActions(record: SectionMount): void {
  const host = record.actionsHost;
  const { actions } = record.opts;
  if (!host) {
    return;
  }
  if (!actions) {
    host.replaceChildren();
    return;
  }
  const sectionKey = record.contribution.key;
  const selected =
    (record.contribution.settings.layout ?? "form") === "map"
      ? (selectedEntries.get(sectionKey) ?? null)
      : null;
  actions(host, { rerender: () => redraw(record), sectionKey, selected });
}

// ─── What the reader can do ───────────────────────────────────────────────────

/**
 * The handlers the document calls. Each reads the container's record at call time rather than
 * closing over a contribution: the registry may hand the same container a fresh contribution when
 * an extension re-registers, and a handler that had captured the old one would write to the wrong
 * section.
 */
function actionsFor(record: SectionMount): ContributedActions {
  /** A write went through: forget the echo, redraw from the file, and commit it. */
  const done = (base: string): void => {
    record.echo = null;
    redraw(record);
    void saveProjectConfig(base, () => redraw(record));
  };
  /** The write was refused: forget the echo, so the field shows the file again. */
  const refuse = (): void => {
    record.echo = null;
    redraw(record);
  };
  /** The section this record is currently drawing. Read per call, never captured. */
  const keyOf = (): string => record.contribution.key;

  return {
    cancelNew() {
      newEntryOpen.delete(keyOf());
      newEntryNames.delete(keyOf());
      redraw(record);
    },
    cancelRename(held) {
      /* The held value comes in because the scope may already agree with the file: nothing was
         committed, so `entryName` still says what is on disk, and a redraw alone would be an equal
         write the binding skips — leaving the abandoned text in the field. Saying what the control
         holds first makes the snap-back a real move. */
      say(record, held);
      refuse();
    },
    createNew() {
      const sectionKey = keyOf();
      const slug = typedEntryKey(newEntryNames.get(sectionKey) ?? "");
      const target = sectionValue(sectionKey);
      if (!slug || !target) {
        return;
      }
      if (Object.hasOwn(target, slug)) {
        sayNameTaken(slug);
        return;
      }
      const { providers, settings } = record.contribution;
      const entry = instantiateNewEntry(settings.entry?.newEntry, slug);
      const [first] = providers ?? [];
      // Started on a provider, so the form opens on the fields a connection needs.
      if (first && !entry.provider) {
        entry.provider = first.provider;
      }
      target[slug] = entry;
      selectedEntries.set(sectionKey, slug);
      newEntryOpen.delete(sectionKey);
      newEntryNames.delete(sectionKey);
      const folderKey = settings.entry?.folder;
      const folder = folderKey ? entry[folderKey] : undefined;
      if (isString(folder)) {
        // The folder first: the commit that follows can start a build that reads it.
        void ensureEntryFolder(folder).then(() => done(`/${sectionKey}`));
      } else {
        done(`/${sectionKey}`);
      }
    },
    editNew(value) {
      newEntryNames.set(keyOf(), value);
      redraw(record);
    },
    openNew() {
      newEntryOpen.add(keyOf());
      redraw(record);
    },
    removeEntry() {
      const sectionKey = keyOf();
      const selected = selectedEntries.get(sectionKey) ?? null;
      const target = sectionValue(sectionKey);
      if (!selected || !target?.[selected]) {
        return;
      }
      delete target[selected];
      selectedEntries.set(sectionKey, null);
      done(`/${sectionKey}`);
    },
    renameEntry(value) {
      say(record, value);
      const sectionKey = keyOf();
      const selected = selectedEntries.get(sectionKey) ?? null;
      const target = sectionValue(sectionKey);
      const slug = typedEntryKey(value);
      if (!selected || !target || !slug || slug === selected) {
        refuse();
        return;
      }
      if (Object.hasOwn(target, slug)) {
        sayNameTaken(slug);
        refuse();
        return;
      }
      // Rebuild the map to preserve entry order under the new key
      const next: JsonObject = {};
      for (const [k, v] of Object.entries(target)) {
        next[k === selected ? slug : k] = v;
        delete target[k];
      }
      Object.assign(target, next);
      selectedEntries.set(sectionKey, slug);
      done(`/${sectionKey}`);
    },
    select(name) {
      selectedEntries.set(keyOf(), name);
      record.echo = null;
      redraw(record);
    },
  };
}

// ─── Render ───────────────────────────────────────────────────────────────────

/**
 * Render a contributed settings section into the settings document's content area.
 *
 * @param {HTMLElement} container
 * @param {SettingsContribution} contribution
 * @param {ContributedSectionOptions} [opts]
 */
export function renderContributedSection(
  container: HTMLElement,
  contribution: SettingsContribution,
  opts: ContributedSectionOptions = {},
) {
  let record = mounts.get(container);
  if (record) {
    record.contribution = contribution;
    record.opts = opts;
  }
  let handle = record?.handle ?? null;
  if (!record || !handle?.attached()) {
    handle?.dispose();
    const fresh: SectionMount = {
      actionsHost: null,
      container,
      contribution,
      echo: null,
      formHost: null,
      handle: null,
      opts,
    };
    mounts.set(container, fresh);
    handle = mountContributedSurface(container, actionsFor(fresh), {
      actionsSlot: (host) => {
        fresh.actionsHost = host;
        paintActions(fresh);
      },
      formSlot: (host) => {
        fresh.formHost = host;
        paintForm(fresh);
      },
    });
    fresh.handle = handle;
    record = fresh;
  }
  handle.update(project(record));
  paintActions(record);
  paintForm(record);
}
