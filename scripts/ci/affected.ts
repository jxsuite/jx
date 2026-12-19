/**
 * Decides which CI jobs a pull request can actually fail, and emits that decision as GitHub Actions
 * job outputs. Consumed by the `changes` job in .github/workflows/test.yml.
 *
 * The rule this implements: a check runs when its inputs changed, and not otherwise. The rule it
 * does NOT implement: gating everything. Measured on green run 31489926926, lint is 1s, both
 * typechecks are 5s, and all four docs gates together are 3s — while a fresh job costs ~15s to
 * provision. Gating those would make CI slower. Only three things here are worth a gate: the
 * per-workspace test matrix (0.3-5.3 min each), `check-lens-mutants` (87s), and the bundle builds
 * (20s each). Everything else stays unconditional in the `checks` job.
 *
 * Correctness before economy. Three properties matter more than any minute saved:
 *
 * 1. The matrix is DERIVED from disk. The hand-maintained 18-entry list it replaces had no guard at
 *    all: add a package, forget to list it, and it is never tested.
 * 2. `package.json` is not the whole graph. Several suites reach across workspaces at the filesystem
 *    level and are invisible to a dependency reader — see EXTRA_EDGES, where each one carries the
 *    test file that proves it, asserted to exist on startup.
 * 3. Unknown paths FAIL OPEN. A changed file matching no rule turns everything on rather than quietly
 *    narrowing the run. New top-level directories therefore cost a full run, once, until someone
 *    classifies them — which is the right direction to be wrong in.
 *
 * In CI it derives the diff from the merge base with the base branch. To see what a working diff
 * would trigger, pipe one in:
 *
 *     git diff --name-only origin/main... | bun scripts/ci/affected.ts --stdin
 */

import { existsSync } from "node:fs";
import { dependencyClosure, dependentClosure, readWorkspaces } from "../lib/workspaces.ts";
import type { Workspace } from "../lib/workspaces.ts";

/**
 * A change to any of these invalidates every assumption below, so everything runs. The gate's own
 * inputs are in here on purpose: a PR that edits the gate must not be graded by it.
 */
const GLOBAL = [
  "package.json",
  /* The exact Bun every job installs (.github/actions/setup-bun). A different Bun moves coverage
     figures and matcher output in every suite, so a bump is a full run by construction. */
  ".bun-version",
  "bun.lock",
  "bunfig.toml",
  "tsconfig.json",
  "types.d.ts",
  ".oxlintrc.json",
  ".oxlintrc.typecheck.json",
  ".oxlintignore",
  ".github/workflows/test.yml",
  ".github/actions/**",
  "scripts/ci/**",
  "scripts/lib/workspaces.ts",
];

/**
 * Dependency edges that exist in the filesystem but not in any `package.json`. Each declares the
 * test file that justifies it; those files are asserted to exist at startup, so deleting one reds
 * this script — the FIRST job in the graph — instead of silently un-gating a suite.
 */
export interface ExtraEdge {
  /** Changed-path globs that trigger this edge. */
  patterns: string[];
  /** Workspace dirs to add to the test set (their dependents come along automatically). */
  seeds: string[];
  /** Files proving the edge is real. Asserted to exist. */
  evidence: string[];
  why: string;
}

const EXTRA_EDGES: ExtraEdge[] = [
  {
    patterns: ["specs/schema.md"],
    seeds: ["packages/schema"],
    evidence: ["packages/schema/tests/project-schema-spec.test.ts"],
    why: "packages/schema's project-schema-spec test reads specs/schema.md §3.2 and holds its key list to projectConfigSchema in both directions, so an edit to that spec must retest schema. The spec is read by a test, not by schema's output, so schema's dependents are not retested.",
  },
  {
    patterns: ["packages/server/tests/fixtures/ai-upstream/**"],
    seeds: ["packages/ai"],
    evidence: ["packages/ai/tests/upstream-divergence.test.ts"],
    why: "The upstream SSE fixtures, and the proxy's frozen frames beside them, live under packages/server, but packages/ai's divergence test reads them: it runs createOpenAIStreamingClient over the same bodies and pins the list of fixtures where the two normalizers disagree against the committed *.server.json. packages/server depends on packages/ai (it runs @jxsuite/ai/gateway), never the reverse, so no package.json edge carries a fixture or server-golden change back to packages/ai, and this one must.",
  },
  {
    patterns: [
      "extensions/*/jx-extension.json",
      "extensions/*/package.json",
      "extensions/*/src/*.class.json",
      "extensions/*/src/*.class.jxn",
    ],
    seeds: ["packages/catalog"],
    evidence: ["packages/catalog/tests/catalog.test.ts"],
    why: "packages/catalog/catalog.json is GENERATED from every extension's manifest and the class descriptors it names, and no package.json edge records that: the catalogue names the extensions as data precisely so core keeps no dependency on them (specs/extensions.md §2). Its test holds the committed bytes to those files, so a manifest edit must retest it.",
  },
  {
    patterns: ["packages/compiler/src/site/bun-plugin.ts"],
    seeds: [
      "extensions/email",
      "extensions/commerce",
      "extensions/commerce-stripe",
      "extensions/commerce-square",
      "extensions/commerce-paypal",
      "extensions/commerce-authorizenet",
    ],
    evidence: [
      "extensions/email/tests/classes.test.ts",
      "extensions/commerce/tests/classes.test.ts",
      "extensions/commerce-stripe/tests/stripe.test.ts",
      "extensions/commerce-square/tests/square.test.ts",
      "extensions/commerce-paypal/tests/paypal.test.ts",
      "extensions/commerce-authorizenet/tests/authorizenet.test.ts",
    ],
    why: "An extension whose classes are .class.jxn files carrying their code (spec.md §22.7) preloads the compiler's Bun plugin by path, so its tests can import them. It cannot depend on @jxsuite/compiler, which dev-depends on the extensions for its site-build tests, so no package.json edge carries a change to the plugin to the extension's tests.",
  },
  {
    patterns: ["packages/runtime/src/runtime.ts"],
    seeds: ["packages/compiler"],
    evidence: ["packages/compiler/tests/shadow-dom.test.ts"],
    why: "The shadow-DOM contract (spec.md §16.6) spans the compiler and the runtime, and the compiler's test drives the element emitter that both produce and consume.",
  },
  {
    patterns: [
      "scripts/check-image-lock.ts",
      "scripts/check-shot-contract.ts",
      "scripts/check-command-levels.ts",
      "scripts/check-chrome-budget.ts",
      "scripts/lib/png.ts",
      "scripts/screenshots/**",
    ],
    seeds: ["packages/studio"],
    evidence: [
      "packages/studio/tests/image-lock.test.ts",
      "packages/studio/tests/shot-contract-diff-gaps.test.ts",
      "packages/studio/tests/commands-ci-checks.test.ts",
      "packages/studio/tests/automation-commands.test.ts",
    ],
    why: "Studio's suite imports these CI scripts directly and spawns two more of them, and reads the screenshot manifest and its contract fixtures.",
  },
  {
    patterns: ["sites/*/project.json", "sites/*/project.jxn", "sites/test-blank/**"],
    seeds: ["packages/studio"],
    evidence: [
      "packages/studio/tests/project-config.test.ts",
      "packages/studio/tests/harness/load-fixture.ts",
    ],
    why: "project-config globs every committed sites/*/project file as its only real-formatting fixture; the DOM harness loads sites/test-blank as its site.",
  },
  {
    patterns: ["packages/site/src/site-style.ts"],
    seeds: ["packages/ui"],
    evidence: ["packages/ui/tests/theme.test.ts"],
    why: "An INVERTED edge: the kit does not depend on the site builder, yet its theme test imports buildSiteStyleCSS to hold the two readings of one style block in agreement — the kit emits the theme through buildStyleRules and the builder emits the same block for a page, and a divergence between them is exactly the defect that made installTheme a third emitter. Without this the test that guards the agreement never runs when the builder side moves.",
  },
  {
    patterns: ["packages/compiler/src/shared.ts"],
    seeds: ["packages/site"],
    evidence: ["packages/site/tests/site-style.test.ts"],
    why: "An INVERTED edge: the compiler depends on the site builder, yet the builder's test imports the compiler's compileStyles to hold the canvas sheet byte-for-byte to the page the build writes from one project style block (#296). The two used to disagree in silence — the build emitted a site's element-selector rules and the canvas dropped them — and without this edge the test that guards the agreement never runs when the compiler side moves.",
  },
  {
    patterns: ["examples/**"],
    seeds: ["packages/compiler"],
    evidence: [
      "packages/compiler/tests/cli.test.ts",
      "packages/compiler/tests/compile-element.test.ts",
    ],
    why: "The CLI suite compiles examples/ as its fixture site, and compile-element loads components out of examples/components.",
  },
  {
    patterns: [
      "examples/components/task-item.json",
      "examples/components/task-manager.json",
      "examples/components/task-stats.json",
      "examples/components/user-card.json",
      "examples/components/dynamic-list.json",
      "examples/components/fetch-demo.json",
    ],
    seeds: ["packages/runtime"],
    evidence: ["packages/runtime/tests/examples-pointer-parity.test.ts"],
    why: "The pointer-parity suite mounts these components through the interpreter and compares the DOM with the pre-migration copies beside it, so a change to one must retest the runtime. Runtime is upstream of compiler, and no import records the dependency.",
  },
  {
    patterns: ["extensions/*/src/**", "extensions/*/schemas/**"],
    seeds: ["packages/schema"],
    evidence: [
      "packages/schema/tests/validate-project.test.ts",
      "packages/schema/tests/class-schema-drift.test.ts",
    ],
    why: "An INVERTED edge: extensions depend on schema, yet schema's tests read parser's committed fragment and walk every extension's src for class definitions.",
  },
  {
    patterns: ["extensions/*/src/**/*.class.json"],
    seeds: ["packages/studio"],
    evidence: ["packages/studio/tests/icons.test.ts", "packages/studio/tests/format-fixture.ts"],
    why: "Studio's icon check walks every extension class for the glyph names it declares, and its format fixture reads the parser's Markdown class, so editing a class descriptor has to re-run Studio's suite. Scoped to descriptors: an extension's code is not read.",
  },
  {
    patterns: ["extensions/feed/src/**", "extensions/parser/src/**", "extensions/search/src/**"],
    seeds: ["packages/compiler", "packages/server"],
    evidence: [
      "packages/compiler/tests/feed-integration.test.ts",
      "packages/compiler/tests/site-build-hold.test.ts",
      "packages/compiler/tests/sitemap-lastmod.test.ts",
      "packages/compiler/tests/vault-content.test.ts",
      "packages/server/tests/refactor-apply.test.ts",
    ],
    why: "Four compiler tests build a real project that loads @jxsuite/parser (and, for feeds and search, @jxsuite/feed and @jxsuite/search), so a change to any of the three extensions' src can break a compiler test. The vault one builds a documentation vault through the parser's filters, routes, links and callouts and checks the sitemap and the search index it feeds, so it needs `@jxsuite/search` as well. The sitemap one spans three packages by construction: the parser carries an entry's timestamp, the compiler lifts it onto the route, and the sitemap prints it. The refactor engine reads the parser's class descriptors by absolute path to drive its write-back capabilities against the real Csv and Markdown declarations, which is the one thing the parity suite cannot do — it stages starters into a temp directory, where a bare @jxsuite/parser resolves to the PUBLISHED package. Server is already a dependent of compiler, so this seed is redundant today and is named anyway: it is the edge that is actually asserted, and a later narrowing of the compiler seed must not silently un-gate it.",
  },
  {
    patterns: ["packages/starters/sites/**"],
    seeds: ["packages/compiler"],
    evidence: ["packages/compiler/tests/jxn-build.test.ts"],
    why: "Every starter is built from .json and again from .jxn, and the two outputs are compared byte for byte, so a change to any starter can show a difference between the two readers.",
  },
  {
    patterns: ["packages/starters/sites/portfolio/**", "packages/starters/sites/real-estate/**"],
    seeds: ["packages/server"],
    evidence: ["packages/server/tests/refactor-parity.test.ts"],
    why: "The refactor engine's read/write parity is asserted against these two committed starters rather than a hand-built fixture, deliberately: the reference shapes it was blind to are exactly the ones nobody thought to author into a fixture ($props in a markdown directive, a content entry's frontmatter, defaults.layout, a rooted URL naming a file under public/). That makes the starters' own content part of the assertion, so editing one has to re-run the engine's suite.",
  },
];

/**
 * Paths that are understood to affect no test workspace. Anything matching neither these, nor a
 * workspace prefix, nor an extra edge, nor GLOBAL, turns everything on (see FAIL OPEN above).
 */
const NO_TESTS = [
  // The Nix derivation's inputs. No test suite reads them, so they must not FAIL OPEN into the
  // Whole matrix. Nothing here gates the `nix` job any more — it runs on the release pull request
  // Alone (test.yml), so this list is only about keeping the test matrix off them.
  "flake.nix",
  "flake.lock",
  "bun.nix",
  "docs/**",
  "specs/**",
  // Transient implementation plans (plans/README.md). Prose no suite reads; `plans:check` runs in
  // The ungated `checks` job, and `scripts/docs/**` above already keeps its own source off the matrix.
  "plans/**",
  // CodSpeed benchmarks (codspeed.yml runs them on every pull request). No test suite imports them,
  // And `tsc` in the ungated `checks` job is what proves their types.
  "bench/**",
  "scripts/docs/**",
  "sites/**",
  ".github/**",
  ".husky/**",
  ".claude/**",
  "branding/**",
  "*.md",
  "LICENSE",
  "codecov.yml",
  ".gitattributes",
  ".gitignore",
  ".oxfmtrc.json",
  // Agent tooling: the MCP servers a coding agent starts, and the agent notes at every depth. Only
  // `scripts/**` tests read the notes, and those run on every pull request regardless.
  ".mcp.json",
  "**/AGENTS.md",
  "**/CLAUDE.md",
  "commitlint.config.ts",
  "release-please-config.json",
  ".release-please-manifest.json",
];

/** Bundles built by bundle-analysis.yml, keyed by the workspace whose bundle it is. */
const BUNDLES = ["compiler", "runtime", "studio"];

function matches(path: string, patterns: string[]): boolean {
  return patterns.some((p) => new Bun.Glob(p).match(path));
}

/** The workspace a path lives in, if any. */
function owningWorkspace(path: string, workspaces: Workspace[]): string | undefined {
  return workspaces.find((w) => path === w.dir || path.startsWith(`${w.dir}/`))?.dir;
}

/**
 * The workspaces an EXTRA_EDGES entry seeds for `path`. `scripts/lib/test-selection.ts` reads this
 * to refuse file-level narrowing there: an extra edge exists precisely because no import records
 * the dependency, so an import graph cannot say which of the seeded suite's tests it reaches.
 */
export function edgeSeeds(path: string): string[] {
  return [...new Set(EXTRA_EDGES.filter((e) => matches(path, e.patterns)).flatMap((e) => e.seeds))];
}

/**
 * Every anchor this script's correctness depends on. A rename that moves one of these reds the gate
 * by name rather than degrading it to a narrower run nobody notices.
 */
export function anchorProblems(
  workspaces: Workspace[],
  edges: ExtraEdge[] = EXTRA_EDGES,
  bundles: string[] = BUNDLES,
): string[] {
  const problems: string[] = [];

  for (const edge of edges) {
    for (const file of edge.evidence) {
      if (!existsSync(file)) {
        problems.push(
          `EXTRA_EDGES evidence is gone: ${file}\n` +
            `  That file is why ${edge.seeds.join(", ")} is retested for ${edge.patterns[0]}.\n` +
            `  If the edge is genuinely gone, delete it from scripts/ci/affected.ts. If the test\n` +
            `  simply moved, point the evidence at its new path.`,
        );
      }
    }
    for (const seed of edge.seeds) {
      if (!workspaces.some((w) => w.dir === seed)) {
        problems.push(`EXTRA_EDGES seeds a workspace that does not exist: ${seed}`);
      }
    }
  }

  // Every workspace the matrix will emit must carry a coverage threshold — AGENTS.md's per-file
  // Ratchet is enforced by each workspace's own bunfig, and a workspace without one is silently
  // Exempt from the policy.
  for (const w of workspaces) {
    const bunfig = `${w.dir}/bunfig.toml`;
    if (!existsSync(bunfig)) {
      problems.push(
        `${w.dir} has no bunfig.toml, so it has no coverageThreshold and the per-file coverage\n` +
          `  ratchet does not apply to it. See AGENTS.md, Testing & Coverage Policy.`,
      );
    }
  }

  for (const bundle of bundles) {
    if (!workspaces.some((w) => w.flag === bundle)) {
      problems.push(
        `BUNDLES names '${bundle}', which is not a workspace. bundle-analysis.yml builds it, so\n` +
          `  either the package was renamed or the workflow's matrix is stale.`,
      );
    }
  }

  return problems;
}

function assertAnchors(workspaces: Workspace[]): void {
  const problems = anchorProblems(workspaces);
  if (problems.length > 0) {
    console.error(`affected.ts: ${problems.length} anchor(s) failed:\n\n${problems.join("\n\n")}`);
    process.exit(1);
  }
}

/**
 * What the compiler's native addon is built from, on every platform (.github/workflows/addon.yml).
 * A pull request that touches one of these builds all eight; no other does, because the eight
 * include macOS and Windows runners and a dependency bump that cannot reach Rust should not pay for
 * them. The Linux x64 build every pull request already makes is in the test matrix.
 */
const ADDON_INPUTS = [
  "packages/compiler-binding/**",
  ".github/workflows/addon.yml",
  ".github/actions/setup-rust/**",
];

/** Whether a diff can change what a platform's addon build produces. */
export function buildsAddon(changed: readonly string[]): boolean {
  return changed.some((path) => matches(path, ADDON_INPUTS));
}

/**
 * What the kit's compiled distribution (`bun run build:ui`) is built from, besides the workspaces
 * it imports. The build runs on Windows too, because a desktop release builds it there and a path
 * that is fine on every other platform is a syntax error in a generated module on that one. Only a
 * release exercised it before, so the first failure arrived with a desktop build.
 */
const KIT_INPUTS = [
  "scripts/build-ui-dist.ts",
  "scripts/build-ui-dist.test.ts",
  ".github/workflows/test.yml",
];

/** The workspaces whose source `build:ui` compiles or bundles. */
const KIT_SEEDS = ["packages/ui", "packages/compiler"];

/** Whether a diff can change what the kit's build produces or how it runs on a Windows runner. */
export function buildsKit(changed: readonly string[], workspaces: Workspace[]): boolean {
  const inputs = dependencyClosure(workspaces, KIT_SEEDS);
  return changed.some((path) => {
    const owner = owningWorkspace(path, workspaces);
    return matches(path, KIT_INPUTS) || (owner !== undefined && inputs.has(owner));
  });
}

interface Decision {
  mode: "all" | "affected";
  reason: string;
  testDirs: string[];
  lensMutants: boolean;
  bundles: string[];
}

export function decide(changed: string[], workspaces: Workspace[]): Decision {
  const all = (reason: string): Decision => ({
    mode: "all",
    reason,
    testDirs: workspaces.map((w) => w.dir),
    lensMutants: true,
    bundles: [...BUNDLES],
  });

  if (changed.length === 0) {
    return {
      mode: "affected",
      reason: "no files changed",
      testDirs: [],
      lensMutants: false,
      bundles: [],
    };
  }

  // Two different things, deliberately kept apart.
  //
  // `changedWorkspaces` are packages whose own source moved. Their DEPENDENTS must be retested
  // Too, because every package resolves its @jxsuite deps straight to `src/` and CI never builds
  // First — a schema edit is observable in all seventeen suites downstream of it.
  //
  // `edgeTargets` are suites that read a file outside their own workspace. Only THAT suite is
  // Affected; nothing downstream of it is. Expanding these was the first version's bug: it made
  // Any extension source change retest all seventeen workspaces, because `class-schema-drift`
  // Reads `extensions/*/src` and schema has sixteen dependents. Schema's TEST is affected;
  // Schema's OUTPUT is not.
  const changedWorkspaces = new Set<string>();
  const edgeTargets = new Set<string>();
  const reasons: string[] = [];

  for (const path of changed) {
    if (matches(path, GLOBAL)) {
      return all(`${path} invalidates every assumption`);
    }

    // A path may trigger several edges (a class descriptor is read by the catalogue, schema's drift
    // Test and Studio), so every match seeds, not the first.
    const hits = EXTRA_EDGES.filter((e) => matches(path, e.patterns));
    for (const edge of hits) {
      for (const seed of edge.seeds) {
        if (!edgeTargets.has(seed)) {
          edgeTargets.add(seed);
          reasons.push(`${path} -> ${seed}`);
        }
      }
      // Fall through: a path can be BOTH a workspace's own source and an edge trigger
      // (`extensions/parser/src/**` changes parser and is read by schema's tests).
    }

    const owner = owningWorkspace(path, workspaces);
    if (owner) {
      changedWorkspaces.add(owner);
      continue;
    }

    if (hits.length > 0 || matches(path, NO_TESTS)) {
      continue;
    }

    // FAIL OPEN. A path nobody classified is a path whose blast radius nobody knows.
    return all(`${path} matches no rule in affected.ts — running everything`);
  }

  const testDirs = [
    ...dependentClosure(workspaces, changedWorkspaces).union(edgeTargets),
  ].toSorted();

  // A bundle rebuilds when the thing it bundles changes — the DEPENDENCY closure, the opposite
  // Direction from which suites must be retested. Only real source changes count: an edge target
  // Means someone's test reads a file, not that the bundle's input moved.
  const bundles = BUNDLES.filter((flag) => {
    const w = workspaces.find((x) => x.flag === flag)!;
    const inputs = dependencyClosure(workspaces, [w.dir]);
    return [...changedWorkspaces].some((s) => inputs.has(s));
  });

  return {
    mode: "affected",
    reason:
      reasons.length > 0 ? reasons.join("; ") : `${changedWorkspaces.size} workspace(s) changed`,
    testDirs,
    // Studio's OWN tree, not merely "studio is being retested". The mutation targets are files
    // Under packages/studio/src and the assertions are studio's own test files, so a change to
    // Something studio merely depends on — markup, schema — cannot make a mutant survive that
    // Would not have survived before. Gating on the test set instead would fire this 87s job on
    // Most PRs in the repo, since studio sits downstream of nearly everything.
    lensMutants: changedWorkspaces.has("packages/studio") || edgeTargets.has("packages/studio"),
    bundles,
  };
}

async function changedFiles(): Promise<string[]> {
  if (Bun.argv.includes("--stdin")) {
    const text = await Bun.stdin.text();
    return text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  }

  const baseRef = process.env.BASE_REF || "main";
  const base = `origin/${baseRef}`;
  const mergeBase = Bun.spawnSync(["git", "merge-base", base, "HEAD"]);
  if (mergeBase.exitCode !== 0) {
    console.error(`affected.ts: no merge base with ${base}; running everything`);
    return [];
  }
  const diff = Bun.spawnSync([
    "git",
    "diff",
    "--name-only",
    mergeBase.stdout.toString().trim(),
    "HEAD",
  ]);
  if (diff.exitCode !== 0) {
    console.error("affected.ts: git diff failed; running everything");
    return [];
  }
  return diff.stdout
    .toString()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

async function main(): Promise<void> {
  const workspaces = await readWorkspaces();
  assertAnchors(workspaces);

  const event = process.env.GITHUB_EVENT_NAME ?? "";
  let decision: Decision;
  // A release builds every platform itself (publish.yml), so only a pull request asks here.
  let addon = false;
  // A push to main builds the kit on Windows like every other job: it is the safety net.
  let kit = Boolean(event) && event !== "pull_request";

  if (event && event !== "pull_request") {
    // Push to main, the nightly cron, and manual dispatch all run everything. This is the
    // Safety net for a gate mapping that has gone stale, and it is what keeps every Codecov
    // Flag's baseline on main complete for `carryforward` to carry from (codecov.yml).
    decision = {
      mode: "all",
      reason: `${event} is never gated`,
      testDirs: workspaces.map((w) => w.dir),
      lensMutants: true,
      bundles: [...BUNDLES],
    };
  } else {
    const changed = await changedFiles();
    addon = buildsAddon(changed);
    kit = buildsKit(changed, workspaces);
    decision =
      changed.length === 0 && event
        ? {
            mode: "all",
            reason: "could not determine the diff",
            testDirs: workspaces.map((w) => w.dir),
            lensMutants: true,
            bundles: [...BUNDLES],
          }
        : decide(changed, workspaces);
  }

  const byDir = new Map(workspaces.map((w) => [w.dir, w]));
  const include = decision.testDirs.map((dir) => ({ dir, flag: byDir.get(dir)!.flag }));

  const outputs = {
    mode: decision.mode,
    reason: decision.reason,
    test_matrix: JSON.stringify({ include }),
    has_tests: String(include.length > 0),
    all_workspaces: JSON.stringify(workspaces.map((w) => w.flag)),
    gate_lens_mutants: String(decision.lensMutants),
    gate_bundle: JSON.stringify(decision.bundles),
    gate_addon: String(addon),
    gate_kit_windows: String(kit),
    has_bundle: String(decision.bundles.length > 0),
  } satisfies Record<string, string>;

  const outFile = process.env.GITHUB_OUTPUT;
  if (outFile) {
    await Bun.write(
      outFile,
      `${
        ((await Bun.file(outFile).exists()) ? await Bun.file(outFile).text() : "") +
        Object.entries(outputs)
          .map(([k, v]) => `${k}=${v}`)
          .join("\n")
      }\n`,
    );
  } else {
    for (const [k, v] of Object.entries(outputs)) {
      console.log(`${k}=${v}`);
    }
  }

  // A skipped job is only trustworthy if it says why it was skipped.
  const ran = new Set(decision.testDirs);
  const table = [
    `### CI scope — \`${decision.mode}\``,
    "",
    decision.reason,
    "",
    "| workspace | tests |",
    "|---|---|",
    ...workspaces.map((w) => `| \`${w.flag}\` | ${ran.has(w.dir) ? "ran" : "not affected"} |`),
    "",
    `lens-mutants: ${decision.lensMutants ? "ran" : "not affected"} · ` +
      `bundles: ${decision.bundles.length > 0 ? decision.bundles.join(", ") : "none"}`,
  ].join("\n");

  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    await Bun.write(
      summary,
      `${((await Bun.file(summary).exists()) ? await Bun.file(summary).text() : "") + table}\n`,
    );
  } else {
    console.error(`\n${table}`);
  }
}

if (import.meta.main) {
  await main();
}
