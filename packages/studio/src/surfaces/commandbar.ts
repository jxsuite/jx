/// <reference lib="dom" />
/**
 * The Command Bar — the `commandbar/*` placements of `studio-ui-guidelines.md` §12.1, rendered FROM
 * the registry, as a document.
 *
 * `surfaces/commandbar.json` is the band; this module is its adapter. Every control in the band is
 * a command, so what the document is handed is a PROJECTION of the registry rather than a list of
 * buttons: `primary` is `forPlacement("commandbar/primary")` (capped at five by
 * `scripts/check-chrome-budget.ts`), `docks` is the three dock records with the shell's state
 * beside them, `workspaces` is the five-workspace switcher with `shell.workspace` selected, the ⚙
 * gear is the `settings/menu` placement, and the ⬢ Studio menu is
 * `forPlacement("commandbar/overflow")` opened on the `menu` surface, below whatever the primary
 * cluster had no room for. With no project open the same document renders; the records' own `when`
 * clauses empty it (§13.1: enablement is a predicate with a sentence, never a second template).
 *
 * What is decided here, and nowhere in the document:
 *
 * - {@link commandTooltip}: the title, plus its chord formatted for THIS platform by
 *   `keymap.format`, or plus the `requires` sentence when the record is off — so no control is ever
 *   permanently dead with no explanation.
 * - The **Command Center pill** is the app's address bar: `◈ project › document › selection`,
 *   right-aligned ⌘K, each segment opening the palette pre-scoped. It gives Studio a persistent
 *   project name — the desktop titlebar is `titleBarStyle:"hidden"`.
 * - **The fit** (`studio-ui-guidelines.md` §12.2): a crowded bar shrinks the pill to
 *   {@link PILL_FLOOR}, then draws every primary command as its icon alone (the words stay its
 *   accessible name and tooltip), and only while the icons still do not fit gives up whole commands
 *   a `group` at a time, the last group first, which the Studio menu draws at its top. The fit is
 *   MEASURED ({@link fitPrimary} over the drawn widths), never a breakpoint.
 * - The window controls, which are the one thing in the band that is not an action, and whose ORDER
 *   is the platform's.
 *
 * **Retired, with a name, a chord and a residue** (`studio-ui-guidelines.md` §12.2): Open Project +
 * New Project + recents → the pill and `Project: Open Recent…`; `Manage` → the Content workspace
 * (`view.setWorkspace { workspace: "content" }`, ⌘2); `Publish` → the `Publish:` family; `Sync
 * Project` → Source Control. The five-mode switcher lives in the pane context bar and is reachable
 * as `View: Set Canvas Mode` in the palette.
 *
 * @docs studio/interface
 */

import { onePerFile } from "../publish/one-per-file";
import { commandTooltip } from "../commands/projection";
import { presenceProjection } from "../collab/presence-chips";
import { effect, effectScope, reactive } from "../reactivity";
import { activeTab, workspace } from "../workspace/workspace";
import { primarySelection } from "../tabs/selection";
import { stylebookTarget } from "../style/stylebook-target";
import { isDockOpen, shell } from "../shell";
import { openQuickSearch } from "../panels/quick-search";
import { getPlatform, hasPlatform } from "../platform";
import { openUrlExternally } from "../canvas/preview-navigate";
import { armPreviewOverlay, flushPreviewOverlay } from "../preview/preview-overlay";
import { openInBrowserTarget } from "../preview/browser-target";
import type { BrowserTarget } from "../preview/browser-target";
import { getNodeAtPath, nodeLabel, projectState } from "../store";
import { activeRegistry } from "../commands/active-registry";
import { runActiveReported, runReported } from "../commands/run-reported";
import { clearProblems, notify } from "../services/notify";
import { BUILD_PROBLEM, buildErrorDetail, buildErrorHeadline } from "../publish/build-report";
import { mountSurface, registerSurface } from "../ui/surface";
import { rectOf } from "../utils/geometry";
import { openMenu } from "./menu";
import {
  dismissSettingsMenu,
  isSettingsMenuOpen,
  openSettingsMenu,
  SETTINGS_MENU_PLACEMENT,
} from "../panels/settings-menu";
import { SWITCHER_WORKSPACES } from "../workspace/workspace-ids";
import {
  workingLanguage,
  workingLanguageLabel,
  workingLanguageOptions,
  workingLanguageState,
  workingLanguageValue,
} from "../i18n/working-language";
import type { WorkingLanguageOption } from "../i18n/working-language";
import type { WorkspaceId } from "../workspace/workspace-ids";
import commandbarDoc from "./commandbar.json";
import type { PresenceProjection } from "../collab/presence-chips";
import type { MenuHandle, MenuRowProjection } from "./menu";
import type { SurfaceHandle } from "../ui/surface";
import type { Tab } from "../tabs/tab";
import type { SiteBuildResult, SitePreviewResult, StudioPlatform } from "../types";
import type { AnyCommand, CommandRegistry } from "../commands/registry";
import type { EffectScope } from "@vue/reactivity";

registerSurface("commandbar", commandbarDoc);

/**
 * What the Command Bar is handed at mount.
 *
 * HANDOFF: **nothing here is read any more** — every control in the band is a command, so the bar
 * asks the registry rather than the bootstrap. The fields stay declared, and optional, so
 * `studio.ts`'s `toolbarPanel.mount(toolbarEl, { … })` object literal keeps type-checking, and the
 * shell tests keep driving the canvas-mode seam through it; deleting them is one edit in that
 * file.
 */
export interface ToolbarCtx {
  openProject?: () => void;
  openFile?: (path: string) => void;
  saveFile?: () => void;
  getCanvasMode?: () => string;
  setCanvasMode?: (tab: Tab | null, mode: string) => void;
  renderCanvas?: () => void;
  safeRenderRightPanel?: () => void;
  openRecentProject?: (root: string) => Promise<void>;
  closeFunctionEditor?: () => void;
}

/** Test override for the mac CSD layout — happy-dom forbids redefining navigator.platform. */
let _isMacOverride: boolean | null = null;

/** Force (or restore, with null) the mac/non-mac window-control layout detection. */
export function setMacPlatformForTests(value: boolean | null): void {
  _isMacOverride = value;
}

/** True on macOS — picks the CSD window-control order (close-first, toolbar-leading). */
function isMacPlatform(): boolean {
  return _isMacOverride ?? navigator.platform.startsWith("Mac");
}

// ─── The projections ──────────────────────────────────────────────────────────

/** One command of the primary cluster, as the document draws it. */
export interface PrimaryProjection {
  id: string;
  /** The record's group: commands of one group yield to the Studio menu together. */
  group: string;
  title: string;
  /** {@link commandTooltip}: the name with its chord, or with why it is off. */
  tooltip: string;
  /** The record's glyph, by its name in the kit's manifest; empty for a labelled button. */
  icon: string;
  hasIcon: boolean;
  /**
   * `label` draws the words beside the glyph; `icon` draws the glyph alone, the bar's first answer
   * to crowding (studio-ui-guidelines.md §12.2), with the words kept as the accessible name and the
   * tooltip. A command with no glyph is never `icon`.
   */
  fit: "icon" | "label";
  disabled: boolean;
  /** Pull Updates is the one filled button: it is only drawn when it is wanted. */
  variant: "accent" | "secondary";
  quiet: boolean;
  loading: boolean;
}

/** One dock toggle: the record, with the dock's state beside it. */
export interface DockProjection {
  id: string;
  title: string;
  tooltip: string;
  icon: string;
  /** The right-hand dock draws the left-hand glyph mirrored: one shipped shape, two sides. */
  mirror: boolean;
  /** Pressed while the dock is open. */
  selected: boolean;
  disabled: boolean;
}

/** One workspace tab. */
export interface WorkspaceTabProjection {
  id: WorkspaceId;
  title: string;
  icon: string;
  /** The tab's tooltip: its title and chord, plus what its badge counts. */
  tooltip: string;
  /** The count drawn beside the title; empty for none, which hides the badge. */
  badge: string;
  /**
   * What the badge counts, in words, as the tab's `aria-description`; empty for none. The badge is
   * decorative, so this is how the count reaches a screen reader: the tab's NAME stays its title,
   * which is what the label draws.
   */
  description: string;
  hasBadge: boolean;
}

/** One segment of the address bar. */
export interface SegmentProjection {
  key: "project" | "document" | "selection";
  label: string;
  title: string;
  /** Every segment but the first is preceded by `›`. */
  sepBefore: boolean;
}

/**
 * Which window-control layout the band draws: none in a browser, mac leading, everything else
 * trailing.
 */
export type WindowControlLayout = "none" | "mac" | "other";

/** The document's scope: the projections, and the host functions its handlers `call`. */
interface CommandBarScope {
  csd: WindowControlLayout;
  menuVisible: boolean;
  menuOpen: boolean;
  workspacesVisible: boolean;
  /** Whether the workspace tabs draw their words, or the bar is too narrow for them. */
  workspaceWords: "on" | "off";
  workspaces: WorkspaceTabProjection[];
  /** The selected workspace tab's value: `shell.workspace`. */
  workspace: string;
  /**
   * The working language control (studio.md §20.6): drawn while `i18n.setWorkingLanguage` is, which
   * is on a project in more than one language.
   */
  languageVisible: boolean;
  languageOptions: WorkingLanguageOption[];
  /** The select's value: a declared tag, or `all`. */
  languageValue: string;
  /** What the choice does, in the record's words and the language's. */
  languageTooltip: string;
  setLanguage: (value: string) => void;
  /** The quick-publish chevron beside the Publish tab: `publish.quick`, drawn when registered. */
  quickVisible: boolean;
  quickDisabled: boolean;
  quickOpen: boolean;
  quickTooltip: string;
  settingsVisible: boolean;
  settingsOpen: boolean;
  segments: SegmentProjection[];
  chord: string;
  hasChord: boolean;
  primary: PrimaryProjection[];
  presenceVisible: boolean;
  presence: PresenceProjection;
  docks: DockProjection[];
  run: (id: string) => void;
  openSegment: (key: SegmentProjection["key"]) => void;
  openPicker: () => void;
  setWorkspace: (id: string) => void;
  openSettings: (anchor: EventTarget | null) => void;
  openStudioMenu: (opener: HTMLElement) => void;
  windowControl: (action: keyof WindowControls) => void;
}

/** What the presence cluster holds while there is nothing to say — the `$switch` hides it. */
const NO_PRESENCE: PresenceProjection = {
  frozen: false,
  label: "",
  peers: [],
  readOnly: false,
  status: "unavailable",
  title: "",
};

/* The window, with THIS dock's rail marked — one shipped glyph per side.

   The pair these replace was `rail-right-open`/`close` under `scaleX(-1)`, because the left-hand
   pair looked absent. Spectrum's two right-hand glyphs were exact mirror images OF EACH OTHER, so
   flipping the wrong member of the pair landed on the other member's appearance — a real, crisp
   arrow pointing the wrong way, looking entirely deliberate. It shipped crossed and nothing could
   see it. Here the glyph is one shape and `mirror` is one boolean, asserted by name.

   State stays where it already was and where it is already asserted: `selected` on the button. */
const DOCKS = [
  { dock: "left", icon: "sidebar-simple", id: "view.toggleNavigator", mirror: false },
  { dock: "right", icon: "sidebar-simple", id: "view.toggleInspector", mirror: true },
  { dock: "bottom", icon: "rows", id: "view.toggleBottomDock", mirror: false },
] as const;

/** The record the chevron beside the Publish tab renders. */
const QUICK_PUBLISH = "publish.quick";

/** The record drawn filled in the primary cluster, with how many commits it would bring. */
const PULL_UPDATES = "git.pull";

/** The record the working language control renders. */
const SET_WORKING_LANGUAGE = "i18n.setWorkingLanguage";

/** The palette mode each segment of the address opens. */
const SEGMENT_MODES = { document: "files", project: "projects", selection: "nodes" } as const;

let _rootEl: HTMLElement | null = null;
let _scope: EffectScope | null = null;
let _state: CommandBarScope | null = null;
let _mount: Promise<SurfaceHandle> | null = null;
let _handle: SurfaceHandle | null = null;
let _menu: MenuHandle | null = null;

/** What the pill keeps, in CSS px, before a primary command loses its words or leaves the bar. */
const PILL_FLOOR = 200;
/**
 * The slack a step back toward the full bar (a yielded unit returning, or the words returning)
 * needs beyond its own width, so a boundary cannot flicker.
 */
const FIT_HYSTERESIS = 8;
/** The `gap` of `[part="primary"]` in the document, which each button's width carries. */
const CLUSTER_GAP = 2;

/** The workspace tabs' width with their words, as last drawn with them; what a return has to find. */
let _tabsWidth = 0;
/** The full projection of `commandbar/primary`, before the fit takes some of it out of the bar. */
let _projected: PrimaryProjection[] = [];
/** How many units of {@link _projected} the bar keeps, and whether it draws them as icons alone. */
let _fit: PrimaryFit = { iconOnly: false, kept: Number.POSITIVE_INFINITY };
/** Command id to its drawn width with its label, plus {@link CLUSTER_GAP}. */
const _labelWidths = new Map<string, number>();
/** Command id to its drawn width as an icon alone, plus {@link CLUSTER_GAP}. */
const _iconWidths = new Map<string, number>();
let _fitFrame = 0;
let _observer: ResizeObserver | null = null;

export { commandTooltip } from "../commands/projection";

// ─── View: Open in Browser ───────────────────────────────────────────────────

/**
 * Run `View: Open in Browser`, reporting the blocking reason when there is one.
 *
 * The reason branch serves a direct caller: `registry.run` refuses first, through the same
 * resolution, so a chord or a click never reaches it while the action is blocked.
 *
 * Exported as the implementation the bootstrap hands to the record — the ⌘⇧O chord is the record's
 * `keybinding` now, so the bespoke `document.addEventListener("keydown", …)` this file used to
 * install (with its own `isModalOpen()` guard, its own shift test and no way to be rebound) is
 * deleted.
 */
export async function runOpenInBrowser() {
  const platform = hasPlatform() ? getPlatform() : null;
  const target = openInBrowserTarget(activeTab.value ?? null, platform);
  if ("reason" in target) {
    notify.warn(`Open in Browser requires ${target.reason}.`, {
      key: OPEN_IN_BROWSER,
      source: "Preview",
    });
    return;
  }

  /* A LIVE preview is what this action is for, and a build is the fallback for a backend that
     cannot do one. The two answer different questions: "what does this page look like at its real
     URL?" wants the tree as it stands, and "does my site build?" is `Build Site`. A target that
     resolved on a backend with neither member is impossible, and one with a harness only resolves
     where `previewSite` exists. */
  if (platform!.previewSite) {
    await runLivePreview(platform!.previewSite, target);
    return;
  }
  await runBuiltPreview(platform!.buildSite!, target.path);
}

/**
 * Preview the working tree, and open a tab only if one is not already showing this project.
 *
 * The overlay is flushed FIRST, and that ordering is the whole point: the page the author is about
 * to look at should carry the keystroke they just typed, not the one before the debounce.
 */
async function runLivePreview(
  previewSite: NonNullable<StudioPlatform["previewSite"]>,
  target: Extract<BrowserTarget, { path: string }>,
) {
  const { harness, path } = target;
  /* What the author is told they are looking at. A harness address carries its test values, so it
     is named by its document instead of read back. */
  const shown = harness ? harness.documentPath : path;
  armPreviewOverlay();
  await flushPreviewOverlay();
  notify.info("Opening a live preview…", { key: OPEN_IN_BROWSER, source: "Preview" });
  let result: SitePreviewResult;
  try {
    result = await previewSite({ route: path });
  } catch (error) {
    notify.error(`The site could not be previewed: ${errorText(error)}`, {
      key: OPEN_IN_BROWSER,
      source: "Preview",
    });
    return;
  }
  if (!result.url) {
    notify.warn("This backend serves no preview of the site.", {
      key: OPEN_IN_BROWSER,
      source: "Preview",
    });
    return;
  }

  /* `reused` is honoured, and honouring it is the feature. A tab already holding this project's
     preview has been pointed at the route; opening another would leave the author with two tabs on
     one project, which is exactly what retargeting the first one exists to prevent. What it costs
     is that the browser does not come forward — no page can raise a background tab, and handing the
     URL to the OS again would open a duplicate rather than switch to it — so the notification says
     where to look. A reader who CLOSED their tab is not stuck here: the stream closes with it, so
     `reused` comes back false and a fresh tab opens without anyone having to ask. */
  if (result.reused) {
    notify.info(`Updated your preview tab — switch to your browser to see ${shown}`, {
      key: OPEN_IN_BROWSER,
      source: "Preview",
    });
    if (harness?.dropped) {
      notifyTestValuesDropped();
    }
    return;
  }

  if (result.errors.length > 0) {
    notify.warn(`Previewed with ${result.errors.length} problem(s): ${result.errors[0]}`, {
      key: OPEN_IN_BROWSER,
      source: "Preview",
    });
  } else if (harness?.dropped) {
    notifyTestValuesDropped();
  } else if (harness) {
    /* "With its test values" only when the address carries some: a component opened with none is
       running on its defaults, and saying otherwise sends the author looking for values. */
    const how = path.includes("?props=") ? "on its own, with its test values" : "on its own";
    notify.success(
      harness.kind === "component"
        ? `Opened ${shown} ${how} — its handlers run for real.`
        : `Opened ${shown} on its own, around placeholder content.`,
      { key: OPEN_IN_BROWSER, source: "Preview" },
    );
  } else {
    notify.success(
      `Opened a live preview of ${result.routes} page(s) — rendered from your working tree, not a build.`,
      { key: OPEN_IN_BROWSER, source: "Preview" },
    );
  }
  openUrlExternally(`${result.url}${path}`);
}

/** Say that a component opened with its defaults because its test values would not fit. */
function notifyTestValuesDropped() {
  notify.warn(
    "The test values are too large to carry to the browser, so the component opened with its defaults.",
    { key: OPEN_IN_BROWSER, source: "Preview" },
  );
}

/**
 * The compiler-backed path, for a backend that declares no live preview.
 *
 * Kept so nothing regresses on a backend that predates `previewSite`: the cloud adapter answers
 * `buildSite` with `mode: "live"` of its own, and `jx dev` answers it with a real build.
 */
async function runBuiltPreview(buildSite: NonNullable<StudioPlatform["buildSite"]>, path: string) {
  notify.info("Building the site…", { key: OPEN_IN_BROWSER, source: "Preview" });
  let result: SiteBuildResult;
  try {
    result = await buildSite();
  } catch (error) {
    notify.error(`The site could not be built: ${errorText(error)}`, {
      key: OPEN_IN_BROWSER,
      source: "Preview",
    });
    return;
  }
  if (!result.url) {
    notify.warn("The site was built, but this backend serves no preview of it.", {
      key: OPEN_IN_BROWSER,
      source: "Preview",
    });
    return;
  }
  /* A live preview is not a build and the report must not say it was: what it renders is the
     working tree, unsaved edits and all, assembled in the reader's browser rather than compiled. */
  const live = result.mode === "live";
  if (result.errors.length > 0) {
    /* Named, and the page still opens. A partial build produced pages, and the author can see the
       one they asked for while reading what failed — which is the whole difference between a
       preview and a build log. */
    const verb = live ? "previewed" : "built";
    notify.warn(`The site ${verb} with ${result.errors.length} error(s): ${result.errors[0]}`, {
      key: OPEN_IN_BROWSER,
      source: "Preview",
    });
  } else if (live) {
    notify.success(
      `Opened a live preview of ${result.routes} page(s) — rendered from your working tree, not a build.`,
      { key: OPEN_IN_BROWSER, source: "Preview" },
    );
  } else {
    notify.success(`Built ${result.routes} page(s).`, { key: OPEN_IN_BROWSER, source: "Preview" });
  }
  openUrlExternally(`${result.url}${path}`);
}

/**
 * Run `Build Site`, the compiler-backed answer to "does my site build?".
 *
 * `View: Open in Browser` stopped meaning this when it started previewing the working tree, and the
 * question did not stop being worth asking: a build runs the bundler, the image pipeline and every
 * emitter, and a live preview runs none of them. So it keeps its own verb, its own report, and the
 * output origin it always opened.
 */
export async function runBuildSite() {
  const platform = hasPlatform() ? getPlatform() : null;
  if (!platform?.buildSite) {
    notify.warn("This backend cannot build the site.", { key: BUILD_SITE, source: "Build" });
    return;
  }
  notify.info("Building the site…", { key: BUILD_SITE, source: "Build" });
  let result: SiteBuildResult;
  try {
    result = await platform.buildSite();
  } catch (error) {
    notify.error(`The site could not be built: ${errorText(error)}`, {
      key: BUILD_SITE,
      source: "Build",
    });
    return;
  }
  if (result.errors.length > 0) {
    // A Problem, not a toast: the site has errors to fix, and their text has to stay readable.
    notify.warn(buildErrorHeadline(result.errors), {
      detail: buildErrorDetail(result.errors),
      key: BUILD_SITE,
      source: "Build",
      tier: "problem",
    });
    return;
  }
  clearProblems((record) => record.key === BUILD_SITE);
  notify.success(`Built ${result.routes} page(s), ${result.files} file(s).`, {
    key: BUILD_SITE,
    source: "Build",
  });
}

/** One notification key for the build, kept apart so a build report never replaces a preview's. */
const BUILD_SITE = BUILD_PROBLEM;

/** One notification key for the whole flow, so building → built → failed replaces rather than piles. */
const OPEN_IN_BROWSER = "view.openInBrowser";

/** The sentence in an unknown thrown value. */
function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** The document's label: its path without the project root, which is already segment one. */
export function documentSegmentLabel(tab: Tab | null): string {
  const path = tab?.documentPath;
  if (!path) {
    return "No document";
  }
  const root = projectState?.projectRoot;
  const trimmed = path.replace(/^\.\//, "");
  return root && trimmed.startsWith(`${root}/`) ? trimmed.slice(root.length + 1) : trimmed;
}

/**
 * The selection's label — the Outline's own `nodeLabel`, so the two never disagree.
 *
 * In the Styles workspace's Elements view the selection is a TAG (`stylebookTarget`), and the
 * segment names it the way the status bar and the Style body do: `project.json › h1`, not the root
 * node of the catalogue's document.
 */
export function selectionSegmentLabel(tab: Tab | null): string {
  if (shell.layoutSelection) {
    return "layout";
  }
  const tag = stylebookTarget(tab);
  if (tag) {
    return tag.replaceAll(" ", " › ");
  }
  const paths = tab?.session.selection ?? [];
  const selection = primarySelection(paths);
  if (!tab || !selection) {
    return "";
  }
  // A batch is not a place, so the address bar names its SIZE rather than one of its members —
  // Printing the primary's tag would say `section` while five other elements were also selected.
  if (paths.length > 1) {
    return `${paths.length} elements`;
  }
  return nodeLabel(getNodeAtPath(tab.doc.document, selection));
}

interface WindowControls {
  minimize: () => void;
  maximize: () => void;
  close: () => void;
}

function windowControls(): WindowControls | undefined {
  const platform = globalThis.__jxPlatform;
  if (platform == null || !("windowControls" in platform)) {
    return undefined;
  }
  /* SAFETY: the PAL interface deliberately leaves `windowControls` undeclared; the adapters that add
     it is the desktop launcher's (`chromium/platform.ts` under the Electron shell), whose objects carry the `close`,
     `maximize` and `minimize` functions this bar calls. */
  return platform.windowControls as WindowControls | undefined;
}

// ─── The Command Center pill, the workspace tabs and the docks, projected ────

/**
 * `◈ project › document › selection`: four facts about where you are, in non-collapsible chrome
 * (the Command Center pill, `docs/studio/interface.md`).
 */
function projectSegments(tab: Tab | null): SegmentProjection[] {
  const segments: SegmentProjection[] = [
    {
      key: "project",
      label: projectState?.name ?? "No project",
      sepBefore: false,
      title: "Switch project — opens Project: Open Recent…",
    },
    { key: "document", label: documentSegmentLabel(tab), sepBefore: true, title: "Go to a file" },
  ];
  const selection = selectionSegmentLabel(tab);
  if (selection) {
    segments.push({
      key: "selection",
      label: selection,
      sepBefore: true,
      title: "Go to an element in this document",
    });
  }
  return segments;
}

/**
 * `Design · Content · Media · Styles · Publish`: the five switcher workspaces, as a tablist.
 *
 * Project Settings is a workspace too, and is not here: it is reached from its links (the gear
 * menu's row, ⌘⇧, and every `settings.open` deep link), so while it is on screen no tab is selected
 * and any of these five leaves it (studio.md §22.2).
 *
 * Each tab RUNS `view.setWorkspace`, so the click, ⌘1–5, the palette row and a script all take the
 * same path, and the selected tab is `shell.workspace` rather than a second record of it. Publish
 * carries the count of uncommitted changes, which is what the workspace is there to deal with; at
 * zero the badge is not drawn, because "0" is a number a reader has to read to learn nothing.
 */
function projectWorkspaces(registry: CommandRegistry | null): WorkspaceTabProjection[] {
  // `get` first: a registry that has not been handed the shell's records yet (the skeleton the bar
  // Paints before the bootstrap composes them) has no verb to ask about.
  if (!registry?.get("view.setWorkspace") || !registry.isEnabled("view.setWorkspace")) {
    return [];
  }
  const dirty = onePerFile(shell.git.status?.files ?? []).length;
  return SWITCHER_WORKSPACES.map((entry) => {
    const badge = entry.id === "publish" && dirty > 0 ? String(dirty) : "";
    const chord = registry.keymap.formatBinding(`workspace.focus.${entry.id}`);
    const named = chord ? `${entry.title} (${chord})` : entry.title;
    const description = badge ? `${badge} unpublished ${dirty === 1 ? "change" : "changes"}` : "";
    return {
      badge,
      description,
      hasBadge: badge !== "",
      icon: entry.icon,
      id: entry.id,
      title: entry.title,
      tooltip: description ? `${named}, ${description}` : named,
    };
  });
}

/**
 * The working language control's tooltip: what the choice does, for the language chosen. The
 * select's own name is "Working language"; this is the sentence that says what that means.
 */
export function workingLanguageTooltip(working: string): string {
  return working === ""
    ? "Working language: every language's pages and entries are listed"
    : `Working language: only ${workingLanguageLabel(working)} pages and entries are listed`;
}

/** The primary verb cluster: exactly what declared `commandbar/primary`, in the registry's order. */
function projectPrimary(registry: CommandRegistry | null): PrimaryProjection[] {
  if (!registry) {
    return [];
  }
  return registry
    .forPlacement("commandbar/primary")
    .filter((command) => registry.isVisible(command.id))
    .map((command) => {
      const pull = command.id === PULL_UPDATES;
      return {
        disabled: !registry.isEnabled(command.id),
        group: command.group ?? "",
        fit: "label" as const,
        hasIcon: Boolean(command.icon),
        icon: command.icon ?? "",
        id: command.id,
        loading: pull && shell.git.pulling,
        quiet: !pull,
        title: pull ? `${command.title} (${shell.git.status?.behind ?? 0})` : command.title,
        tooltip: commandTooltip(registry, command.id),
        variant: pull ? ("accent" as const) : ("secondary" as const),
      };
    });
}

/** Consecutive runs of one `group`, as id lists: the unit a crowded bar gives up. */
function primaryUnits(projected: readonly PrimaryProjection[]): string[][] {
  const units: { group: string; ids: string[] }[] = [];
  for (const entry of projected) {
    const last = units.at(-1);
    if (last && last.group === entry.group) {
      last.ids.push(entry.id);
    } else {
      units.push({ group: entry.group, ids: [entry.id] });
    }
  }
  return units.map((unit) => unit.ids);
}

/** The commands the bar draws: the first {@link PrimaryFit.kept} units, with or without words. */
function shownPrimary(): PrimaryProjection[] {
  const units = primaryUnits(_projected);
  const shown = new Set(units.slice(0, _fit.kept).flat());
  const drawn: PrimaryProjection[] = [];
  for (const entry of _projected) {
    if (shown.has(entry.id)) {
      /* A fresh object per draw, so a change of `fit` alone reaches the keyed row. */
      drawn.push({ ...entry, fit: _fit.iconOnly && entry.hasIcon ? "icon" : "label" });
    }
  }
  return drawn;
}

/** The commands the bar gave up, which the Studio menu draws. */
function yieldedIds(): Set<string> {
  const shown = new Set(shownPrimary().map((entry) => entry.id));
  return new Set(_projected.filter((entry) => !shown.has(entry.id)).map((entry) => entry.id));
}

/** What the primary cluster draws: how many units it keeps, and whether as icons alone. */
export interface PrimaryFit {
  kept: number;
  iconOnly: boolean;
}

const sum = (widths: readonly number[], count: number): number =>
  widths.slice(0, count).reduce((total, width) => total + width, 0);

/**
 * The fit of the primary cluster (studio-ui-guidelines.md §12.2), in two stages: every unit with
 * its words while they fit; then every unit as an icon alone; then, only while the icons still do
 * not fit, whole units leave for the Studio menu, the last first. The words are never dropped from
 * some units and kept on others, and no unit leaves while the words are drawn.
 *
 * Pure over measured widths. `slack` is the room left beyond what the pill needs with the cluster
 * as `current` draws it, negative when crowded. A step back toward the full bar (a unit returning,
 * or the words) needs `hysteresis` more than its own width, so one measurement after the other
 * writes nothing: a fixed point, not a loop.
 *
 * @param labelled - Each unit's drawn width with its words.
 * @param icons - Each unit's drawn width as icons alone.
 * @param current - What is drawn now.
 * @param slack - The room left beyond what the pill needs.
 */
export function fitPrimary(
  labelled: readonly number[],
  icons: readonly number[],
  current: PrimaryFit,
  slack: number,
  hysteresis: number = FIT_HYSTERESIS,
): PrimaryFit {
  const total = labelled.length;
  const kept = Math.min(current.kept, total);
  const room = slack + sum(current.iconOnly ? icons : labelled, kept);
  const words = sum(labelled, total);
  if (total === 0 || room >= words + (current.iconOnly || kept < total ? hysteresis : 0)) {
    return { iconOnly: false, kept: total };
  }
  let count = current.iconOnly ? kept : total;
  while (count > 0 && sum(icons, count) > room) {
    count -= 1;
  }
  while (count < total && sum(icons, count + 1) + hysteresis <= room) {
    count += 1;
  }
  return { iconOnly: true, kept: count };
}

/** Draw `next`, and hand the Studio menu what it no longer keeps. */
function applyFit(next: PrimaryFit): void {
  const scope = _state;
  if (!scope || (next.kept === _fit.kept && next.iconOnly === _fit.iconOnly)) {
    return;
  }
  _fit = next;
  scope.primary = shownPrimary();
  const registry = activeRegistry();
  if (_menu && registry) {
    _menu.setRows(studioMenuRows(registry));
  }
}

/** Measure the bar, then draw the words, the icons alone, or fewer units. */
function fit(): void {
  _fitFrame = 0;
  const root = _rootEl;
  const scope = _state;
  if (!root || !scope || root.clientWidth <= 0) {
    return;
  }
  for (const button of root.querySelectorAll<HTMLElement>(
    '[part="primary"] jx-button[data-command-id]',
  )) {
    const id = button.dataset.commandId;
    if (id) {
      const widths = button.dataset.fit === "icon" ? _iconWidths : _labelWidths;
      widths.set(id, rectOf(button).width + CLUSTER_GAP);
    }
  }
  const units = primaryUnits(_projected);
  const measured = _fit.iconOnly ? _iconWidths : _labelWidths;
  if (units.flat().some((id) => !measured.has(id))) {
    /* A command never drawn this way has no width yet: draw them all this way, and the cluster's
       own resize runs the fit again against real boxes. */
    applyFit({ iconOnly: _fit.iconOnly, kept: units.length });
    return;
  }
  const spacers = [...root.querySelectorAll<HTMLElement>('[part="spacer"]')];
  const center = root.querySelector<HTMLElement>('[part="center"]');
  const room =
    spacers.reduce((total, spacer) => total + rectOf(spacer).width, 0) +
    (center ? rectOf(center).width : 0) -
    PILL_FLOOR -
    Math.max(0, root.scrollWidth - root.clientWidth);
  const tabs = root.querySelector<HTMLElement>('[part="workspaces"]');
  if (scope.workspaceWords === "off") {
    // The words came off last, so they return first: before any command does.
    // With no tabs drawn there is nothing to keep short, and the commands must not wait on them.
    if (!tabs || room >= _tabsWidth - rectOf(tabs).width + FIT_HYSTERESIS) {
      scope.workspaceWords = "on";
      scheduleFit();
      return;
    }
    // A command drawn since (a document opened) still has to be fitted into what is left.
    if (room >= 0) {
      return;
    }
  }
  /* The last step: no command is left to give up and the bar still holds more than it can. */
  if (
    tabs &&
    scope.workspaceWords === "on" &&
    _fit.kept === 0 &&
    root.scrollWidth > root.clientWidth
  ) {
    _tabsWidth = rectOf(tabs).width;
    scope.workspaceWords = "off";
    return;
  }
  /* A width the bar has not drawn yet is estimated from the other form: an icon alone by its
     labelled box (so the words leave before anything is measured as fitting), the words by the
     icon's box (so they are tried, measured and, if they do not fit, taken back once). */
  const widthOf = (
    ids: readonly string[],
    primary: Map<string, number>,
    other: Map<string, number>,
  ) => ids.reduce((total, id) => total + (primary.get(id) ?? other.get(id) ?? 0), 0);
  const labelled = units.map((ids) => widthOf(ids, _labelWidths, _iconWidths));
  const icons = units.map((ids) => widthOf(ids, _iconWidths, _labelWidths));
  const next = fitPrimary(
    labelled,
    icons,
    { ..._fit, kept: Math.min(_fit.kept, units.length) },
    room,
  );
  if (next.iconOnly && !_fit.iconOnly && units.flat().some((id) => !_iconWidths.has(id))) {
    /* The first time the words leave, draw every unit as an icon and measure before yielding any. */
    applyFit({ iconOnly: true, kept: units.length });
    return;
  }
  applyFit(next);
}

/** Fit on the next frame, once: the measurement reads the layout the last write produced. */
function scheduleFit(): void {
  if (_fitFrame === 0) {
    _fitFrame = requestAnimationFrame(fit);
  }
}

/**
 * ▤▥▦ — the three docks, each projected from its own record.
 *
 * The glyph names the region and `selected` reports its state, so the control says which way it
 * will go; the NAME and the chord still come from the record, which is why ⌘B and this button
 * cannot drift apart the way ⌘W and the tab strip's × did.
 */
function projectDocks(registry: CommandRegistry | null): DockProjection[] {
  if (!registry) {
    return [];
  }
  return DOCKS.flatMap((dock) => {
    const command = registry.get(dock.id);
    if (!command || !registry.isVisible(dock.id)) {
      return [];
    }
    return [
      {
        disabled: !registry.isEnabled(dock.id),
        icon: dock.icon,
        id: dock.id,
        mirror: dock.mirror,
        selected: isDockOpen(dock.dock),
        title: command.title,
        tooltip: commandTooltip(registry, dock.id),
      },
    ];
  });
}

// ─── The ⬢ Studio menu (commandbar/overflow) ─────────────────────────────────

/**
 * Commands projected as rows for the `menu` surface, so a command that moves from the primary
 * cluster to the overflow keeps its name, its chord and its gate, and the move is one edit to its
 * `menus`. A divider is drawn at each group change.
 */
function menuRowsOf(
  registry: CommandRegistry,
  commands: readonly AnyCommand[],
): MenuRowProjection[] {
  let group: string | undefined;
  return commands.map((command, index) => {
    const dividerAbove = index > 0 && command.group !== group;
    ({ group } = command);
    const enabled = registry.isEnabled(command.id);
    const chord = registry.keymap.formatBinding(command.id);
    const reason = enabled ? undefined : registry.disabledReason(command.id);
    const row: MenuRowProjection = {
      destructive: command.destructive === true,
      disabled: !enabled,
      dividerAbove,
      id: command.id,
      title: command.title,
    };
    if (chord) {
      row.chord = chord;
    }
    if (reason) {
      row.requires = reason;
    }
    return row;
  });
}

/**
 * The Studio menu's rows: the primary commands the bar had no room for, then everything that
 * declared `commandbar/overflow` (the chrome's residue for retired controls) below a divider.
 */
function studioMenuRows(registry: CommandRegistry): MenuRowProjection[] {
  const yielded = yieldedIds();
  const given = menuRowsOf(
    registry,
    registry.forPlacement("commandbar/primary").filter((command) => yielded.has(command.id)),
  );
  const rest = menuRowsOf(registry, registry.forPlacement("commandbar/overflow"));
  const [first] = rest;
  if (given.length > 0 && first) {
    first.dividerAbove = true;
  }
  return [...given, ...rest];
}

/** Open the Studio menu under its button, or close the one that is up: the button is a toggle. */
function openStudioMenu(opener: HTMLElement): void {
  if (_menu) {
    _menu.close();
    return;
  }
  const registry = activeRegistry();
  if (!registry) {
    return;
  }
  const scope = state();
  const handle = openMenu({
    expanded: (open) => {
      scope.menuOpen = open;
    },
    label: "Studio menu",
    onClosed: (closed) => {
      if (_menu === closed) {
        _menu = null;
      }
    },
    opener,
    place: () => {
      const box = rectOf(opener);
      return { x: box.left, y: box.bottom + 4 };
    },
    region: "studio",
    rows: studioMenuRows(registry),
    run: (id) => {
      if (registry.isEnabled(id)) {
        void runReported(registry, id, undefined, "Command Bar");
      }
    },
  });
  _menu = handle;
}

// ─── The scope ────────────────────────────────────────────────────────────────

/**
 * The one reactive scope the document is mounted over: rebuilt on mount, re-projected by the
 * effect.
 */
function state(): CommandBarScope {
  _state ??= reactive<CommandBarScope>({
    chord: "",
    csd: "none",
    docks: [],
    hasChord: false,
    menuOpen: false,
    menuVisible: false,
    openPicker: () => {
      openQuickSearch("picker");
    },
    openSegment: (key) => {
      openQuickSearch(SEGMENT_MODES[key]);
    },
    openSettings: (anchor: EventTarget | null) => {
      if (!(anchor instanceof HTMLElement)) {
        return;
      }
      openSettingsMenu(anchor, {
        expanded: (open) => {
          if (_state) {
            _state.settingsOpen = open;
          }
        },
      });
    },
    openStudioMenu,
    presence: NO_PRESENCE,
    presenceVisible: false,
    primary: [],
    run: (id) => {
      const registry = activeRegistry();
      if (registry?.isEnabled(id)) {
        void runReported(registry, id, undefined, "Command Bar");
      }
    },
    segments: [],
    /* Run from each tab's CLICK, not from the strip's `change`: `jx-tabs` dispatches no change for
       the tab already selected, and activating the selected workspace again is how an author gets
       its home back after closing it. Enter and Space click the tab too (manual activation). */
    setWorkspace: (id) => {
      void runActiveReported("view.setWorkspace", { workspace: id }, "Command Bar");
    },
    /* By id, through the record, so the refusal of a language the project no longer declares (a
       select left open across a Settings edit) is filed in Problems like any other. */
    setLanguage: (value) => {
      void runActiveReported(SET_WORKING_LANGUAGE, { locale: value }, "Command Bar");
    },
    settingsOpen: false,
    settingsVisible: false,
    windowControl: (action) => {
      windowControls()?.[action]();
    },
    languageOptions: [],
    languageTooltip: "",
    languageValue: "",
    languageVisible: false,
    quickDisabled: true,
    quickOpen: false,
    quickTooltip: "",
    quickVisible: false,
    workspace: "",
    workspaces: [],
    workspacesVisible: false,
    workspaceWords: "on",
  });
  return _state;
}

/**
 * Re-project the registry, the shell and the tab onto the scope. Every write is keyed, so the DOM
 * reconciles in place.
 */
function project(): void {
  const scope = state();
  const registry = activeRegistry();
  const tab = activeTab.value ?? null;
  const controls = windowControls();
  scope.csd = controls ? (isMacPlatform() ? "mac" : "other") : "none";
  scope.menuVisible = registry !== null;
  scope.workspaces = projectWorkspaces(registry);
  scope.workspacesVisible = scope.workspaces.length > 0;
  scope.workspace = shell.workspace;
  /* The chevron is a rendering of `publish.quick`, beside the tablist that ends on Publish
     (studio.md §22.2): drawn only with the tabs and only while the registry shows the record, and
     disabled with its own reason rather than hidden when the project is not a repository. */
  const quick = QUICK_PUBLISH;
  scope.quickVisible =
    scope.workspacesVisible && registry?.get(quick) !== undefined && registry.isVisible(quick);
  scope.quickDisabled = !scope.quickVisible || !registry?.isEnabled(quick);
  scope.quickTooltip = registry && scope.quickVisible ? commandTooltip(registry, quick) : "";
  scope.quickOpen = shell.publish.quickOpen;
  /* The working language: drawn while its record is, which is what `isMultilingual` gates, so a
     monolingual project has no control and no language to scope to. */
  scope.languageVisible =
    registry?.get(SET_WORKING_LANGUAGE) !== undefined &&
    registry.isVisible(SET_WORKING_LANGUAGE) &&
    registry.isEnabled(SET_WORKING_LANGUAGE);
  const working = workingLanguage();
  scope.languageOptions = scope.languageVisible ? workingLanguageOptions() : [];
  scope.languageValue = workingLanguageValue(working);
  scope.languageTooltip = workingLanguageTooltip(working);
  scope.settingsVisible =
    registry !== null && registry.forPlacement(SETTINGS_MENU_PLACEMENT).length > 0;
  scope.settingsOpen = isSettingsMenuOpen();
  scope.segments = projectSegments(tab);
  scope.chord = registry?.keymap.formatBinding("palette.open") ?? "";
  scope.hasChord = scope.chord !== "";
  _projected = projectPrimary(registry);
  scope.primary = shownPrimary();
  const presence = presenceProjection(tab);
  // The object before the flag, so the case that reads it never renders against the empty one.
  scope.presence = presence ?? NO_PRESENCE;
  scope.presenceVisible = presence !== null;
  scope.docks = projectDocks(registry);
  if (_menu && registry) {
    _menu.setRows(studioMenuRows(registry));
  }
  scheduleFit();
}

// ─── Mount ────────────────────────────────────────────────────────────────────

/**
 * Mount the Command Bar.
 *
 * @param rootEl - The `#toolbar` host, stamped `commandbar` by the frame (`shell/tree.ts`).
 * @param _ctx - Ignored — see {@link ToolbarCtx}.
 */
export function mount(rootEl: HTMLElement, _ctx: ToolbarCtx = {}): void {
  unmount();
  _rootEl = rootEl;
  if (windowControls()) {
    rootEl.classList.add("app-region-drag");
  }
  _scope = effectScope();
  _scope.run(() => {
    effect(() => {
      // Dock visibility, source control and the project are shell state, tracked here so the band
      // Follows a flip made from anywhere — the automation runner, the New Project agent hand-off,
      // The boot-time restore — not just this document's handlers.
      void shell.docks.left.collapsed;
      void shell.docks.right.collapsed;
      void shell.frameHidden.left;
      void shell.frameHidden.right;
      void shell.windowWidth;
      void shell.dockPriority;
      void shell.docks.left.size;
      void shell.docks.right.size;
      void shell.docks.bottom.collapsed;
      void shell.git.status;
      void shell.git.pulling;
      void shell.layoutSelection;
      // The pill's selection segment names a Styles specimen's tag (`selectionSegmentLabel`).
      void shell.stylebook.selection;
      // The workspace tabs follow the shell, so a switch made by a chord, a script or a tab's
      // Activation repaints the selected tab.
      void shell.workspace;
      // The working language, and the project config it is read against (§20.6): a language
      // Declared or removed in Settings shows or hides the control.
      void workingLanguageState.stored;
      void workspace.projectConfig;
      // The project opening is what makes the workspace tabs (and the pill's project name) live:
      // `projectState` is not reactive, and the reactive root it is opened beside is.
      void workspace.projectRoot;
      // The registry itself is reactive state: it is composed AFTER this mount runs, and reading it
      // Here is what repaints the band from a skeleton into the real bar.
      void activeRegistry();
      const tab = activeTab.value;
      if (tab) {
        void tab.doc.document;
        void tab.doc.dirty;
        void tab.doc.mode;
        // The whole SET, joined — a bare property read would not re-trigger when the selection
        // Changes WITHIN the array, and §6.7's helpers always replace it but nothing enforces that.
        void tab.session.selection.map((path) => path.join("/")).join("|");
        void tab.session.ui.canvasMode;
        // Open in Browser needs a value for every route param before it can resolve a page.
        void tab.session.ui.previewParams;
        void tab.history.index;
        void tab.history.snapshots.length;
      }
      try {
        project();
      } catch (error) {
        console.error("command bar projection error:", error);
      }
    });
  });
  _mount = mountSurface("commandbar", state(), rootEl);
  void _mount.then((handle) => {
    _handle = handle;
    const cluster = rootEl.querySelector('[part="primary"]');
    if (cluster) {
      _observer?.observe(cluster);
    }
  });
  if (typeof ResizeObserver !== "undefined") {
    _observer = new ResizeObserver(scheduleFit);
    _observer.observe(rootEl);
  }
}

export function unmount(): void {
  _observer?.disconnect();
  _observer = null;
  cancelAnimationFrame(_fitFrame);
  _fitFrame = 0;
  _fit = { iconOnly: false, kept: Number.POSITIVE_INFINITY };
  _labelWidths.clear();
  _iconWidths.clear();
  _projected = [];
  _menu?.close();
  dismissSettingsMenu();
  _scope?.stop();
  _scope = null;
  const pending = _mount;
  _mount = null;
  if (_handle) {
    _handle.dispose();
    _handle = null;
  } else if (pending) {
    void pending.then((handle) => handle.dispose());
  }
  _state = null;
  _rootEl = null;
}

/**
 * Re-project now. The effect does this on its own; the bootstrap calls it after a store it does not
 * track hydrates.
 */
export function render(): void {
  if (_rootEl) {
    project();
  }
}
