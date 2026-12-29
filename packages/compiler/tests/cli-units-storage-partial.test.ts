/** `jx storage` with a store left undone. See _cli-harness.ts for the one-scenario-per-file rule. */

import { expect, test } from "bun:test";
import { runEntry, setRunStorage } from "./_cli-harness";

test("a store left undone fails the command, which has already said why", async () => {
  setRunStorage(() => Promise.resolve(false));
  const run = await runEntry("cli", ["storage", "optimize"]);
  expect(run.exitCode).toBe(1);
  expect(run.errors).toEqual([]);
});
