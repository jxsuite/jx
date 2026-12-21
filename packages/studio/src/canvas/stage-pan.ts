/// <reference lib="dom" />
/**
 * Stage-pan.ts — the Space arm and the one pan every drag origin shares (studio.md §4.3).
 *
 * A pan/zoom stage pans from three places: a middle-button drag over its margins, a primary-button
 * drag while Space is held, and the host replaying a middle-button drag the canvas frame relayed
 * (`forwardPan`). All three end in {@link panStageBy}, so there is one pan, not three.
 *
 * This is a leaf module on purpose. `canvas/iframe-host.ts` must write the arm (`panKey`) and pan a
 * surface (`forwardPan`), and it must not import `editor/shortcuts.ts`'s dependency graph.
 *
 * @docs studio/interface/canvas
 */

import { allCanvasSurfaces, stageOf } from "./surface-registry";
import type { CanvasSurface } from "./surface-registry";
import type { CommandContext } from "../commands/context";

/** What the pointer handlers need from `studio.ts` on every gesture. */
export interface ShortcutPointerContext {
  canvasMode: string;
  panX: number;
  panY: number;
  setPan: (x: number, y: number) => void;
  applyTransform: () => void;
}

/** Read a live pointer context for one pane's stage. */
export type StageContext = (surface: CanvasSurface) => ShortcutPointerContext;

/** The mark an armed stage carries while Space is held. */
export const PAN_ARMED_ATTR = "data-jx-pan-armed";
/** The mark a stage carries for the length of any pan drag. */
export const PANNING_ATTR = "data-jx-panning";

/** The stage-context reader, published by `initShortcuts`. */
let reader: StageContext | null = null;

/** The context a stage answers with before the bootstrap has published a reader. */
function stageless(): ShortcutPointerContext {
  return {
    applyTransform: () => {},
    canvasMode: "design",
    panX: 0,
    panY: 0,
    setPan: () => {},
  };
}

/** Publish the stage-context reader. */
export function publishStageContext(next: StageContext): void {
  reader = next;
}

/** One pane's live pointer context, or an inert one before a reader is published. */
export function stageContextOf(surface: CanvasSurface): ShortcutPointerContext {
  return reader?.(surface) ?? stageless();
}

/** Pan a stage by a screen-space delta. A stage with no pan/zoom surface does not pan. */
export function panStageBy(surface: CanvasSurface, dx: number, dy: number): void {
  if (surface.panzoomWrap === null) {
    return;
  }
  const { panX, panY, setPan, applyTransform } = stageContextOf(surface);
  setPan(panX + dx, panY + dy);
  applyTransform();
}

let held = false;

/** Whether Space is currently arming the pan. */
export function isPanHeld(): boolean {
  return held;
}

/** Arm or disarm every pan/zoom stage. Release clears every stage, whatever its mode now is. */
export function setPanHeld(next: boolean): void {
  held = next;
  for (const surface of allCanvasSurfaces()) {
    const wrap = stageOf(surface);
    if (next) {
      if (surface.panzoomWrap !== null) {
        wrap?.setAttribute(PAN_ARMED_ATTR, "");
      }
    } else {
      wrap?.removeAttribute(PAN_ARMED_ATTR);
    }
  }
}

/** Mark a stage as panning (or not) for the length of a drag. */
export function setPanning(surface: CanvasSurface, on: boolean): void {
  const wrap = stageOf(surface);
  if (on) {
    wrap?.setAttribute(PANNING_ATTR, "");
  } else {
    wrap?.removeAttribute(PANNING_ATTR);
  }
}

/**
 * Whether this keydown arms the pan: a bare Space while the keyboard is idle: no caret, no modal,
 * and the target is the document itself (nothing in the shell has focus).
 */
export function spaceArmsPan(e: KeyboardEvent, ctx: CommandContext): boolean {
  if (e.key !== " " || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing) {
    return false;
  }
  if (ctx.modal.open || ctx.caret.active) {
    return false;
  }
  const { target } = e;
  return target === document || target === document.body || target === document.documentElement;
}
