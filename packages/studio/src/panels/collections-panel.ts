/// <reference lib="dom" />
/**
 * The Collections panel — the Content workspace's Navigator panel (`specs/studio.md` §22.5).
 *
 * Two lists, chosen by what the focused pane shows:
 *
 * - **The collections.** The built-in Pages and every collection `project.json` declares, in
 *   declaration order, each with its entry count (from the Content home's scan,
 *   `browse/library-pane.ts`) and its saved grid views beneath it (`grid/grid-layout.ts`), and **+
 *   New collection** at the foot. Choosing one shows it in the Content home
 *   (`content.showCollection`); choosing a saved view opens the collection's grid on it.
 * - **One collection's entries**, while an entry of it is the focused document: thumbnail, title
 *   and status (`content/entry-summaries.ts`), under **‹ <Collection>** to go back, with **+ New
 *   <item>** at the foot. Choosing one opens it where it is written (`content/entry-open.ts`).
 *
 * The markup is `surfaces/collections-panel.json`; this module is the flow. It is registered with
 * no rail button: Content has no rail, and the workspace's frame opens the Navigator on it
 * (`shell.ts`'s `WORKSPACE_PRESETS`).
 *
 * @docs studio/projects/browse
 */

import { nothing } from "lit-html";
import { projectState } from "../store";
import { activeTab } from "../workspace/workspace";
import { runActiveReported } from "../commands/run-reported";
import {
  PAGES_COLLECTION,
  collectionKeyOfPath,
  contentCollection,
  contentCollections,
} from "../content/content-collections";
import {
  collectionCounts,
  collectionEntryPaths,
  contentView,
  savedViewId,
  shownCollectionKey,
} from "../browse/library-pane";
import { localeLabel, localeOfPath, resolveI18n } from "@jxsuite/schema/locale";
import { entryLocale } from "../content/collection-pages";
import { inWorkingLanguage, workingLanguage } from "../i18n/working-language";
import { peekEntrySummaries, trackEntrySummaries } from "../content/entry-summaries";
import { openEntry } from "../content/entry-open";
import { workspaceHomeTabId } from "../workspace/workspace-ids";
import { parseGridTabId } from "../grid/grid-source";
import { openFileInTab } from "../files/files";
import { applySavedView, listSavedViews } from "../grid/grid-layout";
import {
  emptyCollectionsPanelValues,
  mountCollectionsPanelSurface,
} from "../surfaces/collections-panel";
import { registerPanel } from "./panel-registry";
import type {
  CollectionEntryRow,
  CollectionRow,
  CollectionsPanelActions,
  CollectionsPanelSurfaceHandle,
  CollectionsPanelValues,
} from "../surfaces/collections-panel";
import type { Tab } from "../tabs/tab";
import { ariaBoolean, listedWhen } from "../ui/surface-states";

/** The `source` every command run from here reports under. */
const SOURCE = "Collections";

/** The grid tab id a collection's saved views are stored under. */
export function collectionGridId(key: string): string {
  return savedViewId(key);
}

/**
 * The declared collection an entry tab is writing, or `null`: the focused document is a file a
 * declared collection owns. Pages are Design's, so a page tab lists the collections. A file-backed
 * collection's file is no entry either: its grid lists its records, so the panel lists the
 * collections with that one selected.
 */
export function writingCollection(tab: Tab | null): string | null {
  const key = collectionKeyOfPath(tab?.documentPath);
  return key !== null && key !== PAGES_COLLECTION && !contentCollection(key)?.fileBacked
    ? key
    : null;
}

/** The file-backed collection whose file a tab holds, or `null`. */
function fileCollectionOf(tab: Tab): string | null {
  const key = collectionKeyOfPath(tab.documentPath);
  return key !== null && contentCollection(key)?.fileBacked === true ? key : null;
}

/** The collection the focused pane is showing, for the list's selected row, or `null`. */
function shownKey(tab: Tab | null): string | null {
  if (!tab) {
    return null;
  }
  if (tab.id === workspaceHomeTabId("content")) {
    return shownCollectionKey();
  }
  const grid = parseGridTabId(tab.id);
  if (grid?.kind === "pages") {
    return PAGES_COLLECTION;
  }
  return grid?.kind === "collection" ? grid.name : fileCollectionOf(tab);
}

/** The collection list. */
function collectionRows(tab: Tab | null): CollectionRow[] {
  const counts = collectionCounts();
  const selected = shownKey(tab);
  return contentCollections().map((collection) => {
    const count = counts?.get(collection.key);
    return {
      count: counts === null ? "" : String(count ?? 0),
      key: collection.key,
      selected: ariaBoolean(collection.key === selected),
      title: collection.title,
      views: listSavedViews(collectionGridId(collection.key)).map((view) => ({
        key: `${collection.key}\n${view.name}`,
        name: view.name,
      })),
    };
  });
}

/** Everything the panel draws right now. */
export function collectionsPanelValues(): CollectionsPanelValues {
  const values = emptyCollectionsPanelValues();
  if (!projectState) {
    return values;
  }
  const tab = activeTab.value;
  const writing = writingCollection(tab);
  if (writing === null) {
    return { ...values, body: "list", collections: collectionRows(tab) };
  }
  const collection = contentCollection(writing);
  const counts = collectionCounts();
  const paths = collectionEntryPaths(writing);
  const summaries = counts === null ? null : peekEntrySummaries(writing, paths);
  /* A multilingual collection's entries say which language each is in, and the list keeps to the
     working language (§20.6): three translations of one exhibition are three rows, and an
     unlabelled list of them reads as one entry listed thrice. */
  const working = workingLanguage();
  const entries: CollectionEntryRow[] = (summaries ?? []).flatMap((entry) => {
    const served = entryLocale(entry.path);
    if (!inWorkingLanguage(served, working)) {
      return [];
    }
    const locale = served ?? "";
    return [
      {
        art: entry.thumb === "" ? "glyph" : "image",
        lang: locale,
        locale: locale === "" ? "" : localeLabel(locale),
        path: entry.path,
        selected: ariaBoolean(entry.path === tab?.documentPath),
        status: entry.status,
        thumb: entry.thumb,
        title: entry.title,
      },
    ];
  });
  return {
    ...values,
    backTitle: collection?.title ?? writing,
    // The working language's count, as the list beneath it and the collection's row both say.
    backCount: counts === null ? "" : String(counts.get(writing) ?? 0),
    body: "entries",
    entries,
    entriesEmpty: entriesEmptyText(
      collection?.title.toLowerCase() ?? "entries",
      working,
      (summaries?.length ?? 0) - entries.length,
    ),
    entriesState: summaries === null ? "loading" : listedWhen(entries.length > 0),
    newLabel: `New ${collection?.item ?? "entry"}`,
  };
}

/**
 * The sentence an empty entries list says. Under a working language it names the language and how
 * many entries the others hold (§20.6), as the Content home's does: an entry open from the Files
 * tree may be in another language, and "No entries yet." beside it would read as a lost
 * collection.
 *
 * @param plural - The collection's entries, as its title says them: "videos".
 * @param hidden - How many entries the working language left out.
 */
export function entriesEmptyText(plural: string, working: string, hidden: number): string {
  if (working === "") {
    return `No ${plural} yet.`;
  }
  const others = hidden === 0 ? "" : ` ${hidden} in other languages.`;
  return `No ${plural} in ${localeLabel(working)} yet.${others}`;
}

// ─── Actions ─────────────────────────────────────────────────────────────────

/**
 * Open a collection's grid on a saved view.
 *
 * The view is written onto the grid's working layout first, so a grid opened now loads it. A grid
 * already on screen has loaded its layout, so it is told through `grid.applyView`, the command the
 * grid's own picker runs.
 */
async function applyCollectionView(key: string, name: string): Promise<void> {
  const gridId = collectionGridId(key);
  const tab = activeTab.value;
  // A CSV file's grid is its file's tab; every other grid is a tab of its own.
  const fileGrid = !gridId.startsWith("grid://");
  const showing = fileGrid ? tab?.documentPath === gridId : tab?.id === gridId;
  applySavedView(gridId, name);
  if (showing) {
    await runActiveReported("grid.applyView", { name }, SOURCE);
    return;
  }
  const { openCollectionGrid, openPagesGrid } = await import("../grid/grid-open");
  if (key === PAGES_COLLECTION) {
    openPagesGrid();
  } else if (fileGrid) {
    await openFileInTab(gridId);
  } else {
    openCollectionGrid(key);
  }
}

const ACTIONS: CollectionsPanelActions = {
  applyView: (key, name) => {
    const [collection = ""] = key.split("\n");
    void applyCollectionView(collection, name);
  },
  back: () => {
    const writing = writingCollection(activeTab.value);
    if (writing !== null) {
      void runActiveReported("content.showCollection", { collection: writing }, SOURCE);
    }
  },
  newCollection: () => {
    void runActiveReported("file.new", { kind: "collection" }, SOURCE);
  },
  newEntry: () => {
    const writing = writingCollection(activeTab.value);
    void runActiveReported(
      "file.new",
      writing === null
        ? { kind: "entry" }
        : { collection: writing, kind: "entry", ...newEntryLocale() },
      SOURCE,
    );
  },
  openEntry: (path) => {
    void openEntry(path);
  },
  showCollection: (key) => {
    void runActiveReported("content.showCollection", { collection: key }, SOURCE);
  },
};

/**
 * The language a new entry starts in from the entries list: the one the entry being written is in,
 * else the working language (§20.6). Nothing when neither says, which leaves the dialog on the
 * site's default.
 */
export function newEntryLocale(): { locale?: string } {
  const { i18n } = resolveI18n(projectState?.projectConfig ?? {});
  const path = activeTab.value?.documentPath ?? null;
  const own = path === null ? null : localeOfPath(path, i18n);
  const locale = own ?? workingLanguage();
  return locale === "" ? {} : { locale };
}

// ─── Mounting ────────────────────────────────────────────────────────────────

interface StandingPanel {
  host: HTMLElement;
  handle: CollectionsPanelSurfaceHandle;
}

let _standing: StandingPanel | null = null;

/** Mount the surface into `host`, or bring the one already there up to date. */
function mountInto(host: HTMLElement): void {
  /* Read before looking at what stands: the first read starts the count scan, whose state change
     repaints the Navigator and re-enters here before this call ends. Looking first, both calls found
     nothing standing and each mounted a list, so the sidebar drew every collection twice. */
  const values = collectionsPanelValues();
  if (_standing && (_standing.host !== host || !_standing.handle.connected())) {
    _standing.handle.dispose();
    _standing = null;
  }
  if (_standing) {
    _standing.handle.update(values);
    return;
  }
  _standing = {
    handle: mountCollectionsPanelSurface(host, values, ACTIONS),
    host,
  };
}

/**
 * The Navigator's content area inside a panel body, where a mounted document goes (the reason is
 * `panels/elements-panel.ts`'s: the body is lit's part, and its child is the box a panel owns).
 */
function contentArea(body: HTMLElement): HTMLElement {
  return body.querySelector<HTMLElement>(".panel-content") ?? body;
}

/**
 * Contribute the Collections panel: project level (it lists the project's collections), no rail
 * button (Content has no rail), the Content workspace's Navigator.
 */
export function registerCollectionsPanel(): void {
  registerPanel({
    id: "collections",
    title: "Collections",
    level: "project",
    dock: "navigator",
    icon: "stack",
    rail: false,
    render: () => nothing,
    afterRender: (_ctx, host) => {
      mountInto(contentArea(host));
    },
    /* What the lists draw that the paint does not read: the summaries as they land, and the scan's
       counts and the shown collection, which the library keeps in `contentView`. */
    track: () => {
      trackEntrySummaries();
      void contentView.revision;
      void contentView.collection;
    },
  });
}

/** Forget the mounted panel — tests, and a project switch. */
export function resetCollectionsPanel(): void {
  _standing?.handle.dispose();
  _standing = null;
}
