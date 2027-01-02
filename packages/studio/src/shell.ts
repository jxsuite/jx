/// <reference lib="dom" />
/**
 * Shell — the reactive record of Jx Studio's UI _inputs_.
 *
 * Companion to `view.ts`, and the other half of the split that `view.ts` used to straddle:
 *
 * - `view` holds render **outputs** — Monaco instances, the panzoom wrap, observers, DOM refs and
 *   the per-render cleanup arrays. It stays a plain object, because wrapping a live editor instance
 *   and detached DOM nodes in a reactive proxy is an active hazard.
 * - `shell` (here) holds UI **inputs** — which panel each dock shows, whether each dock is open and
 *   how wide, the focused region, the workspace, and the project-level state (source control, the
 *   stylebook selection, the settings tab) that a _document_ must not own.
 *
 * Because this record is reactive, a surface tracks it by reading it: the rail, the left panel and
 * the toolbar all repaint from the effects they already run. The stand-in that preceded this —
 * `onPanelCollapse(fn)` plus an explicit `render()` in every toggle handler — is deleted.
 *
 * **Project-level state does not live on the focused tab.** Git status is a property of the
 * project, not of whichever document happens to be open: sourcing it from `activeTab` meant the
 * rail's Source Control badge vanished when the last tab closed, and two tabs could disagree about
 * the branch. See specs/studio.md and the level × placement matrix.
 */

import { themeTokens } from "@jxsuite/ui/theme";
import { isBoolean, isJsonObject, isNumber, isString } from "@jxsuite/schema/guards";
import { effect, effectScope, pauseTracking, reactive, resetTracking } from "./reactivity";
import { SETTINGS } from "./services/settings/definitions";
import { readStoredSetting, setSetting } from "./services/settings/kernel";
import { loadedMonaco } from "./services/monaco-lazy";
import { applyStartupProfile } from "./services/profile";
import { workspace } from "./workspace/workspace";
import { captureSession, readSession } from "./workspace/session";
import {
  setWorkingLanguage,
  storedWorkingLanguage,
  workingLanguageState,
} from "./i18n/working-language";
import type { PersistedSession } from "./workspace/session";
import {
  argsSchema,
  booleanArg,
  booleanProperty,
  enumArg,
  enumProperty,
} from "./commands/command-args";
import type { EffectScope } from "@vue/reactivity";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import type { LayoutHit } from "./canvas/iframe-protocol";
import type { GitBranchesResult, GitDiffState, GitLogEntry, GitStatusResult } from "./types";
import type { AnyCommand, CommandRegistry } from "./commands/registry";
import {
  DEFAULT_WORKSPACE,
  isWorkspaceId,
  SWITCHER_WORKSPACES,
  WORKSPACE_IDS,
} from "./workspace/workspace-ids";
import type { WorkspaceId } from "./workspace/workspace-ids";
import { DEFAULT_PUBLISH_DESTINATION, DEFAULT_PUBLISH_TAB } from "./publish/publish-ids";
import type { PublishDestination, PublishTab } from "./publish/publish-ids";
import type { PagesDeploymentInfo } from "./publish/pages-service";

/**
 * The three resizable docks around the pane grid: two flanking it, one under it.
 *
 * `"chat"` is not among them: the assistant is the Inspector's fourth TAB, not a dock, so it has no
 * column, no size, no collapse flag and no resize handle of its own — which is the whole claim of
 * §3.1's "no assistant column", that folding it in costs zero additional width. What selects it is
 * {@link INSPECTOR_TAB_IDS}, the same mechanism that selects Content, Style and Logic.
 *
 * `"bottom"` is the one the Bottom dock (§16.3) added. It is a dock like the other two — a collapse
 * flag, a remembered size, a resize handle, a place in every workspace's frame — and the reason
 * `view.toggleBottomDock` had no idempotent setter for two phases is that it was not on this
 * record. It sits under the PANE GRID rather than under the window (§16.3), so opening it never
 * narrows the Navigator or the Inspector.
 */
export type DockId = "left" | "right" | "bottom";

/**
 * The ids of the panels the NAVIGATOR DOCK draws, in REGISTRATION order.
 *
 * This is the DECLARATION `view.setActivity`'s `args` enum is built from, and it is the reason a
 * panel rename fails `scripts/check-shot-contract.ts` in the renaming PR naming both ids instead of
 * silently photographing the wrong panel (Lane 1, `scripts/screenshots/README.md`). `shell.leftTab`
 * stays a `string` because it is also read from persisted state written by an older build — the
 * COMMAND is what refuses an undeclared id, at the one door a caller comes through, and
 * {@link migratePanelId} is what turns a stale stored id into a current one before it gets there.
 *
 * **`"problems"` is not here, and it has no rail button either.** It is hosted in the Bottom dock,
 * so `view.setBottomTab { tab: "problems" }` is the verb that shows it and this enum would be a
 * second, wrong door. That verb is now the ONLY door: the status bar's warning count runs it, and
 * `panel.focus.problems` no longer exists, because the roster it was generated from follows the
 * rail and Problems is off the rail.
 *
 * The records themselves live in `panels/navigator-panels.ts`, one per owning module, and that
 * file's registration order is this one — which is rail order within each level group, with a
 * rail-less record sitting where its module registers it rather than at the end. Languages is the
 * one that makes the difference visible: it is registered with the PROJECT group, beside the panels
 * it belongs with in the palette, and it draws no rail button at all.
 *
 * This list is the same set written down in a module that imports no DOM, because
 * `commands/app-commands.ts` must load the enum in a bare Bun process;
 * `tests/panel-registry.test.ts` asserts the two agree, so the duplicate cannot drift.
 */
export const NAVIGATOR_PANEL_IDS = [
  "site",
  "collections",
  "styles",
  "files",
  "search",
  "i18n",
  "insert",
  "layers",
  "data",
  "packages",
] as const;

export type NavigatorPanelId = (typeof NAVIGATOR_PANEL_IDS)[number];

/**
 * The Navigator panels that exist only as one workspace's preset panel: no rail button, and no
 * frame but that workspace's draws them. Collections is the Content workspace's Navigator (§22.5),
 * and Styles the Styles workspace's (§7.1).
 *
 * The dock record is the WINDOW's, so `leftTab` is persisted whatever workspace wrote it; a window
 * closed in Content stores `collections`. Every workspace's own frame replaces it on entry, but a
 * window with no project open applies no workspace frame, and drew "Collections · project" over a
 * rail that has no Collections button. {@link navigatorPanelOutsideWorkspace} is the guard both of
 * those moments go through. `tests/panel-registry.test.ts` asserts this set is exactly the
 * rail-less panels a preset pins, so it cannot drift from the records.
 */
export const WORKSPACE_ONLY_PANELS: ReadonlySet<NavigatorPanelId> = new Set([
  "collections",
  "styles",
]);

/**
 * The Navigator panel to show when no workspace frame chooses one (boot, and no project open): the
 * stored panel, unless it is {@link WORKSPACE_ONLY_PANELS workspace-only}, in which case the
 * default workspace's own first panel.
 */
export function navigatorPanelOutsideWorkspace(stored: NavigatorPanelId | null): NavigatorPanelId {
  return stored && !WORKSPACE_ONLY_PANELS.has(stored) ? stored : DEFAULT_PANEL_ID;
}

/**
 * Panel ids a previous build persisted, and what they are called now.
 *
 * Three renames, each fixing a name that described a mechanism rather than a task: `blocks` was an
 * insert palette, `head` was an HTML element, `imports` was the verb and not the thing. A stored
 * value is the one place those old strings can still arrive from, so they are translated once, on
 * read, and then never again — there is no alias in the registry and no branch in the rail.
 */
const RENAMED_PANEL_IDS = new Map<string, NavigatorPanelId>([
  ["blocks", "insert"],
  /* Not a rename either — a MOVE. The Page panel is the Inspector's first tab now (§6), so the
     Navigator has no panel of that name; a stored `page` (or the `head` it was before that) reopens
     the Navigator on the Site panel, the Design workspace's own default, rather than on nothing. */
  ["head", "site"],
  ["page", "site"],
  ["imports", "packages"],
  /* A move out of the Navigator altogether: Source Control is the Publish workspace's Review
     changes and Branches now (§5.5, §22.8), so the Navigator has no panel of that name. A stored
     `git` reopens on the Site panel, the Design workspace's own default, rather than on nothing. */
  ["git", "site"],
  /* Not a rename — a MERGE. The State editor is part of the Data panel now (§5.6), so a
     stored `leftTab: "state"` names a real place and lands on it, rather than returning `null` and
     booting into the default the way `problems` does. Defining a value and watching it resolve are
     one task; they were two panels. */
  ["state", "data"],
]);

/**
 * The panel the Navigator wakes up on when nothing usable is stored: the Site panel, the project by
 * route (§5.7), because a fresh project is opened to find a page rather than to edit one.
 */
export const DEFAULT_PANEL_ID: NavigatorPanelId = "site";

/**
 * Narrow an id arriving from a `string`-typed roster, or throw naming where it came from.
 *
 * The lock on the door {@link NAVIGATOR_PANEL_IDS} describes, in one place so the rail and the
 * `panel.focus.*` dispatcher cannot disagree about what an undeclared id means. Both receive their
 * id from `PanelRecord.id`, which is deliberately a `string` — the registry hosts the Bottom dock's
 * panels too, and their ids are {@link BOTTOM_TAB_IDS}.
 *
 * It throws rather than returning null because `tests/panel-registry.test.ts` asserts the enum and
 * the registry agree, so a failure here means the two have drifted — and the symptom of the last
 * drift was a control that silently did nothing.
 */
export function requireNavigatorPanelId(value: string, source: string): NavigatorPanelId {
  // `find` hands back the DECLARED id, typed as one, which is the same string the caller sent.
  const id = NAVIGATOR_PANEL_IDS.find((candidate) => candidate === value);
  if (id === undefined) {
    throw new Error(`${source}: "${value}" is not a declared Navigator panel id.`);
  }
  return id;
}

/**
 * Translate a stored panel id into a current one, or `null` when it names nothing.
 *
 * `null` rather than a default, so the caller decides: the boot path falls back to
 * {@link DEFAULT_PANEL_ID}, and a test can tell "I stored junk" from "I stored `layers`".
 *
 * `"problems"` is the one id that returns `null` because it MOVED rather than because it was junk:
 * a build from before Problems moved to the Bottom dock (§16.3) could persist `leftTab:
 * "problems"`, and the Navigator can no longer show it. There is no alias to add — Problems is not
 * a Navigator panel under any name — so the shell boots into {@link DEFAULT_PANEL_ID} and the
 * Bottom dock keeps its own `bottomTab`, which already defaults to Problems. This is exactly the
 * wedge this function exists to prevent.
 */
export function migratePanelId(stored: JsonValue | undefined): NavigatorPanelId | null {
  if (!isString(stored)) {
    return null;
  }
  const renamed = RENAMED_PANEL_IDS.get(stored);
  if (renamed) {
    return renamed;
  }
  return NAVIGATOR_PANEL_IDS.find((id) => id === stored) ?? null;
}

/**
 * The Inspector's LEAF ids, in strip order — every view the dock can show, and the values
 * `view.setRightTab` accepts (§6).
 *
 * The strip draws three tabs, **Page · Element · Assistant**, and five leaves sit under them:
 * `page`, then Element's three views (`properties` = Content, `style` = Style, `events` = Logic)
 * behind a sub-switch, then `assistant`. The leaves stay addressable one by one because they are
 * what scripts, chords and shots name — `view.setRightTab { tab: "style" }` shows Element with
 * Style chosen — and a strip of three that addressed only itself would make Style unreachable by
 * name. `commands/defaults.ts`'s `INSPECTOR_TABS` carries the titles and the strip grouping (a
 * module with no state and no DOM, so the CI checks can load it); `tests/right-panel.test.ts`
 * asserts the two agree, the same way `tests/panel-registry.test.ts` does for the rail.
 */
export const INSPECTOR_TAB_IDS = ["page", "properties", "style", "events", "assistant"] as const;

export type InspectorTabId = (typeof INSPECTOR_TAB_IDS)[number];

/**
 * The leaf the Inspector falls back to — Page, the strip's first tab, which is what the dock shows
 * when nothing is selected (§6: an undeclared stored id coerces to Page).
 */
export const DEFAULT_INSPECTOR_TAB: InspectorTabId = "page";

/** The Element tab's three leaves, in sub-switch order. */
export const ELEMENT_TAB_IDS = ["properties", "style", "events"] as const;

export type ElementTabId = (typeof ELEMENT_TAB_IDS)[number];

/** The Element leaf the strip lands on when the selection first arrives and none was used yet. */
export const DEFAULT_ELEMENT_TAB: ElementTabId = "properties";

/** Whether a leaf is one of the Element tab's three views. */
export function isElementTabId(value: unknown): value is ElementTabId {
  const ids: readonly string[] = ELEMENT_TAB_IDS;
  return typeof value === "string" && ids.includes(value);
}

/** Whether a string is a declared Inspector tab id. */
export function isInspectorTabId(value: unknown): value is InspectorTabId {
  const ids: readonly string[] = INSPECTOR_TAB_IDS;
  return typeof value === "string" && ids.includes(value);
}

/**
 * The Bottom dock's tab ids, in strip order — §16.3: three tabs, under the documented cap of four.
 *
 * **Deploy is not a tab.** `scripts/check-chrome-budget.ts` caps a dock at four tabs, and the shell
 * redesign's feedback phase resolved that candidate explicitly: **Deploy folds into Activity**,
 * because a deploy IS a long operation with a log, and giving it its own tab would have bought a
 * strip item to say what Activity already says.
 *
 * Declared here, beside {@link NAVIGATOR_PANEL_IDS} and {@link INSPECTOR_TAB_IDS} and for the same
 * reason: `view.setBottomTab`'s `args` enum is built from it, and `commands/app-commands.ts` must
 * load that enum in a bare Bun process, which it could not do from a module that renders lit
 * templates. `panels/bottom-dock.ts` builds its strip from this list and
 * `tests/bottom-dock.test.ts` asserts the two agree, exactly as the rail's do.
 */
export const BOTTOM_TAB_IDS = ["problems", "logic", "activity"] as const;

export type BottomTabId = (typeof BOTTOM_TAB_IDS)[number];

/** The tab the Bottom dock opens on. Problems, because that is the one it opens itself for. */
export const DEFAULT_BOTTOM_TAB: BottomTabId = "problems";

/** Whether a string is a declared Bottom dock tab id. */
export function isBottomTabId(value: unknown): value is BottomTabId {
  const ids: readonly string[] = BOTTOM_TAB_IDS;
  return typeof value === "string" && ids.includes(value);
}

/** The Studio chrome's themes — the `data-theme` stamp on `<html>` (studio-ui-guidelines.md §1.1). */
export const CHROME_THEMES = ["light", "dark"] as const;

export type ChromeTheme = (typeof CHROME_THEMES)[number];

/** Which shell region currently owns keyboard focus (`focus.region` in the command context). */
export type FocusRegion = "rail" | "navigator" | "pane" | "inspector" | "dock" | "status";

/**
 * Open/closed plus size, per dock. Persisted together under one storage key.
 *
 * `size` and not `width`: the Bottom dock resizes on the other axis, so the field is measured along
 * whichever axis its dock's handle drags — px across for the two side docks, px tall for the bottom
 * one. {@link DOCK_CSS_VAR} names the custom property each one is projected onto, and that is where
 * the axis is stated in a place CSS can read.
 */
export interface DockState {
  collapsed: boolean;
  size: number;
}

/* One row of `git log`, as the Source Control panel's History tab renders it: the platform's own
   `gitLog` row, re-exported so the panels reading shell state keep one import. */
export type { GitLogEntry } from "./types";

/** Source control — project level, one copy, independent of which document is focused. */
export interface ShellGit {
  status: GitStatusResult | null;
  branches: GitBranchesResult | null;
  commitMessage: string;
  loading: boolean;
  /** A pull is running: the Command Bar's button spins, and a second one is refused. */
  pulling: boolean;
  error: string | null;
  diffState: GitDiffState | null;
  /**
   * Bumped whenever the working tree may have moved under an open comparison.
   *
   * A comparison is two texts read once, so nothing about it notices a save. That was invisible
   * while the artboards merely drew two documents; with change marks on them, the tint and the
   * count go stale the moment the author edits the file they are reviewing — and a review loop
   * whose marks lie is worse than one with no marks. This is the one input both holders of a
   * comparison watch: the panel's `diffState` re-reads, and a Diff lens's memo re-issues.
   */
  rev: number;
  logEntries: GitLogEntry[] | null;
  /** Epoch ms of the last successful refresh, or null when never refreshed. */
  lastUpdated: number | null;
}

/**
 * What the Publish workspace is showing (studio.md §22.8): which sub-tab, and which destination its
 * Review changes and the quick publish dialog offer. Project level, like the repository both
 * describe, and reset with it, so the next project opens on Review changes rather than on the last
 * project's Branches.
 */
export interface ShellPublish {
  tab: PublishTab;
  destination: PublishDestination;
  /** Whether the quick publish panel is showing, which the chevron that opens it says. */
  quickOpen: boolean;
  /** What the host said about the connected project's deployments, and for which Pages project. */
  deploys: {
    state: "idle" | "loading" | "loaded" | "failed";
    rows: PagesDeploymentInfo[];
    error: string;
    project: string;
  };
  /** The last build check, and the change set it was run against (`publish/publish-changes.ts`). */
  build: { state: "idle" | "running" | "passed" | "failed"; text: string; for: string };
  /** The pull request Send for review last opened; `number` 0 for none. */
  review: { number: number; url: string };
  /**
   * The change Review changes shows in its centre, by path, as the author last picked it, or null
   * for "the first one". A pick that stops being a change falls back to the first rather than
   * leaving the centre empty (`selectedReviewItem` in `publish/review-changes.ts`).
   */
  selected: string | null;
}

/** The stylebook catalogue's selection and filters — project level, like the styles they edit. */
export interface ShellStylebook {
  selection: string | null;
  /**
   * The custom property the Variables view is pointed at (`--accent`), chosen from the Outline's
   * variable rows, or `null`. Which LIST the Outline draws is not stored here: it follows the view
   * the pane is in (Elements or Variables), so the two can never disagree.
   */
  variable: string | null;
  /**
   * The view the Styles workspace's home is in: Variables (`tokens`, the first visit's view, which
   * is the most common reason to come here) or Elements (`stylebook`). Written whenever
   * `project.json` is shown in one of the two, so the next visit, and Back from Code, return to the
   * view the author was last in. Code is never the home: it is a view opened beside it.
   */
  view: "stylebook" | "tokens";
  filter: string;
  customizedOnly: boolean;
}

/**
 * What a workspace does to the frame when it is entered (`docs/studio/interface.md`, "Workspaces").
 *
 * A preset is applied on EVERY entry and is not a lock (`specs/studio.md` §22.3). Entering a
 * workspace draws the rail only where the rail has something to offer (Design), and opens or
 * collapses the Navigator and the Inspector for the work the workspace is for; the dock toggles
 * keep working inside it, and the next entry applies the preset again. The one thing carried from
 * visit to visit is which Navigator panel a workspace that names none was showing, so Design comes
 * back on the panel it was left on rather than on Styles' Outline.
 *
 * It replaces the four named layouts (Write · Design · Build · Ship) that preceded it. A layout was
 * a tuple of panels with no job attached; a workspace owns its tabs, so switching to one changes
 * WHAT is on screen, not only where the docks are.
 */
export interface WorkspacePreset {
  id: WorkspaceId;
  /** Whether the rail column is drawn at all. It has no toggle of its own, so this is a class. */
  rail: boolean;
  /**
   * The Navigator on entry: open or collapsed, and on which panel. `panel` is applied on EVERY
   * entry; `initial` is the panel a workspace that remembers its own opens on when it has nothing
   * to remember yet — Design's Site panel (§22.3: "the Site panel, or the last Design panel").
   */
  navigator: { open: boolean; panel?: NavigatorPanelId; initial?: NavigatorPanelId };
  /**
   * The Inspector: open or collapsed on entry, and the tab it selects when one is named. The tab is
   * per-document state, so naming it costs no other document anything.
   *
   * `whileWriting` draws it over a collapsed `open` while the active tab is a document written on
   * the canvas ({@link WorkspaceDeps.writingOnCanvas}): Content's entries are edited on the canvas,
   * where element selection and the Inspector apply, and its Library and forms are not; Styles'
   * Elements view selects element defaults on its canvas, and its Variables and Code views do not.
   */
  inspector: { open: boolean; tab?: InspectorTabId; whileWriting?: boolean };
  /**
   * Whether each pane draws its document tab strip. Design and Content do: they are where several
   * documents are open at once. Media, Styles and Publish draw their home surface alone, and what
   * they open beside it (a media file, a comparison, `project.json` as Code) is left through the
   * pane context bar's Back control (`workspace/workspace-back.ts`), so no strip is needed to get
   * back. Projected as {@link TAB_STRIP_HIDDEN_ATTR} on `#app`.
   */
  tabStrip: boolean;
}

/**
 * The six presets.
 *
 * - **Design** draws the rail and both side docks: the canvas, its outline and its inspector.
 * - **Content** opens the Navigator on the Collections panel and collapses the Inspector, drawing
 *   it while an entry is being written on the canvas.
 * - **Media** and **Publish** collapse both side docks: each one's home is a surface that lays
 *   itself out (the media grid, the change list).
 * - **Styles** opens the Navigator on the Styles panel (variables, element defaults and color
 *   schemes), and the Inspector on its Style tab only while the Elements view is on screen: that
 *   view selects an element default on a canvas, and the Inspector is where it is styled. Variables
 *   is edited in the view itself, and Code has no canvas, so both leave the pane its width.
 * - **Settings** collapses both side docks, as Media and Publish do: its home is the settings
 *   editor, whose section list is its own navigator.
 *
 * Only Design and Content draw a tab strip; the other four draw their home surface alone.
 */
export const WORKSPACE_PRESETS: Readonly<Record<WorkspaceId, WorkspacePreset>> = {
  content: {
    id: "content",
    inspector: { open: false, whileWriting: true },
    navigator: { open: true, panel: "collections" },
    rail: false,
    tabStrip: true,
  },
  design: {
    id: "design",
    inspector: { open: true },
    navigator: { initial: "site", open: true },
    rail: true,
    tabStrip: true,
  },
  media: {
    id: "media",
    inspector: { open: false },
    navigator: { open: false },
    rail: false,
    tabStrip: false,
  },
  publish: {
    id: "publish",
    inspector: { open: false },
    navigator: { open: false },
    rail: false,
    tabStrip: false,
  },
  settings: {
    id: "settings",
    inspector: { open: false },
    navigator: { open: false },
    rail: false,
    tabStrip: false,
  },
  styles: {
    id: "styles",
    inspector: { open: false, tab: "style", whileWriting: true },
    navigator: { open: true, panel: "styles" },
    rail: false,
    tabStrip: false,
  },
};

export interface ShellState {
  /** Which panel the Navigator dock shows. One of {@link NAVIGATOR_PANEL_IDS}. */
  leftTab: string;
  /**
   * Which tab the Bottom dock shows. One of {@link BOTTOM_TAB_IDS}.
   *
   * A `string` for the same reason `leftTab` is: it is also read back from persisted state, and the
   * COMMAND (`view.setBottomTab`) is what refuses an undeclared id, at the one door callers use.
   */
  bottomTab: string;
  /** The Studio chrome's theme. One of {@link CHROME_THEMES}. */
  theme: ChromeTheme;
  docks: Record<DockId, DockState>;
  /**
   * Which side docks the active workspace's frame hides. Session state, never persisted: it is the
   * workspace's choice and not the author's, so it is projected as an attribute on `#app`
   * ({@link FRAME_HIDDEN_ATTR}) and leaves {@link DockState.collapsed} alone, and the dock returns
   * at the size and in the state the author left it. Written by {@link applyFrame} on a workspace
   * entry and by the `whileWriting` reflow; cleared when the author reveals the dock.
   */
  frameHidden: Record<FrameDockId, boolean>;
  /** The window's width in CSS px, which a browser's zoom shrinks. Session state. */
  windowWidth: number;
  /**
   * The side dock that keeps its place when the window cannot hold both: the one the author last
   * opened or resized. Session state. See {@link yieldsToWindow}.
   */
  dockPriority: FrameDockId;
  /**
   * Where the splitter sits between two panes, as the primary's share of the grid — [0.2, 0.8].
   *
   * On `shell` rather than on `workspace` because it is pure LAYOUT: it names no tab, no document
   * and no pane identity, and it is remembered with the dock widths because it is the same kind of
   * thing. Read only when `workspace.panes.length > 1`, so a value restored with no split open is
   * inert rather than wrong.
   */
  paneSplit: number;
  focusRegion: FocusRegion;
  /**
   * The region the person last pressed in, typed in or moved the keyboard to: where F6 steps from
   * (§13.4). Apart from {@link focusRegion}, which a press hands back to the pane so the element
   * chords are live again.
   */
  lastUsedRegion: FocusRegion;
  /**
   * The workspace on screen — the top bar's selected tab, and the filter every pane's tab strip
   * applies. Written by {@link enterWorkspace} alone. Persisted per project root.
   */
  workspace: WorkspaceId;
  /**
   * Layout chrome the author clicked, or `null`: a header, a footer, anything contributed by the
   * layout file. It is deliberately NOT a document selection: the node is not in the open page at
   * all, so the properties panel shows the read-only layout panel (with "Open Layout →") instead of
   * the element inspector. See {@link setLayoutSelection}.
   */
  layoutSelection: LayoutHit | null;
  stylebook: ShellStylebook;
  git: ShellGit;
  publish: ShellPublish;
}

export const DOCK_STORAGE_KEY = "jx-studio-panel-widths";

/**
 * The per-project record's key prefix — one namespaced record per project root (§14.8).
 *
 * Namespaced because a workspace and its session are THIS project's: two projects sharing a key
 * means opening the second silently rewrites the first.
 *
 * Dock geometry stays in {@link DOCK_STORAGE_KEY}, which is read at module scope, before any
 * project root exists. It is workspace state — `resetProjectShell()` has always kept it across a
 * project switch for that reason — and moving it here would mean the shell could not lay itself out
 * until a project opened.
 */
const PROJECT_STORAGE_PREFIX = "jx-studio-project::";

/**
 * The chrome theme Studio wakes up in.
 *
 * `styles/tokens.css` carries the kit's DARK values as its hex fallbacks, so the first paint has a
 * theme before this module evaluates; the default here has to agree with them or the shell
 * flashes.
 */
const DEFAULT_THEME: ChromeTheme = "dark";

/** Whether a string is one of the declared {@link CHROME_THEMES}. */
export function isChromeTheme(value: unknown): value is ChromeTheme {
  const themes: readonly string[] = CHROME_THEMES;
  return typeof value === "string" && themes.includes(value);
}

/** Read the persisted theme, falling back to {@link DEFAULT_THEME} on an absent/unknown value. */
function readPersistedTheme(): ChromeTheme {
  const stored = readStoredSetting(SETTINGS.theme);
  return isChromeTheme(stored) ? stored : DEFAULT_THEME;
}

export const DOCK_IDS: DockId[] = ["left", "right", "bottom"];

/**
 * First-run docks.
 *
 * The two side docks open, because the shell's whole point is that it says where you are. The
 * Bottom dock CLOSED, because it is the one dock whose contents are usually empty: a Problems list
 * with nothing in it and an Activity log with nothing running would spend 220px of the canvas — the
 * one region §16.3 says must never disappear — to say "nothing has gone wrong". ⌘J opens it, the
 * status bar says when it has something to show, and nothing opens it for you.
 */
const DOCK_DEFAULTS: Record<DockId, DockState> = {
  bottom: { collapsed: true, size: 220 },
  left: { collapsed: false, size: 240 },
  right: { collapsed: false, size: 280 },
};

/** The size a dock returns to when its handle is double-clicked. */
export const DOCK_DEFAULT_SIZES: Record<DockId, number> = {
  bottom: DOCK_DEFAULTS.bottom.size,
  left: DOCK_DEFAULTS.left.size,
  right: DOCK_DEFAULTS.right.size,
};

/**
 * The custom property each dock's size is projected onto — and where its axis is written down.
 *
 * `--panel-w-*` feeds `grid-template-columns`, `--dock-h-bottom` feeds `grid-template-rows`. Both
 * carry a declared fallback in `styles/tokens.css`, because an unset custom property inside a
 * `grid-template-*` shorthand invalidates the WHOLE declaration at computed-value time and the
 * shell would paint with no grid at all for the frame before the effect first runs.
 */
const DOCK_CSS_VAR: Record<DockId, string> = {
  bottom: "--dock-h-bottom",
  left: "--panel-w-left",
  right: "--panel-w-right",
};

const DOCK_ATTR: Record<DockId, string> = {
  bottom: "data-bottom-collapsed",
  left: "data-left-collapsed",
  right: "data-right-collapsed",
};

/** The two docks a workspace's frame can hide. The Bottom dock is the author's alone. */
export type FrameDockId = "left" | "right";

/**
 * The `#app` attribute a workspace's frame sets to hide a side dock, which leaves the record alone.
 * `styles/shell-frame.json` owns what it means.
 */
const FRAME_HIDDEN_ATTR: Record<FrameDockId, string> = {
  left: "data-nav-hidden",
  right: "data-insp-hidden",
};

/**
 * The persisted shell record. Absent keys keep the declared default.
 *
 * `leftTab` rides in the same record as the dock geometry because it is remembered for the same
 * reason and by the same writer — one key, one shape, one `JSON.stringify`. The shell redesign
 * planned to replace the whole thing with a per-project session record (§14.8 now holds the
 * session); until then, adding a second localStorage key would recreate the two-writer bug this
 * record was consolidated to fix.
 */
interface PersistedDocks {
  left?: number;
  right?: number;
  bottom?: number;
  leftCollapsed?: boolean;
  rightCollapsed?: boolean;
  bottomCollapsed?: boolean;
  /** The Navigator panel last shown. Migrated through {@link migratePanelId} on read. */
  leftTab?: string;
  /** The Bottom dock tab last shown. Checked by {@link isBottomTabId} on read. */
  bottomTab?: string;
  /** The pane splitter's position. Clamped on READ — see {@link clampPaneSplit}. */
  paneSplit?: number;
}

/** An even split — what the grid opens on, and what a double-click on the splitter restores. */
export const DEFAULT_PANE_SPLIT = 0.5;

/**
 * The supported range for {@link ShellState.paneSplit}, and the ONE place it is written down.
 *
 * It was written three times — the read clamp, the write clamp, and the drag's own bounds — which
 * is three chances to disagree about one number. The surface now hands the same two values to
 * `jx-split` as its `min` and `max`, so the element, the writer and the reader all bound the split
 * alike, and a splitter can no longer report a position the store would refuse to keep.
 */
export const PANE_SPLIT_MIN = 0.2;
export const PANE_SPLIT_MAX = 0.8;

/**
 * Coerce a stored split into the supported range.
 *
 * Clamped here, at the READ, rather than at the drag site: the drag already refuses to leave the
 * range, so the only way a bad value arrives is a corrupt or hand-edited record — and that is the
 * one caller that has to be defended.
 */
function clampPaneSplit(value: JsonValue | undefined): number {
  return isNumber(value) && value >= PANE_SPLIT_MIN && value <= PANE_SPLIT_MAX
    ? value
    : DEFAULT_PANE_SPLIT;
}

/** Move the splitter. Clamped, and the one writer every control routes through. */
export function setPaneSplit(value: number): void {
  shell.paneSplit = Math.min(PANE_SPLIT_MAX, Math.max(PANE_SPLIT_MIN, value));
}

/**
 * Read the persisted dock record, tolerating absent/corrupt storage.
 *
 * What comes back is the parsed JSON object rather than a {@link PersistedDocks}: that interface is
 * what {@link persistDocks} WRITES, and a stored record is untrusted input, so every member is
 * checked where it is read.
 */
function readPersistedDocks(): JsonObject {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DOCK_STORAGE_KEY) || "{}");
    return isJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** One state per dock, in {@link DOCK_IDS} order, each built by `make`. */
function perDock(make: (id: DockId) => DockState): Record<DockId, DockState> {
  return { left: make("left"), right: make("right"), bottom: make("bottom") };
}

function freshGit(): ShellGit {
  return {
    branches: null,
    commitMessage: "",
    diffState: null,
    error: null,
    lastUpdated: null,
    loading: false,
    logEntries: null,
    pulling: false,
    rev: 0,
    status: null,
  };
}

function freshPublish(): ShellPublish {
  return {
    build: { for: "", state: "idle", text: "" },
    deploys: { error: "", project: "", rows: [], state: "idle" },
    destination: DEFAULT_PUBLISH_DESTINATION,
    quickOpen: false,
    review: { number: 0, url: "" },
    selected: null,
    tab: DEFAULT_PUBLISH_TAB,
  };
}

/** The view the Styles workspace opens on until the author picks another: Variables. */
export const DEFAULT_STYLES_HOME_VIEW: ShellStylebook["view"] = "tokens";

function freshStylebook(): ShellStylebook {
  return {
    customizedOnly: false,
    filter: "",
    selection: null,
    variable: null,
    view: DEFAULT_STYLES_HOME_VIEW,
  };
}

/**
 * Build the whole record — nested collections complete — before it is handed to `reactive()`.
 *
 * Assembling it this way is not style: writing into a nested plain object AFTER the proxy exists
 * goes through the raw target and skips every effect depending on it.
 */
function createShellState(): ShellState {
  const saved = readPersistedDocks();
  const docks = perDock((id) => {
    const width = saved[id];
    const collapsed = saved[`${id}Collapsed`];
    return {
      // A stored `false` has to REOPEN a dock, so this cannot be the usual
      // `if (saved.x) { collapse() }` shape — that silently pins a dock shut forever for
      // Everyone who ever closed it once.
      collapsed: isBoolean(collapsed) ? collapsed : DOCK_DEFAULTS[id].collapsed,
      size: isNumber(width) && width > 0 ? width : DOCK_DEFAULTS[id].size,
    };
  });
  return {
    bottomTab: isBottomTabId(saved.bottomTab) ? saved.bottomTab : DEFAULT_BOTTOM_TAB,
    docks,
    focusRegion: "pane",
    lastUsedRegion: "pane",
    frameHidden: { left: false, right: false },
    windowWidth: windowWidth(),
    dockPriority: "left",
    paneSplit: clampPaneSplit(saved.paneSplit),
    git: freshGit(),
    publish: freshPublish(),
    layoutSelection: null,
    leftTab: navigatorPanelOutsideWorkspace(migratePanelId(saved.leftTab)),
    stylebook: freshStylebook(),
    theme: readPersistedTheme(),
    workspace: DEFAULT_WORKSPACE,
  };
}

/*
 * The startup profile is applied HERE, above the first read of persisted state.
 *
 * `?profile=fresh` has to mean "the app woke up with nothing", and this module's `createShellState()`
 * is the earliest `localStorage.getItem` in the import graph — every other read is inside a function
 * and therefore runs after module evaluation. Clearing storage a statement later would restore the
 * dock widths from a profile that claims not to have any.
 */
applyStartupProfile();

/**
 * Storage keys a retired surface used to write, removed on boot so a stale preference never
 * outlives the control that set it.
 *
 * `jx-studio-doc-header-expanded` was the Document Header card's fold-to-bar preference. Edit draws
 * no card any more (studio.md §4.2), so nothing reads the key and nothing should be left holding
 * it.
 */
export const RETIRED_STORAGE_KEYS: readonly string[] = ["jx-studio-doc-header-expanded"];

/** Drop every {@link RETIRED_STORAGE_KEYS} entry, tolerating unavailable storage. Never throws. */
export function forgetRetiredStorage(): void {
  try {
    for (const key of RETIRED_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // Storage blocked or unavailable: there is nothing stored to forget.
  }
}

forgetRetiredStorage();

/*
 * SAFETY: `reactive()` returns a deep proxy carrying its target's own members, and ShellState holds
 * no refs for `UnwrapNestedRefs` to unwrap, so the proxy IS a ShellState. The type argument is
 * pinned to `object` because `UnwrapNestedRefs<ShellState>` recurses through `LayoutHit` and the
 * git result shapes deeply enough for tsc to give up (TS2589). The proxy is deep either way — only
 * the type computation is short-circuited. Same reason `tabs/tab.ts` casts its own reactive tree.
 */
export const shell = reactive<object>(createShellState()) as ShellState;

/**
 * Write the whole dock record in one shot.
 *
 * One writer, one shape. The predecessor had two: `persistWidths()` wrote a fresh `{left,right,…}`
 * to this key while `applyPanelCollapse()` read-merge-wrote the collapse booleans into it, so
 * dragging any handle wiped all of them.
 */
export function persistDocks(): void {
  try {
    localStorage.setItem(
      DOCK_STORAGE_KEY,
      JSON.stringify({
        bottom: shell.docks.bottom.size,
        bottomCollapsed: shell.docks.bottom.collapsed,
        bottomTab: shell.bottomTab,
        left: shell.docks.left.size,
        leftCollapsed: shell.docks.left.collapsed,
        leftTab: shell.leftTab,
        paneSplit: shell.paneSplit,
        right: shell.docks.right.size,
        rightCollapsed: shell.docks.right.collapsed,
      } satisfies PersistedDocks),
    );
  } catch {
    // Storage full or unavailable — the layout is still applied, just not remembered.
  }
}

// ─── The project's record: its workspace, and its session ────────────────────

/**
 * What a project's namespaced record holds: the workspace it was left in, the session, and the
 * working language.
 *
 * A record written by a build that had named layouts also carries `layouts` and `activeLayout`.
 * Neither is read, and the next write drops them: the layouts they name were replaced by the
 * workspaces, and there is nothing in them a workspace could adopt.
 */
interface PersistedProject {
  workspace?: WorkspaceId;
  /**
   * The working language (studio.md §20.6), a tag as the author chose it; `""` (or absent, in a
   * record an older build wrote) for every language. Kept here because it is the same kind of fact
   * as the workspace: how this author works on this project, and nobody else's business.
   */
  workingLanguage?: string;
  /**
   * §14.8's session — open documents per pane, the active one, and each one's view settings. A
   * session this boot has not read yet is carried over as the stored JSON it was.
   */
  session?: PersistedSession | JsonValue | undefined;
}

/** The project whose workspace is loaded, or `undefined` before the first sync. */
let _workspaceRoot: string | null | undefined;

/**
 * The Navigator panel each workspace whose preset names none was last showing, in this window. Not
 * persisted: it is a convenience between two visits, and the preset is the statement of what a
 * workspace looks like on entry.
 */
let _panels: Partial<Record<WorkspaceId, string>> = {};

/**
 * The workspace on screen before the one that is, in this window, or `null` before the first
 * switch. Not persisted, for the reason {@link _panels} is not. Project Settings' **Close** returns
 * here (`settings/settings-workspace.ts`), because Settings is visited from somewhere rather than
 * worked in, and the top bar has no tab to say where that was.
 */
let _previous: WorkspaceId | null = null;

/** The workspace entered before the one on screen, or `null` when there was none this session. */
export function previousWorkspace(): WorkspaceId | null {
  return _previous;
}

/** The raw record for `root`, or `{}` for absent, corrupt or hand-edited storage. */
function rawPersistedProject(root: string | null): JsonObject {
  if (!root) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(`${PROJECT_STORAGE_PREFIX}${root}`) || "{}",
    );
    return isJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The workspace `root` was last left in: a missing, stale or unknown id (a layout id from the build
 * that had named layouts, a workspace a later build renamed, a hand edit) is
 * {@link DEFAULT_WORKSPACE}. Never throws: a stale record must not be the reason a project cannot
 * open.
 *
 * The open sequence asks for it again AFTER restoring the session (`files/files.ts`), because
 * restoring activates tabs and activating a tab enters that tab's workspace: a project left in
 * Media, whose home tab is not a document the session records, would otherwise reopen in Design.
 */
export function persistedWorkspace(root: string | null): WorkspaceId {
  const stored = rawPersistedProject(root).workspace;
  return isWorkspaceId(stored) ? stored : DEFAULT_WORKSPACE;
}

/**
 * The session `root` was last left in, or `null` when there is none to restore.
 *
 * Separate from {@link syncProjectWorkspace} because the two are read at different moments: the
 * workspace loads reactively the instant the project root changes, and the session is read once, by
 * the open sequence, at the point where it would otherwise open the home page.
 */
export function persistedSession(root: string | null): PersistedSession | null {
  return readSession(rawPersistedProject(root).session);
}

/**
 * The project whose session has been READ, and may therefore be overwritten.
 *
 * Without this the feature ate itself. Opening a project sets `workspace.projectRoot`, which fires
 * the persist effect below while the workspace is still empty — so `captureSession()` returned
 * `{panes: []}` and wrote it over the record the open sequence was about to read, three lines
 * later. The stored session was always destroyed a moment before it was wanted.
 *
 * So a session is only written for a root that has already been restored from. Until then the
 * stored one is carried forward verbatim, and a project that fails halfway through opening leaves
 * the record it could not use intact.
 */
let _sessionRoot: string | null = null;

/** Declare that `root`'s session has been read, so this window may now write over it. */
export function markSessionRestored(root: string | null): void {
  _sessionRoot = root;
}

/**
 * Write the session on the way out — the moment the whole feature exists for.
 *
 * The effect above tracks the session's SHAPE. The view settings ride along on the next shape
 * change, so a zoom or a breakpoint chosen after the last tab was opened would otherwise be the one
 * thing a relaunch forgot. `beforeunload` cannot await, and this does not need to: one synchronous
 * `localStorage` write.
 */
export function flushSession(): void {
  persistProjectShell();
}

/**
 * Write the project's namespaced record. One key, one writer, one shape.
 *
 * The dock record's two-writer bug (`persistWidths` vs `applyPanelCollapse`, both on
 * {@link DOCK_STORAGE_KEY}) is the reason this is a single function that serialises the whole
 * record rather than a merge at each call site.
 */
export function persistProjectShell(): void {
  const root = workspace.projectRoot;
  if (!root) {
    return;
  }
  try {
    localStorage.setItem(
      `${PROJECT_STORAGE_PREFIX}${root}`,
      JSON.stringify({
        // Only for a project whose session has been read — see {@link markSessionRestored}.
        session: root === _sessionRoot ? captureSession() : rawPersistedProject(root).session,
        workingLanguage: workingLanguageState.stored,
        workspace: shell.workspace,
      } satisfies PersistedProject),
    );
  } catch {
    // Storage full or unavailable — the arrangement is applied, just not remembered.
  }
}

/**
 * Load the workspace belonging to `root`. Idempotent per root, so the effect can call it freely.
 *
 * The id is read by {@link persistedWorkspace}, so a stale one opens the project in
 * {@link DEFAULT_WORKSPACE} and loading never throws.
 *
 * Opening a project ENTERS its workspace, so the workspace's preset is applied here too. The dock
 * record is the window's rather than the project's, and without this a project closed while Media
 * had collapsed both side docks left the next project's Design frame collapsed. The rail follows
 * `shell.workspace` on its own, through {@link applyDockLayout}. No preset is applied for `null`
 * (no project open): there is no workspace on screen to lay out.
 */
export function syncProjectWorkspace(root: string | null): void {
  if (root === _workspaceRoot) {
    return;
  }
  _workspaceRoot = root;
  _panels = {};
  _previous = null;
  shell.workspace = persistedWorkspace(root);
  setWorkingLanguage(storedWorkingLanguage(rawPersistedProject(root).workingLanguage));
  if (root === null) {
    /* No frame to apply, but the Navigator is still on screen beside the rail: a panel only the
       closed project's workspace drew (Collections, left in Content) is not this window's to show. */
    shell.leftTab = navigatorPanelOutsideWorkspace(migratePanelId(shell.leftTab));
    return;
  }
  /* Untracked: this runs inside the shell's project-root effect, which must depend on the root
     alone and not on the panel and docks the preset reads and writes. */
  pauseTracking();
  try {
    applyFrame(shell.workspace);
    persistDocks();
  } finally {
    resetTracking();
  }
}

/** What entering a workspace needs from the Inspector, whose tab lives on the active document. */
export interface WorkspaceDeps {
  setInspectorTab: (tab: InspectorTabId) => void;
  /**
   * Whether the active tab is a document being written on the canvas, which is what draws a
   * `whileWriting` Inspector ({@link WorkspacePreset.inspector}). Injected by
   * `workspace/workspace-switch.ts`, which owns the rule that reads a tab; absent, it is `false`.
   */
  writingOnCanvas?: () => boolean;
}

/** Whether a workspace's preset draws its Inspector, given whether a document is being written. */
export function presetInspectorOpen(id: WorkspaceId, writing: boolean): boolean {
  const { inspector } = WORKSPACE_PRESETS[id];
  return inspector.open || (inspector.whileWriting === true && writing);
}

/** Lay a workspace's preset out: the Navigator's panel, both side docks and the Inspector's tab. */
function applyFrame(id: WorkspaceId, deps?: WorkspaceDeps): void {
  const preset = WORKSPACE_PRESETS[id];
  const panel = migratePanelId(
    preset.navigator.panel ?? _panels[id] ?? preset.navigator.initial ?? shell.leftTab,
  );
  if (panel) {
    shell.leftTab = panel;
  }
  shell.frameHidden.left = !preset.navigator.open;
  shell.frameHidden.right = !presetInspectorOpen(id, deps?.writingOnCanvas?.() === true);
  if (preset.inspector.tab && deps) {
    deps.setInspectorTab(preset.inspector.tab);
  }
}

/**
 * Enter a workspace: lay its frame out by its {@link WORKSPACE_PRESETS} preset, which every entry
 * applies afresh (`specs/studio.md` §22.3).
 *
 * This is the frame half of a switch and the one writer of `shell.workspace`. Which TAB is on
 * screen is the other half, and it is not this module's: `workspace/workspace-switch.ts` activates
 * the workspace's tab, and activating any tab enters that tab's workspace through here.
 *
 * Re-entering the workspace already showing changes nothing, so the verb is idempotent and a dock
 * the author just toggled is not put back.
 *
 * @returns Whether the workspace changed.
 */
export function enterWorkspace(id: WorkspaceId, deps?: WorkspaceDeps): boolean {
  if (shell.workspace === id) {
    return false;
  }
  if (!WORKSPACE_PRESETS[shell.workspace].navigator.panel) {
    _panels[shell.workspace] = shell.leftTab;
  }
  _previous = shell.workspace;
  shell.workspace = id;
  applyFrame(id, deps);
  persistDocks();
  persistProjectShell();
  return true;
}

/**
 * The Monaco theme that goes with a chrome theme.
 *
 * Monaco paints its own chrome from its own registry and cannot read a CSS custom property, so it
 * is the one surface in the app the chrome theme does not reach. Both editors used to be created
 * with a literal `"vs-dark"`, which is how a light Studio kept a black code view in the middle of
 * it. `"vs"` is Monaco's stock light theme — the counterpart of the `"vs-dark"` already in use, not
 * a new palette to maintain.
 */
export function monacoTheme(theme: ChromeTheme = shell.theme): string {
  return theme === "light" ? "vs" : "vs-dark";
}

/**
 * The kit's mono stack as the string Monaco's `fontFamily` option takes. Monaco measures glyphs
 * from the family it is given and cannot resolve a `var()`, so every editor is created with this.
 */
export const MONACO_FONT_FAMILY = String(themeTokens["--jx-font-mono"]);

/**
 * Project the theme record onto the document and onto Monaco.
 *
 * The predecessor was a raw `document.querySelector(...)?.setAttribute(...)` inside the automation
 * hook — a presentation poke no user could make and no surface could read back. It is a shell input
 * like the docks, so it lives on the record and is applied by the same effect.
 *
 * `setTheme` is global to Monaco and repaints every live editor, so an open code view follows the
 * switch rather than waiting to be remounted. It goes through {@link loadedMonaco} — never
 * `loadMonaco()` — because a theme change must not be the thing that pulls 12.6 MB of editor into a
 * session that has not opened one. With no editor loaded there is nothing to repaint, and the
 * `theme:` option each mount passes reads the record when it eventually happens.
 *
 * **The `data-theme` stamp is now the ONLY channel, and that is the removal rather than a
 * simplification of it.** There were two: this stamp, and a `color` attribute on the `sp-theme`
 * element the frame was wrapped in. Two writers meant a theme could half-apply — `color="light"`
 * over a colour fragment Spectrum had never been given adopted no palette at all, so the setting
 * moved the backdrop and nothing else, which is how Light once shipped as a switch that did
 * nothing. The kit declares every colour as a `light-dark()` pair on `:root` and reads the scheme
 * off this attribute, so the stamp now paints the whole chrome and there is no second thing to
 * forget.
 */
export function applyChromeTheme(): void {
  document.documentElement.dataset.theme = shell.theme;
  loadedMonaco()?.editor.setTheme(monacoTheme());
}

const FRAME_DOCK_IDS: readonly FrameDockId[] = ["left", "right"];

/** The narrowest pane worth drawing beside both side docks. */
export const PANE_ROOM = 320;

/** The rail's column (`styles/shell-frame.json`). */
export const RAIL_WIDTH = 56;

/** The window's width, or no limit where there is no window to measure. */
function windowWidth(): number {
  return globalThis.innerWidth || Number.POSITIVE_INFINITY;
}

/** Whether the author and the workspace both want a side dock drawn. */
function wantsDock(dock: FrameDockId): boolean {
  return !shell.docks[dock].collapsed && !shell.frameHidden[dock];
}

/**
 * Whether a side dock steps aside because the window is too narrow for both and a pane between
 * them. Derived on every read and never written to the record, so both docks return with the room.
 */
function yieldsToWindow(dock: FrameDockId): boolean {
  if (dock === shell.dockPriority || !wantsDock("left") || !wantsDock("right")) {
    return false;
  }
  const rail = WORKSPACE_PRESETS[shell.workspace].rail ? RAIL_WIDTH : 0;
  const wanted = rail + shell.docks.left.size + shell.docks.right.size + PANE_ROOM;
  return wanted > shell.windowWidth;
}

/**
 * Whether a dock is drawn: neither collapsed by the author, hidden by the workspace's frame nor
 * squeezed out by a narrow window. Every reader of "is this dock open" asks here, never at the
 * record alone.
 */
export function isDockOpen(dock: DockId): boolean {
  if (dock === "bottom") {
    return !shell.docks.bottom.collapsed;
  }
  return wantsDock(dock) && !yieldsToWindow(dock);
}

/**
 * Hide or show a side dock on the workspace's behalf. The record is not written, so the author's
 * collapse and size survive the workspace.
 */
export function setFrameHidden(dock: FrameDockId, hidden: boolean): void {
  shell.frameHidden[dock] = hidden;
}

/**
 * The `#app` attribute that takes the rail column out of the grid. `styles/shell-frame.json` owns
 * what it means; the rail has no toggle and no size, so it is an attribute and never a dock.
 */
export const RAIL_HIDDEN_ATTR = "data-rail-hidden";

/**
 * The `#app` attribute that takes every pane's tab strip out of the grid, in a workspace whose
 * preset draws none ({@link WorkspacePreset.tabStrip}). `styles/shell-frame.json` owns what it
 * means; the strips stay mounted underneath, so returning to Design repaints nothing.
 */
export const TAB_STRIP_HIDDEN_ATTR = "data-tabs-hidden";

/** Whether the workspace on screen draws pane tab strips. */
export function workspaceDrawsTabStrip(id: WorkspaceId = shell.workspace): boolean {
  return WORKSPACE_PRESETS[id].tabStrip;
}

/**
 * Project the dock record onto the shell grid: collapse attributes on #app, sizes as CSS vars, and
 * the active workspace's rail and tab strips.
 */
export function applyDockLayout(): void {
  const root = document.documentElement;
  for (const id of DOCK_IDS) {
    root.style.setProperty(DOCK_CSS_VAR[id], `${shell.docks[id].size}px`);
  }
  const app = document.querySelector("#app");
  if (!app) {
    return;
  }
  for (const id of DOCK_IDS) {
    app.toggleAttribute(DOCK_ATTR[id], shell.docks[id].collapsed);
  }
  for (const id of FRAME_DOCK_IDS) {
    app.toggleAttribute(FRAME_HIDDEN_ATTR[id], shell.frameHidden[id] || yieldsToWindow(id));
  }
  app.toggleAttribute(RAIL_HIDDEN_ATTR, !WORKSPACE_PRESETS[shell.workspace].rail);
  app.toggleAttribute(TAB_STRIP_HIDDEN_ATTR, !WORKSPACE_PRESETS[shell.workspace].tabStrip);
}

let _scope: EffectScope | null = null;

/**
 * A surface that lives and dies with the shell but is drawn somewhere else.
 *
 * The Bottom dock is the first: it is a DOCK — projected onto the grid by this module's own record
 * and effect — but it renders lit templates over the panel registry, and a direct import here would
 * be a cycle (`shell → bottom-dock → shell`) that `oxlint`'s `import/no-cycle` refuses and that
 * would drag the panel registry into every bare-Bun process that reads the command enums.
 *
 * So the dependency points one way: the surface's own module registers itself, and this module
 * knows only that something wants to be mounted when the shell is.
 */
export interface ShellSurface {
  mount: () => void;
  unmount: () => void;
}

const _surfaces: ShellSurface[] = [];

/**
 * Attach a surface to the shell's lifecycle. Idempotent per object.
 *
 * Called at module scope by the surface itself, so importing it is enough — the same bargain
 * `ui/panel-resize.ts` makes, minus its unguarded `document` read at import time.
 */
export function registerShellSurface(surface: ShellSurface): void {
  if (!_surfaces.includes(surface)) {
    _surfaces.push(surface);
  }
}

/** Forget every registered surface. Tests only. */
export function resetShellSurfaces(): void {
  _surfaces.length = 0;
}

/**
 * Start the one effect that keeps the DOM in step with the dock record. Idempotent.
 *
 * Nothing else applies the grid: a caller flips `shell.docks.right.collapsed` and the layout
 * follows, whether the flip came from a click, the automation runner or the boot-time restore.
 */
export function mountShell(): void {
  if (_scope) {
    return;
  }
  // The six shell hosts are bare `<div id>`s in index.html, so they cannot stamp their own region
  // The way a panel or an overlay slot does. One table, applied once the tree exists.
  // The Bottom dock mounts from here rather than from the bootstrap because it is a DOCK: it is
  // Projected onto the grid by the same record and the same effect as the other two, and a second
  // Mounting site would be a second place the shell's own layout is decided. Every surface's own
  // Mount is idempotent and inert when its host is absent — the desktop shell and the tests both
  // Boot partial trees.
  for (const surface of _surfaces) {
    surface.mount();
  }
  shell.windowWidth = windowWidth();
  globalThis.addEventListener("resize", measureWindow);
  _scope = effectScope();
  _scope.run(() => {
    effect(() => {
      applyDockLayout();
    });
    effect(() => {
      applyChromeTheme();
    });
    // The workspace belongs to a project, and the project root is reactive: opening one loads its
    // Record with no boot-order hook to forget. `resetProjectShell()` runs while the OLD root is
    // Still set — it is the closing half of a switch — which is why the load cannot live there.
    effect(() => {
      syncProjectWorkspace(workspace.projectRoot);
    });
    /*
     * §14.8's session, written whenever its SHAPE changes.
     *
     * The reads below are the tracking list: which panes exist, what is in each strip and in what
     * order, which tab is active, and where the keyboard is. Every one of them is a deliberate act
     * by the author, and there are few enough of them per session that a `localStorage` write each
     * time costs nothing measurable.
     *
     * Per-tab view settings are captured at write time rather than tracked. Zoom moves on every
     * wheel tick, and an effect that persisted the record sixty times a second to remember a scale
     * would be a worse bug than forgetting the scale — so a mode change or a new tab carries the
     * zoom along with it, and `flushSession()` on the way out catches the rest.
     */
    effect(() => {
      const root = workspace.projectRoot;
      void workspace.activePaneId;
      for (const pane of workspace.panes) {
        void pane.id;
        void pane.activeTabId;
        void pane.tabOrder.join("\u0000");
      }
      if (root) {
        persistProjectShell();
      }
    });
    /*
     * A layout selection names an element of the canvas it was clicked in, so it goes when another
     * document comes forward. Left standing, the Inspector described the previous page's layout.
     */
    let shownTab = workspace.activeTabId;
    effect(() => {
      const { activeTabId } = workspace;
      if (activeTabId !== shownTab) {
        shownTab = activeTabId;
        shell.layoutSelection = null;
      }
    });
  });
}

function measureWindow(): void {
  shell.windowWidth = windowWidth();
}

export function unmountShell(): void {
  globalThis.removeEventListener("resize", measureWindow);
  _scope?.stop();
  _scope = null;
  for (const surface of _surfaces) {
    surface.unmount();
  }
}

/**
 * Open or close a dock, and remember it.
 *
 * There is no cross-dock coupling left to write here. The predecessor had to keep "assistant open,
 * inspector collapsed" unreachable by hand, because the assistant was a fifth column sharing the
 * inspector's cell; a TAB cannot be in that state by construction — collapsing the Inspector dock
 * hides whichever of its four tabs was selected, assistant included.
 */
export function setDockCollapsed(dock: DockId, collapsed: boolean): void {
  // Revealing a dock the workspace's frame hides is the author overriding the frame.
  if (!collapsed && dock !== "bottom") {
    shell.frameHidden[dock] = false;
    shell.dockPriority = dock;
  }
  if (shell.docks[dock].collapsed === collapsed) {
    persistDocks();
    return;
  }
  shell.docks[dock].collapsed = collapsed;
  persistDocks();
}

/** Flip a dock's open state, and remember it. */
export function toggleDock(dock: DockId): void {
  setDockCollapsed(dock, isDockOpen(dock));
}

/** Resize a dock. Persisting is the caller's call — a drag persists once, on release. */
export function setDockSize(dock: DockId, size: number): void {
  if (dock !== "bottom") {
    shell.dockPriority = dock;
  }
  shell.docks[dock].size = size;
}

/**
 * Reveal a Navigator panel: select it, make sure the dock is open, and remember both.
 *
 * `persistDocks()` is called unconditionally rather than relying on `setDockCollapsed` — that only
 * writes when the collapse flag actually changed, so re-picking a panel in an already-open dock
 * would have been forgotten.
 *
 * **The parameter is a {@link NavigatorPanelId}, not a `string`, and that is the whole guard.**
 * `shell.leftTab` stays a `string` because it is read back from state an older build persisted —
 * {@link migratePanelId} is what turns one of those into a current id. A LIVE caller is a different
 * question, and it was answered wrong: the Outline's empty state called this with `"blocks"` for
 * three phases after `blocks` became `insert`, so "Add an element" put the Navigator into
 * `unknownPanel`'s dead state (`panels/left-panel.ts`). The rename shipped a migration for the read
 * path and nothing for the write path, and no test could see it because a string is a string. This
 * signature makes that class of bug a type error at the call site.
 */
export function setActivityTab(tab: NavigatorPanelId): void {
  shell.leftTab = tab;
  setDockCollapsed("left", false);
  persistDocks();
}

/**
 * Reveal a Bottom dock tab: select it, make sure the dock is open, and remember both.
 *
 * The Navigator's {@link setActivityTab} shape, for the same reason — "show me the Activity log"
 * means the log is on screen when it returns, not that a tab is selected inside a closed dock.
 */
export function setBottomTab(tab: string): void {
  shell.bottomTab = tab;
  setDockCollapsed("bottom", false);
  persistDocks();
}

/** Set the chrome theme, apply it, and remember it. */
export function setChromeTheme(theme: ChromeTheme): void {
  if (shell.theme === theme) {
    return;
  }
  shell.theme = theme;
  setSetting(SETTINGS.theme, theme);
}

/**
 * Toggle-focus semantics for the rail: re-picking the panel that is already showing closes the dock
 * instead of reselecting it.
 */
export function toggleActivityTab(tab: NavigatorPanelId): void {
  if (tab === shell.leftTab && isDockOpen("left")) {
    setDockCollapsed("left", true);
    return;
  }
  setActivityTab(tab);
}

/**
 * Adopt (or clear) a layout-chrome selection reported by the canvas.
 *
 * The canvas host calls this on a `layoutHit`, and clears it (`null`) whenever an ordinary document
 * node is selected — the two are mutually exclusive, and only one panel can be right at a time. It
 * exists as a function rather than a bare assignment so the one writer has a name: the field spent
 * a long release cycle with a reader (the properties panel's layout panel) and no writer at all,
 * which is why clicking a header did nothing.
 */
export function setLayoutSelection(selection: LayoutHit | null): void {
  shell.layoutSelection = selection;
}

/**
 * Drop everything scoped to the project being closed.
 *
 * Source control, the stylebook selection and the settings tab all describe _a_ project; carrying
 * them into the next one showed the previous repository's branch, file count and "last updated"
 * time under the new project's name. Docks and the active rail panel are deliberately kept: they
 * describe the window, not the project. The workspace is the project's, and the next
 * {@link syncProjectWorkspace} reads it from that project's own record.
 */
export function resetProjectShell(): void {
  Object.assign(shell.git, freshGit());
  Object.assign(shell.publish, freshPublish());
  Object.assign(shell.stylebook, freshStylebook());
  shell.layoutSelection = null;
  // …and which project's session may be written, so the one being opened cannot be overwritten
  // Before it has been read.
  _sessionRoot = null;
  // Forget which project's workspace is loaded, so the next `syncProjectWorkspace()` reloads even
  // If the same root is opened again.
  _workspaceRoot = undefined;
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/** What the shell's view verbs need that this module does not own. */
export interface ShellCommandDeps {
  /**
   * Show an Inspector tab. Writes the ACTIVE TAB's `session.ui.rightTab`, which is per-document
   * session state this module deliberately does not reach into (`shell` is workspace state, and the
   * split is the whole point of the file).
   */
  setInspectorTab: (tab: InspectorTabId) => void;
  /**
   * Which Inspector tab is showing right now.
   *
   * Only `view.setAssistant { open: false }` needs it, and it needs it to stay idempotent: "the
   * assistant is not showing" is a state, not a delta, so the verb steps off the Assistant tab and
   * leaves any OTHER tab exactly where it was. Without the read it would have to guess, and a
   * screenshot that closed the assistant would silently also lose your Style tab.
   */
  inspectorTab: () => InspectorTabId;
  /**
   * The tab the strip rests on when nothing chose one: Page with nothing selected, otherwise the
   * Element leaf last used (`specs/studio.md` §6). `view.setAssistant { open: false }` steps onto
   * it, so closing the Assistant with a node selected shows that node rather than the document.
   * Injected because the selection and the remembered leaf are per-document session state; absent
   * (the CI projection), it is {@link DEFAULT_INSPECTOR_TAB}.
   */
  restingInspectorTab?: () => InspectorTabId;
  /** Called after a ⌘1–5 switch, so the keyboard is not left on the page body. */
  afterWorkspaceSwitch?: (region: "pane") => void;
  /**
   * Whether a dock tab's panel record is currently available — its own `when` holding.
   *
   * INJECTED rather than imported for the reason the rest of this object exists: `shell` is
   * workspace state and must not reach into the panel registry, which reaches back. It is here
   * because `panel.focus.<id>` composes the record's own `when` and these two enum setters did not,
   * so one surface answered two ways. `view.setActivity { tab: "i18n" }` succeeded against a panel
   * whose `when` is false in a monolingual project, wrote `shell.leftTab = "i18n"`, un-collapsed
   * the dock and PERSISTED it — after which the Navigator drew "No Navigator panel is registered as
   * 'i18n'", a sentence that is false: it is registered, it is gated off. Defaults to available so
   * a caller with no registry (the CI projection) is unaffected.
   */
  panelAvailable?: (id: string) => boolean;
  /**
   * Show a workspace: enter it AND put its tabs on screen (its most recent tab, or its home).
   *
   * Injected for the reason the Inspector writers are: opening a workspace's home reaches the
   * Library, the settings document and the pane model, none of which this module may import. Absent
   * (the CI projection, a test with no panes), the verb enters the workspace's frame and nothing
   * else, which is still the state the argument names.
   */
  showWorkspace?: (id: WorkspaceId) => void;
}

/** Run {@link ShellCommandDeps.showWorkspace}, or enter the frame alone when none was handed in. */
function showWorkspace(id: WorkspaceId, deps: ShellCommandDeps): void {
  if (deps.showWorkspace) {
    deps.showWorkspace(id);
    return;
  }
  enterWorkspace(id, deps);
}

/** The Navigator dock hosts a panel — the precondition its own verbs share. */
const projectOpen = (ctx: { project: { open: boolean } }) => ctx.project.open;

/**
 * The shell's view verbs: idempotent SETTERS, never toggles.
 *
 * §13.5's idempotence rule is the whole shape of this list. `view.toggleAssistant` names a _delta_
 * against state the caller cannot observe, so flipping the assistant's default silently inverted 18
 * screenshots and an agent calling it is guessing; `view.setAssistant { open: false }` means the
 * same thing whichever way the default points. The rail's own click handler keeps its
 * toggle-to-collapse behaviour ({@link toggleActivityTab}) because a human CAN see which panel is
 * open — that is a gesture, not an API.
 *
 * The `args` enums are the highest-value declaration here: `view.setActivity`'s `tab` is exactly
 * {@link NAVIGATOR_PANEL_IDS}, so renaming a panel turns every stale manifest step red naming both
 * ids, in the PR that renamed it (Lane 1, `scripts/screenshots/README.md`).
 *
 * @param {ShellCommandDeps} deps
 * @returns {AnyCommand[]}
 */
export function shellViewCommands(deps: ShellCommandDeps): AnyCommand[] {
  return [
    {
      args: argsSchema({
        tab: enumProperty(NAVIGATOR_PANEL_IDS, "Which Navigator panel to show."),
      }),
      category: "View",
      id: "view.setActivity",
      level: "application",
      menus: ["commandbar/overflow", "palette"],
      group: "4_docks",
      requires: "an open project",
      when: projectOpen,
      /* No `aiTool`: application-level, which `register()` refuses to project — an application verb
         acts on the editor, which the model cannot see (`studio-ui-guidelines.md` §12.4,
         chrome). */
      run: (_ctx, args) => {
        const tab = enumArg("view.setActivity", args, "tab", NAVIGATOR_PANEL_IDS);
        // The record's own `when`, asked here because `enablement` cannot see an argument — the
        // Same shape `pane.derive` uses to refuse a preset the document cannot support.
        if (deps.panelAvailable && !deps.panelAvailable(tab)) {
          throw new RangeError(
            `command "view.setActivity" argument "tab": "${tab}" names a panel that is registered but not ` +
              `available right now, so showing it would persist a Navigator tab nothing can draw`,
          );
        }
        setActivityTab(tab);
      },
      title: "Show Navigator Panel",
    },
    {
      args: argsSchema({
        tab: enumProperty(INSPECTOR_TAB_IDS, "Which Inspector tab to show."),
      }),
      category: "View",
      id: "view.setRightTab",
      level: "document",
      menus: ["palette"],
      group: "4_docks",
      requires: "an open document",
      when: (ctx) => ctx.document.open,
      run: (_ctx, args) => {
        deps.setInspectorTab(enumArg("view.setRightTab", args, "tab", INSPECTOR_TAB_IDS));
      },
      title: "Show Inspector Tab",
    },
    {
      args: argsSchema({
        open: booleanProperty("True to show the Navigator dock, false to collapse it."),
      }),
      category: "View",
      // The idempotent half of `toggleActivityTab`. A shot that wants the Navigator CLOSED used to
      // Say `view.toggleActivity { tab: "layers" }` — re-pick the open panel and the dock
      // Collapses — which only means "closed" if you already know it was open.
      id: "view.setNavigator",
      level: "application",
      menus: ["palette"],
      group: "4_docks",
      run: (_ctx, args) => {
        setDockCollapsed("left", !booleanArg("view.setNavigator", args, "open"));
      },
      title: "Show Navigator Dock",
    },
    {
      args: argsSchema({
        open: booleanProperty("True to show the Inspector dock, false to collapse it."),
      }),
      category: "View",
      id: "view.setRightPanel",
      level: "application",
      menus: ["palette"],
      group: "4_docks",
      run: (_ctx, args) => {
        setDockCollapsed("right", !booleanArg("view.setRightPanel", args, "open"));
      },
      title: "Show Inspector Dock",
    },
    {
      args: argsSchema({
        open: booleanProperty("True to show the Bottom dock, false to collapse it."),
      }),
      category: "View",
      // The idempotent half of `view.toggleBottomDock`, and the reason the toggle can exist at all:
      // `tests/app-commands.test.ts` fails any `toggle*` id with no `set*` beside it, and this one
      // Has been listed as HANDOFF debt since the shell redesign's registry phase because the
      // Dock was not on the `shell` record.
      // It is now, so this is a two-line `run` rather than the special case ⌘J used to need.
      id: "view.setBottomDock",
      level: "application",
      menus: ["palette"],
      group: "4_docks",
      run: (_ctx, args) => {
        setDockCollapsed("bottom", !booleanArg("view.setBottomDock", args, "open"));
      },
      title: "Show Bottom Dock",
    },
    {
      // ⌘J. A gesture, not an API: a human presses it while looking at the dock, which is the
      // Exemption §13.5's idempotence rule grants a toggle whose state the presser can SEE. A
      // Script says `view.setBottomDock { open }` instead, and the test beside the registry
      // Enforces the pair.
      category: "View",
      id: "view.toggleBottomDock",
      keybinding: "mod+j",
      level: "application",
      menus: ["commandbar/overflow", "palette"],
      group: "4_docks",
      run: () => {
        toggleDock("bottom");
      },
      title: "Toggle Bottom Dock",
    },
    {
      args: argsSchema({
        tab: enumProperty(BOTTOM_TAB_IDS, "Which Bottom dock tab to show."),
      }),
      category: "View",
      id: "view.setBottomTab",
      level: "application",
      menus: ["palette"],
      group: "4_docks",
      /* No `aiTool`: application-level chrome, refused at registration
         (`studio-ui-guidelines.md` §12.4). */
      run: (_ctx, args) => {
        const tab = enumArg("view.setBottomTab", args, "tab", BOTTOM_TAB_IDS);
        // The record's own `when`, asked here because `enablement` cannot see an argument — the
        // Same shape `pane.derive` uses to refuse a preset the document cannot support.
        if (deps.panelAvailable && !deps.panelAvailable(tab)) {
          throw new RangeError(
            `command "view.setBottomTab" argument "tab": "${tab}" names a panel that is registered but not ` +
              `available right now, so showing it would persist a Bottom dock tab nothing can draw`,
          );
        }
        setBottomTab(tab);
      },
      title: "Show Bottom Dock Tab",
    },
    {
      args: argsSchema({
        open: booleanProperty("True to show the Assistant tab, false to step off it."),
      }),
      category: "View",
      // Kept as a verb of its own even though the assistant is now an ordinary Inspector tab: it
      // Is the one tab with a dock toggle's meaning ("show me the assistant, wherever it lives"),
      // Three screenshot shots address it by this name, and `open` reads as a STATE where
      // `view.setRightTab { tab: "assistant" }` can only ever select.
      id: "view.setAssistant",
      level: "application",
      /* `never`, not `palette` — and the reason is a rule, not a preference.
         This and `inspector.focus.assistant` are both `View` + "Show Assistant", so the palette
         printed the SAME SENTENCE twice, in two level groups, with two different chords: the only
         duplicate title among 130 records. A palette row is a NAME, and two rows with one name is
         the defect the registry exists to prevent, arriving through the registry itself.
         `inspector.focus.assistant` is the row (it carries ⌘⇧4). This one keeps every other
         consumer — the `open` STATE that `setRightTab` cannot express, the workspace presets, three
         screenshot steps, `⌘J`'s legacy branch — none of which needs a row to work. */
      menus: ["never"],
      group: "4_docks",
      run: (_ctx, args) => {
        if (booleanArg("view.setAssistant", args, "open")) {
          setDockCollapsed("right", false);
          deps.setInspectorTab("assistant");
          return;
        }
        if (deps.inspectorTab() === "assistant") {
          deps.setInspectorTab(deps.restingInspectorTab?.() ?? DEFAULT_INSPECTOR_TAB);
        }
      },
      title: "Show Assistant",
    },
    // ── Workspaces ───────────────────────────────────────────────────────────
    /* One SETTER, and one chord record per switcher workspace. A chord cannot carry an argument, so
       ⌘1–5 are five records that each run the setter's own path rather than five implementations
       of it. Settings has none: `settings.open` is its record, with its own chord (⌘⇧,). */
    {
      args: argsSchema({
        workspace: enumProperty(WORKSPACE_IDS, "Which workspace to show."),
      }),
      category: "View",
      id: "view.setWorkspace",
      level: "application",
      /* `never`, not `palette`: the five `workspace.focus.*` rows below are the palette's way in,
         each with its chord, and an arguments prompt beside them would be the same action under a
         second name. This record is the scripted door and the one the top bar's tabs run. */
      menus: ["never"],
      group: "4_workspaces",
      requires: "an open project",
      when: projectOpen,
      /* No `aiTool`: application-level chrome, refused at registration
         (`studio-ui-guidelines.md` §12.4). */
      run: (_ctx, args) => {
        showWorkspace(enumArg("view.setWorkspace", args, "workspace", WORKSPACE_IDS), deps);
      },
      title: "Switch Workspace",
    },
    ...SWITCHER_WORKSPACES.map((entry, index): AnyCommand => ({
      category: "View",
      id: `workspace.focus.${entry.id}`,
      keybinding: `mod+${index + 1}`,
      level: "application",
      menus: ["palette"],
      group: "4_workspaces",
      requires: "an open project",
      when: projectOpen,
      run: () => {
        showWorkspace(entry.id, deps);
        deps.afterWorkspaceSwitch?.("pane");
      },
      title: `Go to ${entry.title}`,
    })),
    {
      args: argsSchema({
        color: enumProperty(CHROME_THEMES, "The Studio chrome's theme."),
      }),
      category: "View",
      id: "view.setTheme",
      level: "application",
      menus: ["palette"],
      group: "6_appearance",
      run: (_ctx, args) => {
        setChromeTheme(enumArg("view.setTheme", args, "color", CHROME_THEMES));
      },
      title: "Set Theme",
    },
  ];
}

/**
 * Register the shell's view verbs. Called from the bootstrap, beside the state they write.
 *
 * @param {CommandRegistry} registry
 * @param {ShellCommandDeps} deps
 */
export function registerShellViewCommands(registry: CommandRegistry, deps: ShellCommandDeps): void {
  registry.registerAll(shellViewCommands(deps));
}
