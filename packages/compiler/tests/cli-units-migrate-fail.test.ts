/**
 * Cli-units-migrate-fail.test.ts — jx migrate when the project has no @jxsuite/server
 *
 * See _cli-harness.ts for the one-footprint-per-process constraint.
 */

import { describe, expect, it } from "bun:test";
import { runEntry, setRunMigrate } from "./_cli-harness.ts";

describe("jx cli — migrate", () => {
  it("says why and exits 1", async () => {
    setRunMigrate(() => {
      throw new Error("@jxsuite/server is not installed");
    });
    const result = await runEntry("cli", ["migrate"]);
    expect(result.exited).toBe(true);
    expect(result.exitCode).toBe(1);
    expect(result.errors.join(" ")).toContain("@jxsuite/server is not installed");
  });
});
