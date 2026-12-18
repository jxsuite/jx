/**
 * Tests for check-non-null-budget.ts: the ratchet's arithmetic, the directive guard, and that the
 * counter really is oxlint's rule.
 *
 * The ratchet is only a ceiling if three things hold: a site over budget fails, a site under budget
 * never raises the committed number, and nothing in the source can hide a site from the count.
 */

import { isNonNullObject } from "@jxsuite/schema/guards";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUDGET_PATH,
  compareBudgets,
  countByWorkspace,
  hidingDirectives,
  parseOxlintReport,
  runOxlint,
} from "./check-non-null-budget.ts";

describe("compareBudgets", () => {
  test("a count above budget is a violation naming the overrun", () => {
    const { violations } = compareBudgets({ "packages/a": 5 }, { "packages/a": 3 });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("packages/a: 5 non-null assertions, budget 3 (+2)");
  });

  test("a workspace with no budget entry is held to zero", () => {
    const { violations } = compareBudgets({ "packages/new": 1 }, {});
    expect(violations[0]).toContain("budget 0 (+1)");
  });

  test("a count below budget passes, prints a ratchet line, and lowers the budget", () => {
    const report = compareBudgets({ "packages/a": 2 }, { "packages/a": 7 });
    expect(report.violations).toEqual([]);
    expect(report.ratchets).toEqual(["packages/a: 2 non-null assertions, budget 7; lower it"]);
    expect(report.lowered).toEqual({ "packages/a": 2 });
  });

  test("lowering never raises a budget", () => {
    const { lowered } = compareBudgets({ "packages/a": 9 }, { "packages/a": 4 });
    expect(lowered).toEqual({ "packages/a": 4 });
  });

  test("a budget for a workspace that no longer exists is reported and dropped", () => {
    const report = compareBudgets({}, { "packages/gone": 3 });
    expect(report.ratchets[0]).toContain("packages/gone");
    expect(report.lowered).toEqual({});
  });

  test("a workspace at zero with no entry stays out of the budget file", () => {
    expect(compareBudgets({ "packages/clean": 0 }, {}).lowered).toEqual({});
  });
});

describe("countByWorkspace", () => {
  test("attributes each diagnostic to its workspace and lists empty workspaces at zero", () => {
    const counts = countByWorkspace(
      [{ filename: "packages/a/src/x.ts" }, { filename: "packages/a/src/y/z.ts" }],
      ["packages/a", "packages/ab"],
    );
    expect(counts).toEqual({ "packages/a": 2, "packages/ab": 0 });
  });

  test("a diagnostic outside every workspace throws rather than going uncounted", () => {
    expect(() => countByWorkspace([{ filename: "elsewhere/x.ts" }], ["packages/a"])).toThrow(
      "in no workspace",
    );
  });
});

describe("parseOxlintReport", () => {
  test("reads the diagnostics array", () => {
    const report = JSON.stringify({ diagnostics: [{ filename: "a.ts", message: "m" }] });
    expect(parseOxlintReport(report)).toHaveLength(1);
  });

  test("throws on a report without diagnostics", () => {
    expect(() => parseOxlintReport("{}")).toThrow("no diagnostics array");
  });

  test("throws on a diagnostic without a filename", () => {
    expect(() => parseOxlintReport('{"diagnostics":[{}]}')).toThrow("without a filename");
  });
});

describe("hidingDirectives", () => {
  test("finds a directive naming the rule, in either namespace and form", () => {
    const text = [
      "const a = 1;",
      "// oxlint-disable-next-line typescript/no-non-null-assertion",
      "/* eslint-disable @typescript-eslint/no-non-null-assertion */",
      "x!; // oxlint-disable-line no-await-in-loop, typescript/no-non-null-assertion",
    ].join("\n");
    expect(hidingDirectives(text)).toEqual([2, 3, 4]);
  });

  test("finds a bare directive, which silences every rule", () => {
    expect(hidingDirectives("// oxlint-disable-next-line\n/* eslint-disable */")).toEqual([1, 2]);
  });

  test("ignores directives naming other rules, with or without a reason", () => {
    const text = [
      "// oxlint-disable-next-line no-await-in-loop -- sequential on purpose",
      "/* oxlint-disable unicorn/no-thenable */",
    ].join("\n");
    expect(hidingDirectives(text)).toEqual([]);
  });
});

describe("runOxlint", () => {
  test("counts exactly the non-null assertions, and nothing else oxlint would flag", () => {
    const dir = mkdtempSync(join(tmpdir(), "non-null-fixture-"));
    try {
      writeFileSync(
        join(dir, "fixture.ts"),
        [
          "declare const a: string | undefined;",
          "declare const b: { c?: { d: number } };",
          "export const one = a!.length;",
          "export const two = b.c!.d;",
          "export const notOne = a !== undefined;",
          "debugger;",
        ].join("\n"),
      );
      expect(runOxlint([dir])).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("the committed budget file is well formed and sorted", () => {
  const file: unknown = JSON.parse(readFileSync(BUDGET_PATH, "utf8"));
  if (!isNonNullObject(file) || !("workspaces" in file) || !isNonNullObject(file.workspaces)) {
    throw new Error(`${BUDGET_PATH} has no workspaces object`);
  }
  const entries = Object.entries(file.workspaces);
  const keys = entries.map(([dir]) => dir);
  expect(keys).toEqual(keys.toSorted());
  expect(entries.filter(([, n]) => !Number.isInteger(n) || n < 0)).toEqual([]);
});
