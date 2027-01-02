/**
 * Cli-units-migrate-ok.test.ts — jx migrate hands its arguments on, from the working directory
 *
 * See _cli-harness.ts for the one-footprint-per-process constraint.
 */

import { describe, expect, it } from "bun:test";
import { runMigrateCalls, runEntry, setRunMigrate } from "./_cli-harness.ts";

describe("jx cli — migrate", () => {
  it("hands its arguments on", async () => {
    runMigrateCalls.length = 0;
    setRunMigrate(() => ({}));
    const result = await runEntry("cli", ["migrate", "site", "--dry-run"]);
    expect(result.exited).toBe(false);
    expect(runMigrateCalls).toEqual([{ argv: ["site", "--dry-run"], root: process.cwd() }]);
  });
});
