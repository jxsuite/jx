/**
 * The revision a live preview result moves. Split from `live-preview.ts` because that module
 * imports the canvas host, and a panel that only needs to SUBSCRIBE must not take the host with
 * it.
 *
 * A surface that previews an expression calls {@link trackLivePreviews} inside its own effect, so a
 * CHANGED result repaints it with no callback. The revision moves only on a change, so an identical
 * refresh ends the chain.
 */
import { createRevision } from "../revision";

const revision = createRevision();

/** Subscribe the running effect to live results landing. */
export function trackLivePreviews(): number {
  return revision.track();
}

/** Say a changed live result landed. */
export function bumpLivePreviews(): void {
  revision.bump();
}
