/// <reference lib="dom" />
/**
 * Idle.ts — "settled" is a predicate, and it can fail.
 *
 * One question — _has Studio finished reacting?_ — asked of every subsystem that can still be
 * mid-flight, over two consecutive animation frames (spec studio.md §13.5, and "Determinism" in
 * `scripts/screenshots/README.md`).
 *
 * **The rejection is the point.** The thing this replaces is 115 `wait: {ms}` steps totalling 73
 * seconds, and a sleep cannot fail: a subsystem that was slow that day got answered with `+500 ms`
 * and the wrong state was photographed, committed and accepted. {@link NotIdleError} carries a
 * `blockedBy` array naming every outstanding item — `["canvas[page-1]: gen 7 unacked", "platform: 1
 * in-flight (gitStatus)"]` — so the slow subsystem identifies itself.
 *
 * Nothing here polls a subsystem it does not own. Each source is a function the owning module
 * already had to write for its own reasons.
 *
 * There was a `store.rendersInFlight()` source too, and it went with the renderer registry: every
 * surface paints synchronously inside its own effect (studio-ui-guidelines.md §9.3), and none is an
 * `async` function, so there is no renderer left to be mid-paint. The async part of the canvas is
 * the `canvas` source below.
 *
 * There WAS another, `panel-scheduler.pendingSchedulers()`, and it went with the scheduler. It
 * reported a panel with an animation frame queued or a render withheld while a field had focus —
 * both facts about a lit dock repainting itself. The Navigator and the Inspector are documents now
 * (`surfaces/navigator-dock.json`, `surfaces/inspector-dock.json`): a projection is written
 * synchronously and a binding whose value did not move writes nothing, so there is no queued frame
 * to be outstanding and no withheld render to wait for. The panel bodies that ARE still lit are
 * painted synchronously from the same call.
 *
 * 1. `iframe-host.canvasIdleBlockers()` — per host: unacked generations and patches, plus the frame's
 *    own cross-realm report of fonts, running animations and pending image retries.
 * 2. `platform.platformInFlight()` — unsettled PAL calls, counted at the one seam every adapter and
 *    all thirty-odd `git*`/fs/fetch methods pass through.
 * 3. `layers.overlayIdleBlockers()` — overlays still in transition. Only the SETTLING window counts: a
 *    resting toast is not a blocker, which is what lets `toastsAreHeld()` hold one open for a
 *    capture without `probeIdle()` waiting forever alongside it (§13.5's toast exception).
 * 4. `activity-panel.activityIdleBlockers()` — operations still RUNNING in the Activity tab. Not a
 *    duplicate of `platform`: an activity spans a whole operation (an install, a deploy, a clone)
 *    across many PAL calls, so the gaps between them look quiet at the seam while the operation is
 *    plainly mid-flight. A finished entry never blocks — the list stays on screen forever.
 * 5. `grid-idle.gridIdleBlockers()` — tables still building, or built but not yet showing the
 *    selection range `selectableRange: 1` gives them. Nothing else covered Tabulator: a grid
 *    command resolves when the panel mounts, which is several frames before the table is drawn.
 * 6. `preview-realm/client.previewRealmIdleBlockers()` — previews asked of the preview realm and not
 *    answered yet (`project-state.md` §11.2). A preview's read is a PAL call, but its render is a
 *    round trip to another frame that no PAL call spans.
 *
 * The consumers are the `packages/studio:verify` skill, the screenshot runner and the Activity
 * tracker of §16.4 (this is a read-only projection of the same in-flight set that dock renders).
 */

import { activityIdleBlockers } from "../panels/activity-panel";
import { canvasIdleBlockers } from "../canvas/iframe-host";
import { platformInFlight } from "../platform";
import { overlayIdleBlockers } from "../ui/layers";
import { gridIdleBlockers } from "../grid/grid-idle";
import { previewRealmIdleBlockers } from "../preview-realm/client";

/** One subsystem that can be outstanding, and its account of why. */
export interface IdleSource {
  /** Stable name, one per entry of {@link defaultIdleSources}. */
  readonly name: string;
  /** Empty when quiet; otherwise one human-readable line per outstanding item. */
  blockers: () => readonly string[];
}

/** Consecutive quiet animation frames required before Studio counts as settled. */
export const QUIET_FRAMES = 2;

/** How long {@link probeIdle} waits before rejecting with what is still outstanding. */
export const DEFAULT_IDLE_TIMEOUT_MS = 10_000;

/** Thrown when Studio did not settle in time — `blockedBy` is the answer, not the message. */
export class NotIdleError extends Error {
  readonly blockedBy: readonly string[];

  constructor(blockedBy: readonly string[], timeoutMs: number) {
    super(
      blockedBy.length === 0
        ? `Studio did not report ${QUIET_FRAMES} consecutive quiet frames within ${timeoutMs}ms`
        : `Studio was not idle after ${timeoutMs}ms — blocked by ${blockedBy.join("; ")}`,
    );
    this.name = "NotIdleError";
    this.blockedBy = blockedBy;
  }
}

/**
 * The six live sources.
 *
 * Built per call rather than held in a module constant so a test can substitute one without
 * unpicking the others, and so a second window's hosts are never read through the first window's
 * closure.
 */
export function defaultIdleSources(): IdleSource[] {
  return [
    { blockers: canvasIdleBlockers, name: "canvas" },
    {
      blockers: () => {
        const calls = platformInFlight();
        if (calls.length === 0) {
          return [];
        }
        return [`platform: ${calls.length} in-flight (${[...new Set(calls)].join(", ")})`];
      },
      name: "platform",
    },
    { blockers: overlayIdleBlockers, name: "overlay" },
    { blockers: activityIdleBlockers, name: "activity" },
    { blockers: gridIdleBlockers, name: "grid" },
    { blockers: previewRealmIdleBlockers, name: "preview" },
  ];
}

/** Everything outstanding right now, across every source. Empty means this instant is quiet. */
export function idleBlockers(sources: readonly IdleSource[] = defaultIdleSources()): string[] {
  const blockers: string[] = [];
  for (const source of sources) {
    blockers.push(...source.blockers());
  }
  return blockers;
}

export interface IdleOptions {
  timeoutMs?: number;
  /** Consecutive quiet frames required. Defaults to {@link QUIET_FRAMES}. */
  frames?: number;
  /** Substitute the quiescence sources — what a test states, and what a second window would pass. */
  sources?: readonly IdleSource[];
  /** Frame scheduler, injectable so the loop is testable without a real compositor. */
  raf?: (callback: () => void) => void;
  /** Clock, injectable for the same reason. */
  now?: () => number;
}

/**
 * Resolve once every source has been quiet for `frames` consecutive animation frames.
 *
 * Rejects with {@link NotIdleError} on timeout. A single quiet frame is not enough: a render commits
 * its DOM in one frame and its layout/animation consequences in the next, which is exactly the
 * window a one-frame check photographs.
 */
export function probeIdle(options: IdleOptions = {}): Promise<void> {
  const {
    frames = QUIET_FRAMES,
    now = () => Date.now(),
    raf = (callback: () => void) => {
      requestAnimationFrame(() => callback());
    },
    sources = defaultIdleSources(),
    timeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  } = options;

  return new Promise<void>((resolve, reject) => {
    const deadline = now() + timeoutMs;
    let quiet = 0;
    let settled = false;
    // The last non-empty account, so a timeout that lands on a momentarily-quiet frame still names
    // What kept it from reaching `frames` — "not idle, blocked by nothing" helps nobody.
    let lastBlockers: readonly string[] = [];

    const tick = () => {
      if (settled) {
        return;
      }
      const blockers = idleBlockers(sources);
      if (blockers.length > 0) {
        lastBlockers = blockers;
        quiet = 0;
      } else {
        quiet += 1;
        if (quiet >= frames) {
          settled = true;
          resolve();
          return;
        }
      }
      if (now() >= deadline) {
        settled = true;
        reject(new NotIdleError(blockers.length > 0 ? blockers : lastBlockers, timeoutMs));
        return;
      }
      raf(tick);
    };
    raf(tick);
  });
}
