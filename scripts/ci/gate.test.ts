/**
 * Two ways test.yml has reported green without checking anything.
 *
 * The `ci` job is the one required status check on `main`, so what its script accepts is what can
 * merge. The script is run here as written in the workflow, not restated.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import type { WorkflowStep } from "../lib/workflow-syntax.ts";

const WORKFLOWS = join(import.meta.dir, "../../.github/workflows");

interface Workflow {
  jobs: Record<string, { steps?: WorkflowStep[] }>;
}

function workflow(file: string): Workflow {
  /* SAFETY: every file in .github/workflows is a workflow GitHub accepts, which requires a `jobs`
     map; a job is either a reusable-workflow call or carries `steps`. */
  return Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;
}

describe("the ci gate", () => {
  const script = workflow("test.yml").jobs["ci"]?.steps?.find((step) => step.name === "Gate")?.run;

  function gate(results: string): number | null {
    if (script === undefined) {
      throw new Error("test.yml's ci job has no Gate step");
    }
    return Bun.spawnSync(["bash", "-eo", "pipefail", "-c", script], {
      env: { ...process.env, MODE: "all", RESULTS: results },
      stderr: "ignore",
      stdout: "ignore",
    }).exitCode;
  }

  test("passes when every job succeeded or was skipped", () => {
    expect(gate("success skipped success")).toBe(0);
  });

  // `abandoned` is what a job no hosted runner picked up reports; the last is one nobody has seen.
  test.each(["failure", "cancelled", "abandoned", "some_future_result"])("refuses %s", (result) => {
    expect(gate(`success ${result} skipped`)).toBe(1);
  });
});

/** `bun --cwd <dir> run <script>`: Bun prints its usage and exits 0 without running the script. */
const CWD_BEFORE_RUN = /\bbun\s+--cwd[=\s]\S+\s+run\b/u;

test("no workflow puts --cwd before run, which runs nothing and passes", () => {
  const offences = readdirSync(WORKFLOWS)
    .filter((file) => /\.ya?ml$/u.test(file))
    .flatMap((file) =>
      Object.entries(workflow(file).jobs).flatMap(([id, job]) =>
        (job.steps ?? [])
          .filter((step) => CWD_BEFORE_RUN.test(step.run ?? ""))
          .map((step) => `${file} › ${id}: ${step.run}`),
      ),
    );
  expect(offences).toEqual([]);
});
