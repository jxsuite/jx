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
 * - {@link commandTooltip}: the title, plus its chord formatted for THIS platform by `keymap.format`,
 *   or plus the `requires` sentence when the record is off — so no control is ever permanently dead
 *   with no explanation.
 * - The **Command Center pill** is the app's address bar: `◈ project › document › selection`,
 *   right-aligned ⌘K, each segment opening the palette pre-scoped. It gives Studio a persistent
 *   project name — the desktop titlebar is `titleBarStyle:"hidden"`.
 * - **The fit** (`studio-ui-guidelines.md` §12.2): the primary cluster keeps every label at every
 *   width. A crowded bar shrinks the pill to {@link PILL_FLOOR}, then gives up whole commands a
 *   `group` at a time, the last group first, which the Studio menu draws at its top. The fit is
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

import { presenceProjection } from "../collab/presence-chips";
import { effect, effectScope, reactive } from "../reactivity";
import { activeTab, workspace } from "../workspace/workspace";
import { primarySelection } from "../tabs/selection";
import { stylebookTarget } from "../style/stylebook-target";
import { shell } from "../shell";
import { openQuickSearch } from "../panels/quick-search";
import { getPlatform, hasPlatform } from "../platform";
import { harnessAddress } from "@jxsuite/protocol/preview-harness";
import { openUrlExternally } from "../canvas/preview-navigate";
import { armPreviewOverlay, flushPreviewOverlay } from "../preview/preview-overlay";
import { documentUrlPattern, dynamicRouteParams } from "../page-params";
import { getNodeAtPath, nodeLabel, projectState } from "../store";
import { activeRegistry } from "../commands/active-registry";
import { runActiveReported, runReported } from "../commands/run-reported";
import { notify } from "../services/notify";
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
import type { WorkspaceId } from "../workspace/workspace-ids";
import commandbarDoc from "./commandbar.json";
import type { PresenceProjection } from "../collab/presence-chips";
import type { MenuHandle, MenuRowProjection } from "./menu";
import type { SurfaceHandle } from "../ui/surface";
import type { Tab } from "../tabs/tab";
import { componentPropEntries } from "../component-props";
import { isPlainStateEntry } from "../canvas/state-values";
import type { JsonValue, SiteBuildResult, SitePreviewResult, StudioPlatform } from "../types";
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
  disabled: boolean;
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
  workspaces: WorkspaceTabProjection[];
  /** The selected workspace tab's value: `shell.workspace`. */
  workspace: string;
  /** The quick-publish chevron beside the Publish tab: `publish.quick`, drawn when registered. */
  quickVisible: boolean;
  quickDisabled: boolean;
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

/** The palette mode each segment of the address opens. */
const SEGMENT_MODES = { document: "files", project: "projects", selection: "nodes" } as const;

let _rootEl: HTMLElement | null = null;
let _scope: EffectScope | null = null;
let _state: CommandBarScope | null = null;
let _mount: Promise<SurfaceHandle> | null = null;
let _handle: SurfaceHandle | null = null;
let _menu: MenuHandle | null = null;

/** What the pill keeps, in CSS px, before a primary command leaves the bar. */
const PILL_FLOOR = 200;
/** The slack a yielded unit needs beyond its own width to return, so a boundary cannot flicker. */
const FIT_HYSTERESIS = 8;
/** The `gap` of `[part="primary"]` in the document, which each button's width carries. */
const CLUSTER_GAP = 2;

/** The full projection of `commandbar/primary`, before the fit takes some of it out of the bar. */
let _projected: PrimaryProjection[] = [];
/** How many units of {@link _projected} the bar keeps. */
let _kept = Number.POSITIVE_INFINITY;
/** Command id to its drawn width plus {@link CLUSTER_GAP}. */
const _widths = new Map<string, number>();
let _fitFrame = 0;
let _observer: ResizeObserver | null = null;

/**
 * The tooltip a control shows: the action's name, plus its chord, or plus WHY it is off.
 *
 * One string, three sources, all from the record: `title`, `keymap.formatBinding` and `requires`.
 * `tbBtnTpl(label, onClick, icon)` — the predecessor — could express none of them, which is why
 * "Open in Browser" had to hand-build its own disabled variant with a bespoke reason string.
 */
export function commandTooltip(registry: CommandRegistry, id: string): string {
  const command = registry.get(id);
  if (!command) {
    return "";
  }
  const reason = registry.disabledReason(id);
  if (reason) {
    return `${command.title} — requires ${reason}`;
  }
  const chord = registry.keymap.formatBinding(id);
  return chord ? `${command.title} (${chord})` : command.title;
}

// ─── View: Open in Browser ───────────────────────────────────────────────────

/**
 * Where `View: Open in Browser` would go — the site-relative PATH, not a URL — or the sentence
 * explaining why it cannot go anywhere.
 *
 * A path rather than a URL because the origin is not this command's to know: the built site is
 * served by the backend, on a port of its own, and the build call is what names it.
 */
export type BrowserTarget =
  | {
      path: string;
      /**
       * Present when the address is a harness rather than a route: a component or a layout run on
       * its own (§4.5). Only a backend that previews the working tree can answer one, and what the
       * author is told names the document, because the address carries test values nobody wants
       * read back to them.
       */
      harness?: { documentPath: string; kind: "component" | "layout"; dropped: boolean };
    }
  | { reason: string };

/**
 * The harness target for a component or a layout, with a component's test values in its address.
 *
 * A component's test values are the state values set for the canvas on its props
 * (`canvas.setStateValue`): the values the canvas draws it with are the values it runs with. A
 * value set on an entry that is not a prop stays on the canvas, since the harness hands an instance
 * its props and nothing else.
 *
 * The address is `@jxsuite/protocol`'s to spell, because a backend reads what this writes. Values
 * too large for an address are left out and reported, and the component opens with its defaults,
 * which is still the component running.
 */
function harnessTarget(tab: Tab, documentPath: string, kind: "component" | "layout") {
  const { dropped, path } = harnessAddress(
    documentPath,
    kind === "component" ? componentTestValues(tab) : null,
  );
  return { harness: { documentPath, dropped, kind }, path };
}

/**
 * The state values set for the canvas on a component's props, or null when none is set. Only a prop
 * that is still a plain entry carries one, the rule the canvas draws by (`withStateValues`) and the
 * popover lists by: a value left on a prop since turned into a request or a server entry is drawn
 * by neither, so the harness does not run with it either.
 */
function componentTestValues(tab: Tab): Record<string, JsonValue> | null {
  const set = tab.session.ui.stateValues;
  const entries = tab.doc.document.state ?? {};
  const props = Object.fromEntries(
    componentPropEntries(tab.doc.document).flatMap(({ name }) => {
      const value = set[name];
      return value === undefined || !isPlainStateEntry(entries[name])
        ? []
        : [[name, value] as const];
    }),
  );
  return Object.keys(props).length > 0 ? props : null;
}

/**
 * Resolve the active document to the ROUTE its built page will be published at.
 *
 * The path mirrors the compiler's own `documentUrlPattern` plus the project's `trailingSlash`
 * setting, so it is the URL every link inside the built site already points at — which is exactly
 * why the reader can then browse from it.
 *
 * A component or a layout resolves to its HARNESS address instead, which a backend that previews
 * the working tree answers by running the document alone. Everything else resolves to a REASON
 * rather than to nothing: a disabled control the user can hover is discoverable, an absent one is
 * not.
 *
 * @docs studio/design/components
 */
export function openInBrowserTarget(tab: Tab | null): BrowserTarget {
  const documentPath = tab?.documentPath?.replace(/^\.\//, "");
  if (!tab || !documentPath) {
    return { reason: "Open a page to view it in a browser." };
  }
  if (!projectState?.isSiteProject) {
    return { reason: "This project does not build a site." };
  }
  /* A component and a layout have no route, and each has an address all the same: the backend
     runs it alone, a component with this tab's test values and a layout around placeholder
     content. It is how a component's real handlers are run (§4.5). */
  if (documentPath.startsWith("components/")) {
    return harnessTarget(tab, documentPath, "component");
  }
  if (documentPath.startsWith("layouts/")) {
    return harnessTarget(tab, documentPath, "layout");
  }
  if (!documentPath.startsWith("pages/")) {
    return {
      reason: `Only pages, components and layouts open in a browser — ${documentPath} is none of them.`,
    };
  }
  let route = documentUrlPattern(documentPath);
  if (route.includes("*")) {
    return { reason: "Catch-all routes match many pages — open a generated one instead." };
  }
  const params = dynamicRouteParams(documentPath);
  if (params.length > 0) {
    const chosen: Record<string, string> = tab.session.ui.previewParams;
    const missing = params.filter((name) => !chosen[name]);
    if (missing.length > 0) {
      const names = missing.map((name) => `:${name}`).join(", ");
      return { reason: `Pick a value for ${names} to open one of this route's pages.` };
    }
    route = route.replaceAll(/:(\w+)/g, (_m, name: string) => encodeURIComponent(chosen[name]!));
  }
  /* The page's URL, not its file's path.
     This used to answer `${origin}/dist${route}/index.html` — the compiler's OUTPUT PATH — and the
     browser then did exactly what a built page's own markup tells it to: a stylesheet at
     `/components/demo.css` and a link to `/basics/counter` are ROOT-absolute, so from a `/dist/…`
     URL the first 404s against the server root and the second leaves the site. Measured before the
     fix: the page 200, its CSS 404, its first link 404. */
  const trailingSlash = projectState.projectConfig?.build?.trailingSlash ?? "always";
  return { path: route === "/" ? "/" : trailingSlash === "always" ? `${route}/` : route };
}

/**
 * Run `View: Open in Browser`, reporting the blocking reason when there is one.
 *
 * Exported as the implementation the bootstrap hands to the record — the ⌘⇧O chord is the record's
 * `keybinding` now, so the bespoke `document.addEventListener("keydown", …)` this file used to
 * install (with its own `isModalOpen()` guard, its own shift test and no way to be rebound) is
 * deleted.
 */
export async function runOpenInBrowser() {
  const target = openInBrowserTarget(activeTab.value ?? null);
  if (!("path" in target)) {
    notify.warn(target.reason, { key: OPEN_IN_BROWSER, source: "Preview" });
    return;
  }
  const platform = hasPlatform() ? getPlatform() : null;
  if (!platform?.previewSite && !platform?.buildSite) {
    notify.warn("This backend cannot preview the site.", {
      key: OPEN_IN_BROWSER,
      source: "Preview",
    });
    return;
  }

  /* A LIVE preview is what this action is for, and a build is the fallback for a backend that
     cannot do one. The two answer different questions: "what does this page look like at its real
     URL?" wants the tree as it stands, and "does my site build?" is `Build Site`. */
  if (platform.previewSite) {
    await runLivePreview(platform.previewSite, target);
    return;
  }
  if (target.harness) {
    /* A build has pages and nothing else: a component is compiled into the pages that use it and
       a layout into the pages it wraps, so there is no built address to open for either. */
    notify.warn(
      `This backend cannot run a ${target.harness.kind} on its own — open a page that uses it.`,
      { key: OPEN_IN_BROWSER, source: "Preview" },
    );
    return;
  }
  await runBuiltPreview(platform.buildSite!, target.path);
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
    notify.warn(`Built with ${result.errors.length} error(s): ${result.errors[0]}`, {
      key: BUILD_SITE,
      source: "Build",
    });
    return;
  }
  notify.success(`Built ${result.routes} page(s), ${result.files} file(s).`, {
    key: BUILD_SITE,
    source: "Build",
  });
}

/** One notification key for the build, kept apart so a build report never replaces a preview's. */
const BUILD_SITE = "project.buildSite";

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
  const dirty = shell.git.status?.files.length ?? 0;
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

/** The primary verb cluster: exactly what declared `commandbar/primary`, in the registry's order. */
function projectPrimary(registry: CommandRegistry | null): PrimaryProjection[] {
  if (!registry) {
    return [];
  }
  return registry
    .forPlacement("commandbar/primary")
    .filter((command) => registry.isVisible(command.id))
    .map((command) => ({
      disabled: !registry.isEnabled(command.id),
      hasIcon: Boolean(command.icon),
      group: command.group ?? "",
      icon: command.icon ?? "",
      id: command.id,
      title: command.title,
      tooltip: commandTooltip(registry, command.id),
    }));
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

/** The commands the bar draws: the first {@link _kept} units. */
function shownPrimary(): PrimaryProjection[] {
  const units = primaryUnits(_projected);
  const shown = new Set(units.slice(0, _kept).flat());
  return _projected.filter((entry) => shown.has(entry.id));
}

/** The commands the bar gave up, which the Studio menu draws. */
function yieldedIds(): Set<string> {
  const shown = new Set(shownPrimary().map((entry) => entry.id));
  return new Set(_projected.filter((entry) => !shown.has(entry.id)).map((entry) => entry.id));
}

/**
 * How many units of the primary cluster the bar keeps. Pure over measured widths: while `slack` is
 * short the last kept unit leaves, and a yielded unit returns only when the slack covers its width
 * plus `hysteresis`, so one measurement after the other writes nothing (a fixed point, not a
 * loop).
 *
 * @param widths Each unit's drawn width.
 * @param kept How many units are kept now.
 * @param slack The room left beyond what the pill needs; negative when the bar is crowded.
 */
export function fitPrimary(
  widths: readonly number[],
  kept: number,
  slack: number,
  hysteresis: number = FIT_HYSTERESIS,
): number {
  let room = slack;
  let count = Math.min(kept, widths.length);
  while (room < 0 && count > 0) {
    count -= 1;
    room += widths[count]!;
  }
  while (count < widths.length && room >= widths[count]! + hysteresis) {
    room -= widths[count]!;
    count += 1;
  }
  return count;
}

/** Measure the bar and give up, or take back, whole units of the primary cluster. */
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
    _widths.set(button.dataset.commandId!, rectOf(button).width + CLUSTER_GAP);
  }
  const units = primaryUnits(_projected);
  if (units.flat().some((id) => !_widths.has(id))) {
    /* A command never drawn has no width yet: draw them all, and the cluster's own resize runs the
       fit again against real boxes. */
    _kept = units.length;
    scope.primary = shownPrimary();
    return;
  }
  const spacers = [...root.querySelectorAll<HTMLElement>('[part="spacer"]')];
  const center = root.querySelector<HTMLElement>('[part="center"]');
  const room =
    spacers.reduce((sum, spacer) => sum + rectOf(spacer).width, 0) +
    (center ? rectOf(center).width : 0) -
    PILL_FLOOR -
    Math.max(0, root.scrollWidth - root.clientWidth);
  const widths = units.map((ids) => ids.reduce((sum, id) => sum + _widths.get(id)!, 0));
  const next = fitPrimary(widths, Math.min(_kept, units.length), room);
  if (next !== _kept) {
    _kept = next;
    scope.primary = shownPrimary();
    const registry = activeRegistry();
    if (_menu && registry) {
      _menu.setRows(studioMenuRows(registry));
    }
  }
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
        selected: !shell.docks[dock.dock].collapsed,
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
  if (given.length > 0 && rest.length > 0) {
    rest[0]!.dividerAbove = true;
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
    label: "Studio menu",
    onClosed: (closed) => {
      if (_menu !== closed) {
        return;
      }
      _menu = null;
      scope.menuOpen = false;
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
  scope.menuOpen = true;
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
        rerender: () => {
          if (_state) {
            _state.settingsOpen = isSettingsMenuOpen();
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
    settingsOpen: false,
    settingsVisible: false,
    windowControl: (action) => {
      windowControls()?.[action]();
    },
    quickDisabled: true,
    quickTooltip: "",
    quickVisible: false,
    workspace: "",
    workspaces: [],
    workspacesVisible: false,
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
 * @param rootEl The `#toolbar` host, stamped `commandbar` by the frame (`shell/tree.ts`).
 * @param _ctx Ignored — see {@link ToolbarCtx}.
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
      void shell.docks.bottom.collapsed;
      void shell.git.status;
      void shell.layoutSelection;
      // The pill's selection segment names a Styles specimen's tag (`selectionSegmentLabel`).
      void shell.stylebook.selection;
      // The workspace tabs follow the shell, so a switch made by a chord, a script or a tab's
      // Activation repaints the selected tab.
      void shell.workspace;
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
  _kept = Number.POSITIVE_INFINITY;
  _widths.clear();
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
