/**
 * Golden tests for the CI gate, pinned against the REAL on-disk workspace graph.
 *
 * That is deliberate. A fixture graph would let a package rename pass here and then silently
 * un-gate a suite in CI; pinning to the real graph means renaming a package changes these
 * expectations and reds this file — which is the red X the design is built around.
 */

import { describe, expect, test } from "bun:test";
import { readWorkspaces } from "../lib/workspaces.ts";
import { anchorProblems, decide } from "./affected.ts";
import type { ExtraEdge } from "./affected.ts";

const workspaces = await readWorkspaces();

/** Flags of the workspaces whose test job would run for this diff. */
function flagsFor(...changed: string[]): string[] {
  const byDir = new Map(workspaces.map((w) => [w.dir, w.flag]));
  return decide(changed, workspaces)
    .testDirs.map((d) => byDir.get(d)!)
    .toSorted();
}

describe("the whole matrix", () => {
  test("a schema change reaches every workspace that depends on it", () => {
    const flags = flagsFor("packages/schema/src/schema.ts");
    /*
     * Every workspace, `ai` included. It used to be the one exception — it depended on nothing and
     * only studio depended on it — and it stopped being one the moment `streaming-client.ts` began
     * reading RFC 9457 problem bodies through `@jxsuite/protocol`, which depends on schema. That is
     * exactly the drift this file exists to make visible: a dependency added for a two-line read
     * widened the CI matrix, and the graph is pinned here so it says so out loud.
     */
    expect(flags).toContain("ai");
    expect(flags).toContain("studio");
    expect(flags).toContain("server");
    expect(flags).toContain("parser");
    /*
     * Every workspace, `catalog` included. The catalogue still names the first-party extensions as
     * data, so no core package acquires a dependency on `extensions/*` (specs/extensions.md §2);
     * its one dependency is `@jxsuite/protocol`, whose `ExtensionSectionInfo` is the section entry
     * it lists, and protocol depends on schema. A core-to-core edge is not the edge that rule
     * forbids.
     */
    expect(flags).toContain("catalog");
    /*
     * Every workspace but `test-support`, which is the one that must depend on nothing: it is the
     * shared test preload every happy-dom suite loads, so an edge from it to any `@jxsuite` package
     * would put that package's own suite downstream of itself.
     */
    expect(flags).not.toContain("test-support");
    /*
     * And but `compiler-binding`, the loader for the compiler's native addon: it reads no document
     * and imports no `@jxsuite` package, so a schema change cannot reach it.
     */
    expect(flags).not.toContain("compiler-binding");
    expect(flags.length).toBe(workspaces.length - 2);
  });

  test("a change to the shared test preload retests every suite that loads it", () => {
    const flags = flagsFor("packages/test-support/src/dom-equality.ts");
    for (const consumer of ["studio", "ui", "runtime", "compiler", "auth", "parser", "import"]) {
      expect(flags).toContain(consumer);
    }
    expect(flags).toContain("test-support");
    expect(flags).not.toContain("schema");
  });

  test("a root manifest change runs everything", () => {
    const d = decide(["package.json"], workspaces);
    expect(d.mode).toBe("all");
    expect(d.testDirs.length).toBe(workspaces.length);
    expect(d.bundles).toEqual(["compiler", "runtime", "studio"]);
  });

  test("the gate's own source runs everything, so a PR editing it is not graded by it", () => {
    expect(decide(["scripts/ci/affected.ts"], workspaces).mode).toBe("all");
    expect(decide(["scripts/lib/workspaces.ts"], workspaces).mode).toBe("all");
    expect(decide([".github/workflows/test.yml"], workspaces).mode).toBe("all");
  });

  test("an unclassified path fails OPEN rather than narrowing the run", () => {
    const d = decide(["some-new-toplevel-dir/thing.ts"], workspaces);
    expect(d.mode).toBe("all");
    expect(d.reason).toContain("matches no rule");
  });
});

describe("nothing at all", () => {
  test("a docs-only diff runs no test job", () => {
    const d = decide(["docs/start/install.md"], workspaces);
    expect(d.testDirs).toEqual([]);
    expect(d.lensMutants).toBe(false);
    expect(d.bundles).toEqual([]);
  });

  test("a workflow-only diff runs no test job — the dependabot shape", () => {
    // A PR whose entire content is `actions/upload-artifact@4 -> @7` used to run 18 test jobs,
    // The full checks chain, three bundle builds and a Chromium screenshot capture.
    const d = decide([".github/workflows/publish.yml", ".github/dependabot.yml"], workspaces);
    expect(d.testDirs).toEqual([]);
    expect(d.bundles).toEqual([]);
  });

  test("a plans-only diff runs no test job", () => {
    // Plans are prose under a new top-level directory, which would otherwise FAIL OPEN into all
    // Twenty-two workspaces on every census and detailing pull request.
    const d = decide(["plans/README.md", "plans/compiler/csp-emission.md"], workspaces);
    expect(d.mode).not.toBe("all");
    expect(d.testDirs).toEqual([]);
    expect(d.bundles).toEqual([]);
  });

  test("a benchmark-only diff runs no test job", () => {
    // `bench/` is a new top-level directory that would otherwise FAIL OPEN into every workspace.
    const d = decide(["bench/runtime.bench.ts", "bench/vitest.config.ts"], workspaces);
    expect(d.mode).not.toBe("all");
    expect(d.testDirs).toEqual([]);
    expect(d.bundles).toEqual([]);
  });

  test("a plan landing with its code runs only that code's workspace", () => {
    const d = decide(
      ["plans/compiler/csp-emission.md", "packages/compiler/src/csp.ts"],
      workspaces,
    );
    expect(d.testDirs).toContain("packages/compiler");
    expect(d.testDirs).not.toContain("packages/studio");
  });

  test("an empty diff runs nothing", () => {
    const d = decide([], workspaces);
    expect(d.testDirs).toEqual([]);
    expect(d.bundles).toEqual([]);
  });
});

describe("the nix build", () => {
  /*
   * It runs on the RELEASE pull request alone. It used to be gated on the derivation's own inputs
   * — bun.lock, package.json, packages/desktop/** — which is most Dependabot pull requests, and it
   * is by far the slowest job in this workflow. The trade is deliberate and it is a real one: a
   * dependency bump that breaks packaging no longer blocks its own auto-merge. It is caught one
   * step later instead, on the release pull request, where `ci` still requires this job.
   */
  test("nix is gated on the release branch, not on a diff", async () => {
    const workflow = await Bun.file(".github/workflows/test.yml").text();
    expect(workflow).toContain("if: startsWith(github.head_ref, 'release-please--')");
    expect(workflow).toContain("uses: ./.github/workflows/nix.yml");
    // `head_ref` is empty on `push`, so the push-to-main run of THIS workflow does not build nix.
    // Nix.yml's own `push: main` trigger owns that leg, and it exists for the cache, not the check.
    expect(workflow).not.toContain("needs.changes.outputs.nix");
  });

  test("the branch prefix is the one release-please actually opens", async () => {
    /* Not derivable from release-please-config.json: the branch name is release-please's default,
     * `release-please--branches--<target>`. Pinned from the merged pull requests in this repo
     * (#171, #164, #159 … all `release-please--branches--main`), and asserted here so a change to
     * `separate-pull-requests` or a branch-prefix setting has to come past this line. The prefix the
     * workflow gates on is read back from it, so the gate and that branch name cannot drift apart. */
    const workflow = await Bun.file(".github/workflows/test.yml").text();
    const prefix = workflow.match(/startsWith\(github\.head_ref, '([^']+)'\)/)?.[1];
    expect(`${prefix}branches--main`).toBe("release-please--branches--main");
  });

  test("ci still depends on nix, so a red derivation blocks the RELEASE pull request", async () => {
    // The whole value of moving it: skipped is green, failed is not. `ci` is the one name branch
    // Protection points at, and a nix job it does not depend on could not block anything.
    const workflow = await Bun.file(".github/workflows/test.yml").text();
    const list = /^ {2}ci:\n(?:.*\n)*? {4}needs:\s*\[([^\]]*)\]/m.exec(workflow)?.[1] ?? "";
    // The list is long enough that the formatter breaks it over lines, hence `\s*` and the trim.
    expect(list.split(",").map((name) => name.trim())).toContain("nix");
  });

  test("the derivation's inputs still cost NOTHING in the test matrix", () => {
    // This is what kept flake.nix out of GLOBAL, and it outlives the gate: no test suite reads
    // These, so they must not fail open into the whole ~22-job fan-out either.
    for (const path of ["flake.nix", "flake.lock", "bun.nix"]) {
      const d = decide([path], workspaces);
      expect(d.mode).toBe("affected");
      expect(d.testDirs).toEqual([]);
      expect(d.bundles).toEqual([]);
    }
  });

  test("agent tooling config costs NOTHING in the test matrix", () => {
    // No suite reads these; unclassified, each would fail open into the whole fan-out.
    for (const path of [
      ".mcp.json",
      "scripts/AGENTS.md",
      "scripts/CLAUDE.md",
      ".github/AGENTS.md",
    ]) {
      const d = decide([path], workspaces);
      expect(d.mode).toBe("affected");
      expect(d.testDirs).toEqual([]);
      expect(d.bundles).toEqual([]);
    }
  });

  test("nix.yml must not ALSO carry its own pull_request trigger", async () => {
    // Two triggers would mean two builds of the same commit on the release pull request, in
    // Different concurrency groups, neither cancelling the other. test.yml owns this leg.
    const workflow = await Bun.file(".github/workflows/nix.yml").text();
    const triggers = workflow.slice(workflow.indexOf("\non:"), workflow.indexOf("\npermissions:"));
    expect(triggers).not.toContain("pull_request:");
    expect(triggers).toContain("workflow_call:");
  });

  test("test.yml requires studio-dist, and gates it on this script's output", async () => {
    // The dist gate needs a real build, so it cannot live in `checks`. That makes it a job of its
    // Own, and a job of its own is only load-bearing if the `ci` aggregate depends on it — the
    // Assertion above pins that. This one pins the other half: it runs when, and only when, the
    // Diff can reach studio's bundle. It consumes `gate_bundle`, which affected.ts already computes
    // For bundle-analysis, so there is no second gate to keep in step.
    const workflow = await Bun.file(".github/workflows/test.yml").text();
    expect(workflow).toContain("if: contains(fromJSON(needs.changes.outputs.bundles), 'studio')");
  });

  test("the eight-platform addon build runs for a diff that can change the addon, and no other", async () => {
    const { buildsAddon } = await import("./affected.ts");
    expect(buildsAddon(["packages/compiler-binding/crates/jx_media/Cargo.toml"])).toBe(true);
    expect(buildsAddon([".github/workflows/addon.yml"])).toBe(true);
    expect(buildsAddon([".github/actions/setup-rust/action.yml"])).toBe(true);
    expect(buildsAddon(["bun.lock", "packages/compiler/src/site/image-optimizer.ts"])).toBe(false);
    const workflow = await Bun.file(".github/workflows/test.yml").text();
    expect(workflow).toContain("if: needs.changes.outputs.addon == 'true'");
  });

  test("the kit builds on Windows for a diff that can change it, and no other", async () => {
    const { buildsKit } = await import("./affected.ts");
    expect(buildsKit(["scripts/build-ui-dist.ts"], workspaces)).toBe(true);
    expect(buildsKit(["packages/ui/components/button.json"], workspaces)).toBe(true);
    expect(buildsKit(["packages/compiler/src/shared.ts"], workspaces)).toBe(true);
    expect(buildsKit([".github/workflows/test.yml"], workspaces)).toBe(true);
    expect(buildsKit(["packages/studio/src/main.ts", "docs/start/install.md"], workspaces)).toBe(
      false,
    );
    const workflow = await Bun.file(".github/workflows/test.yml").text();
    expect(workflow).toContain("if: needs.changes.outputs.kit_windows == 'true'");
    expect(workflow).toContain("runs-on: windows-latest");
  });

  test("every output the changes job forwards is one this script actually writes", async () => {
    /*
     * The mirror of the rule below, and the same silent failure from the other end: a job output
     * Wired to `steps.affected.outputs.<name>` that the script never writes resolves to the empty
     * String, so every consumer of it quietly reads false. `gate_nix` became exactly that the
     * Moment the nix gate was deleted, and only this assertion would have said so.
     */
    const workflow = await Bun.file(".github/workflows/test.yml").text();
    const script = await Bun.file("scripts/ci/affected.ts").text();
    const block = workflow.slice(workflow.indexOf("    outputs:"), workflow.indexOf("    steps:"));
    const wired = [...block.matchAll(/steps\.affected\.outputs\.(\w+)/g)].map((m) => m[1]);
    const written = new Set([...script.matchAll(/^ {4}(\w+):/gm)].map((m) => m[1]));
    expect(wired.length).toBeGreaterThan(0);
    expect(wired.filter((name) => !written.has(name))).toEqual([]);
  });

  test("every needs.changes output a job reads is one the changes job declares", async () => {
    // A `needs.<job>.outputs.<name>` that the producing job never declares is not an error in
    // Actions — it resolves to the empty string. So `contains(fromJSON(""), 'studio')` is simply
    // False, forever, and the job it guards silently never runs. That is exactly how studio-dist
    // Shipped dead: affected.ts sets the STEP output `gate_bundle`, the changes job forwarded
    // Five other outputs and not that one, and nothing anywhere said so.
    const workflow = await Bun.file(".github/workflows/test.yml").text();
    const block = workflow.slice(workflow.indexOf("    outputs:"), workflow.indexOf("    steps:"));
    const declared = new Set([...block.matchAll(/^ {6}(\w+):/gm)].map((m) => m[1]));
    const read = new Set(
      [...workflow.matchAll(/needs\.changes\.outputs\.(\w+)/g)].map((m) => m[1]),
    );
    expect(declared.size).toBeGreaterThan(0);
    expect([...read].filter((name) => !declared.has(name))).toEqual([]);
  });
});

describe("edges package.json cannot see", () => {
  test("a screenshot script retests studio ONLY — not studio's dependents", () => {
    // Studio's suite imports scripts/lib/png.ts. Desktop depends on studio, but desktop's tests
    // Do not read png.ts, so pulling desktop in would be over-running.
    expect(flagsFor("scripts/lib/png.ts")).toEqual(["studio"]);
    expect(flagsFor("scripts/screenshots/manifest.json")).toEqual(["studio"]);
    expect(flagsFor("scripts/check-shot-contract.ts")).toEqual(["studio"]);
  });

  test("a committed site config retests studio", () => {
    expect(flagsFor("sites/jxsuite.com/project.jxn")).toEqual(["studio"]);
    expect(flagsFor("sites/test-blank/pages/index.json")).toEqual(["studio"]);
  });

  test("a site page that is not a project config retests nothing", () => {
    expect(flagsFor("sites/jxsuite.com/pages/index.md")).toEqual([]);
  });

  test("examples retests the compiler, whose CLI suite compiles it as a fixture", () => {
    expect(flagsFor("examples/components/todo-app.json")).toEqual(["compiler"]);
  });

  test("an example component the parity suite mounts retests the runtime as well", () => {
    expect(flagsFor("examples/components/user-card.json")).toEqual(["compiler", "runtime"]);
  });

  test("a schema.md edit retests schema alone, and another spec retests nothing", () => {
    expect(flagsFor("specs/schema.md")).toEqual(["schema"]);
    expect(flagsFor("specs/compiler.md")).toEqual([]);
  });

  test("a starter page retests the parser, whose round-trip corpus reads it", () => {
    expect(flagsFor("packages/starters/sites/portfolio/README.md")).toContain("parser");
  });

  test("a jx-markdown spec edit retests the parser", () => {
    expect(flagsFor("specs/jx-markdown.md")).toEqual(["parser"]);
  });

  test("a path matching two edges seeds both", () => {
    expect(flagsFor("examples/components/todo-app.md")).toEqual(["compiler", "parser"]);
    const page = flagsFor("packages/starters/sites/portfolio/pages/index.md");
    expect(page).toContain("parser");
    expect(page).toContain("server");
  });

  test("an extension's source retests schema — the inverted edge", () => {
    // No workspace depends on @jxsuite/search: a project installs its extensions, and the host
    // Lends it none (specs/extensions.md). Without the edge this would be `search` alone, and
    // Schema's class-drift test, which walks every extension's src, would not have run. The
    // Compiler edge fires too (search's src is read by compiler tests): every matching edge applies.
    expect(flagsFor("extensions/search/src/index.ts")).toEqual([
      "compiler",
      "schema",
      "search",
      "server",
    ]);
  });

  test("a class descriptor retests every suite that reads it, each through its own edge", () => {
    const path = "extensions/search/src/SearchIndex.class.json";
    const flags = flagsFor(path);
    for (const flag of ["catalog", "schema", "search", "studio"]) {
      expect(flags).toContain(flag);
    }
    expect(decide([path], workspaces).lensMutants).toBe(true);
  });

  test("the inverted edge adds schema WITHOUT dragging in schema's dependents", () => {
    const flags = flagsFor("extensions/search/src/index.ts");
    expect(flags).not.toContain("studio");
    expect(flags).not.toContain("desktop");
    expect(flags.length).toBe(4);
  });

  test("an extension change still expands its own real dependents", () => {
    const flags = flagsFor("extensions/parser/src/index.ts");
    expect(flags).toContain("parser");
    expect(flags).toContain("schema"); // The inverted edge.
    expect(flags).toContain("compiler"); // A genuine devDependency.
    expect(flags).toContain("desktop"); // Through compiler, server and starters.
  });
});

describe("lens-mutants", () => {
  test("runs when studio is in the test set", () => {
    expect(decide(["packages/studio/src/canvas/pane.ts"], workspaces).lensMutants).toBe(true);
    expect(decide(["scripts/lib/png.ts"], workspaces).lensMutants).toBe(true);
  });

  test("does not run for a package studio merely depends on", () => {
    // Studio IS retested for a markup change — markup is a real dependency — but the mutation
    // Targets are studio's own source, and a markup edit cannot make one of those mutants
    // Survive. Gating on the test set instead would fire this 87s job on most PRs in the repo.
    expect(flagsFor("packages/markup/src/index.ts")).toContain("studio");
    expect(decide(["packages/markup/src/index.ts"], workspaces).lensMutants).toBe(false);
  });

  test("does not run when studio is untouched", () => {
    expect(decide(["docs/x.md"], workspaces).lensMutants).toBe(false);
    expect(decide(["packages/server/src/server.ts"], workspaces).lensMutants).toBe(false);
  });
});

describe("bundles use the DEPENDENCY closure, not the dependent closure", () => {
  test("a studio change rebuilds only studio's bundle", () => {
    expect(decide(["packages/studio/src/studio.ts"], workspaces).bundles).toEqual(["studio"]);
  });

  test("a schema change rebuilds all three, because all three bundle it", () => {
    expect(decide(["packages/schema/src/schema.ts"], workspaces).bundles).toEqual([
      "compiler",
      "runtime",
      "studio",
    ]);
  });

  test("a runtime change rebuilds runtime, compiler and studio but not the reverse", () => {
    const { bundles } = decide(["packages/runtime/src/runtime.ts"], workspaces);
    expect(bundles).toContain("runtime");
    expect(bundles).toContain("compiler");
    expect(bundles).toContain("studio");
  });

  test("a server change rebuilds nothing — no bundle imports the server", () => {
    expect(decide(["packages/server/src/server.ts"], workspaces).bundles).toEqual([]);
  });

  test("a suite-only edge does not rebuild a bundle", () => {
    // Studio's tests read png.ts; studio's BUNDLE does not.
    expect(decide(["scripts/lib/png.ts"], workspaces).bundles).toEqual([]);
  });
});

describe("the rename ratchet", () => {
  test("the repository as committed has no anchor problems", () => {
    expect(anchorProblems(workspaces)).toEqual([]);
  });

  test("an edge whose evidence file has moved fails, naming the file and the edge", () => {
    const moved: ExtraEdge[] = [
      {
        patterns: ["scripts/whatever.ts"],
        seeds: ["packages/studio"],
        evidence: ["packages/studio/tests/this-test-was-renamed.test.ts"],
        why: "irrelevant",
      },
    ];
    const problems = anchorProblems(workspaces, moved);
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("this-test-was-renamed.test.ts");
    expect(problems[0]).toContain("packages/studio");
  });

  test("an edge seeding a workspace that no longer exists fails", () => {
    const gone: ExtraEdge[] = [
      {
        patterns: ["x/**"],
        seeds: ["packages/renamed-away"],
        evidence: ["package.json"],
        why: "irrelevant",
      },
    ];
    expect(anchorProblems(workspaces, gone)[0]).toContain("packages/renamed-away");
  });

  test("a bundle naming a package that is not a workspace fails", () => {
    const problems = anchorProblems(workspaces, [], ["compiler", "not-a-package"]);
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("not-a-package");
  });
});

describe("combinations", () => {
  test("a mixed diff unions its parts", () => {
    const flags = flagsFor("docs/x.md", "packages/markup/src/index.ts", "examples/foo.json");
    expect(flags).toContain("markup");
    expect(flags).toContain("compiler");
    expect(flags).toContain("import"); // Depends on markup.
  });

  test("one global path in a mixed diff still runs everything", () => {
    expect(decide(["docs/x.md", "bun.lock"], workspaces).mode).toBe("all");
  });
});
