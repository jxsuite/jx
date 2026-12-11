/**
 * The packaging gate proves itself before it gates anything. The rules are pure functions over an
 * injected listing, driven here with fixtures; `tests/hosting-stage.test.ts` covers the individual
 * rules, and this file covers assembling and reporting them.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyze, report } from "../scripts/check-studio-package";

describe("report", () => {
  test("a clean tree says what it checked, not just that it passed", () => {
    const lines = report([]).join("\n");
    expect(lines).toContain("stylesheet(s) declared and present");
    expect(lines).toContain("no source map published");
    expect(lines).toContain("no backend dependency");
    expect(lines).toContain("studio.md §11 lists every dependency");
  });

  /* Grouped by rule so a reader sees the categories, and each line names the rule that produced
     it — the header explains what each rule is for. */
  test("problems are listed by rule, with the pointer to what they mean", () => {
    const lines = report([
      { detail: "src/a.ts imports @jxsuite/server", rule: "layering" },
      { detail: "styles/x.css is not in STUDIO_STYLESHEETS", rule: "stylesheets" },
    ]).join("\n");
    expect(lines).toContain("[layering]");
    expect(lines).toContain("[stylesheets]");
    expect(lines).toContain("check-studio-package.ts");
  });
});

describe("analyze", () => {
  /* The real package. This is the assertion the CI job makes, and having it here means a
     violation is a red test as well as a red job. */
  test("the committed package keeps its own promises", () => {
    expect(analyze()).toEqual([]);
  });

  /* The spec half of rule 6 is the CI job's, which reads studio.md from the CLI entry point; the
     suite does not read the spec, so an edit to it need not rerun Studio. */
  test("a spec handed in is held to the committed manifest", () => {
    // SAFETY: the committed package.json is a JSON object whose `dependencies` is a name-to-range map.
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    const names = Object.keys(pkg.dependencies);
    const fixture = (omit?: string) =>
      [
        "## 11. Dependencies",
        "| Package | Use |",
        "| --- | --- |",
        ...names.filter((n) => n !== omit).map((n) => `| \`${n}\` | x |`),
        "### 11.1 Bundle Layout",
      ].join("\n");
    expect(analyze(undefined, fixture())).toEqual([]);
    const drift = analyze(undefined, fixture("monaco-editor"));
    expect(drift).toHaveLength(1);
    expect(drift[0]!.rule).toBe("dependencies");
    expect(drift[0]!.detail).toContain("monaco-editor");
  });
});
