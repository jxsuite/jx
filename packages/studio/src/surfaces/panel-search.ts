/// <reference lib="dom" />
/**
 * The Search surface: the Navigator's Search panel, as a Jx document over the kit.
 *
 * This is the adapter. `panels/search-panel.ts` keeps the panel: what matches, how hits are grouped
 * and cut into snippets, what the summary says and what a press does. It hands this module a
 * projection (the query, whether a project is open, a progress line, the summary and the groups
 * with each hit already split into `before`, `match` and `after`) and the document renders it.
 *
 * **The container is not cleared.** A panel body is a node lit renders into, and its comment
 * markers are how lit finds its own content again, so the document is APPENDED and it is the
 * panel's business to take it down when the Navigator paints another panel into the same host (the
 * rule `surfaces/panel-problems.ts` states).
 *
 * @docs studio/interface
 */

import { reactive } from "../reactivity";
import { mountSurface, registerSurface } from "../ui/surface";
import searchDoc from "./panel-search.jxn?document";
import type { SurfaceHandle } from "../ui/surface";

registerSurface("panel-search", searchDoc);

/** One match, as the document draws it. Every field is a value. */
export interface SearchHitView {
  /** The reconcile key, and what a press hands back. */
  id: string;
  before: string;
  match: string;
  after: string;
  /** The kind's field and the element's Outline label, as one second line. */
  detail: string;
  /** The tooltip: the full string the match is in. */
  title: string;
}

/** One file and its hits. */
export interface SearchGroupView {
  file: string;
  /** "3" or "3 of 12 shown" is the summary's job; the group says how many hits it holds. */
  count: string;
  fileTitle: string;
  hits: SearchHitView[];
}

/** What the panel says the surface should be showing right now. */
export interface SearchValues {
  hasProject: boolean;
  query: string;
  /** `idle` with no query, `results` with one. */
  view: "idle" | "results";
  hasProgress: boolean;
  progress: string;
  summary: string;
  groups: SearchGroupView[];
}

/** What a control can ask the panel to do. */
export interface SearchActions {
  setQuery: (query: string) => void;
  openFile: (file: string) => void;
  openHit: (id: string) => void;
  openProject: () => void;
}

export interface SearchSurfaceHandle {
  /** Bring the mounted document up to date with a whole projection. */
  update: (values: SearchValues) => void;
  /** Whether the document this mounted is still standing in the container it was given. */
  connected: () => boolean;
  /** Take the document down. Idempotent. */
  dispose: () => void;
}

/** The scope the document reads: the projection and the four things a control can ask for. */
export interface SearchScope extends SearchValues, SearchActions {}

/** Write a projection into the scope. */
function project(scope: SearchScope, values: SearchValues): void {
  scope.hasProject = values.hasProject;
  scope.query = values.query;
  scope.view = values.view;
  scope.hasProgress = values.hasProgress;
  scope.progress = values.progress;
  scope.summary = values.summary;
  scope.groups = values.groups;
}

/** Mount the Search document into `container`, the panel body the Navigator just painted. */
export function mountSearchSurface(
  container: HTMLElement,
  values: SearchValues,
  actions: SearchActions,
): SearchSurfaceHandle {
  const scope = reactive<SearchScope>({
    ...actions,
    groups: [],
    hasProgress: false,
    hasProject: false,
    progress: "",
    query: "",
    summary: "",
    view: "idle",
  });
  project(scope, values);

  let mounted: SurfaceHandle | null = null;
  let disposed = false;
  void mountSurface("panel-search", scope, container).then((surface) => {
    if (disposed) {
      surface.dispose();
      return;
    }
    mounted = surface;
  });

  return {
    /* While the mount is in flight there is nothing in the container to ask about, so the answer is
       whether this handle is still wanted; once mounted, whether the root is still where it was
       put. */
    connected: () => !disposed && (mounted === null || mounted.root.parentNode === container),
    dispose() {
      disposed = true;
      mounted?.dispose();
      mounted = null;
    },
    update: (values_) => {
      project(scope, values_);
    },
  };
}
