/** `src/revision.ts` — the counter a module with state outside the reactive document owns. */
import { describe, expect, test } from "bun:test";
import { effect } from "../src/reactivity";
import { createRevision } from "../src/revision";

describe("createRevision", () => {
  test("starts at zero and bumping moves what an effect that tracked it reads", () => {
    const revision = createRevision();
    const seen: number[] = [];
    const runner = effect(() => {
      seen.push(revision.track());
    });
    revision.bump();
    revision.bump();
    runner.effect.stop();
    revision.bump();
    expect(seen).toEqual([0, 1, 2]);
  });

  test("tracking outside an effect subscribes nothing", () => {
    const revision = createRevision();
    expect(revision.track()).toBe(0);
    revision.bump();
    expect(revision.track()).toBe(1);
  });
});
