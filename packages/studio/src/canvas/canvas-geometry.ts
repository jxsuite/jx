/**
 * The canvas's geometry as a reactive value: it moves when a pan, a zoom or an edit-width change
 * re-anchors what is drawn over the stage.
 *
 * The block action bar is fixed to the viewport, not inside the scaled panzoom wrap, so it follows
 * the geometry rather than any document state. The overlays effect (`panels/overlays.ts`) calls
 * {@link trackCanvasGeometry}; the writers in `canvas-utils.ts` call {@link moveCanvasGeometry}.
 * Nothing measures the DOM on a timer, and nothing repaints the overlays by name.
 */
import { createRevision } from "../revision";

const geometry = createRevision();

/** Subscribe the running effect to the stage's geometry. */
export function trackCanvasGeometry(): number {
  return geometry.track();
}

/** Say the stage's pan, zoom or edit width moved. */
export function moveCanvasGeometry(): void {
  geometry.bump();
}
