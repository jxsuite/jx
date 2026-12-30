/** `jx storage` fails with its reason. See _cli-harness.ts for the one-scenario-per-file rule. */

import { expect, test } from "bun:test";
import { runEntry, setRunStorage } from "./_cli-harness";

test("a storage command that cannot run exits with its reason", async () => {
  setRunStorage(() => Promise.reject(new Error("project.json declares no store.")));
  const run = await runEntry("cli", ["storage", "prune"]);
  expect(run.exitCode).toBe(1);
  expect(run.errors).toEqual(["project.json declares no store."]);
});
