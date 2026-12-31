/** The guard both git backends run before restoring files from the last commit. */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertRestoreKeepsOtherFiles } from "../src/git-restore";

const root = mkdtempSync(join(tmpdir(), "jx-restore-"));
afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("assertRestoreKeepsOtherFiles", () => {
  test("allows restoring a file whose folders were deleted with it", () => {
    expect(() => {
      assertRestoreKeepsOtherFiles(root, ["gone/deeper/a.json"], "");
    }).not.toThrow();
  });

  test("refuses where a folder now stands in the file's place", () => {
    mkdirSync(join(root, "taken"));
    writeFileSync(join(root, "taken", "new.json"), "{}");
    expect(() => {
      assertRestoreKeepsOtherFiles(root, ["taken"], "");
    }).toThrow(/something new has taken its place/);
  });
});
