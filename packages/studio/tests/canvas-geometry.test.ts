/** `src/canvas/canvas-geometry.ts` — what the overlays effect reads to follow a pan or a zoom. */
import { describe, expect, test } from "bun:test";
import { effect } from "../src/reactivity";
import { moveCanvasGeometry, trackCanvasGeometry } from "../src/canvas/canvas-geometry";

describe("canvas geometry", () => {
  test("an effect that tracked it runs again each time the geometry moves", () => {
    let runs = 0;
    const runner = effect(() => {
      trackCanvasGeometry();
      runs += 1;
    });
    moveCanvasGeometry();
    moveCanvasGeometry();
    runner.effect.stop();
    moveCanvasGeometry();
    expect(runs).toBe(3);
  });
});
