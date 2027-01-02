/// <reference lib="dom" />
import { effectScope, reactive, toRaw } from "../reactivity";
import { formatByName, formatForPath } from "../format/format-host";
import type { FormatFrontmatter } from "../format/format-host";
import { normalizeDocument } from "./bare-repeaters";
import type { BareRepeaters } from "./bare-repeaters";
import type { JxPath } from "../state";
import type { FormulaEditDef, FunctionEditDef, InlineEditDef, JsonValue } from "../types";
import { editorKindForMode } from "../commands/context";
import { DEFAULT_ROW_LIMIT } from "../canvas/iframe-protocol";
import type { BindingDisplay, BindingStatus, EntryStatus } from "../canvas/iframe-protocol";
import type { EditorKind } from "../commands/context";
import type { JsonObject, JxMutableNode } from "@jxsuite/schema/types";
import type { JxDocOp, JxFmOp } from "./patch-ops";
import type { JsonLayout } from "@jxsuite/schema/json-layout";
import { NEW_PROJECT_FILE_NAME, isProjectConfigPath } from "@jxsuite/schema/project-file";
import type { ProjectFileName } from "@jxsuite/schema/project-file";
import type { BufferState } from "@jxsuite/protocol/project-state";
import type { ScriptSide } from "@jxsuite/schema/document-scripts";

/** Which file the open project is declared by: `project.jxn` or `project.json`. */
let projectFileName: ProjectFileName = NEW_PROJECT_FILE_NAME;

/**
 * The project's configuration file, project-relative.
 *
 * Named here rather than at the places that used to spell it, because it is a DOCUMENT PATH —
 * `inferModes` answers `["stylebook", "tokens", "source"]` for it (the Styles workspace's Elements,
 * Variables and Code views; editor kind `config`), and `tabs/project-config.ts` binds the tab at
 * this path as the configuration document. Which of the two names it is, is the open project's:
 * `files/project-file-name.ts` learns it as the project opens.
 */
/**
 * Whether a tab's editing context is a file in the project, as opposed to a virtual document such
 * as a collection grid (`grid://…`), a diff or a workspace home. Only a file has bytes to download
 * or to replace.
 */
export function isFileTab(tab: { documentPath: string | null }): boolean {
  return tab.documentPath !== null && tab.documentPath !== "" && !tab.documentPath.includes("://");
}

export function projectConfigPath(): ProjectFileName {
  return projectFileName;
}

/**
 * Say which file the open project is declared by.
 *
 * @param name - The file's name.
 */
export function setProjectConfigPath(name: ProjectFileName): void {
  projectFileName = name;
}

export { isProjectConfigPath } from "@jxsuite/schema/project-file";

export interface TabUi {
  /** The Inspector leaf showing (`shell.ts`'s `INSPECTOR_TAB_IDS`); Page on a fresh tab (§6). */
  rightTab: string;
  /**
   * The Element leaf last shown — Content, Style or Logic — so the selection-driven switch from
   * Page returns to the view the author was using rather than always to Content (§6).
   */
  elementTab: string;
  canvasMode: string;
  /** Show elements inherited from the page's layout (pages with an effective layout only). */
  showLayout: boolean;
  /** Chosen literal values for dynamic route params (e.g. { sku: "mini-trencher" }). */
  previewParams: Record<string, string>;
  zoom: number;
  /**
   * Edit-mode content zoom — browser-page-zoom semantics (content reflows at the zoomed effective
   * width while the canvas footprint stays fixed), unlike `zoom` which pan/zooms the whole canvas.
   */
  editZoom: number;
  activeMedia: string | null;
  activeSelector: string | null;
  /**
   * The popover the canvas is drawing OPEN, by document path, or null for none.
   *
   * Per tab rather than per pane, beside `activeMedia` and `previewColorScheme`, because it is a
   * fact about a DOCUMENT's elements: two panes showing the same tab show the same open panel,
   * which is correct — it is the same element.
   *
   * Exactly one, never a set. Several de-popovered panels in flow at once would shove the page
   * around and make the canvas unreadable; native `popover="auto"` already enforces a single stack,
   * so a set would model something the platform does not have; and "exactly one" makes the
   * open-on-selection rule total, with no ordering decision to make.
   *
   * A VIEW state — it writes nothing to the document, so it takes no undo entry, does not dirty the
   * tab and is not replicated over collaboration. It is also deliberately not restored with a
   * session (§14.8): reopening a project with a modal spread across the page is a worse first frame
   * than reopening it closed.
   */
  openPopover: JxPath | null;
  /**
   * The `<dialog>` the canvas draws open in place, per tab and exactly one; view state like
   * `openPopover`.
   */
  openDialog: JxPath | null;
  editingFunction: FunctionEditDef | null;
  /** Logic-tab formula target ($expression editing); editingFunction wins if both are set. */
  editingFormula: FormulaEditDef | null;
  featureToggles: Record<string, boolean>;
  /**
   * Canvas color-scheme preview: follow the OS ("auto") or force a scheme. Drives the
   * data-color-scheme attribute on the canvas iframe root (spec.md §9.5) and, in the style sidebar,
   * which scheme layer edits target.
   */
  previewColorScheme: "auto" | "light" | "dark";
  /**
   * Whether the canvas draws each text chip as the binding's live value or as its name
   * (`canvas.setBindingDisplay`, studio.md §6.9). View state: it writes nothing to the document and
   * is not kept between sessions.
   */
  bindingDisplay: BindingDisplay;
  /**
   * Each repeater's active row on the canvas, by the repeater's document path as `JSON.stringify`
   * writes it (`canvas.setActiveRow`, studio.md §4.5). A repeater draws every row, and the active
   * one is the row whose nodes a selection, a caret and a patch address. View state: it writes
   * nothing to the document and is not kept between sessions. A path that moves under an edit (a
   * block inserted above its repeater) no longer names it, and the repeater is back on its first
   * row.
   */
  activeRows: Record<string, number>;
  /** How many rows of a repeater the canvas draws at most (`canvas.setRepeaterRows`, §4.5). */
  repeaterRows: number;
  /**
   * State values set for the canvas, by state key (`canvas.setStateValue`, studio.md §4.5): the
   * value the canvas draws the entry with in place of the document's own. How a component's other
   * states are looked at without a handler running, and what a component's test values are: a
   * component's props are its plain entries, and Open in Browser carries the values set for them to
   * the harness (§10.1). View state: it writes nothing to the document, takes no undo entry and is
   * not kept between sessions. A key the document no longer declares as a plain value stays here
   * naming nothing, and is not applied.
   */
  stateValues: Record<string, JsonValue>;
  /**
   * The case of a `$switch` the canvas draws in place of the one its discriminant selects, by the
   * switch's document path as `JSON.stringify` writes it (`canvas.setSwitchCase`, studio.md §4.5).
   * View state, exactly like {@link stateValues}: nothing is written to the document.
   */
  switchCases: Record<string, string>;
  /**
   * The variant of its surface specimen the canvas draws this tab with
   * (`canvas.setSpecimenVariant`, studio.md §4.6), or null for the specimen's default scope. Only a
   * tab holding one of Studio's own surfaces has a specimen. View state, like {@link stateValues}:
   * nothing is written to the document, no undo entry is taken, and it is not kept between
   * sessions.
   */
  specimenVariant: string | null;
  /**
   * The tag whose popover is open (`canvas.setTagPopover`, studio.md §6.9), or null for none: the
   * node, the property that holds the tag and its place in that property's string. At most one per
   * tab. View state: opening and closing a popover writes nothing.
   */
  tagPopover: { path: JxPath; slot: (string | number)[]; index: number } | null;
  /**
   * The locale this pane renders AS — the artboard's `lang` and `dir` (site-architecture.md §13.4),
   * never which file is open.
   *
   * Jx has no message catalogue: a translation is a different file in a different directory, so
   * "show this page in French" is a navigation and belongs to the locale preset. This axis is the
   * other half — the rendering context a document is _drawn_ under, which is how an author sees
   * their layout mirror under an RTL locale without leaving the document they are editing.
   *
   * `null` is "the document's own language", resolved from its path at render time rather than
   * baked in here: a file moved into `pages/fr/` must change what the pane draws, and a stored tag
   * would go on claiming the language the file used to be in.
   */
  previewLocale: string | null;
  styleSections: Record<string, boolean>;
  /**
   * Which Data rows have their editor and value open, by state-entry name.
   *
   * PER TAB, and a set rather than a single name: comparing two entries means seeing both at once,
   * and coming back to a tab means finding it as you left it. It was one module-global string
   * (`expandedSignal`) plus one module-global Set (`expandedDataKeys`) — two answers to one
   * question, both shared across every open document.
   */
  dataRows: Record<string, boolean>;
  /**
   * Which Data panel categories are open or closed, by `CATEGORY_LABELS` key. A missing key is
   * open.
   *
   * PER TAB, for the reason `dataRows` is: the categories group the open document's own entries,
   * and the record has to outlive the object a Navigator paint builds (`studio-ui-guidelines.md`
   * §5.3).
   */
  dataCategories: Record<string, boolean>;
  /**
   * Which Outline rows are OPEN, by `pathKey`. A row is open only when its key is here, so an empty
   * record is a tree closed to its top level; the document root's key (`""`) is seeded open.
   *
   * PER TAB, for the reason `dataRows` is: the keys are paths, and a module-global record would
   * have opened one document's branches in the next. The rule that follows the selection lives in
   * `panels/outline-expansion.ts`.
   */
  outlineOpen: Record<string, boolean>;
  /**
   * The selection the Outline last opened its branches for (the JSON of the selection set), or the
   * empty string before there has been one. A repaint that leaves the selection where it was is not
   * the event that opens anything, which is what lets a branch the reader closed stay closed.
   */
  outlineSeen: string;
  /**
   * How far each truncation marker in a Data row's value tree has been opened, keyed by tree path.
   *
   * PER TAB, for the reason `dataRows` is: the paths are entry names, and a module-global record
   * would have applied "show 50 more of `listings`" to a different document's `listings`.
   */
  dataLimits: Record<string, number>;
  inspectorSections: Record<string, boolean>;
  styleShorthands: Record<string, boolean>;
  styleFilter: string;
  pendingInlineEdit: InlineEditDef | null;
}

/**
 * A live (iframe-evaluated) expression preview retained per editing target (M6). Stored on
 * `session.canvas` beside `scope` — plain wire data (path-key → display-string pairs), rebuilt into
 * an ExpressionPreview by services/live-preview.ts on read.
 */
export interface StoredLivePreview {
  /** Serialized expression + context the values were computed for (staleness check). */
  key: string;
  values: [string, string][];
  error: string | null;
}

/**
 * One history entry (studio-ui-guidelines.md §9.2). `document` is set only on a checkpoint: the
 * tab's first entry, every 20th, one whose transaction recorded no ops, and a batch's.
 */
export interface HistorySnapshot {
  /** Full document at this state (checkpoint), or null when the ops describe the transition. */
  document: JxMutableNode | null;
  /** Selection after this state's transaction — the whole set, so a batch undoes back to it. */
  selection: (string | number)[][];
  /** Selection before this state's transaction (restored on surgical undo). */
  selectionBefore?: (string | number)[][];
  /** Replayable ops transforming the previous state into this one. */
  forwardOps?: JxDocOp[] | null;
  /** Replayable ops transforming this state back into the previous one. */
  inverseOps?: JxDocOp[] | null;
  /** Frontmatter key changes in this transaction (before/after values, replayed both ways). */
  fmOps?: JxFmOp[] | null;
  /**
   * Identifies a run of edits that undo as ONE step (successive text commits to the same block).
   *
   * Typing commits on every pause, so without coalescing a minute of writing would push dozens of
   * entries and evict every structural edit before it from the 100-entry ring — and ⌘Z would walk
   * back through the prose one pause at a time instead of undoing the edit.
   */
  coalesceKey?: string | null;
  /**
   * Who made this step, when it is not the person at the keyboard: the id of the actor whose batch
   * lane closed it (specs/ai.md §3.3). Absent on a person's own edits.
   */
  actor?: string;
  /** The turn whose batch this step is, beside {@link HistorySnapshot.actor}. */
  turnId?: string;
}

/**
 * Where a tab was drilled in FROM — a relationship, not a navigation stack.
 *
 * Drilling into a component opens a real tab of its own (see `workspace/workspace.ts`), so the old
 * "swap the document under the same tab id" breadcrumb is gone. What survives is this: the tab
 * remembers which document sent the author here, and the tab strip prints it. Nothing restores from
 * it, nothing pops it — closing the parent leaves the child perfectly usable.
 */
export interface TabOrigin {
  /** Id of the tab the author drilled in from. */
  tabId: string;
  /** That tab's document path at the moment of the drill-in — what the strip prints. */
  documentPath: string | null;
}

export interface Tab {
  id: string;
  documentPath: string | null;
  fileHandle: FileSystemFileHandle | null;
  capabilities: { modes: string[] };
  /** Pinned tabs hold the head of their pane's strip, and a preview open never takes their slot. */
  pinned: boolean;
  /**
   * A PREVIEW tab is disposable: the next preview open in the same pane replaces it, and it renders
   * italic to say so. It stops being one the moment the author commits to it — an edit, a pin, a
   * double-click. The palette's `@`/`#` modes make browsing cheap, and browsing must not litter.
   */
  preview: boolean;
  scope: {
    stop: () => void;
    run: <T>(fn: () => T) => T | undefined;
    /** False once {@link disposeTab} stopped it: how a record that outlives the tab can tell. */
    readonly active?: boolean;
  };
  doc: {
    document: JxMutableNode;
    content: { frontmatter: FormatFrontmatter };
    mode: string;
    sourceFormat: string | null;
    handlersSource: string | null;
    /**
     * Whether the buffer holds edits its file does not: `buffer.bufferRev !== buffer.savedRev`, the
     * first half of `bufferStatus` (`project-state.md` §6.1). An ACCESSOR over {@link buffer}, so
     * every writer keeps its one-word spelling: setting it `true` is an edit and moves `bufferRev`,
     * and setting it `false` says the buffer now matches its base and moves `savedRev` to it.
     */
    dirty: boolean;
    /**
     * The unsaved buffer against the bytes it was read from (`project-state.md` §6.1): `baseHash`,
     * `diskHash`, `bufferRev` and `savedRev`. Its status is derived (`project-state/buffer.ts`'s
     * `tabBufferStatus`), never stored, and a co-edited tab reads its room's instead.
     */
    buffer: BufferState;
    /**
     * The layout the document's JSON file was written in (`@jxsuite/schema/json-layout`), or null
     * for a document with no JSON source — a format-class file, a new document, a stub.
     *
     * On the document record because it is a fact about the FILE the document came from, and it
     * lives exactly as long as that fact does: every edit leaves it alone (the pointers it is keyed
     * by survive a changed value, a new sibling, a removed one), a reload from disk or a
     * source-view commit replaces it with the layout of the text just read, and opening a different
     * file makes a new tab. The history ring never snapshots it — undo restores a document, not a
     * file.
     */
    layout: JsonLayout | null;
    /**
     * The text a format-class file (Markdown) was read as, or null for a JSON document, a new
     * document or a stub. The format's serializer is handed it on save
     * (`files/serialize-document.ts`) so every frontmatter key the author did not edit keeps its
     * own spelling and the body keeps its markers (`@jxsuite/parser` `source-style.ts`). The
     * lifetime is `layout`'s: an edit leaves it alone, and a read from disk, a source-view commit,
     * a peer's text or a save replaces it with the text just read or written.
     */
    source: string | null;
    /**
     * The repeaters the file wrote as a node's whole `children`, which loading rewrote into the
     * member form the editor works in (`tabs/bare-repeaters.ts`); null when it wrote none. A fact
     * about the file with the lifetime `layout` has: a reload or a source-view commit replaces it,
     * an edit or an undo leaves it alone, and a save writes those repeaters back as they were.
     */
    bareRepeaters: BareRepeaters | null;
    /**
     * Why the file's text did not read, or null when it did. While it is set, `document` is empty
     * and `source` holds the text exactly as the file has it, which is what the Code view shows so
     * the author can fix it (§16.4; site-architecture.md §2.3 for the project file). Text that
     * parses, typed or read from disk, clears it and the Problem filed under
     * {@link unreadProblemKey}.
     */
    unread: string | null;
  };
  session: {
    /**
     * The selected document paths, in the order the user built them (§6.7).
     *
     * `[]` is "nothing selected" — there is no `null` state, because "no selection" and "a
     * selection of nothing" were never two different things. `selection[0]` is the anchor a
     * shift-range extends from; the LAST entry is the primary, which every single-target surface
     * reads through `tabs/selection.ts`'s `primarySelection`. **Always assign a fresh array**:
     * several render effects track this with a bare property read and would miss an in-place push.
     */
    selection: (string | number)[][];
    hover: (string | number)[] | null;
    clipboard: JxMutableNode | null;
    /** The document this tab was drilled in from, if any. Rendered by the tab strip. */
    openedFrom: TabOrigin | null;
    ui: TabUi;
    canvas: {
      status: string;
      /**
       * A Refresh is out and the snapshot below has not come back yet.
       *
       * The button used to guess: fire the re-render, then `setTimeout(…, 200)` and repaint,
       * because nothing told the panel when the values had actually changed. A fetch slower than
       * 200ms repainted the OLD values and looked like a Refresh that did nothing. The iframe posts
       * `dataScope` when the render resolves, so the honest answer is to say "refreshing" until it
       * arrives and let the arrival be the repaint.
       */
      refreshing: boolean;
      /**
       * Where each remote state entry and each binding stands on the canvas, as the frame last
       * reported it (`bindingStatus`, studio.md §4.5), or null before a frame has. The Data panel
       * reads an entry's row off `entries`: still loading, failed and why, or not run here.
       */
      bindings: {
        entries: Readonly<Record<string, EntryStatus>>;
        bindings: readonly BindingStatus[];
      } | null;
      // A serializable snapshot of the iframe's resolved `$defs` (data-source values), posted over
      // The bridge as a `dataScope` message and read by the data-explorer panel. Plain data now —
      // The old live `EffectScope` (with `.stop()`) moved into the iframe realm with buildScope.
      scope: JsonObject | null;
      // Latest live (iframe-evaluated) expression previews keyed by editing-target id, stored
      // Beside `scope` the same way (services/live-preview.ts owns reads/writes).
      livePreviews: Record<string, StoredLivePreview> | null;
      error: string | null;
      pendingInlineEdit: InlineEditDef | null;
    };
  };
  history: {
    snapshots: HistorySnapshot[];
    index: number;
  };
}

/**
 * @param {string} canvasMode - Initial canvas mode (the tab's first allowed mode)
 * @returns {TabUi}
 */
function createDefaultUi(canvasMode: string): TabUi {
  return {
    activeMedia: null,
    activeSelector: null,
    openPopover: null,
    openDialog: null,
    canvasMode,
    editZoom: 1,
    editingFormula: null,
    editingFunction: null,
    featureToggles: {},
    inspectorSections: {},
    pendingInlineEdit: null,
    activeRows: {},
    bindingDisplay: "values" as const,
    repeaterRows: DEFAULT_ROW_LIMIT,
    stateValues: {},
    switchCases: {},
    specimenVariant: null,
    tagPopover: null,
    previewColorScheme: "auto" as const,
    previewLocale: null,
    previewParams: {},
    rightTab: "page",
    elementTab: "properties",
    showLayout: true,
    styleFilter: "",
    styleSections: {},
    dataRows: {},
    dataCategories: {},
    outlineOpen: { "": true },
    outlineSeen: "",
    dataLimits: {},
    styleShorthands: {},
    zoom: 1,
  };
}

/*
 * `git-diff` is here because a comparison is a MODE of a document: the stage draws a document in
 * it, `editorKindOf` names it, and a tab moved into it by the Source Control panel is a tab in a
 * mode it declares. Declaring it does NOT make it a choice. Diff is implicit (§3): nothing offers it
 * by name, neither the Editor axis (`panels/pane-context.ts` leaves it out) nor `canvas.setMode`
 * (`SELECTABLE_CANVAS_MODES`), because a comparison is entered by choosing what to compare.
 */
const ALL_MODES = ["edit", "design", "source", "stylebook", "git-diff"];

/**
 * A mode Studio no longer has. `preview` was a toggle over Edit and Design, removed when the
 * editing canvas came to draw resolved data (studio.md §4.2, §4.5); a format class that still
 * declares it keeps loading, with the mode left out rather than the format refused.
 */
const RETIRED_MODES: ReadonlySet<string> = new Set(["preview"]);

/**
 * Create a new tab with reactive doc/session/history trees, owned by an effectScope.
 *
 * @param {{
 *   id: string;
 *   documentPath?: string | null;
 *   fileHandle?: FileSystemFileHandle | null;
 *   document: JxMutableNode;
 *   frontmatter?: FormatFrontmatter;
 *   sourceFormat?: string | null;
 *   capabilities?: { modes?: string[] };
 *   openedFrom?: TabOrigin | null;
 *   preview?: boolean;
 *   layout?: JsonLayout | null;
 *   source?: string | null;
 * }} opts
 * @returns {Tab}
 */
/**
 * What a document's own module is called where an editing target is named: the Logic tab's header
 * and the jump bar's address (`spec.md` §23.2).
 */
export function scriptTargetName(side: ScriptSide): string {
  return side === "server" ? "server script" : "script";
}

/**
 * The deduplication key of the Problem saying a file does not read, which the source-view commit
 * that makes it read withdraws.
 *
 * @param path - The file's project-relative path.
 */
export function unreadProblemKey(path: string): string {
  return `unread:${path}`;
}

export function createTab({
  id,
  documentPath = null,
  fileHandle = null,
  document,
  frontmatter,
  sourceFormat = null,
  capabilities,
  openedFrom = null,
  preview: previewTab = false,
  layout = null,
  source = null,
  unread = null,
  canvasMode,
}: {
  id: string;
  documentPath?: string | null;
  fileHandle?: FileSystemFileHandle | null;
  document: JxMutableNode;
  frontmatter?: FormatFrontmatter;
  sourceFormat?: string | null;
  capabilities?: { modes?: string[] };
  openedFrom?: TabOrigin | null;
  preview?: boolean;
  layout?: JsonLayout | null;
  /** The text a format-class file was read as (`doc.source`). */
  source?: string | null;
  /** Why the file did not parse. Such a tab is its text, in Code view and no other mode. */
  unread?: string | null;
  /**
   * The mode to open in instead of the first declared one: a comparison opens straight into
   * `git-diff`, so the tab is never active in an edit mode that belongs to another workspace.
   */
  canvasMode?: string | undefined;
}) {
  const scope = effectScope();

  // Normalize legacy whole-children repeaters to the canonical array-member form before the doc
  // (and its first history checkpoint) are stored.
  const bareRepeaters = normalizeDocument(document);

  const resolvedModes =
    unread !== null && !isProjectConfigPath(documentPath)
      ? ["source"]
      : (capabilities?.modes?.filter((mode) => !RETIRED_MODES.has(mode)) ??
        inferModes(documentPath, sourceFormat));
  // A tab opens in its first allowed mode — never one the toolbar would disable.
  // Formats author mode order so the default comes first (edit, stylebook, etc.).
  const initialCanvasMode =
    canvasMode !== undefined && !RETIRED_MODES.has(canvasMode) && unread === null
      ? canvasMode
      : (resolvedModes[0] ?? "edit");

  const doc: Tab["doc"] = {
    bareRepeaters,
    buffer: { baseHash: null, bufferRev: 0, diskHash: null, savedRev: 0 },
    content: { frontmatter: frontmatter || {} },
    /* Read from the RAW buffer, so a reader of `dirty` tracks `dirty` alone and re-runs when it
       flips, as it did when this was a field: the proxy's set trap triggers `dirty` only when its
       value changes, and a revision bump on every keystroke must not re-run every reader of it.
       Written through the proxy, so a reader of the buffer itself sees the revisions move. */
    get dirty(): boolean {
      const { buffer } = toRaw(this);
      return buffer.bufferRev !== buffer.savedRev;
    },
    set dirty(value: boolean) {
      if (value) {
        this.buffer.bufferRev += 1;
      } else {
        this.buffer.savedRev = this.buffer.bufferRev;
      }
    },
    document,
    handlersSource: null,
    layout,
    mode: inferDocumentMode(documentPath, sourceFormat),
    source,
    sourceFormat,
    unread,
  };
  const history: Tab["history"] = {
    index: 0,
    snapshots: [{ document: structuredClone(document), selection: [] }],
  };
  const session: Tab["session"] = {
    canvas: {
      bindings: null,
      refreshing: false,
      error: null,
      livePreviews: null,
      pendingInlineEdit: null,
      scope: null,
      status: "idle",
    },
    clipboard: null,
    hover: null,
    openedFrom,
    selection: [],
    ui: createDefaultUi(initialCanvasMode),
  };

  /* SAFETY: `reactive()` returns a deep proxy carrying its target's own members, and none of these
     Three trees holds a ref for `UnwrapNestedRefs` to unwrap, so each proxy IS the shape it is cast
     To. The type argument is pinned to `object` because `UnwrapNestedRefs<JxMutableNode>` recurses
     Deeply enough for tsc to give up (TS2589); the proxies are deep either way. */
  const tab = scope.run(() => ({
    capabilities: { modes: resolvedModes },
    doc: reactive<object>(doc) as Tab["doc"],
    documentPath,
    fileHandle,
    history: reactive<object>(history) as Tab["history"],
    id,
    pinned: false,
    preview: previewTab,
    scope,
    session: reactive<object>(session) as Tab["session"],
  }));

  /* SAFETY: `scope` was created at the top of this function and nothing has stopped it, and an
     Active scope's `run` always returns its callback's value; `undefined` is only what an inactive
     Scope answers. */
  return tab as Tab;
}

/**
 * Allowed modes for a document: a format's own list, or the native `.json` one. A retired mode a
 * format still declares is left out ({@link RETIRED_MODES}).
 *
 * @param {string | null | undefined} documentPath
 * @param {string | null} sourceFormat
 * @returns {string[]}
 */
export function inferModes(documentPath: string | null | undefined, sourceFormat: string | null) {
  if (isProjectConfigPath(documentPath)) {
    /* Elements, Variables and Code: the Styles workspace's three views. Spelled here rather than
       imported from `style/project-styles` (`STYLES_TAB_MODES`), whose imports reach `store`,
       which imports this module; `tests/project-config.test.ts` holds the two lists equal. */
    return ["stylebook", "tokens", "source"];
  }
  const format = formatByName(sourceFormat) ?? formatForPath(documentPath);
  if (format) {
    return (format.studio?.modes ?? ["edit", "design", "source"]).filter(
      (mode) => !RETIRED_MODES.has(mode),
    );
  }
  return ALL_MODES;
}

/**
 * Document mode for a new tab: format-class documents default to their $studio.documentMode
 * (content unless promoted to component); JSON is component.
 *
 * @param {string | null | undefined} documentPath
 * @param {string | null} sourceFormat
 * @returns {string}
 */
function inferDocumentMode(documentPath: string | null | undefined, sourceFormat: string | null) {
  const format = formatByName(sourceFormat) ?? formatForPath(documentPath);
  if (format) {
    return format.studio?.documentMode?.default ?? "content";
  }
  return "component";
}

// ─── Editor kinds ─────────────────────────────────────────────────────────────
// The pane context bar's Editor axis (docs/studio/interface/tabs.md). `canvasMode` conflates two
// Orthogonal questions — WHICH EDITOR is open, and (for the Canvas editor only) WHICH VIEW of it.
// The pane context bar labels them separately, so the first is answered here on its own.
//
// The mode → kind map itself is `commands/context.ts`'s `editorKindForMode`. It was duplicated
// Here, and the copy that drifted is what let a settings document resolve into the canvas key
// Scope; the pane model and the command context now read the same table.

/**
 * The editor kind a tab is currently showing.
 *
 * @param {Tab} tab
 * @returns {EditorKind}
 */
export function editorKindOf(tab: Tab): EditorKind {
  return editorKindForMode(tab.session.ui.canvasMode);
}

/**
 * Every editor kind this document supports, in the format's own mode order and deduplicated — the
 * dropdown's entries, so it can never contain a permanently dead one
 * (docs/studio/interface/tabs.md, "The pane context bar").
 *
 * @param {Tab} tab
 * @returns {EditorKind[]}
 */
export function editorKindsOf(tab: Tab): EditorKind[] {
  const kinds: EditorKind[] = [];
  for (const mode of tab.capabilities.modes) {
    const kind = editorKindForMode(mode);
    if (!kinds.includes(kind)) {
      kinds.push(kind);
    }
  }
  return kinds;
}

/**
 * The first mode this tab supports that renders `kind`, or `undefined` when it supports none.
 *
 * The inverse of {@link editorKindOf}: choosing an editor kind has to land on a real `canvasMode`,
 * because that string is what the canvas render message carries.
 *
 * @param {Tab} tab
 * @param {EditorKind} kind
 * @returns {string | undefined}
 */
export function modeForEditorKind(tab: Tab, kind: EditorKind): string | undefined {
  return tab.capabilities.modes.find((mode) => editorKindForMode(mode) === kind);
}

// ─── There is no sub-document stack ───────────────────────────────────────────
// A tab held one, and it was scaffolding for a navigation model the tab model replaced. `studio.md`
// §14.3 justified it for exactly two cases and both moved: a function body opens in the Bottom
// Dock's Logic tab (§16.3), and a `$map` template is a subtree of its parent document, selected in
// Place on the canvas rather than loaded as a document of its own. Everything with a file of its
// Own — a component, a layout — opens a REAL TAB with an `openedFrom` relationship (§14.1–2):
// {@link TabOrigin}, above, which nothing pops and nothing restores from.
//
// So `pushSubDocument` had no caller in `src/`, the stack was permanently `[]`, and every reader
// Below it — `popSubDocument`, `popToSubDocument`, the UI capture/restore pair, the pane-context
// Breadcrumb, the jump bar's `subdocument` segment, `document.setStackLevel`, collab's `drilled`
// Guard — was live code that could only ever take its empty branch. They are gone together: a
// Stack with no way in is not an unfinished feature, it is a shape the design moved past.

/**
 * Dispose a tab — stops its effectScope, killing all effects created within it.
 *
 * @param {Tab} tab
 */
export function disposeTab(tab: Tab) {
  tab.scope.stop();
}
