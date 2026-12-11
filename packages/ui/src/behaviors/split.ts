/**
 * `jx-split`'s behaviour sidecar: the pointer maths, the keyboard, and the collapse toggle.
 *
 * The element is one `role="separator"` box between two things, and the platform gives a
 * role-carrying custom element none of what a window splitter owes a reader — so all of it is
 * here.
 *
 * **The value is a FRACTION of the box the splitter divides, and that is the whole design.** A
 * splitter has no size of its own to report; what it reports is where it sits, and the only honest
 * unit for that is the leading side's share of the track. Everything else follows: `gap` is a pixel
 * floor converted into that unit at gesture time, a drag is a pointer delta over the measured track
 * length, and the same stored number survives a window resize because it never meant pixels. A host
 * that wants pixels is resizing a PANEL rather than moving a split, which is a different element
 * and, in Studio, still `ui/panel-resize.ts`.
 *
 * **The track is measured, not declared.** {@link trackOf} walks up to the first ancestor that
 * generates a box with a length along the dragged axis, skipping `display: contents` wrappers —
 * which is not a nicety: Studio's pane grid puts the splitter inside two of them precisely so it
 * lands as a grid item between the two cells, and the box it actually divides is the grid two
 * levels up. Measuring at `pointerdown` rather than taking a prop is what keeps the bounds honest
 * across a window resize with no listener anywhere: a prop computed from a width is stale the
 * moment the width changes, and a splitter whose floor is stale lets a pane go below its minimum.
 *
 * **An unlaid-out track answers nothing rather than answering at its origin**, the same rule
 * `color-area.ts` states: with no geometry there is no fraction, so a drag is refused outright. The
 * KEYBOARD is not refused — {@link boundsOf} falls back to the declared `min`/`max` — because a
 * step is arithmetic on a number the element already has, and a splitter that could not be moved by
 * a reader who cannot see it would fail SC 2.1.1 on a technicality of layout timing.
 *
 * **Enter and a double click are one gesture with two doors, and they are what clears SC 2.5.7.**
 * The success criterion asks for a single-pointer alternative to dragging, which the arrow keys do
 * not supply (those answer 2.1.1). A double click that collapses the split and restores it is that
 * alternative; Enter is the same move from the keyboard. `collapse` says where "collapsed" is —
 * `min` by default, because that is what collapsing means for most splitters, and any position a
 * host names for one whose two sides are both real panes.
 *
 * **Every `input` and `change` carries the modifier keys the gesture step was made with, and the
 * element gives none of them a meaning of its own beyond `Shift`.** A host that snaps — Studio's
 * Edit column pulls its width onto the document's breakpoints, with Alt as the way through — needs
 * to know what the hand was holding on THIS step, and the element is the only thing that saw the
 * event. It does not learn what a breakpoint is: it reports `{ altKey, ctrlKey, metaKey, shiftKey
 * }` as the event's `detail`, a fact about one step rather than about the element, which is why it
 * is on the event and not in the state — state is what is true between events, and a modifier the
 * hand released is not. `Shift` is reported even though the keyboard already spent it on the large
 * step, because what a host makes of a modifier is the host's business. {@link splitModifiersOf}
 * reads the detail back off any `Event`, so a plain `input` a host dispatches itself means "no
 * modifiers" rather than a type error.
 *
 * @docs extending/ui-kit
 */

import { isFunction, isNonNullObject } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";

/** The tag this sidecar belongs to. */
const HOST = "jx-split";

/** Below this, two fractions are the same position. */
const EPSILON = 1e-6;

/** The reactive scope a `jx-split` document hands its handlers. */
export interface SplitState {
  /** Where the splitter sits: the leading side's share of the track, 0-1. */
  value: number;
  /** The smallest share the leading side may have. */
  min: number;
  /** The largest. */
  max: number;
  /** The smallest EITHER side may be, in pixels of the measured track. */
  gap: number;
  /** What one arrow key moves the value by. */
  step: number;
  /** What `Shift`+Arrow moves it by. */
  largeStep: number;
  /** `horizontal` or `vertical` — the separator's own orientation. */
  orientation: string;
  /** Whether the element refuses to move. */
  disabled: boolean;
  /** The value Enter and a double click move to, and back from. */
  collapse: number;
  /** Whether a pointer gesture is live. Written here, styled by the element. */
  dragging: boolean;
  /** The position the toggle returns to; negative until a collapse has recorded one. */
  restore: number;
}

/**
 * The modifier keys one gesture step carried, as the platform names them on a pointer event and a
 * key event alike. The `detail` of every `input` and `change` this element dispatches.
 */
export interface SplitModifiers {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/** The modifiers of a step that had none — also what a plain `Event` reads as. */
const NO_MODIFIERS: Readonly<SplitModifiers> = Object.freeze({
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
});

/**
 * The four modifier flags off a pointer or key event, each `true` only when it is exactly `true`,
 * because a synthetic event a test or a driver builds may carry none of them.
 */
function modifiersOf(event: Partial<SplitModifiers>): SplitModifiers {
  return {
    altKey: event.altKey === true,
    ctrlKey: event.ctrlKey === true,
    metaKey: event.metaKey === true,
    shiftKey: event.shiftKey === true,
  };
}

/**
 * The modifiers an `input` or `change` from a `jx-split` carried.
 *
 * The one reader a host needs: the detail is on a `CustomEvent`, and a listener typed against the
 * platform's own `input` sees an `Event`. Anything that is not this element's detail — a plain
 * `Event` a host dispatched itself, a `UIEvent` whose `detail` is a click count — reads as no
 * modifiers, so a host's snap runs and its bypass does not.
 *
 * @param event - The `input` or `change`.
 */
export function splitModifiersOf(event: Event): SplitModifiers {
  const detail = "detail" in event ? event.detail : undefined;
  if (!isNonNullObject(detail)) {
    return { ...NO_MODIFIERS };
  }
  /* A detail is whatever its dispatcher put there, so each flag is probed by name rather than
     trusted to be a boolean: only an exact `true` counts, as it does off an event. */
  return {
    altKey: "altKey" in detail && detail.altKey === true,
    ctrlKey: "ctrlKey" in detail && detail.ctrlKey === true,
    metaKey: "metaKey" in detail && detail.metaKey === true,
    shiftKey: "shiftKey" in detail && detail.shiftKey === true,
  };
}

/** The range the value may take, and the track length it was converted against. */
interface SplitBounds {
  /** The track's length along the dragged axis, in pixels. */
  length: number;
  lo: number;
  hi: number;
}

/** One live gesture: where it started, and the bounds it was measured against, once. */
interface Drag extends SplitBounds {
  /** The pointer coordinate at `pointerdown`, along the dragged axis. */
  origin: number;
  /** The value at `pointerdown`. */
  start: number;
}

/**
 * The gestures in flight, by element.
 *
 * A `WeakMap` rather than a module `Set` of ids: the key IS the element, so a splitter whose row
 * the runtime drops mid-gesture takes its record with it rather than leaving one behind for a
 * future element at the same address.
 */
const drags = new WeakMap<HTMLElement, Drag>();

/** The `jx-split` an event is being handled on. */
function hostOf(event: Event): HTMLElement | null {
  const target = event.currentTarget;
  return target instanceof HTMLElement && target.localName === HOST ? target : null;
}

/**
 * Say the value moved, from the HOST, in the platform's own names, carrying the step's modifiers.
 *
 * A `CustomEvent` rather than an `Event`, and only for the `detail`: it is still an `Event` to
 * every listener that only wanted `e.target.value`. It bubbles and is not composed (ui.md §3.2).
 */
function announce(host: HTMLElement, modifiers: SplitModifiers, ...names: string[]): void {
  for (const name of names) {
    host.dispatchEvent(new CustomEvent(name, { bubbles: true, detail: modifiers }));
  }
}

/** A number, or the fallback when the scope holds something that is not one. */
function finiteOr(value: JsonValue | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** A POSITIVE number, or the fallback. A step of zero is a key that does nothing. */
function positiveOr(value: JsonValue | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Whether the separator is dragged along x.
 *
 * Only `"horizontal"` turns it, the same one-value vocabulary `jx-divider` states: an unknown value
 * falls back to the base case rather than to nothing.
 */
function isVertical(state: SplitState): boolean {
  return String(state.orientation) !== "horizontal";
}

/** The pointer coordinate along the dragged axis. */
function coordOf(vertical: boolean, event: { clientX: number; clientY: number }): number {
  return vertical ? event.clientX : event.clientY;
}

/**
 * The length of the box the splitter divides, along the dragged axis.
 *
 * Two ancestors are skipped, and each for its own reason. One that computes `display: contents`
 * generates no box at all, so whatever a browser reports for it describes its children rather than
 * the track. One that measures zero is either unlaid-out or a wrapper of the same shape that this
 * realm cannot see through — walking past it costs a frame's work once per gesture and is the only
 * thing that makes the pane grid's two nested `display: contents` rows measurable at all.
 *
 * The ancestor that resolved as the track is MEMOIZED per host and re-read per call. Only its
 * identity is cached; the length is measured fresh every time, so a window resize answers the new
 * track width with no listener anywhere. Re-measuring one element's box instead of walking with a
 * computed-style test per ancestor is what profiling pointed at: every gesture during a shell rep
 * forced the dirty-tree flush and the DevTools timeline charged the recalc to the read, five times
 * per boot with a document open. The cache re-walks when the remembered track no longer contains
 * the host (reparenting, teardown) — containment and connectivity are node walks, not layout — and
 * when the remembered track measures zero, because an unlaid-out track resolving later (the first
 * frame after a pane opens) is the case the walk exists for.
 *
 * @param host - The element.
 * @param vertical - Whether the drag is along x.
 * @returns The length in pixels, or 0 when nothing above the splitter has one.
 */
const trackCache = new WeakMap<HTMLElement, { element: HTMLElement; vertical: boolean }>();

export function trackOf(host: HTMLElement, vertical: boolean): number {
  const cached = trackCache.get(host);
  if (
    cached &&
    cached.vertical === vertical &&
    cached.element.isConnected &&
    host.isConnected &&
    cached.element.contains(host)
  ) {
    const box = cached.element.getBoundingClientRect();
    const length = vertical ? box.width : box.height;
    if (length > 0) {
      return length;
    }
  }
  for (let node = host.parentElement; node; node = node.parentElement) {
    if (globalThis.getComputedStyle(node).display === "contents") {
      continue;
    }
    const box = node.getBoundingClientRect();
    const length = vertical ? box.width : box.height;
    if (length > 0) {
      trackCache.set(host, { element: node, vertical });
      return length;
    }
  }
  return 0;
}

/**
 * The range the value may take right now: the declared bounds, narrowed by the pixel gap.
 *
 * The two are an INTERSECTION rather than a choice, because they answer different questions —
 * `min`/`max` is the host's policy about the split and `gap` is the smallest a side can usefully be
 * — and a splitter has to respect both. The gap is converted here, against the track measured this
 * instant, which is why neither prop has to be recomputed by anybody when the window resizes.
 *
 * **A track too narrow for two gaps has no legal position, and the answer is the middle of the
 * crossed bounds** rather than one end of them. With a symmetric gap that is the even split, which
 * is the only position that treats the two sides alike when neither can have its minimum.
 *
 * @param state - The element's reactive scope.
 * @param host - The element.
 */
function boundsOf(state: SplitState, host: HTMLElement): SplitBounds {
  const length = trackOf(host, isVertical(state));
  const min = finiteOr(state.min, 0);
  const max = finiteOr(state.max, 1);
  const gap = length > 0 ? Math.max(0, finiteOr(state.gap, 0)) / length : 0;
  let lo = Math.max(min, gap);
  let hi = Math.min(max, 1 - gap);
  if (lo > hi) {
    const mid = (lo + hi) / 2;
    lo = mid;
    hi = mid;
  }
  return { hi, length, lo };
}

/**
 * Move the splitter, bounded. Answers whether anything actually moved.
 *
 * @param state - The element's reactive scope.
 * @param next - Where it is being asked to go.
 * @param lo - The low bound.
 * @param hi - The high one.
 */
function writeValue(state: SplitState, next: number, lo: number, hi: number): boolean {
  const bounded = Math.min(hi, Math.max(lo, next));
  if (!Number.isFinite(bounded) || bounded === Number(state.value)) {
    return false;
  }
  state.value = bounded;
  return true;
}

/**
 * Where the collapse toggle goes next, recording where it came from.
 *
 * Sitting at the collapsed position means the next press restores; anywhere else means the next
 * press collapses and remembers. **A splitter that was BORN collapsed still opens**: with nothing
 * remembered — or with a memory that is the collapsed position itself — the toggle goes to the
 * middle of the legal range, which is a defined, reachable, uncollapsed place. Without that clause
 * the first press on a splitter whose stored position happens to equal `collapse` would be a
 * control that visibly does nothing, and the reader has no way to tell that from a broken one.
 *
 * @param state - The element's reactive scope.
 * @param lo - The low bound.
 * @param hi - The high one.
 */
function toggleTarget(state: SplitState, lo: number, hi: number): number {
  const collapse = Math.min(hi, Math.max(lo, finiteOr(state.collapse, lo)));
  const value = Number(state.value);
  if (Math.abs(value - collapse) > EPSILON) {
    state.restore = value;
    return collapse;
  }
  const restore = finiteOr(state.restore, -1);
  return restore >= 0 && Math.abs(restore - collapse) > EPSILON ? restore : (lo + hi) / 2;
}

/**
 * Which way an arrow key moves the value, or 0 for a key on the axis this splitter does not have.
 *
 * The CROSS-axis arrows are left alone rather than cancelled: a splitter is one tab stop inside
 * somebody's application, and swallowing ArrowUp on a column splitter would take a scroll away from
 * the reader for nothing.
 *
 * @param vertical - Whether the drag is along x.
 * @param key - The event's key.
 */
function signFor(vertical: boolean, key: string): number {
  if (vertical) {
    return key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
  }
  return key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0;
}

/**
 * A pointer went down on the splitter: measure once, capture, and take the focus.
 *
 * The value does NOT jump to the pointer. A splitter is the thing under the cursor already, so
 * there is nothing to jump to, and a relative drag is what lets a reader nudge a split by three
 * pixels without the first frame throwing it somewhere else.
 *
 * `preventDefault` is what stops the drag selecting the text on either side of the splitter, and it
 * is why the focus is taken explicitly on the line after: a cancelled `pointerdown` never focuses,
 * and a splitter the reader has just used must be the thing the arrow keys move next.
 *
 * @param state - The element's reactive scope.
 * @param event - The pointer event.
 */
export function onSplitPointerDown(state: SplitState, event: PointerEvent): void {
  const host = hostOf(event);
  /* `button` through {@link finiteOr}, so a secondary button is refused and a synthetic event that
     carries no button at all is still a primary press — happy-dom builds one of each. */
  if (!host || state.disabled === true || finiteOr(event.button, 0) !== 0) {
    return;
  }
  const { hi, length, lo } = boundsOf(state, host);
  if (length <= 0) {
    return;
  }
  event.preventDefault();
  host.focus();
  drags.set(host, {
    hi,
    length,
    lo,
    origin: coordOf(isVertical(state), event),
    start: Number(state.value),
  });
  if (isFunction(host.setPointerCapture)) {
    /* Capture on the HOST, which is also the element the listener is on: a drag that runs off the
       end of the splitter keeps arriving here instead of stopping at whatever it crossed. */
    try {
      host.setPointerCapture(event.pointerId);
    } catch {
      /* A SYNTHETIC pointer — a test, a screenshot lane, a driver — has no active pointer for the
         browser to capture, and Chrome throws NotFoundError rather than ignoring it. The gesture
         still works without capture as long as the pointer stays over the element, which is what
         a synthetic drag does; the guard keeps an automation tool's press from becoming an
         uncaught error in the console it is reading. */
    }
  }
  state.dragging = true;
}

/**
 * The drag itself. Nothing moves without a press first, so a hover across the splitter moves no
 * split.
 *
 * The bounds and the track length are the ones measured at `pointerdown` rather than re-read here:
 * a gesture is one continuous act, and a floor that moved under it — the window resized mid-drag —
 * would make the same pointer distance mean two different things.
 *
 * @param state - The element's reactive scope.
 * @param event - The pointer event.
 */
export function onSplitPointerMove(state: SplitState, event: PointerEvent): void {
  const host = hostOf(event);
  const drag = host ? drags.get(host) : undefined;
  if (!host || !drag) {
    return;
  }
  const moved = coordOf(isVertical(state), event) - drag.origin;
  if (writeValue(state, drag.start + moved / drag.length, drag.lo, drag.hi)) {
    announce(host, modifiersOf(event), "input");
  }
}

/**
 * Every way a gesture can END, not just the happy one.
 *
 * Bound to `pointerup`, `pointercancel` and `lostpointercapture` alike. `pointerup` alone left a
 * capture lost any other way — the system taking the pointer, a touch gesture being stolen, the
 * element's subtree being replaced under it — with the record still in the map and the element
 * still drawn as though a hand were on it, and no further event able to clear either.
 *
 * The record is deleted FIRST, which is what makes releasing the capture safe: the release itself
 * fires `lostpointercapture`, and the second pass through here finds nothing to end.
 *
 * `change` is dispatched even when the last move changed nothing, because the commit is about the
 * gesture ending rather than about the final pixel.
 *
 * @param state - The element's reactive scope.
 * @param event - The pointer event.
 */
export function onSplitPointerUp(state: SplitState, event: PointerEvent): void {
  const host = hostOf(event);
  if (!host || !drags.delete(host)) {
    return;
  }
  state.dragging = false;
  if (
    isFunction(host.releasePointerCapture) &&
    isFunction(host.hasPointerCapture) &&
    host.hasPointerCapture(event.pointerId)
  ) {
    host.releasePointerCapture(event.pointerId);
  }
  announce(host, modifiersOf(event), "change");
}

/**
 * The splitter keyboard: the arrows of its own axis, Home and End, and Enter for the toggle.
 *
 * A keystroke is a move AND a commit, which is what the platform's own arrow does on a range: a
 * host that persists on `change` persists once per key rather than never.
 *
 * Every key this element does not own reaches the host untouched — the same obligation `jx-tree`
 * carries — so Tab still leaves, and an application chord pressed with the caret on a splitter
 * still runs.
 *
 * @param state - The element's reactive scope.
 * @param event - The keydown.
 */
export function onSplitKeydown(state: SplitState, event: KeyboardEvent): void {
  const host = hostOf(event);
  if (!host || state.disabled === true) {
    return;
  }
  const { hi, lo } = boundsOf(state, host);
  let next: number;
  if (event.key === "Home") {
    next = lo;
  } else if (event.key === "End") {
    next = hi;
  } else if (event.key === "Enter") {
    next = toggleTarget(state, lo, hi);
  } else {
    const sign = signFor(isVertical(state), event.key);
    if (sign === 0) {
      return;
    }
    const step = event.shiftKey ? positiveOr(state.largeStep, 0.1) : positiveOr(state.step, 0.02);
    next = Number(state.value) + sign * step;
  }
  event.preventDefault();
  if (writeValue(state, next, lo, hi)) {
    announce(host, modifiersOf(event), "input", "change");
  }
}

/**
 * A double click collapses the split, and the next one restores it.
 *
 * This is the SC 2.5.7 door rather than a convenience. It is deliberately the same function Enter
 * runs, so the pointer alternative cannot drift from the keyboard one.
 *
 * @param state - The element's reactive scope.
 * @param event - The double click.
 */
export function onSplitDoubleClick(state: SplitState, event: MouseEvent): void {
  const host = hostOf(event);
  if (!host || state.disabled === true) {
    return;
  }
  const { hi, lo } = boundsOf(state, host);
  if (writeValue(state, toggleTarget(state, lo, hi), lo, hi)) {
    announce(host, modifiersOf(event), "input", "change");
  }
}
