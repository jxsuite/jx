/// <reference lib="dom" />
/**
 * Live-context.ts — the running app's answer to `getContext()`.
 *
 * `context.ts` owns the SHAPE and refuses to import a state module, which is what lets the CI
 * checks load the command set in a bare Bun process. This file is the other half: it reads the
 * three places state actually lives — the reactive `shell` record, `workspace` / `activeTab`, and
 * `projectState` — and projects them onto that shape, once per predicate evaluation.
 *
 * **A fresh snapshot per call, deliberately.** The registry calls `getContext()` inside
 * `visible()`, `isEnabled()` and `run()`, so a surface that repaints from an effect reads
 * `shell.focusRegion`, `activeTab.value` and the tab's session THROUGH this builder while that
 * effect is collecting dependencies — the effect therefore tracks them and re-runs when they
 * change. Caching the record would be the one change that breaks that, and there is nothing to
 * cache: every field is a property read or a `typeof fn === "function"` test.
 *
 * The recorded pitfall for reactive state — build nested collections complete BEFORE inserting
 * them, because writes through a raw ref skip effects — does not bite here for the same reason: the
 * returned record is a plain, complete, throwaway object. It is never made reactive and never
 * mutated after construction.
 *
 * Four facts arrive by injection rather than by import: the canvas mode (owned by `studio.ts`), the
 * caret and modal flags (`canvas/iframe-host.ts`, `ui/layers.ts`) and the platform. Injecting them
 * keeps this module free of the import cycle studio.ts → shortcuts.ts → live-context.ts →
 * studio.ts, and lets a test state a context without standing up the app.
 */

import { onePerFile } from "../publish/one-per-file";
import { fileTypeRegistration } from "../services/file-types";
import { isFunction, isString } from "@jxsuite/schema/guards";
import { resolveI18n } from "@jxsuite/schema/locale";
import { componentRegistry } from "../files/components";
import { getNodeAtPath, projectState } from "../store";
import { shell } from "../shell";
import { activeTab, tabHoldsEditBesideDocument, workspace } from "../workspace/workspace";
import { primarySelection } from "../tabs/selection";
import { canRedo, canUndo } from "../tabs/transact";
import { hasTyping } from "../tabs/typing";
import { collabState } from "../collab/collab-state";

import { canvasViewForMode, editorKindForMode, emptyContext } from "./context";
import type { CommandContext } from "./context";
import { canOpenProject } from "../platform";
import type { StudioPlatform } from "../types";

/**
 * Elements that own the keyboard while focused.
 *
 * `option` is a `jx-select` that is open: its list is drawn in the page, and the browser focuses
 * the option rather than the select. Without it, the arrows meant for the list moved the canvas
 * selection.
 */
const TEXT_ENTRY = "input, textarea, select, option, [contenteditable=true]";

/**
 * Whether a parent-realm text control has focus.
 *
 * The old listener asked this of `e.target`; asking it of `document.activeElement` is the same
 * answer — a keydown's target IS the focused element — but it makes the fact part of the CONTEXT
 * instead of part of the event, so a `when` predicate can read it too.
 *
 * The selector also named `sp-textfield`, `sp-search`, `sp-number-field` and `sp-picker`, and it
 * had to: a Spectrum control's real `<input>` lives in a SHADOW ROOT, so both the event's target
 * and `document.activeElement` retarget onto the custom element, and the native entries never saw
 * it. The kit declares no shadow root anywhere (`ui.md` §3.2), so `jx-textfield`, `jx-select` and
 * `jx-number-field` each put their native control in the caller's own tree and `activeElement` IS
 * that control. Nothing was substituted for the four, because the answer comes one node deeper and
 * `input, textarea, select` was always the entry that would give it.
 */
export function isTextEntryFocused(doc: Document = document): boolean {
  const el = doc.activeElement;
  return el instanceof HTMLElement && el.matches(TEXT_ENTRY);
}

/** The facts this module cannot reach without an import cycle or a DOM/platform singleton. */
export interface LiveContextSources {
  /** `studio.ts`'s `getCanvasMode()`: the focused pane's mode. */
  canvasMode: () => string;
  /** `canvas/iframe-host.ts`'s bridge-derived caret flag (§10). */
  isCaretActive: () => boolean;
  /** `ui/layers.ts`'s `isModalOpen()`. */
  isModalOpen: () => boolean;
  /** The registered platform, or null before one is registered. */
  platform: () => StudioPlatform | null;
  /** Whether the assistant has usable credentials (`services/ai-models`). */
  aiConfigured: () => boolean;
  /**
   * Whether an assistant turn is in flight, tools and questions included. `panels/ai-panel.ts`
   * keeps its `DocumentAssistant` module-private, so the caller passes its probe
   * (`isAssistantStreaming`).
   */
  aiStreaming?: () => boolean;
  /** Whether a turn is suspended on an `ask_user` question (`panels/ai-panel.ts`). */
  aiWaiting?: () => boolean;
}

/** `capability.*` is presence-of-method on the PAL — the check every call site does by hand today. */
function capabilities(platform: StudioPlatform | null): CommandContext["capability"] {
  const has = (key: keyof StudioPlatform) => isFunction(platform?.[key]);
  return {
    addRepository: has("listRepos") && has("importProject"),
    dataRows: has("dataRows"),
    fileTypes: fileTypeRegistration(platform) !== null,
    // The real member now, not the `codeService` stand-in it was minted against: the usage query is
    // Its own route over the rename refactor's walker, and cloud computes it server-side.
    findReferences: has("findReferences"),
    gitClone: has("gitClone"),
    importSite: has("importSite"),
    openProject: canOpenProject(platform),
    openProjectInNewWindow: has("openProjectInNewWindow"),
    readFileBytes: has("readFileBytes"),
    publish: has("cfApi"),
    // Multi-window is a desktop-only family; `newWindow` is the one every member implies.
    windowControls: has("newWindow"),
  };
}

/**
 * Build the live `getContext` thunk.
 *
 * @returns A function the registry calls per predicate evaluation.
 */
export function createLiveContext(sources: LiveContextSources): () => CommandContext {
  return () => {
    const ctx = emptyContext();
    const tab = activeTab.value ?? null;
    const project = projectState;
    const mode = sources.canvasMode();

    ctx.project.open = project !== null;
    ctx.project.isSite = project?.isSiteProject === true;
    // A project is a repository once git has answered for it. Before the first refresh the honest
    // Answer is "not yet", and Source Control's own commands are the ones that refresh it.
    ctx.project.isRepo = shell.git.status?.isRepo === true;
    /*
     * Two locales, not two entries in the array: the shared resolver canonicalizes and drops what
     * it cannot parse, so `["en", "en", "not_a_tag"]` is one locale and gates nothing on. Reading
     * `.length` off the raw config would open every i18n surface on a project that has none.
     *
     * `@jxsuite/schema/locale` and not `site-context.ts`: everything reachable from
     * `app-commands.ts` has to load in a bare Bun process with no DOM, and that module reaches the
     * platform. This one is `Intl` and string math.
     */
    ctx.project.isMultilingual =
      (resolveI18n(project?.projectConfig ?? {}).i18n?.locales.length ?? 0) > 1;
    ctx.git.ahead = shell.git.status?.ahead ?? 0;
    // A host that reports no array has no remote to name: `remoteStep` reads it the same way.
    const remotes: unknown = shell.git.status?.remotes;
    ctx.git.hasRemote = Array.isArray(remotes) && remotes.length > 0;
    ctx.git.behind = shell.git.status?.behind ?? 0;
    ctx.git.dirtyCount = onePerFile(shell.git.status?.files ?? []).length;
    ctx.workspace.id = shell.workspace;

    ctx.document.open = tab !== null;
    // Typing still in a source buffer is unsaved work too, though the document has not seen it.
    // So is an image edit, which is held beside the document rather than in it (§9.5).
    ctx.document.dirty = tab
      ? tab.doc.dirty === true || hasTyping(tab.id) || tabHoldsEditBesideDocument(tab)
      : false;
    ctx.document.mode = tab?.doc.mode ?? "";
    ctx.document.canUndo = tab ? canUndo(tab) : false;
    ctx.document.canRedo = tab ? canRedo(tab) : false;

    ctx.editor.kind = tab ? editorKindForMode(mode) : "none";
    ctx.canvas.view = canvasViewForMode(mode);
    /* The grid, counted from the grid. This read spent two phases saying that until panes landed
       the grid was one pane showing the focused tab — through the shell redesign's chrome phase,
       which built the pane model, and through its panes phase, which gave every pane a live stage.
       It counted `workspace.tabOrder`, the FOCUSED pane's strip, so it could never answer 2 and
       answered 0 whenever no tab was open, while a pane with no tab is still a pane. `derived` was
       declared and never assigned at all. `services/automation.ts` publishes this whole record as
       `probe.state()`, so the screenshot pipeline and the assistant were both reading it.

       `derived` is ASSIGNED now, and it means "the grid contains a derived pane" — the fact the two
       predicates that need it actually ask. A third phase of a declared-never-assigned context key
       is not caution; it is the `layoutSelection`-with-no-writer shape this codebase keeps
       catching. */
    ctx.pane.count = workspace.panes.length;
    ctx.pane.derived = workspace.panes.some((pane) => pane.derived !== null);

    const paths = tab?.session.selection ?? [];
    const selection = primarySelection(paths);
    if (selection) {
      const node = getNodeAtPath(tab!.doc.document, selection);
      const tagName = node?.tagName;
      ctx.selection.count = paths.length;
      ctx.selection.paths = paths.map((path) => [...path]);
      // Every remaining fact describes the PRIMARY — the one node a single-target verb addresses —
      // Except `isRoot`, which is the batch's own gate: a batch containing the document element
      // Cannot be deleted or duplicated any more than that element could be on its own.
      ctx.selection.kind = isString(tagName) ? tagName : "";
      // A path of fewer than two segments addresses the document element itself — the same test
      // `shortcuts.ts` spelled as `selection.length >= 2` at four separate call sites.
      ctx.selection.isRoot = paths.some((path) => path.length < 2);
      ctx.selection.isComponentInstance = componentRegistry.some((c) => c.tagName === tagName);
      ctx.selection.isRepeater = node?.$prototype === "Array";
    }
    // Layout chrome is NOT a document selection: the node is not in the open page at all.
    ctx.selection.isLayoutNode = shell.layoutSelection !== null;

    // A parent-realm text field owns the keyboard exactly as a canvas caret does. Folding both into
    // One key is what lets `keyScopeStack` stay a pure function of the context.
    ctx.caret.active = sources.isCaretActive() || isTextEntryFocused();
    /* …and folding them is wrong for a RECORD, which is why `inCanvas` is the bridge fact alone.
       `format.bold` and `format.link` are `keyScope: "caret"`, so they are live wherever the caret
       stack is — including the link popover's own URL field, where ⌘K would re-mount the popover
       being typed into. The stack asks "is something being typed into"; a record asks "is the
       thing being typed into the page". */
    ctx.caret.inCanvas = sources.isCaretActive();
    ctx.focus.region = shell.focusRegion;
    ctx.modal.open = sources.isModalOpen();

    if (tab) {
      const collab = collabState(tab);
      ctx.collab.attached = collab.active;
      ctx.collab.readOnly = collab.readOnly;
      ctx.collab.sourceCanonical = collab.sourceCanonical;
    }

    ctx.ai.configured = sources.aiConfigured();
    ctx.ai.streaming = sources.aiStreaming?.() ?? false;
    ctx.ai.waiting = sources.aiWaiting?.() ?? false;
    ctx.capability = capabilities(sources.platform());
    return ctx;
  };
}
