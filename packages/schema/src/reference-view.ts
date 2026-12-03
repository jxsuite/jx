/**
 * Reference view: the content entries a connection-backed section points at, as plain JSON.
 *
 * A table field whose schema is `{ "$ref": "#/content/authors" }` stores an entry id. Content lives
 * at build/dev time and a deployed worker has no content directory, so the host hands the data
 * mount the referenced entries as a `ReferenceView` (`references` mount option, specs/extensions.md
 * §11). Both hosts and the node-side table resolution project through this one module, so a baked
 * page and a live fetch return the same object (specs/relationships.md §2).
 *
 * Pure: no node imports, so the connector (which runs on Workers) can import it.
 *
 * @module @jxsuite/schema/reference-view
 * @docs framework/site/relationships
 */

import { relationshipRefSchema } from "../defs/field-schema.schema.ts";
import { isJsonObject, isString } from "./guards.ts";
import { resolveI18n } from "./locale.ts";
import type { ProjectSectionData } from "./format-registry.ts";
import type {
  ContentFieldValue,
  ContentLoaderEntry,
  JsonValue,
  JxDocumentValue,
  ProjectConfig,
} from "../types.ts";

/** Parsed relationship-ref target: `#/<sectionKey>/<entryName>`. */
export interface RefTarget {
  section: string;
  name: string;
}

/** A referenced entry as the data mount hands it back: its id and frontmatter, nothing else. */
export interface ReferencedEntry {
  id: string;
  data: Record<string, ContentFieldValue | undefined>;
}

/** Referenced entries by section, then by entry name (the content type). */
export type ReferenceView = Record<string, Record<string, ReferencedEntry[]>>;

/** The loaded sections a view is built from: a host's `projectData` results by section key. */
export type LoadedSections = Readonly<Record<string, ProjectSectionData | undefined>>;

const POINTER_PATTERN = new RegExp(relationshipRefSchema.properties.$ref.pattern);

/**
 * Parse a relationship pointer with the grammar the core schema publishes.
 *
 * @param {JsonValue | undefined} pointer
 * @returns {RefTarget | null} The target, or null when the value is not a relationship pointer
 */
export function parseRelationshipPointer(pointer: JsonValue | undefined): RefTarget | null {
  if (!isString(pointer) || !POINTER_PATTERN.test(pointer)) {
    return null;
  }
  const [section = "", name = ""] = pointer.slice(2).split("/");
  return { name, section };
}

/**
 * Every relationship target a section value names, in first-seen order, each once. Walks plain
 * objects and arrays, so to-one (`$ref`) and to-many (`items.$ref`) pointers both count.
 *
 * @param {JxDocumentValue | undefined} sectionValue
 * @returns {RefTarget[]}
 */
export function relationshipTargets(sectionValue: JxDocumentValue | undefined): RefTarget[] {
  const found = new Map<string, RefTarget>();
  const walk = (value: JxDocumentValue | undefined): void => {
    if (Array.isArray(value)) {
      for (const item of value) {
        walk(item);
      }
      return;
    }
    if (!isJsonObject(value)) {
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      const target = key === "$ref" ? parseRelationshipPointer(child) : null;
      if (target) {
        found.set(`${target.section}/${target.name}`, target);
      } else {
        walk(child);
      }
    }
  };
  walk(sectionValue);
  return [...found.values()];
}

/** Whether a value is entry-shaped: a string `id` and an object `data`. */
function isLoadedEntry(
  value: ContentFieldValue | JxDocumentValue | undefined,
): value is ContentLoaderEntry {
  return isJsonObject(value) && isString(value.id) && isJsonObject(value.data);
}

/** The entries a loaded section holds under `name`, when that is an array of entry-shaped items. */
function entriesOf(
  section: ProjectSectionData | undefined,
  name: string,
): ContentLoaderEntry[] | undefined {
  const items = section instanceof Map ? section.get(name) : undefined;
  const found = items ?? (isJsonObject(section) ? section[name] : undefined);
  return Array.isArray(found) && found.every((item) => isLoadedEntry(item)) ? found : undefined;
}

/** A nested entry (or an array element that is one) collapses to its id. */
function collapse(value: ContentFieldValue | undefined): ContentFieldValue | undefined {
  if (isLoadedEntry(value)) {
    return value.id;
  }
  return Array.isArray(value) ? value.map((el) => (isLoadedEntry(el) ? el.id : el)) : value;
}

/**
 * Build the view for the given targets from the loaded sections (`section → name → entries`, a
 * `Map` or a record). A target qualifies only when it loaded as an array of entry-shaped items; an
 * empty array qualifies, so a loaded type with no entries is `[]` and not absent. One entry is kept
 * per id: the default locale's translation, else the first. Nested references collapse to ids, so
 * the view is acyclic.
 *
 * @param {RefTarget[]} targets
 * @param {LoadedSections} loaded
 * @param {{ i18n?: ProjectConfig["i18n"] } | null} [projectConfig]
 * @returns {ReferenceView}
 */
export function buildReferenceView(
  targets: RefTarget[],
  loaded: LoadedSections,
  projectConfig?: { i18n?: ProjectConfig["i18n"] | undefined } | null,
) {
  const defaultLocale = resolveI18n(projectConfig?.i18n ? { i18n: projectConfig.i18n } : {}).i18n
    ?.defaultLocale;
  const view: ReferenceView = {};
  for (const { section, name } of targets) {
    const items = entriesOf(loaded[section], name);
    if (!items) {
      continue;
    }
    const kept = new Map<string, ContentLoaderEntry>();
    for (const item of items) {
      const current = kept.get(item.id);
      const preferred =
        item._meta?.locale === defaultLocale && current?._meta?.locale !== defaultLocale;
      if (!current || preferred) {
        kept.set(item.id, item);
      }
    }
    (view[section] ??= {})[name] = [...kept.values()].map((item) => ({
      data: Object.fromEntries(Object.entries(item.data).map(([k, v]) => [k, collapse(v)])),
      id: item.id,
    }));
  }
  return view;
}

/**
 * Find a referenced entry by id.
 *
 * @param {ReferenceView} view
 * @param {RefTarget} target
 * @param {string} id
 * @returns {ReferencedEntry | undefined}
 */
export function findReferencedEntry(
  view: ReferenceView,
  target: RefTarget,
  id: string,
): ReferencedEntry | undefined {
  return view[target.section]?.[target.name]?.find((entry) => entry.id === id);
}
