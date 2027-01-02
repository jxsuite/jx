/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * File tree management — project loading, file CRUD, and the flow behind the Navigator's Files
 * panel.
 *
 * **The body is a Jx document** (`surfaces/files-panel.json`, mounted by
 * `surfaces/files-panel.ts`), so this module draws no markup: it projects. What stays here is
 * everything that is a DECISION — which directories are listed, which entries `.gitignore` masks,
 * how the flat row model is built and where the window falls on it, what a click and a key MEAN,
 * what the per-row menu offers, and what each verb does to the filesystem. The surface reads
 * values.
 *
 * Every name the user supplies (new file, rename) is collected with the prompt dialog from
 * ui/layers.ts — never a native browser prompt (studio-ui-guidelines.md §8.7).
 *
 * **The tree is a flat list of rows, and the DOM holds a window onto it** ({@link FileRow},
 * `ui/virtual-window.ts`). It used to recurse a template per directory level, which is why it drew
 * every expanded row of every expanded directory — a `node_modules` expanded by accident is tens of
 * thousands of icon custom elements, built synchronously, on every repaint. A recursion has no row
 * list to window, so the recursion moved into {@link collectFileRows}, which produces the rows in
 * display order and nothing else; the projection is then a window over that array.
 *
 * Flattening costs the `role="group"` wrappers, and pays for them with `aria-level` +
 * `aria-posinset` / `aria-setsize` on every row — the same shape the Outline has always had, and
 * the only shape that stays TRUE when the tree draws eleven rows out of ten thousand.
 *
 * **Four facts about a row are ONE scope field each**, not fields of the row: the selected path,
 * the dragged path, the drop target and the roving tab stop. The document compares each against
 * `$map.item.path`, so moving the selection or dragging a file re-evaluates one attribute per drawn
 * row instead of rebuilding the list — which is what lets a drag-over highlight cost nothing, and
 * what stops a window sliding out from under the drag sources pragmatic-dnd is holding.
 *
 * @docs studio/interface
 */

import { beginProjectOpening, isOpeningProject } from "../project-opening";
import type { OpeningHandle } from "../project-opening";
import { nothing } from "lit-html";
import { errorMessage } from "@jxsuite/schema/parse";
import { localeLabel, localeOfPath, resolveI18n } from "@jxsuite/schema/locale";
import { showAlertDialog, showPromptDialog } from "../ui/layers";
import { projectState, requireProjectState } from "../store";
import { canOpenProject, getPlatform } from "../platform";
import { notify } from "../services/notify";
import { maybePromptJxsuiteUpdate } from "../packages/jxsuite-update";
import { markLocalMutation, markLocalWrite } from "./fs-events";
import { noteBufferRead } from "../project-state/buffer";
import { deletePath, isLeaving, whileLeaving } from "./based-writes";
import { RenameRefusedError, renamesThroughHost, renameThroughHost } from "./rename-operation";
import { notedListing } from "./asset-versions";
import { ensureIgnoreLayers, isIgnoredEntry, resetIgnoreCache } from "./gitignore";
import { SETTINGS } from "../services/settings/definitions";
import { readStoredSetting, setSetting } from "../services/settings/kernel";
import { registerPanel } from "../panels/panel-registry";
import { isImage, uploadAccept, uploadAssets } from "./media-upload";
import { storeFileRef } from "./media-paths";
import { moveStoreFile } from "./store-files";
import { isCollabPath } from "../collab/collab-state";
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import type { ElementDragPayload } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import {
  PRIMARY_PANE,
  activateTab,
  moveTabToPane,
  openTab,
  paneOfTab,
  receivingPane,
  renameTab,
  closeAllTabs,
  workspace,
} from "../workspace/workspace";
import { openCsvGridTab, openPagesGrid } from "../grid/grid-open";
import { isViewableMedia, openMediaTab } from "../media/media-open";
import { imageFileChanged } from "../media/image-editor";
import { activeRegistry } from "../commands/active-registry";
import { runActiveReported, runReported } from "../commands/run-reported";
import { canMoveInto, cutEntry, forgetCut, movedPath, parentDir, setCutEntry } from "./file-move";
import type { FileMoveDeps } from "./file-move";
import { collectionOfPath } from "../content/entry-model";
import { collectionKeyOfPath, PAGES_COLLECTION } from "../content/content-collections";
import { componentTagClash } from "./components";
import { closeDeletedTabs, closeTabOfRemovedFile, fileIsGone } from "./deleted-tabs";
import { confirmFileDelete, parseSourceForPath, renamePromptMessage } from "./file-ops";
import { parseJsonDocument } from "@jxsuite/schema/json-layout";
import { normalizeDocument } from "../tabs/bare-repeaters";
import { isProjectConfigPath, projectConfigPath } from "../tabs/tab";
import { opensAsText, openUnreadDocument, settleUnread, withdrawUnread } from "../tabs/unread";
import { reloadProjectConfig } from "../tabs/project-config";
// The pure half of the differ: order-insensitive equality with no Yjs behind it.
import { deepEqual } from "@jxsuite/collab/diff-core";
import type { JsonLayout } from "@jxsuite/schema/json-layout";
import { invalidateUsages } from "../services/references";
import {
  NATIVE_DOCUMENT_EXTENSIONS,
  documentExtensions,
  formatByExtension,
  formatForPath,
  formatIcon,
  loadFormats,
  noFormatError,
} from "../format/format-host";
import { defaultNativeExt } from "../format/default-format";
import { convertTargets, creationFormats, knownDocumentExtensions } from "../format/format-choices";
import {
  composeNewFileName,
  extensionOfName,
  OTHER_FORMAT,
  renameRefusal,
  validateNewFileName,
} from "./new-file-name";
import type { FormatChoice, NewFileNameCheck } from "./new-file-name";
import { collectionForDirectory } from "../content/collection-match";
import { markSessionRestored, persistedSession, persistedWorkspace } from "../shell";
import type { WorkspaceId } from "../workspace/workspace-ids";
import { restoreSession } from "../workspace/session";
import { enterProject, leaveProject, loadOpenedProject } from "./open-sequence";
import { addRecentProject, moveRecentFiles, trackRecentFile } from "../recent-projects";
import { listWindow, revealListRow, watchListWindow } from "../ui/virtual-window";
import { dragStartsOnTwisty, trackTwistyPress } from "../utils/twisty-press";
import type { JsonObject, JxMutableNode } from "@jxsuite/schema/types";
import { isString } from "@jxsuite/schema/guards";
import type { CommandArgValues } from "../commands/command-args";
import type { FormatFrontmatter } from "../format/format-host";
import type { ResolvedI18n } from "@jxsuite/schema/locale";
import type { ChoiceOption, PromptDialogOptions } from "../ui/layers";
import { commandEmptyAction, emptyActionView } from "../panels/empty-state";
import { emptyFilesPanelValues, mountFilesPanelSurface } from "../surfaces/files-panel";
import { reloadDocument } from "../tabs/transact";
import { openMenu } from "../surfaces/menu";
import type {
  FileRowView,
  FilesPanelActions,
  FilesPanelSurfaceHandle,
  FilesPanelValues,
} from "../surfaces/files-panel";
import type { MenuHandle, MenuRowProjection } from "../surfaces/menu";
import type { DirEntry, RenameResult } from "../types";
import type { ListWindowWatch } from "../ui/virtual-window";
import { shownWhen } from "../ui/surface-states";
import { focusOpenedDocumentTab } from "../ui/keyboard-home";

// ─── File management ──────────────────────────────────────────────────────────

export async function loadDirectory(dirPath: string) {
  if (!projectState) {
    return;
  }
  try {
    const platform = getPlatform();
    /* The `.gitignore` chain is fetched WITH the listing, not after it: `collectFileRows` reads the
       ignore rules synchronously while it builds rows, and a repaint that beat the rules would draw
       a `node_modules` and then take it away again. Concurrent, because neither needs the other. */
    /* The format registry rides along for the same reason: a first paint that beat it would draw
       `file-text` for a claimed file and nothing repaints the row when the registry lands. */
    const [entries] = await Promise.all([
      // Noted: a listing is where Studio learns which files' bytes the backend vouches for.
      notedListing(() => platform.listDirectory(dirPath)),
      ensureIgnoreLayers(dirPath),
      loadFormats(),
    ]);
    projectState.dirs.set(dirPath, entries);
  } catch {
    projectState.dirs.set(dirPath, []);
  }
}

/** The project directories the Library scans and the tree opens expanded, when present. */
const CONVENTIONAL_DIRS = new Set([
  "pages",
  "layouts",
  "components",
  "content",
  "data",
  "public",
  "styles",
]);

/**
 * Load the project root, expand and load each conventional directory it holds, and record them as
 * `projectDirs` — the list the Library scans.
 *
 * One function because there are four doors into a project (the folder picker, a recent project,
 * the `?project=` boot and the root probe a fresh window runs), and each used to carry its own copy
 * of this walk. Two of the copies expanded the directories without recording them, so on desktop
 * the file tree was full and the Library said the project had no files.
 */
export async function loadProjectDirectories(): Promise<void> {
  if (!projectState) {
    return;
  }
  await loadDirectory(".");
  const found: string[] = [];
  for (const entry of projectState.dirs.get(".") ?? []) {
    if (entry.type === "directory" && CONVENTIONAL_DIRS.has(entry.name)) {
      found.push(entry.name);
      projectState.expanded.add(entry.path || entry.name);
      await loadDirectory(entry.path || entry.name);
    }
  }
  projectState.projectDirs = found;
}

/**
 * Re-read the project's directories when a write created a conventional one the list lacks.
 *
 * The list is read as the project opens, so a project that had no `pages/` or `content/` then does
 * not grow one in the list when Add new writes its first page or collection, and the Content scan
 * walks only what the list names. Resolves `true` when the list was re-read, so the caller knows a
 * repaint is due; `false` (and no listing at all) when every written path was already covered.
 *
 * @param paths - Project-relative paths just written.
 */
export async function refreshProjectDirectoriesFor(paths: readonly string[]): Promise<boolean> {
  const known = new Set(projectState?.projectDirs);
  const missing = paths.some((path) => {
    const top = path.replaceAll("\\", "/").replace(/^\.\//, "").split("/")[0] ?? "";
    return path.includes("/") && CONVENTIONAL_DIRS.has(top) && !known.has(top);
  });
  if (!missing) {
    return false;
  }
  await loadProjectDirectories();
  return true;
}

/**
 * Whether the tree currently draws the files `.gitignore` masks.
 *
 * Read through the kernel on every render rather than cached in a module variable: the setting
 * roams, so another window can change it, and this one repaints on `onSettingsChanged`.
 */
export function showIgnoredFiles(): boolean {
  return readStoredSetting(SETTINGS.showIgnoredFiles) === "true";
}

/** Set whether the tree draws the files `.gitignore` masks. */
export function setShowIgnoredFiles(show: boolean): void {
  setSetting(SETTINGS.showIgnoredFiles, show ? "true" : "");
}

/** Probe the dev server for a root project and populate projectState. */
export async function loadProject() {
  try {
    const platform = getPlatform();
    const result = await platform.probeRootProject();
    if (!result) {
      return;
    }
    const { meta, info } = result;

    // Only a site project counts as an open project for the workspace (a bare monorepo root keeps
    // The assistant in bootstrap mode).
    await enterProject({
      platform,
      site: info.isSiteProject
        ? { root: meta.root || ".", config: info.projectConfig || null }
        : null,
      state: {
        dirs: new Map(),
        expanded: new Set(),
        isSiteProject: info.isSiteProject,
        name: info.isSiteProject ? info.projectConfig?.name || meta.name : meta.name,
        projectConfig: (info.isSiteProject ? info.projectConfig : null) || null,
        projectDirs: info.directories || [],
        projectRoot: ".",
        root: meta.root,
        searchQuery: "",
        selectedPath: null,
      },
    });

    if (info.isSiteProject) {
      addRecentProject(requireProjectState().name, meta.root);
      await loadOpenedProject({ loadDirectories: loadProjectDirectories, platform });
      await openLastSessionOrHome();
      if (!info.projectConfig) {
        // A site whose project file does not read is opened with none, and shown as text
        // (`site-architecture.md` §2.3).
        const { showUnreadProjectFile } = await import("../settings/settings-document");
        await showUnreadProjectFile();
      }
      void maybePromptJxsuiteUpdate(meta.root);
    }
    // If not a site project (monorepo) — show welcome prompt, don't load tree
  } catch {
    // Not on dev server — project features disabled
  }
}

/**
 * Show the documents the operating system asks of this window, now and from here on.
 *
 * Called once the window has finished loading whatever it holds, so a document opens on top of the
 * restored session rather than being replaced by it. Called whether or not there is a project yet,
 * because a welcome window can be given one later and then be asked for a document in it.
 */
export function followOpenDocuments(): void {
  getPlatform().subscribeOpenDocument?.((path) => {
    // A window whose project did not load has been told why, and has nowhere to put a tab.
    if (!projectState) {
      return;
    }
    // It reports its own failure ("Could not open …"), as it does for every other caller.
    void openFileInTab(path);
  });
}

// ─── Open Project (PAL-based) ─────────────────────────────────────────────

/**
 * Open a project via the platform adapter, into THIS window.
 *
 * Reports whether a project was actually opened: a cancelled picker and a failed open both leave
 * the window on the project it already had, and the caller announces the outcome — "Opening the
 * project…" over a dialog the user just dismissed is a report of something that did not happen.
 *
 * @param ctx.renderLeftPanel - Repaint the Navigator.
 * @param ctx.resetProjectCaches - Drop the caches panels above this module keep for the project
 *   being left (the Site panel's index, the media listing). Injected for the reason `fs-events.ts`
 *   takes `invalidateDerivedCaches`: those panels import from the file layer, so reaching up is a
 *   cycle, and `studio.ts`'s `openRecentProject` runs the same reset.
 * @returns {Promise<boolean>} Whether the window changed project.
 */
export async function openProject({
  renderLeftPanel,
  resetProjectCaches,
}: {
  renderLeftPanel: () => void;
  resetProjectCaches?: () => void;
}): Promise<boolean> {
  if (isOpeningProject()) {
    return false;
  }
  let opening: OpeningHandle | null = null;
  try {
    const platform = getPlatform();
    // The command is gated on the capability, so a host without the member never gets here.
    const result = await platform.openProject?.();
    if (!result) {
      return false;
    } // User cancelled

    const { config, handle } = result;
    // The picker has answered: from here the Start pane shows progress and stops taking clicks.
    opening = beginProjectOpening(config.name || handle.name, [
      "Sync with the remote",
      "Install dependencies",
      "Read the project",
      "Open the home page",
    ]);
    opening?.step("Sync with the remote");

    /* Closed, not swapped for a placeholder. This used to leave one blank "Untitled" tab behind
       (`replaceAllTabs` with a `div`), which the restore or the home page then opened beside, and
       a project with neither showed only that tab. `openRecentProject` has always emptied the
       workspace like this. Left first, so closing them is not written as the session of the
       project being left (`leaveProject`). */
    leaveProject({ resetProjectCaches });
    closeAllTabs();

    await enterProject({
      left: true,
      platform,
      resetProjectCaches,
      site: { root: handle.root, config },
      state: {
        .../** @type {ProjectState} */ projectState,
        dirs: new Map(),
        expanded: new Set(),
        isSiteProject: true,
        name: config.name || handle.name,
        projectConfig: config,
        projectRoot: handle.root,
        searchQuery: "",
        selectedPath: null,
      },
    });
    await loadOpenedProject({
      loadDirectories: loadProjectDirectories,
      onPhase: (phase) => {
        // The Start pane was told "Sync with the remote" as the picker answered.
        if (phase !== "Sync with the remote") {
          opening?.step(phase);
        }
      },
      platform,
    });

    /* The Navigator's panel is the workspace frame's, applied as the project opened (§22.3): Design
       opens on the Site panel. Forcing Files here put a developer panel with no rail button on
       screen and re-opened a Navigator the frame had hidden. */
    addRecentProject(requireProjectState().name, requireProjectState().projectRoot);
    renderLeftPanel();
    // The project's name is permanent state in the status bar's PROJECT field now.

    opening?.step("Open the home page");
    await openLastSessionOrHome();
    focusOpenedDocumentTab();
    void maybePromptJxsuiteUpdate(requireProjectState().projectRoot);
    return true;
  } catch (error) {
    notify.error("Could not open the project.", {
      detail: errorMessage(error),
      source: "Open Project",
    });
    opening?.end();
    void showAlertDialog("Could not open the project", errorMessage(error));
    return false;
  } finally {
    opening?.end();
  }
}

/**
 * Give a freshly created project a git repository, so its first irreversible action is recoverable.
 *
 * Runs on the create/import path only, immediately after the backend has written the project — the
 * scaffold is not a repository and nothing else in Studio says so, while Delete and Rename are one
 * confirm click away. `activate` binds the backend to the new root first, because `gitInit` takes
 * no argument and would otherwise run against whichever project the window was serving.
 *
 * Never re-initialises, and never runs on repository-backed platforms (`createDestination: "repo"`
 * — a cloud project _is_ a GitHub repository, and its `gitInit` is a no-op by design).
 *
 * @param {string} root - Absolute root of the project just created.
 * @returns {Promise<boolean>} Whether a repository was initialised.
 */
export async function initProjectRepo(root: string): Promise<boolean> {
  const platform = getPlatform();
  if (platform.createDestination !== "path") {
    return false;
  }
  try {
    await platform.activate(root);
    const status = await platform.gitStatus();
    if (status.isRepo) {
      return false;
    }
    await platform.gitInit();
    notify.success("Initialized a git repository for this project.");
    return true;
  } catch (error) {
    // Version control is a safety net, not a precondition — a project that was written stays
    // Written. Say so rather than failing the create the user just completed.
    notify.warn("Could not initialize a git repository — the project itself was written.", {
      detail: errorMessage(error),
      source: "Source Control",
    });
    return false;
  }
}

/**
 * The project's home page path (`pages/index.<page-ext>` or `pages/index.json`), or null if none.
 * Lists `pages/` once and matches by name — a directory read returns 200 with `[]` for a missing
 * dir, so this never provokes the console 404s a blind per-candidate read would.
 */
export async function findHomePage(): Promise<string | null> {
  await loadFormats();
  // A format's own page first, as it always was, then the two native ones.
  const exts = [...documentExtensions("page"), ...NATIVE_DOCUMENT_EXTENSIONS];
  let entries: DirEntry[];
  try {
    entries = await getPlatform().listDirectory("pages");
  } catch {
    return null;
  }
  const files = new Set(entries.filter((e) => e.type === "file").map((e) => e.name));
  for (const ext of exts) {
    if (files.has(`index${ext}`)) {
      return `pages/index${ext}`;
    }
  }
  return null;
}

export async function openHomePage() {
  const home = await findHomePage();
  if (home) {
    await openFileInTab(home);
  }
}

/**
 * Reopen the documents this project was last left with, or its home page if there are none.
 *
 * §14.8: **the session survives a relaunch.** Every one of the three ways into a project — the
 * `?project=` bootstrap, the PAL picker and a recent-project open — ended at `openHomePage()`, so
 * nine open documents, a split and the mode you were in were lost each time. The per-project
 * record's own interface said "session state grows into this shape".
 *
 * ONE function for all three, because the three used to be three calls to `openHomePage` and this
 * is exactly the kind of behaviour that lands on two of them.
 *
 * A path that no longer resolves is skipped, and a session that restores NOTHING falls through to
 * the home page rather than leaving an empty window: files move, and a stale record must not cost
 * you the one page a project can always show.
 *
 * @returns Whether a SESSION was restored — `false` means the home page was opened instead.
 */
export async function openLastSessionOrHome(): Promise<boolean> {
  // `workspace.projectRoot`, and NOT a root passed in: that is the key `persistProjectShell` writes
  // Under, and the three callers each know the project by a slightly different name — `meta.root`,
  // `projectState.projectRoot`, the recent-list entry. One reader of one field cannot disagree with
  // The writer; three callers passing three spellings silently restore nothing.
  const session = persistedSession(workspace.projectRoot);
  /* The workspace it was left in, read BEFORE anything opens: every tab the restore activates
     enters its own workspace, and that entry is persisted over the stored one. */
  const left = persistedWorkspace(workspace.projectRoot);
  const restored = await restoreSessionOrHome(session);
  _showWorkspace?.(left);
  return restored;
}

/**
 * How a project open shows the workspace it was left in, once its documents are open. Installed by
 * the bootstrap (`workspace/workspace-switch.ts`'s `switchWorkspace`), because the switch opens
 * homes this module must not import; unset, the restore leaves the workspace wherever its tabs
 * did.
 */
let _showWorkspace: ((id: WorkspaceId) => void) | null = null;

/** Install (or with `null`, remove) what {@link openLastSessionOrHome} shows the workspace with. */
export function setSessionWorkspaceShow(show: ((id: WorkspaceId) => void) | null): void {
  _showWorkspace = show;
}

/** The body of {@link openLastSessionOrHome}: the session, or the home page. */
async function restoreSessionOrHome(
  session: ReturnType<typeof persistedSession>,
): Promise<boolean> {
  // Read first, THEN allow writes: the persist effect fires the moment `workspace.projectRoot` is
  // Set, and an empty workspace captured at that instant would overwrite the very record this line
  // Reads. See `markSessionRestored`.
  markSessionRestored(workspace.projectRoot);
  if (session) {
    const opened = await restoreSession(session, {
      ensureSecondPane: () => {
        receivingPane(PRIMARY_PANE);
      },
      openFile: (path, paneId) => openFileInTab(path, { focus: false, paneId }),
    });
    if (opened > 0) {
      return true;
    }
  }
  await openHomePage();
  // Whether a SESSION was restored, which is not the same as whether anything opened: the
  // `?project=` boot needs to know if it should still run its own inline open, and a home page is
  // Not an answer to that question.
  return false;
}

// ─── Row icons ────────────────────────────────────────────────────────────────

/**
 * The kit glyph one row draws, by NAME rather than by tag.
 *
 * It used to be a map of six `sp-icon-*` templates built once at module load, which is a
 * `TemplateResult` per icon whether or not the tree was ever opened. A name is a string the
 * document hands `jx-icon`, and the manifest is what resolves it — so a row costs nothing until it
 * is drawn, and `scripts/check-icons.ts` checks the key against the same manifest the rail's does.
 */
function fileIconName(name: string, type: string, expanded: boolean): string {
  if (type === "directory") {
    return expanded ? "folder-open" : "folder";
  }
  const declared = formatIcon(name);
  if (declared) {
    return declared;
  }
  const ext = name.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "css":
    case "js":
    case "json":
    case "ts": {
      return "file-code";
    }
    case "md": {
      return "file-text";
    }
    default: {
      // Every image extension the media layer knows about, so an uploaded .avif/.ico gets the
      // Same icon as a .png instead of falling through to the generic document glyph.
      return ext !== undefined && isImage(ext) ? "image" : "file";
    }
  }
}

// ─── The row model, and the window onto it ───────────────────────────────────

/**
 * One row the Files tree would draw, in display order.
 *
 * An expanded directory contributes its children immediately after its own row, so an index into
 * this array is what "the row below this one" MEANS for the keyboard — and it goes on meaning it
 * whether or not the row below happens to be painted.
 */
interface FileRow {
  /**
   * The `$map` key the document reconciles by.
   *
   * Keyed, where the recursive form was positional: a windowed list re-uses its DOM nodes for
   * DIFFERENT rows as the window slides, so positional reuse would leave the keyboard focused on an
   * element that has since become another file. The prefix is what keeps a directory's own row and
   * the "Loading…" row underneath it apart — they name the same path.
   */
  key: string;
  path: string;
  name: string;
  type: string;
  depth: number;
  expanded: boolean;
  /** A placeholder for a directory whose listing has not arrived yet. Not a `treeitem`. */
  loading: boolean;
  /** 1-based position among this row's siblings (`aria-posinset`). */
  posInSet: number;
  /** How many siblings the row has, itself included (`aria-setsize`). */
  setSize: number;
  /**
   * The declared locale whose directory this row sits under, or absent.
   *
   * A chip, not a filter term: the tree's search still matches `entry.name` alone, because a query
   * that silently also matched a language would make "why is this file here" unanswerable from what
   * is on screen.
   */
  locale?: string | undefined;
}

/**
 * The declared height of one row — the `--jx-control-h` the document gives `[part="row"]`.
 *
 * The first paint of a session windows by this constant, because nothing has been laid out yet to
 * measure; {@link fileRowHeight} measures a real row from then on and believes the measurement.
 */
export const FILE_ROW_HEIGHT = 24;

/** The rows the tree last built, in display order. */
let _fileRows: FileRow[] = [];
/** The tree element, adopted through the document's `onNodeCreated` so it is never re-found. */
let _fileList: HTMLElement | null = null;
/**
 * Every DRAWN row's element, by path.
 *
 * Held rather than queried, which is the studio-ui-guidelines.md §9.4 rule and, for a windowed
 * list, the only correct answer: the nodes are re-used for different files as the window slides, so
 * a selector run a frame later resolves to whichever file is standing there now. Entries whose
 * element has left the document are swept on the next projection.
 */
const _fileRowEls = new Map<string, HTMLElement>();
/** The scroll watch that repaints the tree as its scroller moves. */
let _fileWatch: ListWindowWatch | null = null;
/** The Navigator repaint, captured per render so the scroll watch never holds a stale one. */
let _filesRerender: (() => void) | null = null;

/**
 * The height one row actually has; the declared constant until a row has been laid out.
 *
 * Measured off a row this module already holds. The DECLARED height is what lets the FIRST render
 * window anything at all, before any row exists; the MEASUREMENT is what stops that constant
 * becoming a lie the day the density setting changes it, a user zooms, or a locale's font raises
 * the line box.
 */
function fileRowHeight(): number {
  for (const el of _fileRowEls.values()) {
    if (el.isConnected && el.offsetHeight > 0) {
      return el.offsetHeight;
    }
  }
  return FILE_ROW_HEIGHT;
}

/** Forget the rows the window has taken away, and release what was registered against them. */
function sweepRowElements(): void {
  for (const [path, el] of _fileRowEls) {
    if (!el.isConnected) {
      _fileRowEls.delete(path);
      releaseRowDnD(el);
    }
  }
}

/** The rendered row for a path, or null when the window does not currently hold it. */
function fileRowElement(path: string): HTMLElement | null {
  const el = _fileRowEls.get(path);
  return el?.isConnected === true ? el : null;
}

/** The model row for a path, or undefined. A "Loading…" row is keyed apart and never matches. */
function fileRowAt(path: string): FileRow | undefined {
  return _fileRows.find((row) => !row.loading && row.path === path);
}

/**
 * Append one directory's rows, and every expanded child directory's rows after their own row.
 *
 * The listing side effect stays exactly where the recursive template had it: a directory nobody has
 * listed yet is fetched, and a placeholder holds its place until the repaint arrives.
 */
function collectFileRows(
  dirPath: string,
  depth: number,
  rows: FileRow[],
  i18n: ResolvedI18n | null,
): void {
  const entries = requireProjectState().dirs.get(dirPath);
  if (!entries) {
    void loadDirectory(dirPath).then(() => repaintFiles());
    rows.push({
      depth,
      expanded: false,
      key: `loading:${dirPath}`,
      loading: true,
      name: "Loading…",
      path: dirPath,
      posInSet: 1,
      setSize: 1,
      type: "file",
    });
    return;
  }

  const sorted = [...entries].toSorted((a, b) => {
    if (a.type === "directory" && b.type !== "directory") {
      return -1;
    }
    if (a.type !== "directory" && b.type === "directory") {
      return 1;
    }
    return a.name.localeCompare(b.name);
  });

  /* Ignored entries are dropped HERE and not at the listing, so `projectState.dirs` goes on
     mirroring the filesystem for everything else that reads it and the toggle is a repaint. An
     ignored directory contributes no row, so nothing ever recurses into one — which is also git's
     rule that a parent's exclusion cannot be undone from inside it. */
  const visible = showIgnoredFiles()
    ? sorted
    : sorted.filter((e) => !isIgnoredEntry(dirPath, e.path, e.type === "directory"));

  const query = requireProjectState().searchQuery.toLowerCase();
  const filtered = query
    ? visible.filter((e) => e.type === "directory" || e.name.toLowerCase().includes(query))
    : visible;

  for (const [index, entry] of filtered.entries()) {
    const isDir = entry.type === "directory";
    const isExpanded = isDir && requireProjectState().expanded.has(entry.path);
    rows.push({
      depth,
      expanded: isExpanded,
      key: entry.path,
      loading: false,
      name: entry.name,
      path: entry.path,
      locale: localeOfPath(entry.path, i18n) ?? undefined,
      posInSet: index + 1,
      setSize: filtered.length,
      type: entry.type,
    });
    if (isExpanded) {
      collectFileRows(entry.path, depth + 1, rows, i18n);
    }
  }
}

/** The model index of `path`, or -1. A "Loading…" row is keyed apart and never matches. */
function fileIndexOfPath(path: string | undefined): number {
  return path === undefined ? -1 : _fileRows.findIndex((row) => !row.loading && row.path === path);
}

/** The next focusable row from `index`, walking by `step`; -1 at the ends. */
function fileStep(index: number, step: 1 | -1): number {
  for (let i = index + step; i >= 0 && i < _fileRows.length; i += step) {
    if (!_fileRows[i]!.loading) {
      return i;
    }
  }
  return -1;
}

/**
 * The row at `index`'s parent: the nearest row above it at a shallower depth; -1 at the top level.
 *
 * Over the MODEL, which is the whole reason `jx-tree` asks rather than answering. The element's own
 * `ArrowLeft` climbs to the nearest DRAWN row at a shallower level, and a directory whose contents
 * fill the viewport is precisely the case where its own row is the one scrolled off the top.
 */
function fileParentIndex(index: number): number {
  const row = _fileRows[index];
  if (!row) {
    return -1;
  }
  for (let i = index - 1; i >= 0; i--) {
    const above = _fileRows[i]!;
    if (!above.loading && above.depth < row.depth) {
      return i;
    }
  }
  return -1;
}

/**
 * Repaint the tree because its window changed.
 *
 * Deferred to a microtask so a scroll arriving mid-commit cannot re-enter the projection producing
 * the rows, and skipped during a drag: a window that slid under pragmatic-dnd would hand its
 * registrations to a different set of rows halfway through the gesture. `_dragPath` is what says a
 * drag is in flight — a state this module holds, where it used to be a class on a node it then had
 * to go and look for.
 */
function fileWindowChanged(): void {
  if (_fileList?.isConnected !== true || _dragPath !== "") {
    return;
  }
  queueMicrotask(repaintFiles);
}

/**
 * Adopt the tree: keep it watching whatever scrolls it.
 *
 * Called after every projection rather than once at mount, and that is not belt-and-braces. The
 * tree element is created ONE time — the document re-uses it for the life of the panel — and at
 * that instant it holds no rows, so it does not yet overflow and `watchListWindow` correctly
 * resolves no scroller at all. The first paint draws every row, because nothing can be measured
 * before it exists; the watch's opening measurement is what asks for the second, windowed pass.
 * Idempotent by construction — `watchListWindow` hands back the same watch for the same element and
 * scroller — so calling it again costs a comparison.
 */
function adoptFileTree(): void {
  const tree = _fileList;
  if (tree === null) {
    return;
  }
  _fileWatch = watchListWindow(_fileWatch, tree, {
    count: () => _fileRows.length,
    onChange: fileWindowChanged,
    rowHeight: fileRowHeight,
  });
}

// ─── What the document draws ─────────────────────────────────────────────────

/** One model row, as the document reads it: every field a string, and nothing left to decide. */
function fileRowView(row: FileRow): FileRowView {
  const level = String(row.depth + 1);
  if (row.loading) {
    return {
      ariaExpanded: "",
      depth: String(row.depth),
      icon: "",
      key: row.key,
      kind: "loading",
      level,
      locale: "",
      localeState: "hidden",
      name: row.name,
      path: row.path,
      posInSet: "",
      setSize: "",
      type: row.type,
    };
  }
  /* `""` for a file, and it is not "no answer": an empty `expanded` is what tells `jx-tree-item` the
     row is a LEAF, so it draws no twisty, writes no `aria-expanded`, and `ArrowRight` on it does
     nothing rather than stepping into a directory the row does not have. */
  const isDir = row.type === "directory";
  return {
    ariaExpanded: isDir ? String(row.expanded) : "",
    depth: String(row.depth),
    icon: fileIconName(row.path, row.type, row.expanded),
    key: row.key,
    kind: "item",
    level,
    locale: row.locale === undefined ? "" : localeLabel(row.locale),
    localeState: shownWhen(row.locale !== undefined),
    name: row.name,
    path: row.path,
    posInSet: String(row.posInSet),
    setSize: String(row.setSize),
    type: row.type,
  };
}

/**
 * Everything the Files document draws right now.
 *
 * Three shapes, discriminated by one word: an empty region (no project, or a monorepo root that has
 * not been pointed at a site, which differ only in the detail line), the address instruction for a
 * host that opens its project from the URL, and a tree. The rows are the WINDOW, and the scroll of
 * everything either side of it is reserved by the two spacers — so the array this hands over is a
 * dozen rows whether the project holds twelve files or ten thousand.
 */
function emptyRegionValues(emptyDetail: string): FilesPanelValues {
  const action = commandEmptyAction(activeRegistry(), "project.open", { source: "Files" });
  const values: FilesPanelValues = {
    ...emptyFilesPanelValues(),
    emptyDetail,
    hasEmptyDetail: emptyDetail !== "",
    hasOpenProjectAction: action !== null,
  };
  if (action) {
    values.openProjectAction = emptyActionView(action);
  }
  return values;
}

function filesPanelValues(): FilesPanelValues {
  sweepRowElements();
  if (!projectState) {
    _fileRows = [];
    const values = emptyRegionValues("");
    _lastValues = values;
    return values;
  }
  if (!projectState.isSiteProject && projectState.projectRoot === ".") {
    _fileRows = [];
    // A host with no Open Project (the dev server) is told how its windows DO open one instead.
    const values = canOpenProject(getPlatform())
      ? emptyRegionValues(
          "This folder has no project.json, so it is not a Jx site; open a site folder instead.",
        )
      : { ...emptyFilesPanelValues(), view: "address" as const };
    _lastValues = values;
    return values;
  }

  const state = requireProjectState();
  _fileRows = [];
  // Resolved once for the whole tree, not once per row: this runs on EVERY repaint of the
  // Navigator, and `resolveI18n` canonicalizes every declared tag through `Intl.Locale`.
  const { i18n } = resolveI18n(state.projectConfig ?? {});
  collectFileRows(".", 0, _fileRows, i18n);
  // Windowed against the element the document holds, which is the only one that exists while this
  // Is being built. There is none before the first mount, and `listWindow` then answers "all of
  // Them".
  const range = listWindow(_fileList, { count: _fileRows.length, rowHeight: fileRowHeight() });
  const drawn = _fileRows.slice(range.start, range.end);
  /* The caret is a SEED, not a clamp. `jx-tree` owns it, keeps it across every repaint that does
     not change `current`, and falls back to the first drawn row for the TAB STOP on its own — so a
     reader whose row has scrolled three hundred rows away keeps their place and still has a way
     back in with Tab. What this replaced recomputed the stop from the selection on every paint and
     clamped it into the window, which moved the reader on a wheel.

     It must still NAME a row, and the fallback is what guarantees it rather than tidiness: `move`
     reports the caret's own row as `from`, and a tree nobody has touched would report `""` and send
     every ↓ off the bottom of the window back to the first row of the project. */
  const caret =
    (state.selectedPath !== null && fileRowAt(state.selectedPath) ? state.selectedPath : "") ||
    drawn.find((row) => !row.loading)?.path ||
    "";
  const showingIgnored = showIgnoredFiles();

  const values: FilesPanelValues = {
    ...emptyFilesPanelValues(),
    currentPath: caret,
    cutPath: cutEntry() ?? "",
    dragPath: _dragPath,
    dropPath: _dropPath,
    headerState: shownWhen(state.isSiteProject),
    ignoredIcon: showingIgnored ? "eye" : "eye-slash",
    ignoredLabel: showingIgnored ? "Hide ignored files" : "Show ignored files",
    ignoredSelected: showingIgnored,
    padBottom: range.padBottom,
    padTop: range.padTop,
    projectName: state.projectConfig?.name || state.name,
    query: state.searchQuery,
    rootDrop: _rootDrop,
    rows: drawn.map((row) => fileRowView(row)),
    selectedPath: state.selectedPath ?? "",
    view: "tree",
  };
  _lastValues = values;
  return values;
}

/**
 * Say only what a DRAG changed, without rebuilding the row model.
 *
 * `onDrag` fires per pointer move. Re-projecting from scratch would re-walk every listed directory,
 * re-resolve the locales and re-slice the window on each of them, so the three fields a drag
 * actually moves are written over the last projection instead — and because the document compares
 * each of them against `$map.item.path`, what reaches the DOM is one attribute per drawn row.
 */
function syncFilesDragState(): void {
  if (!_standingFiles || !_lastValues) {
    return;
  }
  _lastValues = {
    ..._lastValues,
    dragPath: _dragPath,
    dropPath: _dropPath,
    rootDrop: _rootDrop,
  };
  _standingFiles.handle.update(_lastValues);
}

/** Repaint the Navigator, which is what brings a new projection to the mounted document. */
function repaintFiles(): void {
  _filesRerender?.();
}

// ─── The panel's own verbs ───────────────────────────────────────────────────

/** Re-read every listed directory, and the `.gitignore` rules with them. */
async function refreshFileTree(): Promise<void> {
  const state = requireProjectState();
  state.dirs.clear();
  /* The rules go with the listings. Refresh is what an author reaches for after editing a
     `.gitignore` by hand, and a tree that came back still hiding by the old rules would read as
     the button not having worked. */
  resetIgnoreCache();
  await loadDirectory(".");
  for (const dir of state.expanded) {
    await loadDirectory(dir);
  }
  repaintFiles();
}

/**
 * What a click or Enter on a row MEANS.
 *
 * One verb for both kinds of row, decided here rather than in the document: a directory opens, a
 * file opens in a tab, and a row whose model has since gone does nothing at all.
 */
function activateFileRow(path: string): void {
  const row = fileRowAt(path);
  if (!row) {
    return;
  }
  if (row.type === "directory") {
    void toggleTreeDirectory(path).then(() => repaintFiles());
    return;
  }
  void openFileInTab(path);
}

/**
 * `jx-tree` says a row should be OPENED or CLOSED; this is what that means to a directory.
 *
 * One entry point for the twisty, `ArrowRight` and `ArrowLeft` alike, because the element resolves
 * all three into the state the row should be PUT INTO before it asks. The guard is still load
 * bearing: a leaf's twisty box is drawn empty and still answers a click, so a file can arrive here
 * asking to be expanded and must be told nothing happens.
 */
function expandFileRow(path: string, expanded: boolean): void {
  const state = requireProjectState();
  if (fileRowAt(path)?.type !== "directory" || state.expanded.has(path) === expanded) {
    return;
  }
  if (!expanded) {
    state.expanded.delete(path);
    // It used to leave the repaint to "the caller who sets up keyboard", and there was no such
    // Caller: ← changed the state and left the children on screen until something else happened to
    // Redraw the panel.
    repaintFiles();
    return;
  }
  // The expansion repaints THROUGH the panel. It used to synthesise a click on the focused row to
  // Get a repaint, which ran that row's own toggle a second time and only did the right thing
  // Because the handler's captured `isExpanded` was already stale.
  void toggleTreeDirectory(path).then(() => repaintFiles());
}

/**
 * The reader meant that row.
 *
 * The tree is single-select, so `jx-tree` has already resolved every modifier to one replace before
 * this is reached. Selection follows the caret here where it used to lag behind it: the tab stop
 * was computed FROM `selectedPath`, so an arrow key moved the focus and left the highlight on the
 * row the reader had left.
 *
 * The selection is also the only thing this module remembers about where the caret IS. It does not
 * need a second variable: `jx-tree` owns the caret and keeps it across every repaint that does not
 * change `current`, so what the projection owes it is a SEED — a row to start on, and a row to come
 * back to when the one it was on has gone.
 */
function selectFileRow(path: string): void {
  if (!projectState || requireProjectState().selectedPath === path) {
    return;
  }
  requireProjectState().selectedPath = path;
  repaintFiles();
}

/**
 * The caret has to reach a row the window did not draw.
 *
 * `jx-tree` walks the DRAWN rows and stops at the ends of the slice; when a pad says the model
 * continues that way it dispatches this instead of performing anything, because where the row is
 * and how far to scroll are facts about the model. Each key is answered here exactly as the element
 * would have answered it over a slice that held everything.
 */
function moveFileCaret(from: string, key: string): void {
  const index = fileIndexOfPath(from);
  let target: number;
  switch (key) {
    case "Home": {
      target = fileStep(-1, 1);
      break;
    }
    case "End": {
      target = fileStep(_fileRows.length, -1);
      break;
    }
    case "ArrowUp": {
      target = fileStep(index, -1);
      break;
    }
    case "ArrowLeft": {
      target = fileParentIndex(index);
      break;
    }
    // ↓ and → both ask for the next drawn row; over the model they are the same step.
    case "ArrowDown":
    case "ArrowRight": {
      target = fileStep(index, 1);
      break;
    }
    default: {
      return;
    }
  }
  focusFileRow(target);
}

/**
 * A printable character on a windowed tree: find the model row it names, and go there.
 *
 * `jx-tree` resolves typeahead itself only when the drawn rows ARE the model; past that it
 * dispatches, and the reason is sharper than the one behind `move`. A move off the end of the slice
 * announces itself — there is nothing to land on. A letter never does: the element's search over
 * the drawn rows always answers, and over `node_modules` the answer is whichever of the eleven
 * painted rows happened to start with that letter.
 *
 * The search is the element's own, moved onto the full list: forward from the caret, wrapping once,
 * matching the row's NAME — which is the string the row draws and announces, so the caret can never
 * land somewhere the reader was not told about — and skipping the "Loading…" placeholders, which
 * are not tree items and which the arrows already step over.
 *
 * @param {string} from - The row the caret is on
 * @param {string} char - The character typed, lowercased
 */
function typeaheadFileCaret(from: string, char: string): void {
  const start = fileIndexOfPath(from);
  const total = _fileRows.length;
  for (let step = 1; step <= total; step++) {
    const at = (start + step + total) % total;
    const row = _fileRows[at];
    if (row && !row.loading && row.name.trim().toLowerCase().startsWith(char)) {
      focusFileRow(at);
      return;
    }
  }
}

/**
 * Reveal the model row at `index` and put the caret on it.
 *
 * The SELECTION moves with it, and that is not a flourish: `jx-tree` raises `select` alongside
 * `change` on every arrow it can perform itself, so a step the window could not satisfy must not be
 * the one step that silently does not. It is also what moves the CARET, because the projection
 * seeds `currentPath` from the selection — and that write is the whole of this panel's side of the
 * handoff.
 *
 * **The keyboard is deliberately not touched here.** This is the answer to a `move` or a
 * `typeahead` the tree could not perform, and `jx-tree` keeps the keyboard across both: it focuses
 * the caret row once its own sync has written the roving `tabindex` onto the revealed element,
 * which is the only moment focusing it does anything. What this function used to do instead was
 * pend the path and spend the request from `onNodeCreated` — one reconcile step before the row had
 * a `tabindex` at all — so the `focus()` was a silent no-op and the caret jump never landed.
 */
function focusFileRow(index: number): void {
  const row = _fileRows[index];
  if (!row) {
    return;
  }
  selectFileRow(row.path);
  if (fileRowElement(row.path)) {
    return;
  }
  revealListRow(_fileList, index, fileRowHeight());
  repaintFiles();
}

/** Expand or collapse one directory, listing it the first time it is opened. */
async function toggleTreeDirectory(path: string): Promise<void> {
  const state = requireProjectState();
  if (state.expanded.has(path)) {
    state.expanded.delete(path);
    return;
  }
  state.expanded.add(path);
  if (!state.dirs.has(path)) {
    await loadDirectory(path);
  }
}

// ─── Drag and drop: the island the document draws a home for ─────────────────

/**
 * What is registered against each drawn row, so it can be released when the row leaves the window.
 *
 * Keyed by the ELEMENT rather than by the path: a windowed list re-uses nodes, and the question
 * this map answers is "has this node's registration already been taken back", which is about the
 * node.
 */
const _rowDnd = new Map<HTMLElement, () => void>();
/** What is registered against the tree itself: the project root's two drop targets, and the monitor. */
let _treeDnd: { element: HTMLElement; cleanup: () => void } | null = null;
/** The row being dragged, the row a drag is over, and whether the background is. */
let _dragPath = "";
/**
 * The row the pointer is over, whether or not it will take the drop.
 *
 * Two facts, not one, because the tree background is a drop target that CONTAINS every row: a
 * refused row still has to occlude it, or a drop the row said no to lands in the project root.
 * {@link _dropPath} is the row that will take the drop; this is the row that is in the way.
 */
let _overRow = "";
let _dropPath = "";
/** Whether the tree background is under the drag; {@link _rootDrop} is what that projects to. */
let _overRoot = false;
let _rootDrop = "";

/** Whether a drag carries OS files (as opposed to a pragmatic in-app drag). */
export function isFileDrag(e: DragEvent): boolean {
  return [...(e.dataTransfer?.types ?? [])].includes("Files");
}

/**
 * Attach external-file drop handling to one element. Pragmatic-dnd only sees pragmatic sources, so
 * an OS file drag needs the native listeners; `dir` is where a drop lands (the row itself for a
 * directory, its parent for a file, `.` for the tree background).
 *
 * The affordance is reported rather than drawn: `setActive` writes the state the document renders
 * from, where this used to add and remove a class. That is the same correction the Library made — a
 * highlight a handler adds is a highlight another handler has to remember to take away, and a drag
 * that left the window never fired the handler that would have.
 */
function registerFileDropTarget(
  element: HTMLElement,
  dir: string,
  setActive: (active: boolean) => void,
): () => void {
  const onDragOver = (e: DragEvent) => {
    if (!isFileDrag(e)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "copy";
    }
    setActive(true);
  };
  /* Only for OS files. An in-app drag fires `dragleave` too, on every step between two children,
     and clearing here put out the highlight the pragmatic target had just lit. */
  const onDragLeave = (e: DragEvent) => {
    if (isFileDrag(e)) {
      setActive(false);
    }
  };
  const onDrop = (e: DragEvent) => {
    setActive(false);
    const files = e.dataTransfer?.files;
    if (!files?.length) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    void uploadFilesToDir(files, dir, repaintFiles);
  };
  element.addEventListener("dragover", onDragOver);
  element.addEventListener("dragleave", onDragLeave);
  element.addEventListener("drop", onDrop);
  return () => {
    element.removeEventListener("dragover", onDragOver);
    element.removeEventListener("dragleave", onDragLeave);
    element.removeEventListener("drop", onDrop);
  };
}

/** {@link canMoveInto} for a ROW: only a directory has an inside to move something into. */
function acceptsDrop(source: ElementDragPayload, targetPath: string, targetType: string): boolean {
  const srcPath = source.data.path;
  return targetType === "directory" && isString(srcPath) && canMoveInto(srcPath, targetPath);
}

/**
 * Say which row the drag is over and whether that row will take it, and let the document redraw.
 *
 * The root affordance is DERIVED here rather than set alongside: a drag over a row is never also a
 * drag over the background, and the two flags used to be written independently — so a row that
 * refused the drop left the tree lit up saying the project root would take it, which after the
 * refusal became final is no longer true either.
 */
function setRowUnderDrag(row: string, accepted: boolean): void {
  const dropPath = accepted ? row : "";
  if (_overRow === row && _dropPath === dropPath) {
    return;
  }
  _overRow = row;
  _dropPath = dropPath;
  syncRootDrop();
}

/** Say whether a drag is over the tree background, which is the project root. */
function setRootUnderDrag(active: boolean): void {
  if (_overRoot === active) {
    return;
  }
  _overRoot = active;
  syncRootDrop();
}

/** Recompute the background's affordance from the two facts, and project both. */
function syncRootDrop(): void {
  _rootDrop = _overRoot && _overRow === "" ? "true" : "";
  syncFilesDragState();
}

/**
 * Upload files into `dir` and reveal them: expand the target directory so the new entries are
 * visible. The listing refresh itself runs in the shared post-upload handler.
 */
export async function uploadFilesToDir(
  files: FileList | File[],
  dir: string,
  renderLeftPanel: () => void,
): Promise<void> {
  const uploaded = await uploadAssets([...files], { dir });
  if (uploaded.length === 0) {
    return;
  }
  if (dir !== ".") {
    requireProjectState().expanded.add(dir);
  }
  renderLeftPanel();
}

/**
 * Open the OS file picker and upload the choice into `dir` (the tree's "Upload Files…" item). The
 * input is created per invocation and discarded after — the tree is re-rendered often.
 */
export function pickAndUploadTo(dir: string, renderLeftPanel: () => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.accept = uploadAccept();
  input.addEventListener("change", () => {
    if (input.files?.length) {
      void uploadFilesToDir(input.files, dir, renderLeftPanel);
    }
  });
  input.click();
}

/**
 * Adopt one row element the document has just created: remember it, make it a drag source, and give
 * it the two drop behaviours its KIND earns.
 *
 * Every row is a source, an external-file target and an in-app target. Only a DIRECTORY accepts an
 * in-app drop, because a file has no inside to move something into — but a file row registers the
 * target anyway and refuses in its data, because a row that is not a target at all is a row the
 * drop falls straight through, onto the tree, which is the project root. The registration happens
 * as the node is created, which is the one moment at which "this element is that path" is certainly
 * true.
 */
function adoptFileRow(element: HTMLElement, path: string, type: string): void {
  trackTwistyPress();
  releaseRowDnD(element);
  _fileRowEls.set(path, element);

  const cleanups = [
    draggable({
      /* A press on the twisty is a toggle, never a drag: it is a 14px target and a press that
         drifts a few pixels would start a native drag and swallow the click. */
      canDrag: ({ input }) => !dragStartsOnTwisty(input),
      element,
      getInitialData() {
        return { entryType: type, path, type: "file-tree" };
      },
      onDragStart() {
        _dragPath = path;
        syncFilesDragState();
      },
      onDrop() {
        _dragPath = "";
        setRowUnderDrag("", false);
        syncFilesDragState();
      },
    }),
    // Files dropped from the OS land in the row's own directory; a file row targets its parent so
    // Dropping next to a sibling puts the upload beside it.
    registerFileDropTarget(element, type === "directory" ? path : parentDir(path), (active) => {
      setRowUnderDrag(active ? path : "", active);
    }),
    /**
     * The in-app target — on EVERY row, accepting or not.
     *
     * A row that answered `canDrop: false` was not a drop target at all, and pragmatic-dnd
     * documents what happens next: "blocking dropping on a drop target will not block dropping on
     * child or parent drop targets". The next target up is the tree element, whose target IS the
     * project root — so a refused drop became a move to the root, silently, with no affordance
     * anywhere on screen to warn the reader it would. Answering `true` and carrying the verdict in
     * the DATA keeps the innermost target innermost, which is what makes a refusal final.
     */
    dropTargetForElements({
      canDrop({ source }) {
        return source.data.type === "file-tree";
      },
      element,
      getData({ source }) {
        return acceptsDrop(source, path, type)
          ? { targetDir: path, type: "file-tree-target" }
          : { type: "file-tree-refused" };
      },
      /* The source row is under the pointer before anything moves, and it says so at once, or the
         background lights for a frame behind it. */
      onDragStart({ source }) {
        setRowUnderDrag(path, acceptsDrop(source, path, type));
      },
      onDrag({ source }) {
        setRowUnderDrag(path, acceptsDrop(source, path, type));
      },
      onDragEnter({ source }) {
        setRowUnderDrag(path, acceptsDrop(source, path, type));
      },
      onDragLeave() {
        setRowUnderDrag("", false);
      },
      onDrop() {
        setRowUnderDrag("", false);
      },
    }),
  ];

  const onKeyDown = (event: KeyboardEvent) => answerFileChord(event, path);
  element.addEventListener("keydown", onKeyDown);
  cleanups.push(() => element.removeEventListener("keydown", onKeyDown));

  _rowDnd.set(element, combine(...cleanups));
}

/** Take back everything registered against one row element. */
function releaseRowDnD(element: HTMLElement): void {
  const cleanup = _rowDnd.get(element);
  if (cleanup) {
    cleanup();
    _rowDnd.delete(element);
  }
}

/**
 * Adopt the tree element: the window's scroller, the project root's drop target, and the monitor
 * that turns a completed drag into a move.
 *
 * Registered once, against the element the document created. The pass this replaced ran on every
 * repaint and re-registered every row from scratch, which is what made a drag mid-scroll drop its
 * own sources.
 */
function adoptFileTreeElement(element: HTMLElement): void {
  if (_treeDnd?.element === element) {
    return;
  }
  releaseFileTreeDnD();
  _fileList = element;

  /* The background keeps an honest `canDrop`: it is the OUTERMOST target, so there is nothing
     inside it for a refusal here to leak to. Its affordance is suppressed while a row is under the
     pointer — {@link syncRootDrop} — because the row is what the drop will reach. */
  const rootCleanup = dropTargetForElements({
    canDrop({ source }) {
      const srcPath = source.data.path;
      return source.data.type === "file-tree" && isString(srcPath) && canMoveInto(srcPath, ".");
    },
    element,
    getData() {
      return { targetDir: ".", type: "file-tree-target" };
    },
    /* A drag that starts on a row begins inside this target, and pragmatic-dnd reports that as a
       start and never as an enter. Without this the empty space below the tree never lit. */
    onDragStart() {
      setRootUnderDrag(true);
    },
    onDragEnter() {
      setRootUnderDrag(true);
    },
    onDragLeave() {
      setRootUnderDrag(false);
    },
    onDrop() {
      setRootUnderDrag(false);
    },
  });

  const monitorCleanup = monitorForElements({
    onDrop({ source, location }) {
      const [target] = location.current.dropTargets;
      if (!target) {
        return;
      }
      if (source.data.type !== "file-tree") {
        return;
      }
      /* The INNERMOST target and no other. `dropTargets` is bubble-ordered, so reading [0] and
         then refusing what it says is what keeps a row's "no" from becoming the tree's "yes". */
      if (target.data.type !== "file-tree-target") {
        return;
      }

      // A file-tree row's drag source always carries its string `path`, and an accepting row's
      // Target its string `targetDir` (see `adoptFileRow`); anything else is not a move.
      const srcPath = source.data.path;
      const targetDirPath = target.data.targetDir;
      if (!isString(srcPath) || !isString(targetDirPath) || !canMoveInto(srcPath, targetDirPath)) {
        return;
      }
      void moveFileEntry(srcPath, movedPath(srcPath, targetDirPath), repaintFiles);
    },
  });

  _treeDnd = {
    cleanup: combine(
      rootCleanup,
      monitorCleanup,
      // The tree background is the project root's drop target for OS files. Row handlers
      // StopPropagation, so a drop on a row never also fires here.
      registerFileDropTarget(element, ".", setRootUnderDrag),
    ),
    element,
  };
  adoptFileTree();
}

/** Take back the tree's own registrations and its scroll watch. */
function releaseFileTreeDnD(): void {
  _treeDnd?.cleanup();
  _treeDnd = null;
  for (const cleanup of _rowDnd.values()) {
    cleanup();
  }
  _rowDnd.clear();
  _fileWatch?.window.destroy();
  _fileWatch = null;
  _fileList = null;
  _dragPath = "";
  _overRow = "";
  _dropPath = "";
  _overRoot = false;
  _rootDrop = "";
}

/**
 * Move a file/directory and update all affected state.
 *
 * @param {string} oldPath
 * @param {string} newPath
 * @param {() => void} renderLeftPanel
 * @returns Whether the move landed.
 */
async function moveFileEntry(
  oldPath: string,
  newPath: string,
  renderLeftPanel: () => void,
): Promise<boolean> {
  const name = newPath.split("/").pop() ?? newPath;
  const newParent = parentDir(newPath);
  const failure = { path: oldPath, source: "Files" };
  let listed: DirEntry[];
  try {
    listed = await getPlatform().listDirectory(newParent);
  } catch (error) {
    // A row was dropped on, so the folder exists: a failed listing says nothing about what is in it.
    notify.error(`Could not move ${oldPath}.`, {
      ...failure,
      detail: `The folder could not be read to check for ${name}: ${errorMessage(error)}`,
    });
    return false;
  }
  /* A move is the same filesystem rename a Rename is, so it replaces its destination in silence.
     Without regard to case, as `renameRefusal` compares: a case-insensitive disk takes one for the
     other. A dragged dotfile needs no refusal of its own, since only a host that lists dotfiles can
     show a row to drag. */
  const lower = name.toLowerCase();
  const occupant = listed.find((entry) => entry.name.toLowerCase() === lower);
  if (occupant !== undefined) {
    const where = newParent === "." ? "The project root" : `${newParent}/`;
    notify.error(`Could not move ${oldPath}.`, {
      ...failure,
      detail: `${where} already has ${occupant.name}, and a move would replace it.`,
    });
    return false;
  }
  try {
    const report = await commitRename(oldPath, newPath);
    // Auto-expand target directory
    if (newParent !== ".") {
      requireProjectState().expanded.add(newParent);
    }
    renderLeftPanel();
    notifyMoveOutcome(`Moved to ${newPath}`, report, newPath);
    return true;
  } catch (error) {
    notify.error(`Could not move ${oldPath}.`, { ...failure, detail: errorMessage(error) });
    return false;
  }
}

// ─── Context menu ─────────────────────────────────────────────────────────────

let _fileMenu: MenuHandle | null = null;

function dismissFileContextMenu(): void {
  _fileMenu?.close();
  _fileMenu = null;
}

/**
 * A file row addresses ONE thing, and this is everything it can say about it — keyed by the
 * ARGUMENT NAME that asks for it.
 *
 * `menus: ["context/file"]` names a placement, and a placement nothing renders is the same defect
 * as a command nothing registers, one layer down: `content.openEntry` declared this menu and the
 * tree drew a hand-built list beside it, so the row simply never existed. Rendering the placement
 * is the fix, and it needs the one thing the element menu does not — an argument.
 * `content.openEntry` wants a `path`, `collection.editInGrid` wants a `name`, and only the row
 * knows either.
 *
 * A fact is stated ONLY when it is true of this row, and that is what decides whether a command
 * appears at all: `styles/main.css` is an entry of no collection, so it states no `path`, so "Open
 * Entry Form" is not offered on it. A command whose required arguments this row cannot answer is
 * skipped — never rendered into a refusal the author cannot act on.
 */
function fileRowFacts(entry: { path: string; type: string }): CommandArgValues {
  const facts: CommandArgValues = { entry: entry.path };
  /* `into` is stated only where Paste would be accepted: with nothing cut it is stated everywhere
     (Paste then renders disabled with its `requires`), and with a cut pending it is stated exactly
     where a drop would land, through the one predicate (studio.md §9.1.1 rule 2). */
  const into = pasteTargetOf(entry);
  const pending = cutEntry();
  if (pending === null || canMoveInto(pending, into)) {
    facts.into = into;
  }
  if (entry.type === "directory") {
    // The collection's own SOURCE ROOT, not any directory beneath it: "Edit Collection in Grid"
    // Opens the whole collection, so offering it on `content/posts/2026` would be a row whose label
    // Says one thing and whose action does another.
    const collection = collectionForDirectory(entry.path);
    if (collection?.isSourceRoot === true && !collection.fileBacked) {
      facts.name = collection.name;
    }
    return facts;
  }
  /* Every file row states `file`, because `document.openToSide` takes one and the row is the only
     thing that knows it — the same reason `content.openEntry`'s `path` is stated here. A command
     whose required arguments this row cannot answer is skipped, so without this fact the
     "Open to the Side" row would never render on any file. */
  facts.file = entry.path;
  if (collectionOfPath(entry.path)) {
    facts.path = entry.path;
  }
  /*
   * `source`, and deliberately not `path`.
   *
   * The bag is keyed by ARGUMENT NAME, and `path` already means one specific thing here — "an entry
   * of a collection" — which is what keeps "Open Entry Form" off `styles/main.css`. A convert
   * command reusing that key would state it for every convertible file and put the entry form on
   * all of them. A different question gets a different name.
   */
  if (convertTargets(entry.path).length > 0) {
    facts.source = entry.path;
  }
  return facts;
}

/** Where a Paste on this row lands: a folder's own path, or a file's parent (`.` at the root). */
function pasteTargetOf(row: { path: string; type: string }): string {
  return row.type === "directory" ? row.path : parentDir(row.path);
}

/** The Files tree's own ⌘X: run `file.cut` on the row the chord was pressed on. */
function cutFileRow(path: string): void {
  void runActiveReported("file.cut", { entry: path }, "Files");
}

/**
 * The tree's own ⌘V, and only while something is cut. A paste the menu would never offer (onto the
 * cut row, or into the folder already holding it) is said in a sentence rather than run, because a
 * refused keystroke is not a Problem to fix.
 */
function pasteIntoRow(path: string): void {
  const cut = cutEntry();
  const row = fileRowAt(path);
  // The chord answers only while a cut is pending, on a row the tree is drawing.
  if (cut !== null && row) {
    const into = pasteTargetOf(row);
    if (canMoveInto(cut, into)) {
      void runActiveReported("file.paste", { into }, "Files");
    } else {
      notify.info(`${cut.split("/").pop() ?? cut} cannot be pasted there.`, {
        key: "file-clipboard",
        source: "Files",
      });
    }
  }
}

/** Escape: let go of a pending cut. The chord answers only while one is pending. */
function cancelCut(): void {
  setCutEntry(null);
  repaintFiles();
  notify.info("Cut cancelled", { key: "file-clipboard", source: "Files" });
}

/** The tree's chords for moving without a drag, answered by the row the key was pressed on. */
function answerFileChord(event: KeyboardEvent, path: string): void {
  const modifier = (event.ctrlKey || event.metaKey) && !event.altKey;
  const key = event.key.toLowerCase();
  const answered =
    modifier && key === "x"
      ? () => cutFileRow(path)
      : cutEntry() === null
        ? null
        : modifier && key === "v"
          ? () => pasteIntoRow(path)
          : key === "escape"
            ? cancelCut
            : null;
  if (answered === null) {
    // Not ours: ⌘V and Escape with nothing cut fall through to whatever owns them.
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  answered();
}

/** The pair's one dependency on this tree: the move a drag makes, and a repaint. */
export function fileMoveDeps(): FileMoveDeps {
  return {
    move: (from, to) => moveFileEntry(from, to, repaintFiles),
    repaint: repaintFiles,
  };
}

/** One of the tree's OWN verbs, as the kit menu reads a row. */
function treeMenuRow(
  id: string,
  title: string,
  run: () => void,
  extra: Partial<MenuRowProjection> = {},
): MenuRowProjection {
  return { destructive: false, disabled: false, dividerAbove: false, id, run, title, ...extra };
}

/**
 * The declared `context/file` commands this row can offer.
 *
 * Everything a row prints comes off the record — its title, its position (`forPlacement` sorts by
 * `group`), whether it is enabled and the sentence saying why not. Nothing here names a command, so
 * a new `context/file` record appears in the tree with no edit to this file.
 */
function placedFileRows(entry: { path: string; type: string }): MenuRowProjection[] {
  const registry = activeRegistry();
  if (!registry) {
    return [];
  }
  const facts = fileRowFacts(entry);
  const rows: MenuRowProjection[] = [];
  for (const command of registry.forPlacement("context/file")) {
    const schema = command.args;
    if (!(schema?.required ?? []).every((key) => key in facts)) {
      continue;
    }
    const args: CommandArgValues = {};
    for (const key of Object.keys(schema?.properties ?? {})) {
      if (key in facts) {
        args[key] = facts[key];
      }
    }
    const reason = registry.disabledReason(command.id);
    rows.push(
      reason === undefined
        ? treeMenuRow(command.id, command.title, () => {
            void runReported(registry, command.id, args, "Files");
          })
        : {
            destructive: false,
            disabled: true,
            dividerAbove: false,
            id: command.id,
            // A disabled row says what it needs, the same sentence the palette and the agent
            // Print — `requires`, off the record, never re-worded here.
            requires: reason,
            title: command.title,
          },
    );
  }
  return rows;
}

/**
 * Everything one row can be asked to do, in the order it is offered.
 *
 * The declared rows sit between what the TREE does to a file (open it, create in it, upload to it)
 * and what it does to the file's existence (rename, delete) — and the boundary between the last two
 * groups is the `dividerAbove` on Rename, which is what the `"—"` sentinel row used to stand for.
 */
function fileMenuRows(entry: { name: string; path: string; type: string }): MenuRowProjection[] {
  const isDir = entry.type === "directory";
  const rows: MenuRowProjection[] = [];
  if (isDir) {
    rows.push(
      treeMenuRow("files.newFile", "New File\u2026", () => {
        void createNewFile(entry.path, repaintFiles);
      }),
      treeMenuRow("files.upload", "Upload Files\u2026", () => {
        pickAndUploadTo(entry.path, repaintFiles);
      }),
    );
    if (entry.path === "pages" || entry.path.endsWith("/pages")) {
      // The one hand-built row left: no command declares "open the pages grid". `grid-open.ts`'s
      // `collection.editInGrid` has no pages sibling, so there is nothing here to render yet.
      rows.push(
        treeMenuRow("files.pagesGrid", "Edit Pages in Grid", () => {
          openPagesGrid();
        }),
      );
    }
  } else {
    rows.push(
      treeMenuRow("files.open", "Open", () => {
        void openFileInTab(entry.path);
      }),
    );
  }
  rows.push(
    ...placedFileRows(entry),
    treeMenuRow(
      "files.rename",
      "Rename\u2026",
      () => {
        void renameFile(entry, repaintFiles);
      },
      { dividerAbove: true },
    ),
    treeMenuRow(
      "files.delete",
      "Delete",
      () => {
        void deleteFile(entry, repaintFiles);
      },
      { destructive: true },
    ),
  );
  return rows;
}

/**
 * Open the file menu at the pointer.
 *
 * The KIT menu, not a popover of this module's own: `openMenu()` owns the panel, the roving focus,
 * the typeahead, the light dismissal and Escape, and it is the answer this shell already settled on
 * (studio-ui-guidelines.md §8.4). What went with the `sp-popover` it replaces is the hand-written
 * clamp — a `ref` that measured the panel a frame after it opened and moved it back inside the
 * viewport — because the kit does that for every menu instead of this one doing it for itself.
 */
function showFileContextMenu(path: string, x: number, y: number): void {
  const row = fileRowAt(path);
  if (!row) {
    return;
  }
  dismissFileContextMenu();
  const opener = fileRowElement(path);
  _fileMenu = openMenu({
    label: "File actions",
    onClosed: (handle) => {
      if (_fileMenu === handle) {
        _fileMenu = null;
      }
    },
    opener,
    origin: { x, y },
    region: "files",
    rows: fileMenuRows({ name: row.name, path: row.path, type: row.type }),
  });
}

// ─── File CRUD ────────────────────────────────────────────────────────────────

/** The default body for a path no format claims — a document, since that is what Jx authors. */
const BLANK_DOCUMENT = JSON.stringify(
  { children: [{ children: [], tagName: "p" }], tagName: "div" },
  null,
  2,
);

/**
 * One creation, named.
 *
 * `dir` is required and has no default. That is the whole point of the type: the Library used to
 * derive its destination from whichever CATEGORY filter happened to be active — and "All" derived
 * nothing, so a new page landed wherever the writer's fallback pointed. A creation flow that cannot
 * say where the file is going has no business asking for its name.
 */
export interface NewFileRequest {
  /** Destination directory, project-relative. `"."` is the project root. */
  dir: string;
  /** Dialog title — "New File", "New Page", "New Post". Defaults to "New File". */
  title?: string;
  /** Pre-filled value. In picker modes it is a STEM; the picker supplies the extension. */
  suggestedName?: string;
  /**
   * How the extension is settled. Absent means the field asks for a whole file name and takes it
   * verbatim with no picker at all — which is what a caller that already knows the name wants
   * (`i18n.createTranslation` composes `about.json` from the file it is translating).
   */
  format?: FormatChoice;
  /** Body to write. Defaults to the resolved format's `newFileTemplate`. */
  content?: string;
  /** Who is creating, for the Problem's `source` line. Defaults to "Files". */
  source?: string;
}

/** The two picker modes — the ones where the field asks for a NAME and the picker owns the suffix. */
type PickerChoice = Extract<FormatChoice, { kind: "choose" } | { kind: "locked" }>;

/** The picker's rows for a request, with the Other… sentinel set apart by a divider. */
function formatRowsFor(choice: PickerChoice): ChoiceOption[] {
  const rows =
    choice.kind === "locked"
      ? [
          {
            ext: choice.ext,
            label: `${formatByExtension(choice.ext)?.name ?? choice.ext} (${choice.ext})`,
          },
        ]
      : creationFormats(choice.docKind);
  return [
    ...rows.map((row) => ({ label: row.label, value: row.ext })),
    { dividerBefore: true, label: "Other…", value: OTHER_FORMAT },
  ];
}

/**
 * Which row starts selected: the caller's stated default, else the extension its prefill already
 * carries when that is a row, else the first row. A `locked` choice has one format row, so it
 * always lands there.
 */
function initialPickFor(choice: PickerChoice, rows: ChoiceOption[], suggested: string): string {
  const stated = choice.kind === "choose" ? choice.defaultExt : choice.ext;
  if (stated !== undefined && rows.some((row) => row.value === stated)) {
    return stated;
  }
  const fromPrefill = extensionOfName(suggested);
  if (fromPrefill !== "" && rows.some((row) => row.value === fromPrefill)) {
    return fromPrefill;
  }
  return rows[0]?.value ?? OTHER_FORMAT;
}

/**
 * Create one file, from the one flow the Files tree, the Library and the content collections use.
 *
 * Three behaviours the callers used to disagree about, settled here:
 *
 * - **The extension is CHOSEN, not typed.** The project's format registry is what the picker is
 *   built from, so a project that installs a markdown extension offers markdown here with no edit
 *   to this file — and one that installs nothing offers `JSON` and `Other…`, which is the truth.
 *   `Other…` restores the verbatim field for everything that is not a Jx document.
 * - **A name that is already taken is refused in the FIELD**, not discovered afterwards. Both
 *   predecessors called `writeFile` straight onto the composed path, so creating `about.md` in a
 *   directory that had one silently replaced it — with no undo, because the file was never open.
 *   The destination is listed once before the prompt so `validate` can say so while it can still be
 *   fixed. The comparison is case-INSENSITIVE, because APFS and NTFS are and the write clobbers.
 * - **A failure is a Problem carrying the path**, not a toast that scrolls away, since the thing
 *   the author must do next is about that path.
 *
 * @returns The created path, or `null` when the author cancelled or the write failed.
 */
export async function createFileIn(request: NewFileRequest): Promise<string | null> {
  const { dir, format: choice, source = "Files" } = request;
  await loadFormats();

  // One listing, before the field opens: the names it must refuse are known while typing.
  const taken = await listTakenNames(dir);

  const picker = choice !== undefined && choice.kind !== "fixed" ? choice : null;
  const rows = picker === null ? null : formatRowsFor(picker);
  const initialPick =
    picker === null || rows === null
      ? ""
      : initialPickFor(picker, rows, request.suggestedName ?? "");

  const check: NewFileNameCheck = { choice, dir, known: knownDocumentExtensions(), rows, taken };
  const validate = (value: string, picked: string) => validateNewFileName(value, picked, check);

  let picked = initialPick;
  const promptOptions: PromptDialogOptions = {
    confirmLabel: "Create",
    message: dir === "." ? "Creating in the project root." : `Creating in ${dir}/`,
    // With a picker there is no extension in the field to preserve, so the whole name is the stem.
    select: rows === null ? "stem" : "all",
    validate,
    value: request.suggestedName ?? "untitled.json",
  };
  if (rows !== null) {
    promptOptions.choice = {
      initial: initialPick,
      label: "Format",
      onChange: (next: string) => {
        picked = next;
      },
      options: () => rows,
    };
  }
  if (request.suggestedName !== undefined) {
    promptOptions.placeholder = request.suggestedName;
  }
  const entered = await showPromptDialog(request.title ?? "New File", promptOptions);
  if (!entered) {
    return null;
  }

  const fileName = composeNewFileName(entered, picked, choice);
  const path = dir === "." ? fileName : `${dir}/${fileName}`;
  const format = formatForPath(fileName);
  const suppliedBody = request.content;
  /*
   * What a new file starts as, in precedence order.
   *
   * The `.json` split is the one thing the picker changed. A `.json` the reader CHOSE from the
   * format picker is a Jx document and gets one; a `data.json` typed through Other… is not, and
   * gets `{}` — which is at least openable, where the `""` a non-document extension gets would be a
   * file that reports "no format" the moment it is clicked.
   */
  const chosenAsDocument = choice !== undefined && picked !== OTHER_FORMAT;
  const content =
    suppliedBody ??
    format?.studio?.newFileTemplate ??
    (format
      ? ""
      : fileName.toLowerCase().endsWith(".json")
        ? chosenAsDocument
          ? BLANK_DOCUMENT
          : "{}\n"
        : "");
  return writeNewFile(path, content, { dir, source });
}

/**
 * The names already in `dir`, lower-cased — what a new name there must not collide with.
 *
 * A directory that cannot be listed answers empty: it is usually one that does not exist yet, and
 * the write that follows is the authority on whether that is a problem, reporting with the real
 * reason.
 */
export async function listTakenNames(dir: string): Promise<Set<string>> {
  try {
    const listing = await getPlatform().listDirectory(dir);
    // NFC, as a typed name is: a disk may hand back the decomposed spelling of the same name.
    return new Set(listing.map((entry) => entry.name.normalize("NFC").toLowerCase()));
  } catch {
    return new Set();
  }
}

/**
 * Write one new file: the second half of every creation flow, after its name has been judged.
 *
 * The local mutation is marked first, so the watcher's echo of this write is not mistaken for an
 * edit made outside Studio. The destination is re-listed so the tree shows the file, the success is
 * a toast, and a failure is a Problem carrying the path, since the thing the author must do next is
 * about that path. It does NOT open the file: what a new file opens in is the caller's to say.
 *
 * @param path - Project-relative path of the file to create.
 * @param content - Its first bytes.
 * @param opts - `dir` is re-listed afterwards (defaults to the path's parent); `source` names the
 *   flow in the Problem; `quiet` skips the success toast for a write that is one step of a larger
 *   creation that reports once for all of them.
 * @returns The path, or `null` when the write failed.
 */
export async function writeNewFile(
  path: string,
  content: string,
  opts: { dir?: string; source?: string; quiet?: boolean } = {},
): Promise<string | null> {
  const dir = opts.dir ?? (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");
  markLocalWrite(path, content);
  try {
    await getPlatform().writeFile(path, content);
    await loadDirectory(dir);
    if (opts.quiet !== true) {
      notify.success(`Created ${path}`);
    }
    return path;
  } catch (error) {
    notify.error(`Could not create ${path}.`, {
      detail: errorMessage(error),
      path,
      source: opts.source ?? "Files",
    });
    return null;
  }
}

/**
 * The tree's New File, which asks the destination what it is before it asks the reader for a name.
 *
 * Four answers, and the difference between them is what feature 3 is:
 *
 * - A **content collection's own source root** routes to `content/entry-commands.ts`'s
 *   `createEntry`, which supplies the collection's extension AND a body seeded from its schema,
 *   then opens the entry form. Reimplementing any of that here would be a second seeder drifting
 *   from the one the Library and the palette already use;
 * - A **subdirectory** of a collection, or a collection with no `schema`, is CONSTRAINED but not
 *   rerouted. Discovery is recursive so a document there really is an entry, but co-located media
 *   lives there too (`site-architecture.md` §6.5) and `createEntry` writes to ONE directory — so
 *   rerouting would silently relocate the file, and seeding a schema-less collection would seed
 *   nothing anyway;
 * - A collection whose declared `format` names a class the project has not registered gets the FULL
 *   picker and a Problem naming that class. Locking to a guessed extension would be a stated lie
 *   plus an enforced refusal, which is worse than not constraining at all;
 * - Anywhere else opens the full picker.
 *
 * The context-menu label does NOT change for a collection folder. The tree's own verbs are what the
 * TREE does, and the dialog itself names the destination.
 */
async function createNewFile(dirPath: string, renderLeftPanel: () => void) {
  await loadFormats();
  const collection = collectionForDirectory(dirPath);

  if (collection?.unresolvedFormat != null) {
    notify.error(`New files in ${dirPath}/ cannot be constrained to the collection's format.`, {
      detail:
        `The "${collection.name}" content type declares format "${collection.unresolvedFormat}", ` +
        "which no installed extension provides. Install the extension that supplies it, or correct " +
        "the name in Project Settings › Content Types.",
      path: dirPath,
      source: "Files",
    });
  }

  const constrained = collection?.ext != null && collection.unresolvedFormat === null;
  const seedable = constrained && collection.isSourceRoot && collection.def.schema !== undefined;

  let created: string | null;
  if (seedable) {
    const { createEntry } = await import("../content/entry-commands");
    created = await createEntry(collection.name, { dir: dirPath });
  } else {
    created = await createFileIn({
      dir: dirPath,
      format:
        constrained && collection.ext !== null
          ? {
              because:
                `${collection.name} entries are ${collection.ext} files, so a document of another ` +
                "format here would not be one.",
              ext: collection.ext,
              kind: "locked",
            }
          : { defaultExt: defaultExtensionIn(dirPath), kind: "choose" },
      suggestedName: "untitled",
    });
  }
  if (created !== null) {
    renderLeftPanel();
  }
}

/**
 * The extension New File starts on in a folder: the project's default notation (`defaults.format`,
 * Jx Notation unless set) in a folder of documents, where every new page, layout and component is
 * written in it (§8.5, §8.6), and JSON anywhere else, which is data.
 */
export function defaultExtensionIn(dirPath: string): string {
  const [top] = dirPath.replaceAll("\\", "/").replace(/^\.\//, "").split("/");
  return top === "pages" || top === "layouts" || top === "components"
    ? defaultNativeExt()
    : ".json";
}

/**
 * The rename dialog, carrying what moves with the file.
 *
 * `renamePromptMessage` is awaited before the field opens, so the count is on screen when the name
 * is typed rather than after it is confirmed — the refactor pass is about to rewrite every one of
 * those references, and silently doing that much work was the previous behaviour.
 *
 * @param currentName - The entry's name, which the field opens on.
 * @param path - The entry being renamed.
 * @param taken - The names in its folder, which the field refuses.
 * @returns The new name, or `null` when the dialog was dismissed.
 */
async function showRenameFileDialog(
  currentName: string,
  path: string,
  taken: ReadonlySet<string>,
): Promise<string | null> {
  const message = await renamePromptMessage(path);
  const promptOptions: PromptDialogOptions = {
    confirmLabel: "Rename",
    select: "stem",
    validate: (v) => renameRefusal(path, v, taken) || componentTagClash(path, v),
    value: currentName,
  };
  if (message !== undefined) {
    promptOptions.message = message;
  }
  return showPromptDialog("Rename", promptOptions);
}

/** Build the status-bar message for a rename, summarising any reference/tag rewrites. */
export function renameStatus(newName: string, report: RenameResult): string {
  const refs = report.references;
  const tagNote = report.tag ? `; tag → <${report.tag.to}> (${report.tag.refsUpdated})` : "";
  if (refs && refs.refsUpdated > 0) {
    return `Renamed to ${newName}; updated ${refs.refsUpdated} reference(s) in ${refs.filesChanged} file(s)${tagNote}`;
  }
  if (tagNote) {
    return `Renamed to ${newName}${tagNote}`;
  }
  return `Renamed to ${newName}`;
}

/**
 * Report a move whose refactor pass could not finish, instead of reporting a plain success.
 *
 * The dialog above a rename states, in a modal the user has to accept, that N references "will be
 * updated automatically. Nothing else changes." The engine keeps that promise for every document it
 * can write, and it can write more than it round-trips: a `.csv` collection has a parser and
 * deliberately no serializer, but declares the narrower `rewrite` capability, so a reference in one
 * is repaired cell by cell. What is left over is a document that fails to parse, and a tag rename
 * inside a format with no serializer. In those `applyRename` names the file rather than dropping
 * it, and this is the half that makes the naming reach a person. Silence here is what turns a
 * stated promise into a false one.
 *
 * A drag-move makes no promise at all — it has no dialog — which is exactly why it needs this more,
 * not less. A format CONVERSION makes the strongest promise of the three, and shares this for that
 * reason: it is a rename whose dialog also states what the file is becoming.
 *
 * @param {string} headline - What happened, as the success case would have put it.
 * @param {RenameResult} report
 * @param {string} path - The moved file, so Problems can click through.
 */
export function notifyMoveOutcome(headline: string, report: RenameResult, path: string): void {
  const stuck = report.errors ?? [];
  // A rename that could not carry the tag leaves the component under its old name: say so.
  if (stuck.length === 0 && report.tagSkipped !== undefined) {
    // In the message itself: a toast shows no detail line.
    notify.warn(`${headline}. ${report.tagSkipped}`, { path, source: "Files" });
    return;
  }
  if (stuck.length === 0) {
    notify.success(headline);
    return;
  }
  const files = stuck.length === 1 ? "1 file" : `${stuck.length} files`;
  notify.warn(`${headline} — references in ${files} could not be updated`, {
    detail: stuck.map((e) => `${e.path}: ${e.error}`).join("\n"),
    path,
    source: "Files",
  });
}

/** Reload any open tabs whose references the refactor rewrote (so the editor shows new paths). */
function reloadRewrittenTabs(report: RenameResult, skipPath: string): void {
  for (const f of report.references?.files ?? []) {
    // The project file is re-read into the configuration document, open or not.
    if (f.path !== skipPath && !isProjectConfigPath(f.path) && workspace.tabs.has(f.path)) {
      void reloadFileInTab(f.path);
    }
  }
}

/** The directory holding a path, project-relative. `"."` for a file at the project root. */
export function parentDirOf(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  return normalized.includes("/") ? normalized.slice(0, normalized.lastIndexOf("/")) : ".";
}

/**
 * Everything the app has to catch up on once a file has MOVED — shared by the rename and by the
 * format conversion, which is a rename with the bytes rewritten on the way.
 *
 * It is one function because the two must not drift: the refactor pass has just rewritten
 * references project-wide, `markLocalMutation` has suppressed the watcher echo that would otherwise
 * say so, and every consequence of that has to be replayed by hand. A converter that forgot
 * `invalidateUsages` would leave the next delete dialog quoting a count from before the move.
 *
 * The tab is NOT reopened here. A rename keeps its document and only re-keys the tab; a conversion
 * has to rebuild it, because the format changed. That difference belongs to the callers.
 *
 * @param from - The path before the move.
 * @param to - The path after it.
 * @param report - What the backend's refactor pass rewrote.
 */
export async function settleRename(from: string, to: string, report: RenameResult): Promise<void> {
  invalidateUsages();
  // A cut entry that moved or took a new name is no longer where the cut said.
  forgetCut(from);
  moveRecentFiles(requireProjectState().projectRoot, from, to);
  // A store's folders are not in the tree.
  if (storeFileRef(from) === null) {
    const fromDir = parentDirOf(from);
    const toDir = parentDirOf(to);
    await loadDirectory(fromDir);
    if (toDir !== fromDir) {
      await loadDirectory(toDir);
    }
  }
  const state = requireProjectState();
  if (state.selectedPath === from) {
    state.selectedPath = to;
  } else if (state.selectedPath?.startsWith(`${from}/`)) {
    state.selectedPath = to + state.selectedPath.slice(from.length);
  }
  reloadRewrittenTabs(report, to);
  const configPath = projectConfigPath();
  if ((report.references?.files ?? []).some((f) => f.path === configPath)) {
    await reloadProjectConfig();
  }
}

/**
 * Rename a file on the backend and catch the app up: the one door a rename goes through, whichever
 * surface asked for the name (the Files panel, the Media workspace).
 *
 * The tab is re-keyed rather than reopened, so whatever it holds (unsaved edits, a pending image
 * crop) stays with the file. While the host serves the project state, the rename is one operation
 * it completes or rolls back, and an open referrer with unsaved edits has the rewrite applied to
 * its buffer rather than to its file (`rename-operation.ts`). Throws what the backend threw; what
 * to say about it is the caller's.
 *
 * @param from - The path before the rename.
 * @param to - The path after it.
 * @returns What the refactor pass rewrote.
 */
export async function commitRename(from: string, to: string): Promise<RenameResult> {
  // Read before the move: afterwards nothing answers to the old name.
  const repoint = await planEntryRepoint(from);
  if (storeFileRef(from) !== null) {
    const moved = await moveStoreFile(from, to);
    rekeyTabs(from, to);
    await settleRename(from, to, moved);
    void repoint?.(to);
    return moved;
  }
  markLocalMutation(from, to);
  let report: RenameResult;
  try {
    // One operation the host completes or rolls back, when it serves one (`project-state.md` §9).
    report = await whileLeaving(from, async () =>
      (await renamesThroughHost())
        ? renameThroughHost(from, to)
        : getPlatform().renameFile(from, to),
    );
  } catch (error) {
    // A rollback that could not move the entry back left it at `to`: its tabs follow it there.
    if (error instanceof RenameRefusedError && error.refusal.unrestored?.includes(to) === true) {
      rekeyTabs(from, to);
      moveRecentFiles(requireProjectState().projectRoot, from, to);
    }
    throw error;
  }
  rekeyTabs(from, to);
  await settleRename(from, to, report);
  // Asked once the rename has landed, and not waited on: the caller reports the rename now.
  void repoint?.(to);
  return report;
}

/** What to offer the entries that name `from`, when it is a collection entry that others name. */
async function planEntryRepoint(from: string): Promise<((to: string) => Promise<void>) | null> {
  const collection = collectionKeyOfPath(from);
  if (collection === null || collection === PAGES_COLLECTION) {
    return null;
  }
  try {
    // Dynamic: the reference reader imports the grid modules, which import this one.
    const { planRepoint } = await import("../content/referrers");
    return await planRepoint(from);
  } catch (error) {
    // Unreadable collections must not stop a rename, but the person should know nothing was offered.
    notify.warn("Could not check which entries name this one.", {
      detail: errorMessage(error),
      path: from,
      source: "Files",
    });
    return null;
  }
}

/** Re-key the open tab of `from`, and of everything inside it when it is a folder, to `to`. */
function rekeyTabs(from: string, to: string): void {
  // A copy of the keys, since a re-key edits the map being walked.
  const openIds = [...workspace.tabs.keys()];
  for (const id of openIds) {
    if (id === from || id.startsWith(`${from}/`)) {
      const moved = to + id.slice(from.length);
      renameTab(id, moved, moved);
    }
  }
}

/**
 * The names beside the entry at `path`, for {@link renameRefusal} to judge a new name against.
 *
 * Not `listTakenNames`, which answers empty for a folder that may not exist yet. This one holds the
 * entry, so a failed listing says nothing about what a rename would overwrite, and it makes the
 * rename refuse rather than guess.
 *
 * @param path - The entry about to be renamed.
 * @param source - Names the flow in the Problem.
 * @returns The names, or `null` when the folder could not be read; the reason has been reported.
 */
export async function listRenameSiblings(
  path: string,
  source: string,
): Promise<Set<string> | null> {
  try {
    const listed = await getPlatform().listDirectory(parentDirOf(path));
    return new Set(listed.map((entry) => entry.name));
  } catch (error) {
    notify.error(`Could not rename ${path.split("/").pop() ?? path}.`, {
      detail: `The folder could not be read to check the new name: ${errorMessage(error)}`,
      path,
      source,
    });
    return null;
  }
}

export async function renameFile(
  entry: { name: string; path: string; type: string },
  renderLeftPanel: () => void,
) {
  const parentDirPath = parentDirOf(entry.path);
  const taken = await listRenameSiblings(entry.path, "Files");
  if (taken === null) {
    return;
  }
  const newName = await showRenameFileDialog(entry.name, entry.path, taken);
  if (!newName || newName === entry.name) {
    return;
  }
  const newPath = parentDirPath === "." ? newName : `${parentDirPath}/${newName}`;
  try {
    const report = await commitRename(entry.path, newPath);
    renderLeftPanel();
    notifyMoveOutcome(renameStatus(newName, report), report, newPath);
  } catch (error) {
    notify.error(`Could not rename ${entry.name}.`, {
      detail: errorMessage(error),
      path: entry.path,
      source: "Files",
    });
  }
}

export async function deleteFile(
  entry: { name: string; path: string; type: string },
  renderLeftPanel: () => void,
) {
  const confirmed = await confirmFileDelete(entry);
  if (!confirmed) {
    return;
  }
  try {
    markLocalMutation(entry.path);
    // Naming what it removes, once the host serves the contract (`project-state.md` §5).
    await deletePath(entry.path);
    closeDeletedTabs(entry.path);
    invalidateUsages();
    forgetCut(entry.path);
    const delPath = entry.path.replaceAll("\\", "/");
    const parentDirPath = delPath.includes("/") ? delPath.slice(0, delPath.lastIndexOf("/")) : ".";
    await loadDirectory(parentDirPath);
    if (requireProjectState().selectedPath === entry.path) {
      requireProjectState().selectedPath = null;
    }
    renderLeftPanel();
    notify.success(`Deleted ${entry.name}`);
  } catch (error) {
    notify.error(`Could not delete ${entry.name}.`, {
      detail: errorMessage(error),
      path: entry.path,
      source: "Files",
    });
  }
}

/**
 * What an open can say beyond the path. Every field defaults to today's answer.
 *
 * Deliberately one inline-typed `opts` object rather than a `paneId` parameter:
 * `scripts/check-pane-singletons.ts` rule 4 charges any function whose parameters NAME a pane for
 * reading the focus, one hop in — and {@link openFileInTab} legitimately falls back to the focused
 * pane when nobody names one. {@link openFileInPane} is the named sibling for readers who want the
 * pane in the signature; it is pane-scoped and reads no focus of its own.
 */
export interface OpenFileOpts {
  /** Which pane. Defaults to the focused one. */
  paneId?: string;
  /**
   * Open as a disposable preview tab — browsing rather than committing
   * (`docs/studio/interface/tabs.md#preview-and-pinned-documents`).
   */
  preview?: boolean;
  /** False leaves the keyboard where it is. Defaults to true. */
  focus?: boolean;
  /**
   * The canvas mode the tab is in when it becomes active, for an open that is not an edit: a
   * comparison opens straight into `git-diff`. Set BEFORE activation, because a tab's mode decides
   * which workspace it belongs to (`workspace/tab-workspace.ts`) and activation enters that
   * workspace; a mode set afterwards would visit the edit mode's workspace on the way.
   */
  canvasMode?: string;
}

/**
 * Bring an ALREADY-OPEN tab to where the caller asked for it.
 *
 * Three cases, and the third is the one a cross-pane open depends on:
 *
 * | the tab is…                                                                  | behaviour                                      |
 * | ---------------------------------------------------------------------------- | ---------------------------------------------- |
 * | elsewhere, and **not** its pane's active tab                                 | move it — one tab is one document in one strip |
 * | elsewhere, and **is** its pane's active tab, browsing (`focus: false`)       | **nothing.** You are already looking at it     |
 * | already in the requested pane, or committing (moving/staying, focus follows) | activate it there, honouring `focus`           |
 *
 * The first exists because moving it would oscillate: a derivation that re-resolves to the document
 * the author is editing would yank it out of their pane and into the assistant one, and the follow
 * would then re-resolve against whatever landed in its place.
 *
 * The third is the first's other half, and it is what "Open to the Side" needs: the tab is
 * elsewhere and IS its pane's active tab, but the caller asked for it in a DIFFERENT pane with the
 * focus following — the author asked to go there, so "you are already looking at it" is the wrong
 * answer. The move is a `moveTabToPane`, which activates nothing and moves no focus; the
 * `activateTab` below then points the keyboard at the pane it landed in.
 *
 * **The guard reads `wanted !== undefined && holder` — not also `holder.id !== wanted`.** A tab
 * already in the requested pane still passes through: `moveTabToPane` is idempotent for a tab
 * already in `paneId` (its own doc, next to this call), so entering the block and calling it anyway
 * costs nothing and reaches the identical final `activateTab`. Naming the extra condition would ask
 * a reader to verify a distinction that changes nothing — the redundant branch this replaced is
 * `check-lens-mutants.ts`'s own "delete rather than assert" rule, applied to itself.
 */
function revealOpenTab(tabId: string, opts: OpenFileOpts): void {
  const wanted = opts.paneId;
  const holder = paneOfTab(tabId);
  if (wanted !== undefined && holder) {
    if (holder.activeTabId === tabId && opts.focus === false) {
      return;
    }
    moveTabToPane(tabId, wanted);
  }
  activateTab(tabId, { focus: opts.focus !== false });
}

/**
 * Open a file from the tree into a tab. Activates the existing tab if it is already open.
 *
 * @param {string} path
 * @param {OpenFileOpts} [opts]
 */
export async function openFileInTab(path: string, opts: OpenFileOpts = {}) {
  const follows = opts.focus !== false;
  for (const [id, tab] of workspace.tabs.entries()) {
    if (tab.documentPath === path) {
      if (opts.canvasMode !== undefined) {
        tab.session.ui.canvasMode = opts.canvasMode;
      }
      revealOpenTab(id, opts);
      // The tree's cursor answers "where is the author", so a side-open that deliberately left the
      // Keyboard behind must not move it.
      if (follows) {
        requireProjectState().selectedPath = path;
      }
      return;
    }
  }

  /*
   * Media opens in the viewer, and the branch has to be HERE.
   *
   * Everything below reads the file as text: a PNG went through `platform.readFile`, matched no
   * format class and no `.json`, and threw — so clicking an image in the tree produced "No format
   * class imported for … — add one to project.json imports", which is not advice about a PNG. The
   * Library's tiles and the file context menu's Open route through this same function, so they were
   * all the same dead end, and `workspace/session.ts` restores tabs by calling it again — which is
   * why a branch anywhere else would send a restored media tab straight back down the error path.
   */
  if (isViewableMedia(path)) {
    openMediaTab(path, opts);
    if (follows) {
      requireProjectState().selectedPath = path;
    }
    trackRecentFile({
      name: path.split("/").pop() || path,
      path,
      root: requireProjectState().projectRoot,
    });
    return;
  }

  // CSV files open in the grid editor (source mode remains as the raw-text alternate).
  if (path.toLowerCase().endsWith(".csv")) {
    try {
      await openCsvGridTab(path, opts);
      if (follows) {
        requireProjectState().selectedPath = path;
      }
      trackRecentFile({
        name: path.split("/").pop() || path,
        path,
        root: requireProjectState().projectRoot,
      });
    } catch (error) {
      notify.error(`Could not open ${path}.`, {
        detail: errorMessage(error),
        path,
        source: "Open File",
      });
    }
    return;
  }

  const platform = getPlatform();
  let content = "";
  try {
    content = await platform.readFile(path);
    if (!content) {
      /*
       * An empty file still has to answer for itself.
       *
       * Returning silently was defensible while every file the tree could create was a seeded
       * document. The format picker's "Other…" row makes an empty `main.css` or `.gitignore` an
       * ordinary thing to create, and clicking one and having NOTHING happen — no tab, no error, no
       * toast — reads as a broken tree rather than as a file Studio has no editor for. An empty
       * file the studio CAN open (a `.json`, or one a format claims) is still nothing to report.
       */
      await loadFormats();
      if (!formatForPath(path) && !path.toLowerCase().endsWith(".json")) {
        throw noFormatError(path);
      }
      return;
    }

    await loadFormats();
    let document: JxMutableNode | JsonObject;
    let frontmatter: FormatFrontmatter | undefined;
    // The layout the JSON was written in, so a save reproduces it (`json-layout.ts`, issue 308). A
    // Format-class file has none: its serializer owns its layout.
    let layout: JsonLayout | null = null;
    const format = formatForPath(path);
    if (format) {
      const result = await parseSourceForPath(path, content);
      ({ document } = result);
      ({ frontmatter } = result);
    } else if (path.endsWith(".json")) {
      ({ document, layout } = parseJsonDocument(content, path));
    } else {
      throw noFormatError(path);
    }

    const id = path;
    const tab = openTab({
      id,
      documentPath: path,
      document,
      ...(frontmatter != null && { frontmatter }),
      layout,
      source: format ? content : null,
      sourceFormat: format?.name ?? null,
      ...(opts.paneId !== undefined && { paneId: opts.paneId }),
      ...(opts.preview === true && { preview: true }),
      ...(opts.focus === false && { focus: false }),
      ...(opts.canvasMode !== undefined && { canvasMode: opts.canvasMode }),
    });
    // The bytes just read are the buffer's base (`project-state.md` §6.1).
    void noteBufferRead(tab, content, path);
    withdrawUnread(path);
    if (follows) {
      requireProjectState().selectedPath = path;
    }
    trackRecentFile({
      name: path.split("/").pop() || path,
      path,
      root: requireProjectState().projectRoot,
    });
  } catch (error) {
    if (isProjectConfigPath(path)) {
      /* The project file that does not read opens as its text, with the reason as a Problem
         (`site-architecture.md` §2.3): from the Files tree, a restored session or a deep link alike. */
      const { showUnreadProjectFile } = await import("../settings/settings-document");
      if (await showUnreadProjectFile()) {
        return;
      }
    }
    // A document that does not parse opens as its text, which is the one way to repair it.
    if (content && opensAsText(path)) {
      const tab = openUnreadDocument({
        path,
        text: content,
        reason: errorMessage(error),
        sourceFormat: formatForPath(path)?.name ?? null,
        paneId: opts.paneId,
        preview: opts.preview,
        focus: opts.focus,
      });
      void noteBufferRead(tab, content, path);
      if (follows) {
        requireProjectState().selectedPath = path;
      }
      return;
    }
    notify.error(`Could not open ${path}.`, {
      detail: errorMessage(error),
      path,
      source: "Open File",
    });
  }
}

/**
 * Open a file into a NAMED pane, browsing rather than committing, leaving the keyboard behind.
 *
 * The same body as {@link openFileInTab} with the three options a side-open always wants, given a
 * signature that says which pane in the first parameter. It is what the READS mean by "open it
 * beside this" — following a layout, `pane.compareWith`. The gestures that open something
 * (drill-in, Open to the Side) call {@link openFileInTab} directly, because the pane they open into
 * takes the keyboard.
 *
 * @param {string} paneId
 * @param {string} path
 */
export async function openFileInPane(paneId: string, path: string): Promise<void> {
  await openFileInTab(path, { focus: false, paneId, preview: true });
}

/** Reload an open tab from disk when an external change arrives — but only if it is not dirty. */
export function reloadCleanTab(path: string): void {
  // Co-edited docs never reload from disk: the shared Y.Doc is ahead of the provider's write-back
  // (Which is what produced this event), and genuine external changes arrive as a collab reset.
  if (isCollabPath(path)) {
    return;
  }
  // An image's editor holds the file's bytes rather than a document, and reads them again itself.
  imageFileChanged(path);
  for (const [, tab] of workspace.tabs.entries()) {
    if (tab.documentPath === path && !tab.doc.dirty) {
      void reloadFileInTab(path);
      return;
    }
  }
}

/**
 * Another writer removed a file: close its tab, or say that the tab's unsaved work is all that is
 * left. Unlike {@link reloadCleanTab} this hears about edited tabs too.
 */
export async function noteFileRemoved(path: string): Promise<void> {
  // A rename or a delete of this window's own takes the file away: its tab is re-keyed or closed.
  if (isCollabPath(path) || isLeaving(path)) {
    return;
  }
  imageFileChanged(path);
  for (const tab of workspace.tabs.values()) {
    // Asked of the listings: a program that saves by replacing the file removes it for a moment.
    if (tab.documentPath === path && (await fileIsGone(path))) {
      closeTabOfRemovedFile(tab, path);
      return;
    }
  }
}

/**
 * Reload an already-open tab from disk without changing the active tab. Used to refresh after AI
 * assistant writes to a file, an external change, or a reconnect.
 *
 * With `onlyIfChanged`, a file whose parsed document (and frontmatter) equals what the tab already
 * holds is left alone: no assignment, so no re-render and nothing for undo to see. A JSON file's
 * layout is still taken from the new text, because a file reformatted on disk with the same content
 * would otherwise be written back in its old layout on the next save — and the layout renders
 * nothing.
 *
 * Whether to reload is decided about the tab as it was when the read STARTED, and the read is a
 * round trip (a network one on cloud). So the decision is re-checked after every await and before
 * anything is assigned: a tab that was clean and took an edit in the meantime, or that joined a
 * co-editing session, keeps what it now holds. Otherwise the disk copy would land over the author's
 * newest keystrokes and clear `dirty` — work lost without a trace — and a reconnect, whose replayed
 * changes reach the clean tabs at the moment the author comes back to the window, is exactly when
 * those keystrokes arrive. A tab that was ALREADY dirty when the read started is the caller asking
 * for it to be replaced (an AI write, a rename's reference rewrite), and keeps that meaning.
 */
export async function reloadFileInTab(path: string, opts: { onlyIfChanged?: boolean } = {}) {
  for (const [, tab] of workspace.tabs.entries()) {
    if (tab.documentPath === path) {
      const platform = getPlatform();
      const wasDirty = tab.doc.dirty;
      const overtaken = () => (!wasDirty && tab.doc.dirty) || isCollabPath(path);
      let diskText = "";
      try {
        const content = await platform.readFile(path);
        if (!content) {
          return;
        }
        diskText = content;
        await loadFormats();
        // Everything below is synchronous except the format parse, which checks again after it.
        if (overtaken()) {
          return;
        }
        if (formatForPath(path)) {
          const { document, frontmatter } = await parseSourceForPath(path, content);
          if (overtaken()) {
            return;
          }
          // The tab holds these bytes from here, whether or not they parse to a new document.
          void noteBufferRead(tab, content, path);
          if (
            opts.onlyIfChanged &&
            deepEqual(document, tab.doc.document) &&
            deepEqual(frontmatter, tab.doc.content.frontmatter)
          ) {
            return;
          }
          reloadDocument(tab, document, frontmatter);
          tab.doc.source = content;
          settleUnread(tab);
        } else if (path.endsWith(".json")) {
          // The file changed under the tab, so its layout is whatever the new text says.
          const parsed = parseJsonDocument(content, path);
          void noteBufferRead(tab, content, path);
          tab.doc.layout = parsed.layout;
          /* SAFETY: this tab was opened on this `.json` path as a Jx document, and the file's schema
             Makes its top-level object a node — the object `parseJsonDocument` states it returns. */
          const document = parsed.document as JxMutableNode;
          // The same member form the tab was opened in, so the comparison and every edit after it
          // Read one shape, and the record of what the file wrote is the new text's.
          tab.doc.bareRepeaters = normalizeDocument(document);
          if (opts.onlyIfChanged && deepEqual(document, tab.doc.document)) {
            return;
          }
          reloadDocument(tab, document);
          settleUnread(tab);
        }
        tab.doc.dirty = false;
      } catch (error) {
        /* A rename or a delete ends the path's collaboration room, and rejoining re-reads it before
           the tab is re-keyed or closed. This window took the file away: nothing to report. */
        const gone = tab.documentPath !== path || ![...workspace.tabs.values()].includes(tab);
        if (diskText === "" && (gone || isLeaving(path))) {
          return;
        }
        // A file that is no longer there has nothing to re-read.
        if (diskText === "" && (await fileIsGone(path))) {
          closeTabOfRemovedFile(tab, path);
          return;
        }
        // A tab that never read takes the file's new text: there is no document to keep.
        if (tab.doc.unread !== null && diskText !== "") {
          tab.doc.source = diskText;
          tab.doc.unread = errorMessage(error);
          return;
        }
        // A file that changed on disk and cannot be re-read leaves the open tab showing the OLD
        // Document with no indication that it is stale — the most expensive silence in this file.
        notify.error(`Could not reload ${path} after it changed on disk.`, {
          detail: errorMessage(error),
          key: `reload:${path}`,
          path,
          source: "Files",
        });
      }
      return;
    }
  }
}

/**
 * Contribute the Files panel.
 *
 * `level: "project"` because it WRITES project files — create, rename, delete, move. It reads the
 * focused document only to highlight a row, and §13.2 files a surface by what it writes.
 */
export function registerFilesPanel(): void {
  registerPanel({
    id: "files",
    title: "Files",
    level: "project",
    dock: "navigator",
    icon: "folder",
    /* A developer panel (§5.1): the Site panel lists the project by what its files ARE, so the tree
       of where they are stored is on the Design rail only with **Show developer panels** on. With it
       off the panel is still `view.setActivity { tab: "files" }` and a palette row away. */
    rail: "developer",
    // The body is a document, so lit draws nothing and the mount happens against the painted DOM.
    // `afterRender` runs on every repaint; {@link mountFilesPanel} is idempotent.
    render: () => nothing,
    afterRender: (ctx, host) => {
      mountFilesPanel(host, ctx.rerender);
    },
  });
}

// ─── The mount ───────────────────────────────────────────────────────────────

/** Everything a control on the surface can ask for, defined once. */
const FILE_ACTIONS: FilesPanelActions = {
  activate: activateFileRow,
  contextMenu: showFileContextMenu,
  expand: expandFileRow,
  move: moveFileCaret,
  newFile: () => {
    void createNewFile(".", repaintFiles);
  },
  openProject: () => {
    /* The DECLARED command, run through the registry — never a second opener of this surface's own
       (studio-ui-guidelines.md §12.5). It is the one the ⌘O chord, the palette and the status
       bar's PROJECT field already run, and it is the only one that knows about the picker modal
       and the "new window" target. */
    void runActiveReported("project.open", undefined, "Files");
  },
  refresh: () => {
    void refreshFileTree();
  },
  rowHost: adoptFileRow,
  search: (value) => {
    requireProjectState().searchQuery = value;
    repaintFiles();
  },
  select: selectFileRow,
  toggleIgnored: () => {
    /* A repaint and nothing else: the ignored entries were never dropped from `projectState.dirs`,
       only from the rows built out of it. */
    setShowIgnoredFiles(!showIgnoredFiles());
    repaintFiles();
  },
  treeHost: adoptFileTreeElement,
  typeahead: typeaheadFileCaret,
};

/** The mounted document, and the node it was mounted into. */
let _standingFiles: { handle: FilesPanelSurfaceHandle; host: HTMLElement } | null = null;
/** The last projection, so a drag can move three fields without rebuilding the row model. */
let _lastValues: FilesPanelValues | null = null;

/**
 * Draw the panel — mounting the document the first time, and re-projecting into it every time
 * after.
 *
 * The document goes into `.panel-content`, not into the `.panel-body` this is handed, because only
 * one of them is the node lit renders this panel's body into, and appending to the other would
 * leave the panel drawn under whatever the Navigator paints next.
 *
 * The repaint stays the NAVIGATOR'S. The Publish workspace owns an `effect()` because its inputs
 * are the reactive `shell.git` record; the tree's inputs are a `Map` of directory listings, a `Set`
 * of expanded paths and a roaming setting, none of which is reactive — so `ctx.rerender` is what
 * this surface has always been redrawn by, and it stays that way rather than growing a second
 * scheduler that could disagree with it.
 *
 * @param host - The painted `.panel-body`
 * @param rerender - The Navigator's repaint
 */
export function mountFilesPanel(host: HTMLElement, rerender: () => void): void {
  const container = host.querySelector<HTMLElement>(".panel-content") ?? host;
  // Captured per paint, so the scroll watch and every awaited flow repaint through the CURRENT
  // Navigator scheduler rather than through a closure from an earlier one.
  _filesRerender = rerender;
  if (_standingFiles && (_standingFiles.host !== container || !_standingFiles.handle.connected())) {
    unmountFilesPanel();
  }
  const values = filesPanelValues();
  if (_standingFiles) {
    _standingFiles.handle.update(values);
  } else {
    const handle = mountFilesPanelSurface(container, values, FILE_ACTIONS);
    _standingFiles = { handle, host: container };
    /* The FIRST paint is the one nothing else follows, and the tree element it announces through
       `onNodeCreated` is still detached — the document is appended when its mount resolves. A watch
       armed against a detached element resolves no scroller, so the window would answer "all of
       them" for the life of the panel. This is where the tree is finally in the document. */
    void handle.ready.then(adoptFileTree);
  }
  /* One microtask later, because the projection above has only just been written: the rows reach
     the DOM as the scope's effects run, and a watch armed before they exist measures a tree that
     does not overflow yet. */
  queueMicrotask(adoptFileTree);
}

/**
 * Take the panel down: the document, the drag registrations, the scroll watch and the row handles.
 *
 * Exported because a project close has to reach it — the tree it is showing belongs to the project
 * being left behind, exactly as `cleanupSourceControl` is for the working tree.
 */
export function unmountFilesPanel(): void {
  dismissFileContextMenu();
  _standingFiles?.handle.dispose();
  _standingFiles = null;
  _lastValues = null;
  releaseFileTreeDnD();
  _fileRowEls.clear();
  _fileRows = [];
}
