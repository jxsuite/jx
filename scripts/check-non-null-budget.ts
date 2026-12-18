/**
 * Fail when a workspace's source holds more non-null assertions (`x!`) than its committed budget.
 *
 * Usage:
 *
 * - `bun scripts/check-non-null-budget.ts` checks (CI `checks` job, and `bun run verify`).
 * - `bun scripts/check-non-null-budget.ts --fix` lowers every budget to its current count.
 *
 * Why a budget and not the lint rule: `typescript/no-non-null-assertion` is off in .oxlintrc.json
 * because converting every existing site to a runtime guard is a behavioral refactor, not a lint
 * fix. That left the count with no ceiling at all, and it more than doubled (~150 when the rule was
 * switched off, 623 when this check landed). A `!` is a claim that a value is never null which
 * nothing checks; `as` claims at least carry a `// SAFETY:` comment (deslop's
 * require-safety-comment-for-type-assertion), `!` claims carry nothing.
 *
 * The counter is oxlint's own rule, switched on for this one run with a throwaway config, so this
 * check and the linter can never disagree about what a non-null assertion is. Scope is each
 * workspace's `src/`: tests stub freely, exactly as .oxlintrc.json lets them.
 *
 * The budget is a RATCHET. A count above budget fails. A count below budget passes and prints the
 * lower number, the same convention as the screenshot contract's budgets: requiring every pull
 * request that removes a `!` to also edit the budget would make any two such pull requests in one
 * workspace conflict on the same JSON line. `--fix` lowers budgets and never raises them; raising
 * one is a hand edit to scripts/non-null-budget.json, argued for in the pull request that does it.
 *
 * A disable directive naming the rule, or a bare one that silences every rule, would hide sites
 * from the count, so either fails the check outright.
 */

import { isNonNullObject, isNumber, isString } from "@jxsuite/schema/guards";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorkspaces } from "./lib/workspaces.ts";

export const RULE = "typescript/no-non-null-assertion";
export const BUDGET_PATH = join(import.meta.dir, "non-null-budget.json");

/** Workspace dir (`packages/studio`) → the most non-null assertions its `src/` may hold. */
export type Budgets = Record<string, number>;

interface BudgetFile {
  $comment: string;
  workspaces: Budgets;
}

const BUDGET_COMMENT =
  "Non-null assertion (`x!`) ceilings per workspace src/, enforced by scripts/check-non-null-budget.ts. A ratchet: `--fix` only lowers these; raising one is a deliberate hand edit.";

function isBudgetFile(value: unknown): value is BudgetFile {
  return (
    isNonNullObject(value) &&
    "workspaces" in value &&
    isNonNullObject(value.workspaces) &&
    Object.values(value.workspaces).every((n) => isNumber(n) && Number.isInteger(n) && n >= 0)
  );
}

interface Diagnostic {
  filename: string;
}

function isDiagnostic(value: unknown): value is Diagnostic {
  return isNonNullObject(value) && "filename" in value && isString(value.filename);
}

/** The `diagnostics` array of oxlint's `--format json` report, or a throw naming what was wrong. */
export function parseOxlintReport(text: string): Diagnostic[] {
  const report: unknown = JSON.parse(text);
  if (
    !isNonNullObject(report) ||
    !("diagnostics" in report) ||
    !Array.isArray(report.diagnostics)
  ) {
    throw new Error("oxlint report has no diagnostics array");
  }
  const { diagnostics } = report;
  if (!diagnostics.every((d) => isDiagnostic(d))) {
    throw new Error("oxlint report holds a diagnostic without a filename");
  }
  return diagnostics;
}

/**
 * Diagnostics per workspace. Every workspace in `dirs` appears, at zero if it has no sites, so a
 * workspace that reaches zero is reported rather than silently absent.
 */
export function countByWorkspace(diagnostics: readonly Diagnostic[], dirs: readonly string[]) {
  const counts: Budgets = Object.fromEntries(dirs.map((dir) => [dir, 0]));
  for (const { filename } of diagnostics) {
    const dir = dirs.find((d) => filename.startsWith(`${d}/`));
    if (dir === undefined) {
      throw new Error(`${filename} is in no workspace`);
    }
    counts[dir] = (counts[dir] ?? 0) + 1;
  }
  return counts;
}

export interface BudgetReport {
  /** Workspaces over budget: these fail the check. */
  violations: string[];
  /** Workspaces under budget, and budgets for workspaces that no longer exist: printed, not fatal. */
  ratchets: string[];
  /** The budget file `--fix` writes: each entry lowered to its count, never raised. */
  lowered: Budgets;
}

export function compareBudgets(counts: Readonly<Budgets>, budgets: Readonly<Budgets>) {
  const violations: string[] = [];
  const ratchets: string[] = [];
  const lowered: Budgets = {};
  for (const dir of Object.keys(counts).toSorted()) {
    // SAFETY: `dir` is one of `counts`' own keys, read straight back.
    const actual = counts[dir] as number;
    const allowed = budgets[dir] ?? 0;
    if (actual > allowed) {
      violations.push(
        `${dir}: ${actual} non-null assertions, budget ${allowed} (+${actual - allowed}). ` +
          "Narrow the value with a guard instead of asserting it.",
      );
    } else if (actual < allowed) {
      ratchets.push(`${dir}: ${actual} non-null assertions, budget ${allowed}; lower it`);
    }
    if (actual > 0 || dir in budgets) {
      lowered[dir] = Math.min(actual, allowed);
    }
  }
  for (const dir of Object.keys(budgets)) {
    if (!(dir in counts)) {
      ratchets.push(`${dir}: budgeted, but no such workspace has a src/; remove it`);
    }
  }
  const report: BudgetReport = { violations, ratchets, lowered };
  return report;
}

const DIRECTIVE = /(?:eslint|oxlint)-disable(?:-next-line|-line)?\b([^\n]*)/g;

/**
 * The disable directives in `text` that would hide a non-null assertion from the count: those
 * naming the rule, and bare ones, which silence every rule. Returned as 1-based line numbers.
 */
export function hidingDirectives(text: string) {
  const lines: number[] = [];
  for (const match of text.matchAll(DIRECTIVE)) {
    const rest = (match[1] ?? "")
      .replace(/\*\/.*$/, "")
      .replace(/\s--.*$/, "")
      .trim();
    if (
      rest === "" ||
      rest.split(/[\s,]+/).some((name) => name.endsWith("no-non-null-assertion"))
    ) {
      lines.push(text.slice(0, match.index).split("\n").length);
    }
  }
  return lines;
}

/** Runs oxlint with only the rule switched on, over the given `src/` directories. */
export function runOxlint(srcDirs: readonly string[]) {
  const scratch = mkdtempSync(join(tmpdir(), "non-null-budget-"));
  const config = join(scratch, "oxlintrc.json");
  try {
    writeFileSync(config, "{}");
    const proc = Bun.spawnSync(
      ["bun", "x", "oxlint", "-c", config, "-A", "all", "-D", RULE, "--format", "json", ...srcDirs],
      { stdout: "pipe", stderr: "pipe" },
    );
    const stdout = proc.stdout.toString();
    // Exit 1 is "diagnostics found", which is the normal case here; anything else is a failure.
    if (proc.exitCode !== 0 && proc.exitCode !== 1) {
      throw new Error(`oxlint exited ${proc.exitCode}: ${proc.stderr.toString()}${stdout}`);
    }
    return parseOxlintReport(stdout);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const fix = process.argv.includes("--fix");
  const workspaces = await readWorkspaces();
  const dirs = workspaces
    .map((ws) => ws.dir)
    .filter((dir) => Bun.spawnSync(["git", "ls-files", "--", `${dir}/src`]).stdout.length > 0);
  const counts = countByWorkspace(runOxlint(dirs.map((dir) => `${dir}/src`)), dirs);

  const raw: unknown = JSON.parse(readFileSync(BUDGET_PATH, "utf8"));
  if (!isBudgetFile(raw)) {
    console.error(`${BUDGET_PATH}: expected { workspaces: { <dir>: <non-negative integer> } }`);
    process.exit(2);
  }
  const { violations, ratchets, lowered } = compareBudgets(counts, raw.workspaces);

  const tracked = Bun.spawnSync(["git", "ls-files", "--", ...dirs.map((dir) => `${dir}/src`)])
    .stdout.toString()
    .split("\n")
    .filter((file) => /\.[cm]?[jt]sx?$/.test(file));
  for (const file of tracked) {
    for (const line of hidingDirectives(readFileSync(file, "utf8"))) {
      violations.push(
        `${file}:${line}: a disable directive that names ${RULE} or no rule at all hides ` +
          "non-null assertions from this budget",
      );
    }
  }

  if (fix && ratchets.length > 0) {
    const file: BudgetFile = { $comment: BUDGET_COMMENT, workspaces: lowered };
    writeFileSync(BUDGET_PATH, `${JSON.stringify(file, null, 2)}\n`);
    console.log(`Lowered ${BUDGET_PATH}:`);
  } else if (ratchets.length > 0) {
    console.log("Below budget (run `bun run nonnull:sync` to lower):");
  }
  for (const line of ratchets) {
    console.log(`  ${line}`);
  }
  if (violations.length > 0) {
    console.error("Non-null assertion budget exceeded:");
    for (const line of violations) {
      console.error(`  ${line}`);
    }
    process.exit(1);
  }
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  console.log(`Non-null assertions: ${total} across ${dirs.length} workspaces, all within budget.`);
}

if (import.meta.main) {
  await main();
}
