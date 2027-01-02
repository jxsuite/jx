/// <reference lib="dom" />
/**
 * The Environment surface: Publish › Hosting's list of the variables the project's server code
 * reads, and the one form that writes them (extensions.md §13.2).
 *
 * This is the adapter. `settings/environment-section.ts` reads the platform and decides what each
 * write means; this module holds the scope the document reads, and the typed value. **The value
 * never reaches the scope's rows**: the field is bound to `draftShown`, which is echoed as the
 * reader types (so emptying it after a write is a real change the binding carries out) and held
 * here otherwise, out of every projection.
 *
 * @docs framework/site/environment
 */

import { reactive } from "../reactivity";
import { mountSurface, registerSurface } from "../ui/surface";
import environmentDoc from "./settings-environment.jxn?document";
import type { SurfaceHandle, SurfaceOption } from "../ui/surface";

registerSurface("settings-environment", environmentDoc);

/** One variable as the list draws it. */
export interface EnvironmentRowView {
  name: string;
  /** Who needs it, joined for reading. */
  neededBy: string;
  /** Whether this machine has it, in words. */
  local: string;
  /** Whether the Cloudflare deployment has it, in words. */
  remote: string;
}

/** What the section says the surface should show. */
export interface EnvironmentValues {
  rows: EnvironmentRowView[];
  /** The variable the form writes. */
  selected: string;
  /** Whether it is a secret, so its value is typed into a masked field. */
  selectedSecret: boolean;
  /** A line about where things stand: loading, what is missing, or that all is set. */
  status: string;
  error: string;
  /** Whether this host can save a secret locally (it has a `.dev.vars` store). */
  canSaveLocal: boolean;
  /** Why this host cannot reach the Cloudflare deployment; `""` when it can. */
  pushBlocked: string;
}

/** What each control does. The value typed is handed over, and never kept by the section. */
export interface EnvironmentActions {
  select: (name: string) => void;
  saveLocal: (value: string) => void;
  pushRemote: (value: string) => void;
  saveProject: (value: string) => void;
  refresh: () => void;
}

export interface EnvironmentSurfaceHandle {
  /** Bring the document up to date. A key left out is left alone. */
  update: (patch: Partial<EnvironmentValues>) => void;
  /** Empty the value field, after a write took what it held. */
  clearValue: () => void;
  /** Whether the document is still standing in the container it was given. */
  connected: () => boolean;
  /** Take the document down. Idempotent. */
  dispose: () => void;
}

/**
 * The scope the document reads. The `cannot*` flags, hints, `valueType` and `options` are derived
 * here.
 */
export interface EnvironmentScope {
  rows: EnvironmentRowView[];
  options: SurfaceOption[];
  selected: string;
  valueType: "password" | "text";
  draftShown: string;
  status: string;
  error: string;
  hasError: boolean;
  cannotSaveLocal: boolean;
  cannotPush: boolean;
  cannotSaveProject: boolean;
  /** Why each button is refused; `""` while it is not. */
  saveLocalHint: string;
  pushHint: string;
  saveProjectHint: string;
  select: (name: string) => void;
  setDraft: (value: string) => void;
  saveLocal: () => void;
  pushRemote: () => void;
  saveProject: () => void;
  refresh: () => void;
}

/** What the buttons depend on that the document does not draw: held by the adapter, not the scope. */
interface EnvironmentInputs {
  selectedSecret: boolean;
  canSaveLocal: boolean;
  pushBlocked: string;
}

/** Recompute what the buttons may do from what is selected and typed. */
function derive(scope: EnvironmentScope, inputs: EnvironmentInputs): void {
  const unchosen = scope.selected === "" ? "Choose a variable first" : "";
  const untyped = scope.draftShown === "" ? "Type a value first" : "";
  const secret = inputs.selectedSecret;
  scope.valueType = secret ? "password" : "text";
  scope.saveLocalHint = inputs.canSaveLocal
    ? unchosen || untyped
    : "This platform cannot store a secret on this machine";
  scope.pushHint =
    inputs.pushBlocked ||
    unchosen ||
    (secret ? "" : "Only a secret is pushed to Cloudflare") ||
    untyped;
  scope.saveProjectHint =
    unchosen || (secret ? "A secret is never saved in the project file" : "") || untyped;
  scope.cannotSaveLocal = scope.saveLocalHint !== "";
  scope.cannotPush = scope.pushHint !== "";
  scope.cannotSaveProject = scope.saveProjectHint !== "";
}

/** Write a patch into the scope and the adapter's inputs. */
function project(
  scope: EnvironmentScope,
  inputs: EnvironmentInputs,
  patch: Partial<EnvironmentValues>,
): void {
  if (patch.rows !== undefined) {
    scope.rows = patch.rows;
    scope.options = patch.rows.map((row) => ({ label: row.name, value: row.name }));
  }
  if (patch.selected !== undefined) {
    scope.selected = patch.selected;
  }
  if (patch.selectedSecret !== undefined) {
    inputs.selectedSecret = patch.selectedSecret;
  }
  if (patch.status !== undefined) {
    scope.status = patch.status;
  }
  if (patch.error !== undefined) {
    scope.error = patch.error;
    scope.hasError = patch.error !== "";
  }
  if (patch.canSaveLocal !== undefined) {
    inputs.canSaveLocal = patch.canSaveLocal;
  }
  if (patch.pushBlocked !== undefined) {
    inputs.pushBlocked = patch.pushBlocked;
  }
  derive(scope, inputs);
}

/**
 * Mount the Environment document into `container`, clearing it first.
 *
 * @param container - The node Hosting announced for the section.
 * @param values - What to draw.
 * @param actions - What each control does.
 */
export function mountEnvironmentSurface(
  container: HTMLElement,
  values: EnvironmentValues,
  actions: EnvironmentActions,
): EnvironmentSurfaceHandle {
  const inputs: EnvironmentInputs = {
    canSaveLocal: false,
    pushBlocked: "",
    selectedSecret: true,
  };
  const scope: EnvironmentScope = reactive<EnvironmentScope>({
    cannotPush: true,
    cannotSaveLocal: true,
    cannotSaveProject: true,
    draftShown: "",
    error: "",
    hasError: false,
    options: [],
    pushHint: "",
    pushRemote: () => actions.pushRemote(scope.draftShown),
    refresh: actions.refresh,
    rows: [],
    saveLocal: () => actions.saveLocal(scope.draftShown),
    saveLocalHint: "",
    saveProject: () => actions.saveProject(scope.draftShown),
    saveProjectHint: "",
    select: (name: string) => {
      scope.selected = name;
      actions.select(name);
    },
    selected: "",
    setDraft: (value: string) => {
      scope.draftShown = value;
      derive(scope, inputs);
    },
    status: "",
    valueType: "text",
  });
  project(scope, inputs, values);

  container.replaceChildren();
  let mounted: SurfaceHandle | null = null;
  let disposed = false;
  void mountSurface("settings-environment", scope, container).then((surface) => {
    if (disposed) {
      surface.dispose();
      return;
    }
    mounted = surface;
  });

  return {
    clearValue: () => {
      scope.draftShown = "";
      derive(scope, inputs);
    },
    connected: () =>
      !disposed &&
      (mounted === null
        ? container.childNodes.length === 0
        : mounted.root.parentNode === container),
    dispose() {
      disposed = true;
      mounted?.dispose();
      mounted = null;
    },
    update: (patch) => project(scope, inputs, patch),
  };
}
