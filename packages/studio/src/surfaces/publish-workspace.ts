/// <reference lib="dom" />
/**
 * The Publish workspace, as a mounted document (studio.md §22.8).
 *
 * This is the adapter. `publish/publish-workspace.ts` is the flow: which sub-tab is showing, what
 * the change list, the checks, the destinations, the deployments, the branches and the hosting rows
 * say, and what every control does. It hands this module one projection, and this module hands the
 * document a scope and reports the one node the flow needs to hold.
 *
 * **One island, through `onNodeCreated`.** Hosting's build adapter is the Deploy section that moved
 * here from Project Settings (§17.1), mounted by `settings/project-sections.ts` into a box this
 * document draws and never fills (`adapter-island`). The node is announced as it is created, which
 * is the one seam for a node a document made (`studio-ui-guidelines.md` §9.4); a node found by
 * selector once would be detached DOM the moment the Hosting case was switched away and back.
 *
 * **The host is cleared**, for the reason `surfaces/media-library.ts` gives: the pane's stage is
 * handed to whichever mode owns it whole.
 *
 * @docs studio/publish
 */

import { isString } from "@jxsuite/schema/guards";
import { commandControl } from "../commands/projection";
import type { CommandControlView } from "../commands/projection";
import { reactive } from "../reactivity";
import { mountSurface, registerSurface } from "../ui/surface";
import publishWorkspaceDoc from "./publish-workspace.jxn?document";
import type { JxElement } from "@jxsuite/schema/types";
import type { SurfaceHandle } from "../ui/surface";
import type { CommitRow } from "../publish/source-control";
import type { DestinationChoice } from "../publish/publish-changes";
import type { PublishDestination, PublishTab } from "../publish/publish-ids";
import type { DeployStepRowView } from "./panel-deploy-checklist";
import type { ActivityRowView } from "./panel-activity";
import type { AriaBoolean, Listed } from "../ui/surface-states";

registerSurface("publish-workspace", publishWorkspaceDoc);

/** One sub-tab in the strip. */
export interface PublishTabRow {
  value: PublishTab;
  label: string;
}

/** Which part of the document a mount draws (studio.md §22.8). */
export type PublishLayout = "home" | "head" | "changes" | "change" | "notice" | "side";

/** One change, as Review changes' list draws it. */
export interface ReviewItemRow {
  key: string;
  path: string;
  /** `new`, `edit`, `delete` or `rename`: the tag's colour. */
  tag: string;
  /** The tag's word: NEW, EDIT, DELETE, RENAME. */
  tagLabel: string;
  label: string;
  kind: string;
  included: boolean;
  includeLabel: string;
  /** Whether the centre shows it, as `data-selected` reads it. */
  selected: AriaBoolean;
  discardLabel: string;
  cannotDiscard: boolean;
  /** The discard button's tooltip: what it does, or why it cannot. */
  discardHint: string;
}

/** The heading over the centre: the change the comparison is of. */
export interface ReviewChangeView {
  tag: string;
  tagLabel: string;
  label: string;
  url: string;
  summary: string;
}

/** The centre when there is nothing to compare. */
export interface ReviewNoticeView {
  text: string;
  hasImage: boolean;
  image: string;
  imageAlt: string;
}

/** One check, with its glyph and the one button that resolves it. */
export interface PublishCheckRow {
  key: string;
  state: string;
  /** A kit icon name (`check`, `x`, `spinner`, `warning-circle`, `question`). */
  icon: string;
  /** The state in words, the icon's accessible name: "Passed", "To do", "Not checked yet". */
  iconLabel: string;
  text: string;
  hasAction: boolean;
  actionLabel: string;
  actionTitle: string;
  actionDisabled: boolean;
  /** Why the button is off, or "" while it may run. */
  actionHint: string;
}

/** A command, drawn as a button: its id, its own title, and whether it may run now. */
export interface CommandButtonRow {
  id: string;
  label: string;
  /** The tooltip: the title, or the title and the reason it is refused. */
  title: string;
  disabled: boolean;
  /** Why it is off, or "" while it may run. */
  hint: string;
}

/** One deployment, in History or under Branch previews. */
export interface DeploymentRow {
  key: string;
  /** "2h ago". */
  when: string;
  /** "Production", or the preview's branch. */
  label: string;
  environment: string;
  /** The state in words: "Live", "Replaced", "Ready", "Building…", "Failed" or "Canceled". */
  status: string;
  /** What the host reported, as its stage and status ("deploy: success"): the status's tooltip. */
  statusDetail: string;
  /** The stage's status alone, for its colour: `success`, `failure`, `active`… */
  statusKey: string;
  url: string;
  openLabel: string;
}

/** One branch: a local one, or one only a remote holds. */
export interface BranchRow {
  key: string;
  name: string;
  current: boolean;
  /** For the current branch: "2 ahead, 1 behind" or "Up to date". */
  note: string;
  /** For any other: "Switch", or "Switch and reload" where a branch is a session. */
  switchLabel: string;
  /** The switch button's accessible name, which names the branch: "Switch to feature". */
  switchName: string;
  /** This branch is the one being switched to. */
  switching: boolean;
  switchDisabled: boolean;
  /** Why it is off, or "" while it may run. */
  switchHint: string;
}

/** Everything the document draws, as one value. */
/** One Hosting setup step's state, and the word it is marked with. */
export interface SetupStepState {
  state: "done" | "todo";
  label: string;
}

/** A source-control record as a button, plus what it is doing. */
export interface SourceControl extends CommandControlView {
  /** The reader started this one and it has not finished. */
  loading: boolean;
  /** Why it is off, or "" while it may run. */
  reason: string;
}

/** The source-control records the document draws, each projected once. */
export interface SourceControls {
  init: SourceControl;
  createRepository: SourceControl;
  push: SourceControl;
  pull: SourceControl;
  refresh: SourceControl;
  clone: SourceControl;
  newBranch: SourceControl;
}

/** What the controls hold before a registry is published: nothing drawn, nothing offered. */
export function emptySourceControls(): SourceControls {
  const none = (id: string): SourceControl => ({
    ...commandControl(null, id),
    loading: false,
    reason: "",
  });
  return {
    clone: none("git.clone"),
    createRepository: none("git.createGithubRepository"),
    init: none("git.init"),
    newBranch: none("git.createBranch"),
    pull: none("git.pull"),
    push: none("git.push"),
    refresh: none("git.refresh"),
  };
}

export interface PublishWorkspaceView {
  /** Which part this mount draws: the home, or one region of Review changes' stage. */
  layout: PublishLayout;
  region: string;
  titleId: string;
  panelId: string;
  /** The region of the destination card, which is the part a screenshot crops to. */
  commitRegion: string;
  destinationId: string;
  tab: PublishTab;
  tabTitle: string;
  tabs: PublishTabRow[];
  headline: string;
  mood: "no-project" | "loading" | "no-repo" | "repo";
  busy: boolean;
  hasError: boolean;
  error: string;
  /** Each source-control control, drawn from its command record (studio-ui-guidelines.md §12.5). */
  controls: SourceControls;
  // Review changes
  syncLabel: string;
  lastUpdated: string;
  hasLastUpdated: boolean;
  remoteState: "remote" | "local";
  incomingState: "some" | "none";
  incomingLabel: string;
  filesState: Listed;
  includedLabel: string;
  allIncluded: boolean;
  someIncluded: boolean;
  items: ReviewItemRow[];
  change: ReviewChangeView;
  notice: ReviewNoticeView;
  commitsState: Listed;
  commits: CommitRow[];
  checks: PublishCheckRow[];
  destination: PublishDestination;
  destinations: DestinationChoice[];
  hasRefusal: boolean;
  refusal: string;
  summary: string;
  primaryLabel: string;
  primaryDisabled: boolean;
  /** Why the primary button is off, or "" while it may run. */
  primaryHint: string;
  /** The primary button's own publish is running. */
  publishing: boolean;
  hasBlocker: boolean;
  blocker: string;
  reviewState: "none" | "opened";
  reviewLine: string;
  reviewUrl: string;
  // Deploys
  hasLiveUrl: boolean;
  liveUrl: string;
  liveNone: string;
  liveSummary: string;
  deployCommands: CommandButtonRow[];
  runningState: "none" | "running";
  /** Each deploy in progress: the Activity record (§16.4), as the Activity feed draws it. */
  running: ActivityRowView[];
  deploysState: "listed" | "loading" | "note";
  deploysNote: string;
  deploysBusy: boolean;
  historyState: Listed;
  history: DeploymentRow[];
  previewsState: Listed;
  previews: DeploymentRow[];
  // Branches
  branchSummary: string;
  hasBranchNote: boolean;
  branchNote: string;
  branchesState: Listed;
  branchesEmpty: string;
  branches: BranchRow[];
  // Hosting
  sourceSummary: string;
  sourceCommands: CommandButtonRow[];
  hostTitle: string;
  hostSummary: string;
  /**
   * Hosting's three setup steps (studio.md §22.8), each `done` or `todo`: the project saved where a
   * host can build it, a host connected, and an address for the site.
   */
  stepSaved: SetupStepState;
  stepHosted: SetupStepState;
  stepAddress: SetupStepState;
  hostCommands: CommandButtonRow[];
  domainState: "set" | "none";
  domain: string;
  domainNote: string;
  checklistSummary: string;
  checklistSteps: DeployStepRowView[];
}

/** What a control asks the flow to do. */
export interface PublishWorkspaceActions {
  selectTab: (tab: string) => void;
  refresh: () => void;
  pull: () => void;
  push: () => void;
  clone: () => void;
  initRepository: () => void;
  createRepository: () => void;
  include: (path: string, included: boolean) => void;
  includeAll: (included: boolean) => void;
  /** Show this change in the centre. */
  pick: (path: string) => void;
  discard: (path: string) => void;
  runCheck: (key: string) => void;
  pickDestination: (value: string) => void;
  editSummary: (value: string) => void;
  publish: () => void;
  openUrl: (url: string) => void;
  run: (commandId: string) => void;
  reloadDeployments: () => void;
  checkout: (name: string) => void;
  newBranch: () => void;
  /** The build adapter's mount box was created. */
  adapterHost: (element: HTMLElement) => void;
  /** Mount the Environment section into the node the document announces for it. */
  environmentHost: (element: HTMLElement) => void;
}

export interface PublishWorkspaceSurfaceHandle {
  ready: Promise<HTMLElement>;
  /** Whether what was mounted is still inside the host (a mount still in flight counts). */
  attached: () => boolean;
  update: (view: PublishWorkspaceView) => void;
  dispose: () => void;
}

/** Where the Branches panel stands: built once its tab has been opened, hidden while it is not. */
const branchesPanel = (tab: PublishTab, drawn: boolean) => ({
  branchesDrawn: drawn || tab === "branches",
  branchesHidden: tab !== "branches",
});

/**
 * The scope the document reads: the view, the panel it keeps, and every action but the node
 * callback.
 */
type PublishWorkspaceScope = PublishWorkspaceView &
  ReturnType<typeof branchesPanel> &
  Omit<PublishWorkspaceActions, "adapterHost" | "environmentHost">;

/** An empty view: what a scope holds before the first projection. */
export function emptyPublishWorkspaceView(): PublishWorkspaceView {
  return {
    allIncluded: false,
    blocker: "",
    branchNote: "",
    branchSummary: "",
    branches: [],
    branchesEmpty: "",
    branchesState: "empty",
    busy: false,
    controls: emptySourceControls(),
    change: { label: "", summary: "", tag: "edit", tagLabel: "", url: "" },
    checklistSteps: [],
    checklistSummary: "",
    checks: [],
    commitRegion: "",
    commits: [],
    commitsState: "empty",
    deployCommands: [],
    deploysBusy: false,
    deploysNote: "",
    deploysState: "note",
    destination: "live",
    destinationId: "",
    destinations: [],
    domain: "",
    domainNote: "",
    domainState: "none",
    error: "",
    filesState: "empty",
    hasBlocker: false,
    hasBranchNote: false,
    hasError: false,
    hasLastUpdated: false,
    hasLiveUrl: false,
    hasRefusal: false,
    headline: "",
    history: [],
    historyState: "empty",
    hostCommands: [],
    hostSummary: "",
    hostTitle: "",
    stepAddress: { label: "", state: "todo" },
    stepHosted: { label: "", state: "todo" },
    stepSaved: { label: "", state: "todo" },
    includedLabel: "",
    items: [],
    lastUpdated: "",
    layout: "home",
    liveNone: "",
    liveSummary: "",
    liveUrl: "",
    mood: "loading",
    notice: { hasImage: false, image: "", imageAlt: "", text: "" },
    panelId: "",
    previews: [],
    previewsState: "empty",
    primaryDisabled: true,
    primaryHint: "",
    primaryLabel: "",
    publishing: false,
    incomingLabel: "",
    incomingState: "none",
    refusal: "",
    region: "",
    remoteState: "local",
    reviewLine: "",
    reviewState: "none",
    reviewUrl: "",
    running: [],
    runningState: "none",
    someIncluded: false,
    sourceCommands: [],
    sourceSummary: "",
    summary: "",
    syncLabel: "",
    tab: "review",
    tabTitle: "",
    tabs: [],
    titleId: "",
  };
}

/** The `part` a definition declares, or `""`. */
function partOf(def: JxElement | string): string {
  const part = isString(def) ? undefined : def.attributes?.["part"];
  return isString(part) ? part : "";
}

/** Give a keyboard lost to a replaced tab strip to the tab now selected. */
function keepTab(tab: string): void {
  const active = document.activeElement;
  if (!active || active === document.body || !active.isConnected) {
    // The new strip can stand in another host than the old one: look across the document.
    document.querySelector<HTMLElement>(`jx-tabs[part="tabs"] jx-tab[data-tab="${tab}"]`)?.focus();
  }
}

/**
 * Mount the Publish workspace into a pane's stage.
 *
 * @param {HTMLElement} host - The pane's stage, emptied first
 * @param {PublishWorkspaceView} view - What to draw right now
 * @param {PublishWorkspaceActions} actions - What each control does
 * @returns {PublishWorkspaceSurfaceHandle}
 */
export function mountPublishWorkspaceSurface(
  host: HTMLElement,
  view: PublishWorkspaceView,
  actions: PublishWorkspaceActions,
): PublishWorkspaceSurfaceHandle {
  host.replaceChildren();
  const { adapterHost, environmentHost, ...controls } = actions;
  const { selectTab } = controls;
  const scope = reactive<PublishWorkspaceScope>({
    ...emptyPublishWorkspaceView(),
    ...branchesPanel(view.tab, false),
    ...controls,
    selectTab: (tab) => {
      const held = host.contains(document.activeElement);
      selectTab(tab);
      if (held) {
        // Review changes draws its own header, so the strip the keyboard was on can be replaced.
        requestAnimationFrame(() => setTimeout(keepTab, 0, tab));
      }
    },
  });
  Object.assign(scope, view);

  let mounted: SurfaceHandle | null = null;
  let disposed = false;
  const ready = mountSurface("publish-workspace", scope, host, {
    onNodeCreated: (element, _path, def) => {
      // `disposed` first: nodes are still created while a mount that was taken down runs out.
      if (disposed || !(element instanceof HTMLElement)) {
        return;
      }
      const part = partOf(def);
      if (part === "adapter-island") {
        adapterHost(element);
      } else if (part === "environment-island") {
        environmentHost(element);
      }
    },
  }).then((surface) => {
    if (disposed) {
      surface.dispose();
    } else {
      mounted = surface;
    }
    /* SAFETY: `publish-workspace.json`'s root definition is a `div` element, so the runtime mounts
       an HTMLElement; a `Text` root only comes from a document whose root is a bare string. */
    return surface.root as HTMLElement;
  });

  return {
    attached: () => {
      if (disposed) {
        return false;
      }
      const root = mounted?.root;
      return root === undefined ? true : root instanceof HTMLElement && host.contains(root);
    },
    dispose() {
      disposed = true;
      mounted?.dispose();
      mounted = null;
    },
    ready,
    update: (next) => {
      Object.assign(scope, next, branchesPanel(next.tab, scope.branchesDrawn));
    },
  };
}
