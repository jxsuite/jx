/// <reference lib="dom" />
/**
 * Project search — the index behind the Search panel (§5.8).
 *
 * The palette matches file names and, under `@`, the open document's Outline labels. Nothing looked
 * INSIDE every page. This module reads each document a tab would open, keeps the strings a person
 * would call "the words on the page" as flat entries, and answers a query with a case-insensitive
 * literal substring match over them.
 *
 * **Entries, never documents.** What is held per file is a short list of `{ kind, path, field,
 * text, label }`, extracted once. A parsed document per page would pin the whole project in memory
 * for a search nobody is running. A hit's `path` is the path the opened TAB will hold, which is why
 * the extraction runs the tab opener's own steps (`parseSourceForPath` or `parseJsonDocument`, then
 * `normalizeArrayChildren`) and not a parse of its own: a legacy whole-children repeater on disk is
 * addressed the way the Outline will address it after opening.
 *
 * **No backend route.** Every backend already answers `listDirectory` and `readFile`, so the index
 * is built in the shell through the PAL. That also means a build is visible to `probeIdle()`.
 *
 * **An open tab is read from memory**, so unsaved edits are found and a hit's path is the tab's by
 * construction. Its disk copy is not read while the tab is open.
 *
 * **Nothing at module scope reads the DOM**: this file is on `commands/app-commands.ts`'s bare-Bun
 * graph, through `panels/search-panel.ts`.
 *
 * @docs studio/interface
 */

import { displayTagName, isJsonObject } from "@jxsuite/schema/guards";
import { errorMessage } from "@jxsuite/schema/parse";
import { parseJsonDocument } from "@jxsuite/schema/json-layout";
import { formatByExtension, formatForPath, loadFormats } from "../format/format-host";
import { extensionOf, MEDIA_EXTENSIONS } from "../files/media-types";
import { parseSourceForPath } from "../files/file-ops";
import { getPlatform } from "../platform";
import { reactive } from "../reactivity";
import { flattenTree, getNodeAtPath, nodeLabel, normalizeArrayChildren } from "../state";
import { projectState } from "../store";
import { scanLibrary } from "../browse/library-model";
import { workspace } from "../workspace/workspace";
import type { FormatFrontmatter } from "../format/format-host";
import type { FsEvent } from "../types";
import type { JxDocumentValue, JxMutableNode } from "@jxsuite/schema/types";
import type { JxPath } from "../state";

/** The most hits one answer carries. The summary says how many more there were. */
export const SEARCH_RESULT_CAP = 500;

/** How many files a build reads at once. */
export const SEARCH_READ_CONCURRENCY = 6;

/** What kind of string an entry is, and so what a hit addresses. */
export type SearchKind = "text" | "attribute" | "prop" | "name" | "page";

/** One string a document renders or names an element by. */
export interface SearchEntry {
  kind: SearchKind;
  /** The element's path in the document the tab will hold, or `null` for a page string. */
  path: JxPath | null;
  /** The attribute or prop name, `$id`, `$title`, `tagName`, the frontmatter key, `title`, `$head`. */
  field: string;
  text: string;
  /** `nodeLabel` of the element (of the holder, for a bare string child), `""` for a page string. */
  label: string;
}

/** One match: an entry, the file it came from and the span of the match inside its text. */
export interface SearchHit extends SearchEntry {
  file: string;
  start: number;
  end: number;
}

/** What {@link matchSearch} answers. `total` and `files` are uncapped. */
export interface SearchResults {
  hits: SearchHit[];
  total: number;
  files: number;
}

/** What a document holds under a key: the JSON value space, and absent. */
type Loose = JxDocumentValue | undefined;

/** An object whose members are read as loose values. */
type LooseObject = Record<string, Loose>;

const isString = (value: Loose): value is string => typeof value === "string";

/**
 * `value` as an object of loose members, or `null` when it is not one.
 *
 * SAFETY: a non-null, non-array object in the JSON value space is a record of JSON values, which is
 * what `LooseObject` states; a type predicate would instead narrow the document union into members
 * that are not records of it.
 */
const asRecord = (value: Loose): LooseObject | null =>
  isJsonObject(value) ? (value as LooseObject) : null;

/** Whether a parsed JSON value is a Jx document: an object with a string `tagName` or `children`. */
export function isJxDocument(value: Loose): value is JxMutableNode {
  const record = asRecord(value);
  return record !== null && (isString(record["tagName"]) || Array.isArray(record["children"]));
}

/**
 * Every string a document renders or names an element by.
 *
 * Nothing is read from `state`, `$defs`, `style` or `$switch`: those belong to the Data panel and
 * the Logic tab, and a hit on them could select nothing the Outline shows.
 */
export function extractSearchEntries(
  document: JxMutableNode,
  frontmatter?: FormatFrontmatter,
): SearchEntry[] {
  const out: SearchEntry[] = [];
  for (const row of flattenTree(document)) {
    const { node, path } = row;
    if (isString(node)) {
      /* A bare string is named by the element that holds it. */
      const holder = path.at(-2) === "children" ? getNodeAtPath(document, path.slice(0, -2)) : null;
      out.push({
        field: "text",
        kind: "text",
        label: holder ? nodeLabel(holder) : "",
        path,
        text: node,
      });
      continue;
    }
    if (asRecord(node) === null) {
      continue;
    }
    /* SAFETY: `flattenTree` yields strings, numbers, booleans and element nodes, and the first
       three were handled or refused above, so a record here is an element node. */
    const element = node as JxMutableNode;
    const label = nodeLabel(element);
    const add = (kind: SearchKind, field: string, text: Loose) => {
      if (isString(text) && text !== "") {
        out.push({ field, kind, label, path, text });
      }
    };
    add("text", "textContent", element.textContent);
    for (const [name, value] of Object.entries(element.attributes ?? {})) {
      add("attribute", name, value);
    }
    for (const [name, value] of Object.entries(asRecord(element["$props"]) ?? {})) {
      add("prop", name, value);
    }
    add("name", "$id", element.$id);
    add("name", "$title", element.$title);
    const tag = element.tagName === undefined ? "" : displayTagName(element.tagName);
    if (tag.includes("-")) {
      add("name", "tagName", tag);
    }
  }
  const page = (field: string, text: Loose) => {
    if (isString(text) && text !== "") {
      out.push({ field, kind: "page", label: "", path: null, text });
    }
  };
  /* SAFETY: a Jx document is a JSON object; its interface has no index signature, which is the
     only reason it is not already assignable to a record of loose values. */
  const root = document as LooseObject;
  page("title", root["title"]);
  const head = root["$head"];
  if (Array.isArray(head)) {
    for (const entry of head) {
      const record = asRecord(entry);
      if (record === null) {
        continue;
      }
      page("$head", record["textContent"]);
      for (const value of Object.values(asRecord(record["attributes"]) ?? {})) {
        page("$head", value);
      }
    }
  }
  for (const [key, value] of Object.entries(frontmatter ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) {
      page(key, item);
    }
  }
  return out;
}

/** The `${…}` spans of a string: expressions, which are not text. */
function expressionSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  for (const found of text.matchAll(/\$\{[^}]*\}/g)) {
    spans.push([found.index, found.index + found[0].length]);
  }
  return spans;
}

/** The first occurrence of `needle` in `text` that overlaps no `${…}` span, or `null`. */
function firstLiteralMatch(text: string, needle: string): { start: number; end: number } | null {
  const lowered = text.toLocaleLowerCase();
  const spans = expressionSpans(text);
  let from = 0;
  for (;;) {
    const start = lowered.indexOf(needle, from);
    if (start === -1) {
      return null;
    }
    const end = start + needle.length;
    const clash = spans.find(([from_, to]) => start < to && end > from_);
    if (!clash) {
      return { end, start };
    }
    [, from] = clash;
  }
}

/**
 * Match a query against every file's entries: a case-insensitive literal substring, tried against
 * each string on its own, in path order then entry order.
 *
 * `total` and `files` count every match; `hits` stops at `cap`, so the caller can say how many more
 * there were. A `${…}` expression inside a string is not text and is not matched, though the
 * literal text around it is.
 */
export function matchSearch(
  entries: ReadonlyMap<string, readonly SearchEntry[]>,
  query: string,
  cap: number = SEARCH_RESULT_CAP,
): SearchResults {
  const needle = query.trim().toLocaleLowerCase();
  const results: SearchResults = { files: 0, hits: [], total: 0 };
  if (needle === "") {
    return results;
  }
  for (const file of [...entries.keys()].toSorted()) {
    let inFile = false;
    for (const entry of entries.get(file) ?? []) {
      const found = firstLiteralMatch(entry.text, needle);
      if (!found) {
        continue;
      }
      inFile = true;
      results.total += 1;
      if (results.hits.length < cap) {
        results.hits.push({ ...entry, ...found, file });
      }
    }
    if (inFile) {
      results.files += 1;
    }
  }
  return results;
}

/** Whether a path is one a tab would open as a document, by its extension alone. */
export function isSearchDocument(path: string): boolean {
  const ext = extensionOf(path);
  if (ext === "" || ext === ".csv" || MEDIA_EXTENSIONS.has(ext)) {
    return false;
  }
  return ext === ".json" || formatByExtension(ext, "parse") !== undefined;
}

// ─── The index ───────────────────────────────────────────────────────────────

/** Where the index stands. `stale` means something is unread and a build would read it. */
export type SearchIndexStatus = "cold" | "stale" | "reading" | "ready";

/** What the panel reads off the index: all reactive, none of it the entries. */
interface SearchIndexState {
  /** The project the index was built for. */
  root: string | null;
  status: SearchIndexStatus;
  /** Files read in the current build. */
  read: number;
  /** Files the current build set out to read. */
  total: number;
  /** Directories that could not be listed and files that could not be read or parsed. */
  failures: { path: string; error: string }[];
  /** Bumped whenever an answer could have changed. */
  version: number;
}

export const searchIndex = reactive<SearchIndexState>({
  failures: [],
  read: 0,
  root: null,
  status: "cold",
  total: 0,
  version: 0,
});

/** The document set: every path a tab would open as a document, from the last scan. */
let documentSet: Set<string> | null = null;
/** The extracted entries of each file read; `[]` for a file that is no Jx document. */
const entriesByFile = new Map<string, SearchEntry[]>();
const readFailures = new Map<string, string>();
let scanFailures: { path: string; error: string }[] = [];
/** The next build lists the directories again. */
let rescan = true;
/** Bumped by a reset, so a build overtaken by a root change keeps nothing. */
let generation = 0;
/** Paths an event named while a build was running, whose read may predate the change. */
const touched = new Set<string>();
let inFlight: { done: Promise<void>; generation: number } | null = null;

function publishFailures(): void {
  searchIndex.failures = [
    ...scanFailures,
    ...[...readFailures].map(([path, error]) => ({ error, path })),
  ];
}

/** Back to cold, for `root`. */
function resetIndex(root: string | null): void {
  generation += 1;
  documentSet = null;
  entriesByFile.clear();
  readFailures.clear();
  touched.clear();
  scanFailures = [];
  rescan = true;
  searchIndex.root = root;
  searchIndex.status = "cold";
  searchIndex.read = 0;
  searchIndex.total = 0;
  searchIndex.failures = [];
  searchIndex.version += 1;
}

/** The open tab holding `path`, if any. */
function openTabFor(path: string) {
  for (const tab of workspace.tabs.values()) {
    if (tab.documentPath === path) {
      return tab;
    }
  }
  return null;
}

/** The paths nothing has read: in the set, no entries, no recorded failure, no open tab. */
function unreadPaths(): string[] {
  return [...(documentSet ?? [])]
    .filter((path) => !entriesByFile.has(path) && !readFailures.has(path) && !openTabFor(path))
    .toSorted();
}

/** Parse one file the way opening it in a tab does, and extract its entries. */
async function readEntries(path: string): Promise<SearchEntry[]> {
  const content = await getPlatform().readFile(path);
  if (!content) {
    return [];
  }
  if (formatForPath(path)) {
    const { document, frontmatter } = await parseSourceForPath(path, content);
    // A format class's `parse` returns the Jx document it built, so there is nothing to refuse.
    return extractSearchEntries(normalizeArrayChildren(document), frontmatter);
  }
  const { document } = parseJsonDocument(content);
  /* SAFETY: a parsed JSON object is a loose record of JSON values, which is what `isJxDocument`
     reads, and it narrows to a document before anything is extracted. */
  const parsed = document as LooseObject;
  return isJxDocument(parsed) ? extractSearchEntries(normalizeArrayChildren(parsed)) : [];
}

/** One worker of a build's pool: read paths off `queue` until it is empty or the build is overtaken. */
async function drain(gen: number, queue: string[]): Promise<void> {
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    try {
      const entries = await readEntries(path);
      if (gen === generation && !touched.has(path)) {
        entriesByFile.set(path, entries);
      }
    } catch (error) {
      if (gen === generation && !touched.has(path)) {
        readFailures.set(path, errorMessage(error));
      }
    }
    if (gen !== generation) {
      return;
    }
    searchIndex.read += 1;
    searchIndex.version += 1;
  }
}

async function build(gen: number): Promise<void> {
  searchIndex.status = "reading";
  await loadFormats();
  if (gen !== generation) {
    return;
  }
  if (rescan || !documentSet) {
    const scan = await scanLibrary(projectState?.projectDirs ?? [], getPlatform());
    if (gen !== generation) {
      return;
    }
    documentSet = new Set(
      scan.files.filter((file) => !file.media && isSearchDocument(file.path)).map((f) => f.path),
    );
    for (const path of entriesByFile.keys()) {
      if (!documentSet.has(path)) {
        entriesByFile.delete(path);
      }
    }
    scanFailures = scan.failures.map((failure) => ({ error: failure.error, path: failure.dir }));
    rescan = false;
    publishFailures();
  }
  /* A path an event named while it was being read may have been read before the change, so it is
     dropped unread and the loop reads it again. */
  for (;;) {
    touched.clear();
    const queue = unreadPaths();
    searchIndex.read = 0;
    searchIndex.total = queue.length;
    await Promise.all(Array.from({ length: SEARCH_READ_CONCURRENCY }, () => drain(gen, queue)));
    if (gen !== generation) {
      return;
    }
    publishFailures();
    if (touched.size === 0) {
      break;
    }
  }
  searchIndex.status = "ready";
  searchIndex.version += 1;
}

/**
 * Make the index current: scan if cold or flagged, then read every unread path.
 *
 * Coalesced, and never rejects: a build that half-worked is an answer the panel renders honestly
 * through `searchIndex.failures`, the rule `scanLibrary` keeps.
 */
export function ensureSearchIndex(): Promise<void> {
  const root = workspace.projectRoot;
  if (!root) {
    return Promise.resolve();
  }
  if (searchIndex.root !== root) {
    resetIndex(root);
  }
  if (inFlight?.generation === generation) {
    return inFlight.done;
  }
  if (!rescan && documentSet && unreadPaths().length === 0) {
    return Promise.resolve();
  }
  const gen = generation;
  /* A build overtaken by a reset is not waited for: it discards what it read at its next await, and
     every write it makes is guarded by its own generation. */
  const done: Promise<void> = build(gen)
    .catch(() => {})
    .finally(() => {
      if (inFlight?.done === done) {
        inFlight = null;
      }
    });
  inFlight = { done, generation: gen };
  return done;
}

/**
 * Every document's entries, in path order, for the project the index was built for.
 *
 * An open tab's entries are recomputed from the tab, over its disk copy. Empty when the index
 * belongs to another project or none is open.
 */
export function searchableEntries(): Map<string, readonly SearchEntry[]> {
  const out = new Map<string, readonly SearchEntry[]>();
  if (!documentSet || !workspace.projectRoot || searchIndex.root !== workspace.projectRoot) {
    return out;
  }
  for (const path of [...documentSet].toSorted()) {
    const tab = openTabFor(path);
    const entries = tab
      ? extractSearchEntries(tab.doc.document, tab.doc.content.frontmatter)
      : entriesByFile.get(path);
    if (entries && entries.length > 0) {
      out.set(path, entries);
    }
  }
  return out;
}

/** Whether `path` is under one of the project's conventional directories. */
function underProjectDirs(path: string): boolean {
  const dirs = projectState?.projectDirs;
  return (
    dirs === undefined ||
    dirs.some((dir) => {
      const base = dir.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
      return path === base || path.startsWith(`${base}/`);
    })
  );
}

/** Forget one path's entries and failure; it is unread until a build reads it. */
function forget(path: string): void {
  entriesByFile.delete(path);
  readFailures.delete(path);
  touched.add(path);
}

/**
 * Apply a filesystem event batch: `add` and `change` make a path unread, `unlink` drops it,
 * `unlinkDir` drops everything under it and `addDir` makes the next build list again. With no
 * argument the index goes back to cold.
 */
export function invalidateSearchIndex(events?: readonly FsEvent[]): void {
  if (events === undefined) {
    resetIndex(null);
    return;
  }
  let unread = false;
  for (const event of events) {
    const { path } = event;
    if (event.type === "addDir") {
      rescan = true;
      unread = true;
    } else if (event.type === "unlinkDir") {
      for (const known of documentSet ?? []) {
        if (known.startsWith(`${path}/`)) {
          documentSet?.delete(known);
          forget(known);
        }
      }
    } else if (event.isDir) {
      continue;
    } else if (event.type === "unlink") {
      documentSet?.delete(path);
      forget(path);
    } else if (documentSet && isSearchDocument(path) && underProjectDirs(path)) {
      documentSet.add(path);
      forget(path);
      unread = true;
    } else {
      forget(path);
    }
  }
  searchIndex.version += 1;
  if (unread && searchIndex.status !== "cold") {
    searchIndex.status = "stale";
  }
  publishFailures();
}
