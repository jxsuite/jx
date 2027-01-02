/// <reference lib="dom" />
/**
 * Studio.js — Jx Studio main application
 *
 * Phase 1: Open a Jx file, render in canvas, edit properties in the inspector, see changes live,
 * and save. Phase 2: Tree editing with drag-and-drop reordering.
 */

/*
 * Monaco is NOT imported here. It is two thirds of the studio bundle and most sessions never open a
 * code view, so `services/monaco-lazy` loads it (and `monaco-setup`'s worker + language
 * registration) on first use by source mode, the function editor, or the formula workspace.
 */
import { flushPendingEdits, watchTypedFields } from "./ui/pending-edits";
import { errorMessage } from "@jxsuite/schema/parse";
import { installModulePreloadBatcher } from "./services/module-preloads";
import { getPanel } from "./panels/panel-registry";

import {
  initShellRefs,
  projectState,
  requireProjectState,
  requireShellRef,
  toolbarEl,
  updateSession,
} from "./store";
import {
  getEffectiveRenderLocale,
  invalidateLayoutCache,
  invalidateLayoutCacheFor,
  isLayoutFile,
} from "./site-context";
import { documentBase } from "./canvas/canvas-origin";
import { invalidatePageIndexFor } from "./canvas/page-index";

import {
  PRIMARY_PANE,
  activePane,
  activeTab,
  closeAllTabs,
  openTab,
  paneById,
  receivingPane,
  registerTabCommands,
  workspace,
} from "./workspace/workspace";
import {
  derivationCommands,
  forgetTranslationProbes,
  installDerivationEffects,
} from "./workspace/pane-derive";
import { refreshParityScan } from "./panels/i18n-panel";
import type { DerivationDeps } from "./workspace/pane-derive";
import { computed, effect, effectScope } from "./reactivity";
import type { EffectScope } from "@vue/reactivity";

import {
  flushSession,
  markSessionRestored,
  mountShell,
  registerShellViewCommands,
  setActivityTab,
  shell,
} from "./shell";

import { isEditing } from "./editor/inline-edit";
import { applyTransform, registerCanvasViewCommands } from "./canvas/canvas-utils";
import { diffCommands, setDiffChromeRepaint } from "./canvas/diff-toolbar";
import type { CanvasSurface } from "./canvas/canvas-surface";
import type { InspectorTabId } from "./shell";
import {
  initCanvasRender,
  registerSelectionSetCommand,
  redefineElementOnCanvases,
  replaceCanvasRealms,
  renderCanvas,
  renderOverlays,
  scheduleCanvasRender,
} from "./canvas/canvas-render";
import {
  canvasModeOfPane,
  canvasModeOfTab,
  stageContaining,
  surfaceForPane,
  tabOfPane,
} from "./canvas/canvas-surface";
import { consumePatchedDocument, initCanvasPatcher } from "./canvas/canvas-patcher";
import {
  setKeymapSource,
  commitActiveEditSession,
  getEditSnapshot,
  isCaretActive,
  postActiveRowsToLiveHosts,
  postBindingDisplayToLiveHosts,
  postColorSchemeToLiveHosts,
  postLocaleToLiveHosts,
  setCanvasContextMenuHandler,
  setCanvasPointerDownHandler,
  setCanvasTagClickHandler,
  setCanvasSlashHandler,
  setEntryFieldWriter,
  setEntryImagePicker,
  setIframePatchEscalation,
  setFileDropHandler,
  setInsertZoneClickHandler,
  setStylebookHitHandler,
  setToolbarRefresh,
} from "./canvas/iframe-host";
import { runInsertZoneAction } from "./editor/insert-zone-action";
import { canvasSlashHandler } from "./editor/canvas-slash-bridge";
import { makeCanvasContextMenuHandler } from "./editor/canvas-context-menu";
import { mountStatusbar, renderStatusbar } from "./surfaces/statusbar";
import { cellForPane, paneGridReady } from "./panels/pane-grid";
import { notify } from "./services/notify";
import { createLiveSurfaceSaver } from "./services/live-surfaces";
import { createLiveComponentLane } from "./services/live-components";
import { evictPreview, previewDefinitionsMoved } from "./browse/library-preview";
import { framePreviewRealm, setPreviewRealmFactory } from "./preview-realm/client";
import { beginProjectOpening, isOpeningProject } from "./project-opening";
import { beginActivity } from "./panels/activity-panel";
import {
  downloadFile,
  parseCollabSource,
  parseSourceForPath,
  saveFile,
  setDocumentSavedListener,
  uploadFile,
} from "./files/file-ops";
import { serializeDocument } from "./files/serialize-document";
import { parseJsonDocument } from "@jxsuite/schema/json-layout";
import type { JsonLayout } from "@jxsuite/schema/json-layout";
import { formatForPath, loadFormats } from "./format/format-host";
import {
  followOpenDocuments,
  loadProject as _loadProject,
  openProject as _openProject,
  findHomePage,
  fileMoveDeps,
  loadDirectory,
  loadProjectDirectories,
  openFileInPane,
  openFileInTab,
  openLastSessionOrHome,
  noteFileRemoved,
  reloadCleanTab,
  reloadFileInTab,
  setSessionWorkspaceShow,
} from "./files/files";
import {
  enterProject,
  leaveProject,
  loadOpenedProject,
  resetProjectRegistries,
} from "./files/open-sequence";
import { noteSavedScript, scriptAddress } from "./canvas/canvas-scripts";
import { startFsSync } from "./files/fs-events";
import { invalidateParamValues } from "./page-params";
import {
  configureCollabNotifier,
  configureCollabParser,
  configureCollabReloader,
  configureCollabSerializer,
} from "./collab/collab-session";
import { invalidateLayoutPickerCache } from "./panels/head-panel";
import { installAutomationHook } from "./services/automation";
import { invalidateLibrary, resetContentView } from "./browse/library-pane";
import { invalidateCollectionPages, resetCollectionPages } from "./content/collection-pages";
import { invalidatePageSummaries } from "./content/page-summaries";
import { invalidateEntrySummaries, noteSavedEntry } from "./content/entry-summaries";
import { invalidateRepeaterSources } from "./canvas/repeater-sources";
import { workingLanguageIn } from "./i18n/working-language";
import { refreshRemoteData } from "./canvas/remote-data";
import { commitEntryTextField, entryFields } from "./content/entry-fields";
import { contentCacheDrops } from "./content/content-collections";
import { resetWritingBanners } from "./content/writing-banner";
import { invalidateEntryPreview, resetEntryPreview } from "./content/entry-preview";
import { resetCollectionsPanel } from "./panels/collections-panel";
import { resetStylesPanel } from "./panels/styles-panel";
import { resetVariablesFocus } from "./style/variables-focus";
import { invalidateMediaCache, isMediaScanPath } from "./ui/media-picker";
import {
  invalidateComponentRegistry,
  invalidateSiteIndex,
  noteReadiness,
  resetSitePanel,
} from "./panels/site-panel";
import { setMediaChangedHandler } from "./files/media-upload";
import { storeDirRef } from "./files/media-paths";
import { applyFileDrop } from "./editor/file-drop-action";
import {
  assistantCommands,
  isAssistantStreaming,
  isAssistantWaiting,
  revealImportHandoff,
  seedAssistantMessages,
} from "./panels/ai-panel";
import { seedPublishConnected } from "./publish/publish-panel";

import { getPlatform, hasPlatform, registerPlatform, routePlainWrites } from "./platform";
import { plainWriteRoute } from "./files/based-writes";
import { noteBufferRead } from "./project-state/buffer";
import { parseMediaEntries } from "./utils/canvas-media";
import { PlatformUnavailableError, resolveDefaultPlatform } from "./platforms/default-platform";
import { mountResizeEdges } from "./resize-edges";
import {
  defBadgeLabel,
  defCategory,
  mountSignalsPanel,
  registerSignalsCommands,
} from "./panels/signals-panel";
import { outlineCommands } from "./panels/outline-expansion";
import { componentPathOf, noteComponentSaved, onComponentsRemoved } from "./files/components";
import { maybePromptJxsuiteUpdate } from "./packages/jxsuite-update";

import webdata from "../data/webdata.json";
import { registerDataExplorerCommands } from "./panels/data-explorer";
import {
  cloneRepository,
  loadDiffForLens,
  registerSourceControlCommands,
  noteFileSaved,
  scheduleGitRefresh,
  setSourceControlDeps,
} from "./publish/source-control";

import { registerKit } from "./ui/kit";
import "./ui/panel-resize.js";
import { focusOpenedDocumentTab } from "./ui/keyboard-home";
// Built-in schema-form controls (schema-builder, secret) register on import
import { invalidateReferenceEntries } from "./ui/form-controls.js";
import { initLayers, isModalOpen, showAlertDialog } from "./ui/layers";
import {
  focusActivePane,
  initShortcuts,
  registerStudioCommands,
  settleKeyboard,
} from "./editor/shortcuts";
import type { ProjectOpenOutcome, ProjectOpenTarget } from "./editor/shortcuts";
import { createCommandRegistry } from "./commands/registry";
import { chordsInScopes } from "./commands/keymap";
import { FRAME_KEY_SCOPES, HOST_ONLY_COMMANDS } from "./canvas/iframe-keys";
import { createLiveContext } from "./commands/live-context";
import { hasAiCredentials } from "./services/ai-models";
import { mount } from "./surfaces/rail";
import * as toolbarPanel from "./surfaces/commandbar";
import * as overlaysPanel from "./panels/overlays";
import * as rightPanelMod from "./panels/right-panel";
import * as chatPanelMod from "./panels/chat-panel";
import { setProjectAdopter } from "./services/project-adoption";
import { setImportHandoff } from "./services/import-seed";
import { watchConnection } from "./services/connection";
import { commitTabBuffers, tabBufferUnsaved } from "./services/monaco-buffer";
import { opensAsText, openUnreadDocument } from "./tabs/unread";
import { imageEditorDirty } from "./media/image-editor";
import { clearTyping } from "./tabs/typing";
import * as leftPanelMod from "./panels/left-panel";
import * as tabStrip from "./panels/tab-strip";
import * as paneContext from "./panels/pane-context";
import { selectStylebookTag } from "./panels/stylebook-panel";
import { registerLayersDnD, registerComponentsDnD, registerElementsDnD } from "./panels/dnd";
import { registerCanvasDndBridge } from "./panels/canvas-dnd-bridge";
import { defaultDef } from "./panels/shared";
import { registerFormulaEditorCommands } from "./panels/formula-workspace";
import { closeFunctionEditor } from "./panels/editors";
import {
  blockBarCommands,
  formatCommands,
  initBlockActionBar,
  isEditChromeTarget,
  returnFocusToCanvas,
  registerSelectionCommands,
  releaseBlockActionBar,
  renderBlockActionBar,
  suppressBlockActionBar,
} from "./panels/block-action-bar";
import { handleTagClick, initDynamicTag } from "./panels/dynamic-tag";
import { closeTagPopover } from "./panels/tag-popover-door";
import { initCssData } from "./panels/style-utils";
import { initQuickSearch } from "./panels/quick-search";
import { hydrateAccountStatus } from "./account-status";
import { showToastNotices, wireActionReports } from "./account/action-flow";
import { isActionRequired } from "./platform-errors";
import { hydrateProjectList } from "./project-list";
import { addRecentProject, hydrateRecentProjects, removeRecentProject } from "./recent-projects";
import { hydrateSettings, settingsSettled, watchRemoteSettings } from "./services/settings/kernel";
import { initWelcome } from "./surfaces/welcome";
import {
  openProjectPickerModal,
  platformUsesRepoPicker,
  registerAddRepositoryCommands,
} from "./new-project/add-repo-modal";
import { registerNewProjectCommands } from "./new-project/new-project-modal";
import {
  invalidatePageRouteCache,
  registerInspectorCommands,
  renderPropertiesPanel,
} from "./panels/properties-panel";
import { liveElementCommands, setContextMenuNavigate } from "./editor/context-menu";
import { registerSeoCommands } from "./panels/seo-modal";
import { ensurePopoverRevealWatch, setOpenPopover } from "./canvas/popover-state";
import { setOpenDialog } from "./canvas/dialog-state";
import { registerA11yCommands } from "./services/a11y-report";
import { registerPopoverCommands } from "./services/popover-report";
import { registerStyleCommands } from "./panels/style-panel";
import { setGridSavedListener } from "./grid/grid-controller";
import { registerGridCommands } from "./grid/grid-open";
import { registerExtensionCommands } from "./settings/extension-commands";
import { checkJxnRegistration, fileTypeCommands } from "./services/file-types";
import {
  registerSettingsCommands,
  rememberStylesView,
  showSettingsDocument,
  showUnreadProjectFile,
} from "./settings/settings-document";
import {
  installWorkspaceFollow,
  revealInPane,
  switchWorkspace,
} from "./workspace/workspace-switch";
import { workspaceBackCommands } from "./workspace/workspace-back";
import type { HomeWorkspaceId, WorkspaceId } from "./workspace/workspace-ids";
import { openWorkspaceHome, placeWorkspaceHome } from "./workspace/workspace-home";
import { registerPreferencesCommands } from "./settings/preferences-dialog";
import { registerAboutCommands } from "./about/about-modal";
import { registerCollabCommands } from "./collab/collab-commands";
import { registerContentViewCommands } from "./browse/library-commands";
import { registerSearchCommands } from "./panels/search-panel";
import { invalidateSearchIndex } from "./services/project-search";
import { forgetBuildCheck } from "./publish/publish-changes";
import { registerFileFormatCommands } from "./format/convert-file";
import { registerFileMoveCommands } from "./files/file-move";
import { registerPublishCommands } from "./publish/publish-commands";
import { registerGridViewCommands } from "./grid/saved-views";
import { registerRedirectsCommands } from "./grid/redirects-grid";
import { registerContentCommands } from "./content/entry-commands";
import { registerAddNewCommands } from "./create/add-new-commands";
import { registerMediaCommands } from "./media/media-commands";
import { focusMediaHome, resetMediaLibrary } from "./media/media-library";
import { pickEntryImage } from "./content/entry-image-pick";
import { focusPublishHome, startPublishReview } from "./publish/publish-workspace";
import { registerI18nCommands } from "./i18n/i18n-commands";
import { convertToComponent } from "./editor/convert-to-component";
import type { GitDiffState } from "./types";
import type { Tab } from "./tabs/tab";
import type { JxDocument, JxMutableNode, ProjectConfig } from "@jxsuite/schema/types";
import { setBundleBase } from "./services/bundle-base";
import { mountBootFailureTree, mountShellTree } from "./shell/tree";
import {
  PROJECT_FILE_NAMES,
  isProjectConfigPath,
  parseProjectSource,
} from "@jxsuite/schema/project-file";
import { learnProjectFileName } from "./files/project-file-name";
import { projectConfigPath } from "./tabs/tab";

// The bundler's `<link rel=modulepreload>` batching is installed on the module scope: before the
// First lazy `import()` of any surface that runs, so the palette's first open does not pay a
// Document recalculation per chunk (see the module's header for the trace that asked for this).
installModulePreloadBatcher();

/**
 * Anchor every shipped-asset URL to THIS module's directory.
 *
 * Only an ENTRY may do this, and it must be an entry: `splitting: true` may hoist any other module
 * into a content-hashed chunk under `dist/chunks/`, where `import.meta.url` means something else
 * entirely. That is not hypothetical — it is the bug this call fixes, in `services/monaco-setup`.
 * `tests/entry-anchors.test.ts` holds the line in both directions.
 *
 * Placed before any other statement so nothing can read the base before it exists. In ESM the
 * entry's body runs AFTER its whole static import graph, so a module that called `bundleUrl()`
 * during evaluation would still throw — deliberately, and loudly. Nothing does today: Monaco is
 * reached only through the dynamic `services/monaco-lazy`, and `workerUrl` runs inside
 * `MonacoEnvironment.getWorker`.
 */
setBundleBase(import.meta.url);

/**
 * What the derivation's commands and follows need from the rest of Studio: an opener, and a reader
 * for the one preset whose subject is not a document at all.
 *
 * `loadDiff` is here rather than in `workspace/pane-derive.ts` because that module owns no I/O —
 * which is what lets its whole decision-making half be tested with no platform. It is the same pair
 * of reads `publish/source-control.ts` makes for a Before and after; an added file has no `HEAD`
 * copy, so its "original" is the empty string rather than a `gitShow` that would throw.
 */
const derivationDeps: DerivationDeps = {
  /*
   * `fileExists` answers the locale companion's one question: the resolver computes WHERE this
   * document's copy in another language would live, and only the disk can say whether anybody has
   * written it. A read that throws is the platform's own answer for "no such file" — every backend
   * rejects rather than returning empty — so the catch is the negative case, not an error being
   * swallowed. Memoised per wanted path by `probeTranslationFor`, so it costs one read per locale a
   * pane is actually pointed at.
   */
  fileExists: async (path: string) => {
    try {
      await getPlatform().readFile(path);
      return true;
    } catch {
      return false;
    }
  },
  loadDiff: loadDiffForLens,
  openFileInPane,
};

// ─── Globals ──────────────────────────────────────────────────────────────────
// These mutable variables are local to studio.js for now. As sections are extracted
// Into their own modules, they will migrate to ctx in store.js.

// The FOCUSED pane's canvas mode. The pane rule (a lens draws in a mode of its own) lives in
// `canvas/canvas-surface.ts`, beside the panes, because the answer is a property of a pane and
// Every other pane has its own — this is just the focused one, which is what a panel drawn once
// For the whole shell means by "the canvas mode".
//
// It is a READ, and it is injected only into surfaces the shell draws once: the toolbar, the
// Inspector, the block bar, the overlays, the live-render context and the canvas view commands.
// `panels/pane-context.ts` used to take it too and is the reason this comment exists — a bar drawn
// Once per pane asking "what mode is the canvas in" got the answer for a pane it was not drawing,
// So the Export button appeared in BOTH bars the moment either pane entered Code. A pane-scoped
// Caller asks `canvasModeOfPane(paneId)` or `canvasModeOfTab(tab)`, and
// `scripts/check-pane-singletons.ts`'s fourth rule is what says so mechanically.
function getCanvasMode() {
  return canvasModeOfPane(workspace.activePaneId);
}

/**
 * Write a tab's BASE canvas mode. **The only writer, and it cannot find a tab on its own.**
 *
 * It used to open with `const tab = activeTab.value` and every injected `setCanvasMode` was `(mode:
 * string) => void`, which is how the pane context bar's Editor picker — drawn per pane, from
 * `tabOfPane(paneId)` — moved the FOCUSED pane's tab into Code: click "Code" in the side bar and
 * the primary became a Code editor while the side pane went on drawing Design. There is no
 * zero-argument variant anywhere in the graph now; a caller drawn once for the shell passes
 * `activeTab.value` where a reviewer can see it, and a caller drawn for a pane passes that pane's
 * tab.
 *
 * No pane check. It used to refuse a mode the tab's pane could not host, because the side pane was
 * capped to the cheap editor kinds and a cap enforced only at the split is one a context-bar click
 * walks straight back out of. Both panes host every kind, so the only thing that can refuse a mode
 * is the document not declaring it — which `canvas.setMode` checks by name.
 *
 * @param {Tab | null} tab - The tab to move. `null` is a no-op.
 * @param {string} mode
 */
function setCanvasMode(tab: Tab | null, mode: string) {
  if (!tab) {
    return;
  }
  /* THIS tab's mode, not the focused pane's. `getCanvasMode()` here meant that leaving git-diff in
     the side pane kept `shell.git.diffState` alive whenever the primary was in some other mode —
     and, worse, that changing the PRIMARY's mode cleared the diff the side pane was still showing. */
  if (canvasModeOfTab(tab) === "git-diff" && mode !== "git-diff") {
    shell.git.diffState = null;
  }
  tab.session.ui.canvasMode = mode;
  // The Styles home view follows the author's own switches between Variables and Elements.
  if (isProjectConfigPath(tab.documentPath)) {
    rememberStylesView(mode);
  }
}

// ─── Component registry ───────────────────────────────────────────────────────

/**
 * Drill into a component (or a layout) — as a REAL TAB, not a document swapped in under the current
 * tab's id, and BESIDE the page rather than over it.
 *
 * The old implementation rewrote `tab.documentPath` and left `tab.id` alone, and everything
 * downstream believed the id: `openFileInTab`'s dedupe stopped matching, so re-opening the page
 * from the tree called `openTab` with an id that was already in the map — overwriting the entry
 * without disposing the old tab's effect scope and pushing a SECOND copy of the id into `tabOrder`,
 * which is a duplicate lit `repeat` key and a lost document stack.
 *
 * What the drill-in keeps is the RELATIONSHIP: the new tab records the document it was opened from
 * and the strip prints it. The parent stays open, right where it was.
 *
 * Four deliberate properties, three of them new and each with a failure behind it:
 *
 * 1. **To the side.** §14.2 says so, the shell redesign had promised it since its chrome phase, and
 *    it never shipped — the chain ran `openFileInTab` → `openTab` → `activePane()`, so "open the
 *    layout that wraps this page" opened it ON TOP of the page it was teaching about.
 * 2. **The focus FOLLOWS.** The open is a gesture, not a read: the author asked to edit the
 *    component, so the pane it lands in takes the keyboard. The failure it replaces is the opposite
 *    one — an assistant pane that takes the keyboard means the author's next keystroke edits the
 *    definition instead of the document they are looking at, which is why the READS
 *    (`pane.compareWith`, the derivation follow, session restore) browse with `focus: false`.
 * 3. **A PREVIEW tab**, because drilling in is browsing: the second drill-in takes the same slot
 *    instead of littering the side strip, and an edit promotes it (`promoteDirtyPreviewTabs`).
 * 4. **An ordinary tab, not a derivation.** "Edit definition" is a commitment to edit one
 *    component; a following pane would yank to a different one on the author's next canvas click.
 *    The following form is `pane.derive { preset: "component" }`, opted into by name.
 *
 * `openedFrom` is unchanged — §14.2's relationship, which nothing pops and nothing restores from.
 *
 * @param {string} componentPath
 * @docs studio/interface/tabs
 */
async function navigateToComponent(componentPath: string) {
  const from = activeTab.value;
  /* {@link receivingPane}, not `paneBeside`: the pane beside this one may be a LENS, which owns no
     tab. The open then landed in a `tabOrder` `tabOfPane` hops straight past, so the read below got
     the SOURCE tab back, `opened.documentPath !== componentPath`, and the one relationship this
     function exists to record (§14.2) was skipped without a sound. */
  const target = receivingPane(activePane().id);
  const alreadyOpen = [...workspace.tabs.values()].some((t) => t.documentPath === componentPath);
  await openFileInTab(componentPath, { paneId: target.id, preview: true });
  const opened = tabOfPane(target.id);
  if (!alreadyOpen && from && opened && opened.documentPath === componentPath) {
    opened.session.openedFrom = { documentPath: from.documentPath, tabId: from.id };
  }
  setActivityTab("layers");
}

// There is no `navigateBack` / `navigateToLevel` here any more, and no `confirmLeaveDirtyChild`
// Beneath them. All three served the sub-document stack, which nothing could push onto — see
// `tabs/tab.ts`. The dirty prompt they shared was about a POPPED frame discarding a child's edits;
// A drilled-in component is a real tab now, and `panels/tab-strip.ts` owns the prompt for closing
// One. That prompt is two-way where this was three-way — see `showSaveDiscardDialog`'s ledger entry.

// ─── Webdata ──────────────────────────────────────────────────────────────────

/*
 * The two `<datalist>`s that used to be built here — `#tag-names` from `webdata.allTags`, and
 * `#css-props` filled with ~600 options in a `requestIdleCallback` — are GONE, and they were dead
 * rather than convertible. A datalist is reached only through a `list="<id>"` on a control, and
 * nothing in this package has carried one since the Inspector's inputs became documents: `grep -rn
 * "tag-names" packages sites` found this file and the test that asserted this file. So the boot was
 * appending a hidden host to `<body>`, painting six hundred elements into it a frame later, and
 * reaching back for them with `document.querySelector` — for nothing to read.
 *
 * Converting them would have written a surface whose consumer does not exist. What survives is the
 * half that had one: `initCssData` fills the CSS initial-value map the Style tab reads to decide
 * whether a property is set or merely defaulted, and it takes `webdata` directly.
 */
initCssData(webdata);

// ─── Module-level UI state (must be before render() call) ─────────────────────

// ─── Bootstrap ────────────────────────────────────────────────────────────────

// Register the default platform adapter (PAL) if none was pre-registered (desktop registers its own
// On window.__jxPlatform). resolveDefaultPlatform picks cloud when the shell signalled it, creating
// The cloud adapter inside THIS bundle so collab shares studio's single yjs, else the dev server.
//
// Unless a launcher was declared or announced and registered nothing: then there is no adapter to
// Pick, and resolveDefaultPlatform throws rather than hand a desktop window the dev-server adapter
// (what 5.0.0-5.1.3 did — a frame that drew, and a first click that said "Failed to fetch"). The
// Boot-failure screen is drawn INSTEAD of the frame, and the error is rethrown because ESM has no
// Top-level return: stopping the module is the only way to keep every line below from running
// Against no platform, and the uncaught error is the console's copy of what the screen says.
// Nothing above this line may call getPlatform(), or it would throw first with a message about
// Registration order instead of this one.
if (!hasPlatform()) {
  try {
    registerPlatform(resolveDefaultPlatform());
  } catch (error) {
    if (error instanceof PlatformUnavailableError) {
      await mountBootFailureTree(error.refusal);
    }
    throw error;
  }
}

mountResizeEdges();

// The UI kit: every jx-* element defined from bundled JSON, and its theme adopted, before any
// Surface can mount. Registration touches no network, so nothing here waits on it.
void registerKit();

// ─── Render loop ──────────────────────────────────────────────────────────────

/* The application frame, before anything adopts a host out of it. index.html carries an empty body
   and this is the only definition — see src/shell/tree.ts for what that fixed.

   AWAITED, and it has to be: the frame is a Jx document now, so it renders one microtask after
   insertion and only once the kit's elements are defined. `initShellRefs()` on the next line reads
   five of its cells with `querySelector`, and every module that holds one of those would otherwise
   hold a null — silently, because a null host is only noticed by whatever renders into it later. */
await mountShellTree();

initShellRefs();
// One effect projects the dock record onto the shell grid — collapse classes and column widths.
mountShell();

// Mount extracted panel modules
toolbarPanel.mount(requireShellRef(toolbarEl, "toolbar"), {
  closeFunctionEditor: () => closeFunctionEditor(),
  getCanvasMode,
  openProject: () => openProject(),
  openRecentProject: (root: string) => openRecentProject(root),
  renderCanvas: () => renderCanvas(),
  safeRenderRightPanel: () => safeRenderRightPanel(),
  saveFile: () => saveFile(),
  setCanvasMode,
});

initLayers();
/* Every out-of-canvas preview is drawn in one frame of its own, made on the first request
   (`project-state.md` §11.2): nothing a project defines is ever registered in this window. */
setPreviewRealmFactory(framePreviewRealm);
/* Before anything reaches the backend: an `action-required` refusal (desktop.md §10.4) can be the
   answer to the very first request, and the dialog that offers its actions needs the layers above. */
wireActionReports();
initQuickSearch({ openRecentProject: (root: string) => openRecentProject(root) });

/* The pane's four surfaces come from its CELL, not from `document.querySelector`.
   AWAITED, for the reason `mountShellTree()` gives one line up: the grid is a Jx document now, and
   the runtime waits for the kit to be defined before it renders — so `mountShell()` STARTING the
   grid is not the same event as the grid existing, and the three mounts below read the primary
   cell's boxes on the line after it. Each of those modules still holds one host, which is exactly
   right while the grid draws one cell and is what `mountForPane` replaces when it draws two. */
await paneGridReady();
const primaryCell = cellForPane(PRIMARY_PANE);

tabStrip.mount(primaryCell?.strip ?? document.createElement("div"));

/**
 * Give the keyboard to the home a Back landed on (`workspace/workspace-back.ts`): the media tile
 * that was opened, the change whose comparison it was. One function for the Back control and for
 * Escape, so the two land in the same place.
 */
function focusWorkspaceHome(paneId: string, id: WorkspaceId): void {
  if (id === "media") {
    focusMediaHome(paneId);
  } else if (id === "publish") {
    focusPublishHome(paneId);
  }
}

paneContext.mount(primaryCell?.chrome ?? document.createElement("div"), {
  downloadFile,
  uploadFile,
  // No `getCanvasMode`: the bar is drawn once per pane and asks its own pane. See `PaneContextCtx`.
  parseMediaEntries,
  setCanvasMode,
  closeTab: tabStrip.requestClose,
  focusHome: focusWorkspaceHome,
});
/* The diff's Visual/Code switch decides whether the status bar's zoom field is drawn, and the half
   it writes is not reactive — so the switch repaints the bar as well as the stage. See
   `setDiffChromeRepaint`. */
setDiffChromeRepaint(renderStatusbar);

overlaysPanel.mount({
  isEditing,
  renderBlockActionBar,
});

initBlockActionBar({
  getCanvasMode,
  navigateToComponent,
});
// The iframe's re-emitted selection snapshot drives the parent format toolbar refresh (4b-2).
setToolbarRefresh(renderBlockActionBar);
// The other half of that seam: a pointerdown inside a canvas frame ends the bar's suppression (the
// Canvas is in play again). It is the only signal that can, because clicking the SAME
// Already-selected element changes nothing the render path can compare.
setCanvasPointerDownHandler(() => {
  shell.focusRegion = "pane";
  shell.lastUsedRegion = "pane";
  releaseBlockActionBar();
  /* A press in the canvas is a press outside the tag popover, which the platform's own light
     dismiss cannot see across the frame. A press on a chip opens its own popover with the click
     that follows (studio.md §6.9). */
  closeTagPopover();
});
// A chip pressed in a block the author had already chosen opens that chip's popover.
setCanvasTagClickHandler(handleTagClick);
initDynamicTag(returnFocusToCanvas);
// The cross-origin insertion "+" click runs the parent-realm slash-menu → mutateInsertNode flow.
setInsertZoneClickHandler(runInsertZoneAction);
// Files dragged from the OS onto a canvas: upload, then replace an image's source or insert.
setFileDropHandler(applyFileDrop);
// Every upload surface routes through uploadAssets(); refresh the three caches that list project
// Files afterwards. Injected here because all three modules import from media-upload.
setMediaChangedHandler(async (dir, overwritten) => {
  // A store's folder is in none of them: `media/media-backend.ts` hears of its changes itself.
  if (storeDirRef(dir) === null) {
    invalidateMediaCache();
    invalidateLibrary();
    invalidateSiteIndex();
    await loadDirectory(dir);
    renderLeftPanel();
  }
  /* Bytes replaced IN PLACE change no listing, so nothing above redraws what was already drawn from
     them. Every pane draws again, and its asset resolver now carries the path's repaint key. */
  if (overwritten !== undefined) {
    for (const pane of workspace.panes) {
      renderCanvas(pane.id);
    }
  }
});
// The in-iframe "/" trigger drives the parent-realm slash menu across the bridge.
setCanvasSlashHandler(canvasSlashHandler);
// Canvas right-clicks show the parent-realm Jx element context menu across the bridge.
setCanvasContextMenuHandler(makeCanvasContextMenuHandler());
// Stylebook hits decode to a TAG in the host and route here (null = clicked chrome/empty space).
setStylebookHitHandler((tag, media) => {
  if (tag) {
    selectStylebookTag(tag, media);
  } else {
    shell.stylebook.selection = null;
    updateSession(activeTab.value, { ui: { activeSelector: null } });
  }
});
/* Two duties, one listener, because both answer the same question: intent has left the canvas.
   Pointerdowns over the canvas land inside the cross-origin iframe and never reach this listener,
   so a hit here IS parent chrome — which is why the listener can be this blunt and why it cannot
   double-fire with the iframe's own click-away commit.

   1. Commit-on-parent-click: it ends the live inline-edit session, which the iframe cannot observe
      itself (layers panel, tab strip, right panel…).
   2. The block action bar goes with it. The bar is `position: fixed` and clamped into the window,
      so it can sit over the pane context bar, the Inspector and the docks; an author
      working in the Inspector's Logic tab reported it "blocking a part of the interface that the
      user needs to utilize". It is SUPPRESSED, not dismissed — a plain dismiss flashes back on the
      next snapshot or overlay repaint — and it comes back the moment the canvas takes a pointer or
      the selection moves. Nothing here touches the selection: the Inspector edits the selected
      node, so a click into it must keep the thing it is about to edit.

   Both spare the edit-session chrome (`isEditChromeTarget`: the bar, its `⋮` menu, the link
   popover, the slash menu) — those surfaces act ON the session and the bar rather than away from
   them. Only the suppression spares the canvas STAGE, whose margins, artboard headers and insertion
   "+" are parent-realm elements around the frame: they are the canvas, not somewhere else in the
   shell, and hiding the bar to pan or to nudge the zoom would be the app losing the author's place
   for them. */
document.addEventListener(
  "pointerdown",
  (e) => {
    if (isEditChromeTarget(e.target)) {
      return;
    }
    if (getEditSnapshot().editing) {
      commitActiveEditSession();
    }
    if (!(e.target instanceof Node) || stageContaining(e.target) === null) {
      suppressBlockActionBar();
    }
  },
  true,
);

// Unsaved-changes guard: saving is explicit (no idle autosave), so warn before the window unloads
// While any open tab has unsaved edits. For collab tabs, `dirty` reflects the room-level unsaved
// State; closing loses in-memory edits that were never flushed to disk.
/*
 * `dirty` alone could not see a Monaco buffer, and quitting is the one exit no disposer follows.
 *
 * A keystroke in the source view or the dock's Logic tab reaches the document on a 600ms / 500ms
 * debounce, and nothing marks the tab dirty in the meantime — so typing the last character of a
 * handler and pressing ⌘Q left with no prompt at all. There is no flush to make here: `beforeunload`
 * cannot await, and the source view's commit parses through the format host before it assigns, so
 * the answer would arrive after the window is gone. The buffer is asked directly instead —
 * `tabBufferUnsaved` is the author's own typing that the document has not been given.
 */
export function hasUnsavedTabs(): boolean {
  for (const tab of workspace.tabs.values()) {
    if (tab.doc.dirty || tabBufferUnsaved(tab) || imageEditorDirty(tab)) {
      return true;
    }
  }
  return false;
}

const commitTypedField = watchTypedFields(document);

window.addEventListener("beforeunload", (e: BeforeUnloadEvent) => {
  // The session, so a relaunch reopens what was open (§14.8). Before the prompt, not after: the
  // Author may cancel the close, and the record is the same either way.
  flushSession();
  flushPendingEdits();
  // A setting still being typed is written now, and the prompt gives the write time to land.
  const writing = commitTypedField();
  if (writing || hasUnsavedTabs()) {
    // The HTML standard's trigger for the leave-page prompt; the legacy `returnValue` is deprecated.
    e.preventDefault();
  }
});

/* No `initCanvasUtils` any more, and the three functions it injected are why.
   `getZoom` and `setZoomDirect` were `activeTab.value?.session.ui.zoom` — the FOCUSED pane's tab —
   while every geometry function in `canvas/canvas-utils.ts` already took an explicit
   `CanvasSurface`. So the pan and the wrap were per-stage and the SCALE was not: the unfocused pane
   drew at the focused tab's scale, the side pane's `+` zoomed the primary's document, and the side
   pane entering Design snapped the primary to whatever it had fitted itself to. `getCanvasMode`
   was the same shape one layer down. The module reaches all three through the surface it is given
   (`tabOfPane(surface.paneId)`), so there is nothing left to inject.

   No `initCanvasLiveRender` either, and it went for the same reason one layer further down again.
   `getCanvasMode` was the ONLY thing that context carried, and `resolveCanvasDocument` used it
   while ALSO reading `activeTab.value` for the document path, the layout toggle and the preview
   params — so the pane the render had already been resolved for was discarded and the focused
   pane's answers substituted for all six. It takes the tab now, and the injection point had
   nothing else in it. */
initCanvasPatcher({
  renderOverlays,
  scheduleCanvasRender,
});
// When the iframe canvas can't apply a posted patch surgically, fall back to a full render.
setIframePatchEscalation(scheduleCanvasRender);
setEntryFieldWriter(commitEntryTextField);
setEntryImagePicker(pickEntryImage);
// One global coordinator monitor drives cross-frame palette→canvas drops (Phase 4c).
registerCanvasDndBridge();
initCanvasRender({
  get gitDiffState() {
    return shell.git.diffState;
  },
  openFileFromTree,
  setCanvasMode,
  setGitDiffState: (state: GitDiffState | null) => {
    shell.git.diffState = state;
  },
});

initWelcome({
  openRecentProject: (root: string) => openRecentProject(root),
});

/* There is no stage-handover effect here any more.
   It existed because the shell had one `#canvas-wrap` and a pane is the unit of render, so "which
   pane owns the stage" had to be re-answered every time focus moved. `panels/pane-grid.ts` builds a
   cell per pane and registers its stage with it; nothing moves, and nothing has to be repainted
   because it changed hands. */

/**
 * The working language in force, as the canvas renders it: computed rather than read from the
 * stored choice, so a render is scheduled when the language that is posted moves and not when it
 * does not. Over `workspace.projectConfig`, the reactive config, so declaring the stored language
 * draws the canvas in it, and a choice stored on a project in one language (where none is posted)
 * draws nothing again.
 */
const effectiveWorkingLanguage = computed(() => workingLanguageIn(workspace.projectConfig));

/**
 * One pane's render subscriptions.
 *
 * Effect-driven canvas rendering, split into three triggers so document changes can be
 * distinguished from mode/UI changes:
 *
 * - Doc-effect: tracks only the document root reference. Document mutations that were consumed
 *   surgically by the canvas patcher skip the full render here.
 * - Ui-effect: tracks canvas mode and UI flags; always schedules a full render.
 * - The colour-scheme post, which is a document-level attribute flip inside the iframe and
 *   deliberately never part of the ui-effect: flipping the scheme must not re-render.
 *
 * Scheduling is deduped inside `scheduleCanvasRender` (double-RAF).
 *
 * **Keyed on the PANE, not on `activeTab`, and this is what makes `⌘\` and Unsplit work at all.**
 * Both effects used to read the focused pane's tab and schedule "the" canvas. A split moves a tab
 * between panes without changing which tab is active, so neither effect re-ran: the pane the tab
 * LEFT went on displaying it, and Unsplit — where the survivor's `activeTabId` changes but
 * `activeTab` does not — left the primary showing document A while the strip, the jump bar and the
 * Inspector all said B. `tabOfPane` tracks the pane's own `activeTabId`, so the pane that changed
 * is the pane that repaints.
 *
 * @param {string} paneId
 */
function installPaneRenderEffects(paneId: string): void {
  /* The FOLLOW, in this pane's own scope so it stops when the pane leaves the grid.
     No preset subscribes nothing: `installDerivationEffects` declares this pane's own
     `activeTabId` and `tabOfPane(sourcePaneId)` for EVERY derivation, and `diff` and `breakpoint`
     are the two that add nothing beyond that — a lens follows STRUCTURALLY, through `tabOfPane`'s
     hop, which the three effects below already read. A comment here claimed the opposite of
     `pane-derive.ts`'s own docstring for a release; the inputs are listed once, at the effect that
     declares them, and this line points at it rather than restating it. */
  installDerivationEffects(paneId, derivationDeps);
  effect(() => {
    const tab = tabOfPane(paneId);
    if (tab && consumePatchedDocument(tab.doc.document, paneId)) {
      return;
    }
    scheduleCanvasRender(paneId);
  });
  effect(() => {
    const tab = tabOfPane(paneId);
    /* A derived pane's own view axes. A preset change and a breakpoint change are render inputs
       that live on the DERIVATION rather than on the tab, so without these a lens would keep
       drawing whatever it was created with. Accepted cost, stated: the shared `ui.canvasMode` read
       below means a mode flip in the source pane also re-runs the lens's ui-effect — one extra
       full render per human mode flip, which is not a per-keystroke path. */
    const derived = paneById(paneId)?.derived;
    void derived?.status;
    /* …and the SENTENCE, because the stage draws it. `canvas/canvas-render.ts` prints
       `derived.reason` for an unavailable derivation, and `status` alone does not move when the
       reason does: a diff lens that could not read its comparison, whose file the author then
       saves back to HEAD, stays `unavailable` while the sentence becomes "Nothing to compare".
       Untracked, the stage would keep the old sentence until something else repainted it. */
    void derived?.reason;
    if (derived?.kind === "lens") {
      void derived.mode;
      void derived.media;
    }
    if (tab) {
      // A file that did not parse is drawn from its text, which a change on disk replaces.
      if (tab.doc.unread !== null) {
        void tab.doc.source;
      }
      void tab.doc.mode;
      void tab.session.ui.canvasMode;
      /* A comparison is drawn from the two texts in `shell.git.diffState`, and Review changes'
         from the change it has picked, so a pane comparing redraws when either moves: a re-read
         after a save, or another change picked in the list (§21.5, §22.8). */
      if (tab.session.ui.canvasMode === "git-diff") {
        void shell.git.diffState;
        void shell.publish.selected;
      }
      void tab.session.ui.editingFormula;
      void tab.session.ui.editingFunction;
      void tab.session.ui.featureToggles;
      void tab.session.ui.previewParams;
      // The row cap decides which nodes exist, so a new one is a render (`canvas.setRepeaterRows`).
      void tab.session.ui.repeaterRows;
      // A state value set for the canvas is in the scope the render builds (`canvas.setStateValue`).
      void tab.session.ui.stateValues;
      // So is the case of a `$switch` chosen for it (`canvas.setSwitchCase`).
      void tab.session.ui.switchCases;
      // And the variant a surface's specimen is drawn in (`canvas.setSpecimenVariant`).
      void tab.session.ui.specimenVariant;
      void tab.session.ui.showLayout;
    }
    // Project-level render inputs: the stylebook catalogue's filters are shell state, so a change
    // Repaints the canvas with or without a document focused.
    void shell.stylebook.filter;
    void shell.stylebook.customizedOnly;
    /* And the working language: every class the canvas resolves carries it (studio.md §20.6), so
       a change is a render, or the artboard goes on drawing the last language's lists. The bake
       cache is keyed by the body, `$locale` included, so nothing need be dropped for it. */
    void effectiveWorkingLanguage.value;
    scheduleCanvasRender(paneId);
  });
  effect(() => {
    const scheme = tabOfPane(paneId)?.session.ui.previewColorScheme;
    // Scoped to THIS pane's stage: the scheme is a per-tab choice, and an unscoped post flipped
    // Both documents from one pane's control.
    postColorSchemeToLiveHosts(
      scheme === "light" || scheme === "dark" ? scheme : null,
      surfaceForPane(paneId).wrap,
    );
  });
  effect(() => {
    // `canvas.setBindingDisplay`: per tab, so scoped to this pane's stage like the scheme above.
    postBindingDisplayToLiveHosts(
      tabOfPane(paneId)?.session.ui.bindingDisplay ?? "values",
      surfaceForPane(paneId).wrap,
    );
  });
  effect(() => {
    // `canvas.setActiveRow`, and a press in an echo row: per tab, scoped like the two above. The
    // Frame renames attributes; nothing is rendered again.
    postActiveRowsToLiveHosts(
      tabOfPane(paneId)?.session.ui.activeRows ?? {},
      surfaceForPane(paneId).wrap,
    );
  });
  effect(() => {
    /*
     * The other half of `i18n.switchLocale`. Without this the control moves a chip and the artboard
     * goes on drawing the same document left-to-right, which makes the verb a label rather than a
     * rendering context. Scoped to THIS pane's stage for the reason the scheme effect above gives.
     * The document's OWN language when nothing is chosen, so an Arabic file draws right to left
     * without being asked (`getEffectiveRenderLocale`).
     */
    const tab = tabOfPane(paneId);
    const locale = getEffectiveRenderLocale(tab?.session.ui.previewLocale, tab?.documentPath);
    postLocaleToLiveHosts(locale, surfaceForPane(paneId).wrap);
  });
}

/**
 * Subscribe every drawn pane, and unsubscribe one that leaves the grid.
 *
 * A scope per pane rather than one loop over `workspace.panes`, because the distinction the two
 * effects above draw only survives if each pane is tracked separately: an effect that read both
 * panes' documents would re-render BOTH whenever either moved, and `consumePatchedDocument` would
 * skip both whenever one was patched.
 */
const _paneRenderScopes = new Map<string, EffectScope>();

effect(() => {
  const wanted = new Set(workspace.panes.map((pane) => pane.id));
  for (const [paneId, scope] of _paneRenderScopes) {
    if (!wanted.has(paneId)) {
      scope.stop();
      _paneRenderScopes.delete(paneId);
    }
  }
  for (const paneId of wanted) {
    if (_paneRenderScopes.has(paneId)) {
      continue;
    }
    const scope = effectScope();
    _paneRenderScopes.set(paneId, scope);
    scope.run(() => {
      installPaneRenderEffects(paneId);
    });
  }
});

rightPanelMod.mount({
  getCanvasMode,
  // The Assistant tab's body is built by the Inspector and handed to the module that owns the
  // Chat. Injected rather than imported so the dependency runs one way: chat-panel.ts calls back
  // Into right-panel.ts to select its own tab, and this is what keeps that from being a cycle.
  mountAssistant: (host) => chatPanelMod.mount(host),
  navigateToComponent,
  renderCanvas: () => renderCanvas(),
});

// The assistant's create_project tool adopts freshly scaffolded projects through the same
// Flow as the recent-projects list.
setProjectAdopter(openRecentProject);
setImportHandoff(revealImportHandoff);

/* A launcher whose backend can go away says so. Installs nothing on a platform that cannot lose
   one — see services/connection.ts for why only the chromium shell can. */
watchConnection();

/* What source control needs from the bootstrap: the clone flow, which ends by opening the project
   it cloned. */
setSourceControlDeps({
  cloneRepository: () => {
    void cloneRepository({ openRecentProject });
  },
});

/* Review changes keeps a change in its centre and the Publish home in the mode that draws it
   (studio.md §22.8). */
startPublishReview({ setCanvasMode });

leftPanelMod.mount({
  defBadgeLabel,
  defCategory,
  defaultDef,
  getCanvasMode,
  navigateToComponent,
  registerComponentsDnD,
  registerElementsDnD,
  registerLayersDnD,
  renderCanvas: () => renderCanvas(),
  /* The Data panel's Refresh (studio.md §5.6). The canvas runs each of a document's requests and
     server functions once and keeps the answer for as long as the tab is open, so fetching again
     is a verb: forget what the tab holds, and draw it. */
  refreshData: () => {
    /* ONE read of the focus, shared by the tab and the render. The Data panel is a Navigator
       surface, so its subject genuinely is the focused pane, and two resolutions of the same
       fact are two facts: forgetting one tab's answers and then drawing another is a Refresh
       that refreshes nothing. */
    const paneId = workspace.activePaneId;
    const tab = activeTab.value;
    if (tab) {
      refreshRemoteData(tab);
      /* Say so BEFORE the render, and let the frame's report be what stops saying it. The button
         used to fire and repaint 200ms later on a timer, which reported "done" over the old
         values for anything slower than that: a Refresh that visibly did nothing. */
      tab.session.canvas.refreshing = true;
    }
    // The collections a repeater reads are resolved by the backend, and are asked for again too.
    invalidateRepeaterSources();
    renderCanvas(paneId);
  },
  mountSignalsPanel,
  setCanvasMode,
  webdata,
});

renderStatusbar();
// The status bar mounts the jump bar too: the focused pane's breadcrumb trail is its DOCUMENT
// Field, and the only breadcrumb in the shell.
mountStatusbar();
mount();

/* The background-click deselect moved into `editor/shortcuts.ts`'s `installStageGestures`, beside
   the wheel and the middle-drag, because it is a STAGE gesture: it compared against the app's one
   `#canvas-wrap` and one `view.panzoomWrap` and cleared `activeTab`'s selection, all three of which
   name the focused pane rather than the pane that was clicked. */

function safeRenderRightPanel() {
  rightPanelMod.render();
}

/* Monaco JS completions are registered by the function editor when it mounts (see panels/editors),
   NOT here. Registering at startup would await the lazy Monaco load and pull 12.6 MB back onto the
   cold-start path — the exact cost the lazy load exists to avoid. */

// Collab sessions serialize/parse through the format host when mirroring between the structure
// Tree and the shared source text, and surface freezes via the status bar.
configureCollabSerializer(serializeDocument);
// `parseCollabSource` also records a JSON text's layout on the tab — see its docstring.
configureCollabParser(parseCollabSource);
/* A reset room reseeds from its file, so the tab re-reads it before joining the fresh room. A read
   that changes nothing leaves the tab alone. */
configureCollabReloader((path) => reloadFileInTab(path, { onlyIfChanged: true }));
// The source-canonical freeze is a STATE the author is being held in, not an error: a toast that
// Says so, keyed so a run of freezes is one message rather than a stack of identical ones.
configureCollabNotifier((message) => {
  notify.warn(message, { key: "collab.freeze", source: "Collaboration" });
});

/* Every write Studio makes names a base once the host serves the project state contract
   (`project-state.md` §5), and goes straight to the adapter until then. */
routePlainWrites(plainWriteRoute);

let fsUnsub: (() => void) | null = null;
/** (Re)subscribe the sidebar to backend filesystem events for the active project. */
function ensureFsSync() {
  fsUnsub?.();
  fsUnsub = startFsSync({
    /* The Search index holds what each document SAYS rather than which files exist, so it takes
       the raw batch (echoes included: Studio's own saves, renames and deletes change what matches). */
    onFileEvents: (events) => {
      invalidateSearchIndex(events);
      forgetBuildCheck(events);
    },
    /* The four caches keyed on the project's file listing. Each one is derived — the pages tree
       behind the Link-target picker, the layouts listing plus the effective layout's `$head`, the
       `$paths` value enumerations, and the context bar's own memo of the enumerations it has
       already asked for — so a file appearing or disappearing is the only event that can make any
       of them wrong, and it is the same event for all four. The bar's memo is separate from
       `page-params`' because it is keyed per DOCUMENT rather than globally; leaving it behind kept
       a stale candidate list in the picker after the collection changed. */
    invalidateDerivedCaches: (paths, structural = true) => {
      invalidatePageRouteCache();
      invalidateLayoutPickerCache();
      invalidateSiteIndex(paths, structural);
      /* The Content workspace's three: the scan its collections are filtered from, the pages that
         say where each collection is published, and the entry list the Collections panel draws.
         Each is dropped only by a batch that can make it wrong, so a save does not re-walk the
         project or blank the Collections panel (`contentCacheDrops`). */
      const drops = contentCacheDrops(paths, structural);
      if (drops.scan) {
        invalidateLibrary();
      }
      if (drops.pages) {
        invalidateCollectionPages();
        invalidatePageSummaries();
      }
      if (drops.entries) {
        invalidateEntrySummaries();
        invalidateReferenceEntries();
        invalidateRepeaterSources();
      }
      /* The media listing is a walk of `public/` and every collection's `images/`, so only a batch
         under one of them (or one that cannot say what changed) can make it wrong: a file added by
         git, the OS or a Files-panel delete. */
      if (paths === undefined || paths.some((path) => isMediaScanPath(path))) {
        invalidateMediaCache();
      }
      /* A translation made outside Studio's own command (New File, the assistant, git): the
         Languages grid walks again, and a side-by-side companion asks again. */
      if (structural) {
        refreshParityScan();
        forgetTranslationProbes();
      }
      invalidateParamValues();
      paneContext.resetParamValues();
      invalidateEntryPreview();
      /* A layout is read once and kept, so a layout or component changed on disk (git, another
         editor, an agent) must drop it, or the next canvas render frames the page with the copy
         read before the change. A change under layouts/ also redraws the panes: nothing else would,
         and a renamed or deleted template stayed drawn around its pages. */
      invalidateLayoutCacheFor(paths);
      if (paths?.some((path) => isLayoutFile(path))) {
        /* A pane editing a template or a component is left alone: a full render ends the caret's
           session, and saving either one puts the templates that depend on it in this batch. Only a
           document a template frames is redrawn. */
        for (const pane of workspace.panes) {
          const open = pane.activeTabId ? workspace.tabs.get(pane.activeTabId) : undefined;
          const path = open?.documentPath ?? "";
          if (!isLayoutFile(path) && !path.startsWith("components/")) {
            scheduleCanvasRender(pane.id);
          }
        }
      }
      /* The page index reads each page's `$translationKey` once, so a page changed on disk is read
         again (`$page.alternates`, studio.md §4.1). */
      invalidatePageIndexFor(paths);
    },
    onContentChange: reloadCleanTab,
    onFileRemoved: noteFileRemoved,
    // A component rewritten on disk reaches every canvas frame that defined it.
    onDocumentChange: (path) => {
      void liveComponents.changedOnDisk(path);
    },
    /* While the host's subscription is live (`project-state.md` §11.1): a definition a component
       depends on, the component set, the format set and the host's readiness each have an event. */
    onDependentsInvalidated: (paths, tags, applied) => {
      void liveComponents.dependentsInvalidated(paths, tags, applied);
    },
    onComponentsChanged: invalidateComponentRegistry,
    onFormatsChanged: resetProjectRegistries,
    onReadiness: noteReadiness,
    // The watcher is how an outside edit, a checkout or Studio's own write reaches git status.
    noteRepositoryChange: scheduleGitRefresh,
    renderLeftPanel,
  });
}

const _urlParams = new URLSearchParams(location.search);
const _projectParam = _urlParams.get("project") || _urlParams.get("open");

if (!_projectParam) {
  // The desktop app (and other non-?project= hosts) load their project over RPC, so the ?project= branch
  // Below — which is the only place that calls platform.activate() — is skipped. Kick off activate()
  // Here UNCONDITIONALLY so this window's canvasUrl is fetched on boot (the canvas iframe
  // Needs it); a canvas render once it resolves lets ensureHost rebuild against it if it differs from
  // The default (see iframe-host ensureHost's canvasUrl-changed rebuild).
  const _bootPlatform = getPlatform();
  // oxlint-disable-next-line unicorn/prefer-top-level-await -- fire-and-forget: must not block the initial render
  void _bootPlatform
    .activate()
    // No project is bound yet, so this call only warms the canvasUrl; a backend that refuses it
    // Still gets the render below rather than an unhandled rejection.
    .catch((error) => {
      // A refusal that offers an action is the action flow's to explain; it is not a fault.
      if (!isActionRequired(error)) {
        console.error("Boot activation failed:", error);
      }
    })
    .then(() => {
      renderCanvas();
    });
}

if (_projectParam) {
  // ?project= mode: skip normal loadProject, set up site context from the path
  const isAbsPath =
    _projectParam.startsWith("/") ||
    _projectParam.startsWith("~") ||
    /^[A-Za-z]:[/\\]/.test(_projectParam);
  if (!isAbsPath) {
    notify.error(`?project= requires an absolute path (got "${_projectParam}").`, {
      key: "startup.projectParam",
      source: "Startup",
    });
    renderCanvas();
  } else {
    renderCanvas();
    const platform = getPlatform();
    // oxlint-disable-next-line unicorn/prefer-top-level-await -- deliberate fire-and-forget: project probing must not block the initial render
    void (async () => {
      // Hoisted out of the try so the failure can NAME what it failed to open. The catch used to
      // Report a bare `Error: <message>` because the only identifying fact was still block-scoped.
      let fileRelPath = _urlParams.get("file") || _projectParam;
      try {
        const siteCtx = await platform.resolveSiteContext(_projectParam);

        if (siteCtx.sitePath) {
          // Set PAL project root to absolute path so file ops work
          if (siteCtx.sitePath) {
            platform.projectRoot = siteCtx.sitePath;
            // Await activation so the server resolves project-relative static files
            await platform.activate();
          }

          // The same two halves every door runs (`files/open-sequence.ts`), so the registries are
          // Fetched again after an install here too.
          await enterProject({
            platform,
            site: { config: siteCtx.projectConfig || null, root: siteCtx.sitePath },
            state: {
              dirs: new Map(),
              expanded: new Set(),
              isSiteProject: true,
              name: siteCtx.projectConfig?.name || "Project",
              projectConfig: siteCtx.projectConfig || null,
              projectDirs: [],
              projectRoot: siteCtx.sitePath,
              root: siteCtx.sitePath,
              searchQuery: "",
              selectedPath: siteCtx.fileRelPath || null,
            },
          });
          await loadOpenedProject({ loadDirectories: loadProjectDirectories, platform });
          /* The other two ways into a project subscribe, and this one did not, so a project opened
             by its URL never heard about a file changing on disk. */
          ensureFsSync();
          void maybePromptJxsuiteUpdate(siteCtx.sitePath);
        }

        /*
         * THE SESSION — unless the URL named a document.
         *
         * A named document is an instruction and wins, whether it came from `?file=` or from a
         * `?project=` that pointed INTO the project. A bare `?project=<dir>` is "open this
         * project", and what that means is the documents it was last left with (§14.8) — the
         * `project.json → home page` redirect below is the answer this replaces.
         *
         * This branch opens inline and never went near `openHomePage`, so it was the one door of
         * four the session work would have missed, and it is the door a browser reload comes
         * through.
         *
         * It returns when something LANDED — a restored session, or the home page
         * `openLastSessionOrHome` falls back to. A project with neither (no session, no
         * `pages/index.*`) falls through to the inline open below, which is what opens
         * `project.json` itself for a project that has nothing else to show.
         */
        const named =
          _urlParams.get("file") ||
          (siteCtx.fileRelPath && !isProjectConfigPath(siteCtx.fileRelPath)
            ? siteCtx.fileRelPath
            : null);
        // A project file that does not read is relayed with no configuration
        // (`site-architecture.md` §2.3).
        const unread = Boolean(siteCtx.sitePath) && !siteCtx.projectConfig;
        if (!named) {
          await openLastSessionOrHome();
          if (activeTab.value) {
            if (unread) {
              await showUnreadProjectFile();
            }
            renderLeftPanel();
            return;
          }
        }

        // Read and open the file
        fileRelPath = named ?? siteCtx.fileRelPath ?? _projectParam;

        // When opening the project file, default to home page instead (listing-based, no 404 probes).
        if (
          isProjectConfigPath(fileRelPath) ||
          PROJECT_FILE_NAMES.some((name) => fileRelPath.endsWith(`/${name}`))
        ) {
          fileRelPath = (await findHomePage()) ?? projectConfigPath();
        }

        // The project file is shown below as the text it is, which no editor here could parse.
        const content =
          unread && isProjectConfigPath(fileRelPath) ? "" : await platform.readFile(fileRelPath);
        if (content) {
          let frontmatter;
          let parsedDoc;
          let parsedMode;
          let layout: JsonLayout | null = null;
          await loadFormats();
          const fileFormat = formatForPath(fileRelPath);
          let parseError = "";
          try {
            if (fileFormat || !fileRelPath.endsWith(".json")) {
              // ParseSourceForPath throws a descriptive error when no format class claims the
              // Extension (better than letting JSON.parse choke on non-JSON source).
              const result = await parseSourceForPath(fileRelPath, content);
              parsedDoc = result.document;
              ({ frontmatter } = result);
              parsedMode = result.mode;
            } else {
              // With the file's layout, so a save writes it back as it was laid out (issue 308).
              ({ document: parsedDoc, layout } = parseJsonDocument(content, fileRelPath));
            }
          } catch (error) {
            // A document that does not parse opens as its text, as it does from the file tree.
            if (!opensAsText(fileRelPath)) {
              throw error;
            }
            parseError = errorMessage(error);
          }

          // Open in a tab
          const opened = parseError
            ? openUnreadDocument({
                path: fileRelPath,
                text: content,
                reason: parseError,
                sourceFormat: fileFormat?.name ?? null,
              })
            : openTab({
                id: fileRelPath,
                documentPath: fileRelPath,
                /* SAFETY: nothing was refused on this branch, so the parse assigned a document. */
                document: parsedDoc as JxMutableNode,
                ...(frontmatter != null && { frontmatter }),
                layout,
                /* The text a format file was read as, which its save merges with so that what the
               author did not edit keeps its own spelling: a `.jxn` file's comments, a Markdown
               file's markers. Without it the first save from a deep link wrote canonical form. */
                source: fileFormat ? content : null,
                sourceFormat: fileFormat?.name ?? null,
              });
          // The bytes just read are the buffer's base (`project-state.md` §6.1).
          void noteBufferRead(opened, content, fileRelPath);

          if (parsedMode === "content" && activeTab.value) {
            activeTab.value.doc.mode = "content";
          }
          if (isProjectConfigPath(fileRelPath) && activeTab.value) {
            activeTab.value.session.ui.canvasMode = "stylebook";
          }

          // Opening a file is stated by the tab strip and the status bar's DOCUMENT field.
        }
        /* This window may now write its session (§14.8). The `?file=` branch above opens inline and
           never reaches `openLastSessionOrHome`, which is the other place that says this — so
           without it a window opened at a named file would restore other windows' sessions and
           never record its own. */
        markSessionRestored(workspace.projectRoot);
        if (unread) {
          await showUnreadProjectFile();
        }
      } catch (error) {
        notify.error(`Could not open ${fileRelPath || "the project"}.`, {
          detail: errorMessage(error),
          path: fileRelPath,
          source: "Open File",
        });
      }
    })();
  }
} else {
  // Normal mode: probe for project at server root
  // oxlint-disable-next-line unicorn/prefer-top-level-await -- deliberate fire-and-forget: the shell renders first
  void loadProjectAndFollowDocuments();
  renderCanvas();
  ensureFsSync();
}

// Hydrate the recent-projects list from the backend store (desktop/chromium), then refresh the
// Toolbar dropdown + welcome screen, both of which read it synchronously.
// oxlint-disable-next-line unicorn/prefer-top-level-await -- deliberate fire-and-forget: hydration must not block initial render
void hydrateRecentProjects().then(() => {
  toolbarPanel.render();
});

// Hydrate the platform's project catalogue (dev server sites, cloud projects), then refresh the
// Welcome screen, which reads it synchronously. No-op on platforms without listProjects.
// oxlint-disable-next-line unicorn/prefer-top-level-await -- deliberate fire-and-forget: hydration must not block initial render
void hydrateProjectList();

// An AppImage that moved since it registered .jxn says so; no other host has anything to say.
// oxlint-disable-next-line unicorn/prefer-top-level-await -- deliberate fire-and-forget: a notice must not block the first render
void checkJxnRegistration();

// Hydrate the account onboarding status (GitHub-App installation coverage on cloud), then refresh
// The welcome screen's install prompt. No-op on platforms without getAccountStatus.
// oxlint-disable-next-line unicorn/prefer-top-level-await -- deliberate fire-and-forget: hydration must not block initial render
void hydrateAccountStatus().then(() => {
  // After the status: the platform's one-time notices ride on it (desktop.md §10.4).
  showToastNotices();
});

/* Hydrate user settings (AI connection parameters) from the backend store. A setting changing
   repaints, wherever the change came from — this window's Preferences, or hydration landing after
   boot: the kernel holds a reactive revision, and a key-gated surface (the assistant's setup
   notice) reads it inside its own effect, so nothing here repaints anything. */
// oxlint-disable-next-line unicorn/prefer-top-level-await -- deliberate fire-and-forget: hydration must not block initial render
void hydrateSettings();

/*
 * Another window changing a setting is news this one wants. Nothing is lost without it — a patch
 * cannot clobber a key it does not name — but a second window would otherwise show a provider that
 * had been reconfigured somewhere else until it was restarted.
 */
watchRemoteSettings();

/*
 * Settings are written on a queue that coalesces a burst into one send, so a change made in the
 * last moments before the window closes may still be in flight. Draining it here is the difference
 * between "your provider was saved" and a settings file that never heard about it.
 */
globalThis.addEventListener("beforeunload", () => {
  void settingsSettled();
});

// ─── Left panel: delegated to panels/left-panel.js ───────────────────────────

function renderLeftPanel() {
  leftPanelMod.render();
}

/** Load what this window holds, then show what the operating system asks of it from here on. */
async function loadProjectAndFollowDocuments() {
  try {
    await loadProject();
  } finally {
    /* Again, once the project is entered: entering it leaves the previous one, which stops the
       project state subscription the boot's own `ensureFsSync` started, so this door would otherwise
       run the whole session without one. */
    ensureFsSync();
  }
  followOpenDocuments();
}

function loadProject() {
  return _loadProject();
}
/**
 * Open a project, in the window the user asked for, and report what actually happened.
 *
 * THE TARGET IS HONOURED HERE OR NOWHERE. `openProjectFlow` asks the question and this is the
 * bootstrap's side of that contract — which it did not hold up: the hook was wired as `openProject:
 * () => openProject()` against a function that took no target, so "New Window" was collected,
 * dropped on the floor, and fell through to the line below that re-roots THIS window. The dialog
 * worked, the answer was discarded, and picking a project in the file browser replaced the project
 * the user had just said to keep.
 */
async function openProject(target: ProjectOpenTarget = "thisWindow"): Promise<ProjectOpenOutcome> {
  // One open at a time: ⌘O and the toolbar must not start a second over a running one.
  if (isOpeningProject()) {
    return "cancelled";
  }
  // Repo-list platforms (cloud) pick from the user's writable repositories instead of a
  // Backend dialog; the choice opens through the same path as a recent project.
  if (platformUsesRepoPicker()) {
    const picked = await openProjectPickerModal();
    if (!picked) {
      return "cancelled";
    }
    // The catalogue may have gained an entry; refresh it before navigating into the project.
    void hydrateProjectList();
    void openRecentProject(picked.root);
    return "opened";
  }
  const platform = getPlatform();
  // ELSEWHERE, and nothing here closes: no `confirmCloseAll`, no `closeAllTabs`, no re-rooting.
  // `pickProject` exists precisely so this branch can ask which project without `openProject()`'s
  // Side effect of binding the asking window to the answer. The window that opens loads it, adds
  // Its own recent-projects entry, and this one carries on untouched.
  if (target === "newWindow" && platform.pickProject && platform.openProjectInNewWindow) {
    const picked = await platform.pickProject();
    if (!picked) {
      return "cancelled";
    }
    const { declined, focused } = await platform.openProjectInNewWindow(picked.root);
    if (declined) {
      return "cancelled";
    }
    return focused ? "focused" : "newWindow";
  }
  // The SECOND destroyer, and it was ungated for as long as the first one was. `openRecentProject`
  // Below asks `confirmCloseAll` and then calls `closeAllTabs`; this branch reaches
  // `files.ts`'s own `closeAllTabs`, which throws the same documents away by a different call — so an
  // Enumeration of "who calls closeAllTabs" reported the matrix complete while ⌘O, the toolbar
  // Button and the welcome screen all discarded unsaved work in silence. `platformUsesRepoPicker()`
  // Is true only for the cloud platform, so desktop and browser both arrived here.
  if (!(await tabStrip.confirmCloseAll("Opening another project"))) {
    return "cancelled";
  }
  const opened = await _openProject({ renderLeftPanel, resetProjectCaches });
  ensureFsSync();
  return opened ? "opened" : "cancelled";
}
/**
 * The one project-switch reset of the caches panels keep for the project being left: the Site
 * panel's index and filter, the media listing it and every image field read, and the Media
 * workspace's own filter, search and selection. Both open paths run it (this file's
 * `openRecentProject`, and `files.ts`'s `openProject` behind ⌘O, the toolbar and the welcome
 * screen), so neither can show the previous project's pages or media.
 */
function resetProjectCaches(): void {
  invalidateReferenceEntries();
  resetSitePanel();
  resetContentView();
  resetCollectionPages();
  invalidatePageSummaries();
  invalidateEntrySummaries();
  invalidateRepeaterSources();
  resetCollectionsPanel();
  resetStylesPanel();
  resetVariablesFocus();
  resetWritingBanners();
  resetEntryPreview();
  invalidateMediaCache();
  resetMediaLibrary();
}

/** Said when a recent project's folder is gone; the catch below also drops it from Recent. */
const FOLDER_MISSING =
  "The folder no longer exists, so it may have been moved, renamed or deleted. It has been removed from your recent projects.";

async function openRecentProject(root: string) {
  // The Start pane swaps to a progress view while this runs and refuses further clicks; this is
  // The same rule for every other caller (⌘O, the command palette, a second window message).
  const opening = beginProjectOpening(root.split("/").pop() || root, [
    "Sync with the remote",
    "Install dependencies",
    "Read the project",
    "Open the home page",
  ]);
  if (!opening) {
    return;
  }
  // One entry for the whole sequence, not three surfaces for its three phases. Opening a project
  // Used to chain a blocking spinner (dependencies), a transient status line (git sync) and a
  // Confirm-plus-spinner (@jxsuite update), none of them cancellable and none of them surviving
  // The frame they were drawn in — so an open that took forty seconds was indistinguishable from
  // One that had silently failed. Spec studio.md §16.4.
  const activity = beginActivity({
    title: `Opening ${root.split("/").pop() || root}`,
    source: "Open Project",
    steps: [
      "Sync with the remote",
      "Install dependencies",
      "Read the project",
      "Open the home page",
    ],
  });
  try {
    const platform = getPlatform();

    // Multi-window (desktop): if this window already holds a project, open the chosen one in a new
    // Window (focusing an existing window if it's already open) rather than replacing this project.
    if (projectState && platform.openProjectInNewWindow) {
      const { declined, missing } = await platform.openProjectInNewWindow(root);
      if (missing) {
        throw new Error(FOLDER_MISSING);
      }
      activity.done(declined ? "Didn't open the project" : "Opened in another window");
      return;
    }

    /* THE LAST UNGUARDED DESTROYER, and it is the biggest one.
       Past this point the window replaces its project, and `closeAllTabs()` below disposes every
       open document — dirty or not, with no prompt anywhere on the path. ⌘W, the tab ×, quitting
       and the preview slot's replacement each acquired a gate; this one, which throws away the
       whole workspace at once, never had one.
       Asked HERE rather than lower down because everything below it is one-way: `setWindowProject`
       binds this window's backend to the new root, `platform.projectRoot` moves the base every
       relative path resolves against, and `resetProjectShell` drops the surfaces that describe the
       project being left. A prompt after any of those can be answered "keep editing" and leave the
       app pointing at a project it is not showing. The one cost of asking first is the
       already-open-elsewhere case just below, where the switch turns out to be a window focus and
       nothing is closed: a redundant question, and never a lost document. */
    if (!(await tabStrip.confirmCloseAll("Opening another project"))) {
      activity.done("Kept the current project");
      return;
    }

    // Multi-window (desktop): bind THIS window's backend to the project before reading from it. If
    // The project is already open in another window, that window is focused and we bail here.
    if (platform.setWindowProject) {
      const res = await platform.setWindowProject(root);
      if (res.missing) {
        throw new Error(FOLDER_MISSING);
      }
      if (res.declined) {
        // The user declined to run its code, and nothing has moved yet: the tabs above stay open.
        activity.done("Kept the current project");
        return;
      }
      if (res.deduped) {
        activity.done("Already open in another window");
        return;
      }
    }

    platform.projectRoot = root;
    /* Learned first, because it is what says which file `projectConfigPath()` names. */
    await learnProjectFileName(platform);
    const content = await platform.readFile(projectConfigPath());
    /* The project's own config at the root the user chose to open; Studio edits it in that shape
       and does not re-validate it on open, as the folder-picker path in `platforms/devserver.ts`
       does not either. A file that does not read opens the project with none, and is shown as text
       once the project is open (site-architecture.md §2.3): it is a typo, not a project that moved,
       so it must not cost the project its place in Recent. */
    let config: ProjectConfig = {};
    let unread = false;
    try {
      config = parseProjectSource(content, projectConfigPath());
    } catch {
      unread = true;
    }

    /* Left BEFORE its tabs close: closing them is a session shape change, and while this window
       may still write the project being left, the empty workspace would be stored as its session
       (`leaveProject`). */
    leaveProject({ resetProjectCaches });
    closeAllTabs();
    // The shared half every door runs (`files/open-sequence.ts`): source control, the shell's
    // Per-project slots, the registries and the file caches describe the project being left.
    await enterProject({
      fileNameLearned: true,
      left: true,
      platform,
      resetProjectCaches,
      site: { config, root },
      state: {
        ...projectState,
        dirs: new Map(),
        expanded: new Set(),
        isSiteProject: true,
        name: config.name || root.split("/").pop()!,
        projectConfig: config,
        projectRoot: root,
        searchQuery: "",
        selectedPath: null,
      },
    });

    await loadOpenedProject({
      loadDirectories: loadProjectDirectories,
      onPhase: (phase) => {
        activity.step(phase);
        opening.step(phase);
      },
      platform,
    });

    addRecentProject(requireProjectState().name, root);
    // The Navigator shows the panel the workspace frame chose as the project opened (§22.3).
    renderLeftPanel();
    // The project's name is now permanent state in the status bar's PROJECT field.

    activity.step("Open the home page");
    opening.step("Open the home page");
    await openLastSessionOrHome();
    if (unread) {
      await showUnreadProjectFile();
    }
    ensureFsSync();
    activity.done(`Opened ${requireProjectState().name}`);
    focusOpenedDocumentTab();
    void maybePromptJxsuiteUpdate(root);
  } catch (error) {
    // The project likely moved or was deleted — drop the stale entry so it stops cluttering the
    // List, and refresh the dropdown + welcome screen.
    removeRecentProject(root);
    toolbarPanel.render();
    // `fail` raises the Problem, so this path does NOT also notify: an operation with an Activity
    // Entry reports once (`studio-ui-guidelines.md` §13.3 rule 3).
    activity.log(errorMessage(error));
    activity.fail(`Could not open the project at ${root}.`, { path: root });
    // The Problems row is a record, not an announcement: the pane the user is looking at went back
    // To idle, so say why the open did not happen.
    opening.end();
    void showAlertDialog(`Could not open ${root.split("/").pop() || root}`, errorMessage(error));
  } finally {
    opening.end();
  }
}
function openFileFromTree(path: string) {
  return openFileInTab(path);
}

// ─── Commands and the keyboard ────────────────────────────────────────────────

/**
 * Pointer/pan state for ONE pane's stage, read fresh on every gesture.
 *
 * Takes the surface rather than resolving `view.panX` / `getCanvasMode()`, both of which answered
 * for the focused pane: a wheel over the side pane wrote the primary's pan offsets and asked the
 * primary's mode whether panning was even allowed.
 */
const stageContext = (surface: CanvasSurface) => ({
  applyTransform: () => applyTransform(surface),
  canvasMode: canvasModeOfPane(surface.paneId),
  panX: surface.panX,
  panY: surface.panY,
  setPan: (x: number, y: number) => {
    surface.panX = x;
    surface.panY = y;
    surface.needsCenter = false;
  },
});

/**
 * The registry the keyboard dispatches through.
 *
 * Built here, in the bootstrap, because `createCommandRegistry` deliberately has no module-level
 * singleton: the context it closes over is this window's, and a second window gets its own.
 */
const commandRegistry = createCommandRegistry({
  getContext: createLiveContext({
    aiConfigured: hasAiCredentials,
    // The probe `live-context.ts` declared optional and nobody ever passed, so `ctx.ai.streaming`
    // Read false forever. `assistant.stop` is gated on it.
    aiStreaming: isAssistantStreaming,
    aiWaiting: isAssistantWaiting,
    canvasMode: getCanvasMode,
    isCaretActive,
    isModalOpen,
    platform: () => (hasPlatform() ? getPlatform() : null),
  }),
});

registerStudioCommands(
  commandRegistry,
  {
    // The toolbar owns this, and the difference matters on the desktop: its `openUrlExternally`
    // Hands the URL to the launcher's preview-navigate handler — the OS browser — where a bare
    // `window.open` would open a webview with no address bar. The browser build falls back to a
    // New tab either way.
    // `View: Open in Browser` renders the working tree; `Build Site` runs the compiler. Two
    // Verbs, because "what does this page look like?" and "does my site build?" are two questions
    // And only one of them is worth waiting for a bundler and an image pipeline.
    buildSite: () => toolbarPanel.runBuildSite(),
    openInBrowser: () => toolbarPanel.runOpenInBrowser(),
    openProject,
    // Wrapped rather than passed by reference: `saveFile` takes an optional tab and reports
    // Whether the bytes landed, and a hook that neither supplies one nor reads the answer must not
    // Silently forward its own first argument as the tab to save.
    saveDocument: async () => {
      const tab = activeTab.value;
      if (!tab) {
        return;
      }
      // What a source buffer holds goes into the document first, or ⌘S inside the commit's
      // Debounce would save the text from before the last keystrokes.
      await commitTabBuffers(tab);
      await saveFile(tab);
      // Text that would not parse is still only in the buffer, so it is still unsaved.
      if (!tabBufferUnsaved(tab)) {
        clearTyping(tab.id);
      }
    },
  },
  stageContext,
);

// Tab navigation (⌃Tab MRU cycling, ⌘⇧T reopen-closed) is defined beside the tab model it drives.
/* `pane.compareWith` opens into the other pane without moving the keyboard; a compared document of
   another workspace would land hidden by that pane's strip, so it is revealed, which enters its
   workspace (`workspace/workspace-switch.ts`). */
registerTabCommands(commandRegistry, {
  openFile: openFileInTab,
  openFileInPane: async (paneId, path) => {
    await openFileInPane(paneId, path);
    revealInPane(paneId, path);
  },
  focusActivePane,
});

/* The derivation's own two verbs (§18.4), beside the `PaneDerivation` they read and write rather
   than in `paneCommands()`. `tests/app-commands-composition.test.ts` is the guard that this line
   and `appCommandSet()`'s entry stay in step. */
commandRegistry.registerAll(derivationCommands(derivationDeps));

/*
 * The rest of the app's contribution points, each defined beside the state it writes.
 *
 * This block is the bootstrap's whole share of the registry work (§13, §13.5): every record below
 * lives in the module that implements it, and this is the ONE place that composes them into the
 * registry `__jxAutomation.run` projects. Nothing here decides what a command is called, when it is
 * available or what it does — that would be the second definition site the design exists to prevent
 * (§13).
 */
/* The workspace's two halves (`workspace/workspace-switch.ts`): the follow, which enters a tab's
   workspace whenever a tab is activated, and the switch `view.setWorkspace` runs, which puts a
   workspace's tabs (or its home) on screen. The homes are handed in, so the switch imports
   neither the homes' surfaces nor the settings document. */
const workspaceDeps = {
  openHome: (id: HomeWorkspaceId) => {
    openWorkspaceHome(id);
  },
  // The Styles home: the view it was left in, Variables on a first visit (§7.1).
  openStyles: () => {
    showSettingsDocument();
  },
  placeHome: placeWorkspaceHome,
  setInspectorTab: (tab: InspectorTabId) => rightPanelMod.setInspectorTab(tab),
  focusHome: focusWorkspaceHome,
};
installWorkspaceFollow(workspaceDeps);
/** Show a workspace with the bootstrap's homes: what `view.setWorkspace` and a reopen both run. */
function showWorkspaceWithHomes(id: WorkspaceId): void {
  switchWorkspace(id, workspaceDeps);
}
// A project reopens in the workspace it was left in, once its documents are open (§22.1).
setSessionWorkspaceShow(showWorkspaceWithHomes);
registerShellViewCommands(commandRegistry, {
  // The registry's own answer, so a gated-off panel cannot be persisted as a showing tab.
  panelAvailable: (id) => {
    const panel = getPanel(id);
    return panel ? (panel.when?.(commandRegistry.context()) ?? true) : true;
  },
  inspectorTab: () => rightPanelMod.inspectorTab(),
  restingInspectorTab: () => rightPanelMod.restingInspectorTab(),
  afterWorkspaceSwitch: settleKeyboard,
  setInspectorTab: (tab) => rightPanelMod.setInspectorTab(tab),
  showWorkspace: showWorkspaceWithHomes,
});
/* Back to a strip-less workspace's home (Media, Styles, Publish): the pane context bar's Back
   control and Escape. The close goes through the strip's guarded close, so a view with unsaved
   work still asks first. */
commandRegistry.registerAll(
  workspaceBackCommands({
    closeTab: tabStrip.requestClose,
    focusHome: focusWorkspaceHome,
    setCanvasMode,
  }),
);
registerCanvasViewCommands(commandRegistry, {
  getCanvasMode,
  renderPane: renderCanvas,
  setCanvasMode,
  setOpenPopover,
  setOpenDialog,
  setResolvingOpen: paneContext.setResolvingOpen,
});
/* A save moves the working tree under any comparison of that file, and nothing about a
   comparison notices on its own — see `noteFileSaved`. Injected rather than imported: `file-ops`
   must not pull source control into its graph. */
/* The second listener is the live chrome lane: a saved surface document or kit component re-mounts
   the roots it draws in THIS shell (studio-ui-guidelines.md §9.3). Inert for every project but the
   two the chrome comes from, by the saved path alone. */
const liveChrome = createLiveSurfaceSaver({
  notify,
  redefineOnCanvases: redefineElementOnCanvases,
  workspace,
});
/* The project's own components take the same canvas half of that lane, and only that half: a
   project tag is never redefined in the shell, whose realm holds the chrome's kit. A save and a
   change on disk both lead here (`services/live-components.ts`). */
const liveComponents = createLiveComponentLane({
  evictPreview,
  redefineInPreviews: previewDefinitionsMoved,
  noteComponent: noteComponentSaved,
  componentPath: componentPathOf,
  readFile: (path) => getPlatform().readFile(path),
  redefineOnCanvases: redefineElementOnCanvases,
  repaint: renderLeftPanel,
  workspace,
});
/* A component that is gone cannot be redefined away, so the frames that defined it are replaced. */
onComponentsRemoved(() => {
  void replaceCanvasRealms();
});
/* The third is the component registry: a saved definition rewrites its own entry, so an instance's
   Component Settings and the Library read the props the file has now rather than the ones the scan
   saw when the project opened. The Content tab and the Library are told, because neither reads the
   registry reactively. */
setDocumentSavedListener((path, doc, tab) => {
  void noteFileSaved(path);
  // Any saved file can be data a repeater on the canvas reads; the next render asks again.
  invalidateRepeaterSources();
  // An entry's new title or status reaches the Collections panel and the Content home at once.
  if (noteSavedEntry(path, entryFields(tab))) {
    renderLeftPanel();
  }
  /* SAFETY: The listener fires for a tab's saved ROOT document, and a root document is a
     JxDocument held in the editor's mutable node form; `liveChrome` only acts on surface paths,
     `liveComponents` only on documents whose tagName names a custom element. */
  const savedDoc = doc as JxDocument;
  void liveChrome(path, savedDoc);
  liveComponents.saved(path, savedDoc);
  if (noteComponentSaved(path, doc)) {
    renderPropertiesPanel();
    renderLeftPanel();
  }
  /* A script reaches the canvas when its document is saved (`spec.md` §23.2), and saving changes
     nothing in the document, so no pane would draw again by itself. A layout is read once and
     kept, so it is read again too: its script is part of what was kept. */
  if (noteSavedScript(scriptAddress(path, documentBase(projectState?.projectRoot)), doc)) {
    invalidateLayoutCache();
    for (const pane of workspace.panes) {
      renderCanvas(pane.id);
    }
  }
});
/* A grid save writes files through its source, not through the document save path above, so it
   reports here: source control re-reads the status (the Publish workspace's count and list), and a
   repeater on the canvas reading the same data asks again. */
setGridSavedListener(() => {
  void noteFileSaved(null);
  invalidateRepeaterSources();
});
/* Walking a comparison. No deps: the stepper reads the pane-keyed diff store directly and the
   toolbar redraws itself, so there is nothing for the bootstrap to inject. */
commandRegistry.registerAll(diffCommands());
/* The one rule that opens a popover when the selection lands in one, from whichever surface made
   the selection. Started here because it is app-lifetime state, like the canvas's own watches. */
ensurePopoverRevealWatch();
registerSelectionSetCommand(commandRegistry);
registerInspectorCommands(commandRegistry);
/* Search appearance, behind one record the Page tab's button runs: a surface that IS the capability
   is one the palette cannot reach. */
registerSeoCommands(commandRegistry);
registerA11yCommands(commandRegistry);
registerPopoverCommands(commandRegistry);
/* The element menu's eight verbs, in the APP registry rather than only in the popover's own. They
   have always declared `menus: ["context/element", "palette"]`; the palette has never listed one,
   because the only registry holding them was the one `editor/context-menu.ts` builds for itself.
   Their target falls back to the selection when no menu is open (`commandTarget`), which is what
   makes "Paste Style" a keyboard-reachable verb rather than a right-click-only one. */
commandRegistry.registerAll(liveElementCommands());
/* …and the navigation seam for the popover's FALLBACK registry, which it uses only in the window
   before this line runs (`contextMenuRegistry()` returns the app's registry once one exists). A
   fallback holding a no-op where navigation belongs is a registry that lies. */
setContextMenuNavigate(navigateToComponent);
registerDataExplorerCommands(commandRegistry, { renderLeftPanel });
registerSignalsCommands(commandRegistry);
commandRegistry.registerAll(outlineCommands());
registerFormulaEditorCommands(commandRegistry);
registerGridCommands(commandRegistry);
registerSettingsCommands(commandRegistry);
registerExtensionCommands(commandRegistry);
commandRegistry.registerAll(fileTypeCommands());
registerPreferencesCommands(commandRegistry);
registerContentViewCommands(commandRegistry);
registerSearchCommands(commandRegistry);
registerFileFormatCommands(commandRegistry);
registerFileMoveCommands(commandRegistry, fileMoveDeps());
registerContentCommands(commandRegistry);
registerAddNewCommands(commandRegistry);
registerMediaCommands(commandRegistry);
/* The four translation verbs: open a sibling translation, create the missing one, show the
   Languages panel, declare a language. `i18n.switchLocale` is deliberately not among them — it sets
   a rendering context, so it lives with the other axis-3 verbs in `canvasViewCommands`. */
registerI18nCommands(commandRegistry);
registerNewProjectCommands(commandRegistry);
registerAddRepositoryCommands(commandRegistry, {
  onAdded: (root) => {
    // The catalogue gained an entry; refresh it before navigating into the project.
    void hydrateProjectList();
    void openRecentProject(root);
  },
});
registerStyleCommands(commandRegistry);
registerSourceControlCommands(commandRegistry);
registerPublishCommands(commandRegistry);
registerGridViewCommands(commandRegistry);
registerRedirectsCommands(commandRegistry);
registerAboutCommands(commandRegistry);
registerCollabCommands(commandRegistry);
/* The `Assistant:` family (`ai.md` §3.0) — Focus Composer, New Chat, Chat History, Attach
   Selection, Retry and Stop. Every one existed as a button in the chat view and as nothing else, so
   the category held zero records and none of them was in the palette, bindable, or reachable by
   name. The chat header and the error row render these ids through the registry now, which is what
   makes this line the definition site rather than a second copy. */
commandRegistry.registerAll(assistantCommands());
/*
 * The structural selection verbs — Move Up/Down/In/Out, Convert to Component, Edit Component.
 *
 * They were already defined in `panels/block-action-bar.ts` beside the mutations they perform, but
 * only ever registered into that panel's OWN registry, so the palette, the keyboard and
 * `__jxAutomation` could not see them. `commandTargetPath()` falls back to the current selection
 * when no menu is open, which is precisely the app-wide meaning of these verbs.
 */
registerSelectionCommands(commandRegistry, { convertToComponent, navigateToComponent });
/* The format family — Bold, Italic, Code, Link and the four with no chord.
   Same story as the structural verbs above, one wave later: they were the block action bar's own,
   as a hand-written keydown switch rather than records, and the switch returned early whenever
   focus was inside the canvas iframe — which is the only place a canvas caret can be. */
commandRegistry.registerAll(formatCommands());
// Focus Block Actions: a record beside the bar it focuses, so the canvas frame forwards its chord.
commandRegistry.registerAll(blockBarCommands());

initShortcuts(commandRegistry, stageContext);

/* Hand the canvas frames the chord table.
   The iframe cannot see the registry, so it used to answer "does the parent want this keystroke?"
   from three hand-written lists that disagreed with the registry in both directions — ⌘A forwarded
   and prevented with nothing to run it, ⌘B withheld for an engine that never handled it. It
   resolves against this table instead, and `publishKeymap()` reposts it whenever a rebinding lands,
   which is what makes Preferences › Keyboard reach inside the page. */
setKeymapSource(
  () => ({
    chords: chordsInScopes(commandRegistry.keymap, FRAME_KEY_SCOPES, HOST_ONLY_COMMANDS),
    mac: commandRegistry.keymap.mac,
  }),
  (listener) => commandRegistry.keymap.onChange(listener),
);

// The gated scripting surface (`?automation=1` only) is a PROJECTION of the registry above, so it
// Installs after it — still inside this module's synchronous body, which is what the screenshot
// Runner's `waitForFunction(() => window.__jxAutomation)` and every deferred project load depend on.
installAutomationHook({ registry: commandRegistry, seedAssistantMessages, seedPublishConnected });
