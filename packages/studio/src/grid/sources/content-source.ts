/**
 * Frontmatter-file grid sources — content collections and the pages tree.
 *
 * One row per entry file: rows load by enumerating a directory and parsing each file through the
 * format registry (same path the editor tabs use); cells are the entry frontmatter. Commit is
 * per-row with the same guards a tab save gets: a stale-on-disk check against the load-time text,
 * and a skip when the file is open in a dirty tab (a clean open tab reloads after the write).
 * Frontmatter re-serializes through the format's roundtrip capability — the same lossy-YAML
 * semantics as saving a single tab. Inserts write a new file from the required Path cell; deletes
 * remove files (never while a tab is open on them). A `.json` file holding an array is many entries,
 * so it is no row.
 *
 * Collections type their columns from the content-type schema (plus inferred extras found in the
 * data); the pages grid is fully inference-driven.
 *
 * **A collection listing obeys the hold perspective (site-architecture.md §7.6).**
 * `content/hold-state.ts` owns both the one flag and the reading of a project's rules, and this
 * source calls it rather than reading fields itself, which is what makes "including held entries"
 * mean the same thing here as it does on the tab chip. It can, because that module does not import
 * the richer `content/entry-model.ts`, which asks THIS file where a collection's entries live, so
 * an edge back to it would be the cycle `import/no-cycle` rejects.
 */
import { projectConfigPath } from "../../tabs/tab";
import { getPlatform } from "../../platform";
import { projectState, requireProjectState } from "../../store";
import { moveRecentFiles } from "../../recent-projects";
import { workspace } from "../../workspace/workspace";
import { applyHoldFilter, holdSwitch, includingHeld } from "../../content/hold-state";
import type { HoldBearer } from "../../content/hold-state";
import { getGridController } from "../grid-controller";
import { markLocalMutation, markLocalWrite } from "../../files/fs-events";
import { isCollabPath } from "../../collab/collab-state";
import {
  defaultContentFormat,
  documentExtensions,
  formatByExtension,
  formatByName,
  formatForPath,
  formatSerialize,
  loadFormats,
} from "../../format/format-host";
import { parseSourceForPath } from "../../files/file-ops";
import { collectionForDirectory } from "../../content/collection-match";
import { collectionSourceFile } from "../../content/content-collections";
import { fileRecordIds as recordIdsOf } from "../../content/file-record-ids";
import { LOCALE_PLACEHOLDER } from "../../canvas/asset-resolve";
import { columnsFromSchema, inferColumnsFromRows } from "../schema-columns";
import { makeGridTabId } from "../grid-source";
import type {
  CommitResult,
  GridCellValue,
  GridColumn,
  GridEditBatch,
  GridRow,
  GridRowsResult,
  GridSource,
} from "../grid-source";
import type { ContentSectionEntry } from "../../types";
import type { EntryFields } from "../../content/entry-fields";
import type { JxDocumentValue, JxMutableNode } from "@jxsuite/schema/types";
import { errorMessage } from "@jxsuite/schema/parse";
import { isJsonPrimitive, isNonNullObject, isString } from "@jxsuite/schema/guards";
import { parseJsonDocument, serializeJson } from "@jxsuite/schema/json-layout";
import type { JsonLayout } from "@jxsuite/schema/json-layout";
import { notify } from "../../services/notify";
import { localeOfPath, resolveI18n } from "@jxsuite/schema/locale";

/** The synthetic identity column: the entry's project path. Editable only on pending inserts. */
export const PATH_FIELD = "__path";

interface EntryRecord {
  frontmatter: EntryFields;
  document: JxMutableNode;
  rawText: string;
  formatName: string;
  /** The layout a JSON entry was read in, which its save writes it back in. */
  layout?: JsonLayout;
}

/** The format name a JSON entry is recorded under: no format class claims `.json`. */
const JSON_FORMAT = "json";

/** Whether a path is a JSON entry, which is read as a document and not through a format class. */
function isJsonPath(path: string): boolean {
  return path.endsWith(".json");
}

/** A JSON entry's own keys: the document minus its `$`-prefixed ones. */
function jsonFields(document: EntryFields): EntryFields {
  const fields: EntryFields = {};
  for (const [key, value] of Object.entries(document)) {
    if (!key.startsWith("$")) {
      fields[key] = value;
    }
  }
  return fields;
}

/**
 * Read one entry file. A `.json` entry IS its document, parsed with its layout so a save can keep
 * it; anything else goes through the format registry, the path the editor tabs use.
 */
async function readEntryRecord(path: string, text: string): Promise<EntryRecord> {
  if (isJsonPath(path)) {
    const parsed = parseJsonDocument(text);
    return {
      document: parsed.document,
      formatName: JSON_FORMAT,
      frontmatter: jsonFields(parsed.document),
      layout: parsed.layout,
      rawText: text,
    };
  }
  const parsed = await parseSourceForPath(path, text);
  return {
    document: parsed.document,
    formatName: parsed.format.name,
    frontmatter: parsed.frontmatter,
    rawText: text,
  };
}

/** An entry the source could not read, and why. */
export interface UnreadableEntry {
  path: string;
  error: string;
}

/**
 * Write one entry with its fields changed, keeping what the change does not touch, and answer the
 * record as it now stands. `change` is given every field and answers the ones to keep.
 */
async function saveEntry(
  path: string,
  entry: EntryRecord,
  change: (fields: EntryFields) => EntryFields,
): Promise<EntryRecord> {
  const platform = getPlatform();
  if (entry.formatName === JSON_FORMAT) {
    // A JSON entry is its document, and the file keeps its layout.
    const next = change(entry.document);
    const text = serializeJson(next, entry.layout ?? null);
    markLocalWrite(path, text);
    await platform.writeFile(path, text);
    return { ...entry, document: next, frontmatter: jsonFields(next), rawText: text };
  }
  const frontmatter = change(entry.frontmatter);
  const doc = entry.document;
  const fullDoc = { ...frontmatter, ...doc, children: doc.children ?? [] };
  // The entry's own text, so only the changed keys are re-spelled.
  const text = await formatSerialize(entry.formatName, fullDoc, {
    mode: "roundtrip",
    source: entry.rawText,
  });
  markLocalWrite(path, text);
  await platform.writeFile(path, text);
  return { ...entry, frontmatter, rawText: text };
}

/**
 * Write a text edit in place of a re-serialization, when the edited text reads back as exactly the
 * changed fields. It keeps what a serializer cannot: a renamed key's place and its comments.
 */
async function saveRespelled(
  path: string,
  entry: EntryRecord,
  change: (fields: EntryFields) => EntryFields,
  respell?: (text: string) => string,
): Promise<boolean> {
  if (!respell || entry.formatName === JSON_FORMAT) {
    return false;
  }
  const text = respell(entry.rawText);
  const read = await readEntryRecord(path, text);
  if (JSON.stringify(read.frontmatter) !== JSON.stringify(change(entry.frontmatter))) {
    return false;
  }
  markLocalWrite(path, text);
  await getPlatform().writeFile(path, text);
  return true;
}

/**
 * Change the fields of one entry file from outside a grid: a field renamed across a collection, a
 * reference that follows a renamed entry. Refuses an entry open with unsaved changes, and reloads a
 * clean open tab. Refuses one that is being co-edited.
 */
export async function rewriteEntryFields(
  path: string,
  change: (fields: EntryFields) => EntryFields,
  respell?: (text: string) => string,
): Promise<void> {
  const openTab = openTabFor(path);
  if (openTab?.doc.dirty) {
    throw new Error("Open in a tab with unsaved changes");
  }
  // The shared document would write its own copy back over the file.
  if (isCollabPath(path)) {
    throw new Error("Open with collaborators");
  }
  await loadFormats().catch(() => {});
  const entry = await readEntryRecord(path, await getPlatform().readFile(path));
  if (!(await saveRespelled(path, entry, change, respell))) {
    await saveEntry(path, entry, change);
  }
  if (openTab) {
    // Dynamic import: files.ts imports the grid modules, so a static one would be a cycle.
    const { reloadFileInTab } = await import("../../files/files");
    await reloadFileInTab(path);
  }
}

/** A collection's grid source, which also says which of its entries it could not read. */
export interface CollectionSource extends GridSource {
  /** The entries the last load left out because they would not parse. */
  unreadable: () => readonly UnreadableEntry[];
}

interface CollectionInfo {
  name: string;
  def: ContentSectionEntry;
  dir: string;
  /** The extension a new entry gets. */
  ext: string;
  /** Every extension an entry file may have: more than one only when no format is named. */
  exts: string[];
}

/** The open project's `content` section (collection name → entry), or an empty one. */
function contentSection(): Record<string, ContentSectionEntry> {
  /* SAFETY: `content` is the parser extension's section — collection name → entry object, its
     project fragment schema the source of truth. `ContentSectionEntry` names only the fields Studio
     reads, every one optional, and both readers below test `source` before using it. */
  return (projectState?.projectConfig?.content ?? {}) as Record<string, ContentSectionEntry>;
}

/** Resolve a content type's definition, source dir, and entry extension from project config. */
export function collectionInfo(typeName: string): CollectionInfo | null {
  const def = contentSection()[typeName];
  // Entries in an external store are not files this grid can read or write.
  if (!def?.source || def.store !== undefined) {
    return null;
  }
  const dir = def.source.replace(/^\.\//, "").replace(/\/$/, "");
  const ext =
    def.format === "json"
      ? ".json"
      : (formatByName(def.format)?.extensions[0] ??
        defaultContentFormat()?.extensions[0] ??
        ".json");
  // With no format the build reads each file by its own extension (site-architecture.md §6). A
  // Format that cannot write a document holds many records in a file (CSV): deleting its row would
  // Delete them all, so those files are not rows here. A `.json` array holds many too, which its
  // Extension cannot show, so the load drops it.
  const documents = documentExtensions("content").filter((e) => formatByExtension(e, "serialize"));
  const exts = def.format ? [ext] : [...new Set([ext, ".json", ...documents])];
  return { def, dir, ext, exts, name: typeName };
}

/** Directory-backed collections in the project (for "Edit collection in Grid" affordances). */
export function collectionDirs(): { name: string; dir: string }[] {
  return Object.entries(contentSection())
    .filter(([, def]) => {
      if (def.store !== undefined) {
        return false;
      }
      const source = def.source?.replace(/^\.\//, "") ?? "";
      return source !== "" && !/\.[a-z0-9]+$/i.test(source);
    })
    .map(([name, def]) => ({ dir: def.source!.replace(/^\.\//, "").replace(/\/$/, ""), name }));
}

/** Recursively list entry files under a dir matching any of the extensions. */
async function listEntryFiles(dir: string, exts: string[]): Promise<string[]> {
  const platform = getPlatform();
  const results: string[] = [];
  const walk = async (current: string) => {
    let children;
    try {
      children = await platform.listDirectory(current);
    } catch {
      return; // Missing/unreadable directory — an empty source, not an error.
    }
    for (const entry of children) {
      if (entry.type === "directory") {
        await walk(entry.path);
      } else if (exts.some((ext) => entry.path.endsWith(ext))) {
        results.push(entry.path);
      }
    }
  };
  await walk(dir);
  return results.toSorted();
}

/**
 * The real directories a collection's entries live in.
 *
 * A plain source is its one directory. A localized source (`content/exhibitions/{locale}`) is one
 * directory per language, and the literal path with the placeholder is a directory nobody has:
 * listing it is a 500 from the dev server and an empty collection on screen. So the placeholder's
 * parent is listed, and each subdirectory is kept when the one collection matcher
 * (`content/collection-match.ts`) says that directory IS this collection's, which is what keeps an
 * undeclared language or a co-located `images/` folder out.
 */
export async function collectionSourceDirs(info: { dir: string; name: string }): Promise<string[]> {
  const cut = info.dir.indexOf(LOCALE_PLACEHOLDER);
  if (cut === -1) {
    return [info.dir];
  }
  const head = info.dir.slice(0, cut).replace(/\/$/, "");
  const tail = info.dir.slice(cut + LOCALE_PLACEHOLDER.length);
  let children;
  try {
    children = await getPlatform().listDirectory(head);
  } catch {
    return []; // No parent directory yet: a localized collection with no entries in any language.
  }
  return children
    .filter((entry) => entry.type === "directory")
    .map((entry) => `${entry.path}${tail}`.replace(/\/$/, ""))
    .filter((dir) => collectionForDirectory(dir)?.name === info.name)
    .toSorted();
}

/** Every entry file of a collection, across all of its directories. */
async function listCollectionFiles(info: CollectionInfo): Promise<string[]> {
  const dirs = await collectionSourceDirs(info);
  const lists = await Promise.all(dirs.map((dir) => listEntryFiles(dir, info.exts)));
  return lists.flat().toSorted();
}

/**
 * Every entry of a collection with the fields it holds: one per file, or one per record of a
 * file-backed collection, which is then named by `label`. An unreadable file is left out.
 */
export async function readCollectionEntries(
  typeName: string,
  onUnreadable?: (path: string) => void,
): Promise<{ path: string; fields: EntryFields; label?: string }[]> {
  await loadFormats().catch(() => {}); // Extension resolution needs the format registry.
  const info = collectionInfo(typeName);
  if (!info) {
    return [];
  }
  const platform = getPlatform();
  const file = collectionSourceFile(typeName);
  if (file !== null) {
    // Dynamic: the record reader imports the entry model, which imports this module.
    const { fileRecords, recordKey } = await import("../../content/file-records");
    const text = await platform.readFile(file).catch(() => "");
    return (fileRecords(file, text, info.def.schema) ?? []).map((record) => ({
      fields: record.fields,
      label: record.title,
      path: recordKey(file, record.index),
    }));
  }
  const entries = await mapLimit(await listCollectionFiles(info), 32, async (path) => {
    try {
      const record = await readEntryRecord(path, await platform.readFile(path));
      return { fields: record.frontmatter, path };
    } catch {
      onUnreadable?.(path);
      return null;
    }
  });
  return entries.filter((entry) => entry !== null);
}

/**
 * The ids of a file-backed collection's records (`content/file-records.ts`), or `null` when the
 * source is a directory. A source that names a file is read, never listed: listing a CSV as a
 * directory is a 500 from the dev server and a collection of no entries on screen.
 */
async function fileRecordIds(info: CollectionInfo): Promise<string[] | null> {
  const file = collectionSourceFile(info.name);
  if (file === null) {
    return null;
  }
  let text: string;
  try {
    text = await getPlatform().readFile(file);
  } catch {
    return []; // A source file not written yet: an empty collection.
  }
  return recordIdsOf(file, text, info.def.idField);
}

/**
 * Entry ids of a collection (file stems, or a file-backed collection's record ids), used by
 * relationship cell editors.
 */
export async function listCollectionEntryIds(typeName: string): Promise<string[]> {
  await loadFormats().catch(() => {}); // Extension resolution needs the format registry.
  const info = collectionInfo(typeName);
  if (!info) {
    return [];
  }
  const recordIds = await fileRecordIds(info);
  if (recordIds !== null) {
    return recordIds;
  }
  const files = await listCollectionFiles(info);
  return files.map((path) => {
    const base = path.split("/").pop() ?? path;
    const ext = info.exts.find((candidate) => base.endsWith(candidate)) ?? info.ext;
    return base.slice(0, base.length - ext.length);
  });
}

/**
 * The language each entry of a collection is written in, one per entry in the order
 * {@link listCollectionEntryIds} lists them, `null` for an entry in no locale folder; used by the
 * Site panel's counts, which count under the working language (studio.md §20.6).
 *
 * A file-backed collection's records are rows of one file, which no locale folder holds, so each is
 * `null`: listed under every language, as an unlocalized collection's entries are.
 */
export async function listCollectionEntryLocales(typeName: string): Promise<(string | null)[]> {
  await loadFormats().catch(() => {}); // Extension resolution needs the format registry.
  const info = collectionInfo(typeName);
  if (!info) {
    return [];
  }
  const recordIds = await fileRecordIds(info);
  if (recordIds !== null) {
    return recordIds.map(() => null);
  }
  const { i18n } = resolveI18n(projectState?.projectConfig ?? {});
  const files = await listCollectionFiles(info);
  return files.map((path) => localeOfPath(path, i18n));
}

/** Bounded-concurrency map that preserves item order. */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Frontmatter value → grid cell value. Nested objects surface as read-only JSON text. */
function toCellValue(value: JxDocumentValue | undefined): GridCellValue {
  if (value === undefined) {
    return null;
  }
  if (isJsonPrimitive(value)) {
    return value;
  }
  if (Array.isArray(value) && value.every((v) => !isNonNullObject(v))) {
    return value.map(String);
  }
  return JSON.stringify(value);
}

/** A tab open on this path, if any (workspace tabs key by id = path). */
function openTabFor(path: string) {
  for (const tab of workspace.tabs.values()) {
    if (tab.documentPath === path) {
      return tab;
    }
  }
  return null;
}

/** Whether every sampled value for a field was a genuine string (vs. stringified objects). */
function extraRowsAreStrings(rows: Record<string, GridCellValue>[], field: string): boolean {
  return rows.every((row) => {
    const value = row[field];
    return !isString(value) || (!value.startsWith("{") && !value.startsWith("["));
  });
}

interface EntryFileSourceOptions {
  id: string;
  label: string;
  /** List the entry file paths (called on every (re)load). */
  list: () => Promise<string[]>;
  /** Schema driving typed columns; null/undefined → columns are fully inferred. */
  schema: () => ContentSectionEntry["schema"] | null | undefined;
  /** Normalize a Path-cell value into a full project path for inserts. */
  resolveInsertPath: (raw: string) => string;
  /** Format used to serialize a NEW entry at this path; null blocks the insert. */
  insertFormatName: (path: string) => string | null;
  /** Inferred columns to front-load, in order (e.g. title/description for pages). */
  priorityFields?: string[];
  /**
   * The collection's definition, when this listing is subject to the hold perspective
   * (site-architecture.md §7.6). Collections are and the pages tree is not: `hold` rules are
   * written on a content type, and a page belongs to none.
   */
  holdDef?: () => HoldBearer | null | undefined;
}

/**
 * The live sources that obey the hold perspective.
 *
 * A `WeakSet` of the source objects rather than a list of tab-id prefixes: whether a listing is
 * filtered is decided by one `holdDef` in this file, and re-deriving it from `"grid://collection/"`
 * in {@link reloadHoldAwareGrids} would be a second answer free to drift. Membership is added by the
 * engine off that same option, so the two cannot disagree. Weak, so a closed tab's source is
 * collectable.
 */
const holdAwareSources = new WeakSet<GridSource>();

/**
 * Reload every open grid whose rows depend on the hold perspective.
 *
 * The perspective is a flag, and a grid holds its rows in controller state that was loaded once —
 * so `content.setIncludeHeld` changing the flag has to say so. `load()` (not `refresh()`) is the
 * right verb: it re-pulls columns and rows and leaves the edit buffer alone, whereas `refresh()`
 * would stop to ask an author with pending edits whether to discard them, which is not a question a
 * change of perspective should provoke.
 */
export async function reloadHoldAwareGrids(): Promise<void> {
  const reloads: Promise<void>[] = [];
  for (const tab of workspace.tabs.values()) {
    const controller = getGridController(tab);
    if (controller && holdAwareSources.has(controller.source)) {
      reloads.push(controller.load());
    }
  }
  await Promise.all(reloads);
}

/**
 * Raise the one Problem naming every entry a source could not read. Keyed by the source, so the two
 * surfaces over one collection (its grid and the Content home) file one row, and a clean reload
 * leaves it to be dismissed rather than re-raising it.
 */
function reportUnreadable(sourceId: string, failed: readonly UnreadableEntry[]): void {
  const [first] = failed;
  if (!first) {
    return;
  }
  notify.error(
    `Could not read ${failed.length} ${failed.length === 1 ? "entry" : "entries"} of ${sourceId}.`,
    {
      detail: failed.map((entry) => `${entry.path} — ${entry.error}`).join("\n"),
      key: `grid.unreadable:${sourceId}`,
      path: first.path,
      source: "Data",
      tier: "problem",
    },
  );
}

/** Shared engine for frontmatter-file sources (collections, pages). */
function createEntryFileSource(opts: EntryFileSourceOptions): CollectionSource {
  const source = buildEntryFileSource(opts);
  if (opts.holdDef) {
    holdAwareSources.add(source);
  }
  return source;
}

function buildEntryFileSource(opts: EntryFileSourceOptions): CollectionSource {
  const entries = new Map<string, EntryRecord>();
  let unreadable: UnreadableEntry[] = [];
  let loadPromise: Promise<void> | null = null;
  let columnsCache: GridColumn[] | null = null;

  const load = (force = false): Promise<void> => {
    if (!force && loadPromise) {
      return loadPromise;
    }
    loadPromise = (async () => {
      await loadFormats().catch(() => {}); // Extension resolution needs the format registry.
      const platform = getPlatform();
      const files = await opts.list();
      entries.clear();
      columnsCache = null;
      /*
       * Read concurrently, INSERT IN ORDER.
       *
       * `entries` is a Map and the grid renders it in insertion order, so setting it from inside
       * the worker made row order the order the reads happened to FINISH in — which is a race
       * between two `platform.readFile` calls, not a property of the collection. The two posts in
       * the `first-collection` fixture swapped places between runs, and that alone rewrote
       * `blog-grid.png` in 3 of the 21 images the screenshot lane pushed over 24 commits.
       *
       * `mapLimit` already documents that it preserves item order; the fix is to USE its result
       * rather than to mutate shared state from inside it. The concurrency is worth keeping — a
       * collection is a directory of files and reading it many at a time is why the grid opens
       * quickly. Thirty-two rather than eight because the reads a tick issues together are what
       * the cloud adapter coalesces into one batch request (specs/desktop.md §10.1): eight wide,
       * a hundred-entry collection was thirteen sequential round trips; thirty-two wide, the
       * first batch carries a third of it.
       */
      const failed: UnreadableEntry[] = [];
      const loaded = await mapLimit(files, 32, async (path): Promise<EntryRecord | null> => {
        try {
          const record = await readEntryRecord(path, await platform.readFile(path));
          // The build makes each item of a JSON array its own entry, so a row for the file would
          // Delete or rewrite them all. It read correctly, so it is not reported either.
          return Array.isArray(record.document) ? null : record;
        } catch (error) {
          // An unparseable entry is left out rather than failing the whole grid, and SAID: a
          // Collection that lists fewer entries than it holds, silently, is the lie §16 ends.
          failed.push({ error: errorMessage(error), path });
          return null;
        }
      });
      for (const [index, path] of files.entries()) {
        const record = loaded[index];
        if (record) {
          entries.set(path, record);
        }
      }
      unreadable = failed.toSorted((a, b) => a.path.localeCompare(b.path));
      reportUnreadable(opts.id, unreadable);
    })();
    return loadPromise;
  };

  const buildColumns = (): GridColumn[] => {
    if (columnsCache) {
      return columnsCache;
    }
    const pathColumn: GridColumn = {
      editable: false,
      field: PATH_FIELD,
      insertOnly: true,
      kind: "string",
      pk: true,
      required: true,
      title: "Path",
      widthHint: 220,
    };
    const schemaColumns = columnsFromSchema(opts.schema());
    const known = new Set([PATH_FIELD, ...schemaColumns.map((c) => c.field)]);

    // Keys present in entry data but absent from the schema still get (inferred) columns.
    const extraRows = [...entries.values()].map((entry) => {
      const cells: Record<string, GridCellValue> = {};
      for (const [key, value] of Object.entries(entry.frontmatter)) {
        if (!known.has(key) && !key.startsWith("$")) {
          cells[key] = toCellValue(value);
        }
      }
      return cells;
    });
    const extraColumns = inferColumnsFromRows(extraRows);
    for (const column of extraColumns) {
      // Values we had to stringify (nested objects) must not round-trip as strings.
      column.editable = column.kind !== "text" || extraRowsAreStrings(extraRows, column.field);
    }
    if (opts.priorityFields?.length) {
      const rank = (c: GridColumn) => {
        const index = opts.priorityFields!.indexOf(c.field);
        return index === -1 ? opts.priorityFields!.length : index;
      };
      extraColumns.sort((a, b) => rank(a) - rank(b));
    }

    columnsCache = withHoldColumn([pathColumn, ...schemaColumns, ...extraColumns]);
    return columnsCache;
  };

  /**
   * Put the hold switch's column immediately after Path, when the collection's rules offer one.
   *
   * A MOVE, and deliberately not a synthesis: a field the rules name but neither the schema nor any
   * entry states has no column to move, and inventing one would show a state nobody wrote down.
   * What the move buys is that the one field deciding whether an entry appears in its own list is
   * not sitting out at column nine, where declaration order or first-sight order happened to put
   * it.
   */
  const withHoldColumn = (columns: GridColumn[]): GridColumn[] => {
    const field = holdSwitch(opts.holdDef?.())?.field;
    const index = columns.findIndex((column) => column.field === field);
    if (index < 1) {
      return columns;
    }
    const rest = columns.filter((column) => column.field !== field);
    return [rest[0]!, columns[index]!, ...rest.slice(1)];
  };

  const rowFor = (path: string, entry: EntryRecord): GridRow => {
    const cells: GridRow["cells"] = { [PATH_FIELD]: path };
    for (const column of buildColumns()) {
      if (column.field === PATH_FIELD) {
        continue;
      }
      cells[column.field] = toCellValue(entry.frontmatter[column.field]);
    }
    return { cells, fingerprint: entry.rawText, key: path };
  };

  /** Re-serialize one entry with patched frontmatter and write it (same path as tab saves). */
  const writeEntry = async (
    path: string,
    entry: EntryRecord,
    patches: { field: string; value: GridCellValue }[],
  ): Promise<void> => {
    const patched = (fields: EntryFields): EntryFields => {
      const next: EntryFields = { ...fields };
      for (const patch of patches) {
        // A cleared cell drops the key.
        if (patch.value === null) {
          delete next[patch.field];
        } else {
          next[patch.field] = patch.value;
        }
      }
      return next;
    };
    entries.set(path, await saveEntry(path, entry, patched));
  };

  return {
    unreadable: () => unreadable,
    backingPaths: () => new Map([...entries.keys()].map((path) => [path, path])),
    capabilities: { delete: true, insert: true, remotePaging: false, remoteSort: false },

    async columns(): Promise<GridColumn[]> {
      await load();
      return buildColumns();
    },

    async commit(batch: GridEditBatch): Promise<CommitResult> {
      await load();
      const platform = getPlatform();
      const result: CommitResult = { cells: [], deletes: [], inserts: [] };

      // Cell edits, grouped per file so each entry is read/checked/written once.
      const byRow = new Map<string, { field: string; value: GridCellValue }[]>();
      for (const cell of batch.cells) {
        const list = byRow.get(cell.rowKey) ?? [];
        list.push({ field: cell.field, value: cell.value });
        byRow.set(cell.rowKey, list);
      }
      for (const [path, patches] of byRow) {
        const outcome = (ok: boolean, error?: string, stale?: boolean) => {
          for (const patch of patches) {
            result.cells.push({ error, field: patch.field, ok, rowKey: path, stale });
          }
        };
        const entry = entries.get(path);
        if (!entry) {
          outcome(false, "Entry no longer loaded — refresh the grid");
          continue;
        }
        const openTab = openTabFor(path);
        if (openTab?.doc.dirty) {
          outcome(false, "Open in a tab with unsaved changes — save or close it first");
          continue;
        }
        let onDisk: string | null = null;
        try {
          onDisk = await platform.readFile(path);
        } catch {
          onDisk = null;
        }
        if (onDisk !== entry.rawText) {
          outcome(false, "File changed on disk — refresh to reload", true);
          continue;
        }
        try {
          await writeEntry(path, entry, patches);
          outcome(true);
          if (openTab) {
            // Clean open tab: reload it so the editor reflects the grid's write. Dynamic import —
            // Files.ts imports the grid modules, so a static import here would be a cycle.
            const { reloadFileInTab } = await import("../../files/files");
            void reloadFileInTab(path);
          }
        } catch (error) {
          outcome(false, error instanceof Error ? error.message : String(error));
        }
      }

      // Inserts: new entry files from the Path cell.
      for (const insert of batch.inserts) {
        const rawPath = insert.cells[PATH_FIELD];
        if (!isString(rawPath) || rawPath.trim() === "") {
          result.inserts.push({ error: "Path is required", ok: false, tempKey: insert.tempKey });
          continue;
        }
        const path = opts.resolveInsertPath(rawPath);
        let exists = entries.has(path);
        if (!exists) {
          try {
            await platform.readFile(path);
            exists = true;
          } catch {
            exists = false;
          }
        }
        if (exists) {
          result.inserts.push({
            error: `${path} already exists`,
            ok: false,
            tempKey: insert.tempKey,
          });
          continue;
        }
        const formatName = opts.insertFormatName(path);
        if (!formatName) {
          result.inserts.push({
            error: `No format can serialize ${path}`,
            ok: false,
            tempKey: insert.tempKey,
          });
          continue;
        }
        try {
          const frontmatter: Record<string, GridCellValue> = {};
          for (const [field, value] of Object.entries(insert.cells)) {
            if (field !== PATH_FIELD && value !== null) {
              frontmatter[field] = value;
            }
          }
          const text =
            formatName === JSON_FORMAT
              ? serializeJson(frontmatter, null)
              : await formatSerialize(
                  formatName,
                  { ...frontmatter, children: [] },
                  { frontmatter: Object.keys(frontmatter).length > 0, mode: "roundtrip" },
                );
          markLocalWrite(path, text);
          await platform.writeFile(path, text);
          entries.set(path, await readEntryRecord(path, text));
          result.inserts.push({ newKey: path, ok: true, tempKey: insert.tempKey });
        } catch (error) {
          result.inserts.push({
            error: error instanceof Error ? error.message : String(error),
            ok: false,
            tempKey: insert.tempKey,
          });
        }
      }

      // Deletes: remove entry files (never while a tab is open on them).
      for (const del of batch.deletes) {
        if (openTabFor(del.rowKey)) {
          result.deletes.push({
            error: "Open in a tab — close it first",
            ok: false,
            rowKey: del.rowKey,
          });
          continue;
        }
        try {
          markLocalMutation(del.rowKey);
          await platform.deleteFile(del.rowKey);
          entries.delete(del.rowKey);
          moveRecentFiles(requireProjectState().projectRoot, del.rowKey, null);
          result.deletes.push({ ok: true, rowKey: del.rowKey });
        } catch (error) {
          result.deletes.push({
            error: error instanceof Error ? error.message : String(error),
            ok: false,
            rowKey: del.rowKey,
          });
        }
      }

      return result;
    },

    id: opts.id,
    label: opts.label,

    async refresh(): Promise<void> {
      await load(true);
    },

    async rows(): Promise<GridRowsResult> {
      await load();
      // The perspective is applied to the LISTING, not the load: `entries` keeps every parsed file,
      // So turning the perspective back on is a re-list rather than a re-read of the directory.
      const listed = applyHoldFilter(
        [...entries.entries()],
        opts.holdDef?.(),
        ([, entry]) => entry.frontmatter,
        includingHeld(),
      );
      const rows = listed.map(([path, entry]) => rowFor(path, entry));
      return { rows, total: rows.length };
    },
  };
}

/** Create the grid source for one content collection. */
export function createCollectionSource(typeName: string): CollectionSource {
  const requireInfo = (): CollectionInfo => {
    const info = collectionInfo(typeName);
    if (!info) {
      throw new Error(`No content collection named "${typeName}" in ${projectConfigPath()}`);
    }
    return info;
  };

  return createEntryFileSource({
    holdDef: () => collectionInfo(typeName)?.def,
    id: makeGridTabId({ kind: "collection", name: typeName }),
    insertFormatName: (path) => {
      const info = requireInfo();
      // `json` is the one built-in format and no format class claims it: it is written as itself.
      if (info.def.format === "json" || (!info.def.format && isJsonPath(path))) {
        return JSON_FORMAT;
      }
      return (
        (info.def.format ? formatByName(info.def.format)?.name : undefined) ??
        formatForPath(path)?.name ??
        defaultContentFormat()?.name ??
        null
      );
    },
    label: typeName,
    list: () => listCollectionFiles(requireInfo()),
    resolveInsertPath: (raw) => {
      const info = requireInfo();
      let path = raw.trim().replace(/^\.\//, "").replace(/^\//, "");
      if (!path.includes("/")) {
        path = `${info.dir}/${path}`;
      }
      if (!info.exts.some((ext) => path.endsWith(ext))) {
        path = `${path}${info.ext}`;
      }
      return path;
    },
    schema: () => requireInfo().def.schema,
  });
}

/** Create the grid source for the pages tree (format-class pages; .json pages are excluded). */
export function createPagesSource(): GridSource {
  const pageExts = () => {
    const exts = documentExtensions("page").filter((ext) => ext !== ".json");
    return exts.length > 0 ? exts : [".md"];
  };
  return createEntryFileSource({
    id: makeGridTabId({ kind: "pages" }),
    insertFormatName: (path) => formatForPath(path)?.name ?? null,
    label: "Pages",
    list: () => listEntryFiles("pages", pageExts()),
    priorityFields: ["title", "description"],
    resolveInsertPath: (raw) => {
      let path = raw.trim().replace(/^\.\//, "").replace(/^\//, "");
      if (!path.startsWith("pages/")) {
        path = `pages/${path}`;
      }
      if (!pageExts().some((ext) => path.endsWith(ext))) {
        path = `${path}${pageExts()[0]}`;
      }
      return path;
    },
    schema: () => null,
  });
}
