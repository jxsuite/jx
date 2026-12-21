/**
 * A reactive revision counter for state that lives outside the reactive document.
 *
 * A module that loads data asynchronously (a directory listing, a media walk, a live preview) holds
 * the answer in a plain variable, and a surface that painted before the answer landed has nothing
 * to track. The owner keeps one {@link Revision}, bumps it where it writes, and the surface's own
 * effect calls `track()` — so the surface repaints because a value it read changed, and the
 * loader's callers repaint nothing by name (studio-ui-guidelines.md §9.3).
 */
import { shallowRef } from "./reactivity";

export interface Revision {
  /** Read the counter, which subscribes the running effect (a no-op outside one). */
  track: () => number;
  /** Say the state moved. */
  bump: () => void;
}

/** A counter at zero. */
export function createRevision(): Revision {
  const count = shallowRef(0);
  return {
    bump: () => {
      count.value += 1;
    },
    track: () => count.value,
  };
}
