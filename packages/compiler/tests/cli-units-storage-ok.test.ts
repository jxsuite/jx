/** `jx storage` hands its arguments on. See _cli-harness.ts for the one-scenario-per-file rule. */

import { expect, test } from "bun:test";
import { runEntry, runStorageCalls } from "./_cli-harness";

test("storage takes everything after its name", async () => {
  const run = await runEntry("cli", ["storage", "prune", "site", "--yes"]);
  expect(run.exited).toBe(false);
  expect(runStorageCalls).toEqual([{ argv: ["prune", "site", "--yes"], cwd: process.cwd() }]);
});
