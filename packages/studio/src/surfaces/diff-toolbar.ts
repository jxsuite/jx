/// <reference lib="dom" />
/**
 * The Compare view's bar, as a mounted document.
 *
 * This is the adapter. `canvas/diff-toolbar.ts` is the flow — what the count means for the half
 * that is showing, which step is reachable, whether a comparison has a visual half at all, and what
 * a step does to both artboards — and this is the surface it draws into: a reactive scope of
 * already-formatted strings and booleans, and a mount that survives every redraw.
 *
 * **One mount per pane, not per redraw.** The bar re-renders on every step, and a step must never
 * go through `renderCanvas`: that rebuilds the stage and remounts both artboard iframes, tearing
 * down the very documents it is trying to move you through. A remount here would be the same defect
 * one level down, so a redraw writes the scope and the document reconciles itself.
 *
 * @docs studio/publish/source-control
 */

import { reactive } from "../reactivity";
import { mountSurface, registerSurface } from "../ui/surface";
import diffToolbarDoc from "./diff-toolbar.jxn?document";
import type { SurfaceHandle } from "../ui/surface";
import type { AriaBoolean, Shown } from "../ui/surface-states";

registerSurface("diff-toolbar", diffToolbarDoc);

/** Everything the bar draws, as one value. Every field is already a string or a boolean. */
export interface DiffToolbarView {
  /**
   * Whether the Visual/Code pair is a choice or a statement.
   *
   * A file the canvas cannot draw has one half and no alternative, and a control that cannot move
   * is not drawn as a control — the rule a one-value axis follows everywhere else. The Visual
   * button is never drawn disabled.
   */
  viewMode: "static" | "choice";
  /** `"true"` / `"false"`, because a radio's checkedness is a tri-state on the kit's button. */
  visualChecked: AriaBoolean;
  codeChecked: AriaBoolean;
  /** "No changes", "12 changes", "3 of 12", or what the Code half reports instead. */
  countLabel: string;
  /** Whether there is anywhere to step. With nothing to walk, the count stands alone. */
  stepper: Shown;
  prevDisabled: boolean;
  nextDisabled: boolean;
  /** No change has been stepped to yet, so there is none before it either. */
  unstepped: boolean;
  /** Whether a sibling group was too large to pair up, so some changes read as add/remove. */
  degraded: Shown;
  /** Whether document settings moved — root keys, which have no node to tint. */
  rootKeys: Shown;
  /** "Changed: state, $media" — the tooltip on the root-key note. */
  rootKeysTitle: string;
}

/** What a control asks the flow to do. Every one of them is a decision the flow owns. */
export interface DiffToolbarActions {
  showVisual: () => void;
  showCode: () => void;
  previous: () => void;
  next: () => void;
}

export interface DiffToolbarSurfaceHandle {
  /** Resolves with the document's root once it has rendered. */
  ready: Promise<HTMLElement>;
  update: (view: DiffToolbarView) => void;
  dispose: () => void;
}

/** The scope the document reads: {@link DiffToolbarView} plus the actions its controls call. */
interface DiffToolbarScope extends DiffToolbarView, DiffToolbarActions {
  /** Each stepper button's tooltip: its name, or why it cannot step. */
  prevHint: string;
  nextHint: string;
}

/** Write a projection into the scope. */
function project(scope: DiffToolbarScope, view: DiffToolbarView): void {
  scope.viewMode = view.viewMode;
  scope.visualChecked = view.visualChecked;
  scope.codeChecked = view.codeChecked;
  scope.countLabel = view.countLabel;
  scope.stepper = view.stepper;
  scope.prevDisabled = view.prevDisabled;
  scope.nextDisabled = view.nextDisabled;
  const first = view.unstepped ? "No change is selected yet" : "This is the first change";
  scope.prevHint = view.prevDisabled ? first : "Previous change";
  scope.nextHint = view.nextDisabled ? "This is the last change" : "Next change";
  scope.degraded = view.degraded;
  scope.rootKeys = view.rootKeys;
  scope.rootKeysTitle = view.rootKeysTitle;
}

/**
 * Mount the bar into `host`, wired to `actions`.
 *
 * The host is CLEARED first: this document is the whole of what the bar shows.
 *
 * @param {HTMLElement} host - The stage's floating toolbar slot
 * @param {DiffToolbarView} view - What to draw right now
 * @param {DiffToolbarActions} actions - What each control does
 * @returns {DiffToolbarSurfaceHandle}
 */
export function mountDiffToolbarSurface(
  host: HTMLElement,
  view: DiffToolbarView,
  actions: DiffToolbarActions,
): DiffToolbarSurfaceHandle {
  host.replaceChildren();
  const scope: DiffToolbarScope = reactive<DiffToolbarScope>({
    codeChecked: "false",
    countLabel: "",
    degraded: "hidden",
    next: actions.next,
    nextDisabled: true,
    nextHint: "Next change",
    prevDisabled: true,
    unstepped: true,
    prevHint: "Previous change",
    previous: actions.previous,
    rootKeys: "hidden",
    rootKeysTitle: "",
    showCode: actions.showCode,
    showVisual: actions.showVisual,
    stepper: "hidden",
    viewMode: "choice",
    visualChecked: "true",
  });
  project(scope, view);

  let mounted: SurfaceHandle | null = null;
  let disposed = false;
  const ready = mountSurface("diff-toolbar", scope, host).then((surface) => {
    /* SAFETY: `diff-toolbar.json`'s root definition is a `div` element, so the runtime mounts an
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
