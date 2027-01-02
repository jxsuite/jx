/// <reference lib="dom" />
/**
 * Store.ts — Shared state hub for Jx Studio
 *
 * Every other studio module imports from this file for shared state, DOM refs, render
 * orchestration, and state.ts re-exports. This prevents circular dependencies by keeping store.ts
 * free of domain-specific imports.
 */

// ─── Re-exports from state.ts ────────────────────────────────────────────────

import { deferEdit } from "./ui/pending-edits";
import type { DeferredEdit } from "./ui/pending-edits";
import { INPUT_DEBOUNCE } from "./ui/timing";
import type { JxPath } from "./state";
import type { Tab, TabUi } from "./tabs/tab";
import type { JxMutableNode } from "@jxsuite/schema/types";

export {
  getNodeAtPath,
  childList,
  flattenTree,
  nodeLabel,
  pathKey,
  pathsEqual,
  parentElementPath,
  childIndex,
  isAncestor,
  projectState,
  setProjectState,
  requireProjectState,
} from "./state";

// ─── Shell element refs (populated by initShellRefs) ─────────────────────────

/* There is no `canvasWrap` here, and there cannot be one.
   It was `#canvas-wrap`, the shell's single stage, imported by six modules and read at ~30 sites —
   each of which meant "the pane I am acting on" and got "the pane that happens to be focused". A
   stage belongs to a pane (`canvas/canvas-surface.ts`), a pane's cell is built by
   `panels/pane-grid.ts`, and every one of those readers now takes its surface. */

/* Null until `initShellRefs()`, which `studio.ts` calls at boot right after mounting the shell
   document; a render asked for before that (a test, or a command run ahead of the shell) reads null. */
export let activityBar: HTMLElement | null = null;
export let leftPanel: HTMLElement | null = null;
export let rightPanel: HTMLElement | null = null;
export let toolbarEl: HTMLElement | null = null;
export let statusbarEl: HTMLElement | null = null;

/** The shell region whose `id` is given, or null when the mounted shell has none. */
function shellRef(id: string): HTMLElement | null {
  const element = document.querySelector(`#${id}`);
  return element instanceof HTMLElement ? element : null;
}

export function initShellRefs() {
  activityBar = shellRef("activity-bar");
  leftPanel = shellRef("left-panel");
  rightPanel = shellRef("right-panel");
  toolbarEl = shellRef("toolbar");
  statusbarEl = shellRef("statusbar");
}

/**
 * A shell region for a caller that cannot work without it. Reading one before `initShellRefs()` has
 * found it is a boot-order bug, so it throws a TypeError that names the region.
 */
export function requireShellRef(ref: HTMLElement | null, id: string): HTMLElement {
  if (!ref) {
    throw new TypeError(`#${id} is not in the shell yet; initShellRefs() has not found it`);
  }
  return ref;
}

// ─── Shared constants ────────────────────────────────────────────────────────

/** Void elements that cannot accept children */
export const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

export const COMMON_SELECTORS = [
  ":hover",
  ":focus",
  ":active",
  ":focus-within",
  ":focus-visible",
  ":disabled",
  ":first-child",
  ":last-child",
  "::before",
  "::after",
  "::placeholder",
];

/** @param {string} k */
export function isNestedSelector(k: string) {
  return k.startsWith(":") || k.startsWith(".") || k.startsWith("&") || k.startsWith("[");
}

// ─── Shared utilities ────────────────────────────────────────────────────────

const _styleDebounceTimers = new Map<string, DeferredEdit>();

/**
 * @param {string} prop
 * @param {number | undefined} ms - Debounce delay; `undefined` takes the standard input debounce.
 * @param {(...args: unknown[]) => void} fn
 */
export function debouncedStyleCommit<A extends unknown[]>(
  prop: string,
  ms: number | undefined,
  fn: (...args: A) => void,
) {
  const delay = ms ?? INPUT_DEBOUNCE;
  return (...args: A) => {
    _styleDebounceTimers.get(prop)?.cancel();
    _styleDebounceTimers.set(
      prop,
      deferEdit(() => {
        _styleDebounceTimers.delete(prop);
        fn(...args);
      }, delay),
    );
  };
}

/** Cancel a pending debounced commit for the given prop key. */
export function cancelStyleDebounce(prop: string) {
  _styleDebounceTimers.get(prop)?.cancel();
  _styleDebounceTimers.delete(prop);
}

// `stripEventHandlers` moved to ./utils/strip-events (dependency-light, shared with the iframe
// Subtree renderer); re-exported here so existing `from "../store"` imports keep working.
export { stripEventHandlers } from "./utils/strip-events";

// ─── Session dispatch ──────────────────────────────────────────────────────

/* **Every dispatcher below takes the tab it writes, and none of them can find one on its own.**
   All three used to open with `const tab = activeTab.value`, which made "the document this
   control is about" and "the document the keyboard happens to be in" the same expression — the
   defect that produced the Document Header card writing through focus, the zoom axis writing
   through focus, the debounced Monaco commit writing through focus, and the whole pane context
   bar writing through focus. Four instances, four audits, no gate: while the shell had one stage
   the two readings could not disagree, so nothing could observe the difference.

   `store.ts` is where they could not disagree, so `store.ts` is where the shape is fixed. There is
   no `activeTab` import in this file and no zero-argument variant of any of these: a caller that
   means the focused pane spells `activeTab.value` at its own call site, where a reviewer and
   `scripts/check-pane-singletons.ts` can both see it, and a caller drawn FOR a pane passes the tab
   it was drawn for. */

/**
 * Dispatch a session-only state update (selection, hover, ui) into `tab`.
 *
 * @param {Tab | null} tab - The tab this update is about. `null` is a no-op.
 * @param {object} patch - Partial session object, e.g. { ui: { zoom: 2 } }
 */
export function updateSession(
  tab: Tab | null,
  patch: {
    /** The whole selection SET — `[]` clears it. Widened with `session.selection` itself (§6.7). */
    selection?: JxPath[];
    hover?: JxPath | null;
    clipboard?: JxMutableNode | null;
    ui?: Partial<TabUi>;
    canvas?: Partial<Tab["session"]["canvas"]>;
  },
) {
  if (tab) {
    if (patch.selection !== undefined) {
      tab.session.selection = patch.selection;
    }
    if (patch.hover !== undefined) {
      tab.session.hover = patch.hover;
    }
    if (patch.clipboard !== undefined) {
      tab.session.clipboard = patch.clipboard;
    }
    if (patch.ui) {
      Object.assign(tab.session.ui, patch.ui);
    }
    if (patch.canvas) {
      Object.assign(tab.session.canvas, patch.canvas);
    }
  }
}

/**
 * Update a single UI field on `tab`.
 *
 * @param {Tab | null} tab - The tab this field belongs to. `null` is a no-op.
 * @param {K} field
 * @param {TabUi[K]} value
 */
export function updateUi<K extends keyof TabUi>(tab: Tab | null, field: K, value: TabUi[K]) {
  if (tab) {
    tab.session.ui[field] = value;
  }
}

/**
 * Update `tab`'s canvas async state (status, scope, error).
 *
 * @param {Tab | null} tab - The tab whose stage produced this state. `null` is a no-op.
 * @param {Partial<Tab["session"]["canvas"]>} patch
 */
export function updateCanvas(tab: Tab | null, patch: Partial<Tab["session"]["canvas"]>) {
  if (tab) {
    Object.assign(tab.session.canvas, patch);
  }
}
