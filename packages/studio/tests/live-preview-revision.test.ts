/** `src/services/live-preview-revision.ts` — the revision a landed live result moves. */
import { describe, expect, test } from "bun:test";
import { effect } from "../src/reactivity";
import { bumpLivePreviews, trackLivePreviews } from "../src/services/live-preview-revision";

describe("live preview revision", () => {
  test("a surface's effect runs again when a changed result lands, with no callback", () => {
    const seen: number[] = [];
    const runner = effect(() => {
      seen.push(trackLivePreviews());
    });
    bumpLivePreviews();
    runner.effect.stop();
    expect(seen[1]).toBe(seen[0]! + 1);
  });
});
