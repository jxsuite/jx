/// <reference lib="dom" />
/**
 * The data section's actions row, as a mounted document.
 *
 * This is the adapter. `panels/data-grid.ts` is the flow — which section keys are data-domain,
 * whether the platform serves the data routes, what a test returned, what a push does — and this is
 * the row it draws into `surfaces/settings-contributed.jxn`'s actions host.
 *
 * **The seam did not move; what fills it did.** The generic contributed-section renderer stays
 * extension-agnostic: it draws an empty host and hands it to whoever contributed the actions. That
 * host used to be lit-rendered on every redraw, so it is now MOUNTED once per host and projected on
 * every redraw — which is also what stops a redraw arriving mid-test from replacing the row and
 * losing the button the reader has their pointer on.
 *
 * @docs studio/data/grid
 */

import { reactive } from "../reactivity";
import { mountSurface, registerSurface } from "../ui/surface";
import dataActionsDoc from "./data-actions.jxn?document";
import type { SurfaceHandle } from "../ui/surface";
import type { Shown } from "../ui/surface-states";

registerSurface("data-actions", dataActionsDoc);

/** Everything the row draws. */
export interface DataActionsView {
  /** The push and the data grid belong to the data sections; another section only tests. */
  dataState: Shown;
  /** A section whose entries are connections can test one; the data section has none to name. */
  testState: Shown;
  /** "Test Connection", or "Testing…" while one is in flight. */
  testLabel: string;
  testBusy: boolean;
  testDisabled: boolean;
  /** Why the button cannot act; empty while it can. The same holds for the two below. */
  testHint: string;
  /** A store's optimized sizes can be made and removed; no other section has any. */
  upkeepState: Shown;
  /** "Optimize images", or how far the pass is while one runs. */
  optimizeLabel: string;
  optimizeBusy: boolean;
  optimizeDisabled: boolean;
  optimizeHint: string;
  pruneBusy: boolean;
  pruneDisabled: boolean;
  pruneHint: string;
  resultState: Shown;
  /** `"true"` or `"false"` — a word, because a document switches and styles on words. */
  resultOk: string;
  /** "main: connected", or "main: could not reach the host". */
  resultText: string;
  /** The failure in full, when the sentence was shortened. */
  resultTitle: string;
}

/** What a press asks the flow to do. */
export interface DataActionsCallbacks {
  test: () => void;
  push: () => void;
  openGrid: () => void;
  optimize: () => void;
  prune: () => void;
}

export interface DataActionsSurfaceHandle {
  ready: Promise<HTMLElement>;
  update: (view: DataActionsView) => void;
  dispose: () => void;
}

interface DataActionsScope extends DataActionsView, DataActionsCallbacks {}

/** Write a projection into the scope. */
function project(scope: DataActionsScope, view: DataActionsView): void {
  scope.dataState = view.dataState;
  scope.testState = view.testState;
  scope.testLabel = view.testLabel;
  scope.testBusy = view.testBusy;
  scope.testDisabled = view.testDisabled;
  scope.testHint = view.testHint;
  scope.upkeepState = view.upkeepState;
  scope.optimizeLabel = view.optimizeLabel;
  scope.optimizeBusy = view.optimizeBusy;
  scope.optimizeDisabled = view.optimizeDisabled;
  scope.optimizeHint = view.optimizeHint;
  scope.pruneBusy = view.pruneBusy;
  scope.pruneDisabled = view.pruneDisabled;
  scope.pruneHint = view.pruneHint;
  scope.resultState = view.resultState;
  scope.resultOk = view.resultOk;
  scope.resultText = view.resultText;
  scope.resultTitle = view.resultTitle;
}

/**
 * Mount the actions row into `host`.
 *
 * @param {HTMLElement} host - The section document's actions island
 * @param {DataActionsView} view - What to draw right now
 * @param {DataActionsCallbacks} actions - What each press does
 * @returns {DataActionsSurfaceHandle}
 */
export function mountDataActionsSurface(
  host: HTMLElement,
  view: DataActionsView,
  actions: DataActionsCallbacks,
): DataActionsSurfaceHandle {
  const scope: DataActionsScope = reactive<DataActionsScope>({
    dataState: "hidden",
    openGrid: actions.openGrid,
    optimize: actions.optimize,
    optimizeLabel: "Optimize images",
    prune: actions.prune,
    push: actions.push,
    resultOk: "false",
    resultState: "hidden",
    resultText: "",
    resultTitle: "",
    test: actions.test,
    testBusy: false,
    testDisabled: false,
    testHint: "",
    testLabel: "Test Connection",
    testState: "hidden",
    optimizeBusy: false,
    optimizeDisabled: false,
    optimizeHint: "",
    pruneBusy: false,
    pruneDisabled: false,
    pruneHint: "",
    upkeepState: "hidden",
  });
  project(scope, view);

  let mounted: SurfaceHandle | null = null;
  let disposed = false;
  const ready = mountSurface("data-actions", scope, host).then((surface) => {
    /* SAFETY: `data-actions.json`'s root definition is a `div` element, so the runtime mounts an
       HTMLElement; a `Text` root only comes from a document whose root is a bare string. */
    const root = surface.root as HTMLElement;
    if (disposed) {
      surface.dispose();
      return root;
    }
    mounted = surface;
    return root;
  });

  return {
    dispose() {
      disposed = true;
      mounted?.dispose();
      mounted = null;
    },
    ready,
    update: (next) => project(scope, next),
  };
}
