import { computed, reactive, toRaw } from "../reactivity";
import { clearTyping, hasTyping, noteTyping } from "../tabs/typing";
import { commitTabBuffers } from "../services/monaco-buffer";
import { resetAiWrites } from "../services/ai-writes";
import { ensureCollab, rekeyCollab } from "../collab/collab-session";
import { createTab, disposeTab } from "../tabs/tab";
import { noteBufferClosed } from "../project-state/buffer";
import { projectState } from "../state";
import { notify } from "../services/notify";
import {
  argsSchema,
  booleanArg,
  booleanProperty,
  stringArg,
  stringProperty,
} from "../commands/command-args";
import { EDITOR_KIND_LABELS } from "../commands/context";
import type { Tab, TabOrigin } from "../tabs/tab";
import type { JsonLayout } from "@jxsuite/schema/json-layout";

import type { ComponentEntry } from "../files/components";
import type { AnyCommand, CommandRegistry } from "../commands/registry";
import type { GitDiffState } from "../types";
import type { JxMutableNode, JxStyle, ProjectConfig } from "@jxsuite/schema/types";
import type { FormatFrontmatter } from "../format/format-host";
import type { ComputedRef } from "@vue/reactivity";
import type { HarnessKind } from "@jxsuite/protocol/preview-harness";

interface FileEntry {
  name: string;
  path: string;
  type: string;
}

/** A tab that was closed, kept so `⌘⇧T` can bring it back. Only file-backed tabs qualify. */
export interface ClosedTabRecord {
  documentPath: string;
}

/** How many closed tabs `⌘⇧T` can walk back through. */
const CLOSED_TAB_LIMIT = 20;

/**
 * One editor pane — the unit of split, focus and zoom (§18.1).
 *
 * A tab BELONGS to a pane, and the pane is what splits; the tab strip is per-pane for the same
 * reason. The model is deliberately minimal, an ordered list and an active id; derived panes and
 * their follow behaviour (§18.4) sit beside it in `derived` rather than in either.
 */
export interface Pane {
  id: string;
  /** Left-to-right order in this pane's strip. Pinned tabs occupy the head of it. */
  tabOrder: string[];
  activeTabId: string | null;
  /**
   * Non-null when this pane draws a projection of ANOTHER pane rather than a document of its own.
   *
   * The one field §18.4 needed, and the only place the derivation lives. Written by
   * `workspace/pane-derive.ts` and nothing else.
   */
  derived: PaneDerivation | null;
}

/**
 * What a derived pane is showing, and why it changes when the pane it derives from does.
 *
 * **Two families, because "a projection of another pane's document" turns out to be two mechanisms
 * with different identity consequences**, and conflating them is what made §18.4 look like it
 * violated §14.1.
 *
 * - A **lens** re-draws the SAME document its source pane is showing, in a different mode, at a
 *   different breakpoint, or against a different diff. It owns NO tab: `tabOrder` is `[]` and
 *   `activeTabId` is `null`, and `tabOfPane` hops through `sourcePaneId` to answer what it draws.
 *   No id maps to two documents and no document takes two ids, so §14.1's identity rule is
 *   untouched — what changes is only the unstated operational corollary that a tab lived in one
 *   pane. Ownership stays one-to-one; DISPLAY becomes many-to-one.
 * - A **companion** shows a DIFFERENT document chosen by a rule from the source — the layout that
 *   wraps its page, the component definition under its selection, the same page written in another
 *   language. That is an ordinary path-keyed tab which this pane owns normally; the derivation only
 *   decides WHICH of its tabs is on screen, which is what `activateTab` has always done.
 *
 * The split is also the answer to what Pin means: a companion can be pinned (it names a different
 * file), a lens cannot (a second tab for the source's own path IS the §14.1 violation) — its exit
 * is `pane.unsplit`.
 */
export type PaneDerivation =
  | {
      kind: "lens";
      sourcePaneId: string;
      preset: "code" | "diff" | "breakpoint";
      /** The canvas mode THIS pane draws the shared tab in. Never written onto the tab. */
      mode: string;
      /** `breakpoint` only: the media name, null for base. */
      media: string | null;
      /** `diff` only: this pane's OWN diff, never `shell.git.diffState`. */
      diff: GitDiffState | null;
      /**
       * The `shell.git.rev` {@link diff} was read at, or absent when it was not read by the loader.
       *
       * What makes the comparison revalidate. Without it the lens asked once per PATH and never
       * again, so it went on showing the texts it read when it opened — and change marks over a
       * stale comparison describe a file the author has since edited. Absent means "not from the
       * loader", and such a comparison is left alone rather than judged stale on a rev it never
       * had.
       */
      diffRev?: number;
      /**
       * This pane's own scale. `session.ui.zoom` is per-TAB, so under a lens the mobile view and
       * the desktop view it is a lens OF would zoom together.
       */
      zoom: number;
      status: DerivationStatus;
      /** Printed by the pane when `status` is `unavailable`. Empty otherwise. */
      reason: string;
    }
  | {
      kind: "companion";
      sourcePaneId: string;
      preset: HarnessKind;
      /** The follow's memo: the path this derivation last resolved to. */
      resolved: string | null;
      status: DerivationStatus;
      reason: string;
    }
  /*
   * The `locale` companion is a THIRD member rather than a `locale: string | null` on the arm
   * above, because a locale is the one thing this preset cannot be without: `companionTarget` has
   * no answer at all for a locale derivation that names no locale, and a field every other
   * companion carries as `null` forever is a field the type system stops guarding. Narrowing on
   * `preset === "locale"` — which the resolver and the strip chip both already do to say anything
   * useful — is what makes the tag reachable, so nothing reads it without having asked which
   * preset this is.
   */
  | {
      kind: "companion";
      sourcePaneId: string;
      preset: "locale";
      /**
       * The canonical BCP 47 tag this pane holds. Null only while `pane.derive` was given none —
       * {@link presetRefusal} refuses that, and the pane says so rather than opening a file.
       */
      locale: string | null;
      /** The follow's memo: the path this derivation last resolved to. */
      resolved: string | null;
      status: DerivationStatus;
      reason: string;
    };

/** Where a derivation is in its own lifecycle. `unavailable` DRAWS; it never collapses the pane. */
export type DerivationStatus = "loading" | "ready" | "unavailable";

export const PRIMARY_PANE = "primary";

export const SECONDARY_PANE = "secondary";

/**
 * Two, and enforced.
 *
 * Not a UI preference and not a placeholder: every additional Canvas pane is a real
 * `@jxsuite/runtime` render, an `iframe-channel` connection and a structured clone of the resolved
 * document, all on one main thread. Two is a budget that was measured; three is a cliff.
 *
 * This is the ONE cap left. `SECONDARY_PANE_KINDS` used to sit beside it — Code, Diff, Config,
 * Entry, Grid, Library, the cheap kinds — because a second LIVE host was unaffordable while the
 * shell had one stage to hand between panes and one app-wide render generation to invalidate.
 * Neither is true: `canvas/surface-registry.ts` gives every pane its own panels, mode, pan, Monaco
 * and generation, and `panels/pane-grid.ts` gives every pane its own stage. A Canvas in the side
 * pane is now the same object the primary has always had, so the kind cap has nothing left to
 * protect and every predicate that read it is deleted with it — including the one that FLIPPED a
 * splitting Design tab to Code on its way across.
 */
export const MAX_PANES = 2;

export interface Workspace {
  projectRoot: string | null;
  projectConfig: ProjectConfig | null;
  componentRegistry: ComponentEntry[];
  clipboard: JxMutableNode | null;
  styleClipboard: JxStyle | null;
  fileTree: {
    dirs: Map<string, FileEntry[]>;
    expanded: Set<string>;
    selectedPath: string | null;
    searchQuery: string;
  };
  tabs: Map<string, Tab>;
  /** One or two panes, `panes[0]` always the primary. The pane grid, as data. */
  panes: Pane[];
  /** Which pane the keyboard and every "the active document" read resolve through. */
  activePaneId: string;
  /**
   * Most-recently-used order, newest first, ACROSS panes. `⌃Tab` walks this, NOT
   * {@link Pane.tabOrder} — "the tab I was just in" is the one people reach for, and it is rarely
   * the one to the left. Cycling onto a tab in the other pane focuses that pane too.
   */
  mruOrder: string[];
  /** Newest first. `⌘⇧T` pops this. */
  closedTabs: ClosedTabRecord[];
  ui: { activityBar: string };
  /**
   * The focused pane's strip order.
   *
   * A derived read, not a second store: with panes, "the workspace's tab order" can only mean the
   * order of the pane you are in. Assigning to it is a type error on purpose — every write goes
   * through a pane.
   */
  readonly tabOrder: readonly string[];
  /** The focused pane's active tab. Derived from {@link Workspace.panes} for the same reason. */
  readonly activeTabId: string | null;
}

/*
 * SAFETY: `reactive()` returns a deep proxy carrying its target's own members (the two getters
 * included, read through the proxy as receiver), and the literal is checked against Workspace by
 * `satisfies` and holds no refs for `UnwrapNestedRefs` to unwrap, so the proxy IS a Workspace. The
 * type argument is pinned to `object` because `UnwrapNestedRefs<Workspace>` recurses through the
 * document types deeply enough for tsc to give up (TS2589); the proxy is deep either way.
 */
export const workspace = reactive<object>({
  activePaneId: PRIMARY_PANE,
  clipboard: null,
  closedTabs: [],
  componentRegistry: [],
  mruOrder: [],
  fileTree: {
    dirs: new Map<string, FileEntry[]>(),
    expanded: new Set<string>(),
    searchQuery: "",
    selectedPath: null,
  },
  panes: [
    {
      activeTabId: null,
      derived: null,
      id: PRIMARY_PANE,
      tabOrder: [],
    },
  ],
  projectConfig: null,
  projectRoot: null,
  styleClipboard: null,
  tabs: new Map<string, Tab>(),
  ui: {
    activityBar: "files",
  },
  // The two derived reads. Defined as getters on the object reactive() wraps, so a consumer that
  // Reads `workspace.activeTabId` inside an effect tracks `panes` and `activePaneId` — the same
  // Dependency it used to have on the field these replace, with no second source of truth.
  get activeTabId(): string | null {
    /* THE LENS HOP, and it is here rather than at any reader because this getter is the only
       thing that can observe an un-hopped `activePane().activeTabId` (its two other readers are
       both inside this object literal).

       Without it, focusing a lens pane makes `activeTab.value` null and the Inspector, the
       toolbar, ⌘S, undo and every `ctx.document.open` print "no document" over a stage that is
       visibly drawing one — §18.1 rule 1's exact recorded failure, mintable by one click. A lens
       has no document of its own, so "the document I am in" is the source pane's; ⌘W in a focused
       lens pane therefore closes that document, which is coherent and collapses the lens. */
    const pane = activePane();
    return pane.derived?.kind === "lens"
      ? (paneById(pane.derived.sourcePaneId)?.activeTabId ?? null)
      : pane.activeTabId;
  },
  get tabOrder(): readonly string[] {
    return activePane().tabOrder;
  },
} satisfies Workspace) as Workspace;

export const activeTab: ComputedRef<Tab | null> = computed(() =>
  workspace.activeTabId ? (workspace.tabs.get(workspace.activeTabId) ?? null) : null,
);

// ─── Panes ────────────────────────────────────────────────────────────────────

/**
 * The focused pane. Never null: `panes[0]` is created with the store and is never removed, so
 * "where am I" always has an answer even with no project open.
 *
 * @returns {Pane}
 */
export function activePane(): Pane {
  const { panes } = workspace;
  return panes.find((pane) => pane.id === workspace.activePaneId) ?? panes[0]!;
}

/**
 * @param {string} paneId
 * @returns {Pane | undefined}
 */
export function paneById(paneId: string): Pane | undefined {
  return workspace.panes.find((pane) => pane.id === paneId);
}

/**
 * The pane holding `tabId`, or undefined when no pane does.
 *
 * @param {string} tabId
 * @returns {Pane | undefined}
 */
export function paneOfTab(tabId: string): Pane | undefined {
  return workspace.panes.find((pane) => pane.tabOrder.includes(tabId));
}

/**
 * Move focus to a pane. A no-op for an id no pane carries, so a stale persisted layout cannot
 * strand the keyboard in a pane that is not there.
 *
 * **And a no-op for the pane that already has it**, which is what makes it safe to call on every
 * pointerdown. Moving focus is not only the `activePaneId` write — Vue skips that one when the
 * value is unchanged — it is also `resetTabCycle` (which abandons a live ⌘-Tab walk), `promoteMru`
 * (which rewrites the MRU order every ⌘-Tab reads) and `syncTreeSelection` (which moves the
 * Library's cursor). Running those on a click that changed nothing would make every click in the
 * focused pane a small act of state destruction, so the guard is HERE rather than at the call site:
 * this is the module that owns focus, and a caller holding a `paneId` may not ask which pane has it
 * (`scripts/check-pane-singletons.ts` rule 4).
 *
 * @param {string} paneId
 */
export function focusPane(paneId: string) {
  const pane = paneById(paneId);
  if (!pane || pane.id === workspace.activePaneId) {
    return;
  }
  workspace.activePaneId = pane.id;
  resetTabCycle();
  const { activeTabId } = pane;
  if (activeTabId) {
    promoteMru(activeTabId);
    const tab = workspace.tabs.get(activeTabId);
    if (tab) {
      syncTreeSelection(tab);
    }
  }
}

/**
 * Whether `paneId` is the pane the keyboard is in.
 *
 * A one-line predicate that exists so a pane-scoped renderer can DRAW the focus without READING it.
 * `panels/tab-strip.ts` is the case: its strip carries a `focused` class, so "which pane has focus"
 * is genuinely part of what it paints — but it is handed a pane, and
 * `scripts/check-pane-singletons.ts` rule 4 (rightly) refuses `pane.id === workspace.activePaneId`
 * inside a function that was told which pane it is about. Asking the module that OWNS focus is the
 * distinction the rule is drawing: a surface may render the answer, it may not resolve its subject
 * from it.
 *
 * @param {string} paneId
 * @returns {boolean}
 */
export function isPaneFocused(paneId: string): boolean {
  return workspace.activePaneId === paneId;
}

/** Focus the pane that is not the focused one, when there is one. */
export function focusOtherPane() {
  const other = workspace.panes.find((pane) => pane.id !== workspace.activePaneId);
  if (other) {
    focusPane(other.id);
  }
}

/*
 * There is no `paneCanHostKind`, no `canOpenInSecondPane`, no `hostableKindsOf`, no
 * `paneOfTabCanHostMode` and no `capToPaneKind`.
 *
 * Five predicates, one cap: "a pane other than the primary may only host Code, Diff, Config, Entry,
 * Grid or Library". Two of them enforced it (the split, and every later write of
 * `session.ui.canvasMode`), one picked the replacement kind, and two narrowed what the controls
 * offered so no dropdown could contain an entry the app would refuse.
 *
 * The cap existed because a second LIVE canvas host was unaffordable, and it is gone because render
 * fan-out (§18.2) made it affordable — see {@link MAX_PANES}. Its LAST act was a bug:
 * `capToPaneKind` flipped a splitting Design tab to `source` before focus moved, so `⌘\` on a page
 * you were designing silently became "open this as Code somewhere else".
 *
 * What replaces them is `tabs/tab.ts`'s `editorKindsOf` — the kinds a DOCUMENT declares — which is
 * the only narrowing left and the only one that was ever about the document rather than about what
 * the shell could afford to draw.
 */

/**
 * Split the grid and move a tab into the new pane, which becomes focused.
 *
 * Moves rather than duplicates: one tab is one document with one undo history and one collab
 * session, and two strips claiming the same id is the duplicate-`repeat`-key bug §14.1 describes.
 *
 * The subject is `tabId` when given, else the focused pane's active tab. The drag resolver names
 * the tab it is carrying — the gesture points at a chip, not at whatever the keyboard is in — and
 * `⌘\` and `pane.splitRight` call it bare, which is the focused tab as it has always been.
 *
 * @param {string} [tabId] - The tab to move; defaults to the focused pane's active tab.
 * @returns {Pane | null} The pane the tab landed in, or null when the split was refused
 */
export function splitRight(tabId?: string): Pane | null {
  const id = tabId ?? activePane().activeTabId;
  const tab = id ? workspace.tabs.get(id) : null;
  if (!id || !tab) {
    return null;
  }
  const source = paneOfTab(id);
  if (!source) {
    return null;
  }
  /* The tab moves AS IT IS. `capToPaneKind` used to run here and rewrite `session.ui.canvasMode`
     when the target pane could not host the tab's kind — which, for a Design tab, meant `⌘\`
     silently reopened your page as Code in the pane you had just made. Both panes host every kind
     now, so a split is a move and nothing else. */
  const target = receivingPane(source.id);
  detachTab(id);
  insertIntoPane(target, id);
  /* Focus moves LAST, and every write above went through {@link addPane}'s reactive record.
     Publishing the focus first made the pane observable while it still showed nothing: the
     `activeTab` computed re-ran, cached null, and the jump bar, the Inspector and the toolbar all
     printed "no document" over a stage that was drawing one. The write that should have corrected
     them notified nobody, because it went through the raw literal this used to push. */
  target.activeTabId = id;
  workspace.activePaneId = target.id;
  resetTabCycle();
  promoteMru(id);
  return target;
}

/**
 * The pane beside `paneId`, created if the grid has only one.
 *
 * The `existing ?? addPane(SECONDARY_PANE)` shape {@link splitRight} has always used, named because
 * four callers now want it: the split, `pane.compareWith`, `pane.derive` and the drag resolver.
 * Unlike `splitRight` it moves NOTHING — "give me the other pane" and "send my document to it" are
 * two requests, and only the split makes both.
 *
 * Takes the pane it is asked about rather than reading the focus, because a drag names the pane its
 * chip came from and `pane.derive`'s preset menu asks about its own pane — and
 * `scripts/check-pane-singletons.ts` rule 4 refuses a function handed a `paneId` that reads the
 * focus. The one caller that means "beside ME" passes `activePane().id`.
 *
 * `SECONDARY_PANE` unconditionally, and it is free unconditionally: {@link closePane} refuses to
 * remove the primary, so "there is no other pane" can only mean the grid is exactly `[primary]` and
 * the asked-about pane is that primary. This used to be `existing?.id ?? SECONDARY_PANE` handed
 * straight to `addPane` with no check that the id was free — which, on a grid of `["secondary"]`,
 * pushed a SECOND record under that id and gave lit's keyed `repeat` a duplicate key. Both ends are
 * closed: the state is unreachable, and {@link addPane} would not mint the duplicate even if it
 * were. {@link MAX_PANES} is therefore satisfied by construction — there are two ids in play.
 *
 * @param {string} paneId - The pane to answer "beside" for.
 * @returns {Pane}
 * @docs studio/interface/tabs
 */
export function paneBeside(paneId: string): Pane {
  return workspace.panes.find((pane) => pane.id !== paneId) ?? addPane(SECONDARY_PANE);
}

/**
 * The pane beside `paneId`, ready to OWN a tab.
 *
 * {@link paneBeside} answers "which pane is beside that one". This answers "which pane may I put a
 * document IN", and they differ by exactly one case — a LENS, whose invariant D2 is that it owns no
 * tab at all. Four callers mean the second question and all four were asking the first:
 *
 * - `splitRight` moved the focused tab into a lens. Between that write and the follow's next frame
 *   the pane held both a derivation and a tab — D2 violated and observable — and `applyDerivation`
 *   then handed the tab straight back, so `⌘\` left the author looking at a different document,
 *   their tab at the back of the primary's strip and the keyboard in a pane that owned nothing.
 * - `pane.compareWith` landed its tab in the lens's `tabOrder`, where `tabOfPane` hopped straight
 *   past it to the source pane: the compared document was in no strip and on no stage, and the
 *   follow — which tracks `derived` and the SOURCE pane's tab, neither of which a tab insertion
 *   touches — never ran to repair it.
 * - `navigateToComponent` read `tabOfPane(target.id)` back and got the SOURCE tab, so the §14.2
 *   `openedFrom` relationship the function exists to record was silently skipped.
 * - The drag resolver dropped a tab or a file onto a lens's strip, where the same three failures
 *   apply with a gesture instead of a command.
 *
 * **The derivation is released rather than the request refused.** "Put this document over there" is
 * an explicit instruction about the pane a projection is currently borrowing, and a projection is a
 * view with no state of its own to lose — releasing it costs the author nothing and refusing costs
 * them the gesture.
 *
 * **A COMPANION is released too, and leaving it alone was the defect.** "It owns real tabs, so the
 * new one simply joins them" is true of the TABS and false of everything else. A layout companion
 * that has just been handed the page the author split in is still following the source pane's
 * `$layout`, so the next click on layout chrome re-points it and throws the new document off
 * screen; its `tabOrder` is no longer empty, so `panels/tab-strip.ts` draws tab chips instead of
 * the derivation chip and the pane loses both its name and its ✕; and `pane.pin` — which promotes
 * `activeTabId` — promotes whichever document is on top, which after `⌘\` is the page, not the
 * layout the author was keeping. A gesture that empties a derivation of its meaning ends it.
 *
 * @param {string} paneId - The pane the receiving pane sits beside.
 * @returns {Pane}
 */
export function receivingPane(paneId: string): Pane {
  const target = paneBeside(paneId);
  if (target.derived) {
    /* The same write {@link closePane} makes for D4, for the same reason and in the same module:
       clearing a derivation is a fact about the PANE GRID. `pane-derive.ts`'s
       `clearPaneDerivation` is the reader-facing spelling and it imports from here, so calling it
       would be a cycle for one field assignment. */
    target.derived = null;
  }
  return target;
}

/**
 * Publish a new pane and hand back the REACTIVE record.
 *
 * The pane is constructed HERE so no caller can hold the raw literal. `reactive()` wraps on READ:
 * an object pushed into the array is still the plain object the caller has a reference to, and a
 * write through that reference reaches the same fields while notifying no effect at all. Building
 * the record inside the one function that publishes it is what makes that mistake unavailable
 * rather than merely absent — see the same failure recorded for nested reactive collections.
 *
 * @param {string} paneId
 * @returns {Pane}
 */
function addPane(paneId: string): Pane {
  /* A pane id is unique BY CONSTRUCTION, not by every caller checking first. `workspace.panes` is
     the array lit's keyed `repeat` walks, and two records under one key is undefined behaviour
     there — the grid draws two cells for one pane, each `ref` overwriting the other's surface
     record. Handing back the record that is already published is the only answer that cannot
     produce one. */
  const existing = paneById(paneId);
  if (existing) {
    return existing;
  }
  workspace.panes = [
    ...workspace.panes,
    {
      activeTabId: null,
      derived: null,
      id: paneId,
      tabOrder: [],
    },
  ];
  return paneById(paneId)!;
}

/**
 * Collapse a pane, moving its tabs back into the one that remains.
 *
 * Closing a pane must never close documents — that is the difference between a layout action and a
 * destructive one, and only the second is allowed to lose work.
 *
 * **The PRIMARY never leaves the grid, and asking for it collapses the other pane instead.** §18.1
 * rule 3 — a pane with nothing in it is a hole in the grid — held on one side only until
 * `collapseEmptiedPane` was written, and that helper stated the rule a second time: `PRIMARY_PANE`
 * is the id nine screenshots crop, the one `resolveRegion("pane")` canonicalises onto, and
 * `panes[0]`, so it must never be the pane that goes. Stating it in a helper left this function
 * exported and unguarded — `closePane(PRIMARY_PANE)` produced `panes = ["secondary"]`, a
 * `resolveRegion("pane")` of null, and a `splitRight` that then minted a duplicate `repeat` key.
 * Both callers happened to guard; the function did not. It does now, and the helper is gone,
 * because the rule wanted one home rather than two.
 *
 * @param {string} paneId - The pane to collapse. `PRIMARY_PANE` collapses the other one.
 */
export function closePane(paneId: string) {
  if (workspace.panes.length < 2) {
    return;
  }
  const closingId =
    paneId === PRIMARY_PANE
      ? workspace.panes.find((candidate) => candidate.id !== PRIMARY_PANE)?.id
      : paneId;
  const pane = closingId === undefined ? undefined : paneById(closingId);
  const survivor = workspace.panes.find((candidate) => candidate.id !== closingId);
  if (!pane || !survivor) {
    return;
  }
  /* The ORDER is the whole of this function.
     "The active pane does not exist" must never be observable. Every reader resolves through
     `workspace.activePaneId` — the stage, `tabOfPane`, the jump bar, the Inspector — so removing
     the pane while the focus still names it publishes, for one synchronous instant, a workspace
     whose focused pane has no tab. A render scheduled in that instant tore the canvas down to its
     welcome state and NOTHING scheduled another: the focus flip that followed changed no
     `activeTab`, so both canvas effects stayed quiet and the editor was gone until a reload.
     So: the survivor takes the tabs and the focus while both panes are still in the grid, and only
     then does the closing pane leave it. */
  for (const tabId of pane.tabOrder) {
    insertIntoPane(survivor, tabId);
  }
  /* The document you were LOOKING AT follows you; the one you were not does not replace it.
     This was `pane.activeTabId ?? survivor.activeTabId` unconditionally, so Unsplit run from the
     primary — which closes the SIDE pane, never the focused one — swapped the primary's document
     for the side pane's: focused=primary showing=a became focused=primary showing=b, and the only
     way back was the tab strip. Nothing is lost either way, because the closing pane's tabs have
     just been moved into the survivor above; this only decides which of them is on screen. */
  /* …unless it belongs to another workspace than the one on screen. A derived pane follows the
     author into every workspace, still showing its source's document, so Close Side Pane run from
     its own menu in Media would hand the survivor a Design document and carry the author off to
     Design. The survivor's own tab of the workspace stays in front instead. */
  const closingShows =
    pane.activeTabId !== null && _tabScope(pane.activeTabId) ? pane.activeTabId : null;
  survivor.activeTabId =
    workspace.activePaneId === pane.id
      ? (closingShows ?? survivor.activeTabId ?? pane.activeTabId)
      : (survivor.activeTabId ?? pane.activeTabId);
  workspace.activePaneId = survivor.id;
  /* Invariant D4, and it goes HERE — after the survivor has inherited the tabs and the focus, and
     before the closing pane leaves the grid, inside the ordering this function's comment insists
     on. A derived pane's source is mintable in either direction (derive from the secondary and the
     PRIMARY becomes the lens), so a survivor deriving from the pane that is leaving would be a
     pane whose `sourcePaneId` names nothing: `tabOfPane` would answer null and the grid would hold
     a stage drawing a document that no longer has a pane. Clearing it leaves you looking at the
     document, which is what unsplitting a Code lens should give you.

     There is no RESTORE path beside it, deliberately: a branch nothing can enter is the
     `documentStack` failure §14.3 records at length. */
  if (survivor.derived?.sourcePaneId === pane.id) {
    survivor.derived = null;
  }
  workspace.panes = workspace.panes.filter((candidate) => candidate.id !== pane.id);
  resetTabCycle();
}

/**
 * §18.1 rule 3, as a predicate: **a pane with no SUBJECT is a hole in the grid.**
 *
 * The rule used to be spelled `tabOrder.length === 0` at both sites that apply it, which was the
 * same question while every pane's subject was its tabs. A lens pane's subject is its derivation —
 * its `tabOrder` is empty BY DESIGN — so the literal test would collapse it the instant it was
 * created.
 *
 * Exported for `panels/tab-drop.ts`, whose edge-drop resolution refuses to leave a pane it minted
 * standing empty over a refused open — the same rule `document.openToSide` applies in-module.
 */
export function paneIsEmpty(pane: Pane): boolean {
  return pane.tabOrder.length === 0 && pane.derived === null;
}

/* No `togglePaneZoom`. It was removed when the shell still handed one stage between panes: the
   focused pane already filled the shell, so the state existed, both commands wrote it, and nothing
   that draws ever read it — a control whose only observable effect is on itself. There is a grid of
   live panes now (§18.3), so a zoom is buildable, but no section of studio.md asks for one; it
   comes back with the section that does, and not one release earlier. */

/**
 * Which tabs a fallback may land on: the tabs of the workspace on screen.
 *
 * When the active tab leaves a pane (closed, or moved), the pane falls back to another of its tabs.
 * A fallback onto a tab of a DIFFERENT workspace would switch the workspace under the author, who
 * closed a tab and did not ask to go anywhere — so the fallback is scoped, and a pane with no tab
 * of the workspace left shows none. The predicate is INJECTED by `workspace/workspace-switch.ts`,
 * because the rule that says which workspace a tab is in reads the project's collections, and this
 * module sits below all of that. Unset, every tab qualifies, which is the model before workspaces.
 */
let _tabScope: (tabId: string) => boolean = () => true;

/** Install the fallback scope. `workspace/workspace-switch.ts` calls it once at boot. */
export function setTabScope(scope: ((tabId: string) => boolean) | null): void {
  _tabScope = scope ?? (() => true);
}

/**
 * What a pane shows when a close leaves it no tab in scope, or nothing (the stage stays empty).
 *
 * Injected by `workspace/workspace-switch.ts` for the same reason {@link setTabScope} is: the answer
 * (a Navigator-less workspace falls back to its home) is a workspace rule, and this module sits
 * below the workspaces. Only {@link closeTab} asks, because only a close is the author emptying a
 * pane; a project switch's {@link closeAllTabs} empties every pane on its way to a new project and
 * must not plant a home in it.
 */
let _emptyFallback: ((paneId: string) => void) | null = null;

/** Install the empty-pane fallback. `workspace/workspace-switch.ts` calls it once at boot. */
export function setEmptyPaneFallback(fallback: ((paneId: string) => void) | null): void {
  _emptyFallback = fallback;
}

/**
 * Where a close of the ACTIVE tab lands in a pane, ahead of the most recently used tab: a tab id,
 * or `null` for no preference.
 *
 * Injected by `workspace/workspace-switch.ts`, for the reason {@link setTabScope} is. A workspace
 * that draws no tab strip (Media, Publish) shows its home and one view opened beside it, and
 * closing that view is the author going back to the home: the most recently used tab could be
 * another view the strip-less pane is not drawing, which would put the author somewhere they did
 * not ask to go and cannot see the way out of.
 */
let _closeLanding: ((paneId: string) => string | null) | null = null;

/** Install the close landing. `workspace/workspace-switch.ts` calls it once at boot. */
export function setCloseLanding(landing: ((paneId: string) => string | null) | null): void {
  _closeLanding = landing;
}

/** How many open tabs are in scope: the workspace on screen's, which is what ⌃Tab walks. */
export function scopedTabCount(): number {
  let count = 0;
  for (const id of workspace.tabs.keys()) {
    if (_tabScope(id)) {
      count += 1;
    }
  }
  return count;
}

/** The rightmost tab of a pane that is in scope: the safe default when its active tab leaves. */
function rightmostInScope(pane: Pane): string | null {
  return pane.tabOrder.findLast((id) => _tabScope(id)) ?? null;
}

/**
 * Remove a tab id from whichever pane holds it, without touching the tab itself.
 *
 * Exported for `workspace/pane-derive.ts`, which needs both halves of a move: `pane.derive` hands
 * the side pane's tabs BACK to the pane the author is in before publishing a lens there, because a
 * derivation is a layout action and nothing may be closed by one.
 */
export function detachTab(tabId: string) {
  const emptied: string[] = [];
  for (const pane of workspace.panes) {
    if (!pane.tabOrder.includes(tabId)) {
      continue;
    }
    pane.tabOrder = pane.tabOrder.filter((id) => id !== tabId);
    if (pane.activeTabId === tabId) {
      pane.activeTabId = rightmostInScope(pane);
    }
    /* The PRIMARY is exempt HERE and only here. `splitRight` moves the tab out of the source pane
       through this function, so a lone document split from the primary empties it — and that state
       is the one the author just asked for, a welcome screen beside the document they sent across.
       Closing a document is a different request, and `closeTab` collapses on both sides. */
    if (pane.id !== PRIMARY_PANE && paneIsEmpty(pane)) {
      emptied.push(pane.id);
    }
  }
  // The same rule `closeTab` applies, applied wherever a pane empties: a pane with nothing in it is
  // A hole in the grid. `splitRight` from the side pane moves the tab back to the primary and used
  // To leave the empty pane standing with `pane.focusSecondary` still enabled on it — three
  // Keystrokes to a shell with no stage, no strip, no jump bar and two documents still open. It was
  // Not `closePane`'s ordering bug, which is fixed: "the active pane exists and has no tab"
  // Produces the identical empty shell, and only this stops it being mintable.
  for (const paneId of emptied) {
    closePane(paneId);
  }
}

/* There is no `collapseEmptiedPane`. It existed to say "collapse whichever side emptied, but never
   remove the primary — collapse the other one instead", which is a rule about what CLOSING a pane
   means rather than about emptying one, and {@link closePane} now states it where the removal
   happens. Two homes for one rule is how `closePane` stayed exported and unguarded while both of
   its callers were careful. */

/**
 * Put a tab id into a pane at the right place: after the pinned prefix for an ordinary tab, at the
 * end of it for a pinned one. Idempotent.
 *
 * Exported for `workspace/pane-derive.ts` — see {@link detachTab}.
 */
export function insertIntoPane(pane: Pane, tabId: string, index?: number) {
  if (pane.tabOrder.includes(tabId)) {
    return;
  }
  const at = index ?? defaultSlot(pane, tabId);
  pane.tabOrder = [...pane.tabOrder.slice(0, at), tabId, ...pane.tabOrder.slice(at)];
}

/** How many tabs at the head of `pane` are pinned. */
function pinnedCount(pane: Pane): number {
  let count = 0;
  for (const id of pane.tabOrder) {
    if (workspace.tabs.get(id)?.pinned !== true) {
      break;
    }
    count += 1;
  }
  return count;
}

/** The slot a newly-arriving tab takes: inside the pinned prefix if pinned, else at the end. */
function defaultSlot(pane: Pane, tabId: string): number {
  return workspace.tabs.get(tabId)?.pinned === true ? pinnedCount(pane) : pane.tabOrder.length;
}

/**
 * Record the open project on the reactive workspace. `root` must be the absolute project root (the
 * same value `createProject` returns and the pending-agent-prompt handoff is keyed by) — not the
 * "."-relative root projectState sometimes holds. Consumers: AI session scoping, system-prompt
 * project context, and the chat panel's pending-prompt effect.
 *
 * @param {string | null} root
 * @param {ProjectConfig | null} [config]
 */
export function setWorkspaceProject(root: string | null, config: ProjectConfig | null = null) {
  /* Leaving a project drops the assistant's record of what each turn changed (ai.md §3.2). It
     names project-relative paths, and its Restore undoes the active tab, so carried into another
     project it would list files that are not there and undo a document the turn never touched.
     Adopting a project from none keeps it: a bootstrap conversation follows the project it made. */
  if (workspace.projectRoot && root !== workspace.projectRoot) {
    resetAiWrites();
  }
  workspace.projectRoot = root;
  workspace.projectConfig = config;
}

/**
 * Whether `tab` is the active tab. Identity check survives reactive-proxy wrapping (activeTab.value
 * is a proxy; callers may hold either the raw tab or a proxy of it).
 *
 * @param {Tab | null} tab
 */
export function isTabActive(tab: Tab | null): boolean {
  const active = activeTab.value;
  return tab !== null && active !== null && toRaw(active) === toRaw(tab);
}

/**
 * Whether `tab` is still open.
 *
 * The question a CAPTURED tab owes before anything is written into it. Both Monaco surfaces commit
 * on a debounce, and a debounce is a promise to write into the document a tab held half a second
 * ago — by which time the tab may have been closed, so `workspace.tabs` no longer holds it and
 * nothing else will ever look at what was written. Deliberately not `isTabActive`: a commit belongs
 * to the tab its editor was mounted for whether or not that tab is the one on screen when the timer
 * fires, and resolving it through the FOCUSED tab is precisely the cross-document write this
 * replaces.
 *
 * @param {Tab | null | undefined} tab
 * @returns {boolean}
 */
export function tabIsLive(tab: Tab | null | undefined): boolean {
  if (!tab) {
    return false;
  }
  const held = workspace.tabs.get(tab.id);
  return held !== undefined && toRaw(held) === toRaw(tab);
}

/**
 * Move `tabId` to the front of the MRU list.
 *
 * @param {string} tabId
 */
function promoteMru(tabId: string) {
  workspace.mruOrder = [tabId, ...workspace.mruOrder.filter((id) => id !== tabId)];
}

/*
 * ⌃Tab cycling holds a frozen snapshot of the MRU list for the duration of the cycle.
 *
 * Without it, the first ⌃Tab would promote the tab it landed on and the second press would come
 * straight back — the classic "the shortcut only ever toggles between two tabs" bug. The cycle ends
 * at {@link endTabCycle} (the modifier release) or at the next ordinary activation, and only then
 * does the tab the author settled on become the most recent.
 */
let _cycleList: string[] | null = null;

let _cycleIndex = 0;

/** Abandon any in-flight ⌃Tab cycle without promoting anything. */
function resetTabCycle() {
  _cycleList = null;
  _cycleIndex = 0;
}

/**
 * Point the file tree at the tab the author is now in.
 *
 * The tree and the strip disagreeing about "where am I" is the same class of defect as the tab id
 * disagreeing with its path: two surfaces answering one question two ways.
 *
 * @param {Tab} tab
 */
function syncTreeSelection(tab: Tab) {
  if (projectState && tab.documentPath) {
    projectState.selectedPath = tab.documentPath;
  }
}

/**
 * Show no tab in a pane, leaving its strip exactly as it is.
 *
 * What a pane shows when the workspace on screen has no tab in it: its other tabs are another
 * workspace's, and they come back when that workspace does. Written only by
 * `workspace/workspace-switch.ts`; nothing about the tabs, the MRU order or the focus changes.
 *
 * @param {string} paneId
 */
export function clearPaneActiveTab(paneId: string) {
  const pane = paneById(paneId);
  if (pane) {
    pane.activeTabId = null;
  }
}

/**
 * Make `tabId` the active tab OF ITS OWN PANE. The one place activation happens.
 *
 * `focus: false` is "put it on screen there, and leave the keyboard where it is" — the shape a READ
 * needs: the derivation follow, `pane.compareWith`, session restore. It writes `pane.activeTabId`
 * and stops: no `activePaneId` write, no `resetTabCycle`, no `promoteMru`, no `syncTreeSelection`,
 * because every one of those describes where the AUTHOR is and the author has not moved. The
 * gestures that OPEN something — drilling into a component, Open to the Side — follow instead: the
 * pane they open into takes the keyboard, because the author asked to go there.
 *
 * Legal here and nowhere else — this module is `check-pane-singletons.ts`'s `FOCUS_OWNER`, and the
 * default is still to move the focus, so no existing caller changes behaviour.
 *
 * @param {string} tabId
 * @param {{ cycling?: boolean; focus?: boolean }} [opts] - `cycling` suppresses MRU promotion (see
 *   {@link cycleTab}); `focus: false` leaves the keyboard in the pane it is in.
 */
function setActiveTab(tabId: string, opts: { cycling?: boolean; focus?: boolean } = {}) {
  const tab = workspace.tabs.get(tabId);
  const pane = paneOfTab(tabId);
  if (!tab || !pane) {
    return;
  }
  pane.activeTabId = tabId;
  if (opts.focus === false) {
    return;
  }
  workspace.activePaneId = pane.id;
  if (!opts.cycling) {
    resetTabCycle();
    promoteMru(tabId);
  }
  syncTreeSelection(tab);
}

/**
 * Open a new tab and make it active.
 *
 * Re-opening an id that is already open REPLACES it: the previous tab is disposed and its slot in
 * the strip is reused. It used to be overwritten in the map while its effect scope leaked and a
 * SECOND copy of the id was pushed into `tabOrder`, which is what produced duplicate lit `repeat`
 * keys. Callers that mean "show me this file" should use `files/files.ts`'s `openFileInTab`, which
 * activates the existing tab instead.
 *
 * `preview: true` opens a DISPOSABLE tab (docs/studio/interface/tabs.md): single-clicking through
 * the tree or the palette is browsing, and browsing must not litter, so the next preview open in
 * the same pane takes its slot. It is opt-in rather than the default because only the CALLER knows
 * whether the author was browsing or committing — an author who typed a new file name has
 * committed, and silently discarding that tab on their next click is the one failure a preview tab
 * must never have. {@link promoteTab} records a commitment made after the fact.
 *
 * `paneId` says WHERE, and `focus` says whether the keyboard goes with it. Both default to today's
 * answer — the focused pane, and yes — because "open this document" has always meant "in front of
 * me". They exist because the gestures that mean the opposite are the READS: comparing two
 * documents and following a derivation put it in the pane beside this one and leave the author
 * where they are. The gestures that OPEN something — drill-in, Open to the Side — pass neither: the
 * pane they open into takes the keyboard, because the author asked to go there. A `paneId` no pane
 * carries falls back to the focused pane rather than dropping the open, which is the same answer a
 * stale persisted layout gets everywhere else in this module.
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
 *   paneId?: string;
 *   focus?: boolean;
 *   layout?: JsonLayout | null;
 * }} opts
 * @returns {Tab}
 */
export function openTab(opts: {
  id: string;
  documentPath?: string | null;
  fileHandle?: FileSystemFileHandle | null;
  document: JxMutableNode;
  frontmatter?: FormatFrontmatter;
  sourceFormat?: string | null;
  capabilities?: { modes?: string[] };
  openedFrom?: TabOrigin | null;
  preview?: boolean;
  paneId?: string;
  focus?: boolean;
  layout?: JsonLayout | null;
  /** The text a format-class file was read as (`createTab`'s `source`). */
  source?: string | null;
  /** Why the file did not parse (`createTab`'s `unread`). */
  unread?: string | null;
  /** The mode it opens in, when not its first declared one (`createTab`). */
  canvasMode?: string;
  /**
   * Put a NEW tab in the pane's strip without activating it; a tab already open is left exactly as
   * it is. For a tab that belongs beside the one on screen rather than in front of it: a
   * workspace's home kept within reach of a document of that workspace.
   */
  background?: boolean;
}) {
  if (opts.background === true) {
    const open = workspace.tabs.get(opts.id);
    if (open) {
      return open;
    }
    const tab = createTab({ ...opts, preview: false });
    const pane = (opts.paneId === undefined ? undefined : paneById(opts.paneId)) ?? activePane();
    insertIntoPane(pane, tab.id);
    workspace.tabs.set(tab.id, tab);
    return tab;
  }
  const previous = workspace.tabs.get(opts.id);
  const preview = opts.preview === true && previous?.pinned !== true;
  const tab = createTab({ ...opts, preview });
  const pane = (opts.paneId === undefined ? undefined : paneById(opts.paneId)) ?? activePane();
  let slot: number | undefined;
  if (previous) {
    tab.pinned = previous.pinned;
    disposeTab(previous);
  } else {
    /* A preview open takes the pane's existing preview slot rather than adding a chip beside it —
       but only after the sitting tab has been given the chance to become ineligible.
       `promoteDirtyPreviewTabs` is the gate: an edited preview tab stops being replaceable. It
       reads `doc.dirty`, which is a fact a buffer's armed commit has not established yet, so the
       flush has to come BEFORE the victim is chosen. Choosing first and flushing after — which is
       what this did — ran the gate against the state of half a second ago and then destroyed the
       tab the gate would have saved. */
    if (preview) {
      const sitting = previewTabIn(pane);
      const sittingTab = sitting ? workspace.tabs.get(sitting) : null;
      if (sittingTab) {
        void commitTabBuffers(sittingTab);
      }
      promoteDirtyPreviewTabs();
    }
    const replaced = preview ? previewTabIn(pane) : null;
    if (replaced) {
      slot = pane.tabOrder.indexOf(replaced);
      /* THE EIGHTH WAY OUT OF A MONACO BUFFER, and the only one nobody asked for.
         `services/monaco-buffer.ts` lists seven exits: the disposers flush five, and
         `commitTabBuffers` covers ⌘W and quitting. This is the eighth — the author single-clicked
         another page, so the tab they were typing in is destroyed by a gesture that is not a close
         and shows no dialog. Anything the flush above carried has already promoted this tab out of
         the preview slot, so reaching here means the buffer had nothing of the author's in it.
         The flush is not awaited and cannot be: `openTab` is synchronous, its callers hold the
         `Tab` it returns, and `slot` is computed against the strip as it stands. The dock's body
         write is synchronous and therefore counts; the source view's parse is a format round trip
         and does not. That one resolves into a tab that is already gone and its own `tabIsLive`
         re-check drops it — the correct answer to "write into a destroyed tab", and the reason a
         source buffer is the one case this ordering still cannot rescue. */
      closeTab(replaced);
    }
    insertIntoPane(pane, tab.id, slot);
  }
  workspace.tabs.set(tab.id, tab);
  setActiveTab(tab.id, { focus: opts.focus !== false });
  ensureCollab(tab);
  return tab;
}

/** The pane's one preview tab, or null. */
function previewTabIn(pane: Pane): string | null {
  return pane.tabOrder.find((id) => workspace.tabs.get(id)?.preview === true) ?? null;
}

/**
 * Commit to a tab: it stops being replaceable and starts rendering upright.
 *
 * @param {string} tabId
 */
export function promoteTab(tabId: string) {
  const tab = workspace.tabs.get(tabId);
  if (tab?.preview === true) {
    tab.preview = false;
  }
}

/**
 * Promote every preview tab that now has unsaved changes.
 *
 * An edit is the least ambiguous commitment there is, and the alternative — silently discarding
 * someone's typing because they clicked another file — is the one failure a preview tab must never
 * have. Called from the strip's tracking effect, which already reads every tab's `dirty` flag.
 */
export function promoteDirtyPreviewTabs() {
  for (const [id, tab] of workspace.tabs) {
    if (tab.preview && (tab.doc.dirty || tabHoldsEditBesideDocument(tab))) {
      promoteTab(id);
    }
  }
}

/** The answer to {@link tabHoldsEditBesideDocument}, injected by the module that holds the edit. */
let editBesideDocument: ((tab: Tab) => boolean) | null = null;

/**
 * Register who answers {@link tabHoldsEditBesideDocument}. Injected rather than imported, because
 * the Image editor (`media/image-editor.ts`, studio.md §9.5) reaches the upload and collab layers,
 * every one of which imports this module.
 */
export function setEditBesideDocument(answer: (tab: Tab) => boolean): void {
  editBesideDocument = answer;
}

/**
 * Whether this tab holds unsaved work that is NOT in its document: a media tab's document is a
 * stub, and an image edit is a recipe held beside it, so `tab.doc.dirty` cannot say. Every gate
 * that discards a tab without asking has to ask this too, or a pending crop goes in silence.
 */
export function tabHoldsEditBesideDocument(tab: Tab): boolean {
  return editBesideDocument?.(tab) ?? false;
}

/**
 * Pin or unpin a tab, moving it to the boundary of the pinned prefix so the head of the strip is
 * always exactly the pinned set.
 *
 * @param {string} tabId
 * @param {boolean} pinned
 */
export function setTabPinned(tabId: string, pinned: boolean) {
  const tab = workspace.tabs.get(tabId);
  const pane = paneOfTab(tabId);
  if (!tab || !pane) {
    return;
  }
  tab.pinned = pinned;
  if (pinned) {
    tab.preview = false;
  }
  const without = pane.tabOrder.filter((id) => id !== tabId);
  const boundary = without.filter((id) => workspace.tabs.get(id)?.pinned === true).length;
  pane.tabOrder = [...without.slice(0, boundary), tabId, ...without.slice(boundary)];
}

/**
 * Drag-reorder within a pane. `toIndex` is clamped into the region the tab's pinned state allows,
 * so a drag can never interleave a pinned tab with an unpinned one.
 *
 * @param {string} tabId
 * @param {number} toIndex - The index in the pane's order the tab should end up at
 */
export function moveTab(tabId: string, toIndex: number) {
  const tab = workspace.tabs.get(tabId);
  const pane = paneOfTab(tabId);
  if (!tab || !pane) {
    return;
  }
  pane.tabOrder = reorderWithinPane(pane, tabId, toIndex);
}

/**
 * Where `moveTab` would put `tabId` after stepping past its neighbour along the strip the author
 * sees (the tabs in scope, which is what the strip draws), or `null` when there is no such tab, it
 * is not drawn, or the step leaves it where it is (an end of the strip, or the pinned boundary).
 * `studio-ui-guidelines.md` §8.2's route without a drag for reordering a strip.
 *
 * A hidden tab keeps its slot in `pane.tabOrder`, so stepping one slot in that order could pass a
 * tab nobody sees and leave the strip exactly as it was. The neighbour's own index is the target: a
 * left step lands before it, and a right step (whose removal shifts it one left) lands after it.
 *
 * @param {string | null} tabId
 * @param {-1 | 1} step
 * @returns {number | null} The `toIndex` `moveTab` takes.
 */
export function tabStepTarget(tabId: string | null, step: -1 | 1): number | null {
  const pane = tabId ? paneOfTab(tabId) : undefined;
  if (!tabId || !pane) {
    return null;
  }
  const shown = pane.tabOrder.filter((id) => _tabScope(id));
  const at = shown.indexOf(tabId);
  const neighbour = at === -1 ? undefined : shown[at + step];
  if (neighbour === undefined) {
    return null;
  }
  const target = pane.tabOrder.indexOf(neighbour);
  return reorderWithinPane(pane, tabId, target)[target] === tabId ? target : null;
}

/**
 * Move a tab one slot along its own strip, under the clamp a same-strip drop uses and without
 * promoting a preview tab (only the cross-pane landing does).
 *
 * @param {string | null} tabId
 * @param {-1 | 1} step
 * @returns {boolean} Whether the tab moved.
 */
export function moveTabBy(tabId: string | null, step: -1 | 1): boolean {
  const target = tabStepTarget(tabId, step);
  if (!tabId || target === null) {
    return false;
  }
  moveTab(tabId, target);
  return true;
}

/**
 * The order `pane`'s strip takes when `tabId` moves to `toIndex`, clamped into the region the tab's
 * pinned state allows — the pinned prefix and the unpinned tail never interleave.
 *
 * Extracted from `moveTab` because the cross-pane move needs the SAME clamp: a tab dragged into
 * another pane's strip at index 0 must land after that pane's pinned prefix, not inside it, and
 * duplicating the boundary arithmetic is how the two moves drift apart.
 *
 * @param {Pane} pane
 * @param {string} tabId
 * @param {number} toIndex
 * @returns {string[]} The pane's new `tabOrder`.
 */
function reorderWithinPane(pane: Pane, tabId: string, toIndex: number): string[] {
  const tab = workspace.tabs.get(tabId);
  if (!tab) {
    return pane.tabOrder;
  }
  const without = pane.tabOrder.filter((id) => id !== tabId);
  const boundary = without.filter((id) => workspace.tabs.get(id)?.pinned === true).length;
  const lower = tab.pinned ? 0 : boundary;
  const upper = tab.pinned ? boundary : without.length;
  const at = Math.min(Math.max(toIndex, lower), upper);
  return [...without.slice(0, at), tabId, ...without.slice(at)];
}

/**
 * Report a command-driven tab move through `notify`, one toast replaced by the next move. The
 * position is counted among the tabs the strip draws, the same list {@link tabStepTarget} steps.
 */
function notifyTabMoved(tabId: string) {
  const pane = paneOfTab(tabId);
  if (pane) {
    const shown = pane.tabOrder.filter((id) => _tabScope(id));
    notify.success(`Moved the tab to position ${shown.indexOf(tabId) + 1} of ${shown.length}`, {
      key: "tab-move",
      source: "Tabs",
    });
  }
}

/**
 * Close a tab and dispose its scope. Activates the most recently used remaining tab.
 *
 * @param {string} tabId
 */
export function closeTab(tabId: string) {
  const tab = workspace.tabs.get(tabId);
  if (!tab) {
    return;
  }
  const pane = paneOfTab(tabId);
  const wasActive = pane?.activeTabId === tabId;
  rememberClosedTab(tab);
  // Its unsaved edits go with it, and so does any conflict they were reported in (§6.1).
  noteBufferClosed(tab);
  disposeTab(tab);
  workspace.tabs.delete(tabId);
  // The id comes back when the same file reopens, and it must not come back with Save lit.
  clearTyping(tabId);
  detachTab(tabId);
  workspace.mruOrder = workspace.mruOrder.filter((id) => id !== tabId);
  resetTabCycle();
  // Emptying EITHER pane collapses the grid: a pane with nothing in it is a hole in it, and the
  // Author asked to close a document, not to keep a slot open for one. `detachTab` above has
  // Usually done this already; this is the belt to its braces, and it goes through the same helper
  // So the primary can never be the pane that leaves.
  if (pane && paneIsEmpty(pane)) {
    closePane(pane.id);
  }
  if (!wasActive) {
    return;
  }
  // The MRU list, not the strip order: closing a tab should land you on the one you were in before
  // It, which is almost never the rightmost tab in the strip. `detachTab` has already put the
  // Rightmost there as the safe default, so this only ever improves on it.
  const survivor = activePane();
  const landing = _closeLanding?.(survivor.id) ?? null;
  const next =
    (landing !== null && survivor.tabOrder.includes(landing) ? landing : null) ??
    workspace.mruOrder.find((id) => survivor.tabOrder.includes(id) && _tabScope(id)) ??
    rightmostInScope(survivor);
  if (next) {
    setActiveTab(next);
  } else {
    _emptyFallback?.(survivor.id);
  }
}

/**
 * Close all open tabs, disposing each. Defers reactivity until fully cleared.
 *
 * **Deliberately no gate and no `commitTabBuffers`, unlike `openTab`'s preview replacement and
 * `requestClose` — and that is now a statement about this function's CALLERS rather than a hole.**
 * It is the destructive half of a decision somebody else makes: the only caller in `src/` is the
 * project switch, and `panels/tab-strip.ts`'s `confirmCloseAll` runs both halves of the discipline
 * for it — commit every tab's buffers, then prompt once for the whole set — before the switch
 * begins, because everything the switch does after that point is one-way. Putting either half here
 * would put an `await` and a dialog inside a synchronous teardown that the test harness and
 * `resetStudioState` also call, which is exactly how a reset would start prompting.
 */
export function closeAllTabs() {
  const tabs = [...workspace.tabs.values()];
  workspace.tabs.clear();
  resetPanes();
  workspace.mruOrder = [];
  resetTabCycle();
  for (const tab of tabs) {
    noteBufferClosed(tab);
    disposeTab(tab);
  }
}

/** Back to one empty primary pane — the state the store boots in. */
function resetPanes() {
  workspace.panes = [{ activeTabId: null, derived: null, id: PRIMARY_PANE, tabOrder: [] }];
  workspace.activePaneId = PRIMARY_PANE;
}

// ─── Reopen closed ────────────────────────────────────────────────────────────

/**
 * Record a closing tab so `⌘⇧T` can bring it back.
 *
 * Only file-backed tabs are recorded: a virtual grid tab or an untitled document has nothing to
 * re-read, so offering to reopen it would be a lie.
 *
 * @param {Tab} tab
 */
function rememberClosedTab(tab: Tab) {
  if (!tab.documentPath) {
    return;
  }
  const path = tab.documentPath;
  workspace.closedTabs = [
    { documentPath: path },
    ...workspace.closedTabs.filter((entry) => entry.documentPath !== path),
  ].slice(0, CLOSED_TAB_LIMIT);
}

/**
 * Take the most recently closed document path off the stack.
 *
 * Returns the path rather than opening it: reading and parsing a file belongs to `files/files.ts`,
 * and this module deliberately owns no I/O.
 *
 * @returns {string | undefined}
 */
export function takeClosedTabPath(): string | undefined {
  const [entry] = workspace.closedTabs;
  if (!entry) {
    return undefined;
  }
  workspace.closedTabs = workspace.closedTabs.slice(1);
  return entry.documentPath;
}

// ─── MRU cycling ──────────────────────────────────────────────────────────────

/**
 * Walk the MRU list by `step` and activate what it lands on, without reordering it.
 *
 * @param {number} step - +1 for `⌃Tab`, -1 for `⌃⇧Tab`
 * @returns {string | undefined} The id activated, or undefined with fewer than two tabs
 */
export function cycleTab(step: number): string | undefined {
  if (!_cycleList) {
    // The workspace on screen's tabs: ⌃Tab walks what the strips draw, never into another workspace.
    _cycleList = workspace.mruOrder.filter((id) => workspace.tabs.has(id) && _tabScope(id));
    _cycleIndex = 0;
  }
  const list = _cycleList;
  if (list.length < 2) {
    return undefined;
  }
  _cycleIndex = (((_cycleIndex + step) % list.length) + list.length) % list.length;
  const id = list[_cycleIndex]!;
  setActiveTab(id, { cycling: true });
  return id;
}

/** End a ⌃Tab cycle — the modifier came up, so the tab the author settled on is now the recent one. */
export function endTabCycle() {
  const settled = workspace.activeTabId;
  resetTabCycle();
  if (settled) {
    promoteMru(settled);
  }
}

/**
 * Switch to an existing tab.
 *
 * Activation also points the file tree at the tab's document and promotes it in the MRU list — the
 * strip, the tree and `⌃Tab` all read the same answer to "where am I". With `focus: false` it does
 * none of those: the tab comes to the front of the pane that owns it and the author stays put.
 *
 * @param {string} tabId
 * @param {{ focus?: boolean }} [opts]
 */
export function activateTab(tabId: string, opts: { focus?: boolean } = {}) {
  setActiveTab(tabId, opts);
}

/**
 * Move an already-open tab into a pane, and nothing else.
 *
 * One tab is one document in one pane's strip (§14.1's ownership half), so this is a MOVE: the tab
 * leaves whichever pane held it. Nothing is closed, nothing is activated and the focus does not
 * move — `openFileInTab` decides all three, because only the caller knows whether the author is
 * committing or browsing.
 *
 * Idempotent for a tab already in `paneId`, which is what makes it safe on the follow path.
 *
 * `index` is the slot in `paneId`'s order the tab takes, clamped into the region the tab's pinned
 * state allows — the same clamp `moveTab` applies, so a cross-pane move can never interleave a
 * pinned tab with an unpinned one. Omitted, the tab takes the default slot: inside the pinned
 * prefix if pinned, else at the end. A same-pane move with an index delegates to `moveTab`, so the
 * drag-reorder and the cross-pane move share one clamp rather than two.
 *
 * @param {string} tabId
 * @param {string} paneId
 * @param {number} [index]
 * @returns {Pane | null} The pane it landed in, or null when either id names nothing.
 */
export function moveTabToPane(tabId: string, paneId: string, index?: number): Pane | null {
  const pane = paneById(paneId);
  if (!pane || !workspace.tabs.has(tabId)) {
    return null;
  }
  if (pane.tabOrder.includes(tabId)) {
    if (index !== undefined) {
      pane.tabOrder = reorderWithinPane(pane, tabId, index);
    }
    return pane;
  }
  detachTab(tabId);
  insertIntoPane(pane, tabId, index);
  return pane;
}

/**
 * Re-key a tab after its backing file has been renamed. Preserves all tab state including unsaved
 * changes.
 *
 * @param {string} oldId
 * @param {string} newId
 * @param {string} newDocumentPath
 */
export function renameTab(oldId: string, newId: string, newDocumentPath: string) {
  const tab = workspace.tabs.get(oldId);
  if (!tab) {
    return;
  }
  tab.id = newId;
  tab.documentPath = newDocumentPath;
  if (hasTyping(oldId)) {
    clearTyping(oldId);
    noteTyping(newId);
  }
  workspace.tabs.delete(oldId);
  workspace.tabs.set(newId, tab);
  for (const pane of workspace.panes) {
    pane.tabOrder = pane.tabOrder.map((id) => (id === oldId ? newId : id));
    if (pane.activeTabId === oldId) {
      pane.activeTabId = newId;
    }
  }
  workspace.mruOrder = workspace.mruOrder.map((id) => (id === oldId ? newId : id));
  resetTabCycle();
  rekeyCollab(tab);
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/** What the tab commands need from the rest of Studio. */
export interface TabCommandDeps {
  /**
   * Read a file from disk and show it — `files/files.ts`'s `openFileInTab`. The options are the
   * opener's own: `paneId` names the pane the tab lands in (defaulting to the focused one), and
   * `focus: false` browses without moving the keyboard — the shape session restore and the
   * derivation follow need.
   */
  openFile: (
    path: string,
    opts?: { paneId?: string; focus?: boolean; preview?: boolean },
  ) => void | Promise<void>;
  /**
   * Read a file from disk and show it in a NAMED pane, browsing rather than committing and leaving
   * the keyboard where it is — `files/files.ts`'s `openFileInPane`.
   *
   * Injected for the same reason `openFile` is: this module owns the pane model and deliberately
   * owns no I/O, and `files/files.ts` imports from here.
   */
  openFileInPane: (paneId: string, path: string) => void | Promise<void>;
  /**
   * Take the keyboard into the focused pane. The model's focus is a record; this moves the DOM's.
   * Absent where there is no DOM to move (the CI projection of the command set).
   */
  focusActivePane?: () => void;
}

/**
 * The tab-navigation commands, defined next to the model they drive.
 *
 * They live here rather than in `commands/defaults.ts` because a capability's record belongs beside
 * its implementation: the id, the chord and the `run` are one thing, and splitting them across
 * files is how a second definition site gets born.
 *
 * `⌃Tab` carries two chords on purpose. `chordFromEvent` maps the platform's primary modifier to
 * `mod`, so the SAME physical Ctrl+Tab normalises to `ctrl+tab` on a mac (where ⌘ is `mod` and ⌃
 * stays `ctrl`) and to `mod+tab` everywhere else. Each spelling is unreachable on the other
 * platform, so declaring both binds one gesture rather than two.
 *
 * @param {CommandRegistry} registry
 * @param {TabCommandDeps} deps
 */
export function registerTabCommands(registry: CommandRegistry, deps: TabCommandDeps) {
  registry.registerAll([...tabCommands(deps), ...paneCommands(deps)]);
}

/**
 * The tab command records. Exported for the CI placement/budget checks and for tests.
 *
 * @param {TabCommandDeps} deps
 * @returns {AnyCommand[]}
 */
export function tabCommands(deps: TabCommandDeps): AnyCommand[] {
  /* Cycling walks the workspace on screen's tabs, in either pane, not just the focused one's strip
     (`cycleTab`), so it is available when that workspace has a second tab open. In a workspace
     with no strip that is its home and a view opened beside it: ⌃Tab moves between the two. */
  const twoOrMoreTabs = () => scopedTabCount() > 1;
  return [
    {
      id: "document.nextTab",
      title: "Next Tab",
      category: "Document",
      level: "document",
      keybinding: ["ctrl+tab", "mod+tab"],
      menus: ["palette"],
      group: "2_navigate",
      when: (ctx) => ctx.document.open,
      enablement: twoOrMoreTabs,
      requires: "a second open document in this workspace",
      run: () => {
        cycleTab(1);
      },
    },
    {
      id: "document.previousTab",
      title: "Previous Tab",
      category: "Document",
      level: "document",
      keybinding: ["ctrl+shift+tab", "mod+shift+tab"],
      menus: ["palette"],
      group: "2_navigate",
      when: (ctx) => ctx.document.open,
      enablement: twoOrMoreTabs,
      requires: "a second open document in this workspace",
      run: () => {
        cycleTab(-1);
      },
    },
    {
      args: argsSchema({
        path: stringProperty(
          'Project-relative path of the file to open, e.g. "pages/about.json" or ' +
            '"components/nav-bar.json". It must exist.',
        ),
      }),
      id: "document.open",
      title: "Open Document",
      category: "Document",
      /* PROJECT level, though the namespace says document: the level is what a record acts on, and
         this one acts on the workspace — it adds a tab — from a state where no document is open
         at all. A document-level record would be gated on the one thing it exists to produce. */
      level: "project",
      menus: ["palette"],
      group: "1_file",
      when: (ctx) => ctx.project.open,
      requires: "an open project",
      aiTool: {
        description:
          "Open a project file as the active document; the document tools then operate on it. " +
          "Use it when the user should SEE the page, or for iterative visual refinement after " +
          "creating a page or component.",
        name: "open_document",
        /* The person's own read: `activeTab` is what the tab strip highlights, and `editor.kind` is
           the fact the document-tree tier is gated on. Both are named so the model learns in one
           round whether the tree tools reach the file it opened — a `.csv` lands in the Grid, a
           `.png` in the Media viewer, and neither is an element tree. The `.value` read is module
           state, which a projected `report` may close over (studio-ui-guidelines.md §12.4); `after`
           alone cannot say WHICH document is active. */
        report: ({ after, args }) => {
          const path = stringArg("document.open", args, "path");
          const active = activeTab.value?.documentPath ?? null;
          if (active !== path) {
            return `Opened "${path}", but the active document is ${active === null ? "none" : `"${active}"`}.`;
          }
          const where =
            after.editor.kind === "canvas"
              ? "on the canvas; the document tools now operate on it"
              : `in the ${EDITOR_KIND_LABELS[after.editor.kind]} editor, which is not an element tree the document tools can edit`;
          return `"${path}" is the active document, ${where}.`;
        },
      },
      /* Refuses by THROWING (studio-ui-guidelines.md §12.4's first review rule). `openFileInTab`
         reports a file it cannot open as a Problem and returns normally — the right answer for a
         click in the Files tree, where the toast is in front of the person — so the record has to
         look for the tab itself. The hand tool this replaced read `getTab()` after the open and
         called whatever it found a success, so a missing file left the PREVIOUS document active and
         reported "Switched to". */
      run: async (_ctx, args) => {
        const path = stringArg("document.open", args, "path");
        await deps.openFile(path);
        if (![...workspace.tabs.values()].some((tab) => tab.documentPath === path)) {
          throw new RangeError(
            `command "document.open" argument "path": "${path}" could not be opened — it does ` +
              `not exist, or no editor claims its format. Problems has the reason.`,
          );
        }
      },
    },
    {
      args: argsSchema({
        file: stringProperty(
          'Project-relative path of the file to open in the other pane, e.g. "pages/about.json". ' +
            "It must exist.",
        ),
      }),
      id: "document.openToSide",
      title: "Open to the Side",
      category: "Document",
      /* PROJECT level for the same reason `document.open` is: it adds a tab to the workspace, and
         a second pane may not exist yet — the record mints one. */
      level: "project",
      menus: ["context/file", "palette"],
      group: "1_file",
      when: (ctx) => ctx.project.open,
      requires: "an open project",
      /* No `aiTool`, by studio-ui-guidelines.md §12.4's first deletion rule: chrome — it arranges
         what the person is looking at. No `undo`: opening a tab is not a state the undo stack
         owns. */
      undo: "none",
      /* The non-drag equivalent of dragging a file row onto the other pane's strip (SC 2.5.7): the
         same `receivingPane` the drag resolver uses, so a file tree row and this command can never
         disagree about where "the side" is. The open is a FOLLOW — the pane it lands in takes the
         keyboard, which is what "open to the side" means when the side pane did not exist a moment
         ago. */
      run: async (_ctx, args) => {
        const file = stringArg("document.openToSide", args, "file");
        const target = receivingPane(activePane().id);
        await deps.openFile(file, { paneId: target.id });
        if (![...workspace.tabs.values()].some((tab) => tab.documentPath === file)) {
          /* The open failed (a missing file, or no editor claims the format) and `openFileInTab`
             reported it as a Problem rather than throwing. If the target pane was minted for this
             open and holds nothing, close it — a command that fails must not leave a new empty
             pane behind.

             `target.id !== PRIMARY_PANE` GUARDS it, and the guard is load-bearing rather than
             defensive: `receivingPane` answers PRIMARY when the author is focused on the secondary,
             and an empty primary is a legitimate state on its own (`detachTab`'s "welcome screen
             beside the document" exemption) — not a hole this command minted. `closePane`'s own
             contract reads `PRIMARY_PANE` as "collapse the OTHER pane", so calling it unguarded here
             would close the secondary the author was just looking at, over a refusal about a
             completely different pane. */
          if (paneIsEmpty(target) && target.id !== PRIMARY_PANE) {
            closePane(target.id);
          }
          throw new RangeError(
            `command "document.openToSide" argument "file": "${file}" could not be opened — it ` +
              `does not exist, or no editor claims its format. Problems has the reason.`,
          );
        }
      },
    },
    {
      id: "document.reopenClosed",
      title: "Reopen Closed Document",
      category: "Document",
      level: "document",
      keybinding: "mod+shift+t",
      menus: ["context/tab", "palette"],
      group: "1_file",
      enablement: () => workspace.closedTabs.length > 0,
      requires: "a document closed in this session",
      run: async () => {
        const path = takeClosedTabPath();
        if (path) {
          await deps.openFile(path);
        }
      },
    },
    {
      id: "document.togglePinned",
      title: "Pin / Unpin Document",
      category: "Document",
      level: "document",
      menus: ["context/tab", "palette"],
      group: "1_file",
      when: (ctx) => ctx.document.open,
      requires: "an open document",
      run: () => {
        const id = workspace.activeTabId;
        const tab = id ? workspace.tabs.get(id) : null;
        if (id && tab) {
          setTabPinned(id, !tab.pinned);
        }
      },
    },
    {
      id: "document.moveTabLeft",
      title: "Move Tab Left",
      category: "Document",
      level: "document",
      keybinding: "mod+shift+pageup",
      menus: ["context/tab", "palette"],
      group: "3_arrange",
      when: (ctx) => ctx.document.open,
      enablement: () => tabStepTarget(workspace.activeTabId, -1) !== null,
      requires: "a tab with room to its left in its own group: pinned tabs stay ahead of the rest",
      undo: "none",
      run: () => {
        const id = workspace.activeTabId;
        if (id && moveTabBy(id, -1)) {
          notifyTabMoved(id);
        }
      },
    },
    {
      id: "document.moveTabRight",
      title: "Move Tab Right",
      category: "Document",
      level: "document",
      keybinding: "mod+shift+pagedown",
      menus: ["context/tab", "palette"],
      group: "3_arrange",
      when: (ctx) => ctx.document.open,
      enablement: () => tabStepTarget(workspace.activeTabId, 1) !== null,
      requires: "a tab with room to its right in its own group: pinned tabs stay ahead of the rest",
      undo: "none",
      run: () => {
        const id = workspace.activeTabId;
        if (id && moveTabBy(id, 1)) {
          notifyTabMoved(id);
        }
      },
    },
    {
      args: argsSchema({
        pinned: booleanProperty("True to pin the active document's tab, false to unpin it."),
      }),
      id: "document.setPinned",
      title: "Set Document Pinned",
      category: "Document",
      level: "document",
      menus: ["palette"],
      group: "1_file",
      when: (ctx) => ctx.document.open,
      requires: "an open document",
      run: (_ctx, args) => {
        const id = workspace.activeTabId;
        if (id && workspace.tabs.get(id)) {
          setTabPinned(id, booleanArg("document.setPinned", args, "pinned"));
        }
      },
    },
    {
      id: "document.keepOpen",
      title: "Keep Document Open",
      category: "Document",
      level: "document",
      menus: ["context/tab", "palette"],
      group: "1_file",
      when: (ctx) => ctx.document.open,
      enablement: () => {
        const id = workspace.activeTabId;
        return id !== null && workspace.tabs.get(id)?.preview === true;
      },
      requires: "a preview document — one opened by a single click",
      run: () => {
        const id = workspace.activeTabId;
        if (id) {
          promoteTab(id);
        }
      },
    },
  ];
}

/** The sentences `pane.splitRight` and `pane.unsplit` print, shared with their `paneRows`. */
const SPLIT_REQUIRES = "an open document";
const UNSPLIT_REQUIRES = "a second pane";

/**
 * The pane commands.
 *
 * They live beside the pane model for the same reason the tab commands do, and they are the whole
 * user-facing surface of the pane transport (§18.1): split, focus, unsplit, zoom.
 *
 * `⌘0` and `⌘⌥0` are a PAIR, and they are both bound. `⌘0` was `canvas.zoomReset`, which held it
 * for the one verb of the zoom cluster that also has a button in the floating zoom pod — so the
 * chord was the second way to reach a control that is already on screen, while focusing a pane had
 * no way at all. The zoom keeps its pod button and gives up the key.
 *
 * @param {TabCommandDeps} deps
 * @returns {AnyCommand[]}
 */
export function paneCommands(deps: TabCommandDeps): AnyCommand[] {
  const twoPanes = () => workspace.panes.length > 1;
  return [
    {
      id: "pane.splitRight",
      title: "Split Right",
      category: "View",
      level: "document",
      keybinding: "mod+\\",
      menus: ["context/pane", "context/tab", "palette"],
      group: "5_pane",
      when: (ctx) => ctx.document.open,
      /* One condition, and it is the one the `when` already states: there has to be a document to
         move. The enablement used to ask `canOpenInSecondPane` — whether the tab declared any of
         the six kinds the side pane was allowed to host — and refuse a Design-only page outright.
         Both panes draw a live Canvas now, so the only thing that can refuse a split is having
         nothing to split. */
      enablement: () => workspace.activeTabId !== null,
      // A `requires` string is printed verbatim in every refusal, tooltip and palette row, so it
      // May only promise what a reader will actually see.
      requires: SPLIT_REQUIRES,
      /* Offered in the primary pane's menu only: it moves THAT pane's document to the right, and
         from the secondary it would move the document left under a label that says right
         (studio-ui-guidelines.md §12.1). */
      paneRows: (paneId) =>
        paneId === PRIMARY_PANE && !paneById(paneId)?.derived
          ? [{ disabled: paneById(paneId)?.activeTabId ? null : SPLIT_REQUIRES }]
          : [],
      undo: "none",
      run: () => {
        /* The non-drag equivalent of every drag move (SC 2.5.7): `splitRight` moves the active tab
           to a new pane at the right of the grid, which is what dragging a tab onto the grid's
           right edge does, and `document.openToSide` is its file-tree counterpart. A keyboard-only
           author can reach every arrangement the drag offers. */
        splitRight();
        deps.focusActivePane?.();
      },
    },
    {
      args: argsSchema({
        path: stringProperty("Project-relative path of the document to open beside this one."),
      }),
      id: "pane.compareWith",
      title: "Compare With…",
      category: "View",
      level: "document",
      /* `never`, because no surface can supply its required `path`: the tab menu skips a record whose
         argument it cannot answer, command mode cannot prompt for a free string, and the pane menu
         has no document picker (studio-ui-guidelines.md §12.1). Only `registry.run` reaches it. */
      menus: ["never"],
      group: "5_pane",
      when: (ctx) => ctx.document.open,
      /* This is NOT `pane.derive`, and the distinction is the whole reason both exist. `derive`
         shows a projection OF THIS PANE — its Code, its diff, the same page at another breakpoint —
         and follows it. `compareWith` puts THAT DOCUMENT beside this one and then leaves it alone.
         Collapsing them would give "open a second document in the other pane" two definition sites,
         which is how the shell redesign's two names for it came to disagree in the first place. */
      enablement: () => workspace.activeTabId !== null,
      requires: "an open document",
      undo: "none",
      /* No `aiTool`, by studio-ui-guidelines.md §12.4's first deletion rule: chrome — it arranges
         what the person is looking at. */
      run: async (_ctx, args) => {
        const path = stringArg("pane.compareWith", args, "path");
        const here = activePane();
        const held = here.activeTabId ? workspace.tabs.get(here.activeTabId) : null;
        /* Refused by NAME rather than by `requires`, which is one sentence for the whole command
           and cannot express "in the other pane". Comparing a document with itself is not a
           refusal the enablement can see: it depends on the argument. */
        if (held?.documentPath === path) {
          throw new RangeError(
            `command "pane.compareWith" argument "path": "${path}" is the document this pane is ` +
              `already showing — name a different one`,
          );
        }
        /* Nothing closes, nothing unsplits, and the FOCUS DOES NOT MOVE: comparing is a read.
           {@link receivingPane} rather than `paneBeside`, because the pane beside this one may be a
           LENS — and a lens owns no tab, so the document landed in a `tabOrder` that `tabOfPane`
           hops straight past. Nothing was on screen, nothing was in a strip, and
           `workspace.activeTabId` went on reporting the source. */
        await deps.openFileInPane(receivingPane(here.id).id, path);
      },
    },
    {
      id: "pane.focusPrimary",
      title: "Focus Primary Pane",
      category: "View",
      level: "document",
      keybinding: "mod+0",
      menus: ["palette"],
      group: "5_pane",
      enablement: twoPanes,
      requires: "a split pane grid",
      undo: "none",
      run: () => {
        focusPane(PRIMARY_PANE);
        deps.focusActivePane?.();
      },
    },
    {
      id: "pane.focusSecondary",
      title: "Focus Side Pane",
      category: "View",
      level: "document",
      keybinding: "mod+alt+0",
      menus: ["palette"],
      group: "5_pane",
      enablement: twoPanes,
      requires: "a split pane grid",
      undo: "none",
      run: () => {
        focusPane(SECONDARY_PANE);
        deps.focusActivePane?.();
      },
    },
    {
      id: "pane.unsplit",
      /* "Unsplit" and "a split pane grid" were true while a second pane could only arrive by
         splitting. A derived pane is not a split — nothing moved into it — and it is also the only
         exit a LENS has, so the record has to name what it does rather than what undoes the one
         gesture that used to make it. The id is unchanged: the manifest addresses the id. */
      title: "Close Side Pane",
      category: "View",
      level: "document",
      menus: ["context/pane", "palette"],
      group: "5_pane",
      enablement: twoPanes,
      requires: UNSPLIT_REQUIRES,
      paneRows: () => [{ disabled: twoPanes() ? null : UNSPLIT_REQUIRES }],
      undo: "none",
      run: () => {
        runUnsplit();
        deps.focusActivePane?.();
      },
    },
  ];
}

/**
 * `pane.unsplit`'s subject: **the DERIVED pane when the grid has one**, else the side pane.
 *
 * The subject used to be `activePaneId === PRIMARY ? SECONDARY : activePaneId` — "the pane beside
 * me, unless I am in it" — a complete answer while a second pane could only arrive by splitting and
 * both panes were the same kind of thing. A derived pane is not: it is subordinate to the pane it
 * projects, it is mintable in EITHER direction (derive from the secondary and the PRIMARY becomes
 * the projection), and two new surfaces offer this command as _that pane's own exit_ — the
 * derivation chip's ✕ in `panels/tab-strip.ts` and the `Close Side Pane` row of its own preset
 * menu. Both focus their pane before running, so with a derived PRIMARY the old expression read the
 * focus, saw `PRIMARY`, and closed the pane holding the author's work:
 *
 *     before: primary[pages/index.json]*derived  secondary[scratch.json]  focus=secondary
 *     after:  primary[pages/index.json, scratch.json]                     focus=primary
 *
 * Scanning for the derivation is the same shape `pane-derive.ts`'s `pinnablePane` uses, and for the
 * same reason: a grid holds at most one derived pane, so the answer reads no focus and is therefore
 * the same from the palette, from the chip and from either pane's menu.
 *
 * **One title, two acts, because for every pane that CAN leave the grid they are the same act.**
 * Closing a projection's pane ends the projection. {@link closePane} refuses to remove the PRIMARY
 * — it is `panes[0]`, the id `resolveRegion("pane")` canonicalises onto and nine screenshots crop —
 * so for a derived primary only the second half is available: the derivation is dropped and the
 * pane keeps whatever it owns. Passing `PRIMARY_PANE` to `closePane` would not have done that; it
 * redirects to "collapse the other pane instead", which is how pressing the projection's ✕ closed
 * the author's second pane and left them looking at the projection's document.
 *
 * A LENS owns no tab, so ending its derivation leaves a pane with no subject — §18.1 rule 3 — and
 * the repair for an empty primary is exactly that redirect. That case therefore still collapses,
 * which is right: unsplitting a Code lens should leave you with the document.
 */
function runUnsplit(): void {
  const derived = workspace.panes.find((pane) => pane.derived !== null);
  if (derived?.id === PRIMARY_PANE) {
    derived.derived = null;
    if (!paneIsEmpty(derived)) {
      return;
    }
  }
  /* `SECONDARY_PANE`, flatly, where the fallback used to read
     `activePaneId === PRIMARY ? SECONDARY : activePaneId`. With {@link MAX_PANES} at 2 and both ids
     minted by {@link addPane} from the two constants, `activePaneId` is one of those two and BOTH
     branches of that ternary evaluate to `SECONDARY_PANE` — a choice with one outcome, which no
     test could tell from its opposite. It is a fossil of the pre-derivation subject, described in
     the docstring above; the sentence it belonged to is the one that has to stay. */
  closePane(derived?.id ?? SECONDARY_PANE);
}
